// New in W91a (the staff app's Orders page; brief items 3, 4 and 5; the lead's notes of 2 Dec, gaps 3 to 5): an order
// as the Orders page opens it, for GET /api/v1/staff/orders/:orderId/detail. A read: nothing is written. Any active
// staff member, through the admin read helper, as the lines read.
//
//  - Every line. The lines read's rows (listOrderLines, unchanged: their names and the event line's sentence), and the
//    add-ons bought with a booking, which live in addon_order_lines and were never listed (gap 3: a £5 add-on counted in
//    the total but not among the items). Each add-on comes straight after its booking's line when that line is on this
//    order; an add-on whose booking's line is on another order (add-ons bought on their own, by Add Guest) comes last.
//    A booking line lists the booking's places (who, and how each was paid) when it is the booking's first line; a
//    later one (an added guest, a dearer move, a settle) names the order whose line lists them.
//  - What each line adds to the total (`counts_for`). An add-on on a credit adds nothing. On an order written before
//    W05c (the old createOrder counted paid add-ons inside the session line) neither does a paid add-on, by the refund
//    rules' own test (bookings/money-left.ts, ADDONS_INSIDE_LINE). Their sum against the order's total is said
//    (`lines_add_up`), never made to fit: an order whose lines don't add up shows it.
//  - How it was paid, in parts (gap 4: a gift card's £40 and a card's £20 shown as one payment). The card figures are
//    the refund rules' own (loadOrderCardPortion: the order's card payment and, for a membership paid by a payment of
//    its own (Q40), that one too, each with the card money already back on it); the cash the same (CASH_LEFT_SQL: the
//    cash paid and the cash handed back); each gift card by its last four characters (L12); store credit; the credits by
//    where they came from; the discount code. The money parts' sum against the total less the discount is said
//    (`paid_adds_up`). Store credit given back on refunds is one figure (`given_back_as_store_credit`): a refund that
//    isn't card or cash goes to store credit whatever part the money came from.
//  - Delivery or collection (gap 5). An order with a delivery address is posted (Standard or Express, from its
//    `order.create` row, the one place that is recorded); an order with a product and no address is collected at the
//    club. Its postage line is the delivery charge, named with the method.
//  - W104: what it hands over at the club, whether any is still here, and when staff pressed Ready to collect
//    (ready-to-collect.ts): what the panel's button is drawn from.
import 'server-only'
import type { OrderDetailDelivery, OrderDetailLine, OrderDetailPayment, OrderDetailPlace, OrderDetailRouteOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { isUuid } from '@/server/rules/admin/locks'
import { adminRead } from '@/server/rules/admin/read'
import type { AdminActor } from '@/server/rules/admin/refusal'
import { loadOrderCardPortion } from '@/server/rules/bookings/money-left'
import { addonRefundSummary, listOrderLines, staffReader } from './admin'
import { ORDER_DETAIL_WORDS } from './admin-failure-messages'
import { COLLECTS_SQL, PAID_ORDER_SQL, READY_AT_SQL, STILL_HERE_SQL } from './ready-to-collect'
import { orderCashFigures } from './refund-lines'

const WORDS = ORDER_DETAIL_WORDS
const READ = 'orders.detail'
const round2 = (n: number): number => Math.round(n * 100) / 100
const amount = (value: string | null | undefined): number => Number.parseFloat(value ?? '0') || 0
const money = (n: number): string => round2(n).toFixed(2)
const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005

/** The order itself: its number, total, how its card was recorded, its address, its postage method and its store credit. Exported for the test. */
export const ORDER_DETAIL_ORDER_SQL = `
SELECT o.id, 'PAD-' || o.order_number AS order_number, o.order_total::text AS order_total,
       COALESCE(o.discount_amount, 0)::text AS discount_amount, o.promo_code, o.payment_method,
       (o.stripe_payment_intent_id IS NOT NULL OR o.reader_payment->>'method' = 'reader' OR COALESCE(o.reader_payment ? 'payment_intent_id', false)
        OR o.payment_method IN ('card', 'reader')) AS card_payment,
       o.reader_payment->>'method' AS record_method,
       o.reader_payment->'card'->>'brand' AS card_brand, o.reader_payment->'card'->>'last4' AS card_last4,
       o.reader_payment->'card'->>'wallet' AS card_wallet, o.shipping_address,
       (SELECT a.details->'postage'->>'method' FROM audit_log a
         WHERE a.entity_type = 'order' AND a.entity_id = o.id::text AND a.action = 'order.create'
         ORDER BY a.at DESC LIMIT 1) AS postage_method,
       COALESCE((SELECT -SUM(sct.amount) FROM store_credit_transactions sct
                  WHERE sct.order_id = o.id AND sct.amount < 0 AND sct.reason IN ('redemption', 'redemption_reversal')), 0)::text AS store_credit_used,
       COALESCE((SELECT SUM(sct.amount) FROM store_credit_transactions sct
                  WHERE sct.order_id = o.id AND sct.amount > 0 AND sct.reason IN ('redemption', 'redemption_reversal')), 0)::text AS store_credit_put_back,
       COALESCE((SELECT SUM(sct.amount) FROM store_credit_transactions sct
                  WHERE sct.order_id = o.id AND sct.reason = 'refund'), 0)::text AS given_back_as_store_credit
  FROM orders o
 WHERE o.id = $1::uuid`

/**
 * Each booking line's booking: its session's start, its places (account holder first, as the screens read a booking's
 * seats), and the booking's first line (any order), whose line the places are listed on.
 */
const BOOKING_LINES_SQL = `
SELECT oli.id AS line_id, COALESCE(b.start_time, s.start_time) AS session_start, first.id AS first_line_id, 'PAD-' || fo.order_number AS first_order_number,
       (SELECT json_agg(json_build_object('name', g.guest_name, 'guest_type', g.guest_type, 'unit_price', g.unit_price::text, 'pay_by', g.pay_by)
                        ORDER BY g.created_at, g.id)
          FROM booking_guests g WHERE g.booking_id = b.id) AS places
  FROM order_line_items oli
  JOIN bookings b ON b.id = oli.booking_id
  JOIN sessions s ON s.id = b.session_id
  CROSS JOIN LATERAL (
    SELECT x.id, x.order_id FROM order_line_items x
     WHERE x.booking_id = b.id AND x.item_type = 'booking'
     ORDER BY x.created_at, x.id LIMIT 1
  ) first
  JOIN orders fo ON fo.id = first.order_id
 WHERE oli.order_id = $1::uuid AND oli.item_type = 'booking'`

/** The add-ons the order paid for with a booking, each with the booking line of this order it sits under, if any. */
const ADDON_LINES_SQL = `
SELECT aol.id, aol.booking_id, aol.addon_id, ad.name AS addon_name, aol.quantity, aol.price_at_purchase::text AS unit_price,
       (aol.price_at_purchase * aol.quantity)::text AS line_total, aol.redemption_source, aol.removed_at, aol.created_at,
       aol.refunded_amount::text AS refunded_amount, aol.card_refunded_amount::text AS card_refunded_amount, aol.refund_method,
       (SELECT x.id FROM order_line_items x
         WHERE x.order_id = aol.order_id AND x.booking_id = aol.booking_id AND x.item_type = 'booking'
         ORDER BY x.created_at, x.id LIMIT 1) AS under_line_id
  FROM addon_order_lines aol
  JOIN addons ad ON ad.id = aol.addon_id
 WHERE aol.order_id = $1::uuid
 ORDER BY aol.created_at, aol.id`

/** Each gift card the order took money from, by its last four characters only (L12), in the order they were used. */
const GIFT_CARDS_SQL = `
SELECT right(gc.code, 4) AS last4, SUM(gcr.amount_used)::text AS used
  FROM gift_card_redemptions gcr
  JOIN gift_cards gc ON gc.id = gcr.gift_card_id
 WHERE gcr.order_id = $1::uuid
 GROUP BY gc.id, gc.code
 ORDER BY min(gcr.redeemed_at), gc.id`

/**
 * The places paid with a pass session or a membership credit, on the bookings whose first line is on this order (a
 * credit is taken when the booking is made), counted by where each came from.
 */
const PLACE_CREDITS_SQL = `
SELECT g.pay_by, COALESCE(spt.name, mp.name) AS source_name, count(*)::int AS places
  FROM order_line_items oli
  JOIN bookings b ON b.id = oli.booking_id
  JOIN booking_guests g ON g.booking_id = b.id
  LEFT JOIN customer_session_passes csp ON g.pay_by = 'session_pass_credit' AND csp.id = b.redeemed_session_pass_id
  LEFT JOIN session_pass_types spt ON spt.id = csp.pass_type_id
  LEFT JOIN customer_memberships cm ON g.pay_by = 'membership_credit' AND cm.id = b.redeemed_membership_id
  LEFT JOIN membership_plans mp ON mp.id = cm.plan_id
 WHERE oli.order_id = $1::uuid AND oli.item_type = 'booking'
   AND g.pay_by IN ('session_pass_credit', 'membership_credit')
   AND oli.id = (SELECT x.id FROM order_line_items x WHERE x.booking_id = b.id AND x.item_type = 'booking' ORDER BY x.created_at, x.id LIMIT 1)
 GROUP BY g.pay_by, COALESCE(spt.name, mp.name)
 ORDER BY g.pay_by DESC, COALESCE(spt.name, mp.name)`

/** The add-on credits the order's add-ons took, by the membership's plan. */
const ADDON_CREDITS_SQL = `
SELECT mp.name AS plan_name, SUM(aol.quantity)::int AS credits
  FROM addon_order_lines aol
  LEFT JOIN customer_memberships cm ON cm.id = aol.redeemed_membership_id
  LEFT JOIN membership_plans mp ON mp.id = cm.plan_id
 WHERE aol.order_id = $1::uuid AND aol.redemption_source = 'membership_credit'
 GROUP BY mp.name
 ORDER BY mp.name`

/** W104: what the order hands over at the club, and when it was marked ready. No row when there is nothing, or it isn't paid. */
const COLLECT_SQL = `SELECT ${STILL_HERE_SQL} AS still_here, ${READY_AT_SQL} AS ready_at FROM orders o WHERE o.id = $1::uuid AND ${PAID_ORDER_SQL} AND ${COLLECTS_SQL}`

interface OrderRow extends Record<string, unknown> {
  id: string
  order_number: string | null
  order_total: string
  discount_amount: string
  promo_code: string | null
  payment_method: string | null
  card_payment: boolean | null
  record_method: string | null
  card_brand: string | null
  card_last4: string | null
  card_wallet: string | null
  shipping_address: Record<string, unknown> | null
  postage_method: string | null
  store_credit_used: string
  store_credit_put_back: string
  given_back_as_store_credit: string
}

interface BookingLineRow extends Record<string, unknown> {
  line_id: string
  session_start: string | null
  first_line_id: string
  first_order_number: string | null
  places: OrderDetailPlace[] | null
}

interface AddonLineRow extends Record<string, unknown> {
  id: string
  booking_id: string
  addon_id: string
  addon_name: string
  quantity: number
  unit_price: string
  line_total: string
  redemption_source: string | null
  removed_at: string | null
  created_at: string
  refunded_amount: string
  card_refunded_amount: string
  refund_method: string | null
  under_line_id: string | null
}

const titleCase = (word: string): string => word.split('_').map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part)).join(' ')
const WALLETS: Readonly<Record<string, string>> = { apple_pay: 'Apple Pay', google_pay: 'Google Pay', samsung_pay: 'Samsung Pay', link: 'Link' }
const BRANDS: Readonly<Record<string, string>> = { amex: 'American Express', diners: 'Diners Club', jcb: 'JCB', mastercard: 'Mastercard', unionpay: 'UnionPay', visa: 'Visa' }

/**
 * A card part in words. The card as the order holds it (only a website order holds it): "Card · Visa •••• 4242",
 * "Apple Pay · Visa •••• 4242". Otherwise how it was taken (orders.reader_payment's method): "Saved card", "Card
 * reader", or "Card" (an order the old code placed, which recorded neither).
 */
export function cardPartLabel(method: string | null, card: { brand: string | null; last4: string | null; wallet: string | null }): string {
  const brand = card.brand ? (BRANDS[card.brand] ?? titleCase(card.brand)) : null
  const which = card.last4 ? `${brand ?? WORDS.card} •••• ${card.last4}` : brand
  const wallet = card.wallet ? (WALLETS[card.wallet] ?? titleCase(card.wallet)) : null
  if (!which && !wallet) return method === 'card' ? WORDS.savedCard : method === 'reader' ? WORDS.reader : WORDS.card
  return [wallet ?? WORDS.card, which].filter((part): part is string => part !== null && part !== '').join(' · ')
}

/** The address as the order holds it, or null when it has none to post to (no first line). */
function addressOf(stored: Record<string, unknown> | null): OrderDetailDelivery['address'] {
  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)
  if (!stored || text(stored['line1']) === null) return null
  return { name: text(stored['name']), line1: text(stored['line1']), line2: text(stored['line2']), city: text(stored['city']), postcode: text(stored['postcode']), country: text(stored['country']) }
}

/**
 * getOrderDetail (`GET orders/:orderId/detail`): the order as the Orders page opens it: every line with what it adds to
 * the total, the payment parts, and delivery or collection. Refused NOT_FOUND for an id that names no order.
 */
export async function orderDetail(db: Queryable, orderId: string, actor: AdminActor): Promise<OrderDetailRouteOutput> {
  const notFound = () => new ApiError('NOT_FOUND', WORDS.notFound, { details: { reason: 'order_not_found' } })
  if (!isUuid(orderId)) throw notFound()
  // The lines read first: it checks the staff member, as every read here does again through adminRead.
  const orderLines = await listOrderLines(db, orderId, staffReader(actor))
  const read = <Row extends Record<string, unknown>>(sql: string, times: readonly string[] = []) => adminRead<Row>(db, { name: READ, needs: 'staff', sql, params: [orderId], times }, { actor })
  const order = (await read<OrderRow>(ORDER_DETAIL_ORDER_SQL))[0]
  if (!order) throw notFound()
  const bookingLines = new Map((await read<BookingLineRow>(BOOKING_LINES_SQL, ['session_start'])).map((row) => [row.line_id, row]))
  const addonRows = await read<AddonLineRow>(ADDON_LINES_SQL, ['removed_at', 'created_at'])

  const orderTotal = amount(order.order_total)
  const discount = amount(order.discount_amount)
  // ADDONS_INSIDE_LINE's test: paid add-ons an order written before W05c counted inside its session line.
  const paidAddons = addonRows.filter((row) => row.redemption_source !== 'membership_credit').reduce((sum, row) => sum + amount(row.line_total), 0)
  const orderLinesSum = orderLines.reduce((sum, line) => sum + amount(line.line_total), 0)
  const inside = Math.min(paidAddons, Math.max(orderLinesSum + paidAddons - orderTotal, 0))
  const addonsInSessionLine = inside > 0.005
  const postage = order.postage_method === 'standard' || order.postage_method === 'express' ? order.postage_method : null

  const addonLine = (row: AddonLineRow): OrderDetailLine => {
    const credit = row.redemption_source === 'membership_credit'
    const inSessionLine = !credit && addonsInSessionLine
    return {
      id: row.id,
      order_id: orderId,
      item_type: 'addon',
      quantity: row.quantity,
      unit_price: row.unit_price,
      line_total: row.line_total,
      booking_id: row.booking_id,
      product_variant_id: null,
      membership_plan_id: null,
      session_pass_type_id: null,
      gift_card_id: null,
      addon_id: row.addon_id,
      refunded_at: null,
      refund_method: row.refund_method,
      restocked: null,
      fulfillment_status: null,
      system_unit_price: null,
      price_override_reason: null,
      discount_amount: null,
      service_type_name: null,
      product_name: null,
      product_variant_size: null,
      membership_plan_name: null,
      session_pass_type_name: null,
      gift_card_code: null,
      gift_card_fulfillment_method: null,
      gift_card_picked_up: null,
      gift_card_shipped_at: null,
      addon_name: row.addon_name,
      event_booking_id: null,
      event_name: null,
      event_starts_at: null,
      event_attendees: null,
      event_cancelled_at: null,
      event_cancellation_summary: null,
      // A removed add-on's own sentence, in the words the booking line's summary uses for all of them.
      addon_refund_summary: row.removed_at
        ? addonRefundSummary({ addon_removed_count: 1, addon_refunded: row.refunded_amount, addon_card_refunded: row.card_refunded_amount, addon_credits_returned: row.refund_method === 'credit_returned' ? row.quantity : 0 })
        : null,
      payment_date_change_extra_days: null,
      created_at: row.created_at,
      item_name: row.addon_name,
      source: 'addon_line',
      under_line_id: row.under_line_id,
      places: null,
      session_start: null,
      places_on_order: null,
      addon_redemption_source: row.redemption_source,
      addon_removed_at: row.removed_at,
      addon_in_session_line: inSessionLine,
      counts_for: credit || inSessionLine ? '0.00' : money(amount(row.line_total)),
    }
  }

  const lines: OrderDetailLine[] = []
  const placed = new Set<string>()
  for (const line of orderLines) {
    const booking = line.item_type === 'booking' ? bookingLines.get(line.id) : undefined
    const under = addonRows.filter((row) => row.under_line_id === line.id)
    const first = booking ? booking.first_line_id === line.id : false
    lines.push({
      ...line,
      // Each add-on under this line is listed with its own sentence, so the line's sum of them would say it twice.
      addon_refund_summary: under.length > 0 ? null : line.addon_refund_summary,
      item_name: line.item_type === 'postage' && postage ? WORDS.postage(postage) : line.item_name,
      source: 'order_line',
      under_line_id: null,
      places: booking && first ? (booking.places ?? []) : null,
      session_start: booking?.session_start ?? null,
      places_on_order: booking && !first ? booking.first_order_number : null,
      addon_redemption_source: null,
      addon_removed_at: null,
      addon_in_session_line: false,
      counts_for: money(amount(line.line_total)),
    })
    for (const row of under) {
      lines.push(addonLine(row))
      placed.add(row.id)
    }
  }
  for (const row of addonRows) if (!placed.has(row.id)) lines.push(addonLine(row))
  const linesTotal = lines.reduce((sum, line) => sum + amount(line.counts_for), 0)

  // The payment parts, in the club's payment order: the discount off the total, the credits, store credit, gift cards,
  // then the card and cash.
  const payments: OrderDetailPayment[] = []
  const part = (kind: OrderDetailPayment['kind'], label: string, fields: Partial<Pick<OrderDetailPayment, 'amount' | 'count' | 'refunded' | 'card'>>) =>
    payments.push({ kind, label, amount: fields.amount ?? null, count: fields.count ?? null, refunded: fields.refunded ?? null, card: fields.card ?? null })
  if (discount > 0.005) part('discount', WORDS.discount(order.promo_code), { amount: money(discount) })
  for (const row of await read<{ pay_by: string; source_name: string | null; places: number }>(PLACE_CREDITS_SQL)) {
    if (row.pay_by === 'session_pass_credit') part('pass_credit', WORDS.passCredit(row.places, row.source_name), { count: row.places })
    else part('membership_credit', WORDS.membershipCredit(row.places, row.source_name), { count: row.places })
  }
  for (const row of await read<{ plan_name: string | null; credits: number }>(ADDON_CREDITS_SQL)) part('addon_credit', WORDS.addonCredit(row.credits, row.plan_name), { count: row.credits })
  const storeCredit = amount(order.store_credit_used)
  const putBack = amount(order.store_credit_put_back)
  if (storeCredit > 0.005) part('store_credit', WORDS.storeCredit, { amount: money(storeCredit), ...(putBack > 0.005 ? { refunded: money(putBack) } : {}) })
  let giftCards = 0
  for (const row of await read<{ last4: string; used: string }>(GIFT_CARDS_SQL)) {
    giftCards += amount(row.used)
    part('gift_card', WORDS.giftCard(row.last4), { amount: money(amount(row.used)) })
  }
  let cards = 0
  if (order.card_payment === true) {
    const portion = await loadOrderCardPortion(db, orderId)
    if (portion && portion.cardPortion > 0.005) {
      cards += portion.cardPortion
      const held = { brand: order.card_brand, last4: order.card_last4, wallet: order.card_wallet }
      const anyHeld = held.brand !== null || held.last4 !== null || held.wallet !== null
      // W53 (Q40): an order whose one card payment was its membership's own first invoice says so.
      part('card', portion.cardTookMembership ? WORDS.membershipOwnCard : cardPartLabel(order.record_method, held), { amount: money(portion.cardPortion), refunded: money(portion.alreadyCardRefunded), card: anyHeld ? held : null })
    }
    // W29 (Q40): the membership's first payment, taken beside the order's own, with what has gone back to it.
    if (portion?.membershipPayment && portion.membershipPayment.took > 0.005) {
      cards += portion.membershipPayment.took
      part('card', WORDS.membershipOwnCard, { amount: money(portion.membershipPayment.took), refunded: money(portion.membershipPayment.refunded) })
    }
  }
  let cash = 0
  // Cash only on an order with no card payment (CASH_LEFT_SQL's own condition, and a reader order not yet taken).
  if (order.card_payment !== true) {
    const figures = await orderCashFigures(db, orderId)
    if (figures.paid > 0.005) {
      cash = figures.paid
      part('cash', WORDS.cash, { amount: money(figures.paid), refunded: money(figures.handedBack) })
    }
  }
  const paidTotal = storeCredit + giftCards + cards + cash

  const address = addressOf(order.shipping_address)
  const postageLines = lines.filter((line) => line.item_type === 'postage')
  const charge = postageLines.length > 0 ? money(postageLines.reduce((sum, line) => sum + amount(line.line_total), 0)) : null
  const delivery: OrderDetailDelivery | null = address
    ? { method: 'delivery', address, postage, charge }
    : lines.some((line) => line.item_type === 'product')
      ? { method: 'collection', address: null, postage: null, charge }
      : null
  const [collect] = await read<{ still_here: boolean; ready_at: string | null }>(COLLECT_SQL, ['ready_at'])

  return {
    order_id: order.id,
    order_number: order.order_number,
    order_total: money(orderTotal),
    discount_amount: money(discount),
    lines,
    lines_total: money(linesTotal),
    lines_add_up: same(linesTotal, orderTotal),
    payments,
    paid_total: money(paidTotal),
    paid_adds_up: same(paidTotal, orderTotal - discount),
    given_back_as_store_credit: money(amount(order.given_back_as_store_credit)),
    delivery,
    collect: collect ?? null,
  }
}
