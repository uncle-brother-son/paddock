import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { insert } from '@/server/rules/testing/database'
import { FakeKlaviyo } from '@/server/rules/testing/fake-klaviyo'
import { CLOSE_ACCOUNT_SQL } from '@/server/rules/testing/outbox-emails'
import { ID, memberCredit, mo, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { runKlaviyo } from './run'

// Brief W106 (part 3): what Klaviyo is told of an order, and whose orders it is told of, on the replay's live schema with
// orders placed as the desk places them. The replay's clock is 10 Nov 2026 09:00 (London is on GMT). Sam buys, with an
// address somebody could have and a tick for news: the seed's own (sam@example.com) is a made-up one, which is never sent.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const SAM = 'sam@paddockguests.co.uk'
const DAY = 24 * 60

let environment: ReplayEnvironment
let db: Db
let klaviyo: FakeKlaviyo
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

const scene = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w106-${name}`,
      async seed(seedDb, stripe) {
        klaviyo = new FakeKlaviyo()
        await seedToMove(seedDb, stripe)
        await seedDb.query("INSERT INTO klaviyo_settings (id, events_from, unsubscribes_read_to) VALUES (true, '2026-11-01', '2026-11-01')")
        await seedDb.query('UPDATE customers SET email = $1, marketing_consent = true WHERE id = $2', [SAM, ID.customer])
      },
      async run(context) {
        replayStripe.current = context.stripe
        try {
          await steps(context)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )

const minutesLater = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const run = () => runKlaviyo(db, { client: klaviyo.client, requestId: 'klaviyo-test' })
const alex = { name: 'Alex Guest', email: 'alex@paddockguests.co.uk' }
const soap = { productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }
const candle = { products: [{ productVariantId: ID.candleVariant, quantity: 1, unitPrice: 20, systemUnitPrice: 20 }], shippingAddress: { name: 'Sam Test', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'United Kingdom' }, postageMethod: 'standard' }
const place = { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...sam, isAccountHolder: true }] } }
const towel = { addonId: ID.addon, quantity: 1, redemptionSource: 'paid' }
const card = { payment: { method: 'card' } }

async function ordered({ call }: ScenarioContext, order: Record<string, unknown>): Promise<{ orderId: string; bookingId: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, ...card, ...order })) as { orderId?: string; bookingId?: string }
  if (!placed.orderId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  minutesLater(1)
  return { orderId: placed.orderId, bookingId: placed.bookingId ?? '' }
}
const owed = () => db.query<Record<string, unknown>>('SELECT kind, order_id, (sent_at IS NOT NULL) AS sent, skipped_reason, (given_up_at IS NOT NULL) AS given_up, attempts FROM klaviyo_outbox ORDER BY created_at')
const named = (name: string) => klaviyo.eventsCalled(name)

describe('what an order tells', () => {
  it('a private hire with an add-on, and soap: the order, each product in it, and the booking', async () => {
    await scene('private', async (context) => {
      const { orderId, bookingId } = await ordered(context, { booking: { ...paidSeat([sam, alex]), sessionId: ID.privateSession, addons: [towel] }, products: [soap] })
      expect(await run()).toMatchObject({ queued: 1, sent: 1, failed: [] })
      const [order] = named('Placed Order')
      expect(named('Placed Order')).toHaveLength(1)
      expect(order).toMatchObject({ email: SAM, id: orderId, currency: 'GBP', value: 129, time: expect.stringMatching(/^2026-11-10T09:00/) })
      expect(order?.properties).toEqual({
        OrderId: orderId,
        Categories: ['Private hire', 'Add-on', 'Shop'],
        ItemNames: [expect.any(String), expect.any(String), expect.any(String)],
        Items: [
          { ProductID: expect.any(String), ProductName: expect.any(String), Variant: 'Core', Quantity: 1, ItemPrice: 100, RowTotal: 100, Categories: ['Private hire'] },
          { ProductID: 'addOn-towel', ProductName: expect.any(String), Quantity: 1, ItemPrice: 5, RowTotal: 5, Categories: ['Add-on'] },
          { ProductID: expect.any(String), ProductName: expect.any(String), Quantity: 2, ItemPrice: 12, RowTotal: 24, Categories: ['Shop'] },
        ],
      })
      const products = named('Ordered Product')
      expect(products.map((event) => [event.value, event.properties.Quantity, event.properties.OrderId])).toEqual([[100, 1, orderId], [5, 1, orderId], [24, 2, orderId]])
      expect(new Set(products.map((event) => event.id)).size).toBe(3)
      expect(named('Booked Session')).toEqual([
        {
          name: 'Booked Session',
          email: SAM,
          id: bookingId,
          time: order?.time,
          value: undefined,
          currency: undefined,
          properties: { Session: expect.any(String), Date: expect.stringMatching(/^2026-11-\d\d$/), Time: expect.stringMatching(/^\d\d:\d\d$/), StartsAt: expect.stringContaining('2026-11-'), Minutes: expect.any(Number), PartySize: 2, Type: 'Private' },
        },
      ])
      expect(named('Booked Event')).toEqual([])
    })
  })

  it('a public session and an event in one order: both bookings, with their London times', async () => {
    await scene('public-and-event', async (context) => {
      const { orderId } = await ordered(context, { booking: paidSeat([sam, alex]) })
      await ordered(context, place)
      await run()
      expect(named('Placed Order').map((event) => event.value)).toEqual([40, 40])
      expect(named('Booked Session')).toMatchObject([{ properties: { PartySize: 2, Type: 'Public' } }])
      const [booking] = await db.query<{ date: string; time: string }>("SELECT to_char(s.start_time, 'YYYY-MM-DD') AS date, to_char(s.start_time, 'HH24:MI') AS time FROM sessions s JOIN bookings b ON b.session_id = s.id JOIN order_line_items l ON l.booking_id = b.id WHERE l.order_id = $1", [orderId])
      expect(named('Booked Session')[0]?.properties).toMatchObject({ Date: booking?.date, Time: booking?.time })
      const [event] = await db.query<{ name: string; date: string; time: string }>("SELECT name, to_char(starts_at, 'YYYY-MM-DD') AS date, to_char(starts_at, 'HH24:MI') AS time FROM events WHERE id = $1", [ID.event])
      expect(named('Booked Event')).toMatchObject([{ properties: { Event: event?.name, Date: event?.date, Time: event?.time, PartySize: 1, Type: 'Public' } }])
    })
  })

  it('a discount comes off the order’s value; postage is no part of it; a place on a credit is worth nothing', async () => {
    await scene('discount', async (context) => {
      await ordered(context, { ...candle, promoCode: 'ALLTEN' })
      await db.query("UPDATE customers SET email = 'mo@paddockguests.co.uk', marketing_consent = true WHERE id = $1", [ID.member])
      await ordered(context, { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
      await run()
      expect(named('Placed Order').map((event) => [event.value, event.properties.DiscountValue])).toEqual([[18, 2], [0, undefined]])
    })
  })

  it('an order that only added to a booking says nothing of the booking again', async () => {
    await scene('added-to', async (context) => {
      const { bookingId } = await ordered(context, { booking: paidSeat() })
      await run()
      const added = (await context.call('addBookingGuest', { bookingId, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'card' } })) as { added?: boolean }
      expect(added, JSON.stringify(added)).toMatchObject({ added: true })
      minutesLater(5)
      await run()
      expect(named('Placed Order').map((event) => (event.properties.Items as { ProductID: string }[]).map((item) => item.ProductID))).toEqual([[expect.any(String)], ['addOn-towel']])
      expect(named('Booked Session')).toHaveLength(1)
    })
  })

  it('holds nothing about anybody: no name, address, birthday or order number', async () => {
    await scene('nothing-personal', async (context) => {
      const { orderId } = await ordered(context, { booking: paidSeat([sam, alex]), products: [soap] })
      await run()
      const told = JSON.stringify(klaviyo.events.map((event) => ({ ...event, email: '' })))
      const [order] = await db.query<{ order_number: string }>('SELECT order_number::text FROM orders WHERE id = $1', [orderId])
      for (const personal of ['Sam', 'Alex', 'paddockguests', '1990', String(order?.order_number)]) expect(told, personal).not.toContain(personal)
    })
  })
})

describe('whose orders, and how often', () => {
  it('each once, however many runs see it', async () => {
    await scene('once', async (context) => {
      await ordered(context, { products: [soap] })
      for (let n = 0; n < 3; n += 1) {
        await run()
        minutesLater(5)
      }
      expect(klaviyo.events.map((event) => event.name)).toEqual(['Placed Order', 'Ordered Product'])
      expect(klaviyo.calls.filter((call) => call === 'POST events')).toHaveLength(2)
      expect(await owed()).toMatchObject([{ kind: 'order', sent: true }])
    })
  })

  it('only a customer who wants news: not one who doesn’t, nor one who turned it off before it went', async () => {
    await scene('consent', async (context) => {
      await ordered(context, { products: [soap] })
      await ordered(context, { customerId: ID.member, products: [soap] })
      await db.query("UPDATE customers SET email = 'mo@paddockguests.co.uk' WHERE id = $1", [ID.member])
      klaviyo.next = [null, null, null, 'none']
      await run()
      expect(await owed()).toMatchObject([{ kind: 'order', sent: false }])
      await db.query('UPDATE customers SET marketing_consent = false WHERE id = $1', [ID.customer])
      minutesLater(10)
      await run()
      expect(klaviyo.events).toEqual([])
      expect(await owed()).toMatchObject([{ sent: false, skipped_reason: 'no_consent' }])
    })
  })

  it('not the club’s own tests: a staff address (whatever its capitals or its +tag), or a made-up one', async () => {
    await scene('staff-tests', async (context) => {
      await insert(db, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'Jo.Staff@paddockclub.co.uk' })
      for (const email of ['jo.staff@paddockclub.co.uk', 'jo.staff+test7@paddockclub.co.uk', 'sam@example.com']) {
        await db.query('UPDATE customers SET email = $1 WHERE id = $2', [email, ID.customer])
        await ordered(context, { products: [{ ...soap, quantity: 1 }] })
        expect(await run(), email).toMatchObject({ queued: 0 })
      }
      expect(klaviyo.events).toEqual([])
      await db.query("UPDATE customers SET email = 'jo.stafford@paddockclub.co.uk' WHERE id = $1", [ID.customer])
      expect(await run()).toMatchObject({ queued: 3 })
    })
  })

  it('not an order from before Klaviyo was set up, nor one older than 7 days, nor one not paid for', async () => {
    await scene('old-orders', async (context) => {
      await ordered(context, { products: [{ ...soap, quantity: 1 }] })
      await db.query('UPDATE klaviyo_settings SET events_from = now()')
      expect(await run()).toMatchObject({ queued: 0 })
      await db.query("UPDATE klaviyo_settings SET events_from = '2026-11-01'")
      await db.query("UPDATE orders SET payment_status = 'pending'")
      expect(await run()).toMatchObject({ queued: 0 })
      await db.query("UPDATE orders SET payment_status = 'paid'")
      minutesLater(7 * DAY + 60)
      expect(await run()).toMatchObject({ queued: 0 })
    })
  })

  it('a closed account’s order is let go', async () => {
    await scene('closed', async (context) => {
      await ordered(context, { products: [soap] })
      klaviyo.next = [null, null, null, 'none']
      await run()
      await db.query(CLOSE_ACCOUNT_SQL, [ID.customer])
      minutesLater(10)
      await run()
      expect(klaviyo.events).toEqual([])
      expect(await owed()).toMatchObject([{ skipped_reason: 'no_consent' }])
    })
  })

  it('a booking cancelled before it was told of is not told as a booking', async () => {
    await scene('cancelled', async (context) => {
      const { bookingId } = await ordered(context, { booking: paidSeat(), products: [soap] })
      await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [bookingId])
      await run()
      expect(named('Placed Order')).toHaveLength(1)
      expect(named('Booked Session')).toEqual([])
    })
  })
})

describe('Klaviyo away', () => {
  it('an order that stopped half way is sent again whole, and nothing is there twice', async () => {
    await scene('half-way', async (context) => {
      await ordered(context, { booking: paidSeat(), products: [soap] })
      klaviyo.next = [null, null, null, null, { status: 503 }]
      expect(await run()).toMatchObject({ sent: 0, failed: [{ what: 'order' }] })
      expect(klaviyo.events).toHaveLength(1)
      minutesLater(6)
      expect(await run()).toMatchObject({ sent: 1, failed: [] })
      expect(klaviyo.events.map((event) => event.name).sort()).toEqual(['Booked Session', 'Ordered Product', 'Ordered Product', 'Placed Order'])
    })
  })

  it('told to wait, it waits as long as it was told', async () => {
    await scene('told-to-wait', async (context) => {
      await ordered(context, { products: [soap] })
      klaviyo.next = [null, null, null, { status: 429, headers: { 'retry-after': '1200' } }]
      await run()
      minutesLater(15)
      klaviyo.calls = []
      await run()
      expect(klaviyo.calls).not.toContain('POST events')
      minutesLater(6)
      await run()
      expect(named('Placed Order')).toHaveLength(1)
    })
  })

  it('an order is given up after 7 days, or when Klaviyo will never take it', async () => {
    await scene('given-up', async (context) => {
      await ordered(context, { products: [soap] })
      klaviyo.next = [null, null, null, { status: 400 }]
      await run()
      expect(await owed()).toMatchObject([{ sent: false, given_up: true }])
      await ordered(context, candle)
      klaviyo.next = [null, null, 'none']
      await run()
      minutesLater(7 * DAY + 60)
      await run()
      expect(await owed()).toMatchObject([{ given_up: true }, { given_up: true }])
      expect(klaviyo.events).toEqual([])
    })
  })
})
