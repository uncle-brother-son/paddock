// Brief W94a (WQ255): the customer's membership payments, each with a receipt they can open in the account, since
// Stripe's own receipts go off at launch (contracts/membership-payments.ts). Two reads; nothing is written, here or in
// Stripe.
//
// Where the payments are (the brief's first step): nothing here writes a renewal down. The webhook's `invoice.paid`
// (app/api/stripe/webhook/dispatch.ts, recordInvoicePaid) only marks the membership paid (`membership_mark_paid`: its
// status, its next renewal date, its credits); `stripe_webhook_events` keeps a notice's outcome, never its amount, card
// or period; no audit row is written for a renewal. Only Stripe holds them, so they are read from Stripe, as the
// Membership page already reads a failed payment's next try (account-memberships.ts), and no table is added: a table
// would need a migration, a copy of every payment taken so far, and refund notices to stay right, where Stripe's own
// figures are always current (a refund made in Stripe's dashboard included).
//
// What is listed, newest first:
// - the first payment: the order that sold the membership took it (W13: the subscription's first invoice is made with
//   a coupon for what the order took), so it is that order's membership line, and opens the order's receipt;
// - a payment date change (W41), and the difference charged for a change of plan (W96): orders too, opening their receipts;
// - every invoice of the membership's subscription that Stripe shows paid by a payment it took (a PaymentIntent that
//   succeeded): a renewal (a failed one paid later, by Stripe's own retry or a press, is the same invoice: one
//   payment), a change of plan made in Stripe itself, anything else Stripe charged for it; and the first invoice too, when no paid order sold
//   the membership (an older sale) and Stripe took money for it. Each opens its own receipt, by the invoice's number.
// A failed attempt is no payment (its invoice isn't paid), and nor is a paid invoice with nothing taken (one a coupon
// or the customer's balance paid, W41's £0 one) or one marked paid in Stripe with no payment of Stripe's.
//
// W96: each payment is named by the plan it paid for, not the one the member has now: an order's by its line, a renewal's by the
// changes of plan finished before its invoice was made (`planAt`).
//
// Whose: the token's customer, while their account is open (a closed account has none), and only their memberships an
// unpaid order didn't sell (WQ103, as the Membership page). Stripe is asked only for those memberships' subscriptions,
// so a receipt's number is found only among their own payments: another customer's is not found, in the same words as
// one that doesn't exist.
//
// The card is the payment's own charge's; refunded is Stripe's `amount_refunded` on it (given back, or on its way back),
// as part or all of what was taken (no figure: L-A1). Stripe not answering in time fails the read (the page says so and
// offers Try again) rather than leave a payment out.
import 'server-only'
import type Stripe from 'stripe'
import type { MembershipPayment, MembershipPaymentsOutput, MembershipReceiptOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { londonDateOfSeconds } from '@/server/rules/memberships/payment-date'
import { ORDER_PAID_BY_CARD_SQL } from '@/server/rules/orders/order-view'
import { vatIncluded } from '@/server/rules/orders/vat'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { CUSTOMER_MEMBERSHIP_WORDS as WORDS } from './membership-words'
import { MEMBERSHIP_NOT_UNPAID_SQL, ORDER_WAS_PAID_SQL } from './sign-in'

/** The customer's memberships (`m`) the account shows, while their account (`c`) is open. */
const MINE_SQL = `m.customer_id = $1::uuid AND c.closed_at IS NULL AND ${MEMBERSHIP_NOT_UNPAID_SQL}`

/** Each membership with its plan, its subscription, and whether a paid order sold it (that order took the first payment). */
const MEMBERSHIPS_SQL = `
SELECT m.id, mp.name, m.billing_frequency, m.stripe_subscription_id, c.first_name, c.email,
       EXISTS (SELECT 1 FROM order_line_items l JOIN orders o ON o.id = l.order_id
                WHERE l.id = m.order_line_item_id AND ${ORDER_WAS_PAID_SQL}) AS first_by_order
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  JOIN membership_plans mp ON mp.id = m.plan_id
 WHERE ${MINE_SQL}
 ORDER BY m.start_date, m.created_at, m.id`

/**
 * The payments orders took for the memberships: the line that sold each, and each payment date change's and change of
 * plan's line (W96), on an order of the customer's that was paid. Its card when it took one (the order read's own test and card, orders/
 * order-view.ts), and whether the line has been given back since.
 */
const ORDER_PAYMENTS_SQL = `
WITH mine AS (
  SELECT m.id, m.order_line_item_id, m.plan_id
    FROM customer_memberships m
    JOIN customers c ON c.id = m.customer_id
   WHERE ${MINE_SQL}
), taken AS (
  SELECT 'first' AS kind, mine.plan_id, mine.order_line_item_id AS line_id FROM mine WHERE mine.order_line_item_id IS NOT NULL
  UNION ALL
  SELECT 'payment_date_change', mine.plan_id, l.id
    FROM mine
    JOIN membership_payment_date_changes d ON d.membership_id = mine.id AND d.order_id IS NOT NULL
    JOIN order_line_items l ON l.order_id = d.order_id AND l.item_type = 'membership'
  UNION ALL
  SELECT 'plan_change', mine.plan_id, l.id
    FROM mine
    JOIN membership_plan_changes pc ON pc.membership_id = mine.id AND pc.order_id IS NOT NULL
    JOIN order_line_items l ON l.order_id = pc.order_id AND l.item_type = 'membership'
)
SELECT t.kind, mp.name, o.id AS order_id, extract(epoch FROM o.created_at)::float8 AS paid_at, l.line_total::text AS amount,
       CASE WHEN ${ORDER_PAID_BY_CARD_SQL} THEN o.reader_payment->'card' END AS card,
       CASE WHEN l.refunded_at IS NOT NULL THEN 'full' WHEN l.card_refunded_amount > 0 THEN 'part' ELSE 'none' END AS refund
  FROM taken t
  JOIN order_line_items l ON l.id = t.line_id
  JOIN membership_plans mp ON mp.id = COALESCE(l.membership_plan_id, t.plan_id)
  JOIN orders o ON o.id = l.order_id
 WHERE o.customer_id = $1::uuid AND ${ORDER_WAS_PAID_SQL}`

/** W96: the changes of plan made to those memberships, the first first. `on`: a renewal's day; `finished_at`: the moment, in Stripe's seconds. */
const PLAN_CHANGES_SQL = `
SELECT pc.membership_id, pc.kind, pc.effective_date::text AS on, extract(epoch FROM pc.finished_at)::float8 AS finished_at,
       fp.name AS from_name, pc.from_billing, tp.name AS to_name, pc.to_billing
  FROM membership_plan_changes pc
  JOIN customer_memberships m ON m.id = pc.membership_id
  JOIN customers c ON c.id = m.customer_id
  JOIN membership_plans fp ON fp.id = pc.from_plan_id
  JOIN membership_plans tp ON tp.id = pc.to_plan_id
 WHERE ${MINE_SQL} AND pc.status = 'done'
 ORDER BY pc.finished_at, pc.created_at, pc.id`

interface MembershipRow {
  id: string
  name: string
  billing_frequency: string | null
  stripe_subscription_id: string | null
  first_name: string | null
  email: string
  first_by_order: boolean
}

interface PlanChangeRow {
  membership_id: string
  kind: 'upgrade' | 'same_price' | 'waiting' | 'renewal'
  on: string
  finished_at: number
  from_name: string
  from_billing: string
  to_name: string
  to_billing: string
}

interface OrderPaymentRow {
  kind: 'first' | 'payment_date_change' | 'plan_change'
  name: string
  order_id: string
  paid_at: number
  amount: string
  card: { brand?: string | null; last4?: string | null; wallet?: string | null } | null
  refund: MembershipPayment['refund']
}

type Card = NonNullable<MembershipPayment['card']>

export interface MembershipPaymentsOptions {
  /** Made only when a membership has a subscription to read. */
  stripe: () => StripeClient
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  /** The clock (tests). */
  now?: () => number
}

/** Stripe lists 100 a page at most. A subscription with more paid invoices than these pages hold isn't read further. */
const PAGE = 100
const MAX_PAGES = 20
/** Payments read from Stripe at once (each payment's card and refunds is a read of its own). */
const AT_ONCE = 4

/** Whole pence as pounds and pence ("4500" to "45.00"). */
const poundsOfPence = (pence: number): string => `${Math.trunc(pence / 100)}.${String(pence % 100).padStart(2, '0')}`

const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))

/** The card an order kept (the order read's rule: one with neither a brand nor its last four is none). */
function orderCardOf(card: OrderPaymentRow['card']): Card | null {
  return card && (card.last4 || card.brand) ? { brand: card.brand ?? null, last4: card.last4 ?? null, wallet: card.wallet ?? null } : null
}

/** Every invoice of a subscription that Stripe shows paid, newest first, each with its payments. */
async function paidInvoices(stripe: StripeClient, subscriptionId: string, timing: StripeTiming): Promise<Stripe.Invoice[]> {
  const all: Stripe.Invoice[] = []
  let startingAfter: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params: Stripe.InvoiceListParams = { subscription: subscriptionId, status: 'paid', limit: PAGE, expand: ['data.payments'], ...(startingAfter ? { starting_after: startingAfter } : {}) }
    const listed = await stripe.invoices.list(params, sendOptions(timing))
    all.push(...listed.data)
    const last = listed.data.at(-1)
    if (!listed.has_more || !last) return all
    startingAfter = last.id
  }
  throw new Error(`More than ${PAGE * MAX_PAGES} paid invoices on ${subscriptionId}: not read further.`)
}

/**
 * What a paid invoice was for, or null when it is no payment to list: nothing taken, no number (a paid invoice always
 * has one), or the first invoice of a membership a paid order sold (the order's line is that payment).
 */
function kindOf(invoice: Stripe.Invoice, firstByOrder: boolean): MembershipPayment['kind'] | null {
  if (invoice.status !== 'paid' || !(invoice.amount_paid > 0) || !invoice.number) return null
  switch (invoice.billing_reason) {
    case 'subscription_create':
      return firstByOrder ? null : 'first'
    case 'subscription_cycle':
      return 'renewal'
    case 'subscription_update':
      return 'plan_change'
    default:
      return 'other'
  }
}

/** What Stripe took for an invoice: its payments that went through, each with its card and what of it went back. */
interface Taken {
  card: Card | null
  /** Pence of the invoice's payments given back, or on their way back. */
  refunded: number
}

/**
 * The invoice's payments that Stripe took (PaymentIntents that succeeded with money received), read with their charge:
 * null when there is none (marked paid in Stripe by hand: no payment of Stripe's).
 */
async function takenFor(stripe: StripeClient, invoice: Stripe.Invoice, timing: StripeTiming): Promise<Taken | null> {
  const ids = (invoice.payments?.data ?? []).map((payment) => idOf(payment.payment?.payment_intent)).filter((id): id is string => id !== null)
  let card: Card | null = null
  let refunded = 0
  let took = false
  for (const id of ids) {
    const intent = await stripe.paymentIntents.retrieve(id, { expand: ['latest_charge'] }, sendOptions(timing))
    if (intent.status !== 'succeeded' || !(intent.amount_received > 0)) continue
    took = true
    const charge = intent.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null
    const details = charge?.payment_method_details
    const used = details?.card ?? details?.card_present ?? null
    if (card === null && used && (used.last4 || used.brand)) card = { brand: used.brand ?? null, last4: used.last4 ?? null, wallet: details?.card?.wallet?.type ?? null }
    refunded += charge?.amount_refunded ?? 0
  }
  return took ? { card, refunded } : null
}

const refundOf = (refunded: number, paid: number): MembershipPayment['refund'] => (refunded <= 0 ? 'none' : refunded >= paid ? 'full' : 'part')

/** `run` over `items`, a few at a time, answers in the items' order. */
async function inTurns<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = []
  for (let from = 0; from < items.length; from += AT_ONCE) answers.push(...(await Promise.all(items.slice(from, from + AT_ONCE).map(run))))
  return answers
}

/** Stripe couldn't be read (no answer in time, a refusal, a page too many): the read fails rather than leave payments out. */
const unread = (err: unknown): ApiError =>
  new ApiError('PAYMENT_UNCONFIRMED', WORDS.paymentsUnread, { details: { reason: 'payments_unread' }, logDetail: err instanceof Error ? err.message : String(err) })

function clientOf(make: () => StripeClient): StripeClient {
  try {
    return make()
  } catch (err) {
    throw unread(err)
  }
}

/**
 * W96: the plan and billing an invoice made at `created` (Stripe's seconds) was for. A change waiting for the renewal counts from
 * that renewal's London day, whenever it was written here; any other, from its own moment.
 */
function planAt(row: MembershipRow, changes: readonly PlanChangeRow[], created: number): { name: string; billing: string | null } {
  const mine = changes.filter((change) => change.membership_id === row.id)
  const first = mine[0]
  let plan = first ? { name: first.from_name, billing: first.from_billing as string | null } : { name: row.name, billing: row.billing_frequency }
  for (const change of mine) {
    const counts = change.kind === 'renewal' ? londonDateOfSeconds(created) >= change.on : created >= Number(change.finished_at)
    if (counts) plan = { name: change.to_name, billing: change.to_billing }
  }
  return plan
}

/** A listed payment, with the moment it was paid (Stripe's seconds) for the order of the list. */
type Dated = { at: number; payment: MembershipPayment }

/**
 * GET /api/v1/customer/membership-payments: every payment for the customer's memberships, newest first (see the
 * header). Stripe is read for each membership with a subscription: its paid invoices (a page holds a hundred), then
 * each payment it took, a few at a time.
 */
export async function listMembershipPayments(db: Queryable, customerId: string, options: MembershipPaymentsOptions): Promise<MembershipPaymentsOutput> {
  const memberships = await db.query<MembershipRow>(MEMBERSHIPS_SQL, [customerId])
  const orderRows = await db.query<OrderPaymentRow>(ORDER_PAYMENTS_SQL, [customerId])
  const dated: Dated[] = orderRows.map((row) => ({
    at: Number(row.paid_at),
    payment: {
      kind: row.kind,
      paidOn: londonDateOfSeconds(Number(row.paid_at)),
      name: row.name,
      amount: row.amount,
      card: orderCardOf(row.card),
      refund: row.refund,
      receipt: { kind: 'order', orderId: row.order_id },
    },
  }))

  const subscribed = memberships.filter((row) => row.stripe_subscription_id !== null)
  if (subscribed.length > 0) {
    const changes = await db.query<PlanChangeRow>(PLAN_CHANGES_SQL, [customerId])
    const stripe = clientOf(options.stripe)
    const timing = stripeTiming(options.startedAt, options.now ?? Date.now)
    try {
      for (const row of subscribed) {
        const invoices = (await paidInvoices(stripe, row.stripe_subscription_id as string, timing)).flatMap((invoice) => {
          const kind = kindOf(invoice, row.first_by_order)
          return kind ? [{ invoice, kind }] : []
        })
        const taken = await inTurns(invoices, ({ invoice }) => takenFor(stripe, invoice, timing))
        invoices.forEach(({ invoice, kind }, index) => {
          const took = taken[index]
          if (!took) return
          const at = invoice.status_transitions?.paid_at ?? invoice.created
          dated.push({
            at,
            payment: {
              kind,
              paidOn: londonDateOfSeconds(at),
              name: planAt(row, changes, invoice.created).name,
              amount: poundsOfPence(invoice.amount_paid),
              card: took.card,
              refund: refundOf(took.refunded, invoice.amount_paid),
              receipt: { kind: 'membership', number: invoice.number as string },
            },
          })
        })
      }
    } catch (err) {
      throw unread(err)
    }
  }
  // Newest first; payments of the same second in the order they were found.
  return { payments: dated.map((item, index) => ({ ...item, index })).sort((a, b) => b.at - a.at || a.index - b.index).map((item) => item.payment) }
}

/** The days an invoice paid for: from its lines' first day to the day after their last (Stripe's period end), London's. */
function periodOf(invoice: Stripe.Invoice): MembershipReceiptOutput['period'] {
  const periods = (invoice.lines?.data ?? []).map((line) => line.period).filter((period): period is Stripe.InvoiceLineItem.Period => Boolean(period))
  if (periods.length === 0) return null
  return { from: londonDateOfSeconds(Math.min(...periods.map((period) => period.start))), until: londonDateOfSeconds(Math.max(...periods.map((period) => period.end))) }
}

const billingOf = (frequency: string | null): MembershipReceiptOutput['billing'] => (frequency === 'monthly' || frequency === 'yearly' ? frequency : null)

/**
 * GET /api/v1/customer/membership-payments/:number: one payment Stripe took for one of the customer's memberships, as its
 * receipt shows it. Looked for only among the paid invoices of their own memberships' subscriptions (see the header):
 * anything else is not found, in the same words.
 */
export async function readMembershipReceipt(db: Queryable, customerId: string, number: string, options: MembershipPaymentsOptions): Promise<MembershipReceiptOutput> {
  const notFound = () => new ApiError('NOT_FOUND', WORDS.receiptNotFound, { details: { reason: 'receipt_not_found' } })
  const memberships = (await db.query<MembershipRow>(MEMBERSHIPS_SQL, [customerId])).filter((row) => row.stripe_subscription_id !== null)
  if (memberships.length === 0) throw notFound()
  const stripe = clientOf(options.stripe)
  const timing = stripeTiming(options.startedAt, options.now ?? Date.now)
  let found: { row: MembershipRow; invoice: Stripe.Invoice; kind: MembershipPayment['kind']; taken: Taken | null } | null = null
  try {
    for (const row of memberships) {
      const invoice = (await paidInvoices(stripe, row.stripe_subscription_id as string, timing)).find((one) => one.number === number)
      const kind = invoice ? kindOf(invoice, row.first_by_order) : null
      if (invoice && kind) {
        found = { row, invoice, kind, taken: await takenFor(stripe, invoice, timing) }
        break
      }
    }
  } catch (err) {
    throw unread(err)
  }
  if (!found?.taken) throw notFound()
  const { row, invoice, kind, taken } = found
  const plan = planAt(row, await db.query<PlanChangeRow>(PLAN_CHANGES_SQL, [customerId]), invoice.created)
  return {
    number,
    kind,
    paidOn: londonDateOfSeconds(invoice.status_transitions?.paid_at ?? invoice.created),
    name: plan.name,
    billing: billingOf(plan.billing),
    period: periodOf(invoice),
    amount: poundsOfPence(invoice.amount_paid),
    card: taken.card,
    refund: refundOf(taken.refunded, invoice.amount_paid),
    customer: { firstName: row.first_name, email: row.email },
    // W94b (WQ263): on what the invoice charged (its total, after any discount, before the customer's Stripe balance
    // paid any of it), as at the payment.
    vatIncluded: vatIncluded(invoice.total),
  }
}
