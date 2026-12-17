// Brief W110 (Wayne, 16 Dec 2026): a membership that came from Wix with no card here, until its member adds one.
//
// Wix keeps its members' cards, so an imported membership has no Stripe subscription. It is WAITING FOR A CARD while it has
// its Wix order's id, no subscription and no last day (WAITING_SQL). It is used like any other until its renewal date
// (`next_renewal_date`, the day Wix would have taken the next payment).
//
// A card added by a press (the website's Add card, or staff's on the reader: customers/saved-card.ts) starts it:
//   K1 (the press's own transaction, with the card): `leaveFirstPayments`, one `started` record for each waiting membership
//      of the customer's. A card that was saved before the import, or at the checkout, starts nothing: nobody has said this
//      membership may be charged to it.
//   S1 one subscription, under a Stripe key from the record:
//        before the renewal (noon in London on its date, as a payment date change sets: payment-date.ts): a trial until
//          then, so nothing is taken today and the first payment is on that day;
//        after it: the month that was due is charged at once. The subscription starts on the renewal date and keeps its
//          day of the month (Stripe's own day-of-month anchor: 31 January, 28 February, 31 March).
//   W3 one transaction: the subscription on the membership, the record `made` and, when a month was charged, the webhook's
//      own membership_mark_paid (paid up, its bookings confirmed again, the next month's credits). The webhook can't do it:
//      its event can arrive before the membership has the subscription, and is then nobody's. From here the membership is
//      like any other.
//   The bank said no: the record ends `declined`. The card stays saved, and another press tries again.
//   Stripe said no for another reason (the plan's price isn't in Stripe...): `refused`, tried again each hour, shown to staff.
//   No clear answer: the record stays open. Reconcile sends the same request again under the same key, so it can never make
//      two; after 23 hours, when Stripe may have forgotten the key, it looks for the subscription by the record's id first.
//
// No card by the renewal (`missRenewal`, reconcile's): what the webhook does for a renewal that fails
// (membership_mark_payment_failed), by the membership's id: past due, and its credit bookings after the paid days need
// paying for. Three days later (NO_CARD_DAYS, as long as Stripe tries a failed renewal) it ends (`endUnpaid`). Neither asks
// Stripe anything. Nothing happens to one while a card is being set up for it.
//
// W110b: neither happens while the Wix emails are off (`email_settings.wix_emails`), so no member loses a membership, or has a
// booking to pay for, before they have been told. Until then one past its renewal only waits, with its payment due. The
// three days start at the first run with the emails on and the renewal come (`membership.no_card`'s moment), never at the import.
// Example: imported on the 19th with a payment due on the 15th, and the emails turned on at 10:00 on the 21st: it ends at 10:00 on the 24th.
// Turned off again, nothing more starts or ends until they are back on.
//
// The record is audit rows (`membership.first_payment`), as left.ts and retry-payment.ts keep theirs: `started` opens it, with
// everything the request is made of; `held` is a note on an open one; `made`, `declined`, `refused` and `replaced` end it.
import 'server-only'
import { randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { audit } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import { followSavedCard, lockCustomerForCardSteps, type CardStepsLeft } from '@/server/rules/customers/card-steps'
import { oweMembershipPayment, queueBookingsToPayOf, queueUnpaidEnded } from '@/server/rules/email/payment-emails'
import { WIX_EMAILS_ON_SQL } from '@/server/rules/email/wix-emails'
import { pence } from '@/server/rules/orders/collect-saved-card'
import { addMonthsToIsoDate } from '@/server/rules/time/london-time'
import type { StripeClient } from '@/server/stripe/client'
import { NoTimeLeft, sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'
import type { StepBy } from './left'
import { londonDateOfSeconds, londonNoonSeconds } from './payment-date'
import { SCHEDULED_JOIN } from './renews-on-sql'
import { CARD_BEING_SET_UP_SQL, FIRST_PAYMENT_ACTION, NO_CARD_ACTION, NO_CARD_DAYS, NO_CARD_SINCE_SQL, OPEN_SQL, RECORDS, RENEWAL_MOMENT, STILL_OPEN, WAITING_SQL } from './waiting-sql'

export const NO_CARD_ENDED_ACTION = 'membership.ended_no_card'
/** The subscription's metadata: the record it was made for. */
export const FIRST_PAYMENT_METADATA = 'first_payment_id'
/** Stripe may forget a key after 24 hours (as orders/membership.ts, REFUND_KEY_LIFE_HOURS). */
const KEY_LIFE_HOURS = 23
/** How long a refusal that isn't the bank's waits for the next try. */
const REFUSED_AGAIN_MINUTES = 60
const MAX_PER_RUN = 10

const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"
// --- The record

/** Everything the request is made of, so every send of a record is the same. */
export interface FirstPayment {
  startId: string
  membershipId: string
  customerId: string
  stripeCustomerId: string
  paymentMethodId: string
  planId: string
  planName: string
  priceId: string
  /** The month's price, money text. */
  amount: string
  billing: 'monthly' | 'yearly'
  /** The renewal date it is for, YYYY-MM-DD. */
  renewal: string
  /** `later`: nothing until the renewal. `now`: the month that was due, at once. */
  charge: 'later' | 'now'
}

interface WaitingRow {
  id: string
  customer_id: string
  plan_id: string
  plan_name: string
  billing_frequency: string | null
  renewal: string
  price_id: string | null
  amount: string | null
  stripe_customer_id: string | null
  saved_payment_method_id: string | null
  passed: boolean
  open: boolean
}

/** W96: a change of plan waiting for this first payment (monthly to yearly) is what it takes: the subscription is made on it. */
const WAITING_ROWS_SQL = `
SELECT m.id, m.customer_id, p.id AS plan_id, p.name AS plan_name, COALESCE(s.to_billing, m.billing_frequency) AS billing_frequency, m.next_renewal_date::text AS renewal,
       CASE WHEN COALESCE(s.to_billing, m.billing_frequency) = 'yearly' THEN p.stripe_price_id_yearly ELSE p.stripe_price_id END AS price_id,
       (CASE WHEN COALESCE(s.to_billing, m.billing_frequency) = 'yearly' THEN p.price_yearly ELSE p.price_monthly END)::numeric(10,2)::text AS amount,
       c.stripe_customer_id, c.saved_payment_method_id, now() >= ${RENEWAL_MOMENT('m')} AS passed, ${OPEN_SQL('m')} AS open
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  ${SCHEDULED_JOIN('m', 's')}
  JOIN membership_plans p ON p.id = COALESCE(s.to_plan_id, m.plan_id)
 WHERE m.customer_id = $1::uuid AND ($2::uuid IS NULL OR m.id = $2::uuid) AND ${WAITING_SQL('m')} AND m.next_renewal_date IS NOT NULL
 ORDER BY m.id`
const LOCK_WAITING_SQL = `SELECT m.id FROM customer_memberships m WHERE m.customer_id = $1::uuid AND m.wix_order_id IS NOT NULL ORDER BY m.id FOR NO KEY UPDATE`

const recordRow = (state: string, start: Pick<FirstPayment, 'startId' | 'membershipId'>, by: StepBy, more: Record<string, unknown>) => ({
  actorType: by.actor.type,
  actorId: by.actor.id,
  action: FIRST_PAYMENT_ACTION,
  entityType: 'membership',
  entityId: start.membershipId,
  requestId: by.requestId,
  details: { state, startId: start.startId, ...more },
})

/** One `started` record for a waiting membership, on the customer's saved card. The caller holds the customer's lock. */
async function leaveOne(tx: Tx, row: WaitingRow, by: StepBy): Promise<FirstPayment | null> {
  if (row.open || !row.stripe_customer_id || !row.saved_payment_method_id) return null
  const facts = {
    customerId: row.customer_id,
    stripeCustomerId: row.stripe_customer_id,
    paymentMethodId: row.saved_payment_method_id,
    planId: row.plan_id,
    planName: row.plan_name,
    priceId: row.price_id ?? '',
    amount: row.amount ?? '',
    billing: row.billing_frequency === 'yearly' ? 'yearly' : 'monthly',
    renewal: row.renewal,
    charge: row.passed ? 'now' : 'later',
  } satisfies Omit<FirstPayment, 'startId' | 'membershipId'>
  const start: FirstPayment = { startId: randomUUID(), membershipId: row.id, ...facts }
  await audit.record(tx, recordRow('started', start, by, facts))
  return start
}

/**
 * K1's part (customers/saved-card.ts), after the card is on the customer's row and under their lock: a record for each
 * membership of theirs waiting for one. One whose record is still open gets no second: it is sent again first.
 */
export async function leaveFirstPayments(tx: Tx, customerId: string, by: StepBy): Promise<string[]> {
  await tx.query(LOCK_WAITING_SQL, [customerId])
  const rows = await tx.query<WaitingRow>(WAITING_ROWS_SQL, [customerId, null])
  for (const row of rows) await leaveOne(tx, row, by)
  return rows.map((row) => row.id)
}

const OPEN_RECORD_SQL = `
SELECT fs.details, fs.at < now() - interval '${KEY_LIFE_HOURS} hours' AS old
  FROM customer_memberships m JOIN audit_log fs ON ${STILL_OPEN('m', 'fs')}
 WHERE m.id = $1::uuid
 ORDER BY fs.at DESC LIMIT 1`

async function openRecord(q: Queryable, membershipId: string): Promise<{ start: FirstPayment; old: boolean } | null> {
  const [row] = await q.query<{ details: FirstPayment | string; old: boolean }>(OPEN_RECORD_SQL, [membershipId])
  if (!row) return null
  const details = typeof row.details === 'string' ? (JSON.parse(row.details) as FirstPayment) : row.details
  return { start: { ...details, membershipId }, old: row.old }
}

// --- Stripe

/** The subscription's request, from the record alone. */
export function firstPaymentRequest(start: FirstPayment): Stripe.SubscriptionCreateParams {
  const moment = londonNoonSeconds(start.renewal)
  const at = new Date(moment * 1000)
  const when: Partial<Stripe.SubscriptionCreateParams> =
    start.charge === 'later'
      ? { trial_end: moment }
      : start.billing === 'yearly'
        ? { backdate_start_date: moment, billing_cycle_anchor: londonNoonSeconds(addMonthsToIsoDate(start.renewal, 12)) }
        : { backdate_start_date: moment, billing_cycle_anchor_config: { day_of_month: at.getUTCDate(), hour: at.getUTCHours(), minute: 0, second: 0 } }
  return {
    customer: start.stripeCustomerId,
    items: [{ price: start.priceId }],
    default_payment_method: start.paymentMethodId,
    ...when,
    off_session: true,
    payment_behavior: 'error_if_incomplete',
    metadata: {
      supabase_customer_id: start.customerId,
      membership_plan_id: start.planId,
      billing_frequency: start.billing,
      [FIRST_PAYMENT_METADATA]: start.startId,
    },
    expand: ['latest_invoice'],
  }
}

type Answer =
  | { kind: 'made'; subscription: Stripe.Subscription }
  | { kind: 'declined' | 'refused'; message: string }
  /** No clear answer: it may have been made. */
  | { kind: 'unclear'; message: string }

const said = (err: unknown): string => (err instanceof NoTimeLeft ? err.message : readStripeFailure(err).message)

/** Why this record can't be sent as it is, read from Stripe's own price; null when it can. */
async function priceRefusal(stripe: StripeClient, start: FirstPayment, timing: StripeTiming | undefined): Promise<string | null> {
  if (!start.priceId || !start.amount) return `${start.planName} has no price in Stripe.`
  const price = await stripe.prices.retrieve(start.priceId, undefined, sendOptions(timing))
  const interval = start.billing === 'yearly' ? 'year' : 'month'
  if (!price.active) return `${start.planName}’s price is switched off in Stripe.`
  if (price.currency !== 'gbp' || price.recurring?.interval !== interval || price.unit_amount !== pence(Number(start.amount))) {
    return `${start.planName}’s price in Stripe isn’t £${start.amount} a ${interval}.`
  }
  return null
}

async function send(stripe: StripeClient, start: FirstPayment, timing: StripeTiming | undefined): Promise<Answer> {
  // The month that was due is charged only while it is still the month running: past that, a person decides.
  if (start.charge === 'now' && Date.now() / 1000 >= londonNoonSeconds(addMonthsToIsoDate(start.renewal, start.billing === 'yearly' ? 12 : 1))) {
    return { kind: 'refused', message: 'The payment was due more than a month ago, so it wasn’t taken.' }
  }
  try {
    const refusal = await priceRefusal(stripe, start, timing)
    if (refusal) return { kind: 'refused', message: refusal }
  } catch (err) {
    return readStripeFailure(err).outcome === 'definite' ? { kind: 'refused', message: said(err) } : { kind: 'unclear', message: said(err) }
  }
  let last = ''
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const options = sendOptions(timing, { idempotencyKey: stripeIdempotencyKey(start.startId, 'subscription') })
      return { kind: 'made', subscription: await stripe.subscriptions.create(firstPaymentRequest(start), options) }
    } catch (err) {
      if (err instanceof NoTimeLeft) return { kind: 'unclear', message: last || err.message }
      const failure = readStripeFailure(err)
      if (failure.outcome === 'definite') {
        const bank = err instanceof Stripe.errors.StripeCardError || failure.code === 'authentication_required'
        return { kind: bank ? 'declined' : 'refused', message: failure.message }
      }
      last = failure.message
    }
  }
  return { kind: 'unclear', message: last }
}

/** The subscription a record made, looked for by its id: Stripe's list is always up to date. */
async function findMade(stripe: StripeClient, start: FirstPayment, timing: StripeTiming | undefined): Promise<Stripe.Subscription | null> {
  let after: string | undefined
  for (;;) {
    const page: Stripe.ApiList<Stripe.Subscription> = await stripe.subscriptions.list(
      { customer: start.stripeCustomerId, status: 'all', limit: 100, expand: ['data.latest_invoice'], ...(after ? { starting_after: after } : {}) },
      sendOptions(timing)
    )
    const found = page.data.find((one) => one.metadata?.[FIRST_PAYMENT_METADATA] === start.startId)
    if (found) return found
    after = page.data.at(-1)?.id
    if (!page.has_more || !after) return null
  }
}

// --- W3: what Stripe answered, written

const SET_SUBSCRIPTION_SQL = `UPDATE customer_memberships SET stripe_subscription_id = $2, updated_at = now() WHERE id = $1::uuid AND COALESCE(stripe_subscription_id, '') = ''`
const MARK_PAID_SQL = 'SELECT public.membership_mark_paid(p_stripe_subscription_id => $1::text, p_period_end => to_timestamp($2::double precision)) AS data'

/** The customer's lock, then the membership's: as every action that leaves a card step takes them. */
async function lock(tx: Tx, start: FirstPayment): Promise<void> {
  await lockCustomerForCardSteps(tx, start.customerId)
  await tx.query(LOCK_WAITING_SQL, [start.customerId])
}
const isOpen = async (tx: Tx, start: FirstPayment): Promise<boolean> => (await openRecord(tx, start.membershipId))?.start.startId === start.startId

/** The subscription on the membership. Answers the card steps to send when the customer's card has changed since. */
async function recordMade(db: Db, start: FirstPayment, subscription: Stripe.Subscription, by: StepBy): Promise<CardStepsLeft | null> {
  const periodEnd = subscription.items.data[0]?.current_period_end ?? null
  const invoice = typeof subscription.latest_invoice === 'object' ? subscription.latest_invoice : null
  const written = await db.transaction(async (tx) => {
    await lock(tx, start)
    // Another run, or the press itself, has written it already.
    if (!(await isOpen(tx, start))) return { now: false, steps: null }
    await tx.query(SET_SUBSCRIPTION_SQL, [start.membershipId, subscription.id])
    // Or a trial that had already ended, and been paid, by the time this was written: its notices found no membership.
    const ranOut = start.charge === 'later' && subscription.status === 'active' && periodEnd !== null && londonDateOfSeconds(periodEnd) > start.renewal
    if (start.charge === 'now' || ranOut) {
      if (periodEnd === null) throw new Error(`The subscription ${subscription.id} has no billing period.`)
      await tx.query(MARK_PAID_SQL, [subscription.id, periodEnd])
    }
    await audit.record(tx, recordRow('made', start, by, { subscriptionId: subscription.id, charge: start.charge, status: subscription.status, amountPaid: invoice?.amount_paid ?? null, invoice: invoice?.id ?? null }))
    const [card] = await tx.query<{ now: string | null }>('SELECT saved_payment_method_id AS now FROM customers WHERE id = $1::uuid', [start.customerId])
    return { now: true, steps: card?.now && card.now !== start.paymentMethodId ? await followSavedCard(tx, start.customerId, by) : null }
  })
  if (written.now && start.charge === 'now' && invoice?.id && invoice.amount_paid > 0) {
    // Its receipt, as every renewal has one (held, as every email about it is, until Wayne has turned them on).
    await oweMembershipPayment(db, {
      kind: 'renewed',
      subscriptionId: subscription.id,
      invoice: invoice.id,
      number: invoice.number,
      amount: (invoice.amount_paid / 100).toFixed(2),
      from: start.renewal,
      until: periodEnd === null ? null : londonDateOfSeconds(periodEnd),
    }).catch((err: unknown) => console.error(`The receipt of ${invoice.id} wasn't queued:`, err))
  }
  return written.steps
}

/**
 * The record ended. `again`: another record in its place, when the membership is still waiting and the request would now be
 * a different one (the customer's card has changed, the renewal has passed, the price has) or has to be made afresh.
 */
async function endRecord(db: Db, start: FirstPayment, state: 'declined' | 'refused' | 'replaced', message: string, by: StepBy): Promise<{ again: boolean }> {
  return db.transaction(async (tx) => {
    await lock(tx, start)
    if (!(await isOpen(tx, start))) return { again: false }
    await audit.record(tx, recordRow(state, start, by, { message }))
    const [row] = await tx.query<WaitingRow>(WAITING_ROWS_SQL, [start.customerId, start.membershipId])
    if (!row) return { again: false }
    const otherCard = row.saved_payment_method_id !== start.paymentMethodId
    const otherRequest = otherCard || (row.passed ? 'now' : 'later') !== start.charge || row.price_id !== (start.priceId || null) || row.amount !== (start.amount || null)
    // A card the bank refused is never charged again by itself: only another card, or another press.
    if (state === 'replaced' || (state === 'declined' ? otherCard : otherRequest)) return { again: (await leaveOne(tx, { ...row, open: false }, by)) !== null }
    return { again: false }
  })
}

export type FirstPaymentOutcome =
  /** The subscription is there. `steps`: a newer card it is still to be moved to. */
  | { kind: 'made'; charge: 'later' | 'now'; steps: CardStepsLeft | null }
  | { kind: 'declined' | 'refused'; charge: 'later' | 'now'; amount: string; message: string }
  | { kind: 'unclear'; message: string }
  /** No record is open: there is nothing to do. */
  | { kind: 'none' }

/**
 * The membership's open record, taken to its end: sent under its own key (so twice is once), and what Stripe answered
 * written. The press's, straight after its commit, and reconcile's. Never throws for anything Stripe says.
 */
export async function sendFirstPayment(db: Db, stripe: StripeClient, membershipId: string, options: StepBy & { timing?: StripeTiming | undefined }): Promise<FirstPaymentOutcome> {
  const by: StepBy = { actor: options.actor, requestId: options.requestId }
  let outcome: FirstPaymentOutcome = { kind: 'none' }
  // A record that ends with another in its place is followed by that one: an older card's, then the newest's.
  for (let turn = 0; turn < 3; turn += 1) {
    const record = await openRecord(db, membershipId)
    if (!record) return outcome
    const { start } = record
    let answer: Answer
    if (record.old) {
      try {
        const found = await findMade(stripe, start, options.timing)
        if (!found) {
          if (!(await endRecord(db, start, 'replaced', 'Stripe has no subscription for it', by)).again) return outcome
          continue
        }
        answer = { kind: 'made', subscription: found }
      } catch (err) {
        answer = { kind: 'unclear', message: said(err) }
      }
    } else answer = await send(stripe, start, options.timing)

    if (answer.kind === 'made') return { kind: 'made', charge: start.charge, steps: await recordMade(db, start, answer.subscription, by) }
    if (answer.kind === 'unclear') {
      const { message } = answer
      await db.transaction((tx) => audit.record(tx, recordRow('held', start, by, { message })))
      return { kind: 'unclear', message }
    }
    outcome = { kind: answer.kind, charge: start.charge, amount: start.amount, message: answer.message }
    if (!(await endRecord(db, start, answer.kind, answer.message, by)).again) return outcome
  }
  return outcome
}

// --- Reconcile's

const newestRow = (m: string): string => `(SELECT max(fn.at) FROM audit_log fn WHERE ${RECORDS(m, 'fn')})`

/** Records to take further: open ones left alone for the window, and refusals an hour old. The longest left alone first. */
export const FIRST_PAYMENTS_DUE_SQL = `
SELECT m.id, ${OPEN_SQL('m')} AS open FROM customer_memberships m
 WHERE ${CARD_BEING_SET_UP_SQL('m')}
   AND ${newestRow('m')} < now() - CASE WHEN ${OPEN_SQL('m')} THEN make_interval(mins => $1::int) ELSE interval '${REFUSED_AGAIN_MINUTES} minutes' END
 ORDER BY ${newestRow('m')}, m.id
 LIMIT ${MAX_PER_RUN}`

export interface FirstPaymentDue {
  id: string
  open: boolean
}
export const firstPaymentsDue = (db: Queryable, windowMinutes: number): Promise<FirstPaymentDue[]> => db.query<FirstPaymentDue>(FIRST_PAYMENTS_DUE_SQL, [windowMinutes])

/** One of them. A refusal is made afresh first: its key would only give the same answer. */
export async function settleFirstPayment(db: Db, stripe: StripeClient, due: FirstPaymentDue, options: StepBy & { timing?: StripeTiming | undefined }): Promise<FirstPaymentOutcome> {
  if (!due.open) {
    await db.transaction(async (tx) => {
      const [owner] = await tx.query<{ customer_id: string }>('SELECT customer_id FROM customer_memberships WHERE id = $1::uuid', [due.id])
      if (!owner) return
      await lockCustomerForCardSteps(tx, owner.customer_id)
      await tx.query(LOCK_WAITING_SQL, [owner.customer_id])
      const [row] = await tx.query<WaitingRow>(WAITING_ROWS_SQL, [owner.customer_id, due.id])
      if (row) await leaveOne(tx, row, { actor: options.actor, requestId: options.requestId })
    })
  }
  return sendFirstPayment(db, stripe, due.id, options)
}

const MISSED = (m: string): string => `${WIX_EMAILS_ON_SQL} AND ${WAITING_SQL(m)} AND ${m}.subscription_status = 'active' AND now() >= ${RENEWAL_MOMENT(m)} AND NOT ${CARD_BEING_SET_UP_SQL(m)}`
const LAPSED = (m: string): string => `${WIX_EMAILS_ON_SQL} AND ${WAITING_SQL(m)} AND ${m}.subscription_status = 'past_due' AND NOT ${CARD_BEING_SET_UP_SQL(m)}
   AND ${NO_CARD_SINCE_SQL(m)} < now() - interval '${NO_CARD_DAYS} days'`

const MISSED_SQL = `SELECT m.id FROM customer_memberships m WHERE ${MISSED('m')} ORDER BY m.next_renewal_date, m.id LIMIT ${MAX_PER_RUN}`
const LAPSED_SQL = `SELECT m.id FROM customer_memberships m WHERE ${LAPSED('m')} ORDER BY m.next_renewal_date, m.id LIMIT ${MAX_PER_RUN}`
const LOCK_SQL = 'SELECT id FROM customer_memberships WHERE id = $1::uuid FOR UPDATE'
/** Read in its own statement, after the lock. */
const STILL_MISSED_SQL = `SELECT m.next_renewal_date::text AS renewal, (m.next_renewal_date - 1)::text AS covered FROM customer_memberships m WHERE m.id = $1::uuid AND ${MISSED('m')}`
const STILL_LAPSED_SQL = `SELECT m.next_renewal_date::text AS renewal, LEAST(m.next_renewal_date - 1, ${TODAY})::text AS covered FROM customer_memberships m WHERE m.id = $1::uuid AND ${LAPSED('m')}`
const FLAG_SQL = 'SELECT public.flag_uncovered_credit_bookings($1::uuid, $2::date) AS flagged'

/** Waiting memberships whose renewal has come with no card, and those that missed it three days ago. None while the Wix emails are off. */
export async function unpaidWaiting(db: Queryable): Promise<{ missed: string[]; lapsed: string[] }> {
  const missed = await db.query<{ id: string }>(MISSED_SQL)
  const lapsed = await db.query<{ id: string }>(LAPSED_SQL)
  return { missed: missed.map((row) => row.id), lapsed: lapsed.map((row) => row.id) }
}

type Written = { done: true; renewal: string; bookingsFlagged: number } | { done: false }

async function underLock(db: Db, membershipId: string, stillSql: string, by: StepBy, action: string, setSql: string, email: (tx: Tx, flagged: number) => Promise<unknown>): Promise<Written> {
  return db.transaction(async (tx) => {
    await tx.query(LOCK_SQL, [membershipId])
    const [due] = await tx.query<{ renewal: string; covered: string }>(stillSql, [membershipId])
    if (!due) return { done: false as const }
    await tx.query(setSql, [membershipId, due.covered])
    const flagged = Number((await tx.query<{ flagged: number | string }>(FLAG_SQL, [membershipId, due.covered]))[0]?.flagged ?? 0)
    await audit.record(tx, {
      actorType: by.actor.type,
      actorId: by.actor.id,
      action,
      entityType: 'membership',
      entityId: membershipId,
      requestId: by.requestId,
      details: { renewal: due.renewal, coveredThrough: due.covered, bookingsFlagged: flagged },
    })
    await email(tx, flagged)
    return { done: true as const, renewal: due.renewal, bookingsFlagged: flagged }
  })
}

/** The renewal came and there is no card: as a renewal that failed. */
export const missRenewal = (db: Db, membershipId: string, by: StepBy): Promise<Written> =>
  underLock(db, membershipId, STILL_MISSED_SQL, by, NO_CARD_ACTION, "UPDATE customer_memberships SET subscription_status = 'past_due', updated_at = now() WHERE id = $1::uuid AND $2::date IS NOT NULL", (tx, flagged) =>
    flagged > 0 ? queueBookingsToPayOf(tx, membershipId) : Promise.resolve(null)
  )

/** Three days on, still none: it ends, its last day the one before the payment was due. */
export const endUnpaid = (db: Db, membershipId: string, by: StepBy): Promise<Written> =>
  underLock(db, membershipId, STILL_LAPSED_SQL, by, NO_CARD_ENDED_ACTION, "UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = $2::date, updated_at = now() WHERE id = $1::uuid", (tx) =>
    queueUnpaidEnded(tx, membershipId)
  )
