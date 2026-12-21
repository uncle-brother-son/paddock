import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BagQuoteOutput, WaiverViewOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails, WebsiteSettleOutput } from '@/contracts'
import { POST as customerOrderRoute } from '@/app/api/v1/customer/orders/route'
import { POST as customerQuoteRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { POST as waiverSignRoute } from '@/app/api/v1/shop/waivers/sign/route'
import { POST as waiverViewRoute } from '@/app/api/v1/shop/waivers/view/route'
import type { Db, Tx } from '@/server/db'
import { emailSettings, RESEND_EMAILS_URL, RESEND_TEST_SENDER, resendSender, sendOwedEmailsNow } from '@/server/email/resend'
import { signWaiverLink, waiverLinkFits } from '@/server/http/link-token'
import { finaliseOrder } from '@/server/rules/orders/finalise-order'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { signGuestWaiver } from '@/server/rules/waivers/guest-waiver'
import { WAIVER_WORDS } from '@/server/rules/orders/website-words'
import { runScheduledReconcile, type ScheduledDeps } from '@/server/scheduled'
import { reconcile } from '@/server/rules/orders/reconcile'
import { lapseSweep } from '@/server/rules/bookings/lapse-sweep'
import { insert } from '@/server/rules/testing/database'
import { ID, PROMO, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { composeEmail, type EmailConfig } from './compose'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest, type SendResult } from './drain'
import { EMAIL_MAX_ATTEMPTS, queueOrderEmails, type OutboxRow } from './outbox'
import type { PictureFetch } from './pictures'

// Brief W89f (the W89a plan's L13, L11, L12, 6.3, 6.4, 9.2, 9.5 bug 14; WQ135, WQ137): the emails a website order and a
// guest's waiver owe, through the outbox, on W89e's harness (order-view.test.ts: the replay's seed and live schema with
// migration 040, its clock at 10 Nov 2026 09:00, the fake Stripe, Turnstile and the Health & Safety version as
// stand-ins), through the routes as the site presses them. No real email: every send goes to a sender made here (and
// resendSender is refused a real fetch under vitest). Each test books its own day.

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

const SAM = '33000000-0000-4000-8000-00000000f101'
const SECRET = 'w89f-the-link-signing-secret-for-these-tests-only'
/**
 * W89f2 (WQ146): Sanity's answer for the cards' pictures, as the real read would give it, with real pictures of the
 * club's own Sanity (read 30 Nov 2026) so the previews show them: the harness's product ('mug') a hoodie's first
 * picture, its event ('full-moon') an event's, the gift card the robe of both its galleries. The plans have none (as
 * live): the welcome keeps its box unless a test says otherwise. No test reads the real Sanity.
 */
const SANITY_PLACE = { projectId: 'qx4gqx7t', dataset: 'production' }
const image = (ref: string, alt: string) => ({ kind: 'image', image: { ref, width: 1080, height: 1350, alt, crop: null, hotspot: null } })
const HOODIE = image('image-d3096b68a51d9a786281c1ef4fee0c6a3ce7113e-1080x1620-webp', 'Front')
const SAUNA = image('image-4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080-jpg', 'Sauna')
const ROBE = image('image-c44091d5758f1d641313fb3030e029108cb601de-1440x1840-jpg', 'A white Paddock robe hanging on horseshoe hooks against weathered wood')
const sanityAnswer = (params: Record<string, unknown>, plans: Record<string, unknown> = {}) => {
  const ids = (name: string): string[] => (params[name] as string[]) ?? []
  return {
    products: ids('products').filter((id) => id === 'mug').map((id) => ({ id, first: HOODIE })),
    events: ids('events').filter((id) => id === 'full-moon').map((id) => ({ id, first: SAUNA })),
    plans: ids('plans').filter((id) => id in plans).map((id) => ({ id, first: plans[id] })),
    // The same picture in both galleries (as live), told apart by its words, so a card shows its own format's.
    giftCard: params.giftCard ? { digital: ROBE, physical: { ...ROBE, image: { ...ROBE.image, alt: 'The physical gift card in its envelope' } } } : null,
  }
}
const pictureReads: Array<Record<string, unknown>> = []
const fakeSanity: PictureFetch = async (_query, params) => {
  pictureReads.push(params)
  return sanityAnswer(params)
}
const CONFIG: DrainConfig = { from: RESEND_TEST_SENDER, site: 'https://paddock.test', linkSecret: SECRET, clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test', sanity: SANITY_PLACE, pictureFetch: fakeSanity }

let environment: ReplayEnvironment
let db: Db
let stripe: FakeStripe

const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails | { reason: string; message: string } } } }
const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })
function post(urlPath: string, body: unknown, headers: Record<string, string>): Request {
  return new Request(`https://worker.test${urlPath}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const ORDER_ONLY = new Set(['agreed', 'confirmed', 'contact', 'payWith', 'saveCard'])
async function quote(body: Record<string, unknown>, as: string | null): Promise<BagQuoteOutput> {
  const bag = Object.fromEntries(Object.entries(body).filter(([key]) => !ORDER_ONLY.has(key)))
  const route = (as ? customerQuoteRoute : publicQuoteRoute) as (request: Request) => Promise<Response>
  const answer = await json<BagQuoteOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/bag-quote`, { mode: 'checkout', ...bag }, as ? { authorization: `Bearer ${as}` } : {})))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as BagQuoteOutput
}
async function placed(body: Record<string, unknown>, as: string | null): Promise<WebsiteOrderOutput> {
  const figures = await quote(body, as).then((answer) => ({ amountDue: answer.totals.total, toPay: answer.checkout?.toPay ?? '0.00' }))
  const headers: Record<string, string> = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token', ...(as ? { authorization: `Bearer ${as}` } : {}) }
  const route = (as ? customerOrderRoute : guestOrderRoute) as (request: Request) => Promise<Response>
  const answer = await json<WebsiteOrderOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/orders`, { agreed: { terms: true, safety: true }, ...body, confirmed: figures }, headers)))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as WebsiteOrderOutput
}
async function settle(order: WebsiteOrderOutput): Promise<Answer<WebsiteSettleOutput>> {
  return json<WebsiteSettleOutput>(await (guestSettleRoute as Route)(post(`/api/v1/shop/orders/${order.orderId}/settle`, { token: order.token }, {}), { params: Promise.resolve({ orderId: order.orderId }) }))
}
/** The customer confirms in the browser; the page settles. */
async function paid(order: WebsiteOrderOutput): Promise<void> {
  stripe.confirmCardPayment(order.payment?.paymentIntentId as string, { brand: 'visa', last4: '4242', wallet: null })
  expect((await settle(order)).body.data?.status).toBe('paid')
}
async function waiverPage(link: string): Promise<WaiverViewOutput | undefined> {
  return (await json<WaiverViewOutput>(await (waiverViewRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/waivers/view', { link }, {})))).body.data
}
async function signWaiver(link: string, version = gates.version ?? '', eventVersion?: string | null): Promise<Answer<WaiverViewOutput>> {
  const body = { link, agreed: true, version, ...(eventVersion === undefined ? {} : { eventVersion }) }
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
const emailFor = (tag: string) => `w89f-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`
const address = { firstName: 'Ann', lastName: 'Guestly', line1: '12 Market Street', city: 'Hebden Bridge', postcode: 'hx7 6aa' }

/** The outbox rows of an order, by key's kind. */
/** The first row of a kind (and of a waiver's row kind, or to an address), for the previews. */
const PICK_SQL = `SELECT key FROM email_outbox WHERE kind = $1 AND ($2::text IS NULL OR details->>'row' = $2) AND ($3::text IS NULL OR recipient = $3) ORDER BY created_at LIMIT 1`
/** One row as the sender claims it (outbox.ts), by its key. */
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
const rowsOf = async (orderId: string) =>
  db.query<{ key: string; kind: string; recipient: string | null; sent: boolean; skipped_reason: string | null; attempts: number; given_up: boolean; provider_id: string | null; last_error: string | null }>(
    `SELECT key, kind, recipient, sent_at IS NOT NULL AS sent, skipped_reason, attempts, given_up_at IS NOT NULL AS given_up, provider_id, last_error
       FROM email_outbox WHERE order_id = $1::uuid ORDER BY kind, key`,
    [orderId]
  )
const guestRow = async (orderId: string, name: string): Promise<string> =>
  (await db.query<{ id: string }>(`SELECT g.id FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1 AND l.item_type = 'booking' AND g.guest_name = $2`, [orderId, name]))[0]?.id as string

/** A sender that records each request and answers as told (sent, with an id, unless `answer` says otherwise). */
function recordingSender(answer?: (request: SendRequest, n: number) => Promise<SendResult> | SendResult) {
  const sent: SendRequest[] = []
  const sender: EmailSender = {
    async send(request) {
      sent.push(request)
      return answer ? answer(request, sent.length) : { outcome: 'sent', id: `re_${sent.length}` }
    },
  }
  return { sender, sent }
}
/** Every owed row due now (a test moves the next try forward instead of waiting for it). */
const dueNow = () => db.query("UPDATE email_outbox SET next_attempt_at = now() - interval '1 second' WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL")
/** Ends every row left owed by earlier tests, so the schedule's run in a test sees only its own. */
const endOthers = () => db.query("UPDATE email_outbox SET skipped_reason = 'ended by the test' WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL")

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  stripe = new FakeStripe()
  gates.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', 'website_orders,card_moves')
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'); SET ROLE paddock_worker;`)
  await seed(db, stripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])
  for (let n = 0; n < 18; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-0000000089${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
  await db.query("UPDATE addons SET sanity_addon_id = 'towel', name = 'One Towel Hire' WHERE id = $1", [ID.addon])
  // Figma's names, so the previews read as Figma does.
  await db.query("UPDATE service_types SET name = 'Contrast Therapy' WHERE id = $1", [ID.serviceType])
  await db.query("UPDATE products SET name = 'The Paddock Mug' WHERE id = $1", [ID.mug])
  await db.query("UPDATE events SET sanity_event_id = 'full-moon', has_extra_waiver = true, extra_waiver_version = 'ew-2026-11' WHERE id = $1", [ID.event])
  await db.query("UPDATE membership_plans SET sanity_plan_id = 'core-plan' WHERE id = $1", [ID.plan])
  await db.query("UPDATE products SET sanity_product_id = 'mug' WHERE id = $1", [ID.mug])
  await db.query("UPDATE gift_card_types SET sanity_gift_card_type_id = 'gift-card' WHERE id = $1", [ID.giftCardType])
  await db.query("INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-W89F7731', 'monetary', '5.00', '5.00', 'customer_purchase', '2030-01-01')")
})
afterAll(() => environment.stop())

describe('W89f: what a website order owes (L13), written with T2', () => {
  let order: WebsiteOrderOutput
  beforeAll(async () => {
    order = await placed(
      {
        bookings: [booking(day(1), [you('Ann Guestly'), guest('Jim Test')], { addOns: [{ addOn: 'towel', quantity: 1 }] })],
        products: [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }],
        giftCards: [
          { lineId: 'g1', giftCard: 'gift-card', format: 'digital', amount: '60.00', recipient: { name: 'Sam Friend', email: 'sam.friend@example.test', message: 'Happy birthday' } },
          { lineId: 'g2', giftCard: 'gift-card', format: 'digital', amount: '25.00', recipient: null },
        ],
        codes: ['PWC-W89F7731'],
        delivery: { method: 'deliver', address },
        postageMethod: 'standard',
        contact: { email: emailFor('ann') },
      },
      null
    )
  })

  it('nothing before the order is paid; once paid, one row per email, each to its address: the confirmation, the guest who gave an email, each digital gift card (to its recipient, or the buyer), the staff\'s new order to fulfil', async () => {
    expect(await rowsOf(order.orderId)).toEqual([])
    await paid(order)
    const rows = await rowsOf(order.orderId)
    const [buyer] = await db.query<{ email: string }>('SELECT c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1', [order.orderId])
    const cards = await db.query<{ id: string; recipient_email: string | null }>("SELECT gc.id, gc.recipient_email FROM order_line_items l JOIN gift_cards gc ON gc.id = l.gift_card_id WHERE l.order_id = $1 ORDER BY gc.original_value DESC", [order.orderId])
    const jim = await guestRow(order.orderId, 'Jim Test')
    expect(rows.map((row) => [row.key, row.recipient]).sort()).toEqual(
      [
        [`gift_card:${cards[0]?.id}`, 'sam.friend@example.test'],
        [`gift_card:${cards[1]?.id}`, buyer?.email],
        [`guest_waiver:${jim}`, 'jim@example.test'],
        [`order_confirmation:${order.orderId}`, buyer?.email],
        [`staff_new_order:${order.orderId}`, null],
      ].sort()
    )
    // The account holder's own place owes nothing (signed at checkout); nothing sent yet (no Resend key in tests).
    expect(rows.every((row) => !row.sent && row.attempts === 0)).toBe(true)
  })

  it('written again (settle pressed again, T2 or the queue run twice): the same rows, no second copy', async () => {
    const before = await rowsOf(order.orderId)
    expect((await settle(order)).body.data?.status).toBe('paid')
    expect(await db.transaction((tx: Tx) => queueOrderEmails(tx, order.orderId))).toEqual([])
    expect(await rowsOf(order.orderId)).toEqual(before)
  })

  it("plan 9.5 bug 14: T2 that rolls back after its writes owes nothing; the order stays pending, and the next settle writes the rows once", async () => {
    const next = await placed({ bookings: [booking(day(2), [you('Bo Rollback'), guest('Cy Rollback')])], contact: { email: emailFor('bo') } }, null)
    stripe.confirmCardPayment(next.payment?.paymentIntentId as string)
    const paymentIntent = await stripe.paymentIntents.retrieve(next.payment?.paymentIntentId as string, { expand: ['latest_charge'] })
    // A fault after every T2 write, before its commit.
    const failing = Object.assign(Object.create(db) as Db, {
      transaction: <T>(work: (tx: Tx) => Promise<T>) =>
        db.transaction(async (tx: Tx) => {
          await work(tx)
          throw new Error('A fault after T2 wrote everything.')
        }),
    })
    await expect(finaliseOrder(failing, next.orderId, paymentIntent, { actor: { type: 'system', id: null }, requestId: 'w89f-rollback' })).rejects.toThrow(/after T2 wrote/)
    expect(await rowsOf(next.orderId)).toEqual([])
    expect((await db.query<{ s: string }>('SELECT payment_status AS s FROM orders WHERE id = $1', [next.orderId]))[0]?.s).toBe('pending')
    // The account holder's own place never owes an invite, even unsigned and with an email on it (plant P04: the guard
    // behind the waiver and email checks).
    await db.query("UPDATE booking_guests SET waiver_accepted = false, guest_email = 'bo@example.test' WHERE guest_type = 'account_holder' AND booking_id IN (SELECT booking_id FROM order_line_items WHERE order_id = $1)", [next.orderId])
    expect((await settle(next)).body.data?.status).toBe('paid')
    expect((await rowsOf(next.orderId)).map((row) => row.kind)).toEqual(['guest_waiver', 'order_confirmation'])
  })

  it('an order with nothing to pay is paid in T1 and owes its emails there, in the same transaction', async () => {
    const covered = await placed({ bookings: [booking(day(3), [you('Sam Test')])], storeCredit: { amount: '20.00' } }, SAM)
    expect([covered.status, covered.payment]).toEqual(['paid', null])
    expect((await rowsOf(covered.orderId)).map((row) => row.kind)).toEqual(['order_confirmation'])
  })

  it('a staff order owes nothing: the outbox is the website\'s (WQ137)', async () => {
    const staffOrders = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM email_outbox x JOIN orders o ON o.id = x.order_id WHERE o.order_source <> 'online'")
    expect(staffOrders[0]?.n).toBe(0)
  })
})

describe('W89f: sending (drain.ts), after commit and by the schedule', () => {
  it('each owed email sent once, under its own key as Resend\'s Idempotency-Key, from the test sender, replies to the club; a second run sends nothing', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(4), [you('Dee Sender'), guest('Eve Sender')])], contact: { email: emailFor('dee') } }, null)
    await paid(order)
    const { sender, sent } = recordingSender()
    const first = await drainOutbox(db, sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
    expect(first).toMatchObject({ claimed: 2, sent: 2, failed: 0 })
    const rows = await rowsOf(order.orderId)
    expect(sent.map((one) => one.key).sort()).toEqual(rows.map((row) => row.key).sort())
    expect(sent.every((one) => one.from === RESEND_TEST_SENDER && one.replyTo === 'hello@paddock.test')).toBe(true)
    expect(rows.map((row) => [row.sent, row.attempts, row.provider_id?.startsWith('re_')])).toEqual([
      [true, 1, true],
      [true, 1, true],
    ])
    expect(await drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 20 })).toMatchObject({ claimed: 0 })
    expect(sent).toHaveLength(2)
  })

  it('9.3 race: the drain after commit and the schedule at once send each email once (the second takes only the rows the first hasn’t come to)', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(5), [you('Fay Race'), guest('Gil Race'), guest('Hal Race')])], contact: { email: emailFor('fay') } }, null)
    await paid(order)
    const inner = recordingSender()
    let raced: Awaited<ReturnType<typeof drainOutbox>> | null = null
    const outer = recordingSender(async (_request, n) => {
      // The schedule runs while the press's own drain is sending its first email.
      if (n === 1) raced = await drainOutbox(db, inner.sender, CONFIG, { filter: { all: true }, limit: 50 })
      return { outcome: 'sent', id: `re_outer_${n}` }
    })
    await drainOutbox(db, outer.sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
    expect(raced).toMatchObject({ claimed: 2, sent: 2 })
    expect([outer.sent.length, inner.sent.length]).toEqual([1, 2])
    const rows = await rowsOf(order.orderId)
    expect([...outer.sent, ...inner.sent].map((one) => one.key).sort()).toEqual(rows.map((row) => row.key).sort())
    expect(rows.every((row) => row.sent && row.attempts === 1)).toBe(true)
  })

  it('the 5-minute schedule sends what is owed, from its own env (no process.env), after reconcile', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(6), [you('Ida Schedule')])], contact: { email: emailFor('ida') } }, null)
    await paid(order)
    const { sender, sent } = recordingSender()
    const logged: Array<Record<string, unknown>> = []
    const deps: ScheduledDeps = {
      openDb: () => Object.assign(Object.create(db) as Db, { close: async () => {} }),
      stripe: () => stripe as never,
      log: (entry) => logged.push(entry),
      reconcile,
      lapseSweep,
      emailSender: () => sender,
    }
    const env = { HYPERDRIVE: { connectionString: 'postgres://hyperdrive.test/paddock' }, STRIPE_SECRET_KEY: 'sk_test_w89f', RESEND_API_KEY: 're_test_w89f', LINK_SIGNING_SECRET: SECRET, EMAIL_SITE_URL: 'https://paddock.test/' }
    await runScheduledReconcile(env, Date.now(), deps)
    expect(sent.map((one) => one.key)).toEqual([`order_confirmation:${order.orderId}`])
    expect(sent[0]?.html).toContain(`https://paddock.test/checkout/confirmation/${order.orderId}#token=`)
    expect(logged.find((entry) => entry['event'] === 'email.run')).toMatchObject({ claimed: 1, sent: 1 })
    // No key: the run sends nothing and logs nothing about email.
    const quiet = recordingSender()
    await endOthers()
    await runScheduledReconcile({ ...env, RESEND_API_KEY: undefined }, Date.now(), { ...deps, emailSender: () => quiet.sender })
    expect(quiet.sent).toEqual([])
  })

  it('a failing send is tried again later (5, 10, 20, 40, 80 minutes), then given up after the sixth and listed for staff; a refusal for good is given up at once', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(7), [you('Jo Fails')])], contact: { email: emailFor('jo') } }, null)
    await paid(order)
    const failing = recordingSender(() => ({ outcome: 'failed', error: 'Resend 500 application_error: down', retry: true }))
    const waits: number[] = []
    for (let n = 1; n <= EMAIL_MAX_ATTEMPTS; n += 1) {
      await drainOutbox(db, failing.sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
      const [row] = await db.query<{ attempts: number; given_up: boolean; wait: number }>(
        'SELECT attempts, given_up_at IS NOT NULL AS given_up, round(extract(epoch FROM next_attempt_at - now()) / 60)::int AS wait FROM email_outbox WHERE order_id = $1',
        [order.orderId]
      )
      expect([row?.attempts, row?.given_up]).toEqual([n, n === EMAIL_MAX_ATTEMPTS])
      waits.push(row?.wait as number)
      // Not due yet: a run now sends nothing.
      expect(await drainOutbox(db, failing.sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })).toMatchObject({ claimed: 0 })
      await dueNow()
    }
    expect(waits.slice(0, 5)).toEqual([5, 10, 20, 40, 80])
    expect(failing.sent).toHaveLength(6)
    const warning = (await stuckList(db)).warnings.find((one) => one.id === order.orderId)
    expect(warning?.kind).toBe('order')
    expect(warning?.warning).toMatch(/^We couldn't send the order confirmation to w89f-jo-.*@example\.test after 6 tries\. The last try said: Resend 500 application_error: down\. Check the address/)

    const bad = await placed({ bookings: [booking(day(8), [you('Kay Badaddress')])], contact: { email: emailFor('kay') } }, null)
    await paid(bad)
    const refusing = recordingSender(() => ({ outcome: 'failed', error: 'Resend 422 validation_error: Invalid `to` field', retry: false }))
    await drainOutbox(db, refusing.sender, CONFIG, { filter: { orderId: bad.orderId }, limit: 20 })
    expect((await rowsOf(bad.orderId)).map((row) => [row.attempts, row.given_up])).toEqual([[1, true]])
  })

  it("Resend's answers: busy with the same key is let go, uncounted; no answer is a counted try, noted on the row; past the press's time the rest are left for the schedule", async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(9), [you('Lu Answers'), guest('Max Answers')])], contact: { email: emailFor('lu') } }, null)
    await paid(order)
    const sender = recordingSender(async (_request, n) => {
      if (n === 1) return { outcome: 'busy', detail: 'concurrent_idempotent_requests' }
      throw new Error('socket hang up')
    })
    await drainOutbox(db, sender.sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
    const rows = await db.query<{ sent: boolean; attempts: number; provider_id: string | null; last_error: string | null; soon: boolean; unanswered: string | null }>(
      "SELECT sent_at IS NOT NULL AS sent, attempts, provider_id, last_error, next_attempt_at <= now() + interval '61 seconds' AS soon, details->>'unanswered' AS unanswered FROM email_outbox WHERE order_id = $1 ORDER BY attempts DESC",
      [order.orderId]
    )
    expect(rows.map((row) => [row.sent, row.attempts, row.provider_id, row.unanswered])).toEqual([
      [false, 1, null, 'true'],
      [false, 0, null, null],
    ])
    expect(rows[0]?.last_error).toMatch(/^No answer from Resend: Error: socket hang up/)
    expect(rows[1]?.soon).toBe(true)

    await endOthers()
    const late = await placed({ bookings: [booking(day(10), [you('Ola Late'), guest('Pat Late')])], contact: { email: emailFor('ola') } }, null)
    await paid(late)
    let clock = 1_000
    const slow = recordingSender(() => {
      clock += 7_000
      return { outcome: 'sent', id: 're_slow' }
    })
    const result = await drainOutbox(db, slow.sender, CONFIG, { filter: { orderId: late.orderId }, limit: 20, deadline: 6_000, now: () => clock })
    expect([result.claimed, result.sent, slow.sent.length]).toEqual([1, 1, 1])
    expect((await rowsOf(late.orderId)).map((row) => [row.sent, row.attempts]).sort()).toEqual([
      [false, 0],
      [true, 1],
    ])
  })

  it('W90b2 S6: Resend\'s "this key was used on a different request" counts as sent only when an earlier try of that row had no answer; with every earlier try answered it is a failed try, and ends on the staff list', async () => {
    await endOthers()
    // What resendSender reads Resend's 409 `invalid_idempotent_request` as (below, "Resend from the Worker").
    const USED: SendResult = { outcome: 'sent_before', detail: 'This idempotency key has already been used on a request that had a different payload.' }
    const DOWN: SendResult = { outcome: 'failed', error: 'Resend 500 application_error: down', retry: true }
    const rowOf = async (orderId: string) =>
      (
        await db.query<{ sent: boolean; attempts: number; given_up: boolean; last_error: string | null; unanswered: string | null; row: string | null }>(
          "SELECT sent_at IS NOT NULL AS sent, attempts, given_up_at IS NOT NULL AS given_up, last_error, details->>'unanswered' AS unanswered, details->>'row' AS row FROM email_outbox WHERE order_id = $1",
          [orderId]
        )
      )[0]
    const run = (orderId: string, sender: EmailSender) => drainOutbox(db, sender, CONFIG, { filter: { orderId }, limit: 20 })
    const ordered = async (session: string, name: string) => {
      const order = await placed({ bookings: [booking(session, [you(name)])], contact: { email: emailFor(name.split(' ')[0]?.toLowerCase() ?? 'x') } }, null)
      await paid(order)
      return order.orderId
    }

    // 1. Every earlier try was answered: Resend refused it (a 500). If Resend keeps a refused request's key, the next
    //    try, which differs (a picture read this time and not last), is answered "key used": nothing was ever sent.
    const answered = await ordered(day(0), 'Rae Answered')
    const refusing = recordingSender((_request, n) => (n === 1 ? DOWN : USED))
    await run(answered, refusing.sender)
    expect(await rowOf(answered)).toMatchObject({ sent: false, attempts: 1, unanswered: null })
    await dueNow()
    expect(await run(answered, refusing.sender)).toMatchObject({ sent: 0, failed: 1, givenUp: 0 })
    const refused = await rowOf(answered)
    expect(refused).toMatchObject({ sent: false, attempts: 2, given_up: false, unanswered: null })
    expect(refused?.last_error).toBe(`Resend says this email's key was used on a different request, and every earlier try was answered as not sent, so nothing is known to have gone: ${USED.detail}`)
    // Tried again as any failed try is, and given up at the sixth: listed for staff, never quietly "sent".
    for (let n = 3; n <= EMAIL_MAX_ATTEMPTS; n += 1) {
      await dueNow()
      await run(answered, refusing.sender)
    }
    expect(await rowOf(answered)).toMatchObject({ sent: false, attempts: EMAIL_MAX_ATTEMPTS, given_up: true })
    expect((await stuckList(db)).warnings.find((one) => one.id === answered)?.warning).toMatch(/^We couldn't send the order confirmation to w89f-rae-.*@example\.test after 6 tries\. The last try said: Resend says this email's key was used on a different request/)

    // 2. An earlier try had no answer (Resend may have taken it): noted on the row, and "key used" then means it went.
    const unheard = await ordered(day(0), 'Sol Unheard')
    const silent = recordingSender((_request, n) => {
      if (n === 1) throw new Error('The operation was aborted due to timeout')
      return USED
    })
    await run(unheard, silent.sender)
    expect(await rowOf(unheard)).toMatchObject({ sent: false, attempts: 1, unanswered: 'true' })
    await dueNow()
    expect(await run(unheard, silent.sender)).toMatchObject({ sent: 1, failed: 0 })
    const went = await rowOf(unheard)
    expect(went).toMatchObject({ sent: true, attempts: 2, given_up: false })
    expect(went?.last_error).toBe(`Resend had this key already, from a try that had no answer: ${USED.detail}`)

    // 3. The note stays on the row through a later answered failure, and keeps what the row already held.
    const waiver = await placed({ bookings: [booking(day(17), [you('Tam Mixed'), guest('Uli Mixed')])], contact: { email: emailFor('tam') } }, null)
    await paid(waiver)
    const uli = await guestRow(waiver.orderId, 'Uli Mixed')
    const mixed = recordingSender((_request, n) => {
      if (n === 1) throw new Error('socket hang up')
      return n === 2 ? DOWN : USED
    })
    const invite = { key: `guest_waiver:${uli}` }
    for (let n = 1; n <= 3; n += 1) {
      await drainOutbox(db, mixed.sender, CONFIG, { filter: invite, limit: 5 })
      await dueNow()
    }
    expect((await db.query<{ sent: boolean; details: unknown }>('SELECT sent_at IS NOT NULL AS sent, details FROM email_outbox WHERE key = $1', [invite.key]))[0]).toEqual({ sent: true, details: { row: 'guest', unanswered: true } })

    // 4. A sender that stopped part way (the Worker ended mid-send): its claim ran out with nothing written back. It may
    //    have sent its request, so the row is noted as it is claimed again, and "key used" means it went.
    const stopped = await ordered(day(17), 'Val Stopped')
    await db.query("UPDATE email_outbox SET attempts = 1, claimed_until = now() - interval '1 second' WHERE order_id = $1", [stopped])
    const after = recordingSender(() => USED)
    expect(await run(stopped, after.sender)).toMatchObject({ claimed: 1, sent: 1 })
    expect(await rowOf(stopped)).toMatchObject({ sent: true, attempts: 2, unanswered: 'true' })
    // A row claimed for the first time, or again after a try that recorded how it went, carries no such note.
    const fresh = await ordered(day(0), 'Wim Fresh')
    await run(fresh, recordingSender(() => DOWN).sender)
    await dueNow()
    await run(fresh, recordingSender(() => DOWN).sender)
    expect(await rowOf(fresh)).toMatchObject({ sent: false, attempts: 2, unanswered: null })
  })

  /** Nothing owed but copies of a customer's data under these keys, the first owed the longest. Gone when the test ends: the tests below read every email there is. */
  async function onlyCopiesOwed(...keys: string[]): Promise<void> {
    await endOthers()
    onTestFinished(async () => void (await environment.database.pg.exec("RESET ROLE; DELETE FROM email_outbox WHERE key LIKE 'w92o3-%'; SET ROLE paddock_worker;")))
    for (const [at, key] of keys.entries()) {
      await db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient, next_attempt_at) VALUES ($1, 'data_export', $2, 'sam@example.com', now() - make_interval(mins => $3::int))", [key, ID.customer, keys.length - at])
    }
  }

  it('W92o3 (S6): a run takes no more than its count, the ones owed longest first; the rest are the next run’s, with no try used', async () => {
    await onlyCopiesOwed('w92o3-first', 'w92o3-second', 'w92o3-third')
    const { sender, sent } = recordingSender()
    const run = () => drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 2 })
    expect(await run()).toMatchObject({ claimed: 2, sent: 2 })
    expect(sent.map((one) => one.key)).toEqual(['w92o3-first', 'w92o3-second'])
    expect(await db.query("SELECT attempts, claimed_until FROM email_outbox WHERE key = 'w92o3-third'")).toEqual([{ attempts: 0, claimed_until: null }])
    expect(await run()).toMatchObject({ claimed: 1, sent: 1 })
  })

  it('W92o3 (S6): an email that stops its sender each time is given up the seventh time it is picked up, and listed for staff; the ones behind it go at the next run, and lose no try to it', async () => {
    await onlyCopiesOwed('w92o3-too-big', 'w92o3-behind-it', 'w92o3-last')
    /** A run of the schedule whose Worker runs out of memory at the first one: nothing after it happens, and nothing is recorded. Its claims then run out. */
    const runThatStops = async (): Promise<string[]> => {
      const asked: string[] = []
      await new Promise<void>((over, failed) => {
        const sender: EmailSender = {
          send: ({ key }) => {
            asked.push(key)
            if (key !== 'w92o3-too-big') return Promise.resolve({ outcome: 'sent', id: `re_${key}` })
            over()
            return new Promise(() => {})
          },
        }
        drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 50 }).then(() => over(), failed)
      })
      await db.query("UPDATE email_outbox SET claimed_until = now() - interval '1 second' WHERE claimed_until IS NOT NULL")
      return asked
    }
    const asked: string[][] = []
    for (let n = 1; n <= EMAIL_MAX_ATTEMPTS; n += 1) asked.push(await runThatStops())
    const how = () => db.query("SELECT key, attempts, sent_at IS NOT NULL AS sent, given_up_at IS NOT NULL AS given_up, last_error FROM email_outbox WHERE key LIKE 'w92o3-%' ORDER BY next_attempt_at")
    const others = ['w92o3-behind-it', 'w92o3-last'].map((key) => ({ key, attempts: 1, sent: true, given_up: false, last_error: null }))
    expect(await how()).toEqual([{ key: 'w92o3-too-big', attempts: 6, sent: false, given_up: false, last_error: null }, ...others])
    const listed = async () => (await stuckList(db)).warnings.map((one) => one.warning).filter((words) => words.includes('the copy of their data'))
    expect(await listed()).toEqual([])

    // The seventh: not tried again, and staff are told who to contact.
    const { sender, sent } = recordingSender()
    expect(await drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 50 })).toEqual({ claimed: 1, sent: 0, skipped: 0, failed: 0, givenUp: 1, busy: 0 })
    expect(sent).toEqual([])
    const said = 'nothing, because it stopped part way. The email may or may not have gone'
    expect(await how()).toEqual([{ key: 'w92o3-too-big', attempts: 6, sent: false, given_up: true, last_error: said }, ...others])
    expect(await listed()).toEqual([`We couldn't send the copy of their data a customer asked for to sam@example.com after 6 tries. The last try said: ${said}. Check the address with the customer and send them what they need by hand, or tell a manager.`])
    expect(await drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 50 })).toMatchObject({ claimed: 0, givenUp: 0 })
    // It was owed first, and held the others up by one run, not by six.
    expect(asked).toEqual([['w92o3-too-big'], ['w92o3-behind-it', 'w92o3-last', 'w92o3-too-big'], ...Array.from({ length: 4 }, () => ['w92o3-too-big'])])
  })

  it('the routes send after commit only when a Resend key is set; without one the rows wait (and no test can reach Resend)', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(11), [you('Quin Routes')])], contact: { email: emailFor('quin') } }, null)
    await paid(order)
    expect((await rowsOf(order.orderId)).map((row) => row.sent)).toEqual([false])
    const { sender, sent } = recordingSender()
    expect(await sendOwedEmailsNow(db, { orderId: order.orderId }, { env: { LINK_SIGNING_SECRET: SECRET } })).toBeNull()
    expect(await sendOwedEmailsNow(db, { orderId: order.orderId }, { env: { RESEND_API_KEY: 're_test', LINK_SIGNING_SECRET: SECRET }, sender })).toMatchObject({ sent: 1 })
    expect(sent[0]?.key).toBe(`order_confirmation:${order.orderId}`)
    expect(() => resendSender({ apiKey: 're_test' })).toThrow(/No real email is sent from a test/)
  })
})

describe('W89f: what the emails hold', () => {
  const composed = async (row: OutboxRow, config: EmailConfig = CONFIG) => composeEmail(db, row, config)
  const claimed = async (key: string): Promise<OutboxRow> => {
    const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
    if (!row) throw new Error(`No outbox row ${key}`)
    return row
  }

  it("L12: a gift card's code is in its own email and in no other: not the confirmation (the code that paid only by its last four), not the staff's, not a waiver invite", async () => {
    await endOthers()
    const order = await placed(
      {
        bookings: [booking(day(12), [you('Rae Codes'), guest('Sol Codes')])],
        products: [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }],
        giftCards: [{ lineId: 'g', giftCard: 'gift-card', format: 'digital', amount: '40.00', recipient: { name: 'Tia Gift', email: 'tia@example.test', message: 'For you' } }],
        delivery: { method: 'collect' },
        contact: { email: emailFor('rae') },
      },
      null
    )
    await paid(order)
    const [bought] = await db.query<{ id: string; code: string }>("SELECT gc.id, gc.code FROM order_line_items l JOIN gift_cards gc ON gc.id = l.gift_card_id WHERE l.order_id = $1", [order.orderId])
    const all = await rowsOf(order.orderId)
    expect(all.map((row) => row.kind)).toEqual(['gift_card', 'guest_waiver', 'order_confirmation', 'staff_new_order'])
    for (const row of all) {
      const made = await composed(await claimed(row.key))
      if (made.kind !== 'email') throw new Error(`${row.key} made no email: ${JSON.stringify(made)}`)
      const whole = `${made.email.subject}\n${made.email.html}\n${made.email.text}\n${made.email.attachments.map((file) => file.content).join('\n')}`
      if (row.kind === 'gift_card') {
        expect(whole).toContain(bought?.code)
        expect(made.email.to).toBe('tia@example.test')
        expect(made.email.html).toContain('For you')
      } else {
        expect(whole).not.toContain(bought?.code as string)
        expect(whole).not.toMatch(/PWC-[A-Z0-9]{4,}/)
      }
    }
    // The code that paid (the earlier order's) appears only by its last four.
    const first = (await db.query<{ order_id: string }>("SELECT order_id FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id WHERE gc.code = 'PWC-W89F7731'"))[0]?.order_id as string
    const confirmation = await composed(await claimed(`order_confirmation:${first}`))
    if (confirmation.kind !== 'email') throw new Error('no confirmation')
    expect(confirmation.email.html).toContain('Gift card •••• 7731')
    expect(`${confirmation.email.html}${confirmation.email.text}`).not.toContain('PWC-W89F7731')
  })

  it("the order confirmation, as Figma draws it: the words, the order number, View your order and Download receipt by the order's link, Get help by email, each card, the totals and the card; Before you arrive, Make a day of it and Find us with a session (W141: Guest waivers with or without guests); the tracking line only when something is posted; an .ics for the session", async () => {
    const [first] = await db.query<{ order_id: string; number: string }>("SELECT r.order_id, 'PAD-' || o.order_number AS number FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id JOIN orders o ON o.id = r.order_id WHERE gc.code = 'PWC-W89F7731'")
    const made = await composed(await claimed(`order_confirmation:${first?.order_id}`))
    if (made.kind !== 'email') throw new Error('no email')
    const html = made.email.html.replaceAll('&amp;', '&')
    expect(made.email.subject).toBe(`Your order ${first?.number} at The Paddock`)
    for (const words of [
      'Thanks for your order',
      'Here’s everything in your order.',
      'We’ll email you tracking details when your delivery is on its way.',
      `Order number: ${first?.number}`,
      'Your place',
      '(Waiver sent to jim@example.test)',
      'Towel',
      'Standard UK Delivery',
      'Sent to Sam Friend at sam.friend@example.test with your message',
      'Subtotal',
      'Total paid',
      '(Visa •••• 4242)',
      'Before you arrive:',
      // W141 (WQ521): the client's points (each label in bold), then Make a day of it, before Find us.
      '<strong style="font-weight:700">Guest waivers:</strong> Please ensure that everyone attending has completed their waiver before arriving.',
      'Make a day of it',
      'Find us at:',
      'The Paddock, Old Town, Hebden Bridge, HX7 8SW',
      'If you have any questions, you can contact us by replying to this email.',
      '©2026 The Paddock Wellness Club',
    ]) {
      expect(html).toContain(words)
    }
    // W90b2 (the W90b review's S5): the order's link token goes after "#", which never leaves the browser.
    expect(html).toMatch(new RegExp(`href="https://paddock.test/checkout/confirmation/${first?.order_id}#token=v1\\.\\d+\\.[A-Za-z0-9_-]{43}"`))
    expect(html).toMatch(new RegExp(`href="https://paddock.test/checkout/confirmation/${first?.order_id}/receipt#token=v1\\.\\d+\\.[A-Za-z0-9_-]{43}"`))
    // No link in the email, and no line of its plain text, has a token anywhere a request would carry it (the path or
    // the query): what a browser sends for each link is the link without its fragment.
    const TOKEN_SHAPE = /v1\.\d{9,12}\.[A-Za-z0-9_-]{43}/
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1] as string)
    expect(links.filter((link) => TOKEN_SHAPE.test(link))).toHaveLength(links.filter((link) => link.includes('/checkout/confirmation/')).length)
    expect(links.filter((link) => TOKEN_SHAPE.test(link)).length).toBeGreaterThanOrEqual(2)
    for (const link of links) expect(link.split('#')[0], link).not.toMatch(TOKEN_SHAPE)
    for (const link of made.email.text.match(/https?:\/\/\S+/g) ?? []) expect(link.split('#')[0], link).not.toMatch(TOKEN_SHAPE)
    expect(`${html}${made.email.text}`).not.toMatch(/[?&]token=/)
    expect(html).toContain(`href="mailto:hello@paddock.test?subject=Help%20with%20order%20${first?.number}"`)
    expect(html).not.toMatch(/Terms|Privacy|<style|<script|class="/)
    expect(made.email.attachments.map((file) => [file.filename, file.contentType])).toEqual([['contrast-therapy.ics', 'text/calendar; charset=utf-8; method=PUBLISH']])
    expect(made.email.attachments[0]?.content).toContain('DTSTART:20261116T100000Z')
    // The same email on every try: its link is signed as at the row's own time.
    const again = await composed(await claimed(`order_confirmation:${first?.order_id}`))
    expect(again.kind === 'email' && again.email.html).toBe(made.email.html)

    // A session only, nothing posted, no guests: no tracking line; Find us still there. W141 (WQ521): Guest waivers too
    // (the client's words are for everyone), and the old guests-only line nowhere.
    const plain = await placed({ bookings: [booking(day(13), [you('Uma Plain')])], contact: { email: emailFor('uma') } }, null)
    await paid(plain)
    const plainMade = await composed(await claimed(`order_confirmation:${plain.orderId}`))
    if (plainMade.kind !== 'email') throw new Error('no email')
    expect(plainMade.email.html).not.toContain('tracking details')
    expect(plainMade.email.html).not.toContain('Your guests need to sign')
    expect(plainMade.email.html).toContain('Guest waivers:</strong> Please ensure that everyone attending')
    expect(plainMade.email.html).toContain('Find us at:')
  })

  it("a products-only order has no Before you arrive or Find us; the staff's email lists what to send and where, to the club's address", async () => {
    await endOthers()
    const order = await placed({ products: [{ lineId: 'm', product: 'mug', size: null, quantity: 2 }], delivery: { method: 'deliver', address }, postageMethod: 'express', contact: { email: emailFor('vic') } }, null)
    await paid(order)
    const confirmation = await composed(await claimed(`order_confirmation:${order.orderId}`))
    if (confirmation.kind !== 'email') throw new Error('no email')
    expect(confirmation.email.html).not.toMatch(/Before you arrive|Find us at/)
    expect(confirmation.email.html).toContain('Express UK Delivery')
    const staff = await composed(await claimed(`staff_new_order:${order.orderId}`))
    if (staff.kind !== 'email') throw new Error('no email')
    expect(staff.email.to).toBe('orders@paddock.test')
    expect(staff.email.html).toMatch(/× 2/)
    expect(staff.email.html).toContain('12 Market Street')
    expect(staff.email.html).not.toContain('replying to this email')
    // No club address set for new orders: a fault, tried again (listed if it stays).
    expect(await composed(await claimed(`staff_new_order:${order.orderId}`), { ...CONFIG, staffAddress: null })).toMatchObject({ kind: 'fault', retry: true })
    // A gift card voided before its email went: nothing is sent.
    const giftKey = (await rowsOf((await db.query<{ order_id: string }>("SELECT r.order_id FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id WHERE gc.code = 'PWC-W89F7731'"))[0]?.order_id as string)).find((one) => one.recipient === 'sam.friend@example.test')?.key as string
    const giftId = giftKey.split(':')[1] as string
    await db.query('UPDATE gift_cards SET voided = true WHERE id = $1', [giftId])
    try {
      expect(await composed(await claimed(giftKey))).toEqual({ kind: 'skip', reason: 'gift_card_voided' })
    } finally {
      await db.query('UPDATE gift_cards SET voided = false WHERE id = $1', [giftId])
    }
    // No signing secret: no email with a link can be made.
    expect(await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, linkSecret: null })).toMatchObject({ kind: 'fault', retry: true })
  })

  it('a membership bought (W89f2, WQ147): the welcome shows the plan on the confirmation\'s card: its name and tag, the billing, the credits, the next payment, the card that renews it and the minimum term; the box empty (no plan has a picture), or the plan\'s picture once it has one', async () => {
    await endOthers()
    const order = await placed(
      {
        membership: { membershipPlan: 'core-plan', billing: 'monthly' },
        buyer: { firstName: 'Wren', lastName: 'Member', dateOfBirth: '1990-04-04' },
        agreed: { terms: true, safety: true, membership: true },
        contact: { email: emailFor('wren') },
      },
      null
    )
    stripe.confirmCardPayment(order.payment?.paymentIntentId as string, { brand: 'visa', last4: '4242', wallet: null })
    expect((await settle(order)).body.data?.status).toBe('paid')
    const welcome = (await rowsOf(order.orderId)).find((row) => row.kind === 'membership_welcome')
    expect(welcome).toBeDefined()
    const made = await composed(await claimed(welcome?.key as string))
    if (made.kind !== 'email') throw new Error('no email')
    expect(made.email.subject).toBe('Welcome to The Paddock')
    const html = made.email.html.replace(/<!-- -->/g, '')
    const [plan] = await db.query<{ name: string }>('SELECT name FROM membership_plans WHERE id = $1', [ID.plan])
    // In this order: the title, the intro, the card (its title, tag, billing, lines), then the button and the help line.
    const words = ['Welcome to the Paddock', `Hi Wren, your ${plan?.name} membership has started.`, `>${plan?.name}</td>`, '>Active</span>', 'Monthly - £', 'Sessions:', 'Next payment:', 'Card on file: Visa •••• 4242', 'Minimum term: 2 months', 'Book a session', 'If you have any questions']
    const at = words.map((one) => html.indexOf(one, html.indexOf('<h1')))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(html).not.toMatch(/Your membership:|Billing: /)
    // The confirmation's card: Surface/Card with the empty 96 by 120 box in Object/Product BG.
    expect(html).toContain('width:96px;height:120px;background-color:#d6d2c2')
    expect(html).not.toContain('cdn.sanity.io')
    expect(pictureReads.at(-1)).toEqual({ products: [], events: [], plans: ['core-plan'], serviceTypes: [], passTypes: [], giftCard: false })
    // A plan with a picture in Sanity: it is in the box, with the editor's alt text (else the plan's name).
    const withPicture = await composed(await claimed(welcome?.key as string), { ...CONFIG, pictureFetch: async (_query, params) => sanityAnswer(params, { 'core-plan': { ...ROBE.image, alt: '' } }) })
    if (withPicture.kind !== 'email') throw new Error('no email')
    expect(withPicture.email.html).toMatch(new RegExp(`<img alt="${plan?.name}"[^>]*src="https://cdn.sanity.io/images/qx4gqx7t/production/c44091d5758f1d641313fb3030e029108cb601de-1440x1840.jpg\\?(?:rect=[0-9,]+&amp;)?w=192&amp;h=240&amp;fm=jpg&amp;q=80&amp;fit=crop"`))
    // The order's confirmation (Wayne, 30 Nov follow-up): its membership card shows the plan's picture too, from one read.
    pictureReads.length = 0
    const confirmation = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, pictureFetch: async (_query, params) => (pictureReads.push(params), sanityAnswer(params, { 'core-plan': ROBE.image })) })
    if (confirmation.kind !== 'email') throw new Error('no email')
    expect(pictureReads).toEqual([{ products: [], events: [], plans: ['core-plan'], serviceTypes: [], passTypes: [], giftCard: false }])
    expect(confirmation.email.html.match(/<img [^>]*cdn\.sanity\.io[^>]*>/g)).toEqual([expect.stringMatching(new RegExp(`^<img alt="A white Paddock robe[^"]*"[^>]*c44091d5758f1d641313fb3030e029108cb601de-1440x1840\\.jpg`))])
    // A plan with no picture in Sanity (as live today): the box.
    const plain = await composed(await claimed(`order_confirmation:${order.orderId}`))
    expect(plain.kind === 'email' && !plain.email.html.includes('cdn.sanity.io') && plain.email.html.includes('width:96px;height:120px;background-color:#d6d2c2')).toBe(true)
    // W90b2 (the W90b review's S8): the confirmation is the order as its link shows it, so the card on its membership
    // is the order's own (the one that paid it), never a card saved on the account since.
    expect(plain.kind === 'email' && plain.email.html).toContain('Card on file: Visa •••• 4242')
    await db.query("UPDATE customers SET saved_card_brand = 'mastercard', saved_card_last4 = '5454' WHERE id = (SELECT customer_id FROM orders WHERE id = $1)", [order.orderId])
    const later = await composed(await claimed(`order_confirmation:${order.orderId}`))
    if (later.kind !== 'email') throw new Error('no email')
    expect(later.email.html).toContain('Card on file: Visa •••• 4242')
    expect(`${later.email.html}${later.email.text}`).not.toMatch(/5454|Mastercard/)
  })

  describe('W89f2 (WQ146): the pictures on the confirmation', () => {
    let order: WebsiteOrderOutput
    beforeAll(async () => {
      await endOthers()
      order = await placed(
        {
          bookings: [booking(day(16), [you('Pia Pictures')])],
          events: [{ lineId: 'e-p', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [you('Pia Pictures')] }],
          products: [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }],
          giftCards: [{ lineId: 'g', giftCard: 'gift-card', format: 'digital', amount: '30.00', recipient: { name: 'Quin Picture', email: 'quin@example.test', message: 'Enjoy' } }],
          delivery: { method: 'collect' },
          agreed: { terms: true, safety: true, eventWaiver: true },
          contact: { email: emailFor('pia') },
        },
        null
      )
      await paid(order)
    })
    const cardOf = (html: string, title: string): string => {
      // A card is its own table; its title cell names it.
      const cards = html.split('<table role="presentation" width="100%" cellPadding="0" cellSpacing="0" style="border-collapse:separate')
      return cards.find((one) => one.includes(`>${title}</td>`)) ?? ''
    }

    it("each product, event and gift card shows its first picture: Sanity's address at twice the 96 by 120 box, cropped, as a JPEG, with the editor's alt text; the session keeps its empty box; one read for the whole email, asking for those only", async () => {
      pictureReads.length = 0
      const made = await composed(await claimed(`order_confirmation:${order.orderId}`))
      if (made.kind !== 'email') throw new Error('no email')
      const html = made.email.html
      // W90d4 (WQ183): the session's type is asked for too; the harness's has no Sanity id, so none is.
      expect(pictureReads).toEqual([{ products: ['mug'], events: ['full-moon'], plans: [], serviceTypes: [], passTypes: [], giftCard: true }])
      const sized = '\\?(?:rect=[0-9,]+&amp;)?w=192&amp;h=240&amp;fm=jpg&amp;q=80&amp;fit=crop'
      expect(cardOf(html, 'The Paddock Mug')).toMatch(new RegExp(`<img alt="Front" height="120" src="https://cdn.sanity.io/images/qx4gqx7t/production/d3096b68a51d9a786281c1ef4fee0c6a3ce7113e-1080x1620.webp${sized}" style="display:block;[^"]*width:96px;height:120px;border-radius:4px;background-color:#d6d2c2`))
      expect(cardOf(html, 'Gift Card')).toMatch(new RegExp(`<img alt="A white Paddock robe hanging on horseshoe hooks against weathered wood"[^>]*src="https://cdn.sanity.io/images/qx4gqx7t/production/c44091d5758f1d641313fb3030e029108cb601de-1440x1840.jpg${sized}"`))
      const [event] = await db.query<{ name: string }>('SELECT name FROM events WHERE id = $1', [ID.event])
      expect(cardOf(html, event?.name as string)).toMatch(new RegExp(`<img alt="Sauna"[^>]*src="https://cdn.sanity.io/images/qx4gqx7t/production/4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080.jpg${sized}"`))
      const session = cardOf(html, 'Contrast Therapy')
      expect(session).not.toContain('<img')
      expect(session).toContain('width:96px;height:120px;background-color:#d6d2c2')
      expect(html.match(/<img [^>]*cdn\.sanity\.io/g)).toHaveLength(3)
      // Every picture has alt text (a picture with none from the editor takes the card's title).
      const blank = await composed(await claimed(`order_confirmation:${order.orderId}`), {
        ...CONFIG,
        pictureFetch: async (_query, params) => {
          const answer = sanityAnswer(params)
          return { ...answer, products: answer.products.map((one) => ({ ...one, first: { ...HOODIE, image: { ...HOODIE.image, alt: '  ' } } })) }
        },
      })
      if (blank.kind !== 'email') throw new Error('no email')
      expect(cardOf(blank.email.html, 'The Paddock Mug')).toMatch(/<img alt="The Paddock Mug"/)
      for (const tag of blank.email.html.match(/<img [^>]*>/g) ?? []) expect(tag).toMatch(/ alt="[^"]*"/)
      expect((blank.email.html.match(/<img [^>]*cdn\.sanity\.io[^>]*>/g) ?? []).every((tag) => !tag.includes('alt=""'))).toBe(true)
    })

    it("W90d4 (WQ183): a session's card shows its session type's first picture, by the session type's Sanity id, in the same one read; with none in Sanity it keeps its box", async () => {
      await db.query("UPDATE service_types SET sanity_service_type_id = 'service-contrast' WHERE id = $1", [ID.serviceType])
      try {
        pictureReads.length = 0
        const withSession: PictureFetch = async (_query, params) => {
          pictureReads.push(params)
          const answer = sanityAnswer(params)
          const types = (params.serviceTypes as string[]) ?? []
          return { ...answer, serviceTypes: types.filter((id) => id === 'service-contrast').map((id) => ({ id, first: { ...SAUNA.image, alt: 'The sauna, lit' } })) }
        }
        const made = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, pictureFetch: withSession })
        if (made.kind !== 'email') throw new Error('no email')
        expect(pictureReads).toEqual([{ products: ['mug'], events: ['full-moon'], plans: [], serviceTypes: ['service-contrast'], passTypes: [], giftCard: true }])
        const sized = '\\?(?:rect=[0-9,]+&amp;)?w=192&amp;h=240&amp;fm=jpg&amp;q=80&amp;fit=crop'
        expect(cardOf(made.email.html, 'Contrast Therapy')).toMatch(new RegExp(`<img alt="The sauna, lit"[^>]*src="https://cdn.sanity.io/images/qx4gqx7t/production/4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080.jpg${sized}"`))
        expect(made.email.html.match(/<img [^>]*cdn\.sanity\.io/g)).toHaveLength(4)
        // Sanity has no picture for it: the box, as before.
        const plain = await composed(await claimed(`order_confirmation:${order.orderId}`))
        if (plain.kind !== 'email') throw new Error('no email')
        expect(cardOf(plain.email.html, 'Contrast Therapy')).not.toContain('<img')
      } finally {
        await db.query('UPDATE service_types SET sanity_service_type_id = NULL WHERE id = $1', [ID.serviceType])
      }
    })

    it('a picture read that times out, fails or answers nonsense: the email is still made and sent, at once, with the boxes empty', async () => {
      const never: PictureFetch = (_query, _params, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      const started = Date.now()
      const late = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, pictureFetch: never, pictureTimeoutMs: 50 })
      expect(Date.now() - started).toBeLessThan(2_000)
      if (late.kind !== 'email') throw new Error('no email')
      expect(late.email.html).not.toContain('cdn.sanity.io')
      expect(late.email.html.match(/width:96px;height:120px;background-color:#d6d2c2/g)).toHaveLength(4)
      for (const pictureFetch of [async () => Promise.reject(new Error('Sanity is down')), async () => ({ products: 'nonsense' }), async () => null] as PictureFetch[]) {
        const made = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, pictureFetch })
        expect(made.kind === 'email' && !made.email.html.includes('cdn.sanity.io')).toBe(true)
      }
      // Through the drain: a Sanity that never answers holds nothing up; the email is sent once, under its key.
      await db.query('UPDATE email_outbox SET sent_at = NULL, provider_id = NULL, attempts = 0, next_attempt_at = now() WHERE key = $1', [`order_confirmation:${order.orderId}`])
      const { sender, sent } = recordingSender()
      const result = await drainOutbox(db, sender, { ...CONFIG, pictureFetch: never, pictureTimeoutMs: 50 }, { filter: { key: `order_confirmation:${order.orderId}` }, limit: 5 })
      expect(result).toMatchObject({ claimed: 1, sent: 1, failed: 0 })
      expect(sent.map((one) => one.key)).toEqual([`order_confirmation:${order.orderId}`])
      expect(sent[0]?.html).not.toContain('cdn.sanity.io')
      // No Sanity settings: no read at all.
      pictureReads.length = 0
      const unset = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, sanity: null })
      expect(unset.kind === 'email' && !unset.email.html.includes('cdn.sanity.io')).toBe(true)
      expect(pictureReads).toEqual([])
    })

    it("L12 with pictures: a gift card's own email has no picture and its code's line holds the code only; no picture's address or words ever hold a code", async () => {
      const [bought] = await db.query<{ id: string; code: string }>('SELECT gc.id, gc.code FROM order_line_items l JOIN gift_cards gc ON gc.id = l.gift_card_id WHERE l.order_id = $1', [order.orderId])
      const own = await composed(await claimed(`gift_card:${bought?.id}`))
      if (own.kind !== 'email') throw new Error('no email')
      expect(own.email.html).not.toContain('cdn.sanity.io')
      expect(own.email.html.match(/<img [^>]*>/g)?.every((tag) => tag.includes('/email/paddock-wordmark.png'))).toBe(true)
      // The code's box: one line of text, the code and nothing else.
      const box = own.email.html.match(/<p style="[^"]*font-size:24px[^"]*"[^>]*>([^<]*)<\/p>/g) ?? []
      expect(box.filter((line) => line.includes(bought?.code as string))).toEqual([expect.stringMatching(new RegExp(`>${bought?.code}</p>$`))])
      // Sanity's words holding a code (an editor's slip): never in this email's code line, and the confirmation never names it.
      const slipped: PictureFetch = async (_query, params) => {
        const answer = sanityAnswer(params)
        return { ...answer, giftCard: { digital: { ...ROBE, image: { ...ROBE.image, alt: 'PWC-SLIP0001' } }, physical: null } }
      }
      const confirmation = await composed(await claimed(`order_confirmation:${order.orderId}`), { ...CONFIG, pictureFetch: slipped })
      if (confirmation.kind !== 'email') throw new Error('no email')
      const pictures = (confirmation.email.html.match(/<img [^>]*cdn\.sanity\.io[^>]*>/g) ?? []).join('\n')
      expect(pictures).not.toContain(bought?.code as string)
      expect(`${confirmation.email.html}${confirmation.email.text}`).not.toContain(bought?.code as string)
      const ownAgain = await composed(await claimed(`gift_card:${bought?.id}`), { ...CONFIG, pictureFetch: slipped })
      expect(ownAgain.kind === 'email' && !ownAgain.email.html.includes('PWC-SLIP0001')).toBe(true)
    })
  })
})

describe("W89f: a guest's waiver emails (WQ135) and Sign's version (the lead's change to W89e decision 1)", () => {
  it('the invite: the guest\'s own link, who booked them, the session; signed before it went, it is not sent', async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(14), [you('Xia Booker'), guest('Yan Guest'), guest('Zed Guest')])], contact: { email: emailFor('xia') } }, null)
    await paid(order)
    const yan = await guestRow(order.orderId, 'Yan Guest')
    const zed = await guestRow(order.orderId, 'Zed Guest')
    // Zed signs (from another copy of the link) before the invites go.
    expect((await signWaiver((await signWaiverLink('guest', zed)) as string)).body.data?.state).toBe('signed')
    const { sender, sent } = recordingSender()
    await drainOutbox(db, sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
    const invite = sent.find((one) => one.key === `guest_waiver:${yan}`)
    expect(invite?.to).toBe('yan@example.test')
    expect(invite?.subject).toBe('Please sign your waiver for The Paddock')
    expect(invite?.html).toContain('Hi Yan, Xia Booker has booked you into a session at the Paddock.')
    expect(invite?.html).toContain('Your session:')
    expect(invite?.html).toContain('10:00 - Sunday 29 November - 60 min')
    // W90b2 (S5): the guest's own link goes after "#" (`/waiver#<link>`), never in the path a request carries.
    const link = /href="https:\/\/paddock\.test\/waiver#([^"]+)"/.exec(invite?.html ?? '')?.[1] as string
    expect(await waiverLinkFits(link)).toEqual({ kind: 'guest', rowId: yan })
    for (const found of [...(invite?.html ?? '').matchAll(/href="([^"]+)"/g)].map((match) => match[1] as string)) expect(found.split('#')[0], found).not.toMatch(/v1\.\d{9,12}\.|guest\.[0-9a-f]{8}-/)
    expect(invite?.html).not.toContain('/waiver/')
    expect(invite?.text).toContain(`https://paddock.test/waiver#${link}`)
    expect((await db.query<{ k: string; s: string | null }>('SELECT key AS k, skipped_reason AS s FROM email_outbox WHERE key = $1', [`guest_waiver:${zed}`]))[0]?.s).toBe('already_signed')
  })

  it("the signed copy only on a real sign: owed once, to the guest, with WQ135's line linking to the signed page and the .ics; signed again, cancelled or refused, nothing more", async () => {
    await endOthers()
    const order = await placed({ bookings: [booking(day(15), [you('Abe Booker'), guest('Bea Signer'), guest('Cal Cancel')])], contact: { email: emailFor('abe') } }, null)
    await paid(order)
    const bea = await guestRow(order.orderId, 'Bea Signer')
    const link = (await signWaiverLink('guest', bea)) as string
    const copies = () => db.query<{ key: string; recipient: string }>("SELECT key, recipient FROM email_outbox WHERE kind = 'guest_waiver_signed' AND subject_id = $1", [bea])
    expect(await copies()).toEqual([])
    // The version the page read isn't the version now: refused, nothing signed, nothing owed.
    const refused = await signWaiver(link, '2026-11-01T00:00:00Z')
    expect([refused.status, refused.body.error?.details]).toEqual([409, { reason: 'waiver_changed', message: WAIVER_WORDS.waiver_changed }])
    expect(WAIVER_WORDS.waiver_changed).toBe('The waiver has just been updated. Please read it again before signing.')
    expect(await copies()).toEqual([])
    expect((await waiverPage(link))?.state).toBe('sign')
    // Signed: one copy owed, sent at once (no key in tests: it waits).
    expect((await signWaiver(link)).body.data?.state).toBe('signed')
    expect(await copies()).toEqual([{ key: `guest_waiver_signed:${bea}`, recipient: 'bea@example.test' }])
    expect((await signWaiver(link)).body.data?.state).toBe('signed')
    expect(await copies()).toHaveLength(1)
    const { sender, sent } = recordingSender()
    await drainOutbox(db, sender, CONFIG, { filter: { key: `guest_waiver_signed:${bea}` }, limit: 5 })
    const copy = sent[0]
    expect([copy?.to, copy?.subject]).toEqual(['bea@example.test', 'Your waiver is signed'])
    expect(copy?.html).toContain('Thanks Bea, you’re all set for your session at the Paddock.')
    // W92z2 (N-emails 3): the full stop is still shown, in a piece the plain-text version leaves out.
    expect(copy?.html.replace(/<!-- -->/g, '')).toMatch(/You can view the waiver you signed <a href="https:\/\/paddock\.test\/waiver#guest\.[^"]+"[^>]*>here<\/a><span data-skip-in-text="true">\.<\/span>/)
    expect(copy?.html).not.toContain('/waiver/')
    expect(copy?.attachments.map((file) => file.filename)).toEqual(['contrast-therapy.ics'])
    // A cancelled booking: the sign writes nothing, owes nothing.
    const cal = await guestRow(order.orderId, 'Cal Cancel')
    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = (SELECT booking_id FROM booking_guests WHERE id = $1)", [cal])
    expect((await signWaiver((await signWaiverLink('guest', cal)) as string)).body.data?.state).toBe('no_longer_valid')
    expect(await db.query("SELECT 1 FROM email_outbox WHERE kind = 'guest_waiver_signed' AND subject_id = $1", [cal])).toEqual([])
  })

  it('a booking cancelled after Sign read the page but before its transaction: the guarded statement signs nothing, and nothing is owed', async () => {
    const order = await placed({ bookings: [booking(day(2), [you('Dot Racer'), guest('Eli Racer')])], contact: { email: emailFor('dot') } }, null)
    await paid(order)
    const eli = await guestRow(order.orderId, 'Eli Racer')
    const row = (await waiverLinkFits((await signWaiverLink('guest', eli)) as string)) as { kind: 'guest'; rowId: string }
    const page = await signGuestWaiver(db, row, {
      requestId: 'w89f-sign-race',
      pageVersion: gates.version ?? '',
      // The desk cancels the booking while Sign reads the waiver's version.
      waiverVersion: async () => {
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = (SELECT booking_id FROM booking_guests WHERE id = $1)", [eli])
        return gates.version
      },
    })
    expect(page.state).toBe('no_longer_valid')
    expect((await db.query<{ w: boolean }>('SELECT waiver_accepted AS w FROM booking_guests WHERE id = $1', [eli]))[0]?.w).toBe(false)
    expect(await db.query("SELECT 1 FROM email_outbox WHERE kind = 'guest_waiver_signed' AND subject_id = $1", [eli])).toEqual([])
  })

  it("an event guest: the invite says the event has its own waiver; Sign refuses an event waiver version the page didn't show", async () => {
    await endOthers()
    const order = await placed(
      {
        events: [{ lineId: 'e-1', event: 'full-moon', places: 2, accountHolderAttending: true, attendees: [you('Dan Event'), guest('Ema Event')], guestsOver18Confirmed: true }],
        agreed: { terms: true, safety: true, eventWaiver: true },
        contact: { email: emailFor('dan') },
      },
      null
    )
    await paid(order)
    const [ema] = await db.query<{ id: string }>("SELECT a.id FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = 'Ema Event'", [order.orderId])
    const { sender, sent } = recordingSender()
    await drainOutbox(db, sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
    const invite = sent.find((one) => one.key === `guest_waiver:${ema?.id}`)
    expect(invite?.html).toContain('booked you into an event at the Paddock.')
    expect(invite?.html).toContain('this event has a waiver of its own too')
    const link = (await signWaiverLink('attendee', ema?.id as string)) as string
    const stale = await signWaiver(link, gates.version ?? '', 'ew-2026-10')
    expect([stale.status, (stale.body.error?.details as { reason?: string })?.reason]).toEqual([409, 'waiver_changed'])
    expect((await signWaiver(link, gates.version ?? '', 'ew-2026-11')).body.data?.state).toBe('signed')
    expect((await db.query("SELECT 1 FROM email_outbox WHERE kind = 'guest_waiver_signed' AND subject_id = $1", [ema?.id])).length).toBe(1)
  })

  it("W90d4 (WQ178): an event that asks only its own waiver: the guest's invite speaks of that waiver alone, never of the club's", async () => {
    await endOthers()
    await db.query('UPDATE events SET needs_disclaimer = false WHERE id = $1', [ID.event])
    try {
      const order = await placed(
        {
          events: [{ lineId: 'e-1', event: 'full-moon', places: 2, accountHolderAttending: true, attendees: [you('Fen Event'), guest('Gil Event')], guestsOver18Confirmed: true }],
          agreed: { terms: true, eventWaiver: true },
          contact: { email: emailFor('fen') },
        },
        null
      )
      await paid(order)
      const [gil] = await db.query<{ id: string }>("SELECT a.id FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = 'Gil Event'", [order.orderId])
      const { sender, sent } = recordingSender()
      await drainOutbox(db, sender, CONFIG, { filter: { orderId: order.orderId }, limit: 20 })
      const invite = sent.find((one) => one.key === `guest_waiver:${gil?.id}`)
      expect(invite?.html).toContain('This event has a waiver of its own, which everyone needs to sign before the event.')
      expect(invite?.html).not.toMatch(/Everyone needs to sign a waiver before the event|this event has a waiver of its own too/)
    } finally {
      await db.query('UPDATE events SET needs_disclaimer = true WHERE id = $1', [ID.event])
    }
  })
})

// Brief W90d3 (W90d2 noticed 1): every email's plain-text version. A mail client that shows no HTML shows this text and
// makes its own links from the addresses in it, so each address must end where it ends, and the words of two parts of
// the email (two cells of a row, a bullet and its point, two buttons) must stand apart. Read against the email's own
// HTML, for every email this harness has made: each of the six kinds, and every kind of line an order has. The pieces
// are held one by one in plain-text.test.ts.

/** HTML's character references, as the emails' text and addresses hold them. */
const decoded = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_whole, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_whole, digits: string) => String.fromCodePoint(Number.parseInt(digits, 10)))
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
/** The two characters the emails use only for layout, by their numbers (neither can be seen in a source file). */
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b)
/** Words: what white space parts (a no-break space is white space here; a zero-width space is read as one too). */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll(ZERO_WIDTH_SPACE, ' ')
    .split(/\s+/)
    .filter((word) => word !== '')

/**
 * What is wrong with an email's plain text, read against its HTML (none is right):
 *  - each address the HTML links to (a `mailto:` as the plain text writes it, without that word) is followed in the
 *    text by white space, the text's end or a sentence's punctuation: never a letter, a digit or another address;
 *  - every other word of the text is a word of ONE piece of the HTML's text (what lies between two tags). A word made
 *    of two pieces ("TherapyUpcoming", "£20Jim", "•Arrive") is two parts of the email run together.
 */
function plainTextProblems(html: string, text: string): string[] {
  const links = [...new Set([...html.matchAll(/href="([^"]+)"/g)].map((match) => decoded(match[1] as string).replace(/^mailto:/, '')))].sort((a, b) => b.length - a.length)
  // Comments go first (React's between two pieces of text, Outlook's inside a button): what a comment parts is one piece.
  const pieces = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/<[^>]*>/)
    .map(decoded)
  const known = new Set(pieces.flatMap(wordsOf).map((word) => word.toUpperCase()))
  const problems: string[] = []
  for (const line of text.split('\n')) {
    for (const word of wordsOf(line)) {
      // A word of one piece of the HTML is itself (an address someone typed into a message is such a word too).
      if (known.has(word.toUpperCase())) continue
      const link = links.find((one) => word.startsWith(one))
      if (link) {
        const after = word.slice(link.length)
        if (after !== '' && !/^[.,;:!?)]+$/.test(after)) problems.push(`an address runs into what follows it: "…${word.slice(Math.max(0, link.length - 16))}"`)
      } else problems.push(`${/https?:\/\/|@/.test(word) ? 'words run into an address' : 'two parts of the email run together'}: "${word}" in "${line.trim()}"`)
    }
  }
  return problems
}

describe("W90d3 (W90d2 noticed 1): every email's plain-text version", () => {
  const MO = '33000000-0000-4000-8000-00000000f102'
  /** Every row the harness has written, as the sender claims one (ROW_SQL), oldest first. */
  const ALL_ROWS_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox ORDER BY created_at, key`
  /** The pictures as Sanity would give them (a plan's too), with no note kept of the read (the tests above count theirs). */
  const QUIET: DrainConfig = { ...CONFIG, pictureFetch: async (_query, params) => sanityAnswer(params, { 'core-plan': ROBE.image }) }
  const emailOf = async (key: string) => {
    const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
    if (!row) throw new Error(`No outbox row ${key}`)
    const made = await composeEmail(db, row, QUIET)
    if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
    return made.email
  }
  /** The text a line at a time, a no-break space (the emails' layout) read as a space. */
  const linesOf = (text: string): string[] => text.split('\n').map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
  /** The order made below with a product and a physical gift card, both posted. */
  let posted: WebsiteOrderOutput

  beforeAll(async () => {
    await endOthers()
    // The kinds of line no order above has: a pass, with the session it covers; a physical gift card and a product
    // that is only ever posted, sent Express, with a discount code; a member's session and towel on their credits.
    await db.query("UPDATE session_pass_types SET sanity_pass_type_id = 'five-pass' WHERE id = $1", [ID.passType])
    await db.query("UPDATE products SET sanity_product_id = 'candle', name = 'The Paddock Candle' WHERE id = $1", [ID.candle])
    await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${MO}'); SET ROLE paddock_worker;`)
    await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
    const pass = await placed({ bookings: [booking(day(13), [you('Ivy Passer')])], sessionPass: { sessionPass: 'five-pass' }, buyer: { firstName: 'Ivy', lastName: 'Passer', dateOfBirth: '1990-01-01' }, contact: { email: emailFor('ivy') } }, null)
    await paid(pass)
    // W93d (WQ231): a physical gift card is sold only at one of its type's amounts on sale; £30 is one here (the
    // seed's only one is £60).
    await insert(db, 'gift_card_presets', { gift_card_type_id: ID.giftCardType, amount: '30.00' })
    posted = await placed(
      {
        products: [{ lineId: 'c', product: 'candle', size: null, quantity: 1 }],
        giftCards: [{ lineId: 'gp', giftCard: 'gift-card', format: 'physical', amount: '30.00', recipient: null }],
        codes: [PROMO.percent],
        delivery: { method: 'deliver', address },
        postageMethod: 'express',
        contact: { email: emailFor('kit') },
      },
      null
    )
    await paid(posted)
    const onCredits = await placed({ bookings: [booking(day(8), [you('Mo Member', '1985-05-05')], { addOns: [{ addOn: 'towel', quantity: 1 }] })] }, MO)
    expect([onCredits.status, onCredits.payment]).toEqual(['paid', null])
    // And an event's guest who hasn't signed yet (the one above has): their invite, for an event with its own waiver.
    const event = await placed(
      {
        events: [{ lineId: 'e-2', event: 'full-moon', places: 2, accountHolderAttending: true, attendees: [you('Nia Event'), guest('Oz Event')], guestsOver18Confirmed: true }],
        agreed: { terms: true, safety: true, eventWaiver: true },
        contact: { email: emailFor('nia') },
      },
      null
    )
    await paid(event)
  })

  it('every email the Worker composes (the six kinds, and between them every kind of line an order has): no address is followed straight by a letter, a digit or another address, and no two parts of the email run together', async () => {
    const rows = await db.query<OutboxRow>(ALL_ROWS_SQL)
    const made: Array<{ key: string; kind: string; html: string; text: string }> = []
    for (const row of rows) {
      const email = await composeEmail(db, row, QUIET)
      if (email.kind === 'email') made.push({ key: row.key, kind: row.kind, html: email.email.html, text: email.email.text })
    }
    expect([...new Set(made.map((one) => one.kind))].sort()).toEqual(['gift_card', 'guest_waiver', 'guest_waiver_signed', 'membership_welcome', 'order_confirmation', 'staff_new_order'])
    expect(made.length).toBeGreaterThanOrEqual(30)
    // Between them the confirmations hold a session, an event, a product, a pass, a membership, both gift cards, guests
    // signed and not, credits, and every line of the totals.
    const confirmations = made.filter((one) => one.kind === 'order_confirmation').map((one) => one.text).join('\n').replaceAll(NO_BREAK_SPACE, ' ')
    for (const words of [
      'Contrast Therapy',
      'Full Moon Sauna',
      'The Paddock Mug',
      'The Paddock Candle',
      'Five Sessions',
      'Monthly - £40 a month',
      'Digital',
      'Physical',
      '(Waiver accepted)',
      '(Waiver sent to',
      'One Towel Hire × 1',
      '1 credit',
      'Collect from the club',
      'Subtotal',
      `Discount (${PROMO.percent})`,
      'Session credits',
      'Add-on credits',
      'Standard UK Delivery',
      'Express UK Delivery',
      'Store credit',
      'Gift card •••• 7731',
      'Total paid',
    ]) {
      expect(confirmations, words).toContain(words)
    }
    // A session's guest and an event's, each with their invite and their signed copy; a gift card to its recipient and to its buyer.
    const textsOf = (kind: string): string[] => made.filter((one) => one.kind === kind).map((one) => one.text)
    for (const words of ['booked you into a session at the Paddock.', 'this event has a waiver of its own too']) expect(textsOf('guest_waiver').some((text) => text.includes(words)), words).toBe(true)
    for (const words of ['all set for your session at the Paddock.', 'all set for your event at the Paddock.']) expect(textsOf('guest_waiver_signed').some((text) => text.includes(words)), words).toBe(true)
    for (const words of ['has sent you a gift card for The Paddock Wellness Club.', 'here is your gift card for The Paddock Wellness Club.']) expect(textsOf('gift_card').some((text) => text.includes(words)), words).toBe(true)
    const problems = made.flatMap((one) => plainTextProblems(one.html, one.text).map((problem) => `${one.key}: ${problem}`))
    expect(problems).toEqual([])
  })

  it("an order's confirmation, a line at a time: each row of a card and of the totals is a line, a name and its figure a space apart, a note beside its name; a point a line; Download receipt's address ends its line and Get help starts the next", async () => {
    const [first] = await db.query<{ order_id: string; number: string }>("SELECT r.order_id, 'PAD-' || o.order_number AS number FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id JOIN orders o ON o.id = r.order_id WHERE gc.code = 'PWC-W89F7731'")
    const email = await emailOf(`order_confirmation:${first?.order_id}`)
    const lines = linesOf(email.text)
    for (const line of [
      'Contrast Therapy Upcoming',
      'Your place (Waiver accepted) £20',
      'Jim Test (Waiver sent to jim@example.test) £20',
      'One Towel Hire × 1 £5',
      'The Paddock Mug Preparing',
      '× 1 £15',
      'Gift Card Sent',
      'Digital £60',
      'Digital £25',
      'Subtotal £145',
      'Standard UK Delivery £4.95',
      'Gift card •••• 7731 −£5',
      'Total paid (Visa •••• 4242) £144.95',
      // W141 (WQ521): the client's points, a point a line, each label first.
      '• Arrival: Please aim to arrive 10 minutes before your session to allow time to check in, but no earlier. Please note that arriving late will reduce your session time.',
      '• What to bring: Swimwear, indoor footwear and two towels – one to sit on in the sauna and one to dry yourself with afterwards. Towels and robes are available to hire on site.',
      '• Parking: Limited parking is available on site. If our car park is full, additional on-street parking is available on Parrock Lane. Please park considerately and keep access clear.',
      '• Changing facilities: Changing facilities and showers are available on site.',
      '• Make the most of your visit: You can add smoothies, hot chocolates, towel hire and robe hire to your booking in advance by logging into your account.',
      '• Guest waivers: Please ensure that everyone attending has completed their waiver before arriving.',
      'Make a day of it',
      'If you’re visiting from further afield or fancy exploring the local area before or after your session, we’d love to share our favourite walks, places to eat and hidden gems. Visit our website https://paddock.test/blog or simply get in touch https://paddock.test/contact for a few local recommendations.',
      'The Paddock Wellness Club Team',
    ]) {
      expect(lines, line).toContain(line)
    }
    const token = 'v1\\.\\d+\\.[A-Za-z0-9_-]{43}'
    const receipt = lines.findIndex((line) => line.startsWith('Download receipt '))
    expect(lines[receipt]).toMatch(new RegExp(`^Download receipt https://paddock\\.test/checkout/confirmation/${first?.order_id}/receipt#token=${token}$`))
    expect(lines[receipt + 1]).toBe(`Get help with this order hello@paddock.test?subject=Help%20with%20order%20${first?.number}`)
    // Each button's address is the last thing on its line, so a mail client's own link ends where the address does.
    for (const line of lines.filter((one) => /^(View your order|Add to calendar|Download receipt) /.test(one))) expect(line).toMatch(new RegExp(`#token=${token}$`))
    // Nothing else changed: the HTML is the same email (its links, its words), and the text still names each address once per button.
    expect(email.text.match(/https:\/\/paddock\.test\/checkout\/confirmation\//g)).toHaveLength(3)
  })

  it("the other emails, a line at a time: the welcome's plan and its tag; an order with a physical gift card, and the staff's list for it; a waiver copy's link still inside its sentence", async () => {
    const pick = async (kind: string, like: string): Promise<string> => (await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE kind = $1 AND recipient LIKE $2 ORDER BY created_at LIMIT 1', [kind, like]))[0]?.key as string
    const welcome = linesOf((await emailOf(await pick('membership_welcome', 'w89f-wren-%'))).text)
    for (const line of ['Core Active', 'Monthly - £40 a month', 'Sessions: 4 a month', 'Minimum term: 2 months', 'Book a session https://paddock.test/book']) expect(welcome, line).toContain(line)
    const confirmation = linesOf((await emailOf(`order_confirmation:${posted.orderId}`)).text)
    for (const line of ['The Paddock Candle Preparing', '× 1 £20', 'Gift Card Preparing', 'Physical £30', 'Subtotal £50', `Discount (${PROMO.percent}) −£2`, 'Express UK Delivery £9.95']) expect(confirmation, line).toContain(line)
    const staff = linesOf((await emailOf(`staff_new_order:${posted.orderId}`)).text)
    for (const line of ['The Paddock Candle × 1', 'Gift card £30 (physical)', 'Express UK Delivery', '12 Market Street']) expect(staff, line).toContain(line)
    // A link inside a sentence is not a button: it stays in its sentence. W92z2 (the W92z audit's N-emails 3): and the
    // line ends with the link, as a button's does: the page's full stop after "here" isn't written after the address,
    // where a mail client could take it into the link (the Worker refuses a link whose signature doesn't end it).
    const copy = (await emailOf(await pick('guest_waiver_signed', 'zed@example.test'))).text
    expect(copy).toMatch(/^You can view the waiver you signed here https:\/\/paddock\.test\/waiver#guest\.[0-9a-f-]{36}\.v1\.\d+\.[A-Za-z0-9_-]{43}$/m)
    expect(copy).toMatch(/^Add to calendar https:\/\/paddock\.test\/waiver#guest\.[0-9a-f-]{36}\.v1\.\d+\.[A-Za-z0-9_-]{43}$/m)
  })
})

describe('W89f: Resend from the Worker (server/email/resend.ts)', () => {
  it("one POST per email: the sending key, the row's key as Idempotency-Key, the email, the reply-to, each .ics as base64; Resend's answers read", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const answers = [
      new Response(JSON.stringify({ id: 're_123' }), { status: 200 }),
      new Response(JSON.stringify({ name: 'invalid_idempotent_request', message: 'used' }), { status: 409 }),
      new Response(JSON.stringify({ name: 'concurrent_idempotent_requests', message: 'busy' }), { status: 409 }),
      new Response(JSON.stringify({ name: 'validation_error', message: 'Invalid `to` field' }), { status: 422 }),
      new Response(JSON.stringify({ name: 'rate_limit_exceeded', message: 'slow down' }), { status: 429 }),
    ]
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return answers[calls.length - 1] as Response
    }) as typeof fetch
    const sender = resendSender({ apiKey: 're_key', fetch: fake })
    const request: SendRequest = { key: 'order_confirmation:abc', from: RESEND_TEST_SENDER, replyTo: 'hello@paddock.test', to: 'bob@example.test', subject: 'S', html: '<p>H</p>', text: 'H', attachments: [{ filename: 'a.ics', content: 'BEGIN:VCALENDAR', contentType: 'text/calendar' }] }
    const results = []
    for (let n = 0; n < answers.length; n += 1) results.push(await sender.send(request))
    expect(results).toEqual([
      { outcome: 'sent', id: 're_123' },
      { outcome: 'sent_before', detail: 'used' },
      { outcome: 'busy', detail: 'busy' },
      { outcome: 'failed', error: 'Resend 422 validation_error: Invalid `to` field', retry: false },
      { outcome: 'failed', error: 'Resend 429 rate_limit_exceeded: slow down', retry: true },
    ])
    const first = calls[0] as { url: string; init: RequestInit }
    expect(first.url).toBe(RESEND_EMAILS_URL)
    expect(first.init.headers).toMatchObject({ Authorization: 'Bearer re_key', 'Idempotency-Key': 'order_confirmation:abc' })
    expect(JSON.parse(String(first.init.body))).toEqual({ from: RESEND_TEST_SENDER, to: ['bob@example.test'], subject: 'S', html: '<p>H</p>', text: 'H', reply_to: 'hello@paddock.test', attachments: [{ filename: 'a.ics', content: btoa('BEGIN:VCALENDAR'), content_type: 'text/calendar' }] })
  })

  it('W92o3 (S6): an attachment’s base64 is made in one step, and is the one it was a letter at a time: accents, an emoji, any length', async () => {
    const files = ['', 'a', 'ab', 'abc', 'Zoë Öztürk – £44.50 at “Café Ørsted”', '🧖‍♀️ Sauna & Cold Plunge ☀️ 王', 'half of an emoji: \ud83e', JSON.stringify({ name: 'Renée 🧊', paid: '£20.00' }, null, 2).repeat(2_000)]
    let body = ''
    const sender = resendSender({
      apiKey: 're_key',
      fetch: async (_url, init) => {
        body = String(init?.body)
        return new Response(JSON.stringify({ id: 're_1' }))
      },
    })
    await sender.send({ key: 'k', from: RESEND_TEST_SENDER, replyTo: null, to: 'bob@example.test', subject: 'S', html: 'H', text: 'H', attachments: files.map((content, n) => ({ filename: `${n}.txt`, content, contentType: 'text/plain; charset=utf-8' })) })
    const aLetterAtATime = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(''))
    expect((JSON.parse(body) as { attachments: Array<{ content: string }> }).attachments.map((file) => file.content)).toEqual(files.map(aLetterAtATime))
  })

  it("the settings: none without a key; the test sender until EMAIL_FROM is set; the live site unless EMAIL_SITE_URL is an https origin; a short secret isn't one", () => {
    expect(emailSettings({})).toBeNull()
    expect(emailSettings({ RESEND_API_KEY: 're_x' })?.config).toEqual({ from: RESEND_TEST_SENDER, site: 'https://thepaddockwellnessclub.co.uk', linkSecret: null, clubAddress: null, staffAddress: null, sanity: null })
    expect(emailSettings({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'The Paddock <hello@mail.example>', EMAIL_SITE_URL: 'https://preview.example/some/path', EMAIL_REPLY_TO: ' hello@paddock.test ', STAFF_ORDERS_EMAIL: 'orders@paddock.test', LINK_SIGNING_SECRET: 'short' })?.config).toEqual({
      from: 'The Paddock <hello@mail.example>',
      site: 'https://preview.example',
      linkSecret: null,
      clubAddress: 'hello@paddock.test',
      staffAddress: 'orders@paddock.test',
      sanity: null,
    })
    expect(emailSettings({ RESEND_API_KEY: 're_x', EMAIL_SITE_URL: 'http://insecure.example' })?.config.site).toBe('https://thepaddockwellnessclub.co.uk')
    // W89f2: the pictures' Sanity, from the site's own two settings; both or none.
    expect(emailSettings({ RESEND_API_KEY: 're_x', NEXT_PUBLIC_SANITY_PROJECT_ID: ' qx4gqx7t ', NEXT_PUBLIC_SANITY_DATASET: 'production' })?.config.sanity).toEqual(SANITY_PLACE)
    expect(emailSettings({ RESEND_API_KEY: 're_x', NEXT_PUBLIC_SANITY_PROJECT_ID: 'qx4gqx7t' })?.config.sanity).toBeNull()
  })
})

// The previews for Wayne (brief item 6): with W89F_EMAILS_OUT=<folder> set, each of the six emails is written there as
// HTML, from this harness's own orders (made above), for the screenshots at 600 and 390 px.
describe('W89f: the previews', () => {
  it('writes the six emails when W89F_EMAILS_OUT is set', async () => {
    const out = process.env.W89F_EMAILS_OUT
    if (!out) return
    mkdirSync(out, { recursive: true })
    const site = process.env.W89F_EMAILS_SITE ?? CONFIG.site
    const pick = async (kind: string, rowKind: string | null = null, recipient: string | null = null) => {
      const [row] = await db.query<{ key: string }>(PICK_SQL, [kind, rowKind, recipient])
      return row?.key as string
    }
    const [first] = await db.query<{ order_id: string }>("SELECT r.order_id FROM gift_card_redemptions r JOIN gift_cards gc ON gc.id = r.gift_card_id WHERE gc.code = 'PWC-W89F7731'")
    // W89f2: the pictures as Sanity has them (the harness's fake answer, with the club's real pictures); and two more:
    // the confirmation of an order with a session, an event, a product and a gift card, and the welcome as it will be
    // once a plan has a picture in Sanity (none has today).
    const [pictured] = await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE kind = 'order_confirmation' AND recipient LIKE 'w89f-pia-%' LIMIT 1")
    const planPicture: PictureFetch = async (_query, params) => sanityAnswer(params, { 'core-plan': ROBE.image })
    const keys: Array<[string, string, Partial<DrainConfig>?]> = [
      ['order-confirmation', `order_confirmation:${first?.order_id}`],
      ['order-confirmation-event-and-pictures', pictured?.key as string],
      ['guest-waiver-invite', await pick('guest_waiver', 'guest')],
      ['signed-waiver-copy', await pick('guest_waiver_signed', 'guest')],
      ['digital-gift-card', await pick('gift_card', null, 'sam.friend@example.test')],
      ['membership-welcome', await pick('membership_welcome')],
      ['membership-welcome-with-plan-picture', await pick('membership_welcome'), { pictureFetch: planPicture }],
      ['staff-new-order', `staff_new_order:${first?.order_id}`],
    ]
    for (const [name, key, more] of keys) {
      const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
      if (!row) throw new Error(`No outbox row for ${name}`)
      const made = await composeEmail(db, row, { ...CONFIG, site, ...more })
      if (made.kind !== 'email') {
        writeFileSync(path.join(out, `${name}.skipped.txt`), JSON.stringify(made))
        continue
      }
      writeFileSync(path.join(out, `${name}.html`), made.email.html)
      writeFileSync(path.join(out, `${name}.txt`), `To: ${made.email.to}\nSubject: ${made.email.subject}\nAttachments: ${made.email.attachments.map((file) => file.filename).join(', ') || 'none'}\n\n${made.email.text}`)
    }
  })
})
