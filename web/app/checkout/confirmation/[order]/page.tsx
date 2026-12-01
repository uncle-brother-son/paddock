import type { Metadata } from 'next'

import { Confirmation } from '@/components/checkout/Confirmation'
import { helpEmail } from '@/lib/confirmation/help'
import { CONFIRMATION_COPY as COPY } from '@/lib/confirmation/words'

import { readOrderPictures } from '../actions'

// W90c: an order's confirmation (docs/url-map.md 11.1: /checkout/confirmation/<order>; signed in, the customer's own
// order; a guest, the order's link with its token after `#`). The server knows only the order's id: what follows `#`
// never reaches it, and a signed-in customer's login is the browser's. So the page is drawn in the browser
// (components/checkout/Confirmation.tsx), which reads the order from the Worker.
//
// Kept out of search, as the checkout is. `referrer: 'no-referrer'` (<meta name="referrer" content="no-referrer">):
// nothing this page opens or loads is told its address (the token is taken off the address as soon as it is read,
// and was never part of what a Referer carries; this is the second lock).

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

type Props = { params: Promise<{ order: string }> }

export default async function ConfirmationPage({ params }: Props) {
  const { order } = await params
  return <Confirmation orderId={order} helpEmail={helpEmail()} askPictures={readOrderPictures} />
}
