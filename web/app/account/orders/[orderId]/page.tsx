import type { Metadata } from 'next'

import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountOrder } from '@/components/account/AccountOrders'
import { ACCOUNT_ORDERS_COPY as COPY } from '@/lib/account/words'
import { helpEmail } from '@/lib/confirmation/help'

// W92b: one of the account's orders (docs/url-map.md, Account: /account/orders/<order>), inside AccountShell. The server
// knows only the order's id: whose it is is the Worker's to say, from the customer's login, in the browser (the order
// read the confirmation uses: another customer's order is "not found", in the same words as one that isn't there). Get
// help writes to the club's reply address, as the confirmation's does (L-A18: the Contact page is stage 2).

export const metadata: Metadata = { title: COPY.order }

type Props = { params: Promise<{ orderId: string }> }

export default async function OrderPage({ params }: Props) {
  const { orderId } = await params
  return <AccountOrder orderId={orderId} helpEmail={helpEmail()} askPictures={readOrderPictures} />
}
