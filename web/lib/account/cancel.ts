import type { CustomerBookingDetail, CustomerEventBookingDetail } from '@/contracts/customer-account'
import {
  customerBookingCancelQuoteSchema,
  customerEventCancelQuoteSchema,
  type CustomerBookingCancelOutput,
  type CustomerBookingCancelQuote,
  type CustomerEventCancelOutput,
  type CustomerEventCancelQuote,
} from '@/contracts/customer-cancels'
import { atLine } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { firstNameOf, listed, someMoney } from './bookings'
import { ACCOUNT_PRESSES, type AccountPresses } from './presses'
import { ACCOUNT_BOOKING_CHANGE_COPY as CHANGES, ACCOUNT_BOOKINGS_COPY as COPY, ACCOUNT_CANCEL_COPY as WORDS } from './words'
import { readAs, type AccountWrite, type AccountWrites } from './writes'

// W92f: cancelling online, as the account's booking and event booking pages offer it: the Cancel button and the note
// under the card's buttons (Figma 1060:7473, 1061:7499), the Cancel booking popup (1135:10658; the event's, G9, in its
// layout with the event's words, WQ196) and its toast. What a cancelled booking's page says came back is bookings.ts's
// (`cameBack`). Words only: every figure is the Worker's (the quote's, the cancel's), written the site's one way
// (`pounds`, WQ123). The cancel is always the whole booking, everything paid going to store credit (L-A5).

/**
 * A figure the Worker gives as a number (a cancel's quote and answer: W33's contract), written as money is ("£18",
 * "£4.50"): its own text, as `pounds` takes the reads' ("18", "4.5"), nothing worked out.
 */
const poundsOf = (amount: number): string => pounds(String(amount))

/** A guest the cancel emails (the Worker's rule, server/rules/email/cancel-emails.ts): a guest's place with an address. */
export type CancelGuest = { firstName: string; email: string }

/**
 * What the page's Cancel press needs. Offered only while the Worker says the page may (`offers.cancel`: confirmed, not
 * checked in, before its cut-off) and the press is built (WQ198, lib/account/presses.ts); the cancel's own rule
 * decides again when it is pressed, and its quote says why not in the Worker's words.
 */
export type CancelView = {
  kind: 'booking' | 'event'
  /** The booking's (or the event booking's) id, for the cancel's routes. */
  id: string
  /** The card's button: "Cancel Booking", "Cancel event booking" (as Figma types them). */
  button: string
  /** The popup's title and its primary button. */
  title: string
  confirm: string
  /** "Cancel Contrast Therapy at 08:00 on Thursday 12 November for 2 people?" */
  question: string
  /** The guests the cancel emails, by first name, in the order the page lists them. */
  guests: CancelGuest[]
}

/** The places of guests (never the booker's own) with an address. W92m: whom a move emails its new time to, too. */
export const guestsOf = (places: ReadonlyArray<{ holder: boolean; name: string; email: string | null }>): CancelGuest[] =>
  places.flatMap((place) => (!place.holder && place.email && place.email.trim() !== '' ? [{ firstName: firstNameOf(place.name), email: place.email }] : []))

/**
 * Whom the popup says the booking's cancel is sent to: each guest with an address, but not where it is the booker's own
 * (they get their own email), compared trimmed and in any case, as the Worker compares them. `booker`: the signed-in
 * customer's address (null when the page doesn't know it: then every guest with an address).
 */
export function toldOf(guests: readonly CancelGuest[], booker: string | null): string[] {
  const own = booker?.trim().toLowerCase() ?? null
  return guests.filter((guest) => guest.email.trim().toLowerCase() !== own).map((guest) => guest.firstName)
}

/** A session booking's Cancel press, while the page may offer it. */
export function bookingCancelOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): CancelView | null {
  if (!presses.cancel || !booking.offers.cancel) return null
  return {
    kind: 'booking',
    id: booking.bookingId,
    button: WORDS.cancelBooking,
    title: WORDS.title,
    confirm: WORDS.confirm,
    question: WORDS.question(booking.name, atLine(booking.startsAt) || null, COPY.peopleCount(booking.people)),
    guests: guestsOf(booking.places),
  }
}

/** An event booking's Cancel press (WQ196: the whole booking), while the page may offer it. */
export function eventCancelOf(booking: CustomerEventBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): CancelView | null {
  if (!presses.cancel || !booking.offers.cancel) return null
  return {
    kind: 'event',
    id: booking.eventBookingId,
    button: WORDS.cancelEventBooking,
    title: WORDS.eventTitle,
    confirm: WORDS.confirmEvent,
    question: WORDS.question(booking.name, booking.startsAt ? atLine(booking.startsAt) || null : null, COPY.peopleCount(booking.places)),
    guests: guestsOf(booking.attendees),
  }
}

/**
 * The note under a booking's buttons, in parts: words, and words that are a link (`href`), drawn as a link in running
 * text is (W92fg2, WQ218: "contact us" to the Contact page). Its words are the parts' words, in order.
 */
export type NoteView = ReadonlyArray<{ words: string; href: string | null }>

const plainNote = (words: string): NoteView => [{ words, href: null }]

/** WQ218's note once cancelling online has closed: its sentence, "contact us" a link to the Contact page. */
const closedNote = (note: { before: string; link: string; after: string }): NoteView => [
  { words: note.before, href: null },
  { words: note.link, href: WORDS.contactAddress },
  { words: note.after, href: null },
]

/**
 * A session booking's note under its buttons, while cancel is offered: "You can move or cancel until 08:00 on Wednesday
 * 11 November, 24 hours before your session." (W92m: the cancel alone, not drawn, where a move isn't offered: a private
 * session.) W92fg2 (WQ218, not drawn): once only its 24 hours stop it (the Worker's
 * `cancelClosed`), "It’s less than 24 hours until your session, so it can no longer be cancelled online. Please contact
 * us if you need help." Nothing otherwise, nor while the press isn't built.
 *
 * W92l: `addOnsUntil`, while the page offers Add Add-on ("06:00 on Thursday 12 November"), adds Figma's second sentence
 * after either: "You can add add-ons until 06:00 on Thursday 12 November." While a payment for the booking is still being
 * confirmed (the W92k review's item 4; not drawn) the Worker offers no change at all, and the note says only that.
 *
 * W92n (G8, not drawn): a Payment needed booking offers Pay now and nothing else, so its note is about that alone: "Pay by
 * 12:00 on Thursday 12 November to keep this booking. After that it will be cancelled."; once that has passed, that it
 * can't be paid for online any more, in WQ218's shape.
 */
export function bookingNoteOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES, addOnsUntil: string | null = null): NoteView | null {
  if (!presses.cancel) return null
  // A payment can be open on a booking that is over or cancelled too, where there is no change to wait for.
  if (booking.paymentOpen && (booking.tag === 'upcoming' || booking.tag === 'payment_needed')) return plainNote(CHANGES.paymentOpen)
  if (booking.tag === 'payment_needed') {
    if (!presses.payBooking) return null
    if (!booking.offers.pay) return closedNote(CHANGES.payClosedNote)
    return plainNote(booking.payBy ? CHANGES.payUntil(atLine(booking.payBy)) : CHANGES.payBeforeStart)
  }
  const cancel = booking.offers.cancel
    ? plainNote(WORDS.bookingNote(atLine(booking.cutoffs.moveOrCancel), presses.move && booking.offers.move))
    : booking.cancelClosed === 'within_24_hours'
      ? closedNote(WORDS.bookingClosedNote)
      : null
  if (addOnsUntil === null) return cancel
  const addOns = CHANGES.addOnsUntil(addOnsUntil)
  return cancel ? [...cancel, { words: ` ${addOns}`, href: null }] : plainNote(addOns)
}

/** How many whole hours before the event its cut-off is; null when it is none (its start, Q43, or part of an hour). */
function hoursBefore(startsAt: string | null, until: string): number | null {
  if (startsAt === null) return null
  const hours = (new Date(startsAt).getTime() - new Date(until).getTime()) / 3_600_000
  return Number.isInteger(hours) && hours > 0 ? hours : null
}

/**
 * An event booking's note under its buttons, while cancel is offered: "You can cancel until 16:00 on Friday 25 December,
 * 48 hours before the event. £45 will be added to your store credit." (the store credit the cancel would give now, the
 * Worker's `cancelStoreCredit`; none when it is nothing). W92fg2 (WQ218, not drawn): once only its cut-off stops it,
 * "The cut-off for cancelling has passed, so this booking can no longer be cancelled online. Please contact us if you
 * need help."
 */
export function eventNoteOf(booking: CustomerEventBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): NoteView | null {
  if (!presses.cancel) return null
  if (!booking.offers.cancel) return booking.cancelClosed === 'after_cutoff' ? closedNote(WORDS.eventClosedNote) : null
  if (booking.cancelUntil === null) return null
  const money = booking.cancelStoreCredit !== null && someMoney(booking.cancelStoreCredit) ? pounds(booking.cancelStoreCredit) : null
  return plainNote(WORDS.eventNote(atLine(booking.cancelUntil), hoursBefore(booking.startsAt, booking.cancelUntil), money))
}

/** What the popup shows of a cancel's quote, either kind. */
export type CancelQuoteView = {
  /** Why it can't be cancelled now, in the Worker's words; null when it can. */
  blocked: string | null
  /** The store credit it would give: the quote's own figure, sent back as it came with the cancel (Q18). */
  storeCredit: number
  /** The session credit it gives back (a booking's): back to use, or not (its month, or its pass, has ended). */
  credit: { source: 'membership_credit' | 'session_pass_credit'; usable: boolean } | null
}

/**
 * Not drawn: a quote that can't be cancelled and gives no words (the Worker always gives some): the Worker's own
 * fallback's words (server/rules/customer/cancel-words.ts), with the site's apostrophes.
 */
const CANNOT_CANCEL = 'We couldn’t cancel this online. Please get in touch and we’ll help.'

export const bookingQuoteView = (quote: CustomerBookingCancelQuote): CancelQuoteView => ({
  blocked: quote.canCancel ? null : (quote.blocked?.message ?? CANNOT_CANCEL),
  storeCredit: quote.storeCredit,
  credit: quote.creditReturned ? { source: quote.creditReturned, usable: quote.creditUsableAgain } : null,
})

export const eventQuoteView = (quote: CustomerEventCancelQuote): CancelQuoteView => ({
  blocked: quote.canCancel ? null : (quote.blocked?.message ?? CANNOT_CANCEL),
  storeCredit: quote.storeCredit,
  credit: null,
})

/** A popup's summary line (DetailRow, Show status off). */
export type CancelRow = { key: string; label: string; value: string }

/** The popup's summary (Figma: "Added to your store credit £18.00", "Session credit Returned"); none when nothing comes back. */
export function cancelRows(quote: CancelQuoteView): CancelRow[] {
  return [
    ...(quote.storeCredit > 0 ? [{ key: 'store-credit', label: WORDS.addedToStoreCredit, value: poundsOf(quote.storeCredit) }] : []),
    ...(quote.credit ? [{ key: 'credit', label: WORDS.sessionCredit, value: quote.credit.usable ? WORDS.returned : WORDS.notReturned }] : []),
  ]
}

/**
 * The popup's note (Figma: "Store credit never expires and can be used on anything at checkout. We’ll let Jim know the
 * booking is cancelled."): the store credit's sentence when some comes back; why a credit doesn't (not drawn); whom the
 * cancel is sent to (`told`). None when it has nothing to say.
 */
export function cancelNote(quote: CancelQuoteView, told: readonly string[]): string | null {
  const lost = quote.credit && !quote.credit.usable ? (quote.credit.source === 'membership_credit' ? WORDS.membershipCreditLost : WORDS.passCreditLost) : null
  const parts = [...(quote.storeCredit > 0 ? [WORDS.storeCreditNote] : []), ...(lost ? [lost] : []), ...(told.length > 0 ? [WORDS.letThemKnow(listed(told))] : [])]
  return parts.length > 0 ? parts.join(' ') : null
}

/** What the cancel gave, for its toast. */
export type CancelDoneView = { storeCredit: number; creditBack: boolean }

export const bookingDoneView = (done: CustomerBookingCancelOutput): CancelDoneView => ({ storeCredit: done.storeCreditRefunded, creditBack: done.creditReturned !== null && done.creditUsableAgain })

export const eventDoneView = (done: CustomerEventCancelOutput): CancelDoneView => ({ storeCredit: done.storeCreditRefunded, creditBack: false })

/**
 * The reasons a cancel is refused because what it gives has changed since the quote (Q18): a booking's `refund_changed`,
 * an event booking's `figures_changed`. The popup shows the new figures (`changedQuoteOf`), or asks again.
 */
export const FIGURES_CHANGED: ReadonlySet<string> = new Set(['refund_changed', 'figures_changed'])

/**
 * W92fg2 (the W92fg report's noticed 10, as the membership's `changedQuoteOf`): the quote a cancel refused for changed
 * figures gives (the Worker's `details.quote`, read again as it now stands), as the popup shows a quote, read by the
 * booking's kind; null when it gave none, or one that kind's contract doesn't take (the popup then asks again).
 */
export function changedQuoteOf(kind: CancelView['kind'], result: AccountWrite<unknown>): CancelQuoteView | null {
  if (result.kind !== 'refused' || result.reason === null || !FIGURES_CHANGED.has(result.reason) || result.quote === undefined) return null
  if (kind === 'booking') {
    const quote = customerBookingCancelQuoteSchema.safeParse(result.quote)
    return quote.success ? bookingQuoteView(quote.data) : null
  }
  const quote = customerEventCancelQuoteSchema.safeParse(result.quote)
  return quote.success ? eventQuoteView(quote.data) : null
}

/** The popup's two calls, either kind: the quote (a read, no key) and the cancel (its press key, the store credit shown). */
export type CancelCalls = {
  quote: (login: string) => Promise<AccountWrite<CancelQuoteView>>
  cancel: (login: string, key: string, storeCredit: number) => Promise<AccountWrite<CancelDoneView>>
}

/** The calls for a booking's cancel or an event booking's, by the page's presses (`writes`: a story gives its own). */
export function cancelCallsOf(writes: AccountWrites, cancel: Pick<CancelView, 'kind' | 'id'>): CancelCalls {
  if (cancel.kind === 'booking') {
    return {
      quote: async (login) => readAs(await writes.bookingCancelQuote(login, cancel.id), bookingQuoteView),
      cancel: async (login, key, storeCredit) => readAs(await writes.bookingCancel(login, key, cancel.id, storeCredit), bookingDoneView),
    }
  }
  return {
    quote: async (login) => readAs(await writes.eventCancelQuote(login, cancel.id), eventQuoteView),
    cancel: async (login, key, storeCredit) => readAs(await writes.eventCancel(login, key, cancel.id, storeCredit), eventDoneView),
  }
}

/**
 * The toast once it is cancelled. Drawn (1180:24472, for Figma's sample booking, whose session credit comes back too):
 * "Booking cancelled. £18.00 added to your store credit", the store credit alone. Not drawn: the event's ("Event booking
 * cancelled. £45 added to your store credit"); no store credit but the session credit back to use ("Booking cancelled.
 * Your session credit is back"); neither ("Booking cancelled").
 */
export function cancelledToast(kind: CancelView['kind'], done: CancelDoneView): string {
  const cancelled = kind === 'booking' ? WORDS.bookingCancelled : WORDS.eventBookingCancelled
  if (done.storeCredit > 0) return `${cancelled}. ${WORDS.storeCreditAdded(poundsOf(done.storeCredit))}`
  return done.creditBack ? `${cancelled}. ${WORDS.creditBack}` : cancelled
}
