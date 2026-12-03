import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db, Tx } from '@/server/db'
import { lockForBooking } from '@/server/rules/bookings/locks'
import { cancelEventPlaces } from '@/server/rules/events/cancel-places'
import { holdingAfter, outcomeOf, pressBy, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { STAFF_WAIVER_EMAIL_WORDS as WORDS } from './failure-messages'
import { ATTENDEE_PLACE_SQL, GUEST_PLACE_SQL, sendWaiverEmailByHand } from './staff-waiver-email'

// Brief W90d5 item 2 (WQ187): Send waiver email against a cancel, on real Postgres 17.6, each on its own connection
// (PGlite is one session and can't show one press waiting for another). The press holds its booking (or its event)
// FOR SHARE before it reads the place, as the waiver flags do, so a cancel at the same moment is either wholly before
// it (nothing to sign, nothing queued) or after it. Each race is held until Postgres itself reports the press as
// blocked by the cancel, so none can pass by timing, and each has a control: the place's own read, without the hold,
// doesn't wait and reads the place as still booked. And the press as real Postgres runs it, on each kind of place
// (the rule's other tests, staff-waiver-email.test.ts, run on PGlite).

let pg: RealPostgres
let first: Db
let second: Db
let jo = ''
let tia = ''
let sauna = ''
let band = ''
let n = 0

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  jo = await insert(first, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w90d5-race-jo@example.com', can_issue_refunds: true, can_manage_pricing: true })
  tia = await insert(first, 'staff', { role: 'staff', first_name: 'Tia', last_name: 'Team', email: 'w90d5-race-tia@example.com' })
  sauna = await fixtures.serviceType(first, { name: 'Sauna' })
  band = await fixtures.band(first)
})
afterAll(() => pg.stop())

const ALEX = 'alex@example.com'

/**
 * A session booking of its own customer on its own day (a customer has one booking a day; live bookings may not
 * overlap), in 2031: the booker's own place, and Alex's, unsigned, with an email.
 */
async function sessionBooking(): Promise<{ id: string; alex: string }> {
  n += 1
  const day = new Date(Date.UTC(2031, 3, n)).toISOString().slice(0, 10)
  const session = await fixtures.session(first, { service_type_id: sauna, band_id: band, start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const id = await fixtures.booking(first, { session_id: session, customer_id: await fixtures.customer(first), party_size: 2, status: 'confirmed', price_paid: '40.00', redemption_source: 'paid', start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const guest = (name: string, type: string, email: string | null, second: number) =>
    insert(first, 'booking_guests', { booking_id: id, guest_type: type, guest_name: name, guest_email: email, unit_price: '20.00', pay_by: 'paid', waiver_accepted: false, created_at: `2031-01-01 09:00:0${second}+00` })
  await guest('Sam Test', 'account_holder', null, 0)
  const alex = await guest('Alex Guest', 'additional_guest', ALEX, 1)
  return { id, alex }
}

/**
 * An event of its own (on sale, in 2099: the fixture's), with one confirmed booking of two £40 places on a cash order:
 * the booker's own place, and Alex's, unsigned, with an email.
 */
async function eventBooking(): Promise<{ bookingId: string; orderId: string; alex: string }> {
  const customerId = await fixtures.customer(first)
  const eventId = await fixtures.event(first, { capacity: 10, places_booked: 2 })
  const orderId = await insert(first, 'orders', { customer_id: customerId, order_total: '80.00', payment_status: 'paid', payment_method: 'cash', order_source: 'staff_created' })
  const bookingId = await insert(first, 'event_bookings', { event_id: eventId, customer_id: customerId, places: 2, status: 'confirmed', price_paid: '80.00' })
  const place = (name: string, type: string, email: string | null, second: number) =>
    insert(first, 'event_attendees', { event_booking_id: bookingId, attendee_type: type, name, email, unit_price: '40.00', price_level: 'public', waiver_accepted: false, created_at: `2031-01-01 10:00:0${second}+00` })
  await place('Sam Test', 'account_holder', null, 0)
  const alex = await place('Alex Guest', 'guest', ALEX, 1)
  await insert(first, 'order_line_items', { order_id: orderId, item_type: 'event', quantity: 2, unit_price: '40.00', line_total: '80.00', event_booking_id: bookingId })
  return { bookingId, orderId, alex }
}

const backendPid = async (tx: Tx) => (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid as number

/**
 * A cancel as far as the booking goes (as bookings/admin-postgres.test.ts has it): the booking's own locks, as every
 * cancel, move, settle and refund takes them first, then its status; on the first connection, held open after its write
 * until `release()`.
 */
function heldBookingCancel(bookingId: string) {
  const gate = deferred()
  let announce: (pid: number) => void = () => {}
  const holding = new Promise<number>((resolve) => {
    announce = resolve
  })
  const done = first.transaction(async (tx) => {
    if (!(await lockForBooking(tx, { bookingId, ownSession: true }))) throw new Error('The booking to cancel is not there.')
    await tx.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1::uuid", [bookingId])
    announce(await backendPid(tx))
    await gate.promise
  })
  return { holding, release: gate.resolve, done }
}

/** The statement a place cancel takes its locks with (refunds/locks.ts): the order, its customer, the event, the event booking. */
const afterTheCancelsLocks = (sql: string) => sql.includes('FROM (SELECT id, customer_id FROM orders WHERE id = $1::uuid FOR UPDATE) o')
/** Step E's place cancel (No refund, so nothing is asked of Stripe), on `db`. */
const cancelPlace = (db: Db, bookingId: string, attendeeId: string) =>
  outcomeOf(cancelEventPlaces(db, bookingId, { attendeeIds: [attendeeId], refund: 'none', confirmed: { refund: 0 } }, { actor: { type: 'staff', id: jo }, requestId: crypto.randomUUID(), canIssueRefunds: true }))

/** Whether `work` finishes without Postgres ever reporting a session blocked by `holder`: asked until `work` has finished. */
async function finishesWithoutWaitingOn<T>(holder: number, work: Promise<T>): Promise<{ finished: T } | 'waited'> {
  let settled: { ok: true; value: T } | { ok: false; error: unknown } | null = null
  void work.then(
    (value) => {
      settled = { ok: true, value }
    },
    (error: unknown) => {
      settled = { ok: false, error }
    }
  )
  for (;;) {
    const now = settled as { ok: true; value: T } | { ok: false; error: unknown } | null
    if (now) {
      if (!now.ok) throw now.error
      return { finished: now.value }
    }
    const blocked = await pg.admin.unsafe<{ pid: number }[]>('SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [holder])
    if (blocked[0]) return 'waited'
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** The invites queued for a place: their keys, address, order and row. */
const outboxOf = async (rowId: string) =>
  first.query<{ key: string; recipient: string; order_id: string | null; row: string }>("SELECT key, recipient, order_id, details->>'row' AS row FROM email_outbox WHERE subject_id = $1 ORDER BY key", [rowId])
/** The press's own audit rows on a place (a cancel writes its own, which aren't these). */
const emailedRowsOf = async (rowId: string) =>
  (await first.query<{ action: string; actor_id: string }>("SELECT action, actor_id FROM audit_log WHERE entity_id = $1 AND action IN ('booking.guest_waiver_emailed', 'event_attendee.waiver_emailed') ORDER BY at, ctid", [rowId])).map((row) => [row.action, row.actor_id])
const bookingStatus = async (bookingId: string) => (await first.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [bookingId]))[0]?.status
const placeCancelled = async (attendeeId: string) => (await first.query('SELECT 1 FROM event_attendees WHERE id = $1 AND cancelled_at IS NOT NULL', [attendeeId])).length === 1
const nothingToSign = (message: string) => ({ answered: { answer: { outcome: 'nothing_to_sign', message, email: null }, queued: null } })

describe("Send waiver email on a session guest's place against the booking's cancel (W90d5, WQ187)", () => {
  it("pressed while the booking is being cancelled, it waits for the cancel on the booking's row, then answers nothing to sign on what the cancel committed: nothing queued, no audit row", async () => {
    const booking = await sessionBooking()
    const cancel = heldBookingCancel(booking.id)
    const holder = await cancel.holding
    const pressed = outcomeOf(sendWaiverEmailByHand(second, { kind: 'guest', rowId: booking.alex }, pressBy(tia, 'staff')))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    cancel.release()
    await cancel.done
    expect(await pressed).toEqual(nothingToSign(WORDS.guest.cancelled))
    expect([await bookingStatus(booking.id), await outboxOf(booking.alex), await emailedRowsOf(booking.alex)]).toEqual(['cancelled', [], []])
  })

  it("control: the place's own read without the booking held first doesn't wait, and reads a booking whose cancel is already written as still booked", async () => {
    const booking = await sessionBooking()
    const cancel = heldBookingCancel(booking.id)
    const holder = await cancel.holding
    const alone = await finishesWithoutWaitingOn(holder, second.query<{ cancelled: boolean; owed: boolean; ended: boolean }>(GUEST_PLACE_SQL, [booking.alex]))
    expect(alone === 'waited' ? alone : alone.finished.map((row) => [row.cancelled, row.owed, row.ended])).toEqual([[false, true, false]])
    cancel.release()
    await cancel.done
    // What the hold prevents: "sent", and an invite queued, for a booking cancelled in that same moment.
    expect(await bookingStatus(booking.id)).toBe('cancelled')
  })
})

describe("Send waiver email on an event attendee's place against the place's cancel (W90d5, WQ187)", () => {
  it("pressed while the place is being cancelled, it waits for the cancel on the event's row, then answers nothing to sign on what the cancel committed: nothing queued, no audit row", async () => {
    const booked = await eventBooking()
    const cancel = holdingAfter(first, afterTheCancelsLocks)
    const cancelled = cancelPlace(cancel.db, booked.bookingId, booked.alex)
    const holder = await cancel.holding
    const pressed = outcomeOf(sendWaiverEmailByHand(second, { kind: 'attendee', rowId: booked.alex }, pressBy(tia, 'staff')))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['events'])
    cancel.release()
    expect(await cancelled).toMatchObject({ answered: { places: 1 } })
    expect(await pressed).toEqual(nothingToSign(WORDS.attendee.cancelled))
    expect([await placeCancelled(booked.alex), await outboxOf(booked.alex), await emailedRowsOf(booked.alex)]).toEqual([true, [], []])
  })

  it("control: the place's own read without the event held first doesn't wait for the cancel in progress, and reads the place as still booked", async () => {
    const booked = await eventBooking()
    const cancel = holdingAfter(first, afterTheCancelsLocks)
    const cancelled = cancelPlace(cancel.db, booked.bookingId, booked.alex)
    const holder = await cancel.holding
    const alone = await finishesWithoutWaitingOn(holder, second.query<{ cancelled: boolean; owed: boolean; ended: boolean }>(ATTENDEE_PLACE_SQL, [booked.alex]))
    expect(alone === 'waited' ? alone : alone.finished.map((row) => [row.cancelled, row.owed, row.ended])).toEqual([[false, true, false]])
    cancel.release()
    expect(await cancelled).toMatchObject({ answered: { places: 1 } })
    // What the hold prevents: "sent", and an invite queued, for a place cancelled in that same moment.
    expect(await placeCancelled(booked.alex)).toBe(true)
  })
})

describe('on real Postgres, with nothing in the way', () => {
  it("each kind of place is sent its one invite: its row under the press's key, to its own address, with the order that made it, and the press's audit row", async () => {
    const booking = await sessionBooking()
    const guestPress = pressBy(tia, 'staff')
    expect(await sendWaiverEmailByHand(second, { kind: 'guest', rowId: booking.alex }, guestPress)).toEqual({
      answer: { outcome: 'sent', message: WORDS.sent(ALEX), email: ALEX },
      queued: `guest_waiver:${booking.alex}:${guestPress.pressKey}`,
    })
    const booked = await eventBooking()
    const attendeePress = pressBy(tia, 'staff')
    expect(await sendWaiverEmailByHand(second, { kind: 'attendee', rowId: booked.alex }, attendeePress)).toEqual({
      answer: { outcome: 'sent', message: WORDS.sent(ALEX), email: ALEX },
      queued: `guest_waiver:${booked.alex}:${attendeePress.pressKey}`,
    })
    // The session here was booked with no order (the row names none); the event's was made by its cash order.
    expect(await outboxOf(booking.alex)).toEqual([{ key: `guest_waiver:${booking.alex}:${guestPress.pressKey}`, recipient: ALEX, order_id: null, row: 'guest' }])
    expect(await outboxOf(booked.alex)).toEqual([{ key: `guest_waiver:${booked.alex}:${attendeePress.pressKey}`, recipient: ALEX, order_id: booked.orderId, row: 'attendee' }])
    expect([await emailedRowsOf(booking.alex), await emailedRowsOf(booked.alex)]).toEqual([[['booking.guest_waiver_emailed', tia]], [['event_attendee.waiver_emailed', tia]]])
  })
})
