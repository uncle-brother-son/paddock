import { bagQuoteInputSchema, bagQuoteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { quoteBag } from '@/server/rules/orders/bag-quote'
import { readHealthAndSafetyVersion } from '@/server/rules/orders/waiver-version'

/**
 * Brief W86e (W86a plan 6): the website's bag priced for the signed-in customer: their credits (WQ112), member prices
 * (WQ113, WQ119), one booking a day against their bookings (WQ116), and a second membership refused (WQ120). The
 * customer is the token's, never the body's (the input refuses any key it doesn't name). A read: it holds no space and
 * writes nothing (no Idempotency-Key). W89b: in checkout mode it is also the checkout's quote (their store credit, the
 * credit ticks, codes), and a wrong code counts against the caller's address (server/http/rate-limit.ts). W90a2
 * (WQ149): and whether Book now places it at once (`checkout.bookNow`), which reads the Health & Safety page's version
 * only for an order that could be (server/rules/orders/book-now.ts).
 */
export const POST = defineRoute({ auth: 'customer', input: bagQuoteInputSchema, output: bagQuoteOutputSchema }, async ({ db, input, customer, request }) =>
  quoteBag(db, input, customer.customerId, { codeLimiter: codeLimiterFor(request), waiverVersion: () => readHealthAndSafetyVersion() })
)
