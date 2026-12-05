import { customerGiftCardEmailInputSchema, customerResendOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerDetailsGate } from '@/server/rules/customer/account-switch'
import { sendGiftCardAgain } from '@/server/rules/customer/gift-card-email'

/**
 * Brief W92e (the W92 account plan, 5.2; G5; L-A10): the account's Resend gift card, on a digital gift card of one of
 * the customer's own orders: the order's own email again, to the address on file only, while the card can still be
 * used; 3 in a London day (customer/gift-card-email.ts). Idempotent: a second press sends a second email, the same
 * press again does not. Off unless ORDER_SWITCH names `customer_details` (the gate, before the key is claimed). The
 * email is sent after commit (the 5-minute schedule sends it if this can't).
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerGiftCardEmailInputSchema, output: customerResendOutputSchema, idempotent: true, gate: customerDetailsGate },
  async ({ db, input, customer, requestId, idempotencyKey }) => {
    const { answer, queued } = await sendGiftCardAgain(db, { orderId: input.orderId, giftCardId: input.giftCardId }, { customerId: customer.customerId, requestId, pressKey: idempotencyKey })
    await sendOwedEmailsNow(db, { key: queued })
    return answer
  }
)
