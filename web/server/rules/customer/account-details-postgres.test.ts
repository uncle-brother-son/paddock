import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DbError, type Db } from '@/server/db'
import { lockAndLoadBooking } from '@/server/rules/bookings/load-booking'
import { removeGuest, type RemoveGuestOptions } from '@/server/rules/bookings/remove-guest'
import { holdingAfter, outcomeOf, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { waitingOn } from '@/server/rules/testing/race'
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

let pg: RealPostgres
let first: Db
let second: Db
let publicType = ''
let band = ''
let staffId = ''

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  publicType = await fixtures.serviceType(first)
  band = await fixtures.band(first, { price: '20.00' })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92e2-race@example.com', can_issue_refunds: true })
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
/** Sam, on Personal info, changes his first name. */
const renameSam = (db: Db, customerId: string) => saveCustomerDetails(db, customerId, { firstName: 'Samuel', lastName: 'Test', phone: '' }, crypto.randomUUID())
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
