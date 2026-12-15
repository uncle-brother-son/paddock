import type { BookingAddOnsQuote, BookingChangeOutput, BookingGuestQuote, BookingMoveQuote, BookingSettleQuote } from '@/contracts/booking-changes'
import type { BookingChangePayQuote } from '@/contracts/booking-payments'
import type { CustomerBookingDetail } from '@/contracts/customer-account'

import { PAYMENT_NEEDED_BOOKING, UPCOMING_BOOKING } from './sample-bookings'
import { CHANGE_PAY_QUOTES, CHANGE_PAYMENT } from './sample-change-pay'
import { refused } from './sample-writes'

// W92lmn: the customer's own changes to a booking as the Worker answers them (contracts/booking-changes.ts), for the
// stories and the tests: Add add-ons (W92l; Figma's samples, 1399:34495 and 1399:34508), Add Guest (WQ195, not drawn)
// and a move (W92m; Figma's, 1135:10620), on UPCOMING_BOOKING (sample-bookings.ts); and paying for PAYMENT_NEEDED_BOOKING
// (W92n, not drawn). The add-ons and the sessions are the booking panel's samples (sample-book.ts), by their ids there. No
// real customer, booking or payment is in any of them.

const BOOKING_ID = UPCOMING_BOOKING.bookingId

/** Figma's choice (1399:34495): a towel and two smoothies, £15, with £12 of store credit to use and the saved Visa. */
export const ADD_ONS_QUOTE: BookingAddOnsQuote = {
  bookingId: BOOKING_ID,
  addOns: [
    { addOn: 'towel-one', name: 'One Towel Hire', quantity: 1, price: '3.00', credits: 0 },
    { addOn: 'smoothie-knoll', name: 'Smoothie High Brown Knoll', quantity: 2, price: '12.00', credits: 0 },
  ],
  credits: 0,
  pay: CHANGE_PAY_QUOTES.addOns,
}

/** Not drawn: a Herd member's towel on an add-on credit, and their two smoothies at the member's price (£5 each). */
export const ADD_ONS_QUOTE_CREDIT: BookingAddOnsQuote = {
  ...ADD_ONS_QUOTE,
  addOns: [
    { addOn: 'towel-one', name: 'One Towel Hire', quantity: 1, price: '0.00', credits: 1 },
    { addOn: 'smoothie-knoll', name: 'Smoothie High Brown Knoll', quantity: 2, price: '10.00', credits: 0 },
  ],
  credits: 1,
  pay: { ...CHANGE_PAY_QUOTES.addOns, amountDue: '10.00', storeCredit: { available: '12.00', used: '0.00', most: '10.00' }, toPay: '10.00' },
}

/** Not drawn: the towel alone, on an add-on credit: nothing to pay, so no card is asked for. */
export const ADD_ONS_QUOTE_NOTHING: BookingAddOnsQuote = {
  ...ADD_ONS_QUOTE,
  addOns: [{ addOn: 'towel-one', name: 'One Towel Hire', quantity: 1, price: '0.00', credits: 1 }],
  credits: 1,
  pay: { ...CHANGE_PAY_QUOTES.noSavedCard, amountDue: '0.00', toPay: '0.00', cardNeeded: false },
}

/** A press that needs no card: the change is made. */
export const CHANGE_MADE: BookingChangeOutput = { bookingId: BOOKING_ID, payment: null }

/** A press with £15 for the browser to confirm. */
export const CHANGE_HELD: BookingChangeOutput = { bookingId: BOOKING_ID, payment: CHANGE_PAYMENT }

/** Add Guest (WQ195, not drawn): a place in the booking's session, £15. */
export const GUEST_QUOTE: BookingGuestQuote = { bookingId: BOOKING_ID, price: '15.00', pay: CHANGE_PAY_QUOTES.addOns }

/** One more person on a private hire whose price doesn't change for them: nothing to pay. */
export const GUEST_QUOTE_NOTHING: BookingGuestQuote = { ...GUEST_QUOTE, price: '0.00', pay: ADD_ONS_QUOTE_NOTHING.pay }

const BOBS_ORDER = { orderId: 'order-1', orderNumber: 'PAD-10482', change: null, amount: '18.00', paidWith: ['card' as const], card: { brand: 'visa', last4: '1234', wallet: null }, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }

/**
 * UPCOMING_BOOKING read again after ADD_ONS_QUOTE was paid for (Figma's booking after, 1399:34519): the add-ons as rows
 * of their own, and their order beside the booking's (a card typed on the website has no brand or last four held).
 */
export const AFTER_ADD_ONS: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  addons: [
    ...UPCOMING_BOOKING.addons,
    { name: 'One Towel Hire', sanityAddonId: 'towel-one', quantity: 1, price: '3.00', credit: false, ready: true },
    { name: 'Smoothie High Brown Knoll', sanityAddonId: 'smoothie-knoll', quantity: 2, price: '12.00', credit: false, ready: true },
  ],
  paid: { money: '33.00', credits: 1 },
  payments: [BOBS_ORDER, { orderId: 'order-10', orderNumber: 'PAD-10519', change: null, amount: '15.00', paidWith: ['card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: true }],
  paidInAll: { amount: '33.00', sessionCredits: 1, addOnCredits: 0 },
}

/** UPCOMING_BOOKING read again after Ann was added to it and paid for (not drawn): a third place, her waiver still to sign. */
export const AFTER_GUEST: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  people: 3,
  waivers: { signed: 1, of: 3 },
  paid: { money: '33.00', credits: 1 },
  places: [...UPCOMING_BOOKING.places, { holder: false, name: 'Ann Test', email: 'ann@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'guest-20', resendWaiver: true, reminderToCome: true }],
  payments: [BOBS_ORDER, { orderId: 'order-11', orderNumber: 'PAD-10520', change: null, amount: '15.00', paidWith: ['card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '33.00', sessionCredits: 1, addOnCredits: 0 },
}

// --- A move (W92m).

/** A session to move to, as the booking panel's samples name it (sample-book.ts, samplePublic). */
const sessionAt = (day: string, time: string, band: string): BookingMoveQuote['to'] => ({ session: `public-${day}-${time}`, startsAt: `${day}T${time}:00+00:00`, minutes: 60, name: 'Contrast Therapy', band })

/** What a card alone would pay, with £12 of store credit offered. */
const toPay = (amount: string, most: string): BookingChangePayQuote => ({ ...CHANGE_PAY_QUOTES.addOns, amountDue: amount, storeCredit: { available: '12.00', used: '0.00', most }, toPay: amount })

/** Nothing to pay, as the Worker answers it for a customer with £12 of store credit and a saved card. */
const NOTHING_DUE: BookingChangePayQuote = { ...toPay('0.00', '0.00'), cardNeeded: false }

/** Figma's move (1135:10620): to 10:30 on Saturday 14 November, Peak: £5 more for Jim's place; Bob's session credit still covers his. */
export const MOVE_QUOTE: BookingMoveQuote = { bookingId: BOOKING_ID, to: sessionAt('2026-11-14', '10:30', 'Peak'), storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'kept' }, pay: toPay('5.00', '5.00') }

/** Not drawn: to 09:15 on Friday 13 November, Off-Peak as it is now: the same price. */
export const MOVE_QUOTE_SAME: BookingMoveQuote = { ...MOVE_QUOTE, to: sessionAt('2026-11-13', '09:15', 'Off-Peak'), pay: NOTHING_DUE }

/** Not drawn: the same session, from the Peak one (AFTER_MOVE): £5 to their store credit. */
export const MOVE_QUOTE_CHEAPER: BookingMoveQuote = { ...MOVE_QUOTE_SAME, storeCreditBack: '5.00' }

/** Not drawn (Q34): a Core member's credit isn't used at Peak, so Bob has it back and pays for his place: £20, and Jim's £5. */
export const MOVE_QUOTE_CREDIT_BACK: BookingMoveQuote = { ...MOVE_QUOTE, credit: { kind: 'session', outcome: 'given_back' }, pay: toPay('25.00', '12.00') }

/** UPCOMING_BOOKING on the session of a move's quote, with its own cut-offs and calendar file. */
const movedTo = ({ to }: BookingMoveQuote, endsAt: string, cutoffs: CustomerBookingDetail['cutoffs']): CustomerBookingDetail => ({
  ...UPCOMING_BOOKING,
  startsAt: to.startsAt,
  endsAt,
  band: to.band,
  sessionId: to.session,
  cutoffs,
  calendar: UPCOMING_BOOKING.calendar && { ...UPCOMING_BOOKING.calendar, startsAt: to.startsAt, endsAt },
})

/** UPCOMING_BOOKING read again after Figma's move, its £5 paid by card: Jim's place at £20, and the move's own order (no brand or last four held, as above). */
export const AFTER_MOVE: CustomerBookingDetail = {
  ...movedTo(MOVE_QUOTE, '2026-11-14T11:30:00+00:00', { moveOrCancel: '2026-11-13T10:30:00+00:00', addOns: '2026-11-14T08:30:00+00:00' }),
  paid: { money: '23.00', credits: 1 },
  places: UPCOMING_BOOKING.places.map((place) => ({ ...place, price: '20.00' })),
  payments: [BOBS_ORDER, { orderId: 'order-12', orderNumber: 'PAD-10521', change: null, amount: '5.00', paidWith: ['card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '23.00', sessionCredits: 1, addOnCredits: 0 },
}

/** UPCOMING_BOOKING read again after a move to a session at the same price: its new time, and nothing more paid. */
export const AFTER_MOVE_SAME: CustomerBookingDetail = movedTo(MOVE_QUOTE_SAME, '2026-11-13T10:15:00+00:00', { moveOrCancel: '2026-11-12T09:15:00+00:00', addOns: '2026-11-13T07:15:00+00:00' })

/** AFTER_MOVE read again after a cheaper move: what it gave back is under Payment, beside what was paid. */
export const AFTER_MOVE_CHEAPER: CustomerBookingDetail = { ...AFTER_MOVE_SAME, payments: AFTER_MOVE.payments, paidInAll: AFTER_MOVE.paidInAll, storeCreditBack: '5.00' }

const NOTHING_OFFERED: CustomerBookingDetail['offers'] = { pay: false, move: false, cancel: false, addOns: false, addGuest: false }

/**
 * A booking while a payment for it is still being confirmed (the W92k review's item 4; not drawn): nothing is offered, nor
 * any guest's waiver email (W92lmn2). A Payment needed one is held as confirmed meanwhile, so it reads as Upcoming, with
 * no pay-by.
 */
export const whilePaymentOpen = (booking: CustomerBookingDetail): CustomerBookingDetail => ({
  ...booking,
  tag: 'upcoming',
  payBy: null,
  offers: NOTHING_OFFERED,
  paymentOpen: true,
  places: booking.places.map((place) => ({ ...place, resendWaiver: false })),
})
export const PAYMENT_OPEN_BOOKING: CustomerBookingDetail = whilePaymentOpen(UPCOMING_BOOKING)

// --- Paying for a Payment needed booking (W92n; G8: not drawn).

/** PAYMENT_NEEDED_BOOKING's own place, £15 as it cost when it was booked, with £12 of store credit to use and the saved Visa. */
export const SETTLE_QUOTE: BookingSettleQuote = { bookingId: PAYMENT_NEEDED_BOOKING.bookingId, price: '15.00', pay: CHANGE_PAY_QUOTES.addOns }

/**
 * PAYMENT_NEEDED_BOOKING read again once its £15 was paid on a card: an ordinary booking, with the changes one offers, and
 * the payment's order beside the one that made it (whose session credit is theirs to use again, so it paid nothing).
 */
export const AFTER_SETTLE: CustomerBookingDetail = {
  ...PAYMENT_NEEDED_BOOKING,
  tag: 'upcoming',
  payBy: null,
  paid: { money: '15.00', credits: 0 },
  places: PAYMENT_NEEDED_BOOKING.places.map((place) => ({ ...place, paidBy: 'paid' as const })),
  payments: [
    { orderId: 'order-5', orderNumber: 'PAD-10490', change: null, amount: '0.00', paidWith: [], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false },
    { orderId: 'order-13', orderNumber: 'PAD-10522', change: null, amount: '15.00', paidWith: ['card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false },
  ],
  paidInAll: { amount: '15.00', sessionCredits: 0, addOnCredits: 0 },
  cutoffs: { moveOrCancel: '2026-11-14T10:00:00+00:00', addOns: '2026-11-15T08:00:00+00:00' },
  offers: { pay: false, move: true, cancel: true, addOns: true, addGuest: true },
}

/** The same paid for with £12 of store credit and £3 of a gift card: no order is written, so its payment says what it was for. */
export const AFTER_SETTLE_NO_CARD: CustomerBookingDetail = {
  ...AFTER_SETTLE,
  payments: AFTER_SETTLE.payments.map((paid, index) => (index === 0 ? paid : { ...paid, orderId: null, orderNumber: null, change: 'payment' as const, paidWith: ['store_credit' as const, 'gift_card' as const] })),
}

/** Its pay-by has gone by, and the Worker's sweep hasn't cancelled it yet: still Payment needed, and nothing is offered. */
export const PAY_BY_PASSED_BOOKING: CustomerBookingDetail = { ...PAYMENT_NEEDED_BOOKING, offers: NOTHING_OFFERED }

/** And once it has: cancelled, with nothing to give back (the credit was never theirs to use again). */
export const LAPSED_BOOKING: CustomerBookingDetail = { ...PAY_BY_PASSED_BOOKING, tag: 'cancelled', payBy: null, calendar: null, cameBack: { storeCredit: null, credit: null, addOnCredits: 0 } }

// --- The refusals, in the Worker's words (server/rules/customer/change-words.ts; lib/account/booking-changes.test.ts holds them to it).

export const ADD_ONS_TOO_LATE = refused(
  'Add-ons can be added online up to 2 hours before a session starts. This one starts in less than 2 hours, or has already started, so please ask us when you arrive.',
  'too_late'
)
export const ADD_ON_UNAVAILABLE = refused('One of those add-ons isn’t available any more. Please choose again.', 'addon_unavailable')
export const CHANGE_AMOUNT_CHANGED = refused('The price has changed since you opened this. Please check the new total and try again.', 'amount_changed')
export const CHANGE_PAYMENT_OPEN = refused('A payment for this booking is still being confirmed, so it can’t be changed just now. Please try again in 15 minutes.', 'website_payment_open')
export const SESSION_FULL = refused('Sorry, this session is now full, so a guest can’t be added.', 'insufficient_capacity')
export const MOVE_ONE_PER_DAY = refused('You already have a session on that day, and you can only have one a day. Please choose another day.', 'duplicate_day_booking')
export const MOVE_SESSION_FULL = refused('That session doesn’t have enough spaces left for everyone on your booking. Please choose another.', 'online_full')
export const MOVE_TOO_LATE = refused(
  'Bookings can be moved online up to 24 hours before a session starts. This one starts in less than 24 hours, or has already started, so please get in touch.',
  'too_late'
)
/** What a cheaper session gives back isn't what they were shown: the amount's own words. */
export const MOVE_REFUND_CHANGED = refused(CHANGE_AMOUNT_CHANGED.message, 'refund_changed')
export const MOVE_CREDIT_CHANGED = refused('Your session credit has changed since you opened this. Please check and try again.', 'credit_changed')
export const SETTLE_TOO_LATE = refused('The time to pay for this booking online has passed. Please get in touch and we’ll help.', 'too_late')
export const SETTLE_CANCELLED = refused('This booking has been cancelled, so it can’t be paid for. Please book again, or get in touch if you need help.', 'booking_cancelled')
/** Its membership's own payment went through in the end (or it has been paid for): there is nothing to pay. */
export const SETTLE_NOTHING_TO_PAY = refused('This booking is already confirmed, so there’s nothing to pay.', 'booking_not_payment_needed')
/** While `website_flows` or staff's `booking_changes` is off: each quote and press refuses so (booking-payment-words.ts). */
export const CHANGES_OFF = refused('Sorry, we can’t make this change online right now. Please try again later, or get in touch and we’ll help.', 'switched_off')
