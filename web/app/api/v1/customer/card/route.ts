import { customerCardSaveInputSchema, customerCardSaveOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { customerCardsGate } from '@/server/rules/customer/account-switch'
import { saveOwnCard } from '@/server/rules/customer/card'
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
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerCardSaveInputSchema, output: customerCardSaveOutputSchema, idempotent: true, gate: customerCardsGate },
  async ({ db, input, customer, requestId, startedAt, idempotencyKey }) =>
    saveOwnCard(db, input, { customer, requestId, startedAt, pressKey: idempotencyKey ?? requestId, stripe: createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)
