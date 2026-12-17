// Brief W96: a change of plan waiting for its renewal (membership_plan_changes, `scheduled`), as the actions that end one or bring it
// back use it: another change of plan and its undo (plan-change.ts), and a cancelled membership (cancel.ts), which drops it.
//
// While it waits, the membership keeps its plan, its price here and its credits. Only Stripe's subscription is already on the
// coming plan's price (with no proration, so nothing is taken for it), so that the renewal itself takes the new price. The
// day's credit job (migration 056) then puts the membership on the plan. So ending one always leaves a price step back (left.ts).
// For one from monthly to yearly that step must carry the renewal's moment (`trial_end`), both ways: left.ts says why.
import 'server-only'
import type { PlanBilling } from '@/contracts'
import { audit, type AuditEntry } from '@/server/audit'
import type { Queryable, Tx } from '@/server/db'
import { latestTrialEnd, leaveStepReplacing, newestOf, stepEndEntry, type LeftStep, type OpenStep, type PriceInterval, type StepBy } from './left'
import { londonDateOfSeconds, londonNoonSeconds } from './payment-date'

/** Every audit row about a change of plan: its `changeId`, and a `state`. The credit job writes the same (migration 056). */
export const PLAN_CHANGE_ACTION = 'membership.plan_change'
export const PLAN_CHANGE_ENTITY = 'membership'

export type PlanChangeState = 'started' | 'held' | 'refunding' | 'failed' | 'closed' | 'done' | 'scheduled' | 'undone' | 'restored'

export const planChangeEntry = (change: { id: string; membershipId: string }, by: StepBy, state: PlanChangeState, details: Record<string, unknown> = {}): AuditEntry => ({
  actorType: by.actor.type,
  actorId: by.actor.id,
  action: PLAN_CHANGE_ACTION,
  entityType: PLAN_CHANGE_ENTITY,
  entityId: change.membershipId,
  requestId: by.requestId,
  details: { changeId: change.id, state, ...details },
})

export interface ScheduledChange {
  id: string
  membershipId: string
  toPlanId: string
  toBilling: PlanBilling
  /** Monthly to yearly: Stripe's subscription is on a yearly price already, its period ending on the renewal. */
  crosses: boolean
}

const LOCK_SCHEDULED_SQL = "SELECT id, to_plan_id, to_billing, from_billing FROM membership_plan_changes WHERE membership_id = $1::uuid AND status = 'scheduled' FOR UPDATE"

/** The membership's scheduled change, locked. The caller holds the membership's lock. */
export async function lockScheduled(tx: Tx, membershipId: string): Promise<ScheduledChange | null> {
  const [row] = await tx.query<{ id: string; to_plan_id: string; to_billing: PlanBilling; from_billing: PlanBilling }>(LOCK_SCHEDULED_SQL, [membershipId])
  return row ? { id: row.id, membershipId, toPlanId: row.to_plan_id, toBilling: row.to_billing, crosses: row.to_billing !== row.from_billing } : null
}

/** Why a scheduled change was undone (the table's `end_reason`; the credit job's own is `ended`). */
export type ScheduledEnd = 'undone' | 'replaced' | 'cancelled' | 'not_made'

const END_SCHEDULED_SQL = "UPDATE membership_plan_changes SET status = 'undone', end_reason = $2::text, finished_at = now() WHERE id = $1::uuid AND status = 'scheduled' RETURNING id"

/** A scheduled change ended. False when it wasn't scheduled any more. */
export async function endScheduled(tx: Tx, change: Pick<ScheduledChange, 'id' | 'membershipId'>, reason: ScheduledEnd, by: StepBy, details: Record<string, unknown> = {}): Promise<boolean> {
  if ((await tx.query(END_SCHEDULED_SQL, [change.id, reason])).length === 0) return false
  await audit.record(tx, planChangeEntry(change, by, 'undone', { how: reason, ...details }))
  return true
}

const RESTORE_SCHEDULED_SQL = `
UPDATE membership_plan_changes c SET status = 'scheduled', end_reason = NULL, finished_at = NULL
 WHERE c.id = $1::uuid AND c.status = 'undone' AND NOT EXISTS (SELECT 1 FROM membership_plan_changes o WHERE o.membership_id = c.membership_id AND o.status = 'scheduled')
RETURNING c.id`

/** A scheduled change back as it was, after Stripe refused the press that ended it. */
export async function restoreScheduled(tx: Tx, change: Pick<ScheduledChange, 'id' | 'membershipId'>, by: StepBy, stripeSaid: string): Promise<void> {
  if ((await tx.query(RESTORE_SCHEDULED_SQL, [change.id])).length > 0) await audit.record(tx, planChangeEntry(change, by, 'restored', { stripeSaid }))
}

// --- The price step

const interval = (billing: PlanBilling): PriceInterval => (billing === 'yearly' ? 'year' : 'month')

/**
 * The membership's renewal as Stripe has it, in seconds, for a step left with no fresh read of Stripe: the moment the last step
 * of this kind was sent with, while it is still that renewal's; else noon in London, where a first payment is set for.
 */
export async function renewalMoment(q: Queryable, membershipId: string, subscriptionId: string, nextRenewal: string): Promise<number> {
  const last = await latestTrialEnd(q, membershipId, subscriptionId)
  return last !== null && londonDateOfSeconds(last) === nextRenewal ? last : londonNoonSeconds(nextRenewal)
}

export interface PriceMove {
  membershipId: string
  subscriptionId: string
  priceId: string
  /** How often that price renews. */
  billing: PlanBilling
  /** The subscription changes how often it renews, or Stripe has it on the other already: `renewalAt` goes with it. */
  crosses: boolean
  renewalAt: number
}

/** A step for the subscription to renew at this price. The caller holds the membership's lock. */
export function leavePriceStep(tx: Tx, move: PriceMove, by: StepBy): Promise<{ step: LeftStep; replaced: OpenStep[] }> {
  const to = interval(move.billing)
  const want = { price: move.priceId, interval: to, planChange: true as const, ...(move.crosses ? { from: to === 'year' ? ('month' as const) : ('year' as const), trialEnd: move.renewalAt } : {}) }
  return leaveStepReplacing(tx, { membershipId: move.membershipId, subscriptionId: move.subscriptionId, kind: 'price', want }, by)
}

/**
 * A price step whose press Stripe refused, taken back (as cancel.ts `putBack`): the wish it replaced is left again, or, with none
 * still open, the step is closed. Neither while a newer press's step stands. The caller holds the membership's lock.
 */
export async function takeBackPriceStep(tx: Tx, left: { step: LeftStep; replaced: OpenStep[] }, by: StepBy, stripeSaid: string): Promise<void> {
  if ((await newestOf(tx, left.step.id)) !== left.step.id) return
  const earlier = left.replaced.at(-1)
  if (earlier) await leaveStepReplacing(tx, { membershipId: earlier.membershipId, subscriptionId: earlier.subscriptionId, kind: 'price', want: earlier.want }, by)
  else await audit.recordAll(tx, [stepEndEntry(left.step, 'undone', by, `Stripe refused: ${stripeSaid}`)])
}

// --- A cancelled membership's

const CURRENT_PRICE_SQL = `
SELECT NULLIF(cm.stripe_subscription_id, '') AS subscription_id, cm.next_renewal_date::text AS next_renewal, CASE WHEN cm.billing_frequency = 'yearly' THEN 'yearly' ELSE 'monthly' END AS billing,
       CASE WHEN cm.billing_frequency = 'yearly' THEN mp.stripe_price_id_yearly ELSE mp.stripe_price_id END AS price_id
  FROM customer_memberships cm JOIN membership_plans mp ON mp.id = cm.plan_id WHERE cm.id = $1::uuid`

/** A change a cancel dropped, and its price step (none with no subscription), to send, or to put back if Stripe refuses the cancel. */
export interface DroppedChange {
  change: ScheduledChange
  left: { step: LeftStep; replaced: OpenStep[] } | null
}

/**
 * A membership being cancelled keeps the plan it has until it ends, so a change waiting for a renewal goes with the cancel, and
 * any payment still to come is at the price it has now. Null with none scheduled. The caller holds the membership's lock.
 */
export async function dropScheduledForCancel(tx: Tx, membershipId: string, by: StepBy): Promise<DroppedChange | null> {
  const change = await lockScheduled(tx, membershipId)
  if (!change) return null
  await endScheduled(tx, change, 'cancelled', by)
  const [now] = await tx.query<{ subscription_id: string | null; next_renewal: string | null; billing: PlanBilling; price_id: string | null }>(CURRENT_PRICE_SQL, [membershipId])
  if (!now?.subscription_id || !now.price_id || !now.next_renewal) return { change, left: null }
  const renewalAt = await renewalMoment(tx, membershipId, now.subscription_id, now.next_renewal)
  return { change, left: await leavePriceStep(tx, { membershipId, subscriptionId: now.subscription_id, priceId: now.price_id, billing: now.billing, crosses: change.crosses, renewalAt }, by) }
}
