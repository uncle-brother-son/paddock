import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountBookings } from '@/components/account/AccountLists'
import { tabOf } from '@/lib/account/bookings'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'

// W92a: the account's Bookings (docs/url-map.md, Account: /account/bookings), inside AccountShell (app/account/
// layout.tsx), which shows it to a signed-in customer only. The customer's bookings are theirs alone and are read in
// the browser with their login (components/account/AccountLists.tsx); the server knows only which tab to open on
// (`?tab=past`, from a past booking's Back link).

export const metadata: Metadata = { title: COPY.bookingsTitle }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function BookingsPage({ searchParams }: Props) {
  const tab = tabOf((await searchParams).tab)
  // Keyed by the tab: a link to the other tab from this page (the menu's Bookings) opens on it.
  return <AccountBookings key={tab} initialTab={tab} askPictures={readOrderPictures} />
}
