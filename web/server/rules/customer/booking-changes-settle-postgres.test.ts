import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BookingSettleQuote, CustomerContext } from '@/contracts'
import { changePaySentOf } from '@/lib/account/change-pay'
import type { Db, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { cancelCredit } from '@/server/rules/bookings/cancel'
import { lapseSweep } from '@/server/rules/bookings/lapse-sweep'
import { finishWebsiteFlow } from '@/server/rules/bookings/website-flow'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { quoteCustomerSettle, settleCustomerBooking } from './booking-changes'

// Brief W92lmn part C (the W92 account plan's R9) on real Postgres 17.6, each Worker client on its own connection: a
// customer pays on the website for a booking that is Payment needed at the very moment the lapse sweep comes for it, or
// its membership's own payment lands after all, or the desk cancels it. All of them take the booking's lock, so whoever
// has it first is done first, and the other then finds what it left: never paid for and cancelled, never paid for and on
// a credit.
//
// The held races fix who is first: a gate holds the customer's row, the first one has the booking and waits there, and the
// second must be seen waiting on the booking before the gate opens. The rest run free, 20 rounds each.

vi.setConfig({ testTimeout: 60_000 })

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let serviceType: string
let core: string
let plan: string
let staffId: string

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  serviceType = await fixtures.serviceType(first)
  core = await fixtures.band(first, { price: '20.00' })
  plan = await fixtures.plan(first, { level: 'core', sessions_included: 4 })
  await insert(first, 'membership_band_terms', { membership_level: 'core', band_id: core, credit_eligible: true })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92n-race@example.com', can_issue_refunds: true })
})
afterAll(() => pg.stop())

const ON = 'website_flows,booking_changes'

/** A day of its own for every session: one booking a customer a day, and one session at a time. */
let day = 0
function nextSlot(): { start_time: string; end_time: string } {
  day += 1
  const start = new Date(Date.UTC(2033, 0, day, 10))
  return { start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() }
}

async function blockedBy(holder: number): Promise<number> {
  const giveUpAt = Date.now() + 4_000
  while (Date.now() < giveUpAt) {
    const rows = await pg.admin.unsafe<{ pid: number }[]>('SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [holder])
    if (rows[0]) return rows[0].pid
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Nothing waited on the holder.')
}

/** `work` inside a transaction on `third`, held open after it until finished. */
async function holding<T>(work: (tx: Tx) => Promise<T>) {
  const release = deferred()
  let announce: (value: { pid: number; result: T }) => void = () => {}
  const ready = new Promise<{ pid: number; result: T }>((resolve) => {
    announce = resolve
  })
  const done = third.transaction(async (tx: Tx) => {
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
const gateOn = ({ customer }: Scene) => holding((tx) => tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customer.customerId]))

/** A Core member whose renewal has failed, £10 in store credit and a saved card, and their £20 credit seat, to be paid for by tomorrow. */
interface Scene {
  stripe: FakeStripe
  customer: CustomerContext
  subscription: string
  periodId: string
  bookingId: string
  sessionId: string
}
async function lapsedSeat(storeCredit = '10'): Promise<Scene> {
  const tag = crypto.randomUUID().slice(0, 8)
  const stripe = new FakeStripe({ idTag: tag })
  stripe.addCustomer(`cus_w92n_${tag}`)
  const customerId = await fixtures.customer(first, { stripe_customer_id: `cus_w92n_${tag}`, saved_payment_method_id: 'pm_w92n', store_credit_balance: storeCredit })
  const subscription = `sub_w92n_${tag}`
  const membershipId = await fixtures.membership(first, { customer_id: customerId, plan_id: plan, billing_frequency: 'monthly', subscription_status: 'past_due', stripe_subscription_id: subscription })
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
  const periodId = period?.id as string
  const slot = nextSlot()
  const sessionId = await fixtures.session(first, { service_type_id: serviceType, band_id: core, capacity: 10, total_booked: 1, ...slot })
  const bookingId = await fixtures.booking(first, {
    session_id: sessionId,
    customer_id: customerId,
    price_paid: '0',
    status: 'payment_needed',
    band_id: core,
    redemption_source: 'membership_credit',
    redeemed_membership_id: membershipId,
    credit_period_id: periodId,
    ...slot,
  })
  await first.query("UPDATE bookings SET payment_due_by = now() + interval '1 day' WHERE id = $1::uuid", [bookingId])
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Mo Member', unit_price: '20', pay_by: 'membership_credit' })
  return { stripe, customer: { customerId, authUserId: crypto.randomUUID(), email: 'mo@example.com', loginEmail: null }, subscription, periodId, bookingId, sessionId }
}
/** To be paid for by `ms` from now, by the database's clock; answers a wait until then (kept here: a press clears it from the booking). */
async function dueIn({ bookingId }: Scene, ms: number): Promise<() => Promise<void>> {
  const [row] = await first.query<{ due: string }>("UPDATE bookings SET payment_due_by = now() + $2::int * interval '1 millisecond' WHERE id = $1::uuid RETURNING payment_due_by::text AS due", [bookingId, ms])
  const passed = async () => (await pg.admin.unsafe<{ passed: boolean }[]>('SELECT $1::timestamptz <= now() AS passed', [row?.due as string]))[0]?.passed
  return async () => {
    while (!(await passed())) await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// --- The presses. The customer's is quoted first, so that what it sends is what their screen showed before the other.

type Answered = { answered: Record<string, unknown> } | { refused: string }
const outcome = (promise: Promise<unknown>): Promise<Answered> =>
  promise.then(
    (value) => ({ answered: value as Record<string, unknown> }),
    (err: unknown) => ({ refused: err instanceof ApiError ? ((err.details as { reason?: string } | undefined)?.reason ?? err.code) : String(err) })
  )
type Press = (db: Db) => Promise<Answered>

/** The customer's, on the website: `storeCredit` pays part of it, and their card the rest. */
async function online({ bookingId, customer, stripe }: Scene, storeCredit: string | null = '5.00'): Promise<Press> {
  const quote: BookingSettleQuote = await quoteCustomerSettle(first, bookingId, { pay: { storeCredit, giftCard: null } }, customer, null)
  const sent = { pay: changePaySentOf(quote.pay, 'card') }
  return (db) =>
    outcome(
      settleCustomerBooking(db, bookingId, sent, { customer, requestId: crypto.randomUUID(), startedAt: Date.now(), switchValue: ON, limiter: null, stripe: () => stripe }).then((done) => done.answer as unknown as Record<string, unknown>)
    )
}
const sweep: Press = (db) => outcome(lapseSweep(db, { requestId: crypto.randomUUID(), orderSwitch: 'lapse_sweep' }))
/** Stripe's notice that the membership has been paid for after all, as the webhook writes it: the database's own function. */
const RENEWED = "SELECT public.membership_mark_paid($1, now() + interval '30 days') AS data"
const renewal =
  ({ subscription }: Scene): Press =>
  (db) =>
    outcome(db.query<{ data: Record<string, unknown> }>(RENEWED, [subscription]).then((rows) => rows[0]?.data))
const desksCancel =
  ({ bookingId, stripe }: Scene): Press =>
  (db) =>
    outcome(cancelCredit(db, bookingId, { confirmed: { refund: 0, addonsRefund: 0 } }, { actor: { type: 'staff', id: staffId }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true }))

/** `one` has the booking and waits at the gate; `other` is then seen waiting on the booking; then both go on. */
async function oneThenTheOther(scene: Scene, one: Press, other: Press, between: () => Promise<void> = async () => {}): Promise<[Answered, Answered]> {
  const gate = await gateOn(scene)
  const ahead = one(first)
  const aheadPid = await blockedBy(gate.pid)
  expect(await waitingOn(pg, aheadPid)).toEqual(['customers'])
  await between()
  const behind = other(second)
  expect(await waitingOn(pg, await blockedBy(aheadPid))).toEqual(['bookings'])
  await gate.finish()
  return [await ahead, await behind]
}

// --- What they leave

/** The booking, the places taken on its session, whether its credit is used, their balance, and how many were told it is confirmed. */
const left = async ({ bookingId, sessionId, periodId, customer }: Scene) =>
  (
    await first.query<Record<string, unknown>>(
      `SELECT b.status, b.price_paid::text AS paid, b.redemption_source AS source, (b.payment_due_by IS NOT NULL) AS due,
              (SELECT total_booked FROM sessions WHERE id = $2::uuid) AS places,
              (SELECT count(*)::int FROM bookings c WHERE c.credit_period_id = $3::uuid AND c.redemption_source = 'membership_credit' AND c.status <> 'cancelled') AS credits,
              (SELECT store_credit_balance::text FROM customers WHERE id = $4::uuid) AS balance,
              (SELECT count(*)::int FROM email_outbox WHERE kind = 'booking_confirmed' AND subject_id = b.id) AS told
         FROM bookings b WHERE b.id = $1::uuid`,
      [bookingId, sessionId, periodId, customer.customerId]
    )
  )[0]
const PAID = { status: 'confirmed', paid: '20.00', source: 'paid', due: false, places: 1, credits: 0, balance: '5.00', told: 1 }
const ON_THE_CREDIT = { status: 'confirmed', paid: '0.00', source: 'membership_credit', due: false, places: 1, credits: 1, balance: '10.00', told: 0 }
const CANCELLED = { status: 'cancelled', paid: '0.00', due: expect.any(Boolean), source: 'membership_credit', places: 0, credits: 0, balance: '10.00', told: 0 }
const asked = ({ stripe }: Scene) => stripe.calls.filter((call) => call.method === 'paymentIntents.create').map((call) => (call.params as { amount: number }).amount)
const lapses = (answer: Answered) => ('answered' in answer ? answer.answered['lapsed'] : answer)
/** What a run of the sweep did with this booking. */
const toIt = (answer: Answered, { bookingId }: Scene) =>
  'answered' in answer ? (answer.answered['items'] as Array<{ bookingId: string; outcome: string; reason?: string }>).filter((item) => item.bookingId === bookingId).map(({ outcome: what, reason }) => reason ?? what) : answer

/** The customer's payment in the browser, made or refused by their card, and finished by the page. */
async function ends(scene: Scene, answer: Answered, how: 'paid' | 'declined') {
  const { payment } = (answer as { answered: { payment: { pendingId: string; paymentIntentId: string } } }).answered
  if (how === 'paid') scene.stripe.confirmCardPayment(payment.paymentIntentId)
  else scene.stripe.declineCardPayment(payment.paymentIntentId)
  const { customerId } = scene.customer
  return (await finishWebsiteFlow(first, scene.stripe, payment.pendingId, { actor: { type: 'customer', id: customerId }, requestId: crypto.randomUUID(), caller: 'page', ownedBy: customerId })).status
}

// ---------------------------------------------------------------------------------------------------------------------

describe('the lapse sweep at the deadline (R9): paid for, or cancelled, never both', () => {
  it('the customer first, their press begun before the deadline and still open past it: the sweep waits, then leaves it alone; once paid it stays paid', async () => {
    const scene = await lapsedSeat()
    const press = await online(scene)
    const deadline = await dueIn(scene, 1_000)
    const [customer, swept] = await oneThenTheOther(scene, press, sweep, deadline)
    expect(customer).toMatchObject({ answered: { payment: { amount: '15.00' } } })
    expect([lapses(swept), toIt(swept, scene)]).toEqual([0, ['not_lapsed']])
    expect(await ends(scene, customer, 'paid')).toBe('paid')
    expect([lapses(await sweep(second)), await left(scene), asked(scene)]).toEqual([0, PAID, [1500]])
  })

  it('the same, and their card refused: to be paid for again, past its deadline, so the next sweep cancels it', async () => {
    const scene = await lapsedSeat()
    const press = await online(scene)
    const deadline = await dueIn(scene, 1_000)
    const [customer, swept] = await oneThenTheOther(scene, press, sweep, deadline)
    expect(toIt(swept, scene)).toEqual(['not_lapsed'])
    expect(await ends(scene, customer, 'declined')).toBe('not_paid')
    expect(await left(scene)).toMatchObject({ status: 'payment_needed', due: true, balance: '10.00' })
    expect([toIt(await sweep(second), scene), await left(scene)]).toEqual([['lapsed'], CANCELLED])
  })

  it('the sweep first: the customer’s press waits, then hears it is cancelled; nothing held or asked of Stripe', async () => {
    const scene = await lapsedSeat()
    const press = await online(scene)
    await dueIn(scene, 0)
    const [swept, customer] = await oneThenTheOther(scene, sweep, press)
    expect([toIt(swept, scene), customer]).toEqual([['lapsed'], { refused: 'booking_cancelled' }])
    expect([await left(scene), asked(scene)]).toEqual([CANCELLED, []])
  })

  it('pressed before the deadline and kept waiting for the booking until after it: still in time', async () => {
    const scene = await lapsedSeat()
    const press = await online(scene)
    const deadline = await dueIn(scene, 1_000)
    const busy = await holding((tx) => tx.query('SELECT id FROM bookings WHERE id = $1::uuid FOR UPDATE', [scene.bookingId]))
    const waiting = press(second)
    expect(await waitingOn(pg, await blockedBy(busy.pid))).toEqual(['bookings'])
    await deadline()
    await busy.finish()
    const customer = await waiting
    expect(customer).toMatchObject({ answered: { payment: { amount: '15.00' } } })
    expect(toIt(await sweep(third), scene)).toEqual([])
    expect([await ends(scene, customer, 'paid'), await left(scene)]).toEqual(['paid', PAID])
  })

  it('both at once as the deadline passes, free-running: it ends paid for or cancelled, the money with it (20 rounds)', async () => {
    const endings: string[] = []
    for (let round = 0; round < 20; round += 1) {
      const scene = await lapsedSeat()
      const press = await online(scene)
      // Pressed at the deadline, then a little further ahead of it each round; the last three well ahead, however slow the machine.
      const deadline = await dueIn(scene, round < 17 ? round * 4 : 1_000)
      const sweeping = deadline().then(async () => [await sweep(third), await sweep(third)])
      const [customer, runs] = await Promise.all([press(second), sweeping])
      const lapsed = runs.some((answer) => {
        const did = toIt(answer, scene)
        return Array.isArray(did) && did.includes('lapsed')
      })
      expect([round, 'answered' in customer, lapsed]).toEqual([round, !lapsed, lapsed])
      if ('answered' in customer) {
        expect(await ends(scene, customer, 'paid')).toBe('paid')
        expect([await left(scene), asked(scene)]).toEqual([PAID, [1500]])
      } else {
        expect(['booking_cancelled', 'too_late']).toContain(customer.refused)
        expect([await left(scene), asked(scene)]).toEqual([CANCELLED, []])
      }
      endings.push(lapsed ? 'cancelled' : 'paid')
    }
    expect(new Set(endings)).toEqual(new Set(['paid', 'cancelled']))
  })
})

describe('the membership’s own payment landing at that moment (R9; the W92k review’s item 1): paid for once, by one of them', () => {
  it('that first: the customer’s press waits on the booking, then finds nothing to pay; nothing taken, and it stays on its credit', async () => {
    const scene = await lapsedSeat()
    const press = await online(scene)
    const writing = await holding((tx) => tx.query<{ data: Record<string, unknown> }>(RENEWED, [scene.subscription]))
    expect(writing.result[0]?.data).toMatchObject({ action: 'reactivated', bookings_restored: 1 })
    const customer = press(second)
    expect(await waitingOn(pg, await blockedBy(writing.pid))).toEqual(['bookings'])
    await writing.finish()
    expect(await customer).toEqual({ refused: 'booking_not_payment_needed' })
    expect([await left(scene), asked(scene)]).toEqual([ON_THE_CREDIT, []])
  })

  it.each([
    ['paid', 'paid', PAID],
    ['not paid', 'declined', ON_THE_CREDIT],
  ] as const)('the customer first: that waits on the booking, then leaves it to them; theirs %s', async (_name, how, end) => {
    const scene = await lapsedSeat()
    const [customer, renewed] = await oneThenTheOther(scene, await online(scene), renewal(scene))
    expect(renewed).toMatchObject({ answered: { action: 'reactivated', bookings_restored: 0 } })
    await ends(scene, customer, how)
    expect([await left(scene), asked(scene)]).toEqual([end, [1500]])
  })

  it('both at once, free-running: paid for, or back on its credit, never left to pay and never both (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await lapsedSeat()
      const how = round % 2 === 0 ? 'paid' : 'declined'
      const [customer, renewed] = await Promise.all([(await online(scene))(second), renewal(scene)(third)])
      expect(renewed).toMatchObject({ answered: { action: 'reactivated', bookings_restored: 'answered' in customer ? 0 : 1 } })
      if ('answered' in customer) await ends(scene, customer, how)
      else expect(customer).toEqual({ refused: 'booking_not_payment_needed' })
      expect([round, await left(scene)]).toEqual([round, 'answered' in customer && how === 'paid' ? PAID : ON_THE_CREDIT])
    }
  })
})

describe('the desk, and their own second tab', () => {
  it('the desk cancels it at that moment, free-running: cancelled with nothing asked of Stripe, or theirs to pay and the cancel refused (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await lapsedSeat()
      const [customer, desk] = await Promise.all([(await online(scene))(second), desksCancel(scene)(third)])
      expect([customer, desk].filter((answer) => 'answered' in answer)).toHaveLength(1)
      if ('answered' in customer) {
        expect(desk).toEqual({ refused: 'website_payment_open' })
        await ends(scene, customer, 'paid')
        expect([await left(scene), asked(scene)]).toEqual([PAID, [1500]])
      } else {
        expect(customer).toEqual({ refused: 'booking_cancelled' })
        expect([await left(scene), asked(scene)]).toEqual([CANCELLED, []])
      }
    }
  })

  it('paid for twice at once on store credit: once, and told once (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await lapsedSeat('50')
      const press = await online(scene, '20.00')
      const answers = await Promise.all([press(second), press(third)])
      expect(answers.filter((answer) => 'answered' in answer)).toHaveLength(1)
      expect(answers.filter((answer) => 'refused' in answer)).toEqual([{ refused: 'booking_not_payment_needed' }])
      expect([await left(scene), asked(scene)]).toEqual([{ ...PAID, balance: '30.00' }, []])
    }
  })
})
