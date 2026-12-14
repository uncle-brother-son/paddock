import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BookingMoveQuote, CustomerContext } from '@/contracts'
import { changePaySentOf } from '@/lib/account/change-pay'
import type { Db, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { cancelAndRefund } from '@/server/rules/bookings/cancel'
import { moveBooking } from '@/server/rules/bookings/move'
import { finishWebsiteFlow } from '@/server/rules/bookings/website-flow'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { moveCustomerBooking, quoteCustomerMove } from './booking-changes'

// Brief W92lmn part B (the W92 account plan's R2) on real Postgres 17.6, each Worker client on its own connection: a
// customer moves their booking on the website at the same moment as the desk moves it, or cancels it, or as they press
// again in another tab. Whoever has the booking first is done first; the other then finds what they were shown has
// changed, or a payment waiting, and is refused with nothing moved, taken or given back.
//
// The held races fix who is first: a gate holds the session the booking leaves, the first press has the booking and waits
// there, and the second must be seen waiting on the booking before the gate opens. The rest run free, 20 rounds each.

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let serviceType: string
let core: string
let peak: string
let staffId: string

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  serviceType = await fixtures.serviceType(first)
  core = await fixtures.band(first, { price: '20.00' })
  peak = await fixtures.band(first, { price: '25.50' })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92m-race@example.com', can_issue_refunds: true })
  // The website sells only up to the date sessions are made up to.
  await first.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2060-12-31')")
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

/** A session's row held by `third` until finished. */
async function gateOn(sessionId: string) {
  const release = deferred()
  let announce: (pid: number) => void = () => {}
  const ready = new Promise<number>((resolve) => {
    announce = resolve
  })
  const done = third.transaction(async (tx: Tx) => {
    await tx.query('SELECT id FROM sessions WHERE id = $1::uuid FOR NO KEY UPDATE', [sessionId])
    announce((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid as number)
    await release.promise
  })
  const pid = await Promise.race([ready, done.then(() => Promise.reject(new Error('The gate ended early.')))])
  return {
    pid,
    async open() {
      release.resolve()
      await done
    },
  }
}

/** A public booking for two at a Core or Peak session, paid on the card, and somewhere to go: a Core session and two Peak ones. */
interface Scene {
  stripe: FakeStripe
  customer: CustomerContext
  bookingId: string
  from: string
  toCore: string
  toPeak: string
  /** Where the desk moves it. */
  desksPeak: string
}
async function twoSeats({ at = 'core', storeCredit = '0' }: { at?: 'core' | 'peak'; storeCredit?: string } = {}): Promise<Scene> {
  const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
  const stripeCustomer = `cus_w92m_${crypto.randomUUID().slice(0, 8)}`
  stripe.addCustomer(stripeCustomer)
  const customerId = await fixtures.customer(first, { stripe_customer_id: stripeCustomer, saved_payment_method_id: 'pm_w92m', store_credit_balance: storeCredit })
  const [seat, paid, bandId] = at === 'core' ? ['20.00', '40.00', core] : ['25.50', '51.00', peak]
  const slot = nextSlot()
  const session = (band: string, more: Record<string, unknown> = {}) => fixtures.session(first, { service_type_id: serviceType, band_id: band, capacity: 10, ...nextSlot(), ...more })
  const from = await session(bandId, { total_booked: 2, ...slot })
  const bookingId = await fixtures.booking(first, { session_id: from, customer_id: customerId, price_paid: paid, party_size: 2, band_id: bandId, redemption_source: 'paid', ...slot })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Sam Test', unit_price: seat, pay_by: 'paid' })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'additional_guest', guest_name: 'Alex Guest', unit_price: seat, pay_by: 'paid' })
  const intent = await stripe.paymentIntents.create({ amount: Number.parseFloat(paid) * 100, currency: 'gbp', customer: stripeCustomer, payment_method: 'pm_w92m', off_session: true, confirm: true })
  const orderId = await insert(first, 'orders', { customer_id: customerId, order_total: paid, payment_status: 'paid', stripe_payment_intent_id: intent.id, payment_method: 'card', order_source: 'staff_created' })
  await insert(first, 'order_line_items', { order_id: orderId, booking_id: bookingId, item_type: 'booking', quantity: 1, unit_price: paid, line_total: paid })
  return {
    stripe,
    customer: { customerId, authUserId: crypto.randomUUID(), email: 'sam@example.com', loginEmail: null },
    bookingId,
    from,
    toCore: await session(core),
    toPeak: await session(peak),
    desksPeak: await session(peak),
  }
}

// --- The presses. Each is quoted first, so that what it sends is what its screen showed before the other one pressed.

type Answered = { answered: Record<string, unknown> } | { refused: string }
const outcome = (promise: Promise<unknown>): Promise<Answered> =>
  promise.then(
    (value) => ({ answered: value as Record<string, unknown> }),
    (err: unknown) => ({ refused: err instanceof ApiError ? ((err.details as { reason?: string } | undefined)?.reason ?? err.code) : String(err) })
  )
type Press = (db: Db) => Promise<Answered>

/** The customer's, on the website; `storeCredit` pays for it all, or what a card is left to pay. */
async function online({ bookingId, customer, stripe }: Scene, session: string, storeCredit: string | null = null): Promise<Press> {
  const quote: BookingMoveQuote = await quoteCustomerMove(first, bookingId, { session, pay: { storeCredit, giftCard: null } }, customer, null)
  const sent = { session, storeCreditBack: quote.storeCreditBack, credit: quote.credit, pay: changePaySentOf(quote.pay, 'card') }
  return (db) =>
    outcome(
      moveCustomerBooking(db, bookingId, sent, { customer, requestId: crypto.randomUUID(), startedAt: Date.now(), switchValue: ON, limiter: null, stripe: () => stripe }).then((done) => done.answer as unknown as Record<string, unknown>)
    )
}
const staff = ({ stripe }: Scene) => ({ actor: { type: 'staff' as const, id: staffId }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true })
/** The desk's, to a Peak session: £11 in cash. */
const desksMove =
  (scene: Scene): Press =>
  (db) =>
    outcome(moveBooking(db, scene.bookingId, { newSessionId: scene.desksPeak, confirmed: true, payment: { method: 'cash', confirmedCashAmount: 11 }, figures: { amountDue: 11, toCollect: 11 } }, staff(scene)))
/** The desk's Cancel & Refund, back to the card: `refund` as its dialog showed it. */
const desksCancel =
  (scene: Scene, refund: number): Press =>
  (db) =>
    outcome(cancelAndRefund(db, scene.bookingId, { refundMethod: 'card', addonLineIds: [], confirmed: { refund, addonsRefund: 0 } }, staff(scene)))

/** `one` has the booking and waits at the gate; `other` is then seen waiting on the booking (or its order); then both go on. */
async function oneThenTheOther(scene: Scene, one: Press, other: Press, waitsOn: string): Promise<[Answered, Answered]> {
  const gate = await gateOn(scene.from)
  const ahead = one(first)
  const aheadPid = await blockedBy(gate.pid)
  expect(await waitingOn(pg, aheadPid)).toEqual(['sessions'])
  const behind = other(second)
  expect(await waitingOn(pg, await blockedBy(aheadPid))).toEqual([waitsOn])
  await gate.open()
  return [await ahead, await behind]
}

// --- What they leave

const one = async <T>(sql: string, params: string[]): Promise<T | undefined> => (await first.query<{ value: T }>(sql, params))[0]?.value
/** Where the booking is, what it is worth, and the places taken in the session it left, the customer's two and the desk's. */
async function left({ bookingId, from, toCore, toPeak, desksPeak }: Scene) {
  const booking = (await first.query<{ session: string; status: string; paid: string }>('SELECT session_id AS session, status, price_paid::text AS paid FROM bookings WHERE id = $1::uuid', [bookingId]))[0]
  const names = new Map([[from, 'from'], [toCore, 'toCore'], [toPeak, 'toPeak'], [desksPeak, 'desksPeak']])
  const places: Record<string, number> = {}
  for (const row of await first.query<{ id: string; n: number }>('SELECT id, total_booked AS n FROM sessions WHERE id = ANY($1::uuid[]) AND total_booked <> 0', [[...names.keys()]])) places[names.get(row.id) ?? ''] = row.n
  return { on: names.get(booking?.session ?? ''), status: booking?.status, paid: booking?.paid, places }
}
const balance = ({ customer }: Scene) => one<string>('SELECT store_credit_balance::text AS value FROM customers WHERE id = $1::uuid', [customer.customerId])
/** The website's payments for the booking, and how each stands. */
const payments = async ({ bookingId }: Scene) => (await first.query<{ status: string }>('SELECT status FROM pending_reader_payments WHERE record_id = $1::uuid ORDER BY created_at', [bookingId])).map((row) => row.status)
const asked = ({ stripe }: Scene) => stripe.calls.filter((call) => call.method === 'paymentIntents.create').map((call) => (call.params as { amount: number }).amount)
const refunded = ({ stripe }: Scene) => stripe.calls.filter((call) => call.method === 'refunds.create').map((call) => (call.params as { amount: number }).amount)
const emails = ({ bookingId }: Scene) => one<number>("SELECT count(*)::int AS value FROM email_outbox WHERE kind = 'booking_moved' AND subject_id = $1::uuid", [bookingId])
const moved = ({ bookingId }: Scene) => one<number>("SELECT count(*)::int AS value FROM audit_log WHERE action = 'booking.move' AND entity_id = $1", [bookingId])

/** Paid in the browser, and finished by the page. */
async function pays(scene: Scene, answer: Answered) {
  const { payment } = (answer as { answered: { payment: { pendingId: string; paymentIntentId: string } } }).answered
  scene.stripe.confirmCardPayment(payment.paymentIntentId)
  const { customerId } = scene.customer
  return finishWebsiteFlow(first, scene.stripe, payment.pendingId, { actor: { type: 'customer', id: customerId }, requestId: crypto.randomUUID(), caller: 'page', ownedBy: customerId })
}

// ---------------------------------------------------------------------------------------------------------------------

describe('a desk move against an online move (W92m, R2)', () => {
  it("the desk first: the customer's press waits on the booking, finds its price changed and is refused: nothing moved twice, held or asked of Stripe", async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const [desk, customer] = await oneThenTheOther(scene, desksMove(scene), await online(scene, scene.toPeak, '5.00'), 'bookings')
    expect(desk).toMatchObject({ answered: { moved: true } })
    expect(customer).toEqual({ refused: 'amount_changed' })
    expect(await left(scene)).toEqual({ on: 'desksPeak', status: 'confirmed', paid: '51.00', places: { desksPeak: 2 } })
    // W92p item 2: the desk's move owes its own email now (one move, one email; the refused press owes none).
    expect([await balance(scene), await payments(scene), asked(scene), await moved(scene), await emails(scene)]).toEqual(['30.00', [], [4000], 1, 1])
  })

  it('the customer first, with a card to pay: the desk waits, then is told a payment is open on the website; paid, the booking is where the customer put it', async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const [customer, desk] = await oneThenTheOther(scene, await online(scene, scene.toPeak, '5.00'), desksMove(scene), 'bookings')
    expect(customer).toMatchObject({ answered: { payment: { amount: '6.00' } } })
    expect(desk).toEqual({ refused: 'website_payment_open' })
    // Held: the new places taken, the old ones kept until it is paid.
    expect(await left(scene)).toMatchObject({ on: 'toPeak', places: { from: 2, toPeak: 2 } })
    expect(await pays(scene, customer)).toMatchObject({ status: 'paid' })
    expect(await left(scene)).toEqual({ on: 'toPeak', status: 'confirmed', paid: '51.00', places: { toPeak: 2 } })
    expect([await balance(scene), await payments(scene), asked(scene), await moved(scene), await emails(scene)]).toEqual(['25.00', ['finalised'], [4000, 600], 1, 1])
  })

  it("the customer first, all of it on store credit: moved there and then; the desk's £11 is no longer what is due, so its press is refused", async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const [customer, desk] = await oneThenTheOther(scene, await online(scene, scene.toPeak, '11.00'), desksMove(scene), 'bookings')
    expect(customer).toMatchObject({ answered: { payment: null } })
    expect(desk).toEqual({ refused: 'cash_amount_changed' })
    expect(await left(scene)).toEqual({ on: 'toPeak', status: 'confirmed', paid: '51.00', places: { toPeak: 2 } })
    expect([await balance(scene), await payments(scene), asked(scene), await moved(scene), await emails(scene)]).toEqual(['19.00', [], [4000], 1, 1])
  })

  it('both at once, free-running: one of them moves it, the other is refused, and the money is the winner’s alone (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await twoSeats({ storeCredit: '30' })
      const byCard = round % 2 === 0
      const press = await online(scene, scene.toPeak, byCard ? null : '11.00')
      const [desk, customer] = await Promise.all([desksMove(scene)(second), press(third)])
      expect([desk, customer].filter((answer) => 'answered' in answer)).toHaveLength(1)
      if ('answered' in desk) {
        expect(customer).toEqual({ refused: 'amount_changed' })
        expect([await left(scene), await balance(scene), asked(scene)]).toEqual([{ on: 'desksPeak', status: 'confirmed', paid: '51.00', places: { desksPeak: 2 } }, '30.00', [4000]])
      } else {
        expect(desk).toEqual({ refused: byCard ? 'website_payment_open' : 'cash_amount_changed' })
        if (byCard) expect(await pays(scene, customer)).toMatchObject({ status: 'paid' })
        expect([await left(scene), await balance(scene), asked(scene)]).toEqual([
          { on: 'toPeak', status: 'confirmed', paid: '51.00', places: { toPeak: 2 } },
          byCard ? '30.00' : '19.00',
          byCard ? [4000, 1100] : [4000],
        ])
      }
    }
  })
})

describe('an online move against a desk cancel (W92m, R2)', () => {
  it("the cancel first: the customer's press waits, then hears the booking is cancelled; £40 back once, nothing taken for the move", async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const [cancel, customer] = await oneThenTheOther(scene, desksCancel(scene, 40), await online(scene, scene.toPeak, '5.00'), 'bookings')
    expect(cancel).toMatchObject({ answered: { cardRefundedAmount: 40 } })
    expect(customer).toEqual({ refused: 'booking_cancelled' })
    expect(await left(scene)).toEqual({ on: 'from', status: 'cancelled', paid: '40.00', places: {} })
    expect([await balance(scene), await payments(scene), asked(scene), refunded(scene), await moved(scene), await emails(scene)]).toEqual(['30.00', [], [4000], [4000], 0, 0])
  })

  it('the customer first, with a card to pay: the cancel waits, then is refused for the open payment, with nothing given back; once it is paid, the cancel gives back all of it', async () => {
    const scene = await twoSeats()
    const [customer, cancel] = await oneThenTheOther(scene, await online(scene, scene.toPeak), desksCancel(scene, 40), 'bookings')
    expect(customer).toMatchObject({ answered: { payment: { amount: '11.00' } } })
    expect(cancel).toEqual({ refused: 'website_payment_open' })
    expect(refunded(scene)).toEqual([])
    expect(await pays(scene, customer)).toMatchObject({ status: 'paid' })
    expect(await desksCancel(scene, 51)(second)).toMatchObject({ answered: { cardRefundedAmount: 51 } })
    expect(await left(scene)).toMatchObject({ status: 'cancelled', places: {} })
    expect([refunded(scene).sort(), scene.stripe.netPence]).toEqual([[1100, 4000], 0])
  })

  it('the customer first, on store credit: moved; the cancel’s £40 is no longer right, so it is refused with nothing given back', async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const [customer, cancel] = await oneThenTheOther(scene, await online(scene, scene.toPeak, '11.00'), desksCancel(scene, 40), 'bookings')
    expect(customer).toMatchObject({ answered: { payment: null } })
    expect(cancel).toEqual({ refused: 'refund_changed' })
    expect(await left(scene)).toEqual({ on: 'toPeak', status: 'confirmed', paid: '51.00', places: { toPeak: 2 } })
    expect([await balance(scene), refunded(scene)]).toEqual(['19.00', []])
  })

  it('a cheaper move and the cancel at once, free-running: the £11 goes back as store credit or the £51 to the card, never both (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await twoSeats({ at: 'peak' })
      const press = await online(scene, scene.toCore)
      const [cancel, customer] = await Promise.all([desksCancel(scene, 51)(second), press(third)])
      expect([cancel, customer].filter((answer) => 'answered' in answer)).toHaveLength(1)
      if ('answered' in cancel) {
        expect(customer).toEqual({ refused: 'booking_cancelled' })
        expect([await left(scene), await balance(scene), refunded(scene)]).toEqual([{ on: 'from', status: 'cancelled', paid: '51.00', places: {} }, '0.00', [5100]])
      } else {
        expect(cancel).toEqual({ refused: 'refund_changed' })
        expect([await left(scene), await balance(scene), refunded(scene)]).toEqual([{ on: 'toCore', status: 'confirmed', paid: '40.00', places: { toCore: 2 } }, '11.00', []])
      }
    }
  })
})

describe('the same customer in two tabs (W92m)', () => {
  it('the same move pressed twice at once: one payment asked for, the other refused while it waits', async () => {
    const scene = await twoSeats({ storeCredit: '30' })
    const press = await online(scene, scene.toPeak, '5.00')
    const [ahead, behind] = await oneThenTheOther(scene, press, press, 'bookings')
    expect(ahead).toMatchObject({ answered: { payment: { amount: '6.00' } } })
    expect(behind).toEqual({ refused: 'website_payment_open' })
    expect([await payments(scene), asked(scene), await balance(scene)]).toEqual([['pending'], [4000, 600], '25.00'])
  })

  it('two different moves at once, on store credit, free-running: one is made, the other finds its price changed; paid for once (20 rounds)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const scene = await twoSeats({ storeCredit: '30' })
      const [toOne, toOther] = [await online(scene, scene.toPeak, '11.00'), await online(scene, scene.desksPeak, '11.00')]
      const answers = await Promise.all([toOne(second), toOther(third)])
      expect(answers.filter((answer) => 'answered' in answer)).toHaveLength(1)
      expect(answers.filter((answer) => 'refused' in answer)).toEqual([{ refused: 'amount_changed' }])
      const on = 'answered' in answers[0] ? 'toPeak' : 'desksPeak'
      expect(await left(scene)).toEqual({ on, status: 'confirmed', paid: '51.00', places: { [on]: 2 } })
      expect([await balance(scene), await moved(scene)]).toEqual(['19.00', 1])
    }
  })
})
