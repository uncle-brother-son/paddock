// Brief W92b (the W92 account plan, 5.2 "W92b"; lead calls L-A1, G19; risks R1, R12; WQ103): the customer account's
// Orders list (contracts/customer-account.ts). Nothing is written. One order's page is the order read the
// confirmation already uses (orders/order-view.ts, GET /api/v1/customer/orders/:orderId), which W92b checked against
// the Paddock's own orders.
//
// Whose: the customer is always the token's (the route passes `customer.customerId`, never anything sent), and every
// statement is limited to that customer's orders. WQ103 (sign-in.ts's rule, so the menu's Orders section and this list
// agree): an order still being paid, or whose payment failed, is listed nowhere; a paid one stays, refunded since or
// not, online and at the Paddock alike.
//
// The figures are Postgres's: "Total paid" is the order page's own (`ORDER_TOTAL_PAID_SQL`: what was left once the
// discount, store credit and gift cards had paid their share). Each card's lines are what the order bought, in the
// order page's order (memberships and passes, sessions then events, products, add-ons bought on their own, gift cards).
//
// G19, the status: Refunded and Part refunded are the order's payment. Otherwise an order with something to post or
// collect (a product, a physical gift card; one refunded since is left out) is Preparing while any of them is waiting
// (a product until staff tick it fulfilled, a gift card until they mark it shipped or picked up); then Dispatched when
// any went by post, else Collected. Anything else is Paid: sessions, events, memberships (a membership order too),
// passes, digital gift cards. Nothing records "ready to collect" (staff have no such mark), so it is never said.
//
// L-A1, R12: only the fields the contract names: never a staff note or name, a Stripe id, a refund figure, an override
// reason or a gift card's code.
import 'server-only'
import type { CustomerOrder, CustomerOrdersOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { SOLD_BILLING_SQL } from '@/server/rules/memberships/renews-on-sql'
import {
  GIFT_CARD_FULFILLED_SQL,
  ORDER_GIFT_CARDS_TAKEN_SQL,
  ORDER_STORE_CREDIT_TAKEN_SQL,
  ORDER_TOTAL_PAID_SQL,
  orderMadeBookingSql,
} from '@/server/rules/orders/order-view'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { ORDER_WAS_PAID_SQL } from './sign-in'

/** A product line (`l`) of an order (`o`) that is posted: the order has an address (as the order page says it). */
const POSTED_SQL = "(COALESCE(btrim(o.shipping_address->>'line1'), '') <> '')"

/**
 * The things of the order `o` to post or collect, one row each: its products and its physical gift cards, but none
 * refunded. `done`: posted or handed over; `posted`: it goes by post; `line_id`: its order line. W92o: here from the
 * list's own statement, so an order still to finish means the same to the list and to closing the account.
 */
const GOODS_SQL = `SELECT COALESCE(l.fulfillment_status = 'fulfilled', false) AS done, ${POSTED_SQL} AS posted, l.id AS line_id
              FROM order_line_items l
             WHERE l.order_id = o.id AND l.item_type = 'product' AND l.refunded_at IS NULL
            UNION ALL
            SELECT ${GIFT_CARD_FULFILLED_SQL}, gc.fulfillment_method = 'shipping', l.id
              FROM order_line_items l
              JOIN gift_cards gc ON gc.id = l.gift_card_id
             WHERE l.order_id = o.id AND l.item_type = 'gift_card' AND l.refunded_at IS NULL AND gc.fulfillment_method IN ('shipping', 'pickup')`

/**
 * The customer's paid orders (WQ103), newest first, with what the status needs: how many things to post or collect
 * are still waiting, and of those done, how many were posted and how many collected.
 */
const ORDERS_SQL = `
SELECT o.id, 'PAD-' || o.order_number AS order_number, to_char(o.created_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS placed_on,
       CASE WHEN o.order_source = 'online' THEN 'online' ELSE 'paddock' END AS channel, o.payment_status,
       ${ORDER_TOTAL_PAID_SQL}::text AS total_paid, goods.waiting, goods.posted, goods.collected
  FROM orders o
  CROSS JOIN LATERAL (SELECT ${ORDER_STORE_CREDIT_TAKEN_SQL} AS store_credit, ${ORDER_GIFT_CARDS_TAKEN_SQL} AS gift_cards) sums
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE NOT g.done)::int AS waiting,
           count(*) FILTER (WHERE g.done AND g.posted)::int AS posted,
           count(*) FILTER (WHERE g.done AND NOT g.posted)::int AS collected
      FROM (${GOODS_SQL}) g
  ) goods
 WHERE o.customer_id = $1::uuid AND ${ORDER_WAS_PAID_SQL}
 ORDER BY o.created_at DESC, o.order_number DESC`

/**
 * W92o: the customer's paid orders with something still to post or hand over, newest first: each with only those things
 * (as the list names them), and whether any of them goes by post. A part refund doesn't hide one, as the list's tag does.
 */
const ORDERS_TO_FINISH_SQL = `
SELECT o.id::text AS id, 'PAD-' || o.order_number AS order_number, bool_or(g.posted) AS to_post,
       json_agg(json_build_object('kind', l.item_type, 'name', CASE WHEN l.item_type = 'product' THEN COALESCE(p.name, '') ELSE '' END,
                                  'count', CASE WHEN l.item_type = 'product' THEN l.quantity ELSE 1 END,
                                  'amount', CASE WHEN l.item_type = 'gift_card' THEN COALESCE(gc.original_value, l.line_total)::text END)
                ORDER BY (l.item_type = 'gift_card'), l.created_at, l.id) AS items
  FROM orders o
  CROSS JOIN LATERAL (${GOODS_SQL}) g
  JOIN order_line_items l ON l.id = g.line_id
  LEFT JOIN product_variants pv ON pv.id = l.product_variant_id
  LEFT JOIN products p ON p.id = pv.product_id
  LEFT JOIN gift_cards gc ON gc.id = l.gift_card_id
 WHERE o.customer_id = $1::uuid AND ${ORDER_WAS_PAID_SQL} AND NOT g.done
 GROUP BY o.id, o.order_number, o.created_at
 ORDER BY o.created_at DESC, o.order_number DESC`

/** W92o: an order still to finish, as closing the account lists it (contracts/account-close.ts, `orders`). */
export interface OrderToFinish {
  orderId: string
  orderNumber: string
  items: CustomerOrder['items']
  toPost: boolean
}

/** W92o: every order of the customer's with something still to post or hand over. */
export async function listOrdersToFinish(db: Queryable, customerId: string): Promise<OrderToFinish[]> {
  const rows = await db.query<{ id: string; order_number: string; to_post: boolean; items: Array<{ kind: 'product' | 'gift_card'; name: string; count: number; amount: string | null }> }>(
    ORDERS_TO_FINISH_SQL,
    [customerId]
  )
  return rows.map((row) => ({
    orderId: row.id,
    orderNumber: row.order_number,
    items: row.items.map((item) => ({ kind: item.kind, name: item.name, count: item.count, amount: item.amount, billing: null })),
    toPost: row.to_post,
  }))
}

interface OrderRow {
  id: string
  order_number: string
  placed_on: string
  channel: 'online' | 'paddock'
  payment_status: 'paid' | 'partially_refunded' | 'refunded'
  total_paid: string
  waiting: number
  posted: number
  collected: number
}

/**
 * What each order bought, one line each, in the order page's order. A session booking is the order's that made it
 * (its first booking line): there it is the booking and its people; a later order with a booking line for it paid
 * towards it; an order that only added add-ons to it lists them. An event booking counts every place it bought. A
 * gift card is its value (never its code, L12). W96: a membership is the plan and billing the order sold, whatever it has
 * changed to since.
 */
const ORDER_ITEMS_SQL = `
WITH bookings_of AS (
  SELECT x.order_id, x.booking_id, ${orderMadeBookingSql('x.order_id', 'x.booking_id')} AS made,
         EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = x.order_id AND l.booking_id = x.booking_id AND l.item_type = 'booking') AS paid_towards
    FROM (SELECT l.order_id, l.booking_id FROM order_line_items l
           WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'booking' AND l.booking_id IS NOT NULL
          UNION
          SELECT aol.order_id, aol.booking_id FROM addon_order_lines aol WHERE aol.order_id = ANY($1::uuid[])) x
)
SELECT i.order_id, i.kind, i.name, i.count, i.amount, i.billing
  FROM (
    SELECT l.order_id, 1 AS section, l.created_at AS at, l.id::text AS tie, NULL::timestamptz AS sub_at, 'membership' AS kind, mp.name,
           1 AS count, NULL::text AS amount, ${SOLD_BILLING_SQL('m')} AS billing
      FROM order_line_items l
      JOIN customer_memberships m ON m.order_line_item_id = l.id
      JOIN membership_plans mp ON mp.id = COALESCE(l.membership_plan_id, m.plan_id)
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'membership'
    UNION ALL
    SELECT l.order_id, 1, l.created_at, l.id::text, NULL,
           CASE WHEN EXISTS (SELECT 1 FROM membership_payment_date_changes d WHERE d.order_id = l.order_id) THEN 'payment_date_change'
                WHEN EXISTS (SELECT 1 FROM membership_plan_changes pc WHERE pc.order_id = l.order_id) THEN 'plan_change' ELSE 'membership' END,
           COALESCE(mp.name, ''), 1, NULL, NULL
      FROM order_line_items l
      LEFT JOIN membership_plans mp ON mp.id = l.membership_plan_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'membership'
       AND NOT EXISTS (SELECT 1 FROM customer_memberships m WHERE m.order_line_item_id = l.id)
    UNION ALL
    SELECT l.order_id, 2, l.created_at, l.id::text, NULL, 'session_pass', pt.name, 1, NULL, NULL
      FROM order_line_items l
      JOIN customer_session_passes p ON p.order_line_item_id = l.id
      JOIN session_pass_types pt ON pt.id = p.pass_type_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'session_pass'
    UNION ALL
    SELECT bo.order_id, 3, s.start_time, b.id::text, NULL, CASE WHEN bo.made THEN 'booking' ELSE 'booking_payment' END, ${SESSION_NAME_SQL},
           CASE WHEN bo.made THEN b.party_size ELSE 1 END, NULL, NULL
      FROM bookings_of bo
      JOIN bookings b ON b.id = bo.booking_id
      JOIN sessions s ON s.id = b.session_id
      JOIN service_types st ON st.id = s.service_type_id
     WHERE bo.made OR bo.paid_towards
    UNION ALL
    SELECT aol.order_id, 3, s.start_time, b.id::text, aol.created_at, 'add_on', a.name, aol.quantity, NULL, NULL
      FROM addon_order_lines aol
      JOIN bookings_of bo ON bo.order_id = aol.order_id AND bo.booking_id = aol.booking_id
      JOIN addons a ON a.id = aol.addon_id
      JOIN bookings b ON b.id = aol.booking_id
      JOIN sessions s ON s.id = b.session_id
     WHERE NOT bo.made
    UNION ALL
    SELECT l.order_id, 4, e.starts_at, eb.id::text, NULL, 'event', e.name,
           (SELECT count(*)::int FROM event_attendees ea WHERE ea.event_booking_id = eb.id), NULL, NULL
      FROM order_line_items l
      JOIN event_bookings eb ON eb.id = l.event_booking_id
      JOIN events e ON e.id = eb.event_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'event'
    UNION ALL
    SELECT l.order_id, 5, l.created_at, l.id::text, NULL, 'product', COALESCE(p.name, ''), l.quantity, NULL, NULL
      FROM order_line_items l
      LEFT JOIN product_variants pv ON pv.id = l.product_variant_id
      LEFT JOIN products p ON p.id = pv.product_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'product'
    UNION ALL
    SELECT l.order_id, 6, l.created_at, l.id::text, NULL, 'add_on', a.name, l.quantity, NULL, NULL
      FROM order_line_items l
      JOIN addons a ON a.id = l.addon_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'addon' AND l.booking_id IS NULL
    UNION ALL
    SELECT l.order_id, 7, l.created_at, l.id::text, NULL, 'gift_card', '', 1, COALESCE(gc.original_value, l.line_total)::text, NULL
      FROM order_line_items l
      LEFT JOIN gift_cards gc ON gc.id = l.gift_card_id
     WHERE l.order_id = ANY($1::uuid[]) AND l.item_type = 'gift_card'
  ) i
 ORDER BY i.order_id, i.section, i.at NULLS LAST, i.tie, i.sub_at NULLS FIRST`

interface ItemRow {
  order_id: string
  kind: CustomerOrder['items'][number]['kind']
  name: string
  count: number
  amount: string | null
  billing: string | null
}

/** G19: the order's StatusTag (the file's header). */
function statusOf(row: OrderRow): CustomerOrder['status'] {
  if (row.payment_status === 'refunded') return 'refunded'
  if (row.payment_status === 'partially_refunded') return 'part_refunded'
  if (row.waiting > 0) return 'preparing'
  if (row.posted > 0) return 'dispatched'
  if (row.collected > 0) return 'collected'
  return 'paid'
}

/** GET /api/v1/customer/orders: the customer's paid orders (refunded since or not), newest first. */
export async function listCustomerOrders(db: Queryable, customerId: string): Promise<CustomerOrdersOutput> {
  const rows = await db.query<OrderRow>(ORDERS_SQL, [customerId])
  const items = rows.length > 0 ? await db.query<ItemRow>(ORDER_ITEMS_SQL, [rows.map((row) => row.id)]) : []
  return {
    orders: rows.map((row) => ({
      orderId: row.id,
      orderNumber: row.order_number,
      placedOn: row.placed_on,
      channel: row.channel,
      status: statusOf(row),
      totalPaid: row.total_paid,
      items: items
        .filter((item) => item.order_id === row.id)
        .map((item) => ({
          kind: item.kind,
          name: item.name,
          count: item.count,
          amount: item.amount,
          billing: item.billing === 'monthly' || item.billing === 'yearly' ? item.billing : null,
        })),
    })),
  }
}
