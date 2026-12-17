import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type {
  BagQuoteOutput,
  BookingAddOnsQuote,
  BookingChangeOutput,
  BookingGuestQuote,
  BookingMoveQuote,
  BookingSettleQuote,
  PlaceOrderInput,
  WebsiteOrderOutput,
  WebsiteOrderRefusalDetails,
  WebsiteSettleOutput,
} from '@/contracts'
import { POST as addOnsRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/route'
import { POST as addOnsQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/quote/route'
import { POST as guestPressRoute } from '@/app/api/v1/customer/bookings/[bookingId]/guests/route'
import { POST as guestQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/guests/quote/route'
import { POST as moveRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/route'
import { POST as moveQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/quote/route'
import { POST as settleChangeRoute } from '@/app/api/v1/customer/bookings/[bookingId]/settle/route'
import { POST as settleChangeQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/settle/quote/route'
import { POST as customerOrderRoute } from '@/app/api/v1/customer/orders/route'
import { POST as customerSettleRoute } from '@/app/api/v1/customer/orders/[orderId]/settle/route'
import { POST as customerQuoteRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as emailRoute } from '@/app/api/v1/shop/checkout/email/route'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { dispatchStripeEvent, type RpcClient } from '@/app/api/stripe/webhook/dispatch'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { redactForLog } from '@/server/http/log'
import { signLinkToken } from '@/server/http/link-token'
import { addGuestToBooking } from '@/server/rules/bookings/add-guest'
import { getBookingDetail } from '@/server/rules/bookings/admin'
import { setStatus } from '@/server/rules/bookings/edits'
import { WEBSITE_PAYMENT_OPEN_MESSAGE } from '@/server/rules/bookings/failure-messages'
import { moveBooking } from '@/server/rules/bookings/move'
import { CUSTOMER_CANCEL_WORDS } from '@/server/rules/customer/cancel-words'
import { quoteCustomerBookingCancel } from '@/server/rules/customer/cancels'
import { finishPayment, ON_A_CARD, payingAs, paymentOf, post as postChange, refusalOf, type Answer as ChangeAnswer } from '@/server/rules/testing/customer-changes'
import { insert } from '@/server/rules/testing/database'
import { ID, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { BOOKING_KINDS_ON } from '@/server/rules/testing/sweep/booking-presses'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe, fakeStripeErrors } from '@/server/stripe/fake'
import { deleteMadeStripeCustomers } from './made-customer-stripe'
import { BAG_WORDS } from './bag-words'
import { closeStuckItem } from './close-stuck'
import { ORDER_STILL_PROCESSING_MESSAGE } from './failure-messages'
import { WEBSITE_COUPON_NAME } from './membership'
import { placeOrder } from './place-order'
import { reconcile } from './reconcile'
import { STUCK_WORDS, stuckList, WEBSITE_STUCK_NOTE } from './stuck-list'
import { undoOrder } from './undo-order'
import { settleWebsiteOrder } from './website-settle'
import { ROUTE_DETAILS_WORDS, SETTLE_WORDS, WEBSITE_WORDS } from './website-words'

// Brief W89c (the W89a plan's W89c row; 2.1, 3.1 to 3.8, 7, 9.2; WQ140): the website's order, through its routes as the
// website will press them, on the replay's seed and live schema (its clock: 10 Nov 2026 09:00, standing still). The
// figures each press confirms are the checkout quote's own, asked first as the page does. Stripe is the fake; Turnstile,
// the press limit and the Health & Safety page's version are stand-ins a test can turn. Sam (no membership, £30 store
// credit, a date of birth, a saved Visa 4242), Mo (Core, Herd, 4 session credits this period, 2 add-on credits), Kit and
// Lee (new, nothing held) sign in; a guest is always a new email. Each test books its own day, so none waits on another.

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
const gates = vi.hoisted(() => ({
  turnstile: true,
  allowed: true,
  version: '2026-11-27T10:15:02Z' as string | null,
  stripe: null as unknown,
  /** The wrong-code limiter the routes are given (W89b's): none, as outside the Worker, unless a test sets one. */
  codes: null as null | (() => Promise<boolean>),
  /** W89c2 (S7): the Turnstile actions asked for, in order. */
  actions: [] as string[],
}))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => (gates.codes ? { allow: gates.codes } : null), checkoutAllowed: async () => gates.allowed }))
vi.mock('@/server/http/turnstile', () => ({
  TURNSTILE_HEADER: 'turnstile-token',
  // W89c2 (S7): each check names its widget's action; the stand-in notes which, for the test that holds them.
  turnstilePasses: async (request: Request, action: string) => {
    gates.actions.push(action)
    return gates.turnstile && request.headers.get('turnstile-token') === 'good-token'
  },
}))
vi.mock('@/server/rules/orders/waiver-version', () => ({ readHealthAndSafetyVersion: async () => gates.version }))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => gates.stripe,
}))

const SAM = '33000000-0000-4000-8000-00000000c101'
const MO = '33000000-0000-4000-8000-00000000c102'
const KIT = { auth: '33000000-0000-4000-8000-00000000c103', id: '10000000-0000-4000-8000-00000000c103' }
const LEE = { auth: '33000000-0000-4000-8000-00000000c104', id: '10000000-0000-4000-8000-00000000c104' }
const SECRET = 'w89c-the-link-signing-secret-for-these-tests-only'
const ON = 'website_orders,card_moves'

let environment: ReplayEnvironment
let db: Db
let stripe: FakeStripe

/** A public session on a day of its own (15 Nov on), 10:00, ten places. */
const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails } } }

const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })

function post(path: string, body: unknown, headers: Record<string, string>): Request {
  return new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

/** What only the order takes (contracts/website-order.ts), left out of the checkout quote's body. */
const ORDER_ONLY = new Set(['agreed', 'confirmed', 'contact', 'payWith', 'saveCard'])

/** The checkout quote the page asks first, for the figures it confirms. */
async function quote(body: Record<string, unknown>, as: string | null): Promise<BagQuoteOutput> {
  const bag = Object.fromEntries(Object.entries(body).filter(([key]) => !ORDER_ONLY.has(key)))
  const route = (as ? customerQuoteRoute : publicQuoteRoute) as (request: Request) => Promise<Response>
  const answer = await json<BagQuoteOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/bag-quote`, { mode: 'checkout', ...bag }, as ? { authorization: `Bearer ${as}` } : {})))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as BagQuoteOutput
}

type Figures = { amountDue: string; toPay: string }

/** Presses Pay: the order route (signed in as `as`, or a guest), with Turnstile's token and a press key. */
async function pay(body: Record<string, unknown>, as: string | null, options: { key?: string; confirmed?: Figures; turnstile?: string } = {}): Promise<Answer<WebsiteOrderOutput>> {
  const figures = options.confirmed ?? (await quote(body, as).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' })))
  const headers: Record<string, string> = { 'idempotency-key': options.key ?? crypto.randomUUID(), 'turnstile-token': options.turnstile ?? 'good-token', ...(as ? { authorization: `Bearer ${as}` } : {}) }
  const route = (as ? customerOrderRoute : guestOrderRoute) as (request: Request) => Promise<Response>
  return json<WebsiteOrderOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/orders`, { agreed: { terms: true, safety: true }, ...body, confirmed: figures }, headers)))
}

/** Presses Pay and expects the order placed. */
async function placed(body: Record<string, unknown>, as: string | null): Promise<WebsiteOrderOutput> {
  const answer = await pay(body, as)
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as WebsiteOrderOutput
}

/** The page asks how its payment ended. */
async function settle(orderId: string, as: string | null, token?: string): Promise<Answer<WebsiteSettleOutput>> {
  const route = (as ? customerSettleRoute : guestSettleRoute) as (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
  const path = `/api/v1/${as ? 'customer' : 'shop'}/orders/${orderId}/settle`
  return json<WebsiteSettleOutput>(await route(post(path, as ? {} : { token }, as ? { authorization: `Bearer ${as}` } : {}), { params: Promise.resolve({ orderId }) }))
}

const you = (name = 'Sam Test', dateOfBirth = '1990-01-01') => ({ name, dateOfBirth })
const guest = (name: string) => ({ name, email: `${name.split(' ')[0]?.toLowerCase()}@example.test` })
const booking = (session: string, people: number, extra: Record<string, unknown> = {}) => ({
  lineId: `b-${session.slice(-2)}`,
  session,
  people,
  guests: [you(), ...Array.from({ length: people - 1 }, (_, i) => guest(`Guest${i + 1} Test`))],
  guestsOver18Confirmed: people > 1,
  ...extra,
})

type OrderRow = { payment_status: string; payment_method: string | null; order_source: string; customer_id: string; reader_payment: Record<string, unknown> | null; stripe_payment_intent_id: string | null }
const orderOf = async (orderId: string): Promise<OrderRow | undefined> =>
  (await db.query<OrderRow>('SELECT payment_status, payment_method, order_source, customer_id, reader_payment, stripe_payment_intent_id FROM orders WHERE id = $1', [orderId]))[0]
/** How many rows `sql` (this file's own fixed text) returns. */
async function count(sql: string, params: string[] = []): Promise<number> {
  const counted = `SELECT count(*)::int AS n FROM (${sql}) x`
  return Number((await db.query<{ n: number }>(counted, params))[0]?.n ?? 0)
}
const intentCreates = (orderId: string) => stripe.calls.filter((call) => call.method === 'paymentIntents.create' && call.idempotencyKey === `${orderId}:website-intent`)
/**
 * W92e2: the consent rows on a customer (`customer.marketing_consent`, `customer.sms_consent`), by action, then order:
 * compared as a set, as `at` can't order two presses a few milliseconds apart (audit.recordAll spaces its rows a
 * millisecond apart from its own clock, so a later press's row can come first).
 */
const consentRowsOf = (customerId: string) =>
  db.query<{ action: string; actor_type: string; actor_id: string; details: Record<string, unknown> }>(
    "SELECT action, actor_type, actor_id, details FROM audit_log WHERE entity_type = 'customer' AND entity_id = $1 AND action IN ('customer.marketing_consent', 'customer.sms_consent') ORDER BY action, details->>'orderId'",
    [customerId]
  )
const bookingOf = async (orderId: string): Promise<string> =>
  (await db.query<{ booking_id: string }>("SELECT booking_id FROM order_line_items WHERE order_id = $1 AND item_type = 'booking'", [orderId]))[0]?.booking_id as string
/** Ages a held order's pending record past reconcile's 15 minutes. */
const ageHeld = (orderId: string) =>
  db.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{created_at}', to_jsonb(now() - interval '20 minutes')) WHERE id = $1", [orderId])
const runReconcile = (requestId: string) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId, maxItems: 50, budgetMs: 60_000, orderSwitch: ON })

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  stripe = new FakeStripe()
  gates.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', ON)
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'), ('${KIT.auth}'), ('${LEE.auth}'); SET ROLE paddock_worker;`)
  await seed(db, stripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  // Kit and Lee: signed in, no date of birth, phone, card, address or membership.
  await insert(db, 'customers', { id: KIT.id, first_name: 'Kit', last_name: 'New', email: 'kit@example.test', auth_user_id: KIT.auth })
  await insert(db, 'customers', { id: LEE.id, first_name: 'Lee', last_name: 'New', email: 'lee@example.test', auth_user_id: LEE.auth })
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  // Sam's own pass is put aside, so "no credit" means none.
  await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])
  for (let n = 0; n < 24; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-0000000089${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
  await db.query("UPDATE addons SET sanity_addon_id = 'towel' WHERE id = $1", [ID.addon])
  await db.query("UPDATE events SET sanity_event_id = 'full-moon', has_extra_waiver = true, extra_waiver_version = 'ew-2026-11' WHERE id = $1", [ID.event])
  await db.query("UPDATE membership_plans SET sanity_plan_id = 'core-plan' WHERE id = $1", [ID.plan])
  await db.query("UPDATE session_pass_types SET sanity_pass_type_id = 'five-pass' WHERE id = $1", [ID.passType])
})
afterAll(() => environment.stop())

describe('the gates, before anything is read (W89a plan L19, L4; WQ4)', () => {
  const confirmed = { amountDue: '20.00', toPay: '20.00' }

  it("switched off: both order routes and the email check answer in the customer's words, nothing written", async () => {
    vi.stubEnv('ORDER_SWITCH', 'no_stripe,saved_card,reader,membership,card_moves')
    try {
      const orders = await count('SELECT id FROM orders')
      for (const as of [null, SAM]) {
        const answer = await pay({ bookings: [booking(day(0), 1)], ...(as ? {} : { contact: { email: 'off@example.test' } }) }, as, { confirmed })
        expect([answer.status, answer.body.error?.code, answer.body.error?.message, answer.body.error?.details?.reason]).toEqual([501, 'ORDER_PATH_OFF', WEBSITE_WORDS.switched_off, 'switched_off'])
      }
      const email = await json(await emailRoute(post('/api/v1/shop/checkout/email', { email: 'sam@example.com' }, { 'turnstile-token': 'good-token' })))
      expect([email.status, email.body.error?.code]).toEqual([501, 'ORDER_PATH_OFF'])
      expect(await count('SELECT id FROM orders')).toBe(orders)
    } finally {
      vi.stubEnv('ORDER_SWITCH', ON)
    }
  })

  it('Turnstile (no token, or one Cloudflare refuses) and the press limit refuse first, nothing written', async () => {
    const orders = await count('SELECT id FROM orders')
    const refused = await pay({ bookings: [booking(day(0), 1)] }, SAM, { confirmed, turnstile: 'bad-token' })
    expect([refused.status, refused.body.error?.details?.reason, refused.body.error?.message]).toEqual([403, 'security_check', WEBSITE_WORDS.security_check])
    gates.allowed = false
    try {
      const limited = await pay({ bookings: [booking(day(0), 1)] }, SAM, { confirmed })
      expect([limited.status, limited.body.error?.code, limited.body.error?.details?.reason]).toEqual([429, 'RATE_LIMITED', 'too_many_tries'])
    } finally {
      gates.allowed = true
    }
    expect(await count('SELECT id FROM orders')).toBe(orders)
  })

  it('W89d: a membership or a pass is placed now (no longer NOT_BUILT): without the membership agreement, or the buyer\'s date of birth, refused as data, nothing written', async () => {
    const customers = await count('SELECT id FROM customers')
    const buyer = { firstName: 'Mem', lastName: 'Ber', dateOfBirth: '1990-01-01' }
    const membership = await pay({ membership: { membershipPlan: 'core-plan', billing: 'monthly' }, buyer, contact: { email: 'm1@example.test' } }, null, { confirmed: { amountDue: '40.00', toPay: '40.00' } })
    expect([membership.status, membership.body.error?.code, membership.body.error?.details?.reason, membership.body.error?.details?.ticks]).toEqual([400, 'VALIDATION', 'terms_needed', ['membership']])
    const pass = await pay({ sessionPass: { sessionPass: 'five-pass' }, buyer: { firstName: 'Pas', lastName: 'Ser' }, contact: { email: 'p1@example.test' } }, null, { confirmed: { amountDue: '50.00', toPay: '50.00' } })
    expect([pass.body.error?.details?.reason, pass.body.error?.details?.fields]).toEqual(['details_needed', [{ path: 'buyer.dateOfBirth', reason: 'required', message: expect.any(String) }]])
    expect(await count('SELECT id FROM customers')).toBe(customers)
  })

  it("the body can't name a customer, a price or a gift card's id, and a guest can't ask for a saved card (every object strict)", async () => {
    for (const extra of [{ customerId: ID.customer }, { price: '1.00' }, { payment: { giftCards: [{ giftCardId: ID.giftCard, amount: 5 }] } }]) {
      const answer = await pay({ bookings: [booking(day(0), 1)], ...extra }, SAM, { confirmed })
      expect(answer.body.error?.code, JSON.stringify(extra)).toBe('VALIDATION')
    }
    const guestSaved = await pay({ bookings: [booking(day(0), 1)], contact: { email: 'x@example.test' }, payWith: 'saved_card' }, null, { confirmed })
    expect(guestSaved.body.error?.code).toBe('VALIDATION')
  })
})

describe('a guest, always a new email (WQ140, W89a plan L5)', () => {
  it("pays by card: T1 makes the record and the order (online, pending, the holder's waiver), the intent is the Worker's; settle reads Stripe and finishes it (T2), safe twice", async () => {
    const body = { bookings: [booking(day(1), 1, { guests: [you('Ann Guestly')] })], contact: { email: ' Ann@Example.TEST ', emailNews: true, textNews: true, phone: '07700 900123' } }
    const answer = await placed(body, null)
    expect([answer.status, answer.payment?.amount, answer.payment?.savedCard]).toEqual(['pending_payment', '20.00', false])
    expect(answer.orderNumber).toMatch(/^PAD-\d+$/)
    expect(answer.token).toMatch(/^v1\.\d+\.[A-Za-z0-9_-]{43}$/)

    // The record: the names from the holder's own place, the email lower-cased, the date of birth and the ticks.
    const [customer] = await db.query<Record<string, unknown>>(
      "SELECT first_name, last_name, email, phone, date_of_birth::text AS dob, marketing_consent, sms_consent_at IS NOT NULL AS sms, auth_user_id FROM customers WHERE email = 'ann@example.test'"
    )
    expect(customer).toEqual({ first_name: 'Ann', last_name: 'Guestly', email: 'ann@example.test', phone: '07700 900123', dob: '1990-01-01', marketing_consent: true, sms: true, auth_user_id: null })
    const order = await orderOf(answer.orderId)
    // W92e2 (the W92e report's 8.1): each consent a tick turned on has its own row, as Preferences writes them: the new
    // customer's own choice, at the checkout, with the order (T1 wrote both with the record).
    const ann = order?.customer_id as string
    expect((await consentRowsOf(ann)).map((row) => [row.action, row.actor_type, row.actor_id, row.details])).toEqual([
      ['customer.marketing_consent', 'customer', ann, { channel: 'customer', how: 'checkout', marketingConsent: true, orderId: answer.orderId }],
      ['customer.sms_consent', 'customer', ann, { channel: 'customer', how: 'checkout', smsConsent: true, orderId: answer.orderId }],
    ])
    const record = order?.reader_payment ?? {}
    expect([order?.payment_status, order?.payment_method, order?.order_source, record['method'], record['channel'], record['customer_made']]).toEqual(['pending', null, 'online', 'website', 'customer', true])
    // L14: the account holder's waiver on their own seat, at the Health & Safety page's version, method `checkout`.
    const seats = await db.query(
      `SELECT g.guest_type, g.waiver_accepted, g.waiver_version, g.waiver_method, g.waiver_accepted_at IS NOT NULL AS at
       FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1`,
      [answer.orderId]
    )
    expect(seats).toEqual([{ guest_type: 'account_holder', waiver_accepted: true, waiver_version: gates.version, waiver_method: 'checkout', at: true }])

    // The intent: the Worker's figure, cards only, the order in its metadata, under the order's key; no receipt.
    const [create] = intentCreates(answer.orderId)
    expect(create?.params).toMatchObject({
      amount: 2000,
      currency: 'gbp',
      payment_method_types: ['card'],
      metadata: { order_id: answer.orderId, supabase_customer_id: order?.customer_id, flow: 'website' },
      description: `Paddock order ${answer.orderNumber}`,
    })
    expect(create?.params).not.toHaveProperty('setup_future_usage')
    expect(create?.params).not.toHaveProperty('receipt_email')
    expect(create?.params).not.toHaveProperty('payment_method')

    // The customer confirms in the browser (Apple Pay); the page asks; T2 records the card that paid.
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string, { brand: 'visa', last4: '1881', wallet: 'apple_pay' })
    expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'paid' })
    const paid = await orderOf(answer.orderId)
    expect([paid?.payment_status, paid?.payment_method, paid?.stripe_payment_intent_id, paid?.reader_payment?.['card']]).toEqual([
      'paid',
      'card',
      answer.payment?.paymentIntentId,
      { brand: 'visa', last4: '1881', wallet: 'apple_pay' },
    ])
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'order.paid' AND entity_id = $1", [answer.orderId])).toBe(1)
  })

  it('an email already on file (any case) is refused with email_needs_code before anything is written', async () => {
    const before = [await count('SELECT id FROM orders'), await count('SELECT id FROM customers')]
    const answer = await pay({ bookings: [booking(day(2), 1)], contact: { email: 'SAM@example.com' } }, null)
    expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason, answer.body.error?.message]).toEqual([403, 'EMAIL_NEEDS_CODE', 'email_needs_code', WEBSITE_WORDS.email_needs_code])
    expect([await count('SELECT id FROM orders'), await count('SELECT id FROM customers')]).toEqual(before)
    expect(stripe.calls.filter((call) => call.method === 'customers.create' && JSON.stringify(call.params).includes('sam@example.com'))).toEqual([])
  })

  it('a declined card holds nothing (L2): settle cancels the intent and undoes the order, its record removed; a late 3D Secure success after it takes nothing; Pay again is a new order', async () => {
    const body = { bookings: [booking(day(3), 1, { guests: [you('Bea Declined')] })], contact: { email: 'bea@example.test' } }
    const first = await placed(body, null)
    const intent = first.payment?.paymentIntentId as string
    stripe.declineCardPayment(intent)
    expect((await settle(first.orderId, null, first.token)).body.data).toEqual({ orderId: first.orderId, status: 'not_paid', message: SETTLE_WORDS.not_paid })
    expect(await orderOf(first.orderId)).toBeUndefined()
    expect(await count("SELECT 1 FROM customers WHERE email = 'bea@example.test'")).toBe(0)
    expect(await count("SELECT 1 FROM bookings WHERE session_id = $1 AND status <> 'cancelled'", [day(3)])).toBe(0)
    expect((await stripe.paymentIntents.retrieve(intent)).status).toBe('canceled')
    const [undo] = await db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [first.orderId])
    expect([undo?.details['customerMade'], undo?.details['customerRemoved']]).toEqual([true, true])
    // The bank's late yes (3D Secure answered after the undo): Stripe refuses it on a cancelled intent, so nothing is taken.
    expect(() => stripe.confirmCardPayment(intent)).toThrow(/canceled/)
    expect(stripe.chargedByIntent.get(intent)).toBeUndefined()
    const second = await placed(body, null)
    expect([second.status, second.orderId === first.orderId]).toEqual(['pending_payment', false])
  })

  it("the details the checkout can't go ahead without, each by its place; the ticks; nothing written", async () => {
    const orders = await count('SELECT id FROM orders')
    const missing = await pay({ bookings: [booking(day(4), 2, { guests: [you('Cy Field'), { name: 'Dee Field' }] })], contact: { email: 'cy@example.test' } }, null)
    expect([missing.status, missing.body.error?.details?.reason]).toEqual([400, 'details_needed'])
    expect(missing.body.error?.details?.fields?.map((field) => `${field.path} ${field.reason}`)).toEqual(['bookings.0.guests.1.email required'])
    const noTerms = await pay({ bookings: [booking(day(4), 1, { guests: [you('Cy Field')] })], contact: { email: 'cy@example.test' }, agreed: { terms: false } }, null)
    expect([noTerms.body.error?.details?.reason, noTerms.body.error?.details?.ticks]).toEqual(['terms_needed', ['terms', 'safety']])
    expect(await count('SELECT id FROM orders')).toBe(orders)
    expect(await count("SELECT 1 FROM customers WHERE email = 'cy@example.test'")).toBe(0)
  })

  it("the order token: another order's, a changed one or an ended one is not found, in the same words; never logged", async () => {
    const one = await placed({ bookings: [booking(day(5), 1, { guests: [you('Eve Token')] })], contact: { email: 'eve@example.test' } }, null)
    const other = await placed({ bookings: [booking(day(6), 1, { guests: [you('Fay Token')] })], contact: { email: 'fay@example.test' } }, null)
    const ended = await signLinkToken('order', one.orderId, -1, SECRET)
    const changed = `${(one.token as string).slice(0, -2)}xx`
    for (const token of [other.token, changed, ended, 'nonsense']) {
      const answer = await settle(one.orderId, null, token)
      expect([answer.status, answer.body.error?.code, answer.body.error?.message], String(token)).toEqual([404, 'NOT_FOUND', SETTLE_WORDS.not_found])
    }
    expect((await orderOf(one.orderId))?.payment_status).toBe('pending')
    expect(redactForLog(`settle ${one.token} failed`)).toBe('settle [token] failed')
    expect(redactForLog('stored pi_3QaB9xYz_secret_Kd81mq as given')).toBe('stored [secret] as given')
  })

  it('two presses with one key: one order, one intent, one record (the stored answer)', async () => {
    const key = crypto.randomUUID()
    const body = { bookings: [booking(day(7), 1, { guests: [you('Gil Twice')] })], contact: { email: 'gil@example.test' } }
    const first = (await pay(body, null, { key })).body.data as WebsiteOrderOutput
    const again = (await pay(body, null, { key })).body.data as WebsiteOrderOutput
    expect(again.orderId).toBe(first.orderId)
    expect(intentCreates(first.orderId)).toHaveLength(1)
    expect(await count("SELECT 1 FROM customers WHERE email = 'gil@example.test'")).toBe(1)
  })
})

describe('signed in (W89a plan 2.1, 3.4)', () => {
  it('nothing left to pay (store credit): paid in T1 with no intent, the store credit taken', async () => {
    const answer = await placed({ bookings: [booking(day(8), 1)], storeCredit: { amount: '20.00' } }, SAM)
    expect([answer.status, answer.payment, answer.token]).toEqual(['paid', null, undefined])
    const order = await orderOf(answer.orderId)
    expect([order?.payment_status, order?.payment_method, order?.order_source, order?.reader_payment]).toEqual(['paid', 'store_credit', 'online', null])
    expect(intentCreates(answer.orderId)).toHaveLength(0)
    expect((await db.query<{ b: string }>('SELECT store_credit_balance::text AS b FROM customers WHERE id = $1', [ID.customer]))[0]?.b).toBe('10.00')
    expect((await settle(answer.orderId, SAM)).body.data?.status).toBe('paid')
  })

  it("the saved card: the intent names it (the browser confirms it as it is); another customer's settle is not found", async () => {
    const answer = await placed({ bookings: [booking(day(9), 1)], payWith: 'saved_card' }, SAM)
    const [create] = intentCreates(answer.orderId)
    expect(create?.params).toMatchObject({ customer: 'cus_seed', payment_method: 'pm_seed', amount: 2000 })
    expect(create?.params).not.toHaveProperty('setup_future_usage')
    expect(answer.payment?.savedCard).toBe(true)
    expect((await settle(answer.orderId, MO)).body.error?.code).toBe('NOT_FOUND')
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, SAM)).body.data?.status).toBe('paid')
  })

  it("\"Save this card\": the intent asks for a reusable card and T2 makes it the customer's saved card; their details saved only where the record holds none", async () => {
    const body = { bookings: [booking(day(10), 1, { guests: [you('Kit New', '1992-02-02')] })], saveCard: true, contact: { phone: '07700 900456', emailNews: true } }
    const answer = await placed(body, KIT.auth)
    expect(intentCreates(answer.orderId)[0]?.params).toMatchObject({ setup_future_usage: 'off_session', payment_method_types: ['card'] })
    // W92d (migration 043, L-A15): the card's expiry, as Stripe gives it, is saved with the card.
    stripe.cardExpiry = { exp_month: 8, exp_year: 2029 }
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string, { brand: 'mastercard', last4: '5454', paymentMethod: 'pm_kit_new' })
    stripe.cardExpiry = null
    expect((await settle(answer.orderId, KIT.auth)).body.data?.status).toBe('paid')
    const [kit] = await db.query<Record<string, unknown>>(
      'SELECT saved_payment_method_id, saved_card_last4, saved_card_brand, saved_card_exp_month, saved_card_exp_year, date_of_birth::text AS dob, phone, marketing_consent FROM customers WHERE id = $1',
      [KIT.id]
    )
    expect(kit).toEqual({
      saved_payment_method_id: 'pm_kit_new',
      saved_card_last4: '5454',
      saved_card_brand: 'mastercard',
      saved_card_exp_month: 8,
      saved_card_exp_year: 2029,
      dob: '1992-02-02',
      phone: '07700 900456',
      marketing_consent: true,
    })
    // W92e2 (the W92e report's 8.1): T2 turned email news on, with its row (the customer's choice, whoever settles).
    expect((await consentRowsOf(KIT.id)).map((row) => [row.action, row.actor_type, row.actor_id, row.details])).toEqual([
      ['customer.marketing_consent', 'customer', KIT.id, { channel: 'customer', how: 'checkout', marketingConsent: true, orderId: answer.orderId }],
    ])
    // Sam's date of birth is held: never written over, and the held one is the one on the seat.
    const sam = await placed({ bookings: [booking(day(11), 1, { guests: [you('Sam Test', '2000-12-12')] })], payWith: 'saved_card' }, SAM)
    // W92d: a payment on the saved card saves no card, so its expiry is left as it was (none: saved before 043).
    stripe.cardExpiry = { exp_month: 2, exp_year: 2030 }
    stripe.confirmCardPayment(sam.payment?.paymentIntentId as string)
    stripe.cardExpiry = null
    expect((await settle(sam.orderId, SAM)).body.data?.status).toBe('paid')
    expect((await db.query<{ dob: string }>('SELECT date_of_birth::text AS dob FROM customers WHERE id = $1', [ID.customer]))[0]?.dob).toBe('1990-01-01')
    expect((await db.query('SELECT saved_payment_method_id AS card, saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1', [ID.customer]))[0]).toEqual({ card: 'pm_seed', month: null, year: null })
    const [seat] = await db.query<{ dob: string }>(
      'SELECT g.date_of_birth::text AS dob FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1',
      [sam.orderId]
    )
    expect(seat?.dob).toBe('1990-01-01')
  })

  it("W92e2 (the W92e report's 8.1): a news tick turns its consent on with its own row, in T1 when nothing is left to pay, in T2 otherwise; one on already writes nothing", async () => {
    // Her own ids (c105 and c106 are the W89d describe's, below).
    const ivy = { auth: '33000000-0000-4000-8000-00000000c107', id: '10000000-0000-4000-8000-00000000c107' }
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${ivy.auth}'); SET ROLE paddock_worker;`)
    await insert(db, 'customers', { id: ivy.id, first_name: 'Ivy', last_name: 'New', email: 'ivy@example.test', auth_user_id: ivy.auth, store_credit_balance: '20.00' })
    const seat = (n: number) => booking(day(n), 1, { guests: [you('Ivy New', '1993-03-03')] })
    const checkout = (orderId: string) => ({ channel: 'customer', how: 'checkout', orderId })

    // Nothing left to pay (her store credit): T1 turns email news on.
    const first = await placed({ bookings: [seat(14)], storeCredit: { amount: '20.00' }, contact: { emailNews: true } }, ivy.auth)
    expect(first.status).toBe('paid')
    // By card, both ticked: T2 turns text messages on; email news is on already, so it has no second row.
    const second = await placed({ bookings: [seat(15)], contact: { emailNews: true, textNews: true } }, ivy.auth)
    stripe.confirmCardPayment(second.payment?.paymentIntentId as string)
    expect((await settle(second.orderId, ivy.auth)).body.data?.status).toBe('paid')
    const [row] = await db.query('SELECT marketing_consent, sms_consent_at IS NOT NULL AS sms FROM customers WHERE id = $1', [ivy.id])
    expect(row).toEqual({ marketing_consent: true, sms: true })
    expect((await consentRowsOf(ivy.id)).map((one) => [one.action, one.actor_type, one.actor_id, one.details])).toEqual([
      ['customer.marketing_consent', 'customer', ivy.id, { ...checkout(first.orderId), marketingConsent: true }],
      ['customer.sms_consent', 'customer', ivy.id, { ...checkout(second.orderId), smsConsent: true }],
    ])
  })

  it('the figures changed since the page showed them (W89a plan 3.2): refused with the new figures, nothing written', async () => {
    const orders = await count('SELECT id FROM orders')
    const answer = await pay({ bookings: [booking(day(12), 1)] }, SAM, { confirmed: { amountDue: '18.00', toPay: '18.00' } })
    expect([answer.status, answer.body.error?.code, answer.body.error?.details?.amountDue, answer.body.error?.details?.toPay]).toEqual([409, 'TOTAL_CHANGED', '20.00', '20.00'])
    expect(answer.body.error?.message).toBe(WEBSITE_WORDS.total_changed(2000))
    // The card's share alone told otherwise (the total right): refused too, so the card is never asked for the page's figure.
    const cardShare = await pay({ bookings: [booking(day(12), 1)] }, SAM, { confirmed: { amountDue: '20.00', toPay: '1.00' } })
    expect([cardShare.body.error?.code, cardShare.body.error?.details?.toPay]).toEqual(['TOTAL_CHANGED', '20.00'])
    expect(await count('SELECT id FROM orders')).toBe(orders)
  })

  it("a code that is neither a discount nor a gift card is refused as the checkout words it; past the address's limit, every code is too many tries", async () => {
    const orders = await count('SELECT id FROM orders')
    gates.codes = async () => true
    try {
      const unknown = await pay({ bookings: [booking(day(12), 1)], codes: ['NOT-A-CODE'] }, SAM, { confirmed: { amountDue: '20.00', toPay: '20.00' } })
      expect([unknown.body.error?.details?.reason, unknown.body.error?.details?.codes]).toEqual(['code_problem', [{ code: 'NOT-A-CODE', reason: 'not_recognised', message: "We don't recognise this code." }]])
      gates.codes = async () => false
      const limited = await pay({ bookings: [booking(day(12), 1)], codes: ['NOT-A-CODE'] }, SAM, { confirmed: { amountDue: '20.00', toPay: '20.00' } })
      expect([limited.status, limited.body.error?.details?.reason]).toEqual([429, 'too_many_tries'])
    } finally {
      gates.codes = null
    }
    expect(await count('SELECT id FROM orders')).toBe(orders)
  })

  it("a line that can't be bought now (a full session) is refused naming it, in the bag's words", async () => {
    await db.query('UPDATE sessions SET total_booked = capacity WHERE id = $1', [day(13)])
    try {
      const answer = await pay({ bookings: [booking(day(13), 1)] }, SAM, { confirmed: { amountDue: '20.00', toPay: '20.00' } })
      expect([answer.status, answer.body.error?.details?.reason, answer.body.error?.details?.line]).toEqual([409, 'line_unavailable', { kind: 'booking', index: 0, lineId: `b-${day(13).slice(-2)}` }])
      expect(answer.body.error?.message).toMatch(/full/i)
    } finally {
      await db.query('UPDATE sessions SET total_booked = 0 WHERE id = $1', [day(13)])
    }
  })

  it('Mo not attending (L16): every seat a guest at the public price, no credit, no date of birth, the 18+ stamp, no waiver', async () => {
    const body = { bookings: [booking(day(14), 2, { accountHolderAttending: false, guests: [guest('Hal Away'), guest('Ida Away')], guestsOver18Confirmed: true })], payWith: 'saved_card' }
    const answer = await placed(body, MO)
    expect(answer.payment?.amount).toBe('40.00')
    const seats = await db.query(
      `SELECT g.guest_type, g.date_of_birth, g.unit_price::text AS unit_price, g.pay_by, g.waiver_accepted
       FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1`,
      [answer.orderId]
    )
    const away = { guest_type: 'additional_guest', date_of_birth: null, unit_price: '20.00', pay_by: 'paid', waiver_accepted: false }
    expect(seats).toEqual([away, away])
    const [stamp] = await db.query<{ stamped: boolean; customer_id: string }>(
      'SELECT b.guests_over_18_confirmed_at IS NOT NULL AS stamped, b.customer_id FROM bookings b JOIN order_line_items l ON l.booking_id = b.id WHERE l.order_id = $1',
      [answer.orderId]
    )
    expect(stamp).toEqual({ stamped: true, customer_id: ID.member })
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, MO)).body.data?.status).toBe('paid')
  })

  it("an add-on credit the Worker chose (L17): Mo's towel on his Herd credit, his place on his membership; nothing to pay", async () => {
    const credits = async () => (await db.query<{ n: number }>('SELECT addon_credits_remaining AS n FROM customer_memberships WHERE id = $1', [ID.membership]))[0]?.n ?? 0
    const before = await credits()
    const answer = await placed({ bookings: [booking(day(15), 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity: 1 }] })] }, MO)
    expect([answer.status, answer.payment]).toEqual(['paid', null])
    const lines = await db.query('SELECT redemption_source, redeemed_membership_id FROM addon_order_lines WHERE booking_id = $1', [await bookingOf(answer.orderId)])
    expect(lines).toEqual([{ redemption_source: 'membership_credit', redeemed_membership_id: ID.membership }])
    expect(await credits()).toBe(before - 1)
  })

  it("Mo's credit ticks off (WQ129): his place and the towel paid; with a guest, the holder's waiver on his place only", async () => {
    const credits = { membership: false, sessionPass: true, addOns: false }
    const line = booking(day(16), 2, { guests: [{ name: 'Mo Member' }, guest('Neve Friend')], guestsOver18Confirmed: true, addOns: [{ addOn: 'towel', quantity: 1 }] })
    const answer = await placed({ bookings: [line], credits, payWith: 'saved_card' }, MO)
    expect(answer.payment?.amount).toBe('45.00')
    const seats = await db.query(
      `SELECT g.guest_type, g.pay_by, g.waiver_accepted, g.waiver_version
       FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1 ORDER BY g.guest_type`,
      [answer.orderId]
    )
    expect(seats).toEqual([
      { guest_type: 'account_holder', pay_by: 'paid', waiver_accepted: true, waiver_version: gates.version },
      { guest_type: 'additional_guest', pay_by: 'paid', waiver_accepted: false, waiver_version: null },
    ])
    expect(await db.query('SELECT redemption_source FROM addon_order_lines WHERE booking_id = $1', [await bookingOf(answer.orderId)])).toEqual([{ redemption_source: 'paid' }])
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, MO)).body.data?.status).toBe('paid')
  })
})

describe("the event's waivers at checkout (W89a plan L14)", () => {
  const event = (extra: Record<string, unknown> = {}) => ({
    events: [{ lineId: 'e-1', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [you('Kit New', '1992-02-02')] }],
    ...extra,
  })

  it("an event with its own waiver needs its tick, and the holder's place records both waivers at their versions", async () => {
    const unticked = await pay(event(), KIT.auth)
    expect([unticked.body.error?.details?.reason, unticked.body.error?.details?.ticks]).toEqual(['terms_needed', ['eventWaiver']])
    // A mobile given again: Kit's record holds one already (Save this card, above), so it is kept.
    const answer = await placed(event({ agreed: { terms: true, safety: true, eventWaiver: true }, contact: { phone: '07123 456789' } }), KIT.auth)
    const [attendee] = await db.query(
      `SELECT a.attendee_type, a.waiver_accepted, a.waiver_version, a.waiver_method, a.event_waiver_accepted, a.event_waiver_version, a.event_waiver_method
       FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1`,
      [answer.orderId]
    )
    expect(attendee).toEqual({
      attendee_type: 'account_holder',
      waiver_accepted: true,
      waiver_version: gates.version,
      waiver_method: 'checkout',
      event_waiver_accepted: true,
      event_waiver_version: 'ew-2026-11',
      event_waiver_method: 'checkout',
    })
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, KIT.auth)).body.data?.status).toBe('paid')
    expect((await db.query<{ phone: string }>('SELECT phone FROM customers WHERE id = $1', [KIT.id]))[0]?.phone).toBe('07700 900456')
  })

  it("the Health & Safety version unreadable: refused before anything is written (the waiver can't be recorded)", async () => {
    const orders = await count('SELECT id FROM orders')
    gates.version = null
    try {
      const answer = await pay({ bookings: [booking(day(20), 1, { guests: [you('Kit New', '1992-02-02')] })] }, KIT.auth, { confirmed: { amountDue: '20.00', toPay: '20.00' } })
      expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'waiver_unavailable'])
    } finally {
      gates.version = '2026-11-27T10:15:02Z'
    }
    expect(await count('SELECT id FROM orders')).toBe(orders)
  })
})

describe('a held website order (Q10, WQ118, the stuck list, reconcile: W89a plan 3.5 to 3.8)', () => {
  let held: WebsiteOrderOutput
  const lee = (n: number) => ({ bookings: [booking(day(n), 1, { guests: [you('Lee New', '1991-01-01')] })] })

  beforeAll(async () => {
    held = await placed(lee(16), LEE.auth)
  })

  it("Q10 (L18): another order of theirs is refused while it is held, however old, in the customer's words", async () => {
    const second = await pay(lee(17), LEE.auth)
    expect([second.status, second.body.error?.details?.reason, second.body.error?.message]).toEqual([409, 'order_still_processing', WEBSITE_WORDS.order_still_processing])
    await db.query("UPDATE orders SET created_at = created_at - interval '3 days' WHERE id = $1", [held.orderId])
    expect((await pay(lee(17), LEE.auth)).body.error?.details?.reason).toBe('order_still_processing')
  })

  it("WQ118: its booking is held at the desk in the website's words, however old, its intent written down or not; the booking window says so", async () => {
    const bookingId = await bookingOf(held.orderId)
    const refusedAtTheDesk = () =>
      expect(setStatus(db, bookingId, 'completed', { actor: { type: 'staff', id: ID.staff }, requestId: 'w89c-desk' })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: WEBSITE_PAYMENT_OPEN_MESSAGE,
      })
    await refusedAtTheDesk()
    // Its intent's answer not written down yet, and days old (the Q10 test aged it): held by its method alone.
    await db.query("UPDATE orders SET reader_payment = reader_payment - 'payment_intent_id' WHERE id = $1", [held.orderId])
    try {
      await refusedAtTheDesk()
    } finally {
      await db.query("UPDATE orders SET reader_payment = reader_payment || jsonb_build_object('payment_intent_id', $2::text) WHERE id = $1", [held.orderId, held.payment?.paymentIntentId as string])
    }
    const detail = await getBookingDetail(db, bookingId, { channel: 'staff', actor: { type: 'staff', id: ID.staff, role: 'admin', canManagePricing: true, canIssueRefunds: true } })
    expect(detail.readerPaymentOpenMessage).toBe(WEBSITE_PAYMENT_OPEN_MESSAGE)
  })

  it("the customer's own cancel (W33) can't go ahead while it is held: a payment is still going through, in its words", async () => {
    const quote = await quoteCustomerBookingCancel(db, await bookingOf(held.orderId), { customerId: LEE.id, authUserId: LEE.auth, email: 'lee@example.test', loginEmail: null })
    expect(quote).toMatchObject({ canCancel: false, storeCredit: 0, blocked: { message: CUSTOMER_CANCEL_WORDS.paymentOpen } })
  })

  it('the stuck list names it a website payment; reconcile past the window cancels the open intent and undoes it, the signed-in record kept', async () => {
    await ageHeld(held.orderId)
    const listed = (await stuckList(db)).checkout.find((item) => item.orderId === held.orderId)
    expect([listed?.method, listed?.words.startsWith(WEBSITE_STUCK_NOTE)]).toEqual(['website', true])
    const run = await runReconcile('w89c-reconcile')
    expect(run.items.find((item) => item.id === held.orderId)).toMatchObject({ kind: 'order', outcome: 'undone' })
    expect(await orderOf(held.orderId)).toBeUndefined()
    expect((await stripe.paymentIntents.retrieve(held.payment?.paymentIntentId as string)).status).toBe('canceled')
    expect(await count('SELECT 1 FROM customers WHERE id = $1', [LEE.id])).toBe(1)
  })
})

describe("the three that settle a website order: the page, Stripe's notice, reconcile (W89a plan 3.6, risk 1)", () => {
  const place = (email: string, n: number) => placed({ bookings: [booking(day(n), 1, { guests: [you(`Jo ${email.split('@')[0] ?? ''}`)] })], contact: { email } }, null)

  const noticeOf = async (paymentIntentId: string, id = `evt_${paymentIntentId}`): Promise<Stripe.Event> => {
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId)
    return { id, type: 'payment_intent.succeeded', livemode: false, data: { object: paymentIntent } } as unknown as Stripe.Event
  }
  // As the webhook's route gives it (app/api/stripe/webhook/route.ts).
  const settleWebsite = (orderId: string, paymentIntentId: string) =>
    settleWebsiteOrder(db, stripe, orderId, { actor: { type: 'system', id: null }, requestId: 'w89c-webhook', caller: 'webhook', paymentIntentId })
  const noFunctions: RpcClient = {
    rpc: async () => {
      throw new Error('No membership function is asked for a payment notice.')
    },
  }
  const notify = (event: Stripe.Event) => dispatchStripeEvent(event, noFunctions, stripe, undefined, undefined, settleWebsite)

  it('the notice finishes a website payment that succeeded (read live), and ignores every other payment', async () => {
    const order = await place('kai@example.test', 18)
    stripe.confirmCardPayment(order.payment?.paymentIntentId as string)
    expect(await notify(await noticeOf(order.payment?.paymentIntentId as string))).toEqual({ outcome: 'processed', detail: { order_id: order.orderId, status: 'paid', reason: 'finalised' } })
    expect((await orderOf(order.orderId))?.payment_status).toBe('paid')
    // Again (Stripe sends a notice more than once): found paid.
    expect((await notify(await noticeOf(order.payment?.paymentIntentId as string, 'evt_again'))).detail).toMatchObject({ status: 'paid', reason: 'already_paid' })
    // A staff saved-card charge names no flow: never a website one.
    const staffCharge = await stripe.paymentIntents.create({ amount: 500, currency: 'gbp', customer: 'cus_seed', confirm: true, metadata: { order_id: order.orderId } })
    expect(await notify({ id: 'evt_staff', type: 'payment_intent.succeeded', livemode: false, data: { object: staffCharge } } as unknown as Stripe.Event)).toEqual({
      outcome: 'ignored',
      detail: { reason: 'not_a_website_payment' },
    })
  })

  it("the notice acts on a success only: a payment that hasn't succeeded when read live is left, never cancelled by it", async () => {
    const order = await place('lia@example.test', 19)
    const event = { id: 'evt_early', type: 'payment_intent.succeeded', livemode: false, data: { object: { id: order.payment?.paymentIntentId, metadata: { flow: 'website', order_id: order.orderId } } } } as unknown as Stripe.Event
    expect((await notify(event)).detail).toMatchObject({ status: 'pending', reason: 'not_succeeded' })
    expect((await stripe.paymentIntents.retrieve(order.payment?.paymentIntentId as string)).status).toBe('requires_payment_method')
    expect((await orderOf(order.orderId))?.payment_status).toBe('pending')
  })

  it('3D Secure succeeds while the page is cancelling: the cancel is refused, the read after sees the success, the order is finished, never undone', async () => {
    const order = await place('mae@example.test', 20)
    const id = order.payment?.paymentIntentId as string
    stripe.markRequiresAction(id)
    const cancel = stripe.paymentIntents.cancel
    stripe.paymentIntents.cancel = (async (intentId: string, ...rest: unknown[]) => {
      stripe.confirmCardPayment(intentId)
      return (cancel as (...args: unknown[]) => Promise<Stripe.PaymentIntent>)(intentId, ...rest)
    }) as typeof cancel
    try {
      expect((await settle(order.orderId, null, order.token)).body.data?.status).toBe('paid')
    } finally {
      stripe.paymentIntents.cancel = cancel
    }
    expect((await orderOf(order.orderId))?.payment_status).toBe('paid')
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [order.orderId])).toBe(0)
  })

  it('a payment that lands on an order already undone (risk 1): the notice records it, and reconcile refunds it in full, once', async () => {
    const order = await place('ned@example.test', 21)
    const id = order.payment?.paymentIntentId as string
    // The order undone with its intent still open (as only a fault could leave it), then the payment goes through.
    await undoOrder(db, order.orderId, { actor: { type: 'system', id: null }, requestId: 'w89c-undone', why: 'A test: undone with its intent open.' })
    stripe.confirmCardPayment(id)
    expect((await notify(await noticeOf(id))).detail).toMatchObject({ status: 'not_paid', reason: 'charged_without_order' })
    expect((await notify(await noticeOf(id, 'evt_twice'))).detail).toMatchObject({ status: 'not_paid', reason: 'charged_without_order' })
    await runReconcile('w89c-late-refund')
    await runReconcile('w89c-late-refund-2')
    expect(stripe.refundedByIntent.get(id)).toBe(2000)
    expect(stripe.refundsSent.filter((refund) => refund.payment_intent === id)).toHaveLength(1)
  })

  it('reconcile: an order whose intent was never written onto it is undone when Stripe has none open in its mode, and finished when one succeeded', async () => {
    const nothing = await place('ola@example.test', 22)
    await stripe.paymentIntents.cancel(nothing.payment?.paymentIntentId as string)
    const found = await place('pia@example.test', 23)
    stripe.confirmCardPayment(found.payment?.paymentIntentId as string)
    for (const order of [nothing, found]) {
      await db.query("UPDATE orders SET reader_payment = (reader_payment - 'payment_intent_id') || jsonb_build_object('created_at', now() - interval '20 minutes') WHERE id = $1", [order.orderId])
    }
    const run = await runReconcile('w89c-no-intent')
    expect(run.items.find((item) => item.id === nothing.orderId)).toMatchObject({ outcome: 'undone' })
    expect(run.items.find((item) => item.id === found.orderId)).toMatchObject({ outcome: 'finalised' })
    expect((await orderOf(found.orderId))?.payment_method).toBe('card')
  })
})

describe('a T2 database fault after the payment (W89a plan 9.3 item 4)', () => {
  it('held, never refunded for it: the page is told it is still being confirmed, the notice fails so Stripe sends it again; the next settle finishes it', async () => {
    const order = await placed({ bookings: [booking(day(2), 1, { guests: [you('Uma Fault')] })], contact: { email: 'uma@example.test' } }, null)
    const id = order.payment?.paymentIntentId as string
    stripe.confirmCardPayment(id)
    const paymentIntent = await stripe.paymentIntents.retrieve(id)
    const notice = { id: 'evt_fault', type: 'payment_intent.succeeded', livemode: false, data: { object: paymentIntent } } as unknown as Stripe.Event
    const noFunctions: RpcClient = {
      rpc: async () => {
        throw new Error('No membership function is asked for a payment notice.')
      },
    }
    const settleWebsite = (orderId: string, paymentIntentId: string) =>
      settleWebsiteOrder(db, stripe, orderId, { actor: { type: 'system', id: null }, requestId: 'w89c-fault', caller: 'webhook', paymentIntentId })
    await whileFailing(db, { table: 'orders', event: 'UPDATE', when: "NEW.payment_status = 'paid'" }, async () => {
      expect((await settle(order.orderId, null, order.token)).body.data).toEqual({ orderId: order.orderId, status: 'pending', message: SETTLE_WORDS.pending })
      await expect(dispatchStripeEvent(notice, noFunctions, stripe, undefined, undefined, settleWebsite)).rejects.toThrow(/Stripe sends the notice again/)
    })
    expect((await orderOf(order.orderId))?.payment_status).toBe('pending')
    expect((await stripe.paymentIntents.retrieve(id)).status).toBe('succeeded')
    expect(stripe.refundsSent.filter((refund) => refund.payment_intent === id)).toEqual([])
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [order.orderId])).toBe(0)
    expect((await settle(order.orderId, null, order.token)).body.data?.status).toBe('paid')
  })
})

describe('the email check (W89a plan L20; WQ140)', () => {
  const check = async (email: string, token = 'good-token') => json<{ onFile: boolean }>(await emailRoute(post('/api/v1/shop/checkout/email', { email }, { 'turnstile-token': token })))

  it('says whether an email has an account (any case), and nothing else; Turnstile and the limit come first', async () => {
    expect((await check(' SAM@Example.com ')).body.data).toEqual({ onFile: true })
    expect((await check('nobody-yet@example.test')).body.data).toEqual({ onFile: false })
    expect((await check('sam@example.com', 'bad-token')).body.error?.details?.reason).toBe('security_check')
    gates.allowed = false
    try {
      expect((await check('sam@example.com')).status).toBe(429)
    } finally {
      gates.allowed = true
    }
  })
})

describe("the record a guest's T1 made, and the undo (W89a plan L5, 9.3 item 8)", () => {
  it('kept when something else names it by the time of the undo (here a login linked meanwhile)', async () => {
    const order = await placed({ bookings: [booking(day(0), 1, { guests: [you('Qi Linked')] })], contact: { email: 'qi@example.test' } }, null)
    const login = '33000000-0000-4000-8000-00000000c1ff'
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
    await db.query("UPDATE customers SET auth_user_id = $1 WHERE email = 'qi@example.test'", [login])
    stripe.declineCardPayment(order.payment?.paymentIntentId as string)
    expect((await settle(order.orderId, null, order.token)).body.data?.status).toBe('not_paid')
    expect(await count("SELECT 1 FROM customers WHERE email = 'qi@example.test'")).toBe(1)
    const [undo] = await db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [order.orderId])
    expect([undo?.details['customerMade'], undo?.details['customerRemoved']]).toEqual([true, false])
  })
})

describe('a website order old code moved out of pending (changed-elsewhere, W89a plan 3.8)', () => {
  it("reconcile reads Stripe for it and records what it finds, never cancelling; the stuck list names it a website payment's", async () => {
    const order = await placed({ bookings: [booking(day(9), 1, { guests: [you('Vic Elsewhere')] })], contact: { email: 'vic@example.test' } }, null)
    // As only code from before WQ118 could leave it: refunded at the desk while its payment was open.
    await db.query("UPDATE orders SET payment_status = 'partially_refunded' WHERE id = $1", [order.orderId])
    await ageHeld(order.orderId)
    const run = await runReconcile('w89c-elsewhere')
    expect(run.items.find((item) => item.id === order.orderId)).toMatchObject({ outcome: 'left', reason: 'changed_elsewhere' })
    const listed = () => stuckList(db).then((list) => list.checkout.find((item) => item.orderId === order.orderId))
    expect(await listed()).toMatchObject({ method: 'website', reason: 'changed_elsewhere', finding: { state: 'open' } })
    expect((await stripe.paymentIntents.retrieve(order.payment?.paymentIntentId as string)).status).toBe('requires_payment_method')
    // Cancelled in Stripe by a person (as the words say): the next run finds nothing taken, and it can be marked sorted.
    // A minute later (the replay's clock stands still, and the list reads the latest finding by its time).
    await stripe.paymentIntents.cancel(order.payment?.paymentIntentId as string)
    const now = Date.now()
    vi.setSystemTime(now + 60_000)
    try {
      await runReconcile('w89c-elsewhere-2')
      expect(await listed()).toMatchObject({ finding: { state: 'nothing_taken' }, close: { kind: 'changed_elsewhere', orderId: order.orderId } })
    } finally {
      vi.setSystemTime(now)
    }
  })
})

describe('the manual close of a held website order (W89a plan 3.6)', () => {
  it('reconcile leaves one whose booking something now depends on; Close order removes the order and leaves that booking as found', async () => {
    const order = await placed({ bookings: [booking(day(1), 1, { guests: [you('Ray Close')] })], contact: { email: 'ray@example.test' } }, null)
    const bookingId = await bookingOf(order.orderId)
    // Checked in at the door as only code from before WQ118 could do it: the undo leaves the order for a person.
    await db.query('UPDATE bookings SET checked_in_at = now() WHERE id = $1', [bookingId])
    stripe.declineCardPayment(order.payment?.paymentIntentId as string)
    await ageHeld(order.orderId)
    const run = await runReconcile('w89c-close')
    expect(run.items.find((item) => item.id === order.orderId)).toMatchObject({ outcome: 'left', reason: 'changed_since' })
    expect((await stripe.paymentIntents.retrieve(order.payment?.paymentIntentId as string)).status).toBe('canceled')
    const listed = (await stuckList(db)).checkout.find((item) => item.orderId === order.orderId)
    expect(listed?.close).toEqual({ kind: 'held_order', orderId: order.orderId })
    const closed = await closeStuckItem(db, { kind: 'held_order', orderId: order.orderId, reason: 'Checked in by hand: paid at the desk.' }, { actor: { type: 'staff', id: ID.staff }, requestId: 'w89c-close-2' })
    expect(closed.closed).toBe(true)
    expect(await orderOf(order.orderId)).toBeUndefined()
    expect(await count("SELECT 1 FROM bookings WHERE id = $1 AND status = 'confirmed'", [bookingId])).toBe(1)
  })
})

// =====================================================================================================================
// Brief W89c2: the W89c review's fixes (S1 to S7). R2 to R6 are the review's scratch tests (briefs/W89c-review-logs),
// brought in with what each fix now holds.
// =====================================================================================================================

describe("W89c2: the W89c review's fixes", () => {
  const giftCard = (code: string, value: string) =>
    db.query("INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ($1, 'monetary', $2, $2, 'customer_purchase', '2030-01-01')", [code, value])
  const balanceOf = async (code: string): Promise<string | undefined> =>
    (await db.query<{ b: string }>('SELECT remaining_balance::text AS b FROM gift_cards WHERE code = $1', [code]))[0]?.b
  const apiRows = () => count("SELECT 1 FROM api_idempotency WHERE endpoint = 'POST /api/v1/shop/orders'")
  /** The guest's Stripe customer, from what ensureStripeCustomer sent for their email. */
  const madeFor = (email: string) =>
    stripe.calls
      .filter((call) => call.method === 'customers.create' && (call.params as { email?: string }).email === email)
      .map((call) => (call.params as { metadata: Record<string, string> }).metadata['supabase_customer_id'] as string)
  const stripeCustomersTagged = async (recordId: string) => (await stripe.customers.search({ query: `metadata['supabase_customer_id']:'${recordId}'` })).data.length
  const deletedRows = (recordId: string) => count("SELECT 1 FROM audit_log WHERE action = 'customer.stripe_deleted' AND entity_type = 'customer' AND entity_id = $1", [recordId])

  beforeAll(async () => {
    await db.query("UPDATE products SET sanity_product_id = 'mug' WHERE id = $1", [ID.mug])
    await giftCard('PWC-W89C1985', '19.85')
    await giftCard('PWC-W89C1971', '19.71')
    await giftCard('PWC-W89C1950', '19.50')
  })

  it('W110: a card from Wix, its code typed another way, pays for the order it is quoted on', async () => {
    await giftCard('WXRH-3B8V-LN6C-5HJE', '50.00')
    const body = { bookings: [booking(day(4), 1, { guests: [you('Wyn Wixcard')] })], codes: ['wxrh 3b8v ln6c 5hje'], contact: { email: 'wyn.wixcard@example.test' } }
    const shown = await quote(body, null)
    expect([shown.checkout?.toPay, shown.checkout?.cardNeeded]).toEqual(['0.00', false])
    const answer = await placed(body, null)
    expect([answer.status, answer.payment]).toEqual(['paid', null])
    expect(await balanceOf('WXRH-3B8V-LN6C-5HJE')).toBe('30.00')
  })

  describe('S1: the card is never asked for 1p to 29p (R3)', () => {
    it("Stripe's 30p minimum, as the fake now holds it: a 15p intent is refused amount_too_small", async () => {
      await expect(stripe.paymentIntents.create({ amount: 15, currency: 'gbp', payment_method_types: ['card'] })).rejects.toMatchObject({ code: 'amount_too_small' })
      expect((await stripe.paymentIntents.create({ amount: 30, currency: 'gbp', payment_method_types: ['card'] })).amount).toBe(30)
    })

    for (const [left, code, keeps] of [
      ['15p', 'PWC-W89C1985', '0.15'],
      ['29p', 'PWC-W89C1971', '0.01'],
    ] as const) {
      it(`${left} left for the card: the quote and the order both take 30p by card, the gift card keeps ${keeps}; paid, split`, async () => {
        const email = `pip${left}@example.test`
        const body = { bookings: [booking(day(4), 1, { guests: [you(`Pip Pennies${left}`)] })], codes: [code], contact: { email } }
        const shown = await quote(body, null)
        expect([shown.checkout?.toPay, shown.checkout?.cardNeeded, shown.checkout?.codes.map((row) => [row.used, row.left, row.problem])]).toEqual(['0.30', true, [['19.70', keeps, null]]])
        const answer = await placed(body, null)
        expect([answer.status, answer.payment?.amount]).toEqual(['pending_payment', '0.30'])
        expect(intentCreates(answer.orderId)[0]?.params).toMatchObject({ amount: 30 })
        stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
        expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
        expect([(await orderOf(answer.orderId))?.payment_method, await balanceOf(code)]).toEqual(['split', keeps])
      })
    }
  })

  it("S2 (R4): the route layer's refusals reach the guest in the website's words: still working, stopped part way, another body, a bad shape", async () => {
    const body = { bookings: [booking(day(5), 1, { guests: [you('Kay Stuck')] })], contact: { email: 'kay@example.test' } }
    const figures = await quote(body, null).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
    const sent = { agreed: { terms: true, safety: true }, ...body, confirmed: figures }
    const { hashRequest } = await import('@/server/http/idempotency')
    const pressed = async (minutesAgo: number) => {
      const key = crypto.randomUUID()
      await db.query(
        "INSERT INTO api_idempotency (actor_type, actor_id, endpoint, key, request_hash, status, created_at) VALUES ('public', 'public', 'POST /api/v1/shop/orders', $1, $2, 'in_progress', now() - make_interval(mins => $3))",
        [key, await hashRequest(sent), minutesAgo]
      )
      return key
    }
    const stuck = await pay(body, null, { key: await pressed(6), confirmed: figures })
    expect([stuck.status, stuck.body.error?.code, stuck.body.error?.message, stuck.body.error?.details?.reason]).toEqual([409, 'CONFLICT', WEBSITE_WORDS.key_stuck, 'key_stuck'])
    const running = await pay(body, null, { key: await pressed(0), confirmed: figures })
    expect([running.status, running.body.error?.message, running.body.error?.details?.reason]).toEqual([409, WEBSITE_WORDS.still_working, 'still_working'])
    const other = await pay({ ...body, contact: { email: 'kay2@example.test' } }, null, { key: await pressed(0), confirmed: figures })
    expect([other.status, other.body.error?.code, other.body.error?.message, other.body.error?.details?.reason]).toEqual([422, 'IDEMPOTENCY_MISMATCH', WEBSITE_WORDS.refresh_needed, 'refresh_needed'])
    const shape = await pay({ ...body, bookings: 'nope' }, null, { confirmed: figures })
    expect([shape.status, shape.body.error?.message, shape.body.error?.details?.reason, shape.body.error?.details?.fields?.map((field) => field.path)]).toEqual([
      400,
      ROUTE_DETAILS_WORDS,
      'details_needed',
      ['bookings'],
    ])
    for (const answer of [stuck, running, other, shape]) expect(JSON.stringify(answer.body)).not.toMatch(/manager|Orders page|already being processed|Idempotency-Key/)
  })

  it('S3 (R5): a press the switch, the limit or Turnstile refuses writes no stored answer, and its key is still unused', async () => {
    const body = { bookings: [booking(day(6), 1, { guests: [you('Ray Robot')] })], contact: { email: 'ray.robot@example.test' } }
    const confirmed = await quote(body, null).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
    const before = await apiRows()
    for (let i = 0; i < 5; i += 1) expect((await pay(body, null, { turnstile: 'bad-token', confirmed })).body.error?.details?.reason).toBe('security_check')
    gates.allowed = false
    try {
      expect((await pay(body, null, { confirmed })).body.error?.details?.reason).toBe('too_many_tries')
    } finally {
      gates.allowed = true
    }
    vi.stubEnv('ORDER_SWITCH', 'no_stripe')
    try {
      expect((await pay(body, null, { confirmed })).body.error?.details?.reason).toBe('switched_off')
    } finally {
      vi.stubEnv('ORDER_SWITCH', ON)
    }
    expect(await apiRows()).toBe(before)
    // A key Turnstile refused, sent again with a token that passes: it was never used, so the order is placed.
    const key = crypto.randomUUID()
    expect((await pay(body, null, { key, turnstile: 'bad-token', confirmed })).body.error?.details?.reason).toBe('security_check')
    const again = await pay(body, null, { key, confirmed })
    expect([again.body.error ?? null, again.body.data?.status]).toEqual([null, 'pending_payment'])
    expect(await apiRows()).toBe(before + 1)
    // Sent once more with that key and a refused token: its stored answer, the gate not asked again.
    const replay = await pay(body, null, { key, turnstile: 'bad-token', confirmed })
    expect(replay.body.data?.orderId).toBe(again.body.data?.orderId)
  })

  it("S7: Pay asks Turnstile for its widget's action `pay` (both order routes), the email check for `email`", async () => {
    gates.actions.length = 0
    const confirmed = { amountDue: '20.00', toPay: '20.00' }
    await pay({ bookings: [booking(day(0), 1)] }, SAM, { confirmed, turnstile: 'bad-token' })
    await pay({ bookings: [booking(day(0), 1)], contact: { email: 'act@example.test' } }, null, { confirmed, turnstile: 'bad-token' })
    await emailRoute(post('/api/v1/shop/checkout/email', { email: 'act@example.test' }, { 'turnstile-token': 'bad-token' }))
    expect(gates.actions).toEqual(['pay', 'pay', 'email'])
  })

  it('S4 (R2): a guest who attends and has a product posted to someone else is recorded under their own name; with no place, the address names them', async () => {
    const address = { firstName: 'Rita', lastName: 'Recipient', line1: '1 Gift Lane', city: 'Leeds', postcode: 'LS1 1AA' }
    const mug = { lineId: 'm', product: 'mug', size: null, quantity: 1 }
    await placed({ bookings: [booking(day(3), 1, { guests: [you('Gus Guestbuyer')] })], products: [mug], delivery: { method: 'deliver', address }, contact: { email: 'gus@example.test' } }, null)
    const named = (email: string) => db.query<{ first_name: string; last_name: string }>('SELECT first_name, last_name FROM customers WHERE email = $1', [email]).then((rows) => rows[0])
    expect(await named('gus@example.test')).toEqual({ first_name: 'Gus', last_name: 'Guestbuyer' })
    await placed({ products: [mug], delivery: { method: 'deliver', address: { ...address, firstName: 'Hana', lastName: 'Homebuyer' } }, contact: { email: 'hana@example.test' } }, null)
    expect(await named('hana@example.test')).toEqual({ first_name: 'Hana', last_name: 'Homebuyer' })
  })

  it("S5 + S6 (R6): no clear answer to the intent: the new words; meanwhile the email is on file; reconcile undoes it, removes the record and deletes its Stripe customer", async () => {
    const body = { bookings: [booking(day(7), 1, { guests: [you('Lou Lost')] })], contact: { email: 'lou@example.test' } }
    stripe.failNext('paymentIntents.create', { kind: 'lost_response' })
    stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
    const first = await pay(body, null)
    expect([first.status, first.body.error?.code, first.body.error?.details?.reason, first.body.error?.message]).toEqual([
      502,
      'PAYMENT_UNCONFIRMED',
      'payment_unconfirmed',
      "We couldn't start the payment, and nothing has been or will be charged. Please try again in 15 minutes.",
    ])
    const orderId = first.body.error?.details?.orderId as string
    const recordId = (await orderOf(orderId))?.customer_id as string
    expect(await stripeCustomersTagged(recordId)).toBe(1)
    expect((await pay(body, null)).body.error?.details?.reason).toBe('email_needs_code')
    const t0 = Date.now()
    vi.setSystemTime(t0 + 20 * 60_000)
    try {
      const run = await runReconcile('w89c2-r6')
      expect(run.items.find((item) => item.id === orderId)).toMatchObject({ outcome: 'undone' })
    } finally {
      vi.setSystemTime(t0)
    }
    expect([await orderOf(orderId), await count("SELECT 1 FROM customers WHERE email = 'lou@example.test'")]).toEqual([undefined, 0])
    // The run's own housekeeping, after its items: the removed record's Stripe customer is gone, and says so once.
    expect([await stripeCustomersTagged(recordId), await deletedRows(recordId)]).toEqual([0, 1])
  })

  describe("S6: a guest's Stripe customer goes with the record the undo removes", () => {
    it('settle undoes a declined order: the record and its Stripe customer both go straight away (owed, then done)', async () => {
      const email = 'del.declined@example.test'
      const order = await placed({ bookings: [booking(day(8), 1, { guests: [you('Del Declined')] })], contact: { email } }, null)
      const recordId = (await orderOf(order.orderId))?.customer_id as string
      const [stripeCustomerId] = (await db.query<{ id: string }>('SELECT stripe_customer_id AS id FROM customers WHERE id = $1', [recordId])).map((row) => row.id)
      stripe.declineCardPayment(order.payment?.paymentIntentId as string)
      expect((await settle(order.orderId, null, order.token)).body.data?.status).toBe('not_paid')
      const [owed] = await db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'customer.stripe_to_delete' AND entity_id = $1", [recordId])
      expect(owed?.details).toEqual({ orderId: order.orderId, stripeCustomerId })
      expect(stripe.calls.filter((call) => call.method === 'customers.del').map((call) => (call.params as { id: string }).id)).toContain(stripeCustomerId)
      expect([await stripeCustomersTagged(recordId), await deletedRows(recordId)]).toEqual([0, 1])
      // The one deleted was the one made for this guest's record, and only one was ever made.
      expect(madeFor(email)).toEqual([recordId])
    })

    it("a signed-in customer's order undone removes no record, so nothing is owed and no Stripe customer is deleted", async () => {
      const deletes = stripe.calls.filter((call) => call.method === 'customers.del').length
      // Day 12: Sam's presses on it above were all refused, so it is free for him (one booking a day).
      const answer = await placed({ bookings: [booking(day(12), 1)], payWith: 'saved_card' }, SAM)
      stripe.declineCardPayment(answer.payment?.paymentIntentId as string)
      expect((await settle(answer.orderId, SAM)).body.data?.status).toBe('not_paid')
      expect(await count("SELECT 1 FROM audit_log WHERE action = 'customer.stripe_to_delete' AND details->>'orderId' = $1", [answer.orderId])).toBe(0)
      expect(stripe.calls.filter((call) => call.method === 'customers.del')).toHaveLength(deletes)
    })

    it('a definite refusal of the intent at Pay (payment_not_started) deletes it in the same press', async () => {
      const email = 'nia.refused@example.test'
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      const answer = await pay({ bookings: [booking(day(9), 1, { guests: [you('Nia Refused')] })], contact: { email } }, null)
      expect(answer.body.error?.details?.reason).toBe('payment_not_started')
      const [recordId] = madeFor(email)
      expect([await count('SELECT 1 FROM customers WHERE email = $1', [email]), await stripeCustomersTagged(recordId as string), await deletedRows(recordId as string)]).toEqual([0, 0, 1])
    })

    it('Stripe failing the delete leaves it owed; the next reconcile run deletes it, once', async () => {
      const email = 'oli.later@example.test'
      const order = await placed({ bookings: [booking(day(10), 1, { guests: [you('Oli Later')] })], contact: { email } }, null)
      const recordId = (await orderOf(order.orderId))?.customer_id as string
      stripe.declineCardPayment(order.payment?.paymentIntentId as string)
      stripe.failNext('customers.del', { kind: 'error', error: fakeStripeErrors.server() })
      expect((await settle(order.orderId, null, order.token)).body.data?.status).toBe('not_paid')
      expect([await count('SELECT 1 FROM customers WHERE id = $1', [recordId]), await stripeCustomersTagged(recordId), await deletedRows(recordId)]).toEqual([0, 1, 0])
      await runReconcile('w89c2-s6-retry')
      await runReconcile('w89c2-s6-retry-2')
      expect([await stripeCustomersTagged(recordId), await deletedRows(recordId)]).toEqual([0, 1])
    })

    it('a record that never learnt its Stripe customer: found by its tag, only once the search has caught up; one already gone counts as done', async () => {
      const recordId = '10000000-0000-4000-8000-00000000c2a1'
      await stripe.customers.create({ email: 'untold@example.test', metadata: { supabase_customer_id: recordId } })
      const owe = (minutesAgo: number, id: string, stripeCustomerId: string | null) =>
        db.query(
          "INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, request_id, details) VALUES (now() - make_interval(mins => $1), 'system', NULL, 'customer.stripe_to_delete', 'customer', $2, 'w89c2-owed', $3::jsonb)",
          [minutesAgo, id, JSON.stringify({ orderId: `order-of-${id}`, stripeCustomerId })]
        )
      await owe(0, recordId, null)
      const options = { actor: { type: 'system' as const, id: null }, requestId: 'w89c2-search', limit: 5 }
      expect(await deleteMadeStripeCustomers(db, stripe, { ...options, orderId: `order-of-${recordId}` })).toEqual([{ customerId: recordId, outcome: 'left', detail: 'not searchable yet' }])
      expect(await stripeCustomersTagged(recordId)).toBe(1)
      await environment.database.pg.exec(`RESET ROLE; UPDATE audit_log SET at = at - interval '5 minutes' WHERE entity_id = '${recordId}'; SET ROLE paddock_worker;`)
      expect(await deleteMadeStripeCustomers(db, stripe, { ...options, orderId: `order-of-${recordId}` })).toEqual([{ customerId: recordId, outcome: 'deleted' }])
      expect([await stripeCustomersTagged(recordId), await deletedRows(recordId)]).toEqual([0, 1])
      // Named but already deleted at Stripe (a second try after a lost answer): "No such customer" is done.
      const gone = '10000000-0000-4000-8000-00000000c2a2'
      await owe(0, gone, 'cus_never_there')
      expect(await deleteMadeStripeCustomers(db, stripe, { ...options, orderId: `order-of-${gone}` })).toEqual([{ customerId: gone, outcome: 'deleted' }])
      expect(await deleteMadeStripeCustomers(db, stripe, { ...options, orderId: `order-of-${gone}` })).toEqual([])
    })
  })
})

// =====================================================================================================================
// Brief W89d (the W89a plan's W89d row; 3.3, L9, L10; WQ120, WQ136, WQ140, WQ141): a membership or a pass bought online.
// The seed's Core plan (£40 a month, £400 a year, its Stripe prices in the fake) and its All-Access five-session pass
// (£50); and here a Core plan whose members get 2 add-on credits (£45, £450), a Core three-session pass (£30), and Pat
// and Ray, signed in with nothing held. The first invoice of every subscription is covered by its coupon (the one payment
// took it), as the reader's: the fake makes it for nothing, with no payment of its own.
// =====================================================================================================================

describe('W89d: memberships and passes bought online', () => {
  const PAT = { auth: '33000000-0000-4000-8000-00000000c105', id: '10000000-0000-4000-8000-00000000c105' }
  const RAY = { auth: '33000000-0000-4000-8000-00000000c106', id: '10000000-0000-4000-8000-00000000c106' }
  const HERD_PLAN = '10000000-0000-4000-8000-0000000089a0'
  const monthly = { membershipPlan: 'core-plan', billing: 'monthly' as const }
  const herd = (billing: 'monthly' | 'yearly') => ({ membershipPlan: 'herd-plan', billing })
  const agreed = { terms: true, safety: true, membership: true }
  const buyerOf = (firstName: string, lastName: string, dateOfBirth = '1990-01-01') => ({ firstName, lastName, dateOfBirth })
  const emailFor = (tag: string) => `w89d-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`
  const giftCard = (code: string, value: string) =>
    db.query("INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ($1, 'monetary', $2, $2, 'customer_purchase', '2030-01-01')", [code, value])
  const balanceOf = async (code: string): Promise<string | undefined> =>
    (await db.query<{ b: string }>('SELECT remaining_balance::text AS b FROM gift_cards WHERE code = $1', [code]))[0]?.b
  const subscriptionsFor = (orderId: string) => stripe.subscriptionsMade.filter((id) => stripe.subscription(id)?.metadata['order_id'] === orderId)
  const subscriptionCreates = (orderId: string) => stripe.calls.filter((call) => call.method === 'subscriptions.create' && call.idempotencyKey === `${orderId}:subscription`)
  const membershipsOf = (customerId: string) =>
    db.query<Record<string, unknown>>(
      `SELECT plan_id, billing_frequency, is_herd, subscription_status, stripe_subscription_id, addon_credits_remaining, order_line_item_id IS NOT NULL AS on_its_line
       FROM customer_memberships WHERE customer_id = $1 ORDER BY created_at`,
      [customerId]
    )
  const savedCardOf = async (customerId: string) =>
    (await db.query<Record<string, unknown>>('SELECT saved_payment_method_id, saved_card_last4, saved_card_brand FROM customers WHERE id = $1', [customerId]))[0]
  /** W92d (043): the saved card's expiry. */
  const expiryOf = async (customerId: string) =>
    (await db.query<{ month: number | null; year: number | null }>('SELECT saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1', [customerId]))[0]
  const cardOfIntent = async (paymentIntentId: string) => (await stripe.paymentIntents.retrieve(paymentIntentId)).payment_method as string
  const refundsOf = (paymentIntentId: string) => stripe.refundsSent.filter((refund) => refund.payment_intent === paymentIntentId)
  const setupCreates = (orderId: string) => stripe.calls.filter((call) => call.method === 'setupIntents.create' && call.idempotencyKey === `${orderId}:website-setup`)
  const recordOf = async (orderId: string) => (await orderOf(orderId))?.reader_payment ?? {}
  const noFunctions: RpcClient = {
    rpc: async () => {
      throw new Error('No membership function is asked for a payment notice.')
    },
  }
  const notify = async (orderId: string, paymentIntentId: string, id = `evt_${paymentIntentId}`) =>
    dispatchStripeEvent(
      { id, type: 'payment_intent.succeeded', livemode: false, data: { object: await stripe.paymentIntents.retrieve(paymentIntentId) } } as unknown as Stripe.Event,
      noFunctions,
      stripe,
      undefined,
      undefined,
      (order, intent) => settleWebsiteOrder(db, stripe, order, { actor: { type: 'system', id: null }, requestId: `w89d-notice-${orderId}`, caller: 'webhook', paymentIntentId: intent })
    )

  beforeAll(async () => {
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${PAT.auth}'), ('${RAY.auth}'); SET ROLE paddock_worker;`)
    await insert(db, 'customers', { id: PAT.id, first_name: 'Pat', last_name: 'New', email: 'w89d-pat@example.test', auth_user_id: PAT.auth })
    await insert(db, 'customers', { id: RAY.id, first_name: 'Ray', last_name: 'New', email: 'w89d-ray@example.test', auth_user_id: RAY.auth })
    await insert(db, 'membership_plans', {
      id: HERD_PLAN,
      name: 'Core Herd',
      level: 'core',
      sessions_included: 4,
      addons_included: 2,
      price_monthly: '45.00',
      price_yearly: '450.00',
      stripe_product_id: 'prod_herd',
      stripe_price_id: 'price_herd_monthly',
      stripe_price_id_yearly: 'price_herd_yearly',
      sanity_plan_id: 'herd-plan',
    })
    stripe.addPrice('price_herd_monthly', 4500, 'month')
    stripe.addPrice('price_herd_yearly', 45000, 'year')
    await insert(db, 'session_pass_types', { name: 'Core Three', price: '30.00', sessions_included: 3, level: 'core', expiry_months: 6, sanity_pass_type_id: 'core-pass' })
    await giftCard('PWC-W89D0060', '60.00')
    await giftCard('PWC-W89D0050', '50.00')
  })

  it('a guest buys a monthly membership: its first month in the one payment, the card kept; settle makes the subscription (a coupon covers its first invoice), T2 the membership and the saved card; safe twice', async () => {
    const email = emailFor('monthly')
    const body = { membership: monthly, buyer: buyerOf('Mia', 'Monthly'), contact: { email }, agreed }
    const shown = (await quote(body, null)).checkout
    expect([shown?.toPay, shown?.cardNeeded, shown?.membershipTerms]).toEqual(['40.00', true, { today: '40.00', recurring: '40.00', billing: 'monthly', renewsFrom: '2026-12-10', minimumMonths: 2 }])
    // The buyer's date of birth, 18 or over (backend log 10).
    const young = await pay({ ...body, buyer: buyerOf('Mia', 'Monthly', '2010-01-01') }, null)
    expect([young.body.error?.details?.reason, young.body.error?.details?.fields?.map((field) => [field.path, field.reason])]).toEqual(['details_needed', [['buyer.dateOfBirth', 'under_18']]])

    const before = stripe.calls.length
    const answer = await placed(body, null)
    expect([answer.status, answer.payment?.kind, answer.payment?.amount, answer.payment?.savedCard, answer.payment?.setupIntentId]).toEqual(['pending_payment', 'payment', '40.00', false, undefined])
    const record = await recordOf(answer.orderId)
    expect(record['membership']).toEqual({
      plan_id: ID.plan,
      plan_name: 'Core',
      billing_frequency: 'monthly',
      price: 40,
      first_payment_amount: 40,
      first_invoice: 0,
      coupon_amount: 40,
      coupon_name: WEBSITE_COUPON_NAME,
      stripe_price_id: 'price_seed_monthly',
      addons_included: 0,
    })
    expect([record['save_card'], record['customer_made'], record['expected_amount']]).toEqual([true, true, 40])
    const [made] = await db.query<Record<string, unknown>>('SELECT id, first_name, last_name, date_of_birth::text AS dob FROM customers WHERE email = $1', [email])
    expect([made?.['first_name'], made?.['last_name'], made?.['dob']]).toEqual(['Mia', 'Monthly', '1990-01-01'])
    // The plan's Stripe price is read before anything can be paid; the intent keeps the card for the renewals.
    const methods = stripe.calls.slice(before).map((call) => call.method)
    expect(methods.indexOf('prices.retrieve')).toBeGreaterThanOrEqual(0)
    expect(methods.indexOf('prices.retrieve')).toBeLessThan(methods.indexOf('paymentIntents.create'))
    expect(intentCreates(answer.orderId)[0]?.params).toMatchObject({ amount: 4000, currency: 'gbp', payment_method_types: ['card'], setup_future_usage: 'off_session' })

    const intent = answer.payment?.paymentIntentId as string
    // W92d (migration 043, L-A15): the card's expiry, as Stripe gives it, is saved with the card.
    stripe.cardExpiry = { exp_month: 7, exp_year: 2031 }
    stripe.confirmCardPayment(intent, { brand: 'mastercard', last4: '5454' })
    stripe.cardExpiry = null
    expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'paid' })
    const paid = await orderOf(answer.orderId)
    expect([paid?.payment_status, paid?.payment_method, paid?.stripe_payment_intent_id]).toEqual(['paid', 'card', intent])
    const card = await cardOfIntent(intent)
    const [subscriptionId] = subscriptionsFor(answer.orderId)
    expect((paid?.reader_payment?.['membership'] as Record<string, unknown>)['subscription_id']).toBe(subscriptionId)
    // Stripe: a once-off coupon covering the whole first invoice, the subscription on the card the payment left.
    expect(stripe.coupon(`order-${answer.orderId}`)).toMatchObject({ amount_off: 4000, currency: 'gbp', duration: 'once', name: WEBSITE_COUPON_NAME })
    expect(subscriptionCreates(answer.orderId)).toHaveLength(1)
    expect(subscriptionCreates(answer.orderId)[0]?.params).toMatchObject({ items: [{ price: 'price_seed_monthly' }], default_payment_method: card, discounts: [{ coupon: `order-${answer.orderId}` }] })
    expect(stripe.subscription(subscriptionId as string)).toMatchObject({ status: 'active', total: 0, amountPaid: 0, metadata: { order_id: answer.orderId, supabase_customer_id: made?.['id'] } })
    // The membership (monthly: Herd waits), and the card the customer's one saved card.
    expect(await membershipsOf(made?.['id'] as string)).toEqual([{ plan_id: ID.plan, billing_frequency: 'monthly', is_herd: false, subscription_status: 'active', stripe_subscription_id: subscriptionId, addon_credits_remaining: 0, on_its_line: true }])
    expect(await savedCardOf(made?.['id'] as string)).toEqual({ saved_payment_method_id: card, saved_card_last4: '5454', saved_card_brand: 'mastercard' })
    expect(await expiryOf(made?.['id'] as string)).toEqual({ month: 7, year: 2031 })
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'customer.card_saved' AND entity_id = $1", [made?.['id'] as string])).toBe(1)
    // Safe twice: paid, and no second subscription.
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
    expect([subscriptionCreates(answer.orderId).length, subscriptionsFor(answer.orderId).length, refundsOf(intent).length]).toEqual([1, 1, 0])
  })

  it("signed in, a membership with a session it pays for: the session on the new membership's credit (its row written by T1, patched by T2); then, a member, another membership is refused (WQ120)", async () => {
    const body = {
      bookings: [booking(day(17), 1, { guests: [you('Pat New', '1992-02-02')] })],
      membership: monthly,
      buyer: { dateOfBirth: '1992-02-02' },
      agreed,
    }
    const shown = await quote(body, PAT.auth)
    expect([shown.bookings[0]?.seats[0]?.payBy, shown.bookings[0]?.seats[0]?.creditFrom, shown.checkout?.toPay]).toEqual(['membership_credit', { kind: 'membership', boughtHere: true }, '40.00'])
    const answer = await placed(body, PAT.auth)
    // T1 wrote the membership the booking draws on (active, no subscription yet), with its credit period.
    const [row] = await membershipsOf(PAT.id)
    expect(row).toMatchObject({ plan_id: ID.plan, subscription_status: 'active', stripe_subscription_id: null })
    const record = await recordOf(answer.orderId)
    const rowId = (record['membership'] as Record<string, unknown>)['membership_row_id'] as string
    const [booked] = await db.query<Record<string, unknown>>('SELECT redemption_source, redeemed_membership_id FROM bookings WHERE id = $1', [await bookingOf(answer.orderId)])
    expect(booked).toEqual({ redemption_source: 'membership_credit', redeemed_membership_id: rowId })
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, PAT.auth)).body.data?.status).toBe('paid')
    const [subscriptionId] = subscriptionsFor(answer.orderId)
    expect(await membershipsOf(PAT.id)).toEqual([{ plan_id: ID.plan, billing_frequency: 'monthly', is_herd: false, subscription_status: 'active', stripe_subscription_id: subscriptionId, addon_credits_remaining: 0, on_its_line: true }])
    // Their date of birth saved where the record held none.
    expect((await db.query<{ dob: string }>('SELECT date_of_birth::text AS dob FROM customers WHERE id = $1', [PAT.id]))[0]?.dob).toBe('1992-02-02')

    // WQ120: a member can't buy another online: the bag leaves it out, and the order refuses it, nothing written.
    const orders = await count('SELECT id FROM orders WHERE customer_id = $1', [PAT.id])
    const again = await pay({ membership: herd('monthly'), agreed }, PAT.auth, { confirmed: { amountDue: '45.00', toPay: '45.00' } })
    expect([again.status, again.body.error?.details?.reason, again.body.error?.details?.line, again.body.error?.message]).toEqual([409, 'line_unavailable', { kind: 'membership', index: 0 }, BAG_WORDS.already_a_member])
    expect(await count('SELECT id FROM orders WHERE customer_id = $1', [PAT.id])).toBe(orders)
  })

  it('WQ141: a yearly membership bought here is Herd from day one: its add-on credit covers the towel in the quote and the order; monthly, the towel is paid', async () => {
    const withTowel = (name: string) => [booking(day(18), 1, { guests: [you(name)], addOns: [{ addOn: 'towel', quantity: 1 }] })]
    // Yearly.
    const yearlyBody = { bookings: withTowel('Yan Yearly'), membership: herd('yearly'), buyer: buyerOf('Yan', 'Yearly'), contact: { email: emailFor('yearly') }, agreed }
    const yearly = await quote(yearlyBody, null)
    expect([yearly.bookings[0]?.addOns, yearly.checkout?.credits.addOns, yearly.checkout?.toPay]).toEqual([
      [{ addOn: 'towel', name: 'Towel', quantity: 1, charged: '0.00' }],
      { used: 1, left: 1, of: 2, boughtHere: true, covers: true },
      '450.00',
    ])
    const bought = await placed(yearlyBody, null)
    const [line] = await db.query<Record<string, unknown>>(
      'SELECT a.redemption_source, a.redeemed_membership_id, m.addon_credits_remaining, m.is_herd FROM addon_order_lines a JOIN customer_memberships m ON m.id = a.redeemed_membership_id WHERE a.order_id = $1',
      [bought.orderId]
    )
    expect(line).toEqual({ redemption_source: 'membership_credit', redeemed_membership_id: expect.any(String), addon_credits_remaining: 1, is_herd: true })
    stripe.confirmCardPayment(bought.payment?.paymentIntentId as string)
    expect((await settle(bought.orderId, null, bought.token)).body.data?.status).toBe('paid')
    const customerId = (await orderOf(bought.orderId))?.customer_id as string
    expect(await membershipsOf(customerId)).toEqual([
      { plan_id: HERD_PLAN, billing_frequency: 'yearly', is_herd: true, subscription_status: 'active', stripe_subscription_id: subscriptionsFor(bought.orderId)[0], addon_credits_remaining: 1, on_its_line: true },
    ])
    // The membership credit unticked: the seat is paid at the members' price (WQ119), and the towel is still on the new
    // membership's add-on credit, so T1 writes its row for the towel alone.
    const unticked = await placed({ ...yearlyBody, bookings: withTowel('Una Ticked'), buyer: buyerOf('Una', 'Ticked'), contact: { email: emailFor('unticked') }, credits: { membership: false, sessionPass: true, addOns: true } }, null)
    const [towelOnly] = await db.query<Record<string, unknown>>(
      'SELECT a.redemption_source, m.addon_credits_remaining, b.redemption_source AS seat FROM addon_order_lines a JOIN customer_memberships m ON m.id = a.redeemed_membership_id JOIN bookings b ON b.id = a.booking_id WHERE a.order_id = $1',
      [unticked.orderId]
    )
    expect(towelOnly).toEqual({ redemption_source: 'membership_credit', addon_credits_remaining: 1, seat: 'paid' })
    stripe.declineCardPayment(unticked.payment?.paymentIntentId as string)
    expect((await settle(unticked.orderId, null, unticked.token)).body.data?.status).toBe('not_paid')
    // Monthly: Herd waits, so the towel is paid (£5) beside the first month.
    const monthlyBody = { bookings: withTowel('Mo Nthly'), membership: herd('monthly'), buyer: buyerOf('Mon', 'Thly'), contact: { email: emailFor('herd-monthly') }, agreed }
    const shown = await quote(monthlyBody, null)
    expect([shown.bookings[0]?.addOns[0]?.charged, shown.checkout?.credits.addOns, shown.checkout?.toPay]).toEqual(['5.00', null, '50.00'])
    const paidTowel = await placed(monthlyBody, null)
    expect(await db.query('SELECT redemption_source, redeemed_membership_id FROM addon_order_lines WHERE order_id = $1', [paidTowel.orderId])).toEqual([{ redemption_source: 'paid', redeemed_membership_id: null }])
    stripe.declineCardPayment(paidTowel.payment?.paymentIntentId as string)
    expect((await settle(paidTowel.orderId, null, paidTowel.token)).body.data?.status).toBe('not_paid')
  })

  it("a pass bought online: written and paid as a staff order's, the session it covers drawn on it; a Core pass doesn't cover a Peak session (band terms), which is paid", async () => {
    const email = emailFor('pass')
    const body = { bookings: [booking(day(19), 1, { guests: [you('Pam Pass')] })], sessionPass: { sessionPass: 'five-pass' }, buyer: buyerOf('Pam', 'Pass'), contact: { email } }
    const shown = await quote(body, null)
    expect([shown.bookings[0]?.seats[0]?.creditFrom, shown.sessionPass?.sessions, shown.checkout?.toPay]).toEqual([{ kind: 'session_pass', boughtHere: true }, 5, '50.00'])
    const answer = await placed(body, null)
    const record = await recordOf(answer.orderId)
    expect([record['membership'], record['save_card']]).toEqual([undefined, false])
    expect(intentCreates(answer.orderId)[0]?.params).not.toHaveProperty('setup_future_usage')
    const [pass] = await db.query<Record<string, unknown>>(
      `SELECT p.id, p.sessions_remaining, p.expiry_date::text AS expires, b.redemption_source, b.redeemed_session_pass_id = p.id AS on_it
       FROM customer_session_passes p JOIN order_line_items l ON l.id = p.order_line_item_id JOIN bookings b ON b.id = $2
       WHERE l.order_id = $1`,
      [answer.orderId, await bookingOf(answer.orderId)]
    )
    expect([pass?.['sessions_remaining'], pass?.['expires'], pass?.['redemption_source'], pass?.['on_it']]).toEqual([4, '2027-11-10', 'session_pass_credit', true])
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
    expect([(await orderOf(answer.orderId))?.payment_method, subscriptionCreates(answer.orderId).length]).toEqual(['card', 0])

    // A Core pass and a Peak session: the band's terms give it no credit, so the seat is paid at its price.
    const peak = { bookings: [booking(ID.peakSession, 1, { guests: [you('Cora Core')] })], sessionPass: { sessionPass: 'core-pass' }, buyer: buyerOf('Cora', 'Core'), contact: { email: emailFor('core-pass') } }
    const peakShown = await quote(peak, null)
    expect([peakShown.bookings[0]?.seats[0]?.payBy, peakShown.checkout?.toPay]).toEqual(['paid', '55.50'])
    const peakOrder = await placed(peak, null)
    const [peakBooking] = await db.query<Record<string, unknown>>('SELECT redemption_source, redeemed_session_pass_id FROM bookings WHERE id = $1', [await bookingOf(peakOrder.orderId)])
    expect(peakBooking).toEqual({ redemption_source: 'paid', redeemed_session_pass_id: null })
    stripe.declineCardPayment(peakOrder.payment?.paymentIntentId as string)
    expect((await settle(peakOrder.orderId, null, peakOrder.token)).body.data?.status).toBe('not_paid')
  })

  it('W90d3 (WQ181): a guest who attends a session and buys a pass gives their name and date of birth once, on their own place: with no `buyer` the order is placed; one who attends nothing still owes them', async () => {
    const email = emailFor('wq181')
    // No `buyer` at all: the checkout no longer shows the offer's fields for a pass that was in the bag already.
    const body = { bookings: [booking(day(19), 1, { guests: [you('Una Once', '1988-08-08')] })], sessionPass: { sessionPass: 'five-pass' }, contact: { email } }
    const shown = await quote(body, null)
    expect([shown.checkout?.fields, shown.checkout?.contact, shown.checkout?.membershipOffer]).toEqual([[], { nameNeeded: false, dateOfBirthNeeded: false }, { show: false }])
    const answer = await placed(body, null)
    // The record is theirs by their own place: the name as they gave it there, and its date of birth.
    const [made] = await db.query<Record<string, unknown>>('SELECT c.first_name, c.last_name, c.date_of_birth::text AS born FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.id = $1', [answer.orderId])
    expect(made).toEqual({ first_name: 'Una', last_name: 'Once', born: '1988-08-08' })
    stripe.declineCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('not_paid')

    // Their own place still asks what it always did: a date of birth, 18 or over. Nothing is written.
    const fields = (refused: Awaited<ReturnType<typeof pay>>) => [refused.body.error?.details?.reason, refused.body.error?.details?.fields?.map((field) => [field.path, field.reason])]
    const young = await pay({ ...body, bookings: [booking(day(19), 1, { guests: [you('Kid Young', '2010-01-01')] })], contact: { email: emailFor('wq181-young') } }, null)
    expect(fields(young)).toEqual(['details_needed', [['bookings.0.guests.0.dateOfBirth', 'under_18']]])
    const noDate = await pay({ ...body, bookings: [booking(day(19), 1, { guests: [{ name: 'Nia Nodate' }] })], contact: { email: emailFor('wq181-nodate') } }, null)
    expect(fields(noDate)).toEqual(['details_needed', [['bookings.0.guests.0.dateOfBirth', 'required']]])

    // A pass alone, or beside a session booked for someone else: nothing of theirs is in the order, so `buyer` is
    // asked, as before: their name first (the record can't be made without it), then their date of birth.
    const alone = await pay({ sessionPass: { sessionPass: 'five-pass' }, contact: { email: emailFor('wq181-alone') } }, null, { confirmed: { amountDue: '50.00', toPay: '50.00' } })
    expect(fields(alone)).toEqual(['details_needed', [['buyer.firstName', 'required'], ['buyer.lastName', 'required']]])
    const forSomeoneElse = { bookings: [booking(day(19), 1, { accountHolderAttending: false, guests: [{ name: 'Gus Guest', email: 'gus@example.test' }], guestsOver18Confirmed: true })], sessionPass: { sessionPass: 'five-pass' } }
    const away = await pay({ ...forSomeoneElse, contact: { email: emailFor('wq181-away') } }, null)
    expect(fields(away)).toEqual(['details_needed', [['buyer.firstName', 'required'], ['buyer.lastName', 'required']]])
    const named = await pay({ ...forSomeoneElse, buyer: { firstName: 'Bea', lastName: 'Buyer' }, contact: { email: emailFor('wq181-named') } }, null)
    expect(fields(named)).toEqual(['details_needed', [['buyer.dateOfBirth', 'required']]])
    // A pass with something posted: the address has a name, which may be a friend's. It is not the buyer's own, so
    // `buyer` is asked whole, and no record is made in the addressee's name.
    const address = { firstName: 'Rita', lastName: 'Recipient', line1: '1 Gift Lane', city: 'Leeds', postcode: 'LS1 1AA' }
    const postedTo = emailFor('wq181-posted')
    const posted = await pay({ sessionPass: { sessionPass: 'five-pass' }, products: [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }], delivery: { method: 'deliver', address }, contact: { email: postedTo } }, null)
    expect(fields(posted)).toEqual(['details_needed', [['buyer.firstName', 'required'], ['buyer.lastName', 'required'], ['buyer.dateOfBirth', 'required']]])
    expect(await count('SELECT id FROM customers WHERE email = $1', [postedTo])).toBe(0)
  })

  it("Q10 counts a membership with nothing to pay today: while another order of theirs is held it is refused, nothing written", async () => {
    const held = await placed({ bookings: [booking(day(21), 1, { guests: [you('Ray New', '1991-03-03')] })] }, RAY.auth)
    const orders = await count('SELECT id FROM orders WHERE customer_id = $1', [RAY.id])
    const refused = await pay({ membership: monthly, codes: ['PWC-W89D0060'], buyer: { dateOfBirth: '1991-03-03' }, agreed }, RAY.auth, { confirmed: { amountDue: '40.00', toPay: '0.00' } })
    expect(refused.body.error?.details?.reason).toBe('order_still_processing')
    expect([await count('SELECT id FROM orders WHERE customer_id = $1', [RAY.id]), await balanceOf('PWC-W89D0060')]).toEqual([orders, '60.00'])
    stripe.declineCardPayment(held.payment?.paymentIntentId as string)
    expect((await settle(held.orderId, RAY.auth)).body.data?.status).toBe('not_paid')
  })

  it('nothing to pay today (L10): a gift card covers the first month; a SetupIntent saves the card with no charge, then the subscription; the order records the gift card, never a card payment', async () => {
    const body = { membership: monthly, codes: ['PWC-W89D0060'], buyer: { dateOfBirth: '1991-03-03' }, agreed }
    const shown = (await quote(body, RAY.auth)).checkout
    expect([shown?.toPay, shown?.cardNeeded, shown?.membershipTerms?.today, shown?.codes[0]?.used]).toEqual(['0.00', true, '0.00', '40.00'])
    const before = stripe.calls.length
    const answer = await placed(body, RAY.auth)
    expect([answer.status, answer.payment?.kind, answer.payment?.amount, answer.payment?.paymentIntentId, answer.payment?.clientSecret]).toEqual([
      'pending_payment',
      'setup',
      '0.00',
      undefined,
      `${answer.payment?.setupIntentId ?? ''}_secret`,
    ])
    expect(stripe.calls.slice(before).filter((call) => call.method === 'paymentIntents.create')).toEqual([])
    expect(setupCreates(answer.orderId)[0]?.params).toMatchObject({ payment_method_types: ['card'], usage: 'off_session', metadata: { order_id: answer.orderId, flow: 'website' } })
    const record = await recordOf(answer.orderId)
    expect([record['setup_intent_id'], record['payment_intent_id'], record['expected_amount'], (await orderOf(answer.orderId))?.payment_method]).toEqual([answer.payment?.setupIntentId, undefined, 0, 'gift_card'])
    expect(await balanceOf('PWC-W89D0060')).toBe('20.00')

    // W92d (migration 043, L-A15): a card-save's card keeps its expiry too.
    stripe.cardExpiry = { exp_month: 1, exp_year: 2028 }
    stripe.confirmCardSetup(answer.payment?.setupIntentId as string, { brand: 'visa', last4: '1111' })
    stripe.cardExpiry = null
    expect((await settle(answer.orderId, RAY.auth)).body.data?.status).toBe('paid')
    const paid = await orderOf(answer.orderId)
    expect([paid?.payment_status, paid?.payment_method, paid?.stripe_payment_intent_id]).toEqual(['paid', 'gift_card', null])
    const [subscriptionId] = subscriptionsFor(answer.orderId)
    const card = stripe.setupIntentState(answer.payment?.setupIntentId as string)?.paymentMethod
    expect(stripe.subscription(subscriptionId as string)).toMatchObject({ status: 'active', total: 0, amountPaid: 0 })
    expect(stripe.subscriptionSettings(subscriptionId as string)?.defaultPaymentMethod).toBe(card)
    expect(await membershipsOf(RAY.id)).toEqual([{ plan_id: ID.plan, billing_frequency: 'monthly', is_herd: false, subscription_status: 'active', stripe_subscription_id: subscriptionId, addon_credits_remaining: 0, on_its_line: true }])
    expect(await savedCardOf(RAY.id)).toEqual({ saved_payment_method_id: card, saved_card_last4: '1111', saved_card_brand: 'visa' })
    expect(await expiryOf(RAY.id)).toEqual({ month: 1, year: 2028 })
    // Nothing was ever charged for it: no payment names the order.
    expect(stripe.calls.filter((call) => call.method === 'paymentIntents.create' && JSON.stringify(call.params).includes(answer.orderId))).toEqual([])
    expect((await settle(answer.orderId, RAY.auth)).body.data?.status).toBe('paid')
    expect(subscriptionsFor(answer.orderId)).toHaveLength(1)
  })

  it("a card-save the bank declines: settle cancels it and undoes the order (the gift card's balance back, the guest's record gone), in its own words", async () => {
    const email = emailFor('declined-setup')
    const answer = await placed({ membership: monthly, codes: ['PWC-W89D0050'], buyer: buyerOf('Dee', 'Clined'), contact: { email }, agreed }, null)
    expect([answer.payment?.kind, await balanceOf('PWC-W89D0050')]).toEqual(['setup', '10.00'])
    stripe.declineCardSetup(answer.payment?.setupIntentId as string)
    expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'not_paid', message: SETTLE_WORDS.card_not_confirmed })
    expect(stripe.setupIntentState(answer.payment?.setupIntentId as string)?.status).toBe('canceled')
    expect([await orderOf(answer.orderId), await balanceOf('PWC-W89D0050'), await count('SELECT id FROM customers WHERE email = $1', [email])]).toEqual([undefined, '50.00', 0])
    expect(subscriptionsFor(answer.orderId)).toEqual([])
  })

  it("compensation: the plan's Stripe price changed before settle, so the payment is refunded under the late refund's own key and the order undone; that refund failing later is never sent again by the late refund (item 6)", async () => {
    const email = emailFor('compensated')
    const answer = await placed({ membership: herd('monthly'), buyer: buyerOf('Cam', 'Pensated'), contact: { email }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.addPrice('price_herd_monthly', 4500, 'month', 'gbp', false)
    try {
      stripe.confirmCardPayment(intent)
      expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'not_paid', message: SETTLE_WORDS.membership_refunded })
    } finally {
      stripe.addPrice('price_herd_monthly', 4500, 'month')
    }
    const [refund] = refundsOf(intent)
    expect([refundsOf(intent).length, refund?.amount, refund?.metadata['refund_key']]).toEqual([1, 4500, `${answer.orderId}:refund-reader`])
    expect([subscriptionsFor(answer.orderId), await orderOf(answer.orderId), await count('SELECT id FROM customers WHERE email = $1', [email])]).toEqual([[], undefined, 0])
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'order.compensate' AND entity_id = $1", [answer.orderId])).toBe(1)

    // The refund fails afterwards; Stripe's notice for the payment then arrives (the order is gone): recorded for the late
    // refund, which finds the compensation's refund under its own key and sends nothing more (the watch lists it).
    stripe.settleRefund(refund?.id as string, 'failed')
    expect((await notify(answer.orderId, intent)).detail).toMatchObject({ status: 'not_paid', reason: 'charged_without_order' })
    await runReconcile('w89d-late-refund')
    await runReconcile('w89d-late-refund-2')
    expect(refundsOf(intent)).toHaveLength(1)
  })

  it("the plan's Stripe price refused at Pay (as the reader checks it before the tap): no intent is made, the order undone, the membership's line in the bag's words", async () => {
    const email = emailFor('price-at-pay')
    const body = { membership: herd('monthly'), buyer: buyerOf('Pri', 'Ceoff'), contact: { email }, agreed }
    const figures = await quote(body, null).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
    const before = stripe.calls.length
    stripe.addPrice('price_herd_monthly', 4600, 'month')
    try {
      const refused = await pay(body, null, { confirmed: figures })
      expect([refused.status, refused.body.error?.details?.reason, refused.body.error?.details?.line, refused.body.error?.message]).toEqual([409, 'line_unavailable', { kind: 'membership', index: 0 }, BAG_WORDS.not_on_sale.membership])
    } finally {
      stripe.addPrice('price_herd_monthly', 4500, 'month')
    }
    expect(stripe.calls.slice(before).filter((call) => call.method === 'paymentIntents.create')).toEqual([])
    expect(await count('SELECT id FROM customers WHERE email = $1', [email])).toBe(0)
  })

  it("nothing to pay today, the card saved, but the price changed before settle: nothing charged, the order undone (the gift card's balance back), in its own words", async () => {
    await giftCard('PWC-W89D0045', '45.00')
    const answer = await placed({ membership: herd('monthly'), codes: ['PWC-W89D0045'], buyer: buyerOf('Sal', 'Ved'), contact: { email: emailFor('saved-not-set-up') }, agreed }, null)
    expect([answer.payment?.kind, await balanceOf('PWC-W89D0045')]).toEqual(['setup', '0.00'])
    stripe.confirmCardSetup(answer.payment?.setupIntentId as string)
    stripe.addPrice('price_herd_monthly', 4500, 'month', 'gbp', false)
    try {
      expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'not_paid', message: SETTLE_WORDS.membership_not_set_up })
    } finally {
      stripe.addPrice('price_herd_monthly', 4500, 'month')
    }
    expect([await orderOf(answer.orderId), await balanceOf('PWC-W89D0045'), subscriptionsFor(answer.orderId)]).toEqual([undefined, '45.00', []])
  })

  it("compensation: a card Stripe didn't keep for the customer can't carry the renewals: refunded, nothing started", async () => {
    const answer = await placed({ membership: monthly, buyer: buyerOf('Nat', 'Kept'), contact: { email: emailFor('not-kept') }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent, { attached: false })
    expect((await settle(answer.orderId, null, answer.token)).body.data?.message).toBe(SETTLE_WORDS.membership_refunded)
    expect([refundsOf(intent).length, subscriptionCreates(answer.orderId).length, await orderOf(answer.orderId)]).toEqual([1, 0, undefined])
  })

  it("signed in with a saved card, paying with it: the intent names it and still asks for it to be kept; the subscription renews on it; T2 saves nothing new", async () => {
    const answer = await placed({ membership: monthly, payWith: 'saved_card', agreed }, SAM)
    expect([answer.payment?.kind, answer.payment?.savedCard]).toEqual(['payment', true])
    expect(intentCreates(answer.orderId)[0]?.params).toMatchObject({ payment_method: 'pm_seed', setup_future_usage: 'off_session', customer: 'cus_seed' })
    expect((await recordOf(answer.orderId))['save_card']).toBe(false)
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, SAM)).body.data?.status).toBe('paid')
    const [subscriptionId] = subscriptionsFor(answer.orderId)
    expect(stripe.subscriptionSettings(subscriptionId as string)?.defaultPaymentMethod).toBe('pm_seed')
    expect(await savedCardOf(ID.customer)).toEqual({ saved_payment_method_id: 'pm_seed', saved_card_last4: '4242', saved_card_brand: 'visa' })
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'customer.card_saved' AND details->>'orderId' = $1", [answer.orderId])).toBe(0)
  })

  it("Stripe not answering a step that moves no money (the card as the invoice default): held, never refunded for it; the next settle, past the start's guard, finishes it", async () => {
    const answer = await placed({ membership: monthly, buyer: buyerOf('Hal', 'Held'), contact: { email: emailFor('held-step') }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    stripe.failNext('customers.update', { kind: 'unreachable' })
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('pending')
    expect([refundsOf(intent).length, subscriptionCreates(answer.orderId).length, (await orderOf(answer.orderId))?.payment_status]).toEqual([0, 0, 'pending'])
    // Pressed again at once: that start is still young, so held off; past its guard (2 minutes), finished.
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('pending')
    await db.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{membership,subscription_started_at}', to_jsonb(now() - interval '3 minutes')) WHERE id = $1", [answer.orderId])
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
    expect([refundsOf(intent).length, subscriptionsFor(answer.orderId).length]).toEqual([0, 1])
  })

  it('WQ136: a paid membership nobody finished is finished by reconcile, with the same checks (the subscription started there), never refunded', async () => {
    const answer = await placed({ membership: monthly, buyer: buyerOf('Rex', 'Conciled'), contact: { email: emailFor('reconciled') }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    await ageHeld(answer.orderId)
    const run = await runReconcile('w89d-finish')
    expect(run.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'finalised' })
    expect([(await orderOf(answer.orderId))?.payment_status, subscriptionCreates(answer.orderId).length, refundsOf(intent).length]).toEqual(['paid', 1, 0])
  })

  it("WQ136 after midnight: placed at 23:55, its tab closed, finished by reconcile the next London day: the membership starts on Stripe's day and T1's credit period (the booking's) moves with it, paid", async () => {
    const before = Date.now()
    try {
      vi.setSystemTime(new Date('2026-11-10T23:55:00.000Z'))
      const answer = await placed(
        { bookings: [booking(day(22), 1, { guests: [you('Late Night')] })], membership: monthly, buyer: buyerOf('Late', 'Night'), contact: { email: emailFor('midnight') }, agreed },
        null
      )
      const record = await recordOf(answer.orderId)
      const rowId = (record['membership'] as Record<string, unknown>)['membership_row_id'] as string
      const periodOf = () => db.query<{ s: string; e: string }>('SELECT period_start::text AS s, period_end::text AS e FROM membership_credit_periods WHERE membership_id = $1', [rowId])
      expect(await periodOf()).toEqual([{ s: '2026-11-10', e: '2026-12-09' }])
      stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
      vi.setSystemTime(new Date('2026-11-11T00:20:00.000Z'))
      await ageHeld(answer.orderId)
      const run = await runReconcile('w89d-midnight')
      expect(run.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'finalised' })
      const [row] = await db.query<{ start: string; sub: string | null }>('SELECT start_date::text AS start, stripe_subscription_id AS sub FROM customer_memberships WHERE id = $1', [rowId])
      expect(row).toEqual({ start: '2026-11-11', sub: subscriptionsFor(answer.orderId)[0] })
      // One period, Stripe's, still the one the booking drew on.
      const [period] = await db.query<{ id: string }>('SELECT id FROM membership_credit_periods WHERE membership_id = $1', [rowId])
      expect(await periodOf()).toEqual([{ s: '2026-11-11', e: '2026-12-10' }])
      expect((await db.query<{ credit_period_id: string }>('SELECT credit_period_id FROM bookings WHERE id = $1', [await bookingOf(answer.orderId)]))[0]?.credit_period_id).toBe(period?.id)
    } finally {
      vi.setSystemTime(before)
    }
  })

  it("a press that stopped after Stripe made the subscription, its key forgotten since: the next start lists Stripe and uses that one, never a second", async () => {
    const answer = await placed({ membership: monthly, buyer: buyerOf('Sid', 'Stopped'), contact: { email: emailFor('stopped') }, agreed }, null)
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    // The subscription is made, but both answers are lost: held, no clear answer.
    stripe.failNext('subscriptions.create', { kind: 'lost_response' })
    stripe.failNext('subscriptions.create', { kind: 'lost_response' })
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('pending')
    expect(subscriptionsFor(answer.orderId)).toHaveLength(1)
    // Hours later: Stripe has forgotten the key; the start is long past its guard.
    stripe.forgetIdempotencyKeys()
    await db.query(
      "UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{membership,subscription_started_at}', to_jsonb(now() - interval '3 hours')) WHERE id = $1",
      [answer.orderId]
    )
    await ageHeld(answer.orderId)
    const run = await runReconcile('w89d-relist')
    expect(run.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'finalised' })
    expect(subscriptionsFor(answer.orderId)).toHaveLength(1)
    expect((await orderOf(answer.orderId))?.payment_status).toBe('paid')
  })

  it("one start at a time (W13c): Stripe's notice arrives while the page is making the subscription: it is held off, sending nothing; the page finishes it", async () => {
    const answer = await placed({ membership: herd('monthly'), buyer: buyerOf('Una', 'Atatime'), contact: { email: emailFor('one-start') }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    const create = stripe.subscriptions.create
    let inside: unknown = null
    stripe.subscriptions.create = (async (...args: unknown[]) => {
      stripe.subscriptions.create = create
      inside = (await notify(answer.orderId, intent, 'evt_while_making')).detail
      return (create as (...given: unknown[]) => Promise<Stripe.Subscription>)(...args)
    }) as typeof create
    try {
      expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('paid')
    } finally {
      stripe.subscriptions.create = create
    }
    expect(inside).toMatchObject({ status: 'pending', reason: 'subscription_starting' })
    expect([subscriptionCreates(answer.orderId).length, subscriptionsFor(answer.orderId).length]).toEqual([1, 1])
    // The notice again, now: paid.
    expect((await notify(answer.orderId, intent, 'evt_after')).detail).toMatchObject({ status: 'paid', reason: 'already_paid' })
  })

  it("Stripe's notice finishes a membership payment the page never settled: the subscription started, then T2", async () => {
    const answer = await placed({ membership: herd('monthly'), buyer: buyerOf('Nia', 'Notice'), contact: { email: emailFor('notice') }, agreed }, null)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    expect(await notify(answer.orderId, intent)).toEqual({ outcome: 'processed', detail: { order_id: answer.orderId, status: 'paid', reason: 'finalised' } })
    expect([(await orderOf(answer.orderId))?.payment_status, subscriptionsFor(answer.orderId).length]).toEqual(['paid', 1])
  })

  it("a SetupIntent's client secret is never logged", () => {
    expect(redactForLog('stored seti_1AbCdEf_secret_ZyXw9 and pi_1AbC_secret_Qr8')).toBe('stored [secret] and [secret]')
  })
})

describe("W89d2: the W89d review's fixes (S1, S2, S4, S5)", () => {
  const agreedAll = { terms: true, safety: true, membership: true }
  const monthlyCore = { membershipPlan: 'core-plan', billing: 'monthly' as const }
  const subscriptionsOf = (orderId: string) => stripe.subscriptionsMade.filter((id) => stripe.subscription(id)?.metadata['order_id'] === orderId)
  const refundsOf = (paymentIntentId: string) => stripe.refundsSent.filter((refund) => refund.payment_intent === paymentIntentId)
  const emailFor = (tag: string) => `w89d2-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`

  /**
   * A signed-in Core member with a Stripe subscription on their saved card (`old`). `past_due`: their renewal has just
   * failed (Stripe's subscription past due, its renewal invoice open for Smart Retries; the row as the webhook's
   * invoice.payment_failed leaves it). From the W89d review's scratch tests (R1, R1a).
   */
  async function memberOf(n: string, name: string, status: 'active' | 'past_due') {
    const auth = `33000000-0000-4000-8000-0000000d20${n}`
    const id = `10000000-0000-4000-8000-0000000d20${n}`
    const lower = name.toLowerCase()
    const customer = `cus_w89d2_${lower}`
    const subscription = `sub_w89d2_${lower}`
    const oldCard = `pm_w89d2_${lower}_old`
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${auth}'); SET ROLE paddock_worker;`)
    await insert(db, 'customers', {
      id,
      first_name: name,
      last_name: 'Member',
      email: `${lower}-w89d2@example.test`,
      auth_user_id: auth,
      date_of_birth: '1980-01-01',
      stripe_customer_id: customer,
      saved_payment_method_id: oldCard,
      saved_card_last4: '0002',
      saved_card_brand: 'visa',
    })
    stripe.addCustomer(customer, { email: `${lower}-w89d2@example.test` })
    stripe.addSubscription(subscription, customer, 'price_seed_monthly')
    await stripe.subscriptions.update(subscription, { default_payment_method: oldCard })
    if (status === 'past_due') {
      stripe.startRenewal(subscription)
      stripe.renewalFails(subscription)
    }
    await insert(db, 'customer_memberships', {
      customer_id: id,
      plan_id: ID.plan,
      start_date: '2026-09-10',
      next_renewal_date: '2026-11-10',
      subscription_status: status,
      billing_frequency: 'monthly',
      stripe_subscription_id: subscription,
      addon_credits_remaining: 0,
    })
    return { auth, id, customer, subscription, oldCard }
  }

  it('S1 (WQ120): a member whose renewal is failing (past_due) is a member to the bag: the membership flagged and left out, and none offered beside a paid session', async () => {
    const pia = await memberOf('01', 'Pia', 'past_due')
    const flagged = await quote({ membership: monthlyCore }, pia.auth)
    expect(flagged.membership).toMatchObject({ leftOut: true, problem: { reason: 'already_a_member', message: BAG_WORDS.already_a_member } })
    // Her own session, paid (her failing membership's credit isn't counted here): no membership offered beside it.
    const offered = await quote({ bookings: [booking(day(23), 1, { guests: [you('Pia Member', '1980-01-01')] })] }, pia.auth)
    expect(offered.bookings[0]?.seats[0]?.payBy).toBe('paid')
    expect(offered.checkout?.membershipOffer).toEqual({ show: false })
    // A guest's bag (no record) still offers it and prices it.
    expect((await quote({ bookings: [booking(day(23), 1)] }, null)).checkout?.membershipOffer).toEqual({ show: true })
  })

  it('S1 (R1a): the order refuses a membership for a member whose renewal is failing, in the bag\'s words, and writes nothing', async () => {
    const quin = await memberOf('02', 'Quin', 'past_due')
    const orders = await count('SELECT id FROM orders WHERE customer_id = $1', [quin.id])
    const answer = await pay({ membership: monthlyCore, agreed: agreedAll }, quin.auth, { confirmed: { amountDue: '40.00', toPay: '40.00' } })
    expect([answer.status, answer.body.error?.details?.reason, answer.body.error?.details?.line, answer.body.error?.message]).toEqual([409, 'line_unavailable', { kind: 'membership', index: 0 }, BAG_WORDS.already_a_member])
    expect(await count('SELECT id FROM orders WHERE customer_id = $1', [quin.id])).toBe(orders)
    expect(stripe.calls.filter((call) => call.method === 'paymentIntents.create' && JSON.stringify(call.params).includes(quin.customer))).toEqual([])
  })

  it('S1: T1 asks again under the lock: a renewal that failed after the ids read before T1 is refused there, nothing written', async () => {
    const rae = await memberOf('03', 'Rae', 'past_due')
    const orders = await count('SELECT id FROM orders WHERE customer_id = $1', [rae.id])
    // The ids read before T1 (outside T1's transaction) sees no live membership, as if read just before the renewal
    // failed; T1's own facts read (under the customer's lock, inside the transaction) sees the row as it is.
    const read = db.query.bind(db)
    const spy = vi.spyOn(db, 'query').mockImplementation((async (sql: string, params?: never) => {
      const rows = (await read(sql, params)) as Array<Record<string, unknown>>
      return sql.includes('AS gift_card_types') && sql.includes('AS has_live_membership') ? rows.map((row) => ({ ...row, has_live_membership: false })) : rows
    }) as unknown as Db['query'])
    try {
      const answer = await pay({ membership: monthlyCore, agreed: agreedAll }, rae.auth, { confirmed: { amountDue: '40.00', toPay: '40.00' } })
      expect([answer.status, answer.body.error?.details?.reason, answer.body.error?.message]).toEqual([409, 'line_unavailable', BAG_WORDS.already_a_member])
    } finally {
      spy.mockRestore()
    }
    expect(await count('SELECT id FROM orders WHERE customer_id = $1', [rae.id])).toBe(orders)
  })

  it('S2 (R6): the page settling a membership order that reconcile already refunded and undid is told about the refund, not "nothing has been charged"', async () => {
    const answer = await placed({ membership: monthlyCore, buyer: { firstName: 'Gil', lastName: 'Gone', dateOfBirth: '1990-01-01' }, contact: { email: emailFor('gone') }, agreed: agreedAll }, null)
    const intent = answer.payment?.paymentIntentId as string
    // Paid in the browser; the tab closes before the page settles.
    stripe.confirmCardPayment(intent)
    await ageHeld(answer.orderId)
    // The plan's Stripe price archived meanwhile: reconcile's settle compensates (refunds the payment) and undoes the order.
    stripe.addPrice('price_seed_monthly', 4000, 'month', 'gbp', false)
    try {
      const run = await runReconcile('w89d2-gone')
      expect(run.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'undone' })
    } finally {
      stripe.addPrice('price_seed_monthly', 4000, 'month')
    }
    expect(refundsOf(intent)).toHaveLength(1)
    // Stripe's notice of the payment arrives late: T2 records it as a charge without an order (the late refund then finds
    // the compensation's refund under the same key). Both rows now name the order: the compensation's words win.
    expect(await settleWebsiteOrder(db, stripe, answer.orderId, { actor: { type: 'system', id: null }, requestId: 'w89d2-late-notice', caller: 'webhook', paymentIntentId: intent })).toMatchObject({
      status: 'not_paid',
      reason: 'charged_without_order',
    })
    // The customer comes back; the page settles the order id it kept (W89a plan 3.5).
    expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'not_paid', message: SETTLE_WORDS.membership_refunded })
    // Still once: settling it again sends nothing.
    expect(refundsOf(intent)).toHaveLength(1)
  })

  it('S2, and W89e (W89d2 needs-decision 1): a membership with nothing to pay today, compensated with only its card saved (nothing refunded): settled again later, "we couldn\'t set up your membership", as the press that compensated said', async () => {
    await db.query("INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-W89D2040', 'monetary', '40.00', '40.00', 'customer_purchase', '2030-01-01')")
    const answer = await placed({ membership: monthlyCore, codes: ['PWC-W89D2040'], buyer: { firstName: 'Cy', lastName: 'Saved', dateOfBirth: '1990-01-01' }, contact: { email: emailFor('setup-gone') }, agreed: agreedAll }, null)
    expect(answer.payment?.kind).toBe('setup')
    stripe.confirmCardSetup(answer.payment?.setupIntentId as string)
    stripe.addPrice('price_seed_monthly', 4000, 'month', 'gbp', false)
    try {
      expect((await settle(answer.orderId, null, answer.token)).body.data?.message).toBe(SETTLE_WORDS.membership_not_set_up)
    } finally {
      stripe.addPrice('price_seed_monthly', 4000, 'month')
    }
    expect(await orderOf(answer.orderId)).toBeUndefined()
    expect(await count("SELECT 1 FROM audit_log WHERE action = 'order.compensate' AND entity_id = $1 AND details->>'state' = 'done'", [answer.orderId])).toBe(1)
    expect((await settle(answer.orderId, null, answer.token)).body.data).toEqual({ orderId: answer.orderId, status: 'not_paid', message: SETTLE_WORDS.membership_not_set_up })
  })

  it('S2: a payment that went through after its order was undone is "being refunded" to the page; an order undone with nothing taken is still "nothing has been charged"', async () => {
    const order = await placed({ bookings: [booking(day(23), 1, { guests: [you('Ned Late')] })], contact: { email: emailFor('late') } }, null)
    const id = order.payment?.paymentIntentId as string
    // The order undone with its intent still open (as only a fault could leave it): the page hears nothing was charged.
    await undoOrder(db, order.orderId, { actor: { type: 'system', id: null }, requestId: 'w89d2-undone', why: 'A test: undone with its intent open.' })
    expect((await settle(order.orderId, null, order.token)).body.data).toEqual({ orderId: order.orderId, status: 'not_paid', message: SETTLE_WORDS.not_paid })
    // Then the payment goes through, and Stripe's notice records it for the late refund (as the webhook's route settles).
    stripe.confirmCardPayment(id)
    expect(await settleWebsiteOrder(db, stripe, order.orderId, { actor: { type: 'system', id: null }, requestId: 'w89d2-notice', caller: 'webhook', paymentIntentId: id })).toMatchObject({
      status: 'not_paid',
      reason: 'charged_without_order',
    })
    expect((await settle(order.orderId, null, order.token)).body.data).toEqual({ orderId: order.orderId, status: 'not_paid', message: SETTLE_WORDS.refunding })
  })

  it('S4 (R5): a paid membership held because Stripe did not answer a step that moves no money is listed in its own words, not the fallback', async () => {
    const answer = await placed({ membership: monthlyCore, buyer: { firstName: 'Hana', lastName: 'Held', dateOfBirth: '1990-01-01' }, contact: { email: emailFor('held') }, agreed: agreedAll }, null)
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    stripe.failNext('customers.update', { kind: 'unreachable' })
    expect((await settle(answer.orderId, null, answer.token)).body.data?.status).toBe('pending')
    // Reconcile past the window and past the start's guard, Stripe still not answering that step.
    await db.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{membership,subscription_started_at}', to_jsonb(now() - interval '3 minutes')) WHERE id = $1", [answer.orderId])
    await ageHeld(answer.orderId)
    stripe.failNext('customers.update', { kind: 'unreachable' })
    const run = await runReconcile('w89d2-not-started')
    expect(run.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'left', reason: 'subscription_not_started' })
    const listed = (await stuckList(db)).checkout.find((item) => item.orderId === answer.orderId)
    expect(listed?.words).toContain(STUCK_WORDS['subscription_not_started'])
    expect(listed?.words).not.toContain(STUCK_WORDS['unexpected'])
    // W89c's two website reasons have words of their own too.
    for (const reason of ['processing', 'no_intent']) expect([reason, STUCK_WORDS[reason]]).toEqual([reason, expect.stringContaining("don't take payment again")])
    // Then Stripe answers: the next run past the last start's guard finishes it, one subscription.
    await db.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{membership,subscription_started_at}', to_jsonb(now() - interval '3 minutes')) WHERE id = $1", [answer.orderId])
    expect((await runReconcile('w89d2-not-started-2')).items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'finalised' })
    expect(subscriptionsOf(answer.orderId)).toHaveLength(1)
  })

  it('S5: "Save this card" saves the card only when Stripe attached it to the customer: not attached, nothing saved and no membership moves; attached, saved and the membership follows it', async () => {
    const una = await memberOf('04', 'Una', 'active')
    const savedOf = async () => (await db.query<{ pm: string | null }>('SELECT saved_payment_method_id AS pm FROM customers WHERE id = $1', [una.id]))[0]?.pm
    const cardSaves = () => count("SELECT 1 FROM audit_log WHERE action = 'customer.card_saved' AND entity_id = $1", [una.id])
    // Not attached: paid, the old card still the saved one, the subscription still renewing on it.
    const first = await placed({ bookings: [booking(day(21), 1, { guests: [you('Una Member', '1980-01-01')] })], saveCard: true }, una.auth)
    expect(intentCreates(first.orderId)[0]?.params).toMatchObject({ setup_future_usage: 'off_session' })
    stripe.confirmCardPayment(first.payment?.paymentIntentId as string, { paymentMethod: 'pm_w89d2_una_loose', attached: false })
    expect((await settle(first.orderId, una.auth)).body.data?.status).toBe('paid')
    expect([await savedOf(), stripe.subscriptionSettings(una.subscription)?.defaultPaymentMethod, await cardSaves()]).toEqual([una.oldCard, una.oldCard, 0])
    // Attached: saved, and the membership follows it (W42).
    const second = await placed({ bookings: [booking(day(22), 1, { guests: [you('Una Member', '1980-01-01')] })], saveCard: true }, una.auth)
    stripe.confirmCardPayment(second.payment?.paymentIntentId as string, { paymentMethod: 'pm_w89d2_una_kept' })
    expect((await settle(second.orderId, una.auth)).body.data?.status).toBe('paid')
    expect([await savedOf(), stripe.subscriptionSettings(una.subscription)?.defaultPaymentMethod, await cardSaves()]).toEqual(['pm_w89d2_una_kept', 'pm_w89d2_una_kept', 1])
  })

  it("S5: the card to save can't be read: the paid order is held (never refunded, never finished without the card), and the next run saves it", async () => {
    const answer = await placed({ bookings: [booking(day(20), 1, { guests: [you('Lee New', '1991-03-03')] })], saveCard: true }, LEE.auth)
    const intent = answer.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent, { paymentMethod: 'pm_w89d2_lee' })
    // Its intent's answer never written onto it, and the tab closed: reconcile finds the payment by listing, which names
    // its card by id only, so the card's check reads the payment again (the page's own read already has the card).
    await db.query("UPDATE orders SET reader_payment = (reader_payment - 'payment_intent_id') || jsonb_build_object('created_at', now() - interval '20 minutes') WHERE id = $1", [answer.orderId])
    const reads = () => stripe.calls.filter((call) => call.method === 'paymentIntents.retrieve' && JSON.stringify(call).includes(intent)).length
    const before = reads()
    stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
    stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
    const held = await runReconcile('w89d2-card-unread')
    expect(reads() - before).toBe(2)
    expect(held.items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'left', reason: 'unclear' })
    expect([(await orderOf(answer.orderId))?.payment_status, refundsOf(intent).length]).toEqual(['pending', 0])
    expect((await db.query<{ pm: string | null }>('SELECT saved_payment_method_id AS pm FROM customers WHERE id = $1', [LEE.id]))[0]?.pm).toBeNull()
    // Stripe answers: the next run finishes it and saves the card.
    expect((await runReconcile('w89d2-card-read')).items.find((item) => item.id === answer.orderId)).toMatchObject({ outcome: 'finalised' })
    expect((await db.query<{ pm: string | null }>('SELECT saved_payment_method_id AS pm FROM customers WHERE id = $1', [LEE.id]))[0]?.pm).toBe('pm_w89d2_lee')
  })
})

describe("W92e3 (the W92e2 report's 6.1): a signed-in customer's own place is named from their record, read under T1's lock", () => {
  /** A public session of its own (20 to 22 December), so nothing else here books it. */
  async function ownSession(date: number): Promise<string> {
    const start = new Date(Date.UTC(2026, 11, date, 10))
    return insert(db, 'sessions', { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
  }
  /** Every place on the order, by kind, then name: a session's and an event's. */
  const placesOn = (orderId: string) =>
    db.query<{ kind: string; name: string }>(
      `SELECT g.guest_type AS kind, g.guest_name AS name FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1
       UNION ALL
       SELECT a.attendee_type, a.name FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1
       ORDER BY 1, 2`,
      [orderId]
    )
  /** Lee's record as Personal info leaves it, for the length of `work` (his checkout page was opened before). */
  async function leeNamed<T>(first: string, last: string, work: () => Promise<T>): Promise<T> {
    await db.query('UPDATE customers SET first_name = $2, last_name = $3 WHERE id = $1', [LEE.id, first, last])
    try {
      return await work()
    } finally {
      await db.query("UPDATE customers SET first_name = 'Lee', last_name = 'New' WHERE id = $1", [LEE.id])
    }
  }
  const leesPlaces = (session: string) => ({
    bookings: [booking(session, 2, { guests: [you('Lee New', '1991-03-03'), guest('Guest1 Test')] })],
    events: [{ lineId: 'e-61', event: 'full-moon', places: 2, accountHolderAttending: true, attendees: [you('Lee New', '1991-03-03'), guest('Guest2 Test')], guestsOver18Confirmed: true }],
    agreed: { terms: true, safety: true, eventWaiver: true },
  })

  /** Pays an order of Lee's and settles it (paid, so his next order meets no Q10), answering its id. */
  async function paidOrder(answer: WebsiteOrderOutput): Promise<string> {
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, LEE.auth)).body.data?.status).toBe('paid')
    return answer.orderId
  }

  it("renamed in another tab after this page was opened (it sends the old name): Lee's own place on the session and at the event takes his record's name; his guests keep theirs; paid as usual", async () => {
    const orderId = await paidOrder(await leeNamed('Leonard', 'New', async () => placed(leesPlaces(await ownSession(20)), LEE.auth)))
    expect(await placesOn(orderId)).toEqual([
      { kind: 'account_holder', name: 'Leonard New' },
      { kind: 'account_holder', name: 'Leonard New' },
      { kind: 'additional_guest', name: 'Guest1 Test' },
      { kind: 'guest', name: 'Guest2 Test' },
    ])
  })

  it('Lee not attending: every place is a guest\'s, named as sent; a record with no name leaves his own place as the page named it', async () => {
    const away = await paidOrder(
      await leeNamed('Leonard', 'New', async () =>
        placed({ bookings: [booking(await ownSession(21), 2, { accountHolderAttending: false, guests: [guest('Hal Away'), guest('Ida Away')], guestsOver18Confirmed: true })] }, LEE.auth)
      )
    )
    const unnamed = await paidOrder(await leeNamed(' ', ' ', async () => placed({ bookings: [booking(await ownSession(22), 1, { guests: [you('Lee New', '1991-03-03')] })] }, LEE.auth)))
    expect([await placesOn(away), await placesOn(unnamed)]).toEqual([
      [
        { kind: 'additional_guest', name: 'Hal Away' },
        { kind: 'additional_guest', name: 'Ida Away' },
      ],
      [{ kind: 'account_holder', name: 'Lee New' }],
    ])
  })
})

describe("W93d (WQ231): a physical gift card takes only its type's amounts on sale (the seed's: £60; Other from £10 to £200)", () => {
  // Gia: signed in, nothing held, no order of hers waiting on a payment (so no Q10 here).
  const GIA = { auth: '33000000-0000-4000-8000-00000000c108', id: '10000000-0000-4000-8000-00000000c108' }
  const PHYSICAL_ONLY = "This amount isn't available for a physical gift card. Choose one of the amounts on the gift card page."
  const card = (format: 'digital' | 'physical', amount: string, lineId: string) => ({ lineId, giftCard: 'gift-card', format, amount, recipient: null })
  const address = { firstName: 'Pat', lastName: 'Posted', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 8AA' }
  /** What an order writes, and how often Stripe has been asked: the same before and after a refusal. */
  const written = async () => [
    await count('SELECT id FROM orders'),
    await count('SELECT id FROM order_line_items'),
    await count('SELECT id FROM gift_cards'),
    await count('SELECT id FROM customers'),
    stripe.calls.length,
  ]
  const refusal = (answer: Answer<WebsiteOrderOutput>) => [answer.status, answer.body.error?.code, answer.body.error?.details?.reason, answer.body.error?.details?.line, answer.body.error?.message]

  beforeAll(async () => {
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${GIA.auth}'); SET ROLE paddock_worker;`)
    await insert(db, 'customers', { id: GIA.id, first_name: 'Gia', last_name: 'Card', email: 'gia@example.test', auth_user_id: GIA.auth })
    await db.query("UPDATE gift_card_types SET sanity_gift_card_type_id = 'gift-card' WHERE id = $1", [ID.giftCardType])
  })

  it("another amount: the order is refused on that line, in the bag's words, with nothing written and Stripe not asked (signed in, to collect; a guest, posted; beside a line that can be sold)", async () => {
    expect(BAG_WORDS.amount_not_allowed.physical_gift_card).toBe(PHYSICAL_ONLY)
    const before = await written()
    // The figures as a page opened before the rule showed them (£25, and £50 with the digital card): never reached.
    const collected = await pay({ giftCards: [card('physical', '25', 'g-p')], delivery: { method: 'collect' } }, GIA.auth, { confirmed: { amountDue: '25.00', toPay: '25.00' } })
    expect(refusal(collected)).toEqual([409, 'CONFLICT', 'line_unavailable', { kind: 'gift_card', index: 0 }, PHYSICAL_ONLY])
    const posted = await pay(
      { giftCards: [card('physical', '25', 'g-p')], delivery: { method: 'deliver', address }, buyer: { firstName: 'Pat', lastName: 'Posted' }, contact: { email: 'pat.posted@example.test' } },
      null,
      { confirmed: { amountDue: '25.00', toPay: '25.00' } }
    )
    expect(refusal(posted)).toEqual([409, 'CONFLICT', 'line_unavailable', { kind: 'gift_card', index: 0 }, PHYSICAL_ONLY])
    // Beside a digital card of the same amount (which can be sold): the whole order is refused, naming the physical one.
    const beside = await pay({ giftCards: [card('digital', '25', 'g-d'), card('physical', '25', 'g-p')], delivery: { method: 'collect' } }, GIA.auth, { confirmed: { amountDue: '50.00', toPay: '50.00' } })
    expect(refusal(beside)).toEqual([409, 'CONFLICT', 'line_unavailable', { kind: 'gift_card', index: 1 }, PHYSICAL_ONLY])
    expect(await written()).toEqual(before)
    expect(await count("SELECT 1 FROM customers WHERE email = 'pat.posted@example.test'")).toBe(0)
  })

  it('an amount on sale is still sold as a physical card, and a digital card still takes another amount (WQ63): one order, paid, a card to collect and one by email', async () => {
    const answer = await placed({ giftCards: [card('physical', '60.00', 'g-p'), card('digital', '25', 'g-d')], delivery: { method: 'collect' } }, GIA.auth)
    expect([answer.status, answer.payment?.amount]).toEqual(['pending_payment', '85.00'])
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string)
    expect((await settle(answer.orderId, GIA.auth)).body.data?.status).toBe('paid')
    const cards = await db.query(
      'SELECT g.fulfillment_method, g.original_value::text AS value FROM gift_cards g JOIN order_line_items l ON l.gift_card_id = g.id WHERE l.order_id = $1 ORDER BY g.original_value',
      [answer.orderId]
    )
    expect(cards).toEqual([
      { fulfillment_method: 'digital', value: '25.00' },
      { fulfillment_method: 'pickup', value: '60.00' },
    ])
  })
})

// W92lmn2 (the W92lmn review's S1 and O1): T1 writes a bought pass, and a bought membership the order draws on, before it
// is paid for, so everything that reads only `active` counted it: free add-ons, member prices, store credit back, a second
// order covered by it. Then the declined order couldn't be undone, as something else named it. Each test has a customer of
// its own, so one that fails leaves nothing held for the next.
describe('W92lmn2: an order still being paid for holds the membership or pass it is buying', () => {
  const HERD = '10000000-0000-4000-8000-0000000089b0'
  const PEAK = ['10000000-0000-4000-8000-000000008a01', '10000000-0000-4000-8000-000000008a02'] as const
  const STILL_PAYING = ['CONFLICT', 'order_still_processing', WEBSITE_WORDS.order_still_processing]
  const STILL_PROCESSING = ['CONFLICT', 'order_still_processing', ORDER_STILL_PROCESSING_MESSAGE]
  const agreed = { terms: true, safety: true }
  const TWO_TOWELS = [{ addOn: 'towel', quantity: 2 }]
  const person = (n: number, first: string) => ({ auth: `33000000-0000-4000-8000-00000000c20${n}`, id: `10000000-0000-4000-8000-00000000c20${n}`, first, name: `${first} New` })
  type Person = ReturnType<typeof person>
  const ANN = person(1, 'Ann')
  const BEN = person(2, 'Ben')
  const CAT = person(3, 'Cat')
  const DAN = person(4, 'Dan')
  const EVE = person(5, 'Eve')
  const FAY = person(6, 'Fay')
  const GUS = person(7, 'Gus')
  const HAL = person(8, 'Hal')
  const IVY = person(9, 'Ivy')
  const JOY = person(0, 'Joy')

  beforeAll(async () => {
    const people = [ANN, BEN, CAT, DAN, EVE, FAY, GUS, HAL, IVY, JOY]
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ${people.map((one) => `('${one.auth}')`).join(', ')}; SET ROLE paddock_worker;`)
    for (const one of people) {
      await insert(db, 'customers', { id: one.id, first_name: one.first, last_name: 'New', email: `${one.first.toLowerCase()}.new@example.test`, auth_user_id: one.auth })
    }
    await insert(db, 'membership_plans', {
      id: HERD,
      name: 'Core Herd',
      level: 'core',
      sessions_included: 4,
      addons_included: 2,
      price_monthly: '45.00',
      price_yearly: '450.00',
      stripe_product_id: 'prod_herd2',
      stripe_price_id: 'price_herd2_monthly',
      stripe_price_id_yearly: 'price_herd2_yearly',
      sanity_plan_id: 'herd-plan-2',
    })
    stripe.addPrice('price_herd2_monthly', 4500, 'month')
    stripe.addPrice('price_herd2_yearly', 45000, 'year')
    // Peak: £25.50, and £21.68 (15% less) for a Core member's own place.
    for (const [id, date] of [
      [PEAK[0], '2026-12-20'],
      [PEAK[1], '2026-12-21'],
    ] as const) {
      await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.peakBand, start_time: `${date} 18:00:00+00`, end_time: `${date} 19:00:00+00` })
    }
  })

  // --- The customer's own presses, through their routes

  /** The person's own place at a session. */
  const at = (who: Person, session: string, extra: Record<string, unknown> = {}) => booking(session, 1, { guests: [you(who.name)], ...extra })
  const quoteAdds = (who: Person, bookingId: string) =>
    postChange<BookingAddOnsQuote>(addOnsQuoteRoute, `/api/v1/customer/bookings/${bookingId}/addons/quote`, { bookingId }, { addOns: TWO_TOWELS, pay: ON_A_CARD }, { as: who.auth })
  const sendAdds = (who: Person, bookingId: string, quoted: BookingAddOnsQuote) =>
    postChange<BookingChangeOutput>(addOnsRoute, `/api/v1/customer/bookings/${bookingId}/addons`, { bookingId }, { addOns: TWO_TOWELS, credits: quoted.credits, pay: payingAs(quoted) }, { as: who.auth, key: crypto.randomUUID() })
  const quoteMove = (who: Person, bookingId: string) =>
    postChange<BookingMoveQuote>(moveQuoteRoute, `/api/v1/customer/bookings/${bookingId}/move/quote`, { bookingId }, { session: PEAK[1], pay: ON_A_CARD }, { as: who.auth })
  const sendMove = (who: Person, bookingId: string, quoted: BookingMoveQuote) =>
    postChange<BookingChangeOutput>(
      moveRoute,
      `/api/v1/customer/bookings/${bookingId}/move`,
      { bookingId },
      { session: PEAK[1], storeCreditBack: quoted.storeCreditBack, credit: quoted.credit, pay: payingAs(quoted) },
      { as: who.auth, key: crypto.randomUUID() }
    )
  const quoteGuest = (who: Person, bookingId: string) =>
    postChange<BookingGuestQuote>(guestQuoteRoute, `/api/v1/customer/bookings/${bookingId}/guests/quote`, { bookingId }, { pay: ON_A_CARD }, { as: who.auth })
  const sendGuest = (who: Person, bookingId: string, quoted: BookingGuestQuote) =>
    postChange<BookingChangeOutput>(
      guestPressRoute,
      `/api/v1/customer/bookings/${bookingId}/guests`,
      { bookingId },
      { name: 'Gil Guest', email: 'gil@example.test', over18: true, pay: payingAs(quoted) },
      { as: who.auth, key: crypto.randomUUID() }
    )
  const told = (answer: ChangeAnswer<unknown>) => {
    const said = refusalOf(answer)
    return [said.code, said.reason, said.message]
  }
  const figuresOf = (answer: ChangeAnswer<BookingAddOnsQuote>) => [answer.body.data?.credits, answer.body.data?.pay.toPay]

  /** An order placed and paid for by card; its booking. */
  async function paid(body: Record<string, unknown>, as: string): Promise<string> {
    const order = await placed({ agreed, ...body }, as)
    stripe.confirmCardPayment(order.payment?.paymentIntentId as string)
    expect((await settle(order.orderId, as)).body.data?.status).toBe('paid')
    return bookingOf(order.orderId)
  }
  /** The card declined, and the page asking how it ended: the order is put back whole, what it was buying with it. */
  async function declined(order: WebsiteOrderOutput, who: Pick<Person, 'auth' | 'id'>): Promise<void> {
    const unpaid = (table: 'customer_memberships' | 'customer_session_passes') =>
      count(`SELECT 1 FROM ${table} t JOIN order_line_items l ON l.id = t.order_line_item_id WHERE t.customer_id = $1 AND l.order_id = $2`, [who.id, order.orderId])
    stripe.declineCardPayment(order.payment?.paymentIntentId as string)
    expect((await settle(order.orderId, who.auth)).body.data?.status).toBe('not_paid')
    expect(await orderOf(order.orderId)).toBeUndefined()
    expect([await unpaid('customer_memberships'), await unpaid('customer_session_passes')]).toEqual([0, 0])
  }
  /** A yearly Herd membership (£450) with a session on it, left at the card: written `active`, with 4 session credits and 2 add-on credits. */
  const heldMembership = (who: Person, session: string) =>
    placed({ bookings: [at(who, session)], membership: { membershipPlan: 'herd-plan-2', billing: 'yearly' }, buyer: { dateOfBirth: '1990-01-01' }, agreed: { ...agreed, membership: true } }, who.auth)
  const membershipOf = async (who: Person): Promise<string> => (await db.query<{ id: string }>('SELECT id FROM customer_memberships WHERE customer_id = $1', [who.id]))[0]?.id as string

  // --- The desk's presses, as its rules are called

  const desk = () => ({ actor: { type: 'staff' as const, id: ID.staff }, requestId: crypto.randomUUID() })
  const deskAdds = () => ({ ...desk(), canManagePricing: true, switchValue: BOOKING_KINDS_ON })
  const deskMoves = () => ({ ...desk(), canIssueRefunds: true })
  /** What a press at the desk was refused with (its code, its reason and the words staff see), or `done`. */
  async function toldAtTheDesk(press: () => Promise<unknown>): Promise<unknown> {
    try {
      await press()
      return 'done'
    } catch (err) {
      if (err instanceof ApiError) return [err.code, (err.details as { reason?: string } | undefined)?.reason, err.message]
      throw err
    }
  }
  /** A New Order for one at a session: on the membership's credit, or paid in cash. */
  const deskOrder = (who: Person, sessionId: string, pay: { membershipId: string } | { cash: number }): PlaceOrderInput => ({
    customerId: who.id,
    booking: {
      sessionId,
      guests: [{ name: who.name, email: `${who.first.toLowerCase()}.new@example.test`, dateOfBirth: '1990-01-01' }],
      ...('cash' in pay ? { redemptionSource: 'paid' as const } : { redemptionSource: 'membership_credit' as const, membershipId: pay.membershipId }),
    },
    ...('cash' in pay ? { payment: { method: 'cash' as const }, confirmed: { toCollect: pay.cash } } : { payment: {} }),
  })

  it('S1: their changes are refused, at the price and at the press, with nothing written; declined, the order is undone and the prices are as they were', async () => {
    const own = await paid({ bookings: [at(ANN, day(1))] }, ANN.auth)
    const peak = await paid({ bookings: [at(ANN, PEAK[0])] }, ANN.auth)
    const another = await paid({ bookings: [at(JOY, day(1))] }, JOY.auth)
    const adds = await quoteAdds(ANN, own)
    const move = await quoteMove(ANN, peak)
    const bring = await quoteGuest(ANN, own)
    expect([figuresOf(adds), move.body.data?.storeCreditBack, bring.body.data?.pay.toPay]).toEqual([[0, '10.00'], '0.00', '20.00'])

    const order = await heldMembership(ANN, day(2))
    expect(told(await quoteAdds(ANN, own))).toEqual(STILL_PAYING)
    expect(told(await quoteMove(ANN, peak))).toEqual(STILL_PAYING)
    expect(told(await quoteGuest(ANN, own))).toEqual(STILL_PAYING)
    // Pages opened before the checkout was started, with the figures they showed.
    expect(told(await sendAdds(ANN, own, adds.body.data as BookingAddOnsQuote))).toEqual(STILL_PAYING)
    expect(told(await sendMove(ANN, peak, move.body.data as BookingMoveQuote))).toEqual(STILL_PAYING)
    expect(told(await sendGuest(ANN, own, bring.body.data as BookingGuestQuote))).toEqual(STILL_PAYING)
    // Nobody else's change waits for her order. Hers do however old it is: it is only over once it is paid for or undone.
    expect(figuresOf(await quoteAdds(JOY, another))).toEqual([0, '10.00'])
    await db.query("UPDATE orders SET created_at = created_at - interval '3 hours' WHERE id = $1", [order.orderId])
    expect(told(await quoteAdds(ANN, own))).toEqual(STILL_PAYING)
    expect(await count('SELECT 1 FROM addon_order_lines WHERE booking_id = $1', [own])).toBe(0)
    expect(await count('SELECT 1 FROM pending_reader_payments WHERE record_id = $1 OR record_id = $2', [own, peak])).toBe(0)

    await declined(order, ANN)
    expect([figuresOf(await quoteAdds(ANN, own)), (await quoteMove(ANN, peak)).body.data?.storeCreditBack]).toEqual([[0, '10.00'], '0.00'])
  })

  it('S1: a Payment needed booking of theirs can still be paid for meanwhile, at the price kept on their place; declined, the order is still undone', async () => {
    const own = await paid({ bookings: [at(IVY, day(11))] }, IVY.auth)
    // As the lapse sweep leaves one: on the credit of a membership that has ended, waiting to be paid for.
    await db.query("UPDATE bookings SET status = 'payment_needed', redemption_source = 'membership_credit', price_paid = 0, payment_due_by = now() + interval '2 days' WHERE id = $1", [own])
    const order = await heldMembership(IVY, day(12))
    const quoted = await postChange<BookingSettleQuote>(settleChangeQuoteRoute, `/api/v1/customer/bookings/${own}/settle/quote`, { bookingId: own }, { pay: ON_A_CARD }, { as: IVY.auth })
    expect([quoted.body.data?.price, quoted.body.data?.pay.toPay]).toEqual(['20.00', '20.00'])
    const payment = paymentOf(
      await postChange<BookingChangeOutput>(settleChangeRoute, `/api/v1/customer/bookings/${own}/settle`, { bookingId: own }, { pay: payingAs(quoted.body.data as BookingSettleQuote) }, { as: IVY.auth, key: crypto.randomUUID() })
    )
    stripe.confirmCardPayment(payment.paymentIntentId)
    expect((await finishPayment(payment.pendingId, IVY.auth)).body.data?.status).toBe('paid')
    expect(await db.query('SELECT status, redemption_source, price_paid::text AS price FROM bookings WHERE id = $1', [own])).toEqual([{ status: 'confirmed', redemption_source: 'paid', price: '20.00' }])
    await declined(order, IVY)
  })

  it('O1: a second order its credits would cover (£0.00) is refused at Pay, with nothing written; declined, the first is undone', async () => {
    const order = await heldMembership(BEN, day(3))
    const second = { bookings: [at(BEN, day(4), { addOns: TWO_TOWELS }), at(BEN, day(5))] }
    expect((await quote(second, BEN.auth)).checkout?.toPay).toBe('0.00')
    const answer = await pay(second, BEN.auth)
    expect([answer.status, answer.body.error?.details?.reason, answer.body.error?.message]).toEqual([409, 'order_still_processing', WEBSITE_WORDS.order_still_processing])
    expect(await count('SELECT 1 FROM orders WHERE customer_id = $1', [BEN.id])).toBe(1)
    await declined(order, BEN)
  })

  it('O1: the same on an unpaid pass; and their changes are refused while it is unpaid; paid for, it covers that second order', async () => {
    const own = await paid({ bookings: [at(CAT, day(9))] }, CAT.auth)
    const withAPass = { bookings: [at(CAT, day(6))], sessionPass: { sessionPass: 'five-pass' }, buyer: { dateOfBirth: '1990-01-01' }, agreed }
    const order = await placed(withAPass, CAT.auth)
    const second = { bookings: [at(CAT, day(7)), at(CAT, day(8))] }
    expect((await quote(second, CAT.auth)).checkout?.toPay).toBe('0.00')
    const answer = await pay(second, CAT.auth)
    expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'order_still_processing'])
    expect(await count("SELECT 1 FROM orders WHERE customer_id = $1 AND payment_status = 'pending'", [CAT.id])).toBe(1)
    expect(told(await quoteAdds(CAT, own))).toEqual(STILL_PAYING)
    await declined(order, CAT)
    expect(figuresOf(await quoteAdds(CAT, own))).toEqual([0, '10.00'])

    await paid(withAPass, CAT.auth)
    expect((await pay(second, CAT.auth)).body.data?.status).toBe('paid')
    expect(await db.query('SELECT sessions_remaining AS left FROM customer_session_passes WHERE customer_id = $1', [CAT.id])).toEqual([{ left: 2 }])
    expect(figuresOf(await quoteAdds(CAT, own))).toEqual([0, '10.00'])
  })

  it('an unpaid order that buys neither stops no change, and no order on credits already paid for', async () => {
    const own = await paid({ bookings: [at(DAN, day(9))] }, DAN.auth)
    const ordinary = await placed({ bookings: [at(DAN, day(10))], agreed }, DAN.auth)
    expect(figuresOf(await quoteAdds(DAN, own))).toEqual([0, '10.00'])
    expect(await toldAtTheDesk(() => placeOrder(db, deskOrder(DAN, PEAK[0], { cash: 25.5 }), desk()))).toBe('done')
    await declined(ordinary, DAN)
    // Mo's membership was paid for long ago: a guest to pay for is held, and a session on Mo's credits is still placed.
    const withGuest = await placed({ bookings: [booking(day(11), 2, { guests: [you('Mo Member'), guest('Guest Test')] })], agreed }, MO)
    expect(withGuest.status).toBe('pending_payment')
    const covered = await placed({ bookings: [booking(day(12), 1, { guests: [you('Mo Member')] })], agreed }, MO)
    expect(covered.status).toBe('paid')
    await declined(withGuest, { auth: MO, id: ID.member })
  })

  it('paid for, the membership is theirs: the same change uses its credits, and so does the desk', async () => {
    const own = await paid({ bookings: [at(EVE, day(13))] }, EVE.auth)
    const order = await heldMembership(EVE, day(14))
    stripe.confirmCardPayment(order.payment?.paymentIntentId as string)
    expect((await settle(order.orderId, EVE.auth)).body.data?.status).toBe('paid')
    const adds = await quoteAdds(EVE, own)
    expect(figuresOf(adds)).toEqual([2, '0.00'])
    expect((await sendAdds(EVE, own, adds.body.data as BookingAddOnsQuote)).body.data).toEqual({ bookingId: own, payment: null })
    const theirs = await membershipOf(EVE)
    expect(await toldAtTheDesk(() => placeOrder(db, deskOrder(EVE, day(15), { membershipId: theirs }), desk()))).toBe('done')
  })

  it('the desk, New Order: refused meanwhile in the words staff know, on its credit or in cash at its price; declined, the order is undone and the price is the ordinary one', async () => {
    const order = await heldMembership(FAY, day(16))
    const held = await membershipOf(FAY)
    const refused = ['VALIDATION', 'order_still_processing', ORDER_STILL_PROCESSING_MESSAGE]
    expect(await toldAtTheDesk(() => placeOrder(db, deskOrder(FAY, day(17), { membershipId: held }), desk()))).toEqual(refused)
    expect(await toldAtTheDesk(() => placeOrder(db, deskOrder(FAY, PEAK[0], { cash: 21.68 }), desk()))).toEqual(refused)
    expect(await count('SELECT 1 FROM orders WHERE customer_id = $1', [FAY.id])).toBe(1)
    await declined(order, FAY)
    expect(await toldAtTheDesk(() => placeOrder(db, deskOrder(FAY, PEAK[0], { cash: 25.5 }), desk()))).toBe('done')
  })

  it("the desk, a booking they have: no add-ons on its credits or at its price, and no move, meanwhile; a guest on their own, whose price never looks at it, is still added", async () => {
    const own = await paid({ bookings: [at(GUS, day(18))] }, GUS.auth)
    const peak = await paid({ bookings: [at(GUS, PEAK[0])] }, GUS.auth)
    const robe = { addons: [{ addonId: ID.robe, quantity: 1, redemptionSource: 'paid' as const }] }
    const robeQuote = async () => (await addGuestToBooking(db, own, robe, deskAdds())).priceImpact?.amountDue
    expect(await robeQuote()).toBe(10)

    const order = await heldMembership(GUS, day(19))
    const onItsCredits = { addons: [{ addonId: ID.addon, quantity: 2, redemptionSource: 'membership_credit' as const, membershipId: await membershipOf(GUS) }] }
    const atItsPrice = { ...robe, payment: { method: 'cash' as const }, figures: { amountDue: 8, toCollect: 8 } }
    for (const input of [robe, onItsCredits, atItsPrice]) expect(await toldAtTheDesk(() => addGuestToBooking(db, own, input, deskAdds()))).toEqual(STILL_PROCESSING)
    expect(await count('SELECT 1 FROM addon_order_lines WHERE booking_id = $1', [own])).toBe(0)
    const theirGuest = { guestName: 'Gil Guest', guestsOver18Confirmed: true, payment: { method: 'cash' as const }, figures: { amountDue: 20, toCollect: 20 } }
    expect((await addGuestToBooking(db, own, theirGuest, deskAdds())).added).toBe(true)

    // The dialog's price says why it can't be pressed; a press from a dialog opened before is refused the same.
    expect((await moveBooking(db, peak, { newSessionId: PEAK[1] }, deskMoves())).quote?.blocked).toEqual({ reason: 'order_still_processing', message: ORDER_STILL_PROCESSING_MESSAGE })
    for (const figures of [{ amountDue: 0 }, { amountDue: -3.82 }]) {
      expect(await toldAtTheDesk(() => moveBooking(db, peak, { newSessionId: PEAK[1], confirmed: true, figures, refundMethod: 'credit' }, deskMoves()))).toEqual(STILL_PROCESSING)
    }

    await declined(order, GUS)
    expect(await robeQuote()).toBe(10)
    expect((await moveBooking(db, peak, { newSessionId: PEAK[1] }, deskMoves())).quote).toMatchObject({ blocked: null, priceImpact: { amountDue: 0 } })
    expect(await toldAtTheDesk(() => moveBooking(db, peak, { newSessionId: PEAK[1], confirmed: true, figures: { amountDue: 0 } }, deskMoves()))).toBe('done')
  })

  it("the same while the desk's own reader takes the payment: their order and their change wait for it", async () => {
    const own = await paid({ bookings: [at(HAL, day(20))] }, HAL.auth)
    const selling: PlaceOrderInput = {
      customerId: HAL.id,
      membershipPlanId: HERD,
      membershipBillingFrequency: 'yearly',
      booking: { sessionId: day(21), guests: [{ name: HAL.name, email: 'hal.new@example.test', dateOfBirth: '1990-01-01' }], redemptionSource: 'buy_new_membership' },
      payment: { method: 'reader', readerSaveCard: true },
      confirmed: { toCollect: 450 },
    }
    expect((await placeOrder(db, selling, { ...desk(), stripe: () => stripe })).status).toBe('pending_reader')
    expect((await pay({ bookings: [at(HAL, day(22))] }, HAL.auth)).body.error?.details?.reason).toBe('order_still_processing')
    expect(told(await quoteAdds(HAL, own))).toEqual(STILL_PAYING)
  })
})

// W92z2 (the W92z audit's M-settle): the signed-in customer's settle of an order that is gone. Its answer came from the
// order's audit rows by its id alone, before any check of whose it was: another customer's undone order was told in its
// owner's words, and an id that never existed got 200 "nothing has been charged" where another customer's order that
// still exists gets 404. Each test has customers of its own.
describe('W92z2 (M-settle): an order that is gone tells only its own customer how it ended', () => {
  const person = (n: number, first: string) => ({ auth: `33000000-0000-4000-8000-00000000c30${n}`, id: `10000000-0000-4000-8000-00000000c30${n}`, first, name: `${first} Gone` })
  const UNA = person(1, 'Una')
  const VIC = person(2, 'Vic')
  const WES = person(3, 'Wes')
  const XAN = person(4, 'Xan')
  const NOT_FOUND = [404, 'NOT_FOUND', SETTLE_WORDS.not_found]
  const agreedAll = { terms: true, safety: true, membership: true }
  const monthlyCore = { membershipPlan: 'core-plan', billing: 'monthly' as const }

  beforeAll(async () => {
    const people = [UNA, VIC, WES, XAN]
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ${people.map((one) => `('${one.auth}')`).join(', ')}; SET ROLE paddock_worker;`)
    for (const one of people) {
      await insert(db, 'customers', { id: one.id, first_name: one.first, last_name: 'Gone', email: `${one.first.toLowerCase()}.gone@example.test`, auth_user_id: one.auth })
    }
  })

  /** What the customer's settle route answers: its status with the answer, or with the refusal's code and words. */
  const told = async (orderId: string, as: string) => {
    const answer = await settle(orderId, as)
    return answer.body.ok ? [answer.status, answer.body.data] : [answer.status, answer.body.error?.code, answer.body.error?.message]
  }
  const ended = (orderId: string, message: string) => [200, { orderId, status: 'not_paid', message }]
  /** What a settle that is refused must leave as it was: every audit row, and what Stripe has been asked. */
  const touched = async () => [await count('SELECT id FROM audit_log'), stripe.calls.length]

  it("undone with nothing taken, then its payment landing late: its owner hears each ending; another customer's settle of it and a made-up id are both not found, in the same words, with nothing written and Stripe not asked", async () => {
    const start = new Date(Date.UTC(2027, 0, 5, 10))
    const session = await insert(db, 'sessions', { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    const order = await placed({ bookings: [booking(session, 1, { guests: [you(UNA.name)] })] }, UNA.auth)
    const intent = order.payment?.paymentIntentId as string
    const madeUp = crypto.randomUUID()
    // While it exists (still being paid for): another customer's settle is not found, as it always was.
    expect(await told(order.orderId, VIC.auth)).toEqual(NOT_FOUND)
    // Undone with its intent still open (as only a fault could leave it): gone, and nothing was taken.
    await undoOrder(db, order.orderId, { actor: { type: 'system', id: null }, requestId: 'w92z2-undone', why: 'A test: undone with its intent open.' })
    expect(await orderOf(order.orderId)).toBeUndefined()
    expect(await told(order.orderId, UNA.auth)).toEqual(ended(order.orderId, SETTLE_WORDS.not_paid))
    // Three rows that make the made-up id no order of Vic's, each missing one thing only: another action of his on it,
    // another kind of record, and an `order.create` written at the desk by a member of staff whose id is his.
    await insert(db, 'audit_log', { actor_type: 'customer', actor_id: VIC.id, action: 'order.paid', entity_type: 'order', entity_id: madeUp })
    await insert(db, 'audit_log', { actor_type: 'customer', actor_id: VIC.id, action: 'order.create', entity_type: 'booking', entity_id: madeUp })
    await insert(db, 'audit_log', { actor_type: 'staff', actor_id: VIC.id, action: 'order.create', entity_type: 'order', entity_id: madeUp })
    const before = await touched()
    expect(await told(order.orderId, VIC.auth)).toEqual(NOT_FOUND)
    expect(await told(madeUp, VIC.auth)).toEqual(NOT_FOUND)
    expect(await told(madeUp, UNA.auth)).toEqual(NOT_FOUND)
    expect(await touched()).toEqual(before)
    // Then the payment goes through, and Stripe's notice records it for the late refund (as the webhook's route settles).
    stripe.confirmCardPayment(intent)
    expect(await settleWebsiteOrder(db, stripe, order.orderId, { actor: { type: 'system', id: null }, requestId: 'w92z2-notice', caller: 'webhook', paymentIntentId: intent })).toMatchObject({
      status: 'not_paid',
      reason: 'charged_without_order',
    })
    expect(await told(order.orderId, UNA.auth)).toEqual(ended(order.orderId, SETTLE_WORDS.refunding))
    const after = await touched()
    expect(await told(order.orderId, VIC.auth)).toEqual(NOT_FOUND)
    expect(await touched()).toEqual(after)
  })

  it('a membership that could not be set up (refunded, or with only its card saved): asked again once the order is gone, each is told to its owner alone', async () => {
    // Refunded: the card paid but Stripe didn't keep it for the renewals, so the press that found that refunded it and
    // undid the order.
    const refunded = await placed({ membership: monthlyCore, buyer: { dateOfBirth: '1990-01-01' }, agreed: agreedAll }, WES.auth)
    stripe.confirmCardPayment(refunded.payment?.paymentIntentId as string, { attached: false })
    expect(await told(refunded.orderId, WES.auth)).toEqual(ended(refunded.orderId, SETTLE_WORDS.membership_refunded))
    expect(await orderOf(refunded.orderId)).toBeUndefined()
    // The page kept its id and asks again: the same words to its owner, not found to anyone else.
    expect(await told(refunded.orderId, WES.auth)).toEqual(ended(refunded.orderId, SETTLE_WORDS.membership_refunded))
    expect(await told(refunded.orderId, XAN.auth)).toEqual(NOT_FOUND)
    // Nothing to pay today (a gift card covers it), its card saved, the plan's Stripe price archived before settle.
    await db.query("INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-W92Z2040', 'monetary', '40.00', '40.00', 'customer_purchase', '2030-01-01')")
    const saved = await placed({ membership: monthlyCore, codes: ['PWC-W92Z2040'], buyer: { dateOfBirth: '1990-01-01' }, agreed: agreedAll }, XAN.auth)
    expect(saved.payment?.kind).toBe('setup')
    stripe.confirmCardSetup(saved.payment?.setupIntentId as string)
    stripe.addPrice('price_seed_monthly', 4000, 'month', 'gbp', false)
    try {
      expect(await told(saved.orderId, XAN.auth)).toEqual(ended(saved.orderId, SETTLE_WORDS.membership_not_set_up))
    } finally {
      stripe.addPrice('price_seed_monthly', 4000, 'month')
    }
    expect(await orderOf(saved.orderId)).toBeUndefined()
    expect(await told(saved.orderId, XAN.auth)).toEqual(ended(saved.orderId, SETTLE_WORDS.membership_not_set_up))
    expect(await told(saved.orderId, WES.auth)).toEqual(NOT_FOUND)
  })
})
