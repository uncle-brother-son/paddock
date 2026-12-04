import { orderDetailRouteInputSchema, orderDetailRouteOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { orderDetail } from '@/server/rules/orders/order-detail'

/**
 * W91a (brief items 3 to 5): getOrderDetail, an order as the staff Orders page opens it: every line (the add-ons bought
 * with a booking under it, each booking's places), how it was paid in parts with what went back to each, and delivery
 * or collection. A read. Any active staff member, as the lines read.
 */
export const GET = defineRoute({ auth: 'staff', input: orderDetailRouteInputSchema, output: orderDetailRouteOutputSchema }, async ({ db, input, staff }) =>
  orderDetail(db, input.orderId, adminActor(staff))
)
