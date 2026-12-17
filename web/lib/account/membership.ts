import type { CustomerMembership, CustomerMembershipPaymentFailed, CustomerMembershipPeriod } from '@/contracts/customer-account'
import { dayMonthLine, shortDayMonthLine, whenLine, yearDayLine } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { cardTurnOf, type CardPopupMode, type CardPopupTurn } from './card'
import { firstPaymentDueOf, scheduledPlanRow } from './plan-change'
import type { MembershipPresses } from './presses'
import { ACCOUNT_MEMBERSHIP_COPY as COPY, ACCOUNT_PLAN_CHANGE_COPY } from './words'

// W92c: what the account's Membership page draws (MembershipCard, Figma 1104:19510, and its seven states), made from
// the Worker's read (contracts/customer-account.ts) and nothing else. Words only: every figure and day is the Worker's,
// written the site's one way (`pounds`, the date lines), and nothing is worked out here but which words to use.
//
// W92d: the Dashboard's membership stat and its failed payment say what the card says, with the helpers exported here
// (`membershipTitle`, `membershipTag`, `periodTag`, `membershipAddOnCredits`, `failedPaymentLines`).

/** A line of the card: its name at the left, its value at the right ("Next payment | £45 on 12 November 2026"). */
export type MembershipRowView = { key: string; label: string; value: string }

/**
 * A credit period: its title ("12 Oct - 12 Nov", only when the card shows more than one: Figma's Herd=yes card; with
 * one, its tag sits beside "Session credits", as the Herd=no card), its tag ("2 of 4 left", "Unlimited") and a row for
 * each session its credits paid for ("Used 29 October | Contrast Therapy"), newest first.
 */
export type MembershipPeriodView = { key: string; title: string | null; tag: string; used: MembershipRowView[] }

/**
 * A press the card offers. Drawn: Update card (primary on a failed payment), Cancel membership, Keep my membership,
 * Rejoin (primary, on an ended card). Each but Rejoin waits for its slice (lib/account/presses.ts).
 *
 * W92i: Update card says which popup it opens (`opens`, lib/account/card.ts `cardTurnOf`): Add card when the read names
 * no card for the membership (the W92h report's noticed 5), and, on a failed payment, the one that also offers to pay the
 * renewal (WQ224). WQ228 (W92i2): its words say the same: "Add card" when it opens Add card, "Update card (••••1234)"
 * otherwise (its `kind` stays `update_card`: it is the same press).
 *
 * W96 (not drawn): Change plan, and with a change still to come, Keep current plan (its undo: `changeId`).
 */
export type MembershipActionView =
  | { kind: 'cancel' | 'keep' | 'rejoin' | 'change_plan'; words: string; primary: boolean }
  | { kind: 'keep_plan'; words: string; primary: boolean; changeId: string }
  | { kind: 'update_card'; words: string; primary: boolean; opens: CardPopupTurn }

/**
 * A MembershipCard: its title and StatusTag; under them, the day the credits reset; a failed payment's note (G7); the
 * session credits by period; the add-on credits; the summary's rows; its presses.
 */
export type MembershipCardView = {
  key: string
  state: CustomerMembership['status']
  title: string
  tag: string
  meta: string | null
  /** G7: a failed payment's lines (what wasn't taken, and the next try; the bookings to pay), in order; none otherwise. */
  failedNote: string[]
  periods: MembershipPeriodView[]
  /** W92c2a: `resets`, an unlimited plan's "Resets on 28 December", only when the Worker gives the day. */
  addOnCredits: { tag: string; note: string | null; resets?: string } | null
  rows: MembershipRowView[]
  actions: MembershipActionView[]
}

/** "Your membership"; not drawn, with more than one: "Your memberships". */
export const membershipHeading = (count: number): string => (count > 1 ? COPY.titleMany : COPY.title)

/** "Core - 4 Sessions - Monthly": the plan's name and how it is paid. */
export const membershipTitle = (membership: Pick<CustomerMembership, 'name' | 'billing'>): string => `${membership.name} - ${membership.billing === 'yearly' ? COPY.yearly : COPY.monthly}`

/** The card's StatusTag: "Active", "Payment failed", "Ends 12 November", "Ended"; W111: "Card needed" for one waiting for a card. */
export function membershipTag(membership: CustomerMembership): string {
  if (membership.status === 'ended') return COPY.ended
  if (membership.status === 'payment_failed') return membership.waitingForCard ? COPY.cardNeeded : COPY.paymentFailed
  if (membership.status === 'cancelling' && membership.endsOn) return COPY.ends(dayMonthLine(membership.endsOn))
  return COPY.active
}

/** A credit period's tag: "2 of 4 left", or "Unlimited". */
export const periodTag = (period: CustomerMembershipPeriod): string =>
  period.unlimited || period.credits === null || period.left === null ? COPY.unlimited : COPY.left(period.left, period.credits)

function periodsOf(membership: CustomerMembership): MembershipPeriodView[] {
  const titled = membership.sessionCredits.length > 1
  return membership.sessionCredits.map((period) => ({
    key: period.from,
    title: titled ? COPY.period(shortDayMonthLine(period.from), shortDayMonthLine(period.until)) : null,
    tag: periodTag(period),
    used: period.used.map((use, index) => ({ key: `${use.on}-${index}`, label: COPY.used(dayMonthLine(use.on)), value: use.name })),
  }))
}

/**
 * G7, WQ194: "We couldn’t take £45 on 12 November. We’ll try again on 13 November." and "1 booking needs paying by
 * 10:00 - Monday 14 November." Stripe's next try, or, when it won't try again, that the membership is about to end;
 * nothing of a try when it couldn't be told. "Update your card to keep your membership." only once Update card is built.
 * W92d: the Dashboard's "Membership payment failed" says the first line (its bookings to pay are items of their own).
 * W92e2 (the batch 1 review's 7): the pay-by is a moment (the flag's time plus 72 hours, or the session's start if
 * sooner), and the lapse sweep cancels at it, so it is given with its time, as the Dashboard's items give it.
 * W92i (the W92h report's noticed 2): "Update your card to keep your membership." stays as it is: the popup Update card
 * opens now takes the payment too ("Save card and pay £45"), so updating the card there does keep the membership.
 * WQ230 (W92i3): with no card saved it ends "Add a card to keep your membership." instead. `popup`: the popup the card
 * press beside the note opens (lib/account/card.ts, `cardTurnOf`'s mode), so the note, the button's words (WQ228) and
 * the popup's title never differ.
 */
export function failedPaymentLines(failed: CustomerMembershipPaymentFailed, presses: MembershipPresses, popup: CardPopupMode): string[] {
  // W110b: from Wix with no card here: nothing was tried, so nothing failed. The card it needs, and its last day.
  if (failed.noCardYet) {
    const line = failed.noCardYet.settingUp ? COPY.settingUpCard : COPY.stillNeedCard(failed.noCardYet.by ? yearDayLine(failed.noCardYet.by) : null)
    return failed.bookingsToPay > 0 ? [line, COPY.bookingsToPay(failed.bookingsToPay, failed.payBy ? whenLine(failed.payBy) : null)] : [line]
  }
  const amount = failed.amount ? pounds(failed.amount) : null
  const day = failed.dueOn ? dayMonthLine(failed.dueOn) : null
  const couldnt = amount && day ? COPY.couldntTake(amount, day) : amount ? COPY.couldntTakeAmount(amount) : day ? COPY.couldntTakeOn(day) : COPY.couldntTakePayment
  const next = failed.nextTry.kind === 'on' ? COPY.tryAgainOn(dayMonthLine(failed.nextTry.day)) : failed.nextTry.kind === 'none' ? COPY.lastTry : null
  const toKeep = popup === 'add' ? COPY.addToKeep : COPY.updateToKeep
  const first = [couldnt, next, presses.updateCard ? toKeep : null].filter((part): part is string => part !== null).join(' ')
  if (failed.bookingsToPay <= 0) return [first]
  return [first, COPY.bookingsToPay(failed.bookingsToPay, failed.payBy ? whenLine(failed.payBy) : null)]
}

/** W110: a membership from Wix with no card yet says what it needs and by when, where a failed payment says its own. */
function waitingNote(membership: CustomerMembership): string[] | null {
  if (!membership.waitingForCard) return null
  if (membership.waitingForCard.settingUp) return [COPY.settingUpCard]
  const next = membership.nextPayment
  if (membership.waitingForCard.due) return [COPY.stillNeedCard(null)]
  return membership.paymentFailed || !next ? null : [COPY.waitingForCard(pounds(next.amount), yearDayLine(next.on))]
}

const failedNoteOf = (membership: CustomerMembership, presses: MembershipPresses): string[] =>
  waitingNote(membership) ??
  (membership.paymentFailed ? failedPaymentLines(membership.paymentFailed, presses, cardTurnOf(membership, presses).mode) : [])

/**
 * Add-on credits: a Herd member's "1 of 1 left" (what the plan gives; "3 credits" when it gives none or they hold more)
 * with "Available to spend in your next booking" while any is left; before the Herd, "1 credit" and the day they unlock.
 * Not drawn: while a payment has failed nothing is spendable (a membership gives credit only while it is active:
 * server/rules/credits/credit-options.ts), so the Herd member's note is left off; the credits stay theirs.
 * W92c2 (WQ201): the bonus the club gave beside the month's own, "1 of 1 left + 2 bonus" (not drawn: words for Wayne);
 * with a plan that gives none and none of the month's own held, the bonus alone ("2 bonus credits").
 * W92c2a (the W92c2 review's should-fix 7), not drawn: an unlimited plan's card says when the month's own reset, its
 * own line under them ("Resets on 28 December"), as the Worker gives the day (`resetsOn`).
 */
export function membershipAddOnCredits(membership: CustomerMembership): MembershipCardView['addOnCredits'] {
  const credits = membership.addOnCredits
  const herd = membership.herd
  if (!credits || !herd) return null
  const bonus = credits.bonus ?? 0
  const withBonus = (own: string): string => (bonus > 0 ? COPY.plusBonus(own, bonus) : own)
  const resets = credits.resetsOn ? { resets: COPY.addOnsReset(dayMonthLine(credits.resetsOn)) } : {}
  if (herd.member) {
    const own = credits.of !== null && credits.left <= credits.of ? COPY.left(credits.left, credits.of) : COPY.credits(credits.left)
    const tag = bonus > 0 && credits.of === null && credits.left <= 0 ? COPY.bonusCredits(bonus) : withBonus(own)
    return { tag, note: credits.left + bonus > 0 && membership.status !== 'payment_failed' ? COPY.availableNext : null, ...resets }
  }
  const tag = bonus > 0 && credits.left <= 0 ? COPY.bonusCredits(bonus) : withBonus(COPY.credits(credits.left))
  return { tag, note: herd.on ? COPY.unlockedOn(yearDayLine(herd.on)) : COPY.unlocked, ...resets }
}

function herdWords(herd: NonNullable<CustomerMembership['herd']>): string {
  if (herd.member) return herd.on ? COPY.joinedHerd(yearDayLine(herd.on)) : COPY.inHerd
  return herd.on ? COPY.joinsHerd(yearDayLine(herd.on)) : COPY.notInHerd
}

const isRow = (row: MembershipRowView | null): row is MembershipRowView => row !== null

/**
 * The summary: running, the next payment, the end ("Membership ends": first on the cancelling card, as drawn, where
 * no payment is left; not drawn, after the payment still to come when there is one), the minimum term, the Herd and the
 * first day ("Member since"); ended, the day it ended and the first day ("Member from").
 */
function rowsOf(membership: CustomerMembership): MembershipRowView[] {
  const since = yearDayLine(membership.startedOn)
  if (membership.status === 'ended') {
    const ended: Array<MembershipRowView | null> = [
      membership.endsOn ? { key: 'ended', label: COPY.membershipEnded, value: yearDayLine(membership.endsOn) } : null,
      { key: 'from', label: COPY.memberFrom, value: since },
    ]
    return ended.filter(isRow)
  }
  const next = membership.nextPayment
  const running: Array<MembershipRowView | null> = [
    // W96: the plan it changes to comes before the next payment, which is already that plan's price.
    membership.scheduledPlan ? scheduledPlanRow(membership.scheduledPlan, membership, firstPaymentDueOf(membership)) : null,
    // W110b: one from Wix whose day has come with no card says it is due.
    next ? { key: 'next', label: membership.waitingForCard?.due ? COPY.paymentDue : COPY.nextPayment, value: COPY.paymentOn(pounds(next.amount), yearDayLine(next.on)) } : null,
    membership.endsOn ? { key: 'ends', label: COPY.membershipEnds, value: yearDayLine(membership.endsOn) } : null,
    membership.minimumTerm ? { key: 'term', label: COPY.minimumTerm, value: COPY.months(membership.minimumTerm.months) } : null,
    membership.herd ? { key: 'herd', label: COPY.herdStatus, value: herdWords(membership.herd) } : null,
    { key: 'since', label: COPY.memberSince, value: since },
  ]
  return running.filter(isRow)
}

/**
 * The presses, as drawn, each only once it is built: Update card (primary while a payment has failed) beside Cancel
 * membership, or beside Keep my membership while it is cancelling; Rejoin on the ended card `rejoin` names.
 *
 * W92g: Cancel membership only on an active card. Figma draws it on the failed payment's card too, but W40's rule
 * cancels (and keeps) only an active membership (`not_active` otherwise: server/rules/memberships/cancel.ts), so there it
 * would always be refused: not offered (WQ198: hidden, not inert). Nor is Keep on a cancelling membership whose payment
 * has failed (the read calls it payment failed). W92fg-fixes (the W92g report's noticed 1): and only when the read says
 * W40 would take it (`offers.cancel`): a paused membership, or one with no status, reads as active but offers none.
 */
function actionsOf(membership: CustomerMembership, presses: MembershipPresses, rejoin: boolean): MembershipActionView[] {
  if (membership.status === 'ended') return rejoin ? [{ kind: 'rejoin', words: COPY.rejoin, primary: true }] : []
  const actions: MembershipActionView[] = []
  if (presses.updateCard) {
    const opens = cardTurnOf(membership, presses)
    // WQ228: the button reads what its press opens: "Add card" when no card is saved, "Update card (••••1234)" when one is.
    const words = opens.mode === 'add' ? COPY.addCard : COPY.updateCard(membership.card?.last4 ?? null)
    actions.push({ kind: 'update_card', words, primary: membership.status === 'payment_failed' || membership.waitingForCard?.settingUp === false, opens })
  }
  if (presses.changePlan && membership.offers.changePlan) {
    actions.push({ kind: 'change_plan', words: ACCOUNT_PLAN_CHANGE_COPY.changePlan, primary: false })
    if (membership.scheduledPlan) actions.push({ kind: 'keep_plan', words: ACCOUNT_PLAN_CHANGE_COPY.keepCurrent, primary: false, changeId: membership.scheduledPlan.changeId })
  }
  if (membership.status === 'cancelling') {
    if (presses.keepMembership) actions.push({ kind: 'keep', words: COPY.keepMembership, primary: false })
  } else if (membership.status === 'active' && membership.offers.cancel && presses.cancelMembership) {
    actions.push({ kind: 'cancel', words: COPY.cancelMembership, primary: false })
  }
  return actions
}

export function membershipCard(membership: CustomerMembership, presses: MembershipPresses, rejoin = false): MembershipCardView {
  const ended = membership.status === 'ended'
  return {
    key: membership.membershipId,
    state: membership.status,
    title: membershipTitle(membership),
    tag: membershipTag(membership),
    meta: !ended && membership.creditsResetOn ? COPY.creditsReset(yearDayLine(membership.creditsResetOn)) : null,
    failedNote: failedNoteOf(membership, presses),
    periods: ended ? [] : periodsOf(membership),
    addOnCredits: ended ? null : membershipAddOnCredits(membership),
    rows: rowsOf(membership),
    actions: actionsOf(membership, presses, rejoin),
  }
}

/**
 * Every card, in the Worker's order (running first, then the ended, the latest to end first). Rejoin goes on the
 * latest to end, only when none is running and a page holds the Membership cards (`rejoinAddress`).
 */
export function accountMembershipCards(memberships: CustomerMembership[], presses: MembershipPresses, rejoinAddress: string | null): MembershipCardView[] {
  const running = memberships.some((membership) => membership.status !== 'ended')
  const rejoinOn = !running && rejoinAddress ? (memberships.find((membership) => membership.status === 'ended')?.membershipId ?? null) : null
  return memberships.map((membership) => membershipCard(membership, presses, membership.membershipId === rejoinOn))
}
