import { fontOf, heardNow, toastSaid, toastSaysNow, whenPartSpeaks } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerOrdersOutput, CustomerResendOutput } from '@/contracts/customer-account'
import type { OrderViewOutput } from '@/contracts/order-view'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountOrder, AccountOrders } from './AccountOrders'
import { AccountShell } from './AccountShell'
import { answered, SAMPLE_ACCOUNT_PICTURES } from './sample-bookings'
import { DESK_CHARGES_ORDER, DESK_MEMBERSHIP_ORDER, DESK_ORDER, DESK_ORDERS, GONE_ORDER, PRIVATE_HIRE_ORDER, SAMPLE_ORDERS, WEBSITE_ORDER } from './sample-orders'
import { NO_WRITES, refused, SENT } from './sample-writes'

// W92b: the account's Orders (Figma 02 Designs - Stage 1, Light: Orders 1061:7629, on a phone 1090:18914) and an
// order's own page (Order detail 1061:7769, on a phone 1110:12333), inside the account's layout, with Figma's samples
// and the desk's shapes (components/account/sample-orders.ts). The Worker's answers are given at once; the login is a
// story's own. Money as the site writes it (WQ123): "£161" for Figma's "£161.00".

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'passes', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const HELP = 'hello@thepaddockwellnessclub.co.uk'

/** W92e: Resend gift card's press (the story says how it answers). */
const GIFT_CARD = fn<AccountWrites['giftCard']>(async () => SENT)

const meta = {
  title: 'Account/Orders',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/orders' } } },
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

/** A page at its address, on a desktop, a phone (390) or the narrowest phone the site works on (320). */
const shown = (pathname: string, children: ReactNode, device: 'desktop' | 'mobile' | 'w320' = 'desktop') => ({
  args: { children },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname } } },
  globals: { viewport: { value: device, isRotated: false } },
})

const list = (answer: CustomerOrdersOutput) => <AccountOrders token={TOKEN} ask={answered(answer)} />
const page = (answer: OrderViewOutput, helpEmail: string | null = HELP) => <AccountOrder orderId={answer.orderId} helpEmail={helpEmail} askPictures={PICTURES} token={TOKEN} ask={answered(answer)} />

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const orderCards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-order-card]')]
const purchaseCards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-purchase-card]')]
/** A card's title, its tag and its rows' words (each row's label, note and figure, as drawn), as read. */
const wordsOf = (card: HTMLElement) => [
  within(card).getByRole('heading', { level: 2 }).textContent,
  card.querySelector('[data-status-tag]')?.textContent ?? null,
  [...card.querySelectorAll('[data-purchase-row]')].map((row) =>
    [...row.querySelectorAll('span')]
      .filter((part) => part.children.length === 0)
      .map((part) => part.textContent)
      .join(' | ')
  ),
]

// ---------------------------------------------------------------------------------------------------------------------
// The list

/**
 * Orders (1061:7629): "Orders (4)", 16 on its line, 32 on the OrderList, the cards 8 apart, newest first, each with
 * View order. A checkout still being paid, or one that failed, is in nobody's list (the Worker's read).
 */
export const Orders: Story = {
  ...shown('/account/orders', list(SAMPLE_ORDERS)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Orders (4)' })
    await fontIn(heading)
    const intro = canvas.getByText('Everything you’ve bought online or at The Paddock.')
    await expect(gap(heading, intro)).toBe(16)
    const cards = orderCards(canvasElement)
    await expect(cards).toHaveLength(4)
    await expect(gap(intro, cards[0] as HTMLElement)).toBe(32)
    for (const [index, card] of cards.slice(1).entries()) await expect(gap(cards[index] as HTMLElement, card)).toBe(8)
    await expect(cards.map((card) => within(card).getByRole('heading', { level: 2 }).textContent)).toEqual([
      'Order number: PAD-10482',
      'Order number: PAD-10391',
      'Order number: PAD-10210',
      'Order number: PAD-10305',
    ])
    await expect(cards.map((card) => card.querySelector('[data-status-tag]')?.textContent)).toEqual(['Dispatched', 'Paid', 'Refunded', 'Paid'])
    const [first, desk] = cards as [HTMLElement, HTMLElement]
    await expect(within(first).getByText('Tuesday 10 November 2026 - Online')).toBeVisible()
    await expect(within(desk).getByText('Wednesday 28 October 2026 - At The Paddock')).toBeVisible()
    await expect(within(desk).getByText('High Brown Knoll × 1')).toBeVisible()
    await expect(within(first).getByRole('link', { name: 'View order' })).toHaveAttribute('href', '/account/orders/order-10482')
    // The cards are the column's width (Figma's 881).
    await expect(Math.round(box(first).width)).toBe(Math.round(box(heading.parentElement as HTMLElement).width))
  },
}

/** On a phone (1090:18914): the same at 358; nothing wider than its card. */
export const OrdersMobile: Story = {
  name: 'Orders, on a phone',
  ...shown('/account/orders', list(SAMPLE_ORDERS), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Orders (4)' }))
    const cards = orderCards(canvasElement)
    await expect(Math.round(box(cards[0] as HTMLElement).width)).toBe(358)
    for (const card of cards) await expect(card.scrollWidth).toBe(card.clientWidth)
    await expect(gap(cards[0] as HTMLElement, cards[1] as HTMLElement)).toBe(8)
  },
}

/** Not drawn: at 320. Nothing scrolls sideways. */
export const OrdersNarrow: Story = {
  name: 'Orders, at 320 (not drawn)',
  ...shown('/account/orders', list(SAMPLE_ORDERS), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Orders (4)' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of orderCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/**
 * Not drawn: orders made at the Paddock's desk, as the live ones are (briefs/W92b-report.md): paid in parts and part
 * refunded since (its two smoothies a line each), a yearly membership, a payment date change, a guest's seat paid
 * towards a booking another order made, a physical gift card collected, an older membership line that names no plan.
 */
export const DeskOrders: Story = {
  name: 'Orders, made at the Paddock (not drawn)',
  ...shown('/account/orders', list(DESK_ORDERS)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Orders (6)' })
    const cards = orderCards(canvasElement)
    await expect(cards.map((card) => card.querySelector('[data-status-tag]')?.textContent)).toEqual(['Part refunded', 'Paid', 'Paid', 'Paid', 'Collected', 'Paid'])
    const [split, yearly, change, towards, gift, older] = cards as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(within(split).getByText('3 items')).toBeVisible()
    await expect(within(split).getByText('£34')).toBeVisible()
    await expect(within(yearly).getByText('Herd - All-Access membership - first year')).toBeVisible()
    await expect(within(yearly).getByText('£1,600')).toBeVisible()
    await expect(within(change).getByText('Foal - Core membership payment date change')).toBeVisible()
    await expect(within(towards).getByText('Payment towards Contrast Therapy')).toBeVisible()
    await expect(within(gift).getByText('Gift card £50')).toBeVisible()
    await expect(within(older).getByText('Membership')).toBeVisible()
    for (const card of cards) await expect(within(card).getByText(/ - At The Paddock$/)).toBeVisible()
  },
}

/** Not drawn: no orders yet. An EmptyState 32 under the intro, its own words and no button. */
export const NoOrders: Story = {
  name: 'Orders, none yet (not drawn)',
  ...shown('/account/orders', list({ orders: [] })),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Orders (0)' })
    const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
    await expect(gap(canvas.getByText('Everything you’ve bought online or at The Paddock.'), empty)).toBe(32)
    await expect(within(empty).getByRole('heading', { level: 2, name: 'No orders yet' })).toBeVisible()
    await expect(within(empty).getByText('Everything you buy online or at The Paddock will show here.')).toBeVisible()
    await expect(within(empty).queryByRole('link')).toBeNull()
    await expect(heading).toBeVisible()
  },
}

/** Not drawn: being read. The page's heading without a count, and the words. */
export const OrdersLoading: Story = {
  name: 'Orders, being read (not drawn)',
  ...shown('/account/orders', <AccountOrders token={TOKEN} ask={() => new Promise<AccountRead<CustomerOrdersOutput>>(() => undefined)} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your orders')).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible()
  },
}

/** Not drawn: no answer. The words and Try again, which asks again. */
export const OrdersFault: Story = {
  name: 'Orders, no answer (not drawn)',
  ...shown('/account/orders', null),
  render: (args) => {
    let asked = 0
    const ask = async (): Promise<AccountRead<CustomerOrdersOutput>> => (asked++ === 0 ? { kind: 'fault' } : { kind: 'answer', answer: SAMPLE_ORDERS })
    return (
      <AccountContext value={ACCOUNT}>
        <main className="flex min-h-dvh flex-col">
          <AccountShell {...args}>
            <AccountOrders token={TOKEN} ask={ask} />
          </AccountShell>
        </main>
      </AccountContext>
    )
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(await canvas.findByRole('heading', { level: 1, name: 'Orders (4)' })).toBeVisible()
  },
}

/** The first read fails; the next waits for ever (the page is being read again). */
const faultThenReading = (args: { children?: ReactNode }) => {
  let asked = 0
  const ask = (): Promise<AccountRead<CustomerOrdersOutput>> => (asked++ === 0 ? Promise.resolve({ kind: 'fault' }) : new Promise(() => undefined))
  return (
    <AccountContext value={ACCOUNT}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell {...args}>
          <AccountOrders token={TOKEN} ask={ask} />
        </AccountShell>
      </main>
    </AccountContext>
  )
}

/**
 * W92z2 (M-a11y 1): the page's fault is read out. It comes together with its words, so it is an alert, which a screen
 * reader reads as it arrives (a status made at that moment is often skipped).
 */
export const OrdersFaultReadOut: Story = {
  name: 'Orders, no answer: read out (not drawn)',
  ...shown('/account/orders', null),
  render: faultThenReading,
  play: async ({ canvas, canvasElement }) => {
    const alert = await canvas.findByRole('alert')
    await expect(alert).toHaveTextContent('We couldn’t load this just now. Please try again.')
    await expect(alert.parentElement).toBe(canvasElement.querySelector('[data-account-read="fault"]'))
    await expect(heardNow(alert)).toBe(true)
  },
}

/**
 * W92z2 (N-screens 5): the words of a page being read are put into an element that is already in the page, empty, so a
 * screen reader reads them out. Asked as Try again has the page read again.
 */
export const OrdersReadAgainSaid: Story = {
  name: 'Orders, read again: the loading words are put into an element already there (not drawn)',
  ...shown('/account/orders', null),
  render: faultThenReading,
  play: async ({ canvas, canvasElement }) => {
    const again = await canvas.findByRole('button', { name: 'Try again' })
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).toBeNull()
    const loading = whenPartSpeaks(canvasElement, '[data-account-read="loading"] [data-busy-note]')
    await userEvent.click(again)
    await expect(await loading).toEqual({ words: 'Loading your orders', thereFirst: true })
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// An order's page

/**
 * The page's spacing, top to bottom: the BackLink's words, 32, the PageIntro (16 inside), 32, the cards (8 apart), 32,
 * the totals (rows 8 apart, 12 on Total paid), 32, the buttons, 32, the note on refunds.
 */
const pageSpacing = (canvasElement: HTMLElement) => {
  const order = canvasElement.querySelector('[data-account-order]') as HTMLElement
  const back = within(order.querySelector('[data-back-link]') as HTMLElement).getByText('Back to orders')
  const intro = order.querySelector('[data-page-intro]') as HTMLElement
  const [heading, placed] = [intro.querySelector('h1') as HTMLElement, intro.querySelector('p') as HTMLElement]
  const list = order.querySelector('[data-order-cards]') as HTMLElement
  const cards = [...list.querySelectorAll<HTMLElement>('[data-purchase-card]')]
  const totals = order.querySelector('[data-order-totals]') as HTMLElement
  const rows = [...totals.querySelectorAll<HTMLElement>('[data-detail-row]')]
  const total = totals.querySelector('[data-order-total]') as HTMLElement
  const actions = order.querySelector('[data-order-actions]') as HTMLElement
  const note = actions.nextElementSibling as HTMLElement
  return [
    gap(back, intro),
    gap(heading, placed),
    gap(intro, list),
    ...cards.slice(1).map((card, index) => gap(cards[index] as HTMLElement, card)),
    gap(list, totals),
    ...rows.slice(1).map((row, index) => gap(rows[index] as HTMLElement, row)),
    gap(rows[rows.length - 1] as HTMLElement, total),
    gap(totals, actions),
    gap(actions, note),
  ]
}

/**
 * Order detail (1061:7769): Back to orders; "Order number: PAD-10482" and its day; the confirmation's four cards as
 * the order stands now (a session to come with Add to calendar and View booking, an event at the member's price with
 * View event, the T-shirt Preparing with where it goes, the gift card Sent, with Resend gift card 16 under where it
 * went: W92e, G5); the totals, "Total paid (Visa •••• 1234)"; Download receipt and Get help with this order; the note on
 * refunds.
 */
export const WebsiteOrder: Story = {
  name: 'Order, online',
  ...shown('/account/orders/order-10482', page(WEBSITE_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10482' })
    await fontIn(heading)
    await expect(canvas.getByRole('link', { name: 'Back to orders' })).toHaveAttribute('href', '/account/orders')
    await expect(canvas.getByText('Tuesday 10 November 2026 - Online')).toBeVisible()
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-purchase-picture] img')).toHaveLength(2))
    await expect(pageSpacing(canvasElement)).toEqual([32, 16, 32, 8, 8, 8, 32, 8, 8, 8, 12, 32, 32])
    const cards = purchaseCards(canvasElement)
    await expect(cards.map(wordsOf)).toEqual([
      ['Contrast Therapy', 'Upcoming', ['Your place | (Waiver accepted) | 1 credit', 'Jim Test | (Waiting on waiver) | £15', 'One Towel Hire × 1 | (Ready on arrival) | £3']],
      ['Aufguss Session with Henry', 'Upcoming', ['Your place - Member price | (Waiver accepted) | £20', 'Jim Test | (Waiting on waiver) | £25']],
      ['The Paddock T-Shirt', 'Preparing', ['Brown - Medium - × 1 | £45']],
      ['Gift Card', 'Sent', ['Digital | £60']],
    ])
    const [session, event, tee, gift] = cards as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(within(session).getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people')).toBeVisible()
    await expect(within(session).getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(within(session).getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/account/bookings/booking-1')
    await expect(within(event).getByText('16:00 - Sunday 27 December - 2 people')).toBeVisible()
    await expect(within(event).getByRole('link', { name: 'View event' })).toHaveAttribute('href', '/account/events/event-booking-1')
    for (const words of ['We’ll email you when it’s on its way.', 'Standard UK Delivery', '12 Market Street, Hebden Bridge, HX7 6AA']) await expect(within(tee).getByText(words)).toBeVisible()
    const sentTo = within(gift).getByText('Sent to Sam at sam@gmail.com with your message')
    const resend = within(gift).getByRole('button', { name: 'Resend gift card' })
    await expect(gap(sentTo, resend)).toBe(16)
    await expect(Math.round(box(resend).left - box(sentTo).left)).toBe(0)
    await expect(getComputedStyle(resend).textDecorationLine).toBe('underline')
    // Only the gift card the Worker says can be sent again.
    await expect(canvas.getAllByRole('button', { name: /resend/i })).toHaveLength(1)
    const totals = within(canvasElement.querySelector('[data-order-totals]') as HTMLElement)
    for (const [label, value] of [
      ['Subtotal', '£168'],
      ['Session credits', '1'],
      ['Standard UK Delivery', '£5'],
      ['Store credit', '−£12'],
    ]) {
      await expect(totals.getByText(label as string)).toBeVisible()
      await expect(totals.getByText(value as string)).toBeVisible()
    }
    const total = canvasElement.querySelector('[data-order-total]') as HTMLElement
    await expect(total.textContent).toBe('Total paid (Visa •••• 1234)£161')
    const [label, note, value] = [...total.children] as [HTMLElement, HTMLElement, HTMLElement]
    await expect(Math.round(box(note).left - box(label).right)).toBe(8)
    await expect(Math.round(box(total).right - box(value).right)).toBe(0)
    await expect(getComputedStyle(label).fontSize).toBe('14px')
    const receipt = canvas.getByRole('link', { name: 'Download receipt' })
    const help = canvas.getByRole('link', { name: 'Get help with this order' })
    await expect(receipt).toHaveAttribute('href', '/checkout/confirmation/order-10482/receipt')
    await expect(help).toHaveAttribute('href', `mailto:${HELP}?subject=Help%20with%20order%20PAD-10482`)
    await expect(Math.round(box(help).left - box(receipt).right)).toBe(8)
    await expect(canvas.getByText('Refunds to your card are handled by our team. Cancelling a booking yourself adds the amount to your store credit.')).toBeVisible()
    // Batch 1: nothing else to change here.
    await expect(canvas.queryByRole('button', { name: /cancel|move/i })).toBeNull()
  },
}

/**
 * W92e (G5): Resend gift card pressed: the order and the gift card are sent, then "Gift card sent to Sam" in a toast
 * (the lead's words). A fourth in a day: the Worker's words (L-A10), in the error toast. No answer: the page's own
 * words, and the same press again keeps its key (no second email if the first went).
 */
export const WebsiteOrderResendGiftCard: Story = {
  name: 'Order, online, Resend gift card',
  ...shown(
    '/account/orders/order-10482',
    <AccountOrder orderId={WEBSITE_ORDER.orderId} helpEmail={HELP} askPictures={PICTURES} token={TOKEN} ask={answered(WEBSITE_ORDER)} writes={{ ...NO_WRITES, giftCard: GIFT_CARD }} />
  ),
  play: async ({ canvas, canvasElement }) => {
    GIFT_CARD.mockReset()
    GIFT_CARD.mockResolvedValueOnce(SENT)
      .mockResolvedValueOnce(refused('This gift card has been sent 3 times today. Please try again tomorrow.', 'daily_limit'))
      .mockResolvedValueOnce({ kind: 'no_answer' })
      .mockResolvedValue(SENT)
    const resend = await canvas.findByRole('button', { name: 'Resend gift card' })
    await userEvent.click(resend)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Gift card sent to Sam')
    const [, firstKey, orderId, giftCardId] = GIFT_CARD.mock.calls[0] as [string, string, string, string]
    await expect([orderId, giftCardId]).toEqual([WEBSITE_ORDER.orderId, 'gift-card-1'])
    await userEvent.click(resend)
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('This gift card has been sent 3 times today. Please try again tomorrow.')
    await userEvent.click(resend)
    await waitFor(() => expect(toastSaysNow(canvasElement)).toBe('Couldn’t send the email. Please try again.'))
    await userEvent.click(resend)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Gift card sent to Sam')
    const keys = GIFT_CARD.mock.calls.map((call) => call[1])
    // A new key after an answer (the first, the refusal); the same one again after no answer.
    await expect(new Set([firstKey, keys[1], keys[2]]).size).toBe(3)
    await expect(keys[3]).toBe(keys[2])
  },
}

/** W92e2: Figma's online order with a second digital gift card, to Lee (not drawn): a Resend gift card on each. */
const TWO_GIFT_CARDS: OrderViewOutput =
  WEBSITE_ORDER.order !== null
    ? {
        ...WEBSITE_ORDER,
        order: {
          ...WEBSITE_ORDER.order,
          giftCards: [
            ...WEBSITE_ORDER.order.giftCards,
            { amount: '25.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Lee', recipientEmail: 'lee@gmail.com', withMessage: false, refunded: false, giftCardId: 'gift-card-3', resend: true },
          ],
        },
      }
    : WEBSITE_ORDER

/**
 * W92e2: one press at a time. While Sam's gift card is being sent again (its ring), Lee's Resend gift card is shown
 * unavailable (no ring) and pressing it sends nothing; once Sam's is answered, Lee's can be pressed.
 */
export const WebsiteOrderResendOneAtATime: Story = {
  name: 'Order, two gift cards, one press at a time',
  ...shown(
    '/account/orders/order-10482',
    <AccountOrder orderId={WEBSITE_ORDER.orderId} helpEmail={HELP} askPictures={PICTURES} token={TOKEN} ask={answered(TWO_GIFT_CARDS)} writes={{ ...NO_WRITES, giftCard: GIFT_CARD }} />
  ),
  play: async ({ canvas, canvasElement }) => {
    let answer: (result: AccountWrite<CustomerResendOutput>) => void = () => {}
    GIFT_CARD.mockReset()
    GIFT_CARD.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    ).mockResolvedValue(SENT)
    const [sam, lee] = (await canvas.findAllByRole('button', { name: 'Resend gift card' })) as [HTMLElement, HTMLElement]
    await userEvent.click(sam)
    await waitFor(() => expect(sam).toHaveAttribute('aria-busy', 'true'))
    await expect(lee).toHaveAttribute('aria-disabled', 'true')
    await expect(lee).not.toHaveAttribute('aria-busy')
    await userEvent.click(lee)
    await expect(GIFT_CARD).toHaveBeenCalledTimes(1)

    answer(SENT)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Gift card sent to Sam')
    await waitFor(() => expect(lee).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(lee)
    await waitFor(() => expect(GIFT_CARD).toHaveBeenCalledTimes(2))
    await expect((GIFT_CARD.mock.calls[1] as [string, string, string, string])[3]).toBe('gift-card-3')
  },
}

/** On a phone (1110:12333): the cards 358 wide; the buttons side by side while they fit; nothing wider than the page. */
export const WebsiteOrderMobile: Story = {
  name: 'Order, online, on a phone',
  ...shown('/account/orders/order-10482', page(WEBSITE_ORDER), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10482' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    const cards = purchaseCards(canvasElement)
    for (const card of cards) {
      await expect(Math.round(box(card).width)).toBe(358)
      await expect(card.scrollWidth).toBe(card.clientWidth)
    }
    await expect(pageSpacing(canvasElement)).toEqual([32, 16, 32, 8, 8, 8, 32, 8, 8, 8, 12, 32, 32])
    // The BackLink is the column's width (Figma draws it 924 wide in the phone frame: a slip).
    const back = canvasElement.querySelector('[data-back-link]') as HTMLElement
    await expect(box(back).right).toBeLessThanOrEqual(box(cards[0] as HTMLElement).right)
  },
}

/** Not drawn: at 320. Nothing scrolls sideways; the two buttons under each other once they no longer fit. */
export const WebsiteOrderNarrow: Story = {
  name: 'Order, online, at 320 (not drawn)',
  ...shown('/account/orders/order-10482', page(WEBSITE_ORDER), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10482' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of purchaseCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
    const actions = canvasElement.querySelector('[data-order-actions]') as HTMLElement
    await expect(actions.scrollWidth).toBe(actions.clientWidth)
  },
}

/**
 * Not drawn: an order at the Paddock's desk paid in parts (store credit, then the card reader and cash) and part
 * refunded since: "At The Paddock"; the session past (no Add to calendar; the guest who never signed, where the link
 * went); one smoothie Paid, the other Refunded; "Total paid (Card)" (the reader keeps no card's details); under it,
 * "Part of this order has since been refunded."
 */
export const DeskOrder: Story = {
  name: 'Order, at the Paddock, paid in parts and part refunded (not drawn)',
  ...shown('/account/orders/order-10023', page(DESK_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10023' }))
    await expect(canvas.getByText('Thursday 19 November 2026 - At The Paddock')).toBeVisible()
    await expect(purchaseCards(canvasElement).map(wordsOf)).toEqual([
      ['Contrast Therapy', 'Past', ['Your place | (Waiver accepted) | £15', 'Jim Test | (Waiver sent to jim@gmail.com) | £15']],
      ['High Brown Knoll', 'Paid', ['× 1 | £6']],
      ['High Brown Knoll', 'Refunded', ['× 1 | £6']],
    ])
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    await expect(canvas.getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/account/bookings/booking-10023')
    await expect((canvasElement.querySelector('[data-order-total]') as HTMLElement).textContent).toBe('Total paid (Card)£34')
    const refunded = canvas.getByText('Part of this order has since been refunded.')
    await expect(gap(canvasElement.querySelector('[data-order-total]') as HTMLElement, refunded)).toBe(12)
    const totals = within(canvasElement.querySelector('[data-order-totals]') as HTMLElement)
    await expect(totals.getByText('−£8')).toBeVisible()
  },
}

export const DeskOrderMobile: Story = {
  name: 'Order, at the Paddock, paid in parts and part refunded, on a phone (not drawn)',
  ...shown('/account/orders/order-10023', page(DESK_ORDER), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10023' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of purchaseCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: a yearly membership sold at the desk for cash: the membership's card and its button; "Total paid (Cash)". */
export const DeskMembership: Story = {
  name: 'Order, a membership at the Paddock in cash (not drawn)',
  ...shown('/account/orders/order-10026', page(DESK_MEMBERSHIP_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10026' })
    await expect(purchaseCards(canvasElement).map(wordsOf)).toEqual([['Herd - All-Access', 'Active', ['Membership | £1,600 a year']]])
    await expect(canvas.getByRole('link', { name: 'Manage Membership' })).toHaveAttribute('href', '/account/membership')
    await expect((canvasElement.querySelector('[data-order-total]') as HTMLElement).textContent).toBe('Total paid (Cash)£1,600')
  },
}

/** Not drawn: a payment date change with its new date, and money paid towards a booking another order made. */
export const DeskCharges: Story = {
  name: 'Order, a payment date change and a payment towards a booking (not drawn)',
  ...shown('/account/orders/order-10034', page(DESK_CHARGES_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10034' })
    await expect(purchaseCards(canvasElement).map(wordsOf)).toEqual([
      ['Foal - Core', 'Paid', ['Payment date change | £10']],
      ['Contrast Therapy', 'Upcoming', ['Paid towards this booking | £15']],
    ])
    await expect(canvas.getByText('New payment date 5 December 2026')).toBeVisible()
  },
}

/** Not drawn: what has gone: a T-shirt posted (Dispatched, how and where) and a gift card handed over (Collected). */
export const GoneOrder: Story = {
  name: 'Order, dispatched and collected (not drawn)',
  ...shown('/account/orders/order-10030', page(GONE_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10030' })
    // The colour comes with the pictures (Sanity), a moment after the order: wait for it.
    await canvas.findByText('Brown - Medium - × 1')
    await expect(purchaseCards(canvasElement).map(wordsOf)).toEqual([
      ['The Paddock T-Shirt', 'Dispatched', ['Brown - Medium - × 1 | £45']],
      ['Gift Card', 'Collected', ['Physical | £50']],
    ])
    await expect(canvas.queryByText('We’ll email you when it’s on its way.')).toBeNull()
    await expect((canvasElement.querySelector('[data-order-total]') as HTMLElement).textContent).toBe('Total paid (Apple Pay)£100')
  },
}

/**
 * Not drawn (WQ199): a private hire at the desk on the card reader (PAD-10021's shape). Priced as a whole, its price
 * is its own row, first ("Private hire £105"); its place carries no figure; "Total paid (Card)".
 */
export const PrivateHire: Story = {
  name: 'Order, a private hire at the Paddock (not drawn)',
  ...shown('/account/orders/order-10021', page(PRIVATE_HIRE_ORDER)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10021' }))
    await expect(canvas.getByText('Thursday 22 October 2026 - At The Paddock')).toBeVisible()
    await expect(purchaseCards(canvasElement).map(wordsOf)).toEqual([['Contrast Therapy - Private 60 min', 'Past', ['Private hire | £105', 'Your place', 'High Brown Knoll × 1 | £5']]])
    await expect(canvas.getByText('11:45 - Friday 23 October - 60 min - Private - Core - 1 person')).toBeVisible()
    await expect((canvasElement.querySelector('[data-order-total]') as HTMLElement).textContent).toBe('Total paid (Card)£110')
  },
}

export const PrivateHireMobile: Story = {
  name: 'Order, a private hire at the Paddock, on a phone (not drawn)',
  ...shown('/account/orders/order-10021', page(PRIVATE_HIRE_ORDER), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10021' }))
    await expect(canvas.getByText('Private hire')).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of purchaseCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** While the club's reply address isn't set, Get help is left out; Download receipt stays. */
export const NoHelpAddress: Story = {
  name: 'Order, no reply address (not drawn)',
  ...shown('/account/orders/order-10482', page(WEBSITE_ORDER, null)),
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10482' })
    await expect(canvas.getByRole('link', { name: 'Download receipt' })).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'Get help with this order' })).toBeNull()
  },
}

/** Not drawn: an order that isn't this customer's (or isn't there): the Worker's words, and the way back. */
export const OrderNotFound: Story = {
  name: 'Order, not found (not drawn)',
  ...shown(
    '/account/orders/order-9',
    <AccountOrder orderId="order-9" helpEmail={HELP} askPictures={PICTURES} token={TOKEN} ask={async () => ({ kind: 'not_found', message: 'We couldn’t find that order.' })} />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t find that order.')).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Order' })).toBeInTheDocument()
    await expect(canvas.getByRole('link', { name: 'Back to orders' })).toHaveAttribute('href', '/account/orders')
  },
}

/** Not drawn: a checkout still being paid (in no list; by its address, the Worker's own words). */
export const OrderPending: Story = {
  name: 'Order, still being paid (not drawn)',
  ...shown(
    '/account/orders/order-10500',
    page({ orderId: 'order-10500', orderNumber: 'PAD-10500', status: 'pending', order: null, message: "Your payment is still being confirmed. We'll email you as soon as it's done. You won't be charged twice." }),
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Your payment is still being confirmed. We'll email you as soon as it's done. You won't be charged twice.")).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'Download receipt' })).toBeNull()
  },
}

/** Not drawn: no answer for an order's page. */
export const OrderFault: Story = {
  name: 'Order, no answer (not drawn)',
  ...shown('/account/orders/order-10482', <AccountOrder orderId="order-10482" helpEmail={HELP} askPictures={PICTURES} token={TOKEN} ask={async () => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 8): states that had no story

/** Not drawn: an order's page being read. The page's heading, the loading ring and, for a screen reader, its words. */
export const OrderLoading: Story = {
  name: 'Order, being read (not drawn) (W92z2)',
  ...shown(
    '/account/orders/order-10482',
    <AccountOrder orderId="order-10482" helpEmail={HELP} askPictures={PICTURES} token={TOKEN} ask={() => new Promise<AccountRead<OrderViewOutput>>(() => undefined)} />
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your order')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).not.toBeNull()
  },
}

const LONG_PRODUCT = 'The Paddock Heavyweight Organic Cotton Long-Sleeved Embroidered Anniversary T-Shirt (Limited Edition, Charcoal)'
const LONG_PRODUCT_ORDER: OrderViewOutput = WEBSITE_ORDER.order
  ? { ...WEBSITE_ORDER, order: { ...WEBSITE_ORDER.order, products: WEBSITE_ORDER.order.products.map((product) => ({ ...product, name: LONG_PRODUCT })) } }
  : WEBSITE_ORDER

/** Not drawn: a product with a long name. Its card keeps to the page: nothing scrolls sideways. */
const longProduct = (device: 'mobile' | 'w320'): Pick<Story, 'args' | 'parameters' | 'globals' | 'play'> => ({
  ...shown('/account/orders/order-10482', page(LONG_PRODUCT_ORDER), device),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Order number: PAD-10482' }))
    await expect(canvas.getAllByText(LONG_PRODUCT, { exact: false }).length).toBeGreaterThan(0)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of purchaseCards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
})

export const LongProductMobile: Story = { name: 'Order, a long product name, on a phone (not drawn) (W92z2)', ...longProduct('mobile') }
export const LongProductNarrow: Story = { name: 'Order, a long product name, at 320 (not drawn) (W92z2)', ...longProduct('w320') }
