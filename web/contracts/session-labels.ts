import { z } from 'zod'
import { scheduleSlotRowSchema } from './admin'

// Brief W147 (WQ544): staff set, change or clear a label (migration 058): a weekly slot's, with its sessions still to come, or one
// session's alone. `label` is loose, so the rule answers in its own words: 1 to 40 characters with no space at either end, or null
// for none. In their own file, exported last from index.ts, so the staff app's generated types keep the order of every earlier union.

/** A field the rule checks for itself: anything, or left out (refused by the rule). */
const loose = z.unknown().optional()

/**
 * `GET catalog/schedule-slots/:slotId/label/quote`: what the label would change, shown before the press (Manage pricing). Left out
 * of the query, the label is none. `sessions`: the slot's sessions still to come, which would all show it; `toChange`: the ones that
 * don't already; `ownLabels`: the ones whose label staff set apart from the slot's and which the press would replace, each in `own`.
 */
export const slotLabelQuoteRouteInputSchema = z.object({ slotId: z.string(), label: loose })
export type SlotLabelQuoteRouteInput = z.infer<typeof slotLabelQuoteRouteInputSchema>
export const slotLabelQuoteRouteOutputSchema = z.object({
  sessions: z.number(),
  toChange: z.number(),
  ownLabels: z.number(),
  own: z.array(z.object({ date: z.string(), label: z.string().nullable() })),
})
export type SlotLabelQuoteRouteOutput = z.infer<typeof slotLabelQuoteRouteOutputSchema>

/** `POST catalog/schedule-slots/:slotId/label` (Manage pricing). `seen` is the quote's three counts, as staff saw them. Answers the slot, and how many sessions show its label. */
export const slotLabelRouteInputSchema = z.object({ slotId: z.string(), label: loose, seen: loose })
export type SlotLabelRouteInput = z.infer<typeof slotLabelRouteInputSchema>
export const slotLabelRouteOutputSchema = z.object({ labelled: z.literal(true), slot: scheduleSlotRowSchema, sessions: z.number() })
export type SlotLabelRouteOutput = z.infer<typeof slotLabelRouteOutputSchema>

/** `POST sessions/:sessionId/label` (any active staff member, as a start time): one session's label, the weekly slot untouched. */
export const sessionLabelRouteInputSchema = z.object({ sessionId: z.string(), label: loose })
export type SessionLabelRouteInput = z.infer<typeof sessionLabelRouteInputSchema>
export const sessionLabelRouteOutputSchema = z.object({ labelled: z.literal(true), session: z.object({ id: z.string(), label: z.string().nullable() }) })
export type SessionLabelRouteOutput = z.infer<typeof sessionLabelRouteOutputSchema>
