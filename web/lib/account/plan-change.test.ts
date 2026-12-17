import { afterEach, describe, expect, it, vi } from 'vitest'

import { ACTIVE, CANCELLING, ENDED, PAYMENT_FAILED } from '@/components/account/sample-memberships'
import {
  CAN_CHANGE,
  CHANGE_ID,
  CHANGE_SCHEDULED,
  DOWNGRADE_QUOTE,
  PLAN_BLOCKED_QUOTE,
  PLAN_CHOICES,
  PLAN_CHOICES_FROM_ALL_ACCESS,
  PLAN_CHOICES_YEARLY,
  PLAN_FIGURES_CHANGED,
  SCHEDULED,
  TO_YEARLY_QUOTE,
  UPGRADE_NO_CARD_QUOTE,
  UPGRADE_QUOTE,
  UPGRADE_TO_CORE_QUOTE,
  UPGRADED,
  WAITING_CAN_CHANGE,
  WAITING_DUE_SCHEDULED,
  WAITING_QUOTE,
} from '@/components/account/sample-plan-changes'
import { customerMembershipSchema } from '@/contracts/customer-account'
import { planChangeInputSchema, planChangeOutputSchema, planChangeQuoteSchema, type PlanChangeQuote } from '@/contracts/plan-change'

import { membershipCard } from './membership'
import { changedPlanQuoteOf, firstPaymentDueOf, keepPlanPressOf, planChangedToast, planChoicesView, planConfirmView, planKeptToast } from './plan-change'
import { MEMBERSHIP_PRESSES } from './presses'
import { ACCOUNT_WRITES } from './writes'

// W96: what the account says about changing plan, from the Worker's quote and answers alone.

const QUOTES = [PLAN_CHOICES, PLAN_CHOICES_YEARLY, PLAN_CHOICES_FROM_ALL_ACCESS, UPGRADE_QUOTE, UPGRADE_NO_CARD_QUOTE, UPGRADE_TO_CORE_QUOTE, DOWNGRADE_QUOTE, TO_YEARLY_QUOTE, WAITING_QUOTE, PLAN_BLOCKED_QUOTE]

const confirmOf = (quote: PlanChangeQuote, due = false) => {
  const view = planConfirmView(quote, due)
  if (view.kind !== 'confirm') throw new Error(view.words)
  const { rows, ...rest } = view.confirm
  return { ...rest, rows: rows.map((row) => [row.label, row.value]) }
}

describe('the samples', () => {
  it('are what the Worker’s contracts allow', () => {
    for (const quote of QUOTES) expect(planChangeQuoteSchema.safeParse(quote).error).toBeUndefined()
    for (const done of [UPGRADED, SCHEDULED]) expect(planChangeOutputSchema.safeParse(done).error).toBeUndefined()
    for (const membership of [CAN_CHANGE, CHANGE_SCHEDULED, WAITING_CAN_CHANGE, WAITING_DUE_SCHEDULED]) expect(customerMembershipSchema.safeParse(membership).error).toBeUndefined()
  })
})

describe('the Membership card', () => {
  const kinds = (membership: Parameters<typeof membershipCard>[0], presses = MEMBERSHIP_PRESSES) => membershipCard(membership, presses).actions.map((action) => action.kind)

  it('Change plan only where the Worker offers it, between Update card and Cancel membership; with a change still to come, Keep current plan beside it', () => {
    expect(kinds(CAN_CHANGE)).toEqual(['update_card', 'change_plan', 'cancel'])
    expect(kinds(CHANGE_SCHEDULED)).toEqual(['update_card', 'change_plan', 'keep_plan', 'cancel'])
    expect(membershipCard(CHANGE_SCHEDULED, MEMBERSHIP_PRESSES).actions.filter((action) => action.kind.includes('plan'))).toEqual([
      { kind: 'change_plan', words: 'Change plan', primary: false },
      { kind: 'keep_plan', words: 'Keep current plan', primary: false, changeId: CHANGE_ID },
    ])
    expect(kinds(WAITING_DUE_SCHEDULED)).toEqual(['update_card', 'change_plan', 'keep_plan'])
    for (const membership of [ACTIVE, PAYMENT_FAILED, CANCELLING, ENDED]) expect(kinds(membership)).not.toContain('change_plan')
    expect(kinds(CHANGE_SCHEDULED, { ...MEMBERSHIP_PRESSES, changePlan: false })).toEqual(['update_card', 'cancel'])
  })

  it('a change still to come is the summary’s first row, above the next payment at its price; after the payment day with no card, never a day gone by', () => {
    const rows = (membership: Parameters<typeof membershipCard>[0]) => membershipCard(membership, MEMBERSHIP_PRESSES).rows.map((row) => [row.label, row.value])
    expect(rows(CHANGE_SCHEDULED).slice(0, 2)).toEqual([
      ['Changes to Foal - Core', '12 November 2026'],
      ['Next payment', '£45 on 12 November 2026'],
    ])
    expect(rows(WAITING_DUE_SCHEDULED)[0]).toEqual(['Changes to Foal - Core - Yearly', 'With your first payment here'])
    expect(rows(CAN_CHANGE).some(([label]) => label?.startsWith('Changes to'))).toBe(false)
    expect([firstPaymentDueOf(WAITING_DUE_SCHEDULED), firstPaymentDueOf(WAITING_CAN_CHANGE), firstPaymentDueOf(PAYMENT_FAILED)]).toEqual([true, false, false])
  })

  it('the undo’s press is its membership’s own', () => expect(keepPlanPressOf('a')).not.toBe(keepPlanPressOf('b')))
})

describe('the popup’s first step', () => {
  it('the plan they have, and every other by how it is paid for; theirs, and one already chosen, are no choice', () => {
    const view = planChoicesView(PLAN_CHOICES)
    if (view.kind !== 'choose') throw new Error(view.words)
    expect(view.choices.current).toBe('You’re on Foal - Core, £45 a month.')
    expect(view.choices.monthly.map((plan) => [plan.name, plan.info, plan.price])).toEqual([
      ['Foal - All-Access', '4 sessions a month. Every session, including Peak', '£59 a month'],
      ['Yearling - Core', '8 sessions a month. Off-Peak and Core times', '£79 a month'],
      ['Yearling - All-Access', '8 sessions a month. Every session, including Peak', '£105 a month'],
      ['Champion - Core', 'Unlimited sessions. Off-Peak and Core times', '£109 a month'],
      ['Champion - All-Access', 'Unlimited sessions. Every session, including Peak', '£149 a month'],
    ])
    expect(view.choices.yearly.map((plan) => [plan.name, plan.price])).toHaveLength(6)
    expect(view.choices.yearly[0]).toMatchObject({ name: 'Foal - Core', price: '£490 a year' })
    const scheduled: PlanChangeQuote = { ...PLAN_CHOICES, plans: PLAN_CHOICES.plans.map((plan) => (plan.name === 'Yearling - Core' ? { ...plan, options: plan.options.map((option) => ({ ...option, how: 'scheduled' as const })) } : plan)) }
    const after = planChoicesView(scheduled)
    expect(after.kind === 'choose' && [...after.choices.monthly, ...after.choices.yearly].some((plan) => plan.name === 'Yearling - Core')).toBe(false)
  })

  it('a yearly member has only yearly plans; nothing to change to, or a change that can’t be made now, is said instead', () => {
    const yearly = planChoicesView(PLAN_CHOICES_YEARLY)
    expect(yearly.kind === 'choose' && [yearly.choices.monthly.length, yearly.choices.yearly.length]).toEqual([0, 5])
    expect(planChoicesView(PLAN_BLOCKED_QUOTE)).toEqual({ kind: 'blocked', words: PLAN_BLOCKED_QUOTE.blocked?.message })
    expect(planChoicesView({ ...PLAN_CHOICES, plans: [] })).toEqual({ kind: 'blocked', words: 'There are no other plans to change to just now.' })
  })
})

describe('the popup’s second step', () => {
  it('dearer: what is charged now and to which card, the sessions left, the next payment; the button says the amount; the figures go back as they came (R7)', () => {
    expect(confirmOf(UPGRADE_QUOTE)).toEqual({
      rows: [
        ['New plan', 'Yearling - All-Access - Monthly'],
        ['Starts', 'Today'],
        ['To pay now', '£19.35'],
        ['Session credits', '6 left until 12 November'],
        ['Add-on credits', '2'],
        ['Next payment', '£105 on 12 November 2026'],
      ],
      warning: null,
      notes: ['You only pay the difference for the days left until your next payment.', 'We’ll take it from your card ending 1234.'],
      button: 'Pay £19.35 and change plan',
      sent: { planId: UPGRADED.planId, billing: 'monthly', confirmed: { kind: 'upgrade', amount: '19.35', price: '105.00', effectiveOn: '2026-11-02' } },
      needsCard: null,
    })
    expect(planChangeInputSchema.safeParse(confirmOf(UPGRADE_QUOTE).sent).success).toBe(true)
    // No card saved: the figures all the same, and what is needed.
    expect(confirmOf(UPGRADE_NO_CARD_QUOTE)).toMatchObject({ needsCard: 'Add a card first. We’ll take the difference from it.', notes: ['You only pay the difference for the days left until your next payment.'] })
  })

  it('add-on credits before the Herd: the card’s own line under them, with the day when it is known; none once in it, or with no add-on row', () => {
    const notesUnder = (quote: PlanChangeQuote) => {
      const view = planConfirmView(quote, false)
      return view.kind === 'confirm' ? view.confirm.rows.filter((row) => row.note !== undefined).map((row) => [row.key, row.note]) : view.words
    }
    const onTheCard = membershipCard(CAN_CHANGE, MEMBERSHIP_PRESSES).addOnCredits?.note
    expect(onTheCard).toBe('Unlocked when you join the Herd on the 12 March 2027')
    expect(notesUnder(UPGRADE_QUOTE)).toEqual([['addons', onTheCard]])
    expect(notesUnder(WAITING_QUOTE)).toEqual([['addons', onTheCard]])
    expect(notesUnder({ ...UPGRADE_QUOTE, herd: { member: false, on: null } })).toEqual([['addons', 'Unlocked when you join the Herd']])
    expect(notesUnder({ ...UPGRADE_QUOTE, herd: { member: true, on: null } })).toEqual([])
    expect(notesUnder(DOWNGRADE_QUOTE)).toEqual([])
  })

  it('Wayne’s second answer: dearer but Core from All-Access warns, before they confirm, that Peak stops at once; cheaper, that it stops on the day', () => {
    expect(confirmOf(UPGRADE_TO_CORE_QUOTE).warning).toBe('Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits from today. Sessions you’ve already booked aren’t affected.')
    expect(confirmOf(UPGRADE_TO_CORE_QUOTE).rows).toContainEqual(['Session credits', 'Unlimited'])
    expect(confirmOf(DOWNGRADE_QUOTE).warning).toBe('Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits from 12 November. Sessions you’ve already booked aren’t affected.')
  })

  it('cheaper, or monthly to yearly: nothing now, from the renewal, and the plan they keep until then', () => {
    expect(confirmOf(DOWNGRADE_QUOTE)).toMatchObject({
      rows: [['New plan', 'Foal - Core - Monthly'], ['Starts', '12 November 2026'], ['To pay now', 'Nothing'], ['Next payment', '£45 on 12 November 2026']],
      notes: ['You stay on Yearling - All-Access until then, and can change your mind any time before.'],
      button: 'Change at next payment',
    })
    expect(confirmOf(TO_YEARLY_QUOTE)).toMatchObject({
      rows: [['New plan', 'Yearling - Core - Yearly'], ['Starts', '12 November 2026'], ['To pay now', 'Nothing'], ['Next payment', '£850 on 12 November 2026']],
      notes: ['You stay on Foal - Core until then, and can change your mind any time before.', 'You’ll join the Herd the day it starts.', 'This takes the place of your change to Foal - All-Access.'],
    })
  })

  it('a member from Wix: free, now, and the first payment here; past that day, never a day gone by', () => {
    expect(confirmOf(WAITING_QUOTE)).toMatchObject({
      rows: [['New plan', 'Champion - All-Access - Monthly'], ['Starts', 'Today'], ['To pay now', 'Nothing'], ['Session credits', 'Unlimited'], ['Add-on credits', '4'], ['First payment here', '£149 on 12 November 2026']],
      notes: [],
      button: 'Change plan now',
    })
    expect(confirmOf(WAITING_QUOTE, true).rows).toContainEqual(['First payment here', '£149, once you add a card'])
    const yearly = confirmOf({ ...TO_YEARLY_QUOTE, beforeFirstPayment: true }, true)
    expect(yearly.rows).toContainEqual(['Starts', 'With your first payment here'])
    expect(JSON.stringify(yearly.rows)).not.toContain('November')
  })

  it('anything else in the way is the Worker’s words alone', () => {
    expect(planConfirmView(PLAN_BLOCKED_QUOTE, false)).toEqual({ kind: 'blocked', words: PLAN_BLOCKED_QUOTE.blocked?.message })
    expect(planConfirmView({ ...UPGRADE_QUOTE, blocked: { reason: 'plan_changing', message: 'Wait' } }, false)).toEqual({ kind: 'blocked', words: 'Wait' })
    expect(planConfirmView(PLAN_CHOICES, false).kind).toBe('blocked')
  })
})

describe('what a press came to', () => {
  it('the new figures a refusal gives are read by their contract, or asked for again', () => {
    expect(changedPlanQuoteOf(PLAN_FIGURES_CHANGED)?.change?.amount).toBe('17.42')
    expect(changedPlanQuoteOf({ kind: 'refused', message: 'x', reason: 'figures_changed', field: null, quote: { amount: 1 } })).toBeNull()
    expect(changedPlanQuoteOf({ kind: 'no_answer' })).toBeNull()
  })

  it('the toasts', () => {
    expect(planChangedToast(UPGRADED, false)).toBe('You’re now on Yearling - All-Access')
    expect(planChangedToast({ ...UPGRADED, confirming: { message: 'We’re confirming this.' } }, false)).toBe('You’re now on Yearling - All-Access. We’re confirming this.')
    expect(planChangedToast(SCHEDULED, false)).toBe('Your plan will change to Foal - Core - Monthly on 12 November 2026')
    expect(planChangedToast(SCHEDULED, true)).toBe('Your plan will change to Foal - Core - Monthly with your first payment here')
    expect(planKeptToast({ membershipId: 'm', changeId: 'c', confirming: null })).toBe('You’re keeping your current plan')
  })
})

describe('the calls', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('the quote is a read with the login and no key; the change and its undo are presses with one', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const answers: unknown[] = [PLAN_CHOICES, UPGRADE_QUOTE, UPGRADED, { membershipId: 'm', changeId: CHANGE_ID, confirming: null }]
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      calls.push([address, init])
      return Response.json({ ok: true, data: answers[calls.length - 1] })
    })
    const { sent } = confirmOf(UPGRADE_QUOTE)
    expect((await ACCOUNT_WRITES.planChangeQuote('login', 'm/1', null)).kind).toBe('done')
    expect((await ACCOUNT_WRITES.planChangeQuote('login', 'm/1', { planId: sent.planId, billing: 'monthly' })).kind).toBe('done')
    expect((await ACCOUNT_WRITES.planChange('login', 'key-1', 'm/1', sent)).kind).toBe('done')
    expect((await ACCOUNT_WRITES.planChangeUndo('login', 'key-2', 'm/1', CHANGE_ID)).kind).toBe('done')
    const at = '/api/v1/customer/memberships/m%2F1/plan-change'
    expect(calls.map(([address]) => address)).toEqual([`${at}/quote`, `${at}/quote?planId=${sent.planId}&billing=monthly`, at, `${at}/undo`])
    expect(calls.map(([, init]) => [init?.method ?? 'GET', new Headers(init?.headers).get('idempotency-key'), new Headers(init?.headers).get('authorization')])).toEqual([
      ['GET', null, 'Bearer login'],
      ['GET', null, 'Bearer login'],
      ['POST', 'key-1', 'Bearer login'],
      ['POST', 'key-2', 'Bearer login'],
    ])
    expect([JSON.parse(String(calls[2]?.[1]?.body)), JSON.parse(String(calls[3]?.[1]?.body))]).toEqual([sent, { changeId: CHANGE_ID }])
  })
})
