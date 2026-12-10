// New in W17 (D-plan 4.1): the lookups at the top of each old step D function (moveBooking, addBookingGuest,
// settleLapsedBooking, removeBookingGuest, refundBooking, cancelCreditBooking, removeBookingAddon and the two setters),
// as one read: the booking, its seats, its session and type, what is open on it, and its refund figures. Inside a
// change's transaction it locks first (lockForBooking, in LOCK_ORDER), so what it reads is current until commit.
import 'server-only'
import type { Queryable, Tx } from '@/server/db'
import { lockForBooking, type BookingLockTargets, type HeldBookingLocks } from './locks'
import { WORKER_PENDING_METHODS_SQL } from '@/server/rules/orders/pending-order'
import { loadBookingMoneyLeft, type BookingMoneyLeft } from './money-left'

/** The six statuses a booking can have (bookings.status). */
export const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled', 'no-show', 'payment_needed'] as const
export type BookingStatus = (typeof BOOKING_STATUSES)[number]

export interface BookingSeat {
  id: string
  /** 'account_holder' for seat 1, else 'additional_guest'. */
  guestType: string
  guestName: string
  guestEmail: string | null
  dateOfBirth: string | null
  /** The seat's price when it was booked or last moved; null on private and pre-band seats. */
  unitPrice: number | null
  payBy: string | null
  createdAt: string
}

export interface BookingSession {
  id: string
  serviceTypeId: string
  /** The service type's: 'public' or 'private'. */
  bookingType: string
  startTime: string
  endTime: string
  capacity: number
  totalBooked: number
  status: string
  bandId: string | null
}

/**
 * A pending pending_reader_payments row on the booking (a Move, Settle or Add Guest flow not yet finished or undone).
 * `method` is the Worker's (`card`, `reader` or, W92k, `website`, with a request id); null for a flow the old screens
 * started. Any of them holds the booking: the old code's NO_READER_PAYMENT_OPEN counts every pending row, and so does
 * the Worker.
 */
export interface OpenFlow {
  id: string
  flow: string
  method: 'card' | 'reader' | 'website' | null
  createdAt: string
}

export interface LoadedBooking {
  id: string
  customerId: string
  sessionId: string
  status: string
  partySize: number
  pricePaid: number
  partRefunded: number
  refundOwed: number
  redemptionSource: string | null
  redeemedMembershipId: string | null
  redeemedSessionPassId: string | null
  creditPeriodId: string | null
  bandId: string | null
  startTime: string | null
  endTime: string | null
  paymentDueBy: string | null
  specialRequests: string | null
  cancelledAt: string | null
  updatedAt: string
  /**
   * W92f (the W92 plan's L-A4, R3): the booking has been checked in (`checked_in_at` set). Only the customer channel
   * reads it: a customer's own change refuses a checked-in booking (bookings/cancel.ts, customerCannotCancel). Check In
   * takes the booking's row lock first (bookings/admin.ts), so under a change's lock this is the committed answer.
   */
  checkedIn: boolean
  session: BookingSession
  /** Seat 1 first: the first guest row (created_at, then id), as Settle and Cancel & return credit read it. */
  seats: BookingSeat[]
  openFlows: OpenFlow[]
  /**
   * A pending order paying for this booking that still counts as open: one with a reader intent, or one under 15
   * minutes old (the old NO_READER_PAYMENT_OPEN's second half), or (W86c1a, WQ118) a Worker card or reader order,
   * however old.
   */
  orderBeingPaid: boolean
  /**
   * W86c2 (W86c1a "needs a decision" 2): every order still being paid for this booking is the Worker's on the saved
   * card (held while its charge is checked). False with none being paid, and with a reader order or an order with no
   * record of its method beside it.
   */
  orderBeingPaidOnCard: boolean
  /**
   * W89c (W89a plan 3.7, WQ118): every order still being paid for this booking is a customer's on the website (its
   * pending record's method `website`), so the desk refuses in the website's words. False with none being paid.
   */
  orderBeingPaidOnWebsite: boolean
  figures: BookingMoneyLeft
}

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value))
const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : iso(value))
const amount = (value: string | null): number => Number.parseFloat(value ?? '0')

/**
 * For a booking aliased `b`: a pending order paying for it that still counts as open (one with a reader intent, or
 * one under 15 minutes old). W50: named, so the booking detail's read (admin.ts) asks the same question in the same
 * words. W86c1a (WQ118, Wayne 29 Nov): also a Worker order on the saved card or the reader (its pending record names
 * the method), however old, as Q10's guard counts it (load-basket.ts): its booking can't be changed at the desk until
 * reconcile confirms or undoes the order, or staff close it from the stuck list.
 */
export const ORDER_BEING_PAID_SQL = `EXISTS (
         SELECT 1 FROM orders paying
         JOIN order_line_items paying_line ON paying_line.order_id = paying.id
         WHERE paying_line.booking_id = b.id AND paying.payment_status = 'pending'
           AND (paying.reader_payment->>'payment_intent_id' IS NOT NULL OR paying.created_at > now() - interval '15 minutes'
                OR paying.reader_payment->>'method' IN ${WORKER_PENDING_METHODS_SQL})
       )`

/**
 * W86c2 (W86c1a "needs a decision" 2): for a booking aliased `b`, an order still being paid for it (as
 * ORDER_BEING_PAID_SQL counts one) that is not the Worker's on the saved card: a reader order, or one with no record of
 * its method (one under 15 minutes old). With an order being paid and none of these, every order being paid for the
 * booking is a Worker card order, held while its charge is checked, and the desk refuses in the card words
 * (CARD_PAYMENT_OPEN_MESSAGE: there is no reader payment to finish or cancel), where until W86c2 every order being paid
 * was refused in the reader's. Fixed text.
 */
export const ORDER_BEING_PAID_NOT_ON_CARD_SQL = `EXISTS (
         SELECT 1 FROM orders paying
         JOIN order_line_items paying_line ON paying_line.order_id = paying.id
         WHERE paying_line.booking_id = b.id AND paying.payment_status = 'pending'
           AND (paying.reader_payment->>'payment_intent_id' IS NOT NULL OR paying.created_at > now() - interval '15 minutes'
                OR paying.reader_payment->>'method' IN ${WORKER_PENDING_METHODS_SQL})
           AND paying.reader_payment->>'method' IS DISTINCT FROM 'card'
       )`

/**
 * W89c (W89a plan 3.7, WQ118): for a booking aliased `b`, an order still being paid for it (as ORDER_BEING_PAID_SQL
 * counts one) that isn't a customer's on the website. With an order being paid and none of these (and no flow open),
 * every payment held on the booking is a website one, and the desk refuses in the website's words
 * (WEBSITE_PAYMENT_OPEN_MESSAGE).
 */
export const ORDER_BEING_PAID_NOT_ON_WEBSITE_SQL = `EXISTS (
         SELECT 1 FROM orders paying
         JOIN order_line_items paying_line ON paying_line.order_id = paying.id
         WHERE paying_line.booking_id = b.id AND paying.payment_status = 'pending'
           AND (paying.reader_payment->>'payment_intent_id' IS NOT NULL OR paying.created_at > now() - interval '15 minutes'
                OR paying.reader_payment->>'method' IN ${WORKER_PENDING_METHODS_SQL})
           AND paying.reader_payment->>'method' IS DISTINCT FROM 'website'
       )`

/** The flows that hold a booking while a payment is taken on it (a pending pending_reader_payments row of one of them). */
export const BOOKING_FLOWS_SQL = "('move', 'settle', 'add_guest')"

const BOOKING_SQL = `
SELECT b.id, b.customer_id, b.session_id, b.status, b.party_size, b.price_paid::text AS price_paid,
       b.part_refunded_amount::text AS part_refunded_amount, b.refund_owed_amount::text AS refund_owed_amount,
       b.redemption_source, b.redeemed_membership_id, b.redeemed_session_pass_id, b.credit_period_id, b.band_id,
       b.start_time, b.end_time, b.payment_due_by, b.special_requests, b.cancelled_at, b.updated_at,
       (b.checked_in_at IS NOT NULL) AS checked_in, s.service_type_id, st.booking_type, s.start_time AS session_start, s.end_time AS session_end, s.capacity,
       s.total_booked, s.status AS session_status, s.band_id AS session_band_id,
       ${ORDER_BEING_PAID_SQL} AS order_being_paid, ${ORDER_BEING_PAID_NOT_ON_CARD_SQL} AS order_being_paid_not_on_card,
       ${ORDER_BEING_PAID_NOT_ON_WEBSITE_SQL} AS order_being_paid_not_on_website
FROM bookings b
JOIN sessions s ON s.id = b.session_id
JOIN service_types st ON st.id = s.service_type_id
WHERE b.id = $1::uuid`

type BookingRow = {
  id: string
  customer_id: string
  session_id: string
  status: string
  party_size: number
  price_paid: string | null
  part_refunded_amount: string
  refund_owed_amount: string
  redemption_source: string | null
  redeemed_membership_id: string | null
  redeemed_session_pass_id: string | null
  credit_period_id: string | null
  band_id: string | null
  start_time: unknown
  end_time: unknown
  payment_due_by: unknown
  special_requests: string | null
  cancelled_at: unknown
  updated_at: unknown
  checked_in: boolean
  service_type_id: string
  booking_type: string
  session_start: unknown
  session_end: unknown
  capacity: number
  total_booked: number
  session_status: string
  session_band_id: string | null
  order_being_paid: boolean
  order_being_paid_not_on_card: boolean
  order_being_paid_not_on_website: boolean
}

/** A flow the Worker started names its method and request id (as reader-flow.ts's isWorkerFlow, card and website included). */
const workerMethod = (method: string | null, requestId: string | null): OpenFlow['method'] =>
  requestId !== null && (method === 'card' || method === 'reader' || method === 'website') ? method : null

type SeatRow = {
  id: string
  guest_type: string
  guest_name: string
  guest_email: string | null
  date_of_birth: unknown
  unit_price: string | null
  pay_by: string | null
  created_at: unknown
}
type FlowRow = { id: string; flow: string; method: string | null; request_id: string | null; created_at: unknown }

/**
 * The booking as a change reads it, or null when it doesn't exist. Locks nothing: lockAndLoadBooking locks first.
 *
 * W50 (brief item 12): its four reads (the booking with its session, its seats, its open flows, its money left) each
 * need only the booking's id. `together` sends them at once, for a quote read on the request's own client, which
 * holds several connections. Left out, they go one after another, exactly as before: inside a change's transaction
 * (one connection) there is nothing to gain, and every caller there is unchanged.
 */
export async function loadBooking(db: Queryable, bookingId: string, reads: 'in_turn' | 'together' = 'in_turn'): Promise<LoadedBooking | null> {
  const readRow = () => db.query<BookingRow>(BOOKING_SQL, [bookingId])
  const readSeats = () =>
    db.query<SeatRow>(
      `SELECT id, guest_type, guest_name, guest_email, date_of_birth::text AS date_of_birth, unit_price::text AS unit_price, pay_by, created_at
     FROM booking_guests WHERE booking_id = $1::uuid ORDER BY created_at, id`,
      [bookingId]
    )
  const readFlows = () =>
    db.query<FlowRow>(
      `SELECT id, flow, snapshot->>'method' AS method, snapshot->>'request_id' AS request_id, created_at
     FROM pending_reader_payments
     WHERE record_id = $1::uuid AND flow IN ('move', 'settle', 'add_guest') AND status = 'pending'
     ORDER BY created_at, id`,
      [bookingId]
    )
  const readFigures = () => loadBookingMoneyLeft(db, bookingId)

  let row: BookingRow | undefined
  let seats: SeatRow[]
  let flows: FlowRow[]
  let figures: BookingMoneyLeft | null
  if (reads === 'together') {
    const [rows, seatRows, flowRows, moneyLeft] = await Promise.all([readRow(), readSeats(), readFlows(), readFigures()])
    row = rows[0]
    seats = seatRows
    flows = flowRows
    figures = moneyLeft
    if (!row) return null
  } else {
    row = (await readRow())[0]
    if (!row) return null
    seats = await readSeats()
    flows = await readFlows()
    figures = await readFigures()
  }
  if (!figures) return null
  return {
    id: row.id,
    customerId: row.customer_id,
    sessionId: row.session_id,
    status: row.status,
    partySize: Number(row.party_size),
    pricePaid: amount(row.price_paid),
    partRefunded: amount(row.part_refunded_amount),
    refundOwed: amount(row.refund_owed_amount),
    redemptionSource: row.redemption_source,
    redeemedMembershipId: row.redeemed_membership_id,
    redeemedSessionPassId: row.redeemed_session_pass_id,
    creditPeriodId: row.credit_period_id,
    bandId: row.band_id,
    startTime: isoOrNull(row.start_time),
    endTime: isoOrNull(row.end_time),
    paymentDueBy: isoOrNull(row.payment_due_by),
    specialRequests: row.special_requests,
    cancelledAt: isoOrNull(row.cancelled_at),
    updatedAt: iso(row.updated_at),
    checkedIn: row.checked_in === true,
    session: {
      id: row.session_id,
      serviceTypeId: row.service_type_id,
      bookingType: row.booking_type,
      startTime: iso(row.session_start),
      endTime: iso(row.session_end),
      capacity: Number(row.capacity),
      totalBooked: Number(row.total_booked),
      status: row.session_status,
      bandId: row.session_band_id,
    },
    seats: seats.map((seat) => ({
      id: seat.id,
      guestType: seat.guest_type,
      guestName: seat.guest_name,
      guestEmail: seat.guest_email,
      dateOfBirth: seat.date_of_birth === null ? null : String(seat.date_of_birth),
      unitPrice: seat.unit_price === null ? null : amount(seat.unit_price),
      payBy: seat.pay_by,
      createdAt: iso(seat.created_at),
    })),
    openFlows: flows.map((flow) => ({ id: flow.id, flow: flow.flow, method: workerMethod(flow.method, flow.request_id), createdAt: iso(flow.created_at) })),
    orderBeingPaid: row.order_being_paid,
    orderBeingPaidOnCard: row.order_being_paid && !row.order_being_paid_not_on_card,
    orderBeingPaidOnWebsite: row.order_being_paid && !row.order_being_paid_not_on_website,
    figures,
  }
}

/** Whether a payment is still being taken on the booking: any open flow, card or reader, old or new, or an order still being paid. */
/**
 * W22a: the booking's session start as the 24-hour rule reads it (startsWithinRealHours takes the London wall clock),
 * the convention of the old lookup. Remove add-on and Remove Guest (Wayne's decision, 13 Nov) both use it. Null when
 * the booking is gone.
 */
export async function sessionStartWallClock(db: Queryable, bookingId: string): Promise<string | null> {
  const row = (
    await db.query<{ start_time: string }>(
      `SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS start_time
       FROM bookings b JOIN sessions s ON s.id = b.session_id WHERE b.id = $1::uuid`,
      [bookingId]
    )
  )[0]
  return row?.start_time ?? null
}

export const paymentOpen = (booking: Pick<LoadedBooking, 'openFlows' | 'orderBeingPaid'>): boolean => booking.openFlows.length > 0 || booking.orderBeingPaid

/**
 * W18a: a payment is being taken on the booking and all of it is on the saved card, so the refusal says so in the card
 * words: every open flow on it is one the Worker started on a saved card, and (W86c2, W86c1a "needs a decision" 2)
 * every order still being paid for it is a Worker card order. A reader flow or order beside them, or an order with no
 * record of its method, is the reader's words, as every order being paid was until W86c2.
 */
export const cardPaymentOnly = (booking: Pick<LoadedBooking, 'openFlows' | 'orderBeingPaid' | 'orderBeingPaidOnCard'>): boolean =>
  (booking.openFlows.length > 0 || booking.orderBeingPaid) && booking.openFlows.every((flow) => flow.method === 'card') && (!booking.orderBeingPaid || booking.orderBeingPaidOnCard)

/**
 * W89c (W89a plan 3.7, WQ118): the payment held on the booking is a customer's on the website, and nothing else is:
 * every order still being paid for it is a website order, and (W92k) every flow open on it is a change the customer is
 * paying for there. The desk refuses in the website's words. A card's or the reader's beside them keeps its own words.
 */
export const websitePaymentOnly = (booking: Pick<LoadedBooking, 'openFlows' | 'orderBeingPaid'> & Partial<Pick<LoadedBooking, 'orderBeingPaidOnWebsite'>>): boolean =>
  (booking.openFlows.length > 0 || booking.orderBeingPaid) && booking.openFlows.every((flow) => flow.method === 'website') && (!booking.orderBeingPaid || booking.orderBeingPaidOnWebsite === true)

/**
 * Inside a change's transaction: locks the booking and `targets` in LOCK_ORDER, then reads it. Null when the booking
 * doesn't exist (nothing else is locked then).
 */
export async function lockAndLoadBooking(tx: Tx, targets: BookingLockTargets): Promise<{ booking: LoadedBooking; locks: HeldBookingLocks } | null> {
  const locks = await lockForBooking(tx, { ownSession: true, ...targets })
  if (!locks) return null
  const booking = await loadBooking(tx, targets.bookingId)
  if (!booking) return null
  return { booking, locks }
}
