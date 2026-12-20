import { readerIdInputSchema, stopReaderOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { stopReader } from '@/server/rules/payments/stop-reader'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * W135: Stop the reader. The reader stops asking, and what it asked for is cancelled, with its order or booking change. A
 * card already taken is left alone and said to be too late. Idempotent. Any active staff member, as the other reader routes.
 */
export const POST = defineRoute(
  { auth: 'staff', input: readerIdInputSchema, output: stopReaderOutputSchema, idempotent: true },
  async ({ db, input, staff, idempotencyKey, requestId, startedAt }) =>
    stopReader(db, createStripeClient(undefined, ORDER_STRIPE_LIMITS), input.readerId, {
      actor: { type: 'staff', id: staff.id },
      requestId,
      startedAt,
      pressKey: idempotencyKey ?? requestId,
    })
)
