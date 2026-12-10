// Brief W92lmn (the W92 account plan's W92l to W92n; L-A3, L-A4; the W92k review's item 7): what a customer is told when
// their own change to a booking they have can't be made: add-ons, a guest, a move, or paying for one that is Payment
// needed. Plain words, no staff terms, and where they can't put it right themselves, to get in touch. Drafts for Wayne
// (none of these is drawn), with the website's curly apostrophes.
//
// The rules refuse with the desk's reasons (bookings/add-guest.ts, move.ts, settle.ts) and the customer's own (bookings/
// customer-change.ts); booking-changes.ts turns each into the words here. A reason with no words of its own gets `fallback`, so no staff
// sentence ever reaches a customer. The payment's own refusals are in the customer's words already
// (booking-payment-words.ts) and are left as they are.
import 'server-only'
import { WEBSITE_WORDS } from '@/server/rules/orders/website-words'
import { CUSTOMER_CANCEL_WORDS } from './cancel-words'

export const CUSTOMER_CHANGE_WORDS = {
  // --- Every change
  /** Not theirs, or not there: the cancel's own words, so the answer never says someone else's booking exists. */
  bookingNotFound: CUSTOMER_CANCEL_WORDS.bookingNotFound,
  /**
   * A payment for the booking is being taken or checked: the customer's own, a minute ago, or one at the Paddock. It is
   * finished or put back within 15 minutes (the 5-minute check), so that is when to try again.
   */
  paymentOpen: 'A payment for this booking is still being confirmed, so it can’t be changed just now. Please try again in 15 minutes.',
  refundOpen: 'A refund on this booking is still being sorted out, so it can’t be changed just now. Please try again later, or get in touch.',
  checkedIn: 'This booking has already been checked in, so it can’t be changed online. Please get in touch if you need help.',
  /** Completed, or marked as a no-show. */
  takenPlace: 'This booking has already taken place, so it can’t be changed.',
  paymentNeeded: 'This booking is still waiting for its payment, so it can’t be changed yet. Please pay for it first.',
  /** The price, or what is left to pay, is no longer what they were shown (Q18). */
  amountChanged: 'The price has changed since you opened this. Please check the new total and try again.',
  /** The balance or the part of it used no longer stands. */
  storeCreditChanged: 'The store credit you can use has changed. Please check the new total and try again.',
  /** The gift card's balance no longer stands, or it has run out or expired since. */
  giftCardChanged: 'What this gift card can pay has changed. Please check the new total and try again.',
  noSavedCard: 'We don’t have a saved card for you any more. Please pay with another card.',
  choosePayment: 'Please choose how you’d like to pay.',
  /** Their own presses, or wrong gift card codes, past ten in a minute. */
  tooManyTries: 'Too many tries. Please wait a minute and try again.',
  /** Any refusal with no words of its own. */
  fallback: 'Sorry, we can’t make this change online. Please get in touch and we’ll help.',

  // --- Add-ons
  addOnsCancelled: 'This booking has been cancelled, so add-ons can’t be added to it.',
  addOnsTooLate: 'Add-ons can be added online up to 2 hours before a session starts. This one starts in less than 2 hours, or has already started, so please ask us when you arrive.',
  addOnUnavailable: 'One of those add-ons isn’t available any more. Please choose again.',
  addOnCreditsChanged: 'Your add-on credits have changed since you opened this. Please check the new total and try again.',
  addOnsNotSaved: 'Something went wrong and nothing was added. You haven’t been charged. Please try again.',

  // --- A guest
  guestCancelled: 'This booking has been cancelled, so a guest can’t be added to it.',
  guestTooLate: 'Guests can be added online up to 2 hours before a session starts. This one starts in less than 2 hours, or has already started, so please get in touch.',
  sessionFull: 'Sorry, this session is now full, so a guest can’t be added.',
  guestLimit: 'This booking already has as many people as one booking can have.',
  guestNotSaved: 'Something went wrong and your guest wasn’t added. You haven’t been charged. Please try again.',

  // --- A move
  moveCancelled: 'This booking has been cancelled, so it can’t be moved.',
  moveTooLate: 'Bookings can be moved online up to 24 hours before a session starts. This one starts in less than 24 hours, or has already started, so please get in touch.',
  movePrivate: 'Private sessions can’t be moved online. Please get in touch and we’ll help.',
  moveSameSession: 'That’s the session your booking is on now. Please choose a different one.',
  /** Blocked, off sale, taken by a booking on another session, or never there. */
  moveSessionGone: 'That session isn’t available any more. Please choose another.',
  /** WQ66: a session closes online 30 minutes before it starts. */
  moveSessionClosed: 'That session starts in less than 30 minutes, or has already started. Please choose another.',
  moveSessionFull: 'That session doesn’t have enough spaces left for everyone on your booking. Please choose another.',
  moveOnePerDay: 'You already have a session on that day, and you can only have one a day. Please choose another day.',
  movePublicOnly: 'You can only move to another public session. Please choose another.',
  movePromo: 'This booking was made with a discount code, so it can’t be moved online. Please get in touch and we’ll help.',
  /** What becomes of the credit their place was booked with is no longer what they were shown. */
  moveCreditChanged: 'Your session credit has changed since you opened this. Please check and try again.',
  moveNotSaved: 'Something went wrong and your booking wasn’t moved. You haven’t been charged. Please try again.',

  // --- Paying for a Payment needed booking. Nothing about it changes, so what every change says is worded for paying.
  settlePaymentOpen: 'A payment for this booking is still being confirmed. Please check again in 15 minutes.',
  settleRefundOpen: 'A refund on this booking is still being sorted out, so it can’t be paid for just now. Please try again later, or get in touch.',
  settleCancelled: 'This booking has been cancelled, so it can’t be paid for. Please book again, or get in touch if you need help.',
  settleCheckedIn: 'This booking has already been checked in, so it can’t be paid for online. Please get in touch if you need help.',
  settleTakenPlace: 'This booking has already taken place, so it can’t be paid for online. Please get in touch if you need help.',
  /** Paid for already, or covered by their membership again: its payment went through in the end. */
  settleNothingToPay: 'This booking is already confirmed, so there’s nothing to pay.',
  /** Past its pay-by, when it is cancelled, or its session has started. */
  settleTooLate: 'The time to pay for this booking online has passed. Please get in touch and we’ll help.',
  /** Its place has no price kept to charge. */
  settleNotOnline: 'Sorry, we can’t take this payment online. Please get in touch and we’ll help.',
  settleNotSaved: 'Something went wrong and your booking wasn’t paid for. You haven’t been charged. Please try again.',
} as const

type Words = Readonly<Record<string, string>>

/** The reasons every change can be refused for, whatever it is. */
const SHARED: Words = {
  booking_not_found: CUSTOMER_CHANGE_WORDS.bookingNotFound,
  // A payment still open on the booking (bookings/money-in.ts, paymentOpenRefusal), or its first one still being taken.
  website_payment_open: CUSTOMER_CHANGE_WORDS.paymentOpen,
  card_payment_open: CUSTOMER_CHANGE_WORDS.paymentOpen,
  reader_payment_open: CUSTOMER_CHANGE_WORDS.paymentOpen,
  booking_pending: CUSTOMER_CHANGE_WORDS.paymentOpen,
  refund_open: CUSTOMER_CHANGE_WORDS.refundOpen,
  checked_in: CUSTOMER_CHANGE_WORDS.checkedIn,
  taken_place: CUSTOMER_CHANGE_WORDS.takenPlace,
  payment_needed: CUSTOMER_CHANGE_WORDS.paymentNeeded,
  amount_changed: CUSTOMER_CHANGE_WORDS.amountChanged,
  store_credit_insufficient_or_invalid: CUSTOMER_CHANGE_WORDS.storeCreditChanged,
  store_credit_failed: CUSTOMER_CHANGE_WORDS.storeCreditChanged,
  store_credit_amount_invalid: CUSTOMER_CHANGE_WORDS.storeCreditChanged,
  store_credit_amount_exceeds_total: CUSTOMER_CHANGE_WORDS.storeCreditChanged,
  gift_card_insufficient_or_invalid: CUSTOMER_CHANGE_WORDS.giftCardChanged,
  gift_card_amount_invalid: CUSTOMER_CHANGE_WORDS.giftCardChanged,
  gift_card_amount_exceeds_total: CUSTOMER_CHANGE_WORDS.giftCardChanged,
  no_saved_card: CUSTOMER_CHANGE_WORDS.noSavedCard,
  payment_method_required: CUSTOMER_CHANGE_WORDS.choosePayment,
  invalid_payment_method: CUSTOMER_CHANGE_WORDS.choosePayment,
  too_many_tries: CUSTOMER_CHANGE_WORDS.tooManyTries,
  // W92lmn2 (the W92lmn review's S1): an order of theirs still being paid for holds a membership or pass it is buying. The
  // checkout's own words, which a second order hears then too.
  order_still_processing: WEBSITE_WORDS.order_still_processing,
}

/** Adding add-ons: each reason it is refused for, and the customer's words for it. */
export const ADD_ONS_REFUSAL_WORDS: Words = {
  ...SHARED,
  booking_cancelled: CUSTOMER_CHANGE_WORDS.addOnsCancelled,
  too_late: CUSTOMER_CHANGE_WORDS.addOnsTooLate,
  session_already_started: CUSTOMER_CHANGE_WORDS.addOnsTooLate,
  addon_unavailable: CUSTOMER_CHANGE_WORDS.addOnUnavailable,
  addon_not_found: CUSTOMER_CHANGE_WORDS.addOnUnavailable,
  addon_inactive: CUSTOMER_CHANGE_WORDS.addOnUnavailable,
  // No price for this customer: none set, or a member price only and they aren't one.
  addon_price_not_set: CUSTOMER_CHANGE_WORDS.addOnUnavailable,
  credits_changed: CUSTOMER_CHANGE_WORDS.addOnCreditsChanged,
  addon_membership_not_found: CUSTOMER_CHANGE_WORDS.addOnCreditsChanged,
  addon_membership_too_new: CUSTOMER_CHANGE_WORDS.addOnCreditsChanged,
  insufficient_addon_membership_credit: CUSTOMER_CHANGE_WORDS.addOnCreditsChanged,
  add_guest_not_saved: CUSTOMER_CHANGE_WORDS.addOnsNotSaved,
}

/** Adding a guest: the same. */
export const GUEST_REFUSAL_WORDS: Words = {
  ...SHARED,
  booking_cancelled: CUSTOMER_CHANGE_WORDS.guestCancelled,
  too_late: CUSTOMER_CHANGE_WORDS.guestTooLate,
  session_already_started: CUSTOMER_CHANGE_WORDS.guestTooLate,
  insufficient_capacity: CUSTOMER_CHANGE_WORDS.sessionFull,
  guest_limit_reached: CUSTOMER_CHANGE_WORDS.guestLimit,
  add_guest_not_saved: CUSTOMER_CHANGE_WORDS.guestNotSaved,
}

/** A move: the same. */
export const MOVE_REFUSAL_WORDS: Words = {
  ...SHARED,
  booking_cancelled: CUSTOMER_CHANGE_WORDS.moveCancelled,
  too_late: CUSTOMER_CHANGE_WORDS.moveTooLate,
  private_booking: CUSTOMER_CHANGE_WORDS.movePrivate,
  same_session: CUSTOMER_CHANGE_WORDS.moveSameSession,
  // The session chosen, as the website's own rule has it (sessions/online-booking.ts), then as the desk's says the same.
  session_not_found: CUSTOMER_CHANGE_WORDS.moveSessionGone,
  online_unavailable: CUSTOMER_CHANGE_WORDS.moveSessionGone,
  session_blocked: CUSTOMER_CHANGE_WORDS.moveSessionGone,
  band_unpriced: CUSTOMER_CHANGE_WORDS.moveSessionGone,
  time_conflict: CUSTOMER_CHANGE_WORDS.moveSessionGone,
  online_closed: CUSTOMER_CHANGE_WORDS.moveSessionClosed,
  session_already_started: CUSTOMER_CHANGE_WORDS.moveSessionClosed,
  online_full: CUSTOMER_CHANGE_WORDS.moveSessionFull,
  online_too_many: CUSTOMER_CHANGE_WORDS.moveSessionFull,
  insufficient_capacity: CUSTOMER_CHANGE_WORDS.moveSessionFull,
  booking_type_mismatch: CUSTOMER_CHANGE_WORDS.movePublicOnly,
  duplicate_day_booking: CUSTOMER_CHANGE_WORDS.moveOnePerDay,
  promo_discounted_booking: CUSTOMER_CHANGE_WORDS.movePromo,
  places_unpriced: CUSTOMER_CHANGE_WORDS.fallback,
  credit_changed: CUSTOMER_CHANGE_WORDS.moveCreditChanged,
  // A cheaper move gives back something else now: the desk's own reason for it.
  refund_changed: CUSTOMER_CHANGE_WORDS.amountChanged,
  move_not_saved: CUSTOMER_CHANGE_WORDS.moveNotSaved,
}

/** Paying for a Payment needed booking: the same. */
export const SETTLE_REFUSAL_WORDS: Words = {
  ...SHARED,
  website_payment_open: CUSTOMER_CHANGE_WORDS.settlePaymentOpen,
  card_payment_open: CUSTOMER_CHANGE_WORDS.settlePaymentOpen,
  reader_payment_open: CUSTOMER_CHANGE_WORDS.settlePaymentOpen,
  booking_pending: CUSTOMER_CHANGE_WORDS.settlePaymentOpen,
  refund_open: CUSTOMER_CHANGE_WORDS.settleRefundOpen,
  booking_cancelled: CUSTOMER_CHANGE_WORDS.settleCancelled,
  checked_in: CUSTOMER_CHANGE_WORDS.settleCheckedIn,
  taken_place: CUSTOMER_CHANGE_WORDS.settleTakenPlace,
  booking_not_payment_needed: CUSTOMER_CHANGE_WORDS.settleNothingToPay,
  too_late: CUSTOMER_CHANGE_WORDS.settleTooLate,
  seat_price_missing: CUSTOMER_CHANGE_WORDS.settleNotOnline,
  settle_not_saved: CUSTOMER_CHANGE_WORDS.settleNotSaved,
}
