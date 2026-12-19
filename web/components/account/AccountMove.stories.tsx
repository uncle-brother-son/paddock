import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { panelInset } from '@/components/modules/booking/fits'
import { SAMPLE_ADD_ONS, sampleDaySessions, sampleReads } from '@/components/modules/booking/sample-book'
import { fontOf, heardNow, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import type { DaySessions } from '@/lib/book/api'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking } from './AccountBookingDetail'
import { AccountShell } from './AccountShell'
import {
  AFTER_MOVE,
  AFTER_MOVE_CHEAPER,
  AFTER_MOVE_SAME,
  CHANGES_OFF,
  MOVE_ONE_PER_DAY,
  MOVE_QUOTE,
  MOVE_QUOTE_CHEAPER,
  MOVE_QUOTE_CREDIT_BACK,
  MOVE_QUOTE_SAME,
  MOVE_REFUND_CHANGED,
  MOVE_SESSION_FULL,
  MOVE_TOO_LATE,
} from './sample-booking-changes'
import { INSIDE_24_HOURS_BOOKING, SAMPLE_ACCOUNT_PICTURES, UPCOMING_BOOKING } from './sample-bookings'
import { CHANGE_CONFIRMING, CHANGE_PAYMENT } from './sample-change-pay'
import { CHANGE_CLOCK, CHANGE_SEAM, CHANGE_TOKEN, CHANGE_WRITES, changeWorld, READ_BOOKING, story } from './sample-change-worker'
import { FULL_SECTIONS } from './sample-dashboard'

// W92m: Move Booking, from a booking's own page to the booking at its new time (Figma 02 Designs - Stage 1: the panel
// 1174:15819, on a phone 1177:20136; the popup 1135:10620, on a phone 1177:20372; the toast 1180:24451), inside the
// account's layout. Every state but those is not drawn (WQ245, the plan's G10): from the same panel and popup, and the pay
// step's own stories (ChangePayPopup.stories.tsx). The story's Worker and Stripe are sample-change-worker.ts's.

const LOGGED_OUT = fn(async () => {})
const CHECKED = fn(async () => ({ status: 'signed_out' as const }))
const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: CHECKED,
  logOut: LOGGED_OUT,
}
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const PAGE = '/account/bookings/booking-1'

/**
 * The days these stories go to are the booking panel's samples, but for Friday the 13th, whose 10:30 is full and whose
 * 11:30 has one space left, Saturday the 14th, which is Peak, and Tuesday the 17th, which has private sessions alone. The
 * booking is on Thursday the 12th at 08:00.
 */
const sessionsOn = (date: string): DaySessions => {
  const day = sampleDaySessions(date)
  if (date === '2026-11-14') return { ...day, public: day.public.map((one) => ({ ...one, band: 'Peak', price: '20.00' })) }
  if (date === '2026-11-17') return { ...day, public: [] }
  if (date !== '2026-11-13') return day
  return {
    ...day,
    public: day.public.map((one) => {
      if (one.startsAt.includes('T10:30')) return { ...one, state: 'full' as const, mostPeople: 0, spotsLeft: 0 }
      return one.startsAt.includes('T11:30') ? { ...one, mostPeople: 1, spotsLeft: 1 } : one
    }),
  }
}
const READS = sampleReads({ sessions: sessionsOn })

const meta = {
  title: 'Account/Move booking',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: PAGE } } },
  args: {
    children: (
      <AccountBooking
        bookingId={UPCOMING_BOOKING.bookingId}
        askPictures={PICTURES}
        token={CHANGE_TOKEN}
        ask={READ_BOOKING}
        writes={CHANGE_WRITES}
        addOns={SAMPLE_ADD_ONS}
        reads={READS}
        // Two days before the booking's own.
        today="2026-11-10"
        seam={CHANGE_SEAM}
        clock={CHANGE_CLOCK}
      />
    ),
  },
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

// ---------------------------------------------------------------------------------------------------------------------
// What the plays measure and press

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]): number[] => numbers.map((number) => Math.round(number))
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
const gone = async (place: HTMLElement) => waitFor(() => expect(getComputedStyle(place).visibility).toBe('hidden'), { timeout: 3000 })
const still = async (place: HTMLElement) => waitFor(() => expect([getComputedStyle(place).visibility, place.getAnimations().length]).toEqual(['visible', 0]), { timeout: 3000 })

// --- The page.
const pressOf = (canvasElement: HTMLElement): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: 'Move Booking' })
const cardOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-booking-detail]') as HTMLElement
const noteOf = (canvasElement: HTMLElement): string | null => canvasElement.querySelector('[data-detail-note]')?.textContent ?? null
const sectionOf = (canvasElement: HTMLElement, key: string): HTMLElement => canvasElement.querySelector(`[data-detail-section="${key}"]`) as HTMLElement
const rowsOf = (place: Element): (string | null)[][] => [...place.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((words) => words.textContent))
const actionsOf = (canvasElement: HTMLElement): (string | null)[] => [...(canvasElement.querySelector('[data-detail-actions]')?.children ?? [])].map((press) => press.textContent)
/** The card's line of when: "08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people". */
const whenOf = (canvasElement: HTMLElement): string | null => cardOf(canvasElement).querySelector('[data-detail-overview]')?.textContent ?? null

// --- The panel.
const panelOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-move="panel"]') as HTMLElement
const partOf = (panel: HTMLElement, part: 'note' | 'moving' | 'session-list' | 'no-sessions' | 'sessions' | 'sidebar' | 'account'): HTMLElement | null => panel.querySelector(`[data-book="${part}"]`)
const sessionsIn = (panel: HTMLElement): HTMLElement[] => [...panel.querySelectorAll<HTMLElement>('[data-book="session"]')]
const sessionAt = (panel: HTMLElement, time: string): HTMLElement => sessionsIn(panel).find((row) => row.querySelector('time')?.textContent === time) as HTMLElement
/** What stands in a row's button's place, and each row's, by its time. */
const placeOf = (row: HTMLElement): HTMLElement => row.lastElementChild?.lastElementChild as HTMLElement
const placesIn = (panel: HTMLElement): (string | null | undefined)[][] => sessionsIn(panel).map((row) => [row.querySelector('time')?.textContent, placeOf(row).textContent])
const headingOf = (panel: HTMLElement): HTMLElement => within(partOf(panel, 'sessions') as HTMLElement).getByRole('heading', { level: 2 })
const dayOf = (panel: HTMLElement): string | null => headingOf(panel).textContent
const dayRead = async (panel: HTMLElement) => waitFor(() => expect(panel.querySelector('[data-session-state="loading"]')).toBeNull())

/** Presses the page's Move Booking once the booking is read, and gives the panel once it has risen and its day is read. */
async function opened(canvasElement: HTMLElement): Promise<HTMLElement> {
  const press = await pressOf(canvasElement)
  await fontIn(press)
  await userEvent.click(press)
  const panel = panelOf(canvasElement)
  await waitFor(() => expect(Math.round(box(panel).top)).toBe(panelInset()), { timeout: 3000 })
  await dayRead(panel)
  return panel
}

const chooseDay = async (panel: HTMLElement, date: string, heading: string) => {
  await userEvent.click(panel.querySelector(`[data-day="${date}"]`) as HTMLElement)
  await waitFor(() => expect(dayOf(panel)).toBe(heading))
  await dayRead(panel)
}

// --- The popup, and the pay popup after it: both "Move booking".
const moveBooking = (canvasElement: HTMLElement): HTMLElement[] =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-change-pay="popup"]')].filter((popup) => popup.querySelector('h2')?.textContent === 'Move booking')
const popupOf = (canvasElement: HTMLElement): HTMLElement => moveBooking(canvasElement)[0] as HTMLElement
const payOf = (canvasElement: HTMLElement): HTMLElement => moveBooking(canvasElement)[1] as HTMLElement
const said = (popup: HTMLElement, part: 'note' | 'notice' | 'refused'): string | null => popup.querySelector(`[data-move="${part}"]`)?.textContent ?? null
const summaryOf = (popup: HTMLElement): (string | null)[][] => rowsOf(popup.querySelector('[data-move="summary"]') as HTMLElement)
const buttonsOf = (popup: HTMLElement): HTMLElement[] => within(popup.querySelector('[data-move="buttons"]') as HTMLElement).getAllByRole('button')
const buttonWords = (popup: HTMLElement): (string | null)[] => buttonsOf(popup).map((button) => button.textContent)
const quoted = async (popup: HTMLElement) => waitFor(() => expect(said(popup, 'note')).not.toBeNull())

/** Move here pressed on a row, and the popup once it stands still. */
async function moveHere(canvasElement: HTMLElement, panel: HTMLElement, time: string): Promise<HTMLElement> {
  await userEvent.click(within(sessionAt(panel, time)).getByRole('button', { name: `Move here, ${time}` }))
  const popup = popupOf(canvasElement)
  await still(popup)
  return popup
}

/** Figma's move: to 10:30 on Saturday the 14th. */
async function figmasMove(canvasElement: HTMLElement, panel: HTMLElement): Promise<HTMLElement> {
  await chooseDay(panel, '2026-11-14', 'Saturday 14 November')
  return moveHere(canvasElement, panel, '10:30')
}
/** To 09:15 on Friday the 13th. */
async function toFriday(canvasElement: HTMLElement, panel: HTMLElement): Promise<HTMLElement> {
  await chooseDay(panel, '2026-11-13', 'Friday 13 November')
  return moveHere(canvasElement, panel, '09:15')
}

/** The pay popup once it has its figures and stands still. */
async function paying(canvasElement: HTMLElement): Promise<HTMLElement> {
  const popup = payOf(canvasElement)
  await waitFor(() => expect(popup.querySelector('[data-change-pay="summary"]')).not.toBeNull())
  await waitFor(() => expect(popup.querySelector('[data-change-pay="pay-place"] [aria-busy="true"]')).toBeNull())
  await still(popup)
  return popup
}
const payRowsOf = (popup: HTMLElement): (string | null)[][] => rowsOf(popup.querySelector('[data-change-pay="summary"]') as HTMLElement)

const SATURDAY = MOVE_QUOTE.to.session
const FRIDAY = MOVE_QUOTE_SAME.to.session
const PEAK_ROWS = [
  ['From', '08:00 - Thursday 12 November - Off-Peak'],
  ['To', '10:30 - Saturday 14 November - Peak'],
  ['People', '2'],
]

// ---------------------------------------------------------------------------------------------------------------------
// The panel

/**
 * Figma's panel (1174:15819, 1174:13345): 24 inside the window's every edge (W120, WQ410; Figma's 12) over the shade, Close at its top right. It
 * opens on the booking's own day, in the booking panel's two columns: the calendar with the account bar 12 under it, and
 * the day, the line of what a public session is 12 under it, the card that says what is moving 32 under that, and the
 * sessions 32 under that, each a line 65 tall, 12 apart: "Current" on the booking's own, which is nothing to press, and
 * Move here on the others, every button's right edge at the row's 16. Figma draws the booking panel's Public / Private
 * toggle at the day's right; it isn't here (W92lmn2, WQ248), as a booking only moves to a public session. The Worker is
 * asked nothing of the booking yet. Left open, for the a11y check.
 */
export const Panel: Story = {
  name: 'Choosing a new time',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Choose a new time' })).toBe(panel)
    await expect(document.activeElement).toBe(within(panel).getByRole('button', { name: 'Close' }))
    await expect(cardOf(canvasElement).closest('[inert]')).not.toBeNull()
    await expect(round(box(panel).left, box(panel).top, window.innerWidth - box(panel).right, window.innerHeight - box(panel).bottom)).toEqual([24, 24, 24, 24])
    await expect(panel).toHaveAttribute('data-theme', 'dark')

    await expect(dayOf(panel)).toBe('Thursday 12 November')
    await expect(panel.querySelector('[data-day="2026-11-12"]')?.closest('[role="gridcell"]')).toHaveAttribute('aria-selected', 'true')
    await expect(within(panel).getByText('Logged in as Bob')).toBeVisible()
    await expect(within(panel).queryAllByRole('radio')).toEqual([])
    const [note, moving, list] = [partOf(panel, 'note'), partOf(panel, 'moving'), partOf(panel, 'session-list')] as [HTMLElement, HTMLElement, HTMLElement]
    await expect(note).toHaveTextContent('Public sessions are shared. Up to 6 guests per session.')
    await expect(gap(headingOf(panel), note)).toBe(12)
    const [title, words] = [...moving.children] as [HTMLElement, HTMLElement]
    await expect(title).toHaveTextContent(/^Moving your booking$/)
    await expect(words).toHaveTextContent(/^Contrast Therapy - 08:00 - Thursday 12 November - 2 people\. Choose a new public session\. Your guests and add-ons move with it\.$/)
    await expect([gap(note, moving), gap(moving, list)]).toEqual([32, 32])
    await expect(round(box(title).top - box(moving).top, gap(title, words), box(moving).bottom - box(words).bottom, box(title).left - box(moving).left)).toEqual([16, 4, 16, 16])

    await expect(placesIn(panel)).toEqual([
      ['08:00', 'Current'],
      ['09:15', 'Move here'],
      ['10:30', 'Move here'],
      ['11:30', 'Move here'],
      ['12:45', 'Move here'],
    ])
    const [current, next] = sessionsIn(panel) as [HTMLElement, HTMLElement]
    await expect(round(box(current).height, box(next).top - box(current).bottom)).toEqual([65, 12])
    await expect(current).toHaveAttribute('data-session-state', 'current')
    await expect(within(current).queryByRole('button')).toBeNull()
    for (const row of [current, next]) await expect(round(box(row).right - box(placeOf(row)).right, box(placeOf(row)).height)).toEqual([16, 33])
    // The rows' columns line up, whichever button a row has.
    const price = (row: HTMLElement): number => Math.round(box(within(row).getByText('£15')).left)
    await expect(price(current)).toBe(price(next))
    // W120 (WQ415): the time, the service and the price share what the button leaves as 1 : 2 : 2.
    const widths = [...next.querySelectorAll('p')].filter((_, index) => index % 2 === 0).map((words) => box(words.parentElement as HTMLElement).width) as [number, number, number]
    await expect([widths[1] / widths[0], widths[2] / widths[0]].map((share) => share.toFixed(1))).toEqual(['2.0', '2.0'])
    await expect(within(next).getByRole('button', { name: 'Move here, 09:15' })).toBeEnabled()
    for (const asked of [story.quotes, story.presses]) await expect(asked).toEqual([])
    await noSideways()
  },
}

/**
 * On a phone (1177:20136): one column, 32 between its parts, that scrolls as a whole: the calendar with the account bar,
 * the day (without the toggle Figma draws under it: WQ248), the line, the card, then each session with its words a line each
 * and its button the row's whole width. Left open.
 */
export const PanelMobile: Story = {
  name: 'Choosing a new time, on a phone',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await expect(round(box(panel).left, box(panel).top, window.innerWidth - box(panel).right, window.innerHeight - box(panel).bottom)).toEqual([12, 12, 12, 12])
    const [sidebar, sessions, note, moving, list] = [partOf(panel, 'sidebar'), partOf(panel, 'sessions'), partOf(panel, 'note'), partOf(panel, 'moving'), partOf(panel, 'session-list')] as HTMLElement[] as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ]
    await expect([gap(sidebar, sessions), gap(headingOf(panel), note), gap(note, moving), gap(moving, list)]).toEqual([32, 32, 32, 32])
    await expect(within(panel).queryAllByRole('radio')).toEqual([])
    for (const row of sessionsIn(panel)) await expect(Math.round(box(placeOf(row)).width)).toBe(Math.round(box(row).width) - 32)
    const choice = panel.querySelector('[data-move="choice"]') as HTMLElement
    await expect(choice.scrollWidth).toBe(choice.clientWidth)
    await noSideways()
  },
}

/** What Tab stops at inside a place, in the order it reaches them. */
const stopsIn = (place: HTMLElement): HTMLElement[] =>
  [...place.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
    (stop) => getComputedStyle(stop).visibility === 'visible' && stop.getClientRects().length > 0
  )

/**
 * W92z2 (M-a11y 7): Close is the first thing the panel has, as it is the first thing it gives the focus to. It was the
 * last, so the first Tab left the page for the browser, and a screen reader read Close after everything else. It is
 * placed by itself, so it stands where it stood: `at` from the panel's top and right, with nothing over it.
 */
const closeComesFirst =
  (at: [number, number]): NonNullable<Story['play']> =>
  async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const close = within(panel).getByRole('button', { name: 'Close' })
    await expect(document.activeElement).toBe(close)
    await expect(round(box(close).top - box(panel).top, box(panel).right - box(close).right)).toEqual(at)
    await expect(close.contains(document.elementFromPoint(box(close).left + box(close).width / 2, box(close).top + box(close).height / 2))).toBe(true)
    await expect(stopsIn(panel)[0]).toBe(close)
    // Tab goes on into the panel, and Shift+Tab comes back to Close.
    await userEvent.tab()
    await expect([panel.contains(document.activeElement), document.activeElement === close]).toEqual([true, false])
    await userEvent.tab({ shift: true })
    await expect(document.activeElement).toBe(close)
  }

export const PanelCloseFirst: Story = {
  name: 'Choosing a new time: Close is the first stop',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: closeComesFirst([12, 12]),
}

export const PanelCloseFirstMobile: Story = {
  name: 'Choosing a new time, on a phone: Close is the first stop',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: closeComesFirst([24, 16]),
}

/** The same, scrolled to the card and the sessions. Left open. */
export const PanelMobileSessions: Story = {
  name: 'Choosing a new time, on a phone, the sessions',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const choice = panel.querySelector('[data-move="choice"]') as HTMLElement
    choice.scrollTo(0, choice.scrollHeight)
    await waitFor(() => expect(box(sessionAt(panel, '12:45')).bottom).toBeLessThan(box(panel).bottom))
  },
}

/** On the narrowest phone (320) nothing is wider than the panel, or than its row. Left open. */
export const PanelNarrow: Story = {
  name: 'Choosing a new time, at 320 wide (not drawn)',
  ...on('w320'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const choice = panel.querySelector('[data-move="choice"]') as HTMLElement
    await expect(choice.scrollWidth).toBe(choice.clientWidth)
    for (const row of sessionsIn(panel)) await expect(row.scrollWidth).toBe(row.clientWidth)
    choice.scrollTo(0, (partOf(panel, 'moving') as HTMLElement).offsetTop)
    await noSideways()
  },
}

/**
 * Another day has no "Current". A full session is a full row, and one with fewer spaces than the booking's two people
 * keeps its words with Move here disabled: the Worker would refuse either. Left open.
 */
export const AnotherDay: Story = {
  name: 'Another day: a full session, and one with too few spaces (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await chooseDay(panel, '2026-11-13', 'Friday 13 November')
    await expect(placesIn(panel)).toEqual([
      ['08:00', 'Move here'],
      ['09:15', 'Move here'],
      ['10:30', 'Full'],
      ['11:30', 'Move here'],
      ['12:45', 'Move here'],
    ])
    const [full, few] = [sessionAt(panel, '10:30'), sessionAt(panel, '11:30')]
    await expect(full).toHaveAttribute('data-session-state', 'full')
    await expect(within(full).getByText('Fully booked')).toBeVisible()
    for (const button of [within(full).getByRole('button', { name: 'Full' }), within(few).getByRole('button', { name: 'Move here, 11:30' })]) await expect(button).toBeDisabled()
    await expect(within(few).getByText('1 Spot Left')).toBeVisible()
    // The card still says which booking is moving, and from when.
    await expect(partOf(panel, 'moving')).toHaveTextContent('Contrast Therapy - 08:00 - Thursday 12 November - 2 people.')
  },
}

/** A day with no sessions: the booking panel's own card in the list's place, 32 under the card that says what is moving. Left open. */
export const NoSessions: Story = {
  name: 'A day with no sessions (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await chooseDay(panel, '2026-11-18', 'Wednesday 18 November')
    const none = partOf(panel, 'no-sessions') as HTMLElement
    await expect(none).toHaveTextContent('There are no sessions on this day. Choose another day.')
    await expect(gap(partOf(panel, 'moving') as HTMLElement, none)).toBe(32)
    await expect(sessionsIn(panel)).toEqual([])
  },
}

/** W92lmn2 (WQ248): a day with private sessions alone has none to move to, and says so as a day with no sessions does. Left open. */
export const PrivateOnly: Story = {
  name: 'A day with private sessions only (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await chooseDay(panel, '2026-11-17', 'Tuesday 17 November')
    await expect(partOf(panel, 'no-sessions')).toHaveTextContent('There are no sessions on this day. Choose another day.')
    await expect([sessionsIn(panel), within(panel).queryAllByRole('radio')]).toEqual([[], []])
    await expect(partOf(panel, 'moving')).toBeVisible()
  },
}

/**
 * Esc, Close and the shade each close it and give the focus back to Move Booking, with nothing asked or sent. Opened
 * again, it is on the booking's own day, whichever day it was left on.
 */
export const Closes: Story = {
  name: 'Closing the panel',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    const closes: ((panel: HTMLElement) => Promise<unknown>)[] = [
      async () => userEvent.keyboard('{Escape}'),
      async (panel) => userEvent.click(within(panel).getByRole('button', { name: 'Close' })),
      // The shade: a press on the layer round the panel.
      async (panel) => userEvent.click(panel.parentElement as HTMLElement),
    ]
    for (const close of closes) {
      const panel = await opened(canvasElement)
      await expect(dayOf(panel)).toBe('Thursday 12 November')
      await chooseDay(panel, '2026-11-14', 'Saturday 14 November')
      await close(panel)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await gone(panel)
    }
    await expect(cardOf(canvasElement).closest('[inert]')).toBeNull()
    for (const asked of [story.quotes, story.presses]) await expect(asked).toEqual([])
  },
}

/**
 * The account bar's Log out, over the booking's page: home first, then the session ends, as the account's own Log out, so
 * the page being left never asks for a sign-in. The panel closes on the way.
 */
export const LogOut: Story = {
  name: 'Log out, from the panel',
  ...on('desktop'),
  beforeEach: () => {
    changeWorld()()
    LOGGED_OUT.mockClear()
    getRouter().push.mockClear()
  },
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(within(panel).getByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenCalledWith('/', { transitionTypes: ['page'] }))
    await expect([getRouter().push.mock.calls.length, LOGGED_OUT.mock.calls.length]).toEqual([1, 1])
    await expect(getRouter().push.mock.invocationCallOrder[0]).toBeLessThan(LOGGED_OUT.mock.invocationCallOrder[0] ?? 0)
    await gone(panel)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The popup

/**
 * Figma's popup (1135:10620): 462 wide in the middle of the page, "Move booking"; From, To, People and the price
 * difference on Surface/Card, 4 apart; what becomes of their session credit, that Jim is emailed and where a difference
 * goes; "Confirm and pay £5" and Back, the popup's width less its 16s and 8 apart; 32 between the parts. Every word is
 * Figma's but the order of the time and the day (WQ69) and the money (WQ123). Asked of the Worker for that session, once;
 * nothing sent. Left open, for the a11y check.
 */
export const Confirm: Story = {
  name: 'The popup: a session that costs more',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Move booking' })).toBe(popup)
    await expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' }))
    await expect(summaryOf(popup)).toEqual([...PEAK_ROWS, ['Price difference', '£5 to pay']])
    await expect(said(popup, 'note')).toBe('Your session credit still covers your place. We’ll email Jim the new time. If a new time is cheaper, the difference goes to your store credit.')
    await expect(buttonWords(popup)).toEqual(['Confirm and pay £5', 'Back'])

    const modal = popup.querySelector('[data-change-pay="modal"]') as HTMLElement
    const [summary, note, buttons] = ['summary', 'note', 'buttons'].map((part) => popup.querySelector(`[data-move="${part}"]`)) as [HTMLElement, HTMLElement, HTMLElement]
    const [confirm, back] = buttonsOf(popup) as [HTMLElement, HTMLElement]
    await expect(Math.round(box(modal).width)).toBe(462)
    const header = within(popup).getByRole('heading', { level: 2 }).parentElement as HTMLElement
    await expect([gap(header, summary), gap(summary, note), gap(note, buttons), gap(confirm, back)]).toEqual([32, 32, 32, 8])
    await expect(round(box(confirm).width, box(back).width, box(modal).bottom - box(back).bottom)).toEqual([430, 430, 16])
    const [from, to] = [...summary.querySelectorAll('[data-detail-row]')] as [HTMLElement, HTMLElement]
    await expect([gap(from, to), Math.round(box(from).top - box(summary).top)]).toEqual([4, 16])

    await expect(story.quotes).toEqual([{ login: 'story-login', bookingId: 'booking-1', addOns: null, session: SATURDAY, pay: { storeCredit: null, giftCard: null } }])
    await expect(story.presses).toEqual([])
  },
}

/** On a phone (1177:20372): 16 in from each side, the same parts. Left open. */
export const ConfirmMobile: Story = {
  name: 'The popup, on a phone',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await expect(round(box(popup).left, box(popup).top, window.innerWidth - box(popup).right)).toEqual([16, 80, 16])
    // Each of the two sessions is on one line, as drawn.
    for (const row of [...popup.querySelectorAll('[data-detail-row]')]) await expect(Math.round(box(row).height)).toBeLessThan(16)
    await noSideways()
  },
}

/** At 320 a session's words wrap under themselves at the right; its name stays whole beside them. Left open. */
export const ConfirmNarrow: Story = {
  name: 'The popup, at 320 wide (not drawn)',
  ...on('w320'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await quoted(popup)
    const summary = popup.querySelector('[data-move="summary"]') as HTMLElement
    await expect(summary.scrollWidth).toBe(summary.clientWidth)
    for (const row of summary.querySelectorAll('[data-detail-row]')) {
      const [name, value] = [...row.children] as [HTMLElement, HTMLElement]
      await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth)
      await expect(box(value).left - box(name).right).toBeGreaterThanOrEqual(8 - 0.5)
    }
    for (const button of buttonsOf(popup)) await expect(button.scrollWidth).toBe(button.clientWidth)
    await noSideways()
  },
}

/**
 * While the Worker is asked: the session chosen is named, with no figure and no note, and Confirm shows its ring and does
 * nothing. Then what it comes to. Back is there throughout.
 */
export const Checking: Story = {
  name: 'While the move is checked (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await expect(summaryOf(popup)).toEqual([...PEAK_ROWS, ['Price difference']])
    const [confirm, back] = buttonsOf(popup) as [HTMLElement, HTMLElement]
    await expect(confirm).toHaveAttribute('aria-busy', 'true')
    await expect([...popup.querySelectorAll('[data-busy-note]')].map((busy) => busy.textContent)).toEqual(['Checking the price'])
    await expect(back).toBeEnabled()
    await userEvent.click(confirm)
    await expect([said(popup, 'note'), getComputedStyle(payOf(canvasElement)).visibility, story.presses.length]).toEqual([null, 'hidden', 0])
    story.letGo()
    await quoted(popup)
    await expect(summaryOf(popup).at(-1)).toEqual(['Price difference', '£5 to pay'])
    await expect(buttonWords(popup)).toEqual(['Confirm and pay £5', 'Back'])
  },
}

/** The same, left as it is: for its picture and the a11y check. */
export const CheckingLeft: Story = {
  name: 'While the move is checked, left as it is (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await expect(buttonsOf(popup)[0]).toHaveAttribute('aria-busy', 'true')
  },
}

/**
 * Back goes to the panel, on the day chosen; another session is asked about afresh. A late answer about the first never
 * takes the place of the second's.
 */
export const BackToChoose: Story = {
  name: 'Back, and another session',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(Math.round(box(panel).top)).toBe(panelInset()), { timeout: 3000 })
    await gone(popup)
    await dayRead(panel)
    await expect(dayOf(panel)).toBe('Saturday 14 November')
    await expect(document.activeElement).toBe(within(panel).getByRole('button', { name: 'Close' }))
    await toFriday(canvasElement, panel)
    await quoted(popup)
    story.letGo()
    // Long enough for Saturday's own answer to have been drawn.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await expect(summaryOf(popup)[1]).toEqual(['To', '09:15 - Friday 13 November - Off-Peak'])
    await expect(summaryOf(popup).at(-1)).toEqual(['Price difference', 'None'])
    await expect(story.quotes.map((asked) => asked.session)).toEqual([SATURDAY, FRIDAY])
    await expect(story.presses).toEqual([])
  },
}

/** Esc closes the popup to the page, not to the panel, and the focus goes back to Move Booking; opened again, the panel is first. */
export const ClosesPopup: Story = {
  name: 'Closing the popup',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await userEvent.keyboard('{Escape}')
    await gone(popup)
    await expect(getComputedStyle(panel).visibility).toBe('hidden')
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    await expect(cardOf(canvasElement).closest('[inert]')).toBeNull()
    const again = await opened(canvasElement)
    await expect(dayOf(again)).toBe('Thursday 12 November')
    await expect(story.presses).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// A session that costs more: the pay step, and the booking after

/**
 * Confirm and pay goes on to the pay step every change shares (WQ240), "Move booking": the session at its new time and the
 * difference, then the ways to pay. Back goes to the popup, asked again. Left open on the pay step.
 */
export const ToPay: Story = {
  name: 'Confirm and pay: the pay step (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    const pay = await paying(canvasElement)
    await gone(popup)
    await expect(payRowsOf(pay)).toEqual([
      ['Contrast Therapy', '10:30 - Saturday 14 November'],
      ['Price difference', '£5'],
      ['To pay', '£5'],
    ])
    await expect(pay.querySelector('[data-change-pay="note"]')).toHaveTextContent('Your booking moves to the new time once it’s paid for.')
    await userEvent.click(within(pay).getByRole('button', { name: 'Back' }))
    await still(popup)
    await gone(pay)
    await quoted(popup)
    await expect(summaryOf(popup)[1]).toEqual(PEAK_ROWS[1])
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    await paying(canvasElement)
    await gone(popup)
    await expect(within(pay).getByRole('button', { name: 'Pay £5' })).toBeVisible()
    // Opened, gone on with, come back to, gone on with again: a question each time, and no press.
    await expect([story.quotes.length, story.presses.length]).toEqual([4, 0])
  },
}

/**
 * Paid with the saved card: one press, for the session chosen, with what the quote said of store credit and their credit
 * and the figures shown; the payment confirmed and its end asked of the Worker. "Booking moved to Saturday 14 November,
 * 10:30" slides in, and the booking read again is at its new time, with its new cut-offs and the move's own order. Move
 * Booking is still there, and has the focus.
 */
export const Moved: Story = {
  name: 'Paid: the booking at its new time',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_MOVE }),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    const pay = await paying(canvasElement)
    await userEvent.click(within(pay).getByRole('button', { name: 'Pay £5' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Saturday 14 November, 10:30')
    await expect(story.presses).toHaveLength(1)
    await expect(story.presses[0]).toMatchObject({
      bookingId: 'booking-1',
      sent: {
        session: SATURDAY,
        storeCreditBack: '0.00',
        credit: { kind: 'session', outcome: 'kept' },
        pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '5.00', toPay: '5.00' } },
      },
    })
    await expect((story.presses[0]?.key ?? '').length).toBeGreaterThanOrEqual(16)
    await expect(story.stripe.asked).toContain('saved card payment')
    await expect(story.finishes).toEqual([CHANGE_PAYMENT.pendingId])

    await waitFor(() => expect(whenOf(canvasElement)).toContain('10:30 - Saturday 14 November - 60 min - Public - Peak - 2 people'))
    await expect(noteOf(canvasElement)).toBe('You can move or cancel until 10:30 on Friday 13 November, 24 hours before your session. You can add add-ons until 08:30 on Saturday 14 November.')
    await expect(rowsOf(sectionOf(canvasElement, 'payment'))).toEqual([
      ['Order PAD-10482 (Visa •••• 1234)', '£18 + 1 session credit'],
      ['Order PAD-10521', '£5'],
      ['Total paid', '£23 + 1 session credit'],
    ])
    await gone(pay)
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    await expect([getComputedStyle(popup).visibility, getComputedStyle(panelOf(canvasElement)).visibility]).toEqual(['hidden', 'hidden'])
    // Moved again, the panel opens on the booking's new day, and its own session there is the one that is "Current".
    const panel = await opened(canvasElement)
    await expect(dayOf(panel)).toBe('Saturday 14 November')
    await expect(placesIn(panel).filter(([, words]) => words === 'Current')).toEqual([['10:30', 'Current']])
  },
}

/**
 * W92z2 (M-a11y 2): the page is given back before the toast speaks: its words arrive in the page behind the popup,
 * which the open popup holds inert (a screen reader doesn't read what arrives in an inert part). Asked at the very
 * moment the words arrive.
 */
export const MovedToastHeard: Story = {
  name: 'Paid: the page is given back before the toast speaks',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_MOVE, hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    const pay = await paying(canvasElement)
    await userEvent.click(within(pay).getByRole('button', { name: 'Pay £5' }))
    await waitFor(() => expect(story.finishes).toHaveLength(1))
    const toast = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    await expect([toast.textContent, heardNow(toast)]).toEqual(['', false])
    const arrives = whenWordsArrive(toast)
    story.letGo()
    await expect(await arrives).toEqual({ words: 'Booking moved to Saturday 14 November, 10:30', heard: true })
  },
}

/** The £5 on store credit (WQ240): nothing is left for a card, so the button makes the move, and Stripe is never asked. */
export const OnStoreCredit: Story = {
  name: 'The difference on store credit (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld({ after: AFTER_MOVE }),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    const pay = await paying(canvasElement)
    await userEvent.click(within(pay).getByRole('checkbox', { name: 'Store Credit' }))
    const move = await within(pay).findByRole('button', { name: 'Move booking' })
    await waitFor(() => expect(move).not.toHaveAttribute('aria-busy'))
    await expect(within(pay).getByText('No card is needed. Press Move booking to confirm.')).toBeVisible()
    await userEvent.click(move)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Saturday 14 November, 10:30')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { session: SATURDAY, storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'kept' }, pay: { storeCredit: '5.00', giftCard: null, payWith: null, confirmed: { amountDue: '5.00', toPay: '0.00' } } },
    ])
    await expect([story.stripe.asked.filter((asked) => asked.includes('payment')), story.finishes]).toEqual([[], []])
    await gone(pay)
  },
}

/**
 * Their payment is still being confirmed after 30 seconds: the pay popup closes, the Worker's words are in the gold toast
 * (WQ249), and the booking read again offers no change until it is done.
 */
export const StillConfirming: Story = {
  name: 'Its payment is still being confirmed (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ finish: [CHANGE_CONFIRMING] }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £5' }))
    const pay = await paying(canvasElement)
    await userEvent.click(within(pay).getByRole('button', { name: 'Pay £5' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await waitFor(() => expect(noteOf(canvasElement)).toContain('A payment for this booking is still being confirmed.'))
    await gone(pay)
    await expect(canvas.queryByRole('button', { name: 'Move Booking' })).toBeNull()
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Nothing to pay: the popup's own press (G10, not drawn)

/**
 * The same price: "None", and Confirm makes the move there and then: one press, with no way to pay, what the quote said
 * and the figures shown. Stripe is never asked. The toast says when the booking is now, and the page has it.
 */
export const SamePrice: Story = {
  name: 'The same price: moved by Confirm (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_MOVE_SAME }),
  play: async ({ canvasElement }) => {
    const popup = await toFriday(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await expect(summaryOf(popup)).toEqual([
      ['From', '08:00 - Thursday 12 November - Off-Peak'],
      ['To', '09:15 - Friday 13 November - Off-Peak'],
      ['People', '2'],
      ['Price difference', 'None'],
    ])
    await expect(buttonWords(popup)).toEqual(['Confirm', 'Back'])
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Friday 13 November, 09:15')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { session: FRIDAY, storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'kept' }, pay: { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } } },
    ])
    await expect((story.presses[0]?.key ?? '').length).toBeGreaterThanOrEqual(16)
    await expect([story.stripe.asked, story.finishes]).toEqual([[], []])
    await waitFor(() => expect(whenOf(canvasElement)).toContain('09:15 - Friday 13 November - 60 min - Public - Off-Peak - 2 people'))
    await gone(popup)
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    await expect(getComputedStyle(payOf(canvasElement)).visibility).toBe('hidden')
  },
}

/** The same price, left open: for its picture and the a11y check. */
export const SamePriceLeft: Story = {
  name: 'The popup: the same price (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await toFriday(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await expect(buttonWords(popup)).toEqual(['Confirm', 'Back'])
  },
}

/** A cheaper session: what goes to their store credit, and what that can do. Left open. */
export const Cheaper: Story = {
  name: 'The popup: a cheaper session (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: AFTER_MOVE, moves: { [FRIDAY]: [MOVE_QUOTE_CHEAPER] } }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await toFriday(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await expect(summaryOf(popup)).toEqual([
      ['From', '10:30 - Saturday 14 November - Peak'],
      ['To', '09:15 - Friday 13 November - Off-Peak'],
      ['People', '2'],
      ['Price difference', '£5 to your store credit'],
    ])
    await expect(said(popup, 'note')).toBe('Your session credit still covers your place. We’ll email Jim the new time. Store credit never expires and can be used on anything at checkout.')
    await expect(buttonWords(popup)).toEqual(['Confirm', 'Back'])
  },
}

/** Confirmed, the press sends the £5 shown; the booking read again says what came back, last under Payment. */
export const MovedCheaper: Story = {
  name: 'Moved to a cheaper session (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: AFTER_MOVE, after: AFTER_MOVE_CHEAPER, moves: { [FRIDAY]: [MOVE_QUOTE_CHEAPER] } }),
  play: async ({ canvasElement }) => {
    const popup = await toFriday(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Friday 13 November, 09:15')
    await expect(story.presses[0]?.sent).toMatchObject({ session: FRIDAY, storeCreditBack: '5.00', pay: { payWith: null } })
    await waitFor(() => expect(whenOf(canvasElement)).toContain('09:15 - Friday 13 November'))
    await expect(rowsOf(sectionOf(canvasElement, 'payment')).at(-1)).toEqual(['Added to your store credit (Booking moved)', '£5'])
    await gone(popup)
  },
}

/**
 * A session their credit can't be used for (Q34: a Core member's at Peak): the popup says it goes back to them and that
 * they pay for their place, and the pay step has it as a line of its own, so what the press sends is on screen there too.
 * Left open on the pay step.
 */
export const CreditBack: Story = {
  name: 'Their session credit given back (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ moves: { [SATURDAY]: [MOVE_QUOTE_CREDIT_BACK] } }),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await expect(summaryOf(popup).at(-1)).toEqual(['Price difference', '£25 to pay'])
    await expect(said(popup, 'note')).toBe(
      'Your session credit can’t be used for this session, so it goes back to you and you pay for your place instead. We’ll email Jim the new time. If a new time is cheaper, the difference goes to your store credit.'
    )
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm and pay £25' }))
    const pay = await paying(canvasElement)
    await gone(popup)
    await expect(payRowsOf(pay)).toEqual([
      ['Contrast Therapy', '10:30 - Saturday 14 November'],
      ['Session credit', 'Returned'],
      ['Price difference', '£25'],
      ['To pay', '£25'],
    ])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// When it can't be moved there, or it can't be said (not drawn)

/**
 * Refused: the Worker's words alone, and Back to choose another session, on the same day. The booking is read again
 * behind it and is as it was. Another session is then asked about as any is.
 */
export const Refused: Story = {
  name: 'Refused, then another session',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [MOVE_ONE_PER_DAY] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await waitFor(() => expect(said(popup, 'refused')).toBe(MOVE_ONE_PER_DAY.message))
    await expect([popup.querySelector('[data-move="summary"]'), said(popup, 'note'), buttonWords(popup)]).toEqual([null, null, ['Back']])
    await waitFor(() => expect(story.reads).toBe(2))
    await userEvent.click(within(popup).getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(Math.round(box(panel).top)).toBe(panelInset()), { timeout: 3000 })
    await gone(popup)
    await expect(dayOf(panel)).toBe('Saturday 14 November')
    await toFriday(canvasElement, panel)
    await quoted(popup)
    await expect([said(popup, 'refused'), buttonWords(popup)]).toEqual([null, ['Confirm', 'Back']])
  },
}

/**
 * W92z2 (M-a11y 1): the refusal is read out. The popup's status element is there from its opening, drawn and empty
 * while the move is checked, so a screen reader already knows it when the Worker's words are put into it (made together
 * with its words, as it was, it was often skipped). Empty, it takes no room.
 */
export const RefusedReadOut: Story = {
  name: 'Refused: read out (its status is there before its words)',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1, quote: [MOVE_ONE_PER_DAY] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    story.letGo()
    await waitFor(() => expect(status).toHaveTextContent(MOVE_ONE_PER_DAY.message))
    // The element that was there, and the popup's only one: the words were put into it.
    await expect([status.getAttribute('data-move'), within(popup).getAllByRole('status')]).toEqual(['refused', [status]])
  },
}

/** The same, left open: for its picture and the a11y check. */
export const RefusedWords: Story = {
  name: 'Refused: one session a day (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [MOVE_ONE_PER_DAY] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await waitFor(() => expect(said(popup, 'refused')).toBe(MOVE_ONE_PER_DAY.message))
  },
}

/**
 * Less than 24 hours to go by the time a session is chosen: the page, read again behind it, offers no move, so there is
 * nothing to go back to and the button is Close. The card's heading then has the focus, as Move Booking has gone.
 */
export const TooLate: Story = {
  name: 'Refused: less than 24 hours to go (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld({ quote: [MOVE_TOO_LATE], afterRefusal: INSIDE_24_HOURS_BOOKING }),
  play: async ({ canvas, canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await waitFor(() => expect(said(popup, 'refused')).toBe(MOVE_TOO_LATE.message))
    await waitFor(() => expect(buttonWords(popup)).toEqual(['Close']))
    await userEvent.click(buttonsOf(popup)[0] as HTMLElement)
    await gone(popup)
    await expect(getComputedStyle(panel).visibility).toBe('hidden')
    await expect(canvas.queryByRole('button', { name: 'Move Booking' })).toBeNull()
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    await expect(story.presses).toEqual([])
  },
}

/** Switched off (`website_flows`, until the lead turns it on): the Worker's words. Left open. */
export const SwitchedOff: Story = {
  name: 'Refused: switched off (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld({ quote: [CHANGES_OFF] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await waitFor(() => expect(said(popup, 'refused')).toBe(CHANGES_OFF.message))
  },
}

/**
 * Full by the time Confirm is pressed: the Worker's words in place of the summary, Back to choose another, the focus on
 * Close (the button that had it has gone), and nothing moved.
 */
export const FullAtPress: Story = {
  name: 'Refused at Confirm: the session is now full',
  ...on('desktop'),
  beforeEach: changeWorld({ press: [MOVE_SESSION_FULL] }),
  play: async ({ canvasElement }) => {
    const popup = await toFriday(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(said(popup, 'refused')).toBe(MOVE_SESSION_FULL.message))
    await expect(buttonWords(popup)).toEqual(['Back'])
    await waitFor(() => expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' })))
    await waitFor(() => expect(story.reads).toBe(2))
    await expect([story.presses.length, story.made.size]).toEqual([1, 0])
  },
}

/**
 * What it was shown has changed by the time Confirm is pressed (a price, what comes back, what becomes of a credit): the
 * Worker's words over what it comes to now, and Confirm is a new press, with the new figures under a key of its own.
 */
export const ChangedAtPress: Story = {
  name: 'What it comes to has changed at Confirm (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: AFTER_MOVE, after: AFTER_MOVE_CHEAPER, moves: { [FRIDAY]: [MOVE_QUOTE_SAME, MOVE_QUOTE_CHEAPER] }, press: [MOVE_REFUND_CHANGED] }),
  play: async ({ canvasElement }) => {
    const popup = await toFriday(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await expect(summaryOf(popup).at(-1)).toEqual(['Price difference', 'None'])
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(said(popup, 'notice')).toBe(MOVE_REFUND_CHANGED.message))
    await waitFor(() => expect(summaryOf(popup).at(-1)).toEqual(['Price difference', '£5 to your store credit']))
    await waitFor(() => expect(buttonsOf(popup)[0]).not.toHaveAttribute('aria-busy'))
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Friday 13 November, 09:15')
    await expect(story.presses.map((press) => (press.sent as { storeCreditBack: string }).storeCreditBack)).toEqual(['0.00', '5.00'])
    await expect(new Set(story.presses.map((press) => press.key)).size).toBe(2)
    await expect(story.made.size).toBe(1)
    await gone(popup)
  },
}

/** The same, left as it is: the words over the new figures. For its picture and the a11y check. */
export const ChangedWords: Story = {
  name: 'What it comes to has changed, left as it is (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: AFTER_MOVE, moves: { [FRIDAY]: [MOVE_QUOTE_SAME, MOVE_QUOTE_CHEAPER] }, press: [MOVE_REFUND_CHANGED] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await toFriday(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(summaryOf(popup).at(-1)).toEqual(['Price difference', '£5 to your store credit']))
    await expect(said(popup, 'notice')).toBe(MOVE_REFUND_CHANGED.message)
  },
}

/**
 * Confirm got no answer, though the booking was moved: the words never say it wasn't, and nothing else can be sent. The
 * same press again goes under the same key, whole as it was, so the Worker answers with what it did the first time.
 */
export const NoAnswer: Story = {
  name: 'No answer, then the same press again',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_MOVE_SAME, press: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await toFriday(canvasElement, await opened(canvasElement))
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(said(popup, 'notice')).toBe('We couldn’t confirm that this went through. Please try again.'))
    await waitFor(() => expect(whenOf(canvasElement)).toContain('09:15 - Friday 13 November'))
    await expect([summaryOf(popup)[1], story.quotes.length]).toEqual([['To', '09:15 - Friday 13 November - Off-Peak'], 1])
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking moved to Friday 13 November, 09:15')
    await expect(story.presses).toHaveLength(2)
    await expect(story.presses[1]).toEqual(story.presses[0])
    await expect(story.made.size).toBe(1)
    await gone(popup)
  },
}

/** Back, then: to the page, which has been read again, and never to the panel, where another session would be a second move. */
export const NoAnswerThenBack: Story = {
  name: 'No answer, then Back: the page, never the panel',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_MOVE_SAME, press: ['lost'] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await toFriday(canvasElement, panel)
    await gone(panel)
    await quoted(popup)
    await userEvent.click(within(popup).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(said(popup, 'notice')).not.toBeNull())
    await waitFor(() => expect(within(popup).getByRole('button', { name: 'Back' })).toBeEnabled())
    await userEvent.click(within(popup).getByRole('button', { name: 'Back' }))
    await gone(popup)
    await expect(getComputedStyle(panel).visibility).toBe('hidden')
    await expect(whenOf(canvasElement)).toContain('09:15 - Friday 13 November')
    await expect(actionsOf(canvasElement)).toEqual(['Add to calendar', 'Move Booking', 'Cancel Booking', 'View Order'])
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    await expect(story.made.size).toBe(1)
  },
}

/** What it comes to couldn't be asked: the words, and Try again, which keeps the focus and asks again. */
export const NoPrice: Story = {
  name: 'The price couldn’t be checked (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const popup = await figmasMove(canvasElement, await opened(canvasElement))
    await waitFor(() => expect(said(popup, 'notice')).toBe('We couldn’t check the price just now. Please try again.'))
    await expect(summaryOf(popup)).toEqual([...PEAK_ROWS, ['Price difference']])
    await expect(buttonWords(popup)).toEqual(['Try again', 'Back'])
    await userEvent.click(within(popup).getByRole('button', { name: 'Try again' }))
    await quoted(popup)
    await expect([said(popup, 'notice'), buttonWords(popup)]).toEqual([null, ['Confirm and pay £5', 'Back']])
    await expect(document.activeElement).toBe(buttonsOf(popup)[0])
  },
}

/** The same, left as it is: for its picture and the a11y check. */
export const NoPriceWords: Story = {
  name: 'The price couldn’t be checked, left as it is (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const popup = await figmasMove(canvasElement, panel)
    await gone(panel)
    await waitFor(() => expect(buttonWords(popup)).toEqual(['Try again', 'Back']))
  },
}

/** A login the Worker won't take any more: the popup closes, and the frame asks again who is signed in. */
export const SignedOut: Story = {
  name: 'A login that has run out',
  ...on('desktop'),
  beforeEach: () => {
    changeWorld({ quote: [{ kind: 'signed_out' }] })()
    CHECKED.mockClear()
  },
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await chooseDay(panel, '2026-11-14', 'Saturday 14 November')
    await userEvent.click(within(sessionAt(panel, '10:30')).getByRole('button', { name: 'Move here, 10:30' }))
    await waitFor(() => expect(CHECKED).toHaveBeenCalledTimes(1))
    await gone(popupOf(canvasElement))
    await gone(panel)
    await expect(story.presses).toEqual([])
  },
}
