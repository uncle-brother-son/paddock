import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteOutput, WaiverViewOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails, WebsiteSettleOutput } from '@/contracts'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { POST as waiverSignRoute } from '@/app/api/v1/shop/waivers/sign/route'
import { POST as waiverViewRoute } from '@/app/api/v1/shop/waivers/view/route'
import type { Db } from '@/server/db'
import { signWaiverLink } from '@/server/http/link-token'
import { forgetWaiverVersion } from '@/server/rules/orders/waiver-version'
import { WAIVER_WORDS } from '@/server/rules/orders/website-words'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'

// Brief W90c2 (WQ157): the version a signature records is the Health & Safety info page's Last updated date, the date
// staff set on the page, and not when the document was last saved. So a save that leaves the date alone never asks
// anyone to sign again, and moving the date does (`waiver_changed`). A page with no date can't be signed.
//
// Through the routes as the website presses them, on W89e's harness (orders/order-view.test.ts: the replay's seed and
// live schema, its clock standing still, the fake Stripe and Turnstile). What differs: the version read is the real
// one (orders/waiver-version.ts), and Sanity is this file's stand-in: one published Health & Safety page with the two
// fields a version could be read from, `_updatedAt` (Sanity's own, moved by every save) and `lastUpdated` (the page's
// date field). It answers whichever of the two the Worker's query asks for, so a read of the wrong one shows here.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => null, checkoutAllowed: async () => true }))
vi.mock('@/server/http/turnstile', () => ({
  TURNSTILE_HEADER: 'turnstile-token',
  turnstilePasses: async (request: Request) => request.headers.get('turnstile-token') === 'good-token',
}))
const gates = vi.hoisted(() => ({ stripe: null as unknown }))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => gates.stripe,
}))

/** Sanity's published Health & Safety page: when it was last saved, and the date staff set (none: the field is empty). */
type Page = { _updatedAt: string; lastUpdated?: string }
const sanity = vi.hoisted(() => ({ page: null as Page | null, asked: [] as Array<{ query: string; params: Record<string, string> }> }))
vi.mock('@sanity/client', () => ({
  createClient: () => ({
    fetch: async (query: string, params: Record<string, string>) => {
      sanity.asked.push({ query, params })
      // The one field the query takes from the page it finds: `...[0].<field>`.
      const field = /\[0\]\.([A-Za-z_]+)$/.exec(query)?.[1]
      if (!field) throw new Error(`The stand-in Sanity can't read this query: ${query}`)
      if (params.slug !== 'health-and-safety' || !sanity.page) return null
      return (sanity.page as Record<string, string | undefined>)[field] ?? null
    },
  }),
}))

const SECRET = 'w90c2-the-link-signing-secret-for-these-tests-only'

let environment: ReplayEnvironment
let db: Db
let stripe: FakeStripe

/** A public session on a day of its own (15 Nov on), 10:00, ten places. */
const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails | { reason: string; message: string } } } }

const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type PlainRoute = (request: Request) => Promise<Response>

/** Staff save the page: Sanity's own time moves; the date only when they move it (`null`: they empty the field). */
function staffSave(at: string, lastUpdated?: string | null): void {
  const before = sanity.page
  const date = lastUpdated === undefined ? before?.lastUpdated : (lastUpdated ?? undefined)
  sanity.page = { _updatedAt: at, ...(date === undefined ? {} : { lastUpdated: date }) }
  // The Worker keeps a version for a minute, and the replay's clock stands still: a save here is "over a minute ago".
  forgetWaiverVersion()
}

const guest = (name: string) => ({ name, email: `${name.split(' ')[0]?.toLowerCase()}@example.test` })
const emailFor = (tag: string) => `w90c2-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`

/** A guest's order: the booker (their own place, the safety tick given) and their guests on one session. */
const orderBody = (session: string, booker: string, guests: string[], email: string) => ({
  bookings: [
    {
      lineId: `b-${session.slice(-2)}`,
      session,
      people: guests.length + 1,
      guests: [{ name: booker, dateOfBirth: '1990-01-01' }, ...guests.map(guest)],
      guestsOver18Confirmed: guests.length > 0,
    },
  ],
  contact: { email },
})

/** Presses Pay as a guest with the quote's own figures. */
async function pressPay(body: ReturnType<typeof orderBody>): Promise<Answer<WebsiteOrderOutput>> {
  const { contact: _contact, ...bag } = body
  const quoted = await json<BagQuoteOutput>(await (publicQuoteRoute as PlainRoute)(post('/api/v1/shop/bag-quote', { mode: 'checkout', ...bag })))
  expect(quoted.body.error ?? null).toBeNull()
  const figures = { amountDue: quoted.body.data?.totals.total, toPay: quoted.body.data?.checkout?.toPay ?? '0.00' }
  const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token' }
  return json<WebsiteOrderOutput>(await (guestOrderRoute as PlainRoute)(post('/api/v1/shop/orders', { agreed: { terms: true, safety: true }, ...body, confirmed: figures }, headers)))
}

/** A paid order with its booker and guests. */
async function paidOrder(n: number, booker: string, guests: string[]): Promise<WebsiteOrderOutput> {
  const answer = await pressPay(orderBody(day(n), booker, guests, emailFor(booker.split(' ')[0]?.toLowerCase() ?? 'x')))
  expect(answer.body.error ?? null).toBeNull()
  const order = answer.body.data as WebsiteOrderOutput
  stripe.confirmCardPayment(order.payment?.paymentIntentId as string)
  const settled = await json<WebsiteSettleOutput>(
    await (guestSettleRoute as Route)(post(`/api/v1/shop/orders/${order.orderId}/settle`, { token: order.token }), { params: Promise.resolve({ orderId: order.orderId }) })
  )
  expect(settled.body.data?.status).toBe('paid')
  return order
}

const guestRow = async (orderId: string, name: string): Promise<string> =>
  (
    await db.query<{ id: string }>(
      `SELECT g.id FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1 AND l.item_type = 'booking' AND g.guest_name = $2`,
      [orderId, name]
    )
  )[0]?.id as string
const waiverOf = async (guestId: string) =>
  (await db.query<{ waiver_accepted: boolean | null; waiver_version: string | null; waiver_method: string | null }>('SELECT waiver_accepted, waiver_version, waiver_method FROM booking_guests WHERE id = $1', [guestId]))[0]

const waiverPage = async (link: string): Promise<Answer<WaiverViewOutput>> => json<WaiverViewOutput>(await (waiverViewRoute as PlainRoute)(post('/api/v1/shop/waivers/view', { link })))
/** Sign, with the version the guest's page drew (its own Sanity read of the same page). */
const sign = async (link: string, version: string): Promise<Answer<WaiverViewOutput>> => json<WaiverViewOutput>(await (waiverSignRoute as PlainRoute)(post('/api/v1/shop/waivers/sign', { link, agreed: true, version })))

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  stripe = new FakeStripe()
  gates.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', 'website_orders')
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
  await seed(db, stripe)
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  for (let n = 0; n < 6; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-0000000090${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
})
afterEach(() => {
  sanity.asked.length = 0
})
afterAll(() => environment.stop())

describe("WQ157: a waiver's version is the Health & Safety page's Last updated date", () => {
  it("the version stored is the date: on the booker's own place at checkout, and on a guest's place signed by their link", async () => {
    staffSave('2026-12-01T09:30:00Z', '2026-12-01')
    const order = await paidOrder(0, 'Bob Test', ['Jim Waiver'])
    // The booker ticked Health & Safety at checkout.
    expect(await waiverOf(await guestRow(order.orderId, 'Bob Test'))).toEqual({ waiver_accepted: true, waiver_version: '2026-12-01', waiver_method: 'checkout' })

    const jim = await guestRow(order.orderId, 'Jim Waiver')
    const link = (await signWaiverLink('guest', jim)) as string
    expect((await waiverPage(link)).body.data?.state).toBe('sign')
    const signed = await sign(link, '2026-12-01')
    expect([signed.status, signed.body.data?.state]).toEqual([200, 'signed'])
    expect(signed.body.data?.waivers?.healthAndSafety?.signed?.version).toBe('2026-12-01')
    expect(await waiverOf(jim)).toEqual({ waiver_accepted: true, waiver_version: '2026-12-01', waiver_method: 'email_link' })
    expect(await db.query("SELECT details->>'version' AS version FROM audit_log WHERE action = 'booking.guest_waiver_set' AND entity_id = $1", [jim])).toEqual([{ version: '2026-12-01' }])
    // Every read asked for the page by its slug, and for nothing but the date.
    expect(sanity.asked.length).toBeGreaterThan(0)
    for (const { query, params } of sanity.asked) expect([query.endsWith('[0].lastUpdated'), params]).toEqual([true, { slug: 'health-and-safety' }])
  })

  it('an edit that leaves the date alone asks nobody to sign again: a page drawn before the save signs fine', async () => {
    staffSave('2026-12-01T09:30:00Z', '2026-12-01')
    const order = await paidOrder(1, 'Dee Test', ['Joe Reader'])
    const joe = await guestRow(order.orderId, 'Joe Reader')
    const link = (await signWaiverLink('guest', joe)) as string
    // Joe's page is drawn at the date; then staff correct a spelling and publish, twice, without touching the date.
    staffSave('2026-12-03T14:00:00Z')
    staffSave('2026-12-04T08:15:00Z')
    const signed = await sign(link, '2026-12-01')
    expect([signed.status, signed.body.error?.details ?? null, signed.body.data?.state]).toEqual([200, null, 'signed'])
    expect(await waiverOf(joe)).toEqual({ waiver_accepted: true, waiver_version: '2026-12-01', waiver_method: 'email_link' })
  })

  it('moving the date answers waiver_changed with nothing signed; read again, it is signed at the new date', async () => {
    staffSave('2026-12-01T09:30:00Z', '2026-12-01')
    const order = await paidOrder(2, 'Eli Test', ['Amy Reader'])
    const amy = await guestRow(order.orderId, 'Amy Reader')
    const link = (await signWaiverLink('guest', amy)) as string
    // Amy's page is drawn at 1 December; staff then change the waiver and move its date.
    staffSave('2026-12-05T10:00:00Z', '2026-12-05')
    const stale = await sign(link, '2026-12-01')
    expect([stale.status, stale.body.error?.details]).toEqual([409, { reason: 'waiver_changed', message: WAIVER_WORDS.waiver_changed }])
    expect(await waiverOf(amy)).toEqual({ waiver_accepted: false, waiver_version: null, waiver_method: null })
    expect(await db.query("SELECT 1 FROM audit_log WHERE action = 'booking.guest_waiver_set' AND entity_id = $1", [amy])).toEqual([])
    // Her page reads the words again (now the 5th) and signs.
    const signed = await sign(link, '2026-12-05')
    expect([signed.status, signed.body.data?.state]).toEqual([200, 'signed'])
    expect(await waiverOf(amy)).toEqual({ waiver_accepted: true, waiver_version: '2026-12-05', waiver_method: 'email_link' })
    // Sanity's own save time is never a version, though it is the page's too.
    const other = (await signWaiverLink('guest', await guestRow(order.orderId, 'Eli Test'))) as string
    expect((await waiverPage(other)).body.data?.waivers?.healthAndSafety?.signed?.version).toBe('2026-12-01')
  })

  it("a page with no Last updated can't be signed, by a link or at checkout: refused in the Worker's words, nothing written", async () => {
    staffSave('2026-12-01T09:30:00Z', '2026-12-01')
    const order = await paidOrder(3, 'Fay Test', ['Gus Reader'])
    const gus = await guestRow(order.orderId, 'Gus Reader')
    const link = (await signWaiverLink('guest', gus)) as string
    // The date emptied; and a time where a date belongs (the field holds a day, nothing else is a version).
    for (const lastUpdated of [null, '2026-12-01T09:30:00Z', '1 December 2026', '2026-13-01']) {
      staffSave('2026-12-06T10:00:00Z', lastUpdated)
      const refused = await sign(link, lastUpdated ?? '2026-12-06T10:00:00Z')
      expect([refused.status, refused.body.error?.details], String(lastUpdated)).toEqual([409, { reason: 'waiver_unavailable', message: WAIVER_WORDS.waiver_unavailable }])
      expect(await waiverOf(gus), String(lastUpdated)).toEqual({ waiver_accepted: false, waiver_version: null, waiver_method: null })
    }
    // At checkout: someone attends, so the version is needed, and there is none.
    staffSave('2026-12-06T11:00:00Z', null)
    const orders = (await db.query('SELECT id FROM orders')).length
    const refused = await pressPay(orderBody(day(4), 'Hal Test', [], emailFor('hal')))
    expect([refused.status, refused.body.error?.details?.reason]).toEqual([409, 'waiver_unavailable'])
    expect((await db.query('SELECT id FROM orders')).length).toBe(orders)
    // The date set again: the same order goes through at it.
    staffSave('2026-12-06T12:00:00Z', '2026-12-06')
    const placed = await paidOrder(4, 'Hal Test', [])
    expect((await waiverOf(await guestRow(placed.orderId, 'Hal Test')))?.waiver_version).toBe('2026-12-06')
  })
})
