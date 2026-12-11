import { accountExportInputSchema, accountExportSchema, accountExportStateSchema, customerAccountListInputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { accountCloseGate } from '@/server/rules/customer/account-switch'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from '@/server/rules/customer/close-words'
import { askForDataExport, readDataExport } from '@/server/rules/customer/data-export'

/**
 * Brief W92o (Q-A9 / WQ244, WQ254): Download my data on the Preferences page: the latest copy the signed-in customer asked
 * for (sent, or still going), when they can ask for another, the day they can after a change of their email, and the
 * address it goes to. A read: nothing is written. Off unless ORDER_SWITCH names `customer_close` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: customerAccountListInputSchema, output: accountExportSchema, gate: accountCloseGate },
  async ({ db, customer }) => readDataExport(db, customer)
)

/**
 * Brief W92o (Q-A9 / WQ244): a copy of what the club holds about the signed-in customer, emailed to their account's
 * address as a file to read and the same in JSON (customer/data-export.ts; the email is made as it is sent). Once an hour,
 * and refused for seven days after a change of the account's email (WQ254). The answer has none of the data in it.
 *
 * Idempotent: a press key per press, so a press sent again after no answer sends no second copy. Off unless ORDER_SWITCH
 * names `customer_close`, and counted in the checkout's limiter under its own name (`data_export`), both in the gate,
 * before the key is claimed.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: accountExportInputSchema,
    output: accountExportStateSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await accountCloseGate()
      if (!(await checkoutAllowed(request, 'data_export'))) throw closeRefusal('RATE_LIMITED', 'too_many_tries', ACCOUNT_CLOSE_WORDS.tooManyTries)
    },
  },
  async ({ db, customer, requestId, idempotencyKey }) => {
    const { answer, emails } = await askForDataExport(db, { customer, pressKey: idempotencyKey ?? requestId })
    // After the press has committed. Never throws: one that fails is sent by the 5-minute schedule.
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
