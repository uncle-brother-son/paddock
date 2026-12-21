// Brief W104: the emails owed because of a date, or because of something staff (or a customer) did, written into the outbox
// (outbox.ts) by the 5-minute schedule (scheduled.ts) and sent by its drain straight after, as the booking reminders are.
// What each one says is compose-due.ts's, from the database as it is when it is sent. The club's own are club-emails.ts's.
//
// Found by the schedule and not written by each press: what an email is about is already on record (an audit row, a date on
// the membership, the pass or the gift card), so a run reads what is owed, and a run that was missed is made up by the next
// one. Each has a key that names what it is about, so it is owed once however many runs see it:
//  - by a date, from 09:00 London's time, never in the night: `membership_renewal_soon` (a yearly membership, 7 days
//    before it renews), `card_expiring` (the saved card of a member with payments to come, from the first of the month
//    before its last), `pass_expiring` (14 days before, with sessions left), `gift_card_expiring` (30 days before, with
//    a balance left). Never once the day itself has passed;
//  - by what happened, found on its audit row: `payment_date_changed`, `membership_price_changed`, `refund_confirmation`,
//    `store_credit_added`, `order_ready`, `order_posted`, `gift_card_extended`;
//  - by how things now stand: `herd_joined`, `pass_used_up`.
// W105 (WQ317): a guest's waiver still to sign is not one of these: it is the guest's one reminder (reminders.ts).
// The renewal's receipt (`membership_renewed`) is the webhook's: payment-emails.ts.
//
// Nothing that happened before migration 053 was applied is owed one (`email_settings.emails_from`), nor anything more than
// 7 days old (SINCE): a Worker stopped for longer than that tells nobody of things they have long known. Without 053
// nothing here is read or written.
//
// Never to a closed account (its record's `closed_at`), nor to somebody with no address. A gift card's goes to whoever
// holds it: the person it was sent to, or else its buyer.
//
// Refunds (item 7): one email for each refund a person pressed, unless the same press owed another email that says the
// money already: a cancel, a guest or an event's places taken off and a move each do (cancel-emails.ts, change-emails.ts).
// So: a part refund, Refund the rest, an add-on removed, and an order's lines refunded.
import 'server-only'
import type { Db } from '@/server/db'
import { MEMBERSHIP_NOT_UNPAID_SQL, PASS_NOT_UNPAID_SQL } from '@/server/rules/customer/sign-in'
import { RENEWAL_PRICE_SQL } from '@/server/rules/memberships/renews-on-sql'
import { POSTED_ORDER_SQL } from '@/server/rules/orders/ready-to-collect'
import { EMAIL_GIVEN, KIND_LIVE } from './sql'
import { WIX_EMAILS } from './wix-emails'

/** On a `membership_renewal_soon` row: the day it renews ("2026-12-23"). */
export interface RenewalSoonFacts {
  on: string
}
/** On a `card_expiring` row: the card it is about, and its last month ("2027-01"). */
export interface CardExpiringFacts {
  brand: string | null
  last4: string | null
  month: string
}
/** On a `payment_date_changed` row: what the part-month cost, and the payment date before and after. */
export interface PaymentDateFacts {
  amount: string
  before: string | null
  after: string
}
/** On a `membership_price_changed` row: the move it tells of (its audit row), and the price before, when it is known. */
export interface PriceChangeFacts {
  moved: string
  from: string | null
}
/** On a `refund_confirmation` row: what went where, and the order whose card payment it went back to, when it is one. */
export interface RefundFacts {
  on: 'booking' | 'order'
  card: string
  storeCredit: string
  cardOrder: string | null
}
/** On a `store_credit_added` row. */
export interface StoreCreditFacts {
  amount: string
}
/** On a `pass_expiring` or `gift_card_expiring` row: the day it was told of. */
export interface ExpiryFacts {
  on: string
}
/** On a `gift_card_extended` row: the extension (its audit row), and whether it brought a voided card back. */
export interface ExtensionFacts {
  extension: string
  reactivated: boolean
}

/** London's today, and whether the morning has begun there: an email owed by a date waits for it. */
const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"
const MORNING_HOUR = 9
const MORNING = `EXTRACT(hour FROM now() AT TIME ZONE 'Europe/London') >= ${MORNING_HOUR}`
/** How far back a run looks for what happened, and never before 053 was applied. */
export const LOOK_BACK_DAYS = 7
export const SINCE = `(SELECT GREATEST(s.emails_from, now() - interval '${LOOK_BACK_DAYS} days') FROM email_settings s)`

/** How far ahead each date is told of. */
export const RENEWAL_SOON_DAYS = 7
export const PASS_EXPIRING_DAYS = 14
export const GIFT_CARD_EXPIRING_DAYS = 30
/** How long an order's last tick, or a pass's last session, stands before it is told of: time to undo a slip. */
export const SETTLED_MINUTES = 2

const INSERT = 'INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)'
const ONCE = 'ON CONFLICT (key) DO NOTHING RETURNING key'
/** Written again when the first time round it was no longer so by the time it was to be sent (`why`), and it now is. */
const ONCE_SENT = (why: string): string => `ON CONFLICT (key) DO UPDATE SET skipped_reason = NULL, next_attempt_at = now(), attempts = 0 WHERE email_outbox.skipped_reason = '${why}' RETURNING key`
/** The customer (`c`) may be written to: an open account with an address. */
const REACHABLE = `c.closed_at IS NULL AND ${EMAIL_GIVEN('c.email')}`
const ISO_DAY = (column: string): string => `to_char(${column}, 'YYYY-MM-DD')`

/** The end of a membership (`m`) is set before the next payment would be taken. */
const ENDS_FIRST = 'COALESCE(m.cancel_effective_date < m.next_renewal_date, false)'

const RENEWAL_SOON_SQL = `
${INSERT}
SELECT 'membership_renewal_soon:' || m.id || ':' || ${ISO_DAY('m.next_renewal_date')}, 'membership_renewal_soon', l.order_id, m.id, btrim(c.email),
       jsonb_build_object('renewal', jsonb_build_object('on', ${ISO_DAY('m.next_renewal_date')}))
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.billing_frequency = 'yearly' AND m.subscription_status = 'active' AND m.stripe_subscription_id IS NOT NULL AND NOT ${ENDS_FIRST}
   AND m.next_renewal_date > ${TODAY} AND m.next_renewal_date - ${RENEWAL_SOON_DAYS} <= ${TODAY} AND ${MORNING}
   AND ${REACHABLE} AND ${KIND_LIVE('membership_renewal_soon')}
${ONCE}`

/**
 * A member (`c`) with a payment still to come: a live membership that Stripe will charge again. W143: not one whose next
 * renewal takes nothing (a £0 staff plan's): its card needn't work for it. A renewal with no price kept counts, as before.
 */
export const PAYMENTS_TO_COME_SQL = `EXISTS (SELECT 1 FROM customer_memberships m
     WHERE m.customer_id = c.id AND m.subscription_status IN ('active', 'past_due') AND m.stripe_subscription_id IS NOT NULL AND NOT ${ENDS_FIRST}
       AND COALESCE(${RENEWAL_PRICE_SQL('m')}::numeric > 0, true))`

const CARD_EXPIRING_SQL = `
WITH cards AS (
  SELECT c.id, btrim(c.email) AS email, c.saved_card_brand AS brand, c.saved_card_last4 AS last4,
         CASE WHEN c.saved_card_exp_month BETWEEN 1 AND 12 AND c.saved_card_exp_year BETWEEN 2000 AND 9999
              THEN make_date(c.saved_card_exp_year, c.saved_card_exp_month, 1) END AS last_month
    FROM customers c
   WHERE c.saved_payment_method_id IS NOT NULL AND ${REACHABLE} AND ${PAYMENTS_TO_COME_SQL}
)
${INSERT}
SELECT 'card_expiring:' || k.id || ':' || lower(COALESCE(k.brand, 'card')) || '-' || COALESCE(k.last4, '') || '-' || to_char(k.last_month, 'YYYY-MM'), 'card_expiring', NULL::uuid, k.id, k.email,
       jsonb_build_object('card', jsonb_build_object('brand', k.brand, 'last4', k.last4, 'month', to_char(k.last_month, 'YYYY-MM')))
  FROM cards k
 WHERE ${TODAY} >= (k.last_month - interval '1 month')::date AND ${TODAY} < (k.last_month + interval '1 month')::date AND ${MORNING}
   AND ${KIND_LIVE('card_expiring')}
${ONCE}`

const PAYMENT_DATE_SQL = `
${INSERT}
SELECT 'payment_date_changed:' || (a.details->>'changeId'), 'payment_date_changed', l.order_id, m.id, btrim(c.email),
       jsonb_build_object('paymentDate', jsonb_build_object('amount', a.details->>'amount', 'before', a.details->'nextRenewalDate'->>'before', 'after', a.details->'nextRenewalDate'->>'after'))
  FROM audit_log a
  JOIN customer_memberships m ON m.id::text = a.entity_id
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE a.action = 'membership.payment_date_changed' AND a.entity_type = 'membership' AND a.details->>'state' = 'done' AND a.at > ${SINCE}
   AND ${REACHABLE} AND ${KIND_LIVE('payment_date_changed')}
${ONCE}`

/**
 * Every member a plan's new price moved (catalog/plan-stripe.ts writes a row for each), and one who bought while it was
 * changing. The price before is the change's own record of it.
 */
const PRICE_CHANGED_SQL = `
${INSERT}
SELECT DISTINCT ON (k.key) k.key, 'membership_price_changed', k.order_id, k.id, k.email, k.details
  FROM (
    SELECT 'membership_price_changed:' || COALESCE(a.details->>'changeId', a.id::text) || ':' || m.id AS key, l.order_id, m.id, btrim(c.email) AS email,
           jsonb_build_object('price', jsonb_build_object('moved', a.id, 'from', started.details->'prices'->(a.details->>'frequency')->>'from')) AS details, a.at, a.id AS moved
      FROM audit_log a
      JOIN customer_memberships m ON m.id::text = a.entity_id
      JOIN customers c ON c.id = m.customer_id
      LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
      LEFT JOIN LATERAL (SELECT s.details FROM audit_log s
                          WHERE s.action = 'plan.price_change' AND s.entity_type = 'membership_plan' AND s.entity_id = a.details->>'planId'
                            AND s.details->>'changeId' = a.details->>'changeId' AND s.details->>'state' = 'started' ORDER BY s.at LIMIT 1) started ON true
     WHERE a.action = 'membership.price_moved' AND a.entity_type = 'membership' AND a.at > ${SINCE}
       AND m.subscription_status IN ('active', 'past_due') AND ${REACHABLE} AND ${KIND_LIVE('membership_price_changed')}
  ) k
 ORDER BY k.key, k.at, k.moved
${ONCE}`

/**
 * In the Herd now and never told so. 053 gave each membership in it already its own ended row, so only one that joins
 * from then on is owed this. Not one an unpaid order holds (WQ103), nor one that has ended.
 */
const HERD_JOINED_SQL = `
${INSERT}
SELECT 'herd_joined:' || m.id, 'herd_joined', l.order_id, m.id, btrim(c.email), '{}'::jsonb
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.is_herd AND m.subscription_status = 'active' AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date >= ${TODAY})
   AND ${MEMBERSHIP_NOT_UNPAID_SQL} AND ${REACHABLE} AND ${KIND_LIVE('herd_joined')}
${ONCE}`

/** The refunds told of here, by what was pressed (the head of this file says why not the others). */
const BOOKING_REFUNDS = `('part_refund', 'refund_owed', 'remove_addon')`
const ORDER_REFUNDS = `('refund', 'refund_owed')`

/** `f` a refund's finished row, `claimed` its claim: what went where. One card payment is named; more than one isn't. */
const REFUND_DETAILS = (on: 'booking' | 'order'): string => `jsonb_build_object('refund', jsonb_build_object('on', '${on}',
         'card', round(COALESCE((f.details->>'cardRefunded')::numeric, 0), 2)::text, 'storeCredit', round(COALESCE((f.details->>'storeCreditRefunded')::numeric, 0), 2)::text,
         'cardOrder', CASE WHEN jsonb_array_length(COALESCE(claimed.details->'plan'->'card', '[]'::jsonb)) = 1 THEN claimed.details->'plan'->'card'->0->>'orderId' END))`
const MONEY_WENT = `(COALESCE((f.details->>'cardRefunded')::numeric, 0) > 0 OR COALESCE((f.details->>'storeCreditRefunded')::numeric, 0) > 0)`

const REFUNDS_SQL = `
${INSERT}
SELECT 'refund_confirmation:' || claimed.id, 'refund_confirmation',
       (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = b.id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1), b.id, btrim(c.email), ${REFUND_DETAILS('booking')}
  FROM audit_log f
  JOIN audit_log claimed ON claimed.id::text = f.details->>'claimId' AND claimed.action = 'booking.refund_claimed'
  JOIN bookings b ON b.id::text = f.entity_id
  JOIN customers c ON c.id = b.customer_id
 WHERE f.action = 'booking.refund_finished' AND f.entity_type = 'booking' AND f.at > ${SINCE} AND ${MONEY_WENT}
   AND claimed.details->>'kind' IN ${BOOKING_REFUNDS} AND ${REACHABLE} AND ${KIND_LIVE('refund_confirmation')}
UNION ALL
SELECT 'refund_confirmation:' || claimed.id, 'refund_confirmation', o.id, o.id, btrim(c.email), ${REFUND_DETAILS('order')}
  FROM audit_log f
  JOIN audit_log claimed ON claimed.id::text = f.details->>'claimId' AND claimed.action = 'order.refund_claimed'
  JOIN orders o ON o.id::text = f.entity_id
  JOIN customers c ON c.id = o.customer_id
 WHERE f.action = 'order.refund_finished' AND f.entity_type = 'order' AND f.at > ${SINCE} AND ${MONEY_WENT}
   AND claimed.details->>'kind' IN ${ORDER_REFUNDS} AND ${REACHABLE} AND ${KIND_LIVE('refund_confirmation')}
${ONCE}`

/** Added by hand only: credit given by a cancel, a move or a refund has its own movement and its own email. */
const STORE_CREDIT_SQL = `
${INSERT}
SELECT 'store_credit_added:' || a.id, 'store_credit_added', NULL::uuid, c.id, btrim(c.email),
       jsonb_build_object('credit', jsonb_build_object('amount', round((a.details->>'amount')::numeric, 2)::text))
  FROM audit_log a
  JOIN customers c ON c.id::text = a.entity_id
 WHERE a.action = 'customer.store_credit_adjusted' AND a.entity_type = 'customer' AND a.details->>'mode' = 'add' AND (a.details->>'amount')::numeric > 0 AND a.at > ${SINCE}
   AND ${REACHABLE} AND ${KIND_LIVE('store_credit_added')}
${ONCE}`

const ORDER_READY_SQL = `
${INSERT}
SELECT 'order_ready:' || o.id, 'order_ready', o.id, o.id, btrim(c.email), '{}'::jsonb
  FROM audit_log a
  JOIN orders o ON o.id::text = a.entity_id
  JOIN customers c ON c.id = o.customer_id
 WHERE a.action = 'order.ready_to_collect' AND a.entity_type = 'order' AND a.at > ${SINCE}
   AND ${REACHABLE} AND ${KIND_LIVE('order_ready')}
${ONCE}`

/** A line (`x`) with something to post that hasn't been given back, and (`g` its gift card) whether it has been. */
const TO_POST = `((x.item_type = 'product' AND x.fulfillment_status IS NOT NULL) OR (x.item_type = 'gift_card' AND g.fulfillment_method = 'shipping' AND g.voided IS NOT TRUE)) AND x.refunded_at IS NULL`
const IS_POSTED = `(CASE WHEN x.item_type = 'product' THEN x.fulfillment_status = 'fulfilled' ELSE g.shipped_at IS NOT NULL END)`
/** Everything an order (`o`) posts has been marked posted, and it posts something. Asked again as the email is sent. */
export const ALL_POSTED_SQL = `(SELECT count(*) > 0 AND bool_and(${IS_POSTED}) FROM order_line_items x LEFT JOIN gift_cards g ON g.id = x.gift_card_id WHERE x.order_id = o.id AND ${TO_POST})`

/**
 * An order posted, whole: every product line ticked Fulfilled and every gift card by post marked Shipped, so a customer
 * whose order is packed a line at a time is told once. The last tick stands for SETTLED_MINUTES first.
 */
const ORDER_POSTED_SQL = `
WITH ticked AS (
  SELECT t.order_id, max(t.at) AS at
    FROM (
      SELECT l.order_id, a.at FROM audit_log a JOIN order_line_items l ON l.id::text = a.entity_id
       WHERE a.action = 'order_line.fulfilled_set' AND a.entity_type = 'order_line_item' AND a.at > ${SINCE}
      UNION ALL
      SELECT l.order_id, a.at FROM audit_log a JOIN order_line_items l ON l.gift_card_id::text = a.entity_id AND l.item_type = 'gift_card'
       WHERE a.action = 'gift_card.shipped' AND a.entity_type = 'gift_card' AND a.at > ${SINCE}
    ) t
   GROUP BY t.order_id
)
${INSERT}
SELECT 'order_posted:' || o.id, 'order_posted', o.id, o.id, btrim(c.email), '{}'::jsonb
  FROM ticked
  JOIN orders o ON o.id = ticked.order_id
  JOIN customers c ON c.id = o.customer_id
 WHERE ticked.at <= now() - interval '${SETTLED_MINUTES} minutes' AND ${POSTED_ORDER_SQL} AND ${ALL_POSTED_SQL}
   AND ${REACHABLE} AND ${KIND_LIVE('order_posted')}
${ONCE_SENT('not_posted')}`

const PASS_EXPIRING_SQL = `
${INSERT}
SELECT 'pass_expiring:' || p.id || ':' || ${ISO_DAY('p.expiry_date')}, 'pass_expiring', (SELECT l.order_id FROM order_line_items l WHERE l.id = p.order_line_item_id), p.id, btrim(c.email),
       jsonb_build_object('expiry', jsonb_build_object('on', ${ISO_DAY('p.expiry_date')}))
  FROM customer_session_passes p
  JOIN customers c ON c.id = p.customer_id
 WHERE p.sessions_remaining > 0 AND p.expiry_date >= ${TODAY} AND p.expiry_date - ${PASS_EXPIRING_DAYS} <= ${TODAY} AND ${MORNING}
   AND ${PASS_NOT_UNPAID_SQL} AND ${REACHABLE} AND ${KIND_LIVE('pass_expiring')}
${ONCE}`

/**
 * A pass (`p`) whose last session is spoken for and not yet paid for: a checkout, or a change to a booking, still
 * waiting for its money. If that comes to nothing the session goes back on the pass.
 */
const LAST_SESSION_HELD = `(EXISTS (SELECT 1 FROM bookings b WHERE b.redeemed_session_pass_id = p.id AND b.status = 'pending')
     OR EXISTS (SELECT 1 FROM pending_reader_payments q JOIN bookings b ON b.id = q.record_id WHERE q.status = 'pending' AND b.redeemed_session_pass_id = p.id))`
/** A pass emptied by its own refund wasn't used up. */
const PASS_GIVEN_BACK = 'EXISTS (SELECT 1 FROM order_line_items l WHERE l.id = p.order_line_item_id AND l.refunded_at IS NOT NULL)'

const PASS_USED_UP_SQL = `
${INSERT}
SELECT 'pass_used_up:' || p.id, 'pass_used_up', (SELECT l.order_id FROM order_line_items l WHERE l.id = p.order_line_item_id), p.id, btrim(c.email), '{}'::jsonb
  FROM customer_session_passes p
  JOIN customers c ON c.id = p.customer_id
 WHERE p.sessions_remaining = 0 AND p.updated_at > ${SINCE} AND p.updated_at <= now() - interval '${SETTLED_MINUTES} minutes'
   AND NOT ${LAST_SESSION_HELD} AND NOT ${PASS_GIVEN_BACK} AND ${PASS_NOT_UNPAID_SQL} AND ${REACHABLE} AND ${KIND_LIVE('pass_used_up')}
${ONCE_SENT('sessions_left')}`

/** Who holds a gift card (`g`, `c` its buyer): whoever it was sent to; else its buyer, while their account is open. */
const HOLDER = `CASE WHEN ${EMAIL_GIVEN('g.recipient_email')} THEN btrim(g.recipient_email) WHEN ${REACHABLE} THEN btrim(c.email) END`
/** Its order, when the email goes to the buyer: one to somebody else isn't the buyer's, and is kept by its address alone. */
const HOLDERS_ORDER = `CASE WHEN NOT ${EMAIL_GIVEN('g.recipient_email')} THEN (SELECT l.order_id FROM order_line_items l WHERE l.gift_card_id = g.id AND l.item_type = 'gift_card' ORDER BY l.created_at, l.id LIMIT 1) END`

const GIFT_CARD_EXPIRING_SQL = `
${INSERT}
SELECT 'gift_card_expiring:' || g.id || ':' || ${ISO_DAY('g.expiry_date')}, 'gift_card_expiring', ${HOLDERS_ORDER}, g.id, ${HOLDER},
       jsonb_build_object('expiry', jsonb_build_object('on', ${ISO_DAY('g.expiry_date')}))
  FROM gift_cards g
  LEFT JOIN customers c ON c.id = g.purchaser_id
 WHERE g.remaining_balance > 0 AND g.voided IS NOT TRUE AND g.expiry_date >= ${TODAY} AND g.expiry_date - ${GIFT_CARD_EXPIRING_DAYS} <= ${TODAY} AND ${MORNING}
   AND ${HOLDER} IS NOT NULL AND ${KIND_LIVE('gift_card_expiring')}
${ONCE}`

const GIFT_CARD_EXTENDED_SQL = `
${INSERT}
SELECT 'gift_card_extended:' || a.id, 'gift_card_extended', ${HOLDERS_ORDER}, g.id, ${HOLDER},
       jsonb_build_object('extended', jsonb_build_object('extension', a.id, 'reactivated', COALESCE((a.details->>'voidedBefore')::boolean, false)))
  FROM audit_log a
  JOIN gift_cards g ON g.id::text = a.entity_id
  LEFT JOIN customers c ON c.id = g.purchaser_id
 WHERE a.action = 'gift_card.extended' AND a.entity_type = 'gift_card' AND a.at > ${SINCE}
   AND ${HOLDER} IS NOT NULL AND ${KIND_LIVE('gift_card_extended')}
${ONCE}`

/** Each email's statement by its kind: run one at a time, so a fault in one leaves the others owed. */
export const DUE_EMAILS: ReadonlyArray<{ kind: string; sql: string }> = [
  { kind: 'membership_renewal_soon', sql: RENEWAL_SOON_SQL },
  { kind: 'card_expiring', sql: CARD_EXPIRING_SQL },
  { kind: 'payment_date_changed', sql: PAYMENT_DATE_SQL },
  { kind: 'membership_price_changed', sql: PRICE_CHANGED_SQL },
  { kind: 'herd_joined', sql: HERD_JOINED_SQL },
  { kind: 'refund_confirmation', sql: REFUNDS_SQL },
  { kind: 'store_credit_added', sql: STORE_CREDIT_SQL },
  { kind: 'order_ready', sql: ORDER_READY_SQL },
  { kind: 'order_posted', sql: ORDER_POSTED_SQL },
  { kind: 'pass_expiring', sql: PASS_EXPIRING_SQL },
  { kind: 'pass_used_up', sql: PASS_USED_UP_SQL },
  { kind: 'gift_card_expiring', sql: GIFT_CARD_EXPIRING_SQL },
  { kind: 'gift_card_extended', sql: GIFT_CARD_EXTENDED_SQL },
  ...WIX_EMAILS,
]

/** What a run wrote, and what it couldn't: a fault is the run's to log, never a stop. */
export interface DueEmails {
  /** False when 053 isn't applied: nothing was read. */
  ran: boolean
  keys: string[]
  failed: Array<{ kind: string; error: string }>
}

/** Whether 053 is there: its table, with its row. Asked first, since a statement that names a missing table is refused. */
export async function emailSettingsThere(db: Db): Promise<boolean> {
  const [table] = await db.query<{ there: boolean }>("SELECT to_regclass('public.email_settings') IS NOT NULL AS there")
  return table?.there === true && (await db.query('SELECT 1 FROM email_settings')).length > 0
}

export const faultOf = (kind: string, err: unknown): { kind: string; error: string } => ({ kind, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })

/** The 5-minute schedule's customer emails: every one owed now, written into the outbox. */
export async function queueDueEmails(db: Db): Promise<DueEmails> {
  if (!(await emailSettingsThere(db))) return { ran: false, keys: [], failed: [] }
  const run: DueEmails = { ran: true, keys: [], failed: [] }
  for (const email of DUE_EMAILS) {
    try {
      run.keys.push(...(await db.query<{ key: string }>(email.sql)).map((row) => row.key))
    } catch (err) {
      run.failed.push(faultOf(email.kind, err))
    }
  }
  return run
}
