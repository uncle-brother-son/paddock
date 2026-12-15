import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { MembershipReceiptOutput } from '@/contracts/membership-payments'
import type { AccountAsks } from '@/lib/account/api'

import { AccountShell } from './AccountShell'
import { MembershipReceipt } from './MembershipReceipt'
import { PLAN_CHANGE_RECEIPT, RENEWAL_RECEIPT, YEARLY_RECEIPT } from './sample-membership-payments'

// W94a (WQ255): a membership payment's printable receipt (/account/membership/receipts/<number>), inside the account's
// layout, which draws it on its own (no menu), as the order's receipt is drawn (components/checkout/Receipt.tsx, whose
// parts it shares: its stories in Receipt.stories.tsx). Figma draws none. All not drawn.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const RECEIPT_READ = fn<AccountAsks['membershipReceipt']>()
const NUMBER = 'TQVDRXF4-0033'

const meta = {
  title: 'Account/Membership receipt',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: `/account/membership/receipts/${NUMBER}` } } },
  args: { children: <MembershipReceipt number={NUMBER} token={TOKEN} ask={RECEIPT_READ} /> },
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

const on = (device: 'desktop' | 'mobile' | 'w320') => ({ globals: { viewport: { value: device, isRotated: false } } })

/** The receipt's read answers as the story says. */
const reads = (read: AccountAsks['membershipReceipt']) => () => {
  RECEIPT_READ.mockReset()
  RECEIPT_READ.mockImplementation(read)
}
const answers = (answer: MembershipReceiptOutput) => reads(async () => ({ kind: 'answer', answer }))

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const cells = (canvasElement: HTMLElement, name: string): string[] => [...(canvasElement.querySelector(`[${name}]`) as HTMLElement).querySelectorAll('dt, dd')].map((cell) => cell.textContent ?? '')
/** The receipt once read (the page has a heading for a screen reader while it is read). */
const receiptOf = async (canvasElement: HTMLElement): Promise<HTMLElement> => {
  await waitFor(() => expect(canvasElement.querySelector('[data-receipt]')).not.toBeNull())
  const receipt = canvasElement.querySelector('[data-receipt]') as HTMLElement
  await document.fonts.ready
  const heading = within(receipt).getByRole('heading', { level: 1, name: 'Receipt' })
  await waitFor(() => expect(document.fonts.check(fontOf(heading))).toBe(true))
  return receipt
}

/**
 * A monthly renewal: the club and its address, "Receipt", its number and day, who it was for, the plan with the month it
 * paid for and "Monthly renewal £45", "Total paid £45", "Paid by Visa •••• 4242". In Light, on its own (no menu); Print
 * and Back (not on paper) go to the browser's print and the Membership page.
 */
export const Renewal: Story = {
  name: 'A renewal (not drawn)',
  beforeEach: answers(RENEWAL_RECEIPT),
  play: async ({ canvas, canvasElement }) => {
    const receipt = await receiptOf(canvasElement)
    await expect(receipt.dataset.theme).toBe('light')
    await expect(canvasElement.querySelector('[data-account="nav"]')).toBeNull()
    for (const words of ['The Paddock Wellness Club', 'The Paddock, Old Town, Hebden Bridge, HX7 8SW', 'Receipt number: TQVDRXF4-0033', 'Date: 14 November 2026', 'Billed to', 'Bob', 'bob@gmail.com', '12 November 2026 to 12 December 2026']) {
      await expect(within(receipt).getByText(words)).toBeVisible()
    }
    await expect(within(receipt).getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Core - 4 Sessions'])
    await expect(cells(receipt, 'data-receipt-line')).toEqual(['Monthly renewal', '£45'])
    await expect(cells(receipt, 'data-receipt-totals')).toEqual(['Total paid', '£45'])
    await expect(receipt.querySelector('[data-receipt-paid-by]')?.textContent).toBe('Paid by Visa •••• 4242')
    await expect(within(receipt).queryByText(/refunded/)).toBeNull()
    // W94b (WQ258, WQ263): a full VAT receipt, as the order's: the VAT number under the address, the VAT under the total.
    await expect(within(receipt).getByText('VAT no. GB510107360')).toBeVisible()
    await expect(receipt.querySelector('[data-receipt-vat]')?.textContent).toBe('Includes VAT at 20%: £7.50')
    // The order receipt's column: no wider than 692, in the middle of the page.
    const column = receipt.firstElementChild as HTMLElement
    await expect(Math.round(box(column).width)).toBe(692)
    await expect(Math.abs(box(column).left - (box(receipt).right - box(column).right))).toBeLessThan(1)
    const print = canvas.getByRole('button', { name: 'Print or save as PDF' })
    await expect((print.parentElement as HTMLElement).className).toContain('print:hidden')
    const printed = fn()
    const before = window.print
    window.print = printed
    try {
      await userEvent.click(print)
    } finally {
      window.print = before
    }
    await expect(printed).toHaveBeenCalledTimes(1)
    await expect(canvas.getByRole('link', { name: 'Back to your membership' })).toHaveAttribute('href', '/account/membership')
    await expect(RECEIPT_READ.mock.calls).toEqual([['story-login', NUMBER]])
  },
}

/** A plan change Stripe charged for, refunded in full since: the rest of the month it paid for. */
export const PlanChangeRefunded: Story = {
  name: 'A plan change, refunded since (not drawn)',
  beforeEach: answers(PLAN_CHANGE_RECEIPT),
  play: async ({ canvasElement }) => {
    const receipt = await receiptOf(canvasElement)
    await expect(within(receipt).getByText('20 November 2026 to 12 December 2026')).toBeVisible()
    await expect(cells(receipt, 'data-receipt-line')).toEqual(['Plan change', '£14'])
    await expect(cells(receipt, 'data-receipt-totals')).toEqual(['Total paid', '£14'])
    // W94b: the VAT as at the payment, refunded since or not.
    await expect(receipt.querySelector('[data-receipt-vat]')?.textContent).toBe('Includes VAT at 20%: £2.33')
    await expect(within(receipt).getByText('This payment has since been refunded.')).toBeVisible()
  },
}

/** On a phone: a yearly renewal on Apple Pay, part refunded since; nothing runs off the side. */
export const YearlyMobile: Story = {
  name: 'A yearly renewal on Apple Pay, part refunded, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: answers(YEARLY_RECEIPT),
  play: async ({ canvasElement }) => {
    const receipt = await receiptOf(canvasElement)
    await expect(cells(receipt, 'data-receipt-line')).toEqual(['Yearly renewal', '£540'])
    // WQ265: the VAT line always with its pence, while the renewal's own figure stays "£540".
    await expect(receipt.querySelector('[data-receipt-vat]')?.textContent).toBe('Includes VAT at 20%: £90.00')
    await expect(receipt.querySelector('[data-receipt-paid-by]')?.textContent).toBe('Paid by Apple Pay')
    await expect(within(receipt).getByText('Part of this payment has since been refunded.')).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** At 320 wide: nothing runs off the side. */
export const Narrow: Story = {
  name: 'A renewal, 320 wide (not drawn)',
  ...on('w320'),
  beforeEach: answers(RENEWAL_RECEIPT),
  play: async ({ canvasElement }) => {
    await receiptOf(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Being read: the loading ring, and a heading for a screen reader; no menu. */
export const Loading: Story = {
  name: 'Being read (not drawn)',
  beforeEach: reads(() => new Promise(() => undefined)),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your receipt')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Receipt' })).toBeInTheDocument()
    await expect(canvasElement.querySelector('[data-account="nav"]')).toBeNull()
    await expect(canvasElement.querySelector('[data-receipt]')).toBeNull()
  },
}

/** Anyone else's, or no payment's: the Worker's words, and the way back to the Membership page. */
export const NotFound: Story = {
  name: 'Not found: the Worker’s words (not drawn)',
  beforeEach: reads(async () => ({ kind: 'not_found', message: 'We couldn’t find that receipt.' })),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('status')).toHaveTextContent('We couldn’t find that receipt.')
    await expect(canvas.getByRole('link', { name: 'Back to your membership' })).toHaveAttribute('href', '/account/membership')
    await expect(canvasElement.querySelector('[data-receipt]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Print or save as PDF' })).toBeNull()
  },
}

/** Stripe not answering: Try again, which asks again; the heading keeps the focus Try again gave it. */
export const Fault: Story = {
  name: 'Not read: Try again (not drawn)',
  beforeEach: reads(async () => ({ kind: 'fault' })),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(RECEIPT_READ).toHaveBeenCalledTimes(2))
    await expect(canvas.getByRole('heading', { level: 1, name: 'Receipt' })).toHaveFocus()
  },
}
