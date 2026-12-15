import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as receiptRoute } from '@/app/api/v1/customer/membership-payments/[number]/route'
import { GET as paymentsRoute } from '@/app/api/v1/customer/membership-payments/route'
import { membershipPaymentsOutputSchema, membershipReceiptOutputSchema, type MembershipPayment, type MembershipPaymentsOutput, type MembershipReceiptOutput } from '@/contracts'
import { ACCOUNT_ASKS, type AccountRead } from '@/lib/account/api'
import { membershipReceiptView, paymentRows } from '@/lib/account/membership-payments'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { FakeStripe } from '@/server/stripe/fake'
import { listMembershipPayments, readMembershipReceipt } from './membership-payments'
import { CUSTOMER_MEMBERSHIP_WORDS as WORDS } from './membership-words'

// Brief W94a (WQ255): the customer's membership payments and their receipts, through the routes as the website calls
// them, on the live schema, with the fake Stripe holding the payments (reads only). Sam's history has every kind: the
// first payment an order took (and Stripe charged the first invoice for it too, as at the desk's saved card: listed
// once), a renewal at the first try (part refunded since), a failed renewal Stripe's retry took two days later, a plan
// change Stripe charged for (refunded in full since), a payment date change an order took, the first invoice of an older
// membership no order sold, and a December renewal that failed and is still unpaid (no payment). Kit has his own; Cleo's
// account is closed. Lou joined online (Stripe's first invoice is £0, the coupon for what her order took), has a renewal
// marked paid outside Stripe, a membership in a checkout not paid yet (WQ103), and order lines given back in part and in
// full. Pat has been a member since 2018: more payments than a page of Stripe's list. The login's token is stood in for
// as its auth user id. The clock is vitest's fake Date, which the fake Stripe and PGlite's now() follow: it is moved to
// each payment's moment while Stripe's history is made, then left at Friday 11 December 2026, 09:00 GMT.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const NOW = '2026-12-11T09:00:00Z'
const SAM_LOGIN = '44000000-0000-4000-8000-0000000094a1'
const KIT_LOGIN = '44000000-0000-4000-8000-0000000094a2'
const DEE_LOGIN = '44000000-0000-4000-8000-0000000094a3'
const LOU_LOGIN = '44000000-0000-4000-8000-0000000094a4'
// Stripe's ids, planted: none may reach an answer (L-A1).
const SAM_STRIPE = 'cus_W94A_PLANTED_SAM'
const KIT_STRIPE = 'cus_W94A_PLANTED_KIT'
const CLEO_STRIPE = 'cus_W94A_PLANTED_CLEO'
const LOU_STRIPE = 'cus_W94A_PLANTED_LOU'
const PAT_STRIPE = 'cus_W94A_PLANTED_PAT'
const PRICE = 'price_w94a_monthly'
const SAM_EMAIL = 'w94a-sam@example.com'

const VISA_4242 = { brand: 'visa', last4: '4242', wallet: null }

let database: TestDatabase
let db: Db
let stripe: FakeStripe
let sam = ''
let kit = ''
let cleo = ''
let dee = ''
let lou = ''
let pat = ''
let max = ''
let joinOrder = ''
let dateOrder = ''
let deeOrder = ''
let louOrder = ''
let louDateOrder = ''
/** The receipts' numbers, as Stripe gave them. */
const n = {} as Record<
  'october' | 'november' | 'planChange' | 'december' | 'legacyFirst' | 'joinFirst' | 'kitRenewal' | 'kitFirst' | 'cleoRenewal' | 'louFirst' | 'louNovember' | 'louByHand' | 'louUnpaid' | 'patFirst' | 'patNewest',
  string
>

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: unknown } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function call<T>(route: unknown, path: string, params: Record<string, string>, as: string | null): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: as === null ? {} : { authorization: `Bearer ${as}` } })
  const response = await (route as Route)(request, { params: Promise.resolve(params) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}
const paymentsOf = (as: string | null) => call<MembershipPaymentsOutput>(paymentsRoute, 'membership-payments', {}, as)
const receiptOf = (number: string, as: string | null) => call<MembershipReceiptOutput>(receiptRoute, `membership-payments/${encodeURIComponent(number)}`, { number }, as)

const data = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}

/** Moves the clock (the fake Stripe's and PGlite's) to a moment. */
const at = (iso: string) => vi.setSystemTime(new Date(iso))

/** The number Stripe gave an invoice (read from the list: the fake reads only a renewal's invoice on its own). */
async function numberOf(invoice: string): Promise<string> {
  const number = (await stripe.invoices.list({ limit: 100 })).data.find((one) => one.id === invoice)?.number
  if (!number) throw new Error(`No number for ${invoice}`)
  return number
}

/** The first invoice a subscription was made with (its newest invoice until a renewal starts). */
const firstInvoiceOf = (subscription: string) => stripe.latestInvoice(subscription)

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-01T09:00:00Z') })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM_LOGIN}'), ('${KIT_LOGIN}'), ('${DEE_LOGIN}'), ('${LOU_LOGIN}'); SET ROLE paddock_worker;`)

  // --- Stripe's history
  stripe = new FakeStripe()
  stripe.addPrice(PRICE, 4500, 'month')
  for (const customer of [SAM_STRIPE, KIT_STRIPE, CLEO_STRIPE, LOU_STRIPE, PAT_STRIPE]) stripe.addCustomer(customer)
  // Sam joins at the Paddock on 12 September on his saved card: the order records the payment, and Stripe charged the
  // subscription's first invoice for it (no coupon).
  at('2026-09-12T10:00:00Z')
  const subA = (await stripe.subscriptions.create({ customer: SAM_STRIPE, items: [{ price: PRICE }], default_payment_method: 'pm_w94a_sam' }, { idempotencyKey: 'w94a-sam-join' })).id
  n.joinFirst = await numberOf(firstInvoiceOf(subA))
  // An older membership of his, no order behind it: Stripe took its first payment itself.
  at('2026-09-20T10:00:00Z')
  const subB = (await stripe.subscriptions.create({ customer: SAM_STRIPE, items: [{ price: PRICE }] }, { idempotencyKey: 'w94a-sam-legacy' })).id
  n.legacyFirst = await numberOf(firstInvoiceOf(subB))
  // Renewed on 12 October at the first try.
  at('2026-10-12T09:00:00Z')
  stripe.startRenewal(subA)
  at('2026-10-12T10:00:00Z')
  const october = stripe.renewalPays(subA)
  n.october = await numberOf(october.invoice)
  // The November renewal failed on the 12th; Stripe's own retry took it on the 14th.
  at('2026-11-12T09:00:00Z')
  stripe.startRenewal(subA)
  at('2026-11-12T10:00:00Z')
  const november = stripe.renewalFails(subA)
  at('2026-11-14T10:00:00Z')
  stripe.stripeRetryPays(november.invoice)
  n.november = await numberOf(november.invoice)
  // A plan change Stripe charged £14.00 for on 20 November.
  at('2026-11-20T10:00:00Z')
  const planChange = stripe.planChangeCharged(subA, 1400)
  n.planChange = await numberOf(planChange.invoice)
  // The December renewal failed on the 10th and is still unpaid: an attempt, no payment.
  at('2026-12-10T09:00:00Z')
  stripe.startRenewal(subA)
  at('2026-12-10T10:00:00Z')
  n.december = await numberOf(stripe.renewalFails(subA).invoice)
  // Given back since, from Stripe's dashboard: £10.00 of October's, and all of the plan change.
  at('2026-12-10T11:00:00Z')
  await stripe.refunds.create({ payment_intent: october.paymentIntent, amount: 1000 }, { idempotencyKey: 'w94a-refund-october' })
  await stripe.refunds.create({ payment_intent: planChange.paymentIntent }, { idempotencyKey: 'w94a-refund-plan-change' })
  // Kit's: joined 15 September (no order behind it), renewed 15 October. W94b: £5.00 of credit on his Stripe balance
  // paid part of the first invoice (£45.00), so Stripe took £40.00.
  at('2026-09-14T10:00:00Z')
  await stripe.customers.createBalanceTransaction(KIT_STRIPE, { amount: -500, currency: 'gbp' }, { idempotencyKey: 'w94b-kit-credit' })
  at('2026-09-15T10:00:00Z')
  const subK = (await stripe.subscriptions.create({ customer: KIT_STRIPE, items: [{ price: PRICE }] }, { idempotencyKey: 'w94a-kit' })).id
  n.kitFirst = await numberOf(firstInvoiceOf(subK))
  at('2026-10-15T09:00:00Z')
  stripe.startRenewal(subK)
  at('2026-10-15T10:00:00Z')
  n.kitRenewal = await numberOf(stripe.renewalPays(subK).invoice)
  // Cleo's, renewed before her account was closed.
  at('2026-09-16T10:00:00Z')
  const subC = (await stripe.subscriptions.create({ customer: CLEO_STRIPE, items: [{ price: PRICE }] }, { idempotencyKey: 'w94a-cleo' })).id
  at('2026-10-16T09:00:00Z')
  stripe.startRenewal(subC)
  at('2026-10-16T10:00:00Z')
  n.cleoRenewal = await numberOf(stripe.renewalPays(subC).invoice)
  // Lou's: joined online on 3 October. Her order took the first month, so Stripe's first invoice is £0, the coupon for
  // what the order took (W13). November's renewal was taken; December's charge failed and the invoice was then marked
  // paid outside Stripe (nothing of Stripe's took it).
  await stripe.coupons.create({ id: 'w94a-paid-online', amount_off: 4500, currency: 'gbp', duration: 'once' }, { idempotencyKey: 'w94a-coupon' })
  at('2026-10-03T10:00:00Z')
  const subL = (await stripe.subscriptions.create({ customer: LOU_STRIPE, items: [{ price: PRICE }], discounts: [{ coupon: 'w94a-paid-online' }], default_payment_method: 'pm_w94a_lou' }, { idempotencyKey: 'w94a-lou' })).id
  n.louFirst = await numberOf(firstInvoiceOf(subL))
  at('2026-11-03T09:00:00Z')
  stripe.startRenewal(subL)
  at('2026-11-03T10:00:00Z')
  n.louNovember = await numberOf(stripe.renewalPays(subL).invoice)
  at('2026-12-03T09:00:00Z')
  stripe.startRenewal(subL)
  at('2026-12-03T10:00:00Z')
  const louDecember = stripe.renewalFails(subL).invoice
  at('2026-12-04T10:00:00Z')
  stripe.invoicePaidByHand(louDecember)
  n.louByHand = await numberOf(louDecember)
  // A second membership of Lou's, in a checkout not paid yet (WQ103), though Stripe took its first invoice.
  at('2026-12-09T10:00:00Z')
  const subL2 = (await stripe.subscriptions.create({ customer: LOU_STRIPE, items: [{ price: PRICE }], default_payment_method: 'pm_w94a_lou' }, { idempotencyKey: 'w94a-lou-unpaid' })).id
  n.louUnpaid = await numberOf(firstInvoiceOf(subL2))
  // Pat's: a member since 5 August 2018, no order behind it, renewed on the 5th of every month since: a first payment
  // and a hundred renewals, more than the hundred a page of Stripe's list holds.
  at('2018-08-05T10:00:00Z')
  const subP = (await stripe.subscriptions.create({ customer: PAT_STRIPE, items: [{ price: PRICE }], default_payment_method: 'pm_w94a_pat' }, { idempotencyKey: 'w94a-pat' })).id
  n.patFirst = await numberOf(firstInvoiceOf(subP))
  for (let month = 1; month <= 100; month += 1) {
    const day = new Date(Date.UTC(2018, 7 + month, 5)).toISOString().slice(0, 10)
    at(`${day}T09:00:00Z`)
    stripe.startRenewal(subP)
    at(`${day}T10:00:00Z`)
    const renewal = stripe.renewalPays(subP)
    if (month === 100) n.patNewest = await numberOf(renewal.invoice)
  }
  at(NOW)

  // --- What the database holds
  const plan = await fixtures.plan(db, { name: 'Foal - Core', level: 'core', sessions_included: 4, addons_included: 1, price_monthly: '45.00' })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: SAM_EMAIL, auth_user_id: SAM_LOGIN, stripe_customer_id: SAM_STRIPE })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w94a-kit@example.com', auth_user_id: KIT_LOGIN, stripe_customer_id: KIT_STRIPE })
  cleo = await fixtures.customer(db, { first_name: 'Cleo', last_name: 'Closed', email: 'w94a-cleo@example.com', stripe_customer_id: CLEO_STRIPE, closed_at: '2026-12-01T10:00:00Z' })
  dee = await fixtures.customer(db, { first_name: 'Dee', last_name: 'Cash', email: 'w94a-dee@example.com', auth_user_id: DEE_LOGIN })

  // Sam's first payment: the order at the Paddock, on his Visa ending 1234.
  joinOrder = await insert(db, 'orders', {
    customer_id: sam,
    order_total: '45.00',
    payment_status: 'paid',
    order_source: 'staff_created',
    payment_method: 'card',
    created_at: '2026-09-12T10:00:00Z',
    reader_payment: JSON.stringify({ method: 'reader', payment_intent_id: 'pi_W94A_PLANTED_JOIN', card: { brand: 'visa', last4: '1234', wallet: null } }),
  })
  const joinLine = await insert(db, 'order_line_items', { order_id: joinOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '45.00', line_total: '45.00' })
  const membershipA = await fixtures.membership(db, {
    customer_id: sam,
    plan_id: plan,
    billing_frequency: 'monthly',
    start_date: '2026-09-12',
    next_renewal_date: '2026-12-12',
    subscription_status: 'past_due',
    stripe_subscription_id: subA,
    order_line_item_id: joinLine,
  })
  // Its payment date change on 20 October: an order of its own (a desk charge on the saved card keeps no card's details).
  dateOrder = await insert(db, 'orders', { customer_id: sam, order_total: '21.94', payment_status: 'paid', order_source: 'staff_created', payment_method: 'card', created_at: '2026-10-20T10:00:00Z' })
  await insert(db, 'order_line_items', { order_id: dateOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '21.94', line_total: '21.94' })
  await insert(db, 'membership_payment_date_changes', {
    membership_id: membershipA,
    old_renewal_date: '2026-11-12',
    new_renewal_date: '2026-11-29',
    extra_days: 17,
    amount_charged: '21.94',
    stripe_payment_intent_id: 'pi_W94A_PLANTED_DATE',
    order_id: dateOrder,
    status: 'done',
  })
  // A pending date change with no order: no payment.
  await insert(db, 'membership_payment_date_changes', { membership_id: membershipA, old_renewal_date: '2026-12-12', new_renewal_date: '2026-12-20', extra_days: 8, amount_charged: '9.99', status: 'pending' })
  // The older membership, ended, with no order behind it.
  await fixtures.membership(db, { customer_id: sam, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-09-20', subscription_status: 'cancelled', cancel_effective_date: '2026-10-19', stripe_subscription_id: subB })
  await fixtures.membership(db, { customer_id: kit, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-09-15', next_renewal_date: '2026-11-15', stripe_subscription_id: subK })
  await fixtures.membership(db, { customer_id: cleo, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-09-16', subscription_status: 'cancelled', cancel_effective_date: '2026-11-15', stripe_subscription_id: subC })
  // Dee's: paid in cash at the Paddock, with no subscription.
  deeOrder = await insert(db, 'orders', { customer_id: dee, order_total: '45.00', payment_status: 'paid', order_source: 'staff_created', payment_method: 'cash', created_at: '2026-11-02T12:00:00Z' })
  const deeLine = await insert(db, 'order_line_items', { order_id: deeOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '45.00', line_total: '45.00' })
  await fixtures.membership(db, { customer_id: dee, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-11-02', next_renewal_date: '2026-12-02', order_line_item_id: deeLine })
  // Lou's: her order online, £10.00 of it given back to her card since; a payment date change, given back in full; and
  // the checkout not paid yet, with the membership it would sell.
  lou = await fixtures.customer(db, { first_name: 'Lou', last_name: 'Online', email: 'w94a-lou@example.com', auth_user_id: LOU_LOGIN, stripe_customer_id: LOU_STRIPE })
  louOrder = await insert(db, 'orders', { customer_id: lou, order_total: '45.00', payment_status: 'partially_refunded', order_source: 'online', payment_method: 'card', created_at: '2026-10-03T10:00:00Z' })
  const louLine = await insert(db, 'order_line_items', { order_id: louOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '45.00', line_total: '45.00', card_refunded_amount: '10.00', refund_method: 'card' })
  const louMembership = await fixtures.membership(db, { customer_id: lou, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-10-03', next_renewal_date: '2027-01-03', stripe_subscription_id: subL, order_line_item_id: louLine })
  louDateOrder = await insert(db, 'orders', { customer_id: lou, order_total: '10.00', payment_status: 'refunded', order_source: 'staff_created', payment_method: 'card', created_at: '2026-11-20T10:00:00Z' })
  await insert(db, 'order_line_items', { order_id: louDateOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '10.00', line_total: '10.00', refunded_at: '2026-11-21T10:00:00Z', refund_method: 'card' })
  await insert(db, 'membership_payment_date_changes', {
    membership_id: louMembership,
    old_renewal_date: '2026-12-03',
    new_renewal_date: '2026-12-10',
    extra_days: 7,
    amount_charged: '10.00',
    stripe_payment_intent_id: 'pi_W94A_PLANTED_LOU_DATE',
    order_id: louDateOrder,
    status: 'done',
  })
  const heldOrder = await insert(db, 'orders', { customer_id: lou, order_total: '45.00', payment_status: 'pending', order_source: 'online', payment_method: 'card', created_at: '2026-12-09T10:00:00Z' })
  const heldLine = await insert(db, 'order_line_items', { order_id: heldOrder, item_type: 'membership', membership_plan_id: plan, quantity: 1, unit_price: '45.00', line_total: '45.00' })
  await fixtures.membership(db, { customer_id: lou, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-12-09', next_renewal_date: '2027-01-09', stripe_subscription_id: subL2, order_line_item_id: heldLine })
  // Pat's, with no order behind it.
  pat = await fixtures.customer(db, { first_name: 'Pat', last_name: 'Long', email: 'w94a-pat@example.com', stripe_customer_id: PAT_STRIPE })
  await fixtures.membership(db, { customer_id: pat, plan_id: plan, billing_frequency: 'monthly', start_date: '2018-08-05', next_renewal_date: '2027-01-05', stripe_subscription_id: subP })
  // Max's, made by hand: its sale line is the line of Sam's order (no flow makes one; the order's own customer is checked
  // too, so another customer's order, and its card's digits, never shows).
  max = await fixtures.customer(db, { first_name: 'Max', last_name: 'Crafted', email: 'w94a-max@example.com' })
  await fixtures.membership(db, { customer_id: max, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-09-12', next_renewal_date: '2026-12-12', order_line_item_id: joinLine })
}, 120_000)
beforeEach(() => {
  replayStripe.current = stripe
})
afterEach(() => {
  replayStripe.current = null
})
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

/** Sam's receipt with the numbers, card and refund it should have. */
/** W94b (WQ263): and its VAT, a sixth of what the invoice charged, checked by hand in each test. */
const samsReceipt = (fields: Pick<MembershipReceiptOutput, 'number' | 'kind' | 'paidOn' | 'period' | 'amount' | 'card' | 'refund' | 'vatIncluded'>): MembershipReceiptOutput => ({
  name: 'Foal - Core',
  billing: 'monthly',
  customer: { firstName: 'Sam', email: SAM_EMAIL },
  ...fields,
})

describe('W94a: GET membership-payments (WQ255)', () => {
  it("lists every payment for their memberships, newest first: the plan change (refunded), the retried renewal, the payment date change's order, the renewal (part refunded), the older membership's first invoice, the first payment's order; never the failed attempt, nor the first invoice an order took", async () => {
    const answer = data(await paymentsOf(SAM_LOGIN))
    expect(membershipPaymentsOutputSchema.parse(answer)).toEqual(answer)
    const expected: MembershipPayment[] = [
      { kind: 'plan_change', paidOn: '2026-11-20', name: 'Foal - Core', amount: '14.00', card: VISA_4242, refund: 'full', receipt: { kind: 'membership', number: n.planChange } },
      { kind: 'renewal', paidOn: '2026-11-14', name: 'Foal - Core', amount: '45.00', card: VISA_4242, refund: 'none', receipt: { kind: 'membership', number: n.november } },
      { kind: 'payment_date_change', paidOn: '2026-10-20', name: 'Foal - Core', amount: '21.94', card: null, refund: 'none', receipt: { kind: 'order', orderId: dateOrder } },
      { kind: 'renewal', paidOn: '2026-10-12', name: 'Foal - Core', amount: '45.00', card: VISA_4242, refund: 'part', receipt: { kind: 'membership', number: n.october } },
      // The fake's first-invoice payment has no charge, so no card.
      { kind: 'first', paidOn: '2026-09-20', name: 'Foal - Core', amount: '45.00', card: null, refund: 'none', receipt: { kind: 'membership', number: n.legacyFirst } },
      { kind: 'first', paidOn: '2026-09-12', name: 'Foal - Core', amount: '45.00', card: { brand: 'visa', last4: '1234', wallet: null }, refund: 'none', receipt: { kind: 'order', orderId: joinOrder } },
    ]
    expect(answer.payments).toEqual(expected)
    const numbers = answer.payments.flatMap((payment) => (payment.receipt.kind === 'membership' ? [payment.receipt.number] : []))
    expect(numbers).not.toContain(n.december)
    expect(numbers).not.toContain(n.joinFirst)
  })

  it('reads Stripe only: each membership with a subscription has its paid invoices listed, then each payment it took read with its charge; nothing is sent', async () => {
    const before = stripe.calls.length
    data(await paymentsOf(SAM_LOGIN))
    const calls = stripe.calls.slice(before)
    expect(new Set(calls.map((one) => one.method))).toEqual(new Set(['invoices.list', 'paymentIntents.retrieve']))
    expect(calls.filter((one) => one.method === 'invoices.list').map((one) => one.params)).toEqual([
      expect.objectContaining({ status: 'paid', limit: 100, expand: ['data.payments'] }),
      expect.objectContaining({ status: 'paid', limit: 100, expand: ['data.payments'] }),
    ])
    // The October, November and plan change payments, and the older membership's first: four reads.
    expect(calls.filter((one) => one.method === 'paymentIntents.retrieve')).toHaveLength(4)
  })

  it("Kit sees only his own: his renewal and his membership's first payment, which Stripe took (no order behind it)", async () => {
    const answer = data(await paymentsOf(KIT_LOGIN))
    expect(answer.payments.map((payment) => [payment.kind, payment.paidOn, payment.receipt])).toEqual([
      ['renewal', '2026-10-15', { kind: 'membership', number: n.kitRenewal }],
      ['first', '2026-09-15', { kind: 'membership', number: n.kitFirst }],
    ])
  })

  it("Lou joined online: her order took the first month (Stripe's £0 first invoice, the coupon, is no payment), a renewal Stripe took, a payment date change; none for the renewal marked paid outside Stripe, nor for the membership in a checkout not paid yet (WQ103), whose subscription isn't read", async () => {
    const before = stripe.calls.length
    const answer = data(await paymentsOf(LOU_LOGIN))
    expect(answer.payments).toEqual([
      { kind: 'payment_date_change', paidOn: '2026-11-20', name: 'Foal - Core', amount: '10.00', card: null, refund: 'full', receipt: { kind: 'order', orderId: louDateOrder } },
      { kind: 'renewal', paidOn: '2026-11-03', name: 'Foal - Core', amount: '45.00', card: VISA_4242, refund: 'none', receipt: { kind: 'membership', number: n.louNovember } },
      { kind: 'first', paidOn: '2026-10-03', name: 'Foal - Core', amount: '45.00', card: null, refund: 'part', receipt: { kind: 'order', orderId: louOrder } },
    ])
    expect(stripe.calls.slice(before).filter((one) => one.method === 'invoices.list')).toHaveLength(1)
  })

  it("Pat, a member since 2018: more payments than a page of Stripe's list holds, every one read; the first, on the second page, opens its receipt", async () => {
    const before = stripe.calls.length
    const answer = await listMembershipPayments(db, pat, { startedAt: Date.now(), stripe: () => stripe })
    expect(answer.payments).toHaveLength(101)
    expect(answer.payments.filter((payment) => payment.kind === 'renewal')).toHaveLength(100)
    expect(answer.payments[0]).toMatchObject({ kind: 'renewal', paidOn: '2026-12-05', receipt: { kind: 'membership', number: n.patNewest } })
    expect(answer.payments.at(-1)).toMatchObject({ kind: 'first', paidOn: '2018-08-05', receipt: { kind: 'membership', number: n.patFirst } })
    const lists = stripe.calls.slice(before).filter((one) => one.method === 'invoices.list').map((one) => one.params)
    expect(lists).toEqual([expect.not.objectContaining({ starting_after: expect.anything() }), expect.objectContaining({ limit: 100, starting_after: expect.any(String) })])
    expect(await readMembershipReceipt(db, pat, n.patFirst, { startedAt: Date.now(), stripe: () => stripe })).toMatchObject({ number: n.patFirst, kind: 'first', paidOn: '2018-08-05', customer: { firstName: 'Pat' } })
  })

  it('a membership with no subscription: its order alone, and Stripe is never asked (its client is not made)', async () => {
    const answer = await listMembershipPayments(db, dee, {
      startedAt: Date.now(),
      stripe: () => {
        throw new Error('Stripe should not be asked')
      },
    })
    expect(answer.payments).toEqual([{ kind: 'first', paidOn: '2026-11-02', name: 'Foal - Core', amount: '45.00', card: null, refund: 'none', receipt: { kind: 'order', orderId: deeOrder } }])
  })

  it("a membership whose sale line is on another customer's order (made by hand: no flow makes one): none of that order, nor its card's digits", async () => {
    const answer = await listMembershipPayments(db, max, {
      startedAt: Date.now(),
      stripe: () => {
        throw new Error('Stripe should not be asked')
      },
    })
    expect(answer).toEqual({ payments: [] })
  })

  it('a closed account has none, and Stripe is never asked', async () => {
    const before = stripe.calls.length
    expect(await listMembershipPayments(db, cleo, { startedAt: Date.now(), stripe: () => stripe })).toEqual({ payments: [] })
    await expect(readMembershipReceipt(db, cleo, n.cleoRenewal, { startedAt: Date.now(), stripe: () => stripe })).rejects.toMatchObject({ code: 'NOT_FOUND', message: WORDS.receiptNotFound })
    expect(stripe.calls.length).toBe(before)
  })

  it("Stripe not answering fails the read in the customer's words, rather than leave a payment out", async () => {
    stripe.failNext('invoices.list', { kind: 'unreachable' })
    const answer = await paymentsOf(SAM_LOGIN)
    expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual([502, 'PAYMENT_UNCONFIRMED', WORDS.paymentsUnread])
    stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
    const again = await receiptOf(n.october, SAM_LOGIN)
    expect([again.status, again.body.error?.code, again.body.error?.message]).toEqual([502, 'PAYMENT_UNCONFIRMED', WORDS.paymentsUnread])
  })

  it('signed out: refused, and Stripe is never asked', async () => {
    const before = stripe.calls.length
    expect((await paymentsOf(null)).status).toBe(401)
    expect((await receiptOf(n.october, null)).status).toBe(401)
    expect(stripe.calls.length).toBe(before)
  })
})

describe('W94a: GET membership-payments/:number, the receipt (WQ255)', () => {
  it('a renewal taken at the first try, part refunded since: the plan, the period it paid for, the amount, the card, and that part of it went back; W94b: its VAT as at the payment, £45.00 / 6 = £7.50', async () => {
    const answer = data(await receiptOf(n.october, SAM_LOGIN))
    expect(membershipReceiptOutputSchema.parse(answer)).toEqual(answer)
    expect(answer).toEqual(samsReceipt({ number: n.october, kind: 'renewal', paidOn: '2026-10-12', period: { from: '2026-10-12', until: '2026-11-12' }, amount: '45.00', card: VISA_4242, refund: 'part', vatIncluded: '7.50' }))
  })

  it('a renewal that failed and was taken two days later by a retry: one payment, dated the day it was taken', async () => {
    expect(data(await receiptOf(n.november, SAM_LOGIN))).toEqual(
      samsReceipt({ number: n.november, kind: 'renewal', paidOn: '2026-11-14', period: { from: '2026-11-12', until: '2026-12-12' }, amount: '45.00', card: VISA_4242, refund: 'none', vatIncluded: '7.50' })
    )
  })

  it('a plan change Stripe charged for, refunded in full since: the rest of the period it paid for; W94b: £14.00 / 6 = £2.3333… → £2.33, as at the payment', async () => {
    expect(data(await receiptOf(n.planChange, SAM_LOGIN))).toEqual(
      samsReceipt({ number: n.planChange, kind: 'plan_change', paidOn: '2026-11-20', period: { from: '2026-11-20', until: '2026-12-12' }, amount: '14.00', card: VISA_4242, refund: 'full', vatIncluded: '2.33' })
    )
  })

  it("the first payment of a membership no order sold, which Stripe took itself", async () => {
    expect(data(await receiptOf(n.legacyFirst, SAM_LOGIN))).toEqual(
      samsReceipt({ number: n.legacyFirst, kind: 'first', paidOn: '2026-09-20', period: { from: '2026-09-20', until: '2026-10-20' }, amount: '45.00', card: null, refund: 'none', vatIncluded: '7.50' })
    )
  })

  it("another customer's receipt is not found, in the same words as one that doesn't exist, a failed attempt's, and the first invoice an order took (the order's receipt is that payment's)", async () => {
    const refusals = await Promise.all([n.kitRenewal, n.cleoRenewal, 'FAKE-9999', n.december, n.joinFirst].map((number) => receiptOf(number, SAM_LOGIN)))
    for (const refused of refusals) expect([refused.status, refused.body.error?.code, refused.body.error?.message]).toEqual([404, 'NOT_FOUND', WORDS.receiptNotFound])
    // And Kit's own is his.
    expect(data(await receiptOf(n.kitRenewal, KIT_LOGIN))).toMatchObject({ number: n.kitRenewal, kind: 'renewal', paidOn: '2026-10-15', customer: { firstName: 'Kit' } })
  })

  it("W94b (WQ263): how a payment was paid doesn't change its VAT. Kit's first invoice was £45.00, £5.00 of it paid by his Stripe credit: Stripe took £40.00, and the VAT is on the £45.00 charged, £45.00 / 6 = £7.50 (not £40.00 / 6 = £6.67)", async () => {
    expect(data(await receiptOf(n.kitFirst, KIT_LOGIN))).toMatchObject({ number: n.kitFirst, kind: 'first', amount: '40.00', vatIncluded: '7.50' })
  })

  it("Lou's November renewal reads; not found, in the same words: her £0 first invoice, the renewal marked paid outside Stripe, and the membership in a checkout not paid yet", async () => {
    expect(data(await receiptOf(n.louNovember, LOU_LOGIN))).toMatchObject({ number: n.louNovember, kind: 'renewal', paidOn: '2026-11-03', amount: '45.00', card: VISA_4242, refund: 'none', customer: { firstName: 'Lou' } })
    for (const number of [n.louFirst, n.louByHand, n.louUnpaid]) {
      const refused = await receiptOf(number, LOU_LOGIN)
      expect([refused.status, refused.body.error?.code, refused.body.error?.message]).toEqual([404, 'NOT_FOUND', WORDS.receiptNotFound])
    }
  })

  it("a number that isn't an invoice number's shape is refused before anything is read", async () => {
    const before = stripe.calls.length
    const refused = await receiptOf('in_../../x', SAM_LOGIN)
    expect([refused.status, refused.body.error?.code]).toEqual([400, 'VALIDATION'])
    expect(stripe.calls.length).toBe(before)
  })

  it('no Stripe id, nor anything planted, reaches either answer (L-A1)', async () => {
    const answers = JSON.stringify([data(await paymentsOf(SAM_LOGIN)), ...(await Promise.all([n.october, n.november, n.planChange, n.legacyFirst].map(async (number) => data(await receiptOf(number, SAM_LOGIN)))))])
    expect(answers).not.toMatch(/\b(sub|cus|pi|in|ch|re|pm|price)_/)
    expect(answers).not.toContain('PLANTED')
  })
})

// The website's own two asks (lib/account/api.ts) answered by these routes, so the Membership page's address, header and
// reading of each answer are held to what the Worker gives, not only to the stories' samples; what the page then shows is
// lib/account/membership-payments.ts's, as the page draws it.
describe("W94a: the website's own asks, answered by these routes", () => {
  async function worker(address: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(new URL(String(address), 'https://worker.test'), init)
    const parts = new URL(request.url).pathname.split('/')
    if (request.method !== 'GET' || parts.slice(0, 5).join('/') !== '/api/v1/customer/membership-payments') throw new Error(`No such route: ${request.method} ${request.url}`)
    if (parts.length === 5) return (paymentsRoute as Route)(request, { params: Promise.resolve({}) })
    if (parts.length === 6) return (receiptRoute as Route)(request, { params: Promise.resolve({ number: decodeURIComponent(parts[5] ?? '') }) })
    throw new Error(`No such route: ${request.url}`)
  }
  beforeEach(() => {
    vi.stubGlobal('fetch', worker)
    return () => vi.unstubAllGlobals()
  })
  const answerOf = <T>(read: AccountRead<T>): T => {
    if (read.kind !== 'answer') throw new Error(`Not answered: ${JSON.stringify(read)}`)
    return read.answer
  }

  it('the Membership page lists every payment newest first, each opening its own receipt (or its order’s)', async () => {
    const rows = paymentRows(answerOf(await ACCOUNT_ASKS.membershipPayments(SAM_LOGIN)).payments)
    expect(rows.map((row) => [row.words, row.note, row.on, row.amount, row.receipt.href])).toEqual([
      ['Foal - Core - Plan change', 'Visa •••• 4242 - Refunded', '20/11/2026', '£14', `/account/membership/receipts/${n.planChange}`],
      ['Foal - Core - Renewal', 'Visa •••• 4242', '14/11/2026', '£45', `/account/membership/receipts/${n.november}`],
      ['Foal - Core - Payment date change', null, '20/10/2026', '£21.94', `/checkout/confirmation/${dateOrder}/receipt`],
      ['Foal - Core - Renewal', 'Visa •••• 4242 - Part refunded', '12/10/2026', '£45', `/account/membership/receipts/${n.october}`],
      ['Foal - Core - First payment', null, '20/09/2026', '£45', `/account/membership/receipts/${n.legacyFirst}`],
      ['Foal - Core - First payment', 'Visa •••• 1234', '12/09/2026', '£45', `/checkout/confirmation/${joinOrder}/receipt`],
    ])
  })

  it('each receipt the list opens reads, as its page shows it', async () => {
    const shown = async (href: string) => membershipReceiptView(answerOf(await ACCOUNT_ASKS.membershipReceipt(SAM_LOGIN, decodeURIComponent(href.split('/').at(-1) ?? ''))))
    const hrefs = paymentRows(answerOf(await ACCOUNT_ASKS.membershipPayments(SAM_LOGIN)).payments).flatMap((row) => (row.receipt.orderId === null ? [row.receipt.href] : []))
    const receipts = await Promise.all(hrefs.map(shown))
    expect(receipts.map((one) => [one.reference, one.date, one.meta, one.row.label, one.row.value, one.paidBy, one.refundNote])).toEqual([
      [`Receipt number: ${n.planChange}`, 'Date: 20 November 2026', '20 November 2026 to 12 December 2026', 'Plan change', '£14', 'Paid by Visa •••• 4242', 'This payment has since been refunded.'],
      [`Receipt number: ${n.november}`, 'Date: 14 November 2026', '12 November 2026 to 12 December 2026', 'Monthly renewal', '£45', 'Paid by Visa •••• 4242', null],
      [`Receipt number: ${n.october}`, 'Date: 12 October 2026', '12 October 2026 to 12 November 2026', 'Monthly renewal', '£45', 'Paid by Visa •••• 4242', 'Part of this payment has since been refunded.'],
      [`Receipt number: ${n.legacyFirst}`, 'Date: 20 September 2026', '20 September 2026 to 20 October 2026', 'First payment', '£45', 'Paid by card', null],
    ])
    for (const one of receipts) expect([one.title, one.firstName, one.email, one.total]).toEqual(['Foal - Core', 'Sam', SAM_EMAIL, { label: 'Total paid', value: one.row.value }])
  })

  it("another customer's receipt, a failed attempt's, and a closed account's: the Worker's words; a number of no shape: the page's own", async () => {
    for (const number of [n.kitRenewal, n.december, n.cleoRenewal]) expect(await ACCOUNT_ASKS.membershipReceipt(SAM_LOGIN, number)).toEqual({ kind: 'not_found', message: WORDS.receiptNotFound })
    expect(await ACCOUNT_ASKS.membershipReceipt(SAM_LOGIN, 'in_../../x')).toEqual({ kind: 'not_found', message: null })
  })

  it('Stripe not answering: the page offers Try again', async () => {
    stripe.failNext('invoices.list', { kind: 'unreachable' })
    expect(await ACCOUNT_ASKS.membershipPayments(SAM_LOGIN)).toEqual({ kind: 'fault' })
    stripe.failNext('invoices.list', { kind: 'unreachable' })
    expect(await ACCOUNT_ASKS.membershipReceipt(SAM_LOGIN, n.october)).toEqual({ kind: 'fault' })
  })
})
