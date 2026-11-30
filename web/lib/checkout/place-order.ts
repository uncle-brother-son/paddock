import type { BagQuoteInput } from '@/contracts/bag'
import type { CustomerOrderInput, GuestOrderInput } from '@/contracts/website-order'

import type { CheckoutFields, PayWith } from './form'

// W90a: the checkout's Pay seam. Pressing PAY NOW (or BOOK NOW) checks the page first; once nothing is missing it
// calls `placeOrder` with the order as the Worker's order routes take it (W89c: contracts/website-order.ts), a way to
// ask Turnstile for a fresh `pay` token, and who is paying. W90b builds what it does (the press key, the order route,
// Stripe, settle, the bag emptied when paid); until then it does nothing and says so.

/** What W90b's order needs from the page. */
export type PlaceOrderRequest = {
  signedIn: boolean
  /** The order as the route takes it: the guest's (with their email) or the signed-in customer's. */
  body: GuestOrderInput | CustomerOrderInput
  /** A fresh Turnstile token for Pay (action `pay`), or null when none came. */
  turnstileToken: () => Promise<string | null>
}

/** What the press came to. `not_built`: W90a's seam, which places nothing. */
export type PlaceOrderResult = { kind: 'not_built' }

export type PlaceOrder = (request: PlaceOrderRequest) => Promise<PlaceOrderResult>

/** Places nothing yet (W90b). */
export const placeOrder: PlaceOrder = async () => ({ kind: 'not_built' })

/** The figures the page showed when Pay was pressed (W89a plan 3.2): the Worker refuses as "total changed" when they differ. */
export type Confirmed = { amountDue: string; toPay: string }

/**
 * The order's body from the checkout quote's own input and the page's ticks, figures and contact. The lines the last
 * quote left out are not sent (an order never leaves one out: it refuses): `keptBookings` and `keptEvents` say which by
 * their place in the quote's input. W90b: a refusal's field paths count the lines as sent here, so map them back with
 * the same lists before showing them.
 */
export function orderBody(args: {
  input: BagQuoteInput
  fields: CheckoutFields
  signedIn: boolean
  confirmed: Confirmed
  keptBookings: readonly number[]
  keptEvents: readonly number[]
  keptProducts: readonly number[]
  keptGiftCards: readonly number[]
  /** The way to pay chosen (a wallet is a card to the Worker). */
  payWith: PayWith
}): GuestOrderInput | CustomerOrderInput {
  const { input, fields, signedIn, confirmed } = args
  // The quote's own fields but its `mode` and the bag's `promoCode` (the checkout's codes are `codes`).
  const { membership, sessionPass, postageMethod, delivery, credits, storeCredit, codes, buyer } = input
  const rest = {
    ...(membership ? { membership } : {}),
    ...(sessionPass ? { sessionPass } : {}),
    ...(postageMethod ? { postageMethod } : {}),
    ...(delivery ? { delivery } : {}),
    ...(credits ? { credits } : {}),
    ...(storeCredit ? { storeCredit } : {}),
    ...(codes ? { codes } : {}),
    ...(buyer ? { buyer } : {}),
  }
  const pick = <Line>(lines: readonly Line[] | undefined, kept: readonly number[]): Line[] => kept.flatMap((index) => (lines?.[index] ? [lines[index]] : []))
  const agreed = { terms: fields.agreed.terms, safety: fields.agreed.safety, eventWaiver: fields.agreed.eventWaiver, membership: fields.agreed.membership }
  const contact = { ...(fields.phone.trim() ? { phone: fields.phone.trim().slice(0, 40) } : {}), emailNews: fields.emailNews, textNews: fields.textNews }
  const shared = {
    ...rest,
    bookings: pick(input.bookings, args.keptBookings),
    events: pick(input.events, args.keptEvents),
    products: pick(input.products, args.keptProducts),
    giftCards: pick(input.giftCards, args.keptGiftCards),
    agreed,
    confirmed,
  }
  if (signedIn) return { ...shared, payWith: args.payWith === 'saved_card' ? 'saved_card' : 'card', saveCard: fields.saveCard, contact }
  return { ...shared, payWith: 'card', saveCard: fields.saveCard, contact: { email: fields.email.trim().slice(0, 320), ...contact } }
}
