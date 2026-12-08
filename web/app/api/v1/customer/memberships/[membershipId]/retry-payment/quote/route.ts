import { customerMembershipInputSchema, customerPaymentRetryQuoteSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { customerPaymentsGate } from '@/server/rules/customer/account-switch'
import { quoteOwnPaymentRetry } from '@/server/rules/customer/payment-retry'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/**
 * Brief W92i (the W92 plan's 5.2 "W92i"; R1, R7; WQ224): what paying the signed-in customer's own failed renewal would
 * take now: the amount still to pay on the subscription's newest invoice as Stripe has it (what "Save card and pay
 * £45.00" and "Pay £45.00" name; the site never sums), the saved card, whether that card can be charged as things stand
 * (`canPay`), or in `blocked` why not, in the website's words (W47r's own checks:
 * server/rules/customer/payment-retry.ts over server/rules/memberships/retry-payment.ts). Read only: two reads of
 * Stripe, nothing sent and nothing written. No Stripe id in the answer. Another customer's membership, or one an unpaid
 * checkout holds, is not found, with nothing read from Stripe. Off unless ORDER_SWITCH names `customer_payments` and
 * `payment_retries` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: customerMembershipInputSchema, output: customerPaymentRetryQuoteSchema, gate: customerPaymentsGate },
  async ({ db, input, customer, startedAt }) => quoteOwnPaymentRetry(db, input.membershipId, customer, { startedAt, stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS) })
)
