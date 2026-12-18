// Ported from backend/paddock/createBooking.ts: the writes. Its checks are in basket-booking.ts (W05),
// which T1 runs first, on rows place-order.ts has already locked. W86c1: every booking of an order in one statement.
import 'server-only'
import type { BasketLineRef, BasketSeat } from '@/contracts'
import type { Tx } from '@/server/db'
import { bookingRefusal } from './order-refusal'

export type PayBy = BasketSeat['payBy']

export interface SeatToWrite {
  guestType: 'account_holder' | 'additional_guest'
  /** Trimmed. */
  name: string
  email: string | null
  /** The account holder's only: guests give none. */
  dateOfBirth: string | null
  /** quote_booking's price for the seat, as it gave it. Null on a private booking, priced as a whole. */
  unitPrice: string | null
  /** The promo's share of this seat, taken off unitPrice as createOrder took it off the written seat (W09). */
  discount: number
  payBy: PayBy
  /**
   * W89c (W89a plan L14): the website's account holder accepted the waiver at checkout: its version, written on this
   * seat with the time and method `checkout`. Null (every staff seat, and every guest's): not accepted here.
   */
  waiverVersion?: string | null
}

export interface BookingToWrite {
  /**
   * W86c1: the booking's id, made by T1 so the pending record can name each booking before it is written. Made here
   * when missing.
   */
  id?: string
  sessionId: string
  customerId: string
  bookingType: 'public' | 'private'
  /** The money seats, less the promo's share (W09). A private booking's whole price, less its share. */
  pricePaid: number
  /** What the booking is recorded as, once a credit that can't apply has fallen back to paid. */
  redemptionSource: PayBy
  redeemedMembershipId: string | null
  redeemedSessionPassId: string | null
  /** Seat 1 on a membership credit: the period it spends from. The guarded claim re-checks it. */
  creditPeriodId: string | null
  /** Seat 1 on a pass: the pass a session is taken from. */
  passToClaim: string | null
  /** The session's band: quote_booking gives the same for every seat. */
  bandId: string | null
  /** Trimmed, at most 500 characters, null when empty. */
  specialRequests: string | null
  /** In the order given: seat 1 is the account holder (W89c: a guest when `holderAway`). */
  seats: readonly SeatToWrite[]
  /**
   * W89c (backend log 1): the payer doesn't attend, so seat 1 is a guest and everyone is under the 18+ tick, which the
   * rule required even for one person: it is stamped whatever the party size.
   */
  holderAway?: true
  /** W86c1: the basket line a refusal names, for a basket sent in list form (W86b: none for single fields). */
  line?: BasketLineRef
}

/** An add-on on the booking, as addon_order_lines records it. */
export interface BookingAddonToWrite {
  addonId: string
  quantity: number
  priceAtPurchase: number
  redemptionSource: 'paid' | 'membership_credit'
  redeemedMembershipId: string | null
  /**
   * W92c2 (WQ201): of a credit line's `quantity`, the credits from its membership's bonus (after the period's own:
   * credits/addon-credits.ts). Missing: none.
   */
  bonusCreditsUsed?: number
}

/** W86c1: one booking's order line and its add-ons. */
export interface BookingLinePart {
  /** The booking line's place among the order's lines, from 1. */
  linePosition: number
  /** The money seats, before any promo, and the promo's share of them. */
  linePrice: number
  lineDiscount: number
  addons: readonly BookingAddonToWrite[]
}

/**
 * The booking's part of an order that T1 has already written (W07): its order line, its add-ons
 * and the add-on credits they draw. The order is written first, so a pass bought in the same basket
 * exists before the booking claims a session from it.
 */
export interface BookingOrderPart extends BookingLinePart {
  orderId: string
  /** The clock the order's other lines were written from, as text, so this line sorts among them. */
  linesAt: string
  /** Add-on credits to draw, one entry per membership (W92c2: `fromBonus` of them from its bonus; missing, none). */
  credits: ReadonlyArray<{ membershipId: string; quantity: number; fromBonus?: number }>
}

/** W86c1: the order's part of every booking it writes: each booking's line (in the same order), and the add-on credits of all of them. */
export interface BookingsOrderPart {
  orderId: string
  linesAt: string
  lines: readonly BookingLinePart[]
  /**
   * One entry per membership, for every booking's add-ons together: one claim each for the whole order. W92c2 (WQ201):
   * `fromBonus` of `quantity` from the membership's bonus, once its period's own are all taken (missing: none).
   */
  credits: ReadonlyArray<{ membershipId: string; quantity: number; fromBonus?: number }>
}

/**
 * Every booking of the order in one statement (W86c1, W86a plan 4.2 item 3: the 20 ms rule, no statement per
 * booking): the places (a private session takes all of it), the pass sessions, the credit periods, the bookings, then
 * a row per seat. Each claim is one guarded UPDATE or check per session, per pass and per credit period that
 * re-checks inside itself, and the bookings are only written when every one of them holds: a claim short of what was
 * sent writes no booking at all. The seats get created_at from the clock, a millisecond apart in seat order, because
 * now() doesn't move inside a transaction and the screens read a booking's seats `ORDER BY created_at, id` with the
 * account holder first (W03-plan 2.4 item 7). A millisecond, not a microsecond, because the drivers read times to the
 * millisecond: closer rows would read as tied.
 *
 * - A pass is claimed once for every booking of the order on it: as many sessions as there are bookings
 *   (`sessions_remaining >= n`), not expired, and covering every one of their sessions.
 * - A credit period is checked once for every booking of the order on it: the live credit bookings already on it plus
 *   this order's may not pass `credits_allocated` (or it is unlimited), and its membership must be live. Counted here,
 *   not inside each booking's insert: an insert can't see the rows the same statement inserts beside it, so three
 *   bookings counted one by one against a 2-credit period would each find a credit left (W86a "What surprised me" 3).
 *
 * T1 has locked the sessions, the credit periods and the passes and checked them before this runs, so
 * a claim that fails here means something changed that the locks should have stopped. Each one is
 * still refused with createBooking's reason, on the booking it fails for, and the transaction rolls back.
 *
 * The one difference from createBooking: when the guarded insert finds no credit, createBooking wrote
 * the seat as paid instead. Under the period lock that can't happen, and paying for the seat then
 * would take a figure the order has already checked against what staff confirmed, so it is refused.
 *
 * With an order (W07), the same statement writes each booking's order line, its add-ons with their
 * order, and the add-on credits they draw (one claim per membership for the whole order), as the order's statement did
 * in W06. A line's created_at comes from the clock the order's other lines used, so it keeps its place among them.
 * W92c2 (WQ201): each membership's claim is in two parts, its period's own credits and then its bonus (the caller's split,
 * credits/addon-credits.ts), and the claim holds only with enough of each and no bonus taken while any of the period's
 * own is left. Each credit line records the period the count was for (the claim's answer) and its credits from bonus,
 * so a return gives each back where it came from.
 *
 * A promo (W09): createOrder took each seat's share off its written unit_price, and the booking's
 * share off price_paid, once createBooking had written them. Here they are written so, in the one
 * statement; the booking's line keeps the price before the promo, with the share as its discount.
 *
 * W86c1: exported for its own test (one session short writes nothing at all, place-order-postgres.test.ts).
 */
export const BOOKINGS_SQL = `
WITH clock AS (SELECT clock_timestamp() AS at),
b AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb)
    AS b(id uuid, session_id uuid, booking_type text, party int, price_paid numeric, redemption_source text,
         redeemed_membership_id uuid, redeemed_session_pass_id uuid, pass_to_claim uuid, band_id uuid, credit_period_id uuid,
         special_requests text, holder_away boolean)
),
capacity AS (
  UPDATE sessions s
  SET total_booked = CASE WHEN b.booking_type = 'private' THEN s.capacity ELSE s.total_booked + b.party END, updated_at = now()
  FROM b
  WHERE s.id = b.session_id AND s.status = 'open'
    AND CASE WHEN b.booking_type = 'private' THEN s.total_booked = 0 ELSE (s.capacity - s.total_booked) >= b.party END
  RETURNING s.id, s.start_time, s.end_time
),
held AS (SELECT (SELECT count(*) FROM capacity) = (SELECT count(*) FROM b) AS ok),
pass_need AS (
  SELECT pass_to_claim AS id, count(*)::int AS n, array_agg(session_id) AS session_ids
  FROM b WHERE pass_to_claim IS NOT NULL GROUP BY pass_to_claim
),
pass AS (
  UPDATE customer_session_passes p
  SET sessions_remaining = p.sessions_remaining - need.n, updated_at = now()
  FROM pass_need need
  WHERE p.id = need.id AND p.sessions_remaining >= need.n
    AND p.expiry_date >= (now() AT TIME ZONE 'Europe/London')::date
    AND (SELECT bool_and(pass_covers_session(p.pass_type_id, covered.session_id)) FROM unnest(need.session_ids) AS covered(session_id))
    AND (SELECT ok FROM held)
  RETURNING p.id
),
period_need AS (
  SELECT credit_period_id AS id, count(*)::int AS n FROM b WHERE credit_period_id IS NOT NULL GROUP BY credit_period_id
),
period AS (
  SELECT need.id, need.n, COALESCE(p.is_unlimited, false) AS unlimited, p.credits_allocated AS allocated,
         cm.subscription_status = 'active'
           AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (now() AT TIME ZONE 'Europe/London')::date) AS active,
         (SELECT count(*)::int FROM bookings x
          WHERE x.credit_period_id = p.id AND x.redemption_source = 'membership_credit' AND x.status <> 'cancelled') AS used
  FROM period_need need
  JOIN membership_credit_periods p ON p.id = need.id
  JOIN customer_memberships cm ON cm.id = p.membership_id
),
period_held AS (
  SELECT id FROM period WHERE active AND (unlimited OR used + n <= allocated)
),
go AS (
  SELECT (SELECT ok FROM held)
     AND (SELECT count(*) FROM pass) = (SELECT count(*) FROM pass_need)
     AND (SELECT count(*) FROM period_held) = (SELECT count(*) FROM period_need) AS ok
),
booking AS (
  INSERT INTO bookings
    (id, session_id, customer_id, party_size, status, price_paid, redemption_source, start_time, end_time,
     redeemed_membership_id, redeemed_session_pass_id, band_id, credit_period_id, special_requests,
     guests_over_18_confirmed_at)
  SELECT b.id, capacity.id, $2::uuid, b.party, 'confirmed', b.price_paid, b.redemption_source, capacity.start_time, capacity.end_time,
         b.redeemed_membership_id, b.redeemed_session_pass_id, b.band_id, b.credit_period_id, b.special_requests,
         CASE WHEN b.party > 1 OR b.holder_away IS TRUE THEN now() END
  FROM b
  JOIN capacity ON capacity.id = b.session_id
  WHERE (SELECT ok FROM go)
  RETURNING id
),
seats AS (
  INSERT INTO booking_guests
    (booking_id, guest_type, guest_name, guest_email, date_of_birth, waiver_accepted, waiver_version, waiver_accepted_at, waiver_method,
     unit_price, pay_by, created_at)
  SELECT booking.id, g.guest_type, g.guest_name, g.guest_email, g.date_of_birth, g.waiver_version IS NOT NULL, g.waiver_version,
         CASE WHEN g.waiver_version IS NOT NULL THEN now() END, CASE WHEN g.waiver_version IS NOT NULL THEN 'checkout' END,
         g.unit_price - g.discount, g.pay_by, clock.at + g.seat_no * interval '1 millisecond'
  FROM booking
  CROSS JOIN clock
  JOIN jsonb_to_recordset($3::jsonb)
    AS g(booking_id uuid, seat_no int, guest_type text, guest_name text, guest_email text, date_of_birth date, unit_price numeric,
         discount numeric, pay_by text, waiver_version text)
    ON g.booking_id = booking.id
  RETURNING id
),
line AS (
  INSERT INTO order_line_items (order_id, item_type, quantity, unit_price, line_total, booking_id, discount_amount, created_at)
  SELECT $4::uuid, 'booking', 1, l.price, l.price, booking.id, l.discount,
         $5::timestamptz + l.position * interval '1 millisecond'
  FROM booking
  JOIN jsonb_to_recordset($6::jsonb) AS l(booking_id uuid, position int, price numeric, discount numeric) ON l.booking_id = booking.id
  WHERE $4::uuid IS NOT NULL
  RETURNING id
),
credits AS (
  UPDATE customer_memberships m
  SET addon_credits_remaining = m.addon_credits_remaining - x.from_period, bonus_addon_credits = m.bonus_addon_credits - x.from_bonus,
      updated_at = now()
  FROM jsonb_to_recordset($7::jsonb) AS x(membership_id uuid, from_period int, from_bonus int)
  WHERE m.id = x.membership_id AND m.addon_credits_remaining >= x.from_period AND m.bonus_addon_credits >= x.from_bonus
    AND (x.from_bonus = 0 OR m.addon_credits_remaining = x.from_period) AND m.is_herd = true
    AND EXISTS (SELECT 1 FROM booking)
  RETURNING m.id, m.addon_credits_period_id
),
booking_addons AS (
  INSERT INTO addon_order_lines
    (booking_id, addon_id, quantity, price_at_purchase, sku_at_purchase, redemption_source, redeemed_membership_id, order_id, created_at,
     addon_credits_period_id, bonus_credits_used)
  SELECT booking.id, a.addon_id, a.quantity, a.price_at_purchase, COALESCE(ad.sku, ad.id::text), a.redemption_source,
         a.redeemed_membership_id, $4::uuid, clock.at + a.position * interval '1 millisecond',
         drawn.addon_credits_period_id, a.bonus_credits_used
  FROM booking
  CROSS JOIN clock
  JOIN jsonb_to_recordset($8::jsonb)
    AS a(booking_id uuid, position int, addon_id uuid, quantity int, price_at_purchase numeric, redemption_source text, redeemed_membership_id uuid,
         bonus_credits_used int)
    ON a.booking_id = booking.id
  JOIN addons ad ON ad.id = a.addon_id
  LEFT JOIN credits drawn ON a.redemption_source = 'membership_credit' AND drawn.id = a.redeemed_membership_id
  RETURNING id
)
SELECT (SELECT COALESCE(array_agg(id), '{}') FROM capacity) AS sessions_claimed,
       (SELECT COALESCE(array_agg(id), '{}') FROM pass) AS passes_claimed,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'id', p.id, 'remaining', p.sessions_remaining,
                 'expired', p.expiry_date < (now() AT TIME ZONE 'Europe/London')::date)), '[]'::jsonb)
        FROM customer_session_passes p JOIN pass_need need ON need.id = p.id) AS passes,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('booking_id', b.id, 'covers', pass_covers_session(p.pass_type_id, b.session_id))), '[]'::jsonb)
        FROM b JOIN customer_session_passes p ON p.id = b.pass_to_claim) AS pass_covers,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'id', id, 'held', id IN (SELECT id FROM period_held), 'used', used, 'allocated', allocated,
                 'unlimited', unlimited, 'active', active)), '[]'::jsonb)
        FROM period) AS periods,
       (SELECT COALESCE(array_agg(id), '{}') FROM booking) AS bookings_written,
       (SELECT count(*)::int FROM seats) AS seats_written,
       (SELECT count(*)::int FROM line) AS lines_written,
       (SELECT COALESCE(array_agg(id), '{}') FROM credits) AS credits_claimed,
       (SELECT count(*)::int FROM booking_addons) AS addons_written`

export interface BookingsWritten {
  sessions_claimed: string[]
  passes_claimed: string[]
  passes: Array<{ id: string; remaining: number; expired: boolean }>
  pass_covers: Array<{ booking_id: string; covers: boolean | null }>
  periods: Array<{ id: string; held: boolean; used: number; allocated: number | null; unlimited: boolean; active: boolean }>
  bookings_written: string[]
  seats_written: number
  lines_written: number
  credits_claimed: string[]
  addons_written: number
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/** W86c1: the bookings with their ids, as the statement writes them (an id made here where T1 made none). */
export function withIds(bookings: readonly BookingToWrite[]): Array<BookingToWrite & { id: string }> {
  return bookings.map((booking) => ({ ...booking, id: booking.id ?? crypto.randomUUID() }))
}

/** W86c1: BOOKINGS_SQL's parameters. Exported for its own test. */
export function bookingsParams(bookings: ReadonlyArray<BookingToWrite & { id: string }>, order?: BookingsOrderPart): unknown[] {
  const customerIds = new Set(bookings.map((booking) => booking.customerId))
  if (customerIds.size > 1) throw new Error("An order's bookings are all its customer's.")
  // A second booking on one session is on the same day, which the rule refuses (duplicate_day_booking, WQ116).
  if (new Set(bookings.map((booking) => booking.sessionId)).size !== bookings.length) throw new Error('Two of the bookings to write are on one session.')
  if (order && order.lines.length !== bookings.length) throw new Error(`The order has ${order.lines.length} booking lines for ${bookings.length} bookings.`)
  // Add-ons take their created_at from one count across the order's bookings, so two bookings' add-ons never tie.
  let addonPosition = 0
  return [
    bookings.map((booking) => ({
      id: booking.id,
      session_id: booking.sessionId,
      booking_type: booking.bookingType,
      party: booking.seats.length,
      price_paid: round2(booking.pricePaid),
      redemption_source: booking.redemptionSource,
      redeemed_membership_id: booking.redeemedMembershipId,
      redeemed_session_pass_id: booking.redeemedSessionPassId,
      pass_to_claim: booking.passToClaim,
      band_id: booking.bandId,
      credit_period_id: booking.creditPeriodId,
      special_requests: booking.specialRequests,
      holder_away: booking.holderAway === true,
    })),
    bookings[0]?.customerId ?? null,
    bookings.flatMap((booking) =>
      booking.seats.map((seat, i) => ({
        booking_id: booking.id,
        seat_no: i + 1,
        guest_type: seat.guestType,
        guest_name: seat.name,
        guest_email: seat.email,
        date_of_birth: seat.dateOfBirth,
        unit_price: seat.unitPrice,
        discount: seat.discount,
        pay_by: seat.payBy,
        waiver_version: seat.waiverVersion ?? null,
      }))
    ),
    order?.orderId ?? null,
    order?.linesAt ?? null,
    order
      ? bookings.map((booking, i) => {
          const line = order.lines[i] as BookingLinePart
          return { booking_id: booking.id, position: line.linePosition, price: round2(line.linePrice), discount: round2(line.lineDiscount) }
        })
      : [],
    (order?.credits ?? []).map((credit) => ({
      membership_id: credit.membershipId,
      from_period: credit.quantity - (credit.fromBonus ?? 0),
      from_bonus: credit.fromBonus ?? 0,
    })),
    order
      ? bookings.flatMap((booking, i) =>
          (order.lines[i]?.addons ?? []).map((addon) => {
            addonPosition += 1
            return {
              booking_id: booking.id,
              position: addonPosition,
              addon_id: addon.addonId,
              quantity: addon.quantity,
              price_at_purchase: addon.priceAtPurchase,
              redemption_source: addon.redemptionSource,
              redeemed_membership_id: addon.redeemedMembershipId,
              bonus_credits_used: addon.bonusCreditsUsed ?? 0,
            }
          })
        )
      : [],
  ]
}

/** The claims' refusals, in createBooking's order (places, then the pass, then the credit), each on the booking it fails for. */
function refuseShort(bookings: ReadonlyArray<BookingToWrite & { id: string }>, written: BookingsWritten): void {
  const claimed = new Set(written.sessions_claimed)
  const full = bookings.find((booking) => !claimed.has(booking.sessionId))
  if (full) throw bookingRefusal('insufficient_capacity', undefined, full.line)

  // In basket order of each pass's first booking. The booking that goes over is the one past what the pass has left.
  const passesClaimed = new Set(written.passes_claimed)
  for (const passId of new Set(bookings.flatMap((booking) => (booking.passToClaim ? [booking.passToClaim] : [])))) {
    if (passesClaimed.has(passId)) continue
    const onIt = bookings.filter((booking) => booking.passToClaim === passId)
    const state = written.passes.find((pass) => pass.id === passId)
    const usable = state !== undefined && !state.expired && state.remaining >= 1
    const notCovered = onIt.find((booking) => written.pass_covers.find((row) => row.booking_id === booking.id)?.covers === false)
    if (usable && notCovered) {
      // pass_covers_session is also false for a public session with no band: say so plainly.
      throw bookingRefusal(
        'session_pass_not_valid_for_band',
        notCovered.bandId
          ? "This is a Core pass, which can't be used for Peak or holiday sessions. Choose another way to pay."
          : "This session has no time band set, so a pass can't be used. Set the session's band or choose another way to pay.",
        notCovered.line
      )
    }
    const over = usable ? (onIt[state.remaining] ?? onIt[0]) : onIt[0]
    throw bookingRefusal('insufficient_session_pass_credit', undefined, over?.line)
  }

  for (const periodId of new Set(bookings.flatMap((booking) => (booking.creditPeriodId ? [booking.creditPeriodId] : [])))) {
    const state = written.periods.find((period) => period.id === periodId)
    if (state?.held) continue
    const onIt = bookings.filter((booking) => booking.creditPeriodId === periodId)
    const left = state && state.active && !state.unlimited ? Math.max(0, (state.allocated ?? 0) - state.used) : 0
    throw bookingRefusal('insufficient_membership_credit', undefined, (onIt[left] ?? onIt[0])?.line)
  }
}

/**
 * W86c1: writes every booking with its seats, and with `order` each one's order line, add-ons and the add-on credits
 * they draw, in one statement, and returns their ids in the order given. Throws createBooking's refusal, on the booking
 * it fails for, if a claim fails: nothing is written then.
 */
export async function writeBookings(tx: Tx, toWrite: readonly BookingToWrite[], order?: BookingsOrderPart): Promise<string[]> {
  if (toWrite.length === 0) return []
  const bookings = withIds(toWrite)
  const written = (await tx.query<BookingsWritten>(BOOKINGS_SQL, bookingsParams(bookings, order) as never[]))[0] as BookingsWritten

  refuseShort(bookings, written)
  // Every claim held but a credit booking's row wasn't written: as createBooking's guarded insert that found no credit.
  const rows = new Set(written.bookings_written)
  const unwritten = bookings.find((booking) => !rows.has(booking.id))
  if (unwritten?.creditPeriodId) throw bookingRefusal('insufficient_membership_credit', undefined, unwritten.line)
  const seats = bookings.reduce((sum, booking) => sum + booking.seats.length, 0)
  if (written.bookings_written.length !== bookings.length || written.seats_written !== seats) {
    throw new Error(`The bookings were not written whole: ${written.bookings_written.length} of ${bookings.length} bookings, ${written.seats_written} of ${seats} seats.`)
  }
  if (order) {
    if (written.credits_claimed.length !== order.credits.length) {
      // The first booking (in basket order) with an add-on on a membership whose credits fell short.
      const claimed = new Set(written.credits_claimed)
      const short = bookings.find((_, i) => (order.lines[i]?.addons ?? []).some((addon) => addon.redeemedMembershipId && order.credits.some((c) => c.membershipId === addon.redeemedMembershipId && !claimed.has(c.membershipId))))
      throw bookingRefusal('insufficient_addon_membership_credit', undefined, short?.line)
    }
    const addons = order.lines.reduce((sum, line) => sum + line.addons.length, 0)
    if (written.lines_written !== bookings.length || written.addons_written !== addons) {
      throw new Error(`The bookings' order lines were not written whole: ${written.lines_written} of ${bookings.length} lines, ${written.addons_written} of ${addons} add-ons.`)
    }
  }
  return bookings.map((booking) => booking.id)
}

/**
 * Writes the booking and its seats, and with `order` its order line, add-ons and add-on credits, and
 * returns its id. Throws createBooking's refusal if a claim fails. W86c1: one booking through writeBookings.
 */
export async function writeBooking(tx: Tx, booking: BookingToWrite, order?: BookingOrderPart): Promise<string> {
  const part: BookingsOrderPart | undefined = order
    ? { orderId: order.orderId, linesAt: order.linesAt, lines: [order], credits: order.credits }
    : undefined
  const [id] = await writeBookings(tx, [booking], part)
  return id as string
}
