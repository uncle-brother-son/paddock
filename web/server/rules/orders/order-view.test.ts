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
import { signGuestWaiver } from '@/server/rules/waivers/guest-waiver'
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
    expect(only?.calendar).toEqual({ uid: `booking-${only?.bookingId}@thepaddockwellnessclub.co.uk`, title: only?.name, startsAt: '2026-11-16T10:00:00+00:00', endsAt: '2026-11-16T11:00:00+00:00', sequence: 0 })
    expect(view.products).toEqual([{ name: 'Mug', sanityProductId: 'mug', size: null, quantity: 1, price: '15.00', fulfilled: false, refunded: false }])
    // W92b: emailed, so nothing to post or hand over.
    // W92e: with the card's own id, and Resend gift card while it can still be used (the account's order page shows it).
    expect(view.giftCards).toEqual([{ amount: '60.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Sam', recipientEmail: 'sam@example.test', withMessage: true, refunded: false, giftCardId: expect.any(String), resend: true }])
    // W92b: bought on the website, and the card paid the rest.
    expect([view.channel, view.paidBy, view.membershipCharges, view.standaloneAddOns, only?.paidTowards]).toEqual(['online', 'card', [], [], null])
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
    // W92z2 (the W92z audit's M-cal-uid): a guest's page gives their own place's entry (`place-<their row>`), the one
    // their signed copy, reminder, moved and cancel files use; never the booking's (waivers/guest-waiver.ts).
    expect(page.booking?.calendar?.uid).toBe(`place-${jim}@thepaddockwellnessclub.co.uk`)
    expect(page.waivers).toEqual({ healthAndSafety: { slug: 'health-and-safety', signed: null }, event: null })

    const signed = (await signWaiver(link)).body.data as WaiverViewOutput
    expect(signed.state).toBe('signed')
    expect(signed.waivers?.healthAndSafety?.signed?.version).toBe(gates.version)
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

// Brief W90d4 item 1 (WQ178): each event's own switch, "Needs the Sauna & Cold Plunge Disclaimer"
// (events.needs_disclaimer, migration 041), on the website's side, through the routes the pages press. One event of
// its own ("Garden Talk"), set each way for each case: the switch on or off, with a waiver of its own or without. The
// desk's side is in events/admin.test.ts, "W90d4 (WQ178)".
describe("W90d4 (WQ178): an event's own switch for the Sauna & Cold Plunge Disclaimer, on the website", () => {
  const TALK = '10000000-0000-4000-8000-0000000090d4'
  /** The event as staff set it in Sanity: whether it asks for the disclaimer, and whether it has a waiver of its own. */
  const talkIs = (asks: 'asks' | 'does not ask', own: 'own waiver' | 'no waiver of its own') =>
    db.query('UPDATE events SET needs_disclaimer = $2::boolean, has_extra_waiver = $3::boolean, extra_waiver_version = $4 WHERE id = $1', [TALK, asks === 'asks', own === 'own waiver', own === 'own waiver' ? 'talk-v1' : null])
  const talk = (attendees: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
    lineId: 'e-talk',
    event: 'garden-talk',
    places: attendees.length,
    accountHolderAttending: true,
    attendees,
    guestsOver18Confirmed: attendees.length > 1,
    ...extra,
  })
  /** Presses Pay as a guest with the quote's own figures, with exactly the ticks given: the order, or its refusal. */
  async function press(body: Record<string, unknown>): Promise<Answer<WebsiteOrderOutput>> {
    const figures = await quote(body, null).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
    const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token' }
    return json<WebsiteOrderOutput>(await (guestOrderRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/orders', { ...body, confirmed: figures }, headers)))
  }
  const refusal = (answer: Answer<WebsiteOrderOutput>) => {
    const details = answer.body.error?.details as WebsiteOrderRefusalDetails | undefined
    return details ? [details.reason, details.ticks ?? null] : ['placed', null]
  }
  /** A place on the talk an order made, by name: its row's id and its two waivers as recorded. */
  const place = async (orderId: string, name: string) => {
    const [row] = await db.query<{ id: string; standard: unknown[]; own: unknown[] }>(
      `SELECT a.id, jsonb_build_array(a.waiver_accepted, a.waiver_version, a.waiver_method) AS standard,
              jsonb_build_array(a.event_waiver_accepted, a.event_waiver_version, a.event_waiver_method) AS own
         FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = $2`,
      [orderId, name]
    )
    return row as { id: string; standard: unknown[]; own: unknown[] }
  }
  /** Sign with exactly what a page would send: the Health & Safety version it showed (or none), the event's (or none). */
  const sign = async (link: string, sent: { version?: string | null; eventVersion?: string | null }) =>
    json<WaiverViewOutput>(await (waiverSignRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/waivers/sign', { link, agreed: true, ...sent }, {})))
  const waiverEmailsOwed = async (orderId: string) => (await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE order_id = $1 AND kind = 'guest_waiver' ORDER BY key", [orderId])).map((row) => row.key)
  const NOTHING_SIGNED = [false, null, null]

  beforeAll(async () => {
    await insert(db, 'events', {
      id: TALK,
      sanity_event_id: 'garden-talk',
      name: 'Garden Talk',
      starts_at: '2026-12-02 19:00:00+00',
      ends_at: '2026-12-02 21:00:00+00',
      refund_cutoff_at: '2026-12-01 19:00:00+00',
      capacity: 60,
      access: 'public',
      active: true,
      price_public: '10.00',
      price_pre_herd: '8.00',
      price_herd: '6.00',
    })
  })

  it("the checkout quote's ticks, each way: the safety tick only for a session, or an event that asks; the Event Waiver tick only for an event with a waiver of its own; neither for places the customer doesn't attend", async () => {
    const ticks = async (body: Record<string, unknown>) => (await quote(body, null)).checkout?.ticks
    const attending = { events: [talk([you('Ola Event')])] }
    await talkIs('asks', 'no waiver of its own')
    expect(await ticks(attending)).toEqual({ safety: true, eventWaiver: false })
    await talkIs('asks', 'own waiver')
    expect(await ticks(attending)).toEqual({ safety: true, eventWaiver: true })
    await talkIs('does not ask', 'own waiver')
    expect(await ticks(attending)).toEqual({ safety: false, eventWaiver: true })
    await talkIs('does not ask', 'no waiver of its own')
    expect(await ticks(attending)).toEqual({ safety: false, eventWaiver: false })
    // A session beside it still asks the safety tick, for the session.
    expect(await ticks({ ...attending, bookings: [booking(day(14), [you('Ola Event')])] })).toEqual({ safety: true, eventWaiver: false })
    // Booked for others only: nothing of the customer's own to tick, whatever the event asks (theirs is the emailed link).
    const others = { events: [talk([guest('Pip Event'), guest('Quin Event')], { accountHolderAttending: false })] }
    expect(await ticks(others)).toEqual({ safety: false, eventWaiver: false })
    await talkIs('asks', 'own waiver')
    expect(await ticks(others)).toEqual({ safety: false, eventWaiver: false })
    // Nothing attended at all: a product alone asks neither.
    expect(await ticks({ products: [{ lineId: 'p-1', product: 'mug', size: null, quantity: 1 }] })).toEqual({ safety: false, eventWaiver: false })
  })

  // Brief W90d5 (the W90d4 review's S1): which events the Event Waiver tick accepts the own waiver of, so the
  // checkout's popup for it shows each one's words (the order records each at the event's own version).
  it("W90d5 (S1): the quote names the events whose own waiver the Event Waiver tick accepts, by their Sanity ids, once each, in the bag's order; none when the tick isn't asked", async () => {
    const named = async (body: Record<string, unknown>) => (await quote(body, null)).checkout?.eventWaivers
    const moon = { lineId: 'e-moon', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [you('Ola Event')] }
    await talkIs('asks', 'no waiver of its own')
    expect(await named({ events: [talk([you('Ola Event')]), moon] })).toEqual(['full-moon'])
    await talkIs('does not ask', 'own waiver')
    expect(await named({ events: [talk([you('Ola Event')]), moon] })).toEqual(['garden-talk', 'full-moon'])
    expect(await named({ events: [moon, talk([you('Ola Event')])] })).toEqual(['full-moon', 'garden-talk'])
    // Booked for others only (theirs is the emailed link), or nothing attended: the tick isn't asked, nothing named.
    expect(await named({ events: [talk([guest('Pip Event'), guest('Quin Event')], { accountHolderAttending: false })] })).toEqual([])
    expect(await named({ products: [{ lineId: 'p-1', product: 'mug', size: null, quantity: 1 }] })).toEqual([])
  })

  it("the order: an event that doesn't ask is placed with no safety tick and records no standard waiver on the customer's place; one that asks is refused without the tick", async () => {
    const body = () => ({ events: [talk([you('Ola Event')])], contact: { email: emailFor('talk') } })
    await talkIs('asks', 'no waiver of its own')
    expect(refusal(await press({ ...body(), agreed: { terms: true } }))).toEqual(['terms_needed', ['safety']])
    await talkIs('does not ask', 'no waiver of its own')
    const order = await press({ ...body(), agreed: { terms: true } })
    expect(refusal(order)).toEqual(['placed', null])
    const mine = await place(order.body.data?.orderId as string, 'Ola Event')
    expect([mine.standard, mine.own]).toEqual([NOTHING_SIGNED, NOTHING_SIGNED])
    // The same event asking: ticked, the customer's place records the version ticked, at checkout.
    await talkIs('asks', 'no waiver of its own')
    const asked = await press({ ...body(), agreed: { terms: true, safety: true } })
    expect((await place(asked.body.data?.orderId as string, 'Ola Event')).standard).toEqual([true, gates.version, 'checkout'])
  })

  it("an event that asks only its own waiver: that tick alone is needed, and only it is recorded; a safety tick sent anyway (a page drawn before the switch went off) records nothing standard", async () => {
    await talkIs('does not ask', 'own waiver')
    const body = () => ({ events: [talk([you('Ola Event')])], contact: { email: emailFor('talk') } })
    expect(refusal(await press({ ...body(), agreed: { terms: true } }))).toEqual(['terms_needed', ['eventWaiver']])
    const order = await press({ ...body(), agreed: { terms: true, eventWaiver: true } })
    const mine = await place(order.body.data?.orderId as string, 'Ola Event')
    expect([mine.standard, mine.own]).toEqual([NOTHING_SIGNED, [true, 'talk-v1', 'checkout']])
    const stale = await press({ ...body(), agreed: { terms: true, safety: true, eventWaiver: true } })
    expect((await place(stale.body.data?.orderId as string, 'Ola Event')).standard).toEqual(NOTHING_SIGNED)
  })

  it("a session beside an event that doesn't ask: the safety tick is needed for the session, and is recorded on the session's place alone", async () => {
    await talkIs('does not ask', 'no waiver of its own')
    const body = () => ({ bookings: [booking(day(14), [you('Ola Event')])], events: [talk([you('Ola Event')])], contact: { email: emailFor('talk') } })
    expect(refusal(await press({ ...body(), agreed: { terms: true } }))).toEqual(['terms_needed', ['safety']])
    const order = await press({ ...body(), agreed: { terms: true, safety: true } })
    const orderId = order.body.data?.orderId as string
    expect(await waiverOf(await guestRow(orderId, 'Ola Event'))).toMatchObject({ waiver_accepted: true, waiver_version: gates.version, waiver_method: 'checkout' })
    expect((await place(orderId, 'Ola Event')).standard).toEqual(NOTHING_SIGNED)
  })

  it("the Health & Safety page unreadable: an event that doesn't ask is still placed (it needs no version); one that asks is refused, nothing written", async () => {
    const body = () => ({ events: [talk([you('Ola Event')])], contact: { email: emailFor('talk') }, agreed: { terms: true, safety: true } })
    const orders = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM event_bookings WHERE event_id = $1', [TALK]))[0]?.n
    gates.version = null
    try {
      await talkIs('asks', 'no waiver of its own')
      const before = await orders()
      expect(refusal(await press(body()))).toEqual(['waiver_unavailable', null])
      expect(await orders()).toBe(before)
      await talkIs('does not ask', 'no waiver of its own')
      const order = await press(body())
      expect(refusal(order)).toEqual(['placed', null])
      expect((await place(order.body.data?.orderId as string, 'Ola Event')).standard).toEqual(NOTHING_SIGNED)
    } finally {
      gates.version = '2026-11-27T10:15:02Z'
    }
  })

  it("a guest's link on an event that asks only its own waiver: the page has no Health & Safety waiver, Sign takes no version for it and signs the event's alone; a page that showed both is told to read again", async () => {
    await talkIs('does not ask', 'own waiver')
    const order = await placed({ events: [talk([you('Ola Event'), guest('Pip Event'), guest('Quin Event')])], agreed: { terms: true, eventWaiver: true }, contact: { email: emailFor('talk') } }, null)
    await paid(order, null)
    const pip = await place(order.orderId, 'Pip Event')
    const quin = await place(order.orderId, 'Quin Event')
    // Each guest is owed their invite: there is something to sign.
    expect(await waiverEmailsOwed(order.orderId)).toEqual([`guest_waiver:${pip.id}`, `guest_waiver:${quin.id}`].sort())
    const link = (await signWaiverLink('attendee', pip.id)) as string
    const page = (await waiverPage(link)).body.data as WaiverViewOutput
    expect([page.state, page.waivers]).toEqual(['sign', { healthAndSafety: null, event: { sanityEventId: 'garden-talk', version: 'talk-v1', signed: null } }])
    // A page that showed the Health & Safety waiver too (drawn before the switch went off) signs nothing.
    const shownBoth = await sign(link, { version: gates.version, eventVersion: 'talk-v1' })
    expect([shownBoth.status, shownBoth.body.error?.details]).toEqual([409, { reason: 'waiver_changed', message: WAIVER_WORDS.waiver_changed }])
    expect((await place(order.orderId, 'Pip Event')).own).toEqual(NOTHING_SIGNED)
    // The page as it is: no version for a waiver it didn't show.
    const signed = (await sign(link, { version: null, eventVersion: 'talk-v1' })).body.data as WaiverViewOutput
    expect([signed.state, signed.waivers]).toEqual(['signed', { healthAndSafety: null, event: { sanityEventId: 'garden-talk', version: 'talk-v1', signed: { version: 'talk-v1', at: expect.any(String) } } }])
    const after = await place(order.orderId, 'Pip Event')
    expect([after.standard, after.own]).toEqual([NOTHING_SIGNED, [true, 'talk-v1', 'email_link']])
    expect(await db.query("SELECT details->>'which' AS which, details->>'version' AS version, details->>'eventWaiverVersion' AS event_version FROM audit_log WHERE action = 'event_attendee.waiver_set' AND entity_id = $1", [pip.id])).toEqual([
      { which: 'extra', version: null, event_version: 'talk-v1' },
    ])
    // The Health & Safety page unreadable: it isn't asked, so Quin still signs.
    gates.version = null
    try {
      expect((await sign((await signWaiverLink('attendee', quin.id)) as string, { eventVersion: 'talk-v1' })).body.data?.state).toBe('signed')
    } finally {
      gates.version = '2026-11-27T10:15:02Z'
    }
    // The order read: nothing standard was asked of anyone; the event's own is signed by each.
    const attendees = (await viewAsGuest(order.orderId, order.token as string)).body.data?.order?.events[0]?.attendees
    expect(attendees?.map((one) => [one.name, one.waiverSigned, one.eventWaiverSigned])).toEqual([
      ['Ola Event', null, true],
      ['Pip Event', null, true],
      ['Quin Event', null, true],
    ])
  })

  it('the mirror: an event that asks for both is signed only by a page that showed both (its version sent), and then both are recorded', async () => {
    await talkIs('asks', 'own waiver')
    const order = await placed({ events: [talk([you('Ola Event'), guest('Pip Event')])], agreed: { terms: true, safety: true, eventWaiver: true }, contact: { email: emailFor('talk') } }, null)
    await paid(order, null)
    const pip = await place(order.orderId, 'Pip Event')
    const link = (await signWaiverLink('attendee', pip.id)) as string
    expect((await waiverPage(link)).body.data?.waivers).toEqual({ healthAndSafety: { slug: 'health-and-safety', signed: null }, event: { sanityEventId: 'garden-talk', version: 'talk-v1', signed: null } })
    const shownOne = await sign(link, { version: null, eventVersion: 'talk-v1' })
    expect([shownOne.status, shownOne.body.error?.details]).toEqual([409, { reason: 'waiver_changed', message: WAIVER_WORDS.waiver_changed }])
    expect((await sign(link, { version: gates.version, eventVersion: 'talk-v1' })).body.data?.state).toBe('signed')
    const after = await place(order.orderId, 'Pip Event')
    expect([after.standard, after.own]).toEqual([[true, gates.version, 'email_link'], [true, 'talk-v1', 'email_link']])
  })

  it("an event that asks for neither: no waiver email is owed to its guests, their link opens nothing and signs nothing, and the order read says nothing was asked; one that asks owes each guest an invite", async () => {
    await talkIs('does not ask', 'no waiver of its own')
    const order = await placed({ events: [talk([you('Ola Event'), guest('Pip Event')])], agreed: { terms: true }, contact: { email: emailFor('talk') } }, null)
    await paid(order, null)
    const pip = await place(order.orderId, 'Pip Event')
    expect(await waiverEmailsOwed(order.orderId)).toEqual([])
    const link = (await signWaiverLink('attendee', pip.id)) as string
    expect((await waiverPage(link)).body.data).toEqual({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null })
    expect((await sign(link, { version: gates.version })).body.data?.state).toBe('no_longer_valid')
    expect((await sign(link, {})).body.data?.state).toBe('no_longer_valid')
    expect([pip.standard, (await place(order.orderId, 'Pip Event')).standard]).toEqual([NOTHING_SIGNED, NOTHING_SIGNED])
    const attendees = async () => (await viewAsGuest(order.orderId, order.token as string)).body.data?.order?.events[0]?.attendees.map((one) => [one.name, one.waiverSigned, one.eventWaiverSigned])
    expect(await attendees()).toEqual([['Ola Event', null, null], ['Pip Event', null, null]])
    // The switch turned on afterwards: the same places are now asked, and the same link opens to sign.
    await talkIs('asks', 'no waiver of its own')
    expect((await waiverPage(link)).body.data?.state).toBe('sign')
    expect(await attendees()).toEqual([['Ola Event', false, null], ['Pip Event', false, null]])
    // And an order placed while it asks owes its guest the invite.
    const asked = await placed({ events: [talk([you('Ola Event'), guest('Pip Event')])], contact: { email: emailFor('talk') } }, null)
    await paid(asked, null)
    expect(await waiverEmailsOwed(asked.orderId)).toEqual([`guest_waiver:${(await place(asked.orderId, 'Pip Event')).id}`])
  })

  it('a waiver signed before the switch went off stays as it is: the page still shows it signed, with its version, and the order read says signed', async () => {
    await talkIs('asks', 'no waiver of its own')
    const order = await placed({ events: [talk([you('Ola Event'), guest('Pip Event'), guest('Quin Event')])], contact: { email: emailFor('talk') } }, null)
    await paid(order, null)
    const pip = await place(order.orderId, 'Pip Event')
    const link = (await signWaiverLink('attendee', pip.id)) as string
    expect((await sign(link, { version: gates.version })).body.data?.state).toBe('signed')
    const signedRow = (await place(order.orderId, 'Pip Event')).standard
    await talkIs('does not ask', 'no waiver of its own')
    const page = (await waiverPage(link)).body.data as WaiverViewOutput
    expect([page.state, page.waivers]).toEqual(['signed', { healthAndSafety: { slug: 'health-and-safety', signed: { version: gates.version, at: expect.any(String) } }, event: null }])
    expect((await place(order.orderId, 'Pip Event')).standard).toEqual(signedRow)
    // Ola ticked at checkout and Pip signed by link: both stay signed. Quin never signed, and is no longer asked.
    const attendees = (await viewAsGuest(order.orderId, order.token as string)).body.data?.order?.events[0]?.attendees
    expect(attendees?.map((one) => [one.name, one.waiverSigned])).toEqual([['Ola Event', true], ['Pip Event', true], ['Quin Event', null]])
  })

  it("the switch moved between Sign's read and its hold on the event, either way: nothing is signed and the page is told to read again", async () => {
    await talkIs('asks', 'own waiver')
    const order = await placed({ events: [talk([you('Ola Event'), guest('Pip Event')])], agreed: { terms: true, safety: true, eventWaiver: true }, contact: { email: emailFor('talk') } }, null)
    await paid(order, null)
    const pip = await place(order.orderId, 'Pip Event')
    /** Sign with the switch set to `then` after Sign has read the place and before its transaction begins. */
    const signWhileItMoves = (then: boolean, pageVersion: string | null) => {
      const moving: Db = {
        query: db.query.bind(db),
        transaction: async (run) => {
          await db.query('UPDATE events SET needs_disclaimer = $2::boolean WHERE id = $1', [TALK, then])
          return db.transaction(run)
        },
      } as Db
      return signGuestWaiver(moving, { kind: 'attendee', rowId: pip.id }, { waiverVersion: async () => gates.version, requestId: 'w90d4-moved', pageVersion, pageEventVersion: 'talk-v1' }).then(
        (view) => view.state,
        (err: unknown) => (err as { details?: { reason?: string } }).details?.reason
      )
    }
    // Read as asking for both; switched off before the hold.
    expect(await signWhileItMoves(false, gates.version)).toBe('waiver_changed')
    expect([(await place(order.orderId, 'Pip Event')).standard, (await place(order.orderId, 'Pip Event')).own]).toEqual([NOTHING_SIGNED, NOTHING_SIGNED])
    // Read as asking only its own (the switch is off now); switched on before the hold: never a standard signature with no version.
    expect(await signWhileItMoves(true, null)).toBe('waiver_changed')
    expect([(await place(order.orderId, 'Pip Event')).standard, (await place(order.orderId, 'Pip Event')).own]).toEqual([NOTHING_SIGNED, NOTHING_SIGNED])
  })
})
