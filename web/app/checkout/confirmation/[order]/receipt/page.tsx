import type { Metadata } from 'next'

import { Receipt } from '@/components/checkout/Receipt'
import { RECEIPT_COPY as COPY } from '@/lib/confirmation/words'

// W90c (WQ134): an order's printable receipt, beneath its confirmation (/checkout/confirmation/<order>/receipt). No
// PDF is made: the browser's own Print saves one. It is opened as the confirmation is (signed in, or with the order's
// link token after `#`, which the tab keeps from the confirmation page), and is drawn in the browser for the same
// reason (components/checkout/Receipt.tsx). Kept out of search, and no referrer, as the confirmation.

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

type Props = { params: Promise<{ order: string }> }

export default async function ReceiptPage({ params }: Props) {
  const { order } = await params
  return <Receipt orderId={order} />
}
