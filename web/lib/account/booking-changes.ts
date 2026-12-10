import type { BookingAddOnChoice, BookingAddOnsQuote, BookingChangeOutput, BookingGuestInput, BookingGuestQuote } from '@/contracts/booking-changes'
import type { CustomerBookingDetail } from '@/contracts/customer-account'
import type { BookAddOn } from '@/lib/book/book'
import { CHECKOUT_COPY } from '@/lib/checkout/words'
import { atLine, whenLine } from '@/lib/dates'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { pounds } from '@/lib/shop/money'

import { sessionKindLine } from './bookings'
import type { ChangeLine, ChangePayCalls } from './change-pay'
import { ACCOUNT_PRESSES, type AccountPresses } from './presses'
import { ACCOUNT_BOOKINGS_COPY as COPY, ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from './words'
import { readAs, type AccountWrites } from './writes'

// W92lmn: the customer's own changes to a booking, as its page offers them (components/account/AccountBookingDetail.tsx):
// Add add-ons (W92l: Figma's panel 1399:34483, then the pay popup 1399:34508) and Add Guest (WQ195, WQ245: not drawn).
// What each shows and what it sends, without React. A change is offered only while the Worker's read says the page may
// (`offers`: confirmed, not checked in, no payment open, before its cut-off, room for a guest) and its press is built
// (lib/account/presses.ts); its quote and its press decide again, and say why not in the Worker's words. Every figure is
// the Worker's, written with `pounds` (WQ123) and sent back as it came (R7): nothing is added up here.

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
const sessionLine = (session: ChangeSession): ChangeLine => ({ key: 'session', label: session.service, value: session.when })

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
