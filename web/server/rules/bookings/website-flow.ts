// Brief W92k (the W92 account plan's W92k row, 5.2, L-A7 and R6): a customer pays in the browser for a change to a booking
// they already have (Settle, Move, Add Guest). The third method of the flow those three share, beside the saved card's
// and the reader's (flow.ts): C1 holds the change and writes the flow's record, as for them. Then:
//
// - `startOnTheWebsite`, by the press that wrote the record: one PaymentIntent for the browser to confirm, under
//   `<pendingId>:website-intent`, written onto the record. Nothing is taken here, and the card is never charged
//   off-session: the customer confirms it, with 3D Secure as their bank asks.
// - `finishWebsiteFlow`, the one way it ends, asked by the page (POST customer/booking-payments/:pendingId/finish), by
//   Stripe's notice (the webhook) and by the 5-minute check (reconcile). It reads the payment from Stripe itself, never
//   from what it was told, then runs the same two transactions a reader's flow ends in (orders/reader-flow.ts): paid, C2;
//   not paid, the payment cancelled first and then the undo. Each locks the flow's row and checks it again, so however
//   many ask at once the change is finished, or undone, once.
//
// The customer is never taken from a body: the rules get them from the sign-in's token (customer-change.ts), and the
// finish is given the one the token names (`ownedBy`). No refund is sent from here: a payment that goes through after an
// undo is recorded, and reconcile's late refund gives it back in full, once (R6), as it does a reader's.
import 'server-only'
import type Stripe from 'stripe'
import type { FinishBookingPaymentOutput } from '@/contracts'
import type { Db, Queryable } from '@/server/db'
import type { ApiError } from '@/server/http/errors'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { isUuid } from '@/server/rules/admin/locks'
import { BOOKING_PAYMENT_WORDS, bookingPaymentRefusal } from '@/server/rules/customer/booking-payment-words'
import {
  finaliseFlowInTransaction,
  FLOW_CHARGE_WITHOUT_RECORD,
  FlowUndoBlocked,
  isWorkerWebsiteFlow,
  readFlow,
  undoFlowInTransaction,
  type FlowFinaliseOutcome,
  type FlowRow,
  type FlowUndoOutcome,
  type ReaderFlow,
} from '@/server/rules/orders/reader-flow'
import { isMissing, settleIntent, stripeMessage, type ReaderRouteOptions } from '@/server/rules/orders/reader-order'
import { createFlowWebsiteIntent, recordFlowIntent } from './flow'

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

// --- Starting it

/** The payment a customer's press answers, for the browser to confirm. */
export interface WebsiteFlowPayment {
  flow: ReaderFlow
  /** The booking. */
  recordId: string
  /** The flow's record: what the page sends to finish it. */
  pendingId: string
  paymentIntentId: string
  /** For Stripe's form in the customer's own browser only: never in a log or an audit row. */
  clientSecret: string
  /** What the payment is for, in pounds: the Worker's own figure, after store credit and any gift card. */
  amount: number
  /** The payment names their saved card (L-A7); else they enter a card or use a wallet. */
  savedCard: boolean
}

/** What a customer's press on the three rules can answer beside what staff's does. */
export interface WebsiteAnswer {
  websitePayment?: WebsiteFlowPayment
  /**
   * W92lmn: nothing was left for a card, so the change is made: the keys of the emails it owes, written with it
   * (email/change-emails.ts). The route sends them once it has committed; they never go to the website.
   */
  emails?: string[]
}

/**
 * W92lmn: the order a finished browser payment wrote, whoever finished it: the change's emails hang on it (written by
 * finaliseFlowInTransaction), so the page's finish sends them by it even when Stripe's notice had finished it first.
 */
export async function orderOfPayment(db: Queryable, paymentIntentId: string): Promise<string | null> {
  return (await db.query<{ id: string }>('SELECT id FROM orders WHERE stripe_payment_intent_id = $1::text LIMIT 1', [paymentIntentId]))[0]?.id ?? null
}

/**
 * The browser's payment for a flow C1 has just committed, in the customer's words when it can't start:
 * - Stripe refused it (or nothing was sent): no payment exists, so the change is undone here and now
 *   (`payment_not_started`). If that undo fails too, the change is still held, so the words say to wait;
 * - no clear answer, or the payment couldn't be written onto the record: one may exist. Held, never undone here
 *   (`payment_unconfirmed`): the page never gets its secret, so it can't be paid, and reconcile cancels and undoes it.
 */
export async function startOnTheWebsite(
  db: Db,
  stripe: StripeClient,
  pendingId: string,
  options: Pick<ReaderRouteOptions, 'actor' | 'requestId'> & { timing?: StripeTiming | undefined }
): Promise<WebsiteFlowPayment> {
  const row = await readFlow(db, pendingId)
  if (!row) throw new Error(`The website flow ${pendingId} is gone straight after C1.`)
  const held = (logDetail: string): ApiError => bookingPaymentRefusal('PAYMENT_UNCONFIRMED', 'payment_unconfirmed', BOOKING_PAYMENT_WORDS.unconfirmed, { logDetail: `${pendingId}: ${logDetail}` })

  const answer = await createFlowWebsiteIntent(db, stripe, row, options.timing)
  if (answer.outcome === 'definite') {
    let undone: boolean
    try {
      const result = await undoFlowInTransaction(db, pendingId, { actor: options.actor, requestId: options.requestId, why: `The website payment couldn't be started. ${answer.detail}` })
      // Already undone or gone: nothing is left held either way.
      undone = result.undone || result.reason !== 'already_finalised'
    } catch (err) {
      throw held(`the payment was refused (${answer.detail}) and the undo failed: ${explain(err)}`)
    }
    if (!undone) throw held(`the payment was refused (${answer.detail}) on a flow already finished`)
    throw bookingPaymentRefusal('PAYMENT_FAILED', 'payment_not_started', BOOKING_PAYMENT_WORDS.notStarted, { logDetail: `${pendingId}: ${answer.detail}` })
  }
  if (answer.outcome === 'unknown') throw held(`the payment got no clear answer: ${answer.detail}`)

  const { paymentIntent, stripeCustomerId } = answer
  const clientSecret = paymentIntent.client_secret
  let recorded: boolean
  try {
    recorded = Boolean(clientSecret) && (await recordFlowIntent(db, pendingId, paymentIntent, stripeCustomerId, 'website'))
  } catch (err) {
    throw held(`${paymentIntent.id} could not be written onto the record: ${explain(err)}`)
  }
  if (!recorded || !clientSecret) throw held(`${paymentIntent.id} was not written onto the record (no secret, or the record changed)`)
  return {
    flow: row.flow as ReaderFlow,
    recordId: row.record_id,
    pendingId,
    paymentIntentId: paymentIntent.id,
    clientSecret,
    amount: Number.parseFloat(row.expected_amount),
    savedCard: row.snapshot.payment_method_id !== undefined,
  }
}

// --- Finishing it

export type WebsiteFlowCaller = 'page' | 'webhook' | 'reconcile'

export interface WebsiteFlowOptions {
  /** Who the rows name: the customer (the page), or the system (the webhook, the scheduled check; staff's Resolve now). */
  actor: ReaderRouteOptions['actor']
  requestId: string
  /** The webhook finishes a success and nothing else: only the page and reconcile cancel a payment and undo. */
  caller: WebsiteFlowCaller
  timing?: StripeTiming | undefined
  /** The page's: the customer its token names. Anyone else's flow is answered as one that doesn't exist. */
  ownedBy?: string | undefined
  /** The webhook's: the payment its notice is about, for a flow already undone. */
  paymentIntentId?: string | undefined
}

export type WebsiteFlowOutcome =
  | { status: 'paid'; reason: 'finalised' | 'already_paid'; paymentIntentId?: string }
  /** `undone` now; `already_undone` before; `charged_without_record`: paid after the undo, recorded for the automatic refund (R6). */
  | { status: 'not_paid'; reason: 'undone' | 'already_undone' | 'charged_without_record'; detail?: string }
  /** Left as it is, for the next ask: the reason, and the payment it is about (the stuck list and a close by hand need it). */
  | { status: 'pending'; reason: string; detail: string; payments: string[] }
  /** No such flow, one of the desk's, or another customer's. */
  | { status: 'not_website' }

/** How a customer's browser payment ended, from Stripe's own answer, with the change finished or undone to match. */
export async function finishWebsiteFlow(db: Db, stripe: StripeClient, pendingId: string, options: WebsiteFlowOptions): Promise<WebsiteFlowOutcome> {
  // The webhook's id is a payment's metadata, which is only text: one that isn't an id names no flow of ours.
  if (!isUuid(pendingId)) return { status: 'not_website' }
  const row = await readFlow(db, pendingId)
  if (!row || !isWorkerWebsiteFlow(row.snapshot) || (options.ownedBy !== undefined && row.snapshot.customer_id !== options.ownedBy)) return { status: 'not_website' }
  const intentId = row.payment_intent_id
  if (row.status === 'finalised') return { status: 'paid', reason: 'already_paid', ...(intentId ? { paymentIntentId: intentId } : {}) }
  if (row.status === 'cancelled') return afterTheUndo(db, stripe, row, options.paymentIntentId ?? intentId, options)
  // Its payment was never written onto it, so the page never had a way to pay: reconcile finds it in Stripe by the record's id.
  if (!intentId) return { status: 'pending', reason: 'no_intent', detail: 'the payment was never written onto the record', payments: [] }

  const left = (reason: string, detail: string): WebsiteFlowOutcome => ({ status: 'pending', reason, detail, payments: [intentId] })
  let paymentIntent: Stripe.PaymentIntent
  try {
    paymentIntent = await stripe.paymentIntents.retrieve(intentId, undefined, sendOptions(options.timing))
  } catch (err) {
    if (!isMissing(err)) return left('unclear', stripeMessage(err) ?? explain(err))
    // Stripe answers 404 to a key of the other mode for a payment that exists (W11a): "never existed" only in its own.
    const sameMode = typeof row.snapshot.livemode === 'boolean' && row.snapshot.livemode === stripe.keyLivemode
    if (!sameMode || options.caller === 'webhook') return left(sameMode ? 'not_found' : 'other_mode', intentId)
    return undo(db, row, intentId, `Stripe has no payment ${intentId} for this booking change.`, options)
  }
  if (paymentIntent.status === 'succeeded') return recordPaid(db, row, paymentIntent, options)
  if (options.caller === 'webhook') return left('not_succeeded', paymentIntent.status)
  if (paymentIntent.status === 'processing') return left('processing', intentId)

  // Nothing is held between attempts (W89c's L2): cancel the payment, then undo. One that goes through meanwhile is finished.
  const settled = await settleIntent(stripe, { payment_intent_id: intentId, livemode: row.snapshot.livemode }, options.timing)
  if (settled.kind === 'succeeded') return recordPaid(db, row, settled.paymentIntent, options)
  if (settled.kind === 'unclear') return left(settled.cause === 'not_found' ? 'other_mode' : 'unclear', settled.message)
  return undo(db, row, intentId, `The website payment ${intentId} wasn't completed (${settled.status}): cancelled, and the change undone.`, options)
}

/** C2 (W12's flow finalise). A database fault leaves the flow held, never refunded for it: the next ask records it. */
async function recordPaid(db: Db, row: FlowRow, paymentIntent: Stripe.PaymentIntent, options: WebsiteFlowOptions): Promise<WebsiteFlowOutcome> {
  const payments = [paymentIntent.id]
  let outcome: FlowFinaliseOutcome
  try {
    outcome = await finaliseFlowInTransaction(db, row.id, paymentIntent, { actor: options.actor, requestId: options.requestId })
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `C2 failed after ${paymentIntent.id}: ${explain(err)}`, payments }
  }
  if (outcome.finalised) return { status: 'paid', reason: outcome.alreadyFinalised ? 'already_paid' : 'finalised', paymentIntentId: paymentIntent.id }
  if (outcome.reason === 'charged_without_record') return { status: 'not_paid', reason: 'charged_without_record', detail: paymentIntent.id }
  return { status: 'pending', reason: outcome.reason, detail: `${paymentIntent.id} is not the payment this change asked for`, payments }
}

/** The flow's undo, once Stripe says the payment can't go through any more. One transaction: all of it, or none. */
async function undo(db: Db, row: FlowRow, intentId: string, why: string, options: WebsiteFlowOptions): Promise<WebsiteFlowOutcome> {
  let outcome: FlowUndoOutcome
  try {
    outcome = await undoFlowInTransaction(db, row.id, { actor: options.actor, requestId: options.requestId, why })
  } catch (err) {
    return { status: 'pending', reason: err instanceof FlowUndoBlocked ? 'undo_blocked' : 'undo_failed', detail: explain(err), payments: [intentId] }
  }
  if (outcome.undone) return { status: 'not_paid', reason: 'undone', ...(outcome.problems.length > 0 ? { detail: outcome.problems.join('; ') } : {}) }
  // Another ask finished it while this one was reading Stripe.
  if (outcome.reason === 'already_finalised') return { status: 'paid', reason: 'already_paid', paymentIntentId: intentId }
  return { status: 'not_paid', reason: 'already_undone' }
}

const LATE_ALREADY_RECORDED_SQL = `SELECT 1 FROM audit_log
WHERE action = '${FLOW_CHARGE_WITHOUT_RECORD}' AND entity_type = 'reader_payment' AND entity_id = $1::text AND details->>'paymentIntentId' = $2::text LIMIT 1`

/**
 * R6: a flow already undone. Its payment was cancelled before that, so it is not paid. But a payment that went through all
 * the same (undone by hand while the bank was still deciding, say) goes to C2, which finds the flow undone and records it
 * (`reader_payment.charge_without_record`): reconcile's late refund gives it back in full, refunded once. Told again, the
 * answer is the same and nothing more is written; two asks at the same moment can each write the row, and the refund's one
 * key still sends it once. Only a payment that names this flow is taken as its own.
 */
async function afterTheUndo(db: Db, stripe: StripeClient, row: FlowRow, paymentIntentId: string | null, options: WebsiteFlowOptions): Promise<WebsiteFlowOutcome> {
  if (!paymentIntentId) return { status: 'not_paid', reason: 'already_undone' }
  if ((await db.query(LATE_ALREADY_RECORDED_SQL, [row.id, paymentIntentId])).length > 0) return { status: 'not_paid', reason: 'charged_without_record', detail: paymentIntentId }
  let paymentIntent: Stripe.PaymentIntent
  try {
    paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, undefined, sendOptions(options.timing))
  } catch (err) {
    if (isMissing(err)) return { status: 'not_paid', reason: 'already_undone' }
    return { status: 'pending', reason: 'unclear', detail: stripeMessage(err) ?? explain(err), payments: [paymentIntentId] }
  }
  if (paymentIntent.status !== 'succeeded' || paymentIntent.metadata?.['pending_id'] !== row.id) return { status: 'not_paid', reason: 'already_undone' }
  return recordPaid(db, row, paymentIntent, options)
}

/**
 * The finish route's answer, in the customer's words: paid; still being confirmed (the page asks again); not paid, with
 * the booking as it was; or paid after the change had gone, and being refunded. Anything that isn't a website payment of
 * theirs is not found, in the words for one that doesn't exist.
 */
export function finishAnswer(pendingId: string, outcome: WebsiteFlowOutcome): FinishBookingPaymentOutput {
  if (outcome.status === 'not_website') throw bookingPaymentRefusal('NOT_FOUND', 'payment_not_found', BOOKING_PAYMENT_WORDS.notFound)
  if (outcome.status === 'paid') return { pendingId, status: 'paid' }
  if (outcome.status === 'pending') return { pendingId, status: 'pending', message: outcome.reason === 'undo_blocked' ? BOOKING_PAYMENT_WORDS.notPutBack : BOOKING_PAYMENT_WORDS.pending }
  return { pendingId, status: 'not_paid', message: outcome.reason === 'charged_without_record' ? BOOKING_PAYMENT_WORDS.refunding : BOOKING_PAYMENT_WORDS.notPaid }
}
