import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useMemo } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { checkoutAnswer } from '@/components/checkout/sample-checkout'
import { SAMPLE_ADD_ONS, SAMPLE_SERVICE_TYPE, SAMPLE_SESSION_PICTURES, SAMPLE_TODAY, sampleReads } from '@/components/modules/booking/sample-book'
import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { BagQuoteOutput } from '@/contracts/bag'
import type { BookNowDeps } from '@/lib/book/book-now'
import { bagStore } from '@/lib/shop/bag'

import { BOOK_STEP, FramePanelsHost } from './FramePanelsHost'
import { useFramePanels } from './useFramePanels'

// W90d2 (the W90d test run, test 7): the frame's own part in the booking panel, which no story ran before: the history
// step that opening adds, and Book now's way on to another page (the checkout, or the confirmation of the order it
// placed). The panel's own stories stop where it tells the frame (`onLeave`).

/** A page with a button that opens the panel as a link to /book does (Storybook's stand-in for a link can't be pressed). */
function Page() {
  const panels = useFramePanels()
  return (
    <div className="flex min-h-dvh items-start p-16">
      <Button onClick={() => panels.open('book')}>Open the booking panel</Button>
    </div>
  )
}

/** W90d4 (WQ183): `pictures`: the frame is given the session types' pictures, as the site's frame reads them. */
function Framed({ bookNow, pictures = false }: { bookNow: BookNowDeps; pictures?: boolean }) {
  const reads = useMemo(() => sampleReads({}), [])
  return (
    <>
      <OverlayTexture />
      <FramePanelsHost bookAddOns={SAMPLE_ADD_ONS} {...(pictures ? { bookPictures: SAMPLE_SESSION_PICTURES } : {})} book={{ reads, bookNow, today: SAMPLE_TODAY }}>
        <Page />
      </FramePanelsHost>
    </>
  )
}

const meta = {
  title: 'Frame/Booking panel in the frame',
  component: Framed,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  // A story that fills the bag empties it after (the frame's own stories count it).
  beforeEach: () => () => bagStore.setState({ items: [], added: null }),
} satisfies Meta<typeof Framed>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

/**
 * Next's router, as far as leaving a page goes (Storybook has only a stand-in that goes nowhere). Two of its rules, read
 * in next/dist/client/components (app-router.js, app-router-instance.js) and seen on the real site (W90d2 report):
 *  - a page asked for (`push`, `replace`) is on its way until it has been fetched, then it arrives;
 *  - a history step (`popstate`: Back, Forward, `history.back()`) is restored at once and takes priority: a page still
 *    on its way is thrown away, and the visitor stays on the page the step leads to.
 * Next listens for `popstate` after the frame does (a parent's effect runs after its children's), as this does: it is
 * added once the frame is drawn.
 */
function nextRouter() {
  let onItsWay: string | null = null
  const arrived: string[] = []
  const ask = (address: string) => {
    onItsWay = address
    window.setTimeout(() => {
      if (onItsWay !== address) return
      onItsWay = null
      arrived.push(address)
    }, 50)
  }
  const restore = () => {
    onItsWay = null
  }
  getRouter().push.mockImplementation(ask)
  getRouter().replace.mockImplementation(ask)
  window.addEventListener('popstate', restore)
  return { arrived, stop: () => window.removeEventListener('popstate', restore) }
}

/** The signed-in customer's checkout quote for the panel's booking, saying Book now can place it at once. */
const DIRECT: BagQuoteOutput = {
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: { creditsUsed: { sessions: 1 }, subtotal: '0.00', postage: null, promoDiscount: '0.00', total: '0.00' },
  problems: [],
  checkout: checkoutAnswer({ cardNeeded: false, bookNow: 'direct' }),
}

const panelOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-book="panel"]') as HTMLElement
const shown = (panel: HTMLElement) => getComputedStyle(panel).visibility

/** Opens the panel as a visitor does (a history step for the same address), books the 08:00 session for one and presses Book now. */
const pressBookNow = async ({ canvasElement }: Parameters<Play>[0]) => {
  bagStore.setState({ items: [], added: null })
  const panel = panelOf(canvasElement)
  await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open the booking panel' }))
  await waitFor(() => expect(shown(panel)).toBe('visible'))
  await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true })
  const book = await waitFor(() => within(panel).getByRole('button', { name: 'Book 08:00' }), { timeout: 3000 })
  await userEvent.click(book)
  const summary = await waitFor(() => within(panel).getByRole('region', { name: 'Your booking' }))
  await userEvent.click(within(summary).getByRole('button', { name: 'Book now' }))
  return panel
}

/**
 * W90d2 (test 7): Book now places the order at once, and the page goes to the order's confirmation. It didn't: the
 * panel closed by going back its history step, Next restored that step and threw away the page that had just been
 * asked for, and the visitor was left where they were. Now the panel's own step becomes the page it leads to, with no
 * step back, so Back from the confirmation is still the page the panel was opened over.
 */
export const BookNowGoesToTheConfirmation: Story = {
  name: 'Book now goes to the confirmation',
  args: { bookNow: { token: async () => 'login', ask: async () => DIRECT, place: async () => ({ kind: 'booked', orderId: 'order-1' }) } },
  play: async (context) => {
    const next = nextRouter()
    try {
      const panel = await pressBookNow(context)
      await waitFor(() => expect(next.arrived).toEqual(['/checkout/confirmation/order-1']), { timeout: 3000 })
      // Asked for once, with the page transition, in the panel's own step's place.
      await expect(getRouter().replace).toHaveBeenCalledWith('/checkout/confirmation/order-1', { transitionTypes: ['page'] })
      await expect([getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length]).toEqual([1, 0])
      // The panel has shut, its mark is off the step, and the bag is as it was (the order was the panel's booking alone).
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
      await expect((window.history.state as Record<string, unknown> | null)?.[BOOK_STEP]).toBeUndefined()
      await expect(bagStore.getState().items).toEqual([])
    } finally {
      next.stop()
    }
  },
}

/** Signed out (or anything the Worker won't place at once): the session goes into the bag, opening nothing, and the page goes to the checkout the same way. */
export const BookNowGoesToTheCheckout: Story = {
  name: 'Book now goes to the checkout',
  args: { bookNow: { token: async () => null, ask: async () => null, place: async () => ({ kind: 'refused' }) } },
  play: async (context) => {
    const next = nextRouter()
    try {
      const panel = await pressBookNow(context)
      await waitFor(() => expect(next.arrived).toEqual(['/checkout']), { timeout: 3000 })
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
      await expect(bagStore.getState()).toMatchObject({ items: [{ kind: 'booking', people: 1 }], added: null })
      // The bag did not open over the page on the way.
      await expect(shown(context.canvasElement.querySelector('[data-bag="drawer"]') as HTMLElement)).toBe('hidden')
    } finally {
      next.stop()
    }
  },
}

/**
 * W90d4 (WQ183): the frame hands the panel the session types' pictures it read, so the line a booking puts in the bag
 * keeps its session type's picture (here by Book now on its way to the checkout); without them it keeps none.
 */
export const SessionPictureReachesTheBag: Story = {
  name: 'W90d4: the frame’s session pictures reach the bag line (WQ183)',
  args: { pictures: true, bookNow: { token: async () => null, ask: async () => null, place: async () => ({ kind: 'refused' }) } },
  play: async (context) => {
    const next = nextRouter()
    try {
      await pressBookNow(context)
      await waitFor(() => expect(bagStore.getState().items).toHaveLength(1), { timeout: 3000 })
      const { src, alt } = SAMPLE_SESSION_PICTURES[SAMPLE_SERVICE_TYPE]!
      await expect(bagStore.getState().items[0]?.show.picture).toMatchObject({ src, alt })
    } finally {
      next.stop()
    }
  },
}

/**
 * WQ64, as before: opening adds a history step for the same address; Close goes back that step, and so does the
 * browser's Back, each leaving the page with the panel shut and nothing asked of the router.
 */
export const CloseAndBackTakeTheStepAway: Story = {
  name: 'Close and Back take the step away',
  args: { bookNow: { token: async () => null, ask: async () => null, place: async () => ({ kind: 'refused' }) } },
  play: async ({ canvasElement }) => {
    const next = nextRouter()
    try {
      const panel = panelOf(canvasElement)
      const open = within(canvasElement).getByRole('button', { name: 'Open the booking panel' })
      await userEvent.click(open)
      await waitFor(() => expect(shown(panel)).toBe('visible'))
      await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true })
      await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
      await expect((window.history.state as Record<string, unknown> | null)?.[BOOK_STEP]).toBeUndefined()
      // Again, and the browser's Back.
      await userEvent.click(open)
      await waitFor(() => expect(shown(panel)).toBe('visible'))
      window.history.back()
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
      await expect((window.history.state as Record<string, unknown> | null)?.[BOOK_STEP]).toBeUndefined()
      await expect([getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length, next.arrived]).toEqual([0, 0, []])
    } finally {
      next.stop()
    }
  },
}
