import { customerAccountListInputSchema, customerEventBookingsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listCustomerEventBookings } from '@/server/rules/customer/account-bookings'

/**
 * Brief W92a (the W92 account plan, 5.2; L-A1, L-A17, WQ103): the signed-in customer's own event bookings, for the
 * account's Events page: upcoming soonest first, past and cancelled newest first. The customer is the token's. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerEventBookingsOutputSchema }, async ({ db, customer }) =>
  listCustomerEventBookings(db, customer.customerId)
)
