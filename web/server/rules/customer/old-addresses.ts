// Brief W92o3 (the W92o review's S3; WQ256): every email address a closed account's customer had, taken off the rows that
// still hold one. The 5-minute schedule does it (closed-accounts.ts), at two moments:
//
//  - with the name: the address the account closed with. It has to be then: nothing says what it was afterwards.
//  - 90 days after the close: the ones they had before. Until then the rows that name them are the only trail there is, if
//    somebody at a stolen sign-in changed the address to their own and then closed the account. A record's address only ever
//    changes through email-change.ts or the close, so the earlier ones are what their `customer.email_changed` rows say it
//    was changed from, each theirs until that row was written.
//
// What can hold one: those rows, and four more kinds (TRAIL); a guest's place on a booking or an event of theirs, and the copy
// of a place a removed guest's refund keeps; a gift card they sent to themselves; an email sent to it; and Stripe's own words,
// kept as why an order or a payment came to nothing. The row itself always stays, without the address. Audit rows are changed
// here and nowhere else in the Worker.
//
// Kept (WQ256): a reason or a note that staff typed, whatever is in it. And what isn't theirs: an address somebody else gave
// for them (a place on another customer's booking, a gift card bought for them, another customer's refused change), and
// anything about whoever has had the same address since, or had it before them (W92z2: an email, or Stripe's words, from
// before the address became theirs; SINCE_SQL).
import 'server-only'
import { audit } from '@/server/audit'
import type { Db, Tx } from '@/server/db'
import { BOOKING_CLAIMS } from '@/server/rules/refunds/pipeline'
import { EMAIL_CHANGE_CLEARED_ACTION, EMAIL_CHANGE_REFUSED_ACTION } from './email-change'
import { EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION } from './email-stripe'
import { SIGN_IN_REFUSED_ACTION } from './email-stuck'

/** The addresses a closed account's customer had before were taken off: on the customer, once. */
export const OLD_ADDRESSES_REMOVED_ACTION = 'customer.old_addresses_removed'
/** How long after the close they are kept. */
export const OLD_ADDRESS_DAYS = 90

// --- One address (`address`: trimmed, in small letters, as the database makes it)

/** A guest they put their own address down for: the place, and the guest's name, stay. */
const GUESTS_SQL = `
UPDATE booking_guests bg SET guest_email = NULL
  FROM bookings b
 WHERE b.id = bg.booking_id AND b.customer_id = $1::uuid AND lower(btrim(bg.guest_email)) = $2::text`

const ATTENDEES_SQL = `
UPDATE event_attendees ea SET email = NULL
  FROM event_bookings eb
 WHERE eb.id = ea.event_booking_id AND eb.customer_id = $1::uuid AND lower(btrim(ea.email)) = $2::text`

/** Only one they sent to themselves: anyone else's is that person's, and their card goes on working. */
const GIFT_CARDS_SQL = `
UPDATE gift_cards SET recipient_name = NULL, recipient_email = NULL, gift_message = NULL
 WHERE purchaser_id = $1::uuid AND lower(btrim(recipient_email)) = $2::text`

/** The place a guest had, kept so that a refused refund could put them back (bookings/remove-guest.ts): finished with by now. */
const REMOVED_GUESTS_SQL = `
UPDATE audit_log a SET details = a.details #- '{guest,restore,guest_email}'
  FROM bookings b
 WHERE b.customer_id = $1::uuid AND a.action = '${BOOKING_CLAIMS.claimed}' AND a.entity_type = '${BOOKING_CLAIMS.entityType}' AND a.entity_id = b.id::text
   AND lower(btrim(a.details #>> '{guest,restore,guest_email}')) = $2::text`

/**
 * W92z2 (the W92z audit's N-old-addresses): when an address (`$2`) became the customer's (`$1`), as SQL. One record at a
 * time has an address, so somebody else may have had it before them, and what that person was sent is theirs to keep.
 *  - The address the record began with: when the record was made. That is one no change of theirs ever gave them, or one
 *    they changed away from before any change gave it back (so a spell away and back is theirs from the start).
 *  - Any other: their first change to it (the `customer.email_changed` row whose `to` it is).
 * Never null for a customer that exists. Read before the trail's own addresses are taken off (TRAIL_SQL, below).
 * Not told apart: somebody who had it in between, while this customer had another and before they came back to it.
 */
const SINCE_SQL = `(SELECT CASE WHEN trail.first_to IS NULL OR trail.first_from < trail.first_to THEN c.created_at ELSE trail.first_to END
          FROM customers c,
               (SELECT min(g.at) FILTER (WHERE lower(btrim(g.details->>'to')) = $2::text) AS first_to,
                       min(g.at) FILTER (WHERE lower(btrim(g.details->>'from')) = $2::text) AS first_from
                  FROM audit_log g
                 WHERE g.action = '${EMAIL_CHANGED_ACTION}' AND g.entity_type = 'customer' AND g.entity_id = $1::text) trail
         WHERE c.id = $1::uuid)`

/**
 * An email sent to it: that it was sent, and when, stays. Any from while it was theirs (W92z2: from when it became theirs,
 * SINCE_SQL, until `$3`; never one an earlier holder of the address was sent), and any at any time about something of
 * theirs: a place or a gift card keeps the address it was given. One still to go never reaches here.
 */
const EMAILS_SQL = `
UPDATE email_outbox x SET recipient = NULL, last_error = NULL, details = x.details - 'emailChange'
 WHERE lower(btrim(x.recipient)) = $2::text AND num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) > 0
   AND ((x.created_at >= ${SINCE_SQL} AND x.created_at <= $3::timestamptz)
     OR x.order_id IN (SELECT o.id FROM orders o WHERE o.customer_id = $1::uuid)
     OR x.subject_id IN (SELECT bg.id FROM booking_guests bg JOIN bookings b ON b.id = bg.booking_id WHERE b.customer_id = $1::uuid
                         UNION ALL SELECT ea.id FROM event_attendees ea JOIN event_bookings eb ON eb.id = ea.event_booking_id WHERE eb.customer_id = $1::uuid))`

/**
 * Stripe's words, quoting it ("Invalid email address: …"), as why an order was undone or a payment on a booking cancelled.
 * Found as a whole word, so never inside somebody else's longer one. What staff typed starts "Closed by hand:"
 * (orders/close-stuck.ts) and is kept. W92z2: only those written while it was theirs (from SINCE_SQL until `$3`), so
 * never one about an earlier holder of the address.
 */
const QUOTES_SQL = `
UPDATE audit_log a SET details = jsonb_set(a.details, '{why}', to_jsonb(regexp_replace(a.details->>'why', '[^[:space:]]+@[^[:space:]]+', 'an address', 'g')))
 WHERE a.action IN ('order.undo', 'reader_payment.cancel') AND a.at >= ${SINCE_SQL} AND a.at <= $3::timestamptz AND a.details->>'why' NOT LIKE 'Closed by hand:%'
   AND EXISTS (SELECT 1 FROM regexp_split_to_table(lower(a.details->>'why'), '[[:space:]]+') AS word WHERE btrim(word, '.,;:!?"''()<>[]') = $2::text)`

/**
 * Takes one address of theirs off everything that is theirs, and off what was written about it while it was: from when it
 * became theirs (W92z2, SINCE_SQL) until `until`.
 */
export async function forgetAddress(tx: Tx, customerId: string, address: string, until: string): Promise<void> {
  if (!address.includes('@')) return
  for (const statement of [GUESTS_SQL, ATTENDEES_SQL, GIFT_CARDS_SQL, REMOVED_GUESTS_SQL]) await tx.query(statement, [customerId, address])
  await tx.query(EMAILS_SQL, [customerId, address, until])
  await tx.query(QUOTES_SQL, [customerId, address, until])
}

// --- The ones they had before

const TRAIL = [EMAIL_CHANGED_ACTION, EMAIL_CHANGE_REFUSED_ACTION, EMAIL_CHANGE_CLEARED_ACTION, SIGN_IN_REFUSED_ACTION, STRIPE_EMAIL_UPDATED_ACTION].map((action) => `'${action}'`).join(', ')
/** Where those keep an address. `detail` is Stripe's words, when it wouldn't take one. */
const ADDRESS_KEYS = "ARRAY['from', 'to', 'email', 'detail']"

/** A closed account (`c`) whose name has gone, 90 days on, with an address still on its trail: once done, it never is again. */
const DUE = `c.anonymised_at IS NOT NULL AND c.closed_at <= now() - make_interval(days => ${OLD_ADDRESS_DAYS})
   AND EXISTS (SELECT 1 FROM audit_log a WHERE a.action IN (${TRAIL}) AND a.entity_type = 'customer' AND a.entity_id = c.id::text AND a.details ?| ${ADDRESS_KEYS})`
/** In random order, as the accounts whose name is still to go are. */
export const OLD_ADDRESSES_DUE_SQL = `SELECT c.id::text AS id FROM customers c WHERE ${DUE} ORDER BY random() LIMIT $1::int`
const STILL_DUE_SQL = `SELECT c.id FROM customers c WHERE c.id = $1::uuid AND ${DUE}`

const HAD_SQL = `
SELECT lower(btrim(details->>'from')) AS address, max(at)::text AS until
  FROM audit_log
 WHERE action = '${EMAIL_CHANGED_ACTION}' AND entity_type = 'customer' AND entity_id = $1::text AND details->>'from' IS NOT NULL
 GROUP BY 1`

const TRAIL_SQL = `
UPDATE audit_log a SET details = a.details - ${ADDRESS_KEYS}
 WHERE a.action IN (${TRAIL}) AND a.entity_type = 'customer' AND a.entity_id = $1::text AND a.details ?| ${ADDRESS_KEYS}`

/** One account's, in one transaction. False: there is nothing left to take off. */
export async function forgetOldAddresses(db: Db, customerId: string, requestId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    // LOCK_ORDER (orders/locks.ts): their bookings, then the customer. Asked once both are held, and not in the same breath:
    // a run that waited for another would be told what was there before that one had finished.
    await tx.query('SELECT id FROM bookings WHERE customer_id = $1::uuid ORDER BY id FOR NO KEY UPDATE', [customerId])
    await tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR UPDATE', [customerId])
    if ((await tx.query(STILL_DUE_SQL, [customerId])).length === 0) return false
    for (const had of await tx.query<{ address: string; until: string }>(HAD_SQL, [customerId])) await forgetAddress(tx, customerId, had.address, had.until)
    await tx.query(TRAIL_SQL, [customerId])
    await audit.record(tx, {
      actorType: 'system',
      actorId: null,
      action: OLD_ADDRESSES_REMOVED_ACTION,
      entityType: 'customer',
      entityId: customerId,
      requestId,
      details: { how: 'account_closed' },
    })
    return true
  })
}
