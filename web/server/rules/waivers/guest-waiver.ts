// Brief W89e (the W89a plan's W89e row; 6.3, 7; L11; WQ94, WQ132, WQ135): a guest's own waiver page, opened by the
// link emailed to them (W89f sends it), with no sign-in: the link is who they are (link-token.ts). One row only: a
// session guest's place (`booking_guests`) or an event attendee's (`event_attendees`).
//
// What the page is (the database decides, never the link):
//  - `sign`: the booking is live (a session booking not cancelled; an event booking confirmed, the place and the event
//    not cancelled) and its session or event hasn't ended (London's wall clock), and the waiver isn't signed (for an
//    event with its own waiver, that one too, at the event's current version);
//  - `signed`: it is signed (by this link, at checkout, or by staff), however long ago, while the link lasts (400 days,
//    WQ135: the signed copy's email links here). A cancelled booking's is no longer valid, signed or not;
//  - `no_longer_valid`: anything else, with nothing of the booking in it (a removed guest's row is gone, so its link
//    opens nothing).
// The answer holds what the page shows and no more (W89a plan 7): the guest's own name and email, the booker's name,
// the session or event, and what was signed. Never another guest, a price, or a date of birth. W90d3 (WQ179): and
// whether the guest's own email already has an account (`guest.hasAccount`, one yes or no, nothing else of it), so the
// signed page offers no "Create an account" to someone who has one. Safe to say: the page opens only by that guest's
// own signed link.
//
// Sign (`email_link`, plan 6.3) records the waiver on that row only: the Health & Safety page's version now (WQ157: its
// Last updated date, read from Sanity as T1 reads it at checkout; unreadable, nothing is written), and for an event
// with its own waiver that one too, at the event's version (as staff check it). The booking (or the event) is held FOR
// SHARE first, then one guarded statement, so a cancel at the same moment is either before (nothing signed) or after;
// a waiver already signed keeps how and when it was signed (safe twice). An audit row says it was the guest's link.
import 'server-only'
import type { WaiverViewOutput } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import type { WaiverLinkKind } from '@/server/http/link-token'
import { HOLD_BOOKING_OF_GUEST_SQL } from '@/server/rules/bookings/admin'
import { calendarFacts, calendarRevisionSql, eventRevisionSql } from '@/server/rules/orders/order-view'
import { HEALTH_AND_SAFETY_SLUG } from '@/server/rules/orders/waiver-version'
import { WAIVER_WORDS } from '@/server/rules/orders/website-words'
import { ENDED_SQL } from '@/server/rules/events/cancel-event'
import { EXTRA_WAIVER_OUTSTANDING_SQL, HOLD_EVENTS_OF_ATTENDEES_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { queueSignedWaiverEmail } from '@/server/rules/email/outbox'
import { OWN_CALENDAR_ENTRY } from '@/server/rules/email/sql'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { placeCalendarFacts, type CalendarFacts } from '@/lib/calendar/ics'

/** The method a waiver signed from the guest's link records (waivers/methods.ts: the customer channel's one). */
export const GUEST_WAIVER_METHOD = 'email_link'

/** A waiver link's row, as the route found it fitted. */
export interface WaiverRow {
  kind: WaiverLinkKind
  rowId: string
}

const utcIso = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * W90d3 (WQ179): the place's own email already has an account. The checkout's own meaning of it (WQ140,
 * `checkoutEmailOnFile` in orders/website-order.ts): a customer record with the email in any case, with a login yet or
 * not (a member imported, a customer staff served, a past guest checkout: sign-in links such a record the first time,
 * so there is nothing left to create). The email as the place holds it, less the spaces round it (as its emails are
 * sent, email/outbox.ts); none, or a blank one, has no account. guest-waiver-account.test.ts holds this and the
 * checkout's check to one answer for the same email.
 */
const HAS_ACCOUNT_SQL = (email: string): string =>
  `(COALESCE(btrim(${email}), '') <> '' AND EXISTS (SELECT 1 FROM customers held WHERE lower(held.email) = lower(btrim(${email}))))`

/** A session guest's place, its booking and session, and who booked it. */
const GUEST_SQL = `
SELECT bg.guest_name AS name, bg.guest_email AS email, ${HAS_ACCOUNT_SQL('bg.guest_email')} AS has_account,
       (bg.waiver_accepted IS TRUE) AS signed, bg.waiver_version AS signed_version,
       ${utcIso('bg.waiver_accepted_at')} AS signed_at,
       b.id AS booking_id, (b.status = 'cancelled') AS cancelled, btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       ${SESSION_NAME_SQL} AS title, st.sanity_service_type_id AS sanity_id, st.booking_type, ${londonIso('s.start_time')} AS starts_at,
       ${londonIso('s.end_time')} AS ends_at, (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes,
       (s.end_time <= ${LONDON_WALL_CLOCK_NOW_SQL}) AS ended, ${calendarRevisionSql('b.id')} AS revision,
       ${OWN_CALENDAR_ENTRY('bg.guest_type', 'bg.guest_email', 'btrim(c.email)')} AS own_entry
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE bg.id = $1::uuid`

/** An event attendee's place, its booking and event, and who booked it. */
const ATTENDEE_SQL = `
SELECT ea.name, ea.email, ${HAS_ACCOUNT_SQL('ea.email')} AS has_account,
       (ea.waiver_accepted IS TRUE) AS standard_signed, ea.waiver_version AS signed_version,
       ${utcIso('ea.waiver_accepted_at')} AS signed_at,
       (e.has_extra_waiver AND NOT ${EXTRA_WAIVER_OUTSTANDING_SQL}) AS extra_signed, ea.event_waiver_version AS extra_signed_version,
       ${utcIso('ea.event_waiver_accepted_at')} AS extra_signed_at,
       eb.id AS booking_id, (eb.status <> 'confirmed' OR ea.cancelled_at IS NOT NULL OR e.cancelled_at IS NOT NULL) AS cancelled,
       btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       e.name AS title, e.sanity_event_id AS sanity_id, e.has_extra_waiver, e.extra_waiver_version, e.needs_disclaimer,
       ${londonIso('e.starts_at')} AS starts_at, ${londonIso('e.ends_at')} AS ends_at, ${ENDED_SQL} AS ended,
       ${eventRevisionSql('e.id')} AS revision,
       ${OWN_CALENDAR_ENTRY('ea.attendee_type', 'ea.email', 'btrim(c.email)')} AS own_entry
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE ea.id = $1::uuid`

interface PlaceRow {
  name: string
  email: string | null
  has_account: boolean
  signed_version: string | null
  signed_at: string | null
  booking_id: string
  cancelled: boolean
  booked_by: string
  title: string
  sanity_id: string | null
  starts_at: string | null
  ends_at: string | null
  ended: boolean
  /** W92z2 (M-cal-uid): the place's calendar files are an entry of its own (email/sql.ts, OWN_CALENDAR_ENTRY). */
  own_entry: boolean
}
/** W94a: `revision`, the booking's calendar revision (orders/order-view.ts, calendarRevisionSql). */
type GuestRow = PlaceRow & { signed: boolean; booking_type: string | null; minutes: number; revision: number }
type AttendeeRow = PlaceRow & {
  standard_signed: boolean
  extra_signed: boolean
  extra_signed_version: string | null
  extra_signed_at: string | null
  has_extra_waiver: boolean
  extra_waiver_version: string | null
  /** W90d4 (WQ178): the event asks for the Sauna & Cold Plunge Disclaimer (its own switch, events.needs_disclaimer). */
  needs_disclaimer: boolean
  /** W92p: the event's calendar revision (orders/order-view.ts, eventRevisionSql). */
  revision: number
}

export const NO_LONGER_VALID: WaiverViewOutput = { state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }

const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? ''

/**
 * W92z2 (the W92z audit's M-cal-uid): Add to calendar's facts for a place's page, and for its signed copy's file
 * (email/compose.ts makes it from this read). A guest's or attendee's place with an address of its own is its own
 * calendar entry (`place-<id>`), the one its reminder, its moved email and its cancel then change, so that a cancel for
 * one place never takes another's entry. Any other place (the booker's own, one with the booker's address or none)
 * keeps the booking's entry, as before: no guest email ever goes to it, and the booker's own files change that one.
 */
const pageCalendar = (place: PlaceRow, rowId: string, facts: CalendarFacts | null): CalendarFacts | null => (facts && place.own_entry ? placeCalendarFacts(facts, rowId) : facts)

/** The guest as their page shows them: their own name and email, and whether that email already has an account (WQ179). */
const guestOf = (place: PlaceRow): NonNullable<WaiverViewOutput['guest']> => ({ firstName: firstNameOf(place.name), name: place.name, email: place.email, hasAccount: place.has_account })

/** One row's page, or no longer valid. */
export async function readWaiverView(db: Queryable, row: WaiverRow): Promise<WaiverViewOutput> {
  if (row.kind === 'guest') {
    const [place] = await db.query<GuestRow>(GUEST_SQL, [row.rowId])
    if (!place || place.cancelled) return NO_LONGER_VALID
    const state = place.signed ? 'signed' : place.ended ? 'no_longer_valid' : 'sign'
    if (state === 'no_longer_valid') return NO_LONGER_VALID
    return {
      state,
      guest: guestOf(place),
      bookedBy: place.booked_by,
      booking: {
        kind: 'session',
        name: place.title,
        sanityId: place.sanity_id,
        startsAt: place.starts_at,
        endsAt: place.ends_at,
        minutes: place.minutes,
        type: place.booking_type === 'public' || place.booking_type === 'private' ? place.booking_type : null,
        calendar: pageCalendar(place, row.rowId, place.starts_at ? calendarFacts('booking', place.booking_id, place.title, place.starts_at, place.ends_at, place.revision) : null),
      },
      waivers: {
        healthAndSafety: { slug: HEALTH_AND_SAFETY_SLUG, signed: place.signed ? { version: place.signed_version, at: place.signed_at } : null },
        event: null,
      },
    }
  }
  const [place] = await db.query<AttendeeRow>(ATTENDEE_SQL, [row.rowId])
  if (!place || place.cancelled) return NO_LONGER_VALID
  // W90d4 (WQ178): what this place is asked for. The standard waiver only while the event's own switch is on; the
  // event's own waiver when it has one. Asked for nothing, a place that signed something before the switch went off
  // still shows it; one that signed nothing has no page at all (no email is sent for it either).
  const standardOwed = place.needs_disclaimer && !place.standard_signed
  const extraOwed = place.has_extra_waiver && !place.extra_signed
  const somethingSigned = place.standard_signed || place.extra_signed
  const state = standardOwed || extraOwed ? (place.ended ? 'no_longer_valid' : 'sign') : somethingSigned ? 'signed' : 'no_longer_valid'
  if (state === 'no_longer_valid') return NO_LONGER_VALID
  // To sign, the Health & Safety waiver is part of the page only when the event asks for it; signed, also when one
  // was signed before the switch went off (it stays as it is).
  const standardOnPage = place.needs_disclaimer || (state === 'signed' && place.standard_signed)
  return {
    state,
    guest: guestOf(place),
    bookedBy: place.booked_by,
    booking: {
      kind: 'event',
      name: place.title,
      sanityId: place.sanity_id,
      startsAt: place.starts_at,
      endsAt: place.ends_at,
      minutes: null,
      type: null,
      calendar: pageCalendar(place, row.rowId, place.starts_at ? calendarFacts('event', place.booking_id, place.title, place.starts_at, place.ends_at, place.revision) : null),
    },
    waivers: {
      healthAndSafety: standardOnPage ? { slug: HEALTH_AND_SAFETY_SLUG, signed: place.standard_signed ? { version: place.signed_version, at: place.signed_at } : null } : null,
      event: place.has_extra_waiver
        ? {
            sanityEventId: place.sanity_id,
            version: place.extra_waiver_version,
            signed: place.extra_signed ? { version: place.extra_signed_version, at: place.extra_signed_at } : null,
          }
        : null,
    },
  }
}

/** Signs a session guest's waiver: only while the booking is live and the session hasn't ended. `$2` the version. */
const SIGN_GUEST_SQL = `
UPDATE booking_guests bg
   SET waiver_accepted = true, waiver_accepted_at = now(), waiver_method = '${GUEST_WAIVER_METHOD}', waiver_version = $2::text
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
 WHERE bg.id = $1::uuid AND b.id = bg.booking_id AND b.status <> 'cancelled' AND bg.waiver_accepted IS NOT TRUE
   AND s.end_time > ${LONDON_WALL_CLOCK_NOW_SQL}
RETURNING bg.booking_id, bg.waiver_version`

/**
 * Signs an event attendee's waivers: the standard one (kept as it was when already signed) and the event's own when it
 * has one, at its current version (as the desk records it). Only while the place, the booking and the event are live
 * and the event hasn't ended, and only when something is still to sign. `$2` the Health & Safety version.
 * W90d4 (WQ178): the standard one only on an event that asks for it (STANDARD_WAIVER_OUTSTANDING_SQL): with the
 * event's switch off it is left exactly as it is and only the event's own is signed, and `$2` is then null. Sign runs
 * it only once it has seen, under the event's hold, that the switch is as its own read found it (signGuestWaiver), so
 * an event that asks for the standard waiver always comes with a version.
 */
const SIGN_ATTENDEE_SQL = `
UPDATE event_attendees ea
   SET waiver_accepted = ea.waiver_accepted OR e.needs_disclaimer,
       waiver_accepted_at = CASE WHEN ${STANDARD_WAIVER_OUTSTANDING_SQL} THEN now() ELSE ea.waiver_accepted_at END,
       waiver_method = CASE WHEN ${STANDARD_WAIVER_OUTSTANDING_SQL} THEN '${GUEST_WAIVER_METHOD}' ELSE ea.waiver_method END,
       waiver_version = CASE WHEN ${STANDARD_WAIVER_OUTSTANDING_SQL} THEN $2::text ELSE ea.waiver_version END,
       event_waiver_accepted = CASE WHEN e.has_extra_waiver THEN true ELSE ea.event_waiver_accepted END,
       event_waiver_accepted_at = CASE WHEN ${EXTRA_WAIVER_OUTSTANDING_SQL} THEN now() ELSE ea.event_waiver_accepted_at END,
       event_waiver_method = CASE WHEN ${EXTRA_WAIVER_OUTSTANDING_SQL} THEN '${GUEST_WAIVER_METHOD}' ELSE ea.event_waiver_method END,
       event_waiver_version = CASE WHEN e.has_extra_waiver THEN e.extra_waiver_version ELSE ea.event_waiver_version END
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
 WHERE ea.id = $1::uuid AND eb.id = ea.event_booking_id AND eb.status = 'confirmed' AND ea.cancelled_at IS NULL AND e.cancelled_at IS NULL
   AND NOT ${ENDED_SQL}
   AND NOT (e.has_extra_waiver AND e.extra_waiver_version IS NULL)
   AND (${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL})
RETURNING ea.event_booking_id AS booking_id, ea.waiver_version, ea.event_waiver_version`

/**
 * What Sign needs from outside the database: the Health & Safety page's version now (waiver-version.ts), and (W89f, the
 * lead's change to W89e decision 1) the versions the page read and showed: the Health & Safety page's Last updated
 * date (W90c2, WQ157), and for an event with its own waiver, the event's waiver version as the page's read gave it.
 */
export interface SignWaiverDeps {
  waiverVersion: () => Promise<string | null>
  requestId: string
  /** W90d4 (WQ178): none when the page showed no Health & Safety waiver (an event that asks only its own). */
  pageVersion?: string | null | undefined
  pageEventVersion?: string | null | undefined
}

function unavailable(): ApiError {
  return new ApiError('CONFLICT', WAIVER_WORDS.waiver_unavailable, { details: { reason: 'waiver_unavailable', message: WAIVER_WORDS.waiver_unavailable } })
}

/** W89f: the waiver changed since the page read it: nothing signed; the page reads it again. */
function changed(): ApiError {
  return new ApiError('CONFLICT', WAIVER_WORDS.waiver_changed, { details: { reason: 'waiver_changed', message: WAIVER_WORDS.waiver_changed } })
}

/** W89f: the event's own waiver version under the event's hold (it can't change while held). W90d4 (WQ178): and its switch. */
const EVENT_WAIVER_VERSION_SQL = `
SELECT e.has_extra_waiver, e.extra_waiver_version, e.needs_disclaimer FROM event_attendees ea JOIN event_bookings eb ON eb.id = ea.event_booking_id JOIN events e ON e.id = eb.event_id WHERE ea.id = $1::uuid`

/**
 * POST /api/v1/shop/waivers/sign: the guest signs their own waiver. Not `sign` (already signed, or no longer valid):
 * nothing is written and the page as it is comes back (safe twice). Otherwise the Health & Safety version is read
 * (unreadable: refused, nothing written), then one transaction: the booking or event held, the guarded statement, the
 * audit row. Whatever happened, the answer is the page read again after it. W89f: the version the page read must be the
 * one now (and an event's own waiver's, checked under the event's hold), or nothing is signed (`waiver_changed`); a
 * signed row owes the guest their signed copy (outbox.ts), in the same transaction.
 */
export async function signGuestWaiver(db: Db, row: WaiverRow, deps: SignWaiverDeps): Promise<WaiverViewOutput> {
  const before = await readWaiverView(db, row)
  if (before.state !== 'sign') return before
  // An event whose own waiver's text hasn't reached the database yet can't be signed (as the desk refuses it).
  if (before.waivers?.event && before.waivers.event.version === null) throw unavailable()
  // W90d4 (WQ178): the Health & Safety waiver is this place's to sign only when the read says so (a session guest's
  // always; an event's while its own switch is on). What the page showed must be what is asked: a page that showed it
  // sends its version, one that showed the event's own waiver alone sends none. Either way round, nothing is signed
  // and the page reads again.
  const asksStandard = Boolean(before.waivers?.healthAndSafety)
  if ((typeof deps.pageVersion === 'string') !== asksStandard) throw changed()
  let version: string | null = null
  if (asksStandard) {
    version = await deps.waiverVersion()
    if (!version) throw unavailable()
    if (deps.pageVersion !== version) throw changed()
  }

  await db.transaction(async (tx) => {
    if (row.kind === 'guest') await tx.query(HOLD_BOOKING_OF_GUEST_SQL, [row.rowId])
    else {
      await tx.query(HOLD_EVENTS_OF_ATTENDEES_SQL, [[row.rowId]])
      const [event] = await tx.query<{ has_extra_waiver: boolean; extra_waiver_version: string | null; needs_disclaimer: boolean }>(EVENT_WAIVER_VERSION_SQL, [row.rowId])
      if (event?.has_extra_waiver && event.extra_waiver_version !== (deps.pageEventVersion ?? null)) throw changed()
      // W90d4 (WQ178): the event's switch moved between the read above and this hold (it can't move while held).
      if (event && event.needs_disclaimer !== asksStandard) throw changed()
    }
    const [signed] = await tx.query<{ booking_id: string; waiver_version: string | null; event_waiver_version?: string | null }>(
      row.kind === 'guest' ? SIGN_GUEST_SQL : SIGN_ATTENDEE_SQL,
      [row.rowId, version]
    )
    // Signed meanwhile, cancelled, removed or ended while this waited: nothing written; the page read again says which.
    if (!signed) return
    await audit.record(tx, {
      // The guest has no customer record of their own: their link is who they are.
      actorType: 'customer',
      actorId: null,
      action: row.kind === 'guest' ? 'booking.guest_waiver_set' : 'event_attendee.waiver_set',
      entityType: row.kind === 'guest' ? 'booking_guest' : 'event_attendee',
      entityId: row.rowId,
      requestId: deps.requestId,
      details: {
        accepted: true,
        channel: 'waiver_link',
        method: GUEST_WAIVER_METHOD,
        ...(row.kind === 'guest'
          ? { bookingId: signed.booking_id, version: signed.waiver_version }
          : {
              // W90d4 (WQ178): `extra`: an event that asks only its own waiver (the desk's own three words for which).
              which: before.waivers?.event ? (asksStandard ? 'both' : 'extra') : 'standard',
              eventBookingId: signed.booking_id,
              version: signed.waiver_version,
              eventWaiverVersion: signed.event_waiver_version ?? null,
            }),
      },
    })
    // W89f (W89e report, Noticed 1): the signed copy is owed, in this transaction, only because the guarded statement
    // signed the row (a sign that found it signed, cancelled or ended writes nothing, and owes nothing).
    await queueSignedWaiverEmail(tx, row.kind, row.rowId)
  })
  return readWaiverView(db, row)
}
