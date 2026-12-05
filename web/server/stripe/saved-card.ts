// Ported from app/api/terminal/resolve-saved-card/route.ts (new in W11): which reusable card a reader
// tap or a reader card-save leaves the customer with. The legacy route stays until W16 for the old code.
import 'server-only'
import type Stripe from 'stripe'
import type { StripeClient } from './client'

/** What a tap leaves to save: the id to charge later, whether Stripe will let it be charged off-session, and what to show. */
export interface ResolvedCard {
  paymentMethodId: string
  /** False when Stripe made no reusable companion card (the simulated reader never does). */
  reusable: boolean
  last4: string | null
  brand: string | null
  /**
   * W42 (F4, FB17): the Stripe customer the intent was made for, or null when it names none. A card is only saved to
   * the customer whose Stripe customer this is (customers/saved-card.ts).
   */
  stripeCustomerId: string | null
  /**
   * W42b (W42a review S2): when the tap was, in Stripe's seconds: the charge's `created` (a reader payment) or the
   * attempt's (a card-save). Null when Stripe's answer carries neither. An order's T2 sets it against the customer's
   * later card saves, so an older tap never takes the place of a newer card (orders/finalise-order.ts).
   */
  tappedAt: number | null
  /**
   * W92d (migration 043, L-A15): the card's expiry, month (1-12) and four-digit year, as Stripe gives it, saved with
   * the card on every save (customers.saved_card_exp_month, saved_card_exp_year). Both null when Stripe gave none, or
   * gave something that isn't a month and a year (`cardExpiryOf`): the save never fails for it.
   */
  expMonth: number | null
  expYear: number | null
}

/** W92d: a card's expiry as ResolvedCard holds it: both or neither (043's CHECK). */
export type CardExpiry = Pick<ResolvedCard, 'expMonth' | 'expYear'>

const NO_EXPIRY: CardExpiry = { expMonth: null, expYear: null }

/**
 * W92d (043, L-A15): a card's expiry from what Stripe answers (a PaymentMethod's `card`, a charge's
 * `payment_method_details.card` or `.card_present`), kept only as a whole month 1 to 12 and a year 2000 to 2199, both
 * or neither, so a save never sends what 043's CHECK would refuse (that would stop the whole save, an order's T2 with
 * it). The first of `cards` that has both wins; none, neither.
 */
export function cardExpiryOf(...cards: Array<{ exp_month?: unknown; exp_year?: unknown } | null | undefined>): CardExpiry {
  for (const card of cards) {
    const month = card?.exp_month
    const year = card?.exp_year
    if (typeof month === 'number' && Number.isInteger(month) && month >= 1 && month <= 12 && typeof year === 'number' && Number.isInteger(year) && year >= 2000 && year <= 2199) {
      return { expMonth: month, expYear: year }
    }
  }
  return NO_EXPIRY
}

/** The tap: a reader charge with "save card" ticked, or a reader card-save (SetupIntent) with no charge. */
export type CardSource = { paymentIntentId: string } | { setupIntentId: string }

/** A card that couldn't be resolved, with the words the old code showed for it. */
export class SavedCardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SavedCardError'
  }
}

interface CardPresentDetails {
  last4?: string | null
  brand?: string | null
  /** W92d: a reader charge's card_present carries the card's expiry; a card-save's attempt carries none. */
  exp_month?: number | null
  exp_year?: number | null
  generated_card?: string | Stripe.PaymentMethod | null
}

const cardPresentOf = (details: unknown): CardPresentDetails | undefined =>
  (details as { card_present?: CardPresentDetails } | null | undefined)?.card_present ?? undefined

/** A Stripe time in whole seconds, or null when the answer has none. */
const secondsOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const idOf = (value: string | { id: string } | null | undefined): string | undefined => (typeof value === 'string' ? value : value?.id)

/**
 * The legacy route's reading, step for step. A Terminal tap's own PaymentMethod is `card_present`, which
 * Stripe won't charge off-session; the reusable one is the companion Stripe generates
 * (`card_present.generated_card` on the PaymentIntent's charge, or on the SetupIntent's attempt). With
 * none, the raw id is answered with `reusable: false`, and the caller refuses to save it. The card's
 * last four and brand come from the tap, or from the generated card when the tap has none (a
 * SetupIntent's attempt carries none); they are for display, so failing to read them is not a failure.
 *
 * `send` gives each call its options (the deadline's time left). Throws SavedCardError with the old
 * words; a call that wasn't sent for lack of time throws as Stripe failing would.
 */
export async function resolveSavedCard(stripe: StripeClient, source: CardSource, send: () => Stripe.RequestOptions = () => ({})): Promise<ResolvedCard> {
  let rawPaymentMethodId: string | undefined
  let cardPresent: CardPresentDetails | undefined
  let stripeCustomerId: string | null = null
  let tappedAt: number | null = null
  try {
    if ('setupIntentId' in source) {
      const setupIntent = await stripe.setupIntents.retrieve(source.setupIntentId, { expand: ['latest_attempt'] }, send())
      rawPaymentMethodId = idOf(setupIntent.payment_method)
      stripeCustomerId = idOf(setupIntent.customer) ?? null
      const attempt = setupIntent.latest_attempt
      cardPresent = typeof attempt === 'object' && attempt !== null ? cardPresentOf(attempt.payment_method_details) : undefined
      tappedAt = typeof attempt === 'object' && attempt !== null ? secondsOf(attempt.created) : null
    } else {
      const paymentIntent = await stripe.paymentIntents.retrieve(source.paymentIntentId, { expand: ['latest_charge'] }, send())
      rawPaymentMethodId = idOf(paymentIntent.payment_method)
      stripeCustomerId = idOf(paymentIntent.customer) ?? null
      const charge = paymentIntent.latest_charge
      cardPresent = typeof charge === 'object' && charge !== null ? cardPresentOf(charge.payment_method_details) : undefined
      tappedAt = typeof charge === 'object' && charge !== null ? secondsOf(charge.created) : null
    }
  } catch (err) {
    throw new SavedCardError(`Failed to resolve saved card: ${err instanceof Error ? err.message : 'Unknown error'}`)
  }

  if (!rawPaymentMethodId) throw new SavedCardError('No payment method found on this intent')

  const generatedCardId = idOf(cardPresent?.generated_card)
  let last4 = cardPresent?.last4 ?? null
  let brand = cardPresent?.brand ?? null
  // W92d (043): the expiry from the same answers, and no read of its own: a reader charge's card_present has it, and a
  // card-save's comes with the generated card read for its last four and brand (the attempt carries none of the three).
  let expiry = cardExpiryOf(cardPresent)
  if ((!last4 || !brand) && generatedCardId) {
    try {
      const generated = await stripe.paymentMethods.retrieve(generatedCardId, undefined, send())
      last4 = last4 ?? generated.card?.last4 ?? null
      brand = brand ?? generated.card?.brand ?? null
      if (expiry.expMonth === null) expiry = cardExpiryOf(generated.card)
    } catch {
      // Display only: never fail the save because of them, as the legacy route didn't.
    }
  }

  return { paymentMethodId: generatedCardId ?? rawPaymentMethodId, reusable: Boolean(generatedCardId), last4, brand, stripeCustomerId, tappedAt, ...expiry }
}

/** The old words for a card Stripe won't let the club charge later (saveCustomerCardOnFile.ts). */
export function notReusableMessage(source: CardSource, paymentMethodId: string): string {
  const intent = 'setupIntentId' in source ? source.setupIntentId : source.paymentIntentId
  return (
    'This card cannot be saved for future off-session charges — Stripe reports the captured payment ' +
    `method is not reusable (intent: ${intent}, resolved payment method: ${paymentMethodId}).`
  )
}
