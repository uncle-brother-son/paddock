// Ported from backend/paddock/createBooking.ts and the booking parts of createOrder.ts (reads only;
// the writes move in W06).
import 'server-only'
import type { BasketBooking, BasketProblem, BasketSeat, PromoEligibleLine } from '@/contracts'
import { GUESTS_OVER_18_NOT_CONFIRMED_MESSAGE, MAX_GUESTS_PER_PRIVATE_BOOKING, MAX_GUESTS_PER_PUBLIC_BOOKING, validateGuests } from './guest-validation'
import type { BasketMembershipCreditFacts, BasketPassCreditFacts, BasketSessionFacts, BasketSeatFacts } from './load-basket'

export const GIFT_CARD_SOURCE_REMOVED_MESSAGE = 'Gift Card is no longer a booking option. Choose Paid and apply the gift card at payment.'

type PayBy = BasketSeat['payBy']
type CreditFrom = BasketSeat['creditFrom']

/** The redemption sources a booking may name: staff's five, and (W86b, WQ112) `auto`, the Worker choosing. */
export const REDEMPTION_SOURCES = ['paid', 'membership_credit', 'session_pass_credit', 'buy_new_membership', 'buy_new_session_pass', 'auto']

/**
 * W86b: how seat 1 is covered, decided across the basket (price-basket.ts), so two bookings never spend one credit.
 * `newPlanTerms`: seat 1 is quoted at the plan bought in this order (plan_seat_terms), as createBooking quoted it once
 * the membership existed.
 */
export interface SeatOneCover {
  payBy: PayBy
  creditFrom: CreditFrom
  newPlanTerms: boolean
}

export interface PricedBooking {
  seats: BasketSeat[]
  /** Sum of the seats paid with money: credit-covered seats are left out. */
  price: number
  recordedSource: PayBy
  /** What a promo can discount: the paid seats in order, keyed `seat:<seat number>`, or a private booking's one `booking` line. */
  promoLines: PromoEligibleLine[]
}

const money = (value: string): number => Number.parseFloat(value)

/** How a staff-named source covers seat 1. Guests always pay the full band price. */
export function namedCover(booking: BasketBooking, session: BasketSessionFacts | null): SeatOneCover {
  const source = booking.redemptionSource
  if (source === 'session_pass_credit') return { payBy: 'session_pass_credit', creditFrom: { kind: 'session_pass', id: booking.sessionPassId ?? null }, newPlanTerms: false }
  if (source === 'buy_new_session_pass') return { payBy: 'session_pass_credit', creditFrom: { kind: 'session_pass', id: null }, newPlanTerms: false }
  if (source === 'membership_credit') {
    const eligible = session?.seats?.[0]?.credit_eligible === true
    return eligible ? { payBy: 'membership_credit', creditFrom: { kind: 'membership', id: booking.membershipId ?? null }, newPlanTerms: false } : PAID
  }
  if (source === 'buy_new_membership') {
    // Seat 1 at the new plan's terms, as createBooking quoted it once the membership existed.
    const planSeat = session?.plan_seat
    const seat1 = session?.seats?.[0]
    const eligible = seat1 !== undefined && (planSeat ? planSeat.credit_eligible : seat1.credit_eligible)
    return { payBy: eligible ? 'membership_credit' : 'paid', creditFrom: eligible ? { kind: 'membership', id: null } : null, newPlanTerms: true }
  }
  return PAID
}

export const PAID: SeatOneCover = { payBy: 'paid', creditFrom: null, newPlanTerms: false }

/**
 * Seat 1 as it will be once the new membership exists: createBooking quotes after writing it, so
 * quote_booking gives the new plan's terms, which plan_seat_terms gives before it exists.
 */
function quotedSeats(session: BasketSessionFacts | null, cover: SeatOneCover): BasketSeatFacts[] {
  const seats = session?.seats ?? []
  const planSeat = session?.plan_seat
  const [seat1, ...guests] = seats
  if (!cover.newPlanTerms || !seat1 || !planSeat) return seats
  return [{ ...seat1, ...planSeat }, ...guests]
}

/**
 * The promo's lines. Normal flow: one per money-paid seat, where a seat below the band's list price
 * is a member-discounted account-holder seat. Buy-new flow (W03 Q6: the server's rule is kept): the
 * paid seats priced up front, with a paid seat 1 always counted as member-priced. A private booking
 * has no seat prices: see privatePromoLine. W86b (W86a lead call L4): `seatKey` names each seat's line, so a later
 * booking's seats are its own (`booking:<i>:seat:<n>`) and the first keeps `seat:<n>`.
 */
function promoLines(seats: BasketSeat[], buysNew: boolean, bandListPrice: string | null, seatKey: (seatNo: number) => string): PromoEligibleLine[] {
  const lines: PromoEligibleLine[] = []
  for (const seat of seats) {
    const amount = seat.unitPrice
    if (seat.payBy !== 'paid' || amount === null || !(amount > 0.005)) continue
    const memberPriced = buysNew
      ? seat.seatNo === 1
      : seat.kind === 'account_holder' && bandListPrice !== null && amount < money(bandListPrice) - 0.005
    lines.push({ key: seatKey(seat.seatNo), itemType: 'booking', amount, isMemberPriced: memberPriced })
  }
  return lines
}

/** W03-decisions Q24: one line for the whole private price, which is never a member price. */
function privatePromoLine(price: number, key: string): PromoEligibleLine[] {
  return price > 0.005 ? [{ key, itemType: 'booking', amount: price, isMemberPriced: false }] : []
}

/** W86b (W86a lead call L4): the promo's keys for the booking at `index`: the first keeps today's. */
export const bookingPromoKeys = (index: number) => ({
  seat: (seatNo: number): string => (index === 0 ? `seat:${seatNo}` : `booking:${index}:seat:${seatNo}`),
  whole: index === 0 ? 'booking' : `booking:${index}`,
})

export function priceBooking(booking: BasketBooking, session: BasketSessionFacts | null, given: SeatOneCover, index: number): PricedBooking {
  const source = booking.redemptionSource
  const buysNew = source === 'buy_new_membership' || source === 'buy_new_session_pass'
  const keys = bookingPromoKeys(index)
  // W89b (backend log 1, W89a plan L16): the payer not attending: every seat a guest's, paid at the public price (the
  // facts quoted seat 1 for nobody), and no credit (price-basket.ts gives these bookings none).
  const attends = booking.accountHolderAttending !== false
  const cover = attends ? given : PAID
  const kindOf = (seatNo: number): BasketSeat['kind'] => (attends && seatNo === 1 ? 'account_holder' : 'guest')

  if (session?.booking_type === 'private') {
    const tierPrice = session.private_tier?.price
    const price = tierPrice ? money(tierPrice) : 0
    const seats = booking.guests.map((_, i): BasketSeat => ({
      seatNo: i + 1,
      kind: kindOf(i + 1),
      payBy: 'paid',
      listPrice: null,
      unitPrice: null,
      discountPercent: 0,
      creditEligible: false,
      discount: 0,
      creditFrom: null,
    }))
    return { seats, price, recordedSource: 'paid', promoLines: privatePromoLine(price, keys.whole) }
  }

  const quoted = quotedSeats(session, cover)
  const seats = quoted.map((seat): BasketSeat => ({
    seatNo: seat.seat_no,
    kind: attends ? seat.seat_kind : kindOf(seat.seat_no),
    payBy: seat.seat_no === 1 ? cover.payBy : 'paid',
    listPrice: money(seat.list_price),
    unitPrice: money(seat.unit_price),
    discountPercent: money(seat.discount_percent),
    creditEligible: seat.credit_eligible,
    discount: 0,
    creditFrom: seat.seat_no === 1 ? cover.creditFrom : null,
  }))
  const price = seats.reduce((sum, seat) => (seat.payBy === 'paid' ? sum + (seat.unitPrice ?? 0) : sum), 0)
  return { seats, price, recordedSource: cover.payBy, promoLines: promoLines(seats, buysNew, session?.band_list_price ?? null, keys.seat) }
}

function refusal(reason: string, extra: Pick<BasketProblem, 'message' | 'guestIndex'> = {}): BasketProblem {
  return { stage: 'booking', reason, bookingFailureReason: reason, ...extra }
}

/**
 * W86b: what one booking's checks read. The credits are what this booking can still draw on once the bookings before it
 * in the basket have drawn theirs (price-basket.ts), so a period with one credit left refuses the second booking on it.
 */
export interface BookingView {
  session: BasketSessionFacts | null
  today: string
  membershipCredit: BasketMembershipCreditFacts | null
  passCredit: BasketPassCreditFacts | null
  /** Another booking earlier in the basket is on the same London day (WQ116: the later one is flagged). */
  sameDayInBasket: boolean
  /** A membership or pass bought in this order has no session left for this booking. */
  newCreditShort: 'membership' | 'session_pass' | null
  /** W86e: false for the website's bag, which has no guests' details yet: only their number is checked. Missing: checked. */
  checkGuestDetails?: boolean
}

/** What createBooking would refuse with, in its order. Null when the booking can go ahead. */
export function bookingProblem(booking: BasketBooking, view: BookingView): BasketProblem | null {
  const { session } = view
  if (!session) return refusal('session_not_found')
  if (session.status !== 'open') return refusal('session_blocked')
  if (session.started) return refusal('session_already_started')

  const isPublic = session.booking_type === 'public'
  const maxGuests = isPublic ? MAX_GUESTS_PER_PUBLIC_BOOKING : MAX_GUESTS_PER_PRIVATE_BOOKING
  const guests = validateGuests(booking.guests, maxGuests, booking.guestsOver18Confirmed === true, view.today, view.checkGuestDetails !== false, booking.accountHolderAttending !== false)
  if (guests) {
    return refusal(guests.reason, {
      ...(guests.reason === 'guests_over_18_not_confirmed' ? { message: GUESTS_OVER_18_NOT_CONFIRMED_MESSAGE } : {}),
      ...(guests.guestIndex !== undefined ? { guestIndex: guests.guestIndex } : {}),
    })
  }

  const source = booking.redemptionSource
  if (!REDEMPTION_SOURCES.includes(source)) return refusal('invalid_redemption_source')

  if (source === 'membership_credit') {
    if (!booking.membershipId) return refusal('membership_id_required')
    const membership = view.membershipCredit
    if (!membership) return refusal('membership_not_found')
    if (!(membership.is_unlimited || (membership.credits_remaining ?? 0) > 0)) return refusal('insufficient_membership_credit')
  }
  if (source === 'session_pass_credit') {
    if (!booking.sessionPassId) return refusal('session_pass_id_required')
    const pass = view.passCredit
    if (!pass) return refusal('session_pass_not_found')
    if (pass.sessions_remaining < 1 || pass.expiry_date < view.today) return refusal('insufficient_session_pass_credit')
  }

  if (session.time_conflict) return refusal('time_conflict')

  if (isPublic) {
    if (!session.seats) return refusal('band_unpriced')
  } else {
    if (!session.private_tier) return refusal('private_price_not_set')
    if (session.private_tier.price === null) return refusal('price_pending')
  }

  // W86b (WQ116): one booking a day across the basket too: the later of two on one London day is the one refused.
  if (session.duplicate_day || view.sameDayInBasket) return refusal('duplicate_day_booking')

  // A private session is exclusive: the first booking claims all of it.
  const hasRoom = isPublic ? session.capacity - session.total_booked >= booking.guests.length : session.total_booked === 0
  if (!hasRoom) return refusal('insufficient_capacity')

  // Checked when the credit is claimed, so last. A new pass was checked against the session already.
  if (source === 'session_pass_credit' && view.passCredit && !view.passCredit.covers_sessions.includes(session.id)) {
    return refusal('session_pass_not_valid_for_band', {
      message: session.band_id
        ? "This is a Core pass, which can't be used for Peak or holiday sessions. Choose another way to pay."
        : "This session has no time band set, so a pass can't be used. Set the session's band or choose another way to pay.",
    })
  }
  // W86b (W86a plan 2.1): a membership or pass bought in this order covers as many bookings as it has sessions.
  if (view.newCreditShort === 'membership') return refusal('insufficient_membership_credit')
  if (view.newCreditShort === 'session_pass') return refusal('insufficient_session_pass_credit')
  return null
}
