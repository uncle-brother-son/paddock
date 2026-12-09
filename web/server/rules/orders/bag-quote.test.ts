import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteOutput } from '@/contracts'
import { POST as customerRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as publicRoute } from '@/app/api/v1/shop/bag-quote/route'
import type { Db } from '@/server/db'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { REPLAY_NOW, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { BAG_WORDS } from './bag-words'
import { priceBasket } from './price-basket'

// Brief W86e (W86a plan 6; WQ110-WQ120): the website's bag quote, through its two routes as the website will call
// them, on the replay's seed and live schema (its clock: 10 Nov 2026 09:00). The public route prices for nobody; the
// customer route for the token's customer, never the body's. Sanity ids are given to the seed's rows here.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
// The token is the Supabase user's id; the customer is found from it by the real authenticateCustomer.
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

/** Sam (ID.customer: no membership) and Mo (ID.member: Core, Herd, 4 credits this period) signed in. */
const SAM = '33000000-0000-4000-8000-00000000e001'
const MO = '33000000-0000-4000-8000-00000000e002'

// Sessions beside the seed's (Core 12 Nov 10:00, Peak 14 Nov 18:00, private 13 Nov 10:00-12:00).
const DAY15 = '10000000-0000-4000-8000-0000000086e1'
const DAY16 = '10000000-0000-4000-8000-0000000086e2'
const DAY17 = '10000000-0000-4000-8000-0000000086e3'
const DAY18 = '10000000-0000-4000-8000-0000000086e4'
const SAME_DAY_12 = '10000000-0000-4000-8000-0000000086e5'
const FULL_11 = '10000000-0000-4000-8000-0000000086e6'
const SOON = '10000000-0000-4000-8000-0000000086e7'
const MEMBERS_EVENT = '10000000-0000-4000-8000-0000000086e8'
const TSHIRT = '10000000-0000-4000-8000-0000000086e9'
const TSHIRT_M = '10000000-0000-4000-8000-0000000086ea'
const TSHIRT_L = '10000000-0000-4000-8000-0000000086eb'

let environment: ReplayEnvironment
let db: Db

type Answer = { status: number; body: { ok: boolean; data?: BagQuoteOutput; error?: { code: string; message: string } } }

async function bag(body: unknown, as: string | null = null): Promise<Answer> {
  const route = (as ? customerRoute : publicRoute) as (request: Request) => Promise<Response>
  const response = await route(
    new Request(`https://worker.test/api/v1/${as ? 'customer' : 'shop'}/bag-quote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
      body: JSON.stringify(body),
    })
  )
  return { status: response.status, body: (await response.json()) as Answer['body'] }
}
/** The answer, failing the test on a refusal. */
async function quote(body: Record<string, unknown>, as: string | null = null): Promise<BagQuoteOutput> {
  const answer = await bag({ mode: 'bag', ...body }, as)
  expect(answer.body.error ?? null).toBeNull()
  return answer.body.data as BagQuoteOutput
}

class Undo extends Error {}
/** Runs `work` with a change to the seed, inside a transaction that is then rolled back. */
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

const booking = (session: string, people = 1, extra: Record<string, unknown> = {}) => ({ lineId: `b-${session.slice(-2)}-${people}`, session, people, ...extra })
const seats = (answer: BagQuoteOutput) => answer.bookings.map((b) => b.seats.map((s) => [s.who, s.payBy, s.price, s.creditFrom?.boughtHere ?? null]))
const core = { membership: { membershipPlan: 'core-plan', billing: 'monthly' } }

beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'); SET ROLE paddock_worker;`)
  await seed(db, new FakeStripe())
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  await db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  // Sam's own pass is put aside, so "no credit" means none.
  await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])

  const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
  const at = (id: string, day: string, hour = '10') => insert(db, 'sessions', { ...session, id, start_time: `2026-11-${day} ${hour}:00:00+00`, end_time: `2026-11-${day} ${Number(hour) + 1}:00:00+00` })
  await at(DAY15, '15')
  await at(DAY16, '16')
  await at(DAY17, '17')
  await at(DAY18, '18')
  await at(SAME_DAY_12, '12', '15')
  await insert(db, 'sessions', { ...session, id: FULL_11, capacity: 1, total_booked: 1, start_time: '2026-11-11 10:00:00+00', end_time: '2026-11-11 11:00:00+00' })
  // 31 minutes after the clock: still bookable online (WQ66).
  await insert(db, 'sessions', { ...session, id: SOON, start_time: '2026-11-10 09:31:00+00', end_time: '2026-11-10 10:31:00+00' })

  await insert(db, 'events', {
    id: MEMBERS_EVENT,
    name: 'Members Moon',
    starts_at: '2026-12-08 19:00:00+00',
    ends_at: '2026-12-08 21:00:00+00',
    refund_cutoff_at: '2026-12-07 19:00:00+00',
    capacity: 10,
    access: 'members_only',
    active: true,
    price_public: '50.00',
    price_pre_herd: '40.00',
    price_herd: '30.00',
  })
  await insert(db, 'products', { id: TSHIRT, name: 'The Paddock T-Shirt', base_price: '45.00', fulfillment_method: 'shipping' })
  await insert(db, 'product_variants', { id: TSHIRT_M, product_id: TSHIRT, sku: 'TEE-M', size: 'Medium', stock_quantity: 1 })
  await insert(db, 'product_variants', { id: TSHIRT_L, product_id: TSHIRT, sku: 'TEE-L', size: 'Large', stock_quantity: 0 })

  // The website's ids.
  const sanity = async (table: string, column: string, value: string, id: string) => {
    // Table and column are this file's own names, never a value.
    const update = `UPDATE ${table} SET ${column} = $1 WHERE id = $2`
    await db.query(update, [value, id])
  }
  await sanity('products', 'sanity_product_id', 'soap', ID.product)
  await sanity('products', 'sanity_product_id', 'candle', ID.candle)
  await sanity('products', 'sanity_product_id', 'tshirt', TSHIRT)
  await sanity('addons', 'sanity_addon_id', 'towel', ID.addon)
  await sanity('addons', 'sanity_addon_id', 'robe', ID.robe)
  await sanity('events', 'sanity_event_id', 'full-moon', ID.event)
  await sanity('events', 'sanity_event_id', 'members-moon', MEMBERS_EVENT)
  await sanity('membership_plans', 'sanity_plan_id', 'core-plan', ID.plan)
  await sanity('session_pass_types', 'sanity_pass_type_id', 'five-pass', ID.passType)
  await sanity('gift_card_types', 'sanity_gift_card_type_id', 'gift-card', ID.giftCardType)
  // Soap has a member price (WQ113's test).
  await db.query("UPDATE products SET member_price = '10.00' WHERE id = $1", [ID.product])
})
afterAll(() => environment.stop())

describe('who is asking', () => {
  const sameBag = {
    bookings: [booking(ID.session, 2, { addOns: [{ addOn: 'towel', quantity: 1 }] })],
    events: [{ lineId: 'e1', event: 'full-moon', places: 2, accountHolderAttending: true }],
  }

  it('public vs signed in, the same bag: nobody pays public prices; Mo uses a credit and pays the Herd price', async () => {
    const nobody = await quote(sameBag)
    expect(seats(nobody)).toEqual([[['you', 'paid', '20.00', null], ['guest', 'paid', '20.00', null]]])
    expect(nobody.events[0]?.places.map((p) => [p.who, p.priceLevel, p.price, p.publicPrice])).toEqual([
      ['you', 'public', '40.00', '40.00'],
      ['guest', 'public', '40.00', '40.00'],
    ])
    expect(nobody.totals).toEqual({ creditsUsed: { sessions: 0 }, subtotal: '125.00', postage: null, promoDiscount: '0.00', total: '125.00' })

    const mo = await quote(sameBag, MO)
    expect(seats(mo)).toEqual([[['you', 'membership_credit', '0.00', false], ['guest', 'paid', '20.00', null]]])
    expect(mo.events[0]?.places.map((p) => [p.who, p.priceLevel, p.price, p.publicPrice])).toEqual([
      ['you', 'herd', '20.00', '40.00'],
      ['guest', 'public', '40.00', '40.00'],
    ])
    // W89b (W89a plan L17): Mo is Herd with add-on credits, so the Worker puts his towel on one (Figma's "× 1 credit"),
    // where W86e charged it £5: 85.00 then.
    expect(mo.bookings[0]?.addOns.map((addOn) => [addOn.name, addOn.charged])).toEqual([['Towel', '0.00']])
    expect(mo.totals).toEqual({ creditsUsed: { sessions: 1 }, subtotal: '80.00', postage: null, promoDiscount: '0.00', total: '80.00' })
  })

  it('W88 (WQ122): the guests\' total on a booking and an event, for the bag\'s one guests row; none with no guests', async () => {
    const guests = (answer: BagQuoteOutput) => [answer.bookings.map((b) => b.guestsPrice), answer.events.map((e) => e.guestsPrice)]
    expect(guests(await quote(sameBag))).toEqual([['20.00'], ['40.00']])
    // Mo's own seat is a credit and Mo's own place the Herd price: the guests' total is still only theirs.
    expect(guests(await quote(sameBag, MO))).toEqual([['20.00'], ['40.00']])
    const three = { bookings: [booking(ID.session, 3)], events: [{ lineId: 'e1', event: 'full-moon', places: 3, accountHolderAttending: true }] }
    expect(guests(await quote(three, MO))).toEqual([['40.00'], ['80.00']])
    const alone = { bookings: [booking(ID.session, 1)], events: [{ lineId: 'e1', event: 'full-moon', places: 1, accountHolderAttending: true }] }
    expect(guests(await quote(alone))).toEqual([[null], [null]])
  })

  it('the customer is the token\'s: a customerId in the body is refused, and Sam is never priced as Mo', async () => {
    const refused = await bag({ mode: 'bag', customerId: ID.member, ...sameBag }, SAM)
    expect([refused.status, refused.body.error?.code]).toEqual([400, 'VALIDATION'])
    expect(seats(await quote(sameBag, SAM))[0]?.[0]).toEqual(['you', 'paid', '20.00', null])
  })

  it('no token, no customer route', async () => {
    const response = await (customerRoute as (request: Request) => Promise<Response>)(
      new Request('https://worker.test/api/v1/customer/bag-quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'bag' }) })
    )
    expect(response.status).toBe(401)
  })

  it('a price, a way to pay or an unknown key in the body is refused (never read)', async () => {
    for (const body of [
      { mode: 'bag', products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1, unitPrice: 1 }] },
      { mode: 'bag', bookings: [{ ...booking(ID.session), redemptionSource: 'membership_credit' }] },
      { mode: 'bag', payment: { method: 'card' } },
      { mode: 'bag', membership: { membershipPlan: 'core-plan', billing: 'monthly', membershipId: ID.membership } },
      { mode: 'bag', bookings: [booking(ID.session, 11)] },
      { mode: 'bag', products: Array.from({ length: 31 }, (_, i) => ({ lineId: `p${i}`, product: 'soap', size: null, quantity: 1 })) },
    ]) {
      const answer = await bag(body)
      expect([answer.status, answer.body.error?.code], JSON.stringify(body).slice(0, 80)).toEqual([400, 'VALIDATION'])
    }
  })
})

describe('credits and member prices (WQ112, WQ113, WQ119)', () => {
  it('WQ112: one credit goes to the earliest session in the bag, not the first sent', async () => {
    const answer = await during(`UPDATE membership_credit_periods SET credits_allocated = 1 WHERE id = '${ID.creditPeriod}'`, () =>
      quote({ bookings: [booking(DAY16), booking(DAY15)] }, MO)
    )
    expect(seats(answer)).toEqual([[['you', 'paid', '20.00', null]], [['you', 'membership_credit', '0.00', false]]])
    expect(answer.totals.creditsUsed.sessions).toBe(1)
  })

  it('WQ113: beside a membership in the bag, products and add-ons are at the member price', async () => {
    const lines = { bookings: [booking(DAY15, 1, { addOns: [{ addOn: 'robe', quantity: 1 }] })], products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] }
    const without = await quote(lines)
    const beside = await quote({ ...lines, ...core })
    expect([without.products[0]?.unitPrice, without.bookings[0]?.addOns[0]?.charged]).toEqual(['12.00', '10.00'])
    expect([beside.products[0]?.unitPrice, beside.bookings[0]?.addOns[0]?.charged]).toEqual(['10.00', '8.00'])
    // The session itself is the new membership's credit.
    expect(seats(beside)).toEqual([[['you', 'membership_credit', '0.00', true]]])
    expect(beside.membership).toMatchObject({ membershipPlan: 'core-plan', price: '40.00', renewsOn: '2026-12-10', creditsUsable: true, leftOut: false, problem: null })
  })

  it('WQ119: the 5th session beside a 4-session membership is paid as a member pays (plan_seat_terms), not the public price', async () => {
    const answer = await during(`UPDATE membership_band_terms SET discount_percent = 10 WHERE id = '${ID.terms}'`, () =>
      quote({ bookings: [DAY18, DAY15, ID.session, DAY17, DAY16].map((id) => booking(id)), ...core }, SAM)
    )
    // Earliest four on the new plan's credits; the 18th paid at the member's 10% off (£20 public).
    expect(seats(answer)).toEqual([
      [['you', 'paid', '18.00', null]],
      [['you', 'membership_credit', '0.00', true]],
      [['you', 'membership_credit', '0.00', true]],
      [['you', 'membership_credit', '0.00', true]],
      [['you', 'membership_credit', '0.00', true]],
    ])
    expect(answer.totals).toMatchObject({ creditsUsed: { sessions: 4 }, subtotal: '58.00', total: '58.00' })
  })

  it('WQ119: a Peak session beside a Core membership is at the plan\'s Peak price; without the membership, the public price', async () => {
    const [{ unit_price: planPeak }] = await db.query<{ unit_price: string }>('SELECT unit_price::text FROM plan_seat_terms($1, $2)', [ID.plan, ID.peakSession])
    expect(Number(planPeak)).toBeLessThan(25.5)
    const beside = await quote({ bookings: [booking(ID.peakSession)], ...core }, SAM)
    expect(seats(beside)).toEqual([[['you', 'paid', Number(planPeak).toFixed(2), null]]])
    expect(seats(await quote({ bookings: [booking(ID.peakSession)] }, SAM))).toEqual([[['you', 'paid', '25.50', null]]])
  })

  it('WQ119 is for list-form baskets only: the published staff app\'s single fields keep the public price (WQ117)', async () => {
    const basket = { customerId: ID.customer, membershipPlanId: ID.plan, membershipBillingFrequency: 'monthly' }
    const auto = { sessionId: ID.peakSession, guests: [{ name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01' }], redemptionSource: 'auto' }
    const single = await priceBasket(db, { ...basket, booking: auto })
    const listed = await priceBasket(db, { ...basket, bookings: [auto] })
    expect(single.bookings[0]?.seats[0]?.unitPrice).toBe(25.5)
    expect(listed.bookings[0]?.seats[0]?.unitPrice).toBeLessThan(25.5)
  })

  it('WQ120: a member signed in can\'t buy another membership: flagged, left out, the rest priced; the public route prices it', async () => {
    const lines = { bookings: [booking(DAY15)], ...core }
    const mo = await quote(lines, MO)
    expect(mo.membership).toMatchObject({ leftOut: true, price: '0.00', creditsUsable: false, problem: { reason: 'already_a_member', message: BAG_WORDS.already_a_member } })
    expect(seats(mo)).toEqual([[['you', 'membership_credit', '0.00', false]]])
    expect(mo.totals.total).toBe('0.00')
    const nobody = await quote(lines)
    expect(nobody.membership).toMatchObject({ leftOut: false, price: '40.00', problem: null })
  })
})

describe('lines left out, the rest priced (lead call L6)', () => {
  it('a full session is left out with its words; the rest is priced', async () => {
    const answer = await quote({ bookings: [booking(FULL_11), booking(DAY15)], products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] })
    expect(answer.bookings.map((b) => [b.leftOut, b.problem])).toEqual([
      [true, { reason: 'session_full', message: BAG_WORDS.session_full }],
      [false, null],
    ])
    expect(answer.totals).toMatchObject({ subtotal: '32.00', total: '32.00' })
  })

  it('not enough spaces for the party: how many are left', async () => {
    const answer = await during(`UPDATE sessions SET total_booked = 8 WHERE id = '${DAY15}'`, () => quote({ bookings: [booking(DAY15, 3)] }))
    expect(answer.bookings[0]?.problem).toEqual({ reason: 'not_enough_spaces', message: 'Only 2 spaces are left in this session.' })
    expect(answer.totals.total).toBe('0.00')
  })

  it('one booking a day: the later line on the same day is flagged and left out (WQ116)', async () => {
    const answer = await quote({ bookings: [booking(ID.session), booking(SAME_DAY_12)] }, SAM)
    expect(answer.bookings.map((b) => [b.leftOut, b.problem?.reason ?? null])).toEqual([
      [false, null],
      [true, 'already_booked_that_day'],
    ])
    expect(answer.totals.total).toBe('20.00')
  })

  it('stock short: lowered to what is left, with Figma\'s words; none left: sold out and left out', async () => {
    const answer = await quote({
      products: [
        { lineId: 'm', product: 'tshirt', size: 'Medium', quantity: 2 },
        { lineId: 'l', product: 'tshirt', size: 'Large', quantity: 1 },
      ],
    })
    expect(answer.products.map((p) => [p.quantity, p.unitPrice, p.lineTotal, p.available, p.leftOut, p.problem])).toEqual([
      [1, '45.00', '45.00', true, false, { reason: 'quantity_reduced', message: 'Only 1 left. Quantity reduced to 1.' }],
      [0, '45.00', '0.00', false, true, { reason: 'sold_out', message: 'Sold out.' }],
    ])
    expect(answer.totals).toMatchObject({ subtotal: '45.00', postage: { method: 'standard', amount: '4.95', freeOver: '50.00' }, total: '49.95' })
  })

  it('a members-only event: refused for nobody (the Event page\'s Sign in), priced for a member', async () => {
    const line = { events: [{ lineId: 'e', event: 'members-moon', places: 1, accountHolderAttending: true }] }
    const nobody = await quote(line)
    expect(nobody.events[0]).toMatchObject({ leftOut: true, problem: { reason: 'members_only', message: BAG_WORDS.members_only } })
    expect(nobody.totals.total).toBe('0.00')
    const mo = await quote(line, MO)
    expect(mo.events[0]).toMatchObject({ leftOut: false, problem: null, price: '30.00', startsAt: '2026-12-08T19:00:00+00:00' })
  })

  it('an id the database doesn\'t know is not on sale, on its own line', async () => {
    const answer = await quote({
      events: [
        { lineId: 'a', event: 'no-such-event', places: 1, accountHolderAttending: true },
        { lineId: 'b', event: 'also-unknown', places: 1, accountHolderAttending: true },
      ],
      products: [{ lineId: 'p', product: 'no-such-product', size: null, quantity: 1 }],
      bookings: [booking(DAY15, 1, { addOns: [{ addOn: 'no-such-addon', quantity: 1 }] })],
      giftCards: [
        { lineId: 'g0', giftCard: 'no-such-card', format: 'digital', amount: '60.00', recipient: null },
        { lineId: 'g1', giftCard: 'gift-card', format: 'digital', amount: '60.00', recipient: null },
      ],
    })
    expect(answer.events.map((e) => e.problem?.reason)).toEqual(['not_on_sale', 'not_on_sale'])
    expect(answer.products[0]).toMatchObject({ leftOut: true, problem: { reason: 'not_on_sale' } })
    expect(answer.bookings[0]).toMatchObject({ leftOut: true, problem: { reason: 'addon_unavailable' } })
    expect(answer.giftCards.map((g) => [g.amount, g.leftOut, g.problem?.reason ?? null])).toEqual([
      ['60.00', true, 'not_on_sale'],
      ['60.00', false, null],
    ])
    expect(answer.totals.total).toBe('60.00')
  })

  it('a membership not on sale: flagged, left out, no credits used from it', async () => {
    const answer = await during(`UPDATE membership_plans SET active = false WHERE id = '${ID.plan}'`, () => quote({ bookings: [booking(DAY15)], ...core }, SAM))
    expect(answer.membership).toMatchObject({ leftOut: true, price: '0.00', creditsUsable: false, problem: { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.membership } })
    expect(seats(answer)).toEqual([[['you', 'paid', '20.00', null]]])
    expect(answer.totals.total).toBe('20.00')
  })

  it('a private session past its largest priced group: how many it takes, by the online rule', async () => {
    const answer = await during(`UPDATE service_type_price_tiers SET max_people = 4 WHERE id = '${ID.privateTier}'`, () => quote({ bookings: [booking(ID.privateSession, 6)] }))
    expect(answer.bookings[0]).toMatchObject({ leftOut: true, problem: { reason: 'too_many_people', message: 'This session takes up to 4 people.' } })
  })
})

describe('the online booking rule, asked again (WQ66)', () => {
  it('31 minutes before: bookable; 30: closed and left out', async () => {
    expect((await quote({ bookings: [booking(SOON)] })).bookings[0]?.problem).toBeNull()
    vi.setSystemTime(new Date('2026-11-10T09:01:00.000Z'))
    try {
      const answer = await quote({ bookings: [booking(SOON)] })
      expect(answer.bookings[0]).toMatchObject({ leftOut: true, problem: { reason: 'booking_closed', message: BAG_WORDS.booking_closed } })
    } finally {
      vi.setSystemTime(new Date(REPLAY_NOW))
    }
  })

  it('past the date sessions are made up to: unavailable', async () => {
    const answer = await during("UPDATE sessions_made_up_to SET made_up_to = '2026-11-14'", () => quote({ bookings: [booking(DAY15)] }))
    expect(answer.bookings[0]?.problem?.reason).toBe('session_unavailable')
  })
})

describe('the bag\'s details', () => {
  it('a booking line carries what the bag draws: start, length, type, band', async () => {
    const answer = await quote({ bookings: [booking(ID.session)] })
    expect(answer.bookings[0]).toMatchObject({ startsAt: '2026-11-12T10:00:00+00:00', minutes: 60, bookingType: 'public', band: 'Core', people: 1, price: '20.00' })
  })

  it('a summer session starts at its London time with the summer offset', async () => {
    const summer = '10000000-0000-4000-8000-0000000086ec'
    const answer = await during(
      [
        "UPDATE sessions_made_up_to SET made_up_to = '2027-07-01'",
        `INSERT INTO sessions (id, service_type_id, type, capacity, band_id, start_time, end_time) VALUES ('${summer}', '${ID.serviceType}', 'public', 10, '${ID.band}', '2027-06-15 10:00:00+00', '2027-06-15 11:30:00+00')`,
      ],
      () => quote({ bookings: [booking(summer)] })
    )
    expect(answer.bookings[0]).toMatchObject({ startsAt: '2027-06-15T10:00:00+01:00', minutes: 90, problem: null })
  })

  it('bag mode asks no guest details; checkout mode does, as its fields (W89b), never taking the line out', async () => {
    const line = { bookings: [booking(DAY15, 2)], events: [{ lineId: 'e', event: 'full-moon', places: 2, accountHolderAttending: true }] }
    const inBag = await quote(line)
    expect([inBag.bookings[0]?.problem, inBag.events[0]?.problem, inBag.checkout]).toEqual([null, null, undefined])
    // W89b: in checkout mode the details are the checkout's fields (all of them, each linked), and the lines stay in the
    // totals while the customer types (until W89b they were each line's first problem, `details_needed`, left out).
    const atCheckout = await quote({ ...line, mode: 'checkout' })
    expect([atCheckout.bookings[0]?.problem, atCheckout.events[0]?.problem, atCheckout.bookings[0]?.leftOut]).toEqual([null, null, false])
    expect(atCheckout.checkout?.fields.map((field) => field.path)).toEqual(['bookings.0.guests', 'events.0.attendees'])
    const given = await quote({
      mode: 'checkout',
      bookings: [booking(DAY15, 2, { guests: [{ name: 'Sam Test', dateOfBirth: '1990-01-01' }, { name: 'Alex', email: 'alex@example.com' }], guestsOver18Confirmed: true })],
    })
    expect([given.bookings[0]?.problem, given.checkout?.fields]).toEqual([null, []])
  })

  it('a gift card: a preset, an Other amount by WQ63\'s rule, and its words when refused', async () => {
    const card = (amount: string, k: number) => ({ lineId: `g${k}`, giftCard: 'gift-card', format: 'digital', amount, recipient: null })
    const answer = await quote({ giftCards: [card('60.00', 0), card('25', 1), card('5.50', 2), card('300', 3)] })
    expect(answer.giftCards.map((g) => [g.amount, g.leftOut, g.problem?.message ?? null])).toEqual([
      ['60.00', false, null],
      ['25.00', false, null],
      ['5.50', true, 'Enter an amount in whole pounds'],
      ['300.00', true, 'Enter an amount between £10 and £200'],
    ])
    expect(answer.totals.total).toBe('85.00')
  })

  it('a preset is sold as a preset even when Other amounts are off; another amount then is not', async () => {
    const card = (amount: string, k: number) => ({ lineId: `g${k}`, giftCard: 'gift-card', format: 'digital', amount, recipient: null })
    // The one refused before pricing first, so the other's place in the basket is not its place in the bag.
    const answer = await during(`UPDATE gift_card_types SET custom_amount_enabled = false WHERE id = '${ID.giftCardType}'`, () =>
      quote({ giftCards: [card('25', 0), card('60', 1), { ...card('60.00', 2), giftCard: 'no-such-card' }, card('60.00', 3)] })
    )
    expect(answer.giftCards.map((g) => [g.amount, g.leftOut, g.problem])).toEqual([
      ['25.00', true, { reason: 'amount_not_allowed', message: BAG_WORDS.amount_not_allowed.gift_card }],
      ['60.00', false, null],
      ['60.00', true, { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.gift_card }],
      ['60.00', false, null],
    ])
    expect(answer.totals.total).toBe('120.00')
  })

  describe("W93d (WQ231): a physical gift card takes only its type's amounts on sale (the seed's: £60; Other from £10 to £200)", () => {
    const card = (format: 'digital' | 'physical', amount: string, k: number) => ({ lineId: `g${k}`, giftCard: 'gift-card', format, amount, recipient: null })
    const physicalOnly = { reason: 'amount_not_allowed', message: "This amount isn't available for a physical gift card. Choose one of the amounts on the gift card page." }
    const shown = (answer: BagQuoteOutput) => answer.giftCards.map((g) => [g.format, g.amount, g.leftOut, g.problem])

    it('another amount is refused on its line and left out, in its own words; a digital card still takes it', async () => {
      expect(BAG_WORDS.amount_not_allowed.physical_gift_card).toBe(physicalOnly.message)
      const answer = await quote({ giftCards: [card('physical', '60', 0), card('physical', '25', 1), card('digital', '25', 2), card('physical', '5.50', 3), card('physical', '300', 4)] })
      expect(shown(answer)).toEqual([
        ['physical', '60.00', false, null],
        ['physical', '25.00', true, physicalOnly],
        ['digital', '25.00', false, null],
        // Never the Other amount's own words (whole pounds, the limits): a physical card has no Other field to put right.
        ['physical', '5.50', true, physicalOnly],
        ['physical', '300.00', true, physicalOnly],
      ])
      // The two kept, £60 and £25; the physical one is posted, free over £50.
      expect(answer.totals).toEqual({ creditsUsed: { sessions: 0 }, subtotal: '85.00', postage: { method: 'standard', amount: '0.00', freeOver: '50.00' }, promoDiscount: '0.00', total: '85.00' })
    })

    it('an amount taken off sale since it went into the bag: the physical card is refused, the digital one is an Other amount as before', async () => {
      const answer = await during(`UPDATE gift_card_presets SET active = false WHERE id = '${ID.giftCardPreset}'`, () => quote({ giftCards: [card('physical', '60.00', 0), card('digital', '60.00', 1)] }))
      expect(shown(answer)).toEqual([
        ['physical', '60.00', true, physicalOnly],
        ['digital', '60.00', false, null],
      ])
      expect(answer.totals).toMatchObject({ subtotal: '60.00', postage: null, total: '60.00' })
    })

    it('with Other amounts switched off: an amount on sale is still sold as a physical card, another is refused in the physical card\'s words, a digital one in the bag\'s', async () => {
      const answer = await during(`UPDATE gift_card_types SET custom_amount_enabled = false WHERE id = '${ID.giftCardType}'`, () =>
        quote({ giftCards: [card('physical', '60.00', 0), card('physical', '25', 1), card('digital', '25', 2)] })
      )
      expect(shown(answer)).toEqual([
        ['physical', '60.00', false, null],
        ['physical', '25.00', true, physicalOnly],
        ['digital', '25.00', true, { reason: 'amount_not_allowed', message: BAG_WORDS.amount_not_allowed.gift_card }],
      ])
    })

    it('the same for a signed-in customer and at the checkout, to collect or to be posted', async () => {
      const address = { firstName: 'Sam', lastName: 'Test', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 8AA' }
      for (const delivery of [{ method: 'collect' }, { method: 'deliver', address }]) {
        const answer = await quote({ mode: 'checkout', giftCards: [card('physical', '25', 0), card('physical', '60.00', 1)], delivery }, SAM)
        expect(shown(answer), delivery.method).toEqual([
          ['physical', '25.00', true, physicalOnly],
          ['physical', '60.00', false, null],
        ])
        expect([answer.totals.total, answer.checkout?.toPay], delivery.method).toEqual(['60.00', '60.00'])
      }
    })
  })

  it('postage: Standard unless Express is chosen, free from the threshold; a physical card counts', async () => {
    const candle = (quantity: number) => ({ products: [{ lineId: 'c', product: 'candle', size: null, quantity }] })
    expect((await quote(candle(1))).totals.postage).toEqual({ method: 'standard', amount: '4.95', freeOver: '50.00' })
    expect((await quote({ ...candle(1), postageMethod: 'express' })).totals.postage).toEqual({ method: 'express', amount: '9.95', freeOver: '50.00' })
    const free = await quote({ ...candle(1), giftCards: [{ lineId: 'g', giftCard: 'gift-card', format: 'physical', amount: '60.00', recipient: null }] })
    expect(free.totals).toMatchObject({ subtotal: '80.00', postage: { method: 'standard', amount: '0.00' }, total: '80.00' })
  })

  it('a promo code, and one that can\'t be used, on the bag', async () => {
    const lines = { products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] }
    expect((await quote({ ...lines, promoCode: 'ALLTEN' })).totals).toMatchObject({ subtotal: '12.00', promoDiscount: '1.20', total: '10.80' })
    const bad = await quote({ ...lines, promoCode: 'NOPE' })
    expect(bad.problems).toEqual([{ reason: 'promo_code', message: 'Promo code "NOPE" does not exist.' }])
  })

  it('an empty bag says so; a bag of only lines left out does not', async () => {
    expect((await quote({})).problems).toEqual([{ reason: 'empty_bag', message: BAG_WORDS.empty_bag }])
    expect((await quote({ bookings: [booking(FULL_11)] })).problems).toEqual([])
  })

  it('a session pass: its price, sessions and expiry', async () => {
    const answer = await quote({ sessionPass: { sessionPass: 'five-pass' } })
    expect(answer.sessionPass).toMatchObject({ price: '50.00', sessions: 5, expiresOn: '2027-11-10', leftOut: false, problem: null })
  })
})

describe('Figma "Bag — Old member, full bag" (1175:15830), on the seed\'s prices', () => {
  it('Mo: a session for two with a towel (1 credit), an event for two, two T-shirts, a physical gift card', async () => {
    const request = {
      mode: 'bag',
      bookings: [{ lineId: 'contrast-therapy', session: ID.session, people: 2, addOns: [{ addOn: 'towel', quantity: 1 }] }],
      events: [{ lineId: 'aufguss', event: 'full-moon', places: 2, accountHolderAttending: true }],
      products: [{ lineId: 'tshirt-medium', product: 'candle', size: null, quantity: 2 }],
      giftCards: [{ lineId: 'gift-card', giftCard: 'gift-card', format: 'physical', amount: '60.00', recipient: { name: 'Sam', email: 'sam@example.com', message: 'Enjoy' } }],
    }
    const answer = await quote(request, MO)
    // W89b (L17): the towel is Mo's add-on credit now, as Figma draws it (W86e charged it: 185.00 then).
    expect(answer.totals).toEqual({
      creditsUsed: { sessions: 1 },
      subtotal: '180.00',
      postage: { method: 'standard', amount: '0.00', freeOver: '50.00' },
      promoDiscount: '0.00',
      total: '180.00',
    })
    if (process.env.BAG_EXAMPLE_OUT) writeFileSync(process.env.BAG_EXAMPLE_OUT, JSON.stringify({ request, answer }, null, 2))
  })
})
