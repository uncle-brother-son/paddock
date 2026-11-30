import { guestOrderViewInputSchema, orderViewOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { ApiError } from '@/server/http/errors'
import { orderTokenFits } from '@/server/http/link-token'
import { readOrderView } from '@/server/rules/orders/order-view'
import { ORDER_VIEW_WORDS } from '@/server/rules/orders/website-words'

/**
 * Brief W89e (W89a plan 6.1, 7, L11): a guest's order, as the confirmation page and the email's "View your order"
 * show it, opened by the order's link token (in the body, never the address: the request log never sees it). A token
 * that isn't this order's, or has ended (400 days), is not found, the same words as an order that doesn't exist. A read:
 * a POST only because the token is a body (server/api-allowlist.test.ts names it).
 */
export const POST = defineRoute({ auth: 'public', input: guestOrderViewInputSchema, output: orderViewOutputSchema }, async ({ db, input }) => {
  if (!(await orderTokenFits(input.orderId, input.token))) throw new ApiError('NOT_FOUND', ORDER_VIEW_WORDS.not_found)
  return readOrderView(db, input.orderId, { guestWithToken: true })
})
