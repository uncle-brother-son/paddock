import { byPence, listAddress, oneParam, pageOf, pageParam, type AddressParams } from '@/lib/listing/listing'
import { EVENTS_ADDRESS } from '@/lib/sanity/links'
import type { EventCard as SanityEventCard } from '@/lib/sanity/schemas'
import { inPence } from '@/lib/shop/money'
import type { ShopEvent } from '@/lib/shop/read'

import { eventPrice, upcomingCards, type EventCardView } from './event'

// W95 (WQ267): the events list at /events: every event on sale that has not started, twelve to a page. Its sort and page
// live in the address (?sort=&page=), as the Shop's do; a value the list doesn't know falls back to the default. Nothing
// here reads anything.

export { EVENTS_ADDRESS }

/** Wayne, 15 Dec: Sort only, no "All". Soonest first is the default and is left out of the address. */
export const EVENTS_SORTS = [
  { value: 'soonest', label: 'Soonest first' },
  { value: 'price-asc', label: 'Price low to high' },
  { value: 'price-desc', label: 'Price high to low' },
] as const

export type EventsSort = (typeof EVENTS_SORTS)[number]['value']

const DEFAULT_SORT: EventsSort = 'soonest'

export type EventsQuery = { sort: EventsSort; page: number }

/** The address's query as the list understands it. */
export const eventsQuery = (params: AddressParams): EventsQuery => ({
  sort: EVENTS_SORTS.find((option) => option.value === oneParam(params.sort))?.value ?? DEFAULT_SORT,
  page: pageParam(params.page),
})

/** The list's address for a sort and a page, each left out when it is the default. */
export const eventsAddress = ({ sort = DEFAULT_SORT, page = 1 }: Partial<EventsQuery>): string =>
  listAddress(EVENTS_ADDRESS, { sort: sort === DEFAULT_SORT ? null : sort, page: page > 1 ? String(page) : null })

/** A card with what the list sorts by: what its price says, in pence; null with no price. */
export type EventItem = { card: EventCardView; pence: number | null }

type EventsContent = {
  content: SanityEventCard[]
  /** The Worker's upcoming events (on sale, not cancelled, not started), soonest first, at most a minute old. */
  upcoming: ShopEvent[]
  /** The moment the list is made for, in milliseconds. */
  now: number
}

/**
 * What the list shows, soonest first: every event the Worker has on sale that Sanity publishes too. One that started
 * since the Worker's list was read (it is kept for up to a minute) has dropped off.
 */
export function eventItems({ content, upcoming, now }: EventsContent): EventItem[] {
  return upcoming
    .filter((event) => Date.parse(event.startsAt) > now)
    .flatMap((event) => {
      const [card] = upcomingCards({ content, upcoming: [event] })
      if (!card) return []
      const { memberOnly } = eventPrice(event)
      const shown = memberOnly ? event.memberPrice : event.price
      return [{ card, pence: shown === null ? null : inPence(shown) }]
    })
}

export type EventsListing = { cards: EventCardView[]; count: number; page: number; pages: number; sort: EventsSort }

/** One page of the list. */
export function eventsListing({ items, query }: { items: EventItem[]; query: EventsQuery }): EventsListing {
  const sorted = query.sort === 'soonest' ? items : [...items].sort(byPence(query.sort === 'price-asc' ? 1 : -1))
  const { items: shown, ...place } = pageOf(sorted, query.page)
  return { cards: shown.map((item) => item.card), ...place, sort: query.sort }
}
