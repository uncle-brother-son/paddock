import { customerAccountListInputSchema, customerDashboardOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerDashboard } from '@/server/rules/customer/account-dashboard'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92d (the W92 account plan, 5.2 and section 2; L-A1, L-A14; backend log 28): the signed-in customer's own
 * Dashboard, in one read. The customer is the token's. A read: for a membership whose renewal payment failed, Stripe is
 * read (the subscription, then its newest invoice) for the next try, as the Membership page does; nothing is sent to
 * Stripe and nothing is written.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerDashboardOutputSchema }, async ({ db, customer, startedAt }) =>
  readCustomerDashboard(db, customer.customerId, { startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)
