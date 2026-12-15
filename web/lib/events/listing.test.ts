import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { EventCard as SanityEventCard } from '@/lib/sanity/schemas'
import type { ShopEvent } from '@/lib/shop/read'

import { EVENTS_ADDRESS, eventItems, eventsAddress, eventsListing, eventsQuery, EVENTS_SORTS, type EventItem } from './listing'

// Brief W95 (WQ267): the events list at /events. What is on it: an event the Worker has on sale that has not started and
// that Sanity publishes. Its sort and page are the address's, as the Shop's are.

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => vi.unstubAllEnvs())

const NOW = Date.parse('2026-12-15T12:00:00Z')

const content = (id: string): SanityEventCard => ({ id, name: `Event ${id}`, slug: `event-${id}`, gallery: [] })
const onSale = (id: string, startsAt: string, over: Partial<ShopEvent> = {}): ShopEvent => ({
  sanityId: id,
  startsAt,
  endsAt: null,
  spacesLeft: 6,
  access: 'public',
  publicReleaseAt: null,
  state: 'open',
  price: '25.00',
  memberPrice: '20.00',
  ...over,
})

const ids = (items: Array<{ card: { id: string } }>) => items.map((item) => item.card.id)

describe('what is on the list', () => {
  it('every event on sale that Sanity publishes, soonest first; a sold-out one and a members only one stay', () => {
    const items = eventItems({
      content: ['a', 'b', 'c'].map(content),
      upcoming: [onSale('b', '2026-12-16T19:00:00+00:00'), onSale('a', '2026-12-20T19:00:00+00:00', { spacesLeft: 0, state: 'sold_out' }), onSale('c', '2027-01-02T10:00:00+00:00', { state: 'members_only', price: null })],
      now: NOW,
    })
    expect(ids(items)).toEqual(['b', 'a', 'c'])
    expect(items.map((item) => item.card.href)).toEqual(['/events/event-b', '/events/event-a', '/events/event-c'])
    // What a visitor pays, in pence: on a members only card the member price.
    expect(items.map((item) => item.pence)).toEqual([2500, 2500, 2000])
  })

  it('an event that is off sale is not on it: Sanity still publishes it, the Worker does not list it', () => {
    expect(ids(eventItems({ content: ['a', 'b'].map(content), upcoming: [onSale('a', '2026-12-20T19:00:00+00:00')], now: NOW }))).toEqual(['a'])
  })

  it('an event that is not published in Sanity is not on it', () => {
    expect(eventItems({ content: [], upcoming: [onSale('a', '2026-12-20T19:00:00+00:00')], now: NOW })).toEqual([])
  })

  it('an event that has started, or ended, drops off, though the list is up to a minute old; one starting soon is there', () => {
    const items = eventItems({
      content: ['ended', 'started', 'this-moment', 'soon'].map(content),
      upcoming: [
        onSale('ended', '2026-12-14T10:00:00+00:00', { endsAt: '2026-12-14T12:00:00+00:00' }),
        onSale('started', '2026-12-15T11:59:30+00:00'),
        onSale('this-moment', '2026-12-15T12:00:00+00:00'),
        onSale('soon', '2026-12-15T12:01:00+00:00'),
      ],
      now: NOW,
    })
    expect(ids(items)).toEqual(['soon'])
  })

  it('the start is read as a moment, not as words: a summer start with the UK\'s own offset', () => {
    const at = (now: string) => ids(eventItems({ content: [content('a')], upcoming: [onSale('a', '2026-06-21T19:30:00+01:00')], now: Date.parse(now) }))
    expect(at('2026-06-21T18:29:59Z')).toEqual(['a'])
    expect(at('2026-06-21T18:30:00Z')).toEqual([])
  })
})

const item = (id: string, pence: number | null): EventItem => ({ ...eventItems({ content: [content(id)], upcoming: [onSale(id, '2026-12-20T19:00:00+00:00')], now: NOW })[0]!, pence })

describe('its address (Wayne, 15 Dec: Sort only)', () => {
  it('the sorts, Soonest first the default', () => {
    expect(EVENTS_ADDRESS).toBe('/events')
    expect(EVENTS_SORTS.map((sort) => sort.label)).toEqual(['Soonest first', 'Price low to high', 'Price high to low'])
    expect(eventsQuery({})).toEqual({ sort: 'soonest', page: 1 })
    expect(eventsQuery({ sort: 'price-desc', page: '2' })).toEqual({ sort: 'price-desc', page: 2 })
  })

  it('a value it does not know is the default, never an error', () => {
    for (const page of ['0', '-1', '1.5', 'two', '', '9999999']) expect(eventsQuery({ sort: 'featured', page }), page).toEqual({ sort: 'soonest', page: 1 })
    expect(eventsQuery({ sort: ['price-asc', 'price-desc'], page: ['3'] })).toEqual({ sort: 'price-asc', page: 3 })
  })

  it('each part is left out when it is the default', () => {
    expect(eventsAddress({})).toBe('/events')
    expect(eventsAddress({ sort: 'soonest', page: 1 })).toBe('/events')
    expect(eventsAddress({ sort: 'price-asc' })).toBe('/events?sort=price-asc')
    expect(eventsAddress({ sort: 'price-desc', page: 3 })).toBe('/events?sort=price-desc&page=3')
  })
})

describe('one page of it', () => {
  it('sorted: soonest is the list\'s own order; by price, one with no price last either way, equal prices soonest first', () => {
    const items = [item('a', 3000), item('b', null), item('c', 1000), item('d', 3000)]
    const order = (sort: 'soonest' | 'price-asc' | 'price-desc') => eventsListing({ items, query: { sort, page: 1 } }).cards.map((card) => card.id)
    expect(order('soonest')).toEqual(['a', 'b', 'c', 'd'])
    expect(order('price-asc')).toEqual(['c', 'a', 'd', 'b'])
    expect(order('price-desc')).toEqual(['a', 'd', 'c', 'b'])
  })

  it('twelve to a page; the count is of them all; a page past the last is page 1', () => {
    const items = Array.from({ length: 30 }, (_, index) => item(`e${index + 1}`, 1000))
    const last = eventsListing({ items, query: { sort: 'soonest', page: 3 } })
    expect([last.cards.map((card) => card.id), last.count, last.page, last.pages]).toEqual([['e25', 'e26', 'e27', 'e28', 'e29', 'e30'], 30, 3, 3])
    expect(eventsListing({ items, query: { sort: 'soonest', page: 4 } }).page).toBe(1)
    expect(eventsListing({ items: [], query: { sort: 'soonest', page: 1 } })).toEqual({ cards: [], count: 0, page: 1, pages: 1, sort: 'soonest' })
  })
})
