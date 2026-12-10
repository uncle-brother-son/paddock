// New in W19 (D-plan 1.4, 4.2, 4.7): settleLapsedBooking on the Worker. A payment-needed booking (a membership credit
// booking whose membership lapsed) is paid at seat 1's stored price, never recalculated, and goes back to confirmed.
//
// C1 is one transaction with no Stripe call: the booking locked and read (lockAndLoadBooking), the checks in the old
// function's order, the confirmed figures (Q18), the store credit and gift card claimed, the booking confirmed with
// seat 1 paid and its credit released (W37a: with card money still to come, the credit stays on the booking until
// C2, so nobody can spend it while the payment is pending and the undo has nothing to take back), and `booking.settle`
// recorded. Then either:
// - no card money (cash, or gift card and store credit covering it all): the gift card's redemption row, and commit.
//   Settled. As today, no order is written for cash, gift card or store credit (Wayne's Q36: keep today's way);
// - card money: the flow's record (W17's writeFlowRecord, `method` card or reader) written last, and commit. Then the
//   saved card is charged once under `<pendingId>:charge` and W12's C2 records the card's order and line, or the
//   reader's intent is made under `<pendingId>:reader-intent` and the screen collects it (W12-7). A definite refusal
//   undoes the flow (one transaction); no clear answer holds it (Q35), and reconcile finishes or undoes it.
// One transaction replaces the old money-first steps and their best-effort put-backs, so nothing is taken without the
// change and no change stands without its money (W02 findings 2 and 7; W05 review 3's R1a, R2c and R4-style faults).
//
// W92k: the booking's own customer can settle it too, on the website: the same C1, then the card's part paid in their
// browser (`method: 'website'`, website-flow.ts). What differs for a customer is in customer-change.ts. W92lmn: they are
// quoted by `quoteSettleForCustomer`, and told once it is confirmed (WQ247, email/change-emails.ts): the email is written
// where it is, here when nothing is left for a card, else in C2.
import 'server-only'
import type { ApiErrorCode, SettleBookingInput, SettleBookingOutput } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'
import { queueConfirmedEmail } from '@/server/rules/email/change-emails'
import { amountChangedRefusal, cashDifferenceRefusal, exceedsAmount } from '@/server/rules/orders/amounts'
import { COLLECT_DEADLINE_MS } from '@/server/rules/orders/collect-saved-card'
import { FAILURE_MESSAGES as ORDER_WORDS, NO_SAVED_CARD_MESSAGE } from '@/server/rules/orders/failure-messages'
import { FLOW_INTENT_UNCONFIRMED_MESSAGE, readFlow, undoFlowInTransaction } from '@/server/rules/orders/reader-flow'
import { staffIdOf, type ClaimActor } from '@/server/rules/refunds/pipeline'
import { changeChannel, checkCustomersPress, confirmedBy, customerMayPay, isCustomer, theirBooking, websiteFlowMarks, type CustomerPressOptions } from './customer-change'
import {
  AMOUNT_CHANGED_MESSAGE,
  DECLINED_NOT_UNDONE_MESSAGE,
  REFUND_OPEN_MESSAGE,
  SETTLE_NOT_SAVED_MESSAGE,
  settleReaderNotStartedMessage,
  settleReaderNotStartedNotUndoneMessage,
  staffSees,
} from './failure-messages'
import { createFlowReaderIntent, recordFlowIntent, settleCardFlow, writeFlowRecord, type NewFlowRecord } from './flow'
import { loadBooking, lockAndLoadBooking, paymentOpen, type BookingSeat, type LoadedBooking } from './load-booking'
import { claimGiftCard, claimStoreCredit, inC1, membershipAtThePress, partAmount, paymentOpenRefusal } from './money-in'
import { refundClaimOpen } from './refunds'
import { startOnTheWebsite, type WebsiteAnswer } from './website-flow'

export interface SettleOptions extends CustomerPressOptions {
  /** Staff at the desk, or (W92k) the booking's own customer, from their sign-in's token. */
  actor: ClaimActor
  requestId: string
  /** The request's start: the press's Stripe calls end by a deadline from it (as an order's). */
  startedAt?: number
  now?: () => number
  /** The Stripe client, made before C1 for a card or reader payment, so a missing key fails with nothing written. */
  stripe?: () => StripeClient
}

/** The old function's note on the store credit it took (shared/storeCredit's row). */
export const SETTLE_STORE_CREDIT_NOTE = 'Store credit redeemed to settle a lapsed-membership booking.'
/** What Stripe calls the payment: at the desk the old function's words; a customer's own (W92lmn2), what it is to them. */
const settleDescription = (bookingId: string, customers: boolean): string =>
  customers ? `Payment for booking (${bookingId})` : `Payment to settle lapsed-membership booking (${bookingId})`

/** Pennies are the smallest amount, so anything above half a penny is a real difference (shared/cashConfirmation). */
const NOTHING_LEFT = 0.001

type SettleRefusalExtras = { amountDue?: number; pendingId?: string; field?: string; logDetail?: string }

/** A refusal: the old reason and the words staff see (the old function's, else the Settle dialog's), as details. */
export function settleRefusal(code: ApiErrorCode, reason: string, message: string | undefined, extras: SettleRefusalExtras = {}): ApiError {
  const words = staffSees('settle', reason, message)
  return new ApiError(code, words, {
    ...(extras.field ? { field: extras.field } : {}),
    ...(extras.logDetail ? { logDetail: extras.logDetail } : {}),
    details: {
      reason,
      message: words,
      action: 'settle',
      ...(extras.amountDue !== undefined ? { amountDue: extras.amountDue } : {}),
      ...(extras.pendingId !== undefined ? { pendingId: extras.pendingId } : {}),
    },
  })
}

const round2 = (n: number): number => Math.round(n * 100) / 100
const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** A flow C1 committed: its record, seat 1's price and what the card or reader (W92k: or the customer's browser) takes. */
interface FlowStarted {
  pendingId: string
  amount: number
  remainder: number
}

type Started = { kind: 'settled'; output: SettleBookingOutput & WebsiteAnswer } | ({ kind: 'card' | 'reader' | 'website' } & FlowStarted)

/** Seat 1 with the price it was booked at: the whole of what is due, never worked out again. */
function pricedSeat1(booking: LoadedBooking): BookingSeat & { unitPrice: number } {
  const seat1 = booking.seats[0]
  if (!seat1 || seat1.unitPrice === null || !Number.isFinite(seat1.unitPrice) || seat1.unitPrice < 0) {
    throw settleRefusal('CONFLICT', 'seat_price_missing', undefined)
  }
  return { ...seat1, unitPrice: seat1.unitPrice }
}

/**
 * W92lmn (W92n): what the booking's own customer would pay to keep it. Read with no lock, and refused exactly as their
 * press would be: C1's own checks, in its order.
 */
export async function quoteSettleForCustomer(db: Queryable, bookingId: string, customerId: string): Promise<{ amountDue: number }> {
  const booking = await loadBooking(db, bookingId, 'together')
  if (!booking || booking.customerId !== customerId) throw settleRefusal('NOT_FOUND', 'booking_not_found', undefined)
  await customerMayPay(db, booking, settleRefusal)
  const { unitPrice } = pricedSeat1(booking)
  if (await refundClaimOpen(db, booking.id)) throw settleRefusal('CONFLICT', 'refund_open', REFUND_OPEN_MESSAGE)
  return { amountDue: unitPrice }
}

/**
 * C1, inside its transaction. The checks run in the old function's order, but for a payment open on the booking, asked
 * first (W92lmn, the W92k review's item 7: while one is, the booking reads as confirmed): the booking, its status, seat
 * 1's price, a refund still being checked (W26a), then the money (the cash figure first, the parts over the amount, a
 * method, the reader with nothing to take), then the confirmed figures (Q18). Every refusal throws, so nothing it did is
 * kept.
 */
async function c1(tx: Tx, bookingId: string, input: SettleBookingInput, options: SettleOptions, keyLivemode: boolean | null): Promise<Started> {
  const payment = input.payment
  const giftCardId = payment?.giftCard?.giftCardId ?? null
  const loaded = await lockAndLoadBooking(tx, { bookingId, ownSession: false, giftCardId })
  // W92k: a customer's press on someone else's booking hears exactly what one that doesn't exist says.
  if (!loaded || !theirBooking(options.actor, loaded.booking.customerId)) throw settleRefusal('NOT_FOUND', 'booking_not_found', undefined)
  const { booking } = loaded
  const customers = isCustomer(options.actor)
  if (customers) await customerMayPay(tx, booking, settleRefusal)
  else if (paymentOpen(booking)) throw paymentOpenRefusal(booking, settleRefusal)
  if (booking.status !== 'payment_needed') throw settleRefusal('CONFLICT', 'booking_not_payment_needed', undefined)
  const seat1 = pricedSeat1(booking)
  const amount = seat1.unitPrice
  // W26a (audit A1; W21's rule, as Move and the removals): no payment is taken while a refund on the booking is still
  // being checked (a paid add-on removed from it), under the booking's lock.
  if (await refundClaimOpen(tx, booking.id)) throw settleRefusal('CONFLICT', 'refund_open', REFUND_OPEN_MESSAGE)

  const giftCardAmount = partAmount(payment?.giftCard?.amount, 'gift_card_amount_invalid', settleRefusal)
  const storeCreditAmount = partAmount(payment?.storeCredit?.amount, 'store_credit_amount_invalid', settleRefusal)
  const method = payment?.method
  // W92k: in the customer's own browser. Staff never: for them it is refused below, as any method the desk doesn't have.
  const inTheBrowser = method === 'website' && customers
  const remainder = Math.max(0, round2(amount - giftCardAmount - storeCreditAmount))

  // Q18 (D-plan 4.7): the old cash tick's figure still counts when the dialog sends no `figures.toCollect`.
  const confirmed = { ...confirmedBy(options.actor, input.figures), toCollect: input.figures?.toCollect ?? payment?.confirmedCashAmount }
  const cash = cashDifferenceRefusal(method, remainder, confirmed.toCollect)
  if (cash) throw settleRefusal('CONFLICT', cash.reason, cash.message, { amountDue: amount })
  if (exceedsAmount(giftCardAmount, amount)) throw settleRefusal('CONFLICT', 'gift_card_amount_exceeds_total', undefined, { amountDue: amount })
  if (exceedsAmount(giftCardAmount + storeCreditAmount, amount)) throw settleRefusal('CONFLICT', 'store_credit_amount_exceeds_total', undefined, { amountDue: amount })
  if (remainder > NOTHING_LEFT && !method) throw settleRefusal('CONFLICT', 'payment_method_required', undefined, { amountDue: amount })
  // The screen sends the reader only with something left to take, so the amount has changed.
  if (method === 'reader' && remainder <= 0.005) throw settleRefusal('CONFLICT', 'payment_method_required', AMOUNT_CHANGED_MESSAGE, { amountDue: amount })
  // The old function took any other method as cash with nothing recorded; New Order's words instead.
  if (remainder > NOTHING_LEFT && method !== 'card' && method !== 'reader' && method !== 'cash' && !inTheBrowser) {
    throw settleRefusal('VALIDATION', 'invalid_payment_method', ORDER_WORDS['invalid_payment_method'], { amountDue: amount, field: 'payment.method' })
  }
  const changed = amountChangedRefusal(method, confirmed, { amountDue: amount, toCollect: remainder })
  if (changed) throw settleRefusal('CONFLICT', changed.reason, changed.message, { amountDue: amount })

  const cardMoney = remainder > NOTHING_LEFT && (method === 'card' || method === 'reader' || inTheBrowser) ? method : null
  // W92k (L-A7): their saved card, offered on-session: named on the payment they confirm, never charged from here.
  const offersSavedCard = cardMoney === 'website' && options.payWith === 'saved_card'
  let savedCard: { stripe_customer_id: string | null; saved_payment_method_id: string | null } | undefined
  let stripeCustomerId: string | null = null
  if (cardMoney) {
    savedCard = (
      await tx.query<{ stripe_customer_id: string | null; saved_payment_method_id: string | null }>(
        'SELECT stripe_customer_id, saved_payment_method_id FROM customers WHERE id = $1::uuid',
        [booking.customerId]
      )
    )[0]
    stripeCustomerId = savedCard?.stripe_customer_id ?? null
    // The legacy charge route's words for a card with nothing saved: nothing is claimed or charged.
    if ((cardMoney === 'card' || offersSavedCard) && (!savedCard?.stripe_customer_id || !savedCard.saved_payment_method_id)) {
      throw settleRefusal('CONFLICT', 'no_saved_card', NO_SAVED_CARD_MESSAGE)
    }
  }

  // What the flow's undo puts back (W12's undoFlowInTransaction, 'settle'), as the old reader snapshot held it.
  const before = (
    await tx.query<{ price_paid: string | null; payment_due_by: string | null }>(
      'SELECT price_paid::text AS price_paid, payment_due_by::text AS payment_due_by FROM bookings WHERE id = $1::uuid',
      [bookingId]
    )
  )[0]

  // The money parts, in the payment order: store credit, then the gift card.
  if (storeCreditAmount > 0) {
    await claimStoreCredit(tx, { customerId: booking.customerId, amount: storeCreditAmount, bookingId, staffId: staffIdOf(options.actor), note: SETTLE_STORE_CREDIT_NOTE }, settleRefusal)
  }
  const stampedRedeemedAt = giftCardAmount > 0 && giftCardId ? await claimGiftCard(tx, giftCardId, giftCardAmount, settleRefusal) : false

  // The booking confirmed and paid for seat 1, its membership credit released; seat 1 a paid seat. Places untouched.
  // W37a (W37 review S1): with card money still to come the credit isn't released here. Its period and
  // `membership_credit` stay on the booking, so the period still counts it used, and the flow's C2 clears them
  // (`release_credit_on_finalise`), as a Move's pass session is given back at C2.
  const holdCredit = cardMoney !== null && booking.creditPeriodId !== null && booking.redemptionSource === 'membership_credit'
  const updated = (
    await tx.query<{ id: string; status: string; redemption_source: string; price_paid: string; payment_due_by: string | null }>(
      `UPDATE bookings
       SET status = 'confirmed',
           redemption_source = CASE WHEN $3::boolean THEN redemption_source ELSE 'paid' END,
           redeemed_membership_id = NULL,
           credit_period_id = CASE WHEN $3::boolean THEN credit_period_id ELSE NULL END,
           price_paid = COALESCE(price_paid, 0) + $1::numeric, payment_due_by = NULL, updated_at = now()
       WHERE id = $2::uuid AND status = 'payment_needed'
       RETURNING id, status, redemption_source, price_paid::text AS price_paid, payment_due_by::text AS payment_due_by`,
      [amount, bookingId, holdCredit]
    )
  )[0]
  if (!updated) throw new Error(`Booking ${bookingId} was locked as payment needed but not updated.`)
  await tx.query("UPDATE booking_guests SET pay_by = 'paid' WHERE booking_id = $1::uuid AND guest_type = 'account_holder' AND pay_by IS DISTINCT FROM 'paid'", [bookingId])

  const description = settleDescription(bookingId, customers)
  let pendingId: string | null = null
  if (cardMoney) {
    const old = {
      customer_id: booking.customerId,
      description,
      booking_id: bookingId,
      old_status: 'payment_needed',
      old_price_paid: before?.price_paid ?? null,
      old_payment_due_by: before?.payment_due_by ?? null,
      old_redemption_source: booking.redemptionSource ?? 'paid',
      old_redeemed_membership_id: booking.redeemedMembershipId,
      ...(await membershipAtThePress(tx, booking)),
      old_credit_period_id: booking.creditPeriodId,
      old_seat1_pay_by: seat1.payBy,
      ...(holdCredit ? { release_credit_on_finalise: true } : {}),
      amount,
      ...(storeCreditAmount > 0 ? { store_credit_amount: storeCreditAmount } : {}),
      ...(giftCardAmount > 0 && giftCardId ? { gift_card: { gift_card_id: giftCardId, amount: giftCardAmount, stamped_redeemed_at: stampedRedeemedAt } } : {}),
    }
    const marks = { channel: 'staff' as const, request_id: options.requestId, livemode: keyLivemode === true }
    const snapshot: NewFlowRecord['snapshot'] =
      cardMoney === 'card'
        ? {
            ...old,
            ...marks,
            method: 'card',
            stripe_customer_id: savedCard?.stripe_customer_id as string,
            payment_method_id: savedCard?.saved_payment_method_id as string,
          }
        : cardMoney === 'website'
          ? { ...old, ...websiteFlowMarks(options.requestId, keyLivemode === true, { stripeCustomerId, savedCard: offersSavedCard ? (savedCard?.saved_payment_method_id ?? null) : null }) }
          : { ...old, ...marks, method: 'reader', stripe_customer_id: stripeCustomerId }
    // The record last, before anything is asked of Stripe (bug 14's rule): its id is every key of the flow.
    pendingId = await writeFlowRecord(tx, { flow: 'settle', recordId: bookingId, expectedAmount: remainder, snapshot })
  } else if (giftCardAmount > 0 && giftCardId) {
    // The gift card part in the card's history, as today: this booking, no order (Q36). On a flow, C2 writes it.
    await tx.query(
      'INSERT INTO gift_card_redemptions (gift_card_id, order_id, booking_id, amount_used, redeemed_at) VALUES ($1::uuid, NULL, $2::uuid, $3::numeric, now())',
      [giftCardId, bookingId, giftCardAmount]
    )
  }

  await audit.record(tx, {
    actorType: options.actor.type,
    actorId: options.actor.id,
    action: 'booking.settle',
    entityType: 'booking',
    entityId: bookingId,
    requestId: options.requestId,
    details: {
      amount,
      storeCredit: storeCreditAmount,
      giftCard: giftCardAmount,
      method: remainder > NOTHING_LEFT ? (method ?? null) : null,
      toCollect: remainder,
      pendingId,
      ...changeChannel(options.actor),
    },
  })

  if (cardMoney && pendingId) return { kind: cardMoney, pendingId, amount, remainder }
  const output: SettleBookingOutput = {
    settled: true,
    booking: { id: updated.id, status: updated.status, redemption_source: updated.redemption_source, price_paid: updated.price_paid, payment_due_by: updated.payment_due_by },
    amountCharged: amount,
  }
  // W92lmn (WQ247): confirmed here and now, so a customer's own owes its email here (a card's, in C2 once it has paid).
  return { kind: 'settled', output: customers ? { ...output, emails: await queueConfirmedEmail(tx, { bookingId: booking.id, orderId: null, paid: amount }) } : output }
}

/** The booking as the old answer gave it, read after C2. */
async function settledBooking(db: Db, bookingId: string): Promise<NonNullable<SettleBookingOutput['booking']>> {
  const row = (
    await db.query<{ id: string; status: string; redemption_source: string; price_paid: string; payment_due_by: string | null }>(
      'SELECT id, status, redemption_source, price_paid::text AS price_paid, payment_due_by::text AS payment_due_by FROM bookings WHERE id = $1::uuid',
      [bookingId]
    )
  )[0]
  if (!row) throw new Error(`Booking ${bookingId} is gone after its settle.`)
  return row
}

/** The saved card: charged once, then C2 or the undo; anything unclear held (flow.ts, settleCardFlow). */
async function chargeAndFinish(db: Db, stripe: StripeClient, bookingId: string, started: FlowStarted, options: SettleOptions, startedAt: number): Promise<SettleBookingOutput> {
  const now = options.now ?? Date.now
  const outcome = await settleCardFlow(db, stripe, started.pendingId, {
    actor: options.actor,
    requestId: options.requestId,
    timing: { deadline: startedAt + COLLECT_DEADLINE_MS, now },
  })
  if (outcome.outcome === 'finished') return { settled: true, booking: await settledBooking(db, bookingId), amountCharged: started.amount }
  if (outcome.outcome === 'declined') {
    // Nothing was taken. The old function threw the charge's words; the wrapper does too.
    const reason = outcome.needsAuthentication ? 'card_needs_authentication' : 'card_declined'
    const message = outcome.undone ? outcome.message : `${outcome.message} ${DECLINED_NOT_UNDONE_MESSAGE}`
    throw settleRefusal(outcome.needsAuthentication ? 'PAYMENT_NEEDS_AUTHENTICATION' : 'PAYMENT_FAILED', reason, message, {
      pendingId: started.pendingId,
      logDetail: `${outcome.stripeCode ?? 'no code'}; undone: ${String(outcome.undone)}`,
    })
  }
  if (outcome.outcome === 'held') {
    throw settleRefusal('PAYMENT_UNCONFIRMED', outcome.reason, outcome.message, { pendingId: started.pendingId, logDetail: outcome.detail })
  }
  throw new Error(`The card flow ${started.pendingId} wasn't open straight after C1 (${outcome.state}).`)
}

/** The reader, pending-first (W12-7): the intent under the record's key, written onto the record; the screen collects. */
async function startOnTheReader(db: Db, stripe: StripeClient, bookingId: string, started: FlowStarted, options: SettleOptions, startedAt: number): Promise<SettleBookingOutput> {
  const timing = stripeTiming(startedAt, options.now ?? Date.now)
  const row = await readFlow(db, started.pendingId)
  if (!row) throw new Error(`The reader flow ${started.pendingId} is gone straight after C1.`)
  const answer = await createFlowReaderIntent(db, stripe, row, timing)
  const held = (detail: string) =>
    settleRefusal('PAYMENT_UNCONFIRMED', 'payment_unconfirmed', FLOW_INTENT_UNCONFIRMED_MESSAGE, { pendingId: started.pendingId, logDetail: detail })

  if (answer.outcome === 'definite') {
    // No intent exists, so nothing can be taken: the flow's undo puts everything back, in one transaction.
    let undone = false
    try {
      const result = await undoFlowInTransaction(db, started.pendingId, { actor: options.actor, requestId: options.requestId, why: `The card reader payment couldn't be started. ${answer.detail}` })
      undone = result.undone || result.reason !== 'already_finalised'
    } catch {
      undone = false
    }
    const message = undone ? settleReaderNotStartedMessage(answer.message) : settleReaderNotStartedNotUndoneMessage(answer.message)
    throw settleRefusal('PAYMENT_FAILED', 'settle_undo_failed', message, { pendingId: started.pendingId, logDetail: answer.detail })
  }
  if (answer.outcome === 'unknown') throw held(`The reader's intent got no clear answer: ${answer.detail}`)

  const { paymentIntent, stripeCustomerId } = answer
  const clientSecret = paymentIntent.client_secret
  let recorded: boolean
  try {
    recorded = Boolean(clientSecret) && (await recordFlowIntent(db, started.pendingId, paymentIntent, stripeCustomerId))
  } catch (err) {
    throw held(`${paymentIntent.id} could not be written onto the record: ${explain(err)}`)
  }
  if (!recorded || !clientSecret) throw held(`${paymentIntent.id} was not written onto the record (no secret, or the record changed)`)
  return {
    settled: false,
    pendingReaderPayment: { flow: 'settle', recordId: bookingId, pendingId: started.pendingId, paymentIntentId: paymentIntent.id, clientSecret, amount: started.remainder },
  }
}

/**
 * settleLapsedBooking: C1, then the card or the reader when card money is due. W92k: a customer's press on the website
 * answers the payment for their browser to confirm instead (`websitePayment`), or the booking settled with nothing left
 * to take.
 */
export async function settleBooking(db: Db, bookingId: string, input: SettleBookingInput, options: SettleOptions): Promise<SettleBookingOutput & WebsiteAnswer> {
  const startedAt = options.startedAt ?? (options.now ?? Date.now)()
  const method = input.payment?.method
  await checkCustomersPress(db, bookingId, method, options, settleRefusal)
  // Made before C1, so a card or reader payment (W92k: or the browser's) is never left held with no way to reach Stripe.
  const needsStripe = method === 'card' || method === 'reader' || (method === 'website' && isCustomer(options.actor))
  const stripe = needsStripe ? options.stripe?.() : undefined
  if (needsStripe && !stripe) throw new Error(`A ${method} settle needs a Stripe client.`)
  const started = await inC1(db, (tx) => c1(tx, bookingId, input, options, stripe?.keyLivemode ?? null), (logDetail) =>
    settleRefusal('INTERNAL', 'settle_not_saved', SETTLE_NOT_SAVED_MESSAGE, { logDetail })
  )
  if (started.kind === 'settled') return started.output
  if (!stripe) throw new Error('A card or reader settle needs a Stripe client.')
  if (started.kind === 'card') return chargeAndFinish(db, stripe, bookingId, started, options, startedAt)
  if (started.kind === 'website') {
    const timing = stripeTiming(startedAt, options.now ?? Date.now)
    return { settled: false, websitePayment: await startOnTheWebsite(db, stripe, started.pendingId, { actor: options.actor, requestId: options.requestId, timing }) }
  }
  return startOnTheReader(db, stripe, bookingId, started, options, startedAt)
}
