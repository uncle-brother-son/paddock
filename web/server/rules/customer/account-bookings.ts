// Brief W92a (the W92 account plan, 5.2 "W92a"; lead calls L-A1, L-A3, L-A17, L-A19; risks R1, R12; WQ103, WQ196): the
// customer account's Bookings and Events pages, as four reads (contracts/customer-account.ts). Nothing is written.
//
// Whose: the customer is always the token's (the route passes `customer.customerId`, never anything sent). Every
// statement here is limited to that customer's own rows, and the session reads are step G's own (bookings/admin.ts:
// listBookings, getBookingRow, getBookingDetail, guestsOfBookings, addonLinesOfBookings) on the customer channel, whose
// `ownOnly` limit is in each statement. Another customer's booking, one that doesn't exist, and one an unpaid checkout
// holds read the same: not found, in the website cancel's own words (cancel-words.ts), so the answer never says it is
// there.
//
// L-A1 and R12: the G reads answer staff rows (special requests, cancel reasons, Stripe ids, who prepared or removed a
// line, the money owed, the staff's open-payment words); only the fields the customer contracts name are taken from
// them. Each read's test holds that no staff field reaches an answer (account-bookings.test.ts).
//
// L-A17 and WQ103: a cancelled booking is listed under Past, tagged Cancelled; a booking (or event booking) that an
// unpaid order holds (a checkout still being paid, or one whose payment failed) is listed nowhere and read as not found.
// The rule is sign-in.ts's, so the account menu's sections and these lists always agree.
//
// The figures are Postgres's sums (the site makes no sum): what a session booking holds is its price paid (net of any
// promo, less any part refund, Remove Guest or cheaper Move; a cancel never lowers it) and its paid add-ons; its credits
// are its places and add-ons paid with credits. An add-on taken off before a cancel (refunded then) is not listed; on a
// cancelled booking the add-ons cancelled with it are; one whose own order is still being paid, or failed, is not
// (WQ103's rule, for a line). Each payment names, beside its order's money, the credits that order used (WQ197). An
// event booking holds its price paid (net of any promo); its places are those still booked, or, once cancelled, those
// cancelled with it. No credit pays for an event, so its payments are money only.
//
// L-A3 and L-A19: the cut-offs are the real moments 24 and 2 hours before the session's real start (across a clock
// change too), written in London. What the page may offer now (`offers`) is the first cut, by the website cancel's own
// 24-hour test (startsWithinRealHours, as bookings/cancel.ts); each change's own rule decides again under the booking's
// lock when it is pressed, with its own words. W92lmn: a booking a discount code took money off never moves (bookings/move.ts),
// so its move isn't offered either, as a private booking's isn't. An event booking's cancel is offered by the event's own rule (Q43:
// event_cancellation_quote, the function the cancel itself asks), whole booking only (WQ196).
//
// W92f (the W92a report's 9): a cancelled booking's page says what came back with its cancel (`cameBack`: store credit
// as the Store credit page counts it, a session credit given back, add-on credits; never a card refund: the brief asks
// for store credit and credits), and an event booking's page what its cancel would add to store credit now
// (`cancelStoreCredit`, the cancel's own figure).
//
// W92fg2 (WQ218): when the only reason Cancel isn't offered is that the cut-off has passed, the read says so
// (`cancelClosed`, in the website cancel's own reason: `within_24_hours`, `after_cutoff`), by the same first cut as the
// offer: the page says why, with no clock of its own.
//
// W92lmn (the W92k review's item 4): while a payment is open on a booking (the staff page's own test, the G read's
// `readerPaymentOpenMessage`) the read says so (`paymentOpen`) and offers nothing, as every change is refused until it
// settles. Add Guest (WQ195) is offered beside the add-ons, and both close by the changes' own hours (customer-change.ts).
// A booking's payments also list a move, or a Payment needed booking's payment, that wrote no order (nothing on a card),
// and the read says what cheaper moves have put on store credit (`storeCreditBack`), so its figures still add up once the
// booking has been changed. The page names the session it is on (`sessionId`), so it can be marked among the day's sessions
// when a new time is chosen. Paying for one that is Payment needed (W92n) is offered until its pay-by or its session's
// start, by the rule's own condition (customer-change.ts); its other changes wait until it is paid for.
import 'server-only'
import type { CustomerBooking, CustomerBookingDetail, CustomerBookingsOutput, CustomerEventBooking, CustomerEventBookingDetail, CustomerEventBookingsOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { isUuid } from '@/server/rules/admin/locks'
import { addonLinesOfBookings, getBookingDetail, getBookingRow, guestsOfBookings, listBookings, type BookingReader } from '@/server/rules/bookings/admin'
import { CHANGE_CLOSES_HOURS, STILL_PAYABLE_SQL } from '@/server/rules/bookings/customer-change'
import { promoOnBooking } from '@/server/rules/bookings/move'
import { BOOKING_CANCELLED, BOOKING_CANCELLED_CREDIT, BOOKING_MOVED } from '@/server/rules/bookings/refunds'
import { guestRemindersToCome } from '@/server/rules/email/reminders'
import { EXTRA_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { MAX_GUESTS_PER_PRIVATE_BOOKING, MAX_GUESTS_PER_PUBLIC_BOOKING } from '@/server/rules/orders/guest-validation'
import { calendarFacts, calendarRevisionSql, CHANGE_GIFT_CARD_SQL, eventRevisionSql, CHANGE_STORE_CREDIT_SQL, ORDER_PAID_BY_CARD_SQL } from '@/server/rules/orders/order-view'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { startsWithinRealHours } from '@/server/rules/time/london-time'
import { CUSTOMER_CANCEL_WORDS } from './cancel-words'
import { BOOKING_NOT_UNPAID_SQL, EVENT_BOOKING_NOT_UNPAID_SQL } from './sign-in'

// ---------------------------------------------------------------------------------------------------------------------
// Times

/** The real moment a session starts: its stored London wall-clock digits read in London. */
const SESSION_REAL_START_SQL = "((s.start_time AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/London')"

/**
 * A real moment (a timestamptz expression) as ISO with London's offset then: "2026-11-11T08:00:00+00:00". For the
 * moments that aren't wall-clock columns: a pay-by, and a cut-off counted in real hours back from a real start.
 * Exported for its test.
 */
export const londonIsoOfMoment = (moment: string): string =>
  `to_char((${moment}) AT TIME ZONE 'Europe/London', 'YYYY-MM-DD"T"HH24:MI:SS') || '+' || to_char(((${moment}) AT TIME ZONE 'Europe/London') - ((${moment}) AT TIME ZONE 'UTC'), 'HH24:MI')`

/** The hours before a session's real start that moving or cancelling online, and adding add-ons, close (L-A3): the changes' own (a cancel's are the same 24, bookings/cancel.ts). */
export const MOVE_OR_CANCEL_HOURS = CHANGE_CLOSES_HOURS.move
export const ADD_ONS_HOURS = CHANGE_CLOSES_HOURS.add_ons

const notFound = (words: string): ApiError => new ApiError('NOT_FOUND', words, { details: { reason: 'booking_not_found' } })

// ---------------------------------------------------------------------------------------------------------------------
// Session bookings

/**
 * What the G reads don't give, for the customer's own bookings that no unpaid order holds (WQ103): the times in London,
 * the band, the picture's id, whether the session is still to start, the figures, the pay-by and whether it can still be
 * paid for, the cut-offs, and which add-on lines the booking holds with each line's price. `$1`: the customer; `$2`: one
 * booking, or null for all.
 */
const BOOKING_FACTS_SQL = `
SELECT b.id, st.sanity_service_type_id,
       ${londonIso('s.start_time')} AS starts_at, ${londonIso('s.end_time')} AS ends_at, ${calendarRevisionSql('b.id')} AS revision,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, sb.name AS band,
       (s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}) AS to_start,
       (b.price_paid + COALESCE(ad.money, 0))::numeric(10,2)::text AS paid_money,
       ((SELECT count(*) FROM booking_guests bg WHERE bg.booking_id = b.id AND bg.pay_by IN ('membership_credit', 'session_pass_credit'))
        + COALESCE(ad.credits, 0))::int AS credits,
       ${londonIsoOfMoment('b.payment_due_by')} AS pay_by, ${STILL_PAYABLE_SQL} AS still_payable,
       ${londonIsoOfMoment(`${SESSION_REAL_START_SQL} - interval '${MOVE_OR_CANCEL_HOURS} hours'`)} AS move_or_cancel_until,
       ${londonIsoOfMoment(`${SESSION_REAL_START_SQL} - interval '${ADD_ONS_HOURS} hours'`)} AS add_ons_until,
       COALESCE(ad.lines, '[]'::json) AS addon_lines
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
  LEFT JOIN session_bands sb ON sb.id = COALESCE(b.band_id, s.band_id)
  LEFT JOIN LATERAL (
    SELECT sum(aol.price_at_purchase * aol.quantity) FILTER (WHERE aol.redemption_source IS DISTINCT FROM 'membership_credit') AS money,
           sum(aol.quantity) FILTER (WHERE aol.redemption_source = 'membership_credit') AS credits,
           json_agg(json_build_object(
             'id', aol.id,
             'price', CASE WHEN aol.redemption_source = 'membership_credit' THEN '0.00' ELSE (aol.price_at_purchase * aol.quantity)::numeric(10,2)::text END,
             'sanity_addon_id', a.sanity_addon_id
           ) ORDER BY aol.created_at, aol.id) AS lines
      FROM addon_order_lines aol
      JOIN addons a ON a.id = aol.addon_id
     WHERE aol.booking_id = b.id AND (aol.removed_at IS NULL OR aol.removed_at >= b.cancelled_at)
       AND NOT EXISTS (SELECT 1 FROM orders uo WHERE uo.id = aol.order_id AND uo.payment_status IN ('pending', 'failed'))
  ) ad ON true
 WHERE b.customer_id = $1::uuid AND ($2::uuid IS NULL OR b.id = $2::uuid)
   AND ${BOOKING_NOT_UNPAID_SQL}`

interface BookingFacts {
  id: string
  sanity_service_type_id: string | null
  starts_at: string
  ends_at: string
  /** W94a (WQ257): the calendar file's revision (orders/order-view.ts, calendarRevisionSql). */
  revision: number
  minutes: number
  band: string | null
  to_start: boolean
  paid_money: string
  credits: number
  pay_by: string | null
  still_payable: boolean
  move_or_cancel_until: string
  add_ons_until: string
  addon_lines: Array<{ id: string; price: string; sanity_addon_id: string | null }>
}

/**
 * How an order (`o`) was paid, as booleans in the club's payment order, and its card as the website's payment recorded
 * it. A card is any card payment (the website's, the saved card at the desk, the card reader: W91a's test, as
 * orders/order-detail.ts); cash is an order recorded as cash. W92b: the card test is the order read's own
 * (orders/order-view.ts), so the account's order page and a booking's payments say a card the same way. W92lmn: and what
 * a change paid for online took beside its card.
 */
const PAID_WITH_COLUMNS_SQL = `(EXISTS (SELECT 1 FROM store_credit_transactions sct WHERE sct.order_id = o.id AND sct.reason = 'redemption' AND sct.amount < 0)
        OR ${CHANGE_STORE_CREDIT_SQL} > 0) AS store_credit,
       (EXISTS (SELECT 1 FROM gift_card_redemptions gcr WHERE gcr.order_id = o.id AND gcr.amount_used > 0) OR ${CHANGE_GIFT_CARD_SQL} > 0) AS gift_card,
       ${ORDER_PAID_BY_CARD_SQL} AS card,
       (o.payment_method = 'cash') AS cash,
       o.reader_payment->'card' AS card_facts`

/**
 * What paid for a session booking, oldest first: its orders, and the changes that were paid for with no order.
 *
 * The orders (its booking lines, or its add-ons), each with what it paid for this booking (never more than the order
 * took), the credits it used for it, and how. Only orders paid (refunded since or not): never one still being paid or
 * whose payment failed (WQ103). `$1`: the booking; `$2`: the customer.
 *
 * WQ197, counted as the staff order panel counts them (orders/order-detail.ts: PLACE_CREDITS_SQL, ADDON_CREDITS_SQL):
 * the booking's places paid with a session credit are on the order that made the booking, its first booking line (a
 * credit is taken when the booking is made; Add Guest never takes one); an add-on's credits are on its own order, every
 * line of it, taken off since or not, as `amount` keeps a paid add-on's money.
 *
 * W92lmn: a change paid for online also says what its store credit and gift card paid, which its order doesn't hold
 * (order-view.ts, CHANGE_STORE_CREDIT_SQL): the booking's payments then come to what it cost, as its Paid figure does.
 *
 * W92lmn (Wayne's Q36): a move, or a Payment needed booking's payment, with nothing on a card writes no order, online or at
 * the desk. Its own row says what it took (bookings/refunds.ts, MoveRow; settle.ts): store credit, a gift card, cash. One
 * with a card's part names its payment's record (`pendingId`): that one's order is above once it has paid, and it was
 * put back if it hasn't.
 */
const BOOKING_PAYMENTS_SQL = `
SELECT paid.* FROM (
SELECT o.id, 'PAD-' || o.order_number AS order_number, NULL::text AS change, o.created_at AS paid_at,
       (LEAST(GREATEST(o.order_total - COALESCE(o.discount_amount, 0), 0),
             COALESCE((SELECT sum(l.line_total - l.discount_amount) FROM order_line_items l
                        WHERE l.order_id = o.id AND l.booking_id = $1::uuid AND l.item_type = 'booking'), 0)
             + COALESCE((SELECT sum(aol.price_at_purchase * aol.quantity) FROM addon_order_lines aol
                          WHERE aol.order_id = o.id AND aol.booking_id = $1::uuid AND aol.redemption_source IS DISTINCT FROM 'membership_credit'), 0)
       ) + ${CHANGE_STORE_CREDIT_SQL} + ${CHANGE_GIFT_CARD_SQL})::numeric(10,2)::text AS amount,
       (CASE WHEN o.id = (SELECT x.order_id FROM order_line_items x WHERE x.booking_id = $1::uuid AND x.item_type = 'booking'
                           ORDER BY x.created_at, x.id LIMIT 1)
             THEN (SELECT count(*) FROM booking_guests g WHERE g.booking_id = $1::uuid AND g.pay_by IN ('membership_credit', 'session_pass_credit'))
             ELSE 0 END)::int AS session_credits,
       COALESCE((SELECT sum(aol.quantity) FROM addon_order_lines aol
                  WHERE aol.order_id = o.id AND aol.booking_id = $1::uuid AND aol.redemption_source = 'membership_credit'), 0)::int AS addon_credits,
       NOT EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id = $1::uuid AND l.item_type = 'booking') AS addons_only,
       ${PAID_WITH_COLUMNS_SQL}
  FROM orders o
 WHERE o.customer_id = $2::uuid AND o.payment_status IN ('paid', 'partially_refunded', 'refunded')
   AND (EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id = $1::uuid AND l.item_type = 'booking')
        OR EXISTS (SELECT 1 FROM addon_order_lines aol WHERE aol.order_id = o.id AND aol.booking_id = $1::uuid))
UNION ALL
SELECT NULL, NULL, CASE a.action WHEN '${BOOKING_MOVED}' THEN 'move' ELSE 'payment' END, a.at,
       (took.store_credit + took.gift_card + took.cash)::numeric(10,2)::text, 0, 0, false,
       took.store_credit > 0, took.gift_card > 0, false, took.cash > 0, NULL
  FROM bookings b
  JOIN audit_log a ON a.entity_type = 'booking' AND a.entity_id = b.id::text AND a.action IN ('${BOOKING_MOVED}', 'booking.settle')
 CROSS JOIN LATERAL (
    SELECT COALESCE((a.details->>'storeCredit')::numeric, 0) AS store_credit, COALESCE((a.details->>'giftCard')::numeric, 0) AS gift_card,
           CASE WHEN a.details->>'method' = 'cash' THEN COALESCE((a.details->>'toCollect')::numeric, 0) ELSE 0 END AS cash
  ) took
 WHERE b.id = $1::uuid AND b.customer_id = $2::uuid AND a.details->>'pendingId' IS NULL AND took.store_credit + took.gift_card + took.cash > 0
) paid ORDER BY paid.paid_at, paid.id`

/** W92lmn: what the booking's cheaper moves have put on store credit, in all; null for none. `$1`: the booking. */
const STORE_CREDIT_BACK_SQL = `
SELECT sum((a.details->>'storeCreditRefunded')::numeric)::numeric(10,2)::text AS back FROM audit_log a
 WHERE a.entity_type = 'booking' AND a.entity_id = $1::uuid::text AND a.action = '${BOOKING_MOVED}' AND (a.details->>'storeCreditRefunded')::numeric > 0`

/** How a payment was made, and what it came to. */
interface PaidRow {
  amount: string
  store_credit: boolean
  gift_card: boolean
  card: boolean
  cash: boolean
  card_facts: { brand?: unknown; last4?: unknown; wallet?: unknown } | null
}

interface PaymentRow extends PaidRow {
  id: string
  order_number: string
}

/** A session booking's payment row: also the credits the order used for the booking (WQ197); W92lmn: or the change that wrote no order. */
interface BookingPaymentRow extends PaidRow {
  id: string | null
  order_number: string | null
  change: CustomerBookingDetail['payments'][number]['change']
  session_credits: number
  addon_credits: number
  addons_only: boolean
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

type Paid = CustomerEventBookingDetail['payments'][number]

/** A payment as the customer contract has it: how it was paid in the club's order, and the card as recorded. */
function howPaid(row: PaidRow): Pick<Paid, 'amount' | 'paidWith' | 'card'> {
  const paidWith: Paid['paidWith'] = []
  if (row.store_credit) paidWith.push('store_credit')
  if (row.gift_card) paidWith.push('gift_card')
  if (row.card) paidWith.push('card')
  else if (row.cash) paidWith.push('cash')
  const facts = row.card_facts
  const card = row.card && facts ? { brand: textOrNull(facts.brand), last4: textOrNull(facts.last4), wallet: textOrNull(facts.wallet) } : null
  return { amount: row.amount, paidWith, card: card && (card.brand || card.last4 || card.wallet) ? card : null }
}

const paymentOf = (row: PaymentRow): Paid => ({ orderId: row.id, orderNumber: row.order_number, ...howPaid(row) })

/** A session booking's payment: its money and how, with the credits its order used for the booking (WQ197). */
const bookingPaymentOf = (row: BookingPaymentRow): CustomerBookingDetail['payments'][number] => ({
  orderId: row.id,
  orderNumber: row.order_number,
  change: row.change,
  ...howPaid(row),
  sessionCredits: row.session_credits,
  addOnCredits: row.addon_credits,
  addOnsOnly: row.addons_only,
})

/** W92lmn: what a booking's payments come to together, in whole pence, so “Total paid” is always the rows above it. */
const paidInAllOf = (payments: CustomerBookingDetail['payments']): CustomerBookingDetail['paidInAll'] => ({
  amount: (payments.reduce((sum, paid) => sum + Math.round(Number(paid.amount) * 100), 0) / 100).toFixed(2),
  sessionCredits: payments.reduce((sum, paid) => sum + paid.sessionCredits, 0),
  addOnCredits: payments.reduce((sum, paid) => sum + paid.addOnCredits, 0),
})

/**
 * W92f (the W92a report's 9): what came back with a cancelled booking's cancel. The store credit as the Store credit
 * page counts it (account-money.ts: a refund for the booking given at or after its cancel); the session credit and the
 * add-on credits from the cancel's own row (bookings/refunds.ts, cancelActionRow: `creditUsableAgain` on Cancel & return
 * credit, `creditsReturned`), its latest. A card refund isn't read. `$1`: the booking; `$2`: the customer.
 */
const CAME_BACK_SQL = `
SELECT (SELECT sum(s.amount) FROM store_credit_transactions s
         WHERE s.booking_id = b.id AND s.reason = 'refund' AND s.created_at >= b.cancelled_at)::numeric(10,2)::text AS store_credit,
       CASE WHEN c.action = '${BOOKING_CANCELLED_CREDIT}' AND c.details->>'creditUsableAgain' = 'true'
             AND b.redemption_source IN ('membership_credit', 'session_pass_credit') THEN b.redemption_source END AS credit,
       COALESCE((c.details->>'creditsReturned')::int, 0) AS add_on_credits
  FROM bookings b
  LEFT JOIN LATERAL (
    SELECT a.action, a.details FROM audit_log a
     WHERE a.entity_type = 'booking' AND a.entity_id = b.id::text AND a.action IN ('${BOOKING_CANCELLED}', '${BOOKING_CANCELLED_CREDIT}')
     ORDER BY a.at DESC, a.id DESC LIMIT 1
  ) c ON true
 WHERE b.id = $1::uuid AND b.customer_id = $2::uuid AND b.status = 'cancelled'`

interface CameBackRow {
  store_credit: string | null
  credit: string | null
  add_on_credits: number
}

const CREDITS = ['membership_credit', 'session_pass_credit'] as const

/** What came back as the contract has it: a credit the contract doesn't name is none. */
const cameBackOf = (row: CameBackRow): NonNullable<CustomerBookingDetail['cameBack']> => ({
  storeCredit: row.store_credit,
  credit: CREDITS.find((credit) => credit === row.credit) ?? null,
  addOnCredits: row.add_on_credits,
})

type GuestRow = Awaited<ReturnType<typeof guestsOfBookings>>[number]
type AddonLineRow = Awaited<ReturnType<typeof addonLinesOfBookings>>[number]
type BookingRow = Awaited<ReturnType<typeof listBookings>>[number]

/** How a place was paid, as the contract names it; null for anything a place hasn't recorded. */
const PAID_BY = ['paid', 'membership_credit', 'session_pass_credit'] as const
const paidByOf = (payBy: string | null): (typeof PAID_BY)[number] | null => PAID_BY.find((by) => by === payBy) ?? null

/** The tag (L-A17): cancelled first, then past once the session has started, then Payment needed, else Upcoming. */
function bookingTagOf(status: string, toStart: boolean): CustomerBooking['tag'] {
  if (status === 'cancelled') return 'cancelled'
  if (!toStart) return 'past'
  return status === 'payment_needed' ? 'payment_needed' : 'upcoming'
}

/** One booking as the list shows it, from the G reads' rows and the facts. */
function bookingOf(row: BookingRow, facts: BookingFacts, guests: readonly GuestRow[], lines: readonly AddonLineRow[]): CustomerBooking {
  const tag = bookingTagOf(row.status, facts.to_start)
  const byId = new Map(lines.map((line) => [line.id, line]))
  const addons = facts.addon_lines.flatMap((held) => {
    const line = byId.get(held.id)
    return line
      ? [{ name: line.addon_name, sanityAddonId: held.sanity_addon_id, quantity: line.quantity, price: held.price, credit: line.redemption_source === 'membership_credit', ready: line.prepared === true }]
      : []
  })
  const ahead = tag === 'upcoming' || tag === 'payment_needed'
  return {
    bookingId: row.id,
    name: row.service_type_name,
    sanityServiceTypeId: facts.sanity_service_type_id,
    startsAt: facts.starts_at,
    endsAt: facts.ends_at,
    minutes: facts.minutes,
    type: row.booking_type,
    band: facts.band,
    people: row.party_size,
    waivers: { signed: guests.filter((guest) => guest.waiver_accepted === true).length, of: guests.length },
    addons,
    paid: { money: facts.paid_money, credits: facts.credits },
    tag,
    payBy: tag === 'payment_needed' ? facts.pay_by : null,
    calendar: ahead ? calendarFacts('booking', row.id, row.service_type_name, facts.starts_at, facts.ends_at, facts.revision) : null,
  }
}

const groupBy = <Row extends { booking_id: string }>(rows: readonly Row[]): Map<string, Row[]> => {
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(row.booking_id, [...(groups.get(row.booking_id) ?? []), row])
  return groups
}

/**
 * GET /api/v1/customer/bookings: the customer's session bookings. Upcoming (Payment needed among them) soonest first;
 * past and cancelled (L-A17) newest first, by their session's start.
 */
export async function listCustomerBookings(db: Queryable, customerId: string): Promise<CustomerBookingsOutput> {
  const reader: BookingReader = { channel: 'customer', customerId }
  // Every booking of the customer's, newest session first (the G read's order); WQ103's are dropped by the facts.
  const rows = await listBookings(db, {}, reader)
  const facts = new Map((await db.query<BookingFacts>(BOOKING_FACTS_SQL, [customerId, null])).map((row) => [row.id, row]))
  const shown = rows.filter((row) => facts.has(row.id))
  const ids = shown.map((row) => row.id)
  const guests = groupBy(ids.length > 0 ? await guestsOfBookings(db, ids, reader) : [])
  const lines = groupBy(ids.length > 0 ? await addonLinesOfBookings(db, ids, reader) : [])
  const bookings = shown.flatMap((row) => {
    const held = facts.get(row.id)
    return held ? [bookingOf(row, held, guests.get(row.id) ?? [], lines.get(row.id) ?? [])] : []
  })
  return {
    upcoming: bookings.filter((b) => b.tag === 'upcoming' || b.tag === 'payment_needed').reverse(),
    past: bookings.filter((b) => b.tag === 'past' || b.tag === 'cancelled'),
  }
}

/**
 * GET /api/v1/customer/bookings/:bookingId: one of the customer's session bookings, with its places, its payments, its
 * cut-offs and what the page may offer. Not found when it isn't theirs, doesn't exist, or an unpaid order holds it.
 */
export async function readCustomerBooking(db: Queryable, bookingId: string, customerId: string, options: { orderSwitch: string | undefined | null }): Promise<CustomerBookingDetail> {
  const missing = () => notFound(CUSTOMER_CANCEL_WORDS.bookingNotFound)
  if (!isUuid(bookingId)) throw missing()
  const reader: BookingReader = { channel: 'customer', customerId }
  const row = await getBookingRow(db, bookingId, reader)
  const facts = row ? (await db.query<BookingFacts>(BOOKING_FACTS_SQL, [customerId, bookingId]))[0] : undefined
  if (!row || !facts) throw missing()
  const detail = await getBookingDetail(db, bookingId, reader)
  const payments = (await db.query<BookingPaymentRow>(BOOKING_PAYMENTS_SQL, [bookingId, customerId])).map(bookingPaymentOf)
  const storeCreditBack = (await db.query<{ back: string | null }>(STORE_CREDIT_BACK_SQL, [bookingId]))[0]?.back ?? null
  const booking = bookingOf(row, facts, detail.guests, detail.addonLines)

  // W92lmn: a payment open on the booking, the customer's own or one at the Paddock: until it settles every change is refused.
  const paymentOpen = detail.readerPaymentOpenMessage !== null

  // W92e: Resend waiver email is offered on a booking still to come (its session hasn't started), as the waiver email
  // rule sends it (waivers/staff-waiver-email.ts): a guest's place, not signed, with an email. W92lmn2 (the W92lmn review's
  // S2): and with no payment open, as a guest being added is on the booking before their place is paid for.
  const toCome = booking.tag === 'upcoming' || booking.tag === 'payment_needed'
  // W92z2 (N-screens 1): the guests a reminder is still to be written for, by the reminder queue's own conditions.
  const reminders = await guestRemindersToCome(db, { kind: 'session', id: bookingId }, options)

  // The account holder's place first, then as written (the G read's seat order).
  const places = [...detail.guests]
    .sort((a, b) => Number(b.guest_type === 'account_holder') - Number(a.guest_type === 'account_holder'))
    .map((guest) => ({
      holder: guest.guest_type === 'account_holder',
      name: guest.guest_name,
      email: guest.guest_email,
      price: guest.unit_price,
      paidBy: paidByOf(guest.pay_by),
      waiverSigned: guest.waiver_accepted === true,
      guestId: guest.id,
      resendWaiver: toCome && !paymentOpen && guest.guest_type !== 'account_holder' && guest.waiver_accepted !== true && Boolean(guest.guest_email?.trim()),
      reminderToCome: reminders.has(guest.id),
    }))

  // L-A3, L-A19, L-A4: the first cut, by the website cancel's own test on the session's stored start. The G row's
  // start_time is its stored London digits, as startsWithinRealHours reads them.
  const changeable = row.checked_in_at === null && !paymentOpen
  const open = row.status === 'confirmed' && changeable
  const before = (hours: number): boolean => open && !startsWithinRealHours(row.start_time, hours)
  const mostPeople = booking.type === 'private' ? MAX_GUESTS_PER_PRIVATE_BOOKING : MAX_GUESTS_PER_PUBLIC_BOOKING
  // W92f: what came back, on a cancelled booking only.
  const cameBack = booking.tag === 'cancelled' ? (await db.query<CameBackRow>(CAME_BACK_SQL, [bookingId, customerId]))[0] : undefined
  // W92fg2 (WQ218): Cancel isn't offered only because its 24 hours have begun: a confirmed booking still to come, not
  // checked in, by the same test as the offer (the website cancel's own reason for it). Anything else says nothing.
  const cancelClosed = booking.tag === 'upcoming' && open && !before(MOVE_OR_CANCEL_HOURS) ? 'within_24_hours' : null
  return {
    ...booking,
    sessionId: row.session_id,
    places,
    payments,
    paidInAll: paidInAllOf(payments),
    storeCreditBack,
    cutoffs: { moveOrCancel: facts.move_or_cancel_until, addOns: facts.add_ons_until },
    offers: {
      pay: row.status === 'payment_needed' && changeable && facts.still_payable,
      move: before(MOVE_OR_CANCEL_HOURS) && booking.type === 'public' && !(await promoOnBooking(db, booking.bookingId)),
      cancel: before(MOVE_OR_CANCEL_HOURS),
      addOns: before(ADD_ONS_HOURS),
      addGuest: before(CHANGE_CLOSES_HOURS.add_guest) && booking.people < mostPeople,
    },
    paymentOpen,
    cameBack: cameBack ? cameBackOf(cameBack) : null,
    cancelClosed,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Event bookings

/** A place the event asks to sign anything: the Sauna & Cold Plunge Disclaimer (or one it signed), or its own waiver. */
const PLACE_ASKED_SQL = '(e.needs_disclaimer OR ea.waiver_accepted OR e.has_extra_waiver)'
/** A place asked nothing outstanding (W90d4, WQ178): order-view's attendee test, as one condition. */
const PLACE_SIGNED_SQL = `((ea.waiver_accepted OR NOT e.needs_disclaimer) AND NOT ${EXTRA_WAIVER_OUTSTANDING_SQL})`
/** The places an event booking (`eb`) holds: those still booked, or, once it is cancelled, those cancelled with it. */
const PLACE_HELD_SQL = '(ea.cancelled_at IS NULL OR ea.cancelled_at >= eb.cancelled_at)'

/**
 * The customer's own event bookings that no unpaid order holds (WQ103), soonest event first (an event with no date
 * last). `$1`: the customer; `$2`: one event booking, or null for all.
 */
const EVENT_BOOKINGS_SQL = `
SELECT eb.id, e.name, e.sanity_event_id, ${londonIso('e.starts_at')} AS starts_at, ${londonIso('e.ends_at')} AS ends_at,
       eb.status, (e.cancelled_at IS NOT NULL) AS event_cancelled,
       (e.starts_at IS NULL OR e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL}) AS to_start,
       eb.price_paid::numeric(10,2)::text AS paid,
       COALESCE(pl.places, 0) AS places, COALESCE(pl.asked, 0) AS asked, COALESCE(pl.signed, 0) AS signed,
       COALESCE(pl.checked_in, false) AS checked_in,
       ${londonIso('COALESCE(e.refund_cutoff_at, e.starts_at)')} AS cancel_until, ${eventRevisionSql('e.id')} AS revision
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS places,
           count(*) FILTER (WHERE ${PLACE_ASKED_SQL})::int AS asked,
           count(*) FILTER (WHERE ${PLACE_ASKED_SQL} AND ${PLACE_SIGNED_SQL})::int AS signed,
           bool_or(ea.checked_in_at IS NOT NULL) AS checked_in
      FROM event_attendees ea
     WHERE ea.event_booking_id = eb.id AND ${PLACE_HELD_SQL}
  ) pl ON true
 WHERE eb.customer_id = $1::uuid AND ($2::uuid IS NULL OR eb.id = $2::uuid)
   AND ${EVENT_BOOKING_NOT_UNPAID_SQL}
 ORDER BY e.starts_at NULLS LAST, eb.created_at, eb.id`

interface EventBookingRow {
  id: string
  name: string
  sanity_event_id: string | null
  starts_at: string | null
  ends_at: string | null
  status: string
  event_cancelled: boolean
  to_start: boolean
  paid: string
  places: number
  asked: number
  signed: number
  checked_in: boolean
  cancel_until: string | null
  /** W92p: the event's calendar revision (orders/order-view.ts, eventRevisionSql). */
  revision: number
}

/**
 * The places of one event booking it holds, the account holder's first. Each waiver as the order read says it (W90d4,
 * WQ178): the disclaimer null when the event doesn't ask for it and the place signed none; the event's own null when
 * it has none, signed only at its current version. Never a date of birth. `$1`: the event booking; `$2`: the customer.
 */
const EVENT_PLACES_SQL = `
SELECT ea.id, (ea.attendee_type = 'account_holder') AS holder, ea.name, ea.email, ea.unit_price::text AS unit_price, ea.price_level,
       CASE WHEN e.needs_disclaimer OR ea.waiver_accepted THEN ea.waiver_accepted END AS waiver_signed,
       CASE WHEN e.has_extra_waiver THEN NOT ${EXTRA_WAIVER_OUTSTANDING_SQL} END AS event_waiver_signed
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
 WHERE eb.id = $1::uuid AND eb.customer_id = $2::uuid AND ${PLACE_HELD_SQL}
 ORDER BY (ea.attendee_type = 'account_holder') DESC, ea.created_at, ea.id`

interface EventPlaceRow {
  id: string
  holder: boolean
  name: string
  email: string | null
  unit_price: string
  price_level: 'public' | 'pre_herd' | 'herd'
  waiver_signed: boolean | null
  event_waiver_signed: boolean | null
}

/** The orders that paid for an event booking, as BOOKING_PAYMENTS_SQL's. `$1`: the event booking; `$2`: the customer. */
const EVENT_PAYMENTS_SQL = `
SELECT o.id, 'PAD-' || o.order_number AS order_number,
       LEAST(GREATEST(o.order_total - COALESCE(o.discount_amount, 0), 0),
             COALESCE((SELECT sum(l.line_total - l.discount_amount) FROM order_line_items l
                        WHERE l.order_id = o.id AND l.event_booking_id = $1::uuid AND l.item_type = 'event'), 0)
       )::numeric(10,2)::text AS amount,
       ${PAID_WITH_COLUMNS_SQL}
  FROM orders o
 WHERE o.customer_id = $2::uuid AND o.payment_status IN ('paid', 'partially_refunded', 'refunded')
   AND EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.event_booking_id = $1::uuid AND l.item_type = 'event')
 ORDER BY o.created_at, o.id`

/**
 * The event's own cancel rule (Q43), the function the cancel itself asks: whole booking (WQ196). W92f: with its figure
 * in pounds and pence, what the customer's cancel would add to store credit (customer/cancels.ts gives the quote's
 * `value`, all of it to store credit). `$1`: the event booking.
 */
const EVENT_CANCEL_QUOTE_SQL = `SELECT q.quote, ((q.quote->>'value')::numeric)::numeric(10,2)::text AS value
  FROM (SELECT public.event_cancellation_quote($1::uuid, NULL) AS quote) q`

/**
 * W92f: the store credit given with a cancelled event booking's cancel, as the Store credit page counts it
 * (account-money.ts: a refund naming the event booking, given at or after its cancel). `$1`: the event booking;
 * `$2`: the customer.
 */
const EVENT_CAME_BACK_SQL = `
SELECT (SELECT sum(s.amount) FROM store_credit_transactions s
         WHERE s.event_booking_id = eb.id AND s.reason = 'refund' AND s.created_at >= eb.cancelled_at)::numeric(10,2)::text AS store_credit
  FROM event_bookings eb
 WHERE eb.id = $1::uuid AND eb.customer_id = $2::uuid`

/** L-A17: cancelled (by the customer, staff, or the club's whole-event cancel), then past once the event has started. */
function eventTagOf(row: EventBookingRow): CustomerEventBooking['tag'] {
  if (row.status === 'cancelled' || row.event_cancelled) return 'cancelled'
  return row.to_start ? 'upcoming' : 'past'
}

function eventBookingOf(row: EventBookingRow): CustomerEventBooking {
  const tag = eventTagOf(row)
  return {
    eventBookingId: row.id,
    name: row.name,
    sanityEventId: row.sanity_event_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    places: row.places,
    waivers: row.asked > 0 ? { signed: row.signed, of: row.asked } : null,
    paid: row.paid,
    tag,
    calendar: tag === 'upcoming' && row.starts_at ? calendarFacts('event', row.id, row.name, row.starts_at, row.ends_at, row.revision) : null,
  }
}

/**
 * GET /api/v1/customer/event-bookings: the customer's event bookings. Upcoming soonest first (an event with no date
 * last); past and cancelled (L-A17) newest first.
 */
export async function listCustomerEventBookings(db: Queryable, customerId: string): Promise<CustomerEventBookingsOutput> {
  const bookings = (await db.query<EventBookingRow>(EVENT_BOOKINGS_SQL, [customerId, null])).map(eventBookingOf)
  const past = bookings.filter((b) => b.tag !== 'upcoming')
  return {
    upcoming: bookings.filter((b) => b.tag === 'upcoming'),
    past: [...past.filter((b) => b.startsAt !== null).reverse(), ...past.filter((b) => b.startsAt === null)],
  }
}

/**
 * GET /api/v1/customer/event-bookings/:eventBookingId: one of the customer's event bookings, with its places, its
 * payments and its cut-off. Not found when it isn't theirs, doesn't exist, or an unpaid order holds it.
 */
export async function readCustomerEventBooking(db: Queryable, eventBookingId: string, customerId: string, options: { orderSwitch: string | undefined | null }): Promise<CustomerEventBookingDetail> {
  const missing = () => notFound(CUSTOMER_CANCEL_WORDS.eventBookingNotFound)
  if (!isUuid(eventBookingId)) throw missing()
  const row = (await db.query<EventBookingRow>(EVENT_BOOKINGS_SQL, [customerId, eventBookingId]))[0]
  if (!row) throw missing()
  const places = await db.query<EventPlaceRow>(EVENT_PLACES_SQL, [eventBookingId, customerId])
  const payments = (await db.query<PaymentRow>(EVENT_PAYMENTS_SQL, [eventBookingId, customerId])).map(paymentOf)
  const asked = (await db.query<{ quote: Record<string, unknown> | null; value: string | null }>(EVENT_CANCEL_QUOTE_SQL, [eventBookingId]))[0]
  const quote = asked?.quote ?? null
  const booking = eventBookingOf(row)
  // WQ196: whole booking only. The event's own answer (Q43), on a booking still confirmed, with no place checked in.
  const open = booking.tag === 'upcoming' && row.status === 'confirmed' && !row.checked_in && quote?.['ok'] === true && quote['event_cancelled'] !== true
  const cancel = open && quote?.['before_cutoff'] === true
  // W92fg2 (WQ218): Cancel isn't offered only because the event's cut-off has passed (the website cancel's own reason).
  const cancelClosed = open && quote?.['before_cutoff'] === false ? 'after_cutoff' : null
  // W92f: what came back, on a cancelled event booking only.
  const cameBack = booking.tag === 'cancelled' ? (await db.query<{ store_credit: string | null }>(EVENT_CAME_BACK_SQL, [eventBookingId, customerId]))[0] : undefined
  // W92e: Resend waiver email on a confirmed booking of an event still to come, as the waiver email rule sends it
  // (waivers/staff-waiver-email.ts): a guest's place with something to sign (the disclaimer the event asks for, or its
  // own waiver at its current version) and an email.
  const toCome = booking.tag === 'upcoming' && row.status === 'confirmed'
  // W92z2 (N-screens 1): the guests a reminder is still to be written for, by the reminder queue's own conditions.
  const reminders = await guestRemindersToCome(db, { kind: 'event', id: eventBookingId }, options)
  return {
    ...booking,
    attendees: places.map((place) => ({
      holder: place.holder,
      name: place.name,
      email: place.email,
      price: place.unit_price,
      priceLevel: place.price_level,
      waiverSigned: place.waiver_signed,
      eventWaiverSigned: place.event_waiver_signed,
      attendeeId: place.id,
      resendWaiver: toCome && !place.holder && (place.waiver_signed === false || place.event_waiver_signed === false) && Boolean(place.email?.trim()),
      reminderToCome: reminders.has(place.id),
    })),
    payments,
    cancelUntil: row.cancel_until,
    offers: { cancel },
    cancelStoreCredit: cancel ? (asked?.value ?? null) : null,
    cameBack: cameBack ? { storeCredit: cameBack.store_credit } : null,
    cancelClosed,
  }
}
