import type { Metadata } from 'next'

import { AccountOrders } from '@/components/account/AccountOrders'
import { ACCOUNT_ORDERS_COPY as COPY } from '@/lib/account/words'

// W92b: the account's Orders (docs/url-map.md, Account: /account/orders), inside AccountShell (app/account/layout.tsx),
// which shows it to a signed-in customer only. The customer's orders are theirs alone and are read in the browser with
// their login (components/account/AccountOrders.tsx); the server knows nothing of them.

export const metadata: Metadata = { title: COPY.ordersTitle }

export default function OrdersPage() {
  return <AccountOrders />
}
