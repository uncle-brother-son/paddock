import { customerAccountListInputSchema, customerStoreCreditOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerStoreCredit } from '@/server/rules/customer/account-money'

/**
 * Brief W92b (the W92 account plan, 5.2; L-A11, WQ103): the signed-in customer's own store credit, for the account's
 * Store credit page: the balance now and every movement, newest first, in the customer's words (never the staff's
 * note). The customer is the token's. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerStoreCreditOutputSchema }, async ({ db, customer }) =>
  readCustomerStoreCredit(db, customer.customerId)
)
