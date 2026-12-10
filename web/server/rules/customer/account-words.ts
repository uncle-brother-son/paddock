// Brief W92e (the W92 account plan, 5.2 "W92e"; lead calls L-A2, L-A10; G18): what the account's Personal info,
// Preferences and Resend buttons say when a press is refused. The customer's words, never staff's: drafted here, the lead
// and Wayne settle them on the preview (WQ139). A field's words are the checkout's (orders/checkout-words.ts), so a name
// or a postcode is asked for the same way on both. A guest is "they" (G18: never a guessed pronoun).
//
// W92fg-fixes (the W92g report's noticed 2): the website's apostrophes are curly (’), as cancel-words.ts and
// membership-words.ts have them; the website's own copies of these sentences (its samples, stories and tests) changed
// with them, and words-apostrophes.test.ts holds all three files to it.
import 'server-only'
import type { ApiErrorCode, CustomerAccountRefusal, CustomerAccountRefusalReason } from '@/contracts'
import { ApiError } from '@/server/http/errors'
import { fieldWords } from '@/server/rules/orders/checkout-words'
import { CUSTOMER_CHANGE_WORDS } from './change-words'

/** A guest's first name, as the Figma toasts name them ("Waiver email sent to Sam"); the whole name when it has one word. */
export const firstNameOf = (name: string | null | undefined): string => name?.trim().split(/\s+/)[0] || 'your guest'

export const ACCOUNT_WORDS = {
  /** `customer_details` off (L-A2): every press of the slice. For Wayne to settle. */
  switchedOff: 'Sorry, we can’t make this change online right now. Please try again later.',
  noDateOfBirth: 'We need your date of birth for a birthday treat. Get in touch and we’ll add it for you.',
  guestNotFound: 'We couldn’t find this guest on your bookings.',
  giftCardNotFound: 'We couldn’t find this gift card on your order.',
  ownPlace: 'Your own place needs no waiver email: you agree to the waiver when you book.',
  /** Signed already, or (an event's place) asked to sign nothing. */
  nothingToSign: (name: string) => `${name} has nothing left to sign.`,
  bookingCancelled: 'This booking is cancelled, so there is nothing to sign.',
  /** An event's place: cancelled on its own, with its booking, or with the event. */
  placeCancelled: 'This place is cancelled, so there is nothing to sign.',
  /** W92lmn2: a payment is open on the guest's booking (the words paying for a booking is refused in then). */
  paymentOpen: CUSTOMER_CHANGE_WORDS.settlePaymentOpen,
  sessionEnded: 'This session has finished, so the waiver can no longer be signed online.',
  eventEnded: 'This event has finished, so the waiver can no longer be signed online.',
  noEmail: (name: string) => `We don’t have an email address for ${name}. They can sign when they arrive.`,
  sentRecently: (name: string) => `We sent ${name}’s waiver email in the last 10 minutes. Please wait a little before sending it again.`,
  waiverDailyLimit: (name: string) => `${name}’s waiver email has been sent 5 times today. Please try again tomorrow.`,
  giftCardDailyLimit: 'This gift card has been sent 3 times today. Please try again tomorrow.',
  notEmailed: 'This gift card isn’t sent by email.',
  voided: 'This gift card can’t be used any more, so it can’t be sent again.',
  expired: 'This gift card has expired, so it can’t be sent again.',
  /**
   * W92e4 (the W92e3 report's noticed 2): Save details ended twice by Postgres in a deadlock: nothing was saved. W92f (the
   * W92e34 review's S1): also a save of the three rolled back by any other database failure.
   */
  tryAgain: 'That didn’t save. Please try again.',
} as const

/**
 * A refusal in the website's words: its reason and words in `details` (contracts `customerAccountRefusalSchema`), and the
 * field it names. `logDetail` (W92e4): what the Worker's log says of it, never the answer.
 */
export function accountRefusal(code: ApiErrorCode, reason: CustomerAccountRefusalReason, message: string, extras: { field?: string; kinds?: string[]; logDetail?: string } = {}): ApiError {
  const details: CustomerAccountRefusal = { reason, message, ...(extras.kinds ? { kinds: extras.kinds } : {}) }
  return new ApiError(code, message, { ...(extras.field !== undefined ? { field: extras.field } : {}), details, ...(extras.logDetail !== undefined ? { logDetail: extras.logDetail } : {}) })
}

/** A field the press can't go ahead without, or can't use, in the checkout's words (`field`: its path in the input). */
export function fieldRefusal(reason: 'required' | 'invalid', field: string): ApiError {
  return accountRefusal('VALIDATION', reason, fieldWords(reason, field.slice(field.lastIndexOf('.') + 1)), { field })
}
