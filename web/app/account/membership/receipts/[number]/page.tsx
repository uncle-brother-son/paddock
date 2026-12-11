import type { Metadata } from 'next'

import { MembershipReceipt } from '@/components/account/MembershipReceipt'
import { RECEIPT_COPY as COPY } from '@/lib/confirmation/words'

// W94a (WQ255): a membership payment's printable receipt (docs/url-map.md, Account: /account/membership/receipts/<number>),
// inside AccountShell, which draws it with no menu beside it, as the order's receipt is drawn (lib/account/sections.ts,
// `isReceiptPage`). The server knows only the number: whose it is is the Worker's to say, from the customer's login, in
// the browser (another customer's is "not found", in the same words as one that isn't there). No PDF is made: the
// browser's own Print saves one. No referrer, as the order's receipt.

export const metadata: Metadata = { title: COPY.pageTitle, referrer: 'no-referrer' }

type Props = { params: Promise<{ number: string }> }

export default async function MembershipReceiptPage({ params }: Props) {
  const { number } = await params
  return <MembershipReceipt number={number} />
}
