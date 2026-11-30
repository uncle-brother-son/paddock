import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteOutput, WebsiteOrderOutput, WebsiteOrderRefusalDetails } from '@/contracts'
import { POST as customerOrderRoute } from '@/app/api/v1/customer/orders/route'
import { POST as customerQuoteRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import { POST as publicQuoteRoute } from '@/app/api/v1/shop/bag-quote/route'
import type { Db } from '@/server/db'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { bookNowCandidate, bookNowWay } from './book-now'
import { WEBSITE_WORDS } from './website-words'

// Brief W90a2: WQ148 (a booking's and an event's one figure: credits used and money paid on the line) and WQ149 (the
// booking panel's Book now: placed at once for a signed-in customer with nothing to pay, a date of birth held, and the
// current Health & Safety version and the Terms accepted at checkout before; else the checkout). Through the routes as
// the website presses them, on the replay's seed and live schema (its clock: 10 Nov 2026 09:00). Mo (ID.member: Core,
// Herd, 4 session credits this period, 2 add-on credits, a date of birth) and Sam (ID.customer: no membership, a date of
// birth) sign in. Turnstile, the press limit and the Health & Safety page's version are stand-ins a test can turn.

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
const gates = vi.hoisted(() => ({ version: '2026-11-27T10:15:02Z' as string | null, versionReads: 0, stripe: null as unknown }))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => null, checkoutAllowed: async () => true }))
vi.mock('@/server/http/turnstile', () => ({
  TURNSTILE_HEADER: 'turnstile-token',
  turnstilePasses: async (request: Request) => request.headers.get('turnstile-token') === 'good-token',
}))
vi.mock('@/server/rules/orders/waiver-version', () => ({
  readHealthAndSafetyVersion: async () => {
    gates.versionReads += 1
    return gates.version
  },
}))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => gates.stripe,
}))

const SAM = '33000000-0000-4000-8000-00000000a201'
const MO = '33000000-0000-4000-8000-00000000a202'
const ON = 'website_orders,card_moves'
const VERSION = '2026-11-27T10:15:02Z'
const NEWER = '2026-11-29T08:00:00Z'

let environment: ReplayEnvironment
let db: Db

/** A public Core session on a day of its own (15 Nov on), 10:00, ten places. */
const DAYS: string[] = []
const day = (n: number): string => DAYS[n] as string
/** A Peak session on 26 Nov, which Mo's Core membership doesn't cover. */
const PEAK_DAY = '10000000-0000-4000-8000-00000000a2ff'

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: WebsiteOrderRefusalDetails } } }
const json = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: (await response.json()) as Answer<T>['body'] })
const post = (path: string, body: unknown, headers: Record<string, string>): Request =>
  new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

/** The bag quote (`mode` in the body), signed in as `as` or not. */
async function quote(body: Record<string, unknown>, as: string | null): Promise<BagQuoteOutput> {
  const route = (as ? customerQuoteRoute : publicQuoteRoute) as (request: Request) => Promise<Response>
  const answer = await json<BagQuoteOutput>(await route(post(`/api/v1/${as ? 'customer' : 'shop'}/bag-quote`, { mode: 'bag', ...body }, as ? { authorization: `Bearer ${as}` } : {})))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as BagQuoteOutput
}
/** What Book now would do with this order: the checkout quote's `bookNow`. */
const bookNowOf = async (body: Record<string, unknown>, as: string | null) => (await quote({ ...body, mode: 'checkout' }, as)).checkout?.bookNow

/** The booking panel's line: the session, one person (or more), its add-ons; never the guests' details. */
const line = (session: string, people = 1, addOns: Array<{ addOn: string; quantity: number }> = []) => ({ lineId: `p-${session.slice(-2)}-${people}`, session, people, addOns })

/** The panel's Book now press: `bookNow`, the figures the quote showed, no ticks of its own. */
async function bookNowPress(bookings: unknown[], as: string, confirmed = { amountDue: '0.00', toPay: '0.00' }): Promise<Answer<WebsiteOrderOutput>> {
  const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token', authorization: `Bearer ${as}` }
  return json<WebsiteOrderOutput>(await (customerOrderRoute as (request: Request) => Promise<Response>)(post('/api/v1/customer/orders', { bookings, bookNow: true, agreed: { terms: false }, confirmed }, headers)))
}

/** An ordinary checkout press (the ticks ticked), as the checkout page sends it, for an earlier acceptance. */
async function checkoutPress(bookings: unknown[], as: string): Promise<WebsiteOrderOutput> {
  const asked = await quote({ mode: 'checkout', bookings }, as)
  const confirmed = { amountDue: asked.totals.total, toPay: asked.checkout?.toPay ?? '0.00' }
  const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token', authorization: `Bearer ${as}` }
  const answer = await json<WebsiteOrderOutput>(await (customerOrderRoute as (request: Request) => Promise<Response>)(post('/api/v1/customer/orders', { bookings, agreed: { terms: true, safety: true }, confirmed }, headers)))
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as WebsiteOrderOutput
}

class Undo extends Error {}
/** Runs `work` with a change to the database, inside a transaction that is then rolled back. */
async function during<T>(change: string | string[], work: () => Promise<T>): Promise<T> {
  let outcome: { value: T } | null = null
  try {
    await db.transaction(async (tx) => {
      holder.db = tx
      for (const statement of [change].flat()) await tx.query(statement)
      outcome = { value: await work() }
      throw new Undo()
    })
  } catch (err) {
    if (!(err instanceof Undo)) throw err
  } finally {
    holder.db = db
  }
  return (outcome as unknown as { value: T }).value
}

const orderCount = async (): Promise<number> => Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM orders'))[0]?.n ?? 0)

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  gates.stripe = new FakeStripe()
  vi.stubEnv('ORDER_SWITCH', ON)
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'); SET ROLE paddock_worker;`)
  await seed(db, gates.stripe as FakeStripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  // Sam's own pass is put aside, so "no credit" means none.
  await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])
  for (let n = 0; n < 10; n += 1) {
    const start = new Date(Date.UTC(2026, 10, 15 + n, 10))
    const id = `10000000-0000-4000-8000-00000000a2${String(n).padStart(2, '0')}`
    await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() })
    DAYS.push(id)
  }
  await insert(db, 'sessions', { id: PEAK_DAY, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.peakBand, start_time: '2026-11-26 18:00:00+00', end_time: '2026-11-26 19:00:00+00' })
  await db.query("UPDATE addons SET sanity_addon_id = 'towel' WHERE id = $1", [ID.addon])
  await db.query("UPDATE events SET sanity_event_id = 'full-moon' WHERE id = $1", [ID.event])
  await db.query("UPDATE membership_plans SET sanity_plan_id = 'core-plan' WHERE id = $1", [ID.plan])
})
afterAll(() => environment.stop())

describe("WQ148: a line's one figure (credits used, money paid on it)", () => {
  const towel = (quantity = 1) => [{ addOn: 'towel', quantity }]

  it('credits only: a seat on a membership credit, and an add-on on an add-on credit ("2 credits")', async () => {
    const answer = await quote({ bookings: [line(day(0), 1, towel())] }, MO)
    expect(answer.bookings[0]?.figure).toEqual({ credits: 2, money: '0.00' })
    const seatOnly = await quote({ bookings: [line(day(0))] }, MO)
    expect(seatOnly.bookings[0]?.figure).toEqual({ credits: 1, money: '0.00' })
    // Two towels on Mo's two add-on credits: each counts ("3 credits"), not the line once.
    const twoTowels = await quote({ bookings: [line(day(0), 1, towel(2))] }, MO)
    expect([twoTowels.bookings[0]?.addOns[0]?.charged, twoTowels.bookings[0]?.figure]).toEqual(['0.00', { credits: 3, money: '0.00' }])
  })

  it('money only: every seat and the add-on paid, together ("£45"); nobody signed in, and Sam with no credit', async () => {
    for (const as of [null, SAM]) {
      const answer = await quote({ bookings: [line(day(0), 2, towel())] }, as)
      expect(answer.bookings[0]?.figure, String(as)).toEqual({ credits: 0, money: '45.00' })
      // The figure is the seats' price and the add-on's charge, as the line's own fields give them.
      expect([answer.bookings[0]?.price, answer.bookings[0]?.addOns.map((addOn) => addOn.charged)]).toEqual(['40.00', ['5.00']])
    }
  })

  it('mixed: Mo\'s seat and towel on credits, a guest paid ("2 credits + £20"); three towels past the add-on credits are paid', async () => {
    const answer = await quote({ bookings: [line(day(0), 2, towel())] }, MO)
    expect(answer.bookings[0]?.figure).toEqual({ credits: 2, money: '20.00' })
    // Mo has two add-on credits: an add-on line of three is paid whole (the rule's, W89b L17), so one credit (the
    // seat) and the guest's £20 with the three towels' charge ("1 credit + £35").
    const threeTowels = await quote({ bookings: [line(day(0), 2, towel(3))] }, MO)
    expect([threeTowels.bookings[0]?.addOns[0]?.charged, threeTowels.bookings[0]?.figure]).toEqual(['15.00', { credits: 1, money: '35.00' }])
  })

  it('a private booking: priced as a whole, no credits ("£100"), for nobody and for Mo', async () => {
    for (const as of [null, MO]) {
      const answer = await quote({ bookings: [{ lineId: 'priv', session: ID.privateSession, people: 2 }] }, as)
      expect([answer.bookings[0]?.bookingType, answer.bookings[0]?.figure], String(as)).toEqual(['private', { credits: 0, money: '100.00' }])
    }
  })

  it('an event: its places\' money, never a credit ("£80"; Mo\'s Herd place and a guest "£60")', async () => {
    const event = { events: [{ lineId: 'ev', event: 'full-moon', places: 2, accountHolderAttending: true }] }
    expect((await quote(event, null)).events[0]?.figure).toEqual({ credits: 0, money: '80.00' })
    expect((await quote(event, MO)).events[0]?.figure).toEqual({ credits: 0, money: '60.00' })
  })

  it('before the discount (the summary takes it off on its own line), and in checkout mode as in the bag', async () => {
    const bag = await quote({ bookings: [line(day(0), 2, towel())] }, null)
    const checkout = await quote({ mode: 'checkout', bookings: [line(day(0), 2, towel())] }, null)
    expect(checkout.bookings[0]?.figure).toEqual(bag.bookings[0]?.figure)
  })
})

describe('WQ149: what Book now does (the checkout quote\'s bookNow)', () => {
  it('a first booking: nothing accepted before, so the checkout (and Mo\'s acceptance there makes the next one direct)', async () => {
    gates.version = VERSION
    expect(await bookNowOf({ bookings: [line(day(1))] }, MO)).toBe('checkout')
    // Mo books day 0 at the checkout, ticking the Terms and the Health & Safety waiver at today's version.
    const first = await checkoutPress([{ ...line(day(0)), guests: [{ name: 'Mo Member' }] }], MO)
    expect(first.status).toBe('paid')
    const [row] = await db.query<{ waiver_version: string; waiver_method: string }>(
      "SELECT bg.waiver_version, bg.waiver_method FROM booking_guests bg JOIN order_line_items oli ON oli.booking_id = bg.booking_id WHERE oli.order_id = $1 AND bg.guest_type = 'account_holder'",
      [first.orderId]
    )
    expect(row).toEqual({ waiver_version: VERSION, waiver_method: 'checkout' })
    expect(await bookNowOf({ bookings: [line(day(1))] }, MO)).toBe('direct')
  })

  it('the Health & Safety page updated since: the checkout; unreadable: the checkout', async () => {
    gates.version = NEWER
    expect(await bookNowOf({ bookings: [line(day(1))] }, MO)).toBe('checkout')
    gates.version = null
    expect(await bookNowOf({ bookings: [line(day(1))] }, MO)).toBe('checkout')
    gates.version = VERSION
    expect(await bookNowOf({ bookings: [line(day(1))] }, MO)).toBe('direct')
  })

  it('money to pay: a guest, a paid towel, a Peak session the membership doesn\'t cover, the credits unticked', async () => {
    gates.version = VERSION
    expect(await bookNowOf({ bookings: [line(day(1), 2)] }, MO)).toBe('checkout')
    expect(await bookNowOf({ bookings: [line(day(1), 1, [{ addOn: 'towel', quantity: 3 }])] }, MO)).toBe('checkout')
    expect(await bookNowOf({ bookings: [line(PEAK_DAY)] }, MO)).toBe('checkout')
    expect(await bookNowOf({ bookings: [line(day(1))], credits: { membership: false, sessionPass: true, addOns: true } }, MO)).toBe('checkout')
    // The towel on an add-on credit is still nothing to pay.
    expect(await bookNowOf({ bookings: [line(day(1), 1, [{ addOn: 'towel', quantity: 1 }])] }, MO)).toBe('direct')
    // Store credit covering the Peak session leaves the card nothing, but it is still money paid: the checkout.
    const coveredByStoreCredit = await during(`UPDATE customers SET store_credit_balance = 100 WHERE id = '${ID.member}'`, () => quote({ mode: 'checkout', bookings: [line(PEAK_DAY)], storeCredit: { amount: '100.00' } }, MO))
    expect([coveredByStoreCredit.checkout?.toPay, coveredByStoreCredit.checkout?.cardNeeded, Number(coveredByStoreCredit.totals.total) > 0, coveredByStoreCredit.checkout?.bookNow]).toEqual(['0.00', false, true, 'checkout'])
  })

  it('no date of birth held: the checkout', async () => {
    gates.version = VERSION
    const way = await during(`UPDATE customers SET date_of_birth = NULL WHERE id = '${ID.member}'`, () => bookNowOf({ bookings: [line(day(1))] }, MO))
    expect(way).toBe('checkout')
  })

  it('signed out: always the checkout, and the page\'s version is never read for it', async () => {
    gates.version = VERSION
    const reads = gates.versionReads
    expect(await bookNowOf({ bookings: [line(day(1))] }, null)).toBe('checkout')
    // Mo with something to pay: not a candidate, so no read either.
    expect(await bookNowOf({ bookings: [line(day(1), 2)] }, MO)).toBe('checkout')
    expect(gates.versionReads).toBe(reads)
    // The rule itself, given a reader: nobody signed in is the checkout, and the reader isn't asked.
    const asked = { mode: 'checkout' as const, bookings: [line(day(1))] }
    const direct = await quote(asked, MO)
    let ownReads = 0
    const reader = async () => {
      ownReads += 1
      return VERSION
    }
    expect(await bookNowWay(db, { input: asked, quote: direct, customer: null, dateOfBirthHeld: true, waiverVersion: reader })).toBe('checkout')
    expect(ownReads).toBe(0)
    expect(await bookNowWay(db, { input: asked, quote: direct, customer: ID.member, dateOfBirthHeld: true, waiverVersion: reader })).toBe('direct')
    expect(ownReads).toBe(1)
  })

  it('anything beside the session (an event, a membership), or someone else attending in Mo\'s place: the checkout', async () => {
    gates.version = VERSION
    const event = { lineId: 'ev', event: 'full-moon', places: 1, accountHolderAttending: true }
    expect(await bookNowOf({ bookings: [line(day(1))], events: [event] }, MO)).toBe('checkout')
    expect(await bookNowOf({ bookings: [line(day(1))], membership: { membershipPlan: 'core-plan', billing: 'monthly' } }, MO)).toBe('checkout')
    expect(await bookNowOf({ bookings: [{ ...line(day(1)), accountHolderAttending: false }] }, MO)).toBe('checkout')
  })

  it('only an acceptance at checkout counts: the same version accepted at the desk (in person) or by email link does not', async () => {
    gates.version = VERSION
    for (const method of ['in_person', 'email_link']) {
      const way = await during(`UPDATE booking_guests SET waiver_method = '${method}' WHERE waiver_method = 'checkout'`, () => bookNowOf({ bookings: [line(day(1))] }, MO))
      expect(way, method).toBe('checkout')
    }
  })

  it('an earlier event place of theirs accepted at checkout counts too; one accepted at the desk or by email link does not', async () => {
    gates.version = VERSION
    const eventBooking = '10000000-0000-4000-8000-00000000a2e1'
    const onlyAnEventPlace = (method: string) => [
      // Mo's session acceptance put aside, so only the event place is left to count.
      "UPDATE booking_guests SET waiver_method = 'in_person' WHERE waiver_method = 'checkout'",
      `INSERT INTO event_bookings (id, event_id, customer_id, places, status) VALUES ('${eventBooking}', '${ID.event}', '${ID.member}', 1, 'confirmed')`,
      `INSERT INTO event_attendees (event_booking_id, attendee_type, name, unit_price, price_level, waiver_accepted, waiver_version, waiver_method) VALUES ('${eventBooking}', 'account_holder', 'Mo Member', 20, 'herd', true, '${VERSION}', '${method}')`,
    ]
    expect(await during(onlyAnEventPlace('checkout'), () => bookNowOf({ bookings: [line(day(1))] }, MO))).toBe('direct')
    for (const method of ['in_person', 'email_link']) {
      expect(await during(onlyAnEventPlace(method), () => bookNowOf({ bookings: [line(day(1))] }, MO)), method).toBe('checkout')
    }
    // A guest's place on the event (not Mo's own) never counts for Mo.
    const aGuestsPlace = onlyAnEventPlace('checkout').map((statement) => statement.replace("'account_holder', 'Mo Member'", "'guest', 'Ash Guest'"))
    expect(await during(aGuestsPlace, () => bookNowOf({ bookings: [line(day(1))] }, MO))).toBe('checkout')
  })

  it('the quote alone (bookNowCandidate): a day already booked, or a full session, is never a candidate', async () => {
    gates.version = VERSION
    // Mo booked day 0 in the first test of this block: one booking a day.
    const sameDay = await quote({ mode: 'checkout', bookings: [line(day(0))] }, MO)
    expect(sameDay.bookings[0]?.problem?.reason).toBe('already_booked_that_day')
    expect(bookNowCandidate({ mode: 'checkout', bookings: [line(day(0))] }, sameDay, true, true)).toBe(false)
    expect(sameDay.checkout?.bookNow).toBe('checkout')
  })
})

describe('WQ149: the Book now press (POST /api/v1/customer/orders with bookNow)', () => {
  it('direct: placed at once, paid, Mo\'s own place named from the record, the waiver recorded at today\'s version, method checkout', async () => {
    gates.version = VERSION
    const answer = await bookNowPress([line(day(2))], MO)
    expect(answer.body.error ?? null).toBeNull()
    const placed = answer.body.data as WebsiteOrderOutput
    expect([placed.status, placed.payment]).toEqual(['paid', null])
    const [mo] = await db.query<{ name: string; date_of_birth: string }>("SELECT trim(first_name || ' ' || last_name) AS name, date_of_birth::text FROM customers WHERE id = $1", [ID.member])
    const guests = await db.query<{ guest_type: string; guest_name: string; date_of_birth: string; waiver_accepted: boolean; waiver_version: string; waiver_method: string; pay_by: string }>(
      'SELECT bg.guest_type, bg.guest_name, bg.date_of_birth::text, bg.waiver_accepted, bg.waiver_version, bg.waiver_method, bg.pay_by FROM booking_guests bg JOIN order_line_items oli ON oli.booking_id = bg.booking_id WHERE oli.order_id = $1',
      [placed.orderId]
    )
    expect(guests).toEqual([
      { guest_type: 'account_holder', guest_name: mo?.name, date_of_birth: mo?.date_of_birth, waiver_accepted: true, waiver_version: VERSION, waiver_method: 'checkout', pay_by: 'membership_credit' },
    ])
    const [order] = await db.query<{ payment_status: string; order_source: string }>('SELECT payment_status, order_source FROM orders WHERE id = $1', [placed.orderId])
    expect(order).toEqual({ payment_status: 'paid', order_source: 'online' })
  })

  it('no longer direct (the page updated, money to pay, a date of birth gone): refused checkout_needed, nothing written', async () => {
    gates.version = VERSION
    const before = await orderCount()
    const refusedAs = async (press: () => Promise<Answer<WebsiteOrderOutput>>) => {
      const answer = await press()
      return [answer.status, answer.body.error?.code, answer.body.error?.details?.reason, answer.body.error?.details?.message]
    }
    const words = [409, 'CONFLICT', 'checkout_needed', WEBSITE_WORDS.checkout_needed]
    gates.version = NEWER
    expect(await refusedAs(() => bookNowPress([line(day(3))], MO))).toEqual(words)
    gates.version = VERSION
    expect(await refusedAs(() => bookNowPress([line(day(3), 2)], MO, { amountDue: '20.00', toPay: '20.00' }))).toEqual(words)
    expect(await refusedAs(() => bookNowPress([line(PEAK_DAY)], MO))).toEqual(words)
    expect(await during(`UPDATE customers SET date_of_birth = NULL WHERE id = '${ID.member}'`, () => refusedAs(() => bookNowPress([line(day(3))], MO)))).toEqual(words)
    // Sam: nothing accepted at checkout before, and no credit.
    expect(await refusedAs(() => bookNowPress([line(day(3))], SAM))).toEqual(words)
    expect(await orderCount()).toBe(before)
  })

  it('a guest can\'t send it (the guest order\'s contract has no bookNow), and the ticks it sends are never what is recorded', async () => {
    const headers = { 'idempotency-key': crypto.randomUUID(), 'turnstile-token': 'good-token' }
    const body = { bookings: [line(day(4))], bookNow: true, agreed: { terms: true, safety: true }, confirmed: { amountDue: '20.00', toPay: '20.00' }, contact: { email: 'new@example.test' } }
    const guest = await json(await (guestOrderRoute as (request: Request) => Promise<Response>)(post('/api/v1/shop/orders', body, headers)))
    expect([guest.status, guest.body.error?.code]).toEqual([400, 'VALIDATION'])
    // Mo's press says nothing was ticked; placed, the waiver is the earlier acceptance carried over.
    gates.version = VERSION
    const answer = await bookNowPress([line(day(4))], MO)
    expect(answer.body.data?.status).toBe('paid')
  })

  it('asked again at the press: Mo\'s credits gone since the panel\'s quote (it said direct) is checkout_needed, nothing written', async () => {
    gates.version = VERSION
    expect(await bookNowOf({ bookings: [line(day(5))] }, MO)).toBe('direct')
    const before = await orderCount()
    const answer = await during(`UPDATE membership_credit_periods SET credits_allocated = 0 WHERE id = '${ID.creditPeriod}'`, () => bookNowPress([line(day(5))], MO))
    expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'checkout_needed'])
    expect(await orderCount()).toBe(before)
  })
})
