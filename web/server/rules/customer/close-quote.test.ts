import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountCloseBlocker } from '@/contracts'
import type { Db } from '@/server/db'
import { BOOKING_CLAIMS, EVENT_BOOKING_CLAIMS, ORDER_CLAIMS } from '@/server/rules/refunds/pipeline'
import {
  CANDLE,
  CANNOT_CANCEL_NOW,
  cash,
  closeScene,
  dateChanging,
  dated,
  desk,
  inMinimumTerm,
  MO,
  MO_STRIPE,
  NOBODY,
  onMembership as set,
  PLACE as place,
  quoted,
  readQuote as read,
  SAM,
  SEAT as seat,
  sessionOver,
  SOAP,
  SOAP_ORDER as soapOrder,
  stillWithStripe,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { insert } from '@/server/rules/testing/database'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import type { FakeStripe } from '@/server/stripe/fake'
import { CUSTOMER_MEMBERSHIP_WORDS } from './membership-words'

// Brief W92o (G12; R5; WQ243): what a customer has to sort out before their account can be closed, and what closing would
// do, through GET /api/v1/customer/close on the replay's live schema (migration 047 in it) with the fake Stripe:
//  - each thing to sort out first, on its own and all together in the page's order, and what is not one of them;
//  - each membership's end and payments (W40's rule, as the Membership page's Cancel works them out), passes lost;
//  - only ever the signed-in customer's own;
//  - a read: nothing is written, and Stripe isn't asked while anything has to be sorted out first;
//  - the switch: `customer_close` and `membership_changes`.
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
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

/** Only what has to be sorted out first, as the page has it; nothing else of the quote is given while there is any. */
async function blockersOf(as: string = MO): Promise<AccountCloseBlocker[]> {
  const quote = await quoted(as)
  expect(quote).toMatchObject({ canClose: quote.blockers.length === 0 })
  if (quote.blockers.length > 0) expect(quote).toMatchObject({ memberships: [], passes: [], detailsKeptUntil: null })
  return quote.blockers
}

const numberOf = async (orderId: string) => `PAD-${(await db.query<{ n: string }>('SELECT order_number::text AS n FROM orders WHERE id = $1', [orderId]))[0]?.n}`
const stripeReads = (stripe: FakeStripe) => stripe.calls.filter((c) => c.method === 'subscriptions.retrieve').length
const started = (bookingId: string | undefined) => sessionOver(db, bookingId)

describe('GET /api/v1/customer/close: what closing would do', () => {
  it('says how a running membership ends, with no payment left once its minimum term is complete', () =>
    scene(async ({ stripe }) => {
      expect(await quoted()).toEqual({
        email: 'mo@example.com',
        canClose: true,
        blockers: [],
        memberships: [{ membershipId: ID.membership, name: 'Core', cancels: true, inMinimumTerm: false, endsOn: '2026-12-10', paymentsLeft: [] }],
        passes: [],
        detailsKeptUntil: null,
      })
      // The cancel's own read of Stripe, once; nothing else, and nothing sent.
      expect(stripe.calls.filter((c) => c.method.startsWith('subscriptions.')).map((c) => c.method)).toEqual(['subscriptions.retrieve'])
    }))

  it('in the minimum term, says the payment still to be taken, and keeps the name and email until that day', () =>
    scene(
      async () => {
        expect(await quoted()).toMatchObject({
          canClose: true,
          memberships: [{ cancels: true, inMinimumTerm: true, endsOn: '2026-12-20', paymentsLeft: [{ on: '2026-11-20', amount: '40.00' }] }],
          detailsKeptUntil: '2026-11-20',
        })
      },
      inMinimumTerm
    ))

  it('a yearly one ends at its renewal, with nothing more to pay', () =>
    scene(
      async () => {
        expect(await quoted()).toMatchObject({ memberships: [{ cancels: true, inMinimumTerm: false, endsOn: '2027-06-01', paymentsLeft: [] }], detailsKeptUntil: null })
      },
      dated('2026-06-01', '2027-06-01', true)
    ))

  it('one set to end already is not cancelled again: its own last day, and any payment before it', () =>
    scene(
      async ({ stripe }) => {
        expect(await quoted()).toMatchObject({
          canClose: true,
          memberships: [{ name: 'Core', cancels: false, inMinimumTerm: true, endsOn: '2026-12-20', paymentsLeft: [{ on: '2026-11-20', amount: '40.00' }] }],
          detailsKeptUntil: '2026-11-20',
        })
        expect(stripeReads(stripe)).toBe(0)
      },
      async (seedDb, stripe) => {
        await inMinimumTerm(seedDb, stripe)
        await seedDb.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-19' WHERE id = $1", [ID.membership])
      }
    ))

  it('with two of them, the name and email are kept until the later of their last payments', () =>
    scene(
      async () => {
        expect(await quoted()).toMatchObject({
          memberships: [{ paymentsLeft: [{ on: '2026-11-20' }] }, { endsOn: '2027-01-02', paymentsLeft: [{ on: '2026-12-02', amount: '40.00' }] }],
          detailsKeptUntil: '2026-12-02',
        })
      },
      async (seedDb, stripe) => {
        await inMinimumTerm(seedDb, stripe)
        await insert(seedDb, 'customer_memberships', { customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-02', next_renewal_date: '2026-12-02', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_second' })
        stripe.addSubscription('sub_second', MO_STRIPE, 'price_seed_monthly')
        stripe.setSubscription('sub_second', { anchor: Date.parse('2026-11-02T09:00:00Z') / 1000, periodEnd: Date.parse('2026-12-02T09:00:00Z') / 1000 })
      }
    ))

  it('one whose last day has gone, or that was cancelled outright, has ended: it is not there at all', () =>
    scene(async () => {
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-09' WHERE id = $1", [ID.membership])
      expect(await quoted()).toMatchObject({ canClose: true, memberships: [], detailsKeptUntil: null })
      await db.query("UPDATE customer_memberships SET cancel_effective_date = NULL, subscription_status = 'cancelled' WHERE id = $1", [ID.membership])
      expect(await quoted()).toMatchObject({ canClose: true, memberships: [], detailsKeptUntil: null })
      // Its last day is today: it still runs.
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-10', subscription_status = 'active', next_renewal_date = '2026-11-11' WHERE id = $1", [ID.membership])
      expect(await quoted()).toMatchObject({ memberships: [{ cancels: false, endsOn: '2026-11-11', paymentsLeft: [] }] })
    }))

  it('lists each pass with sessions left, never a used up or an expired one', () =>
    scene(
      async () => {
        expect(await quoted(SAM)).toMatchObject({ canClose: true, memberships: [], passes: [{ passId: ID.ownedPass, name: 'Five Sessions', sessionsLeft: 3 }] })
      },
      async (seedDb) => {
        await seedDb.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1', [ID.customer])
        await insert(seedDb, 'customer_session_passes', { customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 0, expiry_date: '2030-01-01' })
        await insert(seedDb, 'customer_session_passes', { customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 2, expiry_date: '2026-11-09' })
      }
    ))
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

  it('an event booking to come, or with no date yet; not once the event is off', () =>
    scene(async (context) => {
      await desk(context, place)
      const [booked] = await db.query<{ id: string }>('SELECT id::text AS id FROM event_bookings')
      expect(await blockersOf()).toEqual([{ kind: 'events', events: [{ eventBookingId: booked?.id, name: 'Full Moon Sauna', startsAt: '2026-12-01T19:00:00+00:00' }] }])
      await db.query('UPDATE events SET active = false, starts_at = NULL, ends_at = NULL, refund_cutoff_at = NULL WHERE id = $1', [ID.event])
      expect(await blockersOf()).toEqual([{ kind: 'events', events: [{ eventBookingId: booked?.id, name: 'Full Moon Sauna', startsAt: null }] }])
      await db.query("UPDATE events SET starts_at = '2026-11-09 19:00:00+00', ends_at = '2026-11-09 21:00:00+00' WHERE id = $1", [ID.event])
      expect(await blockersOf()).toEqual([])
      await db.query("UPDATE events SET starts_at = '2026-12-01 19:00:00+00', ends_at = '2026-12-01 21:00:00+00', cancelled_at = now() WHERE id = $1", [ID.event])
      expect(await blockersOf()).toEqual([])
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

  it('a membership whose payment failed: money they owe', () =>
    scene(async ({ stripe }) => {
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      expect(await blockersOf()).toEqual([{ kind: 'memberships_to_pay', memberships: [{ membershipId: ID.membership, name: 'Core' }] }])
      expect(stripeReads(stripe)).toBe(0)
    }))

  it('WQ243: money the club owes them, over a cancelled booking, an order and an event booking', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 12.50 WHERE id = $1", [placed.bookingId ?? null])
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '12.50' }])
      await db.query('UPDATE orders SET refund_owed_amount = 3.25 WHERE id = $1', [placed.orderId])
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '15.75' }])
      await desk(context, place)
      await db.query("UPDATE event_bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 20")
      expect(await blockersOf()).toEqual([{ kind: 'owed_to_you', amount: '35.75' }])
    }))

  it('a refund still being sent, on a booking, an order or an event booking; not once it has finished', () =>
    scene(async (context) => {
      const placed = await desk(context, seat)
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [placed.bookingId ?? null])
      await desk(context, place)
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
      const held = await desk(context, place)
      await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [held.orderId])
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due', order_line_item_id = (SELECT id FROM order_line_items WHERE order_id = $1) WHERE id = $2", [held.orderId, ID.membership])
      expect(await blockersOf()).toEqual([{ kind: 'payment_open' }])
    }))

  it('all together, in the page’s order, with Stripe never asked', () =>
    scene(async (context) => {
      const ahead = await desk(context, seat)
      await desk(context, place)
      const goods = await desk(context, soapOrder)
      await db.query('UPDATE customers SET store_credit_balance = 1 WHERE id = $1', [ID.member])
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      await db.query('UPDATE orders SET refund_owed_amount = 2 WHERE id = $1', [goods.orderId])
      await insert(db, 'audit_log', { actor_type: 'staff', actor_id: ID.staff, action: ORDER_CLAIMS.claimed, entity_type: ORDER_CLAIMS.entityType, entity_id: goods.orderId, details: { worker: true } })
      await insert(db, 'pending_reader_payments', { flow: 'move', record_id: ahead.bookingId, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: ID.member, description: 'x', method: 'reader', request_id: 'w92o' }) })
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['bookings', 'events', 'orders', 'store_credit', 'memberships_to_pay', 'owed_to_you', 'refund_open', 'payment_open'])
      expect(stripeReads(context.stripe)).toBe(0)
      // None of it is Sam's to sort out: only the £30 of store credit Sam has.
      expect(await blockersOf(SAM)).toEqual([{ kind: 'store_credit', amount: '30.00' }])
    }))

  it('with one thing in the way, a membership that could be cancelled isn’t looked into: Stripe isn’t asked', () =>
    scene(async (context) => {
      await desk(context, seat)
      expect((await blockersOf()).map((b) => b.kind)).toEqual(['bookings'])
      expect(stripeReads(context.stripe)).toBe(0)
    }))

  it.each(CANNOT_CANCEL_NOW)('a membership that can’t be cancelled now (W40): %s', (_why, prepare, reason, message) =>
    scene(async () => {
      expect(await blockersOf()).toEqual([{ kind: 'membership', membershipId: ID.membership, name: 'Core', reason, message }])
    }, prepare)
  )

  it('one set to end whose cancel is still with Stripe waits too: a refusal there would put it back', () =>
    scene(
      async () => {
        expect(await blockersOf()).toEqual([{ kind: 'membership', membershipId: ID.membership, name: 'Core', reason: 'still_sending', message: CUSTOMER_MEMBERSHIP_WORDS.stillSending }])
      },
      async (seedDb, stripe) => {
        await set("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1")(seedDb, stripe)
        await stillWithStripe(seedDb, stripe)
      }
    ))
  it('and one set to end whose payment date is being changed', () =>
    scene(
      async () => {
        expect(await blockersOf()).toMatchObject([{ kind: 'membership', reason: 'payment_date_changing' }])
      },
      async (seedDb, stripe) => {
        await set("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1")(seedDb, stripe)
        await dateChanging(seedDb, stripe)
      }
    ))
})

describe('GET /api/v1/customer/close: who, and when', () => {
  it('only a signed-in customer of the club', () =>
    scene(async () => {
      expect(await read({ as: null })).toMatchObject({ status: 401, body: { error: { code: 'UNAUTHORISED' } } })
      expect(await read({ as: NOBODY })).toMatchObject({ body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
    }))

  it.each([
    ['both', '', ['customer_close', 'membership_changes']],
    ['its own kind', 'membership_changes', ['customer_close']],
    ['the membership changes', 'customer_close', ['membership_changes']],
  ])('off with %s off, in the customer’s words', (_what, switchOn, kinds) =>
    scene(async ({ stripe }) => {
      const answer = await read({ switchOn })
      expect(answer).toMatchObject({ status: 501, body: { error: { code: 'ACCOUNT_PATH_OFF', details: { reason: 'switched_off', kinds } } } })
      expect(stripeReads(stripe)).toBe(0)
    })
  )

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
