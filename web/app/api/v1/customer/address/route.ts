import { customerAddressSaveInputSchema, customerDetailsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { saveCustomerAddress } from '@/server/rules/customer/account-details'
import { customerDetailsGate } from '@/server/rules/customer/account-switch'

/**
 * Brief W92e (the W92 account plan, 5.2): Personal info's Save address (a UK address, typed: WQ95) or Remove (`address:
 * null`). The customer edit rule (customer/account-details.ts): one transaction under the customer's row lock, one audit
 * row naming what changed. Idempotent: a press key per press. Off unless ORDER_SWITCH names `customer_details` (the
 * gate, before the key is claimed). Answers the details as saved.
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerAddressSaveInputSchema, output: customerDetailsOutputSchema, idempotent: true, gate: customerDetailsGate },
  async ({ db, input, customer, requestId }) => saveCustomerAddress(db, customer.customerId, input, requestId, customer.loginEmail)
)
