// Brief W89c (W89a plan 1's CheckoutNotice, 3.1, 3.2; WQ139: the lead drafts the words Figma doesn't give, Wayne
// settles them on the preview): what a customer is told when the website's order is refused, and how a payment ended.
// Plain words, no staff terms (no "reader", "T1", "reconcile", "Stripe", "claim" or "pending"), and nothing a customer
// can't act on. The rules refuse with the staff reasons (place-order.ts, price-basket.ts); website-order.ts turns each
// into one of these, so no staff sentence reaches the website (as customer/cancel-words.ts for the cancels).
import 'server-only'
import type { WebsiteOrderRefusalReason } from '@/contracts'

const money = (pence: number): string => `£${(pence / 100).toFixed(2)}`

export const WEBSITE_WORDS = {
  /** ORDER_SWITCH's `website_orders` is off (W89a plan L19). */
  switched_off: "Checkout isn't open at the moment, so nothing has been charged. Please try again later, or get in touch.",
  /**
   * Something the website can't buy yet. Until W89d a membership or a pass; since W89d nothing the website's order
   * answers it (kept in the contract's reasons for anything later).
   */
  not_built: "This can't be bought online just yet. Remove it from your bag to carry on, or get in touch.",
  /** The order routes' and the email check's own limit (W89a plan 4). */
  too_many_tries: 'Too many tries. Wait a minute and try again.',
  /** Turnstile (WQ4) didn't pass, or the page sent no token. */
  security_check: "We couldn't check this was you. Please try again.",
  /** WQ140: the lead's draft (29 Nov), for Wayne. The page sends the code itself, as the sign-in popup does. */
  email_needs_code: "This email already has an account. We've sent a 6-digit code to it. Enter it to carry on.",
  details_needed: 'Please check the following before you pay.',
  terms_needed: 'Please tick to confirm you have read and accept the terms before you pay.',
  /** A line that can't be bought now (full, closed, a day already booked, stock short): its own words come with it. */
  line_unavailable: "Something in your bag can't be booked or bought any more. Please check your order and press Pay now again.",
  code_problem: "A code you entered can't be used. Please check it and press Pay now again.",
  /** W03-decisions Q10 for a customer (W89a plan L18): another order of theirs is still being paid. */
  order_still_processing: "Another order of yours is still being paid for. Please wait a few minutes, then try again.",
  /** The amount due or the amount to pay isn't what the page showed (W89a plan 3.2). Nothing was charged. */
  total_changed: (amountDuePence: number) =>
    `The total for your order has changed to ${money(amountDuePence)} since you opened checkout. Nothing has been charged. Please check your order and press Pay now again.`,
  /** The Health & Safety page couldn't be read to record its version (WQ94). Nothing was written. */
  waiver_unavailable: "We couldn't load the Health & Safety terms just now, so nothing has been booked or charged. Please try again in a moment.",
  /** The payment couldn't be started (W89a plan 3.1 step 5): the order was undone. */
  payment_not_started: "We couldn't start the payment. Nothing has been charged. Please try again.",
  /**
   * The payment's start got no clear answer: held for the automatic check. The page never got a way to pay, so nothing
   * can be charged; reconcile undoes the order at 15 minutes, and until then Pay again is refused (W89c2, review S5:
   * the lead's draft, 30 Nov, for Wayne on the preview).
   */
  payment_unconfirmed: "We couldn't start the payment, and nothing has been or will be charged. Please try again in 15 minutes.",
  /** T1 failed in the database and was rolled back. */
  not_saved: "Something went wrong and your order wasn't placed. Nothing has been charged. Please try again.",
  /** Anything with no words of its own. */
  cannot_buy: "We couldn't place your order. Nothing has been charged. Please check your order and try again, or get in touch.",
  // W89c2 (W89c review S2; the lead's words, 30 Nov): the route layer's own refusals on a website route
  // (server/http/website-refusals.ts), never the staff sentences.
  /** CONFLICT: a press with this key is still running. */
  still_working: "We're still working on your last request. Please wait a moment and try again.",
  /** CONFLICT, `key_stuck`: a press with this key started over 5 minutes ago and never finished (the Worker stopped). */
  key_stuck: 'Something went wrong part way through. Please check your email or your account before paying again.',
  /** IDEMPOTENCY_MISMATCH: the key was used for a different body. */
  refresh_needed: 'Something changed. Please check your order and try again.',
  /**
   * W90a2 (WQ149; the lead drafts, Wayne settles on the preview): Book now can't book at once any more (something to
   * pay, the Health & Safety page updated, no date of birth held). The panel goes on to the checkout, which shows why.
   */
  checkout_needed: 'Please finish this booking at checkout. Nothing has been booked or charged.',
} as const satisfies Record<WebsiteOrderRefusalReason, string | ((pence: number) => string)>

/** W89c2 (S2): VALIDATION from the route layer (the request's shape), with the fields when known. */
export const ROUTE_DETAILS_WORDS = 'Please check your details and try again.'

/** What settle says about a payment that hasn't ended paid (W89a plan 3.1 step 7, L21). */
export const SETTLE_WORDS = {
  /** Still being confirmed: the page asks again for a while, then shows this. */
  pending: "Your payment is still being confirmed. We'll email you as soon as it's done. You won't be charged twice.",
  /** Refused, cancelled or never confirmed (Figma's CheckoutNotice). */
  not_paid: "Your bank didn't confirm the payment, so nothing has been charged. Please try again or use another card.",
  /** The payment went through for an order that had already been undone: refunded automatically. */
  refunding: "Your payment went through after your order had been cancelled, so we're refunding it in full. Nothing more will be charged.",
  /**
   * W89d (the lead drafts, Wayne settles on the preview, WQ139): the payment went through but the membership couldn't
   * be set up, so everything taken was refunded and the order cancelled.
   */
  membership_refunded: "We couldn't set up your membership, so we've refunded your payment in full and your order wasn't placed. Please try again, or get in touch.",
  /** W89d (WQ139, as above): nothing to pay today, the card was saved, but the membership couldn't be set up. */
  membership_not_set_up: "We couldn't set up your membership, so nothing has been charged and your order wasn't placed. Please try again, or get in touch.",
  /** W89d (WQ139, as above): nothing to pay today, and the bank didn't confirm the card to be saved for the membership. */
  card_not_confirmed: "Your bank didn't confirm your card, so nothing has been charged or saved. Please try again or use another card.",
  /** The order isn't this customer's, or the token doesn't fit it: the same words, so it never says one exists. */
  not_found: "We couldn't find that order.",
} as const

/**
 * W89e (W89a plan 6.1): what the order read says when there is no confirmation to show yet, or ever. Still being paid:
 * settle's own words (the page settles it and asks again, L21). A payment that failed: plan 6.1's words.
 */
export const ORDER_VIEW_WORDS = {
  pending: SETTLE_WORDS.pending,
  not_paid: "This order wasn't completed and nothing was charged.",
  not_found: SETTLE_WORDS.not_found,
} as const

/**
 * W89e (W89a plan 6.3; WQ139: the lead drafts, Wayne settles them on the preview): a guest's waiver Sign refused. The
 * Health & Safety page couldn't be read to record its version (WQ94): nothing was written.
 */
export const WAIVER_WORDS = {
  waiver_unavailable: "We couldn't load the waiver just now, so it hasn't been signed. Please try again in a moment.",
  // W89f (the lead's change to W89e decision 1).
  waiver_changed: 'The waiver has just been updated. Please read it again before signing.',
} as const

/** The words for a refusal reason (the one with a figure takes it). */
export function websiteWords(reason: WebsiteOrderRefusalReason, amountDuePence = 0): string {
  const words = WEBSITE_WORDS[reason]
  return typeof words === 'function' ? words(amountDuePence) : words
}
