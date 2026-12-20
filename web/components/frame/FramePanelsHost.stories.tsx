import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountShell } from '@/components/account/AccountShell'
import { heardByMeta, heardEvents, heardNames, heardText, listenToAnalytics } from '@/components/analytics/story-ear'
import { checkoutAnswer } from '@/components/checkout/sample-checkout'
import { SAMPLE_ADD_ONS, SAMPLE_SERVICE_TYPE, SAMPLE_SESSION_PICTURES, SAMPLE_TODAY, sampleReads } from '@/components/modules/booking/sample-book'
import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { BagQuoteOutput } from '@/contracts/bag'
import { PURCHASES_KEY } from '@/lib/analytics/purchase'
import type { BookNowDeps } from '@/lib/book/book-now'
import { listenForSignIn } from '@/lib/frame/sign-in'
import { bagStore } from '@/lib/shop/bag'

import { BOOK_STEP, BOOK_STEP_VIEW, FramePanelsHost } from './FramePanelsHost'
import { AccountContext, useAccount, type Account, type AccountState } from './useAccount'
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
      {/* W132: as a link to /book?view=private asks (SiteLink). */}
      <Button onClick={() => panels.open('book', 'private')}>Book a Private Session</Button>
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

/** W93c: the sign-in seam was asked (with what), and the frame's Log out was called. */
const ASKED_TO_SIGN_IN = fn()
const LOGGED_OUT = fn()

const meta = {
  title: 'Frame/Booking panel in the frame',
  component: Framed,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  beforeEach: () => {
    ASKED_TO_SIGN_IN.mockClear()
    LOGGED_OUT.mockClear()
    // A story that fills the bag empties it after (the frame's own stories count it).
    return () => bagStore.setState({ items: [], added: null })
  },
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

/** Book now with nothing behind it, for a story that doesn't press it. */
const NO_BOOK_NOW: BookNowDeps = { token: async () => null, ask: async () => null, place: async () => ({ kind: 'refused' }) }

const panelOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-book="panel"]') as HTMLElement
const shown = (panel: HTMLElement) => getComputedStyle(panel).visibility

/** Chooses one person for the 08:00 session (the number starts at 0: W111, WQ364) and presses its Book. */
const bookForOne = async (panel: HTMLElement) => {
  const book = await waitFor(() => within(panel).getByRole('button', { name: 'Book 08:00' }), { timeout: 3000 })
  await userEvent.click(within(within(panel).getByRole('group', { name: 'Number of people, 08:00' })).getByRole('button', { name: 'One more' }))
  await userEvent.click(book)
}

/** Opens the panel as a visitor does (a history step for the same address), books the 08:00 session for one and presses Book now. */
const pressBookNow = async ({ canvasElement }: Parameters<Play>[0]) => {
  bagStore.setState({ items: [], added: null })
  const panel = panelOf(canvasElement)
  await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open the booking panel' }))
  await waitFor(() => expect(shown(panel)).toBe('visible'))
  await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true })
  await bookForOne(panel)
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

const CONTRAST = { item_id: 'service-contrast', item_name: 'Contrast Therapy', item_category: 'session', item_variant: 'Off-Peak' }

/**
 * W106: the booking panel as Google Analytics is told of it, step by step: opened, public or private, the day, the
 * session, who is coming, and the booking in the bag. Nothing is sent for what the visitor didn't choose.
 */
export const AnalyticsOfABooking: Story = {
  name: 'W106: each step of a booking, as it is sent',
  args: { bookNow: { token: async () => null, ask: async () => null, place: async () => ({ kind: 'refused' }) } },
  beforeEach: () => listenToAnalytics(true, true),
  play: async ({ canvasElement }) => {
    const panel = panelOf(canvasElement)
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open the booking panel' }))
    await waitFor(() => expect(heardEvents()).toEqual([{ name: 'book_open', opened_from: 'address', journey: 'session' }]))
    await userEvent.click(await waitFor(() => within(panel).getByRole('radio', { name: 'Private' }), { timeout: 3000 }))
    await expect(heardEvents().at(-1)).toEqual({ name: 'book_view_chosen', view: 'private', journey: 'private_hire' })
    await userEvent.click(within(panel).getByRole('radio', { name: 'Public' }))
    await userEvent.click(within(panel).getByRole('button', { name: /13 November/ }))
    await expect(heardEvents().at(-1)).toEqual({ name: 'book_day_chosen', weekday: 'Friday', days_ahead: 1, journey: 'session' })
    // W111 (WQ364): with nobody chosen, Book sends nothing.
    await userEvent.click(await waitFor(() => within(panel).getByRole('button', { name: 'Book 08:00' }), { timeout: 3000 }))
    await expect(heardEvents().at(-1)).toMatchObject({ name: 'book_day_chosen' })
    await bookForOne(panel)
    await waitFor(() => expect(heardEvents().at(-1)).toEqual({ name: 'book_session_chosen', view: 'public', session_name: 'Contrast Therapy', session_time: '08:00', minutes: 60, band: 'Off-Peak', journey: 'session' }))
    const summary = await waitFor(() => within(panel).getByRole('region', { name: 'Your booking' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await waitFor(() => expect(heardEvents('add_to_cart')).toEqual([{ name: 'add_to_cart', currency: 'GBP', value: 15, items: [{ ...CONTRAST, price: 15, quantity: 1 }], journey: 'session' }]))
    await expect(heardNames().slice(0, 7)).toEqual(['book_open', 'book_view_chosen', 'book_view_chosen', 'book_day_chosen', 'book_session_chosen', 'book_party_set', 'add_to_cart'])
    await expect(heardEvents('book_party_set')).toEqual([{ name: 'book_party_set', party_size: 1, add_ons: 0, journey: 'session' }])
    // W109: the Meta Pixel is told of two of them.
    await expect(heardByMeta()).toEqual([
      { name: 'ViewContent', params: { content_type: 'product', content_name: 'Book a session' } },
      { name: 'AddToCart', params: { content_ids: ['service-contrast'], content_type: 'product', content_name: 'Contrast Therapy', value: 15, currency: 'GBP' } },
    ])
    await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
  },
}

/** W106: an order placed at once by Book now: the booking is sent as added, and the order is this browser's to report. */
export const AnalyticsOfBookNow: Story = {
  name: 'W106: Book now placing the order is noted for its purchase',
  args: BookNowGoesToTheConfirmation.args,
  beforeEach: () => {
    window.localStorage.removeItem(PURCHASES_KEY)
    return listenToAnalytics()
  },
  play: async (context) => {
    const next = nextRouter()
    try {
      await pressBookNow(context)
      await waitFor(() => expect(next.arrived).toEqual(['/checkout/confirmation/order-1']), { timeout: 3000 })
      await expect(heardEvents('add_to_cart')).toMatchObject([{ value: 15, journey: 'session' }])
      await expect(JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '[]')).toEqual([['order-1', 'placed']])
      await expect(heardText()).not.toContain('order-1')
    } finally {
      next.stop()
      window.localStorage.removeItem(PURCHASES_KEY)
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

/** The view the panel is on, once its times are there. */
const viewOf = async (panel: HTMLElement): Promise<string | undefined> => {
  await waitFor(() => expect(within(panel).getAllByRole('radio', { name: /^(Public|Private)$/ })).toHaveLength(2), { timeout: 3000 })
  return (within(panel).getAllByRole('radio', { name: /^(Public|Private)$/ }) as HTMLInputElement[]).find((radio) => radio.checked || radio.getAttribute('aria-checked') === 'true')?.closest('label')?.textContent ?? undefined
}
const closed = (panel: HTMLElement) => waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })

/**
 * W132 (WQ481): a link to the panel's Private view ("Book a Private Session") opens it there, and the next link, with no
 * view, opens it on Public again. Forward, back on to the step, opens it on the view it had. The starting view is not the
 * visitor's choice, so `book_view_chosen` is not sent for it; changing it is.
 */
export const OpensOnThePrivateView: Story = {
  name: 'W132: a link to the Private view opens it there',
  args: { bookNow: NO_BOOK_NOW },
  beforeEach: () => listenToAnalytics(true, true),
  play: async ({ canvasElement }) => {
    const panel = panelOf(canvasElement)
    const press = (name: string) => userEvent.click(within(canvasElement).getByRole('button', { name }))
    await press('Book a Private Session')
    await waitFor(() => expect(shown(panel)).toBe('visible'))
    await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true, [BOOK_STEP_VIEW]: 'private' })
    await expect(await viewOf(panel)).toBe('Private')
    await expect(heardEvents('book_open')).toHaveLength(1)
    await expect(heardEvents('book_view_chosen')).toEqual([])
    // The visitor's own choice is theirs, and is sent.
    await userEvent.click(within(panel).getByRole('radio', { name: 'Public' }))
    await expect(heardEvents('book_view_chosen')).toMatchObject([{ view: 'public' }])
    window.history.back()
    await closed(panel)
    window.history.forward()
    await waitFor(() => expect(shown(panel)).toBe('visible'))
    await expect(await viewOf(panel)).toBe('Private')
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    await closed(panel)
    await press('Open the booking panel')
    await waitFor(() => expect(shown(panel)).toBe('visible'))
    await expect(await viewOf(panel)).toBe('Public')
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    await closed(panel)
    await expect(heardEvents('book_view_chosen')).toHaveLength(1)
  },
}

/** The panel at /book itself (a shared link, a new tab), opened by its address. */
const atBook = (query: Record<string, string>, view: string): Story => ({
  args: { bookNow: NO_BOOK_NOW },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/book', query } } },
  play: async ({ canvasElement }) => {
    const panel = panelOf(canvasElement)
    await waitFor(() => expect(shown(panel)).toBe('visible'))
    await expect(await viewOf(panel)).toBe(view)
  },
})

export const AddressOfThePrivateView: Story = { ...atBook({ view: 'private' }, 'Private'), name: 'W132: /book?view=private opens on Private' }
export const AddressOfAnUnknownView: Story = { ...atBook({ view: 'everything' }, 'Public'), name: 'W132: /book with a view it does not know opens on Public' }
export const AddressWithNoView: Story = { ...atBook({}, 'Public'), name: 'W132: /book opens on Public' }

// W93c (W93a noticed 1): Log out in the booking panel (its AccountBar), pressed over an account page. The page was
// left signed out and still drawn, so it asked for a sign-in and the popup opened over the account page. Now the bar's
// Log out goes home first there, as the account's own Log out does.

const BOB: AccountState = { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@example.com', sections: ['dashboard', 'details'] } }

/**
 * The frame with a stand-in for who is signed in (Bob at first; Log out signs out, as the frame's does once the
 * session has ended) and for the sign-in popup: it listens on the one sign-in seam and notes what it was asked.
 */
function SignedInFrame({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AccountState>(BOB)
  useEffect(() => listenForSignIn((request) => ASKED_TO_SIGN_IN(request)), [])
  const account = useMemo<Account>(
    () => ({
      state,
      check: async () => state,
      logOut: async () => {
        LOGGED_OUT()
        setState({ status: 'signed_out' })
      },
    }),
    [state],
  )
  const reads = useMemo(() => sampleReads({}), [])
  return (
    <AccountContext value={account}>
      <OverlayTexture />
      <FramePanelsHost bookAddOns={SAMPLE_ADD_ONS} book={{ reads, bookNow: NO_BOOK_NOW, today: SAMPLE_TODAY }}>
        {children}
      </FramePanelsHost>
    </AccountContext>
  )
}

/**
 * An account page (the account's own layout, AccountShell, at /account) with a button that opens the panel, and one
 * that ends the session as the bar's Log out did before W93c: with nothing said to the page first.
 */
function AccountPage() {
  const panels = useFramePanels()
  const { logOut } = useAccount()
  return (
    <main className="flex min-h-dvh flex-col">
      <AccountShell>
        <div className="flex flex-col items-start gap-16">
          <h1 className="text-h1">Hey Bob</h1>
          <Button onClick={() => panels.open('book')}>Open the booking panel</Button>
          <Button onClick={() => void logOut()}>End the session where it stands</Button>
        </div>
      </AccountShell>
    </main>
  )
}

const AT_ACCOUNT = { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } }
const accountPageOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-account="page"]')
/**
 * The window's own address is the story page's, and in the test browser that is `/`: the frame would take the home
 * page for the page the panel is already over, and only shut the panel. So the window is given the account's address
 * for the story, as it has on the site (no navigation: the step in the history keeps its place); gives back the way to
 * put its own address back.
 */
const atAccountAddress = (): (() => void) => {
  const own = `${window.location.pathname}${window.location.search}${window.location.hash}`
  window.history.replaceState(window.history.state, '', '/account')
  return () => window.history.replaceState(window.history.state, '', own)
}
/** Long enough for the page to have drawn itself signed out and asked for whatever it was going to ask. */
const settled = () => new Promise((done) => window.setTimeout(done, 150))

/** Opens the panel over the page as a visitor does, and gives its account bar once it says who is signed in. */
const openWithBar = async (canvasElement: HTMLElement) => {
  const panel = panelOf(canvasElement)
  await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open the booking panel' }))
  await waitFor(() => expect(shown(panel)).toBe('visible'))
  await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true })
  const bar = await waitFor(() => {
    const found = panel.querySelector<HTMLElement>('[data-book="account"][data-state="signed-in"]')
    if (!found) throw new Error('The signed-in account bar is not in the panel yet')
    return found
  })
  await expect(bar.querySelector('p')?.textContent).toBe('Logged in as Bob')
  return { panel, bar }
}

/**
 * W93c: Log out in the panel over an account page. The home page is asked for first, once, by the panel's own way out
 * to another page (the panel shuts, its history step loses its mark and the home page takes its place, as Book now's
 * way on does); then the session ends. The account page, still drawn until the home page arrives and now with no one
 * signed in, asks for no sign-in.
 */
export const LogOutOverAnAccountPage: Story = {
  name: 'W93c: Log out over an account page goes home first, and no sign-in is asked for',
  args: { bookNow: NO_BOOK_NOW },
  parameters: AT_ACCOUNT,
  render: () => (
    <SignedInFrame>
      <AccountPage />
    </SignedInFrame>
  ),
  play: async ({ canvasElement }) => {
    const next = nextRouter()
    const back = atAccountAddress()
    try {
      await expect(accountPageOf(canvasElement)).not.toBeNull()
      const { panel, bar } = await openWithBar(canvasElement)
      await userEvent.click(within(bar).getByRole('button', { name: 'Log out' }))
      await waitFor(() => expect(next.arrived).toEqual(['/']), { timeout: 3000 })
      // Asked for once, with the page transition, in the panel's own step's place; and before the session ended.
      await expect(getRouter().replace).toHaveBeenCalledWith('/', { transitionTypes: ['page'] })
      await expect([getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length, LOGGED_OUT.mock.calls.length]).toEqual([1, 0, 1])
      await expect(getRouter().replace.mock.invocationCallOrder[0]).toBeLessThan(LOGGED_OUT.mock.invocationCallOrder[0] ?? 0)
      // The panel has shut and its mark is off the step.
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
      await expect((window.history.state as Record<string, unknown> | null)?.[BOOK_STEP]).toBeUndefined()
      // The account page is still drawn (the stand-in router goes nowhere), with no one signed in: it asks for nothing.
      await waitFor(() => expect(accountPageOf(canvasElement)).toBeNull())
      await settled()
      await expect(ASKED_TO_SIGN_IN).not.toHaveBeenCalled()
    } finally {
      back()
      next.stop()
    }
  },
}

/**
 * W93c, the other side: the same page when the session ends with nothing said to it first (as the bar's Log out did
 * before): it asks for a sign-in, to come back to the page, and that is the popup that opened over the account page.
 * It is also what an account page must still do for a visitor who arrives signed out.
 */
export const AccountPageSignedOutAsksForSignIn: Story = {
  name: 'W93c: an account page left signed out where it stands asks for a sign-in',
  args: { bookNow: NO_BOOK_NOW },
  parameters: AT_ACCOUNT,
  render: () => (
    <SignedInFrame>
      <AccountPage />
    </SignedInFrame>
  ),
  play: async ({ canvasElement }) => {
    const next = nextRouter()
    try {
      await expect(accountPageOf(canvasElement)).not.toBeNull()
      await userEvent.click(within(canvasElement).getByRole('button', { name: 'End the session where it stands' }))
      await waitFor(() => expect(ASKED_TO_SIGN_IN).toHaveBeenCalled())
      await expect(ASKED_TO_SIGN_IN.mock.calls.at(-1)?.[0]).toMatchObject({ next: '/account' })
      await expect([getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length]).toEqual([0, 0])
    } finally {
      next.stop()
    }
  },
}

/**
 * The account's own Log out (AccountNav's), as before W93c, now saying the page is leaving in the same place the bar
 * does: the home page is asked for once (a step of its own: no panel is open), the session ends, and no sign-in is
 * asked for.
 */
export const AccountsOwnLogOut: Story = {
  name: 'W93c: the account’s own Log out, as before',
  args: { bookNow: NO_BOOK_NOW },
  parameters: AT_ACCOUNT,
  render: () => (
    <SignedInFrame>
      <AccountPage />
    </SignedInFrame>
  ),
  play: async ({ canvasElement }) => {
    const next = nextRouter()
    try {
      const nav = canvasElement.querySelector('[data-account="nav"]') as HTMLElement
      await userEvent.click(within(nav).getByRole('button', { name: 'Log out' }))
      await waitFor(() => expect(next.arrived).toEqual(['/']), { timeout: 3000 })
      await expect(getRouter().push).toHaveBeenCalledWith('/', { transitionTypes: ['page'] })
      await expect([getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length, LOGGED_OUT.mock.calls.length]).toEqual([0, 1, 1])
      await waitFor(() => expect(accountPageOf(canvasElement)).toBeNull())
      await settled()
      await expect(ASKED_TO_SIGN_IN).not.toHaveBeenCalled()
    } finally {
      next.stop()
    }
  },
}

/**
 * W93a (WQ233), unchanged by W93c: on any other page Log out in the panel ends the session and nothing else: the bar
 * is the signed-out one at once, the panel stays open on its step, and no page is asked for.
 */
export const LogOutOnAnyOtherPage: Story = {
  name: 'W93c: Log out on any other page leaves the panel as it is',
  args: { bookNow: NO_BOOK_NOW },
  render: () => (
    <SignedInFrame>
      <Page />
    </SignedInFrame>
  ),
  play: async ({ canvasElement }) => {
    const next = nextRouter()
    try {
      const { panel, bar } = await openWithBar(canvasElement)
      const logOut = within(bar).getByRole('button', { name: 'Log out' })
      await userEvent.click(logOut)
      await waitFor(() => expect(bar.dataset.state).toBe('signed-out'))
      await expect([within(bar).getByRole('button', { name: 'Log in' }), LOGGED_OUT.mock.calls.length]).toEqual([logOut, 1])
      await settled()
      await expect([shown(panel), getRouter().replace.mock.calls.length, getRouter().push.mock.calls.length, next.arrived]).toEqual(['visible', 0, 0, []])
      await expect(window.history.state).toMatchObject({ [BOOK_STEP]: true })
      await expect(ASKED_TO_SIGN_IN).not.toHaveBeenCalled()
      // Close takes the panel's step away, so the next story starts from the page.
      await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
      await waitFor(() => expect(shown(panel)).toBe('hidden'), { timeout: 3000 })
    } finally {
      next.stop()
    }
  },
}
