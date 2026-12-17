import { realpathSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { staffAppDir } from './rules/testing/staff-app-dir'

// Brief W96c: the staff app's Change plan window, its own code run press by press: the plans, the confirm step, and what is sent.
// The staff app has no test runner and there is no page here, so React's two hooks are kept by hand below (the window uses only
// useState and useRef), its styled parts are plain names, and its backend functions are fakes. How it looks is not tested here.

const frontend = path.join(staffAppDir(), 'frontend')
/** As Vite names it: a linked node_modules by where it really is. */
const at = (name: string) => realpathSync(path.join(frontend, name))

const MEMBERSHIP = '10000000-0000-4000-8000-000000000010'
const FOAL = '10000000-0000-4000-8000-000000960001'
const YEARLING = '10000000-0000-4000-8000-000000960003'

type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown } }
type Figures = { planId: string; name: string; billing: string; kind: string; price: string; amount: string; effectiveOn: string } & Record<string, unknown>

// --- The window's state between renders, and the fakes
const cells: unknown[] = []
let next = 0
const readQuote = vi.fn()
const changePlan = vi.fn()
const onReload = vi.fn()
let clock = 0

const react = {
  useState: (initial: unknown) => {
    const cell = next++
    if (!(cell in cells)) cells[cell] = initial
    return [cells[cell], (value: unknown) => void (cells[cell] = value)]
  },
  useRef: (initial: unknown) => {
    const cell = next++
    if (!(cell in cells)) cells[cell] = { current: initial }
    return cells[cell]
  },
}
const named = (...names: string[]) => Object.fromEntries(names.map((name) => [name, name]))
const MOCKED = {
  'node_modules/react/index.js': () => ({ ...react, default: react }),
  'lib/shadcn/dialog.tsx': () => named('Dialog', 'DialogContent', 'DialogDescription', 'DialogFooter', 'DialogHeader', 'DialogTitle'),
  'lib/shadcn/button.tsx': () => named('Button'),
  'lib/shadcn/radio-group.tsx': () => named('RadioGroup', 'RadioGroupItem'),
  'hooks/backend/paddock.ts': () => ({ useGetMembershipPlanChangeQuote: () => ({ trigger: readQuote }), useChangeMembershipPlan: () => ({ trigger: changePlan }) }),
  'hooks/useCurrentStaff.ts': () => ({ useCurrentStaff: () => ({ canIssueRefunds: true }) }),
}

let ChangePlanDialog: (props: Record<string, unknown>) => unknown
beforeAll(async () => {
  for (const [file, made] of Object.entries(MOCKED)) vi.doMock(at(file), made)
  ChangePlanDialog = (await import(/* @vite-ignore */ at('components/ChangePlanDialog.tsx'))).ChangePlanDialog
})
afterAll(() => {
  for (const file of Object.keys(MOCKED)) vi.doUnmock(at(file))
  vi.restoreAllMocks()
})

// --- The window, as it would be drawn now
function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  if (tree === null || typeof tree !== 'object' || !('props' in tree)) return []
  const node = tree as Node
  // Its own small parts (Notice) are drawn too; the icons are not functions, and have no words.
  if (typeof node.type === 'function') return nodes((node.type as (props: unknown) => unknown)(node.props))
  return [node, ...nodes(node.props.children)]
}
const words = (tree: unknown): string => {
  if (Array.isArray(tree)) return tree.map(words).join('')
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (tree === null || typeof tree !== 'object' || !('props' in tree)) return ''
  const node = tree as Node
  return typeof node.type === 'function' ? words((node.type as (props: unknown) => unknown)(node.props)) : words(node.props.children)
}
function draw(): Node[] {
  next = 0
  return nodes(ChangePlanDialog({ membership: { id: MEMBERSHIP, plan_change_blocked: null }, onReload }))
}
const one = (type: string): Node => {
  const found = draw().filter((node) => node.type === type)
  expect(found, type).toHaveLength(1)
  return found[0] as Node
}
const said = () => words(one('DialogContent'))
const buttons = () => nodes(one('DialogFooter')).filter((node) => node.type === 'Button')
const labels = () => buttons().map(words)
const plans = () => draw().find((node) => node.type === 'RadioGroup' && node.props['aria-label'] === 'Plans')
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A press on a footer button, as a browser gives it: nothing happens on a greyed one. */
async function press(label: string) {
  const button = buttons().find((node) => words(node) === label)
  if (!button) throw new Error(`No "${label}" button. There are: ${labels().join(', ')}`)
  if (button.props.disabled !== true) (button.props.onClick as () => void)()
  await settled()
}
const later = () => void (clock += 1_000)

const FIGURES: Figures = {
  planId: YEARLING, name: 'Yearling - Core', level: 'core', sessions: 8, unlimited: false, addons: 2, billing: 'monthly', kind: 'upgrade', price: '79.00', amount: '17.55',
  effectiveOn: '2026-12-17', nextPaymentOn: '2027-01-10', sessionsLeft: 5, addonsLeft: 2, creditsUntil: '2027-01-10', peakStops: false, joinsHerd: false, replaces: null,
}
const QUOTE = {
  ok: true, membershipId: MEMBERSHIP, beforeFirstPayment: false, herd: { member: true, on: null }, nextPaymentOn: '2027-01-10', card: { brand: 'visa', last4: '4242' }, scheduled: null, blocked: null, change: null,
  current: { planId: FOAL, name: 'Foal - Core', level: 'core', sessions: 4, unlimited: false, addons: 1, billing: 'monthly', price: '45.00' },
  plans: [
    { planId: FOAL, name: 'Foal - Core', level: 'core', sessions: 4, unlimited: false, addons: 1, options: [{ billing: 'monthly', price: '45.00', how: 'current' }] },
    { planId: YEARLING, name: 'Yearling - Core', level: 'core', sessions: 8, unlimited: false, addons: 2, options: [{ billing: 'monthly', price: '79.00', how: 'upgrade' }] },
  ],
}
const quoteOf = (change: Partial<Figures> = {}) => ({ ...QUOTE, change: { ...FIGURES, ...change } })
const doneAs = (figures: Figures) => ({ ...figures, changed: true, membershipId: MEMBERSHIP, changeId: 'change', amountCharged: figures.amount, confirming: null })

/** The window open, with the plan picked and its figures shown. */
async function picked(change: Partial<Figures> = {}) {
  readQuote.mockImplementation(async (target: { planId?: string }) => (target.planId ? quoteOf(change) : QUOTE))
  const open = draw().find((node) => node.type === 'Button' && words(node).includes('Change plan'))
  ;(open?.props.onClick as () => void)()
  await settled()
  ;(plans()?.props.onValueChange as (planId: string) => void)(YEARLING)
  await settled()
}

beforeEach(() => {
  cells.length = 0
  clock = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  for (const fake of [readQuote, changePlan, onReload]) fake.mockReset()
  changePlan.mockResolvedValue(doneAs(FIGURES))
})

describe('the confirm step', () => {
  const CASES = [
    ['dearer', {}, 'Charge £17.55 and change plan', '£17.55 charged now to the card ending 4242. Yearling - Core starts straight away.'],
    ['the same price', { kind: 'same_price', amount: '0.00' }, 'Change plan now', 'Nothing to pay now. Yearling - Core starts straight away.'],
    ['dearer by under 30p, which isn’t charged', { amount: '0.00' }, 'Change plan now', 'Nothing to pay now. Yearling - Core starts straight away.'],
    ['cheaper', { kind: 'renewal', amount: '0.00', effectiveOn: '2027-01-10' }, 'Change at next payment', 'Nothing to pay now. Moves to Yearling - Core on 10 Jan 2027, then £79.00 every month.'],
    ['monthly to yearly', { kind: 'renewal', amount: '0.00', effectiveOn: '2027-01-10', billing: 'yearly', price: '790.00' }, 'Change at next payment', 'Nothing to pay now. Moves to Yearling - Core (yearly) on 10 Jan 2027, then £790.00 every year.'],
    ['from Wix, before the first payment here', { kind: 'waiting', amount: '0.00' }, 'Change plan (free)', 'Nothing to pay now. Yearling - Core starts straight away.'],
  ] as const

  it.each(CASES)('%s: the button says what it does and sends nothing; the step says it in one line; only Confirm sends it', async (_, change, button, line) => {
    await picked(change)
    expect(labels()).toEqual([button])
    await press(button)
    expect(changePlan).not.toHaveBeenCalled()
    expect(labels()).toEqual(['Back', 'Confirm'])
    expect(plans()).toBeUndefined()
    expect(said()).toContain(line)
    expect(said()).not.toContain('sessions left until')
    later()
    await press('Confirm')
    const { planId, billing, kind, amount, price, effectiveOn } = { ...FIGURES, ...change }
    expect(changePlan).toHaveBeenCalledTimes(1)
    expect(changePlan.mock.calls[0]?.[0]).toEqual({ membershipId: MEMBERSHIP, planId, billing, confirmed: { kind, amount, price, effectiveOn }, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  })

  it('Back: the plans again with the choice and its figures kept; nothing sent, and nothing asked again', async () => {
    await picked()
    const before = said()
    await press('Charge £17.55 and change plan')
    later()
    await press('Back')
    expect(plans()?.props.value).toBe(YEARLING)
    expect(said()).toBe(before)
    expect(before).toContain('5 of 8 sessions left until 10 Jan 2027')
    expect(changePlan).not.toHaveBeenCalled()
    expect(readQuote).toHaveBeenCalledTimes(2)
    await press('Charge £17.55 and change plan')
    later()
    await press('Confirm')
    expect(changePlan).toHaveBeenCalledTimes(1)
  })

  it('a double press on the button doesn’t confirm: Confirm takes nothing for half a second', async () => {
    await picked()
    await press('Charge £17.55 and change plan')
    clock += 499
    await press('Confirm')
    expect(changePlan).not.toHaveBeenCalled()
    clock += 1
    await press('Confirm')
    expect(changePlan).toHaveBeenCalledTimes(1)
  })

  it('nor does it close the window, which is shorter by then: a press outside it does nothing for that half second', async () => {
    await picked()
    const outside = () => (one('Dialog').props.onOpenChange as (open: boolean) => void)(false)
    await press('Charge £17.55 and change plan')
    clock += 499
    outside()
    expect(one('Dialog').props.open).toBe(true)
    clock += 1
    outside()
    expect(one('Dialog').props.open).toBe(false)
    expect(changePlan).not.toHaveBeenCalled()
    expect(onReload).not.toHaveBeenCalled()
  })

  it('All-Access to Core: the warning is beside Confirm too', async () => {
    await picked({ peakStops: true })
    await press('Charge £17.55 and change plan')
    expect(said()).toContain('they stop being able to book Peak on their credits straight away.')
  })
})

describe('after the press', () => {
  async function confirmed(answer: unknown) {
    changePlan.mockResolvedValue(answer)
    await picked()
    expect(said()).toContain('Now on Foal - Core, monthly, £45.00')
    await press('Charge £17.55 and change plan')
    later()
    await press('Confirm')
  }

  it('done: the new plan is the only one named; Close, and the page is read again', async () => {
    await confirmed(doneAs(FIGURES))
    expect(said()).toContain('Now on Yearling - Core (monthly). £17.55 charged.')
    expect(said()).not.toContain('Foal')
    expect(labels()).toEqual(['Close'])
    await press('Close')
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('declined: the step stays, to press again as a new press; Back takes the words away with it', async () => {
    await confirmed({ changed: false, reason: 'payment_failed', message: 'The card was declined: Your card was declined.' })
    expect(said()).toContain('The card was declined')
    expect(said()).toContain('Now on Foal - Core')
    expect(labels()).toEqual(['Back', 'Confirm'])
    await press('Confirm')
    const keys = changePlan.mock.calls.map(([sent]) => (sent as { idempotencyKey: string }).idempotencyKey)
    expect(new Set(keys).size).toBe(2)
    await press('Back')
    expect(said()).not.toContain('declined')
    expect(plans()?.props.value).toBe(YEARLING)
  })

  it('the figures changed: the plans with the new ones, which need a Confirm of their own', async () => {
    await confirmed({ changed: false, reason: 'figures_changed', message: 'The figures have changed.', quote: quoteOf({ amount: '18.10' }) })
    expect(said()).toContain('The figures have changed.')
    expect(labels()).toEqual(['Charge £18.10 and change plan'])
    expect(plans()?.props.value).toBe(YEARLING)
    await press('Charge £18.10 and change plan')
    expect(changePlan).toHaveBeenCalledTimes(1)
    later()
    await press('Confirm')
    expect(changePlan.mock.calls[1]?.[0]).toMatchObject({ confirmed: { amount: '18.10' } })
  })

  it('no answer: no way back to the plans, the plan they had isn’t claimed, and Confirm is the same press again', async () => {
    await confirmed({ changed: false, reason: 'no_answer', message: 'No answer.', noAnswer: true })
    expect(labels()).toEqual(['Close', 'Confirm'])
    expect(said()).not.toContain('Now on')
    await press('Confirm')
    const keys = changePlan.mock.calls.map(([sent]) => (sent as { idempotencyKey: string }).idempotencyKey)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(1)
  })

  it('on hold: no second press is offered', async () => {
    await confirmed({ changed: false, reason: 'payment_unconfirmed', message: 'On hold.', held: true })
    expect(said()).toContain('On hold.')
    expect(labels()).toEqual(['Close'])
    expect(plans()).toBeUndefined()
  })
})
