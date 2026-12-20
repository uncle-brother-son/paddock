import { cancelOnReaderOutputSchema, readerActionInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { cancelOnReader } from '@/server/rules/payments/card-reader'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'

/**
 * W131: tells the reader to stop asking for a card. Says `cancelled` only when nothing was taken; the order or booking
 * change is then undone by its own cancel route, as before. Idempotent. Any active staff member.
 */
export const POST = defineRoute(
  { auth: 'staff', input: readerActionInputSchema, output: cancelOnReaderOutputSchema, idempotent: true },
  async ({ db, input, idempotencyKey, requestId, startedAt }) =>
    cancelOnReader(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input, idempotencyKey ?? requestId, stripeTiming(startedAt))
)
