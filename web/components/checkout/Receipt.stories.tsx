import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import type { OrderViewOutput } from '@/contracts/order-view'
import type { OrderAsk, OrderRead } from '@/lib/confirmation/api'

import { Receipt } from './Receipt'
import { GIFT_CARD_ORDER, GUEST_ORDER, MEMBER_ORDER, PASS_ORDER, PENDING_ORDER, SAMPLE_ORDER_ID } from './sample-confirmation'

// W90c (WQ134): the order's printable receipt. Figma draws none: it is the confirmation's column and type, in Light so
// it prints dark on white. Each story answers the order read itself, as the confirmation's stories do.

const BOB: AccountState = { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard'] } }
const account = (state: AccountState): Account => ({ state, check: fn(async () => state), logOut: fn(async () => {}) })

type Frame = { answer: OrderViewOutput; who?: AccountState; link?: string | null }

let asks: OrderAsk[] = []

function Page({ answer, who = { status: 'signed_out' }, link = 'guest-token-1' }: Frame) {
  const [seams] = useState(() => {
    asks = []
    return {
      ask: async (ask: OrderAsk): Promise<OrderRead> => {
        asks.push(ask)
        return { kind: 'answer', answer }
      },
      token: async () => (who.status === 'signed_in' ? 'login-token' : null),
      linkToken: () => link,
    }
  })
  return (
    <AccountContext value={account(who)}>
      <main className="flex min-h-dvh flex-col">
        <Receipt orderId={SAMPLE_ORDER_ID} {...seams} />
      </main>
    </AccountContext>
  )
}

const meta = {
  title: 'Checkout/Receipt page',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: `/checkout/confirmation/${SAMPLE_ORDER_ID}/receipt` } } },
  globals: { theme: 'light' },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'light' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'light' }

const cells = (canvasElement: HTMLElement, name: string): string[] => [...(canvasElement.querySelector(`[${name}]`) as HTMLElement).querySelectorAll('dt, dd')].map((cell) => cell.textContent ?? '')

/** A guest's receipt, read by the link's token the tab keeps: the club, the order number and date, every line and figure, and the card that paid. */
export const GuestReceipt: Story = {
  name: 'A guest’s receipt',
  args: { answer: GUEST_ORDER },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Receipt' })
    await expect(canvas.getByText('The Paddock Wellness Club')).toBeVisible()
    await expect(canvas.getByText('The Paddock, Old Town, Hebden Bridge, HX7 8SW')).toBeVisible()
    await expect(canvas.getByText('Order number: PAD-10482')).toBeVisible()
    await expect(canvas.getByText('Date: 1 November 2026')).toBeVisible()
    await expect(canvas.getByText('bob@gmail.com')).toBeVisible()
    // Every line the order bought, in the confirmation's order, each with its own lines and figures.
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Contrast Therapy', 'Aufguss Session with Henry', 'The Paddock T-Shirt', 'Gift Card'])
    await expect(canvas.getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people')).toBeVisible()
    await expect(canvas.getByText('One Towel Hire × 1')).toBeVisible()
    await expect(cells(canvasElement, 'data-receipt-totals')).toEqual(['Subtotal', '£188', 'Standard UK Delivery', '£5', 'Total paid', '£193'])
    // W94b (WQ258, WQ263): a full VAT receipt: the club's VAT number under its address, the VAT under the total.
    await expect(canvas.getByText('VAT no. GB510107360')).toBeVisible()
    await expect(canvasElement.querySelector('[data-receipt-vat]')?.textContent).toBe('Includes VAT at 20%: £22.17')
    await expect(canvasElement.querySelector('[data-receipt-paid-by]')?.textContent).toBe('Paid by Visa •••• 1234')
    // In Light, so it prints as dark words on white; and its two buttons are not printed.
    await expect((canvasElement.querySelector('[data-receipt]') as HTMLElement).dataset.theme).toBe('light')
    const print = canvas.getByRole('button', { name: 'Print or save as PDF' })
    await expect((print.parentElement as HTMLElement).className).toContain('print:hidden')
    // The button is the browser's own Print.
    const realPrint = window.print
    const printed = fn()
    window.print = printed
    try {
      await userEvent.click(print)
    } finally {
      window.print = realPrint
    }
    await expect(printed).toHaveBeenCalledTimes(1)
    await expect(canvas.getByRole('link', { name: 'Back to your order' })).toHaveAttribute('href', `/checkout/confirmation/${SAMPLE_ORDER_ID}`)
    // Asked as the confirmation asks: by the link's token, in the request's body.
    await expect(asks).toEqual([{ orderId: SAMPLE_ORDER_ID, by: 'link', token: 'guest-token-1' }])
    // Never a gift card's code: the read holds none.
    await expect(canvas.getByText('Digital')).toBeVisible()
  },
}

export const MemberReceiptPhone: Story = {
  name: 'A member’s receipt, phone',
  args: { answer: MEMBER_ORDER, who: BOB, link: null },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Receipt' })
    await expect(cells(canvasElement, 'data-receipt-totals')).toEqual(['Subtotal', '£63', 'Session credits', '1', 'Store credit', '−£12', 'Total paid', '£51'])
    await expect(canvas.getByText('1 credit')).toBeVisible()
    await expect(asks.map((ask) => ask.by)).toEqual(['login'])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Nothing was left for a card (store credit paid it all): the receipt says so. */
export const NothingByCard: Story = {
  name: 'Nothing paid by card',
  args: { answer: PASS_ORDER, who: BOB, link: null },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Receipt' })
    await expect(canvasElement.querySelector('[data-receipt-paid-by]')?.textContent).toBe('No card payment was taken for this order.')
    // W94b (WQ263): how it was paid changes nothing: the pass carries VAT all the same.
    await expect(canvasElement.querySelector('[data-receipt-vat]')?.textContent).toBe('Includes VAT at 20%: £11.67')
  },
}

/** W94b (WQ263, not drawn): a gift card alone carries no VAT (it is due when the card is spent): the receipt says so. */
export const GiftCardAlone: Story = {
  name: 'A gift card alone: no VAT',
  args: { answer: GIFT_CARD_ORDER, who: BOB, link: null },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Receipt' })
    await expect(canvas.getByText('VAT no. GB510107360')).toBeVisible()
    await expect(cells(canvasElement, 'data-receipt-totals')).toEqual(['Subtotal', '£60', 'Total paid', '£60'])
    await expect(canvasElement.querySelector('[data-receipt-vat]')?.textContent).toBe('No VAT on this receipt')
  },
}

/** Anything but a paid order is the confirmation page's to show: the receipt goes there, with no token in the address. */
export const NotPaidYet: Story = {
  name: 'Not a paid order: the confirmation page shows why',
  args: { answer: PENDING_ORDER },
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(getRouter().replace).toHaveBeenCalledWith(`/checkout/confirmation/${SAMPLE_ORDER_ID}`, { transitionTypes: ['page'] }))
    await expect(canvasElement.querySelector('[data-receipt]')).toBeNull()
  },
}
