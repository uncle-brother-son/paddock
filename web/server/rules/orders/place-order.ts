// Ported from backend/paddock/createOrder.ts: the order in one transaction, T1 (W03-plan 2.1). W06
// built what needs no Stripe step: bookings (public and private, with guests, on a membership or pass
// credit or paid), add-ons on a booking (paid or on an add-on credit) and on their own, paid in cash or
// with nothing owed. W07 adds products with their stock, the delivery address and postage, session
// passes (on their own, or bought to pay for the booking in the same basket) and gift cards bought.
// W08 adds events: the places claimed, the event booking and its attendees, and the event's line
// (from shared/eventOrders.ts, writeEventBooking). W09 adds promo codes (the redemption, and the
// discount on everything it applies to), store credit and gift cards used to pay (shared/storeCredit.ts
// and createOrder's claimStoreCreditAndGiftCard), what orders.payment_method records (W03-decisions Q9)
// and the confirmed-amount rule for every method with no Stripe step (W03-plan 2.7). W10 adds the saved
// card (createOrder's stages 30 to 35, chargeSavedCard): T1 commits the order pending, collect charges
// the card (collect-saved-card.ts), then T2 (finalise-order.ts) marks it paid, or the one undo
// (undo-order.ts) removes it. W11 adds the reader (createOrder's stage 29): T1 commits the order pending
// with its pending record, then the reader's intent is made (reader-intent.ts) and the screen collects
// it; the finalise and cancel routes (reader-order.ts) finish it. W13 adds memberships (createOrder's
// stages 4, 6, 18a, 25a and 31, and finaliseReaderOrder's membership): T1 writes the membership's line (and
// on a buy-new booking its row, so the booking can draw its credit), and its pending record carries what
// the subscription needs; then on the saved card the price check, the coupon, the subscription, the charge
// and the old subscription's cancel (membership.ts), and T2. W86b: a basket with more than one booking, event or gift
// card (bought or used), or a booking on `auto`, answers NOT_BUILT until W86c (oneOfEach). W86c1: T1 writes every
// booking, gift card bought and gift card used of the basket, and a booking on `auto`; several events still answer
// NOT_BUILT until W86c2 (their money owed is the order's, pooled). W86c2 (migration 038): each event booking has its
// own money owed, so several events are placed too, and nothing answers NOT_BUILT.
import 'server-only'
import type {
  BasketEventAttendee,
  BasketLineRef,
  BasketProblem,
  BasketQuoteInput,
  BasketQuoteOutput,
  BasketSeat,
  PlaceOrderInput,
  PlaceOrderOutput,
} from '@/contracts'
import { audit } from '@/server/audit'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { bonusPerLine } from '@/server/rules/credits/addon-credits'
import { sendCardSteps } from '@/server/rules/customers/card-steps'
import { queueOrderEmails } from '@/server/rules/email/outbox'
import { addMonthsToIsoDate } from '@/server/rules/time/london-time'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { amountChangedRefusal, cashDifferenceRefusal, round2 } from './amounts'
import { GIFT_CARD_SOURCE_REMOVED_MESSAGE } from './basket-booking'
import { eventFullRefusal, inPlaceOrder } from './basket-event'
import { basketLists, basketShapeProblem, lineRef, sentAsLists, type BasketLists } from './basket-lists'
import { COLLECT_DEADLINE_MS, collectSavedCard, type ChargeAnswer, type PendingCharge } from './collect-saved-card'
import type Stripe from 'stripe'
import {
  CHARGED_WITHOUT_ORDER_MESSAGE,
  COMPENSATION_HELD_MESSAGE,
  FAILURE_MESSAGES,
  MEMBERSHIP_NO_CARD_MESSAGE,
  MEMBERSHIP_UNCONFIRMED_MESSAGE,
  NO_SAVED_CARD_MESSAGE,
  OLD_MEMBERSHIP_CANCELLED_NOTE,
  ORDER_STILL_PROCESSING_MESSAGE,
  PAID_NOT_FINISHED_MESSAGE,
  PAYMENT_UNCONFIRMED_MESSAGE,
  READER_INTENT_UNCONFIRMED_MESSAGE,
  REPLACED_UNCONFIRMED_MESSAGE,
  subscriptionWrongMessage,
} from './failure-messages'
import { finaliseOrder, MEMBERSHIP_DEFINITE, membershipPrecheck, type FinaliseOutcome } from './finalise-order'
import { generateGiftCardCode } from './gift-card-code'
import { loadBasketFacts, type BasketFacts } from './load-basket'
import { lockForOrder, type HeldLocks, type LockTargets } from './locks'
import { pence } from './collect-saved-card'
import { bookingRefusal, orderRefusal, paymentUnconfirmed, refusalDetails } from './order-refusal'
import {
  balanceToPutBack,
  CARD_COUPON_NAME,
  cancelSubscriptionChecked,
  checkMembershipPrice,
  compensateOrder,
  COMPENSATED_NOTE,
  deleteCouponQuietly,
  isPutBackReason,
  MEMBERSHIP_STRIPE_DEADLINE_MS,
  putBackSubscription,
  READER_COUPON_NAME,
  startSubscription,
  WEBSITE_COUPON_NAME,
  type MadeSubscription,
  type Taken,
} from './membership'
import { chargeDescription, giftCardRedemptions, heldBookings, type CardSnapshot, type PendingMembership, type PendingSnapshot, type ReaderSnapshot } from './pending-order'
import { priceFromFacts, storeCreditChangedMessage } from './price-basket'
import { createReaderIntent, recordReaderIntent, type PendingReader } from './reader-intent'
import { undoOrder } from './undo-order'
import { writeBookings, type BookingLinePart, type BookingsOrderPart, type BookingToWrite, type PayBy } from './write-booking'

/**
 * placeOrder runs T1: entry checks that need no database, then one transaction that locks, reads,
 * prices with priceFromFacts (the quote's own sums, so the quote and the order can't differ), checks
 * what staff confirmed, writes and records. With no Stripe step it finishes inside T1, so it is all
 * or nothing. Every refusal is thrown, so the transaction rolls back: a `return` inside it would
 * commit. A refusal Postgres itself raises (an overlapping booking, a second booking that day)
 * kills the transaction, so it is turned into its reason after the rollback.
 *
 * The order is written before the booking (W07): the booking may be paid with a pass bought in the
 * same basket, and that pass needs its order line, which needs the order. The booking's own line
 * then joins the order's other lines from the booking's statement.
 */

export interface PlaceOrderOptions {
  /** Who is placing it, for the audit rows. */
  actor: { type: 'staff' | 'customer'; id: string }
  requestId: string
  /** Whether a line's sent price counts: only with Manage pricing (W03-plan 2.9). */
  allowPriceOverrides?: boolean
  /** Makes a gift card code. Tests pass one to force a collision; the routes use the real one. */
  giftCardCode?: () => string
  /** The Stripe client, made only when a card order needs it (W10). Tests pass FakeStripe. */
  stripe?: () => StripeClient
  /**
   * When the request started (ms since the epoch): the card's charge must be answered by
   * COLLECT_DEADLINE_MS after it (W10a). The route passes its own; without one, placeOrder's start.
   */
  startedAt?: number
  /** The clock for that deadline. Date.now unless a test passes another. */
  now?: () => number
}

/** What T1 needs from outside it. W16: the dry run (and its `dryRun` flag) is gone with the shadow. */
interface PrepareMode {
  /**
   * W12: the mode of the Stripe key the order will be collected with (StripeClient.keyLivemode), written
   * on the pending record as `livemode`, so reconcile takes "Stripe has no payment for this order" as
   * "nothing was taken" only with a key of that same mode (W11 review L1). Null when no Stripe is needed.
   */
  keyLivemode: boolean | null
  /**
   * W86b: the basket was sent in list form. Only then does the answer carry the lists, and a refusal its line, so the
   * published staff app's single-field baskets are answered (and stored against their keys) exactly as before.
   */
  listForm: boolean
}

/** W86b: a problem as a single-field basket's refusal names it: without the line, as before. */
function withoutLine(problem: BasketProblem): BasketProblem {
  const rest = { ...problem }
  delete rest.line
  delete rest.available
  return rest
}

// --- Before anything is touched

/**
 * W86b (W86a plan 8), W86c1: a basket that can't be read at all (both forms of a kind, more than an order holds) is
 * refused as the quote refuses it, before anything is touched. Everything else is placed as sent, lists or single
 * fields: T1 reads the lists either way. W86c2 (migration 038): several events too, where until W86c2 they answered
 * NOT_BUILT (an event booking's money owed was its order's, so two events in one order would have shared one figure:
 * W86a plan 5.2 item 3). Each event booking has its own now.
 */
function refuseUnreadable(input: PlaceOrderInput): void {
  const shape = basketShapeProblem(input)
  if (shape) throw orderRefusal(shape)
}

/** createOrder's first checks, which need no database. */
function refuseAtEntry(input: PlaceOrderInput, listForm: boolean): void {
  if (!input.customerId) throw orderRefusal({ stage: 'validation', reason: 'customer_id_required' })
  const { bookings, giftCards, events } = basketLists(input)
  const empty =
    bookings.length === 0 &&
    (input.standaloneAddons ?? []).length === 0 &&
    (input.products ?? []).length === 0 &&
    !input.membershipPlanId &&
    !input.sessionPassTypeId &&
    giftCards.length === 0 &&
    events.length === 0
  if (empty) throw orderRefusal({ stage: 'validation', reason: 'empty_order' })
  // W89c: the website's two choices W89b priced are placed now (seat 1 a guest when the payer doesn't attend, L16; an
  // add-on credit the Worker chose, L17), where until W89c the order refused them with NOT_BUILT.
  const removed = bookings.findIndex((booking) => booking.redemptionSource === 'gift_card')
  if (removed >= 0) {
    const line = listForm ? { line: lineRef('booking', removed, bookings[removed]?.lineId) } : {}
    throw orderRefusal({ stage: 'validation', reason: 'gift_card_source_removed', message: GIFT_CARD_SOURCE_REMOVED_MESSAGE, ...line })
  }
}

// --- T1

/** Refusals that come after the cash check: they mean nothing while something else is wrong. */
const AMOUNT_REASONS = new Set(['gift_card_amount_exceeds_total', 'store_credit_amount_exceeds_total', 'payment_method_required', 'reader_nothing_to_charge'])

/**
 * The first problem, as createOrder met them: everything else, then the cash figure, then the amount
 * checks (the gift card or store credit over the total, then payment_method_required), then anything
 * else staff confirmed that has changed (W03-plan 2.7). The gift card and store credit are taken for
 * exactly what was sent, never less: an amount over what is now due is refused, not cut down.
 *
 * The card's figure (W10) is checked like every other method's: `confirmed.toCollect` is what the
 * saved card is charged, and a missing figure counts as nothing confirmed.
 */
function refuseIfNeeded(input: PlaceOrderInput, quote: BasketQuoteOutput): void {
  const [first] = quote.problems
  if (first && !AMOUNT_REASONS.has(first.reason)) throw orderRefusal(first)
  const method = input.payment?.method
  const { totals } = quote
  // W58 (Q55; W35 row 20): the store credit the confirm line named, first, so a balance that changed since the quote
  // is said as that, not as a changed card or cash figure.
  const confirmedStoreCredit = input.confirmed?.storeCredit
  if (typeof confirmedStoreCredit === 'number' && Number.isFinite(confirmedStoreCredit) && Math.round(Math.abs(confirmedStoreCredit - totals.storeCreditApplied) * 100) > 0) {
    throw orderRefusal({ stage: 'payment', reason: 'store_credit_changed', message: storeCreditChangedMessage(totals.storeCreditApplied), amountDueTotal: totals.amountDue })
  }
  const cash = cashDifferenceRefusal(method, totals.toCollect.cash, input.confirmed?.toCollect)
  if (cash) {
    throw orderRefusal({ stage: 'payment', reason: cash.reason, message: cash.message, amountDueTotal: totals.amountDue })
  }
  if (first) throw orderRefusal(first)
  const toCollect = method === 'reader' ? totals.toCollect.reader : totals.toCollect.card
  const changed = amountChangedRefusal(method, input.confirmed, { amountDue: totals.amountDue, toCollect })
  if (changed) throw orderRefusal({ stage: 'payment', reason: changed.reason, message: changed.message, amountDueTotal: totals.amountDue })
  // W13 (W03-plan 2.7): a membership's first invoice, which the saved card pays besides `toCollect`, is
  // confirmed too, the same way (a missing figure counts as nothing confirmed). On the reader the one tap is `toCollect`, which holds the first payment, and the invoice is £0.
  if (input.membershipPlanId && method !== 'reader') {
    const sent = input.confirmed?.firstInvoice
    const firstInvoice = typeof sent === 'number' && Number.isFinite(sent) ? sent : 0
    const invoiceChanged = amountChangedRefusal('card', { toCollect: firstInvoice }, { amountDue: totals.amountDue, toCollect: totals.firstInvoice })
    if (invoiceChanged) throw orderRefusal({ stage: 'payment', reason: invoiceChanged.reason, message: invoiceChanged.message, amountDueTotal: totals.amountDue })
  }
}

/**
 * What orders.payment_method records for an order with no Stripe step (W03-decisions Q9): the method
 * that took a remainder, a gift card alone, store credit alone, or `split` when a gift card shares
 * the order with store credit or with a remainder. Nothing owed records none. createOrder recorded
 * none for store credit alone, and `gift_card` for a gift card with store credit: Q9 changed both.
 */
export function recordedPaymentMethod(method: string | null | undefined, collected: number, giftCard: number, storeCredit: number): string | null {
  if (giftCard > 0) return collected > 0 || storeCredit > 0 ? 'split' : 'gift_card'
  if (collected > 0) return method ?? null
  return storeCredit > 0 ? 'store_credit' : null
}

const unpriced = (problem: string) => new Error(`The order was priced without ${problem}. Nothing was kept.`)

/** W86c1: seat 1's credit is the membership or pass bought in this order (the quote's `creditFrom` with no id). */
const fromNew = (cover: BasketSeat['creditFrom'] | undefined, kind: 'membership' | 'session_pass'): boolean => cover?.kind === kind && cover.id === null

/**
 * W86c1: whether a booking draws on the membership bought in this order: named by staff, or chosen for an `auto` one.
 * W89d (WQ141): or an `auto` add-on the Worker gave the new yearly membership's add-on credit (price-basket.ts: such a
 * line is answered on the credit with no membership named). Staff never send `auto`, so a staff order is as before.
 * Exported for the website's T1 (website-order.ts), which writes the same row.
 */
export function onNewMembership(lists: BasketLists, quote: BasketQuoteOutput): boolean {
  return lists.bookings.some(
    (booking, i) =>
      booking.redemptionSource === 'buy_new_membership' ||
      (booking.redemptionSource === 'auto' && fromNew(quote.bookings[i]?.seats[0]?.creditFrom, 'membership')) ||
      (booking.addons ?? []).some((sent, k) => {
        const quoted = quote.bookings[i]?.addons[k]
        return sent.redemptionSource === 'auto' && quoted?.redemptionSource === 'membership_credit' && !quoted.membershipId
      })
  )
}

/** W86c1: the promo key of the booking line at `index` (price-basket.ts: the first keeps today's). */
const bookingLineKey = (index: number): string => (index === 0 ? 'booking' : `booking:${index}`)

/**
 * Each booking as writeBookings takes it, written from its own quote (`quote.bookings[i]`) and facts
 * (`facts.sessions[i]`), never by kind. `newPassId` is the pass this order has just written: on a buy-new pass booking
 * (or an `auto` one the quote put on it), seat 1 takes its session from it, through the same guarded claim as a pass
 * the customer already had. `ids` are the ids T1 gave the bookings (the pending record names them). A refusal names the
 * booking's line when the basket came as lists (`listForm`).
 */
export function bookingsToWrite(
  input: PlaceOrderInput,
  lists: BasketLists,
  facts: BasketFacts,
  quote: BasketQuoteOutput,
  locks: HeldLocks,
  newPassId: string | null,
  newMembership: { id: string; creditPeriodId: string | null } | null,
  ids: readonly string[],
  listForm: boolean,
  /**
   * W89c (W89a plan L14): the website's account holder ticked the Health & Safety waiver at checkout: its version (the
   * info page's Last updated date, WQ157), recorded on their own seat (method `checkout`). Null or missing: none, as
   * every staff booking.
   */
  holderWaiverVersion: string | null = null
): BookingToWrite[] {
  return lists.bookings.map((booking, index) => {
    const quoted = quote.bookings[index]
    const session = facts.sessions[index] ?? null
    // W86c1a (W86c1 review S3): each by its place in the basket, so each must be this line's own session, as
    // eventsToWrite checks each event (a quote or facts sorted another way would put one booking's prices on another).
    if (!quoted || quoted.leftOut || !session?.booking_type || quoted.sessionId !== booking.sessionId || session.id !== booking.sessionId) {
      throw unpriced(`booking ${index + 1}`)
    }
    const line = listForm ? lineRef('booking', index, booking.lineId) : undefined
    const seat1: PayBy = quoted.seats[0]?.payBy ?? 'paid'
    const cover = quoted.seats[0]?.creditFrom
    const isPublic = session.booking_type === 'public'
    const seatPrices = session.seats ?? []
    if (isPublic && seatPrices.length !== booking.guests.length) throw unpriced('a price for every seat')
    const source = booking.redemptionSource

    // The period T1 locked is the one this credit spends from. No period means no credit, which the
    // facts have already refused. W13: on a buy-new membership booking, the period of the membership this
    // order has just written (allocated in T1, so nobody else can see it yet). W86c1: an `auto` booking spends from the
    // membership the quote chose: the customer's own (its period locked before the facts were read) or the new one.
    const buysNewMembership = source === 'buy_new_membership' || (source === 'auto' && fromNew(cover, 'membership'))
    if (buysNewMembership && !newMembership) throw unpriced('the membership the booking is paid with')
    const ownMembershipId = source === 'membership_credit' ? (booking.membershipId ?? null) : source === 'auto' && cover?.kind === 'membership' ? cover.id : null
    const ownPeriod = locks.creditPeriods.find((period) => period.membershipId === ownMembershipId)?.id ?? null
    const creditPeriodId = seat1 === 'membership_credit' ? (buysNewMembership ? (newMembership?.creditPeriodId ?? null) : ownPeriod) : null
    if (seat1 === 'membership_credit' && !creditPeriodId) throw bookingRefusal('insufficient_membership_credit', undefined, line)

    const buysNewPass = source === 'buy_new_session_pass' || (source === 'auto' && fromNew(cover, 'session_pass'))
    if (buysNewPass && !newPassId) throw unpriced('the pass the booking is paid with')
    const passId = buysNewPass
      ? newPassId
      : source === 'session_pass_credit'
        ? (booking.sessionPassId ?? null)
        : source === 'auto' && cover?.kind === 'session_pass'
          ? cover.id
          : null
    // W89c (backend log 1, W89a plan L16): the payer not attending: seat 1 is a guest like the others (no date of birth,
    // covered by the 18+ tick, which the rule asked for even for one person), and nobody signs a waiver here.
    const attends = booking.accountHolderAttending !== false

    return {
      id: ids[index] as string,
      sessionId: booking.sessionId,
      customerId: input.customerId as string,
      bookingType: session.booking_type,
      // createOrder took the promo's share off price_paid once createBooking had written it (W09).
      pricePaid: round2(quoted.price - quoted.discount),
      redemptionSource: quoted.redemptionSource,
      redeemedMembershipId: quoted.redemptionSource === 'membership_credit' ? (buysNewMembership ? (newMembership?.id ?? null) : ownMembershipId) : null,
      redeemedSessionPassId: passId,
      creditPeriodId,
      passToClaim: seat1 === 'session_pass_credit' ? passId : null,
      bandId: session.band_id,
      specialRequests: quoted.specialRequests,
      ...(attends ? {} : { holderAway: true }),
      seats: booking.guests.map((guest, i) => ({
        guestType: i === 0 && attends ? 'account_holder' : 'additional_guest',
        name: (guest.name ?? '').trim(),
        email: guest.email?.trim() || null,
        dateOfBirth: i === 0 && attends ? guest.dateOfBirth ?? null : null,
        waiverVersion: i === 0 && attends ? holderWaiverVersion : null,
        // W13: seat 1 of a buy-new membership booking at the new plan's terms (createBooking quoted it once
        // the membership existed: a Peak seat a Core plan doesn't cover is paid at the member price).
        unitPrice: isPublic ? (i === 0 && buysNewMembership && typeof quoted.seats[0]?.unitPrice === 'number' ? quoted.seats[0].unitPrice.toFixed(2) : (seatPrices[i]?.unit_price ?? null)) : null,
        // And each seat's share off its unit_price (W09). A private booking's share is on its price alone.
        discount: quoted.seats[i]?.discount ?? 0,
        payBy: i === 0 ? seat1 : 'paid',
      })),
      ...(line ? { line } : {}),
    }
  })
}

/**
 * The order and everything in it that doesn't need the booking, in one statement: the gift card
 * bought, the order (with its delivery address), the event's places claimed with its booking and an
 * attendee row per place (W08), its lines, the stock claimed with a ledger row per product line, the
 * session pass bought, and the delivery address saved to the customer.
 *
 * The gift card's code must be new. Its INSERT skips a code already taken (ON CONFLICT DO NOTHING:
 * a failed statement would poison the transaction, W03-plan 2.4 item 3), and every other write here
 * waits on `go`, so a collision writes nothing at all and the statement is simply run again with a
 * new code, as createOrder retried its INSERT. W86c1: every gift card bought, each with its own code (a clash on any
 * runs the whole statement again with new codes for all), and each gift card line finds its own card by its code;
 * each event line, and each attendee, its own event booking by its event.
 *
 * The variants are locked already (locks.ts), so each stock claim is one guarded UPDATE per variant,
 * for the whole quantity the basket takes of it. A pass row is only written joined to its own line,
 * and the line count is checked, so neither can be kept without the other (checklist B3). Lines and
 * ledger rows get created_at from the clock, a millisecond apart, in the order createOrder wrote
 * them; the clock is returned so the booking's line can take its place among them.
 *
 * The event is locked too, so its places are claimed with claim_event_places's own guarded UPDATE
 * (on sale, not cancelled, room for every place), as one statement here rather than the function: a
 * function called from a CTE only runs if the CTE is read. Its booking is written only from the
 * claim, its attendees only from its booking, and its line points at it, so a claim that finds no
 * room writes none of them and T1 refuses with event_full. Attendees get created_at from the clock,
 * in place order, as createOrder wrote them one statement each.
 *
 * W09 adds what pays and what discounts, each waiting on `go` like the rest:
 * - the promo code's redemption, written only with the order, for the discount the order records
 *   (the code is locked, and its uses counted afresh, before the facts were read);
 * - the store credit, claimed with store_credit_apply's own guard (the balance after, rounded to the
 *   penny, can't go below nothing) in the one UPDATE of the customer that also saves the delivery
 *   address: one statement can't update a row twice. Its ledger row is written only from the claim,
 *   with the old note;
 * - the gift card used to pay, claimed with createOrder's guarded UPDATE (enough left, not voided, not
 *   expired on today's London date) and marked redeemed when it is used up, as createOrder did, with
 *   its redemption row written only from the claim. The card bought in the same basket can't be the
 *   one claimed: it doesn't exist when the facts are read, and this statement can't see its own insert.
 *
 * W10: an order with a card to charge ($19 is its snapshot) is written `pending` with the snapshot in
 * reader_payment, stamped with the transaction's time, and its event booking `pending` (W8-5), as
 * createOrder's reader path did; T2 marks both paid and confirmed. Its claims are made here all the
 * same, so they are held while the card is charged. Its delivery address isn't saved to the customer
 * here: T2 saves it once the card is paid, as createOrder did after the charge (writeOrder).
 */
const ORDER_SQL = `
WITH clock AS (SELECT clock_timestamp() AS at),
card AS (
  INSERT INTO gift_cards
    (code, type, original_value, remaining_balance, purchaser_id, recipient_name, recipient_email, gift_message,
     origin, issue_date, expiry_date, fulfillment_method)
  SELECT g.code, 'monetary', g.amount, g.amount, $1::uuid, g.recipient_name, g.recipient_email, g.gift_message,
         'customer_purchase', g.issue_date, g.expiry_date, g.fulfillment_method
  FROM jsonb_to_recordset($2::jsonb)
    AS g(code text, amount numeric, recipient_name text, recipient_email text, gift_message text, issue_date date,
         expiry_date date, fulfillment_method text)
  ON CONFLICT (code) DO NOTHING
  RETURNING id, code
),
go AS (SELECT (SELECT count(*) FROM card) = jsonb_array_length($2::jsonb) AS ok),
o AS (
  INSERT INTO orders (customer_id, order_total, payment_status, order_source, shipping_address, promo_code, discount_amount, payment_method, reader_payment)
  SELECT $1::uuid, $3::numeric, CASE WHEN $19::jsonb IS NULL THEN 'paid' ELSE 'pending' END, $21::text, $4::jsonb, $13::text,
         $14::numeric, $5::text, $19::jsonb || jsonb_build_object('created_at', now())
  FROM go
  WHERE go.ok
  RETURNING id, order_number
),
promo_redemption AS (
  INSERT INTO promo_code_redemptions (promo_code_id, order_id, customer_id, discount_amount)
  SELECT $15::uuid, o.id, $1::uuid, $14::numeric
  FROM o
  WHERE $15::uuid IS NOT NULL
  RETURNING id
),
places AS (
  UPDATE events e
  SET places_booked = e.places_booked + x.places, updated_at = now()
  FROM jsonb_to_recordset($11::jsonb) AS x(event_id uuid, places int)
  WHERE e.id = x.event_id AND e.active AND e.cancelled_at IS NULL AND e.places_booked + x.places <= e.capacity AND (SELECT ok FROM go)
  RETURNING e.id
),
event_booking AS (
  INSERT INTO event_bookings
    (event_id, customer_id, places, status, account_holder_attending, price_paid, created_by_staff_id, guests_over_18_confirmed_at)
  SELECT x.event_id, $1::uuid, x.places, CASE WHEN $19::jsonb IS NULL THEN 'confirmed' ELSE 'pending' END,
         x.account_holder_attending, x.price_paid, x.created_by_staff_id,
         CASE WHEN x.has_guests THEN now() END
  FROM places
  JOIN jsonb_to_recordset($11::jsonb)
    AS x(event_id uuid, places int, account_holder_attending boolean, price_paid numeric, created_by_staff_id uuid, has_guests boolean)
    ON x.event_id = places.id
  RETURNING id, event_id
),
attendees AS (
  INSERT INTO event_attendees
    (event_booking_id, attendee_type, name, email, date_of_birth, unit_price, price_level, created_at,
     waiver_accepted, waiver_version, waiver_accepted_at, waiver_method,
     event_waiver_accepted, event_waiver_version, event_waiver_accepted_at, event_waiver_method)
  SELECT event_booking.id, a.attendee_type, a.name, a.email, a.date_of_birth, a.unit_price, a.price_level,
         clock.at + a.position * interval '1 millisecond',
         w.waiver_version IS NOT NULL, w.waiver_version, CASE WHEN w.waiver_version IS NOT NULL THEN now() END,
         CASE WHEN w.waiver_version IS NOT NULL THEN 'checkout' END,
         w.event_waiver, CASE WHEN w.event_waiver THEN ev.extra_waiver_version END, CASE WHEN w.event_waiver THEN now() END,
         CASE WHEN w.event_waiver THEN 'checkout' END
  FROM event_booking
  CROSS JOIN clock
  JOIN events ev ON ev.id = event_booking.event_id
  JOIN jsonb_to_recordset($12::jsonb)
    AS a(event_id uuid, position int, attendee_type text, name text, email text, date_of_birth date, unit_price numeric, price_level text,
         waiver_version text, event_waiver boolean)
    ON a.event_id = event_booking.event_id
  -- W89c (W89a plan L14): the event's own waiver is recorded at checkout only when it has one, at the version staff check
  -- it against (events.extra_waiver_version, the Sanity text's fingerprint), as the desk's check-in records it.
  -- W90d4 (WQ178): and the Sauna & Cold Plunge Disclaimer (waiver_version) only on an event that asks for it
  -- (events.needs_disclaimer): ticked for a session in the same order, it is recorded on the session's place alone.
  CROSS JOIN LATERAL (SELECT a.event_waiver IS TRUE AND ev.has_extra_waiver AND ev.extra_waiver_version IS NOT NULL AS event_waiver,
                             CASE WHEN ev.needs_disclaimer THEN a.waiver_version END AS waiver_version) w
  RETURNING id
),
lines AS (
  INSERT INTO order_line_items
    (order_id, item_type, quantity, unit_price, line_total, addon_id, product_variant_id, session_pass_type_id, gift_card_id,
     event_booking_id, membership_plan_id, fulfillment_status, system_unit_price, price_override_reason, discount_amount, created_at)
  SELECT o.id, l.item_type, l.quantity, l.unit_price, l.line_total, l.addon_id, l.product_variant_id, l.session_pass_type_id,
         CASE WHEN l.item_type = 'gift_card' THEN (SELECT card.id FROM card WHERE card.code = l.gift_card_code) END,
         CASE WHEN l.item_type = 'event' THEN (SELECT event_booking.id FROM event_booking WHERE event_booking.event_id = l.event_id) END,
         l.membership_plan_id, l.fulfillment_status, l.system_unit_price, l.price_override_reason, l.discount_amount,
         clock.at + l.position * interval '1 millisecond'
  FROM o
  CROSS JOIN clock
  CROSS JOIN jsonb_to_recordset($6::jsonb)
    AS l(position int, item_type text, quantity int, unit_price numeric, line_total numeric, addon_id uuid, product_variant_id uuid,
         session_pass_type_id uuid, membership_plan_id uuid, fulfillment_status text, system_unit_price numeric, price_override_reason text,
         discount_amount numeric, gift_card_code text, event_id uuid)
  RETURNING id, item_type, session_pass_type_id, membership_plan_id, gift_card_id, event_booking_id
),
stock AS (
  UPDATE product_variants v
  SET stock_quantity = v.stock_quantity - x.quantity, updated_at = now()
  FROM jsonb_to_recordset($7::jsonb) AS x(variant_id uuid, quantity int)
  WHERE v.id = x.variant_id AND v.stock_quantity >= x.quantity AND (SELECT ok FROM go)
  RETURNING v.id
),
ledger AS (
  INSERT INTO stock_adjustments (variant_id, change_amount, reason, staff_id, created_at)
  SELECT a.variant_id, -a.quantity, 'Sale (Order #' || o.id || ')', NULL, clock.at + a.position * interval '1 millisecond'
  FROM o
  CROSS JOIN clock
  CROSS JOIN jsonb_to_recordset($8::jsonb) AS a(position int, variant_id uuid, quantity int)
  RETURNING id
),
passes AS (
  INSERT INTO customer_session_passes (customer_id, pass_type_id, purchase_date, sessions_remaining, expiry_date, order_line_item_id)
  SELECT $1::uuid, p.pass_type_id, p.purchase_date, p.sessions_remaining, p.expiry_date, lines.id
  FROM lines
  JOIN jsonb_to_recordset($9::jsonb) AS p(pass_type_id uuid, purchase_date date, sessions_remaining int, expiry_date date)
    ON lines.item_type = 'session_pass' AND lines.session_pass_type_id = p.pass_type_id
  RETURNING id
),
bought_membership AS (
  INSERT INTO customer_memberships
    (id, customer_id, plan_id, start_date, next_renewal_date, addon_credits_remaining, subscription_status, stripe_subscription_id,
     order_line_item_id, billing_frequency, is_herd)
  SELECT m.id, $1::uuid, m.plan_id, m.start_date, m.next_renewal_date, m.addons_included, 'active', NULL, lines.id, m.billing_frequency,
         m.billing_frequency = 'yearly'
  FROM lines
  JOIN jsonb_to_recordset($20::jsonb)
    AS m(id uuid, plan_id uuid, start_date date, next_renewal_date date, addons_included int, billing_frequency text)
    ON lines.item_type = 'membership' AND lines.membership_plan_id = m.plan_id
  RETURNING id
),
customer AS (
  UPDATE customers c
  SET address_line1 = CASE WHEN x.address IS NULL THEN c.address_line1 ELSE x.address->>'line1' END,
      address_line2 = CASE WHEN x.address IS NULL THEN c.address_line2 ELSE x.address->>'line2' END,
      city = CASE WHEN x.address IS NULL THEN c.city ELSE x.address->>'city' END,
      postcode = CASE WHEN x.address IS NULL THEN c.postcode ELSE x.address->>'postcode' END,
      country = CASE WHEN x.address IS NULL THEN c.country ELSE x.address->>'country' END,
      store_credit_balance = round(c.store_credit_balance - x.credit, 2),
      updated_at = now()
  FROM jsonb_to_recordset($10::jsonb) AS x(address jsonb, credit numeric)
  WHERE c.id = $1::uuid AND (SELECT ok FROM go) AND (x.credit = 0 OR round(c.store_credit_balance - x.credit, 2) >= 0)
  RETURNING c.store_credit_balance AS balance_after, x.address IS NOT NULL AS address_saved, x.credit
),
credit_row AS (
  INSERT INTO store_credit_transactions (customer_id, amount, balance_after, reason, order_id, staff_id, note)
  SELECT $1::uuid, round(-customer.credit, 2), customer.balance_after, 'redemption', o.id, $16::uuid, $17::text
  FROM customer
  CROSS JOIN o
  WHERE customer.credit > 0
  RETURNING id
),
gift_card_claim AS (
  UPDATE gift_cards g
  SET remaining_balance = g.remaining_balance - x.amount,
      redeemed_at = CASE WHEN g.redeemed_at IS NULL AND round(g.remaining_balance - x.amount, 2) <= 0 THEN now() ELSE g.redeemed_at END,
      updated_at = now()
  FROM jsonb_to_recordset($18::jsonb) AS x(gift_card_id uuid, amount numeric)
  WHERE g.id = x.gift_card_id AND g.remaining_balance >= x.amount AND g.voided IS NOT TRUE
    AND g.expiry_date >= (now() AT TIME ZONE 'Europe/London')::date AND (SELECT ok FROM go)
  RETURNING g.id, x.amount
),
gift_card_redemption AS (
  INSERT INTO gift_card_redemptions (gift_card_id, order_id, amount_used, redeemed_at)
  SELECT gift_card_claim.id, o.id, gift_card_claim.amount, now()
  FROM gift_card_claim
  CROSS JOIN o
  RETURNING id
)
SELECT (SELECT id FROM o) AS order_id,
       (SELECT order_number FROM o) AS order_number,
       (SELECT at::text FROM clock) AS lines_at,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'code', code)), '[]'::jsonb) FROM card) AS gift_cards,
       (SELECT id FROM passes) AS session_pass_id,
       (SELECT count(*)::int FROM lines) AS lines_written,
       (SELECT count(*)::int FROM lines WHERE item_type = 'gift_card' AND gift_card_id IS NOT NULL) AS gift_card_lines_joined,
       (SELECT count(*)::int FROM lines WHERE item_type = 'event' AND event_booking_id IS NOT NULL) AS event_lines_joined,
       (SELECT COALESCE(array_agg(id), '{}') FROM stock) AS variants_claimed,
       (SELECT count(*)::int FROM ledger) AS ledger_written,
       (SELECT count(*)::int FROM passes) AS passes_written,
       (SELECT count(*)::int FROM bought_membership) AS memberships_written,
       (SELECT count(*)::int FROM customer WHERE address_saved) AS addresses_saved,
       (SELECT COALESCE(array_agg(id), '{}') FROM places) AS events_claimed,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'event_id', event_id)), '[]'::jsonb) FROM event_booking) AS event_bookings,
       (SELECT count(*)::int FROM attendees) AS attendees_written,
       (SELECT count(*)::int FROM promo_redemption) AS promo_redemptions_written,
       (SELECT count(*)::int FROM customer WHERE credit > 0) AS store_credit_claimed,
       (SELECT count(*)::int FROM credit_row) AS store_credit_rows_written,
       (SELECT bool_or(round(c.store_credit_balance - x.credit, 2) < 0)
        FROM customers c CROSS JOIN jsonb_to_recordset($10::jsonb) AS x(address jsonb, credit numeric)
        WHERE c.id = $1::uuid) AS store_credit_short,
       (SELECT COALESCE(array_agg(id), '{}') FROM gift_card_claim) AS gift_cards_claimed,
       (SELECT count(*)::int FROM gift_card_redemption) AS gift_card_redemptions_written`

interface OrderWritten {
  /** Null when a gift card's code was taken: nothing was written. */
  order_id: string | null
  /** W89c (WQ133): the order's number (orders.order_number, a bigint: text or a number by driver). */
  order_number: string | number | null
  lines_at: string
  /** W86c1: every gift card bought, with its code (in no particular order: matched to the basket by code). */
  gift_cards: Array<{ id: string; code: string }>
  session_pass_id: string | null
  lines_written: number
  /** W86c1: the gift card and event lines that found their own card and event booking. */
  gift_card_lines_joined: number
  event_lines_joined: number
  variants_claimed: string[]
  ledger_written: number
  passes_written: number
  memberships_written: number
  addresses_saved: number
  /** W86c1: the events whose places were claimed. */
  events_claimed: string[]
  event_bookings: Array<{ id: string; event_id: string }>
  attendees_written: number
  promo_redemptions_written: number
  store_credit_claimed: number
  store_credit_rows_written: number
  /** Whether the balance before this statement was short of the store credit claimed (W09). */
  store_credit_short: boolean | null
  /** W86c1: the gift cards used to pay whose claim held. */
  gift_cards_claimed: string[]
  gift_card_redemptions_written: number
}

/** createOrder's note on the store credit it took at checkout (claimStoreCreditAndGiftCard). */
export const STORE_CREDIT_NOTE = 'Store credit redeemed at checkout.'

/** As createOrder: five codes, then gift_card_code_exhausted. */
export const GIFT_CARD_CODE_TRIES = 5

/** W86c1a (M1): the cards an attempt whose code clashed wrote (`$1`: the ids its statement answered). */
const REMOVE_ATTEMPT_CARDS_SQL = 'DELETE FROM gift_cards WHERE id = ANY($1::uuid[]) RETURNING id'

/** The line kinds the order statement writes. A booking's line is the booking statement's. */
const ORDER_LINE_KINDS = new Set(['event', 'addon', 'product', 'membership', 'session_pass', 'gift_card', 'postage'])

/**
 * W13: the membership a buy-new booking needs in the same order (createOrder's buy-new flow: the row first,
 * then the booking drawing its credit). Its id is made here, so the pending record can name it. It is
 * written active with no subscription (as createOrder's reader branch wrote it); T2 patches it.
 */
export type BoughtMembership = {
  id: string
  plan_id: string
  start_date: string
  next_renewal_date: string
  addons_included: number
  billing_frequency: 'monthly' | 'yearly'
}

export interface OrderToWrite {
  orderId: string
  /** W89c (WQ133): the order's number, as migration 039 gave it. */
  orderNumber: number
  /** What orders.payment_method recorded (W03-decisions Q9). */
  paymentMethod: string | null
  linesAt: string
  /** W86c1: every gift card bought, in basket order. */
  giftCards: Array<{ id: string; code: string }>
  sessionPassId: string | null
  /** W86c1: every event booking, in basket order. */
  eventBookingIds: string[]
}

/**
 * Each event's booking and an attendee row per place, as writeEventBooking wrote them: at the quote's
 * prices less each place's promo share, the account holder (when attending) first, names and emails
 * trimmed, and a date of birth for the account holder only (guests are covered by the 18+ tick). W86c1: from each
 * event's own quote (`quote.events[j]`); each attendee names its event, so it joins its own event booking, and their
 * times count on across the events, so no two tie.
 */
function eventsToWrite(
  lists: BasketLists,
  quote: BasketQuoteOutput,
  options: PlaceOrderOptions,
  holderWaivers: HolderWaivers | null
): { events: Array<Record<string, unknown>>; attendees: Array<Record<string, unknown>> } {
  let position = 0
  const written = lists.events.map((event, j) => {
    const quoted = quote.events[j]
    if (!quoted || quoted.leftOut || quoted.eventId !== event.eventId) throw unpriced(`event ${j + 1}`)
    const inOrder = inPlaceOrder(event.attendees)
    if (inOrder.length !== quoted.places.length) throw unpriced('a place for every attendee')
    return {
      event: {
        event_id: quoted.eventId,
        places: quoted.places.length,
        account_holder_attending: event.accountHolderAttending === true,
        price_paid: Math.max(0, round2(quoted.listTotal - quoted.discount)),
        created_by_staff_id: options.actor.type === 'staff' ? options.actor.id : null,
        has_guests: event.attendees.some((attendee) => attendee.isAccountHolder !== true),
      },
      attendees: quoted.places.map((place, i) => {
        const attendee = inOrder[i] as BasketEventAttendee
        position += 1
        // W89c (W89a plan L14): the website's account holder's own waivers, ticked at checkout, on their own place.
        const holder = place.attendeeType === 'account_holder'
        return {
          event_id: quoted.eventId,
          position,
          attendee_type: place.attendeeType,
          name: (attendee.name ?? '').trim(),
          email: attendee.email?.trim() || null,
          date_of_birth: holder ? attendee.dateOfBirth ?? null : null,
          unit_price: Math.max(0, round2(place.unitPrice - place.discount)),
          price_level: place.priceLevel,
          waiver_version: holder ? (holderWaivers?.safety ?? null) : null,
          event_waiver: holder && holderWaivers?.eventWaiver === true,
        }
      }),
    }
  })
  return { events: written.map((one) => one.event), attendees: written.flatMap((one) => one.attendees) }
}

/**
 * W89c (W89a plan L14): the website's account holder's own waivers at checkout, for each event they attend: the Health &
 * Safety version (the info page's Last updated date, WQ157), and whether they ticked the event's own waiver.
 */
export interface HolderWaivers {
  safety: string | null
  eventWaiver: boolean
}

/** W89c: what only a website order writes differently: where it came from (`online`), and the holder's waivers. */
export interface WebsiteWrites {
  orderSource: 'online'
  holderWaivers: HolderWaivers
}

/**
 * The order statement, run again with a new code while the gift card's code was taken. `snapshot` is
 * the pending record of an order with a card still to charge (W10), null for one finished in T1.
 */
export async function writeOrder(
  tx: Tx,
  input: PlaceOrderInput,
  lists: BasketLists,
  facts: BasketFacts,
  quote: BasketQuoteOutput,
  locks: HeldLocks,
  options: PlaceOrderOptions,
  snapshot: PendingSnapshot | null,
  boughtMembership: BoughtMembership | null,
  listForm: boolean,
  website: WebsiteWrites | null = null
): Promise<OrderToWrite> {
  const customerId = input.customerId as string
  const products = input.products ?? []
  const { totals, promo } = quote
  // The amounts exactly as sent, as createOrder claimed them: the checks have passed, so each is over
  // nothing and within its balance and the total. store_credit_apply rounded the balance after, so
  // the claim below does too. W86c1 (WQ115): every gift card used to pay, each for its own amount.
  const giftCardsPaying = lists.giftCardsUsed
  const giftCardPaid = round2(giftCardsPaying.reduce((sum, card) => sum + card.amount, 0))
  // A refusal's line, only for a basket sent as lists (W86b: a single-field basket's answer is unchanged).
  const onLine = (line: BasketLineRef): { line?: BasketLineRef } => (listForm ? { line } : {})
  // W58 (Q55): the quote's figure, which is the amount sent when one is sent (the checks refuse any other), and the
  // Worker's own when staff (or the website) sent the choice instead. Never the sent field alone: with the choice
  // ticked it is missing, and the order would take nothing for what the quote said store credit paid.
  const storeCredit = totals.storeCreditApplied
  // What the card or the cash takes is the same remainder (price-basket.ts); recorded now, also on a
  // pending card order, so T2 only marks it paid. createOrder recorded 'card' or 'split' the same way.
  // W11: a reader order records none until T2, as createOrder's reader branch left it pending
  // (finaliseReaderOrder wrote the method), so the pending order is the old one's, field for field.
  // W13: on the card, a membership's first invoice is the card's too (createOrder recorded 'card' for any
  // subscription; Q9's table now decides, with the first invoice counted as taken by the card).
  const firstInvoice = snapshot?.method === 'card' ? (snapshot.membership?.first_invoice ?? 0) : 0
  // W89c: a website order waiting for its payment records none either: T2 records `card` or `split` (W89a plan L1).
  // W89d (W89a plan L10): one with nothing to take by card (a membership whose card is only saved, by a SetupIntent) is
  // recorded here as any order with nothing owed (Q9's table: the gift card, the store credit, `split` or none), and T2
  // leaves it (methodAtFinalise): no card payment is ever recorded for it.
  const awaitsWebsiteCard = snapshot?.method === 'website' && pence(snapshot.expected_amount) > 0
  const paymentMethod =
    snapshot?.method === 'reader' || awaitsWebsiteCard
      ? null
      : recordedPaymentMethod(snapshot?.method ?? input.payment?.method, totals.toCollect.cash + firstInvoice, giftCardPaid, storeCredit)

  // W86c1: the gift card line at basket place k (its promo key, price-basket.ts: the first keeps today's).
  const giftCardKey = (k: number): string => (k === 0 ? 'gift_card' : `gift_card:${k}`)
  // W86c1: each gift card line names its own card's code, and each event line its event, so each joins its own row
  // (never a single `(SELECT id FROM card)`, which can only hold one).
  const linesFor = (codes: readonly string[]) =>
    quote.lines.flatMap((line, i) => {
      if (line.kind === 'booking') return []
      if (!ORDER_LINE_KINDS.has(line.kind)) throw unpriced(`a ${line.kind} line, which T1 doesn't write yet`)
      const card = line.kind === 'gift_card' ? lists.giftCards.findIndex((_, k) => giftCardKey(k) === line.key) : -1
      if (line.kind === 'gift_card' && codes[card] === undefined) throw unpriced(`a code for the gift card line ${line.key}`)
      return [
        {
          position: i + 1,
          item_type: line.kind,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          line_total: line.lineTotal,
          addon_id: line.kind === 'addon' ? line.itemId : null,
          product_variant_id: line.kind === 'product' ? line.itemId : null,
          session_pass_type_id: line.kind === 'session_pass' ? line.itemId : null,
          membership_plan_id: line.kind === 'membership' ? line.itemId : null,
          fulfillment_status: line.kind === 'product' ? 'pending' : null,
          system_unit_price: line.systemUnitPrice,
          price_override_reason: line.priceOverrideReason,
          discount_amount: line.discount,
          gift_card_code: line.kind === 'gift_card' ? (codes[card] ?? null) : null,
          event_id: line.kind === 'event' ? line.itemId : null,
        },
      ]
    })

  // One claim per variant, for all the basket takes of it; one ledger row per line, as createOrder wrote.
  const byVariant = new Map<string, number>()
  for (const line of products) byVariant.set(line.productVariantId, (byVariant.get(line.productVariantId) ?? 0) + line.quantity)
  const claims = [...byVariant].map(([variant_id, quantity]) => ({ variant_id, quantity }))
  const ledger = products.map((line, i) => ({ position: i + 1, variant_id: line.productVariantId, quantity: line.quantity }))

  // London dates: bought today in London, valid through the same date N months on.
  const today = facts.today
  const passLine = quote.lines.find((line) => line.kind === 'session_pass')
  const passType = facts.pass_type
  if (passLine && passType?.id !== passLine.itemId) throw unpriced('the pass type it sells')
  const passes = passLine && passType
    ? [{ pass_type_id: passType.id, purchase_date: today, sessions_remaining: passType.sessions_included ?? 0, expiry_date: addMonthsToIsoDate(today, passType.expiry_months ?? 12) }]
    : []

  // W86c1: every gift card bought, each from its own line (its amount) and its own preset or type (its months).
  const giftCardLines = lists.giftCards.map((_, k) => quote.lines.find((line) => line.kind === 'gift_card' && line.key === giftCardKey(k)))
  if (quote.lines.filter((line) => line.kind === 'gift_card').length !== lists.giftCards.length || giftCardLines.some((line) => !line)) {
    throw unpriced('a line for every gift card it sells')
  }
  const newCode = options.giftCardCode ?? generateGiftCardCode
  const giftCards = (): Array<Record<string, unknown> & { code: string }> =>
    lists.giftCards.map((giftCard, k) => {
      const months =
        (giftCard.giftCardPresetId
          ? facts.gift_card_presets.find((row) => row.id === giftCard.giftCardPresetId)?.expiry_months
          : facts.gift_card_types.find((row) => row.id === giftCard.giftCardTypeId)?.expiry_months) ?? 12
      return {
        code: newCode(),
        amount: giftCardLines[k]?.unitPrice ?? 0,
        recipient_name: giftCard.recipientName ?? null,
        recipient_email: giftCard.recipientEmail ?? null,
        gift_message: giftCard.giftMessage ?? null,
        issue_date: today,
        expiry_date: addMonthsToIsoDate(today, months),
        fulfillment_method: giftCard.fulfillmentMethod,
      }
    })

  const delivery = quote.delivery
  // With a card still to charge, T2 saves it (the snapshot says so): a refused card changes nothing about the customer.
  const savedAddress = delivery?.saveToCustomer && !snapshot ? delivery.address : null
  const { events, attendees } = eventsToWrite(lists, quote, options, website?.holderWaivers ?? null)

  // W09: the promo's use, the store credit (with the address, in the customer's one UPDATE) and the gift cards used to pay.
  if (promo && !locks.promoCodeId) throw unpriced('the promo code it locked')
  const customerChange = savedAddress || storeCredit > 0 ? [{ address: savedAddress, credit: storeCredit }] : []
  const giftCardRedeemed = giftCardsPaying.map((card) => ({ gift_card_id: card.giftCardId, amount: card.amount }))
  // Who took the store credit, on its ledger row, as createOrder's acting staff member. Only bound when some is taken.
  const staffId = storeCredit > 0 && options.actor.type === 'staff' ? options.actor.id : null

  for (let attempt = 1; ; attempt += 1) {
    const cards = giftCards()
    const lines = linesFor(cards.map((card) => card.code))
    const written = (
      await tx.query<OrderWritten>(ORDER_SQL, [
        customerId,
        cards,
        totals.orderTotal,
        delivery?.address ?? null,
        paymentMethod,
        lines,
        claims,
        ledger,
        passes,
        customerChange,
        events,
        attendees,
        promo?.code ?? null,
        promo?.discountTotal ?? 0,
        promo ? locks.promoCodeId : null,
        staffId,
        STORE_CREDIT_NOTE,
        giftCardRedeemed,
        snapshot,
        boughtMembership ? [boughtMembership] : [],
        // W89c: `online` for the website's (W89a plan 3.1 step 3), as the staff app's always were `staff_created`.
        website?.orderSource ?? 'staff_created',
      ])
    )[0] as OrderWritten
    if (!written.order_id) {
      if (cards.length === 0) throw new Error('The order was not written.')
      // W86c1a (W86c1 review M1): ON CONFLICT skips only the card whose code was taken. The cards beside it in this
      // attempt were written all the same (the card statement doesn't wait on `go`), and nothing else was. They are
      // exactly the rows the statement answered, so only they go, before the next attempt writes its own.
      const strays = written.gift_cards.map((card) => card.id)
      if (strays.length > 0) {
        const removed = await tx.query(REMOVE_ATTEMPT_CARDS_SQL, [strays])
        if (removed.length !== strays.length) throw new Error(`The gift cards of a code that clashed were not removed: ${removed.length} of ${strays.length}.`)
      }
      if (attempt < GIFT_CARD_CODE_TRIES) continue
      throw orderRefusal({ stage: 'gift_card', reason: 'gift_card_code_exhausted' })
    }

    if (written.lines_written !== lines.length) throw new Error(`The order was not written whole: ${written.lines_written} of ${lines.length} lines.`)
    const claimed = new Set(written.variants_claimed)
    const short = products.findIndex((line) => !claimed.has(line.productVariantId))
    if (short >= 0) {
      const line = products[short] as (typeof products)[number]
      throw orderRefusal({ stage: 'product', reason: 'insufficient_stock', productVariantId: line.productVariantId, ...onLine(lineRef('product', short, line.lineId)) })
    }
    // The places, after the stock, as createOrder claimed them (stage 21 after stage 19). Attendees
    // are only written from the event booking, and an event always has one, so their count checks the
    // booking as well. W86c1: the event that found no room is named, by the event missing from the claims.
    const placesClaimed = new Set(written.events_claimed)
    const full = lists.events.findIndex((event) => !placesClaimed.has(event.eventId))
    if (full >= 0) throw orderRefusal({ ...eventFullRefusal(), ...onLine(lineRef('event', full, lists.events[full]?.lineId)) })
    if (written.event_bookings.length !== events.length || written.event_lines_joined !== events.length) {
      throw new Error(`The events' bookings and lines were not written whole: ${written.event_bookings.length} bookings and ${written.event_lines_joined} lines of ${events.length}.`)
    }
    if (written.attendees_written !== attendees.length) throw new Error(`The event's booking and attendees were not written whole: ${written.attendees_written} of ${attendees.length} attendees.`)
    // W09, after the places, as createOrder claimed them: the promo's use (stage 25a), then the store
    // credit, then the gift card (stage 30). Each is locked and was read after its lock, so a claim
    // that finds nothing means something the locks should have stopped; each refuses with
    // createOrder's reason, and the transaction rolls back.
    if (written.promo_redemptions_written !== (promo ? 1 : 0)) throw new Error("The promo code's use was not recorded.")
    if (written.store_credit_claimed !== (storeCredit > 0 ? 1 : 0)) {
      throw orderRefusal({ stage: 'payment', reason: written.store_credit_short ? 'store_credit_insufficient' : 'store_credit_failed' })
    }
    if (written.store_credit_rows_written !== written.store_credit_claimed) throw new Error('The store credit taken was not recorded.')
    const cardsClaimed = new Set(written.gift_cards_claimed)
    const refused = giftCardsPaying.findIndex((card) => !cardsClaimed.has(card.giftCardId))
    if (refused >= 0) throw orderRefusal({ stage: 'payment', reason: 'gift_card_insufficient_or_invalid', ...onLine(lineRef('gift_card_used', refused)) })
    if (written.gift_card_redemptions_written !== giftCardRedeemed.length) throw new Error("The gift card's use was not recorded.")
    if (written.ledger_written !== ledger.length) throw new Error(`The stock ledger was not written whole: ${written.ledger_written} of ${ledger.length} rows.`)
    if (written.passes_written !== passes.length) throw new Error(`The session pass and its line were not written together: ${written.passes_written} of ${passes.length} passes.`)
    if (written.memberships_written !== (boughtMembership ? 1 : 0)) throw new Error('The membership a buy-new booking needs was not written with its line.')
    // Each gift card bought, back in basket order by its code; each joined to its own line.
    const bought = cards.map((card) => written.gift_cards.find((row) => row.code === card.code))
    if (bought.some((card) => !card) || written.gift_card_lines_joined !== cards.length) throw new Error('The gift cards were not written whole, each with its line.')
    if (written.addresses_saved !== (savedAddress ? 1 : 0)) throw new Error("The delivery address was not saved to the customer.")
    const eventBookingIds = lists.events.map((event) => written.event_bookings.find((row) => row.event_id === event.eventId)?.id as string)
    return {
      orderId: written.order_id,
      orderNumber: Number(written.order_number),
      paymentMethod,
      linesAt: written.lines_at,
      giftCards: bought as Array<{ id: string; code: string }>,
      sessionPassId: written.session_pass_id,
      eventBookingIds,
    }
  }
}

/**
 * W92c2 (WQ201): what each membership an add-on credit may come from has left of its period's own add-on credits, as
 * T1's facts read it under its locks (the memberships named, and the customer's own: W92c2a, the one an `auto` add-on
 * takes its credit from). A membership bought in this order isn't here: all of its credits are its first period's.
 */
export function addonPeriodLeft(facts: BasketFacts): Map<string, number> {
  const left = new Map<string, number>()
  for (const row of facts.addon_credits ?? []) left.set(row.id, row.addon_credits_remaining)
  if (facts.own_addon_membership) left.set(facts.own_addon_membership.id, facts.own_addon_membership.addon_credits_remaining)
  return left
}

/**
 * Each booking's line and add-ons, for the bookings statement, from its own quote and line (W86c1); the add-on credits
 * of all of them together, one entry per membership, so each is claimed once for the whole order. W92c2 (WQ201): each
 * membership's credit lines, in basket order, take its period's own credits first (`periodLeft`, a membership missing
 * from it has only those), then its bonus; each line says how many of its credits are bonus, and the claim how many of
 * the membership's.
 */
export function bookingsOrderPart(
  lists: BasketLists,
  quote: BasketQuoteOutput,
  order: OrderToWrite,
  newMembershipId: string | null,
  periodLeft: ReadonlyMap<string, number>
): BookingsOrderPart {
  // W13: on a buy-new membership booking, an add-on credit with no membership named is the new one's (createOrder).
  const from = (addon: { membershipId: string | null }): string | null => addon.membershipId ?? newMembershipId
  const addonsOf = (i: number) => quote.bookings[i]?.addons ?? []
  const quantities = new Map<string, number[]>()
  lists.bookings.forEach((_, i) => {
    for (const addon of addonsOf(i)) {
      if (addon.redemptionSource !== 'membership_credit') continue
      const membershipId = from(addon)
      if (!membershipId) throw unpriced('the membership an add-on credit comes from')
      quantities.set(membershipId, [...(quantities.get(membershipId) ?? []), addon.quantity])
    }
  })
  const bonuses = new Map([...quantities].map(([membershipId, list]) => [membershipId, bonusPerLine(periodLeft.get(membershipId) ?? Number.POSITIVE_INFINITY, list)]))
  const seen = new Map<string, number>()
  const lines = lists.bookings.map((_, i): BookingLinePart => {
    const index = quote.lines.findIndex((line) => line.kind === 'booking' && line.key === bookingLineKey(i))
    const line = quote.lines[index]
    if (!line) throw unpriced(`the line of booking ${i + 1}`)
    return {
      linePosition: index + 1,
      linePrice: line.unitPrice,
      lineDiscount: line.discount,
      addons: addonsOf(i).map((addon) => {
        const membershipId = addon.redemptionSource === 'membership_credit' ? from(addon) : null
        const k = membershipId ? (seen.get(membershipId) ?? 0) : 0
        if (membershipId) seen.set(membershipId, k + 1)
        const bonus = membershipId ? (bonuses.get(membershipId)?.[k] ?? 0) : 0
        return {
          addonId: addon.addonId,
          quantity: addon.quantity,
          priceAtPurchase: addon.unitPrice,
          redemptionSource: addon.redemptionSource,
          redeemedMembershipId: membershipId,
          ...(bonus > 0 ? { bonusCreditsUsed: bonus } : {}),
        }
      }),
    }
  })
  if (quote.lines.filter((line) => line.kind === 'booking').length !== lists.bookings.length) throw unpriced('a line for every booking')
  const sum = (list: readonly number[]) => list.reduce((total, n) => total + n, 0)
  return {
    orderId: order.orderId,
    linesAt: order.linesAt,
    lines,
    credits: [...quantities].map(([membershipId, list]) => {
      const fromBonus = sum(bonuses.get(membershipId) ?? [])
      return { membershipId, quantity: sum(list), ...(fromBonus > 0 ? { fromBonus } : {}) }
    }),
  }
}

interface Placed {
  /**
   * What the order answers: once it is paid (on a card order, once the card has been charged and T2 has
   * run), or on the reader (W11) that it waits for the tap, with the intent added once Stripe has made it.
   */
  output: PlaceOrderOutput
  orderId: string
  /** The card still to charge, after T1 has committed the order pending (W10). Null when T1 finished it. */
  charge: PendingCharge | null
  /** The reader's intent still to make, after T1 has committed the order pending (W11). */
  reader: PendingReader | null
}

/**
 * W13: what the membership's subscription needs, from the quote (so the order and the screen's figures
 * can't differ) and the plan T1 read: on the card the first invoice is what is left of the first payment
 * after the gift card and store credit spill (Q1, Q2) and the promo's share; on the reader the tap takes
 * it all, so the coupon covers the whole price (finaliseReaderOrder's `discountAmount: membership.price`).
 * W89d (W89a plan L9): on the website the one payment takes it all too, as the reader's tap does (its own coupon name).
 * Exported for the website's T1 (website-order.ts).
 */
export function membershipPart(
  input: PlaceOrderInput,
  facts: BasketFacts,
  quote: BasketQuoteOutput,
  way: 'card' | 'reader' | 'website',
  rowId: string | null
): PendingMembership | null {
  const line = quote.lines.find((l) => l.kind === 'membership')
  const plan = facts.plan
  const frequency = input.membershipBillingFrequency
  if (!line || !plan || (frequency !== 'monthly' && frequency !== 'yearly')) return null
  const price = line.unitPrice
  const firstInvoice = way === 'card' ? quote.totals.firstInvoice : 0
  return {
    plan_id: plan.id,
    plan_name: plan.name,
    billing_frequency: frequency,
    price,
    first_payment_amount: quote.totals.membershipFirstPayment,
    first_invoice: firstInvoice,
    coupon_amount: round2(price - firstInvoice),
    coupon_name: way === 'reader' ? READER_COUPON_NAME : way === 'website' ? WEBSITE_COUPON_NAME : CARD_COUPON_NAME,
    stripe_price_id: (frequency === 'yearly' ? plan.stripe_price_id_yearly : plan.stripe_price_id) ?? '',
    addons_included: plan.addons_included ?? 0,
    ...(rowId ? { membership_row_id: rowId } : {}),
  }
}

/** W13: the exhausted membership a buy-new membership replaces (Q8): its subscription, cancelled last, and its row, cancelled by T2. */
function replacing(input: PlaceOrderInput, facts: BasketFacts): Pick<PendingSnapshot, 'exhausted_membership_stripe_id' | 'replaces_membership_id'> {
  // W86b (W86a lead call L3): the basket's replacesMembershipId, or the booking's, as the facts read it.
  const id = basketLists(input).replacesMembershipId
  if (!id) return {}
  const subscription = facts.exhausted?.stripe_subscription_id
  return { replaces_membership_id: id, ...(subscription ? { exhausted_membership_stripe_id: subscription } : {}) }
}

/**
 * The pending record of an order with a card to charge (W03-plan 2.5). The customer's Stripe
 * customer and saved card are the ones read under the customer's lock; T1 refuses the order before it
 * commits if either is missing (prepare).
 */
function cardSnapshot(
  input: PlaceOrderInput,
  facts: BasketFacts,
  quote: BasketQuoteOutput,
  options: PlaceOrderOptions,
  mode: PrepareMode,
  membership: PendingMembership | null,
  bookingIds: readonly string[]
): CardSnapshot {
  return {
    flow: 'checkout',
    method: 'card',
    channel: 'staff',
    expected_amount: quote.totals.toCollect.card,
    save_card: false,
    save_address_to_customer: quote.delivery?.saveToCustomer === true,
    stripe_customer_id: facts.customer?.stripe_customer_id ?? '',
    payment_method_id: facts.customer?.saved_payment_method_id ?? '',
    charge_description: chargeDescription(input),
    charge_payment_intent_id: null,
    request_id: options.requestId,
    ...giftCardRedemptions(input),
    ...heldBookings(input, bookingIds),
    ...(typeof mode.keyLivemode === 'boolean' ? { livemode: mode.keyLivemode } : {}),
    ...(membership ? { membership, ...replacing(input, facts) } : {}),
  }
}

/**
 * The pending record of a reader order (W11), what createOrder's reader branch wrote, committed by T1
 * before the intent exists (bug 14). The single tap is the server's figure (W03-plan 2.7). The Stripe
 * customer is the one read under the customer's lock, null when they have none yet: the intent finds
 * or makes one, and records it with the intent.
 */
function readerSnapshot(
  input: PlaceOrderInput,
  facts: BasketFacts,
  quote: BasketQuoteOutput,
  options: PlaceOrderOptions,
  mode: PrepareMode,
  membership: PendingMembership | null,
  bookingIds: readonly string[]
): ReaderSnapshot {
  return {
    flow: 'checkout',
    method: 'reader',
    channel: 'staff',
    expected_amount: quote.totals.toCollect.reader,
    save_card: input.payment?.readerSaveCard === true,
    save_address_to_customer: quote.delivery?.saveToCustomer === true,
    stripe_customer_id: facts.customer?.stripe_customer_id ?? null,
    request_id: options.requestId,
    ...giftCardRedemptions(input),
    ...heldBookings(input, bookingIds),
    ...(typeof mode.keyLivemode === 'boolean' ? { livemode: mode.keyLivemode } : {}),
    ...(membership ? { membership, ...replacing(input, facts) } : {}),
  }
}

/**
 * W13: createOrder's buy-new flow allocated the new membership's first credit period at once, so the booking could draw it.
 * W89d: exported for the website's T1 (website-order.ts).
 */
export async function allocateNewMembershipPeriod(tx: Tx, membershipId: string): Promise<string | null> {
  await tx.query('SELECT public.allocate_membership_credit_periods()')
  const period = await tx.query<{ id: string }>(
    `SELECT id FROM membership_credit_periods
     WHERE membership_id = $1::uuid AND (now() AT TIME ZONE 'Europe/London')::date BETWEEN period_start AND period_end`,
    [membershipId]
  )
  return period[0]?.id ?? null
}

/**
 * W86c1: what T1 has learnt that the refusal after a rollback needs (afterRollback): each booking's London day (as the
 * one-booking-a-day trigger words it) and its line, for a basket sent as lists.
 */
export interface T1Seen {
  bookingDays: Array<{ day: string; line: BasketLineRef }>
}

/**
 * The row locks T1 takes for a basket, in LOCK_ORDER (locks.ts). W86c1: every booking's session, credit and pass, every
 * event and every gift card used, each kind in id order; for a booking on `auto`, the customer's own credits too, so what
 * the facts choose from is current until commit. W89c (W89b "Noticed" 2): for an add-on on `auto`, the customer's own
 * memberships too, so of two orders at once the second reads the add-on credits the first left. Exported for the
 * website's T1 (website-order.ts), which takes the same.
 */
export function orderLockTargets(input: PlaceOrderInput): LockTargets {
  const lists = basketLists(input)
  const { bookings } = lists
  const attached = bookings.flatMap((booking) => booking.addons ?? [])
  return {
    customerId: input.customerId as string,
    sessionIds: bookings.map((booking) => booking.sessionId),
    creditMembershipIds: bookings.flatMap((booking) => (booking.redemptionSource === 'membership_credit' && booking.membershipId ? [booking.membershipId] : [])),
    customersOwnCredits: bookings.some((booking) => booking.redemptionSource === 'auto'),
    customersOwnAddonCredits: attached.some((line) => line.redemptionSource === 'auto'),
    sessionPassIds: bookings.flatMap((booking) => (booking.redemptionSource === 'session_pass_credit' && booking.sessionPassId ? [booking.sessionPassId] : [])),
    addonMembershipIds: attached.flatMap((line) => (line.redemptionSource === 'membership_credit' && line.membershipId ? [line.membershipId] : [])),
    productVariantIds: (input.products ?? []).map((line) => line.productVariantId),
    eventIds: lists.events.map((event) => event.eventId),
    promoCode: input.promoCode?.trim() || null,
    giftCardIds: lists.giftCardsUsed.map((card) => card.giftCardId),
  }
}

async function prepare(tx: Tx, input: PlaceOrderInput, options: PlaceOrderOptions, mode: PrepareMode, seen: T1Seen): Promise<Placed> {
  const { confirmed, ...basket } = input
  const customerId = input.customerId as string
  const lists = basketLists(input)
  const { bookings } = lists
  // An order always has a payment: an empty one is nothing chosen, which the price checks need to see.
  const quoteInput: BasketQuoteInput = { ...basket, payment: input.payment ?? {} }

  // 1. Locks, in LOCK_ORDER, before anything is read: what is read next is then current until commit.
  const locks = await lockForOrder(tx, orderLockTargets(input))
  if (!locks) throw orderRefusal({ stage: 'validation', reason: 'customer_not_found' })

  // 2. Everything the price depends on, in one read, and the quote's own sums.
  const facts = await loadBasketFacts(tx, quoteInput)
  if (mode.listForm) {
    seen.bookingDays = bookings.flatMap((booking, i) => {
      const day = facts.sessions[i]?.session_date
      return day ? [{ day, line: lineRef('booking', i, booking.lineId) }] : []
    })
  }
  const method = input.payment?.method
  // W86b: the basket's own form is passed on (WQ113's prices for a basket sent as lists).
  const priced = priceFromFacts(quoteInput, facts, { allowPriceOverrides: options.allowPriceOverrides === true, listForm: mode.listForm })
  const quote = mode.listForm ? priced : { ...priced, problems: priced.problems.map(withoutLine) }
  // W13: a membership is always a Stripe order: its subscription charges the saved card (or the reader's tap
  // takes its first payment), whatever else pays. Cash is refused by the price checks (membership_cash_not_accepted).
  const hasMembership = quote.lines.some((line) => line.kind === 'membership')
  // W03-decisions Q10 (as changed by "W10 review calls"): a card order while the customer has one
  // still being processed may be a second sale of what the first is still holding (a fresh basket
  // after a crash), so it is refused before anything else, whatever else the basket says. Only when
  // the card is to be charged something: with nothing on the card there is no second charge to stop.
  // priceFromFacts only adds up (its problems are refused below), so this is still the first refusal.
  // Read after the customer's lock, so of two card orders at once the second waits for the first's
  // T1, then sees it. Cash and store credit orders aren't affected. A held Worker card order counts
  // however old it is (load-basket.ts). W11: the reader likewise ("W10 review calls": Q10 covers
  // reader orders as it covers card orders), and a held Worker reader order counts however old too.
  // W13: a membership on the card counts as something to charge (its subscription's first invoice).
  // W92lmn2 (the W92lmn review's O1): any order is refused, however it is paid, while the other holds a
  // membership or pass it is buying: this one was priced with it (its credits, member prices), unpaid.
  const awaitsCard = (method === 'card' && quote.totals.toCollect.card > 0) || (hasMembership && method !== 'reader' && method !== 'cash')
  const awaitsReader = method === 'reader' && quote.totals.toCollect.reader > 0
  if (facts.customer?.buying_unpaid || ((awaitsCard || awaitsReader) && facts.customer?.has_order_processing)) {
    throw orderRefusal({ stage: 'payment', reason: 'order_still_processing', message: ORDER_STILL_PROCESSING_MESSAGE })
  }
  refuseIfNeeded(input, quote)

  // W13: a buy-new membership booking needs the membership written first (Q3: with a pass too), its id made here.
  // W86c1: also when the quote put an `auto` booking on the membership bought here.
  const buysNewMembership = onNewMembership(lists, quote)
  const membershipLine = quote.lines.find((line) => line.kind === 'membership')
  const plan = facts.plan
  const frequency = input.membershipBillingFrequency === 'yearly' ? 'yearly' : 'monthly'
  const bought: BoughtMembership | null =
    buysNewMembership && membershipLine && plan
      ? {
          id: crypto.randomUUID(),
          plan_id: plan.id,
          // London dates, as createOrder's fallback; T2 patches them from Stripe's first period.
          start_date: facts.today,
          next_renewal_date: addMonthsToIsoDate(facts.today, frequency === 'yearly' ? 12 : 1),
          addons_included: plan.addons_included ?? 0,
          billing_frequency: frequency,
        }
      : null
  const membership = hasMembership ? membershipPart(input, facts, quote, method === 'reader' ? 'reader' : 'card', bought?.id ?? null) : null
  // W86c1: the bookings' ids, made here so the pending record can name each one (held_bookings) before it is written.
  const newBookingIds = bookings.map(() => crypto.randomUUID())

  // A card with something to take: the order is committed pending, with its snapshot, and the card
  // is charged after the commit (W03-plan 2.1, B14). Nothing to take on the card finishes here, as createOrder did.
  // W11: the reader the same way, its intent made after the commit (bug 14). Nothing to take on the reader
  // was refused above (reader_nothing_to_charge), as createOrder refused it.
  const snapshot: PendingSnapshot | null = awaitsCard
    ? cardSnapshot(input, facts, quote, options, mode, membership, newBookingIds)
    : awaitsReader
      ? readerSnapshot(input, facts, quote, options, mode, membership, newBookingIds)
      : null

  // 3. The order, and everything in it that doesn't need the bookings (W13: the membership a buy-new booking needs too).
  const order = await writeOrder(tx, input, lists, facts, quote, locks, options, snapshot, bought, mode.listForm)
  const newMembership = bought ? { id: bought.id, creditPeriodId: await allocateNewMembershipPeriod(tx, bought.id) } : null

  // 4. Every booking, with its line, its add-ons and their credits, in one statement (W86c1).
  const toWrite = bookingsToWrite(input, lists, facts, quote, locks, order.sessionPassId, newMembership, newBookingIds, mode.listForm)
  const bookingIds = toWrite.length > 0 ? await writeBookings(tx, toWrite, bookingsOrderPart(lists, quote, order, newMembership?.id ?? null, addonPeriodLeft(facts))) : []
  const bookingId = bookingIds[0] ?? null
  const [firstGiftCard] = order.giftCards
  const eventBookingId = order.eventBookingIds[0] ?? null

  // W13: what createOrder's subscription route refused once everything was written (create-subscription/core.ts):
  // no Stripe customer or card for a membership on the card, then a plan with no Stripe price for the frequency.
  // Here they roll T1 back, so nothing is kept and Stripe is never called.
  if (membership && snapshot?.method === 'card' && (!snapshot.stripe_customer_id || !snapshot.payment_method_id)) {
    throw orderRefusal({ stage: 'payment', reason: 'membership_no_saved_card', message: MEMBERSHIP_NO_CARD_MESSAGE })
  }
  if (membership && snapshot && !membership.stripe_price_id) throw orderRefusal({ stage: 'payment', reason: 'membership_plan_not_synced' })

  // The saved card, where createOrder met its absence: after every write, at the charge (stage 32),
  // which its route refused with these words. Here it rolls T1 back, so nothing is kept and Stripe is
  // never called. A card needs both: the card is attached to the Stripe customer.
  if (snapshot?.method === 'card' && (!snapshot.stripe_customer_id || !snapshot.payment_method_id)) {
    throw orderRefusal({ stage: 'payment', reason: 'charge_failed', message: NO_SAVED_CARD_MESSAGE })
  }

  // 5. The audit rows, in the same transaction. Nothing owed to Stripe: the order is paid now. A card
  //    to charge, or a reader tap to take (W11): only order.create; T2 records order.paid.
  const { orderId, paymentMethod } = order
  // W13: on the card, a membership's first invoice is taken besides the remainder (Q21: two charges).
  const firstInvoice = membership && awaitsCard ? membership.first_invoice : 0
  const collected = awaitsCard ? round2(quote.totals.toCollect.card + firstInvoice) : awaitsReader ? quote.totals.toCollect.reader : quote.totals.toCollect.cash
  const giftCardApplied = quote.totals.giftCardApplied
  const storeCreditApplied = quote.totals.storeCreditApplied
  const actor = { actorType: options.actor.type, actorId: options.actor.id, entityType: 'order', entityId: orderId, requestId: options.requestId }
  const overrides = quote.lines.flatMap((line) =>
    line.priceOverrideReason ? [{ line: line.key, unitPrice: line.unitPrice, systemUnitPrice: line.systemUnitPrice, reason: line.priceOverrideReason }] : []
  )
  // W86a lead call L7: the row of an order of one of each is as before (the first of each, by its old name); the lists
  // are added only when there are several.
  const [firstUsed, ...laterUsed] = lists.giftCardsUsed
  const severalOf = <T>(name: string, values: readonly T[]): Record<string, T[]> => (values.length > 1 ? { [name]: [...values] } : {})
  await audit.recordAll(tx, [
    {
      ...actor,
      action: 'order.create',
      details: {
        method: method ?? null,
        bookingId,
        ...severalOf('bookingIds', bookingIds),
        sessionPassId: order.sessionPassId,
        giftCardId: firstGiftCard?.id ?? null,
        ...severalOf('giftCardIds', order.giftCards.map((card) => card.id)),
        eventBookingId,
        ...severalOf('eventBookingIds', order.eventBookingIds),
        postage: quote.postage ? { method: quote.postage.method, amount: quote.postage.amount } : null,
        addressSaved: quote.delivery?.saveToCustomer === true,
        orderTotal: quote.totals.orderTotal,
        promo: quote.promo ? { code: quote.promo.code, discount: quote.promo.discountTotal } : null,
        amountDue: quote.totals.amountDue,
        giftCard: firstUsed ? { giftCardId: firstUsed.giftCardId, amount: laterUsed.length > 0 ? firstUsed.amount : giftCardApplied } : null,
        ...severalOf('giftCards', lists.giftCardsUsed.map((card) => ({ giftCardId: card.giftCardId, amount: card.amount }))),
        storeCredit: storeCreditApplied,
        toCollect: collected,
        confirmed: confirmed ?? null,
        overrides,
        ...(awaitsCard ? { awaitsCard: true } : {}),
        ...(awaitsReader ? { awaitsReader: true } : {}),
        ...(membership
          ? {
              membership: {
                planId: membership.plan_id,
                billingFrequency: membership.billing_frequency,
                firstPayment: membership.first_payment_amount,
                firstInvoice: membership.first_invoice,
                coupon: membership.coupon_amount,
                rowId: membership.membership_row_id ?? null,
                replaces: basketLists(input).replacesMembershipId,
              },
            }
          : {}),
      },
    },
    ...(snapshot
      ? []
      : [{ ...actor, action: 'order.paid', details: { method: paymentMethod, collected, giftCard: giftCardApplied, storeCredit: storeCreditApplied } }]),
  ])
  // W103 (WQ315): nothing for Stripe to take, so the order is paid here: its emails are owed by this transaction. One that
  // waits for a card or the reader owes them once T2 marks it paid (finalise-order.ts).
  if (!snapshot) await queueOrderEmails(tx, orderId)

  return {
    orderId,
    output: {
      orderId,
      // W11: a reader order waits for the tap. Its method is the reader's, as createOrder answered
      // (paymentMethodUsed 'reader'); what orders.payment_method records is written by T2 (Q9).
      status: awaitsReader ? 'pending_reader' : 'paid',
      bookingId,
      sessionPassId: order.sessionPassId,
      giftCardId: firstGiftCard?.id ?? null,
      giftCardCode: firstGiftCard?.code ?? null,
      eventBookingId,
      // W86b: the lists, in basket order, for a basket sent as lists (the single fields above are the first of each).
      ...(mode.listForm ? { bookingIds, eventBookingIds: order.eventBookingIds, giftCards: order.giftCards } : {}),
      // W13: the buy-new row T1 wrote; otherwise T2's (filled in once it has run).
      ...(membership ? { membershipId: bought?.id ?? null } : {}),
      payment: { method: awaitsReader ? 'reader' : paymentMethod, collected, cardCharged: awaitsCard, giftCardApplied, storeCreditApplied },
    },
    charge: snapshot?.method === 'card' ? { orderId, customerId, snapshot } : null,
    reader: snapshot?.method === 'reader' ? { orderId, customerId, snapshot } : null,
  }
}

// --- After a rollback

const DUPLICATE_DAY_TEXT = 'This customer already has a booking on'

/**
 * A refusal Postgres raised ends the transaction, so it is turned into createBooking's reason here,
 * after the rollback (W03-plan 2.4 items 4 and 6). The Herd gate's words name a setting, read once
 * the transaction has gone.
 */
async function afterRollback(db: Db, err: unknown, seen: T1Seen): Promise<unknown> {
  const refused = postgresRefusal(err)
  // The overlap constraint names no row: the order's (the facts' check names the booking in every case but a race).
  if (refused?.constraint === 'bookings_no_cross_session_overlap') return bookingRefusal('time_conflict')
  if (refused?.code === 'P0001' && refused.message.startsWith(DUPLICATE_DAY_TEXT)) {
    // W86c1: the trigger's words carry the day ("... a booking on 2030-01-05."): the order's booking on it (the later,
    // if two), for a basket sent as lists.
    const day = /^This customer already has a booking on (\d{4}-\d{2}-\d{2})/.exec(refused.message)?.[1]
    const line = seen.bookingDays.filter((booking) => booking.day === day).at(-1)?.line
    return bookingRefusal('duplicate_day_booking', undefined, line)
  }
  // createBooking took any failure to quote the seats as an unpriced band.
  if (refused?.code === 'P0001' && refused.where?.includes('quote_booking')) return bookingRefusal('band_unpriced')

  const details = refusalDetails(err)
  if (details?.reason === 'addon_membership_too_new') {
    const months = await db
      .query<{ months: number }>('SELECT addon_credit_wait_months AS months FROM membership_settings LIMIT 1')
      .then((rows) => rows[0]?.months ?? null)
      .catch(() => null)
    return orderRefusal(details as BasketProblem, { addonCreditWaitMonths: months })
  }
  return err
}

/**
 * T1 in its own transaction. Two orders inserting overlapping bookings at the same moment each wait
 * on the other's row in the exclusion index, and Postgres aborts one (40P01, W06 review S1). T1
 * calls nothing outside the database and the abort rolled all of it back, so it runs once more, as
 * Postgres advises: the second attempt sees the other order committed and refuses with
 * time_conflict. Only when T1 opened the transaction: one it joined is its caller's, already failed.
 */
export async function inTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>, seen: T1Seen): Promise<T> {
  const opensItsOwn = !inOpenTransaction(db)
  try {
    try {
      return await db.transaction(work)
    } catch (err) {
      if (!opensItsOwn || !isDeadlock(err)) throw err
      return await db.transaction(work)
    }
  } catch (err) {
    const refused = await afterRollback(db, err, seen)
    // Only a transaction T1 opened itself is known to be rolled back; one it joined is its caller's.
    throw opensItsOwn ? definiteRollback(refused) : refused
  }
}

/** W14 (W6-6, W7-9): T1 failed in the database and was rolled back, so nothing was kept and nothing taken. */
export const ORDER_NOT_SAVED_MESSAGE =
  "The order couldn't be saved (the system was busy, or one of its records couldn't be written), so nothing was kept and no payment was taken. Please try again."

/**
 * W14 (W06 review L3, W07 S2): a database fault inside T1 (a lock timeout, a deadlock after its one retry, a
 * failed write such as the delivery address) rolled all of T1 back, and nothing outside the database was
 * called, so it is a definite answer: a refusal, `order_not_saved`, with plain words, so the screen's next press
 * gets a new key and tries again cleanly. Only a COMMIT with no answer (DbCommitUnknownError) may have saved it,
 * and it stays INTERNAL ("may not have finished"). Refusals and anything that isn't from the database pass through.
 */
function definiteRollback(err: unknown): unknown {
  if (err instanceof ApiError || err instanceof DbCommitUnknownError) return err
  if (!(err instanceof DbError) && !postgresRefusal(err)) return err
  const logDetail = err instanceof DbError ? `${err.name}: ${err.detail ?? err.message}` : explain(err)
  return new ApiError('INTERNAL', ORDER_NOT_SAVED_MESSAGE, {
    details: { stage: 'validation', reason: 'order_not_saved', message: ORDER_NOT_SAVED_MESSAGE },
    logDetail: `T1 rolled back: ${logDetail}`,
  })
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/**
 * After T1 has committed a card order pending (W03-plan 2.1 and 2.5):
 * - collect charges the saved card under the key `<orderId>:charge`;
 * - Stripe's answer: T2 checks it and marks the order paid, in one transaction;
 * - a definite refusal: nothing was taken, so the one undo gives everything back, and staff are told
 *   the old route's words (PAYMENT_FAILED, or PAYMENT_NEEDS_AUTHENTICATION);
 * - no clear answer (after the one retry with the same key, or after the first send when the deadline
 *   leaves no time for the retry, W10a): the order stays pending, holding its claims, never undone
 *   here, and staff are told PAYMENT_UNCONFIRMED;
 * - T2 failing after the card was charged: the order stays pending for reconcile (W12). A good sale is
 *   never refunded for a database fault (W6-3).
 * Every answer here is stored against the request's key, so a second press with it gets the same
 * answer and never charges again; a new key meets Q10's guard while the order is pending.
 */
async function collectAndFinish(
  db: Db,
  stripe: StripeClient,
  placed: Placed & { charge: PendingCharge },
  options: PlaceOrderOptions,
  startedAt: number
): Promise<PlaceOrderOutput> {
  const { orderId, charge } = placed
  const actor = { type: options.actor.type, id: options.actor.id }

  let answer: ChargeAnswer
  try {
    answer = await collectSavedCard(db, stripe, charge, { deadline: startedAt + COLLECT_DEADLINE_MS, now: options.now ?? Date.now })
  } catch (err) {
    // Not Stripe's answer to the charge (finding the Stripe customer failed): held, as if unclear.
    throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, explain(err))
  }

  if (answer.outcome === 'definite') {
    const refusal = orderRefusal(
      { stage: 'payment', reason: 'charge_failed', message: answer.message },
      {},
      answer.needsAuthentication ? 'PAYMENT_NEEDS_AUTHENTICATION' : 'PAYMENT_FAILED'
    )
    try {
      await undoOrder(db, orderId, { actor, requestId: options.requestId, why: `The card was refused: ${answer.stripeCode ?? 'no code'}. ${answer.message}` })
    } catch (err) {
      // Nothing was taken, so the card's refusal is still the answer. The order stays pending with its
      // claims until the undo runs again (reconcile, W12); the log says why.
      throw new ApiError(refusal.code, refusal.message, { details: refusal.details, logDetail: `The undo failed: ${explain(err)}` })
    }
    throw refusal
  }
  if (answer.outcome === 'unknown') {
    throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, `${answer.stripeCode ?? 'no code'}: ${answer.detail}`)
  }

  let finalised: FinaliseOutcome
  try {
    finalised = await finaliseOrder(db, orderId, answer.paymentIntent, { actor, requestId: options.requestId })
  } catch (err) {
    throw paymentUnconfirmed('paid_not_finished', PAID_NOT_FINISHED_MESSAGE, orderId, `T2 failed after ${answer.paymentIntent.id}: ${explain(err)}`)
  }
  if (!finalised.finalised) {
    if (finalised.reason === 'order_gone') {
      throw paymentUnconfirmed('charged_without_order', CHARGED_WITHOUT_ORDER_MESSAGE, orderId, `${answer.paymentIntent.id} succeeded for an order that is gone`)
    }
    throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, `T2 left ${answer.paymentIntent.id} pending: ${finalised.reason}`)
  }
  return placed.output
}

/**
 * W13: a membership order's money steps after T1, as one rule per kind of failure (W11 review L3):
 * - before anything is taken (the price, the default card, the coupon, the subscription refused): the one
 *   undo, and the refusal with the old words;
 * - definite after something is taken (the card refused after the subscription, Stripe's subscription not
 *   what was asked, the old subscription's cancel refused, a membership T2 can't write): compensate
 *   (membership.ts: cancel the new subscription, refund what was taken, each keyed and checked), then the
 *   undo, then the refusal with the old words and createOrder's note; a compensation that can't be confirmed
 *   is held, marked, for reconcile;
 * - unclear (Stripe's answer, or T2's database fault after everything was taken): held pending, never
 *   undone, never refunded here.
 */
interface MembershipSteps {
  db: Db
  stripe: StripeClient
  orderId: string
  options: PlaceOrderOptions
  timing: StripeTiming
}

async function undoThenRefuse(steps: MembershipSteps, refusal: ApiError, why: string): Promise<never> {
  const actor = { type: steps.options.actor.type, id: steps.options.actor.id }
  try {
    await undoOrder(steps.db, steps.orderId, { actor, requestId: steps.options.requestId, why })
  } catch (err) {
    // Nothing was taken, so the refusal is still the answer; the order stays pending for reconcile's undo.
    throw new ApiError(refusal.code, refusal.message, { details: refusal.details, logDetail: `The undo failed: ${explain(err)}` })
  }
  throw refusal
}

/** The refusal with createOrder's note on it: the subscription was cancelled and its money put back. */
function withCompensatedNote(refusal: ApiError): ApiError {
  const details = refusal.details as { message?: string } | undefined
  const message = `${refusal.message} ${COMPENSATED_NOTE}`
  return new ApiError(refusal.code, message, { details: { ...(refusal.details as object), message: details?.message ? `${details.message} ${COMPENSATED_NOTE}` : message } })
}

/**
 * `oldCancelled` (W13a L1): the customer's previous subscription had already been cancelled (Q8) when this
 * compensation became due, so the answer says they now have neither membership, whether it is settled or held.
 */
async function compensateThenRefuse(steps: MembershipSteps, taken: Taken, refusal: ApiError, why: string, oldCancelled = false): Promise<never> {
  const actor = { type: steps.options.actor.type, id: steps.options.actor.id }
  let settled = false
  let detail = ''
  try {
    const outcome = await compensateOrder(steps.db, steps.stripe, steps.orderId, taken, why, { actor, requestId: steps.options.requestId }, steps.timing)
    settled = outcome.settled && outcome.undo.undone
    detail = outcome.settled ? `undo: ${outcome.undo.undone ? 'done' : outcome.undo.reason}` : outcome.left.join('; ')
  } catch (err) {
    detail = `the compensation failed: ${explain(err)}`
  }
  if (settled) throw withNote(withCompensatedNote(refusal), oldCancelled ? OLD_MEMBERSHIP_CANCELLED_NOTE : null)
  throw paymentUnconfirmed('compensation_unfinished', oldCancelled ? `${COMPENSATION_HELD_MESSAGE} ${OLD_MEMBERSHIP_CANCELLED_NOTE}` : COMPENSATION_HELD_MESSAGE, steps.orderId, `${why}. Left: ${detail}`)
}

/** A refusal with a note added to its words (W13a L1). */
function withNote(refusal: ApiError, note: string | null): ApiError {
  if (!note) return refusal
  const details = refusal.details as { message?: string } | undefined
  const message = `${refusal.message} ${note}`
  return new ApiError(refusal.code, message, { details: { ...(refusal.details as object), message: details?.message ? `${details.message} ${note}` : message } })
}

/** A refusal with the old reason, and the old words (the reason's own where the step gave none). */
const membershipRefusal = (reason: string, message: string, code?: ApiError['code']): ApiError =>
  orderRefusal({ stage: 'payment', reason, message: message || (FAILURE_MESSAGES[reason] ?? '') }, {}, code)

async function collectMembershipAndFinish(
  db: Db,
  stripe: StripeClient,
  placed: Placed & { charge: PendingCharge },
  options: PlaceOrderOptions,
  startedAt: number
): Promise<PlaceOrderOutput> {
  const { orderId, charge } = placed
  const snapshot = charge.snapshot
  const membership = snapshot.membership as PendingMembership
  const now = options.now ?? Date.now
  const timing: StripeTiming = { deadline: startedAt + MEMBERSHIP_STRIPE_DEADLINE_MS, now }
  const steps: MembershipSteps = { db, stripe, orderId, options, timing }
  const actor = { type: options.actor.type, id: options.actor.id }

  // 1. Stripe's price (W03-plan 2.7): refused before anything is taken.
  const price = await checkMembershipPrice(stripe, membership, timing)
  if (!price.ok) return undoThenRefuse(steps, membershipRefusal(price.reason, price.message), `The membership's Stripe price was refused: ${price.reason}`)

  // 2. The coupon and the subscription, under the order's keys.
  const started = await startSubscription(
    stripe,
    { orderId, customerId: charge.customerId, stripeCustomerId: snapshot.stripe_customer_id, paymentMethodId: snapshot.payment_method_id, membership },
    timing
  )
  if (started.outcome === 'definite') {
    await deleteCouponQuietly(stripe, orderId, membership, timing)
    return undoThenRefuse(steps, membershipRefusal(started.reason, started.message), `The membership's subscription was refused: ${started.detail}`)
  }
  if (started.outcome === 'unknown') throw paymentUnconfirmed('payment_unconfirmed', MEMBERSHIP_UNCONFIRMED_MESSAGE, orderId, `The subscription got no clear answer: ${started.detail}`)
  const subscription: MadeSubscription = started.subscription
  const taken: Taken = {
    subscriptionId: subscription.id,
    refunds: subscription.invoicePaymentIntentId && subscription.amountPaid > 0 ? [{ step: 'refund-subscription', paymentIntentId: subscription.invoicePaymentIntentId }] : [],
    // W32 (R6, R7): what the first invoice did to the customer's Stripe balance.
    ...balanceToPutBack([subscription]),
  }
  if (started.outcome === 'wrong') {
    return compensateThenRefuse(steps, taken, membershipRefusal('membership_subscription_failed', subscriptionWrongMessage(started.detail)), `Stripe's subscription was not what was asked: ${started.detail}`)
  }

  // 3. The rest of the basket on the saved card (Q21: two charges), as W10's.
  let paid: Stripe.PaymentIntent | null = null
  if (pence(snapshot.expected_amount) > 0) {
    let answer: ChargeAnswer
    try {
      answer = await collectSavedCard(db, stripe, charge, { deadline: timing.deadline, now, boundFirstSend: true })
    } catch (err) {
      throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, explain(err))
    }
    if (answer.outcome === 'definite') {
      const refusal = orderRefusal({ stage: 'payment', reason: 'charge_failed', message: answer.message }, {}, answer.needsAuthentication ? 'PAYMENT_NEEDS_AUTHENTICATION' : 'PAYMENT_FAILED')
      return compensateThenRefuse(steps, taken, refusal, `The card was refused after the subscription: ${answer.stripeCode ?? 'no code'}. ${answer.message}`)
    }
    if (answer.outcome === 'unknown') throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, `${answer.stripeCode ?? 'no code'}: ${answer.detail}`)
    paid = answer.paymentIntent
    // W13a (S2): Q8 and T2 only once the money is taken. Anything else (processing, say) is held before Q8:
    // reconcile sends Q8 and runs T2 once it succeeds, or compensates if it fails.
    if (paid.status !== 'succeeded') throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, `The charge ${paid.id} is ${paid.status}: Q8 and T2 wait for it`)
    taken.refunds.push({ step: 'refund-charge', paymentIntentId: paid.id })
  }

  // 4. Q8: the customer's exhausted subscription, last, once all the money is taken. Refused: everything back.
  // W13a (L1): T2's definite checks first, so a refusal can't follow a confirmed cancel.
  const oldSubscription = snapshot.exhausted_membership_stripe_id
  let oldCancelled = false
  if (oldSubscription) {
    let ready: Awaited<ReturnType<typeof membershipPrecheck>>
    try {
      ready = await membershipPrecheck(db, orderId, subscription)
    } catch (err) {
      // Everything is taken: held for reconcile (which sends Q8 and runs T2), never refunded for it (W6-3).
      throw paymentUnconfirmed('paid_not_finished', PAID_NOT_FINISHED_MESSAGE, orderId, `The check before Q8 failed after ${subscription.id}: ${explain(err)}`)
    }
    if (ready.kind === 'refused') {
      return compensateThenRefuse(steps, taken, membershipRefusal('membership_subscription_failed', ''), `T2 would refuse the membership (checked before Q8): ${ready.reason}`)
    }
    if (ready.kind === 'ready') {
      const cancelled = await cancelSubscriptionChecked(stripe, oldSubscription, timing)
      if (cancelled.kind === 'refused') {
        return compensateThenRefuse(steps, taken, membershipRefusal('membership_cancellation_failed', `Failed to cancel subscription: ${cancelled.message}`), `The old subscription's cancel was refused: ${cancelled.message}`)
      }
      if (cancelled.kind === 'unclear') throw paymentUnconfirmed('replaced_unconfirmed', REPLACED_UNCONFIRMED_MESSAGE, orderId, `${oldSubscription}: ${cancelled.message}`)
      oldCancelled = true
    }
    // Not pending any more (gone, paid, marked): no Q8; T2 answers for it below.
  }

  // 5. T2. A database fault holds the order for reconcile (W6-3); a membership T2 can't write is definite.
  let finalised: FinaliseOutcome
  try {
    finalised = await finaliseOrder(db, orderId, paid, { actor, requestId: options.requestId, subscription, subscriptionMadeHere: true })
  } catch (err) {
    throw paymentUnconfirmed('paid_not_finished', PAID_NOT_FINISHED_MESSAGE, orderId, `T2 failed after ${subscription.id}: ${explain(err)}`)
  }
  if (!finalised.finalised) {
    if (MEMBERSHIP_DEFINITE.has(finalised.reason)) {
      return compensateThenRefuse(steps, taken, membershipRefusal('membership_subscription_failed', ''), `T2 refused the membership: ${finalised.reason}${oldCancelled ? ' (the old subscription was cancelled already)' : ''}`, oldCancelled)
    }
    // W13b (W13a N2): as the reader's finalise does (B1c), a subscription this press made for an order that is
    // gone or being put back is cancelled and its first invoice refunded at once, with its row. The charge isn't
    // touched here: T2 recorded it for the automatic refund (gone), or the compensation refunds it (marked).
    // W13c (W13a review S1): T2 has recorded the subscription as left in its own transaction; the put-back sends and
    // writes only while there is time to send, so nothing is written after T2 once the window has closed.
    // W13d (W13c review S-1): likewise for one paid with another payment, or not pending.
    // W14 (W13d defence): only when T2 wrote the row, so a paid order holding this subscription is never put back.
    if (isPutBackReason(finalised.reason) && finalised.subscriptionLeft) {
      try {
        await putBackSubscription(db, stripe, orderId, subscription, finalised.reason, { actor, requestId: options.requestId }, timing)
      } catch {
        // Its row couldn't be written (a database fault): the answer below still says what happened to the order.
      }
    }
    if (finalised.reason === 'order_gone') throw paymentUnconfirmed('charged_without_order', CHARGED_WITHOUT_ORDER_MESSAGE, orderId, `${subscription.id} made for an order that is gone`)
    throw paymentUnconfirmed('payment_unconfirmed', PAYMENT_UNCONFIRMED_MESSAGE, orderId, `T2 left the order pending: ${finalised.reason}`)
  }
  // W42a (W42 review S1): the subscription was made on the card T1 read. T2 has left a card step for it (and for
  // any other live membership) against the customer's saved card as it is now: sent here. In the usual case Stripe
  // already shows that card and one read settles it; if the card was replaced while the order was at Stripe, the
  // new membership is moved to the new card.
  if (finalised.cardSteps) await sendCardSteps(db, stripe, finalised.cardSteps, { actor, requestId: options.requestId, timing })
  return {
    ...placed.output,
    membershipId: finalised.membershipId ?? null,
    membershipSubscription: { subscriptionId: subscription.id, amountPaid: round2(subscription.amountPaid / 100), invoiceId: subscription.invoiceId },
  }
}

/**
 * After T1 has committed a reader order pending with its pending record (W11, createOrder's stage 29,
 * bug 14 fixed): the reader's intent, under `<orderId>:reader-intent` (reader-intent.ts).
 * - Stripe made it: it is written onto the pending record (with the Stripe customer it is for), and the
 *   order answers `pending_reader` with what the screen collects on the reader. Nothing is taken until
 *   the customer taps; the finalise route (reader-order.ts) then runs T2.
 * - A definite failure (no intent exists): nothing can be taken, so the one undo gives everything back,
 *   and staff are told the old words (reader_intent_failed).
 * - No clear answer (after one retry with the same key), or the intent couldn't be written onto the
 *   order: held pending with its claims, never undone here, PAYMENT_UNCONFIRMED. No secret reaches the
 *   screen, so no tap can take money for it; reconcile (W12) cancels any intent and undoes it.
 * Every answer is stored against the request's key; a new key meets Q10's guard while it is pending.
 */
async function startReaderPayment(
  db: Db,
  stripe: StripeClient,
  placed: Placed & { reader: PendingReader },
  options: PlaceOrderOptions,
  startedAt: number
): Promise<PlaceOrderOutput> {
  const { orderId, reader } = placed
  const actor = { type: options.actor.type, id: options.actor.id }
  const timing = stripeTiming(startedAt, options.now ?? Date.now)
  // W13: a membership's Stripe price is checked before the tap is asked for, so nothing is taken for a
  // membership that can't be set up (finalise checks it again before the subscription).
  const membership = reader.snapshot.membership
  if (membership) {
    const price = await checkMembershipPrice(stripe, membership, timing)
    if (!price.ok) {
      return undoThenRefuse({ db, stripe, orderId, options, timing }, membershipRefusal(price.reason, price.message), `The membership's Stripe price was refused: ${price.reason}`)
    }
  }
  const answer = await createReaderIntent(db, stripe, reader, timing)

  if (answer.outcome === 'definite') {
    const refusal = orderRefusal({ stage: 'payment', reason: 'reader_intent_failed', message: answer.message })
    try {
      await undoOrder(db, orderId, { actor, requestId: options.requestId, why: `The card reader payment couldn't be started. ${answer.detail}` })
    } catch (err) {
      // Nothing can be taken, so the refusal is still the answer. The order stays pending with its
      // claims until the undo runs again (reconcile, W12); the log says why.
      throw new ApiError(refusal.code, refusal.message, { details: refusal.details, logDetail: `The undo failed: ${explain(err)}` })
    }
    throw refusal
  }
  if (answer.outcome === 'unknown') {
    throw paymentUnconfirmed('payment_unconfirmed', READER_INTENT_UNCONFIRMED_MESSAGE, orderId, `The reader's intent got no clear answer: ${answer.detail}`)
  }

  const { paymentIntent, stripeCustomerId } = answer
  const clientSecret = paymentIntent.client_secret
  let recorded: boolean
  try {
    recorded = Boolean(clientSecret) && (await recordReaderIntent(db, orderId, paymentIntent, stripeCustomerId))
  } catch (err) {
    throw paymentUnconfirmed('payment_unconfirmed', READER_INTENT_UNCONFIRMED_MESSAGE, orderId, `${paymentIntent.id} could not be written onto the order: ${explain(err)}`)
  }
  if (!recorded || !clientSecret) {
    throw paymentUnconfirmed('payment_unconfirmed', READER_INTENT_UNCONFIRMED_MESSAGE, orderId, `${paymentIntent.id} was not written onto the order (no secret, or the order changed)`)
  }
  return {
    ...placed.output,
    pendingReaderPayment: { orderId, paymentIntentId: paymentIntent.id, clientSecret, amount: reader.snapshot.expected_amount },
  }
}

export async function placeOrder(db: Db, sent: PlaceOrderInput, options: PlaceOrderOptions): Promise<PlaceOrderOutput> {
  refuseUnreadable(sent)
  return placeBuilt(db, sent, options)
}

async function placeBuilt(db: Db, input: PlaceOrderInput, options: PlaceOrderOptions): Promise<PlaceOrderOutput> {
  const startedAt = options.startedAt ?? (options.now ?? Date.now)()
  const listForm = sentAsLists(input)
  refuseAtEntry(input, listForm)
  // Made before T1, so a card or reader order is never left pending with no way to reach Stripe: a
  // missing key fails here, with nothing written. W13: a membership always needs Stripe (cash is refused).
  const method = input.payment?.method
  const needsStripe = method === 'card' || method === 'reader' || (Boolean(input.membershipPlanId) && method !== 'cash')
  const stripe = needsStripe ? options.stripe?.() : undefined
  if (needsStripe && !stripe) throw new Error(`A ${method} order needs a Stripe client.`)
  const seen: T1Seen = { bookingDays: [] }
  const placed = await inTransaction(db, (tx) => prepare(tx, input, options, { keyLivemode: stripe?.keyLivemode ?? null, listForm }, seen), seen)
  if (placed.reader) {
    if (!stripe) throw new Error('A reader order needs a Stripe client.')
    return startReaderPayment(db, stripe, { ...placed, reader: placed.reader }, options, startedAt)
  }
  if (!placed.charge) return placed.output
  if (!stripe) throw new Error('A card order needs a Stripe client.')
  if (placed.charge.snapshot.membership) return collectMembershipAndFinish(db, stripe, { ...placed, charge: placed.charge }, options, startedAt)
  return collectAndFinish(db, stripe, { ...placed, charge: placed.charge }, options, startedAt)
}
