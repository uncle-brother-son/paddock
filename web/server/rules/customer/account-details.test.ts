import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addressRoute } from '@/app/api/v1/customer/address/route'
import { GET as detailsReadRoute, POST as detailsRoute } from '@/app/api/v1/customer/details/route'
import { GET as preferencesReadRoute, POST as preferencesRoute } from '@/app/api/v1/customer/preferences/route'
import { customerAccountRefusalSchema, customerDetailsOutputSchema, customerPreferencesSchema, type CustomerDetailsOutput, type CustomerPreferences } from '@/contracts'
import { readAccountWrite } from '@/lib/account/writes'
import type { Db } from '@/server/db'
import { ROUTE_DETAILS_WORDS } from '@/server/rules/orders/website-words'
import { fixtures, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { ACCOUNT_WORDS } from './account-words'

// Brief W92e (the W92 account plan, 5.2 "W92e" checks; lead calls L-A1, L-A2): the account's Personal info and
// Preferences through their routes, as the website calls them, on the live schema (043 included). Own only (the token's
// customer, never another's); every refusal in the website's words with nothing written; each consent on and off with
// its own audit row (`how: 'account'`); the email and the date of birth never touched; one audit row naming what changed,
// never its values; nothing written when nothing changed; a press sent again is the one press; the switch
// (`customer_details`) off refuses each write before its key is claimed, and the reads still answer. The login's token is
// stood in for as its auth user id. The clock is vitest's fake Date, which PGlite's now() follows.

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
    const saved = answered(await saveDetails(BOB, { firstName: '  Robert ', lastName: 'Test', phone: ' 07700 900999 ' }))
    expect(customerDetailsOutputSchema.safeParse(saved).success).toBe(true)
    expect([saved.firstName, saved.lastName, saved.phone, saved.email, saved.dateOfBirth]).toEqual(['Robert', 'Test', '07700 900999', 'w92e-bob@example.com', BIRTHDAY])
    // The saved card with its expiry, as Personal info shows it.
    expect(saved.savedCard).toEqual({ brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 })
    expect(await rowOf(bob)).toEqual({ ...before, first_name: 'Robert', phone: '07700 900999' })
    const audit = await auditRows()
    expect(audit).toEqual([
      { action: 'customer.details_changed', actor_type: 'customer', actor_id: bob, entity_type: 'customer', entity_id: bob, details: { channel: 'customer', how: 'account', changed: ['first_name', 'phone'] } },
    ])
    expect(JSON.stringify(audit)).not.toMatch(/Robert|900999|900123|Bob/)
  })

  it('a blank mobile is none; the same details again write nothing (no audit row)', async () => {
    answered(await saveDetails(BOB, { firstName: 'Bob', lastName: 'Test', phone: '   ' }))
    expect((await rowOf(bob))['phone']).toBeNull()
    expect((await readDetails(BOB)).body.data?.phone).toBeNull()
    const before = await rowOf(bob)
    answered(await saveDetails(BOB, { firstName: 'Bob ', lastName: ' Test', phone: '' }))
    expect(await rowOf(bob)).toEqual(before)
    expect((await auditRows()).map((row) => row.details['changed'])).toEqual([['phone']])
  })

  it('refused in the checkout\'s words, naming the field, with nothing written: no first name, no last name', async () => {
    const before = await rowOf(bob)
    expect(refusal(await saveDetails(BOB, { firstName: ' ', lastName: 'Test', phone: '' }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a first name.', field: 'firstName' })
    expect(refusal(await saveDetails(BOB, { firstName: 'Bob', lastName: '', phone: '' }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'required', words: 'Enter a last name.', field: 'lastName' })
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it('never the email or the date of birth: a press naming either (or anything else) is refused by the route, in the website\'s words, and nothing is written', async () => {
    const before = await rowOf(bob)
    for (const extra of [{ email: 'new@example.com' }, { dateOfBirth: '2000-01-01' }, { storeCredit: '99.00' }]) {
      const answer = await saveDetails(BOB, { firstName: 'Bob', lastName: 'Test', phone: '', ...extra })
      expect(refusal(answer), JSON.stringify(extra)).toMatchObject({ status: 400, code: 'VALIDATION', reason: 'details_needed', words: ROUTE_DETAILS_WORDS })
    }
    // Too long for the column's sense (as the checkout's limits): refused the same way.
    expect(refusal(await saveDetails(BOB, { firstName: 'B'.repeat(101), lastName: 'Test', phone: '' }))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
  })

  it("own only: the token's customer is the one changed (Kit's press changes Kit, never Bob); no token, no change", async () => {
    const bobBefore = await rowOf(bob)
    answered(await saveDetails(KIT, { firstName: 'Kitty', lastName: 'Other', phone: '07700 900456' }))
    expect(await rowOf(bob)).toEqual(bobBefore)
    expect((await rowOf(kit))['first_name']).toBe('Kitty')
    expect((await call(detailsRoute, 'POST', 'details', null, { firstName: 'Nobody', lastName: 'Here', phone: '' })).status).toBe(401)
    expect((await auditRows()).map((row) => row.entity_id)).toEqual([kit])
  })

  it('the same press sent again (its answer lost) is the one press: the same answer, one audit row', async () => {
    const key = pressKey()
    const first = await saveDetails(BOB, { firstName: 'Rob', lastName: 'Test', phone: '07700 900123' }, key)
    const again = await saveDetails(BOB, { firstName: 'Rob', lastName: 'Test', phone: '07700 900123' }, key)
    expect([again.replayed, again.body]).toEqual([true, first.body])
    expect(await auditRows()).toHaveLength(1)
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

  it('the read answers as the Dashboard says; Birthday treat is null without a date of birth (G16)', async () => {
    expect(customerPreferencesSchema.safeParse(answered(await readPreferences(BOB))).success).toBe(true)
    expect(answered(await readPreferences(BOB))).toEqual({ emailNews: false, textMessages: false, birthdayTreat: false, bookingReminders: true })
    expect(answered(await readPreferences(KIT))).toEqual({ emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true })
  })

  it('each consent on and then off, each with its own audit row (`how: account`); Text messages on keeps a consent time, off clears it', async () => {
    const on = answered(await savePreferences(BOB, { emailNews: true, textMessages: true, birthdayTreat: true, bookingReminders: false }))
    expect(on).toEqual({ emailNews: true, textMessages: true, birthdayTreat: true, bookingReminders: false })
    const consented = await rowOf(bob)
    expect([consented['marketing_consent'], consented['sms_consent_at'], consented['birthday_marketing_consent'], consented['booking_reminders']]).toEqual([true, '2026-12-05T10:00:00Z', true, false])

    // An hour later, Text messages saved on again (another switch changed): the consent time it has is kept.
    vi.setSystemTime(new Date('2026-12-05T11:00:00Z'))
    answered(await savePreferences(BOB, { emailNews: false, textMessages: true, birthdayTreat: true, bookingReminders: false }))
    expect((await rowOf(bob))['sms_consent_at']).toBe('2026-12-05T10:00:00Z')

    const off = answered(await savePreferences(BOB, allOff))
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
    answered(await savePreferences(BOB, allOff))
    expect([await rowOf(bob), await auditRows()]).toEqual([before, []])
    answered(await savePreferences(BOB, { ...allOff, emailNews: true }))
    const { marketing_consent: consent, ...rest } = await rowOf(bob)
    const { marketing_consent: was, ...restBefore } = before
    expect([was, consent, rest]).toEqual([false, true, restBefore])
  })

  it('Birthday treat on without a date of birth is refused (the press writes nothing, its other switches neither); left out, it is kept', async () => {
    const before = await rowOf(kit)
    expect(refusal(await savePreferences(KIT, { emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true }))).toEqual({
      status: 400,
      code: 'VALIDATION',
      reason: 'no_date_of_birth',
      words: ACCOUNT_WORDS.noDateOfBirth,
      field: 'birthdayTreat',
    })
    expect([await rowOf(kit), await auditRows()]).toEqual([before, []])
    // Kit's page shows no Birthday treat (G16), so its Save leaves it out: the other switches save.
    expect(answered(await savePreferences(KIT, { emailNews: true, textMessages: false, bookingReminders: true }))).toEqual({ emailNews: true, textMessages: false, birthdayTreat: null, bookingReminders: true })
    // Bob's, left out, keeps what is held.
    answered(await savePreferences(BOB, { ...allOff, birthdayTreat: true }))
    answered(await savePreferences(BOB, { emailNews: false, textMessages: false, bookingReminders: true }))
    expect((await rowOf(bob))['birthday_marketing_consent']).toBe(true)
    expect((await auditRows()).map((row) => [row.entity_id, row.action])).toEqual([
      [kit, 'customer.marketing_consent'],
      [bob, 'customer.birthday_consent'],
    ])
  })

  it('a switch must be sent as on or off: a press without one is refused by the route', async () => {
    expect(refusal(await savePreferences(BOB, { emailNews: true, textMessages: false }))).toMatchObject({ status: 400, reason: 'details_needed' })
    expect(await auditRows()).toEqual([])
  })
})

describe('the switch `customer_details` (L-A2)', () => {
  it('off: each write refused in the website\'s words before its key is claimed (the same press works once it is on), nothing written; the reads still answer', async () => {
    vi.stubEnv('ORDER_SWITCH', 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,membership_changes,payment_date_changes,card_moves,lapse_sweep,card_expiry_fill')
    const before = await rowOf(bob)
    const keys = { details: pressKey(), address: pressKey(), preferences: pressKey() }
    const writes: (() => Promise<Answer<unknown>>)[] = [
      () => saveDetails(BOB, { firstName: 'Rob', lastName: 'Test', phone: '' }, keys.details),
      () => saveAddress(BOB, { address: { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' } }, keys.address),
      () => savePreferences(BOB, { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true }, keys.preferences),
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
    expect(refusal(await saveDetails(BOB, { firstName: 'Rob', lastName: 'Test', phone: '' }))).toMatchObject({ status: 501, reason: 'switched_off' })
  })
})

describe("the website's reading of these answers (lib/account/writes.ts)", () => {
  it('reads each as its pages show it: a save, a field refusal under its field, a press the route refuses, no login, the switch off', async () => {
    const read = (answer: Answer<unknown>, schema: Parameters<typeof readAccountWrite>[2]) => readAccountWrite(answer.status, answer.body, schema)
    expect(read(await saveDetails(BOB, { firstName: 'Rob', lastName: 'Test', phone: '07700 900123' }), customerDetailsOutputSchema)).toMatchObject({ kind: 'done', answer: { firstName: 'Rob', email: 'w92e-bob@example.com' } })
    expect(read(await saveDetails(BOB, { firstName: '', lastName: 'Test', phone: '' }), customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Enter a first name.', reason: 'required', field: 'firstName' })
    const postcode = await saveAddress(BOB, { address: { line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: '12345' } })
    expect(read(postcode, customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Enter a UK postcode.', reason: 'invalid', field: 'address.postcode' })
    expect(read(await saveDetails(BOB, { firstName: 'Bob', lastName: 'Test', phone: '', email: 'new@example.com' }), customerDetailsOutputSchema)).toMatchObject({ kind: 'refused', message: ROUTE_DETAILS_WORDS, reason: 'details_needed' })
    expect(read(await call(detailsRoute, 'POST', 'details', null, { firstName: 'Nobody', lastName: 'Here', phone: '' }), customerDetailsOutputSchema)).toEqual({ kind: 'signed_out' })
    vi.stubEnv('ORDER_SWITCH', '')
    const off = await savePreferences(BOB, { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true })
    expect(read(off, customerPreferencesSchema)).toEqual({ kind: 'refused', message: ACCOUNT_WORDS.switchedOff, reason: 'switched_off', field: null })
  })
})

describe('the words', () => {
  it('are exactly these', () => {
    expect(ACCOUNT_WORDS.switchedOff).toBe("Sorry, we can't make this change online right now. Please try again later.")
    expect(ACCOUNT_WORDS.noDateOfBirth).toBe("We need your date of birth for a birthday treat. Get in touch and we'll add it for you.")
  })
})
