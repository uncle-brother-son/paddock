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
import 'server-only'
import type { OrderView, OrderViewOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { MINIMUM_TERM_MONTHS } from '@/server/rules/memberships/cancel'
import { EXTRA_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { ORDER_VIEW_WORDS } from './website-words'

/** Who is reading: the signed-in customer (their own orders only), or a guest whose link token the route checked. */
export type OrderViewer = { customerId: string } | { guestWithToken: true }

/** An ISO time in UTC, from a timestamptz (`placedAt`). */
const utcIso = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * The order, its customer's first name and email, and every figure the totals need, in one statement. `$2`: the
 * signed-in customer (null for a guest whose token fitted). The postage line and the store credit and gift cards this
 * order took are summed here.
 */
const ORDER_SQL = `
WITH o AS (
  SELECT o.id, o.customer_id, o.order_number, o.payment_status, o.created_at, o.promo_code, o.discount_amount, o.order_total,
         o.shipping_address, o.reader_payment
    FROM orders o WHERE o.id = $1::uuid AND ($2::uuid IS NULL OR o.customer_id = $2::uuid)
),
sums AS (
  SELECT
    COALESCE((SELECT sum(l.line_total) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'postage'), 0)::numeric(10,2) AS postage,
    (SELECT count(*) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'postage') > 0 AS has_postage,
    COALESCE((SELECT -sum(s.amount) FROM store_credit_transactions s WHERE s.order_id = o.id AND s.reason = 'redemption'), 0)::numeric(10,2) AS store_credit,
    COALESCE((SELECT sum(r.amount_used) FROM gift_card_redemptions r WHERE r.order_id = o.id), 0)::numeric(10,2) AS gift_cards
  FROM o
)
SELECT o.id, 'PAD-' || o.order_number AS order_number, o.payment_status, ${utcIso('o.created_at')} AS placed_at,
       o.promo_code, COALESCE(o.discount_amount, 0)::numeric(10,2)::text AS discount, o.shipping_address, o.reader_payment->'card' AS card,
       c.first_name, c.email, c.saved_card_brand, c.saved_card_last4,
       (o.order_total - sums.postage)::numeric(10,2)::text AS subtotal,
       CASE WHEN sums.has_postage THEN sums.postage::text END AS postage,
       sums.store_credit::text AS store_credit,
       GREATEST(o.order_total - COALESCE(o.discount_amount, 0) - sums.store_credit - sums.gift_cards, 0)::numeric(10,2)::text AS total_paid,
       (SELECT a.details->'postage'->>'method' FROM audit_log a
         WHERE a.action = 'order.create' AND a.entity_type = 'order' AND a.entity_id = o.id::text
         ORDER BY a.at LIMIT 1) AS postage_method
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
  email: string
  saved_card_brand: string | null
  saved_card_last4: string | null
  subtotal: string
  postage: string | null
  store_credit: string
  total_paid: string
  postage_method: string | null
}

/** The gift cards that paid, by the last four of their codes (L12), in the order they were used. */
const GIFT_CARDS_USED_SQL = `
SELECT right(gc.code, 4) AS last4, r.amount_used::text AS amount
  FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id
 WHERE r.order_id = $1::uuid
 ORDER BY r.redeemed_at, r.id`

/** The order's lines that aren't a booking's (products, gift cards bought, a membership, a pass), in basket order. */
const LINES_SQL = `
SELECT l.id, l.item_type, l.quantity, l.line_total::text AS line_total, (l.refunded_at IS NOT NULL) AS refunded,
       (l.fulfillment_status = 'fulfilled') AS fulfilled,
       p.name AS product_name, p.sanity_product_id, pv.size,
       gc.original_value::text AS gift_card_amount, gc.fulfillment_method, gc.recipient_name, gc.recipient_email,
       (COALESCE(btrim(gc.gift_message), '') <> '') AS with_message
  FROM order_line_items l
  LEFT JOIN product_variants pv ON pv.id = l.product_variant_id
  LEFT JOIN products p ON p.id = pv.product_id
  LEFT JOIN gift_cards gc ON gc.id = l.gift_card_id
 WHERE l.order_id = $1::uuid AND l.item_type IN ('product', 'gift_card')
 ORDER BY l.created_at, l.id`

/** A membership this order sold, by its row (written or patched by T2, which names its line). */
const MEMBERSHIPS_SQL = `
SELECT mp.name, mp.level, mp.sanity_plan_id, m.billing_frequency, l.unit_price::text AS price, m.subscription_status,
       to_char(m.start_date, 'YYYY-MM-DD') AS start_date, to_char(m.next_renewal_date, 'YYYY-MM-DD') AS next_renewal_date,
       mp.is_unlimited, mp.sessions_included, COALESCE(mp.addons_included, 0) AS addons_included
  FROM order_line_items l
  JOIN customer_memberships m ON m.order_line_item_id = l.id
  JOIN membership_plans mp ON mp.id = m.plan_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'membership'
 ORDER BY l.created_at, l.id`

/** A pass this order sold, by its row. */
const PASSES_SQL = `
SELECT pt.name, pt.level, pt.sanity_pass_type_id, l.unit_price::text AS price, COALESCE(pt.sessions_included, 0) AS sessions,
       p.sessions_remaining, to_char(p.expiry_date, 'YYYY-MM-DD') AS expiry_date
  FROM order_line_items l
  JOIN customer_session_passes p ON p.order_line_item_id = l.id
  JOIN session_pass_types pt ON pt.id = p.pass_type_id
 WHERE l.order_id = $1::uuid AND l.item_type = 'session_pass'
 ORDER BY l.created_at, l.id`

/**
 * The session bookings this order made (its booking lines) or added to (its add-ons), soonest first. `own`: this
 * order made it, so its places are shown.
 */
const BOOKINGS_SQL = `
SELECT b.id, st.name, st.sanity_service_type_id, st.booking_type, ${londonIso('s.start_time')} AS starts_at, ${londonIso('s.end_time')} AS ends_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, sb.name AS band, b.party_size, b.status,
       (b.status <> 'cancelled' AND s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming,
       EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = $1::uuid AND l.booking_id = b.id AND l.item_type = 'booking') AS own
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

/** The event bookings this order made, soonest first. */
const EVENTS_SQL = `
SELECT eb.id, e.name, e.sanity_event_id, ${londonIso('e.starts_at')} AS starts_at, ${londonIso('e.ends_at')} AS ends_at, eb.places, eb.status,
       (eb.status <> 'cancelled' AND e.starts_at IS NOT NULL AND e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming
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
       (ea.cancelled_at IS NOT NULL) AS cancelled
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
 * updates the same entry), its name, and its times. Exported for the waiver read, which gives the same.
 */
export const calendarFacts = (kind: 'booking' | 'event', id: string, title: string, startsAt: string, endsAt: string | null): CalendarFacts => ({
  uid: `${kind}-${id}@thepaddockwellness.co.uk`,
  title,
  startsAt,
  endsAt,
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

  const [giftCardsUsed, lines, memberships, passes, bookings, addons, events] = [
    await db.query<{ last4: string; amount: string }>(GIFT_CARDS_USED_SQL, [orderId]),
    await db.query<LineRow>(LINES_SQL, [orderId]),
    await db.query<MembershipRow>(MEMBERSHIPS_SQL, [orderId]),
    await db.query<PassRow>(PASSES_SQL, [orderId]),
    await db.query<BookingRow>(BOOKINGS_SQL, [orderId]),
    await db.query<AddonRow>(ADDONS_SQL, [orderId]),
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
    passes: passes.map((p) => ({
      name: p.name,
      level: p.level,
      sanityPassTypeId: p.sanity_pass_type_id,
      price: p.price,
      sessions: p.sessions,
      sessionsLeft: p.sessions_remaining,
      expiryDate: p.expiry_date,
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
      addons: addons
        .filter((addon) => addon.booking_id === b.id)
        .map((addon) => ({ name: addon.name, sanityAddonId: addon.sanity_addon_id, quantity: addon.quantity, price: addon.price, credit: addon.credit, prepared: addon.prepared, removed: addon.removed })),
      calendar: calendarFacts('booking', b.id, b.name, b.starts_at, b.ends_at),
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
      calendar: e.starts_at ? calendarFacts('event', e.id, e.name, e.starts_at, e.ends_at) : null,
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
    giftCards: giftCards.map((line) => ({
      amount: line.gift_card_amount ?? line.line_total,
      format: line.fulfillment_method === 'shipping' || line.fulfillment_method === 'pickup' ? 'physical' : 'digital',
      recipientName: line.recipient_name,
      recipientEmail: line.recipient_email,
      withMessage: line.with_message === true,
      refunded: line.refunded,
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
}

interface BookingRow {
  id: string
  name: string
  sanity_service_type_id: string | null
  booking_type: string | null
  starts_at: string
  ends_at: string
  minutes: number
  band: string | null
  party_size: number
  status: OrderView['bookings'][number]['status']
  upcoming: boolean
  own: boolean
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
