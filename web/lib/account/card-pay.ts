import { customerPaymentRetryQuoteSchema, type CustomerCardSaveOutput, type CustomerPaymentRetryFigures, type CustomerPaymentRetryOutput, type CustomerPaymentRetryQuote } from '@/contracts/customer-account'
import type { PayWith } from '@/lib/checkout/form'
import { penceOf } from '@/lib/checkout/wallet'
import { cardWords } from '@/lib/confirmation/order'
import { pounds } from '@/lib/shop/money'

import { ACCOUNT_CARD_PAY_COPY as WORDS } from './words'
import type { AccountWrite } from './writes'

// W92i (WQ224): paying a failed renewal from the card popup ("Save card and pay £45", and "Pay £45" with the saved card).
// The popup's own rules for it: what it offers from the Worker's quote, its words, what a press sends back as confirmed,
// what it says when the payment isn't taken, and the toast when it is. Words only: the amount is the quote's own text
// ("45.00"), written by `pounds` and sent back as it came (R7: nothing is summed or re-made here), the card is named by
// its brand and last four as the Worker gave them, and whether anything can be paid, and from which card, is the
// Worker's to say (server/rules/customer/payment-retry.ts, over W47r's rule).

/** The card a payment is taken from, as the page shows and confirms it: its brand and last four (never a Stripe id). */
export type PayCard = CustomerPaymentRetryFigures['card']

/**
 * What the popup offers of the failed renewal:
 * - `asking`: its quote is being read (the button shows the loading ring);
 * - `pay`: `amount` can be taken now ("45.00", as the quote gave it). `savedCard`: the saved card, when it can be
 *   charged as things stand ("Pay £45" with it: no new card needed); null when only a card saved now can pay it ("Save
 *   card and pay £45" alone);
 * - `none`: nothing to pay from here, so the popup only saves a card (W92h's own; so too with no failed renewal at all).
 */
export type PayOffer = { kind: 'asking' } | { kind: 'pay'; amount: string; savedCard: PayCard | null } | { kind: 'none' }

/** The offer with nothing to pay. */
export const NOTHING_TO_PAY: Extract<PayOffer, { kind: 'none' }> = { kind: 'none' }

/**
 * What a read of the quote came to: the offer; what the popup says of it (`note`: the Worker's words for why it can't
 * be paid here, or the popup's own when the quote couldn't be read; null: nothing to say); and whether the page behind
 * isn't as it shows (`stale`: it reads again). `signed_out`: a login the Worker won't take.
 */
export type PayQuoteRead = { kind: 'read'; offer: Exclude<PayOffer, { kind: 'asking' }>; note: string | null; stale: boolean } | { kind: 'signed_out' }

/** The saved card can't be charged yet (R4), and a save of it is still in hand: waiting helps. */
const CARD_NOT_READY = 'card_not_ready'
/** W92i3: the saved card can't be charged (R4: it isn't the membership's card) and no save of it is in hand: only a card saved now pays. */
const CARD_NOT_USABLE = 'card_not_usable'
/**
 * The reasons the popup itself answers when the quote still names an amount: a card saved now pays it, and "Save card
 * and pay" says so, so the Worker's words for them aren't shown over that button. No card is saved yet; or the saved
 * card can't be charged and no save is in hand (W92i3: the Worker's `card_not_usable`. Before it this was
 * `card_not_ready` with an amount, whose "try again in a few minutes" over a button that saves a card would say two
 * things at once, W92i2's S1; the Worker no longer gives that, and it is still answered the same way). With a save in
 * hand the Worker names no amount, and its words are shown: below.
 */
const A_CARD_SAVE_ANSWERS: ReadonlySet<string> = new Set(['no_saved_card', CARD_NOT_USABLE, CARD_NOT_READY])
/** The switch is off: the popup is W92h's own, with nothing said of a payment. */
const SWITCHED_OFF = 'switched_off'

/**
 * The offer a quote makes. An amount the saved card can pay as things stand: both ways to pay. An amount a card saved
 * now would pay (no card yet, or the saved one not the membership's with no save in hand): "Save card and pay" alone,
 * and nothing said (the popup is how a card is added). No amount: nothing to pay from here, with the Worker's words for
 * why (W92i2: so too while the saved card is still being set up), and the page behind reads again (it showed a payment
 * to make). A quote refused (the switch off, the membership not found), or with no answer: the popup only saves a
 * card; with the switch off nothing is said (as before W92i), with no answer the popup says it takes no payment.
 */
export function payOfferOf(read: AccountWrite<CustomerPaymentRetryQuote>): PayQuoteRead {
  if (read.kind === 'signed_out') return { kind: 'signed_out' }
  if (read.kind === 'refused') return { kind: 'read', offer: NOTHING_TO_PAY, note: null, stale: read.reason !== SWITCHED_OFF }
  if (read.kind !== 'done') return { kind: 'read', offer: NOTHING_TO_PAY, note: WORDS.notChecked, stale: false }
  const quote = read.answer
  const blocked = quote.blocked
  if (quote.amount === null) return { kind: 'read', offer: NOTHING_TO_PAY, note: blocked?.message ?? null, stale: true }
  // An amount the press couldn't send back as it came (the contract takes pounds and two pence figures), or nothing at all.
  const pence = penceOf(quote.amount)
  if (pence === null || pence <= 0) return { kind: 'read', offer: NOTHING_TO_PAY, note: WORDS.notChecked, stale: false }
  const savedCard = quote.canPay && quote.card ? quote.card : null
  return { kind: 'read', offer: { kind: 'pay', amount: quote.amount, savedCard }, note: blocked && !A_CARD_SAVE_ANSWERS.has(blocked.reason) ? blocked.message : null, stale: false }
}

/**
 * WQ227 (W92i2): whether the popup's opening quote chooses the saved card for the customer ("Pay £45" as the popup
 * opens, New Card second, beside it to choose instead). Only when that card can pay as things stand (the offer's
 * `savedCard`, the Worker's `canPay`), and only when the customer has done nothing with the ways to pay while the quote
 * was read (`untouched`: no way picked, no card begun, the focus not among them): a choice they made is never changed
 * under them, and the saved card is then on offer, not chosen. Asked of the opening quote alone: a quote read after a
 * press never chooses for them.
 */
export const opensOnSavedCard = (offer: PayOffer, untouched: boolean): boolean => untouched && offer.kind === 'pay' && offer.savedCard !== null

/**
 * WQ229 (W92i3): the way to pay the popup shows as chosen. `chosen`: the way the customer picked, or the one the popup
 * chose for them as its opening quote arrived (the saved card, WQ227); null, neither yet. `cardSaved`: the page that
 * opened the popup knows of a saved card (Update card; Add card is opened when there is none). While the opening quote
 * is read, with neither and a card saved: none (null), so New Card's fields aren't opened and then taken away again
 * when the quote says the saved card can pay: the popup shows the ways to pay with none chosen, and takes its shape
 * once, from the answer. With no card saved there is no saved card for the quote to choose, so a card (New Card's
 * fields) from the start, as Add card always opened: holding them back would only make that popup change shape, which
 * it never did. A way the customer picks meanwhile is chosen at once (theirs wins). Once the quote is read: theirs, the
 * popup's, or else a card. A popup opened with no failed renewal is never asking: a card.
 */
export const wayChosen = (offer: PayOffer, chosen: PayWith | null, cardSaved: boolean): PayWith | null => chosen ?? (offer.kind === 'asking' && cardSaved ? null : 'card')

/**
 * W92i2 (the batch 3 review's S1): whether the quote read after a payment refused says only that `card`, the card
 * that payment was to be taken from, is still being set up: it is the saved card the quote names, it isn't ready to
 * charge, and no amount is given (a save of it is in hand, so the Worker offers no second one). The popup then keeps
 * what it offered ("Pay £45" with that card, to press again in a few minutes) and never asks for the card again; read
 * as any other quote it would be nothing to pay, and the popup would go back to asking for a card. Any other card
 * named (it was replaced meanwhile), an amount given, another reason, or a quote refused or not answered: not this.
 */
export function cardStillSettingUp(read: AccountWrite<CustomerPaymentRetryQuote>, card: PayCard): boolean {
  if (read.kind !== 'done') return false
  const quote = read.answer
  return quote.amount === null && quote.blocked?.reason === CARD_NOT_READY && quote.card !== null && quote.card.brand === card.brand && quote.card.last4 === card.last4
}

/** The popup's words while it offers a payment: its button, the confirm line by it, the line over a wallet's own button, and what a screen reader hears while the press is on its way. */
export type CardPayWords = { button: string; confirm: string; walletLine: (wallet: string) => string; busy: string }

/**
 * The words for `amount`, by the card it is taken from: the saved card (`savedCard`: "Pay £45", "We’ll take £45 from
 * your Visa •••• 1234 now."), or one saved first (null: "Save card and pay £45", "We’ll save your card, then take £45
 * from it now."). The amount is written once, by `pounds`, for the button and the lines alike.
 */
export function cardPayWords(amount: string, savedCard: PayCard | null): CardPayWords {
  const shown = pounds(amount)
  const walletLine = (wallet: string): string => WORDS.walletLine(shown, wallet)
  if (savedCard) return { button: WORDS.pay(shown), confirm: WORDS.confirmSavedCard(shown, cardWords(savedCard) ?? WORDS.savedCard), walletLine, busy: WORDS.paying }
  return { button: WORDS.saveAndPay(shown), confirm: WORDS.confirmNewCard(shown), walletLine, busy: WORDS.savingAndPaying }
}

/**
 * What a press sends back as confirmed (R7, Q18): the amount as the quote gave it and the card's brand and last four,
 * and nothing else (the contract is strict: a saved card's expiry with it would be refused).
 */
export const payFiguresOf = (amount: string, card: { brand: string | null; last4: string }): CustomerPaymentRetryFigures => ({ amount, card: { brand: card.brand, last4: card.last4 } })

/** The card a save answered, as the payment after it confirms it (the same saved card the Worker's quote then names). */
export const savedCardOf = (saved: CustomerCardSaveOutput): PayCard => ({ brand: saved.card.brand, last4: saved.card.last4 })

/** The reason of a press refused because the amount or the card is no longer what was confirmed (its `details.quote`: as they now are). */
export const PAY_FIGURES_CHANGED = 'figures_changed'

/**
 * The quote a refused press gives with it (`figures_changed`), when it reads as one: what the popup offers next, at
 * once. Null with none (any other refusal; one the Worker couldn't read again): the popup asks for the quote.
 */
export function quoteOfRefusal(result: AccountWrite<unknown>): CustomerPaymentRetryQuote | null {
  if (result.kind !== 'refused' || result.reason !== PAY_FIGURES_CHANGED || result.quote === undefined) return null
  const read = customerPaymentRetryQuoteSchema.safeParse(result.quote)
  return read.success ? read.data : null
}

/**
 * What the popup says when a press didn't take the payment. A refusal: the Worker's words; after them when this press
 * saved the card first (`saved`), so the customer knows the card is saved whatever became of the payment. No answer: it
 * may have gone through, so the popup's own words, which never say that nothing was taken.
 */
export function payNotice(result: AccountWrite<unknown>, saved: boolean): string {
  if (result.kind === 'refused') return saved ? WORDS.savedNotPaid(result.message) : result.message
  return saved ? WORDS.savedPayNoAnswer : WORDS.payNoAnswer
}

/**
 * The toast once the press is answered. Paid: "Payment made. Your membership is active again." (the brief's draft); a
 * renewal one of Stripe's own tries had paid by then, so said. With `confirming` (no clear end yet, or taken and the
 * membership not up to date yet), the Worker's words alone: the membership isn't active again yet.
 */
export function cardPaidToast(paid: CustomerPaymentRetryOutput): string {
  if (paid.confirming) return paid.confirming.message
  return paid.alreadyPaid ? WORDS.alreadyPaid : WORDS.paid
}

/**
 * WQ251 (as WQ249's, the booking popups'): that toast's style. The tick only once the membership is active again; with
 * `confirming` (still being confirmed, or taken with the membership still to follow) it is neither good news nor a
 * payment that didn't go through: gold with the ⓘ (Toast's `info`).
 */
export const cardPaidTone = (paid: CustomerPaymentRetryOutput): 'success' | 'info' => (paid.confirming ? 'info' : 'success')
