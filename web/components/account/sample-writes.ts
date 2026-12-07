import type { CustomerResendOutput } from '@/contracts/customer-account'
import type { CustomerBookingCancelOutput, CustomerBookingCancelQuote, CustomerEventCancelOutput, CustomerEventCancelQuote } from '@/contracts/customer-cancels'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'

// W92e: the account's presses as a story gives them (lib/account/writes.ts, `AccountWrites`): each answers at once.
// W92f: and the cancel's, for the samples' bookings (sample-bookings.ts), in the Worker's words
// (server/rules/customer/cancel-words.ts).

/** A resend that went: the Worker's answer. */
export const SENT: AccountWrite<CustomerResendOutput> = { kind: 'done', answer: { status: 'sent' } }

/** A refusal in the Worker's words, with its reason and the field it names (none: null). */
export const refused = (message: string, reason: string, field: string | null = null): { kind: 'refused'; message: string; reason: string; field: string | null } => ({ kind: 'refused', message, reason, field })

/** The words the Worker gives while `customer_details` is off (server/rules/customer/account-words.ts). */
export const SWITCHED_OFF = refused("Sorry, we can't make this change online right now. Please try again later.", 'switched_off')

const NO_ANSWER = async () => ({ kind: 'no_answer' }) as const

/** Every press with no answer: a story gives the ones it presses. */
export const NO_WRITES: AccountWrites = {
  details: NO_ANSWER,
  address: NO_ANSWER,
  preferences: NO_ANSWER,
  guestWaiver: NO_ANSWER,
  attendeeWaiver: NO_ANSWER,
  giftCard: NO_ANSWER,
  bookingCancelQuote: NO_ANSWER,
  bookingCancel: NO_ANSWER,
  eventCancelQuote: NO_ANSWER,
  eventCancel: NO_ANSWER,
}

/**
 * The ids the cancel's answers carry: a booking's real id is a UUID, which W33's contract checks (the sample bookings'
 * own ids are names; the popup never compares the two).
 */
const BOOKING_ID = '00000000-0000-4000-8000-000000000001'
const EVENT_BOOKING_ID = '00000000-0000-4000-8000-000000000002'

/**
 * The cancel's quote for UPCOMING_BOOKING, as Figma's popup has it (1135:10658): Jim's £15 and the towel's £3 to store
 * credit, Bob's membership credit back to use.
 */
export const BOOKING_QUOTE: CustomerBookingCancelQuote = {
  bookingId: BOOKING_ID,
  canCancel: true,
  storeCredit: 18,
  creditReturned: 'membership_credit',
  creditUsableAgain: true,
  blocked: null,
}

/** The same once the month Bob's credit came from has ended (not drawn): it comes back, but not to use. */
export const BOOKING_QUOTE_CREDIT_LOST: CustomerBookingCancelQuote = { ...BOOKING_QUOTE, creditUsableAgain: false }

/** What the cancel answers for it. */
export const BOOKING_CANCELLED: CustomerBookingCancelOutput = {
  cancelled: true,
  bookingId: BOOKING_ID,
  storeCreditRefunded: 18,
  storeCreditBalance: 43,
  creditReturned: 'membership_credit',
  creditUsableAgain: true,
  addonCreditsReturned: 0,
}

/** The quote for UPCOMING_EVENT: both places' £45 to store credit. */
export const EVENT_QUOTE: CustomerEventCancelQuote = {
  eventBookingId: EVENT_BOOKING_ID,
  canCancel: true,
  places: 2,
  wholeBooking: true,
  storeCredit: 45,
  refundCutoffAt: '2026-12-25T16:00:00+00:00',
  blocked: null,
}

export const EVENT_CANCELLED: CustomerEventCancelOutput = {
  cancelled: true,
  eventBookingId: EVENT_BOOKING_ID,
  places: 2,
  storeCreditRefunded: 45,
  storeCreditBalance: 70,
  bookingCancelled: true,
  placesLeft: 0,
}

/** A quote that can't be cancelled, with the Worker's reason and words (as its quote gives them, `blocked`). */
const blockedQuote = (reason: string, message: string): CustomerBookingCancelQuote => ({ ...BOOKING_QUOTE, canCancel: false, storeCredit: 0, creditReturned: null, creditUsableAgain: false, blocked: { reason, message } })

/** The refusals the brief names, in the Worker's words. */
export const BOOKING_INSIDE_24_HOURS = blockedQuote(
  'within_24_hours',
  "Bookings can be cancelled online up to 24 hours before they start. This one starts in less than 24 hours, or has already started, so it can't be cancelled online."
)
export const BOOKING_PAYMENT_OPEN = blockedQuote('card_payment_open', "A payment for this booking is still going through, so it can't be cancelled just now. Please try again in a few minutes, or get in touch.")
export const BOOKING_CHECKED_IN = blockedQuote('checked_in', "This booking has already been checked in, so it can't be cancelled online. Please get in touch if you need help.")
export const EVENT_AFTER_CUTOFF: CustomerEventCancelQuote = {
  ...EVENT_QUOTE,
  canCancel: false,
  storeCredit: 0,
  blocked: { reason: 'after_cutoff', message: 'The date for cancelling this event online has passed. Please get in touch if you need help.' },
}

/** The cancel refused because the amount changed since the quote (Q18). */
export const FIGURES_CHANGED_REFUSAL = refused('The amount you would get back has changed. Please check the new amount and confirm again.', 'refund_changed')

/** While `customer_cancels` is off (the quote's route refuses as the cancel's does). */
export const CANCELS_OFF = refused("Cancelling online isn't available at the moment. Please get in touch and we'll help.", 'customer_cancels_off')
