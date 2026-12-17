import { planChangeQuoteRouteInputSchema, planChangeQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { memberPlanChangePathOff } from '@/server/rules/memberships/membership-switch'
import { planChangeQuote } from '@/server/rules/memberships/plan-change'

/**
 * W96 (WQ278 to WQ284, WQ366): the plans a member could change to, and with `planId` and `billing` what that change would do now:
 * what is charged, from when, the credits left (server/rules/memberships/plan-change-options.ts). `blocked` says why it can't be
 * made. Read only: Stripe isn't asked. Any active staff member. Off unless ORDER_SWITCH names `member_plan_changes`.
 */
export const GET = defineRoute({ auth: 'staff', input: planChangeQuoteRouteInputSchema, output: planChangeQuoteSchema }, async ({ db, input, staff }) => {
  const off = memberPlanChangePathOff(process.env.ORDER_SWITCH)
  if (off) throw off
  const { membershipId, planId, billing } = input
  return planChangeQuote(db, membershipId, planId && billing ? { planId, billing } : null, { actor: { channel: 'staff', id: staff.id, canIssueRefunds: staff.canIssueRefunds } })
})
