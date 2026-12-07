import { membershipCancelOutputSchema, membershipCancelRouteInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { membershipEmailOf } from '@/server/rules/customer/membership-cancel'
import { membershipEmailsDueNow } from '@/server/rules/email/membership-emails'
import { undoMembershipCancel } from '@/server/rules/memberships/cancel'
import { membershipChangePathOff } from '@/server/rules/memberships/membership-switch'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W40 (F-plan 4.3; bugs FB5, FB20): setMembershipCancellation, cancel: false. M1 in one transaction under the
 * membership's lock (found, active, a cancel scheduled and not yet passed; cancel_effective_date cleared; the audit
 * row; the Stripe step left), then Stripe's `cancel_at` cleared on the membership's own subscription: done, refused
 * (M1 put back, Stripe's reason) or left for the automatic check (server/rules/memberships/cancel.ts, left.ts).
 * Issue refunds, checked by the rule from the signed-in staff member, in the old words. Gated by the switch
 * (`membership_changes`): off, nothing is read. Idempotent: the same press key gets the first press's answer.
 *
 * W92fg-fixes (WQ211): the member is sent the website's own email, "Your membership is carrying on", queued in M1 by the
 * same hook as the website's Keep my membership (one per press), and sent once Stripe has done it; with no clear answer
 * it waits for the automatic check; an undo Stripe refused (put back) sends none.
 */
export const POST = defineRoute(
  { auth: 'staff', input: membershipCancelRouteInputSchema, output: membershipCancelOutputSchema, idempotent: true },
  async ({ db, input, staff, requestId, startedAt, idempotencyKey }) => {
    const off = membershipChangePathOff(process.env.ORDER_SWITCH)
    if (off) throw off
    const email = membershipEmailOf('membership_cancel_undone', idempotencyKey ?? requestId)
    const done = await undoMembershipCancel(db, input.membershipId, {
      actor: { channel: 'staff', id: staff.id, canIssueRefunds: staff.canIssueRefunds },
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
      written: email.written,
    })
    const emails = email.toSendNow(done)
    if (emails.length > 0) {
      // Not made due (a database fault): the 5-minute schedule sends it once its wait is over.
      await membershipEmailsDueNow(db, emails).catch(() => undefined)
      await sendOwedEmailsNow(db, { keys: emails })
    }
    return done
  }
)
