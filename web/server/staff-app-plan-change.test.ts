import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_MEMBERSHIP_COPY } from '@/lib/account/words'
import { staffAppDir } from './rules/testing/staff-app-dir'

// Brief W96: the staff app's three thin wrappers for Change plan against a stand-in for the Worker, the window's own words, and its
// screens read as source (the staff app has no test runner). The rules, through the real routes: memberships/plan-change.test.ts.

const appDir = staffAppDir()
const backend = (name: string) => import(/* @vite-ignore */ path.join(appDir, 'backend/paddock', name))
const frontend = (name: string) => import(/* @vite-ignore */ path.join(appDir, 'frontend', name))
const source = (file: string) => readFileSync(path.join(appDir, file), 'utf8')

const user = { email: 'jo@example.com' }
const MEMBERSHIP = '10000000-0000-4000-8000-000000000010'
const PLAN = '10000000-0000-4000-8000-000000960003'
const CHANGE = '10000000-0000-4000-8000-0000009600c1'
const KEY = 'a-press-key-of-sixteen-or-more'
const confirmed = { kind: 'upgrade' as const, amount: '20.00', price: '105.00', effectiveOn: '2026-11-30' }
const success = (data: unknown) => ({ data: { ok: true, data, requestId: 'worker-request' } })
const failure = (code: string, message: string, details?: unknown) => ({ data: { ok: false, error: { code, message, ...(details !== undefined ? { details } : {}) }, requestId: 'worker-request' } })
const refused = (code: string, reason: string, message: string, more: Record<string, unknown> = {}) => failure(code, message, { reason, message, action: 'plan_change', ...more })

type Sent = { path: string; method: string; headers: Record<string, string>; body?: unknown; queryParams?: unknown }

describe('the wrappers', () => {
  const rawRequest = vi.fn()
  const sent = (call = 0) => rawRequest.mock.calls[call]?.[0] as Sent
  beforeEach(() => {
    rawRequest.mockReset()
    vi.stubGlobal('paddockWorkerV1', { rawRequest })
  })
  afterEach(() => vi.unstubAllGlobals())

  const NO_ANSWERS = [
    ['the Worker unreachable', () => rawRequest.mockRejectedValue(new Error('socket hang up'))],
    ['an answer nobody can read', () => rawRequest.mockResolvedValue({ data: '<html>502</html>' })],
    ['an earlier press with the same key still running', () => rawRequest.mockResolvedValue(failure('CONFLICT', 'This request is already being processed'))],
    ['a fault', () => rawRequest.mockResolvedValue(failure('INTERNAL', 'Something went wrong and the action may not have finished. Check before trying again.'))],
  ] as const

  describe('changeMembershipPlan', () => {
    const call = async (extra: Record<string, unknown> = {}) => (await backend('changeMembershipPlan.ts')).default({ params: { membershipId: MEMBERSHIP, planId: PLAN, billing: 'monthly', confirmed, ...extra }, user })

    it('sends the plan and the figures the window showed, under its key, with who is signed in; no time limit on a press that charges', async () => {
      rawRequest.mockResolvedValue(success({ changeId: CHANGE, amountCharged: '20.00' }))
      expect(await call({ idempotencyKey: KEY })).toEqual({ changed: true, changeId: CHANGE, amountCharged: '20.00' })
      expect(sent()).toMatchObject({ path: `/api/v1/staff/memberships/${MEMBERSHIP}/plan-change`, method: 'POST', body: { planId: PLAN, billing: 'monthly', confirmed } })
      expect(sent().headers).toMatchObject({ 'X-Staff-Email': 'jo@example.com', 'Idempotency-Key': KEY })
      expect(source('backend/paddock/changeMembershipPlan.ts')).not.toContain('timeoutMs')
      rawRequest.mockReset()
      expect(await call({ membershipId: '' })).toMatchObject({ changed: false, reason: 'validation' })
      expect(rawRequest).not.toHaveBeenCalled()
    })

    it('a refusal comes back with its reason and words; a charge on hold as `held`; changed figures with the quote now', async () => {
      rawRequest.mockResolvedValue(refused('PAYMENT_FAILED', 'payment_failed', 'The card was declined: Your card was declined.'))
      expect(await call()).toEqual({ changed: false, reason: 'payment_failed', message: 'The card was declined: Your card was declined.' })
      rawRequest.mockResolvedValue(refused('PAYMENT_UNCONFIRMED', 'payment_unconfirmed', 'On hold.'))
      expect(await call()).toEqual({ changed: false, reason: 'payment_unconfirmed', message: 'On hold.', held: true })
      rawRequest.mockResolvedValue(refused('TOTAL_CHANGED', 'figures_changed', 'The figures have changed.', { quote: { membershipId: MEMBERSHIP } }))
      expect(await call()).toEqual({ changed: false, reason: 'figures_changed', message: 'The figures have changed.', quote: { membershipId: MEMBERSHIP } })
    })

    it('no answer keeps the key (`noAnswer`) and says the card may have been charged; so does a changed press under a kept key', async () => {
      const words = await backend('shared/accountWorker.ts')
      for (const [what, arrange] of NO_ANSWERS) {
        arrange()
        expect(await call({ idempotencyKey: KEY }), what).toEqual({ changed: false, reason: 'no_answer', message: words.PLAN_CHANGE_NO_ANSWER_MESSAGE, noAnswer: true })
      }
      rawRequest.mockResolvedValue(failure('IDEMPOTENCY_MISMATCH', 'This Idempotency-Key was already used for a different request.'))
      expect(await call({ idempotencyKey: KEY })).toEqual({ changed: false, reason: 'pressed_after_no_answer', message: words.PLAN_CHANGE_PRESSED_AFTER_NO_ANSWER_MESSAGE, noAnswer: true })
      // The window's and the note's own copies are the same sentences (the frontend can't import backend files).
      expect(source('frontend/components/ChangePlanDialog.tsx')).toContain(words.PLAN_CHANGE_NO_ANSWER_MESSAGE)
      expect(source('frontend/components/ScheduledPlanNote.tsx')).toContain(words.PLAN_CHANGE_UNDO_NO_ANSWER_MESSAGE)
    })
  })

  it('undoMembershipPlanChange: sends the change the page showed under its key; refusals and no answer as above', async () => {
    const call = async (extra: Record<string, unknown> = {}) => (await backend('undoMembershipPlanChange.ts')).default({ params: { membershipId: MEMBERSHIP, changeId: CHANGE, idempotencyKey: KEY, ...extra }, user })
    rawRequest.mockResolvedValue(success({ changeId: CHANGE, confirming: null }))
    expect(await call()).toEqual({ undone: true, confirming: null })
    expect(sent()).toMatchObject({ path: `/api/v1/staff/memberships/${MEMBERSHIP}/plan-change/undo`, method: 'POST', body: { changeId: CHANGE } })
    expect(sent().headers).toMatchObject({ 'Idempotency-Key': KEY })
    rawRequest.mockResolvedValue(refused('CONFLICT', 'nothing_scheduled', 'This change is no longer scheduled. Refresh the page.'))
    expect(await call()).toEqual({ undone: false, reason: 'nothing_scheduled', message: 'This change is no longer scheduled. Refresh the page.' })
    for (const [what, arrange] of NO_ANSWERS) {
      arrange()
      expect(await call(), what).toMatchObject({ undone: false, reason: 'no_answer', noAnswer: true })
    }
  })

  it('getMembershipPlanChangeQuote: a read, with a read’s time limit; the plans alone, or one picked; the Worker’s words when it gives none', async () => {
    const call = async (extra: Record<string, unknown> = {}) => (await backend('getMembershipPlanChangeQuote.ts')).default({ params: { membershipId: MEMBERSHIP, ...extra }, user })
    rawRequest.mockResolvedValue(success({ membershipId: MEMBERSHIP, plans: [] }))
    expect(await call()).toEqual({ ok: true, membershipId: MEMBERSHIP, plans: [] })
    await call({ planId: PLAN, billing: 'yearly' })
    expect([sent(0), sent(1)]).toMatchObject([{ path: `/api/v1/staff/memberships/${MEMBERSHIP}/plan-change/quote`, method: 'GET' }, { method: 'GET' }])
    expect(JSON.stringify(sent(0))).not.toContain('billing')
    expect(JSON.stringify(sent(1))).toContain(PLAN)
    expect(source('backend/paddock/getMembershipPlanChangeQuote.ts')).toContain('timeoutMs: READ_TIMEOUT_MS')
    rawRequest.mockResolvedValue(failure('MEMBERSHIP_PATH_OFF', 'This is switched off in the booking system. Tell a manager.', { reason: 'membership_path_off', message: 'This is switched off in the booking system. Tell a manager.' }))
    expect(await call()).toEqual({ ok: false, problem: 'This is switched off in the booking system. Tell a manager.' })
    rawRequest.mockRejectedValue(new Error('socket hang up'))
    expect(await call()).toMatchObject({ ok: false, problem: expect.any(String) })
  })

  it('the stuck list carries the held changes of plan, and an older Worker’s list reads as none', async () => {
    const list = { checkout: [], flows: [], claims: [], refunds: [], warnings: [], watched: [], steps: [], paymentDates: [], watchedPayments: [], webhook: null, alert: null }
    const read = async () => (await (await backend('getStuckReaderPayments.ts')).default({ user })).planChanges
    rawRequest.mockResolvedValue(success({ ...list, planChanges: [{ changeId: CHANGE }] }))
    expect(await read()).toEqual([{ changeId: CHANGE }])
    rawRequest.mockResolvedValue(success(list))
    expect(await read()).toEqual([])
  })
})

describe('the words', () => {
  const figures = {
    planId: PLAN, name: 'Yearling - All-Access', level: 'all_access', sessions: 8, unlimited: false, addons: 2, billing: 'monthly', kind: 'upgrade', price: '105.00', amount: '20.00',
    effectiveOn: '2026-11-30', nextPaymentOn: '2026-12-10', sessionsLeft: 5, addonsLeft: 2, creditsUntil: '2026-12-10', peakStops: false, joinsHerd: false, replaces: null,
  }
  const quote = { current: { name: 'Foal - Core', billing: 'monthly' }, card: { brand: 'visa', last4: '4242' }, beforeFirstPayment: false, herd: { member: true, on: null } }
  const words = () => frontend('utils/planChange.ts')

  it('an upgrade: what is charged and to which card, the credits left, the next payment', async () => {
    const w = await words()
    expect(w.planChangeLines(quote, figures, false)).toEqual([
      '£20.00 charged now to the card ending 4242. Yearling - All-Access starts straight away.',
      '5 of 8 sessions left until 10 Dec 2026; 2 add-on credits.',
      'Then £105.00 every month from 10 Dec 2026.',
    ])
    expect(w.planChangeButton(figures)).toBe('Charge £20.00 and change plan')
    expect(w.planChangedWords({ changed: true, ...figures, amountCharged: '20.00' }, false)).toBe('Now on Yearling - All-Access (monthly). £20.00 charged.')
    expect(w.planChangeButton({ ...figures, amount: '0.00' })).toBe('Change plan now')
  })

  it('add-on credits before the Herd: the website’s line after them, with the day when it is known; none once in it, with no add-on credits, or for a change at the renewal', async () => {
    const w = await words()
    const credits = (herd: { member: boolean; on: string | null }, change = {}) => w.planChangeLines({ ...quote, herd }, { ...figures, ...change }, false)[1]
    const line = ACCOUNT_MEMBERSHIP_COPY.unlocked
    expect(line).toBe('Unlocked when you join the Herd')
    expect(credits({ member: false, on: '2027-03-12' })).toBe(`5 of 8 sessions left until 10 Dec 2026; 2 add-on credits. ${line} on 12 Mar 2027.`)
    expect(credits({ member: false, on: null })).toBe(`5 of 8 sessions left until 10 Dec 2026; 2 add-on credits. ${line}.`)
    expect(credits({ member: true, on: null })).toBe('5 of 8 sessions left until 10 Dec 2026; 2 add-on credits.')
    expect(credits({ member: false, on: '2027-03-12' }, { addonsLeft: 0 })).toBe('5 of 8 sessions left until 10 Dec 2026; 0 add-on credits.')
    expect(w.planChangeLines({ ...quote, herd: { member: false, on: '2027-03-12' } }, { ...figures, kind: 'renewal', amount: '0.00' }, false).join(' ')).not.toContain(line)
  })

  it('All-Access to Core: the warning before staff confirm, dearer (straight away) or cheaper (from the day)', async () => {
    const w = await words()
    expect(w.planChangeWarning(figures, false)).toBeNull()
    expect(w.planChangeWarning({ ...figures, peakStops: true }, false)).toContain('they stop being able to book Peak on their credits straight away. Sessions already booked aren')
    expect(w.planChangeWarning({ ...figures, kind: 'renewal', effectiveOn: '2026-12-10', peakStops: true }, false)).toContain('on their credits from 10 Dec 2026.')
    expect(w.planChangeWarning({ ...figures, kind: 'renewal', peakStops: true }, true)).toContain('on their credits with that payment.')
  })

  it('at the renewal: nothing now, the day, the Herd, and what it takes the place of', async () => {
    const w = await words()
    const yearly = { ...figures, kind: 'renewal', name: 'Foal - Core', billing: 'yearly', price: '490.00', amount: '0.00', effectiveOn: '2026-12-10', joinsHerd: true, replaces: 'Desk Plan' }
    expect(w.planChangeLines(quote, yearly, false)).toEqual([
      'Nothing to pay now. Moves to Foal - Core (yearly) on 10 Dec 2026, then £490.00 every year.',
      'They keep Foal - Core until then.',
      'They join the Herd the day it starts.',
      'Takes the place of the change to Desk Plan already scheduled.',
    ])
    expect(w.planChangeButton(yearly)).toBe('Schedule change')
    expect(w.scheduledPlanLine({ name: 'Foal - Core', billing: 'yearly', on: '2026-12-10' }, 'monthly', false)).toBe('Changes to Foal - Core (yearly) on 10 Dec 2026')
  })

  it('from Wix: free, and the first payment is the new plan’s, never a day gone by', async () => {
    const w = await words()
    const free = { ...figures, kind: 'waiting', amount: '0.00' }
    expect(w.planChangeLines({ ...quote, card: null, beforeFirstPayment: true }, free, false).at(-1)).toBe('Their first payment here is £105.00 on 10 Dec 2026.')
    expect(w.planChangeLines({ ...quote, card: null, beforeFirstPayment: true }, free, true).at(-1)).toBe('Their first payment here is £105.00, taken when a card is saved.')
    const waiting = { waiting_for_card: { renewal: '2026-12-10' } }
    expect([w.firstPaymentDue(waiting, '2026-12-09'), w.firstPaymentDue(waiting, '2026-12-10'), w.firstPaymentDue({ waiting_for_card: null }, '2026-12-11')]).toEqual([false, true, false])
  })

  it('a held change on the Orders page: its heading, its close, and what must be put right by hand first', async () => {
    const list = await frontend('utils/stuckList.ts')
    expect(list.planChangeLabel({ customerName: 'Mo Member', toPlan: 'Champion - Core' })).toBe('Change of plan to Champion - Core on hold · Mo Member')
    expect(list.planChangeLabel({ customerName: '', toPlan: 'Champion - Core', close: { kind: 'held_plan_change', orderId: CHANGE } })).toBe('Change of plan to Champion - Core needs a person')
    expect([list.closeButtonLabel('held_plan_change'), list.closeDialogText('held_plan_change').includes('if it took money, refund it there')]).toEqual(['Close', true])
    const empty = { checkout: [], flows: [], claims: [], refunds: [], warnings: [], watched: [], alert: null }
    expect(list.stuckCounts({ ...empty, planChanges: [{}] })).toEqual({ payments: 0, memberships: 1, watching: 0 })
    expect(list.stuckAnythingToShow({ ...empty, planChanges: [{}] })).toBe(true)
  })
})

describe('the screens, read as source', () => {
  const dialog = source('frontend/components/ChangePlanDialog.tsx')

  it('Change plan on both pages, only while the membership runs and the Worker says whether it can; the scheduled change under the plan, with Undo', () => {
    for (const [file, name] of [['frontend/pages/CustomersPage.tsx', 'm'], ['frontend/pages/SubscriptionsPage.tsx', 'sub']] as const) {
      const page = source(file)
      expect(page, file).toContain(`{live && ${name}.plan_change_blocked !== undefined ? <ChangePlanDialog membership={${name}} onReload=`)
      expect(page, file).toContain(`<ScheduledPlanNote membership={${name}} onReload=`)
    }
    expect(source('frontend/components/ScheduledPlanNote.tsx')).toContain('disabled={!canIssueRefunds || undoing}')
  })

  it('needs Issue refunds; one press at a time; the figures shown go with it; its key is kept after no answer, when nothing else can be picked', () => {
    expect(dialog).toContain("const disabledReason = !canIssueRefunds ? 'Needs the Issue refunds permission' : (membership.plan_change_blocked ?? null)")
    expect(dialog).toContain('if (!canConfirm || inFlight.current || !figures) return\n    inFlight.current = true')
    expect(dialog).toContain('confirmed: { kind, amount, price, effectiveOn }, idempotencyKey: pressKey.current }')
    expect(dialog).toContain('pressKey.current ??= crypto.randomUUID()')
    expect(dialog).toContain('if (answer.changed || !answer.noAnswer) pressKey.current = null')
    expect(dialog).toContain('const locked = submitting || unanswered')
    expect(dialog.match(/disabled=\{locked\}/g)).toHaveLength(2)
    expect(dialog).toContain('const canConfirm = figures !== null && !quote?.blocked && !submitting && !done && !onHold')
  })

  it('never closes while a press runs, and reads the page again after any press', () => {
    expect(dialog).toMatch(/function closeDialog\(\) \{\s+\/\/[^\n]*\n\s+if \(inFlight\.current\) return/)
    expect(dialog).toContain('if (reloadOnClose.current) {\n      reloadOnClose.current = false\n      onReload()')
  })

  it('the warning is shown with the figures, above the button that confirms', () => {
    expect(dialog.indexOf('{warning ? <Notice>{warning}</Notice> : null}')).toBeGreaterThan(dialog.indexOf('planChangeLines(quote, figures, due).map'))
    expect(dialog.indexOf('{warning ? <Notice>{warning}</Notice> : null}')).toBeLessThan(dialog.indexOf('onClick={handleConfirm}'))
  })
})
