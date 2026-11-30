// Brief W89c (W89a plan 3.1 step 7, 3.5, 3.6; lead calls L1, L2): one settle for a website order, for all three that
// can finish one: the page (after the customer confirms in the browser), Stripe's `payment_intent.succeeded` notice, and
// reconcile. It reads the PaymentIntent from Stripe, never the page's word for it:
//  - succeeded: T2 (finalise-order.ts): paid, `card` or `split` recorded, the card that paid kept on the order's record,
//    the card saved when the customer asked, their details saved where their record holds none;
//  - processing: left; the page asks again (L21);
//  - anything else (refused, 3D Secure failed or abandoned, never confirmed): the reader's cancel (read, cancel, read
//    again: a payment that succeeded meanwhile is finished instead), then the one undo, so nothing is held between
//    attempts (L2). The notice never does this: it acts on a success only.
// Safe twice, and against itself from the other two: T2 and the undo lock the order and re-check it, and Stripe's own
// state decides which can go (a cancelled intent can't succeed, nor the reverse).
import 'server-only'
import type Stripe from 'stripe'
import type { WebsiteSettleOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { sendCardSteps } from '@/server/rules/customers/card-steps'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import type { ResolvedCard } from '@/server/stripe/saved-card'
import { finaliseOrder, type FinaliseOutcome } from './finalise-order'
import { deleteMadeStripeCustomers } from './made-customer-stripe'
import type { PendingSnapshot, WebsiteSnapshot } from './pending-order'
import { isMissing, settleIntent, stripeMessage } from './reader-order'
import { undoOrder, type UndoOutcome } from './undo-order'
import { SETTLE_WORDS } from './website-words'

/** Who is settling: the page, Stripe's notice (which only ever finishes a success), or reconcile. */
export type SettleCaller = 'page' | 'webhook' | 'reconcile'

export interface WebsiteSettleOptions {
  actor: { type: 'customer' | 'system' | 'staff'; id: string | null }
  requestId: string
  caller: SettleCaller
  /** The Stripe calls' deadline (the page's request, or reconcile's run); none: the client's own limits. */
  timing?: StripeTiming | undefined
  /** ORDER_SWITCH for T2's `card_moves` (reconcile passes its run's); absent, T2 reads the environment. */
  orderSwitch?: string | null | undefined
  /** The page's customer: an order of anyone else's is answered as no website order (the route says not found). */
  ownedBy?: string | undefined
  /**
   * Stripe's notice: the payment it is about. For an order already undone, that payment is read live, and a success is
   * recorded for the automatic refund (W89a plan risk 1). The page and reconcile give none: neither can reach a success
   * on an undone order (every undo follows a cancel Stripe accepted, or no intent at all).
   */
  paymentIntentId?: string | undefined
}

export type WebsiteSettleOutcome =
  | { status: 'paid'; reason: 'finalised' | 'already_paid'; paymentIntentId?: string }
  /** Nothing is held and nothing more can be taken. `charged_without_order`: it went through for an order already undone (refunded automatically). */
  | { status: 'not_paid'; reason: 'undone' | 'gone' | 'not_pending' | 'charged_without_order'; detail?: string }
  /** Still open, or left for a person: settled later (the page asks again; reconcile every 5 minutes). */
  | { status: 'pending'; reason: string; detail?: string }
  /** Not a website order (or not this customer's). */
  | { status: 'not_website' }

interface OrderRow {
  customer_id: string
  payment_status: string
  order_source: string | null
  reader_payment: PendingSnapshot | null
}

/** An order a refund has touched since is still one that was paid. */
const PAID_STATUSES: readonly string[] = ['paid', 'partially_refunded', 'refunded']

const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))

/** The card that paid, as Stripe's charge gives it (W89a plan 3.1 step 7): for the confirmation and the receipt. */
export function cardOf(paymentIntent: Stripe.PaymentIntent): { brand: string | null; last4: string | null; wallet: string | null } {
  const charge = paymentIntent.latest_charge
  const card = typeof charge === 'object' && charge !== null ? charge.payment_method_details?.card : undefined
  return { brand: card?.brand ?? null, last4: card?.last4 ?? null, wallet: card?.wallet?.type ?? null }
}

/**
 * The card to save when the customer ticked "Save this card" (W89a plan 2.1): the payment's own card, which Stripe
 * attaches to the customer for off-session use when the intent asked for it (`setup_future_usage`), as T2 saves a tap's.
 */
export function cardToSave(paymentIntent: Stripe.PaymentIntent): ResolvedCard | null {
  const paymentMethodId = idOf(paymentIntent.payment_method)
  if (!paymentMethodId) return null
  const { brand, last4 } = cardOf(paymentIntent)
  const charge = paymentIntent.latest_charge
  return {
    paymentMethodId,
    reusable: paymentIntent.setup_future_usage === 'off_session',
    last4,
    brand,
    stripeCustomerId: idOf(paymentIntent.customer),
    tappedAt: typeof charge === 'object' && charge !== null && typeof charge.created === 'number' ? charge.created : null,
  }
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** The payment read with its charge, which T2 records the card from. */
async function readPayment(stripe: StripeClient, paymentIntentId: string, timing: StripeTiming | undefined): Promise<Stripe.PaymentIntent> {
  return stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] }, sendOptions(timing))
}

/**
 * T2 for a website payment that succeeded: the card it took recorded, the card saved when asked, then the card steps
 * T2 left (W42a) sent. A database fault leaves the order pending for reconcile: a good sale is never refunded for it.
 */
export async function finaliseWebsitePayment(
  db: Db,
  stripe: StripeClient,
  orderId: string,
  record: WebsiteSnapshot,
  paid: Stripe.PaymentIntent,
  options: WebsiteSettleOptions
): Promise<WebsiteSettleOutcome> {
  // A success read without its charge (settleIntent's own read): read once more for the card; display only if it fails.
  let paymentIntent = paid
  if (typeof paid.latest_charge !== 'object' || paid.latest_charge === null) {
    try {
      paymentIntent = await readPayment(stripe, paid.id, options.timing)
    } catch {
      paymentIntent = paid
    }
  }
  let outcome: FinaliseOutcome
  try {
    outcome = await finaliseOrder(db, orderId, paymentIntent, {
      actor: options.actor,
      requestId: options.requestId,
      saveCard: record.save_card ? cardToSave(paymentIntent) : null,
      paidWith: cardOf(paymentIntent),
      ...(options.orderSwitch === undefined ? {} : { orderSwitch: options.orderSwitch }),
    })
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `T2 failed after ${paymentIntent.id}: ${explain(err)}` }
  }
  if (!outcome.finalised) {
    // T2 recorded it (order.charge_without_order): reconcile refunds it in full.
    if (outcome.reason === 'order_gone') return { status: 'not_paid', reason: 'charged_without_order', detail: paymentIntent.id }
    return { status: 'pending', reason: outcome.reason, detail: paymentIntent.id }
  }
  if (outcome.cardSteps) await sendCardSteps(db, stripe, outcome.cardSteps, { actor: options.actor, requestId: options.requestId, timing: options.timing })
  return { status: 'paid', reason: outcome.alreadyPaid ? 'already_paid' : 'finalised', paymentIntentId: paymentIntent.id }
}

/**
 * The one undo, as an outcome: given back and gone, or left for a person (changed since, or a fault). W89c2 (S6): a
 * guest's record it removed has its Stripe customer deleted straight after (reconcile does it if this fails).
 */
export async function undoWebsiteOrder(db: Db, stripe: StripeClient, orderId: string, why: string, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  let undone: UndoOutcome
  try {
    undone = await undoOrder(db, orderId, { actor: options.actor, requestId: options.requestId, why })
  } catch (err) {
    return { status: 'pending', reason: 'undo_failed', detail: explain(err) }
  }
  if (undone.undone) {
    await deleteMadeStripeCustomers(db, stripe, { actor: options.actor, requestId: options.requestId, orderId, limit: 1, ...(options.timing ? { timing: options.timing } : {}) })
    return { status: 'not_paid', reason: 'undone' }
  }
  switch (undone.reason) {
    case 'gone':
      return { status: 'not_paid', reason: 'gone' }
    case 'paid':
      return { status: 'paid', reason: 'already_paid' }
    case 'not_pending':
      return { status: 'not_paid', reason: 'not_pending' }
    case 'changed_since':
      return { status: 'pending', reason: 'changed_since', detail: undone.changed.join('; ') }
    case 'compensating':
      return { status: 'pending', reason: 'compensating' }
  }
}

/**
 * The settle routes' answer, in the customer's words: paid; still being confirmed (the page asks again, L21); not paid
 * (Pay again makes a new order), or paid for an order already undone (refunded in full). Not a website order of
 * theirs: not found, as one that doesn't exist.
 */
export function settleAnswer(orderId: string, outcome: WebsiteSettleOutcome): WebsiteSettleOutput {
  if (outcome.status === 'not_website') throw new ApiError('NOT_FOUND', SETTLE_WORDS.not_found)
  if (outcome.status === 'paid') return { orderId, status: 'paid' }
  if (outcome.status === 'pending') return { orderId, status: 'pending', message: SETTLE_WORDS.pending }
  return { orderId, status: 'not_paid', message: outcome.reason === 'charged_without_order' ? SETTLE_WORDS.refunding : SETTLE_WORDS.not_paid }
}

/** The order and its pending record, as settle reads it (no lock: T2 and the undo lock it and re-check it). */
export async function readWebsiteOrder(db: Db, orderId: string): Promise<OrderRow | null> {
  return (await db.query<OrderRow>('SELECT customer_id, payment_status, order_source, reader_payment FROM orders WHERE id = $1::uuid', [orderId]))[0] ?? null
}

/**
 * W89a plan risk 1: Stripe's notice of a payment for a website order already undone. Read live, a success that names
 * this order as a website payment goes to T2, which finds the order gone and records it (`order.charge_without_order`),
 * so reconcile's late refund gives it back in full, once (`<orderId>:refund-reader`), as a reader's late payment is.
 * Anything else is the undone order's own: nothing to do.
 */
async function paidForUndoneOrder(db: Db, stripe: StripeClient, orderId: string, paymentIntentId: string, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  let paymentIntent: Stripe.PaymentIntent
  try {
    paymentIntent = await readPayment(stripe, paymentIntentId, options.timing)
  } catch (err) {
    if (isMissing(err)) return { status: 'not_paid', reason: 'gone' }
    return { status: 'pending', reason: 'unclear', detail: stripeMessage(err) ?? explain(err) }
  }
  const ours = paymentIntent.metadata?.['order_id'] === orderId && paymentIntent.metadata?.['flow'] === 'website'
  if (paymentIntent.status !== 'succeeded' || !ours) return { status: 'not_paid', reason: 'gone' }
  let outcome: FinaliseOutcome
  try {
    outcome = await finaliseOrder(db, orderId, paymentIntent, { actor: options.actor, requestId: options.requestId })
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `T2 failed after ${paymentIntent.id}: ${explain(err)}` }
  }
  if (!outcome.finalised && outcome.reason === 'order_gone') return { status: 'not_paid', reason: 'charged_without_order', detail: paymentIntent.id }
  // An order of this id again (it can't be: ids are T1's own), or T2's other answers: left for reconcile and a person.
  return outcome.finalised ? { status: 'paid', reason: 'finalised', paymentIntentId: paymentIntent.id } : { status: 'pending', reason: outcome.reason, detail: paymentIntent.id }
}

/** POST /api/v1/{customer|shop}/orders/:orderId/settle, Stripe's notice and reconcile: how the order's payment ended. */
export async function settleWebsiteOrder(db: Db, stripe: StripeClient, orderId: string, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  const row = await readWebsiteOrder(db, orderId)
  if (!row) return options.paymentIntentId ? paidForUndoneOrder(db, stripe, orderId, options.paymentIntentId, options) : { status: 'not_paid', reason: 'gone' }
  const record = row.reader_payment
  // A website order: its record says so, or (nothing was left to pay, so it has none) it came from the website.
  const website = record?.method === 'website' || (record === null && row.order_source === 'online')
  if (!website || (options.ownedBy !== undefined && row.customer_id !== options.ownedBy)) return { status: 'not_website' }
  if (PAID_STATUSES.includes(row.payment_status)) return { status: 'paid', reason: 'already_paid' }
  if (row.payment_status !== 'pending' || record?.method !== 'website') return { status: 'not_paid', reason: 'not_pending' }
  const intentId = record.payment_intent_id
  // Its intent's answer was never written onto it: reconcile finds it in Stripe by the order's id.
  if (!intentId) return { status: 'pending', reason: 'no_intent' }

  let paymentIntent: Stripe.PaymentIntent
  try {
    paymentIntent = await readPayment(stripe, intentId, options.timing)
  } catch (err) {
    if (isMissing(err)) {
      // Stripe answers 404 to a key of the other mode for an intent that exists (W11a): "never existed" only in its own.
      const sameMode = typeof record.livemode === 'boolean' && record.livemode === stripe.keyLivemode
      if (!sameMode || options.caller === 'webhook') return { status: 'pending', reason: sameMode ? 'not_found' : 'other_mode', detail: intentId }
      return undoWebsiteOrder(db, stripe, orderId, `Stripe has no payment ${intentId} for this website order.`, options)
    }
    return { status: 'pending', reason: 'unclear', detail: stripeMessage(err) ?? explain(err) }
  }
  if (paymentIntent.status === 'succeeded') return finaliseWebsitePayment(db, stripe, orderId, record, paymentIntent, options)
  // The notice finishes a success and nothing else (W89a plan 3.6).
  if (options.caller === 'webhook') return { status: 'pending', reason: 'not_succeeded', detail: paymentIntent.status }
  if (paymentIntent.status === 'processing') return { status: 'pending', reason: 'processing', detail: intentId }

  // L2: nothing held between attempts. Read, cancel, read again; a success meanwhile is finished instead.
  const settled = await settleIntent(stripe, { payment_intent_id: intentId, livemode: record.livemode }, options.timing)
  if (settled.kind === 'succeeded') return finaliseWebsitePayment(db, stripe, orderId, record, settled.paymentIntent, options)
  if (settled.kind === 'unclear') return { status: 'pending', reason: settled.cause === 'not_found' ? 'other_mode' : 'unclear', detail: settled.message }
  return undoWebsiteOrder(db, stripe, orderId, `The website payment ${intentId} wasn't completed (${settled.status}): cancelled, and the order undone.`, options)
}
