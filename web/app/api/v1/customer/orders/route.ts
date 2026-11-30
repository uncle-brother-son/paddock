import { customerOrderInputSchema, websiteOrderOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed, codeLimiterFor } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { readHealthAndSafetyVersion } from '@/server/rules/orders/waiver-version'
import { placeWebsiteOrder, websiteRefusal } from '@/server/rules/orders/website-order'
import { websiteOrdersOff } from '@/server/rules/orders/website-switch'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W89c (the W89a plan's W89c row, 3.1): the signed-in customer's website order. The customer is the token's,
 * never the body's (the input refuses any key it doesn't name). Idempotent: a press key per press, so a press sent
 * again gets the stored answer (one order, one PaymentIntent). In order, before anything is read: the switch
 * (`website_orders`, off until the lead adds it), the press limit, Turnstile (its token in the `Turnstile-Token` header,
 * outside the request's hash, checked only for a new key since a stored answer is replayed without running this).
 * Then T1, and the PaymentIntent the page confirms (server/rules/orders/website-order.ts).
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerOrderInputSchema, output: websiteOrderOutputSchema, idempotent: true },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const off = websiteOrdersOff(process.env.ORDER_SWITCH)
    if (off) throw off
    if (!(await checkoutAllowed(request, 'orders'))) throw websiteRefusal('too_many_tries')
    if (!(await turnstilePasses(request))) throw websiteRefusal('security_check')
    return placeWebsiteOrder(db, input, { kind: 'customer', customerId: customer.customerId }, {
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
      codeLimiter: codeLimiterFor(request),
      waiverVersion: () => readHealthAndSafetyVersion(),
      // Signed in, their own account shows the order: no link token.
      orderToken: async () => null,
    })
  }
)
