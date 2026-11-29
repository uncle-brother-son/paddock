import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { insert } from '@/server/rules/testing/database'
import { ID, sam, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { orderInput, postOrder, withQuotedCardFigure } from '@/server/rules/testing/sweep/order-presses'
import { replay, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { reconcile, SCHEDULED_LIMITS } from '@/server/rules/orders/reconcile'
import { BOOKING_ADMIN_NEW_WORDS } from './admin-failure-messages'
import { CARD_PAYMENT_OPEN_MESSAGE, READER_PAYMENT_OPEN_MESSAGE } from './failure-messages'

// W86c1a (WQ118, Wayne 29 Nov; W86c1 review S2): a booking can't be changed at the desk while its Worker card or reader
// payment is still unconfirmed, however old. It counts as being paid (load-booking.ts, ORDER_BEING_PAID_SQL) until
// reconcile confirms or undoes the order, or staff close it from the stuck list. Each desk action the brief names is
// pressed as its dialog presses it, through the staff app's own function, so what it answers is what the screen shows.
// W86c2 (W86c1a "needs a decision" 2): a booking held by a Worker order on the saved card is refused in the card words
// (CARD_PAYMENT_OPEN_MESSAGE), where W86c1a kept the reader's; one held by a reader order keeps the reader's.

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

// Two Core sessions of our own, ten and eleven days after the replay's day, so nothing here has started or is inside 24
// hours even three days on: every refusal below is the payment's, not the time's.
const BOOKED = '10000000-0000-4000-8000-00000086c1a1'
const LATER = '10000000-0000-4000-8000-00000086c1a2'

async function onASeed(work: (stripe: FakeStripe) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w86c1a held order',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
        await insert(seedDb, 'sessions', { ...session, id: BOOKED, start_time: '2026-11-20 10:00:00+00', end_time: '2026-11-20 11:00:00+00' })
        await insert(seedDb, 'sessions', { ...session, id: LATER, start_time: '2026-11-21 10:00:00+00', end_time: '2026-11-21 11:00:00+00' })
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        await work(stripe)
      },
    },
    (_db, stripe) => ({ name: 'test', call: async () => stripe })
  )
}

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query<{ v: T }>(sql, params as never[]))[0]?.v as T
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const asSystem = { actor: { type: 'system' as const, id: null }, requestId: 'w86c1a-held', ...SCHEDULED_LIMITS }

/** Sam and a paid guest on BOOKED, on the saved card or the reader, with the two charge attempts answered as `kind`. */
async function held(stripe: FakeStripe, method: 'card' | 'reader', kind: 'lost_response' | 'unreachable'): Promise<{ orderId: string; bookingId: string }> {
  stripe.failNext('paymentIntents.create', { kind })
  stripe.failNext('paymentIntents.create', { kind })
  const booking = { sessionId: BOOKED, guests: [sam, alex], redemptionSource: 'paid', guestsOver18Confirmed: true }
  const answer = await postOrder(await withQuotedCardFigure(orderInput({ customerId: ID.customer, booking, payment: { method } })))
  expect(answer.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
  return {
    orderId: await one<string>("SELECT id AS v FROM orders WHERE payment_status = 'pending'"),
    bookingId: await one<string>('SELECT id AS v FROM bookings WHERE customer_id = $1 AND session_id = $2', [ID.customer, BOOKED]),
  }
}

/** Everything a desk action could change on the booking, and the money it could move. */
async function bookingState(bookingId: string) {
  return {
    booking: (
      await db.query('SELECT status, session_id, party_size, price_paid::text, part_refunded_amount::text, checked_in_at FROM bookings WHERE id = $1', [bookingId])
    )[0],
    guests: await one<number>('SELECT count(*)::int AS v FROM booking_guests WHERE booking_id = $1', [bookingId]),
    addons: await one<number>('SELECT count(*)::int AS v FROM addon_order_lines WHERE booking_id = $1', [bookingId]),
    places: await one<number[]>('SELECT array_agg(total_booked ORDER BY id) AS v FROM sessions WHERE id = ANY($1::uuid[])', [[BOOKED, LATER]]),
    orders: await one<number>('SELECT count(*)::int AS v FROM orders WHERE customer_id = $1', [ID.customer]),
    storeCredit: await one<string>('SELECT store_credit_balance::text AS v FROM customers WHERE id = $1', [ID.customer]),
    flows: await one<number>('SELECT count(*)::int AS v FROM pending_reader_payments WHERE record_id = $1', [bookingId]),
  }
}

describe('W86c1a (WQ118): a held Worker order holds its bookings at the desk, however old', () => {
  it("held on the saved card (the money taken, the answer lost twice): every desk action is refused in the card words (W86c2), at 16 minutes and three days on, and nothing changes; once reconcile confirms the payment, the desk can act", async () => {
    await onASeed(async (stripe) => {
      const { orderId, bookingId } = await held(stripe, 'card', 'lost_response')
      const desk = workerSide()(db, stripe)
      const refusedEverywhere = async () => {
        const before = await bookingState(bookingId)
        const refused = { reason: 'card_payment_open', message: CARD_PAYMENT_OPEN_MESSAGE }
        // The booking window: the words every one of its buttons is greyed with (BookingDetailContent's blockedReason).
        expect(await desk.call('getBookingDetail', { bookingId })).toMatchObject({ readerPaymentOpenMessage: CARD_PAYMENT_OPEN_MESSAGE })
        // Add Guest, and add-ons on their own (the same dialog and function).
        expect(await desk.call('addBookingGuest', { bookingId, guestName: 'Jo Guest', guestEmail: 'jo@example.com', guestsOver18Confirmed: true, payment: { method: 'cash' } })).toMatchObject({ added: false, ...refused })
        expect(await desk.call('addBookingGuest', { bookingId, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'cash' } })).toMatchObject({ added: false, ...refused })
        // Check In: thrown in the Worker's words, which the Bookings page shows as its toast.
        await expect(desk.call('setBookingCheckedIn', { bookingId, checkedIn: true })).rejects.toThrow(BOOKING_ADMIN_NEW_WORDS.paymentOpenCheckIn)
        // Cancel & Refund, and Part refund: the dialogs show the refusal's words (the press here throws them, as the dialog shows them).
        await expect(desk.call('refundBooking', { bookingId, refundMethod: 'card' })).rejects.toThrow(CARD_PAYMENT_OPEN_MESSAGE)
        await expect(desk.call('refundBooking', { bookingId, refundMethod: 'card', amount: 5, reason: 'A towel was missing.' })).rejects.toThrow(CARD_PAYMENT_OPEN_MESSAGE)
        // Move.
        expect(await desk.call('moveBooking', { bookingId, newSessionId: LATER, confirmed: true, payment: { method: 'cash' } })).toMatchObject({ moved: false, ...refused })
        expect(await bookingState(bookingId)).toEqual(before)
      }

      later(16)
      await refusedEverywhere()
      // However old: three days on, still held (reconcile hasn't run), still refused.
      later(3 * 24 * 60)
      await refusedEverywhere()
      expect(await one('SELECT payment_status AS v FROM orders WHERE id = $1', [orderId])).toBe('pending')

      // Reconcile finds the payment and runs T2: paid. Nothing holds the booking now.
      replayStripe.current = stripe
      expect(await reconcile(db, stripe, asSystem)).toMatchObject({ finalised: 1 })
      expect(await one('SELECT payment_status AS v FROM orders WHERE id = $1', [orderId])).toBe('paid')
      expect(await desk.call('getBookingDetail', { bookingId })).toMatchObject({ readerPaymentOpenMessage: null })
      expect(await desk.call('setBookingCheckedIn', { bookingId, checkedIn: true })).toMatchObject({ id: bookingId, checked_in_at: expect.any(String) })
    })
  })

  it('held on the reader with no intent recorded (no clear answer twice): refused at the desk past 15 minutes too', async () => {
    await onASeed(async (stripe) => {
      const { orderId, bookingId } = await held(stripe, 'reader', 'unreachable')
      expect(await one("SELECT reader_payment->>'method' || ':' || (reader_payment ? 'payment_intent_id')::text AS v FROM orders WHERE id = $1", [orderId])).toBe('reader:false')
      later(16)
      const desk = workerSide()(db, stripe)
      const before = await bookingState(bookingId)
      expect(await desk.call('getBookingDetail', { bookingId })).toMatchObject({ readerPaymentOpenMessage: READER_PAYMENT_OPEN_MESSAGE })
      await expect(desk.call('setBookingCheckedIn', { bookingId, checkedIn: true })).rejects.toThrow(BOOKING_ADMIN_NEW_WORDS.paymentOpenCheckIn)
      expect(await desk.call('addBookingGuest', { bookingId, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'cash' } })).toMatchObject({ added: false, reason: 'reader_payment_open' })
      expect(await bookingState(bookingId)).toEqual(before)
    })
  })
})
