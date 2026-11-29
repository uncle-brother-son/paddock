import { customerDetailsInputSchema, customerDetailsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerDetails } from '@/server/rules/customer/details'

/**
 * Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields (and later the account's
 * Personal info): names, email, phone, the date of birth the account holds, the saved address and card, the store
 * credit balance. The customer is the token's. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerDetailsInputSchema, output: customerDetailsOutputSchema }, async ({ db, customer }) =>
  readCustomerDetails(db, customer.customerId)
)
