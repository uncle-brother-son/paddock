// Brief W92f (the W92 plan's 5.2): the emails a customer's own cancel online owes, written into the outbox (outbox.ts)
// in the cancel's own transaction once it has done everything, so they exist exactly when the cancel does: the
// customer's `booking_cancelled` or `event_booking_cancelled` (what came back), and `guest_booking_cancelled` to each
// guest with an email on the places it cancelled. Migration 044 lets the table hold the three kinds.
//
// W92p (D1, Wayne 14 Dec): a cancel made at the desk owes the same emails: staff's Cancel & Refund and Cancel & return
// credit, the club's (Block Session / Block Day, a whole event) and the Payment needed lapse. Written in the transaction
// that finishes the cancel (bookings/refunds.ts and events/cancel-places.ts, once the card's part is known; cancel.ts and
// cancel-places.ts when nothing goes back), and sent by the 5-minute schedule (the staff routes send nothing now). A
// guest's row says who cancelled (`by`), so a guest is never told the booker did it when staff or the club did.
//
// W92q (WQ262): the customer's row says who cancelled too (`by`: the desk, the club, or the lapse), and a guest taken off
// a session booking at the desk (Remove Guest) is owed their `guest_booking_cancelled` (queueRemovedGuestEmail).
//
// W92z2 (N-emails 5; Wayne, 14 Dec): the BOOKER is told when the desk takes a guest off their session booking
// (`booking_guest_removed`, written with the guest's own row: queueRemovedGuestEmail) or some, not all, of their event
// booking's places (`event_places_removed`, written with those places' guests' rows): who was taken off and what came
// back. Never for a customer's own cancel online (they see it on screen), nor a whole cancel (its own email says it).
// Migration 050 adds the two kinds: each is written only when the check names it (`KIND_LIVE`), so before 050 the
// removal is made all the same and the booker isn't emailed. (N-emails 2) A removed guest's row keeps the session they
// were on, so their email says that one, not where the booking has moved to by the time it goes.
//
// Kept out of outbox.ts on purpose. outbox.ts imports events/attendance.ts, whose own imports reach the cancels that
// write these rows (attendance.ts -> cancel-event.ts -> cancel-places.ts); a cancel importing outbox.ts closed that
// circle, and whenever attendance.ts was loaded first outbox.ts built its order SQL before attendance.ts's constants
// existed ("column "undefined" does not exist"). This file imports nothing that can reach back.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN, KIND_LIVE, NOT_THE_BOOKERS } from './sql'

/**
 * What a customer's cancel online gave back, kept on its email's row in `details.cancel`. These are the cancel's own
 * figures, which never change; everything else in the email (the session, the event, the names) is read when it is
 * sent, as every email is (compose.ts).
 */
export interface CancelledFacts {
  /** What went to the customer's store credit, as money text ("18.00"); "0.00" when nothing did. */
  storeCredit: string
  /** The session credit or pass session given back that can be used again; null when none was (or it can't be). */
  credit: 'membership_credit' | 'session_pass_credit' | null
  /** Add-on credits given back to the membership. */
  addOnCredits: number
  /** An event booking's: the places this cancel took. Left out on a session booking, whose party a cancel leaves as it was. */
  places?: number
  /** W92p: a desk cancel's money that went back to the card, as money text; left out when none did (online, never). */
  card?: string
  /** W92p: a desk cancel's cash handed back, as money text; left out when none was. */
  cash?: string
}

/**
 * W92p: who cancelled, on a guest's row: `desk` (staff) or `club` (Block Session / Block Day, a whole event). Left out
 * when the booker cancelled online, as before. W92q (WQ262): on the booker's row too, and `lapse` for the Payment needed
 * lapse (a booking not paid for by its deadline), which a guest is told as a desk cancel (W92p's D5).
 */
export type CancelledBy = 'desk' | 'club' | 'lapse'

/** W92q (WQ262): a session guest taken off a booking at the desk: their place's row is gone, so the row keeps these. */
export interface RemovedGuestFacts {
  /** The booking they were taken off. */
  booking: string
  /** Their name, as the place had it. */
  name: string
  /**
   * W92z2 (N-emails 2): the session the booking was on when they were taken off: the one their email names, wherever
   * the booking has moved to since. Not on a row written before this (it reads the booking's session as it is).
   */
  session?: string
}

/** W92p: the money facts as the emails keep them: card and cash only when some went that way. */
export const cancelledFacts = (money: { storeCredit: number; card: number; cash: number }, rest: Omit<CancelledFacts, 'storeCredit' | 'card' | 'cash'>): CancelledFacts => ({
  storeCredit: money.storeCredit.toFixed(2),
  ...(money.card > 0.005 ? { card: money.card.toFixed(2) } : {}),
  ...(money.cash > 0.005 ? { cash: money.cash.toFixed(2) } : {}),
  ...rest,
})

/**
 * The emails a session booking cancelled online owes. `$1` the booking, `$2` what came back (`details.cancel`), `$3` who
 * cancelled (`{"by": ...}`, or `{}` online; W92q: on the customer's row as well as each guest's). The
 * customer's `booking_cancelled:<booking>`, to their address when they have one; each guest's
 * `guest_booking_cancelled:<place>` (never the booker's own place), to the address their waiver went to. The order is
 * the one that made the booking, as the signed copy's. Only a booking that is cancelled: inside the cancel's own
 * transaction it is, and a call on anything else writes nothing. A booking is cancelled once, so each key once.
 */
const QUEUE_BOOKING_CANCELLED_SQL = `
WITH b AS (
  SELECT b.id, btrim(c.email) AS customer_email,
         (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = b.id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1) AS order_id
    FROM bookings b JOIN customers c ON c.id = b.customer_id
   WHERE b.id = $1::uuid AND b.status = 'cancelled'
),
owed AS (
  SELECT 'booking_cancelled:' || b.id AS key, 'booking_cancelled' AS kind, b.id AS subject_id, b.customer_email AS recipient,
         jsonb_build_object('cancel', $2::jsonb) || $3::jsonb AS details, b.order_id, 0 AS sort
    FROM b
   WHERE ${EMAIL_GIVEN('b.customer_email')}
  UNION ALL
  SELECT 'guest_booking_cancelled:' || bg.id, 'guest_booking_cancelled', bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb || $3::jsonb, b.order_id, 1
    FROM b
    JOIN booking_guests bg ON bg.booking_id = b.id
   WHERE bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND ${NOT_THE_BOOKERS('bg.guest_email', 'b.customer_email')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * The emails a customer's own cancel of a session booking owes, written in the cancel's own transaction, after it has
 * done everything (bookings/cancel.ts, cancelForCustomer). Answers the keys this call wrote.
 */
export async function queueBookingCancelledEmails(tx: Tx, bookingId: string, facts: CancelledFacts, by?: CancelledBy): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_BOOKING_CANCELLED_SQL, [bookingId, { ...facts }, by ? { by } : {}])).map((row) => row.key)
}

/**
 * W92z2 (N-emails 5): the first of the places a press took (the statement below's `$3`), as text: the first as the
 * booking holds its places (the order they were entered in: place-order.ts gives each its own `created_at`), whatever
 * order the caller lists them in, so the same press always makes the same key. Never the smallest id, which is chance
 * (the sweep's recordings showed it: one scenario's key changed from run to run). The list's own first if none of
 * them could be read, so it is never null (a null key would fail the cancel it is written in).
 */
const FIRST_PLACE_TAKEN = `COALESCE((SELECT taken.id::text FROM event_attendees taken WHERE taken.id = ANY($3::uuid[]) ORDER BY taken.created_at, taken.id LIMIT 1), ($3::uuid[])[1]::text)`

/**
 * The emails an event booking's places cancelled online owe. `$1` the event booking, `$2` what came back, `$3` the
 * places this cancel took, `$4` who cancelled (as the session's `$3`). The customer's `event_booking_cancelled:<event booking>` only once the booking itself is
 * cancelled (the website cancels the whole booking, WQ196; one place of several cancelled by a request of its own
 * leaves the booking, and the customer's email, for the cancel that ends it); each of those places' guests'
 * `guest_booking_cancelled:<place>` (never the booker's own place), to the address on the place. The order is the
 * event booking's, as the signed copy's.
 * W92z2 (N-emails 5): when the desk's press (`$4` names who) leaves the booking going, the customer is owed
 * `event_places_removed:<event booking>:<the first of the press's places>` instead: what came back, and the places taken
 * (`placesRemoved`; their names are read when it is sent). A place is cancelled once, so each press has a key of its own
 * (`FIRST_PLACE_TAKEN`).
 */
const QUEUE_EVENT_BOOKING_CANCELLED_SQL = `
WITH eb AS (
  SELECT eb.id, eb.status, btrim(c.email) AS customer_email,
         (SELECT l.order_id FROM order_line_items l WHERE l.event_booking_id = eb.id AND l.item_type = 'event' ORDER BY l.created_at, l.id LIMIT 1) AS order_id
    FROM event_bookings eb JOIN customers c ON c.id = eb.customer_id
   WHERE eb.id = $1::uuid
),
owed AS (
  SELECT 'event_booking_cancelled:' || eb.id AS key, 'event_booking_cancelled' AS kind, eb.id AS subject_id, eb.customer_email AS recipient,
         jsonb_build_object('cancel', $2::jsonb) || $4::jsonb AS details, eb.order_id, 0 AS sort
    FROM eb
   WHERE eb.status = 'cancelled' AND ${EMAIL_GIVEN('eb.customer_email')}
  UNION ALL
  SELECT 'event_places_removed:' || eb.id || ':' || ${FIRST_PLACE_TAKEN}, 'event_places_removed', eb.id, eb.customer_email,
         jsonb_build_object('cancel', $2::jsonb, 'placesRemoved', to_jsonb($3::uuid[])) || $4::jsonb, eb.order_id, 0
    FROM eb
   WHERE eb.status <> 'cancelled' AND $4::jsonb->>'by' IS NOT NULL AND cardinality($3::uuid[]) > 0
     AND ${EMAIL_GIVEN('eb.customer_email')} AND ${KIND_LIVE('event_places_removed')}
  UNION ALL
  SELECT 'guest_booking_cancelled:' || ea.id, 'guest_booking_cancelled', ea.id, btrim(ea.email), '{"row": "attendee"}'::jsonb || $4::jsonb, eb.order_id, 1
    FROM eb
    JOIN event_attendees ea ON ea.event_booking_id = eb.id
   WHERE ea.id = ANY($3::uuid[]) AND ea.cancelled_at IS NOT NULL AND ea.attendee_type <> 'account_holder'
     AND ${EMAIL_GIVEN('ea.email')} AND ${NOT_THE_BOOKERS('ea.email', 'eb.customer_email')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * The emails a customer's own cancel of event places owes, written in the cancel's own transaction after it has done
 * everything (events/cancel-places.ts, cancelEventPlacesForCustomer). Answers the keys this call wrote.
 */
export async function queueEventBookingCancelledEmails(tx: Tx, eventBookingId: string, placeIds: readonly string[], facts: CancelledFacts, by?: CancelledBy): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_EVENT_BOOKING_CANCELLED_SQL, [eventBookingId, { ...facts }, [...placeIds], by ? { by } : {}])).map((row) => row.key)
}

/**
 * W92q (WQ262): the email a guest taken off a session booking at the desk is owed: `guest_booking_cancelled:<place>`, to
 * the address the place had, when it had one and it isn't the booker's (as a cancel's guest rows). The place's row is
 * deleted by the removal, so the row keeps the booking and the guest's name (`details.removed`); the order is the one
 * that made the booking, as a cancel's. `$1` the booking, `$2` the place, `$3` its address, `$4` the guest's name.
 * W92z2: `removed` keeps the session the booking is on now too (N-emails 2: the one they were taken off). And the
 * booker's own row (N-emails 5): `booking_guest_removed:<place>`, about the booking, to their address when they have one,
 * whether or not the guest had an address, with what came back (`$5`, as a cancel's `details.cancel`).
 */
const QUEUE_REMOVED_GUEST_SQL = `
WITH b AS (
  SELECT b.id, btrim(c.email) AS customer_email,
         (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = b.id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1) AS order_id,
         jsonb_build_object('booking', b.id, 'name', $4::text, 'session', b.session_id) AS removed
    FROM bookings b JOIN customers c ON c.id = b.customer_id
   WHERE b.id = $1::uuid
),
owed AS (
  SELECT 'guest_booking_cancelled:' || $2::uuid AS key, 'guest_booking_cancelled' AS kind, b.order_id, $2::uuid AS subject_id, btrim($3::text) AS recipient,
         jsonb_build_object('row', 'guest', 'by', 'desk', 'removed', b.removed) AS details, 0 AS sort
    FROM b
   WHERE ${EMAIL_GIVEN('$3::text')} AND ${NOT_THE_BOOKERS('$3::text', 'b.customer_email')}
  UNION ALL
  SELECT 'booking_guest_removed:' || $2::uuid, 'booking_guest_removed', b.order_id, b.id, b.customer_email,
         jsonb_build_object('by', 'desk', 'cancel', $5::jsonb, 'removed', b.removed), 1
    FROM b
   WHERE ${EMAIL_GIVEN('b.customer_email')} AND ${KIND_LIVE('booking_guest_removed')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W92q (WQ262): the removed guest's email, written in the transaction that makes the removal final (bookings/remove-guest.ts
 * when nothing goes back to a card, refunds.ts's finish when something does), so a removal undone (its first card part
 * refused, the guest put back) owes nothing. Answers the keys this call wrote.
 * W92z2 (N-emails 5): and the booker's, in the same statement, with what the removal gave back (`money`).
 */
export async function queueRemovedGuestEmail(tx: Tx, bookingId: string, guest: { id: string; name: string; email: string | null }, money: { storeCredit: number; card: number }): Promise<string[]> {
  const back = cancelledFacts({ ...money, cash: 0 }, { credit: null, addOnCredits: 0 })
  return (await tx.query<{ key: string }>(QUEUE_REMOVED_GUEST_SQL, [bookingId, guest.id, guest.email, guest.name, { ...back }])).map((row) => row.key)
}
