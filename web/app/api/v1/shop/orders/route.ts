import { guestOrderInputSchema, websiteOrderOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { linkSigningSecret, signOrderToken } from '@/server/http/link-token'
import { checkoutAllowed, codeLimiterFor } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { readHealthAndSafetyVersion } from '@/server/rules/orders/waiver-version'
import { placeWebsiteOrder, websiteRefusal } from '@/server/rules/orders/website-order'
import { websiteOrdersOff } from '@/server/rules/orders/website-switch'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W89c (the W89a plan's W89c row, 3.1; L4, L5; WQ140): a guest's website order. The one public route that writes
 * with a press key (server/api-allowlist.test.ts names it): a guest's Pay must be safe to send twice like anyone's. A
 * guest is always a new email (WQ140): one on file is refused (`email_needs_code`) before anything is written, and the
 * page asks for the emailed code instead. In order, before anything is read: the switch (`website_orders`), the press
 * limit, Turnstile (the `Turnstile-Token` header, outside the request's hash; its widget's action `pay`). Its answer
 * carries the order's link token (L11), which its settle and its page take; with no signing secret nothing is placed (it
 * could never be settled). W89c2 (W89c review S3): those checks are the route's `gate`, run before its press key is
 * claimed, so a press they refuse writes nothing (no stored answer) and its key stays unused.
 * W89f: an order with nothing to pay is paid in T1: its emails are sent now (the 5-minute schedule sends any left).
 */
export const POST = defineRoute(
  {
    auth: 'public',
    input: guestOrderInputSchema,
    output: websiteOrderOutputSchema,
    idempotent: true,
    gate: async (request) => {
      const off = websiteOrdersOff(process.env.ORDER_SWITCH)
      if (off) throw off
      if (!linkSigningSecret()) throw websiteRefusal('switched_off', { logDetail: 'LINK_SIGNING_SECRET is not set' })
      if (!(await checkoutAllowed(request, 'orders'))) throw websiteRefusal('too_many_tries')
      if (!(await turnstilePasses(request, 'pay'))) throw websiteRefusal('security_check')
    },
  },
  async ({ db, input, request, requestId, startedAt }) => {
    const answer = await placeWebsiteOrder(db, input, { kind: 'guest' }, {
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
      codeLimiter: codeLimiterFor(request),
      waiverVersion: () => readHealthAndSafetyVersion(),
      orderToken: (orderId) => signOrderToken(orderId),
    })
    if (answer.status === 'paid') await sendOwedEmailsNow(db, { orderId: answer.orderId })
    return answer
  }
)
