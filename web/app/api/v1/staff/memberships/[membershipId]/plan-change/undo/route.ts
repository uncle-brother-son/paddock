import { planChangeUndoOutputSchema, planChangeUndoRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { memberPlanChangePathOff } from '@/server/rules/memberships/membership-switch'
import { undoPlanChange } from '@/server/rules/memberships/plan-change'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W96: a change of plan waiting for the renewal, undone at the desk before that day: the member keeps the plan they have, and the
 * renewal takes its price (server/rules/memberships/plan-change.ts, `undoPlanChange`). Needs Issue refunds (checked by the rule).
 * Off unless ORDER_SWITCH names `member_plan_changes`. Idempotent.
 */
export const POST = defineRoute(
  { auth: 'staff', input: planChangeUndoRouteInputSchema, output: planChangeUndoOutputSchema, idempotent: true, internalNotStored: true },
  async ({ db, input, staff, requestId, startedAt }) => {
    const off = memberPlanChangePathOff(process.env.ORDER_SWITCH)
    if (off) throw off
    const { output, emails } = await undoPlanChange(db, input.membershipId, input.changeId, {
      actor: { channel: 'staff', id: staff.id, canIssueRefunds: staff.canIssueRefunds },
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
    })
    if (emails.length > 0 && output.confirming === null) {
      // Not made due (a database fault): the 5-minute schedule sends it once its wait is over.
      await membershipEmailsDueNow(db, emails).catch(() => undefined)
      await sendOwedEmailsNow(db, { keys: emails })
    }
    return output
  }
)
