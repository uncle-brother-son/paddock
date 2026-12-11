import { accountCloseInputSchema, accountCloseOutputSchema, accountCloseQuoteSchema, customerAccountListInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { accountCloseGate } from '@/server/rules/customer/account-switch'
import { closeAccount, quoteAccountClose } from '@/server/rules/customer/close'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from '@/server/rules/customer/close-words'

/**
 * Brief W92o (the W92 account plan's W92o; Q-A7, G12; WQ243, WQ253, WQ254): what the signed-in customer has to sort out
 * before their account can be closed (a membership that hasn't ended is one of them), the day they can after a change of
 * their email, and, with nothing in the way, the pass sessions they would lose (customer/close-blockers.ts). A read: nothing
 * is written, and Stripe is never asked. Off unless ORDER_SWITCH names `customer_close` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: customerAccountListInputSchema, output: accountCloseQuoteSchema, gate: accountCloseGate },
  async ({ db, customer }) => quoteAccountClose(db, customer)
)

/**
 * Brief W92o (Q18, L-A8, L-A12, R5; WQ242): the signed-in customer closes their account, with the code they were emailed
 * and what the page showed them (customer/close.ts). In one transaction under the customer's lock everything in the way is
 * asked again, the record is unlinked from its sign-in and gives up its email, and "your account is closed" is owed; after
 * it, the sign-in is removed, which can't fail the press. Nothing changes in Stripe. No customer row is ever deleted.
 *
 * Idempotent: a press key per press. Once it has closed the account the sign-in belongs to no customer, so the same press
 * sent again is answered CUSTOMER_NOT_LINKED (UNAUTHORISED once its token has run out, within the hour) before its stored
 * answer is looked at: the page reads CUSTOMER_NOT_LINKED, after no answer, as closed. `internalNotStored`: the rule's own
 * INTERNAL answer is a COMMIT with no answer, and the same press again finds out. Off unless ORDER_SWITCH names
 * `customer_close`, and counted in the checkout's limiter under its own name (`close_account`: each press is a guess at the
 * code), both in the gate, before the key is claimed.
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
  async ({ db, input, customer, requestId }) => {
    const { answer, emails } = await closeAccount(db, input, { customer, requestId })
    // After the close has committed. Never throws: one that fails is sent by the 5-minute schedule.
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
