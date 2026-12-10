// Brief W92lmn (the W92 account plan's W92l to W92n; WQ195, WQ247; the W92k review's item 3): the emails a customer's own
// change to a booking owes, written into the outbox (outbox.ts) in the transaction that makes the change, so they exist
// exactly when it does, whoever finished it:
//  - add-ons or a guest added: the change's own order confirmation, and the guest's waiver link;
//  - a move: `booking_moved` to the customer and `guest_booking_moved` to each guest with an email. Migration 046;
//  - a Payment needed booking paid for: `booking_confirmed`, however it was paid (store credit or a gift card alone
//    writes no order, so there is no confirmation of one to send). Migration 046.
// That transaction is:
//  - the press's own (C1), when nothing was left for a card (bookings/add-guest.ts, move.ts, settle.ts);
//  - the finish (C2, orders/reader-flow.ts finaliseFlowInTransaction) once the browser's payment has landed, whether the
//    page, Stripe's notice or the 5-minute check finished it. A change that is undone owes nothing.
// The routes then send them at once; any they can't, the 5-minute schedule sends. Never queued by a route: the webhook
// and the 5-minute check finish a payment the page never came back from, and those customers are owed the same emails.
//
// A desk change owes nothing, as before: only a customer's own, online.
//
// Not outbox.ts's `queueOrderEmails`: that invites every guest who hasn't signed on any booking its order names, so a
// change's order would send the booking's earlier guests their link again (or a first one, on a booking made at the desk).
// Only the guest this change added is invited. Kept in a file of its own that imports nothing which can reach back, as
// cancel-emails.ts is and for the same reason.
//
// Until 046 is applied the table's check doesn't name its three kinds, and a refused row would end the change it is
// written in, one already paid for included. So each is written only when the check names it (`KIND_LIVE`): without 046
// the change is still made, and nobody is emailed about it.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN, KIND_LIVE, NOT_THE_BOOKERS } from './sql'

/**
 * Add-ons or a guest added. `$1`: the change's own order, whose confirmation it is (null when nothing was paid: an add-on
 * on a credit, a guest a private hire's price already covers); `$2`: the guest added, or null. The guest's waiver invite
 * is the kind a website order queues (the same key, so one a place ever), with the order that added them, or else the one
 * that made the booking.
 */
const QUEUE_ADDED_SQL = `
WITH owed AS (
  SELECT 'order_confirmation:' || o.id AS key, 'order_confirmation' AS kind, o.id AS order_id, o.id AS subject_id, btrim(c.email) AS recipient, '{}'::jsonb AS details, 0 AS sort
    FROM orders o JOIN customers c ON c.id = o.customer_id
   WHERE o.id = $1::uuid AND ${EMAIL_GIVEN('c.email')}
  UNION ALL
  SELECT 'guest_waiver:' || bg.id, 'guest_waiver',
         COALESCE($1::uuid, (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = bg.booking_id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1)),
         bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb, 1
    FROM booking_guests bg
   WHERE bg.id = $2::uuid AND bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND bg.waiver_accepted IS NOT TRUE
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The emails a customer's add-ons or guest owe, in the caller's transaction. Answers the keys this call wrote. */
export async function queueAddedEmails(tx: Tx, added: { orderId: string | null; guestId: string | null }): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_ADDED_SQL, [added.orderId, added.guestId])).map((row) => row.key)
}

/**
 * What a customer's own move changed, kept on its emails' rows in `details.move`. Everything else in them (the new time,
 * the names) is read when they are sent, as every email's is (compose.ts). The money is the customer's own row's only.
 */
export interface MovedFacts {
  /** The session it moved to: its email goes only while the booking is still on it. */
  to: string
  /** The session it was on, for when it was. */
  from: string
  /** What they paid for the difference, as money text ("5.50"); "0.00" when nothing. */
  paid?: string
  /** What went to their store credit, the same. */
  storeCredit?: string
  /** The session credit or pass session given back that can be used again; null when none was (or it can't be). */
  credit?: 'membership_credit' | 'session_pass_credit' | null
}

/** The order a booking's emails name when the change wrote none of its own: the one that made the booking, as the signed copy's. */
const MADE_BY = (booking: string): string =>
  `(SELECT l.order_id FROM order_line_items l WHERE l.booking_id = ${booking} AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1)`

/**
 * A move. `$1`: the booking, on its new session already; `$2`: the move's own id, so each move is an email of its own and
 * one move is never two; `$3`: the order a card's payment for it wrote, or null; `$4`: the session it was on; `$5`: the
 * customer's own facts. Each guest with an email is told the new time, never the booker's own address twice.
 */
const QUEUE_MOVED_SQL = `
WITH b AS (
  SELECT b.id, btrim(c.email) AS customer_email, COALESCE($3::uuid, ${MADE_BY('b.id')}) AS order_id,
         jsonb_build_object('to', b.session_id, 'from', $4::uuid) AS moved
    FROM bookings b JOIN customers c ON c.id = b.customer_id
   WHERE b.id = $1::uuid
),
owed AS (
  SELECT 'booking_moved:' || b.id || ':' || $2::text AS key, 'booking_moved' AS kind, b.id AS subject_id, b.customer_email AS recipient,
         jsonb_build_object('move', b.moved || $5::jsonb) AS details, b.order_id, 0 AS sort
    FROM b
   WHERE ${EMAIL_GIVEN('b.customer_email')} AND ${KIND_LIVE('booking_moved')}
  UNION ALL
  SELECT 'guest_booking_moved:' || bg.id || ':' || $2::text, 'guest_booking_moved', bg.id, btrim(bg.guest_email),
         jsonb_build_object('row', 'guest', 'move', b.moved), b.order_id, 1
    FROM b
    JOIN booking_guests bg ON bg.booking_id = b.id
   WHERE bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND ${NOT_THE_BOOKERS('bg.guest_email', 'b.customer_email')}
     AND ${KIND_LIVE('guest_booking_moved')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

export interface MovedByCustomer {
  bookingId: string
  /** The payment's record, the refund's claim, or (a move that wrote neither) an id made for it. */
  moveId: string
  /** The order the card's payment wrote; null when no card was needed. */
  orderId: string | null
  fromSessionId: string
  paid: number
  storeCredit: number
  credit: NonNullable<MovedFacts['credit']> | null
}

/** The emails a customer's own move owes, in the transaction that makes it. Answers the keys this call wrote. */
export async function queueMovedEmails(tx: Tx, move: MovedByCustomer): Promise<string[]> {
  const theirs: Pick<MovedFacts, 'paid' | 'storeCredit' | 'credit'> = { paid: move.paid.toFixed(2), storeCredit: move.storeCredit.toFixed(2), credit: move.credit }
  return (await tx.query<{ key: string }>(QUEUE_MOVED_SQL, [move.bookingId, move.moveId, move.orderId, move.fromSessionId, theirs])).map((row) => row.key)
}

/** What a Payment needed booking's customer paid for it, kept on its email's row in `details.confirmed`. */
export interface ConfirmedFacts {
  /** As money text: "20.00". */
  paid: string
}

/**
 * A Payment needed booking paid for (WQ247). `$1`: the booking; `$2`: the order a card's payment for it wrote, or null;
 * `$3`: what was paid. One a booking: once it is paid for it no longer hangs on a membership, so it can't lapse again.
 */
const QUEUE_CONFIRMED_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'booking_confirmed:' || b.id, 'booking_confirmed', COALESCE($2::uuid, ${MADE_BY('b.id')}), b.id, btrim(c.email), jsonb_build_object('confirmed', $3::jsonb)
  FROM bookings b JOIN customers c ON c.id = b.customer_id
 WHERE b.id = $1::uuid AND ${EMAIL_GIVEN('c.email')} AND ${KIND_LIVE('booking_confirmed')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The email a customer's own payment for a Payment needed booking owes, in the transaction that confirms it. Answers its key. */
export async function queueConfirmedEmail(tx: Tx, booking: { bookingId: string; orderId: string | null; paid: number }): Promise<string[]> {
  const facts: ConfirmedFacts = { paid: booking.paid.toFixed(2) }
  return (await tx.query<{ key: string }>(QUEUE_CONFIRMED_SQL, [booking.bookingId, booking.orderId, { ...facts }])).map((row) => row.key)
}
