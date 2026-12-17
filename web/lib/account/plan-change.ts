import type { CustomerMembership } from '@/contracts/customer-account'
import { planChangeQuoteSchema, type PlanBilling, type PlanChangeFigures, type PlanChangeInput, type PlanChangeOutput, type PlanChangeQuote, type PlanChangeUndoOutput, type ScheduledPlanChange } from '@/contracts/plan-change'
import { dayMonthLine, yearDayLine } from '@/lib/dates'
import { OFFER_WORDS } from '@/lib/memberships/cards'
import { pounds } from '@/lib/shop/money'

import { ACCOUNT_MEMBERSHIP_COPY, ACCOUNT_PLAN_CHANGE_COPY as WORDS } from './words'
import type { AccountWrite, AccountWrites } from './writes'

// W96 (WQ278 to WQ284, WQ366): changing plan online, as the account's Membership page offers it. Change plan opens the
// Change plan popup (PlanChangePopup; not drawn: made from the Cancel membership popup's parts): the plans to choose from,
// then what the one chosen would do, to confirm. Keep current plan, on a card with a change still to come, undoes it at
// once, as Keep my membership does. Words only: which change it is, every price, day and credit is the Worker's
// (server/rules/memberships/plan-change-options.ts), and the figures shown go back with the press as they came (R7).

/** A plan to choose: "Yearling - Core", "8 sessions a month. Off-Peak and Core times", "£79 a month". */
export type PlanChoice = { key: string; planId: string; billing: PlanBilling; name: string; info: string; price: string }

/** The first step: the plan they have, and the others by how they are paid for. Yearly to monthly isn't offered, so `monthly` may be empty. */
export type PlanChoices = { current: string; monthly: PlanChoice[]; yearly: PlanChoice[] }

/** `note`: a line of its own under the row. */
export type PlanChangeRow = { key: string; label: string; value: string; note?: string }

/**
 * The second step: the summary; what stops or changes for the worse (`warning`, shown as the question is); the notes;
 * the button's words; and what the press sends back (`sent`).
 */
export type PlanChangeConfirm = { rows: PlanChangeRow[]; warning: string | null; notes: string[]; button: string; sent: PlanChangeInput; needsCard: string | null }

export type PlanChoicesView = { kind: 'blocked'; words: string } | { kind: 'choose'; choices: PlanChoices }
export type PlanConfirmView = { kind: 'blocked'; words: string } | { kind: 'confirm'; confirm: PlanChangeConfirm }

/** The one refusal that still has its figures: the card to take the difference from is missing. */
const NO_SAVED_CARD = 'no_saved_card'

/** "Foal - Core", or between monthly and yearly, "Foal - Core - Yearly" (the card's own title). */
export const planTitle = (plan: { name: string; billing: PlanBilling }): string => `${plan.name} - ${plan.billing === 'yearly' ? ACCOUNT_MEMBERSHIP_COPY.yearly : ACCOUNT_MEMBERSHIP_COPY.monthly}`

const priceWords = (price: string, billing: PlanBilling): string => WORDS.each[billing](pounds(price))

const coverOf = (level: 'core' | 'all_access' | null): string | null => (level === null ? null : OFFER_WORDS[level === 'core' ? 'core' : 'allAccess'].description)

const infoOf = (plan: { unlimited: boolean; sessions: number | null; level: 'core' | 'all_access' | null }): string =>
  [plan.unlimited || plan.sessions === null ? WORDS.unlimitedSessions : WORDS.sessionsEach(plan.sessions), coverOf(plan.level)].filter((part) => part !== null).join('. ')

/** The first step, of a quote asked with no plan. The plan they have, and one already chosen, aren't choices. */
export function planChoicesView(quote: PlanChangeQuote): PlanChoicesView {
  if (quote.blocked) return { kind: 'blocked', words: quote.blocked.message }
  const at = (billing: PlanBilling): PlanChoice[] =>
    quote.plans.flatMap((plan) =>
      plan.options
        .filter((option) => option.billing === billing && option.how !== 'current' && option.how !== 'scheduled')
        .map((option) => ({ key: `${plan.planId}:${billing}`, planId: plan.planId, billing, name: plan.name, info: infoOf(plan), price: priceWords(option.price, billing) }))
    )
  const { current } = quote
  const choices: PlanChoices = {
    current: WORDS.youHave(current.price === null ? planTitle(current) : `${current.name}, ${priceWords(current.price, current.billing)}`),
    monthly: at('monthly'),
    yearly: at('yearly'),
  }
  return choices.monthly.length + choices.yearly.length === 0 ? { kind: 'blocked', words: WORDS.noOthers } : { kind: 'choose', choices }
}

/** The contract's "0.00": nothing. */
const taken = (amount: string): boolean => amount !== '0.00'

/** When it counts from: today, a renewal, or (a member from Wix whose payment day has come) their first payment here. */
const startsOf = (figures: PlanChangeFigures, firstPaymentDue: boolean): string =>
  figures.kind !== 'renewal' ? WORDS.today : firstPaymentDue ? WORDS.withFirstPayment : yearDayLine(figures.effectiveOn)

function rowsOf(quote: PlanChangeQuote, figures: PlanChangeFigures, firstPaymentDue: boolean): PlanChangeRow[] {
  const now = figures.kind !== 'renewal'
  const sessions = figures.unlimited ? ACCOUNT_MEMBERSHIP_COPY.unlimited : figures.sessionsLeft !== null && figures.creditsUntil ? WORDS.leftUntil(figures.sessionsLeft, dayMonthLine(figures.creditsUntil)) : null
  // The card's own line: until they are in the Herd these can't be spent.
  const unlocks = quote.herd.member ? null : quote.herd.on ? ACCOUNT_MEMBERSHIP_COPY.unlockedOn(yearDayLine(quote.herd.on)) : ACCOUNT_MEMBERSHIP_COPY.unlocked
  const next = figures.nextPaymentOn === null ? null : firstPaymentDue ? WORDS.onceCardAdded(pounds(figures.price)) : ACCOUNT_MEMBERSHIP_COPY.paymentOn(pounds(figures.price), yearDayLine(figures.nextPaymentOn))
  return [
    { key: 'plan', label: WORDS.newPlan, value: planTitle(figures) },
    { key: 'starts', label: WORDS.starts, value: startsOf(figures, firstPaymentDue) },
    { key: 'now', label: WORDS.toPayNow, value: taken(figures.amount) ? pounds(figures.amount) : WORDS.nothing },
    ...(now && sessions ? [{ key: 'sessions', label: ACCOUNT_MEMBERSHIP_COPY.sessionCredits, value: sessions }] : []),
    ...(now && figures.addonsLeft !== null && figures.addonsLeft > 0 ? [{ key: 'addons', label: ACCOUNT_MEMBERSHIP_COPY.addOnCredits, value: String(figures.addonsLeft), ...(unlocks ? { note: unlocks } : {}) }] : []),
    ...(next ? [{ key: 'next', label: quote.beforeFirstPayment ? WORDS.firstPayment : ACCOUNT_MEMBERSHIP_COPY.nextPayment, value: next }] : []),
  ]
}

/** All-Access to Core (Wayne, 17 Dec): said before they confirm, dearer or cheaper. */
function warningOf(figures: PlanChangeFigures, firstPaymentDue: boolean): string | null {
  if (!figures.peakStops) return null
  if (figures.kind !== 'renewal') return WORDS.peakStopsNow
  return firstPaymentDue ? WORDS.peakStopsWithFirstPayment : WORDS.peakStopsFrom(dayMonthLine(figures.effectiveOn))
}

function notesOf(quote: PlanChangeQuote, figures: PlanChangeFigures): string[] {
  return [
    ...(taken(figures.amount) ? [WORDS.difference, ...(quote.card ? [WORDS.fromCard(quote.card.last4)] : [])] : []),
    ...(figures.kind === 'renewal' ? [WORDS.untilThen(quote.current.name)] : []),
    ...(figures.joinsHerd ? [WORDS.joinsHerd] : []),
    ...(figures.replaces ? [WORDS.replaces(figures.replaces)] : []),
  ]
}

/** The second step, of a quote asked for one plan. `firstPaymentDue`: a member from Wix whose payment day has come with no card. */
export function planConfirmView(quote: PlanChangeQuote, firstPaymentDue: boolean): PlanConfirmView {
  const figures = quote.change
  const needsCard = quote.blocked?.reason === NO_SAVED_CARD ? quote.blocked.message : null
  if (!figures || (quote.blocked && needsCard === null)) return { kind: 'blocked', words: quote.blocked?.message ?? WORDS.cannotChange }
  const { planId, billing, kind, amount, price, effectiveOn } = figures
  return {
    kind: 'confirm',
    confirm: {
      rows: rowsOf(quote, figures, firstPaymentDue),
      warning: warningOf(figures, firstPaymentDue),
      notes: notesOf(quote, figures),
      button: taken(amount) ? WORDS.payAndChange(pounds(amount)) : kind === 'renewal' ? WORDS.schedule : WORDS.changeNow,
      sent: { planId, billing, confirmed: { kind, amount, price, effectiveOn } },
      needsCard,
    },
  }
}

/** A member from Wix whose payment day has come with no card here: "from your first payment", never a day gone by. */
export const firstPaymentDueOf = (membership: CustomerMembership): boolean => membership.waitingForCard !== undefined && (membership.waitingForCard.due === true || membership.status === 'payment_failed')

// --- The card: the change still to come

/** "Changes to Foal - Core | 27 December 2026" (with how it is paid when that changes too). */
export function scheduledPlanRow(scheduled: ScheduledPlanChange, membership: Pick<CustomerMembership, 'billing'>, firstPaymentDue: boolean): PlanChangeRow {
  return {
    key: 'plan-change',
    label: WORDS.changesTo(scheduled.billing === membership.billing ? scheduled.name : planTitle(scheduled)),
    value: firstPaymentDue ? WORDS.withFirstPayment : yearDayLine(scheduled.on),
  }
}

/** The undo's press (one per membership: its key is never another membership's). */
export const keepPlanPressOf = (membershipId: string): string => `keep-plan:${membershipId}`

// --- The calls

export type PlanChangeCalls = {
  /** The plans (`target` null), or what one would do. A read: no key. */
  quote: (login: string, target: { planId: string; billing: PlanBilling } | null) => Promise<AccountWrite<PlanChangeQuote>>
  change: (login: string, key: string, sent: PlanChangeInput) => Promise<AccountWrite<PlanChangeOutput>>
}

export const planChangeCallsOf = (writes: AccountWrites, membershipId: string): PlanChangeCalls => ({
  quote: (login, target) => writes.planChangeQuote(login, membershipId, target),
  change: (login, key, sent) => writes.planChange(login, key, membershipId, sent),
})

/** Refusals with nothing changed or taken: the figures stay, to press again (a new press: its key has gone). */
export const PLAN_PRESS_AGAIN: ReadonlySet<string> = new Set(['payment_failed', 'payment_needs_authentication', 'try_again', 'not_sent', 'stripe_unread'])
/** Those another card may put right: Update card is offered beside them. */
export const PLAN_OTHER_CARD: ReadonlySet<string> = new Set(['payment_failed', 'payment_needs_authentication'])

/** The quote a press refused for changed figures gives; null when it gave none, or one its contract doesn't take (the popup asks again). */
export function changedPlanQuoteOf(result: AccountWrite<unknown>): PlanChangeQuote | null {
  if (result.kind !== 'refused' || result.quote === undefined) return null
  const quote = planChangeQuoteSchema.safeParse(result.quote)
  return quote.success ? quote.data : null
}

// --- The toasts

const withConfirming = (toast: string, confirming: { message: string } | null): string => (confirming ? WORDS.withConfirming(toast, confirming.message) : toast)

/** "You’re now on Yearling - Core", "Your plan will change to Foal - Core on 27 December 2026". */
export function planChangedToast(done: PlanChangeOutput, firstPaymentDue: boolean): string {
  if (done.kind !== 'renewal') return withConfirming(WORDS.changed(done.name), done.confirming)
  return withConfirming(firstPaymentDue ? WORDS.scheduledFirst(planTitle(done)) : WORDS.scheduled(planTitle(done), yearDayLine(done.effectiveOn)), done.confirming)
}

export const planKeptToast = (done: PlanChangeUndoOutput): string => withConfirming(WORDS.kept, done.confirming)
