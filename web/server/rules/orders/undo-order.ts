// The one undo (W03-plan 2.4, "The one undo"), new in W10: shared/readerOrderRollback.ts's
// rollbackReaderOrder and createOrder's 23 rollback closures, as one transaction. Every failure path
// that leaves a pending order with nothing taken uses it. W13 adds the membership a buy-new booking
// bought (its row and credit period go with the order), and the end of a compensation (membership.ts).
// W86c1 (W86a plan 4.4, risk 1): every part of the order, however many of each: no part is read with LIMIT 1.
// W86c1a (WQ118): a booking something else now depends on is never removed: the order is left for a person.
import 'server-only'
import { audit } from '@/server/audit'
import { inOpenTransaction, isDeadlock, type Db, type Tx } from '@/server/db'
import { addonCreditLinesBackSql, addonCreditsBackFromLines, creditsNotBack, type AddonCreditLineBack } from '@/server/rules/credits/addon-credits'
import { lockForOrder } from './locks'
import { STRIPE_CUSTOMER_TO_DELETE } from './made-customer-stripe'
import { heldBookingsOf, snapshotForRecord, type PendingSnapshot } from './pending-order'

export type UndoOutcome =
  /**
   * Everything the order held is given back and its rows are gone. W92c2a (the W92c2 review's should-fix 3): but for a
   * month's add-on credits a new month's have replaced while the order was held; then `addonCreditsBack` says, line by
   * line, what went back (the manual close words it).
   */
  | { undone: true; addonCreditsBack?: AddonCreditLineBack[] }
  /** Nothing to do: the order isn't there (undone already, or never written). Safe to run twice. */
  | { undone: false; reason: 'gone' }
  /**
   * Refused, nothing changed: a paid order is a real sale, and anything else isn't this undo's to touch.
   */
  | { undone: false; reason: 'paid' | 'not_pending' }
  /**
   * W12 (W10 review L1): refused, nothing changed. Old code has changed what the order holds since T1
   * wrote it (a booking cancelled, moved, or its party size changed; an event booking no longer
   * pending), so giving back the places and pass sessions T1 claimed could give them back twice: old
   * Cancel gives them back itself. Left pending for a person (the stuck list), as "amounts don't match".
   * W86c1a (WQ118): also when something else now depends on a booking (checked in, another order's add-on or line,
   * a store credit row, a gift card payment): removing it would take that with it, or fail on it.
   */
  | { undone: false; reason: 'changed_since'; changed: string[] }
  /**
   * W13: refused, nothing changed. A compensation has started on it (membership.ts: its subscription
   * cancelled, its payments refunded, one by one), and only that compensation, once every step is
   * confirmed, may undo it: an undo from anywhere else could leave a subscription live with no order.
   */
  | { undone: false; reason: 'compensating' }

export interface UndoOptions {
  actor: { type: 'staff' | 'customer' | 'system'; id: string | null }
  requestId: string
  /** Why, for the audit row: e.g. the card's refusal. */
  why: string
  /**
   * W13: the end of a compensation (membership.ts compensateOrder), every step confirmed: what was
   * cancelled and refunded, recorded as `order.compensate` beside `order.undo`. Only with it may an order
   * carrying the compensation mark be undone.
   */
  compensated?: Record<string, unknown>
}

export interface LockedOrder {
  customer_id: string
  payment_status: string
  reader_payment: PendingSnapshot | null
}

/** A booking the order wrote, as the undo reads it. */
export interface BookingPart {
  id: string
  session_id: string
  party_size: number
  status: string
  booking_type: string | null
  redemption_source: string | null
  /** The pass a seat took a session from, when the pass isn't one this order bought (that one goes whole). */
  pass_to_give_back: string | null
}

/**
 * W86c1a (WQ118; W86c1 review S1, S2): a booking of the order that something outside it now depends on, and what. The
 * undo and the manual close never remove such a booking (left for a person): its DELETE would cascade another order's
 * add-on line away, or fail on a store credit row, another order's line or a gift card payment, or remove a visit.
 */
export interface BookingInUse {
  id: string
  checked_in: boolean
  /** An add-on line that isn't this order's (another order's, or one with no order: an add-on credit added since). */
  other_addons: boolean
  /** Another order's line names it (Add Guest's: a guest added since, paid on that order). */
  other_lines: boolean
  /** A store credit row names it (a refund to store credit, or store credit paid with since). */
  store_credit: boolean
  /** A gift card payment that isn't this order's names it (Add Guest's, Settle's, Move's). */
  gift_card_uses: boolean
}

/** An event booking the order wrote. */
export interface EventPart {
  booking_id: string
  event_id: string
  places: number
  status: string
}

/**
 * What the order holds, read after its lock, so it is current. Each id is one this order wrote. W86c1: every booking
 * and event booking (in the order of their lines), every gift card used and every gift card bought.
 */
export interface OrderParts {
  bookings: BookingPart[]
  addon_credits: Array<{ membership_id: string; quantity: number }>
  stock: Array<{ variant_id: string; quantity: number }>
  events: EventPart[]
  gift_cards_used: string[]
  store_credit: string
  gift_cards_bought: string[]
  passes_bought: string[]
  /** W13: the membership a buy-new booking bought (T1 wrote it so the booking could draw its credit). */
  memberships_bought: string[]
  /** W86c1a (WQ118): the order's bookings something else now depends on, in id order. For the checks only, never recorded. */
  bookings_in_use: BookingInUse[]
}

export const PARTS_SQL = `
WITH l AS (SELECT * FROM order_line_items WHERE order_id = $1::uuid),
bought_passes AS (SELECT p.id FROM customer_session_passes p JOIN l ON p.order_line_item_id = l.id),
bought_memberships AS (SELECT m.id FROM customer_memberships m JOIN l ON m.order_line_item_id = l.id)
SELECT
  (SELECT COALESCE(json_agg(json_build_object(
     'id', b.id, 'session_id', b.session_id, 'party_size', b.party_size, 'status', b.status, 'booking_type', st.booking_type,
     'redemption_source', b.redemption_source,
     'pass_to_give_back', CASE WHEN b.redemption_source = 'session_pass_credit' AND b.redeemed_session_pass_id NOT IN (SELECT id FROM bought_passes)
                               THEN b.redeemed_session_pass_id END)
     ORDER BY (SELECT min(x.created_at) FROM l x WHERE x.booking_id = b.id), b.id), '[]'::json)
   FROM bookings b JOIN sessions s ON s.id = b.session_id JOIN service_types st ON st.id = s.service_type_id
   WHERE b.id IN (SELECT booking_id FROM l WHERE booking_id IS NOT NULL)) AS bookings,
  (SELECT COALESCE(json_agg(json_build_object('membership_id', x.membership_id, 'quantity', x.quantity) ORDER BY x.membership_id), '[]'::json)
   FROM (SELECT redeemed_membership_id AS membership_id, sum(quantity)::int AS quantity FROM addon_order_lines
         WHERE order_id = $1::uuid AND redemption_source = 'membership_credit' AND redeemed_membership_id IS NOT NULL
           AND redeemed_membership_id NOT IN (SELECT id FROM bought_memberships)
         GROUP BY redeemed_membership_id) x) AS addon_credits,
  (SELECT COALESCE(json_agg(json_build_object('variant_id', x.variant_id, 'quantity', x.quantity) ORDER BY x.variant_id), '[]'::json)
   FROM (SELECT product_variant_id AS variant_id, sum(quantity)::int AS quantity FROM l
         WHERE item_type = 'product' AND product_variant_id IS NOT NULL GROUP BY product_variant_id) x) AS stock,
  (SELECT COALESCE(json_agg(json_build_object('booking_id', eb.id, 'event_id', eb.event_id, 'places', eb.places, 'status', eb.status)
     ORDER BY (SELECT min(x.created_at) FROM l x WHERE x.event_booking_id = eb.id), eb.id), '[]'::json)
   FROM event_bookings eb WHERE eb.id IN (SELECT event_booking_id FROM l WHERE event_booking_id IS NOT NULL)) AS events,
  (SELECT COALESCE(array_agg(DISTINCT gift_card_id ORDER BY gift_card_id), '{}') FROM gift_card_redemptions WHERE order_id = $1::uuid) AS gift_cards_used,
  (SELECT COALESCE(-sum(amount), 0)::text FROM store_credit_transactions WHERE order_id = $1::uuid AND reason = 'redemption') AS store_credit,
  (SELECT COALESCE(array_agg(gift_card_id ORDER BY created_at, id), '{}') FROM l WHERE item_type = 'gift_card' AND gift_card_id IS NOT NULL) AS gift_cards_bought,
  (SELECT COALESCE(array_agg(id), '{}') FROM bought_passes) AS passes_bought,
  (SELECT COALESCE(array_agg(id), '{}') FROM bought_memberships) AS memberships_bought,
  (SELECT COALESCE(json_agg(json_build_object('id', u.id, 'checked_in', u.checked_in, 'other_addons', u.other_addons,
            'other_lines', u.other_lines, 'store_credit', u.store_credit, 'gift_card_uses', u.gift_card_uses) ORDER BY u.id), '[]'::json)
   FROM (SELECT b.id, b.checked_in_at IS NOT NULL AS checked_in,
                EXISTS (SELECT 1 FROM addon_order_lines a WHERE a.booking_id = b.id AND a.order_id IS DISTINCT FROM $1::uuid) AS other_addons,
                EXISTS (SELECT 1 FROM order_line_items ol WHERE ol.booking_id = b.id AND ol.order_id IS DISTINCT FROM $1::uuid) AS other_lines,
                EXISTS (SELECT 1 FROM store_credit_transactions t WHERE t.booking_id = b.id) AS store_credit,
                EXISTS (SELECT 1 FROM gift_card_redemptions r WHERE r.booking_id = b.id AND r.order_id IS DISTINCT FROM $1::uuid) AS gift_card_uses
         FROM bookings b WHERE b.id IN (SELECT booking_id FROM l WHERE booking_id IS NOT NULL)) u
   WHERE u.checked_in OR u.other_addons OR u.other_lines OR u.store_credit OR u.gift_card_uses) AS bookings_in_use`

/**
 * W86c1 (W86a lead call L7): the parts as the audit row records them. An order of one of each is recorded exactly as
 * before W86c1 (`booking`, `event`, `gift_card_used`, `gift_card_bought`: the first of each, or null); the lists are
 * added only when there are several.
 */
export function partsForRecord(parts: OrderParts): Record<string, unknown> {
  const { bookings, events, gift_cards_used: used, gift_cards_bought: bought, ...rest } = parts
  // W86c1a (WQ118): what the bookings are in use for is the checks', never recorded (L7: single orders' rows don't move).
  const recorded: Partial<OrderParts> = { ...rest }
  delete recorded.bookings_in_use
  return {
    ...recorded,
    booking: bookings[0] ?? null,
    event: events[0] ?? null,
    gift_card_used: used[0] ?? null,
    gift_card_bought: bought[0] ?? null,
    ...(bookings.length > 1 ? { bookings } : {}),
    ...(events.length > 1 ? { events } : {}),
    ...(used.length > 1 ? { gift_cards_used: used } : {}),
    ...(bought.length > 1 ? { gift_cards_bought: bought } : {}),
  }
}

/**
 * Gives back everything T1 claimed, exactly once, and removes every row it wrote, in one statement
 * (foreign keys are checked when the statement ends, so the order of the deletes doesn't matter):
 * - each session's places (a private session goes back to empty), and the pass sessions the seats took (as many per
 *   pass as bookings took one); a membership credit is the booking itself, so it comes back with the booking;
 * - add-on credits (W92c2, WQ201: each line's from its own figures, read in this statement before its delete: the bonus
 *   part to bonus, the period part only while the membership's count is still for the line's period; `$4` names the
 *   memberships; W92c2a: the statement answers what went back of each line, `addon_credit_lines`); stock, with the
 *   sale's ledger rows; each event's places, with its booking and attendees;
 * - the store credit, with its ledger row: the balance goes back up by what was taken;
 * - each gift card used to pay: its balance, with its redemption row. `redeemed_at` is cleared only if it
 *   was set when this order used the card or later (T1 sets it to the redemption's own time), so a card
 *   marked redeemed before this order keeps its date;
 * - the promo code's use (it goes with the order), the gift cards and pass bought, the lines, the
 *   bookings' add-ons, the bookings with their seats, and the order;
 * - W13: the membership a buy-new booking bought, with its credit period (which cascades). Add-on credits
 *   drawn from it aren't given back to it: it goes whole, and one statement can't change a row it removes.
 */
const UNDO_SQL = `
WITH capacity AS (
  UPDATE sessions s
  SET total_booked = CASE WHEN x.booking_type = 'private' THEN 0 ELSE s.total_booked - x.party END, updated_at = now()
  FROM jsonb_to_recordset($2::jsonb) AS x(session_id uuid, booking_type text, party int)
  WHERE s.id = x.session_id
  RETURNING s.id
),
pass AS (
  UPDATE customer_session_passes p SET sessions_remaining = p.sessions_remaining + x.n, updated_at = now()
  FROM jsonb_to_recordset($3::jsonb) AS x(pass_id uuid, n int)
  WHERE p.id = x.pass_id
  RETURNING p.id
),
credits AS (
  UPDATE customer_memberships m SET ${addonCreditsBackFromLines('a.order_id = $1::uuid')}, updated_at = now()
  FROM jsonb_to_recordset($4::jsonb) AS x(membership_id uuid, quantity int)
  WHERE m.id = x.membership_id
  RETURNING m.id, m.addon_credits_period_id
),
stock AS (
  UPDATE product_variants v SET stock_quantity = v.stock_quantity + x.quantity, updated_at = now()
  FROM jsonb_to_recordset($5::jsonb) AS x(variant_id uuid, quantity int)
  WHERE v.id = x.variant_id
  RETURNING v.id
),
places AS (
  UPDATE events e SET places_booked = e.places_booked - x.places, updated_at = now()
  FROM jsonb_to_recordset($6::jsonb) AS x(event_id uuid, places int)
  WHERE e.id = x.event_id
  RETURNING e.id
),
credit AS (
  UPDATE customers c SET store_credit_balance = c.store_credit_balance + $8::numeric, updated_at = now()
  WHERE c.id = $7::uuid AND $8::numeric > 0
  RETURNING c.id
),
card AS (
  UPDATE gift_cards g
  SET remaining_balance = g.remaining_balance + r.amount_used,
      redeemed_at = CASE WHEN g.redeemed_at >= r.redeemed_at THEN NULL ELSE g.redeemed_at END,
      updated_at = now()
  FROM (SELECT gift_card_id, sum(amount_used) AS amount_used, min(redeemed_at) AS redeemed_at
        FROM gift_card_redemptions WHERE order_id = $1::uuid GROUP BY gift_card_id) r
  WHERE g.id = r.gift_card_id
  RETURNING g.id
),
addon_lines AS (DELETE FROM addon_order_lines WHERE order_id = $1::uuid RETURNING id),
ledger AS (DELETE FROM stock_adjustments WHERE reason = 'Sale (Order #' || $1::text || ')' RETURNING id),
card_use AS (DELETE FROM gift_card_redemptions WHERE order_id = $1::uuid RETURNING id),
credit_rows AS (DELETE FROM store_credit_transactions WHERE order_id = $1::uuid RETURNING id),
lines AS (DELETE FROM order_line_items WHERE order_id = $1::uuid RETURNING id),
booking AS (DELETE FROM bookings WHERE id = ANY($9::uuid[]) RETURNING id),
passes AS (DELETE FROM customer_session_passes WHERE id = ANY($10::uuid[]) RETURNING id),
memberships AS (DELETE FROM customer_memberships WHERE id = ANY($11::uuid[]) AND stripe_subscription_id IS NULL RETURNING id),
event_booking AS (DELETE FROM event_bookings WHERE id = ANY($12::uuid[]) RETURNING id),
bought_card AS (DELETE FROM gift_cards WHERE id = ANY($13::uuid[]) RETURNING id),
removed AS (DELETE FROM orders WHERE id = $1::uuid AND payment_status = 'pending' RETURNING id)
SELECT (SELECT count(*)::int FROM removed) AS orders_removed,
       (SELECT count(*)::int FROM capacity) AS sessions_given_back,
       (SELECT count(*)::int FROM pass) AS passes_given_back,
       (SELECT count(*)::int FROM credits) AS memberships_given_back,
       (SELECT count(*)::int FROM stock) AS variants_given_back,
       (SELECT count(*)::int FROM places) AS events_given_back,
       (SELECT count(*)::int FROM credit) AS customers_given_back,
       (SELECT count(*)::int FROM card) AS gift_cards_given_back,
       (SELECT count(*)::int FROM booking) AS bookings_removed,
       (SELECT count(*)::int FROM event_booking) AS event_bookings_removed,
       (SELECT count(*)::int FROM bought_card) AS gift_cards_removed,
       (SELECT count(*)::int FROM passes) AS passes_removed,
       (SELECT count(*)::int FROM memberships) AS memberships_removed,
       (SELECT count(*)::int FROM lines) AS lines_removed,
       (SELECT count(*)::int FROM addon_lines) AS addon_lines_removed,
       (SELECT count(*)::int FROM ledger) AS ledger_rows_removed,
       (SELECT count(*)::int FROM card_use) AS gift_card_uses_removed,
       (SELECT count(*)::int FROM credit_rows) AS store_credit_rows_removed,
       ${addonCreditLinesBackSql('credits', 'a.order_id = $1::uuid')} AS addon_credit_lines`

type Undone = Record<
  | 'orders_removed'
  | 'sessions_given_back'
  | 'passes_given_back'
  | 'memberships_given_back'
  | 'variants_given_back'
  | 'events_given_back'
  | 'customers_given_back'
  | 'gift_cards_given_back'
  | 'bookings_removed'
  | 'event_bookings_removed'
  | 'gift_cards_removed'
  | 'passes_removed'
  | 'memberships_removed'
  | 'lines_removed'
  | 'addon_lines_removed'
  | 'ledger_rows_removed'
  | 'gift_card_uses_removed'
  | 'store_credit_rows_removed',
  number
>

/**
 * W89c (W89a plan L5; WQ140: a guest is only ever a new email): a customer record a website order's T1 made, removed with
 * the order when nothing else names it: no login, and no order, booking, event booking, membership, pass, gift card
 * bought, store credit row, promo use or promo code of its own (every key that points at a customer). Its own statement,
 * after the order's rows have gone, so every foreign key is checked against what is left. Locked already (the undo's
 * lockForOrder holds it), so an order, a sign-in's link or a store credit change for it meanwhile waits for this, and
 * one that went first is seen here and keeps it.
 */
export const REMOVE_MADE_CUSTOMER_SQL = `
DELETE FROM customers c
WHERE c.id = $1::uuid AND c.auth_user_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM bookings x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM event_bookings x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM customer_memberships x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM customer_session_passes x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM gift_cards x WHERE x.purchaser_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM store_credit_transactions x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM promo_code_redemptions x WHERE x.customer_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM promo_codes x WHERE x.restricted_customer_id = c.id)
RETURNING c.id, c.stripe_customer_id`

/** W86c1: each session's places to give back (a private one goes back to empty), from every booking on it. */
export function placesBySession(bookings: readonly BookingPart[]): Array<{ session_id: string; booking_type: string | null; party: number }> {
  const bySession = new Map<string, { session_id: string; booking_type: string | null; party: number }>()
  for (const booking of bookings) {
    const seen = bySession.get(booking.session_id)
    if (seen) {
      seen.party += booking.party_size
      if (booking.booking_type === 'private') seen.booking_type = 'private'
    } else bySession.set(booking.session_id, { session_id: booking.session_id, booking_type: booking.booking_type, party: booking.party_size })
  }
  return [...bySession.values()]
}

/** W86c1: each pass's sessions to give back: one for each booking that took one from it. */
export function sessionsByPass(bookings: readonly BookingPart[]): Array<{ pass_id: string; n: number }> {
  const byPass = new Map<string, number>()
  for (const booking of bookings) if (booking.pass_to_give_back) byPass.set(booking.pass_to_give_back, (byPass.get(booking.pass_to_give_back) ?? 0) + 1)
  return [...byPass].map(([pass_id, n]) => ({ pass_id, n }))
}

/** W86c1: each event's places to give back, from every event booking on it. */
export function placesByEvent(events: readonly EventPart[]): Array<{ event_id: string; places: number }> {
  const byEvent = new Map<string, number>()
  for (const event of events) byEvent.set(event.event_id, (byEvent.get(event.event_id) ?? 0) + event.places)
  return [...byEvent].map(([event_id, places]) => ({ event_id, places }))
}

/** W86c1: a booking's name in the words: "the booking" when the order has one, else "booking 2 of 3". */
export const bookingName = (index: number, total: number): string => (total > 1 ? `booking ${index + 1} of ${total}` : 'the booking')
const eventName = (index: number, total: number): string => (total > 1 ? `event booking ${index + 1} of ${total}` : 'the event booking')

/**
 * W86c1a (WQ118): what now depends on a booking of the order, each as the end of a sentence about it ("booking 2 of 3
 * is checked in"). Empty when nothing does.
 */
export function inUseWords(use: BookingInUse | undefined): string[] {
  if (!use) return []
  return [
    ...(use.checked_in ? ['is checked in'] : []),
    ...(use.other_addons ? ['has an add-on added since'] : []),
    ...(use.other_lines ? ['has a guest added since, on another order'] : []),
    ...(use.store_credit ? ['has store credit recorded against it'] : []),
    ...(use.gift_card_uses ? ['has a gift card payment recorded against it'] : []),
  ]
}

/**
 * What old code has changed since T1 wrote the order (W10 review L1), read after the order's lock: each
 * booking must still be `confirmed`, on T1's session, with T1's party size (from the pending record's
 * `held_booking`, or W86c1's `held_bookings`, matched by the id T1 gave each booking), and each event booking still
 * `pending`. A record written before W12 holds no booking, so only the bookings' status is checked for it. W86c1a
 * (WQ118): and nothing else may depend on a booking (`bookings_in_use`: checked in, another order's add-on or line, a
 * store credit row, a gift card payment), whatever the record holds. Empty when nothing has changed. An order of one
 * booking and one event is worded exactly as before W86c1.
 */
export function changedSince(snapshot: PendingSnapshot | null, parts: Pick<OrderParts, 'bookings' | 'events' | 'bookings_in_use'>): string[] {
  const changed: string[] = []
  const held = heldBookingsOf(snapshot)
  const bookings = parts.bookings
  const total = Math.max(held.length, bookings.length)
  const inUse = new Map(parts.bookings_in_use.map((use) => [use.id, use]))
  const dependsOn = (name: string, id: string): string[] => inUseWords(inUse.get(id)).map((words) => `${name} ${words}`)
  // Each held booking with the booking it is now: by id (W86c1's record), else (one booking) the order's one.
  const pairs = held.map((entry, i) => ({ entry, i, booking: entry.booking_id ? bookings.find((one) => one.id === entry.booking_id) : bookings[i] }))
  for (const { entry, i, booking } of pairs) {
    const name = bookingName(i, total)
    if (!booking) {
      changed.push(`${name} is gone`)
      continue
    }
    if (booking.status !== 'confirmed') changed.push(`${name} is ${booking.status}`)
    if (booking.session_id !== entry.session_id) changed.push(`${name} was moved to another session`)
    if (booking.party_size !== entry.party_size) changed.push(`${total > 1 ? `${name}: ` : ''}the party size is ${booking.party_size}, not ${entry.party_size}`)
    changed.push(...dependsOn(name, booking.id))
  }
  // Any booking no held entry names (a record written before W12): its status, and (W86c1a) what depends on it.
  const named = new Set(pairs.flatMap(({ booking }) => (booking ? [booking.id] : [])))
  bookings.forEach((booking, i) => {
    if (named.has(booking.id)) return
    if (booking.status !== 'confirmed') changed.push(`${bookingName(i, total)} is ${booking.status}`)
    changed.push(...dependsOn(bookingName(i, total), booking.id))
  })
  parts.events.forEach((event, j) => {
    if (event.status !== 'pending') changed.push(`${eventName(j, parts.events.length)} is ${event.status}`)
  })
  return changed
}

/**
 * W86c1: the bookings of the order that nobody has changed since T1 wrote them: still `confirmed`, on T1's session,
 * with T1's party size, by the pending record (matched by id, or the one booking of an order the record names as
 * `held_booking`). A record that holds no booking (written before W12) can't say, so none counts as unchanged.
 * W86c1a (WQ118): nor does one something else now depends on (`bookings_in_use`): it is left as found, for a person.
 */
export function unchangedBookings(snapshot: PendingSnapshot | null, parts: Pick<OrderParts, 'bookings' | 'bookings_in_use'>): BookingPart[] {
  const held = heldBookingsOf(snapshot)
  const { bookings } = parts
  const inUse = new Set(parts.bookings_in_use.map((use) => use.id))
  return bookings.filter((booking) => {
    const [only] = held
    const entry = held.find((one) => one.booking_id === booking.id) ?? (held.length === 1 && bookings.length === 1 && only && !only.booking_id ? only : undefined)
    return (
      entry !== undefined &&
      !inUse.has(booking.id) &&
      booking.status === 'confirmed' &&
      booking.session_id === entry.session_id &&
      booking.party_size === entry.party_size
    )
  })
}

/**
 * W19 (W17 review S2): the bookings the order's lines point at, locked. W86c1: every one of them, in id order, so an
 * undo and a booking change (which locks its booking first) queue rather than deadlock, whatever the order of lines.
 * Exported for the manual close, which gives back the bookings nobody changed.
 */
export const UNDO_BOOKING_LOCK_SQL = `
SELECT id FROM bookings
WHERE id IN (SELECT booking_id FROM order_line_items WHERE order_id = $1::uuid AND booking_id IS NOT NULL)
ORDER BY id
FOR UPDATE`

/** W14b: exported for the manual close (close-stuck.ts), which runs it inside its own transaction after its own checks. */
export async function undoInTransaction(tx: Tx, orderId: string, options: UndoOptions): Promise<UndoOutcome> {
  // 1. The order first (LOCK_ORDER), so T2 and another undo queue behind it and see what this did.
  const order = (
    await tx.query<LockedOrder>('SELECT customer_id, payment_status, reader_payment FROM orders WHERE id = $1::uuid FOR UPDATE', [orderId])
  )[0]
  if (!order) return { undone: false, reason: 'gone' }
  if (order.payment_status === 'paid') return { undone: false, reason: 'paid' }
  if (order.payment_status !== 'pending') return { undone: false, reason: 'not_pending' }
  // W13: a compensation has started on it: only that compensation, finished, may undo it.
  if (order.reader_payment && 'compensation' in order.reader_payment && !options.compensated) return { undone: false, reason: 'compensating' }
  // W19 (W17 review S2, LOCK_ORDER): the order's bookings straight after the order, before the customer and the rest,
  // as a booking change (step D) takes the booking before the customer, so the two queue rather than deadlock. FOR
  // UPDATE: the undo deletes the bookings below, and this is the lock their DELETE takes.
  await tx.query(UNDO_BOOKING_LOCK_SQL, [orderId])

  // 2. What it holds, read now the order is locked.
  const parts = (await tx.query<OrderParts>(PARTS_SQL, [orderId]))[0] as OrderParts
  const { bookings, events } = parts

  // W12: what T1 claimed is only T1's to give back while old code hasn't changed it (W10 review L1).
  const changed = changedSince(order.reader_payment, parts)
  if (changed.length > 0) return { undone: false, reason: 'changed_since', changed }

  // 3. Everything it gives back to, in LOCK_ORDER (each kind in id order), so an order placed meanwhile can't deadlock with it.
  const sessions = placesBySession(bookings)
  const passes = sessionsByPass(bookings)
  const eventPlaces = placesByEvent(events)
  await lockForOrder(tx, {
    customerId: order.customer_id,
    promoCode: null,
    sessionIds: sessions.map((session) => session.session_id),
    creditMembershipIds: [],
    customersOwnCredits: false,
    sessionPassIds: passes.map((pass) => pass.pass_id),
    addonMembershipIds: parts.addon_credits.map((credit) => credit.membership_id),
    productVariantIds: parts.stock.map((line) => line.variant_id),
    eventIds: eventPlaces.map((event) => event.event_id),
    giftCardIds: parts.gift_cards_used,
  })

  // 4. Given back and removed, in one statement.
  const { addon_credit_lines: creditLines, ...done } = (
    await tx.query<Undone & { addon_credit_lines: AddonCreditLineBack[] }>(UNDO_SQL, [
      orderId,
      sessions,
      passes,
      parts.addon_credits,
      parts.stock,
      eventPlaces,
      order.customer_id,
      parts.store_credit,
      bookings.map((booking) => booking.id),
      parts.passes_bought,
      parts.memberships_bought,
      events.map((event) => event.booking_id),
      parts.gift_cards_bought,
    ])
  )[0] as Undone & { addon_credit_lines: AddonCreditLineBack[] }
  const expect = (what: keyof Undone, count: number) => {
    if (done[what] !== count) throw new Error(`The undo did not finish: ${what} ${done[what]} of ${count}.`)
  }
  // W92c2a (the W92c2 review's should-fix 3): part of a line's add-on credits didn't go back (a new month's credits had
  // replaced its month's while the order was held), so the record says what did, line by line. Only then: an undo that
  // gave every credit back is recorded as before.
  const creditsBack = creditLines.some((line) => creditsNotBack(line) > 0) ? { addonCreditsBack: creditLines } : {}
  expect('orders_removed', 1)
  expect('sessions_given_back', sessions.length)
  expect('bookings_removed', bookings.length)
  expect('passes_given_back', passes.length)
  expect('memberships_given_back', parts.addon_credits.length)
  expect('variants_given_back', parts.stock.length)
  expect('events_given_back', eventPlaces.length)
  expect('event_bookings_removed', events.length)
  expect('customers_given_back', Number(parts.store_credit) > 0 ? 1 : 0)
  expect('gift_cards_given_back', parts.gift_cards_used.length)
  expect('gift_cards_removed', parts.gift_cards_bought.length)
  expect('passes_removed', parts.passes_bought.length)
  // A membership bought here with a subscription on it was finished by T2 (paid, refused above): never removed.
  expect('memberships_removed', parts.memberships_bought.length)

  // W89c (W89a plan L5): a guest's record this order's T1 made goes with it, unless something else names it now.
  const record = order.reader_payment
  const made = record?.method === 'website' && record.customer_made === true
  const removedRows = made ? await tx.query<{ id: string; stripe_customer_id: string | null }>(REMOVE_MADE_CUSTOMER_SQL, [order.customer_id]) : []
  const customerRemoved = removedRows.length === 1
  // W89c2 (S6): its Stripe customer, deleted after this transaction (made-customer-stripe.ts). The record's own id, else
  // the one the order's intent was made for; none: found by its tag.
  const stripeCustomerId = removedRows[0]?.stripe_customer_id ?? (record?.method === 'website' ? record.stripe_customer_id : null) ?? null

  // 5. The record, with the snapshot and what went, as the rows themselves are gone (W03-decisions Q20; W92o3: but for
  //    the mobile and date of birth the checkout asked for). W13: after a compensation, what it cancelled and refunded
  //    first (order.compensate).
  const entry = { actorType: options.actor.type, actorId: options.actor.id, entityType: 'order', entityId: orderId, requestId: options.requestId }
  await audit.recordAll(tx, [
    ...(options.compensated ? [{ ...entry, action: 'order.compensate', details: options.compensated }] : []),
    {
      ...entry,
      action: 'order.undo',
      details: {
        why: options.why,
        snapshot: snapshotForRecord(order.reader_payment),
        parts: partsForRecord(parts),
        removed: done,
        ...creditsBack,
        ...(made ? { customerMade: true, customerRemoved } : {}),
      },
    },
    // W89c2 (S6): the removed record's Stripe customer is owed a delete until `customer.stripe_deleted` says it is done.
    ...(customerRemoved
      ? [{ ...entry, action: STRIPE_CUSTOMER_TO_DELETE, entityType: 'customer', entityId: order.customer_id, details: { orderId, stripeCustomerId } }]
      : []),
  ])
  return { undone: true, ...creditsBack }
}

/**
 * Undoes a pending order in one transaction: all of it or none of it. Safe to run twice and alongside
 * T2: each locks the order first, so the second finds it gone (and does nothing) or paid (and refuses).
 * An undo that fails leaves the order pending, holding its claims, for the next try (reconcile, W12),
 * never half undone. It calls nothing outside the database, so a deadlock is run once more, as T1.
 */
export async function undoOrder(db: Db, orderId: string, options: UndoOptions): Promise<UndoOutcome> {
  const opensItsOwn = !inOpenTransaction(db)
  const work = (tx: Tx) => undoInTransaction(tx, orderId, options)
  try {
    return await db.transaction(work)
  } catch (err) {
    if (!opensItsOwn || !isDeadlock(err)) throw err
    return db.transaction(work)
  }
}
