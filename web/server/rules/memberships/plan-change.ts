// Brief W96 (Wayne's WQ278 to WQ284 and WQ366, and his answers of 17 Dec 2026): a membership's plan changed, from the desk or by
// its member. What each change is and costs is plan-change-options.ts; one waiting for its renewal is plan-change-scheduled.ts.
//
// Every press, in this order:
//   1  who may, the figures worked out, and the press's own (`confirmed`) the same: else refused
//   2  Stripe read, when the membership has a subscription: it is the one we think, renews on our date, isn't ending, and the new
//      price is there at the amount shown. Anything else, or no clear answer: refused
//   3  one transaction: the locks, 1 again, and
//        an upgrade           the record (`charging`)
//        free and at once     the plan, its credits, the record done
//        at the renewal       the record (`scheduled`)
//      with the price step left (left.ts) for all but the first
//
// Then, for an upgrade:
//   S1  the difference charged to the saved card, once, under `<change>:charge`, with the change's id on the payment
//         declined, or not sent    the record failed: nothing taken, nothing changed
//         no clear answer          HELD: reconcile finds the payment and takes it on from there. Never charged again
//   P2  one transaction: the order (paid, card) with its membership line, the plan and its credits, the record done, the price
//       step. Only while the membership is still as it was when the card was charged; if not, the charge is given back, once,
//       and the refund watched (as a payment date change's, payment-date.ts, which this follows throughout)
// And for all: the price step sent, with no proration, so that Stripe takes nothing for it and the next renewal takes the new
// price. Stripe refuses it: a change waiting for the renewal is put back as it was. One already made stands (the member has
// paid for it, and may have booked with it), and the step is listed for a person.
//
// Why we take the difference ourselves and don't leave it to Stripe's proration: Stripe counts from the subscription's own
// moments and rounds its own way, so its charge wouldn't be the one shown (briefs/W96-plan.md has the figures).
//
// Locks, in LOCK_ORDER: the plans (shared, so a price change waits), the customer, the month of credits, the membership, the change.
// A press and a booking on the member's credits so take turns, and the credits left are counted once.
import 'server-only'
import Stripe from 'stripe'
import type { ApiErrorCode, PlanBilling, PlanChangeFigures, PlanChangeInput, PlanChangeKind, PlanChangeOutput, PlanChangeQuote, PlanChangeRefusal, PlanChangeUndoOutput } from '@/contracts'
import { audit, type AuditEntry } from '@/server/audit'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import { endPlanChangeEmails, queuePlanChangeEmail } from '@/server/rules/email/plan-change-emails'
import { pence } from '@/server/rules/orders/collect-saved-card'
import { PROCESSING_MINUTES } from '@/server/rules/orders/pending-order'
import { watchCompensationRefund } from '@/server/rules/refunds/refund-watch'
import type { StripeClient } from '@/server/stripe/client'
import { NoTimeLeft, sendOptions, stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'
import { recordStepDone, stepStillBeingSent, trySendStep, type LeftStep, type OpenStep, type StepBy } from './left'
import { londonDateOfSeconds, NOTHING_TAKEN, ORDER_PROCESSING_SQL } from './payment-date'
import { plansOnSale, quoteOf, readPlanChangeFacts, standingRefusal, workOut, type PlanChangeFacts, type PlanChangeTarget, type WorkedOut } from './plan-change-options'
import { endScheduled, leavePriceStep, lockScheduled, PLAN_CHANGE_ACTION, PLAN_CHANGE_ENTITY, planChangeEntry, restoreScheduled, takeBackPriceStep, type ScheduledChange } from './plan-change-scheduled'
import { PLAN_CHANGE_CLOSE_WORDS, PLAN_CHANGE_REFUSALS, PLAN_CHANGE_WORDS, type PlanChangeRefusalReason } from './plan-change-words'

/** What reconcile's `order.reconcile` rows for a held change are written against (the change's own id). `plan_change` is the catalogue's. */
export const PLAN_CHANGE_RECONCILE_ENTITY = 'member_plan_change'
/** What every Stripe object of a change names in its metadata, so reconcile can find it. */
export const PLAN_CHANGE_METADATA = 'plan_change_id'
/** The step a change's refund is watched under (refund-watch.ts). */
export const PLAN_CHANGE_REFUND_WATCH_STEP = 'plan-change-refund'

export const planChangeChargeKey = (changeId: string): string => stripeIdempotencyKey(changeId, 'charge')
/** `attempt`: reconcile's run. Stripe answers a repeated key with its first answer, a 500 too, so each run's send is its own. */
export const planChangeRefundKey = (changeId: string, attempt?: string): string => {
  const key = stripeIdempotencyKey(changeId, 'refund')
  return attempt ? `${key}:${attempt}` : key
}

export type PlanChangeActor = { channel: 'staff'; id: string; canIssueRefunds: boolean } | { channel: 'customer'; id: string }

export interface PlanChangeOptions {
  actor: PlanChangeActor
  requestId: string
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  /** Made only when Stripe is needed. */
  stripe: () => StripeClient
  now?: () => number
  /** The channel's words for a refusal inside a quote. Unset: staff's. */
  words?: (reason: PlanChangeRefusalReason) => string
}

const staffWords = (reason: PlanChangeRefusalReason): string => PLAN_CHANGE_REFUSALS[reason]
const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))

type Action = NonNullable<PlanChangeRefusal['action']>
function refusal(code: ApiErrorCode, action: Action, reason: string, message: string, extras: Pick<PlanChangeRefusal, 'held' | 'quote'> = {}, logDetail?: string): ApiError {
  const details: PlanChangeRefusal = { reason, message, action, ...extras }
  return new ApiError(code, message, { details, ...(logDetail ? { logDetail } : {}) })
}
const CODES: Partial<Record<PlanChangeRefusalReason, ApiErrorCode>> = { membership_not_found: 'NOT_FOUND', permission_denied: 'FORBIDDEN', figures_changed: 'TOTAL_CHANGED' }
const refuse = (action: Action, reason: PlanChangeRefusalReason, logDetail?: string, quote?: PlanChangeQuote): ApiError =>
  refusal(CODES[reason] ?? 'CONFLICT', action, reason, PLAN_CHANGE_REFUSALS[reason], quote ? { quote } : {}, logDetail)

/** The membership as this channel may see it: a customer's own, and not one an unpaid checkout holds. */
async function factsFor(q: Queryable, membershipId: string, action: Action, actor: PlanChangeActor): Promise<PlanChangeFacts> {
  const facts = await readPlanChangeFacts(q, membershipId)
  if (!facts || (actor.channel === 'customer' && (facts.customer_id !== actor.id || facts.held_unpaid))) throw refuse(action, 'membership_not_found')
  return facts
}

/**
 * W143b: on the website, a membership on a plan with no Sanity page (a staff plan) can't be changed: the website's plans are
 * the public ones at full price, and staff change a staff plan at the desk (the staff channel is unchanged). The quote and the
 * press refuse it, after the membership is found to be the customer's own. Undoing a change still to come is not refused.
 */
function hiddenPlanRefusal(facts: PlanChangeFacts, action: Action, actor: PlanChangeActor): ApiError | null {
  return actor.channel === 'customer' && !facts.plan_on_website ? refuse(action, 'plan_unavailable', 'the plan of the membership has no Sanity page') : null
}

// --- The quote

/** The plans, and what `target` would do. Read only; Stripe isn't asked. */
export async function planChangeQuote(db: Queryable, membershipId: string, target: PlanChangeTarget | null, options: Pick<PlanChangeOptions, 'actor' | 'words'>): Promise<PlanChangeQuote> {
  const facts = await factsFor(db, membershipId, 'plan_change_quote', options.actor)
  const hidden = hiddenPlanRefusal(facts, 'plan_change_quote', options.actor)
  if (hidden) throw hidden
  return quoteOf(db, facts, await plansOnSale(db, options.actor.channel), target, options.words ?? staffWords)
}

// --- What every press checks

interface Decided {
  facts: PlanChangeFacts
  change: WorkedOut
}

async function decide(q: Queryable, membershipId: string, input: PlanChangeInput, options: PlanChangeOptions): Promise<Decided> {
  const facts = await factsFor(q, membershipId, 'plan_change', options.actor)
  const hidden = hiddenPlanRefusal(facts, 'plan_change', options.actor)
  if (hidden) throw hidden
  const standing = await standingRefusal(q, facts)
  if (standing) throw refuse('plan_change', standing)
  const plans = await plansOnSale(q, options.actor.channel)
  const target = { planId: input.planId, billing: input.billing }
  const worked = await workOut(q, facts, plans, target)
  if (worked.refused !== null) throw refuse('plan_change', worked.refused)
  const now = worked.change.figures
  const shown = input.confirmed
  if (now.kind !== shown.kind || now.effectiveOn !== shown.effectiveOn || pence(Number(now.amount)) !== pence(Number(shown.amount)) || pence(Number(now.price)) !== pence(Number(shown.price))) {
    throw refuse('plan_change', 'figures_changed', `shown ${JSON.stringify(shown)}, now ${JSON.stringify(now)}`, await quoteOf(q, facts, plans, target, options.words ?? staffWords))
  }
  return { facts, change: worked.change }
}

interface StripeSeen {
  subscriptionId: string
  /** The renewal, in seconds. */
  renewalAt: number
}

/**
 * The membership's subscription, and the price it would go to, as Stripe has them: read before anything is written, so that a
 * change Stripe couldn't follow isn't made. Null with no subscription (a membership waiting for a card).
 */
async function readStripe(facts: PlanChangeFacts, to: { priceId: string; price: string; billing: PlanBilling }, action: Action, options: PlanChangeOptions, stripe: () => StripeClient): Promise<StripeSeen | null> {
  const subscriptionId = facts.stripe_subscription_id
  if (!subscriptionId) return null
  const timing = stripeTiming(options.startedAt, options.now)
  const client = stripe()
  let subscription: Stripe.Subscription
  let price: Stripe.Price
  try {
    ;[subscription, price] = await Promise.all([client.subscriptions.retrieve(subscriptionId, undefined, sendOptions(timing)), client.prices.retrieve(to.priceId, undefined, sendOptions(timing))])
  } catch (err) {
    throw refuse(action, 'stripe_unread', explain(err))
  }
  const differs = (what: string): ApiError => refuse(action, 'stripe_differs', `${subscriptionId}: ${what}`)
  const items = subscription.items?.data ?? []
  const item = items[0]
  if (idOf(subscription.customer as string | { id: string } | null) !== facts.stripe_customer_id) throw differs('another customer')
  // `trialing`: the days before a renewal whose moment we set (a payment date change, or a first payment still to come).
  if (subscription.status !== 'active' && subscription.status !== 'trialing') throw differs(`it is ${subscription.status}`)
  if (subscription.cancel_at || subscription.cancel_at_period_end) throw differs('it is set to end')
  if (!item || items.length !== 1) throw differs(`${items.length} items`)
  const renews = item.price?.recurring?.interval === 'year' ? 'yearly' : item.price?.recurring?.interval === 'month' ? 'monthly' : null
  if (renews !== facts.billing && renews !== facts.scheduled_billing) throw differs(`it renews ${renews ?? 'at another interval'}`)
  if (londonDateOfSeconds(item.current_period_end) !== facts.next_renewal_date) throw differs(`it renews on ${londonDateOfSeconds(item.current_period_end)}, not ${facts.next_renewal_date}`)
  if (!price.active || price.currency !== 'gbp' || price.recurring?.interval !== (to.billing === 'yearly' ? 'year' : 'month') || price.unit_amount !== pence(Number(to.price))) {
    throw refuse(action, 'price_differs', `${to.priceId} is ${price.unit_amount} ${price.currency} a ${price.recurring?.interval}${price.active ? '' : ', off'}; shown £${to.price}`)
  }
  return { subscriptionId, renewalAt: item.current_period_end }
}

const LOCK_PLANS_SQL = 'SELECT id FROM membership_plans WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE'
const LOCK_CUSTOMER_SQL = 'SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE'
const LOCK_CREDITS_SQL = `
SELECT id FROM membership_credit_periods
 WHERE membership_id = $1::uuid AND (now() AT TIME ZONE 'Europe/London')::date BETWEEN period_start AND period_end ORDER BY id FOR NO KEY UPDATE`
const LOCK_MEMBERSHIP_SQL = 'SELECT id FROM customer_memberships WHERE id = $1::uuid FOR NO KEY UPDATE'

/** Every lock a change of plan needs, in order (this file's top). */
async function lock(tx: Tx, change: { membershipId: string; customerId: string; planIds: readonly string[] }): Promise<void> {
  await tx.query(LOCK_PLANS_SQL, [[...new Set(change.planIds)]])
  await tx.query(LOCK_CUSTOMER_SQL, [change.customerId])
  await tx.query(LOCK_CREDITS_SQL, [change.membershipId])
  await tx.query(LOCK_MEMBERSHIP_SQL, [change.membershipId])
}

/**
 * A press's one transaction. Run once more after a deadlock: it asks nothing outside the database. A failure that rolled it back is
 * a refusal with nothing changed, so the next press starts afresh. A COMMIT with no answer isn't: the change may stand.
 */
async function inOwnTransaction<T>(db: Db, action: Action, work: (tx: Tx) => Promise<T>): Promise<T> {
  if (inOpenTransaction(db)) return db.transaction(work)
  try {
    try {
      return await db.transaction(work)
    } catch (err) {
      if (!isDeadlock(err)) throw err
      return await db.transaction(work)
    }
  } catch (err) {
    if (err instanceof ApiError || err instanceof DbCommitUnknownError || !(err instanceof DbError || postgresRefusal(err))) throw err
    throw refuse(action, 'try_again', `rolled back: ${explain(err)}`)
  }
}

/** Under the locks: 1 again, and nothing that Stripe was read for has changed meanwhile. */
async function decideLocked(tx: Tx, membershipId: string, input: PlanChangeInput, before: Decided, seen: StripeSeen | null, options: PlanChangeOptions): Promise<Decided> {
  await lock(tx, { membershipId, customerId: before.facts.customer_id, planIds: [before.facts.plan_id, input.planId] })
  // Read in statements of their own, after the locks (server/rules/README.md, "Locks before reads").
  const decided = await decide(tx, membershipId, input, options)
  const { facts } = decided
  if (facts.plan_id !== before.facts.plan_id || facts.stripe_subscription_id !== (seen?.subscriptionId ?? null) || facts.next_renewal_date !== before.facts.next_renewal_date || facts.scheduled_id !== before.facts.scheduled_id) {
    throw refuse('plan_change', 'try_again', 'the membership changed while Stripe was read')
  }
  return decided
}

// --- The record

const INSERT_SQL = `
INSERT INTO membership_plan_changes (membership_id, kind, status, from_plan_id, to_plan_id, from_billing, to_billing, effective_date, amount, channel, staff_id)
VALUES ($1::uuid, $2::text, $3::text, $4::uuid, $5::uuid, $6::text, $7::text, $8::date, $9::numeric, $10::text, $11::uuid)
RETURNING id, created_at`

async function insertChange(tx: Tx, decided: Decided, status: 'charging' | 'scheduled', options: PlanChangeOptions): Promise<{ id: string; membershipId: string; createdAt: string }> {
  const { facts, change } = decided
  const { figures } = change
  const [row] = await tx.query<{ id: string; created_at: Date | string }>(INSERT_SQL, [
    facts.id,
    figures.kind,
    status,
    facts.plan_id,
    figures.planId,
    facts.billing,
    figures.billing,
    figures.effectiveOn,
    figures.amount,
    options.actor.channel,
    options.actor.channel === 'staff' ? options.actor.id : null,
  ])
  if (!row) throw new Error(`Membership ${facts.id}'s change of plan was not written.`)
  return { id: row.id, membershipId: facts.id, createdAt: new Date(row.created_at).toISOString() }
}

/** What every audit row of a change says of it. */
const factsOf = ({ facts, change: { figures, difference } }: Decided) => ({
  kind: figures.kind,
  fromPlanId: facts.plan_id,
  toPlanId: figures.planId,
  fromPlan: facts.plan_name,
  toPlan: figures.name,
  fromBilling: facts.billing,
  toBilling: figures.billing,
  oldPrice: facts.price,
  newPrice: figures.price,
  amount: figures.amount,
  effectiveDate: figures.effectiveOn,
  ...(difference ? { daysLeft: difference.daysLeft, daysInPeriod: difference.daysInPeriod } : {}),
})

const APPLY_SQL = 'SELECT public.apply_membership_plan_change($1::uuid, false)'

type PriceStep = { step: LeftStep; replaced: OpenStep[] }

/** The scheduled change a new one takes the place of. */
async function replaceScheduled(tx: Tx, membershipId: string, newId: string, by: StepBy): Promise<ScheduledChange | null> {
  const scheduled = await lockScheduled(tx, membershipId)
  if (scheduled) await endScheduled(tx, scheduled, 'replaced', by, { replacedBy: newId })
  return scheduled
}

// --- After the commit: the price in Stripe

type Sent = { kind: 'done' } | { kind: 'left' } | { kind: 'refused'; message: string }

/** The press's send, straight after its commit, and reconcile's after a change it finishes. Never throws: a step not sent is the automatic check's. */
export async function sendPrice(db: Db, stripe: () => StripeClient, left: PriceStep | null, by: StepBy, timing: StripeTiming | undefined): Promise<Sent> {
  if (!left) return { kind: 'done' }
  try {
    const answer = await trySendStep(stripe(), left.step, timing)
    if (answer.kind === 'refused') return { kind: 'refused', message: answer.message }
    if (answer.kind === 'unclear') return { kind: 'left' }
    // If the row can't be written the step stays open: reconcile reads Stripe, finds it done, and writes it then.
    await recordStepDone(db, left.step, by, answer.detail).catch(() => false)
    return { kind: 'done' }
  } catch {
    return { kind: 'left' }
  }
}

/** A press's answer, with what its route does next: `emails` go out now, unless Stripe is still to be sent the price. */
export interface PlanChanged {
  output: PlanChangeOutput
  orderId: string | null
  emails: string[]
}

const outputOf = (decided: Decided, changeId: string, sent: Sent, left?: { sessions: number | null; addons: number | null }): PlanChangeOutput => {
  const { figures } = decided.change
  return {
    membershipId: decided.facts.id,
    changeId,
    kind: figures.kind,
    planId: figures.planId,
    name: figures.name,
    billing: figures.billing,
    price: figures.price,
    amountCharged: figures.amount,
    effectiveOn: figures.effectiveOn,
    nextPaymentOn: figures.nextPaymentOn,
    sessionsLeft: left ? left.sessions : figures.sessionsLeft,
    unlimited: figures.unlimited,
    addonsLeft: left ? left.addons : figures.addonsLeft,
    creditsUntil: figures.creditsUntil,
    confirming: sent.kind === 'done' ? null : { message: PLAN_CHANGE_WORDS.confirming },
  }
}

// --- Free and at once, and at the renewal

interface Written {
  decided: Decided
  change: { id: string; membershipId: string }
  left: PriceStep | null
  replaced: ScheduledChange | null
  emails: string[]
}

/** The subscription's step to the new price; none with no subscription (the first payment is made of the plan then). */
async function leaveNewPrice(tx: Tx, decided: Decided, seen: StripeSeen | null, replaced: ScheduledChange | null, by: StepBy): Promise<PriceStep | null> {
  if (!seen) return null
  const { facts, change } = decided
  return leavePriceStep(
    tx,
    {
      membershipId: facts.id,
      subscriptionId: seen.subscriptionId,
      priceId: change.priceId,
      billing: change.figures.billing,
      crosses: change.figures.billing !== facts.billing || replaced?.crosses === true,
      renewalAt: seen.renewalAt,
    },
    by
  )
}

async function changeNow(db: Db, membershipId: string, input: PlanChangeInput, before: Decided, seen: StripeSeen | null, options: PlanChangeOptions, by: StepBy, stripe: () => StripeClient): Promise<PlanChanged> {
  const written = await inOwnTransaction(db, 'plan_change', async (tx): Promise<Written> => {
    const decided = await decideLocked(tx, membershipId, input, before, seen, options)
    const change = await insertChange(tx, decided, 'charging', options)
    await tx.query(APPLY_SQL, [change.id])
    const replaced = await replaceScheduled(tx, membershipId, change.id, by)
    const left = await leaveNewPrice(tx, decided, seen, replaced, by)
    await audit.record(tx, planChangeEntry(change, by, 'done', { how: 'press', channel: options.actor.channel, ...factsOf(decided), stepId: left?.step.id ?? null }))
    const emails = await queuePlanChangeEmail(tx, 'membership_plan_changed', change, options.requestId, PROCESSING_MINUTES)
    return { decided, change, left, replaced, emails }
  })
  const sent = await sendPrice(db, stripe, written.left, by, stripeTiming(options.startedAt, options.now))
  return { output: outputOf(written.decided, written.change.id, sent), orderId: null, emails: written.emails }
}

async function schedule(db: Db, membershipId: string, input: PlanChangeInput, before: Decided, seen: StripeSeen | null, options: PlanChangeOptions, by: StepBy, stripe: () => StripeClient): Promise<PlanChanged> {
  const written = await inOwnTransaction(db, 'plan_change', async (tx): Promise<Written> => {
    const decided = await decideLocked(tx, membershipId, input, before, seen, options)
    // The one it replaces is ended first: a membership has one at most.
    const replaced = await lockScheduled(tx, membershipId)
    if (replaced) await endScheduled(tx, replaced, 'replaced', by)
    const change = await insertChange(tx, decided, 'scheduled', options)
    const left = await leaveNewPrice(tx, decided, seen, replaced, by)
    await audit.record(tx, planChangeEntry(change, by, 'scheduled', { channel: options.actor.channel, ...factsOf(decided), stepId: left?.step.id ?? null, ...(replaced ? { replaces: replaced.id } : {}) }))
    const emails = await queuePlanChangeEmail(tx, 'membership_plan_change_scheduled', change, options.requestId, PROCESSING_MINUTES)
    return { decided, change, left, replaced, emails }
  })
  const sent = await sendPrice(db, stripe, written.left, by, stripeTiming(options.startedAt, options.now))
  if (sent.kind === 'refused') {
    await db.transaction(async (tx) => {
      await tx.query(LOCK_MEMBERSHIP_SQL, [membershipId])
      // Only what this press wrote, and only while it still stands: a newer press's change is left alone.
      if (await endScheduled(tx, written.change, 'not_made', by, { stripeSaid: sent.message })) {
        if (written.replaced) await restoreScheduled(tx, written.replaced, by, sent.message)
        if (written.left) await takeBackPriceStep(tx, written.left, by, sent.message)
      }
      await endPlanChangeEmails(tx, written.emails)
    })
    throw refuse('plan_change', 'stripe_refused', sent.message)
  }
  return { output: outputOf(written.decided, written.change.id, sent), orderId: null, emails: written.emails }
}

// --- The undo

const CURRENT_PLAN_SQL = `
SELECT (CASE WHEN $2::text = 'yearly' THEN mp.stripe_price_id_yearly ELSE mp.stripe_price_id END) AS price_id, (mp.active AND mp.stripe_product_id IS NOT NULL) AS on_sale
  FROM membership_plans mp WHERE mp.id = $1::uuid`

/** A scheduled change undone: the membership keeps its plan, and the renewal takes that plan's price. Until the day itself. */
export async function undoPlanChange(db: Db, membershipId: string, changeId: string, options: PlanChangeOptions): Promise<{ output: PlanChangeUndoOutput; emails: string[] }> {
  const action = 'plan_change_undo'
  if (options.actor.channel === 'staff' && !options.actor.canIssueRefunds) throw refuse(action, 'permission_denied')
  const by: StepBy = { actor: { type: options.actor.channel, id: options.actor.id }, requestId: options.requestId }
  let client: StripeClient | undefined
  const stripe = (): StripeClient => (client ??= options.stripe())

  const check = async (q: Queryable): Promise<{ facts: PlanChangeFacts; priceId: string | null }> => {
    const facts = await factsFor(q, membershipId, action, options.actor)
    if (facts.scheduled_id !== changeId) throw refuse(action, 'nothing_scheduled')
    if (facts.plan_changing) throw refuse(action, 'plan_changing')
    if (facts.card_being_set_up) throw refuse(action, 'card_being_set_up')
    if (!facts.stripe_subscription_id) return { facts, priceId: null }
    if (!facts.next_renewal_date || facts.next_renewal_date <= facts.today || (facts.scheduled_on ?? '') <= facts.today) throw refuse(action, 'renewal_due_today')
    if (await stepStillBeingSent(q, facts.stripe_subscription_id, 'price')) throw refuse(action, 'still_sending')
    const [plan] = await q.query<{ price_id: string | null; on_sale: boolean }>(CURRENT_PLAN_SQL, [facts.plan_id, facts.billing])
    if (!plan?.price_id || !plan.on_sale || facts.price === null) throw refuse(action, 'plan_off_sale')
    return { facts, priceId: plan.price_id }
  }
  const before = await check(db)
  const seen = before.priceId && before.facts.price ? await readStripe(before.facts, { priceId: before.priceId, price: before.facts.price, billing: before.facts.billing }, action, options, stripe) : null

  const written = await inOwnTransaction(db, action, async (tx) => {
    await lock(tx, { membershipId, customerId: before.facts.customer_id, planIds: [before.facts.plan_id] })
    const { facts, priceId } = await check(tx)
    if (facts.plan_id !== before.facts.plan_id || facts.stripe_subscription_id !== (seen?.subscriptionId ?? null) || priceId !== before.priceId) throw refuse(action, 'try_again', 'the membership changed while Stripe was read')
    const scheduled = await lockScheduled(tx, membershipId)
    if (!scheduled) throw refuse(action, 'nothing_scheduled')
    await endScheduled(tx, scheduled, 'undone', by, { channel: options.actor.channel })
    const left =
      seen && priceId ? await leavePriceStep(tx, { membershipId, subscriptionId: seen.subscriptionId, priceId, billing: facts.billing, crosses: scheduled.crosses, renewalAt: seen.renewalAt }, by) : null
    return { scheduled, left, emails: await queuePlanChangeEmail(tx, 'membership_plan_change_undone', scheduled, options.requestId, PROCESSING_MINUTES) }
  })
  const sent = await sendPrice(db, stripe, written.left, by, stripeTiming(options.startedAt, options.now))
  if (sent.kind === 'refused') {
    await db.transaction(async (tx) => {
      await tx.query(LOCK_MEMBERSHIP_SQL, [membershipId])
      await restoreScheduled(tx, written.scheduled, by, sent.message)
      if (written.left) await takeBackPriceStep(tx, written.left, by, sent.message)
      await endPlanChangeEmails(tx, written.emails)
    })
    throw refuse(action, 'stripe_refused', sent.message)
  }
  return { output: { membershipId, changeId, confirming: sent.kind === 'done' ? null : { message: PLAN_CHANGE_WORDS.confirming } }, emails: written.emails }
}

// --- An upgrade: the record

/** What the `started` row keeps: everything the later steps need, from the record alone. */
export interface PlanChangeStarted {
  changeId: string
  state: 'started'
  channel: 'staff' | 'customer'
  customerId: string
  fromPlanId: string
  toPlanId: string
  billing: PlanBilling
  subscriptionId: string
  stripeCustomerId: string
  paymentMethodId: string
  /** The mode of the Stripe key the charge goes with (true live), for reconcile's "nothing found" rule. */
  livemode: boolean | null
  /** `next_renewal_date`: the charge is for the days up to it. */
  renewal: string
  /** The same, as Stripe's moment in seconds. */
  renewalAt: number
  /** Pounds. */
  amount: number
  description: string
}

export interface PlanChange {
  id: string
  membershipId: string
  status: 'charging' | 'scheduled' | 'done' | 'failed' | 'undone'
  kind: PlanChangeKind
  paymentIntentId: string | null
  orderId: string | null
  sessionsAfter: number | null
  addonsAfter: number | null
  createdAt: string
  started: PlanChangeStarted | null
  /** The charge is to be given back, and may have been: the plan is never changed for it now. */
  refunding: { paymentIntentId: string; why: string } | null
  /** Stripe refused the refund for good: for a person, never sent again. */
  refundRefused: boolean
}

const RECORD = (state: string): string =>
  `a.action = '${PLAN_CHANGE_ACTION}' AND a.entity_type = '${PLAN_CHANGE_ENTITY}' AND a.entity_id = c.membership_id::text AND a.details->>'changeId' = c.id::text AND a.details->>'state' = '${state}'`
const REFUND_REFUSED = `EXISTS (SELECT 1 FROM audit_log a WHERE ${RECORD('held')} AND a.details->>'reason' = 'refund_refused')`
const CHANGE_SQL = `
SELECT c.id, c.membership_id, c.status, c.kind, c.stripe_payment_intent_id, c.order_id, c.sessions_after, c.addons_after, c.created_at,
       (SELECT a.details FROM audit_log a WHERE ${RECORD('started')} LIMIT 1) AS started,
       (SELECT a.details FROM audit_log a WHERE ${RECORD('refunding')} LIMIT 1) AS refunding, ${REFUND_REFUSED} AS refund_refused
  FROM membership_plan_changes c WHERE c.id = $1::uuid`

export async function readPlanChange(db: Queryable, changeId: string): Promise<PlanChange | null> {
  const [row] = await db.query<{
    id: string
    membership_id: string
    status: PlanChange['status']
    kind: PlanChangeKind
    stripe_payment_intent_id: string | null
    order_id: string | null
    sessions_after: number | null
    addons_after: number | null
    created_at: Date | string
    started: PlanChangeStarted | null
    refunding: { paymentIntentId?: string; why?: string } | null
    refund_refused: boolean
  }>(CHANGE_SQL, [changeId])
  if (!row) return null
  return {
    id: row.id,
    membershipId: row.membership_id,
    status: row.status,
    kind: row.kind,
    paymentIntentId: row.stripe_payment_intent_id,
    orderId: row.order_id,
    sessionsAfter: row.sessions_after,
    addonsAfter: row.addons_after,
    createdAt: new Date(row.created_at).toISOString(),
    started: row.started?.state === 'started' ? row.started : null,
    refunding: row.refunding?.paymentIntentId ? { paymentIntentId: row.refunding.paymentIntentId, why: row.refunding.why ?? '' } : null,
    refundRefused: row.refund_refused === true,
  }
}

export type StartedPlanChange = PlanChange & { started: PlanChangeStarted }

async function recordUpgrade(db: Db, membershipId: string, input: PlanChangeInput, before: Decided, seen: StripeSeen, options: PlanChangeOptions, by: StepBy, stripe: StripeClient): Promise<{ decided: Decided; change: StartedPlanChange }> {
  return inOwnTransaction(db, 'plan_change', async (tx) => {
    const decided = await decideLocked(tx, membershipId, input, before, seen, options)
    const { facts, change } = decided
    if (!facts.stripe_customer_id || !facts.saved_payment_method_id) throw refuse('plan_change', 'no_saved_card')
    // One card payment at a time for a customer (Q10), read after their lock.
    if ((await tx.query<{ processing: boolean }>(ORDER_PROCESSING_SQL, [facts.customer_id]))[0]?.processing === true) throw refuse('plan_change', 'order_still_processing')
    const row = await insertChange(tx, decided, 'charging', options)
    const started: PlanChangeStarted = {
      changeId: row.id,
      state: 'started',
      channel: options.actor.channel,
      customerId: facts.customer_id,
      fromPlanId: facts.plan_id,
      toPlanId: change.figures.planId,
      billing: facts.billing,
      subscriptionId: seen.subscriptionId,
      stripeCustomerId: facts.stripe_customer_id,
      paymentMethodId: facts.saved_payment_method_id,
      livemode: stripe.keyLivemode,
      renewal: facts.next_renewal_date ?? '',
      renewalAt: seen.renewalAt,
      amount: Number(change.figures.amount),
      description: PLAN_CHANGE_WORDS.chargeDescription(facts.plan_name, change.figures.name),
    }
    await audit.record(tx, planChangeEntry(row, by, 'started', { ...factsOf(decided), ...started }))
    return { decided, change: { ...row, status: 'charging' as const, kind: 'upgrade' as const, paymentIntentId: null, orderId: null, sessionsAfter: null, addonsAfter: null, started, refunding: null, refundRefused: false } }
  })
}

// --- Ending a change that isn't made

const LOCK_CHANGE_SQL = 'SELECT status, order_id FROM membership_plan_changes WHERE id = $1::uuid FOR UPDATE'
const FAIL_SQL = `
UPDATE membership_plan_changes SET status = 'failed', failure_message = $2::text, finished_at = now(), stripe_payment_intent_id = COALESCE($3::text, stripe_payment_intent_id)
 WHERE id = $1::uuid AND status = 'charging'`

const stillCharging = async (tx: Tx, change: Pick<PlanChange, 'id' | 'membershipId'>): Promise<boolean> => {
  await tx.query(LOCK_MEMBERSHIP_SQL, [change.membershipId])
  return (await tx.query<{ status: string }>(LOCK_CHANGE_SQL, [change.id]))[0]?.status === 'charging'
}

/**
 * The record failed, only while it is still `charging`. `refund`: the refund Stripe took, which gets its watch in the same
 * transaction. False when something else ended it first.
 */
export async function failPlanChange(
  db: Db,
  change: PlanChange,
  by: StepBy,
  failure: { at: 'charge' | 'finish' | 'reconcile' | 'close'; message: string; paymentIntentId?: string | null; refund?: { refundId: string; status: string | null; amountPence: number | null }; extra?: Record<string, unknown>; also?: readonly AuditEntry[] }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await stillCharging(tx, change))) return false
    await tx.query(FAIL_SQL, [change.id, failure.message, failure.paymentIntentId ?? null])
    const { refund } = failure
    await audit.record(
      tx,
      planChangeEntry(change, by, failure.at === 'close' ? 'closed' : 'failed', {
        at: failure.at,
        message: failure.message,
        paymentIntentId: failure.paymentIntentId ?? null,
        ...(refund ? { refundId: refund.refundId, refundStatus: refund.status } : {}),
        ...(failure.extra ?? {}),
      })
    )
    if (failure.also && failure.also.length > 0) await audit.recordAll(tx, failure.also)
    if (refund && failure.paymentIntentId) {
      await watchCompensationRefund(
        tx,
        { refundId: refund.refundId, paymentIntentId: failure.paymentIntentId, amountPence: refund.amountPence, status: refund.status, step: PLAN_CHANGE_REFUND_WATCH_STEP },
        change.id,
        change.started?.livemode ?? null,
        by
      )
    }
    return true
  })
}

const mark = (db: Db, change: PlanChange, by: StepBy, state: 'held' | 'refunding', details: Record<string, unknown>): Promise<boolean> =>
  db.transaction(async (tx) => {
    if (!(await stillCharging(tx, change))) return false
    await audit.record(tx, planChangeEntry(change, by, state, details))
    return true
  })

// --- S1: the charge

/** The charge's request, from the record alone, so every send is the same under the same key. */
export function planChangeChargeRequest(change: StartedPlanChange): Stripe.PaymentIntentCreateParams {
  const s = change.started
  return {
    amount: pence(s.amount),
    currency: 'gbp',
    customer: s.stripeCustomerId,
    payment_method: s.paymentMethodId,
    off_session: true,
    confirm: true,
    description: s.description,
    metadata: { purpose: 'membership_plan_change', stripe_subscription_id: s.subscriptionId, membership_id: change.membershipId, [PLAN_CHANGE_METADATA]: change.id },
  }
}

type Charge =
  | { outcome: 'answered'; paymentIntent: Stripe.PaymentIntent }
  /** Stripe said no, or nothing was sent: nothing was taken. */
  | { outcome: 'definite'; reason: 'payment_failed' | 'payment_needs_authentication' | 'not_sent'; message: string; detail: string }
  /** The money may have moved. */
  | { outcome: 'unknown'; detail: string }

const accessRefused = (err: unknown): boolean => err instanceof Stripe.errors.StripeAuthenticationError || err instanceof Stripe.errors.StripePermissionError
const trimmed = (message: string): string => message.trim().replace(/\.+$/, '')

/** As payment-date.ts `chargeCard`: sent at most twice, under one key; a second with no clear answer either is left for reconcile. */
async function chargeCard(stripe: StripeClient, change: StartedPlanChange, timing: StripeTiming): Promise<Charge> {
  const request = planChangeChargeRequest(change)
  let last = ''
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let options: Stripe.RequestOptions
    try {
      options = sendOptions(timing, { idempotencyKey: planChangeChargeKey(change.id) })
    } catch (err) {
      if (attempt === 1) return { outcome: 'definite', reason: 'not_sent', message: PLAN_CHANGE_WORDS.notSent, detail: explain(err) }
      return { outcome: 'unknown', detail: `${last} (not sent again: ${explain(err)})` }
    }
    try {
      return { outcome: 'answered', paymentIntent: await stripe.paymentIntents.create(request, options) }
    } catch (err) {
      const failure = readStripeFailure(err)
      if (failure.code === 'authentication_required') return { outcome: 'definite', reason: 'payment_needs_authentication', message: PLAN_CHANGE_WORDS.needsApproval, detail: failure.message }
      if (failure.outcome === 'definite' || (accessRefused(err) && attempt === 1)) return { outcome: 'definite', reason: 'payment_failed', message: PLAN_CHANGE_WORDS.declined(trimmed(failure.message)), detail: failure.code ?? failure.message }
      last = `${failure.code ?? 'no code'}: ${failure.message}`
    }
  }
  return { outcome: 'unknown', detail: last }
}

/** Whether a payment is the change's own: the amount it asked for, all of it. */
export const planPaymentMatches = (paymentIntent: Pick<Stripe.PaymentIntent, 'amount' | 'amount_received' | 'currency'>, s: Pick<PlanChangeStarted, 'amount'>): boolean =>
  paymentIntent.currency === 'gbp' && paymentIntent.amount === pence(s.amount) && paymentIntent.amount_received === pence(s.amount)

// --- P2, or the charge given back

export type PlanChangeOutcome =
  | { kind: 'done'; orderId: string | null; already: boolean; left: PriceStep | null; emails: string[] }
  /** The record failed: nothing is left taken. */
  | { kind: 'failed'; code: ApiErrorCode; reason: string; message: string; detail: string }
  /** Still `charging`: reconcile settles it, or a person (`refund_refused`). */
  | { kind: 'held'; reason: string; message: string; detail: string }
  /** Ended by something else meanwhile. */
  | { kind: 'not_open'; status: string }
const held = (reason: string, message: string, detail: string): PlanChangeOutcome => ({ kind: 'held', reason, message, detail })

/** The payment onto the record on its own, best effort, so the list can name it. Reconcile finds it either way. */
const RECORD_INTENT_SQL = "UPDATE membership_plan_changes SET stripe_payment_intent_id = $2::text WHERE id = $1::uuid AND status = 'charging' AND stripe_payment_intent_id IS NULL"
/** As it was when the card was charged: the same plan, paid up to the same renewal, and not ending. */
const STILL_FITS_SQL = `
SELECT 1 FROM customer_memberships cm
 WHERE cm.id = $1::uuid AND cm.subscription_status = 'active' AND cm.cancel_effective_date IS NULL AND cm.plan_id = $2::uuid
   AND (CASE WHEN cm.billing_frequency = 'yearly' THEN 'yearly' ELSE 'monthly' END) = $3::text AND cm.stripe_subscription_id = $4::text AND cm.next_renewal_date = $5::date`
const INSERT_ORDER_SQL = `
INSERT INTO orders (customer_id, order_total, payment_status, stripe_payment_intent_id, order_source, payment_method)
VALUES ($1::uuid, $2::numeric, 'paid', $3::text, $4::text, 'card')
RETURNING id`
const INSERT_LINE_SQL = `
INSERT INTO order_line_items (order_id, item_type, quantity, unit_price, line_total, membership_plan_id)
VALUES ($1::uuid, 'membership', 1, $2::numeric, $2::numeric, $3::uuid)`
const SET_ORDER_SQL = 'UPDATE membership_plan_changes SET order_id = $2::uuid, stripe_payment_intent_id = $3::text WHERE id = $1::uuid'
/** The plan's price as it is now: a price change since the charge has moved the plan's members, and didn't find this one among them. */
const PRICE_NOW_SQL = "SELECT CASE WHEN $2::text = 'yearly' THEN stripe_price_id_yearly ELSE stripe_price_id END AS price_id FROM membership_plans WHERE id = $1::uuid"

type Finished = { kind: 'done'; orderId: string | null; already: boolean; left: PriceStep | null; emails: string[] } | { kind: 'not_open'; status: string } | { kind: 'no_longer_fits' }

/** P2. Once more after a deadlock: it asks nothing outside the database. One already done answers its order. */
async function writeUpgrade(db: Db, change: StartedPlanChange, paymentIntentId: string, by: StepBy, how: 'press' | 'reconcile'): Promise<Finished> {
  const s = change.started
  const work = async (tx: Tx): Promise<Finished> => {
    await lock(tx, { membershipId: change.membershipId, customerId: s.customerId, planIds: [s.fromPlanId, s.toPlanId] })
    const [row] = await tx.query<{ status: string; order_id: string | null }>(LOCK_CHANGE_SQL, [change.id])
    if (row?.status === 'done') return { kind: 'done', orderId: row.order_id, already: true, left: null, emails: [] }
    if (row?.status !== 'charging') return { kind: 'not_open', status: row?.status ?? 'gone' }
    if ((await tx.query(STILL_FITS_SQL, [change.membershipId, s.fromPlanId, s.billing, s.subscriptionId, s.renewal])).length === 0) return { kind: 'no_longer_fits' }
    const [price] = await tx.query<{ price_id: string | null }>(PRICE_NOW_SQL, [s.toPlanId, s.billing])
    if (!price?.price_id) return { kind: 'no_longer_fits' }
    const [order] = await tx.query<{ id: string }>(INSERT_ORDER_SQL, [s.customerId, s.amount, paymentIntentId, s.channel === 'customer' ? 'online' : 'staff_created'])
    if (!order) throw new Error(`Plan change ${change.id}'s order was not written.`)
    await tx.query(INSERT_LINE_SQL, [order.id, s.amount, s.toPlanId])
    await tx.query(SET_ORDER_SQL, [change.id, order.id, paymentIntentId])
    await tx.query(APPLY_SQL, [change.id])
    const replaced = await replaceScheduled(tx, change.membershipId, change.id, by)
    const left = await leavePriceStep(
      tx,
      { membershipId: change.membershipId, subscriptionId: s.subscriptionId, priceId: price.price_id, billing: s.billing, crosses: replaced?.crosses === true, renewalAt: s.renewalAt },
      by
    )
    await audit.record(tx, planChangeEntry(change, by, 'done', { how, kind: 'upgrade', fromPlanId: s.fromPlanId, toPlanId: s.toPlanId, paymentIntentId, orderId: order.id, amount: s.amount, stepId: left.step.id }))
    // Reconcile's is due at once: the press that asked for it has long gone.
    const emails = await queuePlanChangeEmail(tx, 'membership_plan_changed', { ...change, orderId: order.id }, by.requestId, how === 'press' ? PROCESSING_MINUTES : 0)
    return { kind: 'done', orderId: order.id, already: false, left, emails }
  }
  try {
    return await db.transaction(work)
  } catch (err) {
    if (inOpenTransaction(db) || !isDeadlock(err)) throw err
    return db.transaction(work)
  }
}

type Refunded = { kind: 'refunded'; refundId: string | null; status: string | null; amountPence: number | null } | { kind: 'refused'; message: string } | { kind: 'unclear'; detail: string }

/** The charge given back, as payment-date.ts `refundCharge`: no amount named, so whatever is left of it, and never more than it. */
async function refundCharge(stripe: StripeClient, change: StartedPlanChange, paymentIntentId: string, timing: StripeTiming | undefined, attempt?: string): Promise<Refunded> {
  const key = planChangeRefundKey(change.id, attempt)
  let last = ''
  for (let send = 1; send <= 2; send += 1) {
    try {
      const made = await stripe.refunds.create({ payment_intent: paymentIntentId, metadata: { [PLAN_CHANGE_METADATA]: change.id, refund_key: key, reason: 'plan_not_changed' } }, sendOptions(timing, { idempotencyKey: key }))
      if (made.status === 'failed' || made.status === 'canceled') return { kind: 'refused', message: `Stripe's refund ${made.id} ${made.status}` }
      return { kind: 'refunded', refundId: made.id, status: made.status, amountPence: made.amount }
    } catch (err) {
      if (err instanceof NoTimeLeft) return { kind: 'unclear', detail: last ? `${last} (not sent again: ${err.message})` : err.message }
      const failure = readStripeFailure(err)
      if (failure.code === 'charge_already_refunded') return { kind: 'refunded', refundId: null, status: null, amountPence: null }
      if (failure.outcome === 'definite') return { kind: 'refused', message: failure.message }
      last = `${failure.code ?? 'no code'}: ${failure.message}`
    }
  }
  return { kind: 'unclear', detail: last }
}

/**
 * The change isn't made, so its charge is given back, once, and the record failed with the refund watched. The `refunding` mark is
 * committed first, so the plan is never changed for a charge that may have been refunded. `known`: the change's own refund, found
 * by reconcile on the payment. `attempt`: reconcile's run.
 */
export async function refundPlanChange(
  db: Db,
  stripe: StripeClient,
  change: StartedPlanChange,
  paymentIntentId: string,
  why: string,
  by: StepBy,
  timing: StripeTiming | undefined,
  known?: { refundId: string; status: string | null; amountPence: number | null },
  attempt?: string
): Promise<PlanChangeOutcome> {
  if (!change.refunding) {
    let marked: boolean
    try {
      marked = await mark(db, change, by, 'refunding', { paymentIntentId, why })
    } catch (err) {
      return held('finalise_failed', PLAN_CHANGE_WORDS.paidNotFinished, `not made (${why}); the refunding mark was not written: ${explain(err)}`)
    }
    if (!marked) return { kind: 'not_open', status: 'ended' }
  }
  const refund: Refunded = known ? { kind: 'refunded', ...known } : await refundCharge(stripe, change, paymentIntentId, timing, attempt)
  if (refund.kind === 'unclear') return held('refund_unconfirmed', PLAN_CHANGE_WORDS.refundHeld(why), `the refund of ${paymentIntentId}: ${refund.detail}`)
  if (refund.kind === 'refused') {
    await mark(db, change, by, 'held', { reason: 'refund_refused', detail: refund.message, paymentIntentId }).catch(() => false)
    return held('refund_refused', PLAN_CHANGE_WORDS.refundRefused(why, change.started.amount, paymentIntentId, refund.message), `the refund of ${paymentIntentId} was refused: ${refund.message}`)
  }
  const message = PLAN_CHANGE_WORDS.refundedInFull(why)
  try {
    const failed = await failPlanChange(db, change, by, {
      at: 'finish',
      message,
      paymentIntentId,
      ...(refund.refundId ? { refund: { refundId: refund.refundId, status: refund.status, amountPence: refund.amountPence } } : {}),
      extra: { why, refunded: true },
    })
    if (!failed) return { kind: 'not_open', status: 'ended' }
  } catch (err) {
    return held('refund_unconfirmed', PLAN_CHANGE_WORDS.refundHeld(why), `refunded (${refund.refundId ?? 'already'}), not recorded: ${explain(err)}`)
  }
  return { kind: 'failed', code: 'CONFLICT', reason: 'refunded', message, detail: `${paymentIntentId} refunded${refund.refundId ? ` (${refund.refundId})` : ''}: ${why}` }
}

/** From a charge that succeeded: P2, or the charge given back. The press's and reconcile's one path. The price step is the caller's to send. */
export async function finishUpgrade(db: Db, stripe: StripeClient, change: StartedPlanChange, paymentIntentId: string, by: StepBy, timing: StripeTiming | undefined, how: 'press' | 'reconcile', attempt?: string): Promise<PlanChangeOutcome> {
  let finished: Finished
  try {
    finished = await writeUpgrade(db, change, paymentIntentId, by, how)
  } catch (err) {
    return held('finalise_failed', PLAN_CHANGE_WORDS.paidNotFinished, `P2 failed after ${paymentIntentId}: ${explain(err)}`)
  }
  if (finished.kind === 'no_longer_fits') return refundPlanChange(db, stripe, change, paymentIntentId, PLAN_CHANGE_WORDS.noLongerFits, by, timing, undefined, attempt)
  return finished
}

/** S1, then P2. Never throws for Stripe. */
async function runUpgrade(db: Db, stripe: StripeClient, change: StartedPlanChange, by: StepBy, timing: StripeTiming): Promise<PlanChangeOutcome> {
  const notTaken = async (code: ApiErrorCode, reason: string, message: string, detail: string): Promise<PlanChangeOutcome> => {
    // Nothing was taken, so this is the answer either way: a record that couldn't be ended is reconcile's to end.
    await failPlanChange(db, change, by, { at: 'charge', message }).catch(() => false)
    return { kind: 'failed', code, reason, message, detail }
  }
  const charge = await chargeCard(stripe, change, timing)
  if (charge.outcome === 'definite') return notTaken(charge.reason === 'payment_needs_authentication' ? 'PAYMENT_NEEDS_AUTHENTICATION' : charge.reason === 'not_sent' ? 'CONFLICT' : 'PAYMENT_FAILED', charge.reason, charge.message, charge.detail)
  if (charge.outcome === 'unknown') return held('payment_unconfirmed', PLAN_CHANGE_WORDS.held, charge.detail)
  const { paymentIntent } = charge
  if (NOTHING_TAKEN.has(paymentIntent.status)) return notTaken('PAYMENT_FAILED', 'payment_failed', PLAN_CHANGE_WORDS.declined(PLAN_CHANGE_WORDS.notCompleted(paymentIntent.status)), `${paymentIntent.id} ${paymentIntent.status}`)
  if (paymentIntent.status !== 'succeeded') return held('payment_unconfirmed', PLAN_CHANGE_WORDS.held, `${paymentIntent.id} is ${paymentIntent.status}`)
  await db.query(RECORD_INTENT_SQL, [change.id, paymentIntent.id]).catch(() => undefined)
  if (!planPaymentMatches(paymentIntent, change.started)) return held('amount_mismatch', PLAN_CHANGE_WORDS.held, `${paymentIntent.id}: ${paymentIntent.amount_received} ${paymentIntent.currency} taken, ${pence(change.started.amount)} gbp asked`)
  return finishUpgrade(db, stripe, change, paymentIntent.id, by, timing, 'press')
}

async function upgrade(db: Db, membershipId: string, input: PlanChangeInput, before: Decided, seen: StripeSeen, options: PlanChangeOptions, by: StepBy, stripe: () => StripeClient): Promise<PlanChanged> {
  const { decided, change } = await recordUpgrade(db, membershipId, input, before, seen, options, by, stripe())
  let outcome: PlanChangeOutcome
  try {
    outcome = await runUpgrade(db, stripe(), change, by, stripeTiming(options.startedAt, options.now))
  } catch (err) {
    // Anything unexpected after the record: held, never guessed at.
    outcome = held('unexpected', PLAN_CHANGE_WORDS.held, explain(err))
  }
  if (outcome.kind === 'failed') throw refusal(outcome.code, 'plan_change', outcome.reason, outcome.message, {}, outcome.detail)
  if (outcome.kind === 'not_open') throw refusal('CONFLICT', 'plan_change', 'ended_elsewhere', PLAN_CHANGE_WORDS.endedElsewhere, {}, outcome.status)
  if (outcome.kind === 'held') {
    if (outcome.reason !== 'refund_refused') await mark(db, change, by, 'held', { reason: outcome.reason, detail: outcome.detail }).catch(() => false)
    throw refusal('PAYMENT_UNCONFIRMED', 'plan_change', outcome.reason, outcome.message, { held: { changeId: change.id } }, outcome.detail)
  }
  const sent = await sendPrice(db, stripe, outcome.left, by, stripeTiming(options.startedAt, options.now))
  // What is left was counted under P2's locks, not the press's: a booking may have been made between the two.
  const done = await readPlanChange(db, change.id).catch(() => null)
  return { output: outputOf(decided, change.id, sent, done ? { sessions: done.sessionsAfter, addons: done.addonsAfter } : undefined), orderId: outcome.orderId, emails: outcome.emails }
}

// --- The press

/** A plan changed, or its change scheduled. Throws the refusal, in staff's words; `confirming` on the answer when Stripe is still to follow. */
export async function changePlan(db: Db, membershipId: string, input: PlanChangeInput, options: PlanChangeOptions): Promise<PlanChanged> {
  if (options.actor.channel === 'staff' && !options.actor.canIssueRefunds) throw refuse('plan_change', 'permission_denied')
  const by: StepBy = { actor: { type: options.actor.channel, id: options.actor.id }, requestId: options.requestId }
  let client: StripeClient | undefined
  const stripe = (): StripeClient => (client ??= options.stripe())

  const before = await decide(db, membershipId, input, options)
  const figures: PlanChangeFigures = before.change.figures
  const seen = await readStripe(before.facts, { priceId: before.change.priceId, price: figures.price, billing: figures.billing }, 'plan_change', options, stripe)
  if (figures.kind === 'renewal') return schedule(db, membershipId, input, before, seen, options, by, stripe)
  if (seen && Number(figures.amount) > 0) return upgrade(db, membershipId, input, before, seen, options, by, stripe)
  return changeNow(db, membershipId, input, before, seen, options, by, stripe)
}

// --- Reconcile, the stuck list and the manual close

/** Changes still `charging` past the window (`$1` minutes), oldest first. */
export const PLAN_CHANGES_DUE_SQL = `SELECT id FROM membership_plan_changes WHERE status = 'charging' AND created_at < now() - make_interval(mins => $1::int) ORDER BY created_at, id`

/** The same for the stuck list, each with reconcile's last row. `$2`: one change, or null. */
export const PLAN_CHANGES_LISTED_SQL = `
SELECT c.id, c.membership_id, c.amount::text AS amount, c.stripe_payment_intent_id, c.created_at, tp.name AS to_plan, cu.id AS customer_id, cu.first_name, cu.last_name,
       EXISTS (SELECT 1 FROM audit_log a WHERE ${RECORD('started')}) AS started_here, ${REFUND_REFUSED} AS refund_refused,
       (SELECT r.details FROM audit_log r WHERE r.entity_type = '${PLAN_CHANGE_RECONCILE_ENTITY}' AND r.entity_id = c.id::text AND r.action = 'order.reconcile' ORDER BY r.at DESC LIMIT 1) AS last
  FROM membership_plan_changes c
  JOIN membership_plans tp ON tp.id = c.to_plan_id
  JOIN customer_memberships cm ON cm.id = c.membership_id
  JOIN customers cu ON cu.id = cm.customer_id
 WHERE c.status = 'charging' AND c.created_at < now() - make_interval(mins => $1::int) AND ($2::text IS NULL OR c.id::text = $2::text)
 ORDER BY c.created_at, c.id`

export interface ListedPlanChange {
  id: string
  membership_id: string
  amount: string
  stripe_payment_intent_id: string | null
  created_at: Date | string
  to_plan: string
  customer_id: string
  first_name: string
  last_name: string
  started_here: boolean
  refund_refused: boolean
  last: { outcome?: string; reason?: string; detail?: string | null } | null
}

/** What only a person can end: the manual close is offered for these and no other. */
export const PLAN_CHANGE_CLOSE_REASONS: ReadonlySet<string> = new Set(['unexpected_state', 'several_payments', 'amount_mismatch', 'other_mode', 'refund_refused', 'refunded_elsewhere'])

/** Why a held change is listed: what reconcile last left it with, or that it hasn't looked yet. */
export function planChangeListedReason(row: Pick<ListedPlanChange, 'started_here' | 'last' | 'refund_refused'>): string {
  if (!row.started_here) return 'unexpected_state'
  if (row.last?.outcome === 'left' && row.last.reason) return row.last.reason
  return row.refund_refused ? 'refund_refused' : 'waiting'
}

export type ClosedPlanChange = { closed: true; message: string } | { closed: false; reason: 'not_listed' | 'still_checking'; message: string }

/** The manual close (Issue refunds, checked by the route): the record failed, with what Stripe last showed. Never sends anything. */
export async function closePlanChange(
  db: Db,
  changeId: string,
  why: string,
  by: StepBy,
  olderThanMinutes: number,
  closeRow?: (found: { membershipId: string; reason: string; detail: string | null; paymentIntentId: string | null }) => AuditEntry
): Promise<ClosedPlanChange> {
  const notListed: ClosedPlanChange = { closed: false, reason: 'not_listed', message: PLAN_CHANGE_CLOSE_WORDS.notListed }
  const [listed] = await db.query<ListedPlanChange>(PLAN_CHANGES_LISTED_SQL, [olderThanMinutes, changeId])
  if (!listed) return notListed
  const reason = planChangeListedReason(listed)
  if (!PLAN_CHANGE_CLOSE_REASONS.has(reason)) return { closed: false, reason: 'still_checking', message: PLAN_CHANGE_CLOSE_WORDS.stillChecking }
  const change = await readPlanChange(db, changeId)
  if (change?.status !== 'charging') return notListed
  const found = { reason, detail: listed.last?.detail ?? null, paymentIntentId: listed.stripe_payment_intent_id }
  const failed = await failPlanChange(db, change, by, {
    at: 'close',
    message: `Closed by hand: ${why}`,
    paymentIntentId: found.paymentIntentId,
    extra: { why, found },
    ...(closeRow ? { also: [closeRow({ membershipId: listed.membership_id, ...found })] } : {}),
  })
  if (!failed) return notListed
  const shown = [reason, found.detail, found.paymentIntentId ? `payment ${found.paymentIntentId}` : null].filter((part): part is string => typeof part === 'string' && part !== '').join('; ')
  return { closed: true, message: PLAN_CHANGE_CLOSE_WORDS.closed(shown) }
}
