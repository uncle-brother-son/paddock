import { bookingMoveQuoteRouteInputSchema, bookingMoveQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { websiteFlowsGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerMove } from '@/server/rules/customer/booking-changes'

/**
 * Brief W92lmn (W92m; L-A3, L-A19, WQ240, Wayne's Q34 and Q54): what moving the signed-in customer's own booking to the
 * session chosen would do: what it costs and how it can be paid, or what goes to their store credit, and what becomes of
 * the session credit their place was booked with. Or the refusal its press would get, in their words (too close to the
 * session, the new one full or closed, a booking that day already, checked in, a payment still being confirmed). A read,
 * as the add-ons' quote, behind the same switch.
 */
export const POST = defineRoute({ auth: 'customer', input: bookingMoveQuoteRouteInputSchema, output: bookingMoveQuoteSchema, gate: websiteFlowsGate }, async ({ db, input, customer, request }) => {
  const { bookingId, ...ask } = input
  return quoteCustomerMove(db, bookingId, ask, customer, codeLimiterFor(request))
})
