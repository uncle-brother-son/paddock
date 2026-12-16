// Brief W92o (the W92 account plan's L-A8, Q-A7; WQ242; migration 047): what is still to do for an account once its
// customer has closed it (close.ts), done by the Worker's 5-minute schedule (server/scheduled.ts). It asks no switch: an
// account closed while `customer_close` was on is finished whatever the switch says now.
//
//  1. The login, when the press that closed the account couldn't remove it: asked again every run until it is gone.
//  2. The name. An account closes with nothing owed either way and no membership still to end (WQ253), so its customer's
//     name, and the email it had, go at the first run after the email that says it is closed. For good, and with them
//     everything that still says who they were:
//       - at Stripe: every card still saved there, and the customer's name, email, phone and address;
//       - here: their own place on each booking and event (its signed waiver stays: which one, and when), the address an
//         order was posted to, what they asked for with a booking, a gift card they sent to themselves, their address on
//         the emails we sent them, and the answers kept a week against their own presses' keys.
//     The record itself is never deleted: bookings, orders, payments and waivers stay on "Closed account". Guests they
//     brought are other people, and stay as they are; so does what staff typed (WQ256).
//  3. W92o3: the addresses they had before that one, 90 days after the close (old-addresses.ts). Until then the audit rows
//     that name them are the only trail if a stolen sign-in closed the account.
//
// The name waits while anything that would have to be sorted out before a close is there again (close-blockers.ts: a booking
// or a membership staff put on the record since, money the club owes them), and while an email is still owed to them or staff
// are still shown that the closing one couldn't be sent. Stripe first, then the one transaction, read again under the
// customer's lock: no clear answer from Stripe leaves the account for the next run; a refusal for good (Stripe has no such
// customer, say) is kept on the audit row, and the rest is done.
import 'server-only'
import { audit } from '@/server/audit'
import type { Db, Queryable } from '@/server/db'
import { EMAIL_LISTED_DAYS } from '@/server/rules/email/outbox'
import type { StripeClient } from '@/server/stripe/client'
import { readStripeFailure } from '@/server/stripe/outcome'
import { readCloseBlockers } from './close-blockers'
import { forgetAddress, forgetOldAddresses, OLD_ADDRESSES_DUE_SQL } from './old-addresses'

/** A closed account's name and email were taken away: its details say what Stripe did. */
export const ACCOUNT_ANONYMISED_ACTION = 'customer.account_anonymised'

/** The name a closed account is left with, on its own record (first and last) and wherever its customer's was. */
const FIRST_NAME = 'Closed'
const LAST_NAME = 'account'
const NAME = `${FIRST_NAME} ${LAST_NAME}`

/** What the close takes off a record at once, as the SET list of an UPDATE of customers; taken off again with the name (a desk sale since can have added some). */
export const DETAILS_OFF_SQL = `phone = NULL, date_of_birth = NULL,
       address_line1 = NULL, address_line2 = NULL, city = NULL, postcode = NULL, country = DEFAULT,
       marketing_consent = false, birthday_marketing_consent = false, sms_consent_at = NULL, booking_reminders = false`
/** And the saved card, at the same two moments. */
export const SAVED_CARD_OFF_SQL = 'saved_payment_method_id = NULL, saved_card_last4 = NULL, saved_card_brand = NULL, saved_card_exp_month = NULL, saved_card_exp_year = NULL'

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

// --- The login (WQ242)

/**
 * The login of a closed account removed, by 047's function, which checks again that it is one. `in_use`: its owner signed
 * in again before it was removed and opened a new account with it, so it is theirs to keep and there is nothing left to
 * remove. Safe to ask again.
 */
export async function removeClosedLogin(db: Queryable, customerId: string): Promise<'none' | 'removed' | 'gone' | 'in_use' | 'not_closed'> {
  const [closed] = await db.query<{ login: string }>('SELECT closed_auth_user_id::text AS login FROM customers WHERE id = $1::uuid AND closed_auth_user_id IS NOT NULL', [customerId])
  if (!closed) return 'none'
  const [done] = await db.query<{ answer: 'removed' | 'gone' | 'in_use' | 'not_closed' }>('SELECT public.remove_closed_customer_login($1::uuid) AS answer', [closed.login])
  if (!done) throw new Error(`remove_closed_customer_login answered nothing for customer ${customerId}.`)
  if (done.answer === 'in_use') await db.query('UPDATE customers SET closed_auth_user_id = NULL WHERE id = $1::uuid AND closed_auth_user_id = $2::uuid', [customerId, closed.login])
  return done.answer
}

// --- The name

/**
 * An email still owed to them. W92o3 (the W92o review's S2): or the one that says the account is closed was given up, for as
 * long as staff are shown that (outbox.ts): it is the only thing that tells the owner if somebody else closed it, and the
 * name and address are how staff can.
 */
const EMAIL_OWED_SQL = `
SELECT 1 FROM email_outbox x JOIN customers c ON c.id = $1::uuid
 WHERE (num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) = 0 AND (x.subject_id = c.id OR lower(btrim(x.recipient)) = lower(btrim(c.closed_email))))
    OR (x.kind = 'account_closed' AND x.subject_id = c.id AND x.given_up_at > now() - make_interval(days => ${EMAIL_LISTED_DAYS}))
 LIMIT 1`

/** Why an account has to keep its name for now; null: nothing is left to wait for. */
async function waitsFor(q: Queryable, customerId: string): Promise<string | null> {
  const [first] = await readCloseBlockers(q, customerId)
  if (first) return first.kind
  return (await q.query(EMAIL_OWED_SQL, [customerId])).length > 0 ? 'email_owed' : null
}

/**
 * What Stripe still holds of them, taken off: every saved card (a replaced one stays attached until then: L11), and the
 * name, email, phone and address. The payments themselves stay, as they have to, and the customer isn't deleted there, so
 * they can still be found together. Throws when Stripe gave no clear answer.
 */
async function forgetAtStripe(stripe: StripeClient, stripeCustomerId: string): Promise<{ cards: number; refused: string[] }> {
  const refused: string[] = []
  const unlessRefused = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work()
      return true
    } catch (err) {
      const failure = readStripeFailure(err)
      if (failure.outcome !== 'definite') throw err
      refused.push(failure.message)
      return false
    }
  }
  // Every page of them first, each from the last card of the page before; then each taken off, once and on its own.
  const attached: string[] = []
  await unlessRefused(async () => {
    let after: string | undefined
    do {
      const page = await stripe.paymentMethods.list({ customer: stripeCustomerId, limit: 100, ...(after === undefined ? {} : { starting_after: after }) })
      attached.push(...page.data.map((method) => method.id))
      after = page.has_more ? page.data.at(-1)?.id : undefined
    } while (after !== undefined)
  })
  let cards = 0
  for (const card of attached) if (await unlessRefused(() => stripe.paymentMethods.detach(card))) cards += 1
  // An empty value takes a field off a Stripe customer.
  await unlessRefused(() => stripe.customers.update(stripeCustomerId, { name: '', email: '', phone: '', address: '', shipping: '' }))
  return { cards, refused }
}

const THEIR_OWN_PLACES_SQL = `
UPDATE booking_guests bg SET guest_name = '${NAME}', guest_email = NULL, date_of_birth = NULL
  FROM bookings b
 WHERE b.id = bg.booking_id AND b.customer_id = $1::uuid AND bg.guest_type = 'account_holder'`

const THEIR_OWN_EVENT_PLACES_SQL = `
UPDATE event_attendees ea SET name = '${NAME}', email = NULL, date_of_birth = NULL
  FROM event_bookings eb
 WHERE eb.id = ea.event_booking_id AND eb.customer_id = $1::uuid AND ea.attendee_type = 'account_holder'`

/** An order posted still reads as posted: what says so is the address's first line (account-orders.ts). Its country stays. */
const DELIVERIES_SQL = `
UPDATE orders
   SET shipping_address = CASE WHEN shipping_address IS NOT NULL THEN jsonb_build_object(
         'name', '${NAME}', 'line1', CASE WHEN COALESCE(btrim(shipping_address->>'line1'), '') = '' THEN '' ELSE 'Removed' END,
         'city', 'Removed', 'postcode', 'Removed', 'country', shipping_address->'country') END,
       reader_payment = reader_payment #- '{save_if_none,date_of_birth}' #- '{save_if_none,phone}'
 WHERE customer_id = $1::uuid AND (shipping_address IS NOT NULL OR reader_payment->'save_if_none' IS NOT NULL)`

const REQUESTS_SQL = 'UPDATE bookings SET special_requests = NULL WHERE customer_id = $1::uuid AND special_requests IS NOT NULL'

/**
 * The emails sent to them: the rows stay (what was sent, and when) without the address, or an error that could quote it.
 * Theirs by what the email is about (their record, a close code of theirs, their order, booking, event, membership or, W104, pass), so
 * one sent to an address they have since changed is covered too. A guest's or a gift card's goes by its address
 * (old-addresses.ts).
 */
const EMAILS_SQL = `
UPDATE email_outbox x SET recipient = NULL, last_error = NULL, details = x.details - 'emailChange'
  FROM customers c
 WHERE c.id = $1::uuid AND x.recipient IS NOT NULL AND x.created_at <= c.closed_at
   AND num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) > 0
   AND (x.subject_id = c.id
     OR (x.kind = 'account_close_code' AND x.subject_id IN (SELECT k.id FROM account_close_codes k WHERE k.customer_id = c.id))
     OR (x.kind NOT IN ('guest_waiver', 'guest_waiver_signed', 'guest_booking_cancelled', 'guest_booking_moved', 'gift_card')
         AND (x.order_id IN (SELECT o.id FROM orders o WHERE o.customer_id = c.id)
           OR x.subject_id IN (SELECT b.id FROM bookings b WHERE b.customer_id = c.id UNION ALL SELECT eb.id FROM event_bookings eb WHERE eb.customer_id = c.id
                               UNION ALL SELECT m.id FROM customer_memberships m WHERE m.customer_id = c.id UNION ALL SELECT p.id FROM customer_session_passes p WHERE p.customer_id = c.id))))`

/**
 * What their own presses were answered (their details, an address), kept a week for the same press sent again: nobody
 * can send one now.
 */
const ANSWERS_SQL = "UPDATE api_idempotency SET response = '{}'::jsonb WHERE actor_type = 'customer' AND actor_id = $1::text AND status = 'done'"

const RECORD_SQL = `
UPDATE customers
   SET first_name = '${FIRST_NAME}', last_name = '${LAST_NAME}', closed_email = NULL, anonymised_at = now(),
       ${DETAILS_OFF_SQL},
       ${SAVED_CARD_OFF_SQL}
 WHERE id = $1::uuid`

/** In the order the rows are locked below. */
const ANONYMISE = [DELIVERIES_SQL, REQUESTS_SQL, THEIR_OWN_PLACES_SQL, THEIR_OWN_EVENT_PLACES_SQL, EMAILS_SQL, ANSWERS_SQL, RECORD_SQL]
const CLOSED_LOCK_SQL = `
SELECT lower(btrim(closed_email)) AS address, closed_at::text AS closed_at FROM customers
 WHERE id = $1::uuid AND closed_at IS NOT NULL AND anonymised_at IS NULL FOR UPDATE`

type Anonymised = { done: true } | { done: false; why: string }

async function anonymise(db: Db, stripe: StripeClient, account: { id: string; stripe_customer_id: string | null }, requestId: string): Promise<Anonymised> {
  const before = await waitsFor(db, account.id)
  if (before) return { done: false, why: before }
  const atStripe = account.stripe_customer_id ? await forgetAtStripe(stripe, account.stripe_customer_id) : null
  return db.transaction(async (tx): Promise<Anonymised> => {
    // LOCK_ORDER (orders/locks.ts): their orders, their bookings, then the customer, whose lock a sale made for them takes.
    await tx.query('SELECT id FROM orders WHERE customer_id = $1::uuid ORDER BY id FOR NO KEY UPDATE', [account.id])
    await tx.query('SELECT id FROM bookings WHERE customer_id = $1::uuid ORDER BY id FOR NO KEY UPDATE', [account.id])
    const [closed] = await tx.query<{ address: string | null; closed_at: string }>(CLOSED_LOCK_SQL, [account.id])
    if (!closed) return { done: false, why: 'not_closed' }
    const why = await waitsFor(tx, account.id)
    if (why) return { done: false, why }
    for (const statement of ANONYMISE) await tx.query(statement, [account.id])
    await forgetAddress(tx, account.id, closed.address ?? '', closed.closed_at)
    await audit.record(tx, {
      actorType: 'system',
      actorId: null,
      action: ACCOUNT_ANONYMISED_ACTION,
      entityType: 'customer',
      entityId: account.id,
      requestId,
      details: { how: 'account_closed', stripe: atStripe },
    })
    return { done: true }
  })
}

// --- The run

/** At most this many accounts a run at each step, and none started once the run has taken this long (as the card-expiry fill's). */
export const CLOSED_ACCOUNTS_LIMIT = 20
export const CLOSED_ACCOUNTS_BUDGET_MS = 20_000

const LOGINS_SQL = 'SELECT id::text AS id FROM customers WHERE closed_auth_user_id IS NOT NULL ORDER BY random() LIMIT $1::int'
/** In random order, so accounts that have to wait never hold up the rest. */
const ACCOUNTS_SQL = "SELECT id::text AS id, NULLIF(btrim(stripe_customer_id), '') AS stripe_customer_id FROM customers WHERE closed_at IS NOT NULL AND anonymised_at IS NULL ORDER BY random() LIMIT $1::int"

export interface ClosedAccountsResult {
  /** Closed accounts whose login is gone now (or is someone's new account's). */
  logins: string[]
  anonymised: string[]
  /** Accounts that keep their name for now, and why. */
  waiting: Array<{ customerId: string; why: string }>
  /** Accounts closed long enough ago that the addresses their customer had before were taken off too (old-addresses.ts). */
  addresses: string[]
  /** Tried again by the next run. */
  failed: Array<{ customerId: string; what: 'login' | 'name' | 'addresses'; error: string }>
}

/** One run. A fault on one account is named and never stops the others. */
export async function finishClosedAccounts(db: Db, stripe: StripeClient, options: { requestId: string; limit?: number; budgetMs?: number; now?: () => number }): Promise<ClosedAccountsResult> {
  const now = options.now ?? Date.now
  const started = now()
  const limit = options.limit ?? CLOSED_ACCOUNTS_LIMIT
  const inTime = () => now() - started < (options.budgetMs ?? CLOSED_ACCOUNTS_BUDGET_MS)
  const result: ClosedAccountsResult = { logins: [], anonymised: [], waiting: [], addresses: [], failed: [] }

  for (const { id } of await db.query<{ id: string }>(LOGINS_SQL, [limit])) {
    if (!inTime()) break
    try {
      const answer = await removeClosedLogin(db, id)
      if (answer === 'not_closed') result.failed.push({ customerId: id, what: 'login', error: 'the database says this login is no closed account’s' })
      else result.logins.push(id)
    } catch (err) {
      result.failed.push({ customerId: id, what: 'login', error: explain(err) })
    }
  }
  for (const account of await db.query<{ id: string; stripe_customer_id: string | null }>(ACCOUNTS_SQL, [limit])) {
    if (!inTime()) break
    try {
      const answer = await anonymise(db, stripe, account, options.requestId)
      if (answer.done) result.anonymised.push(account.id)
      else result.waiting.push({ customerId: account.id, why: answer.why })
    } catch (err) {
      result.failed.push({ customerId: account.id, what: 'name', error: explain(err) })
    }
  }
  for (const { id } of await db.query<{ id: string }>(OLD_ADDRESSES_DUE_SQL, [limit])) {
    if (!inTime()) break
    try {
      if (await forgetOldAddresses(db, id, options.requestId)) result.addresses.push(id)
    } catch (err) {
      result.failed.push({ customerId: id, what: 'addresses', error: explain(err) })
    }
  }
  return result
}
