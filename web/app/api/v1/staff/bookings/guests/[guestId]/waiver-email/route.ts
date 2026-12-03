import { guestWaiverEmailRouteInputSchema, waiverEmailRouteOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { sendWaiverEmailByHand } from '@/server/rules/waivers/staff-waiver-email'

/**
 * W90d5 (WQ187): Send waiver email on a booking's guest. Any active staff member. Queues the invite a website order
 * sends (the same email and waiver page) to the guest's own email, while their waiver is still to sign and before the
 * session ends, under the press's own key; answers sent, nothing to sign, no email or ended as data
 * (waivers/staff-waiver-email.ts). Idempotent: a second press sends a second email; the same press again does not. The
 * email is sent after commit (the 5-minute schedule sends it if this can't).
 */
export const POST = defineRoute({ auth: 'staff', input: guestWaiverEmailRouteInputSchema, output: waiverEmailRouteOutputSchema, idempotent: true }, async ({ db, input, staff, requestId, idempotencyKey }) => {
  const { answer, queued } = await sendWaiverEmailByHand(db, { kind: 'guest', rowId: input.guestId }, { actor: adminActor(staff), requestId, pressKey: idempotencyKey })
  if (queued) await sendOwedEmailsNow(db, { key: queued })
  return answer
})
