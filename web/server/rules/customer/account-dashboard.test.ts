import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as dashboardRoute } from '@/app/api/v1/customer/dashboard/route'
import { customerAttentionSchema, customerDashboardOutputSchema, type CustomerAttention, type CustomerDashboardOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { FakeStripe } from '@/server/stripe/fake'
import { PASS_EXPIRING_DAYS, readCustomerDashboard } from './account-dashboard'

// Brief W92d (the W92 account plan, 5.2 "W92d" checks; lead calls L-A1, L-A14; G16; backend log 28): the account's
// Dashboard read through its route, as the website calls it, on the live schema (043 included). Each attention item at
// its edges (the card from the first day of its last month, and past it; a pass from 14 days before its last day),
// payment problems first, a sparse brand-new account, own only and no staff field. The login's token is stood in for as
// its auth user id. The clock is vitest's fake Date (Saturday 5 December 2026, 10:00 GMT), which PGlite's now() follows,
// so London's date is the 5th. Every booking has a day of its own (the schema refuses a second booking that day).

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

const NOW = '2026-12-05T10:00:00Z'
const BOB = '44000000-0000-4000-8000-0000000092d1'
const KIT = '44000000-0000-4000-8000-0000000092d2'
const NEW = '44000000-0000-4000-8000-0000000092d3'
const CY = '44000000-0000-4000-8000-0000000092d4'

// What staff and Stripe hold, planted (L-A1, R12): the saved card's payment method, Stripe's ids for the customer and
// a subscription, a payment; a booking's notes; who made things; a date of birth.
const BOB_STRIPE = 'cus_W92D_PLANTED_BOB'
const BOB_CARD = 'pm_W92D_PLANTED_CARD'
const FAILED_SUBSCRIPTION = 'sub_W92D_PLANTED_FAILED'
const SPECIAL_REQUEST = 'W92D-SPECIAL-REQUEST'
const CANCEL_REASON = 'W92D-CANCEL-REASON'
const STAFF_LAST_NAME = 'W92dStaffname'
const STAFF_EMAIL = 'w92d-staff@example.com'
const STAFF_NOTE = 'W92D-STAFF-NOTE'
const BIRTHDAY = '1987-03-04'
const PLANTED = ['W92D_PLANTED', SPECIAL_REQUEST, CANCEL_REASON, STAFF_LAST_NAME, STAFF_EMAIL, STAFF_NOTE, BIRTHDAY]

/** The fake Stripe's renewal price: £40.00, not the plan's £45.00, so the amount said shows which was read. */
const STRIPE_PRICE = 'price_w92d_monthly'

let database: TestDatabase
let db: Db
let jo = ''
let bob = ''
let kit = ''
let newcomer = ''
let cy = ''
let contrast = ''
let band = ''
const plan = {} as Record<'foal' | 'champion', string>
const m = {} as Record<'active' | 'failed' | 'cancelling' | 'ended' | 'unlimited', string>
const b = {} as Record<'next' | 'held' | 'cancelled' | 'payTomorrow' | 'payCredit' | 'past' | 'kits', string>
const p = {} as Record<'today' | 'fortnight' | 'later' | 'used' | 'expired' | 'held' | 'nextYear', string>
const e = {} as Record<'next' | 'cancelled' | 'past', string>

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get(path: string, as: string | null): Promise<Answer<CustomerDashboardOutput>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: as === null ? {} : { authorization: `Bearer ${as}` } })
  const response = await (dashboardRoute as unknown as Route)(request, { params: Promise.resolve({}) })
  return { status: response.status, body: (await response.json()) as Answer<CustomerDashboardOutput>['body'] }
}
const data = (answer: Answer<CustomerDashboardOutput>): CustomerDashboardOutput => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  expect(customerDashboardOutputSchema.safeParse(answer.body.data).success).toBe(true)
  return answer.body.data as CustomerDashboardOutput
}
const dashboardOf = async (as: string): Promise<CustomerDashboardOutput> => data(await get('dashboard', as))

/** The clock (Date, and with it PGlite's now()) at `instant` for one test; back to NOW after each test. */
const at = (instant: string) => vi.setSystemTime(new Date(instant))

/** The attention items' kinds, and the id each names (a booking's, a membership's, a pass's; the card's last four). */
const kindsOf = (items: CustomerAttention[]) =>
  items.map((item) => {
    switch (item.kind) {
      case 'payment_failed':
      case 'membership_cancelling':
        return [item.kind, item.membershipId]
      case 'payment_needed':
        return [item.kind, item.bookingId]
      case 'pass_expiring':
        return [item.kind, item.passId]
      case 'card_expiring':
        return [item.kind, item.last4]
    }
  })

/** A booking at London wall-clock digits ("2026-12-07T08:00:00"), stored labelled UTC, on a session of its own. */
async function booking(customer: string, start: string, row: Record<string, unknown> = {}): Promise<string> {
  const startTime = `${start}Z`
  const endTime = new Date(new Date(startTime).getTime() + 3_600_000).toISOString()
  const session = await fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: startTime, end_time: endTime })
  const id = await fixtures.booking(db, { session_id: session, customer_id: customer, party_size: 1, redemption_source: 'paid', start_time: startTime, end_time: endTime, ...row })
  await insert(db, 'booking_guests', { booking_id: id, guest_type: 'account_holder', guest_name: 'Bob Test', date_of_birth: BIRTHDAY, unit_price: '20.00', pay_by: 'paid' })
  return id
}
const order = (customer: string, row: Record<string, unknown>) => insert(db, 'orders', { customer_id: customer, payment_status: 'paid', order_source: 'online', ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, ...row })
const period = (membership: string, start: string, end: string, row: Record<string, unknown> = {}) =>
  insert(db, 'membership_credit_periods', { membership_id: membership, period_start: start, period_end: end, credits_allocated: 4, ...row })
/** An event booking of two places on its own event (off sale: account-bookings.test.ts's), at London wall-clock digits. */
async function eventBooking(customer: string, start: string, row: Record<string, unknown> = {}): Promise<string> {
  const end = new Date(new Date(`${start}Z`).getTime() + 2 * 3_600_000).toISOString()
  const event = await fixtures.event(db, { name: `Aufguss ${start}`, starts_at: `${start}Z`, ends_at: end, refund_cutoff_at: null, active: false })
  const id = await insert(db, 'event_bookings', { event_id: event, customer_id: customer, places: 2, status: 'confirmed', price_paid: '45.00', ...row })
  for (const [i, name] of ['Bob Test', 'Jim Test'].entries()) {
    await insert(db, 'event_attendees', { event_booking_id: id, attendee_type: i === 0 ? 'account_holder' : 'guest', name, date_of_birth: BIRTHDAY, unit_price: '22.50', price_level: 'public', created_at: `2026-11-01T09:00:0${i}Z` })
  }
  return id
}

/** The fake Stripe as Bob's failed renewal leaves it: the renewal invoice (£40.00) declined, Stripe's next try on 7 December. */
function failedRenewal(): FakeStripe {
  const stripe = new FakeStripe()
  stripe.addPrice(STRIPE_PRICE, 4000, 'month')
  stripe.addSubscription(FAILED_SUBSCRIPTION, BOB_STRIPE, STRIPE_PRICE)
  stripe.startRenewal(FAILED_SUBSCRIPTION)
  const { invoice } = stripe.renewalFails(FAILED_SUBSCRIPTION)
  stripe.setNextPaymentAttempt(invoice, Date.UTC(2026, 11, 7, 14, 0) / 1000)
  return stripe
}

/** Cy's saved card's expiry (month, year), or none known. */
const cardExpiry = (month: number | null, year: number | null) =>
  db.query('UPDATE customers SET saved_card_exp_month = $2::integer, saved_card_exp_year = $3::integer WHERE id = $1::uuid', [cy, month, year])
const cysCard = async () => (await dashboardOf(CY)).attention.filter((item) => item.kind === 'card_expiring')

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${BOB}'), ('${KIT}'), ('${NEW}'), ('${CY}'); SET ROLE paddock_worker;`)
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: STAFF_LAST_NAME, email: STAFF_EMAIL })
  // Figma's Full: Bob holds everything, his card in its last month (December 2026).
  bob = await fixtures.customer(db, {
    first_name: 'Bob',
    last_name: 'Test',
    email: 'w92d-bob@example.com',
    phone: '07700 900123',
    address_line1: '12 Market Street',
    city: 'Hebden Bridge',
    postcode: 'HX7 6AA',
    auth_user_id: BOB,
    date_of_birth: BIRTHDAY,
    stripe_customer_id: BOB_STRIPE,
    saved_payment_method_id: BOB_CARD,
    saved_card_brand: 'visa',
    saved_card_last4: '1234',
    saved_card_exp_month: 12,
    saved_card_exp_year: 2026,
    marketing_consent: true,
    birthday_marketing_consent: true,
  })
  // £30 store credit, added by the club (its staff and note planted: the Dashboard says only the balance).
  await insert(db, 'store_credit_transactions', { customer_id: bob, amount: '30.00', balance_after: '30.00', reason: 'manual_adjustment', created_at: '2026-11-01T09:00:00Z', staff_id: jo, note: STAFF_NOTE })
  await db.query("UPDATE customers SET store_credit_balance = '30.00' WHERE id = $1", [bob])
  // Kit: one booking tomorrow; no date of birth (Birthday treat not shown, whatever the consent); texts on; reminders
  // off; nothing to spend.
  kit = await fixtures.customer(db, {
    first_name: 'Kit',
    last_name: 'Other',
    email: 'w92d-kit@example.com',
    auth_user_id: KIT,
    date_of_birth: null,
    birthday_marketing_consent: true,
    sms_consent_at: '2026-11-01T09:00:00Z',
    booking_reminders: false,
    address_line1: '1 Half Street',
  })
  // A brand-new account (Figma's Sparse, before anything is bought).
  newcomer = await fixtures.customer(db, { first_name: 'New', last_name: 'Person', email: 'w92d-new@example.com', auth_user_id: NEW, date_of_birth: null })
  // Cy: a saved card whose expiry each card test sets.
  cy = await fixtures.customer(db, { first_name: 'Cy', last_name: 'Card', email: 'w92d-cy@example.com', auth_user_id: CY, saved_payment_method_id: 'pm_W92D_PLANTED_CY', saved_card_brand: 'mastercard', saved_card_last4: '4444' })
  contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy', sanity_service_type_id: 'contrast-therapy' })
  band = await fixtures.band(db, { name: 'Off-Peak' })
  plan.foal = await fixtures.plan(db, { name: 'Core - 4 Sessions', level: 'core', sessions_included: 4, addons_included: 1, price_monthly: '45.00' })
  plan.champion = await fixtures.plan(db, { name: 'Champion - All-Access', level: 'all_access', is_unlimited: true, sessions_included: 0, addons_included: 4, price_yearly: '1600.00' })

  // Memberships: active (2 of 4 left), unlimited, payment failed, cancelling, ended.
  m.active = await fixtures.membership(db, { customer_id: bob, plan_id: plan.foal, billing_frequency: 'monthly', start_date: '2026-09-12', next_renewal_date: '2026-12-12', addon_credits_remaining: 1 })
  const activeNow = await period(m.active, '2026-11-12', '2026-12-11')
  m.unlimited = await fixtures.membership(db, { customer_id: bob, plan_id: plan.champion, billing_frequency: 'yearly', start_date: '2026-02-01', next_renewal_date: '2027-02-01', is_herd: true, addon_credits_remaining: 3, bonus_addon_credits: 2 })
  await period(m.unlimited, '2026-12-01', '2026-12-31', { credits_allocated: 0, is_unlimited: true })
  m.failed = await fixtures.membership(db, {
    customer_id: bob,
    plan_id: plan.foal,
    billing_frequency: 'monthly',
    start_date: '2026-07-01',
    next_renewal_date: '2026-12-01',
    subscription_status: 'past_due',
    stripe_subscription_id: FAILED_SUBSCRIPTION,
  })
  m.cancelling = await fixtures.membership(db, { customer_id: bob, plan_id: plan.foal, billing_frequency: 'monthly', start_date: '2026-08-20', next_renewal_date: '2026-12-20', cancel_effective_date: '2027-01-19' })
  m.ended = await fixtures.membership(db, { customer_id: bob, plan_id: plan.foal, billing_frequency: 'monthly', start_date: '2026-01-10', subscription_status: 'cancelled', cancel_effective_date: '2026-06-09' })

  // Bookings: cancelled later today; one a checkout is still paying for (WQ103) tomorrow; the next visit on Monday; a
  // Payment needed booking on Tuesday; one the failed membership's credit paid for on Wednesday (flagged by the failed
  // renewal); one last week.
  b.cancelled = await booking(bob, '2026-12-05T18:00:00', { status: 'cancelled', cancelled_at: '2026-12-04T10:00:00Z', cancel_reason: CANCEL_REASON })
  b.held = await booking(bob, '2026-12-06T10:00:00')
  const checkout = await order(bob, { order_total: '20.00', payment_status: 'pending', created_at: '2026-12-05T09:00:00Z' })
  await line(checkout, { item_type: 'booking', booking_id: b.held, unit_price: '20.00', line_total: '20.00' })
  b.next = await booking(bob, '2026-12-07T08:00:00', { special_requests: SPECIAL_REQUEST, price_paid: '18.00' })
  const paid = await order(bob, { order_total: '18.00', payment_status: 'paid', created_at: '2026-12-01T09:00:00Z' })
  await line(paid, { item_type: 'booking', booking_id: b.next, unit_price: '18.00', line_total: '18.00' })
  b.payTomorrow = await booking(bob, '2026-12-08T10:00:00', { status: 'payment_needed', payment_due_by: '2026-12-06T12:00:00Z' })
  b.payCredit = await booking(bob, '2026-12-09T10:00:00', {
    status: 'payment_needed',
    payment_due_by: '2026-12-07T10:00:00Z',
    price_paid: '0.00',
    redemption_source: 'membership_credit',
    redeemed_membership_id: m.failed,
  })
  b.past = await booking(bob, '2026-12-01T10:00:00', { redemption_source: 'membership_credit', redeemed_membership_id: m.active, credit_period_id: activeNow, price_paid: '0.00' })
  await booking(bob, '2026-11-28T10:00:00', { redemption_source: 'membership_credit', redeemed_membership_id: m.active, credit_period_id: activeNow, price_paid: '0.00' })
  b.kits = await booking(kit, '2026-12-06T09:00:00')

  // Passes: last day today; in 14 days (the edge); in 15; used up; expired yesterday; one a checkout is still paying
  // for; one a year away.
  const passType = await fixtures.passType(db, { name: 'All-Access - 5 Session Pass', sessions_included: 5 })
  p.today = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 1, expiry_date: '2026-12-05', purchase_date: '2026-09-05' })
  p.fortnight = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 3, expiry_date: '2026-12-19', purchase_date: '2026-09-19' })
  p.later = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 5, expiry_date: '2026-12-20', purchase_date: '2026-09-20' })
  p.used = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 0, expiry_date: '2026-12-10', purchase_date: '2026-09-10' })
  p.expired = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 2, expiry_date: '2026-12-04', purchase_date: '2026-09-04' })
  const passCheckout = await order(bob, { order_total: '75.00', payment_status: 'failed', created_at: '2026-12-04T09:00:00Z' })
  const passLine = await line(passCheckout, { item_type: 'session_pass', unit_price: '75.00', line_total: '75.00' })
  p.held = await fixtures.pass(db, { customer_id: bob, pass_type_id: passType, sessions_remaining: 5, expiry_date: '2026-12-12', purchase_date: '2026-12-04', order_line_item_id: passLine })
  p.nextYear = await fixtures.pass(db, { customer_id: kit, pass_type_id: passType, sessions_remaining: 5, expiry_date: '2027-12-01', purchase_date: '2026-12-01' })

  // Event bookings: the next (27 December); a sooner one cancelled; one gone by.
  e.cancelled = await eventBooking(bob, '2026-12-20T16:00:00', { status: 'cancelled', cancelled_at: '2026-12-02T10:00:00Z' })
  e.next = await eventBooking(bob, '2026-12-27T16:00:00')
  e.past = await eventBooking(bob, '2026-11-20T16:00:00')
}, 120_000)
afterEach(() => {
  replayStripe.current = null
  vi.setSystemTime(new Date(NOW))
})
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

describe('W92d: GET dashboard', () => {
  it("Figma's Full: the stats, what needs attention (payment problems first, L-A14), the next visit and event, the info and the preferences", async () => {
    replayStripe.current = failedRenewal()
    const bobs = await dashboardOf(BOB)
    expect(bobs.firstName).toBe('Bob')
    expect(bobs.sections).toEqual(['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences'])
    // The store credit to spend; a stat per running membership (the Membership page's order) and per pass still to use
    // (soonest to expire first); never an ended membership, a used or expired pass, or one an unpaid checkout sold.
    expect(bobs.storeCredit).toBe('30.00')
    expect(bobs.memberships.map((one) => [one.membershipId, one.status])).toEqual([
      [m.unlimited, 'active'],
      [m.failed, 'payment_failed'],
      [m.cancelling, 'cancelling'],
      [m.active, 'active'],
    ])
    expect(bobs.passes.map((one) => one.passId)).toEqual([p.today, p.fortnight, p.later])
    // L-A14's order: the failed payment, the Payment needed bookings (soonest first), the card, the passes (soonest to
    // expire first), the cancelling membership.
    expect(kindsOf(bobs.attention)).toEqual([
      ['payment_failed', m.failed],
      ['payment_needed', b.payTomorrow],
      ['payment_needed', b.payCredit],
      ['card_expiring', '1234'],
      ['pass_expiring', p.today],
      ['pass_expiring', p.fortnight],
      ['membership_cancelling', m.cancelling],
    ])
    expect(bobs.attention).toEqual([
      {
        kind: 'payment_failed',
        membershipId: m.failed,
        name: 'Core - 4 Sessions',
        billing: 'monthly',
        card: { brand: 'visa', last4: '1234' },
        // As the Membership page reads it (WQ194): Stripe's own figure and next try; both of its flagged bookings.
        paymentFailed: { amount: '40.00', dueOn: '2026-12-01', nextTry: { kind: 'on', day: '2026-12-07' }, bookingsToPay: 1, payBy: '2026-12-07T10:00:00+00:00' },
      },
      { kind: 'payment_needed', bookingId: b.payTomorrow, name: 'Contrast Therapy', startsAt: '2026-12-08T10:00:00+00:00', payBy: '2026-12-06T12:00:00+00:00' },
      { kind: 'payment_needed', bookingId: b.payCredit, name: 'Contrast Therapy', startsAt: '2026-12-09T10:00:00+00:00', payBy: '2026-12-07T10:00:00+00:00' },
      { kind: 'card_expiring', brand: 'visa', last4: '1234', expMonth: 12, expYear: 2026, expired: false },
      { kind: 'pass_expiring', passId: p.today, name: 'All-Access - 5 Session Pass', expiresOn: '2026-12-05', sessionsLeft: 1, sessions: 5 },
      { kind: 'pass_expiring', passId: p.fortnight, name: 'All-Access - 5 Session Pass', expiresOn: '2026-12-19', sessionsLeft: 3, sessions: 5 },
      { kind: 'membership_cancelling', membershipId: m.cancelling, name: 'Core - 4 Sessions', billing: 'monthly', endsOn: '2027-01-20' },
    ])
    // The next visit: Monday's (In 2 days), not the cancelled one later today or tomorrow's still being paid for.
    expect(bobs.nextVisit).toMatchObject({ bookingId: b.next, name: 'Contrast Therapy', startsAt: '2026-12-07T08:00:00+00:00', tag: 'upcoming', daysAway: 2 })
    expect(bobs.nextEvent).toMatchObject({ eventBookingId: e.next, startsAt: '2026-12-27T16:00:00+00:00', tag: 'upcoming', places: 2, paid: '45.00' })
    expect(bobs.info).toEqual({
      firstName: 'Bob',
      lastName: 'Test',
      email: 'w92d-bob@example.com',
      phone: '07700 900123',
      address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
      card: { brand: 'visa', last4: '1234' },
    })
    expect(bobs.preferences).toEqual({ emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true })
  })

  it("the stats are the sections' own reads: a membership as the Membership page has it (an unlimited plan's add-on credits with their bonus and reset day, W92c2a), a pass as the Passes page has it", async () => {
    replayStripe.current = failedRenewal()
    const bobs = await dashboardOf(BOB)
    const unlimited = bobs.memberships.find((one) => one.membershipId === m.unlimited)
    expect(unlimited).toMatchObject({ name: 'Champion - All-Access', billing: 'yearly', creditsResetOn: null, addOnCredits: { left: 3, of: 4, bonus: 2, resetsOn: '2027-01-01' }, nextPayment: { amount: '1600.00', on: '2027-02-01' } })
    expect(unlimited?.sessionCredits.map((one) => [one.unlimited, one.left])).toEqual([[true, null]])
    const active = bobs.memberships.find((one) => one.membershipId === m.active)
    expect(active).toMatchObject({ creditsResetOn: '2026-12-12', addOnCredits: { left: 1, of: 1 }, nextPayment: { amount: '45.00', on: '2026-12-12' } })
    expect(active?.sessionCredits.map((one) => [one.credits, one.left])).toEqual([[4, 2]])
    expect(bobs.memberships.find((one) => one.membershipId === m.cancelling)).toMatchObject({ endsOn: '2027-01-20', nextPayment: { amount: '45.00', on: '2026-12-20' } })
    expect(bobs.passes[1]).toEqual({ passId: p.fortnight, name: 'All-Access - 5 Session Pass', level: 'all_access', boughtOn: '2026-09-19', expiresOn: '2026-12-19', sessions: 5, sessionsLeft: 3, usedUpOn: null, state: 'active' })
  })

  it('a sparse brand-new account (Figma Sparse, before anything is bought): the greeting, no stats, nothing needing attention, no next visit (the page prompts Book a session), its info and preferences; no Stripe', async () => {
    let made = 0
    replayStripe.current = null
    const answer = await readCustomerDashboard(db, newcomer, {
      startedAt: Date.now(),
      stripe: () => {
        made += 1
        return new FakeStripe()
      },
    })
    expect(answer).toEqual({
      firstName: 'New',
      sections: ['dashboard', 'details', 'preferences'],
      storeCredit: null,
      memberships: [],
      passes: [],
      attention: [],
      nextVisit: null,
      nextEvent: null,
      info: { firstName: 'New', lastName: 'Person', email: 'w92d-new@example.com', phone: null, address: null, card: null },
      // 043's default: booking reminders on; no date of birth, so no Birthday treat (G16).
      preferences: { emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true },
    })
    expect(customerDashboardOutputSchema.safeParse(answer).success).toBe(true)
    expect(made).toBe(0)
  })

  it("Kit's: tomorrow's visit (In 1 day); nothing to spend (no stat); no date of birth (no Birthday treat whatever the consent, G16); texts on; reminders off; half an address isn't one", async () => {
    const kits = await dashboardOf(KIT)
    expect(kits.nextVisit).toMatchObject({ bookingId: b.kits, daysAway: 1 })
    expect(kits.storeCredit).toBeNull()
    expect(kits.passes.map((one) => one.passId)).toEqual([p.nextYear])
    expect(kits.attention).toEqual([])
    expect(kits.info).toMatchObject({ address: null, phone: null, card: null })
    expect(kits.preferences).toEqual({ emailNews: false, textMessages: true, birthdayTreat: null, bookingReminders: false })
    // With a date of birth and no consent: "No".
    await db.query("UPDATE customers SET date_of_birth = '1990-05-05', birthday_marketing_consent = false WHERE id = $1", [kit])
    expect((await dashboardOf(KIT)).preferences.birthdayTreat).toBe(false)
    await db.query('UPDATE customers SET date_of_birth = NULL, birthday_marketing_consent = true WHERE id = $1', [kit])
  })

  it("the next visit's days are London's: a session at 00:30 tomorrow, seen at 23:00 tonight in summer, is 1 day away; one later today is 0", async () => {
    // Wednesday 10 June 2026, 23:00 in London (22:00 UTC); the session's wall clock is 00:30 on Thursday the 11th.
    at('2026-06-10T22:00:00Z')
    const summer = await fixtures.customer(db, { first_name: 'Sum', last_name: 'Mer', email: 'w92d-summer@example.com', date_of_birth: null })
    const late = await booking(summer, '2026-06-11T00:30:00')
    let answer = await readCustomerDashboard(db, summer, { startedAt: Date.now(), stripe: () => new FakeStripe() })
    expect(answer.nextVisit).toMatchObject({ bookingId: late, startsAt: '2026-06-11T00:30:00+01:00', daysAway: 1 })
    // 00:10 on the 11th in London (23:10 UTC on the 10th): today.
    at('2026-06-10T23:10:00Z')
    answer = await readCustomerDashboard(db, summer, { startedAt: Date.now(), stripe: () => new FakeStripe() })
    expect(answer.nextVisit).toMatchObject({ bookingId: late, daysAway: 0 })
  })

  it("R1: the customer is always the token's: another customer's id sent is refused before anything is read (W92z2: it was ignored), and no token is refused", async () => {
    // W92z2 (the W92z audit's N-routes 2): the route takes nothing, and a key it doesn't take is refused, in the website's words.
    const asked = await get(`dashboard?customerId=${bob}`, KIT)
    expect(asked.status).toBe(400)
    expect(JSON.stringify(asked.body)).toContain('"code":"VALIDATION"')
    expect(JSON.stringify(asked.body)).not.toContain(bob)
    const kits = (await get('dashboard', KIT)).body.data as CustomerDashboardOutput
    expect(kits.firstName).toBe('Kit')
    const text = JSON.stringify(kits)
    for (const id of [bob, ...Object.values(m), b.next, b.payTomorrow, p.today, p.fortnight, e.next]) expect(text, id).not.toContain(id)
    expect((await get('dashboard', null)).status).toBe(401)
  })

  it("L-A1, R12: only the contract's fields; never the card's payment method, a Stripe id, notes, staff or a date of birth", async () => {
    expect(Object.keys(customerDashboardOutputSchema.shape)).toEqual(['firstName', 'sections', 'storeCredit', 'memberships', 'passes', 'attention', 'nextVisit', 'nextEvent', 'info', 'preferences'])
    expect(customerAttentionSchema.options.map((option) => Object.keys(option.shape))).toEqual([
      ['kind', 'membershipId', 'name', 'billing', 'card', 'paymentFailed'],
      ['kind', 'bookingId', 'name', 'startsAt', 'payBy'],
      ['kind', 'brand', 'last4', 'expMonth', 'expYear', 'expired'],
      ['kind', 'passId', 'name', 'expiresOn', 'sessionsLeft', 'sessions'],
      ['kind', 'membershipId', 'name', 'billing', 'endsOn'],
    ])
    expect(Object.keys(customerDashboardOutputSchema.shape.info.shape)).toEqual(['firstName', 'lastName', 'email', 'phone', 'address', 'card'])
    expect(Object.keys(customerDashboardOutputSchema.shape.preferences.shape)).toEqual(['emailNews', 'textMessages', 'birthdayTreat', 'bookingReminders'])
    replayStripe.current = failedRenewal()
    const text = JSON.stringify(await dashboardOf(BOB))
    for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
    for (const secret of [BOB_CARD, BOB_STRIPE, FAILED_SUBSCRIPTION, jo]) expect(text, secret).not.toContain(secret)
  })
})

describe('W92d: L-A14 card expiring, from the first day of its last month', () => {
  it('in its last month (by London date, winter and summer); not the month before; expired once that month has gone by', async () => {
    // December 2026 at 10:00 on the 5th: its last month.
    await cardExpiry(12, 2026)
    expect(await cysCard()).toEqual([{ kind: 'card_expiring', brand: 'mastercard', last4: '4444', expMonth: 12, expYear: 2026, expired: false }])
    // January 2027: not yet; at 23:59 on 31 December not yet; at midnight in London, yes.
    await cardExpiry(1, 2027)
    expect(await cysCard()).toEqual([])
    at('2026-12-31T23:59:00Z')
    expect(await cysCard()).toEqual([])
    at('2027-01-01T00:00:00Z')
    expect(await cysCard()).toMatchObject([{ expMonth: 1, expYear: 2027, expired: false }])
    // Summer: a June card at 23:59 on 31 May in London (22:59 UTC) isn't; at 00:00 on 1 June (23:00 UTC on the 31st) it is.
    await cardExpiry(6, 2026)
    at('2026-05-31T22:59:00Z')
    expect(await cysCard()).toEqual([])
    at('2026-05-31T23:00:00Z')
    expect(await cysCard()).toMatchObject([{ expMonth: 6, expired: false }])
    // November 2026: its last day, 30 November, still expiring; from 1 December, expired (still the card saved).
    await cardExpiry(11, 2026)
    at('2026-11-30T23:59:00Z')
    expect(await cysCard()).toMatchObject([{ expMonth: 11, expired: false }])
    at('2026-12-01T00:00:00Z')
    expect(await cysCard()).toMatchObject([{ expMonth: 11, expired: true }])
  })

  it("W92e2 (the batch 1 review's P5): by London's month in months that end in BST: July 2027 expired from 00:00 BST on 1 August (23:00 UTC on 31 July); March 2027 either side of the spring change", async () => {
    const card = async () => (await cysCard()).map((item) => (item.kind === 'card_expiring' ? [item.expMonth, item.expYear, item.expired] : null))
    await cardExpiry(7, 2027)
    at('2027-07-31T22:59:00Z') // 23:59 BST on 31 July
    expect(await card()).toEqual([[7, 2027, false]])
    at('2027-07-31T23:00:00Z') // 00:00 BST on 1 August, still 31 July by UTC
    expect(await card()).toEqual([[7, 2027, true]])
    at('2027-07-31T23:30:00Z') // 00:30 BST
    expect(await card()).toEqual([[7, 2027, true]])

    await cardExpiry(3, 2027)
    at('2027-02-28T23:59:00Z') // 23:59 GMT on 28 February
    expect(await card()).toEqual([])
    at('2027-03-01T00:00:00Z')
    expect(await card()).toEqual([[3, 2027, false]])
    at('2027-03-31T22:59:00Z') // 23:59 BST on 31 March (the clocks went forward on the 28th)
    expect(await card()).toEqual([[3, 2027, false]])
    at('2027-03-31T23:00:00Z') // 00:00 BST on 1 April
    expect(await card()).toEqual([[3, 2027, true]])
  })

  it("no item without an expiry (a card saved before 043 the fill hasn't reached), or without a card to charge (no payment method kept)", async () => {
    await cardExpiry(null, null)
    expect(await cysCard()).toEqual([])
    await cardExpiry(12, 2026)
    await db.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1', [cy])
    const answer = await dashboardOf(CY)
    expect([answer.attention, answer.info.card]).toEqual([[], null])
    await db.query("UPDATE customers SET saved_payment_method_id = 'pm_W92D_PLANTED_CY' WHERE id = $1", [cy])
  })
})

describe(`W92d: L-A14 pass expiring soon, from ${PASS_EXPIRING_DAYS} days before its last day, with sessions left`, () => {
  it('its last day today and in 14 days: listed; in 15 days: not, until London midnight; used up, expired, or sold by an unpaid checkout: never', async () => {
    replayStripe.current = failedRenewal()
    const expiring = (answer: CustomerDashboardOutput) => answer.attention.flatMap((item) => (item.kind === 'pass_expiring' ? [item.passId] : []))
    expect(expiring(await dashboardOf(BOB))).toEqual([p.today, p.fortnight])
    // 23:59 on the 5th in London: the 20th is still 15 days away.
    at('2026-12-05T23:59:00Z')
    replayStripe.current = failedRenewal()
    expect(expiring(await dashboardOf(BOB))).toEqual([p.today, p.fortnight])
    // Midnight: the 6th. Today's pass has gone by (expired: no stat, no item); the 20th is 14 days away.
    at('2026-12-06T00:00:00Z')
    replayStripe.current = failedRenewal()
    const sixth = await dashboardOf(BOB)
    expect(expiring(sixth)).toEqual([p.fortnight, p.later])
    expect(sixth.passes.map((one) => one.passId)).toEqual([p.fortnight, p.later])
  })

  // W92e2 (the batch 1 review's P6): today and day +14 counted by London's date, in BST and on the 25-hour day.
  const passHolder = async (tag: string) => {
    const id = await fixtures.customer(db, { first_name: tag, last_name: 'Time', email: `w92e2-${tag.toLowerCase()}@example.com`, date_of_birth: null })
    const passType = await fixtures.passType(db, { name: 'All-Access - 5 Session Pass', sessions_included: 5 })
    const pass = (expiry: string) => fixtures.pass(db, { customer_id: id, pass_type_id: passType, sessions_remaining: 2, expiry_date: expiry, purchase_date: '2026-01-01' })
    const seen = async () => {
      const answer = await readCustomerDashboard(db, id, { startedAt: Date.now(), stripe: () => new FakeStripe() })
      return { attention: answer.attention.flatMap((item) => (item.kind === 'pass_expiring' ? [item.passId] : [])), stats: answer.passes.map((one) => one.passId) }
    }
    return { pass, seen }
  }

  it('W92e2 (P6) summer: at 23:59 BST the 15th is still day +1 and the 29th day +15; at 00:00 BST (23:00 UTC, still the 14th by UTC) the 14th has gone and the 29th is day +14', async () => {
    const { pass, seen } = await passHolder('Gus')
    const p14 = await pass('2027-07-14')
    const p15 = await pass('2027-07-15')
    const p29 = await pass('2027-07-29')
    const p30 = await pass('2027-07-30')
    at('2027-07-14T22:59:00Z') // 23:59 BST on 14 July
    expect(await seen()).toEqual({ attention: [p14, p15], stats: [p14, p15, p29, p30] })
    at('2027-07-14T23:00:00Z') // 00:00 BST on 15 July
    expect(await seen()).toEqual({ attention: [p15, p29], stats: [p15, p29, p30] })
  })

  it("W92e2 (P6) autumn 2026: London's 25 October runs from 23:00 UTC on the 24th to 00:00 UTC on the 26th", async () => {
    const { pass, seen } = await passHolder('Hap')
    const p25 = await pass('2026-10-25')
    const p8 = await pass('2026-11-08')
    const p9 = await pass('2026-11-09')
    const attention = async () => (await seen()).attention
    at('2026-10-24T22:59:00Z') // 23:59 BST on the 24th
    expect(await attention()).toEqual([p25])
    at('2026-10-24T23:00:00Z') // 00:00 BST on the 25th
    expect(await attention()).toEqual([p25, p8])
    at('2026-10-25T23:59:00Z') // 23:59 GMT on the 25th, its 25th hour
    expect(await attention()).toEqual([p25, p8])
    at('2026-10-26T00:00:00Z')
    expect(await attention()).toEqual([p8, p9])
  })
})
