import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as bookingRoute } from '@/app/api/v1/customer/bookings/[bookingId]/route'
import { GET as bookingsRoute } from '@/app/api/v1/customer/bookings/route'
import { GET as eventBookingRoute } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/route'
import { GET as eventBookingsRoute } from '@/app/api/v1/customer/event-bookings/route'
import {
  customerBookingDetailSchema,
  customerBookingsOutputSchema,
  customerEventBookingDetailSchema,
  customerEventBookingsOutputSchema,
  type CustomerBooking,
  type CustomerBookingDetail,
  type CustomerBookingsOutput,
  type CustomerEventBookingDetail,
  type CustomerEventBookingsOutput,
} from '@/contracts'
import type { Db } from '@/server/db'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { startsWithinRealHours } from '@/server/rules/time/london-time'
import { CUSTOMER_CANCEL_WORDS } from './cancel-words'

// Brief W92a (the W92 account plan, 5.2 "W92a" checks; L-A1, L-A3, L-A17, L-A19; R1, R12; WQ103, WQ196, Q43): the
// account's four reads through their routes, as the website calls them, on the live schema. The login's token is stood
// in for as its auth user id (how a real token is checked is server/auth/customer.test.ts's). The clock is vitest's
// fake Date, which PGlite's now() follows too, so the rule's SQL, the database's own functions and the 24-hour test in
// TypeScript all read the same moment. Each booking has a day of its own (one booking a day, and no two overlapping).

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
const SAM = '44000000-0000-4000-8000-0000000092a1'
const KIT = '44000000-0000-4000-8000-0000000092a2'
const MADE_UP = '10000000-0000-4000-8000-0000000092ff'

// What staff hold that must never reach the website (L-A1, R12), planted on the rows these reads touch.
const STAFF_NOTE = 'W92A-STAFF-NOTE'
const STAFF_REASON = 'W92A-STAFF-REASON'
const STRIPE_PAYMENT = 'pi_w92a_stripe_secret'
const STRIPE_LATER_PAYMENT = 'pi_w92a_later_secret'
const STRIPE_EVENT_PAYMENT = 'pi_w92a_event_secret'
const STRIPE_CHARGE = 'ch_w92a_stripe_secret'
const STAFF_LAST_NAME = 'Staffname'
const STAFF_EMAIL = 'w92a-staff@example.com'
const GUEST_BIRTHDAY = '1990-01-01'
const EVENT_BIRTHDAY = '1991-02-03'
const MONEY_OWED = '7.77'
const SAM_EMAIL = 'w92a-sam@example.com'
const PLANTED = [STAFF_NOTE, STAFF_REASON, STRIPE_PAYMENT, STRIPE_LATER_PAYMENT, STRIPE_EVENT_PAYMENT, STRIPE_CHARGE, STAFF_LAST_NAME, STAFF_EMAIL, GUEST_BIRTHDAY, EVENT_BIRTHDAY, MONEY_OWED, SAM_EMAIL]

/** A website order's payment as the website's checkout records it (orders/order-detail.test.ts's `website`). */
const websitePayment = (paymentIntent: string, card: { brand: string; last4: string; wallet: string | null }) => ({
  stripe_payment_intent_id: paymentIntent,
  reader_payment: JSON.stringify({ method: 'website', payment_intent_id: paymentIntent, card }),
})

let database: TestDatabase
let db: Db
let jo = ''
let sam = ''
let kit = ''
let contrast = ''
let privateHire = ''
let band = ''
let towel = ''

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: { reason?: string } } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get<T>(handler: unknown, path: string, as: string, params: Record<string, string> = {}): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } })
  const response = await (handler as Route)(request, { params: Promise.resolve(params) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}
const bookingsOf = (as: string) => get<CustomerBookingsOutput>(bookingsRoute, 'bookings', as)
const bookingAs = (bookingId: string, as: string) => get<CustomerBookingDetail>(bookingRoute, `bookings/${bookingId}`, as, { bookingId })
const eventBookingsOf = (as: string) => get<CustomerEventBookingsOutput>(eventBookingsRoute, 'event-bookings', as)
const eventBookingAs = (eventBookingId: string, as: string) => get<CustomerEventBookingDetail>(eventBookingRoute, `event-bookings/${eventBookingId}`, as, { eventBookingId })

const data = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}
const ids = (list: ReadonlyArray<{ bookingId: string } | { eventBookingId: string }>) => list.map((item) => ('bookingId' in item ? item.bookingId : item.eventBookingId))

/** The clock (Date, and with it PGlite's now()) at `instant` for one test; back to NOW after each test. */
const at = (instant: string) => vi.setSystemTime(new Date(instant))

/** A session at London wall-clock digits ("2026-11-12T08:00:00"), stored as those digits labelled UTC. */
async function sessionAt(start: string, minutes = 60, serviceType = contrast): Promise<string> {
  const end = new Date(new Date(`${start}Z`).getTime() + minutes * 60_000).toISOString()
  return fixtures.session(db, { service_type_id: serviceType, band_id: band, start_time: `${start}Z`, end_time: end })
}

type Place = { name: string; email?: string; price?: string | null; payBy?: 'paid' | 'membership_credit' | 'session_pass_credit'; signed?: boolean }

/** A booking on its own session, its account holder's place first. Every place has a date of birth: never shown. */
async function booking(customer: string, start: string, places: Place[], row: Record<string, unknown> = {}, minutes = 60, serviceType = contrast): Promise<string> {
  const session = await sessionAt(start, minutes, serviceType)
  const [times] = await db.query<{ start_time: Date; end_time: Date }>('SELECT start_time, end_time FROM sessions WHERE id = $1', [session])
  const id = await fixtures.booking(db, { session_id: session, customer_id: customer, party_size: places.length, redemption_source: 'paid', start_time: times?.start_time, end_time: times?.end_time, ...row })
  for (const [i, place] of places.entries()) {
    await insert(db, 'booking_guests', {
      booking_id: id,
      guest_type: i === 0 ? 'account_holder' : 'additional_guest',
      guest_name: place.name,
      guest_email: place.email ?? null,
      date_of_birth: GUEST_BIRTHDAY,
      unit_price: place.price === undefined ? '20.00' : place.price,
      pay_by: place.payBy ?? 'paid',
      waiver_accepted: place.signed ?? false,
      created_at: `2026-11-01T09:00:0${i}Z`,
    })
  }
  return id
}
const order = (customer: string, row: Record<string, unknown>) => insert(db, 'orders', { customer_id: customer, payment_status: 'paid', order_source: 'online', ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, ...row })
const towelOn = (bookingId: string, row: Record<string, unknown> = {}) =>
  insert(db, 'addon_order_lines', { booking_id: bookingId, addon_id: towel, quantity: 1, price_at_purchase: '3.00', sku_at_purchase: 'TOWEL', redemption_source: 'paid', ...row })
const numberOf = async (orderId: string) => (await db.query<{ n: string }>("SELECT 'PAD-' || order_number AS n FROM orders WHERE id = $1", [orderId]))[0]?.n

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${KIT}'); SET ROLE paddock_worker;`)
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: STAFF_LAST_NAME, email: STAFF_EMAIL })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: SAM_EMAIL, auth_user_id: SAM })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92a-kit@example.com', auth_user_id: KIT })
  contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy', sanity_service_type_id: 'contrast-therapy' })
  privateHire = await fixtures.serviceType(db, { name: 'Private Hire', booking_type: 'private' })
  band = await fixtures.band(db, { name: 'Off-Peak' })
  towel = await insert(db, 'addons', { name: 'One Towel Hire', base_price: '3.00', sku: 'TOWEL', sanity_addon_id: 'towel' })
}, 120_000)
afterEach(() => {
  vi.setSystemTime(new Date(NOW))
})
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

describe('W92a: GET bookings and GET bookings/:id', () => {
  // Sam's bookings (now: Tuesday 10 November 2026, 09:00).
  let upcoming = '' // Thursday 12 Nov 08:00: a credit place and Jim's paid one, a towel ready, paid by card with a product.
  let later = '' // Friday 20 Nov 18:00: store credit and the card online, then Jim added at the desk in cash.
  let paymentNeeded = '' // Sunday 15 Nov 10:00: a credit booking whose membership payment failed.
  let past = '' // Sunday 1 Nov 10:00.
  let cancelledAhead = '' // Wednesday 25 Nov 10:00, cancelled on 5 Nov: one towel taken off before, one with the cancel.
  let cancelledPast = '' // Monday 2 Nov 10:00, cancelled.
  let checkingOut = '' // Monday 16 Nov 10:00: an online checkout still being paid (WQ103).
  let failed = '' // Tuesday 17 Nov 10:00: an online checkout whose payment failed (WQ103).
  let checkedIn = '' // Wednesday 11 Nov 10:00: checked in already.
  let privately = '' // Thursday 19 Nov 10:00: a private booking.
  let kits = '' // Kit's, Wednesday 18 Nov 10:00.
  let firstOrder = ''
  let laterOnline = ''
  let laterDesk = ''
  let laterTowelOrder = ''

  beforeAll(async () => {
    upcoming = await booking(
      sam,
      '2026-11-12T08:00:00',
      [
        { name: 'Sam Test', price: '0.00', payBy: 'membership_credit', signed: true },
        { name: 'Jim Test', email: 'jim@example.test', price: '15.00' },
      ],
      { price_paid: '15.00', redemption_source: 'membership_credit', special_requests: STAFF_NOTE, stripe_payment_id: STRIPE_CHARGE, refund_owed_amount: MONEY_OWED }
    )
    firstOrder = await order(sam, { order_total: '43.00', payment_method: 'card', ...websitePayment(STRIPE_PAYMENT, { brand: 'visa', last4: '1234', wallet: null }) })
    await line(firstOrder, { item_type: 'booking', booking_id: upcoming, unit_price: '15.00', line_total: '15.00' })
    await line(firstOrder, { item_type: 'product', unit_price: '25.00', line_total: '25.00' })
    await towelOn(upcoming, { order_id: firstOrder, prepared: true, prepared_at: '2026-11-10T08:00:00Z', prepared_by: jo })

    later = await booking(sam, '2026-11-20T18:00:00', [{ name: 'Sam Test', signed: true }, { name: 'Jim Test', email: 'jim@example.test', signed: true }], { price_paid: '40.00' }, 90)
    laterOnline = await order(sam, { order_total: '20.00', payment_method: 'card', ...websitePayment(STRIPE_LATER_PAYMENT, { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' }), created_at: '2026-11-03T09:00:00Z' })
    await line(laterOnline, { item_type: 'booking', booking_id: later, unit_price: '20.00', line_total: '20.00' })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-5.00', balance_after: '0.00', reason: 'redemption', order_id: laterOnline })
    laterDesk = await order(sam, { order_total: '20.00', payment_method: 'cash', order_source: 'staff_created', created_at: '2026-11-04T09:00:00Z' })
    await line(laterDesk, { item_type: 'booking', booking_id: later, unit_price: '20.00', line_total: '20.00' })
    laterTowelOrder = await order(sam, { order_total: '3.00', payment_status: 'pending', order_source: 'staff_created', created_at: '2026-11-05T09:00:00Z' })
    await towelOn(later, { order_id: laterTowelOrder })

    paymentNeeded = await booking(sam, '2026-11-15T10:00:00', [{ name: 'Sam Test', price: '0.00', payBy: 'membership_credit' }], {
      status: 'payment_needed',
      redemption_source: 'membership_credit',
      payment_due_by: '2026-11-12T12:00:00Z',
    })
    past = await booking(sam, '2026-11-01T10:00:00', [{ name: 'Sam Test', signed: true }], { status: 'completed', price_paid: '20.00', checked_in_at: '2026-11-01T09:55:00Z' })
    cancelledAhead = await booking(sam, '2026-11-25T10:00:00', [{ name: 'Sam Test', signed: true }], {
      status: 'cancelled',
      price_paid: '20.00',
      cancelled_at: '2026-11-05T10:00:00Z',
      cancel_reason: STAFF_REASON,
    })
    await towelOn(cancelledAhead, { removed_at: '2026-11-04T10:00:00Z', removed_by: jo, refunded_amount: '3.00', refund_method: 'card' })
    await towelOn(cancelledAhead, { removed_at: '2026-11-05T10:00:00Z', removed_by: jo })
    cancelledPast = await booking(sam, '2026-11-02T10:00:00', [{ name: 'Sam Test' }], { status: 'cancelled', price_paid: '20.00', cancelled_at: '2026-10-30T10:00:00Z' })

    checkingOut = await booking(sam, '2026-11-16T10:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    const pending = await order(sam, { order_total: '20.00', payment_status: 'pending' })
    await line(pending, { item_type: 'booking', booking_id: checkingOut, unit_price: '20.00', line_total: '20.00' })
    failed = await booking(sam, '2026-11-17T10:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    const declined = await order(sam, { order_total: '20.00', payment_status: 'failed' })
    await line(declined, { item_type: 'booking', booking_id: failed, unit_price: '20.00', line_total: '20.00' })

    checkedIn = await booking(sam, '2026-11-11T10:00:00', [{ name: 'Sam Test', signed: true }], { price_paid: '20.00', checked_in_at: '2026-11-10T08:59:00Z' })
    privately = await booking(sam, '2026-11-19T10:00:00', [{ name: 'Sam Test', signed: true }], { price_paid: '60.00' }, 60, privateHire)
    kits = await booking(kit, '2026-11-18T10:00:00', [{ name: 'Kit Other' }], { price_paid: '20.00' })
  })

  it('L-A17: upcoming soonest first (Payment needed among them, tagged with its pay-by); past and cancelled newest first; nothing an unpaid checkout holds; nobody else\'s', async () => {
    const list = data(await bookingsOf(SAM))
    expect(ids(list.upcoming)).toEqual([checkedIn, upcoming, paymentNeeded, privately, later])
    expect(list.upcoming.map((b) => b.tag)).toEqual(['upcoming', 'upcoming', 'payment_needed', 'upcoming', 'upcoming'])
    expect(ids(list.past)).toEqual([cancelledAhead, cancelledPast, past])
    expect(list.past.map((b) => b.tag)).toEqual(['cancelled', 'cancelled', 'past'])
    // WQ103 and R1: an online checkout still being paid, or whose payment failed, and Kit's booking: none of them.
    for (const hidden of [checkingOut, failed, kits]) expect([...ids(list.upcoming), ...ids(list.past)]).not.toContain(hidden)
    expect(list.upcoming.find((b) => b.bookingId === paymentNeeded)?.payBy).toBe('2026-11-12T12:00:00+00:00')
    expect(list.upcoming.filter((b) => b.bookingId !== paymentNeeded).map((b) => b.payBy)).toEqual([null, null, null, null])
    // Kit sees only Kit's.
    const kitsList = data(await bookingsOf(KIT))
    expect([ids(kitsList.upcoming), ids(kitsList.past)]).toEqual([[kits], []])
  })

  it('a card: the session, its times in London, minutes, type, band, people, "1 of 2 signed", the add-ons, "£18.00 + 1 credit", and Add to calendar while it is to come', async () => {
    const list = data(await bookingsOf(SAM))
    const card = list.upcoming.find((b) => b.bookingId === upcoming)
    expect(card).toEqual({
      bookingId: upcoming,
      name: 'Contrast Therapy',
      sanityServiceTypeId: 'contrast-therapy',
      startsAt: '2026-11-12T08:00:00+00:00',
      endsAt: '2026-11-12T09:00:00+00:00',
      minutes: 60,
      type: 'public',
      band: 'Off-Peak',
      people: 2,
      waivers: { signed: 1, of: 2 },
      addons: [{ name: 'One Towel Hire', sanityAddonId: 'towel', quantity: 1, price: '3.00', credit: false, ready: true }],
      paid: { money: '18.00', credits: 1 },
      tag: 'upcoming',
      payBy: null,
      calendar: { uid: `booking-${upcoming}@thepaddockwellnessclub.co.uk`, title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
    } satisfies CustomerBooking)
    // 90 minutes; the add-on on an order still being paid is neither listed nor counted (WQ103, for a line).
    const laterCard = list.upcoming.find((b) => b.bookingId === later)
    expect([laterCard?.minutes, laterCard?.addons, laterCard?.paid, laterCard?.waivers]).toEqual([90, [], { money: '40.00', credits: 0 }, { signed: 2, of: 2 }])
    // A cancelled booking: what it held (its price paid and the towel cancelled with it, never the one refunded
    // before); no calendar. A past one: no calendar either.
    const cancelled = list.past.find((b) => b.bookingId === cancelledAhead)
    expect([cancelled?.addons.length, cancelled?.paid, cancelled?.calendar]).toEqual([1, { money: '23.00', credits: 0 }, null])
    expect(list.past.find((b) => b.bookingId === past)?.calendar).toBeNull()
    // Each answer is the contract's, field by field (L-A1).
    expect(customerBookingsOutputSchema.safeParse(list).success).toBe(true)
  })

  it("the booking page: each place (the holder's first) with its waiver and its price or credit, the add-ons, each payment by its order and card, the cut-offs and what it may offer", async () => {
    const detail = data(await bookingAs(upcoming, SAM))
    // W92e: each place's id, and Resend waiver email for Jim alone (a guest still to sign, with an address, before the visit).
    expect(detail.places).toEqual([
      { holder: true, name: 'Sam Test', email: null, price: '0.00', paidBy: 'membership_credit', waiverSigned: true, guestId: expect.any(String), resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Jim Test', email: 'jim@example.test', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: expect.any(String), resendWaiver: true, reminderToCome: false },
    ])
    const guestIds = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1 ORDER BY (guest_type = 'account_holder') DESC, created_at", [upcoming])
    expect(detail.places.map((place) => place.guestId)).toEqual(guestIds.map((row) => row.id))
    expect(detail.addons).toEqual([{ name: 'One Towel Hire', sanityAddonId: 'towel', quantity: 1, price: '3.00', credit: false, ready: true }])
    // The order also sold a £25 product: only this booking's £15 place and £3 towel are its payment here, with Sam's
    // place on a membership credit ("£18 + 1 session credit", WQ197).
    expect(detail.payments).toEqual([
      { orderId: firstOrder, orderNumber: await numberOf(firstOrder), change: null, amount: '18.00', paidWith: ['card'], card: { brand: 'visa', last4: '1234', wallet: null }, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false },
    ])
    expect(detail.paidInAll).toEqual({ amount: '18.00', sessionCredits: 1, addOnCredits: 0 })
    expect(detail.storeCreditBack).toBeNull()
    expect(detail.cutoffs).toEqual({ moveOrCancel: '2026-11-11T08:00:00+00:00', addOns: '2026-11-12T06:00:00+00:00' })
    expect(detail.offers).toEqual({ pay: false, move: true, cancel: true, addOns: true, addGuest: true })
    // W92lmn: the session it is on, by the id the booking panel's day names it by ("Current" when a new time is chosen).
    const [held] = await db.query<{ session_id: string }>('SELECT session_id FROM bookings WHERE id = $1', [upcoming])
    expect(detail.sessionId).toBe(held?.session_id)
    expect(customerBookingDetailSchema.safeParse(detail).success).toBe(true)
  })

  it('payments: store credit then the card online, the desk\'s cash order for an added guest, never an order still being paid; a refunded order stays listed', async () => {
    const detail = data(await bookingAs(later, SAM))
    expect(detail.payments).toEqual([
      {
        orderId: laterOnline,
        orderNumber: await numberOf(laterOnline),
        change: null,
        amount: '20.00',
        paidWith: ['store_credit', 'card'],
        card: { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' },
        sessionCredits: 0,
        addOnCredits: 0,
        addOnsOnly: false,
      },
      { orderId: laterDesk, orderNumber: await numberOf(laterDesk), change: null, amount: '20.00', paidWith: ['cash'], card: null, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false },
    ])
    await db.query("UPDATE orders SET payment_status = 'refunded' WHERE id = $1", [laterDesk])
    try {
      expect(data(await bookingAs(later, SAM)).payments.map((p) => p.orderId)).toEqual([laterOnline, laterDesk])
    } finally {
      await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [laterDesk])
    }
  })

  it("R1: another customer's booking, a made-up one and one an unpaid checkout holds are all not found, in the same words", async () => {
    const words = { code: 'NOT_FOUND', message: CUSTOMER_CANCEL_WORDS.bookingNotFound }
    for (const [id, as] of [
      [kits, SAM],
      [upcoming, KIT],
      [MADE_UP, SAM],
      [checkingOut, SAM],
      [failed, SAM],
    ] as const) {
      const answer = await bookingAs(id, as)
      expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual([404, words.code, words.message])
    }
  })

  it('WQ103: the checkout paid, its booking is listed and opens', async () => {
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id IN (SELECT order_id FROM order_line_items WHERE booking_id = $1)", [checkingOut])
    try {
      expect(ids(data(await bookingsOf(SAM)).upcoming)).toContain(checkingOut)
      expect(data(await bookingAs(checkingOut, SAM)).bookingId).toBe(checkingOut)
    } finally {
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id IN (SELECT order_id FROM order_line_items WHERE booking_id = $1)", [checkingOut])
    }
  })

  it('L-A17: a cancelled booking opens tagged Cancelled, with what it held and nothing to offer', async () => {
    const detail = data(await bookingAs(cancelledAhead, SAM))
    expect([detail.tag, detail.addons.length, detail.paid, detail.calendar, detail.offers]).toEqual(['cancelled', 1, { money: '23.00', credits: 0 }, null, { pay: false, move: false, cancel: false, addOns: false, addGuest: false }])
  })

  it('offers (the first cut): none once checked in; at Payment needed only to pay for it (W92n); a private booking is never moved online (L-A19)', async () => {
    expect(data(await bookingAs(checkedIn, SAM)).offers).toEqual({ pay: false, move: false, cancel: false, addOns: false, addGuest: false })
    expect(data(await bookingAs(paymentNeeded, SAM)).offers).toEqual({ pay: true, move: false, cancel: false, addOns: false, addGuest: false })
    const hire = data(await bookingAs(privately, SAM))
    expect([hire.type, hire.offers]).toEqual(['private', { pay: false, move: false, cancel: true, addOns: true, addGuest: true }])
  })

  it('W92lmn: a booking a discount code took money off is never offered a move, as the move refuses it (by the line the code was for, or any code on an order that kept no shares); the rest still is', async () => {
    /** Kit's booking at 10:00 on a day in January and a T-shirt, on one order: its code, and what that took off each. */
    const boughtWith = async (day: string, promoCode: string | null, offTheSeat: string, offTheShirt: string) => {
      const id = await booking(kit, `2027-01-${day}T10:00:00`, [{ name: 'Kit Other' }], { price_paid: '20.00' })
      const orderId = await order(kit, { order_total: '40.00', payment_method: 'card', promo_code: promoCode })
      await line(orderId, { item_type: 'booking', booking_id: id, unit_price: '20.00', line_total: '20.00', discount_amount: offTheSeat })
      await line(orderId, { item_type: 'product', unit_price: '20.00', line_total: '20.00', discount_amount: offTheShirt })
      return data(await bookingAs(id, KIT)).offers
    }
    const everything = { pay: false, move: true, cancel: true, addOns: true, addGuest: true }
    expect(await boughtWith('11', null, '0.00', '0.00')).toEqual(everything)
    expect(await boughtWith('12', 'SHIRT10', '0.00', '2.00')).toEqual(everything)
    expect(await boughtWith('13', 'SEAT10', '2.00', '0.00')).toEqual({ ...everything, move: false })
    expect(await boughtWith('14', 'OLD10', '0.00', '0.00')).toEqual({ ...everything, move: false })
  })

  it('W92lmn (WQ195): Add Guest goes once the booking has as many people as one can: 6 in a public session, 10 in a private', async () => {
    for (const [id, most] of [
      [upcoming, 6],
      [privately, 10],
    ] as const) {
      const [was] = await db.query<{ party_size: number }>('SELECT party_size FROM bookings WHERE id = $1', [id])
      try {
        await db.query('UPDATE bookings SET party_size = $2 WHERE id = $1', [id, most - 1])
        expect([most - 1, data(await bookingAs(id, SAM)).offers.addGuest]).toEqual([most - 1, true])
        await db.query('UPDATE bookings SET party_size = $2 WHERE id = $1', [id, most])
        // The add-ons are still offered: they need no place.
        expect([most, data(await bookingAs(id, SAM)).offers]).toMatchObject([most, { addOns: true, addGuest: false }])
      } finally {
        await db.query('UPDATE bookings SET party_size = $2 WHERE id = $1', [id, was?.party_size ?? 1])
      }
    }
  })

  it('W92lmn (the W92k review’s item 4): while a payment is open on a booking the read says so and offers nothing, whoever is taking it; settled, it offers what it did', async () => {
    const offered = data(await bookingAs(later, SAM))
    expect([offered.paymentOpen, offered.offers]).toEqual([false, { pay: false, move: true, cancel: true, addOns: true, addGuest: true }])
    for (const method of ['website', 'reader', 'card']) {
      const id = await insert(db, 'pending_reader_payments', { flow: 'add_guest', record_id: later, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: sam, description: 'x', method }) })
      const waiting = data(await bookingAs(later, SAM))
      expect([method, waiting.paymentOpen, waiting.offers, waiting.cancelClosed]).toEqual([method, true, { pay: false, move: false, cancel: false, addOns: false, addGuest: false }, null])
      for (const status of ['finalised', 'cancelled']) {
        await db.query('UPDATE pending_reader_payments SET status = $2 WHERE id = $1', [id, status])
        expect([method, status, data(await bookingAs(later, SAM)).paymentOpen]).toEqual([method, status, false])
      }
    }
    // Less than 24 hours to go, the note about Cancel waits for the payment too: what they can do is not known yet.
    at('2026-11-12T07:59:00Z')
    const closed = data(await bookingAs(upcoming, SAM)).cancelClosed
    await insert(db, 'pending_reader_payments', { flow: 'settle', record_id: upcoming, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: sam, description: 'x', method: 'website' }) })
    try {
      expect([closed, data(await bookingAs(upcoming, SAM)).cancelClosed]).toEqual(['within_24_hours', null])
    } finally {
      await db.query("UPDATE pending_reader_payments SET status = 'cancelled' WHERE record_id = $1", [upcoming])
    }
  })

  it('L-A1, R12: no staff field in either answer: no notes, cancel reasons, Stripe ids, staff names or emails, dates of birth, money owed, or the account email', async () => {
    const answers: unknown[] = [data(await bookingsOf(SAM))]
    for (const id of [upcoming, later, cancelledAhead, past]) answers.push(data(await bookingAs(id, SAM)))
    for (const answer of answers) {
      const text = JSON.stringify(answer)
      for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
      expect(text).not.toContain(jo)
    }
  })
})

describe('W92a: the cut-offs, L-A3 and L-A19 (a 23:30 session, both clock changes)', () => {
  let lateNight = ''
  let autumn = ''
  let spring = ''

  beforeAll(async () => {
    lateNight = await booking(sam, '2027-07-14T23:30:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    autumn = await booking(sam, '2026-10-25T08:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    spring = await booking(sam, '2027-03-28T08:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
  })

  it('a 23:30 session in summer: it ends after midnight, and its cut-offs are 23:30 the night before and 21:30 that evening, London time', async () => {
    const detail = data(await bookingAs(lateNight, SAM))
    expect([detail.startsAt, detail.endsAt, detail.minutes]).toEqual(['2027-07-14T23:30:00+01:00', '2027-07-15T00:30:00+01:00', 60])
    expect(detail.cutoffs).toEqual({ moveOrCancel: '2027-07-13T23:30:00+01:00', addOns: '2027-07-14T21:30:00+01:00' })
  })

  it('the autumn change: 08:00 on Sunday 25 October 2026 (GMT) closes 24 real hours before, at 09:00 BST on the Saturday, and add-ons at 06:00 GMT', async () => {
    at('2026-10-24T07:30:00Z') // 08:30 BST Saturday: a wall-clock count would already have closed at 08:00.
    const detail = data(await bookingAs(autumn, SAM))
    expect(detail.cutoffs).toEqual({ moveOrCancel: '2026-10-24T09:00:00+01:00', addOns: '2026-10-25T06:00:00+00:00' })
    expect(detail.offers).toEqual({ pay: false, move: true, cancel: true, addOns: true, addGuest: true })
    at('2026-10-24T08:00:00Z') // exactly 24 real hours before: still open, as the website cancel's own test says
    expect(data(await bookingAs(autumn, SAM)).offers).toEqual({ pay: false, move: true, cancel: true, addOns: true, addGuest: true })
    at('2026-10-24T08:00:01Z')
    expect(data(await bookingAs(autumn, SAM)).offers).toEqual({ pay: false, move: false, cancel: false, addOns: true, addGuest: true })
    at('2026-10-25T06:00:00Z')
    expect(data(await bookingAs(autumn, SAM)).offers).toMatchObject({ addOns: true, addGuest: true })
    at('2026-10-25T06:00:01Z')
    expect(data(await bookingAs(autumn, SAM)).offers).toMatchObject({ addOns: false, addGuest: false })
  })

  it('the spring change: 08:00 on Sunday 28 March 2027 (BST) closes at 07:00 GMT on the Saturday, and add-ons at 06:00 BST', async () => {
    at('2027-03-27T06:59:00Z')
    const detail = data(await bookingAs(spring, SAM))
    expect(detail.cutoffs).toEqual({ moveOrCancel: '2027-03-27T07:00:00+00:00', addOns: '2027-03-28T06:00:00+01:00' })
    expect(detail.offers.cancel).toBe(true)
    at('2027-03-27T07:30:00Z') // 07:30 GMT Saturday: a wall-clock count (08:00) would still be open.
    expect(data(await bookingAs(spring, SAM)).offers).toEqual({ pay: false, move: false, cancel: false, addOns: true, addGuest: true })
    at('2027-03-28T05:00:00Z')
    expect(data(await bookingAs(spring, SAM)).offers.addOns).toBe(true)
    at('2027-03-28T05:00:01Z')
    expect(data(await bookingAs(spring, SAM)).offers.addOns).toBe(false)
  })

  it("each cut-off is the website cancel's own 24-hour test, moment for moment (startsWithinRealHours)", async () => {
    for (const [id, stored, moments] of [
      [autumn, '2026-10-25T08:00:00.000Z', ['2026-10-24T07:59:59Z', '2026-10-24T08:00:00Z', '2026-10-24T08:00:01Z']],
      [spring, '2027-03-28T08:00:00.000Z', ['2027-03-27T06:59:59Z', '2027-03-27T07:00:00Z', '2027-03-27T07:00:01Z']],
      [lateNight, '2027-07-14T23:30:00.000Z', ['2027-07-13T22:29:59Z', '2027-07-13T22:30:00Z', '2027-07-13T22:30:01Z']],
    ] as const) {
      for (const moment of moments) {
        at(moment)
        expect(data(await bookingAs(id, SAM)).offers.cancel, `${id} at ${moment}`).toBe(!startsWithinRealHours(stored, 24, new Date(moment)))
      }
    }
  })
})

describe("W92e2 (the batch 1 review's P2): 00:30 and 23:30 sessions on the clock-change nights, through the booking page", () => {
  // Three customers, so each has one booking a day. [who, wall-clock start, startsAt, moveOrCancel, addOns].
  const CASES = [
    ['ada', '2026-10-25T00:30:00', '2026-10-25T00:30:00+01:00', '2026-10-24T00:30:00+01:00', '2026-10-24T22:30:00+01:00'],
    ['bea', '2027-03-28T00:30:00', '2027-03-28T00:30:00+00:00', '2027-03-27T00:30:00+00:00', '2027-03-27T22:30:00+00:00'],
    ['ada', '2027-10-31T00:30:00', '2027-10-31T00:30:00+01:00', '2027-10-30T00:30:00+01:00', '2027-10-30T22:30:00+01:00'],
    ['bea', '2026-10-26T00:30:00', '2026-10-26T00:30:00+00:00', '2026-10-25T01:30:00+01:00', '2026-10-25T22:30:00+00:00'],
    ['ada', '2027-03-29T00:30:00', '2027-03-29T00:30:00+01:00', '2027-03-27T23:30:00+00:00', '2027-03-28T22:30:00+01:00'],
    ['cal', '2027-10-31T23:30:00', '2027-10-31T23:30:00+00:00', '2027-10-31T00:30:00+01:00', '2027-10-31T21:30:00+00:00'],
    // The repeated autumn hour and the missing spring hour (no club session starts then): Postgres and TypeScript both
    // take the GMT reading, so the page and the press still agree.
    ['bea', '2026-10-25T01:45:00', '2026-10-25T01:45:00+00:00', '2026-10-24T02:45:00+01:00', '2026-10-25T00:45:00+01:00'],
    ['cal', '2027-03-28T01:45:00', '2027-03-28T01:45:00+00:00', '2027-03-27T01:45:00+00:00', '2027-03-27T23:45:00+00:00'],
  ] as const
  const TOKENS = { ada: '44000000-0000-4000-8000-00000092e201', bea: '44000000-0000-4000-8000-00000092e202', cal: '44000000-0000-4000-8000-00000092e203' } as const
  const ids: string[] = []

  beforeAll(async () => {
    await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${TOKENS.ada}'), ('${TOKENS.bea}'), ('${TOKENS.cal}'); SET ROLE paddock_worker;`)
    const who = {
      ada: await fixtures.customer(db, { first_name: 'Ada', last_name: 'Time', email: 'w92e2-ada@example.com', auth_user_id: TOKENS.ada }),
      bea: await fixtures.customer(db, { first_name: 'Bea', last_name: 'Time', email: 'w92e2-bea@example.com', auth_user_id: TOKENS.bea }),
      cal: await fixtures.customer(db, { first_name: 'Cal', last_name: 'Time', email: 'w92e2-cal@example.com', auth_user_id: TOKENS.cal }),
    }
    for (const [person, wall] of CASES) ids.push(await booking(who[person], wall, [{ name: 'Time Test' }], { price_paid: '20.00' }))
  })

  it('startsAt and the cut-offs as listed; each offer open at its shown moment and closed a second later, as startsWithinRealHours says', async () => {
    for (const [i, [person, wall, startsAt, moveOrCancel, addOns]] of CASES.entries()) {
      const id = ids[i] as string
      const read = async () => data(await bookingAs(id, TOKENS[person]))
      const detail = await read()
      expect([wall, detail.startsAt, detail.cutoffs]).toEqual([wall, startsAt, { moveOrCancel, addOns }])
      const stored = `${wall}.000Z`
      for (const [moment, key, hours] of [
        [moveOrCancel, 'cancel', 24],
        [addOns, 'addOns', 2],
      ] as const) {
        at(moment)
        expect([wall, key, 'at', (await read()).offers[key], startsWithinRealHours(stored, hours, new Date(moment))]).toEqual([wall, key, 'at', true, false])
        const after = new Date(new Date(moment).getTime() + 1000)
        at(after.toISOString())
        expect([wall, key, '+1s', (await read()).offers[key], startsWithinRealHours(stored, hours, after)]).toEqual([wall, key, '+1s', false, true])
      }
    }
  })
})

describe('WQ197: each payment names the credits its order used for the booking', () => {
  let creditOnly = '' // Saturday 21 Nov 10:00: Sam's place on a membership credit, its order £0 (as live PAD-10055).
  let passAndMoney = '' // Sunday 22 Nov 10:00: Sam's place on a pass credit, Jim's by card; Ann added at the desk in cash.
  let addOnCredits = '' // Monday 23 Nov 10:00: towels on the membership's add-on credits, on two orders and on none.
  let creditOrder = ''
  let firstOrder = ''
  let guestOrder = ''
  let towelsOrder = ''
  let deskTowelOrder = ''

  beforeAll(async () => {
    creditOnly = await booking(sam, '2026-11-21T10:00:00', [{ name: 'Sam Test', price: '0.00', payBy: 'membership_credit', signed: true }], {
      price_paid: '0.00',
      redemption_source: 'membership_credit',
    })
    creditOrder = await order(sam, { order_total: '0.00', created_at: '2026-11-05T09:00:00Z' })
    await line(creditOrder, { item_type: 'booking', booking_id: creditOnly, unit_price: '0.00', line_total: '0.00' })

    passAndMoney = await booking(
      sam,
      '2026-11-22T10:00:00',
      [
        { name: 'Sam Test', price: '0.00', payBy: 'session_pass_credit', signed: true },
        { name: 'Jim Test', price: '20.00' },
        { name: 'Ann Test', price: '20.00' },
      ],
      { price_paid: '40.00' }
    )
    // Ann's order is written first but made a day later: the credit is on the order that made the booking.
    guestOrder = await order(sam, { order_total: '20.00', payment_method: 'cash', order_source: 'staff_created', created_at: '2026-11-07T09:00:00Z' })
    await line(guestOrder, { item_type: 'booking', booking_id: passAndMoney, unit_price: '20.00', line_total: '20.00', created_at: '2026-11-07T09:00:00Z' })
    firstOrder = await order(sam, { order_total: '20.00', payment_method: 'card', created_at: '2026-11-06T09:00:00Z' })
    await line(firstOrder, { item_type: 'booking', booking_id: passAndMoney, unit_price: '20.00', line_total: '20.00', created_at: '2026-11-06T09:00:00Z' })

    addOnCredits = await booking(sam, '2026-11-23T10:00:00', [{ name: 'Sam Test', price: '20.00', signed: true }], { price_paid: '20.00' })
    towelsOrder = await order(sam, { order_total: '23.00', payment_method: 'card', created_at: '2026-11-08T09:00:00Z' })
    await line(towelsOrder, { item_type: 'booking', booking_id: addOnCredits, unit_price: '20.00', line_total: '20.00' })
    await towelOn(addOnCredits, { order_id: towelsOrder, quantity: 2, redemption_source: 'membership_credit' })
    await towelOn(addOnCredits, { order_id: towelsOrder })
    deskTowelOrder = await order(sam, { order_total: '3.00', payment_method: 'cash', order_source: 'staff_created', created_at: '2026-11-09T09:00:00Z' })
    await towelOn(addOnCredits, { order_id: deskTowelOrder })
    await towelOn(addOnCredits, { order_id: deskTowelOrder, redemption_source: 'membership_credit', removed_at: '2026-11-09T10:00:00Z', removed_by: jo, refund_method: 'credit_returned' })
    // Added at the Paddock on a credit when nothing else was due: Add add-ons writes no order for that (add-guest.ts).
    await towelOn(addOnCredits, { redemption_source: 'membership_credit' })
  })

  it('a booking paid only with a credit: its order took no money and used 1 session credit (as live PAD-10055)', async () => {
    const detail = data(await bookingAs(creditOnly, SAM))
    expect(detail.payments).toEqual([{ orderId: creditOrder, orderNumber: await numberOf(creditOrder), change: null, amount: '0.00', paidWith: [], card: null, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }])
    expect(customerBookingDetailSchema.safeParse(detail).success).toBe(true)
  })

  it('a pass credit beside money: on the order that made the booking (its first booking line), never on a later one', async () => {
    const detail = data(await bookingAs(passAndMoney, SAM))
    expect(detail.payments.map(({ orderId, amount, paidWith, sessionCredits, addOnCredits }) => ({ orderId, amount, paidWith, sessionCredits, addOnCredits }))).toEqual([
      { orderId: firstOrder, amount: '20.00', paidWith: ['card'], sessionCredits: 1, addOnCredits: 0 },
      { orderId: guestOrder, amount: '20.00', paidWith: ['cash'], sessionCredits: 0, addOnCredits: 0 },
    ])
  })

  it("add-on credits on their own order, every line of it (one taken off since counts, as a paid add-on's money does); one with no order is on no payment", async () => {
    const detail = data(await bookingAs(addOnCredits, SAM))
    expect(detail.payments.map(({ orderId, amount, sessionCredits, addOnCredits }) => ({ orderId, amount, sessionCredits, addOnCredits }))).toEqual([
      { orderId: towelsOrder, amount: '23.00', sessionCredits: 0, addOnCredits: 2 },
      { orderId: deskTowelOrder, amount: '3.00', sessionCredits: 0, addOnCredits: 1 },
    ])
    // The card counts what the booking holds: the two towels on the first order and the one on no order.
    expect(detail.paid).toEqual({ money: '26.00', credits: 3 })
  })

  it('W92lmn (Figma 1399:34519): an order for add-ons alone is said to be, one that paid for a place never; and what the orders come to together, for “Total paid”', async () => {
    const towels = data(await bookingAs(addOnCredits, SAM))
    // The first order paid for Sam's place and its towels; the desk's, for a towel alone.
    expect(towels.payments.map((paid) => [paid.orderId, paid.addOnsOnly])).toEqual([
      [towelsOrder, false],
      [deskTowelOrder, true],
    ])
    expect(towels.paidInAll).toEqual({ amount: '26.00', sessionCredits: 0, addOnCredits: 3 })
    // Ann's order, made later at the desk, paid for a place: it isn't an add-ons order.
    const people = data(await bookingAs(passAndMoney, SAM))
    expect([people.payments.map((paid) => paid.addOnsOnly), people.paidInAll]).toEqual([[false, false], { amount: '40.00', sessionCredits: 1, addOnCredits: 0 }])
  })

  it('W92lmn: what was paid in all is what its orders took, never what the booking is worth now (a cheaper move gave £5 back)', async () => {
    await db.query("UPDATE bookings SET price_paid = '35.00' WHERE id = $1", [passAndMoney])
    try {
      const moved = data(await bookingAs(passAndMoney, SAM))
      expect([moved.paid.money, moved.paidInAll.amount, moved.payments.map((paid) => paid.amount)]).toEqual(['35.00', '40.00', ['20.00', '20.00']])
    } finally {
      await db.query("UPDATE bookings SET price_paid = '40.00' WHERE id = $1", [passAndMoney])
    }
  })

  it("the contracts: a session booking's payment with a field they don't name is refused; an event booking's payment has no credits", async () => {
    const detail = data(await bookingAs(creditOnly, SAM))
    const [first] = detail.payments
    expect(customerBookingDetailSchema.safeParse({ ...detail, payments: [{ ...first, staffNote: 'x' }] }).success).toBe(false)
    expect(Object.keys(customerEventBookingDetailSchema.shape.payments.element.shape)).toEqual(['orderId', 'orderNumber', 'amount', 'paidWith', 'card'])
  })
})

describe('W92a: GET event-bookings and GET event-bookings/:id', () => {
  let aufguss = '' // Sunday 27 Dec 16:00, cut-off 26 Dec 16:00; its own waiver at ew-1; the disclaimer asked.
  let noCutoff = '' // Saturday 5 Dec 10:00, no cut-off (Q43: its start); asks no waiver at all.
  let pastEvent = '' // Sunday 1 Nov 18:00.
  let cancelledByCustomer = '' // Saturday 12 Dec, cancelled on 5 Nov: one place cancelled before, one with it.
  let clubCancelled = '' // Tuesday 15 Dec, the event cancelled by the club; the booking not yet.
  let checkingOut = '' // Wednesday 16 Dec: an online checkout still being paid (WQ103).
  let checkedIn = '' // Thursday 17 Dec: a place checked in.
  let kits = ''
  let aufgussOrder = ''

  async function eventBooking(customer: string, event: string, places: Array<{ name: string; email?: string; price: string; level?: 'public' | 'pre_herd' | 'herd'; signed?: boolean; eventSigned?: string | null; cancelledAt?: string; checkedIn?: boolean }>, row: Record<string, unknown> = {}): Promise<string> {
    const id = await insert(db, 'event_bookings', { event_id: event, customer_id: customer, places: places.filter((p) => !p.cancelledAt).length, status: 'confirmed', price_paid: '0.00', ...row })
    for (const [i, place] of places.entries()) {
      await insert(db, 'event_attendees', {
        event_booking_id: id,
        attendee_type: i === 0 ? 'account_holder' : 'guest',
        name: place.name,
        email: place.email ?? null,
        date_of_birth: EVENT_BIRTHDAY,
        unit_price: place.price,
        price_level: place.level ?? 'public',
        waiver_accepted: place.signed ?? false,
        event_waiver_accepted: place.eventSigned != null,
        event_waiver_version: place.eventSigned ?? null,
        cancelled_at: place.cancelledAt ?? null,
        cancel_reason: place.cancelledAt ? STAFF_REASON : null,
        checked_in_at: place.checkedIn ? '2026-11-10T08:00:00Z' : null,
        created_at: `2026-11-01T09:00:0${i}Z`,
      })
    }
    return id
  }
  // Off sale: the reads never ask, and an event on sale must have a cut-off and can't be cancelled (events_on_sale_complete).
  const event = (name: string, starts: string, row: Record<string, unknown> = {}) =>
    fixtures.event(db, { name, starts_at: `${starts}Z`, ends_at: new Date(new Date(`${starts}Z`).getTime() + 7_200_000).toISOString(), refund_cutoff_at: null, active: false, ...row })

  beforeAll(async () => {
    const henry = await event('Aufguss Session with Henry', '2026-12-27T16:00:00', { sanity_event_id: 'aufguss-henry', refund_cutoff_at: '2026-12-26T16:00:00Z', has_extra_waiver: true, extra_waiver_version: 'ew-1' })
    aufguss = await eventBooking(
      sam,
      henry,
      [
        { name: 'Sam Test', price: '20.00', level: 'herd', signed: true, eventSigned: 'ew-1' },
        { name: 'Jim Test', email: 'jim@example.test', price: '25.00', signed: false, eventSigned: 'ew-0' },
      ],
      { price_paid: '45.00', created_by_staff_id: jo, refund_owed_amount: MONEY_OWED }
    )
    aufgussOrder = await order(sam, { order_total: '45.00', payment_method: 'card', ...websitePayment(STRIPE_EVENT_PAYMENT, { brand: 'mastercard', last4: '4444', wallet: null }) })
    await line(aufgussOrder, { item_type: 'event', event_booking_id: aufguss, quantity: 2, unit_price: '22.50', line_total: '45.00' })

    const open = await event('Open Morning', '2026-12-05T10:00:00', { needs_disclaimer: false })
    noCutoff = await eventBooking(sam, open, [{ name: 'Sam Test', price: '0.00' }])
    const autumnNight = await event('Autumn Night', '2026-11-01T18:00:00')
    pastEvent = await eventBooking(sam, autumnNight, [{ name: 'Sam Test', price: '40.00', signed: true }], { price_paid: '40.00' })
    const winter = await event('Winter Ritual', '2026-12-12T18:00:00')
    cancelledByCustomer = await eventBooking(
      sam,
      winter,
      [
        { name: 'Sam Test', price: '40.00', cancelledAt: '2026-11-05T10:00:00Z' },
        { name: 'Ann Early', price: '40.00', cancelledAt: '2026-11-03T10:00:00Z' },
      ],
      { status: 'cancelled', price_paid: '80.00', cancelled_at: '2026-11-05T10:00:00Z', cancel_reason: STAFF_REASON, cancelled_by: jo }
    )
    const called = await event('Called Off', '2026-12-15T18:00:00', { cancelled_at: '2026-11-08T10:00:00Z', cancel_reason: STAFF_REASON })
    clubCancelled = await eventBooking(sam, called, [{ name: 'Sam Test', price: '40.00' }], { price_paid: '40.00' })
    const busy = await event('Busy Night', '2026-12-16T18:00:00')
    checkingOut = await eventBooking(sam, busy, [{ name: 'Sam Test', price: '40.00' }], { price_paid: '40.00' })
    const pending = await order(sam, { order_total: '40.00', payment_status: 'pending' })
    await line(pending, { item_type: 'event', event_booking_id: checkingOut, unit_price: '40.00', line_total: '40.00' })
    const doors = await event('Doors Open', '2026-12-17T18:00:00')
    checkedIn = await eventBooking(sam, doors, [{ name: 'Sam Test', price: '40.00', checkedIn: true }], { price_paid: '40.00' })
    kits = await eventBooking(kit, henry, [{ name: 'Kit Other', price: '40.00' }], { price_paid: '40.00' })
  })

  it('L-A17: upcoming soonest first; past and cancelled (by the customer, or the whole event by the club) newest first; nothing an unpaid checkout holds; nobody else\'s', async () => {
    const list = data(await eventBookingsOf(SAM))
    expect(ids(list.upcoming)).toEqual([noCutoff, checkedIn, aufguss])
    expect(ids(list.past)).toEqual([clubCancelled, cancelledByCustomer, pastEvent])
    expect(list.past.map((b) => b.tag)).toEqual(['cancelled', 'cancelled', 'past'])
    expect([...ids(list.upcoming), ...ids(list.past)]).not.toContain(checkingOut)
    expect([...ids(list.upcoming), ...ids(list.past)]).not.toContain(kits)
    expect(customerEventBookingsOutputSchema.safeParse(list).success).toBe(true)
  })

  it('a card: the event, its times in London, the places, "1 of 2 signed" (both waivers counted), what it holds, and Add to calendar while it is to come', async () => {
    const list = data(await eventBookingsOf(SAM))
    expect(list.upcoming.find((b) => b.eventBookingId === aufguss)).toEqual({
      eventBookingId: aufguss,
      name: 'Aufguss Session with Henry',
      sanityEventId: 'aufguss-henry',
      startsAt: '2026-12-27T16:00:00+00:00',
      endsAt: '2026-12-27T18:00:00+00:00',
      places: 2,
      waivers: { signed: 1, of: 2 },
      paid: '45.00',
      tag: 'upcoming',
      calendar: { uid: `event-${aufguss}@thepaddockwellnessclub.co.uk`, title: 'Aufguss Session with Henry', startsAt: '2026-12-27T16:00:00+00:00', endsAt: '2026-12-27T18:00:00+00:00', sequence: 0 },
    })
    // An event that asks no waiver says none; a cancelled booking counts the places cancelled with it, no calendar.
    expect(list.upcoming.find((b) => b.eventBookingId === noCutoff)?.waivers).toBeNull()
    const cancelled = list.past.find((b) => b.eventBookingId === cancelledByCustomer)
    expect([cancelled?.places, cancelled?.paid, cancelled?.calendar]).toEqual([1, '80.00', null])
  })

  it("the event booking page: each place (the holder's first) with the member price and both waivers, the payment, the event's own cut-off and the cancel (whole booking, WQ196)", async () => {
    const detail = data(await eventBookingAs(aufguss, SAM))
    // W92e: each place's id, and Resend waiver email for Jim alone (still to sign, with an address, before the event).
    expect(detail.attendees).toEqual([
      { holder: true, name: 'Sam Test', email: null, price: '20.00', priceLevel: 'herd', waiverSigned: true, eventWaiverSigned: true, attendeeId: expect.any(String), resendWaiver: false, reminderToCome: false },
      // Jim signed the event's waiver at an older version: not signed now.
      { holder: false, name: 'Jim Test', email: 'jim@example.test', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: false, attendeeId: expect.any(String), resendWaiver: true, reminderToCome: false },
    ])
    const attendeeIds = await db.query<{ id: string }>(
      "SELECT ea.id FROM event_attendees ea JOIN event_bookings eb ON eb.id = ea.event_booking_id WHERE eb.id = $1 ORDER BY (ea.attendee_type = 'account_holder') DESC, ea.created_at",
      [aufguss]
    )
    expect(detail.attendees.map((place) => place.attendeeId)).toEqual(attendeeIds.map((row) => row.id))
    expect(detail.payments).toEqual([{ orderId: aufgussOrder, orderNumber: await numberOf(aufgussOrder), amount: '45.00', paidWith: ['card'], card: { brand: 'mastercard', last4: '4444', wallet: null } }])
    expect([detail.cancelUntil, detail.offers]).toEqual(['2026-12-26T16:00:00+00:00', { cancel: true }])
    expect(customerEventBookingDetailSchema.safeParse(detail).success).toBe(true)
  })

  it("Q43: the cancel closes at the event's own cut-off, or at its start when it has none; never with a place checked in, on a cancelled booking or a cancelled event", async () => {
    at('2026-12-26T15:59:59Z')
    expect(data(await eventBookingAs(aufguss, SAM)).offers.cancel).toBe(true)
    at('2026-12-26T16:00:00Z')
    expect(data(await eventBookingAs(aufguss, SAM)).offers.cancel).toBe(false)
    at(NOW)
    const open = data(await eventBookingAs(noCutoff, SAM))
    expect([open.cancelUntil, open.offers.cancel, open.attendees[0]?.waiverSigned, open.attendees[0]?.eventWaiverSigned]).toEqual(['2026-12-05T10:00:00+00:00', true, null, null])
    at('2026-12-05T10:00:00Z')
    expect(data(await eventBookingAs(noCutoff, SAM)).offers.cancel).toBe(false)
    at(NOW)
    for (const id of [checkedIn, cancelledByCustomer, clubCancelled]) expect(data(await eventBookingAs(id, SAM)).offers.cancel, id).toBe(false)
    // The cancelled booking lists the place cancelled with it, not the one cancelled before.
    expect(data(await eventBookingAs(cancelledByCustomer, SAM)).attendees.map((a) => a.name)).toEqual(['Sam Test'])
  })

  it("R1 and WQ103: another customer's, a made-up one and one an unpaid checkout holds are all not found, in the same words", async () => {
    for (const [id, as] of [
      [kits, SAM],
      [aufguss, KIT],
      [MADE_UP, SAM],
      [checkingOut, SAM],
    ] as const) {
      const answer = await eventBookingAs(id, as)
      expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual([404, 'NOT_FOUND', CUSTOMER_CANCEL_WORDS.eventBookingNotFound])
    }
  })

  it('L-A1, R12: no staff field in either answer', async () => {
    const answers: unknown[] = [data(await eventBookingsOf(SAM))]
    for (const id of [aufguss, cancelledByCustomer, clubCancelled]) answers.push(data(await eventBookingAs(id, SAM)))
    for (const answer of answers) {
      const text = JSON.stringify(answer)
      for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
      expect(text).not.toContain(jo)
    }
  })

  // Last in this describe: it adds bookings the lists above don't expect.
  it("W92e: Resend waiver email only for a guest still to sign (either waiver the event asks), with an address, on a booking still to come; never the holder's place or a cancelled one", async () => {
    const asks = await event('Smoke Night', '2026-12-20T18:00:00', { has_extra_waiver: true, extra_waiver_version: 'ew-2' })
    const ahead = await eventBooking(sam, asks, [
      { name: 'Sam Test', price: '40.00', signed: false },
      { name: 'Ann Guest', email: 'ann@example.test', price: '40.00', signed: true, eventSigned: 'ew-1' },
      { name: 'Bea Done', email: 'bea@example.test', price: '40.00', signed: true, eventSigned: 'ew-2' },
      { name: 'Kim Nomail', price: '40.00' },
      { name: 'Flo Gone', email: 'flo@example.test', price: '40.00', cancelledAt: '2026-11-05T10:00:00Z' },
    ])
    const flags = async (id: string) => data(await eventBookingAs(id, SAM)).attendees.map((place) => [place.name, place.resendWaiver])
    // Ann signed the event's own waiver at an older version: still to sign. Flo's place is cancelled: not listed.
    expect(await flags(ahead)).toEqual([
      ['Sam Test', false],
      ['Ann Guest', true],
      ['Bea Done', false],
      ['Kim Nomail', false],
    ])
    const autumn = await event('Autumn Smoke', '2026-11-02T18:00:00')
    const over = await eventBooking(sam, autumn, [{ name: 'Sam Test', price: '40.00', signed: true }, { name: 'Pat Late', email: 'pat@example.test', price: '40.00' }])
    expect(await flags(over)).toEqual([
      ['Sam Test', false],
      ['Pat Late', false],
    ])
    // A cancelled booking, and one whose event the club called off: nothing to send.
    expect((await flags(cancelledByCustomer)).every(([, resend]) => resend === false)).toBe(true)
    const calledOff = await event('Called Off Too', '2026-12-21T18:00:00', { cancelled_at: '2026-11-08T10:00:00Z', cancel_reason: STAFF_REASON })
    const offBooking = await eventBooking(sam, calledOff, [{ name: 'Sam Test', price: '40.00' }, { name: 'Dot Guest', email: 'dot@example.test', price: '40.00' }])
    expect(await flags(offBooking)).toEqual([
      ['Sam Test', false],
      ['Dot Guest', false],
    ])
  })
})

describe('W92e: Resend waiver email on a session booking (the place read, resendWaiver)', () => {
  it('only for a guest still to sign, with an address, on a booking still to come (Payment needed too); never the holder, a signed guest, one with no address, a past or cancelled booking', async () => {
    at(NOW)
    const flags = async (id: string) => data(await bookingAs(id, SAM)).places.map((place) => [place.name, place.resendWaiver])
    const ahead = await booking(sam, '2026-12-02T10:00:00', [
      { name: 'Sam Test', email: 'sam@example.test' },
      { name: 'Ann Guest', email: 'ann@example.test' },
      { name: 'Mae Signed', email: 'mae@example.test', signed: true },
      { name: 'Kim Nomail' },
      { name: 'Lou Blank', email: '  ' },
    ])
    expect(await flags(ahead)).toEqual([
      ['Sam Test', false],
      ['Ann Guest', true],
      ['Mae Signed', false],
      ['Kim Nomail', false],
      ['Lou Blank', false],
    ])
    const owing = await booking(sam, '2026-12-03T10:00:00', [{ name: 'Sam Test', signed: true }, { name: 'Ida Guest', email: 'ida@example.test' }], { status: 'payment_needed', payment_due_by: '2026-11-30T12:00:00Z' })
    expect(await flags(owing)).toEqual([
      ['Sam Test', false],
      ['Ida Guest', true],
    ])
    const over = await booking(sam, '2026-10-20T10:00:00', [{ name: 'Sam Test', signed: true }, { name: 'Pat Late', email: 'pat@example.test' }], { status: 'completed' })
    const cancelled = await booking(sam, '2026-12-04T10:00:00', [{ name: 'Sam Test', signed: true }, { name: 'Cal Guest', email: 'cal@example.test' }], { status: 'cancelled', cancelled_at: '2026-11-09T10:00:00Z' })
    for (const id of [over, cancelled]) expect((await flags(id)).map(([, resend]) => resend)).toEqual([false, false])
  })
})

describe('W92fg2 (WQ218): cancelClosed, when the cut-off alone stops Cancel (the page then says so, with a way to get in touch)', () => {
  // A customer of their own, so Sam's lists above never see these, each booking on a day of its own.
  const WYN = '44000000-0000-4000-8000-00000092f201'
  let wyn = ''

  beforeAll(async () => {
    await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${WYN}'); SET ROLE paddock_worker;`)
    wyn = await fixtures.customer(db, { first_name: 'Wyn', last_name: 'Late', email: 'w92fg2-wyn@example.com', auth_user_id: WYN })
  })

  /** A session booking's page read at `moment`: its tag, whether Cancel is offered, and why not. */
  const bookingAt = async (id: string, moment: string) => {
    at(moment)
    const detail = data(await bookingAs(id, WYN))
    expect(customerBookingDetailSchema.safeParse(detail).success).toBe(true)
    return [detail.tag, detail.offers.cancel, detail.cancelClosed]
  }
  /** The same for an event booking's page. */
  const eventAt = async (id: string, moment: string) => {
    at(moment)
    const detail = data(await eventBookingAs(id, WYN))
    expect(customerEventBookingDetailSchema.safeParse(detail).success).toBe(true)
    return [detail.tag, detail.offers.cancel, detail.cancelClosed]
  }

  it("a session: none while Cancel is offered, `within_24_hours` from the second after its cut-off until it starts (a private booking too); none checked in, at Payment needed, not confirmed, cancelled or past", async () => {
    const soon = await booking(wyn, '2026-11-24T10:00:00', [{ name: 'Wyn Late' }], { price_paid: '20.00' })
    expect(await bookingAt(soon, '2026-11-23T10:00:00Z')).toEqual(['upcoming', true, null])
    expect(await bookingAt(soon, '2026-11-23T10:00:01Z')).toEqual(['upcoming', false, 'within_24_hours'])
    expect(await bookingAt(soon, '2026-11-24T09:59:59Z')).toEqual(['upcoming', false, 'within_24_hours'])
    expect(await bookingAt(soon, '2026-11-24T10:00:00Z')).toEqual(['past', false, null])
    const hire = await booking(wyn, '2026-11-30T10:00:00', [{ name: 'Wyn Late' }], { price_paid: '60.00' }, 60, privateHire)
    expect(await bookingAt(hire, '2026-11-29T22:00:00Z')).toEqual(['upcoming', false, 'within_24_hours'])
    const checkedIn = await booking(wyn, '2026-11-26T10:00:00', [{ name: 'Wyn Late', signed: true }], { price_paid: '20.00', checked_in_at: '2026-11-26T09:40:00Z' })
    expect(await bookingAt(checkedIn, '2026-11-26T09:45:00Z')).toEqual(['upcoming', false, null])
    const owing = await booking(wyn, '2026-11-27T10:00:00', [{ name: 'Wyn Late' }], { status: 'payment_needed', payment_due_by: '2026-11-27T08:00:00Z' })
    expect(await bookingAt(owing, '2026-11-26T22:00:00Z')).toEqual(['payment_needed', false, null])
    const pending = await booking(wyn, '2026-11-28T10:00:00', [{ name: 'Wyn Late' }], { status: 'pending', price_paid: '20.00' })
    expect(await bookingAt(pending, '2026-11-27T22:00:00Z')).toEqual(['upcoming', false, null])
    const cancelled = await booking(wyn, '2026-11-29T10:00:00', [{ name: 'Wyn Late' }], { status: 'cancelled', price_paid: '20.00', cancelled_at: '2026-11-20T10:00:00Z' })
    expect(await bookingAt(cancelled, '2026-11-28T22:00:00Z')).toEqual(['cancelled', false, null])
  })

  it("an event: none while Cancel is offered, `after_cutoff` from its cut-off until it starts (none past); with no cut-off (Q43: its start), never; none with a place checked in, on a booking not confirmed or cancelled, or an event called off", async () => {
    const event = (name: string, starts: string, row: Record<string, unknown> = {}) =>
      fixtures.event(db, { name, starts_at: `${starts}Z`, ends_at: new Date(new Date(`${starts}Z`).getTime() + 7_200_000).toISOString(), refund_cutoff_at: null, active: false, ...row })
    const eventBooking = async (eventId: string, row: Record<string, unknown> = {}, checkedInAt: string | null = null): Promise<string> => {
      const id = await insert(db, 'event_bookings', { event_id: eventId, customer_id: wyn, places: 1, status: 'confirmed', price_paid: '30.00', ...row })
      await insert(db, 'event_attendees', { event_booking_id: id, attendee_type: 'account_holder', name: 'Wyn Late', date_of_birth: EVENT_BIRTHDAY, unit_price: '30.00', price_level: 'public', checked_in_at: checkedInAt })
      return id
    }
    const smoke = await eventBooking(await event('Smoke Ritual', '2026-12-20T18:00:00', { refund_cutoff_at: '2026-12-18T18:00:00Z' }))
    expect(await eventAt(smoke, '2026-12-18T17:59:59Z')).toEqual(['upcoming', true, null])
    expect(await eventAt(smoke, '2026-12-18T18:00:00Z')).toEqual(['upcoming', false, 'after_cutoff'])
    expect(await eventAt(smoke, '2026-12-20T17:59:59Z')).toEqual(['upcoming', false, 'after_cutoff'])
    expect(await eventAt(smoke, '2026-12-20T18:00:00Z')).toEqual(['past', false, null])
    const open = await eventBooking(await event('Open Evening', '2026-12-22T10:00:00'))
    expect(await eventAt(open, '2026-12-22T09:59:59Z')).toEqual(['upcoming', true, null])
    expect(await eventAt(open, '2026-12-22T10:00:00Z')).toEqual(['past', false, null])
    const doors = await eventBooking(await event('Doors Early', '2026-12-21T18:00:00', { refund_cutoff_at: '2026-12-19T18:00:00Z' }), {}, '2026-12-21T17:50:00Z')
    expect(await eventAt(doors, '2026-12-21T17:55:00Z')).toEqual(['upcoming', false, null])
    const held = await eventBooking(await event('Held Night', '2026-12-23T18:00:00', { refund_cutoff_at: '2026-12-21T18:00:00Z' }), { status: 'pending' })
    expect(await eventAt(held, '2026-12-22T12:00:00Z')).toEqual(['upcoming', false, null])
    const gone = await eventBooking(await event('Gone Night', '2026-12-24T18:00:00', { refund_cutoff_at: '2026-12-22T18:00:00Z' }), { status: 'cancelled', cancelled_at: '2026-12-01T10:00:00Z' })
    expect(await eventAt(gone, '2026-12-23T12:00:00Z')).toEqual(['cancelled', false, null])
    const calledOff = await eventBooking(await event('Off Night', '2026-12-26T18:00:00', { refund_cutoff_at: '2026-12-24T18:00:00Z', cancelled_at: '2026-12-01T10:00:00Z', cancel_reason: STAFF_REASON }))
    expect(await eventAt(calledOff, '2026-12-25T12:00:00Z')).toEqual(['cancelled', false, null])
  })
})

// Brief W92z2 (the W92z audit's N-screens 1): the page's WaiverNote may say "We’ll remind Jim before your session." only
// for a guest a reminder is still to be written for. Each read says so place by place (`reminderToCome`), by the
// reminder queue's own conditions (email/reminders.ts). The queue itself is run here at the moment each is due, so what
// the page promises is exactly what is then written. The other tests in this file run with no `booking_reminders` in
// ORDER_SWITCH, where the read names nobody.
describe('W92z2 (N-screens 1): reminderToCome, a guest whose reminder is still to be written', () => {
  // A customer of their own, each booking on a day of its own, in February 2027 (London on GMT: its wall clock is UTC's).
  const RAY = '44000000-0000-4000-8000-0000009222a1'
  const RAY_EMAIL = 'w92z2-ray@example.com'
  const ON = { orderSwitch: 'booking_reminders' }
  let ray = ''

  beforeAll(async () => {
    await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${RAY}'); SET ROLE paddock_worker;`)
    ray = await fixtures.customer(db, { first_name: 'Ray', last_name: 'Booker', email: RAY_EMAIL, auth_user_id: RAY })
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat.w92z2@example.test')")
    // N-emails 6: two guests with accounts of their own, Tam's with its Booking reminders tick off, Una's with it on.
    await fixtures.customer(db, { first_name: 'Tam', last_name: 'Off', email: 'tam.w92z2@example.test', booking_reminders: false })
    await fixtures.customer(db, { first_name: 'Una', last_name: 'On', email: 'una.w92z2@example.test', booking_reminders: true })
  })
  beforeEach(() => {
    vi.stubEnv('ORDER_SWITCH', 'booking_reminders')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** A session booking's places as the page reads them: [name, reminderToCome]. */
  const flags = async (id: string) => {
    const detail = data(await bookingAs(id, RAY))
    expect(customerBookingDetailSchema.safeParse(detail).success).toBe(true)
    return detail.places.map((place) => [place.name, place.reminderToCome])
  }
  const named = async (id: string) =>
    data(await bookingAs(id, RAY))
      .places.filter((place) => place.reminderToCome)
      .map((place) => place.guestId)
      .sort()
  /** The same for an event booking's places. */
  const eventFlags = async (id: string) => {
    const detail = data(await eventBookingAs(id, RAY))
    expect(customerEventBookingDetailSchema.safeParse(detail).success).toBe(true)
    return detail.attendees.map((place) => [place.name, place.reminderToCome])
  }
  const eventNamed = async (id: string) =>
    data(await eventBookingAs(id, RAY))
      .attendees.filter((place) => place.reminderToCome)
      .map((place) => place.attendeeId)
      .sort()
  /** One run of the 5-minute queue: the guests' places it writes a reminder for, of `places`. */
  const written = async (places: readonly string[]) =>
    (await queueDueReminders(db, ON)).keys
      .filter((key) => key.startsWith('guest_booking_reminder:'))
      .map((key) => key.split(':')[1] ?? '')
      .filter((place) => places.includes(place))
      .sort()
  const guestsOf = async (bookingId: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid', [bookingId])).map((row) => row.id)
  const attendeesOf = async (eventBookingId: string) => (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid', [eventBookingId])).map((row) => row.id)

  it("a session booking: only a guest the queue will write one for (an email that isn't the booker's, nor one that asked for none, nor an account's own with its Booking reminders tick off, on the booking 24 hours or more before); the queue then writes exactly those, and none is named once written", async () => {
    at(NOW)
    const ahead = await booking(ray, '2027-02-01T10:00:00', [
      { name: 'Ray Booker', email: RAY_EMAIL },
      { name: 'Jim Guest', email: 'jim.w92z2@example.test' },
      // A reminder isn't only about the waiver: a guest who has signed is still reminded.
      { name: 'Mae Signed', email: 'mae.w92z2@example.test', signed: true },
      { name: 'Kim Nomail' },
      { name: 'Bob Booker', email: ' W92Z2-Ray@Example.com ' },
      { name: 'Cat Stopped', email: ' Cat.W92z2@Example.test' },
      { name: 'Tam Off', email: 'TAM.w92z2@example.test ' },
      { name: 'Una On', email: 'una.w92z2@example.test' },
    ])
    expect(await flags(ahead)).toEqual([
      ['Ray Booker', false],
      ['Jim Guest', true],
      ['Mae Signed', true],
      ['Kim Nomail', false],
      ['Bob Booker', false],
      ['Cat Stopped', false],
      ['Tam Off', false],
      ['Una On', true],
    ])
    // 24 hours before: the queue writes for exactly the places the read named a moment earlier, and the read names none after.
    at('2027-01-31T10:00:00Z')
    const promised = await named(ahead)
    expect(promised).toHaveLength(3)
    expect(await written(await guestsOf(ahead))).toEqual(promised)
    expect((await flags(ahead)).map(([, toCome]) => toCome)).toEqual([false, false, false, false, false, false, false, false])

    // A guest added inside the 24 hours is too late for one; the guest already on it is still owed theirs until the run.
    at(NOW)
    const grown = await booking(ray, '2027-02-05T10:00:00', [{ name: 'Ray Booker' }, { name: 'Ida Guest', email: 'ida.w92z2@example.test' }], { party_size: 3 })
    at('2027-02-04T12:00:00Z')
    await insert(db, 'booking_guests', { booking_id: grown, guest_type: 'additional_guest', guest_name: 'Dan Late', guest_email: 'dan.w92z2@example.test', date_of_birth: GUEST_BIRTHDAY, unit_price: '20.00', pay_by: 'paid', waiver_accepted: false })
    expect(await flags(grown)).toEqual([
      ['Ray Booker', false],
      ['Ida Guest', true],
      ['Dan Late', false],
    ])
    const owed = await named(grown)
    expect(await written(await guestsOf(grown))).toEqual(owed)
    expect((await flags(grown)).map(([, toCome]) => toCome)).toEqual([false, false, false])
  })

  it('none on a booking no reminder is owed on (made inside its 24 hours, Payment needed, cancelled), as the queue then writes none; and none while ORDER_SWITCH does not name `booking_reminders`', async () => {
    at(NOW)
    const withJim = (email: string) => [{ name: 'Ray Booker' }, { name: 'Jim Guest', email }]
    const late = await booking(ray, '2027-02-08T10:00:00', withJim('jim.late@example.test'), { created_at: '2027-02-07T12:00:00Z' })
    const owing = await booking(ray, '2027-02-09T10:00:00', withJim('jim.owing@example.test'), { status: 'payment_needed', payment_due_by: '2027-02-08T12:00:00Z' })
    const cancelled = await booking(ray, '2027-02-10T10:00:00', withJim('jim.cancelled@example.test'), { status: 'cancelled', cancelled_at: '2026-11-09T10:00:00Z' })
    const fine = await booking(ray, '2027-02-11T10:00:00', withJim('jim.fine@example.test'))
    for (const id of [late, owing, cancelled]) expect(await flags(id)).toEqual([['Ray Booker', false], ['Jim Guest', false]])
    expect(await flags(fine)).toEqual([['Ray Booker', false], ['Jim Guest', true]])

    // The switch naming other kinds, or nothing: the read names nobody.
    for (const value of ['customer_details,website_flows', '']) {
      vi.stubEnv('ORDER_SWITCH', value)
      expect(await flags(fine)).toEqual([['Ray Booker', false], ['Jim Guest', false]])
    }
    vi.stubEnv('ORDER_SWITCH', 'booking_reminders')

    // The queue agrees, an hour into each one's 24 hours.
    for (const [id, moment] of [
      [late, '2027-02-07T11:00:00Z'],
      [owing, '2027-02-08T11:00:00Z'],
      [cancelled, '2027-02-09T11:00:00Z'],
    ] as const) {
      at(moment)
      expect(await written(await guestsOf(id))).toEqual([])
    }
    // And for the one that is owed, it writes the place the read named.
    at('2027-02-10T11:00:00Z')
    const promised = await named(fine)
    expect(promised).toHaveLength(1)
    expect(await written(await guestsOf(fine))).toEqual(promised)

    // One the queue never reached (say reminders were off through its 24 hours): still to come up to its start, where
    // a run would still write it; from its start, no longer, and a run writes none.
    at(NOW)
    const missed = await booking(ray, '2027-02-12T10:00:00', withJim('jim.missed@example.test'))
    at('2027-02-12T09:59:59Z')
    expect(await named(missed)).toHaveLength(1)
    at('2027-02-12T10:00:00Z')
    expect(await named(missed)).toEqual([])
    expect(await written(await guestsOf(missed))).toEqual([])
  })

  it("an event booking: the same for each place on it: a guest's, with an email that isn't the booker's nor one that asked for none, not cancelled, on it 24 hours or more before; none on a cancelled booking, a cancelled event, a booking made inside the 24 hours or an event moved to its time inside them", async () => {
    at(NOW)
    const event = (name: string, starts: string, row: Record<string, unknown> = {}) =>
      fixtures.event(db, { name, starts_at: `${starts}Z`, ends_at: new Date(new Date(`${starts}Z`).getTime() + 7_200_000).toISOString(), refund_cutoff_at: null, active: false, ...row })
    type Attending = { name: string; email?: string; cancelledAt?: string; createdAt?: string }
    const eventBooking = async (eventId: string, places: Attending[], row: Record<string, unknown> = {}): Promise<string> => {
      const id = await insert(db, 'event_bookings', { event_id: eventId, customer_id: ray, places: places.filter((place) => !place.cancelledAt).length, status: 'confirmed', price_paid: '0.00', ...row })
      for (const [i, place] of places.entries()) {
        await insert(db, 'event_attendees', {
          event_booking_id: id,
          attendee_type: i === 0 ? 'account_holder' : 'guest',
          name: place.name,
          email: place.email ?? null,
          date_of_birth: EVENT_BIRTHDAY,
          unit_price: '30.00',
          price_level: 'public',
          cancelled_at: place.cancelledAt ?? null,
          created_at: place.createdAt ?? `2026-11-01T09:00:0${i}Z`,
        })
      }
      return id
    }
    const moon = await eventBooking(await event('W92z2 Moon', '2027-02-15T19:00:00'), [
      { name: 'Ray Booker', email: RAY_EMAIL },
      { name: 'Jim Guest', email: 'jim.moon@example.test' },
      { name: 'Bob Booker', email: RAY_EMAIL.toUpperCase() },
      { name: 'Cat Stopped', email: 'CAT.w92z2@example.test' },
      { name: 'Cal Gone', email: 'cal.moon@example.test', cancelledAt: '2026-11-05T10:00:00Z' },
      { name: 'Dan Late', email: 'dan.moon@example.test', createdAt: '2027-02-15T08:00:00Z' },
      { name: 'Kim Nomail' },
      { name: 'Tam Off', email: ' Tam.W92z2@example.test' },
      { name: 'Una On', email: 'UNA.w92z2@example.test' },
    ])
    expect((await eventFlags(moon)).filter(([, toCome]) => toCome).map(([name]) => name)).toEqual(['Jim Guest', 'Una On'])
    at('2027-02-14T19:00:00Z')
    const promised = await eventNamed(moon)
    expect(promised).toHaveLength(2)
    expect(await written(await attendeesOf(moon))).toEqual(promised)
    expect(await eventNamed(moon)).toEqual([])

    at(NOW)
    const gone = await eventBooking(await event('W92z2 Gone', '2027-02-18T19:00:00'), [{ name: 'Ray Booker' }, { name: 'Jim Guest', email: 'jim.gone@example.test' }], { status: 'cancelled', cancelled_at: '2026-11-09T10:00:00Z' })
    const calledOff = await eventBooking(await event('W92z2 Off', '2027-02-20T19:00:00', { cancelled_at: '2026-11-08T10:00:00Z', cancel_reason: STAFF_REASON }), [{ name: 'Ray Booker' }, { name: 'Jim Guest', email: 'jim.off@example.test' }])
    for (const id of [gone, calledOff]) expect(await eventNamed(id)).toEqual([])
    vi.stubEnv('ORDER_SWITCH', '')
    const sun = await eventBooking(await event('W92z2 Sun', '2027-02-22T19:00:00'), [{ name: 'Ray Booker' }, { name: 'Jim Guest', email: 'jim.sun@example.test' }])
    expect(await eventNamed(sun)).toEqual([])
    vi.stubEnv('ORDER_SWITCH', 'booking_reminders')
    expect(await eventNamed(sun)).toHaveLength(1)
    // Still to come up to the event's start (a run then would still write it); from its start, no longer.
    at('2027-02-22T18:59:59Z')
    expect(await eventNamed(sun)).toHaveLength(1)
    at('2027-02-22T19:00:00Z')
    expect(await eventNamed(sun)).toEqual([])
    expect(await written(await attendeesOf(sun))).toEqual([])
    at(NOW)

    // On the event's time as it now stands 24 hours or more before: not a booking made inside them, nor one whose event
    // was moved to its time inside them; an edit that left the times alone changes nothing. The queue agrees with each.
    const pair = (email: string) => [{ name: 'Ray Booker' }, { name: 'Jim Guest', email }]
    const hours = (starts: string, add: number) => new Date(new Date(`${starts}Z`).getTime() + add * 3_600_000).toISOString()
    const edited = (eventId: string, when: string, before: string, after: string) =>
      insert(db, 'audit_log', {
        at: when,
        actor_type: 'staff',
        action: 'event.details_set',
        entity_type: 'event',
        entity_id: eventId,
        details: { before: { starts_at: hours(before, 0), ends_at: hours(before, 2) }, after: { starts_at: hours(after, 0), ends_at: hours(after, 2) } },
      })
    const lastMinute = await eventBooking(await event('W92z2 Last', '2027-02-24T19:00:00'), pair('jim.last@example.test'), { created_at: '2027-02-23T20:00:00Z' })
    const shiftedEvent = await event('W92z2 Shifted', '2027-02-26T19:00:00')
    const shifted = await eventBooking(shiftedEvent, pair('jim.shifted@example.test'))
    await edited(shiftedEvent, '2027-02-25T20:00:00Z', '2027-02-27T19:00:00', '2027-02-26T19:00:00')
    const renamedEvent = await event('W92z2 Renamed', '2027-02-28T19:00:00')
    const renamed = await eventBooking(renamedEvent, pair('jim.renamed@example.test'))
    await edited(renamedEvent, '2027-02-27T20:00:00Z', '2027-02-28T19:00:00', '2027-02-28T19:00:00')
    for (const id of [lastMinute, shifted]) expect(await eventNamed(id)).toEqual([])
    expect(await eventNamed(renamed)).toHaveLength(1)
    for (const [id, moment] of [
      [lastMinute, '2027-02-23T21:00:00Z'],
      [shifted, '2027-02-25T21:00:00Z'],
    ] as const) {
      at(moment)
      expect(await written(await attendeesOf(id))).toEqual([])
    }
    at('2027-02-27T21:00:00Z')
    const owed = await eventNamed(renamed)
    expect(owed).toHaveLength(1)
    expect(await written(await attendeesOf(renamed))).toEqual(owed)
  })
})
