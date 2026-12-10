import { finishBookingPaymentInputSchema, finishBookingPaymentOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { finishAnswer, finishWebsiteFlow, orderOfPayment } from '@/server/rules/bookings/website-flow'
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
 *
 * W92lmn (the W92k review's item 3): paid, the emails the change owes were written with it (email/change-emails.ts),
 * whoever finished it, so they are sent now, by the order the payment wrote; the 5-minute schedule sends any left.
 */
export const POST = defineRoute({ auth: 'customer', input: finishBookingPaymentInputSchema, output: finishBookingPaymentOutputSchema }, async ({ db, input, customer, requestId, startedAt }) => {
  const outcome = await finishWebsiteFlow(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input.pendingId, {
    actor: { type: 'customer', id: customer.customerId },
    requestId,
    caller: 'page',
    timing: stripeTiming(startedAt),
    ownedBy: customer.customerId,
  })
  if (outcome.status === 'paid' && outcome.paymentIntentId) {
    const orderId = await orderOfPayment(db, outcome.paymentIntentId)
    if (orderId) await sendOwedEmailsNow(db, { orderId })
  }
  return finishAnswer(input.pendingId, outcome)
})
