import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, within } from 'storybook/test'

import type { WaiverBooking } from '@/lib/waiver/view'

import { WaiverBookingDetails, WaiverSummary } from './WaiverSummary'

// W90c: Figma "WaiverSummary" (05 Modules > Waiver, 1031:11761), each variant under Figma's name, in Dark at a phone's
// width as the pages use it (the set itself is drawn in Light, 373 wide), and the booking's own layout, which the
// desktop pages' card shares ("BookingCard", 1031:9462).

const BOOKING: WaiverBooking = {
  title: 'Contrast Therapy',
  when: '08:00 - Thursday 12 November',
  note: '60 min - Public - Booked by Bob Test',
  calendar: { uid: 'booking-7c1f@thepaddockwellness.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00' },
}

const meta = {
  title: 'Modules/Waiver/WaiverSummary',
  component: WaiverSummary,
  parameters: { padded: false, layout: 'fullscreen' },
  globals: { theme: 'dark', viewport: { value: 'mobile', isRotated: false } },
  args: { booking: BOOKING, open: false, onToggle: fn(), onAddToCalendar: fn() },
} satisfies Meta<typeof WaiverSummary>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()

/** Open=no (1031:11762): "YOUR BOOKING" and the chevron, 24px above and below, 16px in, on Surface/Card with no corners. */
export const Closed: Story = {
  name: 'Open=no',
  play: async ({ canvas, canvasElement, args }) => {
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    const toggle = canvas.getByRole('button', { name: 'Your booking' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect([Math.round(box(bar).width), getComputedStyle(bar).borderRadius]).toEqual([390, '0px'])
    await expect([Math.round(box(toggle).top - box(bar).top), Math.round(box(bar).bottom - box(toggle).bottom), Math.round(box(toggle).left)]).toEqual([24, 24, 16])
    // The chevron at the right edge, 16px in.
    const chevron = toggle.querySelector('svg') as SVGElement
    await expect(Math.round(box(bar).right - box(chevron).right)).toBe(16)
    // Nothing of the booking is shown, or reached by the keyboard, while it is closed.
    await expect(canvas.queryByText('Contrast Therapy')).toBeNull()
    // The whole bar is the press: a point just inside each end of it is the button's.
    const at = (x: number, y: number) => document.elementFromPoint(x, y)
    await expect([at(box(bar).left + 2, box(bar).top + 2), at(box(bar).right - 2, box(bar).bottom - 2)].map((element) => element !== null && toggle.contains(element))).toEqual([true, true])
    await userEvent.click(toggle)
    await expect(args.onToggle).toHaveBeenCalledTimes(1)
  },
}

/** Open=yes (1031:11769): the chevron turned up and the booking 24px under the words: its name, when it is, the note, the address and Add to calendar. */
export const Open: Story = {
  name: 'Open=yes',
  args: { open: true },
  play: async ({ canvas, canvasElement, args }) => {
    const toggle = canvas.getByRole('button', { name: 'Your booking' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const details = canvasElement.querySelector('[data-waiver-booking]') as HTMLElement
    await expect(Math.round(box(details).top - box(toggle).bottom)).toBe(24)
    // The picture box, 48 by 60, with the words 16px from it.
    const picture = details.firstElementChild as HTMLElement
    await expect([Math.round(box(picture).width), Math.round(box(picture).height), Math.round(box(picture).left)]).toEqual([48, 60, 16])
    const title = within(details).getByText('Contrast Therapy')
    await expect(Math.round(box(title).left - box(picture).right)).toBe(16)
    await expect(within(details).getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(within(details).getByText('60 min - Public - Booked by Bob Test')).toBeVisible()
    await expect(within(details).getByRole('link', { name: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW' })).toBeVisible()
    await userEvent.click(within(details).getByRole('button', { name: 'Add to calendar' }))
    await expect(args.onAddToCalendar).toHaveBeenCalledTimes(1)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

function Pressed() {
  const [open, setOpen] = useState(false)
  return <WaiverSummary booking={BOOKING} open={open} onToggle={() => setOpen((now) => !now)} onAddToCalendar={() => {}} />
}

/** As Figma's prototype: a press opens it in place, and another closes it. */
export const PressedOpen: Story = {
  name: 'Open=no, pressed: Open=yes',
  render: () => <Pressed />,
  play: async ({ canvas }) => {
    const toggle = canvas.getByRole('button', { name: 'Your booking' })
    await userEvent.click(toggle)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(canvas.getByText('Contrast Therapy')).toBeVisible()
    await userEvent.click(toggle)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(canvas.queryByText('Contrast Therapy')).toBeNull()
  },
}

/** The desktop pages' card (1031:9462): the same booking on Surface/Card with 4px corners and 16px all round, 458px wide in Figma. */
export const DesktopCard: Story = {
  name: 'The booking as the desktop card holds it',
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  render: (args) => (
    <div className="max-w-[464px] p-16">
      <div data-card="" className="rounded-s bg-surface-card p-16">
        <WaiverBookingDetails booking={args.booking} onAddToCalendar={args.onAddToCalendar} />
      </div>
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const card = canvasElement.querySelector('[data-card]') as HTMLElement
    await expect(getComputedStyle(card).borderRadius).toBe('4px')
    const add = canvas.getByRole('button', { name: 'Add to calendar' })
    // The small button hugs its words (Figma: 181 by 33).
    await expect(box(add).width).toBeLessThan(200)
    await expect(Math.round(box(add).height)).toBe(33)
  },
}

/** An event with no date yet: no line for when, and no Add to calendar. */
export const NoDate: Story = {
  name: 'With no date: no when, no Add to calendar',
  args: { open: true, booking: { title: 'Aufguss Session with Henry', when: null, note: 'Booked by Bob Test', calendar: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Booked by Bob Test')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Add to calendar' })).toBeNull()
  },
}
