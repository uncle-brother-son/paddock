// Brief W92o (the W92 account plan's W92o; G12; R5; WQ243): what a customer has to sort out before their account can be
// closed, one entry for each row of the page:
//  - bookings and event bookings still to come, by the same test as the account's Upcoming lists (account-bookings.ts);
//  - bookings waiting to be paid for (Payment needed), their session started or not: money they owe;
//  - orders with something still to post or hand over (a product, a physical gift card), whatever was refunded beside it;
//  - store credit left;
//  - memberships whose payment failed: money they owe;
//  - money the club owes them (WQ243: never closed over, whoever sorts it out): the figures staff's "Money still to
//    refund" list reads (refunds/money-owed-list.ts), and a refund that is still being sent, which can end as money owed;
//  - a payment of theirs still being taken: a checkout nobody has finished, or a change to a booking;
//  - a running membership that can't be cancelled just now, by W40's own checks in W40's order (memberships/cancel.ts),
//    in the Membership page's words (a payment date being changed, the renewal due today, a change still with Stripe).
//
// Asked by the page's read, again before a code is sent, again under the customer's lock by the close itself (a booking
// made at the desk in between refuses it: R5), and by the step that takes a closed account's name away
// (closed-accounts.ts): whatever would stop a close stops that too. Reads only, one after another, so it is the same in a
// transaction. Nothing here asks Stripe.
import 'server-only'
import type { AccountCloseBlocker, AccountCloseQuote } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { checkCancel, checkFound, readMembershipFacts, type CancellableFacts, type MembershipFacts } from '@/server/rules/memberships/cancel'
import { stepStillBeingSent } from '@/server/rules/memberships/left'
import { ORDER_OWED_TOTAL_SQL } from '@/server/rules/orders/money-owed'
import { BOOKING_CLAIMS, EVENT_BOOKING_CLAIMS, ORDER_CLAIMS, type ClaimSubject } from '@/server/rules/refunds/pipeline'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_NOW_SQL, LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { listOrdersToFinish } from './account-orders'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from './close-words'
import { membershipRefusalWords } from './membership-words'
import { BOOKING_NOT_UNPAID_SQL, EVENT_BOOKING_NOT_UNPAID_SQL, MEMBERSHIP_NOT_UNPAID_SQL } from './sign-in'

/**
 * A membership that closing would cancel (`cancels`), or that is set to end already: closing changes nothing about it.
 * One that can't be cancelled now, or owes a payment, is a blocker instead.
 */
export type RunningMembership = { name: string; cancels: true; facts: CancellableFacts } | { name: string; cancels: false; facts: MembershipFacts }

export interface CloseStanding {
  /** In the page's order. */
  blockers: AccountCloseBlocker[]
  /** The memberships still running that nothing above stops, in the Membership page's order. */
  running: RunningMembership[]
}

/**
 * Session bookings still to come (the Bookings page's Upcoming: not cancelled, the session not started), and every one
 * waiting to be paid for, soonest first. None an unpaid order holds (WQ103): that order is a payment still being taken.
 */
const BOOKINGS_SQL = `
SELECT b.id::text AS id, st.name, ${londonIso('s.start_time')} AS starts_at, (b.status = 'payment_needed') AS to_pay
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

/** The money on the account, and whether any is moving. An order's money owed has its event bookings' in it. */
const MONEY_SQL = `
SELECT c.store_credit_balance::numeric(10,2)::text AS store_credit, (c.store_credit_balance > 0) AS has_credit,
       owed.amount::numeric(10,2)::text AS owed, (owed.amount > 0) AS is_owed,
       (${refundOpen(BOOKING_CLAIMS, 'bookings')}
        OR ${refundOpen(ORDER_CLAIMS, 'orders')}
        OR ${refundOpen(EVENT_BOOKING_CLAIMS, 'event_bookings')}) AS refund_open,
       (EXISTS (SELECT 1 FROM orders uo WHERE uo.customer_id = c.id AND uo.payment_status = 'pending')
        OR EXISTS (SELECT 1 FROM pending_reader_payments p JOIN bookings b ON b.id = p.record_id WHERE b.customer_id = c.id AND p.status = 'pending')) AS payment_open
  FROM customers c
 CROSS JOIN LATERAL (
    SELECT COALESCE((SELECT sum(${ORDER_OWED_TOTAL_SQL}) FROM orders o WHERE o.customer_id = c.id), 0)
           + COALESCE((SELECT sum(b.refund_owed_amount) FROM bookings b WHERE b.customer_id = c.id), 0) AS amount
  ) owed
 WHERE c.id = $1::uuid`

/** Every membership that hasn't ended, in the Membership page's order: ended is its own test (account-memberships.ts, `statusOf`). */
const RUNNING_SQL = `
SELECT m.id::text AS id, mp.name
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
 WHERE m.customer_id = $1::uuid AND m.subscription_status IS DISTINCT FROM 'cancelled'
   AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date >= ${LONDON_NOW_SQL}::date)
   AND ${MEMBERSHIP_NOT_UNPAID_SQL}
 ORDER BY m.start_date, m.created_at, m.id`

interface MoneyRow {
  store_credit: string
  has_credit: boolean
  owed: string
  is_owed: boolean
  refund_open: boolean
  payment_open: boolean
}

/** The reason an ApiError carries (every W40 refusal names one). */
export const reasonOf = (err: ApiError): string => (err.details as { reason?: string } | undefined)?.reason ?? 'refused'

/** A running membership that can't be cancelled just now, in the Membership page's words. */
export const membershipBlocker = (membershipId: string, name: string, reason: string): AccountCloseBlocker => ({
  kind: 'membership',
  membershipId,
  name,
  reason,
  message: membershipRefusalWords(reason, 'cancel'),
})

/** The quote while anything has to be sorted out first: only that, and nothing of what closing would do. */
export const blockedQuote = (email: string, blockers: AccountCloseBlocker[]): AccountCloseQuote => ({ email, canClose: false, blockers, memberships: [], passes: [], detailsKeptUntil: null })

/** A press refused because something has to be sorted out first (R5: it came up since the page was opened, say), with the list as it now stands. */
export const refusedByBlockers = (email: string, blockers: AccountCloseBlocker[]): ApiError =>
  closeRefusal('CONFLICT', 'blocked', ACCOUNT_CLOSE_WORDS.blocked, { quote: blockedQuote(email, blockers) })

/**
 * One running membership: what closing would do with it, or why not now. One set to end already isn't cancelled again,
 * but a payment date being changed, or that cancel still being sent to Stripe (a refusal there puts it back: W40), waits
 * like any other.
 */
async function standingOf(q: Queryable, customerId: string, name: string, facts: MembershipFacts): Promise<{ running: RunningMembership } | { reason: string }> {
  try {
    const found = checkFound('cancel', facts, { channel: 'customer', id: customerId })
    if (found.cancel_effective_date === null) return { running: { name, cancels: true, facts: await checkCancel(q, found) } }
    if (found.payment_date_changing) return { reason: 'payment_date_changing' }
    if (found.stripe_subscription_id && (await stepStillBeingSent(q, found.stripe_subscription_id, 'cancel_at'))) return { reason: 'still_sending' }
    return { running: { name, cancels: false, facts: found } }
  } catch (err) {
    if (err instanceof ApiError) return { reason: reasonOf(err) }
    throw err
  }
}

/** Everything the customer has to sort out first, and the memberships a close would end. `customerId` is one the caller has read. */
export async function readCloseStanding(q: Queryable, customerId: string): Promise<CloseStanding> {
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

  const running: RunningMembership[] = []
  const owing: Array<{ membershipId: string; name: string }> = []
  const stopped: AccountCloseBlocker[] = []
  for (const row of await q.query<{ id: string; name: string }>(RUNNING_SQL, [customerId])) {
    const facts = await readMembershipFacts(q, row.id)
    if (!facts) continue
    if (facts.subscription_status === 'past_due') {
      owing.push({ membershipId: row.id, name: row.name })
      continue
    }
    const standing = await standingOf(q, customerId, row.name, facts)
    if ('running' in standing) running.push(standing.running)
    else stopped.push(membershipBlocker(row.id, row.name, standing.reason))
  }
  if (owing.length > 0) blockers.push({ kind: 'memberships_to_pay', memberships: owing })
  blockers.push(...stopped)

  if (money.is_owed) blockers.push({ kind: 'owed_to_you', amount: money.owed })
  if (money.refund_open) blockers.push({ kind: 'refund_open' })
  if (money.payment_open) blockers.push({ kind: 'payment_open' })
  return { blockers, running }
}
