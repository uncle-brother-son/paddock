import { customerMembershipInputSchema, customerMembershipKeepOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerMembershipsGate } from '@/server/rules/customer/account-switch'
import { keepCustomerMembership } from '@/server/rules/customer/membership-cancel'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92g (the W92 plan's 5.2 "W92g"; R1, R8): Keep my membership: the signed-in customer undoes their own
 * membership's cancel while it is still to come. W40's undo on the customer channel (server/rules/memberships/cancel.ts):
 * M1 under the membership's lock (W40's checks; the last day cleared; the audit row; the Stripe step left; the
 * customer's email queued, waiting), then Stripe's `cancel_at` cleared: done (the email sent now), refused (M1 put back:
 * it still ends, in the website's words) or no clear answer (`confirming`; the automatic check finishes it). Idempotent.
 * Off unless ORDER_SWITCH names `customer_memberships` and `membership_changes` (the gate, before the key).
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerMembershipInputSchema, output: customerMembershipKeepOutputSchema, idempotent: true, gate: customerMembershipsGate },
  async ({ db, input, customer, requestId, startedAt, idempotencyKey }) => {
    const { answer, emails } = await keepCustomerMembership(db, input.membershipId, {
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
