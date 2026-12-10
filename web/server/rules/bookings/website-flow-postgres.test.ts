import type Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { finaliseFlowInTransaction, readFlow, undoFlowInTransaction } from '@/server/rules/orders/reader-flow'
import { reconcile } from '@/server/rules/orders/reconcile'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { moveBooking } from './move'
import { settleBooking } from './settle'
import { finishWebsiteFlow, type WebsiteFlowOutcome, type WebsiteFlowPayment } from './website-flow'

// Brief W92k on real Postgres 17.6, each Worker client on its own connection: a change a customer pays for in the browser,
// finished by the page, Stripe's notice and the 5-minute check at once. Whatever the order, it is finished once or undone
// once, and a payment that came too late is refunded once. The races that hold one side open do so until Postgres reports
// the other waiting on it, so none can pass by timing; the others run free, 20 rounds each. (PGlite is one connection, so
// website-flow.test.ts can only have them follow one another.)
//
// The change is a Settle (a lapsed £20 seat: £5 of the customer's store credit, £15 in the browser), pressed by the rule
// itself as the customer. Move and Add Guest end in the same two transactions.

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let serviceType: string
let staffId: string

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  serviceType = await fixtures.serviceType(first)
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92k-race@example.com' })
  // W92lmn: a customer moves only to a session the website can sell: up to the date sessions are made up to.
  await first.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2035-12-31')")
})
afterAll(() => pg.stop())

const SYSTEM = { type: 'system' as const, id: null }
const ON = 'website_flows,booking_changes'

/** A session time no other test has used: sessions are unique by service type and start. */
let minutes = 0
function nextSlot(): { start_time: string; end_time: string } {
  minutes += 90
  const start = new Date(Date.UTC(2033, 0, 1) + minutes * 60_000)
  return { start_time: start.toISOString(), end_time: new Date(start.getTime() + 60 * 60_000).toISOString() }
}
const newStripe = () => new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })

async function blockedBy(holder: number): Promise<number> {
  const giveUpAt = Date.now() + 4_000
  while (Date.now() < giveUpAt) {
    const rows = await pg.admin.unsafe<{ pid: number }[]>('SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [holder])
    if (rows[0]) return rows[0].pid
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Nothing waited on the holder.')
}

/** `work` inside a transaction on `db`, held open after it until finished. */
async function holding<T>(db: Db, work: (tx: Tx) => Promise<T>) {
  const release = deferred()
  let announce: (value: { pid: number; result: T }) => void = () => {}
  const ready = new Promise<{ pid: number; result: T }>((resolve) => {
    announce = resolve
  })
  const done = db.transaction(async (tx) => {
    const result = await work(tx)
    announce({ pid: (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid as number, result })
    await release.promise
  })
  const { pid, result } = await Promise.race([ready, done.then(() => Promise.reject(new Error('The holder ended early.')))])
  return {
    pid,
    result,
    async finish() {
      release.resolve()
      await done
    },
  }
}

interface Seat {
  bookingId: string
  customerId: string
}

/** A member's £20 seat whose credit lapsed, £10 in store credit, and a saved card. */
async function lapsedSeat(stripe: FakeStripe): Promise<Seat> {
  const stripeCustomer = `cus_${crypto.randomUUID().slice(0, 8)}`
  stripe.addCustomer(stripeCustomer)
  const customerId = await fixtures.customer(first, { stripe_customer_id: stripeCustomer, saved_payment_method_id: 'pm_saved', store_credit_balance: '10' })
  const slot = nextSlot()
  const sessionId = await fixtures.session(first, { service_type_id: serviceType, total_booked: 1, ...slot })
  const bookingId = await fixtures.booking(first, { session_id: sessionId, customer_id: customerId, price_paid: '0', status: 'payment_needed', redemption_source: 'membership_credit', ...slot })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Mo Member', unit_price: '20', pay_by: 'membership_credit' })
  return { bookingId, customerId }
}

/** The customer's own press, as W92n's route will make it. */
const press = (db: Db, stripe: FakeStripe, { bookingId, customerId }: Seat) =>
  settleBooking(db, bookingId, { payment: { method: 'website', storeCredit: { amount: 5 } }, figures: { amountDue: 20, toCollect: 15 } }, { actor: { type: 'customer', id: customerId }, requestId: 'w92k-race-press', switchValue: ON, stripe: () => stripe })

async function pressed(stripe: FakeStripe): Promise<Seat & WebsiteFlowPayment> {
  const seat = await lapsedSeat(stripe)
  const payment = (await press(first, stripe, seat)).websitePayment
  if (!payment) throw new Error('The press answered no payment.')
  return { ...seat, ...payment }
}

const page = (db: Db, stripe: FakeStripe, { pendingId, customerId }: { pendingId: string; customerId: string }) =>
  finishWebsiteFlow(db, stripe, pendingId, { actor: { type: 'customer', id: customerId }, requestId: 'w92k-race-page', caller: 'page', ownedBy: customerId })
const notice = (db: Db, stripe: FakeStripe, { pendingId, paymentIntentId }: { pendingId: string; paymentIntentId: string }) =>
  finishWebsiteFlow(db, stripe, pendingId, { actor: SYSTEM, requestId: 'w92k-race-notice', caller: 'webhook', paymentIntentId })
const check = (db: Db, stripe: FakeStripe) => reconcile(db, stripe, { actor: SYSTEM, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000, orderSwitch: ON })
const pastTheWindow = (pendingId: string) => first.query("UPDATE pending_reader_payments SET created_at = created_at - interval '20 minutes' WHERE id = $1", [pendingId])

const told = (outcome: WebsiteFlowOutcome): string => ('reason' in outcome ? outcome.reason : outcome.status)
const audits = async (action: string, entityId: string) => (await first.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND entity_id = $2', [action, entityId]))[0]?.n
const bookingOf = async ({ bookingId }: Seat) => (await first.query<{ status: string; price_paid: string }>('SELECT status, price_paid::text AS price_paid FROM bookings WHERE id = $1', [bookingId]))[0]
const creditOf = async ({ customerId }: Seat) => (await first.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1', [customerId]))[0]?.balance
const ordersOf = async ({ customerId }: Seat) => first.query<{ order_source: string; total: string; intent: string | null }>('SELECT order_source, order_total::text AS total, stripe_payment_intent_id AS intent FROM orders WHERE customer_id = $1', [customerId])

/** Finished once: confirmed, one £15 online order for this payment, the store credit spent once, nothing refunded. */
async function paidOnce(stripe: FakeStripe, flow: Seat & WebsiteFlowPayment): Promise<void> {
  expect((await readFlow(first, flow.pendingId))?.status).toBe('finalised')
  expect([await audits('reader_payment.finalise', flow.pendingId), await audits('reader_payment.cancel', flow.pendingId)]).toEqual([1, 0])
  expect(await bookingOf(flow)).toEqual({ status: 'confirmed', price_paid: '20.00' })
  expect(await ordersOf(flow)).toEqual([{ order_source: 'online', total: '15.00', intent: flow.paymentIntentId }])
  expect(await creditOf(flow)).toBe('5.00')
  expect([stripe.netPence, stripe.refundsSent]).toEqual([1500, []])
}

/** Undone once: awaiting payment again, the £5 back once, no order. */
async function undoneOnce(flow: Seat & WebsiteFlowPayment): Promise<void> {
  expect((await readFlow(first, flow.pendingId))?.status).toBe('cancelled')
  expect([await audits('reader_payment.finalise', flow.pendingId), await audits('reader_payment.cancel', flow.pendingId)]).toEqual([0, 1])
  expect(await bookingOf(flow)).toEqual({ status: 'payment_needed', price_paid: '0.00' })
  expect(await ordersOf(flow)).toEqual([])
  expect(await creditOf(flow)).toBe('10.00')
}

describe('one payment, finished by the page, the notice and the 5-minute check (W92k: exactly once)', () => {
  it('all three read the success before any of them finishes it: one finishes the change, the others find it paid; never undone', async () => {
    const stripe = newStripe()
    const flow = await pressed(stripe)
    stripe.confirmCardPayment(flow.paymentIntentId)
    await pastTheWindow(flow.pendingId)
    // Each reads Stripe only once all three are reading: none can finish before another has read.
    const retrieve = stripe.paymentIntents.retrieve
    const reading: Array<() => void> = []
    const allReading = deferred()
    stripe.paymentIntents.retrieve = (async (id: string, ...rest: unknown[]) => {
      if (id === flow.paymentIntentId && reading.length < 3) {
        await new Promise<void>((go) => {
          reading.push(go)
          if (reading.length === 3) allReading.resolve()
        })
      }
      return (retrieve as (...given: unknown[]) => Promise<Stripe.PaymentIntent>)(id, ...rest)
    }) as typeof retrieve
    void allReading.promise.then(() => reading.forEach((go) => go()))
    const [byPage, byNotice, run] = await Promise.all([page(first, stripe, flow), notice(second, stripe, flow), check(third, stripe)])
    stripe.paymentIntents.retrieve = retrieve
    expect(reading).toHaveLength(3)
    const all = [told(byPage), told(byNotice), run.items.find((item) => item.id === flow.pendingId)?.outcome]
    expect(all.filter((one) => one === 'finalised')).toHaveLength(1)
    expect(all.filter((one) => one === 'already_paid' || one === 'settled_elsewhere')).toHaveLength(2)
    await paidOnce(stripe, flow)
  })

  it("the page's finish still open: the notice waits on the change's own row, then finds it finished; one order", async () => {
    const stripe = newStripe()
    const flow = await pressed(stripe)
    stripe.confirmCardPayment(flow.paymentIntentId)
    const paid = await stripe.paymentIntents.retrieve(flow.paymentIntentId)
    const byPage = await holding(first, () => finaliseFlowInTransaction(first, flow.pendingId, paid, { actor: { type: 'customer', id: flow.customerId }, requestId: 'w92k-race-page' }))
    expect(byPage.result).toMatchObject({ finalised: true, alreadyFinalised: false })
    const byNotice = notice(second, stripe, flow)
    expect(await waitingOn(pg, await blockedBy(byPage.pid))).toEqual(['pending_reader_payments'])
    await byPage.finish()
    expect(await byNotice).toMatchObject({ status: 'paid', reason: 'already_paid' })
    await paidOnce(stripe, flow)
  })

  it('the page and the notice at once, free-running: finished once, both told it is paid (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const stripe = newStripe()
      const flow = await pressed(stripe)
      stripe.confirmCardPayment(flow.paymentIntentId)
      const both = await Promise.all([page(second, stripe, flow), notice(third, stripe, flow)])
      expect(both.map((one) => one.status)).toEqual(['paid', 'paid'])
      expect(both.map(told).filter((one) => one === 'finalised')).toHaveLength(1)
      await paidOnce(stripe, flow)
    }
  })
})

describe("a payment that wasn't made, given up on by the page and the 5-minute check at once", () => {
  it("the check's undo still open: the page waits on the change's own row, then is told it wasn't paid; the store credit back once", async () => {
    const stripe = newStripe()
    const flow = await pressed(stripe)
    stripe.declineCardPayment(flow.paymentIntentId)
    const byCheck = await holding(first, () => undoFlowInTransaction(first, flow.pendingId, { actor: SYSTEM, requestId: 'w92k-race-check', why: 'race' }))
    expect(byCheck.result).toEqual({ undone: true, problems: [] })
    const byPage = page(second, stripe, flow)
    expect(await waitingOn(pg, await blockedBy(byCheck.pid))).toEqual(['pending_reader_payments'])
    await byCheck.finish()
    expect(await byPage).toEqual({ status: 'not_paid', reason: 'already_undone' })
    await undoneOnce(flow)
    expect(stripe.netPence).toBe(0)
  })

  it('both at once, free-running: undone once, the store credit given back once, nothing charged (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const stripe = newStripe()
      const flow = await pressed(stripe)
      stripe.declineCardPayment(flow.paymentIntentId)
      await pastTheWindow(flow.pendingId)
      const [byPage, run] = await Promise.all([page(second, stripe, flow), check(third, stripe)])
      const item = run.items.find((one) => one.id === flow.pendingId)
      expect(['undone', 'already_undone']).toContain(told(byPage))
      // The check finds it undone already, or undoes it; a page that was first leaves it nothing to list.
      expect(['undone', 'settled_elsewhere', undefined]).toContain(item?.outcome)
      expect([told(byPage), item?.outcome].filter((one) => one === 'undone')).toHaveLength(1)
      await undoneOnce(flow)
      expect([stripe.netPence, stripe.refundsSent]).toEqual([0, []])
    }
  })

  it("the bank's yes as the page gives up on it, with Stripe's notice at that moment: in time, the change is made once; too late, it is refused and the change undone (8 rounds each)", async () => {
    for (const moment of ['before its read', 'between its read and its cancel', 'after its cancel'] as const) {
      for (let round = 0; round < 8; round += 1) {
        const stripe = newStripe()
        const flow = await pressed(stripe)
        stripe.markRequiresAction(flow.paymentIntentId)
        let byNotice: Promise<WebsiteFlowOutcome> | undefined
        let refusedByStripe = false
        const theBankSaysYes = () => {
          try {
            stripe.confirmCardPayment(flow.paymentIntentId)
          } catch {
            refusedByStripe = true
            return
          }
          byNotice = notice(third, stripe, flow)
        }
        const cancel = stripe.paymentIntents.cancel
        stripe.paymentIntents.cancel = (async (...given: unknown[]) => {
          if (moment === 'between its read and its cancel') theBankSaysYes()
          const answer = await (cancel as (...args: unknown[]) => Promise<Stripe.PaymentIntent>)(...given)
          if (moment === 'after its cancel') theBankSaysYes()
          return answer
        }) as typeof cancel
        if (moment === 'before its read') theBankSaysYes()
        const byPage = await page(second, stripe, flow)
        if (moment === 'after its cancel') {
          expect([refusedByStripe, byNotice]).toEqual([true, undefined])
          expect(byPage).toMatchObject({ status: 'not_paid', reason: 'undone' })
          await undoneOnce(flow)
          expect([stripe.netPence, stripe.refundsSent]).toEqual([0, []])
        } else {
          const both = [byPage, await (byNotice as Promise<WebsiteFlowOutcome>)]
          expect(both.map((one) => one.status)).toEqual(['paid', 'paid'])
          expect(both.map(told).filter((one) => one === 'finalised')).toHaveLength(1)
          await paidOnce(stripe, flow)
        }
      }
    }
  })
})

describe('paid after an undo (R6): given back in full, once', () => {
  it('the page and the notice told of it at once, then two checks at once: one refund, whoever wrote it down (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const stripe = newStripe()
      const flow = await pressed(stripe)
      await undoFlowInTransaction(first, flow.pendingId, { actor: SYSTEM, requestId: 'w92k-race-undo', why: 'A test: undone with its payment open.' })
      stripe.confirmCardPayment(flow.paymentIntentId)
      const both = await Promise.all([page(second, stripe, flow), notice(third, stripe, flow)])
      expect(both.map((one) => [one.status, told(one)])).toEqual([
        ['not_paid', 'charged_without_record'],
        ['not_paid', 'charged_without_record'],
      ])
      await Promise.all([check(second, stripe), check(third, stripe)])
      await check(first, stripe)
      expect(stripe.refundsSent.filter((refund) => refund.payment_intent === flow.paymentIntentId)).toHaveLength(1)
      expect([stripe.refundedByIntent.get(flow.paymentIntentId), stripe.netPence]).toEqual([1500, 0])
      await undoneOnce(flow)
    }
  })
})

describe('a membership changing at the moment a change is given up (the W92k review\'s item 1): the booking ends as the membership leaves it, whichever is first', () => {
  /** £20, which a Core member's credit covers; £25.50, which it doesn't. */
  let core: string
  let peak: string
  let plan: string
  beforeAll(async () => {
    core = await fixtures.band(first, { price: '20.00' })
    peak = await fixtures.band(first, { price: '25.50' })
    plan = await fixtures.plan(first, { level: 'core', sessions_included: 4 })
    await insert(first, 'membership_band_terms', { membership_level: 'core', band_id: core, credit_eligible: true })
  })

  interface Member {
    customerId: string
    membershipId: string
    periodId: string
    subscription: string
  }
  /** A Core member whose next renewal is due today. */
  async function member(stripe: FakeStripe, status: 'active' | 'past_due'): Promise<Member> {
    const tag = crypto.randomUUID().slice(0, 8)
    stripe.addCustomer(`cus_${tag}`)
    const customerId = await fixtures.customer(first, { stripe_customer_id: `cus_${tag}`, saved_payment_method_id: 'pm_saved', store_credit_balance: '10' })
    const subscription = `sub_w92lmn_${tag}`
    const membershipId = await fixtures.membership(first, { customer_id: customerId, plan_id: plan, billing_frequency: 'monthly', subscription_status: status, stripe_subscription_id: subscription })
    // Started a month ago, with that month's period: the renewal's own period starts on the anniversary, so they never overlap.
    await first.query(
      `UPDATE customer_memberships SET start_date = ((now() AT TIME ZONE 'Europe/London')::date - interval '1 month')::date, next_renewal_date = (now() AT TIME ZONE 'Europe/London')::date WHERE id = $1`,
      [membershipId]
    )
    const [period] = await first.query<{ id: string }>(
      `INSERT INTO membership_credit_periods (membership_id, period_start, period_end, credits_allocated)
       SELECT id, start_date, (start_date + interval '1 month')::date - 1, 4 FROM customer_memberships WHERE id = $1 RETURNING id`,
      [membershipId]
    )
    return { customerId, membershipId, periodId: period?.id as string, subscription }
  }
  type Change = Member & WebsiteFlowPayment & { bookingId: string }

  /** The member's credit seat on a Core session. */
  async function creditSeat(who: Member, status: 'confirmed' | 'payment_needed'): Promise<string> {
    const slot = nextSlot()
    const sessionId = await fixtures.session(first, { service_type_id: serviceType, band_id: core, capacity: 10, total_booked: 1, ...slot })
    const bookingId = await fixtures.booking(first, {
      session_id: sessionId,
      customer_id: who.customerId,
      price_paid: '0',
      status,
      band_id: core,
      redemption_source: 'membership_credit',
      redeemed_membership_id: who.membershipId,
      credit_period_id: who.periodId,
      ...slot,
    })
    await first.query("UPDATE bookings SET payment_due_by = CASE WHEN status = 'payment_needed' THEN now() + interval '1 day' END WHERE id = $1", [bookingId])
    await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Mo Member', unit_price: '20', pay_by: 'membership_credit' })
    return bookingId
  }

  /** A Payment needed seat (its renewal failed), being paid for in the browser, and declined. */
  async function settleDeclined(stripe: FakeStripe): Promise<Change> {
    const who = await member(stripe, 'past_due')
    const bookingId = await creditSeat(who, 'payment_needed')
    const payment = (await press(first, stripe, { bookingId, customerId: who.customerId })).websitePayment as WebsiteFlowPayment
    stripe.declineCardPayment(payment.paymentIntentId)
    return { ...who, bookingId, ...payment }
  }
  /** A covered credit seat being moved to a Peak session, which the credit can't cover, and declined. */
  async function moveDeclined(stripe: FakeStripe): Promise<Change> {
    const who = await member(stripe, 'active')
    const bookingId = await creditSeat(who, 'confirmed')
    const newSessionId = await fixtures.session(first, { service_type_id: serviceType, band_id: peak, capacity: 10, ...nextSlot() })
    const answer = await moveBooking(
      first,
      bookingId,
      { newSessionId, confirmed: true, payment: { method: 'website' }, figures: { amountDue: 25.5, toCollect: 25.5 } },
      { actor: { type: 'customer', id: who.customerId }, requestId: 'w92lmn-race-move', switchValue: ON, stripe: () => stripe, canIssueRefunds: false }
    )
    const payment = answer.websitePayment as WebsiteFlowPayment
    stripe.declineCardPayment(payment.paymentIntentId)
    return { ...who, bookingId, ...payment }
  }

  // Each in one transaction, the membership locked first, as it is really written: Stripe's two notices by the database's
  // own functions (FOR UPDATE), a refund in full by the rule's statements (orders/refund-lines.ts, cancelMembershipInR1),
  // under lockForOrder's FOR NO KEY UPDATE: a lighter lock, which only the undo's own lock on the membership waits for.
  type Write = (tx: Tx, who: Member) => Promise<Record<string, unknown> | undefined>
  const renewalPaid: Write = async (tx, { subscription }) =>
    (await tx.query<{ data: Record<string, unknown> }>("SELECT public.membership_mark_paid($1, now() + interval '30 days') AS data", [subscription]))[0]?.data
  const renewalFailed: Write = async (tx, { subscription }) => (await tx.query<{ data: Record<string, unknown> }>('SELECT public.membership_mark_payment_failed($1) AS data', [subscription]))[0]?.data
  const refundedInFull: Write = async (tx, { membershipId }) => {
    await tx.query('SELECT id FROM customer_memberships WHERE id = $1 FOR NO KEY UPDATE', [membershipId])
    await tx.query("UPDATE customer_memberships SET subscription_status = 'cancelled', addon_credits_remaining = 0, cancel_effective_date = NULL, updated_at = now() WHERE id = $1", [membershipId])
    return (await tx.query<{ bookings_flagged: number }>("SELECT public.flag_uncovered_credit_bookings($1::uuid, ((now() AT TIME ZONE 'Europe/London')::date - 1)) AS bookings_flagged", [membershipId]))[0]
  }

  const bookingNow = async ({ bookingId }: Change) =>
    (
      await first.query<{ status: string; source: string; on_membership: boolean; pay_by: boolean }>(
        'SELECT status, redemption_source AS source, redeemed_membership_id IS NOT NULL AS on_membership, payment_due_by IS NOT NULL AS pay_by FROM bookings WHERE id = $1',
        [bookingId]
      )
    )[0]
  const undo = (db: Db, { pendingId }: Change) => undoFlowInTransaction(db, pendingId, { actor: SYSTEM, requestId: 'w92lmn-race-undo', why: 'race' })

  const COVERED = { status: 'confirmed', source: 'membership_credit', on_membership: true, pay_by: false }
  const TO_PAY = { status: 'payment_needed', source: 'membership_credit', on_membership: true, pay_by: true }
  const CASES = [
    // A Payment needed booking, its failed renewal paid; a covered seat being moved, its renewal failing, or its membership refunded.
    { name: 'settle, renewal paid', started: settleDeclined, change: renewalPaid, count: 'bookings_restored', ends: COVERED },
    { name: 'move, renewal failed', started: moveDeclined, change: renewalFailed, count: 'bookings_flagged', ends: TO_PAY },
    { name: 'move, refunded', started: moveDeclined, change: refundedInFull, count: 'bookings_flagged', ends: TO_PAY },
  ] as const

  it.each(CASES)('$name: that still being written, the undo waits on the membership, then puts the booking back as it left it', async ({ started, change, count, ends }) => {
    const stripe = newStripe()
    const flow = await started(stripe)
    const writing = await holding(first, (tx) => change(tx, flow))
    expect(writing.result).toMatchObject({ [count]: 0 })
    const byPage = page(second, stripe, flow)
    expect(await waitingOn(pg, await blockedBy(writing.pid))).toEqual(['customer_memberships'])
    await writing.finish()
    expect(await byPage).toMatchObject({ status: 'not_paid', reason: 'undone' })
    expect(await bookingNow(flow)).toEqual(ends)
  })

  it.each(CASES)('$name: the undo still open, that waits on the membership, then finds the booking back and changes it itself', async ({ started, change, count, ends }) => {
    const stripe = newStripe()
    const flow = await started(stripe)
    const undoing = await holding(first, () => undo(first, flow))
    expect(undoing.result).toEqual({ undone: true, problems: [] })
    const writing = second.transaction((tx) => change(tx, flow))
    expect(await waitingOn(pg, await blockedBy(undoing.pid))).toEqual(['customer_memberships'])
    await undoing.finish()
    expect(await writing).toMatchObject({ [count]: 1 })
    expect(await bookingNow(flow)).toEqual(ends)
  })

  it.each(CASES)('$name: both at once, free-running: the same end every time (20 rounds)', async ({ started, change, ends }) => {
    for (let round = 0; round < 20; round += 1) {
      const stripe = newStripe()
      const flow = await started(stripe)
      const [byPage] = await Promise.all([page(second, stripe, flow), third.transaction((tx) => change(tx, flow))])
      expect(byPage).toMatchObject({ status: 'not_paid', reason: 'undone' })
      expect(await bookingNow(flow)).toEqual(ends)
    }
  })
})

describe('the same booking pressed twice at once', () => {
  const ended = (promise: Promise<unknown>) =>
    promise.then(
      () => 'went through',
      (err: unknown) => (err instanceof ApiError ? String((err.details as { reason?: string }).reason) : String(err))
    )
  const flowsOf = async ({ bookingId }: Seat) => (await first.query<{ n: number }>('SELECT count(*)::int AS n FROM pending_reader_payments WHERE record_id = $1', [bookingId]))[0]?.n

  it('two tabs of the same customer: one holds the booking, the other waits on it and is refused; one payment asked for, the credit spent once', async () => {
    const stripe = newStripe()
    const seat = await lapsedSeat(stripe)
    const gate = await holding(first, (tx) => tx.query('SELECT id FROM bookings WHERE id = $1 FOR NO KEY UPDATE', [seat.bookingId]))
    const both = [ended(press(second, stripe, seat)), ended(press(third, stripe, seat))]
    expect(await waitingOn(pg, await blockedBy(gate.pid))).toEqual(['bookings'])
    await gate.finish()
    const answers = await Promise.all(both)
    expect(answers.filter((one) => one === 'went through')).toHaveLength(1)
    expect(['website_payment_open', 'booking_not_payment_needed']).toContain(answers.find((one) => one !== 'went through'))
    expect(await flowsOf(seat)).toBe(1)
    expect(stripe.calls.filter((call) => call.method === 'paymentIntents.create')).toHaveLength(1)
    expect(await creditOf(seat)).toBe('5.00')
  })

  it("the customer's press and the desk's cash at once: one of them settles it, never both (20 rounds)", async () => {
    const cash = { payment: { method: 'cash', confirmedCashAmount: 20 }, figures: { amountDue: 20, toCollect: 20 } }
    for (let round = 0; round < 20; round += 1) {
      const stripe = newStripe()
      const seat = await lapsedSeat(stripe)
      const [online, desk] = await Promise.all([
        ended(press(second, stripe, seat)),
        ended(settleBooking(third, seat.bookingId, cash, { actor: { type: 'staff', id: staffId }, requestId: 'w92k-race-desk' })),
      ])
      expect([online, desk].filter((one) => one === 'went through')).toHaveLength(1)
      for (const refused of [online, desk].filter((one) => one !== 'went through')) expect(['website_payment_open', 'booking_not_payment_needed']).toContain(refused)
      expect(await flowsOf(seat)).toBe(online === 'went through' ? 1 : 0)
      expect(await creditOf(seat)).toBe(online === 'went through' ? '5.00' : '10.00')
    }
  })
})
