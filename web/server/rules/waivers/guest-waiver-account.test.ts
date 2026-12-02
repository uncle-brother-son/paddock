import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteOutput, WaiverViewOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails, WebsiteSettleOutput } from '@/contracts'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as guestSettleRoute } from '@/app/api/v1/shop/orders/[orderId]/settle/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import { POST as waiverSignRoute } from '@/app/api/v1/shop/waivers/sign/route'
import { POST as waiverViewRoute } from '@/app/api/v1/shop/waivers/view/route'
import type { Db } from '@/server/db'
import { signWaiverLink } from '@/server/http/link-token'
import { checkoutEmailOnFile } from '@/server/rules/orders/website-order'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'

// Brief W90d3 item 3 (WQ179): a guest's waiver page says whether the guest's own email already has an account, so the
// signed page doesn't offer "Create an account" to someone who has one. One boolean on the read's `guest`
// (`hasAccount`), and nothing else about the account. "Has an account" is the checkout's own meaning (WQ140,
// `checkoutEmailOnFile`): a customer record with that email in any case, whether or not it has a login yet (a member
// imported, a customer staff served, a past guest checkout: sign-in links such a record the first time, so there is
// nothing left to create). The last test holds the two to the same answer.
//
// Through the routes as the website presses them, on W89e's harness (orders/order-view.test.ts: the replay's seed and
// live schema, its clock standing still, the fake Stripe, Turnstile and the Health & Safety version as stand-ins). Each
// test books its own day.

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
const gates = vi.hoisted(() => ({ version: '2026-10-20', stripe: null as unknown }))
vi.mock('@/server/rules/orders/waiver-version', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rules/orders/waiver-version')>()),
  readHealthAndSafetyVersion: async () => gates.version,
}))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => gates.stripe,
}))

const SECRET = 'w90d3-the-link-signing-secret-for-these-tests-only'
/** A customer with a login of their own (the seed's Sam and Mo have none). */
const KIT = { auth: '33000000-0000-4000-8000-00000000d301', id: '10000000-0000-4000-8000-00000000d301', email: 'w90d3-kit@example.test' }

let environment: ReplayEnvironment
let db: Db
let stripe: FakeStripe

/** A public session on a day of its own (15 Nov on), 10:00, ten places. */
const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails | { reason: string; message: string } } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type PlainRoute = (request: Request) => Promise<Response>
type Guest = NonNullable<WaiverViewOutput['guest']>

const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

const emailFor = (tag: string) => `w90d3-${tag}-${crypto.randomUUID().slice(0, 6)}@example.test`

/** Presses Pay as a guest with the quote's own figures, pays, and expects the order paid. */
async function paidOrder(body: Record<string, unknown>, bookerTag: string): Promise<WebsiteOrderOutput> {
  const quoted = await json<BagQuoteOutput>(await (publicQuoteRoute as PlainRoute)(post('/api/v1/shop/bag-quote', { mode: 'checkout', ...body })))
  expect(quoted.body.error ?? null).toBeNull()
  const figures = { amountDue: quoted.body.data?.totals.total, toPay: quoted.body.data?.checkout?.toPay ?? '0.00' }
  const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token' }
  const placed = await json<WebsiteOrderOutput>(
    await (guestOrderRoute as PlainRoute)(post('/api/v1/shop/orders', { agreed: { terms: true, safety: true, eventWaiver: true }, ...body, contact: { email: emailFor(bookerTag) }, confirmed: figures }, headers))
  )
  expect(placed.body.error ?? null).toBeNull()
  const order = placed.body.data as WebsiteOrderOutput
  stripe.confirmCardPayment(order.payment?.paymentIntentId as string)
  const settled = await json<WebsiteSettleOutput>(
    await (guestSettleRoute as Route)(post(`/api/v1/shop/orders/${order.orderId}/settle`, { token: order.token }), { params: Promise.resolve({ orderId: order.orderId }) })
  )
  expect(settled.body.data?.status).toBe('paid')
  return order
}

/** A session for the booker (their own place) and their guests, each with the email given. */
const sessionOrder = (n: number, booker: string, guests: Array<{ name: string; email: string }>) => ({
  bookings: [{ lineId: `b-${n}`, session: day(n), people: guests.length + 1, guests: [{ name: booker, dateOfBirth: '1990-01-01' }, ...guests], guestsOver18Confirmed: guests.length > 0 }],
})

const guestRow = async (orderId: string, name: string): Promise<string> =>
  (
    await db.query<{ id: string }>(
      `SELECT g.id FROM booking_guests g JOIN order_line_items l ON l.booking_id = g.booking_id WHERE l.order_id = $1 AND l.item_type = 'booking' AND g.guest_name = $2`,
      [orderId, name]
    )
  )[0]?.id as string
const attendeeRow = async (orderId: string, name: string): Promise<string> =>
  (await db.query<{ id: string }>('SELECT a.id FROM event_attendees a JOIN order_line_items l ON l.event_booking_id = a.event_booking_id WHERE l.order_id = $1 AND a.name = $2', [orderId, name]))[0]?.id as string

const waiverPage = async (link: string): Promise<WaiverViewOutput> => (await json<WaiverViewOutput>(await (waiverViewRoute as PlainRoute)(post('/api/v1/shop/waivers/view', { link })))).body.data as WaiverViewOutput
const sign = async (link: string): Promise<WaiverViewOutput> =>
  (await json<WaiverViewOutput>(await (waiverSignRoute as PlainRoute)(post('/api/v1/shop/waivers/sign', { link, agreed: true, version: gates.version })))).body.data as WaiverViewOutput

/** What the page is told of the guest's account, by the read. */
const told = async (link: string): Promise<[WaiverViewOutput['state'], boolean | undefined]> => {
  const page = await waiverPage(link)
  return [page.state, page.guest?.hasAccount]
}

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  stripe = new FakeStripe()
  gates.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', 'website_orders')
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${KIT.auth}'); SET ROLE paddock_worker;`)
  await seed(db, stripe)
  await insert(db, 'customers', { id: KIT.id, first_name: 'Kit', last_name: 'Login', email: KIT.email, auth_user_id: KIT.auth })
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  for (let n = 0; n < 6; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-0000000093${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
  await db.query("UPDATE events SET sanity_event_id = 'full-moon' WHERE id = $1", [ID.event])
})
afterAll(() => environment.stop())

describe("WQ179: a guest's waiver page says whether their own email already has an account", () => {
  it('no customer has the email: hasAccount is false to sign and once signed (Sign answers it too), and the guest holds those four things alone', async () => {
    const email = emailFor('jim')
    const order = await paidOrder(sessionOrder(0, 'Bob Test', [{ name: 'Jim New', email }]), 'bob')
    const link = (await signWaiverLink('guest', await guestRow(order.orderId, 'Jim New'))) as string
    const page = await waiverPage(link)
    expect([page.state, page.guest]).toEqual(['sign', { firstName: 'Jim', name: 'Jim New', email, hasAccount: false }])
    // The answer the page gets from Sign is the page as it now is: signed, and still no account.
    const signed = await sign(link)
    expect([signed.state, signed.guest]).toEqual(['signed', { firstName: 'Jim', name: 'Jim New', email, hasAccount: false }])
    expect(await told(link)).toEqual(['signed', false])
    // Nothing else of any account: the guest is their own name, their email and the one yes or no.
    expect(Object.keys(signed.guest as Guest).sort()).toEqual(['email', 'firstName', 'hasAccount', 'name'])
    // Jim makes his account (the signed page's Create an account): the next read says so.
    await insert(db, 'customers', { first_name: 'Jim', last_name: 'New', email })
    expect(await told(link)).toEqual(['signed', true])
  })

  it('a customer has the email: true, to sign and once signed, with a login or without one, in any case, with spaces round it', async () => {
    const order = await paidOrder(
      sessionOrder(1, 'Dee Test', [
        // The seed's Sam: a customer record with no login (as a member imported, or a past guest checkout).
        { name: 'Sam Guest', email: 'sam@example.com' },
        // The seed's Mo, as the booker typed it.
        { name: 'Mo Shouted', email: 'MO@EXAMPLE.COM' },
        // A customer with a login of their own.
        { name: 'Kit Login', email: KIT.email },
      ]),
      'dee'
    )
    const sam = await guestRow(order.orderId, 'Sam Guest')
    const links = {
      sam: (await signWaiverLink('guest', sam)) as string,
      mo: (await signWaiverLink('guest', await guestRow(order.orderId, 'Mo Shouted'))) as string,
      kit: (await signWaiverLink('guest', await guestRow(order.orderId, 'Kit Login'))) as string,
    }
    expect([await told(links.sam), await told(links.mo), await told(links.kit)]).toEqual([
      ['sign', true],
      ['sign', true],
      ['sign', true],
    ])
    // Sign's own answer says it, and the read after.
    const signed = await sign(links.sam)
    expect([signed.state, signed.guest?.hasAccount]).toEqual(['signed', true])
    expect(await told(links.sam)).toEqual(['signed', true])
    expect((await sign(links.kit)).guest?.hasAccount).toBe(true)
    // As staff may have typed it at the desk: spaces round it, capitals in it.
    await db.query("UPDATE booking_guests SET guest_email = '  Sam@Example.COM ' WHERE id = $1", [sam])
    expect(await told(links.sam)).toEqual(['signed', true])
  })

  it('no email, or a blank one: no account, even beside a customer record whose own email is blank', async () => {
    const order = await paidOrder(sessionOrder(2, 'Eli Test', [{ name: 'Ann Blank', email: emailFor('ann') }]), 'eli')
    const ann = await guestRow(order.orderId, 'Ann Blank')
    const link = (await signWaiverLink('guest', ann)) as string
    // A record no rule would make (the schema alone allows it): a blank guest email must never be taken for it.
    await insert(db, 'customers', { first_name: 'No', last_name: 'Email', email: '' })
    for (const email of [null, '', '   ']) {
      await db.query('UPDATE booking_guests SET guest_email = $2 WHERE id = $1', [ann, email])
      const page = await waiverPage(link)
      expect([page.state, page.guest?.email, page.guest?.hasAccount], JSON.stringify(email)).toEqual(['sign', email, false])
    }
    expect((await sign(link)).guest?.hasAccount).toBe(false)
  })

  it('an event attendee: the same, to sign and once signed', async () => {
    const pipEmail = emailFor('pip')
    const order = await paidOrder(
      {
        events: [
          {
            lineId: 'e-1',
            event: 'full-moon',
            places: 3,
            accountHolderAttending: true,
            attendees: [
              { name: 'Ola Event', dateOfBirth: '1990-01-01' },
              { name: 'Pip Event', email: pipEmail },
              { name: 'Sam Event', email: 'Sam@Example.com' },
            ],
            guestsOver18Confirmed: true,
          },
        ],
      },
      'ola'
    )
    const pip = (await signWaiverLink('attendee', await attendeeRow(order.orderId, 'Pip Event'))) as string
    const sam = (await signWaiverLink('attendee', await attendeeRow(order.orderId, 'Sam Event'))) as string
    const page = await waiverPage(pip)
    expect([page.state, page.booking?.kind, page.guest]).toEqual(['sign', 'event', { firstName: 'Pip', name: 'Pip Event', email: pipEmail, hasAccount: false }])
    expect(await told(sam)).toEqual(['sign', true])
    const [pipSigned, samSigned] = [await sign(pip), await sign(sam)]
    expect([pipSigned.state, pipSigned.guest?.hasAccount, samSigned.state, samSigned.guest?.hasAccount]).toEqual(['signed', false, 'signed', true])
    expect([await told(pip), await told(sam)]).toEqual([
      ['signed', false],
      ['signed', true],
    ])
  })

  it("is the checkout's own answer for the same email (WQ140: `checkoutEmailOnFile`), one for one", async () => {
    const stranger = emailFor('zed')
    // An old record whose email was kept as it was typed, capitals and all (before new ones were lower-cased).
    await insert(db, 'customers', { first_name: 'Old', last_name: 'Record', email: 'W90d3-Old.Record@Example.TEST' })
    // Five guests: a booking made online holds six people at most, the booker one of them.
    const emails = [stranger, 'sam@example.com', 'SAM@Example.com', KIT.email, 'w90d3-old.record@example.test']
    const order = await paidOrder(sessionOrder(3, 'Fay Test', emails.map((email, index) => ({ name: `Guest ${index}`, email }))), 'fay')
    const answers: Array<[string, boolean | undefined, boolean]> = []
    for (const [index, email] of emails.entries()) {
      const link = (await signWaiverLink('guest', await guestRow(order.orderId, `Guest ${index}`))) as string
      answers.push([email, (await waiverPage(link)).guest?.hasAccount, (await checkoutEmailOnFile(db, email)).onFile])
    }
    expect(answers).toEqual([
      [stranger, false, false],
      ['sam@example.com', true, true],
      ['SAM@Example.com', true, true],
      [KIT.email, true, true],
      ['w90d3-old.record@example.test', true, true],
    ])
  })

  it('a link that opens nothing says nothing of anyone', async () => {
    expect(await waiverPage('nonsense')).toEqual({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null })
  })
})
