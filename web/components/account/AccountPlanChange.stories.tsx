import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { PlanChangeQuote } from '@/contracts/plan-change'
import type { AccountAsks } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'

import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NO_PAYMENTS } from './sample-membership-payments'
import {
  CAN_CHANGE,
  CHANGE_ID,
  DOWNGRADE_QUOTE,
  ONE_ALL_ACCESS,
  ONE_CAN_CHANGE,
  ONE_CHANGE_SCHEDULED,
  ONE_WAITING_CAN_CHANGE,
  ONE_YEARLY_CAN_CHANGE,
  PLAN_BLOCKED_QUOTE,
  PLAN_CARD_DECLINED,
  PLAN_CHOICES,
  PLAN_CHOICES_FROM_ALL_ACCESS,
  PLAN_CHOICES_WAITING,
  PLAN_CHOICES_YEARLY,
  PLAN_FIGURES_CHANGED,
  PLAN_UNCONFIRMED,
  SCHEDULED,
  UPGRADE_NO_CARD_QUOTE,
  UPGRADE_QUOTE,
  UPGRADE_TO_CORE_QUOTE,
  UPGRADED,
  WAITING_CHANGED,
  WAITING_QUOTE,
} from './sample-plan-changes'
import { NO_WRITES } from './sample-writes'

// W96 (not drawn: Wayne's "from the Membership page's existing parts"): Change plan and Keep current plan, from the account's
// Membership page. The story's Worker answers at once, with the samples (sample-plan-changes.ts).

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}
const TOKEN = async (): Promise<string> => 'story-login'
const NO_STRIPE = fakeStripe()

const now: { memberships: CustomerMembershipsOutput } = { memberships: ONE_CAN_CHANGE }
const READ = fn<AccountAsks['memberships']>()
const QUOTE_CALL = fn<AccountWrites['planChangeQuote']>()
const CHANGE_CALL = fn<AccountWrites['planChange']>()
const UNDO_CALL = fn<AccountWrites['planChangeUndo']>()
const WRITES: AccountWrites = { ...NO_WRITES, planChangeQuote: QUOTE_CALL, planChange: CHANGE_CALL, planChangeUndo: UNDO_CALL }

const done = <Answer,>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })

/** The Worker before each story: its memberships, the plans, and what the one chosen would do. */
const worker = (memberships: CustomerMembershipsOutput, plans: PlanChangeQuote, change: PlanChangeQuote = plans) => () => {
  now.memberships = memberships
  READ.mockReset()
  READ.mockImplementation(async () => ({ kind: 'answer', answer: now.memberships }))
  QUOTE_CALL.mockReset()
  QUOTE_CALL.mockImplementation(async (_login, _membership, target) => done(target ? change : plans))
  CHANGE_CALL.mockReset()
  UNDO_CALL.mockReset()
}

const meta = {
  title: 'Account/Change plan',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/membership' } } },
  args: { children: null },
  render: (args) => (
    <AccountContext value={ACCOUNT}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell {...args} />
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

const page = (device: 'desktop' | 'mobile' | 'w320' = 'desktop') => ({
  args: {
    children: <AccountMembership token={TOKEN} rejoinAddress="/memberships-and-passes#memberships" ask={READ} askPayments={answered(NO_PAYMENTS)} writes={WRITES} cardSeam={NO_STRIPE} />,
  },
  globals: { viewport: { value: device, isRotated: false } },
})

const cardOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-membership-card]') as HTMLElement
const part = (popup: HTMLElement, name: string): HTMLElement | null => popup.querySelector(`[data-plan-change="${name}"]`)
const stepOf = (popup: HTMLElement): string | null | undefined => part(popup, 'steps')?.getAttribute('data-step')
const rowsOf = (list: Element | null): (string | null)[][] => [...(list?.querySelectorAll('[data-detail-row]') ?? [])].map((row) => [...row.children].map((child) => child.textContent))
const buttonsOf = (popup: HTMLElement): (string | null)[] => [...(part(popup, 'buttons')?.querySelectorAll('button') ?? [])].map((button) => button.textContent)
const toastOf = (canvasElement: HTMLElement): string | null | undefined => canvasElement.querySelector('[data-toast]')?.textContent
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
/** Once it has risen to where it stays. */
const risen = async (popup: HTMLElement) =>
  waitFor(
    async () => {
      const before = popup.getBoundingClientRect().top
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(popup.getBoundingClientRect().top).toBe(before)
      expect(before).toBeLessThan(window.innerHeight)
    },
    { timeout: 3000 }
  )

async function opened(canvasElement: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => expect(cardOf(canvasElement)).not.toBeNull())
  await userEvent.click(within(cardOf(canvasElement)).getByRole('button', { name: 'Change plan' }))
  const popup = await within(canvasElement).findByRole('dialog', { name: 'Change plan' })
  await waitFor(() => expect(stepOf(popup)).not.toBe('asking'))
  await risen(popup)
  return popup
}

/** Chooses a plan (and how it is paid for) and goes on to what it would do. */
async function chosen(canvasElement: HTMLElement, plan: RegExp, billing?: 'Yearly'): Promise<HTMLElement> {
  const popup = await opened(canvasElement)
  const inside = within(popup)
  if (billing) await userEvent.click(inside.getByRole('radio', { name: billing }))
  await userEvent.click(inside.getByRole('radio', { name: plan }))
  await userEvent.click(inside.getByRole('button', { name: 'Continue' }))
  await waitFor(() => expect(stepOf(popup)).toBe('confirm'))
  return popup
}

/** The card with Change plan, between Update card and Cancel membership. Left as it is. */
export const Card: Story = {
  name: 'The Membership card with Change plan',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(cardOf(canvasElement)).not.toBeNull())
    await expect([...cardOf(canvasElement).querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent)).toEqual(['Update card (••••1234)', 'Change plan', 'Cancel membership'])
  },
}

/** The plans: the one they have said first, the others to choose, Continue waiting for one. Left open. */
export const Plans: Story = {
  name: 'The plans',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', CAN_CHANGE.membershipId, null]])
    await expect(part(popup, 'current')).toHaveTextContent('You’re on Foal - Core, £45 a month.')
    await expect(within(inside.getByRole('radiogroup', { name: 'Plans' })).getAllByRole('radio')).toHaveLength(5)
    await expect(inside.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await userEvent.click(inside.getByRole('radio', { name: 'Yearly' }))
    await expect(within(inside.getByRole('radiogroup', { name: 'Plans' })).getAllByRole('radio')).toHaveLength(6)
    await userEvent.click(inside.getByRole('radio', { name: 'Monthly' }))
    await userEvent.click(inside.getByRole('radio', { name: /^Yearling - All-Access/ }))
    await expect(inside.getByRole('button', { name: 'Continue' })).toBeEnabled()
    await expect(CHANGE_CALL).not.toHaveBeenCalled()
  },
}

export const PlansMobile: Story = { ...Plans, name: 'The plans, on a phone', ...page('mobile') }

/** On the narrowest phone the site works on: nothing wider than the window, in either step. */
export const Narrow: Story = {
  name: 'On a narrow phone',
  ...page('w320'),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await noSideways()
    for (const row of popup.querySelectorAll('[data-plan-change="plans"] label')) await expect(row.scrollWidth).toBe(row.clientWidth)
    await userEvent.click(within(popup).getByRole('radio', { name: /^Yearling - All-Access/ }))
    await userEvent.click(within(popup).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(stepOf(popup)).toBe('confirm'))
    await noSideways()
    for (const row of popup.querySelectorAll('[data-detail-row]')) await expect(row.scrollWidth).toBe(row.clientWidth)
  },
}

/** A dearer plan: what is charged now, and to which card, before they confirm. Left open. */
export const Upgrade: Story = {
  name: 'A dearer plan',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    await expect(rowsOf(part(popup, 'summary'))).toContainEqual(['To pay now', '£19.35'])
    // Straight under its row, in the card's own words.
    await expect(part(popup, 'row-note')).toHaveTextContent('Unlocked when you join the Herd on the 12 March 2027')
    await expect(part(popup, 'row-note')?.previousElementSibling).toHaveTextContent('Add-on credits')
    await expect(part(popup, 'note')).toHaveTextContent('We’ll take it from your card ending 1234.')
    await expect(buttonsOf(popup)).toEqual(['Pay £19.35 and change plan', 'Back'])
    await expect(CHANGE_CALL).not.toHaveBeenCalled()
  },
}

export const UpgradeMobile: Story = { ...Upgrade, name: 'A dearer plan, on a phone', ...page('mobile') }

/** Wayne's second answer: dearer, but Peak stops at once, said before they confirm. Left open. */
export const PeakStops: Story = {
  name: 'A dearer plan without Peak',
  ...page(),
  beforeEach: worker(ONE_ALL_ACCESS, PLAN_CHOICES_FROM_ALL_ACCESS, UPGRADE_TO_CORE_QUOTE),
  play: async ({ canvasElement }) => {
    const popup = await chosen(canvasElement, /^Champion - Core/)
    await expect(part(popup, 'warning')).toHaveTextContent('Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits from today.')
  },
}

export const PeakStopsMobile: Story = { ...PeakStops, name: 'A dearer plan without Peak, on a phone', ...page('mobile') }

/** Cheaper: from the next payment. Pressed: the toast, and the card then says what it changes to. */
export const Downgrade: Story = {
  name: 'A cheaper plan, scheduled',
  ...page(),
  beforeEach: worker(ONE_ALL_ACCESS, PLAN_CHOICES_FROM_ALL_ACCESS, DOWNGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockImplementation(async () => {
      now.memberships = ONE_CHANGE_SCHEDULED
      return done(SCHEDULED)
    })
    const popup = await chosen(canvasElement, /^Foal - Core/)
    await userEvent.click(within(popup).getByRole('button', { name: 'Change at next payment' }))
    await waitFor(() => expect(toastOf(canvasElement)).toContain('Your plan will change to Foal - Core - Monthly on 12 November 2026'))
    await waitFor(() => expect(rowsOf(cardOf(canvasElement).querySelector('[data-summary-list="summary"]'))[0]).toEqual(['Changes to Foal - Core', '12 November 2026']))
    await expect(CHANGE_CALL).toHaveBeenCalledTimes(1)
  },
}

export const DowngradeConfirm: Story = {
  name: 'A cheaper plan, to confirm',
  ...page(),
  beforeEach: worker(ONE_ALL_ACCESS, PLAN_CHOICES_FROM_ALL_ACCESS, DOWNGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    await expect(buttonsOf(await chosen(canvasElement, /^Foal - Core/))).toEqual(['Change at next payment', 'Back'])
  },
}

/** Paid: one press with the figures as they came, the popup shut, the toast, the memberships read again. */
export const UpgradePaid: Story = {
  name: 'A dearer plan, paid',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockImplementation(async () => {
      now.memberships = ONE_ALL_ACCESS
      return done(UPGRADED)
    })
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    const reads = READ.mock.calls.length
    await userEvent.dblClick(within(popup).getByRole('button', { name: 'Pay £19.35 and change plan' }))
    await waitFor(() => expect(toastOf(canvasElement)).toContain('You’re now on Yearling - All-Access'))
    await expect(CHANGE_CALL).toHaveBeenCalledTimes(1)
    const [login, key, membershipId, sent] = CHANGE_CALL.mock.calls[0] as Parameters<AccountWrites['planChange']>
    await expect([login, membershipId, key.length >= 16]).toEqual(['story-login', CAN_CHANGE.membershipId, true])
    await expect(sent).toEqual({ planId: UPGRADED.planId, billing: 'monthly', confirmed: { kind: 'upgrade', amount: '19.35', price: '105.00', effectiveOn: '2026-11-02' } })
    await expect(READ.mock.calls.length).toBeGreaterThan(reads)
  },
}

/** Declined: nothing changed, the figures stay, with Update card, which opens the card's popup in its place. */
export const Declined: Story = {
  name: 'The card declined',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockResolvedValue(PLAN_CARD_DECLINED)
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Pay £19.35 and change plan' }))
    await waitFor(() => expect(part(popup, 'notice')).toHaveTextContent('Your card was declined. Nothing has been taken and your plan hasn’t changed.'))
    await expect(buttonsOf(popup)).toEqual(['Pay £19.35 and change plan', 'Update card', 'Back'])
    // Pressed again: a new press, with a key of its own (the last was answered).
    await userEvent.click(inside.getByRole('button', { name: 'Pay £19.35 and change plan' }))
    await waitFor(() => expect(CHANGE_CALL).toHaveBeenCalledTimes(2))
    await expect(CHANGE_CALL.mock.calls[0]?.[1]).not.toBe(CHANGE_CALL.mock.calls[1]?.[1])
    await userEvent.click(await inside.findByRole('button', { name: 'Update card' }))
    await expect(await within(canvasElement).findByRole('dialog', { name: 'Update card' })).toBeVisible()
    await waitFor(() => expect(popup).not.toBeVisible(), { timeout: 3000 })
  },
}

/** No card saved: the figures, and Add card in the button's place. Left open. */
export const NoCard: Story = {
  name: 'A dearer plan with no card saved',
  ...page(),
  beforeEach: worker({ memberships: [{ ...CAN_CHANGE, card: null }] }, PLAN_CHOICES, UPGRADE_NO_CARD_QUOTE),
  play: async ({ canvasElement }) => {
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    await expect(part(popup, 'notice')).toHaveTextContent('Add a card first. We’ll take the difference from it.')
    await expect(buttonsOf(popup)).toEqual(['Add card', 'Back'])
  },
}

/** No answer: the same press again keeps its key, and it is the only press left (Back leaves the popup). */
export const NoAnswer: Story = {
  name: 'No answer: pressed again, never paid twice',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockImplementation(async () => {
      now.memberships = ONE_ALL_ACCESS
      return done(UPGRADED)
    })
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    const pay = within(popup).getByRole('button', { name: 'Pay £19.35 and change plan' })
    await userEvent.click(pay)
    await waitFor(() => expect(part(popup, 'notice')).toHaveTextContent('you won’t pay twice'))
    await expect(buttonsOf(popup)).toEqual(['Pay £19.35 and change plan', 'Keep current plan'])
    await userEvent.click(pay)
    await waitFor(() => expect(toastOf(canvasElement)).toContain('You’re now on Yearling - All-Access'))
    await expect(CHANGE_CALL.mock.calls[0]?.[1]).toBe(CHANGE_CALL.mock.calls[1]?.[1])
  },
}

/** Not yet known whether the card was charged: the Worker's words alone, and no button to press again. */
export const Unconfirmed: Story = {
  name: 'The payment still being confirmed',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockResolvedValue(PLAN_UNCONFIRMED)
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £19.35 and change plan' }))
    await waitFor(() => expect(stepOf(popup)).toBe('refused'))
    await expect(within(popup).getByRole('status')).toHaveTextContent('Please don’t try again')
    await expect(buttonsOf(popup)).toEqual(['Keep current plan'])
  },
}

/** The figures changed since they were shown: the Worker's words over the new ones, to confirm again. */
export const FiguresChanged: Story = {
  name: 'The figures have changed',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_CHOICES, UPGRADE_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockResolvedValue(PLAN_FIGURES_CHANGED)
    const popup = await chosen(canvasElement, /^Yearling - All-Access/)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £19.35 and change plan' }))
    await waitFor(() => expect(buttonsOf(popup)).toEqual(['Pay £17.42 and change plan', 'Back']))
    await expect(part(popup, 'notice')).toHaveTextContent('The figures have changed since you opened this.')
  },
}

/** A member from Wix with no payment here yet: free, at once. Left open. */
export const Waiting: Story = {
  name: 'A member from Wix, waiting for a card',
  ...page(),
  beforeEach: worker(ONE_WAITING_CAN_CHANGE, PLAN_CHOICES_WAITING, WAITING_QUOTE),
  play: async ({ canvasElement }) => {
    CHANGE_CALL.mockResolvedValue(done(WAITING_CHANGED))
    const popup = await chosen(canvasElement, /^Champion - All-Access/)
    await expect(rowsOf(part(popup, 'summary'))).toContainEqual(['First payment here', '£149 on 12 November 2026'])
    await expect(buttonsOf(popup)).toEqual(['Change plan now', 'Back'])
  },
}

export const WaitingMobile: Story = { ...Waiting, name: 'A member from Wix, on a phone', ...page('mobile') }

/** A yearly member has only yearly plans, so no Monthly and Yearly. */
export const YearlyMember: Story = {
  name: 'A yearly member’s plans',
  ...page(),
  beforeEach: worker(ONE_YEARLY_CAN_CHANGE, PLAN_CHOICES_YEARLY),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getAllByRole('radio')).toHaveLength(5)
    await expect(within(popup).queryByRole('radiogroup', { name: 'How you pay' })).toBeNull()
  },
}

/** It can't be changed just now: the Worker's words alone, and the page reads the membership again. */
export const Blocked: Story = {
  name: 'It can’t be changed just now',
  ...page(),
  beforeEach: worker(ONE_CAN_CHANGE, PLAN_BLOCKED_QUOTE),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('Your membership renews today.')
    await expect(buttonsOf(popup)).toEqual(['Keep current plan'])
    await waitFor(() => expect(READ.mock.calls.length).toBeGreaterThan(1))
  },
}

/** A change still to come: what it changes to and when, with Keep current plan, sent at once. */
export const KeepPlan: Story = {
  name: 'A change still to come, undone',
  ...page(),
  beforeEach: worker(ONE_CHANGE_SCHEDULED, PLAN_CHOICES_FROM_ALL_ACCESS),
  play: async ({ canvasElement }) => {
    UNDO_CALL.mockImplementation(async () => {
      now.memberships = ONE_ALL_ACCESS
      return done({ membershipId: CAN_CHANGE.membershipId, changeId: CHANGE_ID, confirming: null })
    })
    await waitFor(() => expect(cardOf(canvasElement)).not.toBeNull())
    await userEvent.click(within(cardOf(canvasElement)).getByRole('button', { name: 'Keep current plan' }))
    await waitFor(() => expect(toastOf(canvasElement)).toContain('You’re keeping your current plan'))
    await expect(UNDO_CALL.mock.calls.map(([, , membershipId, changeId]) => [membershipId, changeId])).toEqual([[CAN_CHANGE.membershipId, CHANGE_ID]])
    await waitFor(() => expect(within(cardOf(canvasElement)).queryByRole('button', { name: 'Keep current plan' })).toBeNull())
  },
}

export const ScheduledCard: Story = {
  name: 'The card with a change still to come',
  ...page(),
  beforeEach: worker(ONE_CHANGE_SCHEDULED, PLAN_CHOICES_FROM_ALL_ACCESS),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(rowsOf(canvasElement.querySelector('[data-summary-list="summary"]'))[0]).toEqual(['Changes to Foal - Core', '12 November 2026']))
  },
}

export const ScheduledCardMobile: Story = { ...ScheduledCard, name: 'The card with a change still to come, on a phone', ...page('mobile') }
