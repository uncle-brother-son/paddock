import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as passesRoute } from '@/app/api/v1/customer/passes/route'
import { GET as storeCreditRoute } from '@/app/api/v1/customer/store-credit/route'
import {
  customerPassesOutputSchema,
  customerPassSchema,
  customerStoreCreditKindSchema,
  customerStoreCreditMovementSchema,
  customerStoreCreditOutputSchema,
  type CustomerPassesOutput,
  type CustomerStoreCreditOutput,
} from '@/contracts'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'

// Brief W92b (the W92 account plan, 5.2 "W92b" checks; lead call L-A11; R1, R12; WQ103): the account's Passes and Store
// credit reads through their routes, as the website calls them, on the live schema. Store credit: every reason a row
// can have (refund, manual_adjustment, redemption, redemption_reversal, migrated_from_gift_card), said by what it means
// and what it points at, never by its note or who made it. The login's token is stood in for as its auth user id. The
// clock is vitest's fake Date (Tuesday 10 November 2026, 09:00), which PGlite's now() follows, so London's date is the
// 10th. Each booking has a day of its own (one booking a day).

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

const NOW = '2026-11-10T09:00:00Z'
const SAM = '44000000-0000-4000-8000-0000000092b3'
const KIT = '44000000-0000-4000-8000-0000000092b4'

// What staff hold, planted on every store credit row (L-A11, R12): its note, who made it, its balance after; and a
// moved gift card's code (only its last four is said, L12).
const STAFF_NOTE = 'W92B-STAFF-NOTE'
const STAFF_LAST_NAME = 'Staffname'
const STAFF_EMAIL = 'w92b-staff@example.com'
const BALANCE_AFTER = '77.77'
const MOVED_CODE = 'W92BMOVE7QRS'
const BIRTHDAY = '1990-01-01'
const PLANTED = [STAFF_NOTE, STAFF_LAST_NAME, STAFF_EMAIL, BALANCE_AFTER, MOVED_CODE, BIRTHDAY]

let database: TestDatabase
let db: Db
let jo = ''
let sam = ''
let kit = ''
let contrast = ''
let band = ''
let core5 = ''
let allAccess10 = ''

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get<T>(handler: unknown, path: string, as: string): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } })
  const response = await (handler as Route)(request, { params: Promise.resolve({}) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}
const passesOf = (as: string) => get<CustomerPassesOutput>(passesRoute, 'passes', as)
const storeCreditOf = (as: string) => get<CustomerStoreCreditOutput>(storeCreditRoute, 'store-credit', as)

const data = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}

/** Sam's booking on a session of its own at London wall-clock digits ("2026-10-09T10:00:00"), stored labelled UTC. */
async function booking(start: string, row: Record<string, unknown> = {}): Promise<string> {
  const startTime = `${start}Z`
  const endTime = new Date(new Date(startTime).getTime() + 3_600_000).toISOString()
  const session = await fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: startTime, end_time: endTime })
  return fixtures.booking(db, { session_id: session, customer_id: sam, party_size: 1, price_paid: '20.00', redemption_source: 'paid', start_time: startTime, end_time: endTime, ...row })
}

const order = (customer: string, at: string, row: Record<string, unknown>) =>
  insert(db, 'orders', { customer_id: customer, payment_status: 'paid', order_source: 'online', created_at: at, ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, ...row })
const numberOf = async (orderId: string) => (await db.query<{ n: string }>("SELECT 'PAD-' || order_number AS n FROM orders WHERE id = $1", [orderId]))[0]?.n

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${KIT}'); SET ROLE paddock_worker;`)
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: STAFF_LAST_NAME, email: STAFF_EMAIL })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'w92b-sam@example.com', auth_user_id: SAM, date_of_birth: BIRTHDAY })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92b-kit@example.com', auth_user_id: KIT })
  contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy', sanity_service_type_id: 'contrast-therapy' })
  band = await fixtures.band(db, { name: 'Off-Peak' })
  core5 = await fixtures.passType(db, { name: 'Core - 5 Session Pass', level: 'core', sessions_included: 5, sanity_pass_type_id: 'core-5', price: '70.00' })
  allAccess10 = await fixtures.passType(db, { name: '10 Session - All-Access', level: 'all_access', sessions_included: 10, sanity_pass_type_id: 'all-access-10', price: '160.00' })
}, 120_000)
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

describe('W92b: GET passes', () => {
  const p = {} as Record<'today' | 'soon' | 'later' | 'usedUp' | 'usedNoBooking' | 'expired' | 'pending' | 'failed' | 'kits', string>

  beforeAll(async () => {
    // Bought online and paid: five sessions, none used yet.
    const bought = await order(sam, '2026-11-01T10:00:00Z', { order_total: '70.00', payment_method: 'card' })
    const boughtLine = await line(bought, { item_type: 'session_pass', session_pass_type_id: core5, unit_price: '70.00', line_total: '70.00' })
    p.later = await fixtures.pass(db, { customer_id: sam, pass_type_id: core5, purchase_date: '2026-11-01', sessions_remaining: 5, expiry_date: '2027-05-01', order_line_item_id: boughtLine })
    p.soon = await fixtures.pass(db, { customer_id: sam, pass_type_id: allAccess10, purchase_date: '2026-10-01', sessions_remaining: 3, expiry_date: '2026-12-01' })
    // Its last day is today, London's date: still to use.
    p.today = await fixtures.pass(db, { customer_id: sam, pass_type_id: allAccess10, purchase_date: '2025-11-10', sessions_remaining: 1, expiry_date: '2026-11-10' })
    // Used up: its last session booked at 00:30 on 1 October, London time (23:30 UTC on 30 September).
    p.usedUp = await fixtures.pass(db, { customer_id: sam, pass_type_id: core5, purchase_date: '2026-09-01', sessions_remaining: 0, expiry_date: '2027-09-01' })
    await booking('2026-09-21T10:00:00', { redeemed_session_pass_id: p.usedUp, redemption_source: 'session_pass_credit', created_at: '2026-09-20T10:00:00Z' })
    await booking('2026-10-02T10:00:00', { redeemed_session_pass_id: p.usedUp, redemption_source: 'session_pass_credit', created_at: '2026-09-30T23:30:00Z' })
    // Used up with no booking naming it (older data): the day the pass last changed.
    p.usedNoBooking = await fixtures.pass(db, { customer_id: sam, pass_type_id: core5, purchase_date: '2026-08-01', sessions_remaining: 0, expiry_date: '2027-08-01', updated_at: '2026-08-15T10:00:00Z' })
    // Expired yesterday with two left.
    p.expired = await fixtures.pass(db, { customer_id: sam, pass_type_id: core5, purchase_date: '2025-10-01', sessions_remaining: 2, expiry_date: '2026-11-09' })
    // Sold by a checkout still being paid, and by one whose payment failed (WQ103); and Kit's.
    for (const status of ['pending', 'failed'] as const) {
      const checkout = await order(sam, '2026-11-09T10:00:00Z', { order_total: '70.00', payment_status: status })
      const checkoutLine = await line(checkout, { item_type: 'session_pass', session_pass_type_id: core5, unit_price: '70.00', line_total: '70.00' })
      p[status] = await fixtures.pass(db, { customer_id: sam, pass_type_id: core5, purchase_date: '2026-11-09', sessions_remaining: 5, expiry_date: '2027-05-09', order_line_item_id: checkoutLine })
    }
    p.kits = await fixtures.pass(db, { customer_id: kit, pass_type_id: core5, purchase_date: '2026-10-01', sessions_remaining: 5, expiry_date: '2027-10-01' })
  })

  it('every pass: the ones still to use first, soonest to expire first; then the used up and the expired, newest bought first; never one an unpaid checkout sold; nobody else\'s', async () => {
    const list = data(await passesOf(SAM))
    expect(list.passes.map((pass) => pass.passId)).toEqual([p.today, p.soon, p.later, p.usedUp, p.usedNoBooking, p.expired])
    expect(list.passes.map((pass) => pass.state)).toEqual(['active', 'active', 'active', 'used', 'used', 'expired'])
    expect(data(await passesOf(KIT)).passes.map((pass) => pass.passId)).toEqual([p.kits])
    expect(customerPassesOutputSchema.safeParse(list).success).toBe(true)
  })

  it('a pass: its name and level, bought, expires, sessions left of total, and the London day it was used up', async () => {
    const list = data(await passesOf(SAM))
    const pass = (id: string) => list.passes.find((one) => one.passId === id)
    expect(pass(p.soon)).toEqual({
      passId: p.soon,
      name: '10 Session - All-Access',
      level: 'all_access',
      boughtOn: '2026-10-01',
      expiresOn: '2026-12-01',
      sessions: 10,
      sessionsLeft: 3,
      usedUpOn: null,
      state: 'active',
    })
    expect(pass(p.later)).toMatchObject({ name: 'Core - 5 Session Pass', level: 'core', boughtOn: '2026-11-01', expiresOn: '2027-05-01', sessions: 5, sessionsLeft: 5, usedUpOn: null })
    // Its last session booked at 23:30 UTC on 30 September: 1 October in London.
    expect(pass(p.usedUp)).toMatchObject({ sessionsLeft: 0, usedUpOn: '2026-10-01', state: 'used' })
    expect(pass(p.usedNoBooking)).toMatchObject({ sessionsLeft: 0, usedUpOn: '2026-08-15', state: 'used' })
    expect(pass(p.expired)).toMatchObject({ sessionsLeft: 2, usedUpOn: null, state: 'expired', expiresOn: '2026-11-09' })
  })

  it('WQ103: the checkout paid, its pass is listed', async () => {
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id IN (SELECT l.order_id FROM order_line_items l JOIN customer_session_passes s ON s.order_line_item_id = l.id WHERE s.id = $1)", [p.pending])
    try {
      expect(data(await passesOf(SAM)).passes.map((pass) => pass.passId)).toContain(p.pending)
    } finally {
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id IN (SELECT l.order_id FROM order_line_items l JOIN customer_session_passes s ON s.order_line_item_id = l.id WHERE s.id = $1)", [p.pending])
    }
  })

  it('L-A1: a pass says only what the contract names (no staff field, no order or payment)', async () => {
    expect(Object.keys(customerPassSchema.shape)).toEqual(['passId', 'name', 'level', 'boughtOn', 'expiresOn', 'sessions', 'sessionsLeft', 'usedUpOn', 'state'])
    const text = JSON.stringify(data(await passesOf(SAM)))
    for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
  })
})

describe('W92b: GET store-credit (L-A11)', () => {
  let paidOrder = ''
  let refundOrder = ''
  let pendingOrder = ''

  /** One of Sam's store credit rows, its note, staff and balance after planted (never said). */
  const movement = (at: string, amount: string, reason: string, row: Record<string, unknown> = {}) =>
    insert(db, 'store_credit_transactions', { customer_id: sam, amount, balance_after: BALANCE_AFTER, reason, created_at: at, staff_id: jo, note: STAFF_NOTE, ...row })

  beforeAll(async () => {
    await db.query("UPDATE customers SET store_credit_balance = '61.00' WHERE id = $1", [sam])
    await db.query("UPDATE customers SET store_credit_balance = '9.00' WHERE id = $1", [kit])
    paidOrder = await order(sam, '2026-10-04T09:00:00Z', { order_total: '25.00', payment_method: 'card' })
    refundOrder = await order(sam, '2026-09-20T09:00:00Z', { order_total: '15.00', payment_status: 'partially_refunded', payment_method: 'card' })
    pendingOrder = await order(sam, '2026-10-13T09:00:00Z', { order_total: '20.00', payment_status: 'pending' })
    const failedOrder = await order(sam, '2026-10-14T09:00:00Z', { order_total: '20.00', payment_status: 'failed' })
    const atTheDesk = await booking('2026-10-06T10:00:00')
    const cancelled = await booking('2026-10-09T10:00:00', { status: 'cancelled', cancelled_at: '2026-10-07T09:00:00Z' })
    const guestRemoved = await booking('2026-10-20T10:00:00')
    const movedThenCancelled = await booking('2026-10-22T10:00:00', { status: 'cancelled', cancelled_at: '2026-10-10T08:00:00Z' })
    const returned = await booking('2026-11-20T10:00:00')
    const winter = await fixtures.event(db, { name: 'Winter Ritual', starts_at: '2026-12-12T18:00:00Z', ends_at: '2026-12-12T20:00:00Z', refund_cutoff_at: null, active: false })
    const eventBooking = await insert(db, 'event_bookings', { event_id: winter, customer_id: sam, places: 0, status: 'cancelled', price_paid: '40.00', cancelled_at: '2026-10-10T09:00:00Z' })
    const movedCard = await insert(db, 'gift_cards', { code: MOVED_CODE, type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '0.00', expiry_date: '2027-10-01', purchaser_id: kit })

    // 00:30 on 1 October in London (23:30 UTC on 30 September): staff added £10.
    await movement('2026-09-30T23:30:00Z', '10.00', 'manual_adjustment')
    await movement('2026-10-02T09:00:00Z', '-2.00', 'manual_adjustment')
    await movement('2026-10-03T09:00:00Z', '25.00', 'migrated_from_gift_card', { gift_card_id: movedCard })
    await movement('2026-10-04T09:00:00Z', '-5.00', 'redemption', { order_id: paidOrder })
    // Used at the Paddock on a booking (Settle writes no order of its own for store credit, Q36).
    await movement('2026-10-05T09:00:00Z', '-3.00', 'redemption', { booking_id: atTheDesk })
    await movement('2026-10-06T09:00:00Z', '4.00', 'refund', { order_id: refundOrder })
    // The cancel's own refund, written in its transaction (at the cancel's moment).
    await movement('2026-10-07T09:00:00Z', '20.00', 'refund', { booking_id: cancelled })
    // A guest taken off a booking that stands; and a cheaper move's refund on a booking cancelled the next day.
    await movement('2026-10-08T09:00:00Z', '20.00', 'refund', { booking_id: guestRemoved })
    await movement('2026-10-09T09:00:00Z', '15.00', 'refund', { booking_id: movedThenCancelled })
    await movement('2026-10-10T09:00:00Z', '40.00', 'refund', { event_booking_id: eventBooking })
    // Given back because the reader payment it went towards was cancelled (reader-flow.ts: the booking, no order).
    await movement('2026-10-11T09:00:00Z', '6.00', 'redemption_reversal', { booking_id: returned })
    // Taken back from a payment that came back (a negative reversal): spent, as the refund figures count it.
    await movement('2026-10-12T09:00:00Z', '-4.00', 'redemption_reversal', { order_id: paidOrder })
    // On checkouts still being paid, or whose payment failed (WQ103): neither the hold nor its return is listed.
    await movement('2026-10-13T09:00:00Z', '-7.00', 'redemption', { order_id: pendingOrder })
    await movement('2026-10-14T09:00:00Z', '-8.00', 'redemption', { order_id: failedOrder })
    await movement('2026-10-14T09:05:00Z', '8.00', 'redemption_reversal', { order_id: failedOrder })
    await insert(db, 'store_credit_transactions', { customer_id: kit, amount: '9.00', balance_after: '9.00', reason: 'manual_adjustment', created_at: '2026-10-15T09:00:00Z' })
  })

  it('the balance now, and every movement newest first in what it means (L-A11): used, refunds, cancels, the club\'s changes, given back, a gift card moved', async () => {
    const credit = data(await storeCreditOf(SAM))
    expect(credit.balance).toBe('61.00')
    const session = (on: string) => ({ kind: 'session' as const, name: 'Contrast Therapy', on })
    expect(credit.movements).toEqual([
      { on: '2026-10-12', amount: '-4.00', kind: 'used', orderNumber: await numberOf(paidOrder), booking: null, giftCardLast4: null },
      { on: '2026-10-11', amount: '6.00', kind: 'returned', orderNumber: null, booking: session('2026-11-20'), giftCardLast4: null },
      { on: '2026-10-10', amount: '40.00', kind: 'event_booking_cancelled', orderNumber: null, booking: { kind: 'event', name: 'Winter Ritual', on: '2026-12-12' }, giftCardLast4: null },
      { on: '2026-10-09', amount: '15.00', kind: 'refund', orderNumber: null, booking: session('2026-10-22'), giftCardLast4: null },
      { on: '2026-10-08', amount: '20.00', kind: 'refund', orderNumber: null, booking: session('2026-10-20'), giftCardLast4: null },
      { on: '2026-10-07', amount: '20.00', kind: 'booking_cancelled', orderNumber: null, booking: session('2026-10-09'), giftCardLast4: null },
      { on: '2026-10-06', amount: '4.00', kind: 'refund', orderNumber: await numberOf(refundOrder), booking: null, giftCardLast4: null },
      { on: '2026-10-05', amount: '-3.00', kind: 'used', orderNumber: null, booking: session('2026-10-06'), giftCardLast4: null },
      { on: '2026-10-04', amount: '-5.00', kind: 'used', orderNumber: await numberOf(paidOrder), booking: null, giftCardLast4: null },
      { on: '2026-10-03', amount: '25.00', kind: 'gift_card_moved', orderNumber: null, booking: null, giftCardLast4: '7QRS' },
      { on: '2026-10-02', amount: '-2.00', kind: 'taken_off', orderNumber: null, booking: null, giftCardLast4: null },
      { on: '2026-10-01', amount: '10.00', kind: 'added', orderNumber: null, booking: null, giftCardLast4: null },
    ])
    expect(customerStoreCreditOutputSchema.safeParse(credit).success).toBe(true)
  })

  it('every reason a row can have is said, and every word the page has is used', async () => {
    const reasons = await db.query<{ reason: string }>('SELECT DISTINCT reason FROM store_credit_transactions WHERE customer_id = $1 ORDER BY reason', [sam])
    expect(reasons.map((row) => row.reason)).toEqual(['manual_adjustment', 'migrated_from_gift_card', 'redemption', 'redemption_reversal', 'refund'])
    const kinds = new Set(data(await storeCreditOf(SAM)).movements.map((one) => one.kind))
    expect([...kinds].sort()).toEqual([...customerStoreCreditKindSchema.options].sort())
  })

  it("WQ103: a movement on a checkout still being paid is listed once it is paid; nobody else's", async () => {
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [pendingOrder])
    try {
      expect(data(await storeCreditOf(SAM)).movements.map((one) => [one.amount, one.kind])).toContainEqual(['-7.00', 'used'])
    } finally {
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [pendingOrder])
    }
    expect(data(await storeCreditOf(KIT))).toEqual({ balance: '9.00', movements: [{ on: '2026-10-15', amount: '9.00', kind: 'added', orderNumber: null, booking: null, giftCardLast4: null }] })
  })

  it("L-A11, R12, L12: never the note, who made it, the balance after, or a moved gift card's code", async () => {
    expect(Object.keys(customerStoreCreditMovementSchema.shape)).toEqual(['on', 'amount', 'kind', 'orderNumber', 'booking', 'giftCardLast4'])
    const text = JSON.stringify(data(await storeCreditOf(SAM)))
    for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
    expect(text).not.toContain(jo)
  })
})
