import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CancelOnReaderOutput, CancelReaderOrderOutput, FinaliseReaderOrderOutput, PlaceOrderOutput, ReaderBusyOutput, ReaderProgressOutput, StartOnReaderOutput, StopReaderOutput } from '@/contracts'
import { POST as settleRoute } from '@/app/api/v1/staff/bookings/[bookingId]/settle/route'
import { POST as cancelFlowRoute } from '@/app/api/v1/staff/reader-flows/[pendingId]/cancel/route'
import { POST as finaliseFlowRoute } from '@/app/api/v1/staff/reader-flows/[pendingId]/finalise/route'
import { GET as readersRoute } from '@/app/api/v1/staff/terminal/readers/route'
import { POST as startRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/start/route'
import { GET as statusRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/status/route'
import { POST as cancelRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/cancel/route'
import { GET as busyRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/busy/route'
import { POST as stopRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/stop/route'
import { POST as setupIntentsRoute } from '@/app/api/v1/staff/terminal/setup-intents/route'
import type { Db } from '@/server/db'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { BOOKING_KINDS_ON } from '@/server/rules/testing/sweep/booking-presses'
import { orderInput, postOrder, postReaderStep, withCardMoves, withQuotedCardFigure } from '@/server/rules/testing/sweep/order-presses'
import { ID, lapsedSeat, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { reconcile, SCHEDULED_LIMITS } from '@/server/rules/orders/reconcile'
import { cancelOnReader, presentTestCard, READER_WORDS, startOnReader } from './card-reader'

// Brief W131: the card reader driven from the Worker, through the real routes, on PGlite with the live schema and the
// replay seed. FakeStripe's readers answer as Stripe's did in test mode on 20 Dec 2026 (briefs/W131-logs). Nothing here
// reaches the real Stripe.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const CLUB = 'tml_club'
const DESK = 'tmr_desk'
const START = 'terminal.readers.processPaymentIntent'
const CANCEL = 'terminal.readers.cancelAction'
const TAP = 'testHelpers.terminal.readers.presentPaymentMethod'
const SAVE_CANCEL = 'setupIntents.cancel'

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** A fresh seed with the club's reader on the desk. `device`: a real one leaves the tap to the test. */
async function atTheDesk(work: (stripe: FakeStripe, context: ScenarioContext) => Promise<void>, device = 'stripe_s700'): Promise<void> {
  vi.stubEnv('TERMINAL_LOCATION_ID', ` ${CLUB}\n`)
  await replay(
    environment,
    {
      name: 'w131 card reader',
      seed,
      async run(context) {
        replayStripe.current = context.stripe
        context.stripe.addReader(DESK, CLUB, { device_type: device })
        try {
          await work(context.stripe, context)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )
}

type Route = (request: Request, context?: { params?: Promise<Record<string, string>> }) => Promise<Response>
type Body<T> = { ok: boolean; data?: T; error?: { code: string; message: string } }
async function call<T>(route: Route, method: 'GET' | 'POST', path: string, body: Record<string, string>, params?: Record<string, string>, key: string = crypto.randomUUID(), signedIn = true) {
  const url = new URL(`https://worker.test/api/v1/staff/${path}`)
  if (method === 'GET') for (const [name, value] of Object.entries(body)) url.searchParams.set(name, value)
  const response = await route(
    new Request(url, {
      method,
      headers: { ...(signedIn ? { authorization: 'Bearer test-staff-api-key' } : {}), 'x-staff-email': REPLAY_USER.email, 'idempotency-key': key, 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }),
    params ? { params: Promise.resolve(params) } : undefined
  )
  return { status: response.status, body: (await response.json()) as Body<T> }
}
type Target = Record<string, string>
const start = async (target: Target, { readerId = DESK, key = crypto.randomUUID() as string } = {}) =>
  (await call<StartOnReaderOutput>(startRoute, 'POST', `terminal/readers/${readerId}/start`, target, { readerId }, key)).body.data
const status = async (target: Target, readerId = DESK) => (await call<ReaderProgressOutput>(statusRoute, 'GET', `terminal/readers/${readerId}/status`, target, { readerId })).body.data
const stop = async (target: Target, { readerId = DESK, key = crypto.randomUUID() as string } = {}) =>
  (await call<CancelOnReaderOutput>(cancelRoute, 'POST', `terminal/readers/${readerId}/cancel`, target, { readerId }, key)).body.data

/** Two soaps, £24, on the reader: the order pending and its intent made, as New Order leaves it. */
async function waitingOrder(saveCard = false, customerId: string = ID.customer): Promise<{ orderId: string; intentId: string }> {
  const answer = await postOrder(
    await withQuotedCardFigure(
      orderInput({ customerId, products: [{ productVariantId: ID.variant, quantity: 2, unitPrice: 12 }], payment: { method: 'reader', ...(saveCard ? { readerSaveCard: true } : {}) } })
    )
  )
  if (!answer.body.ok) throw new Error(answer.body.error.message)
  const pending = (answer.body.data as PlaceOrderOutput).pendingReaderPayment
  if (!pending) throw new Error('no pending reader payment')
  return { orderId: pending.orderId, intentId: pending.paymentIntentId }
}
/** A card save for the replay's customer, its setup intent made, as Save card on the reader leaves it. */
async function waitingSave(): Promise<{ setupIntentId: string; customerId: string }> {
  const made = await withCardMoves(() => call<{ setupIntentId: string }>(setupIntentsRoute, 'POST', 'terminal/setup-intents', { customerId: ID.customer }))
  const setupIntentId = made.body.data?.setupIntentId
  if (!setupIntentId) throw new Error(JSON.stringify(made.body))
  return { setupIntentId, customerId: ID.customer }
}
/** A lapsed seat being settled on the reader, £20: a booking change waiting for a card. */
async function waitingSettle(context: ScenarioContext): Promise<{ pendingId: string; intentId: string }> {
  vi.stubEnv('ORDER_SWITCH', BOOKING_KINDS_ON)
  const bookingId = await lapsedSeat(context.call, context.db)
  const settled = await settleRoute(
    new Request(`https://worker.test/api/v1/staff/bookings/${bookingId}/settle`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-staff-api-key', 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
      body: JSON.stringify({ payment: { method: 'reader' }, figures: { amountDue: 20, toCollect: 20 } }),
    }),
    { params: Promise.resolve({ bookingId }) }
  )
  const pending = ((await settled.json()) as Body<{ pendingReaderPayment: { pendingId: string; paymentIntentId: string } }>).data?.pendingReaderPayment
  if (!pending) throw new Error('no pending reader payment')
  return { pendingId: pending.pendingId, intentId: pending.paymentIntentId }
}
const finalise = async (orderId: string) => ((await postReaderStep('finalise', orderId)).body as unknown as { data: FinaliseReaderOrderOutput }).data
const cancelOrder = async (orderId: string) => ((await postReaderStep('cancel', orderId)).body as unknown as { data: CancelReaderOrderOutput }).data
const paymentStatus = async (orderId: string) => (await db.query<{ s: string }>('SELECT payment_status AS s FROM orders WHERE id = $1', [orderId]))[0]?.s
const sent = (stripe: FakeStripe, method: string) => stripe.calls.filter((made) => made.method === method)

describe('the list (Connect Reader)', () => {
  const list = () => call<{ readers: unknown[] }>(readersRoute, 'GET', 'terminal/readers', {})

  it("the readers at the club's location, on and off, by name (the serial number without one); another location's is left out", async () => {
    await atTheDesk(async (stripe) => {
      stripe.addReader('tmr_bar', CLUB, { label: '', status: 'offline' })
      stripe.addReader('tmr_unsaid', CLUB, { label: 'New', status: null })
      stripe.addReader('tmr_elsewhere', 'tml_other')
      expect((await list()).body.data).toEqual({
        readers: [
          { id: DESK, label: 'Front desk', status: 'online' },
          { id: 'tmr_bar', label: 'serial-tmr_bar', status: 'offline' },
          { id: 'tmr_unsaid', label: 'New', status: 'online' },
        ],
      })
      expect(sent(stripe, 'terminal.readers.list')[0]?.params).toEqual({ location: CLUB, limit: 100 })
    })
  })

  it.each([undefined, '', '  '])('TERMINAL_LOCATION_ID missing (%j): refused with words that name it, and Stripe asked nothing', async (value) => {
    await atTheDesk(async (stripe) => {
      vi.stubEnv('TERMINAL_LOCATION_ID', value)
      const answer = await list()
      expect([answer.status, answer.body.error]).toEqual([500, { code: 'INTERNAL', message: "The card reader isn't set up: TERMINAL_LOCATION_ID is missing from the Worker's settings." }])
      expect(stripe.calls).toEqual([])
    })
  })

  it("Stripe's failure in its own words", async () => {
    await atTheDesk(async (stripe) => {
      stripe.failNext('terminal.readers.list', { kind: 'error', error: fakeStripeErrors.server() })
      expect((await list()).body.error).toEqual({ code: 'INTERNAL', message: 'Failed to find the card readers: An error occurred with our API.' })
    })
  })
})

describe('a payment, from start to finish', () => {
  it("an order: the reader is asked for the order's own intent, waits for the real card, then the order is finalised as before", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      expect(await start({ orderId })).toEqual({ started: true })
      expect(sent(stripe, START)).toEqual([{ method: START, params: { id: DESK, payment_intent: intentId }, idempotencyKey: `${orderId}:reader-process` }])
      // A real reader on a test key: nobody's card is presented for them.
      expect(sent(stripe, TAP)).toEqual([])
      expect(await status({ orderId })).toEqual({ state: 'waiting' })
      stripe.tapReader(DESK)
      expect(await status({ orderId })).toEqual({ state: 'succeeded' })
      // The reader changed nothing here: the order is paid by finalise, which reads Stripe for itself.
      expect(await paymentStatus(orderId)).toBe('pending')
      expect(await finalise(orderId)).toMatchObject({ finalised: true })
      expect([await paymentStatus(orderId), stripe.netPence]).toEqual(['paid', 2400])
      // Asked again after it was recorded (a slow screen): still succeeded.
      expect(await status({ orderId })).toEqual({ state: 'succeeded' })
    })
  })

  it('the card saved with it only when the order says to', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder(true)
      await start({ orderId })
      expect(sent(stripe, START)[0]?.params).toEqual({ id: DESK, payment_intent: intentId, process_config: { allow_redisplay: 'always' } })
    })
  })

  it("a booking change (Settle): found by its pending record, keyed by it, and finalised by the flow's own route", async () => {
    await atTheDesk(async (stripe, context) => {
      const { pendingId, intentId } = await waitingSettle(context)
      expect(await start({ pendingId })).toEqual({ started: true })
      expect(sent(stripe, START)).toEqual([{ method: START, params: { id: DESK, payment_intent: intentId }, idempotencyKey: `${pendingId}:reader-process` }])
      stripe.tapReader(DESK)
      expect(await status({ pendingId })).toEqual({ state: 'succeeded' })
      expect((await call<{ finalised: boolean }>(finaliseFlowRoute, 'POST', `reader-flows/${pendingId}/finalise`, {}, { pendingId })).body.data).toMatchObject({ finalised: true })
      // Done with: a late press asks the reader for nothing.
      expect(await start({ pendingId })).toEqual({ started: false, reason: 'not_waiting', message: READER_WORDS.notWaiting })
      expect(sent(stripe, START)).toHaveLength(1)
    })
  })

  it('declined: the reason comes back, nothing is taken, and the order is cancelled as before', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.tapReader(DESK, { declined: 'Your card has insufficient funds.' })
      expect(await status({ orderId })).toEqual({ state: 'failed', message: 'The card was declined: Your card has insufficient funds.' })
      expect(await cancelOrder(orderId)).toMatchObject({ cancelled: true })
      expect(stripe.netPence).toBe(0)
      expect(await status({ orderId })).toEqual({ state: 'cancelled' })
    })
  })
})

describe('a press can never charge twice', () => {
  it('the same press again, another press, and two at once: one send to the reader, one charge', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      const key = crypto.randomUUID()
      expect(await start({ orderId }, { key })).toEqual({ started: true })
      expect(await start({ orderId }, { key })).toEqual({ started: true })
      expect(sent(stripe, START)).toHaveLength(1)
      // A new press: the Stripe key is the order's, so Stripe answers the first send again.
      expect(await start({ orderId })).toEqual({ started: true })
      expect(new Set(sent(stripe, START).map((made) => made.idempotencyKey))).toEqual(new Set([`${orderId}:reader-process`]))
      stripe.tapReader(DESK)
      // After the card has gone through, before finalise: nothing more to tap for.
      await start({ orderId })
      expect(stripe.readerDoing(DESK)).toEqual({ intent: intentId, status: 'succeeded' })
      await finalise(orderId)
      expect(await start({ orderId })).toEqual({ started: false, reason: 'not_waiting', message: READER_WORDS.notWaiting })
      expect(stripe.netPence).toBe(2400)
    })
  })

  it('an answer lost on the way: sent once more under the same key, and the reader is asking once', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      stripe.failNext(START, { kind: 'lost_response' })
      expect(await start({ orderId })).toEqual({ started: true })
      expect(sent(stripe, START).map((made) => made.idempotencyKey)).toEqual([`${orderId}:reader-process`, `${orderId}:reader-process`])
      expect(stripe.readerDoing(DESK)).toEqual({ intent: intentId, status: 'in_progress' })
    })
  })

  it('no answer twice: not started, and it says the reader may be asking', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      stripe.failNext(START, { kind: 'unreachable' })
      stripe.failNext(START, { kind: 'unreachable' })
      expect(await start({ orderId })).toEqual({ started: false, reason: 'no_answer', message: READER_WORDS.startNoAnswer })
      expect(sent(stripe, START)).toHaveLength(2)
    })
  })

  it('an order that was cancelled, or one there never was, is not sent', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await cancelOrder(orderId)
      for (const target of <Target[]>[{ orderId }, { orderId: crypto.randomUUID() }, { orderId: 'not-an-id' }, { pendingId: crypto.randomUUID() }]) {
        expect(await start(target)).toEqual({ started: false, reason: 'not_waiting', message: READER_WORDS.notWaiting })
      }
      expect(sent(stripe, START)).toEqual([])
    })
  })

  it('the request names one thing to collect: none, two, or a card save with no customer is refused', async () => {
    await atTheDesk(async (stripe) => {
      for (const target of [{}, { orderId: ID.customer, pendingId: ID.customer }, { setupIntentId: 'seti_1' }]) {
        expect((await call(startRoute, 'POST', `terminal/readers/${DESK}/start`, target as Target, { readerId: DESK })).status).toBe(400)
      }
      expect(stripe.calls).toEqual([])
    })
  })
})

describe('the right reader', () => {
  it("one at another location, or one Stripe doesn't know, is never asked for a card", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      stripe.addReader('tmr_elsewhere', 'tml_other', { device_type: 'stripe_s700' })
      for (const readerId of ['tmr_elsewhere', 'tmr_gone']) {
        expect(await start({ orderId }, { readerId })).toEqual({ started: false, reason: 'reader_not_here', message: READER_WORDS.notHere })
      }
      expect([sent(stripe, START), stripe.readerDoing('tmr_elsewhere')]).toEqual([[], null])
    })
  })

  it('the reader chosen is the one asked, not the other one at the club', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      stripe.addReader('tmr_bar', CLUB, { device_type: 'stripe_s700' })
      await start({ orderId }, { readerId: 'tmr_bar' })
      expect([stripe.readerDoing('tmr_bar'), stripe.readerDoing(DESK)]).toEqual([{ intent: intentId, status: 'in_progress' }, null])
    })
  })

  it('off: "check it\'s on"; busy with a card: "wait a moment"; each sent once', async () => {
    await atTheDesk(async (stripe) => {
      stripe.setReader(DESK, { status: 'offline' })
      expect(await start({ orderId: (await waitingOrder()).orderId })).toEqual({ started: false, reason: 'reader_unreachable', message: READER_WORDS.unreachable })
      stripe.setReader(DESK, { status: 'online', busy: true })
      expect(await start({ orderId: (await waitingOrder(false, ID.member)).orderId })).toEqual({ started: false, reason: 'reader_busy', message: READER_WORDS.busy })
      expect(sent(stripe, START)).toHaveLength(2)
    })
  })

  it("the reader is on another payment (two starts in the same instant): this one is cancelled for its screen, and cancelling it leaves the other alone", async () => {
    await atTheDesk(async (stripe) => {
      const first = await waitingOrder()
      const second = await waitingOrder(false, ID.member)
      await start({ orderId: first.orderId })
      // Stripe itself lets the second take the reader: what is left when neither start saw the other.
      await stripe.terminal.readers.processPaymentIntent(DESK, { payment_intent: second.intentId })
      expect(await status({ orderId: first.orderId })).toEqual({ state: 'cancelled' })
      expect(await stop({ orderId: first.orderId })).toEqual({ cancelled: true })
      expect(sent(stripe, CANCEL)).toEqual([])
      expect([stripe.readerDoing(DESK), await status({ orderId: second.orderId })]).toEqual([{ intent: second.intentId, status: 'in_progress' }, { state: 'waiting' }])
    })
  })
})

// W134 (WQ484): read from the reader's own state at Stripe, so it holds between two computers.
describe('one reader, two desks', () => {
  const refused = { started: false, reason: 'reader_busy', message: 'The card reader is busy with another payment.' }

  it('a start while the reader asks for another payment is refused, and the first goes on to be paid', async () => {
    await atTheDesk(async (stripe) => {
      const first = await waitingOrder()
      const second = await waitingOrder(false, ID.member)
      await start({ orderId: first.orderId })
      expect(await start({ orderId: second.orderId })).toEqual(refused)
      expect([sent(stripe, START).length, stripe.readerDoing(DESK)]).toEqual([1, { intent: first.intentId, status: 'in_progress' }])
      stripe.tapReader(DESK)
      expect(await finalise(first.orderId)).toMatchObject({ finalised: true })
      // The first is paid: the second can have the reader now.
      expect(await start({ orderId: second.orderId })).toEqual({ started: true })
    })
  })

  it('a card save and a payment refuse each other; the same one pressed again is not "another"', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      const { orderId } = await waitingOrder(false, ID.member)
      expect(await start(save)).toEqual({ started: true })
      expect(await start(save)).toEqual({ started: true })
      expect(await start({ orderId })).toEqual(refused)
      expect(await stop(save)).toEqual({ cancelled: true })
      expect(await start({ orderId })).toEqual({ started: true })
      expect(await start(await waitingSave())).toEqual(refused)
      expect(stripe.readerDoing(DESK)?.status).toBe('in_progress')
    })
  })

  it('declined, or asking for a payment that has ended: the reader is free', async () => {
    await atTheDesk(async (stripe) => {
      const declined = await waitingOrder()
      await start({ orderId: declined.orderId })
      stripe.tapReader(DESK, { declined: 'No.' })
      const ended = await waitingOrder(false, ID.member)
      expect(await start({ orderId: ended.orderId })).toEqual({ started: true })
      // Its order cancelled while the reader could not be told: the reader still says it is asking for it.
      await cancelOrder(ended.orderId)
      expect(stripe.readerDoing(DESK)).toEqual({ intent: ended.intentId, status: 'in_progress' })
      expect(await start(await waitingSave())).toEqual({ started: true })
    })
  })

  it("the other payment can't be read: still refused, and nothing is sent", async () => {
    await atTheDesk(async (stripe) => {
      const first = await waitingOrder()
      const second = await waitingOrder(false, ID.member)
      await start({ orderId: first.orderId })
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      expect(await start({ orderId: second.orderId })).toEqual(refused)
      expect(sent(stripe, START)).toHaveLength(1)
    })
  })

  it('a card save left waiting (its tab closed) keeps the reader for 15 minutes, and no longer; a payment is never passed over', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      const first = await waitingOrder()
      const second = await waitingOrder(false, ID.member)
      await start(save)
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now')
      clock.mockReturnValue(now + 14 * 60_000)
      expect(await startOnReader(db, stripe, { readerId: DESK, orderId: first.orderId }, { settingLocationId: CLUB })).toEqual(refused)
      clock.mockReturnValue(now + 16 * 60_000)
      expect(await startOnReader(db, stripe, { readerId: DESK, orderId: first.orderId }, { settingLocationId: CLUB })).toEqual({ started: true })
      clock.mockReturnValue(now + 24 * 60 * 60_000)
      expect(await startOnReader(db, stripe, { readerId: DESK, orderId: second.orderId }, { settingLocationId: CLUB })).toEqual(refused)
    })
  })
})

// W134 (WQ484): an order left waiting (the tab closed). reconcile's own tests are in orders/reconcile.test.ts.
describe('the 15-minute check stops the reader', () => {
  /** `location`: as the scheduled run passes its own; none: the Worker's environment, as staff's Resolve now. */
  const check = async (stripe: FakeStripe, location?: string | null) =>
    (await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: 'w134-check', orderSwitch: null, ...(location === undefined ? {} : { readerLocationId: location }), ...SCHEDULED_LIMITS })).items.filter((item) => item.kind === 'order' || item.kind === 'flow')
  const leftFor16Minutes = async (table: 'orders' | 'pending_reader_payments', id: string) => {
    await (table === 'orders'
      ? db.query("UPDATE orders SET reader_payment = jsonb_set(reader_payment, '{created_at}', to_jsonb(now() - interval '16 minutes')) WHERE id = $1", [id])
      : db.query("UPDATE pending_reader_payments SET created_at = now() - interval '16 minutes' WHERE id = $1", [id]))
  }

  it('the reader asking for the order it cancels stops; the payment is cancelled at Stripe and the order undone', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      expect(await check(stripe)).toEqual([])
      expect(stripe.readerDoing(DESK)).toEqual({ intent: intentId, status: 'in_progress' })
      await leftFor16Minutes('orders', orderId)
      vi.stubEnv('TERMINAL_LOCATION_ID', '')
      expect(await check(stripe, CLUB)).toEqual([{ kind: 'order', id: orderId, outcome: 'undone', detail: 'the reader payment was cancelled' }])
      expect([stripe.readerDoing(DESK), (await stripe.paymentIntents.retrieve(intentId)).status, await paymentStatus(orderId)]).toEqual([null, 'canceled', undefined])
      // Only the club's own readers are looked at.
      expect(JSON.stringify(sent(stripe, 'terminal.readers.list'))).toContain(`"location":"${CLUB}"`)
    })
  })

  it('a reader asking for another payment is left alone', async () => {
    await atTheDesk(async (stripe) => {
      const left = await waitingOrder()
      const other = await waitingOrder(false, ID.member)
      await start({ orderId: other.orderId })
      await leftFor16Minutes('orders', left.orderId)
      expect(await check(stripe)).toMatchObject([{ id: left.orderId, outcome: 'undone' }])
      expect([sent(stripe, CANCEL), stripe.readerDoing(DESK)]).toEqual([[], { intent: other.intentId, status: 'in_progress' }])
    })
  })

  it('the card went through before the tab closed: finalised, and the reader is not told anything', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.tapReader(DESK)
      await leftFor16Minutes('orders', orderId)
      expect(await check(stripe)).toMatchObject([{ id: orderId, outcome: 'finalised' }])
      expect([sent(stripe, CANCEL), await paymentStatus(orderId)]).toEqual([[], 'paid'])
    })
  })

  it.each([
    ['the reader is off', 'terminal.readers.cancelAction' as const],
    ["the readers can't be listed", 'terminal.readers.list' as const],
  ])('%s: the order is cancelled all the same', async (_, method) => {
    await atTheDesk(async (stripe) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      await leftFor16Minutes('orders', orderId)
      stripe.failNext(method, { kind: 'error', error: fakeStripeErrors.invalid('terminal_reader_offline', 'Off.') })
      expect(await check(stripe)).toMatchObject([{ id: orderId, outcome: 'undone' }])
      expect([(await stripe.paymentIntents.retrieve(intentId)).status, await paymentStatus(orderId)]).toEqual(['canceled', undefined])
    })
  })

  it('no location set: no reader is looked for, and the order is cancelled as before', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await leftFor16Minutes('orders', orderId)
      expect(await check(stripe, null)).toMatchObject([{ id: orderId, outcome: 'undone' }])
      expect(sent(stripe, 'terminal.readers.list')).toEqual([])
    })
  })

  it('a booking change left waiting (Settle): the reader stops, the payment is cancelled and the change undone', async () => {
    await atTheDesk(async (stripe, context) => {
      const { pendingId, intentId } = await waitingSettle(context)
      await start({ pendingId })
      await leftFor16Minutes('pending_reader_payments', pendingId)
      expect(await check(stripe)).toMatchObject([{ kind: 'flow', id: pendingId, outcome: 'undone' }])
      expect([stripe.readerDoing(DESK), (await stripe.paymentIntents.retrieve(intentId)).status]).toEqual([null, 'canceled'])
    })
  })
})

describe('Stop the reader (W135)', () => {
  const READ = 'terminal.readers.retrieve'
  const press = async (readerId = DESK, key: string = crypto.randomUUID()) => (await call<StopReaderOutput>(stopRoute, 'POST', `terminal/readers/${readerId}/stop`, {}, { readerId }, key)).body.data
  const busy = async (readerId = DESK) => (await call<ReaderBusyOutput>(busyRoute, 'GET', `terminal/readers/${readerId}/busy`, {}, { readerId })).body.data?.busy
  const intentStatus = async (stripe: FakeStripe, intentId: string) => (await stripe.paymentIntents.retrieve(intentId)).status
  const flowStatus = async (pendingId: string) => (await db.query<{ status: string }>('SELECT status FROM pending_reader_payments WHERE id = $1', [pendingId]))[0]?.status
  const offline = { kind: 'error' as const, error: fakeStripeErrors.invalid('terminal_reader_offline', 'Off.') }

  it("an order left by a closed tab: the reader stops, the payment is cancelled, and the order goes by its own cancel, under the person's name", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      expect(await busy()).toBe(true)
      const key = crypto.randomUUID()
      expect(await press(DESK, key)).toEqual({ stopped: true })
      expect([stripe.readerDoing(DESK), await intentStatus(stripe, intentId), await paymentStatus(orderId), stripe.netPence]).toEqual([null, 'canceled', undefined, 0])
      expect(sent(stripe, CANCEL).map((made) => made.idempotencyKey)).toEqual([`${orderId}:reader-cancel.${key}`])
      const [audit] = await db.query<{ actor_type: string }>("SELECT actor_type FROM audit_log WHERE entity_id = $1 AND action <> 'order.create' ORDER BY at DESC, ctid DESC LIMIT 1", [orderId])
      expect(audit?.actor_type).toBe('staff')
      expect(await busy()).toBe(false)
      // The same press again: its first answer, and the reader isn't told twice.
      expect(await press(DESK, key)).toEqual({ stopped: true })
      expect(sent(stripe, CANCEL)).toHaveLength(1)
      // Free for the next customer.
      expect(await start({ orderId: (await waitingOrder(false, ID.member)).orderId })).toEqual({ started: true })
    })
  })

  it('a booking change (Settle): the reader stops and the change is undone', async () => {
    await atTheDesk(async (stripe, context) => {
      const { pendingId, intentId } = await waitingSettle(context)
      await start({ pendingId })
      expect(await press()).toEqual({ stopped: true })
      expect([stripe.readerDoing(DESK), await intentStatus(stripe, intentId), await flowStatus(pendingId)]).toEqual([null, 'canceled', 'cancelled'])
    })
  })

  it('a card save, however long ago it was left: the reader stops and the card save is cancelled', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      const real = stripe.setupIntents.retrieve.bind(stripe.setupIntents)
      vi.spyOn(stripe.setupIntents, 'retrieve').mockImplementation(async (...args) => ({ ...(await real(...args)), created: Math.floor(Date.now() / 1000) - 60 * 60 }))
      expect(await busy()).toBe(true)
      expect(await press()).toEqual({ stopped: true })
      expect([stripe.readerDoing(DESK), stripe.setupIntentState(save.setupIntentId)?.status, await busy()]).toEqual([null, 'canceled', false])
    })
  })

  it.each([
    ['the payment is through, the reader not yet saying so', true],
    ['the reader has finished with it', false],
  ])('already paid (%s): too late, and the order is left for its own finalise', async (_, readerStillSaysWaiting) => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      if (readerStillSaysWaiting) stripe.completeReaderPayment(intentId)
      else stripe.tapReader(DESK)
      expect(await busy()).toBe(false)
      expect(await press()).toEqual({ stopped: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect([sent(stripe, CANCEL), await paymentStatus(orderId)]).toEqual([[], 'pending'])
      expect(await finalise(orderId)).toMatchObject({ finalised: true })
      expect(stripe.netPence).toBe(2400)
    })
  })

  it('the card goes through once the reader has stopped answering for it: the sale is finished, never undone', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      // The reader is off to Stripe, and its payment lands just before the order's own cancel.
      stripe.failNext(CANCEL, offline)
      const real = stripe.paymentIntents.cancel.bind(stripe.paymentIntents)
      vi.spyOn(stripe.paymentIntents, 'cancel').mockImplementation(async (...args) => {
        stripe.completeReaderPayment(intentId)
        return real(...args)
      })
      expect(await press()).toEqual({ stopped: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect([await paymentStatus(orderId), stripe.netPence]).toEqual(['paid', 2400])
    })
  })

  it('a card is being read: too late, and neither the payment nor the order is cancelled', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      stripe.setReader(DESK, { busy: true })
      expect(await press()).toEqual({ stopped: false, reason: 'too_late', message: READER_WORDS.tooLate })
      expect([await intentStatus(stripe, intentId), await paymentStatus(orderId)]).toEqual(['requires_payment_method', 'pending'])
    })
  })

  it.each([
    ['refused', CANCEL, { kind: 'error' as const, error: fakeStripeErrors.invalid('terminal_reader_invalid_location_for_activation', 'No.') }, READER_WORDS.cancelRefused('No.')],
    ['no_answer', CANCEL, { kind: 'unreachable' as const }, READER_WORDS.stopNoAnswer],
    ['no_answer', READ, { kind: 'unreachable' as const }, READER_WORDS.stopNoAnswer],
  ] as const)('Stripe says no, or nothing (%s, %s): never "stopped", and nothing is cancelled', async (reason, method, fault, message) => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      stripe.failNext(method, fault)
      expect(await press()).toEqual({ stopped: false, reason, message })
      expect([await intentStatus(stripe, intentId), await paymentStatus(orderId)]).toEqual(['requires_payment_method', 'pending'])
    })
  })

  it("a card save that can't be read: no answer, and the reader isn't told to stop", async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      stripe.failNext('setupIntents.retrieve', { kind: 'unreachable' })
      expect(await press()).toEqual({ stopped: false, reason: 'no_answer', message: READER_WORDS.stopNoAnswer })
      expect(sent(stripe, CANCEL)).toEqual([])
    })
  })

  it('the reader is off: the order is cancelled all the same, and it says the reader was not told', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      stripe.setReader(DESK, { status: 'offline' })
      expect(await press()).toEqual({ stopped: false, reason: 'reader_unreachable', message: READER_WORDS.stopUnreachable })
      expect([await intentStatus(stripe, intentId), await paymentStatus(orderId), await busy()]).toEqual(['canceled', undefined, false])
    })
  })

  it("the order's own cancel gets no answer from Stripe: not \"stopped\", in that cancel's words, and the order waits for the 15-minute check", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      const down = vi.spyOn(stripe.paymentIntents, 'cancel').mockRejectedValue(fakeStripeErrors.server())
      const answer = await press()
      expect(answer).toMatchObject({ stopped: false, reason: 'not_undone', message: expect.any(String) })
      expect([stripe.readerDoing(DESK), await paymentStatus(orderId)]).toEqual([null, 'pending'])
      down.mockRestore()
      expect(await cancelOrder(orderId)).toMatchObject({ cancelled: true })
    })
  })

  it('only the order on the reader is cancelled; another still waiting is left alone', async () => {
    await atTheDesk(async () => {
      const other = await waitingOrder()
      const onReader = await waitingOrder(false, ID.member)
      await start({ orderId: onReader.orderId })
      await press()
      expect([await paymentStatus(onReader.orderId), await paymentStatus(other.orderId)]).toEqual([undefined, 'pending'])
    })
  })

  it('a payment with no order here: the reader still stops', async () => {
    await atTheDesk(async (stripe) => {
      const intent = await stripe.paymentIntents.create({ amount: 500, currency: 'gbp', payment_method_types: ['card_present'] })
      await stripe.terminal.readers.processPaymentIntent(DESK, { payment_intent: intent.id })
      expect(await press()).toEqual({ stopped: true })
      expect(stripe.readerDoing(DESK)).toBeNull()
    })
  })

  it('nothing on the reader, or a payment that has ended: not busy; pressed all the same, nothing goes wrong', async () => {
    await atTheDesk(async (stripe) => {
      expect([await busy(), await press()]).toEqual([false, { stopped: true }])
      const { orderId } = await waitingOrder()
      await start({ orderId })
      await cancelOrder(orderId)
      // The payment is cancelled; the reader still asks for it.
      expect([stripe.readerDoing(DESK)?.status, await busy()]).toEqual(['in_progress', false])
      expect(await press()).toEqual({ stopped: true })
      expect(stripe.readerDoing(DESK)).toBeNull()
    })
  })

  it("declined: not busy; a payment that can't be read: busy", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      expect(await busy()).toBe(true)
      stripe.tapReader(DESK, { declined: 'No.' })
      expect(await busy()).toBe(false)
    })
  })

  it("a reader at another location, or one Stripe doesn't know: never stopped, never busy", async () => {
    await atTheDesk(async (stripe) => {
      stripe.addReader('tmr_elsewhere', 'tml_other', { device_type: 'stripe_s700' })
      const { orderId, intentId } = await waitingOrder()
      await stripe.terminal.readers.processPaymentIntent('tmr_elsewhere', { payment_intent: intentId })
      for (const readerId of ['tmr_elsewhere', 'tmr_gone']) {
        expect([await press(readerId), await busy(readerId)]).toEqual([{ stopped: false, reason: 'reader_not_here', message: READER_WORDS.notHere }, false])
      }
      expect([sent(stripe, CANCEL), stripe.readerDoing('tmr_elsewhere')?.status, await paymentStatus(orderId)]).toEqual([[], 'in_progress', 'pending'])
    })
  })

  it("no location set: said as the missing setting it is, not as Stripe's silence", async () => {
    await atTheDesk(async (stripe) => {
      vi.stubEnv('TERMINAL_LOCATION_ID', '')
      const answer = await call(stopRoute, 'POST', `terminal/readers/${DESK}/stop`, {}, { readerId: DESK })
      expect([answer.status, answer.body.error?.code]).toEqual([500, 'INTERNAL'])
      expect(stripe.calls).toEqual([])
    })
  })
})

describe('cancel says what really happened', () => {
  it('before the card: the reader stops asking, under the press\'s key, and the order is still there for its own cancel', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      expect(await stop({ orderId }, { key: 'press-0123456789abcdef' })).toEqual({ cancelled: true })
      expect(sent(stripe, CANCEL)).toEqual([{ method: CANCEL, params: { id: DESK }, idempotencyKey: `${orderId}:reader-cancel.press-0123456789abcdef` }])
      expect([stripe.readerDoing(DESK), await status({ orderId }), await paymentStatus(orderId)]).toEqual([null, { state: 'cancelled' }, 'pending'])
    })
  })

  it('while the card is being processed: Stripe refuses, and it says so; pressed again once that is over, it is asked again', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.setReader(DESK, { busy: true })
      expect(await stop({ orderId })).toEqual({ cancelled: false, reason: 'too_late', message: READER_WORDS.tooLate })
      expect(await status({ orderId })).toEqual({ state: 'waiting' })
      stripe.setReader(DESK, { busy: false })
      expect(await stop({ orderId })).toEqual({ cancelled: true })
    })
  })

  // W134 (WQ484): what a card save's cancel does here, an order's own cancel does for its payment.
  it("the order's cancel, after it, cancels the payment at Stripe, so a reader that missed the cancel can't take the card", async () => {
    await atTheDesk(async (stripe, context) => {
      const atStripe = async (intentId: string) => (await stripe.paymentIntents.retrieve(intentId)).status
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      await stop({ orderId })
      expect(await atStripe(intentId)).toBe('requires_payment_method')
      expect(await cancelOrder(orderId)).toMatchObject({ cancelled: true })
      expect(await atStripe(intentId)).toBe('canceled')
      const settling = await waitingSettle(context)
      await start({ pendingId: settling.pendingId })
      await stop({ pendingId: settling.pendingId })
      const cancelled = await call<{ cancelled: boolean }>(cancelFlowRoute, 'POST', `reader-flows/${settling.pendingId}/cancel`, {}, { pendingId: settling.pendingId })
      expect([cancelled.body.data?.cancelled, await atStripe(settling.intentId)]).toEqual([true, 'canceled'])
    })
  })

  it('after the card has gone through: too late, and Stripe is not even asked', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.tapReader(DESK)
      expect(await stop({ orderId })).toEqual({ cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect(sent(stripe, CANCEL)).toEqual([])
      expect(await finalise(orderId)).toMatchObject({ finalised: true })
    })
  })

  it('the payment is through but the reader still says it is waiting: too late, and the reader is left alone', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      stripe.completeReaderPayment(intentId)
      expect(stripe.readerDoing(DESK)).toEqual({ intent: intentId, status: 'in_progress' })
      expect(await stop({ orderId })).toEqual({ cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect(sent(stripe, CANCEL)).toEqual([])
    })
  })

  it('the card goes through as Stripe accepts the cancel: the payment, read after it, has the last word', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId, intentId } = await waitingOrder()
      await start({ orderId })
      const real = stripe.terminal.readers.cancelAction.bind(stripe.terminal.readers)
      vi.spyOn(stripe.terminal.readers, 'cancelAction').mockImplementation(async (...args) => {
        stripe.completeReaderPayment(intentId)
        return real(...args)
      })
      expect(await stop({ orderId })).toEqual({ cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
    })
  })

  it.each([
    ['refused', { kind: 'error' as const, error: fakeStripeErrors.invalid('terminal_reader_invalid_location_for_activation', 'No.') }, READER_WORDS.cancelRefused('No.')],
    ['reader_unreachable', { kind: 'error' as const, error: fakeStripeErrors.invalid('terminal_reader_offline', 'Off.') }, READER_WORDS.cancelUnreachable],
    ['no_answer', { kind: 'unreachable' as const }, READER_WORDS.cancelNoAnswer],
  ])('Stripe says no, or nothing (%s): never "cancelled"', async (reason, fault, message) => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      stripe.failNext(CANCEL, fault)
      expect(await stop({ orderId })).toEqual({ cancelled: false, reason, message })
    })
  })

  it("the reads around it fail: never \"cancelled\" either", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      await start({ orderId })
      const unclear = { cancelled: false, reason: 'no_answer', message: READER_WORDS.cancelNoAnswer }
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      expect(await stop({ orderId })).toEqual(unclear)
      expect(sent(stripe, CANCEL)).toEqual([])
      stripe.failNext('paymentIntents.retrieve', { kind: 'none' })
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      expect(await stop({ orderId })).toEqual(unclear)
      expect(sent(stripe, CANCEL)).toHaveLength(1)
    })
  })
})

describe('a card save', () => {
  it('the setup intent on the reader, kept for charging again; succeeded once the card is on it', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      expect(await start(save)).toEqual({ started: true })
      expect(sent(stripe, 'terminal.readers.processSetupIntent')).toEqual([
        { method: 'terminal.readers.processSetupIntent', params: { id: DESK, setup_intent: save.setupIntentId, allow_redisplay: 'always' }, idempotencyKey: `${save.setupIntentId}:reader-process` },
      ])
      expect(await status(save)).toEqual({ state: 'waiting' })
      stripe.tapReader(DESK, { generatedCard: 'pm_generated' })
      expect(await status(save)).toEqual({ state: 'succeeded' })
      expect(stripe.netPence).toBe(0)
    })
  })

  it("another customer's setup intent is never put on the reader", async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      for (const customerId of [ID.member, 'not-an-id']) {
        expect(await start({ ...save, customerId })).toEqual({ started: false, reason: 'other_customer', message: READER_WORDS.otherCustomer })
      }
      expect(sent(stripe, 'terminal.readers.processSetupIntent')).toEqual([])
    })
  })

  it('cancelled before the card: the reader stops, and the card save is cancelled at Stripe too (W134)', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      expect(await stop(save)).toEqual({ cancelled: true })
      expect(stripe.setupIntentState(save.setupIntentId)?.status).toBe('canceled')
      expect(await status(save)).toEqual({ state: 'cancelled' })
      // Pressed again: still cancelled, and nothing more is sent.
      expect(await stop(save)).toEqual({ cancelled: true })
      expect([sent(stripe, CANCEL).length, sent(stripe, SAVE_CANCEL).length]).toEqual([1, 1])
    })
  })

  it("the reader is off: it couldn't be told to stop, as before, but the card save is cancelled, so a tap later saves nothing", async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      stripe.setReader(DESK, { status: 'offline' })
      expect(await stop(save)).toEqual({ cancelled: false, reason: 'reader_unreachable', message: READER_WORDS.cancelUnreachable })
      expect([stripe.setupIntentState(save.setupIntentId)?.status, stripe.readerDoing(DESK)?.status]).toEqual(['canceled', 'in_progress'])
      expect(await status(save)).toEqual({ state: 'cancelled' })
    })
  })

  it('already saved: too late, and Stripe is asked to cancel nothing', async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      stripe.tapReader(DESK, { generatedCard: 'pm_generated' })
      expect(await stop(save)).toEqual({ cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect([sent(stripe, CANCEL), sent(stripe, SAVE_CANCEL), stripe.setupIntentState(save.setupIntentId)?.status]).toEqual([[], [], 'succeeded'])
    })
  })

  it('the card is being read, or goes through as the reader stops: too late, and the card save is left as it is', async () => {
    await atTheDesk(async (stripe) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const save = await waitingSave()
      await start(save)
      stripe.setReader(DESK, { busy: true })
      expect(await stop(save)).toEqual({ cancelled: false, reason: 'too_late', message: READER_WORDS.tooLate })
      expect(sent(stripe, SAVE_CANCEL)).toEqual([])
      stripe.setReader(DESK, { busy: false })
      const real = stripe.terminal.readers.cancelAction.bind(stripe.terminal.readers)
      vi.spyOn(stripe.terminal.readers, 'cancelAction').mockImplementation(async (...args) => {
        stripe.completeReaderSetup(save.setupIntentId, { generatedCard: 'pm_generated' })
        return real(...args)
      })
      expect(await stop(save)).toEqual({ cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken })
      expect(stripe.setupIntentState(save.setupIntentId)?.status).toBe('succeeded')
    })
  })

  it.each([
    ['refused', { kind: 'error' as const, error: fakeStripeErrors.invalid('terminal_reader_invalid_location_for_activation', 'No.') }],
    ['no_answer', { kind: 'unreachable' as const }],
  ])("the reader's cancel gets no clear yes (%s): the card save isn't cancelled behind it", async (reason, fault) => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      await start(save)
      stripe.failNext(CANCEL, fault)
      expect(await stop(save)).toMatchObject({ cancelled: false, reason })
      expect(stripe.setupIntentState(save.setupIntentId)?.status).toBe('requires_payment_method')
    })
  })

  it("only a reader's card save, and only its own customer's, is ever cancelled", async () => {
    await atTheDesk(async (stripe) => {
      const save = await waitingSave()
      for (const customerId of [ID.member, 'not-an-id']) await stop({ ...save, customerId })
      const online = await stripe.setupIntents.create({ customer: (await stripe.setupIntents.retrieve(save.setupIntentId)).customer as string, payment_method_types: ['card'] })
      await stop({ setupIntentId: online.id, customerId: ID.customer })
      expect(sent(stripe, SAVE_CANCEL)).toEqual([])
    })
  })
})

describe("Stripe's test card", () => {
  it('a test key and a simulated reader: the card is presented, so the whole flow runs', async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      expect(await start({ orderId })).toEqual({ started: true })
      expect(sent(stripe, TAP).map((made) => made.params)).toEqual([{ id: DESK, type: 'card_present', card_present: { number: '4242424242424242' } }])
      expect(await status({ orderId })).toEqual({ state: 'succeeded' })
    }, 'simulated_stripe_s700')
  })

  it('never on a live key, nor on one that doesn\'t say, whatever the reader calls itself', async () => {
    await atTheDesk(async (stripe) => {
      const simulated = await stripe.terminal.readers.retrieve(DESK)
      if ('deleted' in simulated && simulated.deleted) throw new Error('no reader')
      const looksSimulated = simulated as Parameters<typeof presentTestCard>[1]
      for (const livemode of [true, null]) {
        stripe.keyLivemode = livemode
        expect(await presentTestCard(stripe, looksSimulated, '4242424242424242')).toBe(false)
      }
      stripe.keyLivemode = false
      expect(await presentTestCard(stripe, { ...looksSimulated, livemode: true }, '4242424242424242')).toBe(false)
      expect(sent(stripe, TAP)).toEqual([])
    }, 'simulated_stripe_s700')
  })

  it('a live payment through the route waits for the customer\'s own card', async () => {
    await atTheDesk(async (stripe) => {
      stripe.keyLivemode = true
      stripe.addReader(DESK, CLUB, { device_type: 'simulated_stripe_s700' })
      const { orderId } = await waitingOrder()
      expect(await start({ orderId })).toEqual({ started: true })
      expect([sent(stripe, TAP), await status({ orderId })]).toEqual([[], { state: 'waiting' }])
    })
  })

  it('a test tap that fails leaves the reader waiting: the start still stands', async () => {
    await atTheDesk(async (stripe) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { orderId } = await waitingOrder()
      stripe.failNext(TAP, { kind: 'error', error: fakeStripeErrors.server() })
      expect(await start({ orderId })).toEqual({ started: true })
      expect(await status({ orderId })).toEqual({ state: 'waiting' })
    }, 'simulated_stripe_s700')
  })
})

describe('time, and who may', () => {
  it("out of time before the reader is asked: not started, nothing sent; a cancel out of time is never \"cancelled\"", async () => {
    await atTheDesk(async (stripe) => {
      const { orderId } = await waitingOrder()
      const late = { deadline: 0, now: () => 60_000 }
      expect(await startOnReader(db, stripe, { readerId: DESK, orderId }, { settingLocationId: CLUB, timing: late })).toMatchObject({ started: false, reason: 'refused' })
      expect(sent(stripe, START)).toEqual([])
      expect(await cancelOnReader(db, stripe, { readerId: DESK, orderId }, 'press-0123456789abcdef', late)).toMatchObject({ cancelled: false, reason: 'no_answer' })
    })
  })

  it('every route needs the staff key', async () => {
    await atTheDesk(async (stripe) => {
      const params = { readerId: DESK }
      const target = { orderId: ID.customer }
      const answers = [
        await call(readersRoute, 'GET', 'terminal/readers', {}, undefined, undefined, false),
        await call(startRoute, 'POST', `terminal/readers/${DESK}/start`, target, params, undefined, false),
        await call(statusRoute, 'GET', `terminal/readers/${DESK}/status`, target, params, undefined, false),
        await call(cancelRoute, 'POST', `terminal/readers/${DESK}/cancel`, target, params, undefined, false),
        await call(busyRoute, 'GET', `terminal/readers/${DESK}/busy`, {}, params, undefined, false),
        await call(stopRoute, 'POST', `terminal/readers/${DESK}/stop`, {}, params, undefined, false),
      ]
      expect(answers.map((answer) => [answer.status, answer.body.error?.code])).toEqual(Array(6).fill([401, 'UNAUTHORISED']))
      expect(stripe.calls).toEqual([])
    })
  })
})
