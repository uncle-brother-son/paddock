import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addressRoute } from '@/app/api/v1/customer/address/route'
import { GET as detailsReadRoute, POST as detailsRoute } from '@/app/api/v1/customer/details/route'
import { GET as preferencesReadRoute, POST as preferencesRoute } from '@/app/api/v1/customer/preferences/route'
import { customerAccountRefusalSchema, customerDetailsOutputSchema, customerPreferencesSchema, type CustomerDetailsOutput, type CustomerPreferences } from '@/contracts'
import { letsKeyGo, readAccountWrite } from '@/lib/account/writes'
import { DbCommitUnknownError, isDeadlock, type Db, type SqlParam, type Tx } from '@/server/db'
import { ROUTE_DETAILS_WORDS } from '@/server/rules/orders/website-words'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { saveCustomerDetails } from './account-details'
import { ACCOUNT_WORDS } from './account-words'

// Brief W92e (the W92 account plan, 5.2 "W92e" checks; lead calls L-A1, L-A2): the account's Personal info and
// Preferences through their routes, as the website calls them, on the live schema (043 included). Own only (the token's
// customer, never another's); every refusal in the website's words with nothing written; each consent on and off with
// its own audit row (`how: 'account'`); the email and the date of birth never touched; one audit row naming what changed,
// never its values; nothing written when nothing changed; a press sent again is the one press; the switch
// (`customer_details`) off refuses each write before its key is claimed, and the reads still answer. W92e2: a Preferences
// save writes and audits only the switches the customer changed on the page (what it sent unlike what it showed, `seen`).
// W92e3 (the W92e2 review's S2 and S4): Save details runs once more after Postgres ends it in a deadlock, and again
// (twice at most) for a booking still to come that came while it waited; the races themselves are real Postgres's
// (account-details-postgres.test.ts). W92e4 (the W92e3 report's noticed 1, 2 and 4): Save details writes and audits only
// the fields the customer changed on the page (`seen`, as Preferences since W92e2), and renames only when a name it
// writes changes; a second deadlock is a definite refusal (`try_again`); inside a caller's transaction it never runs
// again for a new booking. W92f (the W92e34 review's M1 and S1): an older record's longer mobile or name never stops a
// save (the limits hold only on what is written); any other database failure that rolled a save back is `try_again` too,
// and a COMMIT with no answer stays as it was.
// The login's token is stood in for as its auth user id. The clock is vitest's fake Date, which PGlite's now() follows.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

const NOW = '2026-12-05T10:00:00Z'
const BOB = '44000000-0000-4000-8000-0000000092e1'
const KIT = '44000000-0000-4000-8000-0000000092e2'
const BIRTHDAY = '1987-03-04'
/** Bob's preferences as his page first shows them: every consent off, Booking reminders on (043's default). */
const BOB_SEEN: CustomerPreferences = { emailNews: false, textMessages: false, birthdayTreat: false, bookingReminders: true }
/** W92e4: Bob's and Kit's Personal info as their pages first show it (what Save details sends as `seen`). */
const BOB_PAGE = { firstName: 'Bob', lastName: 'Test', phone: '07700 900123' }
const KIT_PAGE = { firstName: 'Kit', lastName: 'Other', phone: '07700 900456' }
type DetailsFields = typeof BOB_PAGE
/** Save details as the page sends it (W92e4): the three fields as they now are, and `seen`, as the page showed them. */
const typed = (fields: DetailsFields, seen: DetailsFields = BOB_PAGE) => ({ ...fields, seen })

let database: TestDatabase
let db: Db
let bob = ''
let kit = ''
let presses = 0

type Body<T> = { ok: boolean; data?: T; error?: { code: string; message: string; field?: string; details?: Record<string, unknown> } }
type Answer<T> = { status: number; replayed: boolean; body: Body<T> }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** A new press key (16+ characters). */
const pressKey = () => `w92e-press-${String((presses += 1)).padStart(6, '0')}`

async function call<T>(route: unknown, method: 'GET' | 'POST', path: string, as: string | null, body?: unknown, key?: string | null): Promise<Answer<T>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (as !== null) headers['authorization'] = `Bearer ${as}`
  if (method === 'POST' && key !== null) headers['idempotency-key'] = key ?? pressKey()
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const response = await (route as Route)(request, { params: Promise.resolve({}) })
  return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Body<T> }
}
const saveDetails = (as: string, body: unknown, key?: string | null) => call<CustomerDetailsOutput>(detailsRoute, 'POST', 'details', as, body, key)
const saveAddress = (as: string, body: unknown, key?: string | null) => call<CustomerDetailsOutput>(addressRoute, 'POST', 'address', as, body, key)
const savePreferences = (as: string, body: unknown, key?: string | null) => call<CustomerPreferences>(preferencesRoute, 'POST', 'preferences', as, body, key)
const readDetails = (as: string) => call<CustomerDetailsOutput>(detailsReadRoute, 'GET', 'details', as)
const readPreferences = (as: string) => call<CustomerPreferences>(preferencesReadRoute, 'GET', 'preferences', as)

const answered = <T>(answer: Answer<T>): T => {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  return answer.body.data as T
}
/** A refusal as the website reads it: its status, code, reason and words, and the field it names. */
const refusal = (answer: Answer<unknown>) => ({
  status: answer.status,
  code: answer.body.error?.code,
  reason: answer.body.error?.details?.['reason'],
  words: answer.body.error?.message,
  ...(answer.body.error?.field !== undefined ? { field: answer.body.error.field } : {}),
})

/** The customer's row, every column the slice may touch and the ones it must not. */
const rowOf = async (id: string) =>
  (
    await db.query<Record<string, unknown>>(
      `SELECT first_name, last_name, email, phone, date_of_birth::text AS date_of_birth, address_line1, address_line2, city, postcode, country,
              marketing_consent, to_char(sms_consent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS sms_consent_at,
              birthday_marketing_consent, booking_reminders, saved_card_last4, store_credit_balance::text AS store_credit,
              auth_user_id, stripe_customer_id, saved_payment_method_id, waiver_accepted
         FROM customers WHERE id = $1::uuid`,
      [id]
    )
  )[0] as Record<string, unknown>
const auditRows = () =>
  db.query<{ action: string; actor_type: string; actor_id: string | null; entity_type: string; entity_id: string; details: Record<string, unknown> }>(
    'SELECT action, actor_type, actor_id, entity_type, entity_id, details FROM audit_log ORDER BY at, ctid'
  )

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${BOB}'), ('${KIT}'); SET ROLE paddock_worker;`)
})
afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW))
  vi.stubEnv('ORDER_SWITCH', 'customer_details')
  await database.pg.exec('RESET ROLE; TRUNCATE audit_log, api_idempotency, customers CASCADE; SET ROLE paddock_worker;')
  bob = await fixtures.customer(db, {
    first_name: 'Bob',
    last_name: 'Test',
    email: 'w92e-bob@example.com',
    phone: '07700 900123',
    auth_user_id: BOB,
    date_of_birth: BIRTHDAY,
    stripe_customer_id: 'cus_W92E_BOB',
    saved_payment_method_id: 'pm_W92E_BOB',
    saved_card_brand: 'visa',
    saved_card_last4: '1234',
    saved_card_exp_month: 8,
    saved_card_exp_year: 2028,
    store_credit_balance: '12.00',
  })
  kit = await fixtures.customer(db, { first_name: 'Kit', last_name: 'Other', email: 'w92e-kit@example.com', phone: '07700 900456', auth_user_id: KIT, date_of_birth: null, address_line1: '1 Half Street', city: 'Leeds', postcode: 'LS1 1AA' })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("Personal info's Save details (W92e)", () => {
  it('saves the names and the mobile as typed (the spaces round them gone), answers the details as saved, and writes one audit row naming what changed, never the values', async () => {
    const before = await rowOf(bob)
    const saved = answered(await saveDetails(BOB, typed({ firstName: '  Robert ', lastName: 'Test', phone: ' 07700 900999 ' })))
    expect(customerDetailsOutputSchema.safeParse(saved).success).toBe(true)
    expect([saved.firstName, saved.lastName, saved.phone, saved.email, saved.dateOfBirth]).toEqual(['Robert', 'Test', '07700 900999', 'w92e-bob@example.com', BIRTHDAY])
    // The saved card with its expiry, as Personal info shows it.
    expect(saved.savedCard).toEqual({ brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 })
    expect(await rowOf(bob)).toEqual({ ...before, first_name: 'Robert', phone: '07700 900999' })
    const audit = await auditRows()
    // W92e2 (WQ206): a changed name renames Bob's own place on what is still to come (none here): the counts.
    expect(audit).toEqual([
      {
        action: 'customer.details_changed',
        actor_type: 'customer',
        actor_id: bob,
        entity_type: 'customer',
        entity_id: bob,
        details: { channel: 'customer', how: 'account', changed: ['first_name', 'phone'], renamed: { bookings: 0, eventBookings: 0 } },
      },
    ])
    expect(JSON.stringify(audit)).not.toMatch(/Robert|900999|900123|Bob/)
  })

  it('a blank mobile is none; the same details again write nothing (no audit row)', async () => {
    answered(await saveDetails(BOB, typed({ firstName: 'Bob', lastName: 'Test', phone: '   ' })))
    expect((await rowOf(bob))['phone']).toBeNull()
    expect((await readDetails(BOB)).body.data?.phone).toBeNull()
    const before = await rowOf(bob)
    // The page now shows no mobile (the save's answer).
    answered(await saveDetails(BOB, typed({ firstName: 'Bob ', lastName: ' Test', phone: '' }, { ...BOB_PAGE, phone: '' })))
    expect(await rowOf(bob)).toEqual(before)
    expect((await auditRows()).map((row) => row.details['changed'])).toEqual([['phone']])
  })

  it('refused in the checkout\'s words, naming the field, with nothing written: no first name, no last name', async () => {
    const before = await rowOf(bob)
    expect(refusal(await saveDetails(BOB, typed({ firstName: ' ', lastName: 'Test', phone: '' })))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a first name.', field: 'firstName' })
    expect(refusal(await saveDetails(BOB, typed({ firstName: 'Bob', lastName: '', phone: '' })))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a last name.', field: 'lastName' })
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it('never the email or the date of birth: a press naming either (or anything else) is refused by the route, in the website\'s words, and nothing is written', async () => {
    const before = await rowOf(bob)
    for (const extra of [{ email: 'new@example.com' }, { dateOfBirth: '2000-01-01' }, { storeCredit: '99.00' }]) {
      const answer = await saveDetails(BOB, { ...typed({ firstName: 'Bob', lastName: 'Test', phone: '' }), ...extra })
      expect(refusal(answer), JSON.stringify(extra)).toMatchObject({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS })
    }
    // Too long for the column's sense (as the checkout's limits): refused the same way.
    expect(refusal(await saveDetails(BOB, typed({ firstName: 'B'.repeat(101), lastName: 'Test', phone: '' })))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it("own only: the token's customer is the one changed (Kit's press changes Kit, never Bob); no token, no change", async () => {
    const bobBefore = await rowOf(bob)
    answered(await saveDetails(KIT, typed({ firstName: 'Kitty', lastName: 'Other', phone: '07700 900456' }, KIT_PAGE)))
    expect(await rowOf(bob)).toEqual(bobBefore)
    expect((await rowOf(kit))['first_name']).toBe('Kitty')
    expect((await call(detailsRoute, 'POST', 'details', null, typed({ firstName: 'Nobody', lastName: 'Here', phone: '' }))).status).toBe(401)
    expect((await auditRows()).map((row) => row.entity_id)).toEqual([kit])
  })

  it('the same press sent again (its answer lost) is the one press: the same answer, one audit row', async () => {
    const key = pressKey()
    const first = await saveDetails(BOB, typed({ firstName: 'Rob', lastName: 'Test', phone: '07700 900123' }), key)
    const again = await saveDetails(BOB, typed({ firstName: 'Rob', lastName: 'Test', phone: '07700 900123' }), key)
    expect([again.replayed, again.body]).toEqual([true, first.body])
    expect(await auditRows()).toHaveLength(1)
  })

  it("W92e4 (the W92e3 report's noticed 1): a page opened before a change made elsewhere never undoes it: only the fields the customer changed on it are written and audited", async () => {
    // Bob's page shows no mobile. Since then the checkout saved one (none was held), and his last name was changed.
    await db.query('UPDATE customers SET phone = NULL WHERE id = $1::uuid', [bob])
    const page = answered(await readDetails(BOB))
    const seen = { firstName: page.firstName, lastName: page.lastName, phone: page.phone ?? '' }
    await db.query("UPDATE customers SET last_name = 'Tester', phone = '07700 900777' WHERE id = $1::uuid", [bob])
    const before = await rowOf(bob)
    // On that page Bob changes his first name: the last name and the mobile go as it showed them.
    const saved = answered(await saveDetails(BOB, typed({ ...seen, firstName: 'Robert' }, seen)))
    expect([saved.firstName, saved.lastName, saved.phone]).toEqual(['Robert', 'Tester', '07700 900777'])
    expect(await rowOf(bob)).toEqual({ ...before, first_name: 'Robert' })
    expect((await auditRows()).map((row) => row.details['changed'])).toEqual([['first_name']])
  })

  it('W92e4: nothing changed on the page writes nothing, whatever the record holds now (spaces round a field are no change); a change the record already holds writes nothing either', async () => {
    await db.query("UPDATE customers SET phone = '07700 900777' WHERE id = $1::uuid", [bob])
    const before = await rowOf(bob)
    answered(await saveDetails(BOB, typed({ firstName: ' Bob ', lastName: 'Test ', phone: ' 07700 900123' })))
    // The same change made elsewhere (another tab): changed on this page too, but already held.
    answered(await saveDetails(BOB, typed({ ...BOB_PAGE, phone: '07700 900777' })))
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it('W92e4: what the page showed must be sent with the fields (`seen`, all three): a press without it is refused by the route, and nothing is written', async () => {
    const before = await rowOf(bob)
    for (const body of [{ firstName: 'Rob', lastName: 'Test', phone: '' }, { firstName: 'Rob', lastName: 'Test', phone: '', seen: { firstName: 'Bob', lastName: 'Test' } }]) {
      expect(refusal(await saveDetails(BOB, body)), JSON.stringify(body)).toMatchObject({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS })
    }
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it("W92f (the W92e34 review's M1): an older record's mobile over 30 characters never stops a save. A name changed beside it saves, the mobile kept; the page's `seen` carrying it, the mobile shortened saves; a mobile changed to one over 30 is still refused", async () => {
    // Held before W39's limits: 32 characters. Bob's page shows it as it is.
    const long = '07700 900123 (home 01422 845000)'
    expect(long).toHaveLength(32)
    await db.query('UPDATE customers SET phone = $2::text WHERE id = $1::uuid', [bob, long])
    const page = answered(await readDetails(BOB))
    const seen = { firstName: page.firstName, lastName: page.lastName, phone: page.phone ?? '' }
    expect(seen).toEqual({ ...BOB_PAGE, phone: long })

    const renamed = answered(await saveDetails(BOB, typed({ ...seen, firstName: 'Robert' }, seen)))
    expect([renamed.firstName, renamed.phone]).toEqual(['Robert', long])
    const robert = { ...seen, firstName: 'Robert' }
    const shortened = answered(await saveDetails(BOB, typed({ ...robert, phone: '07700 900123' }, robert)))
    expect([shortened.firstName, shortened.phone]).toEqual(['Robert', '07700 900123'])

    // The limits still hold on what is written: a mobile changed to 31 characters, and a name changed to 101, are refused
    // under their own field, as always (the route's words), and nothing is written.
    const now = { ...robert, phone: '07700 900123' }
    expect(refusal(await saveDetails(BOB, typed({ ...now, phone: '0'.repeat(31) }, now)))).toEqual({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS, field: 'phone' })
    expect(refusal(await saveDetails(BOB, typed({ ...now, lastName: 'T'.repeat(101) }, now)))).toEqual({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS, field: 'lastName' })
    // An older record's name over 100 never stops the rest either: kept, with the mobile changed beside it.
    await db.query('UPDATE customers SET last_name = $2::text WHERE id = $1::uuid', [bob, 'T'.repeat(120)])
    const longName = { ...now, lastName: 'T'.repeat(120) }
    const mobile = answered(await saveDetails(BOB, typed({ ...longName, phone: '07700 900999' }, longName)))
    expect([mobile.lastName, mobile.phone]).toEqual(['T'.repeat(120), '07700 900999'])
    expect((await auditRows()).map((row) => row.details['changed'])).toEqual([['first_name'], ['phone'], ['phone']])
  })
})

describe("W92e2 (WQ206): a changed name renames Bob's own place on what is still to come", () => {
  let contrast = ''
  let band = ''
  beforeAll(async () => {
    contrast = await fixtures.serviceType(db, { name: 'Contrast Therapy' })
    band = await fixtures.band(db)
  })

  /** Bob's session booking for himself and Jim, at London wall-clock digits ("2026-12-12T09:00:00") stored labelled UTC. */
  async function booking(start: string, row: Record<string, unknown> = {}): Promise<string> {
    const startTime = `${start}Z`
    const endTime = new Date(new Date(startTime).getTime() + 3_600_000).toISOString()
    const session = await fixtures.session(db, { service_type_id: contrast, band_id: band, start_time: startTime, end_time: endTime })
    const id = await fixtures.booking(db, { session_id: session, customer_id: bob, party_size: 2, redemption_source: 'paid', start_time: startTime, end_time: endTime, ...row })
    await insert(db, 'booking_guests', { booking_id: id, guest_type: 'account_holder', guest_name: 'Bob Test', unit_price: '20.00', pay_by: 'paid', created_at: '2026-11-01T09:00:00Z' })
    await insert(db, 'booking_guests', { booking_id: id, guest_type: 'additional_guest', guest_name: 'Jim Test', unit_price: '20.00', pay_by: 'paid', created_at: '2026-11-01T09:00:01Z' })
    return id
  }
  /** Bob's event booking for himself and Jim, on an event of its own (off sale) at London wall-clock digits. */
  async function eventBooking(start: string, row: Record<string, unknown> = {}, event: Record<string, unknown> = {}): Promise<string> {
    const end = new Date(new Date(`${start}Z`).getTime() + 2 * 3_600_000).toISOString()
    const eventId = await fixtures.event(db, { name: `Aufguss ${start}`, starts_at: `${start}Z`, ends_at: end, refund_cutoff_at: null, active: false, ...event })
    const id = await insert(db, 'event_bookings', { event_id: eventId, customer_id: bob, places: 2, status: 'confirmed', price_paid: '45.00', ...row })
    for (const [i, name] of ['Bob Test', 'Jim Test'].entries()) {
      await insert(db, 'event_attendees', { event_booking_id: id, attendee_type: i === 0 ? 'account_holder' : 'guest', name, unit_price: '22.50', price_level: 'public', created_at: `2026-11-01T09:00:0${i}Z` })
    }
    return id
  }
  const placesOf = async (bookingId: string) =>
    (await db.query<{ guest_type: string; guest_name: string }>('SELECT guest_type, guest_name FROM booking_guests WHERE booking_id = $1::uuid ORDER BY created_at', [bookingId])).map(
      (place) => `${place.guest_type}: ${place.guest_name}`
    )
  const eventPlacesOf = async (eventBookingId: string) =>
    (await db.query<{ attendee_type: string; name: string }>('SELECT attendee_type, name FROM event_attendees WHERE event_booking_id = $1::uuid ORDER BY created_at', [eventBookingId])).map(
      (place) => `${place.attendee_type}: ${place.name}`
    )
  const BOB_AND_JIM = ['account_holder: Bob Test', 'additional_guest: Jim Test']
  const BOB_AND_JIM_AT_EVENTS = ['account_holder: Bob Test', 'guest: Jim Test']

  it('renames it on the bookings and event bookings still to come (a Payment needed one too), with the counts on the audit row; past and cancelled ones keep the name they were booked under, and the guests theirs', async () => {
    // Now is 10:00 on 5 December 2026 in London.
    const toCome = await booking('2026-12-12T09:00:00')
    const needsPayment = await booking('2026-12-13T09:00:00', { status: 'payment_needed', payment_due_by: '2026-12-08T09:00:00Z' })
    const startedToday = await booking('2026-12-05T09:00:00')
    const past = await booking('2026-11-20T09:00:00', { status: 'completed' })
    const cancelled = await booking('2026-12-14T09:00:00', { status: 'cancelled', cancelled_at: '2026-12-01T09:00:00Z' })
    const eventToCome = await eventBooking('2026-12-27T16:00:00')
    const eventPast = await eventBooking('2026-11-27T16:00:00')
    const eventCancelled = await eventBooking('2026-12-28T16:00:00', { status: 'cancelled', places: 0, cancelled_at: '2026-12-01T09:00:00Z' })
    const eventCalledOff = await eventBooking('2026-12-29T16:00:00', {}, { cancelled_at: '2026-12-02T09:00:00Z' })
    // Still to come for Jim, but Bob's own place there was cancelled: it keeps the name it had.
    const eventBobOut = await eventBooking('2026-12-31T16:00:00', { places: 1 })
    await db.query("UPDATE event_attendees SET cancelled_at = '2026-12-01T09:00:00Z' WHERE event_booking_id = $1::uuid AND attendee_type = 'account_holder'", [eventBobOut])

    const saved = answered(await saveDetails(BOB, typed({ firstName: 'Robert', lastName: 'Test', phone: '07700 900123' })))
    expect([saved.firstName, saved.lastName]).toEqual(['Robert', 'Test'])
    for (const id of [toCome, needsPayment]) expect(await placesOf(id)).toEqual(['account_holder: Robert Test', 'additional_guest: Jim Test'])
    for (const id of [startedToday, past, cancelled]) expect(await placesOf(id)).toEqual(BOB_AND_JIM)
    expect(await eventPlacesOf(eventToCome)).toEqual(['account_holder: Robert Test', 'guest: Jim Test'])
    for (const id of [eventPast, eventCancelled, eventCalledOff, eventBobOut]) expect(await eventPlacesOf(id)).toEqual(BOB_AND_JIM_AT_EVENTS)
    expect((await auditRows()).map((row) => row.details)).toEqual([{ channel: 'customer', how: 'account', changed: ['first_name'], renamed: { bookings: 2, eventBookings: 1 } }])
  })

  it("a mobile alone renames nothing; a last name changed renames again; another customer's save never reaches Bob's places", async () => {
    const toCome = await booking('2026-12-15T09:00:00')
    const eventToCome = await eventBooking('2026-12-30T16:00:00')
    answered(await saveDetails(BOB, typed({ firstName: 'Bob', lastName: 'Test', phone: '07700 900999' })))
    expect([await placesOf(toCome), await eventPlacesOf(eventToCome)]).toEqual([BOB_AND_JIM, BOB_AND_JIM_AT_EVENTS])
    // The page now shows the mobile saved (the save's answer).
    answered(await saveDetails(BOB, typed({ firstName: 'Bob', lastName: 'Tester', phone: '07700 900999' }, { ...BOB_PAGE, phone: '07700 900999' })))
    expect([await placesOf(toCome), await eventPlacesOf(eventToCome)]).toEqual([
      ['account_holder: Bob Tester', 'additional_guest: Jim Test'],
      ['account_holder: Bob Tester', 'guest: Jim Test'],
    ])
    answered(await saveDetails(KIT, typed({ firstName: 'Kitty', lastName: 'Other', phone: '' }, KIT_PAGE)))
    expect(await placesOf(toCome)).toEqual(['account_holder: Bob Tester', 'additional_guest: Jim Test'])
    expect((await auditRows()).map((row) => [row.entity_id, row.details['changed'], row.details['renamed'] ?? null])).toEqual([
      [bob, ['phone'], null],
      [bob, ['last_name'], { bookings: 1, eventBookings: 1 }],
      [kit, ['first_name', 'phone'], { bookings: 0, eventBookings: 0 }],
    ])
  })

  it("W92e4 (the W92e3 report's noticed 1): a mobile changed on a page opened before a rename made elsewhere keeps the new name: nothing renamed back", async () => {
    const toCome = await booking('2026-12-21T09:00:00')
    const eventToCome = await eventBooking('2026-12-31T18:00:00')
    // Another tab renames Bob; this one still shows "Bob Test", and changes his mobile.
    answered(await saveDetails(BOB, typed({ ...BOB_PAGE, firstName: 'Robert' })))
    answered(await saveDetails(BOB, typed({ ...BOB_PAGE, phone: '07700 900999' })))
    expect([(await rowOf(bob))['first_name'], (await rowOf(bob))['phone']]).toEqual(['Robert', '07700 900999'])
    expect([await placesOf(toCome), await eventPlacesOf(eventToCome)]).toEqual([
      ['account_holder: Robert Test', 'additional_guest: Jim Test'],
      ['account_holder: Robert Test', 'guest: Jim Test'],
    ])
    expect((await auditRows()).map((row) => [row.details['changed'], row.details['renamed'] ?? null])).toEqual([
      [['first_name'], { bookings: 1, eventBookings: 1 }],
      [['phone'], null],
    ])
  })

  it('W92e4: a first name changed here, with the last name changed elsewhere since, renames to the name the record now holds, trimmed as T1 names the place (W92e3 6.1)', async () => {
    const toCome = await booking('2026-12-22T09:00:00')
    // Elsewhere Bob's last name becomes Tester (written with spaces round it); his page still shows "Bob Test".
    await db.query("UPDATE customers SET last_name = ' Tester ' WHERE id = $1::uuid", [bob])
    answered(await saveDetails(BOB, typed({ ...BOB_PAGE, firstName: 'Robert' })))
    const row = await rowOf(bob)
    expect([row['first_name'], row['last_name']]).toEqual(['Robert', ' Tester '])
    expect(await placesOf(toCome)).toEqual(['account_holder: Robert Tester', 'additional_guest: Jim Test'])
    expect((await auditRows()).map((one) => one.details)).toEqual([{ channel: 'customer', how: 'account', changed: ['first_name'], renamed: { bookings: 1, eventBookings: 0 } }])
  })

  // --- W92e3 (the W92e2 review's S2 and S4)

  /**
   * Postgres's deadlock (40P01), raised as Postgres raises it to end a transaction, at the first `times` audit rows written
   * from now on: the end of a save, after its renames. A sequence counts the saves that reached their audit row (it isn't
   * rolled back with them). Answers what `press` ended with, and that count; the trigger is taken off either way.
   */
  async function withDeadlocks<T>(times: number, press: () => Promise<T>): Promise<{ ended: { answer: T } | { error: unknown }; tries: number }> {
    await database.pg.exec(`RESET ROLE;
      CREATE SEQUENCE w92e3_audit_tries;
      CREATE FUNCTION w92e3_deadlock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF nextval('w92e3_audit_tries') <= ${times} THEN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = 'deadlock_detected'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER w92e3_deadlock BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION w92e3_deadlock();
      SET ROLE paddock_worker;`)
    const ended = await press().then(
      (answer) => ({ answer }),
      (error: unknown) => ({ error })
    )
    await database.pg.exec('RESET ROLE')
    const tries = (await database.pg.query<{ tries: number }>('SELECT (CASE WHEN is_called THEN last_value ELSE 0 END)::int AS tries FROM w92e3_audit_tries')).rows[0]?.tries ?? 0
    await database.pg.exec('DROP TRIGGER w92e3_deadlock ON audit_log; DROP FUNCTION w92e3_deadlock(); DROP SEQUENCE w92e3_audit_tries; SET ROLE paddock_worker;')
    return { ended, tries }
  }
  /** Bob's page after he renamed himself Robert (the save's answer). */
  const ROBERT_PAGE = { firstName: 'Robert', lastName: 'Test', phone: '07700 900123' }
  const robert = typed(ROBERT_PAGE)

  it('W92e3 (S2): ended by Postgres in a deadlock (here at its audit row, after the renames), the save runs once more and saves once: the places renamed, one audit row', async () => {
    const toCome = await booking('2026-12-16T09:00:00')
    const eventToCome = await eventBooking('2026-12-30T18:00:00')
    const { ended, tries } = await withDeadlocks(1, () => saveDetails(BOB, robert))
    expect(tries).toBe(2)
    expect(answered((ended as { answer: Answer<CustomerDetailsOutput> }).answer).firstName).toBe('Robert')
    expect([await placesOf(toCome), await eventPlacesOf(eventToCome)]).toEqual([
      ['account_holder: Robert Test', 'additional_guest: Jim Test'],
      ['account_holder: Robert Test', 'guest: Jim Test'],
    ])
    expect((await auditRows()).map((row) => row.details)).toEqual([{ channel: 'customer', how: 'account', changed: ['first_name'], renamed: { bookings: 1, eventBookings: 1 } }])
  })

  it("W92e3 (S2), W92e4 (the W92e3 report's noticed 2): a second deadlock is not run a third time: the press is refused (CONFLICT, `try_again`) with nothing saved, a definite refusal, so the page's next press has a new key, and saves", async () => {
    const toCome = await booking('2026-12-17T09:00:00')
    const key = pressKey()
    const { ended, tries } = await withDeadlocks(2, () => saveDetails(BOB, robert, key))
    expect(tries).toBe(2)
    const answer = (ended as { answer: Answer<CustomerDetailsOutput> }).answer
    expect(refusal(answer)).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: 'That didn’t save. Please try again.' })
    expect(customerAccountRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
    expect([(await rowOf(bob))['first_name'], await placesOf(toCome), (await auditRows()).length]).toEqual(['Bob', BOB_AND_JIM, 0])
    // The website reads a refusal in its words, and lets the key go: the next press is a new one.
    const read = readAccountWrite(answer.status, answer.body, customerDetailsOutputSchema)
    expect([read, letsKeyGo(read)]).toEqual([{ kind: 'refused', message: ACCOUNT_WORDS.tryAgain, reason: 'try_again', field: null }, true])
    // The same key again is the same press (its refusal, replayed); a new key saves.
    const again = await saveDetails(BOB, robert, key)
    expect([again.replayed, again.body]).toEqual([true, answer.body])
    expect(answered(await saveDetails(BOB, robert)).firstName).toBe('Robert')
    expect(await placesOf(toCome)).toEqual(['account_holder: Robert Test', 'additional_guest: Jim Test'])
    expect((await auditRows()).length).toBe(1)
  })

  it("W92e3 (S2): inside a transaction it joined (its caller's), never run again: the caller's ends with the deadlock, and nothing is saved", async () => {
    await booking('2026-12-18T09:00:00')
    const { ended, tries } = await withDeadlocks(1, () => db.transaction(() => saveCustomerDetails(db, bob, robert, 'w92e3-joined', null)))
    expect(tries).toBe(1)
    expect('error' in ended && isDeadlock(ended.error)).toBe(true)
    expect([(await rowOf(bob))['first_name'], (await auditRows()).length]).toEqual(['Bob', 0])
  })

  /**
   * W92e3 (S4): `db`, telling a save's read after its hold (of the bookings still to come) of one its hold didn't take, as
   * when a checkout commits a booking while the save waits for Bob's row, the first `times` reads. Counts the save's runs.
   */
  function bookingCameMeanwhile(times: number): { db: Db; runs: () => number } {
    let runs = 0
    let told = 0
    const telling = (tx: Tx): Tx =>
      new Proxy(tx, {
        get(inner, property, receiver) {
          if (property !== 'query') return Reflect.get(inner, property, receiver) as unknown
          return async (sql: string, params?: readonly SqlParam[]) => {
            const rows = await inner.query(sql, params)
            const readAgain = /^\s*SELECT b\.id\s+FROM bookings b\b/.test(sql) && !sql.includes('FOR NO KEY UPDATE')
            if (!readAgain || told >= times) return rows
            told += 1
            return [...rows, { id: '00000000-0000-4000-8000-0000000092e3' }]
          }
        },
      })
    const counted = new Proxy(db, {
      get(inner, property, receiver) {
        if (property !== 'transaction') return Reflect.get(inner, property, receiver) as unknown
        return <R>(fn: (tx: Tx) => Promise<R>) => {
          runs += 1
          return inner.transaction((tx) => fn(telling(tx)))
        }
      },
    })
    return { db: counted, runs: () => runs }
  }

  it("W92e3 (S4): a booking still to come that the save's hold didn't take (committed while it waited for Bob's row) makes it run again: renamed once, one audit row", async () => {
    const toCome = await booking('2026-12-19T09:00:00')
    const once = bookingCameMeanwhile(1)
    expect((await saveCustomerDetails(once.db, bob, robert, 'w92e3-s4-once', null)).firstName).toBe('Robert')
    expect(once.runs()).toBe(2)
    expect(await placesOf(toCome)).toEqual(['account_holder: Robert Test', 'additional_guest: Jim Test'])
    expect((await auditRows()).map((row) => row.details['renamed'])).toEqual([{ bookings: 1, eventBookings: 0 }])
  })

  it('W92e3 (S4): it runs again twice at most, and the third run renames what it holds; a mobile alone never reads again (nothing to rename)', async () => {
    const toCome = await booking('2026-12-20T09:00:00')
    const always = bookingCameMeanwhile(99)
    expect((await saveCustomerDetails(always.db, bob, robert, 'w92e3-s4-always', null)).firstName).toBe('Robert')
    expect(always.runs()).toBe(3)
    expect(await placesOf(toCome)).toEqual(['account_holder: Robert Test', 'additional_guest: Jim Test'])
    const mobile = bookingCameMeanwhile(99)
    await saveCustomerDetails(mobile.db, bob, typed({ ...ROBERT_PAGE, phone: '07700 900999' }, ROBERT_PAGE), 'w92e3-s4-mobile', null)
    expect(mobile.runs()).toBe(1)
    expect((await auditRows()).map((row) => [row.details['changed'], row.details['renamed'] ?? null])).toEqual([
      [['first_name'], { bookings: 1, eventBookings: 0 }],
      [['phone'], null],
    ])
  })

  it("W92e4 (the W92e3 report's noticed 4): inside a transaction it joined (its caller's), a booking that came meanwhile never makes it run again: it renames what it holds, once, and the caller's commits it", async () => {
    const toCome = await booking('2026-12-23T09:00:00')
    let holds = 0
    let readsAgain = 0
    const saved = await db.transaction(async (tx) => {
      // The caller's own transaction (`db` itself, unwrapped, so the save joins it): each read after the hold is told of
      // a booking the hold didn't take, as the Proxy in bookingCameMeanwhile does for a save that opens its own.
      const query = tx.query.bind(tx)
      tx.query = async <Row = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<Row[]> => {
        const rows = await query<Row>(sql, params)
        if (!/^\s*SELECT b\.id\s+FROM bookings b\b/.test(sql)) return rows
        if (sql.includes('FOR NO KEY UPDATE')) {
          holds += 1
          return rows
        }
        readsAgain += 1
        return [...rows, { id: '00000000-0000-4000-8000-0000000092e4' } as unknown as Row]
      }
      return saveCustomerDetails(db, bob, robert, 'w92e4-joined-s4', null)
    })
    expect([saved.firstName, holds, readsAgain]).toEqual(['Robert', 1, 0])
    expect(await placesOf(toCome)).toEqual(['account_holder: Robert Test', 'additional_guest: Jim Test'])
    expect((await auditRows()).map((row) => row.details['renamed'])).toEqual([{ bookings: 1, eventBookings: 0 }])
  })
})

describe("Personal info's Save address and Remove (W92e)", () => {
  it('saves a UK address (the postcode in capitals, a blank second line none), answers it, one audit row naming the columns', async () => {
    const before = await rowOf(bob)
    const saved = answered(await saveAddress(BOB, { address: { line1: ' 12 Market Street ', line2: '  ', city: 'Hebden Bridge', postcode: 'hx7 6aa' } }))
    expect(saved.address).toEqual({ line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' })
    expect(await rowOf(bob)).toEqual({ ...before, address_line1: '12 Market Street', address_line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' })
    expect((await auditRows()).map((row) => [row.action, row.details])).toEqual([['customer.details_changed', { channel: 'customer', how: 'account', changed: ['address_line1', 'city', 'postcode'] }]])
    expect(JSON.stringify(await auditRows())).not.toMatch(/Market|Hebden|HX7/)
  })

  it('Remove clears the four lines (the country is left: the club posts in the UK only), one audit row; removing none writes nothing', async () => {
    const before = await rowOf(kit)
    const saved = answered(await saveAddress(KIT, { address: null }))
    expect(saved.address).toBeNull()
    expect(await rowOf(kit)).toEqual({ ...before, address_line1: null, address_line2: null, city: null, postcode: null })
    answered(await saveAddress(KIT, { address: null }))
    expect((await auditRows()).map((row) => row.details)).toEqual([{ channel: 'customer', how: 'account', changed: ['address_line1', 'city', 'postcode'], removed: true }])
  })

  it("refused in the checkout's words, naming the field: no first line, no town, no postcode, a postcode not of a UK shape; nothing written", async () => {
    const whole = { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' }
    const before = await rowOf(bob)
    expect(refusal(await saveAddress(BOB, { address: { ...whole, line1: ' ' } }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter the first line of the address.', field: 'address.line1' })
    expect(refusal(await saveAddress(BOB, { address: { ...whole, city: '' } }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a town or city.', field: 'address.city' })
    expect(refusal(await saveAddress(BOB, { address: { ...whole, postcode: '' } }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a postcode.', field: 'address.postcode' })
    expect(refusal(await saveAddress(BOB, { address: { ...whole, postcode: '75001' } }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'invalid', words: 'Enter a UK postcode.', field: 'address.postcode' })
    // A country, or any other key, is not the input's: refused by the route.
    expect(refusal(await saveAddress(BOB, { address: { ...whole, country: 'FR' } }))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })
})

describe('Preferences (W92e)', () => {
  const allOff = { emailNews: false, textMessages: false, birthdayTreat: false, bookingReminders: true }
  /** A save as the page sends it (W92e2): the switches as they stand, and `seen`, as the page showed them. */
  const sent = (switches: Record<string, boolean>, seen: CustomerPreferences) => ({ ...switches, seen })

  it('the read answers as the Dashboard says; Birthday treat is null without a date of birth (G16)', async () => {
    expect(customerPreferencesSchema.safeParse(answered(await readPreferences(BOB))).success).toBe(true)
    expect(answered(await readPreferences(BOB))).toEqual(BOB_SEEN)
    expect(answered(await readPreferences(KIT))).toEqual({ emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true })
  })

  it('each consent on and then off, each with its own audit row (`how: account`); Text messages on keeps a consent time, off clears it', async () => {
    const on = answered(await savePreferences(BOB, sent({ emailNews: true, textMessages: true, birthdayTreat: true, bookingReminders: false }, BOB_SEEN)))
    expect(on).toEqual({ emailNews: true, textMessages: true, birthdayTreat: true, bookingReminders: false })
    const consented = await rowOf(bob)
    expect([consented['marketing_consent'], consented['sms_consent_at'], consented['birthday_marketing_consent'], consented['booking_reminders']]).toEqual([true, '2026-12-05T10:00:00Z', true, false])

    // An hour later, Email news turned off and Text messages left on: its consent time is kept.
    vi.setSystemTime(new Date('2026-12-05T11:00:00Z'))
    const emailOff = answered(await savePreferences(BOB, sent({ emailNews: false, textMessages: true, birthdayTreat: true, bookingReminders: false }, on)))
    expect((await rowOf(bob))['sms_consent_at']).toBe('2026-12-05T10:00:00Z')

    const off = answered(await savePreferences(BOB, sent(allOff, emailOff)))
    expect(off).toEqual(allOff)
    const withdrawn = await rowOf(bob)
    expect([withdrawn['marketing_consent'], withdrawn['sms_consent_at'], withdrawn['birthday_marketing_consent'], withdrawn['booking_reminders']]).toEqual([false, null, false, true])

    const base = { actor_type: 'customer', actor_id: bob, entity_type: 'customer', entity_id: bob }
    const how = { channel: 'customer', how: 'account' }
    expect(await auditRows()).toEqual([
      { ...base, action: 'customer.marketing_consent', details: { ...how, marketingConsent: true } },
      { ...base, action: 'customer.sms_consent', details: { ...how, smsConsent: true } },
      { ...base, action: 'customer.birthday_consent', details: { ...how, birthdayConsent: true } },
      { ...base, action: 'customer.booking_reminders', details: { ...how, bookingReminders: false } },
      { ...base, action: 'customer.marketing_consent', details: { ...how, marketingConsent: false } },
      { ...base, action: 'customer.sms_consent', details: { ...how, smsConsent: false } },
      { ...base, action: 'customer.birthday_consent', details: { ...how, birthdayConsent: false } },
      { ...base, action: 'customer.booking_reminders', details: { ...how, bookingReminders: true } },
    ])
  })

  it('nothing changed: nothing written, no audit row; the email, the date of birth and the rest untouched by any save', async () => {
    const before = await rowOf(bob)
    answered(await savePreferences(BOB, sent(allOff, BOB_SEEN)))
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
    answered(await savePreferences(BOB, sent({ ...allOff, emailNews: true }, BOB_SEEN)))
    const { marketing_consent: consent, ...rest } = await rowOf(bob)
    const { marketing_consent: was, ...restBefore } = before
    expect([was, consent, rest]).toEqual([false, true, restBefore])
  })

  it('Birthday treat on without a date of birth is refused (the press writes nothing, its other switches neither); left out, it is kept', async () => {
    const before = await rowOf(kit)
    const kitSeen = answered(await readPreferences(KIT))
    expect(refusal(await savePreferences(KIT, sent({ emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true }, kitSeen)))).toEqual({
      status: 400,
      code: 'VALIDATION',
      reason: 'no_date_of_birth',
      words: ACCOUNT_WORDS.noDateOfBirth,
      field: 'birthdayTreat',
    })
    expect([await rowOf(kit), await auditRows()]).toEqual([before, []])
    // Kit's page shows no Birthday treat (G16), so its Save leaves it out: the other switches save.
    expect(answered(await savePreferences(KIT, sent({ emailNews: true, textMessages: false, bookingReminders: true }, kitSeen)))).toEqual({
      emailNews: true,
      textMessages: false,
      birthdayTreat: null,
      bookingReminders: true,
    })
    // Bob's, left out, keeps what is held.
    const treat = answered(await savePreferences(BOB, sent({ ...allOff, birthdayTreat: true }, BOB_SEEN)))
    answered(await savePreferences(BOB, sent({ emailNews: false, textMessages: false, bookingReminders: true }, treat)))
    expect((await rowOf(bob))['birthday_marketing_consent']).toBe(true)
    expect((await auditRows()).map((row) => [row.entity_id, row.action])).toEqual([
      [kit, 'customer.marketing_consent'],
      [bob, 'customer.birthday_consent'],
    ])
  })

  it('W92e2: a page opened before a change made elsewhere never undoes it: only the switches the customer changed on it are written and audited', async () => {
    // Bob's page shows Email news, Text messages and Birthday treat off, Booking reminders on.
    const page = answered(await readPreferences(BOB))
    expect(page).toEqual(BOB_SEEN)
    // Elsewhere (another tab), Text messages turned on; and at the checkout, Email news (T2's statement).
    answered(await savePreferences(BOB, sent({ ...allOff, textMessages: true }, page)))
    await db.query('UPDATE customers SET marketing_consent = true WHERE id = $1::uuid', [bob])
    vi.setSystemTime(new Date('2026-12-05T11:00:00Z'))

    // The first page turns Booking reminders off, and Text messages on (already on): Email news goes as it showed it.
    const saved = answered(await savePreferences(BOB, sent({ emailNews: false, textMessages: true, birthdayTreat: false, bookingReminders: false }, page)))
    expect(saved).toEqual({ emailNews: true, textMessages: true, birthdayTreat: false, bookingReminders: false })
    const row = await rowOf(bob)
    expect([row['marketing_consent'], row['sms_consent_at'], row['birthday_marketing_consent'], row['booking_reminders']]).toEqual([true, '2026-12-05T10:00:00Z', false, false])
    // One row for the other tab's change, one for this press's: Booking reminders only.
    expect((await auditRows()).map((one) => [one.action, one.details])).toEqual([
      ['customer.sms_consent', { channel: 'customer', how: 'account', smsConsent: true }],
      ['customer.booking_reminders', { channel: 'customer', how: 'account', bookingReminders: false }],
    ])
  })

  it('W92e2: a Birthday treat left as the page showed it is not refused when the date of birth has gone since (staff removed it): the switch the customer changed saves', async () => {
    const page = answered(await savePreferences(BOB, sent({ ...allOff, birthdayTreat: true }, BOB_SEEN)))
    await db.query('UPDATE customers SET date_of_birth = NULL WHERE id = $1::uuid', [bob])
    const saved = answered(await savePreferences(BOB, sent({ ...page, birthdayTreat: true, emailNews: true }, page)))
    expect(saved).toEqual({ emailNews: true, textMessages: false, birthdayTreat: null, bookingReminders: true })
    expect((await rowOf(bob))['birthday_marketing_consent']).toBe(true)
    expect((await auditRows()).map((one) => one.action)).toEqual(['customer.birthday_consent', 'customer.marketing_consent'])
  })

  it('a switch must be sent as on or off, and what the page showed with them: a press without one is refused by the route', async () => {
    expect(refusal(await savePreferences(BOB, sent({ emailNews: true, textMessages: false }, BOB_SEEN)))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect(refusal(await savePreferences(BOB, { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true }))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect(await auditRows()).toEqual([])
  })
})

// Brief W92z2 (the W92z audit's N-emails 6; Wayne, 14 Dec 2026): ticking Booking reminders back ON takes back an earlier
// "Don't send me reminders" for the customer's own address (reminder_opt_outs, which a guest's reminder link writes), in
// the save's own transaction. Migration 050 gives the Worker the right to take a row off that list: before it, the save
// asks the database first and leaves the list alone, so saving Preferences never fails for it.
describe('W92z2 (N-emails 6): Booking reminders ticked back on takes back "Don’t send me reminders" for the customer’s own address', () => {
  const sent = (switches: Record<string, boolean>, seen: CustomerPreferences) => ({ ...switches, seen })
  const off = { emailNews: false, textMessages: false, birthdayTreat: false, bookingReminders: false }
  const on = { ...off, bookingReminders: true }
  const SOMEONE_ELSE = 'someone.else@example.com'
  const BOBS = 'w92e-bob@example.com'
  const optOuts = async () => (await db.query<{ email: string }>('SELECT email FROM reminder_opt_outs ORDER BY email')).map((row) => row.email)
  /** As the database's owner: the list itself, and the Worker's right to take a row off it (never what database.ts happens to give). */
  const asOwner = (sql: string) => database.pg.exec(`RESET ROLE; ${sql} SET ROLE paddock_worker;`)
  const how = { channel: 'customer', how: 'account' }
  const reminderRows = async () => (await auditRows()).filter((row) => row.action === 'customer.booking_reminders').map((row) => row.details)

  beforeEach(async () => {
    await asOwner(`TRUNCATE public.reminder_opt_outs; GRANT DELETE ON public.reminder_opt_outs TO paddock_worker; INSERT INTO public.reminder_opt_outs (email) VALUES ('${BOBS}'), ('${SOMEONE_ELSE}');`)
  })
  afterEach(async () => {
    await asOwner('TRUNCATE public.reminder_opt_outs; GRANT DELETE ON public.reminder_opt_outs TO paddock_worker;')
  })

  it('turned off, the opt-out stays; turned back on, it goes: their own address only (however the record types it), and the tick’s audit row says so', async () => {
    // The record's address as an older record may hold it: not in small letters.
    await db.query("UPDATE customers SET email = 'W92E-Bob@Example.com' WHERE id = $1::uuid", [bob])
    answered(await savePreferences(BOB, sent(off, BOB_SEEN)))
    expect(await optOuts()).toEqual([SOMEONE_ELSE, BOBS])
    const saved = answered(await savePreferences(BOB, sent(on, off)))
    expect(saved.bookingReminders).toBe(true)
    expect(await optOuts()).toEqual([SOMEONE_ELSE])
    expect(await reminderRows()).toEqual([
      { ...how, bookingReminders: false },
      { ...how, bookingReminders: true, optOutCleared: true },
    ])
  })

  it('with nothing to take back, the tick’s row is as it always was; another switch saved alone leaves the list as it is', async () => {
    await asOwner(`DELETE FROM public.reminder_opt_outs WHERE email = '${BOBS}';`)
    answered(await savePreferences(BOB, sent(off, BOB_SEEN)))
    answered(await savePreferences(BOB, sent(on, off)))
    expect(await reminderRows()).toEqual([{ ...how, bookingReminders: false }, { ...how, bookingReminders: true }])
    // Email news turned on, Booking reminders as the page showed it (on): Bob's opt-out, put back, is not this save's.
    await asOwner(`INSERT INTO public.reminder_opt_outs (email) VALUES ('${BOBS}');`)
    answered(await savePreferences(BOB, sent({ ...on, emailNews: true }, on)))
    expect(await optOuts()).toEqual([SOMEONE_ELSE, BOBS])
  })

  it('the same transaction as the tick: a save the database rolls back takes nothing off the list', async () => {
    answered(await savePreferences(BOB, sent(off, BOB_SEEN)))
    await asOwner(`CREATE FUNCTION w92z2_refuse() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RAISE EXCEPTION 'refused for the test' USING ERRCODE = '23514'; END $$;
      CREATE TRIGGER w92z2_refuse BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION w92z2_refuse();`)
    try {
      expect(refusal(await savePreferences(BOB, sent(on, off)))).toMatchObject({ status: 409, reason: 'try_again' })
    } finally {
      await asOwner('DROP TRIGGER w92z2_refuse ON audit_log; DROP FUNCTION w92z2_refuse();')
    }
    expect([(await rowOf(bob))['booking_reminders'], await optOuts()]).toEqual([false, [SOMEONE_ELSE, BOBS]])
  })

  it('before migration 050 (the Worker may not take a row off the list): the save still succeeds, the tick is on, the opt-out stays, and the row doesn’t say it was cleared', async () => {
    await asOwner('REVOKE DELETE ON public.reminder_opt_outs FROM paddock_worker;')
    answered(await savePreferences(BOB, sent(off, BOB_SEEN)))
    const saved = answered(await savePreferences(BOB, sent(on, off)))
    expect([saved.bookingReminders, (await rowOf(bob))['booking_reminders']]).toEqual([true, true])
    expect(await optOuts()).toEqual([SOMEONE_ELSE, BOBS])
    expect(await reminderRows()).toEqual([{ ...how, bookingReminders: false }, { ...how, bookingReminders: true }])
  })
})

describe("W92f (the W92e34 review's S1): a save the database rolled back is a definite refusal (`try_again`), so the page's next press has a new key", () => {
  /**
   * Postgres refusing the save's audit row with `code` (its SQLSTATE), as it raises a lock timeout, a statement timeout or
   * a refused write: the whole save rolled back. Answers what `press` ended with, and how many audit rows were tried (a
   * sequence counts them, and isn't rolled back with them); the trigger is taken off either way.
   */
  async function refusedBy<T>(code: string, words: string, press: () => Promise<T>): Promise<{ answer: T; tries: number }> {
    await database.pg.exec(`RESET ROLE;
      CREATE SEQUENCE w92f_audit_tries;
      CREATE FUNCTION w92f_refuse() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        PERFORM nextval('w92f_audit_tries');
        RAISE EXCEPTION '${words}' USING ERRCODE = '${code}';
      END $$;
      CREATE TRIGGER w92f_refuse BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION w92f_refuse();
      SET ROLE paddock_worker;`)
    try {
      const answer = await press()
      await database.pg.exec('RESET ROLE')
      const tries = (await database.pg.query<{ tries: number }>('SELECT (CASE WHEN is_called THEN last_value ELSE 0 END)::int AS tries FROM w92f_audit_tries')).rows[0]?.tries ?? 0
      return { answer, tries }
    } finally {
      await database.pg.exec('RESET ROLE; DROP TRIGGER w92f_refuse ON audit_log; DROP FUNCTION w92f_refuse(); DROP SEQUENCE w92f_audit_tries; SET ROLE paddock_worker;')
    }
  }
  /** As the page reads an answer, and whether it lets the press key go. */
  const pageReads = (answer: Answer<unknown>, schema: Parameters<typeof readAccountWrite>[2]) => {
    const read = readAccountWrite(answer.status, answer.body, schema)
    return { read, letsKeyGo: letsKeyGo(read) }
  }
  const TRY_AGAIN = { status: 409, code: 'CONFLICT', reason: 'try_again', words: 'That didn’t save. Please try again.' }
  const ROBERT = typed({ ...BOB_PAGE, firstName: 'Robert' })
  const ADDRESS = { address: { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' } }
  const EMAIL_NEWS = { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true, seen: BOB_SEEN }

  it('Save details ended by a lock timeout (55P03, as when another change holds a booking still to come past the 5-second limit; on real Postgres in account-details-postgres.test.ts): refused in the words, not run again, nothing saved; the same key is the same press, and a new key saves', async () => {
    const before = await rowOf(bob)
    const key = pressKey()
    const { answer, tries } = await refusedBy('55P03', 'canceling statement due to lock timeout', () => saveDetails(BOB, ROBERT, key))
    expect([refusal(answer), tries]).toEqual([TRY_AGAIN, 1])
    expect(customerAccountRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
    expect(pageReads(answer, customerDetailsOutputSchema)).toEqual({ read: { kind: 'refused', message: ACCOUNT_WORDS.tryAgain, reason: 'try_again', field: null }, letsKeyGo: true })
    const again = await saveDetails(BOB, ROBERT, key)
    expect([again.replayed, again.body]).toEqual([true, answer.body])
    expect(answered(await saveDetails(BOB, ROBERT)).firstName).toBe('Robert')
    expect((await auditRows()).map((row) => row.action)).toEqual(['customer.details_changed'])
  })

  it('Save address ended by a statement timeout (57014), and Preferences by a write Postgres refused (23514): each refused in the words, nothing saved, the key let go; a new key saves', async () => {
    const before = await rowOf(bob)
    const address = await refusedBy('57014', 'canceling statement due to statement timeout', () => saveAddress(BOB, ADDRESS))
    const preferences = await refusedBy('23514', 'new row violates check constraint', () => savePreferences(BOB, EMAIL_NEWS))
    expect([refusal(address.answer), refusal(preferences.answer)]).toEqual([TRY_AGAIN, TRY_AGAIN])
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
    expect([pageReads(address.answer, customerDetailsOutputSchema).letsKeyGo, pageReads(preferences.answer, customerPreferencesSchema).letsKeyGo]).toEqual([true, true])
    expect(answered(await saveAddress(BOB, ADDRESS)).address?.postcode).toBe('HX7 6AA')
    expect(answered(await savePreferences(BOB, EMAIL_NEWS)).emailNews).toBe(true)
  })

  /**
   * `db`, a save's COMMIT unanswered: the transaction that held the customer's row (account-details.ts's LOCK_SQL)
   * commits, and the press is then told DbCommitUnknownError, as client.ts says when a COMMIT never comes back.
   */
  function commitUnanswered(inner: Db): Db {
    const watching = (tx: Tx, sawTheSave: () => void): Tx =>
      new Proxy(tx, {
        get(target, property, receiver) {
          if (property !== 'query') return Reflect.get(target, property, receiver) as unknown
          return (sql: string, params?: readonly SqlParam[]) => {
            if (/FROM customers WHERE id = \$1::uuid\s+FOR NO KEY UPDATE/.test(sql)) sawTheSave()
            return target.query(sql, params)
          }
        },
      })
    return new Proxy(inner, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
        return async <R>(fn: (tx: Tx) => Promise<R>) => {
          let save = false
          const result = await target.transaction((tx) => fn(watching(tx, () => (save = true))))
          if (save) throw new DbCommitUnknownError('The database did not confirm the change. Check whether it was saved before trying again.', 'COMMIT: connection lost')
          return result
        }
      },
    })
  }

  it('a COMMIT with no answer (it may have saved) stays as it was for each of the three: no answer (INTERNAL), the key kept', async () => {
    holder.db = commitUnanswered(db)
    try {
      const answers = [
        pageReads(await saveDetails(BOB, ROBERT), customerDetailsOutputSchema),
        pageReads(await saveAddress(BOB, ADDRESS), customerDetailsOutputSchema),
        pageReads(await savePreferences(BOB, EMAIL_NEWS), customerPreferencesSchema),
      ]
      expect(answers).toEqual([0, 1, 2].map(() => ({ read: { kind: 'no_answer' }, letsKeyGo: false })))
    } finally {
      holder.db = db
    }
    // Each committed, as such a COMMIT may have.
    expect((await auditRows()).map((row) => row.action)).toEqual(['customer.details_changed', 'customer.details_changed', 'customer.marketing_consent'])
  })
})

describe('the switch `customer_details` (L-A2)', () => {
  it('off: each write refused in the website\'s words before its key is claimed (the same press works once it is on), nothing written; the reads still answer', async () => {
    vi.stubEnv('ORDER_SWITCH', 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,membership_changes,payment_date_changes,card_moves,lapse_sweep,card_expiry_fill')
    const before = await rowOf(bob)
    const keys = { details: pressKey(), address: pressKey(), preferences: pressKey() }
    const writes: (() => Promise<Answer<unknown>>)[] = [
      () => saveDetails(BOB, typed({ firstName: 'Rob', lastName: 'Test', phone: '' }), keys.details),
      () => saveAddress(BOB, { address: { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' } }, keys.address),
      () => savePreferences(BOB, { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true, seen: BOB_SEEN }, keys.preferences),
    ]
    for (const press of writes) {
      const answer = await press()
      expect(refusal(answer)).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: ACCOUNT_WORDS.switchedOff })
      expect(customerAccountRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
      expect(answer.body.error?.details?.['kinds']).toEqual(['customer_details'])
    }
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
    expect(await db.query('SELECT key FROM api_idempotency')).toEqual([])
    expect(answered(await readDetails(BOB)).firstName).toBe('Bob')
    expect(answered(await readPreferences(BOB)).emailNews).toBe(false)

    vi.stubEnv('ORDER_SWITCH', 'customer_details')
    for (const press of writes) answered(await press())
    expect((await auditRows()).map((row) => row.action)).toEqual(['customer.details_changed', 'customer.details_changed', 'customer.marketing_consent'])
  })

  it('unset is off', async () => {
    vi.stubEnv('ORDER_SWITCH', '')
    expect(refusal(await saveDetails(BOB, typed({ firstName: 'Rob', lastName: 'Test', phone: '' })))).toMatchObject({ status: 501, reason: 'switched_off' })
  })
})

describe("the website's reading of these answers (lib/account/writes.ts)", () => {
  it('reads each as its pages show it: a save, a field refusal under its field, a press the route refuses, no login, the switch off', async () => {
    const read = (answer: Answer<unknown>, schema: Parameters<typeof readAccountWrite>[2]) => readAccountWrite(answer.status, answer.body, schema)
    expect(read(await saveDetails(BOB, typed({ firstName: 'Rob', lastName: 'Test', phone: '07700 900123' })), customerDetailsOutputSchema)).toMatchObject({ kind: 'done', answer: { firstName: 'Rob', email: 'w92e-bob@example.com' } })
    expect(read(await saveDetails(BOB, typed({ firstName: '', lastName: 'Test', phone: '' })), customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Enter a first name.', reason: 'required', field: 'firstName' })
    const postcode = await saveAddress(BOB, { address: { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: '12345' } })
    expect(read(postcode, customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Enter a UK postcode.', reason: 'invalid', field: 'address.postcode' })
    expect(read(await saveDetails(BOB, { ...typed({ firstName: 'Bob', lastName: 'Test', phone: '' }), email: 'new@example.com' }), customerDetailsOutputSchema)).toMatchObject({ kind: 'refused', message: ROUTE_DETAILS_WORDS, reason: 'details_needed' })
    expect(read(await call(detailsRoute, 'POST', 'details', null, typed({ firstName: 'Nobody', lastName: 'Here', phone: '' })), customerDetailsOutputSchema)).toEqual({ kind: 'signed_out' })
    vi.stubEnv('ORDER_SWITCH', '')
    const off = await savePreferences(BOB, { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true, seen: BOB_SEEN })
    expect(read(off, customerPreferencesSchema)).toEqual({ kind: 'refused', message: ACCOUNT_WORDS.switchedOff, reason: 'switched_off', field: null })
  })
})

describe('the words', () => {
  it('are exactly these', () => {
    expect(ACCOUNT_WORDS.switchedOff).toBe('Sorry, we can’t make this change online right now. Please try again later.')
    expect(ACCOUNT_WORDS.noDateOfBirth).toBe('We need your date of birth for a birthday treat. Get in touch and we’ll add it for you.')
    expect(ACCOUNT_WORDS.tryAgain).toBe('That didn’t save. Please try again.')
  })
})
