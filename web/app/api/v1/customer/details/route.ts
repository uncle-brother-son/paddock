import { customerDetailsInputSchema, customerDetailsOutputSchema, customerDetailsSaveInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { saveCustomerDetails } from '@/server/rules/customer/account-details'
import { customerDetailsGate } from '@/server/rules/customer/account-switch'
import { readCustomerDetails } from '@/server/rules/customer/details'

/**
 * Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields (and later the account's
 * Personal info): names, email, phone, the date of birth the account holds, the saved address and card, the store
 * credit balance. The customer is the token's. A read. W92e: Personal info reads it too (the saved card with its expiry).
 * W92j2 (WQ246): and whether their email change is stuck, from the address their sign-in has (the token's own).
 */
export const GET = defineRoute({ auth: 'customer', input: customerDetailsInputSchema, output: customerDetailsOutputSchema }, async ({ db, customer }) =>
  readCustomerDetails(db, customer.customerId, customer.loginEmail)
)

/**
 * Brief W92e (the W92 account plan, 5.2): Personal info's Save details: the first and last name and the mobile, never
 * the email or the date of birth (the input refuses any key it doesn't name). The customer edit rule
 * (customer/account-details.ts): one transaction under the customer's row lock, one audit row naming what changed.
 * Idempotent: a press key per press. Off unless ORDER_SWITCH names `customer_details` (the gate, before the key is
 * claimed). Answers the details as saved.
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerDetailsSaveInputSchema, output: customerDetailsOutputSchema, idempotent: true, gate: customerDetailsGate },
  async ({ db, input, customer, requestId }) => saveCustomerDetails(db, customer.customerId, input, requestId, customer.loginEmail)
)
