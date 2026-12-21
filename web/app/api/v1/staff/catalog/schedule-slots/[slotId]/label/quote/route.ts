import { slotLabelQuoteRouteInputSchema, slotLabelQuoteRouteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { slotLabelQuote } from '@/server/rules/sessions/admin'

/**
 * W147: what a weekly slot's label would change, shown before the press: how many of its sessions are still to come, how many
 * of them would change, and which had a label of their own. Manage pricing, as the press. No `label` in the query is none.
 * Changes nothing.
 */
export const GET = defineRoute({ auth: 'staff', input: slotLabelQuoteRouteInputSchema, output: slotLabelQuoteRouteOutputSchema }, async ({ db, input, staff }) =>
  slotLabelQuote(db, input.slotId, input.label ?? null, { actor: adminActor(staff) })
)
