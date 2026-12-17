import { z } from 'zod'

// Brief W96 (Wayne's WQ278 to WQ284 and WQ366): a member changes plan, from the desk or in their account.
//
//   GET  /api/v1/{staff,customer}/memberships/:membershipId/plan-change/quote   the plans, and what one would do (read only)
//   POST /api/v1/{staff,customer}/memberships/:membershipId/plan-change         the change, or its scheduling
//   POST /api/v1/{staff,customer}/memberships/:membershipId/plan-change/undo    a scheduled change undone
//
// Staff need Issue refunds for the two presses. Both channels read and send the same shapes; only the words of a refusal
// differ. In a file of its own, exported last from index.ts, so the staff app's generated types keep the order of every
// earlier union.

const membershipInPath = { membershipId: z.guid() }
/** Pounds and pence as text ("45.00"). */
const money = z.string()
/** YYYY-MM-DD, a London date. */
const day = z.string()
const billing = z.enum(['monthly', 'yearly'])
export type PlanBilling = z.infer<typeof billing>

/**
 * `upgrade`: dearer at the same billing: now, the difference for the rest of the period charged to the saved card.
 * `same_price`: now, nothing to pay. `waiting`: no payment has been taken here yet (a member from Wix): now, nothing to pay.
 * `renewal`: cheaper, or monthly to yearly: on the next renewal.
 */
export const PLAN_CHANGE_KINDS = ['upgrade', 'same_price', 'waiting', 'renewal'] as const
export type PlanChangeKind = (typeof PLAN_CHANGE_KINDS)[number]

const planFacts = {
  planId: z.string(),
  name: z.string(),
  level: z.enum(['core', 'all_access']).nullable(),
  /** Sessions each month; null when `unlimited`. */
  sessions: z.number().nullable(),
  unlimited: z.boolean(),
  /** Add-on credits each month. */
  addons: z.number(),
}

export const planChangeOptionSchema = z.strictObject({
  ...planFacts,
  /** Each billing this member could have the plan at, with its price; what choosing it would be (`current`: what they have; `scheduled`: what is coming). */
  options: z.array(z.strictObject({ billing, price: money, how: z.enum([...PLAN_CHANGE_KINDS, 'current', 'scheduled']) })),
})
export type PlanChangeOption = z.infer<typeof planChangeOptionSchema>

/** A change still to come. `on`: the renewal it starts on. */
export const scheduledPlanChangeSchema = z.strictObject({ changeId: z.string(), planId: z.string(), name: z.string(), billing, price: money.nullable(), on: day })
export type ScheduledPlanChange = z.infer<typeof scheduledPlanChangeSchema>

/** What one change would do, worked out now. */
export const planChangeFiguresSchema = z.strictObject({
  ...planFacts,
  billing,
  kind: z.enum(PLAN_CHANGE_KINDS),
  /** What each renewal takes from then on. */
  price: money,
  /** What is taken now ("0.00": nothing). */
  amount: money,
  /** The day it counts from: today, or the renewal. */
  effectiveOn: day,
  /** The next payment at the new price. Null when nothing more will be taken. */
  nextPaymentOn: day.nullable(),
  /** Sessions left straight after it, until `creditsUntil`: null on an Unlimited plan, with no month of credits running, or for a change at the renewal. */
  sessionsLeft: z.number().nullable(),
  addonsLeft: z.number().nullable(),
  /** The day the next month of credits starts. */
  creditsUntil: day.nullable(),
  /** All-Access to Core: Peak sessions can't be booked with credits from the day it counts from. */
  peakStops: z.boolean(),
  /** Monthly to yearly: in the Herd from that day. */
  joinsHerd: z.boolean(),
  /** The scheduled change it would take the place of. */
  replaces: z.string().nullable(),
})
export type PlanChangeFigures = z.infer<typeof planChangeFiguresSchema>

export const planChangeQuoteInputSchema = z.strictObject({ planId: z.guid().optional(), billing: billing.optional() })
export type PlanChangeQuoteInput = z.infer<typeof planChangeQuoteInputSchema>
export const planChangeQuoteRouteInputSchema = planChangeQuoteInputSchema.extend(membershipInPath)

export const planChangeQuoteSchema = z.strictObject({
  membershipId: z.string(),
  current: z.strictObject({ ...planFacts, billing, price: money.nullable() }),
  /** No payment has been taken here yet, so a change is free (a member from Wix). */
  beforeFirstPayment: z.boolean(),
  /** The Herd: add-on credits can be spent only once in it. Not yet: `on`, the day they join, null when it isn't known (kept out by hand). */
  herd: z.strictObject({ member: z.boolean(), on: day.nullable() }),
  nextPaymentOn: day.nullable(),
  card: z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable() }).nullable(),
  scheduled: scheduledPlanChangeSchema.nullable(),
  plans: z.array(planChangeOptionSchema),
  /** The plan asked about; null when none was, or it can't be worked out. */
  change: planChangeFiguresSchema.nullable(),
  /** Why it can't be changed now (or not to that plan), in the channel's words. `no_saved_card` still has its `change`. */
  blocked: z.strictObject({ reason: z.string(), message: z.string() }).nullable(),
})
export type PlanChangeQuote = z.infer<typeof planChangeQuoteSchema>

/** `confirmed`: what the screen showed. Anything else now is refused (TOTAL_CHANGED) with the quote as it stands, and nothing is done. */
export const planChangeConfirmedSchema = z.strictObject({ kind: z.enum(PLAN_CHANGE_KINDS), amount: money, price: money, effectiveOn: day })
export const planChangeInputSchema = z.strictObject({ planId: z.guid(), billing, confirmed: planChangeConfirmedSchema })
export type PlanChangeInput = z.infer<typeof planChangeInputSchema>
export const planChangeRouteInputSchema = planChangeInputSchema.extend(membershipInPath)

export const planChangeOutputSchema = z.strictObject({
  membershipId: z.string(),
  changeId: z.string(),
  kind: z.enum(PLAN_CHANGE_KINDS),
  planId: z.string(),
  name: z.string(),
  billing,
  price: money,
  /** What the card was charged ("0.00": nothing). */
  amountCharged: money,
  effectiveOn: day,
  nextPaymentOn: day.nullable(),
  sessionsLeft: z.number().nullable(),
  unlimited: z.boolean(),
  addonsLeft: z.number().nullable(),
  creditsUntil: day.nullable(),
  /** Done here, and still being finished in Stripe by the automatic check. The words to show. */
  confirming: z.strictObject({ message: z.string() }).nullable(),
})
export type PlanChangeOutput = z.infer<typeof planChangeOutputSchema>

export const planChangeUndoInputSchema = z.strictObject({ changeId: z.guid() })
export type PlanChangeUndoInput = z.infer<typeof planChangeUndoInputSchema>
export const planChangeUndoRouteInputSchema = planChangeUndoInputSchema.extend(membershipInPath)
export const planChangeUndoOutputSchema = z.strictObject({ membershipId: z.string(), changeId: z.string(), confirming: z.strictObject({ message: z.string() }).nullable() })
export type PlanChangeUndoOutput = z.infer<typeof planChangeUndoOutputSchema>

/**
 * The `details` of a refusal, in the channel's words. `held`: the card may have been charged and the automatic check is
 * finding out (PAYMENT_UNCONFIRMED): never press again. `quote`: the figures as they now stand. `kinds`: the switch kinds off.
 */
export const planChangeRefusalSchema = z.object({
  reason: z.string(),
  message: z.string(),
  action: z.enum(['plan_change_quote', 'plan_change', 'plan_change_undo']).optional(),
  held: z.object({ changeId: z.string() }).optional(),
  quote: planChangeQuoteSchema.optional(),
  kinds: z.array(z.string()).optional(),
})
export type PlanChangeRefusal = z.infer<typeof planChangeRefusalSchema>
