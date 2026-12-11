import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountCloseBlocker } from '@/contracts'
import type { Db } from '@/server/db'
import { cancelMembership } from '@/server/rules/memberships/cancel'
import { checkStillLive, STILL_LIVE_ACTION } from '@/server/rules/memberships/still-live'
import { BOOKING_CLAIMS, EVENT_BOOKING_CLAIMS, ORDER_CLAIMS } from '@/server/rules/refunds/pipeline'
import {
  CANDLE,
  cash,
  closeScene,
  desk,
  emailChanged,
  inTurn,
  membershipEnding,
  membershipOver,
  MO,
  MO_STRIPE,
  NOBODY,
  onMembership,
  PLACE as place,
  PLACE_IN_FULL as placeInFull,
  quoted,
  readQuote as read,
  SAM,
  SEAT as seat,
  sessionOver,
  SOAP,
  SOAP_ORDER as soapOrder,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { callEventOff, PAYMENTS_TO_CHECK, refundTheirPlaces, retryNotAnswered } from '@/server/rules/testing/close-unsettled'
import { insert } from '@/server/rules/testing/database'
import { ID, MO_SUBSCRIPTION } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import type { FakeStripe } from '@/server/stripe/fake'
import { EMAIL_CHANGE_REFUSED_ACTION } from './email-change'

// Brief W92o (G12; R5; WQ243), W92o2 (WQ253, WQ254) and W92o3 (S4, S5): what a customer has to sort out before their account
// can be closed, and what closing would lose them, through GET /api/v1/customer/close on the replay's live schema (migration
// 047 in it) with the fake Stripe:
//  - each thing to sort out first, on its own and all together in the page's order, and what is not one of them;
//  - money of theirs that staff still have to settle: a place at an event that was called off, a membership's payment;
//  - a membership, until it has ended: here and in Stripe, so nothing can be charged after a close (WQ253);
//  - a change of their email, for seven days of London's calendar (WQ254);
//  - the pass sessions closing loses;
//  - only ever the signed-in customer's own;
//  - a read: nothing is written, and Stripe is never asked;
//  - the switch: `customer_close`, and no other kind.
// Who Mo and Sam are, and the clock: testing/close-account.ts.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the Supabase user's id (as cancels.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
/** Mo's membership has ended, as it must have before anything else can be the only thing in the way (WQ253). */
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, inTurn(membershipOver, prepare))
/** Mo's membership as it is for a member: £40 a month, next taken on 10 December. */
const memberScene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

/** Only what has to be sorted out first, as the page has it; nothing else of the quote is given while there is any. */
async function blockersOf(as: string = MO): Promise<AccountCloseBlocker[]> {
  const quote = await quoted(as)
  expect(quote).toMatchObject({ canClose: quote.blockers.length === 0, waitUntil: null })
  if (quote.blockers.length > 0) expect(quote.passes).toEqual([])
  return quote.blockers
}

const numberOf = async (orderId: string) => `PAD-${(await db.query<{ n: string }>('SELECT order_number::text AS n FROM orders WHERE id = $1', [orderId]))[0]?.n}`
const started = (bookingId: string | undefined) => sessionOver(db, bookingId)

describe('GET /api/v1/customer/close: what closing would do', () => {
  it('with nothing in the way and nothing to lose: only that the account can be closed', () =>
    scene(async ({ stripe }) => {
      expect(await quoted()).toEqual({ email: 'mo@example.com', canClose: true, waitUntil: null, blockers: [], passes: [] })
      expect(stripe.calls).toEqual([])
    }))

  it('lists each pass with sessions left, never a used up or an expired one', () =>
    scene(
      async () => {
        expect(await quoted(SAM)).toEqual({ email: 'sam@example.com', canClose: true, waitUntil: null, blockers: [], passes: [{ passId: ID.ownedPass, name: 'Five Sessions', sessionsLeft: 3 }] })
      },
      async (seedDb) => {
        await seedDb.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1', [ID.customer])
        await insert(seedDb, 'customer_session_passes', { customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 0, expiry_date: '2030-01-01' })
        await insert(seedDb, 'customer_session_passes', { customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 2, expiry_date: '2026-11-09' })
      }
    ))
})

// --- WQ253: nothing is ever charged after a close, so a membership has to have ended first

/** Mo's membership as the page is given it. */
const core = (state: 'renewing' | 'ending' | 'past_end', endsOn: string | null = null) => ({ kind: 'membership', membershipId: ID.membership, name: 'Core', state, endsOn })
/** Stripe's own notice that the subscription has ended, as the webhook writes it. */
const endedByStripe = (subscription: string) => db.query('SELECT public.membership_mark_cancelled_by_stripe($1)', [subscription])
/** The 5-minute check's one read of a membership past its last day (memberships/still-live.ts), at 10 in the morning. */
const checked = async (stripe: FakeStripe, lastDay: string) =>
  (await checkStillLive(db, stripe, { membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, lastDay }, { actor: { type: 'system', id: null }, requestId: 'w92o2' }, undefined, () => Date.parse('2026-11-10T10:00:00Z'))).kind

describe('GET /api/v1/customer/close: a membership, until it has ended (WQ253)', () => {
  it('one still renewing: cancelled first, and closed once it has ended; Stripe is never asked', () =>
    memberScene(async ({ stripe }) => {
      expect(await quoted()).toEqual({ email: 'mo@example.com', canClose: false, waitUntil: null, blockers: [core('renewing')], passes: [] })
      expect(stripe.calls).toEqual([])
      // Nothing of Mo's is in Sam's way.
      expect((await blockersOf(SAM)).map((one) => one.kind)).toEqual(['store_credit'])
    }))

  it.each<[what: string, sql: string]>([
    ['a yearly one', "UPDATE customer_memberships SET billing_frequency = 'yearly', next_renewal_date = '2027-01-10' WHERE id = $1"],
    ['one in its minimum term', "UPDATE customer_memberships SET start_date = '2026-11-01', next_renewal_date = '2026-12-01' WHERE id = $1"],
    ['one renewing today', "UPDATE customer_memberships SET next_renewal_date = '2026-11-10' WHERE id = $1"],
    ['one that was paused', "UPDATE customer_memberships SET subscription_status = 'paused' WHERE id = $1"],
    ['one with no status', 'UPDATE customer_memberships SET subscription_status = NULL WHERE id = $1'],
    ['one with no subscription', 'UPDATE customer_memberships SET stripe_subscription_id = NULL WHERE id = $1'],
  ])('%s is the same', (_what, sql) =>
    memberScene(async () => {
      expect(await blockersOf()).toEqual([core('renewing')])
    }, onMembership(sql))
  )

  it('cancelled on the Membership page: the day it ends, and no sooner', () =>
    memberScene(async ({ stripe }) => {
      await cancelMembership(db, ID.membership, { actor: { channel: 'customer', id: ID.member }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe })
      expect(await blockersOf()).toEqual([core('ending', '2026-12-10')])
    }))

  it('its last day, and the day after it while Stripe is ending it: still in the way, until Stripe says it has ended', () =>
    memberScene(async () => {
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-10' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([core('ending', '2026-11-11')])
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-09' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([core('ending', '2026-11-10')])
      await endedByStripe(MO_SUBSCRIPTION)
      expect(await blockersOf()).toEqual([])
    }))

  it('past that day and not ended by Stripe (its end never got there): in the way, for us to sort out, until it has', () =>
    memberScene(async ({ stripe }) => {
      expect(await blockersOf()).toEqual([core('past_end')])
      // The 5-minute check finds it still live, and lists it for staff.
      expect(await checked(stripe, '2026-11-08')).toBe('listed')
      expect(await blockersOf()).toEqual([core('past_end')])
      // Ended in Stripe by staff, with its notice lost: the check's read of it is enough.
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
      expect(await checked(stripe, '2026-11-08')).toBe('ended')
      expect(await blockersOf()).toEqual([])
    }, membershipEnding('2026-11-08')))

  it('what Stripe was seen to have ended is that subscription, not one the membership has had since', () =>
    memberScene(async () => {
      await insert(db, 'audit_log', { actor_type: 'system', action: STILL_LIVE_ACTION, entity_type: 'membership', entity_id: ID.membership, details: { state: 'ended', subscriptionId: 'sub_before' } })
      expect(await blockersOf()).toEqual([core('past_end')])
    }, membershipEnding('2026-11-08')))

  it('one with no subscription ends with its last day: there is nothing for Stripe to end', () =>
    memberScene(async () => {
      await db.query("UPDATE customer_memberships SET stripe_subscription_id = NULL, cancel_effective_date = '2026-11-10' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([core('ending', '2026-11-11')])
      await db.query("UPDATE customer_memberships SET stripe_subscription_id = '', cancel_effective_date = '2026-11-09' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([])
    }))

  it('one whose payment failed: money they owe, and a membership to cancel', () =>
    memberScene(async () => {
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      const owing = { kind: 'memberships_to_pay', memberships: [{ membershipId: ID.membership, name: 'Core' }] }
      expect(await blockersOf()).toEqual([owing, core('renewing')])
      // Cancelled before the payment failed: it still ends on its day.
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([owing, core('ending', '2026-12-10')])
    }))

  it('one refunded at the desk whose subscription Stripe still has: it can still charge, so it waits for staff', () =>
    memberScene(async (context) => {
      const { orderId } = await desk(context, soapOrder)
      await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id = $1", [orderId])
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([])
      const left = (state: string) => insert(db, 'audit_log', { actor_type: 'system', action: 'order.subscription_left', entity_type: 'order', entity_id: orderId, details: { state, subscriptionId: MO_SUBSCRIPTION, invoicePaymentIntentId: null, amountPaid: 0, found: 'refund', refunded: [], left: [] } })
      await left('left')
      expect(await blockersOf()).toEqual([core('past_end')])
      await left('refused')
      expect(await blockersOf()).toEqual([core('past_end')])
      await left('cancelled')
      expect(await blockersOf()).toEqual([])
    }))

  it('two of them: a row each, in the Membership page’s order; one that has ended has none', () =>
    memberScene(
      async () => {
        const second = { kind: 'membership', membershipId: expect.any(String), name: 'Core', state: 'renewing', endsOn: null }
        expect(await blockersOf()).toEqual([core('ending', '2026-12-10'), second])
        await endedByStripe(MO_SUBSCRIPTION)
        expect(await blockersOf()).toEqual([second])
      },
      inTurn(membershipEnding('2026-12-09'), async (seedDb, stripe) => {
        await insert(seedDb, 'customer_memberships', { customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-02', next_renewal_date: '2026-12-02', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_second' })
        stripe.addSubscription('sub_second', MO_STRIPE, 'price_seed_monthly')
      })
    ))
})

// --- WQ254: whoever is signed in could have changed the address the code goes to

describe('GET /api/v1/customer/close: after a change of email (WQ254)', () => {
  const CLOSED_UNTIL_17TH = { email: 'mo@example.com', canClose: false, waitUntil: '2026-11-17', blockers: [], passes: [] }
  const OPEN = { email: 'mo@example.com', canClose: true, waitUntil: null, blockers: [], passes: [] }

  it('not for seven days: all of the sixth day after it, and then from the start of the seventh', () =>
    scene(async () => {
      expect(await quoted()).toEqual(CLOSED_UNTIL_17TH)
      // Each read is a second after the time set here.
      vi.setSystemTime(new Date('2026-11-16T23:59:58Z'))
      expect(await quoted()).toEqual(CLOSED_UNTIL_17TH)
      expect(await quoted()).toEqual(OPEN)
    }, emailChanged('2026-11-10T08:30:00Z')))

  it('the days are London’s: a change half an hour after midnight there is that day’s, whatever day it is in UTC', () =>
    scene(async () => {
      // 23:30 UTC on 30 June is 00:30 on 1 July, in summer time.
      vi.setSystemTime(new Date('2026-07-07T22:59:58Z'))
      expect(await quoted()).toMatchObject({ canClose: false, waitUntil: '2026-07-08' })
      expect(await quoted()).toMatchObject({ canClose: true, waitUntil: null })
    }, emailChanged('2026-06-30T23:30:00Z')))

  it('the newest change is the one that counts', () =>
    scene(async () => {
      expect(await quoted()).toMatchObject({ waitUntil: '2026-11-15' })
    }, inTurn(emailChanged('2026-11-08T12:00:00Z'), emailChanged('2026-11-05T12:00:00Z'))))

  it('with something to sort out too, both are said', () =>
    memberScene(async () => {
      expect(await quoted()).toEqual({ email: 'mo@example.com', canClose: false, waitUntil: '2026-11-17', blockers: [core('renewing')], passes: [] })
    }, emailChanged('2026-11-10T08:30:00Z')))

  it('only a change of their own: not another customer’s, nor one that was refused', () =>
    scene(async () => {
      expect(await quoted()).toEqual(OPEN)
    }, inTurn(emailChanged('2026-11-10T08:30:00Z', ID.customer), async (seedDb) =>
      void (await insert(seedDb, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: EMAIL_CHANGE_REFUSED_ACTION, entity_type: 'customer', entity_id: ID.member, details: { reason: 'email_taken', from: 'mo@example.com', to: 'sam@example.com' } }))
    )))
})

describe('GET /api/v1/customer/close: what has to be sorted out first', () => {
  it('a booking to come, until it is cancelled or its session has started', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      expect(await blockersOf()).toEqual([{ kind: 'bookings', bookings: [{ bookingId: placed.bookingId, name: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00' }] }])
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [placed.bookingId ?? null])
      expect(await blockersOf()).toEqual([])
      await db.query("UPDATE bookings SET status = 'confirmed', cancelled_at = NULL WHERE id = $1", [placed.bookingId ?? null])
      await started(placed.bookingId)
      expect(await blockersOf()).toEqual([])
      // Nothing of Mo's is Sam's to sort out.
      expect((await blockersOf(SAM)).map((b) => b.kind)).toEqual(['store_credit'])
    }))

  it('a booking waiting to be paid for, its session started or not: money they owe', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      await db.query("UPDATE bookings SET status = 'payment_needed' WHERE id = $1", [placed.bookingId ?? null])
      expect(await blockersOf()).toEqual([{ kind: 'bookings_to_pay', bookings: [{ bookingId: placed.bookingId, name: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00' }] }])
      await started(placed.bookingId)
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['bookings_to_pay'])
    }))

  it('an event booking to come, or with no date yet', () =>
    scene(async (context) => {
      await desk(context, placeInFull)
      const [booked] = await db.query<{ id: string }>('SELECT id::text AS id FROM event_bookings')
      expect(await blockersOf()).toEqual([{ kind: 'events', events: [{ eventBookingId: booked?.id, name: 'Full Moon Sauna', startsAt: '2026-12-01T19:00:00+00:00' }] }])
      await db.query('UPDATE events SET active = false, starts_at = NULL, ends_at = NULL, refund_cutoff_at = NULL WHERE id = $1', [ID.event])
      expect(await blockersOf()).toEqual([{ kind: 'events', events: [{ eventBookingId: booked?.id, name: 'Full Moon Sauna', startsAt: null }] }])
      await db.query("UPDATE events SET starts_at = '2026-11-09 19:00:00+00', ends_at = '2026-11-09 21:00:00+00' WHERE id = $1", [ID.event])
      expect(await blockersOf()).toEqual([])
    }))

  it('W92o3 (S4): an event the club has called off, until staff have refunded their place: a refund on its way', () =>
    scene(async (context) => {
      await desk(context, placeInFull)
      await callEventOff(db)
      expect(await blockersOf()).toEqual([{ kind: 'refund_open' }])
      // Whenever the event was to be: its day going by refunds nobody.
      await db.query("UPDATE events SET starts_at = '2026-11-09 19:00:00+00', ends_at = '2026-11-09 21:00:00+00', refund_cutoff_at = NULL WHERE id = $1", [ID.event])
      expect(await blockersOf()).toEqual([{ kind: 'refund_open' }])
      // Nothing of Mo's is in Sam's way.
      expect((await blockersOf(SAM)).map((one) => one.kind)).toEqual(['store_credit'])
      await refundTheirPlaces(db, 40)
      expect(await blockersOf()).toEqual([{ kind: 'store_credit', amount: '40.00' }])
    }))

  it('W92o3 (S4): only a place at it that was paid for, and is theirs', () =>
    scene(async (context) => {
      const placed = await desk(context, placeInFull)
      await callEventOff(db)
      await db.query('UPDATE event_bookings SET price_paid = 0')
      expect(await blockersOf()).toEqual([])
      await db.query("UPDATE event_bookings SET price_paid = 40, status = 'cancelled'")
      expect(await blockersOf()).toEqual([])
      // Held by a checkout nobody has finished, it isn't theirs yet: that is a payment still being taken (WQ103).
      await db.query("UPDATE event_bookings SET status = 'confirmed'")
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [placed.orderId])
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
    }))

  it('an order with something still to collect or to post: only those things, newest order first', () =>
    scene(async (context) => {
      const collect = await desk(context, soapOrder)
      const post = await desk(context, {
        products: [CANDLE, SOAP],
        shippingAddress: { name: 'Mo Member', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'United Kingdom' },
        postageMethod: 'standard',
        payment: cash(48.95),
      })
      const soaps = { kind: 'product', name: 'Soap', count: 2, amount: null, billing: null }
      const aCandle = { kind: 'product', name: 'Candle', count: 1, amount: null, billing: null }
      expect(await blockersOf()).toEqual([
        {
          kind: 'orders',
          orders: [
            { orderId: post.orderId, orderNumber: await numberOf(post.orderId), items: [aCandle, soaps], toPost: true },
            { orderId: collect.orderId, orderNumber: await numberOf(collect.orderId), items: [soaps], toPost: false },
          ],
        },
      ])
      // One of the two posted: only the other is left; a refunded one is nothing to wait for.
      await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id = $1 AND product_variant_id = $2", [post.orderId, ID.candleVariant])
      await db.query('UPDATE order_line_items SET refunded_at = now() WHERE order_id = $1', [collect.orderId])
      expect(await blockersOf()).toEqual([{ kind: 'orders', orders: [{ orderId: post.orderId, orderNumber: await numberOf(post.orderId), items: [soaps], toPost: true }] }])
      await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id = $1", [post.orderId])
      expect(await blockersOf()).toEqual([])
    }))

  it('a part refunded order still has the rest to hand over', () =>
    scene(async (context) => {
      const placed = await desk(context, soapOrder)
      await db.query("UPDATE orders SET payment_status = 'partially_refunded' WHERE id = $1", [placed.orderId])
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['orders'])
      // Refunded in full: the lines go with it.
      await db.query("UPDATE orders SET payment_status = 'refunded' WHERE id = $1", [placed.orderId])
      await db.query('UPDATE order_line_items SET refunded_at = now() WHERE order_id = $1', [placed.orderId])
      expect(await blockersOf()).toEqual([])
    }))

  it('a physical gift card to collect or post, never one sent by email', () =>
    scene(async (context) => {
      const placed = await desk(context, soapOrder)
      await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id = $1", [placed.orderId])
      const card = await insert(db, 'gift_cards', { code: 'W92OCARD', type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2027-11-10', purchaser_id: ID.member, fulfillment_method: 'pickup' })
      await insert(db, 'order_line_items', { order_id: placed.orderId, item_type: 'gift_card', gift_card_id: card, quantity: 1, unit_price: '25.00', line_total: '25.00' })
      const waiting = { kind: 'gift_card', name: '', count: 1, amount: '25.00', billing: null }
      const orderNumber = await numberOf(placed.orderId)
      expect(await blockersOf()).toEqual([{ kind: 'orders', orders: [{ orderId: placed.orderId, orderNumber, items: [waiting], toPost: false }] }])
      await db.query("UPDATE gift_cards SET fulfillment_method = 'shipping' WHERE id = $1", [card])
      expect(await blockersOf()).toEqual([{ kind: 'orders', orders: [{ orderId: placed.orderId, orderNumber, items: [waiting], toPost: true }] }])
      await db.query('UPDATE gift_cards SET shipped_at = now() WHERE id = $1', [card])
      expect(await blockersOf()).toEqual([])
      await db.query("UPDATE gift_cards SET shipped_at = NULL, fulfillment_method = 'digital' WHERE id = $1", [card])
      expect(await blockersOf()).toEqual([])
    }))

  it('store credit, to the penny', () =>
    scene(async () => {
      await db.query('UPDATE customers SET store_credit_balance = 0.05 WHERE id = $1', [ID.member])
      expect(await blockersOf()).toEqual([{ kind: 'store_credit', amount: '0.05' }])
    }))

  it('WQ243: money the club owes them, over a cancelled booking, an order and an event booking', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 12.50 WHERE id = $1", [placed.bookingId ?? null])
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '12.50' }])
      await db.query('UPDATE orders SET refund_owed_amount = 3.25 WHERE id = $1', [placed.orderId])
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '15.75' }])
      await desk(context, placeInFull)
      await db.query("UPDATE event_bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 20")
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '35.75' }])
    }))

  it('a refund still being sent, on a booking, an order or an event booking; not once it has finished', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [placed.bookingId ?? null])
      await desk(context, placeInFull)
      await db.query("UPDATE event_bookings SET status = 'cancelled', cancelled_at = now()")
      const [event] = await db.query<{ id: string }>('SELECT id::text AS id FROM event_bookings')
      expect(await blockersOf()).toEqual([])
      for (const [on, subject] of [[BOOKING_CLAIMS, placed.bookingId], [ORDER_CLAIMS, placed.orderId], [EVENT_BOOKING_CLAIMS, event?.id]] as const) {
        const claim = await insert(db, 'audit_log', { actor_type: 'staff', actor_id: ID.staff, action: on.claimed, entity_type: on.entityType, entity_id: subject, details: { worker: true } })
        expect(await blockersOf(), on.claimed).toEqual([{ kind: 'refund_open' }])
        await insert(db, 'audit_log', { actor_type: 'system', action: on.finished, entity_type: on.entityType, entity_id: subject, details: { claimId: claim } })
        expect(await blockersOf(), on.finished).toEqual([])
      }
    }))

  it('a payment of theirs still being taken: a checkout, or a change to a booking', () =>
    scene(async (context) => {
      const placed = await desk(context, soapOrder)
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [placed.orderId])
      // Held by the checkout, its things aren't an order yet (WQ103).
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
      await db.query("UPDATE orders SET payment_status = 'failed' WHERE id = $1", [placed.orderId])
      expect(await blockersOf()).toEqual([])
      // Nor is a booking it holds: theirs once it is paid for.
      const booked = await desk(context, seat)
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [booked.orderId])
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
      await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [booked.orderId])
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['bookings'])
      await started(booked.bookingId)
      const open = await insert(db, 'pending_reader_payments', { flow: 'add_guest', record_id: booked.bookingId, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: ID.member, description: 'x', method: 'reader', request_id: 'w92o' }) })
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
      await db.query("UPDATE pending_reader_payments SET status = 'cancelled' WHERE id = $1", [open])
      expect(await blockersOf()).toEqual([])
      // Nor is an event place, or a membership, that a checkout still holds.
      const held = await desk(context, placeInFull)
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [held.orderId])
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due', order_line_item_id = (SELECT id FROM order_line_items WHERE order_id = $1) WHERE id = $2", [held.orderId, ID.membership])
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
    }))

  it.each(PAYMENTS_TO_CHECK)('W92o3 (S5): %s: we have to check it with them, until staff have settled it', (_what, comesUp) =>
    scene(async ({ stripe }) => {
      const settle = await comesUp(db)
      expect(await blockersOf()).toEqual([{ kind: 'payment_to_check' }])
      // Nothing of Mo's is in Sam's way, and Stripe is never asked.
      expect((await blockersOf(SAM)).map((one) => one.kind)).toEqual(['store_credit'])
      expect(stripe.calls).toEqual([])
      await settle()
      expect(await blockersOf()).toEqual([])
    })
  )

  it('all together, in the page’s order, with Stripe never asked', () =>
    memberScene(async (context) => {
      const ahead = await desk(context, seat)
      await desk(context, place)
      const goods = await desk(context, soapOrder)
      await db.query('UPDATE customers SET store_credit_balance = 1 WHERE id = $1', [ID.member])
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      await db.query('UPDATE orders SET refund_owed_amount = 2 WHERE id = $1', [goods.orderId])
      await insert(db, 'audit_log', { actor_type: 'staff', actor_id: ID.staff, action: ORDER_CLAIMS.claimed, entity_type: ORDER_CLAIMS.entityType, entity_id: goods.orderId, details: { worker: true } })
      await insert(db, 'pending_reader_payments', { flow: 'move', record_id: ahead.bookingId, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: ID.member, description: 'x', method: 'reader', request_id: 'w92o' }) })
      await retryNotAnswered(db)
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['bookings', 'events', 'orders', 'store_credit', 'memberships_to_pay', 'membership', 'owed_to_you', 'refund_open', 'payment_open', 'payment_to_check'])
      expect(context.stripe.calls).toEqual([])
      // None of it is Sam's to sort out: only the £30 of store credit Sam has.
      expect(await blockersOf(SAM)).toEqual([{ kind: 'store_credit', amount: '30.00' }])
    }))
})

describe('GET /api/v1/customer/close: who, and when', () => {
  it('only a signed-in customer of the club', () =>
    scene(async () => {
      expect(await read({ as: null })).toMatchObject({ status: 401, body: { error: { code: 'UNAUTHORISED' } } })
      expect(await read({ as: NOBODY })).toMatchObject({ body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
    }))

  it('off while `customer_close` is, in the customer’s words, whatever else is on', () =>
    scene(async () => {
      for (const switchOn of ['', 'membership_changes']) {
        expect(await read({ switchOn })).toMatchObject({ status: 501, body: { error: { code: 'ACCOUNT_PATH_OFF', details: { reason: 'switched_off', kinds: ['customer_close'] } } } })
      }
      expect((await read({ switchOn: 'customer_close' })).status).toBe(200)
    }))

  it('writes nothing', () =>
    scene(async (context) => {
      await desk(context, seat)
      const counts = () => db.query<{ n: number }>('SELECT ((SELECT count(*) FROM audit_log) + (SELECT count(*) FROM email_outbox) + (SELECT count(*) FROM account_close_codes))::int AS n')
      const before = await counts()
      await quoted()
      await quoted(SAM)
      expect(await counts()).toEqual(before)
    }))
})
