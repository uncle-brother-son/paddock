import type { BookingAddOnsQuote, BookingChangeOutput, BookingGuestQuote } from '@/contracts/booking-changes'
import type { CustomerBookingDetail } from '@/contracts/customer-account'

import { UPCOMING_BOOKING } from './sample-bookings'
import { CHANGE_PAY_QUOTES, CHANGE_PAYMENT } from './sample-change-pay'
import { refused } from './sample-writes'

// W92lmn: the customer's own changes to a booking as the Worker answers them (contracts/booking-changes.ts), for the
// stories and the tests: Add add-ons (W92l; Figma's samples, 1399:34495 and 1399:34508) and Add Guest (WQ195, not
// drawn), on UPCOMING_BOOKING (sample-bookings.ts). The add-ons are the booking panel's samples (sample-book.ts), by
// their Sanity ids. No real customer, booking or payment is in any of them.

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
  places: [...UPCOMING_BOOKING.places, { holder: false, name: 'Ann Test', email: 'ann@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'guest-20', resendWaiver: true }],
  payments: [BOBS_ORDER, { orderId: 'order-11', orderNumber: 'PAD-10520', change: null, amount: '15.00', paidWith: ['card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '33.00', sessionCredits: 1, addOnCredits: 0 },
}

/** UPCOMING_BOOKING while a payment for it is still being confirmed (the W92k review's item 4; not drawn): nothing is offered. */
export const PAYMENT_OPEN_BOOKING: CustomerBookingDetail = { ...UPCOMING_BOOKING, offers: { move: false, cancel: false, addOns: false, addGuest: false }, paymentOpen: true }

// --- The refusals, in the Worker's words (server/rules/customer/change-words.ts; lib/account/booking-changes.test.ts holds them to it).

export const ADD_ONS_TOO_LATE = refused(
  'Add-ons can be added online up to 2 hours before a session starts. This one starts in less than 2 hours, or has already started, so please ask us when you arrive.',
  'too_late'
)
export const ADD_ON_UNAVAILABLE = refused('One of those add-ons isn’t available any more. Please choose again.', 'addon_unavailable')
export const CHANGE_AMOUNT_CHANGED = refused('The price has changed since you opened this. Please check the new total and try again.', 'amount_changed')
export const CHANGE_PAYMENT_OPEN = refused('A payment for this booking is still being confirmed, so it can’t be changed just now. Please try again in 15 minutes.', 'website_payment_open')
export const SESSION_FULL = refused('Sorry, this session is now full, so a guest can’t be added.', 'insufficient_capacity')
/** While `website_flows` or staff's `booking_changes` is off: each quote and press refuses so (booking-payment-words.ts). */
export const CHANGES_OFF = refused('Sorry, we can’t make this change online right now. Please try again later, or get in touch and we’ll help.', 'switched_off')
