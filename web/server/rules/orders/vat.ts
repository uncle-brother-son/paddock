// Brief W94b (WQ258, WQ263): the VAT a receipt shows, the one helper both receipts use (the order's, orders/order-view.ts;
// a membership payment's, customer/membership-payments.ts). Every price includes VAT (lib/vat.ts: 20%), so the VAT in
// an amount is amount × rate / (100 + rate): a sixth at 20%. It is worked out once, on the receipt's whole VAT-able
// amount (never line by line, which can differ by a penny), to the penny, half up, in whole pence (no float is rounded).
import 'server-only'
import { VAT_RATE_PERCENT } from '@/lib/vat'

/** Whole pence as pounds and pence ("750" to "7.50"). */
const asMoney = (pence: number): string => `${Math.trunc(pence / 100)}.${String(pence % 100).padStart(2, '0')}`

/**
 * The VAT included in `grossPence`, the VAT-able amount a receipt charged (whole pence, VAT included), as money text
 * ("7.50"); null when nothing on it carries VAT (nothing, or less than nothing). Half up: 3p holds 0.5p of VAT, so 1p.
 */
export function vatIncluded(grossPence: number): string | null {
  if (!Number.isSafeInteger(grossPence)) throw new Error(`The VAT-able amount must be whole pence, not ${grossPence}.`)
  if (grossPence <= 0) return null
  const whole = 100 + VAT_RATE_PERCENT
  // round(gross × rate / whole), half up, in integers: floor((2 × gross × rate + whole) / (2 × whole)).
  return asMoney(Math.floor((2 * grossPence * VAT_RATE_PERCENT + whole) / (2 * whole)))
}
