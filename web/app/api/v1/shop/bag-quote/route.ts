import { bagQuoteInputSchema, bagQuoteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { codeLimiterFor } from '@/server/http/rate-limit'
import { quoteBag } from '@/server/rules/orders/bag-quote'

/**
 * Brief W86e (W86a plan 6): the website's bag priced for a visitor who isn't signed in: public prices, no credits, a
 * members-only event refused on its line. A read: it holds no space and writes nothing (no Idempotency-Key). A POST
 * because a bag is a body. Never cached (the route factory's no-store). Signed in, the bag asks
 * /api/v1/customer/bag-quote instead. W89b: in checkout mode it is also the checkout's quote for a guest (always a new
 * email, WQ140), and a wrong code counts against the caller's address (server/http/rate-limit.ts).
 */
export const POST = defineRoute({ auth: 'public', input: bagQuoteInputSchema, output: bagQuoteOutputSchema }, async ({ db, input, request }) =>
  quoteBag(db, input, null, { codeLimiter: codeLimiterFor(request) })
)
