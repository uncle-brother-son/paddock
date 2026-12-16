import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addOnsRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/route'
import { POST as moveRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/route'
import { POST as moveQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/quote/route'
import type { BookingChangeOutput, BookingChangePayAsk, BookingMoveCredit, BookingMoveQuote } from '@/contracts'
import { icsFile } from '@/lib/calendar/ics'
import { CLUB_ADDRESS } from '@/lib/email/parts'
import type { Db } from '@/server/db'
import { quoteCancel } from '@/server/rules/bookings/cancel'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxFilter, OutboxRow } from '@/server/rules/email/outbox'
import { CODE_WORDS } from '@/server/rules/orders/checkout-words'
import { readOrderView } from '@/server/rules/orders/order-view'
import { dataOf, finishPayment, LOGINS_SQL, MO, ON_A_CARD, payingAs, paymentOf, post, readBooking, refusalOf, SAM, seedToMove, TOWEL, type Answer, type Press } from '@/server/rules/testing/customer-changes'
import { insert } from '@/server/rules/testing/database'
import { NOT_THE_DESK_ORDERS_OWN } from '@/server/rules/testing/desk-order-emails'
import { cardTitleStyle, textStylesOf } from '@/server/rules/testing/email-styles'
import { DOWN_046, SQL_046 } from '@/server/rules/testing/migration-046'
import { KINDS_047 } from '@/server/rules/testing/migration-047'
import { KINDS_049 } from '@/server/rules/testing/migration-049'
import { KINDS_050 } from '@/server/rules/testing/migration-050'
import { ID, lastDayIs, memberCredit, mo, paidSeat, PROMO, sam, samsOtherBookingOn, seedCorePass } from '@/server/rules/testing/replay/scenarios'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { BOOKING_PAYMENT_WORDS } from './booking-payment-words'
import { cancelCustomerBooking, quoteCustomerBookingCancel } from './cancels'
import { CUSTOMER_CHANGE_WORDS as WORDS } from './change-words'

// Brief W92lmn part B (the W92 account plan's W92m; L-A3, L-A4, L-A5, L-A19; WQ240; Wayne's Q34 and Q54; the W92k
// review's items 2 to 5 and 7): the customer moves a booking of theirs to another public session, through the website's
// own routes on the replay's live schema: the quote, the press with the figures it showed, then the payment's finish. The
// price and the credit are the desk's own rule (bookings/move.test.ts); what is held here is what a customer may do with
// it, what they pay or get back, and the emails. The races are booking-changes-move-postgres.test.ts's.
//
// The replay's clock is 10 Nov 2026 09:00. Sam's £20 seat is on 12 Nov 10:00 (Core), so a move closes on 11 Nov 10:00.
// Peak is 14 Nov 18:00, £25.50 (£21.68 to Mo, a Core member, and never on a credit); the later Core session 20 Nov 10:00,
// £20. Sam has £30 store credit, a saved Visa 4242 and no membership; SEEDCARD holds £40.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
/** Cloudflare's two limiters: every count asked for, and the ones refused. None (null), as `next dev`. */
const limits = vi.hoisted(() => ({ asked: [] as string[], refuse: null as null | ((key: string) => boolean), on: false }))
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!limits.on) throw new Error('no Cloudflare context')
    const limiter = { limit: async ({ key }: { key: string }) => (limits.asked.push(key), { success: !(limits.refuse?.(key) ?? false) }) }
    return { env: { CODE_LIMITER: limiter, CHECKOUT_LIMITER: limiter } }
  },
}))
/** The routes' send after commit, recorded and never made: the rows the database held when each was asked for. */
const sends = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (db: Db, filter: OutboxFilter) => {
    const found =
      'keys' in filter
        ? await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) ORDER BY key', [filter.keys])
        : 'orderId' in filter
          ? await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE order_id = $1::uuid ORDER BY key', [filter.orderId])
          : []
    sends.asked.push(found.map((row) => row.key))
    return null
  },
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())
beforeEach(() => {
  sends.asked.length = 0
  limits.asked.length = 0
  limits.refuse = null
  limits.on = false
})

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) => replay(environment, { name: `w92m-${name}`, seed: seedToMove, run: steps }, workerSide())

// --- The two routes, as the page calls them

const quoteMove = (bookingId: string, session: string, pay: BookingChangePayAsk = ON_A_CARD, press: Press = {}) =>
  post<BookingMoveQuote>(moveQuoteRoute, `/api/v1/customer/bookings/${bookingId}/move/quote`, { bookingId }, { session, pay }, press)
const sendMove = (bookingId: string, body: unknown, press: Press = {}) =>
  post<BookingChangeOutput>(moveRoute, `/api/v1/customer/bookings/${bookingId}/move`, { bookingId }, body, { key: crypto.randomUUID(), ...press })

interface Paying extends Press {
  pay?: BookingChangePayAsk
  way?: 'card' | 'saved_card'
}
/** What the page sends back: the session, and everything its quote showed. */
const asQuoted = (session: string, quote: BookingMoveQuote, way: 'card' | 'saved_card' = 'card') => ({ session, storeCreditBack: quote.storeCreditBack, credit: quote.credit, pay: payingAs(quote, way) })
/** Moved as it was quoted. */
async function moves(bookingId: string, session: string, { pay = ON_A_CARD, way = 'card', ...press }: Paying = {}) {
  return sendMove(bookingId, asQuoted(session, dataOf(await quoteMove(bookingId, session, pay, press)), way), press)
}
/** Paid in the browser, and finished as the page finishes it. */
async function pays({ stripe }: ScenarioContext, answer: Answer<BookingChangeOutput>, as = SAM) {
  const payment = paymentOf(answer)
  stripe.confirmCardPayment(payment.paymentIntentId)
  expect(dataOf(await finishPayment(payment.pendingId, as)).status).toBe('paid')
  return payment
}

// --- The bookings they move

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const booked = async ({ call }: ScenarioContext, customerId: string, order: Record<string, unknown>) => ((await call('createOrder', { customerId, ...order })) as { bookingId: string }).bookingId
/** Sam's own £20 seat on 12 Nov, on the saved card. */
const samsSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam]), ...onCard })
/** Sam and Alex, £40. */
const samsTwo = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam, alex]), ...onCard })
/** Sam's £25.50 seat at the Peak session on 14 Nov. */
const samsPeakSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: { ...paidSeat([sam]), sessionId: ID.peakSession }, ...onCard })
/** Mo's, on the membership's credit. */
const mosSeat = (context: ScenarioContext) => booked(context, ID.member, { booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
/** Sam's, on a pass that covers Core sessions and not Peak ones. */
async function samsPassSeat(context: ScenarioContext) {
  await seedCorePass(db)
  return booked(context, ID.customer, { booking: { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedCorePass }, payment: {} })
}
/** Sam and Alex in the private session (£100). */
const samsPrivate = (context: ScenarioContext) => booked(context, ID.customer, { booking: { ...paidSeat([sam, alex]), sessionId: ID.privateSession }, ...onCard })

/** One more session of Sam's service, in London's own digits. */
async function sessionAt(start: string, end: string, more: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID()
  await insert(db, 'sessions', { id, service_type_id: ID.serviceType, start_time: `${start}+00`, end_time: `${end}+00`, type: 'public', capacity: 10, band_id: ID.band, ...more })
  return id
}
/** Mo in another service's session: the club runs one at a time, so nothing that overlaps it can be booked. */
async function mosColdPlunge(start: string, end: string) {
  await insert(db, 'service_types', { id: ID.sauna2, name: 'Cold Plunge', booking_type: 'public' })
  const times = { start_time: `${start}+00`, end_time: `${end}+00` }
  await insert(db, 'sessions', { id: ID.conflicting, service_type_id: ID.sauna2, ...times, type: 'public', capacity: 10, total_booked: 1, band_id: ID.band })
  await insert(db, 'bookings', { session_id: ID.conflicting, customer_id: ID.member, party_size: 1, price_paid: '20', status: 'confirmed', ...times })
}

// W58 (Wayne's Q54): Mo's membership has ended, and he has rejoined on "Core Again", whose period covers today.
const REJOINED = { plan: '10000000-0000-4000-8000-0000000000a0', membership: '10000000-0000-4000-8000-0000000000a1', period: '10000000-0000-4000-8000-0000000000a2' }
const membershipEnds = () => db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-09' WHERE id = $1::uuid", [ID.membership])
async function rejoins() {
  await membershipEnds()
  await insert(db, 'membership_plans', { id: REJOINED.plan, name: 'Core Again', level: 'core', sessions_included: 4, price_monthly: '40.00', price_yearly: '400.00', stripe_product_id: 'prod_rejoined' })
  await insert(db, 'customer_memberships', { id: REJOINED.membership, customer_id: ID.member, plan_id: REJOINED.plan, start_date: '2026-11-10', subscription_status: 'active', billing_frequency: 'monthly', created_at: '2026-11-10T08:00:00Z' })
  await insert(db, 'membership_credit_periods', { id: REJOINED.period, membership_id: REJOINED.membership, period_start: '2026-11-10', period_end: '2026-12-09', credits_allocated: 4 })
}

// --- What the tests read

const bookingOf = async (bookingId: string) =>
  (
    await db.query<{ session: string; status: string; paid: string; source: string | null; period: string | null; pass: string | null; timed: boolean; band: string | null }>(
      `SELECT b.session_id AS session, b.status, b.price_paid::text AS paid, b.redemption_source AS source, b.credit_period_id AS period, b.redeemed_session_pass_id AS pass,
              (b.start_time = s.start_time AND b.end_time = s.end_time) AS timed, sb.name AS band
         FROM bookings b JOIN sessions s ON s.id = b.session_id LEFT JOIN session_bands sb ON sb.id = b.band_id WHERE b.id = $1::uuid`,
      [bookingId]
    )
  )[0]
const seatsOf = (bookingId: string) =>
  db.query<{ price: string | null; by: string | null }>("SELECT unit_price::text AS price, pay_by AS by FROM booking_guests WHERE booking_id = $1::uuid ORDER BY (guest_type = 'account_holder') DESC, guest_name", [bookingId])
const placesTaken = async () => {
  const taken = new Map((await db.query<{ id: string; taken: number }>('SELECT id, total_booked AS taken FROM sessions')).map((row) => [row.id, row.taken]))
  return { core: taken.get(ID.session), peak: taken.get(ID.peakSession), later: taken.get(ID.laterPublicSession) }
}
const balanceOf = async (customerId: string) => (await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1::uuid', [customerId]))[0]?.balance
const giftCardLeft = async () => (await db.query<{ left: string }>('SELECT remaining_balance::text AS left FROM gift_cards WHERE id = $1::uuid', [ID.giftCard]))[0]?.left
const creditsUsed = async (periodId: string) =>
  (await db.query<{ used: number }>("SELECT count(*)::int AS used FROM bookings WHERE credit_period_id = $1::uuid AND redemption_source = 'membership_credit' AND status <> 'cancelled'", [periodId]))[0]?.used
const passLeft = async () => (await db.query<{ left: number }>('SELECT sessions_remaining AS left FROM customer_session_passes WHERE id = $1::uuid', [ID.ownedCorePass]))[0]?.left
const moveOrders = (bookingId: string) =>
  db.query<{ id: string; source: string; method: string | null; total: string }>(
    `SELECT o.id, o.order_source AS source, o.payment_method AS method, o.order_total::text AS total FROM orders o
      WHERE o.order_source = 'online' AND EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id = $1::uuid) ORDER BY o.created_at`,
    [bookingId]
  )
/** The order that made the booking. */
const madeBy = async (bookingId: string) => (await db.query<{ id: string }>("SELECT order_id AS id FROM order_line_items WHERE booking_id = $1::uuid AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.id
const guestRow = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = $2::text', [bookingId, name]))[0]?.id
interface Owed {
  key: string
  kind: string
  recipient: string | null
  order_id: string | null
  subject_id: string | null
  details: Record<string, unknown>
}
const OUTBOX_SQL = `SELECT key, kind, recipient, order_id, subject_id, details FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY kind, key`
const outbox = () => db.query<Owed>(OUTBOX_SQL)

/** Every row a move can touch, so a refusal can be held to have changed none. */
async function everything(): Promise<Record<string, unknown>> {
  const tables = ['bookings', 'booking_guests', 'sessions', 'customers', 'gift_cards', 'gift_card_redemptions', 'store_credit_transactions', 'customer_memberships', 'customer_session_passes', 'orders', 'order_line_items', 'pending_reader_payments', 'email_outbox']
  const state: Record<string, unknown> = {}
  for (const table of tables) {
    // Test data only: every name here is this file's own.
    const sql = `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY t.id`
    state[table] = (await db.query<{ row: unknown }>(sql)).map((found) => found.row)
  }
  return state
}
/** A press refused in the customer's words, with nothing written, held or asked of Stripe. */
async function refusedWith(stripe: ScenarioContext['stripe'], press: () => Promise<Answer<unknown>>, refusal: { code: string; reason: string; message: string; field?: string }) {
  const before = await everything()
  const asked = stripe.calls.length
  expect(refusalOf(await press())).toEqual(refusal)
  expect(await everything()).toEqual(before)
  expect(stripe.calls.length).toBe(asked)
}
const conflict = (reason: string, message: string) => ({ code: 'CONFLICT', reason, message })
const onACardFor = (amount: string) => ({ storeCredit: null, giftCard: null, payWith: 'card' as const, confirmed: { amountDue: amount, toPay: amount } })
/** Sam's seat to Peak, as an earlier quote showed it. */
const TO_PEAK = { session: ID.peakSession, storeCreditBack: '0.00', credit: null, pay: onACardFor('5.50') }
/** Both the quote and the press refuse it alike: the press sent what an earlier quote showed. */
async function bothRefuse({ stripe }: ScenarioContext, bookingId: string, refusal: { code: string; reason: string; message: string }, session: string = ID.peakSession, press: Press = {}) {
  await refusedWith(stripe, () => quoteMove(bookingId, session, ON_A_CARD, press), refusal)
  await refusedWith(stripe, () => sendMove(bookingId, { ...TO_PEAK, session }, press), refusal)
}
const at = (moment: string) => vi.setSystemTime(new Date(moment))

// ---------------------------------------------------------------------------------------------------------------------

describe('what a move would cost, quoted (W92m)', () => {
  it('dearer: the difference for each person, with the session as the website names it, their balance and saved card', async () => {
    await run('quote-dearer', async (context) => {
      const bookingId = await samsSeat(context)
      expect(dataOf(await quoteMove(bookingId, ID.peakSession))).toEqual({
        bookingId,
        to: { session: ID.peakSession, startsAt: '2026-11-14T18:00:00+00:00', minutes: 60, name: 'Sauna', band: 'Peak' },
        storeCreditBack: '0.00',
        credit: null,
        pay: { amountDue: '5.50', storeCredit: { available: '30.00', used: '0.00', most: '5.50' }, giftCard: null, toPay: '5.50', cardNeeded: true, savedCard: { brand: 'visa', last4: '4242' } },
      })
    })
    await run('quote-two', async (context) => {
      const bookingId = await samsTwo(context)
      expect(dataOf(await quoteMove(bookingId, ID.peakSession, { storeCredit: '3.00', giftCard: 'seedcard' }))).toMatchObject({
        pay: { amountDue: '11.00', storeCredit: { used: '3.00' }, giftCard: { used: '8.00', left: '32.00' }, toPay: '0.00', cardNeeded: false },
      })
    })
  })

  it('the same price: nothing due. Cheaper: the difference to store credit, and nothing due', async () => {
    await run('quote-same', async (context) => {
      const bookingId = await samsSeat(context)
      expect(dataOf(await quoteMove(bookingId, ID.laterPublicSession))).toMatchObject({
        to: { startsAt: '2026-11-20T10:00:00+00:00', band: 'Core' },
        storeCreditBack: '0.00',
        pay: { amountDue: '0.00', toPay: '0.00', cardNeeded: false },
      })
    })
    await run('quote-cheaper', async (context) => {
      const bookingId = await samsPeakSeat(context)
      expect(dataOf(await quoteMove(bookingId, ID.session))).toMatchObject({ storeCreditBack: '5.50', credit: null, pay: { amountDue: '0.00', toPay: '0.00', cardNeeded: false } })
    })
  })

  it.each<[string, string, (() => Promise<unknown>) | null, BookingMoveCredit['outcome'], string]>([
    ['covers the new session', ID.laterPublicSession, null, 'kept', '0.00'],
    ['not used at Peak', ID.peakSession, null, 'given_back', '21.68'],
    ['last day before it', ID.laterPublicSession, () => lastDayIs('2026-11-15')(db), 'given_back', '20.00'],
    ['membership ended', ID.laterPublicSession, membershipEnds, 'lost', '20.00'],
    ['ended and rejoined', ID.laterPublicSession, rejoins, 'current_membership', '0.00'],
  ])('a member’s credit (Q34, Q54): %s', async (name, session, change, outcome, due) => {
    await run(`quote-credit-${outcome}`, async (context) => {
      const bookingId = await mosSeat(context)
      await change?.()
      expect(dataOf(await quoteMove(bookingId, session, ON_A_CARD, { as: MO })), name).toMatchObject({ credit: { kind: 'session', outcome }, storeCreditBack: '0.00', pay: { amountDue: due } })
    })
  })

  it.each<[string, string, string | null, BookingMoveCredit['outcome'], string]>([
    ['covers the new session', ID.laterPublicSession, null, 'kept', '0.00'],
    ['not used at Peak', ID.peakSession, null, 'given_back', '25.50'],
    ['ends before it', ID.laterPublicSession, '2026-11-15', 'given_back', '20.00'],
    ['has ended', ID.laterPublicSession, '2026-11-09', 'lost', '20.00'],
  ])('a session pass: %s', async (name, session, expires, outcome, due) => {
    await run(`quote-pass-${outcome}`, async (context) => {
      const bookingId = await samsPassSeat(context)
      if (expires) await db.query('UPDATE customer_session_passes SET expiry_date = $1::date WHERE id = $2::uuid', [expires, ID.ownedCorePass])
      expect(dataOf(await quoteMove(bookingId, session)), name).toMatchObject({ credit: { kind: 'pass', outcome }, pay: { amountDue: due } })
    })
  })
})

describe('moving (W92m; WQ240)', () => {
  it('dearer on a card: the new places held while it is paid for, then moved, on an online order for the difference', async () => {
    await run('card', async (context) => {
      const bookingId = await samsTwo(context)
      const answer = await moves(bookingId, ID.peakSession)
      const payment = paymentOf(answer)
      expect(dataOf(answer)).toEqual({ bookingId, payment: { pendingId: payment.pendingId, paymentIntentId: payment.paymentIntentId, clientSecret: expect.any(String), amount: '11.00', savedCard: false } })
      // Both sessions' places are held, so neither can be sold twice, and nobody is told anything yet.
      expect([await placesTaken(), await outbox(), sends.asked]).toEqual([{ core: 2, peak: 2, later: 0 }, [], []])
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId))).toEqual({ pendingId: payment.pendingId, status: 'paid' })
      expect(await bookingOf(bookingId)).toEqual({ session: ID.peakSession, status: 'confirmed', paid: '51.00', source: 'paid', period: null, pass: null, timed: true, band: 'Peak' })
      expect([await seatsOf(bookingId), await placesTaken()]).toEqual([[{ price: '25.50', by: 'paid' }, { price: '25.50', by: 'paid' }], { core: 0, peak: 2, later: 0 }])
      expect(await moveOrders(bookingId)).toMatchObject([{ source: 'online', method: 'card', total: '11.00' }])
    })
  })

  it('dearer on the saved card: the payment names it, and nothing is taken until the browser confirms it', async () => {
    await run('saved-card', async (context) => {
      const bookingId = await samsSeat(context)
      const taken = context.stripe.netPence
      const payment = paymentOf(await moves(bookingId, ID.peakSession, { way: 'saved_card' }))
      expect(payment).toMatchObject({ amount: '5.50', savedCard: true })
      expect((await context.stripe.paymentIntents.retrieve(payment.paymentIntentId)).payment_method).toBe('pm_seed')
      expect(context.stripe.netPence).toBe(taken)
    })
  })

  it.each<[string, BookingChangePayAsk, string, string]>([
    ['store credit', { storeCredit: '5.50', giftCard: null }, '24.50', '40.00'],
    ['a gift card', { storeCredit: null, giftCard: 'SEEDCARD' }, '30.00', '34.50'],
    ['both', { storeCredit: '2.00', giftCard: 'seedcard ' }, '28.00', '36.50'],
  ])('dearer on %s: moved in the press, with no order and nothing asked of Stripe', async (name, pay, balance, left) => {
    await run(`no-card-${name}`, async (context) => {
      const bookingId = await samsSeat(context)
      const asked = context.stripe.calls.length
      expect(dataOf(await moves(bookingId, ID.peakSession, { pay }))).toEqual({ bookingId, payment: null })
      expect(await bookingOf(bookingId)).toMatchObject({ session: ID.peakSession, paid: '25.50', timed: true })
      expect([await balanceOf(ID.customer), await giftCardLeft(), await placesTaken()]).toEqual([balance, left, { core: 0, peak: 1, later: 0 }])
      expect([await moveOrders(bookingId), context.stripe.calls.length]).toEqual([[], asked])
    })
  })

  it('dearer on store credit, a gift card and a card together', async () => {
    await run('three-ways', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query("UPDATE gift_cards SET remaining_balance = '2.00' WHERE id = $1::uuid", [ID.giftCard])
      const payment = await pays(context, await moves(bookingId, ID.peakSession, { pay: { storeCredit: '3.00', giftCard: 'SEEDCARD' } }))
      expect([payment.amount, await balanceOf(ID.customer), await giftCardLeft()]).toEqual(['6.00', '27.00', '0.00'])
      expect([(await bookingOf(bookingId))?.paid, (await moveOrders(bookingId))[0]?.total]).toEqual(['51.00', '6.00'])
    })
  })

  it('the same price: moved in the press, with nothing taken or given back', async () => {
    await run('same-price', async (context) => {
      const bookingId = await samsTwo(context)
      const asked = context.stripe.calls.length
      expect(dataOf(await moves(bookingId, ID.laterPublicSession))).toEqual({ bookingId, payment: null })
      expect(await bookingOf(bookingId)).toMatchObject({ session: ID.laterPublicSession, paid: '40.00', timed: true, band: 'Core' })
      expect([await placesTaken(), await balanceOf(ID.customer), context.stripe.calls.length]).toEqual([{ core: 0, peak: 0, later: 2 }, '30.00', asked])
    })
  })

  it('cheaper: the difference goes to store credit, and never to the card that paid (L-A5)', async () => {
    await run('cheaper', async (context) => {
      const bookingId = await samsPeakSeat(context)
      const asked = context.stripe.calls.length
      expect(dataOf(await moves(bookingId, ID.session))).toEqual({ bookingId, payment: null })
      expect([await bookingOf(bookingId), await balanceOf(ID.customer), context.stripe.refundsSent, context.stripe.calls.length]).toMatchObject([{ session: ID.session, paid: '20.00', timed: true }, '35.50', [], asked])
      expect(await placesTaken()).toEqual({ core: 1, peak: 0, later: 0 })
    })
  })

  it('a member’s credit stays on the booking while it covers the new session, and is theirs again when it doesn’t', async () => {
    await run('credit-kept', async (context) => {
      const bookingId = await mosSeat(context)
      expect(dataOf(await moves(bookingId, ID.laterPublicSession, { as: MO })).payment).toBeNull()
      expect([await bookingOf(bookingId), await creditsUsed(ID.creditPeriod)]).toMatchObject([{ session: ID.laterPublicSession, paid: '0.00', source: 'membership_credit', period: ID.creditPeriod }, 1])
    })
    await run('credit-given-back', async (context) => {
      const bookingId = await mosSeat(context)
      const answer = await moves(bookingId, ID.peakSession, { as: MO })
      expect(paymentOf(answer).amount).toBe('21.68')
      // Held until the payment lands, so it can't be spent on another booking meanwhile (W37a).
      expect(await creditsUsed(ID.creditPeriod)).toBe(1)
      await pays(context, answer, MO)
      expect([await bookingOf(bookingId), await creditsUsed(ID.creditPeriod)]).toMatchObject([{ session: ID.peakSession, paid: '21.68', source: 'paid', period: null }, 0])
    })
    await run('credit-of-the-current-membership', async (context) => {
      const bookingId = await mosSeat(context)
      await rejoins()
      expect(dataOf(await moves(bookingId, ID.laterPublicSession, { as: MO })).payment).toBeNull()
      expect([await bookingOf(bookingId), await creditsUsed(ID.creditPeriod), await creditsUsed(REJOINED.period)]).toMatchObject([{ source: 'membership_credit', period: REJOINED.period }, 0, 1])
    })
  })

  it('a pass’s session stays on the booking while it covers the new session, and goes back to the pass when it doesn’t', async () => {
    await run('pass', async (context) => {
      const bookingId = await samsPassSeat(context)
      expect(await passLeft()).toBe(2)
      expect(dataOf(await moves(bookingId, ID.laterPublicSession)).payment).toBeNull()
      expect([await bookingOf(bookingId), await passLeft()]).toMatchObject([{ session: ID.laterPublicSession, source: 'session_pass_credit', pass: ID.ownedCorePass }, 2])
      const answer = await moves(bookingId, ID.peakSession, { pay: { storeCredit: '20.00', giftCard: null } })
      expect([paymentOf(answer).amount, await passLeft()]).toEqual(['5.50', 2])
      await pays(context, answer)
      expect([await bookingOf(bookingId), await passLeft()]).toMatchObject([{ session: ID.peakSession, paid: '25.50', source: 'paid', pass: null }, 3])
    })
  })

  it('refused by the card: the booking, its places, its credit and their money as they were, and nobody emailed', async () => {
    await run('declined', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query('UPDATE customers SET store_credit_balance = 10 WHERE id = $1::uuid', [ID.member])
      const state = async () => [await bookingOf(bookingId), await seatsOf(bookingId), await placesTaken(), await balanceOf(ID.member), await giftCardLeft(), await creditsUsed(ID.creditPeriod), await outbox(), await moveOrders(bookingId)]
      const before = await state()
      const payment = paymentOf(await moves(bookingId, ID.peakSession, { as: MO, pay: { storeCredit: '10.00', giftCard: null } }))
      expect([payment.amount, await balanceOf(ID.member)]).toEqual(['11.68', '0.00'])
      context.stripe.declineCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId, MO))).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      expect([await state(), sends.asked]).toEqual([before, []])
    })
  })

  it('never what it costs now, or gives back, when that isn’t what they were shown (Q18)', async () => {
    const peakIs = (price: number) => db.query('UPDATE session_bands SET price = $1::numeric WHERE id = $2::uuid', [price, ID.peakBand])
    const coreIs = (price: number) => db.query('UPDATE session_bands SET price = $1::numeric WHERE id = $2::uuid', [price, ID.band])
    const changed = (reason: string) => conflict(reason, WORDS.amountChanged)
    await run('price-changed', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const dearer = asQuoted(ID.peakSession, dataOf(await quoteMove(bookingId, ID.peakSession)))
      await peakIs(26)
      await refusedWith(stripe, () => sendMove(bookingId, dearer), changed('amount_changed'))
      await peakIs(25)
      await refusedWith(stripe, () => sendMove(bookingId, dearer), changed('amount_changed'))
      // Cheaper than the one it is on now: they were to pay, and would be given money back instead.
      await peakIs(18)
      await refusedWith(stripe, () => sendMove(bookingId, dearer), changed('refund_changed'))
      // Quoted at nothing, and no card chosen: told the price has changed, not to choose how to pay.
      const same = asQuoted(ID.laterPublicSession, dataOf(await quoteMove(bookingId, ID.laterPublicSession)))
      await coreIs(22)
      await refusedWith(stripe, () => sendMove(bookingId, same), changed('amount_changed'))
    })
    await run('back-changed', async (context) => {
      const { stripe } = context
      const bookingId = await samsPeakSeat(context)
      const cheaper = asQuoted(ID.session, dataOf(await quoteMove(bookingId, ID.session)))
      await coreIs(21)
      await refusedWith(stripe, () => sendMove(bookingId, cheaper), changed('refund_changed'))
      await coreIs(25.5)
      await refusedWith(stripe, () => sendMove(bookingId, cheaper), changed('amount_changed'))
      await coreIs(20)
      // Money they can't have been shown: none of it can be read as anything else.
      for (const storeCreditBack of ['five', '-5.50', '']) await refusedWith(stripe, () => sendMove(bookingId, { ...cheaper, storeCreditBack }), changed('amount_changed'))
      await refusedWith(stripe, () => sendMove(bookingId, { ...cheaper, pay: onACardFor('5.50') }), changed('amount_changed'))
    })
  })

  it('what becomes of their credit is what they were shown, or the move is refused', async () => {
    const changed = conflict('credit_changed', WORDS.moveCreditChanged)
    await run('credit-changed', async (context) => {
      const { stripe } = context
      const bookingId = await mosSeat(context)
      const kept = asQuoted(ID.laterPublicSession, dataOf(await quoteMove(bookingId, ID.laterPublicSession, ON_A_CARD, { as: MO })))
      // Their last day is now before it: the credit wouldn't cover it, and the place would be £20.
      await lastDayIs('2026-11-15')(db)
      await refusedWith(stripe, () => sendMove(bookingId, kept, { as: MO }), changed)
      const givenBack = asQuoted(ID.laterPublicSession, dataOf(await quoteMove(bookingId, ID.laterPublicSession, ON_A_CARD, { as: MO })))
      // Told they would have it to use again: their membership has ended since, at the same price.
      await membershipEnds()
      await refusedWith(stripe, () => sendMove(bookingId, givenBack, { as: MO }), changed)
      await refusedWith(stripe, () => sendMove(bookingId, { ...givenBack, credit: null }, { as: MO }), changed)
      await refusedWith(stripe, () => sendMove(bookingId, { ...givenBack, credit: { kind: 'pass', outcome: 'lost' } }, { as: MO }), changed)
    })
    await run('no-credit-claimed', async (context) => {
      const bookingId = await samsSeat(context)
      await refusedWith(context.stripe, () => sendMove(bookingId, { ...TO_PEAK, credit: { kind: 'session', outcome: 'kept' } }), changed)
    })
  })

  it('a balance or a gift card spent since the quote, or no way to pay chosen, is refused with nothing taken', async () => {
    await run('money-changed', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const paying = async (pay: BookingChangePayAsk) => asQuoted(ID.peakSession, dataOf(await quoteMove(bookingId, ID.peakSession, pay)))
      const onCredit = await paying({ storeCredit: '5.50', giftCard: null })
      await db.query('UPDATE customers SET store_credit_balance = 4 WHERE id = $1::uuid', [ID.customer])
      await refusedWith(stripe, () => sendMove(bookingId, onCredit), conflict('store_credit_insufficient_or_invalid', WORDS.storeCreditChanged))
      const onAGiftCard = await paying({ storeCredit: null, giftCard: 'SEEDCARD' })
      await db.query("UPDATE gift_cards SET remaining_balance = '2.00' WHERE id = $1::uuid", [ID.giftCard])
      await refusedWith(stripe, () => sendMove(bookingId, onAGiftCard), conflict('gift_card_insufficient_or_invalid', WORDS.giftCardChanged))
      await refusedWith(stripe, () => sendMove(bookingId, { ...TO_PEAK, pay: { ...TO_PEAK.pay, payWith: null } }), { code: 'VALIDATION', reason: 'payment_method_required', message: WORDS.choosePayment })
      await db.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1::uuid', [ID.customer])
      await refusedWith(stripe, () => sendMove(bookingId, { ...TO_PEAK, pay: { ...TO_PEAK.pay, payWith: 'saved_card' } }), conflict('no_saved_card', WORDS.noSavedCard))
    })
  })
})

describe('when a booking can be moved online (L-A3, L-A4, L-A19)', () => {
  it('until exactly 24 hours before the session it is on now: a second later it is neither quoted nor moved', async () => {
    await run('cut-off', async (context) => {
      const bookingId = await samsSeat(context)
      at('2026-11-11T10:00:00Z')
      expect(dataOf(await quoteMove(bookingId, ID.peakSession)).pay.amountDue).toBe('5.50')
      at('2026-11-11T10:00:01Z')
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.moveTooLate))
      // Started: the same words.
      at('2026-11-12T10:30:00Z')
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.moveTooLate))
    })
    await run('cut-off-pressed', async (context) => {
      const bookingId = await samsSeat(context)
      at('2026-11-11T10:00:00Z')
      expect(dataOf(await moves(bookingId, ID.laterPublicSession)).payment).toBeNull()
      // The hours are counted from the session it is on now: 20 Nov, not the one it was booked for.
      at('2026-11-12T12:00:00Z')
      expect(dataOf(await moves(bookingId, ID.peakSession, { pay: { storeCredit: '5.50', giftCard: null } })).payment).toBeNull()
      at('2026-11-13T18:00:01Z')
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.moveTooLate), ID.laterPublicSession)
    })
  })

  it.each([
    ['cancelled', "UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1::uuid", 'booking_cancelled', WORDS.moveCancelled],
    ['checked in', 'UPDATE bookings SET checked_in_at = now() WHERE id = $1::uuid', 'checked_in', WORDS.checkedIn],
    ['still to be paid for', "UPDATE bookings SET status = 'payment_needed', payment_due_by = now() + interval '1 day' WHERE id = $1::uuid", 'payment_needed', WORDS.paymentNeeded],
    ['held by an unpaid order', "UPDATE bookings SET status = 'pending' WHERE id = $1::uuid", 'booking_pending', WORDS.paymentOpen],
    ['finished', "UPDATE bookings SET status = 'completed' WHERE id = $1::uuid", 'taken_place', WORDS.takenPlace],
    ['a no-show', "UPDATE bookings SET status = 'no-show' WHERE id = $1::uuid", 'taken_place', WORDS.takenPlace],
  ])('never a booking that is %s', async (name, change, reason, words) => {
    await run(`refused-${name}`, async (context) => {
      const bookingId = await samsSeat(context)
      await db.query(change, [bookingId])
      await bothRefuse(context, bookingId, conflict(reason, words))
    })
  })

  it('never while a payment on it is being taken: said so before anything else, the session it has moved to included (the W92k review’s item 7)', async () => {
    await run('payment-open', async (context) => {
      const bookingId = await samsSeat(context)
      const first = paymentOf(await moves(bookingId, ID.peakSession))
      const waiting = conflict('website_payment_open', WORDS.paymentOpen)
      // The booking reads as on Peak already, held: the old answer was "Pick a different session".
      await bothRefuse(context, bookingId, waiting, ID.peakSession)
      await bothRefuse(context, bookingId, waiting, ID.laterPublicSession)
      at('2026-11-14T17:00:00Z')
      await bothRefuse(context, bookingId, waiting)
      context.stripe.declineCardPayment(first.paymentIntentId)
      expect(dataOf(await finishPayment(first.pendingId)).status).toBe('not_paid')
    })
    await run('add-ons-open', async (context) => {
      const bookingId = await samsSeat(context)
      const addOns = { addOns: [{ addOn: TOWEL, quantity: 1 }], credits: 0, pay: onACardFor('5.00') }
      paymentOf(await post<BookingChangeOutput>(addOnsRoute, `/api/v1/customer/bookings/${bookingId}/addons`, { bookingId }, addOns, { key: crypto.randomUUID() }))
      await bothRefuse(context, bookingId, conflict('website_payment_open', WORDS.paymentOpen))
    })
  })

  it('never while a refund on it is being checked', async () => {
    await run('refund-open', async (context) => {
      const bookingId = await samsSeat(context)
      // A Worker refund claim with no finished row: a card refund on this booking still being checked.
      await db.query(
        `INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, request_id, details)
         VALUES (now(), 'staff', NULL, 'booking.refund_claimed', 'booking', $1::text, 'r', '{"worker": true}'::jsonb)`,
        [bookingId]
      )
      await bothRefuse(context, bookingId, conflict('refund_open', WORDS.refundOpen))
      // Its id typed in capitals is the same booking: the claim is found by it.
      await bothRefuse(context, bookingId.toUpperCase(), conflict('refund_open', WORDS.refundOpen))
    })
  })
})

describe('where it can be moved to (L-A19): any public session the website sells', () => {
  it('a private booking never, and never to a private session', async () => {
    await run('private', async (context) => {
      const bookingId = await samsPrivate(context)
      await bothRefuse(context, bookingId, conflict('private_booking', WORDS.movePrivate), ID.laterPublicSession)
    })
    await run('to-private', async (context) => {
      const bookingId = await samsSeat(context)
      await bothRefuse(context, bookingId, conflict('booking_type_mismatch', WORDS.movePublicOnly), ID.privateSession)
    })
  })

  it('never the session it is on, nor one that was never there', async () => {
    await run('same-session', async (context) => {
      const bookingId = await samsSeat(context)
      await bothRefuse(context, bookingId, conflict('same_session', WORDS.moveSameSession), ID.session)
      await bothRefuse(context, bookingId, { code: 'NOT_FOUND', reason: 'session_not_found', message: WORDS.moveSessionGone }, crypto.randomUUID())
      const another = await sessionAt('2026-11-20 13:00:00', '2026-11-20 14:00:00')
      await moves(bookingId, another)
      await bothRefuse(context, bookingId, conflict('same_session', WORDS.moveSameSession), another.toUpperCase())
    })
  })

  it.each<[string, string, string, string]>([
    ['blocked', "UPDATE sessions SET status = 'blocked' WHERE id = $1::uuid", 'online_unavailable', WORDS.moveSessionGone],
    ['of a service off sale', 'UPDATE service_types SET active = false WHERE id = (SELECT service_type_id FROM sessions WHERE id = $1::uuid)', 'online_unavailable', WORDS.moveSessionGone],
    ['with no price', 'UPDATE sessions SET band_id = NULL WHERE id = $1::uuid', 'online_unavailable', WORDS.moveSessionGone],
    ['past the timetable', "UPDATE sessions SET start_time = '2027-03-16 10:00:00+00', end_time = '2027-03-16 11:00:00+00' WHERE id = $1::uuid", 'online_unavailable', WORDS.moveSessionGone],
    ['full', 'UPDATE sessions SET total_booked = 10 WHERE id = $1::uuid', 'online_full', WORDS.moveSessionFull],
    ['with one space', 'UPDATE sessions SET total_booked = 9 WHERE id = $1::uuid', 'online_too_many', WORDS.moveSessionFull],
  ])('never to a session %s', async (name, change, reason, words) => {
    await run(`to-${name}`, async (context) => {
      const bookingId = await samsTwo(context)
      await db.query(change, [ID.peakSession])
      await bothRefuse(context, bookingId, conflict(reason, words))
    })
  })

  it('never to one at the same time as a booking in another service', async () => {
    await run('to-taken', async (context) => {
      const bookingId = await samsSeat(context)
      await mosColdPlunge('2026-11-14 18:30:00', '2026-11-14 19:30:00')
      await bothRefuse(context, bookingId, conflict('online_unavailable', WORDS.moveSessionGone))
    })
  })

  it('to one 31 minutes away, today; at 30 online booking has closed (WQ66)', async () => {
    await run('to-closed', async (context) => {
      const bookingId = await samsSeat(context)
      const closed = await sessionAt('2026-11-10 09:30:00', '2026-11-10 10:30:00')
      await bothRefuse(context, bookingId, conflict('online_closed', WORDS.moveSessionClosed), closed)
      const started = await sessionAt('2026-11-10 08:30:00', '2026-11-10 09:15:00')
      await bothRefuse(context, bookingId, conflict('online_closed', WORDS.moveSessionClosed), started)
      const soon = await sessionAt('2026-11-10 09:31:00', '2026-11-10 10:31:00')
      expect(dataOf(await moves(bookingId, soon)).payment).toBeNull()
      expect(await bookingOf(bookingId)).toMatchObject({ session: soon, timed: true })
      // It starts in less than 24 hours now, so it stays there.
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.moveTooLate))
    })
  })

  it('never to a day they already have a booking on (WQ116); another time on its own day is fine', async () => {
    await run('one-a-day', async (context) => {
      const bookingId = await samsSeat(context)
      await samsOtherBookingOn('2026-11-14')(db)
      await bothRefuse(context, bookingId, conflict('duplicate_day_booking', WORDS.moveOnePerDay))
      const sameDay = await sessionAt('2026-11-12 15:00:00', '2026-11-12 16:00:00')
      expect(dataOf(await moves(bookingId, sameDay)).payment).toBeNull()
      expect((await bookingOf(bookingId))?.session).toBe(sameDay)
    })
  })

  it('never a booking a discount code paid part of: its price can’t be worked out again', async () => {
    await run('promo', async (context) => {
      const bookingId = await booked(context, ID.customer, { booking: paidSeat([sam]), promoCode: PROMO.percent, ...onCard })
      await bothRefuse(context, bookingId, conflict('promo_discounted_booking', WORDS.movePromo))
      // So their page never offers it: the refusal is for a page read before this.
      expect((await readBooking(bookingId)).offers).toEqual({ pay: false, move: false, cancel: true, addOns: true, addGuest: true })
    })
  })
})

describe('a booking whose places have no price kept (made before each place’s was)', () => {
  it('never moved online: the desk moves one for nothing, whatever the new session costs', async () => {
    await run('unpriced', async (context) => {
      const bookingId = await samsSeat(context)
      await db.query('UPDATE booking_guests SET unit_price = NULL WHERE booking_id = $1::uuid', [bookingId])
      await bothRefuse(context, bookingId, conflict('places_unpriced', WORDS.fallback))
      // The quote's £0, had it been given, sent back as the page would.
      const free = { session: ID.peakSession, storeCreditBack: '0.00', credit: null, pay: { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } } }
      await refusedWith(context.stripe, () => sendMove(bookingId, free), conflict('places_unpriced', WORDS.fallback))
    })
  })
})

describe('whose booking, and the switch', () => {
  it('someone else’s booking is not found, in the words for one that doesn’t exist', async () => {
    await run('not-theirs', async (context) => {
      const bookingId = await samsSeat(context)
      const missing = { code: 'NOT_FOUND', reason: 'booking_not_found', message: WORDS.bookingNotFound }
      await bothRefuse(context, bookingId, missing, ID.peakSession, { as: MO })
      await bothRefuse(context, bookingId, missing, ID.session, { as: MO })
      await bothRefuse(context, crypto.randomUUID(), missing)
    })
  })

  it('signed out, or with a customer, a price or a place to send the money back in the body: refused before anything is read', async () => {
    await run('body', async (context) => {
      const bookingId = await samsSeat(context)
      const before = await everything()
      const asked = context.stripe.calls.length
      expect((await quoteMove(bookingId, ID.peakSession, ON_A_CARD, { as: null })).status).toBe(401)
      expect((await sendMove(bookingId, TO_PEAK, { as: null })).status).toBe(401)
      for (const extra of [{ customerId: ID.member }, { amountDue: '0.00' }, { refundMethod: 'card' }, { confirmed: true }, { session: 'peak' }, { credit: { kind: 'session', outcome: 'free' } }]) {
        expect((await sendMove(bookingId, { ...TO_PEAK, ...extra })).body.error?.code, JSON.stringify(extra)).toBe('VALIDATION')
      }
      expect([await everything(), context.stripe.calls.length]).toEqual([before, asked])
    })
  })

  it('off unless both kinds are on, named, with the press’s key left unused', async () => {
    await run('switched-off', async (context) => {
      const bookingId = await samsSeat(context)
      const key = crypto.randomUUID()
      for (const [kinds, off] of [
        ['booking_changes', ['website_flows']],
        ['website_flows', ['booking_changes']],
        ['', ['website_flows', 'booking_changes']],
      ] as const) {
        for (const answer of [await quoteMove(bookingId, ID.peakSession, ON_A_CARD, { kinds }), await sendMove(bookingId, TO_PEAK, { kinds, key })]) {
          expect(answer.body.error).toMatchObject({ code: 'ACCOUNT_PATH_OFF', message: BOOKING_PAYMENT_WORDS.switchedOff, details: { reason: 'switched_off', kinds: off } })
        }
      }
      expect(dataOf(await sendMove(bookingId, TO_PEAK, { key })).payment?.amount).toBe('5.50')
    })
  })

  it('the same press sent again is the same move, made once', async () => {
    await run('same-key', async (context) => {
      const bookingId = await samsSeat(context)
      const key = crypto.randomUUID()
      const first = await moves(bookingId, ID.peakSession, { key })
      const again = await sendMove(bookingId, TO_PEAK, { key })
      expect([again.replayed, dataOf(again)]).toEqual([true, dataOf(first)])
      await pays(context, first)
      const back = crypto.randomUUID()
      const toCore = asQuoted(ID.session, dataOf(await quoteMove(bookingId, ID.session)))
      await sendMove(bookingId, toCore, { key: back })
      expect((await sendMove(bookingId, toCore, { key: back })).replayed).toBe(true)
      expect([(await bookingOf(bookingId))?.paid, await balanceOf(ID.customer)]).toEqual(['20.00', '35.50'])
    })
  })
})

describe('limits (the W92k review’s item 2) and secrets (its item 5)', () => {
  it('each press is counted under its own name; a quote isn’t; past it a press is refused with its key unused', async () => {
    await run('press-limits', async (context) => {
      const bookingId = await samsSeat(context)
      limits.on = true
      await quoteMove(bookingId, ID.peakSession)
      expect(limits.asked).toEqual([])
      limits.refuse = (key) => key.startsWith('booking_move:')
      const key = crypto.randomUUID()
      await refusedWith(context.stripe, () => sendMove(bookingId, TO_PEAK, { key }), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: WORDS.tooManyTries })
      expect(limits.asked).toEqual(['booking_move:unknown'])
      limits.refuse = null
      expect(dataOf(await sendMove(bookingId, TO_PEAK, { key })).payment?.amount).toBe('5.50')
    })
  })

  it('a wrong gift card code counts once, in a quote or a press; past it every code is too many tries', async () => {
    await run('code-limits', async (context) => {
      const bookingId = await samsSeat(context)
      limits.on = true
      const withCode = async (code: string) => dataOf(await quoteMove(bookingId, ID.peakSession, { storeCredit: null, giftCard: code })).pay.giftCard?.problem?.reason ?? null
      expect([await withCode('SEEDCARD'), limits.asked.length, await withCode('NOPE'), limits.asked]).toEqual([null, 0, 'not_recognised', ['codes:unknown']])
      limits.refuse = (key) => key.startsWith('codes:')
      expect(await withCode('NOPE')).toBe('too_many_tries')
      const pressed = { ...TO_PEAK, pay: { ...TO_PEAK.pay, giftCard: { code: 'NOPE', amount: '1.00' }, confirmed: { amountDue: '5.50', toPay: '4.50' } } }
      await refusedWith(context.stripe, () => sendMove(bookingId, pressed), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: CODE_WORDS.too_many_tries, field: 'giftCard' })
    })
  })

  it('a press’s stored payment secret is taken out after 15 minutes', async () => {
    const { pruneClientSecrets } = await import('@/server/http/idempotency')
    await run('secrets', async (context) => {
      const bookingId = await samsSeat(context)
      paymentOf(await moves(bookingId, ID.peakSession))
      const stored = async () => (await db.query<{ secret: string | null }>("SELECT response #>> '{data,payment,clientSecret}' AS secret FROM api_idempotency WHERE endpoint LIKE '%/customer/bookings/%/move'")).map((row) => row.secret !== null)
      expect(await stored()).toEqual([true])
      vi.setSystemTime(Date.now() + 14 * 60_000)
      expect(await pruneClientSecrets(db)).toBe(0)
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect([await pruneClientSecrets(db), await stored()]).toEqual([1, [false]])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92m-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
const composed = async (key: string) => {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return composeEmail(db, row, CONFIG)
}
async function emailOf(key: string): Promise<ComposedEmail> {
  const made = await composed(key)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
/** An outbox row as the outbox sends it (its `created_at`, the calendar file's DTSTAMP). */
const rowOf = async (key: string): Promise<OutboxRow> => {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return row
}
/** W94a: what the order confirmation attaches its booking's calendar file from: the order read's facts. */
const orderCalendar = async (orderId: string | undefined, bookingId: string) =>
  (await readOrderView(db, orderId ?? '', { customerId: ID.customer })).order?.bookings.find((booking) => booking.bookingId === bookingId)?.calendar
const ICS_TYPE = 'text/calendar; charset=utf-8; method=PUBLISH'
/** An .ics file's lines as a calendar reads them: each fold (CRLF and one space) joined back. */
const unfolded = (file: string | undefined): string => (file ?? '').replace(/\r\n[ \t]/g, '')
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
/** The plain text a line at a time, blank lines left out, a no-break space read as a space. */
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
const FOOTER = ['If you have any questions, you can contact us by replying to this email.', '©2026 The Paddock Wellness Club']
/** W94a: with W94A_EMAILS_OUT=<folder> set, an email is written there (HTML and text), for the pictures at 600 and 390 px. */
function preview(name: string, email: ComposedEmail): void {
  const out = process.env.W94A_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `To: ${email.to}\nSubject: ${email.subject}\nAttachments: ${email.attachments.map((file) => file.filename).join(', ') || 'none'}\n\n${email.text}`)
  for (const file of email.attachments) writeFileSync(path.join(out, `${name}-${file.filename}`), file.content)
}

describe('the emails (the W92k review’s item 3; migration 046)', () => {
  it('paid for on a card: owed by the finish and not before, to the customer and each guest, with the payment’s order', async () => {
    await run('emails-card', async (context) => {
      const bookingId = await samsTwo(context)
      const payment = await pays(context, await moves(bookingId, ID.peakSession, { pay: { storeCredit: '3.00', giftCard: null } }))
      const [order] = await moveOrders(bookingId)
      const moved = { to: ID.peakSession, from: ID.session }
      const alexs = await guestRow(bookingId, 'Alex Guest')
      const keys = [`booking_moved:${bookingId}:${payment.pendingId}`, `guest_booking_moved:${alexs}:${payment.pendingId}`]
      expect(await outbox()).toEqual([
        { key: keys[0], kind: 'booking_moved', recipient: 'sam@example.com', order_id: order?.id, subject_id: bookingId, details: { move: { ...moved, paid: '11.00', storeCredit: '0.00', credit: null } } },
        { key: keys[1], kind: 'guest_booking_moved', recipient: 'alex@example.com', order_id: order?.id, subject_id: alexs, details: { row: 'guest', move: moved } },
      ])
      expect(sends.asked).toEqual([keys])
      const theirs = await emailOf(keys[0] as string)
      expect(theirs).toMatchObject({ to: 'sam@example.com', subject: 'Your booking has moved' })
      // W94a (WQ257): the new time's calendar file (its own test below).
      expect(theirs.attachments.map((file) => [file.filename, file.contentType])).toEqual([['sauna.ics', ICS_TYPE]])
      expect(linesOf(theirs.text)).toEqual([
        'https://paddock.test',
        'YOUR BOOKING HAS MOVED',
        'Hi Sam, your booking at the Paddock has moved to a new time.',
        'Your new time:',
        'Sauna',
        '18:00 - Saturday 14 November - 60 min',
        '2 people',
        'It was:',
        '10:00 - Thursday 12 November - 60 min',
        'What you paid:',
        '£11',
        `View your booking https://paddock.test/account/bookings/${bookingId}`,
        ...FOOTER,
      ])
      const guests = await emailOf(keys[1] as string)
      expect(guests).toMatchObject({ to: 'alex@example.com', subject: 'Your session at The Paddock has moved' })
      expect(guests.attachments.map((file) => [file.filename, file.contentType])).toEqual([['sauna.ics', ICS_TYPE]])
      expect(linesOf(guests.text)).toEqual([
        'https://paddock.test',
        'YOUR SESSION HAS MOVED',
        'Hi Alex, Sam Test has moved the booking, so your session is at a new time.',
        'Your new time:',
        'Sauna',
        '18:00 - Saturday 14 November - 60 min',
        'It was:',
        '10:00 - Thursday 12 November - 60 min',
        ...FOOTER,
      ])
      // W94a item 3 (WQ257): the session's name drawn as the order confirmation's booking card draws its title.
      for (const email of [theirs, guests]) expect(textStylesOf(email.html, 'Sauna')).toEqual([await cardTitleStyle()])
      preview('booking-moved', theirs)
      preview('guest-booking-moved', guests)
    })
  })

  it('with no card needed: owed by the press, with the order that made the booking, and what they get back', async () => {
    await run('emails-cheaper', async (context) => {
      const bookingId = await samsPeakSeat(context)
      expect(dataOf(await moves(bookingId, ID.session)).payment).toBeNull()
      const [row, ...others] = await outbox()
      expect(others).toEqual([])
      expect(row).toMatchObject({ kind: 'booking_moved', order_id: await madeBy(bookingId), details: { move: { to: ID.session, from: ID.peakSession, paid: '0.00', storeCredit: '5.50', credit: null } } })
      expect(sends.asked).toEqual([[row?.key]])
      const cheaper = await emailOf(row?.key ?? '')
      expect(textStylesOf(cheaper.html, 'Sauna')).toEqual([await cardTitleStyle()])
      preview('booking-moved-cheaper', cheaper)
      expect(linesOf(cheaper.text).slice(3, -3)).toEqual([
        'Your new time:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        '1 person',
        'It was:',
        '18:00 - Saturday 14 November - 60 min',
        'What you get back:',
        '£5.50 added to your store credit',
        'Store credit never expires and can be used on anything at checkout.',
      ])
    })
    await run('emails-same-price', async (context) => {
      const bookingId = await mosSeat(context)
      expect(dataOf(await moves(bookingId, ID.laterPublicSession, { as: MO })).payment).toBeNull()
      const [row] = await outbox()
      expect(row).toMatchObject({ recipient: 'mo@example.com', details: { move: { paid: '0.00', storeCredit: '0.00', credit: null } } })
      // Nothing paid and nothing given back: neither is said.
      expect((await emailOf(row?.key ?? '')).text).not.toMatch(/What you (paid|get back)/)
    })
  })

  // W92z2 (N-emails 1; a planted bug no test caught): the press itself writes these rows (bookings/move.ts), where the
  // desk's are marked `by: desk`. The customer's own never are: their guest is told the booker moved it.
  it('with no card needed, their own move is never marked as the desk’s: the guest is told the booker moved it', async () => {
    await run('emails-own-move-not-the-desks', async (context) => {
      const bookingId = await samsTwo(context)
      expect(dataOf(await moves(bookingId, ID.laterPublicSession)).payment).toBeNull()
      const rows = await outbox()
      expect(rows.map((row) => [row.kind, 'by' in row.details])).toEqual([
        ['booking_moved', false],
        ['guest_booking_moved', false],
      ])
      expect(linesOf((await emailOf(rows[1]?.key ?? '')).text)[2]).toBe('Hi Alex, Sam Test has moved the booking, so your session is at a new time.')
    })
  })

  it('a credit given back is said when it can be used again, and never when it can’t', async () => {
    const creditOf = async () => (await outbox())[0]?.details['move'] as { credit: unknown } | undefined
    await run('emails-credit-on-store-credit', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query('UPDATE customers SET store_credit_balance = 30 WHERE id = $1::uuid', [ID.member])
      expect(dataOf(await moves(bookingId, ID.peakSession, { as: MO, pay: { storeCredit: '21.68', giftCard: null } })).payment).toBeNull()
      expect(await creditOf()).toMatchObject({ paid: '21.68', credit: 'membership_credit' })
      expect(linesOf((await emailOf((await outbox())[0]?.key ?? '')).text)).toEqual(expect.arrayContaining(['What you paid:', '£21.68', 'What you get back:', 'Your session credit is back']))
    })
    await run('emails-credit-on-a-card', async (context) => {
      await pays(context, await moves(await mosSeat(context), ID.peakSession, { as: MO }), MO)
      expect(await creditOf()).toMatchObject({ credit: 'membership_credit' })
    })
    await run('emails-pass', async (context) => {
      await pays(context, await moves(await samsPassSeat(context), ID.peakSession))
      expect(await creditOf()).toMatchObject({ credit: 'session_pass_credit' })
    })
    await run('emails-credit-lost', async (context) => {
      const bookingId = await mosSeat(context)
      await membershipEnds()
      await pays(context, await moves(bookingId, ID.laterPublicSession, { as: MO }), MO)
      expect(await creditOf()).toMatchObject({ paid: '20.00', credit: null })
    })
    await run('emails-current-membership', async (context) => {
      const bookingId = await mosSeat(context)
      await rejoins()
      expect(dataOf(await moves(bookingId, ID.laterPublicSession, { as: MO })).payment).toBeNull()
      expect(await creditOf()).toMatchObject({ paid: '0.00', credit: null })
    })
  })

  it('who is told: never a guest with no email, nor one given the booker’s own; each move is an email of its own', async () => {
    await run('emails-who', async (context) => {
      const bookingId = await booked(context, ID.customer, { booking: paidSeat([sam, alex, { name: 'Cy Guest', email: 'cy@example.com' }, { name: 'Dee Guest', email: 'dee@example.com' }]), ...onCard })
      await db.query("UPDATE booking_guests SET guest_email = '  SAM@Example.COM ' WHERE booking_id = $1::uuid AND guest_name = 'Cy Guest'", [bookingId])
      await db.query("UPDATE booking_guests SET guest_email = NULL WHERE booking_id = $1::uuid AND guest_name = 'Dee Guest'", [bookingId])
      const told = async () => (await outbox()).map((row) => row.recipient).sort()
      await moves(bookingId, ID.laterPublicSession)
      expect(await told()).toEqual(['alex@example.com', 'sam@example.com'])
      await moves(bookingId, ID.session)
      expect(await told()).toEqual(['alex@example.com', 'alex@example.com', 'sam@example.com', 'sam@example.com'])
    })
  })

  it('W94a (WQ257): each attaches the file Add to calendar makes for the booking now: its own UID (the confirmation’s too), so a calendar moves the entry; SEQUENCE one more for each move', async () => {
    await run('emails-calendar', async (context) => {
      const bookingId = await samsTwo(context)
      // Mo's booking in the same session, never moved (made at the desk: no email owed).
      const mos = await mosSeat(context)
      const order = await madeBy(bookingId)
      const uid = `booking-${bookingId}@thepaddockwellnessclub.co.uk`
      // Before any move: the order's own facts (the confirmation attaches its file from them) and the account's, revision 0.
      expect([(await readBooking(bookingId)).calendar, await orderCalendar(order, bookingId)]).toEqual([
        { uid, title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', sequence: 0 },
        { uid, title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', sequence: 0 },
      ])
      const filesOf = async (keys: readonly string[]) => Promise.all(keys.map(async (key) => ({ key, attachments: (await emailOf(key)).attachments, stampedAt: (await rowOf(key)).created_at })))
      // W92z2 (the W92z audit's M-cal-uid): Alex's files are their own place's entry (`place-<id>`), at the booking's
      // revision; Sam's are the booking's, as before.
      const [alexs] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Alex Guest'", [bookingId])
      const uidFor = (key: string) => (key.startsWith('guest_') ? `place-${alexs?.id}@thepaddockwellnessclub.co.uk` : uid)
      const told = new Set<string>()
      const newKeys = async () => {
        const fresh = (await outbox()).map((row) => row.key).filter((key) => !told.has(key))
        for (const key of fresh) told.add(key)
        return fresh
      }

      // Moved to Saturday's Peak session on a card: the customer's email and Alex's each attach the account's file for the
      // booking as it is now, stamped when the email was owed.
      await pays(context, await moves(bookingId, ID.peakSession))
      const first = await newKeys()
      const moved = { uid, title: 'Sauna', startsAt: '2026-11-14T18:00:00+00:00', endsAt: '2026-11-14T19:00:00+00:00', sequence: 1 }
      expect([(await readBooking(bookingId)).calendar, await orderCalendar(order, bookingId)]).toEqual([moved, moved])
      expect(first.map((key) => key.split(':')[0]).sort()).toEqual(['booking_moved', 'guest_booking_moved'])
      for (const { key, attachments, stampedAt } of await filesOf(first)) {
        expect(attachments).toEqual([{ filename: 'sauna.ics', content: icsFile({ ...moved, uid: uidFor(key) }, { location: CLUB_ADDRESS, stampedAt }), contentType: ICS_TYPE }])
        // Read as a calendar reads it: a line over 75 octets (the UID, with its id) is folded (RFC 5545 3.1).
        expect(unfolded(attachments[0]?.content)).toContain(`\r\nUID:${uidFor(key)}\r\nDTSTAMP:`)
        expect(unfolded(attachments[0]?.content)).toContain('\r\nSEQUENCE:1\r\nDTSTART:20261114T180000Z\r\nDTEND:20261114T190000Z\r\n')
      }
      // W92z2 (the W92z audit's M-two-moves): those two went (the 5-minute send), so the next move's emails start from
      // this time. (Had they not gone, the move back would be told to Sam as "moved and moved back" with its money, and
      // to Alex not at all: email/move-emails.test.ts.)
      for (const key of first) await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'w92z2-test', claimed_until = NULL WHERE key = $1", [key])

      // Moved back to Thursday (cheaper, to store credit): revision 2, the same UID.
      vi.setSystemTime(Date.now() + 60_000)
      await moves(bookingId, ID.session)
      const second = await newKeys()
      expect(second).toHaveLength(2)
      const back = { uid, title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', sequence: 2 }
      expect((await readBooking(bookingId)).calendar).toEqual(back)
      // Only a booking's own moves count: Mo's, beside it, is still revision 0.
      expect((await readBooking(mos, MO)).calendar).toEqual({ ...back, uid: `booking-${mos}@thepaddockwellnessclub.co.uk`, sequence: 0 })
      for (const { key, attachments, stampedAt } of await filesOf(second)) {
        expect(attachments).toEqual([{ filename: 'sauna.ics', content: icsFile({ ...back, uid: uidFor(key) }, { location: CLUB_ADDRESS, stampedAt }), contentType: ICS_TYPE }])
        expect(unfolded(attachments[0]?.content)).toContain(`\r\nUID:${uidFor(key)}\r\n`)
        expect(unfolded(attachments[0]?.content)).toContain('\r\nSEQUENCE:2\r\nDTSTART:20261112T100000Z\r\n')
      }
      // The first move's emails, made again now (a send tried again), send nothing (that move's file would be out of date).
      expect(await Promise.all(first.map(async (key) => (await composed(key)).kind))).toEqual(['skip', 'skip'])
      // Composed once the session has started (a send tried again that late): the email, with no file, as the order
      // confirmation attaches none for a booking no longer to come.
      vi.setSystemTime(new Date('2026-11-12T10:00:01Z'))
      for (const key of second) {
        const late = await composed(key)
        expect([late.kind, late.kind === 'email' ? late.email.attachments : null]).toEqual(['email', []])
      }
    })
  })

  it('ended with nothing sent once the booking is cancelled, moved again, or the guest’s place has gone', async () => {
    await run('emails-since', async (context) => {
      const bookingId = await samsTwo(context)
      await moves(bookingId, ID.laterPublicSession)
      const [theirs, guests] = (await outbox()).map((row) => row.key)
      const why = async () => [await composed(theirs ?? ''), await composed(guests ?? '')].map((made) => (made.kind === 'skip' ? made.reason : made.kind))
      expect(await why()).toEqual(['email', 'email'])
      await moves(bookingId, ID.session)
      expect(await why()).toEqual(['moved_again', 'moved_again'])
      await moves(bookingId, ID.laterPublicSession)
      // W92z2 (the W92z audit's M-two-moves): back where the first move took it, by a third move with rows of its own:
      // the first move's rows still end with nothing sent, and the newest rows are the one email, from the time they
      // were last told (before, both went, saying the same new time twice). email/move-emails.test.ts holds the rule.
      expect(await why()).toEqual(['moved_again', 'moved_again'])
      const newest = await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE (details->'move'->>'revision')::int = 3 ORDER BY kind")
      expect(await Promise.all(newest.map(async (row) => (await composed(row.key)).kind))).toEqual(['email', 'email'])
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1::uuid", [bookingId])
      expect(await why()).toEqual(['booking_cancelled', 'booking_cancelled'])
      await db.query("DELETE FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Alex Guest'", [bookingId])
      expect(await why()).toEqual(['booking_cancelled', 'place_gone'])
    })
  })

  it('W92p item 2: a move made at the desk emails the customer and each guest too (email/desk-emails.test.ts holds the rest)', async () => {
    await run('emails-desk', async (context) => {
      const bookingId = await samsTwo(context)
      expect(await context.call('moveBooking', { bookingId, newSessionId: ID.laterPublicSession, confirmed: true, figures: { amountDue: 0 } })).toMatchObject({ moved: true })
      expect((await outbox()).map((row) => row.kind)).toEqual(['booking_moved', 'guest_booking_moved'])
      // The desk's answer carries no email keys: the staff routes send nothing now (the 5-minute schedule does).
      expect(sends.asked).toEqual([])
    })
  })

  it('before 046 is applied the booking is still moved, one paid for on a card included, and nobody is emailed', async () => {
    const { pg } = environment.database
    await run('emails-without-046', async (context) => {
      const bookingId = await samsTwo(context)
      await pg.exec(`RESET ROLE; BEGIN; ${DOWN_046} COMMIT; SET ROLE paddock_worker;`)
      try {
        await pays(context, await moves(bookingId, ID.peakSession))
        expect([(await bookingOf(bookingId))?.session, await outbox()]).toEqual([ID.peakSession, []])
        expect(dataOf(await moves(bookingId, ID.session)).payment).toBeNull()
        expect([(await bookingOf(bookingId))?.session, await outbox(), sends.asked.flat()]).toEqual([ID.session, [], []])
      } finally {
        await pg.exec(`RESET ROLE; ${SQL_046} ${KINDS_047} ${KINDS_049} ${KINDS_050} SET ROLE paddock_worker;`)
      }
    })
  })
})

describe('the booking’s page after a move, and while one is waiting (the W92k review’s item 4)', () => {
  const shown = (page: Awaited<ReturnType<typeof readBooking>>) => page.payments.map((paid) => [paid.change, paid.orderNumber === null ? null : 'order', paid.amount, paid.paidWith])

  it('says a payment is waiting and offers nothing until it settles', async () => {
    await run('page-waiting', async (context) => {
      const bookingId = await samsSeat(context)
      // The session it is on, by its own id: the page marks it "Current" when a new time is chosen.
      expect((await readBooking(bookingId)).sessionId).toBe(ID.session)
      const payment = paymentOf(await moves(bookingId, ID.peakSession))
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: true, offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false } })
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      await finishPayment(payment.pendingId)
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: false, offers: { move: true }, sessionId: ID.peakSession, startsAt: '2026-11-14T18:00:00+00:00', paid: { money: '25.50' } })
    })
  })

  it('paid for with a card in part: one payment, the whole difference, on its own order', async () => {
    await run('page-card', async (context) => {
      const bookingId = await samsTwo(context)
      await pays(context, await moves(bookingId, ID.peakSession, { pay: { storeCredit: '3.00', giftCard: null } }))
      const page = await readBooking(bookingId)
      expect(shown(page)).toEqual([[null, 'order', '40.00', ['card']], [null, 'order', '11.00', ['store_credit', 'card']]])
      expect([page.paidInAll.amount, page.paid.money, page.storeCreditBack]).toEqual(['51.00', '51.00', null])
    })
  })

  it('paid for with no card, where no order is written: still a payment, and how; what a cheaper one gave back beside it', async () => {
    await run('page-no-order', async (context) => {
      const bookingId = await samsSeat(context)
      await moves(bookingId, ID.peakSession, { pay: { storeCredit: '2.00', giftCard: 'SEEDCARD' } })
      let page = await readBooking(bookingId)
      expect(shown(page)).toEqual([[null, 'order', '20.00', ['card']], ['move', null, '5.50', ['store_credit', 'gift_card']]])
      expect(page.payments[1]).toEqual({ orderId: null, orderNumber: null, change: 'move', amount: '5.50', paidWith: ['store_credit', 'gift_card'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false })
      expect([page.paidInAll, page.paid.money, page.storeCreditBack]).toEqual([{ amount: '25.50', sessionCredits: 0, addOnCredits: 0 }, '25.50', null])
      await moves(bookingId, ID.session)
      page = await readBooking(bookingId)
      expect([page.paidInAll.amount, page.paid.money, page.storeCreditBack]).toEqual(['25.50', '20.00', '5.50'])
      // The same price: nothing was paid, so nothing is listed.
      await moves(bookingId, ID.laterPublicSession)
      expect((await readBooking(bookingId)).payments.length).toBe(2)
    })
  })

  it('one that was never paid for isn’t listed; one paid for at the desk, in cash, is', async () => {
    await run('page-not-paid', async (context) => {
      const bookingId = await samsSeat(context)
      const payment = paymentOf(await moves(bookingId, ID.peakSession, { pay: { storeCredit: '2.00', giftCard: null } }))
      context.stripe.declineCardPayment(payment.paymentIntentId)
      await finishPayment(payment.pendingId)
      expect((await readBooking(bookingId)).payments.length).toBe(1)
      await context.call('moveBooking', { bookingId, newSessionId: ID.peakSession, confirmed: true, payment: { method: 'cash', confirmedCashAmount: 5.5 }, figures: { amountDue: 5.5, toCollect: 5.5 } })
      expect(shown(await readBooking(bookingId))[1]).toEqual(['move', null, '5.50', ['cash']])
    })
  })
})

describe('given back afterwards (L-A5): what they paid, once. Online it is all store credit; the desk is never offered more on the card than the card took', () => {
  const customer = { customerId: ID.customer, authUserId: SAM, email: 'sam@example.com', loginEmail: 'sam@example.com' }
  const atTheDesk = async (bookingId: string) => {
    const { refund, parts } = await quoteCancel(db, 'cancel', bookingId, [])
    return { refund, parts }
  }
  /** Quoted and pressed as the page does; pressed again, nothing more is given. */
  const cancelsOnline = async ({ stripe }: ScenarioContext, bookingId: string) => {
    const { storeCredit, canCancel } = await quoteCustomerBookingCancel(db, bookingId, customer)
    expect(canCancel).toBe(true)
    const cancel = () => cancelCustomerBooking(db, bookingId, { confirmed: { storeCredit } }, customer, 'w92m-given-back')
    const { answer } = await cancel()
    const balance = await balanceOf(ID.customer)
    await expect(cancel()).rejects.toMatchObject({ details: { reason: 'already_cancelled' } })
    expect([await balanceOf(ID.customer), stripe.refundsSent]).toEqual([balance, []])
    return { ...answer, balance }
  }

  it.each<[string, BookingChangePayAsk, { card: number; storeCredit: number }, string]>([
    ['a card', ON_A_CARD, { card: 25.5, storeCredit: 0 }, '55.50'],
    ['store credit', { storeCredit: '5.50', giftCard: null }, { card: 20, storeCredit: 5.5 }, '50.00'],
    ['a gift card', { storeCredit: null, giftCard: 'SEEDCARD' }, { card: 20, storeCredit: 5.5 }, '55.50'],
    ['£2 of store credit and a card', { storeCredit: '2.00', giftCard: null }, { card: 23.5, storeCredit: 2 }, '53.50'],
  ])('a dearer move paid for with %s', async (name, pay, parts, balance) => {
    await run(`back-${name}`, async (context) => {
      const bookingId = await samsSeat(context)
      const answer = await moves(bookingId, ID.peakSession, { pay })
      if (dataOf(answer).payment) await pays(context, answer)
      expect(await atTheDesk(bookingId)).toEqual({ refund: 25.5, parts })
      expect(await cancelsOnline(context, bookingId)).toMatchObject({ storeCreditRefunded: 25.5, balance })
    })
  })

  it('a cheaper move, then cancelled: only what is left', async () => {
    await run('back-cheaper', async (context) => {
      const bookingId = await samsPeakSeat(context)
      await moves(bookingId, ID.session)
      expect(await atTheDesk(bookingId)).toEqual({ refund: 20, parts: { card: 20, storeCredit: 0 } })
      expect(await cancelsOnline(context, bookingId)).toMatchObject({ storeCreditRefunded: 20, balance: '55.50' })
    })
  })
})
