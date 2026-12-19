// Brief W89e (the W89a plan's W89e row; 6.1, 6.2, 7, 8; L11, L12; WQ102, WQ133): one order as its customer sees it,
// for the confirmation page and later the account's order page. A read: nothing is written.
//
// Who may read it is decided before anything is read: the signed-in customer reads only their own orders (any other
// order id, or one that doesn't exist, is not found, in the same words), and a guest only the one order its link token
// opens (the route checks it: link-token.ts). What it never answers (W89a plan 7, L12): a gift card's code (only the
// last four of a code that paid, as the checkout showed it), a date of birth, the customer's store credit balance, or
// anything of another order. The guests' names and emails are on it: the booker typed them. By a link it holds nothing
// of the account as it is today either (W90b2: a membership's renewal card is the order's own card there).
//
// The statuses: a paid order (or one refunded since, in part or whole) is `confirmed` with everything; a pending one
// (still being paid) is `pending` with settle's words and nothing more (the page settles it first, L21); a failed one is
// `not_paid`. An order undone is gone, so not found.
//
// The figures are the database's, summed by Postgres, never in JavaScript: the subtotal is the order's total less its
// postage (every line at its price, before the discount); store credit and gift cards are what this order's own
// redemptions took; what the card paid is the rest. Standard or Express is what T1 recorded on the order's
// `order.create` audit row (the order itself keeps only the postage line's amount).
//
// Brief W92b (the W92 account plan, 5.2 "W92b"): the account's order page reads this for orders placed at the
// Paddock too. Checked on each desk shape (cash, the card reader, the saved card, store credit, a gift card, split,
// refunds, a membership on the reader), it now also says where the order was bought and what paid the rest (card or
// cash), and keeps the lines a desk order can have that a website one can't: a membership line no membership names (a
// payment date change, older sales), and add-ons bought on their own. A gift card says how it goes and whether staff
// have posted it or handed it over; a pass whether it has expired.
//
// WQ199 (a W92b follow-up): a private hire's booking says its price as a whole (`hirePrice`, its booking lines on the
// order that made it), as its places carry none.
//
// W92lmn: the order of a change its customer paid for online says what their store credit and gift card paid too
// (CHANGE_STORE_CREDIT_SQL), though the order itself holds the card's money alone.
//
// W94b (WQ263): and the VAT included in it, for the receipt (`totals.vatIncluded`: ORDER_VATABLE_PENCE_SQL, then vat.ts).
//
// W96: the order that sold a membership goes on saying the plan and billing it sold, whatever the member has changed to
// since; and the order of a change of plan is a membership charge of its own kind.
import 'server-only'
import type { OrderView, OrderViewOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { BOOKING_MOVED } from '@/server/rules/bookings/refunds'
import { MINIMUM_TERM_MONTHS } from '@/server/rules/memberships/cancel'
import { SOLD_BILLING_SQL } from '@/server/rules/memberships/renews-on-sql'
import { eventRevisionSql } from '@/server/rules/email/sql'
import { EXTRA_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_NOW_SQL, LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { vatIncluded } from './vat'
import { ORDER_VIEW_WORDS } from './website-words'

/** Who is reading: the signed-in customer (their own orders only), or a guest whose link token the route checked. */
export type OrderViewer = { customerId: string } | { guestWithToken: true }

/** An ISO time in UTC, from a timestamptz (`placedAt`). */
const utcIso = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * W92b: whether an order (`o`) took a card: the website's payment, or at the Paddock the saved card or the card reader
 * (W91a's test, as orders/order-detail.ts; the account's booking payments use the same, customer/account-bookings.ts).
 */
export const ORDER_PAID_BY_CARD_SQL = `(o.stripe_payment_intent_id IS NOT NULL OR o.reader_payment->>'method' = 'reader' OR COALESCE(o.reader_payment ? 'payment_intent_id', false)
        OR o.payment_method IN ('card', 'reader'))`

/** W92b: what an order (`o`) took in store credit, and in gift cards: `sums` below, and the account's Orders list. */
export const ORDER_STORE_CREDIT_TAKEN_SQL =
  "COALESCE((SELECT -sum(s.amount) FROM store_credit_transactions s WHERE s.order_id = o.id AND s.reason = 'redemption'), 0)::numeric(10,2)"
export const ORDER_GIFT_CARDS_TAKEN_SQL = 'COALESCE((SELECT sum(r.amount_used) FROM gift_card_redemptions r WHERE r.order_id = o.id), 0)::numeric(10,2)'
/**
 * W92b: "Total paid": what was left to pay once the discount, store credit and gift cards had paid their share, from a
 * `sums` holding the two above. The order page and the Orders list say the same figure.
 */
export const ORDER_TOTAL_PAID_SQL = 'GREATEST(o.order_total - COALESCE(o.discount_amount, 0) - sums.store_credit - sums.gift_cards, 0)::numeric(10,2)'

/**
 * W92lmn: what a booking change its customer paid for online (bookings/website-flow.ts) took beside the card, read from
 * the change's own record by its payment. Its order (`o`) holds the card's money alone, as a desk payment's does, and its
 * store credit and gift card are recorded against the booking (reader-flow.ts, finaliseFlowInTransaction), so the refund
 * figures count each once. £0.00 on every other order: one that needed no card holds all of its own money. The order
 * page, its email and the booking's payments (customer/account-bookings.ts) add these, so each says all that was paid.
 */
const changePaidSql = (part: string): string =>
  `COALESCE((SELECT ${part} FROM pending_reader_payments f WHERE f.payment_intent_id = o.stripe_payment_intent_id AND f.snapshot->>'method' = 'website' LIMIT 1), 0)::numeric(10,2)`
export const CHANGE_STORE_CREDIT_SQL = changePaidSql("(f.snapshot->>'store_credit_amount')::numeric")
export const CHANGE_GIFT_CARD_SQL = changePaidSql("(f.snapshot->'gift_card'->>'amount')::numeric")

/**
 * W94b (WQ263): what the order (`o`) charged for what carries VAT, in whole pence, from a `sums` holding the gift cards
 * it sold and a change's store credit and gift card: every line and its postage after the discount (the subtotal less
 * the discount, plus the postage, as the receipt shows them), less the gift cards sold (no VAT until one is spent; a
 * promo code never takes anything off one, so the discount is all on lines that carry VAT). What paid it (a card, store
 * credit, a gift card spent) changes nothing, and nor does a refund since: the order's own figures are as at the sale.
 * A place on a credit is a line of £0.00, so it adds nothing. The VAT in it is `vatIncluded`'s (vat.ts), on the whole.
 */
const ORDER_VATABLE_PENCE_SQL =
  '(GREATEST(o.order_total + sums.change_store_credit + sums.change_gift_card - COALESCE(o.discount_amount, 0) - sums.gift_cards_sold, 0) * 100)::int'

/**
 * W92b: whether the order `orderId` made the booking `bookingId` (SQL expressions): it has the booking's first booking
 * line, as the account's booking payments count a booking's credits (WQ197). A later order with a booking line for it
 * paid towards it (at the Paddock: Add Guest, a payment taken by card, a move to a dearer session).
 */
export const orderMadeBookingSql = (orderId: string, bookingId: string): string =>
  `COALESCE((SELECT f.order_id = ${orderId} FROM order_line_items f WHERE f.booking_id = ${bookingId} AND f.item_type = 'booking'
              ORDER BY f.created_at, f.id LIMIT 1), false)`

/** W92b: a physical gift card (`gc`) posted (staff's Mark Shipped) or handed over (Mark Picked Up). */
export const GIFT_CARD_FULFILLED_SQL = "((gc.fulfillment_method = 'shipping' AND gc.shipped_at IS NOT NULL) OR (gc.fulfillment_method = 'pickup' AND gc.picked_up IS TRUE))"

/**
 * The order, its customer's first name and email, and every figure the totals need, in one statement. `$2`: the
 * signed-in customer (null for a guest whose token fitted). The postage line and the store credit and gift cards this
 * order took are summed here. W92b: where it was bought, and what took the money left to pay: a card when the order
 * took one; otherwise cash when it was recorded as cash, or as split (a gift card beside other money) with no card, as
 * the refund figures count the cash an order took (orders/refund-lines.ts, Q42). Nothing left to pay: neither.
 * W92z2 (the W92z audit's N-closed-order-link): no email once the customer's account is closed (`closed_at`). The order
 * is kept and its emailed link still opens it (400 days), but the record's address is then one nothing can be sent to
 * (customer/close.ts), and that is never answered as theirs.
 */
const ORDER_SQL = `
WITH o AS (
  SELECT o.id, o.customer_id, o.order_number, o.payment_status, o.created_at, o.promo_code, o.discount_amount, o.order_total,
         o.shipping_address, o.reader_payment, o.order_source, o.payment_method, o.stripe_payment_intent_id
    FROM orders o WHERE o.id = $1::uuid AND ($2::uuid IS NULL OR o.customer_id = $2::uuid)
),
sums AS (
  SELECT
    COALESCE((SELECT sum(l.line_total) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'postage'), 0)::numeric(10,2) AS postage,
    (SELECT count(*) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'postage') > 0 AS has_postage,
    ${ORDER_STORE_CREDIT_TAKEN_SQL} AS store_credit,
    ${ORDER_GIFT_CARDS_TAKEN_SQL} AS gift_cards,
    ${CHANGE_STORE_CREDIT_SQL} AS change_store_credit,
    ${CHANGE_GIFT_CARD_SQL} AS change_gift_card,
    COALESCE((SELECT sum(l.line_total) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'gift_card'), 0)::numeric(10,2) AS gift_cards_sold
  FROM o
)
SELECT o.id, 'PAD-' || o.order_number AS order_number, o.payment_status, ${utcIso('o.created_at')} AS placed_at,
       o.promo_code, COALESCE(o.discount_amount, 0)::numeric(10,2)::text AS discount, o.shipping_address, o.reader_payment->'card' AS card,
       c.first_name, CASE WHEN c.closed_at IS NULL THEN c.email END AS email, c.saved_card_brand, c.saved_card_last4,
       (o.order_total - sums.postage + sums.change_store_credit + sums.change_gift_card)::numeric(10,2)::text AS subtotal,
       CASE WHEN sums.has_postage THEN sums.postage::text END AS postage,
       (sums.store_credit + sums.change_store_credit)::numeric(10,2)::text AS store_credit,
       ${ORDER_TOTAL_PAID_SQL}::text AS total_paid,
       ${ORDER_VATABLE_PENCE_SQL} AS vatable_pence,
       (SELECT a.details->'postage'->>'method' FROM audit_log a
         WHERE a.action = 'order.create' AND a.entity_type = 'order' AND a.entity_id = o.id::text
         ORDER BY a.at LIMIT 1) AS postage_method,
       CASE WHEN o.order_source = 'online' THEN 'online' ELSE 'paddock' END AS channel,
       CASE WHEN ${ORDER_TOTAL_PAID_SQL} <= 0 THEN NULL
            WHEN ${ORDER_PAID_BY_CARD_SQL} THEN 'card'
            WHEN o.payment_method IN ('cash', 'split') THEN 'cash' END AS paid_by
  FROM o
  JOIN customers c ON c.id = o.customer_id
  CROSS JOIN sums`

interface OrderRow {
  id: string
  order_number: string
  payment_status: 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded'
  placed_at: string
  promo_code: string | null
  discount: string
  shipping_address: Record<string, unknown> | null
  card: { brand?: string | null; last4?: string | null; wallet?: string | null } | null
  first_name: string
  /** Null: the customer's account is closed (W92z2). */
  email: string | null
  saved_card_brand: string | null
  saved_card_last4: string | null
  subtotal: string
  postage: string | null
  store_credit: string
  total_paid: string
  /** W94b: ORDER_VATABLE_PENCE_SQL. */
  vatable_pence: number
  postage_method: string | null
  channel: 'online' | 'paddock'
  paid_by: 'card' | 'cash' | null
}

/**
 * The gift cards that paid, by the last four of their codes (L12), in the order they were used. W92lmn: or the one a
 * booking change took beside the card, from the change's record (CHANGE_GIFT_CARD_SQL).
 */
const GIFT_CARDS_USED_SQL = `
SELECT used.last4, used.amount FROM (
  SELECT right(gc.code, 4) AS last4, r.amount_used::text AS amount, r.redeemed_at AS at, r.id
    FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id
   WHERE r.order_id = $1::uuid
  UNION ALL
  SELECT right(gc.code, 4), ${CHANGE_GIFT_CARD_SQL}::text, f.created_at, f.id
    FROM orders o
    JOIN pending_reader_payments f ON f.payment_intent_id = o.stripe_payment_intent_id AND f.snapshot->>'method' = 'website'
    JOIN gift_cards gc ON gc.id = (f.snapshot->'gift_card'->>'gift_card_id')::uuid
   WHERE o.id = $1::uuid
) used
 ORDER BY used.at, used.id`

/**
 * The order's products and gift cards bought, in basket order. W92b: a physical gift card is fulfilled once staff mark
 * it shipped (posted) or picked up (collected).
 */
const LINES_SQL = `
SELECT l.id, l.item_type, l.quantity, l.line_total::text AS line_total, (l.refunded_at IS NOT NULL) AS refunded,
       (l.fulfillment_status = 'fulfilled') AS fulfilled,
       p.name AS product_name, p.sanity_product_id, pv.size,
       gc.original_value::text AS gift_card_amount, gc.fulfillment_method, gc.recipient_name, gc.recipient_email,
       (COALESCE(btrim(gc.gift_message), '') <> '') AS with_message,
       ${GIFT_CARD_FULFILLED_SQL} AS gift_card_fulfilled,
       gc.id AS gift_card_id,
       (gc.id IS NOT NULL AND gc.fulfillment_method = 'digital' AND NOT COALESCE(gc.voided, false) AND gc.expiry_date >= ${LONDON_NOW_SQL}::date) AS gift_card_resend
  FROM order_line_items l
  LEFT JOIN product_variants pv ON pv.id = l.product_variant_id
  LEFT JOIN products p ON p.id = pv.product_id
  LEFT JOIN gift_cards gc ON gc.id = l.gift_card_id
 WHERE l.order_id = $1::uuid AND l.item_type IN ('product', 'gift_card')
 ORDER BY l.created_at, l.id`

/** A membership this order sold, by its row (written or patched by T2, which names its line), on the plan it was sold on (W96). */
const MEMBERSHIPS_SQL = `
SELECT mp.name, mp.level, mp.sanity_plan_id, ${SOLD_BILLING_SQL('m')} AS billing_frequency, l.unit_price::text AS price, m.subscription_status,
       to_char(m.start_date, 'YYYY-MM-DD') AS start_date, to_char(m.next_renewal_date, 'YYYY-MM-DD') AS next_renewal_date,
       mp.is_unlimited, mp.sessions_included, COALESCE(mp.addons_included, 0) AS addons_included
  FROM order_line_items l
  JOIN customer_memberships m ON m.order_line_item_id = l.id
  JOIN membership_plans mp ON mp.id = COALESCE(l.membership_plan_id, m.plan_id)
 WHERE l.order_id = $1::uuid AND l.item_type = 'membership'
 ORDER BY l.created_at, l.id`

/** A pass this order sold, by its row. W92b: whether its expiry day has gone by, by London's date. */
const PASSES_SQL = `
SELECT pt.name, pt.level, pt.sanity_pass_type_id, l.unit_price::text AS price, COALESCE(pt.sessions_included, 0) AS sessions,
       p.sessions_remaining, to_char(p.expiry_date, 'YYYY-MM-DD') AS expiry_date, (p.expiry_date < ${LONDON_NOW_SQL}::date) AS expired
  FROM order_line_items l
  JOIN customer_session_passes p ON p.order_line_item_id = l.id
  JOIN session_pass_types pt ON pt.id = p.pass_type_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'session_pass'
 ORDER BY l.created_at, l.id`

/**
 * W92b: the membership lines that sold no membership of their own (no membership names the line): a payment date
 * change or a change of plan (W96; its row names the order), or a sale at the Paddock whose membership isn't on the account. Never the change's
 * staff fields (who, the override reason, any failure words).
 */
const MEMBERSHIP_CHARGES_SQL = `
SELECT mp.name, l.line_total::text AS price, (l.refunded_at IS NOT NULL) AS refunded,
       (SELECT to_char(d.new_renewal_date, 'YYYY-MM-DD') FROM membership_payment_date_changes d
         WHERE d.order_id = l.order_id ORDER BY d.created_at DESC, d.id LIMIT 1) AS new_payment_date,
       EXISTS (SELECT 1 FROM membership_plan_changes pc WHERE pc.order_id = l.order_id) AS plan_change
  FROM order_line_items l
  LEFT JOIN membership_plans mp ON mp.id = l.membership_plan_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'membership'
   AND NOT EXISTS (SELECT 1 FROM customer_memberships m WHERE m.order_line_item_id = l.id)
 ORDER BY l.created_at, l.id`

/** W92b: the add-ons this order bought on their own, on no booking (an add-on for a booking is an add-on line of it). */
const STANDALONE_ADDONS_SQL = `
SELECT a.name, a.sanity_addon_id, l.quantity, l.line_total::text AS price, (l.refunded_at IS NOT NULL) AS refunded
  FROM order_line_items l
  JOIN addons a ON a.id = l.addon_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'addon' AND l.booking_id IS NULL
 ORDER BY l.created_at, l.id`

/**
 * W94a (WQ257): a booking's calendar revision, the .ics SEQUENCE (an int): the times it has been moved, one `booking.move`
 * row each (bookings/move.ts writes it with the move, or bookings/refunds.ts once a cheaper one's refund is settled). Only
 * a move changes a booking's time (a session's own time can't change while it has bookings: sessions/admin.ts), and the
 * rows are never taken out, so the count only goes up. A move undone after its row (a card refused) counts too: a
 * revision with the old times, still newer than the file before it. `booking`: the booking's id, as SQL. Declared before
 * the statements that use it (they are made when this file loads).
 */
export const calendarRevisionSql = (booking: string): string =>
  `(SELECT count(*) FROM audit_log rev WHERE rev.action = '${BOOKING_MOVED}' AND rev.entity_type = 'booking' AND rev.entity_id = ${booking}::text)::int`

/** W92p (item 4): an event's calendar revision (email/sql.ts, where the queue of its moved emails reads it too). */
export { eventRevisionSql }

/**
 * The session bookings this order made (its booking lines) or added to (its add-ons), soonest first. `own`: this
 * order made it, so its places are shown. W92b: the order that made a booking is the one with its first booking line
 * (as the account's booking payments say, WQ197); a later order with a booking line for it (at the Paddock: Add Guest,
 * a payment taken by card, a move to a dearer session) paid `paid_towards` it, and shows no places (they, and their
 * credits, are the making order's). W92lmn: a change paid for online adds one thing at a time, so what its store credit
 * and gift card paid is the booking line's too when it has one (a guest, a move, a booking paid for); add-ons alone have
 * none, and say their own whole prices.
 */
const BOOKINGS_SQL = `
SELECT b.id, ${SESSION_NAME_SQL} AS name, st.sanity_service_type_id, st.booking_type, ${londonIso('s.start_time')} AS starts_at, ${londonIso('s.end_time')} AS ends_at,
       ${calendarRevisionSql('b.id')} AS revision,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, sb.name AS band, b.party_size, b.status,
       (b.status <> 'cancelled' AND s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming,
       ${orderMadeBookingSql('$1::uuid', 'b.id')} AS own,
       (SELECT (sum(l.line_total) + max(${CHANGE_STORE_CREDIT_SQL}) + max(${CHANGE_GIFT_CARD_SQL}))::numeric(10,2)::text
          FROM order_line_items l JOIN orders o ON o.id = l.order_id
         WHERE l.order_id = $1::uuid AND l.booking_id = b.id AND l.item_type = 'booking') AS booking_lines_total
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
  LEFT JOIN session_bands sb ON sb.id = COALESCE(b.band_id, s.band_id)
 WHERE b.id IN (SELECT l.booking_id FROM order_line_items l WHERE l.order_id = $1::uuid AND l.booking_id IS NOT NULL
                UNION SELECT aol.booking_id FROM addon_order_lines aol WHERE aol.order_id = $1::uuid)
 ORDER BY s.start_time, b.id`

/** The places on the bookings this order made: the account holder's first, then as written. Never a date of birth. */
const SEATS_SQL = `
SELECT bg.booking_id, (bg.guest_type = 'account_holder') AS holder, bg.guest_name, bg.guest_email, bg.unit_price::text AS unit_price,
       bg.pay_by, (bg.waiver_accepted IS TRUE) AS waiver_signed
  FROM booking_guests bg
 WHERE bg.booking_id = ANY($1::uuid[])
 ORDER BY bg.booking_id, (bg.guest_type = 'account_holder') DESC, bg.created_at, bg.id`

/** The add-ons this order bought, on their bookings. */
const ADDONS_SQL = `
SELECT aol.booking_id, a.name, a.sanity_addon_id, aol.quantity, (aol.price_at_purchase * aol.quantity)::text AS price,
       (aol.redemption_source = 'membership_credit') AS credit, aol.prepared, (aol.removed_at IS NOT NULL) AS removed
  FROM addon_order_lines aol
  JOIN addons a ON a.id = aol.addon_id
 WHERE aol.order_id = $1::uuid
 ORDER BY aol.created_at, aol.id`

/**
 * W92b: a place an event booking (`eb`) holds, as the account's event page says it (customer/account-bookings.ts): still
 * booked, or, once the booking is cancelled, cancelled with it. A cancelled booking keeps no places of its own.
 */
const PLACE_HELD_SQL = '(ea.cancelled_at IS NULL OR (eb.status = \'cancelled\' AND ea.cancelled_at >= eb.cancelled_at))'

/** The event bookings this order made, soonest first. W92b: a cancelled one's places are those it held (PLACE_HELD_SQL). */
const EVENTS_SQL = `
SELECT eb.id, e.name, e.sanity_event_id, ${londonIso('e.starts_at')} AS starts_at, ${londonIso('e.ends_at')} AS ends_at,
       CASE WHEN eb.status = 'cancelled' THEN (SELECT count(*)::int FROM event_attendees ea WHERE ea.event_booking_id = eb.id AND ${PLACE_HELD_SQL})
            ELSE eb.places END AS places, eb.status,
       (eb.status <> 'cancelled' AND e.starts_at IS NOT NULL AND e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming,
       ${eventRevisionSql('e.id')} AS revision
  FROM order_line_items l
  JOIN event_bookings eb ON eb.id = l.event_booking_id
  JOIN events e ON e.id = eb.event_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'event'
 ORDER BY e.starts_at NULLS LAST, l.created_at, eb.id`

/**
 * Their places: the account holder's first. The event's own waiver counts only at its current version. W90d4 (WQ178):
 * the standard waiver (the Sauna & Cold Plunge Disclaimer) is said only for an event that asks for it
 * (events.needs_disclaimer), or for a place that signed one before the event's switch went off (it stays signed);
 * otherwise null: nothing was asked.
 */
const ATTENDEES_SQL = `
SELECT ea.event_booking_id, (ea.attendee_type = 'account_holder') AS holder, ea.name, ea.email, ea.unit_price::text AS unit_price,
       ea.price_level, CASE WHEN e.needs_disclaimer OR ea.waiver_accepted THEN ea.waiver_accepted END AS waiver_signed,
       CASE WHEN e.has_extra_waiver THEN NOT ${EXTRA_WAIVER_OUTSTANDING_SQL} END AS event_waiver_signed,
       (NOT ${PLACE_HELD_SQL}) AS cancelled
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
 WHERE ea.event_booking_id = ANY($1::uuid[])
 ORDER BY ea.event_booking_id, (ea.attendee_type = 'account_holder') DESC, ea.created_at, ea.id`

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

/** The order's delivery: none when nothing is collected or posted; posted when it has an address (WQ95: UK only). */
function deliveryOf(row: OrderRow, physical: boolean): OrderView['delivery'] {
  if (!physical) return null
  const address = row.shipping_address
  const line1 = textOrNull(address?.['line1'])
  if (!address || !line1) return { method: 'collect', address: null }
  const method = row.postage_method === 'standard' || row.postage_method === 'express' ? row.postage_method : null
  return {
    method,
    address: {
      name: textOrNull(address['name']),
      line1,
      line2: textOrNull(address['line2']),
      city: textOrNull(address['city']) ?? '',
      postcode: textOrNull(address['postcode']) ?? '',
      country: textOrNull(address['country']),
    },
  }
}

type CalendarFacts = OrderView['bookings'][number]['calendar']

/**
 * Add to calendar's facts for one booking or event (W89a plan 6.2): its own id as the .ics UID (so a second download
 * updates the same entry), its name, and its times. Exported for the waiver read, which gives the same. W94a (WQ257):
 * and its revision (`sequence`), as `calendarRevisionSql` counts it for a booking; W92p (item 4): and `eventRevisionSql`
 * for an event, whose start or end staff can change (it was 0 before). The account's pages, the order confirmation and
 * the moved and cancel emails (email/compose.ts) all make their file from these.
 */
export const calendarFacts = (kind: 'booking' | 'event', id: string, title: string, startsAt: string, endsAt: string | null, sequence: number): CalendarFacts => ({
  uid: `${kind}-${id}@thepaddockwellnessclub.co.uk`,
  title,
  startsAt,
  endsAt,
  sequence,
})

/**
 * GET /api/v1/customer/orders/:orderId and POST /api/v1/shop/orders/:orderId/view: one order as its customer sees it.
 * A guest's route has already checked the order's link token; the customer's passes their id, so another customer's
 * order is not found.
 */
export async function readOrderView(db: Queryable, orderId: string, viewer: OrderViewer): Promise<OrderViewOutput> {
  const customerId = 'customerId' in viewer ? viewer.customerId : null
  const [row] = await db.query<OrderRow>(ORDER_SQL, [orderId, customerId])
  if (!row) throw new ApiError('NOT_FOUND', ORDER_VIEW_WORDS.not_found)
  const head = { orderId: row.id, orderNumber: row.order_number }
  if (row.payment_status === 'pending') return { ...head, status: 'pending', message: ORDER_VIEW_WORDS.pending, order: null }
  if (row.payment_status === 'failed') return { ...head, status: 'not_paid', message: ORDER_VIEW_WORDS.not_paid, order: null }

  const [giftCardsUsed, lines, memberships, membershipCharges, passes, bookings, addons, standaloneAddOns, events] = [
    await db.query<{ last4: string; amount: string }>(GIFT_CARDS_USED_SQL, [orderId]),
    await db.query<LineRow>(LINES_SQL, [orderId]),
    await db.query<MembershipRow>(MEMBERSHIPS_SQL, [orderId]),
    await db.query<MembershipChargeRow>(MEMBERSHIP_CHARGES_SQL, [orderId]),
    await db.query<PassRow>(PASSES_SQL, [orderId]),
    await db.query<BookingRow>(BOOKINGS_SQL, [orderId]),
    await db.query<AddonRow>(ADDONS_SQL, [orderId]),
    await db.query<StandaloneAddOnRow>(STANDALONE_ADDONS_SQL, [orderId]),
    await db.query<EventRow>(EVENTS_SQL, [orderId]),
  ]
  const ownBookings = bookings.filter((booking) => booking.own).map((booking) => booking.id)
  const seats = ownBookings.length > 0 ? await db.query<SeatRow>(SEATS_SQL, [ownBookings]) : []
  const attendees = events.length > 0 ? await db.query<AttendeeRow>(ATTENDEES_SQL, [events.map((event) => event.id)]) : []

  const products = lines.filter((line) => line.item_type === 'product')
  const giftCards = lines.filter((line) => line.item_type === 'gift_card')
  const physical = products.length > 0 || giftCards.some((line) => line.fulfillment_method === 'shipping' || line.fulfillment_method === 'pickup')
  const card = row.card && (row.card.last4 || row.card.brand) ? { brand: row.card.brand ?? null, last4: row.card.last4 ?? null, wallet: row.card.wallet ?? null } : null
  // W90b2 (the W90b review's S8): the card a membership renews on. Signed in, it is the account's saved card today
  // (theirs to see). By a link (400 days, and emails get forwarded) it is only ever the order's own: the card that paid
  // it or that it saved (T2 keeps it on the order), or none; never a card saved on the account since.
  const renewalCard =
    customerId !== null
      ? row.saved_card_last4
        ? { brand: row.saved_card_brand, last4: row.saved_card_last4 }
        : null
      : card?.last4
        ? { brand: card.brand, last4: card.last4 }
        : null
  const postageMethod = row.postage_method === 'standard' || row.postage_method === 'express' ? row.postage_method : null

  const order: OrderView = {
    placedAt: row.placed_at,
    payment: row.payment_status,
    channel: row.channel,
    paidBy: row.paid_by,
    customer: { firstName: row.first_name, email: row.email },
    memberships: memberships.map((m) => ({
      name: m.name,
      level: m.level,
      sanityPlanId: m.sanity_plan_id,
      billing: m.billing_frequency === 'monthly' || m.billing_frequency === 'yearly' ? m.billing_frequency : null,
      price: m.price,
      status: m.subscription_status,
      startDate: m.start_date,
      nextPaymentDate: m.next_renewal_date,
      minimumTermMonths: m.billing_frequency === 'yearly' ? null : MINIMUM_TERM_MONTHS,
      sessionsPerMonth: m.is_unlimited ? null : (m.sessions_included ?? 0),
      unlimited: m.is_unlimited,
      addOnsPerMonth: m.addons_included,
      renewalCard,
    })),
    membershipCharges: membershipCharges.map((charge) => ({
      kind: charge.plan_change ? 'plan_change' : charge.new_payment_date === null ? 'membership' : 'payment_date_change',
      name: charge.name,
      price: charge.price,
      refunded: charge.refunded,
      newPaymentDate: charge.new_payment_date,
    })),
    passes: passes.map((p) => ({
      name: p.name,
      level: p.level,
      sanityPassTypeId: p.sanity_pass_type_id,
      price: p.price,
      sessions: p.sessions,
      sessionsLeft: p.sessions_remaining,
      expiryDate: p.expiry_date,
      expired: p.expired,
    })),
    bookings: bookings.map((b) => ({
      bookingId: b.id,
      name: b.name,
      sanityServiceTypeId: b.sanity_service_type_id,
      startsAt: b.starts_at,
      endsAt: b.ends_at,
      minutes: b.minutes,
      type: b.booking_type === 'public' || b.booking_type === 'private' ? b.booking_type : null,
      band: b.band,
      people: b.party_size,
      status: b.status,
      upcoming: b.upcoming,
      seats: seats
        .filter((seat) => seat.booking_id === b.id)
        .map((seat) => ({
          holder: seat.holder,
          name: seat.guest_name,
          email: seat.guest_email,
          price: seat.unit_price,
          paidBy: seat.pay_by,
          waiverSigned: seat.waiver_signed,
        })),
      paidTowards: b.own ? null : b.booking_lines_total,
      // WQ199: a private hire is priced as a whole (its places carry no price): its price is the booking lines of the
      // order that made it.
      hirePrice: b.own && b.booking_type === 'private' ? b.booking_lines_total : null,
      addons: addons
        .filter((addon) => addon.booking_id === b.id)
        .map((addon) => ({ name: addon.name, sanityAddonId: addon.sanity_addon_id, quantity: addon.quantity, price: addon.price, credit: addon.credit, prepared: addon.prepared, removed: addon.removed })),
      calendar: calendarFacts('booking', b.id, b.name, b.starts_at, b.ends_at, b.revision),
    })),
    events: events.map((e) => ({
      eventBookingId: e.id,
      name: e.name,
      sanityEventId: e.sanity_event_id,
      startsAt: e.starts_at,
      endsAt: e.ends_at,
      places: e.places,
      status: e.status,
      upcoming: e.upcoming,
      attendees: attendees
        .filter((attendee) => attendee.event_booking_id === e.id)
        .map((attendee) => ({
          holder: attendee.holder,
          name: attendee.name,
          email: attendee.email,
          price: attendee.unit_price,
          priceLevel: attendee.price_level,
          waiverSigned: attendee.waiver_signed,
          eventWaiverSigned: attendee.event_waiver_signed,
          cancelled: attendee.cancelled,
        })),
      calendar: e.starts_at ? calendarFacts('event', e.id, e.name, e.starts_at, e.ends_at, e.revision) : null,
    })),
    products: products.map((line) => ({
      name: line.product_name ?? '',
      sanityProductId: line.sanity_product_id,
      size: line.size,
      quantity: line.quantity,
      price: line.line_total,
      fulfilled: line.fulfilled === true,
      refunded: line.refunded,
    })),
    standaloneAddOns: standaloneAddOns.map((addOn) => ({
      name: addOn.name,
      sanityAddonId: addOn.sanity_addon_id,
      quantity: addOn.quantity,
      price: addOn.price,
      refunded: addOn.refunded,
    })),
    giftCards: giftCards.map((line) => ({
      amount: line.gift_card_amount ?? line.line_total,
      format: line.fulfillment_method === 'shipping' || line.fulfillment_method === 'pickup' ? 'physical' : 'digital',
      sentBy: line.fulfillment_method === 'shipping' ? 'post' : line.fulfillment_method === 'pickup' ? 'collect' : 'email',
      fulfilled: line.gift_card_fulfilled === true,
      recipientName: line.recipient_name,
      recipientEmail: line.recipient_email,
      withMessage: line.with_message === true,
      refunded: line.refunded,
      // W92e: Resend gift card's (the account's order page). A refunded line's card can't be sent again either.
      giftCardId: line.gift_card_id,
      resend: line.gift_card_resend === true && !line.refunded,
    })),
    delivery: deliveryOf(row, physical),
    totals: {
      subtotal: row.subtotal,
      discount: row.discount,
      promoCode: row.promo_code,
      postage: row.postage === null ? null : { method: postageMethod, amount: row.postage },
      sessionCredits: seats.filter((seat) => seat.pay_by === 'membership_credit' || seat.pay_by === 'session_pass_credit').length,
      addOnCredits: addons.filter((addon) => addon.credit && !addon.removed).reduce((sum, addon) => sum + addon.quantity, 0),
      storeCredit: row.store_credit,
      giftCards: giftCardsUsed.map((used) => ({ last4: used.last4, amount: used.amount })),
      totalPaid: row.total_paid,
      vatIncluded: vatIncluded(row.vatable_pence),
    },
    card,
  }
  return { ...head, status: 'confirmed', order }
}

interface LineRow {
  id: string
  item_type: 'product' | 'gift_card'
  quantity: number
  line_total: string
  refunded: boolean
  fulfilled: boolean | null
  product_name: string | null
  sanity_product_id: string | null
  size: string | null
  gift_card_amount: string | null
  fulfillment_method: string | null
  recipient_name: string | null
  recipient_email: string | null
  with_message: boolean | null
  gift_card_fulfilled: boolean | null
  gift_card_id: string | null
  gift_card_resend: boolean | null
}

interface MembershipChargeRow {
  name: string | null
  price: string
  refunded: boolean
  new_payment_date: string | null
  plan_change: boolean
}

interface StandaloneAddOnRow {
  name: string
  sanity_addon_id: string | null
  quantity: number
  price: string
  refunded: boolean
}

interface MembershipRow {
  name: string
  level: string | null
  sanity_plan_id: string | null
  billing_frequency: string | null
  price: string
  subscription_status: 'active' | 'paused' | 'cancelled' | 'past_due' | null
  start_date: string
  next_renewal_date: string | null
  is_unlimited: boolean
  sessions_included: number | null
  addons_included: number
}

interface PassRow {
  name: string
  level: string
  sanity_pass_type_id: string | null
  price: string
  sessions: number
  sessions_remaining: number
  expiry_date: string
  expired: boolean
}

interface BookingRow {
  id: string
  name: string
  sanity_service_type_id: string | null
  booking_type: string | null
  starts_at: string
  ends_at: string
  /** W94a: its calendar revision (calendarRevisionSql). */
  revision: number
  minutes: number
  band: string | null
  party_size: number
  status: OrderView['bookings'][number]['status']
  upcoming: boolean
  own: boolean
  booking_lines_total: string | null
}

interface SeatRow {
  booking_id: string
  holder: boolean
  guest_name: string
  guest_email: string | null
  unit_price: string | null
  pay_by: 'paid' | 'membership_credit' | 'session_pass_credit' | null
  waiver_signed: boolean
}

interface AddonRow {
  booking_id: string
  name: string
  sanity_addon_id: string | null
  quantity: number
  price: string
  credit: boolean
  prepared: boolean
  removed: boolean
}

interface EventRow {
  id: string
  name: string
  sanity_event_id: string | null
  starts_at: string | null
  ends_at: string | null
  places: number
  status: 'pending' | 'confirmed' | 'cancelled'
  upcoming: boolean
  /** W92p: its calendar revision (eventRevisionSql). */
  revision: number
}

interface AttendeeRow {
  event_booking_id: string
  holder: boolean
  name: string
  email: string | null
  unit_price: string
  price_level: 'public' | 'pre_herd' | 'herd'
  /** W90d4 (WQ178): null when the event doesn't ask for the standard waiver and the place never signed one. */
  waiver_signed: boolean | null
  event_waiver_signed: boolean | null
  cancelled: boolean
}
