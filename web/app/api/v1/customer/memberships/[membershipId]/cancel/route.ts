import { customerMembershipCancelOutputSchema, customerMembershipCancelRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerMembershipsGate } from '@/server/rules/customer/account-switch'
import { cancelCustomerMembership } from '@/server/rules/customer/membership-cancel'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92g (the W92 plan's 5.2 "W92g"; R1, R7, R8): the signed-in customer cancels their own membership. W40's cancel
 * on the customer channel (server/rules/memberships/cancel.ts): M1 in one transaction under the membership's lock (W40's
 * checks; the figures the customer confirmed, `confirmed`, still what the cancel does, else refused with the quote as it
 * now stands; the last day; the audit row; the Stripe step left; the customer's email queued, waiting), then Stripe's
 * `cancel_at` on the membership's own subscription: done (the email made due and sent now), refused (M1 put back, the
 * website's words) or no clear answer (the automatic check finishes it; `confirming`; the email goes once its wait is
 * over, if the cancel still stands). Idempotent: the same press key gets the first press's answer and never a second
 * email. Off unless ORDER_SWITCH names `customer_memberships` and `membership_changes` (the gate, before the key).
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerMembershipCancelRouteInputSchema, output: customerMembershipCancelOutputSchema, idempotent: true, gate: customerMembershipsGate },
  async ({ db, input, customer, requestId, startedAt, idempotencyKey }) => {
    const { membershipId, ...body } = input
    const { answer, emails } = await cancelCustomerMembership(db, membershipId, body, {
      customer,
      requestId,
      startedAt,
      pressKey: idempotencyKey ?? requestId,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
    })
    if (emails.length > 0) {
      // Not made due (a database fault): the 5-minute schedule sends it once its wait is over.
      await membershipEmailsDueNow(db, emails).catch(() => undefined)
      await sendOwedEmailsNow(db, { keys: emails })
    }
    return answer
  }
)
