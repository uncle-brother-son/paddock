import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BasketQuoteOutput, PlaceOrderInput, PlaceOrderOutput } from '@/contracts'
import { POST as quoteRoute } from '@/app/api/v1/staff/quotes/basket/route'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { cancelCustomerBooking } from '@/server/rules/customer/cancels'
import { insert } from '@/server/rules/testing/database'
import { watchedForInvariants, type InvariantSweep } from '@/server/rules/testing/replay/invariants'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { ID, PROMO, sam, seed } from '@/server/rules/testing/replay/scenarios'
import { BOOKING_KINDS_ON, withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { orderInput, postOrder, withQuotedCardFigure, type OrderAnswer } from '@/server/rules/testing/sweep/order-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment, type Scenario } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { STUCK_WORDS } from '@/server/rules/orders/stuck-list'
import { CHANGED_SINCE_MESSAGE } from '@/server/rules/orders/failure-messages'
import { setStatus } from './edits'
import { CARD_PAYMENT_OPEN_MESSAGE, NO_CASH_LEFT_MESSAGE, READER_PAYMENT_OPEN_MESSAGE, REFUND_WORDS } from './failure-messages'
import { cardPaymentOnly } from './load-booking'
import { ADDONS_INSIDE_LINE, loadRefundFigures, shareOfOrder } from './money-left'

// W86c2 (Wayne's WQ114; brief W86c2 item 1; the W86a plan 5.2 item 2 and 7.2): refunds and cancels on an order that
// holds several bookings. Card money goes back first, never more than the card paid, to whichever booking asks first, as
// before. The order's gift card and store credit are shared over its booking lines once, in line order
// (money-left.ts, shareOfOrder), where until W86c2 each booking of the order set them against its own seats in full. A
// single-booking order reads exactly as before (its one line takes the order's figures). The cash a Part refund can hand
// back is still the order's cash, whichever booking asks first, and never more than was paid in cash (Q26). Also here:
// Move's promo check on the booking's own line (the W86a plan 5.2 item 5), and the add-ons inside a line read 0 on a
// new order of several bookings (5.2 item 6). On the replay seed (10 Nov 2026).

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

// Three Core sessions of our own (£20 a seat), each on its own day, five days or more after the replay's day.
const DAY15 = '10000000-0000-4000-8000-0000000086d1'
const DAY16 = '10000000-0000-4000-8000-0000000086d2'
const DAY17 = '10000000-0000-4000-8000-0000000086d3'
const DAY18 = '10000000-0000-4000-8000-0000000086d4'
const DAYS = [DAY15, DAY16, DAY17]

async function seedThree(seedDb: Db, stripe: FakeStripe): Promise<void> {
  await seed(seedDb, stripe)
  const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
  for (const [i, id] of [...DAYS, DAY18].entries()) {
    await insert(seedDb, 'sessions', { ...session, id, start_time: `2026-11-${15 + i} 10:00:00+00`, end_time: `2026-11-${15 + i} 11:00:00+00` })
  }
  // Sam has £30 of store credit (the seed's) and the £40 gift card SEEDCARD.
}

/**
 * `work` on a fresh seed. With `invariants`, the all-Worker sweep's money invariants (testing/replay/invariants.ts) are
 * checked on what it leaves, and none may be broken: on each booking no more back (card and store credit) than it paid,
 * its price paid what is left, a cancelled one all its money back; the card money on the rows what Stripe refunded; the
 * gift card lost what its redemptions say. Not for a run that hands cash back: the invariants count no cash given back.
 */
async function onASeed(work: (stripe: FakeStripe) => Promise<void>, { invariants = false } = {}): Promise<void> {
  const sweep: InvariantSweep = { wrong: [], needed: [], bookingsChecked: 0 }
  const scenario: Scenario = {
    name: 'w86c2 several bookings money',
    seed: seedThree,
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
  if (invariants) expect(sweep).toMatchObject({ wrong: [], needed: [], bookingsChecked: 3 })
}

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query<{ v: T }>(sql, params as never[]))[0]?.v as T
const placed = (answer: OrderAnswer): PlaceOrderOutput => {
  if (!answer.body.ok) throw new Error(`refused: ${JSON.stringify(answer.body.error)}`)
  return answer.body.data
}
const seat = (sessionId: string, extra: Record<string, unknown> = {}) => ({ sessionId, guests: [sam], redemptionSource: 'paid', ...extra })

/** In cash, at the quote's cash figure, as New Order's tick confirms it. */
async function inCash(basket: Record<string, unknown>): Promise<PlaceOrderInput> {
  const input = orderInput({ ...basket, payment: { method: 'cash', ...(basket['payment'] as object | undefined) } })
  const response = await quoteRoute(
    new Request('https://worker.test/api/v1/staff/quotes/basket', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.STAFF_API_KEY}`, 'x-staff-email': REPLAY_USER.email, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  )
  const quoted = (await response.json()) as { ok: boolean; data: BasketQuoteOutput }
  if (!quoted.ok) throw new Error(`The quote was refused: ${JSON.stringify(quoted)}`)
  return { ...input, confirmed: { toCollect: quoted.data.totals.toCollect.cash } }
}

/** Sam's three bookings, £20 each, in basket order (so line order) DAY15, DAY16, DAY17, paid as `payment` says. */
async function samsThree(payment: Record<string, unknown>): Promise<{ orderId: string; bookingIds: string[]; intent: string | null }> {
  const input = await withQuotedCardFigure(orderInput({ customerId: ID.customer, bookings: DAYS.map((day) => seat(day)), payment }))
  const data = placed(await postOrder(input))
  const intent = await one<string | null>('SELECT stripe_payment_intent_id AS v FROM orders WHERE id = $1', [data.orderId])
  return { orderId: data.orderId, bookingIds: data.bookingIds as string[], intent }
}

/** What has gone back to Sam: to the order's card payment (pence, as Stripe holds it), as store credit, and in cash. */
async function back(stripe: FakeStripe, intent: string | null) {
  return {
    card: intent ? (stripe.refundedByIntent.get(intent) ?? 0) / 100 : 0,
    storeCredit: Number(await one<string>("SELECT COALESCE(SUM(amount), 0)::text AS v FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'refund'", [ID.customer])),
    cash: Number(
      await one<string>(
        "SELECT COALESCE(SUM((details->'plan'->>'cash')::numeric), 0)::text AS v FROM audit_log WHERE action = 'booking.refund_claimed' AND details->>'worker' = 'true'"
      )
    ),
  }
}
const parts = async (bookingId: string) => (await loadRefundFigures(db, bookingId))?.parts

describe('WQ114: the order gift card and store credit shared over its booking lines once, in line order (shareOfOrder)', () => {
  const line = (own: boolean, seat: number) => ({ own, net_remaining: seat.toFixed(2) })

  it("its own example: three £20 lines on a £15 gift card and £15 store credit take £20, £10 and £0 of them, gift card first; each read £20 before W86c2", () => {
    const lines = [20, 20, 20]
    const shares = lines.map((_, mine) => shareOfOrder(lines.map((amount, i) => line(i === mine, amount)), 15, 15))
    expect(shares).toEqual([
      { giftCard: 15, storeCredit: 5 },
      { giftCard: 0, storeCredit: 10 },
      { giftCard: 0, storeCredit: 0 },
    ])
    // Once: the shares add up to what paid, never more.
    expect(shares.reduce((total, share) => total + share.giftCard + share.storeCredit, 0)).toBe(30)
  })

  it("an order with one booking line gives it the order's figures, as before W86c2 (its seat first: the old W70b rule)", () => {
    expect(shareOfOrder([line(true, 20)], 10, 30)).toEqual({ giftCard: 10, storeCredit: 10 })
    expect(shareOfOrder([line(true, 20)], 25, 30)).toEqual({ giftCard: 20, storeCredit: 0 })
    expect(shareOfOrder([line(true, 20)], 0, 0)).toEqual({ giftCard: 0, storeCredit: 0 })
  })

  it('a line whose money went back to the card holds less, so the next line takes what it no longer holds; a booking with two lines on the order takes both shares', () => {
    // The first line has had £20 back to the card: it holds nothing, and the second takes the £15 gift card.
    expect(shareOfOrder([line(false, 0), line(true, 20)], 15, 15)).toEqual({ giftCard: 15, storeCredit: 5 })
    // This booking's two lines (the first and the third) around another booking's: the first takes £10 of the gift card,
    // the other booking's line the gift card's last £5 and all £15 of the store credit, the third nothing.
    expect(shareOfOrder([line(true, 10), line(false, 20), line(true, 20)], 15, 15)).toEqual({ giftCard: 10, storeCredit: 0 })
    // Never below nothing, whatever the figures say.
    expect(shareOfOrder([line(true, 20)], -5, -5)).toEqual({ giftCard: 0, storeCredit: 0 })
  })
})

describe('three bookings on one order paid by card, store credit and a gift card (W86c2 checks)', () => {
  // £60: £15 store credit, £15 gift card, £30 on the saved card.
  const payment = { method: 'card', storeCredit: { amount: 15 }, giftCards: [{ giftCardId: ID.giftCard, amount: 15 }] }

  it('each cancelled in turn to the card: the card gives back its £30 and no more, whichever asks first; the rest goes to store credit; the last takes what is left; the figures share the store credit and gift card once', async () => {
    await onASeed(async (stripe) => {
      const { bookingIds, intent } = await samsThree(payment)
      const [a, b, c] = bookingIds as [string, string, string]
      // Before anything goes back each booking can take £20 of the card (whichever asks first, as before W86c2).
      for (const id of bookingIds) expect(await parts(id)).toEqual({ card: 20, giftCard: 0, storeCredit: 0, cash: 0 })
      const desk = workerSide()(db, stripe)

      expect(await desk.call('refundBooking', { bookingId: a, refundMethod: 'card' })).toMatchObject({ cardRefundedAmount: 20, storeCreditRefundedAmount: 0 })
      expect(await back(stripe, intent)).toEqual({ card: 20, storeCredit: 0, cash: 0 })
      // £10 of the card is left. The gift card and store credit are shared over the lines in line order: A's line had
      // its £20 back to the card, so B's takes the £15 gift card and £5 of store credit, C's the other £10 of store
      // credit. Before W86c2 both read £10 of the gift card, £20 of the £15 counted twice.
      expect(await parts(b)).toEqual({ card: 10, giftCard: 10, storeCredit: 0, cash: 0 })
      expect(await parts(c)).toEqual({ card: 10, giftCard: 0, storeCredit: 10, cash: 0 })

      expect(await desk.call('refundBooking', { bookingId: b, refundMethod: 'card' })).toMatchObject({ cardRefundedAmount: 10, storeCreditRefundedAmount: 10 })
      expect(await back(stripe, intent)).toEqual({ card: 30, storeCredit: 10, cash: 0 })
      // The card is spent. C holds the gift card's last £5 and £15 of store credit, never cash: none was paid.
      expect(await parts(c)).toEqual({ card: 0, giftCard: 5, storeCredit: 15, cash: 0 })

      expect(await desk.call('refundBooking', { bookingId: c, refundMethod: 'card' })).toMatchObject({ cardRefundedAmount: 0, storeCreditRefundedAmount: 20 })
      // What was paid, by method: £30 back to the card it took, the store credit and gift card's £30 as store credit.
      expect(await back(stripe, intent)).toEqual({ card: 30, storeCredit: 30, cash: 0 })
      expect(await one('SELECT array_agg(status ORDER BY id) AS v FROM bookings WHERE id = ANY($1::uuid[])', [bookingIds])).toEqual(['cancelled', 'cancelled', 'cancelled'])
    }, { invariants: true })
  })

  it('the same three, the first to store credit and the others to the card: the card still gives back its whole £30, and the totals are what was paid', async () => {
    await onASeed(async (stripe) => {
      const { bookingIds, intent } = await samsThree(payment)
      const [a, b, c] = bookingIds as [string, string, string]
      const desk = workerSide()(db, stripe)
      expect(await desk.call('refundBooking', { bookingId: a, refundMethod: 'credit' })).toMatchObject({ cardRefundedAmount: 0, storeCreditRefundedAmount: 20 })
      expect(await back(stripe, intent)).toEqual({ card: 0, storeCredit: 20, cash: 0 })
      // A's line kept its share (its store credit came off the gift card and store credit first, W70c), so B's takes £10.
      expect(await parts(b)).toEqual({ card: 20, giftCard: 0, storeCredit: 0, cash: 0 })
      expect(await desk.call('refundBooking', { bookingId: b, refundMethod: 'card' })).toMatchObject({ cardRefundedAmount: 20, storeCreditRefundedAmount: 0 })
      expect(await back(stripe, intent)).toEqual({ card: 20, storeCredit: 20, cash: 0 })
      expect(await parts(c)).toEqual({ card: 10, giftCard: 0, storeCredit: 10, cash: 0 })
      expect(await desk.call('refundBooking', { bookingId: c, refundMethod: 'card' })).toMatchObject({ cardRefundedAmount: 10, storeCreditRefundedAmount: 10 })
      expect(await back(stripe, intent)).toEqual({ card: 30, storeCredit: 30, cash: 0 })
    }, { invariants: true })
  })

  it('Part refunds to the card share its £30, whichever booking asks first, and one past it is refused; the rest of each goes to store credit with its cancel', async () => {
    await onASeed(async (stripe) => {
      const { bookingIds, intent } = await samsThree(payment)
      const [a, b, c] = bookingIds as [string, string, string]
      const desk = workerSide()(db, stripe)
      // A Part refund of £20 to the card on A, then C can take only the £10 the card has left.
      expect(await desk.call('refundBooking', { bookingId: a, refundMethod: 'card', amount: 20, reason: 'Sauna was cold' })).toMatchObject({ cardRefundedAmount: 20, storeCreditRefundedAmount: 0 })
      expect(await desk.call('refundBooking', { bookingId: b, refundMethod: 'card', amount: 10, reason: 'Sauna was cold' })).toMatchObject({ cardRefundedAmount: 10, storeCreditRefundedAmount: 0 })
      // The card has nothing left for C: it is offered no card at all (its figures say so too).
      expect(await parts(c)).toMatchObject({ card: 0 })
      // Refused with the figures as they now stand (the dialog shows them): C's £20 is the gift card's last £5 and £15 of store credit.
      expect(await desk.call('refundBooking', { bookingId: c, refundMethod: 'card', amount: 20, reason: 'Sauna was cold' })).toMatchObject({
        refused: { message: REFUND_WORDS.noCardLeft, figures: { left: 20, cardLeft: 0, parts: { card: 0, giftCard: 5, storeCredit: 15, cash: 0 } } },
      })
      expect(await back(stripe, intent)).toEqual({ card: 30, storeCredit: 0, cash: 0 })
      // The rest of each to store credit with its cancel: £0, £10 and £20.
      for (const id of [a, b, c]) await desk.call('refundBooking', { bookingId: id, refundMethod: 'credit' })
      expect(await back(stripe, intent)).toEqual({ card: 30, storeCredit: 30, cash: 0 })
    }, { invariants: true })
  })

  it("the customer's own cancel online of one booking of the three (W33): its £20 to store credit, the other two untouched", async () => {
    await onASeed(async (stripe) => {
      const { bookingIds, intent } = await samsThree(payment)
      const [a, b, c] = bookingIds as [string, string, string]
      const before = await parts(b)
      const done = await withSwitch(`${BOOKING_KINDS_ON},customer_cancels`, () =>
        cancelCustomerBooking(db, a, { confirmed: { storeCredit: 20 } }, { customerId: ID.customer, authUserId: crypto.randomUUID(), email: 'sam@example.com', loginEmail: null }, crypto.randomUUID())
      )
      expect(done.answer).toMatchObject({ cancelled: true, bookingId: a, storeCreditRefunded: 20 })
      expect(await back(stripe, intent)).toEqual({ card: 0, storeCredit: 20, cash: 0 })
      expect(await parts(b)).toEqual(before)
      expect(await one('SELECT array_agg(status ORDER BY id) AS v FROM bookings WHERE id = ANY($1::uuid[])', [[b, c]])).toEqual(['confirmed', 'confirmed'])
    }, { invariants: true })
  })
})

describe('Q26 on an order of three bookings paid £20 by store credit and £40 in cash: the cash cap', () => {
  it('each booking hands back the order cash whichever asks first, never more cash than was paid; the figures say which line the store credit paid', async () => {
    await onASeed(async (stripe) => {
      const input = orderInput({ customerId: ID.customer, bookings: DAYS.map((day) => seat(day)), payment: { method: 'cash', storeCredit: { amount: 20 }, confirmedCashAmount: 40 } })
      const { bookingIds } = placed(await postOrder(input)) as { bookingIds: string[] }
      const [a, b, c] = bookingIds as [string, string, string]
      // Line order: the store credit paid A's line; B's and C's were paid in cash. Before W86c2 each read £20 of store credit.
      expect(await parts(a)).toEqual({ card: 0, giftCard: 0, storeCredit: 20, cash: 0 })
      expect(await parts(b)).toEqual({ card: 0, giftCard: 0, storeCredit: 0, cash: 20 })
      expect(await parts(c)).toEqual({ card: 0, giftCard: 0, storeCredit: 0, cash: 20 })
      // The cash cap is the order's cash, whichever booking asks first (as the card's), each up to its own seat.
      for (const id of bookingIds) expect((await loadRefundFigures(db, id))?.cashLeft).toBe(20)
      const desk = workerSide()(db, stripe)
      expect(await desk.call('refundBooking', { bookingId: a, refundMethod: 'cash', amount: 20, reason: 'Moved away' })).toMatchObject({ cashRefundedAmount: 20, cardRefundedAmount: 0, storeCreditRefundedAmount: 0 })
      expect((await loadRefundFigures(db, b))?.cashLeft).toBe(20)
      expect(await desk.call('refundBooking', { bookingId: b, refundMethod: 'cash', amount: 20, reason: 'Moved away' })).toMatchObject({ cashRefundedAmount: 20 })
      // £40 of cash was paid and £40 has gone back: C can hand back none, and goes to store credit.
      expect((await loadRefundFigures(db, c))?.cashLeft).toBe(0)
      expect(await desk.call('refundBooking', { bookingId: c, refundMethod: 'cash', amount: 20, reason: 'Moved away' })).toMatchObject({
        refused: { message: NO_CASH_LEFT_MESSAGE, figures: { left: 20, cashLeft: 0, parts: { card: 0, giftCard: 0, storeCredit: 0, cash: 20 } } },
      })
      expect(await desk.call('refundBooking', { bookingId: c, refundMethod: 'credit', amount: 20, reason: 'Moved away' })).toMatchObject({ storeCreditRefundedAmount: 20 })
      expect(await back(stripe, null)).toEqual({ card: 0, storeCredit: 20, cash: 40 })
    })
  })
})

describe('a single booking with a soap on one order: as before W86c2', () => {
  it("the gift card and store credit go against the booking's seat first (its line is the order's first): a £20 seat and £12 soap paid with a £10 gift card and £22 in cash read £10 gift card and £10 cash", async () => {
    await onASeed(async () => {
      const input = orderInput({
        customerId: ID.customer,
        booking: seat(DAY15),
        products: [{ productVariantId: ID.variant, quantity: 1 }],
        payment: { method: 'cash', giftCard: { giftCardId: ID.giftCard, amount: 10 }, confirmedCashAmount: 22 },
      })
      const { bookingId } = placed(await postOrder(input)) as { bookingId: string }
      expect(await parts(bookingId)).toEqual({ card: 0, giftCard: 10, storeCredit: 0, cash: 10 })
      expect((await loadRefundFigures(db, bookingId))?.cashLeft).toBe(20)
    })
  })
})

/** The paid add-ons ADDONS_INSIDE_LINE finds inside each booking line of the order (`$1`). Fixed text. */
const INSIDE_ADDONS_SQL = `SELECT oli.booking_id, inside.addons::text AS addons FROM order_line_items oli ${ADDONS_INSIDE_LINE} WHERE oli.order_id = $1::uuid AND oli.item_type = 'booking' ORDER BY oli.created_at`

describe("the W86a plan 5.2 item 6: ADDONS_INSIDE_LINE sums the whole order's add-ons, but only an old order (before W20) holds them inside a line", () => {
  it('a new order of two bookings with a paid towel each: no add-on is inside either line, and each booking reads its own seat and towel', async () => {
    await onASeed(async () => {
      const towel = { addons: [{ addonId: ID.addon, quantity: 1 }] }
      const input = orderInput({ customerId: ID.customer, bookings: [seat(DAY15, towel), seat(DAY16, towel)], payment: { method: 'cash', confirmedCashAmount: 50 } })
      const { orderId, bookingIds } = placed(await postOrder(input)) as { orderId: string; bookingIds: string[] }
      expect((await db.query<{ addons: string }>(INSIDE_ADDONS_SQL, [orderId])).map((row) => row.addons)).toEqual(['0.00', '0.00'])
      for (const id of bookingIds) expect(await parts(id)).toEqual({ card: 0, giftCard: 0, storeCredit: 0, cash: 20 })
    })
  })
})

describe("Move's promo check on the booking's own line (the W86a plan 5.2 item 5)", () => {
  const moveTo = async (stripe: FakeStripe, bookingId: string) => workerSide()(db, stripe).call('moveBooking', { bookingId, newSessionId: DAY18 })

  it('a code that only took money off the soap no longer stops the session moving (it did until W86c2)', async () => {
    await onASeed(async (stripe) => {
      const answer = await postOrder(await inCash({ customerId: ID.customer, booking: seat(DAY15), products: [{ productVariantId: ID.variant, quantity: 1 }], promoCode: PROMO.productsOnly }))
      const { orderId, bookingId } = placed(answer) as { orderId: string; bookingId: string }
      expect(await db.query<{ item_type: string; discount: string }>('SELECT item_type, discount_amount::text AS discount FROM order_line_items WHERE order_id = $1 ORDER BY created_at', [orderId])).toEqual([
        { item_type: 'booking', discount: '0.00' },
        { item_type: 'product', discount: expect.not.stringMatching(/^0\.00$/) },
      ])
      // Quoted as any move between two Core sessions: nothing to pay, nothing back.
      expect(await moveTo(stripe, bookingId)).toMatchObject({ priceImpact: { amountDue: 0 } })
    })
  })

  it("a code that took money off the booking's seats still stops it moving", async () => {
    await onASeed(async (stripe) => {
      const input = await withQuotedCardFigure(orderInput({ customerId: ID.customer, booking: seat(DAY15), promoCode: PROMO.percent, payment: { method: 'card' } }))
      const { bookingId } = placed(await postOrder(input)) as { bookingId: string }
      expect(await moveTo(stripe, bookingId)).toMatchObject({ moved: false, reason: 'promo_discounted_booking' })
    })
  })

  it('an order from the old code (a code on the order and no share recorded on any line) still stops it moving, as before', async () => {
    await onASeed(async (stripe) => {
      const input = orderInput({ customerId: ID.customer, booking: seat(DAY15), payment: { method: 'cash', confirmedCashAmount: 20 } })
      const { orderId, bookingId } = placed(await postOrder(input)) as { orderId: string; bookingId: string }
      // Test data standing in for an order the old code placed with a code: the code on the order, no line's share.
      await db.query("UPDATE orders SET promo_code = 'ALLTEN', discount_amount = 2 WHERE id = $1", [orderId])
      expect(await moveTo(stripe, bookingId)).toMatchObject({ moved: false, reason: 'promo_discounted_booking' })
    })
  })
})

describe('W86c1a "needs a decision" 2 and 3 (W86c2 item 3): the words', () => {
  const flow = (method: 'card' | 'reader' | null) => ({ id: crypto.randomUUID(), flow: 'move', method, createdAt: '2026-11-10T09:00:00.000Z' })

  it('the card words when everything being paid on the booking is the saved card: its flows and (W86c2) a held Worker card order; the reader words otherwise', () => {
    expect(cardPaymentOnly({ openFlows: [flow('card')], orderBeingPaid: false, orderBeingPaidOnCard: false })).toBe(true)
    // New in W86c2: a Worker card order held while its charge is checked, with no flow open.
    expect(cardPaymentOnly({ openFlows: [], orderBeingPaid: true, orderBeingPaidOnCard: true })).toBe(true)
    expect(cardPaymentOnly({ openFlows: [flow('card')], orderBeingPaid: true, orderBeingPaidOnCard: true })).toBe(true)
    // A reader order, an order with no record of its method, or a reader flow beside it: the reader words, as before.
    expect(cardPaymentOnly({ openFlows: [], orderBeingPaid: true, orderBeingPaidOnCard: false })).toBe(false)
    expect(cardPaymentOnly({ openFlows: [flow('card')], orderBeingPaid: true, orderBeingPaidOnCard: false })).toBe(false)
    expect(cardPaymentOnly({ openFlows: [flow('reader')], orderBeingPaid: true, orderBeingPaidOnCard: true })).toBe(false)
    expect(cardPaymentOnly({ openFlows: [flow(null)], orderBeingPaid: false, orderBeingPaidOnCard: false })).toBe(false)
    expect(cardPaymentOnly({ openFlows: [], orderBeingPaid: false, orderBeingPaidOnCard: false })).toBe(false)
  })

  it("the status select on a booking held by a Worker card order is refused in the card words; held by a reader order, in the reader's", async () => {
    const options = { actor: { type: 'staff' as const, id: ID.staff }, requestId: crypto.randomUUID() }
    for (const [method, words] of [['card', CARD_PAYMENT_OPEN_MESSAGE], ['reader', READER_PAYMENT_OPEN_MESSAGE]] as const) {
      await onASeed(async (stripe) => {
        stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
        stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
        const answer = await postOrder(await withQuotedCardFigure(orderInput({ customerId: ID.customer, booking: seat(DAY15), payment: { method } })))
        expect(answer.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
        const bookingId = await one<string>('SELECT id AS v FROM bookings WHERE customer_id = $1 AND session_id = $2', [ID.customer, DAY15])
        vi.setSystemTime(Date.now() + 16 * 60_000)
        await expect(setStatus(db, bookingId, 'completed', options)).rejects.toMatchObject({ message: words, details: { reason: method === 'card' ? 'card_payment_open' : 'reader_payment_open' } })
      })
    }
  })

  it("the stuck list's changed_since words name WQ118's reasons too (checked in, an add-on added, store credit, a gift card payment), as reconcile's detail does", () => {
    expect(STUCK_WORDS['changed_since']).toBe(CHANGED_SINCE_MESSAGE)
    for (const reason of ['cancelled', 'moved', 'guests added or removed', 'checked in', 'an add-on added', 'store credit', 'a gift card payment']) expect(CHANGED_SINCE_MESSAGE).toContain(reason)
    expect(CHANGED_SINCE_MESSAGE).toContain('press Close order on the Orders page')
  })
})
