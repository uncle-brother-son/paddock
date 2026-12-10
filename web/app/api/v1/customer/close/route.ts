import { accountCloseInputSchema, accountCloseOutputSchema, accountCloseQuoteSchema, customerAccountListInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { accountCloseGate } from '@/server/rules/customer/account-switch'
import { closeAccount, quoteAccountClose } from '@/server/rules/customer/close'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from '@/server/rules/customer/close-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92o (the W92 account plan's W92o; Q-A7, G12; WQ243): what the signed-in customer has to sort out before their
 * account can be closed, or, with nothing in the way, what closing would do: how each membership ends, the payments still
 * to take, the pass sessions lost, and how long their name is kept (customer/close.ts). A read: nothing is written. Stripe
 * is read once for each membership it would cancel, and only when nothing has to be sorted out first. Off unless
 * ORDER_SWITCH names `customer_close` and `membership_changes` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: customerAccountListInputSchema, output: accountCloseQuoteSchema, gate: accountCloseGate },
  async ({ db, customer, startedAt }) => quoteAccountClose(db, customer, { startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)

/**
 * Brief W92o (Q18, L-A8, L-A12, R5; WQ242): the signed-in customer closes their account, with the code they were emailed
 * and what the page showed them (customer/close.ts). In one transaction under the customer's lock everything to sort out
 * first is asked again, each membership is set to end at the end of its term (W40's rule), the record is unlinked from its
 * sign-in and gives up its email, and "your account is closed" is owed; after it, the sign-in is removed and Stripe told.
 * Nothing after the commit can fail the press. No customer row is ever deleted.
 *
 * Idempotent: a press key per press. Once it has closed the account the sign-in belongs to no customer, so the same press
 * sent again is answered CUSTOMER_NOT_LINKED (UNAUTHORISED once its token has run out, within the hour) before its stored
 * answer is looked at: the page reads CUSTOMER_NOT_LINKED, after no answer, as closed. `internalNotStored`: the rule's own
 * INTERNAL answer is a COMMIT with no answer, and the same press again finds out. Off unless ORDER_SWITCH names
 * `customer_close` and `membership_changes`, and counted in the checkout's limiter under its own name (`close_account`:
 * each press is a guess at the code), both in the gate, before the key is claimed.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: accountCloseInputSchema,
    output: accountCloseOutputSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await accountCloseGate()
      if (!(await checkoutAllowed(request, 'close_account'))) throw closeRefusal('RATE_LIMITED', 'too_many_tries', ACCOUNT_CLOSE_WORDS.tooManyTries)
    },
  },
  async ({ db, input, customer, requestId, startedAt }) => {
    const { answer, emails } = await closeAccount(db, input, { customer, requestId, startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
    // After the close has committed. Never throws: one that fails is sent by the 5-minute schedule.
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
