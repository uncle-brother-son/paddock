import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useCallback, useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountShell } from '@/components/account/AccountShell'
import { heardByMeta, heardEvents, heardNames, heardText, listenToAnalytics } from '@/components/analytics/story-ear'
import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import type { OrderView, OrderViewOutput } from '@/contracts/order-view'
import type { AccountSection } from '@/contracts/sign-in'
import { PURCHASES_KEY } from '@/lib/analytics/purchase'
import { ORDER_VIEW_ADDRESS, type OrderAsk, type OrderRead } from '@/lib/confirmation/api'
import { orderTokenKey } from '@/lib/confirmation/link'
import type { OrderPictures, OrderPicturesAsk } from '@/lib/confirmation/pictures'
import { listenForSignIn, type SignInRequest } from '@/lib/frame/sign-in'
import { bagStore, type BagItem } from '@/lib/shop/bag'
import type { CardPicture } from '@/lib/shop/cards'

import { Confirmation } from './Confirmation'
import { MERCH_BAG } from './sample-checkout'
import { GUEST_ORDER, MEMBER_ORDER, MERCH_ORDER, NOT_COMPLETED, NOT_FOUND, NOT_PAID_ORDER, PASS_ORDER, PENDING_ORDER, SAMPLE_ORDER_ID, SAMPLE_PICTURES, STILL_CONFIRMING } from './sample-confirmation'
import { fakeOrders, keptAttempt, settled, type FakeOrders } from './sample-payment'

// W90c: the confirmation page as Figma's two frames draw it (02 Designs - Stage 1: "Guest" 988:6076 and 1031:9555,
// "Member with new membership" 988:6527 and 1177:19346), desktop and phone, in Dark; then the orders and the states
// Figma draws no frame for (nobody booked in, a payment still being confirmed, not paid, not found, no link, no
// answer). Each story answers the order read itself (the Worker's routes are not in Storybook), and says how the page
// asked: with the login, or with the link's token.

const BOB: AccountState = { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard'] } }
const account = (state: AccountState): Account => ({ state, check: fn(async () => state), logOut: fn(async () => {}) })

type Answer = OrderRead | OrderViewOutput

type Frame = {
  /** What the order read answers, one ask after another (the last again once they run out). */
  answers: Answer[]
  /** Who is signed in. Left out: nobody. */
  who?: AccountState
  /** The link's token the page was opened with; null: none. */
  link?: string | null
  /** What this browser keeps of the order's payment, and the Worker's settle (sample-payment.ts). Left out: nothing kept. */
  orders?: () => FakeOrders
  /** What the bag holds as the page opens. */
  bag?: BagItem[]
  helpEmail?: string | null
  /** W90d4 (WQ183): what Sanity answers for the cards' pictures. Left out: the sample orders' (a product's and an event's, as Figma draws). */
  pictures?: OrderPictures
}

/** What the story now on show was asked, for its play function. */
type Asked = { orders: OrderAsk[]; pictures: OrderPicturesAsk[]; payment: FakeOrders | null; signIns: SignInRequest[] }
let asked: Asked | null = null
const askedNow = (): Asked => {
  if (!asked) throw new Error('This story has drawn no confirmation yet')
  return asked
}

function Page({ answers, who = { status: 'signed_out' }, link = 'guest-token-1', orders, bag = [], helpEmail = 'hello@thepaddockwellnessclub.co.uk', pictures = SAMPLE_PICTURES }: Frame) {
  const [made] = useState(() => {
    bagStore.setState({ items: bag })
    asked = { orders: [], pictures: [], payment: orders ? orders() : null, signIns: [] }
    return asked
  })
  const [seams] = useState(() => ({
    ask: async (ask: OrderAsk): Promise<OrderRead> => {
      const answer = answers[Math.min(made.orders.length, answers.length - 1)] as Answer
      made.orders.push(ask)
      return 'kind' in answer ? answer : { kind: 'answer', answer }
    },
    token: async () => (who.status === 'signed_in' ? 'login-token' : null),
    linkToken: () => link,
    askPictures: async (ask: OrderPicturesAsk) => {
      made.pictures.push(ask)
      return pictures
    },
  }))
  return (
    <AccountContext value={account(who)}>
      <main className="flex min-h-dvh flex-col">
        <Confirmation orderId={SAMPLE_ORDER_ID} helpEmail={helpEmail} {...seams} {...(made.payment ? { orders: made.payment } : {})} />
      </main>
    </AccountContext>
  )
}

const meta = {
  title: 'Checkout/Confirmation page',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: `/checkout/confirmation/${SAMPLE_ORDER_ID}` } } },
  globals: { theme: 'dark' },
  // The bag is the browser's one store: a story that fills it empties it after, so no other story finds it full. The
  // sign-in popup isn't drawn here: what it is asked to open with is noted instead.
  beforeEach: () => {
    const stop = listenForSignIn((request) => asked?.signIns.push(request))
    return () => {
      stop()
      bagStore.setState({ items: [] })
    }
  },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'dark' }

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const section = (canvasElement: HTMLElement, key: string) => within(canvasElement.querySelector(`[data-confirmation-section="${key}"]`) as HTMLElement)
const totalsOf = (canvasElement: HTMLElement): string[] => [...(canvasElement.querySelector('[data-confirmation-totals]') as HTMLElement).querySelectorAll('dt, dd')].map((cell) => cell.textContent ?? '')

const withPurchases = (kept: unknown, performance = true, advertising = false) => () => {
  window.localStorage.setItem(PURCHASES_KEY, JSON.stringify(kept))
  const stop = listenToAnalytics(performance, advertising)
  return () => {
    stop()
    window.localStorage.removeItem(PURCHASES_KEY)
  }
}

/** W106: the purchase of an order this browser placed, with the order's own figures: its id, never its number, and nobody's details. */
export const AnalyticsOfThePurchase: Story = {
  name: 'W106: the purchase, sent for an order placed here',
  args: { answers: [GUEST_ORDER] },
  globals: DESKTOP,
  beforeEach: withPurchases([[SAMPLE_ORDER_ID, 'placed']]),
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await waitFor(() => expect(heardNames()).toEqual(['purchase']))
    await expect(heardEvents('purchase')[0]).toMatchObject({ transaction_id: SAMPLE_ORDER_ID, value: 188, shipping: 5, currency: 'GBP', journey: 'session' })
    await expect(heardText()).not.toMatch(/PAD|Bob|Jim|gmail|Market|token/)
    await expect(JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '')).toEqual([[SAMPLE_ORDER_ID, 'google']])
    await expect(heardByMeta()).toEqual([])
  },
}

/** W109: the same purchase for the Meta Pixel, with the order's number as the event's id; both are told, each once. */
export const MetaOfThePurchase: Story = {
  name: 'W109: the purchase, sent to the Meta Pixel as well',
  args: { answers: [GUEST_ORDER] },
  globals: DESKTOP,
  beforeEach: withPurchases([[SAMPLE_ORDER_ID, 'placed']], true, true),
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await waitFor(() => expect(heardByMeta()).toMatchObject([{ name: 'Purchase', params: { value: 188, currency: 'GBP', num_items: 7 }, eventId: GUEST_ORDER.orderNumber }]))
    await expect(JSON.stringify(heardByMeta())).not.toMatch(/Bob|Jim|gmail|Market|token/)
    await expect(heardNames()).toEqual(['purchase'])
    await expect(heardText()).not.toContain('PAD')
    await expect(JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '')).toEqual([[SAMPLE_ORDER_ID, 'sent']])
  },
}

/** W106: the same page refreshed, or the order opened from its email on another device: nothing more is sent. */
export const AnalyticsOfThePageAgain: Story = {
  name: 'W106: the page refreshed, no second purchase',
  args: { answers: [GUEST_ORDER] },
  globals: DESKTOP,
  beforeEach: withPurchases([[SAMPLE_ORDER_ID, 'sent']], true, true),
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await new Promise((done) => window.setTimeout(done, 100))
    await expect([heardNames(), heardByMeta()]).toEqual([[], []])
  },
}

/** Figma "Guest" (988:6076): a guest's page, opened by its link. */
export const Guest: Story = {
  args: { answers: [GUEST_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    // Figma's Main: 692px wide in the middle of the 1440 window, starting 80px under the header (73px).
    const main = title.closest('[data-confirmation] > div') as HTMLElement
    await expect([Math.round(box(main).left), Math.round(box(main).width)]).toEqual([374, 692])
    const status = canvas.getByText('Order confirmed')
    await expect(Math.round(box(status.closest('p') as HTMLElement).top)).toBe(153)
    await expect(canvas.getByText('Order number: PAD-10482')).toBeVisible()
    await expect(canvas.getByText('We’ve sent a confirmation to bob@gmail.com')).toBeVisible()
    // "Your bookings": the session, then the event, 8px apart. "Your order": the T-shirt, then the gift card.
    const bookings = section(canvasElement, 'bookings')
    await expect(bookings.getByRole('heading', { level: 2, name: 'Your bookings' })).toBeVisible()
    await expect(bookings.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Contrast Therapy', 'Aufguss Session with Henry'])
    const cards = [...canvasElement.querySelectorAll('[data-purchase-card]')]
    await expect(cards.map((card) => card.getAttribute('data-purchase-card'))).toEqual(['booking', 'event', 'merch', 'giftcard'])
    await expect(Math.round(box(cards[1]!).top - box(cards[0]!).bottom)).toBe(8)
    await expect(cards.map((card) => Math.round(box(card).width))).toEqual([692, 692, 692, 692])
    const order = section(canvasElement, 'order')
    await expect(order.getByRole('heading', { level: 2, name: 'Your order' })).toBeVisible()
    // A guest's cards have Add to calendar, and no way into an account.
    await expect(canvas.getAllByRole('button', { name: 'Add to calendar' })).toHaveLength(2)
    await expect(canvas.queryByRole('link', { name: 'View booking' })).toBeNull()
    await expect(canvas.queryByRole('link', { name: 'View event booking' })).toBeNull()
    // The pictures Figma draws (the event's and the product's), asked for by their Sanity ids alone; the product's
    // colour comes with its picture.
    await waitFor(() => expect(order.getByText('Brown - Medium - × 1')).toBeVisible())
    // W90d4 (WQ183): the session's is asked for too, by its session type's id; Sanity has none for it here, so its
    // box is plain, as Figma draws this frame.
    await expect(askedNow().pictures).toEqual([{ products: ['tee-brown'], events: ['event-aufguss'], serviceTypes: ['service-contrast'], passTypes: [], plans: [] }])
    await expect(cards.map((card) => card.querySelector('[data-purchase-picture] img') !== null)).toEqual([false, true, true, false])
    // The totals: the Worker's own figures, the postage by its method's name, and the card that paid.
    await expect(totalsOf(canvasElement)).toEqual(['Subtotal', '£188', 'Standard UK Delivery', '£5', 'Total paid (Visa •••• 1234)', '£193'])
    await expect(canvas.getByRole('link', { name: 'Download receipt' })).toHaveAttribute('href', `/checkout/confirmation/${SAMPLE_ORDER_ID}/receipt`)
    await expect(canvas.getByRole('link', { name: 'Get help with this order' })).toHaveAttribute('href', 'mailto:hello@thepaddockwellnessclub.co.uk?subject=Help%20with%20order%20PAD-10482')
    await expect(canvas.getByText('Refunds to your card are handled by our team. Cancelling a booking yourself adds the amount to your store credit.')).toBeVisible()
    // Before you arrive (the guests' point with a guest who was emailed) and Find us, which opens the club on a map.
    await expect(canvas.getByRole('heading', { level: 2, name: 'Before you arrive:' })).toBeVisible()
    await expect(canvas.getAllByRole('listitem').slice(-3).map((item) => item.textContent)).toEqual([
      'Arrive 10 minutes before your session to check in.',
      'Bring swimwear and a water bottle. Towels and robes can be hired.',
      'Your guests need to sign their waiver before they arrive. We’ve emailed each of them a link.',
    ])
    // W93a (WQ232): a link that opens a new tab says so in its name (hidden words, heard by a screen reader).
    const map = canvas.getByRole('link', { name: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW (opens in a new tab)' })
    await expect([map.getAttribute('target'), map.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
    await expect(map.getAttribute('href')).toBe('https://www.google.com/maps/search/?api=1&query=The%20Paddock%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW')
    // Save your details: the card, whose button opens sign-in with the guest's email (WQ132).
    const save = within(canvasElement.querySelector('[data-save-your-details]') as HTMLElement)
    await expect(save.getByText('Create an account to see your bookings and your guests’ waivers, and to book faster next time. We’ll send a 6-digit code to bob@gmail.com.')).toBeVisible()
    await userEvent.click(save.getByRole('button', { name: 'Create an account' }))
    await expect(askedNow().signIns).toEqual([{ email: 'bob@gmail.com' }])
    // Back to home alone.
    await expect(canvas.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/')
    await expect(canvas.queryByRole('link', { name: 'Go to your account' })).toBeNull()
    // Asked once, with the link's token (in the request's body: lib/confirmation/api.ts).
    await expect(askedNow().orders).toEqual([{ orderId: SAMPLE_ORDER_ID, by: 'link', token: 'guest-token-1' }])
  },
}

export const GuestPhone: Story = {
  name: 'Guest, phone',
  args: { answers: [GUEST_ORDER] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1 })
    const main = title.closest('[data-confirmation] > div') as HTMLElement
    await expect([Math.round(box(main).left), Math.round(box(main).width)]).toEqual([16, 358])
    await expect(Math.round(box(canvas.getByText('Order confirmed').closest('p') as HTMLElement).top)).toBe(137)
    // Each card keeps its picture at the left, and is the window's width less its margins.
    const cards = [...canvasElement.querySelectorAll('[data-purchase-card]')]
    await expect(cards.map((card) => Math.round(box(card).width))).toEqual([358, 358, 358, 358])
    // Download receipt and Get help wrap to two lines, 8px apart, each as wide as its words.
    const [receipt, help] = [canvas.getByRole('link', { name: 'Download receipt' }), canvas.getByRole('link', { name: 'Get help with this order' })]
    await expect(Math.round(box(help).top - box(receipt).bottom)).toBe(8)
    await expect(box(receipt).width).toBeLessThan(358)
    // Create an account is the card's whole width.
    const save = canvasElement.querySelector('[data-save-your-details]') as HTMLElement
    await expect(Math.round(box(within(save).getByRole('button', { name: 'Create an account' })).width)).toBe(326)
    // The page never scrolls sideways.
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * W92z2 (the W92z audit's N-closed-order-link). Not drawn: an old emailed link opened after its customer closed their
 * account. The Worker's read gives no email then (the record's address is one nothing can be sent to), so the page says
 * nothing of where the confirmation went and offers no account with it: no "We've sent a confirmation to …" and no
 * "Save your details". Everything else is the guest's page as it was.
 */
const CLOSED_ACCOUNT_ORDER: OrderViewOutput = { ...GUEST_ORDER, order: { ...(GUEST_ORDER.order as OrderView), customer: { firstName: 'Bob', email: null } } }
export const ClosedAccount: Story = {
  name: 'W92z2, not drawn: by its link after the account was closed: no “sent to” line, no Save your details',
  args: { answers: [CLOSED_ACCOUNT_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    // The order number is there, alone in its block: nothing says where a confirmation went.
    const number = canvas.getByText('Order number: PAD-10482')
    await expect(number).toBeVisible()
    await expect([...(number.parentElement as HTMLElement).children]).toHaveLength(1)
    await expect(canvas.queryByText(/We’ve sent a confirmation to/)).toBeNull()
    // No account is offered with an address nothing can reach: no card, no button, and sign-in is never asked for.
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(canvas.queryByRole('heading', { level: 2, name: 'Save your details' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Create an account' })).toBeNull()
    await expect(askedNow().signIns).toEqual([])
    // Nothing on the page reads as a missing value, or as the record's made-up address.
    await expect(canvasElement.textContent ?? '').not.toMatch(/null|undefined|closed\.invalid/)
    // The rest is the guest's page as it was: the same cards (a gift card sent to someone else still says where), the
    // totals, the receipt, Before you arrive, and Back to home alone.
    await expect([...canvasElement.querySelectorAll('[data-purchase-card]')].map((card) => card.getAttribute('data-purchase-card'))).toEqual(['booking', 'event', 'merch', 'giftcard'])
    await expect(section(canvasElement, 'order').getByText('Sent to Sam at sam@gmail.com with your message')).toBeVisible()
    await expect(totalsOf(canvasElement)).toEqual(['Subtotal', '£188', 'Standard UK Delivery', '£5', 'Total paid (Visa •••• 1234)', '£193'])
    await expect(canvas.getByRole('link', { name: 'Download receipt' })).toHaveAttribute('href', `/checkout/confirmation/${SAMPLE_ORDER_ID}/receipt`)
    await expect(canvas.getByRole('heading', { level: 2, name: 'Before you arrive:' })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/')
    await expect(canvas.queryByRole('link', { name: 'Go to your account' })).toBeNull()
    await expect(askedNow().orders).toEqual([{ orderId: SAMPLE_ORDER_ID, by: 'link', token: 'guest-token-1' }])
  },
}

/** Figma "Member with new membership" (988:6527): a signed-in customer's own order. */
export const MemberWithNewMembership: Story = {
  name: 'Member with new membership',
  args: { answers: [MEMBER_ORDER], who: BOB, link: null },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await expect(section(canvasElement, 'membership').getByRole('heading', { level: 2, name: 'Your membership' })).toBeVisible()
    // One booking: "Your booking".
    await expect(section(canvasElement, 'bookings').getByRole('heading', { level: 2, name: 'Your booking' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-confirmation-section="order"]')).toBeNull()
    // Signed in: each card's way into the account.
    await expect(canvas.getByRole('link', { name: 'Manage Membership' })).toHaveAttribute('href', '/account/membership')
    await expect(canvas.getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/account/bookings/booking-1')
    await expect(totalsOf(canvasElement)).toEqual(['Subtotal', '£63', 'Session credits', '1', 'Store credit', '−£12', 'Total paid (Visa •••• 1234)', '£51'])
    // No "Save your details"; Go to your account (primary) then Back to home, 16px apart.
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    const [toAccount, home] = [canvas.getByRole('link', { name: 'Go to your account' }), canvas.getByRole('link', { name: 'Back to home' })]
    await expect(toAccount).toHaveAttribute('href', '/account')
    await expect(Math.round(box(home).left - box(toAccount).right)).toBe(16)
    // Asked with the login, and nothing of a link.
    await expect(askedNow().orders).toEqual([{ orderId: SAMPLE_ORDER_ID, by: 'login', login: 'login-token' }])
    // W90d4 (WQ183): the one thing asked of Sanity is the session's picture, by its session type's id (until W90d4
    // nothing was: Figma draws neither card with a picture, and Sanity has none for this session type here).
    await expect(askedNow().pictures).toEqual([{ products: [], events: [], serviceTypes: ['service-contrast'], passTypes: [], plans: ['plan-core-4'] }])
    await expect([...canvasElement.querySelectorAll('[data-purchase-picture] img')]).toEqual([])
  },
}

export const MemberWithNewMembershipPhone: Story = {
  name: 'Member with new membership, phone',
  args: { answers: [MEMBER_ORDER], who: BOB, link: null },
  globals: PHONE,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1 })
    // Go to your account and Back to home wrap to two lines, 16px apart.
    const [toAccount, home] = [canvas.getByRole('link', { name: 'Go to your account' }), canvas.getByRole('link', { name: 'Back to home' })]
    await expect(Math.round(box(home).top - box(toAccount).bottom)).toBe(16)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * Not drawn: an order that books nobody in (products and a gift card, collected). "Thank you, Bob." alone, no Before
 * you arrive or Find us; the totals with a discount code and a gift card that paid, as the email lists them.
 */
export const ProductsOnly: Story = {
  name: 'Not drawn: products and a gift card alone, collected',
  args: { answers: [MERCH_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob.' })
    await expect(canvas.queryByRole('heading', { level: 2, name: 'Before you arrive:' })).toBeNull()
    await expect(canvas.queryByRole('heading', { level: 2, name: 'Find us at:' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    const order = section(canvasElement, 'order')
    await expect(order.getAllByText('We’ll email you when it’s ready to collect.')).toHaveLength(3)
    await expect(order.getByText('Fulfilled')).toBeVisible()
    await expect(order.getByText('Physical')).toBeVisible()
    await waitFor(() => expect(order.getByText('Moss - × 2')).toBeVisible())
    await expect(totalsOf(canvasElement)).toEqual(['Subtotal', '£155', 'Discount (WELCOME10)', '−£15.50', 'Gift card •••• 7K2M', '−£20', 'Total paid (Visa •••• 1234)', '£119.50'])
  },
}

/** Not drawn: a session pass alone, paid by store credit: no card is named beside Total paid. No club address is set: no Get help. */
export const PassPaidByStoreCredit: Story = {
  name: 'Not drawn: a session pass paid by store credit, and no Get help address set',
  args: { answers: [PASS_ORDER], who: BOB, link: null, helpEmail: null },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob.' })
    await expect(section(canvasElement, 'membership').getByRole('heading', { level: 2, name: 'Your session pass' })).toBeVisible()
    await expect(canvas.getByText('5 sessions')).toBeVisible()
    await expect(canvas.getByText('Use by 1 May 2027')).toBeVisible()
    await expect(totalsOf(canvasElement)).toEqual(['Subtotal', '£70', 'Store credit', '−£70', 'Total paid', '£0'])
    await expect(canvas.queryByRole('link', { name: 'Get help with this order' })).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Download receipt' })).toBeVisible()
  },
}

/**
 * W90d4 (WQ183): Sanity has a first image for the session's type and for the pass's type: each card shows its own in
 * the box (Figma draws both boxes plain, as there was none), asked for by the type's Sanity id alone.
 */
const plainPicture = (colour: string): CardPicture => {
  const src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 120"><rect width="96" height="120" fill="${colour}"/></svg>`)}`
  return { src, srcSet: `${src} 96w`, width: 96, height: 120, alt: '' }
}
const SESSION_TYPE_PICTURE = plainPicture('#3d4a3f')
const PASS_TYPE_PICTURE = plainPicture('#8a6d3b')
const WITH_TYPE_PICTURES: OrderPictures = {
  ...SAMPLE_PICTURES,
  serviceTypes: { 'service-contrast': { picture: SESSION_TYPE_PICTURE } },
  passTypes: { 'pass-core-5': { picture: PASS_TYPE_PICTURE } },
}
export const SessionAndPassPictures: Story = {
  name: 'W90d4: a session’s and a pass’s pictures, their types’ first images (WQ183)',
  args: { answers: [{ ...GUEST_ORDER, order: { ...(GUEST_ORDER.order as OrderView), passes: (PASS_ORDER.order as OrderView).passes } }], pictures: WITH_TYPE_PICTURES },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    const pictureOf = (title: string) =>
      ([...canvasElement.querySelectorAll('[data-purchase-card]')].find((card) => card.querySelector('h3')?.textContent === title)?.querySelector('[data-purchase-picture] img') ?? null) as HTMLImageElement | null
    await waitFor(() => expect(pictureOf('Contrast Therapy')).not.toBeNull())
    await expect(askedNow().pictures).toEqual([{ products: ['tee-brown'], events: ['event-aufguss'], serviceTypes: ['service-contrast'], passTypes: ['pass-core-5'], plans: [] }])
    // Each card its own type's picture, never another line's.
    await expect([pictureOf('Contrast Therapy')?.getAttribute('src'), pictureOf('Core - 5 Session Pass')?.getAttribute('src')]).toEqual([SESSION_TYPE_PICTURE.src, PASS_TYPE_PICTURE.src])
  },
}

/** W126: a membership's card fills its box with its plan's first Sanity image, asked for by the plan's Sanity id. */
const PLAN_PICTURE = plainPicture('#7a4a2e')
export const MembershipPicture: Story = {
  name: 'W126: a membership’s picture, its plan’s first image',
  args: { answers: [MEMBER_ORDER], pictures: { ...SAMPLE_PICTURES, plans: { 'plan-core-4': { picture: PLAN_PICTURE } } } },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 3, name: 'Core - 4 Session Membership' })
    const card = [...canvasElement.querySelectorAll('[data-purchase-card]')].find((one) => one.querySelector('h3')?.textContent === 'Core - 4 Session Membership')!
    await waitFor(() => expect(card.querySelector('[data-purchase-picture] img')?.getAttribute('src')).toBe(PLAN_PICTURE.src))
    await expect(askedNow().pictures.map((ask) => ask.plans)).toEqual([['plan-core-4']])
  },
}

/** Add to calendar hands the visitor that booking's .ics file, made in the browser: nothing is asked of any server. */
export const AddToCalendar: Story = {
  name: 'Add to calendar: one file for each booking and event',
  args: { answers: [GUEST_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1 })
    const saved: string[] = []
    const press = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push(`${this.download} ${this.href.split(':')[0]}`)
    }
    try {
      for (const button of canvas.getAllByRole('button', { name: 'Add to calendar' })) await userEvent.click(button)
    } finally {
      HTMLAnchorElement.prototype.click = press
    }
    // A file of the page's own making (a blob), named for what it is.
    await expect(saved).toEqual(['contrast-therapy.ics blob', 'aufguss-session-with-henry.ics blob'])
  },
}

/**
 * Not drawn: the checkout sent the customer here with the payment still being confirmed (W89a plan L21). The page says
 * so in the Worker's words and settles what this browser keeps with the checkout's own helper; paid, the order's lines
 * leave the bag (the one place they do) and the order is shown.
 */
export const StillBeingConfirmedThenPaid: Story = {
  name: 'Not drawn: still being confirmed, then paid: settled by the checkout’s helper, the bag emptied',
  args: {
    answers: [PENDING_ORDER, GUEST_ORDER],
    bag: MERCH_BAG,
    orders: () => fakeOrders({ settle: [settled('paid')], settleHeld: true }, keptAttempt({ orderId: SAMPLE_ORDER_ID, key: 'press-key-of-the-checkout', token: 'guest-token-1', lines: MERCH_BAG.map((item) => item.lineId) })),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    // While the Worker is asked: its own words, and nothing of an order.
    await expect(await canvas.findByRole('heading', { level: 1, name: 'We’re confirming your payment' })).toBeVisible()
    await expect(canvas.getByRole('status')).toHaveTextContent(STILL_CONFIRMING)
    const { payment } = askedNow()
    await waitFor(() => expect(payment?.sent.map((request) => request.address)).toEqual([`/api/v1/shop/orders/${SAMPLE_ORDER_ID}/settle`]))
    await expect(bagStore.getState().items).toHaveLength(MERCH_BAG.length)
    payment?.release()
    // Paid: the order, and its lines out of the bag; nothing of it is kept any more.
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' }, { timeout: 3000 })
    await waitFor(() => expect(bagStore.getState().items).toEqual([]))
    await expect(payment?.kept.size).toBe(0)
    await expect(getRouter().replace).not.toHaveBeenCalled()
  },
}

/** Not drawn: still being confirmed with nothing of it kept here (another device): read again every 2 seconds for 30, then the Worker's words stay. */
export const StillBeingConfirmed: Story = {
  name: 'Not drawn: still being confirmed after 30 seconds: the Worker’s words stay',
  args: { answers: [PENDING_ORDER], orders: () => fakeOrders({}) },
  globals: PHONE,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { level: 1, name: 'We’re confirming your payment' })).toBeVisible()
    await expect(canvas.getByRole('status')).toHaveTextContent(STILL_CONFIRMING)
    // Asked at once, then every 2 seconds for 30 (the story's clock: a wait takes no time), and then no more.
    await waitFor(() => expect(askedNow().orders).toHaveLength(16))
    await new Promise((soon) => setTimeout(soon, 300))
    await expect(askedNow().orders).toHaveLength(16)
    // Settle is the checkout's, for what this browser keeps: with nothing kept, none is sent.
    await expect(askedNow().payment?.sent).toEqual([])
    await expect(canvas.queryByRole('heading', { level: 3 })).toBeNull()
  },
}

/** `not_paid`, and the bag is as it was: back to the checkout (W90b report, point 4). */
export const NotPaidBackToCheckout: Story = {
  name: 'Not paid, with the bag as it was: back to the checkout',
  args: { answers: [NOT_PAID_ORDER], bag: MERCH_BAG },
  globals: DESKTOP,
  play: async () => {
    await waitFor(() => expect(getRouter().replace).toHaveBeenCalledWith('/checkout', { transitionTypes: ['page'] }))
  },
}

/** Not drawn: `not_paid` with nothing in the bag to go back to (the link opened elsewhere): the Worker's words, and Back to home. */
export const NotPaidNothingInTheBag: Story = {
  name: 'Not drawn: not paid, with an empty bag: the Worker’s words',
  args: { answers: [NOT_PAID_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { level: 1, name: 'This order wasn’t completed' })).toBeVisible()
    await expect(canvas.getByRole('status')).toHaveTextContent(NOT_COMPLETED)
    await expect(canvas.getByRole('link', { name: 'Back to home' })).toBeVisible()
    await expect(getRouter().replace).not.toHaveBeenCalled()
  },
}

/** Not drawn: a link that doesn't fit, someone else's order or one undone: the Worker's one sentence, never saying which. */
export const NotFound: Story = {
  name: 'Not drawn: not found, in the Worker’s words',
  args: { answers: [{ kind: 'not_found', message: NOT_FOUND }], link: 'a-token-that-does-not-fit' },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { level: 1, name: 'Order not found' })).toBeVisible()
    await expect(canvas.getByRole('status')).toHaveTextContent(NOT_FOUND)
    await userEvent.click(canvas.getByRole('button', { name: 'Log in' }))
    await expect(askedNow().signIns).toEqual([{}])
  },
}

/** Not drawn: opened with no link token and nobody signed in (a mail scanner can drop what follows `#`): nothing is asked. */
export const NoLinkAndSignedOut: Story = {
  name: 'Not drawn: no link and nobody signed in: nothing is asked',
  args: { answers: [GUEST_ORDER], link: null },
  globals: PHONE,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('To see this order, open the link in your confirmation email again, or log in.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Log in' })).toBeVisible()
    await expect(askedNow().orders).toEqual([])
  },
}

/** Signed in as someone else, on a guest's link: their own orders hold no such order, so the link's token is asked with, and the page is a guest's. */
export const SignedInAsSomeoneElse: Story = {
  name: 'Signed in as someone else, on a guest’s link: read by the link',
  args: { answers: [{ kind: 'not_found', message: NOT_FOUND }, GUEST_ORDER], who: BOB },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await expect(askedNow().orders.map((ask) => ask.by)).toEqual(['login', 'link'])
    // Read by a link: no account buttons; and with someone signed in, no "Save your details".
    await expect(canvas.queryByRole('link', { name: 'View booking' })).toBeNull()
    await expect(canvas.queryByRole('link', { name: 'Go to your account' })).toBeNull()
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
  },
}

/** Not drawn: no answer the page can read: its fault words, and Try again asks once more. */
export const NoAnswerThenTryAgain: Story = {
  name: 'Not drawn: no answer: the fault words, and Try again',
  args: { answers: [{ kind: 'fault' }, GUEST_ORDER] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load your order just now. Please try again.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await expect(askedNow().orders).toHaveLength(2)
  },
}

/**
 * Item 4: the page as the site runs it (no seam for the link or the read), given a token after `#` as an email's link
 * gives it. The token is read, taken off the address at once and kept in the tab; the one request made holds it in its
 * body and nowhere else: not its address, not a header.
 */
export const TheTokenNeverLeavesInAnAddress: Story = {
  name: 'The link’s token: off the address, kept in the tab, sent only in a body',
  args: { answers: [] },
  globals: DESKTOP,
  render: () => (
    <AccountContext value={account({ status: 'signed_out' })}>
      <main className="flex min-h-dvh flex-col">
        <Confirmation orderId={SAMPLE_ORDER_ID} helpEmail={null} askPictures={async () => SAMPLE_PICTURES} />
      </main>
    </AccountContext>
  ),
  play: async ({ canvas }) => {
    const TOKEN = 'made-up.token_for-the-story'
    const requests: { address: string; method: string; headers: string; body: string }[] = []
    const realFetch = window.fetch
    const before = window.location.href
    window.sessionStorage.removeItem(orderTokenKey(SAMPLE_ORDER_ID))
    window.fetch = async (input, init) => {
      requests.push({ address: String(input), method: init?.method ?? 'GET', headers: JSON.stringify(init?.headers ?? {}), body: String(init?.body ?? '') })
      return new Response(JSON.stringify({ ok: true, data: GUEST_ORDER }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      // Opened with no token: nothing is asked.
      await canvas.findByText('To see this order, open the link in your confirmation email again, or log in.')
      await expect(requests).toEqual([])
      // The email's link: the token after `#`.
      window.location.hash = `#token=${encodeURIComponent(TOKEN)}`
      await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
      // Off the address (which is otherwise as it was), and kept in this tab for a reload.
      await expect(window.location.hash).toBe('')
      await expect(window.location.href).toBe(before.split('#')[0])
      await expect(window.sessionStorage.getItem(orderTokenKey(SAMPLE_ORDER_ID))).toBe(TOKEN)
      // One request, to the Worker's own route for a guest's order: the token in its body, and nowhere else.
      await expect(requests.map((request) => [request.address, request.method])).toEqual([[ORDER_VIEW_ADDRESS.guest(SAMPLE_ORDER_ID), 'POST']])
      await expect(JSON.parse(requests[0]!.body)).toEqual({ token: TOKEN })
      await expect(requests[0]!.address.includes(TOKEN) || requests[0]!.headers.includes(TOKEN)).toBe(false)
      // Nothing the page links to carries it either.
      await expect([...document.querySelectorAll('a')].filter((link) => link.href.includes(TOKEN) || link.href.includes('token='))).toEqual([])
    } finally {
      window.fetch = realFetch
      window.sessionStorage.removeItem(orderTokenKey(SAMPLE_ORDER_ID))
    }
  },
}

/** W141: "who am I" as learned when the customer signed in at the checkout, before their first order was paid. */
const SIGNED_IN_AT_CHECKOUT: AccountSection[] = ['dashboard', 'details', 'preferences']
/** What asking again answers once it is paid (W140's account-dashboard-links test: Bookings once the order is paid). */
const SINCE_PAID: AccountSection[] = ['dashboard', 'bookings', 'orders', 'details', 'preferences']
/** How many times the story now on show was asked "who am I" again. */
let askedAgain = 0

/**
 * The frame as SignInHost keeps it: asking again puts the answer in it. The confirmation, then the account's Dashboard
 * (AccountShell at /account) once the story's own button is pressed, standing in for "Go to your account" (Storybook
 * can't follow a SiteLink to another page).
 */
function FirstPurchaseThenAccount() {
  const me = (sections: AccountSection[]): AccountState => ({ status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections } })
  const [state, setState] = useState<AccountState>(() => {
    askedAgain = 0
    return me(SIGNED_IN_AT_CHECKOUT)
  })
  const check = useCallback(async () => {
    askedAgain += 1
    setState(me(SINCE_PAID))
    return me(SINCE_PAID)
  }, [])
  const [logOut] = useState(() => fn(async () => {}))
  const [atAccount, setAtAccount] = useState(false)
  const [seams] = useState(() => ({
    ask: async (): Promise<OrderRead> => ({ kind: 'answer', answer: GUEST_ORDER }),
    token: async () => 'login-token',
    linkToken: () => null,
    askPictures: async () => SAMPLE_PICTURES,
  }))
  return (
    <AccountContext value={{ state, check, logOut }}>
      <main className="flex min-h-dvh flex-col">
        {atAccount ? (
          <AccountShell>
            <h1>Dashboard</h1>
          </AccountShell>
        ) : (
          <>
            <Confirmation orderId={SAMPLE_ORDER_ID} helpEmail={null} {...seams} />
            <button type="button" onClick={() => setAtAccount(true)}>
              Open the account
            </button>
          </>
        )}
      </main>
    </AccountContext>
  )
}

/**
 * W141 (the W140 report's noticed 1): a customer who signed in at the checkout pays for their first booking. Their
 * "who am I" from then has no Bookings or Orders, and the Dashboard ("Go to your account") drew its menu without them
 * until another page or a reload. Now the paid order's page asks who is signed in again, once, and the Dashboard's menu
 * has Bookings and Orders straight away.
 */
export const FirstPurchaseMenu: Story = {
  name: 'After a first purchase, the account’s menu has Bookings and Orders',
  args: { answers: [] },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  render: () => <FirstPurchaseThenAccount />,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thank you, Bob. You’re booked in.' })
    await expect(canvas.getByRole('link', { name: 'Go to your account' })).toHaveAttribute('href', '/account')
    await waitFor(() => expect(askedAgain).toBe(1))
    await userEvent.click(canvas.getByRole('button', { name: 'Open the account' }))
    await canvas.findByRole('heading', { level: 1, name: 'Dashboard' })
    const nav = canvasElement.querySelector('[data-account="nav"]') as HTMLElement
    await expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Dashboard', 'Bookings', 'Orders', 'Personal info', 'Preferences'])
    // Asked once for the order, and the Dashboard (a section the customer had) asked nothing more, nor went anywhere.
    await expect([askedAgain, getRouter().replace.mock.calls.length]).toEqual([1, 0])
  },
}
