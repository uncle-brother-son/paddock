import type { Metadata } from 'next'

import { AccountPasses } from '@/components/account/AccountMoney'
import { ACCOUNT_MONEY_COPY as COPY } from '@/lib/account/words'
import { readPassesAddress } from '@/lib/memberships/pages'

// W92b: the account's Passes (docs/url-map.md, Account: /account/passes), inside AccountShell. The customer's passes
// are read in the browser with their login (components/account/AccountMoney.tsx); the server knows only where "Buy a
// pass" goes: the Session Passes cards, on the page that holds them (not drawn while no page does, or Sanity can't be
// read).

export const metadata: Metadata = { title: COPY.passes }

export default async function PassesPage() {
  const buyAddress = await readPassesAddress().catch(() => null)
  return <AccountPasses buyAddress={buyAddress} />
}
