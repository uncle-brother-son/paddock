import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountEventBooking } from '@/components/account/AccountBookingDetail'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'

import { readEventIntro } from '../../actions'

// W92a: one of the account's event bookings (docs/url-map.md, Account: /account/events/<event booking>), inside
// AccountShell. As a booking's page: the server knows only the id; the Worker says whose it is, in the browser.

export const metadata: Metadata = { title: COPY.eventBooking }

type Props = { params: Promise<{ eventBookingId: string }> }

export default async function EventBookingPage({ params }: Props) {
  const { eventBookingId } = await params
  return <AccountEventBooking eventBookingId={eventBookingId} askPictures={readOrderPictures} askIntro={readEventIntro} />
}
