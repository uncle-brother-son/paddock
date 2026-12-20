import { cardReadersInputSchema, cardReadersOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listCardReaders } from '@/server/rules/payments/card-reader'
import { createStripeClient, READ_STRIPE_LIMITS } from '@/server/stripe/client'

/** W131: Connect Reader's list: the club's card readers, on or off. A read. Any active staff member. */
export const GET = defineRoute({ auth: 'staff', input: cardReadersInputSchema, output: cardReadersOutputSchema }, async () =>
  listCardReaders(createStripeClient(undefined, READ_STRIPE_LIMITS))
)
