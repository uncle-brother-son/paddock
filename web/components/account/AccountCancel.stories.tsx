import { fontOf, heardNow, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerBookingDetail, CustomerEventBookingDetail } from '@/contracts/customer-account'
import type { CustomerBookingCancelOutput } from '@/contracts/customer-cancels'
import type { AccountAsks } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking, AccountEventBooking } from './AccountBookingDetail'
import { AccountShell } from './AccountShell'
import {
  AFTER_CUTOFF_EVENT,
  CHECKED_IN_BOOKING,
  INSIDE_24_HOURS_BOOKING,
  JUST_CANCELLED_BOOKING,
  JUST_CANCELLED_EVENT,
  SAMPLE_ACCOUNT_PICTURES,
  SAMPLE_INTROS,
  UPCOMING_BOOKING,
  UPCOMING_EVENT,
} from './sample-bookings'
import {
  BOOKING_CANCELLED,
  BOOKING_CHECKED_IN,
  BOOKING_FIGURES_CHANGED,
  BOOKING_FIGURES_CHANGED_BLOCKED,
  BOOKING_INSIDE_24_HOURS,
  BOOKING_PAYMENT_OPEN,
  BOOKING_QUOTE,
  BOOKING_QUOTE_CREDIT_LOST,
  CANCELS_OFF,
  EVENT_AFTER_CUTOFF,
  EVENT_CANCELLED,
  EVENT_FIGURES_CHANGED,
  EVENT_QUOTE,
  FIGURES_CHANGED_REFUSAL,
  NO_WRITES,
} from './sample-writes'

// W92f: cancelling online, from a booking's page and an event booking's (Figma 02 Designs - Stage 1: the Cancel booking
// popup 1135:10658, over its page 1135:10963, on a phone 1177:20436; its toast 1180:24472; the event's popup is not
// drawn, G9), inside the account's layout. The story's Worker answers at once, with the samples
// (components/account/sample-writes.ts, sample-bookings.ts): its reads give the booking as it is now, which a cancel that
// goes through, or a quote that finds it can't be cancelled any more, moves on, as the Worker's own would.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const INTRO = async (sanityEventId: string): Promise<{ intro: string | null }> => ({ intro: SAMPLE_INTROS[sanityEventId] ?? null })

const BOOKING_PAGE = '/account/bookings/booking-1'
const EVENT_PAGE = '/account/events/event-booking-1'

/** The story's Worker: the booking and the event booking as their reads answer now. */
const now: { booking: CustomerBookingDetail; event: CustomerEventBookingDetail } = { booking: UPCOMING_BOOKING, event: UPCOMING_EVENT }

const READ_BOOKING = fn<AccountAsks['booking']>()
const READ_EVENT = fn<AccountAsks['eventBooking']>()
const BOOKING_QUOTE_CALL = fn<AccountWrites['bookingCancelQuote']>()
const BOOKING_CANCEL_CALL = fn<AccountWrites['bookingCancel']>()
const EVENT_QUOTE_CALL = fn<AccountWrites['eventCancelQuote']>()
const EVENT_CANCEL_CALL = fn<AccountWrites['eventCancel']>()
const WRITES: AccountWrites = { ...NO_WRITES, bookingCancelQuote: BOOKING_QUOTE_CALL, bookingCancel: BOOKING_CANCEL_CALL, eventCancelQuote: EVENT_QUOTE_CALL, eventCancel: EVENT_CANCEL_CALL }

function done<Answer>(answer: Answer): AccountWrite<Answer> {
  return { kind: 'done', answer }
}

/** Before each story: the Worker as the samples have it, and its cancel's calls as the story says they answer. */
function freshWorker() {
  now.booking = UPCOMING_BOOKING
  now.event = UPCOMING_EVENT
  READ_BOOKING.mockReset()
  READ_BOOKING.mockImplementation(async () => ({ kind: 'answer', answer: now.booking }))
  READ_EVENT.mockReset()
  READ_EVENT.mockImplementation(async () => ({ kind: 'answer', answer: now.event }))
  BOOKING_QUOTE_CALL.mockReset()
  BOOKING_CANCEL_CALL.mockReset()
  EVENT_QUOTE_CALL.mockReset()
  EVENT_CANCEL_CALL.mockReset()
}

/** A booking's cancel that goes through: the Worker then reads the booking as cancelled. */
const bookingCancelGoesThrough = () => {
  BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
  BOOKING_CANCEL_CALL.mockImplementation(async () => {
    now.booking = JUST_CANCELLED_BOOKING
    return done(BOOKING_CANCELLED)
  })
}

/** A quote that says the booking can't be cancelled now: reading the booking again, the page offers Cancel no more. */
const bookingQuoteRefuses = (quote: typeof BOOKING_INSIDE_24_HOURS, readAfter: CustomerBookingDetail) => () => {
  freshWorker()
  BOOKING_QUOTE_CALL.mockImplementation(async () => {
    now.booking = readAfter
    return done(quote)
  })
}

/** A cancel the story answers when it is ready (to see the popup while the cancel is on its way). */
const held: { answer: () => void } = { answer: () => {} }

const meta = {
  title: 'Account/Cancel',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: BOOKING_PAGE } } },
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

const bookingPage = (device: 'desktop' | 'mobile' | 'w320' = 'desktop') =>
  shown(BOOKING_PAGE, <AccountBooking bookingId={UPCOMING_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={READ_BOOKING} writes={WRITES} />, device)

const eventPage = (device: 'desktop' | 'mobile' = 'desktop') =>
  shown(EVENT_PAGE, <AccountEventBooking eventBookingId={UPCOMING_EVENT.eventBookingId} askPictures={PICTURES} askIntro={INTRO} token={TOKEN} ask={READ_EVENT} writes={WRITES} />, device)

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}

const popupOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-cancel="popup"]') as HTMLElement
const modalOf = (popup: HTMLElement): HTMLElement => popup.querySelector('[data-cancel="modal"]') as HTMLElement
const stepOf = (popup: HTMLElement): string | null => modalOf(popup).getAttribute('data-step')
/** The popup's parts top to bottom (the notes for a screen reader take no room; nor, W92z2, does its status while it is empty). */
const partsOf = (popup: HTMLElement): HTMLElement[] =>
  [...modalOf(popup).children].filter(
    (part): part is HTMLElement => part instanceof HTMLElement && !part.hasAttribute('data-busy-note') && !(part.getAttribute('role') === 'status' && part.textContent === '')
  )
/** Each DetailRow's label and value. */
const rowsOf = (list: Element): (string | null)[][] => [...list.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((part) => part.textContent))
const buttonsOf = (popup: HTMLElement): (string | null)[] => [...(popup.querySelector('[data-cancel="buttons"]') as HTMLElement).children].map((button) => button.textContent)
const actionsOf = (canvasElement: HTMLElement): (string | null)[] => [...(canvasElement.querySelector('[data-detail-actions]') as HTMLElement).children].map((press) => press.textContent)

/** Presses the page's Cancel button once the booking is read, and gives the popup once its quote is in. */
async function opened(canvasElement: HTMLElement, button: string): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name: button })
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await waitFor(() => expect(stepOf(popup)).not.toBe('asking'))
  return popup
}

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, top: number | 'middle') =>
  waitFor(
    () => {
      const at = top === 'middle' ? (window.innerHeight - box(popup).height) / 2 : top
      expect(Math.abs(box(popup).top - at)).toBeLessThan(1)
    },
    { timeout: 3000 }
  )

const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)

const BOOKING_QUESTION = 'Cancel Contrast Therapy at 08:00 on Thursday 12 November for 2 people?'
const EVENT_QUESTION = 'Cancel Aufguss Session with Henry at 16:00 on Sunday 27 December for 2 people?'
const BOOKING_NOTE = 'Store credit never expires and can be used on anything at checkout. We’ll let Jim know the booking is cancelled.'
/** W92fg2 (WQ218): the card's note once only the cut-off stops Cancel. */
const BOOKING_CLOSED_NOTE = 'It’s less than 24 hours until your session, so it can no longer be cancelled online. Please contact us if you need help.'
const EVENT_CLOSED_NOTE = 'The cut-off for cancelling has passed, so this booking can no longer be cancelled online. Please contact us if you need help.'

/** W92fg2 (WQ219): a cancelled booking's places, each its name and price, nothing of waivers. */
const placesOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-detail-section="people"]') as HTMLElement

// ---------------------------------------------------------------------------------------------------------------------
// The booking's popup

/**
 * Cancel Booking pressed (1135:10963): the popup rises over its shade, the page behind inert, with what the cancel would
 * give now (the Worker's quote, asked with the login for this booking): Figma's words and figures, "£18" as WQ123
 * writes money. Dark, 462 wide in the middle of the window (the mock-up puts it 300 from the page's top: W92f report),
 * 16 inside, 32 between its parts; the summary on Surface/Card, 16 inside, its rows 4 apart; the buttons the popup's
 * width less 32, 8 apart (ButtonGroup 1179:47371). Focus on Close. Left open, for the a11y check.
 */
export const BookingPopup: Story = {
  name: 'Booking, Cancel booking popup',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    bookingCancelGoesThrough()
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('quote')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Cancel booking' })).toBe(popup)
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
    await expect(BOOKING_QUOTE_CALL.mock.calls).toEqual([['story-login', 'booking-1']])
    await expect(BOOKING_CANCEL_CALL).not.toHaveBeenCalled()

    const [header, question, summary, note, buttons] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(within(header).getByRole('heading', { level: 2 })).toHaveTextContent('Cancel booking')
    await expect(question).toHaveTextContent(BOOKING_QUESTION)
    await expect(rowsOf(summary)).toEqual([
      ['Added to your store credit', '£18'],
      ['Session credit', 'Returned'],
    ])
    await expect(note).toHaveTextContent(BOOKING_NOTE)
    await expect(buttonsOf(popup)).toEqual(['Cancel booking', 'Keep booking'])
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).not.toBeNull()

    await fontIn(question)
    await risen(popup, 'middle')
    const modal = modalOf(popup)
    await expect([Math.round(box(modal).left), Math.round(box(modal).width)]).toEqual([(1440 - 462) / 2, 462])
    await expect(Math.round(box(header).top - box(modal).top)).toBe(16)
    await expect(Math.round(box(header).height)).toBe(12)
    await expect([gap(header, question), gap(question, summary), gap(summary, note), gap(note, buttons)]).toEqual([32, 32, 32, 32])
    await expect(Math.round(box(modal).bottom - box(buttons).bottom)).toBe(16)
    const [first, second] = [...summary.children] as [HTMLElement, HTMLElement]
    await expect([Math.round(box(first).top - box(summary).top), gap(first, second), Math.round(box(summary).bottom - box(second).bottom)]).toEqual([16, 4, 16])
    const [confirm, keep] = [...buttons.children] as [HTMLElement, HTMLElement]
    await expect([Math.round(box(confirm).width), Math.round(box(keep).width), gap(confirm, keep)]).toEqual([430, 430, 8])
    // Figma's colours: the dark popup on Surface/Primary, the summary on Surface/Card, the note in Text/Muted Primary.
    await expect(modal).toHaveAttribute('data-theme', 'dark')
    await expect(getComputedStyle(note).color).not.toBe(getComputedStyle(question).color)
  },
}

/** On a phone (1177:20436): 16 in from each side and 80 down (Figma 96: W92f report), its buttons 326 wide. Left open. */
export const BookingPopupMobile: Story = {
  name: 'Booking, Cancel booking popup, on a phone',
  ...bookingPage('mobile'),
  beforeEach: () => {
    freshWorker()
    bookingCancelGoesThrough()
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await risen(popup, 80)
    const modal = modalOf(popup)
    await expect([Math.round(box(modal).left), Math.round(box(modal).width)]).toEqual([16, 358])
    const buttons = popup.querySelector('[data-cancel="buttons"]') as HTMLElement
    for (const button of buttons.children) await expect(Math.round(box(button).width)).toBe(326)
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)).toEqual([
      ['Added to your store credit', '£18'],
      ['Session credit', 'Returned'],
    ])
    await noSideways()
  },
}

/** Not drawn: on the narrowest phone the site works on (320): nothing wider than the window. Left open. */
export const BookingPopupNarrow: Story = {
  name: 'Booking, Cancel booking popup, on a narrow phone',
  ...bookingPage('w320'),
  beforeEach: () => {
    freshWorker()
    bookingCancelGoesThrough()
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await risen(popup, 80)
    await expect(Math.round(box(modalOf(popup)).width)).toBe(320 - 32)
    await noSideways()
    for (const part of partsOf(popup)) await expect(part.scrollWidth).toBe(part.clientWidth)
  },
}

/**
 * Closing without cancelling: Esc, Keep booking, Close and the shade each close it and give the focus back to Cancel
 * Booking; nothing is cancelled. Opened again, it asks the Worker again (the figures can change).
 */
export const BookingKeep: Story = {
  name: 'Booking, kept',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    bookingCancelGoesThrough()
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    const press = await page.findByRole('button', { name: 'Cancel Booking' })
    const closes: ((popup: HTMLElement) => Promise<void>)[] = [
      async () => {
        await userEvent.keyboard('{Escape}')
      },
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Keep booking' })),
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Close' })),
      // The shade: a press on the layer round the popup.
      async (popup) => userEvent.click(popup.parentElement as HTMLElement),
    ]
    for (const [index, close] of closes.entries()) {
      const popup = await opened(canvasElement, 'Cancel Booking')
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
      await expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(index + 1)
    }
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).toBeNull()
    await expect(BOOKING_CANCEL_CALL).not.toHaveBeenCalled()
  },
}

/** Not drawn: the month Bob's session credit came from has ended: "Not returned", and why, in the note. Left open. */
export const BookingCreditNotReturned: Story = {
  name: 'Booking, session credit not returned (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE_CREDIT_LOST))
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)).toEqual([
      ['Added to your store credit', '£18'],
      ['Session credit', 'Not returned'],
    ])
    await expect(popup.querySelector('[data-cancel="note"]')).toHaveTextContent(
      'Store credit never expires and can be used on anything at checkout. The month your session credit came from has ended, so it can’t be used again. We’ll let Jim know the booking is cancelled.'
    )
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Cancelled

/**
 * Cancel booking pressed: the cancel goes with its press key and the store credit shown (Q18). While it is on its way
 * the button shows its ring and keeps the focus, Keep booking and Close can't be pressed and Esc does nothing (its
 * answer must be seen). Gone through: the popup slides away, the toast (1180:24472) says what came back, in from the
 * window's top right (WQ210), and the page, read again, shows the booking Cancelled (not drawn) with what came back last
 * under Payment, no Cancel and no note; the card's heading has the focus.
 */
export const BookingCancelled: Story = {
  name: 'Booking, cancelled',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockImplementation(
      () =>
        new Promise<AccountWrite<CustomerBookingCancelOutput>>((resolve) => {
          held.answer = () => {
            now.booking = JUST_CANCELLED_BOOKING
            resolve(done(BOOKING_CANCELLED))
          }
        })
    )
  },
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel booking' })
    await userEvent.click(confirm)
    await waitFor(() => expect(BOOKING_CANCEL_CALL).toHaveBeenCalledTimes(1))
    const [login, key, bookingId, storeCredit] = BOOKING_CANCEL_CALL.mock.calls[0] as [string, string, string, number]
    await expect([login, bookingId, storeCredit]).toEqual(['story-login', 'booking-1', 18])
    await expect(key.length).toBeGreaterThanOrEqual(16)

    await expect(confirm).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(confirm)
    await expect(inside.getByRole('button', { name: 'Keep booking' })).toBeDisabled()
    await expect(inside.getByRole('button', { name: 'Close' })).toHaveAttribute('aria-disabled', 'true')
    await expect([...popup.querySelectorAll('[data-busy-note]')].map((busy) => busy.textContent)).toEqual(['', 'Cancelling your booking'])
    await userEvent.keyboard('{Escape}')
    await userEvent.click(popup.parentElement as HTMLElement)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(stepOf(popup)).toBe('quote')

    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking cancelled. £18 added to your store credit')
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([1440 - 12 - 405, 405, 12]), { timeout: 3000 })

    const heading = canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await waitFor(() => expect(canvas.getByText('Cancelled')).toBeVisible())
    await expect(READ_BOOKING).toHaveBeenCalledTimes(2)
    const payment = canvasElement.querySelector('[data-detail-section="payment"]') as HTMLElement
    await expect(rowsOf(payment).slice(-2)).toEqual([
      ['Added to your store credit', '£18'],
      ['Session credit', 'Returned'],
    ])
    await expect(actionsOf(canvasElement)).toEqual(['View Order'])
    await expect(canvasElement.querySelector('[data-detail-note]')).toBeNull()
    // W92fg2 (WQ219): Jim was "Waiting on waiver"; cancelled, each place says who and what it cost alone.
    await expect(rowsOf(placesOf(canvasElement))).toEqual([
      ['Your place', '1 session credit'],
      ['Jim Test', '£15'],
    ])
    await expect(within(placesOf(canvasElement)).queryByText(/waiver|sign/i)).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Back to Bookings' })).toHaveAttribute('href', '/account/bookings?tab=past')
    await expect(document.activeElement).toBe(heading)
    await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone: the toast 12 in from the top and each side (WQ210); the page Cancelled. */
export const BookingCancelledMobile: Story = {
  name: 'Booking, cancelled, on a phone',
  ...bookingPage('mobile'),
  beforeEach: () => {
    freshWorker()
    bookingCancelGoesThrough()
  },
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel booking' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking cancelled. £18 added to your store credit')
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([12, 390 - 24, 12]), { timeout: 3000 })
    await waitFor(() => expect(canvas.getByText('Cancelled')).toBeVisible())
    await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
    await noSideways()
  },
}

/**
 * W92z2 (M-a11y 2): the page is given back before the toast speaks. The toast's words arrive in the page behind the
 * popup, which the open popup holds inert, and a screen reader doesn't read what arrives in an inert part. The popup
 * used to give the page back a moment after the words (in its effect's clean-up, 7-12 ms later). Asked at the very
 * moment the words arrive: the element they are put into is heard.
 */
export const BookingCancelledToastHeard: Story = {
  name: 'Booking, cancelled: the page is given back before the toast speaks',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockImplementation(
      () =>
        new Promise<AccountWrite<CustomerBookingCancelOutput>>((resolve) => {
          held.answer = () => {
            now.booking = JUST_CANCELLED_BOOKING
            resolve(done(BOOKING_CANCELLED))
          }
        })
    )
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel booking' }))
    await waitFor(() => expect(BOOKING_CANCEL_CALL).toHaveBeenCalledTimes(1))
    const said = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    // While the popup is open the page behind it, where the toast speaks, is inert.
    await expect([said.textContent, heardNow(said)]).toEqual(['', false])
    const arrives = whenWordsArrive(said)
    held.answer()
    await expect(await arrives).toEqual({ words: 'Booking cancelled. £18 added to your store credit', heard: true })
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Refusals (not drawn): the Worker's words in the question's place, Keep booking alone; the page reads the booking again

/**
 * Inside 24 hours by the time it was pressed: the quote's refusal, in the Worker's words, with Keep booking alone. The
 * page, read again, offers Cancel no more; its note (W92fg2, WQ218) now says it can no longer be cancelled online, with
 * "contact us" to the Contact page. Keep booking closes the popup and, the button that opened it gone, the card's
 * heading takes the focus.
 */
export const BookingInside24Hours: Story = {
  name: 'Booking, refused: inside 24 hours',
  ...bookingPage(),
  beforeEach: bookingQuoteRefuses(BOOKING_INSIDE_24_HOURS, INSIDE_24_HOURS_BOOKING),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('refused')
    await expect(inside.getByRole('status')).toHaveTextContent(BOOKING_INSIDE_24_HOURS.blocked?.message ?? '')
    await expect(inside.queryByText(BOOKING_QUESTION)).toBeNull()
    await expect(popup.querySelector('[data-cancel="summary"]')).toBeNull()
    await expect(popup.querySelector('[data-cancel="note"]')).toBeNull()
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
    // Read again behind the popup.
    await waitFor(() => expect(actionsOf(canvasElement)).toEqual(['Add to calendar', 'View Order']))
    const note = canvasElement.querySelector('[data-detail-note]') as HTMLElement
    await expect(note).toHaveTextContent(BOOKING_CLOSED_NOTE)
    await expect(within(note).getByRole('link', { name: 'contact us' })).toHaveAttribute('href', '/contact')
    await userEvent.click(inside.getByRole('button', { name: 'Keep booking' }))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })))
    await expect(BOOKING_CANCEL_CALL).not.toHaveBeenCalled()
  },
}

/** The same on a phone, left open (the refusal's picture). */
export const BookingInside24HoursMobile: Story = {
  name: 'Booking, refused: inside 24 hours, on a phone',
  ...bookingPage('mobile'),
  beforeEach: bookingQuoteRefuses(BOOKING_INSIDE_24_HOURS, INSIDE_24_HOURS_BOOKING),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(BOOKING_INSIDE_24_HOURS.blocked?.message ?? '')
    await risen(popup, 80)
    await noSideways()
  },
}

/** A card payment for the booking still going through: the Worker's words. The page still offers Cancel (and Move). Left open. */
export const BookingPaymentOpen: Story = {
  name: 'Booking, refused: a payment going through',
  ...bookingPage(),
  beforeEach: bookingQuoteRefuses(BOOKING_PAYMENT_OPEN, UPCOMING_BOOKING),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(BOOKING_PAYMENT_OPEN.blocked?.message ?? '')
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await waitFor(() => expect(READ_BOOKING).toHaveBeenCalledTimes(2))
    await expect(actionsOf(canvasElement)).toEqual(['Add to calendar', 'Move Booking', 'Cancel Booking', 'View Order'])
  },
}

/**
 * Checked in already (the W92f guard): the Worker's words; read again, the page offers Cancel no more. W92fg2: and says
 * nothing under its buttons (WQ218's note is for the cut-off alone; the Worker gives no reason here). Left open.
 */
export const BookingCheckedIn: Story = {
  name: 'Booking, refused: checked in',
  ...bookingPage(),
  beforeEach: bookingQuoteRefuses(BOOKING_CHECKED_IN, CHECKED_IN_BOOKING),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(BOOKING_CHECKED_IN.blocked?.message ?? '')
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await waitFor(() => expect(actionsOf(canvasElement)).toEqual(['Add to calendar', 'View Order']))
    await expect(canvasElement.querySelector('[data-detail-note]')).toBeNull()
  },
}

/**
 * Switched off (`customer_cancels`, until the lead turns it on): the quote's route refuses as the cancel's does, in the
 * Worker's words. Nothing about the booking changed: the page still offers Cancel, and Keep booking gives it the focus.
 */
export const BookingSwitchedOff: Story = {
  name: 'Booking, refused: cancelling online switched off',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(CANCELS_OFF)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(CANCELS_OFF.message)
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await userEvent.click(within(popup).getByRole('button', { name: 'Keep booking' }))
    await waitFor(() => expect(document.activeElement).toBe(within(canvasElement).getByRole('button', { name: 'Cancel Booking' })))
  },
}

/** The same, left open: what a customer sees from the push until `customer_cancels` is on (the picture). */
export const BookingSwitchedOffShown: Story = {
  name: 'Booking, refused: cancelling online switched off, shown',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(CANCELS_OFF)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(CANCELS_OFF.message)
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
  },
}

/**
 * The figures changed since they were shown (Q18: staff took the towel off meanwhile): the Worker refuses the cancel and
 * its words say so, over the new figures. W92fg2 (the W92fg report's noticed 10): the figures its refusal gives, at once
 * (not asked again). Pressed again, the cancel goes with the new figure and a key of its own (the refused press's was
 * let go), and goes through.
 */
export const BookingFiguresChanged: Story = {
  name: 'Booking, the figures changed',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockResolvedValueOnce(BOOKING_FIGURES_CHANGED).mockImplementation(async () => {
      // Read again as the Worker would: the towel staff took off before the cancel isn't listed (only lines the cancel took).
      now.booking = { ...JUST_CANCELLED_BOOKING, addons: [], cameBack: { storeCredit: '15.00', credit: 'membership_credit', addOnCredits: 0 } }
      return done({ ...BOOKING_CANCELLED, storeCreditRefunded: 15, storeCreditBalance: 40 })
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel booking' })
    await userEvent.click(confirm)
    await expect(await inside.findByRole('alert')).toHaveTextContent(BOOKING_FIGURES_CHANGED.message)
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)).toEqual([
      ['Added to your store credit', '£15'],
      ['Session credit', 'Returned'],
    ])
    await expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(1)
    await expect(stepOf(popup)).toBe('quote')
    await expect(document.activeElement).toBe(confirm)

    await userEvent.click(confirm)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking cancelled. £15 added to your store credit')
    const [first, second] = BOOKING_CANCEL_CALL.mock.calls as [[string, string, string, number], [string, string, string, number]]
    await expect([first[3], second[3]]).toEqual([18, 15])
    await expect(second[1]).not.toBe(first[1])
  },
}

/** Not drawn: the figures changed, left with the words over the new figures (the a11y check and the picture). */
export const BookingFiguresChangedShown: Story = {
  name: 'Booking, the figures changed, shown (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockResolvedValue(BOOKING_FIGURES_CHANGED)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Cancel booking' }))
    await expect(await inside.findByRole('alert')).toHaveTextContent(BOOKING_FIGURES_CHANGED.message)
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)[0]).toEqual(['Added to your store credit', '£15'])
    await expect(stepOf(popup)).toBe('quote')
    await expect(buttonsOf(popup)).toEqual(['Cancel booking', 'Keep booking'])
  },
}

/**
 * W92fg2: the figures changed and the refusal gives none (the Worker's read again failed): its words, over the figures
 * asked again, as before noticed 10.
 */
export const BookingFiguresChangedAskedAgain: Story = {
  name: 'Booking, the figures changed, asked again (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValueOnce(done(BOOKING_QUOTE)).mockResolvedValue(done({ ...BOOKING_QUOTE, storeCredit: 15 }))
    BOOKING_CANCEL_CALL.mockResolvedValue(FIGURES_CHANGED_REFUSAL)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Cancel booking' }))
    await expect(await inside.findByRole('alert')).toHaveTextContent(FIGURES_CHANGED_REFUSAL.message)
    await waitFor(() => expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)[0]).toEqual(['Added to your store credit', '£15']))
    await expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect(stepOf(popup)).toBe('quote')
  },
}

/**
 * W92fg2: the figures changed because the booking can no longer be cancelled (its quote, as the refusal gives it, now
 * blocked: less than 24 hours by then). Its words in the question's place, with Keep booking alone, as a quote's
 * refusal; the page, read again, says it can no longer be cancelled online (WQ218). Left open.
 */
export const BookingFiguresChangedBlocked: Story = {
  name: 'Booking, the figures changed: can no longer be cancelled (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockImplementation(async () => {
      now.booking = INSIDE_24_HOURS_BOOKING
      return BOOKING_FIGURES_CHANGED_BLOCKED
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Cancel booking' }))
    await waitFor(() => expect(stepOf(popup)).toBe('refused'))
    await expect(inside.getByRole('status')).toHaveTextContent(BOOKING_INSIDE_24_HOURS.blocked?.message ?? '')
    await expect(popup.querySelector('[data-cancel="summary"]')).toBeNull()
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(canvasElement.querySelector('[data-detail-note]')).toHaveTextContent(BOOKING_CLOSED_NOTE))
  },
}

/**
 * Not drawn: the cancel got no answer. The words say so; pressed again, it goes with the same key, so the Worker answers
 * what it did with the first (never a second cancel). Left showing the words (the a11y check), then pressed again.
 */
export const BookingNoAnswer: Story = {
  name: 'Booking, the cancel got no answer (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockImplementation(async () => {
      now.booking = JUST_CANCELLED_BOOKING
      return done(BOOKING_CANCELLED)
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel booking' })
    await userEvent.click(confirm)
    await expect(await inside.findByRole('alert')).toHaveTextContent('We couldn’t confirm the cancel just now. Please try again.')
    await expect(stepOf(popup)).toBe('quote')
    await expect(document.activeElement).toBe(confirm)
    await userEvent.click(confirm)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking cancelled. £18 added to your store credit')
    const [first, second] = BOOKING_CANCEL_CALL.mock.calls as [[string, string, string, number], [string, string, string, number]]
    await expect(second[1]).toBe(first[1])
  },
}

/** Not drawn: the cancel got no answer, left with its words up (the a11y check and the picture). */
export const BookingNoAnswerShown: Story = {
  name: 'Booking, the cancel got no answer, shown (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue(done(BOOKING_QUOTE))
    BOOKING_CANCEL_CALL.mockResolvedValue({ kind: 'no_answer' })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel booking' }))
    await expect(await within(popup).findByRole('alert')).toHaveTextContent('We couldn’t confirm the cancel just now. Please try again.')
    await expect(partsOf(popup).map((part) => part.getAttribute('data-cancel'))).toEqual([null, null, 'summary', 'note', 'no-answer', 'buttons'])
  },
}

/**
 * Not drawn: the quote couldn't be read. The words say so, with Try again (in Cancel booking's place); the focus stays
 * in the popup. Try again asks again, and the figures come.
 */
export const BookingQuoteFault: Story = {
  name: 'Booking, the quote got no answer (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockResolvedValue(done(BOOKING_QUOTE))
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('fault')
    await expect(inside.getByRole('status')).toHaveTextContent('We couldn’t check this booking just now. Please try again.')
    await expect(buttonsOf(popup)).toEqual(['Try again', 'Keep booking'])
    await userEvent.click(inside.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(stepOf(popup)).toBe('quote'))
    await expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect(buttonsOf(popup)).toEqual(['Cancel booking', 'Keep booking'])
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
  },
}

/** Not drawn: the quote couldn't be read, left with its words up (the a11y check and the picture). */
export const BookingQuoteFaultShown: Story = {
  name: 'Booking, the quote got no answer, shown (not drawn)',
  ...bookingPage(),
  beforeEach: () => {
    freshWorker()
    BOOKING_QUOTE_CALL.mockResolvedValue({ kind: 'no_answer' })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel Booking')
    await expect(stepOf(popup)).toBe('fault')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (M-a11y 1): a refusal, or a quote that couldn't be read, is read out by a screen reader

/** A quote the story answers when it is ready (to see the popup while its quote is being read). */
const quoteHeld = (answer: () => Awaited<ReturnType<AccountWrites['bookingCancelQuote']>>) => () => {
  freshWorker()
  BOOKING_QUOTE_CALL.mockImplementation(
    () =>
      new Promise((resolve) => {
        held.answer = () => resolve(answer())
      })
  )
}

/** Presses the page's Cancel button and gives the popup while its quote is still being read (the story holds it). */
async function openedAsking(canvasElement: HTMLElement, button: string): Promise<HTMLElement> {
  await userEvent.click(await within(canvasElement).findByRole('button', { name: button }))
  const popup = popupOf(canvasElement)
  await waitFor(() => expect(BOOKING_QUOTE_CALL).toHaveBeenCalledTimes(1))
  await expect(stepOf(popup)).toBe('asking')
  return popup
}

/**
 * W92z2 (M-a11y 1): a refusal is read out. The popup's status element is there from its opening, drawn and empty while
 * the quote is read, so a screen reader already knows it when the Worker's words are put into it (made together with
 * its words, as it was, it was often skipped: "Cancel booking, dialog, Close" and no reason). Empty, it takes no room.
 */
export const BookingRefusedReadOut: Story = {
  name: 'Booking, refused: read out (its status is there before its words)',
  ...bookingPage(),
  beforeEach: quoteHeld(() => {
    now.booking = INSIDE_24_HOURS_BOOKING
    return done(BOOKING_INSIDE_24_HOURS)
  }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement, 'Cancel Booking')
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    held.answer()
    await waitFor(() => expect(status).toHaveTextContent(BOOKING_INSIDE_24_HOURS.blocked?.message ?? ''))
    // The element that was there, and the popup's only one: the words were put into it.
    await expect([stepOf(popup), status.getAttribute('data-cancel'), within(popup).getAllByRole('status')]).toEqual(['refused', 'refused', [status]])
    await expect(within(popup).getByRole('status')).toBe(status)
  },
}

/** W92z2 (M-a11y 1): the same for a quote that couldn't be read: its words arrive in the status that was there. */
export const BookingQuoteFaultReadOut: Story = {
  name: 'Booking, the quote got no answer: read out (not drawn)',
  ...bookingPage(),
  beforeEach: quoteHeld(() => ({ kind: 'no_answer' })),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement, 'Cancel Booking')
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    held.answer()
    await waitFor(() => expect(status).toHaveTextContent('We couldn’t check this booking just now. Please try again.'))
    await expect([stepOf(popup), status.getAttribute('data-cancel')]).toEqual(['fault', 'fault'])
    await expect(within(popup).getByRole('status')).toBe(status)
    // Try again asks again: the status empties (still there), and the figures come.
    await userEvent.click(within(popup).getByRole('button', { name: 'Try again' }))
    await expect([status.textContent, heardNow(status)]).toEqual(['', true])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The event booking's popup (not drawn, G9: the booking's, with the event's words; WQ196, the whole booking)

/**
 * Cancel event booking pressed: the popup in the booking's layout, with the event's title, question and button, and
 * what comes back (its £45 as store credit; no session credit on an event). Left open.
 */
export const EventPopup: Story = {
  name: 'Event booking, Cancel event booking popup (not drawn)',
  ...eventPage(),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockResolvedValue(done(EVENT_QUOTE))
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Cancel event booking' })).toBe(popup)
    await expect(EVENT_QUOTE_CALL.mock.calls).toEqual([['story-login', 'event-booking-1']])
    const [, question, summary, note] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(question).toHaveTextContent(EVENT_QUESTION)
    await expect(rowsOf(summary)).toEqual([['Added to your store credit', '£45']])
    await expect(note).toHaveTextContent(BOOKING_NOTE)
    await expect(buttonsOf(popup)).toEqual(['Cancel event booking', 'Keep booking'])
    await risen(popup, 'middle')
    await expect(Math.round(box(modalOf(popup)).width)).toBe(462)
  },
}

export const EventPopupMobile: Story = {
  name: 'Event booking, Cancel event booking popup, on a phone (not drawn)',
  ...eventPage('mobile'),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockResolvedValue(done(EVENT_QUOTE))
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    await risen(popup, 80)
    await expect([Math.round(box(modalOf(popup)).left), Math.round(box(modalOf(popup)).width)]).toEqual([16, 358])
    await noSideways()
  },
}

/**
 * Gone through: every place, its £45 as store credit; the toast (not drawn: the booking's, with the event's words); the
 * page Cancelled, with what came back under Payment; the heading has the focus.
 */
export const EventCancelled: Story = {
  name: 'Event booking, cancelled',
  ...eventPage(),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockResolvedValue(done(EVENT_QUOTE))
    EVENT_CANCEL_CALL.mockImplementation(async () => {
      now.event = JUST_CANCELLED_EVENT
      return done(EVENT_CANCELLED)
    })
  },
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel event booking' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Event booking cancelled. £45 added to your store credit')
    const [login, key, eventBookingId, storeCredit] = EVENT_CANCEL_CALL.mock.calls[0] as [string, string, string, number]
    await expect([login, eventBookingId, storeCredit]).toEqual(['story-login', 'event-booking-1', 45])
    await expect(key.length).toBeGreaterThanOrEqual(16)
    await waitFor(() => expect(canvas.getByText('Cancelled')).toBeVisible())
    const payment = canvasElement.querySelector('[data-detail-section="payment"]') as HTMLElement
    await expect(rowsOf(payment).at(-1)).toEqual(['Added to your store credit', '£45'])
    await expect(actionsOf(canvasElement)).toEqual(['View Order'])
    await expect(canvasElement.querySelector('[data-detail-note]')).toBeNull()
    // W92fg2 (WQ219): the places once cancelled, without their waivers ("Both waivers accepted", "Waiting on waiver").
    await expect(rowsOf(placesOf(canvasElement))).toEqual([
      ['Your place - Member price', '£20'],
      ['Jim Test', '£25'],
    ])
    await expect(within(placesOf(canvasElement)).queryByText(/waiver|sign/i)).toBeNull()
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Aufguss Session with Henry' }))
  },
}

/**
 * The event's cut-off passed by the time it was pressed: the Worker's words; read again, Cancel is gone, and its note
 * (W92fg2, WQ218) says the booking can no longer be cancelled online, "contact us" to the Contact page. Left open.
 */
export const EventAfterCutoff: Story = {
  name: 'Event booking, refused: the cut-off passed',
  ...eventPage(),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockImplementation(async () => {
      now.event = AFTER_CUTOFF_EVENT
      return done(EVENT_AFTER_CUTOFF)
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    await expect(within(popup).getByRole('status')).toHaveTextContent(EVENT_AFTER_CUTOFF.blocked?.message ?? '')
    await expect(buttonsOf(popup)).toEqual(['Keep booking'])
    await waitFor(() => expect(actionsOf(canvasElement)).toEqual(['Add to calendar', 'View Order']))
    const note = canvasElement.querySelector('[data-detail-note]') as HTMLElement
    await expect(note).toHaveTextContent(EVENT_CLOSED_NOTE)
    await expect(within(note).getByRole('link', { name: 'contact us' })).toHaveAttribute('href', '/contact')
  },
}

/**
 * W92fg2 (the W92fg report's noticed 10, not drawn): an event booking's figures changed since they were shown (Jim's
 * place now worth £20): the Worker's words over the figures its refusal gives (£40), at once. Pressed again, the cancel
 * goes with £40 and a key of its own, and goes through.
 */
export const EventFiguresChanged: Story = {
  name: 'Event booking, the figures changed (not drawn)',
  ...eventPage(),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockResolvedValue(done(EVENT_QUOTE))
    EVENT_CANCEL_CALL.mockResolvedValueOnce(EVENT_FIGURES_CHANGED).mockImplementation(async () => {
      now.event = { ...JUST_CANCELLED_EVENT, cameBack: { storeCredit: '40.00' } }
      return done({ ...EVENT_CANCELLED, storeCreditRefunded: 40, storeCreditBalance: 65 })
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel event booking' })
    await userEvent.click(confirm)
    await expect(await inside.findByRole('alert')).toHaveTextContent(EVENT_FIGURES_CHANGED.message)
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)).toEqual([['Added to your store credit', '£40']])
    await expect(EVENT_QUOTE_CALL).toHaveBeenCalledTimes(1)
    await expect(stepOf(popup)).toBe('quote')

    await userEvent.click(confirm)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Event booking cancelled. £40 added to your store credit')
    const [first, second] = EVENT_CANCEL_CALL.mock.calls as [[string, string, string, number], [string, string, string, number]]
    await expect([first[3], second[3]]).toEqual([45, 40])
    await expect(second[1]).not.toBe(first[1])
  },
}

/** Not drawn: the event's figures changed, left with the words over the new figures (the a11y check and the picture). */
export const EventFiguresChangedShown: Story = {
  name: 'Event booking, the figures changed, shown (not drawn)',
  ...eventPage(),
  beforeEach: () => {
    freshWorker()
    EVENT_QUOTE_CALL.mockResolvedValue(done(EVENT_QUOTE))
    EVENT_CANCEL_CALL.mockResolvedValue(EVENT_FIGURES_CHANGED)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Cancel event booking')
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Cancel event booking' }))
    await expect(await inside.findByRole('alert')).toHaveTextContent(EVENT_FIGURES_CHANGED.message)
    await expect(rowsOf(popup.querySelector('[data-cancel="summary"]') as HTMLElement)).toEqual([['Added to your store credit', '£40']])
    await expect(buttonsOf(popup)).toEqual(['Cancel event booking', 'Keep booking'])
  },
}
