import { bagQuoteInputSchema, bagQuoteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { quoteBag } from '@/server/rules/orders/bag-quote'

/**
 * Brief W86e (W86a plan 6): the website's bag priced for the signed-in customer: their credits (WQ112), member prices
 * (WQ113, WQ119), one booking a day against their bookings (WQ116), and a second membership refused (WQ120). The
 * customer is the token's, never the body's (the input refuses any key it doesn't name). A read: it holds no space and
 * writes nothing (no Idempotency-Key).
 */
export const POST = defineRoute({ auth: 'customer', input: bagQuoteInputSchema, output: bagQuoteOutputSchema }, async ({ db, input, customer }) =>
  quoteBag(db, input, customer.customerId)
)
