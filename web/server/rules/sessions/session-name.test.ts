import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CustomerContext } from '@/contracts'
import { getBookingRow, listAddonPrep, listBookings, listWaiverGaps } from '@/server/rules/bookings/admin'
import { readCustomerBooking, listCustomerBookings } from '@/server/rules/customer/account-bookings'
import { listCustomerMemberships } from '@/server/rules/customer/account-memberships'
import { readCustomerStoreCredit } from '@/server/rules/customer/account-money'
import { listCustomerOrders } from '@/server/rules/customer/account-orders'
import { quoteCustomerMove } from '@/server/rules/customer/booking-changes'
import { readCloseBlockers } from '@/server/rules/customer/close-blockers'
import { readDataExport, dataHeldOn } from '@/server/rules/customer/data-export'
import { getCustomerDetail } from '@/server/rules/customers/read'
import { composeEmail } from '@/server/rules/email/compose'
import type { EmailConfig } from '@/server/rules/email/compose-parts'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { listOrderLines } from '@/server/rules/orders/admin'
import { readOrderView } from '@/server/rules/orders/order-view'
import { shopSessions } from '@/server/rules/shop/booking'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { readWaiverView } from '@/server/rules/waivers/guest-waiver'
import { blockDayQuote, listSessions, serviceTypesForSlot } from './admin'
import { getAvailableSessions } from './available-sessions'
import { checkSessionTimeConflict } from './session-time-conflict'

// Brief W123 (WQ417, WQ425): a labelled session is called by its type's name and its label wherever one is shown or sent, and
// a session with none by its type's name alone. One booking on a labelled session and one on an ordinary one, through every
// read and email that names a session; what a label must not change; and a guard over the Worker's own SQL, so a new read
// can't name a session by its type alone. Migration 058's own test has the column, the job and what is labelled.

const WOMEN = 'Contrast Therapy - Women Only'
const PLAIN = 'Contrast Therapy'
/** A Tuesday, and the next day's ordinary session, as the London clock has them. */
const TUESDAY = '2030-11-12'
const WEDNESDAY = '2030-11-13'
const config: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'a-test-link-secret-of-more-than-32-characters', clubAddress: 'club@example.com', staffAddress: 'staff@example.com' }

let t: TestDatabase
let sam = ''
let jo = ''
let contrast = ''
let privateHire = ''
let band = ''
let women = ''
let ordinary = ''
let membership = ''
let booked = { women: { booking: '', order: '', guest: '' }, ordinary: { booking: '', order: '', guest: '' } }

const book = async (session: string, day: string, time: string) => {
  const order = await insert(t.db, 'orders', { customer_id: sam, order_total: '22.50', payment_status: 'paid', payment_method: 'cash', order_source: 'staff_created' })
  const booking = await fixtures.booking(t.db, { customer_id: sam, session_id: session, party_size: 2, price_paid: '17.50', band_id: band, start_time: `${day} ${time}:00+00`, end_time: `${day} ${time.replace('45', '59')}:00+00`, redemption_source: 'membership_credit', redeemed_membership_id: membership })
  await insert(t.db, 'booking_guests', { booking_id: booking, guest_name: 'Sam Test', guest_type: 'account_holder', guest_email: 'sam@example.com', pay_by: 'membership_credit', waiver_accepted: true, waiver_accepted_at: '2026-01-01T10:00:00Z', waiver_version: '1' })
  const guest = await insert(t.db, 'booking_guests', { booking_id: booking, guest_name: 'Kit Guest', guest_type: 'additional_guest', guest_email: 'kit@example.com', pay_by: 'paid', unit_price: '17.50' })
  await insert(t.db, 'order_line_items', { order_id: order, item_type: 'booking', booking_id: booking, quantity: 1, unit_price: '17.50', line_total: '17.50' })
  const towel = await insert(t.db, 'addons', { name: `Towel ${day}`, base_price: '5.00', sku: `towel-${day}`, active: true })
  await insert(t.db, 'addon_order_lines', { booking_id: booking, order_id: order, addon_id: towel, quantity: 1, price_at_purchase: '5.00', sku_at_purchase: 'towel', redemption_source: 'paid' })
  return { booking, order, guest }
}

beforeAll(async () => {
  t = await startTestDatabase({ schema: 'live' })
  await t.pg.exec('RESET ROLE')
  band = await fixtures.band(t.db, { code: 'core', name: 'Core', price: '17.50' })
  await t.db.query("DELETE FROM sessions_made_up_to")
  await t.db.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2030-12-31')")
  jo = await insert(t.db, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w123-jo@example.com' })
  sam = await fixtures.customer(t.db, { email: 'sam@example.com', store_credit_balance: '5.00' })
  contrast = await fixtures.serviceType(t.db, { name: PLAIN, duration: 60, capacity: 6, active: true })
  privateHire = await fixtures.serviceType(t.db, { name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10, active: true })
  const at = (day: string, time: string, row: Record<string, unknown> = {}) =>
    fixtures.session(t.db, { service_type_id: contrast, band_id: band, band_overridden: true, start_time: `${day} ${time}:00+00`, end_time: `${day} ${time.replace('45', '59')}:00+00`, capacity: 6, total_booked: 2, ...row })
  women = await at(TUESDAY, '17:45', { label: 'Women Only' })
  ordinary = await at(WEDNESDAY, '17:45')
  const plan = await fixtures.plan(t.db, { name: 'Foal', sessions_included: 4 })
  membership = await fixtures.membership(t.db, { customer_id: sam, plan_id: plan, start_date: '2030-11-01', next_renewal_date: '2030-12-01' })
  booked = { women: await book(women, TUESDAY, '17:45'), ordinary: await book(ordinary, WEDNESDAY, '17:45') }
  const period = await insert(t.db, 'membership_credit_periods', { membership_id: membership, period_start: '2030-11-01', period_end: '2030-11-30', credits_allocated: 4, is_unlimited: false })
  await t.db.query('UPDATE bookings SET credit_period_id = $1', [period])
  for (const one of [booked.women, booked.ordinary]) await insert(t.db, 'store_credit_transactions', { customer_id: sam, amount: '2.00', balance_after: '5.00', reason: 'refund', booking_id: one.booking })
  for (const time of ['17:45']) await insert(t.db, 'service_type_schedule_slots', { service_type_id: contrast, day_of_week: 2, start_time: time, label: 'Women Only' })
}, 120_000)
afterAll(() => t.stop())

describe('W123: a labelled session’s name, and an ordinary one’s, wherever it is shown', () => {
  const actor = () => ({ type: 'staff' as const, id: jo, role: 'admin' as const, canManagePricing: true, canIssueRefunds: true })
  const staff = () => ({ channel: 'staff' as const, actor: actor() })
  const customer = (): CustomerContext => ({ customerId: sam, email: 'sam@example.com' }) as CustomerContext
  const range = { startDate: TUESDAY, endDate: WEDNESDAY }
  const BOTH = [WOMEN, PLAIN]

  it('the booking panel’s rows, with the type’s own picture and price', async () => {
    const [tuesday, wednesday] = [await shopSessions(t.db, TUESDAY), await shopSessions(t.db, WEDNESDAY)]
    expect([tuesday.public.map((one) => one.service), wednesday.public.map((one) => one.service)]).toEqual([[WOMEN], [PLAIN]])
    const same = ({ price, band: name, mostPeople, spotsLeft, minutes, sanityServiceTypeId, state }: (typeof tuesday.public)[number]) => ({ price, name, mostPeople, spotsLeft, minutes, sanityServiceTypeId, state })
    expect(same(tuesday.public[0] as never)).toEqual(same(wednesday.public[0] as never))
  })

  it('the staff app: New Order, the calendar, a slot’s dialog, the time check, Block Day, the bookings lists and one booking, prep and waivers, a customer, an order’s lines', async () => {
    expect((await getAvailableSessions(t.db, { date: TUESDAY })).map((one) => one.service_type_name)).toEqual([WOMEN])
    expect((await listSessions(t.db, range, { actor: actor() })).sessions.map((one) => one.service_type_name)).toEqual(BOTH)
    expect((await serviceTypesForSlot(t.db, `${TUESDAY}T17:45:00.000Z`, { actor: actor() })).map((one) => one.service_type_name)).toEqual([WOMEN])
    const conflict = await checkSessionTimeConflict(t.db, { sessionId: ordinary, serviceTypeId: privateHire, startTime: `${TUESDAY}T17:45:00.000Z`, endTime: `${TUESDAY}T18:45:00.000Z` })
    expect(conflict.conflictingSession?.service_type_name).toBe(WOMEN)
    expect((await blockDayQuote(t.db, TUESDAY, { actor: actor() })).conflictingBookings.map((one) => one.service_type_name)).toEqual([WOMEN])
    const names = (rows: ReadonlyArray<{ service_type_name?: string | null }>) => [...new Set(rows.map((one) => one.service_type_name))].sort().reverse()
    expect(names(await listBookings(t.db, range as never, staff()))).toEqual(BOTH)
    expect(names(await listAddonPrep(t.db, range, staff()))).toEqual(BOTH)
    expect(names(await listWaiverGaps(t.db, range, staff()))).toEqual(BOTH)
    expect(names((await getCustomerDetail(t.db, sam)).bookingHistory)).toEqual(BOTH)
    for (const [one, name] of [[booked.women, WOMEN], [booked.ordinary, PLAIN]] as const) {
      expect((await getBookingRow(t.db, one.booking, staff()))?.service_type_name).toBe(name)
      expect((await listOrderLines(t.db, one.order, staff())).find((line) => line.item_type === 'booking')).toMatchObject({ service_type_name: name, item_name: expect.stringContaining(name) })
    }
  })

  it('the account and the confirmation page: bookings, a move, orders, credits, store credit, closing it, its data, a guest’s waiver', async () => {
    const listed = await listCustomerBookings(t.db, sam)
    expect(listed.upcoming.map((one) => [one.name, one.calendar?.title.includes('Women Only')])).toEqual([[WOMEN, true], [PLAIN, false]])
    for (const [one, name] of [[booked.women, WOMEN], [booked.ordinary, PLAIN]] as const) {
      expect((await readCustomerBooking(t.db, one.booking, sam, { orderSwitch: null })).name).toBe(name)
      expect((await readOrderView(t.db, one.order, { customerId: sam })).order?.bookings.map((booking) => booking.name)).toEqual([name])
      expect(await readWaiverView(t.db, { kind: 'guest', rowId: one.guest })).toMatchObject({ booking: { name } })
    }
    const words = async (made: Promise<unknown>) => JSON.stringify(await made)
    for (const [what, made] of [
      ['orders', listCustomerOrders(t.db, sam)],
      ['credits used', listCustomerMemberships(t.db, sam, { orderSwitch: null } as never)],
      ['store credit', readCustomerStoreCredit(t.db, sam)],
      ['closing', readCloseBlockers(t.db, sam)],
      ['data', dataHeldOn(t.db, sam, '2030-11-01T00:00:00Z')],
    ] as const) {
      const said = await words(made)
      expect([what, said.includes(`"${WOMEN}"`), said.includes(`"${PLAIN}"`)]).toEqual([what, true, true])
    }
    expect(await readDataExport(t.db, customer())).toBeTruthy()
    // A move from the ordinary one to the labelled one is quoted under the name they would move to.
    const spare = await fixtures.session(t.db, { service_type_id: contrast, band_id: band, band_overridden: true, start_time: '2030-11-19 17:45:00+00', end_time: '2030-11-19 18:45:00+00', capacity: 6, label: 'Women Only' })
    const from = await fixtures.session(t.db, { service_type_id: contrast, band_id: band, band_overridden: true, start_time: '2030-11-20 17:45:00+00', end_time: '2030-11-20 18:45:00+00', capacity: 6, total_booked: 1 })
    const paid = await fixtures.booking(t.db, { customer_id: sam, session_id: from, party_size: 1, price_paid: '17.50', band_id: band, start_time: '2030-11-20 17:45:00+00', end_time: '2030-11-20 18:45:00+00', redemption_source: 'paid' })
    await insert(t.db, 'booking_guests', { booking_id: paid, guest_name: 'Sam Test', guest_type: 'account_holder', pay_by: 'paid', unit_price: '17.50' })
    const quote = await quoteCustomerMove(t.db, paid, { session: spare, pay: { storeCredit: null, giftCard: null } }, customer(), null)
    expect([quote.to.name, quote.to.band]).toEqual([WOMEN, 'Core'])
    await t.db.query('DELETE FROM booking_guests WHERE booking_id = $1::uuid', [paid])
    await t.db.query('DELETE FROM bookings WHERE id = $1::uuid', [paid])
    await t.db.query('DELETE FROM sessions WHERE id = ANY($1::uuid[])', [[spare, from]])
  })

  it('every email that names a session: confirmed, moved (both names), reminders, cancelled, a guest’s, refunded, to pay, and the club’s own', async () => {
    const emailOf = async (kind: OutboxRow['kind'], subject: string | null, details: Record<string, unknown>, orderId: string | null = null): Promise<string> => {
      const row = { id: crypto.randomUUID(), key: `${kind}:${subject}`, kind, order_id: orderId, subject_id: subject, recipient: 'sam@example.com', details, attempts: 1, created_at: '2030-11-01T09:00:00.000Z' } as unknown as OutboxRow
      const made = await composeEmail(t.db, row, config)
      if (made.kind !== 'email') throw new Error(`${kind}: ${JSON.stringify(made)}`)
      return made.email.text
    }
    /** The name each is under, whatever case it is drawn in. */
    const says = (text: string) => /contrast therapy - women only/i.test(text)
    for (const [one, session, labelled, day] of [[booked.women, women, true, TUESDAY], [booked.ordinary, ordinary, false, WEDNESDAY]] as const) {
      const other = labelled ? ordinary : women
      const on = async (kind: OutboxRow['kind'], subject: string | null, details: Record<string, unknown>, orderId: string | null = null) => {
        const text = await emailOf(kind, subject, details, orderId)
        expect(text, kind).toMatch(/contrast therapy/i)
        expect([kind, says(text)]).toEqual([kind, labelled])
      }
      await on('order_confirmation', null, {}, one.order)
      await on('booking_confirmed', one.booking, { confirmed: { paid: '17.50' } })
      await on('booking_reminder', one.booking, { reminder: { kind: 'booking', start: `${day}T17:45` } })
      await on('guest_booking_reminder', one.guest, { reminder: { kind: 'booking', start: `${day}T17:45` } })
      await on('guest_waiver', one.guest, { row: 'guest' }, one.order)
      await on('refund_confirmation', one.booking, { refund: { on: 'booking', card: '0.00', storeCredit: '5.00', cardOrder: null } })
      await on('staff_daily_summary', null, { summary: { day } })
      await on('staff_new_booking', one.booking, { newBooking: { of: 'private' } })
      // A move between the two says both names, whichever way it went.
      const moved = await emailOf('booking_moved', one.booking, { move: { to: session, from: other, paid: '0.00', storeCredit: '0.00', credit: null } })
      expect(moved.match(/contrast therapy( - women only)?/gi)?.map((name) => name.toLowerCase())).toEqual(labelled ? [WOMEN.toLowerCase(), PLAIN.toLowerCase()] : [PLAIN.toLowerCase(), WOMEN.toLowerCase()])
      await on('booking_guest_removed', one.booking, { removed: { booking: one.booking, name: 'Kit Guest', session } })
      await t.db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = now() + interval '3 days' WHERE id = $1::uuid", [one.booking])
      await on('booking_payment_needed', membership, { toPay: { bookings: [one.booking] } })
      await t.db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), payment_due_by = NULL WHERE id = $1::uuid", [one.booking])
      await on('booking_cancelled', one.booking, { cancel: { storeCredit: '17.50', credit: null, addOnCredits: 0 } })
      await on('guest_booking_cancelled', one.guest, { row: 'guest' })
      await t.db.query("UPDATE bookings SET status = 'confirmed', cancelled_at = NULL WHERE id = $1::uuid", [one.booking])
    }
  })
})

describe('W123: nothing in the Worker names a session by its type alone', () => {
  it('every read of a service type’s name beside a session’s goes through session-name.ts', () => {
    const root = path.resolve(__dirname, '../..')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('rules/testing/') && file !== 'rules/sessions/session-name.ts')
    expect(files.length).toBeGreaterThan(200)
    const named: string[] = []
    let through = 0
    for (const file of files) {
      const code = readFileSync(path.join(root, file), 'utf8')
      through += (code.match(/\$\{(SESSION_NAME_SQL|sessionNameSql\()/g) ?? []).length
      // Each alias the file gives service_types, and any line naming it but to sort or group by.
      const aliases = new Set([...code.matchAll(/\bservice_types\s+(?:AS\s+)?([a-z_0-9]+)\b/gi)].map((match) => match[1] as string))
      for (const alias of aliases) for (const line of code.split('\n')) if (new RegExp(`\\b${alias}\\.name\\b`).test(line.replace(/\b(ORDER|GROUP) BY .*/, ''))) named.push(`${file}: ${line.trim()}`)
    }
    expect(named).toEqual([])
    expect(through).toBeGreaterThanOrEqual(30)
  })
})
