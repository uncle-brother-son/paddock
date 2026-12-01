import type { BagQuoteInput } from '@/contracts/bag'
import { websiteOrderOutputSchema, type CustomerOrderInput } from '@/contracts/website-order'
import { ORDER_ADDRESS, TURNSTILE_HEADER } from '@/lib/checkout/api'
import { confirmationAddress } from '@/lib/routes/checkout'
import { askBagQuote, type AskBagQuote } from '@/lib/shop/bag-quote'
import type { BookingLine } from '@/lib/shop/bag'

// W90a2 (WQ149): the booking panel's Book now. It adds the session and goes to /checkout, except when the Worker says
// the order can be placed at once (the signed-in customer's checkout quote answers `bookNow: 'direct'`: nothing to pay,
// a date of birth held, the current Health & Safety version and the Terms accepted at checkout before). Then the panel
// places it through the customer's order route (`bookNow: true`, which asks the rule again) and opens the order's
// confirmation page. The panel never decides which itself; nothing here works a price out.

export const CUSTOMER_ORDERS = ORDER_ADDRESS.customer

/**
 * The order's confirmation page (docs/url-map.md 11.1; W90c builds it). W90b: the one address the checkout's own paid
 * order goes to (lib/routes/checkout.ts), so Book now lands on the confirmation the same way.
 */
export { confirmationAddress }

/** The panel's one line, as the quote and the order take it (the bag's own line id is not needed: it is never in the bag). */
const LINE_ID = 'book-now'

/** The words under Book now when the press got no answer (WQ139: the lead drafts, Wayne settles on the preview). */
export const BOOK_NOW_WORDS = {
  noAnswer: "We couldn't book this just now. Please try again.",
} as const

/** What Book now does: the checkout, or the order to place at once (with the figures the quote showed). */
export type BookNowWay = { kind: 'checkout' } | { kind: 'direct'; body: CustomerOrderInput }

/**
 * Asks the signed-in customer's checkout quote for the panel's booking alone, and reads its `bookNow`. Signed out (no
 * token), no answer, or anything but `direct`: the checkout.
 */
export async function bookNowWay(line: BookingLine, token: string | null, ask: AskBagQuote = askBagQuote): Promise<BookNowWay> {
  if (!token) return { kind: 'checkout' }
  const bookings: NonNullable<BagQuoteInput['bookings']> = [{ lineId: LINE_ID, session: line.session, people: line.people, addOns: line.addOns }]
  const quote = await ask({ mode: 'checkout', bookings }, token)
  if (!quote?.checkout || quote.checkout.bookNow !== 'direct') return { kind: 'checkout' }
  // `agreed` says nothing was ticked now: the Worker carries the customer's earlier acceptance over (contracts/website-order.ts).
  return { kind: 'direct', body: { bookings, bookNow: true, agreed: { terms: false }, confirmed: { amountDue: quote.totals.total, toPay: quote.checkout.toPay } } }
}

/**
 * What the press came to: `booked` (placed and paid: nothing was left to pay); `refused` (a definite refusal, nothing
 * written: the panel goes to the checkout, which shows why); `no_answer` (no answer, or the press is still being worked
 * on: the same press may be sent again under the same key, which gives the stored answer, never a second order).
 */
export type BookNowPress = { kind: 'booked'; orderId: string } | { kind: 'refused' } | { kind: 'no_answer' }

export type PlaceBookNow = (body: CustomerOrderInput, key: string, token: string, turnstileToken: string | null) => Promise<BookNowPress>

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Refusals that are not an answer about the order: the press is still running, or stopped part way. */
const NOT_ANSWERED = new Set(['still_working', 'key_stuck', 'payment_unconfirmed'])

/** The press: the customer's order route, with its press key, the login's token and Turnstile's `pay` token. */
export const placeBookNow: PlaceBookNow = async (body, key, token, turnstileToken) => {
  try {
    const response = await fetch(CUSTOMER_ORDERS, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'idempotency-key': key, ...(turnstileToken ? { [TURNSTILE_HEADER]: turnstileToken } : {}) },
      body: JSON.stringify(body),
    })
    let answer: unknown = null
    try {
      answer = await response.json()
    } catch {
      return { kind: 'no_answer' }
    }
    if (isFields(answer) && answer.ok === true) {
      const placed = websiteOrderOutputSchema.safeParse(answer.data)
      if (!placed.success) return { kind: 'no_answer' }
      // With nothing to pay the order is paid in T1; the Worker never answers `pending_payment` to Book now (the rule
      // needs no card), and the panel can't take a payment, so anything else is the checkout's.
      return placed.data.status === 'paid' ? { kind: 'booked', orderId: placed.data.orderId } : { kind: 'refused' }
    }
    const error = isFields(answer) && isFields(answer.error) ? answer.error : null
    const reason = error && isFields(error.details) && typeof error.details.reason === 'string' ? error.details.reason : null
    // A refusal in the Worker's words (any below a fault, and one that names its reason whatever its status).
    if (error && (response.status < 500 || reason !== null)) return reason !== null && NOT_ANSWERED.has(reason) ? { kind: 'no_answer' } : { kind: 'refused' }
    return { kind: 'no_answer' }
  } catch {
    return { kind: 'no_answer' }
  }
}

/** How the panel books at once: the login's token, the quote, and the press. Stories give their own. */
export type BookNowDeps = { token: () => Promise<string | null>; ask: AskBagQuote; place: PlaceBookNow }
