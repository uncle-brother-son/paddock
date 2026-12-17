import { planChangeOutputSchema, planChangeRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { memberPlanChangePathOff } from '@/server/rules/memberships/membership-switch'
import { changePlan } from '@/server/rules/memberships/plan-change'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W96 (WQ278 to WQ284, WQ366): a member's plan changed at the desk (server/rules/memberships/plan-change.ts). Dearer: the
 * difference for the rest of the period charged to the saved card, then the plan and its credits changed at once. Cheaper, or
 * monthly to yearly: scheduled for the renewal. A member from Wix with no payment taken here yet: at once and free. The figures
 * staff confirmed (`confirmed`) must still be the ones it would do now. A declined card changes nothing; a charge with no clear
 * answer is held for the automatic check and answers PAYMENT_UNCONFIRMED (never charged again). Needs Issue refunds (checked by
 * the rule). Off unless ORDER_SWITCH names `member_plan_changes`: nothing is read. Idempotent; an INTERNAL answer isn't kept, so the
 * same press again finds what was written. The member's email goes once Stripe has done its part.
 */
export const POST = defineRoute(
  { auth: 'staff', input: planChangeRouteInputSchema, output: planChangeOutputSchema, idempotent: true, internalNotStored: true },
  async ({ db, input, staff, requestId, startedAt }) => {
    const off = memberPlanChangePathOff(process.env.ORDER_SWITCH)
    if (off) throw off
    const { membershipId, ...change } = input
    const { output, emails } = await changePlan(db, membershipId, change, {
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
