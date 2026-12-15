import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { AccountAsks } from '@/lib/account/api'

import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { DATE_CHANGE_ORDER_ID, JOINED_ORDER_ID, NO_PAYMENTS, SAMPLE_PAYMENTS } from './sample-membership-payments'
import { NO_MEMBERSHIPS, ONE_ACTIVE } from './sample-memberships'
import { NO_WRITES } from './sample-writes'

// W94a (WQ255): the Membership page's payments, under the membership cards, each with its receipt. Figma draws none (no
// payment history anywhere in the account): built as Store credit's History card (1062:7815; its stories in
// AccountMoney.stories.tsx), with the samples in components/account/sample-membership-payments.ts. All not drawn.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
/** The card popup is drawn shut and never opened here; its Stripe is a fake all the same. */
const NO_STRIPE = fakeStripe()
/** The payments' read, counted. */
const PAYMENTS_READ = fn<AccountAsks['membershipPayments']>()
/** lib/account/receipt.ts's mark: an order's receipt opened from the account goes back into it. */
const RECEIPT_MARK = 'paddock.receipt.from-account'

const meta = {
  title: 'Account/Membership payments',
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

const shown = (device: 'desktop' | 'mobile' | 'w320' = 'desktop', memberships: CustomerMembershipsOutput = ONE_ACTIVE) => ({
  args: { children: <AccountMembership token={TOKEN} rejoinAddress={null} ask={answered(memberships)} askPayments={PAYMENTS_READ} writes={NO_WRITES} cardSeam={NO_STRIPE} /> },
  globals: { viewport: { value: device, isRotated: false } },
})

/** The payments' read answers as the story says. */
const reads = (read: AccountAsks['membershipPayments']) => () => {
  PAYMENTS_READ.mockReset()
  PAYMENTS_READ.mockImplementation(read)
}

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const itemsOf = (card: HTMLElement): HTMLElement[] => [...card.querySelectorAll<HTMLElement>('[data-payment-item]')]
/** An item's words, each line on its own: what it was, the card and refund, the day, the figure, and the link. */
const wordsOf = (item: HTMLElement): string[] => [...item.querySelectorAll('span, time, a')].filter((part) => part.children.length === 0).map((part) => part.textContent ?? '')
/** The card once its payments are read. */
const paymentsCard = async (canvas: { findByRole: (role: string, options: { name: string }) => Promise<HTMLElement> }): Promise<HTMLElement> => {
  const card = await canvas.findByRole('region', { name: 'Payments' })
  await waitFor(() => expect(itemsOf(card).length).toBeGreaterThan(0))
  return card
}

/** The card: 16 under the membership cards; inside, 16 all round and 16 between "Payments" and the items. */
const cardSpacing = (canvasElement: HTMLElement, card: HTMLElement): number[] => {
  const cards = canvasElement.querySelector('[data-membership-list]') as HTMLElement
  const [title, list] = [...card.children] as [HTMLElement, HTMLElement]
  return [gap(cards, card), Math.round(box(title).top - box(card).top), gap(title, list), Math.round(box(card).bottom - box(list).bottom)]
}

/**
 * Every kind, newest first: the plan change (refunded since), the renewal a retry took, the payment date change (an
 * order: no card's details kept), the renewal on Apple Pay (part refunded since) and the first payment (the order). Each
 * item a row of two halves 8 apart (the words, with the card and any refund 4 under them | the day, and the figure at
 * the right), View receipt 8 under it, the items 16 apart.
 */
export const Payments: Story = {
  name: 'Payments, every kind (not drawn)',
  ...shown(),
  beforeEach: reads(answered(SAMPLE_PAYMENTS)),
  play: async ({ canvas, canvasElement }) => {
    const card = await paymentsCard(canvas)
    const items = itemsOf(card)
    await fontIn(within(card).getByRole('heading', { level: 2, name: 'Payments' }))
    await expect(items.map(wordsOf)).toEqual([
      ['Core - 4 Sessions - Plan change', 'Visa •••• 4242 - Refunded', '20/11/2026', '£14', 'View receipt'],
      ['Core - 4 Sessions - Renewal', 'Visa •••• 4242', '14/11/2026', '£45', 'View receipt'],
      ['Core - 4 Sessions - Payment date change', '20/10/2026', '£21.94', 'View receipt'],
      ['Core - 4 Sessions - Renewal', 'Apple Pay - Part refunded', '12/10/2026', '£45', 'View receipt'],
      ['Core - 4 Sessions - First payment', 'Visa •••• 1234', '12/09/2026', '£45', 'View receipt'],
    ])
    await expect(items.map((item) => within(item).getByRole('link', { name: 'View receipt' }).getAttribute('href'))).toEqual([
      '/account/membership/receipts/TQVDRXF4-0034',
      '/account/membership/receipts/TQVDRXF4-0033',
      `/checkout/confirmation/${DATE_CHANGE_ORDER_ID}/receipt`,
      '/account/membership/receipts/TQVDRXF4-0032',
      `/checkout/confirmation/${JOINED_ORDER_ID}/receipt`,
    ])
    await expect(cardSpacing(canvasElement, card)).toEqual([16, 16, 16, 16])
    for (const [index, item] of items.slice(1).entries()) await expect(gap(items[index] as HTMLElement, item)).toBe(16)
    // Wide: two halves 8 apart and as wide as each other; the figure ends the right half; the card and refund 4 under the words.
    const [first] = items as [HTMLElement]
    const [row, link] = [...first.children] as [HTMLElement, HTMLElement]
    const [words, right] = [...row.children] as [HTMLElement, HTMLElement]
    await expect(Math.round(box(right).left - box(words).right)).toBe(8)
    await expect(Math.abs(box(words).width - box(right).width)).toBeLessThan(1)
    await expect(Math.round(box(row).right - box(within(right).getByText('£14')).right)).toBe(0)
    const [what, note] = [...words.children] as [HTMLElement, HTMLElement]
    await expect(gap(what, note)).toBe(4)
    await expect(gap(row, link)).toBe(8)
    await expect(within(first).getByText('20/11/2026')).toHaveAttribute('datetime', '2026-11-20')
    // Link 12: underlined, in Text/Muted Primary as the History's muted words.
    await expect(getComputedStyle(link).textDecorationLine).toBe('underline')
    await expect(getComputedStyle(link).color).toBe(getComputedStyle(note).color)
    await expect(PAYMENTS_READ.mock.calls).toEqual([['story-login']])
  },
}

/** On a phone: each item's words over the day and the figure (8 apart), the items 16 apart; no sideways scroll. */
export const PaymentsMobile: Story = {
  name: 'Payments, on a phone (not drawn)',
  ...shown('mobile'),
  beforeEach: reads(answered(SAMPLE_PAYMENTS)),
  play: async ({ canvas, canvasElement }) => {
    const card = await paymentsCard(canvas)
    await fontIn(within(card).getByRole('heading', { level: 2, name: 'Payments' }))
    await expect(cardSpacing(canvasElement, card)).toEqual([16, 16, 16, 16])
    const items = itemsOf(card)
    for (const [index, item] of items.slice(1).entries()) await expect(gap(items[index] as HTMLElement, item)).toBe(16)
    const [row, link] = [...(items[0] as HTMLElement).children] as [HTMLElement, HTMLElement]
    const [words, right] = [...row.children] as [HTMLElement, HTMLElement]
    await expect(gap(words, right)).toBe(8)
    await expect(gap(row, link)).toBe(8)
    await expect(Math.round(box(row).right - box(within(right).getByText('£14')).right)).toBe(0)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** At 320 wide: nothing runs off the side. */
export const PaymentsNarrow: Story = {
  name: 'Payments, 320 wide (not drawn)',
  ...shown('w320'),
  beforeEach: reads(answered(SAMPLE_PAYMENTS)),
  play: async ({ canvas }) => {
    const card = await paymentsCard(canvas)
    await fontIn(within(card).getByRole('heading', { level: 2, name: 'Payments' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const item of itemsOf(card)) await expect(Math.round(box(item).right)).toBeLessThanOrEqual(Math.round(box(card).right) - 16)
  },
}

/**
 * A payment an order took opens the order's receipt, the tab marked as the order page's Download receipt marks it (its
 * Back comes into the account); a payment's own receipt marks nothing.
 */
export const OrderReceiptMarked: Story = {
  name: 'Payments: an order’s receipt opened from here (not drawn)',
  ...shown(),
  beforeEach: reads(answered(SAMPLE_PAYMENTS)),
  play: async ({ canvas }) => {
    const items = itemsOf(await paymentsCard(canvas))
    window.sessionStorage.removeItem(RECEIPT_MARK)
    try {
      await userEvent.click(within(items[1] as HTMLElement).getByRole('link', { name: 'View receipt' }))
      await expect(window.sessionStorage.getItem(RECEIPT_MARK)).toBeNull()
      await userEvent.click(within(items[2] as HTMLElement).getByRole('link', { name: 'View receipt' }))
      await expect(window.sessionStorage.getItem(RECEIPT_MARK)).toBe(DATE_CHANGE_ORDER_ID)
    } finally {
      window.sessionStorage.removeItem(RECEIPT_MARK)
    }
  },
}

/** Being read (Stripe is asked, so it can come after the cards): "Payments" with the loading ring under the cards. */
export const PaymentsLoading: Story = {
  name: 'Payments, being read (not drawn)',
  ...shown(),
  beforeEach: reads(() => new Promise(() => undefined)),
  play: async ({ canvas, canvasElement }) => {
    const card = await canvas.findByRole('region', { name: 'Payments' })
    await expect(await within(card).findByText('Loading your payments')).toBeInTheDocument()
    await expect(canvasElement.querySelectorAll('[data-membership-card]')).toHaveLength(1)
    await expect(card.dataset.membershipPayments).toBe('loading')
  },
}

/** Stripe not read: Try again in the card, the membership card still there; pressed, the payments are asked again. */
export const PaymentsFault: Story = {
  name: 'Payments, not read: Try again (not drawn)',
  ...shown(),
  beforeEach: reads(async () => ({ kind: 'fault' })),
  play: async ({ canvas, canvasElement }) => {
    const card = await canvas.findByRole('region', { name: 'Payments' })
    const again = await within(card).findByRole('button', { name: 'Try again' })
    await expect(canvasElement.querySelectorAll('[data-membership-card]')).toHaveLength(1)
    await userEvent.click(again)
    await waitFor(() => expect(PAYMENTS_READ).toHaveBeenCalledTimes(2))
  },
}

/** No payments yet: no card, the page as drawn. */
export const NoPayments: Story = {
  name: 'Payments, none (not drawn)',
  ...shown(),
  beforeEach: reads(answered(NO_PAYMENTS)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 2, name: 'Core - 4 Sessions - Monthly' })
    await waitFor(() => expect(PAYMENTS_READ).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(canvasElement.querySelector('[data-membership-payments]')).toBeNull())
  },
}

/** No membership: no payments to ask for. */
export const NoMembership: Story = {
  name: 'Payments, no membership: not asked (not drawn)',
  ...shown('desktop', NO_MEMBERSHIPS),
  beforeEach: reads(answered(SAMPLE_PAYMENTS)),
  play: async ({ canvas }) => {
    await canvas.findByText('No membership')
    await expect(canvas.queryByRole('region', { name: 'Payments' })).toBeNull()
    await expect(PAYMENTS_READ).not.toHaveBeenCalled()
  },
}
