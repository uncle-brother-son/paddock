import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountEvents } from '@/components/account/AccountLists'
import { tabOf } from '@/lib/account/bookings'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import { EVENTS_ADDRESS } from '@/lib/sanity/links'

// W92a: the account's Events (docs/url-map.md, Account: /account/events), inside AccountShell. As Bookings: read in the
// browser with the customer's login; the server knows only which tab to open on. "See events" and "Browse New events" go
// to the events list (W95, WQ267: /events).

export const metadata: Metadata = { title: COPY.eventsTitle }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function EventsPage({ searchParams }: Props) {
  const tab = tabOf((await searchParams).tab)
  return <AccountEvents key={tab} initialTab={tab} listAddress={EVENTS_ADDRESS} askPictures={readOrderPictures} />
}
