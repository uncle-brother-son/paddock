import type { Metadata } from 'next'

import { EventsListing } from '@/components/events/EventsListing'
import { EVENTS_ADDRESS, eventsListing, eventsQuery } from '@/lib/events/listing'
import { readEventsCatalogue, readEventsSettings } from '@/lib/events/pages'
import { readSiteSettings } from '@/lib/frame/read'
import { pageMetadata } from '@/lib/seo/metadata'

// The events list at /events (W95; WQ267): every event that is published in Sanity and on sale in the database and has
// not started, twelve to a page. The sort and the page are in the address (?sort=&page=); a value it doesn't know is the
// default, never an error. Its title, description and link preview are Events settings', then Site settings'; its
// canonical address is /events whatever the query (docs/build-standards.md, section 2).

/** Events settings' title, until an editor has published one. */
const EVENTS_TITLE = 'Our Events'

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export async function generateMetadata(): Promise<Metadata> {
  const [events, settings] = await Promise.all([readEventsSettings(), readSiteSettings()])
  return pageMetadata({ path: EVENTS_ADDRESS, title: events?.title ?? EVENTS_TITLE, seo: events?.seo ?? null, settings, description: events?.intro ?? null })
}

export default async function EventsPage({ searchParams }: Props) {
  const [params, { settings, items }] = await Promise.all([searchParams, readEventsCatalogue()])
  return <EventsListing title={settings?.title ?? EVENTS_TITLE} listing={eventsListing({ items, query: eventsQuery(params) })} />
}
