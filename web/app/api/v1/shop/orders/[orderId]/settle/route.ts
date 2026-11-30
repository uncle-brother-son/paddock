import { guestSettleInputSchema, websiteSettleOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { ApiError } from '@/server/http/errors'
import { orderTokenFits } from '@/server/http/link-token'
import { readWebsiteOrder, settleAnswer, settleWebsiteOrder } from '@/server/rules/orders/website-settle'
import { SETTLE_WORDS } from '@/server/rules/orders/website-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'

/**
 * Brief W89c (W89a plan 3.1 step 7, L11): a guest's page asks how their payment ended, with the order's link token (in
 * the body, never the address: the request log never sees it). A token that isn't this order's, or has ended, is not
 * found, the same words as an order that doesn't exist. A public write with no press key (server/api-allowlist.test.ts
 * names it): safe twice by what it does, and it only finishes, or undoes, the one order the token opens.
 * W89f: paid, the order's emails T2 owed are sent now (the 5-minute schedule sends any left).
 */
export const POST = defineRoute({ auth: 'public', input: guestSettleInputSchema, output: websiteSettleOutputSchema }, async ({ db, input, requestId, startedAt }) => {
  if (!(await orderTokenFits(input.orderId, input.token))) throw new ApiError('NOT_FOUND', SETTLE_WORDS.not_found)
  // Who settles it: the order's own customer (a guest's record), for the audit rows.
  const order = await readWebsiteOrder(db, input.orderId)
  const outcome = await settleWebsiteOrder(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input.orderId, {
    actor: { type: 'customer', id: order?.customer_id ?? null },
    requestId,
    caller: 'page',
    timing: stripeTiming(startedAt),
  })
  if (outcome.status === 'paid') await sendOwedEmailsNow(db, { orderId: input.orderId })
  return settleAnswer(input.orderId, outcome)
})
