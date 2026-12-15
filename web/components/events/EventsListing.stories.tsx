import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { expect, userEvent, within } from 'storybook/test'

import { DESKTOP, MOBILE } from '@/components/modules/content/story-parts'
import { eventsListing, type EventItem, type EventsQuery } from '@/lib/events/listing'

import { EventsListing } from './EventsListing'
import { SAMPLE_EVENT_CARDS, sampleEventCard } from './sample-events'

/** Fourteen events, a week apart, each £1 dearer than the last; one sold out, one for members only. */
const ITEMS: EventItem[] = Array.from({ length: 14 }, (_, index) => {
  const startsAt = new Date(Date.UTC(2026, 9, 27, 16) + index * 7 * 86_400_000).toISOString()
  const pounds = 25 + index
  return { card: sampleEventCard(`event-${index + 1}`, { startsAt, price: `£${pounds}`, spacesLeft: index === 2 ? 0 : 6, membersOnly: index === 4 }), pence: pounds * 100 }
})

const listingFor = (query: Partial<EventsQuery> = {}, items = ITEMS) => eventsListing({ items, query: { sort: 'soonest', page: 1, ...query } })

const meta = {
  title: 'Events/Listing',
  component: EventsListing,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { title: 'Our Events', listing: listingFor() },
} satisfies Meta<typeof EventsListing>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const round = (value: number) => Math.round(value)
const cardsIn = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll<HTMLElement>('[data-event="card"]')]
const idsOf = (canvasElement: HTMLElement) => cardsIn(canvasElement).map((card) => card.querySelector('a')!.getAttribute('href')!.replace('/events/', ''))

/** Figma "Events" (1340:36584): the title 240px down, the count with SORT alone (Wayne, 15 Dec: no "All"), then three events to a row, 464 wide, 80px between rows, and the pages. */
export const Desktop: Story = {
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await document.fonts.ready
    const title = canvas.getByRole('heading', { level: 1, name: 'Our Events' })
    await expect([round(box(title).left) + parseFloat(getComputedStyle(title).paddingLeft), round(box(title).top)]).toEqual([24, 240])
    const toolbar = canvas.getByText('14 Items').parentElement!
    await expect(round(box(toolbar).top - box(title).bottom)).toBe(80)
    const cards = cardsIn(canvasElement)
    await expect(idsOf(canvasElement)).toEqual(ITEMS.slice(0, 12).map((item) => item.card.id))
    await expect(round(box(cards[0]!).top - box(toolbar).bottom)).toBe(24)
    await expect(cards.slice(0, 4).map((card) => [round(box(card).left), round(box(card).width)])).toEqual([[16, 464], [488, 464], [960, 464], [16, 464]])
    await expect(round(box(cards[3]!).top - box(cards[0]!).bottom)).toBe(80)
    await expect(canvas.queryByRole('combobox', { name: 'Category' })).toBeNull()
    const sort = canvas.getByRole('combobox', { name: 'Sort by' })
    await expect(round(box(sort.parentElement!).right)).toBe(1424)
    await expect(within(sort).getAllByRole('option').map((option) => option.textContent)).toEqual(['Soonest first', 'Price low to high', 'Price high to low'])
    await expect(canvas.getByRole('link', { name: 'Next page' }).getAttribute('href')).toBe('/events?page=2')
  },
}

/** Figma "Events (mobile)" (1340:36587): 160px down, one event to a row (358 wide), 64px between rows. */
export const Mobile: Story = {
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    await document.fonts.ready
    await expect(round(box(canvas.getByRole('heading', { level: 1 })).top)).toBe(160)
    const cards = cardsIn(canvasElement)
    await expect([round(box(cards[0]!).left), round(box(cards[0]!).width), round(box(cards[1]!).top - box(cards[0]!).bottom)]).toEqual([16, 358, 64])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** SORT goes to the list's address for it, back at its first page, without moving the page. */
export const Choosing: Story = {
  globals: DESKTOP,
  args: { listing: listingFor({ page: 2 }) },
  play: async ({ canvas, canvasElement }) => {
    await expect(idsOf(canvasElement)).toEqual(['event-13', 'event-14'])
    await userEvent.selectOptions(canvas.getByRole('combobox', { name: 'Sort by' }), 'price-desc')
    await expect(getRouter().push).toHaveBeenLastCalledWith('/events?sort=price-desc', { scroll: false, transitionTypes: ['page'] })
  },
}

/** /events?sort=price-desc: the dearest first, and the pages keep the sort. */
export const Sorted: Story = {
  name: 'Sorted, price high to low',
  globals: DESKTOP,
  args: { listing: listingFor({ sort: 'price-desc' }) },
  play: async ({ canvas, canvasElement }) => {
    await expect(idsOf(canvasElement).slice(0, 2)).toEqual(['event-14', 'event-13'])
    await expect(canvas.getByRole('link', { name: 'Next page' }).getAttribute('href')).toBe('/events?sort=price-desc&page=2')
  },
}

/** W95b (WQ275): with nothing on, no count: one line in place of the cards. With one: "1 Item". */
export const NothingOn: Story = {
  name: 'Nothing on',
  globals: DESKTOP,
  args: { listing: listingFor({}, []) },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('Nothing on just yet. Check back soon.')).toBeVisible()
    // Nor anything to sort (Wayne, 15 Dec).
    await expect(canvas.queryByText('Sort')).toBeNull()
    await expect([canvas.queryByText(/Items?$/), cardsIn(canvasElement).length, canvasElement.querySelector('section ul')]).toEqual([null, 0, null])
  },
}

export const OneEvent: Story = {
  name: 'One event',
  globals: DESKTOP,
  args: { listing: listingFor({}, [{ card: SAMPLE_EVENT_CARDS.plain, pence: 2500 }]) },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('1 Item')).toBeVisible()
    await expect([round(box(cardsIn(canvasElement)[0]!).width), canvas.queryByRole('navigation', { name: 'Pages' })]).toEqual([464, null])
  },
}
