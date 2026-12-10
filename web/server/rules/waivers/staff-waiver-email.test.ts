import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as guestEmailRoute } from '@/app/api/v1/staff/bookings/guests/[guestId]/waiver-email/route'
import { POST as attendeeEmailRoute } from '@/app/api/v1/staff/events/attendees/[attendeeId]/waiver-email/route'
import type { WaiverEmailRouteOutput } from '@/contracts'
import { WAIVER_EMAIL_WORDS } from '@/lib/email/waiver-emails'
import type { Db } from '@/server/db'
import { RESEND_TEST_SENDER } from '@/server/email/resend'
import { waiverLinkFits } from '@/server/http/link-token'
import { BOOKING_ADMIN_NEW_WORDS } from '@/server/rules/bookings/admin-failure-messages'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import { queueOrderEmails } from '@/server/rules/email/outbox'
import { NO_PICTURES } from '@/server/rules/email/pictures'
import { EVENT_ADMIN_WORDS } from '@/server/rules/events/admin-failure-messages'
import { STAFF_ADMIN_WORDS } from '@/server/rules/staff/failure-messages'
import { ADMIN_TEST_KEY, auditRowsOf, pressRoute, type AdminAnswer, type AdminRouteHandler } from '@/server/rules/testing/admin-routes'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { STAFF_WAIVER_EMAIL_WORDS as WORDS } from './failure-messages'
import { readWaiverView } from './guest-waiver'
import { waiverEmailOutcome } from './staff-waiver-email'

vi.setConfig({ testTimeout: 60_000 })

// Brief W90d5 item 2 (WQ187): Send waiver email, staff sending a guest the waiver invite by hand, through the two real
// routes on the live schema: each outcome (sent, nothing to sign, no email, ended) as data and each refusal in its
// words; a resend really sends (a key of its own each press) and the same press sent again doesn't; an event whose
// switch is off with no waiver of its own has nothing to send; the audit row; the email it makes is the order's invite
// to the place's own address, opening the same waiver page; and the route's answer agrees with that page, place by
// place. No real email: the route's send after commit is a stand-in here, and the drain sends to a recording sender.

const holder = vi.hoisted(() => ({ db: null as unknown, sentNow: [] as unknown[] }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: unknown, filter: unknown) => {
    holder.sentNow.push(filter)
    return null
  },
}))

const JO = 'jo@example.com'
const INA = 'ina@example.com'
const SECRET = 'w90d5-the-link-signing-secret-for-these-tests-only'
const UNKNOWN_ID = '10000000-0000-4000-8000-000000000d05'
const CONFIG: DrainConfig = { from: RESEND_TEST_SENDER, site: 'https://paddock.test', linkSecret: SECRET, clubAddress: 'hello@paddock.test', staffAddress: null, sanity: null, pictureFetch: async () => NO_PICTURES }

let database: TestDatabase
let db: Db
let jo = ''
let sam = ''
let sauna = ''
let band = ''

beforeAll(async () => {
  process.env.STAFF_API_KEY = ADMIN_TEST_KEY
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
})
afterAll(() => database.stop())

beforeEach(async () => {
  await database.pg.exec(
    'RESET ROLE; TRUNCATE audit_log, api_idempotency, email_outbox, booking_guests, order_line_items, orders, bookings, sessions, service_types, session_bands, event_attendees, event_bookings, events, customers, staff CASCADE; SET ROLE paddock_worker;'
  )
  holder.sentNow = []
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: JO })
  await insert(db, 'staff', { role: 'staff', first_name: 'Ina', last_name: 'Gone', email: INA, active: false })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'sam@example.com' })
  sauna = await fixtures.serviceType(db, { name: 'Sauna' })
  band = await fixtures.band(db)
})

type Guest = { name: string; email?: string | null; booker?: boolean; signed?: boolean }

/**
 * A session booking for Sam (a day of its own: the schema allows one a day), its guests in order, the booker's own
 * place first. `day` 'past' is a session that has ended; `order` adds the order that made it.
 */
async function sessionBooking(guests: Guest[], options: { day?: string; status?: string; order?: boolean } = {}): Promise<{ bookingId: string; guests: string[]; orderId: string | null }> {
  const day = options.day ?? '2030-06-15'
  const session = await fixtures.session(db, { service_type_id: sauna, band_id: band, start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const bookingId = await fixtures.booking(db, { session_id: session, customer_id: sam, party_size: guests.length, price_paid: '20.00', redemption_source: 'paid', status: options.status ?? 'confirmed', start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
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
        ...(guest.signed ? { waiver_method: 'in_person', waiver_version: 'v1', waiver_accepted_at: '2030-06-01 09:00:00+00' } : {}),
        created_at: `2030-06-01 09:00:0${i}+00`,
      })
    )
  }
  let orderId: string | null = null
  if (options.order) {
    orderId = await insert(db, 'orders', { customer_id: sam, order_total: '20.00', payment_status: 'paid', stripe_payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`, payment_method: 'card', order_source: 'staff_created' })
    await insert(db, 'order_line_items', { order_id: orderId, item_type: 'booking', quantity: 1, unit_price: '20.00', line_total: '20.00', booking_id: bookingId })
  }
  return { bookingId, guests: ids, orderId }
}

type Attendee = { name: string; email?: string | null; booker?: boolean; standard?: boolean; extra?: string | null; cancelled?: boolean }

/** An event (on sale, 2099 unless `past`), with its switch and its own waiver as given, and Sam's booking on it. */
async function eventBooking(attendees: Attendee[], event: { needsDisclaimer?: boolean; ownWaiver?: string | null; past?: boolean; cancelled?: boolean; bookingStatus?: string; order?: boolean } = {}) {
  const eventId = await fixtures.event(db, {
    needs_disclaimer: event.needsDisclaimer ?? true,
    has_extra_waiver: Boolean(event.ownWaiver),
    extra_waiver_version: event.ownWaiver ?? null,
    ...(event.past ? { starts_at: '2026-01-05 18:00:00+00', ends_at: '2026-01-05 20:00:00+00', refund_cutoff_at: '2026-01-04 18:00:00+00' } : {}),
    ...(event.cancelled ? { cancelled_at: '2099-06-01 09:00:00+00', active: false } : {}),
  })
  const bookingId = await insert(db, 'event_bookings', { event_id: eventId, customer_id: sam, places: attendees.length, status: event.bookingStatus ?? 'confirmed', price_paid: (40 * attendees.length).toFixed(2) })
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
        waiver_accepted: a.standard === true,
        ...(a.standard ? { waiver_method: 'in_person', waiver_accepted_at: '2099-06-01 09:00:00+00' } : {}),
        event_waiver_accepted: a.extra !== undefined && a.extra !== null,
        event_waiver_version: a.extra ?? null,
        ...(a.extra ? { event_waiver_method: 'in_person', event_waiver_accepted_at: '2099-06-01 09:00:00+00' } : {}),
        ...(a.cancelled ? { cancelled_at: '2099-06-01 09:00:00+00' } : {}),
        created_at: `2099-06-01 09:00:0${i}+00`,
      })
    )
  }
  await db.query('UPDATE events SET places_booked = places_booked + $1 WHERE id = $2', [attendees.filter((a) => !a.cancelled).length, eventId])
  let orderId: string | null = null
  if (event.order) {
    orderId = await insert(db, 'orders', { customer_id: sam, order_total: '80.00', payment_status: 'paid', stripe_payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`, payment_method: 'card', order_source: 'staff_created' })
    await insert(db, 'order_line_items', { order_id: orderId, item_type: 'event', quantity: attendees.length, unit_price: '40.00', line_total: (40 * attendees.length).toFixed(2), event_booking_id: bookingId })
  }
  return { eventId, bookingId, attendees: ids, orderId }
}

const toGuest = (guestId: string, key?: string | null, email: string | null = JO): Promise<AdminAnswer<WaiverEmailRouteOutput>> =>
  pressRoute<WaiverEmailRouteOutput>(guestEmailRoute as AdminRouteHandler, 'POST', { email, params: { guestId }, body: {}, ...(key !== undefined ? { key } : {}) })
const toAttendee = (attendeeId: string, key?: string | null, email: string | null = JO): Promise<AdminAnswer<WaiverEmailRouteOutput>> =>
  pressRoute<WaiverEmailRouteOutput>(attendeeEmailRoute as AdminRouteHandler, 'POST', { email, params: { attendeeId }, body: {}, ...(key !== undefined ? { key } : {}) })
const refusedWith = (answer: AdminAnswer) => ({ status: answer.status, reason: answer.reason, words: answer.error?.message })

const OUTBOX_SQL = "SELECT key, kind, order_id, subject_id, recipient, details FROM email_outbox ORDER BY created_at, key"
const outbox = () => db.query<{ key: string; kind: string; order_id: string | null; subject_id: string; recipient: string; details: Record<string, unknown> }>(OUTBOX_SQL)

/** What the waiver page says of a place now (guest-waiver.ts): the rule the email asks again as it is sent. */
const pageSays = async (kind: 'guest' | 'attendee', rowId: string) => (await readWaiverView(db, { kind, rowId })).state

/** A sender that records each email and answers sent. */
function recordingSender() {
  const sent: SendRequest[] = []
  const sender: EmailSender = {
    async send(request) {
      sent.push(request)
      return { outcome: 'sent', id: `re_${sent.length}` }
    },
  }
  return { sender, sent }
}

describe("Send waiver email on a session guest's place (W90d5, WQ187)", () => {
  it("sent: the order's invite queued to the guest's own email under the press's own key, an audit row, and sent straight after", async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }], { order: true })
    const jim = booking.guests[1] as string
    const press = await toGuest(jim, 'press-one-0123456789')
    expect(press.status).toBe(200)
    expect(press.data).toEqual({ outcome: 'sent', message: 'Waiver email sent to jim@example.com.', email: 'jim@example.com' })
    expect(await outbox()).toEqual([
      { key: `guest_waiver:${jim}:press-one-0123456789`, kind: 'guest_waiver', order_id: booking.orderId, subject_id: jim, recipient: 'jim@example.com', details: { row: 'guest' } },
    ])
    const audit = await auditRowsOf(db)
    expect(audit).toEqual([
      expect.objectContaining({ action: 'booking.guest_waiver_emailed', actor_type: 'staff', actor_id: jo, entity_type: 'booking_guest', entity_id: jim, details: { key: 'press-one-0123456789', outboxKey: `guest_waiver:${jim}:press-one-0123456789` } }),
    ])
    // Never the address (nor a name) in the audit row.
    expect(JSON.stringify(audit)).not.toMatch(/jim@|Jim/)
    // The route sends that one email straight after commit (the 5-minute schedule sends it if that can't).
    expect(holder.sentNow).toEqual([{ key: `guest_waiver:${jim}:press-one-0123456789` }])
    expect(await pageSays('guest', jim)).toBe('sign')
  })

  it('a resend really sends: each press its own key and its own email; the same press sent again sends nothing more', async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }])
    const jim = booking.guests[1] as string
    // The order's own invite went already (`guest_waiver:<row>`): a press by hand is never held back by it.
    await insert(db, 'email_outbox', { key: `guest_waiver:${jim}`, kind: 'guest_waiver', subject_id: jim, recipient: 'jim@example.com', details: '{"row": "guest"}', sent_at: '2030-06-01 09:00:00+00' })
    expect((await toGuest(jim, 'press-one-0123456789')).data?.outcome).toBe('sent')
    expect((await toGuest(jim, 'press-two-0123456789')).data?.outcome).toBe('sent')
    // The second press's answer was lost, and it is sent again under its key: the same answer, nothing more written.
    const again = await toGuest(jim, 'press-two-0123456789')
    expect([again.replayed, again.data?.outcome]).toEqual([true, 'sent'])
    expect((await outbox()).map((row) => row.key)).toEqual([`guest_waiver:${jim}`, `guest_waiver:${jim}:press-one-0123456789`, `guest_waiver:${jim}:press-two-0123456789`])
    expect((await auditRowsOf(db)).map((row) => row.details['key'])).toEqual(['press-one-0123456789', 'press-two-0123456789'])
    expect(holder.sentNow).toHaveLength(2)
  })

  it("W92lmn2: a payment open on the booking stops the customer's own press (customer/resends.test.ts), never staff's: the desk is with the guest", async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }])
    await insert(db, 'pending_reader_payments', { flow: 'add_guest', record_id: booking.bookingId, expected_amount: '5.00', snapshot: JSON.stringify({ worker: true, customer_id: sam, description: 'x', method: 'reader', request_id: 'w92lmn2' }) })
    expect((await toGuest(booking.guests[1] as string, 'press-one-0123456789')).data?.outcome).toBe('sent')
  })

  it('nothing to sign: a signed waiver, and a cancelled booking (nothing queued, no audit row)', async () => {
    const signed = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Mae Signed', signed: true }])
    expect((await toGuest(signed.guests[1] as string)).data).toEqual({ outcome: 'nothing_to_sign', message: WORDS.guest.nothingToSign, email: null })
    const cancelled = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Cal Guest' }], { day: '2030-06-16', status: 'cancelled' })
    expect((await toGuest(cancelled.guests[1] as string)).data).toEqual({ outcome: 'nothing_to_sign', message: WORDS.guest.cancelled, email: null })
    expect([await outbox(), await auditRowsOf(db), holder.sentNow]).toEqual([[], [], []])
  })

  it('no email: none, or only spaces; nothing queued', async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Kim Nomail', email: null }, { name: 'Lou Blank', email: '   ' }])
    for (const id of booking.guests.slice(1)) expect((await toGuest(id)).data).toEqual({ outcome: 'no_email', message: WORDS.guest.noEmail, email: null })
    expect(await outbox()).toEqual([])
  })

  it('ended: the session is over (its waiver can no longer be signed online); nothing queued', async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Pat Late' }], { day: '2026-01-05' })
    expect((await toGuest(booking.guests[1] as string)).data).toEqual({ outcome: 'ended', message: WORDS.guest.ended, email: null })
    expect(await outbox()).toEqual([])
  })

  it("refused: the booker's own place; a guest that isn't there (the waiver flag's words); an inactive staff member; no press key", async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }])
    expect(refusedWith(await toGuest(booking.guests[0] as string))).toEqual({ status: 409, reason: 'account_holder', words: WORDS.accountHolder })
    const gone = { status: 404, reason: 'guest_not_found', words: BOOKING_ADMIN_NEW_WORDS.guestNotFound }
    expect(refusedWith(await toGuest(UNKNOWN_ID))).toEqual(gone)
    expect(refusedWith(await toGuest('not-a-guest'))).toEqual(gone)
    expect(refusedWith(await toGuest(booking.guests[1] as string, undefined, INA))).toMatchObject({ status: 403, words: STAFF_ADMIN_WORDS.staffAccess.staffAccountInactiveAskAdminReactivate })
    expect((await toGuest(booking.guests[1] as string, null)).status).toBe(400)
    expect([await outbox(), await auditRowsOf(db), holder.sentNow]).toEqual([[], [], []])
  })
})

describe("Send waiver email on an event attendee's place (W90d5, WQ187)", () => {
  it("sent while a waiver the event asks for is still to sign: the disclaimer, the event's own, or an older version of its own", async () => {
    const asksBoth = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ann Guest' }, { name: 'Bea Signed', standard: true, extra: 'ew-1' }, { name: 'Cy Older', standard: true, extra: 'ew-0' }], { ownWaiver: 'ew-1', order: true })
    const [, ann, bea, cy] = asksBoth.attendees as [string, string, string, string]
    expect((await toAttendee(ann, 'press-ann-0123456789')).data).toEqual({ outcome: 'sent', message: 'Waiver email sent to ann@example.com.', email: 'ann@example.com' })
    expect((await toAttendee(bea)).data).toEqual({ outcome: 'nothing_to_sign', message: WORDS.attendee.nothingToSign, email: null })
    expect((await toAttendee(cy)).data?.outcome).toBe('sent')
    // W90d4 (WQ178): the switch off, the event's own waiver still to sign.
    const ownOnly = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Dot Guest' }], { needsDisclaimer: false, ownWaiver: 'ew-1' })
    expect((await toAttendee(ownOnly.attendees[1] as string)).data?.outcome).toBe('sent')
    const rows = await outbox()
    expect(rows[0]).toEqual({ key: `guest_waiver:${ann}:press-ann-0123456789`, kind: 'guest_waiver', order_id: asksBoth.orderId, subject_id: ann, recipient: 'ann@example.com', details: { row: 'attendee' } })
    expect(rows.map((row) => row.subject_id)).toEqual([ann, cy, ownOnly.attendees[1]])
    expect((await auditRowsOf(db)).map((row) => [row.action, row.entity_type, row.entity_id])).toEqual([
      ['event_attendee.waiver_emailed', 'event_attendee', ann],
      ['event_attendee.waiver_emailed', 'event_attendee', cy],
      ['event_attendee.waiver_emailed', 'event_attendee', ownOnly.attendees[1]],
    ])
    // The attendee's route sends each one straight after commit too, by its own key.
    expect(holder.sentNow).toEqual(rows.map((row) => ({ key: row.key })))
  })

  it('the switch off and no waiver of its own: nothing to sign, nothing queued (a place asked for nothing is sent nothing)', async () => {
    const booking = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ed Guest' }], { needsDisclaimer: false, ownWaiver: null })
    expect((await toAttendee(booking.attendees[1] as string)).data).toEqual({ outcome: 'nothing_to_sign', message: WORDS.attendee.nothingToSign, email: null })
    expect([await outbox(), await auditRowsOf(db), holder.sentNow]).toEqual([[], [], []])
    expect(await pageSays('attendee', booking.attendees[1] as string)).toBe('no_longer_valid')
  })

  it('nothing to sign on a cancelled place, a cancelled booking or a cancelled event; ended after the event; no email', async () => {
    const place = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Flo Gone', cancelled: true }, { name: 'Gus Nomail', email: null }])
    expect((await toAttendee(place.attendees[1] as string)).data).toEqual({ outcome: 'nothing_to_sign', message: WORDS.attendee.cancelled, email: null })
    expect((await toAttendee(place.attendees[2] as string)).data).toEqual({ outcome: 'no_email', message: WORDS.attendee.noEmail, email: null })
    const booking = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Hal Guest' }], { bookingStatus: 'cancelled' })
    expect((await toAttendee(booking.attendees[1] as string)).data?.message).toBe(WORDS.attendee.cancelled)
    const event = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ivy Guest' }], { cancelled: true })
    expect((await toAttendee(event.attendees[1] as string)).data?.message).toBe(WORDS.attendee.cancelled)
    const over = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Jo Late' }], { past: true })
    expect((await toAttendee(over.attendees[1] as string)).data).toEqual({ outcome: 'ended', message: WORDS.attendee.ended, email: null })
    expect(await outbox()).toEqual([])
  })

  it("refused: the booker's own place, and an attendee that isn't there (the waiver flag's words)", async () => {
    const booking = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Kit Guest' }])
    expect(refusedWith(await toAttendee(booking.attendees[0] as string))).toEqual({ status: 409, reason: 'account_holder', words: WORDS.accountHolder })
    expect(refusedWith(await toAttendee(UNKNOWN_ID))).toEqual({ status: 404, reason: 'attendee_not_found', words: EVENT_ADMIN_WORDS.eventCheckIn.attendee_not_found })
    expect(await outbox()).toEqual([])
  })
})

describe('the same invite, to the same waiver page, by the same rule', () => {
  it("the email made from a press by hand is the order's invite, to the place's own address, opening that place's waiver page", async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }], { order: true })
    const jim = booking.guests[1] as string
    await toGuest(jim, 'press-one-0123456789')
    const { sender, sent } = recordingSender()
    expect(await drainOutbox(db, sender, CONFIG, { filter: { key: `guest_waiver:${jim}:press-one-0123456789` }, limit: 5 })).toMatchObject({ sent: 1 })
    expect(sent.map((email) => [email.key, email.to, email.subject])).toEqual([[`guest_waiver:${jim}:press-one-0123456789`, 'jim@example.com', WAIVER_EMAIL_WORDS.invite.subject]])
    const link = /href="https:\/\/paddock\.test\/waiver#([^"]+)"/.exec(sent[0]?.html ?? '')?.[1] as string
    expect(await waiverLinkFits(link)).toEqual({ kind: 'guest', rowId: jim })
    // The invite the order queues for the same guest (`guest_waiver:<row>`) is the same email, word for word, but for
    // its key and its link's date (each link lasts 400 days from its own email).
    await db.transaction((tx) => queueOrderEmails(tx, booking.orderId as string))
    expect(await drainOutbox(db, sender, CONFIG, { filter: { key: `guest_waiver:${jim}` }, limit: 5 })).toMatchObject({ sent: 1 })
    const withoutLink = (html: string) => html.replace(/waiver#[^"]+"/g, 'waiver#LINK"')
    expect([sent[1]?.to, sent[1]?.subject]).toEqual(['jim@example.com', WAIVER_EMAIL_WORDS.invite.subject])
    expect(withoutLink(sent[1]?.html ?? 'order')).toBe(withoutLink(sent[0]?.html ?? 'by hand'))
  })

  it('W90d6 (W90d5 noticed 4): an address typed with spaces round it is sent to trimmed, as the outbox records it', async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest', email: '  jim@example.com ' }], { order: true })
    const jim = booking.guests[1] as string
    const place = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ann Guest', email: ' ann@example.com  ' }])
    const ann = place.attendees[1] as string
    await toGuest(jim, 'press-one-0123456789')
    await toAttendee(ann, 'press-ann-0123456789')
    await db.transaction((tx) => queueOrderEmails(tx, booking.orderId as string))
    const keys = [`guest_waiver:${jim}:press-one-0123456789`, `guest_waiver:${ann}:press-ann-0123456789`, `guest_waiver:${jim}`]
    const { sender, sent } = recordingSender()
    for (const key of keys) expect(await drainOutbox(db, sender, CONFIG, { filter: { key }, limit: 5 }), key).toMatchObject({ sent: 1 })
    expect(sent.map((email) => [email.key, email.to])).toEqual([
      [keys[0], 'jim@example.com'],
      [keys[1], 'ann@example.com'],
      [keys[2], 'jim@example.com'],
    ])
  })

  it('a guest who signs before it goes is sent nothing (the email asks the page again as it is sent)', async () => {
    const booking = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }])
    const jim = booking.guests[1] as string
    await toGuest(jim, 'press-one-0123456789')
    await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_method = 'email_link', waiver_accepted_at = now() WHERE id = $1", [jim])
    const { sender, sent } = recordingSender()
    expect(await drainOutbox(db, sender, CONFIG, { filter: { all: true }, limit: 5 })).toMatchObject({ sent: 0, skipped: 1 })
    expect(sent).toEqual([])
  })

  it("the press sends exactly when the waiver page asks the place to sign (and it has an address), place by place", async () => {
    const session = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Jim Guest' }, { name: 'Mae Signed', signed: true }, { name: 'Kim Nomail', email: null }])
    const cancelled = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Cal Guest' }], { day: '2030-06-16', status: 'cancelled' })
    const ended = await sessionBooking([{ name: 'Sam Test', booker: true }, { name: 'Pat Late' }], { day: '2026-01-05' })
    const asks = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ann Guest' }, { name: 'Bea Signed', standard: true, extra: 'ew-1' }, { name: 'Flo Gone', cancelled: true }], { ownWaiver: 'ew-1' })
    const none = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Ed Guest' }, { name: 'Old Signed', standard: true }], { needsDisclaimer: false })
    const over = await eventBooking([{ name: 'Sam Test', booker: true }, { name: 'Jo Late' }], { past: true })
    const places: Array<['guest' | 'attendee', string]> = [
      ...[session, cancelled, ended].flatMap((b) => b.guests.slice(1).map((id): ['guest', string] => ['guest', id])),
      ...[asks, none, over].flatMap((b) => b.attendees.slice(1).map((id): ['attendee', string] => ['attendee', id])),
    ]
    expect(places).toHaveLength(11)
    const seen: string[] = []
    for (const [kind, id] of places) {
      const answer = (await (kind === 'guest' ? toGuest(id) : toAttendee(id))).data as WaiverEmailRouteOutput
      const page = await pageSays(kind, id)
      // A place the page asks to sign is sent its email, or told it has no address; any other is sent nothing.
      expect(['sent', 'no_email'].includes(answer.outcome), `${kind} ${id}: ${answer.outcome} / ${page}`).toBe(page === 'sign')
      seen.push(answer.outcome)
    }
    expect([...new Set(seen)].sort()).toEqual(['ended', 'no_email', 'nothing_to_sign', 'sent'])
  })
})

describe('the rule and its words', () => {
  it('nothing to sign before ended, ended before no email: an address alone is never reason to send', () => {
    const place = { cancelled: false, owed: true, ended: false, email: 'a@example.com' }
    expect(waiverEmailOutcome(place)).toEqual({ outcome: 'sent', email: 'a@example.com' })
    expect(waiverEmailOutcome({ ...place, email: null })).toEqual({ outcome: 'no_email' })
    expect(waiverEmailOutcome({ ...place, ended: true, email: null })).toEqual({ outcome: 'ended' })
    expect(waiverEmailOutcome({ ...place, owed: false, ended: true })).toEqual({ outcome: 'nothing_to_sign' })
    expect(waiverEmailOutcome({ ...place, cancelled: true })).toEqual({ outcome: 'nothing_to_sign' })
  })

  it('are exactly these', () => {
    expect(WORDS.sent('a@example.com')).toBe('Waiver email sent to a@example.com.')
    expect({ guest: WORDS.guest, attendee: WORDS.attendee, accountHolder: WORDS.accountHolder }).toEqual({
      guest: {
        nothingToSign: "This guest's waiver is already signed, so there's nothing to send.",
        cancelled: "This booking is cancelled, so there's no waiver to sign.",
        ended: 'This session has ended, so the waiver can no longer be signed online.',
        noEmail: 'This guest has no email address, so there is nowhere to send it. They can sign at the desk.',
      },
      attendee: {
        nothingToSign: "This attendee has nothing left to sign, so there's nothing to send.",
        cancelled: "This place has been cancelled, so there's no waiver to sign.",
        ended: 'This event has ended, so the waiver can no longer be signed online.',
        noEmail: 'This attendee has no email address, so there is nowhere to send it. They can sign at the desk.',
      },
      accountHolder: "A waiver email goes only to the guests someone booked for, not to the booker's own place. The booker signs at the desk.",
    })
  })

  it("WQ186: the Studio's help for an event's disclaimer switch ends by saying what turning it on later does, and points staff here", () => {
    // Read as text: the Studio's files import `sanity`, which the Worker's tests can't load.
    const event = readFileSync(path.join(__dirname, '../../../../studio/schemaTypes/event.ts'), 'utf8')
    expect(event).toContain("A waiver already signed is kept. Turned on after people have booked: no email goes out by itself. Send it from the staff app, or they sign at the desk.',")
  })
})
