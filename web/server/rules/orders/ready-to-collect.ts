// Brief W104 item 9: Ready to collect, the staff press on an order with something to hand over at the club (products on an
// order with no delivery address, or a physical gift card to pick up). It is on record as the order's own audit row
// (`order.ready_to_collect`: who and when), which is what the customer's email is owed from (email/due-emails.ts) and what
// the Orders page shows. Once for each order, so the customer is told once: there is no undo, since an email can't be
// taken back. Nothing about the lines changes: Mark Fulfilled and Mark Picked Up are still the handing over itself.
//
// A flag press (admin/flag.ts) with no column of its own: the order is held first, so two presses at once take turns and
// the second finds the first's audit row.
import 'server-only'
import type { AdminAction, OrderReadyRouteOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { flagWrite } from '@/server/rules/admin/flag'
import { isUuid } from '@/server/rules/admin/locks'
import { adminRefusal } from '@/server/rules/admin/refusal'
import type { StaffFlagPress } from '@/server/rules/bookings/admin'
import { EMAIL_GIVEN } from '@/server/rules/email/sql'
import { ORDER_READY_WORDS as WORDS } from './admin-failure-messages'

const ACTION: AdminAction = 'order.ready_to_collect'

/** An order (`o`) goes by post: it has a delivery address. */
export const POSTED_ORDER_SQL = `COALESCE(btrim(o.shipping_address->>'line1'), '') <> ''`

/** What an order (`o`) has to hand over at the club: its lines (`x`, a gift card `g`), not given back. */
const COLLECTED_LINE = `x.order_id = o.id AND x.refunded_at IS NULL
   AND ((x.item_type = 'product' AND x.fulfillment_status IS NOT NULL AND NOT (${POSTED_ORDER_SQL})) OR (x.item_type = 'gift_card' AND g.fulfillment_method = 'pickup' AND g.voided IS NOT TRUE))`
const COLLECTED_LINES = `FROM order_line_items x LEFT JOIN gift_cards g ON g.id = x.gift_card_id WHERE ${COLLECTED_LINE}`
/** Whether there is any, and whether any of it is still here. */
export const COLLECTS_SQL = `EXISTS (SELECT 1 ${COLLECTED_LINES})`
export const STILL_HERE_SQL = `EXISTS (SELECT 1 ${COLLECTED_LINES} AND CASE WHEN x.item_type = 'product' THEN x.fulfillment_status <> 'fulfilled' ELSE g.picked_up IS NOT TRUE END)`
/** When an order (`o`) was marked ready, if it has been. */
export const READY_AT_SQL = `(SELECT min(a.at) FROM audit_log a WHERE a.action = 'order.ready_to_collect' AND a.entity_type = 'order' AND a.entity_id = o.id::text)`
/** An order (`o`) that has been paid for, and not all given back. */
export const PAID_ORDER_SQL = `o.payment_status IN ('paid', 'partially_refunded')`

/** The lock an UPDATE of the order would take: two presses on one order wait for each other, and for a refund of it. */
const HOLD_ORDER_SQL = 'SELECT o.id FROM orders o WHERE o.id = $1::uuid FOR NO KEY UPDATE'
const READY_SQL = `
SELECT o.id AS order_id, now() AS ready_at, (c.closed_at IS NULL AND ${EMAIL_GIVEN('c.email')}) AS can_email
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.id = $1::uuid AND ${PAID_ORDER_SQL} AND ${STILL_HERE_SQL} AND ${READY_AT_SQL} IS NULL`
const REFUSAL_SQL = `
SELECT ${PAID_ORDER_SQL} AS paid, ${COLLECTS_SQL} AS collects, (${READY_AT_SQL} IS NOT NULL) AS ready
  FROM orders o
 WHERE o.id = $1::uuid`

export async function markOrderReady(db: Db, orderId: string, press: StaffFlagPress): Promise<OrderReadyRouteOutput> {
  const notFound = () => adminRefusal('NOT_FOUND', ACTION, 'not_found', WORDS.notFound)
  if (!isUuid(orderId)) throw notFound()
  const row = await flagWrite<{ order_id: string; ready_at: unknown; can_email: boolean }>(
    db,
    {
      action: ACTION,
      needs: 'staff',
      channels: ['staff'],
      entity: { type: 'order', id: orderId },
      holdFirst: { sql: HOLD_ORDER_SQL, params: [orderId] },
      statement: { sql: READY_SQL, params: [orderId] },
      async refusal(tx) {
        const [order] = await tx.query<{ paid: boolean; collects: boolean; ready: boolean }>(REFUSAL_SQL, [orderId])
        if (!order) return notFound()
        if (order.ready) return adminRefusal('CONFLICT', ACTION, 'already_ready', WORDS.alreadyReady)
        if (!order.paid) return adminRefusal('CONFLICT', ACTION, 'not_paid', WORDS.notPaid)
        if (!order.collects) return adminRefusal('CONFLICT', ACTION, 'nothing_to_collect', WORDS.nothingToCollect)
        return adminRefusal('CONFLICT', ACTION, 'already_collected', WORDS.alreadyCollected)
      },
      recorded: () => ({ ready: true }),
    },
    press
  )
  return {
    order_id: row.order_id,
    ready_at: row.ready_at instanceof Date ? row.ready_at.toISOString() : new Date(String(row.ready_at)).toISOString(),
    message: row.can_email ? WORDS.done : WORDS.doneNoEmail,
  }
}
