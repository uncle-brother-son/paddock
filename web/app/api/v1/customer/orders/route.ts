import { customerAccountListInputSchema, customerOrderInputSchema, customerOrdersOutputSchema, websiteOrderOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed, codeLimiterFor } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { listCustomerOrders } from '@/server/rules/customer/account-orders'
import { readHealthAndSafetyVersion } from '@/server/rules/orders/waiver-version'
import { placeWebsiteOrder, websiteRefusal } from '@/server/rules/orders/website-order'
import { websiteOrdersOff } from '@/server/rules/orders/website-switch'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W89c (the W89a plan's W89c row, 3.1): the signed-in customer's website order. The customer is the token's,
 * never the body's (the input refuses any key it doesn't name). Idempotent: a press key per press, so a press sent
 * again gets the stored answer (one order, one PaymentIntent). In order, before anything is read: the switch
 * (`website_orders`, off until the lead adds it), the press limit, Turnstile (its token in the `Turnstile-Token` header,
 * outside the request's hash; its widget's action `pay`; checked only for a new key since a stored answer is replayed
 * without running this). Then T1, and the PaymentIntent the page confirms (server/rules/orders/website-order.ts).
 * W89c2 (W89c review S3): those checks are the route's `gate`, run before its press key is claimed, so a press they
 * refuse writes nothing (no stored answer) and its key stays unused.
 * W89f: an order with nothing to pay is paid in T1: its emails are sent now (the 5-minute schedule sends any left).
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerOrderInputSchema,
    output: websiteOrderOutputSchema,
    idempotent: true,
    gate: async (request) => {
      const off = websiteOrdersOff(process.env.ORDER_SWITCH)
      if (off) throw off
      if (!(await checkoutAllowed(request, 'orders'))) throw websiteRefusal('too_many_tries')
      if (!(await turnstilePasses(request, 'pay'))) throw websiteRefusal('security_check')
    },
  },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const answer = await placeWebsiteOrder(db, input, { kind: 'customer', customerId: customer.customerId }, {
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
      codeLimiter: codeLimiterFor(request),
      waiverVersion: () => readHealthAndSafetyVersion(),
      // Signed in, their own account shows the order: no link token.
      orderToken: async () => null,
    })
    if (answer.status === 'paid') await sendOwedEmailsNow(db, { orderId: answer.orderId })
    return answer
  }
)

/**
 * Brief W92b (the W92 account plan, 5.2; G19, WQ103): the signed-in customer's own orders, for the account's Orders
 * page: every paid order (refunded since or not), online and at the Paddock, newest first. The customer is the token's.
 * A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerOrdersOutputSchema }, async ({ db, customer }) =>
  listCustomerOrders(db, customer.customerId)
)
