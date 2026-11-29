// New in W27 (E-plan 4.5; Wayne's Q39, 14 Nov): money owed on an order. Card money a refund on the order should have
// given back and didn't (Stripe refused it, or never got it) is left for staff as "£X still to refund", with Refund
// the rest and It already arrived, exactly as on a booking; the system never turns it into store credit. It lives in
// `orders.refund_owed_amount` (migration 023). Not called by any route yet: W28 raises it from R2 and reconcile and
// lowers it from the two buttons; W30 uses the same row for an event booking.
//
// An event booking's money owed is its order's (E-plan 4.4): an event booking is always paid by one order, the card
// refund that failed was on that order's payment, and Refund the rest sends it back to that same payment, so one
// figure on the order serves both and nothing can be owed twice. `moneyOwedOnEventBooking` reads it for the attendee
// list.
//
// Unlike a live booking, an order has no `price_paid` that falls and rises with what is owed: the order's lines stay
// stamped as refunded, and the money owed is this one figure alone (as on a cancelled booking, W25).
//
// W86c2 (migration 038; the W86a plan 5.2 item 3): an event booking has money owed of its own now
// (`event_bookings.refund_owed_amount`), so two events in one order never share one figure, and the order's own figure
// is its other lines' (products, gift cards sold, a membership, a pass). Until W86c2 an event booking's money owed was
// its order's (above), which two events in one order would have shared: each attendee row showed the order's whole
// figure, and Refund the rest to the card put all of it on the first event's line. Staff still settle both from the
// order: Refund the rest and It already arrived on the order take its own figure and its event bookings' together
// (orders/refund-lines.ts), as the published staff app's bar on the attendee list presses them, so what is owed on the
// order (moneyOwedOnOrder, orderOwedParts) is the two together. An event booking's figure is raised by its own place
// cancels (events/cancel-places.ts, refunds/refund-watch-settle.ts), and again by its order's Refund the rest when the
// card money that would have given it back never went (orders/refund-lines.ts).
import 'server-only'
import type { Queryable, Tx } from '@/server/db'
import type { CardPartLine } from '@/server/rules/refunds/pipeline'

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * W86c2: what a press took off each figure of an order's money owed: the order's own, and each event booking's (in
 * line order, only those it took some of). Kept on the press's own record so an undo puts each back exactly.
 */
export interface OwedFrom {
  order: number
  eventBookings: Array<{ eventBookingId: string; amount: number }>
}

/**
 * W86c2: `take` of what is owed on the order, taken off its figures in a fixed order: the order's own first (its other
 * lines'), then each event booking that owes, in line order, each up to what it owes. The same order Refund the rest
 * records card money on the lines in (orders/refund-lines.ts, owedCardLines). All of it when `take` is the whole.
 */
export function takeOffOwed(parts: OrderOwedParts, take: number): OwedFrom & { lines: Array<{ eventBookingId: string; lineId: string; amount: number }> } {
  let left = round2(take)
  const order = round2(Math.min(left, parts.own))
  left = round2(left - order)
  const lines: Array<{ eventBookingId: string; lineId: string; amount: number }> = []
  for (const one of parts.eventBookings) {
    if (left <= 0.005) break
    const amount = round2(Math.min(left, one.owed))
    if (amount <= 0) continue
    lines.push({ eventBookingId: one.eventBookingId, lineId: one.lineId, amount })
    left = round2(left - amount)
  }
  return { order, eventBookings: lines.map((one) => ({ eventBookingId: one.eventBookingId, amount: one.amount })), lines }
}

/** The event lines among `$1` (order line ids), with the event booking each is for. Fixed text. */
const EVENT_LINES_OF_SQL = "SELECT id, event_booking_id FROM order_line_items WHERE id = ANY($1::uuid[]) AND item_type = 'event' AND event_booking_id IS NOT NULL"

/**
 * W86c2a (W86c2 review S1): whose money a Refund the rest's card part put on one of its lines, as owedCardLines placed
 * it: an event booking's (`eventBookingId`), or the order's own (null). One line can hold both: the order's own part
 * goes on an event line when the payment has no other line (an order of events only; a saved-card membership order
 * whose own payment took only events), and that event booking's part on the same line.
 */
export interface OwedLine {
  lineId: string
  eventBookingId: string | null
  amount: number
}

/**
 * W86c2 (migration 038): card money an order claim's card part should have given back and didn't (refused and not put
 * back, never found, failed later), owed again where it came from, the rest on the order.
 * - W86c2a (review S1): with `owedLines`, the claim's record of whose money each line held (a Refund the rest's, when an
 *   event booking's money was in it): each figure raised from that record, in its order, each up to its amount. The
 *   order's own part can sit on an event line, so the line's kind alone would put it on that event booking.
 * - Without it (a refund of the order's lines, a Refund the rest of only the order's own money, and every claim from
 *   before W86c2a): from each line's kind, as W86c2 did. The share of it on an event line goes on that event booking,
 *   the rest on the order. A refund of the order's own lines has no event line in its card part.
 * In the record's (or the part's line) order, each up to its share; anything over (none, as they add up to it) on the
 * order. Inside the caller's transaction, which holds the order's lock.
 */
export async function owedAgainFromLines(tx: Tx, orderId: string, lines: readonly CardPartLine[], amount: number, owedLines?: readonly OwedLine[]): Promise<void> {
  let shares: ReadonlyArray<{ eventBookingId: string | null; amount: number }>
  if (owedLines && owedLines.length > 0) {
    shares = owedLines
  } else {
    const ids = lines.map((line) => line.lineId)
    const eventLines = new Map((ids.length > 0 ? await tx.query<{ id: string; event_booking_id: string }>(EVENT_LINES_OF_SQL, [ids]) : []).map((row) => [row.id, row.event_booking_id]))
    shares = lines.map((line) => ({ eventBookingId: eventLines.get(line.lineId) ?? null, amount: line.amount }))
  }
  let left = round2(amount)
  let own = 0
  for (const share of shares) {
    if (left <= 0.005) break
    const take = round2(Math.min(left, share.amount))
    if (take <= 0) continue
    if (share.eventBookingId) await raiseEventBookingMoneyOwed(tx, share.eventBookingId, take)
    else own = round2(own + take)
    left = round2(left - take)
  }
  own = round2(own + Math.max(0, left))
  if (own > 0) await raiseMoneyOwed(tx, orderId, own)
}

/** W86c2: what an earlier press took off (OwedFrom), owed again on each figure exactly. Inside the order's lock. */
export async function owedAgainFrom(tx: Tx, orderId: string, from: OwedFrom): Promise<void> {
  if (round2(from.order) > 0) await raiseMoneyOwed(tx, orderId, from.order)
  for (const one of from.eventBookings) await raiseEventBookingMoneyOwed(tx, one.eventBookingId, one.amount)
}

/** W86c2: one event booking of an order that owes money of its own, with the order's line for it. */
export interface EventBookingOwed {
  eventBookingId: string
  lineId: string
  owed: number
}

/**
 * W86c2: what is owed on an order, in its two kinds: the order's own figure (its other lines'), and each of its event
 * bookings that owes, in line order. `total` is what staff see as still to refund on the order.
 */
export interface OrderOwedParts {
  own: number
  eventBookings: EventBookingOwed[]
  total: number
}

/**
 * W86c2: what is owed on order `o`, its own figure and its event bookings' together (numeric, to the penny): what the
 * Orders page's row and its Needs action read, as Refund the rest and It already arrived take it. Fixed text.
 */
export const ORDER_OWED_TOTAL_SQL = `(o.refund_owed_amount + COALESCE((
         SELECT SUM(owing_event.refund_owed_amount) FROM order_line_items x JOIN event_bookings owing_event ON owing_event.id = x.event_booking_id
         WHERE x.order_id = o.id AND x.item_type = 'event'), 0))`

/** The order (`$1`): its own figure, and its event lines' bookings that owe, in line order. Fixed text. */
const ORDER_OWED_PARTS_SQL = `
SELECT o.refund_owed_amount::text AS own,
       COALESCE((SELECT json_agg(json_build_object('event_booking_id', eb.id, 'line_id', oli.id, 'owed', eb.refund_owed_amount::text) ORDER BY oli.created_at, oli.id)
                 FROM order_line_items oli JOIN event_bookings eb ON eb.id = oli.event_booking_id
                 WHERE oli.order_id = o.id AND oli.item_type = 'event' AND eb.refund_owed_amount > 0), '[]'::json) AS event_bookings
FROM orders o WHERE o.id = $1::uuid`

/** W86c2: what is owed on the order, in its two kinds, or null when the order doesn't exist. */
export async function orderOwedParts(db: Queryable, orderId: string): Promise<OrderOwedParts | null> {
  const row = (await db.query<{ own: string; event_bookings: Array<{ event_booking_id: string; line_id: string; owed: string }> | null }>(ORDER_OWED_PARTS_SQL, [orderId]))[0]
  if (!row) return null
  const own = round2(Number.parseFloat(row.own))
  const eventBookings = (row.event_bookings ?? []).map((one) => ({ eventBookingId: one.event_booking_id, lineId: one.line_id, owed: round2(Number.parseFloat(one.owed)) }))
  return { own, eventBookings, total: round2(eventBookings.reduce((total, one) => total + one.owed, own)) }
}

/**
 * What is owed on the order now (W86c2: its own figure and its event bookings' together), or null when the order
 * doesn't exist. Never negative (the columns' checks).
 */
export async function moneyOwedOnOrder(db: Queryable, orderId: string): Promise<number | null> {
  return (await orderOwedParts(db, orderId))?.total ?? null
}

/**
 * What is owed on the event booking (W86c2: its own figure), with the order that paid for it, or null when the booking
 * has no order line (none can be sold without one). The attendee list shows it; the buttons act on the order.
 */
export async function moneyOwedOnEventBooking(db: Queryable, eventBookingId: string): Promise<{ orderId: string; owed: number } | null> {
  const row = (
    await db.query<{ order_id: string; owed: string }>(
      `SELECT oli.order_id, eb.refund_owed_amount::text AS owed
       FROM order_line_items oli JOIN event_bookings eb ON eb.id = oli.event_booking_id
       WHERE oli.event_booking_id = $1::uuid AND oli.item_type = 'event'
       ORDER BY oli.created_at, oli.id LIMIT 1`,
      [eventBookingId]
    )
  )[0]
  return row ? { orderId: row.order_id, owed: Number.parseFloat(row.owed) } : null
}

/**
 * W86c2: raises what is owed on the event booking by `amount` (its place cancel's R2, reconcile or a close by hand when
 * card money never went; its refund failing later; its order's Refund the rest when the card part that would have
 * given it back never went), inside the caller's transaction, which holds the order's lock (every writer of an event
 * booking takes its order's first). Answers what is owed on the booking after. Throws when it is gone.
 */
export async function raiseEventBookingMoneyOwed(tx: Tx, eventBookingId: string, amount: number): Promise<number> {
  const add = positive(amount, 'Raising the money owed on an event booking')
  const row = (
    await tx.query<{ owed: string }>(
      'UPDATE event_bookings SET refund_owed_amount = refund_owed_amount + $1::numeric, updated_at = now() WHERE id = $2::uuid RETURNING refund_owed_amount::text AS owed',
      [add, eventBookingId]
    )
  )[0]
  if (!row) throw new Error(`Event booking ${eventBookingId} no longer exists, so the money owed on it can't be recorded.`)
  return Number.parseFloat(row.owed)
}

/**
 * W86c2: lowers what is owed on the event booking by `amount` (its order's Refund the rest and It already arrived),
 * inside the caller's transaction, which holds the order's lock. Never below £0: the caller has read the figure under
 * that lock and takes no more than it; a figure that changed under the lock throws, so the transaction keeps nothing.
 */
export async function lowerEventBookingMoneyOwed(tx: Tx, eventBookingId: string, amount: number): Promise<number> {
  const take = positive(amount, 'Lowering the money owed on an event booking')
  const row = (
    await tx.query<{ owed: string }>(
      'UPDATE event_bookings SET refund_owed_amount = refund_owed_amount - $1::numeric, updated_at = now() WHERE id = $2::uuid AND refund_owed_amount >= $1::numeric RETURNING refund_owed_amount::text AS owed',
      [take, eventBookingId]
    )
  )[0]
  if (!row) throw new Error(`The money owed on event booking ${eventBookingId} changed under its order's lock.`)
  return Number.parseFloat(row.owed)
}

function positive(amount: number, what: string): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new Error(`${what}: the amount isn't a number.`)
  const pounds = round2(amount)
  if (!(pounds > 0)) throw new Error(`${what}: the amount must be above £0.`)
  return pounds
}

/**
 * Raises what is owed on the order by `amount` (R2, reconcile or a close by hand, when card money never went), inside
 * the caller's transaction, which holds the order's lock. Answers what is owed after. Throws when the order is gone:
 * the caller's transaction then keeps nothing.
 */
export async function raiseMoneyOwed(tx: Tx, orderId: string, amount: number): Promise<number> {
  const add = positive(amount, 'Raising the money owed on an order')
  const row = (
    await tx.query<{ owed: string }>(
      'UPDATE orders SET refund_owed_amount = refund_owed_amount + $1::numeric, updated_at = now() WHERE id = $2::uuid RETURNING refund_owed_amount::text AS owed',
      [add, orderId]
    )
  )[0]
  if (!row) throw new Error(`Order ${orderId} no longer exists, so the money owed on it can't be recorded.`)
  return Number.parseFloat(row.owed)
}

/** What lowering did: the figure after, or why nothing was lowered (the caller turns it into its own refusal). */
export type Lowered = { ok: true; owed: number } | { ok: false; reason: 'order_not_found' } | { ok: false; reason: 'more_than_owed'; owed: number }

/**
 * Lowers what is owed on the order by `amount` (Refund the rest, It already arrived), inside the caller's
 * transaction, which holds the order's lock. Never below £0: an amount above what is owed lowers nothing and answers
 * `more_than_owed` with the figure. The amount is rounded to the penny first, so a figure within half a penny of all
 * that is owed clears it exactly (Q18). Any amount up to what is owed is taken (audit row 31: It already arrived
 * takes part of it).
 */
export async function lowerMoneyOwed(tx: Tx, orderId: string, amount: number): Promise<Lowered> {
  const take = positive(amount, 'Lowering the money owed on an order')
  const now = (await tx.query<{ owed: string }>('SELECT refund_owed_amount::text AS owed FROM orders WHERE id = $1::uuid FOR UPDATE', [orderId]))[0]
  if (!now) return { ok: false, reason: 'order_not_found' }
  const owed = Number.parseFloat(now.owed)
  // Both are whole pennies by now, so they are compared as pennies.
  if (Math.round(take * 100) > Math.round(owed * 100)) return { ok: false, reason: 'more_than_owed', owed }
  const row = (
    await tx.query<{ owed: string }>(
      'UPDATE orders SET refund_owed_amount = refund_owed_amount - $1::numeric, updated_at = now() WHERE id = $2::uuid AND refund_owed_amount >= $1::numeric RETURNING refund_owed_amount::text AS owed',
      [take, orderId]
    )
  )[0]
  if (!row) throw new Error(`The money owed on order ${orderId} changed under its lock.`)
  return { ok: true, owed: Number.parseFloat(row.owed) }
}
