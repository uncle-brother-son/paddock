import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountBooking } from '@/components/account/AccountBookingDetail'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import { readBookAddOns } from '@/lib/book/read'

// W92a: one of the account's bookings (docs/url-map.md, Account: /account/bookings/<booking>), inside AccountShell. The
// server knows only the booking's id: whose it is is the Worker's to say, from the customer's login, in the browser
// (another customer's booking is "not found", in the same words as one that isn't there). W92l: the add-ons on sale,
// for its Add add-ons panel, are the booking panel's own, read once for a request with the frame's.

export const metadata: Metadata = { title: COPY.booking }

type Props = { params: Promise<{ bookingId: string }> }

export default async function BookingPage({ params }: Props) {
  const [{ bookingId }, addOns] = await Promise.all([params, readBookAddOns()])
  return <AccountBooking bookingId={bookingId} askPictures={readOrderPictures} addOns={addOns} />
}
