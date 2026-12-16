// Brief W92o (the W92 account plan's W92o; Q-A7, G12, L-A8, L-A12, R5; WQ242, WQ243): Close my account, as the customer
// routes call it. Never a deleted row: bookings, memberships and passes go with a deleted customer, and orders, payments
// and signed waivers have to be kept, so the record is closed, and its name taken away straight after (closed-accounts.ts).
//
// W92o2 (WQ253): a membership has to have ended first, so a close cancels nothing, asks Stripe nothing and leaves nothing to
// be charged. (WQ254): and the account's email can't have changed in the seven days before.
//
// The page, the code and the press read one quote (close-blockers.ts; Q18, as R7's membership cancel): what stands in the
// way, and the pass sessions lost.
//
// The press, in order:
//   1. the code (close-code.ts): a wrong guess is counted and committed whatever happens next;
//   2. one transaction, the customer's row locked FOR UPDATE first (so a booking, an order, a payment or a membership of
//      theirs, or a change of their email, either committed before it and is read below, or waits, and then finds the account
//      closed: the website's is refused (orders/website-order.ts, email-change.ts), and one staff make goes on the closed
//      record): the sign-in still this customer's; the quote read again, and anything in the way refuses (R5); the passes
//      the customer confirmed still the ones lost, else refused with them as they now stand; the code used; the record
//      closed: the login unlinked, so every customer route answers "not linked" at once, the email moved aside, so its owner
//      can open a new account with it straight away (L-A8), and the phone, date of birth, address, consents and saved card
//      taken off; the contact form messages sent from that email deleted, with their emails' rows (W103, WQ313); an audit
//      row; "your account is closed" queued to the old address;
//   3. after the commit, and not able to fail the press: the login removed (WQ242).
import 'server-only'
import type { AccountCloseConfirmed, AccountCloseInput, AccountCloseOutput, AccountCloseQuote, CustomerContext } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Tx } from '@/server/db'
import { queueAccountClosedEmail } from '@/server/rules/email/close-emails'
import { removeFromKlaviyo } from '@/server/rules/klaviyo/closed'
import { readCloseQuote, refuseWhileStopped } from './close-blockers'
import { checkCloseCode, spendCloseCode } from './close-code'
import { beforeWriting, inCloseTransaction, notLinked } from './close-press'
import { ACCOUNT_CLOSE_WORDS as WORDS, closeRefusal } from './close-words'
import { DETAILS_OFF_SQL, removeClosedLogin, SAVED_CARD_OFF_SQL } from './closed-accounts'
import { EMAIL_CHANGE_CLEARED_ACTION } from './email-change'
import { stuckEmailOpen } from './email-stuck'

/** The account was closed. Its details: the passes whose sessions were lost; never an address. */
export const ACCOUNT_CLOSED_ACTION = 'customer.account_closed'

export interface ClosePress {
  /** The signed-in customer (the token's). */
  customer: CustomerContext
  requestId: string
}

/** GET /api/v1/customer/close. Nothing is written. */
export const quoteAccountClose = (db: Db, customer: CustomerContext): Promise<AccountCloseQuote> => readCloseQuote(db, { customerId: customer.customerId, email: customer.email.trim() })

const passesOf = ({ passes }: AccountCloseConfirmed) => passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft }))
/** Whether what the customer ticked is what closing does now: the same passes, with the same sessions left. */
const confirmedAsNow = (now: AccountCloseQuote, confirmed: AccountCloseConfirmed): boolean => JSON.stringify(passesOf(now)) === JSON.stringify(passesOf(confirmed))

const LOCK_SQL = 'SELECT btrim(email) AS email, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR UPDATE'

/**
 * The record closed (migration 047's columns). The name goes with the step after (closed-accounts.ts), and until then
 * `closed_email` holds the address the customer had; `email` gets one nothing can ever be sent to, so the real one is free.
 */
const CLOSE_SQL = `
UPDATE customers
   SET closed_at = now(), closed_email = btrim(email), closed_auth_user_id = auth_user_id, auth_user_id = NULL,
       email = 'closed-' || id::text || '@closed.invalid',
       ${DETAILS_OFF_SQL},
       ${SAVED_CARD_OFF_SQL}
 WHERE id = $1::uuid`

/**
 * W103 (WQ313): the contact form's messages sent from the address the record had, in any capitals, with their two outbox rows
 * each. The database's own function (migration 052), which goes by `closed_email`, so it runs after CLOSE_SQL and can delete
 * nothing for an open account; the Worker has no right to delete a message itself.
 */
const MESSAGES_OFF_SQL = 'SELECT public.delete_closed_customer_contact_messages($1::uuid)'

/** The transaction. Answers the emails it owes. */
async function writeClose(tx: Tx, codeId: string, confirmed: AccountCloseConfirmed, press: ClosePress): Promise<string[]> {
  const { customerId, authUserId } = press.customer
  const [row] = await tx.query<{ email: string; auth_user_id: string | null }>(LOCK_SQL, [customerId])
  if (!row || row.auth_user_id !== authUserId) throw notLinked()

  const quote = await readCloseQuote(tx, { customerId, email: row.email })
  refuseWhileStopped(quote)
  if (!confirmedAsNow(quote, confirmed)) throw closeRefusal('CONFLICT', 'figures_changed', WORDS.figuresChanged, { quote })
  await spendCloseCode(tx, codeId)
  await tx.query(CLOSE_SQL, [customerId])
  await tx.query(MESSAGES_OFF_SQL, [customerId])
  // W106: and out of Klaviyo, which the 5-minute schedule does: every address it may know them by is written down now.
  await removeFromKlaviyo(tx, customerId, row.email)

  const entry = (action: string, details: Record<string, unknown>) => ({
    actorType: 'customer' as const,
    actorId: customerId,
    action,
    entityType: 'customer',
    entityId: customerId,
    requestId: press.requestId,
    details: { channel: 'customer', ...details },
  })
  await audit.record(tx, entry(ACCOUNT_CLOSED_ACTION, { how: 'account', passes: passesOf(quote) }))
  // A line staff are shown for a sign-in that moved on from the record (email-stuck.ts): there is no sign-in to put right now.
  if (await stuckEmailOpen(tx, customerId)) await audit.record(tx, entry(EMAIL_CHANGE_CLEARED_ACTION, { how: 'account_closed' }))
  return queueAccountClosedEmail(tx, customerId, row.email, { passes: quote.passes })
}

/** POST /api/v1/customer/close. Answers the emails' keys too, for the route to send now. */
export async function closeAccount(db: Db, input: AccountCloseInput, press: ClosePress): Promise<{ answer: AccountCloseOutput; emails: string[] }> {
  const { customerId } = press.customer
  const codeId = await beforeWriting(() => checkCloseCode(db, customerId, input.code))
  const emails = await inCloseTransaction(db, (tx) => writeClose(tx, codeId, input.confirmed, press))
  // Committed: the account is closed. A login that can't be removed now is by the 5-minute schedule (closed-accounts.ts), so
  // the customer is never told their account isn't closed when it is.
  await removeClosedLogin(db, customerId).catch(() => undefined)
  return { answer: { closed: true }, emails }
}
