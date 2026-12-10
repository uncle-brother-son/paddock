import type { Metadata } from 'next'

import { AccountPreferences } from '@/components/account/AccountPreferences'
import { SECTION_PAGES } from '@/lib/account/sections'

// W92e: the account's Preferences (docs/url-map.md, Account: /account/preferences), inside AccountShell. The
// customer's choices are read and saved in the browser with their login (components/account/AccountPreferences.tsx);
// W92o: and a copy of their data asked for. Close my account has a page of its own (app/account/close/page.tsx).

export const metadata: Metadata = { title: SECTION_PAGES.preferences.label }

export default function PreferencesPage() {
  return <AccountPreferences />
}
