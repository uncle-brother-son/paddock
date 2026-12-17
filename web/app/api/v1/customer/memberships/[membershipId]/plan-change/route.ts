import { planChangeOutputSchema, planChangeRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerPlanChangePressGate } from '@/server/rules/customer/account-switch'
import { changeCustomerPlan } from '@/server/rules/customer/plan-change'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W96 (WQ278 to WQ284, WQ366): the signed-in member changes their own plan: the desk's rule (server/rules/memberships/plan-change.ts)
 * in the website's words. Dearer: the difference charged to their saved card, then at once. Cheaper, or monthly to yearly: from the
 * renewal. The figures they confirmed (`confirmed`) must still stand, else nothing is done and the answer carries the new ones.
 * Off unless ORDER_SWITCH names `customer_memberships` and `member_plan_changes`, and each press is counted (`plan_change`, 10 a
 * minute an address), both in the gate, before the key. Idempotent; an INTERNAL answer isn't kept, so the same press again finds
 * what was written.
 */
export const POST = defineRoute(
  { auth: 'customer', input: planChangeRouteInputSchema, output: planChangeOutputSchema, idempotent: true, internalNotStored: true, gate: customerPlanChangePressGate },
  async ({ db, input, customer, requestId, startedAt }) => {
    const { membershipId, ...change } = input
    const { answer, emails } = await changeCustomerPlan(db, membershipId, change, { customer, requestId, startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
    if (emails.length > 0 && answer.confirming === null) {
      // Not made due (a database fault): the 5-minute schedule sends it once its wait is over.
      await membershipEmailsDueNow(db, emails).catch(() => undefined)
      await sendOwedEmailsNow(db, { keys: emails })
    }
    return answer
  }
)
