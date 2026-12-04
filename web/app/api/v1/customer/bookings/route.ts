import { customerAccountListInputSchema, customerBookingsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listCustomerBookings } from '@/server/rules/customer/account-bookings'

/**
 * Brief W92a (the W92 account plan, 5.2; L-A1, L-A17, WQ103): the signed-in customer's own session bookings, for the
 * account's Bookings page: upcoming soonest first, past and cancelled newest first. The customer is the token's. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerBookingsOutputSchema }, async ({ db, customer }) =>
  listCustomerBookings(db, customer.customerId)
)
