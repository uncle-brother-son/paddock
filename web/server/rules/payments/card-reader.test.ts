import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CancelOnReaderOutput, CancelReaderOrderOutput, FinaliseReaderOrderOutput, PlaceOrderOutput, ReaderProgressOutput, StartOnReaderOutput } from '@/contracts'
import { POST as settleRoute } from '@/app/api/v1/staff/bookings/[bookingId]/settle/route'
import { POST as finaliseFlowRoute } from '@/app/api/v1/staff/reader-flows/[pendingId]/finalise/route'
import { GET as readersRoute } from '@/app/api/v1/staff/terminal/readers/route'
import { POST as startRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/start/route'
import { GET as statusRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/status/route'
import { POST as cancelRoute } from '@/app/api/v1/staff/terminal/readers/[readerId]/cancel/route'
import { POST as setupIntentsRoute } from '@/app/api/v1/staff/terminal/setup-intents/route'
import type { Db } from '@/server/db'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { BOOKING_KINDS_ON } from '@/server/rules/testing/sweep/booking-presses'
import { orderInput, postOrder, postReaderStep, withCardMoves, withQuotedCardFigure } from '@/server/rules/testing/sweep/order-presses'
import { ID, lapsedSeat, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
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
      const { pendingId } = pending
      expect(await start({ pendingId })).toEqual({ started: true })
      expect(sent(stripe, START)).toEqual([{ method: START, params: { id: DESK, payment_intent: pending.paymentIntentId }, idempotencyKey: `${pendingId}:reader-process` }])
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

  it("the reader goes on to another payment: this one is cancelled for its screen, and cancelling it leaves the other alone", async () => {
    await atTheDesk(async (stripe) => {
      const first = await waitingOrder()
      const second = await waitingOrder(false, ID.member)
      await start({ orderId: first.orderId })
      await start({ orderId: second.orderId })
      expect(await status({ orderId: first.orderId })).toEqual({ state: 'cancelled' })
      expect(await stop({ orderId: first.orderId })).toEqual({ cancelled: true })
      expect(sent(stripe, CANCEL)).toEqual([])
      expect([stripe.readerDoing(DESK), await status({ orderId: second.orderId })]).toEqual([{ intent: second.intentId, status: 'in_progress' }, { state: 'waiting' }])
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
  async function waitingSave(): Promise<{ setupIntentId: string; customerId: string }> {
    const made = await withCardMoves(() => call<{ setupIntentId: string }>(setupIntentsRoute, 'POST', 'terminal/setup-intents', { customerId: ID.customer }))
    const setupIntentId = made.body.data?.setupIntentId
    if (!setupIntentId) throw new Error(JSON.stringify(made.body))
    return { setupIntentId, customerId: ID.customer }
  }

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

  it('cancelled before the card', async () => {
    await atTheDesk(async () => {
      const save = await waitingSave()
      await start(save)
      expect(await stop(save)).toEqual({ cancelled: true })
      expect(await status(save)).toEqual({ state: 'cancelled' })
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
      ]
      expect(answers.map((answer) => [answer.status, answer.body.error?.code])).toEqual(Array(4).fill([401, 'UNAUTHORISED']))
      expect(stripe.calls).toEqual([])
    })
  })
})
