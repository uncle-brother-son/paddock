import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountEvents } from '@/components/account/AccountLists'
import { tabOf } from '@/lib/account/bookings'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import { readEventsListAddress } from '@/lib/events/pages'

// W92a: the account's Events (docs/url-map.md, Account: /account/events), inside AccountShell. As Bookings: read in the
// browser with the customer's login; the server knows only which tab to open on, and where the events list is (WQ60:
// "See events" and "Browse New events" go there; not drawn while no page holds it, or Sanity can't be read).

export const metadata: Metadata = { title: COPY.eventsTitle }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function EventsPage({ searchParams }: Props) {
  const [params, listAddress] = await Promise.all([searchParams, readEventsListAddress().catch(() => null)])
  const tab = tabOf(params.tab)
  return <AccountEvents key={tab} initialTab={tab} listAddress={listAddress} askPictures={readOrderPictures} />
}
