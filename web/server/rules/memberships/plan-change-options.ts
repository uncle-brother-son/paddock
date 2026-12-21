// Brief W96 (Wayne's WQ278 to WQ284 and WQ366, and his answers of 17 Dec 2026): what a member can change their plan to, and
// what each change would do. The screens' quote, and the press's own sums (plan-change.ts works them out again under its
// locks), are this one piece of code, so the figures shown and the figures charged can't differ.
//
// Which kind a change is:
//   the same billing, dearer        now, the difference for the days left charged to the saved card (`upgrade`)
//   the same billing, the same price  now, nothing to pay (`same_price`)
//   the same billing, cheaper       from the renewal (`renewal`)
//   monthly to yearly               from the renewal, whatever the plan (`renewal`). Yearly to monthly isn't offered.
//   no payment taken here yet       now and free, dearer or cheaper (`waiting`): a member from Wix waiting for a card, or with
//                                   one saved and the first payment still to come. Its first payment is then the new plan's.
//                                   Monthly to yearly still waits for that payment.
//
// The difference: (new price - old price) x days left / days in the period, rounded once, to the penny. Days are London dates,
// from today to the renewal; the period is the month (or year) ending on it. £45 to £105 with 10 of 30 days left is £20.00.
// After a payment date change the days left can be more than the period's: the member has paid for them at the old price, so
// they are charged for. Under 30p, the least Stripe takes, nothing is charged.
//
// The credits are the database's own sum (membership_plan_change_figures, migration 056), which the change itself uses too.
import 'server-only'
import type { PlanBilling, PlanChangeFigures, PlanChangeKind, PlanChangeOption, PlanChangeQuote, ScheduledPlanChange } from '@/contracts'
import type { Queryable } from '@/server/db'
import { CREATE_FAILED_SQL } from '@/server/rules/catalog/plan-stripe'
import { UNPAID_ORDER_SQL } from '@/server/rules/customer/sign-in'
import { pence } from '@/server/rules/orders/collect-saved-card'
import { addMonthsToIsoDate } from '@/server/rules/time/london-time'
import { HERD_FROM_SQL } from './herd-from-sql'
import { stepStillBeingSent } from './left'
import type { PlanChangeRefusalReason } from './plan-change-words'
import { BEFORE_FIRST_PAYMENT_SQL, CARD_BEING_SET_UP_SQL, WAITING_SQL } from './waiting-sql'

/** The least Stripe takes on a card in pounds. */
export const LEAST_CHARGE_PENCE = 30

const DAY_MS = 86_400_000
/** Whole days from one London date to another, on the date digits (no clock change can add or lose one). */
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

export interface Difference {
  amountPence: number
  daysLeft: number
  daysInPeriod: number
}

/** What an upgrade costs today (this file's top). Prices in pence. */
export function differenceFor(from: { oldPence: number; newPence: number; today: string; renewal: string; billing: PlanBilling }): Difference {
  const daysInPeriod = daysBetween(addMonthsToIsoDate(from.renewal, from.billing === 'yearly' ? -12 : -1), from.renewal)
  const daysLeft = daysBetween(from.today, from.renewal)
  const exact = Math.round(((from.newPence - from.oldPence) * daysLeft) / daysInPeriod)
  return { amountPence: exact < LEAST_CHARGE_PENCE ? 0 : exact, daysLeft, daysInPeriod }
}

// --- What is read

export interface PlanChangeFacts {
  id: string
  customer_id: string
  plan_id: string
  billing: PlanBilling
  subscription_status: string | null
  stripe_subscription_id: string | null
  next_renewal_date: string | null
  cancel_effective_date: string | null
  today: string
  is_herd: boolean
  herd_override: boolean | null
  /** The day it joins the Herd by the rule. */
  herd_from: string | null
  waiting: boolean
  card_being_set_up: boolean
  /** No payment has been taken here yet: waiting, or with a subscription whose first payment is still to come. */
  before_first_payment: boolean
  held_unpaid: boolean
  payment_date_changing: boolean
  /** A change of plan is being charged for. */
  plan_changing: boolean
  plan_name: string
  plan_level: string | null
  plan_active: boolean
  /** W143b: the plan has a Sanity page (a staff plan has none): the website changes only such a plan. */
  plan_on_website: boolean
  is_unlimited: boolean
  sessions_included: number | null
  addons_included: number | null
  /** The plan's price for the membership's billing (money text), and its id in Stripe. */
  price: string | null
  price_id: string | null
  stripe_customer_id: string | null
  saved_payment_method_id: string | null
  saved_card_brand: string | null
  saved_card_last4: string | null
  scheduled_id: string | null
  scheduled_plan_id: string | null
  scheduled_name: string | null
  scheduled_billing: PlanBilling | null
  scheduled_price: string | null
  scheduled_on: string | null
}

/** What `membershipRefusal` asks of the membership (`cm`), each as SQL: the quote's facts and the staff's lists read them alike. */
const STANDING = {
  subscription_status: 'cm.subscription_status',
  stripe_subscription_id: "NULLIF(cm.stripe_subscription_id, '')",
  next_renewal_date: 'cm.next_renewal_date::text',
  cancel_effective_date: 'cm.cancel_effective_date::text',
  today: "(now() AT TIME ZONE 'Europe/London')::date::text",
  waiting: WAITING_SQL('cm'),
  card_being_set_up: CARD_BEING_SET_UP_SQL('cm'),
  held_unpaid: `EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id WHERE l.id = cm.order_line_item_id AND ${UNPAID_ORDER_SQL})`,
  payment_date_changing: "EXISTS (SELECT 1 FROM membership_payment_date_changes p WHERE p.membership_id = cm.id AND p.status = 'pending')",
  plan_changing: "EXISTS (SELECT 1 FROM membership_plan_changes pc WHERE pc.membership_id = cm.id AND pc.status = 'charging')",
} as const
export type StandingFacts = Pick<PlanChangeFacts, keyof typeof STANDING>
/** Those facts of `cm`, as one JSON column (memberships/list.ts). */
export const STANDING_FACTS_SQL = `json_build_object(${Object.entries(STANDING)
  .map(([name, sql]) => `'${name}', ${sql}`)
  .join(', ')})`

const PRICE_OF = (plan: string, billing: string): string => `(CASE WHEN ${billing} = 'yearly' THEN ${plan}.price_yearly ELSE ${plan}.price_monthly END)::numeric(10,2)::text`
/** A membership with no billing recorded is monthly (W40). */
const FACTS_SQL = `
SELECT cm.id, cm.customer_id, cm.plan_id, CASE WHEN cm.billing_frequency = 'yearly' THEN 'yearly' ELSE 'monthly' END AS billing,
       ${Object.entries(STANDING)
         .map(([name, sql]) => `${sql} AS ${name}`)
         .join(', ')},
       cm.is_herd, cm.herd_override, ${HERD_FROM_SQL('cm')}::text AS herd_from, ${BEFORE_FIRST_PAYMENT_SQL('cm')} AS before_first_payment,
       mp.name AS plan_name, mp.level AS plan_level, mp.active AS plan_active, (mp.sanity_plan_id IS NOT NULL) AS plan_on_website, mp.is_unlimited, mp.sessions_included, mp.addons_included,
       ${PRICE_OF('mp', 'cm.billing_frequency')} AS price,
       CASE WHEN cm.billing_frequency = 'yearly' THEN mp.stripe_price_id_yearly ELSE mp.stripe_price_id END AS price_id,
       c.stripe_customer_id, c.saved_payment_method_id, c.saved_card_brand, c.saved_card_last4,
       s.id AS scheduled_id, s.to_plan_id AS scheduled_plan_id, sp.name AS scheduled_name, s.to_billing AS scheduled_billing,
       ${PRICE_OF('sp', 's.to_billing')} AS scheduled_price, s.effective_date::text AS scheduled_on
  FROM customer_memberships cm
  JOIN customers c ON c.id = cm.customer_id
  JOIN membership_plans mp ON mp.id = cm.plan_id
  LEFT JOIN membership_plan_changes s ON s.membership_id = cm.id AND s.status = 'scheduled'
  LEFT JOIN membership_plans sp ON sp.id = s.to_plan_id
 WHERE cm.id = $1::uuid`

export async function readPlanChangeFacts(q: Queryable, membershipId: string): Promise<PlanChangeFacts | null> {
  return (await q.query<PlanChangeFacts>(FACTS_SQL, [membershipId]))[0] ?? null
}

export interface PlanOnSale {
  id: string
  name: string
  level: string | null
  is_unlimited: boolean
  sessions_included: number | null
  addons_included: number | null
  price_monthly: string | null
  price_yearly: string | null
  stripe_price_id: string | null
  stripe_price_id_yearly: string | null
}

/** Plans on sale and set up in Stripe, as New Order sells them, cheapest first. `$1`: only those the website shows (with a Sanity page). */
const ON_SALE_SQL = `
SELECT mp.id, mp.name, mp.level, mp.is_unlimited, mp.sessions_included, mp.addons_included, mp.price_monthly::numeric(10,2)::text AS price_monthly,
       mp.price_yearly::numeric(10,2)::text AS price_yearly, mp.stripe_price_id, mp.stripe_price_id_yearly
  FROM membership_plans mp
 WHERE mp.active = true AND mp.stripe_product_id IS NOT NULL AND NOT ${CREATE_FAILED_SQL} AND (NOT $1::boolean OR mp.sanity_plan_id IS NOT NULL)
 ORDER BY COALESCE(mp.price_monthly, mp.price_yearly), mp.name`

export const plansOnSale = (q: Queryable, channel: 'staff' | 'customer'): Promise<PlanOnSale[]> => q.query<PlanOnSale>(ON_SALE_SQL, [channel === 'customer'])

const priceOf = (plan: PlanOnSale, billing: PlanBilling): { price: string; priceId: string } | null => {
  const [price, priceId] = billing === 'yearly' ? [plan.price_yearly, plan.stripe_price_id_yearly] : [plan.price_monthly, plan.stripe_price_id]
  return price !== null && priceId ? { price, priceId } : null
}

const levelOf = (level: string | null): PlanChangeOption['level'] => (level === 'core' || level === 'all_access' ? level : null)
const planFacts = (plan: { id: string; name: string; level: string | null; is_unlimited: boolean; sessions_included: number | null; addons_included: number | null }) => ({
  planId: plan.id,
  name: plan.name,
  level: levelOf(plan.level),
  sessions: plan.is_unlimited ? null : (plan.sessions_included ?? 0),
  unlimited: plan.is_unlimited,
  addons: plan.addons_included ?? 0,
})

/** Which kind moving to a plan at `newPrice` would be (this file's top); null for yearly to monthly, or from a plan with no price. */
function kindOf(facts: PlanChangeFacts, billing: PlanBilling, newPrice: string): PlanChangeKind | null {
  if (billing !== facts.billing) return billing === 'yearly' ? 'renewal' : null
  if (facts.before_first_payment) return 'waiting'
  if (facts.price === null) return null
  const difference = pence(Number(newPrice)) - pence(Number(facts.price))
  return difference > 0 ? 'upgrade' : difference === 0 ? 'same_price' : 'renewal'
}

// --- Why not

/**
 * What stops any change of this membership now, as far as its own row says. A member from Wix waiting for a card can change for
 * as long as the membership runs, its payment date gone by or not (Wayne's fourth answer).
 */
export function membershipRefusal(facts: StandingFacts): PlanChangeRefusalReason | null {
  if (facts.held_unpaid) return 'held_unpaid'
  if (!facts.waiting && facts.subscription_status === 'past_due') return 'payment_failing'
  if (!facts.waiting && facts.subscription_status !== 'active') return 'not_active'
  if (facts.cancel_effective_date !== null) return facts.cancel_effective_date < facts.today ? 'not_active' : 'cancel_scheduled'
  if (facts.payment_date_changing) return 'payment_date_changing'
  if (facts.plan_changing) return 'plan_changing'
  if (facts.card_being_set_up) return 'card_being_set_up'
  if (facts.next_renewal_date === null) return 'no_renewal_date'
  if (facts.waiting) return null
  if (facts.next_renewal_date <= facts.today) return 'renewal_due_today'
  if (!facts.stripe_subscription_id) return 'no_subscription'
  return null
}

/** The same, and whether the last change to it is still being sent to Stripe. */
export async function standingRefusal(q: Queryable, facts: PlanChangeFacts): Promise<PlanChangeRefusalReason | null> {
  const refused = membershipRefusal(facts)
  if (refused || facts.waiting || !facts.stripe_subscription_id) return refused
  for (const kind of ['price', 'cancel_at'] as const) if (await stepStillBeingSent(q, facts.stripe_subscription_id, kind)) return 'still_sending'
  return null
}

// --- One change, worked out

export interface PlanChangeTarget {
  planId: string
  billing: PlanBilling
}

/** A change as the press needs it: the figures shown, and what only the Worker sees. */
export interface WorkedOut {
  figures: PlanChangeFigures
  plan: PlanOnSale
  priceId: string
  difference: Difference | null
}

interface CreditFiguresRow {
  period_until: string | null
  used: number | null
  unlimited_after: boolean
  allocated_after: number | null
  addons_after: number
}
const CREDITS_SQL = `
SELECT (f.period_end + 1)::text AS period_until, f.used::int AS used, f.unlimited_after, f.allocated_after, f.addons_after
  FROM public.membership_plan_change_figures($1::uuid, $2::uuid) f`

/**
 * What the change asked for would do now, or why not. The caller has already asked `standingRefusal`. An upgrade with no saved
 * card is worked out all the same: the screen shows the figure beside Update card.
 */
export async function workOut(q: Queryable, facts: PlanChangeFacts, plans: readonly PlanOnSale[], target: PlanChangeTarget): Promise<{ refused: PlanChangeRefusalReason; change?: WorkedOut } | { refused: null; change: WorkedOut }> {
  if (target.planId === facts.plan_id && target.billing === facts.billing) return { refused: 'same_plan' }
  if (target.planId === facts.scheduled_plan_id && target.billing === facts.scheduled_billing) return { refused: 'already_scheduled' }
  if (facts.billing === 'yearly' && target.billing === 'monthly') return { refused: 'yearly_to_monthly' }
  const plan = plans.find((one) => one.id === target.planId)
  const at = plan ? priceOf(plan, target.billing) : null
  const kind = at ? kindOf(facts, target.billing, at.price) : null
  const renewal = facts.next_renewal_date
  if (!plan || !at || !kind || renewal === null) return { refused: 'plan_unavailable' }

  const now = kind !== 'renewal'
  const credits = now ? (await q.query<CreditFiguresRow>(CREDITS_SQL, [facts.id, plan.id]))[0] : undefined
  if (now && !credits) throw new Error(`The credits of membership ${facts.id} on plan ${plan.id} couldn't be worked out.`)
  const difference =
    kind === 'upgrade' ? differenceFor({ oldPence: pence(Number(facts.price)), newPence: pence(Number(at.price)), today: facts.today, renewal, billing: facts.billing }) : null
  const amountPence = difference?.amountPence ?? 0
  const running = credits !== undefined && credits.period_until !== null
  const change: WorkedOut = {
    plan,
    priceId: at.priceId,
    difference,
    figures: {
      ...planFacts(plan),
      billing: target.billing,
      kind,
      price: at.price,
      amount: (amountPence / 100).toFixed(2),
      effectiveOn: now ? facts.today : renewal,
      nextPaymentOn: renewal,
      sessionsLeft: running && !credits.unlimited_after ? Math.max((credits.allocated_after ?? 0) - (credits.used ?? 0), 0) : null,
      addonsLeft: credits ? credits.addons_after : null,
      creditsUntil: credits?.period_until ?? null,
      peakStops: facts.plan_level === 'all_access' && plan.level === 'core',
      joinsHerd: target.billing === 'yearly' && facts.billing === 'monthly' && !facts.is_herd && facts.herd_override === null,
      replaces: facts.scheduled_name,
    },
  }
  if (amountPence > 0 && (!facts.stripe_customer_id || !facts.saved_payment_method_id)) return { refused: 'no_saved_card', change }
  return { refused: null, change }
}

// --- The quote

export const scheduledOf = (facts: PlanChangeFacts): ScheduledPlanChange | null =>
  facts.scheduled_id && facts.scheduled_plan_id && facts.scheduled_name && facts.scheduled_billing && facts.scheduled_on
    ? { changeId: facts.scheduled_id, planId: facts.scheduled_plan_id, name: facts.scheduled_name, billing: facts.scheduled_billing, price: facts.scheduled_price, on: facts.scheduled_on }
    : null

const optionsOf = (facts: PlanChangeFacts, plans: readonly PlanOnSale[]): PlanChangeOption[] =>
  plans.flatMap((plan) => {
    const options = (['monthly', 'yearly'] as const).flatMap((billing): PlanChangeOption['options'] => {
      const at = priceOf(plan, billing)
      if (!at) return []
      if (plan.id === facts.plan_id && billing === facts.billing) return [{ billing, price: at.price, how: 'current' }]
      if (plan.id === facts.scheduled_plan_id && billing === facts.scheduled_billing) return [{ billing, price: at.price, how: 'scheduled' }]
      const how = kindOf(facts, billing, at.price)
      return how ? [{ billing, price: at.price, how }] : []
    })
    return options.length > 0 ? [{ ...planFacts(plan), options }] : []
  })

/** The quote of these facts, its refusals worded by the channel (`words`). Only reads. */
export async function quoteOf(q: Queryable, facts: PlanChangeFacts, plans: readonly PlanOnSale[], target: PlanChangeTarget | null, words: (reason: PlanChangeRefusalReason) => string): Promise<PlanChangeQuote> {
  const standing = await standingRefusal(q, facts)
  const worked = standing || !target ? null : await workOut(q, facts, plans, target)
  const reason = standing ?? worked?.refused ?? null
  return {
    membershipId: facts.id,
    current: { ...planFacts({ id: facts.plan_id, name: facts.plan_name, level: facts.plan_level, is_unlimited: facts.is_unlimited, sessions_included: facts.sessions_included, addons_included: facts.addons_included }), billing: facts.billing, price: facts.price },
    beforeFirstPayment: facts.before_first_payment,
    // As the Membership page says it (customer/account-memberships.ts): no day when the club keeps it out by hand.
    herd: { member: facts.is_herd, on: !facts.is_herd && facts.herd_override === null ? facts.herd_from : null },
    nextPaymentOn: facts.next_renewal_date,
    card: facts.stripe_customer_id && facts.saved_payment_method_id ? { brand: facts.saved_card_brand, last4: facts.saved_card_last4 } : null,
    scheduled: scheduledOf(facts),
    plans: optionsOf(facts, plans),
    change: worked?.change?.figures ?? null,
    blocked: reason ? { reason, message: words(reason) } : null,
  }
}
