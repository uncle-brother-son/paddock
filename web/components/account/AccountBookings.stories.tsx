import { fontOf, roomBesideLink, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { SAMPLE_ADD_ONS } from '@/components/modules/booking/sample-book'
import type { CustomerBookingDetail, CustomerBookingsOutput, CustomerResendOutput } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking } from './AccountBookingDetail'
import { AccountBookings } from './AccountLists'
import { AccountShell } from './AccountShell'
import { PAYMENT_OPEN_BOOKING } from './sample-booking-changes'
import {
  answered,
  CANCELLED_BOOKING,
  CREDIT_ONLY_BOOKING,
  INSIDE_24_HOURS_BOOKING,
  NO_UPCOMING_BOOKINGS,
  PAST_BOOKING,
  PAYMENT_NEEDED_BOOKING,
  SAMPLE_ACCOUNT_PICTURES,
  SAMPLE_BOOKINGS,
  UPCOMING_BOOKING,
  WITH_PAYMENT_NEEDED,
} from './sample-bookings'
import { NO_WRITES, refused, SENT } from './sample-writes'

// W92a: the account's Bookings (Figma 02 Designs - Stage 1, Light: Upcoming 1060:7319, Past 1122:14933, No upcoming
// 1180:22205; on a phone 1176:15461, 1176:15601, 1180:22281) and a booking's own page (Booking detail, Upcoming
// 1060:7473, Past 1122:14962; on a phone 1176:15739, 1176:15873), inside the account's layout, with Figma's samples
// (components/account/sample-bookings.ts). The Worker's answers are given at once; the login is a story's own.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES

/** W92e: Resend waiver email's press (each story that presses it says how it answers). */
const GUEST_WAIVER = fn<AccountWrites['guestWaiver']>(async () => SENT)

const meta = {
  title: 'Account/Bookings',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/bookings' } } },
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

const list = (answer: CustomerBookingsOutput, initialTab: 'upcoming' | 'past' = 'upcoming') => <AccountBookings initialTab={initialTab} askPictures={PICTURES} token={TOKEN} ask={answered(answer)} />

/** A booking's page, with the add-ons on sale as its address reads them (none: the website sells none just now, or can't say). */
const detail = (booking: CustomerBookingDetail, addOns = SAMPLE_ADD_ONS) => (
  <AccountBooking
    bookingId={booking.bookingId}
    askPictures={PICTURES}
    token={TOKEN}
    ask={async (): Promise<AccountRead<CustomerBookingDetail>> => ({ kind: 'answer', answer: booking })}
    addOns={addOns}
  />
)

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const cards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-purchase-card]')]
const rowOf = (card: HTMLElement, key: string) => within(card.querySelector(`[data-purchase-row="${key}"]`) as HTMLElement)

/**
 * A list card's spacing top to bottom (PurchaseCard Summary=yes): 16 to the title, 16 to the line of when, 16 to the
 * rows (8 apart), 16 to the buttons, 16 to the card's edge. Box to box: Figma counts a line of capitals as 9 where the
 * browser draws about 8.5, so Figma's totals (191 high) are not compared.
 */
const summaryGaps = (card: HTMLElement): number[] => {
  const [title, meta, rows] = [card.querySelector('h2'), card.querySelector('p'), card.querySelector('dl')] as [HTMLElement, HTMLElement, HTMLElement]
  const actions = rows.nextElementSibling as HTMLElement
  const lines = [...rows.children]
  return [
    Math.round(box(title).top - box(card).top),
    gap(title, meta),
    gap(meta, rows),
    ...lines.slice(1).map((line, index) => gap(lines[index] as Element, line)),
    gap(rows, actions),
    Math.round(box(card).bottom - box(actions).bottom),
  ]
}

// ---------------------------------------------------------------------------------------------------------------------
// The list

/**
 * Bookings, Upcoming (1060:7319): the heading, 16 on its line ("Move or cancel a booking up to 24 hours before it
 * starts.": Figma's words, whole since W92m, WQ198); 32 on the tabs ("Upcoming (2)" chosen); 16 on the
 * cards, 8 apart; 32 on New Booking. Each card is PurchaseCard Summary=yes: People, Waivers, Add-ons, Paid; Add to
 * calendar and View booking.
 */
export const Upcoming: Story = {
  name: 'Bookings, Upcoming',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Bookings' })
    await fontIn(heading)
    const intro = canvas.getByText('Move or cancel a booking up to 24 hours before it starts.')
    await expect(intro).toBe(canvasElement.querySelector('[data-page-intro] p'))
    await expect(gap(heading, intro)).toBe(16)
    const tabs = canvas.getByRole('radiogroup', { name: 'Bookings to show' })
    await expect(gap(intro, tabs)).toBe(32)
    await expect(canvas.getByRole('radio', { name: 'Upcoming (2)' })).toBeChecked()
    await expect(canvas.getByRole('radio', { name: 'Past (2)' })).not.toBeChecked()
    const [first, second] = cards(canvasElement) as [HTMLElement, HTMLElement]
    await expect(gap(tabs, first)).toBe(16)
    await expect(gap(first, second)).toBe(8)
    await expect(summaryGaps(first)).toEqual([16, 16, 16, 8, 8, 8, 16, 16])
    const picture = first.querySelector('[data-purchase-picture]') as HTMLElement
    await expect([Math.round(box(picture).width), Math.round(box(picture).height), Math.round(box(picture).left - box(first).left)]).toEqual([96, 120, 16])
    // The card's title is the list's second level; its rows are a label and its figure at the right.
    await expect(within(first).getByRole('heading', { level: 2, name: 'Contrast Therapy' })).toBeVisible()
    await expect(within(first).getByText('Upcoming')).toBeVisible()
    await expect(within(first).getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak')).toBeVisible()
    await expect(rowOf(first, 'people').getByText('2')).toBeVisible()
    await expect(rowOf(first, 'waivers').getByText('1 of 2 signed')).toBeVisible()
    await expect(rowOf(first, 'add-ons').getByText('One Towel Hire × 1')).toBeVisible()
    const paid = rowOf(first, 'paid').getByText('£18 + 1 credit')
    await expect(Math.round(box(first).right - box(paid).right)).toBe(16)
    await expect(within(first).getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(within(first).getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/account/bookings/booking-1')
    const more = canvas.getByRole('link', { name: 'New Booking' })
    await expect(more).toHaveAttribute('href', '/book')
    await expect(gap(second, more)).toBe(32)
    // No change is offered from the list (W92f: Cancel is on the booking's own page).
    await expect(canvas.queryByRole('button', { name: /move|cancel/i })).toBeNull()
  },
}

/** On a phone (1176:15461): the line under the title in two lines, the buttons one to a line, 8 apart. */
export const UpcomingMobile: Story = {
  name: 'Bookings, Upcoming, on a phone',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Bookings' }))
    const [first] = cards(canvasElement) as [HTMLElement]
    await expect(summaryGaps(first)).toEqual([16, 16, 16, 8, 8, 8, 16, 16])
    // Two lines of Copy 12 (Figma 26).
    await expect(box(first.querySelector('p') as HTMLElement).height).toBeGreaterThan(20)
    const [calendar, view] = [within(first).getByRole('button', { name: 'Add to calendar' }), within(first).getByRole('link', { name: 'View booking' })]
    await expect(gap(calendar, view)).toBe(8)
    // New Booking keeps its own width, at the left.
    const more = canvas.getByRole('link', { name: 'New Booking' })
    await expect(Math.round(box(more).left)).toBe(Math.round(box(first).left))
    await expect(box(more).width).toBeLessThan(box(first).width)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/**
 * Not drawn: the narrowest phone the site works on (320, docs/build-standards.md). Nothing scrolls sideways: a card's
 * buttons keep to its text column (144 wide here), their words wrapping.
 */
export const UpcomingNarrow: Story = {
  name: 'Bookings, Upcoming, at 320 (not drawn)',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Bookings' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
    const [first] = cards(canvasElement) as [HTMLElement]
    const calendar = within(first).getByRole('button', { name: 'Add to calendar' })
    await expect(Math.round(box(first).right - box(calendar).right)).toBeGreaterThanOrEqual(16)
  },
}

/**
 * Bookings, Past (1122:14933), as a past booking's Back link opens it: "Past (2)" chosen; a past booking tagged Past and
 * a cancelled one tagged Cancelled (L-A17; not drawn), View booking alone (no calendar for what is over).
 */
export const Past: Story = {
  name: 'Bookings, Past',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS, 'past')),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: 'Past (2)' })).toBeChecked()
    const [cancelled, past] = cards(canvasElement) as [HTMLElement, HTMLElement]
    await expect(within(cancelled).getByText('Cancelled')).toBeVisible()
    await expect(within(cancelled).getByText('18:00 - Wednesday 25 November - 60 min - Public - Peak')).toBeVisible()
    await expect(rowOf(cancelled, 'paid').getByText('£25')).toBeVisible()
    await expect(within(past).getByText('Past')).toBeVisible()
    await expect(rowOf(past, 'waivers').getByText('2 of 2 signed')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    await expect(canvas.getAllByRole('link', { name: 'View booking' })).toHaveLength(2)
    await expect(canvas.getByRole('link', { name: 'New Booking' })).toBeVisible()
  },
}

export const PastMobile: Story = {
  name: 'Bookings, Past, on a phone',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS, 'past'), 'mobile'),
}

/** The tabs: pressing Past shows the past cards; Upcoming again, the upcoming ones. */
export const Tabs: Story = {
  name: 'Bookings, pressing Past',
  ...shown('/account/bookings', list(SAMPLE_BOOKINGS)),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('radio', { name: 'Past (2)' }))
    await waitFor(() => expect(canvas.getByRole('radio', { name: 'Past (2)' })).toBeChecked())
    await expect(cards(canvasElement).map((card) => within(card).getByRole('heading', { level: 2 }).textContent)).toEqual(['Contrast Therapy', 'Contrast Therapy'])
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    await userEvent.click(canvas.getByRole('radio', { name: 'Upcoming (2)' }))
    await waitFor(() => expect(canvas.getAllByRole('button', { name: 'Add to calendar' })).toHaveLength(2))
  },
}

/**
 * Bookings, No upcoming (1180:22205): the EmptyState 16 under the tabs, its own Book a session; nothing under it.
 * Inside it: 16, the title, 16, the words in Copy 14, 16, the button, 16.
 */
export const NoUpcoming: Story = {
  name: 'Bookings, No upcoming',
  ...shown('/account/bookings', list(NO_UPCOMING_BOOKINGS)),
  play: async ({ canvas, canvasElement }) => {
    const tabs = await canvas.findByRole('radiogroup', { name: 'Bookings to show' })
    await expect(canvas.getByRole('radio', { name: 'Upcoming (0)' })).toBeChecked()
    const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
    await expect(gap(tabs, empty)).toBe(16)
    const title = within(empty).getByRole('heading', { level: 2, name: 'No upcoming bookings' })
    const words = within(empty).getByText('Sessions you book will show here.')
    const button = within(empty).getByRole('link', { name: 'Book a session' })
    await expect([Math.round(box(title).top - box(empty).top), gap(title, words), gap(words, button), Math.round(box(empty).bottom - box(button).bottom)]).toEqual([16, 16, 16, 16])
    await expect(getComputedStyle(words).fontSize).toBe('14px')
    await expect(button).toHaveAttribute('href', '/book')
    await expect(canvas.queryByRole('link', { name: 'New Booking' })).toBeNull()
  },
}

export const NoUpcomingMobile: Story = {
  name: 'Bookings, No upcoming, on a phone',
  ...shown('/account/bookings', list(NO_UPCOMING_BOOKINGS), 'mobile'),
}

/** Not drawn: an empty Past tab. Its own words and no button; New Booking stays under it. */
export const NoPast: Story = {
  name: 'Bookings, nothing past (not drawn)',
  ...shown('/account/bookings', list({ upcoming: SAMPLE_BOOKINGS.upcoming, past: [] }, 'past')),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('heading', { level: 2, name: 'No past bookings' })).toBeVisible()
    await expect(within(canvasElement.querySelector('[data-empty-state]') as HTMLElement).queryByRole('link')).toBeNull()
    await expect(canvas.getByRole('link', { name: 'New Booking' })).toBeVisible()
  },
}

/**
 * Not drawn (G8): a booking waiting for a payment, tagged Payment needed, with its Pay by. StatusTag State=default:
 * State=warning's Text/Error on the card in Light is 4.13:1, under AA (the a11y check refuses it; W92a report).
 */
export const PaymentNeeded: Story = {
  name: 'Bookings, Payment needed (not drawn)',
  ...shown('/account/bookings', list(WITH_PAYMENT_NEEDED)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('radio', { name: 'Upcoming (3)' })
    const [first] = cards(canvasElement) as [HTMLElement]
    await expect(within(first).getByText('Payment needed').closest('[data-status-tag]')).toHaveAttribute('data-status-tag', 'default')
    await expect(rowOf(first, 'pay-by').getByText('12:00 - Thursday 12 November')).toBeVisible()
    await expect(rowOf(first, 'paid').getByText('1 credit')).toBeVisible()
  },
}

/** On the narrowest phone (320): no room for the title and its tag on one line, so the tag goes under it (W92n). */
export const PaymentNeededNarrow: Story = {
  name: 'Bookings, Payment needed, at 320 (not drawn)',
  ...shown('/account/bookings', list(WITH_PAYMENT_NEEDED), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Bookings' }))
    for (const card of cards(canvasElement)) {
      const title = within(card).getByRole('heading', { level: 2 })
      await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth)
    }
    const [first] = cards(canvasElement) as [HTMLElement]
    await expect(box(within(first).getByText('Payment needed')).top).toBeGreaterThanOrEqual(box(within(first).getByRole('heading', { level: 2 })).bottom)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Not drawn: no answer. The words and Try again, which asks again. */
export const Fault: Story = {
  name: 'Bookings, no answer (not drawn)',
  ...shown('/account/bookings', null),
  render: (args) => {
    let asked = 0
    const ask = async (): Promise<AccountRead<CustomerBookingsOutput>> => (asked++ === 0 ? { kind: 'fault' } : { kind: 'answer', answer: SAMPLE_BOOKINGS })
    return (
      <AccountContext value={ACCOUNT}>
        <main className="flex min-h-dvh flex-col">
          <AccountShell {...args}>
            <AccountBookings askPictures={PICTURES} token={TOKEN} ask={ask} />
          </AccountShell>
        </main>
      </AccountContext>
    )
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(await canvas.findByRole('radio', { name: 'Upcoming (2)' })).toBeChecked()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// A booking's page

/**
 * Booking detail, Upcoming (1060:7473): Back to Bookings, 32 on the card. The picture beside one column, 32 apart:
 * the title and its tag, the line of when, the arrival words; Who's coming (your place on a credit, Jim's waiver still
 * to come); Add-ons (ready on arrival); Payment (the card, the money and the credit beside it, WQ197, and the order).
 * Add to calendar, Move Booking (W92m), Cancel Booking (W92f) and View Order, in Figma's order; under them, 16 down, the
 * note of when it can be moved or cancelled until. W92e: under Who's coming, 16 under its
 * rows, the WaiverNote (its first sentence waits for the reminders, W92p) and 8 under it Resend waiver email. W92lmn: then
 * Add Guest, 16 under that, and Add Add-on 16 under the add-ons, each as wide as its words; the note says when add-ons
 * can be added until.
 */
export const BookingUpcoming: Story = {
  name: 'Booking, Upcoming',
  ...shown('/account/bookings/booking-1', detail(UPCOMING_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await fontIn(title)
    const back = canvas.getByRole('link', { name: 'Back to Bookings' })
    await expect(back).toHaveAttribute('href', '/account/bookings')
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    // From its words: the link has 8px more above and below them for a press (BackLink).
    await expect(gap(within(back).getByText('Back to Bookings'), card)).toBe(32)
    const picture = card.querySelector('[data-purchase-picture]') as HTMLElement
    await expect([Math.round(box(picture).width), Math.round(box(picture).height), Math.round(box(picture).left - box(card).left), Math.round(box(picture).top - box(card).top)]).toEqual([96, 120, 16, 16])
    await expect(Math.round(box(title).left - box(card).left)).toBe(128)
    await expect(canvas.getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people')).toBeVisible()
    await expect(canvas.getByText(/^Arrive 10 minutes early to check in\./)).toBeVisible()
    const overview = card.querySelector('[data-detail-overview]') as HTMLElement
    const people = card.querySelector('[data-detail-section="people"]') as HTMLElement
    await expect(gap(overview, people)).toBe(32)
    // Desktop: the sections are the column beside the picture.
    await expect(Math.round(box(people).left - box(card).left)).toBe(128)
    const heading = within(people).getByRole('heading', { level: 2, name: 'Who’s coming' })
    const [mine, jim] = within(people).getAllByRole('listitem') as [HTMLElement, HTMLElement]
    await expect(gap(heading, mine)).toBe(16)
    await expect(gap(mine, jim)).toBe(8)
    for (const words of ['Your place', '(Waiver accepted)', '1 session credit']) await expect(within(mine).getByText(words)).toBeVisible()
    const [name, note, figure] = [within(jim).getByText('Jim Test'), within(jim).getByText('(Waiting on waiver)'), within(jim).getByText('£15')]
    await expect(Math.round(box(note).left - box(name).right)).toBe(8)
    await expect(Math.round(box(card).right - box(figure).right)).toBe(16)
    const addons = within(card.querySelector('[data-detail-section="addons"]') as HTMLElement)
    await expect(addons.getByText('One Towel Hire × 1')).toBeVisible()
    await expect(addons.getByText('(Ready on arrival)')).toBeVisible()
    await expect(addons.getByText('£3')).toBeVisible()
    const payment = within(card.querySelector('[data-detail-section="payment"]') as HTMLElement)
    await expect(payment.getByText('(Visa •••• 1234)')).toBeVisible()
    await expect(payment.getByText('£18 + 1 session credit')).toBeVisible()
    await expect(payment.getByText('PAD-10482')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'View Order' })).toHaveAttribute('href', '/account/orders/order-1')
    // W92e: the WaiverNote, 16 under the rows, its press 8 under its words, both Copy 12 / Link 12 Text/Muted Primary.
    // W92z2 (N-screens 1): Figma's own sentence, as Jim's reminder is still to come (the Worker's `reminderToCome`).
    const waiver = people.querySelector('[data-waiver-note]') as HTMLElement
    await expect(gap(jim, waiver)).toBe(16)
    const waiverWords = within(waiver).getByText('We’ll remind Jim before your session. If they haven’t signed by then, they can sign when they arrive.')
    const resend = within(waiver).getByRole('button', { name: 'Resend waiver email' })
    await expect(gap(waiverWords, resend)).toBe(8)
    await expect(Math.round(box(resend).left - box(card).left)).toBe(128)
    await expect(getComputedStyle(resend).textDecorationLine).toBe('underline')
    await expect(getComputedStyle(resend).color).toBe(getComputedStyle(waiverWords).color)
    // W92f, W92m: Move Booking and Cancel Booking between the two (Figma 1060:7473), 8 apart; the note 16 under the buttons,
    // in Copy 12 Text/Muted Primary.
    const actions = card.querySelector('[data-detail-actions]') as HTMLElement
    const presses = [...actions.children] as HTMLElement[]
    await expect(presses.map((press) => press.textContent)).toEqual(['Add to calendar', 'Move Booking', 'Cancel Booking', 'View Order'])
    for (const [index, press] of presses.slice(1).entries()) await expect(Math.round(box(press).left - box(presses[index] as HTMLElement).right)).toBe(8)
    const changesNote = card.querySelector('[data-detail-note]') as HTMLElement
    await expect(changesNote).toHaveTextContent(/^You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session\. You can add add-ons until 06:00 on Thursday 12 November\.$/)
    await expect(gap(actions, changesNote)).toBe(16)
    await expect([getComputedStyle(changesNote).color, getComputedStyle(changesNote).fontSize]).toEqual([getComputedStyle(waiverWords).color, getComputedStyle(waiverWords).fontSize])
    await expect(Math.round(box(changesNote).left - box(card).left)).toBe(128)
    // W92lmn: the booking's own changes, each under its section's rows.
    const [addGuest, addAddOn] = [within(people).getByRole('button', { name: 'Add Guest' }), addons.getByRole('button', { name: 'Add Add-on' })]
    await expect([gap(waiver, addGuest), gap(addons.getAllByRole('listitem').at(-1) as HTMLElement, addAddOn)]).toEqual([16, 16])
    for (const press of [addGuest, addAddOn]) {
      await expect(Math.round(box(press).left - box(card).left)).toBe(128)
      await expect(box(press).width).toBeLessThan(200)
    }
  },
}

/** Not drawn: no add-on on sale (or the read couldn't say): no Add Add-on, and the note says nothing of add-ons. */
export const BookingNothingOnSale: Story = {
  name: 'Booking, no add-on on sale (not drawn)',
  ...shown('/account/bookings/booking-1', detail(UPCOMING_BOOKING, [])),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Add Guest' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Add Add-on' })).toBeNull()
    await expect(canvasElement.querySelector('[data-detail-note]')).toHaveTextContent(/^You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session\.$/)
  },
}

/**
 * Not drawn (the W92k review's item 4): a payment for the booking is still being confirmed. Nothing can be changed until it
 * is done: no Move Booking, Cancel Booking, Add Guest or Add Add-on, and the note says why, alone. W92lmn2: nor is the
 * waiver email offered: a guest being paid for may not stay on the booking.
 */
export const BookingPaymentOpen: Story = {
  name: 'Booking, a payment being confirmed (not drawn)',
  ...shown('/account/bookings/booking-1', detail(PAYMENT_OPEN_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    await expect(within(card).getAllByRole('button').map((press) => press.textContent)).toEqual(['Add to calendar'])
    await expect(card.querySelector('[data-detail-note]')).toHaveTextContent(/^A payment for this booking is still being confirmed\. You can change your booking once it’s done, usually within 15 minutes\.$/)
  },
}

/** The same on a phone. */
export const BookingPaymentOpenMobile: Story = {
  name: 'Booking, a payment being confirmed, on a phone (not drawn)',
  ...shown('/account/bookings/booking-1', detail(PAYMENT_OPEN_BOOKING), 'mobile'),
}

/** W92e: a booking's page whose Resend waiver email answers as `waiver` says. */
const resendable = (waiver: AccountWrites['guestWaiver'], device: 'desktop' | 'mobile' = 'desktop') =>
  shown(
    '/account/bookings/booking-1',
    <AccountBooking
      bookingId={UPCOMING_BOOKING.bookingId}
      askPictures={PICTURES}
      token={TOKEN}
      ask={async (): Promise<AccountRead<CustomerBookingDetail>> => ({ kind: 'answer', answer: UPCOMING_BOOKING })}
      writes={{ ...NO_WRITES, guestWaiver: waiver }}
    />,
    device
  )

/**
 * W92e: Resend waiver email pressed: the guest's place is sent (its id, with a press key), then "Waiver email sent to
 * Jim" in a toast (Figma's Toast, Type=success), its words 16 in and 20 down. W92f (WQ210): it slides in to the
 * window's top right, 12 in from the right and the top, 405 wide (Figma 1062:7950).
 */
export const BookingResendWaiver: Story = {
  name: 'Booking, Resend waiver email',
  ...resendable(GUEST_WAIVER),
  play: async ({ canvas, canvasElement }) => {
    GUEST_WAIVER.mockReset()
    GUEST_WAIVER.mockResolvedValue(SENT)
    await userEvent.click(await canvas.findByRole('button', { name: 'Resend waiver email' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Waiver email sent to Jim')
    await expect(GUEST_WAIVER).toHaveBeenCalledTimes(1)
    const [login, key, guestId] = GUEST_WAIVER.mock.calls[0] as [string, string, string]
    await expect([login, guestId]).toEqual(['story-login', 'guest-2'])
    await expect(key.length).toBeGreaterThanOrEqual(16)
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    // The words as drawn (W92z2: what a screen reader is told is ToastHost's own element, asked above).
    const words = within(toast).getByText('Waiver email sent to Jim').closest('p') as HTMLElement
    // Once it has slid in.
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([1440 - 12 - 405, 405, 12]), { timeout: 3000 })
    await expect([Math.round(box(words).left - box(toast).left), Math.round(box(words).top - box(toast).top)]).toEqual([16, 20])
  },
}

/**
 * W92e: on a phone. W92f (WQ210): 12 in from the top and each side (Figma places no plain toast on a phone page; its
 * one placed toast, 1399:29959, stands there).
 */
export const BookingResendWaiverMobile: Story = {
  name: 'Booking, Resend waiver email, on a phone',
  ...resendable(GUEST_WAIVER, 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    GUEST_WAIVER.mockReset()
    GUEST_WAIVER.mockResolvedValue(SENT)
    await userEvent.click(await canvas.findByRole('button', { name: 'Resend waiver email' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Waiver email sent to Jim')
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([12, 390 - 24, 12]), { timeout: 3000 })
  },
}

/**
 * W92e: pressed again within 10 minutes: the Worker's refusal in its own words, in the toast (Type=error, Text/Error
 * with the ⓘ).
 */
export const BookingResendWaiverRefused: Story = {
  name: 'Booking, Resend waiver email refused',
  ...resendable(GUEST_WAIVER),
  play: async ({ canvas, canvasElement }) => {
    GUEST_WAIVER.mockReset()
    GUEST_WAIVER.mockResolvedValue(refused('We sent Jim’s waiver email in the last 10 minutes. Please wait a little before sending it again.', 'sent_recently'))
    await userEvent.click(await canvas.findByRole('button', { name: 'Resend waiver email' }))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We sent Jim’s waiver email in the last 10 minutes. Please wait a little before sending it again.')
    await expect(canvasElement.querySelector('[data-toast="error"]')).not.toBeNull()
  },
}

/**
 * W92e2: Figma's upcoming booking with a second guest still to sign, Amy (not drawn: a press each, named). W92z2
 * (N-screens 1): Amy has no reminder to come (added inside the 24 hours, say), so the note promises none to either.
 */
const TWO_TO_SIGN: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  people: 3,
  waivers: { signed: 1, of: 3 },
  places: [
    ...UPCOMING_BOOKING.places,
    { holder: false, name: 'Amy Test', email: 'amy@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'guest-9', resendWaiver: true, reminderToCome: false },
  ],
}

/**
 * W92e2: one press at a time. While Jim's waiver email is on its way (its ring), Amy's press is shown unavailable (no
 * ring) and pressing it sends nothing; once Jim's is answered, Amy's can be pressed.
 */
export const BookingResendWaiverOneAtATime: Story = {
  name: 'Booking, two guests to sign, one press at a time',
  ...shown(
    '/account/bookings/booking-1',
    <AccountBooking
      bookingId={TWO_TO_SIGN.bookingId}
      askPictures={PICTURES}
      token={TOKEN}
      ask={async (): Promise<AccountRead<CustomerBookingDetail>> => ({ kind: 'answer', answer: TWO_TO_SIGN })}
      writes={{ ...NO_WRITES, guestWaiver: GUEST_WAIVER }}
    />
  ),
  play: async ({ canvas, canvasElement }) => {
    let answer: (result: AccountWrite<CustomerResendOutput>) => void = () => {}
    GUEST_WAIVER.mockReset()
    GUEST_WAIVER.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    ).mockResolvedValue(SENT)
    const jim = await canvas.findByRole('button', { name: 'Resend waiver email to Jim' })
    const amy = canvas.getByRole('button', { name: 'Resend waiver email to Amy' })
    // W92z2: a reminder is to come for Jim alone, so the note promises none (not drawn).
    await expect(canvas.getByText('If Jim and Amy haven’t signed before your session, they can sign when they arrive.')).toBeVisible()
    await userEvent.click(jim)
    await waitFor(() => expect(jim).toHaveAttribute('aria-busy', 'true'))
    await expect(amy).toHaveAttribute('aria-disabled', 'true')
    await expect(amy).not.toHaveAttribute('aria-busy')
    await userEvent.click(amy)
    await expect(GUEST_WAIVER).toHaveBeenCalledTimes(1)

    answer(SENT)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Waiver email sent to Jim')
    await waitFor(() => expect(amy).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(amy)
    await waitFor(() => expect(GUEST_WAIVER).toHaveBeenCalledTimes(2))
    await expect((GUEST_WAIVER.mock.calls[1] as [string, string, string])[2]).toBe('guest-9')
  },
}

/**
 * On a phone (1176:15739): the picture beside the title, its line and its words; the sections the card's whole width
 * 16 under them; the buttons the whole width, one to a line, 8 apart. Nothing is wider than the card.
 */
export const BookingUpcomingMobile: Story = {
  name: 'Booking, Upcoming, on a phone',
  ...shown('/account/bookings/booking-1', detail(UPCOMING_BOOKING), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    const picture = card.querySelector('[data-purchase-picture]') as HTMLElement
    const overview = card.querySelector('[data-detail-overview]') as HTMLElement
    const people = card.querySelector('[data-detail-section="people"]') as HTMLElement
    await expect(Math.round(box(overview).left - box(picture).right)).toBe(16)
    await expect(Math.round(box(people).left - box(card).left)).toBe(16)
    await expect(Math.round(box(people).top - Math.max(box(picture).bottom, box(overview).bottom))).toBe(16)
    const [calendar, move, cancel, order] = [
      ...['Add to calendar', 'Move Booking', 'Cancel Booking'].map((name) => canvas.getByRole('button', { name })),
      canvas.getByRole('link', { name: 'View Order' }),
    ] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect([gap(calendar, move), gap(move, cancel), gap(cancel, order)]).toEqual([8, 8, 8])
    for (const press of [calendar, move, cancel, order]) await expect(Math.round(box(press).width)).toBe(Math.round(box(card).width) - 32)
    // W92f: the note 16 under the buttons, the card's width less its padding.
    const note = card.querySelector('[data-detail-note]') as HTMLElement
    await expect(note).toHaveTextContent(/^You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session\. You can add add-ons until 06:00 on Thursday 12 November\.$/)
    await expect(gap(order, note)).toBe(16)
    // W92lmn: Add Guest and Add Add-on as wide as their words, at the sections' left, as drawn.
    for (const name of ['Add Guest', 'Add Add-on']) {
      const press = canvas.getByRole('button', { name })
      await expect(Math.round(box(press).left - box(card).left)).toBe(16)
      await expect(box(press).width).toBeLessThan(box(calendar).width / 2)
    }
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/**
 * W92fg2 (WQ218, not drawn): less than 24 hours to go, and nothing else stopping a cancel. Cancel Booking (and, W92m,
 * Move Booking) is no longer there; in its note's place (16 under the buttons, Copy 12 Text/Muted Primary) the words
 * say it can no longer be cancelled online, "contact us" a link to the Contact page (Link 12, the words' colour,
 * underlined). Its guest still has a waiver to sign: that part stays. W92lmn: so do Add Guest and Add Add-on (up to 2
 * hours before), and the note's words about add-ons follow.
 */
export const BookingInside24Hours: Story = {
  name: 'Booking, less than 24 hours to go (not drawn)',
  ...shown('/account/bookings/booking-1', detail(INSIDE_24_HOURS_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    const actions = card.querySelector('[data-detail-actions]') as HTMLElement
    await expect([...actions.children].map((press) => press.textContent)).toEqual(['Add to calendar', 'View Order'])
    const note = card.querySelector('[data-detail-note]') as HTMLElement
    await expect(note).toHaveTextContent(
      /^It’s less than 24 hours until your session, so it can no longer be cancelled online\. Please contact us if you need help\. You can add add-ons until 06:00 on Thursday 12 November\.$/
    )
    for (const name of ['Add Guest', 'Add Add-on']) await expect(canvas.getByRole('button', { name })).toBeVisible()
    await expect(gap(actions, note)).toBe(16)
    await expect(Math.round(box(note).left - box(card).left)).toBe(128)
    const contact = within(note).getByRole('link', { name: 'contact us' })
    await expect(contact).toHaveAttribute('href', '/contact')
    await expect([getComputedStyle(contact).fontSize, getComputedStyle(contact).color]).toEqual([getComputedStyle(note).fontSize, getComputedStyle(note).color])
    await expect(getComputedStyle(contact).textDecorationLine).toBe('underline')
    // W92y (WQ218): running text, a single space either side of the link ("Please contact us if"), no more.
    const room = roomBesideLink(contact)
    await expect(room.space).toBeGreaterThan(2)
    await expect([room.before, room.after]).toEqual([expect.closeTo(room.space, 0), expect.closeTo(room.space, 0)])
    await expect(canvas.getByText('(Waiting on waiver)')).toBeVisible()
  },
}

/** The same on a phone: the note wraps inside the card, 16 under View Order; nothing scrolls sideways. */
export const BookingInside24HoursMobile: Story = {
  name: 'Booking, less than 24 hours to go, on a phone (not drawn)',
  ...shown('/account/bookings/booking-1', detail(INSIDE_24_HOURS_BOOKING), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    const note = card.querySelector('[data-detail-note]') as HTMLElement
    await expect(gap(canvas.getByRole('link', { name: 'View Order' }), note)).toBe(16)
    await expect(Math.round(box(card).right - box(note).right)).toBeGreaterThanOrEqual(16)
    await expect(card.scrollWidth).toBe(card.clientWidth)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Not drawn: a booking's page at 320. Nothing scrolls sideways; the buttons the card's whole width. */
export const BookingUpcomingNarrow: Story = {
  name: 'Booking, Upcoming, at 320 (not drawn)',
  ...shown('/account/bookings/booking-1', detail(UPCOMING_BOOKING), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    await expect(card.scrollWidth).toBe(card.clientWidth)
    await expect(Math.round(box(canvas.getByRole('link', { name: 'View Order' })).width)).toBe(Math.round(box(card).width) - 32)
  },
}

/**
 * Booking detail, Past (1122:14962): tagged Past; Jim signed; the towel has no note; View Order alone; Back to Bookings
 * opens the Past tab.
 */
export const BookingPast: Story = {
  name: 'Booking, Past',
  ...shown('/account/bookings/booking-3', detail(PAST_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await expect(canvas.getByRole('link', { name: 'Back to Bookings' })).toHaveAttribute('href', '/account/bookings?tab=past')
    await expect(canvas.getByText('Past')).toBeVisible()
    await expect(canvas.getByText('08:00 - Thursday 29 October - 60 min - Public - Off-Peak - 2 people')).toBeVisible()
    await expect(canvas.getByText('(Waiver signed)')).toBeVisible()
    await expect(canvas.queryByText('(Ready on arrival)')).toBeNull()
    await expect(within(canvasElement.querySelector('[data-booking-detail]') as HTMLElement).queryByRole('button')).toBeNull()
    await expect(within(canvasElement.querySelector('[data-detail-actions]') as HTMLElement).getAllByRole('link').map((link) => link.textContent)).toEqual(['View Order'])
  },
}

export const BookingPastMobile: Story = {
  name: 'Booking, Past, on a phone',
  ...shown('/account/bookings/booking-3', detail(PAST_BOOKING), 'mobile'),
}

/**
 * Not drawn: a cancelled booking (L-A17): tagged Cancelled, no arrival words, paid with store credit and a card. W92f
 * (the W92a report's 9): what came back with its cancel last under Payment, in the Cancel booking popup's words; no
 * Cancel, no note. W92fg2 (WQ219): its place says who and what it cost, nothing of its waiver.
 */
export const BookingCancelled: Story = {
  name: 'Booking, Cancelled (not drawn)',
  ...shown('/account/bookings/booking-4', detail(CANCELLED_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await expect(canvas.getByText('Cancelled')).toBeVisible()
    await expect(canvas.queryByText(/^Arrive 10 minutes early/)).toBeNull()
    const people = within(canvasElement.querySelector('[data-detail-section="people"]') as HTMLElement)
    await expect(people.getAllByRole('listitem').map((place) => place.textContent)).toEqual(['Your place£25'])
    await expect(people.queryByText(/waiver|sign/i)).toBeNull()
    await expect(canvas.getByText('(Store credit and Mastercard •••• 4444)')).toBeVisible()
    const payment = canvasElement.querySelector('[data-detail-section="payment"]') as HTMLElement
    const back = within(payment).getAllByRole('listitem').at(-1) as HTMLElement
    await expect(within(back).getByText('Added to your store credit')).toBeVisible()
    await expect(within(back).getByText('£25')).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Back to Bookings' })).toHaveAttribute('href', '/account/bookings?tab=past')
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: /cancel/i })).toBeNull()
    await expect(canvas.queryByText(/you can cancel/i)).toBeNull()
    await expect(canvas.getByRole('link', { name: 'View Order' })).toBeVisible()
  },
}

export const BookingCancelledMobile: Story = {
  name: 'Booking, Cancelled, on a phone (not drawn)',
  ...shown('/account/bookings/booking-4', detail(CANCELLED_BOOKING), 'mobile'),
}

/** Not drawn (G8): waiting for a payment. Tagged Payment needed; Pay by first under Payment. W92n: its Pay now is AccountPayBooking.stories.tsx's. */
export const BookingPaymentNeeded: Story = {
  name: 'Booking, Payment needed (not drawn)',
  ...shown('/account/bookings/booking-5', detail(PAYMENT_NEEDED_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await expect(canvas.getByText('Payment needed')).toBeVisible()
    const payment = canvasElement.querySelector('[data-detail-section="payment"]') as HTMLElement
    const [first, paid] = within(payment).getAllByRole('listitem') as [HTMLElement, HTMLElement]
    await expect(within(first).getByText('Pay by')).toBeVisible()
    await expect(within(first).getByText('12:00 - Thursday 12 November')).toBeVisible()
    // WQ197: the order that made it took no money; its credit is named.
    await expect(within(paid).getByText('1 session credit')).toBeVisible()
  },
}

/**
 * Not drawn (WQ197): a booking paid only with a session pass credit, as live PAD-10055 (a past Contrast Therapy for
 * one): the Paid row names the credit alone, with no note of how (no money was taken), at the card's right edge.
 */
export const BookingCreditOnly: Story = {
  name: 'Booking, paid with a credit (not drawn)',
  ...shown('/account/bookings/booking-6', detail(CREDIT_ONLY_BOOKING)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    const payment = card.querySelector('[data-detail-section="payment"]') as HTMLElement
    const [paid, order] = within(payment).getAllByRole('listitem') as [HTMLElement, HTMLElement]
    const figure = within(paid).getByText('1 session credit')
    await expect(within(paid).getByText('Paid')).toBeVisible()
    await expect(within(paid).queryByText(/^\(/)).toBeNull()
    await expect(Math.round(box(card).right - box(figure).right)).toBe(16)
    await expect(within(order).getByText('PAD-10491')).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'View Order' })).toHaveAttribute('href', '/account/orders/order-9')
  },
}

export const BookingCreditOnlyMobile: Story = {
  name: 'Booking, paid with a credit, on a phone (not drawn)',
  ...shown('/account/bookings/booking-6', detail(CREDIT_ONLY_BOOKING), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    const card = canvasElement.querySelector('[data-booking-detail="booking"]') as HTMLElement
    await expect(within(card.querySelector('[data-detail-section="payment"]') as HTMLElement).getByText('1 session credit')).toBeVisible()
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: a booking that isn't this customer's (or isn't there): the Worker's words, and the way back. */
export const BookingNotFound: Story = {
  name: 'Booking, not found (not drawn)',
  ...shown(
    '/account/bookings/booking-9',
    <AccountBooking bookingId="booking-9" askPictures={PICTURES} token={TOKEN} ask={async () => ({ kind: 'not_found', message: 'We couldn’t find that booking.' })} />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t find that booking.')).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Booking' })).toBeInTheDocument()
    await expect(canvas.getByRole('link', { name: 'Back to Bookings' })).toHaveAttribute('href', '/account/bookings')
  },
}

/** Not drawn: no answer for a booking's page. */
export const BookingFault: Story = {
  name: 'Booking, no answer (not drawn)',
  ...shown('/account/bookings/booking-1', <AccountBooking bookingId="booking-1" askPictures={PICTURES} token={TOKEN} ask={async () => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

/**
 * W92z2 (the W92z audit's N-screens 6): a press's name for a screen reader is its words as written ("Cancel Booking"),
 * not the capitals they are drawn in. Every press of the booking's card.
 */
export const BookingPressNames: Story = {
  name: 'Booking, the presses’ names are not capitals (W92z2)',
  ...shown('/account/bookings/booking-1', detail(UPCOMING_BOOKING)),
  play: async ({ canvas }) => {
    const cancel = await canvas.findByRole('button', { name: 'Cancel Booking' })
    const presses = [...(cancel.parentElement as HTMLElement).querySelectorAll('a, button')]
    await expect(presses.length).toBeGreaterThanOrEqual(3)
    await expect(getComputedStyle(cancel.firstElementChild as HTMLElement).textTransform).toBe('uppercase')
    await expect(presses.map((press) => press.getAttribute('aria-label'))).toEqual(presses.map((press) => press.textContent))
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 8): states that had no story

/** Not drawn: the list being read. The page's heading, the loading ring and, for a screen reader, its words. */
export const BookingsLoading: Story = {
  name: 'Bookings, being read (not drawn) (W92z2)',
  ...shown('/account/bookings', <AccountBookings askPictures={PICTURES} token={TOKEN} ask={() => new Promise<AccountRead<CustomerBookingsOutput>>(() => undefined)} />),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your bookings')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).not.toBeNull()
  },
}

/** Not drawn: a booking's page being read. */
export const BookingLoading: Story = {
  name: 'Booking, being read (not drawn) (W92z2)',
  ...shown('/account/bookings/booking-1', <AccountBooking bookingId="booking-1" askPictures={PICTURES} token={TOKEN} ask={() => new Promise<AccountRead<CustomerBookingDetail>>(() => undefined)} />),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your booking')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).not.toBeNull()
  },
}

/** Ten upcoming bookings, a day apart, each like one of Figma's two. */
const TEN_UPCOMING: CustomerBookingsOutput = {
  upcoming: Array.from({ length: 10 }, (_, index) => {
    const like = SAMPLE_BOOKINGS.upcoming[index % 2] as CustomerBookingsOutput['upcoming'][number]
    const day = String(12 + index)
    return { ...like, bookingId: `booking-of-ten-${index + 1}`, startsAt: `2026-11-${day}T08:00:00+00:00`, endsAt: `2026-11-${day}T09:00:00+00:00` }
  }),
  past: SAMPLE_BOOKINGS.past,
}

/** Not drawn: ten upcoming bookings. The tab counts them, each has its card, and nothing scrolls sideways. */
const tenUpcoming = (device: 'mobile' | 'w320'): Pick<Story, 'args' | 'parameters' | 'globals' | 'play'> => ({
  ...shown('/account/bookings', list(TEN_UPCOMING), device),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('radio', { name: 'Upcoming (10)' })).toBeChecked()
    await expect(canvas.getAllByRole('link', { name: 'View booking' })).toHaveLength(10)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

export const TenUpcomingMobile: Story = { name: 'Bookings, ten upcoming, on a phone (not drawn) (W92z2)', ...tenUpcoming('mobile') }
export const TenUpcomingNarrow: Story = { name: 'Bookings, ten upcoming, at 320 (not drawn) (W92z2)', ...tenUpcoming('w320') }
