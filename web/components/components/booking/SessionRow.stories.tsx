import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import type { PrivateSession, PublicSession } from '@/lib/book/api'
import { CHOOSE_PEOPLE } from '@/lib/book/book'

import { samplePrivate, samplePublic, SAMPLE_TODAY } from '@/components/modules/booking/sample-book'
import { fontOf, painted } from '@/components/ui/story-kit'
import { SessionRow, SessionRowLoading } from './SessionRow'

type KeptProps = {
  session: PublicSession | PrivateSession
  loading?: boolean
  /** How many people the stepper starts on. */
  start?: number
  /** Book was pressed with nobody chosen. */
  prompted?: boolean
  onBook?: () => void
}

/** A row with its stepper kept, in a list as the panel holds it; `loading` draws the loading row in its place. */
function Kept({ session, loading = false, start = 1, prompted = false, onBook = () => undefined }: KeptProps) {
  const [people, setPeople] = useState(start)
  return (
    // The sessions column in Figma's 1440 window: 13 of the panel's columns (W120: 733, the panel being 24px inside it).
    <ul className="max-w-[733px]">{loading ? <SessionRowLoading /> : <SessionRow session={session} people={people} onPeople={setPeople} onBook={onBook} prompted={prompted} />}</ul>
  )
}

const meta = {
  title: 'Components/Booking/SessionRow',
  component: Kept,
  args: { session: samplePublic(SAMPLE_TODAY, '08:00') },
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof Kept>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
const rowIn = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-book="session"]') as HTMLElement
const MOBILE = { theme: 'dark', viewport: { value: 'mobile', isRotated: false } }
/** A height Figma gives with each line of capitals counted as 9px: here a line is a little under 9, so a few lines come to a pixel or two less. */
const near = (height: number, figma: number, lines: number) => height <= figma + 0.5 && height >= figma - lines

/**
 * Figma "SessionRow", State=Non Member, Device=desktop (784:5620): Surface/Card, 16px inside, 65px tall: the time
 * over its length, the service over its band, the price over the spots left, then the stepper and Book, 8px apart,
 * each 33px tall. W120 (WQ416): the three columns are 82, 245 and 163, sharing what the stepper and Book leave as 1 : 3 : 2
 * (Figma's are 100, what is left, and 160). W93a (WQ235): the price's has 24px inside its left edge.
 */
export const NonMember: Story = {
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    // Book is as wide as its word, so the columns are measured in the site's own font.
    await document.fonts.ready
    await waitFor(() => expect(document.fonts.check(fontOf(row.querySelector('p')!))).toBe(true))
    await expect(round(box(row).height, box(row).width)).toEqual([65, 733])
    await expect([getComputedStyle(row).paddingLeft, getComputedStyle(row).borderRadius]).toEqual(['16px', '4px'])
    const [time, length, service, band, price, spots] = [...row.querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect([time, length, service, band, price, spots].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Off-Peak', '£15', '3 Spots Left'])
    await expect([getComputedStyle(time).textTransform, getComputedStyle(time).fontWeight, getComputedStyle(length).fontWeight, getComputedStyle(length).fontSize]).toEqual(['uppercase', '500', '400', '12px'])
    await expect(round(box(length).top - box(time).bottom, box(spots).left - box(price).left)).toEqual([8, 0])
    await expect(box(service).left - box(time).left).toBeCloseTo(81.7, 0)
    const stepper = canvas.getByRole('group', { name: 'Number of people, 08:00' })
    const book = canvas.getByRole('button', { name: 'Book 08:00' })
    await expect(round(box(book).left - box(stepper).right, box(stepper).height, box(book).height, box(row).right - box(book).right)).toEqual([8, 33, 33, 16])
    const columns = [time, service, price].map((words) => words.parentElement as HTMLElement) as [HTMLElement, HTMLElement, HTMLElement]
    await expect(round(...columns.map((column) => box(column).width))).toEqual([82, 245, 163])
    await expect([getComputedStyle(columns[2]).paddingLeft, Math.round(box(stepper).left - box(columns[2]).right)]).toEqual(['24px', 0])
    // With one person chosen Book is the normal button (W120).
    await expect([getComputedStyle(book).backgroundColor, getComputedStyle(book).color, book.getAttribute('aria-disabled')]).toEqual([painted(row, 'bg-surface-secondary'), painted(row, 'text-text-secondary', 'color'), 'false'])
    // Up to the most the session allows (3 spots left), where plus is dimmed and does nothing; from 1 the minus goes to 0 (W111).
    const [fewer, more] = [canvas.getByRole('button', { name: 'One fewer' }), canvas.getByRole('button', { name: 'One more' })]
    await expect(fewer).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(more)
    await userEvent.click(more)
    await expect(canvas.getByRole('status')).toHaveTextContent('3')
    await expect(more).toHaveAttribute('aria-disabled', 'true')
    await expect(fewer).toHaveAttribute('aria-disabled', 'false')
  },
}

/**
 * W111 (WQ364): State=pre-selected (2295:36411), as a row starts: the stepper on 0 with its minus dimmed, the price one
 * person's ("£15 per person"). W120 (WQ409): Book has the look of a disabled button and says so, but is not `disabled`:
 * it can be reached and pressed, and then the row asks for the number. At 1 the row is State=Non Member, as drawn.
 */
export const PreSelected: Story = {
  args: { start: 0, onBook: fn() },
  play: async ({ args, canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect([...row.querySelectorAll('p')].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Off-Peak', '£15 per person', '3 Spots Left'])
    await expect(round(box(row).height, box(row).width)).toEqual([65, 733])
    const number = canvas.getByRole('status')
    await expect(number).toHaveTextContent('0')
    const [fewer, more] = [canvas.getByRole('button', { name: 'One fewer' }), canvas.getByRole('button', { name: 'One more' })]
    await expect(fewer).toHaveAttribute('aria-disabled', 'true')
    const book = canvas.getByRole('button', { name: 'Book 08:00' })
    const look = () => [getComputedStyle(book).backgroundColor, getComputedStyle(book).color, book.getAttribute('aria-disabled')]
    const off = [painted(row, 'bg-surface-card-disabled'), painted(row, 'text-text-muted-primary', 'color'), 'true']
    const normal = [painted(row, 'bg-surface-secondary'), painted(row, 'text-text-secondary', 'color'), 'false']
    await expect(look()).toEqual(off)
    // Pressable all the same, by mouse and by keyboard: never the HTML attribute.
    await expect(book).toBeEnabled()
    await expect(canvas.queryByRole('alert')).toBeNull()
    await userEvent.click(book)
    await expect(args.onBook).toHaveBeenCalledTimes(1)
    book.focus()
    await expect(book).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(args.onBook).toHaveBeenCalledTimes(2)
    await userEvent.click(more)
    await expect(number).toHaveTextContent('1')
    await expect(look()).toEqual(normal)
    await expect([...row.querySelectorAll('p')].map((words) => words.textContent)[4]).toBe('£15')
    // And back down to 0, which is the least.
    await userEvent.click(fewer)
    await expect(number).toHaveTextContent('0')
    await expect(fewer).toHaveAttribute('aria-disabled', 'true')
    await expect(look()).toEqual(off)
  },
}

/** W111 (WQ364): the same on a phone (2295:36433), 165px tall. */
export const PreSelectedMobile: Story = {
  args: { start: 0 },
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect(near(box(row).height, 165, 4)).toBe(true)
    await expect([...row.querySelectorAll('p')].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Off-Peak', '£15 per person', '3 Spots Left'])
    await expect(canvas.getByRole('status')).toHaveTextContent('0')
  },
}

/**
 * W111 (WQ364): Book pressed with nobody chosen, as a product's sizes ask to be picked (SizeField): the words in Copy 12
 * and Text/Error, 8px under the stepper and Book, which keep their place on one line; the stepper on Surface/Card Error.
 */
export const Prompted: Story = {
  args: { start: 0, prompted: true },
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    const words = canvas.getByRole('alert')
    const stepper = canvas.getByRole('group', { name: 'Number of people, 08:00' })
    const book = canvas.getByRole('button', { name: 'Book 08:00' })
    await expect(words).toHaveTextContent(CHOOSE_PEOPLE)
    await expect([getComputedStyle(words).fontSize, getComputedStyle(words).color]).toEqual(['12px', painted(row, 'text-text-error', 'color')])
    await expect(getComputedStyle(stepper).backgroundColor).toBe(painted(row, 'bg-surface-card-error'))
    await expect(round(box(words).top - box(stepper).bottom, box(words).left - box(stepper).left, box(book).left - box(stepper).right, box(book).top - box(stepper).top, box(row).right - box(book).right)).toEqual([8, 0, 8, 0, 16])
    await expect(linesOf(words)).toBe(1)
    await userEvent.click(canvas.getByRole('button', { name: 'One more' }))
    await expect(canvas.queryByRole('alert')).toBeNull()
    await expect(getComputedStyle(stepper).backgroundColor).toBe(painted(row, 'bg-surface-card'))
    await expect(Math.round(box(row).height)).toBe(65)
    // Shown again, as it looks when pressed.
    await userEvent.click(canvas.getByRole('button', { name: 'One fewer' }))
  },
}

/** W111 (WQ364): the same on a phone: the words between the stepper and Book, 8px from each. */
export const PromptedMobile: Story = {
  args: { start: 0, prompted: true },
  globals: MOBILE,
  play: async ({ canvas }) => {
    const words = canvas.getByRole('alert')
    const stepper = canvas.getByRole('group', { name: 'Number of people, 08:00' })
    const book = canvas.getByRole('button', { name: 'Book 08:00' })
    await expect(round(box(words).top - box(stepper).bottom, box(book).top - box(words).bottom, box(words).left - box(stepper).left)).toEqual([8, 8, 0])
  },
}

/** W111 (WQ364): a private session with nobody chosen: its smallest group's price, for the group. */
export const PrivatePreSelected: Story = {
  args: { session: samplePrivate(SAMPLE_TODAY, '08:00', 60), start: 0 },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('0')
    await expect([...rowIn(canvasElement).querySelectorAll('p')].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Private - Off-Peak', '£105', '1-6 People'])
  },
}

/**
 * A private session (1174:13247): "Private - Off-Peak" under the service, and the group's price. W115 (WQ390): under it,
 * the people chosen: at 1, "£105" over "1 Person".
 */
export const Private: Story = {
  args: { session: samplePrivate(SAMPLE_TODAY, '08:00', 60) },
  play: async ({ canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect([...row.querySelectorAll('p')].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Private - Off-Peak', '£105', '1 Person'])
    await expect(Math.round(box(row).height)).toBe(65)
  },
}

/** The price and the words under it. */
const priceWords = (canvasElement: HTMLElement) => [...rowIn(canvasElement).querySelectorAll('p')].slice(4, 6).map((words) => words.textContent)

/** Presses plus until the stepper is on `to`, and reads the price and the words under it there. */
async function pressedTo(canvas: ReturnType<typeof within>, canvasElement: HTMLElement, to: number) {
  const number = canvas.getByRole('status')
  const more = canvas.getByRole('button', { name: 'One more' })
  while (Number(number.textContent) < to) await userEvent.click(more)
  await expect(number).toHaveTextContent(String(to))
  return priceWords(canvasElement)
}

/**
 * W115 (WQ390, the client): a private session's line under the price counts the people chosen: its group with nobody
 * chosen ("1-6 People"), then "1 Person", "2 People" … "6 People" under the 1-6 price, and "7 People" under the next
 * group's. Only the price is said to a screen reader as it changes: the stepper already says the number.
 */
export const PrivateCounts: Story = {
  name: 'Private: the people chosen (W115)',
  args: { session: samplePrivate(SAMPLE_TODAY, '08:00', 60), start: 0 },
  play: async ({ canvas, canvasElement }) => {
    await expect(priceWords(canvasElement)).toEqual(['£105', '1-6 People'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£105', '1 Person'])
    await expect(await pressedTo(canvas, canvasElement, 2)).toEqual(['£105', '2 People'])
    await expect(await pressedTo(canvas, canvasElement, 6)).toEqual(['£105', '6 People'])
    await expect(await pressedTo(canvas, canvasElement, 7)).toEqual(['£120', '7 People'])
    await expect(await pressedTo(canvas, canvasElement, 8)).toEqual(['£135', '8 People'])
    const [, , , , price, line] = [...rowIn(canvasElement).querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect([price.getAttribute('aria-live'), line.closest('[aria-live]')]).toEqual(['polite', null])
    // Back to 0: the group again.
    while (canvas.getByRole('status').textContent !== '0') await userEvent.click(canvas.getByRole('button', { name: 'One fewer' }))
    await expect(priceWords(canvasElement)).toEqual(['£105', '1-6 People'])
    await expect(Math.round(box(rowIn(canvasElement)).height)).toBe(65)
  },
}

/** W115: the same for a 120-minute private session (its own prices: £210 for 1 to 6, £240 for 7). */
export const PrivateCountsOneTwenty: Story = {
  name: 'Private 120 min: the people chosen (W115)',
  args: { session: samplePrivate(SAMPLE_TODAY, '08:00', 120), start: 0 },
  play: async ({ canvas, canvasElement }) => {
    await expect(priceWords(canvasElement)).toEqual(['£210', '1-6 People'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£210', '1 Person'])
    await expect(await pressedTo(canvas, canvasElement, 2)).toEqual(['£210', '2 People'])
    await expect(await pressedTo(canvas, canvasElement, 6)).toEqual(['£210', '6 People'])
    await expect(await pressedTo(canvas, canvasElement, 7)).toEqual(['£240', '7 People'])
  },
}

/** W115: on a phone, the words on their line beside the price, the row as tall as before. */
export const PrivateCountsMobile: Story = {
  name: 'Private on a phone: the people chosen (W115)',
  args: { session: samplePrivate(SAMPLE_TODAY, '08:00', 60), start: 0 },
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect(priceWords(canvasElement)).toEqual(['£105', '1-6 People'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£105', '1 Person'])
    await expect(await pressedTo(canvas, canvasElement, 2)).toEqual(['£105', '2 People'])
    await expect(await pressedTo(canvas, canvasElement, 6)).toEqual(['£105', '6 People'])
    await expect(await pressedTo(canvas, canvasElement, 7)).toEqual(['£120', '7 People'])
    await expect(near(box(row).height, 165, 4)).toBe(true)
  },
}

/**
 * W115 (WQ390, Wayne): a public session's price goes up with the people chosen: "£15 per person" with nobody chosen,
 * then the total, "£15" for 1 and "£45" for 3, over the spots left. Off-Peak, at £15. The price is said to a screen
 * reader as it changes (W115 follow-up: "£45", once a press); the spots left are not, as they don't change.
 */
export const PublicTotals: Story = {
  name: 'Public Off-Peak: the total for the people chosen (W115)',
  args: { start: 0 },
  play: async ({ canvas, canvasElement }) => {
    const [, , , , price, spots] = [...rowIn(canvasElement).querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect([price.getAttribute('aria-live'), spots.closest('[aria-live]')]).toEqual(['polite', null])
    await expect(priceWords(canvasElement)).toEqual(['£15 per person', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£15', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 3)).toEqual(['£45', '3 Spots Left'])
    // The same element throughout, so a screen reader that heard it from the start hears each new total.
    await expect(rowIn(canvasElement).querySelectorAll('p')[4]).toBe(price)
    await expect(Math.round(box(rowIn(canvasElement)).height)).toBe(65)
  },
}

/** W115: a Peak session at its own price, £17.50: "£17.50 per person", "£17.50", "£52.50". */
export const PublicTotalsPeak: Story = {
  name: 'Public Peak: the total for the people chosen (W115)',
  args: { session: samplePublic(SAMPLE_TODAY, '17:00', { band: 'Peak', price: '17.50' }), start: 0 },
  play: async ({ canvas, canvasElement }) => {
    await expect([...rowIn(canvasElement).querySelectorAll('p')][3]?.textContent).toBe('Peak')
    await expect(priceWords(canvasElement)).toEqual(['£17.50 per person', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£17.50', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 3)).toEqual(['£52.50', '3 Spots Left'])
  },
}

/** W115: the same on a phone. */
export const PublicTotalsMobile: Story = {
  name: 'Public on a phone: the total for the people chosen (W115)',
  args: { start: 0 },
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    await expect(priceWords(canvasElement)).toEqual(['£15 per person', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 1)).toEqual(['£15', '3 Spots Left'])
    await expect(await pressedTo(canvas, canvasElement, 3)).toEqual(['£45', '3 Spots Left'])
    await expect(near(box(rowIn(canvasElement)).height, 165, 4)).toBe(true)
  },
}

/** State=Full (1180:19887): Surface/Card Disabled, "Fully booked", and a disabled "Full" at the right in the buttons' place. */
export const Full: Story = {
  args: { session: samplePublic(SAMPLE_TODAY, '08:00', { state: 'full', spotsLeft: 0, mostPeople: 0 }) },
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect([...row.querySelectorAll('p')].map((words) => words.textContent)).toEqual(['08:00', '60 min', 'Contrast Therapy', 'Off-Peak', '£15 per person', 'Fully booked'])
    const full = canvas.getByRole('button', { name: 'Full' })
    await expect(full).toBeDisabled()
    await expect(round(box(row).height, box(full).height, box(row).right - box(full).right)).toEqual([65, 33, 16])
    await expect(canvas.queryByRole('button', { name: /Book/ })).toBeNull()
  },
}

/** State=Loading (1180:19912): Surface/Card Disabled with a bar for each of the row's words and one for its buttons; nothing to a screen reader. */
export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect([row.closest('li')?.getAttribute('aria-hidden'), Math.round(box(row).height)]).toEqual(['true', 65])
    const bars = [...row.querySelectorAll('p')]
    await expect(bars).toHaveLength(6)
    // Each bar is as tall as its words' capitals (Figma: 9px), with 2px corners.
    for (const bar of bars) await expect([Math.round(box(bar).height), getComputedStyle(bar).borderRadius]).toEqual([9, '2px'])
    await expect(within(row).queryByRole('button')).toBeNull()
  },
}

/**
 * Device=mobile (1176:17313): 165px tall: three lines of words, 8px apart, the first of each taking the room and the
 * second at the right; 16px beneath, the stepper and Book, 8px apart, each the row's whole width.
 */
export const NonMemberMobile: Story = {
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    await expect(near(box(row).height, 165, 4)).toBe(true)
    const [time, length, service] = [...row.querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement]
    await expect(round(box(time).left - box(row).left, box(row).right - box(length).right, box(service).top - box(time).bottom)).toEqual([16, 16, 8])
    const stepper = canvas.getByRole('group', { name: 'Number of people, 08:00' })
    const book = canvas.getByRole('button', { name: 'Book 08:00' })
    const inside = box(row).width - 32
    await expect(round(box(stepper).width, box(book).width, box(book).top - box(stepper).bottom, box(stepper).height, box(book).height)).toEqual(round(inside, inside, 8, 33, 33))
  },
}

/** State=Full, Device=mobile (1180:19941): 124px tall, with "Full" the row's whole width. */
export const FullMobile: Story = {
  args: Full.args,
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const row = rowIn(canvasElement)
    const full = canvas.getByRole('button', { name: 'Full' })
    await expect(Math.round(box(full).width)).toBe(Math.round(box(row).width - 32))
    await expect(near(box(row).height, 124, 4)).toBe(true)
  },
}

/** State=Loading, Device=mobile (1180:19967): 124px tall, three lines of bars and one bar for the buttons. */
export const LoadingMobile: Story = {
  args: { loading: true },
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    await expect(near(box(rowIn(canvasElement)).height, 124, 4)).toBe(true)
  },
}

/** A row in a list of the width given: what the panel's sessions column is in some window (W120: 646px at 1280, 733 at 1440). */
function InRoom({ width, session }: { width: number; session: PublicSession | PrivateSession }) {
  const [people, setPeople] = useState(1)
  return (
    <ul style={{ width }}>
      <SessionRow session={session} people={people} onPeople={setPeople} onBook={() => undefined} />
    </ul>
  )
}

/** The five kinds of row a list can hold, one under the other as the panel has them. */
function EveryKind({ width }: { width: number }) {
  return (
    <ul style={{ width }} className="flex flex-col gap-12">
      <SessionRow session={samplePublic(SAMPLE_TODAY, '08:00', { band: 'Peak', price: '17.50' })} people={0} onPeople={() => undefined} onBook={() => undefined} />
      <SessionRow session={samplePublic(SAMPLE_TODAY, '09:15', { service: 'Sauna & Ice Evening' })} people={3} onPeople={() => undefined} onBook={() => undefined} />
      <SessionRow session={samplePrivate(SAMPLE_TODAY, '10:30', 120, { service: 'Contrast Therapy - Private 120 min' })} people={7} onPeople={() => undefined} onBook={() => undefined} />
      <SessionRow session={samplePublic(SAMPLE_TODAY, '11:45', { state: 'full', spotsLeft: 0, mostPeople: 0 })} people={0} onPeople={() => undefined} onBook={() => undefined} />
      <SessionRowLoading />
    </ul>
  )
}

/**
 * W120 (WQ416): the time, the service and the price share what the stepper and Book leave as 1 : 3 : 2, and every row's
 * columns start at the same places, whatever is in it: a Peak price for one person, a long name, a private session, a full
 * one, one still loading. At 733px (Figma's 1440 window) they are 82, 245 and 163, and the club's longest name,
 * "Contrast Therapy - Private 120 min", is on one line. At 646px, the narrowest a one-line row is (a window of 1280), they are
 * 64, 192 and 148 (the price's least): that name takes two lines, and the time and length, "Contrast Therapy" and "£17.50
 * per person" are still on a line each.
 */
export const ColumnsLineUp: Story = {
  name: 'Columns 1 : 3 : 2, in line across every kind of row (W120)',
  render: () => (
    <div className="flex flex-col gap-32">
      <EveryKind width={733} />
      <EveryKind width={646} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const read = [...canvasElement.querySelectorAll('ul')].map((list) =>
      [...list.querySelectorAll<HTMLElement>('[data-book="session"]')].map((row) => {
        const words = [...row.querySelectorAll<HTMLElement>('p')]
        const columns = [words[0]!, words[2]!, words[4]!].map((first) => box(first.parentElement as HTMLElement))
        // Where each starts and how wide it is, then where the stepper (or the room kept for it) starts.
        return round(...columns.flatMap((column) => [column.left - box(row).left, column.width]), box(row.lastElementChild!).left - box(row).left)
      }),
    )
    await expect(read[0]).toEqual(Array.from({ length: 5 }, () => [16, 82, 98, 245, 343, 163, 506]))
    await expect(read[1]).toEqual(Array.from({ length: 5 }, () => [16, 64, 80, 192, 271, 148, 419]))
    // Nothing on the Peak row wraps at either width, nor does "120 min", the longest length.
    for (const list of canvasElement.querySelectorAll('ul')) {
      const words = [...list.querySelectorAll('p')]
      await expect(words.slice(0, 6).map((one) => [one.textContent, linesOf(one)])).toEqual([['08:00', 1], ['60 min', 1], ['Contrast Therapy', 1], ['Peak', 1], ['£17.50 per person', 1], ['3 Spots Left', 1]])
      await expect([words[13]!.textContent, linesOf(words[13]!)]).toEqual(['120 min', 1])
    }
    // The club's longest name: one line in Figma's 1440 window, two at the narrowest.
    const names = [...canvasElement.querySelectorAll('ul')].map((list) => list.querySelectorAll('p')[14]!)
    await expect(names.map((name) => [name.textContent, linesOf(name)])).toEqual([['Contrast Therapy - Private 120 min', 1], ['Contrast Therapy - Private 120 min', 2]])
  },
}

/** Where words are drawn: the box round their letters, however wide the element that holds them. */
const inkOf = (words: Element): DOMRect => {
  const range = document.createRange()
  range.selectNodeContents(words)
  return range.getBoundingClientRect()
}

/** How many lines the words take. */
const linesOf = (words: Element): number => {
  const range = document.createRange()
  range.selectNodeContents(words)
  return new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size
}

/** Private sessions as the club's are named and priced: £170 for 1 to 6 people. */
const privateNamed = (time: string, service: string) =>
  samplePrivate(SAMPLE_TODAY, time, 60, { service, prices: [{ from: 1, to: 6, price: '170.00' }, ...[7, 8, 9, 10].map((people) => ({ from: people, to: people, price: `${170 + (people - 6) * 15}.00` }))] })

/**
 * W93a (WQ235): where it touched. At the narrowest a row is one line (646px: a window of 1280) the service's
 * column was 137px (192 since W120), and a name that fills it ended against the price ("PRIVATE" against "£170", seen live). The
 * price's column now keeps 24px clear inside its left edge: whatever the name (one that fills its column, one that
 * wraps in it), its letters end 24px or more short of the price's. Public rows share the column.
 */
export const NameClearOfPrice: Story = {
  name: 'A long name, 24px clear of the price (WQ235)',
  render: () => (
    <div className="flex flex-col gap-16">
      <InRoom width={646} session={privateNamed('08:00', 'Contrast Private')} />
      <InRoom width={646} session={privateNamed('09:15', 'Sauna & Ice Private')} />
      <InRoom width={646} session={privateNamed('10:30', 'Contrast Therapy - Private 60 min')} />
      <InRoom width={646} session={samplePublic(SAMPLE_TODAY, '11:45', { service: 'Contrast Therapy Late Evening' })} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const rows = [...canvasElement.querySelectorAll<HTMLElement>('[data-book="session"]')]
    await expect(rows).toHaveLength(4)
    const read = rows.map((row) => {
      const [, , service, , price] = [...row.querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
      const [name, cost] = [inkOf(service), inkOf(price)]
      // A name is one line, or wraps onto a second inside its column.
      return { name: service.textContent, price: price.textContent, column: Math.round(box(service.parentElement as HTMLElement).width), wraps: linesOf(service) > 1, room: cost.left - name.right, inColumn: name.right <= box(service.parentElement as HTMLElement).right + 0.5 }
    })
    await expect(read.map((row) => [row.name, row.price, row.column, row.wraps, row.inColumn])).toEqual([
      ['Contrast Private', '£170', 192, false, true],
      ['Sauna & Ice Private', '£170', 192, false, true],
      ['Contrast Therapy - Private 60 min', '£170', 192, true, true],
      ['Contrast Therapy Late Evening', '£15', 192, true, true],
    ])
    for (const row of read) await expect(row.room).toBeGreaterThanOrEqual(24)
  },
}
