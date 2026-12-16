import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { dispatchStripeEvent, type RpcClient } from '@/app/api/stripe/webhook/dispatch'
import { POST as webhookRoute } from '@/app/api/stripe/webhook/route'
import { POST as finishRoute } from '@/app/api/v1/customer/booking-payments/[pendingId]/finish/route'
import type { BookingPaymentRefusal, FinishBookingPaymentOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { BOOKING_PAYMENT_WORDS } from '@/server/rules/customer/booking-payment-words'
import { CUSTOMER_CANCEL_WORDS } from '@/server/rules/customer/cancel-words'
import { cancelCustomerBooking, quoteCustomerBookingCancel } from '@/server/rules/customer/cancels'
import { closeStuckItem } from '@/server/rules/orders/close-stuck'
import { finaliseFlowInTransaction, readFlow, undoFlowInTransaction } from '@/server/rules/orders/reader-flow'
import { reconcile } from '@/server/rules/orders/reconcile'
import { STUCK_WORDS, stuckList } from '@/server/rules/orders/stuck-list'
import { NOT_THE_DESK_ORDERS_OWN } from '@/server/rules/testing/desk-order-emails'
import { bea, ID, lapsedSeat, memberCredit, publicOnCard, seed, timetableMade, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { finishOnTheReader, postFlowStep, type Pending } from '@/server/rules/testing/sweep/flow-presses'
import { replay, startReplay, type ReplayEnvironment, type Scenario, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { addGuestToBooking } from './add-guest'
import { getBookingDetail } from './admin'
import { READER_PAYMENT_OPEN_MESSAGE, WEBSITE_PAYMENT_OPEN_MESSAGE } from './failure-messages'
import { lapseSweep } from './lapse-sweep'
import { moveBooking, quoteMove } from './move'
import { settleBooking } from './settle'
import { finishWebsiteFlow, type WebsiteFlowPayment } from './website-flow'

// Brief W92k: a customer pays in the browser for a change to a booking they already have. The three changes (Settle, Move,
// Add Guest) are pressed as W92l to W92n's routes will press them: the rules themselves, the customer as the actor, the
// figures the page showed, ORDER_SWITCH as the route read it. The finish goes through its own route, signed in, as the
// page calls it; Stripe's notice through the webhook's dispatch; the rest through reconcile. On the replay's seed and live
// schema (its clock: 10 Nov 2026 09:00), Stripe the fake, which the customer "confirms" a payment on as Stripe.js does.
//
// Sam: £30 store credit, a saved Visa 4242. Mo: a membership, its session credit, a saved card 4444. The races (the
// route and the webhook at once, a finish against a reconcile) are in website-flow-postgres.test.ts: PGlite is one
// connection, so here they can only follow one another.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

const SAM = '33000000-0000-4000-8000-00000000e201'
const MO = '33000000-0000-4000-8000-00000000e202'
/** The two kinds a customer's change needs (L-A2): its own, and the desk's for the same changes. */
const ON = 'website_flows,booking_changes'
const SYSTEM = { type: 'system' as const, id: null }

let environment: ReplayEnvironment

beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  holder.db = environment.database.db
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'); SET ROLE paddock_worker;`)
})
afterAll(() => environment.stop())

const signedInSeed: Scenario['seed'] = async (db, stripe) => {
  await seed(db, stripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  // W92lmn: a customer moves only to a session the website can sell, and it sells none until the timetable has been made.
  await timetableMade(db)
}

/** Runs `steps` after the seed, with the desk's own presses (a booking made first, say) through the Worker. */
const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) => replay(environment, { name, seed: signedInSeed, run: steps }, workerSide())

/** How W92l to W92n's routes give a signed-in customer's press to a rule. */
const asCustomer = (id: string, stripe: FakeStripe, extras: { payWith?: 'card' | 'saved_card'; switchValue?: string } = {}) => ({
  actor: { type: 'customer' as const, id },
  requestId: 'w92k-press',
  switchValue: ON,
  stripe: () => stripe,
  ...extras,
})
type PressExtras = NonNullable<Parameters<typeof asCustomer>[2]>

interface Change {
  flow: 'settle' | 'move' | 'add_guest'
  /** Whose booking it is: their record, their sign-in, their Stripe customer and saved card. */
  customer: string
  auth: string
  stripeCustomer: string
  savedCard: string
  /** What is left for the card, in pounds. */
  toPay: number
  /** The change's own audit row. */
  action: string
  /** What the payment is called in Stripe. */
  inStripe(bookingId: string): string
  /** The booking, before anyone changes it. */
  prepare(context: ScenarioContext): Promise<string>
  /** The customer's press, paying in the browser. */
  press(context: ScenarioContext, bookingId: string, extras?: PressExtras): Promise<WebsiteFlowPayment | undefined>
}

const samsTwoSeats = async ({ call }: ScenarioContext): Promise<string> => ((await call('createOrder', { customerId: ID.customer, ...publicOnCard })) as { bookingId: string }).bookingId

/** Mo's lapsed £20 seat, £5 of it from store credit. */
const SETTLE: Change = {
  flow: 'settle',
  customer: ID.member,
  auth: MO,
  stripeCustomer: 'cus_member',
  savedCard: 'pm_member',
  toPay: 15,
  action: 'booking.settle',
  // W92lmn2: their own words, never the desk's "Payment to settle lapsed-membership booking".
  inStripe: (bookingId) => `Payment for booking (${bookingId})`,
  async prepare({ call, db }) {
    await db.query('UPDATE customers SET store_credit_balance = 10 WHERE id = $1', [ID.member])
    return lapsedSeat(call, db)
  },
  async press({ db, stripe }, bookingId, extras) {
    const input = { payment: { method: 'website', storeCredit: { amount: 5 } }, figures: { amountDue: 20, toCollect: 15 } }
    return (await settleBooking(db, bookingId, input, asCustomer(ID.member, stripe, extras))).websitePayment
  },
}

/** Sam's two £20 seats moved to the £25.50 Peak session: £11. */
const MOVE: Change = {
  flow: 'move',
  customer: ID.customer,
  auth: SAM,
  stripeCustomer: 'cus_seed',
  savedCard: 'pm_seed',
  toPay: 11,
  action: 'booking.move',
  inStripe: (bookingId) => `Booking moved to a differently priced session (${bookingId})`,
  prepare: samsTwoSeats,
  async press({ db, stripe }, bookingId, extras) {
    const input = { newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website' }, figures: { amountDue: 11, toCollect: 11 } }
    return (await moveBooking(db, bookingId, input, { ...asCustomer(ID.customer, stripe, extras), canIssueRefunds: false })).websitePayment
  },
}

/** Bea added to Sam's booking at £20, with a £5 towel. */
const ADD_GUEST: Change = {
  flow: 'add_guest',
  customer: ID.customer,
  auth: SAM,
  stripeCustomer: 'cus_seed',
  savedCard: 'pm_seed',
  toPay: 25,
  action: 'booking.guest_add',
  inStripe: (bookingId) => `Guest and add-ons added to booking ${bookingId}`,
  prepare: samsTwoSeats,
  async press({ db, stripe }, bookingId, extras) {
    const input = { ...bea, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'website' }, figures: { amountDue: 25, toCollect: 25 } }
    return (await addGuestToBooking(db, bookingId, input, { ...asCustomer(ID.customer, stripe, extras), canManagePricing: false })).websitePayment
  },
}
const CHANGES = [SETTLE, MOVE, ADD_GUEST]

interface Started extends WebsiteFlowPayment {
  bookingId: string
  before: unknown
  /** Pence taken on cards before the press (the booking's own payment, at the desk). */
  taken: number
}

/** The change pressed, held and waiting for the browser, with everything as it was before the press. */
async function started(context: ScenarioContext, change: Change, extras?: PressExtras): Promise<Started> {
  const bookingId = await change.prepare(context)
  const before = await stateOf(context.db)
  const taken = context.stripe.netPence
  const payment = await change.press(context, bookingId, extras)
  if (!payment) throw new Error(`The ${change.flow} press answered no payment.`)
  return { ...payment, bookingId, before, taken }
}

/** Every row a change can touch, but for what always moves on (when each was last written, the ledgers, the audit log). */
async function stateOf(db: Db): Promise<Record<string, unknown>> {
  const tables = ['bookings', 'booking_guests', 'sessions', 'customers', 'gift_cards', 'addon_order_lines', 'customer_memberships', 'customer_session_passes', 'orders', 'order_line_items']
  const state: Record<string, unknown> = {}
  for (const table of tables) {
    // Test data only: every name here is this file's own.
    const sql = `SELECT to_jsonb(t) - 'updated_at' AS row FROM ${table} t ORDER BY t.id`
    state[table] = (await db.query<{ row: unknown }>(sql)).map((found) => found.row)
  }
  return state
}

type Answer = { status: number; body: { ok: boolean; data?: FinishBookingPaymentOutput; error?: { code: string; message: string; details?: BookingPaymentRefusal } } }

/** The page's finish, signed in as `as` (null: signed out), as the website calls it. */
async function finish(pendingId: string, as: string | null, body: Record<string, unknown> = {}): Promise<Answer> {
  const response = await finishRoute(
    new Request(`https://worker.test/api/v1/customer/booking-payments/${pendingId}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(as === null ? {} : { authorization: `Bearer ${as}` }) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ pendingId }) }
  )
  return { status: response.status, body: (await response.json()) as Answer['body'] }
}

const noFunctions: RpcClient = {
  rpc: async () => {
    throw new Error('No membership function is asked for a payment notice.')
  },
}
/** Stripe's `payment_intent.succeeded` for a payment, dispatched as the webhook's route gives it. */
async function notify({ db, stripe }: ScenarioContext, paymentIntentId: string, id = `evt_${paymentIntentId}`) {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId)
  const event = { id, type: 'payment_intent.succeeded', livemode: false, data: { object: paymentIntent } } as unknown as Stripe.Event
  return dispatchStripeEvent(event, noFunctions, stripe, undefined, undefined, undefined, (pendingId, intentId) =>
    finishWebsiteFlow(db, stripe, pendingId, { actor: SYSTEM, requestId: id, caller: 'webhook', paymentIntentId: intentId })
  )
}

const runReconcile = ({ db, stripe }: ScenarioContext, orderSwitch = ON) => reconcile(db, stripe, { actor: SYSTEM, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000, orderSwitch })
const flowItem = async (context: ScenarioContext, pendingId: string, orderSwitch = ON) => (await runReconcile(context, orderSwitch)).items.find((item) => item.id === pendingId)
const minutesOn = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)

const ordersFor = (db: Db, paymentIntentId: string) =>
  db.query<Record<string, unknown>>(
    `SELECT o.id, o.customer_id, o.order_source, o.payment_method, o.payment_status, o.order_total::text AS total,
            COALESCE((SELECT sum(l.line_total) FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id IS NOT NULL), 0)::numeric(10,2)::text AS on_booking
     FROM orders o WHERE o.stripe_payment_intent_id = $1`,
    [paymentIntentId]
  )
const auditOf = (db: Db, action: string, entityId: string) =>
  db.query<{ actor_type: string; actor_id: string | null; details: Record<string, unknown> }>('SELECT actor_type, actor_id, details FROM audit_log WHERE action = $1 AND entity_id = $2 ORDER BY at, ctid', [action, entityId])
const intentsMade = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'paymentIntents.create' && (call.idempotencyKey ?? '').endsWith(':website-intent'))
const intentStatus = async (stripe: FakeStripe, id: string) => (await stripe.paymentIntents.retrieve(id)).status
const flowRows = async (db: Db) => db.query<{ id: string; status: string }>('SELECT id, status FROM pending_reader_payments ORDER BY created_at')
const refundsOf = (stripe: FakeStripe, id: string) => stripe.refundsSent.filter((refund) => refund.payment_intent === id)

/** The refusal a rule threw: its code, reason and words, as a route would answer it. */
async function refusalOf(press: Promise<unknown>): Promise<{ code: string; reason: string | undefined; message: string; details: Record<string, unknown>; logDetail: string | undefined }> {
  try {
    await press
  } catch (err) {
    const refused = err as { code?: string; message: string; details?: Record<string, unknown>; logDetail?: string }
    if (typeof refused.code !== 'string') throw err
    // `logDetail`: what the route writes to the Worker's own log (http/route.ts), which no customer sees.
    return { code: refused.code, reason: refused.details?.['reason'] as string | undefined, message: refused.message, details: refused.details ?? {}, logDetail: refused.logDetail }
  }
  throw new Error('The press was not refused.')
}

describe.each(CHANGES)('$flow, paid for in the browser (W92k)', (change) => {
  const pence = change.toPay * 100

  it('C1 holds the change, then one payment for the browser to confirm: from the record alone, under its own key, nothing taken', async () => {
    await run(`w92k-${change.flow}-started`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      expect(payment).toMatchObject({ flow: change.flow, recordId: payment.bookingId, amount: change.toPay, savedCard: false })
      const row = await readFlow(db, payment.pendingId)
      expect(row).toMatchObject({ flow: change.flow, record_id: payment.bookingId, status: 'pending', payment_intent_id: payment.paymentIntentId })
      expect(Number(row?.expected_amount)).toBe(change.toPay)
      expect(row?.snapshot).toMatchObject({ method: 'website', channel: 'customer', request_id: 'w92k-press', livemode: false, customer_id: change.customer, stripe_customer_id: change.stripeCustomer })
      expect(row?.snapshot.payment_method_id).toBeUndefined()
      expect(row?.snapshot.description).toBe(change.inStripe(payment.bookingId))
      // Card, Apple Pay and Google Pay (each a card to Stripe), and nothing else a Dashboard setting could add. Never
      // charged here, never kept for later (L-A7), and no receipt from Stripe.
      expect(intentsMade(stripe)).toEqual([
        {
          method: 'paymentIntents.create',
          idempotencyKey: `${payment.pendingId}:website-intent`,
          params: {
            amount: pence,
            currency: 'gbp',
            customer: change.stripeCustomer,
            payment_method_types: ['card'],
            description: change.inStripe(payment.bookingId),
            metadata: { supabase_customer_id: change.customer, flow: change.flow, record_id: payment.bookingId, pending_id: payment.pendingId, method: 'website' },
          },
        },
      ])
      expect(payment.clientSecret).toBe((await stripe.paymentIntents.retrieve(payment.paymentIntentId)).client_secret)
      expect(await ordersFor(db, payment.paymentIntentId)).toEqual([])
      // The change's own row says who asked for it, and where.
      expect(await auditOf(db, change.action, payment.bookingId)).toMatchObject([
        { actor_type: 'customer', actor_id: change.customer, details: { channel: 'customer', method: 'website', toCollect: change.toPay, pendingId: payment.pendingId } },
      ])
    })
  })

  it('the saved card, offered on-session: named on the payment, confirmed by the customer (3D Secure as the bank asks), never charged off-session', async () => {
    await run(`w92k-${change.flow}-saved-card`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change, { payWith: 'saved_card' })
      expect(payment.savedCard).toBe(true)
      expect((await readFlow(db, payment.pendingId))?.snapshot.payment_method_id).toBe(change.savedCard)
      const [made] = intentsMade(stripe)
      expect(made?.params).toMatchObject({ amount: pence, payment_method_types: ['card'], payment_method: change.savedCard })
      for (const never of ['confirm', 'off_session', 'setup_future_usage', 'receipt_email']) expect(made?.params).not.toHaveProperty(never)
      expect(await ordersFor(db, payment.paymentIntentId)).toEqual([])
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'paid' })
    })
  })

  it('the saved card asked for with none saved: refused before anything is held or asked of Stripe', async () => {
    await run(`w92k-${change.flow}-no-saved-card`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      await db.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1', [change.customer])
      const before = await stateOf(db)
      expect(await refusalOf(change.press(context, bookingId, { payWith: 'saved_card' }))).toMatchObject({ code: 'CONFLICT', reason: 'no_saved_card' })
      expect(await stateOf(db)).toEqual(before)
      expect([await flowRows(db), intentsMade(stripe)]).toEqual([[], []])
    })
  })

  it('paid: the finish reads Stripe and runs C2 once; asked again (a reload, a second tab) it is still paid, with nothing written twice', async () => {
    await run(`w92k-${change.flow}-paid`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      stripe.confirmCardPayment(payment.paymentIntentId, { wallet: 'apple_pay' })
      expect(await finish(payment.pendingId, change.auth)).toMatchObject({ status: 200, body: { ok: true, data: { pendingId: payment.pendingId, status: 'paid' } } })
      const orders = await ordersFor(db, payment.paymentIntentId)
      expect(orders).toMatchObject([{ customer_id: change.customer, order_source: 'online', payment_method: 'card', payment_status: 'paid', total: change.toPay.toFixed(2) }])
      expect((await readFlow(db, payment.pendingId))?.status).toBe('finalised')
      const after = await stateOf(db)
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'paid' })
      expect(await stateOf(db)).toEqual(after)
      expect(await auditOf(db, 'reader_payment.finalise', payment.pendingId)).toMatchObject([{ actor_type: 'customer', actor_id: change.customer, details: { flow: change.flow, channel: 'customer' } }])
      expect(stripe.chargedByIntent.get(payment.paymentIntentId)).toBe(pence)
      expect(stripe.refundsSent).toEqual([])
      // Nothing left for the 5-minute check.
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toBeUndefined()
    })
  })

  it('declined: the payment is cancelled and everything the press held goes back, in one go; nothing charged, nothing refunded to a card', async () => {
    await run(`w92k-${change.flow}-declined`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      expect(await stateOf(db)).not.toEqual(payment.before)
      stripe.declineCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      expect(await stateOf(db)).toEqual(payment.before)
      expect(await intentStatus(stripe, payment.paymentIntentId)).toBe('canceled')
      expect((await readFlow(db, payment.pendingId))?.status).toBe('cancelled')
      // Again: the same answer, nothing given back twice.
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      expect(await stateOf(db)).toEqual(payment.before)
      expect(await auditOf(db, 'reader_payment.cancel', payment.pendingId)).toMatchObject([{ actor_type: 'customer', actor_id: change.customer, details: { channel: 'customer' } }])
      expect([stripe.netPence, stripe.refundsSent]).toEqual([payment.taken, []])
      expect(await ordersFor(db, payment.paymentIntentId)).toEqual([])
      // And the customer can press again, with a payment of its own.
      const again = await change.press(context, payment.bookingId)
      expect(again?.paymentIntentId).not.toBe(payment.paymentIntentId)
    })
  })

  it('abandoned (the tab closed): held for its 15 minutes, then the 5-minute check cancels the payment and undoes the change', async () => {
    await run(`w92k-${change.flow}-abandoned`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      minutesOn(10)
      expect(await flowItem(context, payment.pendingId)).toBeUndefined()
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
      minutesOn(10)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'undone' })
      expect(await stateOf(db)).toEqual(payment.before)
      expect(await intentStatus(stripe, payment.paymentIntentId)).toBe('canceled')
      expect(await auditOf(db, 'reader_payment.cancel', payment.pendingId)).toMatchObject([{ actor_type: 'system', actor_id: null, details: { channel: 'customer' } }])
      // The customer comes back to the page: told nothing was charged; the cancelled payment can't be confirmed.
      expect((await finish(payment.pendingId, change.auth)).body.data).toMatchObject({ status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      expect(() => stripe.confirmCardPayment(payment.paymentIntentId)).toThrow(/cancelled PaymentIntent/)
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it("the page never comes back, but the customer paid: Stripe's notice finishes it, once, whoever asks after", async () => {
    await run(`w92k-${change.flow}-notice`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect(await notify(context, payment.paymentIntentId)).toEqual({ outcome: 'processed', detail: { pending_id: payment.pendingId, flow: change.flow, status: 'paid', reason: 'finalised' } })
      const after = await stateOf(db)
      // Sent again by Stripe, then the page, then the 5-minute check: each finds it finished.
      expect((await notify(context, payment.paymentIntentId, 'evt_again')).detail).toMatchObject({ status: 'paid', reason: 'already_paid' })
      expect((await finish(payment.pendingId, change.auth)).body.data?.status).toBe('paid')
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toBeUndefined()
      expect(await stateOf(db)).toEqual(after)
      expect(await ordersFor(db, payment.paymentIntentId)).toMatchObject([{ order_source: 'online', payment_method: 'card', total: change.toPay.toFixed(2) }])
      // Done by the system, for a customer's change.
      expect(await auditOf(db, 'reader_payment.finalise', payment.pendingId)).toMatchObject([{ actor_type: 'system', actor_id: null, details: { channel: 'customer' } }])
    })
  })

  it('neither the page nor the notice ever comes: the 5-minute check finishes a payment that went through', async () => {
    await run(`w92k-${change.flow}-reconciled`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      stripe.confirmCardPayment(payment.paymentIntentId)
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'finalised', detail: payment.paymentIntentId })
      expect(await ordersFor(db, payment.paymentIntentId)).toHaveLength(1)
      expect((await finish(payment.pendingId, change.auth)).body.data?.status).toBe('paid')
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it("unclear (Stripe doesn't answer): nothing is finished, undone or refunded; asked again, it ends by what Stripe says", async () => {
    await run(`w92k-${change.flow}-unclear`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      const held = await stateOf(db)
      stripe.confirmCardPayment(payment.paymentIntentId)
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'pending', message: BOOKING_PAYMENT_WORDS.pending })
      expect(await stateOf(db)).toEqual(held)
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
      expect((await finish(payment.pendingId, change.auth)).body.data?.status).toBe('paid')
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it('paid after an undo (R6): refunded in full to the card that paid, once, however many times anyone is told; the booking stays as it was', async () => {
    await run(`w92k-${change.flow}-late`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      // Undone with its payment still open, as only a fault could leave it; then the customer's bank says yes.
      await undoFlowInTransaction(db, payment.pendingId, { actor: SYSTEM, requestId: 'w92k-undone', why: 'A test: undone with its payment open.' })
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await notify(context, payment.paymentIntentId)).detail).toMatchObject({ pending_id: payment.pendingId, status: 'not_paid', reason: 'charged_without_record' })
      expect((await notify(context, payment.paymentIntentId, 'evt_twice')).detail).toMatchObject({ status: 'not_paid', reason: 'charged_without_record' })
      expect((await finish(payment.pendingId, change.auth)).body.data).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.refunding })
      // Written down once, for the one refund, however many were told.
      expect(await auditOf(db, 'reader_payment.charge_without_record', payment.pendingId)).toHaveLength(1)
      expect(refundsOf(stripe, payment.paymentIntentId)).toEqual([])
      await runReconcile(context)
      await runReconcile(context)
      expect(stripe.refundedByIntent.get(payment.paymentIntentId)).toBe(pence)
      expect(refundsOf(stripe, payment.paymentIntentId)).toHaveLength(1)
      // Only ever that payment: nothing else the customer paid for goes back to a card.
      expect(stripe.refundsSent).toHaveLength(1)
      expect((await stateOf(db))['bookings']).toEqual((payment.before as Record<string, unknown>)['bookings'])
      expect(await ordersFor(db, payment.paymentIntentId)).toEqual([])
      // The customer asks again once it has gone back: the same words.
      expect((await finish(payment.pendingId, change.auth)).body.data?.message).toBe(BOOKING_PAYMENT_WORDS.refunding)
    })
  })

  it("another customer's payment is not found: nothing read from Stripe, nothing finished or undone, and no customer can be named in the body", async () => {
    await run(`w92k-${change.flow}-not-theirs`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, change)
      const held = await stateOf(db)
      const other = change.auth === SAM ? MO : SAM
      const calls = stripe.calls.length
      const refused = await finish(payment.pendingId, other)
      expect(refused).toMatchObject({ status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: BOOKING_PAYMENT_WORDS.notFound, details: { reason: 'payment_not_found', message: BOOKING_PAYMENT_WORDS.notFound } } } })
      // The owner named in the body, or their login: refused as a body it doesn't know, never used.
      for (const body of [{ customerId: change.customer }, { customer: { id: change.customer } }, { actor: { type: 'customer', id: change.customer } }]) {
        expect(await finish(payment.pendingId, other, body)).toMatchObject({ status: 400, body: { ok: false, error: { code: 'VALIDATION' } } })
      }
      expect(stripe.calls.length).toBe(calls)
      expect(await stateOf(db)).toEqual(held)
      // One that doesn't exist at all answers the same.
      expect((await finish(crypto.randomUUID(), other)).body.error).toEqual(refused.body.error)
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
    })
  })

  it('off unless ORDER_SWITCH names both kinds: refused in the customer’s words, with nothing held, taken or asked of Stripe', async () => {
    await run(`w92k-${change.flow}-switched-off`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      const before = await stateOf(db)
      const off: Array<[string | undefined, string[]]> = [
        ['booking_changes', ['website_flows']],
        ['website_flows', ['booking_changes']],
        ['', ['website_flows', 'booking_changes']],
        ['reader_flows,customer_cancels,website_orders', ['website_flows', 'booking_changes']],
      ]
      for (const [switchValue, kinds] of off) {
        const refused = await refusalOf(change.press(context, bookingId, { switchValue: switchValue as string }))
        expect(refused).toMatchObject({ code: 'ACCOUNT_PATH_OFF', message: BOOKING_PAYMENT_WORDS.switchedOff, details: { reason: 'switched_off', kinds } })
      }
      expect(await stateOf(db)).toEqual(before)
      expect([await flowRows(db), intentsMade(stripe)]).toEqual([[], []])
    })
  })

  it("only their own booking: another customer's is not found, as one that isn't there, before anything is read of it", async () => {
    await run(`w92k-${change.flow}-own-only`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      const before = await stateOf(db)
      const other = change.customer === ID.customer ? ID.member : ID.customer
      const press = (booking: string) => {
        if (change.flow === 'settle') return settleBooking(db, booking, { payment: { method: 'website' }, figures: { amountDue: 20, toCollect: 20 } }, asCustomer(other, stripe))
        if (change.flow === 'move') {
          return moveBooking(db, booking, { newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website' }, figures: { amountDue: 11, toCollect: 11 } }, { ...asCustomer(other, stripe), canIssueRefunds: true })
        }
        return addGuestToBooking(db, booking, { ...bea, payment: { method: 'website' }, figures: { amountDue: 20, toCollect: 20 } }, { ...asCustomer(other, stripe), canManagePricing: true })
      }
      const theirs = await refusalOf(press(bookingId))
      expect(theirs).toMatchObject({ code: 'NOT_FOUND', reason: 'booking_not_found' })
      expect(await refusalOf(press(crypto.randomUUID()))).toEqual(theirs)
      expect(await stateOf(db)).toEqual(before)
      expect([await flowRows(db), intentsMade(stripe)]).toEqual([[], []])
    })
  })

  it("only the website's way to pay: cash, the desk's saved-card charge and the reader are refused for a customer, and the website's for staff", async () => {
    await run(`w92k-${change.flow}-methods`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      const before = await stateOf(db)
      const charged = stripe.netPence
      const press = (method: string, options: Record<string, unknown>) => {
        const due = change.flow === 'move' ? 11 : 20
        const money = { payment: { method, ...(method === 'cash' ? { confirmedCashAmount: due } : {}) }, figures: { amountDue: due, toCollect: due } }
        const stripeOf = { ...asCustomer(change.customer, stripe), ...options }
        if (change.flow === 'settle') return settleBooking(db, bookingId, money, stripeOf as never)
        if (change.flow === 'move') return moveBooking(db, bookingId, { newSessionId: ID.peakSession, confirmed: true, ...money }, { ...stripeOf, canIssueRefunds: true } as never)
        return addGuestToBooking(db, bookingId, { ...bea, ...money }, { ...stripeOf, canManagePricing: true } as never)
      }
      for (const method of ['cash', 'card', 'reader', 'anything else']) {
        expect([method, await refusalOf(press(method, {}))]).toMatchObject([method, { code: 'VALIDATION', reason: 'invalid_payment_method' }])
      }
      // Staff take payment at the desk: never "in the customer's browser".
      expect(await refusalOf(press('website', { actor: { type: 'staff', id: ID.staff } }))).toMatchObject({ code: 'VALIDATION', reason: 'invalid_payment_method' })
      expect(await stateOf(db)).toEqual(before)
      expect([await flowRows(db), intentsMade(stripe), stripe.netPence]).toEqual([[], [], charged])
    })
  })

  it('the figures the page showed are checked before anything is held: a changed price takes nothing', async () => {
    await run(`w92k-${change.flow}-figures`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      const before = await stateOf(db)
      const press = (figures: { amountDue: number; toCollect?: number } | undefined) => {
        const money = { payment: { method: 'website' }, ...(figures ? { figures } : {}) }
        const options = asCustomer(change.customer, stripe)
        if (change.flow === 'settle') return settleBooking(db, bookingId, money, options)
        if (change.flow === 'move') return moveBooking(db, bookingId, { newSessionId: ID.peakSession, confirmed: true, ...money }, { ...options, canIssueRefunds: false })
        return addGuestToBooking(db, bookingId, { ...bea, ...money }, { ...options, canManagePricing: false })
      }
      const due = change.flow === 'move' ? 11 : 20
      for (const figures of [{ amountDue: due - 1, toCollect: due - 1 }, { amountDue: due + 5, toCollect: due + 5 }, { amountDue: due }, undefined]) {
        expect((await refusalOf(press(figures))).reason).toMatch(/amount_changed/)
      }
      expect(await stateOf(db)).toEqual(before)
      expect([await flowRows(db), intentsMade(stripe)]).toEqual([[], []])
    })
  })

  it("all of it on their store credit, with no figures sent: refused too, so their credit never pays a figure they weren't shown", async () => {
    await run(`w92k-${change.flow}-credit-no-figures`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      await db.query('UPDATE customers SET store_credit_balance = 50 WHERE id = $1', [change.customer])
      const before = await stateOf(db)
      const calls = stripe.calls.length
      const due = change.flow === 'move' ? 11 : 20
      const press = (figures?: { amountDue: number; toCollect: number }) => {
        const money = { payment: { storeCredit: { amount: due } }, ...(figures ? { figures } : {}) }
        const options = asCustomer(change.customer, stripe)
        if (change.flow === 'settle') return settleBooking(db, bookingId, money, options)
        if (change.flow === 'move') return moveBooking(db, bookingId, { newSessionId: ID.peakSession, confirmed: true, ...money }, { ...options, canIssueRefunds: false })
        return addGuestToBooking(db, bookingId, { ...bea, ...money }, { ...options, canManagePricing: false })
      }
      expect((await refusalOf(press())).reason).toMatch(/amount_changed/)
      expect(await stateOf(db)).toEqual(before)
      // Shown and confirmed, it goes through, with no payment and nothing asked of Stripe.
      expect((await press({ amountDue: due, toCollect: 0 })).websitePayment).toBeUndefined()
      expect(await db.query('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1', [change.customer])).toEqual([{ balance: (50 - due).toFixed(2) }])
      expect([await flowRows(db), stripe.calls.length]).toEqual([[], calls])
    })
  })
})

describe('starting the payment (W92k): Stripe asked after C1, and what each answer leaves', () => {
  it.each(CHANGES)('$flow: refused by Stripe: undone in the same press, the booking as it was', async (change) => {
    await run(`w92k-${change.flow}-start-refused`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      const before = await stateOf(db)
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.invalid('amount_too_small', 'Amount must be at least £0.30 gbp') })
      const refused = await refusalOf(change.press(context, bookingId))
      expect(refused).toMatchObject({ code: 'PAYMENT_FAILED', reason: 'payment_not_started', message: BOOKING_PAYMENT_WORDS.notStarted })
      // Stripe's own words are for the Worker's log, never the customer.
      const { logDetail, ...toThem } = refused
      expect(JSON.stringify(toThem)).not.toMatch(/Amount must be/)
      expect(logDetail).toMatch(/Amount must be/)
      expect(await stateOf(db)).toEqual(before)
      expect((await flowRows(db)).map((row) => row.status)).toEqual(['cancelled'])
      // Pressed again, it starts.
      expect((await change.press(context, bookingId))?.amount).toBe(change.toPay)
    })
  })

  it('no clear answer, twice: held, never undone here; the 5-minute check finds the payment Stripe made, cancels it and undoes the change', async () => {
    await run('w92k-start-unclear', async (context) => {
      const { db, stripe } = context
      const bookingId = await SETTLE.prepare(context)
      const before = await stateOf(db)
      // Stripe makes the payment, and neither answer ever arrives.
      stripe.failNext('paymentIntents.create', { kind: 'lost_response' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      expect(await refusalOf(SETTLE.press(context, bookingId))).toMatchObject({ code: 'PAYMENT_UNCONFIRMED', reason: 'payment_unconfirmed', message: BOOKING_PAYMENT_WORDS.unconfirmed })
      const [held] = await flowRows(db)
      expect(held?.status).toBe('pending')
      // Both sends were the one request under the one key.
      const sends = intentsMade(stripe)
      expect(sends).toHaveLength(2)
      expect(sends[0]).toEqual(sends[1])
      // A second press meanwhile: the booking is held.
      expect(await refusalOf(SETTLE.press(context, bookingId))).toMatchObject({ code: 'CONFLICT' })
      minutesOn(20)
      expect(await flowItem(context, held?.id as string)).toMatchObject({ kind: 'flow', outcome: 'undone' })
      expect(await stateOf(db)).toEqual(before)
      expect([...stripe.chargedByIntent.values()].reduce((sum, taken) => sum + taken, 0)).toBe(0)
    })
  })

  it("refused, and the undo fails too: the customer is told the booking is still held, not that it hasn't changed", async () => {
    await run('w92k-start-refused-not-undone', async (context) => {
      const { db, stripe } = context
      const bookingId = await SETTLE.prepare(context)
      const before = await stateOf(db)
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.invalid('parameter_invalid', 'No such customer') })
      const refused = await whileFailing(db, { table: 'pending_reader_payments', event: 'UPDATE', when: "NEW.status = 'cancelled'" }, () => refusalOf(SETTLE.press(context, bookingId)))
      expect(refused).toMatchObject({ code: 'PAYMENT_UNCONFIRMED', reason: 'payment_unconfirmed', message: BOOKING_PAYMENT_WORDS.unconfirmed })
      const [held] = await flowRows(db)
      expect(held?.status).toBe('pending')
      minutesOn(20)
      expect(await flowItem(context, held?.id as string)).toMatchObject({ kind: 'flow', outcome: 'undone' })
      expect(await stateOf(db)).toEqual(before)
    })
  })

  it("the payment was made but couldn't be written onto the change: held, and its secret never leaves the Worker", async () => {
    await run('w92k-start-not-recorded', async (context) => {
      const { db, stripe } = context
      const bookingId = await SETTLE.prepare(context)
      const before = await stateOf(db)
      const refused = await whileFailing(db, { table: 'pending_reader_payments', event: 'UPDATE', when: 'NEW.payment_intent_id IS NOT NULL' }, () => refusalOf(SETTLE.press(context, bookingId)))
      expect(refused).toMatchObject({ code: 'PAYMENT_UNCONFIRMED', reason: 'payment_unconfirmed', logDetail: expect.stringMatching(/pi_\w+ could not be written onto the record/) as string })
      // Not to the customer, and not to the Worker's log either.
      expect(JSON.stringify(refused)).not.toContain('_secret')
      const [held] = await flowRows(db)
      minutesOn(20)
      expect(await flowItem(context, held?.id as string)).toMatchObject({ kind: 'flow', outcome: 'undone' })
      expect(await stateOf(db)).toEqual(before)
      for (const intent of stripe.chargedByIntent.keys()) expect(await intentStatus(stripe, intent)).toBe('canceled')
    })
  })

  it('a customer Stripe has never met: made there first, then the payment for them; written onto the record, so the finish takes it as theirs', async () => {
    await run('w92k-first-stripe-customer', async (context) => {
      const { db, stripe } = context
      const bookingId = await SETTLE.prepare(context)
      await db.query('UPDATE customers SET stripe_customer_id = NULL, saved_payment_method_id = NULL WHERE id = $1', [ID.member])
      const payment = (await SETTLE.press(context, bookingId)) as WebsiteFlowPayment
      const [{ made }] = (await db.query<{ made: string | null }>('SELECT stripe_customer_id AS made FROM customers WHERE id = $1', [ID.member])) as [{ made: string | null }]
      expect(made).toEqual(expect.any(String))
      expect((await readFlow(db, payment.pendingId))?.snapshot.stripe_customer_id).toBe(made)
      expect(intentsMade(stripe)).toMatchObject([{ params: { customer: made, amount: 1500 } }])
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('paid')
    })
  })

  it('with the website as the way to pay and nothing left to take, the change goes straight through: no payment, no Stripe', async () => {
    await run('w92k-nothing-left', async ({ call, db, stripe }) => {
      await db.query('UPDATE customers SET store_credit_balance = 50 WHERE id = $1', [ID.member])
      const bookingId = await lapsedSeat(call, db)
      const before = stripe.calls.length
      const answer = await settleBooking(db, bookingId, { payment: { method: 'website', storeCredit: { amount: 20 } }, figures: { amountDue: 20, toCollect: 0 } }, asCustomer(ID.member, stripe))
      expect(answer).toMatchObject({ settled: true, booking: { status: 'confirmed', redemption_source: 'paid' }, amountCharged: 20 })
      expect(answer.websitePayment).toBeUndefined()
      expect(stripe.calls.length).toBe(before)
      expect(await flowRows(db)).toEqual([])
      // L-A5's other half: the customer's own store credit, taken with no staff member named.
      expect(await db.query("SELECT amount::text AS amount, staff_id, booking_id FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'redemption'", [ID.member])).toEqual([
        { amount: '-20.00', staff_id: null, booking_id: bookingId },
      ])
    })
  })

  it("Add Guest with no card money writes its order as an online one; the customer's store credit names no staff member", async () => {
    await run('w92k-add-guest-store-credit', async (context) => {
      const { db, stripe } = context
      const bookingId = await samsTwoSeats(context)
      const answer = await addGuestToBooking(
        db,
        bookingId,
        { ...bea, payment: { storeCredit: { amount: 20 } }, figures: { amountDue: 20, toCollect: 0 } },
        { ...asCustomer(ID.customer, stripe), canManagePricing: false }
      )
      expect(answer).toMatchObject({ added: true, guest: { guest_name: 'Bea Guest' } })
      expect(answer.websitePayment).toBeUndefined()
      const [order] = await db.query("SELECT order_source, payment_method, payment_status, order_total::text AS total FROM orders ORDER BY created_at DESC LIMIT 1")
      expect(order).toEqual({ order_source: 'online', payment_method: 'store_credit', payment_status: 'paid', total: '20.00' })
      expect(await db.query("SELECT staff_id FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'redemption' AND booking_id = $2", [ID.customer, bookingId])).toEqual([{ staff_id: null }])
    })
  })

  it("prices are the catalogue's: one sent by a customer is never used, even with the switch that lets staff change them", async () => {
    await run('w92k-sent-price', async (context) => {
      const { db, stripe } = context
      const bookingId = await samsTwoSeats(context)
      const answer = await addGuestToBooking(
        db,
        bookingId,
        { addons: [{ addonId: ID.addon, quantity: 1, unitPrice: 0.5, priceOverrideReason: 'Because I asked' }], payment: { method: 'website' }, figures: { amountDue: 5, toCollect: 5 } },
        { ...asCustomer(ID.customer, stripe), canManagePricing: true }
      )
      expect(answer.websitePayment?.amount).toBe(5)
    })
  })
})

describe('finishing the payment (W92k): what Stripe says at each moment', () => {
  it('still with the bank: left as it is, then finished by the notice when the bank says yes', async () => {
    await run('w92k-processing', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      const held = await stateOf(db)
      stripe.markProcessing(payment.paymentIntentId)
      expect((await finish(payment.pendingId, MO)).body.data).toEqual({ pendingId: payment.pendingId, status: 'pending', message: BOOKING_PAYMENT_WORDS.pending })
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'left', reason: 'payment_processing' })
      expect(await stateOf(db)).toEqual(held)
      expect(await intentStatus(stripe, payment.paymentIntentId)).toBe('processing')
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await notify(context, payment.paymentIntentId)).detail).toMatchObject({ status: 'paid', reason: 'finalised' })
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('paid')
    })
  })

  it('3D Secure left open: the finish cancels it; passed while the finish is cancelling it: the change is made, never undone', async () => {
    await run('w92k-3ds', async (context) => {
      const { db, stripe } = context
      const first = await started(context, SETTLE)
      stripe.markRequiresAction(first.paymentIntentId)
      expect((await finish(first.pendingId, MO)).body.data?.status).toBe('not_paid')
      expect(await stateOf(db)).toEqual(first.before)

      const second = (await SETTLE.press(context, first.bookingId)) as WebsiteFlowPayment
      stripe.markRequiresAction(second.paymentIntentId)
      const cancel = stripe.paymentIntents.cancel
      stripe.paymentIntents.cancel = (async (intentId: string, ...rest: unknown[]) => {
        stripe.confirmCardPayment(intentId)
        return (cancel as (...args: unknown[]) => Promise<Stripe.PaymentIntent>)(intentId, ...rest)
      }) as typeof cancel
      try {
        expect((await finish(second.pendingId, MO)).body.data?.status).toBe('paid')
      } finally {
        stripe.paymentIntents.cancel = cancel
      }
      expect((await readFlow(db, second.pendingId))?.status).toBe('finalised')
      expect(await auditOf(db, 'reader_payment.cancel', second.pendingId)).toEqual([])
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it("the notice acts on a success only: a payment that hasn't gone through when it is read is left, never cancelled by it", async () => {
    await run('w92k-early-notice', async (context) => {
      const { stripe } = context
      const payment = await started(context, SETTLE)
      expect((await notify(context, payment.paymentIntentId, 'evt_early')).detail).toMatchObject({ status: 'pending', reason: 'not_succeeded' })
      expect(await intentStatus(stripe, payment.paymentIntentId)).toBe('requires_payment_method')
      expect((await readFlow(context.db, payment.pendingId))?.status).toBe('pending')
    })
  })

  it('C2 fails in the database after the payment: held, never refunded for it; the notice asks Stripe to send it again; the next finish records it', async () => {
    await run('w92k-c2-fault', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, MOVE)
      stripe.confirmCardPayment(payment.paymentIntentId)
      await whileFailing(db, { table: 'orders', event: 'INSERT', when: 'true' }, async () => {
        expect((await finish(payment.pendingId, SAM)).body.data).toMatchObject({ status: 'pending', message: BOOKING_PAYMENT_WORDS.pending })
        await expect(notify(context, payment.paymentIntentId)).rejects.toThrow(/Stripe sends the notice again/)
      })
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
      expect(stripe.refundsSent).toEqual([])
      expect((await finish(payment.pendingId, SAM)).body.data?.status).toBe('paid')
      expect(await ordersFor(db, payment.paymentIntentId)).toHaveLength(1)
    })
  })

  it('the undo fails in the database: nothing half given back, the customer told it is still being settled, and the 5-minute check undoes it', async () => {
    await run('w92k-undo-fault', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      const held = await stateOf(db)
      stripe.declineCardPayment(payment.paymentIntentId)
      await whileFailing(db, { table: 'store_credit_transactions', event: 'INSERT', when: "NEW.reason = 'redemption_reversal'" }, async () => {
        expect((await finish(payment.pendingId, MO)).body.data).toMatchObject({ status: 'pending' })
      })
      expect(await stateOf(db)).toEqual(held)
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'undone' })
      expect(await stateOf(db)).toEqual(payment.before)
    })
  })

  it("a move that can't go back (the customer has booked the old day since): said plainly, nothing charged, left for a person", async () => {
    await run('w92k-undo-blocked', async (context) => {
      const { call, db, stripe } = context
      const payment = await started(context, MOVE)
      // The old day is free while the move is held, so the customer books it again.
      await call('createOrder', { customerId: ID.customer, booking: { sessionId: ID.session, guests: [{ name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01' }], redemptionSource: 'paid' }, payment: { method: 'card' } })
      stripe.declineCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, SAM)).body.data).toEqual({ pendingId: payment.pendingId, status: 'pending', message: BOOKING_PAYMENT_WORDS.notPutBack })
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'left', reason: 'undo_blocked' })
    })
  })

  it("a payment that isn't what was asked for is for a person: never finished, undone or refunded by itself", async () => {
    await run('w92k-mismatch', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      await db.query('UPDATE pending_reader_payments SET expected_amount = 14 WHERE id = $1', [payment.pendingId])
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('pending')
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'left', reason: 'amount_mismatch' })
      expect(stripe.refundsSent).toEqual([])
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
    })
  })

  it("Stripe has no such payment: undone in its own mode, and left when the Worker's key is the other mode's", async () => {
    await run('w92k-missing', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      await db.query("UPDATE pending_reader_payments SET payment_intent_id = 'pi_never' WHERE id = $1", [payment.pendingId])
      stripe.keyLivemode = true
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('pending')
      minutesOn(20)
      expect(await flowItem(context, payment.pendingId)).toMatchObject({ kind: 'flow', outcome: 'left', reason: 'other_mode' })
      stripe.keyLivemode = false
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('not_paid')
      expect(await stateOf(db)).toEqual(payment.before)
    })
  })

  it("a notice for a change this database has never held (a shared test account), or one whose id isn't an id: ignored, and nothing recorded to refund", async () => {
    await run('w92k-not-ours', async (context) => {
      const { db, stripe } = context
      for (const pendingId of [crypto.randomUUID(), 'not-an-id', "'; --"]) {
        const elsewhere = await stripe.paymentIntents.create({ amount: 1500, currency: 'gbp', payment_method_types: ['card'], metadata: { flow: 'settle', record_id: crypto.randomUUID(), pending_id: pendingId, method: 'website' } })
        stripe.confirmCardPayment(elsewhere.id)
        expect(await notify(context, elsewhere.id)).toMatchObject({ outcome: 'ignored', detail: { status: 'not_website' } })
      }
      await runReconcile(context)
      expect(stripe.refundsSent).toEqual([])
      expect(await db.query("SELECT 1 FROM audit_log WHERE action = 'reader_payment.charge_without_record'")).toEqual([])
    })
  })

  it("Stripe's notice through the webhook's own route, signed: the change is finished once and the notice kept as dealt with; sent again, nothing more", async () => {
    await run('w92k-webhook-route', async (context) => {
      const { db, stripe } = context
      vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_w92k_notice')
      vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_w92k_notice')
      const payment = await started(context, SETTLE)
      stripe.confirmCardPayment(payment.paymentIntentId)
      const payload = JSON.stringify({ id: 'evt_w92k_route', object: 'event', type: 'payment_intent.succeeded', livemode: false, data: { object: await stripe.paymentIntents.retrieve(payment.paymentIntentId) } })
      const post = (secret: string) =>
        webhookRoute(
          new NextRequest('https://worker.test/api/stripe/webhook', {
            method: 'POST',
            body: payload,
            headers: { 'stripe-signature': new Stripe('sk_test_w92k_notice').webhooks.generateTestHeaderString({ payload, secret }) },
          })
        )
      // Not signed with our secret: nobody can finish a change by posting a notice of their own.
      expect((await post('whsec_somebody_elses')).status).toBe(400)
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
      expect((await post('whsec_w92k_notice')).status).toBe(200)
      expect((await readFlow(db, payment.pendingId))?.status).toBe('finalised')
      const after = await stateOf(db)
      expect((await post('whsec_w92k_notice')).status).toBe(200)
      expect(await stateOf(db)).toEqual(after)
      expect(await db.query('SELECT outcome, detail FROM stripe_webhook_events WHERE event_id = $1', ['evt_w92k_route'])).toEqual([
        { outcome: 'processed', detail: { pending_id: payment.pendingId, flow: 'settle', status: 'paid', reason: 'finalised' } },
      ])
      expect(await ordersFor(db, payment.paymentIntentId)).toHaveLength(1)
      expect(await auditOf(db, 'reader_payment.finalise', payment.pendingId)).toMatchObject([{ actor_type: 'system', details: { channel: 'customer' } }])
    })
  })

  it('the switch turned off while a payment is in hand stops none of it: the finish, the notice and the 5-minute check go on', async () => {
    for (const how of ['finish', 'notice', 'check', 'declined'] as const) {
      await run(`w92k-switched-off-since-${how}`, async (context) => {
        const { db, stripe } = context
        const payment = await started(context, SETTLE)
        vi.stubEnv('ORDER_SWITCH', '')
        if (how === 'declined') stripe.declineCardPayment(payment.paymentIntentId)
        else stripe.confirmCardPayment(payment.paymentIntentId)
        if (how === 'finish') expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('paid')
        if (how === 'notice') expect((await notify(context, payment.paymentIntentId)).detail).toMatchObject({ status: 'paid' })
        minutesOn(20)
        if (how === 'check') expect(await flowItem(context, payment.pendingId, '')).toMatchObject({ kind: 'flow', outcome: 'finalised' })
        if (how === 'declined') {
          expect(await flowItem(context, payment.pendingId, '')).toMatchObject({ kind: 'flow', outcome: 'undone' })
          expect(await stateOf(db)).toEqual(payment.before)
        }
        expect((await readFlow(db, payment.pendingId))?.status).toBe(how === 'declined' ? 'cancelled' : 'finalised')
        // No new one, though.
        expect(await refusalOf(settleBooking(db, payment.bookingId, {}, asCustomer(ID.member, stripe, { switchValue: '' })))).toMatchObject({ code: 'ACCOUNT_PATH_OFF' })
      })
    }
  })

  it('the finish is for a signed-in customer with a real id: signed out, a login with no customer, or an id that is not one is refused before anything is read', async () => {
    await run('w92k-finish-refused', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      const held = await stateOf(db)
      const calls = stripe.calls.length
      const refusedAs = async (pendingId: string, as: string | null) => {
        const { status, body } = await finish(pendingId, as)
        return [status, body.ok, body.error?.code]
      }
      expect(await refusedAs(payment.pendingId, null)).toEqual([401, false, 'UNAUTHORISED'])
      expect(await refusedAs(payment.pendingId, '33000000-0000-4000-8000-00000000e2ff')).toEqual([403, false, 'CUSTOMER_NOT_LINKED'])
      expect(await refusedAs('not-an-id', MO)).toEqual([400, false, 'VALIDATION'])
      expect(stripe.calls.length).toBe(calls)
      expect(await stateOf(db)).toEqual(held)
    })
  })

  it('two asks at the same moment after an undo (each wrote that it was paid): one refund all the same', async () => {
    await run('w92k-late-twice', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      await undoFlowInTransaction(db, payment.pendingId, { actor: SYSTEM, requestId: 'w92k-undone', why: 'A test: undone with its payment open.' })
      stripe.confirmCardPayment(payment.paymentIntentId)
      const paid = await stripe.paymentIntents.retrieve(payment.paymentIntentId)
      // What the page and the notice each do once neither has found the other's row.
      for (const requestId of ['w92k-page', 'w92k-notice']) expect(await finaliseFlowInTransaction(db, payment.pendingId, paid, { actor: SYSTEM, requestId })).toMatchObject({ finalised: false, reason: 'charged_without_record' })
      expect(await auditOf(db, 'reader_payment.charge_without_record', payment.pendingId)).toHaveLength(2)
      await runReconcile(context)
      await runReconcile(context)
      expect(refundsOf(stripe, payment.paymentIntentId)).toHaveLength(1)
      expect(stripe.refundedByIntent.get(payment.paymentIntentId)).toBe(1500)
    })
  })

  it("only a payment that names this change is taken as its late one: the payment that made their next change, handed to the undone one, isn't recorded or refunded", async () => {
    await run('w92k-late-not-this-ones', async (context) => {
      const { db, stripe } = context
      const first = await started(context, SETTLE)
      await undoFlowInTransaction(db, first.pendingId, { actor: SYSTEM, requestId: 'w92k-undone', why: 'A test: undone with its payment open.' })
      const second = await SETTLE.press(context, first.bookingId)
      if (!second) throw new Error('The second press answered no payment.')
      stripe.confirmCardPayment(second.paymentIntentId)
      expect((await finish(second.pendingId, SETTLE.auth)).body.data?.status).toBe('paid')
      const asked = await finishWebsiteFlow(db, stripe, first.pendingId, { actor: SYSTEM, requestId: 'w92k-not-its-own', caller: 'webhook', paymentIntentId: second.paymentIntentId })
      expect(asked).toEqual({ status: 'not_paid', reason: 'already_undone' })
      expect(await auditOf(db, 'reader_payment.charge_without_record', first.pendingId)).toEqual([])
      await runReconcile(context)
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it("the desk's own payments are never a customer's: the finish answers not found for the reader's and the saved card's, and the notice ignores them", async () => {
    await run('w92k-desk-flows', async (context) => {
      const { call, db, stripe } = context
      const bookingId = await samsTwoSeats(context)
      await call('addBookingGuest', { bookingId, ...bea })
      const reader = (await call('addBookingGuest', { bookingId, ...bea, payment: { method: 'reader' } })) as { pendingReaderPayment: { pendingId: string; paymentIntentId: string } }
      const { pendingId, paymentIntentId } = reader.pendingReaderPayment
      expect(await finish(pendingId, SAM)).toMatchObject({ status: 404, body: { error: { details: { reason: 'payment_not_found' } } } })
      stripe.completeReaderPayment(paymentIntentId)
      expect(await notify(context, paymentIntentId)).toMatchObject({ outcome: 'ignored' })
      await db.query("UPDATE pending_reader_payments SET snapshot = snapshot || jsonb_build_object('method', 'card') WHERE id = $1", [pendingId])
      expect((await finish(pendingId, SAM)).status).toBe(404)
      expect((await readFlow(db, pendingId))?.status).toBe('pending')
    })
  })

  it("the reader's own finish and cancel refuse a customer's website payment, and say what it is", async () => {
    await run('w92k-reader-routes', async (context) => {
      const { db } = context
      const payment = await started(context, SETTLE)
      const held = await stateOf(db)
      for (const step of ['finalise', 'cancel'] as const) {
        const answer = await postFlowStep(step, payment.pendingId)
        expect(answer.body).toMatchObject({ ok: true, data: { reason: 'not_a_reader_flow', message: expect.stringMatching(/customer is (making|paying)/) as string } })
      }
      expect(await stateOf(db)).toEqual(held)
      expect((await readFlow(db, payment.pendingId))?.status).toBe('pending')
    })
  })
})

describe("the emails a paid change owes (W92lmn, the W92k review's item 3): written with it, whoever finishes it, so a page that never comes back costs nobody theirs", () => {
  // W103: the booking itself was made at the desk, and that order owes its own emails (email/desk-orders.test.ts): left out here.
  const OUTBOX_SQL = `SELECT key, recipient, order_id FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY key`
  const outbox = (db: Db) =>
    db.query<{ key: string; recipient: string; order_id: string }>(OUTBOX_SQL)
  const finishedBy: Record<string, (context: ScenarioContext, payment: Started, auth: string) => Promise<unknown>> = {
    'the page': (_context, payment, auth) => finish(payment.pendingId, auth),
    'Stripe’s notice': (context, payment) => notify(context, payment.paymentIntentId),
    'the 5-minute check': (context) => (minutesOn(20), runReconcile(context)),
  }

  it.each(Object.keys(finishedBy))('a guest and a towel, finished by %s: the confirmation and the guest’s waiver link, once each', async (who) => {
    await run(`w92l-owed-${who}`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, ADD_GUEST)
      // Nothing is owed while it waits: it may never be paid.
      expect(await outbox(db)).toEqual([])
      stripe.confirmCardPayment(payment.paymentIntentId)
      await finishedBy[who]?.(context, payment, SAM)
      const [order] = await ordersFor(db, payment.paymentIntentId)
      const [guest] = await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1 AND guest_name = $2', [payment.bookingId, bea.guestName])
      const owed = [
        { key: `guest_waiver:${guest?.id}`, recipient: bea.guestEmail, order_id: order?.['id'] },
        { key: `order_confirmation:${order?.['id']}`, recipient: 'sam@example.com', order_id: order?.['id'] },
      ]
      expect(await outbox(db)).toEqual(owed)
      for (const again of Object.values(finishedBy)) await again(context, payment, SAM)
      expect(await outbox(db)).toEqual(owed)
    })
  })

  it.each(Object.keys(finishedBy))('a Payment needed booking, finished by %s: “Your booking is confirmed”, once (WQ247)', async (who) => {
    await run(`w92n-owed-${who}`, async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      expect(await outbox(db)).toEqual([])
      stripe.confirmCardPayment(payment.paymentIntentId)
      await finishedBy[who]?.(context, payment, MO)
      const [order] = await ordersFor(db, payment.paymentIntentId)
      const owed = [{ key: `booking_confirmed:${payment.bookingId}`, recipient: 'mo@example.com', order_id: order?.['id'] }]
      expect(await outbox(db)).toEqual(owed)
      for (const again of Object.values(finishedBy)) await again(context, payment, MO)
      expect(await outbox(db)).toEqual(owed)
    })
  })

  it('one given up owes nothing; the desk’s own payment, on the reader or the saved card, owes the guest’s waiver link alone (W105)', async () => {
    await run('w92l-owed-nothing', async (context) => {
      const { call, db, stripe } = context
      const payment = await started(context, ADD_GUEST)
      stripe.declineCardPayment(payment.paymentIntentId)
      await finish(payment.pendingId, SAM)
      expect(await outbox(db)).toEqual([])
      const atTheDesk = { bookingId: payment.bookingId, ...bea }
      await finishOnTheReader(context, (await call('addBookingGuest', { ...atTheDesk, payment: { method: 'reader' } })) as Pending, true)
      await call('addBookingGuest', { ...atTheDesk, guestName: 'Cy Guest', guestEmail: 'cy@example.com', payment: { method: 'card' } })
      expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM booking_guests WHERE booking_id = $1', [payment.bookingId]))[0]?.n).toBe(4)
      expect((await outbox(db)).map((row) => [row.key.split(':')[0], row.recipient]).sort()).toEqual([
        ['guest_waiver', bea.guestEmail],
        ['guest_waiver', 'cy@example.com'],
      ])
    })
  })
})

describe("part paid with a gift card and store credit (the W92k review's item 6): held at the press, all of it back when given up, spent once when paid", () => {
  const DUE: Readonly<Record<Change['flow'], number>> = { settle: 20, move: 11, add_guest: 25 }
  /** The change with £8 of the seed's gift card and £2 of store credit, and the rest in the browser. */
  const pressWithParts = async (change: Change, { db, stripe }: ScenarioContext, bookingId: string): Promise<WebsiteFlowPayment> => {
    const due = DUE[change.flow]
    const money = { payment: { method: 'website', giftCard: { giftCardId: ID.giftCard, amount: 8 }, storeCredit: { amount: 2 } }, figures: { amountDue: due, toCollect: due - 10 } }
    const options = asCustomer(change.customer, stripe)
    const answer =
      change.flow === 'settle'
        ? await settleBooking(db, bookingId, money, options)
        : change.flow === 'move'
          ? await moveBooking(db, bookingId, { newSessionId: ID.peakSession, confirmed: true, ...money }, { ...options, canIssueRefunds: false })
          : await addGuestToBooking(db, bookingId, { ...bea, addons: [{ addonId: ID.addon, quantity: 1 }], ...money }, { ...options, canManagePricing: false })
    if (!answer.websitePayment) throw new Error(`The ${change.flow} press answered no payment.`)
    return answer.websitePayment
  }
  const cardBalance = async (db: Db) => (await db.query<{ balance: string }>('SELECT remaining_balance::text AS balance FROM gift_cards WHERE id = $1', [ID.giftCard]))[0]?.balance
  const creditBalance = async (db: Db, customer: string) => (await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1', [customer]))[0]?.balance

  // £40 on the card, and £8: all of it, which stamps `redeemed_at` at the press and clears it at the undo.
  it.each(CHANGES.flatMap((change) => ['40', '8'].map((balance) => ({ change, flow: change.flow, balance }))))('$flow with £$balance on the gift card', async ({ change, balance }) => {
    await run(`w92lmn-gift-card-${change.flow}-${balance}`, async (context) => {
      const { db, stripe } = context
      const bookingId = await change.prepare(context)
      await db.query('UPDATE gift_cards SET remaining_balance = $2 WHERE id = $1', [ID.giftCard, balance])
      const before = await stateOf(db)
      const credit = Number(await creditBalance(db, change.customer))
      const held = { card: (Number(balance) - 8).toFixed(2), credit: (credit - 2).toFixed(2) }

      const first = await pressWithParts(change, context, bookingId)
      expect(first.amount).toBe(DUE[change.flow] - 10)
      expect(await cardBalance(db)).toBe(held.card)
      expect(await creditBalance(db, change.customer)).toBe(held.credit)
      stripe.declineCardPayment(first.paymentIntentId)
      expect((await finish(first.pendingId, change.auth)).body.data?.status).toBe('not_paid')
      expect(await stateOf(db)).toEqual(before)

      const second = await pressWithParts(change, context, bookingId)
      stripe.confirmCardPayment(second.paymentIntentId)
      for (let asked = 0; asked < 2; asked += 1) expect((await finish(second.pendingId, change.auth)).body.data?.status).toBe('paid')
      expect(await cardBalance(db)).toBe(held.card)
      expect(await creditBalance(db, change.customer)).toBe(held.credit)
      // In the card's own history once, against the booking; the order holds only what the card paid.
      expect(await db.query('SELECT amount_used::text AS used, booking_id, order_id FROM gift_card_redemptions WHERE gift_card_id = $1', [ID.giftCard])).toEqual([{ used: '8.00', booking_id: bookingId, order_id: null }])
      expect(await ordersFor(db, second.paymentIntentId)).toMatchObject([{ total: (DUE[change.flow] - 10).toFixed(2), order_source: 'online' }])
      expect(stripe.refundsSent).toEqual([])
    })
  })

  it('one gift card, two changes open at once: the second is refused what the first holds; once the first is given up, the card pays again', async () => {
    await run('w92lmn-gift-card-shared', async (context) => {
      const { db, stripe } = context
      const sams = await MOVE.prepare(context)
      const mos = await SETTLE.prepare(context)
      await db.query('UPDATE gift_cards SET remaining_balance = 10 WHERE id = $1', [ID.giftCard])
      const first = await pressWithParts(MOVE, context, sams)
      expect(await refusalOf(pressWithParts(SETTLE, context, mos))).toMatchObject({ code: 'CONFLICT', reason: 'gift_card_insufficient_or_invalid' })
      expect(await cardBalance(db)).toBe('2.00')
      stripe.declineCardPayment(first.paymentIntentId)
      expect((await finish(first.pendingId, SAM)).body.data?.status).toBe('not_paid')
      expect(await cardBalance(db)).toBe('10.00')
      expect((await pressWithParts(SETTLE, context, mos)).amount).toBe(10)
      expect(await cardBalance(db)).toBe('2.00')
    })
  })
})

describe("the membership changed while the change waited, and the change was then given up (the W92k review's item 1): the booking goes back as the membership leaves it now", () => {
  const SUBSCRIPTION = 'sub_w92lmn_mo'
  const bookingRow = async (db: Db, bookingId: string) =>
    (
      await db.query<{ status: string; redemption_source: string; on_membership: boolean; due: string | null }>(
        'SELECT status, redemption_source, redeemed_membership_id IS NOT NULL AS on_membership, payment_due_by::text AS due FROM bookings WHERE id = $1',
        [bookingId]
      )
    )[0]
  /** Mo's lapsed seat, on a membership whose renewal failed. */
  const lapsed = async (context: ScenarioContext) => {
    const bookingId = await SETTLE.prepare(context)
    await context.db.query("UPDATE customer_memberships SET stripe_subscription_id = $2, subscription_status = 'past_due' WHERE id = $1", [ID.membership, SUBSCRIPTION])
    return bookingId
  }
  /** Mo's confirmed seat on the membership's credit, the membership paid up to `renewal`. */
  const onCredit = async ({ call, db }: ScenarioContext, renewal: string) => {
    const { bookingId } = (await call('createOrder', { customerId: ID.member, booking: { sessionId: ID.session, guests: [{ name: 'Mo Member', email: 'mo@example.com', dateOfBirth: '1985-05-05' }], ...memberCredit }, payment: {} })) as { bookingId: string }
    await db.query('UPDATE customer_memberships SET stripe_subscription_id = $2, next_renewal_date = $3 WHERE id = $1', [ID.membership, SUBSCRIPTION, renewal])
    return bookingId
  }
  /** The credit seat into Peak, which the Core credit can't cover: the whole price, in the browser. */
  const moving = async ({ db, stripe }: ScenarioContext, bookingId: string): Promise<WebsiteFlowPayment> => {
    const options = { ...asCustomer(ID.member, stripe), canIssueRefunds: false }
    const due = (await moveBooking(db, bookingId, { newSessionId: ID.peakSession }, options)).quote?.priceImpact.amountDue ?? 0
    const { websitePayment } = await moveBooking(db, bookingId, { newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website' }, figures: { amountDue: due, toCollect: due } }, options)
    if (!websitePayment) throw new Error('The move press answered no payment.')
    return websitePayment
  }
  const settling = async (context: ScenarioContext, bookingId: string): Promise<WebsiteFlowPayment> => (await SETTLE.press(context, bookingId)) as WebsiteFlowPayment
  const givenUp = async ({ stripe }: ScenarioContext, payment: WebsiteFlowPayment) => {
    stripe.declineCardPayment(payment.paymentIntentId)
    expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('not_paid')
  }
  // What Stripe's notices run (app/api/stripe/webhook/database.ts), each the database's own function.
  const renewalPaid = async (db: Db) =>
    (await db.query<{ data: Record<string, unknown> }>("SELECT public.membership_mark_paid($1, '2026-12-10 00:00:00+00'::timestamptz) AS data", [SUBSCRIPTION]))[0]?.data
  const renewalFailed = async (db: Db) => (await db.query<{ data: Record<string, unknown> }>('SELECT public.membership_mark_payment_failed($1) AS data', [SUBSCRIPTION]))[0]?.data

  it('a Payment needed booking, the failed renewal paid meanwhile: covered again, with no pay-by, and the sweep never cancels it', async () => {
    await run('w92lmn-settle-renewal-paid-meanwhile', async (context) => {
      const { db } = context
      const bookingId = await lapsed(context)
      const payment = await settling(context, bookingId)
      // The renewal finds no booking of this one's to put back: it is held as confirmed and paid.
      expect(await renewalPaid(db)).toMatchObject({ action: 'reactivated', bookings_restored: 0 })
      await givenUp(context, payment)
      expect(await bookingRow(db, bookingId)).toEqual({ status: 'confirmed', redemption_source: 'membership_credit', on_membership: true, due: null })
      minutesOn(25 * 60)
      expect(await lapseSweep(db, { requestId: 'w92lmn-lapse', orderSwitch: 'lapse_sweep' })).toMatchObject({ ran: true, lapsed: 0 })
      expect((await bookingRow(db, bookingId))?.status).toBe('confirmed')
    })
  })

  it("the same at the desk, on the card reader, undone by the 5-minute check", async () => {
    await run('w92lmn-settle-renewal-paid-meanwhile-reader', async (context) => {
      const { db, stripe } = context
      const bookingId = await lapsed(context)
      const answer = await settleBooking(
        db,
        bookingId,
        { payment: { method: 'reader' }, figures: { amountDue: 20, toCollect: 20 } },
        { actor: { type: 'staff', id: ID.staff }, requestId: 'w92lmn-desk', switchValue: 'booking_changes,reader_flows', stripe: () => stripe }
      )
      const pendingId = answer.pendingReaderPayment?.pendingId as string
      await renewalPaid(db)
      minutesOn(20)
      expect(await flowItem(context, pendingId, 'booking_changes,reader_flows')).toMatchObject({ outcome: 'undone' })
      expect(await bookingRow(db, bookingId)).toMatchObject({ status: 'confirmed', due: null })
    })
  })

  it("paid meanwhile, but the membership's last day is before the session: still Payment needed, with its own pay-by", async () => {
    await run('w92lmn-settle-renewal-paid-last-day-before', async (context) => {
      const { db } = context
      const bookingId = await lapsed(context)
      const before = await bookingRow(db, bookingId)
      const payment = await settling(context, bookingId)
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-11' WHERE id = $1", [ID.membership])
      expect(await renewalPaid(db)).toMatchObject({ action: 'reactivated' })
      await givenUp(context, payment)
      // The session is on 12 November, a day after it.
      expect(await bookingRow(db, bookingId)).toEqual(before)
      expect(before).toMatchObject({ status: 'payment_needed', due: expect.any(String) as string })
    })
  })

  it('paid meanwhile, the session on the last day itself: covered', async () => {
    await run('w92lmn-settle-renewal-paid-last-day-itself', async (context) => {
      const { db } = context
      const bookingId = await lapsed(context)
      const payment = await settling(context, bookingId)
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-12' WHERE id = $1", [ID.membership])
      await renewalPaid(db)
      await givenUp(context, payment)
      expect(await bookingRow(db, bookingId)).toMatchObject({ status: 'confirmed', due: null })
    })
  })

  it('nothing changed meanwhile: Payment needed with its own pay-by, on a membership past due, or one marked active that had lapsed the booking before the press', async () => {
    for (const status of ['past_due', 'active'] as const) {
      await run(`w92lmn-settle-unchanged-${status}`, async (context) => {
        const { db } = context
        const bookingId = await lapsed(context)
        await db.query('UPDATE customer_memberships SET subscription_status = $2 WHERE id = $1', [ID.membership, status])
        const before = await bookingRow(db, bookingId)
        await givenUp(context, await settling(context, bookingId))
        expect(await bookingRow(db, bookingId)).toEqual(before)
        expect(before).toMatchObject({ status: 'payment_needed' })
      })
    }
  })

  it("a credit seat's move, the renewal failing meanwhile: Payment needed, with a pay-by, on its old session", async () => {
    await run('w92lmn-move-renewal-failed-meanwhile', async (context) => {
      const { db } = context
      const bookingId = await onCredit(context, '2026-11-10')
      const payment = await moving(context, bookingId)
      expect(await renewalFailed(db)).toMatchObject({ action: 'past_due', bookings_flagged: 0 })
      await givenUp(context, payment)
      const after = await bookingRow(db, bookingId)
      expect(after).toMatchObject({ status: 'payment_needed', redemption_source: 'membership_credit', on_membership: true, due: expect.any(String) as string })
      // W103: the failure couldn't name this booking (it was held then), so its customer is told of it now, once.
      expect(await db.query("SELECT recipient, details->'toPay'->'bookings' AS bookings FROM email_outbox WHERE kind = 'booking_payment_needed'")).toEqual([{ recipient: 'mo@example.com', bookings: [bookingId] }])
    })
  })

  it("a credit seat's move, the membership ended by Stripe meanwhile: Payment needed, with a pay-by", async () => {
    await run('w92lmn-move-membership-ended-meanwhile', async (context) => {
      const { db } = context
      const bookingId = await onCredit(context, '2026-12-10')
      const payment = await moving(context, bookingId)
      const [ended] = await db.query<{ data: Record<string, unknown> }>('SELECT public.membership_mark_cancelled_by_stripe($1) AS data', [SUBSCRIPTION])
      expect(ended?.data).toMatchObject({ action: 'cancelled', bookings_flagged: 0 })
      await givenUp(context, payment)
      expect(await bookingRow(db, bookingId)).toMatchObject({ status: 'payment_needed', redemption_source: 'membership_credit', on_membership: true, due: expect.any(String) as string })
      // W105 (item 4): the ending couldn't name this booking (it was held then), so its customer is told of it now, once.
      expect(await db.query("SELECT recipient, details->'toPay' AS pay FROM email_outbox WHERE kind = 'booking_payment_needed'")).toEqual([{ recipient: 'mo@example.com', pay: { bookings: [bookingId], because: 'ended' } }])
    })
  })

  it("a credit seat's move, the membership refunded in full meanwhile (cancelled, with no last day): Payment needed, as that refund left the member's other bookings", async () => {
    await run('w92lmn-move-membership-refunded-meanwhile', async (context) => {
      const { db } = context
      const bookingId = await onCredit(context, '2026-12-10')
      const payment = await moving(context, bookingId)
      // What a refund in full writes (orders/refund-lines.ts, cancelMembershipInR1): it can't see the booking while it is held.
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', addon_credits_remaining = 0, cancel_effective_date = NULL WHERE id = $1", [ID.membership])
      const [flagged] = await db.query<{ n: number }>("SELECT public.flag_uncovered_credit_bookings($1::uuid, ((now() AT TIME ZONE 'Europe/London')::date - 1)) AS n", [ID.membership])
      expect(flagged?.n).toBe(0)
      await givenUp(context, payment)
      expect(await bookingRow(db, bookingId)).toMatchObject({ status: 'payment_needed', redemption_source: 'membership_credit', on_membership: true, due: expect.any(String) as string })
    })
  })

  it("a credit seat's move, the membership as it was throughout: exactly as before the press", async () => {
    await run('w92lmn-move-unchanged', async (context) => {
      const { db } = context
      const bookingId = await onCredit(context, '2026-12-10')
      const before = await stateOf(db)
      await givenUp(context, await moving(context, bookingId))
      expect(await stateOf(db)).toEqual(before)
    })
  })

  it('a change the press wrote no membership status for (one open when this went live) is undone as it always was', async () => {
    await run('w92lmn-settle-old-record', async (context) => {
      const { db } = context
      const bookingId = await lapsed(context)
      const before = await bookingRow(db, bookingId)
      const payment = await settling(context, bookingId)
      await db.query("UPDATE pending_reader_payments SET snapshot = snapshot - 'old_membership_status' WHERE id = $1", [payment.pendingId])
      await renewalPaid(db)
      await givenUp(context, payment)
      expect(await bookingRow(db, bookingId)).toEqual(before)
    })
  })

  it('paid after all, the renewal paid meanwhile too: the booking stays paid for, on no credit', async () => {
    await run('w92lmn-settle-renewal-paid-and-paid', async (context) => {
      const { db, stripe } = context
      const bookingId = await lapsed(context)
      const payment = await settling(context, bookingId)
      await renewalPaid(db)
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect((await finish(payment.pendingId, MO)).body.data?.status).toBe('paid')
      expect(await bookingRow(db, bookingId)).toEqual({ status: 'confirmed', redemption_source: 'paid', on_membership: false, due: null })
    })
  })
})

describe("money back only as store credit (W92k, L-A5): a customer's cheaper move", () => {
  /** Sam's one seat at Peak (£25.50 on the card), to move to Core (£20). */
  const peakSeat = async ({ call }: ScenarioContext): Promise<string> =>
    ((await call('createOrder', {
      customerId: ID.customer,
      booking: { sessionId: ID.peakSession, guests: [{ name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01' }], redemptionSource: 'paid' },
      payment: { method: 'card' },
    })) as { bookingId: string }).bookingId

  it('the difference goes to their store credit, with no permission of staff’s asked and no card refund sent', async () => {
    await run('w92k-cheaper-move', async (context) => {
      const { db, stripe } = context
      const bookingId = await peakSeat(context)
      const answer = await moveBooking(db, bookingId, { newSessionId: ID.session, confirmed: true, figures: { amountDue: -5.5 } }, { ...asCustomer(ID.customer, stripe), canIssueRefunds: false })
      expect(answer).toMatchObject({ moved: true })
      expect(stripe.refundsSent).toEqual([])
      expect(await db.query("SELECT amount::text AS amount, staff_id, booking_id FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'refund'", [ID.customer])).toEqual([{ amount: '5.50', staff_id: null, booking_id: bookingId }])
      // Both rows say it was the customer, on the website: the claim, and the move's own.
      expect(await auditOf(db, 'booking.refund_claimed', bookingId)).toMatchObject([{ actor_type: 'customer', actor_id: ID.customer, details: { channel: 'customer', kind: 'move', method: 'credit' } }])
      expect(await auditOf(db, 'booking.move', bookingId)).toMatchObject([{ actor_type: 'customer', actor_id: ID.customer, details: { channel: 'customer', storeCreditRefunded: 5.5, cardRefunded: 0 } }])
    })
  })

  it('a card refund can’t be asked for: refused before Stripe is reached, with nothing moved', async () => {
    await run('w92k-card-refund-refused', async (context) => {
      const { db, stripe } = context
      const bookingId = await peakSeat(context)
      const before = await stateOf(db)
      const calls = stripe.calls.length
      const refused = await refusalOf(
        moveBooking(db, bookingId, { newSessionId: ID.session, confirmed: true, figures: { amountDue: -5.5 }, refundMethod: 'card' }, { ...asCustomer(ID.customer, stripe), canIssueRefunds: true })
      )
      // In its own words: the desk's says the method must be "card" or "credit", which is what was sent.
      expect(refused).toMatchObject({ code: 'VALIDATION', reason: 'refund_method_invalid', message: 'refundMethod can only be "credit" here: a customer gets their money back as store credit' })
      expect(await stateOf(db)).toEqual(before)
      expect([stripe.calls.length, stripe.refundsSent]).toEqual([calls, []])
    })
  })

  it("the quote the move answers is the customer's: all of it store credit, no card offered, and only for their own booking", async () => {
    await run('w92k-move-quote', async (context) => {
      const { db, stripe } = context
      const bookingId = await peakSeat(context)
      const options = { ...asCustomer(ID.customer, stripe), canIssueRefunds: false }
      const { quote } = await moveBooking(db, bookingId, { newSessionId: ID.session }, options)
      expect(quote).toMatchObject({ priceImpact: { amountDue: -5.5 }, cardRefundAvailable: false, refundParts: { card: 0, storeCredit: 5.5 } })
      // The desk's is as it was: the card that paid.
      expect(await quoteMove(db, bookingId, ID.session)).toMatchObject({ cardRefundAvailable: true, refundParts: { card: 5.5, storeCredit: 0 } })
      expect(await refusalOf(moveBooking(db, bookingId, { newSessionId: ID.session }, { ...options, actor: { type: 'customer', id: ID.member } }))).toMatchObject({ code: 'NOT_FOUND', reason: 'booking_not_found' })
    })
  })
})

describe("the desk while a customer is paying (W92k): told so, and nothing it can't do", () => {
  it("the booking's window, and every change to it, says a customer is paying on the website", async () => {
    await run('w92k-desk-held', async (context) => {
      const { db } = context
      const payment = await started(context, MOVE)
      const viewer = { channel: 'staff' as const, actor: { type: 'staff' as const, id: ID.staff, role: 'admin' as const, canManagePricing: true, canIssueRefunds: true } }
      expect((await getBookingDetail(db, payment.bookingId, viewer)).readerPaymentOpenMessage).toBe(WEBSITE_PAYMENT_OPEN_MESSAGE)
      const refused = await refusalOf(
        addGuestToBooking(db, payment.bookingId, { ...bea, payment: { method: 'cash', confirmedCashAmount: 20 }, figures: { amountDue: 20, toCollect: 20 } }, {
          actor: { type: 'staff', id: ID.staff },
          requestId: 'w92k-desk',
          canManagePricing: true,
          switchValue: ON,
        })
      )
      expect(refused).toMatchObject({ code: 'CONFLICT', reason: 'website_payment_open', message: WEBSITE_PAYMENT_OPEN_MESSAGE })
    })
  })

  it("with a payment of the desk's open beside it, the window and the change both keep the desk's words (no press makes the two: a booking holds one at a time)", async () => {
    await run('w92k-desk-beside', async (context) => {
      const { db } = context
      const payment = await started(context, MOVE)
      const viewer = { channel: 'staff' as const, actor: { type: 'staff' as const, id: ID.staff, role: 'admin' as const, canManagePricing: true, canIssueRefunds: true } }
      const words = async () => [
        (await getBookingDetail(db, payment.bookingId, viewer)).readerPaymentOpenMessage,
        (await refusalOf(addGuestToBooking(db, payment.bookingId, { ...bea, payment: { method: 'cash', confirmedCashAmount: 20 }, figures: { amountDue: 20, toCollect: 20 } }, { actor: { type: 'staff', id: ID.staff }, requestId: 'w92k-desk', canManagePricing: true, switchValue: ON }))).message,
      ]
      for (const marks of [{ method: 'reader', request_id: 'w92k' }, { method: 'card', request_id: 'w92k' }, { method: 'website' }, {}]) {
        const [beside] = await db.query<{ id: string }>(
          `INSERT INTO pending_reader_payments (flow, record_id, expected_amount, snapshot, status)
           SELECT 'settle', record_id, 5, jsonb_build_object('customer_id', snapshot->>'customer_id') || $2::jsonb, 'pending' FROM pending_reader_payments WHERE id = $1 RETURNING id`,
          [payment.pendingId, JSON.stringify(marks)]
        )
        expect([marks, await words()]).toEqual([marks, [READER_PAYMENT_OPEN_MESSAGE, READER_PAYMENT_OPEN_MESSAGE]])
        await db.query("UPDATE pending_reader_payments SET status = 'cancelled' WHERE id = $1", [beside?.id as string])
        expect(await words()).toEqual([WEBSITE_PAYMENT_OPEN_MESSAGE, WEBSITE_PAYMENT_OPEN_MESSAGE])
      }
    })
  })

  it("the customer's own cancel, from another tab: refused while their payment is open, in their words; then it gives back what they had really paid, the change's payment only once it went through", async () => {
    for (const bank of ['yes', 'no'] as const) {
      await run(`w92k-own-cancel-beside-${bank}`, async (context) => {
        const { db, stripe } = context
        const payment = await started(context, MOVE)
        const held = await stateOf(db)
        const sam = { customerId: ID.customer, authUserId: SAM, email: 'sam@example.com', loginEmail: 'sam@example.com' }
        const cancel = (storeCredit: number) => cancelCustomerBooking(db, payment.bookingId, { confirmed: { storeCredit } }, sam, 'w92k-own-cancel')
        expect(await quoteCustomerBookingCancel(db, payment.bookingId, sam)).toMatchObject({ canCancel: false, storeCredit: 0, blocked: { reason: 'website_payment_open', message: CUSTOMER_CANCEL_WORDS.paymentOpen } })
        for (const amount of [40, 51]) expect(await refusalOf(cancel(amount))).toMatchObject({ code: 'CONFLICT', reason: 'website_payment_open', message: CUSTOMER_CANCEL_WORDS.paymentOpen })
        expect(await stateOf(db)).toEqual(held)
        if (bank === 'yes') stripe.confirmCardPayment(payment.paymentIntentId)
        else stripe.declineCardPayment(payment.paymentIntentId)
        expect((await finish(payment.pendingId, SAM)).body.data?.status).toBe(bank === 'yes' ? 'paid' : 'not_paid')
        // £40 for the two seats, and the £11 the move took on top.
        expect((await cancel(bank === 'yes' ? 51 : 40)).answer).toMatchObject({ cancelled: true, storeCreditRefunded: bank === 'yes' ? 51 : 40 })
        expect(stripe.refundsSent).toEqual([])
      })
    }
  })

  it("the stuck list names it a customer's payment, never a reader's; once reconcile has left it a day with the bank, a person can close it and a late success is refunded", async () => {
    await run('w92k-stuck', async (context) => {
      const { db, stripe } = context
      const payment = await started(context, SETTLE)
      stripe.markProcessing(payment.paymentIntentId)
      minutesOn(16)
      const waiting = (await stuckList(db)).flows.find((flow) => flow.pendingId === payment.pendingId)
      expect(waiting).toMatchObject({ flow: 'settle', recordId: payment.bookingId, amount: 15, reason: 'waiting' })
      expect(waiting?.words).toMatch(/^A customer is paying for this booking change on the website\./)
      expect(waiting?.words).toContain(STUCK_WORDS['waiting'])
      expect(waiting?.close).toBeUndefined()
      await runReconcile(context)
      minutesOn(25 * 60)
      const stuck = (await stuckList(db)).flows.find((flow) => flow.pendingId === payment.pendingId)
      expect(stuck).toMatchObject({ reason: 'payment_processing', close: { kind: 'held_flow', orderId: payment.pendingId } })
      const closed = await closeStuckItem(db, { kind: 'held_flow', orderId: payment.pendingId, reason: 'Checked in Stripe by hand' }, { actor: { type: 'staff', id: ID.staff }, requestId: 'w92k-close' })
      expect(closed).toMatchObject({ closed: true, kind: 'held_flow' })
      expect((await stateOf(db))['bookings']).toEqual((payment.before as Record<string, unknown>)['bookings'])
      // The close has the payment watched, so the bank's late yes is refunded whether or not Stripe's notice arrives.
      expect(await auditOf(db, 'reader_payment.payment_watched', payment.pendingId)).toMatchObject([{ details: { state: 'watching', paymentIntentId: payment.paymentIntentId } }])
      stripe.confirmCardPayment(payment.paymentIntentId)
      await runReconcile(context)
      await runReconcile(context)
      expect(stripe.refundedByIntent.get(payment.paymentIntentId)).toBe(1500)
      expect(refundsOf(stripe, payment.paymentIntentId)).toHaveLength(1)
    })
  })
})
