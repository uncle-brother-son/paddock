import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type { CustomerOrderInput, GuestOrderInput, PlaceOrderInput, WebsiteOrderOutput } from '@/contracts'
import { POST as guestOrderRoute } from '@/app/api/v1/shop/orders/route'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { adjustMembershipCredits } from '@/server/rules/memberships/credits'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, makeRace, Refused, type Race } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { finaliseOrder } from './finalise-order'
import { refusalDetails } from './order-refusal'
import { placeOrder } from './place-order'
import { reconcile } from './reconcile'
import { undoOrder } from './undo-order'
import { placeWebsiteOrder, type WebsiteOrderDeps, type WebsiteWho } from './website-order'
import { settleWebsiteOrder, type WebsiteSettleOutcome } from './website-settle'
import { WEBSITE_WORDS } from './website-words'

// Brief W89c (W89a plan 9.3, risk 1; W89b report "noticed" 2): the website's order on real Postgres 17.6, two or three
// Worker clients at once through the real driver. The races hold the first transaction open, after its writes, until
// Postgres reports the second waiting on it (testing/race.ts), so none can pass by luck of timing; the free-running ones
// repeat. Stripe is the fake (one process, so its state is shared by every client, as Stripe's is).

vi.setConfig({ testTimeout: 60_000 })

// The guest route's own gates are other tests' (website-order.test.ts); here they let every press through.
const route = vi.hoisted(() => ({ dbs: [] as unknown[], stripe: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => route.dbs.shift(), closeRequestDb: () => {} }))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => null, checkoutAllowed: async () => true }))
vi.mock('@/server/http/turnstile', () => ({ TURNSTILE_HEADER: 'turnstile-token', turnstilePasses: async () => true }))
vi.mock('@/server/rules/orders/waiver-version', () => ({ readHealthAndSafetyVersion: async () => '2026-11-27T10:15:02Z' }))
vi.mock('@/server/stripe/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/stripe/client')>()),
  createStripeClient: () => route.stripe,
}))

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let race: Race
const stripe = new FakeStripe()
const SWITCH = 'website_orders'
const system = { type: 'system' as const, id: null }

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  race = makeRace(pg, first, second)
  route.stripe = stripe
  vi.stubEnv('ORDER_SWITCH', SWITCH)
  vi.stubEnv('LINK_SIGNING_SECRET', 'w89c-postgres-link-signing-secret-for-tests')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await pg.stop()
})

// --- A small world: public saunas at £20 on a Core band, a towel at £5, Herd members with add-on credits

let serviceType: string
let band: string
let plan: string
let staffId: string
let day = 0

beforeAll(async () => {
  serviceType = await fixtures.serviceType(first)
  band = await fixtures.band(first, { price: '20.00' })
  plan = await fixtures.plan(first, { level: 'core', sessions_included: 4 })
  await insert(first, 'membership_band_terms', { membership_level: 'core', band_id: band, credit_eligible: true })
  await insert(first, 'addons', { name: 'Towel', sku: 'TOWEL', base_price: '5.00', sanity_addon_id: 'towel' })
  await first.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2031-12-31')")
  staffId = await insert(first, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w89c-race-jo@example.com', can_issue_refunds: true })
})

/** A session on its own day, in 2030, so nothing in one test can touch another's. */
async function session(row: Record<string, unknown> = {}): Promise<string> {
  day += 1
  const start = new Date(Date.UTC(2030, 0, day, 10)).toISOString()
  const end = new Date(Date.UTC(2030, 0, day, 11)).toISOString()
  return fixtures.session(first, { service_type_id: serviceType, band_id: band, start_time: start, end_time: end, capacity: 10, ...row })
}

/**
 * A Herd member with session credits in a period covering today, and `addonCredits` add-on credits. W89d: the membership
 * starts where its period does (as the replay seed's member), so allocate_membership_credit_periods, which a membership's
 * T2 runs for every membership, finds that period already there and adds none overlapping it.
 */
async function member(addonCredits: number): Promise<{ customer: string; membership: string }> {
  const customer = await fixtures.customer(first)
  const membership = await fixtures.membership(first, { customer_id: customer, plan_id: plan, is_herd: true, addon_credits_remaining: addonCredits })
  await first.query("UPDATE customer_memberships SET start_date = (now() AT TIME ZONE 'Europe/London')::date - 5 WHERE id = $1", [membership])
  await first.query(
    `INSERT INTO membership_credit_periods (membership_id, period_start, period_end, credits_allocated)
     VALUES ($1, (now() AT TIME ZONE 'Europe/London')::date - 5, (now() AT TIME ZONE 'Europe/London')::date + 25, 4)`,
    [membership]
  )
  return { customer, membership }
}

const SAFETY = '2026-11-27T10:15:02Z'
const twenty = { amountDue: '20.00', toPay: '20.00' }
const nothing = { amountDue: '0.00', toPay: '0.00' }
const holderPlace = { name: 'Sam Test', dateOfBirth: '1990-01-01' }

const line = (sessionId: string, extra: Record<string, unknown> = {}) => ({ lineId: `line-${sessionId.slice(-6)}`, session: sessionId, people: 1, guests: [holderPlace], ...extra })

function customerOrder(sessionIds: readonly string[], confirmed: { amountDue: string; toPay: string }, lineExtra: Record<string, unknown> = {}): CustomerOrderInput {
  return { bookings: sessionIds.map((id) => line(id, lineExtra)), agreed: { terms: true, safety: true }, confirmed } as CustomerOrderInput
}

function guestOrder(sessionId: string, email: string): GuestOrderInput {
  return {
    bookings: [line(sessionId, { guests: [{ name: 'Gail Guest', dateOfBirth: '1990-01-01' }] })],
    contact: { email },
    agreed: { terms: true, safety: true },
    confirmed: twenty,
  } as GuestOrderInput
}

const deps = (): WebsiteOrderDeps => ({
  requestId: crypto.randomUUID(),
  startedAt: Date.now(),
  stripe: () => stripe,
  codeLimiter: null,
  waiverVersion: async () => SAFETY,
  orderToken: async () => null,
})

/** A website refusal's reason (website-order.ts: every refusal carries one). */
const websiteReason = (err: unknown): string | null => (err instanceof ApiError ? ((err.details as { reason?: string } | undefined)?.reason ?? null) : null)

/** The website's order on `db` (inside a race it joins the race's transaction), its refusal turned into the race's Refused. */
async function website(db: Db, input: CustomerOrderInput | GuestOrderInput, who: WebsiteWho): Promise<WebsiteOrderOutput> {
  try {
    return await placeWebsiteOrder(db, input, who, deps())
  } catch (err) {
    const reason = websiteReason(err)
    if (reason) throw new Refused(reason)
    throw err
  }
}

/** A staff order (placeOrder) on `db`, its refusal turned into the race's Refused. */
async function staff(db: Db, input: PlaceOrderInput): Promise<unknown> {
  try {
    return await placeOrder(db, input, { actor: { type: 'staff', id: staffId }, requestId: crypto.randomUUID() })
  } catch (err) {
    const details = refusalDetails(err)
    if (details) throw new Refused(details.reason)
    throw err
  }
}

function staffOrder(customerId: string, sessionIds: readonly string[]): PlaceOrderInput {
  return {
    customerId,
    bookings: sessionIds.map((sessionId, i) => ({ sessionId, guests: [{ name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01' }], redemptionSource: 'paid', lineId: `line-${i}` })),
    payment: { method: 'cash' },
    confirmed: { toCollect: 20 * sessionIds.length },
  }
}

const count = async (sql: string, params: readonly string[]): Promise<number> => Number((await first.query<{ n: number }>(sql, [...params]))[0]?.n ?? 0)
const ordersFor = (customer: string) => count('SELECT count(*)::int AS n FROM orders WHERE customer_id = $1', [customer])
const bookingsOf = (customer: string) => count("SELECT count(*)::int AS n FROM bookings WHERE customer_id = $1 AND status <> 'cancelled'", [customer])
const audits = (action: string, orderId: string) => count('SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND entity_id = $2', [action, orderId])

describe('two presses (W89a plan 9.3 item 3)', () => {
  it("one key, the second press while the first is inside Stripe: \"still working\" (W89c2, S2: the website's words); one order, one intent, one record", async () => {
    const email = `w89c-twice-${crypto.randomUUID().slice(0, 8)}@example.test`
    const body = guestOrder(await session(), email)
    const key = crypto.randomUUID()
    const press = async (db: Db) => {
      route.dbs.push(db)
      const response = await guestOrderRoute(
        new Request('https://worker.test/api/v1/shop/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key, 'turnstile-token': 'ok' }, body: JSON.stringify(body) })
      )
      return { status: response.status, body: (await response.json()) as { data?: WebsiteOrderOutput; error?: { code: string; message: string } } }
    }
    const create = stripe.paymentIntents.create
    const inside = deferred()
    const letGo = deferred()
    stripe.paymentIntents.create = (async (...args: unknown[]) => {
      inside.resolve()
      await letGo.promise
      return (create as (...given: unknown[]) => Promise<Stripe.PaymentIntent>)(...args)
    }) as typeof create
    try {
      const one = press(first)
      await inside.promise
      const two = await press(second)
      expect([two.status, two.body.error?.code, two.body.error?.message]).toEqual([409, 'CONFLICT', WEBSITE_WORDS.still_working])
      letGo.resolve()
      const done = await one
      expect([done.status, done.body.data?.status]).toEqual([200, 'pending_payment'])
      const orderId = done.body.data?.orderId as string
      expect(stripe.calls.filter((call) => call.method === 'paymentIntents.create' && call.idempotencyKey === `${orderId}:website-intent`)).toHaveLength(1)
      expect(await count('SELECT count(*)::int AS n FROM customers WHERE email = $1', [email])).toBe(1)
      // Pressed again once it has answered: the stored answer, the same order.
      const again = await press(second)
      expect([again.status, again.body.data?.orderId]).toEqual([200, orderId])
    } finally {
      stripe.paymentIntents.create = create
    }
  })

  it('two keys (two tabs): the second waits on the customer, then Q10 refuses it; one order', async () => {
    const customer = await fixtures.customer(first)
    const days = { first: await session(), second: await session() }
    const result = await race((_tx, who) => website(who === 'first' ? first : second, customerOrder([days[who]], twenty), { kind: 'customer', customerId: customer }), 'commit', 'customers')
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'order_still_processing' } })
    expect([await ordersFor(customer), await bookingsOf(customer)]).toEqual([1, 1])
  })
})

describe('the page, the notice and reconcile on one payment (W89a plan 9.3 item 1, risk 1)', () => {
  it('all three read the success before any finishes it: exactly one T2, the others find it paid; never undone', async () => {
    const customer = await fixtures.customer(first)
    const placed = await website(first, customerOrder([await session()], twenty), { kind: 'customer', customerId: customer })
    const intent = placed.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent, { brand: 'visa', last4: '1881', wallet: 'google_pay' })
    await first.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{created_at}', to_jsonb(now() - interval '20 minutes')) WHERE id = $1", [placed.orderId])

    // Each of the three reads Stripe only once all three are reading: none can finish before another has read.
    const retrieve = stripe.paymentIntents.retrieve
    const reading: Array<() => void> = []
    const allReading = deferred()
    stripe.paymentIntents.retrieve = (async (id: string, ...rest: unknown[]) => {
      if (id === intent && reading.length < 3) {
        await new Promise<void>((go) => {
          reading.push(go)
          if (reading.length === 3) allReading.resolve()
        })
      }
      return (retrieve as (...given: unknown[]) => Promise<Stripe.PaymentIntent>)(id, ...rest)
    }) as typeof retrieve
    void allReading.promise.then(() => reading.forEach((go) => go()))
    let outcomes: [WebsiteSettleOutcome, WebsiteSettleOutcome, Awaited<ReturnType<typeof reconcile>>]
    try {
      outcomes = await Promise.all([
        settleWebsiteOrder(first, stripe, placed.orderId, { actor: { type: 'customer', id: customer }, requestId: 'race-page', caller: 'page', ownedBy: customer }),
        settleWebsiteOrder(second, stripe, placed.orderId, { actor: system, requestId: 'race-notice', caller: 'webhook', paymentIntentId: intent }),
        reconcile(third, stripe, { actor: system, requestId: 'race-reconcile', maxItems: 50, budgetMs: 60_000, orderSwitch: SWITCH }),
      ])
    } finally {
      stripe.paymentIntents.retrieve = retrieve
    }
    expect(reading).toHaveLength(3)
    const [page, notice, run] = outcomes
    const item = run.items.find((one) => one.id === placed.orderId)
    const told = [page.status === 'paid' ? page.reason : page.status, notice.status === 'paid' ? notice.reason : notice.status, item?.outcome]
    expect(told.filter((one) => one === 'finalised')).toHaveLength(1)
    expect(told.filter((one) => one === 'already_paid' || one === 'settled_elsewhere')).toHaveLength(2)
    expect([await audits('order.paid', placed.orderId), await audits('order.undo', placed.orderId)]).toEqual([1, 0])
    const [order] = await first.query<{ payment_status: string; card: unknown }>("SELECT payment_status, reader_payment->'card' AS card FROM orders WHERE id = $1", [placed.orderId])
    expect(order).toEqual({ payment_status: 'paid', card: { brand: 'visa', last4: '1881', wallet: 'google_pay' } })
  })
})

describe('the undo and T2 on one order, each first (W89a plan 9.3 item 2 at the database; a late 3D Secure success)', () => {
  async function succeededOrder(): Promise<{ orderId: string; paid: Stripe.PaymentIntent }> {
    const customer = await fixtures.customer(first)
    const placed = await website(first, customerOrder([await session()], twenty), { kind: 'customer', customerId: customer })
    const intent = placed.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    return { orderId: placed.orderId, paid: await stripe.paymentIntents.retrieve(intent, { expand: ['latest_charge'] }) }
  }

  it('the undo first: T2 waits on the order, then finds it gone and records the payment; reconcile refunds it in full, once', async () => {
    const { orderId, paid } = await succeededOrder()
    const result = await race(
      (_tx, who): Promise<unknown> =>
        who === 'first'
          ? undoOrder(first, orderId, { actor: system, requestId: 'race-undo', why: 'A test: the undo first.' })
          : finaliseOrder(second, orderId, paid, { actor: system, requestId: 'race-t2' }),
      'commit',
      'orders'
    )
    expect(result.first).toMatchObject({ won: { undone: true } })
    expect(result.second).toMatchObject({ won: { finalised: false, reason: 'order_gone' } })
    expect(await audits('order.charge_without_order', orderId)).toBe(1)
    await reconcile(third, stripe, { actor: system, requestId: 'race-late-refund', maxItems: 50, budgetMs: 60_000, orderSwitch: SWITCH })
    await reconcile(third, stripe, { actor: system, requestId: 'race-late-refund-2', maxItems: 50, budgetMs: 60_000, orderSwitch: SWITCH })
    expect(stripe.refundedByIntent.get(paid.id)).toBe(2000)
    expect(stripe.refundsSent.filter((refund) => refund.payment_intent === paid.id)).toHaveLength(1)
  })

  it('T2 first: the undo waits on the order, then finds it paid and gives nothing back', async () => {
    const { orderId, paid } = await succeededOrder()
    const result = await race(
      (_tx, who): Promise<unknown> =>
        who === 'first'
          ? finaliseOrder(first, orderId, paid, { actor: system, requestId: 'race-t2' })
          : undoOrder(second, orderId, { actor: system, requestId: 'race-undo', why: 'A test: T2 first.' }),
      'commit',
      'orders'
    )
    expect(result.first).toMatchObject({ won: { finalised: true } })
    expect(result.second).toMatchObject({ won: { undone: false, reason: 'paid' } })
    expect([await audits('order.paid', orderId), await audits('order.undo', orderId)]).toEqual([1, 0])
  })
})

describe("the last add-on credit: T1 and the staff's credit change at once (W89b report, noticed 2)", () => {
  const towel = { addOns: [{ addOn: 'towel', quantity: 1 }] }
  const minusOne = { creditType: 'addon' as const, amount: -1, reason: 'W89c race' }
  const byStaff = () => ({ actor: { type: 'staff' as const, id: staffId, canIssueRefunds: true }, requestId: crypto.randomUUID() })
  async function adjust(db: Db, membership: string): Promise<unknown> {
    try {
      return await adjustMembershipCredits(db, membership, minusOne, byStaff())
    } catch (err) {
      const reason = websiteReason(err)
      if (reason) throw new Refused(reason)
      throw err
    }
  }
  const creditsLeft = (membership: string) => count('SELECT addon_credits_remaining AS n FROM customer_memberships WHERE id = $1', [membership])

  it('T1 first, holding the membership: the change waits on it, then finds no credit to take; the towel on the one credit', async () => {
    const { customer, membership } = await member(1)
    const day1 = await session()
    const result = await race(
      (_tx, who) => (who === 'first' ? website(first, customerOrder([day1], nothing, towel), { kind: 'customer', customerId: customer }) : adjust(second, membership)),
      'commit',
      'customer_memberships'
    )
    expect(result.first).toMatchObject({ won: { status: 'paid', payment: null } })
    expect(result.second).toMatchObject({ refused: { reason: 'addon_below_zero' } })
    expect(await creditsLeft(membership)).toBe(0)
  })

  it('the change first: T1 waits on the membership, then reads no credit left: the towel is £5 now, refused with the new figures, nothing written', async () => {
    const { customer, membership } = await member(1)
    const day1 = await session()
    const result = await race(
      (_tx, who) => (who === 'first' ? adjust(first, membership) : website(second, customerOrder([day1], nothing, towel), { kind: 'customer', customerId: customer })),
      'commit',
      'customer_memberships'
    )
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'total_changed' } })
    expect([await creditsLeft(membership), await ordersFor(customer), await bookingsOf(customer)]).toEqual([0, 0, 0])
  })
})

describe('the last space: a website order and a staff New Order at once, in opposite basket order (W89a plan 9.3 item 6)', () => {
  async function lastPlaces() {
    return { x: await session({ capacity: 1 }), y: await session({ capacity: 1 }), a: await fixtures.customer(first), b: await fixtures.customer(first) }
  }
  const websiteFor = (customer: string, sessionIds: readonly string[]) => customerOrder(sessionIds, { amountDue: '40.00', toPay: '40.00' })
  const places = async (sessionId: string) => count('SELECT total_booked AS n FROM sessions WHERE id = $1', [sessionId])

  it('the website first: the staff order waits on a session, then is refused naming its line; the website order is whole', async () => {
    const seed = await lastPlaces()
    const result = await race(
      (_tx, who) => (who === 'first' ? website(first, websiteFor(seed.a, [seed.x, seed.y]), { kind: 'customer', customerId: seed.a }) : staff(second, staffOrder(seed.b, [seed.y, seed.x]))),
      'commit',
      'sessions'
    )
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'insufficient_capacity' } })
    expect([await bookingsOf(seed.a), await bookingsOf(seed.b), await ordersFor(seed.b)]).toEqual([2, 0, 0])
  })

  it('the staff order first: the website order waits on a session, then is refused naming its line, in the bag’s words', async () => {
    const seed = await lastPlaces()
    let refusal: ApiError | null = null
    const result = await race(
      async (_tx, who) => {
        if (who === 'first') return staff(first, staffOrder(seed.b, [seed.y, seed.x]))
        try {
          return await placeWebsiteOrder(second, websiteFor(seed.a, [seed.x, seed.y]), { kind: 'customer', customerId: seed.a }, deps())
        } catch (err) {
          if (!(err instanceof ApiError)) throw err
          refusal = err
          throw new Refused(websiteReason(err) ?? err.code)
        }
      },
      'commit',
      'sessions'
    )
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'line_unavailable' } })
    expect((refusal as ApiError | null)?.details).toMatchObject({ line: { kind: 'booking', index: 0 } })
    expect([await bookingsOf(seed.a), await ordersFor(seed.a), await bookingsOf(seed.b)]).toEqual([0, 0, 2])
  })

  it('one order whole, the other refused on its line, nothing partial and never a deadlock, in 50 free-running races', async () => {
    const told = async (work: () => Promise<unknown>): Promise<string> => {
      try {
        await work()
        return 'won'
      } catch (err) {
        if (!(err instanceof ApiError)) return `${(err as Error).name}: ${(err as Error).message}`
        const details = err.details as { reason?: string; line?: { kind: string; index: number } } | undefined
        return `${details?.reason ?? err.code} on ${details?.line?.kind ?? 'the order'} ${details?.line?.index ?? ''}`.trim()
      }
    }
    const outcomes: Record<string, number> = {}
    for (let round = 0; round < 50; round += 1) {
      const seed = await lastPlaces()
      // Each in a transaction it joins, so neither is run again after a deadlock (one would show here).
      const results = await Promise.all([
        told(() => first.transaction(() => placeWebsiteOrder(first, websiteFor(seed.a, [seed.x, seed.y]), { kind: 'customer', customerId: seed.a }, deps()))),
        told(() => second.transaction(() => placeOrder(second, staffOrder(seed.b, [seed.y, seed.x]), { actor: { type: 'staff', id: staffId }, requestId: crypto.randomUUID() }))),
      ])
      const key = [...results].sort().join(' + ')
      outcomes[key] = (outcomes[key] ?? 0) + 1
      expect([await bookingsOf(seed.a), await bookingsOf(seed.b)].sort()).toEqual([0, 2])
      expect([await places(seed.x), await places(seed.y)]).toEqual([1, 1])
      expect((await ordersFor(seed.a)) + (await ordersFor(seed.b))).toBe(1)
    }
    const allowed = new Set(['line_unavailable on booking 0 + won', 'insufficient_capacity on booking 0 + won'])
    expect(Object.keys(outcomes).filter((key) => !allowed.has(key))).toEqual([])
    expect(Object.values(outcomes).reduce((sum, n) => sum + n, 0)).toBe(50)
  }, 180_000)
})

describe('two guests with the same new email at once (W89a plan 9.3 item 7, as WQ140 changed it)', () => {
  it('the second waits on the first record, then is refused email_needs_code: one record, one order', async () => {
    const email = `w89c-same-${crypto.randomUUID().slice(0, 8)}@example.test`
    const days = { first: await session(), second: await session() }
    const result = await race((_tx, who) => website(who === 'first' ? first : second, guestOrder(days[who], email), { kind: 'guest' }), 'commit')
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'email_needs_code' } })
    expect(await count('SELECT count(*)::int AS n FROM customers WHERE lower(email) = lower($1)', [email])).toBe(1)
    expect(await count('SELECT count(*)::int AS n FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.email = $1', [email])).toBe(1)
  })

  it('the first rolls back: the second makes the record and its order', async () => {
    const email = `w89c-back-${crypto.randomUUID().slice(0, 8)}@example.test`
    const days = { first: await session(), second: await session() }
    const result = await race((_tx, who) => website(who === 'first' ? first : second, guestOrder(days[who], email), { kind: 'guest' }), 'rollback')
    expect(result.second).toHaveProperty('won')
    expect(await count('SELECT count(*)::int AS n FROM customers WHERE email = $1', [email])).toBe(1)
    expect(await count('SELECT count(*)::int AS n FROM bookings WHERE session_id = $1', [days.second])).toBe(1)
  })
})

describe("the undo of a guest's record while a staff order names it (W89a plan 9.3 item 8)", () => {
  async function guestRecordOrder(): Promise<{ orderId: string; record: string }> {
    const email = `w89c-record-${crypto.randomUUID().slice(0, 8)}@example.test`
    const placed = await website(first, guestOrder(await session(), email), { kind: 'guest' })
    const [row] = await first.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId])
    return { orderId: placed.orderId, record: row?.customer_id as string }
  }
  const undoneDetails = async (orderId: string) =>
    (await first.query<{ details: { customerRemoved?: boolean } }>("SELECT details FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [orderId]))[0]?.details

  it('the staff order first: the undo waits on the customer, then sees it and keeps the record', async () => {
    const { orderId, record } = await guestRecordOrder()
    const desk = await session()
    const result = await race(
      (_tx, who) => (who === 'first' ? staff(first, staffOrder(record, [desk])) : undoOrder(second, orderId, { actor: system, requestId: 'race-undo-record', why: 'A test: the record named meanwhile.' })),
      'commit',
      'customers'
    )
    expect(result.second).toMatchObject({ won: { undone: true } })
    expect(await count('SELECT count(*)::int AS n FROM customers WHERE id = $1', [record])).toBe(1)
    expect([await ordersFor(record), (await undoneDetails(orderId))?.customerRemoved]).toEqual([1, false])
  })

  it('the undo first: the staff order waits on the customer, then finds it gone and is refused, nothing written', async () => {
    const { orderId, record } = await guestRecordOrder()
    const desk = await session()
    const result = await race(
      (_tx, who) => (who === 'first' ? undoOrder(first, orderId, { actor: system, requestId: 'race-undo-record', why: 'A test: the undo first.' }) : staff(second, staffOrder(record, [desk]))),
      'commit',
      'customers'
    )
    expect(result.first).toMatchObject({ won: { undone: true } })
    expect(result.second).toMatchObject({ refused: { reason: 'customer_not_found' } })
    expect([await count('SELECT count(*)::int AS n FROM customers WHERE id = $1', [record]), (await undoneDetails(orderId))?.customerRemoved]).toEqual([0, true])
    expect(await count('SELECT count(*)::int AS n FROM bookings WHERE session_id = $1', [desk])).toBe(0)
  })
})

// Brief W89d (W89a plan 9.3 item 5, risk 2): a membership's subscription, which the page, Stripe's notice and reconcile
// can all reach once its payment has succeeded. One start at a time (W13c): the press whose start is written makes it;
// the others find the order paid, or are held off while that start is young, sending nothing. Never two subscriptions.
describe('W89d: a membership the page, the notice and reconcile reach at once', () => {
  beforeAll(async () => {
    await fixtures.plan(first, {
      name: 'Race Core',
      level: 'core',
      sessions_included: 4,
      price_monthly: '40.00',
      price_yearly: '400.00',
      stripe_price_id: 'price_w89d_race',
      stripe_price_id_yearly: 'price_w89d_race_yearly',
      sanity_plan_id: 'race-plan',
    })
    stripe.addPrice('price_w89d_race', 4000, 'month')
  })

  const membershipOrder = (email: string): GuestOrderInput =>
    ({
      membership: { membershipPlan: 'race-plan', billing: 'monthly' },
      buyer: { firstName: 'Ria', lastName: 'Race', dateOfBirth: '1990-01-01' },
      contact: { email },
      agreed: { terms: true, membership: true },
      confirmed: { amountDue: '40.00', toPay: '40.00' },
    }) as GuestOrderInput

  /** A guest's membership placed and paid in the browser, not yet settled by anyone. */
  async function paidMembership(): Promise<{ orderId: string; intent: string; customer: string }> {
    const placed = await website(first, membershipOrder(`w89d-race-${crypto.randomUUID().slice(0, 8)}@example.test`), { kind: 'guest' })
    const intent = placed.payment?.paymentIntentId as string
    stripe.confirmCardPayment(intent)
    const customer = (await first.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId]))[0]?.customer_id as string
    return { orderId: placed.orderId, intent, customer }
  }
  const subscriptionsFor = (orderId: string) => stripe.subscriptionsMade.filter((id) => stripe.subscription(id)?.metadata['order_id'] === orderId)
  const membershipRows = (customer: string) => count('SELECT count(*)::int AS n FROM customer_memberships WHERE customer_id = $1', [customer])
  const page = (db: Db, orderId: string) => settleWebsiteOrder(db, stripe, orderId, { actor: system, requestId: 'w89d-race-page', caller: 'page' })
  const notice = (db: Db, orderId: string, intent: string) => settleWebsiteOrder(db, stripe, orderId, { actor: system, requestId: 'w89d-race-notice', caller: 'webhook', paymentIntentId: intent })

  /** One outcome: paid once, one membership row, one live subscription, nothing refunded. */
  async function paidOnce(orderId: string, intent: string, customer: string): Promise<void> {
    expect((await first.query<{ payment_status: string }>('SELECT payment_status FROM orders WHERE id = $1', [orderId]))[0]?.payment_status).toBe('paid')
    expect([await audits('order.paid', orderId), await membershipRows(customer), subscriptionsFor(orderId).length]).toEqual([1, 1, 1])
    expect(stripe.subscription(subscriptionsFor(orderId)[0] as string)?.status).toBe('active')
    expect(stripe.refundsSent.filter((refund) => refund.payment_intent === intent)).toEqual([])
  }

  it('free-running, 20 rounds: the page and the notice at once: one subscription, paid once, one membership row; the other finds it paid or is held off, sending nothing', async () => {
    const told: string[] = []
    for (let round = 0; round < 20; round += 1) {
      const { orderId, intent, customer } = await paidMembership()
      const both = await Promise.all([page(first, orderId), notice(second, orderId, intent)])
      const said = both.map((one) => (one.status === 'paid' ? one.reason : one.status === 'pending' ? one.reason : one.status))
      expect(said.filter((one) => one === 'finalised')).toHaveLength(1)
      for (const one of said) expect(['finalised', 'already_paid', 'subscription_starting']).toContain(one)
      expect(stripe.calls.filter((call) => call.method === 'subscriptions.create' && call.idempotencyKey === `${orderId}:subscription`)).toHaveLength(1)
      await paidOnce(orderId, intent, customer)
      told.push(said.join('/'))
    }
    process.stdout.write(`\nW89d the page and the notice at once, free-running: ${JSON.stringify(told)}\n`)
  })

  it("held: the page inside Stripe's subscription create; the notice, and reconcile past the window, at that moment: both held off (its start is young), nothing sent; the page finishes it", async () => {
    const { orderId, intent, customer } = await paidMembership()
    await first.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{created_at}', to_jsonb(now() - interval '20 minutes')) WHERE id = $1", [orderId])
    const create = stripe.subscriptions.create
    const inside = deferred()
    const letGo = deferred()
    stripe.subscriptions.create = (async (...args: unknown[]) => {
      inside.resolve()
      await letGo.promise
      return (create as (...given: unknown[]) => Promise<Stripe.Subscription>)(...args)
    }) as typeof create
    try {
      const pressing = page(first, orderId)
      await inside.promise
      expect(await notice(second, orderId, intent)).toMatchObject({ status: 'pending', reason: 'subscription_starting' })
      const run = await reconcile(third, stripe, { actor: system, requestId: 'w89d-race-reconcile', maxItems: 50, budgetMs: 60_000, orderSwitch: SWITCH })
      expect(run.items.find((item) => item.id === orderId)).toMatchObject({ outcome: 'left', reason: 'subscription_starting' })
      // Neither sent one (the page's own is still held before it reaches Stripe).
      const creates = () => stripe.calls.filter((call) => call.method === 'subscriptions.create' && call.idempotencyKey === `${orderId}:subscription`)
      expect(creates()).toHaveLength(0)
      letGo.resolve()
      expect(await pressing).toMatchObject({ status: 'paid', reason: 'finalised' })
      expect(creates()).toHaveLength(1)
    } finally {
      stripe.subscriptions.create = create
      letGo.resolve()
    }
    await paidOnce(orderId, intent, customer)
    // Afterwards the notice and reconcile find it paid.
    expect(await notice(second, orderId, intent)).toMatchObject({ status: 'paid', reason: 'already_paid' })
  })

  it('two tabs: a second membership order while the first is held (Q10 counts a membership whatever is left to pay): refused, one order', async () => {
    const customer = await fixtures.customer(first, { stripe_customer_id: null })
    const body = (): CustomerOrderInput =>
      ({ membership: { membershipPlan: 'race-plan', billing: 'monthly' }, buyer: { dateOfBirth: '1990-01-01' }, agreed: { terms: true, membership: true }, confirmed: { amountDue: '40.00', toPay: '40.00' } }) as CustomerOrderInput
    const result = await race((_tx, who) => website(who === 'first' ? first : second, body(), { kind: 'customer', customerId: customer }), 'commit', 'customers')
    expect(result.first).toHaveProperty('won')
    expect(result.second).toMatchObject({ refused: { reason: 'order_still_processing' } })
    expect(await ordersFor(customer)).toBe(1)
  })
})
