// Brief W92k (the W92 account plan's W92k row and 5.2; L-A2, L-A7, R6): what the website says when a customer's browser
// payment for a booking change (a move, add-ons or a guest, or a booking still waiting for its payment) can't be started,
// and what its finish says about a payment that didn't end paid. Drafts for Wayne (none of these is drawn), with the
// site's apostrophes (’). Never the desk's words: no Stripe, no "Tell a manager", no Orders page, no ids.
import 'server-only'
import type { ApiErrorCode, BookingPaymentRefusal, BookingPaymentRefusalReason } from '@/contracts'
import { ApiError } from '@/server/http/errors'

export const BOOKING_PAYMENT_WORDS = {
  /** `website_flows` or `booking_changes` off (L-A2). The change itself may cost nothing, so the words name no payment. */
  switchedOff: 'Sorry, we can’t make this change online right now. Please try again later, or get in touch and we’ll help.',
  /** Not theirs, not there, or not a payment made on the website: the same words, so it never says one exists. */
  notFound: 'We couldn’t find that payment.',
  /** Stripe refused to start the payment: the change was undone in the same press. */
  notStarted: 'We couldn’t start the payment. Nothing has been charged, and your booking hasn’t changed. Please try again.',
  /**
   * The payment's start got no clear answer, or the booking couldn't be put back after a refusal: the page never got a
   * way to pay, so nothing can be charged. The booking is held until the 5-minute check undoes the change (it takes one
   * 15 minutes old), and a new change is refused until then (W89c2's sentence for an order).
   */
  unconfirmed: 'We couldn’t start the payment, and nothing has been or will be charged. Please try again in 15 minutes.',
  /** Still being confirmed: the page asks again for a while, then shows this. */
  pending: 'Your payment is still being confirmed. We’ll update your booking as soon as it’s done. You won’t be charged twice.',
  /** Refused, 3D Secure failed or left, or never confirmed: the payment was cancelled and the change undone. */
  notPaid: 'Your bank didn’t confirm the payment, so nothing has been charged and your booking hasn’t changed. Please try again or use another card.',
  /** R6: the payment went through for a change already undone: it is refunded in full by the 5-minute check. */
  refunding: 'Your payment went through after this change had been cancelled, so we’re refunding it in full. Nothing more will be charged.',
  /**
   * Nothing was taken, but the move can't be put back: the customer has since booked something that clashes with the old
   * session (on that day, or at that time). The change stays on the Orders page for a person.
   */
  notPutBack: 'Nothing has been charged, but we couldn’t put your booking back as it was. Please get in touch and we’ll sort it out.',
} as const

/**
 * A refusal in the website's words: its reason and words in `details` (contracts `bookingPaymentRefusalSchema`).
 * `logDetail`: what the Worker's log says of it (Stripe's own words, an id), never the answer.
 */
export function bookingPaymentRefusal(
  code: ApiErrorCode,
  reason: BookingPaymentRefusalReason,
  message: string,
  extras: { kinds?: string[]; logDetail?: string } = {}
): ApiError {
  const details: BookingPaymentRefusal = { reason, message, ...(extras.kinds ? { kinds: extras.kinds } : {}) }
  return new ApiError(code, message, { details, ...(extras.logDetail !== undefined ? { logDetail: extras.logDetail } : {}) })
}
