import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { setBookingCheckedIn } from '@/server/rules/bookings/admin'
import { cancelForCustomer } from '@/server/rules/bookings/cancel'
import { holdingAfter, outcomeOf, pressBy, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'

// Brief W92f (the W92 plan's L-A4 and R3; 5.2's emails) on real Postgres 17.6, each client on its own connection
// (PGlite is one session and can't show one press waiting for another):
//  - Check In and the customer's own cancel of the same booking at once, each way round. Check In holds the booking's
//    row first (W50a); the cancel's R1 reads `checked_in` under the booking's own lock. Whichever is first, the other
//    is refused: a booking is never both checked in and cancelled online. Each race is held until Postgres itself
//    reports the second press waiting on the first, so neither can pass by timing.
//  - the cancel's emails are written in its own transaction: held just after writing them, no other connection can
//    see them, or the cancel; once it commits, both at once.
// The customer's cancel is given no Stripe client at all (bookings/cancel.ts): it can't call Stripe.

let pg: RealPostgres
let first: Db
let second: Db
/** For reading while the other two are held. */
let reader: Db

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  reader = pg.connect()
})
afterAll(() => pg.stop())

let publicType = ''
let band = ''
let staffId = ''
beforeAll(async () => {
  publicType = await fixtures.serviceType(first)
  band = await fixtures.band(first, { price: '20.00' })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Tia', last_name: 'Team', email: 'w92f-race-tia@example.com' })
})

let day = 0
/** A public booking for Sam and Alex (£40) on the card, on a day of its own far ahead; Alex gave an email. */
async function cardBooking(): Promise<{ bookingId: string; customerId: string; alexPlace: string }> {
  day += 1
  const start = new Date(Date.UTC(2034, 4, day, 10))
  const slot = { start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString() }
  const customerId = await fixtures.customer(first)
  const sessionId = await fixtures.session(first, { service_type_id: publicType, band_id: band, capacity: 10, total_booked: 2, ...slot })
  const bookingId = await fixtures.booking(first, { session_id: sessionId, customer_id: customerId, price_paid: '40', party_size: 2, band_id: band, redemption_source: 'paid', ...slot })
  await insert(first, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Sam Test', unit_price: '20.00', pay_by: 'paid', created_at: '2034-01-01 09:00:00+00' })
  const alexPlace = await insert(first, 'booking_guests', {
    booking_id: bookingId,
    guest_type: 'additional_guest',
    guest_name: 'Alex Guest',
    guest_email: 'alex@example.com',
    unit_price: '20.00',
    pay_by: 'paid',
    created_at: '2034-01-01 09:00:01+00',
  })
  const stripe = new FakeStripe({ idTag: crypto.randomUUID().slice(0, 8) })
  const stripeCustomer = `cus_${crypto.randomUUID().slice(0, 8)}`
  stripe.addCustomer(stripeCustomer)
  const intent = await stripe.paymentIntents.create({ amount: 4000, currency: 'gbp', customer: stripeCustomer, payment_method: 'pm_w92f', off_session: true, confirm: true })
  const orderId = await insert(first, 'orders', { customer_id: customerId, order_total: '40.00', payment_status: 'paid', stripe_payment_intent_id: intent.id, payment_method: 'card', order_source: 'online' })
  await insert(first, 'order_line_items', { order_id: orderId, booking_id: bookingId, item_type: 'booking', quantity: 1, unit_price: '40.00', line_total: '40.00' })
  return { bookingId, customerId, alexPlace }
}

const bookingState = async (bookingId: string) =>
  (await reader.query<{ status: string; checked_in: boolean }>('SELECT status, checked_in_at IS NOT NULL AS checked_in FROM bookings WHERE id = $1', [bookingId]))[0]
const emailsAbout = async (bookingId: string, alexPlace: string) =>
  (await reader.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) ORDER BY key', [[`booking_cancelled:${bookingId}`, `guest_booking_cancelled:${alexPlace}`]])).map((row) => row.key)

describe("W92f (L-A4, R3): Check In and the customer's own cancel of one booking at once", () => {
  it('Check In first: the cancel waits on the booking, then finds it checked in and is refused; nothing cancelled, no email', async () => {
    const { bookingId, customerId, alexPlace } = await cardBooking()
    const press = holdingAfter(second, (sql) => sql.includes('FOR NO KEY UPDATE OF b'))
    const checkIn = outcomeOf(setBookingCheckedIn(press.db, bookingId, true, pressBy(staffId, 'staff')))
    const holder = await press.holding
    const cancel = outcomeOf(cancelForCustomer(first, bookingId, { id: customerId, total: 40 }, crypto.randomUUID()))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    press.release()
    expect(await checkIn).toMatchObject({ answered: { id: bookingId } })
    expect(await cancel).toEqual({ refused: 'checked_in' })
    expect(await bookingState(bookingId)).toEqual({ status: 'confirmed', checked_in: true })
    expect(await emailsAbout(bookingId, alexPlace)).toEqual([])
  })

  it("the cancel first, held just after writing its emails: no one else can see them, or the cancel; Check In waits on the booking; once the cancel commits both are seen at once, and Check In is refused as cancelled", async () => {
    const { bookingId, customerId, alexPlace } = await cardBooking()
    const press = holdingAfter(second, (sql) => sql.includes('INSERT INTO email_outbox'))
    const cancel = outcomeOf(cancelForCustomer(press.db, bookingId, { id: customerId, total: 40 }, crypto.randomUUID()))
    const holder = await press.holding
    // Written, not committed: from outside, the booking is as it was and nothing is owed.
    expect(await bookingState(bookingId)).toEqual({ status: 'confirmed', checked_in: false })
    expect(await emailsAbout(bookingId, alexPlace)).toEqual([])
    const checkIn = outcomeOf(setBookingCheckedIn(first, bookingId, true, pressBy(staffId, 'staff')))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['bookings'])
    press.release()
    expect(await cancel).toMatchObject({ answered: { kind: 'cancel', storeCreditRefunded: 40 } })
    expect(await checkIn).toEqual({ refused: 'booking_cancelled' })
    expect(await bookingState(bookingId)).toEqual({ status: 'cancelled', checked_in: false })
    expect(await emailsAbout(bookingId, alexPlace)).toEqual([`booking_cancelled:${bookingId}`, `guest_booking_cancelled:${alexPlace}`])
  })
})
