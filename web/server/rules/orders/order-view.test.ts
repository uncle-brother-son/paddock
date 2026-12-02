import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteOutput, OrderViewOutput, WaiverViewOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails, WebsiteSettleOutput } from '@/contracts'
import { GET as customerViewRoute } from '@/app/api/v1/customer/orders/[orderId]/route'
import { POST as customerOrderRoute } from '@/app/api/v1/customer/orders/route'
import { POST as customerSettleRoute } from '@/app/api/v1/customer/orders/[orderId]/settle/route'
import { POST as customerQuoteRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as guestViewRoute } from '@/app/api/v1/shop/orders/[orderId]/view/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { POST as waiverSignRoute } from '@/app/api/v1/shop/waivers/sign/route'
import { POST as waiverViewRoute } from '@/app/api/v1/shop/waivers/view/route'
import type { Db } from '@/server/db'
import { signLinkToken, signWaiverLink } from '@/server/http/link-token'
import { readMe } from '@/server/rules/customer/sign-in'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { ORDER_VIEW_WORDS, WAIVER_WORDS } from './website-words'

// Brief W89e (the W89a plan's W89e row; 6.1 to 6.3, 7, 8, 9.2; L11, L12; WQ103, WQ133, WQ135): the order read the
// confirmation page shows, a guest's waiver page and its Sign, and the account's sections (WQ103), through their routes
// as the website will press them, on W89c's harness (website-order.test.ts: the replay's seed and live schema, its clock
// at 10 Nov 2026 09:00 standing still, the fake Stripe, Turnstile and the Health & Safety version as stand-ins). Each
// test books its own day.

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
const gates = vi.hoisted(() => ({ version: '2026-11-27T10:15:02Z' as string | null, stripe: null as unknown }))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => null, checkoutAllowed: async () => true }))
vi.mock('@/server/http/turnstile', () => ({
  TURNSTILE_HEADER: 'turnstile-token',
  turnstilePasses: async (request: Request) => request.headers.get('turnstile-token') === 'good-token',
}))
vi.mock('@/server/rules/orders/waiver-version', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rules/orders/waiver-version')>()),
  readHealthAndSafetyVersion: async () => gates.version,
}))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => gates.stripe,
}))

const SAM = '33000000-0000-4000-8000-00000000c101'
const MO = '33000000-0000-4000-8000-00000000c102'
const KIT = { auth: '33000000-0000-4000-8000-00000000e103', id: '10000000-0000-4000-8000-00000000e103' }
const LEE = { auth: '33000000-0000-4000-8000-00000000e104', id: '10000000-0000-4000-8000-00000000e104' }
const SECRET = 'w89e-the-link-signing-secret-for-these-tests-only'
const DAY_MS = 86_400_000

let environment: ReplayEnvironment
let db: Db
let stripe: FakeStripe

/** A public session on a day of its own (15 Nov on), 10:00, ten places. */
const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails | { reason: string; message: string } } } }

const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })

function post(path: string, body: unknown, headers: Record<string, string>): Request {
  return new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** What only the order takes (contracts/website-order.ts), left out of the checkout quote's body. */
const ORDER_ONLY = new Set(['agreed', 'confirmed', 'contact', 'payWith', 'saveCard'])

async function quote(body: Record<string, unknown>, as: string | null): Promise<BagQuoteOutput> {
  const bag = Object.fromEntries(Object.entries(body).filter(([key]) => !ORDER_ONLY.has(key)))
  const route = (as ? customerQuoteRoute : publicQuoteRoute) as (request: Request) => Promise<Response>
  const answer = await json<BagQuoteOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/bag-quote`, { mode: 'checkout', ...bag }, as ? { authorization: `Bearer ${as}` } : {})))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as BagQuoteOutput
}

/** Presses Pay (signed in as `as`, or a guest) with the quote's own figures, and expects the order placed. */
async function placed(body: Record<string, unknown>, as: string | null): Promise<WebsiteOrderOutput> {
  const figures = await quote(body, as).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
  const headers: Record<string, string> = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token', ...(as ? { authorization: `Bearer ${as}` } : {}) }
  const route = (as ? customerOrderRoute : guestOrderRoute) as (request: Request) => Promise<Response>
  const answer = await json<WebsiteOrderOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/orders`, { agreed: { terms: true, safety: true }, ...body, confirmed: figures }, headers)))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as WebsiteOrderOutput
}

async function settle(orderId: string, as: string | null, token?: string): Promise<Answer<WebsiteSettleOutput>> {
  const route = (as ? customerSettleRoute : guestSettleRoute) as Route
  return json<WebsiteSettleOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/orders/${orderId}/settle`, as ? {} : { token }, as ? { authorization: `Bearer ${as}` } : {}), { params: Promise.resolve({ orderId }) }))
}

/** Pays an order placed with a card to pay: the customer confirms in the browser, the page settles. */
async function paid(order: WebsiteOrderOutput, as: string | null, card?: { brand: string; last4: string; wallet: string | null }): Promise<void> {
  stripe.confirmCardPayment(order.payment?.paymentIntentId as string, card)
  expect((await settle(order.orderId, as, order.token)).body.data?.status).toBe('paid')
}

/** The confirmation page's read: a guest's with the order's token, the signed-in customer's by their own token. */
async function viewAsGuest(orderId: string, token: string): Promise<Answer<OrderViewOutput>> {
  return json<OrderViewOutput>(await (guestViewRoute as Route)(post(`/api/v1/shop/orders/${orderId}/view`, { token }, {}), { params: Promise.resolve({ orderId }) }))
}
async function viewAsCustomer(orderId: string, as: string): Promise<Answer<OrderViewOutput>> {
  const request = new Request(`https://worker.test/api/v1/customer/orders/${orderId}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } })
  return json<OrderViewOutput>(await (customerViewRoute as Route)(request, { params: Promise.resolve({ orderId }) }))
}

/** A guest's waiver page and its Sign, by their own link. */
async function waiverPage(link: string): Promise<Answer<WaiverViewOutput>> {
  return json<WaiverViewOutput>(await (waiverViewRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/waivers/view', { link }, {})))
}
/**
 * W89f: Sign sends the versions the page read: the Health & Safety page's (the page's own Sanity read: here the one the
 * Worker reads too, unless given) and, for an event with its own waiver, the event's as the page read gave it.
 */
async function signWaiver(link: string, versions: { version?: string; eventVersion?: string | null } = {}): Promise<Answer<WaiverViewOutput>> {
  const eventVersion = 'eventVersion' in versions ? versions.eventVersion : ((await waiverPage(link)).body.data?.waivers?.event?.version ?? undefined)
  const body = { link, agreed: true, version: versions.version ?? gates.version ?? '2026-11-27T10:15:02Z', ...(eventVersion === undefined ? {} : { eventVersion }) }
  return json<WaiverViewOutput>(await (waiverSignRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/waivers/sign', body, {})))
}

const you = (name: string, dateOfBirth = '1990-01-01') => ({ name, dateOfBirth })
const guest = (name: string) => ({ name, email: `${name.split(' ')[0]?.toLowerCase()}@example.test` })
const booking = (session: string, guests: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  lineId: `b-${session.slice(-2)}`,
  session,
  people: guests.length,
  guests,
  guestsOver18Confirmed: guests.length > 1,
  ...extra,
})
const emailFor = (tag: string) => `w89e-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`

/** A guest row on a booking this order made, by name. */
const guestRow = async (orderId: string, name: string): Promise<string> =>
  (
    await db.query<{ id: string }>(
      `SELECT g.id FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1 AND l.item_type = 'booking' AND g.guest_name = $2`,
      [orderId, name]
    )
  )[0]?.id as string
const waiverOf = async (guestId: string) =>
  (await db.query<Record<string, unknown>>('SELECT waiver_accepted, waiver_version, waiver_method, waiver_accepted_at::text AS at FROM booking_guests WHERE id = $1', [guestId]))[0]

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  stripe = new FakeStripe()
  gates.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', 'website_orders,card_moves')
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'), ('${KIT.auth}'), ('${LEE.auth}'); SET ROLE paddock_worker;`)
  await seed(db, stripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  await insert(db, 'customers', { id: KIT.id, first_name: 'Kit', last_name: 'New', email: 'w89e-kit@example.test', auth_user_id: KIT.auth })
  await insert(db, 'customers', { id: LEE.id, first_name: 'Lee', last_name: 'New', email: 'w89e-lee@example.test', auth_user_id: LEE.auth })
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])
  for (let n = 0; n < 16; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-0000000089${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
  await db.query("UPDATE addons SET sanity_addon_id = 'towel' WHERE id = $1", [ID.addon])
  await db.query("UPDATE events SET sanity_event_id = 'full-moon', has_extra_waiver = true, extra_waiver_version = 'ew-2026-11' WHERE id = $1", [ID.event])
  await db.query("UPDATE membership_plans SET sanity_plan_id = 'core-plan' WHERE id = $1", [ID.plan])
  await db.query("UPDATE session_pass_types SET sanity_pass_type_id = 'five-pass' WHERE id = $1", [ID.passType])
  await db.query("UPDATE products SET sanity_product_id = 'mug' WHERE id = $1", [ID.mug])
  await db.query("UPDATE gift_card_types SET sanity_gift_card_type_id = 'gift-card' WHERE id = $1", [ID.giftCardType])
})
afterAll(() => environment.stop())

describe("the order read: a guest's confirmation (W89a plan 6.1, 7; Figma Confirmation \"Guest\")", () => {
  let order: WebsiteOrderOutput
  const address = { firstName: 'Ann', lastName: 'Guestly', line1: '12 Market Street', city: 'Hebden Bridge', postcode: 'hx7 6aa' }

  beforeAll(async () => {
    order = await placed(
      {
        bookings: [booking(day(1), [you('Ann Guestly'), guest('Jim Test')], { addOns: [{ addOn: 'towel', quantity: 1 }] })],
        products: [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }],
        giftCards: [{ lineId: 'g', giftCard: 'gift-card', format: 'digital', amount: '60.00', recipient: { name: 'Sam', email: 'sam@example.test', message: 'Happy birthday' } }],
        delivery: { method: 'deliver', address },
        postageMethod: 'express',
        contact: { email: emailFor('ann') },
      },
      null
    )
    await paid(order, null, { brand: 'visa', last4: '1234', wallet: null })
  })

  it('with its token: confirmed, its number, each booking with its people and their waivers, the items with delivery and the gift card\'s recipient, the totals and the card', async () => {
    const answer = await viewAsGuest(order.orderId, order.token as string)
    expect(answer.status).toBe(200)
    const data = answer.body.data as OrderViewOutput
    expect([data.orderId, data.orderNumber, data.status, data.message]).toEqual([order.orderId, order.orderNumber, 'confirmed', undefined])
    const view = data.order as NonNullable<OrderViewOutput['order']>
    expect(view.payment).toBe('paid')
    expect(view.customer.firstName).toBe('Ann')
    const [only] = view.bookings
    expect([only?.type, only?.people, only?.status, only?.upcoming, only?.minutes, only?.startsAt]).toEqual(['public', 2, 'confirmed', true, 60, '2026-11-16T10:00:00+00:00'])
    expect(only?.seats).toEqual([
      { holder: true, name: 'Ann Guestly', email: null, price: '20.00', paidBy: 'paid', waiverSigned: true },
      { holder: false, name: 'Jim Test', email: 'jim@example.test', price: '20.00', paidBy: 'paid', waiverSigned: false },
    ])
    expect(only?.addons.map((addon) => [addon.sanityAddonId, addon.quantity, addon.credit, addon.removed])).toEqual([['towel', 1, false, false]])
    expect(only?.calendar).toEqual({ uid: `booking-${only?.bookingId}@thepaddockwellness.co.uk`, title: only?.name, startsAt: '2026-11-16T10:00:00+00:00', endsAt: '2026-11-16T11:00:00+00:00' })
    expect(view.products).toEqual([{ name: 'Mug', sanityProductId: 'mug', size: null, quantity: 1, price: '15.00', fulfilled: false, refunded: false }])
    expect(view.giftCards).toEqual([{ amount: '60.00', format: 'digital', recipientName: 'Sam', recipientEmail: 'sam@example.test', withMessage: true, refunded: false }])
    expect(view.delivery).toEqual({ method: 'express', address: { name: 'Ann Guestly', line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'United Kingdom' } })
    // The totals: Postgres's sums; what the card paid is the Worker's own figure the intent took.
    expect(view.totals.postage).toEqual({ method: 'express', amount: '9.95' })
    expect(view.totals.totalPaid).toBe(order.payment?.amount)
    expect([view.totals.discount, view.totals.storeCredit, view.totals.giftCards, view.totals.sessionCredits, view.totals.addOnCredits]).toEqual(['0.00', '0.00', [], 0, 0])
    expect((Number(view.totals.subtotal) + 9.95).toFixed(2)).toBe(view.totals.totalPaid)
    expect(view.card).toEqual({ brand: 'visa', last4: '1234', wallet: null })
    expect([view.memberships, view.passes, view.events]).toEqual([[], [], []])
  })

  it("never a gift card's code (L12), a date of birth, or the record's store credit", async () => {
    const text = JSON.stringify((await viewAsGuest(order.orderId, order.token as string)).body)
    const [card] = await db.query<{ code: string }>("SELECT gc.code FROM gift_cards gc JOIN order_line_items l ON l.gift_card_id = gc.id WHERE l.order_id = $1", [order.orderId])
    expect(card?.code).toBeTruthy()
    expect(text).not.toContain(card?.code as string)
    expect(text).not.toContain('1990-01-01')
    expect(text).not.toMatch(/store_credit_balance|dateOfBirth|date_of_birth/)
  })

  it("another order's token, a changed one, an ended one, or none: not found, the same words as an order that doesn't exist", async () => {
    const other = await placed({ bookings: [booking(day(2), [you('Bea Other')])], contact: { email: emailFor('bea') } }, null)
    const token = order.token as string
    const ended = await signLinkToken('order', order.orderId, 400, SECRET, Date.now() - 401 * DAY_MS)
    const nowhere = crypto.randomUUID()
    for (const [orderId, bad] of [
      [order.orderId, other.token as string],
      [order.orderId, `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`],
      [order.orderId, ended],
      [order.orderId, ''],
      [nowhere, await signLinkToken('order', nowhere, 400, SECRET)],
    ] as const) {
      const answer = await viewAsGuest(orderId, bad)
      expect([answer.status, answer.body.error?.code, answer.body.error?.message, answer.body.data]).toEqual([404, 'NOT_FOUND', ORDER_VIEW_WORDS.not_found, undefined])
    }
  })

  it('a pending order (still being paid) answers "still being confirmed" and nothing of the order', async () => {
    const pending = await placed({ bookings: [booking(day(3), [you('Cy Pending')])], contact: { email: emailFor('cy') } }, null)
    const answer = await viewAsGuest(pending.orderId, pending.token as string)
    expect(answer.body.data).toEqual({ orderId: pending.orderId, orderNumber: pending.orderNumber, status: 'pending', message: ORDER_VIEW_WORDS.pending, order: null })
  })
})

describe('the order read signed in (W89a plan 6.1, 7, 8; Figma Confirmation "Member with new membership")', () => {
  it("a customer reads their own order; another customer's, or one that doesn't exist, is not found in the same words", async () => {
    const mine = await placed({ bookings: [booking(day(4), [you('Sam Test')])], storeCredit: { amount: '5.00' } }, SAM)
    await paid(mine, SAM)
    const answer = await viewAsCustomer(mine.orderId, SAM)
    expect(answer.body.data?.status).toBe('confirmed')
    const totals = answer.body.data?.order?.totals
    expect([totals?.storeCredit, totals?.totalPaid, mine.payment?.amount]).toEqual(['5.00', '15.00', '15.00'])
    // Only this order's own store credit: another order of Sam's that used some changes nothing here.
    const next = await placed({ bookings: [booking(day(13), [you('Sam Test')])], storeCredit: { amount: '3.00' } }, SAM)
    await paid(next, SAM)
    const again = (await viewAsCustomer(mine.orderId, SAM)).body.data?.order?.totals
    expect([again?.storeCredit, again?.totalPaid]).toEqual(['5.00', '15.00'])
    expect((await viewAsCustomer(next.orderId, SAM)).body.data?.order?.totals.storeCredit).toBe('3.00')
    for (const [orderId, as] of [
      [mine.orderId, MO],
      [crypto.randomUUID(), SAM],
    ] as const) {
      const refused = await viewAsCustomer(orderId, as)
      expect([refused.status, refused.body.error?.code, refused.body.error?.message]).toEqual([404, 'NOT_FOUND', ORDER_VIEW_WORDS.not_found])
    }
  })

  it('a membership bought with a booking on its credit: the membership (started, minimum term, price, the card for renewals) and "1 credit"', async () => {
    const order = await placed(
      {
        membership: { membershipPlan: 'core-plan', billing: 'monthly' },
        bookings: [booking(day(5), [you('Kit New', '1992-02-02')])],
        buyer: { firstName: 'Kit', lastName: 'New', dateOfBirth: '1992-02-02' },
        agreed: { terms: true, safety: true, membership: true },
      },
      KIT.auth
    )
    await paid(order, KIT.auth, { brand: 'visa', last4: '4242', wallet: null })
    const view = (await viewAsCustomer(order.orderId, KIT.auth)).body.data?.order as NonNullable<OrderViewOutput['order']>
    const [membership] = view.memberships
    expect([membership?.sanityPlanId, membership?.billing, membership?.status, membership?.minimumTermMonths, membership?.startDate]).toEqual(['core-plan', 'monthly', 'active', 2, '2026-11-10'])
    expect(membership?.renewalCard?.last4).toBe('4242')
    expect(view.bookings[0]?.seats.map((seat) => [seat.holder, seat.paidBy])).toEqual([[true, 'membership_credit']])
    expect(view.totals.sessionCredits).toBe(1)

    // W90b2 (the W90b review's S8): the card for renewals. By the order's link (400 days, and emails get forwarded) it
    // is the order's own card, the one that paid it; signed in, it is the account's saved card as it is today.
    const renewalCard = (read: Answer<OrderViewOutput>) => read.body.data?.order?.memberships[0]?.renewalCard
    const link = await signLinkToken('order', order.orderId, 400, SECRET)
    expect(renewalCard(await viewAsGuest(order.orderId, link))).toEqual({ brand: 'visa', last4: '4242' })
    // Long after, the customer saves another card on their account.
    await db.query("UPDATE customers SET saved_card_brand = 'mastercard', saved_card_last4 = '5454' WHERE id = $1", [KIT.id])
    expect(renewalCard(await viewAsCustomer(order.orderId, KIT.auth))).toEqual({ brand: 'mastercard', last4: '5454' })
    const byLink = await viewAsGuest(order.orderId, link)
    expect(renewalCard(byLink)).toEqual({ brand: 'visa', last4: '4242' })
    // Nothing of the account as it is today is on the link's read: not the new card's brand, not its last four.
    expect(JSON.stringify(byLink.body.data)).not.toMatch(/5454|mastercard/i)
    expect(byLink.body.data?.order?.card).toEqual({ brand: 'visa', last4: '4242', wallet: null })
    // An order that kept no card (none paid, or it was never recorded): none by the link, never the account's.
    await db.query("UPDATE orders SET reader_payment = reader_payment - 'card' WHERE id = $1", [order.orderId])
    expect(renewalCard(await viewAsGuest(order.orderId, link))).toBeNull()
    expect(JSON.stringify((await viewAsGuest(order.orderId, link)).body.data)).not.toMatch(/5454|mastercard/i)
    expect(renewalCard(await viewAsCustomer(order.orderId, KIT.auth))).toEqual({ brand: 'mastercard', last4: '5454' })
  })
})

describe('WQ103: the account sections unlock only on paid or confirmed rows, never pending ones (W89a plan 8)', () => {
  it('a pending order with a membership and a booking on it: none of bookings, orders or membership; paid: all three; an order undone takes nothing with it', async () => {
    const sections = async () => (await readMe(db, LEE.id)).sections
    expect(await sections()).toEqual(['dashboard', 'details', 'preferences'])
    const order = await placed(
      {
        membership: { membershipPlan: 'core-plan', billing: 'monthly' },
        bookings: [booking(day(6), [you('Lee New', '1991-03-03')])],
        buyer: { firstName: 'Lee', lastName: 'New', dateOfBirth: '1991-03-03' },
        agreed: { terms: true, safety: true, membership: true },
      },
      LEE.auth
    )
    // T1 wrote the booking and the membership's row: still not paid, so nothing unlocks.
    const written = await db.query("SELECT 1 FROM customer_memberships WHERE customer_id = $1 UNION ALL SELECT 1 FROM bookings WHERE customer_id = $1", [LEE.id])
    expect(written.length).toBe(2)
    expect(await sections()).toEqual(['dashboard', 'details', 'preferences'])
    await paid(order, LEE.auth)
    expect(await sections()).toEqual(['dashboard', 'bookings', 'orders', 'membership', 'details', 'preferences'])
    // A second attempt, refused at the bank and undone: what was paid stays; nothing of the attempt is left to count.
    const second = await placed({ bookings: [booking(day(7), [you('Lee New', '1991-03-03')])], credits: { membership: false, sessionPass: false, addOns: false } }, LEE.auth)
    expect(await sections()).toEqual(['dashboard', 'bookings', 'orders', 'membership', 'details', 'preferences'])
    stripe.declineCardPayment(second.payment?.paymentIntentId as string)
    expect((await settle(second.orderId, LEE.auth)).body.data?.status).toBe('not_paid')
    expect(await sections()).toEqual(['dashboard', 'bookings', 'orders', 'membership', 'details', 'preferences'])
  })

  it("a pending order of an event: no events section until it is paid; a failed one never counts", async () => {
    const sections = async () => (await readMe(db, KIT.id)).sections
    const before = await sections()
    expect(before).not.toContain('events')
    const order = await placed(
      { events: [{ lineId: 'e-1', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [you('Kit New', '1992-02-02')] }], agreed: { terms: true, safety: true, eventWaiver: true } },
      KIT.auth
    )
    expect(await sections()).toEqual(before)
    await db.query("UPDATE orders SET payment_status = 'failed' WHERE id = $1", [order.orderId])
    expect(await sections()).toEqual(before)
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [order.orderId])
    expect(await sections()).toContain('events')
  })
})

describe("a guest's waiver page and Sign (W89a plan 6.3, L11; WQ135)", () => {
  it('sign: the guest, the booker, the session with its calendar facts; Sign records email_link, the version and the time on that row only, safe twice', async () => {
    const order = await placed({ bookings: [booking(day(8), [you('Bob Test'), guest('Jim Waiver'), guest('Kim Waiver')])], contact: { email: emailFor('bob') } }, null)
    await paid(order, null)
    const jim = await guestRow(order.orderId, 'Jim Waiver')
    const kim = await guestRow(order.orderId, 'Kim Waiver')
    const link = (await signWaiverLink('guest', jim)) as string
    const page = (await waiverPage(link)).body.data as WaiverViewOutput
    // W90d3 (WQ179): nobody has an account with Jim's email (waivers/guest-waiver-account.test.ts holds the rule).
    expect([page.state, page.guest, page.bookedBy]).toEqual(['sign', { firstName: 'Jim', name: 'Jim Waiver', email: 'jim@example.test', hasAccount: false }, 'Bob Test'])
    expect(page.booking).toMatchObject({ kind: 'session', type: 'public', minutes: 60, startsAt: '2026-11-23T10:00:00+00:00', endsAt: '2026-11-23T11:00:00+00:00' })
    expect(page.booking?.calendar?.uid).toMatch(/^booking-[0-9a-f-]{36}@thepaddockwellness\.co\.uk$/)
    expect(page.waivers).toEqual({ healthAndSafety: { slug: 'health-and-safety', signed: null }, event: null })

    const signed = (await signWaiver(link)).body.data as WaiverViewOutput
    expect(signed.state).toBe('signed')
    expect(signed.waivers?.healthAndSafety.signed?.version).toBe(gates.version)
    const recorded = await waiverOf(jim)
    expect([recorded?.['waiver_accepted'], recorded?.['waiver_version'], recorded?.['waiver_method']]).toEqual([true, gates.version, 'email_link'])
    // Only that row: Kim is still to sign.
    expect((await waiverOf(kim))?.['waiver_accepted']).toBe(false)
    expect(
      await db.query("SELECT actor_type, actor_id, details->>'channel' AS channel FROM audit_log WHERE action = 'booking.guest_waiver_set' AND entity_id = $1", [jim])
    ).toEqual([{ actor_type: 'customer', actor_id: null, channel: 'waiver_link' }])
    // Safe twice: signed again later, with a new version published, keeps how and when it was signed.
    gates.version = '2026-12-01T09:00:00Z'
    try {
      expect((await signWaiver(link)).body.data?.state).toBe('signed')
    } finally {
      gates.version = '2026-11-27T10:15:02Z'
    }
    expect(await waiverOf(jim)).toEqual(recorded)
    expect(await db.query("SELECT 1 FROM audit_log WHERE action = 'booking.guest_waiver_set' AND entity_id = $1", [jim])).toHaveLength(1)
    // The confirmation shows it now.
    const seats = (await viewAsGuest(order.orderId, order.token as string)).body.data?.order?.bookings[0]?.seats
    expect(seats?.map((seat) => [seat.name, seat.waiverSigned])).toEqual([
      ['Bob Test', true],
      ['Jim Waiver', true],
      ['Kim Waiver', false],
    ])
  })

  it('a signed waiver can be viewed with a link made 399 days ago, not 401 (WQ135); a link for another row or kind opens nothing', async () => {
    const order = await placed({ bookings: [booking(day(9), [you('Dee Test'), guest('Joe Viewer')])], contact: { email: emailFor('dee') } }, null)
    await paid(order, null)
    const joe = await guestRow(order.orderId, 'Joe Viewer')
    expect((await signWaiver((await signWaiverLink('guest', joe)) as string)).body.data?.state).toBe('signed')
    expect((await waiverPage((await signWaiverLink('guest', joe, Date.now() - 399 * DAY_MS)) as string)).body.data?.state).toBe('signed')
    expect((await waiverPage((await signWaiverLink('guest', joe, Date.now() - 401 * DAY_MS)) as string)).body.data).toEqual({
      state: 'no_longer_valid',
      guest: null,
      bookedBy: null,
      booking: null,
      waivers: null,
    })
    const dee = await guestRow(order.orderId, 'Dee Test')
    const token = ((await signWaiverLink('guest', joe)) as string).split('.').slice(2).join('.')
    expect((await waiverPage(`guest.${dee}.${token}`)).body.data?.state).toBe('no_longer_valid')
    expect((await waiverPage((await signWaiverLink('attendee', joe)) as string)).body.data?.state).toBe('no_longer_valid')
    expect((await waiverPage('nonsense')).body.data?.state).toBe('no_longer_valid')
  })

  it('no longer valid, and Sign writes nothing: the session has passed (an expired sign link), the booking is cancelled, the guest was removed', async () => {
    const order = await placed({ bookings: [booking(day(10), [you('Eli Test'), guest('Amy Late'), guest('Ben Gone')])], contact: { email: emailFor('eli') } }, null)
    await paid(order, null)
    const amy = await guestRow(order.orderId, 'Amy Late')
    const ben = await guestRow(order.orderId, 'Ben Gone')
    const amyLink = (await signWaiverLink('guest', amy)) as string
    const benLink = (await signWaiverLink('guest', ben)) as string
    // The guest removed (their row gone): the link opens nothing.
    await db.query('DELETE FROM booking_guests WHERE id = $1', [ben])
    expect((await waiverPage(benLink)).body.data?.state).toBe('no_longer_valid')
    expect((await signWaiver(benLink)).body.data?.state).toBe('no_longer_valid')
    // The session passed, unsigned.
    await db.query("UPDATE sessions SET start_time = start_time - interval '30 days', end_time = end_time - interval '30 days' WHERE id = $1", [day(10)])
    expect((await waiverPage(amyLink)).body.data?.state).toBe('no_longer_valid')
    expect((await signWaiver(amyLink)).body.data?.state).toBe('no_longer_valid')
    expect((await waiverOf(amy))?.['waiver_accepted']).toBe(false)

    const other = await placed({ bookings: [booking(day(11), [you('Fay Test'), guest('Gus Cancelled')])], contact: { email: emailFor('fay') } }, null)
    await paid(other, null)
    const gus = await guestRow(other.orderId, 'Gus Cancelled')
    const gusLink = (await signWaiverLink('guest', gus)) as string
    expect((await waiverPage(gusLink)).body.data?.state).toBe('sign')
    await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = (SELECT booking_id FROM booking_guests WHERE id = $1)", [gus])
    expect((await waiverPage(gusLink)).body.data?.state).toBe('no_longer_valid')
    expect((await signWaiver(gusLink)).body.data?.state).toBe('no_longer_valid')
    expect((await waiverOf(gus))?.['waiver_accepted']).toBe(false)
    expect(await db.query("SELECT 1 FROM audit_log WHERE action = 'booking.guest_waiver_set' AND entity_id = ANY($1::text[])", [[amy, gus]])).toEqual([])
  })

  it("the Health & Safety page unreadable: Sign is refused in the guest's words, nothing written", async () => {
    const order = await placed({ bookings: [booking(day(12), [you('Hal Test'), guest('Ivy Wait')])], contact: { email: emailFor('hal') } }, null)
    await paid(order, null)
    const ivy = await guestRow(order.orderId, 'Ivy Wait')
    gates.version = null
    try {
      const answer = await signWaiver((await signWaiverLink('guest', ivy)) as string)
      expect([answer.status, answer.body.error?.details]).toEqual([409, { reason: 'waiver_unavailable', message: WAIVER_WORDS.waiver_unavailable }])
    } finally {
      gates.version = '2026-11-27T10:15:02Z'
    }
    expect((await waiverOf(ivy))?.['waiver_accepted']).toBe(false)
  })

  it("an event guest: the Health & Safety waiver and the event's own, both signed at their versions; the order read shows them", async () => {
    const order = await placed(
      {
        events: [{ lineId: 'e-1', event: 'full-moon', places: 3, accountHolderAttending: true, attendees: [you('Ola Event'), guest('Pip Event'), guest('Quin Event')], guestsOver18Confirmed: true }],
        agreed: { terms: true, safety: true, eventWaiver: true },
        contact: { email: emailFor('ola') },
      },
      null
    )
    await paid(order, null)
    const [pip] = await db.query<{ id: string }>(
      "SELECT a.id FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = 'Pip Event'",
      [order.orderId]
    )
    const link = (await signWaiverLink('attendee', pip?.id as string)) as string
    const page = (await waiverPage(link)).body.data as WaiverViewOutput
    expect([page.state, page.booking?.kind, page.bookedBy, page.waivers?.event]).toEqual(['sign', 'event', 'Ola Event', { sanityEventId: 'full-moon', version: 'ew-2026-11', signed: null }])
    expect((await signWaiver(link)).body.data?.state).toBe('signed')
    const [row] = await db.query('SELECT waiver_accepted, waiver_version, waiver_method, event_waiver_accepted, event_waiver_version, event_waiver_method FROM event_attendees WHERE id = $1', [pip?.id])
    expect(row).toEqual({ waiver_accepted: true, waiver_version: gates.version, waiver_method: 'email_link', event_waiver_accepted: true, event_waiver_version: 'ew-2026-11', event_waiver_method: 'email_link' })
    const attendees = (await viewAsGuest(order.orderId, order.token as string)).body.data?.order?.events[0]?.attendees
    expect(attendees?.map((one) => [one.name, one.holder, one.waiverSigned, one.eventWaiverSigned])).toEqual([
      ['Ola Event', true, true, true],
      ['Pip Event', false, true, true],
      ['Quin Event', false, false, false],
    ])
    // A place cancelled (as the desk's cancel of one place marks it): its link is no longer valid and signs nothing.
    const [quin] = await db.query<{ id: string }>(
      "SELECT a.id FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = 'Quin Event'",
      [order.orderId]
    )
    const quinLink = (await signWaiverLink('attendee', quin?.id as string)) as string
    expect((await waiverPage(quinLink)).body.data?.state).toBe('sign')
    await db.query('UPDATE event_attendees SET cancelled_at = now() WHERE id = $1', [quin?.id])
    expect((await waiverPage(quinLink)).body.data?.state).toBe('no_longer_valid')
    expect((await signWaiver(quinLink)).body.data?.state).toBe('no_longer_valid')
    expect((await db.query<{ w: boolean }>('SELECT waiver_accepted AS w FROM event_attendees WHERE id = $1', [quin?.id]))[0]?.w).toBe(false)
    // The event's waiver text changed: the signed one is no longer current, so the page asks again.
    await db.query("UPDATE events SET extra_waiver_version = 'ew-2026-12' WHERE id = $1", [ID.event])
    try {
      expect((await waiverPage(link)).body.data?.state).toBe('sign')
      expect((await signWaiver(link)).body.data?.waivers?.event?.signed?.version).toBe('ew-2026-12')
    } finally {
      await db.query("UPDATE events SET extra_waiver_version = 'ew-2026-11' WHERE id = $1", [ID.event])
    }
  })
})
