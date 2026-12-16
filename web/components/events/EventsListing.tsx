import { EventCard } from '@/components/components/cards/EventCard'
import { ListingPage } from '@/components/listing/ListingPage'
import { ShopSelect } from '@/components/shop/ShopSelect'
import { eventCardItem } from '@/lib/analytics/items'
import { eventsAddress, EVENTS_SORTS, type EventsListing as Listing } from '@/lib/events/listing'

/**
 * The events list at /events (W95, WQ267; Figma "Events", 1340:36584, and its phone, 1340:36587): every event on sale
 * that has not started, as EventCards three to a row from 768px and one below. Sort only (Wayne, 15 Dec): an event has
 * no category. The sort and the page are the address's (lib/events/listing.ts).
 */
export function EventsListing({ title, listing }: { title: string; listing: Listing }) {
  const { cards, count, page, pages, sort } = listing
  return (
    <ListingPage
      name="events"
      title={title}
      count={count}
      controls={<ShopSelect name="Sort by" shown="Sort" value={sort} options={EVENTS_SORTS.map(({ value, label }) => ({ value, label, href: eventsAddress({ sort: value }) }))} />}
      cards={
        cards.length > 0
          ? cards.map((card, index) => (
              <li key={card.id} className="col-span-full md:col-span-8">
                <EventCard card={card} priority={index < 3} />
              </li>
            ))
          : null
      }
      listed={{ name: 'Events', cards: cards.map(eventCardItem) }}
      empty="Nothing on just yet. Check back soon."
      page={page}
      pages={pages}
      hrefOf={(to) => eventsAddress({ sort, page: to })}
    />
  )
}
