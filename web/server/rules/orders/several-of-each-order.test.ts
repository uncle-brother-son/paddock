import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BasketQuoteOutput, PlaceOrderInput, PlaceOrderOutput } from '@/contracts'
import { POST as quoteRoute } from '@/app/api/v1/staff/quotes/basket/route'
import type { Db } from '@/server/db'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { insert } from '@/server/rules/testing/database'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { ID, mo, sam, seed } from '@/server/rules/testing/replay/scenarios'
import { orderInput, postOrder, postReaderStep, withQuotedCardFigure, type OrderAnswer } from '@/server/rules/testing/sweep/order-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { asTheDeskCouldBeforeWQ118 } from '@/server/rules/testing/sweep/old-states'
import { POST as closeRoute } from '@/app/api/v1/staff/orders/stuck/close/route'
import { READER_PAYMENT_OPEN_MESSAGE } from '@/server/rules/bookings/failure-messages'
import { methodAtFinalise } from './finalise-order'
import type { PendingSnapshot } from './pending-order'
import { placeOrderPastNotBuiltForTests } from './place-order'
import { reconcile, SCHEDULED_LIMITS } from './reconcile'
import { stuckList } from './stuck-list'
import { undoOrder } from './undo-order'

// W86c1 (W86a plan 4 and 7.2): writing an order that holds several bookings and gift cards, and giving all of it back:
// every booking, gift card bought and gift card used on its own rows, the credits and passes claimed once for the
// order, the undo, the reader's cancel and the manual close over every part. On the replay seed (10 Nov 2026).

const holder = vi.hoisted(() => ({ db: null as unknown, reordered: null as 'quote' | 'facts' | null }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// W86c1a (W86c1 review S3): the quote's bookings, or the facts' sessions, in another order than the basket's (as a later
// change that sorted them by date would hand them to the write), only while a test asks for it.
vi.mock('./price-basket', async (importOriginal) => {
  const real = await importOriginal<typeof import('./price-basket')>()
  return {
    ...real,
    priceFromFacts: (...args: Parameters<typeof real.priceFromFacts>) => {
      const quote = real.priceFromFacts(...args)
      return holder.reordered === 'quote' ? { ...quote, bookings: [...quote.bookings].reverse() } : quote
    },
  }
})
vi.mock('./load-basket', async (importOriginal) => {
  const real = await importOriginal<typeof import('./load-basket')>()
  return {
    ...real,
    loadBasketFacts: async (...args: Parameters<typeof real.loadBasketFacts>) => {
      const facts = await real.loadBasketFacts(...args)
      return holder.reordered === 'facts' ? { ...facts, sessions: [...facts.sessions].reverse() } : facts
    },
  }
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

// Three Core sessions of our own, each on its own day, a second gift card, a second event, and a pass of Mo's.
const DAY15 = '10000000-0000-4000-8000-0000000086c1'
const DAY16 = '10000000-0000-4000-8000-0000000086c2'
const DAY17 = '10000000-0000-4000-8000-0000000086c3'
const CARD_B = '10000000-0000-4000-8000-0000000086c4'
const EVENT_B = '10000000-0000-4000-8000-0000000086c5'
const MO_PASS = '10000000-0000-4000-8000-0000000086c6'
const DAYS = [DAY15, DAY16, DAY17]

async function seedSeveral(seedDb: Db, stripe: FakeStripe): Promise<void> {
  await seed(seedDb, stripe)
  const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
  for (const [i, id] of DAYS.entries()) {
    await insert(seedDb, 'sessions', { ...session, id, start_time: `2026-11-${15 + i} 10:00:00+00`, end_time: `2026-11-${15 + i} 11:00:00+00` })
  }
  await insert(seedDb, 'gift_cards', { id: CARD_B, code: 'SEEDCARD2', type: 'monetary', original_value: '20.00', remaining_balance: '20.00', origin: 'customer_purchase', expiry_date: '2030-01-01' })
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
  await insert(seedDb, 'customer_session_passes', { id: MO_PASS, customer_id: ID.member, pass_type_id: ID.passType, sessions_remaining: 2, purchase_date: '2026-11-01', expiry_date: '2027-11-01' })
}

/** A test on a fresh seed, with the fake Stripe bound to the routes. */
async function onASeed(work: (stripe: FakeStripe) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'several of each order',
      seed: seedSeveral,
      async run({ stripe }) {
        replayStripe.current = stripe
        await work(stripe)
      },
    },
    (_db, stripe) => ({ name: 'test', call: async () => stripe })
  )
}

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const soap = { productVariantId: ID.variant, quantity: 1 }
const preset = (recipientName: string, lineId: string) => ({ giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital', recipientName, lineId })
const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query<{ v: T }>(sql, params as never[]))[0]?.v as T

/** The quote's cash figure, as the tick shows it, so the order is confirmed at what it costs. */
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
const placed = (answer: OrderAnswer): PlaceOrderOutput => {
  if (!answer.body.ok) throw new Error(`refused: ${JSON.stringify(answer.body.error)}`)
  return answer.body.data
}

/** Everything Mo's order of three can hold, as the seed has it until it is placed. */
async function mosFigures() {
  return {
    places: await one<number[]>('SELECT array_agg(total_booked ORDER BY id) AS v FROM sessions WHERE id = ANY($1::uuid[])', [DAYS]),
    creditsUsed: await one<number>("SELECT count(*)::int AS v FROM bookings WHERE credit_period_id = $1 AND redemption_source = 'membership_credit' AND status <> 'cancelled'", [ID.creditPeriod]),
    pass: await one<number>('SELECT sessions_remaining AS v FROM customer_session_passes WHERE id = $1', [MO_PASS]),
    addonCredits: await one<number>('SELECT addon_credits_remaining AS v FROM customer_memberships WHERE id = $1', [ID.membership]),
    giftCards: await one<string[]>('SELECT array_agg(remaining_balance::text ORDER BY id) AS v FROM gift_cards WHERE id = ANY($1::uuid[])', [[ID.giftCard, CARD_B]]),
    stock: await one<number>('SELECT stock_quantity AS v FROM product_variants WHERE id = $1', [ID.variant]),
    bookings: await one<number>('SELECT count(*)::int AS v FROM bookings WHERE customer_id = $1', [ID.member]),
    orders: await one<number>('SELECT count(*)::int AS v FROM orders WHERE customer_id = $1', [ID.member]),
    giftCardsBought: await one<number>('SELECT count(*)::int AS v FROM gift_cards WHERE NOT (id = ANY($1::uuid[]))', [[ID.giftCard, CARD_B]]),
  }
}

/**
 * Mo's three bookings: the first on their membership credit with a robe on an add-on credit, the second and the third
 * on their pass (both of its sessions), the third with a paid guest; two soaps; two gift cards bought; £10 and £5 from
 * two gift cards.
 */
const mosThree = (method: string): Record<string, unknown> => ({
  customerId: ID.member,
  bookings: [
    { sessionId: DAY15, guests: [mo], redemptionSource: 'membership_credit', membershipId: ID.membership, addons: [{ addonId: ID.robe, quantity: 1, redemptionSource: 'membership_credit', membershipId: ID.membership }], lineId: 'b-1' },
    { sessionId: DAY16, guests: [mo], redemptionSource: 'session_pass_credit', sessionPassId: MO_PASS, lineId: 'b-2' },
    { sessionId: DAY17, guests: [mo, alex], redemptionSource: 'session_pass_credit', sessionPassId: MO_PASS, guestsOver18Confirmed: true, lineId: 'b-3' },
  ],
  products: [{ ...soap, quantity: 2 }],
  giftCards: [preset('Ann', 'g-1'), preset('Bea', 'g-2')],
  payment: { method, giftCards: [{ giftCardId: ID.giftCard, amount: 10 }, { giftCardId: CARD_B, amount: 5 }] },
})

describe('an order of several bookings and gift cards, written', () => {
  it('three bookings, two gift cards bought, two used and a soap, in cash: each booking, card, line and claim is its own', async () => {
    await onASeed(async () => {
      const answer = await postOrder(
        await inCash({
          customerId: ID.customer,
          bookings: [
            { sessionId: DAY15, guests: [sam, alex], redemptionSource: 'paid', guestsOver18Confirmed: true, lineId: 'b-1' },
            { sessionId: DAY16, guests: [sam], redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass, lineId: 'b-2' },
            { sessionId: DAY17, guests: [sam], redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass, lineId: 'b-3' },
          ],
          giftCards: [preset('Ann', 'g-1'), preset('Bea', 'g-2')],
          products: [soap],
          payment: { giftCards: [{ giftCardId: ID.giftCard, amount: 10 }, { giftCardId: CARD_B, amount: 5 }] },
        })
      )
      const data = placed(answer)
      const bookingIds = data.bookingIds as string[]
      expect(bookingIds).toHaveLength(3)
      expect(new Set(bookingIds).size).toBe(3)
      expect(data.bookingId).toBe(bookingIds[0])
      expect(data.giftCards).toHaveLength(2)
      expect(data.giftCardId).toBe(data.giftCards?.[0]?.id)
      expect(data.giftCardCode).toBe(data.giftCards?.[0]?.code)
      expect(data.eventBookingIds).toEqual([])
      expect(data.payment).toMatchObject({ method: 'split', giftCardApplied: 15, storeCreditApplied: 0 })

      // Each booking on its own session, with its own seats, its own line, and the pass session taken once.
      const bookings = await db.query<{ id: string; session_id: string; seats: number; redemption_source: string; line_at: string; line_price: string }>(
        `SELECT b.id, b.session_id, (SELECT count(*)::int FROM booking_guests g WHERE g.booking_id = b.id) AS seats, b.redemption_source,
                (SELECT l.created_at::text FROM order_line_items l WHERE l.booking_id = b.id) AS line_at,
                (SELECT l.unit_price::text FROM order_line_items l WHERE l.booking_id = b.id) AS line_price
         FROM bookings b WHERE b.id = ANY($1::uuid[])`,
        [bookingIds]
      )
      const byId = new Map(bookings.map((row) => [row.id, row]))
      expect(bookingIds.map((id) => [byId.get(id)?.session_id, byId.get(id)?.seats, byId.get(id)?.redemption_source, byId.get(id)?.line_price])).toEqual([
        [DAY15, 2, 'paid', '40.00'],
        [DAY16, 1, 'session_pass_credit', '0.00'],
        [DAY17, 1, 'session_pass_credit', '0.00'],
      ])
      // The lines in basket order, each at its own place on the order's clock.
      const lineTimes = bookingIds.map((id) => byId.get(id)?.line_at as string)
      expect([...lineTimes].sort()).toEqual(lineTimes)
      expect(new Set(lineTimes).size).toBe(3)
      // The pass claimed once for the order: two sessions off its three.
      expect(await one('SELECT sessions_remaining AS v FROM customer_session_passes WHERE id = $1', [ID.ownedPass])).toBe(1)
      expect(await one('SELECT array_agg(total_booked ORDER BY id) AS v FROM sessions WHERE id = ANY($1::uuid[])', [DAYS])).toEqual([2, 1, 1])

      // Each gift card bought on its own line, to its own recipient; each card used for its own amount.
      const cards = await db.query<{ id: string; code: string; recipient_name: string; line_card: string }>(
        `SELECT g.id, g.code, g.recipient_name, l.gift_card_id AS line_card FROM order_line_items l JOIN gift_cards g ON g.id = l.gift_card_id
         WHERE l.order_id = $1 AND l.item_type = 'gift_card' ORDER BY l.created_at`,
        [data.orderId]
      )
      expect(cards.map((card) => [card.id, card.code, card.recipient_name])).toEqual((data.giftCards ?? []).map((card, k) => [card.id, card.code, ['Ann', 'Bea'][k]]))
      expect(await one('SELECT array_agg(remaining_balance::text ORDER BY id) AS v FROM gift_cards WHERE id = ANY($1::uuid[])', [[ID.giftCard, CARD_B]])).toEqual(['30.00', '15.00'])
      expect(await one('SELECT count(*)::int AS v FROM gift_card_redemptions WHERE order_id = $1', [data.orderId])).toBe(2)

      // W86a lead call L7: the order's row lists them, as there are several.
      const created = await one<Record<string, unknown>>("SELECT details AS v FROM audit_log WHERE action = 'order.create' AND entity_id = $1", [data.orderId])
      expect(created).toMatchObject({
        bookingId: bookingIds[0],
        bookingIds,
        giftCardId: data.giftCardId,
        giftCardIds: (data.giftCards ?? []).map((card) => card.id),
        giftCard: { giftCardId: ID.giftCard, amount: 10 },
        giftCards: [{ giftCardId: ID.giftCard, amount: 10 }, { giftCardId: CARD_B, amount: 5 }],
      })
    })
  })

  it('three bookings on a period with two credits left are refused on the third, and nothing is written', async () => {
    await onASeed(async () => {
      await db.query('UPDATE membership_credit_periods SET credits_allocated = 2 WHERE id = $1', [ID.creditPeriod])
      const onCredit = (sessionId: string, i: number) => ({ sessionId, guests: [mo], redemptionSource: 'membership_credit', membershipId: ID.membership, lineId: `c-${i}` })
      const before = await mosFigures()
      const answer = await postOrder(orderInput({ customerId: ID.member, bookings: DAYS.map(onCredit), payment: {} }))
      expect(answer.body).toMatchObject({ ok: false, error: { details: { reason: 'insufficient_membership_credit', line: { kind: 'booking', index: 2, lineId: 'c-2' } } } })
      expect(await mosFigures()).toEqual(before)
    })
  })

  it('a pass with one session left and two bookings on it: the second is refused, nothing written', async () => {
    await onASeed(async () => {
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 1 WHERE id = $1', [MO_PASS])
      const onPass = (sessionId: string) => ({ sessionId, guests: [mo], redemptionSource: 'session_pass_credit', sessionPassId: MO_PASS })
      const before = await mosFigures()
      const answer = await postOrder(orderInput({ customerId: ID.member, bookings: [onPass(DAY15), onPass(DAY16)], payment: {} }))
      expect(answer.body).toMatchObject({ ok: false, error: { details: { reason: 'insufficient_session_pass_credit', line: { kind: 'booking', index: 1 } } } })
      expect(await mosFigures()).toEqual(before)
    })
  })

  it('two gift cards bought, the first code already taken: the statement runs again whole, with two new codes', async () => {
    await onASeed(async () => {
      const codes = ['SEEDCARD2', 'W86C1-NEW-1', 'W86C1-NEW-2', 'W86C1-NEW-3']
      const input = await inCash({ customerId: ID.customer, giftCards: [preset('Ann', 'g-1'), preset('Bea', 'g-2')] })
      const data = await placeOrderPastNotBuiltForTests(db, input, { actor: { type: 'staff', id: ID.staff }, requestId: 'w86c1-codes', giftCardCode: () => codes.shift() as string })
      expect(data.giftCards?.map((card) => card.code)).toEqual(['W86C1-NEW-2', 'W86C1-NEW-3'])
      expect(await one('SELECT count(*)::int AS v FROM orders')).toBe(1)
      expect(await one("SELECT remaining_balance::text AS v FROM gift_cards WHERE code = 'SEEDCARD2'")).toBe('20.00')
      expect(await one("SELECT count(*)::int AS v FROM order_line_items WHERE item_type = 'gift_card' AND gift_card_id IS NOT NULL")).toBe(2)
      // W86c1a (W86c1 review M1, R1): the first attempt's other card (W86C1-NEW-1, written beside the code that clashed)
      // is gone: every card the customer bought is on a line of the order, so none is left unpaid with a balance.
      const bought = await db.query<{ code: string; remaining_balance: string; on_a_line: boolean }>(
        `SELECT g.code, g.remaining_balance::text AS remaining_balance, EXISTS (SELECT 1 FROM order_line_items l WHERE l.gift_card_id = g.id) AS on_a_line
         FROM gift_cards g WHERE g.purchaser_id = $1 ORDER BY g.code`,
        [ID.customer]
      )
      expect(bought).toEqual([
        { code: 'W86C1-NEW-2', remaining_balance: '60.00', on_a_line: true },
        { code: 'W86C1-NEW-3', remaining_balance: '60.00', on_a_line: true },
      ])
      expect(await one('SELECT count(*)::int AS v FROM gift_cards WHERE code = $1', ['W86C1-NEW-1'])).toBe(0)
    })
  })

  // W86c1a (W86c1 review S3): each booking is written from its own quote and facts, by its place in the basket; a quote
  // or facts that came back in another order would put one booking's prices and seats on another's session.
  it.each(['quote', 'facts'] as const)("the %s's bookings in another order than the basket's: refused, and nothing is written", async (reordered) => {
    await onASeed(async () => {
      const input = await inCash({
        customerId: ID.customer,
        bookings: [
          { sessionId: DAY15, guests: [sam], redemptionSource: 'paid', lineId: 'b-1' },
          { sessionId: DAY16, guests: [sam], redemptionSource: 'paid', lineId: 'b-2' },
        ],
      })
      const rows = async () => ({
        bookings: await one<number>('SELECT count(*)::int AS v FROM bookings WHERE customer_id = $1', [ID.customer]),
        orders: await one<number>('SELECT count(*)::int AS v FROM orders WHERE customer_id = $1', [ID.customer]),
        places: await one<number[]>('SELECT array_agg(total_booked ORDER BY id) AS v FROM sessions WHERE id = ANY($1::uuid[])', [DAYS]),
      })
      const before = await rows()
      expect(before.places).toEqual([0, 0, 0])
      holder.reordered = reordered
      try {
        await expect(placeOrderPastNotBuiltForTests(db, input, { actor: { type: 'staff', id: ID.staff }, requestId: 'w86c1a-s3' })).rejects.toThrow('The order was priced without booking 1. Nothing was kept.')
      } finally {
        holder.reordered = null
      }
      expect(await rows()).toEqual(before)
      // The control: the same basket, with the quote and the facts in the basket's order, is placed.
      expect((await placeOrderPastNotBuiltForTests(db, input, { actor: { type: 'staff', id: ID.staff }, requestId: 'w86c1a-s3-control' })).bookingIds).toHaveLength(2)
    })
  })
})

describe('auto: the Worker chooses, the order spends what it chose (WQ112)', () => {
  it("the customer's own credit goes to the earliest session, spent from the period locked before the facts; the rest paid", async () => {
    await onASeed(async () => {
      // One credit left on Mo's period, and no pass sessions: the earliest session (the 15th) takes the credit,
      // whatever the basket order, and the 17th is paid.
      expect((await mosFigures()).creditsUsed).toBe(0)
      await db.query('UPDATE membership_credit_periods SET credits_allocated = 1 WHERE id = $1', [ID.creditPeriod])
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE id = $1', [MO_PASS])
      const auto = (sessionId: string) => ({ sessionId, guests: [mo], redemptionSource: 'auto' })
      const data = placed(await postOrder(await inCash({ customerId: ID.member, bookings: [auto(DAY17), auto(DAY15)] })))
      const rows = await db.query<{ session_id: string; redemption_source: string; credit_period_id: string | null; redeemed_membership_id: string | null }>(
        'SELECT session_id, redemption_source, credit_period_id, redeemed_membership_id FROM bookings WHERE id = ANY($1::uuid[]) ORDER BY session_id',
        [data.bookingIds ?? []]
      )
      expect(rows).toEqual([
        { session_id: DAY15, redemption_source: 'membership_credit', credit_period_id: ID.creditPeriod, redeemed_membership_id: ID.membership },
        { session_id: DAY17, redemption_source: 'paid', credit_period_id: null, redeemed_membership_id: null },
      ])
    })
  })

  it('a membership bought in the order covers an auto booking: its row is written first, its period allocated, the booking spends from it', async () => {
    await onASeed(async () => {
      // Sam's own passes have no sessions, so the membership bought here is the first credit the booking can use.
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])
      const answer = await postOrder(
        await withQuotedCardFigure(
          orderInput({ customerId: ID.customer, membershipPlanId: ID.plan, membershipBillingFrequency: 'monthly', bookings: [{ sessionId: DAY15, guests: [sam], redemptionSource: 'auto' }], payment: { method: 'card' } })
        )
      )
      const data = placed(answer)
      const booking = await db.query<{ redemption_source: string; redeemed_membership_id: string; period_membership: string }>(
        'SELECT b.redemption_source, b.redeemed_membership_id, p.membership_id AS period_membership FROM bookings b JOIN membership_credit_periods p ON p.id = b.credit_period_id WHERE b.id = $1',
        [data.bookingId]
      )
      expect(booking).toEqual([{ redemption_source: 'membership_credit', redeemed_membership_id: data.membershipId, period_membership: data.membershipId }])
      expect(await one('SELECT stripe_subscription_id IS NOT NULL AS v FROM customer_memberships WHERE id = $1', [data.membershipId])).toBe(true)
    })
  })
})

describe('the undo over every part (W86a plan risk 1)', () => {
  it('a refused card on three bookings gives back every place, the credit, the pass session, the add-on credit, both gift cards and the stock', async () => {
    await onASeed(async (stripe) => {
      const before = await mosFigures()
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      const answer = await postOrder(await withQuotedCardFigure(orderInput(mosThree('card'))))
      expect(answer.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_FAILED', details: { reason: 'charge_failed' } } })
      expect(await mosFigures()).toEqual(before)
      // The undo's row names every booking (several, so the list beside the first), and what it gave back.
      const undo = await one<{ parts: Record<string, unknown>; removed: Record<string, number>; snapshot: PendingSnapshot }>("SELECT details AS v FROM audit_log WHERE action = 'order.undo'")
      expect((undo.parts['bookings'] as unknown[]).length).toBe(3)
      expect(undo.parts['gift_cards_used']).toHaveLength(2)
      expect(undo.removed).toMatchObject({ sessions_given_back: 3, bookings_removed: 3, passes_given_back: 1, memberships_given_back: 1, gift_cards_given_back: 2, gift_cards_removed: 2, variants_given_back: 1 })
      expect(undo.snapshot.held_bookings?.map((held) => held.session_id)).toEqual(DAYS)
      expect(undo.snapshot.held_booking).toBeUndefined()
      expect(undo.snapshot.gift_card_redemptions).toEqual([{ gift_card_id: ID.giftCard, amount: 10 }, { gift_card_id: CARD_B, amount: 5 }])
      // Several bookings are said in the plural on the charge (one of each is word for word as before).
      expect(undo.snapshot.method === 'card' && undo.snapshot.charge_description).toBe('Staff-created order for bookings, add-ons, merchandise, gift cards')
    })
  })

  it("T2 records a reader order paid with several gift cards as split, as with one (W03-decisions Q9)", () => {
    const reader = { method: 'reader' } as PendingSnapshot
    expect(methodAtFinalise(reader)).toBe('reader')
    expect(methodAtFinalise({ ...reader, gift_card_redemption: { gift_card_id: ID.giftCard, amount: 5 } } as PendingSnapshot)).toBe('split')
    expect(methodAtFinalise({ ...reader, gift_card_redemptions: [{ gift_card_id: ID.giftCard, amount: 5 }, { gift_card_id: CARD_B, amount: 5 }] } as PendingSnapshot)).toBe('split')
  })

  it('a reader order of the same, cancelled at the reader: everything back', async () => {
    await onASeed(async () => {
      const before = await mosFigures()
      const data = placed(await postOrder(await withQuotedCardFigure(orderInput(mosThree('reader')))))
      expect(data.status).toBe('pending_reader')
      expect((await mosFigures()).places).toEqual([1, 1, 2])
      const cancelled = await postReaderStep('cancel', data.orderId)
      expect(cancelled.body).toMatchObject({ ok: true, data: { cancelled: true } })
      expect(await mosFigures()).toEqual(before)
    })
  })

  it('held on the card, one booking cancelled at the desk past 15 minutes (before WQ118): reconcile leaves it; the manual close gives back the other two and everything else', async () => {
    await onASeed(async (stripe) => {
      const before = await mosFigures()
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      expect((await postOrder(await withQuotedCardFigure(orderInput(mosThree('card'))))).body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
      const orderId = await one<string>("SELECT id AS v FROM orders WHERE payment_status = 'pending'")
      const passBooking = await one<string>('SELECT id AS v FROM bookings WHERE session_id = $1 AND customer_id = $2', [DAY16, ID.member])
      vi.setSystemTime(Date.now() + 16 * 60_000)
      // W86c1a (WQ118): the desk refuses the cancel now, however old the order; it is made as the desk could before.
      const desk = workerSide()(db, stripe)
      expect(await desk.call('cancelCreditBooking', { bookingId: passBooking })).toMatchObject({ cancelled: false, reason: 'reader_payment_open', message: READER_PAYMENT_OPEN_MESSAGE })
      expect(await asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('cancelCreditBooking', { bookingId: passBooking }))).toMatchObject({ cancelled: true })
      replayStripe.current = stripe
      const asSystem = { actor: { type: 'system' as const, id: null }, requestId: 'w86c1-close', ...SCHEDULED_LIMITS }
      expect(await reconcile(db, stripe, asSystem)).toMatchObject({ items: [{ id: orderId, outcome: 'left', reason: 'changed_since', detail: 'booking 2 of 3 is cancelled' }] })

      const response = await closeRoute(
        new Request('https://worker.test/api/v1/staff/orders/stuck/close', {
          method: 'POST',
          headers: { authorization: `Bearer ${process.env.STAFF_API_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'held_order', orderId, reason: 'The customer never paid; one session cancelled at the desk.' }),
        })
      )
      const closed = (await response.json()) as { ok: boolean; data: { givenBack: string[]; leftAsFound: string[] } }
      expect(closed).toMatchObject({ ok: true })
      expect(closed.data.leftAsFound).toEqual(['booking 2 of 3 (now cancelled): its places, pass session and add-ons stay as they were left'])
      expect(closed.data.givenBack).toEqual([
        '2 items back in stock',
        '£15.00 back on the gift cards it used',
        '2 gift cards it was buying (never paid for) removed',
        'booking 1 of 3, which nobody had changed: its places, pass session and add-ons given back, and the booking removed',
        'booking 3 of 3, which nobody had changed: its places, pass session and add-ons given back, and the booking removed',
      ])
      // Back as the seed had it: the cancelled booking's place and pass session came back with its own cancel.
      expect(await mosFigures()).toEqual({ ...before, bookings: 1 })
      expect(await one('SELECT status AS v FROM bookings WHERE id = $1', [passBooking])).toBe('cancelled')
    })
  })

  it('R4a (W86c1a, WQ118): a towel paid in cash on booking 1 and booking 2 cancelled, before WQ118: the close leaves booking 1 and its towel for a person, and gives back booking 3', async () => {
    await onASeed(async (stripe) => {
      const before = await mosFigures()
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      expect((await postOrder(await withQuotedCardFigure(orderInput(mosThree('card'))))).body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
      const orderId = await one<string>("SELECT id AS v FROM orders WHERE payment_status = 'pending'")
      const booking1 = await one<string>('SELECT id AS v FROM bookings WHERE session_id = $1 AND customer_id = $2', [DAY15, ID.member])
      const booking2 = await one<string>('SELECT id AS v FROM bookings WHERE session_id = $1 AND customer_id = $2', [DAY16, ID.member])
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const desk = workerSide()(db, stripe)
      const towel = { bookingId: booking1, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'cash' } }
      // Refused at the desk now (WQ118), and nothing is written...
      expect(await desk.call('addBookingGuest', towel)).toMatchObject({ added: false, reason: 'reader_payment_open', message: READER_PAYMENT_OPEN_MESSAGE })
      expect(await one('SELECT count(*)::int AS v FROM addon_order_lines WHERE booking_id = $1 AND order_id IS DISTINCT FROM $2', [booking1, orderId])).toBe(0)
      // ...so both are made as the desk could before WQ118: the towel on its own paid order, and booking 2 cancelled.
      await asTheDeskCouldBeforeWQ118(db, orderId, async () => {
        expect(await desk.call('addBookingGuest', towel)).toMatchObject({ added: true })
        expect(await desk.call('cancelCreditBooking', { bookingId: booking2 })).toMatchObject({ cancelled: true })
      })
      const towelOrder = await one<string>('SELECT order_id AS v FROM addon_order_lines WHERE booking_id = $1 AND order_id IS DISTINCT FROM $2', [booking1, orderId])
      expect(await one("SELECT payment_status || ' ' || order_total::text AS v FROM orders WHERE id = $1", [towelOrder])).toBe('paid 5.00')

      replayStripe.current = stripe
      const asSystem = { actor: { type: 'system' as const, id: null }, requestId: 'w86c1a-r4a', ...SCHEDULED_LIMITS }
      expect(await reconcile(db, stripe, asSystem)).toMatchObject({
        items: [{ id: orderId, outcome: 'left', reason: 'changed_since', detail: 'booking 1 of 3 has an add-on added since; booking 2 of 3 is cancelled' }],
      })
      // The stuck list can still close it (the desk can't change its bookings meanwhile).
      expect((await stuckList(db)).checkout).toEqual([expect.objectContaining({ orderId, reason: 'changed_since', close: { kind: 'held_order', orderId } })])
      const response = await closeRoute(
        new Request('https://worker.test/api/v1/staff/orders/stuck/close', {
          method: 'POST',
          headers: { authorization: `Bearer ${process.env.STAFF_API_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'held_order', orderId, reason: 'The customer never paid; a towel paid at the desk.' }),
        })
      )
      const closed = (await response.json()) as { ok: boolean; data: { givenBack: string[]; leftAsFound: string[] } }
      expect(closed).toMatchObject({ ok: true })
      expect(closed.data.leftAsFound).toEqual([
        'booking 1 of 3 (now confirmed): its places, pass session and add-ons stay as they were left, because it has an add-on added since',
        'booking 2 of 3 (now cancelled): its places, pass session and add-ons stay as they were left',
      ])
      expect(closed.data.givenBack).toEqual([
        '2 items back in stock',
        '£15.00 back on the gift cards it used',
        '2 gift cards it was buying (never paid for) removed',
        'booking 3 of 3, which nobody had changed: its places, pass session and add-ons given back, and the booking removed',
      ])
      // The towel the customer paid for is still on booking 1, on its own paid order; booking 1 is live, with its place,
      // its credit and its robe's add-on credit as T1 took them (a person sorts it out); the held order is gone.
      expect(await one('SELECT count(*)::int AS v FROM addon_order_lines WHERE order_id = $1 AND booking_id = $2', [towelOrder, booking1])).toBe(1)
      expect(await one('SELECT payment_status AS v FROM orders WHERE id = $1', [towelOrder])).toBe('paid')
      expect(await one('SELECT status AS v FROM bookings WHERE id = $1', [booking1])).toBe('confirmed')
      expect(await one('SELECT count(*)::int AS v FROM orders WHERE id = $1', [orderId])).toBe(0)
      expect(await mosFigures()).toEqual({
        ...before,
        places: [1, 0, 0],
        creditsUsed: before.creditsUsed + 1,
        addonCredits: before.addonCredits - 1,
        bookings: before.bookings + 2,
        orders: before.orders + 1,
      })
    })
  })
})

describe('several events (W86c2 lifts the refusal; the write and the undo already hold them, W86a planted bug 9)', () => {
  const attending = (eventId: string, guests = 0) => ({
    eventId,
    accountHolderAttending: true,
    ...(guests > 0 ? { guestsOver18Confirmed: true } : {}),
    attendees: [{ ...sam, isAccountHolder: true }, ...Array.from({ length: guests }, (_, i) => ({ name: `Guest ${i + 1}`, email: null }))],
  })
  const asStaff = { actor: { type: 'staff' as const, id: ID.staff }, requestId: 'w86c1-events' }

  it('each event booking has its own attendees and its own line; the undo gives back each event its places', async () => {
    await onASeed(async (stripe) => {
      const input = await inCash({ customerId: ID.customer, events: [attending(ID.event, 1), attending(EVENT_B)] })
      const data = await placeOrderPastNotBuiltForTests(db, input, asStaff)
      const eventBookingIds = data.eventBookingIds as string[]
      expect(eventBookingIds).toHaveLength(2)
      const rows = await db.query<{ event_id: string; attendees: number; line_event_booking: string }>(
        `SELECT eb.event_id, (SELECT count(*)::int FROM event_attendees a WHERE a.event_booking_id = eb.id) AS attendees,
                (SELECT l.event_booking_id FROM order_line_items l WHERE l.event_booking_id = eb.id) AS line_event_booking
         FROM event_bookings eb WHERE eb.id = ANY($1::uuid[]) ORDER BY eb.event_id = $2 DESC`,
        [eventBookingIds, ID.event]
      )
      expect(rows.map((row) => [row.event_id, row.attendees])).toEqual([[ID.event, 2], [EVENT_B, 1]])
      expect(rows.map((row) => row.line_event_booking).sort()).toEqual([...eventBookingIds].sort())

      // The same on a refused card: both events' places back, both event bookings gone.
      const places = () => one<number[]>('SELECT array_agg(places_booked ORDER BY id) AS v FROM events WHERE id = ANY($1::uuid[])', [[ID.event, EVENT_B]])
      const held = await places()
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      const card = await withQuotedCardFigure(orderInput({ customerId: ID.member, events: [attending(ID.event), attending(EVENT_B, 2)], payment: { method: 'card' } }))
      await expect(placeOrderPastNotBuiltForTests(db, card, { ...asStaff, stripe: () => stripe })).rejects.toMatchObject({ code: 'PAYMENT_FAILED' })
      expect(await places()).toEqual(held)
      expect(await one('SELECT count(*)::int AS v FROM event_bookings WHERE customer_id = $1', [ID.member])).toBe(0)
    })
  })

  it('placeOrderPastNotBuiltForTests is called from tests only: no route or rule reaches past the refusal', () => {
    // The Worker's web/ folder, where vitest runs.
    const root = process.cwd()
    expect(statSync(join(root, 'server', 'rules', 'orders', 'place-order.ts')).isFile()).toBe(true)
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && readFileSync(path, 'utf8').includes('placeOrderPastNotBuiltForTests')) callers.push(path.slice(root.length + 1))
      }
    }
    for (const top of ['app', 'server', 'contracts', 'lib']) {
      try {
        walk(join(root, top))
      } catch {
        // A folder this checkout doesn't have.
      }
    }
    expect(callers).toEqual(['server/rules/orders/place-order.ts'])
  })
})

describe('an old pending record (held_booking) is still read', () => {
  it('a single-booking order still writes held_booking, and the undo of it gives everything back', async () => {
    await onASeed(async (stripe) => {
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      await postOrder(await withQuotedCardFigure(orderInput({ customerId: ID.member, bookings: [{ sessionId: DAY15, guests: [mo], redemptionSource: 'paid' }], payment: { method: 'card' } })))
      const order = (await db.query<{ id: string; reader_payment: PendingSnapshot }>("SELECT id, reader_payment FROM orders WHERE payment_status = 'pending'"))[0]
      expect(order?.reader_payment.held_booking).toEqual({ session_id: DAY15, party_size: 1 })
      expect(order?.reader_payment.held_bookings).toBeUndefined()
      expect(await undoOrder(db, order?.id as string, { actor: { type: 'system', id: null }, requestId: 'w86c1-old', why: 'nothing found in Stripe' })).toEqual({ undone: true })
      expect(await one('SELECT total_booked AS v FROM sessions WHERE id = $1', [DAY15])).toBe(0)
    })
  })
})
