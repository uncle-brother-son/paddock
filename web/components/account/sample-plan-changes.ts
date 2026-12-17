import type { CustomerMembership, CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { PlanChangeFigures, PlanChangeOption, PlanChangeOutput, PlanChangeQuote } from '@/contracts/plan-change'
import type { AccountWrite } from '@/lib/account/writes'

import { ACTIVE, UNLIMITED, WAITING_FOR_CARD, WAITING_PAYMENT_DUE } from './sample-memberships'
import { refused } from './sample-writes'

// W96: Change plan as the Worker answers it (contracts/plan-change.ts), with the live plans' names and prices and the words of
// server/rules/customer/plan-change-words.ts. The memberships are the samples' (sample-memberships.ts), on Foal - Core, paid on
// the 12th; today is 2 November 2026 (10 of the month's 31 days left).

const FOAL_CORE = '00000000-0000-4000-8000-0000000000a1'
const YEARLING_CORE = '00000000-0000-4000-8000-0000000000a2'
const CHAMPION_CORE = '00000000-0000-4000-8000-0000000000a3'
const FOAL_ALL = '00000000-0000-4000-8000-0000000000b1'
const YEARLING_ALL = '00000000-0000-4000-8000-0000000000b2'
const CHAMPION_ALL = '00000000-0000-4000-8000-0000000000b3'
export const CHANGE_ID = '00000000-0000-4000-8000-0000000000c1'

const pounds = (whole: number): string => `${whole}.00`

type Plan = Omit<PlanChangeOption, 'options'> & { monthly: number; yearly: number }
const PLANS: readonly Plan[] = [
  { planId: FOAL_CORE, name: 'Foal - Core', level: 'core', sessions: 4, unlimited: false, addons: 1, monthly: 45, yearly: 490 },
  { planId: FOAL_ALL, name: 'Foal - All-Access', level: 'all_access', sessions: 4, unlimited: false, addons: 1, monthly: 59, yearly: 630 },
  { planId: YEARLING_CORE, name: 'Yearling - Core', level: 'core', sessions: 8, unlimited: false, addons: 2, monthly: 79, yearly: 850 },
  { planId: YEARLING_ALL, name: 'Yearling - All-Access', level: 'all_access', sessions: 8, unlimited: false, addons: 2, monthly: 105, yearly: 1100 },
  { planId: CHAMPION_CORE, name: 'Champion - Core', level: 'core', sessions: null, unlimited: true, addons: 4, monthly: 109, yearly: 1100 },
  { planId: CHAMPION_ALL, name: 'Champion - All-Access', level: 'all_access', sessions: null, unlimited: true, addons: 4, monthly: 149, yearly: 1600 },
]
const planOf = (planId: string): Plan => {
  const plan = PLANS.find((one) => one.planId === planId)
  if (!plan) throw new Error(`no sample plan ${planId}`)
  return plan
}
const factsOf = ({ planId, name, level, sessions, unlimited, addons }: Plan) => ({ planId, name, level, sessions, unlimited, addons })

/** The quote asked with no plan, for a member on `planId`. */
function choicesFor(planId: string, billing: 'monthly' | 'yearly', { free = false }: { free?: boolean } = {}): PlanChangeQuote {
  const current = planOf(planId)
  const how = (plan: Plan, at: 'monthly' | 'yearly'): PlanChangeOption['options'][number]['how'] => {
    if (plan.planId === planId && at === billing) return 'current'
    if (at !== billing) return 'renewal'
    if (free) return 'waiting'
    const difference = plan[at] - current[at]
    return difference > 0 ? 'upgrade' : difference === 0 ? 'same_price' : 'renewal'
  }
  const at = billing === 'yearly' ? (['yearly'] as const) : (['monthly', 'yearly'] as const)
  return {
    membershipId: ACTIVE.membershipId,
    current: { ...factsOf(current), billing, price: pounds(current[billing]) },
    beforeFirstPayment: free,
    // As the memberships below: a monthly one joins on 12 March 2027, a yearly one is in it.
    herd: billing === 'yearly' ? { member: true, on: null } : { member: false, on: '2027-03-12' },
    nextPaymentOn: billing === 'yearly' ? '2027-02-01' : '2026-11-12',
    card: free ? null : { brand: 'visa', last4: '1234' },
    scheduled: null,
    plans: PLANS.map((plan) => ({ ...factsOf(plan), options: at.map((one) => ({ billing: one, price: pounds(plan[one]), how: how(plan, one) })) })),
    change: null,
    blocked: null,
  }
}

const FOAL_CHOICES = choicesFor(FOAL_CORE, 'monthly')
export const PLAN_CHOICES = FOAL_CHOICES
export const PLAN_CHOICES_YEARLY = choicesFor(CHAMPION_ALL, 'yearly')
export const PLAN_CHOICES_FROM_ALL_ACCESS = choicesFor(YEARLING_ALL, 'monthly')
export const PLAN_CHOICES_WAITING = choicesFor(FOAL_CORE, 'monthly', { free: true })

const changeTo = (planId: string, rest: Omit<PlanChangeFigures, 'planId' | 'name' | 'level' | 'sessions' | 'unlimited' | 'addons' | 'price'>): PlanChangeFigures => {
  const plan = planOf(planId)
  return { ...factsOf(plan), price: pounds(plan[rest.billing]), ...rest }
}
const NOW = { billing: 'monthly', effectiveOn: '2026-11-02', nextPaymentOn: '2026-11-12', creditsUntil: '2026-11-12', peakStops: false, joinsHerd: false, replaces: null } as const
const LATER = { kind: 'renewal', amount: '0.00', effectiveOn: '2026-11-12', nextPaymentOn: '2026-11-12', sessionsLeft: null, addonsLeft: null, creditsUntil: null, peakStops: false, joinsHerd: false, replaces: null } as const

/** Dearer: £45 to £105 with 10 of 31 days left is £19.35; 2 of 4 sessions used, so 6 of 8 left. */
export const UPGRADE_QUOTE: PlanChangeQuote = { ...FOAL_CHOICES, change: changeTo(YEARLING_ALL, { ...NOW, kind: 'upgrade', amount: '19.35', sessionsLeft: 6, addonsLeft: 2 }) }
/** The same with no card saved. */
export const UPGRADE_NO_CARD_QUOTE: PlanChangeQuote = { ...UPGRADE_QUOTE, card: null, blocked: { reason: 'no_saved_card', message: 'Add a card first. We’ll take the difference from it.' } }
/** Dearer but a lower level (Wayne's second answer): All-Access to Core, so Peak stops at once. */
export const UPGRADE_TO_CORE_QUOTE: PlanChangeQuote = {
  ...PLAN_CHOICES_FROM_ALL_ACCESS,
  change: changeTo(CHAMPION_CORE, { ...NOW, kind: 'upgrade', amount: '1.29', sessionsLeft: null, addonsLeft: 4, peakStops: true }),
}
/** Cheaper: from the renewal. */
export const DOWNGRADE_QUOTE: PlanChangeQuote = { ...PLAN_CHOICES_FROM_ALL_ACCESS, change: changeTo(FOAL_CORE, { ...LATER, billing: 'monthly', peakStops: true }) }
/** Monthly to yearly: from the renewal, in the Herd that day; in the place of a change already chosen. */
export const TO_YEARLY_QUOTE: PlanChangeQuote = { ...FOAL_CHOICES, change: changeTo(YEARLING_CORE, { ...LATER, billing: 'yearly', joinsHerd: true, replaces: 'Foal - All-Access' }) }
/** A member from Wix: now and free, and their first payment here is the new plan's. */
export const WAITING_QUOTE: PlanChangeQuote = { ...PLAN_CHOICES_WAITING, change: changeTo(CHAMPION_ALL, { ...NOW, kind: 'waiting', amount: '0.00', sessionsLeft: null, addonsLeft: 4 }) }
export const PLAN_BLOCKED_QUOTE: PlanChangeQuote = { ...FOAL_CHOICES, blocked: { reason: 'renewal_due_today', message: 'Your membership renews today. Please try again tomorrow.' } }

const doneOf = (quote: PlanChangeQuote): PlanChangeOutput => {
  const change = quote.change
  if (!change) throw new Error('a quote with no change')
  const { kind, planId, name, billing, price, amount, effectiveOn, nextPaymentOn, sessionsLeft, unlimited, addonsLeft, creditsUntil } = change
  return { membershipId: quote.membershipId, changeId: CHANGE_ID, kind, planId, name, billing, price, amountCharged: amount, effectiveOn, nextPaymentOn, sessionsLeft, unlimited, addonsLeft, creditsUntil, confirming: null }
}
export const UPGRADED = doneOf(UPGRADE_QUOTE)
export const SCHEDULED = doneOf(DOWNGRADE_QUOTE)
export const WAITING_CHANGED = doneOf(WAITING_QUOTE)

/** Refusals, in the Worker's words. */
export const PLAN_CARD_DECLINED = refused('Your card was declined. Nothing has been taken and your plan hasn’t changed. Please try again, or use another card.', 'payment_failed')
export const PLAN_UNCONFIRMED = refused('We’re still confirming this payment. Please don’t try again: we’ll either finish the change or refund you.', 'payment_unconfirmed')
export const PLAN_FIGURES_CHANGED: AccountWrite<never> = {
  ...refused('The figures have changed since you opened this. Please check them and confirm again.', 'figures_changed'),
  quote: { ...UPGRADE_QUOTE, change: { ...(UPGRADE_QUOTE.change as PlanChangeFigures), amount: '17.42' } },
}

// --- The memberships that offer it

export const CAN_CHANGE: CustomerMembership = { ...ACTIVE, name: 'Foal - Core', offers: { cancel: true, changePlan: true } }
/** On Yearling - All-Access, 2 of its 8 sessions used: what the upgrade leaves, and where the cheaper change starts from. */
export const ALL_ACCESS_CAN_CHANGE: CustomerMembership = {
  ...CAN_CHANGE,
  name: 'Yearling - All-Access',
  level: 'all_access',
  sessionCredits: ACTIVE.sessionCredits.map((period) => ({ ...period, credits: 8, left: 6 })),
  addOnCredits: { left: 2, of: 2 },
  nextPayment: { amount: '105.00', on: '2026-11-12' },
}
/** With a change to Foal - Core still to come: the next payment is already its price. */
export const CHANGE_SCHEDULED: CustomerMembership = {
  ...ALL_ACCESS_CAN_CHANGE,
  nextPayment: { amount: '45.00', on: '2026-11-12' },
  scheduledPlan: { changeId: CHANGE_ID, planId: FOAL_CORE, name: 'Foal - Core', billing: 'monthly', price: '45.00', on: '2026-11-12' },
}
export const WAITING_CAN_CHANGE: CustomerMembership = { ...WAITING_FOR_CARD, name: 'Foal - Core', offers: { cancel: true, changePlan: true } }
/** Past its payment day with no card, and to change to yearly with the first payment. */
export const WAITING_DUE_SCHEDULED: CustomerMembership = {
  ...WAITING_PAYMENT_DUE,
  name: 'Foal - Core',
  offers: { cancel: false, changePlan: true },
  scheduledPlan: { changeId: CHANGE_ID, planId: FOAL_CORE, name: 'Foal - Core', billing: 'yearly', price: '490.00', on: '2026-11-12' },
}

export const ONE_CAN_CHANGE: CustomerMembershipsOutput = { memberships: [CAN_CHANGE] }
export const ONE_ALL_ACCESS: CustomerMembershipsOutput = { memberships: [ALL_ACCESS_CAN_CHANGE] }
export const ONE_CHANGE_SCHEDULED: CustomerMembershipsOutput = { memberships: [CHANGE_SCHEDULED] }
export const ONE_WAITING_CAN_CHANGE: CustomerMembershipsOutput = { memberships: [WAITING_CAN_CHANGE] }
export const ONE_YEARLY_CAN_CHANGE: CustomerMembershipsOutput = { memberships: [{ ...UNLIMITED, offers: { cancel: true, changePlan: true } }] }
