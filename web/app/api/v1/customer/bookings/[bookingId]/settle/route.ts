import { bookingChangeOutputSchema, bookingSettleRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { changePressGate, settleCustomerBooking } from '@/server/rules/customer/booking-changes'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92lmn (the W92 plan's W92n; L-A4, L-A5, L-A7, R7, R9, WQ241): the signed-in customer pays for a booking of theirs
 * that is Payment needed, its membership no longer covering it, before its pay-by and its start. The desk's Settle on the
 * customer channel (bookings/settle.ts): the price their place was booked at, on their store credit, a gift card, and the
 * rest in their browser as the add-ons are paid (the route beside this one). While that is being paid the booking is held
 * as confirmed, so the lapse sweep leaves it alone; not paid, it is as it was. “Your booking is confirmed” is owed however
 * it was paid (WQ247).
 *
 * Idempotent, gated and counted as the add-ons, under a name of its own.
 */
export const POST = defineRoute(
  { auth: 'customer', input: bookingSettleRouteInputSchema, output: bookingChangeOutputSchema, idempotent: true, gate: changePressGate('booking_settle') },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const { bookingId, ...sent } = input
    const { answer, emails } = await settleCustomerBooking(db, bookingId, sent, {
      customer,
      requestId,
      startedAt,
      switchValue: process.env.ORDER_SWITCH,
      limiter: codeLimiterFor(request),
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
    })
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
