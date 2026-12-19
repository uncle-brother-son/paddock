// Brief W92o (the W92 account plan's W92o; G12; R5; WQ243), W92o2 (WQ253, WQ254) and W92o3 (the W92o review's S4 and S5):
// what stands in the way of closing a customer's account, and what closing it would lose them.
//
// To sort out first, one entry for each row of the page:
//  - bookings and event bookings still to come, by the same test as the account's Upcoming lists (account-bookings.ts);
//  - bookings waiting to be paid for (Payment needed), their session started or not: money they owe;
//  - orders with something still to post or hand over (a product, a physical gift card), whatever was refunded beside it;
//  - store credit left;
//  - memberships whose payment failed: money they owe;
//  - every membership that hasn't ended (WQ253), so nothing is ever taken after a close. Its last day going by isn't
//    enough: a cancel ends at Stripe's renewal moment, later on the day after it, and one that never reached Stripe goes
//    on being charged. So it has ended when its row says cancelled, or its last day has gone by and it has no subscription
//    or Stripe was seen to have ended that (memberships/still-live.ts). One refunded at the desk says cancelled while
//    Stripe still has its subscription (orders/refund-subscription.ts): that one hasn't ended either;
//  - money the club owes them (WQ243: never closed over, whoever sorts it out): the figures staff's "Money still to
//    refund" list reads (refunds/money-owed-list.ts), and a refund on its way: one still being sent, which can end as money
//    owed, or a place they paid for at an event the club has called off, which staff refund one booking at a time (S4);
//  - a payment of theirs still being taken: a checkout nobody has finished, or a change to a booking;
//  - a payment of theirs that staff have to settle, which may have to go back (S5): one Stripe took after their membership
//    had ended, one for a new payment date, a change of plan (W96) or a failed renewal that got no clear answer, or a subscription an undone order
//    left at Stripe. Staff's own lists of them (orders/stuck-list.ts), from the moment the payment starts.
// And nothing to sort out, only to wait for: the seven days after a change of the account's email (email-wait.ts, WQ254).
//
// One quote for the page's read, for the code before it is sent, and for the close itself under the customer's lock (a
// booking made at the desk in between refuses it: R5). The rows alone, for the step that takes a closed account's name
// away (closed-accounts.ts): whatever would have to be sorted out first stops that too. Reads only, one after another, so
// it is the same in a transaction. Nothing here asks Stripe.
import 'server-only'
import type { AccountCloseBlocker, AccountCloseQuote } from '@/contracts'
import type { Queryable } from '@/server/db'
import { INVOICES_PAID_AFTER_END_LISTED_SQL } from '@/server/rules/memberships/paid-after-end'
import { PAYMENT_DATE_CHANGES_LISTED_SQL } from '@/server/rules/memberships/payment-date'
import { PLAN_CHANGES_LISTED_SQL } from '@/server/rules/memberships/plan-change'
import { PAYMENT_RETRIES_LISTED_SQL } from '@/server/rules/memberships/retry-payment'
import { notSeenEndedSql } from '@/server/rules/memberships/still-live'
import { ORDER_OWED_TOTAL_SQL } from '@/server/rules/orders/money-owed'
import { SUBSCRIPTIONS_LEFT_SQL } from '@/server/rules/orders/stuck-list'
import { BOOKING_CLAIMS, EVENT_BOOKING_CLAIMS, ORDER_CLAIMS, type ClaimSubject } from '@/server/rules/refunds/pipeline'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_NOW_SQL, LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { listCustomerPasses } from './account-money'
import { listOrdersToFinish } from './account-orders'
import { ACCOUNT_CLOSE_WORDS as WORDS, closeRefusal } from './close-words'
import { emailWaitUntil } from './email-wait'
import { BOOKING_NOT_UNPAID_SQL, EVENT_BOOKING_NOT_UNPAID_SQL, MEMBERSHIP_NOT_UNPAID_SQL } from './sign-in'

/**
 * Session bookings still to come (the Bookings page's Upcoming: not cancelled, the session not started), and every one
 * waiting to be paid for, soonest first. None an unpaid order holds (WQ103): that order is a payment still being taken.
 */
const BOOKINGS_SQL = `
SELECT b.id::text AS id, ${SESSION_NAME_SQL} AS name, ${londonIso('s.start_time')} AS starts_at, (b.status = 'payment_needed') AS to_pay
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.customer_id = $1::uuid AND b.status <> 'cancelled'
   AND (b.status = 'payment_needed' OR s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL})
   AND ${BOOKING_NOT_UNPAID_SQL}
 ORDER BY s.start_time, b.id`

/** Event bookings still to come, as the Events page's Upcoming has them: an event with no date yet is still to come. */
const EVENTS_SQL = `
SELECT eb.id::text AS id, e.name, ${londonIso('e.starts_at')} AS starts_at
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
 WHERE eb.customer_id = $1::uuid AND eb.status <> 'cancelled' AND e.cancelled_at IS NULL
   AND (e.starts_at IS NULL OR e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL})
   AND ${EVENT_BOOKING_NOT_UNPAID_SQL}
 ORDER BY e.starts_at NULLS LAST, eb.created_at, eb.id`

/** A refund of something of the customer `c`'s that hasn't finished: a Worker claim with no finished row (refunds/pipeline.ts). */
const refundOpen = (on: ClaimSubject, table: 'bookings' | 'orders' | 'event_bookings'): string => `EXISTS (
         SELECT 1 FROM ${table} t
           JOIN audit_log a ON a.entity_type = '${on.entityType}' AND a.entity_id = t.id::text AND a.action = '${on.claimed}' AND a.details->>'worker' = 'true'
          WHERE t.customer_id = c.id
            AND NOT EXISTS (SELECT 1 FROM audit_log f WHERE f.entity_type = a.entity_type AND f.entity_id = a.entity_id
                              AND f.action = '${on.finished}' AND f.details->>'claimId' = a.id::text))`

/**
 * A place the customer `c` paid for at an event the club has called off (events/cancel-event.ts). Calling it off refunds
 * nobody: the booking stays confirmed, and no list of money owed has it, until staff refund it (events/cancel-places.ts).
 */
const PLACE_TO_REFUND = `EXISTS (
         SELECT 1 FROM event_bookings eb
           JOIN events e ON e.id = eb.event_id
          WHERE eb.customer_id = c.id AND eb.status = 'confirmed' AND eb.price_paid > 0 AND e.cancelled_at IS NOT NULL
            AND ${EVENT_BOOKING_NOT_UNPAID_SQL})`

/** The money on the account, and whether any is moving. An order's money owed has its event bookings' in it. */
const MONEY_SQL = `
SELECT c.store_credit_balance::numeric(10,2)::text AS store_credit, (c.store_credit_balance > 0) AS has_credit,
       owed.amount::numeric(10,2)::text AS owed, (owed.amount > 0) AS is_owed,
       (${refundOpen(BOOKING_CLAIMS, 'bookings')}
        OR ${refundOpen(ORDER_CLAIMS, 'orders')}
        OR ${refundOpen(EVENT_BOOKING_CLAIMS, 'event_bookings')}
        OR ${PLACE_TO_REFUND}) AS refund_open,
       (EXISTS (SELECT 1 FROM orders uo WHERE uo.customer_id = c.id AND uo.payment_status = 'pending')
        OR EXISTS (SELECT 1 FROM pending_reader_payments p JOIN bookings b ON b.id = p.record_id WHERE b.customer_id = c.id AND p.status = 'pending')) AS payment_open
  FROM customers c
 CROSS JOIN LATERAL (
    SELECT COALESCE((SELECT sum(${ORDER_OWED_TOTAL_SQL}) FROM orders o WHERE o.customer_id = c.id), 0)
           + COALESCE((SELECT sum(b.refund_owed_amount) FROM bookings b WHERE b.customer_id = c.id), 0) AS amount
  ) owed
 WHERE c.id = $1::uuid`

/**
 * WQ253: every membership that hasn't ended (above), in the Membership page's order. `past_end`: its end day has gone by,
 * or it was refunded, and Stripe still has its subscription. None an unpaid order holds (WQ103): that order is a payment
 * still being taken.
 */
const MEMBERSHIPS_SQL = `
SELECT m.id::text AS id, mp.name, COALESCE(m.subscription_status = 'past_due', false) AS to_pay, (m.cancel_effective_date + 1)::text AS ends_on,
       CASE WHEN m.subscription_status = 'cancelled' OR m.cancel_effective_date + 1 < ${LONDON_NOW_SQL}::date THEN 'past_end'
            WHEN m.cancel_effective_date IS NULL THEN 'renewing'
            ELSE 'ending' END AS state
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
 WHERE m.customer_id = $1::uuid AND ${MEMBERSHIP_NOT_UNPAID_SQL}
   AND ((m.subscription_status IS DISTINCT FROM 'cancelled'
         AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date >= ${LONDON_NOW_SQL}::date
              OR (COALESCE(m.stripe_subscription_id, '') <> '' AND ${notSeenEndedSql('m')})))
        OR m.stripe_subscription_id IN (SELECT l.subscription_id FROM (${SUBSCRIPTIONS_LEFT_SQL}) l))
 ORDER BY m.start_date, m.created_at, m.id`

/**
 * S5: a payment of theirs on one of staff's lists (above). `$1`, the minutes those wait before they list one that hasn't
 * answered, is 0 here; `$2`, one change alone, is null; `$3` is the customer. A subscription an undone order left has no
 * membership, and its order is gone: its row says which Stripe customer it is for (orders/membership.ts).
 */
const TO_CHECK_SQL = `
SELECT 1 FROM customers c
 WHERE c.id = $3::uuid
   AND (EXISTS (SELECT 1 FROM (${INVOICES_PAID_AFTER_END_LISTED_SQL}) l WHERE l.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM (${PAYMENT_RETRIES_LISTED_SQL}) l WHERE l.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM (${PAYMENT_DATE_CHANGES_LISTED_SQL}) l WHERE l.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM (${PLAN_CHANGES_LISTED_SQL}) l WHERE l.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM (${SUBSCRIPTIONS_LEFT_SQL}) l WHERE l.stripe_customer_id = c.stripe_customer_id))`

interface MembershipRow {
  id: string
  name: string
  to_pay: boolean
  ends_on: string | null
  state: 'renewing' | 'ending' | 'past_end'
}

interface MoneyRow {
  store_credit: string
  has_credit: boolean
  owed: string
  is_owed: boolean
  refund_open: boolean
  payment_open: boolean
}

/** Everything the customer has to sort out first, in the page's order. `customerId` is one the caller has read. */
export async function readCloseBlockers(q: Queryable, customerId: string): Promise<AccountCloseBlocker[]> {
  const blockers: AccountCloseBlocker[] = []

  const bookings = await q.query<{ id: string; name: string; starts_at: string; to_pay: boolean }>(BOOKINGS_SQL, [customerId])
  const bookingsOf = (toPay: boolean) => bookings.filter((b) => b.to_pay === toPay).map((b) => ({ bookingId: b.id, name: b.name, startsAt: b.starts_at }))
  const toCome = bookingsOf(false)
  const toPay = bookingsOf(true)
  if (toCome.length > 0) blockers.push({ kind: 'bookings', bookings: toCome })
  if (toPay.length > 0) blockers.push({ kind: 'bookings_to_pay', bookings: toPay })

  const events = await q.query<{ id: string; name: string; starts_at: string | null }>(EVENTS_SQL, [customerId])
  if (events.length > 0) blockers.push({ kind: 'events', events: events.map((e) => ({ eventBookingId: e.id, name: e.name, startsAt: e.starts_at })) })

  const orders = await listOrdersToFinish(q, customerId)
  if (orders.length > 0) blockers.push({ kind: 'orders', orders })

  const [money] = await q.query<MoneyRow>(MONEY_SQL, [customerId])
  if (!money) throw new Error(`The customer ${customerId} was not found.`)
  if (money.has_credit) blockers.push({ kind: 'store_credit', amount: money.store_credit })

  const memberships = await q.query<MembershipRow>(MEMBERSHIPS_SQL, [customerId])
  const owing = memberships.filter((m) => m.to_pay).map((m) => ({ membershipId: m.id, name: m.name }))
  if (owing.length > 0) blockers.push({ kind: 'memberships_to_pay', memberships: owing })
  for (const { id, name, state, ends_on } of memberships) blockers.push({ kind: 'membership', membershipId: id, name, state, endsOn: state === 'ending' ? ends_on : null })

  if (money.is_owed) blockers.push({ kind: 'owed_to_you', amount: money.owed })
  if (money.refund_open) blockers.push({ kind: 'refund_open' })
  if (money.payment_open) blockers.push({ kind: 'payment_open' })
  if ((await q.query(TO_CHECK_SQL, [0, null, customerId])).length > 0) blockers.push({ kind: 'payment_to_check' })
  return blockers
}

/** What closing this account means now (Q18): what stands in the way or, with nothing in it, the pass sessions lost. */
export async function readCloseQuote(q: Queryable, customer: { customerId: string; email: string }): Promise<AccountCloseQuote> {
  const waitUntil = await emailWaitUntil(q, customer.customerId)
  const blockers = await readCloseBlockers(q, customer.customerId)
  const canClose = waitUntil === null && blockers.length === 0
  const passes = canClose ? (await listCustomerPasses(q, customer.customerId)).passes.filter((pass) => pass.state === 'active') : []
  return { email: customer.email, canClose, waitUntil, blockers, passes: passes.map(({ passId, name, sessionsLeft }) => ({ passId, name, sessionsLeft })) }
}

/**
 * Refuses a press while anything stands in the way, with the page as it now stands (R5: something may have come up since it
 * was opened). The wait first: whatever is sorted out, the account can't be closed before its day.
 */
export function refuseWhileStopped(quote: AccountCloseQuote): void {
  if (quote.waitUntil !== null) throw closeRefusal('CONFLICT', 'email_changed', WORDS.emailChanged(quote.waitUntil), { quote })
  if (!quote.canClose) throw closeRefusal('CONFLICT', 'blocked', WORDS.blocked, { quote })
}
