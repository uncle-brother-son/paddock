import { membershipReceiptInputSchema, membershipReceiptOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readMembershipReceipt } from '@/server/rules/customer/membership-payments'
import { createStripeClient, READ_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W94a (WQ255): one payment Stripe took for one of the signed-in customer's memberships, by its receipt's number,
 * as the account's receipt page shows it. The customer is the token's: a number that isn't one of their own payments is
 * not found, in the same words as one that doesn't exist. A read; nothing is sent to Stripe and nothing is written.
 */
export const GET = defineRoute({ auth: 'customer', input: membershipReceiptInputSchema, output: membershipReceiptOutputSchema }, async ({ db, input, customer, startedAt }) =>
  readMembershipReceipt(db, customer.customerId, input.number, { startedAt, stripe: () => createStripeClient(undefined, READ_STRIPE_LIMITS) })
)
