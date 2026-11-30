import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type { BagQuoteOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails, WebsiteSettleOutput } from '@/contracts'
import { POST as customerOrderRoute } from '@/app/api/v1/customer/orders/route'
import { POST as customerSettleRoute } from '@/app/api/v1/customer/orders/[orderId]/settle/route'
import { POST as customerQuoteRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as emailRoute } from '@/app/api/v1/shop/checkout/email/route'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { dispatchStripeEvent, type RpcClient } from '@/app/api/stripe/webhook/dispatch'
import type { Db } from '@/server/db'
import { redactForLog } from '@/server/http/log'
import { signLinkToken } from '@/server/http/link-token'
import { getBookingDetail } from '@/server/rules/bookings/admin'
import { setStatus } from '@/server/rules/bookings/edits'
import { WEBSITE_PAYMENT_OPEN_MESSAGE } from '@/server/rules/bookings/failure-messages'
import { CUSTOMER_CANCEL_WORDS } from '@/server/rules/customer/cancel-words'
import { quoteCustomerBookingCancel } from '@/server/rules/customer/cancels'
import { insert } from '@/server/rules/testing/database'
import { ID, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { closeStuckItem } from './close-stuck'
import { reconcile } from './reconcile'
import { stuckList, WEBSITE_STUCK_NOTE } from './stuck-list'
import { undoOrder } from './undo-order'
import { settleWebsiteOrder } from './website-settle'
import { SETTLE_WORDS, WEBSITE_WORDS } from './website-words'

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
}))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => (gates.codes ? { allow: gates.codes } : null), checkoutAllowed: async () => gates.allowed }))
vi.mock('@/server/http/turnstile', () => ({
  TURNSTILE_HEADER: 'turnstile-token',
  turnstilePasses: async (request: Request) => gates.turnstile && request.headers.get('turnstile-token') === 'good-token',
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

  it('a membership or a pass in the bag answers NOT_BUILT until W89d, nothing written', async () => {
    const customers = await count('SELECT id FROM customers')
    const membership = await pay({ membership: { membershipPlan: 'core-plan', billing: 'monthly' }, contact: { email: 'm1@example.test' } }, null, { confirmed: { amountDue: '40.00', toPay: '40.00' } })
    expect([membership.status, membership.body.error?.code, membership.body.error?.details?.reason]).toEqual([501, 'NOT_BUILT', 'not_built'])
    const pass = await pay({ sessionPass: { sessionPass: 'five-pass' } }, SAM, { confirmed: { amountDue: '50.00', toPay: '50.00' } })
    expect(pass.body.error?.code).toBe('NOT_BUILT')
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
    stripe.confirmCardPayment(answer.payment?.paymentIntentId as string, { brand: 'mastercard', last4: '5454', paymentMethod: 'pm_kit_new' })
    expect((await settle(answer.orderId, KIT.auth)).body.data?.status).toBe('paid')
    const [kit] = await db.query<Record<string, unknown>>(
      'SELECT saved_payment_method_id, saved_card_last4, saved_card_brand, date_of_birth::text AS dob, phone, marketing_consent FROM customers WHERE id = $1',
      [KIT.id]
    )
    expect(kit).toEqual({ saved_payment_method_id: 'pm_kit_new', saved_card_last4: '5454', saved_card_brand: 'mastercard', dob: '1992-02-02', phone: '07700 900456', marketing_consent: true })
    // Sam's date of birth is held: never written over, and the held one is the one on the seat.
    const sam = await placed({ bookings: [booking(day(11), 1, { guests: [you('Sam Test', '2000-12-12')] })], payWith: 'saved_card' }, SAM)
    stripe.confirmCardPayment(sam.payment?.paymentIntentId as string)
    expect((await settle(sam.orderId, SAM)).body.data?.status).toBe('paid')
    expect((await db.query<{ dob: string }>('SELECT date_of_birth::text AS dob FROM customers WHERE id = $1', [ID.customer]))[0]?.dob).toBe('1990-01-01')
    const [seat] = await db.query<{ dob: string }>(
      'SELECT g.date_of_birth::text AS dob FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1',
      [sam.orderId]
    )
    expect(seat?.dob).toBe('1990-01-01')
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
    const quote = await quoteCustomerBookingCancel(db, await bookingOf(held.orderId), { customerId: LEE.id, authUserId: LEE.auth, email: 'lee@example.test' })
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
