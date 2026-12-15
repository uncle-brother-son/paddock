import { customerCardSetupInputSchema, customerCardSetupOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { customerCardsGate } from '@/server/rules/customer/account-switch'
import { setUpCustomerCard } from '@/server/rules/customer/card'
import { cardRefusal, CUSTOMER_CARD_WORDS } from '@/server/rules/customer/card-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92h (the W92 plan's 5.2 "W92h"; L-A2, R1): the card-save the account's Update card and Add card popups confirm
 * a card against, with no charge: a SetupIntent for the signed-in customer's own Stripe customer (made if they have
 * none, as the checkout makes it), cards only (Apple Pay and Google Pay are cards), for off-session use, under a Stripe
 * key from the customer and this press (server/rules/customer/card.ts). Answers its client secret and nothing else;
 * moves no money and saves no card (POST card does, once Stripe has confirmed it). The customer is the token's: the
 * body is empty, and one that names anything is refused. Idempotent: the stored answer keeps the secret for 15 minutes
 * (pruneClientSecrets). Off unless ORDER_SWITCH names `customer_cards` and `card_moves` (the gate, before the key). Its
 * Stripe calls end by the 30 s deadline from the request's start, on a client with ORDER_STRIPE_LIMITS.
 *
 * W92i2 (the batch 3 review's S2): each card-save asked for is a card that can be confirmed with the bank, so the press
 * is counted in the checkout's limiter under its own name (`card_setup`: 10 a minute an address, server/http/rate-limit.ts),
 * in the gate after the switch: past it, RATE_LIMITED (`too_many_tries`) with nothing asked of Stripe and the key unused.
 *
 * W92z2 (the W92z audit's N-routes 1): each card-save made is put on record for the customer (one audit row) before its
 * secret is answered, and POST card reads from Stripe only a card-save on that record. One that couldn't be recorded
 * answers no secret (`try_again`).
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerCardSetupInputSchema,
    output: customerCardSetupOutputSchema,
    idempotent: true,
    gate: async (request) => {
      await customerCardsGate()
      if (!(await checkoutAllowed(request, 'card_setup'))) throw cardRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_CARD_WORDS.tooManyTries)
    },
  },
  async ({ db, customer, requestId, startedAt, idempotencyKey }) =>
    setUpCustomerCard(db, { customer, requestId, startedAt, pressKey: idempotencyKey ?? requestId, stripe: createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)
