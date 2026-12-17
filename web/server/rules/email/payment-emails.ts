// Brief W103 (WQ315): the emails a membership payment that failed owes the member, written into the outbox (outbox.ts).
// Migration 052 lets the table hold the three kinds; until it does, each statement here writes nothing (KIND_LIVE).
//
//  - `booking_payment_needed`: the bookings one failure left to be paid for, all in one email. Written in the transaction
//    that flags them (the webhook's, and "Try the payment again now"'s: app/api/stripe/webhook/database.ts; a held
//    change's undo: orders/reader-flow.ts), from the bookings that transaction flagged. The database flags only a
//    confirmed booking, so a failure told again finds none and owes nothing.
//    W105 (item 4): also for a membership that ended (`queueBookingsOfEnded`), which the email then says (`because`):
//    Stripe's notice that the subscription ended for any other reason, and the sweep of memberships with no subscription
//    (memberships/no-subscription.ts), each in the transaction that flags; a membership refunded in full, in the one that
//    records the refund as given (orders/refund-lines.ts, R2), so a refund Stripe refuses tells nobody; and a held change
//    given up after the membership ended. Not beside `membership_ended`, which lists every booking to pay for itself.
//  - `membership_payment_failed`: one for each try of Stripe's that failed, keyed by the invoice and the try, so a notice
//    Stripe sends twice owes one.
//  - `membership_ended`: Stripe ended the subscription because no try was paid. Once for a membership.
//  - W104 (item 1): `membership_renewed`: a renewal Stripe took, with its receipt, once for an invoice. Never the first
//    payment (the order that took it has its own confirmation and welcome), nor an invoice nothing was taken for.
//
// The last three are written by the webhook (`oweMembershipPayment`) after the membership's own change is made, each in a
// transaction of its own: if it fails, the notice fails, Stripe sends it again, and the change made twice is no change.
// compose.ts reads the bookings, the plan and where the membership stands as the email is sent, and sends nothing that
// is no longer so (paid since, or ended since).
//
// Kept out of outbox.ts, as cancel-emails.ts is and for the same reason. This file imports nothing that can reach back.
import 'server-only'
import type { Db, Tx } from '@/server/db'
import { EMAIL_GIVEN, KIND_LIVE } from './sql'

/** On a `booking_payment_needed` row: the bookings its failure flagged. Their times and pay-by times are read as it is sent. */
export interface BookingsToPayFacts {
  bookings: string[]
  /** W105: the membership ended (and not a payment of it that failed, which is left out, as on every row before this). */
  because?: 'ended'
}

/** On a `membership_payment_failed` row: the try, as Stripe's notice gave it. */
export interface PaymentFailedFacts {
  invoice: string
  /** Which try it was, the first being 1. */
  attempt: number
  /** What it was for, money text ("45.00"). */
  amount: string
  /** When it failed, and when Stripe tries next; null when that was the last. ISO moments. */
  failedAt: string
  nextTryAt: string | null
}

/** W104 (item 1): on a `membership_renewed` row: the renewal Stripe took, and the days it paid for (London's). */
export interface RenewedFacts {
  invoice: string
  /** Stripe's invoice number, which its receipt in the account is found by; null when it has none. */
  number: string | null
  amount: string
  from: string | null
  /** The day after the last one paid for, as the receipt shows it: the next payment's day. */
  until: string | null
}

/** Over here, its last day reached: what `membership_ended` goes for. */
const OVER = `(m.subscription_status = 'cancelled' AND m.cancel_effective_date <= (now() AT TIME ZONE 'Europe/London')::date)`

/**
 * The membership by its subscription (`$1`) or its own id (`$2`). The bookings: `$3`, those of them still to be paid for; or
 * (null) the ones this transaction flagged, which are the ones Payment needed and changed at this very moment (`now()` is
 * the transaction's own, and the database's flag_uncovered_credit_bookings stamps it). None: no row. `$4`: why, kept on the
 * row (null: a payment that failed). `$5`: Stripe ended it for want of payment, so `membership_ended` follows if it is over.
 */
const QUEUE_BOOKINGS_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'booking_payment_needed:' || m.id || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'booking_payment_needed',
       l.order_id, m.id, btrim(c.email), jsonb_build_object('toPay', jsonb_strip_nulls(jsonb_build_object('bookings', flagged.ids, 'because', $4::text)))
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
  CROSS JOIN LATERAL (
    SELECT jsonb_agg(b.id ORDER BY b.start_time, b.id) AS ids FROM bookings b
     WHERE b.redeemed_membership_id = m.id AND b.redemption_source = 'membership_credit' AND b.status = 'payment_needed'
       AND CASE WHEN $3::uuid[] IS NULL THEN b.updated_at = now() ELSE b.id = ANY($3::uuid[]) END
  ) flagged
 WHERE (m.stripe_subscription_id = $1::text OR m.id = $2::uuid) AND flagged.ids IS NOT NULL AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('booking_payment_needed')}
   AND NOT ($5::boolean AND ${OVER} AND ${KIND_LIVE('membership_ended')})
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** How many bookings a membership function's answer (an object, or its JSON text) says it flagged. */
export const flaggedCount = (answer: unknown): number => {
  const said: unknown = typeof answer === 'string' ? JSON.parse(answer) : answer
  return typeof said === 'object' && said !== null && 'bookings_flagged' in said ? Number(said.bookings_flagged) || 0 : 0
}

/**
 * The email for the bookings a failed renewal has just flagged, in the transaction that flagged them. `answer` is what
 * the database's membership_mark_payment_failed said: nothing is owed when it flagged none. Answers the key written.
 */
export async function queueBookingsToPay(tx: Tx, subscriptionId: string, answer: unknown): Promise<string | null> {
  if (flaggedCount(answer) === 0) return null
  return (await tx.query<{ key: string }>(QUEUE_BOOKINGS_SQL, [subscriptionId, null, null, null, false]))[0]?.key ?? null
}

/** W110: the same for a membership from Wix whose renewal came with no card (memberships/waiting-for-card.ts), by its own id. */
export async function queueBookingsToPayOf(tx: Tx, membershipId: string): Promise<string | null> {
  return (await tx.query<{ key: string }>(QUEUE_BOOKINGS_SQL, [null, membershipId, null, null, false]))[0]?.key ?? null
}

/** A membership that ended, with what its ending flagged. */
export interface EndedWithBookings {
  /** Which membership: Stripe's subscription, or its own id. */
  membership: { subscriptionId: string } | { id: string }
  /** How many bookings this transaction has just flagged; or, flagged by an earlier one, which. */
  flagged: number | readonly string[]
  /** Stripe ended it because no try was paid: `membership_ended` goes for that, once its last day is here. */
  unpaid?: boolean
}

/** W105 (item 4): the email for the bookings an ended membership left to be paid for. Answers the key written. */
export async function queueBookingsOfEnded(tx: Tx, { membership, flagged, unpaid = false }: EndedWithBookings): Promise<string | null> {
  const which = typeof flagged === 'number' ? null : [...flagged]
  if (which === null ? flagged === 0 : which.length === 0) return null
  const [subscription, id] = 'id' in membership ? [null, membership.id] : [membership.subscriptionId, null]
  return (await tx.query<{ key: string }>(QUEUE_BOOKINGS_SQL, [subscription, id, which, 'ended', unpaid]))[0]?.key ?? null
}

/** `$1` the subscription, `$2` the try's facts. */
const QUEUE_FAILED_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'membership_payment_failed:' || ($2::jsonb->>'invoice') || ':' || ($2::jsonb->>'attempt'), 'membership_payment_failed',
       l.order_id, m.id, btrim(c.email), jsonb_build_object('paymentFailed', $2::jsonb)
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.stripe_subscription_id = $1::text AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('membership_payment_failed')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * `$1` the subscription, or (W110) `$2` the membership's own id. Only a membership that is over here: one a cancel gave a last day still ahead runs until then
 * (the database keeps that day), and its member was told of it when it was cancelled.
 */
const QUEUE_ENDED_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'membership_ended:' || m.id, 'membership_ended', l.order_id, m.id, btrim(c.email), '{}'::jsonb
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE (m.stripe_subscription_id = $1::text OR m.id = $2::uuid) AND ${OVER}
   AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('membership_ended')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** W110: `membership_ended` for one from Wix that ended with no card added, in the transaction that ends it. */
export async function queueUnpaidEnded(tx: Tx, membershipId: string): Promise<string | null> {
  return (await tx.query<{ key: string }>(QUEUE_ENDED_SQL, [null, membershipId]))[0]?.key ?? null
}

/** W104 (item 1): `$1` the subscription, `$2` the renewal's facts. Once for an invoice, whichever notice or press recorded it. */
const QUEUE_RENEWED_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'membership_renewed:' || ($2::jsonb->>'invoice'), 'membership_renewed', l.order_id, m.id, btrim(c.email), jsonb_build_object('renewed', $2::jsonb)
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.stripe_subscription_id = $1::text AND c.closed_at IS NULL AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('membership_renewed')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** What the webhook found: a try that failed, a subscription Stripe ended for want of payment, or (W104) a renewal paid. */
export type MembershipPaymentEvent =
  | ({ kind: 'failed'; subscriptionId: string } & PaymentFailedFacts)
  | { kind: 'ended'; subscriptionId: string }
  | ({ kind: 'renewed'; subscriptionId: string } & RenewedFacts)

/** The email that event owes. Answers the key written, or null (written already, no address, or not one to tell them of). */
export function oweMembershipPayment(db: Db, event: MembershipPaymentEvent): Promise<string | null> {
  return db.transaction(async (tx) => {
    if (event.kind === 'ended') return (await tx.query<{ key: string }>(QUEUE_ENDED_SQL, [event.subscriptionId, null]))[0]?.key ?? null
    if (event.kind === 'renewed') {
      const { invoice, number, amount, from, until } = event
      return (await tx.query<{ key: string }>(QUEUE_RENEWED_SQL, [event.subscriptionId, { invoice, number, amount, from, until }]))[0]?.key ?? null
    }
    const facts: PaymentFailedFacts = { invoice: event.invoice, attempt: event.attempt, amount: event.amount, failedAt: event.failedAt, nextTryAt: event.nextTryAt }
    return (await tx.query<{ key: string }>(QUEUE_FAILED_SQL, [event.subscriptionId, { ...facts }]))[0]?.key ?? null
  })
}
