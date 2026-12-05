import { readOrderPictures } from '@/app/checkout/confirmation/actions'
import { AccountDashboard } from '@/components/account/AccountDashboard'

// /account (W85): the Dashboard. "Must work for a brand-new account" (docs/url-map.md). W92d: its cards, read in the
// browser with the customer's login (components/account/AccountDashboard.tsx); the server knows only how the next
// visit's and event's pictures are asked for.

export default function AccountPage() {
  return <AccountDashboard askPictures={readOrderPictures} />
}
