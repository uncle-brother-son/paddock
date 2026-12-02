import type { WaiverViewOutput } from '@/contracts/order-view'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { dayLine, londonDay, whenLine } from '@/lib/dates'
import type { CardPicture } from '@/lib/shop/cards'

// W90c: what a guest's waiver page draws of its booking, made from the Worker's waiver read (W89e: contracts/
// order-view.ts) and nothing else. Words only. When a session or an event is, is written the site's one way (WQ69:
// lib/dates.ts), on the desktop card as Figma draws it ("08:00 - Thursday 12 November") and in the phone's bar too,
// where Figma's component shows another form ("08:00 Thursday 12 November 2026").
//
// W90d3: and two things the read decides for the page: whether the signed page offers "Create an account" (WQ179), and
// whose picture the booking's card asks the site for (WQ180). W90d4: which waivers the page to sign asks (WQ178: an
// event whose disclaimer switch is off asks only its own), what Sign then sends, and whether the signed page offers a
// guest who has an account a way in (WQ184).

/** The booking as the page's card and the phone's bar show it (Figma "BookingCard" 1031:9462, "WaiverSummaryCard" 1031:11845). */
export type WaiverBooking = {
  /** The session's or the event's name: "Contrast Therapy". */
  title: string
  /** "08:00 - Thursday 12 November"; null for an event with no date yet. */
  when: string | null
  /** "60 min - Public - Booked by Bob Test": what the read gives of these, in that order. */
  note: string | null
  /** Add to calendar's facts; null when there is none to make (no date). */
  calendar: CalendarFacts | null
}

type Words = { minutes: (minutes: number) => string; publicKind: string; privateKind: string; bookedBy: (name: string) => string }

/** The page's booking, or null when the read holds none (a link no longer valid). */
export function waiverBooking(view: WaiverViewOutput, words: Words): WaiverBooking | null {
  const { booking } = view
  if (!booking) return null
  const parts = [
    booking.minutes === null ? null : words.minutes(booking.minutes),
    booking.type === 'public' ? words.publicKind : booking.type === 'private' ? words.privateKind : null,
    view.bookedBy ? words.bookedBy(view.bookedBy) : null,
  ].filter((part): part is string => part !== null)
  const when = booking.startsAt ? whenLine(booking.startsAt) : ''
  return { title: booking.name, when: when === '' ? null : when, note: parts.length > 0 ? parts.join(' - ') : null, calendar: booking.calendar }
}

/** The day the guest is expected, for "See you on Thursday 12 November."; null with no date. */
export function visitDay(view: WaiverViewOutput): string | null {
  const day = view.booking?.startsAt ? londonDay(view.booking.startsAt) : null
  const line = day ? dayLine(day) : ''
  return line === '' ? null : line
}

/**
 * W90d3 (WQ179): the email the signed page offers "Save your details / Create an account" for, or null when it offers
 * none. Offered to a guest with an email, while nobody is signed in on this browser, and only when no account has that
 * email already (the Worker's `hasAccount`: someone with an account has nothing to create).
 */
export function accountOffer(view: WaiverViewOutput, signedIn: boolean): string | null {
  const guest = view.guest
  return guest && guest.email && !signedIn && !guest.hasAccount ? guest.email : null
}

/**
 * W90d4 (WQ184): the email the signed page's "Have an account? Log in to see your bookings." is for, or null when the
 * line isn't shown. The mirror of `accountOffer`: a guest with an email that already has an account (the Worker's
 * `hasAccount`), while nobody is signed in on this browser. So a guest with an email is offered one or the other,
 * never both, and someone signed in neither.
 */
export function logInOffer(view: WaiverViewOutput, signedIn: boolean): string | null {
  const guest = view.guest
  return guest && guest.email && !signedIn && guest.hasAccount ? guest.email : null
}

/**
 * W90d4 (WQ178): what the page to sign asks, as the Worker's read says it. `healthAndSafety`: the club's own waiver
 * (the Sauna & Cold Plunge Disclaimer), which every session asks and every event too unless its own switch is off:
 * then the read's `waivers.healthAndSafety` is null. `event`: the event has a waiver of its own. An event that asks
 * neither has no page to sign (the Worker answers `no_longer_valid`).
 */
export function waiversAsked(view: WaiverViewOutput): { healthAndSafety: boolean; event: boolean } {
  const waivers = view.waivers
  return { healthAndSafety: Boolean(waivers?.healthAndSafety), event: Boolean(waivers?.event) }
}

/**
 * W90d4 (WQ178): the versions Sign sends: of what this page showed, and of nothing it didn't. `version`: the Health &
 * Safety page's Last updated date as the server drew it for this page (W90c2, WQ157), only when the read asks for that
 * waiver; null for an event that asks only its own, whatever the server read. `eventVersion`: the event's own, as the
 * read gave it; null with none. The Worker refuses a Sign whose versions are not what the place is asked now
 * (`waiver_changed`).
 */
export function signVersions(view: WaiverViewOutput, pageVersion: string | null): { version: string | null; eventVersion: string | null } {
  const asked = waiversAsked(view)
  return { version: asked.healthAndSafety ? pageVersion : null, eventVersion: asked.event ? (view.waivers?.event?.version ?? null) : null }
}

/** The one tick's words, for what the page asks: the club's waiver, the club's and the event's, or the event's alone (W90d4). */
export function confirmWords(view: WaiverViewOutput, words: { confirm: string; confirmWithEvent: string; confirmEventOnly: string }): string {
  const asked = waiversAsked(view)
  return !asked.healthAndSafety && asked.event ? words.confirmEventOnly : asked.event ? words.confirmWithEvent : words.confirm
}

/**
 * W90d3 (WQ180): the event whose picture the booking's card shows, by its Sanity id: all the page asks the site's
 * server for (app/waiver/actions.ts), and nothing of the guest or their link. Null: nothing to ask, so the plain box.
 * That is an event with no Sanity id, and every session (a session's is `pictureSessionOf`'s, W90d4).
 */
export function pictureEventOf(view: WaiverViewOutput): string | null {
  const booking = view.booking
  return booking && booking.kind === 'event' && booking.sanityId ? booking.sanityId : null
}

/**
 * W90d4 (WQ183): the session type whose picture a session's booking card shows, by its Sanity id (the read's
 * `booking.sanityId` is the service type's for a session): its first Sanity image, the picture the bag and the
 * confirmation show for the same session. Null for an event (`pictureEventOf`'s), a session type with no Sanity id,
 * or no booking: nothing to ask, so the plain box.
 */
export function pictureSessionOf(view: WaiverViewOutput): string | null {
  const booking = view.booking
  return booking && booking.kind === 'session' && booking.sanityId ? booking.sanityId : null
}

/**
 * How the page asks for that picture: the site's server action, or a story's own answer. The event's first gallery
 * picture as a card draws it (lib/shop/cards.ts: 4 by 5, the card's own box), or none. It never fails the page: no
 * answer is the plain box. W90d4 (WQ183): a session's is asked the same way, by its session type's Sanity id.
 */
export type ReadEventPicture = (sanityEventId: string) => Promise<{ picture: CardPicture | null }>

/** An event's extra waiver as its paragraphs: plain text an editor typed, a paragraph for each blank line between (as the Event page draws it). */
export function waiverParagraphs(text: string | null): string[] {
  return (text ?? '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '')
}
