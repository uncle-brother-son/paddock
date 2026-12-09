// Brief W92j (Q-A6 / WQ238; the W92 account plan's R10 and L-A16): Change email. Supabase changes the SIGN-IN's address
// itself (its own email change: one 6-digit code to the new address, typed back on the page); this file is what the
// Worker does about it, so the customer's record, their Stripe customer and the old address all follow:
//
//   POST /api/v1/customer/email/check (`checkCustomerEmail`), before any code is sent: what was typed can be an address,
//     isn't the one the account has, and no OTHER customer holds it in any case. A read. It never says whose an address is.
//   POST /api/v1/customer/email/sync (`syncCustomerEmail`), once the code is confirmed: the record takes the address the
//     sign-in now has. The address is read from Supabase with the customer's own token by the route (never the body, and
//     with no secret key), and the customer is the token's.
//   Sign-in (`mendEmailAtSignIn`, L-A16): a login whose address no longer matches its record (a change that got as far
//     as Supabase and no further: the tab closed, the Worker not reached) is mended the same way the next time it signs in.
//
// The change itself (`changeEmailIn`), ONE transaction:
//   the customer's own row locked FOR UPDATE (the lock its UPDATE takes: `email` is in a unique rule; taken at once, so
//     the transaction never asks for a stronger lock on a row it already holds) and read. It holds no other lock;
//   the row must still be the login's own; an address the record already holds in any case is no change (an imported
//     customer's capitals stay as they are), and nothing is written;
//   another customer holds the address (in any case): refused, nothing changed, with one `customer.email_change_refused`
//     row for staff (one for a customer and an address, however often it is tried; W92j2: again after the record's
//     email has changed since): the sign-in then has an address its record can't take, which only a person can put
//     right. W92j2 (WQ246): staff see it under Needs attention and the customer on Personal info (email-stuck.ts);
//   else the record's email is written; the notice to the OLD address is queued (email/account-emails.ts: migration 045
//     lets the outbox hold its kind, and without 045 the change is still made); and `customer.email_changed` records the
//     old and the new address, the change's id, the record's Stripe customer and whether the old address is to be told.
//   A unique rule that refuses the write (another customer took the address at that moment) ends the transaction, which
//   runs once more and then finds that customer.
// After it commits (email-stripe.ts): the Stripe customer's email, under a key from the change, left for reconcile when
// Stripe gives no clear answer. The route sends the notice at once; the 5-minute schedule sends one that fails.
//
// Never anything else of the record: no name, no money, no card. `customer_email` in ORDER_SWITCH turns all of it on
// (account-switch.ts); off, the two routes refuse and a sign-in mends nothing.
import 'server-only'
import type { CustomerEmailCheckInput, CustomerEmailCheckOutput, CustomerEmailSyncOutput } from '@/contracts'
import { audit } from '@/server/audit'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { newCustomerEmail } from '@/server/rules/customers/create'
import { owedEmailChangedNotices, queueEmailChangedNotice } from '@/server/rules/email/account-emails'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'
import { EMAIL_CHANGED_ACTION, sendOwedStripeEmails } from './email-stripe'
import { CUSTOMER_EMAIL_WORDS, emailRefusal } from './email-words'

/**
 * Another customer holds the address a sign-in has: nothing changed. One row for a customer and an address each time
 * the record is left behind (W92j2: since its email last changed, or a sign-in last found the two the same).
 */
export const EMAIL_CHANGE_REFUSED_ACTION = 'customer.email_change_refused'

/**
 * W92j2 (WQ246): a sign-in found its record holding its address again while staff were shown the customer as stuck
 * (email-stuck.ts): written once, it clears that line (a person put the sign-in back to the record's address).
 */
export const EMAIL_CHANGE_CLEARED_ACTION = 'customer.email_change_cleared'

/** The signed-in login: Supabase's user id and the address it now holds (server/auth/customer.ts, `authenticateSignIn`). */
export interface EmailLogin {
  authUserId: string
  email: string
}

/** Where a change came from: the account's Change email, or a sign-in that found its record behind its login. */
type How = 'account' | 'sign_in'

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** Whether the record's address is `address` (trimmed, in small letters) already, in any case. */
const sameAddress = (held: string | null, address: string): boolean => (held ?? '').trim().toLowerCase() === address

/** The customer's own row, held until the change commits. */
const LOCK_SQL = 'SELECT email, stripe_customer_id, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR UPDATE'

interface HeldRow {
  email: string
  stripe_customer_id: string | null
  auth_user_id: string | null
}

/**
 * Another customer (`$1` is this one) with the address `$2` in any case: `lower()` on both sides, as the record's own
 * unique rule (customers_email_lower_key) and every other check of an email (customers/create.ts, sign-in.ts), so the
 * database decides what "the same" is. With or without a login.
 */
const HELD_BY_ANOTHER_SQL = 'SELECT id FROM customers WHERE lower(email) = lower($2::text) AND id <> $1::uuid ORDER BY id LIMIT 1'

const WRITE_SQL = 'UPDATE customers SET email = $2::text WHERE id = $1::uuid RETURNING id'

/**
 * Whether this customer was already refused this address: its row is written once. W92j2: once since the record's
 * email last changed, or a sign-in last found the two the same (a later refusal of the same address is a new stuck
 * change, so staff see it again: email-stuck.ts).
 */
const REFUSED_ALREADY_SQL = `
SELECT 1 AS refused FROM audit_log r
 WHERE r.action = '${EMAIL_CHANGE_REFUSED_ACTION}' AND r.entity_type = 'customer' AND r.entity_id = $1::text AND r.details->>'to' = $2::text
   AND NOT EXISTS (SELECT 1 FROM audit_log s
                    WHERE s.action IN ('${EMAIL_CHANGED_ACTION}', '${EMAIL_CHANGE_CLEARED_ACTION}') AND s.entity_type = 'customer'
                      AND s.entity_id = $1::text AND s.at > r.at)
 LIMIT 1`

export type EmailChange =
  /** Written: the address the record now holds, the change's id and its notice's key (none: the old address isn't told). */
  | { kind: 'changed'; email: string; changeId: string; noticeKey: string | null }
  /** The record held it already, in any case: its address as it is. */
  | { kind: 'same'; email: string }
  /** Another customer holds it: nothing changed; the record's address as it is. */
  | { kind: 'taken'; email: string; heldBy: string }
  /** The row is no longer this login's: nothing read further, nothing written. */
  | { kind: 'not_linked' }

/**
 * The change, inside the caller's transaction (see the top of the file). `to` is the login's address as it is stored:
 * trimmed, in small letters (`newCustomerEmail`).
 */
export async function changeEmailIn(tx: Tx, customerId: string, login: EmailLogin, to: string, how: How, requestId: string): Promise<EmailChange> {
  const [row] = await tx.query<HeldRow>(LOCK_SQL, [customerId])
  if (!row || row.auth_user_id !== login.authUserId) return { kind: 'not_linked' }
  if (sameAddress(row.email, to)) return { kind: 'same', email: row.email }

  const entry = (action: string, details: Record<string, unknown>) => ({
    actorType: 'customer' as const,
    actorId: customerId,
    action,
    entityType: 'customer',
    entityId: customerId,
    requestId,
    details: { channel: 'customer', how, ...details },
  })

  const [other] = await tx.query<{ id: string }>(HELD_BY_ANOTHER_SQL, [customerId, to])
  if (other) {
    const [already] = await tx.query<{ refused: number }>(REFUSED_ALREADY_SQL, [customerId, to])
    if (!already) await audit.record(tx, entry(EMAIL_CHANGE_REFUSED_ACTION, { reason: 'email_taken', from: row.email, to, heldBy: other.id }))
    return { kind: 'taken', email: row.email, heldBy: other.id }
  }

  const changeId = crypto.randomUUID()
  const [written] = await tx.query<{ id: string }>(WRITE_SQL, [customerId, to])
  if (!written) throw new Error(`The signed-in customer ${customerId} was not found.`)
  // To the address the record held until now: after this transaction nothing else knows it.
  const notice = await queueEmailChangedNotice(tx, customerId, changeId, row.email, to)
  await audit.record(tx, entry(EMAIL_CHANGED_ACTION, { from: row.email, to, changeId, stripeCustomerId: row.stripe_customer_id?.trim() || null, notice: notice.notice }))
  return { kind: 'changed', email: to, changeId, noticeKey: notice.notice === 'queued' ? notice.key : null }
}

/** A unique rule refused a write: another customer took the address at that moment. */
const isUniqueRace = (err: unknown): boolean => postgresRefusal(err)?.code === '23505'

/**
 * The change's own transaction, run once more when a unique rule refused the write (the second run finds the customer
 * who took the address, and refuses) or Postgres ended it in a deadlock (it holds one row, so only against a
 * transaction that takes this customer's row with others: all of it was rolled back, its rows too).
 */
async function inChange(db: Db, work: (tx: Tx) => Promise<EmailChange>): Promise<EmailChange> {
  try {
    return await db.transaction(work)
  } catch (err) {
    if (!isUniqueRace(err) && !isDeadlock(err)) throw err
    return db.transaction(work)
  }
}

/**
 * POST /api/v1/customer/email/check: whether Change email may send a code to what was typed. Answers the address as
 * the record would hold it (trimmed, in small letters). Refused, under the field, in the customer's words: not an
 * address (the staff form's and the checkout's rule: its shape, no invisible character, its length); the address the
 * account already has; one another customer holds, in any case (CONFLICT `email_taken`). It never says whose an address
 * is: the answer, and the Worker's log, name nobody. A read: nothing is locked or written, so the address can still be
 * taken before the code is confirmed (the sync checks again under the lock).
 */
export async function checkCustomerEmail(db: Queryable, customerId: string, input: CustomerEmailCheckInput): Promise<CustomerEmailCheckOutput> {
  const email = newCustomerEmail(input.email)
  if (!email) throw emailRefusal('VALIDATION', 'email_invalid', CUSTOMER_EMAIL_WORDS.invalid, { field: 'email' })
  const [mine] = await db.query<{ email: string }>('SELECT email FROM customers WHERE id = $1::uuid', [customerId])
  // The route found this customer from the token a moment ago, and a customer row is never deleted.
  if (!mine) throw new Error(`The signed-in customer ${customerId} was not found.`)
  if (sameAddress(mine.email, email)) throw emailRefusal('VALIDATION', 'same_email', CUSTOMER_EMAIL_WORDS.same, { field: 'email' })
  const [other] = await db.query<{ id: string }>(HELD_BY_ANOTHER_SQL, [customerId, email])
  if (other) throw emailRefusal('CONFLICT', 'email_taken', CUSTOMER_EMAIL_WORDS.taken, { field: 'email' })
  return { email }
}

export interface SyncEmailOptions {
  /** The customer, from the token (the route's `auth: 'customer'`). */
  customerId: string
  /** The same token's login, as Supabase holds it now. */
  login: EmailLogin
  requestId: string
  /** When the request started: the Stripe call's deadline counts from it. */
  startedAt: number
  /** The Stripe client, made only when an update is owed. */
  stripe: () => StripeClient
}

/**
 * A database failure that rolled the whole change back (a lock or statement timeout, a write Postgres refused, the
 * database not reached), answered as the account's other saves answer theirs (account-details.ts, `nothingSaved`): a
 * definite refusal in the customer's words (CONFLICT, `try_again`), nothing changed, so the page's next press has a
 * new key. Only a COMMIT with no answer may have changed it: that one stays INTERNAL (the route doesn't keep it against
 * the key, and the same press again finds the record as it is). Null for that, a refusal of the rule's own, and
 * anything not the database's.
 */
function nothingChanged(err: unknown): ApiError | null {
  if (err instanceof ApiError || err instanceof DbCommitUnknownError) return null
  if (!(err instanceof DbError) && !postgresRefusal(err)) return null
  return emailRefusal('CONFLICT', 'try_again', CUSTOMER_EMAIL_WORDS.tryAgain, { logDetail: `Change email rolled back; nothing changed. ${explain(err)}` })
}

/**
 * POST /api/v1/customer/email/sync: the record given the address the customer's sign-in now has (see the top of the
 * file), then whatever a change of this customer's email still owes: the notices not yet sent (answered as `emails`,
 * for the route to send now) and the Stripe customer's email. So it ends the same way whether this press made the
 * change or a sign-in's mend got there first (`changed: false`): one change, one notice, one address at Stripe.
 * Another customer holding the address is refused (CONFLICT `email_taken`) once the transaction, and its row for
 * staff, has committed.
 */
export async function syncCustomerEmail(db: Db, options: SyncEmailOptions): Promise<{ answer: CustomerEmailSyncOutput; emails: string[] }> {
  const { customerId, login, requestId } = options
  const to = newCustomerEmail(login.email)
  // An address Supabase took and the record can't hold: the check before the code refuses these, so it wasn't asked.
  if (!to) throw emailRefusal('VALIDATION', 'email_invalid', CUSTOMER_EMAIL_WORDS.invalid, { logDetail: `Login ${login.authUserId} has an address the record can't hold.` })

  const opensItsOwn = !inOpenTransaction(db)
  let change: EmailChange
  try {
    change = await inChange(db, (tx) => changeEmailIn(tx, customerId, login, to, 'account', requestId))
  } catch (err) {
    throw (opensItsOwn ? nothingChanged(err) : null) ?? err
  }
  if (change.kind === 'not_linked') throw new ApiError('CUSTOMER_NOT_LINKED', 'This sign-in is not linked to a customer yet.')
  if (change.kind === 'taken') {
    throw emailRefusal('CONFLICT', 'email_taken', CUSTOMER_EMAIL_WORDS.takenAfterCode, { logDetail: `Customer ${customerId}'s sign-in has an address customer ${change.heldBy} holds.` })
  }

  // Committed (or nothing to change). From here nothing may fail the press: what is left is owed, and is done later.
  let emails: string[] = []
  try {
    emails = await owedEmailChangedNotices(db, customerId)
  } catch {
    // The 5-minute schedule sends them.
  }
  await sendOwedStripeEmails(db, options.stripe, {
    actor: { type: 'customer', id: customerId },
    requestId,
    customerId,
    limit: 1,
    timing: stripeTiming(options.startedAt),
    ...(change.kind === 'changed' ? { madeNow: change.changeId } : {}),
  })
  return { answer: { email: change.email, changed: change.kind === 'changed' }, emails }
}

/**
 * L-A16: a sign-in whose record holds another address than its login (a change that reached Supabase and not the
 * record). In a transaction of its own, after the sign-in's (which has found or linked the record): the same change,
 * `how: 'sign_in'`. Answers the address the record then holds. It never fails a sign-in: anything that goes wrong (the
 * row held too long, the database not reached) leaves the record as it was, and the next sign-in tries again. Another
 * customer holding the address leaves it too, with the one row for staff. Nothing is sent from here: the notice goes
 * with the 5-minute schedule and the Stripe customer's email with reconcile's run (or the popup's own press, if this
 * got there first).
 */
export async function mendEmailAtSignIn(db: Db, customer: { id: string; email: string }, login: EmailLogin, requestId: string): Promise<string> {
  const to = newCustomerEmail(login.email)
  if (!to || sameAddress(customer.email, to)) return customer.email
  try {
    const change = await inChange(db, (tx) => changeEmailIn(tx, customer.id, login, to, 'sign_in', requestId))
    return change.kind === 'not_linked' ? customer.email : change.email
  } catch {
    return customer.email
  }
}
