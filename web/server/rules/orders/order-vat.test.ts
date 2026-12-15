import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { OrderView } from '@/contracts'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { readOrderView } from './order-view'

vi.setConfig({ testTimeout: 60_000 })

// Brief W94b (WQ258, WQ263): the VAT an order's receipt shows (`totals.vatIncluded`). Every price includes VAT at 20%,
// so the VAT is a sixth of what the order charged for what it sold, after its discount: its lines and postage, with the
// gift cards it sold left out (no VAT is due on a gift card until it is spent). Worked out once on that whole amount,
// to the penny, half up (never line by line). How it was paid (a card, store credit, a gift card spent, credits) changes
// nothing; a refund since changes nothing (the receipt shows VAT as at the sale). Each order is written as the order
// flows write them, on the live schema, and read as its receipt reads it; each figure is checked by hand in its test.

let database: TestDatabase
let db: Db
let sam = ''
let sauna = ''
let band = ''
let soap = ''

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'w94b-sam@example.com' })
  sauna = await fixtures.serviceType(db, { name: 'Sauna' })
  band = await fixtures.band(db)
  const product = await insert(db, 'products', { name: 'Soap' })
  soap = await insert(db, 'product_variants', { product_id: product, size: 'Large', sku: 'SOAP-W94B', stock_quantity: 50 })
})
afterAll(() => database.stop())

let made = 0
/** An order of Sam's, paid by card unless given. */
const order = (row: Record<string, unknown>) =>
  insert(db, 'orders', { customer_id: sam, payment_status: 'paid', order_source: 'staff_created', payment_method: 'card', created_at: `2027-07-01 10:00:${String(made++ % 60).padStart(2, '0')}+00`, ...row })
const line = (orderId: string, row: Record<string, unknown>) => insert(db, 'order_line_items', { order_id: orderId, quantity: 1, ...row })
const product = (orderId: string, price: string, row: Record<string, unknown> = {}) =>
  line(orderId, { item_type: 'product', product_variant_id: soap, fulfillment_status: 'pending', unit_price: price, line_total: price, ...row })
const postage = (orderId: string, price: string) => line(orderId, { item_type: 'postage', unit_price: price, line_total: price })
/** A gift card (bought on `orderId`, when given). */
async function giftCard(value: string, orderId?: string): Promise<string> {
  const id = await insert(db, 'gift_cards', {
    code: `W94B-${crypto.randomUUID().slice(0, 8)}`,
    type: 'monetary',
    original_value: value,
    remaining_balance: value,
    origin: 'customer_purchase',
    expiry_date: '2099-01-01',
    fulfillment_method: 'digital',
    purchaser_id: sam,
  })
  if (orderId) await line(orderId, { item_type: 'gift_card', gift_card_id: id, unit_price: value, line_total: value })
  return id
}
/** A booking of Sam's on a session of its own on `day` (one booking a day), its places as given, its line on `orderId`. */
async function booking(orderId: string, day: string, places: Array<{ holder: boolean; price: string; payBy: 'paid' | 'membership_credit' }>, lineTotal: string): Promise<void> {
  const session = await fixtures.session(db, { service_type_id: sauna, band_id: band, start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const bookingId = await fixtures.booking(db, {
    session_id: session,
    customer_id: sam,
    party_size: places.length,
    price_paid: lineTotal,
    redemption_source: places.every((place) => place.payBy === 'membership_credit') ? 'membership_credit' : 'paid',
    start_time: `${day} 10:00:00+00`,
    end_time: `${day} 11:00:00+00`,
  })
  for (const [index, place] of places.entries()) {
    await insert(db, 'booking_guests', { booking_id: bookingId, guest_type: place.holder ? 'account_holder' : 'additional_guest', guest_name: place.holder ? 'Sam Test' : `Guest ${index}`, unit_price: place.price, pay_by: place.payBy })
  }
  await line(orderId, { item_type: 'booking', booking_id: bookingId, unit_price: lineTotal, line_total: lineTotal })
}

const totalsOf = async (orderId: string): Promise<OrderView['totals']> => {
  const answer = await readOrderView(db, orderId, { customerId: sam })
  if (!answer.order) throw new Error(`order ${orderId} not confirmed: ${answer.status}`)
  return answer.order.totals
}

describe('W94b: the VAT on an order’s receipt (WQ263)', () => {
  it('a plain booking: one place at £25 on a card. £25.00 / 6 = £4.1666… → £4.17', async () => {
    const id = await order({ order_total: '25.00' })
    await booking(id, '2099-04-01', [{ holder: true, price: '25.00', payBy: 'paid' }], '25.00')
    expect(await totalsOf(id)).toMatchObject({ subtotal: '25.00', totalPaid: '25.00', vatIncluded: '4.17' })
  })

  it('a discounted order: a £20 booking and £30 of soap, £5 off with a promo code. (£50 − £5) / 6 = £7.50 (with the discount left out it would be £8.33)', async () => {
    const id = await order({ order_total: '50.00', discount_amount: '5.00', promo_code: 'TEN' })
    await booking(id, '2099-04-02', [{ holder: true, price: '20.00', payBy: 'paid' }], '20.00')
    await product(id, '30.00')
    expect(await totalsOf(id)).toMatchObject({ subtotal: '50.00', discount: '5.00', totalPaid: '45.00', vatIncluded: '7.50' })
  })

  it('a mixed order with a gift card bought: £15 of soap, a £50 gift card, £3.95 postage. (£68.95 − £50) / 6 = £18.95 / 6 = £3.1583… → £3.16 (with the gift card counted, £11.49)', async () => {
    const id = await order({ order_total: '68.95' })
    await product(id, '15.00')
    await giftCard('50.00', id)
    await postage(id, '3.95')
    expect(await totalsOf(id)).toMatchObject({ subtotal: '65.00', postage: { amount: '3.95' }, totalPaid: '68.95', vatIncluded: '3.16' })
  })

  it('a gift card alone: nothing on it carries VAT, so none (null)', async () => {
    const id = await order({ order_total: '25.00' })
    await giftCard('25.00', id)
    expect(await totalsOf(id)).toMatchObject({ subtotal: '25.00', totalPaid: '25.00', vatIncluded: null })
  })

  it('rounded once, on the whole amount: two soaps at £10.04. £20.08 / 6 = £3.3466… → £3.35 (a sixth of each line rounded, £1.67 + £1.67, would be £3.34)', async () => {
    const id = await order({ order_total: '20.08' })
    await product(id, '10.04')
    await product(id, '10.04')
    expect(await totalsOf(id)).toMatchObject({ totalPaid: '20.08', vatIncluded: '3.35' })
  })

  it('paid with store credit and a gift card spent, nothing on a card: a £20 booking and £4 of soap. £24.00 / 6 = £4.00, as if a card had paid it', async () => {
    const id = await order({ order_total: '24.00', payment_method: null })
    await booking(id, '2099-04-03', [{ holder: true, price: '20.00', payBy: 'paid' }], '20.00')
    await product(id, '4.00')
    await insert(db, 'store_credit_transactions', { customer_id: sam, amount: '-10.00', balance_after: '0.00', reason: 'redemption', order_id: id })
    const spent = await giftCard('30.00')
    await insert(db, 'gift_card_redemptions', { gift_card_id: spent, order_id: id, amount_used: '14.00' })
    expect(await totalsOf(id)).toMatchObject({ storeCredit: '10.00', giftCards: [{ amount: '14.00' }], totalPaid: '0.00', vatIncluded: '4.00' })
  })

  it('a place on a membership credit has no price here (its VAT was on the membership): a credit place and a £20 guest. £20.00 / 6 = £3.33; credit places alone, none (null)', async () => {
    const mixed = await order({ order_total: '20.00' })
    await booking(mixed, '2099-04-04', [{ holder: true, price: '0.00', payBy: 'membership_credit' }, { holder: false, price: '20.00', payBy: 'paid' }], '20.00')
    expect(await totalsOf(mixed)).toMatchObject({ sessionCredits: 1, totalPaid: '20.00', vatIncluded: '3.33' })
    const credits = await order({ order_total: '0.00', payment_method: null })
    await booking(credits, '2099-04-05', [{ holder: true, price: '0.00', payBy: 'membership_credit' }], '0.00')
    expect(await totalsOf(credits)).toMatchObject({ sessionCredits: 1, totalPaid: '0.00', vatIncluded: null })
  })

  it('part refunded since: £12 and £18 of soap, the £18 refunded to the card. The VAT is as at the sale: £30.00 / 6 = £5.00', async () => {
    const id = await order({ order_total: '30.00', payment_status: 'partially_refunded' })
    await product(id, '12.00')
    await product(id, '18.00', { refunded_at: '2027-07-02 12:00:00+00', refund_method: 'card', card_refunded_amount: '18.00' })
    const answer = await readOrderView(db, id, { customerId: sam })
    expect([answer.order?.payment, answer.order?.totals.vatIncluded]).toEqual(['partially_refunded', '5.00'])
  })
})
