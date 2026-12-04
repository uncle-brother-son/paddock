import type { Metadata } from 'next'

import { AccountMembership } from '@/components/account/AccountMembership'
import { ACCOUNT_MEMBERSHIP_COPY as COPY } from '@/lib/account/words'
import { readMembershipsAddress } from '@/lib/memberships/pages'

// W92c: the account's Membership (docs/url-map.md, Account: /account/membership), inside AccountShell. The customer's
// memberships are read in the browser with their login (components/account/AccountMembership.tsx); the server knows
// only where "Rejoin" goes: the Membership cards, on the page that holds them (not drawn while no page does, or Sanity
// can't be read).

export const metadata: Metadata = { title: COPY.membership }

export default async function MembershipPage() {
  const rejoinAddress = await readMembershipsAddress().catch(() => null)
  return <AccountMembership rejoinAddress={rejoinAddress} />
}
