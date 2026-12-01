import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BasketQuoteInput } from '@/contracts'
import type { Db } from '@/server/db'
import { insert } from '@/server/rules/testing/database'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { ID, PROMO, seed } from '@/server/rules/testing/replay/scenarios'
import { FakeStripe } from '@/server/stripe/fake'
import { loadBasketFacts } from './load-basket'
import { priceBasket } from './price-basket'

// The other suites run on PGlite, which is Postgres 18. This is the one read on the live version,
// because it leans on how Postgres plans: quote_booking and quote_event must stay behind their CASE.
// No fixed clock here, so these check figures and errors, not whether a session is still bookable.

let pg: RealPostgres
let db: Db

beforeAll(async () => {
  pg = await startRealPostgres()
  db = pg.connect()
  await seed(db, new FakeStripe())
  // The seed's event starts on 1 Dec 2026 and this file reads the real clock, so move it out of the past.
  await db.query(
    `UPDATE events SET starts_at = '2099-12-01 19:00:00+00', ends_at = '2099-12-01 21:00:00+00', refund_cutoff_at = '2099-11-30 19:00:00+00' WHERE id = $1`,
    [ID.event],
  )
})
afterAll(async () => {
  await db.close()
  await pg.stop()
})

const sam = { name: 'Sam Test', dateOfBirth: '1990-01-01' }

describe('the one read, on real Postgres', () => {
  it('prices a basket with every kind of line', async () => {
    const result = await priceBasket(db, {
      customerId: ID.customer,
      booking: { sessionId: ID.session, guests: [sam, { name: 'Alex' }], guestsOver18Confirmed: true, redemptionSource: 'paid', addons: [{ addonId: ID.addon, quantity: 1 }] },
      standaloneAddons: [{ addonId: ID.robe, quantity: 1 }],
      products: [{ productVariantId: ID.candleVariant, quantity: 1 }],
      sessionPassTypeId: ID.passType,
      membershipPlanId: ID.plan,
      membershipBillingFrequency: 'monthly',
      giftCard: { giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital' },
      event: { eventId: ID.event, accountHolderAttending: true, attendees: [{ ...sam, isAccountHolder: true }] },
      promoCode: PROMO.percent,
      shippingAddress: { name: 'Sam', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 1AA' },
      postageMethod: 'standard',
      payment: { method: 'card', giftCard: { giftCardId: ID.giftCard, amount: 10 }, storeCredit: { amount: 5 } },
    })
    // Seats 40, towel 5, robe 10, candle 20, pass 50, membership 40, gift card 60, event 30, postage 4.95. W86b: a basket
    // of single fields, so WQ113's member price beside the membership bought here doesn't apply until W86d.
    expect(result.totals.orderTotal).toBe(259.95)
    expect(result.lines).toHaveLength(8)
  })

  it('an empty basket reads with every id null and every list empty', async () => {
    const result = await priceBasket(db, {} as BasketQuoteInput)
    expect(result.problems.map((p) => p.reason)).toEqual(['empty_order'])
  })

  it('quote_booking is held back from a session it would raise on', async () => {
    const noBand = await insert(db, 'sessions', {
      service_type_id: ID.serviceType,
      start_time: '2099-11-20 10:00:00+00',
      end_time: '2099-11-20 11:00:00+00',
      type: 'public',
      capacity: 10,
    })
    const result = await priceBasket(db, { customerId: ID.customer, booking: { sessionId: noBand, guests: [sam], redemptionSource: 'paid' } })
    expect(result.problems.map((p) => p.reason)).toEqual(['band_unpriced'])
  })

  it('W86b: three sessions and two events are read in ONE statement, each with its own quote, places and day check', async () => {
    const at = (day: string) => ({ start_time: `2099-12-${day} 10:00:00+00`, end_time: `2099-12-${day} 11:00:00+00` })
    const session = (day: string) => insert(db, 'sessions', { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, ...at(day) })
    const [first, second, third] = [await session('01'), await session('02'), await session('03')]
    // Sam is already booked later on the 2nd, so that day is taken.
    const booked = await insert(db, 'sessions', { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: '2099-12-02 15:00:00+00', end_time: '2099-12-02 16:00:00+00' })
    await insert(db, 'bookings', { session_id: booked, customer_id: ID.customer, party_size: 1, price_paid: '20', status: 'confirmed' })
    const other = await insert(db, 'events', {
      name: 'Second event',
      starts_at: '2099-12-05 19:00:00+00',
      ends_at: '2099-12-05 21:00:00+00',
      refund_cutoff_at: '2099-12-04 19:00:00+00',
      capacity: 10,
      access: 'public',
      active: true,
      price_public: '50.00',
      price_pre_herd: '40.00',
      price_herd: '30.00',
    })
    const guests = (n: number) => [sam, ...Array.from({ length: n - 1 }, (_, i) => ({ name: `Guest ${i}` }))]
    const holder = { ...sam, isAccountHolder: true }
    const statements: string[] = []
    const counting = { query: (sql: string, params?: unknown[]) => (statements.push(sql), db.query(sql, params as never)) } as unknown as Db
    const facts = await loadBasketFacts(counting, {
      customerId: ID.customer,
      bookings: [first, second, third].map((sessionId, i) => ({ sessionId, guests: guests(i + 1), guestsOver18Confirmed: true, redemptionSource: 'paid' })),
      events: [
        { eventId: ID.event, accountHolderAttending: true, attendees: [holder] },
        { eventId: other, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [holder, { name: 'Alex' }] },
      ],
    } as BasketQuoteInput)
    expect(statements).toHaveLength(1)
    expect(facts.sessions.map((s) => [s?.id, s?.seats?.length, s?.duplicate_day])).toEqual([
      [first, 1, false],
      [second, 2, true],
      [third, 3, false],
    ])
    expect(facts.events.map((e) => [e?.id, e?.places?.map((p) => p.unit_price)])).toEqual([
      [ID.event, ['40.00']],
      [other, ['50.00', '50.00']],
    ])
  })

  it('quote_event is held back from an event it would raise on', async () => {
    const unpriced = await insert(db, 'events', { name: 'Unpriced', capacity: 10, access: 'public', active: false })
    const result = await priceBasket(db, {
      customerId: ID.customer,
      event: { eventId: unpriced, accountHolderAttending: true, attendees: [{ ...sam, isAccountHolder: true }] },
    })
    expect(result.problems.map((p) => p.reason)).toEqual(['event_not_on_sale'])
  })
})
