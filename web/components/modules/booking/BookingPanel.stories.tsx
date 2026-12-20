import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useMemo, useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { checkoutAnswer } from '@/components/checkout/sample-checkout'
import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { painted, whenStill } from '@/components/ui/story-kit'
import type { BagQuoteOutput } from '@/contracts/bag'
import { CHOOSE_PEOPLE, DAY_IN_BAG, type BookView } from '@/lib/book/book'
import type { BookNowDeps } from '@/lib/book/book-now'
import { DURATION_LONG, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'
import { bagStore } from '@/lib/shop/bag'

import { BookingPanel, type BookEdit } from './BookingPanel'
import { panelInset } from './fits'
import { SAMPLE_ADD_ONS, SAMPLE_SERVICE_TYPE, SAMPLE_SESSION_PICTURES, SAMPLE_TODAY, sampleNoSessions, samplePublic, sampleQuote, sampleReads, sampleSessionsWithFull } from './sample-book'

type Day = 'available' | 'full' | 'loading' | 'none'

type OpenedProps = {
  day?: Day
  addOns?: boolean
  daysInBag?: string[]
  editing?: BookEdit | null
  /** W132: the view it opens on. */
  startView?: BookView
  onViewBag?: () => void
  onSaved?: () => void
  onAdded?: () => void
  /** W90a2 (WQ149): Book now's way on, and its token, quote and press (a story's own). */
  onLeave?: (address: string) => void
  bookNow?: BookNowDeps
  /** W90d4 (WQ183): the session types' pictures are given to the panel, as the frame gives them. */
  pictures?: boolean
  /** W111: what a price is asked of (a story's own, to count the asks). */
  quote?: typeof sampleQuote
}

/** The panel over a page, opened as a visitor opens it and closed by its own Close; its three reads are answered by the samples. */
function Opened({ day = 'available', addOns = true, daysInBag = [], editing = null, startView, onViewBag, onSaved, onAdded, onLeave, bookNow, pictures = false, quote = sampleQuote }: OpenedProps) {
  const [open, setOpen] = useState(true)
  const reads = useMemo(
    () => sampleReads({ quote, ...(day === 'loading' ? { sessions: 'never' } : day === 'none' ? { sessions: sampleNoSessions } : day === 'full' ? { sessions: sampleSessionsWithFull } : {}) }),
    [day, quote],
  )
  const inBag = useMemo(() => new Set(daysInBag), [daysInBag])
  return (
    <>
      <OverlayTexture />
      <div className="flex min-h-dvh items-start p-16">
        <Button onClick={() => setOpen(true)}>Book</Button>
      </div>
      <BookingPanel
        open={open}
        onClose={() => setOpen(false)}
        addOns={addOns ? SAMPLE_ADD_ONS : []}
        {...(pictures ? { sessionPictures: SAMPLE_SESSION_PICTURES } : {})}
        reads={reads}
        today={SAMPLE_TODAY}
        editing={editing}
        {...(startView ? { startView } : {})}
        daysInBag={inBag}
        {...(onViewBag ? { onViewBag } : {})}
        {...(onSaved ? { onSaved } : {})}
        {...(onAdded ? { onAdded } : {})}
        {...(onLeave ? { onLeave } : {})}
        {...(bookNow ? { bookNow } : {})}
      />
    </>
  )
}

/**
 * W88 (WQ124): the panel handing the page to the bag, as the frame does it: closed, its shade stays up until it has
 * slid away (`shadeHeld`), then goes at once (`shadeAtOnce`) as the bag's own takes its place.
 */
function HandingOver() {
  const [open, setOpen] = useState(true)
  const [hand, setHand] = useState<'waiting' | 'done' | null>(null)
  const reads = useMemo(() => sampleReads({}), [])
  return (
    <>
      <OverlayTexture />
      <p data-handed={hand ?? ''} className="p-16 text-copy-14">
        The page beneath.
      </p>
      <BookingPanel
        open={open}
        onClose={() => {
          setOpen(false)
          setHand('waiting')
        }}
        addOns={SAMPLE_ADD_ONS}
        reads={reads}
        today={SAMPLE_TODAY}
        shadeHeld={hand === 'waiting'}
        shadeAtOnce={hand === 'done'}
        onGone={() => setHand('done')}
      />
    </>
  )
}

/** The 08:00 sample session, as a bag line holds it. */
const EIGHT = samplePublic(SAMPLE_TODAY, '08:00')
const EDITING: BookEdit = {
  lineId: 'line-session',
  start: 'add-ons',
  line: { session: EIGHT.id, people: 2, addOns: [{ addOn: 'towel-one', quantity: 1 }] },
  session: { view: 'public', session: { id: EIGHT.id, startsAt: EIGHT.startsAt, minutes: EIGHT.minutes, service: EIGHT.service, band: EIGHT.band }, group: null },
}

const meta = {
  title: 'Modules/Booking/BookingPanel',
  component: Opened,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof Opened>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
const part = (root: HTMLElement, name: string) => root.querySelector(`[data-book="${name}"]`) as HTMLElement
const rowsIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-book="session"]')]
const wordsOf = (row: HTMLElement) => [...row.querySelectorAll('p')].map((words) => words.textContent)

/** Chooses one person on a row (each starts at 0: W111, WQ364) and presses its Book. */
const bookForOne = async (row: HTMLElement, time = '08:00') => {
  await userEvent.click(within(row).getByRole('button', { name: 'One more' }))
  await userEvent.click(within(row).getByRole('button', { name: `Book ${time}` }))
}

/** The panel, once it has slid into its place and the day's sessions are in. */
const opened = async ({ canvasElement }: Parameters<Play>[0], rows = 5) => {
  const dialog = canvasElement.querySelector('[role="dialog"]') as HTMLElement
  await waitFor(() => expect(Math.round(box(dialog).top)).toBe(panelInset()), { timeout: 3000 })
  if (rows > 0) await waitFor(() => expect(dialog.querySelectorAll('[data-session-state]:not([data-session-state="loading"])')).toHaveLength(rows), { timeout: 3000 })
  return { dialog, panel: within(dialog) }
}

/**
 * Figma "BookingPanel", Step=sessions, View=public, Member=no, Day=available, Device=desktop (1174:13206; over a
 * page 931:10453): a Dark panel 24px inside every edge of the window (W120, WQ410; Figma's 12), 80px down to the calendar (6 of its 24
 * columns, from the 2nd) and the day's heading (13 columns, from the 10th), with Close at its top right. It opens on
 * the first day with a session to book (WQ65): Thursday the 12th, chosen in the calendar.
 */
export const Public: Story = {
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    await expect([dialog.getAttribute('aria-modal'), dialog.dataset.theme, dialog.getAttribute('aria-label')]).toEqual(['true', 'dark', 'Book'])
    await expect(round(box(dialog).left, window.innerWidth - box(dialog).right, window.innerHeight - box(dialog).bottom)).toEqual([24, 24, 24])
    await expect(getComputedStyle(dialog).borderRadius).toBe('4px')
    const close = panel.getByRole('button', { name: 'Close' })
    await expect(close).toHaveFocus()
    await expect(round(box(dialog).right - box(close).right, box(close).top - box(dialog).top)).toEqual([12, 12])

    // The two columns, on the panel's own grid: 16px margins, 8px gutters, 24 columns.
    const column = (box(dialog).width - 32 - 23 * 8) / 24
    const calendar = part(dialog, 'calendar')
    const sessions = part(dialog, 'sessions')
    await expect(round(box(calendar).left - box(dialog).left, box(calendar).width, box(calendar).top - box(dialog).top)).toEqual(round(16 + column + 8, column * 6 + 40, 80))
    await expect(round(box(sessions).left - box(dialog).left, box(sessions).width, box(sessions).top - box(dialog).top)).toEqual(round(16 + (column + 8) * 9, column * 13 + 96, 80))

    // The calendar: six weeks tall, the 12th chosen, the days before it muted. A day ahead with no sessions (the
    // 18th, the 25th) is a day like any other (WQ78).
    await expect(panel.getByRole('heading', { name: 'November 2026' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Thursday 12 November 2026' })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByRole('button', { name: 'Wednesday 11 November 2026' })).toHaveAttribute('aria-disabled', 'true')
    for (const day of ['Friday 13 November 2026', 'Wednesday 18 November 2026', 'Wednesday 25 November 2026']) await expect(panel.getByRole('button', { name: day })).toHaveAttribute('aria-disabled', 'false')
    await expect(panel.getByRole('button', { name: 'Previous month' })).toBeDisabled()
    // The log-in bar, 12px beneath it.
    const account = part(dialog, 'account')
    await expect(Math.round(box(account).top - box(calendar).bottom)).toBe(12)
    await expect(within(account).getByText('Member? Log in to use your credits.')).toBeVisible()
    await expect(within(account).getByRole('button', { name: 'Log in' })).toBeVisible()

    // The day's heading with the toggle at its right; 12px beneath, the line; 32px beneath that, the sessions.
    const heading = panel.getByRole('heading', { name: 'Thursday 12 November' })
    const toggle = panel.getByRole('radiogroup', { name: 'Kind of session' })
    await expect(Math.round(box(sessions).right - box(toggle).right)).toBe(0)
    await expect(within(toggle).getByRole('radio', { name: 'Public' })).toBeChecked()
    const note = part(dialog, 'note')
    await expect([note.textContent, getComputedStyle(note).fontSize]).toEqual(['Public sessions are shared. Up to 6 guests per session.', '12px'])
    await expect(Math.round(box(note).top - box(toggle).bottom)).toBe(12)
    const rows = rowsIn(dialog)
    await expect(Math.round(box(rows[0]!).top - box(note).bottom)).toBe(32)
    await expect(Math.round(box(rows[1]!).top - box(rows[0]!).bottom)).toBe(12)
    await expect(wordsOf(rows[0]!)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Off-Peak', '£15 per person', '3 Spots Left'])
    await expect(rows.map((row) => row.querySelector('time')?.textContent)).toEqual(['08:00', '09:15', '10:30', '11:30', '12:45'])
    await expect(box(heading).left).toBe(box(rows[0]!).left)

    // Esc shuts it, and focus goes back to what opened it; the page's own Book opens it again, on a fresh visit.
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
    // Shut, it waits wholly below the window, its 24px counted (W120), so the next opening starts from out of sight.
    await expect(Math.round(box(dialog).top)).toBe(window.innerHeight)
    await userEvent.click(within(context.canvasElement).getByRole('button', { name: 'Book' }))
    await waitFor(() => expect(Math.round(box(dialog).top)).toBe(panelInset()), { timeout: 3000 })
    await waitFor(() => expect(rowsIn(dialog)).toHaveLength(5))
  },
}

/** The panel inside a stand-in for the frame's account: Wayne signed in, and Log out signing out. */
function OpenedSignedIn() {
  const [state, setState] = useState<AccountState>({ status: 'signed_in', me: { firstName: 'Wayne', email: 'wayne@example.com', sections: ['dashboard', 'bookings', 'details'] } })
  const account = useMemo<Account>(() => ({ state, check: async () => state, logOut: async () => setState({ status: 'signed_out' }) }), [state])
  return (
    <AccountContext value={account}>
      <Opened />
    </AccountContext>
  )
}

/**
 * W93a (WQ233): signed in, the bar under the calendar is Figma's State=Signed in (AccountBar, 1150:11972): "Logged in
 * as Wayne" with Log out, in the signed-out bar's place and size. Log out pressed with the panel open, the bar is the
 * signed-out one at once, and the panel stays as it was: open, on the same day, with its sessions.
 */
export const SignedInBar: Story = {
  name: 'Signed in: the account bar, and Log out with the panel open',
  render: () => <OpenedSignedIn />,
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    const [calendar, account] = [part(dialog, 'calendar'), part(dialog, 'account')]
    await expect(round(box(account).top - box(calendar).bottom, box(account).width - box(calendar).width, box(account).height)).toEqual([12, 0, 49])
    await expect([account.dataset.state, account.querySelector('p')?.textContent]).toEqual(['signed-in', 'Logged in as Wayne'])
    const logOut = within(account).getByRole('button', { name: 'Log out' })
    await userEvent.click(logOut)
    await waitFor(() => expect(account.dataset.state).toBe('signed-out'))
    await expect(within(account).getByText('Member? Log in to use your credits.')).toBeVisible()
    await expect(within(account).getByRole('button', { name: 'Log in' })).toBe(logOut)
    await expect(round(box(account).top - box(calendar).bottom, box(account).height)).toEqual([12, 49])
    // The panel is as it was.
    await expect(Math.round(box(dialog).top)).toBe(24)
    await expect(panel.getByRole('button', { name: 'Thursday 12 November 2026' })).toHaveAttribute('aria-pressed', 'true')
    await expect(rowsIn(dialog)).toHaveLength(5)
  },
}

/**
 * View=private 60 (1174:13247): Private chosen, "You have the whole venue. Up to 10 guests per session." in Copy 14,
 * the day's lengths as a second toggle 32px beneath it, and each session with its group's price and the group
 * beneath: "£105" over "1-6 People", and at 7 people "£120" over "7 People" (1174:13242).
 */
export const PrivateSixty: Story = {
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    await userEvent.click(panel.getByRole('radio', { name: 'Private' }))
    const note = part(dialog, 'note')
    await expect([note.textContent, getComputedStyle(note).fontSize]).toEqual(['You have the whole venue. Up to 10 guests per session.', '14px'])
    const lengths = panel.getByRole('radiogroup', { name: 'Length of session' })
    await expect(within(lengths).getAllByRole('radio').map((one) => [one.parentElement?.textContent, (one as HTMLInputElement).checked])).toEqual([['60 min', true], ['120 min', false]])
    await expect(round(box(lengths).top - box(note).bottom, box(lengths).left - box(note).left)).toEqual([32, 0])
    const rows = rowsIn(dialog)
    await expect(rows).toHaveLength(5)
    await expect(Math.round(box(rows[0]!).top - box(lengths).bottom)).toBe(32)
    await expect(wordsOf(rows[0]!)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Private - Off-Peak', '£105', '1-6 People'])
    // The stepper goes from 0 to the most the session allows; the price is the group's the count falls in.
    const row = within(rows[1]!)
    const more = row.getByRole('button', { name: 'One more' })
    await expect(row.getByRole('button', { name: 'One fewer' })).toHaveAttribute('aria-disabled', 'true')
    // W115 (WQ390): the line under the price counts the people chosen.
    await userEvent.click(more)
    await expect(wordsOf(rows[1]!).slice(4)).toEqual(['£105', '1 Person'])
    for (let people = 2; people <= 6; people += 1) await userEvent.click(more)
    await expect(wordsOf(rows[1]!).slice(4)).toEqual(['£105', '6 People'])
    await userEvent.click(more)
    await expect(wordsOf(rows[1]!).slice(4)).toEqual(['£120', '7 People'])
    for (let people = 8; people <= 10; people += 1) await userEvent.click(more)
    await expect(wordsOf(rows[1]!).slice(4)).toEqual(['£165', '10 People'])
    await expect(more).toHaveAttribute('aria-disabled', 'true')
    // At the most the plus is faded, Text/Muted Primary as IconButton's disabled state (W83, Wayne 27 Nov).
    const muted = painted(more, 'text-text-muted-primary', 'color')
    await whenStill(more)
    await waitFor(() => expect(getComputedStyle(more).color).toBe(muted))
  },
}

/** View=private 120 (1174:13266): the second length chosen, its three sessions, "120 min" and "£210" over "1-6 People". */
export const PrivateOneTwenty: Story = {
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    await userEvent.click(panel.getByRole('radio', { name: 'Private' }))
    await userEvent.click(panel.getByRole('radio', { name: '120 min' }))
    const rows = rowsIn(dialog)
    await expect(rows.map((row) => row.querySelector('time')?.textContent)).toEqual(['08:00', '10:30', '12:45'])
    await expect(wordsOf(rows[0]!)).toEqual(['08:00', '120 min', 'Contrast Therapy', 'Private - Off-Peak', '£210', '1-6 People'])
  },
}

/** Day=loading (1180:20590): the heading, the toggle and five loading rows on Surface/Card Disabled, each the size of a session's row. */
export const Loading: Story = {
  args: { day: 'loading' },
  play: async (context) => {
    const { dialog, panel } = await opened(context, 0)
    await waitFor(() => expect(panel.getByRole('heading', { name: 'Thursday 12 November' })).toBeVisible())
    const rows = rowsIn(dialog)
    await expect(rows.map((row) => [row.dataset.sessionState, row.closest('li')?.getAttribute('aria-hidden')])).toEqual(Array.from({ length: 5 }, () => ['loading', 'true']))
    await expect(round(box(rows[0]!).height, box(rows[1]!).top - box(rows[0]!).bottom)).toEqual([65, 12])
    await expect(panel.getByText('Loading sessions')).toBeInTheDocument()
    await expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull()
    // A bar for each of the row's words, and one for its buttons.
    await expect(rows[0]!.querySelectorAll('p')).toHaveLength(6)
    await expect(getComputedStyle(rows[0]!.querySelector('p')!).color).toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
  },
}

/**
 * Day=none (1180:20451): in the list's place, 32px under the heading, a Surface/Card card saying so in Copy 12 and
 * Text/Primary; no line above it.
 */
export const NoSessions: Story = {
  args: { day: 'none' },
  play: async (context) => {
    const { dialog, panel } = await opened(context, 0)
    const card = await waitFor(() => panel.getByText('There are no sessions on this day. Choose another day.'))
    await expect(card.dataset.book).toBe('no-sessions')
    await expect(part(dialog, 'note')).toBeNull()
    const toggle = panel.getByRole('radiogroup', { name: 'Kind of session' })
    await expect(round(box(card).top - box(toggle).bottom, box(card).height)).toEqual([32, 25])
    await expect([getComputedStyle(card).paddingLeft, getComputedStyle(card).fontSize]).toEqual(['16px', '12px'])
    await expect(rowsIn(dialog)).toHaveLength(0)
  },
}

/**
 * W78b (WQ78): a day ahead with no sessions can be chosen, and says so where its sessions would be (Day=none); the
 * days before today can't. The panel still opens on the first day with a session to book (WQ65): the 12th. Choosing
 * the 18th, which has none, shows the card under the day's own heading; the 13th brings its sessions back; Private
 * on a day with none says the same.
 */
export const DayWithNoSessions: Story = {
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    const day = (name: string) => panel.getByRole('button', { name })
    await expect(day('Thursday 12 November 2026')).toHaveAttribute('aria-pressed', 'true')
    const none = day('Wednesday 18 November 2026')
    await expect(getComputedStyle(none).color).toBe(getComputedStyle(day('Friday 13 November 2026')).color)
    await userEvent.click(none)
    await expect(none).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(panel.getByRole('heading', { name: 'Wednesday 18 November' })).toBeVisible())
    const card = await waitFor(() => panel.getByText('There are no sessions on this day. Choose another day.'))
    await expect([card.getAttribute('role'), card.dataset.book]).toEqual(['status', 'no-sessions'])
    await expect(rowsIn(dialog)).toHaveLength(0)
    await expect(part(dialog, 'note')).toBeNull()
    await userEvent.click(panel.getByRole('radio', { name: 'Private' }))
    await expect(panel.getByText('There are no sessions on this day. Choose another day.')).toBeVisible()
    await expect(panel.queryByRole('radiogroup', { name: 'Length of session' })).toBeNull()
    await userEvent.click(panel.getByRole('radio', { name: 'Public' }))

    // A day gone by takes no press: the 18th stays chosen.
    await userEvent.click(day('Wednesday 11 November 2026'))
    await expect(none).toHaveAttribute('aria-pressed', 'true')
    // A day with sessions brings them back.
    await userEvent.click(day('Friday 13 November 2026'))
    await waitFor(() => expect(rowsIn(dialog)).toHaveLength(5))
    await expect(panel.queryByText('There are no sessions on this day. Choose another day.')).toBeNull()
  },
}

/**
 * A day with a full session (Figma "SessionRow", State=Full, 1180:19887; no panel variant draws one in a list): the
 * 09:15 row on Surface/Card Disabled, "Fully booked" under its price, and a disabled "Full" where its stepper and
 * Book would be, its right edge level with the other rows' Book.
 */
export const FullSession: Story = {
  args: { day: 'full' },
  play: async (context) => {
    const { dialog } = await opened(context)
    const rows = rowsIn(dialog)
    await expect(rows.map((row) => row.dataset.sessionState)).toEqual(['bookable', 'full', 'bookable', 'bookable', 'bookable'])
    const full = within(rows[1]!)
    await expect(wordsOf(rows[1]!)).toEqual(['09:15', '60 min', 'Contrast Therapy', 'Off-Peak', '£15 per person', 'Fully booked'])
    const button = full.getByRole('button', { name: 'Full' })
    await expect(button).toBeDisabled()
    await expect(full.queryByRole('group')).toBeNull()
    const book = within(rows[0]!).getByRole('button', { name: 'Book 08:00' })
    await expect(round(box(button).right, box(button).height, box(rows[1]!).height)).toEqual(round(box(book).right, box(book).height, box(rows[0]!).height))
    await expect(getComputedStyle(rows[1]!).backgroundColor).not.toBe(getComputedStyle(rows[0]!).backgroundColor)
    // The price's column is where every other row's is.
    await expect(Math.round(box(full.getByText('£15 per person')).left)).toBe(Math.round(box(within(rows[0]!).getByText('£15 per person')).left))
  },
}

/**
 * Step=add-ons (1174:13322, with BookingSummary's non-member scenarios): after Book, "Add ons" over the cards, three
 * to a row (12 columns, from the 2nd), and "Your booking" (7 columns, from the 16th). An add-on added shows its
 * stepper, has its line in the summary and is in the total; Change goes back with the day and the people kept.
 */
export const AddOns: Story = {
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    const first = within(rowsIn(dialog)[0]!)
    await userEvent.click(first.getByRole('button', { name: 'One more' }))
    await userEvent.click(first.getByRole('button', { name: 'One more' }))
    await userEvent.click(first.getByRole('button', { name: 'Book 08:00' }))
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await waitFor(() => expect(within(summary).getByRole('heading', { name: 'Your Booking' })).toHaveFocus())

    const column = (box(dialog).width - 32 - 23 * 8) / 24
    const addOns = panel.getByRole('region', { name: 'Add ons' })
    const cards = [...addOns.querySelectorAll<HTMLElement>('[data-book="add-on"]')]
    await expect(cards).toHaveLength(6)
    await expect(round(box(cards[0]!).left - box(dialog).left, box(cards[0]!).width, box(cards[1]!).left - box(cards[0]!).right, box(cards[3]!).top - box(cards[0]!).bottom)).toEqual(round(16 + column + 8, (column * 12 + 88 - 8) / 3, 4, 40))
    await expect(round(box(summary).left - box(dialog).left, box(summary).width, box(summary).top - box(dialog).top)).toEqual(round(16 + (column + 8) * 15, column * 7 + 48, 80))

    const words = (root: HTMLElement) => [...root.querySelectorAll('dt, dd')].map((one) => one.textContent)
    await expect(within(summary).getByText('Contrast Therapy')).toBeVisible()
    await expect(within(summary).getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(within(summary).getByText('60 min - Public - Off-Peak')).toBeVisible()
    await expect(words(summary)).toEqual(['2 People', '£30', 'Total to pay', '£30'])

    // Add one towel hire, then a second; and a coffee, which has no picture.
    await userEvent.click(panel.getByRole('button', { name: 'Add One Towel Hire' }))
    const towels = within(cards[0]!)
    await waitFor(() => expect(towels.getByRole('button', { name: 'One more' })).toHaveFocus())
    await userEvent.click(towels.getByRole('button', { name: 'One more' }))
    await userEvent.click(panel.getByRole('button', { name: 'Add Cold Brew Coffee with Oat Milk and Vanilla Syrup, Large' }))
    await expect(words(summary)).toEqual(['2 People', '£30', 'One Towel Hire × 2', '£6', 'Cold Brew Coffee with Oat Milk and Vanilla Syrup, Large × 1', '£4.50', 'Total to pay', '£40.50'])
    await expect(within(summary).getByRole('heading', { name: 'Add-Ons' })).toBeVisible()
    await expect(cards[5]!.querySelector('img')).toBeNull()
    await expect(cards[0]!.querySelector('img')).not.toBeNull()

    // Add to bag and Book now, side by side; the two notes beneath.
    const [add, now] = [within(summary).getByRole('button', { name: 'Add to bag' }), within(summary).getByRole('button', { name: 'Book now' })]
    await expect(round(box(now).left - box(add).right, box(add).width - box(now).width, box(add).height)).toEqual([12, 0, 33])
    await expect(within(summary).getByText(/^Guests’ details are added at checkout\./)).toHaveTextContent('Cancel more than 24 hours before the session for store credit.')

    // Change: back to the sessions, the 12th still chosen and the stepper still on 2.
    await userEvent.click(within(summary).getByRole('button', { name: 'Change the session' }))
    await waitFor(() => expect(rowsIn(dialog)).toHaveLength(5))
    await expect(panel.getByRole('button', { name: 'Thursday 12 November 2026' })).toHaveAttribute('aria-pressed', 'true')
    const again = within(rowsIn(dialog)[0]!)
    await expect(again.getByRole('status')).toHaveTextContent('2')
    await waitFor(() => expect(again.getByRole('button', { name: 'Book 08:00' })).toHaveFocus())
  },
}

/**
 * W111 (WQ364): the number of people starts at 0, public and private. Book pressed at 0 asks no price and goes nowhere:
 * the row says the number is still to be chosen. Choosing 1 takes the words away, and Book then works as it always has.
 */
export const NobodyChosen: Story = {
  args: { onAdded: fn(), onLeave: fn(), quote: fn(sampleQuote) },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [], added: null })
    const { dialog, panel } = await opened({ args, ...context })
    const numbers = () => rowsIn(dialog).map((row) => within(row).getByRole('status').textContent)
    await expect(numbers()).toEqual(['0', '0', '0', '0', '0'])
    await userEvent.click(panel.getByRole('radio', { name: 'Private' }))
    await expect(numbers()).toEqual(['0', '0', '0', '0', '0'])
    await userEvent.click(panel.getByRole('radio', { name: 'Public' }))

    const [first, second] = rowsIn(dialog) as [HTMLElement, HTMLElement]
    const book = within(first).getByRole('button', { name: 'Book 08:00' })
    await userEvent.click(book)
    const words = within(first).getByRole('alert')
    await expect(words).toHaveTextContent(CHOOSE_PEOPLE)
    await expect(within(first).getByRole('group', { name: 'Number of people, 08:00' })).toHaveAccessibleDescription(CHOOSE_PEOPLE)
    await expect(book).toHaveFocus()
    await expect(dialog.querySelector('[data-book-step]')).toHaveAttribute('data-book-step', 'sessions')
    await expect(args.quote).not.toHaveBeenCalled()
    await expect(bagStore.getState().items).toEqual([])

    // Another row's Book moves the words to that row.
    await userEvent.click(within(second).getByRole('button', { name: 'Book 09:15' }))
    await expect([within(first).queryByRole('alert'), within(second).queryByRole('alert')?.textContent]).toEqual([null, CHOOSE_PEOPLE])

    // Somebody chosen: no words, and Book asks that many people's price and goes on.
    await userEvent.click(within(second).getByRole('button', { name: 'One more' }))
    await expect(within(second).queryByRole('alert')).toBeNull()
    await userEvent.click(within(second).getByRole('button', { name: 'Book 09:15' }))
    await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await expect(args.quote).toHaveBeenCalledTimes(1)
    await expect(args.quote).toHaveBeenCalledWith(expect.stringContaining('09:15'), 1)
  },
}

/** W111 (WQ364): opened to change a booking, the rows start at that booking's number of people, not 0. */
export const ChangingABooking: Story = {
  args: { editing: { ...EDITING, start: 'sessions' } },
  play: async (context) => {
    const { dialog } = await opened(context)
    await expect(rowsIn(dialog).map((row) => within(row).getByRole('status').textContent)).toEqual(['2', '2', '2', '2', '2'])
  },
}

const viewChosen = (dialog: HTMLElement) => (within(dialog).getAllByRole('radio', { name: /^(Public|Private)$/ }) as HTMLInputElement[]).map((radio) => radio.checked || radio.getAttribute('aria-checked') === 'true')

/** W132 (WQ481): opened on the Private view, as a link to /book?view=private asks: its radio is the one chosen, and the private times are there. */
export const OpenedOnPrivate: Story = {
  args: { startView: 'private' },
  play: async (context) => {
    const { dialog } = await opened(context)
    await expect(viewChosen(dialog)).toEqual([false, true])
  },
}

/** W132: a booking being changed keeps its own view, whatever view the panel was asked to open on. */
export const ChangingABookingKeepsItsView: Story = {
  args: { startView: 'private', editing: { ...EDITING, start: 'sessions' } },
  play: async (context) => {
    const { dialog } = await opened(context)
    await expect(viewChosen(dialog)).toEqual([true, false])
    await expect(rowsIn(dialog).map((row) => within(row).getByRole('status').textContent)).toEqual(['2', '2', '2', '2', '2'])
  },
}

/**
 * Device=mobile (1176:17691; over a page 1576:62766): 12px inside every edge, 64px down to the calendar, Close 24px
 * down and 16px in; one column, the calendar and the log-in bar, then 32px beneath the heading with the toggle
 * under it, the line and the sessions, each row its three lines of words over a full-width stepper and Book.
 */
export const Mobile: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    await expect(round(box(dialog).left, box(dialog).top, window.innerWidth - box(dialog).right, window.innerHeight - box(dialog).bottom)).toEqual([12, 12, 12, 12])
    const close = panel.getByRole('button', { name: 'Close' })
    await expect(round(box(dialog).right - box(close).right, box(close).top - box(dialog).top)).toEqual([16, 24])
    const calendar = part(dialog, 'calendar')
    const account = part(dialog, 'account')
    const sessions = part(dialog, 'sessions')
    await expect(round(box(calendar).left - box(dialog).left, box(dialog).right - box(calendar).right, box(calendar).top - box(dialog).top)).toEqual([16, 16, 64])
    await expect(round(box(account).top - box(calendar).bottom, box(sessions).top - box(account).bottom)).toEqual([12, 32])
    const heading = panel.getByRole('heading', { name: 'Thursday 12 November' })
    const toggle = panel.getByRole('radiogroup', { name: 'Kind of session' })
    await expect(round(box(toggle).top - box(heading).bottom, box(toggle).left - box(heading).left)).toEqual([16, 0])
    const note = part(dialog, 'note')
    await expect(Math.round(box(note).top - box(toggle).bottom)).toBe(32)
    const row = rowsIn(dialog)[0]!
    const stepper = within(row).getByRole('group', { name: 'Number of people, 08:00' })
    const book = within(row).getByRole('button', { name: 'Book 08:00' })
    await expect(round(box(stepper).width, box(book).width, box(book).top - box(stepper).bottom)).toEqual(round(box(row).width - 32, box(row).width - 32, 8))
    // Figma's 165 counts each of its lines of capitals as 9px; here a line is a little under.
    await expect(Math.abs(box(row).height - 165)).toBeLessThan(4)
    // The whole column scrolls inside the panel; Close stays put.
    const scroller = dialog.querySelector('[data-book-step]') as HTMLElement
    await expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight)
    scroller.scrollTop = 200
    await expect(Math.round(box(close).top - box(dialog).top)).toBe(24)
  },
}

/**
 * W87, WQ116: Day=in bag (1174:13281). The 12th has a session in the bag already: in the list's place the card with
 * Figma's words and "View your bag" at its right, 8px round and 16px at its left; the heading and toggle stay.
 */
export const DayInBag: Story = {
  args: { daysInBag: [SAMPLE_TODAY], onViewBag: fn() },
  play: async ({ args, ...context }) => {
    const { dialog, panel } = await opened({ args, ...context }, 0)
    const card = await waitFor(() => part(dialog, 'in-bag'))
    await expect(card).toHaveTextContent(DAY_IN_BAG)
    await expect(rowsIn(dialog)).toHaveLength(0)
    await expect(part(dialog, 'note')).toBeNull()
    const view = panel.getByRole('button', { name: 'View your bag' })
    const words = card.querySelector('p') as HTMLElement
    await expect(round(box(card).right - box(view).right, box(words).left - box(card).left, box(view).top - box(card).top)).toEqual([8, 16, 8])
    await userEvent.click(view)
    await expect(args.onViewBag).toHaveBeenCalledTimes(1)
    // Another day is as it was.
    await userEvent.click(panel.getByRole('button', { name: 'Friday 13 November 2026' }))
    await waitFor(() => expect(rowsIn(dialog)).toHaveLength(5))
    await expect(part(dialog, 'in-bag')).toBeNull()
  },
}

/** Day=in bag on a phone (1180:20848): the button under the words, the card's width less its sides. */
export const DayInBagMobile: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: { daysInBag: [SAMPLE_TODAY], onViewBag: fn() },
  play: async (context) => {
    const { dialog, panel } = await opened(context, 0)
    const card = await waitFor(() => part(dialog, 'in-bag'))
    const view = panel.getByRole('button', { name: 'View your bag' })
    const words = card.querySelector('p') as HTMLElement
    await expect(round(box(view).top - box(words).bottom, box(view).left - box(card).left, box(card).right - box(view).right)).toEqual([16, 16, 8])
  },
}

/**
 * W87: the bag's "Edit add-ons" opens the panel at its add-ons step for that line, with its people and add-ons; Add to
 * bag saves back to the same line (no new line, no toast).
 */
export const EditAddOns: Story = {
  args: { editing: EDITING, onSaved: fn(), onAdded: fn() },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [{ lineId: 'line-session', kind: 'booking', ...EDITING.line, show: { name: 'Contrast Therapy', detail: null, picture: null, startsAt: EIGHT.startsAt, session: EDITING.session } }] })
    const { dialog, panel } = await opened({ args, ...context }, 0)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }), { timeout: 3000 })
    const words = [...summary.querySelectorAll('dt, dd')].map((one) => one.textContent)
    await expect(words).toEqual(['2 People', '£30', 'One Towel Hire × 1', '£3', 'Total to pay', '£33'])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add Robe Hire' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onSaved).toHaveBeenCalledTimes(1)
    await expect(args.onAdded).not.toHaveBeenCalled()
    const items = bagStore.getState().items
    await expect(items).toHaveLength(1)
    await expect(items[0]).toMatchObject({ lineId: 'line-session', people: 2, addOns: [{ addOn: 'towel-one', quantity: 1 }, { addOn: 'robe', quantity: 1 }] })
    bagStore.setState({ items: [] })
  },
}

/** WQ124: a session added from the panel tells the frame, which opens the bag once the panel has gone. */
export const AddedToTheBag: Story = {
  args: { onAdded: fn() },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [] })
    const { dialog, panel } = await opened({ args, ...context })
    await bookForOne(rowsIn(dialog)[0]!)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onAdded).toHaveBeenCalledTimes(1)
    await expect(bagStore.getState().items).toMatchObject([{ kind: 'booking', session: EIGHT.id, people: 1, show: { name: 'Contrast Therapy', startsAt: EIGHT.startsAt } }])
    bagStore.setState({ items: [], added: null })
  },
}

/** The panel's, its shade's and the shade's grain's transition times and curves, as a browser reports them. */
const motionOf = (canvasElement: HTMLElement) =>
  ['[role="dialog"]', '[data-overlay="shade"]', '[data-overlay="grain"]'].map((selector) => {
    const style = getComputedStyle(canvasElement.querySelector(selector) as HTMLElement)
    return [style.transitionDuration, style.transitionTimingFunction]
  })

/**
 * WQ223 (Wayne, 8 Dec): the long duration on the smooth curve, opening and closing alike, for the panel, its shade and
 * the shade's grain: the same time and the same curve in and out, as every panel.
 */
const MOTION = [`${DURATION_LONG}s`, EASE_SMOOTH_CSS]

/**
 * W92y (WQ220, Wayne, 8 Dec; it replaces WQ126's times for this panel) and WQ223 (it replaces WQ220's curve): it opens
 * and closes over the long duration both ways, on the smooth curve both ways, the shade with it each way.
 */
export const Timing: Story = {
  play: async (context) => {
    const { panel } = await opened(context)
    await expect(motionOf(context.canvasElement)).toEqual([MOTION, MOTION, MOTION])
    await userEvent.click(panel.getByRole('button', { name: 'Close' }))
    await expect(motionOf(context.canvasElement)).toEqual([MOTION, MOTION, MOTION])
  },
}

/** W92y (WQ220) and WQ223: the same on a phone. */
export const TimingOnAPhone: Story = {
  name: 'Timing, on a phone',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async (context) => {
    const { panel } = await opened(context, 0)
    await expect(motionOf(context.canvasElement)).toEqual([MOTION, MOTION, MOTION])
    await userEvent.click(panel.getByRole('button', { name: 'Close' }))
    await expect(motionOf(context.canvasElement)).toEqual([MOTION, MOTION, MOTION])
  },
}

/**
 * W88 (WQ124): handing the page to the bag. Closed, the panel slides away while its shade stays; once it has gone
 * (`onGone`) the shade goes at once, with no fade, as the bag's own takes its place: nothing overlaps, and the page is
 * never seen between the two.
 */
export const HandsThePageToTheBag: Story = {
  name: 'Hands the page to the bag',
  render: () => <HandingOver />,
  play: async (context) => {
    const { dialog, panel } = await opened(context)
    const shade = context.canvasElement.querySelector('[data-overlay="shade"]') as HTMLElement
    const handed = context.canvasElement.querySelector('[data-handed]') as HTMLElement
    await userEvent.click(panel.getByRole('button', { name: 'Close' }))
    // Sliding away: the shade is still up.
    await expect([handed.dataset.handed, getComputedStyle(shade).opacity, getComputedStyle(shade).visibility]).toEqual(['waiting', '1', 'visible'])
    await waitFor(() => expect(handed.dataset.handed).toBe('done'), { timeout: 3000 })
    // Gone: the panel is out of sight, and the shade has gone at once.
    await expect(getComputedStyle(dialog).visibility).toBe('hidden')
    await expect([getComputedStyle(shade).opacity, getComputedStyle(shade).visibility, getComputedStyle(shade).transitionProperty]).toEqual(['0', 'hidden', 'none'])
  },
}

// --- W90a2 (WQ149): Book now. The Worker says which way it goes (the checkout quote's `bookNow`); the panel never
// decides. Here the login, the quote and the press are a story's own.

/** The signed-in customer's checkout quote for the panel's booking, saying which way Book now goes. */
const quoteSaying = (bookNow: 'direct' | 'checkout'): BagQuoteOutput => ({
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: { creditsUsed: { sessions: 1 }, subtotal: '0.00', postage: null, promoDiscount: '0.00', total: '0.00' },
  problems: [],
  checkout: checkoutAnswer({ cardNeeded: false, bookNow }),
})

/** Books the 08:00 session for one and presses Book now. */
const pressBookNow = async (context: Parameters<Play>[0]) => {
  bagStore.setState({ items: [], added: null })
  const { dialog, panel } = await opened(context)
  await bookForOne(rowsIn(dialog)[0]!)
  const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
  const now = within(summary).getByRole('button', { name: 'Book now' })
  await userEvent.click(now)
  return { summary, now }
}

/** Signed out: Book now adds the session (opening nothing) and goes to the checkout; nothing is asked of the Worker. */
export const BookNowSignedOut: Story = {
  args: { onAdded: fn(), onLeave: fn(), bookNow: { token: fn(async () => null), ask: fn(async () => null), place: fn(async () => ({ kind: 'refused' as const })) } },
  play: async ({ args, ...context }) => {
    await pressBookNow({ args, ...context })
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout'))
    await expect(bagStore.getState()).toMatchObject({ items: [{ kind: 'booking', session: EIGHT.id, people: 1 }], added: null })
    await expect([args.onAdded, args.bookNow?.ask, args.bookNow?.place].map((one) => (one as ReturnType<typeof fn>).mock.calls.length)).toEqual([0, 0, 0])
    bagStore.setState({ items: [], added: null })
  },
}

/** Signed in, and the Worker's quote says the checkout (something to pay, a first booking...): the checkout too, nothing placed. */
export const BookNowToCheckout: Story = {
  args: { onLeave: fn(), bookNow: { token: fn(async () => 'login'), ask: fn(async () => quoteSaying('checkout')), place: fn(async () => ({ kind: 'refused' as const })) } },
  play: async ({ args, ...context }) => {
    await pressBookNow({ args, ...context })
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout'))
    await expect(args.bookNow?.ask).toHaveBeenCalledWith({ mode: 'checkout', bookings: [{ lineId: 'book-now', session: EIGHT.id, people: 1, addOns: [] }] }, 'login')
    await expect(args.bookNow?.place).not.toHaveBeenCalled()
    await expect(bagStore.getState().items).toHaveLength(1)
    bagStore.setState({ items: [], added: null })
  },
}

/** Signed in, `direct`: placed at once with a press key, the bag untouched, and on to the order's confirmation page. */
export const BookNowDirect: Story = {
  args: { onLeave: fn(), bookNow: { token: fn(async () => 'login'), ask: fn(async () => quoteSaying('direct')), place: fn(async () => ({ kind: 'booked' as const, orderId: 'order-1' })) } },
  play: async ({ args, ...context }) => {
    await pressBookNow({ args, ...context })
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout/confirmation/order-1'))
    const [body, key, token] = (args.bookNow?.place as ReturnType<typeof fn>).mock.calls[0] as [Record<string, unknown>, string, string]
    await expect([body.bookNow, body.confirmed, token, key.length >= 16]).toEqual([true, { amountDue: '0.00', toPay: '0.00' }, 'login', true])
    await expect(bagStore.getState().items).toEqual([])
  },
}

/** `direct`, but the order refuses (it no longer qualifies, `checkout_needed`): the checkout, which shows why. */
export const BookNowRefused: Story = {
  args: { onLeave: fn(), bookNow: { token: fn(async () => 'login'), ask: fn(async () => quoteSaying('direct')), place: fn(async () => ({ kind: 'refused' as const })) } },
  play: async ({ args, ...context }) => {
    await pressBookNow({ args, ...context })
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout'))
    await expect(bagStore.getState().items).toMatchObject([{ kind: 'booking', session: EIGHT.id }])
    bagStore.setState({ items: [], added: null })
  },
}

/** How many times the no-answer story's press has been sent (Storybook clears a mock's queued answers before a play). */
let placePresses = 0

/**
 * No answer: the panel stays, says so under the buttons, and the next press sends the same press again under the same
 * key (so it can only ever be one order); its answer is then followed.
 */
export const BookNowNoAnswer: Story = {
  args: {
    onLeave: fn(),
    bookNow: {
      token: fn(async () => 'login'),
      ask: fn(async () => quoteSaying('direct')),
      // The first press gets no answer; the second, the same press sent again, its stored answer.
      place: fn<BookNowDeps['place']>(async () => (placePresses++ === 0 ? { kind: 'no_answer' } : { kind: 'booked', orderId: 'order-2' })),
    },
  },
  play: async ({ args, ...context }) => {
    placePresses = 0
    const { summary, now } = await pressBookNow({ args, ...context })
    const words = await waitFor(() => within(summary).getByRole('alert'))
    await expect(words).toHaveTextContent("We couldn't book this just now. Please try again.")
    await expect(args.onLeave).not.toHaveBeenCalled()
    await userEvent.click(now)
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout/confirmation/order-2'))
    const calls = (args.bookNow?.place as ReturnType<typeof fn>).mock.calls as Array<[unknown, string]>
    await expect([calls.length, calls[0]?.[1] === calls[1]?.[1], (args.bookNow?.ask as ReturnType<typeof fn>).mock.calls.length]).toEqual([2, true, 1])
  },
}

// --- W90d4 (WQ183): a session type's picture, kept with the line a booking adds to the bag. Figma draws a session's
// line with the plain box everywhere (BagItem 934:13374, SummaryItem 956:15637); with a picture in Sanity the box is
// filled as an event's and a product's are. The bag and the checkout's summary draw what the line keeps.

/** What the bag keeps of a picture: its address, its widths and its words. */
const KEPT_PICTURE = (() => {
  const { src, srcSet, alt } = SAMPLE_SESSION_PICTURES[SAMPLE_SERVICE_TYPE]!
  return { src, srcSet, alt }
})()

/** Add to bag: the line keeps its session type's picture, and its Sanity id with the session, so "Edit add-ons" finds it again. */
export const AddedToTheBagWithItsPicture: Story = {
  args: { onAdded: fn(), pictures: true },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [] })
    const { dialog, panel } = await opened({ args, ...context })
    await bookForOne(rowsIn(dialog)[0]!)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onAdded).toHaveBeenCalledTimes(1)
    const [line] = bagStore.getState().items
    await expect(line?.show.picture).toEqual(KEPT_PICTURE)
    await expect(line?.show.session?.session.sanityServiceTypeId).toBe(SAMPLE_SERVICE_TYPE)
    bagStore.setState({ items: [], added: null })
  },
}

/** A session type with no picture (the private sessions' here, which has no Sanity document): the line keeps none, as before. */
export const AddedToTheBagWithNoPicture: Story = {
  args: { onAdded: fn(), pictures: true },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [] })
    const { dialog, panel } = await opened({ args, ...context })
    await userEvent.click(panel.getByRole('radio', { name: 'Private' }))
    const row = await waitFor(() => {
      const first = rowsIn(dialog)[0]
      if (!first || !wordsOf(first).includes('Private - Off-Peak')) throw new Error('the private sessions are not in yet')
      return first
    })
    await bookForOne(row)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onAdded).toHaveBeenCalledTimes(1)
    const [line] = bagStore.getState().items
    await expect([line?.kind, line?.show.session?.view, line?.show.picture]).toEqual(['booking', 'private', null])
    bagStore.setState({ items: [], added: null })
  },
}

/** With no pictures given (the frame couldn't read them), a session's line keeps none. */
export const AddedToTheBagWhenPicturesWereNotRead: Story = {
  args: { onAdded: fn() },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [] })
    const { dialog, panel } = await opened({ args, ...context })
    await bookForOne(rowsIn(dialog)[0]!)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }))
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(bagStore.getState().items[0]?.show.picture).toBeNull()
    bagStore.setState({ items: [], added: null })
  },
}

/** The 08:00 session as a bag line holds it since W90d4: with its session type's Sanity id. */
const EDITING_WITH_ITS_TYPE: BookEdit = { ...EDITING, session: { ...EDITING.session, session: { ...EDITING.session.session, sanityServiceTypeId: SAMPLE_SERVICE_TYPE } } }

/** "Edit add-ons" saved back to its line: the line has its picture, whatever it held before. */
export const EditAddOnsKeepsThePicture: Story = {
  args: { editing: EDITING_WITH_ITS_TYPE, onSaved: fn(), pictures: true },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [{ lineId: 'line-session', kind: 'booking', ...EDITING.line, show: { name: 'Contrast Therapy', detail: null, picture: null, startsAt: EIGHT.startsAt, session: EDITING_WITH_ITS_TYPE.session } }] })
    const { panel } = await opened({ args, ...context }, 0)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }), { timeout: 3000 })
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onSaved).toHaveBeenCalledTimes(1)
    await expect(bagStore.getState().items[0]?.show.picture).toEqual(KEPT_PICTURE)
    bagStore.setState({ items: [] })
  },
}

/** A line the bag kept from before W90d4 holds no Sanity id for its session type: saved back, it still has no picture. */
export const EditAddOnsOnAnOlderLine: Story = {
  args: { editing: EDITING, onSaved: fn(), pictures: true },
  play: async ({ args, ...context }) => {
    bagStore.setState({ items: [{ lineId: 'line-session', kind: 'booking', ...EDITING.line, show: { name: 'Contrast Therapy', detail: null, picture: null, startsAt: EIGHT.startsAt, session: EDITING.session } }] })
    const { panel } = await opened({ args, ...context }, 0)
    const summary = await waitFor(() => panel.getByRole('region', { name: 'Your booking' }), { timeout: 3000 })
    await userEvent.click(within(summary).getByRole('button', { name: 'Add to bag' }))
    await expect(args.onSaved).toHaveBeenCalledTimes(1)
    await expect(bagStore.getState().items[0]?.show.picture).toBeNull()
    bagStore.setState({ items: [] })
  },
}

/** Book now on its way to the checkout (signed out): the session it puts in the bag has its picture too. */
export const BookNowToCheckoutKeepsThePicture: Story = {
  args: { onLeave: fn(), pictures: true, bookNow: { token: fn(async () => null), ask: fn(async () => null), place: fn(async () => ({ kind: 'refused' as const })) } },
  play: async ({ args, ...context }) => {
    await pressBookNow({ args, ...context })
    await waitFor(() => expect(args.onLeave).toHaveBeenCalledWith('/checkout'))
    await expect(bagStore.getState().items[0]?.show.picture).toEqual(KEPT_PICTURE)
    bagStore.setState({ items: [], added: null })
  },
}
