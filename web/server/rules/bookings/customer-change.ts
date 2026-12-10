// Brief W92k (the W92 account plan's L-A2, L-A5, L-A6, L-A7): what is different when a change to a booking is its own
// customer's, on the website, in the three rules the desk's press runs (settle.ts, move.ts, add-guest.ts). Written once,
// so the three can't drift apart, and W92l to W92n's routes call the rules, never a copy:
// - the switch (`website_flows` and `booking_changes`), asked of every customer's press before anything is read;
// - whose booking it is: anyone else's is refused exactly as one that doesn't exist, before C1 and again under its lock;
// - how it is paid: their store credit, a gift card, and the rest in the browser (`website`). Cash, the desk's charge of a
//   saved card (made with nobody there to agree to it) and the reader are refused;
// - what they confirmed: a press that says no amount due confirmed £0, so nothing they weren't shown is taken;
// - the rows: the customer as the actor, `channel: 'customer'`, no staff member named;
// - W92lmn: when they may (L-A3's cut-offs, L-A4's checked-in booking, and the booking's own state), asked by the change's
//   quote and again by its press under the booking's lock (`customerMayChange`; `customerMayPay` for one Payment needed).
//
// The customer is the one the caller's options name: a route takes them from the sign-in's token, never from a body.
// Their words for every refusal are customer/change-words.ts's, and their emails email/change-emails.ts's.
import 'server-only'
import type { ApiErrorCode } from '@/contracts'
import type { Queryable } from '@/server/db'
import type { ApiError } from '@/server/http/errors'
import { websiteFlowsPathOff } from '@/server/rules/customer/account-switch'
import { FAILURE_MESSAGES as ORDER_WORDS } from '@/server/rules/orders/failure-messages'
import { buyingUnpaid } from '@/server/rules/orders/pending-order'
import type { ClaimActor } from '@/server/rules/refunds/pipeline'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { startsWithinRealHours } from '@/server/rules/time/london-time'
import type { WebsiteFlowSnapshot } from './flow'
import { paymentOpen, sessionStartWallClock, type LoadedBooking } from './load-booking'
import { paymentOpenRefusal } from './money-in'

/** What a rule's options carry for a customer's press, beside the actor. A staff press needs none of it. */
export interface CustomerPressOptions {
  /** ORDER_SWITCH as the route read it. Asked of a customer's press only: one that brings none is refused as off. */
  switchValue?: string | undefined
  /**
   * How the card's part is paid in the browser (L-A7): their saved card, offered on-session, or a card or wallet used
   * there (the default). The route's own option, never read from a rule's input, so a staff body can't set it.
   */
  payWith?: 'card' | 'saved_card' | undefined
}

export const isCustomer = (actor: ClaimActor): boolean => actor.type === 'customer'

/** False only for a customer pressing on someone else's booking. */
export const theirBooking = (actor: ClaimActor, customerId: string): boolean => actor.type !== 'customer' || actor.id === customerId

/** A rule's own refusal builder (its reason, its words, its details). */
type Refuse = (code: ApiErrorCode, reason: string, message: string | undefined, extras?: { field?: string }) => ApiError

/**
 * Before C1, a customer's press only: the switch, whose booking it is, then how they mean to pay, with nothing held,
 * written or asked of Stripe. C1 asks whose it is again under the booking's lock (`theirBooking`).
 */
export async function checkCustomersPress(
  db: Queryable,
  bookingId: string,
  method: string | undefined,
  options: CustomerPressOptions & { actor: ClaimActor },
  refuse: Refuse
): Promise<void> {
  if (!isCustomer(options.actor)) return
  const off = websiteFlowsPathOff(options.switchValue)
  if (off) throw off
  const theirs = await db.query('SELECT 1 FROM bookings WHERE id = $1::uuid AND customer_id = $2::uuid', [bookingId, options.actor.id])
  if (theirs.length === 0) throw refuse('NOT_FOUND', 'booking_not_found', undefined)
  if (method !== undefined && method !== 'website') throw refuse('VALIDATION', 'invalid_payment_method', ORDER_WORDS['invalid_payment_method'], { field: 'payment.method' })
}

/** W92lmn: the changes a customer makes to a booking they have, each with its own cut-off. */
export type CustomerChange = 'add_ons' | 'add_guest' | 'move'

/**
 * L-A3: how many real hours before the session starts each change closes online. Exactly that long before is still in time.
 * L-A19: the session is the one the booking is on now, so a booking moved to a later day can be moved again until 24 hours
 * before that one. The account's booking page offers each by the same figures (customer/account-bookings.ts).
 */
export const CHANGE_CLOSES_HOURS: Readonly<Record<CustomerChange, number>> = { add_ons: 2, add_guest: 2, move: 24 }

/** What stops a customer whatever they press, the first that holds (`customerMayChange` has why in this order). */
function refuseOutright(booking: LoadedBooking, refuse: Refuse): void {
  if (booking.status === 'cancelled') throw refuse('CONFLICT', 'booking_cancelled', undefined)
  if (paymentOpen(booking)) throw paymentOpenRefusal(booking, refuse)
  if (booking.checkedIn) throw refuse('CONFLICT', 'checked_in', undefined)
  if (booking.status === 'pending') throw refuse('CONFLICT', 'booking_pending', undefined)
  if (booking.status !== 'confirmed' && booking.status !== 'payment_needed') throw refuse('CONFLICT', 'taken_place', undefined)
}

/**
 * W92lmn (L-A3, L-A4; the W92k review's item 7): whether the booking's own customer may make this change now, beside the
 * desk's own checks, which run straight after (a refund still being checked, the prices, the places). Asked by the
 * change's quote, and by its press under the booking's lock, which Check In and the desk's presses take too, so neither
 * can go through beside it. One reason is given, the first that holds:
 *  1. cancelled;
 *  2. a payment open on it. Before the rest: while one is, the booking may read as anything (a change held, and put back
 *     if it isn't paid), and "try again in 15 minutes" is the only useful answer;
 *  3. checked in (L-A4), whenever its session is;
 *  4. not a confirmed booking: one still to be paid for, or one that has finished;
 *  5. past the cut-off, its session having started included;
 *  6. W92lmn2 (the W92lmn review's S1): another order of theirs still being paid for holds a membership or pass it is
 *     buying, which would price this change before anyone has paid for it. `customerMayPay` doesn't ask: what it charges is
 *     the price kept on the place.
 */
export async function customerMayChange(db: Queryable, booking: LoadedBooking, change: CustomerChange, refuse: Refuse): Promise<void> {
  refuseOutright(booking, refuse)
  if (booking.status === 'payment_needed') throw refuse('CONFLICT', 'payment_needed', undefined)
  const start = await sessionStartWallClock(db, booking.id)
  if (start === null || startsWithinRealHours(start, CHANGE_CLOSES_HOURS[change])) throw refuse('CONFLICT', 'too_late', undefined)
  if (await buyingUnpaid(db, booking.customerId)) throw refuse('CONFLICT', 'order_still_processing', undefined)
}

/**
 * W92lmn (W92n; WQ241): for a booking aliased `b` on its session `s`, neither its pay-by has come nor its session started.
 * The pay-by is a real moment, read as the lapse sweep reads it (bookings/cancel.ts), so the two never both have a booking
 * at its deadline; none at all holds it until its session. The start is London's wall clock. Beside its status, it is what
 * the account's booking page offers Pay by.
 */
export const STILL_PAYABLE_SQL = `((b.payment_due_by IS NULL OR b.payment_due_by > now()) AND s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL})`
const PAYABLE_SQL = `SELECT ${STILL_PAYABLE_SQL} AS payable FROM bookings b JOIN sessions s ON s.id = b.session_id WHERE b.id = $1::uuid`

/**
 * W92lmn (W92n; L-A4, R9; the W92k review's item 7): whether the booking's own customer may pay for it now, one that is
 * Payment needed: their membership no longer covers it. Asked by the quote, and by the press under the booking's lock,
 * which the lapse sweep and the membership's own payment take too, so a booking is never both paid for and lapsed. What
 * stops every change stops this, then one reason more: confirmed, with nothing to pay (paid for already, or covered
 * again), or past its pay-by or its start.
 */
export async function customerMayPay(db: Queryable, booking: LoadedBooking, refuse: Refuse): Promise<void> {
  refuseOutright(booking, refuse)
  if (booking.status !== 'payment_needed') throw refuse('CONFLICT', 'booking_not_payment_needed', undefined)
  const [row] = await db.query<{ payable: boolean }>(PAYABLE_SQL, [booking.id])
  if (!row?.payable) throw refuse('CONFLICT', 'too_late', undefined)
}

/** What the press confirmed: a customer's that says no amount due confirmed £0, so any other amount is refused as changed. */
export const confirmedBy = <Figures extends { amountDue?: number | undefined; toCollect?: number | undefined }>(
  actor: ClaimActor,
  figures: Figures | undefined
): { amountDue?: number | undefined; toCollect?: number | undefined } => (isCustomer(actor) ? { ...figures, amountDue: figures?.amountDue ?? 0 } : { ...figures })

/** What a customer's change adds to its audit row's details. The desk's rows are as they were. */
export const changeChannel = (actor: ClaimActor): { channel?: 'customer' } => (isCustomer(actor) ? { channel: 'customer' } : {})

/** The website flow's marks on its record, beside what the change itself keeps for its undo. */
export const websiteFlowMarks = (
  requestId: string,
  livemode: boolean,
  card: { stripeCustomerId: string | null; savedCard: string | null }
): Pick<WebsiteFlowSnapshot, 'method' | 'channel' | 'request_id' | 'livemode' | 'stripe_customer_id' | 'payment_method_id'> => ({
  method: 'website',
  channel: 'customer',
  request_id: requestId,
  livemode,
  stripe_customer_id: card.stripeCustomerId,
  ...(card.savedCard ? { payment_method_id: card.savedCard } : {}),
})
