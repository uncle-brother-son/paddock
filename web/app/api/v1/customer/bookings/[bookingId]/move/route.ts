import { bookingChangeOutputSchema, bookingMoveRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { changePressGate, moveCustomerBooking } from '@/server/rules/customer/booking-changes'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92lmn (the W92 plan's W92m; L-A3 to L-A5, L-A7, L-A19, R7, WQ240): the signed-in customer moves their own booking
 * to another public session, everyone on it, until 24 hours before the one it is on now. The desk's rule on the customer
 * channel (bookings/move.ts): a credit or a pass stays only while it covers the new session (Wayne's Q34), one booking a
 * day, a cheaper session's difference to store credit. Dearer, it is paid as the add-ons are (the route beside this one):
 * the new places are taken and the old ones held before anyone pays, and it is moved once the payment has landed. The
 * customer and each guest with an email are told the new time once it has.
 *
 * Idempotent, gated and counted as the add-ons, under a name of its own.
 */
export const POST = defineRoute(
  { auth: 'customer', input: bookingMoveRouteInputSchema, output: bookingChangeOutputSchema, idempotent: true, gate: changePressGate('booking_move') },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const { bookingId, ...sent } = input
    const { answer, emails } = await moveCustomerBooking(db, bookingId, sent, {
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
