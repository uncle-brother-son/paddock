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
//
// W89d (W89a plan 3.3, L9, L10; WQ136): a membership. Once its payment succeeded (or, with nothing to pay today, its
// card-save, a SetupIntent read the same way), the reader's finalise steps, before T2: the card it left must be one
// Stripe will charge for the renewals (kept for off-session use and attached to the customer: resolveOnlineCard), the
// plan's Stripe price is checked again, this press writes its start (one press at a time, W13c: another press's young
// start holds this one off, and nothing is sent), the subscription is made on that card with a coupon covering its whole
// first invoice (the payment took it), then T2 writes the membership and saves the card (every live membership follows
// it, W42). Whichever of the three gets there first starts it: reconcile too (WQ136, never a refund for being left). A
// start that replaced another press's expired one lists Stripe first, so a subscription that press made is used, not a
// second one (its key may be forgotten after a day). One rule per kind of failure, as the reader's: Stripe refusing for
// good after the money is taken, the compensation (membership.ts: the mark, the subscription cancelled, the payment
// refunded under `<orderId>:refund-reader`, the key reconcile's late refund uses, then the undo); no clear answer, held
// for reconcile, never refunded for it.
import 'server-only'
import type Stripe from 'stripe'
import type { WebsiteSettleOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { sendCardSteps } from '@/server/rules/customers/card-steps'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { cardExpiryOf, type ResolvedCard } from '@/server/stripe/saved-card'
import { finaliseOrder, MEMBERSHIP_DEFINITE, paymentMismatch, type FinaliseOutcome } from './finalise-order'
import { deleteMadeStripeCustomers } from './made-customer-stripe'
import {
  balanceToPutBack,
  checkMembershipPrice,
  compensateOrder,
  deleteCouponQuietly,
  findOrderSubscriptions,
  isPutBackReason,
  markSubscriptionStarting,
  paymentRefundStep,
  putBackSubscription,
  startSubscription,
  subscriptionMismatch,
  type MadeSubscription,
  type Taken,
} from './membership'
import type { PendingMembership, PendingSnapshot, WebsiteSnapshot } from './pending-order'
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
  /**
   * The page's customer: an order of anyone else's is answered as no website order (the route says not found). W92z2
   * (M-settle): so is an order that is gone, unless it was theirs, and an id that never was an order.
   */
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
  /**
   * Nothing is held and nothing more can be taken. `charged_without_order`: it went through for an order already undone
   * (refunded automatically). W89d: `card_not_confirmed`, a membership's card-save never confirmed (nothing was charged);
   * `refunded`, a membership that couldn't be set up after the money was taken: everything taken refunded, the order
   * undone; `membership_not_set_up`, the same with only a card saved (nothing to pay today): nothing taken, the order undone.
   */
  | { status: 'not_paid'; reason: 'undone' | 'gone' | 'not_pending' | 'charged_without_order' | 'card_not_confirmed' | 'refunded' | 'membership_not_set_up'; detail?: string }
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

/** W89d: the card a website membership's payment or card-save left, with its wallet (for the order's record). */
export interface OnlineCard extends ResolvedCard {
  wallet: string | null
}

/**
 * W89d (W89a plan 3.3, `resolveOnlineCard`): the card a website payment, or a card-save with nothing to pay, leaves for
 * a membership's renewals: its payment method, brand, last four and wallet, and whether Stripe will charge it later for
 * this customer (`reusable`): the intent succeeded, asked for the card to be kept for off-session use
 * (`setup_future_usage`, or a card-save's `usage`), and Stripe attached the card to the order's Stripe customer. Read
 * from the intent with its payment method expanded; one read without it is read again. A read that fails throws: the
 * caller holds the order (never refunded for Stripe not answering). Null: the intent names no card at all.
 */
export async function resolveOnlineCard(
  stripe: StripeClient,
  intent: Stripe.PaymentIntent | Stripe.SetupIntent,
  stripeCustomerId: string,
  timing: StripeTiming | undefined
): Promise<OnlineCard | null> {
  let read = intent
  if (typeof read.payment_method === 'string') {
    read =
      read.object === 'payment_intent'
        ? await stripe.paymentIntents.retrieve(read.id, { expand: ['latest_charge', 'payment_method'] }, sendOptions(timing))
        : await stripe.setupIntents.retrieve(read.id, { expand: ['payment_method'] }, sendOptions(timing))
  }
  const method = read.payment_method
  const paymentMethodId = idOf(method)
  if (!paymentMethodId) return null
  const expanded = typeof method === 'object' && method !== null ? method : null
  const kept = read.object === 'payment_intent' ? read.setup_future_usage === 'off_session' : read.usage === 'off_session'
  const paid = read.object === 'payment_intent' ? cardOf(read) : { brand: null, last4: null, wallet: null }
  const charge = read.object === 'payment_intent' ? read.latest_charge : null
  const tappedAt = typeof charge === 'object' && charge !== null && typeof charge.created === 'number' ? charge.created : read.object === 'setup_intent' ? read.created : null
  // W92d (043, L-A15): the card's expiry from the same read (its payment method, else the charge's card): no call of its own.
  const chargeCard = typeof charge === 'object' && charge !== null ? charge.payment_method_details?.card : undefined
  return {
    paymentMethodId,
    reusable: read.status === 'succeeded' && kept && idOf(expanded?.customer ?? null) === stripeCustomerId,
    last4: expanded?.card?.last4 ?? paid.last4,
    brand: expanded?.card?.brand ?? paid.brand,
    wallet: expanded?.card?.wallet?.type ?? paid.wallet,
    stripeCustomerId: idOf(read.customer),
    tappedAt,
    ...cardExpiryOf(expanded?.card, chargeCard),
  }
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** The payment read with its charge, which T2 records the card from. W89d: a membership's with its card too (W89d2: and a card to save). */
async function readPayment(stripe: StripeClient, paymentIntentId: string, timing: StripeTiming | undefined, withCard = false): Promise<Stripe.PaymentIntent> {
  return stripe.paymentIntents.retrieve(paymentIntentId, { expand: withCard ? ['latest_charge', 'payment_method'] : ['latest_charge'] }, sendOptions(timing))
}

/** W89d: a membership's card-save, read with its card (whose it is). */
async function readSetup(stripe: StripeClient, setupIntentId: string, timing: StripeTiming | undefined): Promise<Stripe.SetupIntent> {
  return stripe.setupIntents.retrieve(setupIntentId, { expand: ['payment_method'] }, sendOptions(timing))
}

/**
 * T2 for a website payment that succeeded: the card it took recorded, the card saved when asked, then the card steps
 * T2 left (W42a) sent. A database fault leaves the order pending for reconcile: a good sale is never refunded for it.
 * W89d: a membership's goes through its subscription first (finaliseWebsiteMembership), whoever calls (reconcile too).
 */
export async function finaliseWebsitePayment(
  db: Db,
  stripe: StripeClient,
  orderId: string,
  record: WebsiteSnapshot,
  paid: Stripe.PaymentIntent,
  options: WebsiteSettleOptions
): Promise<WebsiteSettleOutcome> {
  if (record.membership) return finaliseWebsiteMembership(db, stripe, orderId, record, { payment: paid }, options)
  // A success read without its charge (settleIntent's own read): read once more for the card; display only if it fails.
  let paymentIntent = paid
  if (typeof paid.latest_charge !== 'object' || paid.latest_charge === null) {
    try {
      paymentIntent = await readPayment(stripe, paid.id, options.timing, record.save_card)
    } catch {
      paymentIntent = paid
    }
  }
  // W89d2 (S5): "Save this card" (W89a plan 2.1) saves the payment's card only when Stripe will charge it later for this
  // customer, as a membership's card is checked (resolveOnlineCard: succeeded, kept for off-session use, attached to the
  // order's Stripe customer). Otherwise T2 saves nothing and no membership moves to it. A read that fails holds the
  // order (never refunded for it): the next settle, or reconcile, reads it again.
  let saveCard: ResolvedCard | null = null
  if (record.save_card && record.stripe_customer_id) {
    try {
      saveCard = await resolveOnlineCard(stripe, paymentIntent, record.stripe_customer_id, options.timing)
    } catch (err) {
      return { status: 'pending', reason: 'unclear', detail: `The card to save couldn't be read: ${stripeMessage(err) ?? explain(err)}` }
    }
  }
  let outcome: FinaliseOutcome
  try {
    outcome = await finaliseOrder(db, orderId, paymentIntent, {
      actor: options.actor,
      requestId: options.requestId,
      saveCard,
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

/** W89d: what paid for a membership: its payment, or (nothing to pay today) its card-save. */
type MembershipPaidWith = { payment: Stripe.PaymentIntent } | { setup: Stripe.SetupIntent }

/** The undo's answer as settle's outcome (gone, paid, changed since, being put back). */
function undoOutcome(undone: Exclude<UndoOutcome, { undone: true }>): WebsiteSettleOutcome {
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
 * W89d (W89a plan 3.3; the reader's finalise, reader-order.ts, step for step): a membership whose payment succeeded, or
 * whose card-save did (nothing to pay today), finished: the card, the price again, this press's start, the subscription
 * (or, after another press's expired start, the one Stripe already has), then T2. Never Q8: online nothing is replaced
 * (WQ120). Each failure by its kind:
 * - Stripe refusing for good once something is taken (the card can't be kept, the price changed, the subscription
 *   refused or not what was asked, a membership T2 can't write): the compensation, then the undo (`refunded`, or
 *   `membership_not_set_up` when only a card was saved);
 * - Stripe not answering (a read, a step not sent in time, no clear answer to the subscription): held, never refunded
 *   for it; the next settle, or reconcile, finishes it (WQ136);
 * - another press starting the subscription right now: held (`subscription_starting`), nothing sent;
 * - a database fault in T2: held.
 */
async function finaliseWebsiteMembership(
  db: Db,
  stripe: StripeClient,
  orderId: string,
  record: WebsiteSnapshot,
  paidWith: MembershipPaidWith,
  options: WebsiteSettleOptions
): Promise<WebsiteSettleOutcome> {
  const membership = record.membership as PendingMembership
  const paid = 'payment' in paidWith ? paidWith.payment : null
  const by = { actor: options.actor, requestId: options.requestId }
  const stripeCustomerId = record.stripe_customer_id
  if (!stripeCustomerId) return { status: 'pending', reason: 'unexpected_state', detail: 'the order names no Stripe customer' }
  // The order's customer, named in the subscription's metadata: the same on every send under its key.
  let order: OrderRow | null
  try {
    order = await readWebsiteOrder(db, orderId)
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `The order couldn't be read: ${explain(err)}` }
  }
  if (!order) return recordForTheLateRefund(db, orderId, paid, options)
  // 1. The payment, as T2 will check it (W89c: this order's, gbp, its amount taken, this customer): anything else is
  //    for a person, as any website payment that doesn't check out.
  if (paid) {
    const wrong = paymentMismatch(record, orderId, paid)
    if (wrong) return { status: 'pending', reason: wrong, detail: paid.id }
  }

  /** What the order took that a compensation puts back: the payment, and what the subscription's first invoice took. */
  const taken = (subscription: MadeSubscription | null): Taken => ({
    subscriptionId: subscription?.id ?? null,
    refunds: [
      ...(paid ? [{ step: paymentRefundStep('website'), paymentIntentId: paid.id }] : []),
      ...(subscription?.invoicePaymentIntentId && subscription.amountPaid > 0 ? [{ step: 'refund-subscription' as const, paymentIntentId: subscription.invoicePaymentIntentId }] : []),
    ],
    ...(subscription ? balanceToPutBack([subscription]) : {}),
  })
  // W13a (B1): this press's start once written (a compensation it makes is never held up by it); W13c: whether it took the
  // place of another press's expired start, so a compensation lists Stripe again.
  let press: string | null = null
  let replacedStart = false
  const relist = () => findOrderSubscriptions(stripe, options.timing, stripeCustomerId, orderId)
  const compensate = async (what: Taken, why: string): Promise<WebsiteSettleOutcome> => {
    try {
      const outcome = await compensateOrder(db, stripe, orderId, what, why, { ...by, ...(what.subscriptionId === null ? { noSubscriptionFound: { press, relist, replacedStart } } : {}) }, options.timing)
      if (outcome.settled) {
        if (!outcome.undo.undone) return undoOutcome(outcome.undo)
        // W89c2 (S6): a guest's record the undo removed takes its Stripe customer with it (reconcile, if this fails).
        await deleteMadeStripeCustomers(db, stripe, { ...by, orderId, limit: 1, ...(options.timing ? { timing: options.timing } : {}) })
        return { status: 'not_paid', reason: outcome.refunded.length > 0 ? 'refunded' : 'membership_not_set_up', detail: why }
      }
      if (outcome.starting) return { status: 'pending', reason: 'subscription_starting' }
      return { status: 'pending', reason: 'compensation_unfinished', detail: outcome.left.join('; ') }
    } catch (err) {
      // Held: the order is still pending (marked, or not yet), for reconcile to finish.
      return { status: 'pending', reason: 'compensation_unfinished', detail: explain(err) }
    }
  }

  // 2. The card, for the renewals: kept for off-session use, and attached to the customer.
  let card: OnlineCard | null
  try {
    card = await resolveOnlineCard(stripe, paid ?? (paidWith as { setup: Stripe.SetupIntent }).setup, stripeCustomerId, options.timing)
  } catch (err) {
    return { status: 'pending', reason: 'unclear', detail: `The card couldn't be read: ${stripeMessage(err) ?? explain(err)}` }
  }
  if (!card?.reusable) {
    return compensate(taken(null), `The card can't be kept for the membership's renewals (${card ? `${card.paymentMethodId}: not kept for later, or not attached to ${stripeCustomerId}` : 'no card on the payment'})`)
  }

  // 3. The plan's Stripe price again (it may have changed since the order). Refused: the money back. Not read: held.
  const price = await checkMembershipPrice(stripe, membership, options.timing)
  if (!price.ok) {
    if (price.reason === 'membership_subscription_failed') return { status: 'pending', reason: 'unclear', detail: `The membership's Stripe price couldn't be read: ${price.message}` }
    return compensate(taken(null), `The membership's Stripe price was refused at settle: ${price.reason}`)
  }

  // 4. This press's start, then the subscription: one press at a time (W13a B1a, W13c).
  const thisPress = crypto.randomUUID()
  let started: Awaited<ReturnType<typeof markSubscriptionStarting>>
  try {
    started = await markSubscriptionStarting(db, orderId, thisPress)
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `The subscription's start couldn't be written: ${explain(err)}` }
  }
  // Another press (the page, Stripe's notice or reconcile) is making it right now: it finishes the order.
  if (started.kind === 'starting') return { status: 'pending', reason: 'subscription_starting' }
  if (started.kind === 'not_pending') {
    // Paid (another press finished it first), gone, or being put back: nothing is sent.
    let now: OrderRow | null
    try {
      now = await readWebsiteOrder(db, orderId)
    } catch (err) {
      return { status: 'pending', reason: 'unclear', detail: `The order couldn't be read: ${explain(err)}` }
    }
    if (now && PAID_STATUSES.includes(now.payment_status)) return { status: 'paid', reason: 'already_paid' }
    return now ? { status: 'pending', reason: 'compensating' } : recordForTheLateRefund(db, orderId, paid, options)
  }
  press = thisPress
  replacedStart = started.replaced

  let subscription: MadeSubscription | null = null
  if (started.replaced) {
    // W13c ("W13c call"): another press started it and stopped (maybe after Stripe made it, under a key Stripe may since
    // have forgotten): Stripe is listed first, and what it has is used.
    const listed = await relist()
    if (listed.kind === 'unclear') return { status: 'pending', reason: 'unclear', detail: `The order's subscriptions couldn't be listed: ${listed.detail}` }
    const live = listed.subscriptions.filter((made) => made.status !== 'canceled')
    if (live.length > 1) return { status: 'pending', reason: 'several_subscriptions', detail: live.map((made) => made.id).join(', ') }
    subscription = live[0] ?? null
    if (subscription) {
      const wrong = subscriptionMismatch(subscription, orderId, stripeCustomerId, membership)
      if (wrong) return compensate(taken(subscription), `Its subscription is not what was asked: ${wrong}`)
    }
  }
  if (!subscription) {
    const answer = await startSubscription(stripe, { orderId, customerId: order.customer_id, stripeCustomerId, paymentMethodId: card.paymentMethodId, membership }, options.timing)
    if (answer.outcome === 'definite') {
      // Not Stripe refusing (not sent in time, no clear answer to a step that moves no money): held, sent again later.
      if (answer.retryable) return { status: 'pending', reason: 'subscription_not_started', detail: answer.detail }
      await deleteCouponQuietly(stripe, orderId, membership, options.timing)
      return compensate(taken(null), `The membership's subscription was refused: ${answer.detail}`)
    }
    if (answer.outcome === 'unknown') return { status: 'pending', reason: 'subscription_unconfirmed', detail: answer.detail }
    if (answer.outcome === 'wrong') return compensate(taken(answer.subscription), `Stripe's subscription was not what was asked: ${answer.detail}`)
    subscription = answer.subscription
  }

  // 5. T2: paid, the membership written (or the buy-new row patched), the card saved. A database fault holds it; a
  //    membership it can't write is definite.
  let outcome: FinaliseOutcome
  try {
    outcome = await finaliseOrder(db, orderId, paid, {
      ...by,
      saveCard: record.save_card ? card : null,
      paidWith: { brand: card.brand, last4: card.last4, wallet: card.wallet },
      subscription,
      subscriptionMadeHere: true,
      ...(options.orderSwitch === undefined ? {} : { orderSwitch: options.orderSwitch }),
    })
  } catch (err) {
    return { status: 'pending', reason: 'finalise_failed', detail: `T2 failed after ${subscription.id}: ${explain(err)}` }
  }
  if (!outcome.finalised) {
    if (MEMBERSHIP_DEFINITE.has(outcome.reason)) return compensate(taken(subscription), `T2 refused the membership: ${outcome.reason}`)
    // W13a (B1c), W13c, W13d, W14: the subscription made for an order gone, being put back, or paid with another payment
    // is put back at once (T2 recorded it as left), only when T2 wrote that row.
    if (isPutBackReason(outcome.reason) && outcome.subscriptionLeft) {
      try {
        await putBackSubscription(db, stripe, orderId, subscription, outcome.reason, by, options.timing)
      } catch {
        // Its row couldn't be written: the outcome below still says what happened to the order.
      }
    }
    if (outcome.reason === 'order_gone') return { status: 'not_paid', reason: 'charged_without_order', ...(paid ? { detail: paid.id } : {}) }
    return { status: 'pending', reason: outcome.reason, detail: subscription.id }
  }
  // W42a: the new membership, and any other live one, follow the card this order saved: T2's steps are sent.
  if (outcome.cardSteps) await sendCardSteps(db, stripe, outcome.cardSteps, { ...by, timing: options.timing })
  return { status: 'paid', reason: outcome.alreadyPaid ? 'already_paid' : 'finalised', ...(paid ? { paymentIntentId: paid.id } : {}) }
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
  return undoOutcome(undone)
}

/**
 * The settle routes' answer, in the customer's words: paid; still being confirmed (the page asks again, L21); not paid
 * (Pay again makes a new order), or paid for an order already undone (refunded in full). Not a website order of
 * theirs: not found, as one that doesn't exist. W89d: a membership's card never confirmed, and a membership that
 * couldn't be set up after the money was taken (refunded), each in its own words.
 */
export function settleAnswer(orderId: string, outcome: WebsiteSettleOutcome): WebsiteSettleOutput {
  if (outcome.status === 'not_website') throw new ApiError('NOT_FOUND', SETTLE_WORDS.not_found)
  if (outcome.status === 'paid') return { orderId, status: 'paid' }
  if (outcome.status === 'pending') return { orderId, status: 'pending', message: SETTLE_WORDS.pending }
  const words =
    outcome.reason === 'charged_without_order'
      ? SETTLE_WORDS.refunding
      : outcome.reason === 'refunded'
        ? SETTLE_WORDS.membership_refunded
        : outcome.reason === 'membership_not_set_up'
          ? SETTLE_WORDS.membership_not_set_up
          : outcome.reason === 'card_not_confirmed'
            ? SETTLE_WORDS.card_not_confirmed
            : SETTLE_WORDS.not_paid
  return { orderId, status: 'not_paid', message: words }
}

/** The order and its pending record, as settle reads it (no lock: T2 and the undo lock it and re-check it). */
export async function readWebsiteOrder(db: Db, orderId: string): Promise<OrderRow | null> {
  return (await db.query<OrderRow>('SELECT customer_id, payment_status, order_source, reader_payment FROM orders WHERE id = $1::uuid', [orderId]))[0] ?? null
}

/**
 * W89a plan risk 1: Stripe's notice of a payment for a website order already undone. Read live, a success that names
 * this order as a website payment goes to T2, which finds the order gone and records it (`order.charge_without_order`),
 * so reconcile's late refund gives it back in full, once (`<orderId>:refund-reader`), as a reader's late payment is.
 * Anything else is the undone order's own: nothing to do. W89d: a membership order's compensation refunded its payment
 * under that same key, so the late refund finds it refunded already and sends nothing (W13a).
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
  return recordForTheLateRefund(db, orderId, paymentIntent, options)
}

/**
 * A payment that succeeded for an order that is gone: T2 finds it gone and records it (`order.charge_without_order`) for
 * reconcile's late refund, which gives it back in full once (or, W89d, finds a membership compensation's refund under
 * the same key and sends nothing more). With no payment (a card-save), nothing was taken: gone.
 */
async function recordForTheLateRefund(db: Db, orderId: string, paymentIntent: Stripe.PaymentIntent | null, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  if (!paymentIntent) return { status: 'not_paid', reason: 'gone' }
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

/** W89d: a card-save's states Stripe will still cancel (its docs: waiting for its card, its confirmation or its customer). */
const SETUP_CANCELLABLE: readonly string[] = ['requires_payment_method', 'requires_confirmation', 'requires_action']

/**
 * W89d (L2 for a card-save): a membership's card-save the customer never confirmed, cancelled as the reader's intent is:
 * read (already given), cancel, and if the cancel fails read again (it may have been confirmed meanwhile: finished
 * instead). A card-save takes no money, so a cancelled one leaves nothing to put back.
 */
async function cancelSetup(
  stripe: StripeClient,
  setupIntent: Stripe.SetupIntent,
  timing: StripeTiming | undefined
): Promise<{ kind: 'succeeded'; setupIntent: Stripe.SetupIntent } | { kind: 'cancelled'; status: string } | { kind: 'unclear'; message: string }> {
  if (setupIntent.status === 'canceled') return { kind: 'cancelled', status: 'canceled' }
  if (!SETUP_CANCELLABLE.includes(setupIntent.status)) return { kind: 'unclear', message: `The card-save cannot be cancelled in status ${setupIntent.status}` }
  try {
    await stripe.setupIntents.cancel(setupIntent.id, undefined, sendOptions(timing))
    return { kind: 'cancelled', status: setupIntent.status }
  } catch (cancelError) {
    try {
      const latest = await readSetup(stripe, setupIntent.id, timing)
      if (latest.status === 'succeeded') return { kind: 'succeeded', setupIntent: latest }
      if (latest.status === 'canceled') return { kind: 'cancelled', status: 'canceled' }
    } catch {
      // The cancel's own error, below.
    }
    return { kind: 'unclear', message: stripeMessage(cancelError) ?? 'The card-save could not be cancelled.' }
  }
}

/**
 * W89d (W89a plan L10): a membership with nothing to pay today, by its card-save: succeeded, its membership finished
 * (finaliseWebsiteMembership); processing, left; anything else cancelled (cancelSetup) and the order undone, as a
 * payment never confirmed is. Stripe's notice is about payments only, so it never gets here (`payment_intent.succeeded`);
 * the page and reconcile do.
 */
async function settleWebsiteSetup(db: Db, stripe: StripeClient, orderId: string, record: WebsiteSnapshot, setupIntentId: string, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  let setupIntent: Stripe.SetupIntent
  try {
    setupIntent = await readSetup(stripe, setupIntentId, options.timing)
  } catch (err) {
    if (isMissing(err)) {
      // Stripe answers 404 to a key of the other mode (W11a): "never existed" only in its own.
      const sameMode = typeof record.livemode === 'boolean' && record.livemode === stripe.keyLivemode
      if (!sameMode || options.caller === 'webhook') return { status: 'pending', reason: sameMode ? 'not_found' : 'other_mode', detail: setupIntentId }
      return undoWebsiteOrder(db, stripe, orderId, `Stripe has no card-save ${setupIntentId} for this website order.`, options)
    }
    return { status: 'pending', reason: 'unclear', detail: stripeMessage(err) ?? explain(err) }
  }
  if (setupIntent.status === 'succeeded') return finaliseWebsiteMembership(db, stripe, orderId, record, { setup: setupIntent }, options)
  if (options.caller === 'webhook') return { status: 'pending', reason: 'not_succeeded', detail: setupIntent.status }
  if (setupIntent.status === 'processing') return { status: 'pending', reason: 'processing', detail: setupIntentId }
  const settled = await cancelSetup(stripe, setupIntent, options.timing)
  if (settled.kind === 'succeeded') return finaliseWebsiteMembership(db, stripe, orderId, record, { setup: settled.setupIntent }, options)
  if (settled.kind === 'unclear') return { status: 'pending', reason: 'unclear', detail: settled.message }
  const undone = await undoWebsiteOrder(db, stripe, orderId, `The website card-save ${setupIntentId} wasn't completed (${settled.status}): cancelled, and the order undone.`, options)
  return undone.status === 'not_paid' && undone.reason === 'undone' ? { status: 'not_paid', reason: 'card_not_confirmed' } : undone
}

/**
 * W89d2 (S2): what ended an order that is gone, from its audit rows (by order id, one read): a compensation that
 * refunded what it took (`order.compensate`, done, the undo's row: membership.ts) is `refunded`; a payment that went
 * through after the order was undone (`order.charge_without_order`, T2's row, refunded by reconcile) is
 * `charged_without_order`; anything else (never paid, or no row of either) is `gone`, as before. The compensation
 * first: its refund is the one the late refund then finds made, under the same key. W89e (W89d2 needs-decision 1, the
 * lead's yes): a compensation done that refunded nothing (a membership with nothing to pay today, only its card saved)
 * is `membership_not_set_up`, the words the press that compensated answered.
 *
 * W92z2 (the W92z audit's M-settle): `theirs` is whether the gone order was the asking customer's own (`$2`): its
 * `order.create` row, T1's (website-order.ts), is written as that customer. The signed-in customer's page is told an
 * ending only for an order of their own; anyone else's order, and an id that was never an order, are not theirs.
 */
const GONE_ORDER_ENDING_SQL = `
SELECT
  EXISTS (SELECT 1 FROM audit_log a
          WHERE a.action = 'order.create' AND a.entity_type = 'order' AND a.entity_id = $1
            AND a.actor_type = 'customer' AND a.actor_id = $2) AS theirs,
  EXISTS (SELECT 1 FROM audit_log a
          WHERE a.action = 'order.compensate' AND a.entity_type = 'order' AND a.entity_id = $1
            AND a.details->>'state' = 'done' AND jsonb_array_length(COALESCE(a.details->'refunded', '[]'::jsonb)) > 0) AS refunded,
  EXISTS (SELECT 1 FROM audit_log a
          WHERE a.action = 'order.compensate' AND a.entity_type = 'order' AND a.entity_id = $1
            AND a.details->>'state' = 'done' AND jsonb_array_length(COALESCE(a.details->'refunded', '[]'::jsonb)) = 0) AS not_set_up,
  EXISTS (SELECT 1 FROM audit_log a
          WHERE a.action = 'order.charge_without_order' AND a.entity_type = 'order' AND a.entity_id = $1) AS charged_without_order`

/**
 * How an order that is gone ended. `ownedBy` (the signed-in customer's page): an order that wasn't theirs, or an id that
 * never was an order, is no website order of theirs (not found), as another customer's order that still exists is, so
 * the answer never says whether an order existed, nor how someone else's ended (M-settle). With no `ownedBy` (a guest's
 * page, whose link token proved the order; reconcile) the ending is told as before.
 */
async function goneOrderEnding(db: Db, orderId: string, ownedBy: string | undefined): Promise<WebsiteSettleOutcome> {
  const [ended] = await db.query<{ theirs: boolean; refunded: boolean; not_set_up: boolean; charged_without_order: boolean }>(GONE_ORDER_ENDING_SQL, [orderId, ownedBy ?? null])
  if (ownedBy !== undefined && !ended?.theirs) return { status: 'not_website' }
  if (ended?.refunded) return { status: 'not_paid', reason: 'refunded' }
  if (ended?.not_set_up) return { status: 'not_paid', reason: 'membership_not_set_up' }
  if (ended?.charged_without_order) return { status: 'not_paid', reason: 'charged_without_order' }
  return { status: 'not_paid', reason: 'gone' }
}

/** POST /api/v1/{customer|shop}/orders/:orderId/settle, Stripe's notice and reconcile: how the order's payment ended. */
export async function settleWebsiteOrder(db: Db, stripe: StripeClient, orderId: string, options: WebsiteSettleOptions): Promise<WebsiteSettleOutcome> {
  const row = await readWebsiteOrder(db, orderId)
  // W89d2 (S2): the page (either route) settling an order another press refunded and undid hears what happened to it.
  // W92z2 (M-settle): the signed-in customer's page only when the order was theirs.
  if (!row) return options.paymentIntentId ? paidForUndoneOrder(db, stripe, orderId, options.paymentIntentId, options) : goneOrderEnding(db, orderId, options.ownedBy)
  const record = row.reader_payment
  // A website order: its record says so, or (nothing was left to pay, so it has none) it came from the website.
  const website = record?.method === 'website' || (record === null && row.order_source === 'online')
  if (!website || (options.ownedBy !== undefined && row.customer_id !== options.ownedBy)) return { status: 'not_website' }
  if (PAID_STATUSES.includes(row.payment_status)) return { status: 'paid', reason: 'already_paid' }
  if (row.payment_status !== 'pending' || record?.method !== 'website') return { status: 'not_paid', reason: 'not_pending' }
  // W89d: a membership whose money is being put back: only its compensation (reconcile) finishes it.
  if (record.compensation) return { status: 'pending', reason: 'compensating' }
  // W89d (W89a plan L10): a membership with nothing to pay today: its card-save.
  if (record.setup_intent_id) return settleWebsiteSetup(db, stripe, orderId, record, record.setup_intent_id, options)
  const intentId = record.payment_intent_id
  // Its intent's answer was never written onto it: reconcile finds it in Stripe by the order's id.
  if (!intentId) return { status: 'pending', reason: 'no_intent' }

  let paymentIntent: Stripe.PaymentIntent
  try {
    // W89d: a membership's with its card; W89d2 (S5): a card to save too (so its check reads nothing more).
    paymentIntent = await readPayment(stripe, intentId, options.timing, Boolean(record.membership) || record.save_card)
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
