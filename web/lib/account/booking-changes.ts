import type { BookingAddOnChoice, BookingAddOnsQuote, BookingChangeOutput, BookingGuestInput, BookingGuestQuote, BookingMoveQuote } from '@/contracts/booking-changes'
import type { CustomerBookingDetail } from '@/contracts/customer-account'
import type { PublicSession } from '@/lib/book/api'
import type { BookAddOn } from '@/lib/book/book'
import { CHECKOUT_COPY } from '@/lib/checkout/words'
import { atLine, dayTimeLine, londonDay, whenLine } from '@/lib/dates'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { pounds } from '@/lib/shop/money'

import { joined, listed, sessionKindLine, someMoney } from './bookings'
import { guestsOf, type CancelGuest } from './cancel'
import type { ChangeLine, ChangePayCalls } from './change-pay'
import { ACCOUNT_PRESSES, type AccountPresses } from './presses'
import { ACCOUNT_BOOKINGS_COPY as COPY, ACCOUNT_BOOKING_CHANGE_COPY as WORDS, ACCOUNT_CANCEL_COPY as CANCEL } from './words'
import { readAs, type AccountWrites } from './writes'

// W92lmn: the customer's own changes to a booking, as its page offers them (components/account/AccountBookingDetail.tsx):
// Add add-ons (W92l: Figma's panel 1399:34483, then the pay popup 1399:34508), Move Booking (W92m: the panel where a new
// time is chosen 1174:15819, then the popup 1135:10620) and Add Guest (WQ195, WQ245: not drawn); and Pay now for a Payment
// needed booking (W92n, WQ241: not drawn), which the Dashboard offers too (lib/account/dashboard.ts).
// What each shows and what it sends, without React. A change is offered only while the Worker's read says the page may
// (`offers`: confirmed, not checked in, no payment open, before its cut-off, room for a guest; Payment needed, for Pay now)
// and its press is built (lib/account/presses.ts); its quote and its press decide again, and say why not in the Worker's
// words. Every figure is the Worker's, written with `pounds` (WQ123) and sent back as it came (R7): nothing is added up
// here.

/** The booking's session, as the panel's summary and the popups name it. */
export type ChangeSession = {
  /** "Contrast Therapy" */
  service: string
  startsAt: string
  /** "08:00 - Thursday 12 November" (WQ69) */
  when: string
  /** "60 min - Public - Off-Peak" */
  detail: string
}

const sessionOf = (booking: CustomerBookingDetail): ChangeSession => ({
  service: booking.name,
  startsAt: booking.startsAt,
  when: whenLine(booking.startsAt),
  detail: sessionKindLine(booking),
})

/** The line that says which booking is being changed, over what is paid for (Figma's first: "Contrast Therapy", its day). */
const sessionLine = (session: Pick<ChangeSession, 'service' | 'when'>): ChangeLine => ({ key: 'session', label: session.service, value: session.when })

// ---------------------------------------------------------------------------------------------------------------------
// Add add-ons (W92l)

/** The most of one add-on a change takes (contracts/booking-changes.ts): where the cards' stepper stops. */
export const MOST_OF_ONE_ADD_ON = 20

/** What the page's Add Add-on press and its panel need. */
export type AddOnsView = {
  bookingId: string
  session: ChangeSession
  /** Figma's "You Booked", "1 Guest Booked": who is on the booking already. */
  people: ReadonlyArray<{ key: string; label: string; value: string }>
  /** "06:00 on Thursday 12 November": the last moment, for the panel's note and the booking's own. */
  until: string
  note: string
}

/** A booking's Add Add-on press, while the page may offer it (the page also needs add-ons on sale to show). */
export function addOnsOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): AddOnsView | null {
  if (!presses.addOns || !booking.offers.addOns) return null
  const until = atLine(booking.cutoffs.addOns)
  const guests = booking.people - 1
  return {
    bookingId: booking.bookingId,
    session: sessionOf(booking),
    people: [
      { key: 'you', label: WORDS.you, value: WORDS.booked },
      ...(guests > 0 ? [{ key: 'guests', label: WORDS.guests(guests), value: WORDS.booked }] : []),
    ],
    until,
    note: WORDS.panelNote(until),
  }
}

/** What the quote and the press ask for: each add-on chosen, by its Sanity id, in the cards' order; one not chosen isn't there. */
export function chosenAddOns(onSale: readonly BookAddOn[], quantities: Readonly<Record<string, number>>): BookingAddOnChoice[] {
  return onSale.flatMap((addOn) => {
    const quantity = quantities[addOn.id] ?? 0
    return quantity > 0 ? [{ addOn: addOn.id, quantity }] : []
  })
}

/** "One Towel Hire × 1" "£3", at this customer's own price; one their add-on credits cover names them ("1 add-on credit": not drawn). */
export const addOnLines = (quote: BookingAddOnsQuote): ChangeLine[] =>
  quote.addOns.map((line) => ({ key: line.addOn, label: WORDS.addOnLine(line.name, line.quantity), value: line.credits > 0 ? COPY.addOnCredits(line.credits) : pounds(line.price) }))

/** The pay step's calls for a choice of add-ons: its press sends back the add-on credits the quote on screen used. */
export function addOnsCallsOf(writes: AccountWrites, view: AddOnsView, chosen: readonly BookingAddOnChoice[]): ChangePayCalls<BookingChangeOutput, Pick<BookingAddOnsQuote, 'credits'>> {
  const addOns = [...chosen]
  return {
    quote: async (login, ask) =>
      readAs(await writes.bookingAddOnsQuote(login, view.bookingId, { addOns, pay: ask }), (quote) => ({
        lines: [sessionLine(view.session), ...addOnLines(quote)],
        pay: quote.pay,
        agreed: { credits: quote.credits },
      })),
    pay: (login, key, sent, agreed) => writes.bookingAddOns(login, key, view.bookingId, { addOns, credits: agreed.credits, pay: sent }),
    finish: writes.bookingPaymentFinish,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Move Booking (W92m)

/** What the page's Move Booking press, the panel where a new time is chosen and its popup need. */
export type MoveView = {
  bookingId: string
  session: ChangeSession
  band: string | null
  /** The session it is on, by the id the panel's day names it by: the row that reads "Current". */
  sessionId: string
  /** The London day it is on ("2026-11-12"): the day the panel opens on. */
  day: string
  people: number
  /** The card over the day's sessions: which booking is moving, and what moves with it. */
  notice: string
  /** The guests a move emails the new time to: each with an address (`toldOf`, lib/account/cancel.ts). */
  guests: CancelGuest[]
}

/** The session chosen, as its row has it: what the popup names until the Worker has answered. */
export type MoveTo = Pick<PublicSession, 'id' | 'service' | 'startsAt'> & { band: string | null }

/** The session a booking is on now, the same way: what stands until one is chosen. */
export const moveFrom = (view: MoveView): MoveTo => ({ id: view.sessionId, service: view.session.service, startsAt: view.session.startsAt, band: view.band })

/** A booking's Move Booking press, while the page may offer it. */
export function moveOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): MoveView | null {
  const day = londonDay(booking.startsAt)
  if (!presses.move || !booking.offers.move || day === null) return null
  const session = sessionOf(booking)
  return {
    bookingId: booking.bookingId,
    session,
    band: booking.band,
    sessionId: booking.sessionId,
    day,
    people: booking.people,
    notice: WORDS.movingNotice(joined([session.service, session.when, COPY.peopleCount(booking.people)]), booking.people > 1, booking.addons.length > 0),
    guests: guestsOf(booking.places),
  }
}

/** Whether a move costs something, so it goes on to be paid for (WQ240); any other is made by the popup's own button. */
export const moveCosts = (quote: BookingMoveQuote): boolean => someMoney(quote.pay.amountDue)

/** "£5 to pay" (drawn); "£5 to your store credit", "None" (G10). */
const differenceWords = (quote: BookingMoveQuote): string =>
  moveCosts(quote) ? WORDS.differenceToPay(pounds(quote.pay.amountDue)) : someMoney(quote.storeCreditBack) ? WORDS.differenceBack(pounds(quote.storeCreditBack)) : WORDS.noDifference

/**
 * The popup's summary: "From", "To", "People", "Price difference". Until the Worker has answered (`quote` null) it names the
 * session chosen, with no figure. A move to another kind of session (not drawn; L-A19 allows any public one) names both.
 */
export function moveRows(view: MoveView, chosen: MoveTo, quote: BookingMoveQuote | null): ChangeLine[] {
  const to = quote ? { service: quote.to.name, startsAt: quote.to.startsAt, band: quote.to.band } : chosen
  const another = to.service !== view.session.service
  return [
    { key: 'from', label: WORDS.from, value: joined([view.session.when, another ? view.session.service : null, view.band]) },
    { key: 'to', label: WORDS.to, value: joined([whenLine(to.startsAt), another ? to.service : null, to.band]) },
    { key: 'people', label: WORDS.people, value: String(view.people) },
    { key: 'difference', label: WORDS.priceDifference, value: quote && differenceWords(quote) },
  ]
}

/**
 * The popup's note (Figma: "Your session credit still covers your place. We’ll email Jim the new time. If a new time is
 * cheaper, the difference goes to your store credit."): what becomes of the credit their place was booked with, when there
 * is one; whom the new time is sent to (`told`); and where a difference goes, or, once this one is cheaper, what store
 * credit can do (the cancel's own sentence).
 */
export function moveNote(quote: BookingMoveQuote, told: readonly string[]): string {
  const { credit } = quote
  return [
    ...(credit ? [WORDS.moveCredit[credit.outcome][credit.kind]] : []),
    ...(told.length > 0 ? [WORDS.emailNewTime(listed(told))] : []),
    someMoney(quote.storeCreditBack) ? CANCEL.storeCreditNote : WORDS.ifCheaper,
  ].join(' ')
}

/** The popup's button: "Confirm and pay £5", or "Confirm" with nothing to pay (G10), or until that is known. */
export const moveButtonWords = (quote: BookingMoveQuote | null): string => (quote && moveCosts(quote) ? WORDS.confirmAndPay(pounds(quote.pay.amountDue)) : WORDS.confirmMove)

/** The toast: "Booking moved to Saturday 14 November, 10:30". */
export const movedToast = (startsAt: string): string => WORDS.moved(dayTimeLine(startsAt))

/**
 * The refusals of a move's press that say only that something it was shown has changed (the Worker's: server/rules/
 * customer/change-words.ts): what it comes to is asked again, and the press can be made on that.
 */
export const MOVE_FIGURES_CHANGED: ReadonlySet<string> = new Set(['amount_changed', 'refund_changed', 'credit_changed'])

/** What a move's press sends back of its quote beside how it is paid: what it gives back, and what becomes of their session credit. */
export type MoveAgreed = Pick<BookingMoveQuote, 'storeCreditBack' | 'credit'>
export const moveAgreed = (quote: BookingMoveQuote): MoveAgreed => ({ storeCreditBack: quote.storeCreditBack, credit: quote.credit })

/**
 * What the pay step says is paid for: the session at its new time, the difference, and their session credit when it no
 * longer covers their place: what the press sends back of it is then always on screen, should it change after the popup.
 */
function movePayLines(quote: BookingMoveQuote): ChangeLine[] {
  const { to, credit } = quote
  const returned = credit?.outcome === 'given_back' ? CANCEL.returned : credit?.outcome === 'lost' ? CANCEL.notReturned : null
  return [
    { key: 'session', label: to.name, value: whenLine(to.startsAt) },
    ...(returned ? [{ key: 'credit', label: CANCEL.sessionCredit, value: returned }] : []),
    { key: 'difference', label: WORDS.priceDifference, value: moveCosts(quote) ? pounds(quote.pay.amountDue) : differenceWords(quote) },
  ]
}

/** A move's calls, to the session chosen: the pay step's, and the popup's own press when there is nothing to pay. */
export function moveCallsOf(writes: AccountWrites, view: MoveView, session: string): ChangePayCalls<BookingChangeOutput, MoveAgreed> {
  return {
    quote: async (login, ask) =>
      readAs(await writes.bookingMoveQuote(login, view.bookingId, { session, pay: ask }), (quote) => ({ lines: movePayLines(quote), pay: quote.pay, agreed: moveAgreed(quote) })),
    pay: (login, key, sent, agreed) => writes.bookingMove(login, key, view.bookingId, { session, ...agreed, pay: sent }),
    finish: writes.bookingPaymentFinish,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Add Guest (WQ195)

/** What the page's Add Guest press and its popup need. */
export type AddGuestView = { bookingId: string; session: ChangeSession }

/** A booking's Add Guest press, while the page may offer it. */
export function addGuestOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): AddGuestView | null {
  return presses.addGuest && booking.offers.addGuest ? { bookingId: booking.bookingId, session: sessionOf(booking) } : null
}

export const guestSessionLine = (view: AddGuestView): ChangeLine => sessionLine(view.session)

/** "1 guest" "£15": what one more person costs, the Worker's figure (a private hire's may be nothing). */
export const guestPriceLine = (quote: BookingGuestQuote | null): ChangeLine => ({ key: 'guest', label: WORDS.oneGuest, value: quote ? pounds(quote.price) : null })

/** The guest as the checkout asks for one (components/modules/checkout/PartySection.tsx), with its 18 or over tick. */
export type GuestFields = { firstName: string; lastName: string; email: string; over18: boolean }
export const NO_GUEST: GuestFields = { firstName: '', lastName: '', email: '', over18: false }
export type GuestProblem = { field: keyof GuestFields; message: string }

/** What is missing or wrong in what was typed, in the fields' order and the checkout's words; the Worker checks them again. */
export function guestProblems(guest: GuestFields): GuestProblem[] {
  const { own } = CHECKOUT_COPY
  const problem = (field: keyof GuestFields, message: string | null): GuestProblem[] => (message === null ? [] : [{ field, message }])
  return [
    ...problem('firstName', guest.firstName.trim() === '' ? own.firstName : null),
    ...problem('lastName', guest.lastName.trim() === '' ? own.lastName : null),
    ...problem('email', guest.email.trim() === '' ? own.emailRequired : looksLikeEmail(guest.email) ? null : own.emailInvalid),
    ...problem('over18', guest.over18 ? null : WORDS.confirmOver18),
  ]
}

/** The guest as the press sends them, no longer than the contract takes (contracts/booking-changes.ts). */
export const guestSent = (guest: GuestFields): Pick<BookingGuestInput, 'name' | 'email' | 'over18'> => ({
  name: `${guest.firstName.trim()} ${guest.lastName.trim()}`.trim().slice(0, 200),
  email: guest.email.trim().slice(0, 320),
  over18: guest.over18,
})

/** The pay step's calls for the guest typed in: their name on the line their place is paid by. */
export function guestCallsOf(writes: AccountWrites, view: AddGuestView, fields: GuestFields): ChangePayCalls<BookingChangeOutput> {
  const guest = guestSent(fields)
  return {
    quote: async (login, ask) =>
      readAs(await writes.bookingGuestQuote(login, view.bookingId, { pay: ask }), (quote) => ({
        lines: [guestSessionLine(view), { key: 'guest', label: guest.name, value: pounds(quote.price) }],
        pay: quote.pay,
        agreed: null,
      })),
    pay: (login, key, sent) => writes.bookingGuest(login, key, view.bookingId, { ...guest, pay: sent }),
    finish: writes.bookingPaymentFinish,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pay for a Payment needed booking (W92n, WQ241)

/** What Pay now and its popup need, from the booking's page or the Dashboard's item: which booking, and the line that names it. */
export type PayBookingView = { bookingId: string } & Pick<ChangeSession, 'service' | 'when'>

export const payBookingView = (booking: Pick<CustomerBookingDetail, 'bookingId' | 'name' | 'startsAt'>): PayBookingView => ({
  bookingId: booking.bookingId,
  service: booking.name,
  when: whenLine(booking.startsAt),
})

/** A booking's Pay now, while its page may offer it: Payment needed, before its pay-by and its start. */
export function payBookingOf(booking: CustomerBookingDetail, presses: AccountPresses = ACCOUNT_PRESSES): PayBookingView | null {
  return presses.payBooking && booking.offers.pay ? payBookingView(booking) : null
}

/** The pay step's calls: what is paid for is their own place, the one their session credit no longer covers, at the Worker's price. */
export function settleCallsOf(writes: AccountWrites, view: PayBookingView): ChangePayCalls<BookingChangeOutput> {
  return {
    quote: async (login, ask) =>
      readAs(await writes.bookingSettleQuote(login, view.bookingId, { pay: ask }), (quote) => ({
        lines: [sessionLine(view), { key: 'place', label: COPY.yourPlace, value: pounds(quote.price) }],
        pay: quote.pay,
        agreed: null,
      })),
    pay: (login, key, sent) => writes.bookingSettle(login, key, view.bookingId, { pay: sent }),
    finish: writes.bookingPaymentFinish,
  }
}
