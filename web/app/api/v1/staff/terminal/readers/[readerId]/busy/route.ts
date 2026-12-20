import { readerBusyOutputSchema, readerIdInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readerBusy } from '@/server/rules/payments/card-reader'
import { createStripeClient, READ_STRIPE_LIMITS } from '@/server/stripe/client'

/** W135: whether the reader is asking for a card, so the header can offer Stop the reader. A read. Any active staff member. */
export const GET = defineRoute({ auth: 'staff', input: readerIdInputSchema, output: readerBusyOutputSchema }, async ({ input }) =>
  readerBusy(createStripeClient(undefined, READ_STRIPE_LIMITS), input.readerId)
)
