import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BagQuoteInput, BagQuoteOutput, CustomerDetailsOutput, PlaceOrderInput } from '@/contracts'
import { GET as detailsRoute } from '@/app/api/v1/customer/details/route'
import { POST as customerRoute } from '@/app/api/v1/customer/bag-quote/route'
import { POST as publicRoute } from '@/app/api/v1/shop/bag-quote/route'
import type { Db } from '@/server/db'
import { insert } from '@/server/rules/testing/database'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { FakeStripe } from '@/server/stripe/fake'
import { orderWaiverTicks, quoteBag, type BagExtras } from './bag-quote'
import { buyerOwes, choosePayment, creditRowsShown, offerShown, STRIPE_MINIMUM_PENCE, waiverTicks, type SortedCode } from './checkout-quote'
import { CODE_WORDS } from './checkout-words'
import { validateGuests } from './guest-validation'
import { placeOrder } from './place-order'

// Brief W89b (W89a plan 2.3, 2.4, 4 and 5; WQ129-WQ131, WQ140; L7, L16, L17): the website's checkout quote, the bag
// quote in checkout mode, through its two routes as the website will call them, on the replay's seed and live schema
// (its clock: 10 Nov 2026 09:00). A guest is always a new email (WQ140): the public route prices for nobody. Sam
// (ID.customer: no membership, £30 store credit, a date of birth, a saved Visa 4242) and Mo (ID.member: Core, Herd,
// 4 session credits this period, 2 add-on credits) sign in.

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
// The routes' limiter: none (as outside the Worker) unless a test sets one, to see the routes pass it on.
const limits = vi.hoisted(() => ({ allow: null as null | (() => Promise<boolean>) }))
vi.mock('@/server/http/rate-limit', () => ({ codeLimiterFor: () => (limits.allow ? { allow: limits.allow } : null) }))

const SAM = '33000000-0000-4000-8000-00000000e101'
const MO = '33000000-0000-4000-8000-00000000e102'
const DAY15 = '10000000-0000-4000-8000-0000000089b1'
const DAY16 = '10000000-0000-4000-8000-0000000089b2'

let environment: ReplayEnvironment
let db: Db

type Answer = { status: number; body: { ok: boolean; data?: BagQuoteOutput; error?: { code: string; message: string } } }

async function ask(body: unknown, as: string | null = null): Promise<Answer> {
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
/** The checkout's answer, failing the test on a refusal. */
async function checkout(body: Record<string, unknown>, as: string | null = null): Promise<BagQuoteOutput & { checkout: NonNullable<BagQuoteOutput['checkout']> }> {
  const answer = await ask({ mode: 'checkout', ...body }, as)
  expect(answer.body.error ?? null).toBeNull()
  const data = answer.body.data as BagQuoteOutput
  expect(data.checkout).toBeDefined()
  return data as BagQuoteOutput & { checkout: NonNullable<BagQuoteOutput['checkout']> }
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

const you = { name: 'Sam Test', dateOfBirth: '1990-01-01' }
const guest = (name: string) => ({ name, email: `${name.split(' ')[0]?.toLowerCase()}@example.test` })
/** A booking for `people`, the account holder first, every detail given. */
const booking = (session: string, people: number, extra: Record<string, unknown> = {}) => ({
  lineId: `b-${session.slice(-2)}`,
  session,
  people,
  guests: [you, ...Array.from({ length: people - 1 }, (_, i) => guest(`Guest${i + 1} Test`))],
  guestsOver18Confirmed: people > 1,
  ...extra,
})
const seats = (answer: BagQuoteOutput) => answer.bookings.map((b) => b.seats.map((s) => [s.who, s.payBy, s.price]))
const paths = (answer: { checkout: { fields: Array<{ path: string; reason: string }> } }) => answer.checkout.fields.map((field) => `${field.path} ${field.reason}`)
const codes = (answer: { checkout: NonNullable<BagQuoteOutput['checkout']> }) => answer.checkout.codes.map((c) => [c.code, c.kind, c.last4, c.used, c.left, c.problem?.reason ?? null])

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
  await insert(db, 'sessions', { ...session, id: DAY15, start_time: '2026-11-15 10:00:00+00', end_time: '2026-11-15 11:00:00+00' })
  await insert(db, 'sessions', { ...session, id: DAY16, start_time: '2026-11-16 10:00:00+00', end_time: '2026-11-16 11:00:00+00' })
  const sanity = async (table: string, column: string, value: string, id: string) => {
    // Table and column are this file's own names, never a value.
    const update = `UPDATE ${table} SET ${column} = $1 WHERE id = $2`
    await db.query(update, [value, id])
  }
  await sanity('products', 'sanity_product_id', 'soap', ID.product)
  await sanity('products', 'sanity_product_id', 'candle', ID.candle)
  await sanity('products', 'sanity_product_id', 'mug', ID.mug)
  await sanity('addons', 'sanity_addon_id', 'towel', ID.addon)
  await sanity('events', 'sanity_event_id', 'full-moon', ID.event)
  await sanity('membership_plans', 'sanity_plan_id', 'core-plan', ID.plan)
  await sanity('session_pass_types', 'sanity_pass_type_id', 'five-pass', ID.passType)
  await sanity('gift_card_types', 'sanity_gift_card_type_id', 'gift-card', ID.giftCardType)
})
afterAll(() => environment.stop())

describe('the account holder not attending (backend log 1, W89a plan L16)', () => {
  const away = (extra: Record<string, unknown> = {}) =>
    booking(DAY15, 2, { accountHolderAttending: false, guests: [guest('Ann Guest'), guest('Bob Guest')], guestsOver18Confirmed: true, addOns: [{ addOn: 'towel', quantity: 1 }], ...extra })

  it("Mo away: every seat a guest's at the public price, no credit, the towel paid; his credits all left", async () => {
    const answer = await checkout({ bookings: [away()] }, MO)
    expect(seats(answer)).toEqual([[['guest', 'paid', '20.00'], ['guest', 'paid', '20.00']]])
    expect(answer.bookings[0]?.addOns.map((addOn) => addOn.charged)).toEqual(['5.00'])
    expect(answer.checkout.credits).toEqual({
      membership: { used: 0, left: 4, of: 4, boughtHere: false, covers: false },
      sessionPass: null,
      addOns: { used: 0, left: 2, of: null, boughtHere: false, covers: false },
    })
    expect([answer.checkout.toPay, answer.checkout.cardNeeded, answer.checkout.fields]).toEqual(['45.00', true, []])
  })

  it('attending, the same booking is his credit, the guest pays, the towel is his add-on credit', async () => {
    const answer = await checkout({ bookings: [booking(DAY15, 2, { guests: [{ name: 'Mo Member' }, guest('Ann Guest')], addOns: [{ addOn: 'towel', quantity: 1 }] })] }, MO)
    expect(seats(answer)).toEqual([[['you', 'membership_credit', '0.00'], ['guest', 'paid', '20.00']]])
    expect(answer.bookings[0]?.addOns.map((addOn) => addOn.charged)).toEqual(['0.00'])
    expect(answer.checkout.credits.membership).toEqual({ used: 1, left: 3, of: 4, boughtHere: false, covers: true })
    expect(answer.checkout.credits.addOns).toEqual({ used: 1, left: 1, of: null, boughtHere: false, covers: true })
    // His account holds a date of birth: never asked again (backend log 10).
    expect(answer.checkout.fields).toEqual([])
  })

  it('away, everyone needs a name and an email and the 18+ tick, even one person; nobody a date of birth; a guest booking for others gives their own name in Contact (WQ131)', async () => {
    const answer = await checkout({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [{ name: 'Ann Guest' }], guestsOver18Confirmed: false })] })
    expect(paths(answer)).toEqual(['bookings.0.guests.0.email required', 'bookings.0.guestsOver18Confirmed not_confirmed', 'buyer.firstName required', 'buyer.lastName required'])
    expect([seats(answer), answer.checkout.contact]).toEqual([[[['guest', 'paid', '20.00']]], { nameNeeded: true, dateOfBirthNeeded: false }])
  })

  it('away, a booking takes no credit from a later one: one credit left goes to the session he attends', async () => {
    const answer = await during(`UPDATE membership_credit_periods SET credits_allocated = 1 WHERE id = '${ID.creditPeriod}'`, () =>
      checkout({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true }), booking(DAY16, 1, { lineId: 'b2', guests: [{ name: 'Mo Member' }] })] }, MO)
    )
    expect(seats(answer)).toEqual([[['guest', 'paid', '20.00']], [['you', 'membership_credit', '0.00']]])
    // A pass covers a session whatever the seat: one session left goes to the booking Sam attends, not the earlier one.
    const pass = await during(`UPDATE customer_session_passes SET sessions_remaining = 1 WHERE customer_id = '${ID.customer}'`, () =>
      checkout({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true }), booking(DAY16, 1, { lineId: 'b2' })] }, SAM)
    )
    expect(seats(pass)).toEqual([[['guest', 'paid', '20.00']], [['you', 'session_pass_credit', '0.00']]])
  })

  it("on Peak, where Mo's own seat is 15% off: away, his seat is at the guests' price", async () => {
    const peak = { lineId: 'p', session: ID.peakSession, people: 1 }
    const attending = await checkout({ bookings: [{ ...peak, guests: [{ name: 'Mo Member' }] }] }, MO)
    expect(seats(attending)).toEqual([[['you', 'paid', '21.68']]])
    const away = await checkout({ bookings: [{ ...peak, accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true }] }, MO)
    expect(seats(away)).toEqual([[['guest', 'paid', '25.50']]])
  })

  it('the rule for an order (validateGuests): away, nobody gives a date of birth, and the tick is needed even for one', () => {
    expect(validateGuests([{ name: 'Ann Guest' }], 6, false, '2026-11-10', true, false)).toEqual({ reason: 'guests_over_18_not_confirmed' })
    expect(validateGuests([{ name: 'Ann Guest' }], 6, true, '2026-11-10', true, false)).toBeNull()
    expect(validateGuests([{ name: 'Ann Guest' }], 6, false, '2026-11-10', true, true)).toEqual({ reason: 'guest_dob_required', guestIndex: 0 })
  })

  it("the booking is still the payer's: away on a day Sam is booked, it is still his second that day", async () => {
    const answer = await during(`INSERT INTO bookings (session_id, customer_id, party_size, price_paid, status) VALUES ('${DAY16}', '${ID.customer}', 1, 20, 'confirmed')`, () =>
      checkout({ bookings: [booking(DAY16, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true })] }, SAM)
    )
    expect(answer.bookings[0]?.problem?.reason).toBe('already_booked_that_day')
  })

  it('W89c places both (the order refused them with NOT_BUILT until then): seat 1 a guest with no date of birth and the 18+ stamp; an add-on the Worker found no Herd credit for, paid', async () => {
    const base: PlaceOrderInput = {
      customerId: ID.customer,
      bookings: [{ sessionId: DAY15, guests: [{ name: 'Ann Guest' }], redemptionSource: 'paid', accountHolderAttending: false, guestsOver18Confirmed: true }],
      payment: { method: 'cash' },
      // One seat at the public price: the payer is quoted for nobody.
      confirmed: { toCollect: 20 },
    }
    const options = { actor: { type: 'staff' as const, id: ID.staff }, requestId: 'w89c-placed' }
    const away = await during([], async () => {
      const tx = holder.db as Db
      const placed = await placeOrder(tx, base, options)
      const seats = await tx.query('SELECT guest_type, guest_name, date_of_birth, unit_price::text AS unit_price, waiver_accepted FROM booking_guests WHERE booking_id = $1', [placed.bookingId])
      const [stamp] = await tx.query<{ stamped: boolean }>('SELECT guests_over_18_confirmed_at IS NOT NULL AS stamped FROM bookings WHERE id = $1', [placed.bookingId])
      return { seats, stamped: stamp?.stamped }
    })
    expect(away).toEqual({ seats: [{ guest_type: 'additional_guest', guest_name: 'Ann Guest', date_of_birth: null, unit_price: '20.00', waiver_accepted: false }], stamped: true })
    const auto: PlaceOrderInput = {
      ...base,
      bookings: [{ sessionId: DAY15, guests: [you], redemptionSource: 'paid', addons: [{ addonId: ID.addon, quantity: 1, redemptionSource: 'auto' }] }],
      confirmed: { toCollect: 25 },
    }
    const lines = await during([], async () => {
      const tx = holder.db as Db
      const placed = await placeOrder(tx, auto, options)
      return tx.query('SELECT redemption_source, redeemed_membership_id FROM addon_order_lines WHERE booking_id = $1', [placed.bookingId])
    })
    expect(lines).toEqual([{ redemption_source: 'paid', redeemed_membership_id: null }])
    expect(await db.query("SELECT 1 FROM bookings WHERE session_id = $1 AND status <> 'cancelled'", [DAY15])).toEqual([])
  })
})

describe('the credit ticks (WQ129) and add-on credits (L17)', () => {
  const line = () => booking(DAY15, 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity: 1 }] })

  it('all ticked: Mo pays nothing (NOTHING LEFT TO PAY, no card)', async () => {
    const answer = await checkout({ bookings: [line()] }, MO)
    expect([answer.checkout.toPay, answer.checkout.cardNeeded, answer.totals.total]).toEqual(['0.00', false, '0.00'])
  })

  it('membership credit and add-on credit unticked: the seat and the towel are paid, the rows say none used', async () => {
    const answer = await checkout({ bookings: [line()], credits: { membership: false, sessionPass: true, addOns: false } }, MO)
    expect(seats(answer)).toEqual([[['you', 'paid', '20.00']]])
    expect(answer.bookings[0]?.addOns.map((addOn) => addOn.charged)).toEqual(['5.00'])
    expect(answer.checkout.credits).toEqual({
      membership: { used: 0, left: 4, of: 4, boughtHere: false, covers: true },
      sessionPass: null,
      addOns: { used: 0, left: 2, of: null, boughtHere: false, covers: true },
    })
    expect([answer.checkout.toPay, answer.checkout.cardNeeded]).toEqual(['25.00', true])
  })

  it("an add-on credit is a Herd member's only, for the whole line or not at all", async () => {
    const sam = await checkout({ bookings: [booking(DAY15, 1, { addOns: [{ addOn: 'towel', quantity: 1 }] })] }, SAM)
    expect([sam.bookings[0]?.addOns[0]?.charged, sam.checkout.credits.addOns]).toEqual(['5.00', null])
    const three = await checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity: 3 }] })] }, MO)
    expect([three.bookings[0]?.addOns[0]?.charged, three.checkout.credits.addOns]).toEqual(['15.00', { used: 0, left: 2, of: null, boughtHere: false, covers: false }])
    const notHerd = await during(`UPDATE customer_memberships SET is_herd = false WHERE id = '${ID.membership}'`, () => checkout({ bookings: [line()] }, MO))
    expect([notHerd.bookings[0]?.addOns[0]?.charged, notHerd.checkout.credits.addOns]).toEqual(['5.00', null])
  })

  it("W92c2 (WQ201): the bonus add-on credits the club gave are spent after the month's own, and the row says what is left of each", async () => {
    // Mo's plan gives 1 add-on credit a month; Mo holds `own` of this month's and `bonus` the club gave.
    const holding = (own: number, bonus: number) => [
      `UPDATE membership_plans SET addons_included = 1 WHERE id = '${ID.plan}'`,
      `UPDATE customer_memberships SET addon_credits_remaining = ${own}, bonus_addon_credits = ${bonus} WHERE id = '${ID.membership}'`,
    ]
    const towels = (quantity: number) => ({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity }] })] })
    const towel = (answer: BagQuoteOutput & { checkout: NonNullable<BagQuoteOutput['checkout']> }) => [answer.bookings[0]?.addOns[0]?.charged, answer.checkout.credits.addOns]
    // One towel: the month's own; the bonus untouched.
    expect(towel(await during(holding(1, 2), () => checkout(towels(1), MO)))).toEqual(['0.00', { used: 1, left: 0, of: 1, boughtHere: false, covers: true, bonus: 2 }])
    // Three: the month's own, then both bonus credits; none of either left (no bonus on the row).
    expect(towel(await during(holding(1, 2), () => checkout(towels(3), MO)))).toEqual(['0.00', { used: 3, left: 0, of: 1, boughtHere: false, covers: true }])
    // The month's own spent: the bonus pays.
    expect(towel(await during(holding(0, 2), () => checkout(towels(1), MO)))).toEqual(['0.00', { used: 1, left: 0, of: 1, boughtHere: false, covers: true, bonus: 1 }])
    // Four: more than both together, so the line is paid (all or nothing), and both are left as they were.
    expect(towel(await during(holding(1, 2), () => checkout(towels(4), MO)))).toEqual(['20.00', { used: 0, left: 1, of: 1, boughtHere: false, covers: false, bonus: 2 }])
    // No bonus: the row as before.
    expect(towel(await during(holding(1, 0), () => checkout(towels(1), MO)))).toEqual(['0.00', { used: 1, left: 0, of: 1, boughtHere: false, covers: true }])
  })

  it('a membership bought here: unticked, its credit is not used either (the seat paid at its members\' price, WQ119)', async () => {
    const body = { bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }] })], membership: { membershipPlan: 'core-plan', billing: 'monthly' } }
    const unticked = await checkout({ ...body, credits: { membership: false, sessionPass: true, addOns: true } })
    expect([seats(unticked), unticked.checkout.credits.membership]).toEqual([[[['you', 'paid', '20.00']]], { used: 0, left: 4, of: 4, boughtHere: true, covers: true }])
  })

  it('a pass the customer has: its row, and unticked it is not used', async () => {
    const restore = `UPDATE customer_session_passes SET sessions_remaining = 3 WHERE customer_id = '${ID.customer}'`
    const used = await during(restore, () => checkout({ bookings: [booking(DAY15, 1)] }, SAM))
    expect([seats(used), used.checkout.credits.sessionPass]).toEqual([[[['you', 'session_pass_credit', '0.00']]], { used: 1, left: 2, of: 5, boughtHere: false, covers: true }])
    const unticked = await during(restore, () => checkout({ bookings: [booking(DAY15, 1)], credits: { membership: true, sessionPass: false, addOns: true } }, SAM))
    expect([seats(unticked), unticked.checkout.credits.sessionPass]).toEqual([[[['you', 'paid', '20.00']]], { used: 0, left: 3, of: 5, boughtHere: false, covers: true }])
  })
})

// Brief W92c2a (the W92c2 review's should-fix 4): a customer can hold two live memberships (the desk allowed it before
// WQ120; one live customer does). Online, an add-on's credit comes from their live Herd membership with the most add-on
// credits to spend (the newer of two with as many), not only from the newest; a seat's session credit is still the newest
// one's (WQ112). The checkout's two rows and the order follow.
describe('W92c2a: two memberships: add-on credits from the live Herd one with the most to spend, session credits as before', () => {
  const NEWER = '10000000-0000-4000-8000-0000000092e1'
  /**
   * Mo's second membership, a day newer than the seed's, on the same plan, with 2 session credits this period, `own`
   * add-on credits of its month and `bonus` the club gave.
   */
  const newer = (herd: boolean, own: number, bonus = 0) => [
    `INSERT INTO customer_memberships (id, customer_id, plan_id, start_date, subscription_status, billing_frequency, is_herd, addon_credits_remaining, bonus_addon_credits, created_at)
     SELECT '${NEWER}', customer_id, plan_id, '2026-10-10', 'active', 'monthly', ${herd}, ${own}, ${bonus}, created_at + interval '1 day'
     FROM customer_memberships WHERE id = '${ID.membership}'`,
    `INSERT INTO membership_credit_periods (membership_id, period_start, period_end, credits_allocated) VALUES ('${NEWER}', '2026-11-10', '2026-12-09', 2)`,
  ]
  const towels = (quantity: number) => ({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity }] })] })
  const towel = (answer: BagQuoteOutput & { checkout: NonNullable<BagQuoteOutput['checkout']> }) => [answer.bookings[0]?.addOns[0]?.charged, answer.checkout.credits.addOns]

  it("one Herd, one not: the newer isn't Herd (though it holds more add-on credits), so the towel is on the older Herd one's credit, and the seat on the newer one's session credit", async () => {
    const answer = await during(newer(false, 3), () => checkout(towels(1), MO))
    expect(seats(answer)).toEqual([[['you', 'membership_credit', '0.00']]])
    expect(towel(answer)).toEqual(['0.00', { used: 1, left: 1, of: null, boughtHere: false, covers: true }])
    expect(answer.checkout.credits.membership).toEqual({ used: 1, left: 1, of: 2, boughtHere: false, covers: true })
    expect([answer.checkout.toPay, answer.checkout.cardNeeded]).toEqual(['0.00', false])
  })

  it('both Herd: the one with the most add-on credits pays, however old; with as many, the newer', async () => {
    // The seed's (older) holds 2, the newer 1: two towels, on the older's.
    expect(towel(await during(newer(true, 1), () => checkout(towels(2), MO)))).toEqual(['0.00', { used: 2, left: 0, of: null, boughtHere: false, covers: true }])
    // The newer holds 3: three towels, on the newer's.
    expect(towel(await during(newer(true, 3), () => checkout(towels(3), MO)))).toEqual(['0.00', { used: 3, left: 0, of: null, boughtHere: false, covers: true }])
    // As many (2 each, the newer's 1 of its month and 1 bonus): the newer's, its month's first, then its bonus.
    expect(towel(await during(newer(true, 1, 1), () => checkout(towels(1), MO)))).toEqual(['0.00', { used: 1, left: 0, of: null, boughtHere: false, covers: true, bonus: 1 }])
  })

  it("the order spends it there: the towel's line names the Herd membership and only its credits go down (its bonus after its month's); the seat takes the newer one's session credit", async () => {
    const input: PlaceOrderInput = {
      customerId: ID.member,
      bookings: [
        {
          sessionId: DAY15,
          guests: [{ name: 'Mo Member', dateOfBirth: '1985-05-05' }],
          redemptionSource: 'auto',
          addons: [{ addonId: ID.addon, quantity: 1, redemptionSource: 'auto' }],
        },
      ],
      payment: { method: 'cash' },
      confirmed: { toCollect: 0 },
    }
    const options = { actor: { type: 'staff' as const, id: ID.staff }, requestId: 'w92c2a-two-memberships' }
    // The seed's (older, Herd) holds none of its month's and 2 bonus; the newer (not Herd) 3 of its month's.
    const olderHolds = `UPDATE customer_memberships SET addon_credits_remaining = 0, bonus_addon_credits = 2 WHERE id = '${ID.membership}'`
    const placed = await during([...newer(false, 3), olderHolds], async () => {
      const tx = holder.db as Db
      const order = await placeOrder(tx, input, options)
      return {
        line: await tx.query('SELECT redemption_source, redeemed_membership_id, bonus_credits_used FROM addon_order_lines WHERE booking_id = $1', [order.bookingId]),
        seat: await tx.query('SELECT redemption_source, redeemed_membership_id FROM bookings WHERE id = $1', [order.bookingId]),
        held: await tx.query('SELECT id, addon_credits_remaining AS own, bonus_addon_credits AS bonus FROM customer_memberships WHERE customer_id = $1 ORDER BY created_at', [ID.member]),
      }
    })
    expect(placed).toEqual({
      line: [{ redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, bonus_credits_used: 1 }],
      seat: [{ redemption_source: 'membership_credit', redeemed_membership_id: NEWER }],
      held: [
        { id: ID.membership, own: 0, bonus: 1 },
        { id: NEWER, own: 3, bonus: 0 },
      ],
    })
  })
})

// Brief W90a3 item 3 (Wayne, 30 Nov): signed in with a membership and a pass, he unticked both kinds and his place was
// still on a credit. The Worker priced the ticks it was sent, but its rows couldn't say whether a kind that covers nothing
// in this answer would cover the place were the other kind unticked, so the page drew a ticked pass greyed and empty, as
// if unticked: unticking the membership then put the place on that pass. `covers` says it.
describe('W90a3: a membership and a pass, and the ticks (WQ129)', () => {
  const MO_PASS = `INSERT INTO customer_session_passes (customer_id, pass_type_id, sessions_remaining, expiry_date) VALUES ('${ID.member}', '${ID.passType}', 3, '2030-01-01')`
  const mine = (credits?: Record<string, boolean>) => ({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })], ...(credits ? { credits } : {}) })
  const covers = (answer: { checkout: NonNullable<BagQuoteOutput['checkout']> }) => [answer.checkout.credits.membership?.covers, answer.checkout.credits.sessionPass?.covers]

  it('all ticked: the membership covers the place, and the pass row says it would cover it too (so it is drawn ticked)', async () => {
    const answer = await during(MO_PASS, () => checkout(mine(), MO))
    expect(seats(answer)).toEqual([[['you', 'membership_credit', '0.00']]])
    expect([answer.checkout.credits.membership?.used, answer.checkout.credits.sessionPass?.used, covers(answer)]).toEqual([1, 0, [true, true]])
  })

  it('the membership unticked: the pass covers the place', async () => {
    const answer = await during(MO_PASS, () => checkout(mine({ membership: false, sessionPass: true, addOns: true }), MO))
    expect(seats(answer)).toEqual([[['you', 'session_pass_credit', '0.00']]])
  })

  it('both unticked: no credit is used and the place is priced as a member pays; each row still says it would cover it', async () => {
    const answer = await during(MO_PASS, () => checkout(mine({ membership: false, sessionPass: false, addOns: true }), MO))
    expect(seats(answer)).toEqual([[['you', 'paid', '20.00']]])
    expect([answer.totals.creditsUsed.sessions, answer.bookings[0]?.figure, answer.checkout.credits.membership?.used, answer.checkout.credits.sessionPass?.used]).toEqual([0, { credits: 0, money: '20.00' }, 0, 0])
    expect(covers(answer)).toEqual([true, true])
    // On Peak a Core member pays 15% less: unticked, his place is at that price, never the public one.
    const peak = await during(MO_PASS, () => checkout({ bookings: [{ lineId: 'p', session: ID.peakSession, people: 1, guests: [{ name: 'Mo Member' }] }], credits: { membership: false, sessionPass: false, addOns: true } }, MO))
    expect(seats(peak)).toEqual([[['you', 'paid', '21.68']]])
  })

  it('a kind that could cover nothing in this order says so: Core credits on Peak; a Core pass on Peak; add-on credits with no add-on', async () => {
    const corePass = [`INSERT INTO session_pass_types (id, name, price, sessions_included, level) VALUES ('${ID.corePass}', 'Core Five', '40.00', 5, 'core')`, MO_PASS.replace(ID.passType, ID.corePass)]
    const answer = await during(corePass, () => checkout({ bookings: [{ lineId: 'p', session: ID.peakSession, people: 1, guests: [{ name: 'Mo Member' }] }] }, MO))
    expect(covers(answer)).toEqual([false, false])
    expect(answer.checkout.credits.addOns?.covers).toBe(false)
    const towel = await checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }], addOns: [{ addOn: 'towel', quantity: 1 }] })], credits: { membership: true, sessionPass: true, addOns: false } }, MO)
    expect([towel.checkout.credits.addOns?.used, towel.checkout.credits.addOns?.covers]).toEqual([0, true])
  })
})

// Brief W90a3 item 4 (WQ150, tightening WQ130): "Add a membership or pass" only with a public session the customer
// attends and no live membership or pass at all, whatever it has left and whether it could cover this session.
describe('W90a3: the offer (WQ150)', () => {
  const show = async (body: Record<string, unknown>, as: string | null = null) => (await checkout(body, as)).checkout.membershipOffer.show
  const mo = { bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })] }
  const moPeak = { bookings: [{ lineId: 'p', session: ID.peakSession, people: 1, guests: [{ name: 'Mo Member' }] }] }
  const samPeak = { bookings: [{ lineId: 'p', session: ID.peakSession, people: 1, guests: [you] }] }

  it('a member with credits: never', async () => {
    expect(await show(mo, MO)).toBe(false)
    expect(await show(moPeak, MO)).toBe(false)
  })

  it('a member with none left this month: never', async () => {
    expect(await during(`UPDATE membership_credit_periods SET credits_allocated = 0 WHERE id = '${ID.creditPeriod}'`, () => show(mo, MO))).toBe(false)
  })

  it('a past-due member: never', async () => {
    expect(await during(`UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = '${ID.membership}'`, () => show(mo, MO))).toBe(false)
  })

  it('a pass holder: never, ticked or not, and even when the pass can\'t cover this session (a Core pass on Peak)', async () => {
    const pass = `UPDATE customer_session_passes SET sessions_remaining = 3 WHERE customer_id = '${ID.customer}'`
    expect(await during(pass, () => show({ bookings: [booking(DAY15, 1)] }, SAM))).toBe(false)
    expect(await during(pass, () => show({ bookings: [booking(DAY15, 1)], credits: { membership: true, sessionPass: false, addOns: true } }, SAM))).toBe(false)
    const core = [`INSERT INTO session_pass_types (id, name, price, sessions_included, level) VALUES ('${ID.corePass}', 'Core Five', '40.00', 5, 'core')`, `UPDATE customer_session_passes SET sessions_remaining = 3, pass_type_id = '${ID.corePass}' WHERE customer_id = '${ID.customer}'`]
    expect(await during(core, () => show(samPeak, SAM))).toBe(false)
  })

  it('none of these: shown; a pass used up or expired is not live', async () => {
    expect(await show({ bookings: [booking(DAY15, 1)] }, SAM)).toBe(true)
    expect(await show(samPeak, SAM)).toBe(true)
    expect(await during(`UPDATE customer_session_passes SET sessions_remaining = 3, expiry_date = '2026-11-09' WHERE customer_id = '${ID.customer}'`, () => show({ bookings: [booking(DAY15, 1)] }, SAM))).toBe(true)
  })
})

// Brief W90d3 item 2 (WQ181): "Add a membership or pass" never shows when the bag already holds a membership or pass.
// On Wayne's test (2 Dec) it showed for a signed-in customer with a pass in the bag, the pass preselected, though the
// account already held a live pass (WQ150/151). Why: the rule was `show: buying || (no live membership, no live pass,
// a public session attended)`. A membership or pass in the bag (`buying`) showed the section before the account or the
// sessions were looked at: the account's pass was read (`has_live_pass`), and never asked. The first three tests are
// that case and fail on the code as it was.
describe('W90d3: the offer and a membership or pass already in the bag (WQ181)', () => {
  const offered = async (body: Record<string, unknown>, as: string | null = null) => (await checkout(body, as)).checkout
  const show = async (body: Record<string, unknown>, as: string | null = null) => (await offered(body, as)).membershipOffer.show
  const pass = { sessionPass: { sessionPass: 'five-pass' } }
  const core = { membership: { membershipPlan: 'core-plan', billing: 'monthly' } }
  const soap = { products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] }
  const livePass = `UPDATE customer_session_passes SET sessions_remaining = 3 WHERE customer_id = '${ID.customer}'`

  it('Wayne’s case: signed in, a pass alone in the bag, and the account already holds a live pass: not shown', async () => {
    expect(await during(livePass, () => show(pass, SAM))).toBe(false)
    // With a session they attend beside it, too: the account's pass hides it whatever the bag holds.
    expect(await during(livePass, () => show({ ...pass, bookings: [booking(DAY15, 1)] }, SAM))).toBe(false)
  })

  it('a pass or a membership alone in the bag, nothing owed (signed in, a date of birth held): not shown, whatever the account holds', async () => {
    expect(await show(pass, SAM)).toBe(false)
    expect(await show(core, SAM)).toBe(false)
    expect(await show({ ...pass, ...soap }, SAM)).toBe(false)
    // A member with a pass in the bag: never.
    expect(await show({ ...pass, bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })] }, MO)).toBe(false)
  })

  it('a membership or pass in the bag with a session the customer attends: not shown, though the same bag without it is offered one', async () => {
    const session = { bookings: [booking(DAY15, 1)] }
    expect(await show(session, SAM)).toBe(true)
    expect(await show({ ...session, ...pass }, SAM)).toBe(false)
    expect(await show({ ...session, ...core }, SAM)).toBe(false)
    // A guest's, as Figma's "Checkout — New (incl Membership)" draws it: Contact, the session, Payment and Confirm, no offer.
    expect(await show(session)).toBe(true)
    expect(await show({ ...session, ...core })).toBe(false)
    expect(await show({ ...session, ...pass })).toBe(false)
  })

  it('one who attends gave their name and date of birth on their own place: `buyer` is not asked, and nothing is asked twice', async () => {
    // A guest, a session they attend and a membership, with no `buyer` at all: nothing is missing.
    const guest = await offered({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }] })], ...core })
    expect([guest.contact, guest.fields, guest.membershipOffer]).toEqual([{ nameNeeded: false, dateOfBirthNeeded: false }, [], { show: false }])
    // Their own place still asks what it always did: a date of birth, 18 or over.
    const young = await checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Kid Young', dateOfBirth: '2010-01-01' }] })], ...core })
    expect(paths(young)).toEqual(['bookings.0.guests.0.dateOfBirth under_18'])
    const none = await checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New' }] })], ...pass })
    expect(paths(none)).toEqual(['bookings.0.guests.0.dateOfBirth required'])
    // An event they attend is their own place too.
    const event = await offered({ events: [{ lineId: 'e', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }] }], ...pass })
    expect([event.contact, event.fields, event.membershipOffer]).toEqual([{ nameNeeded: false, dateOfBirthNeeded: false }, [], { show: false }])
    // Signed in with no date of birth held: asked on their place, once.
    const noDate = await during(`UPDATE customers SET date_of_birth = NULL WHERE id = '${ID.customer}'`, () => checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Sam Test' }] })], ...pass }, SAM))
    expect([noDate.checkout.contact.dateOfBirthNeeded, paths(noDate), noDate.checkout.membershipOffer]).toEqual([false, ['bookings.0.guests.0.dateOfBirth required'], { show: false }])
  })

  it('chosen in the offer itself (the page says so): the section stays while it is still an offer, so the choice can be changed or taken back', async () => {
    const session = { bookings: [booking(DAY15, 1)] }
    expect(await show({ ...session, ...pass, offerChosen: true }, SAM)).toBe(true)
    expect(await show({ ...session, ...core, offerChosen: true }, SAM)).toBe(true)
    expect(await show({ ...session, ...core, offerChosen: true })).toBe(true)
    // Their own details are still not asked twice.
    expect((await offered({ ...session, ...core, offerChosen: true })).contact).toEqual({ nameNeeded: false, dateOfBirthNeeded: false })
    // The page's word never makes an offer of what is not one: a live pass or membership, or no public session they attend.
    expect(await during(livePass, () => show({ ...session, ...pass, offerChosen: true }, SAM))).toBe(false)
    expect(await show({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })], ...pass, offerChosen: true }, MO)).toBe(false)
    expect(await show({ ...soap, ...pass, offerChosen: true }, SAM)).toBe(false)
    expect(await show({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true })], ...pass, offerChosen: true }, SAM)).toBe(false)
    // And with nothing of the kind in the bag it says nothing at all.
    expect(await show({ ...session, offerChosen: true }, SAM)).toBe(true)
    expect(await show({ ...soap, offerChosen: true }, SAM)).toBe(false)
  })

  // W90d7 (WQ182): until W90d3's interim went, the section stayed for this buyer as the only place its fields were
  // drawn. They are in Contact now (the page asks them by `contact.dateOfBirthNeeded`), so the section never shows for
  // one already in the bag (WQ181, whole); what the buyer owes, and its words, are unchanged.
  it('the buyer who attends nothing and still owes their details: owed as before, and no section (the fields are in Contact, W90d7)', async () => {
    // A guest: a name and a date of birth.
    const guestPass = await offered(pass)
    expect([guestPass.membershipOffer, guestPass.contact, guestPass.fields.map((field) => `${field.path} ${field.reason}`)]).toEqual([
      { show: false },
      { nameNeeded: false, dateOfBirthNeeded: true },
      ['buyer.firstName required', 'buyer.lastName required', 'buyer.dateOfBirth required'],
    ])
    expect(await show({ ...soap, ...core })).toBe(false)
    // A session booked for someone else is no place of their own.
    const away = await offered({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true })], ...pass })
    expect([away.membershipOffer, away.contact.dateOfBirthNeeded]).toEqual([{ show: false }, true])
    // Signed in with no date of birth held: the date of birth alone.
    const noDate = await during(`UPDATE customers SET date_of_birth = NULL WHERE id = '${ID.customer}'`, () => offered(pass, SAM))
    expect([noDate.membershipOffer, noDate.contact, noDate.fields.map((field) => `${field.path} ${field.reason}`)]).toEqual([{ show: false }, { nameNeeded: false, dateOfBirthNeeded: true }, ['buyer.dateOfBirth required']])
    // Under 18: refused in the same words as anywhere else.
    const young = await offered({ ...pass, buyer: { firstName: 'Kid', lastName: 'Young', dateOfBirth: '2010-01-01' } })
    expect(young.fields).toEqual([{ path: 'buyer.dateOfBirth', reason: 'under_18', message: 'Everyone must be 18 or over.' }])
    // Given, nothing is missing.
    const given = await offered({ ...pass, buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' } })
    expect([given.fields, given.membershipOffer]).toEqual([[], { show: false }])
  })

  it('the rule itself, every case: who owes their own details, and when the section shows', () => {
    const each = [true, false]
    for (const buying of each) {
      for (const attends of each) {
        for (const signedIn of each) {
          for (const dateOfBirthHeld of each) {
            const owes = buyerOwes({ buying, attends, signedIn, dateOfBirthHeld })
            // Nothing is owed here by one who buys neither, or who attends; a guest who does owes both; signed in, the date alone unless held.
            expect(owes, JSON.stringify({ buying, attends, signedIn, dateOfBirthHeld })).toEqual({ name: buying && !attends && !signedIn, dateOfBirth: buying && !attends && !(signedIn && dateOfBirthHeld) })
            for (const chosenInOffer of each) {
              for (const offerable of each) {
                // W90d7 (WQ182): what is owed no longer keeps the section (the fields are in Contact).
                const shown = offerShown({ buying, chosenInOffer, offerable })
                const expected = !buying ? offerable : chosenInOffer && offerable
                expect(shown, JSON.stringify({ buying, attends, signedIn, dateOfBirthHeld, chosenInOffer, offerable })).toBe(expected)
              }
            }
          }
        }
      }
    }
    // WQ181 in one line: already in the bag and not chosen here: never, whatever else is true.
    for (const offerable of each) expect(offerShown({ buying: true, chosenInOffer: false, offerable })).toBe(false)
  })
})

describe("the website's payment order (L7): store credit chosen, then gift cards in the order typed, then the card", () => {
  const two = () => ({ bookings: [booking(DAY15, 2)] })

  it('store credit: the amount chosen, never more than the balance or what is due; signed in only; unreadable is a field', async () => {
    const twelve = await checkout({ ...two(), storeCredit: { amount: '12' } }, SAM)
    expect([twelve.checkout.storeCredit, twelve.checkout.toPay]).toEqual([{ available: '30.00', used: '12.00', most: '30.00' }, '28.00'])
    const fifty = await checkout({ ...two(), storeCredit: { amount: '50.00' } }, SAM)
    expect([fifty.checkout.storeCredit?.used, fifty.checkout.toPay]).toEqual(['30.00', '10.00'])
    const none = await checkout(two(), SAM)
    expect([none.checkout.storeCredit?.used, none.checkout.toPay]).toEqual(['0.00', '40.00'])
    const odd = await checkout({ ...two(), storeCredit: { amount: '12.345' } }, SAM)
    expect([odd.checkout.storeCredit?.used, paths(odd)]).toEqual(['0.00', ['storeCredit.amount invalid']])
    const guestTried = await checkout({ ...two(), storeCredit: { amount: '12' } })
    expect([guestTried.checkout.storeCredit, guestTried.checkout.toPay]).toEqual([null, '40.00'])
  })

  it('a gift card by its code, in any case: what it pays and what it leaves; store credit first', async () => {
    const card = await checkout({ ...two(), codes: [' seedcard '] }, SAM)
    expect(codes(card)).toEqual([['SEEDCARD', 'gift_card', 'CARD', '40.00', '0.00', null]])
    expect([card.checkout.giftCardsUsed, card.checkout.toPay, card.checkout.cardNeeded]).toEqual(['40.00', '0.00', false])
    const both = await checkout({ ...two(), storeCredit: { amount: '12' }, codes: ['SEEDCARD'] }, SAM)
    expect([codes(both), both.checkout.toPay]).toEqual([[['SEEDCARD', 'gift_card', 'CARD', '28.00', '12.00', null]], '0.00'])
  })

  it("several gift cards in the order typed; one that isn't needed, expired, voided or empty says so and pays nothing", async () => {
    const cards = [
      "INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-AAAA2222', 'monetary', 10, 10, 'customer_purchase', '2030-01-01')",
      "INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-OLDD3333', 'monetary', 10, 10, 'customer_purchase', '2026-01-01')",
      "INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date, voided) VALUES ('PWC-VOID4444', 'monetary', 10, 10, 'customer_purchase', '2030-01-01', true)",
      "INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('PWC-NONE5555', 'monetary', 10, 0, 'customer_purchase', '2030-01-01')",
    ]
    const answer = await during(cards, () => checkout({ ...two(), codes: ['PWC-AAAA2222', 'SEEDCARD', 'PWC-OLDD3333', 'PWC-VOID4444', 'PWC-NONE5555'] }))
    expect(codes(answer)).toEqual([
      ['PWC-AAAA2222', 'gift_card', '2222', '10.00', '0.00', null],
      ['SEEDCARD', 'gift_card', 'CARD', '30.00', '10.00', null],
      ['PWC-OLDD3333', 'gift_card', '3333', null, null, 'expired'],
      ['PWC-VOID4444', 'gift_card', '4444', null, null, 'not_recognised'],
      ['PWC-NONE5555', 'gift_card', '5555', null, null, 'no_balance'],
    ])
    expect([answer.checkout.giftCardsUsed, answer.checkout.toPay]).toEqual(['40.00', '0.00'])
    const notNeeded = await during(cards, () => checkout({ ...two(), codes: ['SEEDCARD', 'PWC-AAAA2222'] }))
    expect(codes(notNeeded)[1]).toEqual(['PWC-AAAA2222', 'gift_card', '2222', '0.00', '10.00', 'not_needed'])
  })

  // W110: the cards brought across from Wix keep their own codes, in another format than the club's.
  const FROM_WIX = ["INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('WXRH-3B8V-LN6C-5HJE', 'monetary', 25, 25, 'customer_purchase', '2030-01-01'), ('PWC-AAAA2222', 'monetary', 10, 10, 'customer_purchase', '2030-01-01')"]

  it.each([
    ['as it is', 'WXRH-3B8V-LN6C-5HJE', '25.00', '5HJE'],
    ['in small letters', 'wxrh-3b8v-ln6c-5hje', '25.00', '5HJE'],
    ['with no dashes', 'WXRH3B8VLN6C5HJE', '25.00', '5HJE'],
    ['with spaces', ' wxrh 3b8v ln6c 5hj e ', '25.00', '5HJE'],
    ['with the dashes a phone makes', 'WXRH–3B8V—LN6C‑5HJE', '25.00', '5HJE'],
    ['the club’s own, with no dash', 'pwcaaaa2222', '10.00', '2222'],
    ['the club’s own, with spaces', 'PWC AAAA 2222', '10.00', '2222'],
  ])('W110: a code from Wix or the club’s own, however it is typed (%s)', async (_, typed, used, last4) => {
    const answer = await during(FROM_WIX, () => checkout({ ...two(), codes: [typed] }))
    expect(codes(answer)).toEqual([[typed.trim().toUpperCase(), 'gift_card', last4, used, '0.00', null]])
    expect(answer.checkout.giftCardsUsed).toBe(used)
  })

  it('W110: one card typed two ways pays once, and counts no wrong code; part of a code finds nothing', async () => {
    const twice = await during(FROM_WIX, () => checkout({ ...two(), codes: ['WXRH-3B8V-LN6C-5HJE', 'wxrh3b8vln6c5hje'] }))
    expect(codes(twice)).toEqual([['WXRH-3B8V-LN6C-5HJE', 'gift_card', '5HJE', '25.00', '0.00', null]])
    expect([twice.checkout.giftCardsUsed, twice.checkout.toPay]).toEqual(['25.00', '15.00'])
    for (const part of ['WXRH-3B8V-LN6C', '5HJE', 'WXRH', '-', ' - - ']) {
      const answer = await during(FROM_WIX, () => checkout({ ...two(), codes: [part] }))
      expect(answer.checkout.giftCardsUsed, part).toBe('0.00')
      expect(answer.checkout.codes.map((row) => row.problem?.reason), part).toEqual(['not_recognised'])
    }
  })

  it('codes are never in the answer beyond what was typed (only the last four of a card)', async () => {
    const answer = await checkout({ ...two(), codes: ['seedcard'] })
    const text = JSON.stringify(answer)
    expect(text).not.toContain(ID.giftCard)
    expect(answer.checkout.codes).toEqual([{ code: 'SEEDCARD', kind: 'gift_card', last4: 'CARD', used: '40.00', left: '0.00', problem: null }])
  })
})

describe('discount codes (backend log 17): one per order, and why one can\'t be used', () => {
  const two = () => ({ bookings: [booking(DAY15, 2)] })

  it('one code: its saving; a second is "only one discount code per order"', async () => {
    const answer = await checkout({ ...two(), codes: ['allten', 'FIVER'] })
    expect(codes(answer)).toEqual([
      ['ALLTEN', 'discount', null, '4.00', null, null],
      ['FIVER', 'discount', null, null, null, 'one_discount_only'],
    ])
    expect([answer.totals.promoDiscount, answer.checkout.toPay]).toEqual(['4.00', '36.00'])
  })

  it('expired, minimum spend, nothing it applies to, not recognised: each in its words, nothing taken off', async () => {
    for (const [code, reason] of [
      ['OLDCODE', 'expired'],
      ['SPEND150', 'minimum_spend'],
      ['SOAPONLY', 'not_valid_for_bag'],
      ['NOSUCHCODE', 'not_recognised'],
    ] as const) {
      const answer = await checkout({ ...two(), codes: [code] })
      expect(answer.checkout.codes[0]?.problem, code).toEqual({ reason, message: CODE_WORDS[reason] })
      expect(answer.checkout.toPay, code).toBe('40.00')
    }
  })
})

describe('the wrong-code limit (W89a plan 4)', () => {
  const limiter = (allowed: number) => {
    let calls = 0
    return {
      get calls() {
        return calls
      },
      allow: async () => ++calls <= allowed,
    }
  }
  const input = (body: Record<string, unknown>): BagQuoteInput => ({ mode: 'checkout', bookings: [booking(DAY15, 2)], ...body }) as BagQuoteInput

  it('only a code that is neither a discount nor a gift card counts', async () => {
    const counting = limiter(10)
    await quoteBag(db, input({ codes: ['SEEDCARD', 'seed-card', 'ALLTEN', 'NOPE1'] }), null, { codeLimiter: counting })
    expect(counting.calls).toBe(1)
  })

  it('past the limit every code in the request is "too many tries" and none is used, the good ones too', async () => {
    const answer = await quoteBag(db, input({ codes: ['NOPE1', 'NOPE2', 'SEEDCARD', 'ALLTEN'] }), null, { codeLimiter: limiter(1) })
    expect(answer.checkout?.codes.map((c) => [c.code, c.kind, c.problem?.reason])).toEqual([
      ['NOPE1', null, 'too_many_tries'],
      ['NOPE2', null, 'too_many_tries'],
      ['SEEDCARD', null, 'too_many_tries'],
      ['ALLTEN', null, 'too_many_tries'],
    ])
    expect([answer.checkout?.toPay, answer.totals.promoDiscount]).toEqual(['40.00', '0.00'])
  })

  it('both routes pass the caller\'s limiter on', async () => {
    limits.allow = async () => false
    try {
      for (const as of [null, SAM]) {
        const answer = await checkout({ bookings: [booking(DAY15, 1)], codes: ['NOPE'] }, as)
        expect(answer.checkout.codes[0]?.problem?.reason, String(as)).toBe('too_many_tries')
      }
    } finally {
      limits.allow = null
    }
  })

  it("the bag's promo code too: past the limit it isn't used, and the bag says why", async () => {
    const answer = await quoteBag(db, { mode: 'bag', bookings: [{ lineId: 'b', session: DAY15, people: 2 }], promoCode: 'NOPE' }, null, { codeLimiter: limiter(0) })
    expect(answer.problems).toEqual([{ reason: 'promo_code', message: CODE_WORDS.too_many_tries }])
    expect(answer.checkout).toBeUndefined()
  })
})

describe('a membership or pass at checkout: the agreement, the offer (WQ130), the buyer (WQ131, backend log 10)', () => {
  it('a guest (a new email) buying Core monthly with a session: the session on it, the agreement figures, a card always', async () => {
    const answer = await checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }] })], membership: { membershipPlan: 'core-plan', billing: 'monthly' }, buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' } })
    expect(seats(answer)).toEqual([[['you', 'membership_credit', '0.00']]])
    expect(answer.checkout.membershipTerms).toEqual({ today: '40.00', recurring: '40.00', billing: 'monthly', renewsFrom: '2026-12-10', minimumMonths: 2 })
    expect(answer.checkout.credits.membership).toEqual({ used: 1, left: 3, of: 4, boughtHere: true, covers: true })
    // W90d3 (WQ181): they attend the session, so their own place holds their name and date of birth (`buyer` is not
    // asked), and a membership already in the bag is no offer to show.
    expect([answer.checkout.toPay, answer.checkout.cardNeeded, answer.checkout.contact]).toEqual(['40.00', true, { nameNeeded: false, dateOfBirthNeeded: false }])
    expect(answer.checkout.membershipOffer).toEqual({ show: false })
    expect(answer.checkout.fields).toEqual([])
  })

  it('yearly: no minimum term, renewing in a year; a membership is always a card, even with nothing left to pay', async () => {
    const yearly = await checkout({ membership: { membershipPlan: 'core-plan', billing: 'yearly' }, buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' } })
    expect(yearly.checkout.membershipTerms).toEqual({ today: '400.00', recurring: '400.00', billing: 'yearly', renewsFrom: '2027-11-10', minimumMonths: null })
    // Sam's £30 of store credit, then the seed's £40 gift card for the rest: nothing to pay today, still a card.
    const covered = await checkout({ membership: { membershipPlan: 'core-plan', billing: 'monthly' }, storeCredit: { amount: '30' }, codes: ['SEEDCARD'] }, SAM)
    expect([covered.checkout.toPay, covered.checkout.cardNeeded, covered.checkout.membershipTerms?.today]).toEqual(['0.00', true, '0.00'])
    expect(codes(covered)).toEqual([['SEEDCARD', 'gift_card', 'CARD', '10.00', '30.00', null]])
    // A guest (no saved card) with a gift card: the way to pay is chosen later, so no saved card is asked for here.
    const guestCard = await checkout({ membership: { membershipPlan: 'core-plan', billing: 'monthly' }, codes: ['SEEDCARD'], buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' } })
    expect([guestCard.problems, guestCard.membership?.problem, guestCard.checkout.toPay, guestCard.checkout.membershipTerms?.today]).toEqual([[], null, '0.00', '0.00'])
  })

  it("the buyer: a guest's name and date of birth (18 or over); a signed-in customer's held date of birth isn't asked", async () => {
    const missing = await checkout({ sessionPass: { sessionPass: 'five-pass' } })
    expect(paths(missing)).toEqual(['buyer.firstName required', 'buyer.lastName required', 'buyer.dateOfBirth required'])
    const young = await checkout({ sessionPass: { sessionPass: 'five-pass' }, buyer: { firstName: 'Kid', lastName: 'Young', dateOfBirth: '2010-01-01' } })
    expect(paths(young)).toEqual(['buyer.dateOfBirth under_18'])
    const badDate = await checkout({ sessionPass: { sessionPass: 'five-pass' }, buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-30' } })
    expect(paths(badDate)).toEqual(['buyer.dateOfBirth invalid'])
    const sam = await checkout({ sessionPass: { sessionPass: 'five-pass' } }, SAM)
    expect([sam.checkout.contact, sam.checkout.fields]).toEqual([{ nameNeeded: false, dateOfBirthNeeded: false }, []])
  })

  it("W89d (WQ141): a yearly membership bought here is Herd from day one, so its add-on credits cover the bag's add-ons; for the whole line or not at all, only ticked, only on a session they attend; monthly waits for Herd", async () => {
    const ann = { name: 'Ann New', dateOfBirth: '1990-02-02' }
    const buyer = { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' }
    const bag = (billing: 'monthly' | 'yearly', towels: number, extra: Record<string, unknown> = {}) => ({
      bookings: [booking(DAY15, 1, { guests: [ann], addOns: [{ addOn: 'towel', quantity: towels }] })],
      membership: { membershipPlan: 'core-plan', billing },
      buyer,
      ...extra,
    })
    const towel = (answer: BagQuoteOutput & { checkout: NonNullable<BagQuoteOutput['checkout']> }) => [answer.bookings[0]?.addOns[0]?.charged, answer.checkout.credits.addOns]
    await during(`UPDATE membership_plans SET addons_included = 2 WHERE id = '${ID.plan}'`, async () => {
      expect(towel(await checkout(bag('yearly', 1)))).toEqual(['0.00', { used: 1, left: 1, of: 2, boughtHere: true, covers: true }])
      expect(towel(await checkout(bag('yearly', 3)))).toEqual(['15.00', { used: 0, left: 2, of: 2, boughtHere: true, covers: false }])
      expect((await checkout(bag('yearly', 1, { credits: { membership: true, sessionPass: true, addOns: false } }))).bookings[0]?.addOns[0]?.charged).toBe('5.00')
      const away = await checkout({ ...bag('yearly', 1), bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Bo Guest')], guestsOver18Confirmed: true, addOns: [{ addOn: 'towel', quantity: 1 }] })] })
      expect(away.bookings[0]?.addOns[0]?.charged).toBe('5.00')
      expect(towel(await checkout(bag('monthly', 1)))).toEqual(['5.00', null])
    })
  })

  it('the offer: a public session the customer attends, paid, with no credit of theirs; never for a member, away or a shop-only bag', async () => {
    const show = async (body: Record<string, unknown>, as: string | null = null) => (await checkout(body, as)).checkout.membershipOffer.show
    expect(await show({ bookings: [booking(DAY15, 1)] })).toBe(true)
    expect(await show({ bookings: [booking(DAY15, 1)] }, SAM)).toBe(true)
    expect(await show({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })] }, MO)).toBe(false)
    // A member who unticks their credit pays for the seat, and is still never offered a membership.
    expect(await show({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })], credits: { membership: false, sessionPass: true, addOns: true } }, MO)).toBe(false)
    expect(await show({ bookings: [booking(DAY15, 1, { accountHolderAttending: false, guests: [guest('Ann Guest')], guestsOver18Confirmed: true })] })).toBe(false)
    expect(await show({ products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] })).toBe(false)
    // W90d3 (WQ181): a pass in a shop-only bag is no offer. W90d7 (WQ182): not even for a guest who still owes their
    // name and date of birth (asked in Contact now; the WQ181 tests above).
    expect(await show({ products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }], sessionPass: { sessionPass: 'five-pass' } })).toBe(false)
    expect(await show({ products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }], sessionPass: { sessionPass: 'five-pass' } }, SAM)).toBe(false)
  })
})

describe('contact (WQ131) and delivery (backend log 12, WQ95, WQ96, L15)', () => {
  const digital = { lineId: 'g', giftCard: 'gift-card', format: 'digital', amount: '60.00', recipient: null }

  it("a guest buying only a digital gift card gives their name in Contact; a booking's \"You\" asks it instead; signed in, never", async () => {
    const alone = await checkout({ giftCards: [digital] })
    expect([alone.checkout.contact.nameNeeded, paths(alone)]).toEqual([true, ['buyer.firstName required', 'buyer.lastName required']])
    const named = await checkout({ giftCards: [digital], buyer: { firstName: 'Ann', lastName: 'New' } })
    expect(named.checkout.fields).toEqual([])
    expect((await checkout({ giftCards: [digital], bookings: [booking(DAY15, 1)] })).checkout.contact.nameNeeded).toBe(false)
    expect((await checkout({ giftCards: [digital] }, SAM)).checkout.contact.nameNeeded).toBe(false)
  })

  it('a product that can go either way: Collect keeps it, Deliver posts it and asks the address; Standard and Express with their prices', async () => {
    const mug = [{ lineId: 'm', product: 'mug', size: null, quantity: 1 }]
    const collect = await checkout({ products: mug, delivery: { method: 'collect' }, buyer: { firstName: 'Ann', lastName: 'New' } })
    expect(collect.checkout.delivery).toEqual({ choice: true, posted: false, collected: true, addressRequired: false, options: [] })
    expect(collect.totals.postage).toBeNull()
    const deliver = await checkout({ products: mug, delivery: { method: 'deliver' } })
    expect(deliver.checkout.delivery).toEqual({
      choice: true,
      posted: true,
      collected: false,
      addressRequired: true,
      options: [
        { method: 'standard', amount: '4.95' },
        { method: 'express', amount: '9.95' },
      ],
    })
    expect(paths(deliver)).toEqual(['delivery.address required'])
    const address = { firstName: 'Ann', lastName: 'New', line1: '12 Market Street', city: 'Hebden Bridge', postcode: 'HX7 6AA' }
    expect((await checkout({ products: mug, delivery: { method: 'deliver', address } })).checkout.fields).toEqual([])
    const odd = await checkout({ products: mug, delivery: { method: 'deliver', address: { ...address, line1: ' ', postcode: 'NOT A CODE' } } })
    expect(paths(odd)).toEqual(['delivery.address.line1 required', 'delivery.address.postcode invalid'])
  })

  it('posted-only items always post (free Standard over £50); a physical gift card follows Collect', async () => {
    const candles = await checkout({ products: [{ lineId: 'c', product: 'candle', size: null, quantity: 3 }], delivery: { method: 'collect' } })
    expect(candles.checkout.delivery).toMatchObject({ choice: false, posted: true, collected: false, options: [{ method: 'standard', amount: '0.00' }, { method: 'express', amount: '9.95' }] })
    const physical = await checkout({ giftCards: [{ ...digital, format: 'physical' }], delivery: { method: 'collect' }, buyer: { firstName: 'Ann', lastName: 'New' } })
    expect(physical.checkout.delivery).toMatchObject({ choice: true, posted: false, collected: true })
  })
})

describe('the fields (backend log 12, 15b, 17): every one missing, each by its place', () => {
  it('names, guests\' emails, the account holder\'s date of birth (18 or over), the 18+ tick, on bookings and events', async () => {
    const answer = await checkout({
      bookings: [booking(DAY15, 3, { guests: [{ name: 'Ann New', dateOfBirth: '2012-01-01' }, { name: ' ', email: 'b@example.test' }, { name: 'Cy', email: 'not-an-email' }], guestsOver18Confirmed: false })],
      events: [{ lineId: 'e', event: 'full-moon', places: 2, accountHolderAttending: true, attendees: [{ name: 'Ann New' }, { name: 'Dee' }] }],
    })
    expect(paths(answer)).toEqual([
      'bookings.0.guests.0.dateOfBirth under_18',
      'bookings.0.guests.1.name required',
      'bookings.0.guests.2.email invalid',
      'bookings.0.guestsOver18Confirmed not_confirmed',
      'events.0.attendees.0.dateOfBirth required',
      'events.0.attendees.1.email required',
      'events.0.guestsOver18Confirmed not_confirmed',
    ])
    // Nothing is left out of the totals for a missing detail.
    expect([answer.bookings[0]?.leftOut, answer.events[0]?.leftOut]).toEqual([false, false])
    expect(answer.checkout.fields.every((field) => field.message.length > 0)).toBe(true)
  })

  it("a line left out for another reason (a full session) isn't asked about", async () => {
    const answer = await during(`UPDATE sessions SET total_booked = capacity WHERE id = '${DAY15}'`, () =>
      checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: ' ' }] })], buyer: { firstName: 'Ann', lastName: 'New' } })
    )
    expect([answer.bookings[0]?.leftOut, answer.checkout.fields]).toEqual([true, []])
  })
})

describe('GET /api/v1/customer/details (W89a plan 2.4)', () => {
  const details = async (as: string | null) => {
    const response = await (detailsRoute as (request: Request) => Promise<Response>)(
      new Request('https://worker.test/api/v1/customer/details', { method: 'GET', headers: as ? { authorization: `Bearer ${as}` } : {} })
    )
    return { status: response.status, body: (await response.json()) as { data?: CustomerDetailsOutput } }
  }

  it("the token's customer's own details: the date of birth held, the saved card, the store credit; no address until a whole one is saved", async () => {
    expect((await details(SAM)).body.data).toEqual({
      firstName: 'Sam',
      lastName: 'Test',
      email: 'sam@example.com',
      phone: null,
      dateOfBirth: '1990-01-01',
      address: null,
      // W92e: the card's expiry, null until known (this card was saved with none).
      savedCard: { brand: 'visa', last4: '4242', expMonth: null, expYear: null },
      storeCredit: '30.00',
      // W92j2 (WQ246): nothing stuck (no sign-in address held by another customer's record).
      emailChangeStuck: false,
    })
    const saved = await during(`UPDATE customers SET address_line1 = '12 Market Street', city = 'Hebden Bridge', postcode = 'HX7 6AA' WHERE id = '${ID.customer}'`, () => details(SAM))
    expect(saved.body.data?.address).toEqual({ line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' })
    // Part of one (no postcode) isn't an address to post to.
    const partial = await during(`UPDATE customers SET address_line1 = '12 Market Street', city = 'Hebden Bridge' WHERE id = '${ID.customer}'`, () => details(SAM))
    expect(partial.body.data?.address).toBeNull()
  })

  it('no token, no details', async () => {
    expect((await details(null)).status).toBe(401)
  })
})

// Brief W89c2 (the W89c review's S1): Stripe's smallest card payment in GBP is 30p, so the card is never asked for 1p-29p.
describe("the card never pays 1p to 29p (W89c2, S1): the shortfall to 30p comes back off the last gift card, then the store credit", () => {
  const card = (id: string, balance: string) => ({ id, remaining_balance: balance, voided: false, expiry_date: '2030-01-01' })
  const typed = (...ids: string[]): SortedCode[] => ids.map((id) => ({ code: `PWC-${id}`, kind: 'gift_card', giftCardId: id, problem: null }))
  const pay = (due: number, cards: Array<ReturnType<typeof card>>, storeCredit: string | null = null) =>
    choosePayment({ sorted: typed(...cards.map((c) => c.id)), cards, today: '2026-11-10', due, balance: storeCredit === null ? null : 100, chosen: storeCredit })
  const toCard = (due: number, payment: ReturnType<typeof pay>) =>
    Math.round(due * 100) - Math.round(payment.storeCredit * 100) - payment.giftCards.reduce((sum, used) => sum + Math.round(used.amount * 100), 0)
  const lines = (payment: ReturnType<typeof pay>) => payment.codes.map((row) => [row.code, row.used, row.left, row.problem?.reason ?? null])

  it('15p: a £19.85 gift card on £20.00 pays £19.70 and keeps 15p, and the card pays 30p', () => {
    const payment = pay(20, [card('a', '19.85')])
    expect([payment.giftCards, lines(payment), toCard(20, payment)]).toEqual([[{ giftCardId: 'a', amount: 19.7 }], [['PWC-a', '19.70', '0.15', null]], STRIPE_MINIMUM_PENCE])
  })

  it('29p: a £19.71 gift card pays £19.70 and keeps 1p; 1p: £19.99 pays £19.70 and keeps 29p', () => {
    const p29 = pay(20, [card('a', '19.71')])
    expect([lines(p29), toCard(20, p29)]).toEqual([[['PWC-a', '19.70', '0.01', null]], 30])
    const p1 = pay(20, [card('a', '19.99')])
    expect([lines(p1), toCard(20, p1)]).toEqual([[['PWC-a', '19.70', '0.29', null]], 30])
  })

  it('the store credit when there is no gift card: £19.85 chosen on £20.00 uses £19.70', () => {
    const payment = pay(20, [], '19.85')
    expect([payment.storeCredit, toCard(20, payment)]).toEqual([19.7, 30])
  })

  it('the last gift card first, then the one before it; a card left paying nothing is no line of the payment and has no problem', () => {
    const payment = pay(20, [card('a', '19.80'), card('b', '0.10')])
    expect([payment.giftCards, lines(payment), toCard(20, payment)]).toEqual([
      [{ giftCardId: 'a', amount: 19.7 }],
      [
        ['PWC-a', '19.70', '0.10', null],
        ['PWC-b', '0.00', '0.10', null],
      ],
      30,
    ])
  })

  it('a gift card before the store credit: £19.00 store credit and a £0.90 card on £20.00, the card gives back 20p', () => {
    const payment = pay(20, [card('a', '0.90')], '19.00')
    expect([payment.storeCredit, payment.giftCards, toCard(20, payment)]).toEqual([19, [{ giftCardId: 'a', amount: 0.7 }], 30])
  })

  it('nothing changes at 0p, 30p or more, or when everything given back still could not make 30p (an order under 30p)', () => {
    expect(toCard(20, pay(20, [card('a', '20.00')]))).toBe(0)
    expect(lines(pay(20, [card('a', '19.70')]))).toEqual([['PWC-a', '19.70', '0.00', null]])
    expect(lines(pay(20, [card('a', '19.69')]))).toEqual([['PWC-a', '19.69', '0.00', null]])
    const tiny = pay(0.2, [], '0.10')
    expect([tiny.storeCredit, toCard(0.2, tiny)]).toEqual([0.1, 10])
  })
})

// Brief W90d4 item 2 (WQ185; the W90d test: a pass alone in the bag, "Session pass 0 used - 5/5 left", greyed): a
// credit row shows only when the order holds something those credits can pay for. A membership's or a pass's credit
// pays for a place on a public session; an add-on credit for an add-on, which is always on a session booking. So a
// bag of a pass, a membership, a gift card, products or events alone has no credit row. With a session there, a kind
// that can't cover it is still a row, greyed by its `covers` (W90a3, above).
describe('W90d4 (WQ185): a credit row only when the order holds something those credits can pay for', () => {
  const NO_ROWS = { membership: null, sessionPass: null, addOns: null }
  const buyer = { buyer: { firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' } }
  const pass = { sessionPass: { sessionPass: 'five-pass' } }
  const soap = { products: [{ lineId: 'p', product: 'soap', size: null, quantity: 1 }] }
  const giftCard = { giftCards: [{ lineId: 'g', giftCard: 'gift-card', format: 'digital', amount: '60.00', recipient: null }] }
  const fullMoon = (name: string) => ({ events: [{ lineId: 'e', event: 'full-moon', places: 1, accountHolderAttending: true, attendees: [{ name }] }] })
  const MO_PASS = `INSERT INTO customer_session_passes (customer_id, pass_type_id, sessions_remaining, expiry_date) VALUES ('${ID.member}', '${ID.passType}', 3, '2030-01-01')`

  it('the rule: session credits need a public session kept in the order; add-on credits a session booking kept in it', () => {
    expect(creditRowsShown({ publicSessions: 0, sessionBookings: 0 })).toEqual({ membership: false, sessionPass: false, addOns: false })
    expect(creditRowsShown({ publicSessions: 1, sessionBookings: 1 })).toEqual({ membership: true, sessionPass: true, addOns: true })
    // Private hire alone: no session credit pays for it, but its add-ons can still take an add-on credit.
    expect(creditRowsShown({ publicSessions: 0, sessionBookings: 1 })).toEqual({ membership: false, sessionPass: false, addOns: true })
  })

  it("Wayne's case: a pass alone in the bag has no credit row, for a guest or signed in; beside a session it is the pass's row again", async () => {
    expect((await checkout({ ...pass, ...buyer })).checkout.credits).toEqual(NO_ROWS)
    expect((await checkout(pass, SAM)).checkout.credits).toEqual(NO_ROWS)
    const beside = await checkout({ ...pass, bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }] })] })
    expect(beside.checkout.credits.sessionPass).toMatchObject({ boughtHere: true, of: 5, covers: true })
  })

  it('a membership alone (yearly, so with add-on credits of its own too): no row; beside a session, its rows', async () => {
    const yearly = { membership: { membershipPlan: 'core-plan', billing: 'yearly' } }
    // The plan gives two add-on credits a month, so a yearly one bought here has add-on credits from day one (WQ141).
    await during(`UPDATE membership_plans SET addons_included = 2 WHERE id = '${ID.plan}'`, async () => {
      expect((await checkout({ ...yearly, ...buyer })).checkout.credits).toEqual(NO_ROWS)
      const beside = await checkout({ ...yearly, bookings: [booking(DAY15, 1, { guests: [{ name: 'Ann New', dateOfBirth: '1990-02-02' }], addOns: [{ addOn: 'towel', quantity: 1 }] })] })
      expect([beside.checkout.credits.membership?.boughtHere, beside.checkout.credits.addOns]).toEqual([true, { used: 1, left: 1, of: 2, boughtHere: true, covers: true }])
    })
  })

  it('a member with session credits, add-on credits and a pass of his own: no row for products, a gift card or an event alone; every row beside a session', async () => {
    for (const bag of [soap, giftCard, fullMoon('Mo Member'), { ...soap, ...giftCard, ...fullMoon('Mo Member') }]) {
      const answer = await during(MO_PASS, () => checkout(bag, MO))
      expect(answer.checkout.credits, Object.keys(bag).join(' + ')).toEqual(NO_ROWS)
    }
    const beside = await during(MO_PASS, () => checkout({ ...soap, bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })] }, MO))
    expect(beside.checkout.credits).toEqual({
      membership: { used: 1, left: 3, of: 4, boughtHere: false, covers: true },
      sessionPass: { used: 0, left: 3, of: 5, boughtHere: false, covers: true },
      // No add-on in the order: still a row, greyed by its `covers` (W90a3), as before.
      addOns: { used: 0, left: 2, of: null, boughtHere: false, covers: false },
    })
  })

  it('private hire alone: no session credit row (a credit never pays for it); the add-on credits keep their row, for its add-ons', async () => {
    const hire = { bookings: [{ lineId: 'pv', session: ID.privateSession, people: 2, guests: [{ name: 'Mo Member' }, guest('Ann Guest')], guestsOver18Confirmed: true, addOns: [{ addOn: 'towel', quantity: 1 }] }] }
    const answer = await during(MO_PASS, () => checkout(hire, MO))
    expect(answer.bookings[0]?.problem ?? null).toBeNull()
    expect([answer.checkout.credits.membership, answer.checkout.credits.sessionPass]).toEqual([null, null])
    expect(answer.checkout.credits.addOns).toMatchObject({ boughtHere: false })
  })

  it('a session left out of the checkout (full) is not something to pay for: no row', async () => {
    const answer = await during(`UPDATE sessions SET total_booked = capacity WHERE id = '${DAY15}'`, () => checkout({ bookings: [booking(DAY15, 1, { guests: [{ name: 'Mo Member' }] })], ...soap }, MO))
    expect(answer.bookings[0]?.problem?.reason).toBeDefined()
    expect(answer.checkout.credits).toEqual(NO_ROWS)
  })
})

// Brief W90d4 item 1 (WQ178, and the lead's call): Confirm's two waiver ticks, the one rule the quote and the order
// ask. Through the routes, each way, in orders/order-view.test.ts ("W90d4 (WQ178)").
describe("W90d4 (WQ178): Confirm's waiver ticks (waiverTicks)", () => {
  const asks = { needsDisclaimer: true, hasOwnWaiver: false }
  const quiet = { needsDisclaimer: false, hasOwnWaiver: false }
  const own = { needsDisclaimer: false, hasOwnWaiver: true }
  const both = { needsDisclaimer: true, hasOwnWaiver: true }

  it('the safety tick: a session attended, or an event attended that asks for the disclaimer; never for an event that does not', () => {
    expect(waiverTicks({ attendsSession: true, events: [] }).safety).toBe(true)
    expect(waiverTicks({ attendsSession: false, events: [asks] }).safety).toBe(true)
    expect(waiverTicks({ attendsSession: false, events: [quiet] }).safety).toBe(false)
    expect(waiverTicks({ attendsSession: false, events: [own] }).safety).toBe(false)
    // A session beside an event that doesn't ask still asks it, for the session; so does one asking event among several.
    expect(waiverTicks({ attendsSession: true, events: [quiet] }).safety).toBe(true)
    expect(waiverTicks({ attendsSession: false, events: [quiet, asks] }).safety).toBe(true)
    expect(waiverTicks({ attendsSession: false, events: [] }).safety).toBe(false)
  })

  it("the Event Waiver tick: only an event attended that has a waiver of its own (the lead's call: until W90d4 the page showed it for every event)", () => {
    expect(waiverTicks({ attendsSession: true, events: [] }).eventWaiver).toBe(false)
    expect(waiverTicks({ attendsSession: false, events: [asks] }).eventWaiver).toBe(false)
    expect(waiverTicks({ attendsSession: false, events: [quiet] }).eventWaiver).toBe(false)
    expect(waiverTicks({ attendsSession: false, events: [own] }).eventWaiver).toBe(true)
    expect(waiverTicks({ attendsSession: false, events: [both] })).toEqual({ safety: true, eventWaiver: true })
    expect(waiverTicks({ attendsSession: false, events: [asks, own] })).toEqual({ safety: true, eventWaiver: true })
  })
})

// Brief W90d5 (the W90d4 review's S1): the quote names the events whose own waiver the Event Waiver tick accepts, so
// the checkout's popup for that tick shows each one's words. Through the routes in orders/order-view.test.ts ("W90d5").
describe("W90d5 (S1): the events the Event Waiver tick accepts the own waiver of (orderWaiverTicks' eventWaivers)", () => {
  const line = (event: string, accountHolderAttending = true, lineId = `e-${event}`) => ({ lineId, event, places: 1, accountHolderAttending })
  const read = (position: number, own: boolean, asks = true) => ({ position, starts_at: '2026-12-27T16:00:00+00:00', has_extra_waiver: own, needs_disclaimer: asks })
  const facts = (rows: Array<ReturnType<typeof read>>): BagExtras => ({ bag_sessions: null, bag_events: rows, has_live_membership: false })
  const everyLine = { booking: () => true, event: () => true }

  it("each event attended and kept with a waiver of its own, by its Sanity id, in the bag's order; the switch makes no difference", () => {
    const input: BagQuoteInput = { mode: 'checkout', events: [line('talk'), line('aufguss'), line('quiz')] }
    expect(orderWaiverTicks(input, facts([read(0, false), read(1, true), read(2, true, false)]), everyLine)).toEqual({ safety: true, eventWaiver: true, eventWaivers: ['aufguss', 'quiz'] })
    // None with a waiver of its own: the tick isn't asked, and no event is named.
    expect(orderWaiverTicks(input, facts([read(0, false), read(1, false), read(2, false)]), everyLine)).toEqual({ safety: true, eventWaiver: false, eventWaivers: [] })
  })

  it('never an event the customer does not attend, one left out of the order, or one the read holds nothing for', () => {
    const input: BagQuoteInput = { mode: 'checkout', events: [line('aufguss', false), line('quiz'), line('fire')] }
    const answer = orderWaiverTicks(input, facts([read(0, true), read(1, true)]), { booking: () => true, event: (j) => j !== 1 })
    expect(answer).toEqual({ safety: true, eventWaiver: false, eventWaivers: [] })
  })

  it('the same event twice in the bag is named once', () => {
    const input: BagQuoteInput = { mode: 'checkout', events: [line('aufguss'), line('aufguss', true, 'e-again')] }
    expect(orderWaiverTicks(input, facts([read(0, true), read(1, true)]), everyLine).eventWaivers).toEqual(['aufguss'])
  })
})
