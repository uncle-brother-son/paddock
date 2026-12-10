import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as guestResendRoute } from '@/app/api/v1/customer/bookings/guests/[guestId]/waiver-email/route'
import { POST as attendeeResendRoute } from '@/app/api/v1/customer/event-bookings/attendees/[attendeeId]/waiver-email/route'
import { POST as giftCardResendRoute } from '@/app/api/v1/customer/orders/[orderId]/gift-cards/[giftCardId]/email/route'
import { customerAccountRefusalSchema, customerResendOutputSchema } from '@/contracts'
import type { Db } from '@/server/db'
import { RESEND_TEST_SENDER } from '@/server/email/resend'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import { queueOrderEmails } from '@/server/rules/email/outbox'
import { NO_PICTURES } from '@/server/rules/email/pictures'
import { ROUTE_DETAILS_WORDS } from '@/server/rules/orders/website-words'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { ACCOUNT_WORDS } from './account-words'
import { RESEND_LIMITS } from './resend-limits'

// Brief W92e (the W92 account plan, 5.2 "W92e" checks; lead call L-A10; risk R11; G5): the account's Resend buttons
// through their routes, as the website calls them, on the live schema: a guest's waiver email (a session's guest, an
// event's) and a digital gift card's. Own only (another customer's place or card is "not found", the same words as
// none); only to the address already on file; every refusal in the website's words with nothing queued and no audit
// row; L-A10's limits (a waiver email once in 10 minutes and 5 in a London day, a gift card 3 in a London day; every
// email of the place or card counts, the order's own too); one outbox row per press, and none more for the same press
// sent again; the audit row's actor is the customer; the switch (`customer_details`) off refuses before the key is
// claimed. The clock is vitest's fake Date, which PGlite's now() follows. No real email: the route's send after commit
// is a stand-in here, and the drain sends to a recording sender.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown, sentNow: [] as unknown[] }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: unknown, filter: unknown) => {
    holder.sentNow.push(filter)
    return null
  },
}))

const NOW = '2026-12-05T10:00:00Z'
const BOB = '44000000-0000-4000-8000-0000000092e5'
const KIT = '44000000-0000-4000-8000-0000000092e6'
const UNKNOWN_ID = '10000000-0000-4000-8000-0000000092e7'
const CARD_CODE = 'W92E-PLANTED-CODE'
const LINK_SECRET = 'w92e-the-link-signing-secret-for-these-tests-only'
const CONFIG: DrainConfig = { from: RESEND_TEST_SENDER, site: 'https://paddock.test', linkSecret: LINK_SECRET, clubAddress: 'hello@paddock.test', staffAddress: null, sanity: null, pictureFetch: async () => NO_PICTURES }

let database: TestDatabase
let db: Db
let bob = ''
let kit = ''
let sauna = ''
let band = ''
let presses = 0
let days = 0

type Body = { ok: boolean; data?: unknown; error?: { code: string; message: string; details?: Record<string, unknown> } }
type Answer = { status: number; replayed: boolean; body: Body }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** A new press key (16+ characters). */
const pressKey = () => `w92e-resend-${String((presses += 1)).padStart(6, '0')}`

async function press(route: unknown, params: Record<string, string>, as: string, key?: string): Promise<Answer> {
  const request = new Request('https://worker.test/api/v1/customer/resend', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${as}`, 'idempotency-key': key ?? pressKey() },
    body: '{}',
  })
  const response = await (route as Route)(request, { params: Promise.resolve(params) })
  return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Body }
}
const toGuest = (guestId: string, as = BOB, key?: string) => press(guestResendRoute, { guestId }, as, key)
const toAttendee = (attendeeId: string, as = BOB, key?: string) => press(attendeeResendRoute, { attendeeId }, as, key)
const toGiftCard = (orderId: string, giftCardId: string, as = BOB, key?: string) => press(giftCardResendRoute, { orderId, giftCardId }, as, key)

const sent = (answer: Answer) => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  expect(customerResendOutputSchema.safeParse(answer.body.data).success).toBe(true)
  return answer.body.data
}
/** A refusal as the website reads it. */
const refusal = (answer: Answer) => {
  expect(answer.body.error?.details?.['reason'] === 'details_needed' || customerAccountRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
  return { status: answer.status, code: answer.body.error?.code, reason: answer.body.error?.details?.['reason'], words: answer.body.error?.message }
}

const outbox = () =>
  db.query<{ key: string; kind: string; order_id: string | null; subject_id: string; recipient: string; details: Record<string, unknown> }>(
    'SELECT key, kind, order_id, subject_id, recipient, details FROM email_outbox ORDER BY created_at, key'
  )
const auditRows = () =>
  db.query<{ action: string; actor_type: string; actor_id: string | null; entity_type: string; entity_id: string; details: Record<string, unknown> }>(
    'SELECT action, actor_type, actor_id, entity_type, entity_id, details FROM audit_log ORDER BY at, ctid'
  )
/** Nothing queued, no audit row, nothing sent. */
const nothingDone = async () => expect([await outbox(), await auditRows(), holder.sentNow]).toEqual([[], [], []])
const at = (instant: string) => vi.setSystemTime(new Date(instant))

type Guest = { name: string; email?: string | null; booker?: boolean; signed?: boolean }

/** A session booking of `customer`'s on a day of its own (one booking a day), its guests in order, the booker's place first. */
async function sessionBooking(customer: string, guests: Guest[], options: { day?: string; status?: string; order?: boolean } = {}) {
  days += 1
  const day = options.day ?? new Date(Date.UTC(2027, 0, days)).toISOString().slice(0, 10)
  const session = await fixtures.session(db, { service_type_id: sauna, band_id: band, start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const bookingId = await fixtures.booking(db, { session_id: session, customer_id: customer, party_size: guests.length, price_paid: '20.00', redemption_source: 'paid', status: options.status ?? 'confirmed', start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const ids: string[] = []
  for (const [i, guest] of guests.entries()) {
    ids.push(
      await insert(db, 'booking_guests', {
        booking_id: bookingId,
        guest_type: guest.booker ? 'account_holder' : 'additional_guest',
        guest_name: guest.name,
        guest_email: guest.email === undefined ? `${guest.name.split(' ')[0]?.toLowerCase()}@example.com` : guest.email,
        unit_price: '10.00',
        pay_by: 'paid',
        waiver_accepted: guest.signed === true,
        ...(guest.signed ? { waiver_method: 'in_person', waiver_version: 'v1', waiver_accepted_at: '2026-12-01 09:00:00+00' } : {}),
        created_at: `2026-12-01 09:00:0${i}+00`,
      })
    )
  }
  let orderId: string | null = null
  if (options.order) {
    orderId = await insert(db, 'orders', { customer_id: customer, order_total: '20.00', payment_status: 'paid', payment_method: 'card', order_source: 'online' })
    await insert(db, 'order_line_items', { order_id: orderId, item_type: 'booking', quantity: 1, unit_price: '20.00', line_total: '20.00', booking_id: bookingId })
  }
  return { bookingId, guests: ids, orderId }
}

/** A change's payment still open on the booking (W92k's, or the desk's): its id. */
const openFlow = (bookingId: string, method: 'website' | 'reader') =>
  insert(db, 'pending_reader_payments', { flow: 'add_guest', record_id: bookingId, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: bob, description: 'x', method, request_id: 'w92lmn2' }) })
/** The booking's own website order, still being paid for: its id. */
async function unpaidOrder(bookingId: string): Promise<string> {
  const orderId = await insert(db, 'orders', { customer_id: bob, order_total: '20.00', payment_status: 'pending', payment_method: 'card', order_source: 'online', reader_payment: JSON.stringify({ worker: true, method: 'website' }) })
  await insert(db, 'order_line_items', { order_id: orderId, item_type: 'booking', quantity: 1, unit_price: '20.00', line_total: '20.00', booking_id: bookingId })
  return orderId
}

type Attendee = { name: string; email?: string | null; booker?: boolean; signed?: boolean; cancelled?: boolean }

/** An event of its own (in 2099 unless `past`) asking for the disclaimer unless told not to, and `customer`'s booking on it. */
async function eventBooking(customer: string, attendees: Attendee[], event: { needsDisclaimer?: boolean; past?: boolean } = {}) {
  const eventId = await fixtures.event(db, {
    needs_disclaimer: event.needsDisclaimer ?? true,
    ...(event.past ? { starts_at: '2026-01-05 18:00:00+00', ends_at: '2026-01-05 20:00:00+00', refund_cutoff_at: '2026-01-04 18:00:00+00' } : {}),
  })
  const bookingId = await insert(db, 'event_bookings', { event_id: eventId, customer_id: customer, places: attendees.length, status: 'confirmed', price_paid: (40 * attendees.length).toFixed(2) })
  const ids: string[] = []
  for (const [i, a] of attendees.entries()) {
    ids.push(
      await insert(db, 'event_attendees', {
        event_booking_id: bookingId,
        attendee_type: a.booker ? 'account_holder' : 'guest',
        name: a.name,
        email: a.email === undefined ? `${a.name.split(' ')[0]?.toLowerCase()}@example.com` : a.email,
        unit_price: '40.00',
        price_level: 'public',
        waiver_accepted: a.signed === true,
        ...(a.signed ? { waiver_method: 'in_person', waiver_accepted_at: '2026-12-01 09:00:00+00' } : {}),
        ...(a.cancelled ? { cancelled_at: '2026-12-01 09:00:00+00' } : {}),
        created_at: `2026-12-01 09:00:0${i}+00`,
      })
    )
  }
  await db.query('UPDATE events SET places_booked = places_booked + $1 WHERE id = $2', [attendees.filter((a) => !a.cancelled).length, eventId])
  return { eventId, bookingId, attendees: ids }
}

/** A paid order of `customer`'s with one gift card on it (digital, to Sam, unless `card` says otherwise). */
async function giftCardOrder(customer: string, card: Record<string, unknown> = {}, order: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  const orderId = await insert(db, 'orders', { customer_id: customer, order_total: '60.00', payment_status: 'paid', payment_method: 'card', order_source: 'online', ...order })
  const giftCardId = await insert(db, 'gift_cards', {
    code: `${CARD_CODE}-${presses}-${days += 1}`,
    type: 'monetary',
    origin: 'customer_purchase',
    original_value: '60.00',
    remaining_balance: '60.00',
    purchaser_id: customer,
    recipient_name: 'Sam',
    recipient_email: 'sam@example.com',
    gift_message: 'Happy birthday',
    expiry_date: '2027-12-05',
    ...card,
  })
  await insert(db, 'order_line_items', { order_id: orderId, item_type: 'gift_card', gift_card_id: giftCardId, unit_price: '60.00', line_total: '60.00', ...line })
  return { orderId, giftCardId }
}

/** A sender that records each email and answers sent. */
function recordingSender() {
  const emails: SendRequest[] = []
  const sender: EmailSender = {
    async send(request) {
      emails.push(request)
      return { outcome: 'sent', id: `re_${emails.length}` }
    },
  }
  return { sender, emails }
}

beforeAll(async () => {
  vi.stubEnv('LINK_SIGNING_SECRET', LINK_SECRET)
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${BOB}'), ('${KIT}'); SET ROLE paddock_worker;`)
})
afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await database.stop()
})

beforeEach(async () => {
  at(NOW)
  vi.stubEnv('ORDER_SWITCH', 'customer_details')
  await database.pg.exec(
    'RESET ROLE; TRUNCATE audit_log, api_idempotency, email_outbox, booking_guests, order_line_items, orders, gift_cards, bookings, sessions, service_types, session_bands, event_attendees, event_bookings, events, customers CASCADE; SET ROLE paddock_worker;'
  )
  holder.sentNow = []
  bob = await fixtures.customer(db, { first_name: 'Bob', last_name: 'Test', email: 'w92e-bob@example.com', auth_user_id: BOB })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92e-kit@example.com', auth_user_id: KIT })
  sauna = await fixtures.serviceType(db, { name: 'Sauna' })
  band = await fixtures.band(db)
})

describe("Resend waiver email on a session guest (W92e; staff's Send waiver email on the customer channel)", () => {
  it("sent: the invite queued to the guest's own address under the press's own key, an audit row whose actor is the customer, and sent straight after", async () => {
    const booking = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }], { order: true })
    const jim = booking.guests[1] as string
    const key = pressKey()
    expect(sent(await toGuest(jim, BOB, key))).toEqual({ status: 'sent' })
    const outboxKey = `guest_waiver:${jim}:${key}`
    expect(await outbox()).toEqual([{ key: outboxKey, kind: 'guest_waiver', order_id: booking.orderId, subject_id: jim, recipient: 'jim@example.com', details: { row: 'guest' } }])
    const audit = await auditRows()
    expect(audit).toEqual([
      { action: 'booking.guest_waiver_emailed', actor_type: 'customer', actor_id: bob, entity_type: 'booking_guest', entity_id: jim, details: { key, outboxKey, channel: 'customer' } },
    ])
    expect(JSON.stringify(audit)).not.toMatch(/jim@|Jim/)
    expect(holder.sentNow).toEqual([{ key: outboxKey }])
  })

  it('the same press sent again (its answer lost) is the one email: the same answer, one row, one audit row', async () => {
    const jim = (await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }])).guests[1] as string
    const key = pressKey()
    const first = await toGuest(jim, BOB, key)
    const again = await toGuest(jim, BOB, key)
    expect([again.replayed, again.body]).toEqual([true, first.body])
    expect([(await outbox()).length, (await auditRows()).length, holder.sentNow.length]).toEqual([1, 1, 1])
  })

  it('L-A10: once in any 10 minutes (the order\'s own invite counts), 5 in a London day, then again the next day; another guest\'s emails are their own', async () => {
    const booking = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }, { name: 'Ann Guest' }])
    const [, jim, ann] = booking.guests as [string, string, string]
    // The order's own invite went out at 09:55: a press at 10:00 is too soon after it.
    await insert(db, 'email_outbox', { key: `guest_waiver:${jim}`, kind: 'guest_waiver', subject_id: jim, recipient: 'jim@example.com', details: '{"row": "guest"}', created_at: '2026-12-05 09:55:00+00', sent_at: '2026-12-05 09:55:05+00' })
    expect(refusal(await toGuest(jim))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'sent_recently', words: ACCOUNT_WORDS.sentRecently('Jim') })
    // Ann's is hers alone: never held back by Jim's.
    sent(await toGuest(ann))
    at('2026-12-05T10:05:00Z')
    sent(await toGuest(jim))
    at('2026-12-05T10:14:59Z')
    expect(refusal(await toGuest(jim)).reason).toBe('sent_recently')
    for (const time of ['2026-12-05T10:15:00Z', '2026-12-05T10:25:00Z', '2026-12-05T10:35:00Z']) {
      at(time)
      sent(await toGuest(jim))
    }
    // Five today (the order's own and four presses): the sixth waits for tomorrow, however long after the last.
    at('2026-12-05T23:59:00Z')
    expect(refusal(await toGuest(jim))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'daily_limit', words: ACCOUNT_WORDS.waiverDailyLimit('Jim') })
    at('2026-12-06T00:00:30Z')
    sent(await toGuest(jim))
    expect((await outbox()).filter((row) => row.subject_id === jim)).toHaveLength(RESEND_LIMITS.waiverPerDay + 1)
    expect((await auditRows()).map((row) => row.entity_id)).toEqual([ann, jim, jim, jim, jim, jim])
  })

  it("a London day, not UTC's: in summer, five sent after London's midnight (before UTC's) still count until London's next one", async () => {
    const jim = (await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }], { day: '2027-06-20' })).guests[1] as string
    // 23:01-23:45 UTC on 10 June is 00:01-00:45 on 11 June in London (BST).
    for (const time of ['2027-06-10T23:01:00Z', '2027-06-10T23:12:00Z', '2027-06-10T23:23:00Z', '2027-06-10T23:34:00Z', '2027-06-10T23:45:00Z']) {
      at(time)
      sent(await toGuest(jim))
    }
    // 00:30 UTC on the 11th: a new day by UTC's clock, the same day by London's.
    at('2027-06-11T00:30:00Z')
    expect(refusal(await toGuest(jim)).reason).toBe('daily_limit')
    // London's next midnight is 23:00 UTC on the 11th.
    at('2027-06-11T23:00:30Z')
    sent(await toGuest(jim))
  })

  it("W92e2 (the batch 1 review's P7, the other direction): in summer, five sent at 23:01-23:45 in London no longer count at 00:30, though UTC's day (the 10th) hasn't changed", async () => {
    const jim = (await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }], { day: '2027-06-20' })).guests[1] as string
    // 22:01-22:45 UTC on 10 June is 23:01-23:45 on 10 June in London (BST).
    for (const time of ['2027-06-10T22:01:00Z', '2027-06-10T22:12:00Z', '2027-06-10T22:23:00Z', '2027-06-10T22:34:00Z', '2027-06-10T22:45:00Z']) {
      at(time)
      sent(await toGuest(jim))
    }
    at('2027-06-10T22:59:59Z') // 23:59:59 in London: the sixth waits for tomorrow
    expect(refusal(await toGuest(jim)).reason).toBe('daily_limit')
    at('2027-06-10T23:30:00Z') // 00:30 on 11 June in London, still 10 June by UTC
    sent(await toGuest(jim))
  })

  it("refused in the website's words, nothing queued: another customer's guest and one not there (the same words); the booker's own place; signed; cancelled; over; no address", async () => {
    const kits = await sessionBooking(kit, [{ name: 'Kit Other', booker: true }, { name: 'Lou Guest' }])
    const notFound = { status: 404, code: 'NOT_FOUND', reason: 'not_found', words: ACCOUNT_WORDS.guestNotFound }
    expect(refusal(await toGuest(kits.guests[1] as string))).toEqual(notFound)
    expect(refusal(await toGuest(UNKNOWN_ID))).toEqual(notFound)
    // Not an id at all: the route's own refusal.
    expect(refusal(await toGuest('not-a-guest'))).toEqual({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS })

    const booking = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Mae Signed', signed: true }, { name: 'Kim Nomail', email: null }, { name: 'Lou Blank', email: '   ' }])
    const [own, mae, kim, lou] = booking.guests as [string, string, string, string]
    expect(refusal(await toGuest(own))).toEqual({ status: 409, code: 'CONFLICT', reason: 'own_place', words: ACCOUNT_WORDS.ownPlace })
    expect(refusal(await toGuest(mae))).toEqual({ status: 409, code: 'CONFLICT', reason: 'nothing_to_sign', words: 'Mae has nothing left to sign.' })
    expect(refusal(await toGuest(kim))).toEqual({ status: 409, code: 'CONFLICT', reason: 'no_email', words: 'We don’t have an email address for Kim. They can sign when they arrive.' })
    expect(refusal(await toGuest(lou)).reason).toBe('no_email')
    const cancelled = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Cal Guest' }], { status: 'cancelled' })
    expect(refusal(await toGuest(cancelled.guests[1] as string))).toEqual({ status: 409, code: 'CONFLICT', reason: 'cancelled', words: ACCOUNT_WORDS.bookingCancelled })
    const over = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Pat Late' }], { day: '2026-12-01' })
    expect(refusal(await toGuest(over.guests[1] as string))).toEqual({ status: 409, code: 'CONFLICT', reason: 'ended', words: ACCOUNT_WORDS.sessionEnded })
    await nothingDone()
  })

  // W92lmn2 (the W92lmn review's S2): the booking page's own test (bookings/admin.ts), asked again by the press.
  it.each<[string, (bookingId: string) => Promise<string>, string]>([
    ['a change the customer is paying for on the website', (bookingId) => openFlow(bookingId, 'website'), "UPDATE pending_reader_payments SET status = 'finalised' WHERE id = $1"],
    ['a payment at the Paddock', (bookingId) => openFlow(bookingId, 'reader'), "UPDATE pending_reader_payments SET status = 'cancelled' WHERE id = $1"],
    ['its own order still being paid for', unpaidOrder, "UPDATE orders SET payment_status = 'paid' WHERE id = $1"],
  ])('W92lmn2: refused while %s is open on the booking, for that booking alone, with nothing queued; sent once it is settled', async (_name, open, settled) => {
    const booking = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }, { name: 'Mae Signed', signed: true }])
    const [own, jim, mae] = booking.guests as [string, string, string]
    const payment = await open(booking.bookingId)
    expect(refusal(await toGuest(jim))).toEqual({ status: 409, code: 'CONFLICT', reason: 'payment_open', words: 'A payment for this booking is still being confirmed. Please check again in 15 minutes.' })
    // What could never be sent still says why, payment or no payment.
    expect([refusal(await toGuest(own)).reason, refusal(await toGuest(mae)).reason]).toEqual(['own_place', 'nothing_to_sign'])
    await nothingDone()
    const another = await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Ann Guest' }])
    sent(await toGuest(another.guests[1] as string))
    await db.query(settled, [payment])
    sent(await toGuest(jim))
    // (Both at the frozen clock's one moment, so in either order.)
    expect((await outbox()).map((row) => row.recipient).sort()).toEqual(['ann@example.com', 'jim@example.com'])
  })
})

describe('Resend waiver email on a guest at an event (W92e)', () => {
  it("sent to the guest's own address, the customer the audit row's actor; the limits apply", async () => {
    const booking = await eventBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Ann Guest' }])
    const ann = booking.attendees[1] as string
    const key = pressKey()
    expect(sent(await toAttendee(ann, BOB, key))).toEqual({ status: 'sent' })
    expect(await outbox()).toEqual([{ key: `guest_waiver:${ann}:${key}`, kind: 'guest_waiver', order_id: null, subject_id: ann, recipient: 'ann@example.com', details: { row: 'attendee' } }])
    expect(await auditRows()).toEqual([
      { action: 'event_attendee.waiver_emailed', actor_type: 'customer', actor_id: bob, entity_type: 'event_attendee', entity_id: ann, details: { key, outboxKey: `guest_waiver:${ann}:${key}`, channel: 'customer' } },
    ])
    at('2026-12-05T10:09:00Z')
    expect(refusal(await toAttendee(ann))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'sent_recently', words: ACCOUNT_WORDS.sentRecently('Ann') })
    expect(holder.sentNow).toEqual([{ key: `guest_waiver:${ann}:${key}` }])
  })

  it("refused in the website's words: another customer's guest, the booker's own place, a cancelled place, an event over, an event asking nothing; nothing queued", async () => {
    const kits = await eventBooking(kit, [{ name: 'Kit Other', booker: true }, { name: 'Lou Guest' }])
    expect(refusal(await toAttendee(kits.attendees[1] as string))).toEqual({ status: 404, code: 'NOT_FOUND', reason: 'not_found', words: ACCOUNT_WORDS.guestNotFound })
    const booking = await eventBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Flo Gone', cancelled: true }])
    expect(refusal(await toAttendee(booking.attendees[0] as string)).reason).toBe('own_place')
    expect(refusal(await toAttendee(booking.attendees[1] as string))).toEqual({ status: 409, code: 'CONFLICT', reason: 'cancelled', words: ACCOUNT_WORDS.placeCancelled })
    const over = await eventBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jo Late' }], { past: true })
    expect(refusal(await toAttendee(over.attendees[1] as string))).toEqual({ status: 409, code: 'CONFLICT', reason: 'ended', words: ACCOUNT_WORDS.eventEnded })
    const none = await eventBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Ed Guest' }], { needsDisclaimer: false })
    expect(refusal(await toAttendee(none.attendees[1] as string))).toEqual({ status: 409, code: 'CONFLICT', reason: 'nothing_to_sign', words: 'Ed has nothing left to sign.' })
    await nothingDone()
  })
})

describe('Resend gift card (W92e, G5)', () => {
  it("sent: the order's gift card email again, to the recipient on file, under the press's own key; an audit row (never the code or the address)", async () => {
    const { orderId, giftCardId } = await giftCardOrder(bob)
    const key = pressKey()
    expect(sent(await toGiftCard(orderId, giftCardId, BOB, key))).toEqual({ status: 'sent' })
    const outboxKey = `gift_card:${giftCardId}:${key}`
    expect(await outbox()).toEqual([{ key: outboxKey, kind: 'gift_card', order_id: orderId, subject_id: giftCardId, recipient: 'sam@example.com', details: {} }])
    const audit = await auditRows()
    expect(audit).toEqual([
      { action: 'gift_card.emailed', actor_type: 'customer', actor_id: bob, entity_type: 'gift_card', entity_id: giftCardId, details: { channel: 'customer', key, outboxKey, orderId } },
    ])
    expect(JSON.stringify(audit)).not.toMatch(/W92E-PLANTED|sam@/)
    expect(holder.sentNow).toEqual([{ key: outboxKey }])
    const again = await toGiftCard(orderId, giftCardId, BOB, key)
    expect([again.replayed, (await outbox()).length, (await auditRows()).length]).toEqual([true, 1, 1])
  })

  it("a card with no recipient's address goes to the customer's own, as the order's own email did", async () => {
    const { orderId, giftCardId } = await giftCardOrder(bob, { recipient_email: '  ', recipient_name: null })
    sent(await toGiftCard(orderId, giftCardId))
    expect((await outbox()).map((row) => row.recipient)).toEqual(['w92e-bob@example.com'])
  })

  it("the email made from the press is the order's own gift card email, word for word; a card voided before it goes is sent nothing", async () => {
    const { orderId, giftCardId } = await giftCardOrder(bob)
    const key = pressKey()
    sent(await toGiftCard(orderId, giftCardId, BOB, key))
    await db.transaction((tx) => queueOrderEmails(tx, orderId))
    const { sender, emails } = recordingSender()
    for (const k of [`gift_card:${giftCardId}:${key}`, `gift_card:${giftCardId}`]) expect(await drainOutbox(db, sender, CONFIG, { filter: { key: k }, limit: 5 }), k).toMatchObject({ sent: 1 })
    expect(emails.map((email) => email.to)).toEqual(['sam@example.com', 'sam@example.com'])
    expect(emails[0]?.subject).toBe(emails[1]?.subject)
    expect(emails[0]?.html).toBe(emails[1]?.html)
    expect(emails[0]?.html).toContain(`${CARD_CODE}`)

    at('2026-12-05T11:00:00Z')
    const later = pressKey()
    sent(await toGiftCard(orderId, giftCardId, BOB, later))
    await db.query('UPDATE gift_cards SET voided = true WHERE id = $1', [giftCardId])
    expect(await drainOutbox(db, sender, CONFIG, { filter: { key: `gift_card:${giftCardId}:${later}` }, limit: 5 })).toMatchObject({ sent: 0, skipped: 1 })
  })

  it("L-A10: 3 in a London day, the order's own email counting; not held back by minutes; again the next day", async () => {
    const { orderId, giftCardId } = await giftCardOrder(bob)
    await insert(db, 'email_outbox', { key: `gift_card:${giftCardId}`, kind: 'gift_card', order_id: orderId, subject_id: giftCardId, recipient: 'sam@example.com', created_at: '2026-12-05 09:00:00+00', sent_at: '2026-12-05 09:00:05+00' })
    sent(await toGiftCard(orderId, giftCardId))
    at('2026-12-05T10:01:00Z')
    sent(await toGiftCard(orderId, giftCardId))
    at('2026-12-05T10:02:00Z')
    expect(refusal(await toGiftCard(orderId, giftCardId))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'daily_limit', words: ACCOUNT_WORDS.giftCardDailyLimit })
    at('2026-12-06T00:00:30Z')
    sent(await toGiftCard(orderId, giftCardId))
    expect((await outbox()).length).toBe(RESEND_LIMITS.giftCardPerDay + 1)
  })

  it("W92e2 (the batch 1 review's P7): London's day in summer: three sent at 23:10-23:30 in London no longer count at 00:05, though UTC's day hasn't changed", async () => {
    const { orderId, giftCardId } = await giftCardOrder(bob)
    for (const time of ['2027-06-10T22:10:00Z', '2027-06-10T22:20:00Z', '2027-06-10T22:30:00Z']) {
      at(time)
      sent(await toGiftCard(orderId, giftCardId))
    }
    at('2027-06-10T22:59:00Z') // 23:59 on 10 June in London
    expect(refusal(await toGiftCard(orderId, giftCardId)).reason).toBe('daily_limit')
    at('2027-06-10T23:05:00Z') // 00:05 on 11 June in London, still 10 June by UTC
    sent(await toGiftCard(orderId, giftCardId))
  })

  it("refused in the website's words, nothing queued: another customer's card, a card not on that order, an unpaid order, a card to collect, voided, refunded, expired", async () => {
    const notFound = { status: 404, code: 'NOT_FOUND', reason: 'not_found', words: ACCOUNT_WORDS.giftCardNotFound }
    const kits = await giftCardOrder(kit)
    expect(refusal(await toGiftCard(kits.orderId, kits.giftCardId))).toEqual(notFound)
    const mine = await giftCardOrder(bob)
    const other = await giftCardOrder(bob)
    expect(refusal(await toGiftCard(other.orderId, mine.giftCardId))).toEqual(notFound)
    expect(refusal(await toGiftCard(UNKNOWN_ID, mine.giftCardId))).toEqual(notFound)
    const unpaid = await giftCardOrder(bob, {}, { payment_status: 'pending' })
    expect(refusal(await toGiftCard(unpaid.orderId, unpaid.giftCardId))).toEqual(notFound)
    const collect = await giftCardOrder(bob, { fulfillment_method: 'pickup' })
    expect(refusal(await toGiftCard(collect.orderId, collect.giftCardId))).toEqual({ status: 409, code: 'CONFLICT', reason: 'not_emailed', words: ACCOUNT_WORDS.notEmailed })
    const voided = await giftCardOrder(bob, { voided: true })
    expect(refusal(await toGiftCard(voided.orderId, voided.giftCardId))).toEqual({ status: 409, code: 'CONFLICT', reason: 'voided', words: ACCOUNT_WORDS.voided })
    const refunded = await giftCardOrder(bob, {}, { payment_status: 'refunded' }, { refunded_at: '2026-12-02 09:00:00+00' })
    expect(refusal(await toGiftCard(refunded.orderId, refunded.giftCardId)).reason).toBe('voided')
    const expired = await giftCardOrder(bob, { expiry_date: '2026-12-04' })
    expect(refusal(await toGiftCard(expired.orderId, expired.giftCardId))).toEqual({ status: 409, code: 'CONFLICT', reason: 'expired', words: ACCOUNT_WORDS.expired })
    await nothingDone()
    // Its last day is today (London's): still sent.
    const lastDay = await giftCardOrder(bob, { expiry_date: '2026-12-05' })
    sent(await toGiftCard(lastDay.orderId, lastDay.giftCardId))
  })
})

describe('the switch `customer_details` (L-A2)', () => {
  it("off: each resend refused in the website's words before its key is claimed, nothing queued; the same press works once it is on", async () => {
    const jim = (await sessionBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Jim Guest' }])).guests[1] as string
    const ann = (await eventBooking(bob, [{ name: 'Bob Test', booker: true }, { name: 'Ann Guest' }])).attendees[1] as string
    const card = await giftCardOrder(bob)
    const keys = [pressKey(), pressKey(), pressKey()] as const
    const resends = [() => toGuest(jim, BOB, keys[0]), () => toAttendee(ann, BOB, keys[1]), () => toGiftCard(card.orderId, card.giftCardId, BOB, keys[2])]
    vi.stubEnv('ORDER_SWITCH', 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,membership_changes,payment_date_changes,card_moves,lapse_sweep,card_expiry_fill')
    for (const resend of resends) {
      const answer = await resend()
      expect(refusal(answer)).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: ACCOUNT_WORDS.switchedOff })
    }
    await nothingDone()
    expect(await db.query('SELECT key FROM api_idempotency')).toEqual([])
    vi.stubEnv('ORDER_SWITCH', 'customer_details')
    for (const resend of resends) sent(await resend())
    expect((await outbox()).length).toBe(3)
  })
})

describe('the words', () => {
  it('are exactly these (G18: a guest is "they"; named by their first name, as the Figma toasts name them)', () => {
    expect(ACCOUNT_WORDS).toMatchObject({
      guestNotFound: 'We couldn’t find this guest on your bookings.',
      giftCardNotFound: 'We couldn’t find this gift card on your order.',
      ownPlace: 'Your own place needs no waiver email: you agree to the waiver when you book.',
      bookingCancelled: 'This booking is cancelled, so there is nothing to sign.',
      placeCancelled: 'This place is cancelled, so there is nothing to sign.',
      sessionEnded: 'This session has finished, so the waiver can no longer be signed online.',
      eventEnded: 'This event has finished, so the waiver can no longer be signed online.',
      giftCardDailyLimit: 'This gift card has been sent 3 times today. Please try again tomorrow.',
      notEmailed: 'This gift card isn’t sent by email.',
      voided: 'This gift card can’t be used any more, so it can’t be sent again.',
      expired: 'This gift card has expired, so it can’t be sent again.',
    })
    expect(ACCOUNT_WORDS.sentRecently('Jim')).toBe('We sent Jim’s waiver email in the last 10 minutes. Please wait a little before sending it again.')
    expect(ACCOUNT_WORDS.waiverDailyLimit('Jim')).toBe('Jim’s waiver email has been sent 5 times today. Please try again tomorrow.')
    expect(ACCOUNT_WORDS.noEmail('Jim')).toBe('We don’t have an email address for Jim. They can sign when they arrive.')
    expect(ACCOUNT_WORDS.nothingToSign('Jim')).toBe('Jim has nothing left to sign.')
  })
})
