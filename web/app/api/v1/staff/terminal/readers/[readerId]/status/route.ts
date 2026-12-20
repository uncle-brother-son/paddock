import { readerActionInputSchema, readerProgressOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readerProgress } from '@/server/rules/payments/card-reader'
import { createStripeClient, READ_STRIPE_LIMITS } from '@/server/stripe/client'

/** W131: how the reader is getting on, asked every second or so while staff wait. A read. Any active staff member. */
export const GET = defineRoute({ auth: 'staff', input: readerActionInputSchema, output: readerProgressOutputSchema }, async ({ db, input }) =>
  readerProgress(db, createStripeClient(undefined, READ_STRIPE_LIMITS), input)
)
