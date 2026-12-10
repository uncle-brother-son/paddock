import { bookingAddOnsQuoteRouteInputSchema, bookingAddOnsQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { websiteFlowsGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerAddOns } from '@/server/rules/customer/booking-changes'

/**
 * Brief W92lmn (the W92 account plan's W92l; L-A3, WQ240): what adding these add-ons to the signed-in customer's own
 * booking would cost: each line at their price (the member's, a sale's) or on their add-on credits, and how it can be
 * paid. Or the refusal its press would get, in their words (too close to the session, checked in, a payment still being
 * confirmed, an add-on no longer sold): the press asks every check again under the booking's lock. A read: nothing is
 * held. A gift card code that isn't one counts against the caller. Off unless ORDER_SWITCH names `website_flows` and
 * `booking_changes`.
 */
export const POST = defineRoute({ auth: 'customer', input: bookingAddOnsQuoteRouteInputSchema, output: bookingAddOnsQuoteSchema, gate: websiteFlowsGate }, async ({ db, input, customer, request }) => {
  const { bookingId, ...ask } = input
  return quoteCustomerAddOns(db, bookingId, ask, customer, codeLimiterFor(request))
})
