import { finishBookingPaymentInputSchema, finishBookingPaymentOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { finishAnswer, finishWebsiteFlow } from '@/server/rules/bookings/website-flow'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'

/**
 * Brief W92k (the W92 account plan's 5.2 and R6): the page asks how the signed-in customer's payment for a booking change
 * ended, once the browser has confirmed it, or given up on it (a refused card, 3D Secure left, the popup closed). Read
 * from Stripe, never the page's word: paid (the change's C2), still being confirmed, or not paid (cancelled, and the
 * change undone: nothing is held between attempts, as an order's settle). No press key: safe twice, and against Stripe's
 * notice and reconcile, by what it does (it reads Stripe and locks the change's record). A payment that isn't theirs, or
 * wasn't made on the website, is not found; a customer id in the body is refused (the input is strict).
 *
 * It never asks ORDER_SWITCH: the switch stops new payments being started, never one already in hand being finished.
 */
export const POST = defineRoute({ auth: 'customer', input: finishBookingPaymentInputSchema, output: finishBookingPaymentOutputSchema }, async ({ db, input, customer, requestId, startedAt }) => {
  const outcome = await finishWebsiteFlow(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input.pendingId, {
    actor: { type: 'customer', id: customer.customerId },
    requestId,
    caller: 'page',
    timing: stripeTiming(startedAt),
    ownedBy: customer.customerId,
  })
  return finishAnswer(input.pendingId, outcome)
})
