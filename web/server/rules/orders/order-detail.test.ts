import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as detailRoute } from '@/app/api/v1/staff/orders/[orderId]/detail/route'
import { orderDetailRouteOutputSchema, type OrderDetailRouteOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { STAFF_ADMIN_WORDS } from '@/server/rules/staff/failure-messages'
import { ADMIN_TEST_KEY, pressRoute, type AdminAnswer } from '@/server/rules/testing/admin-routes'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { staffAppDir } from '@/server/rules/testing/staff-app-dir'
import { ORDER_DETAIL_WORDS } from './admin-failure-messages'
import { cardPartLabel } from './order-detail'

vi.setConfig({ testTimeout: 60_000 })

// Brief W91a (items 3, 4 and 5): an order as the staff Orders page opens it, through the real route on the live
// schema. Each live test order of 2 and 4 Dec (PAD-10046 to PAD-10059) is made here in its own shape, read from the
// live database: its lines add up to its total and its money parts to what was paid (item 3's and item 4's sums,
// worked out here from the answer, and the answer's own two flags). Then the shapes no test order has: add-ons an older
// order counted inside its session line, Add Guest's later line and its add-ons, add-ons bought on their own,
// membership credits, a discount code, cash handed back, card refunds, the membership's own payment (Q40), store credit
// given back, a legacy order whose lines fall short (PAD-10002's shape); the refusals and the staff check.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))

const JO = 'jo@example.com'
const TIA = 'tia@example.com'
const INA = 'ina@example.com'
const NOBODY = 'nobody@example.com'
const WORDS = ORDER_DETAIL_WORDS
const INACTIVE = STAFF_ADMIN_WORDS.staffAccess.staffAccountInactiveAskAdminReactivate
const NO_STAFF_ROW = STAFF_ADMIN_WORDS.staffAccess.noStaffRecordMatchesLoggedIn(NOBODY)
const UNKNOWN_ID = '10000000-0000-4000-8000-000000000f91'
const VISA = { brand: 'visa', last4: '4242', wallet: null }
const ADDRESS = { name: 'Sam Test', line1: '1 Mill Lane', line2: null, city: 'Hebden Bridge', postcode: 'HX7 8AA', country: 'GB' }
const GIFT_CODE = 'PADK-7QXR-8FZJ'

let database: TestDatabase
let db: Db
let sam = ''
let contrast = ''
let band = ''
let hoodieM = ''
let knoll = ''
let passType = ''
let pass = ''
let plan = ''
let membership = ''

beforeAll(async () => {
  process.env.STAFF_API_KEY = ADMIN_TEST_KEY
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
})
afterAll(() => database.stop())

/** Jo (admin), Tia (staff, no switches) and Ina (inactive); Sam; Contrast Therapy and its band; a hoodie; an add-on; a 10-session pass and a plan, each Sam's. */
beforeEach(async () => {
  await database.pg.exec(
    'RESET ROLE; TRUNCATE audit_log, api_idempotency, store_credit_transactions, gift_card_redemptions, gift_cards, event_attendees, event_bookings, events, addon_order_lines, addons, booking_guests, order_line_items, orders, bookings, sessions, product_variants, products, customer_session_passes, session_pass_types, service_types, session_bands, customer_memberships, membership_plans, customers, staff CASCADE; SET ROLE paddock_worker;'
  )
  made = 0
  days = 0
  await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: JO, can_issue_refunds: true, can_manage_pricing: true })
  await insert(db, 'staff', { role: 'staff', first_name: 'Tia', last_name: 'Team', email: TIA })
  await insert(db, 'staff', { role: 'staff', first_name: 'Ina', last_name: 'Gone', email: INA, active: false })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'sam@example.com' })
  contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy' })
  band = await fixtures.band(db)
  const hoodie = await insert(db, 'products', { name: 'Paddock Hoodie' })
  hoodieM = await insert(db, 'product_variants', { product_id: hoodie, size: 'M', sku: 'HOOD-M', stock_quantity: 5 })
  knoll = await insert(db, 'addons', { name: 'High Brown Knoll', sku: 'HBK', base_price: '5.00' })
  passType = await fixtures.passType(db, { name: '10 Session - All-Access', price: '70.00', sessions_included: 10 })
  pass = await fixtures.pass(db, { customer_id: sam, pass_type_id: passType })
  plan = await fixtures.plan(db, { name: 'Core Monthly' })
  membership = await fixtures.membership(db, { customer_id: sam, plan_id: plan })
})

/** Each row a second after the last, so the lines' order is the order they were written in. */
let made = 0
const at = () => new Date(Date.UTC(2026, 11, 2, 10, 0, made++)).toISOString()
/** A day of its own for each booking (a customer may hold one booking a day). */
let days = 0
const nextDay = () => `2026-12-${String(10 + days++).padStart(2, '0')}`

const order = (row: Record<string, unknown>) => insert(db, 'orders', { customer_id: sam, payment_status: 'paid', order_source: 'online', created_at: at(), ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, created_at: at(), ...row })
/** A website card payment as T2 records it: the PaymentIntent and the card that paid. */
const website = (card: Record<string, unknown> = VISA) => ({ stripe_payment_intent_id: `pi_${made}`, reader_payment: JSON.stringify({ method: 'website', payment_intent_id: `pi_${made}`, card }) })

interface Place {
  name: string
  type: 'account_holder' | 'additional_guest'
  price: string | null
  payBy: 'paid' | 'session_pass_credit' | 'membership_credit' | null
}
const holderPlace = (price: string, payBy: Place['payBy'] = 'paid'): Place => ({ name: 'Sam Test', type: 'account_holder', price, payBy })
const guestPlace = (price: string, payBy: Place['payBy'] = 'paid'): Place => ({ name: 'Alex Guest', type: 'additional_guest', price, payBy })

/** A Contrast Therapy booking at 10:00 on a day of its own, with its places, and its line on `orderId`. */
async function bookingLine(orderId: string, linePrice: string, places: Place[], row: Record<string, unknown> = {}): Promise<{ bookingId: string; lineId: string; start: string }> {
  const day = nextDay()
  const start = `${day} 10:00:00+00`
  const session = await fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: start, end_time: `${day} 11:00:00+00` })
  const bookingId = await fixtures.booking(db, { session_id: session, customer_id: sam, party_size: places.length, price_paid: linePrice, start_time: start, end_time: `${day} 11:00:00+00`, ...row })
  for (const place of places) await insert(db, 'booking_guests', { booking_id: bookingId, guest_type: place.type, guest_name: place.name, unit_price: place.price, pay_by: place.payBy, created_at: at() })
  const lineId = await line(orderId, { item_type: 'booking', booking_id: bookingId, unit_price: linePrice, line_total: linePrice })
  return { bookingId, lineId, start: new Date(start.replace(' ', 'T').replace('+00', 'Z')).toISOString() }
}
const addonLine = (orderId: string, bookingId: string, row: Record<string, unknown> = {}) =>
  insert(db, 'addon_order_lines', { booking_id: bookingId, addon_id: knoll, quantity: 1, price_at_purchase: '5.00', sku_at_purchase: 'HBK', redemption_source: 'paid', order_id: orderId, created_at: at(), ...row })
const hoodieLine = (orderId: string, row: Record<string, unknown> = {}) => line(orderId, { item_type: 'product', product_variant_id: hoodieM, unit_price: '55.00', line_total: '55.00', fulfillment_status: 'pending', ...row })
const placeShape = (place: Place) => ({ name: place.name, guest_type: place.type, unit_price: place.price, pay_by: place.payBy })

const detail = (orderId: string, email: string | null = JO): Promise<AdminAnswer<OrderDetailRouteOutput>> => pressRoute<OrderDetailRouteOutput>(detailRoute, 'GET', { email, params: { orderId } })
const refusedWith = (answer: AdminAnswer) => ({ status: answer.status, reason: answer.reason, words: answer.error?.message })
/** The answer, checked against the contract the staff app's types are printed from. */
async function read(orderId: string): Promise<OrderDetailRouteOutput> {
  const answer = await detail(orderId)
  expect(answer.status).toBe(200)
  return orderDetailRouteOutputSchema.parse(answer.data)
}

const pence = (value: string | null): number => Math.round(Number(value ?? '0') * 100)
const MONEY_PARTS = new Set(['card', 'gift_card', 'store_credit', 'cash'])
/**
 * Item 3's and item 4's sums, worked out here from what the page shows: each line's figure against the order's total,
 * and each money part against the total less the discount; with the answer's own two flags.
 */
function sums(answer: OrderDetailRouteOutput) {
  const lines = answer.lines.reduce((sum, row) => sum + pence(row.counts_for), 0)
  const paid = answer.payments.filter((part) => MONEY_PARTS.has(part.kind)).reduce((sum, part) => sum + pence(part.amount), 0)
  return {
    linesAddUp: lines === pence(answer.order_total) && pence(answer.lines_total) === lines,
    partsAddUp: paid === pence(answer.order_total) - pence(answer.discount_amount) && pence(answer.paid_total) === paid,
    flags: [answer.lines_add_up, answer.paid_adds_up],
  }
}
const ADDS_UP = { linesAddUp: true, partsAddUp: true, flags: [true, true] }
const shown = (answer: OrderDetailRouteOutput) => answer.lines.map((row) => [row.item_type, row.item_name, row.counts_for])
const part = (kind: string, label: string, fields: { amount?: string; count?: number; refunded?: string; card?: Record<string, unknown> } = {}) => ({
  kind,
  label,
  amount: fields.amount ?? null,
  count: fields.count ?? null,
  refunded: fields.refunded ?? null,
  card: fields.card ?? null,
})

describe('every live test order: each line listed, the lines add up to the total, the parts to what was paid (brief items 3 to 5)', () => {
  it('PAD-10046: a hoodie for delivery with Standard postage, by card: the delivery block with the address, the charge its own line', async () => {
    const id = await order({ order_number: 10046, order_total: '60.00', payment_method: 'card', shipping_address: JSON.stringify(ADDRESS), ...website() })
    await hoodieLine(id)
    await line(id, { item_type: 'postage', unit_price: '5.00', line_total: '5.00' })
    await insert(db, 'audit_log', { actor_type: 'customer', action: 'order.create', entity_type: 'order', entity_id: id, details: JSON.stringify({ postage: { amount: 5, method: 'standard' } }) })
    const answer = await read(id)
    expect(answer.order_number).toBe('PAD-10046')
    expect(shown(answer)).toEqual([
      ['product', 'Paddock Hoodie (M)', '55.00'],
      ['postage', 'Postage (Standard)', '5.00'],
    ])
    expect(answer.lines[0]?.fulfillment_status).toBe('pending')
    expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '60.00', refunded: '0.00', card: VISA })])
    expect(answer.delivery).toEqual({ method: 'delivery', address: ADDRESS, postage: 'standard', charge: '5.00' })
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10048 (and PAD-10050): two places paid by card: the booking line lists both, each with how it was paid', async () => {
    const id = await order({ order_number: 10048, order_total: '35.00', payment_method: 'card', ...website() })
    const places = [holderPlace('17.50'), guestPlace('17.50')]
    const { lineId, start } = await bookingLine(id, '35.00', places)
    const answer = await read(id)
    expect(shown(answer)).toEqual([['booking', 'Session: Contrast Therapy', '35.00']])
    expect(answer.lines[0]).toMatchObject({ id: lineId, source: 'order_line', places: places.map(placeShape), session_start: start, places_on_order: null })
    expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '35.00', refunded: '0.00', card: VISA })])
    expect(answer.delivery).toBeNull()
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10051: two places paid with store credit', async () => {
    const id = await order({ order_number: 10051, order_total: '40.00', payment_method: 'store_credit' })
    const places = [holderPlace('20.00'), guestPlace('20.00')]
    await bookingLine(id, '40.00', places)
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-40.00', balance_after: '0.00', reason: 'redemption', order_id: id })
    const answer = await read(id)
    expect(answer.lines[0]?.places).toEqual(places.map(placeShape))
    expect(answer.payments).toEqual([part('store_credit', WORDS.storeCredit, { amount: '40.00' })])
    expect(answer.given_back_as_store_credit).toBe('0.00')
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10052: a gift card bought by card', async () => {
    const id = await order({ order_number: 10052, order_total: '40.00', payment_method: 'card', ...website() })
    const giftCard = await insert(db, 'gift_cards', { code: 'PADK-BOUG-HT01', type: 'monetary', original_value: '40.00', remaining_balance: '40.00', origin: 'customer_purchase', expiry_date: '2031-12-02' })
    await line(id, { item_type: 'gift_card', gift_card_id: giftCard, unit_price: '40.00', line_total: '40.00' })
    const answer = await read(id)
    expect(shown(answer)).toEqual([['gift_card', 'Gift Card (PADK-BOUG-HT01)', '40.00']])
    expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '40.00', refunded: '0.00', card: VISA })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10053: a pass-credit place with a £5 add-on and a hoodie to collect, paid £40 by gift card and £20 by card: every line, every part', async () => {
    const id = await order({ order_number: 10053, order_total: '60.00', payment_method: 'split', ...website() })
    const places = [holderPlace('20.00', 'session_pass_credit')]
    const { bookingId, lineId } = await bookingLine(id, '0.00', places, { redemption_source: 'session_pass_credit', redeemed_session_pass_id: pass })
    await hoodieLine(id)
    const addonId = await addonLine(id, bookingId)
    const giftCard = await insert(db, 'gift_cards', { code: GIFT_CODE, type: 'monetary', original_value: '40.00', remaining_balance: '0.00', origin: 'customer_purchase', expiry_date: '2031-12-02' })
    await insert(db, 'gift_card_redemptions', { gift_card_id: giftCard, order_id: id, amount_used: '40.00' })
    const answer = await read(id)
    // The add-on (counted in the total, never listed before W91a) straight after its booking's line.
    expect(shown(answer)).toEqual([
      ['booking', 'Session: Contrast Therapy', '0.00'],
      ['addon', 'High Brown Knoll', '5.00'],
      ['product', 'Paddock Hoodie (M)', '55.00'],
    ])
    expect(answer.lines[0]?.places).toEqual(places.map(placeShape))
    expect(answer.lines[1]).toMatchObject({ id: addonId, source: 'addon_line', under_line_id: lineId, booking_id: bookingId, addon_redemption_source: 'paid', addon_removed_at: null, addon_in_session_line: false, places: null })
    expect(answer.payments).toEqual([
      part('pass_credit', '1 pass session from 10 Session - All-Access', { count: 1 }),
      part('gift_card', 'Gift card •••• 8FZJ', { amount: '40.00' }),
      part('card', 'Card · Visa •••• 4242', { amount: '20.00', refunded: '0.00', card: VISA }),
    ])
    // A gift card is named by its last four only (L12).
    expect(JSON.stringify(answer.payments)).not.toContain('PADK-7QXR')
    expect(answer.delivery).toEqual({ method: 'collection', address: null, postage: null, charge: null })
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10054: a membership by card', async () => {
    const id = await order({ order_number: 10054, order_total: '45.00', payment_method: 'card', ...website() })
    await line(id, { item_type: 'membership', membership_plan_id: plan, unit_price: '45.00', line_total: '45.00' })
    const answer = await read(id)
    expect(shown(answer)).toEqual([['membership', 'Core Monthly', '45.00']])
    expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '45.00', refunded: '0.00', card: VISA })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10055: a £0 Book now on a pass credit: nothing paid, one pass session', async () => {
    const id = await order({ order_number: 10055, order_total: '0.00', payment_method: null })
    const places = [holderPlace('15.00', 'session_pass_credit')]
    await bookingLine(id, '0.00', places, { redemption_source: 'session_pass_credit', redeemed_session_pass_id: pass })
    const answer = await read(id)
    expect(shown(answer)).toEqual([['booking', 'Session: Contrast Therapy', '0.00']])
    expect(answer.payments).toEqual([part('pass_credit', '1 pass session from 10 Session - All-Access', { count: 1 })])
    expect(answer.paid_total).toBe('0.00')
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10056: two places at an event by card', async () => {
    const id = await order({ order_number: 10056, order_total: '50.00', payment_method: 'card', ...website() })
    const event = await fixtures.event(db, { name: 'Full Moon Sauna', starts_at: '2026-12-20 19:00:00+00', ends_at: '2026-12-20 21:00:00+00', refund_cutoff_at: '2026-12-19 19:00:00+00' })
    const eventBooking = await insert(db, 'event_bookings', { event_id: event, customer_id: sam, places: 2, price_paid: '50.00' })
    await insert(db, 'event_attendees', { event_booking_id: eventBooking, attendee_type: 'account_holder', name: 'Sam Test', unit_price: '25.00', price_level: 'public' })
    await insert(db, 'event_attendees', { event_booking_id: eventBooking, attendee_type: 'guest', name: 'Alex Guest', unit_price: '25.00', price_level: 'public' })
    await line(id, { item_type: 'event', event_booking_id: eventBooking, quantity: 2, unit_price: '25.00', line_total: '50.00' })
    const answer = await read(id)
    expect(answer.lines.map((row) => [row.item_type, row.counts_for, row.event_attendees?.length])).toEqual([['event', '50.00', 2]])
    expect(answer.lines[0]?.item_name).toContain('Full Moon Sauna')
    expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '50.00', refunded: '0.00', card: VISA })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('PAD-10057 and PAD-10059 (4 Dec): a 10-session pass by card', async () => {
    for (const number of [10057, 10059]) {
      const id = await order({ order_number: number, order_total: '70.00', payment_method: 'card', ...website() })
      await line(id, { item_type: 'session_pass', session_pass_type_id: passType, unit_price: '70.00', line_total: '70.00' })
      const answer = await read(id)
      expect(answer.order_number).toBe(`PAD-${number}`)
      expect(shown(answer)).toEqual([['session_pass', '10 Session - All-Access', '70.00']])
      expect(answer.payments).toEqual([part('card', 'Card · Visa •••• 4242', { amount: '70.00', refunded: '0.00', card: VISA })])
      expect(sums(answer)).toEqual(ADDS_UP)
    }
  })
})

describe('the shapes no test order has', () => {
  it('an order written before W05c counted its paid add-on inside the session line: the add-on is listed, and adds nothing more', async () => {
    const id = await order({ order_total: '25.00', payment_method: 'cash', order_source: 'staff_created' })
    const { bookingId } = await bookingLine(id, '25.00', [holderPlace('20.00')])
    await addonLine(id, bookingId)
    const answer = await read(id)
    expect(shown(answer)).toEqual([
      ['booking', 'Session: Contrast Therapy', '25.00'],
      ['addon', 'High Brown Knoll', '0.00'],
    ])
    expect(answer.lines[1]?.addon_in_session_line).toBe(true)
    expect(answer.payments).toEqual([part('cash', WORDS.cash, { amount: '25.00', refunded: '0.00' })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it("Add Guest's own order: its line names the order that lists the places, and its add-on sits under it", async () => {
    const first = await order({ order_number: 20001, order_total: '20.00', payment_method: 'card', ...website() })
    const { bookingId } = await bookingLine(first, '20.00', [holderPlace('20.00'), guestPlace('20.00')])
    const later = await order({ order_number: 20002, order_total: '24.00', payment_method: 'store_credit', order_source: 'staff_created' })
    const laterLine = await line(later, { item_type: 'booking', booking_id: bookingId, unit_price: '20.00', line_total: '20.00' })
    await addonLine(later, bookingId, { price_at_purchase: '4.00' })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-24.00', balance_after: '0.00', reason: 'redemption', order_id: later, booking_id: bookingId })
    const answer = await read(later)
    expect(shown(answer)).toEqual([
      ['booking', 'Session: Contrast Therapy', '20.00'],
      ['addon', 'High Brown Knoll', '4.00'],
    ])
    expect(answer.lines[0]).toMatchObject({ places: null, places_on_order: 'PAD-20001' })
    expect(answer.lines[1]?.under_line_id).toBe(laterLine)
    expect(answer.payments).toEqual([part('store_credit', WORDS.storeCredit, { amount: '24.00' })])
    expect(sums(answer)).toEqual(ADDS_UP)
    // The first order's line still lists the places.
    expect((await read(first)).lines[0]?.places?.map((place) => place.name)).toEqual(['Sam Test', 'Alex Guest'])
  })

  it('add-ons bought on their own (no line for the booking on this order): listed last, under nothing here', async () => {
    const first = await order({ order_total: '20.00', payment_method: 'cash' })
    const { bookingId } = await bookingLine(first, '20.00', [holderPlace('20.00')])
    const alone = await order({ order_total: '8.00', payment_method: 'cash', order_source: 'staff_created' })
    await addonLine(alone, bookingId, { price_at_purchase: '4.00', quantity: 2 })
    const answer = await read(alone)
    expect(shown(answer)).toEqual([['addon', 'High Brown Knoll', '8.00']])
    expect(answer.lines[0]).toMatchObject({ quantity: 2, unit_price: '4.00', line_total: '8.00', under_line_id: null })
    expect(answer.payments).toEqual([part('cash', WORDS.cash, { amount: '8.00', refunded: '0.00' })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('membership credits: a place and an add-on, each counted from the plan they came from, adding nothing to the total', async () => {
    const id = await order({ order_total: '0.00', payment_method: null, order_source: 'staff_created' })
    const { bookingId } = await bookingLine(id, '0.00', [holderPlace('20.00', 'membership_credit')], { redemption_source: 'membership_credit', redeemed_membership_id: membership })
    await addonLine(id, bookingId, { redemption_source: 'membership_credit', redeemed_membership_id: membership })
    const answer = await read(id)
    expect(shown(answer)).toEqual([
      ['booking', 'Session: Contrast Therapy', '0.00'],
      ['addon', 'High Brown Knoll', '0.00'],
    ])
    expect(answer.payments).toEqual([part('membership_credit', '1 membership credit from Core Monthly', { count: 1 }), part('addon_credit', '1 add-on credit from Core Monthly', { count: 1 })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('a discount code (PAD-10028, a staff code taking all of a £45 membership): the parts add up to the total less the discount', async () => {
    const id = await order({ order_number: 10028, order_total: '45.00', discount_amount: '45.00', promo_code: 'TPWCSTAFF', payment_method: 'cash', order_source: 'staff_created' })
    await line(id, { item_type: 'membership', membership_plan_id: plan, unit_price: '45.00', line_total: '45.00', discount_amount: '45.00' })
    const answer = await read(id)
    expect(answer.payments).toEqual([part('discount', 'Discount code TPWCSTAFF', { amount: '45.00' })])
    expect(answer).toMatchObject({ order_total: '45.00', discount_amount: '45.00', paid_total: '0.00' })
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('cash handed back by a refund is shown against the cash part; a discount and a gift card come off the cash', async () => {
    const id = await order({ order_total: '40.00', discount_amount: '4.00', promo_code: 'SPRING10', payment_method: 'split', order_source: 'staff_created' })
    await hoodieLine(id, { unit_price: '40.00', line_total: '40.00' })
    const giftCard = await insert(db, 'gift_cards', { code: 'PADK-CASH-0042', type: 'monetary', original_value: '10.00', remaining_balance: '0.00', origin: 'issued_as_credit', expiry_date: '2031-12-02' })
    await insert(db, 'gift_card_redemptions', { gift_card_id: giftCard, order_id: id, amount_used: '10.00' })
    await insert(db, 'audit_log', { actor_type: 'staff', action: 'order.refund_claimed', entity_type: 'order', entity_id: id, details: JSON.stringify({ worker: true, plan: { cash: 6 } }) })
    const answer = await read(id)
    expect(answer.payments).toEqual([
      part('discount', 'Discount code SPRING10', { amount: '4.00' }),
      part('gift_card', 'Gift card •••• 0042', { amount: '10.00' }),
      part('cash', WORDS.cash, { amount: '26.00', refunded: '6.00' }),
    ])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('card refunds are shown against the card part: a saved card and the card reader, each in the Paid By words', async () => {
    const saved = await order({ order_total: '55.00', payment_method: 'card', order_source: 'staff_created', stripe_payment_intent_id: 'pi_saved', reader_payment: JSON.stringify({ method: 'card' }) })
    await hoodieLine(saved, { card_refunded_amount: '20.00', refunded_at: '2026-12-03 10:00:00+00', refund_method: 'card' })
    const reader = await order({ order_total: '55.00', payment_method: 'reader', order_source: 'staff_created', stripe_payment_intent_id: 'pi_reader', reader_payment: JSON.stringify({ method: 'reader', payment_intent_id: 'pi_reader' }) })
    const readerLine = await hoodieLine(reader)
    const { bookingId } = await bookingLine(reader, '0.00', [holderPlace('20.00', 'session_pass_credit')], { redeemed_session_pass_id: pass })
    await addonLine(reader, bookingId, { removed_at: '2026-12-03 10:00:00+00', refunded_amount: '5.00', card_refunded_amount: '5.00', refund_method: 'card' })
    await db.query("UPDATE orders SET order_total = '60.00' WHERE id = $1", [reader])
    const savedAnswer = await read(saved)
    expect(savedAnswer.payments).toEqual([part('card', WORDS.savedCard, { amount: '55.00', refunded: '20.00' })])
    expect(sums(savedAnswer)).toEqual(ADDS_UP)
    const readerAnswer = await read(reader)
    expect(readerAnswer.payments).toEqual([part('pass_credit', '1 pass session from 10 Session - All-Access', { count: 1 }), part('card', WORDS.reader, { amount: '60.00', refunded: '5.00' })])
    // The removed add-on's own sentence is on its line; its booking's line no longer repeats it.
    const removed = readerAnswer.lines.find((row) => row.source === 'addon_line')
    expect(removed).toMatchObject({ addon_refund_summary: '1 add-on removed · £5.00 refunded (£5.00 card)', counts_for: '5.00' })
    expect(removed?.addon_removed_at).toBe('2026-12-03T10:00:00.000Z')
    expect(readerAnswer.lines.find((row) => row.item_type === 'booking')?.addon_refund_summary).toBeNull()
    expect(readerAnswer.lines[0]?.id).toBe(readerLine)
    expect(sums(readerAnswer)).toEqual(ADDS_UP)
  })

  it("a saved-card membership with a remainder charge (Q40): two card parts, the membership's own payment apart", async () => {
    const id = await order({ order_total: '100.00', payment_method: 'card', order_source: 'staff_created', stripe_payment_intent_id: 'pi_rest', reader_payment: JSON.stringify({ method: 'card', membership: { subscription_payment_intent_id: 'pi_sub' } }) })
    await line(id, { item_type: 'membership', membership_plan_id: plan, unit_price: '45.00', line_total: '45.00', card_refunded_amount: '45.00', refunded_at: '2026-12-03 10:00:00+00', refund_method: 'card' })
    await hoodieLine(id)
    const answer = await read(id)
    expect(answer.payments).toEqual([part('card', WORDS.savedCard, { amount: '55.00', refunded: '0.00' }), part('card', WORDS.membershipOwnCard, { amount: '45.00', refunded: '45.00' })])
    expect(sums(answer)).toEqual(ADDS_UP)
  })

  it('store credit given back on a refund, and store credit put back when the order was undone', async () => {
    const id = await order({ order_total: '55.00', payment_method: 'store_credit', order_source: 'staff_created' })
    await hoodieLine(id, { refunded_at: '2026-12-03 10:00:00+00', refund_method: 'credit' })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-55.00', balance_after: '0.00', reason: 'redemption', order_id: id })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '55.00', balance_after: '55.00', reason: 'refund', order_id: id })
    const answer = await read(id)
    expect(answer.payments).toEqual([part('store_credit', WORDS.storeCredit, { amount: '55.00' })])
    expect(answer.given_back_as_store_credit).toBe('55.00')
    const undone = await order({ order_total: '20.00', payment_method: 'store_credit', payment_status: 'failed' })
    await line(undone, { item_type: 'session_pass', session_pass_type_id: passType, unit_price: '20.00', line_total: '20.00' })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-20.00', balance_after: '35.00', reason: 'redemption', order_id: undone })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '20.00', balance_after: '55.00', reason: 'redemption_reversal', order_id: undone })
    expect((await read(undone)).payments).toEqual([part('store_credit', WORDS.storeCredit, { amount: '20.00', refunded: '20.00' })])
  })

  it("an order whose lines fall short of its total (PAD-10002's shape, £17.50 short) says so: never made to fit", async () => {
    const id = await order({ order_number: 10002, order_total: '62.50', payment_method: 'cash', order_source: 'staff_created' })
    await line(id, { item_type: 'membership', membership_plan_id: plan, unit_price: '45.00', line_total: '45.00' })
    const answer = await read(id)
    expect(answer).toMatchObject({ order_total: '62.50', lines_total: '45.00', lines_add_up: false, paid_total: '62.50', paid_adds_up: true })
  })

})

describe('the read: who may, and an order that is not there', () => {
  it('any active staff member reads it; an inactive one and an unknown email are refused in the staff words', async () => {
    const id = await order({ order_total: '0.00' })
    expect((await detail(id, TIA)).status).toBe(200)
    expect(refusedWith(await detail(id, INA))).toMatchObject({ status: 403, words: INACTIVE })
    expect(refusedWith(await detail(id, NOBODY))).toMatchObject({ status: 401, words: NO_STAFF_ROW })
  })

  it('an id that names no order, or is not an id, is refused NOT_FOUND in its own words', async () => {
    for (const orderId of [UNKNOWN_ID, 'not-an-id']) expect(refusedWith(await detail(orderId))).toEqual({ status: 404, reason: 'order_not_found', words: WORDS.notFound })
  })

  it('writes nothing', async () => {
    const id = await order({ order_total: '60.00', payment_method: 'card', ...website() })
    await hoodieLine(id)
    const before = await db.query('SELECT count(*)::int AS n FROM audit_log')
    await read(id)
    expect(await db.query('SELECT count(*)::int AS n FROM audit_log')).toEqual(before)
  })
})

describe('a card part in words (cardPartLabel)', () => {
  it.each([
    ['website', { brand: 'visa', last4: '4242', wallet: null }, 'Card · Visa •••• 4242'],
    ['website', { brand: 'visa', last4: '4242', wallet: 'apple_pay' }, 'Apple Pay · Visa •••• 4242'],
    ['website', { brand: 'mastercard', last4: '4444', wallet: 'google_pay' }, 'Google Pay · Mastercard •••• 4444'],
    ['website', { brand: 'amex', last4: '0005', wallet: null }, 'Card · American Express •••• 0005'],
    ['website', { brand: null, last4: null, wallet: null }, 'Card'],
    ['card', { brand: null, last4: null, wallet: null }, 'Saved card'],
    ['reader', { brand: null, last4: null, wallet: null }, 'Card reader'],
    [null, { brand: null, last4: null, wallet: null }, 'Card'],
  ] as const)('%s %o reads "%s"', (method, card, words) => {
    expect(cardPartLabel(method, card)).toBe(words)
  })
})

/** The staff app's order panel words (frontend/utils/orderDetail.ts), run on this route's real answers. */
interface PanelWords {
  placeWords(place: NonNullable<OrderDetailRouteOutput['lines'][number]['places']>[number]): string
  addonLineNote(line: OrderDetailRouteOutput['lines'][number]): string | null
  addonLineStatus(line: OrderDetailRouteOutput['lines'][number], formatWhen: (value: string) => string): string
  linesTotalWords(answer: OrderDetailRouteOutput): string
  partAmountWords(part: OrderDetailRouteOutput['payments'][number]): string
  partBackWords(part: OrderDetailRouteOutput['payments'][number]): string | null
  paidTotalWords(answer: OrderDetailRouteOutput): string
  deliveryHeading(delivery: NonNullable<OrderDetailRouteOutput['delivery']>): string
  deliveryAddressLines(delivery: NonNullable<OrderDetailRouteOutput['delivery']>): string[]
  deliveryAddressCopyText(delivery: NonNullable<OrderDetailRouteOutput['delivery']>): string
}
const panelWords = async () => (await import(/* @vite-ignore */ path.join(staffAppDir(), 'frontend/utils/orderDetail'))) as PanelWords

describe("the staff app's order panel, on this route's own answers (W91a: the real shapes, not ones made up for the screen)", () => {
  it('PAD-10053: the place on a pass credit, the add-on under it, every part with its amount, the lines and the parts adding up, Collection at the club', async () => {
    const words = await panelWords()
    const id = await order({ order_number: 10053, order_total: '60.00', payment_method: 'split', ...website() })
    const { bookingId } = await bookingLine(id, '0.00', [holderPlace('20.00', 'session_pass_credit')], { redemption_source: 'session_pass_credit', redeemed_session_pass_id: pass })
    await hoodieLine(id)
    await addonLine(id, bookingId)
    const giftCard = await insert(db, 'gift_cards', { code: GIFT_CODE, type: 'monetary', original_value: '40.00', remaining_balance: '0.00', origin: 'customer_purchase', expiry_date: '2031-12-02' })
    await insert(db, 'gift_card_redemptions', { gift_card_id: giftCard, order_id: id, amount_used: '40.00' })
    const answer = await read(id)
    const [booking, addon] = answer.lines
    expect(booking?.places?.map(words.placeWords)).toEqual(['Sam Test · account holder · pass credit'])
    if (!addon) throw new Error('no add-on line')
    expect(words.addonLineNote(addon)).toBeNull()
    expect(words.addonLineStatus(addon, (value) => `[${value}]`)).toBe('Refund via booking (Remove add-on)')
    expect(words.linesTotalWords(answer)).toBe('Lines total £60.00')
    expect(answer.payments.map((part) => [part.label, words.partAmountWords(part), words.partBackWords(part)])).toEqual([
      ['1 pass session from 10 Session - All-Access', '—', null],
      ['Gift card •••• 8FZJ', '£40.00', null],
      ['Card · Visa •••• 4242', '£20.00', null],
    ])
    expect(words.paidTotalWords(answer)).toBe('Paid £60.00')
    if (!answer.delivery) throw new Error('no delivery')
    expect(words.deliveryHeading(answer.delivery)).toBe('Collection at the club')
    expect(words.deliveryAddressLines(answer.delivery)).toEqual([])
  })

  it('PAD-10046: Delivery (Standard) with its charge and the address as the panel shows it and as Copy address copies it', async () => {
    const words = await panelWords()
    const id = await order({ order_number: 10046, order_total: '60.00', payment_method: 'card', shipping_address: JSON.stringify(ADDRESS), ...website() })
    await hoodieLine(id)
    await line(id, { item_type: 'postage', unit_price: '5.00', line_total: '5.00' })
    await insert(db, 'audit_log', { actor_type: 'customer', action: 'order.create', entity_type: 'order', entity_id: id, details: JSON.stringify({ postage: { amount: 5, method: 'standard' } }) })
    const answer = await read(id)
    if (!answer.delivery) throw new Error('no delivery')
    expect(words.deliveryHeading(answer.delivery)).toBe('Delivery (Standard) · £5.00')
    expect(words.deliveryAddressLines(answer.delivery)).toEqual(['Sam Test', '1 Mill Lane', 'Hebden Bridge HX7 8AA', 'GB'])
    expect(words.deliveryAddressCopyText(answer.delivery)).toBe('Sam Test\n1 Mill Lane\nHebden Bridge\nHX7 8AA\nGB')
    expect(words.linesTotalWords(answer)).toBe('Lines total £60.00')
    expect(words.paidTotalWords(answer)).toBe('Paid £60.00')
  })

  it("an order whose lines fall short of its total (PAD-10002's shape) shows both figures, and an add-on on a membership credit says why it adds nothing", async () => {
    const words = await panelWords()
    const id = await order({ order_number: 10002, order_total: '35.00', payment_method: 'cash' })
    const { bookingId } = await bookingLine(id, '17.50', [holderPlace('17.50')])
    await addonLine(id, bookingId, { redemption_source: 'membership_credit', price_at_purchase: '5.00' })
    const answer = await read(id)
    expect(answer.lines_add_up).toBe(false)
    expect(words.linesTotalWords(answer)).toBe("The lines add up to £17.50, but the order's total is £35.00.")
    const addon = answer.lines.find((row) => row.source === 'addon_line')
    if (!addon) throw new Error('no add-on line')
    expect(words.addonLineNote(addon)).toBe('On a membership credit: adds nothing to the total.')
  })
})
