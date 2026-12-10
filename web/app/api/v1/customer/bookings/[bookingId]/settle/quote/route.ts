import { bookingSettleQuoteRouteInputSchema, bookingSettleQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { websiteFlowsGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerSettle } from '@/server/rules/customer/booking-changes'

/**
 * Brief W92lmn (W92n; R9, WQ241): what the signed-in customer would pay to keep a booking of theirs that is Payment
 * needed, and how they can pay it. Or the refusal its press would get, in their words (past its pay-by or its start,
 * confirmed again since, cancelled, checked in, a payment still being confirmed). A read, as the add-ons' quote, behind the
 * same switch.
 */
export const POST = defineRoute({ auth: 'customer', input: bookingSettleQuoteRouteInputSchema, output: bookingSettleQuoteSchema, gate: websiteFlowsGate }, async ({ db, input, customer, request }) => {
  const { bookingId, ...ask } = input
  return quoteCustomerSettle(db, bookingId, ask, customer, codeLimiterFor(request))
})
