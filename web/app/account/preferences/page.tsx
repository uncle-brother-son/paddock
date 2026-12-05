import type { Metadata } from 'next'

import { AccountPreferences } from '@/components/account/AccountPreferences'
import { SECTION_PAGES } from '@/lib/account/sections'

// W92e: the account's Preferences (docs/url-map.md, Account: /account/preferences), inside AccountShell. The
// customer's choices are read and saved in the browser with their login (components/account/AccountPreferences.tsx).
// /account/close (Figma's Close my account) is still the catch-all's until W92o builds it.

export const metadata: Metadata = { title: SECTION_PAGES.preferences.label }

export default function PreferencesPage() {
  return <AccountPreferences />
}
