import { accountCloseCodeInputSchema, accountCloseCodeOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { accountCloseGate } from '@/server/rules/customer/account-switch'
import { sendCloseCode } from '@/server/rules/customer/close-code'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from '@/server/rules/customer/close-words'

/**
 * Brief W92o (L-A12): Close my account's Send code, and Resend code: the Worker's own 6-digit code, emailed to the
 * account's address (customer/close-code.ts): ten minutes, five tries, and only the newest works. Refused for seven days
 * after a change of the account's email (WQ254) and while anything has to be sorted out first, with the page's quote as it
 * now stands; within a minute of the last one; and after five in an hour. The answer never holds the code or the address.
 *
 * Idempotent: a press key per press, so a press sent again after no answer sends no second code. Off unless ORDER_SWITCH
 * names `customer_close`, and counted in the checkout's limiter under its own name (`close_code`), both in the gate, before
 * the key is claimed.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: accountCloseCodeInputSchema,
    output: accountCloseCodeOutputSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await accountCloseGate()
      if (!(await checkoutAllowed(request, 'close_code'))) throw closeRefusal('RATE_LIMITED', 'too_many_tries', ACCOUNT_CLOSE_WORDS.tooManyTries)
    },
  },
  async ({ db, customer }) => {
    const { answer, emails } = await sendCloseCode(db, { customer })
    // After the code is written. Never throws: one that fails is sent by the 5-minute schedule, while the code still works.
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
