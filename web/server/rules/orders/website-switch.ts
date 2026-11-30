// Brief W89c (W89a plan L19): the website's orders are off unless ORDER_SWITCH names `website_orders`. They are built
// dark: the kind stays off until the lead adds it after the end-to-end run (W90d). Off, the two order routes and the
// email check answer ORDER_PATH_OFF in the customer's words before anything is read (the route has by then found the
// signed-in customer; W89c2, review S3: an order route asks it in its gate, before its Idempotency-Key is claimed, so
// nothing is stored and a key used while off is still unused once it is on). Settle, the webhook and reconcile never
// ask: an order placed while it was on is still finished, or undone, once it is off. An emergency stop, never a fallback.
import 'server-only'
import { ApiError } from '@/server/http/errors'
import { kindsOn } from './order-switch'
import { WEBSITE_WORDS } from './website-words'

/** ORDER_PATH_OFF when `website_orders` is off, else null. */
export function websiteOrdersOff(switchValue: string | undefined | null): ApiError | null {
  if (kindsOn(switchValue).has('website_orders')) return null
  const message = WEBSITE_WORDS.switched_off
  return new ApiError('ORDER_PATH_OFF', message, { details: { reason: 'switched_off', message } })
}
