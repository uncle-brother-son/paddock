import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type { CustomerOrderInput } from '@/contracts'
import { DbError, type Db, type SqlParam, type Tx } from '@/server/db'
import { lockAndLoadBooking } from '@/server/rules/bookings/load-booking'
import { removeGuest, type RemoveGuestOptions } from '@/server/rules/bookings/remove-guest'
import { LOCK_CUSTOMER_SQL } from '@/server/rules/customers/card-steps'
import { finaliseOrder } from '@/server/rules/orders/finalise-order'
import { placeWebsiteOrder, type WebsiteOrderDeps } from '@/server/rules/orders/website-order'
import { holdingAfter, outcomeOf, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { saveCustomerDetails } from './account-details'

// Brief W92e2 (WQ206) on real Postgres 17.6, each press on its own connection (PGlite is one session and can't show one
// press waiting for another). A name changed on Personal info renames the customer's own place on their bookings still
// to come, so Save details holds those bookings, before the customer's row (LOCK_ORDER), as a booking change holds its
// booking and then its customer. Remove Guest on one of those bookings at the same moment: whichever comes first, the
// other waits on the booking's row, and both finish. Each race is held until Postgres itself reports the second press
// as blocked by the first, so none can pass by timing. The control shows what the order keeps away: the customer's row
// taken before the booking, against a booking change's own lock, is a deadlock.
//
// Brief W92e3 (the W92e2 review's S1 to S5, the W92e2 report's 6.1): the same against what else takes the customer's row.
// A website order's T2 takes it straight after the order's, before it touches the event booking (S1, S5); a membership
// refund's order of locks (the customer, then a credit booking) can still deadlock with Save details, which then runs
// once more (S2); a checkout that commits a new booking while the rename waits makes the rename run again (S4); and a
// checkout that waits on the rename names the customer's own place as their record now reads (6.1).
//
// Brief W92f (the W92e34 review's S1): a booking held past the save's lock timeout ends it with Postgres's 55P03, a
// definite refusal (`try_again`), never run again.

vi.setConfig({ testTimeout: 60_000 })

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let publicType = ''
let band = ''
let plan = ''
let staffId = ''

beforeAll(async () => {
  pg = await startRealPostgres()
  // W92e3 (S2): the refund's stand-in below gives its own transaction a long deadlock check, so Save details' is the one
  // that fires. `deadlock_timeout` is a superuser setting and the tests connect as paddock_worker (NOSUPERUSER), so that
  // role is given leave to set it, as place-order-postgres.test.ts does.
  await pg.admin.unsafe('GRANT SET ON PARAMETER deadlock_timeout TO paddock_worker')
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  publicType = await fixtures.serviceType(first)
  band = await fixtures.band(first, { price: '20.00' })
  plan = await fixtures.plan(first, { level: 'core', sessions_included: 4 })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92e2-race@example.com', can_issue_refunds: true })
  // W92e3: the website books a session only up to the date sessions are made up to (sessions/online-booking.ts).
  await first.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2035-12-31')")
})
afterAll(() => pg.stop())

let day = 0
/** A day of its own in June 2032 for each booking: still to come by the real clock. */
function nextSlot(): { start_time: string; end_time: string } {
  day += 1
  const start = new Date(Date.UTC(2032, 5, day, 10))
  return { start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() }
}

/**
 * Sam's public booking for three (£60, paid on the card) still to come, as remove-postgres.test.ts makes it: Sam's own
 * place, Alex's and Bea's (£20 each, paid).
 */
async function bookingWithAGuest(stripe: FakeStripe): Promise<{ customerId: string; bookingId: string; guestId: string }> {
  const customerId = await fixtures.customer(first, { first_name: 'Sam', last_name: 'Test' })
  const slot = nextSlot()
  const sessionId = await fixtures.session(first, { service_type_id: publicType, band_id: band, capacity: 10, total_booked: 3, ...slot })
  const bookingId = await fixtures.booking(first, { session_id: sessionId, customer_id: customerId, price_paid: '60', party_size: 3, band_id: band, redemption_source: 'paid', ...slot })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Sam Test', unit_price: '20.00', pay_by: 'paid' })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'additional_guest', guest_name: 'Alex Guest', unit_price: '20.00', pay_by: 'paid' })
  const guestId = await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'additional_guest', guest_name: 'Bea Guest', unit_price: '20.00', pay_by: 'paid' })
  stripe.addCustomer('cus_w92e2')
  const intent = await stripe.paymentIntents.create({ amount: 6000, currency: 'gbp', customer: 'cus_w92e2', payment_method: 'pm_w92e2', off_session: true, confirm: true })
  const orderId = await insert(first, 'orders', { customer_id: customerId, order_total: '60.00', payment_status: 'paid', stripe_payment_intent_id: intent.id, payment_method: 'card', order_source: 'staff_created' })
  await insert(first, 'order_line_items', { order_id: orderId, booking_id: bookingId, item_type: 'booking', quantity: 1, unit_price: '60.00', line_total: '60.00' })
  return { customerId, bookingId, guestId }
}

const options = (stripe: FakeStripe): RemoveGuestOptions => ({ actor: { type: 'staff', id: staffId }, requestId: 'w92e2-race', stripe: () => stripe, canIssueRefunds: true })
/** Staff remove Bea, her £20 to Sam's store credit. */
const removeBea = (db: Db, guestId: string, stripe: FakeStripe) => removeGuest(db, guestId, { confirmedRefundAmount: 20, refundMethod: 'credit' }, options(stripe))
/** Sam, on Personal info, changes his first name (his page shows `phone` as his mobile: none unless given; W92e4: `seen`). */
const renameSam = (db: Db, customerId: string, phone = '') =>
  saveCustomerDetails(db, customerId, { firstName: 'Samuel', lastName: 'Test', phone, seen: { firstName: 'Sam', lastName: 'Test', phone } }, crypto.randomUUID(), null)
const placesOf = async (bookingId: string) => (await first.query<{ guest_name: string }>('SELECT guest_name FROM booking_guests WHERE booking_id = $1::uuid', [bookingId])).map((row) => row.guest_name).sort()
const renamedOf = async (customerId: string) =>
  (await first.query<{ renamed: unknown }>("SELECT details->'renamed' AS renamed FROM audit_log WHERE action = 'customer.details_changed' AND entity_id = $1", [customerId])).map((row) => row.renamed)

describe('Save details renaming the customer\'s own place, and Remove Guest on the same booking at the same moment (WQ206)', () => {
  it("the rename first: Remove Guest waits for it on the booking's row, then removes Bea; Sam's place renamed, Alex's kept", async () => {
    const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
    const { customerId, bookingId, guestId } = await bookingWithAGuest(stripe)
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE booking_guests SET guest_name'))
    const renamed = outcomeOf(renameSam(held.db, customerId))
    const holder = await held.holding
    const removed = outcomeOf(removeBea(second, guestId, stripe))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    held.release()
    expect(await renamed).toMatchObject({ answered: { firstName: 'Samuel' } })
    expect(await removed).toMatchObject({ answered: { removed: true, storeCreditRefundedAmount: 20 } })
    expect(await placesOf(bookingId)).toEqual(['Alex Guest', 'Samuel Test'])
    expect(await renamedOf(customerId)).toEqual([{ bookings: 1, eventBookings: 0 }])
  })

  it("Remove Guest first: the rename waits on the booking's row (its first lock, before the customer's), then renames once Bea is gone", async () => {
    const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
    const { customerId, bookingId, guestId } = await bookingWithAGuest(stripe)
    const held = holdingAfter(first, (sql) => sql.startsWith('DELETE FROM booking_guests'))
    const removed = outcomeOf(removeBea(held.db, guestId, stripe))
    const holder = await held.holding
    const renamed = outcomeOf(renameSam(second, customerId))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    held.release()
    expect(await removed).toMatchObject({ answered: { removed: true, storeCreditRefundedAmount: 20 } })
    expect(await renamed).toMatchObject({ answered: { firstName: 'Samuel' } })
    expect(await placesOf(bookingId)).toEqual(['Alex Guest', 'Samuel Test'])
    expect(await renamedOf(customerId)).toEqual([{ bookings: 1, eventBookings: 0 }])
  })

  it("control: the order is what keeps them apart. The customer's row taken before the booking, against a booking change's own lock (the booking, then its customer: lockAndLoadBooking, as Remove Guest takes it), is a deadlock, and Postgres fails one of the two", async () => {
    const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
    const { customerId, bookingId } = await bookingWithAGuest(stripe)
    const held = holdingAfter(second, (sql) => sql.startsWith('SELECT id FROM customers'))
    const customerFirst = held.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customerId])
      await tx.query('SELECT id FROM bookings WHERE id = $1::uuid FOR NO KEY UPDATE', [bookingId])
    })
    const holder = await held.holding
    const bookingChange = first.transaction((tx) => lockAndLoadBooking(tx, { bookingId, ownSession: true }))
    const waiter = await sessionBlockedBy(pg, holder)
    // The booking change holds the booking, and waits for the customer's row.
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    held.release()
    const ended = await Promise.allSettled([customerFirst, bookingChange])
    // The Worker's database layer gives a deadlock as its timeout (DbTimeoutError), with Postgres's own code in `detail`.
    const failed = ended.flatMap((one) => (one.status === 'rejected' ? [one.reason instanceof DbError ? (one.reason.detail ?? '') : String(one.reason)] : []))
    expect(failed).toEqual([expect.stringMatching(/^40P01: deadlock detected/)])
  })
})

// --- W92e3: Save details and what else takes the customer's row

/** The website's Stripe (the fake), its ids marked so they never meet another test's. */
const websiteStripe = new FakeStripe({ idTag: 'w92e3' })
const system = { type: 'system' as const, id: null }
const websiteDeps = (): WebsiteOrderDeps => ({
  requestId: crypto.randomUUID(),
  startedAt: Date.now(),
  stripe: () => websiteStripe,
  codeLimiter: null,
  waiverVersion: async () => '2026-11-27T10:15:02Z',
  orderToken: async () => null,
})

/** What a press ended with: 'done', or Postgres's own words for why it failed (a deadlock's start "40P01: deadlock detected"). */
const endOf = (press: Promise<unknown>): Promise<string> =>
  press.then(
    () => 'done',
    (err: unknown) => (err instanceof DbError ? (err.detail ?? err.message) : String(err))
  )

/** T2, as the page's settle, Stripe's notice or reconcile runs it. */
const t2 = (db: Db, orderId: string, paid: Stripe.PaymentIntent) => finaliseOrder(db, orderId, paid, { actor: system, requestId: crypto.randomUUID() })

/**
 * Sam (no mobile on file) buys one place at a public event in 2099 on the website and types a mobile: T1 writes the event
 * booking pending and the record's where-none save ({ phone }), with no card to save and no membership. The fake Stripe
 * takes the £40. (The W92e2 review's proof, briefs/W92e2-review-logs/w92e2r-proof.test.ts.txt.)
 */
async function eventOrderPaid(): Promise<{ customerId: string; orderId: string; eventBookingId: string; paid: Stripe.PaymentIntent }> {
  const customerId = await fixtures.customer(first, { first_name: 'Sam', last_name: 'Test' })
  const sanity = `w92e3-${crypto.randomUUID().slice(0, 8)}`
  await fixtures.event(first, { sanity_event_id: sanity })
  const input = {
    events: [{ lineId: 'e-1', event: sanity, places: 1, accountHolderAttending: true, attendees: [{ name: 'Sam Test', dateOfBirth: '1990-01-01' }] }],
    contact: { phone: '07123 456789' },
    agreed: { terms: true, safety: true },
    confirmed: { amountDue: '40.00', toPay: '40.00' },
  } as CustomerOrderInput
  const placed = await placeWebsiteOrder(first, input, { kind: 'customer', customerId }, websiteDeps())
  const intent = placed.payment?.paymentIntentId as string
  websiteStripe.confirmCardPayment(intent)
  const [row] = await first.query<{ event_booking_id: string; status: string; save_if_none: unknown; save_card: unknown }>(
    `SELECT l.event_booking_id, eb.status, o.reader_payment->'save_if_none' AS save_if_none, o.reader_payment->'save_card' AS save_card
       FROM order_line_items l JOIN event_bookings eb ON eb.id = l.event_booking_id JOIN orders o ON o.id = l.order_id
      WHERE l.order_id = $1::uuid AND l.item_type = 'event'`,
    [placed.orderId]
  )
  expect(row).toMatchObject({ status: 'pending', save_if_none: { phone: expect.any(String) }, save_card: false })
  return { customerId, orderId: placed.orderId, eventBookingId: row?.event_booking_id as string, paid: await websiteStripe.paymentIntents.retrieve(intent, { expand: ['latest_charge'] }) }
}

/** Whether another session could take the event booking's row now (NOWAIT): false while a press holds it. */
async function eventBookingFree(eventBookingId: string): Promise<boolean> {
  try {
    await third.transaction((tx) => tx.query('SELECT id FROM event_bookings WHERE id = $1::uuid FOR NO KEY UPDATE NOWAIT', [eventBookingId]))
    return true
  } catch (err) {
    if (err instanceof DbError && (err.detail ?? '').startsWith('55P03')) return false
    throw err
  }
}

/** The order, its event booking, Sam's row, his own place there and the order's `order.paid` rows, as they stand. */
const eventOrderState = async (customerId: string, orderId: string, eventBookingId: string) => ({
  order: (await first.query<{ payment_status: string }>('SELECT payment_status FROM orders WHERE id = $1::uuid', [orderId]))[0]?.payment_status,
  eventBooking: (await first.query<{ status: string }>('SELECT status FROM event_bookings WHERE id = $1::uuid', [eventBookingId]))[0]?.status,
  customer: (await first.query<{ first_name: string; phone: string | null }>('SELECT first_name, phone FROM customers WHERE id = $1::uuid', [customerId]))[0],
  place: (await first.query<{ name: string }>("SELECT name FROM event_attendees WHERE event_booking_id = $1::uuid AND attendee_type = 'account_holder'", [eventBookingId]))[0]?.name,
  paidRows: (await first.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'order.paid' AND entity_id = $1", [orderId]))[0]?.n,
})

/** Paid, confirmed, the mobile saved where none was, Sam's place renamed, one `order.paid`: both presses' work, once. */
const BOTH_DONE = { order: 'paid', eventBooking: 'confirmed', customer: { first_name: 'Samuel', phone: '07123 456789' }, place: 'Samuel Test', paidRows: 1 }

/**
 * `db`, its transactions skipping T2's customer lock (customers/card-steps.ts's LOCK_CUSTOMER_SQL): T2 as it was before
 * W92e3 for an order with no card to save and no membership. The control only.
 */
function withoutT2CustomerLock(db: Db): Db {
  const skipping = (tx: Tx): Tx =>
    new Proxy(tx, {
      get(inner, property, receiver) {
        if (property !== 'query') return Reflect.get(inner, property, receiver) as unknown
        return async (sql: string, params?: readonly SqlParam[]) => (sql === LOCK_CUSTOMER_SQL ? [{ id: params?.[0] }] : inner.query(sql, params))
      },
    })
  return new Proxy(db, {
    get(inner, property, receiver) {
      if (property !== 'transaction') return Reflect.get(inner, property, receiver) as unknown
      return <R>(fn: (tx: Tx) => Promise<R>) => inner.transaction((tx) => fn(skipping(tx)))
    },
  })
}

/** `db`, counting the transactions run on it: how many times a save ran. */
function counting(db: Db): { db: Db; runs: () => number } {
  let runs = 0
  const counted = new Proxy(db, {
    get(inner, property, receiver) {
      if (property !== 'transaction') return Reflect.get(inner, property, receiver) as unknown
      return <R>(fn: (tx: Tx) => Promise<R>) => {
        runs += 1
        return inner.transaction(fn)
      }
    },
  })
  return { db: counted, runs: () => runs }
}

describe("Save details and a website event order's T2 at the same moment (W92e3: the W92e2 review's S1 and S5)", () => {
  beforeAll(() => {
    vi.stubEnv('ORDER_SWITCH', 'website_orders,customer_details')
    vi.stubEnv('LINK_SIGNING_SECRET', 'w92e3-postgres-link-signing-secret-for-tests')
  })
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  it("the rename first, held once it holds Sam's row: T2 waits for that row straight after the order's, the event booking still free; let go, both finish", async () => {
    const { customerId, orderId, eventBookingId, paid } = await eventOrderPaid()
    const held = holdingAfter(first, (sql) => sql.startsWith('SELECT first_name, last_name, phone'))
    const renamed = endOf(renameSam(held.db, customerId))
    const holder = await held.holding
    const paying = endOf(t2(second, orderId, paid))
    const waiter = await sessionBlockedBy(pg, holder)
    const waitedOn = await waitingOn(pg, waiter)
    const eventBookingFreeWhileT2Waits = await eventBookingFree(eventBookingId)
    held.release()
    // Before W92e3, T2 held the event booking here (PAID_SQL's `event` part) and the rename then waited for it: 40P01.
    expect({ waitedOn, eventBookingFreeWhileT2Waits, rename: await renamed, t2: await paying, state: await eventOrderState(customerId, orderId, eventBookingId) }).toEqual({
      waitedOn: ['customers'],
      eventBookingFreeWhileT2Waits: true,
      rename: 'done',
      t2: 'done',
      state: BOTH_DONE,
    })
    expect(await renamedOf(customerId)).toEqual([{ bookings: 0, eventBookings: 1 }])
  })

  it("T2 first, held once it has marked the order paid: the rename waits on Sam's row, then renames his place on the confirmed booking", async () => {
    const { customerId, orderId, eventBookingId, paid } = await eventOrderPaid()
    const held = holdingAfter(second, (sql) => sql.startsWith('WITH paid AS'))
    const paying = endOf(t2(held.db, orderId, paid))
    const holder = await held.holding
    // His page, opened after the checkout, shows the mobile it saved.
    const renamed = endOf(renameSam(first, customerId, '07123 456789'))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    held.release()
    expect({ t2: await paying, rename: await renamed, state: await eventOrderState(customerId, orderId, eventBookingId) }).toEqual({ t2: 'done', rename: 'done', state: BOTH_DONE })
    expect(await renamedOf(customerId)).toEqual([{ bookings: 0, eventBookings: 1 }])
  })

  it("control: T2 without that lock (as before W92e3, emulated) takes the event booking and then waits for Sam's row; the rename then waits for the event booking: a deadlock, and Postgres ends one of the two (40P01)", async () => {
    const { customerId, orderId, eventBookingId, paid } = await eventOrderPaid()
    const held = holdingAfter(first, (sql) => sql.startsWith('SELECT first_name, last_name, phone'))
    const renamed = endOf(renameSam(held.db, customerId))
    const holder = await held.holding
    const paying = endOf(t2(withoutT2CustomerLock(second), orderId, paid))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    expect(await eventBookingFree(eventBookingId)).toBe(false)
    held.release()
    const ended = [await renamed, await paying]
    expect(ended.filter((one) => one !== 'done')).toEqual([expect.stringMatching(/^40P01: deadlock detected/)])
    // Nothing lost: a T2 ended this way leaves the order pending for the next settle or reconcile, which finishes it.
    if (ended[1] !== 'done') expect(await endOf(t2(second, orderId, paid))).toBe('done')
    expect(await eventOrderState(customerId, orderId, eventBookingId)).toMatchObject({ order: 'paid', eventBooking: 'confirmed', paidRows: 1 })
  })
})

/** Sam, a member, with a booking still to come on his membership's credit (Sam's own place on it). */
async function creditBookingToCome(): Promise<{ customerId: string; membershipId: string; bookingId: string }> {
  const customerId = await fixtures.customer(first, { first_name: 'Sam', last_name: 'Test' })
  const membershipId = await fixtures.membership(first, { customer_id: customerId, plan_id: plan })
  const slot = nextSlot()
  const sessionId = await fixtures.session(first, { service_type_id: publicType, band_id: band, capacity: 10, total_booked: 1, ...slot })
  const bookingId = await fixtures.booking(first, { session_id: sessionId, customer_id: customerId, party_size: 1, band_id: band, redemption_source: 'membership_credit', redeemed_membership_id: membershipId, ...slot })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Sam Test', unit_price: '20.00', pay_by: 'membership_credit' })
  return { customerId, membershipId, bookingId }
}

describe("Save details against a membership refund's order of locks (W92e3: the W92e2 review's S2)", () => {
  it("a deadlock: the refund holds Sam's row and then flags his credit booking still to come (as R1 does), while Save details holds that booking and waits for his row. Postgres ends Save details, which runs once more and saves: renamed once, one audit row", async () => {
    const { customerId, membershipId, bookingId } = await creditBookingToCome()
    const step = deferred()
    let announce: (pid: number) => void = () => {}
    const refundPid = new Promise<number>((resolve) => {
      announce = resolve
    })
    // The refund's R1 as orders/refund-lines.ts runs it for a membership line: the customer's row (refunds/locks.ts,
    // after the order's), then flag_uncovered_credit_bookings, which marks the credit bookings still to come Payment
    // needed. Its deadlock check is put off to 10 seconds, so Save details' (after a second) is the one that fires.
    const refund = endOf(
      second.transaction(async (tx) => {
        await tx.query("SET LOCAL deadlock_timeout = '10s'")
        expect((await tx.query<{ wait: string }>("SELECT current_setting('deadlock_timeout') AS wait"))[0]?.wait).toBe('10s')
        await tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customerId])
        announce((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid as number)
        await step.promise
        await tx.query("SELECT public.flag_uncovered_credit_bookings($1::uuid, ((now() AT TIME ZONE 'Europe/London')::date - 1)) AS flagged", [membershipId])
      })
    )
    const holder = await refundPid
    const saving = counting(first)
    const renamed = endOf(renameSam(saving.db, customerId))
    const waiter = await sessionBlockedBy(pg, holder)
    // Save details holds the credit booking (its first lock) and waits for Sam's row.
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    step.resolve()
    expect({ refund: await refund, rename: await renamed, runs: saving.runs() }).toEqual({ refund: 'done', rename: 'done', runs: 2 })
    expect((await first.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1::uuid', [bookingId]))[0]?.status).toBe('payment_needed')
    expect(await placesOf(bookingId)).toEqual(['Samuel Test'])
    expect(await renamedOf(customerId)).toEqual([{ bookings: 1, eventBookings: 0 }])
  })
})

/** Sam's checkout for himself at one public session (£20 on the card), his place named as his page sent it. */
const sessionOrder = (sessionId: string, holderName: string): CustomerOrderInput =>
  ({
    bookings: [{ lineId: 'b-1', session: sessionId, people: 1, guests: [{ name: holderName, dateOfBirth: '1990-01-01' }] }],
    agreed: { terms: true, safety: true },
    confirmed: { amountDue: '20.00', toPay: '20.00' },
  }) as CustomerOrderInput
const bookingOfOrder = async (orderId: string): Promise<string> =>
  (await first.query<{ booking_id: string }>("SELECT booking_id FROM order_line_items WHERE order_id = $1::uuid AND item_type = 'booking'", [orderId]))[0]?.booking_id as string

describe("Save details and a checkout for the same customer at the same moment (W92e3: the W92e2 review's S4, the W92e2 report's 6.1)", () => {
  beforeAll(() => {
    vi.stubEnv('ORDER_SWITCH', 'website_orders,customer_details')
    vi.stubEnv('LINK_SIGNING_SECRET', 'w92e3-postgres-link-signing-secret-for-tests')
  })
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  it("S4: the checkout's T1 holds Sam's row and commits a new booking while the rename waits for it: the rename runs again, holding that booking first, and renames Sam's place on it; one audit row", async () => {
    const customerId = await fixtures.customer(first, { first_name: 'Sam', last_name: 'Test' })
    const sessionId = await fixtures.session(first, { service_type_id: publicType, band_id: band, capacity: 10, ...nextSlot() })
    const held = holdingAfter(second, (sql) => sql.startsWith('SELECT s.ids AS session_ids'))
    const ordering = placeWebsiteOrder(held.db, sessionOrder(sessionId, 'Sam Test'), { kind: 'customer', customerId }, websiteDeps())
    const holder = await held.holding
    const saving = counting(first)
    const renamed = endOf(renameSam(saving.db, customerId))
    const waiter = await sessionBlockedBy(pg, holder)
    // The rename held Sam's bookings still to come (none yet) and waits for his row.
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    held.release()
    const order = await ordering
    expect({ rename: await renamed, runs: saving.runs() }).toEqual({ rename: 'done', runs: 2 })
    expect(await placesOf(await bookingOfOrder(order.orderId))).toEqual(['Samuel Test'])
    expect(await renamedOf(customerId)).toEqual([{ bookings: 1, eventBookings: 0 }])
  })

  it("6.1: a checkout that waits on the rename (its page sent the old name) names Sam's place as his record reads under T1's lock", async () => {
    const customerId = await fixtures.customer(first, { first_name: 'Sam', last_name: 'Test' })
    const sessionId = await fixtures.session(first, { service_type_id: publicType, band_id: band, capacity: 10, ...nextSlot() })
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE customers SET first_name'))
    const renamed = endOf(renameSam(held.db, customerId))
    const holder = await held.holding
    const ordering = placeWebsiteOrder(second, sessionOrder(sessionId, 'Sam Test'), { kind: 'customer', customerId }, websiteDeps())
    const waiter = await sessionBlockedBy(pg, holder)
    // T1's first lock is the customer's row (LOCK_ORDER), held by the rename.
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    held.release()
    expect(await renamed).toBe('done')
    const order = await ordering
    expect(await placesOf(await bookingOfOrder(order.orderId))).toEqual(['Samuel Test'])
    // The rename found no booking to rename: T1 named the place.
    expect(await renamedOf(customerId)).toEqual([{ bookings: 0, eventBookings: 0 }])
  })
})

describe("Save details waiting on a booking held past the lock timeout (W92f: the W92e34 review's S1)", () => {
  it("Remove Guest holds Sam's booking still to come past the 5-second lock timeout: Save details, waiting for it, is ended by Postgres (55P03) and refused `try_again`, not run again and nothing saved; once let go, a new press renames", async () => {
    const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
    const { customerId, bookingId, guestId } = await bookingWithAGuest(stripe)
    const held = holdingAfter(second, (sql) => sql.startsWith('DELETE FROM booking_guests'))
    const removed = outcomeOf(removeBea(held.db, guestId, stripe))
    const holder = await held.holding
    const saving = counting(first)
    const renamed = outcomeOf(renameSam(saving.db, customerId))
    const waiter = await sessionBlockedBy(pg, holder)
    // The rename's first lock is the booking (LOCK_ORDER), held by Remove Guest; it is held past the rename's lock timeout
    // (server/db/client.ts, LOCK_TIMEOUT_MS).
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    expect(await renamed).toEqual({ refused: 'try_again' })
    expect(saving.runs()).toBe(1)
    held.release()
    expect(await removed).toMatchObject({ answered: { removed: true, storeCreditRefundedAmount: 20 } })
    expect([await placesOf(bookingId), await renamedOf(customerId)]).toEqual([['Alex Guest', 'Sam Test'], []])
    expect(await outcomeOf(renameSam(first, customerId))).toMatchObject({ answered: { firstName: 'Samuel' } })
    expect(await placesOf(bookingId)).toEqual(['Alex Guest', 'Samuel Test'])
    expect(await renamedOf(customerId)).toEqual([{ bookings: 1, eventBookings: 0 }])
  })
})
