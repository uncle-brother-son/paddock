import { customerAccountListInputSchema, customerMembershipsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listCustomerMemberships } from '@/server/rules/customer/account-memberships'
import { customerPlanChangesPathOff } from '@/server/rules/customer/account-switch'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92c (the W92 account plan, 5.2; WQ103, WQ194): the signed-in customer's own memberships, ended ones too, for
 * the account's Membership page. The customer is the token's. A read: for a membership whose renewal payment failed,
 * Stripe is read (the subscription, then its newest invoice) for the next try; nothing is sent to Stripe and nothing
 * is written.
 */
export const GET = defineRoute({ auth: 'customer', input: customerAccountListInputSchema, output: customerMembershipsOutputSchema }, async ({ db, customer, startedAt }) =>
  listCustomerMemberships(db, customer.customerId, {
    startedAt,
    stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
    planChanges: customerPlanChangesPathOff(process.env.ORDER_SWITCH) === null,
  })
)
