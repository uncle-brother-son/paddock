import { customerPaymentRetryOutputSchema, customerPaymentRetryRouteInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { customerPaymentsGate } from '@/server/rules/customer/account-switch'
import { payOwnFailedRenewal } from '@/server/rules/customer/payment-retry'
import { CUSTOMER_PAYMENT_WORDS, paymentRefusal } from '@/server/rules/customer/payment-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92i (the W92 plan's 5.2 "W92i"; Q-A3, R1, R4, R7; WQ224): the signed-in customer pays their own membership's
 * failed renewal ("Save card and pay", after the card is saved, and "Pay"). W47r's rule with the customer as the caller
 * (server/rules/customer/payment-retry.ts over server/rules/memberships/retry-payment.ts). The customer is the token's,
 * never the body's: another customer's membership is not found. No permission is asked. The figures the customer was
 * shown (`confirmed`: the amount, and the card by brand and last four) are held against Stripe's invoice and the saved
 * card as they are now: changed, nothing is taken and the answer carries the new figures. Then W47r's own press: the
 * subscription's card must be the saved card and no card step open (R4: the old card is never charged), the record
 * first, ONE `invoices.pay` naming the saved card under a key from the record. Paid: the webhook's own `invoice.paid`
 * write (the flagged bookings confirmed, the membership active again). Declined: the bank's words, nothing changed. The
 * bank wanting the customer to confirm it (3D Secure): said so, nothing taken. No clear answer: held for the automatic
 * check, which only reads, and said plainly (`confirming`).
 *
 * Idempotent: the same press key gets the first press's answer. `internalNotStored` (W92h "Noticed" 4): an INTERNAL
 * answer (the record's COMMIT with no answer) isn't kept, so the same press again runs and finds the record held, or
 * none; W47r's one send per record, and no second record while one is open, is what makes that safe. Off unless
 * ORDER_SWITCH names `customer_payments` and `payment_retries` (the gate, before the key). The client is the order's (10
 * seconds a call, no retries by the SDK), so nothing is sent a second time behind the rule's back.
 *
 * W92i2 (the batch 3 review's S2): a press on a card the bank declines is a bank check each time, so the press is
 * counted in the checkout's limiter under its own name (`payment_retry`: 10 a minute an address, server/http/rate-limit.ts),
 * in the gate after the switch: past it, RATE_LIMITED (`too_many_tries`) with nothing read from Stripe, no record,
 * nothing sent and the key unused. The quote (a read) is not counted: its route keeps the switch alone as its gate.
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerPaymentRetryRouteInputSchema,
    output: customerPaymentRetryOutputSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await customerPaymentsGate()
      if (!(await checkoutAllowed(request, 'payment_retry'))) throw paymentRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_PAYMENT_WORDS.tooManyTries)
    },
  },
  async ({ db, input, customer, requestId, startedAt }) => {
    const { membershipId, ...press } = input
    return payOwnFailedRenewal(db, membershipId, press, { customer, requestId, startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
  }
)
