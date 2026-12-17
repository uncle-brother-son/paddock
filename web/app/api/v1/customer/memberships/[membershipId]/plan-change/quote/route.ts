import { planChangeQuoteRouteInputSchema, planChangeQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { customerPlanChangesGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerPlanChange } from '@/server/rules/customer/plan-change'

/**
 * W96: the plans the signed-in member could change to (those the website shows), and with `planId` and `billing` what that change
 * would do now; `blocked` says why it can't be made, in the website's words. Read only: Stripe isn't asked. Another customer's
 * membership is not found. Off unless ORDER_SWITCH names `customer_memberships` and `member_plan_changes` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: planChangeQuoteRouteInputSchema, output: planChangeQuoteSchema, gate: customerPlanChangesGate },
  async ({ db, input: { membershipId, planId, billing }, customer }) => quoteCustomerPlanChange(db, membershipId, planId && billing ? { planId, billing } : null, customer)
)
