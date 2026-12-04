import { customerAccountListInputSchema, customerPassesOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listCustomerPasses } from '@/server/rules/customer/account-money'

/**
 * Brief W92b (the W92 account plan, 5.2; WQ103): the signed-in customer's own session passes, for the account's Passes
 * page: the ones still to use first, then the used up and expired. The customer is the token's. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerPassesOutputSchema }, async ({ db, customer }) =>
  listCustomerPasses(db, customer.customerId)
)
