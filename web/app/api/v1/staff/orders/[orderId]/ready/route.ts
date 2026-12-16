import { orderReadyRouteInputSchema, orderReadyRouteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { markOrderReady } from '@/server/rules/orders/ready-to-collect'

/**
 * W104 (item 9): Ready to collect on an order with something to hand over at the club. Any active staff member. Once for
 * each order, with an `order.ready_to_collect` audit row of who and when, which the customer's email is owed from.
 * Refused on an order that isn't paid, has nothing to collect, has been handed over, or has been marked already.
 * Idempotent: each press has its own key.
 */
export const POST = defineRoute({ auth: 'staff', input: orderReadyRouteInputSchema, output: orderReadyRouteOutputSchema, idempotent: true }, async ({ db, input, staff, requestId, idempotencyKey }) =>
  markOrderReady(db, input.orderId, { actor: adminActor(staff), requestId, pressKey: idempotencyKey })
)
