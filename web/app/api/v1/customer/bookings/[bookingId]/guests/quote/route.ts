import { bookingGuestQuoteRouteInputSchema, bookingGuestQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { websiteFlowsGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerGuest } from '@/server/rules/customer/booking-changes'

/**
 * Brief W92lmn (WQ195; L-A3, WQ240): what one more person on the signed-in customer's own booking would cost: a place in
 * a public session at the guests' price, or what a private hire of that many costs more (£0 while its price already
 * covers them), and how it can be paid. Or the refusal its press would get, in their words (the session full, the booking
 * at its limit, too close to the session, checked in, a payment still being confirmed). A read, as the add-ons' quote,
 * behind the same switch.
 */
export const POST = defineRoute({ auth: 'customer', input: bookingGuestQuoteRouteInputSchema, output: bookingGuestQuoteSchema, gate: websiteFlowsGate }, async ({ db, input, customer, request }) => {
  const { bookingId, ...ask } = input
  return quoteCustomerGuest(db, bookingId, ask, customer, codeLimiterFor(request))
})
