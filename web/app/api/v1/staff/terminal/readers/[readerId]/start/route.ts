import { readerActionInputSchema, startOnReaderOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { startOnReader } from '@/server/rules/payments/card-reader'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'

/**
 * W131: asks the chosen reader for the card of an order, a booking change or a card save that is waiting for one.
 * Idempotent, and the send carries a Stripe key from the record, so no repeat can charge twice. Any active staff member.
 */
export const POST = defineRoute(
  { auth: 'staff', input: readerActionInputSchema, output: startOnReaderOutputSchema, idempotent: true },
  async ({ db, input, startedAt }) => startOnReader(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input, { timing: stripeTiming(startedAt) })
)
