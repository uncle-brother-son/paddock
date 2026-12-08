import type { CardFieldChange, CardFieldName } from './payment-seam'
import { PAYMENT_WORDS as PAY } from './words'

// W92h: what a typed card needs before it is given to Stripe, said once: the checkout's Pay and the account's Save card
// (Update card, Add card) ask the same of the same fields (components/modules/checkout/PaymentMethods.tsx). It was the
// checkout's own until W92h (components/checkout/Checkout.tsx, W90b), unchanged.

/** A card field before anything is typed in it (and whenever its box is drawn afresh). */
const EMPTY_FIELD: CardFieldChange = { empty: true, complete: false, error: null }

/** The card's three fields of Stripe's, as they stand before anything is typed. */
export const EMPTY_CARD: Record<CardFieldName, CardFieldChange> = { cardNumber: EMPTY_FIELD, cardExpiry: EMPTY_FIELD, cardCvc: EMPTY_FIELD }

/** One thing wrong with the card's fields, by the field's path ("card.cardNumber", "card.name") with the words for it. */
export type CardFieldProblem = { path: string; message: string }

/**
 * What stops a typed card being given to Stripe, in the fields' order: Stripe not there at all (`ready` false: its
 * script couldn't be loaded, or its key isn't set); else each of Stripe's fields that isn't whole (Stripe's own words
 * while what is typed is wrong, the page's for one left empty), then the name and the postcode when left empty.
 * `unavailable`: the words for Stripe not being there, where no payment is being made (the account's card popup);
 * left out, the checkout's.
 */
export function cardFieldProblems(card: { ready: boolean | null; state: Record<CardFieldName, CardFieldChange>; name: string; postcode: string; unavailable?: string }): CardFieldProblem[] {
  if (card.ready === false) return [{ path: 'card.cardNumber', message: card.unavailable ?? PAY.cardUnavailable }]
  return [
    ...(['cardNumber', 'cardExpiry', 'cardCvc'] as const).flatMap((field) => (card.state[field].complete ? [] : [{ path: `card.${field}`, message: card.state[field].error ?? PAY[field] }])),
    ...(card.name.trim() === '' ? [{ path: 'card.name', message: PAY.cardName }] : []),
    ...(card.postcode.trim() === '' ? [{ path: 'card.postcode', message: PAY.cardPostcode }] : []),
  ]
}
