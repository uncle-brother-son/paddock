import { fontOf, roomBesideLink, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerEventBookingDetail, CustomerEventBookingsOutput } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrites } from '@/lib/account/writes'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountEventBooking } from './AccountBookingDetail'
import { AccountEvents } from './AccountLists'
import { AccountShell } from './AccountShell'
import {
  AFTER_CUTOFF_EVENT,
  answered,
  FREE_EVENT,
  JUST_CANCELLED_EVENT,
  NO_UPCOMING_EVENTS,
  PAST_EVENT,
  SAMPLE_ACCOUNT_PICTURES,
  SAMPLE_EVENT_BOOKINGS,
  SAMPLE_INTROS,
  UPCOMING_EVENT,
} from './sample-bookings'
import { NO_WRITES, SENT, SWITCHED_OFF } from './sample-writes'

// W92a: the account's Events (Figma 02 Designs - Stage 1, Light: Upcoming 1061:7347, Past 1110:13775, No upcoming
// 1180:22339; on a phone 1176:15996, 1315:28230, 1180:22415) and an event booking's own page (Event booking, Upcoming
// 1061:7499, Past 1315:28218; on a phone 1176:16239, 1315:28460), inside the account's layout, with Figma's samples.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
/** The event's own words, as app/account/actions.ts answers. */
const INTRO = async (sanityEventId: string): Promise<{ intro: string | null }> => ({ intro: SAMPLE_INTROS[sanityEventId] ?? null })

/** W92e: an event guest's Resend waiver email press (the story says how it answers). */
const ATTENDEE_WAIVER = fn<AccountWrites['attendeeWaiver']>(async () => SENT)
/** WQ60: the events list, on the page that holds the Upcoming Events module. */
const EVENTS_LIST = '/exclusive-hire#events'

const meta = {
  title: 'Account/Events',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/events' } } },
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

const list = (answer: CustomerEventBookingsOutput, initialTab: 'upcoming' | 'past' = 'upcoming', listAddress: string | null = EVENTS_LIST) => (
  <AccountEvents initialTab={initialTab} listAddress={listAddress} askPictures={PICTURES} token={TOKEN} ask={answered(answer)} />
)

const detail = (booking: CustomerEventBookingDetail) => (
  <AccountEventBooking
    eventBookingId={booking.eventBookingId}
    askPictures={PICTURES}
    askIntro={INTRO}
    token={TOKEN}
    ask={async (): Promise<AccountRead<CustomerEventBookingDetail>> => ({ kind: 'answer', answer: booking })}
  />
)

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const cards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-purchase-card]')]
const rowOf = (card: HTMLElement, key: string) => within(card.querySelector(`[data-purchase-row="${key}"]`) as HTMLElement)
/** Waits until the words' own font is in: a line that wraps is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}

/** A list card's spacing top to bottom, box to box (as Bookings' stories: Figma's totals are not compared). */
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
 * Events, Upcoming (1061:7347): as Bookings, its cards People, Waivers and Paid, with the event's picture; Add to
 * calendar and View event booking; Browse New events under them.
 */
export const Upcoming: Story = {
  name: 'Events, Upcoming',
  ...shown('/account/events', list(SAMPLE_EVENT_BOOKINGS)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Events' })
    await fontIn(heading)
    // WQ198: Figma's words with their cancel sentence, now cancel is built (W92f).
    await expect(gap(heading, canvas.getByText('Your event bookings. Cancel before each event’s cut-off for store credit.'))).toBe(16)
    await expect(canvas.getByRole('radio', { name: 'Upcoming (2)' })).toBeChecked()
    await expect(canvas.getByRole('radio', { name: 'Past (1)' })).not.toBeChecked()
    const [first, second] = cards(canvasElement) as [HTMLElement, HTMLElement]
    await expect(summaryGaps(first)).toEqual([16, 16, 16, 8, 8, 16, 16])
    await expect(within(first).getByRole('heading', { level: 2, name: 'Aufguss Session with Henry' })).toBeVisible()
    await expect(within(first).getByText('16:00 - Sunday 27 December')).toBeVisible()
    await expect(rowOf(first, 'people').getByText('2')).toBeVisible()
    await expect(rowOf(first, 'waivers').getByText('1 of 2 signed')).toBeVisible()
    await expect(rowOf(first, 'paid').getByText('£45')).toBeVisible()
    await expect(first.querySelector('[data-purchase-row="add-ons"]')).toBeNull()
    // The event's own picture, once Sanity has answered.
    await waitFor(() => expect(first.querySelector('[data-purchase-picture] img')).not.toBeNull())
    await expect(within(first).getByRole('link', { name: 'View event booking' })).toHaveAttribute('href', '/account/events/event-booking-1')
    // An event that asks no waiver has no Waivers row; one that cost nothing says so.
    await expect(second.querySelector('[data-purchase-row="waivers"]')).toBeNull()
    await expect(rowOf(second, 'paid').getByText('£0')).toBeVisible()
    const more = canvas.getByRole('link', { name: 'Browse New events' })
    await expect(more).toHaveAttribute('href', EVENTS_LIST)
    await expect(gap(second, more)).toBe(32)
    // W92f: Cancel is on the event booking's own page, not the list.
    await expect(canvas.queryByRole('button', { name: /cancel/i })).toBeNull()
  },
}

/** On a phone (1176:15996): the title in two lines beside its tag, the buttons one to a line, 8 apart. */
export const UpcomingMobile: Story = {
  name: 'Events, Upcoming, on a phone',
  ...shown('/account/events', list(SAMPLE_EVENT_BOOKINGS), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Events' }))
    const [first] = cards(canvasElement) as [HTMLElement]
    await expect(summaryGaps(first)).toEqual([16, 16, 16, 8, 8, 16, 16])
    // Two lines of Label 12 (Figma 24).
    await expect(box(within(first).getByRole('heading', { level: 2 })).height).toBeGreaterThan(18)
    await expect(gap(within(first).getByRole('button', { name: 'Add to calendar' }), within(first).getByRole('link', { name: 'View event booking' }))).toBe(8)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/**
 * Not drawn: the narrowest phone the site works on (320). "View event booking" (201) is wider than the card's text
 * column (144): it keeps to the column, its words wrapping, and nothing scrolls sideways.
 */
export const UpcomingNarrow: Story = {
  name: 'Events, Upcoming, at 320 (not drawn)',
  ...shown('/account/events', list(SAMPLE_EVENT_BOOKINGS), 'w320'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Events' }))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
    const [first] = cards(canvasElement) as [HTMLElement]
    const view = within(first).getByRole('link', { name: 'View event booking' })
    await expect(Math.round(box(first).right - box(view).right)).toBeGreaterThanOrEqual(16)
  },
}

/** Events, Past (1110:13775): Sunrise Yoga, tagged Past, View event booking alone. */
export const Past: Story = {
  name: 'Events, Past',
  ...shown('/account/events', list(SAMPLE_EVENT_BOOKINGS, 'past')),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: 'Past (1)' })).toBeChecked()
    const [past] = cards(canvasElement) as [HTMLElement]
    await expect(within(past).getByText('Past')).toBeVisible()
    await expect(within(past).getByText('08:00 - Saturday 17 October')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
    await expect(within(past).getByRole('link', { name: 'View event booking' })).toHaveAttribute('href', '/account/events/event-booking-3')
  },
}

export const PastMobile: Story = {
  name: 'Events, Past, on a phone',
  ...shown('/account/events', list(SAMPLE_EVENT_BOOKINGS, 'past'), 'mobile'),
}

/** Events, No upcoming (1180:22339): the EmptyState with See events (the events list); nothing under it. */
export const NoUpcoming: Story = {
  name: 'Events, No upcoming',
  ...shown('/account/events', list(NO_UPCOMING_EVENTS)),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: 'Upcoming (0)' })).toBeChecked()
    const empty = within(canvasElement.querySelector('[data-empty-state]') as HTMLElement)
    await expect(empty.getByRole('heading', { level: 2, name: 'No upcoming events' })).toBeVisible()
    await expect(empty.getByText('Events you book will show here.')).toBeVisible()
    await expect(empty.getByRole('link', { name: 'See events' })).toHaveAttribute('href', EVENTS_LIST)
    await expect(canvas.queryByRole('link', { name: 'Browse New events' })).toBeNull()
  },
}

export const NoUpcomingMobile: Story = {
  name: 'Events, No upcoming, on a phone',
  ...shown('/account/events', list(NO_UPCOMING_EVENTS), 'mobile'),
}

/** Not drawn: no page holds the events list yet (WQ60), so there is nowhere for See events or Browse New events. */
export const NoEventsPage: Story = {
  name: 'Events, no events page yet (not drawn)',
  ...shown('/account/events', list(NO_UPCOMING_EVENTS, 'upcoming', null)),
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 2, name: 'No upcoming events' })
    await expect(canvas.queryByRole('link', { name: 'See events' })).toBeNull()
    await expect(canvas.queryByRole('link', { name: 'Browse New events' })).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// An event booking's page

/**
 * Event booking, Upcoming (1061:7499): Back to events; the event's picture and its own words (Sanity); Who's coming
 * (your member place, both waivers signed; Jim's still to come); Payment. Add to calendar, Cancel event booking (W92f;
 * WQ196, the whole booking) and View Order, with the cut-off note 16 under them (Figma's words, the money as WQ123 has
 * it). W92e: the WaiverNote under Who's coming, 16 under its rows, and 4 under it (the event's frame, 1175:14421) Resend
 * waiver email.
 */
export const EventUpcoming: Story = {
  name: 'Event booking, Upcoming',
  ...shown('/account/events/event-booking-1', detail(UPCOMING_EVENT)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Aufguss Session with Henry' }))
    const back = canvas.getByRole('link', { name: 'Back to events' })
    await expect(back).toHaveAttribute('href', '/account/events')
    const card = canvasElement.querySelector('[data-booking-detail="event"]') as HTMLElement
    // From its words: the link has 8px more above and below them for a press (BackLink).
    await expect(gap(within(back).getByText('Back to events'), card)).toBe(32)
    await expect(canvas.getByText('16:00 - Sunday 27 December - 2 people')).toBeVisible()
    await expect(await canvas.findByText(/^A guided Aufguss with Henry/)).toBeVisible()
    const people = within(card.querySelector('[data-detail-section="people"]') as HTMLElement)
    await expect(people.getByText('Your place - Member price')).toBeVisible()
    await expect(people.getByText('(Both waivers accepted)')).toBeVisible()
    await expect(people.getByText('£20')).toBeVisible()
    await expect(people.getByText('(Waiting on waiver)')).toBeVisible()
    await expect(card.querySelector('[data-detail-section="addons"]')).toBeNull()
    const payment = within(card.querySelector('[data-detail-section="payment"]') as HTMLElement)
    await expect(payment.getByText('£45')).toBeVisible()
    await expect(payment.getByText('PAD-10483')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'View Order' })).toHaveAttribute('href', '/account/orders/order-6')
    const actions = card.querySelector('[data-detail-actions]') as HTMLElement
    await expect([...actions.children].map((press) => press.textContent)).toEqual(['Add to calendar', 'Cancel event booking', 'View Order'])
    const note = canvas.getByText('You can cancel until 16:00 on Friday 25 December, 48 hours before the event. £45 will be added to your store credit.')
    await expect(gap(actions, note)).toBe(16)
    const section = card.querySelector('[data-detail-section="people"]') as HTMLElement
    const waiver = section.querySelector('[data-waiver-note]') as HTMLElement
    await expect(gap(section.querySelector('ul') as HTMLElement, waiver)).toBe(16)
    // W92z2 (N-screens 1): Figma's own sentence, as Jim's reminder is still to come (the Worker's `reminderToCome`).
    const waiverWords = within(waiver).getByText('We’ll remind Jim before the event. If they haven’t signed by then, they can sign when they arrive.')
    await expect(gap(waiverWords, within(waiver).getByRole('button', { name: 'Resend waiver email' }))).toBe(4)
  },
}

/**
 * W92e: an event guest's Resend waiver email pressed while `customer_details` is off: the Worker's words for it (L-A2)
 * in the error toast; pressed again once it is on, their place at the event is sent (its id), then "Waiver email sent
 * to Jim" in a toast.
 */
export const EventResendWaiver: Story = {
  name: 'Event booking, Resend waiver email',
  ...shown(
    '/account/events/event-booking-1',
    <AccountEventBooking
      eventBookingId={UPCOMING_EVENT.eventBookingId}
      askPictures={PICTURES}
      askIntro={INTRO}
      token={TOKEN}
      ask={async (): Promise<AccountRead<CustomerEventBookingDetail>> => ({ kind: 'answer', answer: UPCOMING_EVENT })}
      writes={{ ...NO_WRITES, attendeeWaiver: ATTENDEE_WAIVER }}
    />
  ),
  play: async ({ canvas, canvasElement }) => {
    ATTENDEE_WAIVER.mockReset()
    ATTENDEE_WAIVER.mockResolvedValueOnce(SWITCHED_OFF).mockResolvedValue(SENT)
    const resend = await canvas.findByRole('button', { name: 'Resend waiver email' })
    await userEvent.click(resend)
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await userEvent.click(resend)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Waiver email sent to Jim')
    const [first, second] = ATTENDEE_WAIVER.mock.calls as [[string, string, string], [string, string, string]]
    await expect([first[2], second[2]]).toEqual(['attendee-2', 'attendee-2'])
    // A refusal is an answer: the press after it is a new one, with a key of its own.
    await expect(second[1]).not.toBe(first[1])
  },
}

/**
 * On a phone (1176:16239): Figma squeezes "£20.00" into two lines beside the long note (its sample slip, spec note 13);
 * here a figure is never wrapped ("£20", WQ123, leaves the note room beside the name; a longer line moves the note
 * under the name instead).
 */
export const EventUpcomingMobile: Story = {
  name: 'Event booking, Upcoming, on a phone',
  ...shown('/account/events/event-booking-1', detail(UPCOMING_EVENT), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Aufguss Session with Henry' }))
    const people = canvasElement.querySelector('[data-detail-section="people"]') as HTMLElement
    const [mine] = within(people).getAllByRole('listitem') as [HTMLElement]
    const [name, figure] = [within(mine).getByText('Your place - Member price'), within(mine).getByText('£20')]
    // One line of Copy 12, level with the name.
    await expect(Math.round(box(figure).height)).toBe(Math.round(box(name).height))
    await expect(Math.round(box(figure).top)).toBe(Math.round(box(name).top))
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Event booking, Past (1315:28218): tagged Past; Jim never signed, and where his link went; View Order alone. */
export const EventPast: Story = {
  name: 'Event booking, Past',
  ...shown('/account/events/event-booking-3', detail(PAST_EVENT)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Sunrise Yoga' })
    await expect(canvas.getByRole('link', { name: 'Back to events' })).toHaveAttribute('href', '/account/events?tab=past')
    await expect(canvas.getByText('Past')).toBeVisible()
    await expect(canvas.getByText('08:00 - Saturday 17 October - 2 people')).toBeVisible()
    await expect(canvas.getByText('(Waiver accepted)')).toBeVisible()
    await expect(canvas.getByText('(Waiver sent to jim@gmail.com)')).toBeVisible()
    await expect(within(canvasElement.querySelector('[data-booking-detail]') as HTMLElement).queryByRole('button')).toBeNull()
    await expect(canvas.getByRole('link', { name: 'View Order' })).toBeVisible()
  },
}

export const EventPastMobile: Story = {
  name: 'Event booking, Past, on a phone',
  ...shown('/account/events/event-booking-3', detail(PAST_EVENT), 'mobile'),
}

/**
 * W92fg2 (WQ218, not drawn): the event's cut-off has passed, nothing else stopping a cancel. Cancel event booking is no
 * longer there; in its note's place (16 under the buttons, as "You can cancel until …") the words say the booking can no
 * longer be cancelled online, "contact us" a link to the Contact page. Jim's waiver is still to come: that part stays.
 */
export const EventAfterCutoff: Story = {
  name: 'Event booking, after its cut-off (not drawn)',
  ...shown('/account/events/event-booking-1', detail(AFTER_CUTOFF_EVENT)),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 1, name: 'Aufguss Session with Henry' }))
    const card = canvasElement.querySelector('[data-booking-detail="event"]') as HTMLElement
    const actions = card.querySelector('[data-detail-actions]') as HTMLElement
    await expect([...actions.children].map((press) => press.textContent)).toEqual(['Add to calendar', 'View Order'])
    const note = card.querySelector('[data-detail-note]') as HTMLElement
    await expect(note).toHaveTextContent(/^The cut-off for cancelling has passed, so this booking can no longer be cancelled online\. Please contact us if you need help\.$/)
    await expect(gap(actions, note)).toBe(16)
    const contact = within(note).getByRole('link', { name: 'contact us' })
    await expect(contact).toHaveAttribute('href', '/contact')
    await expect([getComputedStyle(contact).fontSize, getComputedStyle(contact).color]).toEqual([getComputedStyle(note).fontSize, getComputedStyle(note).color])
    // W92y (WQ218): running text, a single space either side of the link ("Please contact us if"), no more.
    const room = roomBesideLink(contact)
    await expect(room.space).toBeGreaterThan(2)
    await expect([room.before, room.after]).toEqual([expect.closeTo(room.space, 0), expect.closeTo(room.space, 0)])
    await expect(canvas.getByText('(Waiting on waiver)')).toBeVisible()
  },
}

/**
 * Not drawn: an event booking once cancelled. Tagged Cancelled, under Past; what came back last under Payment. W92fg2
 * (WQ219): each place says who and what it cost, nothing of its waivers (it said "Both waivers accepted" and "Waiting on
 * waiver"); no Resend waiver email, no WaiverNote, no note under the buttons.
 */
export const EventCancelled: Story = {
  name: 'Event booking, Cancelled (not drawn)',
  ...shown('/account/events/event-booking-1', detail(JUST_CANCELLED_EVENT)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Aufguss Session with Henry' })
    await expect(canvas.getByText('Cancelled')).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Back to events' })).toHaveAttribute('href', '/account/events?tab=past')
    const section = canvasElement.querySelector('[data-detail-section="people"]') as HTMLElement
    const people = within(section)
    await expect(people.getAllByRole('listitem').map((place) => place.textContent)).toEqual(['Your place - Member price£20', 'Jim Test£25'])
    await expect(people.queryByText(/waiver|sign/i)).toBeNull()
    await expect(section.querySelector('[data-waiver-note]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: /resend/i })).toBeNull()
    const payment = within(canvasElement.querySelector('[data-detail-section="payment"]') as HTMLElement)
    await expect(payment.getByText('Added to your store credit')).toBeVisible()
    await expect(canvasElement.querySelector('[data-detail-note]')).toBeNull()
  },
}

/**
 * Not drawn: an event that cost nothing and asks no waiver. No note on the place, "£0", and its order with no way paid.
 * W92f: Cancel event booking, and a note with its cut-off alone (the event's start: no hours before it; nothing to add
 * to store credit).
 */
export const EventFree: Story = {
  name: 'Event booking, free and no waiver (not drawn)',
  ...shown('/account/events/event-booking-2', detail(FREE_EVENT)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Open Morning' })
    const people = within(canvasElement.querySelector('[data-detail-section="people"]') as HTMLElement)
    await expect(people.getByText('Your place')).toBeVisible()
    await expect(people.queryByText(/waiver/i)).toBeNull()
    await expect(people.getByText('£0')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Cancel event booking' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-detail-note]')).toHaveTextContent(/^You can cancel until 09:00 on Saturday 9 January\.$/)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 8): states that had no story

/** Not drawn: the list being read. The page's heading, the loading ring and, for a screen reader, its words. */
export const EventsLoading: Story = {
  name: 'Events, being read (not drawn) (W92z2)',
  ...shown(
    '/account/events',
    <AccountEvents initialTab="upcoming" listAddress={EVENTS_LIST} askPictures={PICTURES} token={TOKEN} ask={() => new Promise<AccountRead<CustomerEventBookingsOutput>>(() => undefined)} />
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your event bookings')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).not.toBeNull()
  },
}

/** Not drawn: no answer for the list. The words, read out as they come, and Try again, which asks again. */
export const EventsFault: Story = {
  name: 'Events, no answer (not drawn) (W92z2)',
  ...shown('/account/events', null),
  render: (args) => {
    let asked = 0
    const ask = async (): Promise<AccountRead<CustomerEventBookingsOutput>> => (asked++ === 0 ? { kind: 'fault' } : { kind: 'answer', answer: SAMPLE_EVENT_BOOKINGS })
    return (
      <AccountContext value={ACCOUNT}>
        <main className="flex min-h-dvh flex-col">
          <AccountShell {...args}>
            <AccountEvents initialTab="upcoming" listAddress={EVENTS_LIST} askPictures={PICTURES} token={TOKEN} ask={ask} />
          </AccountShell>
        </main>
      </AccountContext>
    )
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent('We couldn’t load this just now. Please try again.')
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(await canvas.findByRole('radio', { name: 'Upcoming (2)' })).toBeChecked()
  },
}

/** Not drawn: an event booking's page being read. */
export const EventBookingLoading: Story = {
  name: 'Event booking, being read (not drawn) (W92z2)',
  ...shown(
    '/account/events/event-booking-1',
    <AccountEventBooking eventBookingId="event-booking-1" askPictures={PICTURES} askIntro={INTRO} token={TOKEN} ask={() => new Promise<AccountRead<CustomerEventBookingDetail>>(() => undefined)} />
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Loading your event booking')).toBeInTheDocument()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvasElement.querySelector('[data-account-read="loading"]')).not.toBeNull()
  },
}

/** Not drawn: an event booking that isn't this customer's (or isn't there): the Worker's words, and the way back. */
export const EventBookingNotFound: Story = {
  name: 'Event booking, not found (not drawn) (W92z2)',
  ...shown(
    '/account/events/event-booking-9',
    <AccountEventBooking eventBookingId="event-booking-9" askPictures={PICTURES} askIntro={INTRO} token={TOKEN} ask={async () => ({ kind: 'not_found', message: 'We couldn’t find that event booking.' })} />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t find that event booking.')).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Back to events' })).toHaveAttribute('href', '/account/events')
  },
}

/** Not drawn: no answer for an event booking's page. The words, read out as they come, and Try again. */
export const EventBookingFault: Story = {
  name: 'Event booking, no answer (not drawn) (W92z2)',
  ...shown(
    '/account/events/event-booking-1',
    <AccountEventBooking eventBookingId="event-booking-1" askPictures={PICTURES} askIntro={INTRO} token={TOKEN} ask={async () => ({ kind: 'fault' })} />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent('We couldn’t load this just now. Please try again.')
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}
