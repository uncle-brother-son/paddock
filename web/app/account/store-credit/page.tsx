import type { Metadata } from 'next'

import { AccountStoreCredit } from '@/components/account/AccountMoney'
import { ACCOUNT_MONEY_COPY as COPY } from '@/lib/account/words'

// W92b: the account's Store credit (docs/url-map.md, Account: /account/store-credit), inside AccountShell. The balance
// and its history are the customer's alone and are read in the browser with their login
// (components/account/AccountMoney.tsx); the server knows nothing of them.

export const metadata: Metadata = { title: COPY.storeCreditTitle }

export default function StoreCreditPage() {
  return <AccountStoreCredit />
}
