import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PlaceOrderOutput } from '@/contracts'
import { POST as cancelRoute } from '@/app/api/v1/staff/bookings/[bookingId]/cancel-and-refund/route'
import { POST as cancelQuoteRoute } from '@/app/api/v1/staff/bookings/[bookingId]/cancel-and-refund/quote/route'
import { POST as guestsRoute } from '@/app/api/v1/staff/bookings/[bookingId]/guests/route'
import { POST as removeRoute } from '@/app/api/v1/staff/bookings/addon-lines/[lineId]/remove/route'
import { POST as closeRoute } from '@/app/api/v1/staff/orders/stuck/close/route'
import type { Db } from '@/server/db'
import { addonCreditPeriodOverNote } from '@/server/rules/bookings/failure-messages'
import { CLOSE_WORDS } from '@/server/rules/orders/close-stuck'
import { reconcile, SCHEDULED_LIMITS } from '@/server/rules/orders/reconcile'
import { insert } from '@/server/rules/testing/database'
import { ID, mo, paidSeat, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { BOOKING_KINDS_ON } from '@/server/rules/testing/sweep/booking-presses'
import { asTheDeskCouldBeforeWQ118 } from '@/server/rules/testing/sweep/old-states'
import { orderInput, postOrder, postReaderStep, withQuotedCardFigure, type OrderAnswer } from '@/server/rules/testing/sweep/order-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { getCustomerCreditOptions } from './credit-options'

// Brief W92c2 (WQ201, Wayne 4 Dec 2026): add-on credits through the Worker's own routes, on the replay's live schema
// (which carries migration 042). A spend takes the month's own add-on credits first, then the bonus staff gave, line
// by line, and each line records the month its credits were for and how many were bonus. Every way credits go back
// (Remove add-on; Cancel & Refund, and its undo when the card refund is refused; Add Guest's undo; a New Order undone;
// a reader order cancelled; a held order closed by hand) gives each part back where it came from: the bonus part to
// the bonus always, the month's part only while the month's credits are still the ones it was spent from (a credit
// spent last month and given back this month is gone, as a session credit is). The replay's clock is 10 Nov 2026 09:00,
// Mo's renewal day; the seed's session is 12 Nov 10:00. Each test here fails on the code before W92c2.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const KEY = 'test-staff-api-key'
let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())

/** Two more public sessions, so Mo can book more than one day (one booking a day). */
const DAY15 = '10000000-0000-4000-8000-0000000092d1'
const DAY16 = '10000000-0000-4000-8000-0000000092d2'
/** Mo's credit period before the seed's (10 Oct to 9 Nov). */
const LAST_MONTH = '10000000-0000-4000-8000-0000000092d3'

/**
 * Mo's plan gives 1 add-on credit a month; Mo holds `own` of this month's (for the seed's period, as migration 042's
 * top-up names it) and `bonus` the club gave.
 */
const holding = (own: number, bonus: number) => async (seedDb: Db) => {
  await seedDb.query('UPDATE membership_plans SET addons_included = 1 WHERE id = $1', [ID.plan])
  await seedDb.query('UPDATE customer_memberships SET addon_credits_remaining = $2, bonus_addon_credits = $3, addon_credits_period_id = $4 WHERE id = $1', [ID.membership, own, bonus, ID.creditPeriod])
  const session = { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band }
  await insert(seedDb, 'sessions', { ...session, id: DAY15, start_time: '2026-11-15 10:00:00+00', end_time: '2026-11-15 11:00:00+00' })
  await insert(seedDb, 'sessions', { ...session, id: DAY16, start_time: '2026-11-16 10:00:00+00', end_time: '2026-11-16 11:00:00+00' })
}
/**
 * As `holding`, but the credits are last month's: the hourly job hasn't given this month's period yet this morning (it
 * does in `newMonthStarts`, which tops the month's credits up to the plan's one).
 */
const lastMonths = (own: number, bonus: number) => async (seedDb: Db) => {
  await holding(own, bonus)(seedDb)
  await seedDb.query('DELETE FROM membership_credit_periods WHERE id = $1', [ID.creditPeriod])
  await insert(seedDb, 'membership_credit_periods', { id: LAST_MONTH, membership_id: ID.membership, period_start: '2026-10-10', period_end: '2026-11-09', credits_allocated: 4 })
  await seedDb.query('UPDATE customer_memberships SET addon_credits_period_id = $2 WHERE id = $1', [ID.membership, LAST_MONTH])
}
/** The hourly job's allocation on Mo's renewal day (migration 042's function): this month's period and its add-on credits. */
const newMonthStarts = async () => void (await db.query('SELECT public.allocate_membership_credit_periods()'))
const thisMonth = async () => (await db.query<{ id: string }>("SELECT id FROM membership_credit_periods WHERE membership_id = $1 AND period_start = '2026-11-10'", [ID.membership]))[0]?.id

async function onMo(prepare: (seedDb: Db) => Promise<void>, work: (stripe: FakeStripe) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92c2 add-on credits',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await prepare(seedDb)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        try {
          await work(stripe)
        } finally {
          replayStripe.current = null
        }
      },
    },
    (_db, stripe) => ({ name: 'test', call: async () => stripe })
  )
}

/** Mo's add-on credits: the month's own, the bonus, and the credit period the month's own are for. */
const mos = async () =>
  (
    await db.query<{ own: number; bonus: number; period: string | null }>(
      'SELECT addon_credits_remaining AS own, bonus_addon_credits AS bonus, addon_credits_period_id AS period FROM customer_memberships WHERE id = $1',
      [ID.membership]
    )
  )[0]
/** A booking's add-on lines: what each holds of the credits, and where they came from. */
const lines = (bookingId: string) =>
  db.query<{ id: string; addon: string; quantity: number; bonus: number; period: string | null; removed: boolean }>(
    `SELECT l.id, a.name AS addon, l.quantity, l.bonus_credits_used AS bonus, l.addon_credits_period_id AS period, l.removed_at IS NOT NULL AS removed
     FROM addon_order_lines l JOIN addons a ON a.id = l.addon_id WHERE l.booking_id = $1 ORDER BY l.created_at, l.id`,
    [bookingId]
  )

const onCredit = (addonId: string, quantity: number) => ({ addonId, quantity, redemptionSource: 'membership_credit', membershipId: ID.membership })
/** Mo's paid seat on `sessionId` with `addons`. */
const seat = (addons: unknown[], sessionId: string = ID.session) => ({ booking: { ...paidSeat([mo]), sessionId, addons } })
/** Mo's New Order on the saved card (or `method`), the quote's figure confirmed, as the screen presses it. */
const order = async (basket: Record<string, unknown>, method = 'card') => {
  vi.setSystemTime(Date.now() + 1000)
  return postOrder(await withQuotedCardFigure(orderInput({ customerId: ID.member, payment: { method }, ...basket })))
}
const placed = (answer: OrderAnswer): PlaceOrderOutput & { bookingId: string } => {
  if (!answer.body.ok) throw new Error(`refused: ${JSON.stringify(answer.body.error)}`)
  return answer.body.data as PlaceOrderOutput & { bookingId: string }
}

type Answer = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } } }
async function post<P extends Record<string, string>>(
  route: (request: Request, context: { params: Promise<P> }) => Promise<Response>,
  url: string,
  params: P,
  body: unknown
): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  const before = process.env.ORDER_SWITCH
  process.env.ORDER_SWITCH = BOOKING_KINDS_ON
  try {
    const response = await route(
      new Request(`https://worker.test${url}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve(params) }
    )
    return { status: response.status, body: (await response.json()) as Answer['body'] }
  } finally {
    if (before === undefined) delete process.env.ORDER_SWITCH
    else process.env.ORDER_SWITCH = before
  }
}
/** Remove add-on on a credit line (no money to give back). */
const remove = (lineId: string) => post(removeRoute, `/api/v1/staff/bookings/addon-lines/${lineId}/remove`, { lineId }, { refund: 'none', confirmed: { refund: 0 } })
/** Cancel & Refund to the card with `addonLineIds` ticked, at the quote's figures, as the dialog presses it. */
async function cancel(bookingId: string, addonLineIds: string[]): Promise<Answer> {
  const url = `/api/v1/staff/bookings/${bookingId}/cancel-and-refund`
  const quote = (await post(cancelQuoteRoute, `${url}/quote`, { bookingId }, { addonLineIds })).body.data as { refund: number; addonsRefund: number }
  return post(cancelRoute, url, { bookingId }, { refundMethod: 'card', addonLineIds, confirmed: { refund: quote.refund, addonsRefund: quote.addonsRefund } })
}
const addGuest = (bookingId: string, body: Record<string, unknown>) => post(guestsRoute, `/api/v1/staff/bookings/${bookingId}/guests`, { bookingId }, body)
/** The cancel's claim's record of each add-on line it gave credits back for. */
const claimedAddons = async (bookingId: string) =>
  (
    (
      await db.query<{ details: { kind?: string; cancel?: { addons?: unknown[] } } }>(
        "SELECT details FROM audit_log WHERE entity_type = 'booking' AND entity_id = $1 AND action = 'booking.refund_claimed' ORDER BY at, ctid",
        [bookingId]
      )
    ).find((row) => row.details.kind === 'cancel')?.details.cancel?.addons ?? []
  )
type Closed = { ok: boolean; data: { closed: boolean; message: string; givenBack: string[]; leftAsFound: string[] } }
/** W92c2a: the Orders page's close of a held order, as staff press it. */
async function closeHeld(orderId: string, reason: string): Promise<Closed> {
  const response = await closeRoute(
    new Request('https://worker.test/api/v1/staff/orders/stuck/close', {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'held_order', orderId, reason }),
    })
  )
  return (await response.json()) as Closed
}
/** W92c2a: the order's latest `action` row's details (rows written back to back share `at`: `ctid` is write order). */
const recordOf = async (action: string, orderId: string) =>
  (
    await db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = $1 AND entity_type = 'order' AND entity_id = $2 ORDER BY at DESC, ctid DESC LIMIT 1", [
      action,
      orderId,
    ])
  )[0]?.details

describe("W92c2 (WQ201): a spend takes the month's own add-on credits first, then the bonus", () => {
  it("New Order: line by line, the month's own first, then the bonus; each line records the month its credits were for and its bonus ones; more than both together is refused, nothing taken; the desk's picker offers both together", async () => {
    await onMo(holding(1, 3), async () => {
      expect((await getCustomerCreditOptions(db, ID.member)).membershipsWithAddonCredit).toEqual([expect.objectContaining({ id: ID.membership, addon_credits_remaining: 4 })])
      // A towel (the month's one) and two robes (two of the bonus).
      const first = placed(await order(seat([onCredit(ID.addon, 1), onCredit(ID.robe, 2)])))
      expect(await lines(first.bookingId)).toEqual([
        expect.objectContaining({ addon: 'Towel', quantity: 1, bonus: 0, period: ID.creditPeriod }),
        expect.objectContaining({ addon: 'Robe', quantity: 2, bonus: 2, period: ID.creditPeriod }),
      ])
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      // Two more towels with one bonus credit left: refused, and nothing is taken.
      const refused = await order(seat([onCredit(ID.addon, 2)], DAY15))
      expect(refused.body).toMatchObject({ ok: false, error: { details: { reason: 'insufficient_addon_membership_credit' } } })
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      // One: the last bonus credit.
      const last = placed(await order(seat([onCredit(ID.addon, 1)], DAY16)))
      expect(await lines(last.bookingId)).toEqual([expect.objectContaining({ quantity: 1, bonus: 1, period: ID.creditPeriod })])
      expect(await mos()).toEqual({ own: 0, bonus: 0, period: ID.creditPeriod })
      expect((await getCustomerCreditOptions(db, ID.member)).membershipsWithAddonCredit).toEqual([])
    })
  })

  it("Add Guest: an add-on on credit takes the month's own first, then the bonus, and records it; declined on the card, its undo gives each part back where it came from", async () => {
    await onMo(holding(1, 2), async (stripe) => {
      const { bookingId } = placed(await order(seat([])))
      const twoTowels = { addons: [{ ...onCredit(ID.addon, 2) }] }
      expect((await addGuest(bookingId, twoTowels)).body.data).toMatchObject({ added: true, guest: null })
      expect(await lines(bookingId)).toEqual([expect.objectContaining({ quantity: 2, bonus: 1, period: ID.creditPeriod })])
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      // A guest with a towel on the last bonus credit, on the saved card: declined, so the whole press is undone.
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      const guest = { guestName: 'Bea Guest', guestEmail: 'bea@example.com', guestsOver18Confirmed: true }
      const declined = await addGuest(bookingId, { ...guest, addons: [onCredit(ID.addon, 1)], payment: { method: 'card' }, figures: { amountDue: 20, toCollect: 20 } })
      expect(declined.status).toBe(402)
      const flow = (await db.query<{ status: string; snapshot: { addon_credits?: unknown[] } }>('SELECT status, snapshot FROM pending_reader_payments WHERE record_id = $1', [bookingId]))[0]
      expect(flow).toMatchObject({ status: 'cancelled', snapshot: { addon_credits: [{ membership_id: ID.membership, quantity: 1, from_bonus: 1, period_id: ID.creditPeriod }] } })
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      expect(await lines(bookingId)).toHaveLength(1)
    })
  })
})

describe("W92c2 (WQ201): credits go back where they came from; last month's own credits don't come back once this month's have started", () => {
  it("Remove add-on within the month: the month's part to the month's credits, the bonus part to the bonus", async () => {
    await onMo(holding(1, 2), async () => {
      const { bookingId } = placed(await order(seat([onCredit(ID.addon, 2)])))
      const [towels] = await lines(bookingId)
      expect(towels).toMatchObject({ quantity: 2, bonus: 1, period: ID.creditPeriod })
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      expect((await remove(towels?.id ?? '')).body.data).toMatchObject({ removed: true, creditsReturned: 2, notes: [] })
      expect(await mos()).toEqual({ own: 1, bonus: 2, period: ID.creditPeriod })
    })
  })

  it("Remove add-on once this month's credits have started: last month's own credit isn't given back (the words say why), a bonus one is", async () => {
    await onMo(lastMonths(1, 1), async () => {
      // Last month: a towel on its own credit, then a robe on the bonus one.
      const first = placed(await order(seat([onCredit(ID.addon, 1)])))
      const second = placed(await order(seat([onCredit(ID.robe, 1)], DAY15)))
      const [towel] = await lines(first.bookingId)
      const [robe] = await lines(second.bookingId)
      expect([towel, robe]).toEqual([expect.objectContaining({ bonus: 0, period: LAST_MONTH }), expect.objectContaining({ bonus: 1, period: LAST_MONTH })])
      expect(await mos()).toEqual({ own: 0, bonus: 0, period: LAST_MONTH })
      // The month turns: the plan's one credit for this month.
      await newMonthStarts()
      const now = await thisMonth()
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      expect((await remove(towel?.id ?? '')).body.data).toMatchObject({ removed: true, creditsReturned: 0, notes: [addonCreditPeriodOverNote('Towel')] })
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      expect((await remove(robe?.id ?? '')).body.data).toMatchObject({ removed: true, creditsReturned: 1, notes: [] })
      expect(await mos()).toEqual({ own: 1, bonus: 1, period: now })
    })
  })

  it("Cancel & Refund within the month: the towels' credits back where they came from; a refused card refund undoes it, taking each part back from where it went (the claim says where)", async () => {
    await onMo(holding(1, 2), async (stripe) => {
      const { bookingId } = placed(await order(seat([onCredit(ID.addon, 2)])))
      const [towels] = await lines(bookingId)
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      stripe.failNext('refunds.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      expect((await cancel(bookingId, [towels?.id ?? ''])).status).toBe(402)
      expect(await claimedAddons(bookingId)).toEqual([expect.objectContaining({ creditsReturned: 2, bonusReturned: 1, periodId: ID.creditPeriod, membershipId: ID.membership })])
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      expect((await cancel(bookingId, [towels?.id ?? ''])).body.data).toMatchObject({ cancelled: true, addons: { creditsReturned: 2, notes: [] } })
      expect(await mos()).toEqual({ own: 1, bonus: 2, period: ID.creditPeriod })
    })
  })

  it("Cancel & Refund once this month's credits have started: last month's own credit isn't given back, in the same words, and the line has nothing back", async () => {
    await onMo(lastMonths(1, 0), async () => {
      const { bookingId } = placed(await order(seat([onCredit(ID.addon, 1)])))
      const [towel] = await lines(bookingId)
      await newMonthStarts()
      const now = await thisMonth()
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      expect((await cancel(bookingId, [towel?.id ?? ''])).body.data).toMatchObject({ cancelled: true, addons: { creditsReturned: 0, notes: [addonCreditPeriodOverNote('Towel')] } })
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      expect((await db.query<{ refund_method: string | null }>('SELECT refund_method FROM addon_order_lines WHERE id = $1', [towel?.id]))[0]?.refund_method).toBe('none')
    })
  })

  it("a New Order on the saved card, declined: its undo gives each line's credits back where they came from; its record is as before (one figure per membership)", async () => {
    await onMo(holding(1, 2), async (stripe) => {
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      const answer = await order(seat([onCredit(ID.addon, 1), onCredit(ID.robe, 2)]))
      expect(answer.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_FAILED', details: { reason: 'charge_failed' } } })
      expect(await mos()).toEqual({ own: 1, bonus: 2, period: ID.creditPeriod })
      const undo = (await db.query<{ details: { parts: { addon_credits: unknown } } }>("SELECT details FROM audit_log WHERE action = 'order.undo'"))[0]
      expect(undo?.details.parts.addon_credits).toEqual([{ membership_id: ID.membership, quantity: 3 }])
    })
  })

  it('a reader order cancelled at the reader: the same', async () => {
    await onMo(holding(1, 2), async () => {
      const pending = placed(await order(seat([onCredit(ID.addon, 1), onCredit(ID.robe, 2)]), 'reader'))
      expect(pending.status).toBe('pending_reader')
      expect(await mos()).toEqual({ own: 0, bonus: 0, period: ID.creditPeriod })
      expect((await postReaderStep('cancel', pending.orderId)).body).toMatchObject({ ok: true, data: { cancelled: true } })
      expect(await mos()).toEqual({ own: 1, bonus: 2, period: ID.creditPeriod })
    })
  })

  it("a reader order cancelled once this month's credits have started: last month's own credit stays gone, the bonus one comes back", async () => {
    await onMo(lastMonths(1, 1), async () => {
      const pending = placed(await order(seat([onCredit(ID.addon, 2)]), 'reader'))
      expect(await lines(pending.bookingId)).toEqual([expect.objectContaining({ quantity: 2, bonus: 1, period: LAST_MONTH })])
      expect(await mos()).toEqual({ own: 0, bonus: 0, period: LAST_MONTH })
      await newMonthStarts()
      const now = await thisMonth()
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      expect((await postReaderStep('cancel', pending.orderId)).body).toMatchObject({ ok: true, data: { cancelled: true } })
      expect(await mos()).toEqual({ own: 1, bonus: 1, period: now })
    })
  })

  it('a held order closed by hand: the booking nobody changed is given back with its credits, each part where it came from', async () => {
    await onMo(holding(1, 2), async (stripe) => {
      // Mo's seat on DAY15 on their session credit, and a paid seat on DAY16 with two towels on add-on credit; both
      // charge attempts unanswered (held).
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      const held = await order({
        bookings: [
          { sessionId: DAY15, guests: [mo], redemptionSource: 'membership_credit', membershipId: ID.membership, lineId: 'b-1' },
          { sessionId: DAY16, guests: [mo], redemptionSource: 'paid', addons: [onCredit(ID.addon, 2)], lineId: 'b-2' },
        ],
      })
      expect(held.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
      expect(await mos()).toEqual({ own: 0, bonus: 1, period: ID.creditPeriod })
      const orderId = (await db.query<{ id: string }>("SELECT id FROM orders WHERE payment_status = 'pending'"))[0]?.id ?? ''
      const creditBooking = (await db.query<{ id: string }>('SELECT id FROM bookings WHERE session_id = $1', [DAY15]))[0]?.id
      // 16 minutes on, the credit booking cancelled at the desk (as it could before WQ118): reconcile leaves the order.
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const desk = workerSide()(db, stripe)
      expect(await asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('cancelCreditBooking', { bookingId: creditBooking }))).toMatchObject({ cancelled: true })
      replayStripe.current = stripe
      expect(await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: 'w92c2-close', ...SCHEDULED_LIMITS })).toMatchObject({ items: [{ id: orderId, outcome: 'left' }] })
      const response = await closeRoute(
        new Request('https://worker.test/api/v1/staff/orders/stuck/close', {
          method: 'POST',
          headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'held_order', orderId, reason: 'The customer never paid; one session cancelled at the desk.' }),
        })
      )
      const closed = (await response.json()) as { ok: boolean; data: { givenBack: string[] } }
      expect(closed).toMatchObject({ ok: true })
      expect(closed.data.givenBack).toContain('booking 2 of 2, which nobody had changed: its places, pass session and add-ons given back, and the booking removed')
      expect(await mos()).toEqual({ own: 1, bonus: 2, period: ID.creditPeriod })
      // W92c2a: every credit went back, so the record is as before.
      expect(await recordOf('order.close', orderId)).not.toHaveProperty('addonCreditsBack')
    })
  })

  // Brief W92c2a (the W92c2 review's should-fix 3): a held order can sit for days. Closed by hand once the member's new
  // month has started, it gives back the bonus part of a credit line but not last month's own part (as Remove add-on
  // and Cancel & Refund do), and it says so and records what went back, in both of its paths.
  it("W92c2a: a held order closed by hand once this month's credits have started: last month's own credit stays gone, the bonus one comes back, and the close says so and records what went back", async () => {
    await onMo(lastMonths(1, 1), async (stripe) => {
      // Mo's paid seat on DAY15, and a paid seat on DAY16 with two towels on add-on credit (last month's own one and
      // the bonus one); both charge attempts unanswered (held).
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      const held = await order({
        bookings: [
          { sessionId: DAY15, guests: [mo], redemptionSource: 'paid', lineId: 'b-1' },
          { sessionId: DAY16, guests: [mo], redemptionSource: 'paid', addons: [onCredit(ID.addon, 2)], lineId: 'b-2' },
        ],
      })
      expect(held.body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
      expect(await mos()).toEqual({ own: 0, bonus: 0, period: LAST_MONTH })
      const orderId = (await db.query<{ id: string }>("SELECT id FROM orders WHERE payment_status = 'pending'"))[0]?.id ?? ''
      const first = (await db.query<{ id: string }>('SELECT id FROM bookings WHERE session_id = $1', [DAY15]))[0]?.id ?? ''
      const second = (await db.query<{ id: string }>('SELECT id FROM bookings WHERE session_id = $1', [DAY16]))[0]?.id ?? ''
      expect(await lines(second)).toEqual([expect.objectContaining({ quantity: 2, bonus: 1, period: LAST_MONTH })])
      // 16 minutes on, a towel paid in cash added to booking 1 at the desk (as it could before WQ118): reconcile leaves
      // the order for a person.
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const desk = workerSide()(db, stripe)
      const towel = { bookingId: first, addons: [{ addonId: ID.addon, quantity: 1 }], payment: { method: 'cash' } }
      expect(await asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('addBookingGuest', towel))).toMatchObject({ added: true })
      replayStripe.current = stripe
      expect(await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: 'w92c2a-close', ...SCHEDULED_LIMITS })).toMatchObject({
        items: [{ id: orderId, outcome: 'left', reason: 'changed_since' }],
      })
      // Mo's new month starts before staff close it.
      await newMonthStarts()
      const now = await thisMonth()
      expect(await mos()).toEqual({ own: 1, bonus: 0, period: now })
      const closed = await closeHeld(orderId, 'The customer never paid; a towel paid at the desk.')
      expect(closed).toMatchObject({ ok: true, data: { closed: true, message: CLOSE_WORDS.held_order } })
      expect(closed.data.givenBack).toEqual([
        'booking 2 of 2, which nobody had changed: its places, pass session and add-ons given back, and the booking removed',
        "last month's add-on credit for Towel couldn't be given back",
      ])
      expect(await mos()).toEqual({ own: 1, bonus: 1, period: now })
      const record = await recordOf('order.close', orderId)
      expect(record?.['addonCreditsBack']).toEqual([{ addon: 'Towel', membershipId: ID.membership, credits: 2, periodBack: 0, bonusBack: 1 }])
      expect(record?.['givenBack']).toEqual(closed.data.givenBack)
      expect(record?.['removed']).not.toHaveProperty('addon_credit_lines')
    })
  })

  it("W92c2a: the same with nothing changed by the time of the close (marked a no-show and back): the close is the one undo, which gives back all but last month's own credit, says so, and records what went back", async () => {
    await onMo(lastMonths(1, 1), async (stripe) => {
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      expect((await order(seat([onCredit(ID.addon, 2)], DAY16))).body).toMatchObject({ ok: false, error: { code: 'PAYMENT_UNCONFIRMED' } })
      const orderId = (await db.query<{ id: string }>("SELECT id FROM orders WHERE payment_status = 'pending'"))[0]?.id ?? ''
      const bookingId = (await db.query<{ id: string }>('SELECT id FROM bookings WHERE session_id = $1', [DAY16]))[0]?.id ?? ''
      // 16 minutes on, marked a no-show at the desk (as it could before WQ118): reconcile leaves the order for a person.
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const desk = workerSide()(db, stripe)
      const status = (to: string) => asTheDeskCouldBeforeWQ118(db, orderId, () => desk.call('setBookingStatus', { bookingId, status: to }))
      expect(await status('no-show')).toMatchObject({ status: 'no-show' })
      replayStripe.current = stripe
      expect(await reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: 'w92c2a-undo', ...SCHEDULED_LIMITS })).toMatchObject({
        items: [{ id: orderId, outcome: 'left', reason: 'changed_since' }],
      })
      // Put back, so by the close nothing is changed; then Mo's new month starts.
      expect(await status('confirmed')).toMatchObject({ status: 'confirmed' })
      await newMonthStarts()
      const now = await thisMonth()
      const closed = await closeHeld(orderId, 'The customer never paid.')
      expect(closed).toMatchObject({ ok: true })
      expect(closed.data).toEqual({
        kind: 'held_order',
        orderId,
        closed: true,
        message: CLOSE_WORDS.held_order,
        givenBack: ['everything else the order held (its places, stock, credit and gift card use)', "last month's add-on credit for Towel couldn't be given back"],
        leftAsFound: [],
      })
      expect(await mos()).toEqual({ own: 1, bonus: 1, period: now })
      expect(await db.query('SELECT id FROM orders WHERE id = $1', [orderId])).toEqual([])
      const undo = await recordOf('order.undo', orderId)
      expect(undo?.['addonCreditsBack']).toEqual([{ addon: 'Towel', membershipId: ID.membership, credits: 2, periodBack: 0, bonusBack: 1 }])
      expect(undo?.['removed']).not.toHaveProperty('addon_credit_lines')
    })
  })
})
