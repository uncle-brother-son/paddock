// Brief W92p item 1 (WQ261): the booking reminder, 24 hours before a session or an event starts, written into the outbox
// (outbox.ts) by the 5-minute schedule (scheduled.ts) and sent by its drain straight after, as every owed email is.
//
// Who is owed one, each once for each start time (the key names the start, so a booking moved to a new time is reminded
// for it, and one moved back to a time it was reminded for is never reminded again):
//  - the booker of a confirmed session booking or event booking, while their Preferences "Booking reminders" tick is on
//    (customers.booking_reminders, 043): `booking_reminder:<booking or event booking>:<start>`;
//  - each guest on it with an email that isn't the booker's: a session guest's place, or an event attendee's place still
//    on it, unless that address asked for no reminders (reminder_opt_outs, 049: their reminder's "Don't send me
//    reminders" link): `guest_booking_reminder:<place>:<start>`. W92z2 (N-emails 6; Wayne, 14 Dec): nor when that address
//    is an open account's own with its Booking reminders tick off (`OWN_REMINDERS_OFF`); and that account ticking Booking
//    reminders back on takes its address off reminder_opt_outs (customer/account-details.ts, once migration 050 lets it).
// None for a booking (or a guest's place) that reached its time less than 24 hours before it: made, moved there (a
// `booking.move` row) or, for an event, its time changed (`event.details_set`) inside the 24 hours, or a guest added
// inside them. None for a cancelled booking, a cancelled place, a cancelled event, a closed account (its record's
// `closed_at`; a closed account's made-up address and an anonymised place's empty one get nothing either: compose.ts,
// TO_NOBODY, and EMAIL_GIVEN). A Payment needed booking gets none: it isn't confirmed until it is paid for.
// A reminder is due from 24 hours before the start until the start, so a run that was missed still owes it while there
// is time. The times are compared on London's wall clock, as the stored times are (time/london-day-sql.ts).
//
// Off unless ORDER_SWITCH names `booking_reminders` (order-switch.ts): then nothing is read and nothing written. The four
// kinds and the opt-out table are migration 049's: each row is written only when the check names its kind (`KIND_LIVE`).
//
// What the email says (the session, its time, length and people, the address, a waiver still to sign, the calendar file)
// is read when it is sent (compose.ts, bookingReminder), and it goes only while the booking is still at that start.
import 'server-only'
import type { Db, Queryable } from '@/server/db'
import { EXTRA_WAIVER_OUTSTANDING_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { kindsOn } from '@/server/rules/orders/order-switch'
import { EMAIL_GIVEN, EVENT_DETAILS_SET, KIND_LIVE, MOVE_CLAIM_OPEN, NOT_THE_BOOKERS } from './sql'

/** What a reminder's row keeps (`details.reminder`): a session's or an event's, and the start it is for (London's wall clock, as stored). */
export interface ReminderFacts {
  kind: 'session' | 'event'
  /** "2026-11-20T10:00", the key's own start. */
  start: string
}

/** How far ahead a reminder is due. */
export const REMINDER_HOURS = 24

/** Whether the switch names `booking_reminders`. */
export const bookingRemindersOn = (switchValue: string | undefined | null): boolean => kindsOn(switchValue).has('booking_reminders')

/** A stored time (London's wall clock, labelled UTC) as the key and the row write it. */
export const START_KEY_SQL = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')`
/** A real moment on London's wall clock, labelled UTC, as the stored times are. */
const WALL = (moment: string): string => `((${moment} AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC')`
const NOW = WALL('now()')
/** Due: the start within the next 24 hours, and still to come. */
const DUE = (start: string): string => `${start} > ${NOW} AND ${start} <= ${NOW} + interval '${REMINDER_HOURS} hours'`
/** Reached in time: `moment` (a real one) at or before 24 hours before the start. */
const IN_TIME = (moment: string, start: string): string => `${WALL(moment)} <= ${start} - interval '${REMINDER_HOURS} hours'`
/** When a booking last reached its session: made, or moved there. */
const BOOKING_REACHED = `GREATEST(b.created_at, (SELECT max(a.at) FROM audit_log a WHERE a.action = 'booking.move' AND a.entity_type = 'booking' AND a.entity_id = b.id::text))`
/** When an event booking last reached its event's time: made, or the event's start or end changed since. */
const EVENT_REACHED = `GREATEST(eb.created_at, (SELECT max(a.at) FROM audit_log a WHERE a.action = '${EVENT_DETAILS_SET}' AND a.entity_type = 'event' AND a.entity_id = e.id::text
            AND ((a.details->'before'->>'starts_at') IS DISTINCT FROM (a.details->'after'->>'starts_at')
              OR (a.details->'before'->>'ends_at') IS DISTINCT FROM (a.details->'after'->>'ends_at'))))`
/** An address that asked for no reminders. */
const OPTED_OUT = (email: string): string => `EXISTS (SELECT 1 FROM reminder_opt_outs o WHERE o.email = lower(btrim(${email})))`
/**
 * W92z2 (the W92z audit's N-emails 6; Wayne, 14 Dec 2026): an address that is an open account's own, with that account's
 * Preferences "Booking reminders" tick off: the tick is theirs for the reminders they would get as someone's guest too.
 * Matched as sign-in matches an address (trimmed, in any case). A closed account's record counts for nothing. Asked when a
 * guest's reminder is owed (below) and again when it is sent (compose.ts), as the booker's own tick is. `email`: a column.
 */
export const OWN_REMINDERS_OFF = (email: string): string =>
  `EXISTS (SELECT 1 FROM customers own WHERE lower(btrim(own.email)) = lower(btrim(${email})) AND own.closed_at IS NULL AND own.booking_reminders = false)`

// W92z2 (the W92z audit's N-screens 1): who is owed a reminder, apart from when it is due. The queue below reads these
// with its own "due now"; the booking pages' read (`guestRemindersToCome`) reads the same ones with "still to come", so
// what a page promises a guest ("We’ll remind Jim before your session.") is what the queue then writes.
/**
 * A session booking a reminder is owed on (`b`, its session `s`, its customer `c`): confirmed, its account open, on its
 * session 24 hours or more before it, and no cheaper move's card refund still to be recorded on it (N-emails 7, below).
 */
const SESSION_OWED = `b.status = 'confirmed' AND c.closed_at IS NULL AND ${IN_TIME(BOOKING_REACHED, 's.start_time')} AND NOT ${MOVE_CLAIM_OPEN('b.id')}`
/** An event booking one is owed on (`eb`, its event `e`, its customer `c`). */
const EVENT_OWED = `eb.status = 'confirmed' AND e.cancelled_at IS NULL AND e.starts_at IS NOT NULL AND c.closed_at IS NULL AND ${IN_TIME(EVENT_REACHED, 'e.starts_at')}`
/** A guest's place on a session booking (`bg`) that is owed one: `booker` is the booker's address, `start` the session's start. */
const GUEST_OWED = (booker: string, start: string): string =>
  `bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND ${NOT_THE_BOOKERS('bg.guest_email', booker)}
     AND NOT ${OPTED_OUT('bg.guest_email')} AND NOT ${OWN_REMINDERS_OFF('bg.guest_email')}
     AND ${IN_TIME('bg.created_at', start)} AND ${KIND_LIVE('guest_booking_reminder')}`
/** An attendee's place on an event booking (`ea`) that is owed one. */
const ATTENDEE_OWED = (booker: string, start: string): string =>
  `ea.cancelled_at IS NULL AND ea.attendee_type <> 'account_holder' AND ${EMAIL_GIVEN('ea.email')} AND ${NOT_THE_BOOKERS('ea.email', booker)}
     AND NOT ${OPTED_OUT('ea.email')} AND NOT ${OWN_REMINDERS_OFF('ea.email')}
     AND ${IN_TIME('ea.created_at', start)} AND ${KIND_LIVE('guest_booking_reminder')}`

/**
 * Every reminder due now, one statement. Nothing is read of a booking not due.
 * W92z2 (N-emails 7): none for a session booking while a cheaper move's card refund is still to be recorded on it
 * (`MOVE_CLAIM_OPEN`): the booking is on its new session already, but the move's own row (`booking.move`, which
 * `BOOKING_REACHED` reads) and its moved email are written only when the refund is (bookings/refunds.ts, R2: by the
 * press, or by reconcile when the press's own write failed). Until then nothing here says the booking reached that
 * session inside the 24 hours, and a reminder would go for it, before the email that says it moved. Recorded, the row
 * rules it out or leaves it owed, as for any move; undone, the booking is back where its reminder was owed.
 */
const QUEUE_DUE_SQL = `
WITH sessions_due AS (
  SELECT b.id, btrim(c.email) AS customer_email, c.booking_reminders, s.start_time AS start, ${START_KEY_SQL('s.start_time')} AS start_key,
         (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = b.id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1) AS order_id
    FROM bookings b
    JOIN sessions s ON s.id = b.session_id
    JOIN customers c ON c.id = b.customer_id
   WHERE ${SESSION_OWED} AND ${DUE('s.start_time')}
),
events_due AS (
  SELECT eb.id, btrim(c.email) AS customer_email, c.booking_reminders, e.starts_at AS start, ${START_KEY_SQL('e.starts_at')} AS start_key,
         (SELECT l.order_id FROM order_line_items l WHERE l.event_booking_id = eb.id AND l.item_type = 'event' ORDER BY l.created_at, l.id LIMIT 1) AS order_id
    FROM event_bookings eb
    JOIN events e ON e.id = eb.event_id
    JOIN customers c ON c.id = eb.customer_id
   WHERE ${EVENT_OWED} AND ${DUE('e.starts_at')}
),
owed AS (
  SELECT 'booking_reminder:' || d.id || ':' || d.start_key AS key, 'booking_reminder' AS kind, d.id AS subject_id, d.customer_email AS recipient,
         jsonb_build_object('reminder', jsonb_build_object('kind', 'session', 'start', d.start_key)) AS details, d.order_id, 0 AS sort
    FROM sessions_due d
   WHERE d.booking_reminders AND ${EMAIL_GIVEN('d.customer_email')} AND ${KIND_LIVE('booking_reminder')}
  UNION ALL
  SELECT 'booking_reminder:' || d.id || ':' || d.start_key, 'booking_reminder', d.id, d.customer_email,
         jsonb_build_object('reminder', jsonb_build_object('kind', 'event', 'start', d.start_key)), d.order_id, 1
    FROM events_due d
   WHERE d.booking_reminders AND ${EMAIL_GIVEN('d.customer_email')} AND ${KIND_LIVE('booking_reminder')}
  UNION ALL
  SELECT 'guest_booking_reminder:' || bg.id || ':' || d.start_key, 'guest_booking_reminder', bg.id, btrim(bg.guest_email),
         jsonb_build_object('row', 'guest', 'reminder', jsonb_build_object('kind', 'session', 'start', d.start_key)), d.order_id, 2
    FROM sessions_due d
    JOIN booking_guests bg ON bg.booking_id = d.id
   WHERE ${GUEST_OWED('d.customer_email', 'd.start')}
  UNION ALL
  SELECT 'guest_booking_reminder:' || ea.id || ':' || d.start_key, 'guest_booking_reminder', ea.id, btrim(ea.email),
         jsonb_build_object('row', 'attendee', 'reminder', jsonb_build_object('kind', 'event', 'start', d.start_key)), d.order_id, 3
    FROM events_due d
    JOIN event_attendees ea ON ea.event_booking_id = d.id
   WHERE ${ATTENDEE_OWED('d.customer_email', 'd.start')}
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W104 (item 14): a guest's waiver still to sign, 24 hours before: `guest_waiver_reminder:<place>:<start>`, one statement
 * (due-emails.ts runs it). On a reminder's own conditions (the booking or the event still on, reached in time, the address
 * not the booker's, its opt-out and its own account's tick respected), for the places that still have one to sign: an
 * event's while it asks for the club's waiver, or its own. No order is kept on the row: it is the guest's email, and the
 * booker's are found by their orders when they close their account (customer/closed-accounts.ts).
 */
export const guestWaiversDueSql = (insert: string, once: string): string => `
${insert}
SELECT 'guest_waiver_reminder:' || bg.id || ':' || ${START_KEY_SQL('s.start_time')}, 'guest_waiver_reminder', NULL::uuid, bg.id, btrim(bg.guest_email),
       jsonb_build_object('row', 'guest', 'reminder', jsonb_build_object('kind', 'session', 'start', ${START_KEY_SQL('s.start_time')}))
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN customers c ON c.id = b.customer_id
  JOIN booking_guests bg ON bg.booking_id = b.id
 WHERE ${SESSION_OWED} AND ${DUE('s.start_time')} AND ${GUEST_OWED('btrim(c.email)', 's.start_time')}
   AND bg.waiver_accepted IS NOT TRUE AND ${KIND_LIVE('guest_waiver_reminder')}
UNION ALL
SELECT 'guest_waiver_reminder:' || ea.id || ':' || ${START_KEY_SQL('e.starts_at')}, 'guest_waiver_reminder', NULL::uuid, ea.id, btrim(ea.email),
       jsonb_build_object('row', 'attendee', 'reminder', jsonb_build_object('kind', 'event', 'start', ${START_KEY_SQL('e.starts_at')}))
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
  JOIN event_attendees ea ON ea.event_booking_id = eb.id
 WHERE ${EVENT_OWED} AND ${DUE('e.starts_at')} AND ${ATTENDEE_OWED('btrim(c.email)', 'e.starts_at')}
   AND (${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL}) AND ${KIND_LIVE('guest_waiver_reminder')}
${once}`

export interface DueReminders {
  /** False when `booking_reminders` is off: nothing was read. */
  ran: boolean
  /** The keys this run wrote (a reminder already owed or sent is not written again). */
  keys: string[]
}

/** The 5-minute schedule's reminders: every one due now, written into the outbox. */
export async function queueDueReminders(db: Db, options: { orderSwitch: string | null }): Promise<DueReminders> {
  if (!bookingRemindersOn(options.orderSwitch)) return { ran: false, keys: [] }
  return { ran: true, keys: (await db.query<{ key: string }>(QUEUE_DUE_SQL)).map((row) => row.key) }
}

/** No reminder written yet for this place and this start: the queue's own key for it isn't in the outbox. */
const NOT_WRITTEN = (place: string, start: string): string => `NOT EXISTS (SELECT 1 FROM email_outbox x WHERE x.key = 'guest_booking_reminder:' || ${place} || ':' || ${START_KEY_SQL(start)})`

/** `$1`: the session booking, or the event booking. The places on it a guest's reminder is still to be written for. */
const GUESTS_TO_COME_SQL = {
  session: `
SELECT bg.id
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN customers c ON c.id = b.customer_id
  JOIN booking_guests bg ON bg.booking_id = b.id
 WHERE b.id = $1::uuid AND ${SESSION_OWED} AND s.start_time > ${NOW}
   AND ${GUEST_OWED('btrim(c.email)', 's.start_time')} AND ${NOT_WRITTEN('bg.id', 's.start_time')}`,
  event: `
SELECT ea.id
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
  JOIN event_attendees ea ON ea.event_booking_id = eb.id
 WHERE eb.id = $1::uuid AND ${EVENT_OWED} AND e.starts_at > ${NOW}
   AND ${ATTENDEE_OWED('btrim(c.email)', 'e.starts_at')} AND ${NOT_WRITTEN('ea.id', 'e.starts_at')}`,
} as const

/**
 * W92z2 (the W92z audit's N-screens 1): the guests' places on one session booking or event booking that a reminder is
 * still to be written for, as things stand now. The queue's own conditions (`SESSION_OWED` / `EVENT_OWED`, `GUEST_OWED`
 * / `ATTENDEE_OWED`), with "its start still to come and no reminder written for it yet" where the queue has "due now":
 * so a place named here is one the queue writes for when its 24 hours begin (or at its next run, inside them), unless
 * something changes first. The booking pages read it for their WaiverNote (customer/account-bookings.ts,
 * `reminderToCome`). Nobody while `booking_reminders` is off: nothing is read. A read: nothing is written.
 */
export async function guestRemindersToCome(db: Queryable, subject: { kind: 'session' | 'event'; id: string }, options: { orderSwitch: string | undefined | null }): Promise<Set<string>> {
  if (!bookingRemindersOn(options.orderSwitch)) return new Set()
  return new Set((await db.query<{ id: string }>(GUESTS_TO_COME_SQL[subject.kind], [subject.id])).map((row) => row.id))
}

/**
 * A guest's "Don't send me reminders": the address of the place `link` opened (read now, from the place) asks for no
 * more. `stopped` also when it already had; `no_longer_valid` when the place is gone or has no address left. One
 * statement: safe twice.
 */
const STOP_SQL = (kind: 'guest' | 'attendee'): string => `
WITH place AS (
  SELECT lower(btrim(${kind === 'guest' ? 'bg.guest_email' : 'ea.email'})) AS email
    FROM ${kind === 'guest' ? 'booking_guests bg' : 'event_attendees ea'}
   WHERE ${kind === 'guest' ? 'bg' : 'ea'}.id = $1::uuid AND ${EMAIL_GIVEN(kind === 'guest' ? 'bg.guest_email' : 'ea.email')}
), added AS (
  INSERT INTO reminder_opt_outs (email) SELECT email FROM place ON CONFLICT (email) DO NOTHING RETURNING email
)
SELECT (SELECT count(*) FROM place)::int AS places`

export async function stopReminders(db: Queryable, place: { kind: 'guest' | 'attendee'; rowId: string }, options: { orderSwitch: string | null }): Promise<'stopped' | 'no_longer_valid' | 'off'> {
  if (!bookingRemindersOn(options.orderSwitch)) return 'off'
  const [row] = await db.query<{ places: number }>(STOP_SQL(place.kind), [place.rowId])
  return row && row.places > 0 ? 'stopped' : 'no_longer_valid'
}
