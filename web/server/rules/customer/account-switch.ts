// Brief W92e (the W92 account plan's lead call L-A2): the customer's own account changes on the website are off unless
// ORDER_SWITCH names `customer_details`: Personal info (POST details, POST address), Preferences (POST preferences) and
// the Resend buttons (a guest's waiver email, a gift card's). Off, each of those routes answers ACCOUNT_PATH_OFF in the
// customer's words from its gate, before its press key is claimed (route.ts, W89c2: nothing stored, the key unused, so
// the same press works once the kind is on) and before anything is read. The reads (GET details, GET preferences, the
// bookings and orders) never ask: the pages still show. As the other switches: an emergency stop, never a fallback.
import 'server-only'
import type { ApiError } from '@/server/http/errors'
import { kindsOn } from '@/server/rules/orders/order-switch'
import { accountRefusal, ACCOUNT_WORDS } from './account-words'

/** ACCOUNT_PATH_OFF when `customer_details` is off, else null. */
export function customerDetailsPathOff(switchValue: string | undefined | null): ApiError | null {
  if (kindsOn(switchValue).has('customer_details')) return null
  return accountRefusal('ACCOUNT_PATH_OFF', 'switched_off', ACCOUNT_WORDS.switchedOff, { kinds: ['customer_details'] })
}

/** The routes' gate: throws the refusal when the kind is off. ORDER_SWITCH is read as the request runs (the other switches' way). */
export async function customerDetailsGate(): Promise<void> {
  const off = customerDetailsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}
