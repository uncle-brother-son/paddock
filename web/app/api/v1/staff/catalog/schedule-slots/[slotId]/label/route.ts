import { slotLabelRouteInputSchema, slotLabelRouteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { setSlotLabel } from '@/server/rules/sessions/admin'

/**
 * W147 (WQ544): a weekly slot's label set, changed or cleared, and with it every session of the slot still to come, booked or
 * not. Manage pricing, as every change to the timetable. One transaction: the counts the press sent (`seen`, as the quote showed
 * them) must still be right, or nothing is written and the refusal carries the new ones (`changed_since`); the slot; its sessions;
 * and a `timetable.labelled` audit row. Idempotent: each press has its own key.
 */
export const POST = defineRoute({ auth: 'staff', input: slotLabelRouteInputSchema, output: slotLabelRouteOutputSchema, idempotent: true }, async ({ db, input, staff, requestId, idempotencyKey }) =>
  setSlotLabel(db, input.slotId, input.label, input.seen, { actor: adminActor(staff), requestId, pressKey: idempotencyKey })
)
