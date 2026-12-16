import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as detailRoute } from '@/app/api/v1/staff/orders/[orderId]/detail/route'
import { POST as readyRoute } from '@/app/api/v1/staff/orders/[orderId]/ready/route'
import { orderDetailRouteOutputSchema, orderReadyRouteOutputSchema, type OrderReadyRouteOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { STAFF_ADMIN_WORDS } from '@/server/rules/staff/failure-messages'
import { ADMIN_TEST_KEY, auditRowsOf, pressRoute, type AdminAnswer } from '@/server/rules/testing/admin-routes'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { ORDER_READY_WORDS as WORDS } from './admin-failure-messages'

// Brief W104 item 9: Ready to collect, the staff press the customer's email is owed from (email/due-emails.ts, tested in
// due-emails.test.ts), through its route on the live schema; and what the open order says of it (`collect`).

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))

const TIA = 'tia@example.com'
const INA = 'ina@example.com'
const ADDRESS = JSON.stringify({ name: 'Sam Test', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 8AA', country: 'GB' })
const UNKNOWN_ID = '10000000-0000-4000-8000-000000000f91'

let database: TestDatabase
let db: Db
let sam = ''
let soap = ''

beforeAll(async () => {
  process.env.STAFF_API_KEY = ADMIN_TEST_KEY
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
})
afterAll(() => database.stop())
beforeEach(async () => {
  await database.pg.exec(
    'RESET ROLE; TRUNCATE audit_log, api_idempotency, email_outbox, gift_cards, order_line_items, orders, product_variants, products, customers, staff CASCADE; SET ROLE paddock_worker;'
  )
  await insert(db, 'staff', { role: 'staff', first_name: 'Tia', last_name: 'Team', email: TIA })
  await insert(db, 'staff', { role: 'staff', first_name: 'Ina', last_name: 'Gone', email: INA, active: false })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'sam@example.com' })
  soap = await insert(db, 'product_variants', { product_id: await insert(db, 'products', { name: 'Soap' }), sku: 'SOAP', stock_quantity: 5 })
})

const order = (more: Record<string, unknown> = {}) => insert(db, 'orders', { customer_id: sam, order_total: '12.00', payment_status: 'paid', payment_method: 'cash', order_source: 'staff_created', ...more })
const product = (orderId: string, more: Record<string, unknown> = {}) =>
  insert(db, 'order_line_items', { order_id: orderId, item_type: 'product', product_variant_id: soap, quantity: 1, unit_price: '12.00', line_total: '12.00', fulfillment_status: 'pending', ...more })
async function giftCard(orderId: string, more: Record<string, unknown> = {}): Promise<string> {
  const id = await insert(db, 'gift_cards', { code: `PADK-${crypto.randomUUID().slice(0, 8)}`, type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2030-01-01', purchaser_id: sam, fulfillment_method: 'pickup', ...more })
  await insert(db, 'order_line_items', { order_id: orderId, item_type: 'gift_card', gift_card_id: id, quantity: 1, unit_price: '25.00', line_total: '25.00' })
  return id
}

const press = (orderId: string, more: { email?: string; key?: string } = {}): Promise<AdminAnswer<OrderReadyRouteOutput>> => pressRoute<OrderReadyRouteOutput>(readyRoute, 'POST', { email: TIA, params: { orderId }, ...more })
const collectOf = async (orderId: string) => orderDetailRouteOutputSchema.parse((await pressRoute(detailRoute, 'GET', { email: TIA, params: { orderId } })).data).collect
const readyRows = async () => (await auditRowsOf(db)).filter((row) => row.action === 'order.ready_to_collect')
const refusedWith = (answer: AdminAnswer) => [answer.status, answer.reason, answer.error?.message]

describe('W104 item 9: Ready to collect', () => {
  it('any staff member marks a paid order with something to collect: on record with who and when, and the open order shows it', async () => {
    const id = await order()
    await product(id)
    expect(await collectOf(id)).toEqual({ still_here: true, ready_at: null })
    const answer = await press(id)
    expect([answer.status, answer.error]).toEqual([200, undefined])
    const data = orderReadyRouteOutputSchema.parse(answer.data)
    expect(data).toMatchObject({ order_id: id, message: WORDS.done })
    expect(await collectOf(id)).toEqual({ still_here: true, ready_at: data.ready_at })
    const [row] = await readyRows()
    expect(row).toMatchObject({ actor_type: 'staff', entity_type: 'order', entity_id: id })
    expect(await db.query('SELECT fulfillment_status FROM order_line_items')).toEqual([{ fulfillment_status: 'pending' }])
  })

  it('once for an order: the same press sent again is answered as before; another press is refused', async () => {
    const id = await order()
    await product(id)
    const key = crypto.randomUUID()
    const first = await press(id, { key })
    const again = await press(id, { key })
    expect([again.status, again.replayed, again.data]).toEqual([200, true, first.data])
    expect(refusedWith(await press(id))).toEqual([409, 'already_ready', WORDS.alreadyReady])
    expect(await readyRows()).toHaveLength(1)
  })

  it('a gift card to pick up is something to collect, on an order whose products go by post too; those products aren’t', async () => {
    const posted = await order({ shipping_address: ADDRESS })
    await product(posted)
    expect(await collectOf(posted)).toBeNull()
    expect(refusedWith(await press(posted))).toEqual([409, 'nothing_to_collect', WORDS.nothingToCollect])
    await giftCard(posted)
    expect(await collectOf(posted)).toEqual({ still_here: true, ready_at: null })
    expect((await press(posted)).status).toBe(200)
  })

  it('refused: not paid, nothing to collect, handed over already, given back, an order that isn’t there', async () => {
    const unpaid = await order({ payment_status: 'pending' })
    await product(unpaid)
    expect(refusedWith(await press(unpaid))).toEqual([409, 'not_paid', WORDS.notPaid])
    const emailedCard = await order()
    await giftCard(emailedCard, { fulfillment_method: 'digital' })
    expect(refusedWith(await press(emailedCard))).toEqual([409, 'nothing_to_collect', WORDS.nothingToCollect])
    const collected = await order()
    await product(collected, { fulfillment_status: 'fulfilled' })
    await giftCard(collected, { picked_up: true })
    expect(await collectOf(collected)).toEqual({ still_here: false, ready_at: null })
    expect(refusedWith(await press(collected))).toEqual([409, 'already_collected', WORDS.alreadyCollected])
    const givenBack = await order({ payment_status: 'partially_refunded' })
    await product(givenBack, { refunded_at: '2026-12-01T10:00:00Z' })
    await giftCard(givenBack, { voided: true })
    expect(refusedWith(await press(givenBack))).toEqual([409, 'nothing_to_collect', WORDS.nothingToCollect])
    expect(refusedWith(await press(UNKNOWN_ID))).toEqual([404, 'not_found', WORDS.notFound])
    expect(refusedWith(await press('not-an-id'))).toEqual([404, 'not_found', WORDS.notFound])
    expect(await readyRows()).toEqual([])
  })

  it('a customer with no address, or whose account is closed: marked, and staff are told to let them know themselves', async () => {
    const id = await order()
    await product(id)
    await db.query("UPDATE customers SET email = ' ' WHERE id = $1", [sam])
    expect((await press(id)).data?.message).toBe(WORDS.doneNoEmail)
  })

  it('an inactive staff member is refused, and nothing is recorded', async () => {
    const id = await order()
    await product(id)
    expect(refusedWith(await press(id, { email: INA }))[2]).toBe(STAFF_ADMIN_WORDS.staffAccess.staffAccountInactiveAskAdminReactivate)
    expect(await readyRows()).toEqual([])
  })
})
