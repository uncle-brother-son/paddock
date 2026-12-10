import type { BookingChangePayAsk, BookingChangePayInput, BookingChangePayment, BookingChangePayQuote, FinishBookingPaymentOutput } from '@/contracts/booking-payments'
import type { PayWith } from '@/lib/checkout/form'
import type { StripeOutcome } from '@/lib/checkout/payment-seam'
import { SETTLE_EVERY_MS, SETTLE_FOR_MS, type PaymentAsked } from '@/lib/checkout/place-order'
import { isNothing, minus } from '@/lib/checkout/summary'
import { walletFor, type WalletFor } from '@/lib/checkout/wallet'
import { CHECKOUT_COPY } from '@/lib/checkout/words'
import { pounds } from '@/lib/shop/money'

import { ACCOUNT_CHANGE_PAY_COPY as WORDS } from './words'
import type { AccountWrite } from './writes'

// W92k (the W92 account plan's W92k row; WQ239 to WQ241, WQ245): paying for a change to a booking the customer already
// has, in the browser. A dearer move, add-ons and a booking still waiting for its payment (W92l to W92n) share one step
// (components/account/ChangePayPopup.tsx), and these are its rules, without React. Each change gives the step its own
// quote and its own press, bound to its booking; nothing here names a customer, and no figure is worked out here: each
// is the Worker's text, written with `pounds` (WQ123) and sent back as it came (R7).

/** A line of what is being paid for: the change's own ("One Towel Hire × 1", "£3"), or one of the step's (`changePayRows`). */
export type ChangeLine = { key: string; label: string; value: string | null }

/**
 * A change's quote as the step shows it: the change's own lines, how it can be paid, and what else of it the change's
 * press sends back as it was shown (`agreed`: the add-on credits an add-ons quote used; null, nothing).
 */
export type ChangePayShown<Agreed = null> = { lines: readonly ChangeLine[]; pay: BookingChangePayQuote; agreed: Agreed }

/** What a change's press answers: the payment for the browser to confirm, or null when nothing was left for a card and the change is made. */
export type ChangePayAnswer = { payment: BookingChangePayment | null }

/** What the step asks of the Worker. `quote` and `pay` are the change's own, bound to its booking by its page; `finish` is the one route all three share (writes.ts). */
export type ChangePayCalls<Answer extends ChangePayAnswer, Agreed = null> = {
  /** What there is to pay now, with the store credit and gift card chosen, or why the change can't be made. A read: no key. */
  quote: (login: string, ask: BookingChangePayAsk) => Promise<AccountWrite<ChangePayShown<Agreed>>>
  /** The change, with the figures the customer was shown: how it is paid, and what else of the quote it sends back. */
  pay: (login: string, key: string, sent: BookingChangePayInput, agreed: Agreed) => Promise<AccountWrite<Answer>>
  /** How its payment ended, from Stripe, with the change finished or undone to match. Safe to ask twice: no key. */
  finish: (login: string, pendingId: string) => Promise<AccountWrite<FinishBookingPaymentOutput>>
}

/** The press's name, for its key (lib/account/writes.ts, `PressKeys`): one change at a time, its popup's own. */
export const CHANGE_PRESS = 'change:pay'

/** Nothing chosen to pay with: what the first quote is asked for (WQ129: store credit starts unticked). */
export const NOTHING_CHOSEN: BookingChangePayAsk = { storeCredit: null, giftCard: null }

/** How long the step waits after the stepper's last press before it asks the Worker again (the checkout's). */
export const CHANGE_QUOTE_PAUSE_MS = 300

/** The gift card, while it pays something: a problem, or one not needed, takes nothing from it. */
const giftCardUsed = ({ giftCard }: BookingChangePayQuote): { code: string; last4: string | null; used: string } | null =>
  giftCard && giftCard.problem === null && giftCard.used !== null && !isNothing(giftCard.used) ? { code: giftCard.code, last4: giftCard.last4, used: giftCard.used } : null

/** The store credit this would use, as the Worker gives it; null for none. */
const storeCreditUsed = ({ storeCredit }: BookingChangePayQuote): string | null => (storeCredit && !isNothing(storeCredit.used) ? storeCredit.used : null)

/**
 * The customer's choice as the quote for it left it, which the step shows and asks with from then on: the store credit
 * the Worker uses (less than was asked for, when there is less of it left or less to pay) and the gift card that is on.
 * A card that can't be used is let go (`giftCardWords` says why), so what is shown, asked and sent is one quote's.
 */
export function changePayChoice(pay: BookingChangePayQuote): BookingChangePayAsk {
  return { storeCredit: storeCreditUsed(pay), giftCard: giftCardApplied(pay)?.code ?? null }
}

/** The rows under the change's own lines: what store credit and a gift card take off, then "To pay", what is left for a card. */
export function changePayRows(pay: BookingChangePayQuote): ChangeLine[] {
  const storeCredit = storeCreditUsed(pay)
  const giftCard = giftCardUsed(pay)
  return [
    ...(storeCredit !== null ? [{ key: 'store-credit', label: WORDS.storeCredit, value: minus(storeCredit) }] : []),
    ...(giftCard ? [{ key: 'gift-card', label: WORDS.giftCard(giftCard.last4 ?? ''), value: minus(giftCard.used) }] : []),
    { key: 'to-pay', label: WORDS.toPay, value: pounds(pay.toPay) },
  ]
}

/** The checkout's rule (components/checkout/Checkout.tsx): a code that can't be used is let go, but one only not needed yet stays on. */
const keptOn = (problem: { reason: string } | null): boolean => problem === null || problem.reason === 'not_needed'

/** The gift card as its chip and the line under it show it: its last four, what it pays and what that leaves on it. Null: none is on. */
export function giftCardApplied({ giftCard }: BookingChangePayQuote): { code: string; chip: string; line: string | null } | null {
  if (!giftCard || !keptOn(giftCard.problem)) return null
  const { code, used, left } = giftCard
  const last4 = giftCard.last4 ?? ''
  return { code, chip: CHECKOUT_COPY.giftCardChip(last4), line: used !== null && left !== null ? CHECKOUT_COPY.giftCardLine(last4, pounds(used), pounds(left)) : null }
}

/** Why the gift card just tried can't be used, in the Worker's words; null when it can, or none was tried. */
export function giftCardWords({ giftCard }: BookingChangePayQuote): string | null {
  return giftCard && !keptOn(giftCard.problem) ? (giftCard.problem?.message ?? null) : null
}

/** What a press sends of how it is paid: the figures shown, each as the Worker gave it, so it takes them only if they still stand. */
export function changePaySentOf(pay: BookingChangePayQuote, way: PayWith): BookingChangePayInput {
  const giftCard = giftCardUsed(pay)
  return {
    storeCredit: storeCreditUsed(pay),
    giftCard: giftCard ? { code: giftCard.code, amount: giftCard.used } : null,
    // A wallet gives a card: to the Worker's payment it is one (contracts/booking-payments.ts).
    payWith: !pay.cardNeeded ? null : way === 'saved_card' ? 'saved_card' : 'card',
    confirmed: { amountDue: pay.amountDue, toPay: pay.toPay },
  }
}

/** What a wallet's sheet is for: the figure a card pays, the Worker's. Null: no card is asked for, so no wallet button. */
export const changeSheetFor = (pay: BookingChangePayQuote): WalletFor | null => walletFor({ toPay: pay.toPay, cardNeeded: pay.cardNeeded, membershipTerms: null })

/**
 * What a press came to:
 *  - `paid`: the change is made, with what its press answered;
 *  - `waiting`: the payment is still being confirmed after 30 seconds. Stripe's own notice or the 5-minute check ends it
 *    either way, so the step closes, saying so;
 *  - `not_paid`: nothing was taken and the change was undone (or, paid too late, it is being refunded), in the Worker's
 *    words; `cardWords`: the bank's own line for a card it refused;
 *  - `refused`: the Worker wouldn't make the change, or has no such payment, in its words: nothing was taken;
 *  - `signed_out`: a login it won't take, before anything was given to Stripe;
 *  - `no_answer`: the press got no answer and may have gone through: its key is kept, so the same press again gets what
 *    the Worker did.
 */
export type ChangePayEnd<Answer> =
  | { kind: 'paid'; answer: Answer }
  | { kind: 'waiting'; message: string }
  | { kind: 'not_paid'; message: string; cardWords: string | null }
  | { kind: 'refused'; message: string; reason: string | null }
  | { kind: 'signed_out' }
  | { kind: 'no_answer' }

/** The time, as the asking goes by it; a story or a test gives its own. */
export type ChangePayClock = { now: () => number; wait: (ms: number) => Promise<void> }
const CLOCK: ChangePayClock = { now: () => Date.now(), wait: (ms) => new Promise((done) => setTimeout(done, ms)) }

/**
 * One press, to its end, as the checkout places and settles an order (lib/checkout/place-order.ts):
 *  1. the change's own press, under its key: the Worker holds the change and makes its payment. Nothing left for a card:
 *     the change is made, and that is the end;
 *  2. Stripe confirms the payment in the browser: the typed card, the saved card, or the wallet's sheet;
 *  3. whatever Stripe answered, the Worker is asked how it ended (`finish`): Stripe.js's word is never taken for it. A
 *     card the bank refused is asked about too, so the change is undone at once and not 15 minutes later. While it is
 *     still being confirmed it is asked again every 2 seconds, for up to 30.
 *
 * Once Stripe has answered, the card may have been charged: an ask that gets no answer, a login that has run out or a
 * limit reached says nothing of the payment, so it is asked again like one still being confirmed, and the press never
 * ends as "nothing has been charged" on the strength of it (W90b2's S1). A press sent again after 15 minutes is answered
 * without its client secret: there is nothing to give to Stripe, and the Worker says how it ended. Null: the press
 * wasn't sent (another was on its way).
 */
export async function payForChange<Answer extends ChangePayAnswer>(steps: {
  press: () => Promise<AccountWrite<Answer> | null>
  confirm: (payment: PaymentAsked) => Promise<StripeOutcome>
  finish: (pendingId: string) => Promise<AccountWrite<FinishBookingPaymentOutput>>
  clock?: ChangePayClock | undefined
}): Promise<ChangePayEnd<Answer> | null> {
  const clock = steps.clock ?? CLOCK
  const sent = await steps.press()
  if (sent === null) return null
  if (sent.kind === 'refused') return { kind: 'refused', message: sent.message, reason: sent.reason }
  if (sent.kind === 'signed_out') return { kind: 'signed_out' }
  // No answer, or a key the Worker gave up on: either way it can't be said whether the change was made.
  if (sent.kind !== 'done') return { kind: 'no_answer' }
  const { payment } = sent.answer
  if (payment === null) return { kind: 'paid', answer: sent.answer }

  let cardWords: string | null = null
  if (payment.clientSecret !== undefined) {
    try {
      cardWords = (await steps.confirm({ kind: 'payment', clientSecret: payment.clientSecret, savedCard: payment.savedCard })).cardWords
    } catch {
      cardWords = null
    }
  }

  const started = clock.now()
  let words: string | null = null
  for (;;) {
    const read = await steps.finish(payment.pendingId)
    if (read.kind === 'done') {
      const { status, message } = read.answer
      if (status === 'paid') return { kind: 'paid', answer: sent.answer }
      // WQ174: a card the bank refused has the bank's own line, so the notice says only that nothing was charged.
      if (status === 'not_paid') return { kind: 'not_paid', message: cardWords === null ? (message ?? WORDS.notPaid) : WORDS.cardRefused, cardWords }
      words = message ?? words
    } else if (read.kind === 'refused' && read.reason === 'payment_not_found') {
      return { kind: 'refused', message: read.message, reason: read.reason }
    }
    if (clock.now() - started >= SETTLE_FOR_MS) return { kind: 'waiting', message: words ?? WORDS.stillConfirming }
    await clock.wait(SETTLE_EVERY_MS)
  }
}
