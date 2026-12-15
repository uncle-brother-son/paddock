import { customerCardSaveInputSchema, customerCardSaveOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { customerCardsGate } from '@/server/rules/customer/account-switch'
import { saveOwnCard } from '@/server/rules/customer/card'
import { cardRefusal, CUSTOMER_CARD_WORDS } from '@/server/rules/customer/card-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92h (the W92 plan's 5.2 "W92h"; L-A2, R1, R4; FB17): Update card and Add card: the card the signed-in customer
 * confirmed with Stripe on the page (POST card/setup's card-save, by its id) saved as their card. The customer is the
 * token's, never the body's. The card-save is read from Stripe and refused unless it is this customer's (another's reads
 * as not there), Stripe confirmed it, and its card can be charged later; then W42's rule with the customer as the actor
 * (server/rules/customers/saved-card.ts): the card and its expiry saved, one card step per live membership, each
 * subscription moved; the newest card wins, and no payment is taken (Q45). A membership Stripe wouldn't move yet leaves
 * the card saved and its step for the automatic check (`confirming`). Idempotent. Off unless ORDER_SWITCH names
 * `customer_cards` and `card_moves` (the gate, before the key). The Stripe client is made with ORDER_STRIPE_LIMITS
 * (10 seconds a call, no retries by the SDK), as every client that sends a step must be (memberships/left.ts).
 *
 * W92i (W92h "Noticed" 4): `internalNotStored`. The save's one INTERNAL answer is its COMMIT with no answer (the card
 * may be saved); kept against the press key, the same press again got that fault back for ever. Now it isn't kept: the
 * same press again runs the save again, which reads the same card-save from Stripe and saves the same card (W42's rule:
 * the newest card wins, and this is that card; no payment is ever taken by it), and answers the card as saved.
 *
 * W92i2 (the batch 3 review's S2): counted in the checkout's limiter under its own name (`card_save`: 10 a minute an
 * address, server/http/rate-limit.ts), in the gate after the switch: past it, RATE_LIMITED (`too_many_tries`) with
 * nothing read from Stripe, nothing saved and the key unused. Its own count, not the card-save's or the payment's, so a
 * card Stripe has just confirmed is never left unsaved because of the presses before it.
 *
 * W92z2 (the W92z audit's N-routes 1): only a card-save POST card/setup made for this customer (its record, an audit row)
 * is read from Stripe at all. Any other id (another customer's, the desk's, one made up) is not found, in the same
 * words, before Stripe is asked anything.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerCardSaveInputSchema,
    output: customerCardSaveOutputSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await customerCardsGate()
      if (!(await checkoutAllowed(request, 'card_save'))) throw cardRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_CARD_WORDS.tooManyTries)
    },
  },
  async ({ db, input, customer, requestId, startedAt, idempotencyKey }) =>
    saveOwnCard(db, input, { customer, requestId, startedAt, pressKey: idempotencyKey ?? requestId, stripe: createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)
