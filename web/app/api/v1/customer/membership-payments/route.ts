import { customerAccountListInputSchema, membershipPaymentsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listMembershipPayments } from '@/server/rules/customer/membership-payments'
import { createStripeClient, READ_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W94a (WQ255): every payment for the signed-in customer's memberships, newest first, for the Membership page's
 * payment history, each with where its receipt is. The customer is the token's. A read: Stripe is read for each
 * membership's paid invoices and the payments it took (server/rules/customer/membership-payments.ts); nothing is sent to
 * Stripe and nothing is written.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: membershipPaymentsOutputSchema }, async ({ db, customer, startedAt }) =>
  listMembershipPayments(db, customer.customerId, { startedAt, stripe: () => createStripeClient(undefined, READ_STRIPE_LIMITS) })
)
