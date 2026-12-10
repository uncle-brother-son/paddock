import { bookingAddOnsRouteInputSchema, bookingChangeOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { addCustomerAddOns, changePressGate } from '@/server/rules/customer/booking-changes'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92lmn (the W92 account plan's W92l; L-A3 to L-A5, L-A7, R7): the signed-in customer adds add-ons to their own
 * booking, until 2 hours before its session. The desk's rule on the customer channel (server/rules/bookings/
 * add-guest.ts): the customer is the token's, the prices the catalogue's, the figures the ones they were shown. Paid with
 * store credit, then a gift card, then a card: with nothing left for one the add-ons are on the booking when this
 * answers (`payment` null), and their emails, written with them, are sent now; otherwise they are held and `payment` is
 * what the browser confirms, finished by POST booking-payments/:pendingId/finish.
 *
 * Idempotent: the same press key gets the same answer, so add-ons are never added, or a payment never started, twice.
 * The gate runs before the key: the switch (`website_flows`, `booking_changes`), then the press counted under its own
 * name, 10 a minute an address. The client is the order's: no call is sent a second time behind the rule's back.
 */
export const POST = defineRoute(
  { auth: 'customer', input: bookingAddOnsRouteInputSchema, output: bookingChangeOutputSchema, idempotent: true, gate: changePressGate('booking_add_ons') },
  async ({ db, input, customer, request, requestId, startedAt }) => {
    const { bookingId, ...sent } = input
    const { answer, emails } = await addCustomerAddOns(db, bookingId, sent, {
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
