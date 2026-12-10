import type { Metadata } from 'next'

import { AccountClose } from '@/components/account/AccountClose'
import { ACCOUNT_CLOSE_COPY as COPY } from '@/lib/account/words'

// W92o: Close my account (docs/url-map.md, Account: /account/close), inside AccountShell, as Preferences' (its section in
// the menu). What is in the way of closing, and what closing does, are read in the browser with the customer's login
// (components/account/AccountClose.tsx); the server knows nothing of them.

export const metadata: Metadata = { title: COPY.confirmTitle }

export default function ClosePage() {
  return <AccountClose />
}
