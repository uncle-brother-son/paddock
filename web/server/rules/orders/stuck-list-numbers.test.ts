import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stuckListOutputSchema } from '@/contracts'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { ORDER_NUMBERS_SQL, stuckList } from './stuck-list'

vi.setConfig({ testTimeout: 60_000 })

// Brief W91a (items 1 and 2): the banner names each order by its number, as the Orders list does, and heads each kind
// of line with its own count. Here one line of each kind the stuck list can give about an order, each on an order of
// its own (so a number taken from the wrong field shows), on the live schema: each carries its own order's number, a
// line about no order (a flow, an email with no order) or about an order that is gone carries none, and each warning
// says what it is about. The numbers come in one read.

let database: TestDatabase
let db: Db
let sam = ''

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
})
afterAll(() => database.stop())

beforeEach(async () => {
  await database.pg.exec('RESET ROLE; TRUNCATE audit_log, email_outbox, event_bookings, events, order_line_items, orders, customers CASCADE; SET ROLE paddock_worker;')
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'sam@example.com' })
})

/** Two hours ago: past the window every part of the list waits, and inside the 24 hours a warning stays. */
const earlier = () => new Date(Date.now() - 2 * 3_600_000).toISOString()
const order = (row: Record<string, unknown> = {}) => insert(db, 'orders', { customer_id: sam, order_total: '20.00', payment_status: 'paid', order_source: 'staff_created', created_at: earlier(), ...row })
const audit = (action: string, entityType: string, entityId: string, details: Record<string, unknown>) =>
  db.query(`INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details, at) VALUES ('system', NULL, $1, $2, $3, 'w91a', $4::jsonb, $5::timestamptz)`, [
    action,
    entityType,
    entityId,
    JSON.stringify(details),
    earlier(),
  ])
const numberOf = async (orderId: string): Promise<string> => {
  const found = (await db.query<{ number: string }>("SELECT 'PAD-' || order_number AS number FROM orders WHERE id = $1::uuid", [orderId]))[0]?.number
  expect(found).toMatch(/^PAD-\d{5,}$/)
  return found ?? ''
}

describe('W91a: every order the stuck list names, by its number; each warning says what it is about', () => {
  it('one line of each kind, each on an order of its own: its own number; a flow, an email with no order and a gone order: none', async () => {
    // A Worker card order held pending, and one Stripe changed elsewhere (checkout).
    const held = await order({ payment_status: 'pending', reader_payment: JSON.stringify({ method: 'card', payment_intent_id: 'pi_w91a_held', created_at: earlier() }) })
    const changed = await order({ payment_status: 'failed', reader_payment: JSON.stringify({ method: 'card', created_at: earlier() }) })
    // An order's refund claim, and an event booking's claim on the order that paid for it (claims).
    const claimed = await order()
    await audit('order.refund_claimed', 'order', claimed, { worker: true, plan: { card: [{ amount: 5 }] } })
    const eventOrder = await order()
    const eventId = await fixtures.event(db, { name: 'Full moon swim' })
    const eventBooking = await insert(db, 'event_bookings', { event_id: eventId, customer_id: sam, places: 1, status: 'cancelled', price_paid: '8.00' })
    await audit('event_booking.refund_claimed', 'event_booking', eventBooking, { worker: true, orderId: eventOrder, plan: { card: [{ amount: 8 }] } })
    // A late payment's refund on an order, and one on a flow (refunds).
    const refunded = await order()
    await audit('order.charge_without_order', 'order', refunded, { paymentIntentId: 'pi_w91a_late', amount: 1200 })
    const flow = crypto.randomUUID()
    await audit('reader_payment.charge_without_record', 'reader_payment', flow, { paymentIntentId: 'pi_w91a_flow', amount: 500 })
    // Warnings: a payment's on an order and on a flow; a subscription left on an order, and on one that is gone; an
    // email given up on an order, and one with no order.
    const warned = await order()
    await audit('order.reconcile', 'order', warned, { outcome: 'finalised', warning: "The card couldn't be saved for future charges." })
    await audit('order.reconcile', 'reader_payment', flow, { outcome: 'finalised', warning: 'A flow warning.' })
    const subscribed = await order()
    await audit('order.subscription_left', 'order', subscribed, { state: 'left', subscriptionId: 'sub_w91a', invoicePaymentIntentId: null, amountPaid: 0, found: 'order_gone', refunded: [], left: ['test'] })
    const gone = crypto.randomUUID()
    await audit('order.subscription_left', 'order', gone, { state: 'left', subscriptionId: 'sub_w91a_gone', invoicePaymentIntentId: null, amountPaid: 0, found: 'order_gone', refunded: [], left: ['test'] })
    const emailed = await order()
    const outbox = { kind: 'order_confirmation', recipient: 'sam@example.com', attempts: 6, last_error: 'Resend said no.', given_up_at: earlier() }
    await insert(db, 'email_outbox', { key: `order_confirmation:${emailed}`, order_id: emailed, ...outbox })
    await insert(db, 'email_outbox', { key: 'gift_card:w91a', order_id: null, ...outbox, kind: 'gift_card' })
    // A refund to an order's card that failed after Stripe took it (watched).
    const watchedOrder = await order()
    const watch = { refundId: 're_w91a', paymentIntentId: 'pi_w91a_watch', amount: 5, status: 'pending', livemode: false, on: 'order', subjectId: watchedOrder, orderId: watchedOrder, claimId: null, lines: [] }
    await audit('refund.watch', 'refund_watch', 're_w91a', { state: 'watching', ...watch })
    await audit('refund.watch', 'refund_watch', 're_w91a', { state: 'failed', owed: 5 })

    const reads = vi.spyOn(db, 'query')
    const list = await stuckList(db)
    // The numbers in one read, whatever the number of lines.
    expect(reads.mock.calls.filter(([sql]) => sql === ORDER_NUMBERS_SQL)).toHaveLength(1)
    reads.mockRestore()

    expect(list.checkout.map((item) => [item.orderId, item.orderNumber])).toEqual([
      [held, await numberOf(held)],
      [changed, await numberOf(changed)],
    ])
    expect(list.claims.map((item) => [item.orderId, item.orderNumber])).toEqual([
      [claimed, await numberOf(claimed)],
      [eventOrder, await numberOf(eventOrder)],
    ])
    const refunds = new Map(list.refunds.map((item) => [item.id, item]))
    expect(refunds.get(refunded)?.orderNumber).toBe(await numberOf(refunded))
    expect(refunds.get(flow)).toBeDefined()
    expect(refunds.get(flow)).not.toHaveProperty('orderNumber')
    expect(list.watched.map((item) => [item.orderId, item.orderNumber])).toEqual([[watchedOrder, await numberOf(watchedOrder)]])

    const warning = (id: string) => list.warnings.filter((item) => item.id === id)
    expect(list.warnings).toHaveLength(6)
    expect(warning(warned)).toEqual([expect.objectContaining({ kind: 'order', about: 'payment', orderNumber: await numberOf(warned) })])
    expect(warning(flow)).toEqual([expect.objectContaining({ kind: 'flow', about: 'payment' })])
    expect(warning(flow)[0]).not.toHaveProperty('orderNumber')
    expect(warning(subscribed)).toEqual([expect.objectContaining({ kind: 'order', about: 'subscription', orderNumber: await numberOf(subscribed) })])
    expect(warning(gone)).toEqual([expect.objectContaining({ kind: 'order', about: 'subscription' })])
    expect(warning(gone)[0]).not.toHaveProperty('orderNumber')
    expect(warning(emailed)).toEqual([expect.objectContaining({ kind: 'order', about: 'email', orderNumber: await numberOf(emailed) })])
    // An email that had no order is listed by its own key, as before, with no number.
    expect(warning('gift_card:w91a')).toEqual([expect.objectContaining({ kind: 'order', about: 'email' })])
    expect(warning('gift_card:w91a')[0]).not.toHaveProperty('orderNumber')

    // No two lines share a number: each is its own order's.
    const numbers = [...list.checkout, ...list.claims, ...list.refunds, ...list.warnings, ...list.watched].flatMap((item) => (item.orderNumber ? [item.orderNumber] : []))
    expect(numbers).toHaveLength(9)
    expect(new Set(numbers).size).toBe(9)

    // The contract the staff app's types are printed from keeps both fields (an object schema drops what it doesn't name).
    const parsed = stuckListOutputSchema.parse(list)
    expect(parsed.checkout.map((item) => item.orderNumber)).toEqual(list.checkout.map((item) => item.orderNumber))
    expect(parsed.claims.map((item) => item.orderNumber)).toEqual(list.claims.map((item) => item.orderNumber))
    expect(parsed.refunds.map((item) => item.orderNumber)).toEqual(list.refunds.map((item) => item.orderNumber))
    expect(parsed.warnings.map((item) => [item.about, item.orderNumber])).toEqual(list.warnings.map((item) => [item.about, item.orderNumber]))
    expect(parsed.watched.map((item) => item.orderNumber)).toEqual(list.watched.map((item) => item.orderNumber))
  })

  it('an id that is not one (a row naming no order by a uuid) is never sent to the read, and the list still answers; nothing listed: no read at all', async () => {
    const reads = vi.spyOn(db, 'query')
    await stuckList(db)
    expect(reads.mock.calls.filter(([sql]) => sql === ORDER_NUMBERS_SQL)).toHaveLength(0)
    reads.mockClear()
    await audit('order.reconcile', 'order', 'not-an-order-id', { outcome: 'finalised', warning: 'An odd row.' })
    const list = await stuckList(db)
    expect(list.warnings).toEqual([expect.objectContaining({ id: 'not-an-order-id', about: 'payment' })])
    expect(list.warnings[0]).not.toHaveProperty('orderNumber')
    expect(reads.mock.calls.filter(([sql]) => sql === ORDER_NUMBERS_SQL)).toHaveLength(0)
    reads.mockRestore()
  })
})
