import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { replay, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { orderInput, postOrder, withQuotedCardFigure, type OrderAnswer } from '@/server/rules/testing/sweep/order-presses'
import { ID, laterPublicSession, paidSeat, sam, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { insert } from '@/server/rules/testing/database'
import { asTheDeskCouldBeforeWQ118 } from '@/server/rules/testing/sweep/old-states'
import { BOOKING_ADMIN_NEW_WORDS } from '@/server/rules/bookings/admin-failure-messages'
import { CARD_PAYMENT_OPEN_MESSAGE } from '@/server/rules/bookings/failure-messages'
import type { PendingSnapshot } from './pending-order'
import { reconcile, SCHEDULED_LIMITS } from './reconcile'
import { changedSince, PARTS_SQL, unchangedBookings, undoOrder, type BookingInUse } from './undo-order'

// W12 item 1 (W10 review L1): the one undo refuses `changed_since` when old code has changed the held
// booking since T1 wrote it, so a reconcile run after 15 minutes can't give the places and the pass
// session back a second time. R1 is the review's proof (briefs/W10-review-logs), now the test.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())

const asReconcile = { actor: { type: 'system' as const, id: null }, requestId: 'w12-reconcile' }
const soap = { productVariantId: ID.variant, quantity: 1, unitPrice: 12 }
const alex = { name: 'Alex Guest', email: 'alex@example.com' }

async function counts() {
  const session = (await db.query<{ n: number }>('SELECT total_booked AS n FROM sessions WHERE id = $1', [ID.session]))[0]?.n
  const pass = (await db.query<{ n: number }>('SELECT sessions_remaining AS n FROM customer_session_passes WHERE id = $1', [ID.ownedPass]))[0]?.n
  const stock = (await db.query<{ n: number }>('SELECT stock_quantity AS n FROM product_variants WHERE id = $1', [ID.variant]))[0]?.n
  return { session, pass, stock }
}

const errorOf = (answer: OrderAnswer) => (answer.body.ok ? null : { code: answer.body.error.code })

interface Held {
  orderId: string
  bookingId: string
  stripe: FakeStripe
}

/**
 * A card order Stripe can't be reached for, twice: held PAYMENT_UNCONFIRMED with its claims (W10), then
 * `after` runs on it (old code, 16 minutes on, when the old booking checks no longer see it). W86c1a (WQ118): the desk
 * refuses such a press now, so each is made as the desk could before WQ118 (old-states.ts).
 */
async function heldThen(booking: Record<string, unknown>, after: (held: Held) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w12 changed_since',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await laterPublicSession(seedDb)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
        stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
        const answer = await postOrder(await withQuotedCardFigure(orderInput({ customerId: ID.customer, booking, products: [soap], payment: { method: 'card' } })))
        expect(errorOf(answer)).toEqual({ code: 'PAYMENT_UNCONFIRMED' })
        const orderId = (await db.query<{ id: string }>("SELECT id FROM orders WHERE payment_status = 'pending'"))[0]?.id as string
        const bookingId = (await db.query<{ id: string }>('SELECT id FROM bookings WHERE customer_id = $1', [ID.customer]))[0]?.id as string
        vi.setSystemTime(Date.now() + 16 * 60_000)
        await after({ orderId, bookingId, stripe })
      },
    },
    (_db, stripe) => ({ name: 'test', call: async () => stripe })
  )
}

const passSeat = { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass }

describe('the one undo refuses changed_since (W10 review L1)', () => {
  it('R1: a pass seat and a soap held on the card; staff cancel the booking in the old app after 15 minutes; the undo refuses and changes nothing (counts 0 / 3 / 4)', async () => {
    let before: Awaited<ReturnType<typeof counts>> | null = null
    await heldThen(passSeat, async ({ orderId, bookingId, stripe }) => {
      expect(await counts()).toEqual({ session: 1, pass: 2, stock: 4 })
      const cancelled = await asTheDeskCouldBeforeWQ118(db, orderId, () => workerSide()(db, stripe).call('cancelCreditBooking', { bookingId }))
      expect(cancelled).toMatchObject({ cancelled: true })
      before = await counts()
      expect(before).toEqual({ session: 0, pass: 3, stock: 4 })
      const undo = await undoOrder(db, orderId, { ...asReconcile, why: 'nothing found in Stripe' })
      expect(undo).toEqual({ undone: false, reason: 'changed_since', changed: ['the booking is cancelled'] })
      // Exactly as old Cancel left it: the place and the pass session given back once, the soap still held.
      expect(await counts()).toEqual({ session: 0, pass: 3, stock: 4 })
      expect((await db.query('SELECT payment_status FROM orders WHERE id = $1', [orderId]))[0]).toEqual({ payment_status: 'pending' })
      expect(await db.query("SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'order.undo'", [orderId])).toEqual([])
    })
  })

  it('a booking the old app moved to another session: refused, nothing given back on either session', async () => {
    await heldThen(paidSeat([sam]), async ({ orderId, bookingId, stripe }) => {
      const moved = await asTheDeskCouldBeforeWQ118(db, orderId, () => workerSide()(db, stripe).call('moveBooking', { bookingId, newSessionId: ID.laterPublicSession, confirmed: true }))
      expect(moved).toMatchObject({ moved: true })
      const sessions = async () => db.query<{ id: string; total_booked: number }>('SELECT id, total_booked FROM sessions WHERE id = ANY($1::uuid[]) ORDER BY id', [[ID.session, ID.laterPublicSession]])
      const atMove = await sessions()
      const undo = await undoOrder(db, orderId, { ...asReconcile, why: 'nothing found in Stripe' })
      expect(undo).toEqual({ undone: false, reason: 'changed_since', changed: ['the booking was moved to another session'] })
      expect(await sessions()).toEqual(atMove)
      expect((await counts()).stock).toBe(4)
    })
  })

  it('a guest the old app added to the held booking: refused (party size 2, not 1)', async () => {
    await heldThen(paidSeat([sam]), async ({ orderId, bookingId, stripe }) => {
      const old = workerSide()(db, stripe)
      const guest = { bookingId, guestName: alex.name, guestEmail: alex.email, guestsOver18Confirmed: true }
      const added = await asTheDeskCouldBeforeWQ118(db, orderId, async () => {
        await old.call('addBookingGuest', guest)
        return old.call('addBookingGuest', { ...guest, payment: { method: 'cash', confirmedCashAmount: 20 } })
      })
      expect(added).toMatchObject({ added: true })
      const undo = await undoOrder(db, orderId, { ...asReconcile, why: 'nothing found in Stripe' })
      // W86c1a (WQ118): the guest's seat is on her own paid order (Add Guest's line names the booking), so that is said too.
      expect(undo).toEqual({ undone: false, reason: 'changed_since', changed: ['the party size is 2, not 1', 'the booking has a guest added since, on another order'] })
      expect((await counts()).session).toBe(2)
    })
  })

  it('nothing changed after 16 minutes: undone, everything given back once', async () => {
    await heldThen(passSeat, async ({ orderId }) => {
      expect(await undoOrder(db, orderId, { ...asReconcile, why: 'nothing found in Stripe' })).toEqual({ undone: true })
      expect(await counts()).toEqual({ session: 0, pass: 3, stock: 5 })
    })
  })
})

describe('W86c1a (WQ118; W86c1 review S2): the undo never removes a booking something else now depends on', () => {
  it('R4b: a towel paid in cash on the held booking: refused at the desk now; made before WQ118, reconcile leaves the order for a person and the towel stays', async () => {
    await heldThen(paidSeat([sam]), async ({ orderId, bookingId, stripe }) => {
      const desk = workerSide()(db, stripe)
      const towel = { bookingId, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'cash' } }
      // W86c2 (W86c1a needs-decision 2): in the card words, as the order is held on the saved card.
      expect(await desk.call('addBookingGuest', towel)).toMatchObject({ added: false, reason: 'card_payment_open', message: CARD_PAYMENT_OPEN_MESSAGE })
      expect(await asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('addBookingGuest', towel))).toMatchObject({ added: true })
      const towelOrder = (await db.query<{ order_id: string }>('SELECT order_id FROM addon_order_lines WHERE booking_id = $1 AND order_id IS DISTINCT FROM $2', [bookingId, orderId]))[0]?.order_id
      const before = await counts()
      replayStripe.current = stripe
      expect(await reconcile(db, stripe, { ...asReconcile, ...SCHEDULED_LIMITS })).toMatchObject({
        undone: 0,
        left: 1,
        items: [{ id: orderId, outcome: 'left', reason: 'changed_since', detail: 'the booking has an add-on added since' }],
      })
      // Nothing given back or removed: the towel on its own paid order, the booking, the held order and its soap.
      expect(await db.query('SELECT payment_status, order_total::text AS order_total FROM orders WHERE id = $1', [towelOrder])).toEqual([{ payment_status: 'paid', order_total: '5.00' }])
      expect(await db.query('SELECT count(*)::int AS n FROM addon_order_lines WHERE order_id = $1 AND booking_id = $2', [towelOrder, bookingId])).toEqual([{ n: 1 }])
      expect(await db.query('SELECT status FROM bookings WHERE id = $1', [bookingId])).toEqual([{ status: 'confirmed' }])
      expect((await db.query('SELECT payment_status FROM orders WHERE id = $1', [orderId]))[0]).toEqual({ payment_status: 'pending' })
      expect(await counts()).toEqual(before)
    })
  })

  it('a check-in on the held booking: refused at the desk now; made before WQ118, the undo leaves the order for a person and the visit keeps its pass session', async () => {
    await heldThen(passSeat, async ({ orderId, bookingId, stripe }) => {
      const desk = workerSide()(db, stripe)
      await expect(desk.call('setBookingCheckedIn', { bookingId, checkedIn: true })).rejects.toThrow(BOOKING_ADMIN_NEW_WORDS.paymentOpenCheckIn)
      expect((await db.query('SELECT checked_in_at FROM bookings WHERE id = $1', [bookingId]))[0]).toEqual({ checked_in_at: null })
      await asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('setBookingCheckedIn', { bookingId, checkedIn: true }))
      expect(await counts()).toEqual({ session: 1, pass: 2, stock: 4 })
      expect(await undoOrder(db, orderId, { ...asReconcile, why: 'nothing found in Stripe' })).toEqual({ undone: false, reason: 'changed_since', changed: ['the booking is checked in'] })
      expect(await counts()).toEqual({ session: 1, pass: 2, stock: 4 })
      expect(await db.query("SELECT status, checked_in_at IS NOT NULL AS checked_in FROM bookings WHERE id = $1", [bookingId])).toEqual([{ status: 'confirmed', checked_in: true }])
    })
  })

  it("PARTS_SQL names each kind on its own (checked in, another order's or no order's add-on, another order's line, a store credit row, a gift card payment not the order's), and none of the order's own rows", async () => {
    const towel = { addonId: ID.addon, quantity: 1, unitPrice: 5, redemptionSource: 'paid' }
    await heldThen({ ...paidSeat([sam]), addons: [towel] }, async ({ orderId, bookingId }) => {
      const inUse = async () => (await db.query<{ bookings_in_use: BookingInUse[] }>(PARTS_SQL, [orderId]))[0]?.bookings_in_use
      const none: BookingInUse = { id: bookingId, checked_in: false, other_addons: false, other_lines: false, store_credit: false, gift_card_uses: false }
      // As T1 wrote it: its own line and its own add-on line name the booking, and count for nothing.
      expect(await db.query('SELECT count(*)::int AS n FROM addon_order_lines WHERE booking_id = $1 AND order_id = $2', [bookingId, orderId])).toEqual([{ n: 1 }])
      expect(await inUse()).toEqual([])
      const other = await insert(db, 'orders', { customer_id: ID.customer, order_total: '5.00', payment_status: 'paid', order_source: 'staff_created' })
      const alone = async (flag: keyof Omit<BookingInUse, 'id'>, write: () => Promise<unknown>, takeOff: () => Promise<unknown>) => {
        await write()
        expect(await inUse()).toEqual([{ ...none, [flag]: true }])
        await takeOff()
        expect(await inUse()).toEqual([])
      }
      const addonLine = (orderOf: string | null) =>
        insert(db, 'addon_order_lines', { booking_id: bookingId, addon_id: ID.addon, quantity: 1, price_at_purchase: '5.00', sku_at_purchase: 'TOWEL', redemption_source: 'paid', order_id: orderOf })
      const giftCardUse = (orderOf: string | null) =>
        insert(db, 'gift_card_redemptions', { gift_card_id: ID.giftCard, order_id: orderOf, booking_id: bookingId, amount_used: '5.00', redeemed_at: '2026-11-10 10:00:00+00' })
      let id = ''
      const removed = (sql: string) => () => db.query(sql, [id])
      await alone('checked_in', () => db.query('UPDATE bookings SET checked_in_at = now() WHERE id = $1', [bookingId]), () => db.query('UPDATE bookings SET checked_in_at = NULL WHERE id = $1', [bookingId]))
      await alone('other_addons', async () => (id = await addonLine(other)), removed('DELETE FROM addon_order_lines WHERE id = $1'))
      await alone('other_addons', async () => (id = await addonLine(null)), removed('DELETE FROM addon_order_lines WHERE id = $1'))
      await alone(
        'other_lines',
        async () => (id = await insert(db, 'order_line_items', { order_id: other, item_type: 'booking', quantity: 1, unit_price: '20.00', line_total: '20.00', booking_id: bookingId })),
        removed('DELETE FROM order_line_items WHERE id = $1')
      )
      await alone(
        'store_credit',
        async () => (id = await insert(db, 'store_credit_transactions', { customer_id: ID.customer, amount: '5.00', balance_after: '35.00', reason: 'refund', booking_id: bookingId, note: 'W86c1a test' })),
        removed('DELETE FROM store_credit_transactions WHERE id = $1')
      )
      await alone('gift_card_uses', async () => (id = await giftCardUse(null)), removed('DELETE FROM gift_card_redemptions WHERE id = $1'))
      await alone('gift_card_uses', async () => (id = await giftCardUse(other)), removed('DELETE FROM gift_card_redemptions WHERE id = $1'))
      // The order's own gift card payment naming the booking is the order's: it goes with the undo, so it counts for nothing.
      id = await giftCardUse(orderId)
      expect(await inUse()).toEqual([])
    })
  })
})

describe('changedSince, rule by rule', () => {
  const held = { session_id: 's1', party_size: 2 }
  const record = { held_booking: held } as unknown as PendingSnapshot
  const booking = (fields: Partial<{ session_id: string; party_size: number; status: string }>) => ({
    id: 'b1',
    session_id: 's1',
    party_size: 2,
    status: 'confirmed',
    booking_type: 'public',
    redemption_source: 'paid',
    pass_to_give_back: null,
    ...fields,
  })
  const event = (status: string) => ({ booking_id: 'e1', event_id: 'ev', places: 1, status })
  // W86c1: the parts are lists; an order of one booking and one event, as these were written before.
  type Booking = ReturnType<typeof booking>
  type Event = ReturnType<typeof event>
  // W86c1a: nothing else depends on the bookings in these (bookings_in_use is its own describe below).
  const of = (one: Booking | null, ev: Event | null) => ({ bookings: one ? [one] : [], events: ev ? [ev] : [], bookings_in_use: [] })

  it('as T1 wrote it: nothing', () => {
    expect(changedSince(record, of(booking({}), event('pending')))).toEqual([])
    expect(changedSince(record, of(booking({}), null))).toEqual([])
    expect(changedSince({} as PendingSnapshot, of(null, null))).toEqual([])
  })
  it('each change on its own', () => {
    expect(changedSince(record, of(null, null))).toEqual(['the booking is gone'])
    expect(changedSince(record, of(booking({ status: 'cancelled' }), null))).toEqual(['the booking is cancelled'])
    expect(changedSince(record, of(booking({ session_id: 's2' }), null))).toEqual(['the booking was moved to another session'])
    expect(changedSince(record, of(booking({ party_size: 1 }), null))).toEqual(['the party size is 1, not 2'])
    expect(changedSince(record, of(null, event('cancelled')))).toEqual(['the booking is gone', 'the event booking is cancelled'])
    expect(changedSince(null, of(null, event('confirmed')))).toEqual(['the event booking is confirmed'])
  })
  it('a record from before W12 (no held_booking): the status only', () => {
    expect(changedSince({} as PendingSnapshot, of(booking({ session_id: 's2', party_size: 9 }), null))).toEqual([])
    expect(changedSince({} as PendingSnapshot, of(booking({ status: 'cancelled' }), null))).toEqual(['the booking is cancelled'])
  })

  // W86c1 (W86a plan 4.4): several bookings, matched to the record by the id T1 gave each.
  const several = {
    held_bookings: [
      { booking_id: 'b1', session_id: 's1', party_size: 2 },
      { booking_id: 'b2', session_id: 's2', party_size: 1 },
      { booking_id: 'b3', session_id: 's3', party_size: 1 },
    ],
  } as unknown as PendingSnapshot
  const three = [booking({}), booking({ session_id: 's2', party_size: 1 }), booking({ session_id: 's3', party_size: 1 })].map((one, i) => ({ ...one, id: `b${i + 1}` }))

  it('several bookings as T1 wrote them: nothing, whatever order the lines read them in', () => {
    expect(changedSince(several, { bookings: three, events: [], bookings_in_use: [] })).toEqual([])
    expect(changedSince(several, { bookings: [...three].reverse(), events: [], bookings_in_use: [] })).toEqual([])
  })
  it('several bookings: each change names its booking', () => {
    const [b1, b2, b3] = three as [Booking, Booking, Booking]
    expect(changedSince(several, { bookings: [b1, b3], events: [], bookings_in_use: [] })).toEqual(['booking 2 of 3 is gone'])
    expect(changedSince(several, { bookings: [b1, { ...b2, status: 'cancelled' }, { ...b3, session_id: 's9' }], events: [], bookings_in_use: [] })).toEqual([
      'booking 2 of 3 is cancelled',
      'booking 3 of 3 was moved to another session',
    ])
    expect(changedSince(several, { bookings: [b1, b2, { ...b3, party_size: 2 }], events: [], bookings_in_use: [] })).toEqual(['booking 3 of 3: the party size is 2, not 1'])
    expect(changedSince(null, { bookings: three, events: [event('pending'), { ...event('cancelled'), booking_id: 'e2' }], bookings_in_use: [] })).toEqual(['event booking 2 of 2 is cancelled'])
  })

  // W86c1a (WQ118): what else depends on a booking is named, each kind in its own words, whatever the record holds.
  const used = (id: string, kinds: Partial<Omit<BookingInUse, 'id'>>): BookingInUse => ({
    id,
    checked_in: false,
    other_addons: false,
    other_lines: false,
    store_credit: false,
    gift_card_uses: false,
    ...kinds,
  })
  it('something else depending on the booking: each kind in its words, after any change of its own; a record from before W12 too', () => {
    const said = (kinds: Partial<Omit<BookingInUse, 'id'>>) => changedSince(record, { ...of(booking({}), null), bookings_in_use: [used('b1', kinds)] })
    expect(said({ checked_in: true })).toEqual(['the booking is checked in'])
    expect(said({ other_addons: true })).toEqual(['the booking has an add-on added since'])
    expect(said({ other_lines: true })).toEqual(['the booking has a guest added since, on another order'])
    expect(said({ store_credit: true })).toEqual(['the booking has store credit recorded against it'])
    expect(said({ gift_card_uses: true })).toEqual(['the booking has a gift card payment recorded against it'])
    expect(said({ checked_in: true, other_addons: true, other_lines: true, store_credit: true, gift_card_uses: true })).toHaveLength(5)
    expect(changedSince(record, { ...of(booking({ status: 'cancelled' }), null), bookings_in_use: [used('b1', { store_credit: true })] })).toEqual([
      'the booking is cancelled',
      'the booking has store credit recorded against it',
    ])
    expect(changedSince({} as PendingSnapshot, { ...of(booking({}), null), bookings_in_use: [used('b1', { checked_in: true })] })).toEqual(['the booking is checked in'])
  })
  it('several bookings: what depends on each names its booking, and unchangedBookings leaves it out (one booking too)', () => {
    expect(changedSince(several, { bookings: three, events: [], bookings_in_use: [used('b2', { checked_in: true })] })).toEqual(['booking 2 of 3 is checked in'])
    expect(unchangedBookings(several, { bookings: three, bookings_in_use: [used('b2', { checked_in: true })] }).map((one) => one.id)).toEqual(['b1', 'b3'])
    expect(unchangedBookings(several, { bookings: three, bookings_in_use: [] }).map((one) => one.id)).toEqual(['b1', 'b2', 'b3'])
    expect(unchangedBookings(record, { bookings: [booking({})], bookings_in_use: [used('b1', { other_addons: true })] })).toEqual([])
    expect(unchangedBookings(record, { bookings: [booking({})], bookings_in_use: [] }).map((one) => one.id)).toEqual(['b1'])
  })
})
