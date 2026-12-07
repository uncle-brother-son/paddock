import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor, within } from 'storybook/test'

import { PAST_BOOKING, PAST_EVENT, SAMPLE_ACCOUNT_PICTURES, SAMPLE_INTROS, UPCOMING_BOOKING, UPCOMING_EVENT } from '@/components/account/sample-bookings'
import { ButtonLabel, SecondaryButton, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { bookingDetail, eventBookingDetail, type BookingDetailView } from '@/lib/account/bookings'

import { BookingDetailCard } from './BookingDetailCard'

// W92a: Figma "BookingDetailCard" (04 Components, 1175:14282), each Type and State at Device=desktop (the component's
// 924px) and Device=mobile (a phone's 358px), in Light as the account's pages draw it. The card answers to its own
// width. Batch 1 draws what is read: the waiver note, Add Guest, Add Add-on, Move, Cancel and the cut-off note are
// their own slices' (W92a scope), so an upcoming card is shorter than Figma's by those.

const WIDTHS = { desktop: 'w-[924px]', mobile: 'w-[358px]' } as const

const meta = {
  title: 'Components/Cards/BookingDetailCard',
  component: BookingDetailCard,
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof BookingDetailCard>

export default meta
type Story = StoryObj<typeof meta>

/** The buttons the page gives the card: Add to calendar (upcoming) and View Order. */
const buttons = (view: BookingDetailView) => (
  <>
    {view.calendar ? <SecondaryButton>Add to calendar</SecondaryButton> : null}
    {view.order ? (
      <a href={view.order} className={SMALL_SECONDARY_LINK}>
        <ButtonLabel>View Order</ButtonLabel>
      </a>
    ) : null}
  </>
)

const drawn = (view: BookingDetailView, device: keyof typeof WIDTHS) => ({
  args: { view, actions: buttons(view), picture: view.pictureOf?.kind === 'event' ? (SAMPLE_ACCOUNT_PICTURES.events[view.pictureOf.id]?.picture ?? SAMPLE_ACCOUNT_PICTURES.events['event-aufguss']?.picture ?? null) : null },
  globals: { theme: 'light', viewport: { value: device, isRotated: false } },
  render: (args: NonNullable<Story['args']>) => (
    <div className={`${WIDTHS[device]} max-w-full`}>
      <BookingDetailCard {...args} />
    </div>
  ),
})

const BOOKING_UPCOMING = bookingDetail(UPCOMING_BOOKING)
const BOOKING_PAST = bookingDetail(PAST_BOOKING)
const EVENT_UPCOMING = eventBookingDetail(UPCOMING_EVENT, SAMPLE_INTROS['event-aufguss'] ?? null)
const EVENT_PAST = eventBookingDetail(PAST_EVENT, SAMPLE_INTROS['event-sunrise'] ?? null)

const box = (element: Element): DOMRect => element.getBoundingClientRect()

/**
 * The card's spacing, box to box, once its font is in: the picture 16 from the top and the left; the title 16 from the
 * top; the Overview 16 from the picture; then the sections and the buttons, 32 apart (desktop: the first 32 under the
 * Overview, beside the picture; a phone: 16 under the picture and the Overview); 16 under the buttons. Figma's totals
 * (388, 440, 322, 367) count a line of capitals as 9 where the browser draws about 8.5, so they are not compared.
 */
const spacing = async (canvasElement: HTMLElement): Promise<number[]> => {
  const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
  const title = card.querySelector('h1') as HTMLElement
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(title))).toBe(true))
  const picture = card.querySelector('[data-purchase-picture]') as HTMLElement
  const overview = card.querySelector('[data-detail-overview]') as HTMLElement
  const blocks = [...card.querySelectorAll('[data-detail-section]'), card.querySelector('[data-detail-actions]')] as HTMLElement[]
  const [first, last] = [blocks[0] as HTMLElement, blocks[blocks.length - 1] as HTMLElement]
  const beside = Math.round(box(first).left - box(card).left) === 128
  return [
    Math.round(box(picture).top - box(card).top),
    Math.round(box(picture).left - box(card).left),
    Math.round(box(title).top - box(card).top),
    Math.round(box(overview).left - box(picture).right),
    beside ? Math.round(box(first).top - box(overview).bottom) : Math.round(box(first).top - Math.max(box(picture).bottom, box(overview).bottom)),
    ...blocks.slice(1).map((block, index) => Math.round(box(block).top - box(blocks[index] as HTMLElement).bottom)),
    Math.round(box(card).bottom - box(last).bottom),
  ]
}

/** On a phone the sections are the card's whole width, 16 in from its left. */
const sectionsIn = (canvasElement: HTMLElement): number => {
  const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
  return Math.round(box(card.querySelector('[data-detail-section]') as HTMLElement).left - box(card).left)
}

export const BookingUpcomingDesktop: Story = {
  name: 'Type=booking, State=upcoming, Device=desktop',
  ...drawn(BOOKING_UPCOMING, 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 32, 32, 32, 32, 16])
    await expect(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })).toBeVisible()
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Who’s coming', 'Add-ons', 'Payment'])
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    // A heading 16 over its rows, the rows 8 apart.
    const people = within(card.querySelector('[data-detail-section="people"]') as HTMLElement)
    const [mine, jim] = people.getAllByRole('listitem') as [HTMLElement, HTMLElement]
    await expect(Math.round(box(mine).top - box(people.getByRole('heading')).bottom)).toBe(16)
    await expect(Math.round(box(jim).top - box(mine).bottom)).toBe(8)
    // The buttons keep their own widths, 8 apart in a row.
    const [calendar, order] = [canvas.getByRole('button', { name: 'Add to calendar' }), canvas.getByRole('link', { name: 'View Order' })]
    await expect(Math.round(box(order).left - box(calendar).right)).toBe(8)
    await expect(Math.round(box(calendar).width)).toBe(181)
    await expect(Math.round(box(order).width)).toBe(142)
  },
}

/** The buttons the card's whole width (326), one to a line, 8 apart. */
export const BookingUpcomingMobile: Story = {
  name: 'Type=booking, State=upcoming, Device=mobile',
  ...drawn(BOOKING_UPCOMING, 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 32, 32, 32, 16])
    await expect(sectionsIn(canvasElement)).toBe(16)
    const [calendar, order] = [canvas.getByRole('button', { name: 'Add to calendar' }), canvas.getByRole('link', { name: 'View Order' })]
    await expect([Math.round(box(calendar).width), Math.round(box(order).width), Math.round(box(order).top - box(calendar).bottom)]).toEqual([326, 326, 8])
  },
}

/** Figma's 924 by 388: the Overview, Who's coming, Add-ons, Payment and View Order, 32 apart. */
export const BookingPastDesktop: Story = {
  name: 'Type=booking, State=past, Device=desktop',
  ...drawn(BOOKING_PAST, 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 32, 32, 32, 32, 16])
    await expect(canvas.queryByRole('button')).toBeNull()
  },
}

/** Figma's 358 by 440: the line of when in two lines and the arrival words in four, beside the picture. */
export const BookingPastMobile: Story = {
  name: 'Type=booking, State=past, Device=mobile',
  ...drawn(BOOKING_PAST, 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 32, 32, 32, 16])
    // One button, the card's whole width less its 16px each side.
    await expect(Math.round(box(canvas.getByRole('link', { name: 'View Order' })).width)).toBe(326)
  },
}

export const EventUpcomingDesktop: Story = {
  name: 'Type=event, State=upcoming, Device=desktop',
  ...drawn(EVENT_UPCOMING, 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 32, 32, 32, 16])
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Who’s coming', 'Payment'])
    await expect(canvas.getByText(/^A guided Aufguss with Henry/)).toBeVisible()
  },
}

export const EventUpcomingMobile: Story = {
  name: 'Type=event, State=upcoming, Device=mobile',
  ...drawn(EVENT_UPCOMING, 'mobile'),
  play: async ({ canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 32, 32, 16])
    await expect(sectionsIn(canvasElement)).toBe(16)
  },
}

/** Figma's 924 by 322: the Overview, Who's coming, Payment and View Order. */
export const EventPastDesktop: Story = {
  name: 'Type=event, State=past, Device=desktop',
  ...drawn(EVENT_PAST, 'desktop'),
  play: async ({ canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 32, 32, 32, 16])
  },
}

/** Figma's 358 by 367: the Overview shorter than the picture, so the sections start 16 under the picture. */
export const EventPastMobile: Story = {
  name: 'Type=event, State=past, Device=mobile',
  ...drawn(EVENT_PAST, 'mobile'),
  play: async ({ canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16, 16, 32, 32, 16])
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    await expect(Math.round(box(card.querySelector('[data-detail-section]') as HTMLElement).top - box(card.querySelector('[data-purchase-picture]') as HTMLElement).bottom)).toBe(16)
  },
}
