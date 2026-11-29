import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PlaceOrderOutput } from '@/contracts'
import type { Db, Tx } from '@/server/db'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { orderOwedArrived, refundOrderLines, refundOrderOwed } from '@/server/rules/orders/refund-lines'
import { reconcile } from '@/server/rules/orders/reconcile'
import { moneyOwedList } from '@/server/rules/refunds/money-owed-list'
import { insert } from '@/server/rules/testing/database'
import { watchedForInvariants, type InvariantSweep } from '@/server/rules/testing/replay/invariants'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { orderInput, postOrder, withQuotedCardFigure, type OrderAnswer } from '@/server/rules/testing/sweep/order-presses'
import { replay, startReplay, type ReplayEnvironment, type Scenario } from '@/server/rules/testing/sweep/run'
import { loadEventAttendeeBooking } from './attendee-list'
import { eventCancelOverview } from './cancel-event'
import { cancelEventPlaces, quoteEventPlacesCancel, type EventCancelOptions } from './cancel-places'

// W86c2 (brief item 2; migration 038; the W86a plan 5.2 items 3 and 4): several events in one order. Each event booking
// has its own money owed (event_bookings.refund_owed_amount), where until W86c2 it was its order's one figure, which two
// events in one order would have shared: every attendee row would have shown the order's whole figure, and Refund the
// rest to the card would have put all of it on the first event's line. Staff settle both from the order, as the
// attendee list's owed bar presses them (Refund the rest and It already arrived on the order take the order's own
// figure and its event bookings' together). An event's card part is capped by its own line's card money too, and its
// store credit row names its event booking. On the replay seed (10 Nov 2026): the seed's event (Full Moon Sauna, £40 a
// place) and one of our own (New Moon Sauna, £50).

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

vi.setConfig({ testTimeout: 120_000 })

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())

const EVENT_B = '10000000-0000-4000-8000-0000000086e1'

async function seedTwoEvents(seedDb: Db, stripe: FakeStripe): Promise<void> {
  await seed(seedDb, stripe)
  await insert(seedDb, 'events', {
    id: EVENT_B,
    name: 'New Moon Sauna',
    starts_at: '2026-12-08 19:00:00+00',
    ends_at: '2026-12-08 21:00:00+00',
    refund_cutoff_at: '2026-12-07 19:00:00+00',
    capacity: 10,
    access: 'public',
    active: true,
    price_public: '50.00',
    price_pre_herd: '40.00',
    price_herd: '30.00',
  })
}

/**
 * `work` on a fresh seed. With `invariants`, the all-Worker sweep's money invariants (testing/replay/invariants.ts) are
 * checked on what it leaves, and none may be broken: no event booking with more back than it paid, and the places' card
 * money what Stripe refunded on the payment. Not for a run with a Refund the rest on an event line: its card money is on
 * the line, not the places, so the places' figure reads less than Stripe's (as before W86c2).
 */
async function onASeed(work: (stripe: FakeStripe) => Promise<void>, { invariants = false } = {}): Promise<void> {
  const sweep: InvariantSweep = { wrong: [], needed: [], bookingsChecked: 0 }
  const scenario: Scenario = {
    name: 'w86c2 several events money',
    seed: seedTwoEvents,
    async run({ stripe }) {
      replayStripe.current = stripe
      try {
        await work(stripe)
      } finally {
        replayStripe.current = null
      }
    },
  }
  await replay(environment, invariants ? watchedForInvariants(scenario, sweep) : scenario, (_db, stripe) => ({ name: 'test', call: async () => stripe }))
  if (invariants) expect(sweep).toMatchObject({ wrong: [], needed: [] })
}

const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexGuest = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
/** A line of `eventId` for Sam, and Alex too when `withAlex`. */
const eventLine = (eventId: string, withAlex = false) => ({ eventId, accountHolderAttending: true, ...(withAlex ? { guestsOver18Confirmed: true } : {}), attendees: withAlex ? [samAttending, alexGuest] : [samAttending] })
const soap = { productVariantId: ID.variant, quantity: 1 }

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query<{ v: T }>(sql, params as never[]))[0]?.v as T
const placed = (answer: OrderAnswer): PlaceOrderOutput => {
  if (!answer.body.ok) throw new Error(`refused: ${JSON.stringify(answer.body.error)}`)
  return answer.body.data
}

interface TwoEvents {
  orderId: string
  /** Full Moon's booking, then New Moon's: the order's line order. */
  a: string
  b: string
  intent: string | null
}

/** Sam's order of Full Moon (`aWithAlex`: Sam and Alex, £80; else Sam, £40) and New Moon (Sam, £50), and `more`. */
async function samsTwoEvents(payment: Record<string, unknown>, { aWithAlex = true, more = {} as Record<string, unknown> } = {}): Promise<TwoEvents> {
  const input = await withQuotedCardFigure(orderInput({ customerId: ID.customer, events: [eventLine(ID.event, aWithAlex), eventLine(EVENT_B)], ...more, payment }))
  const data = placed(await postOrder(input))
  const [a, b] = data.eventBookingIds as [string, string]
  return { orderId: data.orderId, a, b, intent: await one<string | null>('SELECT stripe_payment_intent_id AS v FROM orders WHERE id = $1', [data.orderId]) }
}

const asStaff = (stripe: FakeStripe): EventCancelOptions => ({ actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), canIssueRefunds: true, stripe: () => stripe })
const orderOptions = (stripe: FakeStripe) => ({ actor: { type: 'staff' as const, id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => stripe })
const placesOf = async (eventBookingId: string) => (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1 ORDER BY created_at, id', [eventBookingId])).map((row) => row.id)
/** A cancel as the dialog presses it: the quote's value confirmed. */
async function cancel(target: Db, stripe: FakeStripe, eventBookingId: string, refund: 'card' | 'credit', attendeeIds?: string[]) {
  const quote = await quoteEventPlacesCancel(db, eventBookingId, attendeeIds)
  return cancelEventPlaces(target, eventBookingId, { ...(attendeeIds ? { attendeeIds } : {}), refund, confirmed: { refund: quote.value } }, asStaff(stripe))
}
/** The database as R1 meets it, with each released place of `eventId` sold again straight after R1 commits. */
const resoldAfterR1 = (eventId: string): Db => {
  let count = 0
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
      return async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
        count += 1
        const result = await target.transaction(work)
        if (count === 1) await target.query('UPDATE events SET places_booked = capacity WHERE id = $1', [eventId])
        return result
      }
    },
  })
}
const refusal = () => fakeStripeErrors.invalid('charge_disputed', 'This charge is disputed.')

const eventOwed = async (eventBookingId: string) => one<string>('SELECT refund_owed_amount::text AS v FROM event_bookings WHERE id = $1', [eventBookingId])
const orderOwn = async (orderId: string) => one<string>('SELECT refund_owed_amount::text AS v FROM orders WHERE id = $1', [orderId])
const lineCard = async (eventBookingId: string) => one<string>("SELECT card_refunded_amount::text AS v FROM order_line_items WHERE event_booking_id = $1 AND item_type = 'event'", [eventBookingId])
/** In amount order, largest first: two presses' rows can share a moment on the tests' frozen clock. */
const storeCreditRows = async () =>
  db.query<{ amount: string; order_id: string | null; event_booking_id: string | null }>(
    "SELECT amount::text AS amount, order_id, event_booking_id FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'refund' ORDER BY amount DESC, id",
    [ID.customer]
  )
/** The newest audit row of `action`, as the rows were written (`at`, then their order on the page). */
const newestRow = async (action: string) => one<Record<string, unknown>>('SELECT details AS v FROM audit_log WHERE action = $1 ORDER BY at DESC, ctid DESC LIMIT 1', [action])
const cardBack = (stripe: FakeStripe, intent: string | null) => (intent ? (stripe.refundedByIntent.get(intent) ?? 0) / 100 : 0)

describe('two events in one order paid by card, store credit and a gift card (the W86c2 checks)', () => {
  // £130: Full Moon £80 (Sam and Alex), New Moon £50; £30 of store credit, £20 on the gift card, £80 on the card.
  const payment = { method: 'card', storeCredit: { amount: 30 }, giftCards: [{ giftCardId: ID.giftCard, amount: 20 }] }

  it('each cancelled whole in turn to the card: the card gives back its £80 and no more, the rest to store credit, the last taking what is left; each store credit row names its own event booking', async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await samsTwoEvents(payment)
      expect(await cancel(db, stripe, a, 'card')).toMatchObject({ places: 2, cardRefundedAmount: 80, storeCreditRefundedAmount: 0 })
      expect(await cancel(db, stripe, b, 'card')).toMatchObject({ places: 1, cardRefundedAmount: 0, storeCreditRefundedAmount: 50 })
      expect(cardBack(stripe, intent)).toBe(80)
      expect(await storeCreditRows()).toEqual([{ amount: '50.00', order_id: orderId, event_booking_id: b }])
      expect([await lineCard(a), await lineCard(b)]).toEqual(['80.00', '0.00'])
    }, { invariants: true })
  })

  it('the other way round, New Moon first: £50 to the card, then Full Moon takes the card\'s last £30 and £50 of store credit, its row naming Full Moon\'s booking', async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await samsTwoEvents(payment)
      expect(await cancel(db, stripe, b, 'card')).toMatchObject({ cardRefundedAmount: 50, storeCreditRefundedAmount: 0 })
      expect((await quoteEventPlacesCancel(db, a, undefined))).toMatchObject({ value: 80, cardAmount: 30, storeCreditAmount: 50, refundOwed: 0 })
      expect(await cancel(db, stripe, a, 'card')).toMatchObject({ cardRefundedAmount: 30, storeCreditRefundedAmount: 50 })
      expect(cardBack(stripe, intent)).toBe(80)
      expect(await storeCreditRows()).toEqual([{ amount: '50.00', order_id: orderId, event_booking_id: a }])
    }, { invariants: true })
  })

  it('each to store credit: two rows, each naming its event booking, £130 in all', async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await samsTwoEvents(payment)
      await cancel(db, stripe, a, 'credit')
      await cancel(db, stripe, b, 'credit')
      expect(cardBack(stripe, intent)).toBe(0)
      expect(await storeCreditRows()).toEqual([
        { amount: '80.00', order_id: orderId, event_booking_id: a },
        { amount: '50.00', order_id: orderId, event_booking_id: b },
      ])
    }, { invariants: true })
  })
})

describe('money owed on each event booking of the order (migration 038)', () => {
  it("a place of each cancelled to the card, refused, the places sold again: each booking owes its own; each attendee row shows its own; Refund the rest on the order gives both, each on its own event line", async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await samsTwoEvents({ method: 'card' })
      // Room for exactly what is booked: a place released is sold again before Stripe answers.
      await db.query('UPDATE events SET capacity = places_booked WHERE id = ANY($1::uuid[])', [[ID.event, EVENT_B]])
      const [samsA] = await placesOf(a)
      stripe.failNext('refunds.create', { kind: 'error', error: refusal() })
      expect(await cancel(resoldAfterR1(ID.event), stripe, a, 'card', [samsA as string])).toMatchObject({ places: 1, cardRefundedAmount: 0, refundOwed: 40 })
      stripe.failNext('refunds.create', { kind: 'error', error: refusal() })
      expect(await cancel(resoldAfterR1(EVENT_B), stripe, b, 'card')).toMatchObject({ places: 1, cardRefundedAmount: 0, refundOwed: 50 })
      // Each its own, nothing on the order's own figure. Until W86c2 the order held £90 and each row showed it.
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['40.00', '50.00', '0.00'])
      expect(await loadEventAttendeeBooking(db, a)).toMatchObject({ order_id: orderId, refund_owed_amount: '40.00' })
      expect(await loadEventAttendeeBooking(db, b)).toMatchObject({ order_id: orderId, refund_owed_amount: '50.00' })
      expect(await quoteEventPlacesCancel(db, a, undefined)).toMatchObject({ value: 40, refundOwed: 40 })
      // The order's bar settles both: £90, to the card, each part recorded on its own event's line.
      const rest = await refundOrderOwed(db, orderId, { amount: 90, refundMethod: 'card' }, orderOptions(stripe))
      expect(rest).toMatchObject({ cardRefundedAmount: 90, storeCreditRefundedAmount: 0, refundOwed: 0 })
      expect(cardBack(stripe, intent)).toBe(90)
      expect([await lineCard(a), await lineCard(b)]).toEqual(['40.00', '50.00'])
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['0.00', '0.00', '0.00'])
      // The claim says what it took off each figure, so a refused card part puts each back (the undo).
      const claim = await newestRow('order.refund_claimed')
      expect(claim).toMatchObject({ kind: 'refund_owed', amount: 90, owedFrom: { order: 0, eventBookings: [{ eventBookingId: a, amount: 40 }, { eventBookingId: b, amount: 50 }] } })
    })
  })

  it('Refund the rest refused by Stripe: the undo puts each event booking its own money owed back, exactly', async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b } = await samsTwoEvents({ method: 'card' })
      // Test data standing in for two place refunds that never went: £40 owed on Full Moon's booking, £50 on New Moon's.
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [40, a])
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [50, b])
      stripe.failNext('refunds.create', { kind: 'error', error: refusal() })
      await expect(refundOrderOwed(db, orderId, { amount: 90, refundMethod: 'card' }, orderOptions(stripe))).rejects.toMatchObject({ code: 'PAYMENT_FAILED' })
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['40.00', '50.00', '0.00'])
    })
  })

  it("Refund the rest that Stripe never got: once reconcile finds no refund, each event booking owes its own again (from the card part's lines), and nothing is sent again", async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await samsTwoEvents({ method: 'card' })
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [40, a])
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [50, b])
      stripe.failNext('refunds.create', { kind: 'unreachable' })
      stripe.failNext('refunds.create', { kind: 'unreachable' })
      expect(await refundOrderOwed(db, orderId, { amount: 90, refundMethod: 'card' }, orderOptions(stripe))).toMatchObject({ held: { reason: 'refund_unconfirmed' } })
      // R1 took it off each figure; it waits there for reconcile.
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['0.00', '0.00', '0.00'])
      vi.setSystemTime(Date.now() + 16 * 60_000)
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['40.00', '50.00', '0.00'])
      expect(await newestRow('order.refund_finished')).toMatchObject({ outcome: 'owed', cardRefunded: 0, owed: 90 })
      expect([await lineCard(a), await lineCard(b)]).toEqual(['0.00', '0.00'])
      expect(cardBack(stripe, intent)).toBe(0)
      // Stripe got neither try, and reconcile never sends one: none reached it, then or after.
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect(stripe.refundsSent).toEqual([])
      expect([await eventOwed(a), await eventOwed(b)]).toEqual(['40.00', '50.00'])
    })
  })

  it("It already arrived for part of it: the order's own figure first, then each event booking in line order; on the card, each part recorded on its own lines", async () => {
    await onASeed(async () => {
      const { orderId, a, b } = await samsTwoEvents({ method: 'card' }, { aWithAlex: false, more: { products: [soap] } })
      // Test data standing in for three refunds that never went: the soap's £12 (the order's own), £40 and £50.
      await db.query('UPDATE orders SET refund_owed_amount = 12 WHERE id = $1', [orderId])
      await db.query("UPDATE order_line_items SET refunded_at = now(), refund_method = 'card' WHERE order_id = $1 AND item_type = 'product'", [orderId])
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [40, a])
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [50, b])
      const by = { actor: { type: 'staff' as const, id: ID.staff }, requestId: crypto.randomUUID() }
      expect(await orderOwedArrived(db, orderId, { amount: 30, reason: 'Seen on their balance' }, by)).toMatchObject({ refundOwed: 72 })
      expect([await orderOwn(orderId), await eventOwed(a), await eventOwed(b)]).toEqual(['0.00', '22.00', '50.00'])
      // On the card: Full Moon's last £22 on its line, then £8 of New Moon's on its own.
      expect(await orderOwedArrived(db, orderId, { amount: 30, reason: 'Seen in Stripe', arrivedOn: 'card' }, { ...by, requestId: crypto.randomUUID() })).toMatchObject({ refundOwed: 42 })
      expect([await eventOwed(a), await eventOwed(b)]).toEqual(['0.00', '42.00'])
      expect([await lineCard(a), await lineCard(b)]).toEqual(['22.00', '8.00'])
      const arrived = await newestRow('order.owed_arrived')
      expect(arrived).toMatchObject({ amount: 30, owedBefore: 72, owedAfter: 42, owedFrom: { order: 0, eventBookings: [{ eventBookingId: a, amount: 22 }, { eventBookingId: b, amount: 8 }] } })
    })
  })

  it("a place's card refund that fails later is owed on its own event booking, the order listed with it on the money-owed list; the other event owes nothing", async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b } = await samsTwoEvents({ method: 'card' })
      const [samsA] = await placesOf(a)
      expect(await cancel(db, stripe, a, 'card', [samsA as string])).toMatchObject({ cardRefundedAmount: 40 })
      vi.setSystemTime(Date.now() + 5 * 60_000)
      stripe.settleRefund(stripe.refundsSent[0]?.id as string, 'failed')
      vi.setSystemTime(Date.now() + 25 * 60 * 60_000)
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect([await eventOwed(a), await eventOwed(b), await orderOwn(orderId)]).toEqual(['40.00', '0.00', '0.00'])
      const listed = (await moneyOwedList(db)).owed
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({ on: 'order', orderId, amount: 40 })
      expect(listed[0]?.eventBookings?.map((one) => one.eventBookingId).sort()).toEqual([a, b].sort())
    })
  })

  it("an event's refund and a product's both fail later: the event booking owes its own, the order its own; Refund the rest puts each part back on its own line (the order's own never on the event's)", async () => {
    await onASeed(async (stripe) => {
      // Full Moon (Sam, £40) and a soap (£12), all on the card.
      const input = await withQuotedCardFigure(orderInput({ customerId: ID.customer, events: [eventLine(ID.event)], products: [soap], payment: { method: 'card' } }))
      const { orderId, eventBookingIds } = placed(await postOrder(input))
      const a = (eventBookingIds as string[])[0] as string
      const soapLine = await one<string>("SELECT id AS v FROM order_line_items WHERE order_id = $1 AND item_type = 'product'", [orderId])
      expect(await cancel(db, stripe, a, 'card')).toMatchObject({ cardRefundedAmount: 40 })
      expect(await refundOrderLines(db, orderId, { lineItemIds: [soapLine], refundMethod: 'card', restock: { [soapLine]: false }, confirmed: { amount: 12 } }, orderOptions(stripe))).toMatchObject({ cardRefundedAmount: 12 })
      // Both lines are stamped `card`; then both refunds fail, and a day later reconcile hears of it.
      vi.setSystemTime(Date.now() + 5 * 60_000)
      for (const sent of stripe.refundsSent) stripe.settleRefund(sent.id, 'failed')
      vi.setSystemTime(Date.now() + 25 * 60 * 60_000)
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect([await eventOwed(a), await orderOwn(orderId)]).toEqual(['40.00', '12.00'])
      expect([await lineCard(a), await one<string>('SELECT card_refunded_amount::text AS v FROM order_line_items WHERE id = $1', [soapLine])]).toEqual(['0.00', '0.00'])
      // The bar's Refund the rest: £52 to the card, the soap's £12 on its line and the event's £40 on the event's.
      expect(await refundOrderOwed(db, orderId, { amount: 52, refundMethod: 'card' }, orderOptions(stripe))).toMatchObject({ cardRefundedAmount: 52, storeCreditRefundedAmount: 0, refundOwed: 0 })
      expect([await lineCard(a), await one<string>('SELECT card_refunded_amount::text AS v FROM order_line_items WHERE id = $1', [soapLine])]).toEqual(['40.00', '12.00'])
      expect([await eventOwed(a), await orderOwn(orderId)]).toEqual(['0.00', '0.00'])
    })
  })

  it("the whole-event cancel's overview shows each booking its own money owed, not the order's", async () => {
    await onASeed(async () => {
      const { a, b } = await samsTwoEvents({ method: 'card' })
      await db.query('UPDATE event_bookings SET refund_owed_amount = $1 WHERE id = $2', [40, a])
      expect((await eventCancelOverview(db, ID.event))?.bookings).toMatchObject([{ eventBookingId: a, refundOwed: 40 }])
      // New Moon's booking owes nothing: until W86c2 it showed its order's £40 too.
      const newMoon = (await eventCancelOverview(db, EVENT_B))?.bookings
      expect(newMoon).toHaveLength(1)
      expect(newMoon?.[0]).toMatchObject({ eventBookingId: b })
      expect(newMoon?.[0]).not.toHaveProperty('refundOwed')
    })
  })
})

describe("the event line's own card money caps the card part (the W86a plan 5.2 item 4)", () => {
  it("with the order's card money left above the line's, the card part is the line's: the quote says so, and the cancel sends it and the rest to store credit", async () => {
    await onASeed(async (stripe) => {
      // Full Moon (Sam and Alex, £80) and a soap (£12) on the card, £92.
      const input = await withQuotedCardFigure(orderInput({ customerId: ID.customer, events: [eventLine(ID.event, true)], products: [soap], payment: { method: 'card' } }))
      const { orderId, eventBookingIds } = placed(await postOrder(input))
      const a = (eventBookingIds as string[])[0] as string
      // Test data standing in for £50 of the event line's card money gone back by another way (It already arrived on
      // the card): the order's card has £42 left, the line £30.
      await db.query("UPDATE order_line_items SET card_refunded_amount = 50 WHERE order_id = $1 AND item_type = 'event'", [orderId])
      const [samsA] = await placesOf(a)
      expect(await quoteEventPlacesCancel(db, a, [samsA as string])).toMatchObject({ value: 40, cardAmount: 30, storeCreditAmount: 10 })
      expect(await cancel(db, stripe, a, 'card', [samsA as string])).toMatchObject({ cardRefundedAmount: 30, storeCreditRefundedAmount: 10 })
    })
  })
})

// W86c2a (the W86c2 review's S1 and its test R5a). An order of events only has no line of its own, so Refund the
// rest puts the order's own part on its oldest line, an event line, beside that event booking's part. Until W86c2a,
// card money that never went (or failed later) was owed again by the line's kind alone, so the order's own part came
// back owed on that event booking. The claim now records whose money each line holds (`owedLines`).
describe("the order's own money owed on an event line (W86c2 review S1)", () => {
  /** Full Moon (Sam and Alex, £80) and New Moon (£50) on the card, £130; £30 owed on the order's own figure and £40 on Full Moon's. */
  async function ownAndFullMoonOwed(): Promise<TwoEvents & { fullMoonLine: string }> {
    const two = await samsTwoEvents({ method: 'card' })
    // Test data standing in for £30 on the order's own figure (the W86c2 report's decision 9: an event's money owed by
    // the old Worker between 038 and its push) and £40 of a place refund on Full Moon's booking that never went.
    await db.query('UPDATE orders SET refund_owed_amount = 30 WHERE id = $1', [two.orderId])
    await db.query('UPDATE event_bookings SET refund_owed_amount = 40 WHERE id = $1', [two.a])
    const fullMoonLine = await one<string>("SELECT id AS v FROM order_line_items WHERE order_id = $1 AND item_type = 'event' AND event_booking_id = $2", [two.orderId, two.a])
    return { ...two, fullMoonLine }
  }

  it("R5a: Refund the rest to the card, its card part failing later: the claim records both parts on Full Moon's line, and each figure is owed again as it was (£30 the order's, £40 Full Moon's)", async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent, fullMoonLine } = await ownAndFullMoonOwed()
      expect(await refundOrderOwed(db, orderId, { amount: 70, refundMethod: 'card' }, orderOptions(stripe))).toMatchObject({ cardRefundedAmount: 70, storeCreditRefundedAmount: 0, refundOwed: 0 })
      expect(await newestRow('order.refund_claimed')).toMatchObject({
        kind: 'refund_owed',
        owedFrom: { order: 30, eventBookings: [{ eventBookingId: a, amount: 40 }] },
        owedLines: [
          { lineId: fullMoonLine, eventBookingId: null, amount: 30 },
          { lineId: fullMoonLine, eventBookingId: a, amount: 40 },
        ],
        plan: { card: [{ amount: 70, lines: [{ lineId: fullMoonLine, amount: 70 }] }] },
      })
      expect([await orderOwn(orderId), await eventOwed(a), await eventOwed(b)]).toEqual(['0.00', '0.00', '0.00'])
      vi.setSystemTime(Date.now() + 5 * 60_000)
      stripe.settleRefund(stripe.refundsSent.at(-1)?.id as string, 'failed')
      vi.setSystemTime(Date.now() + 25 * 60 * 60_000)
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      // The total is £70 either way; until W86c2a Full Moon read £70 and the order £0.
      expect([await orderOwn(orderId), await eventOwed(a), await eventOwed(b)]).toEqual(['30.00', '40.00', '0.00'])
      expect(await lineCard(a)).toBe('0.00')
      // Stripe put the failed refund's money back on the payment.
      expect(cardBack(stripe, intent)).toBe(0)
      expect(await newestRow('order.refund_failed_later')).toMatchObject({ owed: 70 })
    })
  })

  it("the same Refund the rest that Stripe never got: once reconcile finds no refund, each figure is owed again from the claim's record (£30 the order's, £40 Full Moon's)", async () => {
    await onASeed(async (stripe) => {
      const { orderId, a, b, intent } = await ownAndFullMoonOwed()
      stripe.failNext('refunds.create', { kind: 'unreachable' })
      stripe.failNext('refunds.create', { kind: 'unreachable' })
      expect(await refundOrderOwed(db, orderId, { amount: 70, refundMethod: 'card' }, orderOptions(stripe))).toMatchObject({ held: { reason: 'refund_unconfirmed' } })
      vi.setSystemTime(Date.now() + 16 * 60_000)
      await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect(await newestRow('order.refund_finished')).toMatchObject({ outcome: 'owed', cardRefunded: 0, owed: 70 })
      expect([await orderOwn(orderId), await eventOwed(a), await eventOwed(b)]).toEqual(['30.00', '40.00', '0.00'])
      expect(await lineCard(a)).toBe('0.00')
      expect(cardBack(stripe, intent)).toBe(0)
    })
  })

  it("a Refund the rest of only the order's own money records no owedLines (L7: as before W86c2a)", async () => {
    await onASeed(async (stripe) => {
      const { orderId } = await samsTwoEvents({ method: 'card' })
      await db.query('UPDATE orders SET refund_owed_amount = 30 WHERE id = $1', [orderId])
      expect(await refundOrderOwed(db, orderId, { amount: 30, refundMethod: 'card' }, orderOptions(stripe))).toMatchObject({ cardRefundedAmount: 30, refundOwed: 0 })
      const claim = await newestRow('order.refund_claimed')
      expect(claim).toMatchObject({ kind: 'refund_owed', amount: 30 })
      expect(claim).not.toHaveProperty('owedFrom')
      expect(claim).not.toHaveProperty('owedLines')
    })
  })
})
