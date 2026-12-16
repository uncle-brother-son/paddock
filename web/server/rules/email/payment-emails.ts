// Brief W103 (WQ315): the emails a membership payment that failed owes the member, written into the outbox (outbox.ts).
// Migration 052 lets the table hold the three kinds; until it does, each statement here writes nothing (KIND_LIVE).
//
//  - `booking_payment_needed`: the bookings one failure left to be paid for, all in one email. Written in the transaction
//    that flags them (the webhook's, and "Try the payment again now"'s: app/api/stripe/webhook/database.ts; a held
//    change's undo: orders/reader-flow.ts), from the bookings that transaction flagged. The database flags only a
//    confirmed booking, so a failure told again finds none and owes nothing.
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

/**
 * `$1` the subscription. The bookings this transaction flagged are the ones Payment needed and changed at this very
 * moment (`now()` is the transaction's own, and the database's flag_uncovered_credit_bookings stamps it). None: no row.
 */
const QUEUE_BOOKINGS_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'booking_payment_needed:' || m.id || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'booking_payment_needed',
       l.order_id, m.id, btrim(c.email), jsonb_build_object('toPay', jsonb_build_object('bookings', flagged.ids))
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
  CROSS JOIN LATERAL (
    SELECT jsonb_agg(b.id ORDER BY b.start_time, b.id) AS ids FROM bookings b
     WHERE b.redeemed_membership_id = m.id AND b.redemption_source = 'membership_credit' AND b.status = 'payment_needed' AND b.updated_at = now()
  ) flagged
 WHERE m.stripe_subscription_id = $1::text AND flagged.ids IS NOT NULL AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('booking_payment_needed')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** Whether a membership function's answer (an object, or its JSON text) says it flagged a booking. */
const flaggedIn = (answer: unknown): boolean => {
  const said: unknown = typeof answer === 'string' ? JSON.parse(answer) : answer
  return typeof said === 'object' && said !== null && 'bookings_flagged' in said && Number(said.bookings_flagged) > 0
}

/**
 * The email for the bookings a failed renewal has just flagged, in the transaction that flagged them. `answer` is what
 * the database's membership_mark_payment_failed said: nothing is owed when it flagged none. Answers the key written.
 */
export async function queueBookingsToPay(tx: Tx, subscriptionId: string, answer: unknown): Promise<string | null> {
  if (!flaggedIn(answer)) return null
  return (await tx.query<{ key: string }>(QUEUE_BOOKINGS_SQL, [subscriptionId]))[0]?.key ?? null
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
 * `$1` the subscription. Only a membership that is over here: one a cancel gave a last day still ahead runs until then
 * (the database keeps that day), and its member was told of it when it was cancelled.
 */
const QUEUE_ENDED_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'membership_ended:' || m.id, 'membership_ended', l.order_id, m.id, btrim(c.email), '{}'::jsonb
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.stripe_subscription_id = $1::text AND m.subscription_status = 'cancelled'
   AND m.cancel_effective_date <= (now() AT TIME ZONE 'Europe/London')::date
   AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('membership_ended')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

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
    if (event.kind === 'ended') return (await tx.query<{ key: string }>(QUEUE_ENDED_SQL, [event.subscriptionId]))[0]?.key ?? null
    if (event.kind === 'renewed') {
      const { invoice, number, amount, from, until } = event
      return (await tx.query<{ key: string }>(QUEUE_RENEWED_SQL, [event.subscriptionId, { invoice, number, amount, from, until }]))[0]?.key ?? null
    }
    const facts: PaymentFailedFacts = { invoice: event.invoice, attempt: event.attempt, amount: event.amount, failedAt: event.failedAt, nextTryAt: event.nextTryAt }
    return (await tx.query<{ key: string }>(QUEUE_FAILED_SQL, [event.subscriptionId, { ...facts }]))[0]?.key ?? null
  })
}
