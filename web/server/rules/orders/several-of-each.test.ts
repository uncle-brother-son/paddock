import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BasketQuoteInput, BasketQuoteOutput } from '@/contracts'
import { POST as quoteRoute } from '@/app/api/v1/staff/quotes/basket/route'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { insert } from '@/server/rules/testing/database'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { postOrder } from '@/server/rules/testing/sweep/order-presses'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { ID, PROMO, sam, seed, seedCorePass, seedExhaustedMembership } from '@/server/rules/testing/replay/scenarios'
import { FakeStripe } from '@/server/stripe/fake'
import { BASKET_CAPS } from './basket-lists'
import { EVENT_TWICE_MESSAGE, GIFT_CARD_USED_TWICE_MESSAGE, SEVERAL_NOT_BUILT_MESSAGE } from './failure-messages'
import { priceBasket, type PriceBasketOptions } from './price-basket'

// W86b (W86a plan 2, 3 and 7.2; WQ112-WQ116): one basket holding several bookings, events and gift cards, priced by
// the one rule on the replay seed (its clock is 10 Nov 2026). The order route still places one of each (NOT_BUILT for
// more) until W86c.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal())
})

let environment: ReplayEnvironment
let db: Db

// Sessions beside the seed's (Core on 12 Nov 10:00, Peak on 14 Nov, private on 13 Nov).
const DAY15 = '10000000-0000-4000-8000-0000000086b1'
const DAY16 = '10000000-0000-4000-8000-0000000086b2'
const SAME_DAY_12 = '10000000-0000-4000-8000-0000000086b3'
const FULL_11 = '10000000-0000-4000-8000-0000000086b4'
const EVENT_B = '10000000-0000-4000-8000-0000000086b5'
const SOONER_PASS = '10000000-0000-4000-8000-0000000086b6'
const CARD_B = '10000000-0000-4000-8000-0000000086b7'

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const mo = { name: 'Mo Member', email: 'mo@example.com', dateOfBirth: '1985-05-05' }
const on = (sessionId: string, extra: Record<string, unknown> = {}) => ({ sessionId, guests: [sam], redemptionSource: 'paid', ...extra })
const moOn = (sessionId: string, extra: Record<string, unknown> = {}) => on(sessionId, { guests: [mo], ...extra })
const auto = (sessionId: string) => on(sessionId, { redemptionSource: 'auto' })
const moAuto = (sessionId: string) => moOn(sessionId, { redemptionSource: 'auto' })
const monthly = { membershipPlanId: ID.plan, membershipBillingFrequency: 'monthly' }
const eventFor = (eventId: string) => ({ eventId, accountHolderAttending: true, attendees: [{ ...sam, isAccountHolder: true }] })
const soap = { productVariantId: ID.variant, quantity: 2 }
const robe = { addonId: ID.robe, quantity: 1 }

const quote = (input: Record<string, unknown>, options: PriceBasketOptions = {}): Promise<BasketQuoteOutput> =>
  priceBasket(db, { customerId: ID.customer, ...input } as BasketQuoteInput, options)
const reasons = (result: BasketQuoteOutput) => result.problems.map((p) => [p.reason, p.line?.kind ?? null, p.line?.index ?? null])
const seat1 = (result: BasketQuoteOutput) => result.bookings.map((b) => [b.seats[0]?.payBy, b.seats[0]?.creditFrom ?? null])

class Undo extends Error {}

/** Runs `work` with a change to the seed, inside a transaction that is then rolled back. */
async function during<T>(change: () => Promise<unknown>, work: () => Promise<T>): Promise<T> {
  const outer = db
  let outcome: { value: T } | null = null
  try {
    await outer.transaction(async (tx) => {
      db = tx as unknown as Db
      await change()
      outcome = { value: await work() }
      throw new Undo()
    })
  } catch (err) {
    if (!(err instanceof Undo)) throw err
  } finally {
    db = outer
  }
  return (outcome as unknown as { value: T }).value
}
const sql = (text: string, params: unknown[] = []) => () => db.query(text, params as never)
const moCredits = (n: number) => sql('UPDATE membership_credit_periods SET credits_allocated = $1 WHERE id = $2', [n, ID.creditPeriod])
const noOwnPasses = sql('UPDATE customer_session_passes SET sessions_remaining = 0 WHERE customer_id = $1', [ID.customer])

beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await seed(db, new FakeStripe())
  const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
  await insert(db, 'sessions', { ...session, id: DAY15, start_time: '2026-11-15 10:00:00+00', end_time: '2026-11-15 11:00:00+00' })
  await insert(db, 'sessions', { ...session, id: DAY16, start_time: '2026-11-16 10:00:00+00', end_time: '2026-11-16 11:00:00+00' })
  await insert(db, 'sessions', { ...session, id: SAME_DAY_12, start_time: '2026-11-12 15:00:00+00', end_time: '2026-11-12 16:00:00+00' })
  await insert(db, 'sessions', { ...session, id: FULL_11, capacity: 1, total_booked: 1, start_time: '2026-11-11 10:00:00+00', end_time: '2026-11-11 11:00:00+00' })
  await insert(db, 'events', {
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
  await insert(db, 'gift_cards', {
    id: CARD_B,
    code: 'SEEDCARD2',
    type: 'monetary',
    original_value: '20.00',
    remaining_balance: '20.00',
    origin: 'customer_purchase',
    expiry_date: '2030-01-01',
  })
})
afterAll(() => environment.stop())

describe('the shape: old single fields and lists', () => {
  it('a basket of one of each is priced the same in either form', async () => {
    const single = {
      booking: on(ID.session, { addons: [{ addonId: ID.addon, quantity: 1 }] }),
      event: eventFor(ID.event),
      giftCard: { giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital' },
      products: [soap],
      promoCode: PROMO.percent,
      payment: { method: 'card', giftCard: { giftCardId: ID.giftCard, amount: 10 }, useStoreCredit: true },
    }
    const { booking, event, giftCard, payment, ...rest } = single
    const { giftCard: used, ...paymentRest } = payment
    const lists = { ...rest, bookings: [booking], events: [event], giftCards: [giftCard], payment: { ...paymentRest, giftCards: [used] } }
    const [a, b] = [await quote(single), await quote(lists)]
    expect(a.problems).toEqual([])
    expect(b).toEqual(a)
    expect(a.booking).toEqual(a.bookings[0])
    expect(a.event).toEqual(a.events[0])
    expect(a.lines.map((line) => line.key)).toEqual(['booking', 'event', 'product:0', 'gift_card'])
  })

  it('both forms of one kind are refused before anything is read', async () => {
    for (const basket of [
      { booking: on(ID.session), bookings: [on(DAY15)] },
      { event: eventFor(ID.event), events: [eventFor(EVENT_B)] },
      { giftCard: { giftCardPresetId: ID.giftCardPreset }, giftCards: [] },
      { products: [soap], payment: { giftCard: { giftCardId: ID.giftCard, amount: 1 }, giftCards: [] } },
    ]) {
      const refused = await quote(basket).catch((err: unknown) => err)
      expect(refused, JSON.stringify(basket)).toBeInstanceOf(ApiError)
      expect((refused as ApiError).code).toBe('VALIDATION')
      expect((refused as ApiError).details).toMatchObject({ stage: 'validation', reason: 'basket_shape_conflict' })
    }
  })

  it('L1: over a cap is refused before anything is read', async () => {
    const over = (n: number, make: (i: number) => unknown) => Array.from({ length: n + 1 }, (_, i) => make(i))
    for (const basket of [
      { bookings: over(BASKET_CAPS.bookings, () => on(ID.session)) },
      { events: over(BASKET_CAPS.events, () => eventFor(ID.event)) },
      { giftCards: over(BASKET_CAPS.giftCards, () => ({ giftCardPresetId: ID.giftCardPreset })) },
      { products: over(BASKET_CAPS.products, () => soap), payment: { giftCards: [] } },
      { products: [soap], payment: { giftCards: over(BASKET_CAPS.giftCardsUsed, () => ({ giftCardId: ID.giftCard, amount: 1 })) } },
      { standaloneAddons: over(BASKET_CAPS.standaloneAddons, () => robe) },
    ]) {
      const refused = (await quote(basket).catch((err: unknown) => err)) as ApiError
      expect(refused.details, Object.keys(basket).join()).toMatchObject({ reason: 'basket_too_large' })
    }
    // At the cap is fine.
    expect((await quote({ bookings: Array.from({ length: BASKET_CAPS.bookings }, () => on(ID.session)) })).bookings).toHaveLength(10)
  })

  it('L3: the membership replaced is the basket\'s, or a booking\'s; two different ones are refused', async () => {
    const buyNew = on(ID.session, { redemptionSource: 'buy_new_membership' })
    const [top, old] = await during(
      () => seedExhaustedMembership(db, new FakeStripe()),
      async () => [
        await quote({ bookings: [buyNew], ...monthly, replacesMembershipId: ID.exhausted }),
        await quote({ booking: { ...buyNew, cancelExhaustedMembershipId: ID.exhausted }, ...monthly }),
      ]
    )
    expect(top.problems).toEqual([])
    expect(top.totals).toEqual(old.totals)
    const refused = (await quote({ booking: { ...buyNew, cancelExhaustedMembershipId: ID.exhausted }, ...monthly, replacesMembershipId: ID.membership }).catch(
      (err: unknown) => err
    )) as ApiError
    expect(refused.details).toMatchObject({ reason: 'replaces_membership_conflict' })
  })
})

describe('WQ112: session credits across the basket', () => {
  it('auto: the earliest sessions by date take the credits, whatever the basket order', async () => {
    // Mo has 2 credits left; the bag has the 16th, the 12th and the 15th, in that order.
    for (const order of [
      [DAY16, ID.session, DAY15],
      [DAY15, DAY16, ID.session],
    ]) {
      const result = await during(moCredits(2), () => quote({ customerId: ID.member, bookings: order.map(moAuto) }))
      expect(result.problems).toEqual([])
      const covered = order.filter((_, i) => result.bookings[i]?.seats[0]?.payBy === 'membership_credit')
      expect(covered.sort(), order.join()).toEqual([ID.session, DAY15].sort())
      expect(result.bookings.find((b) => b.sessionId === ID.session)?.seats[0]?.creditFrom).toEqual({ kind: 'membership', id: ID.membership })
      expect(result.totals).toMatchObject({ amountDue: 20, creditsUsed: { sessions: 2 } })
    }
  })

  it('auto: a Core credit is never spent on Peak, which is paid at the member price; the next session takes it', async () => {
    const result = await during(moCredits(1), () => quote({ customerId: ID.member, bookings: [moAuto(ID.peakSession), moAuto(DAY15)] }))
    expect(seat1(result)).toEqual([
      ['paid', null],
      ['membership_credit', { kind: 'membership', id: ID.membership }],
    ])
    expect(result.bookings[0]?.price).toBe(21.68)
  })

  it('auto: an unlimited period covers every session; a private session is never on credit', async () => {
    const unlimited = sql('UPDATE membership_credit_periods SET is_unlimited = true, credits_allocated = 0 WHERE id = $1', [ID.creditPeriod])
    const result = await during(unlimited, () => quote({ customerId: ID.member, bookings: [moAuto(ID.session), moAuto(DAY15), moAuto(DAY16), moAuto(ID.privateSession)] }))
    expect(result.bookings.map((b) => b.seats[0]?.payBy)).toEqual(['membership_credit', 'membership_credit', 'membership_credit', 'paid'])
    expect(result.totals.amountDue).toBe(100)
  })

  it('auto: own passes, soonest to expire first', async () => {
    const soonerPass = () =>
      insert(db, 'customer_session_passes', { id: SOONER_PASS, customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 1, expiry_date: '2026-12-31' })
    const result = await during(soonerPass, () => quote({ bookings: [auto(DAY15), auto(ID.session)] }))
    expect(seat1(result)).toEqual([
      ['session_pass_credit', { kind: 'session_pass', id: ID.ownedPass }],
      ['session_pass_credit', { kind: 'session_pass', id: SOONER_PASS }],
    ])
    expect(result.totals.amountDue).toBe(0)
  })

  it('auto: own passes before a membership bought in this order; that membership covers as many sessions as it has', async () => {
    const withPass = await quote({ bookings: [auto(DAY15)], ...monthly })
    expect(seat1(withPass)).toEqual([['session_pass_credit', { kind: 'session_pass', id: ID.ownedPass }]])

    const bought = await during(noOwnPasses, () => quote({ bookings: [auto(DAY15), auto(DAY16)], ...monthly }))
    expect(seat1(bought)).toEqual([
      ['membership_credit', { kind: 'membership', id: null }],
      ['membership_credit', { kind: 'membership', id: null }],
    ])
    const capped = await during(
      async () => {
        await noOwnPasses()
        await db.query('UPDATE membership_plans SET sessions_included = 1 WHERE id = $1', [ID.plan])
      },
      () => quote({ bookings: [auto(DAY16), auto(DAY15)], ...monthly })
    )
    // The 15th is the earlier: it takes the one session; the 16th is paid.
    expect(seat1(capped)).toEqual([
      ['paid', null],
      ['membership_credit', { kind: 'membership', id: null }],
    ])
    expect(capped.problems).toEqual([])
  })

  it('auto: a Core pass is never spent on Peak; a pass bought here covers only as many sessions as it has', async () => {
    const corePassOnly = async () => {
      await noOwnPasses()
      await seedCorePass(db)
    }
    const peak = await during(corePassOnly, () => quote({ bookings: [auto(ID.peakSession), auto(DAY15)] }))
    expect(seat1(peak)).toEqual([
      ['paid', null],
      ['session_pass_credit', { kind: 'session_pass', id: ID.ownedCorePass }],
    ])
    const oneSession = async () => {
      await noOwnPasses()
      await db.query('UPDATE session_pass_types SET sessions_included = 1 WHERE id = $1', [ID.passType])
    }
    const capped = await during(oneSession, () => quote({ bookings: [auto(DAY16), auto(DAY15)], sessionPassTypeId: ID.passType }))
    expect(seat1(capped)).toEqual([
      ['paid', null],
      ['session_pass_credit', { kind: 'session_pass', id: null }],
    ])
  })

  it('auto: a pass bought in this order, after a membership bought in it', async () => {
    const result = await during(noOwnPasses, () => quote({ bookings: [auto(DAY15), auto(DAY16)], sessionPassTypeId: ID.passType }))
    expect(seat1(result)).toEqual([
      ['session_pass_credit', { kind: 'session_pass', id: null }],
      ['session_pass_credit', { kind: 'session_pass', id: null }],
    ])
    const both = await during(
      async () => {
        await noOwnPasses()
        await db.query('UPDATE membership_plans SET sessions_included = 1 WHERE id = $1', [ID.plan])
      },
      () => quote({ bookings: [auto(DAY15), auto(DAY16)], ...monthly, sessionPassTypeId: ID.passType })
    )
    expect(seat1(both).map(([payBy, from]) => [payBy, (from as { kind: string } | null)?.kind])).toEqual([
      ['membership_credit', 'membership'],
      ['session_pass_credit', 'session_pass'],
    ])
  })

  it('staff: two bookings on a period with one credit left: the second is refused, on its line', async () => {
    const credit = { redemptionSource: 'membership_credit', membershipId: ID.membership }
    const result = await during(moCredits(1), () => quote({ customerId: ID.member, bookings: [moOn(DAY15, credit), moOn(DAY16, credit)] }))
    expect(reasons(result)).toEqual([['insufficient_membership_credit', 'booking', 1]])
    // Three on two: the third.
    const three = await during(moCredits(2), () => quote({ customerId: ID.member, bookings: [moOn(DAY15, credit), moOn(DAY16, credit), moOn(ID.session, credit)] }))
    expect(reasons(three)).toEqual([['insufficient_membership_credit', 'booking', 2]])
  })

  it('staff: a pass with one session left and two bookings on it', async () => {
    const pass = { redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass }
    const result = await during(sql('UPDATE customer_session_passes SET sessions_remaining = 1 WHERE id = $1', [ID.ownedPass]), () => quote({ bookings: [on(DAY15, pass), on(DAY16, pass)] }))
    expect(reasons(result)).toEqual([['insufficient_session_pass_credit', 'booking', 1]])
  })

  it('staff: a membership or a pass bought in this order covers only as many bookings as it has sessions', async () => {
    const oneSession = sql('UPDATE membership_plans SET sessions_included = 1 WHERE id = $1', [ID.plan])
    const buyNew = { redemptionSource: 'buy_new_membership' }
    const membership = await during(oneSession, () => quote({ bookings: [on(DAY15, buyNew), on(DAY16, buyNew)], ...monthly }))
    expect(reasons(membership)).toEqual([['insufficient_membership_credit', 'booking', 1]])
    const passSession = sql('UPDATE session_pass_types SET sessions_included = 1 WHERE id = $1', [ID.passType])
    const newPass = { redemptionSource: 'buy_new_session_pass' }
    const pass = await during(passSession, () => quote({ bookings: [on(DAY15, newPass), on(DAY16, newPass)], sessionPassTypeId: ID.passType }))
    expect(reasons(pass)).toEqual([['insufficient_session_pass_credit', 'booking', 1]])
  })

  it('add-on credits are shared across bookings: the line that goes over is refused on its booking', async () => {
    const credit = { addonId: ID.addon, redemptionSource: 'membership_credit', membershipId: ID.membership }
    const result = await quote({ customerId: ID.member, bookings: [moOn(DAY15, { addons: [{ ...credit, quantity: 2 }] }), moOn(DAY16, { addons: [{ ...credit, quantity: 1 }] })] })
    expect(reasons(result)).toEqual([['insufficient_addon_membership_credit', 'booking', 1]])
  })
})

describe('WQ113: a membership bought in the order gives the member price on products and add-ons', () => {
  const soapMemberPrice = sql("UPDATE products SET member_price = '10.00' WHERE id = $1", [ID.product])
  // In list form: until W86d a basket of single fields (the published New Order's) keeps today's prices (Wayne, 29 Nov).
  const basket = { products: [{ ...soap, quantity: 1 }], standaloneAddons: [robe], bookings: [on(DAY15, { addons: [robe] })] }
  const prices = (result: BasketQuoteOutput) => [
    result.lines.find((line) => line.kind === 'product')?.unitPrice,
    result.lines.find((line) => line.kind === 'addon')?.unitPrice,
    result.bookings[0]?.addons[0]?.unitPrice,
  ]

  it('beside a new membership: the T-shirt and the add-ons at the member price; without it, the normal price; a pass gives none', async () => {
    const [withMembership, without, withPass] = await during(soapMemberPrice, async () => [
      await quote({ ...basket, ...monthly }),
      await quote(basket),
      await quote({ ...basket, sessionPassTypeId: ID.passType }),
    ])
    expect(prices(withMembership)).toEqual([10, 8, 8])
    expect(withMembership.lines.find((line) => line.kind === 'product')).toMatchObject({ systemUnitPrice: 10 })
    expect(prices(without)).toEqual([12, 10, 10])
    expect(prices(withPass)).toEqual([12, 10, 10])
  })

  it('until W86d, a basket of single fields (the published New Order) keeps the normal price beside a new membership', async () => {
    const { bookings, ...rest } = basket
    const single = await during(soapMemberPrice, () => quote({ ...rest, booking: bookings[0], ...monthly }))
    expect(prices(single)).toEqual([12, 10, 10])
  })

  it('a member-only product can be sold beside a new membership', async () => {
    const memberOnly = sql('UPDATE products SET base_price = NULL, sale_price = NULL, member_price = 9 WHERE id = $1', [ID.product])
    const [withMembership, without] = await during(memberOnly, async () => [
      await quote({ products: [soap], bookings: [], ...monthly }),
      await quote({ products: [soap], bookings: [] }),
    ])
    expect(withMembership.problems.map((p) => p.reason)).not.toContain('product_price_not_set')
    expect(without.problems.map((p) => p.reason)).toContain('product_price_not_set')
  })

  it('the order takes the price its quote gave, in either form: a card order confirmed at the other figure is refused', async () => {
    // The robe on its own beside a Core membership, on Sam's saved card: £8 in list form, £10 in single fields. Each is
    // refused (nothing written, Stripe never reached) when confirmed at the other form's figure.
    const membershipAndRobe = { customerId: ID.customer, ...monthly, standaloneAddons: [robe], payment: { method: 'card' } }
    const stripe = new FakeStripe()
    replayStripe.current = stripe
    const listed = await postOrder({ ...membershipAndRobe, giftCards: [], confirmed: { toCollect: 10, firstInvoice: 40 } }).finally(() => (replayStripe.current = null))
    expect(listed.body).toMatchObject({ ok: false, error: { code: 'TOTAL_CHANGED' } })
    expect((listed.body as { ok: false; error: { message: string } }).error.message).toContain('8.00')
    replayStripe.current = stripe
    const single = await postOrder({ ...membershipAndRobe, confirmed: { toCollect: 8, firstInvoice: 40 } }).finally(() => (replayStripe.current = null))
    expect(single.body).toMatchObject({ ok: false, error: { code: 'TOTAL_CHANGED' } })
    expect((single.body as { ok: false; error: { message: string } }).error.message).toContain('10.00')
    expect(stripe.calls).toEqual([])
  })

  it('a promo that skips member prices skips a product at the member price beside a new membership', async () => {
    // ALLTEN doesn't apply on member prices; the membership takes its 10%, the soap at its member price none.
    const result = await during(soapMemberPrice, () => quote({ products: [{ ...soap, quantity: 1 }], bookings: [], ...monthly, promoCode: PROMO.percent }))
    expect(result.promo?.perLine.map((line) => line.key)).toEqual(['membership'])
    expect(result.lines.find((line) => line.kind === 'product')).toMatchObject({ unitPrice: 10, discount: 0 })
  })

  it('add-on credits stay Herd-only: a new monthly membership gives no add-on credit', async () => {
    const result = await quote({ bookings: [on(DAY15, { redemptionSource: 'buy_new_membership', addons: [{ ...robe, redemptionSource: 'membership_credit' }] })], ...monthly })
    expect(reasons(result)).toEqual([['addon_membership_too_new', 'booking', 0]])
  })
})

describe('the promo across lines (W86a lead call L4)', () => {
  it('the first booking and event keep their keys; later ones are indexed, and each line has its own share', async () => {
    const result = await quote({ bookings: [on(ID.session), on(DAY15, { guests: [sam, alex], guestsOver18Confirmed: true })], events: [eventFor(ID.event), eventFor(EVENT_B)], promoCode: PROMO.percent })
    expect(result.problems).toEqual([])
    expect(result.promo?.perLine.map((line) => [line.key, line.discount])).toEqual([
      ['seat:1', 2],
      ['booking:1:seat:1', 2],
      ['booking:1:seat:2', 2],
      ['event:1', 4],
      ['event:1:1', 5],
    ])
    expect(result.bookings.map((b) => b.discount)).toEqual([2, 4])
    expect(result.bookings[1]?.seats.map((s) => s.discount)).toEqual([2, 2])
    expect(result.events.map((e) => e.discount)).toEqual([4, 5])
    expect(result.lines.map((line) => [line.key, line.discount])).toEqual([
      ['booking', 2],
      ['booking:1', 4],
      ['event', 4],
      ['event:1:line', 5],
    ])
  })

  it("a fixed code's pennies spread over two bookings and an event add up to the code", async () => {
    const result = await quote({ bookings: [on(ID.session), on(DAY15)], events: [eventFor(ID.event)], promoCode: PROMO.fixed })
    const shares = [...result.bookings.map((b) => b.discount), ...result.events.map((e) => e.discount)]
    expect(Math.round(shares.reduce((sum, value) => sum + value, 0) * 100)).toBe(500)
    expect(result.totals.promoDiscount).toBe(5)
    expect(result.totals.amountDue).toBe(75)
  })
})

describe('checks across lines (W86a plan 3, WQ116)', () => {
  it('two bookings on one day: the later in the basket is refused; one already booked that day too', async () => {
    expect(reasons(await quote({ bookings: [on(ID.session), on(SAME_DAY_12)] }))).toEqual([['duplicate_day_booking', 'booking', 1]])
    expect(reasons(await quote({ bookings: [on(SAME_DAY_12), on(ID.session)] }))).toEqual([['duplicate_day_booking', 'booking', 1]])
    const bookedThe15th = () => insert(db, 'bookings', { session_id: DAY15, customer_id: ID.customer, party_size: 1, price_paid: '20', status: 'confirmed' })
    expect(reasons(await during(bookedThe15th, () => quote({ bookings: [on(DAY16), on(DAY15)] })))).toEqual([['duplicate_day_booking', 'booking', 1]])
  })

  it('the same event twice: the second line is refused', async () => {
    const result = await quote({ events: [eventFor(ID.event), eventFor(ID.event)] })
    expect(result.problems).toEqual([{ stage: 'event', reason: 'event_twice', message: EVENT_TWICE_MESSAGE, line: { kind: 'event', index: 1 } }])
    expect(result.lines.filter((line) => line.kind === 'event')).toHaveLength(1)
  })

  it('stock of one variant across lines: each line over is named, with how many it can still have', async () => {
    const result = await quote({ products: [{ ...soap, quantity: 3 }, { ...soap, quantity: 3 }, { ...soap, quantity: 1 }] })
    expect(result.problems).toEqual([{ stage: 'product', reason: 'insufficient_stock', productVariantId: ID.variant, available: 2, line: { kind: 'product', index: 1 } }])
  })

  it("every line's problems are collected, each naming its line (and its own lineId); the first is the order's", async () => {
    const result = await quote({
      bookings: [on(FULL_11, { lineId: 'bag-1' }), on(ID.session, { guests: [] })],
      products: [{ productVariantId: ID.band, quantity: 1, lineId: 'bag-2' }],
      events: [eventFor(ID.band)],
    })
    expect(result.problems.map((p) => [p.reason, p.line])).toEqual([
      ['product_variant_not_found', { kind: 'product', index: 0, lineId: 'bag-2' }],
      ['event_not_found', { kind: 'event', index: 0 }],
      ['insufficient_capacity', { kind: 'booking', index: 0, lineId: 'bag-1' }],
      ['no_guests', { kind: 'booking', index: 1 }],
    ])
    expect(result.bookings[0]?.lineId).toBe('bag-1')
  })

  it('a session or event not found is its own line: the lines after it keep their own facts', async () => {
    const result = await quote({ bookings: [on(ID.band), on(DAY15)], events: [eventFor(ID.band), eventFor(EVENT_B)] })
    expect(reasons(result)).toEqual([
      ['event_not_found', 'event', 0],
      ['session_not_found', 'booking', 0],
    ])
    expect(result.bookings.map((b) => [b.sessionId, b.price])).toEqual([
      [ID.band, 0],
      [DAY15, 20],
    ])
    expect(result.events.map((e) => [e.eventId, e.listTotal])).toEqual([
      [ID.band, 0],
      [EVENT_B, 50],
    ])
  })

  it('postage: every shipped gift card counts with the products', async () => {
    const shipped = (amount: number) => ({ giftCardTypeId: ID.giftCardType, amount, fulfillmentMethod: 'shipping' })
    const address = { shippingAddress: { name: 'Sam', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 1AA' }, postageMethod: 'standard' }
    const candle = { productVariantId: ID.candleVariant, quantity: 1 }
    const under = await quote({ products: [candle], giftCards: [shipped(10), shipped(15)], ...address })
    expect(under.postage).toEqual({ method: 'standard', amount: 4.95, shippedValue: 45 })
    const over = await quote({ products: [candle], giftCards: [shipped(10), shipped(20)], ...address })
    expect(over.postage).toEqual({ method: 'standard', amount: 0, shippedValue: 50 })
    expect(over.giftCards.map((card) => card.amount)).toEqual([10, 20])
    expect(over.lines.map((line) => line.key)).toEqual(['product:0', 'gift_card', 'gift_card:1', 'postage'])
  })
})

describe('WQ115: several gift cards used to pay', () => {
  const basket = { products: [soap], standaloneAddons: [robe] }

  it('each is checked and taken in the order given; store credit fills what they leave', async () => {
    const result = await quote({ ...basket, payment: { method: 'cash', giftCards: [{ giftCardId: ID.giftCard, amount: 10 }, { giftCardId: CARD_B, amount: 15 }], useStoreCredit: true } })
    expect(result.problems).toEqual([])
    expect(result.totals).toMatchObject({
      amountDue: 34,
      giftCardApplied: 25,
      giftCardsApplied: [
        { giftCardId: ID.giftCard, amount: 10 },
        { giftCardId: CARD_B, amount: 15 },
      ],
      storeCreditApplied: 9,
      toCollect: { cash: 0 },
    })
  })

  it('a card used twice, and a bad card, are refused on their own line', async () => {
    const twice = await quote({ ...basket, payment: { giftCards: [{ giftCardId: ID.giftCard, amount: 5 }, { giftCardId: ID.giftCard, amount: 5 }] } })
    expect(twice.problems).toEqual([{ stage: 'validation', reason: 'gift_card_used_twice', message: GIFT_CARD_USED_TWICE_MESSAGE, line: { kind: 'gift_card_used', index: 1 } }])
    const voided = await during(sql('UPDATE gift_cards SET voided = true WHERE id = $1', [CARD_B]), () =>
      quote({ ...basket, payment: { giftCards: [{ giftCardId: ID.giftCard, amount: 5 }, { giftCardId: CARD_B, amount: 5 }] } })
    )
    expect(reasons(voided)).toEqual([['gift_card_voided', 'gift_card_used', 1]])
  })
})

describe('leaveOutFlagged (W86a plan 3, lead call L6)', () => {
  it('a full session is left out of the totals with its problem; the rest is priced alone', async () => {
    const basket = { bookings: [on(FULL_11, { lineId: 'full' }), on(DAY15)], products: [soap] }
    const left = await quote(basket, { leaveOutFlagged: true })
    expect(left.bookings.map((b) => [b.lineId, b.leftOut])).toEqual([
      ['full', true],
      [null, false],
    ])
    expect(left.problems.map((p) => [p.reason, p.line?.index])).toEqual([['insufficient_capacity', 0]])
    expect(left.lines.map((line) => line.kind)).toEqual(['booking', 'product'])
    expect(left.totals.amountDue).toBe(44)
    // Without it (the staff quote, and every order) nothing is left out.
    const kept = await quote(basket)
    expect(kept.lines.map((line) => line.kind)).toEqual(['booking', 'booking', 'product'])
    expect(kept.totals.amountDue).toBe(64)
  })

  it("a full session left out gives its credit to the next session (the 11th would have taken it as the earliest)", async () => {
    const result = await during(moCredits(1), () => quote({ customerId: ID.member, bookings: [moAuto(FULL_11), moAuto(DAY16)] }, { leaveOutFlagged: true }))
    expect(result.bookings.map((b) => [b.leftOut, b.seats[0]?.payBy])).toEqual([
      [true, 'membership_credit'],
      [false, 'membership_credit'],
    ])
    expect(result.totals).toMatchObject({ amountDue: 0, creditsUsed: { sessions: 1 } })
  })

  it('the staff quote route never leaves anything out, whatever its body says', async () => {
    const response = await quoteRoute(
      new Request('https://worker.test/api/v1/staff/quotes/basket', {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env.STAFF_API_KEY}`, 'x-staff-email': 'jo@example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ customerId: ID.customer, bookings: [on(FULL_11), on(DAY15)], leaveOutFlagged: true }),
      })
    )
    const body = (await response.json()) as { data: BasketQuoteOutput }
    expect(body.data.bookings.map((b) => b.leftOut)).toEqual([false, false])
    expect(body.data.totals.amountDue).toBe(40)
  })
})

describe('the order route: several of each (W86c1), several events not yet (W86c2)', () => {
  const orders = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM orders'))[0]?.n ?? 0
  /** In cash, with the cash figure on the tick. */
  const send = (basket: Record<string, unknown>, amount: number) =>
    postOrder({ customerId: ID.customer, ...basket, payment: { method: 'cash', ...(basket['payment'] as object | undefined) }, confirmed: { toCollect: amount } })

  it('several events: NOT_BUILT, before anything is touched', async () => {
    const before = await orders()
    const answer = await send({ events: [eventFor(ID.event), eventFor(EVENT_B)] }, 0)
    expect(answer.status).toBe(501)
    expect(answer.body).toMatchObject({ ok: false, error: { code: 'NOT_BUILT', message: SEVERAL_NOT_BUILT_MESSAGE, details: { notBuilt: ['several events'] } } })
    expect(await orders()).toBe(before)
  })

  // W86c1 lifts W86b's NOT_BUILT for these: each goes into T1, refused here only because the cash figure on the tick is
  // wrong, so nothing is kept (several-of-each-order.test.ts places them and proves the rows and the undo).
  it.each([
    ['several bookings', { bookings: [on(DAY15), on(DAY16)] }],
    ['several gift cards', { giftCards: [{ giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital' }, { giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital' }] }],
    ['a booking on auto', { bookings: [auto(DAY15)] }],
    ['several gift cards used to pay', { products: [soap], payment: { method: 'cash', giftCards: [{ giftCardId: ID.giftCard, amount: 5 }, { giftCardId: CARD_B, amount: 5 }] } }],
  ])('%s: no longer NOT_BUILT', async (_label, basket) => {
    const before = await orders()
    const answer = await send(basket, 999)
    expect(answer.body).toMatchObject({ ok: false, error: { code: 'TOTAL_CHANGED', details: { reason: 'cash_amount_changed' } } })
    expect(await orders()).toBe(before)
  })

  it('both forms of a kind: VALIDATION', async () => {
    const answer = await send({ booking: on(DAY15), bookings: [on(DAY16)] }, 20)
    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({ ok: false, error: { code: 'VALIDATION', details: { reason: 'basket_shape_conflict' } } })
  })

  it('a list of one is placed as the single field is; only a list-form basket is answered with the lists, and its refusal with its line', async () => {
    const single = await send({ booking: on(DAY15), products: [{ ...soap, quantity: 1 }] }, 32)
    expect(single.body).toMatchObject({ ok: true })
    const singleData = (single.body as { ok: true; data: Record<string, unknown> }).data
    expect(singleData).not.toHaveProperty('bookingIds')
    expect(singleData).not.toHaveProperty('giftCards')

    const listed = await send({ bookings: [on(DAY16)], giftCards: [{ giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital' }] }, 80)
    expect(listed.body).toMatchObject({ ok: true })
    const data = (listed.body as { ok: true; data: { bookingId: string; bookingIds: string[]; giftCardId: string; giftCardCode: string; giftCards: unknown[]; eventBookingIds: string[] } }).data
    expect(data.bookingIds).toEqual([data.bookingId])
    expect(data.giftCards).toEqual([{ id: data.giftCardId, code: data.giftCardCode }])
    expect(data.eventBookingIds).toEqual([])

    const refusedSingle = await send({ booking: on(FULL_11) }, 20)
    expect((refusedSingle.body as { ok: false; error: { details: Record<string, unknown> } }).error.details).not.toHaveProperty('line')
    const refusedList = await send({ bookings: [on(FULL_11, { lineId: 'bag-9' })] }, 20)
    expect((refusedList.body as { ok: false; error: { details: Record<string, unknown> } }).error.details).toMatchObject({
      reason: 'insufficient_capacity',
      line: { kind: 'booking', index: 0, lineId: 'bag-9' },
    })
  })
})
