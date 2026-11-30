import { customerSettleInputSchema, websiteSettleOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { settleAnswer, settleWebsiteOrder } from '@/server/rules/orders/website-settle'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'

/**
 * Brief W89c (W89a plan 3.1 step 7): the page asks how the signed-in customer's payment ended, once the browser has
 * confirmed it (or the customer comes back to it). Read from Stripe, never the page's word: paid (T2), still being
 * confirmed, or not paid (cancelled, and the order undone: nothing is held between attempts, L2). No press key: safe
 * twice by what it does (it reads Stripe and locks the order). An order that isn't theirs is not found.
 * W89f: paid, the order's emails T2 owed are sent now (the 5-minute schedule sends any left).
 */
export const POST = defineRoute({ auth: 'customer', input: customerSettleInputSchema, output: websiteSettleOutputSchema }, async ({ db, input, customer, requestId, startedAt }) => {
  const outcome = await settleWebsiteOrder(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input.orderId, {
    actor: { type: 'customer', id: customer.customerId },
    requestId,
    caller: 'page',
    timing: stripeTiming(startedAt),
    ownedBy: customer.customerId,
  })
  if (outcome.status === 'paid') await sendOwedEmailsNow(db, { orderId: input.orderId })
  return settleAnswer(input.orderId, outcome)
})
