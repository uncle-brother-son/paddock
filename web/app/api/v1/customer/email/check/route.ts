import { customerEmailCheckInputSchema, customerEmailCheckOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { customerEmailGate } from '@/server/rules/customer/account-switch'
import { checkCustomerEmail } from '@/server/rules/customer/email-change'
import { CUSTOMER_EMAIL_WORDS, emailRefusal } from '@/server/rules/customer/email-words'

/**
 * Brief W92j (Q-A6 / WQ238; the W92 account plan's R10): Change email's check before a code is sent: the address typed
 * can be one, isn't the one the account has, and no other customer holds it in any case (customer/email-change.ts). The
 * customer is the token's. Answers the address as the record would hold it; a taken address is CONFLICT `email_taken`
 * under the field, and the answer never says whose it is. A read: nothing is written, so it takes no press key.
 *
 * Off unless ORDER_SWITCH names `customer_email` (the gate). Counted in the checkout's limiter under its own name
 * (`email_check`: 10 a minute an address, server/http/rate-limit.ts), in the gate after the switch: whether an address
 * is a customer's must not be asked without end. Past it, RATE_LIMITED (`too_many_tries`) with nothing read.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerEmailCheckInputSchema,
    output: customerEmailCheckOutputSchema,
    gate: async (request) => {
      await customerEmailGate()
      if (!(await checkoutAllowed(request, 'email_check'))) throw emailRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_EMAIL_WORDS.tooManyTries)
    },
  },
  async ({ db, input, customer }) => checkCustomerEmail(db, customer.customerId, input)
)
