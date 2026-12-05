import type { Metadata } from 'next'

import { AccountDetails } from '@/components/account/AccountDetails'
import { SECTION_PAGES } from '@/lib/account/sections'

// W92e: the account's Personal info (docs/url-map.md, Account: /account/details), inside AccountShell. The customer's
// details, address and saved card are theirs alone and are read and saved in the browser with their login
// (components/account/AccountDetails.tsx); the server knows nothing of them.

export const metadata: Metadata = { title: SECTION_PAGES.details.label }

export default function DetailsPage() {
  return <AccountDetails />
}
