// New in W27 (E-plan 4.1, brief W27 item 5): the words of the refund pipeline's shared core, and every word staff see
// from an order refund (the staff app's refundOrder and RefundOrderDialog), moved here word for word ahead of the
// slices that use them (W28, W29). The event cancellations' words are in server/rules/events/failure-messages.ts.
// The test beside this file holds each to its source until the old function and the screen's own copy go.
import 'server-only'

// --- The pipeline's own (moved from server/rules/bookings/failure-messages.ts, which still exports it)

/** The legacy refund route's words for a refusal, which the old messages carried (`Failed to refund payment: …`). */
export const refundRefusedDetail = (stripeMessage: string): string => `Failed to refund payment: ${stripeMessage}`

// --- New in W27

/** The switch (E-plan 4.10, lead call L3), worded as step D's BOOKING_PATH_OFF. */
export const REFUND_PATH_OFF_MESSAGE = 'This is switched off in the booking system. Tell a manager.'

/**
 * An open claim holds its subject: no other refund on that order or event booking until reconcile settles it
 * (E-plan 4.2, `refund_open`). Step D's words for a booking, with the subject's own name.
 */
export const ORDER_REFUND_OPEN_MESSAGE = "A refund on this order is still being checked. Don't refund it again: check the Orders page in a few minutes."
export const EVENT_BOOKING_REFUND_OPEN_MESSAGE = "A refund on this event booking is still being checked. Don't refund it again: check the Orders page in a few minutes."

// --- Order refunds: every reason refundOrder answers with, and its words, word for word (E-plan 1.2)
//
// Moved ahead of W28 and W29, which use them. What is NOT moved, on purpose (E-plan 4.3, and "six things" item 4): the
// warnings that only described half-finished states the old code could leave ("needs a manual check", "recording it
// locally failed partway through", the store credit that "gave no clear answer"), and the words of the old "settle on
// the next press" machinery (shared/heldCardRefund's three "An earlier card refund..." sentences). One transaction and
// a key from the claim leave no such state to describe; W28 names each as a difference.

/** refundOrder's reasons, as its `RefundOrderFailureReason`. The test holds this list to the old function's own. */
export const ORDER_REFUND_REASONS = [
  'permission_denied',
  'invalid_params',
  'order_not_found',
  'line_item_not_found',
  'booking_not_supported',
  'use_event_cancellation',
  'already_refunded',
  'restock_decision_required',
  'no_payment_intent_for_card_refund',
  'gift_card_already_redeemed',
  'session_pass_already_used',
  'membership_instance_not_found',
  'session_pass_instance_not_found',
  'refund_failed',
  'refund_unsure',
  'store_credit_failed',
  'unexpected_error',
] as const
export type OrderRefundReason = (typeof ORDER_REFUND_REASONS)[number]

/** `order_not_found` and `unexpected_error` have no fixed words of their own: the first has none at all, the second carries the error's. */
export const ORDER_REFUND_WORDS = {
  // permission_denied (two texts)
  noStaffRecord: (email: string): string => `No staff record matches the logged-in user's email (${email}).`,
  notPermitted: 'This staff member is not permitted to issue refunds (can_issue_refunds is not enabled).',
  // invalid_params (two texts)
  orderAndLinesRequired: 'orderId and at least one lineItemId are required.',
  methodInvalid: 'refundMethod must be "card" or "credit".',
  // line_item_not_found
  lineNotOnOrder: 'One or more selected line items do not exist on this order.',
  // use_event_cancellation
  useEventCancellation: "Event places are cancelled and refunded from the event's attendee list.",
  // booking_not_supported
  bookingNotSupported: 'Booking line items are not refundable here — use the booking cancellation/refund flow instead.',
  // already_refunded
  alreadyRefunded: (lineIds: readonly string[]): string => `Already refunded: ${lineIds.join(', ')}`,
  // restock_decision_required
  restockDecisionRequired: (lineId: string): string => `A restock decision (true or false) is required for product line item ${lineId}.`,
  // gift_card_already_redeemed (two texts: not found; voided or any of it spent)
  giftCardNotFound: (lineId: string): string => `Gift card for line item ${lineId} not found.`,
  giftCardRedeemed: (lineId: string): string => `Gift card for line item ${lineId} has already been redeemed (or voided) in part or in full — it can no longer be refunded.`,
  // session_pass_instance_not_found
  passNotFound: (lineId: string): string => `No customer_session_passes row references line item ${lineId}.`,
  // session_pass_already_used
  passUsed: (lineId: string, remaining: number, granted: number): string =>
    `Session pass for line item ${lineId} has already had sessions used from it (${remaining} of ${granted} remaining) — it can no longer be refunded.`,
  // membership_instance_not_found
  membershipNotFound: (lineId: string): string => `No customer_memberships row references line item ${lineId}.`,
  // no_payment_intent_for_card_refund
  noPaymentIntent: 'This order has no stripe_payment_intent_id — nothing was ever charged to a card, so there is no card to refund. Use store credit instead.',
  // refund_failed (three texts: the check before the refund, Stripe's refusal with no words, the subscription cancel with no words)
  cardCheckFailed: (detail: string): string => `Checking the card payment failed, so nothing was refunded: ${detail}`,
  refundFailedFallback: 'Failed to refund payment',
  subscriptionCancelFailedFallback: 'Failed to cancel subscription',
  // store_credit_failed (three texts)
  storeCreditNoCustomer: 'The order has no matching customer record — the store credit could not be applied and no refund was processed.',
  storeCreditAmountInvalid: 'The refund amount was invalid — no store credit was applied.',
  storeCreditFailed: 'Applying the store credit failed — no refund was processed.',
} as const

/**
 * `refund_unsure`: the old words for a card refund with no clear answer (shared/heldCardRefund.ts, used by refundOrder
 * and the event cancellations alike). Its second sentence ("pressing again first finds out whether it went") is only
 * true of the old code; W28 and W30 hold a claim for reconcile instead and name the change of words as a difference.
 */
export const heldRefundMessage = (amount: number): string =>
  `The card refund of £${amount.toFixed(2)} gave no clear answer, so it may have gone through, and nothing else was done. ` +
  "Check Stripe, but don't refund it there by hand: pressing again first finds out whether it went, and can't pay it twice."

/** The notes refundOrder gives its store credit rows, and the reason on a restock's stock adjustment (rows the replay compares). */
export const ORDER_REFUND_NOTES = {
  storeCreditAfterCard: 'Refund to store credit — the lines refunded exceeded the card portion of the payment; the card part went back to the card.',
  storeCredit: 'Refund to store credit — order line items refunded by staff.',
  restock: (orderId: string): string => `Refund Restock (Order #${orderId})`,
} as const

/** The Refund Line Items dialog's own words (RefundOrderDialog.tsx): what it says before, or instead of, the function's. */
export const ORDER_REFUND_DIALOG_WORDS = {
  restockChoiceMissing: 'Choose whether to restock every product line item selected.',
  noResponse: 'No response from the refund endpoint.',
  /** When a refusal carries no message (`order_not_found`): the reason in brackets. */
  refusedWithNoWords: (reason: string | undefined): string => `Refund failed (${reason ?? 'unknown reason'}).`,
  fallback: 'Failed to refund order.',
} as const

// --- New in W28 (order refunds on the Worker; E-plan 4.3, 4.5, 4.6)

/**
 * W27 review L4: the order is held by a refund on a *booking* paid on the same card payment (a claim with a card part
 * on this order), so staff looking at the order see no refund on it. The words name the payment.
 */
export const ORDER_PAYMENT_REFUND_OPEN_MESSAGE =
  "A refund on this order's card payment is still being checked. Don't refund it again: check the Orders page in a few minutes."

const money = (pounds: number): string => `£${pounds.toFixed(2)}`

/** What a person does about card money left owed after a refund that stands (W28a, review S2). */
const USE_REFUND_THE_REST = 'Use Refund the rest to give it another way.'
/** The detail of a card part the press had no time left to send: nothing reached Stripe. */
const NOT_SENT_DETAIL = 'it was not sent: there was no time left to send it'
/**
 * How the not-put-back words open (W30a, W30 review S1): Stripe's refusal with its reason, or, for a part never sent,
 * that it wasn't sent in time (nothing was refused: Stripe was never asked).
 */
const cardRefundDidNotGo = (detail: string): string => (detail === NOT_SENT_DETAIL ? "The card refund wasn't sent in time" : `The card refund was refused (${detail})`)
/** The plan's store credit, which R2 gives although the card part didn't go: named, so nobody gives it again by hand. */
const storeCreditGiven = (storeCredit: number): string => (storeCredit > 0 ? ` (${money(storeCredit)} went to store credit as planned)` : '')

/** The words W28 adds (none is moved from the old function: each is for something the old code didn't do). */
export const ORDER_REFUND_NEW_WORDS = {
  /** E2: the order's payment hasn't finished (pending, failed), so there is nothing to give back yet. */
  orderNotPaid: "This order's payment hasn't finished, so nothing on it can be refunded yet. Finish or cancel the payment first, or use Resolve now on the Orders page after 15 minutes.",
  /** Review L3: no money moves without the figure staff were shown. */
  amountNotConfirmed: 'Check the refund figures and confirm again.',
  /** Q18's words (E-plan 4.7), for an order. */
  figuresChanged: 'The figures on this order have just changed. Check them and confirm again.',
  /** W143: the lines chosen come to £0 (a £0 staff plan's); on an order that sold a membership, how to end it. */
  nothingToRefund: (soldMembership: boolean): string =>
    soldMembership ? "There's nothing to refund on this order. To end the membership, use Cancel Membership." : "There's nothing to refund on this order.",
  /** Q42: cash can only be handed back for cash paid on the order. */
  noCashLeft: "No cash paid on this order is left to hand back, so it can't be handed back in cash.",
  onlyCashLeft: (limit: number): string => `Only ${money(limit)} of the cash paid on this order can be handed back. Check the amount and confirm again.`,
  owedMethodInvalid: 'refundMethod must be "card", "credit" or "cash".',
  amountNotPositive: 'The amount must be more than £0.',
  nothingOwed: 'Nothing is owed on this order any more.',
  owedChanged: (owed: number): string => `The amount owed has changed to ${money(owed)}. Check it and confirm again.`,
  onlyOwed: (owed: number): string => `Only ${money(owed)} is still to refund on this order. Check the amount and confirm again.`,
  reasonRequired: 'A reason is required for this.',
  reasonTooLong: (max: number): string => `The reason must be ${max} characters or fewer.`,
  /** R1 failed in the database and was rolled back: nothing was claimed and nothing was sent. */
  notSaved: "The refund couldn't be saved (the system was busy, or one of its records couldn't be written), so nothing was refunded. Try again.",
  /** Refund the rest's card refund refused before anything went (the lines' own refusal keeps the old words). */
  owedCardRefundFailed: (detail: string): string => `The card refund failed, so nothing was refunded: ${detail}`,
  /** A part the press had no time left to send: nothing went, as a refusal. */
  notSentDetail: NOT_SENT_DETAIL,
  /** What staff see for it: R1 was undone, so nothing was refunded and the same refund can be pressed again. */
  notSentInTime: "The card refund wasn't sent in time, so nothing was refunded. Try again.",
  /** No clear answer from Stripe: held for the automatic check (Q35's words). */
  unconfirmed: "The refund didn't get a clear answer, so it may or may not have gone. Don't refund it again. Check the Orders page in a few minutes.",
  /** The card part went and R2 couldn't record it yet: held for the automatic check, which records it (never resent). */
  goneNotRecorded: (cardGone: number): string =>
    `${money(cardGone)} went back to the card, but the refund couldn't be finished on the order yet. It's on hold: don't refund it again. Check the Orders page in a few minutes.`,
  /**
   * The card refund didn't go and the lines can't go back as they were (a restocked item has been sold since). The
   * refund stands, the card money is owed, and the plan's store credit (`storeCredit`, what R2 gave) was given.
   * W30a (W30 review S1, the same words problem here): the words say the card refund didn't go back, never "nothing
   * went back", and name that store credit; the advice is Refund the rest either way (after a refusal, or a part
   * never sent, there is nothing to check in Stripe).
   */
  putBackBlocked: (detail: string, owed: number, storeCredit = 0): string =>
    `${cardRefundDidNotGo(detail)}, so it didn't go back to the card${storeCreditGiven(storeCredit)}, and the order can't be put back as it was: stock it returned has been sold since. The refund stands, and ${money(owed)} shows on the order as still to refund. ${USE_REFUND_THE_REST}`,
  /** The same when R2 failed too: nothing was given (no store credit either) and the claim waits for the automatic check. */
  putBackBlockedNotRecorded: (detail: string): string =>
    `${cardRefundDidNotGo(detail)}, so nothing went back, and the order can't be put back as it was: stock it returned has been sold since. The refund stands, but the money still to refund couldn't be recorded on the order yet. Don't refund it again: check the Orders page in a few minutes.`,
  /** The same when the undo failed for any other reason (a database fault). */
  putBackFailed: (detail: string, owed: number, storeCredit = 0): string =>
    `${cardRefundDidNotGo(detail)}, so it didn't go back to the card${storeCreditGiven(storeCredit)}, and the order couldn't be put back as it was. The refund stands, and ${money(owed)} shows on the order as still to refund. ${USE_REFUND_THE_REST}`,
  putBackFailedNotRecorded: (detail: string): string =>
    `${cardRefundDidNotGo(detail)}, so nothing went back, and the order couldn't be put back as it was. The refund stands, but the money still to refund couldn't be recorded on the order yet. Don't refund it again: check the Orders page in a few minutes.`,
} as const

// --- New in W29 (the membership line and the payment date change charge; E-plan 4.3, Wayne's Q40 and Q41)

/** The words W29 adds (the old `membership_instance_not_found` words are ORDER_REFUND_WORDS.membershipNotFound). */
export const MEMBERSHIP_REFUND_WORDS = {
  /**
   * Q40: the membership was paid by a card payment of its own, so its Card refund is a refund of that payment and
   * can't be sent together with a refund of the order's other payment (a claim has one card part).
   */
  refundAlone:
    'This membership was paid by its own card payment, separate from the rest of the order. To refund it to the card, refund the membership line on its own, then the other lines.',
  /** Q40: an order from before the booking system recorded the membership's own payment (placed before 11 Nov 2026). */
  paymentNotRecorded:
    "This membership was paid by its own card payment, which this order doesn't name, so it can't go back to the card from here. Use store credit instead, or tell a manager.",
  /** E10: the refund is done and the subscription's cancel is left for the automatic check. Added to the answer as a warning. */
  cancelLeft: (subscriptionId: string): string =>
    `The refund is done, but the membership's subscription (${subscriptionId}) couldn't be confirmed cancelled in Stripe yet, so it could still take its next payment. The automatic check tries again every 5 minutes, and it shows on the Orders page until it is cancelled. Don't refund it again.`,
  /** The stuck list's line for it, with what a person does if it stays. */
  cancelLeftListed: (subscriptionId: string): string =>
    `A membership was refunded, but its subscription (${subscriptionId}) couldn't be confirmed cancelled in Stripe yet, so it could still take its next payment. The automatic check tries again every 5 minutes. If this stays, cancel it in Stripe by hand, then press Mark sorted (needs the Issue refunds permission).`,
  /**
   * W36 (lead call L7): the stuck list's line once Stripe has refused the cancel for good on the automatic check's
   * retry: it is a person's now, and isn't tried again.
   */
  cancelRefusedListed: (subscriptionId: string): string =>
    `A membership was refunded, but Stripe refused to cancel its subscription (${subscriptionId}), so the automatic check has stopped trying and it could still take its next payment. Cancel it in Stripe by hand (or tell a manager), then press Mark sorted (needs the Issue refunds permission).`,
  /**
   * W58b (the W45 audit's row 26; W40 call 8): the same when Stripe can't find the subscription with the key in use
   * (deleted, or the other mode's), as W40's step words say it. Stripe refused nothing.
   */
  cancelMissingListed: (subscriptionId: string): string =>
    `A membership was refunded, but Stripe can't find its subscription (${subscriptionId}) with the club's payment account details, so the automatic check has stopped trying. Tell a manager: the subscription may have been deleted in Stripe, or belong to the other mode. Once it is cancelled in Stripe (or shown not to exist), press Mark sorted (needs the Issue refunds permission).`,
  /** R2's own note on the row it writes before the cancel is tried (as W13c's LEFT_AT_T2). */
  notCancelledYet: 'not cancelled yet: its membership has just been refunded',
} as const

/** Q41: what the dialog says under a membership line, before the press. Null when it has not been used. */
export function membershipUsedWords(creditSessionsTaken: number, futureCreditBookings: number): string | null {
  const parts: string[] = []
  if (creditSessionsTaken > 0) parts.push(`${creditSessionsTaken} credit ${creditSessionsTaken === 1 ? 'session' : 'sessions'} already taken`)
  if (futureCreditBookings > 0) parts.push(`${futureCreditBookings} future credit ${futureCreditBookings === 1 ? 'booking' : 'bookings'} will need payment`)
  return parts.length > 0 ? `${parts.join('; ')}.` : null
}

/** The reasons W28 adds to the old function's (ORDER_REFUND_REASONS), each with words above or a `refund_open` sentence. */
export const ORDER_REFUND_NEW_REASONS = [
  'refund_open',
  'order_not_paid',
  // W29 (Q40), in place of W28's `membership_not_built`.
  'membership_refund_alone',
  'membership_payment_not_recorded',
  'amount_not_confirmed',
  'figures_changed',
  // W143, in place of W28's `figures_changed` for a refund that comes to £0.
  'nothing_to_refund',
  'no_cash_left',
  'more_than_cash_left',
  'refund_not_saved',
  'amount_not_positive',
  'nothing_owed',
  'owed_changed',
  'more_than_owed',
  'reason_required',
  'reason_too_long',
] as const

/** The notes on Refund the rest's store credit on an order (W28). */
export const ORDER_OWED_NOTES = {
  storeCredit: 'Refund the rest of a failed order refund.',
  storeCreditAfterCard: 'Refund the rest of a failed order refund (the rest went back to the card).',
} as const

/**
 * W53 (W47 review L3; the builder's call: name the choice made, where the review's other way was to ask staff). It
 * already arrived "on the card" on a booking with more than one card payment: the money is recorded against the
 * payments the rule picks (the owed add-on lines first, then the booking's lines newest first), which on a part of
 * what is owed may not be the payment it came back to. The answer names where it was recorded, so staff can see the
 * choice. `parts`: what was recorded against each payment, with what that payment took on the card (W53a, W53 review
 * L1: the order's card portion, not its total) and the day it was made (London's). A wrong guess can't send money
 * twice: Stripe refuses a whole refund that asks a payment for more than it has left (W53a, W53 review L2: it doesn't
 * cap it), so a later card refund to that payment would be refused and show as money still to refund.
 */
export const arrivedRecordedOnWords = (parts: ReadonlyArray<{ amount: number; cardPayment: number; orderedAt: string }>, cardPayments: number): string => {
  const day = (iso: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso))
  const list = parts.map((part) => `${money(part.amount)} against the ${money(part.cardPayment)} card payment of ${day(part.orderedAt)}`)
  const last = list.pop() ?? ''
  return `This booking has ${cardPayments} card payments. Recorded as back on the card: ${list.length > 0 ? `${list.join(', ')} and ${last}` : last}. If the money came back to a different one of them, a later card refund to that payment may be refused by Stripe and will then show as money still to refund.`
}

// --- W47a (W47 review L2): It already arrived "on the card", when the card can't account for all of it

/**
 * It already arrived "on the card" records what arrived as card money only up to what the card payment still has
 * (W47), so the lines never read more card money back than the payment took; the rest is on no line, exactly as
 * "another way" records it. That cap is right (a refusal would leave money staff have seen arrive impossible to
 * clear), but until W47a nothing told staff, so someone who chose the wrong place never learned. `card`: what was
 * recorded against the card payment; `other`: the rest. On a booking the limit is the card money its own lines can
 * still give back, so the words say that.
 */
export const arrivedCardShortWords = (on: 'order' | 'booking', card: number, other: number): string => {
  const check = 'Check you chose the right place.'
  if (on === 'order') {
    return card > 0
      ? `Only ${money(card)} could be recorded against the card payment (it had ${money(card)} left); the other ${money(other)} is recorded as reached another way. ${check}`
      : `None of the ${money(other)} could be recorded against a card payment (the order has no card money left to record it against); it is recorded as reached another way. ${check}`
  }
  return card > 0
    ? `Only ${money(card)} could be recorded against the card payment (this booking had ${money(card)} of card money left); the other ${money(other)} is recorded as reached another way. ${check}`
    : `None of the ${money(other)} could be recorded against a card payment (this booking has no card money left to record it against); it is recorded as reached another way. ${check}`
}

// --- W47 (G-plan 4.7; W35 audit F1, W45 audit row 54): the "Money still to refund" list (refunds/money-owed-list.ts)

/**
 * Where Refund the rest runs for each line of the list, and what the list says under the money kept on lapsed
 * bookings. Kept money is not owed: Wayne (18 Nov) named Adjust store credit as the way to give some back as goodwill.
 */
export const MONEY_OWED_WORDS = {
  order: 'On this order: Refund the rest (to the card, to store credit, or in cash where cash was paid) or It already arrived.',
  orderWithEvent:
    "On the order that paid for this event booking: Refund the rest or It already arrived, here or on the event's attendee list (turn on Show cancelled there if the booking is fully cancelled).",
  booking: 'On the booking: open it and use Refund the rest (to the card or to store credit) or It already arrived.',
  cancelledBooking: 'On the cancelled booking: open it and use Refund the rest (store credit only on a cancelled booking) or It already arrived.',
  lapsedBooking: 'On the lapsed booking: open it and use Refund the rest (store credit only on a cancelled booking) or It already arrived.',
  keptNote:
    "This money was kept under the club's rule for a booking that lapses inside 24 hours of its session, or after it has started. None of it is owed. To give some back as goodwill, use Adjust store credit on the customer.",
} as const
