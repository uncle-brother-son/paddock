import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerPassesOutput, CustomerStoreCreditOutput } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'

import { AccountPasses, AccountStoreCredit } from './AccountMoney'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { EVERY_REASON, MORE_PASSES, NO_STORE_CREDIT, SAMPLE_PASSES, SAMPLE_STORE_CREDIT } from './sample-orders'

// W92b: the account's Passes (Figma 02 Designs - Stage 1, Light: 1089:15849, on a phone 1090:16226) and Store credit
// (1062:7815, on a phone 1089:15605), inside the account's layout, with Figma's samples (components/account/
// sample-orders.ts) and what Figma doesn't draw. Money as the site writes it (WQ123): "£30" for Figma's "£30.00".

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'passes', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
/** Where Buy a pass goes: the Session Passes cards on the page that holds them (lib/memberships/pages.ts). */
const BUY = '/memberships-and-passes#session-passes'

const meta = {
  title: 'Account/Passes and Store credit',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/passes' } } },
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

const shown = (pathname: string, children: ReactNode, device: 'desktop' | 'mobile' | 'w320' = 'desktop') => ({
  args: { children },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname } } },
  globals: { viewport: { value: device, isRotated: false } },
})

const passes = (answer: CustomerPassesOutput, buyAddress: string | null = BUY) => <AccountPasses token={TOKEN} buyAddress={buyAddress} ask={answered(answer)} />
const storeCredit = (answer: CustomerStoreCreditOutput) => <AccountStoreCredit token={TOKEN} ask={answered(answer)} />

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const passCards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-pass-card]')]
const historyItems = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-history-item]')]

// ---------------------------------------------------------------------------------------------------------------------
// Passes

/**
 * A PassCard's spacing: 16 to the title, 16 between its lines, 16 to the edge; the StatusTag 16 from the right, at the
 * top (the shared StatusTag stands centred on the title's line of capitals, about 3 higher than Figma's, which hangs
 * from the top: W92b report).
 */
const passSpacing = (card: HTMLElement): number[] => {
  const lines = [...(card.firstElementChild as HTMLElement).children] as HTMLElement[]
  const tag = card.querySelector('[data-status-tag] > span') as HTMLElement
  return [
    Math.round(box(lines[0] as HTMLElement).top - box(card).top),
    ...lines.slice(1).map((line, index) => gap(lines[index] as HTMLElement, line)),
    Math.round(box(card).bottom - box(lines[lines.length - 1] as HTMLElement).bottom),
    Math.round(box(card).right - box(tag).right),
  ]
}

/**
 * Passes (1089:15849): "Session passes", 16 on the PassList (the cards 8 apart), 16 on Buy a pass. The pass with
 * sessions left: its name, which sessions it is for, when it was bought and expires, "3 of 5 left". The used-up one:
 * its name and "Used up 30 September 2026" muted, "Used".
 */
export const Passes: Story = {
  ...shown('/account/passes', passes(SAMPLE_PASSES)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Session passes' })
    // The heading is there while the passes are read: wait for them.
    await canvas.findByText('3 of 5 left')
    await fontIn(heading)
    const [active, used] = passCards(canvasElement) as [HTMLElement, HTMLElement]
    await expect(gap(heading, active)).toBe(16)
    await expect(gap(active, used)).toBe(8)
    await expect(passSpacing(active)).toEqual([16, 16, 16, 16, 16])
    await expect(passSpacing(used)).toEqual([16, 16, 16, 16])
    for (const words of ['5 Session - All-Access', 'Used for all session types', 'Bought 12 October 2026 - Expires 12 January 2027', '3 of 5 left']) await expect(within(active).getByText(words)).toBeVisible()
    for (const words of ['5 Session - Core', 'Used up 30 September 2026', 'Used']) await expect(within(used).getByText(words)).toBeVisible()
    // Used up: its name in Text/Muted Primary, as its line.
    const [activeTitle, usedTitle] = [within(active).getByRole('heading', { level: 2 }), within(used).getByRole('heading', { level: 2 })]
    await expect(getComputedStyle(usedTitle).color).not.toBe(getComputedStyle(activeTitle).color)
    await expect(getComputedStyle(usedTitle).color).toBe(getComputedStyle(within(used).getByText('Used up 30 September 2026')).color)
    const buy = canvas.getByRole('link', { name: 'Buy a pass' })
    await expect(buy).toHaveAttribute('href', BUY)
    await expect(gap(used, buy)).toBe(16)
    await expect(Math.round(box(buy).height)).toBe(33)
  },
}

/** On a phone (1090:16226): the same at 358; the bought line wraps rather than run past the tag. */
export const PassesMobile: Story = {
  name: 'Passes, on a phone',
  ...shown('/account/passes', passes(SAMPLE_PASSES), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Session passes' }))
    await canvas.findByText('3 of 5 left')
    const [active] = passCards(canvasElement) as [HTMLElement]
    await expect(Math.round(box(active).width)).toBe(358)
    await expect(active.scrollWidth).toBe(active.clientWidth)
    const note = within(active).getByText('Bought 12 October 2026 - Expires 12 January 2027')
    const tag = active.querySelector('[data-status-tag]') as HTMLElement
    await expect(box(note).right).toBeLessThanOrEqual(box(tag).left)
  },
}

/** Not drawn: at 320. Nothing scrolls sideways. */
export const PassesNarrow: Story = {
  name: 'Passes, at 320 (not drawn)',
  ...shown('/account/passes', passes(MORE_PASSES), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Session passes' }))
    await canvas.findByText('10 of 10 left')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    await expect(passCards(canvasElement)).toHaveLength(4)
    for (const card of passCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/**
 * Not drawn: more passes, as the Worker orders them: those still to use first (soonest to expire first), then the used
 * up and the expired; an expired pass with sessions left says so ("Expired 2 June 2026", "Expired").
 */
export const MorePasses: Story = {
  name: 'Passes, one expired (not drawn)',
  ...shown('/account/passes', passes(MORE_PASSES)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByText('10 of 10 left')
    const cards = passCards(canvasElement)
    await expect(cards.map((card) => card.querySelector('[data-status-tag]')?.textContent)).toEqual(['3 of 5 left', '10 of 10 left', 'Used', 'Expired'])
    const expired = cards[3] as HTMLElement
    await expect(within(expired).getByText('Expired 2 June 2026')).toBeVisible()
    await expect(expired).toHaveAttribute('data-pass-card', 'done')
    await expect(within(cards[1] as HTMLElement).getByText('Used for Off-Peak and Core times')).toBeVisible()
  },
}

/** Not drawn: no passes. An EmptyState 16 under the heading, its words; Buy a pass under it. */
export const NoPasses: Story = {
  name: 'Passes, none (not drawn)',
  ...shown('/account/passes', passes({ passes: [] })),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Session passes' })
    await canvas.findByRole('heading', { level: 2, name: 'No session passes' })
    const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
    await expect(gap(heading, empty)).toBe(16)
    await expect(within(empty).getByRole('heading', { level: 2, name: 'No session passes' })).toBeVisible()
    await expect(within(empty).getByText('Session passes you buy will show here.')).toBeVisible()
    await expect(gap(empty, canvas.getByRole('link', { name: 'Buy a pass' }))).toBe(16)
  },
}

/** Not drawn: no page holds the Session Passes cards (Sanity): no Buy a pass, rather than a link to nowhere. */
export const PassesNoPage: Story = {
  name: 'Passes, nowhere to buy one (not drawn)',
  ...shown('/account/passes', passes(SAMPLE_PASSES, null)),
  play: async ({ canvas }) => {
    await canvas.findByText('3 of 5 left')
    await expect(canvas.queryByRole('link', { name: 'Buy a pass' })).toBeNull()
  },
}

/** Not drawn: being read, and no answer. */
export const PassesLoading: Story = {
  name: 'Passes, being read (not drawn)',
  ...shown('/account/passes', <AccountPasses token={TOKEN} buyAddress={BUY} ask={() => new Promise<AccountRead<CustomerPassesOutput>>(() => undefined)} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your session passes')).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'Buy a pass' })).toBeNull()
  },
}

export const PassesFault: Story = {
  name: 'Passes, no answer (not drawn)',
  ...shown('/account/passes', <AccountPasses token={TOKEN} buyAddress={BUY} ask={async () => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Store credit

/** The page's spacing: the heading, 16, Balance, 16, History, 16, the note; in each card, 16 all round and 16 inside. */
const creditSpacing = (canvasElement: HTMLElement): number[] => {
  const page = canvasElement.querySelector('[data-account-money="store-credit"]') as HTMLElement
  const [heading, balance, history, note] = [...page.children] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
  const inside = (card: HTMLElement) => {
    const [title, content] = [...card.children] as [HTMLElement, HTMLElement]
    return [Math.round(box(title).top - box(card).top), gap(title, content), Math.round(box(card).bottom - box(content).bottom)]
  }
  return [gap(heading, balance), gap(balance, history), gap(history, note), ...inside(balance), ...inside(history)]
}

/**
 * Store credit (1062:7815): Balance "£30" in H1; History, newest first, each a row of two halves 8 apart (what it was
 * | the day and the amount at the right), the rows 8 apart; "Store credit can be used at checkout."
 */
export const StoreCredit: Story = {
  name: 'Store credit',
  ...shown('/account/store-credit', storeCredit(SAMPLE_STORE_CREDIT)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Store credit' })
    // The heading is there while the balance is read: wait for it.
    const balance = await canvas.findByRole('region', { name: 'Balance' })
    await fontIn(heading)
    await expect(creditSpacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 16, 16, 16, 16])
    // H1: the primary font at 28px (Figma's "£30.00" is 20 high: a line of capitals).
    const figure = within(balance).getByText('£30')
    await expect(getComputedStyle(figure).fontSize).toBe('28px')
    await expect(Math.round(box(figure).height)).toBeGreaterThanOrEqual(19)
    const items = historyItems(canvasElement)
    await expect(items.map((item) => [...item.querySelectorAll('span, time')].filter((part) => part.children.length === 0).map((part) => part.textContent))).toEqual([
      ['Used on order PAD-10482', '10/11/2026', '−£12'],
      ['Booking cancelled (Contrast Therapy, 9 October)', '09/10/2026', '+£15'],
      ['Refund for order PAD-10210', '02/10/2026', '+£15'],
      ['Added by The Paddock', '12/09/2026', '+£12'],
    ])
    for (const [index, item] of items.slice(1).entries()) await expect(gap(items[index] as HTMLElement, item)).toBe(8)
    // Wide: two halves 8 apart; the day starts the right half, the amount ends it.
    const [first] = items as [HTMLElement]
    const [words, right] = [...first.children] as [HTMLElement, HTMLElement]
    await expect(Math.round(box(right).left - box(words).right)).toBe(8)
    await expect(Math.abs(box(words).width - box(right).width)).toBeLessThan(1)
    await expect(Math.round(box(first).right - box(right).right)).toBe(0)
    await expect(within(first).getByText('10/11/2026')).toHaveAttribute('datetime', '2026-11-10')
    await expect(canvas.getByText('Store credit can be used at checkout.')).toBeVisible()
  },
}

/** On a phone (1089:15605): each item what it was over the day and the amount (8 apart), the items 16 apart. */
export const StoreCreditMobile: Story = {
  name: 'Store credit, on a phone',
  ...shown('/account/store-credit', storeCredit(SAMPLE_STORE_CREDIT), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Store credit' }))
    await canvas.findByRole('region', { name: 'Balance' })
    await expect(creditSpacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 16, 16, 16, 16])
    const items = historyItems(canvasElement)
    for (const [index, item] of items.slice(1).entries()) await expect(gap(items[index] as HTMLElement, item)).toBe(16)
    const [words, right] = [...(items[0] as HTMLElement).children] as [HTMLElement, HTMLElement]
    await expect(gap(words, right)).toBe(8)
    const amount = within(right).getByText('−£12')
    await expect(Math.round(box(items[0] as HTMLElement).right - box(amount).right)).toBe(0)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * Not drawn: every other reason a balance moves (the lead's drafts): spent on a booking at the desk, an event booking
 * cancelled, money back for a booking that stayed, taken off by the club, a payment not completed, a gift card moved;
 * never a staff note or who made it (L-A11).
 */
export const EveryReason: Story = {
  name: 'Store credit, every reason (not drawn)',
  ...shown('/account/store-credit', storeCredit(EVERY_REASON)),
  play: async ({ canvas, canvasElement }) => {
    await expect(within(await canvas.findByRole('region', { name: 'Balance' })).getByText('£82.50')).toBeVisible()
    const words = historyItems(canvasElement).map((item) => (item.firstElementChild as HTMLElement).textContent)
    await expect(words).toEqual([
      'Used on booking (Contrast Therapy, 21 November)',
      'Event booking cancelled (Aufguss Session with Henry, 27 December)',
      'Refund for booking (Contrast Therapy, 26 November)',
      'Taken off by The Paddock',
      'Returned: a payment wasn’t completed',
      'Gift card •••• 7QRS moved to store credit',
      'Used on order PAD-10482',
      'Booking cancelled (Contrast Therapy, 9 October)',
      'Refund for order PAD-10210',
      'Added by The Paddock',
    ])
  },
}

export const EveryReasonMobile: Story = {
  name: 'Store credit, every reason, on a phone (not drawn)',
  ...shown('/account/store-credit', storeCredit(EVERY_REASON), 'mobile'),
  play: async ({ canvas }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Store credit' }))
    await canvas.findByRole('region', { name: 'History' })
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Not drawn: no store credit and no history: "£0", no History card, the note 16 under the balance. */
export const NoStoreCredit: Story = {
  name: 'Store credit, none (not drawn)',
  ...shown('/account/store-credit', storeCredit(NO_STORE_CREDIT)),
  play: async ({ canvas }) => {
    const balance = await canvas.findByRole('region', { name: 'Balance' })
    await expect(within(balance).getByText('£0')).toBeVisible()
    await expect(canvas.queryByRole('region', { name: 'History' })).toBeNull()
    await expect(gap(balance, canvas.getByText('Store credit can be used at checkout.'))).toBe(16)
  },
}

/** Not drawn: being read, and no answer. */
export const StoreCreditLoading: Story = {
  name: 'Store credit, being read (not drawn)',
  ...shown('/account/store-credit', <AccountStoreCredit token={TOKEN} ask={() => new Promise<AccountRead<CustomerStoreCreditOutput>>(() => undefined)} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your store credit')).toBeVisible()
  },
}

export const StoreCreditFault: Story = {
  name: 'Store credit, no answer (not drawn)',
  ...shown('/account/store-credit', <AccountStoreCredit token={TOKEN} ask={async () => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
  },
}
