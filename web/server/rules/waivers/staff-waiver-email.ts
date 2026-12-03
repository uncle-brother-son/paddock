// Brief W90d5 item 2 (WQ187): Send waiver email, staff sending a guest the waiver invite by hand from the staff app: a
// session guest's place on the booking window, an event attendee's on the attendee list. Until now the only invite was
// the one a website order queues once paid (email/outbox.ts), so a place booked at the desk, or a guest who lost the
// email, had no way to be sent one.
//
// A press queues the same invite the order queues (kind `guest_waiver`, the same row: the same email, made as it is
// sent, and the same waiver page), under a key of its own (`guest_waiver:<row>:<press key>`, outbox.ts
// `inviteByHandKey`): a second press really sends a second email (Resend sends nothing twice under one key), and the
// same press sent again after no answer writes nothing. Only to the place's own email, never the booker's; only while
// the place still owes a waiver and its session or event hasn't ended: the waiver page's own rule (guest-waiver.ts,
// `readWaiverView`), in the same words, which the email asks again as it is sent (compose.ts), so a guest who signs
// in between is sent nothing. Never the booker's own place: the invite is worded for a guest someone else booked, and
// an order sends the booker none.
//
// Answered as data: `sent`, `nothing_to_sign` (signed, nothing asked of the place, or cancelled), `no_email`,
// `ended`. Refused: a place that isn't there (the waiver flags' own reasons and words) and the booker's own place
// (`account_holder`). One transaction: the booking (or the event) held FOR SHARE first, as the waiver flags and the
// guest's own Sign hold it, so a cancel at the same moment is either before (nothing sent) or after; the place read;
// and for `sent` the outbox row and an audit row (who, the place, the press's key and the outbox row's; never the
// address).
// The route sends the email straight after commit; the 5-minute schedule sends it if that can't.
import 'server-only'
import type { AdminAction, WaiverEmailOutcome, WaiverEmailRouteOutput } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db } from '@/server/db'
import { isUuid } from '@/server/rules/admin/locks'
import { adminRefusal, requireAdminPermission, type AdminActor } from '@/server/rules/admin/refusal'
import { HOLD_BOOKING_OF_GUEST_SQL } from '@/server/rules/bookings/admin'
import { BOOKING_ADMIN_NEW_WORDS } from '@/server/rules/bookings/admin-failure-messages'
import { inviteByHandKey, queueInviteByHand, type WaiverRowKind } from '@/server/rules/email/outbox'
import { EVENT_ADMIN_WORDS } from '@/server/rules/events/admin-failure-messages'
import { EXTRA_WAIVER_OUTSTANDING_SQL, HOLD_EVENTS_OF_ATTENDEES_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { ENDED_SQL } from '@/server/rules/events/cancel-event'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { STAFF_WAIVER_EMAIL_WORDS as WORDS } from './failure-messages'

/** A place as Send waiver email reads it, under its booking's (or event's) hold. */
export interface WaiverEmailPlace {
  /** The booker's own place (seat 1 of a session booking, the account holder's place at an event). */
  booker: boolean
  /** The booking is cancelled (an event: the booking isn't confirmed, or the place or the event is cancelled). */
  cancelled: boolean
  /** Something is still to sign: the waiver page's `sign` but for the end (guest-waiver.ts). */
  owed: boolean
  /** The session or event has ended (London's wall clock), as the waiver page says it. */
  ended: boolean
  /** The place's own email, less the spaces round it; null when there is none. */
  email: string | null
}

/**
 * A session guest's place. Owed and ended as the waiver page reads them (GUEST_SQL): not signed; the session's end on
 * London's wall clock. Exported for the race test's control (staff-waiver-email-postgres.test.ts).
 */
export const GUEST_PLACE_SQL = `
SELECT (bg.guest_type = 'account_holder') AS booker, (b.status = 'cancelled') AS cancelled,
       (bg.waiver_accepted IS NOT TRUE) AS owed, (s.end_time <= ${LONDON_WALL_CLOCK_NOW_SQL}) AS ended,
       NULLIF(btrim(bg.guest_email), '') AS email
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  JOIN sessions s ON s.id = b.session_id
 WHERE bg.id = $1::uuid`

/**
 * An event attendee's place. Owed as the waiver page and the order's invite read it (W90d4, WQ178): the standard waiver
 * while the event asks for it, or the event's own (at its current version); ended as the page reads it (ENDED_SQL).
 * Exported for the race test's control.
 */
export const ATTENDEE_PLACE_SQL = `
SELECT (ea.attendee_type = 'account_holder') AS booker,
       (eb.status <> 'confirmed' OR ea.cancelled_at IS NOT NULL OR e.cancelled_at IS NOT NULL) AS cancelled,
       COALESCE(${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL}, false) AS owed,
       ${ENDED_SQL} AS ended, NULLIF(btrim(ea.email), '') AS email
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
 WHERE ea.id = $1::uuid`

/**
 * What a press does for a place that isn't the booker's: nothing to sign (cancelled, or nothing owed), ended, no
 * email, or sent (to its own address). Sent exactly when the waiver page would ask the place to sign and there is an
 * address to send its link to (staff-waiver-email.test.ts holds the two together).
 */
export function waiverEmailOutcome(place: Pick<WaiverEmailPlace, 'cancelled' | 'owed' | 'ended' | 'email'>): { outcome: 'sent'; email: string } | { outcome: Exclude<WaiverEmailOutcome, 'sent'> } {
  if (place.cancelled || !place.owed) return { outcome: 'nothing_to_sign' }
  if (place.ended) return { outcome: 'ended' }
  return place.email ? { outcome: 'sent', email: place.email } : { outcome: 'no_email' }
}

/** The words for an outcome other than `sent`. */
function outcomeWords(kind: WaiverRowKind, outcome: Exclude<WaiverEmailOutcome, 'sent'>, place: WaiverEmailPlace): string {
  const words = WORDS[kind]
  if (outcome === 'nothing_to_sign') return place.cancelled ? words.cancelled : words.nothingToSign
  return outcome === 'ended' ? words.ended : words.noEmail
}

export interface WaiverEmailPress {
  actor: AdminActor
  requestId: string
  /** The route's Idempotency-Key: one per press. */
  pressKey: string | null
}

/**
 * Send waiver email on one place (`POST bookings/guests/:guestId/waiver-email`, `POST events/attendees/:attendeeId/waiver-email`).
 * Any active staff member. Answers what it did and, for `sent`, the outbox row's key to send now (null otherwise).
 */
export async function sendWaiverEmailByHand(db: Db, place: { kind: WaiverRowKind; rowId: string }, press: WaiverEmailPress): Promise<{ answer: WaiverEmailRouteOutput; queued: string | null }> {
  const guest = place.kind === 'guest'
  const action: AdminAction = guest ? 'booking.guest_waiver_emailed' : 'event_attendee.waiver_emailed'
  requireAdminPermission(press.actor, 'staff', action)
  if (!press.pressKey) throw new Error(`${action} was run without a key: its route must be idempotent.`)
  const pressKey = press.pressKey
  const notFound = () =>
    guest
      ? adminRefusal('NOT_FOUND', action, 'guest_not_found', BOOKING_ADMIN_NEW_WORDS.guestNotFound)
      : adminRefusal('NOT_FOUND', action, 'attendee_not_found', EVENT_ADMIN_WORDS.eventCheckIn.attendee_not_found)
  if (!isUuid(place.rowId)) throw notFound()

  return db.transaction(async (tx) => {
    if (guest) await tx.query(HOLD_BOOKING_OF_GUEST_SQL, [place.rowId])
    else await tx.query(HOLD_EVENTS_OF_ATTENDEES_SQL, [[place.rowId]])
    const [found] = await tx.query<WaiverEmailPlace>(guest ? GUEST_PLACE_SQL : ATTENDEE_PLACE_SQL, [place.rowId])
    if (!found) throw notFound()
    if (found.booker) throw adminRefusal('CONFLICT', action, 'account_holder', WORDS.accountHolder)
    const decided = waiverEmailOutcome(found)
    if (decided.outcome !== 'sent') return { answer: { outcome: decided.outcome, message: outcomeWords(place.kind, decided.outcome, found), email: null }, queued: null }

    // Written: an audit row says who sent it. Null: this press's email was queued already (its answer was lost and the
    // press was sent again under its key): it is still the one email, so nothing more is written.
    const written = await queueInviteByHand(tx, place.kind, place.rowId, pressKey, decided.email)
    if (written) {
      await audit.record(tx, {
        actorType: 'staff',
        actorId: press.actor.id,
        action,
        entityType: guest ? 'booking_guest' : 'event_attendee',
        entityId: place.rowId,
        requestId: press.requestId,
        details: { key: pressKey, outboxKey: written },
      })
    }
    return { answer: { outcome: 'sent', message: WORDS.sent(decided.email), email: decided.email }, queued: inviteByHandKey(place.rowId, pressKey) }
  })
}
