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
// W105 (item 5): a guest added at the desk is owed their waiver invite as one added online is, in the same two transactions
// (bookings/add-guest.ts's C1; the flow's C2 for the saved card or the reader), and the booker nothing new.
//
// Any other desk change owes nothing, as before, but for a move: W92p (item 2) a move made at the desk owes `booking_moved` and
// `guest_booking_moved` too, written in the same transactions (move.ts's C1; the flow's C2 for the saved card or the
// reader; refunds.ts's R2 once a cheaper move's card refund is known), with what went back to the card. The 5-minute
// schedule sends them: the staff routes send nothing now.
//
// W92p (item 4): an event whose start or end staff change owes `event_moved` to each booker and `guest_event_moved` to
// each attendee with an email, with the event's new calendar file (the revision it makes), written in the edit's own
// transaction (catalog/events.ts). Migration 049.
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
import { bookingMovesSql, EMAIL_GIVEN, eventRevisionSql, KIND_LIVE, NOT_THE_BOOKERS } from './sql'

/** The waiver invite of the guest added (`$2`), naming the order that added them (`$1`), or else the one that made the booking. */
const INVITE_SELECT = `SELECT 'guest_waiver:' || bg.id, 'guest_waiver',
         COALESCE($1::uuid, (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = bg.booking_id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1)),
         bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb
    FROM booking_guests bg
   WHERE bg.id = $2::uuid AND bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND bg.waiver_accepted IS NOT TRUE`

/**
 * Add-ons or a guest added. `$1`: the change's own order, whose confirmation it is (null when nothing was paid: an add-on
 * on a credit, a guest a private hire's price already covers); `$2`: the guest added, or null. The guest's waiver invite
 * is the kind a website order queues (the same key, so one a place ever), with the order that added them, or else the one
 * that made the booking.
 */
const QUEUE_ADDED_SQL = `
WITH owed AS (
  SELECT 'order_confirmation:' || o.id AS key, 'order_confirmation' AS kind, o.id AS order_id, o.id AS subject_id, btrim(c.email) AS recipient, '{}'::jsonb AS details
    FROM orders o JOIN customers c ON c.id = o.customer_id
   WHERE o.id = $1::uuid AND ${EMAIL_GIVEN('c.email')}
  UNION ALL
  ${INVITE_SELECT}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY kind DESC, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W105 (item 5): the waiver invite of a guest added at the desk, in the caller's transaction: the row a guest added online
 * gets, and no confirmation to the booker. `orderId`: the order that added them, or null when nothing was paid.
 */
const QUEUE_INVITE_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
${INVITE_SELECT}
ON CONFLICT (key) DO NOTHING
RETURNING key`
export async function queueDeskGuestInvite(tx: Tx, added: { orderId: string | null; guestId: string | null }): Promise<string | null> {
  if (added.guestId === null) return null
  return (await tx.query<{ key: string }>(QUEUE_INVITE_SQL, [added.orderId, added.guestId]))[0]?.key ?? null
}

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
  /** The session it was on, for when it was. Null only on a booking the import from Wix moved (W114): `wasAt` says when. */
  from: string | null
  /** W114: when a booking the import moved was on Wix, with London's offset ("2027-01-03T17:00:00+00:00"). It was 60 minutes. */
  wasAt?: string
  /**
   * W92z2 (M-two-moves): which move of the booking this is, from its second on (its `booking.move` rows, counted when the
   * email is owed). A booking's moved rows are read in this order when one is sent (compose.ts): a row's time is its
   * transaction's start, which two presses can have the other way round. Left out on a first move's row, and on every row
   * written before this: those read as the earliest, in the order they were written.
   */
  revision?: number
  /** What they paid for the difference, as money text ("5.50"); "0.00" when nothing. */
  paid?: string
  /** What went to their store credit, the same. */
  storeCredit?: string
  /** W92p: a desk move's money that went back to the card, the same; left out when none did (online, never). */
  card?: string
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
 * W92z2: `moves` is the booking's `booking.move` rows by now (every way a move is owed its emails writes its own row
 * first, under the booking's lock), kept as `revision` from the second on; `$6`: who moved it, when it wasn't the
 * customer (`{"by": "desk"}`; N-emails 1), on every row.
 */
const QUEUE_MOVED_SQL = `
WITH counted AS (
  SELECT b.id, b.session_id, b.customer_id, ${bookingMovesSql('b.id')} AS moves
    FROM bookings b
   WHERE b.id = $1::uuid
),
b AS (
  SELECT b.id, btrim(c.email) AS customer_email, COALESCE($3::uuid, ${MADE_BY('b.id')}) AS order_id,
         jsonb_build_object('to', b.session_id, 'from', $4::uuid)
           || CASE WHEN b.moves > 1 THEN jsonb_build_object('revision', b.moves) ELSE '{}'::jsonb END AS moved
    FROM counted b JOIN customers c ON c.id = b.customer_id
),
owed AS (
  SELECT 'booking_moved:' || b.id || ':' || $2::text AS key, 'booking_moved' AS kind, b.id AS subject_id, b.customer_email AS recipient,
         jsonb_build_object('move', b.moved || $5::jsonb) || $6::jsonb AS details, b.order_id, 0 AS sort
    FROM b
   WHERE ${EMAIL_GIVEN('b.customer_email')} AND ${KIND_LIVE('booking_moved')}
  UNION ALL
  SELECT 'guest_booking_moved:' || bg.id || ':' || $2::text, 'guest_booking_moved', bg.id, btrim(bg.guest_email),
         jsonb_build_object('row', 'guest', 'move', b.moved) || $6::jsonb, b.order_id, 1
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
  /** W92p: a desk move's money that went back to the card. */
  card?: number
  credit: NonNullable<MovedFacts['credit']> | null
  /**
   * W92z2 (N-emails 1): a move staff made at the desk, kept on its rows as a desk cancel's is (`details.by`), so a guest
   * isn't told the booker moved it. Left out for the customer's own move online.
   */
  by?: 'desk'
}

/** The emails a move owes (the customer's own; W92p: or the desk's), in the transaction that makes it. Answers the keys this call wrote. */
export async function queueMovedEmails(tx: Tx, move: MovedByCustomer): Promise<string[]> {
  const card = move.card ?? 0
  const theirs: Pick<MovedFacts, 'paid' | 'storeCredit' | 'card' | 'credit'> = {
    paid: move.paid.toFixed(2),
    storeCredit: move.storeCredit.toFixed(2),
    ...(card > 0.005 ? { card: card.toFixed(2) } : {}),
    credit: move.credit,
  }
  const by = move.by ? { by: move.by } : {}
  return (await tx.query<{ key: string }>(QUEUE_MOVED_SQL, [move.bookingId, move.moveId, move.orderId, move.fromSessionId, theirs, by])).map((row) => row.key)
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

/**
 * W92p (item 4): an event whose start or end staff changed (catalog/events.ts, setEventDetails), in the edit's own
 * transaction, before its `event.details_set` row is written: so the revision the edit makes is the one counted now and
 * one more. `$1`: the event; `$2`: its start before the change, kept for the email's "It was" line. `event_moved` to the customer of each confirmed event booking, and `guest_event_moved` to each
 * of its attendees still on it with an email that isn't the booker's. Each is keyed by that revision, so a second change
 * of its time is an email of its own and one change is never two. Nothing of the money: the price stays as it was.
 * W92z2 (M-end-only, M-two-moves): `$3`: its end before the change, kept beside the start (`wasEnd`), so the email can
 * tell a change of the finishing time alone from a move, and a time changed and changed back from either.
 */
const QUEUE_EVENT_MOVED_SQL = `
WITH eb AS (
  SELECT eb.id, btrim(c.email) AS customer_email, ${eventRevisionSql('eb.event_id')} + 1 AS revision,
         (SELECT l.order_id FROM order_line_items l WHERE l.event_booking_id = eb.id AND l.item_type = 'event' ORDER BY l.created_at, l.id LIMIT 1) AS order_id
    FROM event_bookings eb JOIN customers c ON c.id = eb.customer_id
   WHERE eb.event_id = $1::uuid AND eb.status = 'confirmed' AND c.closed_at IS NULL
),
owed AS (
  SELECT 'event_moved:' || eb.id || ':' || eb.revision AS key, 'event_moved' AS kind, eb.id AS subject_id, eb.customer_email AS recipient,
         jsonb_build_object('eventMove', jsonb_build_object('revision', eb.revision, 'was', $2::text, 'wasEnd', $3::text)) AS details, eb.order_id, 0 AS sort
    FROM eb
   WHERE ${EMAIL_GIVEN('eb.customer_email')} AND ${KIND_LIVE('event_moved')}
  UNION ALL
  SELECT 'guest_event_moved:' || ea.id || ':' || eb.revision, 'guest_event_moved', ea.id, btrim(ea.email),
         jsonb_build_object('row', 'attendee', 'eventMove', jsonb_build_object('revision', eb.revision, 'was', $2::text, 'wasEnd', $3::text)), eb.order_id, 1
    FROM eb
    JOIN event_attendees ea ON ea.event_booking_id = eb.id
   WHERE ea.cancelled_at IS NULL AND ea.attendee_type <> 'account_holder'
     AND ${EMAIL_GIVEN('ea.email')} AND ${NOT_THE_BOOKERS('ea.email', 'eb.customer_email')}
     AND ${KIND_LIVE('guest_event_moved')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** What an event's new time is, on its moved emails' rows (`details.eventMove`): the revision it made, and the start and end it had. */
export interface EventMovedFacts {
  revision: number
  /** The start before the change, as the edit's `before` holds it (an ISO moment); null when it had none. */
  was: string | null
  /** W92z2: the end before the change, the same; null when it had none. Not on a row written before this (its end then isn't known). */
  wasEnd?: string | null
}

/**
 * The emails an event's new time owes, in the edit's transaction (before its audit row). `was`: its start before the
 * change; `wasEnd` (W92z2): its end before it. Answers the keys this call wrote.
 */
export async function queueEventMovedEmails(tx: Tx, eventId: string, was: string | null, wasEnd: string | null): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_EVENT_MOVED_SQL, [eventId, was, wasEnd])).map((row) => row.key)
}

/** The email a customer's own payment for a Payment needed booking owes, in the transaction that confirms it. Answers its key. */
export async function queueConfirmedEmail(tx: Tx, booking: { bookingId: string; orderId: string | null; paid: number }): Promise<string[]> {
  const facts: ConfirmedFacts = { paid: booking.paid.toFixed(2) }
  return (await tx.query<{ key: string }>(QUEUE_CONFIRMED_SQL, [booking.bookingId, booking.orderId, { ...facts }])).map((row) => row.key)
}
