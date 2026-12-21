import { sessionLabelRouteInputSchema, sessionLabelRouteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { setSessionLabel } from '@/server/rules/sessions/admin'

/**
 * W147 (WQ544): one session's label set, changed or cleared, for that session only (the weekly slot is untouched). Any active
 * staff member, as a start time. A name only, so a booking on the session stops nothing. One transaction under the session's
 * lock, with a `session.labelled` audit row. Idempotent: each press has its own key.
 */
export const POST = defineRoute({ auth: 'staff', input: sessionLabelRouteInputSchema, output: sessionLabelRouteOutputSchema, idempotent: true }, async ({ db, input, staff, requestId, idempotencyKey }) =>
  setSessionLabel(db, input.sessionId, input.label, { actor: adminActor(staff), requestId, pressKey: idempotencyKey })
)
