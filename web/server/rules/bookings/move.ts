// New in W24 (D-plan 1.2, 3 N1/N2/N9, 4.2, 4.3, 4.7, 4.11; brief W24): moveBooking on the Worker. A booking moved to
// another session of its own type, repriced as the old function did, and the difference settled.
//
// The price, as the old function worked it out (D-plan 1.2's rules worth keeping exactly): a public booking is quoted
// seat by seat at the new session's band (quote_booking) and only the paid seats' differences move, a dearer move
// stopping at the new paid seats less what was paid toward them and the part refunds (Q28 and the W05 review's
// finding 7 cap); a private booking is priced at the new band's tier less those two; a refund is never more than is
// left; a booking with no seat prices (legacy) keeps its price (N9 left as it is); public to private and promo bookings
// are refused. Wayne's Q34 (N2): a membership credit stays only while the new band is credit-eligible for the level and
// the membership covers the new date (active, not past its last day); a pass seat only while the pass covers the new
// session and hasn't expired on that date. Otherwise the seat is charged its full new price and the credit or pass
// session is released. W58 (Wayne's Q54): a credit seat whose own membership has ended takes a credit from the
// customer's current membership first, when it covers the new date and has one left (CURRENT_MEMBERSHIP_CREDIT_SQL);
// only then is it charged, and the old membership's credit goes back as before. N1: the one-booking-a-day rule is checked before any money moves, with New Order's words (and
// the trigger's own refusal, should another booking race past the check, gets the same words, never the raw text).
//
// The dialog's first call is the quote (a read). The press sends the figures staff saw (Q18: `figures.amountDue`,
// signed; `toCollect`), and runs one transaction (C1, or R1 for a cheaper move), the booking locked in LOCK_ORDER with
// its customer, both sessions (id order), the session pass and the gift card:
// - same price, or dearer with no card money (cash, gift card, store credit), or cheaper to store credit: the places
//   on both sessions, the seats, the store credit and gift card (dearer), a released credit or pass session, and (a
//   cheaper move) the refund given as store credit, all in that one transaction. As today, no order for cash, gift card
//   or store credit (Wayne's Q36: keep today's way); the gift card's redemption row names the booking.
// - dearer on the card or reader (W19's flow pipeline): C1 claims the new place, holds the old seat, takes the store
//   credit and gift card, moves the booking and writes the flow record last; then the saved card is charged once under
//   `<pendingId>:charge` and W12's C2 finishes the move (the old place and a released pass session given back, a
//   released membership credit cleared from the booking (W37a: held until then, so it can't be spent meanwhile), the
//   card's order written), or the reader's intent is made under `<pendingId>:reader-intent` for the screen to collect.
//   A definite refusal undoes it in one transaction; no clear answer holds it (Q35) for reconcile.
// - cheaper to the card (W21's refund pipeline): R1 moves the booking and plans the refund (claim kind `move`), then
//   each card part once under `<claimId>:refund:<orderId>`, then R2. The first part refused undoes the move exactly; a
//   later one sends the rest to store credit; no clear answer holds it (the booking stays moved), and reconcile records
//   what went and leaves what never went owed (Refund the rest), never sending it again.
// A payment still being taken on the booking, or a refund still being checked, refuses the press (the quote shows the
// words instead). Issue refunds for a move that gives money back, checked before anything changes. W92lmn2 (the W92lmn
// review's O1, at the desk): so does an order of the customer's still being paid for that holds a membership or pass it is
// buying (pending-order.ts), in New Order's words: the prices and the current membership's credit read here would be its.
//
// W92k: the booking's own customer can move it too, on the website: the same C1, with a dearer move's card part paid in
// their browser (`method: 'website'`, website-flow.ts). Money back online is store credit only (the W92 plan's L-A5), so
// a cheaper move never reaches a card. What else differs is in customer-change.ts.
//
// W92lmn (the W92 plan's W92m; L-A3, L-A4, L-A19): and only when and where a customer may (`customerMayMove`): until 24
// hours before the session it is on now, a public booking to a public session the website is selling, everyone on it. What
// becomes of the credit their place was booked with is part of what they are shown (`quoteMoveForCustomer`), and the press
// is refused if it would now become anything else. Their move owes them and their guests an email
// (email/change-emails.ts), written where the move is made: here when nothing is left for a card, else in C2.
import 'server-only'
import type { ApiErrorCode, BookingMoveCredit, MoveBookingInput, MoveBookingOutput, MovePriceImpact, MoveQuote } from '@/contracts'
import { audit } from '@/server/audit'
import { postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'
import { queueMovedEmails } from '@/server/rules/email/change-emails'
import { amountChangedRefusal, cashDifferenceRefusal, exceedsAmount, differsByMoreThanHalfAPenny as differs } from '@/server/rules/orders/amounts'
import { COLLECT_DEADLINE_MS } from '@/server/rules/orders/collect-saved-card'
import { FAILURE_MESSAGES as ORDER_WORDS, NO_SAVED_CARD_MESSAGE, ORDER_STILL_PROCESSING_MESSAGE } from '@/server/rules/orders/failure-messages'
import { buyingUnpaid } from '@/server/rules/orders/pending-order'
import { FLOW_INTENT_UNCONFIRMED_MESSAGE, readFlow, undoFlowInTransaction } from '@/server/rules/orders/reader-flow'
import { findDuplicateDayBooking } from '@/server/rules/pricing/band-pricing'
import { staffIdOf, type ClaimActor } from '@/server/rules/refunds/pipeline'
import { onlineBookingRefusal, onlineSessionStateSql, SPOTS_LEFT_SQL, type OnlineSessionState } from '@/server/rules/sessions/online-booking'
import { creditUsableAgain } from './credit-usable'
import { changeChannel, checkCustomersPress, customerMayChange, isCustomer, theirBooking, websiteFlowMarks, type CustomerPressOptions } from './customer-change'
import {
  AMOUNT_CHANGED_MESSAGE,
  amountChangedToMessage,
  CUSTOMER_REFUND_METHOD_WORDS,
  MOVE_NOT_SAVED_MESSAGE,
  MOVE_NOT_UNDONE_MESSAGE,
  MOVE_PAYMENT_AND_REFUND_MESSAGE,
  MOVE_PAYMENT_NEEDED_MESSAGE,
  MOVE_WORDS,
  moveReaderNotStartedNotUndoneMessage,
  moveReaderSetupFailedMessage,
  moveRefundFailedMessage,
  REFUND_METHOD_WORDS,
  REFUND_OPEN_MESSAGE,
  REFUND_WORDS,
  staffSees,
} from './failure-messages'
import { createFlowReaderIntent, recordFlowIntent, settleCardFlow, writeFlowRecord, type NewFlowRecord } from './flow'
import { loadBooking, lockAndLoadBooking, paymentOpen, type LoadedBooking } from './load-booking'
import { claimGiftCard, claimStoreCredit, inC1, membershipAtThePress, partAmount, paymentOpenRefusal } from './money-in'
import {
  BOOKING_MOVED,
  finishClaimInTransaction,
  moveRowDetails,
  planRefund,
  refundClaimOpen,
  sendAndFinish,
  writeClaim,
  type Claim,
  type ClaimDetails,
  type MoveClaim,
  type RefundOptions,
} from './refunds'
import { startOnTheWebsite, type WebsiteAnswer } from './website-flow'

export interface MoveOptions extends Omit<RefundOptions, 'actor'>, CustomerPressOptions {
  /** Staff at the desk, or (W92k) the booking's own customer, from their sign-in's token. */
  actor: ClaimActor
  /**
   * The signed-in staff member's Issue refunds switch: a move that gives money back needs it (as before). W92k: not
   * asked of a customer, whose money back is always store credit.
   */
  canIssueRefunds: boolean
  /**
   * W92lmn (Q18): what the website told the customer would become of the credit their place was booked with
   * (`quoteMoveForCustomer`), null for a place booked with none. The route's own option, as `payWith` is; left out, it
   * isn't asked.
   */
  creditShown?: BookingMoveCredit | null | undefined
}

type MoveExtras = { priceImpact?: MovePriceImpact; pendingId?: string; field?: string; logDetail?: string }

/**
 * A refusal: the old reason and the words staff see (the old function's, else the Move dialog's for the reason), as
 * details, with the figures when the old function sent them, so the dialog moves to them.
 */
export function moveRefusal(code: ApiErrorCode, reason: string, message: string | undefined, extras: MoveExtras = {}): ApiError {
  const words = staffSees('move', reason, message)
  return new ApiError(code, words, {
    ...(extras.field ? { field: extras.field } : {}),
    ...(extras.logDetail ? { logDetail: extras.logDetail } : {}),
    details: {
      reason,
      message: words,
      action: 'move',
      ...(extras.priceImpact ? { priceImpact: extras.priceImpact } : {}),
      ...(extras.pendingId !== undefined ? { pendingId: extras.pendingId } : {}),
      ...(message ? {} : { screenWords: true }),
    },
  })
}

/** The old function's description of the change: the flow's, the card order's and the reader intent's. */
export const moveDescription = (bookingId: string): string => `Booking moved to a differently priced session (${bookingId})`
/** The old function's note on the store credit a dearer move took. */
export const MOVE_STORE_CREDIT_NOTE = 'Store credit redeemed towards a booking move price difference.'

const round2 = (n: number): number => Math.round(n * 100) / 100
const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
/** Pennies are the smallest amount: anything above a tenth of a penny moves (the old function's 0.001). */
const MOVES = 0.001
/** Half a penny either way (Q18). */

/** The session the booking would move to, as the old function read it. */
interface NewSession {
  id: string
  capacity: number
  total_booked: number
  status: string
  service_type_id: string
  /** The service type's: 'public' or 'private'. */
  booking_type: string
  /** The session row's own type (quote_booking reads it). */
  type: string
  band_id: string | null
  /** Started (or in the past), on the London wall clock the times are stored in. */
  started: boolean
  /** The London date it falls on, as the one-booking-a-day rule reads it. */
  day: string
  start_time: string
}

const NEW_SESSION_SQL = `
SELECT s.id, s.capacity, s.total_booked, s.status, s.service_type_id, st.booking_type, s.type, s.band_id,
       (s.start_time AT TIME ZONE 'UTC') <= (now() AT TIME ZONE 'Europe/London') AS started,
       (s.start_time AT TIME ZONE 'UTC')::date::text AS day, s.start_time::text AS start_time
FROM sessions s JOIN service_types st ON st.id = s.service_type_id
WHERE s.id = $1::uuid`

interface SeatQuote {
  seat_no: number
  seat_kind: 'account_holder' | 'guest'
  band_id: string | null
  unit_price: string | null
  credit_eligible: boolean
}

/** What the move costs and changes, worked out from the booking (locked in C1, or as the quote reads it). */
interface Priced {
  booking: LoadedBooking
  newSession: NewSession
  partySize: number
  priceImpact: MovePriceImpact
  /** The booking's new price paid; null for a legacy booking, which keeps its price. */
  newPricePaid: number | null
  /** The band the booking takes: the new seats' band (public), else the session's. */
  newBandId: string | null
  /** Each seat's new price and cover (public, priced seats only). */
  seatChanges: Array<{ id: string; unitPrice: string; payBy: string }>
  /** Any seat's membership or pass credit released: the booking's credit fields are cleared. */
  creditReleased: boolean
  /** The pass a released pass seat gives its session back to (the old function's sessionPassToRelease). */
  passToRelease: string | null
  /** W58 (Q54): the current membership's credit the credit seat moves to, when its own membership has ended. */
  creditSwitch: CreditSwitch | null
}

/** W58 (Q54): a credit from the customer's current membership, as a new booking would take it. */
interface CreditSwitch {
  membershipId: string
  creditPeriodId: string
  planName: string
}

/**
 * W58 (Wayne's Q54, 21 Nov): the credit a moved credit seat can take when its own membership has ended (a member who
 * left and rejoined). The customer's current membership, as quote_booking picks it (the newest active one not past its
 * last day today, with a level), when it covers the new date (no last day, or one on or after it) and its period
 * covering today has a credit left (unlimited, or fewer used than allocated): a new booking's rules (write-booking.ts).
 * Only while the booking's own membership has ended (not active, or past its last day today): nobody can spend an
 * ended membership's credit, so an undo that puts the booking back on its old period never finds that credit gone
 * (W37a's reason for holding a released credit). Null when there is none. In C1 the period is locked before this reads
 * it (moveC1), so the count is current until commit.
 */
const CURRENT_MEMBERSHIP_CREDIT_SQL = `
WITH london AS (SELECT (now() AT TIME ZONE 'Europe/London')::date AS today)
SELECT cm.id AS membership_id, p.id AS period_id, mp.name AS plan_name,
       (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= $1::date) AS covers,
       (p.is_unlimited OR (
         SELECT count(*) FROM bookings b
         WHERE b.credit_period_id = p.id AND b.redemption_source = 'membership_credit' AND b.status <> 'cancelled'
       ) < p.credits_allocated) AS has_credit,
       NOT EXISTS (
         SELECT 1 FROM customer_memberships own
         WHERE own.id = $2::uuid AND own.subscription_status = 'active'
           AND (own.cancel_effective_date IS NULL OR own.cancel_effective_date >= (SELECT today FROM london))
       ) AS own_ended
FROM customer_memberships cm
JOIN membership_plans mp ON mp.id = cm.plan_id
LEFT JOIN membership_credit_periods p ON p.membership_id = cm.id AND (SELECT today FROM london) BETWEEN p.period_start AND p.period_end
WHERE cm.customer_id = $3::uuid AND cm.subscription_status = 'active'
  AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))
  AND mp.level IS NOT NULL
ORDER BY cm.created_at DESC
LIMIT 1`

interface CurrentMembershipCreditRow {
  membership_id: string
  period_id: string | null
  plan_name: string | null
  covers: boolean
  has_credit: boolean | null
  own_ended: boolean
}

/**
 * W136 (WQ509): the membership a credit seat's credit came from: the one the booking names, or, when it names none, the
 * one its credit period belongs to. Only the bookings members made on Wix name a period and no membership
 * (scripts/wix-membership-bookings), so that nothing which follows a membership's end (Payment needed, the lapse) reaches
 * a booking paid for on Wix. Moved, they are asked what any other membership booking is (Q34, Q54).
 */
async function membershipOfCredit(db: Queryable, booking: Pick<LoadedBooking, 'redeemedMembershipId' | 'creditPeriodId'>): Promise<string | null> {
  if (booking.redeemedMembershipId !== null || booking.creditPeriodId === null) return booking.redeemedMembershipId
  const [period] = await db.query<{ membership_id: string }>('SELECT membership_id FROM membership_credit_periods WHERE id = $1::uuid', [booking.creditPeriodId])
  return period?.membership_id ?? null
}

/** The current membership's credit period (Q54), or null; `ownMembershipId` is the booking's own membership. */
async function currentMembershipCredit(db: Queryable, customerId: string, newDay: string, ownMembershipId: string): Promise<CreditSwitch | null> {
  const row = (await db.query<CurrentMembershipCreditRow>(CURRENT_MEMBERSHIP_CREDIT_SQL, [newDay, ownMembershipId, customerId]))[0]
  if (!row || !row.own_ended || !row.covers || row.has_credit !== true || !row.period_id || row.membership_id === ownMembershipId) return null
  return { membershipId: row.membership_id, creditPeriodId: row.period_id, planName: row.plan_name ?? 'their current membership' }
}

/** The credit period C1 locks for Q54 before it prices the move, read before the lock (as the pass is). */
async function currentMembershipPeriod(db: Queryable, bookingId: string): Promise<string | null> {
  const own = (
    await db.query<{ customer_id: string; redeemed_membership_id: string | null; credit_period_id: string | null; redemption_source: string | null }>(
      'SELECT customer_id, redeemed_membership_id, credit_period_id, redemption_source FROM bookings WHERE id = $1::uuid',
      [bookingId]
    )
  )[0]
  if (!own || own.redemption_source !== 'membership_credit') return null
  const ownMembershipId = await membershipOfCredit(db, { redeemedMembershipId: own.redeemed_membership_id, creditPeriodId: own.credit_period_id })
  if (!ownMembershipId) return null
  // Any date covers here: the lock is only a place to wait. The read under the lock decides.
  const row = (await db.query<CurrentMembershipCreditRow>(CURRENT_MEMBERSHIP_CREDIT_SQL, ['1900-01-01', ownMembershipId, own.customer_id]))[0]
  return row?.own_ended && row.period_id && row.membership_id !== ownMembershipId ? row.period_id : null
}

const refusalOf = (code: ApiErrorCode, reason: string, message?: string): ApiError => moveRefusal(code, reason, message)

/**
 * W86c2 (the W86a plan 5.2 item 5): a line of the booking (`$1`) that a promo code discounted: its own share of a code
 * (`discount_amount`, what the order wrote for each line since the Worker placed orders), not a code anywhere on its
 * order. With several lines in one order, a code that took money off a T-shirt or another booking no longer stops this
 * booking moving; one that took money off its seats does, as before. An order from the old code has a code and no
 * share on any of its lines (the old code wrote none): which line the code paid for can't be told, so its booking is
 * refused as before. Fixed text.
 */
const PROMO_ON_BOOKING_SQL = `SELECT oli.id FROM order_line_items oli JOIN orders o ON o.id = oli.order_id
WHERE oli.booking_id = $1::uuid
  AND (oli.discount_amount > 0
       OR (o.promo_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM order_line_items x WHERE x.order_id = o.id AND x.discount_amount > 0)))
LIMIT 1`

/**
 * Whether a promo code took money off this booking, which then never moves. W92lmn: the customer's own page asks it too
 * (customer/account-bookings.ts), so it never offers them a move that is always refused.
 */
export const promoOnBooking = async (db: Queryable, bookingId: string): Promise<boolean> => (await db.query(PROMO_ON_BOOKING_SQL, [bookingId])).length > 0

/**
 * The checks and the price, in the old function's order: the booking (found, movable: confirmed or pending, never one
 * awaiting payment (W24a), not the same session, not paid with a promo code), the new session (found, the same type, open, not started), N1 (the one-booking-a-day rule, new
 * here, before anything costs money), the seat quote and the overlap check, then the price. Reads only; every refusal
 * throws. In C1 the booking is already locked.
 */
async function priceTheMove(db: Queryable, booking: LoadedBooking | null, newSessionId: string, lockedPeriods?: readonly string[]): Promise<Priced> {
  if (!booking) throw refusalOf('NOT_FOUND', 'booking_not_found')
  // W24a (W24 review S1): a booking awaiting payment is refused. Its lapsed credit doesn't cover the new date (Q34), so
  // Move would charge seat 1 and leave the booking awaiting payment, and Settle would then charge seat 1 again.
  if (booking.status === 'payment_needed') throw refusalOf('CONFLICT', 'booking_not_movable', MOVE_PAYMENT_NEEDED_MESSAGE)
  if (booking.status !== 'confirmed' && booking.status !== 'pending') throw refusalOf('CONFLICT', 'booking_not_movable')
  if (booking.sessionId === newSessionId) throw refusalOf('CONFLICT', 'same_session')
  // A promo-discounted booking can never be moved: repricing from the new band would raise what was paid above what the
  // customer paid with the code. W86c2: a code on its own line (PROMO_ON_BOOKING_SQL), not anywhere on its order.
  if (await promoOnBooking(db, booking.id)) throw refusalOf('CONFLICT', 'promo_discounted_booking', MOVE_WORDS.promoDiscounted)
  const newSession = (await db.query<NewSession>(NEW_SESSION_SQL, [newSessionId]))[0]
  if (!newSession) throw refusalOf('NOT_FOUND', 'session_not_found')
  if (newSession.booking_type !== booking.session.bookingType) throw refusalOf('CONFLICT', 'booking_type_mismatch', MOVE_WORDS.typeMismatch)
  if (newSession.status !== 'open') throw refusalOf('CONFLICT', 'session_blocked')
  if (newSession.started) throw refusalOf('CONFLICT', 'session_already_started')
  // N1: the old function met the one-booking-a-day trigger only at its write, after taking the money.
  if (await findDuplicateDayBooking(db, booking.customerId, newSession.start_time, booking.id)) {
    throw refusalOf('CONFLICT', 'duplicate_day_booking', ORDER_WORDS['duplicate_day_booking'])
  }

  const seats = booking.seats
  const partySize = seats.length > 0 ? seats.length : booking.partySize
  const isPublic = newSession.booking_type === 'public'
  // quote_booking raises for a session that isn't a public one with a band: inside C1 that would end the transaction,
  // so it is asked only when it can answer (the old function's band_unpriced either way).
  let quotes: SeatQuote[] | null = null
  if (isPublic) {
    if (newSession.type !== 'public' || newSession.band_id === null) throw refusalOf('CONFLICT', 'band_unpriced')
    quotes = await db.query<SeatQuote>('SELECT seat_no, seat_kind, band_id, unit_price::text AS unit_price, credit_eligible FROM quote_booking($1::uuid, $2::uuid, $3::int)', [
      newSessionId,
      booking.customerId,
      partySize,
    ])
    if (quotes.some((quote) => quote.unit_price === null)) throw refusalOf('CONFLICT', 'band_unpriced')
  }
  // The overlap rule's pre-check (another service type's live booking at the same time), this booking left out.
  const conflict = await db.query(
    `SELECT s2.id FROM sessions s2
     JOIN bookings b2 ON b2.session_id = s2.id AND b2.status IN ('pending', 'confirmed', 'payment_needed') AND b2.id <> $1::uuid
     WHERE s2.service_type_id <> $2::uuid
       AND s2.start_time < (SELECT end_time FROM sessions WHERE id = $3::uuid)
       AND s2.end_time > (SELECT start_time FROM sessions WHERE id = $3::uuid)
     LIMIT 1`,
    [booking.id, newSession.service_type_id, newSessionId]
  )
  if (conflict.length > 0) throw refusalOf('CONFLICT', 'time_conflict')

  /** What was paid toward the booking: price_paid without the money owed. */
  const paidToward = round2(booking.pricePaid - booking.refundOwed)
  /** A refund can't give back more than is left on the booking. 0 less, so £0 left is never -0. */
  const settled = (difference: number): number => Math.max(round2(difference), 0 - paidToward)

  if (isPublic && quotes) {
    const legacyPricing = seats.some((seat) => seat.unitPrice === null)
    let passCovers = true
    if (booking.redeemedSessionPassId && seats.some((seat) => seat.payBy === 'session_pass_credit')) {
      // Q34: the pass covers the new session's band and hasn't expired on its date.
      const pass = (
        await db.query<{ covers: boolean }>(
          'SELECT pass_covers_session(pass_type_id, $1::uuid) AND expiry_date >= $2::date AS covers FROM customer_session_passes WHERE id = $3::uuid',
          [newSessionId, newSession.day, booking.redeemedSessionPassId]
        )
      )[0]
      passCovers = pass?.covers === true
    }
    // Q34: the membership that gave the credit covers the new date: active, and not past its last day. A credit seat
    // with no membership named, nor a period to find it by (W136), keeps today's rule (the band alone).
    let membershipCovers = true
    const ownMembershipId = seats.some((seat) => seat.payBy === 'membership_credit') ? await membershipOfCredit(db, booking) : null
    if (ownMembershipId) {
      const membership = (
        await db.query<{ covers: boolean }>(
          `SELECT subscription_status = 'active' AND (cancel_effective_date IS NULL OR cancel_effective_date >= $1::date) AS covers
           FROM customer_memberships WHERE id = $2::uuid`,
          [newSession.day, ownMembershipId]
        )
      )[0]
      membershipCovers = membership?.covers === true
    }
    // W58 (Wayne's Q54): the credit seat's own membership doesn't cover the new date: a credit from the customer's
    // current membership when it covers it (the band still credit-eligible for its level: quote_booking reads that
    // membership). Only then is the seat charged. The old membership's credit goes back as today.
    let creditSwitch: CreditSwitch | null = null
    if (!membershipCovers && ownMembershipId && seats[0]?.payBy === 'membership_credit' && quotes[0]?.credit_eligible === true) {
      creditSwitch = await currentMembershipCredit(db, booking.customerId, newSession.day, ownMembershipId)
      if (creditSwitch && lockedPeriods && !lockedPeriods.includes(creditSwitch.creditPeriodId)) {
        throw new Error(`Booking ${booking.id}'s current membership credit period changed while it was being locked.`)
      }
    }
    const seatDeltas: MovePriceImpact['seatDeltas'] = []
    let rawAmountDue = 0
    for (let i = 0; i < partySize; i += 1) {
      const oldSeat = seats[i]
      const quote = quotes[i]
      if (!oldSeat || !quote) break
      let payBy: 'paid' | 'membership_credit' | 'session_pass_credit' =
        oldSeat.payBy === 'membership_credit' || oldSeat.payBy === 'session_pass_credit' ? oldSeat.payBy : 'paid'
      let creditReleased = false
      const switched = i === 0 && creditSwitch !== null
      if (payBy === 'membership_credit' && (!quote.credit_eligible || (!membershipCovers && !switched))) {
        payBy = 'paid'
        creditReleased = true
      }
      if (payBy === 'session_pass_credit' && !passCovers) {
        payBy = 'paid'
        creditReleased = true
      }
      const newUnitPrice = Number.parseFloat(quote.unit_price as string)
      const oldUnitPrice = oldSeat.unitPrice
      // A released credit seat was never paid with money (its stored price is only the quote), so it is charged its
      // full new price; a seat already paid settles only the difference.
      const delta = payBy !== 'paid' || oldUnitPrice === null ? 0 : creditReleased ? newUnitPrice : newUnitPrice - oldUnitPrice
      if (payBy === 'paid') rawAmountDue += delta
      seatDeltas.push({
        seatNo: quote.seat_no,
        seatKind: quote.seat_kind,
        payBy,
        oldUnitPrice,
        newUnitPrice,
        delta,
        creditReleased,
        ...(switched && payBy === 'membership_credit' && creditSwitch ? { creditFrom: creditSwitch.planName } : {}),
      })
    }
    // Q28: what is due is never more than the new seats less what was paid toward them and the part refunds.
    if (rawAmountDue > 0) {
      const newPaidSeats = seatDeltas.reduce((total, seat) => (seat.payBy === 'paid' ? total + seat.newUnitPrice : total), 0)
      rawAmountDue = Math.max(Math.min(rawAmountDue, newPaidSeats - paidToward - booking.partRefunded), 0)
    }
    const amountDue = legacyPricing ? 0 : settled(rawAmountDue)
    const priceImpact: MovePriceImpact = { amountDue, refundDue: amountDue < -MOVES, seatDeltas, legacyPricing, customerId: booking.customerId }
    const creditReleased = !legacyPricing && seatDeltas.some((seat) => seat.creditReleased)
    const switchUsed = !legacyPricing && seatDeltas[0]?.creditFrom !== undefined ? creditSwitch : null
    const seatChanges: Priced['seatChanges'] = []
    if (!legacyPricing) {
      for (let i = 0; i < seats.length; i += 1) {
        const seat = seats[i]
        const delta = seatDeltas[i]
        const quote = quotes[i]
        if (!seat || !delta || !quote) continue
        seatChanges.push({ id: seat.id, unitPrice: quote.unit_price as string, payBy: delta.payBy })
      }
    }
    return {
      booking,
      newSession,
      partySize,
      priceImpact,
      newPricePaid: legacyPricing ? null : round2(booking.pricePaid + amountDue),
      newBandId: quotes[0]?.band_id ?? newSession.band_id,
      seatChanges,
      creditReleased,
      passToRelease: creditReleased && !passCovers ? booking.redeemedSessionPassId : null,
      creditSwitch: switchUsed,
    }
  }

  // Private: the new band's tier for the party size, less what was paid toward the booking and the part refunds.
  const tier = (
    await db.query<{ price: string | null }>(
      'SELECT price::text AS price FROM service_type_price_tiers WHERE service_type_id = $1::uuid AND band_id = $2::uuid AND min_people <= $3::int AND max_people >= $3::int LIMIT 1',
      [newSession.service_type_id, newSession.band_id, partySize]
    )
  )[0]
  if (!tier || tier.price === null) throw refusalOf('CONFLICT', 'private_price_not_set', MOVE_WORDS.privatePriceNotSet)
  const amountDue = settled(Number.parseFloat(tier.price) - paidToward - booking.partRefunded)
  return {
    booking,
    newSession,
    partySize,
    priceImpact: { amountDue, refundDue: amountDue < -MOVES, seatDeltas: [], legacyPricing: false, customerId: booking.customerId },
    newPricePaid: round2(booking.pricePaid + amountDue),
    newBandId: newSession.band_id,
    seatChanges: [],
    creditReleased: false,
    passToRelease: null,
    creditSwitch: null,
  }
}

/** The session chosen, as the website's own rule has it, and its spaces. `$1`: the session. */
const ONLINE_SESSION_SQL = `SELECT st.booking_type, ${onlineSessionStateSql('s', 'st')} AS state, ${SPOTS_LEFT_SQL}::int AS spots_left
  FROM sessions s JOIN service_types st ON st.id = s.service_type_id WHERE s.id = $1::uuid`

/**
 * W92lmn (L-A3, L-A4, L-A19; the W92k review's item 7): when and where the booking's own customer may move it, beside the
 * checks every move has (`priceTheMove`, straight after): whether they may change it now (customer-change.ts, a payment
 * open on it said first), a public booking only, and a public session they could book online now with room for everyone on
 * it (sessions/online-booking.ts: on sale, not within 30 minutes, not full, its time not taken). The desk moves a booking
 * to any open session of its type up to its start. Asked by the quote, and again in C1 under both sessions' locks.
 */
async function customerMayMove(db: Queryable, booking: LoadedBooking, newSessionId: string): Promise<void> {
  await customerMayChange(db, booking, 'move', moveRefusal)
  if (booking.session.bookingType !== 'public') throw refusalOf('CONFLICT', 'private_booking')
  if (booking.sessionId === newSessionId) throw refusalOf('CONFLICT', 'same_session')
  const to = (await db.query<{ booking_type: string; state: OnlineSessionState; spots_left: number }>(ONLINE_SESSION_SQL, [newSessionId]))[0]
  if (!to) throw refusalOf('NOT_FOUND', 'session_not_found')
  if (to.booking_type !== 'public') throw refusalOf('CONFLICT', 'booking_type_mismatch', MOVE_WORDS.typeMismatch)
  const people = booking.seats.length > 0 ? booking.seats.length : booking.partySize
  const refused = onlineBookingRefusal({ type: 'public', state: to.state, spotsLeft: to.spots_left, prices: [] }, people)
  if (refused) throw refusalOf('CONFLICT', `online_${refused}`)
}

/**
 * W92lmn: a booking whose places have no price kept (made before each place's was) has nothing to work a difference from,
 * so the desk moves it for nothing, with someone looking. A customer would have a Peak session at a Core price: theirs is
 * refused, quoted or pressed.
 */
function refuseUnpriced({ priceImpact }: Priced): void {
  if (priceImpact.legacyPricing) throw refusalOf('CONFLICT', 'places_unpriced')
}

/**
 * W92lmn (Wayne's Q34, Q54): what this move does with the session credit a place on the booking was booked with, as the
 * website says it; null when none was. Worked out before anything is written.
 */
async function movedCreditOf(db: Queryable, { booking, priceImpact }: Priced): Promise<BookingMoveCredit | null> {
  const at = booking.seats.findIndex((seat) => seat.payBy === 'membership_credit' || seat.payBy === 'session_pass_credit')
  const seat = booking.seats[at]
  if (!seat) return null
  const kind = seat.payBy === 'session_pass_credit' ? 'pass' : 'session'
  const moved = priceImpact.seatDeltas[at]
  if (!moved?.creditReleased) return { kind, outcome: moved?.creditFrom === undefined ? 'kept' : 'current_membership' }
  const usable = await creditUsableAgain(db, kind === 'pass' ? { passId: booking.redeemedSessionPassId } : { periodId: booking.creditPeriodId })
  return { kind, outcome: usable ? 'given_back' : 'lost' }
}

const sameCredit = (a: BookingMoveCredit | null, b: BookingMoveCredit | null): boolean => a?.kind === b?.kind && a?.outcome === b?.outcome

/**
 * What a press would be refused with now, before any money: a payment still being taken, a refund still being checked, or
 * (W92lmn2) an order of theirs still being paid for that holds a membership or pass it is buying.
 */
async function blockedNow(db: Queryable, booking: LoadedBooking): Promise<ApiError | null> {
  if (paymentOpen(booking)) return paymentOpenRefusal(booking, moveRefusal)
  if (await refundClaimOpen(db, booking.id)) return moveRefusal('CONFLICT', 'refund_open', REFUND_OPEN_MESSAGE)
  if (await buyingUnpaid(db, booking.customerId)) return moveRefusal('CONFLICT', 'order_still_processing', ORDER_STILL_PROCESSING_MESSAGE)
  return null
}

/**
 * The quote (the dialog's first call): reads only, never refused for a payment still being taken or a refund still
 * being checked (`blocked` says so). For a cheaper move, where the refund can go (Q37): the card(s) that paid, as far
 * as their money is left, the rest to store credit. W92k: `actor`, when the booking's own customer asks: anyone else's
 * booking is refused as one that doesn't exist, and their money back is store credit, all of it (L-A5).
 */
export async function quoteMove(db: Queryable, bookingId: string, newSessionId: string, actor?: ClaimActor): Promise<MoveQuote> {
  const booking = await loadBooking(db, bookingId)
  const customers = actor !== undefined && isCustomer(actor)
  if (booking && actor && !theirBooking(actor, booking.customerId)) throw refusalOf('NOT_FOUND', 'booking_not_found')
  const priced = await priceTheMove(db, booking, newSessionId)
  const blocked = await blockedNow(db, priced.booking)
  const refund = priced.priceImpact.amountDue < -MOVES ? round2(-priced.priceImpact.amountDue) : 0
  let refundParts: MoveQuote['refundParts'] = null
  if (refund > 0) {
    const plan = await planRefund(db, bookingId, refund, customers ? 'credit' : 'card')
    const card = round2(plan.card.reduce((total, part) => total + part.amount, 0))
    refundParts = { card, storeCredit: round2(refund - card) }
  }
  const details = blocked?.details as { reason?: string; message?: string } | undefined
  return {
    priceImpact: priced.priceImpact,
    blocked: blocked ? { reason: details?.reason ?? 'refused', message: details?.message ?? blocked.message } : null,
    cardRefundAvailable: !customers && priced.booking.figures.parts.card > 0,
    refundParts,
  }
}

/** W92lmn: what a customer's own quote says: the difference (below zero: to their store credit), and what becomes of their credit. */
export interface CustomerMoveQuote {
  amountDue: number
  credit: BookingMoveCredit | null
}

/**
 * W92lmn: the move as the booking's own customer is shown it, on the website, or the refusal their press would get, thrown:
 * a booking that isn't theirs as one that doesn't exist, then when and where they may move it, then the checks and the
 * price every move has, then a refund still being checked. Reads only.
 */
export async function quoteMoveForCustomer(db: Queryable, bookingId: string, customerId: string, newSessionId: string): Promise<CustomerMoveQuote> {
  const booking = await loadBooking(db, bookingId, 'together')
  if (!booking || booking.customerId !== customerId) throw refusalOf('NOT_FOUND', 'booking_not_found')
  await customerMayMove(db, booking, newSessionId)
  const priced = await priceTheMove(db, booking, newSessionId)
  refuseUnpriced(priced)
  if (await refundClaimOpen(db, booking.id)) throw moveRefusal('CONFLICT', 'refund_open', REFUND_OPEN_MESSAGE)
  return { amountDue: priced.priceImpact.amountDue, credit: await movedCreditOf(db, priced) }
}

// --- C1 / R1

/** A flow C1 committed: its record, what the card or reader (W92k: or the browser) takes, and the booking's new price paid. */
interface FlowStarted {
  pendingId: string
  remainder: number
  pricePaid: number | null
}

type Started =
  | { kind: 'done'; output: MoveBookingOutput & WebsiteAnswer }
  | ({ kind: 'card' | 'reader' | 'website' } & FlowStarted)
  | { kind: 'claim'; claim: Claim; pricePaid: number | null }

/** The new session's places: a private session takes its whole capacity (only when empty), a public one the party. */
async function claimNewPlaces(tx: Tx, newSession: NewSession, partySize: number): Promise<number> {
  const claimed = await tx.query<{ before: number; after: number }>(
    newSession.booking_type === 'private'
      ? `UPDATE sessions s SET total_booked = s.capacity, updated_at = now()
         FROM (SELECT id, total_booked FROM sessions WHERE id = $1::uuid) old
         WHERE s.id = old.id AND s.status = 'open' AND s.total_booked = 0
         RETURNING old.total_booked AS before, s.total_booked AS after`
      : `UPDATE sessions s SET total_booked = s.total_booked + $2::int, updated_at = now()
         FROM (SELECT id, total_booked FROM sessions WHERE id = $1::uuid) old
         WHERE s.id = old.id AND s.status = 'open' AND (s.capacity - s.total_booked) >= $2::int
         RETURNING old.total_booked AS before, s.total_booked AS after`,
    newSession.booking_type === 'private' ? [newSession.id] : [newSession.id, partySize]
  )
  const row = claimed[0]
  if (!row) throw moveRefusal('CONFLICT', 'insufficient_capacity', undefined)
  return Number(row.after) - Number(row.before)
}

/** The old session's places given back, as releaseSessionCapacity did (its own type: a private session back to empty). */
async function releaseOldPlaces(tx: Tx, sessionId: string, partySize: number): Promise<number> {
  const released = await tx.query<{ before: number; after: number }>(
    `UPDATE sessions s
     SET total_booked = CASE WHEN st.booking_type = 'private' THEN 0 ELSE s.total_booked - $2::int END, updated_at = now()
     FROM service_types st, (SELECT id, total_booked FROM sessions WHERE id = $1::uuid) old
     WHERE s.id = old.id AND st.id = s.service_type_id
     RETURNING old.total_booked AS before, s.total_booked AS after`,
    [sessionId, partySize]
  )
  const row = released[0]
  return row ? Number(row.before) - Number(row.after) : 0
}

/** The booking as C1 found it, as the database has it (times as text), for the flow's and the claim's undo. */
interface BookingBefore {
  price_paid: string | null
  start_time: string
  end_time: string
}

interface C1Input {
  bookingId: string
  newSessionId: string
  figures: MoveBookingInput['figures']
  payment: MoveBookingInput['payment']
  refundMethod: string | undefined
}

/**
 * C1 (R1 for a cheaper move), inside its transaction. Every refusal throws, so nothing it did is kept. See the file's
 * header for what each kind of move writes.
 */
async function moveC1(tx: Tx, input: C1Input, options: MoveOptions, keyLivemode: boolean | null): Promise<Started> {
  const { bookingId, newSessionId, payment } = input
  const giftCardId = payment?.giftCard?.giftCardId ?? null
  // The pass a released pass seat would go back to, read before the lock (a booking's pass changes only under it, and
  // a different one is read again below), so it is locked in LOCK_ORDER with the rest.
  const passId = (await tx.query<{ id: string | null }>('SELECT redeemed_session_pass_id AS id FROM bookings WHERE id = $1::uuid', [bookingId]))[0]?.id ?? null
  // W58 (Q54): the current membership's credit period a credit seat may move to, the same way, locked in LOCK_ORDER
  // (after the sessions) so its count is current until commit: a booking taking its last credit meanwhile waits.
  const switchPeriodId = await currentMembershipPeriod(tx, bookingId)
  const loaded = await lockAndLoadBooking(tx, {
    bookingId,
    ownSession: true,
    sessionIds: [newSessionId],
    creditPeriodIds: switchPeriodId ? [switchPeriodId] : [],
    sessionPassId: passId,
    giftCardId,
  })
  // W92k: a customer's press on someone else's booking hears exactly what one that doesn't exist says.
  if (loaded && !theirBooking(options.actor, loaded.booking.customerId)) throw refusalOf('NOT_FOUND', 'booking_not_found')
  const customers = isCustomer(options.actor)
  if (loaded) {
    // W92lmn (the W92k review's item 7): a payment still open on the booking is said before anything else. While the change
    // it pays for is held the booking reads as changed already, so a second Move used to hear "pick a different session".
    if (customers) await customerMayMove(tx, loaded.booking, newSessionId)
    else if (paymentOpen(loaded.booking)) throw paymentOpenRefusal(loaded.booking, moveRefusal)
  }
  const priced = await priceTheMove(tx, loaded?.booking ?? null, newSessionId, loaded?.locks.creditPeriodIds ?? [])
  const { booking, newSession, partySize, priceImpact } = priced
  if (booking.redeemedSessionPassId !== passId) throw new Error(`Booking ${bookingId}'s pass changed while it was being locked.`)
  if (customers) refuseUnpriced(priced)
  const amountDue = priceImpact.amountDue
  const withFigures = { priceImpact }

  // The old function's checks before anything moved, in its order, with one new one first: a refund still being checked
  // (W21's words). A payment still being taken was asked above, before the price.
  if (await refundClaimOpen(tx, booking.id)) throw moveRefusal('CONFLICT', 'refund_open', REFUND_OPEN_MESSAGE)
  // W92lmn2: at the desk, as `blockedNow` told the dialog. A customer's own press was refused above (`customerMayChange`).
  if (!customers && (await buyingUnpaid(tx, booking.customerId))) throw moveRefusal('CONFLICT', 'order_still_processing', ORDER_STILL_PROCESSING_MESSAGE)
  const dearer = amountDue > MOVES
  const refund = amountDue < -MOVES ? round2(-amountDue) : 0
  // Q18: the signed amount due as it was shown (a missing figure counts as £0).
  const sentAmountDue = typeof input.figures?.amountDue === 'number' && Number.isFinite(input.figures.amountDue) ? input.figures.amountDue : 0
  const refuseAChangedAmount = (): void => {
    if (!differs(sentAmountDue, amountDue)) return
    if (refund > 0) throw moveRefusal('CONFLICT', 'refund_changed', REFUND_WORDS.figuresChanged, withFigures)
    throw moveRefusal('CONFLICT', 'amount_changed', amountChangedToMessage(amountDue), withFigures)
  }
  // W92lmn: a customer hears that what they were shown has changed (what becomes of their credit, then the price) before
  // anything about how they pay for it: a move that cost nothing a minute ago had nothing to choose.
  // W92p (item 2): worked out at the desk too, for the move's email.
  const credit = await movedCreditOf(tx, priced)
  if (customers) {
    if (options.creditShown !== undefined && !sameCredit(options.creditShown, credit)) throw moveRefusal('CONFLICT', 'credit_changed', undefined)
    refuseAChangedAmount()
  }
  const giftCardAmount = dearer ? partAmount(payment?.giftCard?.amount, 'gift_card_amount_invalid', moveRefusal, withFigures) : 0
  const storeCreditAmount = dearer ? partAmount(payment?.storeCredit?.amount, 'store_credit_amount_invalid', moveRefusal, withFigures) : 0
  const method = payment?.method
  // W92k: in the customer's own browser. Staff never: for them it is refused below, as any method the desk doesn't have.
  const inTheBrowser = method === 'website' && customers
  // W25 (W24 review L7): a press is a payment or a refund, never both. The dialog sends a payment method only for a
  // dearer move and a refund method only for a cheaper one; the two together used to be read as a cash-in press.
  if (method && input.refundMethod) {
    throw moveRefusal('VALIDATION', 'payment_and_refund', MOVE_PAYMENT_AND_REFUND_MESSAGE, { ...withFigures, field: 'refundMethod' })
  }
  const remainder = dearer ? Math.max(0, round2(amountDue - giftCardAmount - storeCreditAmount)) : 0
  // Cash first, whatever the difference has become (the old function's order): staff are holding what they confirmed.
  const toCollect = input.figures?.toCollect ?? payment?.confirmedCashAmount
  const cash = cashDifferenceRefusal(method, remainder, toCollect)
  if (cash) throw moveRefusal('CONFLICT', cash.reason, cash.message, withFigures)
  if (dearer) {
    if (exceedsAmount(giftCardAmount, amountDue)) throw moveRefusal('CONFLICT', 'gift_card_amount_exceeds_total', undefined, withFigures)
    if (exceedsAmount(giftCardAmount + storeCreditAmount, amountDue)) throw moveRefusal('CONFLICT', 'store_credit_amount_exceeds_total', undefined, withFigures)
    if (remainder > 0 && !method) throw moveRefusal('CONFLICT', 'payment_method_required', undefined, withFigures)
    // The screen sends the reader only with something left to take, so the amount has changed.
    if (method === 'reader' && remainder <= 0.005) throw moveRefusal('CONFLICT', 'payment_method_required', AMOUNT_CHANGED_MESSAGE, withFigures)
  }
  let refundMethod: 'card' | 'credit' | null = null
  if (refund > 0) {
    if (method === 'reader') throw moveRefusal('CONFLICT', 'payment_method_required', MOVE_WORDS.readerCannotRefund, withFigures)
    // W92k (L-A5): a customer's money back is store credit, so there is nothing for them to choose and no permission to
    // ask. A card they sent was refused before C1 (moveBooking).
    const refundTo = customers ? 'credit' : input.refundMethod
    if (!refundTo) throw moveRefusal('CONFLICT', 'refund_method_required', undefined, withFigures)
    if (refundTo !== 'card' && refundTo !== 'credit') {
      throw moveRefusal('VALIDATION', 'refund_method_invalid', REFUND_METHOD_WORDS, { ...withFigures, field: 'refundMethod' })
    }
    // A move that refunds the difference is a refund like any other: Issue refunds, before anything changes.
    if (!customers && !options.canIssueRefunds) throw moveRefusal('FORBIDDEN', 'no_refund_permission', undefined)
    refundMethod = refundTo
  }
  // The difference has gone to nothing: the reader would start a £0 payment.
  if (method === 'reader' && !dearer && refund === 0) throw moveRefusal('CONFLICT', 'payment_method_required', AMOUNT_CHANGED_MESSAGE, withFigures)
  // The old function took any other method as cash with nothing recorded; New Order's words instead.
  if (remainder > 0 && method !== 'card' && method !== 'reader' && method !== 'cash' && !inTheBrowser) {
    throw moveRefusal('VALIDATION', 'invalid_payment_method', ORDER_WORDS['invalid_payment_method'], { ...withFigures, field: 'payment.method' })
  }
  // Q18: the figures staff saw. The card's or reader's remainder first (Q11's words), then the signed amount due: money in
  // gets Q11's words, money back the refunds' (D-plan 4.7).
  if (dearer && remainder > 0 && (method === 'card' || method === 'reader' || inTheBrowser)) {
    const changed = amountChangedRefusal(method, { toCollect: input.figures?.toCollect }, { amountDue, toCollect: remainder })
    if (changed) throw moveRefusal('CONFLICT', changed.reason, changed.message, withFigures)
  }
  refuseAChangedAmount()

  const cardMoney = remainder > 0 && (method === 'card' || method === 'reader' || inTheBrowser) ? method : null
  // W92k (L-A7): their saved card, offered on-session: named on the payment they confirm, never charged from here.
  const offersSavedCard = cardMoney === 'website' && options.payWith === 'saved_card'
  let savedCard: { stripe_customer_id: string | null; saved_payment_method_id: string | null } | undefined
  if (cardMoney) {
    savedCard = (
      await tx.query<{ stripe_customer_id: string | null; saved_payment_method_id: string | null }>(
        'SELECT stripe_customer_id, saved_payment_method_id FROM customers WHERE id = $1::uuid',
        [booking.customerId]
      )
    )[0]
    // The legacy charge route's words for a card with nothing saved: nothing is claimed or charged.
    if ((cardMoney === 'card' || offersSavedCard) && (!savedCard?.stripe_customer_id || !savedCard.saved_payment_method_id)) {
      throw moveRefusal('CONFLICT', 'no_saved_card', NO_SAVED_CARD_MESSAGE)
    }
  }

  const before = (
    await tx.query<BookingBefore>('SELECT price_paid::text AS price_paid, start_time::text AS start_time, end_time::text AS end_time FROM bookings WHERE id = $1::uuid', [
      bookingId,
    ])
  )[0]
  if (!before) throw new Error(`Booking ${bookingId} is gone under its lock.`)

  // The places: the new session's claimed; the old session's given back now, unless card money is still to come, when
  // the old seat is held until C2 (so an undo never has to take a place back).
  const placesClaimed = await claimNewPlaces(tx, newSession, partySize)
  const placesReleased = cardMoney ? 0 : await releaseOldPlaces(tx, booking.sessionId, partySize)

  // The money parts of a dearer move, in the payment order: store credit, then the gift card.
  if (storeCreditAmount > 0) {
    await claimStoreCredit(tx, { customerId: booking.customerId, amount: storeCreditAmount, bookingId, staffId: staffIdOf(options.actor), note: MOVE_STORE_CREDIT_NOTE }, moveRefusal, withFigures)
  }
  const stampedRedeemedAt = giftCardAmount > 0 && giftCardId ? await claimGiftCard(tx, giftCardId, giftCardAmount, moveRefusal, withFigures) : false

  // The booking and its seats: the new session, times and band; price_paid moves by exactly what the move settles (a
  // legacy booking keeps it); a released credit clears the booking's credit (its period counts it unused again).
  // W37a (W37 review S1): with card money still to come a released membership credit isn't cleared here. Its period
  // and `membership_credit` stay on the booking, so the period still counts it used, and the flow's C2 clears them
  // (`release_credit_on_finalise`), as the pass session below is given back at C2: an undo never takes it back.
  const holdCredit = cardMoney !== null && priced.creditReleased && booking.creditPeriodId !== null && booking.redemptionSource === 'membership_credit'
  // W58 (Q54): a credit seat moved to the current membership's credit: the booking draws on that period now, so the
  // old period counts its credit unused again (given back as today). The flow's undo and the claim's put the old
  // period and membership back from what C1 recorded (`old_credit_period_id`, `oldCreditPeriodId`).
  const creditSwitch = priced.creditSwitch
  await tx.query(
    `UPDATE bookings b
     SET session_id = s.id, start_time = s.start_time, end_time = s.end_time,
         price_paid = COALESCE($2::numeric, b.price_paid),
         band_id = $3::uuid,
         credit_period_id = CASE WHEN $7::uuid IS NOT NULL THEN $7::uuid WHEN $4::boolean AND NOT $6::boolean THEN NULL ELSE b.credit_period_id END,
         redemption_source = CASE WHEN $7::uuid IS NOT NULL THEN b.redemption_source WHEN $4::boolean AND NOT $6::boolean THEN 'paid' ELSE b.redemption_source END,
         redeemed_membership_id = CASE WHEN $8::uuid IS NOT NULL THEN $8::uuid WHEN $4::boolean THEN NULL ELSE b.redeemed_membership_id END,
         redeemed_session_pass_id = CASE WHEN $4::boolean THEN NULL ELSE b.redeemed_session_pass_id END,
         updated_at = now()
     FROM sessions s
     WHERE b.id = $1::uuid AND s.id = $5::uuid`,
    [bookingId, priced.newPricePaid, priced.newBandId, priced.creditReleased, newSessionId, holdCredit, creditSwitch?.creditPeriodId ?? null, creditSwitch?.membershipId ?? null]
  )
  const creditMovedTo = creditSwitch ? { creditMovedTo: { membershipId: creditSwitch.membershipId, creditPeriodId: creditSwitch.creditPeriodId } } : {}
  if (priced.seatChanges.length > 0) {
    await tx.query(
      `UPDATE booking_guests g SET unit_price = x.unit_price, pay_by = x.pay_by
       FROM unnest($1::uuid[], $2::numeric[], $3::text[]) AS x(id, unit_price, pay_by)
       WHERE g.id = x.id`,
      [priced.seatChanges.map((seat) => seat.id), priced.seatChanges.map((seat) => seat.unitPrice), priced.seatChanges.map((seat) => seat.payBy)]
    )
  }
  // A released pass seat's session goes back to the pass while it is unexpired (releaseSessionPassCredit); with card
  // money still to come, at C2 instead (as the reader always did), so an undo never takes it back.
  let passReturned: string | null = null
  if (priced.passToRelease && !cardMoney) {
    const returned = await tx.query(
      `UPDATE customer_session_passes SET sessions_remaining = sessions_remaining + 1, updated_at = now()
       WHERE id = $1::uuid AND expiry_date >= (now() AT TIME ZONE 'Europe/London')::date
       RETURNING id`,
      [priced.passToRelease]
    )
    passReturned = returned.length > 0 ? priced.passToRelease : null
  }

  const description = moveDescription(bookingId)
  const pricePaidChange = priced.newPricePaid === null ? 0 : round2(priced.newPricePaid - booking.pricePaid)
  let pendingId: string | null = null
  if (cardMoney) {
    // What the flow's C2 and undo read (W12's finaliseFlowInTransaction / undoFlowInTransaction, 'move'), as the old
    // reader snapshot held it.
    const old = {
      customer_id: booking.customerId,
      description,
      booking_id: bookingId,
      old_session_id: booking.sessionId,
      old_start_time: before.start_time,
      old_end_time: before.end_time,
      old_price_paid: before.price_paid,
      price_paid_change: pricePaidChange,
      old_band_id: booking.bandId,
      old_credit_period_id: booking.creditPeriodId,
      old_redemption_source: booking.redemptionSource ?? 'paid',
      old_redeemed_membership_id: booking.redeemedMembershipId,
      ...(await membershipAtThePress(tx, booking)),
      old_redeemed_session_pass_id: booking.redeemedSessionPassId,
      ...(priced.passToRelease ? { release_session_pass_on_finalise: true } : {}),
      ...(holdCredit ? { release_credit_on_finalise: true } : {}),
      seats: booking.seats.map((seat) => ({ id: seat.id, unit_price: seat.unitPrice === null ? '' : seat.unitPrice.toFixed(2), pay_by: seat.payBy })),
      new_session_id: newSessionId,
      new_session_booking_type: (newSession.booking_type === 'private' ? 'private' : 'public') as 'public' | 'private',
      party_size: partySize,
      ...(storeCreditAmount > 0 ? { store_credit_amount: storeCreditAmount } : {}),
      ...(giftCardAmount > 0 && giftCardId ? { gift_card: { gift_card_id: giftCardId, amount: giftCardAmount, stamped_redeemed_at: stampedRedeemedAt } } : {}),
    }
    const marks = { channel: 'staff' as const, request_id: options.requestId, livemode: keyLivemode === true }
    const stripeCustomerId = savedCard?.stripe_customer_id ?? null
    const snapshot: NewFlowRecord['snapshot'] =
      cardMoney === 'card'
        ? { ...old, ...marks, method: 'card', stripe_customer_id: savedCard?.stripe_customer_id as string, payment_method_id: savedCard?.saved_payment_method_id as string }
        : cardMoney === 'website'
          ? { ...old, ...websiteFlowMarks(options.requestId, keyLivemode === true, { stripeCustomerId, savedCard: offersSavedCard ? (savedCard?.saved_payment_method_id ?? null) : null }) }
          : { ...old, ...marks, method: 'reader', stripe_customer_id: stripeCustomerId }
    // The record last, before anything is asked of Stripe (bug 14's rule): its id is every key of the flow.
    pendingId = await writeFlowRecord(tx, { flow: 'move', recordId: bookingId, expectedAmount: remainder, snapshot })
  } else if (giftCardAmount > 0 && giftCardId) {
    // The gift card part in the card's history, as today: this booking, no order (Q36). On a flow, C2 writes it.
    await tx.query(
      'INSERT INTO gift_card_redemptions (gift_card_id, order_id, booking_id, amount_used, redeemed_at) VALUES ($1::uuid, NULL, $2::uuid, $3::numeric, now())',
      [giftCardId, bookingId, giftCardAmount]
    )
  }

  const answer = (pricePaid: number | null): MoveBookingOutput => ({ moved: true, booking: { id: bookingId, price_paid: pricePaid } })
  /**
   * W92lmn: a customer's own move, made here and now, owes its emails here (one a card pays for, in C2 once it has). The
   * credit is named only when it is theirs to use again. W92p (item 2): a move made at the desk owes them too; its
   * answer carries no keys (the staff routes send nothing now: the 5-minute schedule does). W92z2 (N-emails 1): and its
   * rows say the desk made it, so a guest isn't told the booker did.
   */
  const owes = async (moveId: string, paid: number, storeCredit: number): Promise<Pick<WebsiteAnswer, 'emails'>> => {
    const usable = credit?.outcome === 'given_back' ? (credit.kind === 'pass' ? 'session_pass_credit' : 'membership_credit') : null
    const emails = await queueMovedEmails(tx, { bookingId, moveId, orderId: null, fromSessionId: booking.sessionId, paid, storeCredit, credit: usable, ...(customers ? {} : { by: 'desk' as const }) })
    return customers ? { emails } : {}
  }
  if (refund > 0 && refundMethod) {
    // A cheaper move: the refund planned (card parts against the booking's orders newest first, the rest to store
    // credit) and claimed, with what R1 changed so the undo after a refused first part puts it all back. Its own row
    // (`booking.move`) is R2's, once the money's fate is known.
    const plan = await planRefund(tx, bookingId, refund, refundMethod)
    const move: MoveClaim = {
      oldSessionId: booking.sessionId,
      newSessionId,
      oldStartTime: before.start_time,
      oldEndTime: before.end_time,
      oldBandId: booking.bandId,
      oldCreditPeriodId: booking.creditPeriodId,
      oldRedemptionSource: booking.redemptionSource,
      oldRedeemedMembershipId: booking.redeemedMembershipId,
      oldRedeemedSessionPassId: booking.redeemedSessionPassId,
      seats: booking.seats.map((seat) => ({ id: seat.id, unitPrice: seat.unitPrice === null ? null : seat.unitPrice.toFixed(2), payBy: seat.payBy })),
      placesClaimed,
      placesReleased,
      passReturned,
      creditReleased: priced.creditReleased,
      ...creditMovedTo,
    }
    const details: ClaimDetails = {
      kind: 'move',
      amount: refund,
      pricePaidBefore: booking.pricePaid,
      method: refundMethod,
      reason: null,
      worker: true,
      plan,
      livemode: plan.card.length > 0 ? keyLivemode : null,
      move,
      ...changeChannel(options.actor),
    }
    const claim = await writeClaim(tx, bookingId, details, options)
    if (plan.card.length > 0) return { kind: 'claim', claim, pricePaid: priced.newPricePaid }
    const output = await finishClaimInTransaction(tx, claim, { went: [], owed: 0 }, { actor: options.actor, requestId: options.requestId, how: 'press' })
    if (!output) throw new Error(`Refund claim ${claim.id} was finished in its own transaction.`)
    return { kind: 'done', output: { ...answer(output.pricePaid ?? priced.newPricePaid), ...(output.warning ? { warning: output.warning } : {}), ...(await owes(claim.id, 0, refund)) } }
  }

  await audit.record(tx, {
    actorType: options.actor.type,
    actorId: options.actor.id,
    action: BOOKING_MOVED,
    entityType: 'booking',
    entityId: bookingId,
    requestId: options.requestId,
    details: moveRowDetails({
      oldSessionId: booking.sessionId,
      newSessionId,
      amountDue,
      storeCredit: storeCreditAmount,
      giftCard: giftCardAmount,
      method: remainder > 0 ? (method ?? null) : null,
      toCollect: remainder,
      refundMethod: null,
      cardRefunded: 0,
      storeCreditRefunded: 0,
      owed: 0,
      pendingId,
      creditReleased: priced.creditReleased,
      passReleased: passReturned ?? (cardMoney ? priced.passToRelease : null),
      legacyPricing: priceImpact.legacyPricing,
      ...creditMovedTo,
      ...changeChannel(options.actor),
    }),
  })
  if (cardMoney && pendingId) return { kind: cardMoney, pendingId, remainder, pricePaid: priced.newPricePaid }
  return { kind: 'done', output: { ...answer(priced.newPricePaid), ...(await owes(crypto.randomUUID(), dearer ? amountDue : 0, 0)) } }
}

/** The trigger's words for a second booking on the day (enforce_one_booking_per_customer_day). */
const DUPLICATE_DAY_TEXT = 'This customer already has a booking on'

/**
 * C1 rolled back: a refusal Postgres raised is answered with Move's own reason and words (N1: the one-booking-a-day
 * trigger, should another booking have raced past the check, never shown raw; the overlap constraint, the old
 * time_conflict); anything else is the plain "not saved" words: nothing was moved, taken or refunded.
 */
function notSaved(logDetail: string, err: unknown): ApiError {
  const refused = postgresRefusal(err)
  if (refused?.constraint === 'bookings_no_cross_session_overlap') return moveRefusal('CONFLICT', 'time_conflict', undefined, { logDetail })
  if (refused?.code === 'P0001' && refused.message.startsWith(DUPLICATE_DAY_TEXT)) {
    return moveRefusal('CONFLICT', 'duplicate_day_booking', ORDER_WORDS['duplicate_day_booking'], { logDetail })
  }
  return moveRefusal('INTERNAL', 'move_not_saved', MOVE_NOT_SAVED_MESSAGE, { logDetail })
}

/** The saved card: charged once, then C2 or the undo; anything unclear held (flow.ts, settleCardFlow). */
async function chargeAndFinish(db: Db, stripe: StripeClient, bookingId: string, started: FlowStarted, options: MoveOptions, startedAt: number): Promise<MoveBookingOutput> {
  const outcome = await settleCardFlow(db, stripe, started.pendingId, {
    actor: options.actor,
    requestId: options.requestId,
    timing: { deadline: startedAt + COLLECT_DEADLINE_MS, now: options.now ?? Date.now },
  })
  if (outcome.outcome === 'finished') return { moved: true, booking: { id: bookingId, price_paid: started.pricePaid } }
  if (outcome.outcome === 'declined') {
    // Nothing was taken, and the move was undone. The old function answered card_charge_failed; the charge's own words now.
    const reason = outcome.needsAuthentication ? 'card_needs_authentication' : 'card_charge_failed'
    const message = outcome.undone ? outcome.message : `${outcome.message} ${MOVE_NOT_UNDONE_MESSAGE}`
    throw moveRefusal(outcome.needsAuthentication ? 'PAYMENT_NEEDS_AUTHENTICATION' : 'PAYMENT_FAILED', reason, message, {
      pendingId: started.pendingId,
      logDetail: `${outcome.stripeCode ?? 'no code'}; undone: ${String(outcome.undone)}`,
    })
  }
  if (outcome.outcome === 'held') throw moveRefusal('PAYMENT_UNCONFIRMED', outcome.reason, outcome.message, { pendingId: started.pendingId, logDetail: outcome.detail })
  throw new Error(`The card flow ${started.pendingId} wasn't open straight after C1 (${outcome.state}).`)
}

/** The reader, pending-first (W12-7): the intent under the record's key, written onto the record; the screen collects. */
async function startOnTheReader(db: Db, stripe: StripeClient, bookingId: string, started: FlowStarted, options: MoveOptions, startedAt: number): Promise<MoveBookingOutput> {
  const timing = stripeTiming(startedAt, options.now ?? Date.now)
  const row = await readFlow(db, started.pendingId)
  if (!row) throw new Error(`The reader flow ${started.pendingId} is gone straight after C1.`)
  const answer = await createFlowReaderIntent(db, stripe, row, timing)
  const held = (detail: string) => moveRefusal('PAYMENT_UNCONFIRMED', 'payment_unconfirmed', FLOW_INTENT_UNCONFIRMED_MESSAGE, { pendingId: started.pendingId, logDetail: detail })

  if (answer.outcome === 'definite') {
    // No intent exists, so nothing can be taken: the flow's undo puts the booking back, in one transaction.
    let undone = false
    try {
      const result = await undoFlowInTransaction(db, started.pendingId, { actor: options.actor, requestId: options.requestId, why: `The card reader payment couldn't be started. ${answer.detail}` })
      undone = result.undone || result.reason !== 'already_finalised'
    } catch {
      undone = false
    }
    const message = undone ? moveReaderSetupFailedMessage(answer.message) : moveReaderNotStartedNotUndoneMessage(answer.message)
    throw moveRefusal('PAYMENT_FAILED', 'move_failed', message, { pendingId: started.pendingId, logDetail: answer.detail })
  }
  if (answer.outcome === 'unknown') throw held(`The reader's intent got no clear answer: ${answer.detail}`)

  const { paymentIntent, stripeCustomerId } = answer
  let recorded: boolean
  try {
    recorded = await recordFlowIntent(db, started.pendingId, paymentIntent, stripeCustomerId)
  } catch (err) {
    throw held(`${paymentIntent.id} could not be written onto the record: ${explain(err)}`)
  }
  if (!recorded) throw held(`${paymentIntent.id} was not written onto the record (the record changed)`)
  return {
    moved: true,
    booking: { id: bookingId, price_paid: started.pricePaid },
    pendingReaderPayment: { flow: 'move', recordId: bookingId, pendingId: started.pendingId, paymentIntentId: paymentIntent.id, amount: started.remainder },
  }
}

/**
 * moveBooking's press. Without `confirmed`, the quote and nothing moved (the old first call). Otherwise C1 (or R1),
 * then the saved card or the reader for card money, or the card refunds for a cheaper move to the card. W92k: a
 * customer's dearer move on the website answers the payment for their browser to confirm instead (`websitePayment`).
 */
export async function moveBooking(db: Db, bookingId: string, input: MoveBookingInput, options: MoveOptions): Promise<MoveBookingOutput & WebsiteAnswer> {
  const { actor } = options
  const method = input.payment?.method
  await checkCustomersPress(db, bookingId, method, options, moveRefusal)
  // L-A5: online, money back is store credit. Anything else a customer's press names is refused before C1.
  if (isCustomer(actor) && input.refundMethod !== undefined && input.refundMethod !== 'credit') {
    throw moveRefusal('VALIDATION', 'refund_method_invalid', CUSTOMER_REFUND_METHOD_WORDS, { field: 'refundMethod' })
  }
  if (input.confirmed !== true) return { moved: false, quote: await quoteMove(db, bookingId, input.newSessionId, actor) }
  const startedAt = options.startedAt ?? (options.now ?? Date.now)()
  // Made before C1, so a payment (W92k: the browser's too) or a card refund is never left held with no way to reach Stripe.
  const needsStripe = method === 'card' || method === 'reader' || (method === 'website' && isCustomer(actor)) || input.refundMethod === 'card'
  const stripe = needsStripe ? options.stripe?.() : undefined
  if (needsStripe && !stripe) throw new Error('A move on the card or reader, or refunding to the card, needs a Stripe client.')
  const c1Input: C1Input = { bookingId, newSessionId: input.newSessionId, figures: input.figures, payment: input.payment, refundMethod: input.refundMethod }
  const started = await inC1(db, (tx) => moveC1(tx, c1Input, options, stripe?.keyLivemode ?? null), notSaved)
  if (started.kind === 'done') return started.output
  if (!stripe) throw new Error('A card or reader move, or a card refund, needs a Stripe client.')
  if (started.kind === 'card') return chargeAndFinish(db, stripe, bookingId, started, options, startedAt)
  if (started.kind === 'reader') return startOnTheReader(db, stripe, bookingId, started, options, startedAt)
  if (started.kind === 'website') {
    const websitePayment = await startOnTheWebsite(db, stripe, started.pendingId, { actor, requestId: options.requestId, timing: stripeTiming(startedAt, options.now ?? Date.now) })
    return { moved: true, booking: { id: bookingId, price_paid: started.pricePaid }, websitePayment }
  }
  if (started.kind !== 'claim') throw new Error(`A move started as ${started.kind}.`)
  // W92k (L-A5): a claim still to send has a card part, which a customer's never has (C1 finished it as store credit).
  if (actor.type !== 'staff') throw new Error(`Refund claim ${started.claim.id} has a card part on a customer's move.`)
  // A cheaper move to the card: each card part once, then R2. The first refused undoes the move exactly.
  const firstRefused = (detail: string): ApiError => moveRefusal('PAYMENT_FAILED', 'refund_failed', moveRefundFailedMessage(detail))
  const output = await sendAndFinish(db, stripe, started.claim, { ...options, actor }, stripeTiming(startedAt, options.now ?? Date.now), firstRefused)
  return {
    moved: true,
    booking: { id: bookingId, price_paid: output.pricePaid ?? started.pricePaid },
    ...(output.warning ? { warning: output.warning } : {}),
    ...(output.held ? { held: output.held } : {}),
  }
}
