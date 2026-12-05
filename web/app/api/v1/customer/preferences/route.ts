import { customerAccountListInputSchema, customerPreferencesSaveInputSchema, customerPreferencesSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerPreferences, saveCustomerPreferences } from '@/server/rules/customer/account-details'
import { customerDetailsGate } from '@/server/rules/customer/account-switch'

/**
 * Brief W92e (the W92 account plan, 5.2): the signed-in customer's preferences for the account's Preferences page:
 * Email news and offers, Text messages, Birthday treat (null without a date of birth, G16), Booking reminders. As the
 * Dashboard shows them. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerPreferencesSchema }, async ({ db, customer }) =>
  readCustomerPreferences(db, customer.customerId)
)

/**
 * Brief W92e: Preferences' Save. The customer edit rule (customer/account-details.ts): one transaction under the
 * customer's row lock; each consent or switch that changed is audited on its own (`customer.marketing_consent` and the
 * like, `how: 'account'`); Birthday treat on is refused without a date of birth. Idempotent: a press key per press. Off
 * unless ORDER_SWITCH names `customer_details` (the gate, before the key is claimed). Answers the preferences as saved.
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerPreferencesSaveInputSchema, output: customerPreferencesSchema, idempotent: true, gate: customerDetailsGate },
  async ({ db, input, customer, requestId }) => saveCustomerPreferences(db, customer.customerId, input, requestId)
)
