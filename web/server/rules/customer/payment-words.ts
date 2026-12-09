// Brief W92i (the W92 plan's 5.2 "W92i"; Q-A3, R4, R7; WQ224): what the website says when paying a failed renewal is
// refused, and when the payment has no clear end yet: W47r's refusals (memberships/retry-payment.ts) in the customer's
// words, never the desk's (no Stripe, no "Tell a manager", no Orders page, no ids). Drafts for Wayne (none of these is
// drawn), with the site's apostrophes (’). The plan's draft is marked.
import 'server-only'
import type { ApiErrorCode, CustomerPaymentRefusal, CustomerPaymentRefusalReason, CustomerPaymentRetryQuote } from '@/contracts'
import { ApiError } from '@/server/http/errors'

export const CUSTOMER_PAYMENT_WORDS = {
  /** `customer_payments` or `payment_retries` off (L-A2). */
  switchedOff: 'Sorry, we can’t take this payment online right now. Please try again later, or get in touch and we’ll help.',
  /**
   * W92i2 (the batch 3 review's S2): past the limit on payment presses from one address (the route's gate, before
   * anything is read). The card presses' sentence (card-words.ts). It says nothing of what was or wasn't taken: this
   * press took nothing, and the words stand whatever an earlier press did.
   */
  tooManyTries: 'Too many tries. Please wait a minute and try again.',
  /** Not theirs, not there, or held by an unpaid checkout (WQ103): W92g's words, the same for all three. */
  notFound: 'We couldn’t find that membership.',
  /** The membership isn't behind on a payment: it was never overdue, or the payment has gone through since the page was read. */
  nothingToPay: 'There’s nothing to pay on this membership right now. Your last payment may already have gone through.',
  /** Its last day has passed, or Stripe shows it cancelled or at its cancel date: paying would charge for a membership that has ended. */
  membershipEnded: 'This membership has ended, so we can’t take this payment. Please get in touch and we’ll help.',
  /** No card is saved: the popup's own "Save card and pay" saves one first. */
  noSavedCard: 'You don’t have a saved card yet. Add a card to make this payment.',
  /**
   * R4: a card save of the customer's is still in hand (a card step is open: the saved card isn't the subscription's
   * card yet, or its move has no clear answer). The old card is never charged. W92i3: said only while such a save is in
   * hand, when waiting does help (payment-retry.ts, `quoteNow`); with none, `cardNotUsable`.
   */
  cardNotReady: 'We’re still setting up your card with our payment provider. Please try again in a few minutes.',
  /**
   * W92i3 (the W92i2 report's noticed 6): R4 with no card save in hand: the saved card isn't the subscription's card
   * (the subscription has another, or none of its own) and nobody is moving it, so waiting changes nothing; a card saved
   * now is what pays it. The popup offers "Save card and pay" there and doesn't show these words; a press refused so does.
   */
  cardNotUsable: 'Your saved card can’t be used for this payment. Add a card to pay.',
  /** An earlier payment of this renewal is held with no clear end (W47r's `retry_held`). */
  stillConfirming: 'We’re still confirming your last payment with our payment provider. You don’t need to pay again.',
  /** Another change to the membership is in hand: a payment date change, or a cancel or undo step being sent. */
  busy: 'We’re making another change to your membership just now. Please try again in a few minutes.',
  /** R7: the amount or the card differs from what the customer confirmed. Shown over the new figures. */
  figuresChanged: 'This payment has changed since you opened this. Please check it and try again.',
  /** The bank said no: its own words (Stripe's sentence for the card error), and that nothing changed. */
  declined: (bankSaid: string): string => `${bankSaid}. Nothing has been taken.`,
  /** The bank's words when Stripe gave none. */
  declinedPlainly: 'Your card was declined',
  /** The plan's draft: the bank wants the customer to confirm the payment (3D Secure), which nobody can do from here. */
  bankConfirmation: 'Your bank wants to confirm this payment. Please call us.',
  /** Stripe refused the payment for a reason that isn't the bank's. Its own words go to the log. */
  notTaken: 'We couldn’t take this payment, and nothing has been taken. Please try again, or get in touch and we’ll help.',
  /** Something the website can't put right: no subscription, an invoice that isn't open or isn't in pounds. */
  getInTouch: 'We can’t take this payment online. Please get in touch and we’ll help.',
  /** Stripe couldn't be read or reached in time, or the database rolled the press back: nothing taken, and the next press is a new one. */
  tryAgain: 'We couldn’t take the payment just now. Nothing has been taken. Please try again.',
  /** The payment has no clear end yet: the automatic check settles it by reading. */
  confirming: 'We’re confirming this payment with our payment provider. You don’t need to pay again.',
  /** The payment went through and the membership isn't up to date yet (Stripe's own notice, or the automatic check, does it). */
  paidUpdating: 'Your payment has gone through. We’re bringing your membership up to date.',
  /** The payment went through after the membership had ended (W47r-a's hold): a person refunds it. */
  paidAfterEnd: 'Your payment went through, but your membership had already ended. We’ll be in touch to refund it.',
} as const

/**
 * W92i3: `card_not_ready` with no card save in hand, in its own reason and words. No reason of W47r's gives it by
 * itself: payment-retry.ts (`quoteNow`) reads whether a save is in hand and puts this in `card_not_ready`'s place.
 */
export const CARD_NOT_USABLE: { reason: CustomerPaymentRefusalReason; message: string } = { reason: 'card_not_usable', message: CUSTOMER_PAYMENT_WORDS.cardNotUsable }

/** The customer's reason and words for each of W47r's own reasons (a press's refusal, or the quote's `refusal`). */
const BY_RULE_REASON: Readonly<Record<string, { reason: CustomerPaymentRefusalReason; message: string }>> = {
  membership_not_found: { reason: 'membership_not_found', message: CUSTOMER_PAYMENT_WORDS.notFound },
  not_past_due: { reason: 'nothing_to_pay', message: CUSTOMER_PAYMENT_WORDS.nothingToPay },
  not_behind: { reason: 'nothing_to_pay', message: CUSTOMER_PAYMENT_WORDS.nothingToPay },
  nothing_to_pay: { reason: 'nothing_to_pay', message: CUSTOMER_PAYMENT_WORDS.nothingToPay },
  last_day_passed: { reason: 'membership_ended', message: CUSTOMER_PAYMENT_WORDS.membershipEnded },
  subscription_cancelled: { reason: 'membership_ended', message: CUSTOMER_PAYMENT_WORDS.membershipEnded },
  cancel_date_reached: { reason: 'membership_ended', message: CUSTOMER_PAYMENT_WORDS.membershipEnded },
  no_saved_card: { reason: 'no_saved_card', message: CUSTOMER_PAYMENT_WORDS.noSavedCard },
  card_not_moved: { reason: 'card_not_ready', message: CUSTOMER_PAYMENT_WORDS.cardNotReady },
  card_step_open: { reason: 'card_not_ready', message: CUSTOMER_PAYMENT_WORDS.cardNotReady },
  retry_held: { reason: 'still_confirming', message: CUSTOMER_PAYMENT_WORDS.stillConfirming },
  payment_date_changing: { reason: 'busy', message: CUSTOMER_PAYMENT_WORDS.busy },
  step_open: { reason: 'busy', message: CUSTOMER_PAYMENT_WORDS.busy },
  amount_not_confirmed: { reason: 'figures_changed', message: CUSTOMER_PAYMENT_WORDS.figuresChanged },
  amount_changed: { reason: 'figures_changed', message: CUSTOMER_PAYMENT_WORDS.figuresChanged },
  card_changed: { reason: 'figures_changed', message: CUSTOMER_PAYMENT_WORDS.figuresChanged },
  invoice_changed: { reason: 'figures_changed', message: CUSTOMER_PAYMENT_WORDS.figuresChanged },
  // Nothing was sent, and the same press again may go through: Stripe not read, no time left, the row changed mid-read.
  not_read: { reason: 'try_again', message: CUSTOMER_PAYMENT_WORDS.tryAgain },
  not_sent: { reason: 'try_again', message: CUSTOMER_PAYMENT_WORDS.tryAgain },
  key_refused: { reason: 'try_again', message: CUSTOMER_PAYMENT_WORDS.tryAgain },
  changed_since: { reason: 'try_again', message: CUSTOMER_PAYMENT_WORDS.tryAgain },
}

/**
 * The customer's reason and words for one of W47r's reasons. A reason with none of its own (no subscription, Stripe
 * has no such subscription or shows another customer's, no invoice, one not open or not in pounds, staff's
 * `permission_denied`) is something the website can't put right: `get_in_touch`.
 */
export function paymentRefusalWords(ruleReason: string): { reason: CustomerPaymentRefusalReason; message: string } {
  return (Object.hasOwn(BY_RULE_REASON, ruleReason) ? BY_RULE_REASON[ruleReason] : undefined) ?? { reason: 'get_in_touch', message: CUSTOMER_PAYMENT_WORDS.getInTouch }
}

/**
 * A payment press's refusal in the website's words: its reason and words in `details` (contracts
 * `customerPaymentRefusalSchema`). `logDetail`: what the Worker's log says of it (the desk's sentence, Stripe's own
 * words, an id), never the answer.
 */
export function paymentRefusal(
  code: ApiErrorCode,
  reason: CustomerPaymentRefusalReason,
  message: string,
  extras: { kinds?: string[]; quote?: CustomerPaymentRetryQuote; logDetail?: string } = {}
): ApiError {
  const details: CustomerPaymentRefusal = { reason, message, ...(extras.kinds ? { kinds: extras.kinds } : {}), ...(extras.quote ? { quote: extras.quote } : {}) }
  return new ApiError(code, message, { details, ...(extras.logDetail !== undefined ? { logDetail: extras.logDetail } : {}) })
}
