import { bookingChangeOutputSchema, bookingGuestRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { addCustomerGuest, changePressGate } from '@/server/rules/customer/booking-changes'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92lmn (WQ195; L-A3 to L-A5, L-A7, R7): the signed-in customer adds one guest to their own booking, until 2 hours
 * before its session: their name, their email and the 18 or over tick, asked as the checkout asks them. The desk's rule
 * on the customer channel, paid and answered as the add-ons are (the route beside this one): the place is taken before
 * anyone pays, so it can't be sold twice. The guest is emailed their waiver link once they are on the booking.
 *
 * Idempotent, gated and counted as the add-ons, under a name of its own.
 */
export const POST = defineRoute(
  { auth: 'customer', input: bookingGuestRouteInputSchema, output: bookingChangeOutputSchema, idempotent: true, gate: changePressGate('booking_guest') },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const { bookingId, ...sent } = input
    const { answer, emails } = await addCustomerGuest(db, bookingId, sent, {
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
