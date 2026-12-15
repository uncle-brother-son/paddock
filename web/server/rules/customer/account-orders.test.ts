import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as orderRoute } from '@/app/api/v1/customer/orders/[orderId]/route'
import { GET as ordersRoute } from '@/app/api/v1/customer/orders/route'
import {
  customerOrderItemSchema,
  customerOrderSchema,
  customerOrdersOutputSchema,
  orderViewOutputSchema,
  type CustomerOrder,
  type CustomerOrdersOutput,
  type OrderView,
  type OrderViewOutput,
} from '@/contracts'
import type { Db } from '@/server/db'
import { ORDER_VIEW_WORDS } from '@/server/rules/orders/website-words'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'

// Brief W92b (the W92 account plan, 5.2 "W92b" checks; lead calls L-A1, G19; R1, R12; WQ103): the account's Orders
// list and its order page (the confirmation's order read, W89e) through their routes, as the website calls them, on the
// live schema. The order page is checked on each shape an order made at the Paddock's desk takes (cash, the card reader,
// the saved card, split, store credit, a gift card, a part refund, a membership on the reader, a payment date change, an
// older membership sale, add-ons on their own, a guest added, add-ons added later, a cancelled event booking), written
// as the desk's own code writes them (orders/order-detail.test.ts, bookings/add-guest.ts). The login's token is stood in
// for as its auth user id. The clock is vitest's fake Date, which PGlite's now() follows. Each booking has a day of its
// own (one booking a day).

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
const SAM = '44000000-0000-4000-8000-0000000092b1'
const KIT = '44000000-0000-4000-8000-0000000092b2'
const MADE_UP = '10000000-0000-4000-8000-0000000092bf'

// What staff hold, and what the customer is never shown, planted on the rows these reads touch (L-A1, R12, L12).
const STAFF_NOTE = 'W92B-STAFF-NOTE'
const STAFF_REASON = 'W92B-STAFF-REASON'
const FAILURE_WORDS = 'W92B-FAILURE-WORDS'
const STAFF_LAST_NAME = 'Staffname'
const STAFF_EMAIL = 'w92b-staff@example.com'
const BIRTHDAY = '1990-01-01'
const MONEY_OWED = '7.77'
const CARD_REFUNDED = '6.66'
const STRIPE = {
  website: 'pi_w92b_website_secret',
  reader: 'pi_w92b_reader_secret',
  saved: 'pi_w92b_saved_secret',
  part: 'pi_w92b_part_secret',
  subscriptionPayment: 'pi_w92b_subscription_secret',
  subscription: 'sub_w92b_secret',
  date: 'pi_w92b_date_secret',
  event: 'pi_w92b_event_secret',
  charge: 'ch_w92b_secret',
}
/** Gift cards' codes: one that paid shows only its last four; one bought never shows its code (L12). */
const CODES = { split: 'W92BCODE9XYZ', event: 'W92BGIFT2ABC', collect: 'W92BPICK5TUV', emailed: 'W92BMAIL4KLM' }
const PLANTED = [STAFF_NOTE, STAFF_REASON, FAILURE_WORDS, STAFF_LAST_NAME, STAFF_EMAIL, BIRTHDAY, MONEY_OWED, CARD_REFUNDED, ...Object.values(STRIPE), ...Object.values(CODES)]

const CONTRAST = 'Contrast Therapy'
const CORE = 'Core - 4 Session Membership'

let database: TestDatabase
let db: Db
let jo = ''
let sam = ''
let kit = ''
let contrast = ''
let band = ''
let towel = ''
let core = ''
let fivePass = ''
const tee = { product: '', variant: '' }
const mug = { product: '', variant: '' }

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get<T>(handler: unknown, path: string, as: string, params: Record<string, string> = {}): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } })
  const response = await (handler as Route)(request, { params: Promise.resolve(params) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}
const ordersOf = (as: string) => get<CustomerOrdersOutput>(ordersRoute, 'orders', as)
const orderAs = (orderId: string, as: string) => get<OrderViewOutput>(orderRoute, `orders/${orderId}`, as, { orderId })

const data = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}

/** One of Sam's orders as the account's order page reads it: confirmed, with everything. */
async function page(orderId: string): Promise<OrderView> {
  const answer = data(await orderAs(orderId, SAM))
  expect(answer.status).toBe('confirmed')
  return answer.order as OrderView
}

/** A session at London wall-clock digits ("2026-11-12T08:00:00"), stored as those digits labelled UTC. */
async function sessionAt(start: string): Promise<string> {
  return fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: `${start}Z`, end_time: new Date(new Date(`${start}Z`).getTime() + 3_600_000).toISOString() })
}

type Place = { name: string; email?: string; price?: string; payBy?: 'paid' | 'membership_credit' | 'session_pass_credit'; signed?: boolean; at?: string }

/** A booking on its own session, its account holder's place first. Every place has a date of birth: never shown. */
async function booking(customer: string, start: string, places: Place[], row: Record<string, unknown> = {}): Promise<string> {
  const session = await sessionAt(start)
  const [times] = await db.query<{ start_time: Date; end_time: Date }>('SELECT start_time, end_time FROM sessions WHERE id = $1', [session])
  const id = await fixtures.booking(db, { session_id: session, customer_id: customer, party_size: places.length, redemption_source: 'paid', start_time: times?.start_time, end_time: times?.end_time, ...row })
  for (const [i, place] of places.entries()) {
    await insert(db, 'booking_guests', {
      booking_id: id,
      guest_type: i === 0 ? 'account_holder' : 'additional_guest',
      guest_name: place.name,
      guest_email: place.email ?? null,
      date_of_birth: BIRTHDAY,
      unit_price: place.price ?? '20.00',
      pay_by: place.payBy ?? 'paid',
      waiver_accepted: place.signed ?? false,
      created_at: place.at ?? `2026-10-01T09:00:0${i}Z`,
    })
  }
  return id
}

// Off sale: the reads never ask, and an event on sale must have a cut-off (events_on_sale_complete).
const event = (name: string, starts: string, row: Record<string, unknown> = {}) =>
  fixtures.event(db, { name, starts_at: `${starts}Z`, ends_at: new Date(new Date(`${starts}Z`).getTime() + 7_200_000).toISOString(), refund_cutoff_at: null, active: false, ...row })

type EventPlace = { name: string; price: string; signed?: boolean; cancelledAt?: string }

async function eventBooking(customer: string, eventId: string, places: EventPlace[], row: Record<string, unknown> = {}): Promise<string> {
  const id = await insert(db, 'event_bookings', { event_id: eventId, customer_id: customer, places: places.filter((p) => !p.cancelledAt).length, status: 'confirmed', price_paid: '0.00', ...row })
  for (const [i, place] of places.entries()) {
    await insert(db, 'event_attendees', {
      event_booking_id: id,
      attendee_type: i === 0 ? 'account_holder' : 'guest',
      name: place.name,
      date_of_birth: BIRTHDAY,
      unit_price: place.price,
      price_level: 'public',
      waiver_accepted: place.signed ?? false,
      cancelled_at: place.cancelledAt ?? null,
      cancel_reason: place.cancelledAt ? STAFF_REASON : null,
      created_at: `2026-10-01T09:00:0${i}Z`,
    })
  }
  return id
}

const order = (customer: string, at: string, row: Record<string, unknown>) =>
  insert(db, 'orders', { customer_id: customer, payment_status: 'paid', order_source: 'staff_created', created_at: at, ...row })
const line = (orderId: string, at: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, created_at: at, ...row })
const towelOn = (bookingId: string, row: Record<string, unknown>) =>
  insert(db, 'addon_order_lines', { booking_id: bookingId, addon_id: towel, quantity: 1, price_at_purchase: '3.00', sku_at_purchase: 'TOWEL', redemption_source: 'paid', ...row })
const giftCard = (code: string, row: Record<string, unknown>) => insert(db, 'gift_cards', { code, type: 'monetary', origin: 'customer_purchase', expiry_date: '2027-10-01', ...row })
const numberOf = async (orderId: string) => (await db.query<{ n: string }>("SELECT 'PAD-' || order_number AS n FROM orders WHERE id = $1", [orderId]))[0]?.n
const item = (kind: CustomerOrder['items'][number]['kind'], name: string, count = 1, amount: string | null = null, billing: 'monthly' | 'yearly' | null = null) => ({
  kind,
  name,
  count,
  amount,
  billing,
})

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${KIT}'); SET ROLE paddock_worker;`)
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: STAFF_LAST_NAME, email: STAFF_EMAIL })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'w92b-sam@example.com', auth_user_id: SAM, saved_card_brand: 'visa', saved_card_last4: '4242' })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92b-kit@example.com', auth_user_id: KIT })
  contrast = await fixtures.serviceType(db, { name: CONTRAST, sanity_service_type_id: 'contrast-therapy' })
  band = await fixtures.band(db, { name: 'Off-Peak' })
  towel = await insert(db, 'addons', { name: 'One Towel Hire', base_price: '3.00', sku: 'TOWEL', sanity_addon_id: 'towel' })
  core = await fixtures.plan(db, { name: CORE, level: 'core', sessions_included: 4, sanity_plan_id: 'core-4', price_monthly: '45.00', price_yearly: '1600.00' })
  fivePass = await fixtures.passType(db, { name: 'Core - 5 Session Pass', level: 'core', sessions_included: 5, sanity_pass_type_id: 'core-5', price: '70.00' })
  tee.product = await insert(db, 'products', { name: 'The Paddock T-Shirt', sanity_product_id: 'tee', base_price: '45.00' })
  tee.variant = await insert(db, 'product_variants', { product_id: tee.product, size: 'Medium', sku: 'TEE-M' })
  mug.product = await insert(db, 'products', { name: 'The Paddock Mug', sanity_product_id: 'mug', base_price: '15.00' })
  mug.variant = await insert(db, 'product_variants', { product_id: mug.product, size: null, sku: 'MUG' })
}, 120_000)
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

type Key =
  | 'oldSale'
  | 'website'
  | 'deskCash'
  | 'reader'
  | 'savedCard'
  | 'split'
  | 'creditAndCash'
  | 'storeCredit'
  | 'giftCard'
  | 'partRefund'
  | 'membership'
  | 'dateChange'
  | 'addGuest'
  | 'addOns'
  | 'cancelledEvent'
  | 'pending'
  | 'failed'
  | 'creditOnly'
  | 'kits'

describe('W92b: GET orders, and the order page on every shape an order at the Paddock takes', () => {
  const o = {} as Record<Key, string>
  let websiteBooking = ''

  beforeAll(async () => {
    // An older sale at the desk whose membership isn't on the account (as live PAD-10002): a line no membership names.
    o.oldSale = await order(sam, '2026-09-30T10:00:00Z', { order_total: '45.00', payment_method: 'cash' })
    await line(o.oldSale, '2026-09-30T10:00:00Z', { item_type: 'membership', membership_plan_id: core, unit_price: '45.00', line_total: '45.00' })

    // Online: Sam and Jim's session with a towel, a T-shirt posted (staff ticked it), a digital gift card, postage. Ann
    // was added at the desk since (o.addGuest).
    websiteBooking = await booking(sam, '2026-11-12T08:00:00', [{ name: 'Sam Test', signed: true }, { name: 'Jim Test', email: 'jim@example.test' }, { name: 'Ann Test', at: '2026-10-12T10:00:00Z' }], {
      price_paid: '60.00',
      special_requests: STAFF_NOTE,
      stripe_payment_id: STRIPE.charge,
      refund_owed_amount: MONEY_OWED,
    })
    o.website = await order(sam, '2026-10-01T10:00:00Z', {
      order_total: '152.95',
      order_source: 'online',
      payment_method: 'card',
      stripe_payment_intent_id: STRIPE.website,
      reader_payment: JSON.stringify({ method: 'website', payment_intent_id: STRIPE.website, card: { brand: 'visa', last4: '1234', wallet: null } }),
      shipping_address: JSON.stringify({ name: 'Sam Test', line1: '12 Market Street', city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'United Kingdom' }),
    })
    await line(o.website, '2026-10-01T10:00:00Z', { item_type: 'booking', booking_id: websiteBooking, quantity: 2, unit_price: '20.00', line_total: '40.00' })
    await towelOn(websiteBooking, { order_id: o.website, created_at: '2026-10-01T10:00:00Z' })
    await line(o.website, '2026-10-01T10:00:01Z', { item_type: 'product', product_variant_id: tee.variant, unit_price: '45.00', line_total: '45.00', fulfillment_status: 'fulfilled' })
    const emailed = await giftCard(CODES.emailed, { original_value: '60.00', remaining_balance: '60.00', purchaser_id: sam, recipient_name: 'Sam', recipient_email: 'sam@example.test', gift_message: 'Happy birthday' })
    await line(o.website, '2026-10-01T10:00:02Z', { item_type: 'gift_card', gift_card_id: emailed, unit_price: '60.00', line_total: '60.00' })
    await line(o.website, '2026-10-01T10:00:03Z', { item_type: 'postage', unit_price: '4.95', line_total: '4.95' })

    // The desk, in cash: Sam's session (as live PAD-10015).
    const cashBooking = await booking(sam, '2026-11-13T10:00:00', [{ name: 'Sam Test', signed: true }], { price_paid: '20.00' })
    o.deskCash = await order(sam, '2026-10-02T10:00:00Z', { order_total: '20.00', payment_method: 'cash' })
    await line(o.deskCash, '2026-10-02T10:00:00Z', { item_type: 'booking', booking_id: cashBooking, unit_price: '20.00', line_total: '20.00' })

    // The card reader: a mug handed over (as live PAD-10021). The reader records no card.
    o.reader = await order(sam, '2026-10-03T10:00:00Z', {
      order_total: '15.00',
      payment_method: 'reader',
      stripe_payment_intent_id: STRIPE.reader,
      reader_payment: JSON.stringify({ method: 'reader', payment_intent_id: STRIPE.reader }),
    })
    await line(o.reader, '2026-10-03T10:00:00Z', { item_type: 'product', product_variant_id: mug.variant, unit_price: '15.00', line_total: '15.00', fulfillment_status: 'fulfilled' })

    // The saved card: a gift card to collect from the club, not yet handed over.
    o.savedCard = await order(sam, '2026-10-04T10:00:00Z', { order_total: '25.00', payment_method: 'card', stripe_payment_intent_id: STRIPE.saved, reader_payment: JSON.stringify({ method: 'card' }) })
    const toCollect = await giftCard(CODES.collect, { original_value: '25.00', remaining_balance: '25.00', purchaser_id: sam, fulfillment_method: 'pickup' })
    await line(o.savedCard, '2026-10-04T10:00:00Z', { item_type: 'gift_card', gift_card_id: toCollect, unit_price: '25.00', line_total: '25.00' })

    // Split: Kit's gift card, then cash, for Sam and Jim's session.
    const splitBooking = await booking(sam, '2026-11-14T10:00:00', [{ name: 'Sam Test' }, { name: 'Jim Test', price: '15.00' }], { price_paid: '35.00' })
    o.split = await order(sam, '2026-10-05T10:00:00Z', { order_total: '35.00', payment_method: 'split' })
    await line(o.split, '2026-10-05T10:00:00Z', { item_type: 'booking', booking_id: splitBooking, unit_price: '35.00', line_total: '35.00' })
    const kitsGift = await giftCard(CODES.split, { original_value: '50.00', remaining_balance: '40.00', purchaser_id: kit })
    await insert(db, 'gift_card_redemptions', { gift_card_id: kitsGift, order_id: o.split, amount_used: '10.00' })

    // Store credit, then cash, for two towels bought on their own (as live PAD-10004).
    o.creditAndCash = await order(sam, '2026-10-06T10:00:00Z', { order_total: '6.00', payment_method: 'cash' })
    await line(o.creditAndCash, '2026-10-06T10:00:00Z', { item_type: 'addon', addon_id: towel, quantity: 2, unit_price: '3.00', line_total: '6.00' })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-5.00', balance_after: '0.00', reason: 'redemption', order_id: o.creditAndCash, staff_id: jo, note: STAFF_NOTE })

    // Store credit alone: a 5-session pass.
    o.storeCredit = await order(sam, '2026-10-07T10:00:00Z', { order_total: '70.00', payment_method: 'store_credit' })
    const passLine = await line(o.storeCredit, '2026-10-07T10:00:00Z', { item_type: 'session_pass', session_pass_type_id: fivePass, unit_price: '70.00', line_total: '70.00' })
    await fixtures.pass(db, { customer_id: sam, pass_type_id: fivePass, purchase_date: '2026-10-07', sessions_remaining: 5, expiry_date: '2027-10-07', order_line_item_id: passLine })
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-70.00', balance_after: '0.00', reason: 'redemption', order_id: o.storeCredit })

    // A gift card alone: two places at Winter Ritual, booked by staff.
    const winterEvent = await event('Winter Ritual', '2026-12-12T18:00:00', { sanity_event_id: 'winter-ritual' })
    const winter = await eventBooking(sam, winterEvent, [{ name: 'Sam Test', price: '40.00', signed: true }, { name: 'Jim Test', price: '40.00' }], { price_paid: '80.00', created_by_staff_id: jo })
    o.giftCard = await order(sam, '2026-10-08T10:00:00Z', { order_total: '80.00', payment_method: 'gift_card' })
    await line(o.giftCard, '2026-10-08T10:00:00Z', { item_type: 'event', event_booking_id: winter, quantity: 2, unit_price: '40.00', line_total: '80.00' })
    const eventGift = await giftCard(CODES.event, { original_value: '100.00', remaining_balance: '20.00', purchaser_id: sam })
    await insert(db, 'gift_card_redemptions', { gift_card_id: eventGift, order_id: o.giftCard, amount_used: '80.00' })

    // A part refund on the reader: the T-shirt (its price overridden by staff) refunded to the card, the mug handed over.
    o.partRefund = await order(sam, '2026-10-09T10:00:00Z', {
      order_total: '60.00',
      payment_status: 'partially_refunded',
      payment_method: 'reader',
      stripe_payment_intent_id: STRIPE.part,
      reader_payment: JSON.stringify({ method: 'reader', payment_intent_id: STRIPE.part }),
    })
    await line(o.partRefund, '2026-10-09T10:00:00Z', {
      item_type: 'product',
      product_variant_id: tee.variant,
      unit_price: '45.00',
      line_total: '45.00',
      system_unit_price: '50.00',
      price_override_reason: STAFF_REASON,
      refunded_at: '2026-10-20T10:00:00Z',
      refund_method: 'card',
      card_refunded_amount: CARD_REFUNDED,
      fulfillment_status: 'pending',
    })
    await line(o.partRefund, '2026-10-09T10:00:01Z', { item_type: 'product', product_variant_id: mug.variant, unit_price: '15.00', line_total: '15.00', fulfillment_status: 'fulfilled' })

    // A yearly membership on the reader (as live PAD-10026): its first payment is the subscription's own.
    o.membership = await order(sam, '2026-10-10T10:00:00Z', {
      order_total: '1600.00',
      payment_method: 'reader',
      reader_payment: JSON.stringify({ method: 'reader', membership: { subscription_payment_intent_id: STRIPE.subscriptionPayment } }),
    })
    const membershipLine = await line(o.membership, '2026-10-10T10:00:00Z', { item_type: 'membership', membership_plan_id: core, unit_price: '1600.00', line_total: '1600.00' })
    const membership = await fixtures.membership(db, {
      customer_id: sam,
      plan_id: core,
      start_date: '2026-10-10',
      next_renewal_date: '2027-10-10',
      billing_frequency: 'yearly',
      order_line_item_id: membershipLine,
      stripe_subscription_id: STRIPE.subscription,
    })

    // Its payment date moved, on the saved card (as live PAD-10034), with staff's override reason and failure words kept.
    o.dateChange = await order(sam, '2026-10-11T10:00:00Z', { order_total: '12.50', payment_method: 'card', stripe_payment_intent_id: STRIPE.date, reader_payment: JSON.stringify({ method: 'card' }) })
    await line(o.dateChange, '2026-10-11T10:00:00Z', { item_type: 'membership', membership_plan_id: core, unit_price: '12.50', line_total: '12.50' })
    await insert(db, 'membership_payment_date_changes', {
      membership_id: membership,
      old_renewal_date: '2027-10-10',
      new_renewal_date: '2027-10-25',
      extra_days: 15,
      amount_charged: '12.50',
      stripe_payment_intent_id: STRIPE.date,
      order_id: o.dateChange,
      staff_id: jo,
      override_reason: STAFF_REASON,
      status: 'done',
      failure_message: FAILURE_WORDS,
    })

    // Ann added to the website booking at the desk in cash (Add Guest, as live PAD-10032): a later booking line.
    o.addGuest = await order(sam, '2026-10-12T10:00:00Z', { order_total: '20.00', payment_method: 'cash' })
    await line(o.addGuest, '2026-10-12T10:00:00Z', { item_type: 'booking', booking_id: websiteBooking, unit_price: '20.00', line_total: '20.00' })

    // A towel added to it at the desk in cash, prepared since: add-on lines only (add-guest.ts writes no order line).
    o.addOns = await order(sam, '2026-10-13T10:00:00Z', { order_total: '3.00', payment_method: 'cash' })
    await towelOn(websiteBooking, { order_id: o.addOns, created_at: '2026-10-13T10:00:00Z', prepared: true, prepared_at: '2026-11-10T08:00:00Z', prepared_by: jo })

    // Online, an event booking since cancelled and refunded: Ann's place cancelled first, Sam's with the booking.
    const calledOffEvent = await event('Called Off', '2026-12-15T18:00:00', { sanity_event_id: 'called-off' })
    const calledOff = await eventBooking(
      sam,
      calledOffEvent,
      [
        { name: 'Sam Test', price: '40.00', cancelledAt: '2026-10-20T10:00:00Z' },
        { name: 'Ann Test', price: '40.00', cancelledAt: '2026-10-18T10:00:00Z' },
      ],
      { status: 'cancelled', price_paid: '80.00', cancelled_at: '2026-10-20T10:00:00Z', cancel_reason: STAFF_REASON, cancelled_by: jo, refund_owed_amount: MONEY_OWED }
    )
    o.cancelledEvent = await order(sam, '2026-10-14T10:00:00Z', {
      order_total: '80.00',
      payment_status: 'refunded',
      order_source: 'online',
      payment_method: 'card',
      stripe_payment_intent_id: STRIPE.event,
      reader_payment: JSON.stringify({ method: 'website', payment_intent_id: STRIPE.event, card: { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' } }),
      refund_owed_amount: MONEY_OWED,
    })
    await line(o.cancelledEvent, '2026-10-14T10:00:00Z', { item_type: 'event', event_booking_id: calledOff, quantity: 2, unit_price: '40.00', line_total: '80.00', refunded_at: '2026-10-20T10:00:00Z', refund_method: 'card' })

    // Checkouts still being paid, or whose payment failed (WQ103): listed nowhere.
    const pendingBooking = await booking(sam, '2026-11-16T10:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    o.pending = await order(sam, '2026-10-15T10:00:00Z', { order_total: '20.00', payment_status: 'pending', order_source: 'online' })
    await line(o.pending, '2026-10-15T10:00:00Z', { item_type: 'booking', booking_id: pendingBooking, unit_price: '20.00', line_total: '20.00' })
    const failedBooking = await booking(sam, '2026-11-17T10:00:00', [{ name: 'Sam Test' }], { price_paid: '20.00' })
    o.failed = await order(sam, '2026-10-16T10:00:00Z', { order_total: '20.00', payment_status: 'failed', order_source: 'online' })
    await line(o.failed, '2026-10-16T10:00:00Z', { item_type: 'booking', booking_id: failedBooking, unit_price: '20.00', line_total: '20.00' })

    // Online at 00:30 on 18 October, London time (23:30 UTC the day before): a session on a membership credit, nothing
    // to pay (as live PAD-10055).
    const creditBooking = await booking(sam, '2026-11-21T10:00:00', [{ name: 'Sam Test', price: '0.00', payBy: 'membership_credit', signed: true }], { price_paid: '0.00', redemption_source: 'membership_credit' })
    o.creditOnly = await order(sam, '2026-10-17T23:30:00Z', { order_total: '0.00', order_source: 'online' })
    await line(o.creditOnly, '2026-10-17T23:30:00Z', { item_type: 'booking', booking_id: creditBooking, unit_price: '0.00', line_total: '0.00' })

    // Kit's.
    o.kits = await order(kit, '2026-10-18T10:00:00Z', { order_total: '15.00', payment_method: 'cash' })
    await line(o.kits, '2026-10-18T10:00:00Z', { item_type: 'product', product_variant_id: mug.variant, unit_price: '15.00', line_total: '15.00' })
  })

  const NEWEST_FIRST: Key[] = ['creditOnly', 'cancelledEvent', 'addOns', 'addGuest', 'dateChange', 'membership', 'partRefund', 'giftCard', 'storeCredit', 'creditAndCash', 'split', 'savedCard', 'reader', 'deskCash', 'website', 'oldSale']

  it("WQ103, G19: every paid order newest first (online and at the Paddock, refunded since or not), with its number, London day, where, status and total paid; never a checkout still being paid or failed; nobody else's", async () => {
    const list = data(await ordersOf(SAM))
    expect(list.orders.map((x) => x.orderId)).toEqual(NEWEST_FIRST.map((key) => o[key]))
    expect(list.orders.map((x) => x.status)).toEqual(['paid', 'refunded', 'paid', 'paid', 'paid', 'paid', 'part_refunded', 'paid', 'paid', 'paid', 'paid', 'preparing', 'collected', 'paid', 'dispatched', 'paid'])
    expect(list.orders.map((x) => x.channel)).toEqual(['online', 'online', ...Array.from({ length: 12 }, () => 'paddock'), 'online', 'paddock'])
    expect(list.orders.map((x) => x.totalPaid)).toEqual(['0.00', '80.00', '3.00', '20.00', '12.50', '1600.00', '60.00', '0.00', '0.00', '1.00', '25.00', '25.00', '15.00', '20.00', '152.95', '45.00'])
    // The London day: 23:30 UTC on 17 October was 00:30 on the 18th in London.
    expect([list.orders[0]?.placedOn, list.orders[1]?.placedOn, list.orders.at(-1)?.placedOn]).toEqual(['2026-10-18', '2026-10-14', '2026-09-30'])
    expect(list.orders.map((x) => x.orderNumber)).toEqual(await Promise.all(NEWEST_FIRST.map((key) => numberOf(o[key]))))
    for (const hidden of [o.pending, o.failed, o.kits]) expect(list.orders.map((x) => x.orderId)).not.toContain(hidden)
    // Kit sees only Kit's.
    expect(data(await ordersOf(KIT)).orders.map((x) => x.orderId)).toEqual([o.kits])
    expect(customerOrdersOutputSchema.safeParse(list).success).toBe(true)
  })

  it('WQ103: the checkout paid, its order is listed; its page said only that it was still being paid', async () => {
    const pending = data(await orderAs(o.pending, SAM))
    expect([pending.status, pending.order]).toEqual(['pending', null])
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [o.pending])
    try {
      expect(data(await ordersOf(SAM)).orders.map((x) => x.orderId)).toContain(o.pending)
    } finally {
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [o.pending])
    }
  })

  it("each card's lines: what the order bought, in the order page's order; a booking another order made is a payment towards it, or the add-ons added to it", async () => {
    const list = data(await ordersOf(SAM))
    const itemsOf = (key: Key) => list.orders.find((x) => x.orderId === o[key])?.items
    // Three people: the booking as it holds them now (Ann was added at the desk since, by o.addGuest).
    expect(itemsOf('website')).toEqual([item('booking', CONTRAST, 3), item('product', 'The Paddock T-Shirt'), item('gift_card', '', 1, '60.00')])
    expect(itemsOf('deskCash')).toEqual([item('booking', CONTRAST)])
    expect(itemsOf('reader')).toEqual([item('product', 'The Paddock Mug')])
    expect(itemsOf('savedCard')).toEqual([item('gift_card', '', 1, '25.00')])
    expect(itemsOf('split')).toEqual([item('booking', CONTRAST, 2)])
    expect(itemsOf('creditAndCash')).toEqual([item('add_on', 'One Towel Hire', 2)])
    expect(itemsOf('storeCredit')).toEqual([item('session_pass', 'Core - 5 Session Pass')])
    expect(itemsOf('giftCard')).toEqual([item('event', 'Winter Ritual', 2)])
    expect(itemsOf('partRefund')).toEqual([item('product', 'The Paddock T-Shirt'), item('product', 'The Paddock Mug')])
    expect(itemsOf('membership')).toEqual([item('membership', CORE, 1, null, 'yearly')])
    expect(itemsOf('dateChange')).toEqual([item('payment_date_change', CORE)])
    expect(itemsOf('addGuest')).toEqual([item('booking_payment', CONTRAST)])
    expect(itemsOf('addOns')).toEqual([item('add_on', 'One Towel Hire')])
    // Every place it bought, Ann's cancelled before the booking too.
    expect(itemsOf('cancelledEvent')).toEqual([item('event', 'Called Off', 2)])
    expect(itemsOf('creditOnly')).toEqual([item('booking', CONTRAST)])
    expect(itemsOf('oldSale')).toEqual([item('membership', CORE)])
  })

  it("each order's total paid is its order page's own", async () => {
    for (const listed of data(await ordersOf(SAM)).orders) expect((await page(listed.orderId)).totals.totalPaid, listed.orderNumber).toBe(listed.totalPaid)
  })

  it('G19: Preparing while anything to post or collect waits (one refunded since is left out); then Dispatched when any went by post, else Collected', async () => {
    const statusOf = async (key: Key) => data(await ordersOf(SAM)).orders.find((x) => x.orderId === o[key])?.status
    // A second T-shirt still to post on the website order: Preparing, though the first went; refunded since, left out.
    const waiting = await line(o.website, '2026-10-01T10:00:04Z', { item_type: 'product', product_variant_id: tee.variant, unit_price: '45.00', line_total: '45.00', fulfillment_status: 'pending' })
    try {
      expect(await statusOf('website')).toBe('preparing')
      await db.query("UPDATE order_line_items SET refunded_at = '2026-10-02T10:00:00Z' WHERE id = $1", [waiting])
      expect(await statusOf('website')).toBe('dispatched')
    } finally {
      await db.query('DELETE FROM order_line_items WHERE id = $1', [waiting])
    }
    // The gift card to collect: Collected once handed over; sent by post instead, Preparing until marked shipped.
    const [card] = await db.query<{ id: string }>("SELECT gift_card_id AS id FROM order_line_items WHERE order_id = $1 AND item_type = 'gift_card'", [o.savedCard])
    try {
      await db.query('UPDATE gift_cards SET picked_up = true, picked_up_at = now(), picked_up_by = $2 WHERE id = $1', [card?.id, jo])
      expect(await statusOf('savedCard')).toBe('collected')
      await db.query("UPDATE gift_cards SET fulfillment_method = 'shipping', picked_up = false, picked_up_at = NULL, picked_up_by = NULL WHERE id = $1", [card?.id])
      expect(await statusOf('savedCard')).toBe('preparing')
      await db.query('UPDATE gift_cards SET shipped_at = now(), shipped_by = $2 WHERE id = $1', [card?.id, jo])
      expect(await statusOf('savedCard')).toBe('dispatched')
    } finally {
      await db.query("UPDATE gift_cards SET fulfillment_method = 'pickup', picked_up = false, picked_up_at = NULL, picked_up_by = NULL, shipped_at = NULL, shipped_by = NULL WHERE id = $1", [card?.id])
    }
    // Part refunded is the payment's, whatever was handed over: without it, the refunded T-shirt is left out and the
    // mug was handed over, so Collected.
    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [o.partRefund])
    try {
      expect(await statusOf('partRefund')).toBe('collected')
    } finally {
      await db.query("UPDATE orders SET payment_status = 'partially_refunded' WHERE id = $1", [o.partRefund])
    }
  })

  it('the order page at the desk: cash; the card reader (it records no card); the saved card; each says where it was bought and what took the money', async () => {
    const cash = await page(o.deskCash)
    expect([cash.channel, cash.paidBy, cash.card, cash.payment]).toEqual(['paddock', 'cash', null, 'paid'])
    expect(cash.bookings.map((b) => [b.people, b.seats.map((s) => [s.name, s.price, s.paidBy]), b.paidTowards])).toEqual([[1, [['Sam Test', '20.00', 'paid']], null]])
    // W94b (WQ263): £20.00 / 6 = £3.33.
    expect(cash.totals).toEqual({ subtotal: '20.00', discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [], totalPaid: '20.00', vatIncluded: '3.33' })
    const reader = await page(o.reader)
    expect([reader.channel, reader.paidBy, reader.card]).toEqual(['paddock', 'card', null])
    expect(reader.products).toEqual([{ name: 'The Paddock Mug', sanityProductId: 'mug', size: null, quantity: 1, price: '15.00', fulfilled: true, refunded: false }])
    expect(reader.delivery).toEqual({ method: 'collect', address: null })
    const saved = await page(o.savedCard)
    expect([saved.channel, saved.paidBy]).toEqual(['paddock', 'card'])
    // W92e: a card to collect is never sent again by email (no Resend gift card).
    expect(saved.giftCards).toEqual([{ amount: '25.00', format: 'physical', sentBy: 'collect', fulfilled: false, recipientName: null, recipientEmail: null, withMessage: false, refunded: false, giftCardId: expect.any(String), resend: false }])
    expect(saved.delivery).toEqual({ method: 'collect', address: null })
    // Online: the card the website's payment recorded.
    const online = await page(o.website)
    expect([online.channel, online.paidBy, online.card]).toEqual(['online', 'card', { brand: 'visa', last4: '1234', wallet: null }])
    // W92e: its digital gift card, still to use, offers Resend gift card, under the card's own id.
    const emailed = await db.query<{ id: string }>("SELECT gift_card_id AS id FROM order_line_items WHERE order_id = $1 AND item_type = 'gift_card'", [o.website])
    expect(online.giftCards.map((card) => [card.giftCardId, card.resend])).toEqual([[emailed[0]?.id, true]])
  })

  it('the order page: split (a gift card, then cash); store credit then cash; store credit alone; a gift card alone: each part by its own figure, the rest by what took it', async () => {
    const split = await page(o.split)
    expect([split.paidBy, split.totals.giftCards, split.totals.storeCredit, split.totals.totalPaid]).toEqual(['cash', [{ last4: '9XYZ', amount: '10.00' }], '0.00', '25.00'])
    const mixed = await page(o.creditAndCash)
    expect([mixed.paidBy, mixed.totals.storeCredit, mixed.totals.totalPaid, mixed.bookings, mixed.delivery]).toEqual(['cash', '5.00', '1.00', [], null])
    expect(mixed.standaloneAddOns).toEqual([{ name: 'One Towel Hire', sanityAddonId: 'towel', quantity: 2, price: '6.00', refunded: false }])
    const credit = await page(o.storeCredit)
    expect([credit.paidBy, credit.card, credit.totals.storeCredit, credit.totals.totalPaid]).toEqual([null, null, '70.00', '0.00'])
    expect(credit.passes).toEqual([{ name: 'Core - 5 Session Pass', level: 'core', sanityPassTypeId: 'core-5', price: '70.00', sessions: 5, sessionsLeft: 5, expiryDate: '2027-10-07', expired: false }])
    const gift = await page(o.giftCard)
    expect([gift.paidBy, gift.totals.giftCards, gift.totals.totalPaid]).toEqual([null, [{ last4: '2ABC', amount: '80.00' }], '0.00'])
    expect(gift.events.map((e) => [e.name, e.places, e.status, e.upcoming, e.attendees.map((a) => [a.name, a.price, a.cancelled])])).toEqual([
      [
        'Winter Ritual',
        2,
        'confirmed',
        true,
        [
          ['Sam Test', '40.00', false],
          ['Jim Test', '40.00', false],
        ],
      ],
    ])
  })

  it('the order page: a pass whose expiry day has gone by says so (London\'s date: its last day is still to use)', async () => {
    const passOf = async () => (await page(o.storeCredit)).passes[0]?.expired
    try {
      await db.query("UPDATE customer_session_passes SET expiry_date = '2026-11-10' WHERE order_line_item_id IN (SELECT id FROM order_line_items WHERE order_id = $1)", [o.storeCredit])
      expect(await passOf()).toBe(false)
      await db.query("UPDATE customer_session_passes SET expiry_date = '2026-11-09' WHERE order_line_item_id IN (SELECT id FROM order_line_items WHERE order_id = $1)", [o.storeCredit])
      expect(await passOf()).toBe(true)
    } finally {
      await db.query("UPDATE customer_session_passes SET expiry_date = '2027-10-07' WHERE order_line_item_id IN (SELECT id FROM order_line_items WHERE order_id = $1)", [o.storeCredit])
    }
  })

  it('the order page: a part refund (the T-shirt refunded, the mug handed over); a refunded order whose event booking was cancelled (the places it held, one cancelled before it marked)', async () => {
    const part = await page(o.partRefund)
    expect([part.payment, part.paidBy, part.totals.totalPaid]).toEqual(['partially_refunded', 'card', '60.00'])
    expect(part.products.map((p) => [p.name, p.price, p.fulfilled, p.refunded])).toEqual([
      ['The Paddock T-Shirt', '45.00', false, true],
      ['The Paddock Mug', '15.00', true, false],
    ])
    const refunded = await page(o.cancelledEvent)
    expect([refunded.payment, refunded.channel, refunded.card]).toEqual(['refunded', 'online', { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' }])
    expect(refunded.events.map((e) => [e.places, e.status, e.upcoming, e.attendees.map((a) => [a.name, a.cancelled])])).toEqual([
      [
        1,
        'cancelled',
        false,
        [
          ['Sam Test', false],
          ['Ann Test', true],
        ],
      ],
    ])
  })

  it("the order page: a yearly membership on the reader (renewing on the account's saved card); its payment date moved; an older sale whose membership isn't on the account", async () => {
    const membership = await page(o.membership)
    expect([membership.channel, membership.paidBy, membership.card, membership.totals.totalPaid, membership.membershipCharges]).toEqual(['paddock', 'card', null, '1600.00', []])
    expect(membership.memberships).toEqual([
      {
        name: CORE,
        level: 'core',
        sanityPlanId: 'core-4',
        billing: 'yearly',
        price: '1600.00',
        status: 'active',
        startDate: '2026-10-10',
        nextPaymentDate: '2027-10-10',
        minimumTermMonths: null,
        sessionsPerMonth: 4,
        unlimited: false,
        addOnsPerMonth: 0,
        renewalCard: { brand: 'visa', last4: '4242' },
      },
    ])
    const moved = await page(o.dateChange)
    expect([moved.paidBy, moved.memberships]).toEqual(['card', []])
    expect(moved.membershipCharges).toEqual([{ kind: 'payment_date_change', name: CORE, price: '12.50', refunded: false, newPaymentDate: '2027-10-25' }])
    const older = await page(o.oldSale)
    expect([older.paidBy, older.memberships, older.membershipCharges]).toEqual(['cash', [], [{ kind: 'membership', name: CORE, price: '45.00', refunded: false, newPaymentDate: null }]])
  })

  it("the order page: a guest added at the desk pays towards the booking another order made (its places are that order's); add-ons added later are this order's own; a booking on a credit took no money", async () => {
    const added = await page(o.addGuest)
    expect(added.bookings.map((b) => [b.bookingId, b.seats, b.paidTowards, b.addons])).toEqual([[websiteBooking, [], '20.00', []]])
    expect([added.paidBy, added.totals.sessionCredits, added.totals.totalPaid]).toEqual(['cash', 0, '20.00'])
    const addOns = await page(o.addOns)
    expect(addOns.bookings.map((b) => [b.bookingId, b.seats, b.paidTowards, b.addons.map((a) => [a.name, a.quantity, a.price, a.prepared])])).toEqual([[websiteBooking, [], null, [['One Towel Hire', 1, '3.00', true]]]])
    // The order that made it shows its places as the booking holds them now: Ann's too (her payment is o.addGuest).
    const made = await page(o.website)
    expect(made.bookings.map((b) => [b.people, b.seats.map((s) => s.name), b.paidTowards, b.addons.length])).toEqual([[3, ['Sam Test', 'Jim Test', 'Ann Test'], null, 1]])
    const credit = await page(o.creditOnly)
    expect([credit.paidBy, credit.card, credit.totals.sessionCredits, credit.totals.totalPaid]).toEqual([null, null, 1, '0.00'])
  })

  it("R1: another customer's order and a made-up one are not found, in the same words", async () => {
    for (const [id, as] of [
      [o.kits, SAM],
      [o.website, KIT],
      [MADE_UP, SAM],
    ] as const) {
      const answer = await orderAs(id, as)
      expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual([404, 'NOT_FOUND', ORDER_VIEW_WORDS.not_found])
    }
  })

  it('L-A1, R12, L12: no staff field in the list or any order page: no notes, reasons, failure words, Stripe ids, staff names or ids, dates of birth, refund figures, money owed or gift card codes', async () => {
    const answers: unknown[] = [data(await ordersOf(SAM))]
    for (const key of NEWEST_FIRST) {
      const answer = data(await orderAs(o[key], SAM))
      expect(orderViewOutputSchema.safeParse(answer).success, key).toBe(true)
      answers.push(answer)
    }
    for (const answer of answers) {
      const text = JSON.stringify(answer)
      for (const planted of PLANTED) expect(text, planted).not.toContain(planted)
      expect(text).not.toContain(jo)
    }
  })

  it('the contract names every field, and refuses one it does not', async () => {
    expect(Object.keys(customerOrderSchema.shape)).toEqual(['orderId', 'orderNumber', 'placedOn', 'channel', 'status', 'totalPaid', 'items'])
    expect(Object.keys(customerOrderItemSchema.shape)).toEqual(['kind', 'name', 'count', 'amount', 'billing'])
    const [first] = data(await ordersOf(SAM)).orders
    expect(customerOrdersOutputSchema.safeParse({ orders: [{ ...first, staffNote: 'x' }] }).success).toBe(false)
  })

  // Written here, after the list's tests, so the list above stays as it is.
  it('WQ199: a private hire is priced as a whole: the order that made it gives its booking lines as its price (its places carry none); a later payment towards it is paid towards; a public booking has none', async () => {
    // As live PAD-10021: a private hire booked at the desk on the card reader with an add-on (here the towel); no price
    // on its place.
    const privateType = await fixtures.serviceType(db, { name: 'Contrast Therapy - Private 60 min', booking_type: 'private', sanity_service_type_id: 'contrast-private' })
    const session = await fixtures.session(db, { service_type_id: privateType, band_id: band, type: 'private', capacity: 1, start_time: '2026-11-23T10:45:00Z', end_time: '2026-11-23T11:45:00Z' })
    const hireBooking = await fixtures.booking(db, { session_id: session, customer_id: sam, party_size: 1, redemption_source: 'paid', start_time: '2026-11-23T10:45:00Z', end_time: '2026-11-23T11:45:00Z', price_paid: '105.00' })
    await insert(db, 'booking_guests', { booking_id: hireBooking, guest_type: 'account_holder', guest_name: 'Sam Test', date_of_birth: BIRTHDAY, unit_price: null, pay_by: 'paid', waiver_accepted: false })
    const hire = await order(sam, '2026-10-19T10:00:00Z', { order_total: '108.00', payment_method: 'reader', stripe_payment_intent_id: 'pi_wq199_hire', reader_payment: JSON.stringify({ method: 'reader', payment_intent_id: 'pi_wq199_hire' }) })
    await line(hire, '2026-10-19T10:00:00Z', { item_type: 'booking', booking_id: hireBooking, unit_price: '105.00', line_total: '105.00' })
    await towelOn(hireBooking, { order_id: hire, created_at: '2026-10-19T10:00:00Z' })
    // Money paid towards it later, at the desk: a later order with a booking line for it (written by Add Guest,
    // bookings/add-guest.ts, and by a dearer move on the card or the reader, orders/reader-flow.ts).
    const towards = await order(sam, '2026-10-20T10:00:00Z', { order_total: '20.00', payment_method: 'cash' })
    await line(towards, '2026-10-20T10:00:00Z', { item_type: 'booking', booking_id: hireBooking, unit_price: '20.00', line_total: '20.00' })

    const made = await page(hire)
    expect(made.bookings.map((b) => [b.type, b.hirePrice, b.paidTowards, b.seats.map((s) => [s.name, s.price]), b.addons.map((a) => a.price)])).toEqual([['private', '105.00', null, [['Sam Test', null]], ['3.00']]])
    expect([made.paidBy, made.totals.subtotal, made.totals.totalPaid]).toEqual(['card', '108.00', '108.00'])
    const later = await page(towards)
    expect(later.bookings.map((b) => [b.type, b.hirePrice, b.paidTowards, b.seats])).toEqual([['private', null, '20.00', []]])
    // A public booking's places carry its prices: no price as a whole.
    expect((await page(o.deskCash)).bookings.map((b) => [b.type, b.hirePrice])).toEqual([['public', null]])
    expect(orderViewOutputSchema.safeParse(data(await orderAs(hire, SAM))).success).toBe(true)
  })
})
