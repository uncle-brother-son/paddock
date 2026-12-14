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
// Kept out of outbox.ts on purpose. outbox.ts imports events/attendance.ts, whose own imports reach the cancels that
// write these rows (attendance.ts -> cancel-event.ts -> cancel-places.ts); a cancel importing outbox.ts closed that
// circle, and whenever attendance.ts was loaded first outbox.ts built its order SQL before attendance.ts's constants
// existed ("column "undefined" does not exist"). This file imports nothing that can reach back.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN, NOT_THE_BOOKERS } from './sql'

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
 * W92p: who cancelled, on a guest's row: `desk` (staff, or the lapse of a booking not paid for in time) or `club` (Block
 * Session / Block Day, a whole event). Left out when the booker cancelled online, as before.
 */
export type CancelledBy = 'desk' | 'club'

/** W92p: the money facts as the emails keep them: card and cash only when some went that way. */
export const cancelledFacts = (money: { storeCredit: number; card: number; cash: number }, rest: Omit<CancelledFacts, 'storeCredit' | 'card' | 'cash'>): CancelledFacts => ({
  storeCredit: money.storeCredit.toFixed(2),
  ...(money.card > 0.005 ? { card: money.card.toFixed(2) } : {}),
  ...(money.cash > 0.005 ? { cash: money.cash.toFixed(2) } : {}),
  ...rest,
})

/**
 * The emails a session booking cancelled online owes. `$1` the booking, `$2` what came back (`details.cancel`). The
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
         jsonb_build_object('cancel', $2::jsonb) AS details, b.order_id, 0 AS sort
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
 * The emails an event booking's places cancelled online owe. `$1` the event booking, `$2` what came back, `$3` the
 * places this cancel took. The customer's `event_booking_cancelled:<event booking>` only once the booking itself is
 * cancelled (the website cancels the whole booking, WQ196; one place of several cancelled by a request of its own
 * leaves the booking, and the customer's email, for the cancel that ends it); each of those places' guests'
 * `guest_booking_cancelled:<place>` (never the booker's own place), to the address on the place. The order is the
 * event booking's, as the signed copy's.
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
         jsonb_build_object('cancel', $2::jsonb) AS details, eb.order_id, 0 AS sort
    FROM eb
   WHERE eb.status = 'cancelled' AND ${EMAIL_GIVEN('eb.customer_email')}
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
