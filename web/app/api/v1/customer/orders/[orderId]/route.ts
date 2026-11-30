import { customerOrderViewInputSchema, orderViewOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readOrderView } from '@/server/rules/orders/order-view'

/**
 * Brief W89e (W89a plan 6.1, 8; WQ102, WQ133): one of the signed-in customer's own orders, as the confirmation page (and
 * later the account's order page) shows it. The customer is the token's: an order that isn't theirs is not found, in
 * the same words as one that doesn't exist. A read.
 */
export const GET = defineRoute({ auth: 'customer', input: customerOrderViewInputSchema, output: orderViewOutputSchema }, async ({ db, input, customer }) =>
  readOrderView(db, input.orderId, { customerId: customer.customerId })
)
