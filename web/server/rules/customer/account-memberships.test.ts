import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as membershipsRoute } from '@/app/api/v1/customer/memberships/route'
import { customerMembershipSchema, customerMembershipsOutputSchema, type CustomerMembership, type CustomerMembershipsOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { FakeStripe, fakeStripeErrors } from '@/server/stripe/fake'
import { listCustomerMemberships } from './account-memberships'

// Brief W92c (the W92 account plan, 5.2 "W92c" checks; lead call L-A1; R1, R12; G7; WQ194): the account's Membership
// read through its route, as the website calls it, on the live schema, and its failed payment's next try read from the
// fake Stripe (reads only). Every state (active, a payment date change waiting, payment failed, cancelling, ended four
// ways), two memberships and more, London's dates (summer and winter), the Herd day, unlimited, own only, and no staff
// field. The login's token is stood in for as its auth user id. The clock is vitest's fake Date (Tuesday 10 November
// 2026, 09:00 GMT), which PGlite's now() follows, so London's date is the 10th. Every booking has a time of its own
// (the schema refuses overlapping sessions, and a second booking a day).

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

const NOW = '2026-11-10T09:00:00Z'
const SAM = '44000000-0000-4000-8000-0000000092c1'
const KIT = '44000000-0000-4000-8000-0000000092c2'
const NEW = '44000000-0000-4000-8000-0000000092c3'
const HAL = '44000000-0000-4000-8000-0000000092c4'
const LOU = '44000000-0000-4000-8000-0000000092c5'

// What staff and Stripe hold, planted (L-A1, R12): Stripe's ids for the customer, the subscriptions and a payment; a
// payment date change's staff fields (who, why, its failure, its dates and amount); booking notes; who made things;
// a date of birth.
const SAM_STRIPE = 'cus_W92C_PLANTED_SAM'
const FAILED_SUBSCRIPTION = 'sub_W92C_PLANTED_FAILED'
const OVERRIDE_REASON = 'W92C-STAFF-OVERRIDE'
const FAILURE_MESSAGE = 'W92C-FAILURE-MESSAGE'
const SPECIAL_REQUEST = 'W92C-SPECIAL-REQUEST'
const CANCEL_REASON = 'W92C-CANCEL-REASON'
const STAFF_LAST_NAME = 'W92cStaffname'
const STAFF_EMAIL = 'w92c-staff@example.com'
const BIRTHDAY = '1990-01-01'
// W92c2 (WQ201): no longer 'bonus': the bonus add-on credits are spendable now, so the account shows them (its own
// contract field, `addOnCredits.bonus`).
const PLANTED = ['W92C_PLANTED', OVERRIDE_REASON, FAILURE_MESSAGE, SPECIAL_REQUEST, CANCEL_REASON, STAFF_LAST_NAME, STAFF_EMAIL, BIRTHDAY, '2031-07-07', '2031-08-08', '12.34', 'override']

/** The fake Stripe's renewal price: £40.00, not the plan's £45.00, so the amount said shows which was read. */
const STRIPE_PRICE = 'price_w92c_monthly'

let database: TestDatabase
let db: Db
let sam = ''
let kit = ''
let hal = ''
let lou = ''
let contrast = ''
let band = ''
let jo = ''
const plan = {} as Record<'foal' | 'foalAllAccess' | 'champion' | 'trial' | 'kits', string>
const m = {} as Record<
  | 'unlimited'
  | 'herd'
  | 'cancellingDone'
  | 'failed'
  | 'trialing'
  | 'active'
  | 'cancelling'
  | 'stripeEnded'
  | 'lapsed'
  | 'refunded'
  | 'ended'
  | 'pending'
  | 'failedCheckout'
  | 'kits'
  | 'halMonthEnd'
  | 'halToday'
  | 'halByHand'
  | 'halNotByHand'
  | 'halAddOnsOnly'
  | 'halEndsAfterHerd'
  | 'halEndsOnHerdDay'
  | 'lous',
  string
>

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get<T>(path: string, as: string | null): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: as === null ? {} : { authorization: `Bearer ${as}` } })
  const response = await (membershipsRoute as unknown as Route)(request, { params: Promise.resolve({}) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}
const membershipsOf = (as: string) => get<CustomerMembershipsOutput>('memberships', as)

const data = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}

/** A booking at London wall-clock digits ("2026-10-29T10:00:00"), stored labelled UTC, on a session of its own. */
async function booking(customer: string, start: string, row: Record<string, unknown> = {}): Promise<string> {
  const startTime = `${start}Z`
  const endTime = new Date(new Date(startTime).getTime() + 3_600_000).toISOString()
  const session = await fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: startTime, end_time: endTime })
  return fixtures.booking(db, { session_id: session, customer_id: customer, party_size: 1, start_time: startTime, end_time: endTime, ...row })
}
/** A booking one of membership `membership`'s credits paid for, from `period`. */
const creditBooking = (membership: string, period: string | null, start: string, row: Record<string, unknown> = {}) =>
  booking(sam, start, { price_paid: '0.00', redemption_source: 'membership_credit', redeemed_membership_id: membership, credit_period_id: period, ...row })

const period = (membership: string, start: string, end: string, row: Record<string, unknown> = {}) =>
  insert(db, 'membership_credit_periods', { membership_id: membership, period_start: start, period_end: end, credits_allocated: 4, ...row })
const order = (customer: string, at: string, row: Record<string, unknown>) =>
  insert(db, 'orders', { customer_id: customer, payment_status: 'paid', order_source: 'online', created_at: at, ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, ...row })
/** A membership of Sam's on Foal - Core (£45 a month), live and paid up unless `row` says otherwise. */
const membership = (row: Record<string, unknown>) =>
  fixtures.membership(db, { customer_id: sam, plan_id: plan.foal, billing_frequency: 'monthly', addon_credits_remaining: 1, ...row })

/**
 * The fake Stripe as Sam's failed renewal leaves it: the subscription's renewal invoice (£40.00) finalised and its
 * charge declined, the subscription past due. `nextTry` (seconds): Stripe's next try; null for none.
 */
function failedRenewal(nextTry: number | null = Date.UTC(2026, 10, 13, 14, 0) / 1000): { stripe: FakeStripe; invoice: string } {
  const stripe = new FakeStripe()
  stripe.addPrice(STRIPE_PRICE, 4000, 'month')
  stripe.addSubscription(FAILED_SUBSCRIPTION, SAM_STRIPE, STRIPE_PRICE)
  stripe.startRenewal(FAILED_SUBSCRIPTION)
  const { invoice } = stripe.renewalFails(FAILED_SUBSCRIPTION)
  stripe.setNextPaymentAttempt(invoice, nextTry)
  return { stripe, invoice }
}

/** Sam's memberships through the rule, with this Stripe (made only for a failed payment). */
async function samsWith(make: () => FakeStripe, startedAt = Date.now()): Promise<CustomerMembership[]> {
  return (await listCustomerMemberships(db, sam, { stripe: make, startedAt })).memberships
}
const failedOf = (list: CustomerMembership[]) => list.find((one) => one.membershipId === m.failed)

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(
    `RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${KIT}'), ('${NEW}'), ('${HAL}'), ('${LOU}');
     INSERT INTO membership_settings (id, addon_credit_wait_months) VALUES (true, 6) ON CONFLICT (id) DO UPDATE SET addon_credit_wait_months = 6;
     SET ROLE paddock_worker;`
  )
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: STAFF_LAST_NAME, email: STAFF_EMAIL })
  sam = await fixtures.customer(db, {
    first_name: 'Sam',
    last_name: 'Test',
    email: 'w92c-sam@example.com',
    auth_user_id: SAM,
    date_of_birth: BIRTHDAY,
    stripe_customer_id: SAM_STRIPE,
    saved_card_brand: 'visa',
    saved_card_last4: '1234',
  })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92c-kit@example.com', auth_user_id: KIT })
  await fixtures.customer(db, { first_name: 'New', last_name: 'Person', email: 'w92c-new@example.com', auth_user_id: NEW })
  hal = await fixtures.customer(db, { first_name: 'Hal', last_name: 'Herd', email: 'w92c-hal@example.com', auth_user_id: HAL })
  lou = await fixtures.customer(db, { first_name: 'Lou', last_name: 'Summer', email: 'w92c-lou@example.com', auth_user_id: LOU })
  contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy', sanity_service_type_id: 'contrast-therapy' })
  band = await fixtures.band(db, { name: 'Off-Peak' })
  plan.foal = await fixtures.plan(db, { name: 'Foal - Core', level: 'core', sessions_included: 4, addons_included: 1, price_monthly: '45.00' })
  plan.foalAllAccess = await fixtures.plan(db, { name: 'Foal - All-Access', level: 'all_access', sessions_included: 4, addons_included: 1, price_monthly: '59.00' })
  plan.champion = await fixtures.plan(db, { name: 'Champion - All-Access', level: 'all_access', is_unlimited: true, sessions_included: 0, addons_included: 4, price_yearly: '1600.00' })
  plan.trial = await fixtures.plan(db, { name: 'Trial - Core', level: 'core', sessions_included: 2, addons_included: 0, price_monthly: '30.00' })
  plan.kits = await fixtures.plan(db, { name: 'Old Plan', level: null, sessions_included: 4, addons_included: 1, price_monthly: '40.00' })

  // Figma's Herd=no active card: joined 12 September, renews on the 12th; this period's credits 2 used (one late on
  // a summer evening), one cancelled (given back), one held by a checkout still being paid (WQ103: held, not listed);
  // last period's use isn't listed.
  m.active = await membership({ start_date: '2026-09-12', next_renewal_date: '2026-11-12', stripe_subscription_id: 'sub_W92C_PLANTED_ACTIVE', bonus_addon_credits: 5 })
  const lastPeriod = await period(m.active, '2026-09-12', '2026-10-11')
  const thisPeriod = await period(m.active, '2026-10-12', '2026-11-11')
  await creditBooking(m.active, lastPeriod, '2026-10-01T10:00:00')
  await creditBooking(m.active, thisPeriod, '2026-10-29T10:00:00', { special_requests: SPECIAL_REQUEST })
  await creditBooking(m.active, thisPeriod, '2026-10-20T23:00:00')
  await creditBooking(m.active, thisPeriod, '2026-10-25T10:00:00', { status: 'cancelled', cancelled_at: '2026-10-24T10:00:00Z', cancel_reason: CANCEL_REASON })
  const heldBooking = await creditBooking(m.active, thisPeriod, '2026-11-05T10:00:00')
  const checkout = await order(sam, '2026-11-04T10:00:00Z', { order_total: '0.00', payment_status: 'pending' })
  await line(checkout, { item_type: 'booking', booking_id: heldBooking, unit_price: '0.00', line_total: '0.00' })

  // Figma's Herd=yes active card: a Herd member since 12 September, with the next period given already.
  m.herd = await membership({ plan_id: plan.foalAllAccess, start_date: '2026-03-12', next_renewal_date: '2026-11-12', is_herd: true })
  const herdNow = await period(m.herd, '2026-10-12', '2026-11-11')
  const herdNext = await period(m.herd, '2026-11-12', '2026-12-11')
  await creditBooking(m.herd, herdNow, '2026-10-28T10:00:00')
  await creditBooking(m.herd, herdNext, '2026-11-22T10:00:00')

  // Yearly, unlimited, in the Herd from its first day.
  m.unlimited = await membership({ plan_id: plan.champion, billing_frequency: 'yearly', start_date: '2026-02-01', next_renewal_date: '2027-02-01', is_herd: true, addon_credits_remaining: 3 })
  const unlimitedNow = await period(m.unlimited, '2026-11-01', '2026-11-30', { credits_allocated: 0, is_unlimited: true })
  await creditBooking(m.unlimited, unlimitedNow, '2026-11-03T10:00:00')

  // Its renewal on 8 November failed: past due, no period given since; two credit bookings now wait for payment, and
  // one more an unpaid checkout holds (WQ103: not counted).
  m.failed = await membership({ start_date: '2026-07-12', next_renewal_date: '2026-11-08', subscription_status: 'past_due', stripe_subscription_id: FAILED_SUBSCRIPTION })
  await period(m.failed, '2026-10-12', '2026-11-07')
  await creditBooking(m.failed, null, '2026-11-15T10:00:00', { status: 'payment_needed', payment_due_by: '2026-11-11T14:00:00Z' })
  await creditBooking(m.failed, null, '2026-11-18T10:00:00', { status: 'payment_needed', payment_due_by: '2026-11-12T10:00:00Z' })
  const heldToPay = await creditBooking(m.failed, null, '2026-11-19T10:00:00', { status: 'payment_needed', payment_due_by: '2026-11-10T20:00:00Z' })
  const heldOrder = await order(sam, '2026-11-09T10:00:00Z', { order_total: '0.00', payment_status: 'failed' })
  await line(heldOrder, { item_type: 'booking', booking_id: heldToPay, unit_price: '0.00', line_total: '0.00' })

  // A payment date change waiting (Stripe's "trialing"): its renewal moved to the 25th; credits still reset on the 5th.
  m.trialing = await membership({ start_date: '2026-08-05', next_renewal_date: '2026-11-25', stripe_subscription_id: 'sub_W92C_PLANTED_TRIAL' })
  await period(m.trialing, '2026-11-05', '2026-12-04')
  await insert(db, 'membership_payment_date_changes', {
    membership_id: m.trialing,
    old_renewal_date: '2031-07-07',
    new_renewal_date: '2031-08-08',
    extra_days: 32,
    amount_charged: '12.34',
    stripe_payment_intent_id: 'pi_W92C_PLANTED',
    staff_id: jo,
    override_reason: OVERRIDE_REASON,
    status: 'pending',
    failure_message: FAILURE_MESSAGE,
  })

  // Cancelling inside its minimum term (W40: it ends 15 December, a month after its next payment), and cancelling at
  // its next renewal (no payment left).
  m.cancelling = await membership({ start_date: '2026-10-15', next_renewal_date: '2026-11-15', cancel_effective_date: '2026-12-14', addon_credits_remaining: 0 })
  const cancellingNow = await period(m.cancelling, '2026-10-15', '2026-11-14')
  await creditBooking(m.cancelling, cancellingNow, '2026-11-02T10:00:00')
  m.cancellingDone = await membership({ start_date: '2026-06-20', next_renewal_date: '2026-11-20', cancel_effective_date: '2026-11-19' })
  await period(m.cancellingDone, '2026-10-20', '2026-11-19')

  // Ended: cancelled on its last day, 11 September; refunded with no last day kept (its line refunded at 23:30 UTC on
  // 5 October: the 6th in London); past its last day, 8 November, before Stripe's notice; ended by Stripe before the
  // last day kept for it (1 December).
  m.ended = await membership({ start_date: '2026-05-12', subscription_status: 'cancelled', cancel_effective_date: '2026-09-11', next_renewal_date: '2026-09-12' })
  const refundedOrder = await order(sam, '2026-10-02T10:00:00Z', { order_total: '30.00', payment_status: 'refunded', payment_method: 'card' })
  const refundedLine = await line(refundedOrder, {
    item_type: 'membership',
    membership_plan_id: plan.trial,
    unit_price: '30.00',
    line_total: '30.00',
    refunded_at: '2026-10-05T23:30:00Z',
    refund_method: 'card',
  })
  m.refunded = await membership({ plan_id: plan.trial, start_date: '2026-10-02', subscription_status: 'cancelled', addon_credits_remaining: 0, order_line_item_id: refundedLine, herd_override: true })
  m.lapsed = await membership({ start_date: '2026-04-01', next_renewal_date: '2026-11-09', cancel_effective_date: '2026-11-08', is_herd: true })
  m.stripeEnded = await membership({ start_date: '2026-08-01', next_renewal_date: '2026-12-01', subscription_status: 'cancelled', cancel_effective_date: '2026-12-01' })
  await period(m.stripeEnded, '2026-11-01', '2026-11-30')

  // Sold by a checkout still being paid, and by one whose payment failed (WQ103).
  for (const [key, status] of [
    ['pending', 'pending'],
    ['failedCheckout', 'failed'],
  ] as const) {
    const sold = await order(sam, '2026-11-09T10:00:00Z', { order_total: '45.00', payment_status: status })
    const soldLine = await line(sold, { item_type: 'membership', membership_plan_id: plan.foal, unit_price: '45.00', line_total: '45.00' })
    m[key] = await membership({ start_date: '2026-11-09', next_renewal_date: '2026-12-09', order_line_item_id: soldLine })
  }

  // Kit's: a plan with no level, no billing kept (monthly), no saved card.
  m.kits = await fixtures.membership(db, { customer_id: kit, plan_id: plan.kits, start_date: '2026-11-01', next_renewal_date: '2026-12-01', billing_frequency: null, addon_credits_remaining: 1 })

  // Hal's, for the Herd day: a start on the 31st (six months on lands on 28 February: the job's test passes first on
  // 1 March); one that joined today; set in the Herd by hand; kept out by hand; add-on credits on a plan that gives none.
  m.halMonthEnd = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-08-31', next_renewal_date: '2026-11-30', billing_frequency: 'monthly' })
  m.halToday = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-05-10', next_renewal_date: '2026-12-10', billing_frequency: 'monthly', is_herd: true })
  m.halByHand = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-10-01', next_renewal_date: '2026-12-01', billing_frequency: 'monthly', is_herd: true, herd_override: true })
  m.halNotByHand = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-01-01', next_renewal_date: '2026-12-01', billing_frequency: 'monthly', herd_override: false })
  m.halAddOnsOnly = await fixtures.membership(db, { customer_id: hal, plan_id: plan.trial, start_date: '2026-11-02', next_renewal_date: '2026-12-02', billing_frequency: 'monthly', addon_credits_remaining: 2 })
  // Two cancelling: one whose Herd day (5 December) comes before its end (5 January); one that ends on its Herd day.
  m.halEndsAfterHerd = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-06-05', next_renewal_date: '2026-12-05', cancel_effective_date: '2027-01-04', billing_frequency: 'monthly' })
  m.halEndsOnHerdDay = await fixtures.membership(db, { customer_id: hal, plan_id: plan.foal, start_date: '2026-06-15', next_renewal_date: '2026-11-15', cancel_effective_date: '2026-12-14', billing_frequency: 'monthly' })

  // Lou's: its last day is Sunday 11 October 2026 (summer time).
  m.lous = await fixtures.membership(db, { customer_id: lou, plan_id: plan.foal, start_date: '2026-08-12', next_renewal_date: '2026-10-12', cancel_effective_date: '2026-10-11', billing_frequency: 'monthly' })
}, 120_000)
afterEach(() => {
  replayStripe.current = null
})
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

describe('W92c: GET memberships', () => {
  it("every membership of theirs, ended ones too: the running ones first (oldest first), then the ended (the latest to end first); never one an unpaid checkout sold; nobody else's (R1)", async () => {
    replayStripe.current = failedRenewal().stripe
    const list = data(await membershipsOf(SAM))
    expect(list.memberships.map((one) => one.membershipId)).toEqual([
      m.unlimited,
      m.herd,
      m.cancellingDone,
      m.failed,
      m.trialing,
      m.active,
      m.cancelling,
      m.stripeEnded,
      m.lapsed,
      m.refunded,
      m.ended,
    ])
    expect(list.memberships.map((one) => one.status)).toEqual(['active', 'active', 'cancelling', 'payment_failed', 'active', 'active', 'cancelling', 'ended', 'ended', 'ended', 'ended'])
    expect(customerMembershipsOutputSchema.safeParse(list).success).toBe(true)
    expect(data(await membershipsOf(KIT)).memberships.map((one) => one.membershipId)).toEqual([m.kits])
    expect(data(await membershipsOf(NEW))).toEqual({ memberships: [] })
  })

  it('active (Figma Herd=no): plan, credits reset day, this period "X of Y left" with each session used (its London day and name, newest first), add-on credits not usable yet, next payment, minimum term, Herd day, card', async () => {
    const list = data(await membershipsOf(SAM))
    expect(list.memberships.find((one) => one.membershipId === m.active)).toEqual({
      membershipId: m.active,
      name: 'Foal - Core',
      level: 'core',
      billing: 'monthly',
      status: 'active',
      startedOn: '2026-09-12',
      endsOn: null,
      creditsResetOn: '2026-11-12',
      // 4 given: two used and one held by a checkout still being paid (counted, not listed); the cancelled one given back.
      sessionCredits: [
        {
          from: '2026-10-12',
          until: '2026-11-12',
          unlimited: false,
          credits: 4,
          left: 1,
          used: [
            { on: '2026-10-29', name: 'Contrast Therapy' },
            // 23:00 on a summer evening: the session's own day, never the next.
            { on: '2026-10-20', name: 'Contrast Therapy' },
          ],
        },
      ],
      // W92c2 (WQ201): the 5 bonus credits the club gave are spendable now (after the month's own), so they are shown.
      addOnCredits: { left: 1, of: 1, bonus: 5 },
      herd: { member: false, on: '2027-03-12' },
      nextPayment: { amount: '45.00', on: '2026-11-12' },
      minimumTerm: { months: 2, complete: true },
      card: { brand: 'visa', last4: '1234' },
      paymentFailed: null,
      // W92fg-fixes (the W92g report's noticed 1): running, a next renewal date, not set to end: W40 would take a cancel.
      offers: { cancel: true },
    })
  })

  it('a Herd member (Figma Herd=yes): the day they joined, add-on credits usable, and each period given (the next one too), oldest first', async () => {
    const herd = data(await membershipsOf(SAM)).memberships.find((one) => one.membershipId === m.herd)
    expect(herd).toMatchObject({
      name: 'Foal - All-Access',
      level: 'all_access',
      status: 'active',
      creditsResetOn: '2026-11-12',
      herd: { member: true, on: '2026-09-12' },
      addOnCredits: { left: 1, of: 1 },
      nextPayment: { amount: '59.00', on: '2026-11-12' },
    })
    expect(herd?.sessionCredits).toEqual([
      { from: '2026-10-12', until: '2026-11-12', unlimited: false, credits: 4, left: 3, used: [{ on: '2026-10-28', name: 'Contrast Therapy' }] },
      { from: '2026-11-12', until: '2026-12-12', unlimited: false, credits: 4, left: 3, used: [{ on: '2026-11-22', name: 'Contrast Therapy' }] },
    ])
  })

  it('unlimited and yearly: "Unlimited" (no figures), no reset day, in the Herd from its first day, no minimum term, the yearly price', async () => {
    const unlimited = data(await membershipsOf(SAM)).memberships.find((one) => one.membershipId === m.unlimited)
    expect(unlimited).toMatchObject({
      billing: 'yearly',
      status: 'active',
      creditsResetOn: null,
      sessionCredits: [{ from: '2026-11-01', until: '2026-12-01', unlimited: true, credits: null, left: null, used: [{ on: '2026-11-03', name: 'Contrast Therapy' }] }],
      addOnCredits: { left: 3, of: 4 },
      herd: { member: true, on: '2026-02-01' },
      nextPayment: { amount: '1600.00', on: '2027-02-01' },
      minimumTerm: null,
    })
  })

  it("W92c2a (the W92c2 review's should-fix 7): an unlimited plan's add-on credits say when they reset (its period's `until`); a limited plan's don't (its card's `creditsResetOn` does); none for a bonus alone, or when it ends first", async () => {
    const addOnsOf = async (id: string) => data(await membershipsOf(SAM)).memberships.find((one) => one.membershipId === id)?.addOnCredits
    expect(await addOnsOf(m.unlimited)).toEqual({ left: 3, of: 4, resetsOn: '2026-12-01' })
    expect(await addOnsOf(m.herd)).toEqual({ left: 1, of: 1 })
    // A plan that gives none: what is held of the period's own still resets (to none); a bonus alone never does.
    await database.pg.exec(`RESET ROLE; UPDATE membership_plans SET addons_included = 0 WHERE id = '${plan.champion}'; SET ROLE paddock_worker;`)
    try {
      expect(await addOnsOf(m.unlimited)).toEqual({ left: 3, of: null, resetsOn: '2026-12-01' })
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 0, bonus_addon_credits = 2 WHERE id = $1', [m.unlimited])
      expect(await addOnsOf(m.unlimited)).toEqual({ left: 0, of: null, bonus: 2 })
      await db.query('UPDATE customer_memberships SET bonus_addon_credits = 0 WHERE id = $1', [m.unlimited])
      expect(await addOnsOf(m.unlimited)).toBeNull()
    } finally {
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 3, bonus_addon_credits = 0 WHERE id = $1', [m.unlimited])
      await database.pg.exec(`RESET ROLE; UPDATE membership_plans SET addons_included = 4 WHERE id = '${plan.champion}'; SET ROLE paddock_worker;`)
    }
    // Cancelled to end the day the period would reset (its last day 30 November, so it ends on 1 December): no reset.
    await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-30' WHERE id = $1", [m.unlimited])
    try {
      expect(data(await membershipsOf(SAM)).memberships.find((one) => one.membershipId === m.unlimited)).toMatchObject({ status: 'cancelling', endsOn: '2026-12-01', addOnCredits: { left: 3, of: 4 } })
      expect(await addOnsOf(m.unlimited)).toEqual({ left: 3, of: 4 })
    } finally {
      await db.query('UPDATE customer_memberships SET cancel_effective_date = NULL WHERE id = $1', [m.unlimited])
    }
  })

  it('a payment date change waiting (Stripe\'s "trialing") reads as active: the next payment is the moved renewal; credits reset on their own day', async () => {
    const trialing = data(await membershipsOf(SAM)).memberships.find((one) => one.membershipId === m.trialing)
    expect(trialing).toMatchObject({ status: 'active', endsOn: null, creditsResetOn: '2026-12-05', nextPayment: { amount: '45.00', on: '2026-11-25' }, paymentFailed: null })
  })

  it("cancelling: ends on W40's end date (the day after the last); a next payment only while one falls before the end; the reset day and the Herd day only before the end", async () => {
    const list = data(await membershipsOf(SAM)).memberships
    expect(list.find((one) => one.membershipId === m.cancelling)).toMatchObject({
      status: 'cancelling',
      endsOn: '2026-12-15',
      creditsResetOn: '2026-11-15',
      nextPayment: { amount: '45.00', on: '2026-11-15' },
      minimumTerm: { months: 2, complete: false },
      addOnCredits: { left: 0, of: 1 },
      sessionCredits: [{ from: '2026-10-15', until: '2026-11-15', credits: 4, left: 3 }],
      // Its Herd day would be 15 April 2027, after it ends.
      herd: { member: false, on: null },
    })
    expect(list.find((one) => one.membershipId === m.cancellingDone)).toMatchObject({
      status: 'cancelling',
      endsOn: '2026-11-20',
      creditsResetOn: null,
      nextPayment: null,
      minimumTerm: { months: 2, complete: true },
      herd: { member: false, on: null },
    })
  })

  it("ended: its end day (the refund's London day when no last day was kept; today when Stripe ended it before the last day kept), its first day, and nothing else", async () => {
    const list = data(await membershipsOf(SAM)).memberships
    const ended = (id: string) => list.find((one) => one.membershipId === id)
    const nothingElse = { creditsResetOn: null, sessionCredits: [], addOnCredits: null, herd: null, nextPayment: null, minimumTerm: null, card: null, paymentFailed: null, offers: { cancel: false } }
    expect(ended(m.ended)).toEqual({ membershipId: m.ended, name: 'Foal - Core', level: 'core', billing: 'monthly', status: 'ended', startedOn: '2026-05-12', endsOn: '2026-09-12', ...nothingElse })
    expect(ended(m.refunded)).toMatchObject({ name: 'Trial - Core', status: 'ended', startedOn: '2026-10-02', endsOn: '2026-10-06', ...nothingElse })
    expect(ended(m.lapsed)).toMatchObject({ status: 'ended', endsOn: '2026-11-09', ...nothingElse })
    expect(ended(m.stripeEnded)).toMatchObject({ status: 'ended', endsOn: '2026-11-10', ...nothingElse })
  })

  it('payment failed (G7, WQ194): what is still to pay as Stripe has it, the day it was due, the next try, the bookings to pay and the soonest pay-by; none an unpaid checkout holds', async () => {
    replayStripe.current = failedRenewal().stripe
    const failed = failedOf(data(await membershipsOf(SAM)).memberships)
    expect(failed).toMatchObject({
      status: 'payment_failed',
      endsOn: null,
      creditsResetOn: null,
      sessionCredits: [],
      nextPayment: { amount: '45.00', on: '2026-11-08' },
      card: { brand: 'visa', last4: '1234' },
      paymentFailed: { amount: '40.00', dueOn: '2026-11-08', nextTry: { kind: 'on', day: '2026-11-13' }, bookingsToPay: 2, payBy: '2026-11-11T14:00:00+00:00' },
    })
  })

  it('WQ103: the checkout paid, its membership is listed', async () => {
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id IN (SELECT l.order_id FROM order_line_items l JOIN customer_memberships cm ON cm.order_line_item_id = l.id WHERE cm.id = $1)", [m.pending])
    try {
      expect(data(await membershipsOf(SAM)).memberships.map((one) => one.membershipId)).toContain(m.pending)
    } finally {
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id IN (SELECT l.order_id FROM order_line_items l JOIN customer_memberships cm ON cm.order_line_item_id = l.id WHERE cm.id = $1)", [m.pending])
    }
  })

  it("Kit's: a plan with no level, no billing kept (read as monthly, as W40 takes it), no saved card", async () => {
    const [kits] = data(await membershipsOf(KIT)).memberships
    expect(kits).toMatchObject({ name: 'Old Plan', level: null, billing: 'monthly', status: 'active', minimumTerm: { months: 2, complete: false }, card: null, nextPayment: { amount: '40.00', on: '2026-12-01' } })
  })

  it("the Herd day, as refresh_herd_flags() tests it: a start on the 31st joins on 1 March; today's joiner; by hand (no day told, never the override); the waiting months setting", async () => {
    const herdOf = async () => {
      const list = data(await membershipsOf(HAL)).memberships
      return (id: string) => list.find((one) => one.membershipId === id)?.herd
    }
    let herd = await herdOf()
    expect(herd(m.halMonthEnd)).toEqual({ member: false, on: '2027-03-01' })
    expect(herd(m.halToday)).toEqual({ member: true, on: '2026-11-10' })
    expect(herd(m.halByHand)).toEqual({ member: true, on: null })
    expect(herd(m.halNotByHand)).toEqual({ member: false, on: null })
    // Cancelling: the Herd day only while the membership still runs on it.
    expect(herd(m.halEndsAfterHerd)).toEqual({ member: false, on: '2026-12-05' })
    expect(herd(m.halEndsOnHerdDay)).toEqual({ member: false, on: null })
    await database.pg.exec('RESET ROLE; UPDATE membership_settings SET addon_credit_wait_months = 3; SET ROLE paddock_worker;')
    try {
      herd = await herdOf()
      expect(herd(m.halMonthEnd)).toEqual({ member: false, on: '2026-12-01' })
    } finally {
      await database.pg.exec('RESET ROLE; UPDATE membership_settings SET addon_credit_wait_months = 6; SET ROLE paddock_worker;')
    }
  })

  it('add-on credits: none given by the plan and none held is no add-on credits; credits the club gave on such a plan are listed', async () => {
    const list = data(await membershipsOf(HAL)).memberships
    expect(list.find((one) => one.membershipId === m.halAddOnsOnly)?.addOnCredits).toEqual({ left: 2, of: null })
    await db.query('UPDATE customer_memberships SET addon_credits_remaining = 0 WHERE id = $1', [m.halAddOnsOnly])
    try {
      expect(data(await membershipsOf(HAL)).memberships.find((one) => one.membershipId === m.halAddOnsOnly)?.addOnCredits).toBeNull()
    } finally {
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 2 WHERE id = $1', [m.halAddOnsOnly])
    }
  })

  it("London's date in summer: a last day of Sunday 11 October is cancelling at 23:30 London time and ended at 00:30 on the 12th (23:30 UTC on the 11th)", async () => {
    try {
      vi.setSystemTime(new Date('2026-10-11T22:30:00Z'))
      expect(data(await membershipsOf(LOU)).memberships[0]).toMatchObject({ status: 'cancelling', endsOn: '2026-10-12' })
      vi.setSystemTime(new Date('2026-10-11T23:30:00Z'))
      expect(data(await membershipsOf(LOU)).memberships[0]).toMatchObject({ status: 'ended', endsOn: '2026-10-12', herd: null })
    } finally {
      vi.setSystemTime(new Date(NOW))
    }
  })

  it("R1: the customer is always the token's: another customer's id sent is refused before anything is read (W92z2: it was ignored), and no token is refused", async () => {
    // W92z2 (the W92z audit's N-routes 2): the route takes nothing, and a key it doesn't take is refused, in the website's words.
    const asked = await get<CustomerMembershipsOutput>(`memberships?customerId=${sam}`, KIT)
    expect(asked.status).toBe(400)
    expect(JSON.stringify(asked.body)).toContain('"code":"VALIDATION"')
    expect(JSON.stringify(asked.body)).not.toContain(m.active)
    const kits = data(await get<CustomerMembershipsOutput>('memberships', KIT))
    expect(kits.memberships.map((one) => one.membershipId)).toEqual([m.kits])
    expect(JSON.stringify(kits)).not.toContain(m.active)
    expect((await get('memberships', null)).status).toBe(401)
  })

  it("L-A1, R12: only the contract's fields; never a Stripe id, the Herd override, a payment date change's fields, notes, staff or a date of birth", async () => {
    expect(Object.keys(customerMembershipSchema.shape)).toEqual([
      'membershipId',
      'name',
      'level',
      'billing',
      'status',
      'startedOn',
      'endsOn',
      'creditsResetOn',
      'sessionCredits',
      'addOnCredits',
      'herd',
      'nextPayment',
      'minimumTerm',
      'card',
      'paymentFailed',
      'offers',
      // W96: the change of plan waiting for the renewal.
      'scheduledPlan',
      'waitingForCard',
    ])
    replayStripe.current = failedRenewal().stripe
    const text = JSON.stringify(data(await membershipsOf(SAM)))
    for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
    expect(text).not.toContain(jo)
  })

  it("W92fg-fixes (the W92g report's noticed 1): `offers.cancel` is W40's standing answer: running with a next renewal date; never a paused one or one with no status (both read as active), one set to end, one failing a payment, an ended one, or one with no renewal date", async () => {
    replayStripe.current = failedRenewal().stripe
    const offered = async (id: string) => {
      const one = data(await membershipsOf(SAM)).memberships.find((membership) => membership.membershipId === id)
      return [one?.status, one?.offers.cancel]
    }
    expect([await offered(m.active), await offered(m.unlimited), await offered(m.cancelling), await offered(m.failed), await offered(m.ended)]).toEqual([
      ['active', true],
      ['active', true],
      ['cancelling', false],
      ['payment_failed', false],
      ['ended', false],
    ])
    try {
      await db.query("UPDATE customer_memberships SET subscription_status = 'paused' WHERE id = $1", [m.active])
      expect(await offered(m.active)).toEqual(['active', false])
      await db.query('UPDATE customer_memberships SET subscription_status = NULL WHERE id = $1', [m.active])
      expect(await offered(m.active)).toEqual(['active', false])
      await db.query("UPDATE customer_memberships SET subscription_status = 'active', next_renewal_date = NULL WHERE id = $1", [m.active])
      expect(await offered(m.active)).toEqual(['active', false])
    } finally {
      await db.query("UPDATE customer_memberships SET subscription_status = 'active', next_renewal_date = '2026-11-12' WHERE id = $1", [m.active])
    }
    expect(await offered(m.active)).toEqual(['active', true])
  })
})

describe('W92c: WQ194, the next try at a failed payment, read from Stripe (reads only)', () => {
  it("Stripe's next try, as a London day (winter and summer), and what is still to pay on its invoice", async () => {
    let failed = failedOf(await samsWith(() => failedRenewal(Date.UTC(2026, 10, 13, 23, 30) / 1000).stripe))
    expect(failed?.paymentFailed).toMatchObject({ amount: '40.00', nextTry: { kind: 'on', day: '2026-11-13' } })
    // W110b: the words for a member from Wix with no card here are never this one's.
    expect(failed?.paymentFailed).not.toHaveProperty('noCardYet')
    // 23:30 UTC on 12 October is 00:30 on the 13th in London (summer time).
    failed = failedOf(await samsWith(() => failedRenewal(Date.UTC(2026, 9, 12, 23, 30) / 1000).stripe))
    expect(failed?.paymentFailed?.nextTry).toEqual({ kind: 'on', day: '2026-10-13' })
  })

  it('no next try: the last try failed (none set), Stripe ended the subscription, or it is set to end before the next try', async () => {
    let failed = failedOf(await samsWith(() => failedRenewal(null).stripe))
    expect(failed?.paymentFailed).toMatchObject({ amount: '40.00', nextTry: { kind: 'none' } })

    const ended = failedRenewal()
    ended.stripe.setSubscription(FAILED_SUBSCRIPTION, { status: 'canceled' })
    failed = failedOf(await samsWith(() => ended.stripe))
    // The invoice isn't read: the plan's price is said.
    expect(failed?.paymentFailed).toMatchObject({ amount: '45.00', nextTry: { kind: 'none' } })

    const ending = failedRenewal(Date.UTC(2026, 10, 13, 14, 0) / 1000)
    ending.stripe.setSubscription(FAILED_SUBSCRIPTION, { cancelAt: Date.UTC(2026, 10, 12, 0, 0) / 1000 })
    expect(failedOf(await samsWith(() => ending.stripe))?.paymentFailed?.nextTry).toEqual({ kind: 'none' })
  })

  it("nothing said of a try: paid already, voided, Stripe not answering, another Stripe customer's subscription (its invoice not read), no time left (nothing sent), no client", async () => {
    const paid = failedRenewal()
    paid.stripe.stripeRetryPays(paid.invoice)
    expect(failedOf(await samsWith(() => paid.stripe))?.paymentFailed).toMatchObject({ amount: '45.00', nextTry: { kind: 'unknown' } })

    const voided = failedRenewal()
    voided.stripe.setInvoiceStatus(voided.invoice, 'void')
    expect(failedOf(await samsWith(() => voided.stripe))?.paymentFailed?.nextTry).toEqual({ kind: 'unknown' })

    const down = failedRenewal()
    down.stripe.failNext('subscriptions.retrieve', { kind: 'error', error: fakeStripeErrors.server() })
    expect(failedOf(await samsWith(() => down.stripe))?.paymentFailed?.nextTry).toEqual({ kind: 'unknown' })

    const someoneElses = new FakeStripe()
    someoneElses.addPrice(STRIPE_PRICE, 4000, 'month')
    someoneElses.addSubscription(FAILED_SUBSCRIPTION, 'cus_someone_else', STRIPE_PRICE)
    someoneElses.startRenewal(FAILED_SUBSCRIPTION)
    someoneElses.renewalFails(FAILED_SUBSCRIPTION)
    expect(failedOf(await samsWith(() => someoneElses))?.paymentFailed).toMatchObject({ amount: '45.00', nextTry: { kind: 'unknown' } })
    expect(someoneElses.calls.map((call) => call.method)).toEqual(['subscriptions.retrieve'])

    const late = failedRenewal()
    expect(failedOf(await samsWith(() => late.stripe, Date.now() - 29_000))?.paymentFailed?.nextTry).toEqual({ kind: 'unknown' })
    expect(late.stripe.calls).toEqual([])

    const failedList = await samsWith(() => {
      throw new Error('No Stripe key.')
    })
    expect(failedOf(failedList)?.paymentFailed).toMatchObject({ amount: '45.00', nextTry: { kind: 'unknown' }, bookingsToPay: 2 })
  })

  it('reads only: the subscription, then its newest invoice, with no key (nothing sent); no Stripe at all for a customer with no failed payment', async () => {
    const { stripe, invoice } = failedRenewal()
    await samsWith(() => stripe)
    expect(stripe.calls.map((call) => [call.method, (call.params as { id?: string }).id, call.idempotencyKey])).toEqual([
      ['subscriptions.retrieve', FAILED_SUBSCRIPTION, null],
      ['invoices.retrieve', invoice, null],
    ])
    let made = 0
    const make = () => {
      made += 1
      return new FakeStripe()
    }
    await listCustomerMemberships(db, kit, { stripe: make, startedAt: Date.now() })
    await listCustomerMemberships(db, hal, { stripe: make, startedAt: Date.now() })
    expect(made).toBe(0)
  })
})
