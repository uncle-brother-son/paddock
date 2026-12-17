import { planChangeUndoOutputSchema, planChangeUndoRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerPlanChangePressGate } from '@/server/rules/customer/account-switch'
import { undoCustomerPlanChange } from '@/server/rules/customer/plan-change'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W96: the signed-in member keeps the plan they have: their own change waiting for the renewal, undone before that day
 * (server/rules/memberships/plan-change.ts, `undoPlanChange`), in the website's words. The gate is the press's: the two switch
 * kinds, then the count. Idempotent.
 */
export const POST = defineRoute(
  { auth: 'customer', input: planChangeUndoRouteInputSchema, output: planChangeUndoOutputSchema, idempotent: true, internalNotStored: true, gate: customerPlanChangePressGate },
  async ({ db, input, customer, requestId, startedAt }) => {
    const { answer, emails } = await undoCustomerPlanChange(db, input.membershipId, input.changeId, { customer, requestId, startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
    if (emails.length > 0 && answer.confirming === null) {
      // Not made due (a database fault): the 5-minute schedule sends it once its wait is over.
      await membershipEmailsDueNow(db, emails).catch(() => undefined)
      await sendOwedEmailsNow(db, { keys: emails })
    }
    return answer
  }
)
