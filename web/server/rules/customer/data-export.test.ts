import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as stateRoute, POST as askRoute } from '@/app/api/v1/customer/export/route'
import { accountExportSchema, accountExportStateSchema, type AccountExport, type AccountExportState } from '@/contracts'
import { DbCommitUnknownError, DbTimeoutError, type Db } from '@/server/db'
import { resendSender } from '@/server/email/resend'
import { dataExportKey } from '@/server/rules/email/close-emails'
import { DATA_FILES, type ComposedEmail } from '@/server/rules/email/compose'
import { drainOutbox } from '@/server/rules/email/drain'
import type { OutboxFilter } from '@/server/rules/email/outbox'
import {
  call,
  CANDLE,
  cash,
  closeAs,
  closeScene,
  composed,
  desk,
  EMAIL_CONFIG,
  emailOf,
  everyRow,
  later,
  linesOf,
  membershipOver,
  MO,
  NOBODY,
  PLACE,
  refusalOf,
  SAM,
  SEAT,
  sessionOver,
  type Prepare,
  type Press,
} from '@/server/rules/testing/close-account'
import { insert } from '@/server/rules/testing/database'
import { ID, mo, PROMO, sam, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { ACCOUNT_CLOSE_WORDS as WORDS, DATA_FILE_WORDS as FILE } from './close-words'
import { dataHeldOn, type HeldData } from './data-export'
import { mendEmailAtSignIn, syncCustomerEmail } from './email-change'

// Briefs W92o (WQ244; Q-A8) and W92o2 (WQ254): Download my data, through GET and POST /api/v1/customer/export on the
// replay's live schema (migration 047 in it):
//  - the ask: one copy an hour, to the account's own address and nowhere else, once for one press, behind its switch and
//    the limiter;
//  - none for seven days after that address changed, on Personal info or mended at a sign-in (WQ254);
//  - what is in it, whole and by value: everything the club holds about them, with no staff note, no id of ours, Stripe's
//    or Sanity's, no gift card's code, no guest's name, and nothing of another customer's;
//  - the two files: one that opens with no connection and can't be written into by anything a customer typed, and the same
//    in JSON; the row in the outbox never has the data, and nothing is sent to an address that isn't theirs any more.
// Two asks at once are close-postgres.test.ts's, on real Postgres. Who Mo and Sam are: testing/close-account.ts.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
const limiter = vi.hoisted(() => ({ counted: [] as string[], full: new Set<string>() }))
vi.mock('@/server/http/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/http/rate-limit')>()),
  checkoutAllowed: async (_request: Request, what: string) => {
    limiter.counted.push(what)
    return !limiter.full.has(what)
  },
}))
const sends = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: Db, filter: OutboxFilter) => {
    sends.asked.push('keys' in filter ? [...filter.keys] : [`not a list of keys: ${JSON.stringify(filter)}`])
    return null
  },
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
beforeEach(() => {
  holder.db = db
  sends.asked.length = 0
  limiter.counted.length = 0
  limiter.full.clear()
})
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

const ask = (press: Press = {}, body: unknown = {}) => call<AccountExportState>(askRoute, 'POST', 'export', body, { key: crypto.randomUUID(), switchOn: 'customer_close', ...press })
const look = (press: Press = {}) => call<AccountExport>(stateRoute, 'GET', 'export', undefined, { switchOn: 'customer_close', ...press })
async function state(as: string = MO): Promise<AccountExport> {
  const answer = await look({ as })
  expect(answer.status).toBe(200)
  return accountExportSchema.parse(answer.body.data)
}
type Owed = { key: string; kind: string; subject_id: string; order_id: string | null; recipient: string; details: unknown }
const owed = () => db.query<Owed>("SELECT key, kind, subject_id::text AS subject_id, order_id::text AS order_id, recipient, details FROM email_outbox WHERE kind = 'data_export' ORDER BY created_at, key")
const pressesKept = async () => (await db.query<{ key: string }>('SELECT key FROM api_idempotency ORDER BY key')).map((row) => row.key)
const minutesAfter = (from: string, to: string | null) => (Date.parse(to ?? '') - Date.parse(from)) / 60_000

// --- Asking for it

describe('asking for a copy', () => {
  it('one email owed, to the account’s own address, with none of the data in its row; the page says when another can be asked for', () =>
    scene(async () => {
      expect(await state()).toEqual({ email: 'mo@example.com', latest: null, againAt: null, waitUntil: null })
      const key = crypto.randomUUID()
      const before = await everyRow(db)
      const answer = await ask({ key })
      expect(answer.status).toBe(200)
      const asked = accountExportStateSchema.parse(answer.body.data)
      expect(asked).toEqual({ latest: { askedAt: expect.stringMatching(/^2026-11-10T09:00:0\d\+00:00$/), sent: false }, againAt: expect.any(String), waitUntil: null })
      expect(minutesAfter(asked.latest?.askedAt ?? '', asked.againAt)).toBe(60)
      expect(await owed()).toEqual([{ key: dataExportKey(ID.member, key), kind: 'data_export', subject_id: ID.member, order_id: null, recipient: 'mo@example.com', details: {} }])
      expect(sends.asked).toEqual([[dataExportKey(ID.member, key)]])
      // Nothing else was written.
      const after = await everyRow(db)
      expect({ ...after, email_outbox: [] }).toEqual({ ...before, email_outbox: [] })
      expect(await state()).toEqual({ email: 'mo@example.com', ...asked })
      await db.query('UPDATE email_outbox SET sent_at = now()')
      expect(await state()).toEqual({ email: 'mo@example.com', latest: { askedAt: asked.latest?.askedAt, sent: true }, againAt: asked.againAt, waitUntil: null })
    }))

  it('the same press sent again after no answer sends no second copy', () =>
    scene(async () => {
      const key = crypto.randomUUID()
      const first = await ask({ key })
      const second = await ask({ key })
      expect([second.status, second.replayed, second.body.data]).toEqual([200, true, first.body.data])
      expect(await owed()).toHaveLength(1)
      expect(sends.asked).toHaveLength(1)
    }))

  it('another inside the hour is refused, with when it can be asked for; after it, it is sent', () =>
    scene(async () => {
      const first = accountExportStateSchema.parse((await ask()).body.data)
      later(59 * 60)
      expect(refusalOf(await ask())).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_soon', words: WORDS.exportTooSoon, againAt: first.againAt })
      expect(await owed()).toHaveLength(1)
      later(60)
      expect(await state()).toMatchObject({ latest: { askedAt: first.latest?.askedAt }, againAt: null })
      expect((await ask()).status).toBe(200)
      expect(await owed()).toHaveLength(2)
    }))

  it.each([
    ['couldn’t be sent', "given_up_at = now(), attempts = 6, last_error = 'x'"],
    ['was ended with nothing sent', "skipped_reason = 'address_changed'"],
  ])('one that %s never makes them wait', (_what, ended) =>
    scene(async () => {
      await ask()
      // eslint-disable-next-line no-restricted-syntax -- test data only: each `ended` is a literal written above
      await db.query(`UPDATE email_outbox SET ${ended}`)
      expect(await state()).toMatchObject({ latest: null, againAt: null })
      expect((await ask()).status).toBe(200)
    })
  )

  it('Sam asking never makes Mo wait', () =>
    scene(async () => {
      expect((await ask({ as: SAM })).status).toBe(200)
      expect(await state()).toMatchObject({ latest: null, againAt: null })
      expect((await ask()).status).toBe(200)
      expect((await owed()).map((row) => [row.subject_id, row.recipient])).toEqual([
        [ID.customer, 'sam@example.com'],
        [ID.member, 'mo@example.com'],
      ])
    }))

  it('nothing the press sends can choose whose it is or where it goes', () =>
    scene(async () => {
      for (const body of [{ email: 'else@example.com' }, { customerId: ID.customer }, { to: 'else@example.com' }]) {
        expect(await ask({}, body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION' } } })
      }
      expect(await owed()).toEqual([])
    }))

  it('only a signed-in customer of the club; one whose account has closed has none', () =>
    scene(async () => {
      for (const [as, status, code] of [[null, 401, 'UNAUTHORISED'], [NOBODY, 403, 'CUSTOMER_NOT_LINKED']] as const) {
        expect(await ask({ as })).toMatchObject({ status, body: { error: { code } } })
        expect(await look({ as })).toMatchObject({ status, body: { error: { code } } })
      }
      expect(await ask({ key: null })).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION' } } })
      await closeAs(db)
      expect(await ask()).toMatchObject({ status: 403, body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
      expect(await owed()).toEqual([])
    }, membershipOver))

  it('off while `customer_close` is, in the customer’s words, before the key is claimed', () =>
    scene(async () => {
      for (const answer of [await ask({ switchOn: 'membership_changes' }), await look({ switchOn: '' })]) {
        expect(refusalOf(answer)).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff, kinds: ['customer_close'] })
      }
      expect([await owed(), await pressesKept(), limiter.counted]).toEqual([[], [], []])
    }))

  it('past the limiter, refused before the key is claimed, so the same press can be made again', () =>
    scene(async () => {
      limiter.full.add('data_export')
      const key = crypto.randomUUID()
      expect(refusalOf(await ask({ key }))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries })
      expect([limiter.counted, await pressesKept(), await owed()]).toEqual([['data_export'], [], []])
      limiter.full.clear()
      expect((await ask({ key })).status).toBe(200)
      // The page's read isn't counted.
      await state()
      expect(limiter.counted).toEqual(['data_export', 'data_export'])
    }))

  it('a fault in the press: refused with nothing owed; with no clear answer from the database, never said to be refused', () =>
    scene(async () => {
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: 'true' }, async () => {
        expect(refusalOf(await ask())).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      })
      expect(await owed()).toEqual([])
      // The press's own transactions, tried once more after a deadlock: the route's, for the press key, is after them.
      const ended = (error: () => Error, tries: number): Db => {
        let left = tries
        return new Proxy(db, { get: (target, property, receiver) => (property === 'transaction' && left-- > 0 ? async () => Promise.reject(error()) : (Reflect.get(target, property, receiver) as unknown)) })
      }
      holder.db = ended(() => new DbTimeoutError('deadlock', '40P01'), 2)
      expect(refusalOf(await ask())).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      holder.db = ended(() => new DbCommitUnknownError('no answer'), 1)
      const key = crypto.randomUUID()
      expect(await ask({ key })).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL' } } })
      holder.db = db
      expect(await owed()).toEqual([])
      // The same press again finds out: nothing had been written, so it is asked for now.
      expect((await ask({ key })).status).toBe(200)
      expect(await owed()).toHaveLength(1)
    }))
})

describe('seven days after a change of the account’s email (WQ254)', () => {
  const NEW = 'mo.new@example.com'
  const login = { authUserId: MO, email: NEW }
  const onPersonalInfo: Prepare = async (on, stripe) =>
    void (await syncCustomerEmail(on, { customerId: ID.member, login, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }))
  const atASignIn: Prepare = async (on) => void (await mendEmailAtSignIn(on, { id: ID.member, email: 'mo@example.com' }, login, crypto.randomUUID()))
  const refused = { status: 409, code: 'CONFLICT', reason: 'email_changed', words: WORDS.emailChanged('2026-11-17') }

  it.each<[string, Prepare]>([
    ['changed on Personal info', onPersonalInfo],
    ['mended at a sign-in (L-A16: the change had got no further than the sign-in)', atASignIn],
  ])('%s: no copy until the seventh day, which the page gives; then one, to the new address', (_what, changes) =>
    scene(async ({ stripe }) => {
      await changes(db, stripe)
      expect(await state()).toEqual({ email: NEW, latest: null, againAt: null, waitUntil: '2026-11-17' })
      const before = await everyRow(db)
      expect(refusalOf(await ask())).toEqual(refused)
      expect([await everyRow(db), sends.asked]).toEqual([before, []])
      // Each call is a second after this: one on the sixth day, the rest on the seventh.
      vi.setSystemTime(new Date('2026-11-16T23:59:58Z'))
      expect(refusalOf(await ask())).toEqual(refused)
      expect(await state()).toMatchObject({ email: NEW, waitUntil: null })
      expect((await ask()).status).toBe(200)
      expect((await owed()).map((row) => row.recipient)).toEqual([NEW])
    })
  )

  it('said before the hour since the last one, which went to the address before', () =>
    scene(async ({ stripe }) => {
      const first = accountExportStateSchema.parse((await ask()).body.data)
      later(60)
      await onPersonalInfo(db, stripe)
      expect(refusalOf(await ask())).toEqual(refused)
      expect(await state()).toEqual({ email: NEW, latest: first.latest, againAt: first.againAt, waitUntil: '2026-11-17' })
      expect((await owed()).map((row) => row.recipient)).toEqual(['mo@example.com'])
    }))
})

// --- What is in it

const GAIL = { name: 'Gail Guest', email: 'gail@example.com', dateOfBirth: '1991-02-03' }
const HAL = { name: 'Hal Helper', email: 'hal@example.com', dateOfBirth: '1992-03-04' }
const NOTE = 'STAFF NOTE'

/** Everything the club can hold about Mo, and a second history for Sam, with a staff note wherever staff can write one. */
async function twoHistories(context: ScenarioContext): Promise<void> {
  const place = async (customerId: string, params: Record<string, unknown>): Promise<{ orderId: string; bookingId?: string }> => {
    const placed = (await context.call('createOrder', { customerId, ...params })) as { orderId?: string; bookingId?: string }
    if (!placed.orderId) throw new Error(`The desk's order was refused: ${JSON.stringify(placed)}`)
    return { ...placed, orderId: placed.orderId }
  }
  const addon = (addonId: string, unitPrice: number) => ({ addonId, quantity: 1, unitPrice, redemptionSource: 'paid', systemUnitPrice: unitPrice })
  const seat = (sessionId: string, guests: unknown[], addons: unknown[]) => ({ booking: { sessionId, guests, redemptionSource: 'paid', guestsOver18Confirmed: true, addons } })
  const evening = (guests: readonly object[]) => ({ event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: guests.map((guest, index) => (index === 0 ? { ...guest, isAccountHolder: true } : guest)) } })
  const address = (name: string, line1: string, line2: string | undefined, city: string, postcode: string) => ({ name, line1, ...(line2 ? { line2 } : {}), city, postcode, country: 'United Kingdom' })

  // Mo: a phone, an address, every consent; a session that has been (with Gail, and a towel), one cancelled, an event with
  // Gail, a posted order with a promo code, a gift card for Gail, a pass used up, and store credit.
  await db.query(
    "UPDATE customers SET created_at = '2026-01-05T10:00:00Z', phone = '07700 900123', address_line1 = '1 Mill Lane', address_line2 = 'Top floor', city = 'Hebden Bridge', postcode = 'HX7 1AA', saved_card_exp_month = 4, saved_card_exp_year = 2028, marketing_consent = true, birthday_marketing_consent = true, sms_consent_at = '2026-06-01T09:30:00Z', waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-01-10T09:00:00Z', store_credit_balance = 7.50 WHERE id = $1",
    [ID.member]
  )
  const cancelled = await place(ID.member, { ...seat(ID.session, [mo], []), payment: cash(20) })
  await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2 WHERE id = $1", [cancelled.bookingId ?? null, `${NOTE}: why it was cancelled`])
  await insert(db, 'sessions', { id: '33000000-0000-4000-8000-00000000f4b1', service_type_id: ID.serviceType, start_time: '2026-11-11 10:00:00+00', end_time: '2026-11-11 11:30:00+00', type: 'public', capacity: 10, band_id: ID.band })
  const been = await place(ID.member, { ...seat('33000000-0000-4000-8000-00000000f4b1', [mo, GAIL], [addon(ID.addon, 5)]), payment: cash(45) })
  await sessionOver(db, been.bookingId)
  await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-11-09T18:15:00Z', waiver_method = 'email_link' WHERE booking_id = $1", [been.bookingId ?? null])
  await place(ID.member, { ...evening([mo, GAIL]), payment: cash(60) })
  await db.query("UPDATE event_attendees SET waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-11-09T18:20:00Z', event_waiver_accepted = true, event_waiver_version = 'moon-1', event_waiver_accepted_at = '2026-11-09T18:21:00Z'")
  await place(ID.member, { products: [CANDLE], shippingAddress: address('Mo Member', '1 Mill Lane', 'Top floor', 'Hebden Bridge', 'HX7 1AA'), postageMethod: 'standard', promoCode: PROMO.percent, payment: cash(22.95) })
  const giftCard = await insert(db, 'gift_cards', { code: 'W92OGAIL7788', type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2027-11-10', purchaser_id: ID.member, recipient_name: GAIL.name, recipient_email: GAIL.email, gift_message: 'Happy birthday' })
  const online = await insert(db, 'orders', {
    customer_id: ID.member, order_total: '25.00', payment_status: 'paid', payment_method: 'card', order_source: 'online', stripe_payment_intent_id: 'pi_w92o_gift',
    reader_payment: { card: { brand: 'visa', last4: '4444', wallet: 'apple_pay', fingerprint: 'W92OFINGERPRINT' }, payment_intent: 'pi_w92o_gift', customer: 'cus_member', save_if_none: { phone: '07700 900999' } },
  })
  await insert(db, 'order_line_items', { order_id: online, item_type: 'gift_card', gift_card_id: giftCard, quantity: 1, unit_price: '25.00', line_total: '25.00' })
  await insert(db, 'customer_session_passes', { customer_id: ID.member, pass_type_id: ID.passType, purchase_date: '2026-02-01', sessions_remaining: 0, expiry_date: '2027-02-01' })
  await insert(db, 'store_credit_transactions', { customer_id: ID.member, amount: '12.50', balance_after: '12.50', reason: 'manual_adjustment', staff_id: ID.staff, created_at: '2026-10-01T09:00:00Z' })
  await insert(db, 'store_credit_transactions', { customer_id: ID.member, amount: '-5.00', balance_after: '7.50', reason: 'redemption', order_id: been.orderId, created_at: '2026-10-02T09:00:00Z' })
  await insert(db, 'membership_credit_adjustments', { membership_id: ID.membership, credit_type: 'session', amount: 1, reason: NOTE, staff_id: ID.staff })
  // An order nobody paid for (WQ103): never bought, so never in it.
  const unpaid = await place(ID.member, { products: [{ ...CANDLE, quantity: 2 }], shippingAddress: address('Mo Member', 'Unpaid Road', undefined, 'Leeds', 'LS1 1AA'), postageMethod: 'standard', payment: cash(44.95) })
  await db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [unpaid.orderId])

  // Sam's, every word of it Sam's own: with Hal, a robe, a mug, another promo code, another address, other waivers.
  await db.query("UPDATE customers SET phone = '07700 900456', address_line1 = '22 Station Road', city = 'Todmorden', postcode = 'OL14 5AB', sms_consent_at = NULL WHERE id = $1", [ID.customer])
  const sams = await place(ID.customer, { ...seat(ID.peakSession, [sam, HAL], [addon(ID.robe, 10)]), payment: cash(61) })
  await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_version = 'v2', waiver_accepted_at = '2026-11-08T07:05:00Z', waiver_method = 'in_person' WHERE booking_id = $1", [sams.bookingId ?? null])
  await place(ID.customer, { ...evening([sam, HAL]), payment: cash(80) })
  await db.query(
    "UPDATE event_attendees SET waiver_accepted = true, waiver_version = 'v2', waiver_accepted_at = '2026-11-08T07:06:00Z', event_waiver_accepted = true, event_waiver_version = 'moon-2', event_waiver_accepted_at = '2026-11-08T07:07:00Z' WHERE event_booking_id IN (SELECT id FROM event_bookings WHERE customer_id = $1)",
    [ID.customer]
  )
  await place(ID.customer, { products: [{ productVariantId: ID.mugVariant, quantity: 1, unitPrice: 15, systemUnitPrice: 15 }], promoCode: PROMO.fixed, payment: cash(10) })
  await insert(db, 'store_credit_transactions', { customer_id: ID.customer, amount: '30.00', balance_after: '30.00', reason: 'refund', booking_id: sams.bookingId, created_at: '2026-10-03T09:00:00Z' })

  // W103 (WQ313): messages sent with the contact form, which asks nobody to sign in: two from Mo's email, one in capitals; one from Sam's.
  for (const [email, subject, orderNumber, message, createdAt] of [
    ['mo@example.com', 'events', null, 'Is the Full Moon Sauna outside?', '2026-03-02T12:00:00Z'],
    [' Mo@Example.COM', 'gift-cards-shop', 'PAD-10004', 'My candle came broken.\n\nCan I swap it?', '2026-07-01T08:30:00Z'],
    ['sam@example.com', 'other', null, 'Where do I park the van?', '2026-03-03T12:00:00Z'],
  ] as const) {
    await insert(db, 'contact_messages', { name: 'Typed Name', email, mobile: '07700 900111', subject, order_number: orderNumber, message, created_at: createdAt })
  }

  // What staff write, everywhere they can; and the ids of other places.
  for (const [table, column] of STAFF_WRITE) {
    // eslint-disable-next-line no-restricted-syntax -- test data only: the tables and columns are the literals in STAFF_WRITE
    await db.query(`UPDATE ${table} SET ${column} = '${NOTE} on ${table}.${column}'`)
  }
  await db.query("UPDATE bookings SET stripe_payment_id = 'pi_w92o_' || left(id::text, 8)")
  await db.query("UPDATE addon_order_lines SET stripe_price_id = 'price_w92o'")
  await db.query("UPDATE events SET sanity_event_id = 'sanity-event-w92o'")
}
/** Every column staff write a note, a reason or a name of their own in, on a customer's own rows. */
const STAFF_WRITE = [
  ['bookings', 'special_requests'],
  ['bookings', 'cancel_reason'],
  ['event_bookings', 'cancel_reason'],
  ['event_attendees', 'cancel_reason'],
  ['order_line_items', 'price_override_reason'],
  ['store_credit_transactions', 'note'],
  ['membership_credit_adjustments', 'reason'],
  ['orders', 'tracking_number'],
] as const

/** One customer's two files, asked for and made as they would be sent. */
async function filesFor(who: string): Promise<{ page: string; json: string; held: HeldData; email: ComposedEmail; row: string }> {
  const key = crypto.randomUUID()
  const asked = await ask({ as: who, key })
  if (asked.status !== 200) throw new Error(`The copy was refused: ${JSON.stringify(asked.body)}`)
  const row = dataExportKey(who === MO ? ID.member : ID.customer, key)
  return { ...filesOf(await emailOf(db, row)), row }
}
function filesOf(email: ComposedEmail): { page: string; json: string; held: HeldData; email: ComposedEmail } {
  const [page, json] = email.attachments
  if (!page || !json) throw new Error('The email has no files.')
  return { page: page.content, json: json.content, held: JSON.parse(json.content) as HeldData, email }
}

/** The page's words in order: a heading, a paragraph, or a fact as "label: value". */
function wordsOf(page: string): string[] {
  const text = (html: string) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replaceAll(String.fromCodePoint(0xa0), ' ')
  const said: string[] = []
  for (const [, tag, inside] of page.matchAll(/<(h1|h2|h3|p|dt|dd)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    if (tag === 'dd') said.push(`${said.pop() ?? ''}: ${text(inside ?? '')}`)
    else said.push(tag === 'h2' ? `== ${text(inside ?? '')}` : text(inside ?? ''))
  }
  return said
}
const part = (words: string[], title: string): string[] => {
  const from = words.indexOf(`== ${title}`)
  const rest = words.slice(from + 1)
  const to = rest.findIndex((line) => line.startsWith('== '))
  return rest.slice(0, to === -1 ? undefined : to)
}

/** What the JSON says of Mo after `twoHistories`: the whole of it, every value checked against the rows by hand. */
const MOON = { name: 'Full Moon Sauna', startsAt: '2026-12-01T19:00:00+00:00' }
const booking = (more: Record<string, unknown>) => ({ name: 'Sauna', type: 'public', band: 'Core', payBy: null, ...more })
const order = (orderNumber: string, totalPaid: string, item: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
  orderNumber, placedOn: '2026-11-10', boughtAt: 'paddock', status: 'paid', items: [{ amount: null, billing: null, ...item }], totalPaid, promoCode: null, deliveredTo: null, card: null, ...more,
})
const MO_HOLDS = {
  askedAt: '2026-11-10T09:00:01+00:00',
  details: {
    firstName: 'Mo',
    lastName: 'Member',
    email: 'mo@example.com',
    phone: '07700 900123',
    dateOfBirth: '1985-05-05',
    address: { line1: '1 Mill Lane', line2: 'Top floor', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'GB' },
    savedCard: { brand: 'visa', last4: '4444', expiryMonth: 4, expiryYear: 2028 },
    accountMadeOn: '2026-01-05',
  },
  preferences: { emailNews: true, textNews: true, textNewsSince: '2026-06-01T10:30:00+01:00', birthdayTreat: true, bookingReminders: true },
  memberships: [
    {
      name: 'Core', level: 'core', billing: 'monthly', status: 'active', startedOn: '2026-01-10', endsOn: null, nextPayment: { on: '2026-12-10', amount: '40.00' },
      sessionCredits: [{ from: '2026-11-10', until: '2026-12-10', unlimited: false, given: 4, left: 4, used: [] }],
      addOnCredits: { left: 2, bonus: 0 },
      inTheHerd: true,
    },
  ],
  passes: [{ name: 'Five Sessions', level: 'all_access', boughtOn: '2026-02-01', expiresOn: '2027-02-01', sessions: 5, sessionsLeft: 0, usedUpOn: '2026-11-10', status: 'used' }],
  // £5 of the session's £45 was paid with it.
  storeCredit: {
    balance: '7.50',
    history: [
      { on: '2026-10-02', amount: '-5.00', kind: 'used', orderNumber: 'PAD-10002', booking: null, giftCardLast4: null },
      { on: '2026-10-01', amount: '12.50', kind: 'added', orderNumber: null, booking: null, giftCardLast4: null },
    ],
  },
  bookings: [
    booking({ startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', minutes: 60, people: 1, status: 'cancelled', addOns: [], paid: { money: '20.00', credits: 0 } }),
    booking({ startsAt: '2026-11-10T08:00:00+00:00', endsAt: '2026-11-10T09:30:00+00:00', minutes: 90, people: 2, status: 'past', addOns: [{ name: 'Towel', quantity: 1, price: '5.00', paidWithCredit: false }], paid: { money: '45.00', credits: 0 } }),
  ],
  events: [{ ...MOON, endsAt: '2026-12-01T21:00:00+00:00', places: 2, status: 'upcoming', paid: '60.00' }],
  orders: [
    order('PAD-10005', '25.00', { kind: 'gift_card', name: '', count: 1, amount: '25.00' }, { boughtAt: 'online', card: { brand: 'visa', last4: '4444', wallet: 'apple_pay' } }),
    order('PAD-10004', '22.95', { kind: 'product', name: 'Candle', count: 1 }, {
      status: 'preparing', promoCode: 'ALLTEN', deliveredTo: { name: 'Mo Member', line1: '1 Mill Lane', line2: 'Top floor', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'United Kingdom' },
    }),
    order('PAD-10003', '60.00', { kind: 'event', name: 'Full Moon Sauna', count: 2 }),
    order('PAD-10002', '40.00', { kind: 'booking', name: 'Sauna', count: 2 }),
    order('PAD-10001', '20.00', { kind: 'booking', name: 'Sauna', count: 1 }),
  ],
  waivers: [
    { waiver: 'club', signedFor: null, version: 'v3', signedAt: '2026-01-10T09:00:00+00:00' },
    { waiver: 'club', signedFor: { name: 'Sauna', startsAt: '2026-11-10T08:00:00+00:00' }, version: 'v3', signedAt: '2026-11-09T18:15:00+00:00' },
    { waiver: 'club', signedFor: MOON, version: 'v3', signedAt: '2026-11-09T18:20:00+00:00' },
    { waiver: 'event', signedFor: MOON, version: 'moon-1', signedAt: '2026-11-09T18:21:00+00:00' },
  ],
  contactMessages: [
    { sentAt: '2026-03-02T12:00:00+00:00', subject: 'Events', orderNumber: null, message: 'Is the Full Moon Sauna outside?' },
    { sentAt: '2026-07-01T09:30:00+01:00', subject: 'Gift cards & shop', orderNumber: 'PAD-10004', message: 'My candle came broken.\n\nCan I swap it?' },
  ],
}

/** The same as the page to read has it: each section's title after "==", then its entries and facts. */
const MO_READS = `Your data
A copy of the details, bookings and orders The Paddock Wellness Club holds for you, as of 10 November 2026.
== Your details
Name: Mo Member
Email: mo@example.com
Mobile number: 07700 900123
Date of birth: 5 May 1985
Delivery address: 1 Mill Lane, Top floor, Hebden Bridge, HX7 1AA
Saved card: Visa •••• 4444, Expires 04/28
Account made: 5 January 2026
== Your preferences
Email me news, events and offers: Yes
Text me news, events and offers: Yes, since 10:30 - Monday 1 June 2026
Send me a birthday treat: Yes
Email me a reminder the day before my booking: Yes
== Memberships
Core - Monthly
Status: Active
Member from: 10 January 2026
Next payment: £40 on 10 December 2026
Session credits: 4 of 4 left (10 November 2026 - 10 December 2026)
Add-on credits: 2 credits
Herd status: In the Herd
== Session passes
Five Sessions
Sessions: 0 of 5 left
Bought: 1 February 2026
Expires: 1 February 2027
Used up: 10 November 2026
== Store credit
Balance: £7.50
2 October 2026: −£5 - Used on order PAD-10002
1 October 2026: +£12.50 - Added by The Paddock
== Bookings
Sauna
When: 10:00 - Thursday 12 November 2026
Session: 60 min - Public - Core
People: 1
Paid: £20
Status: Cancelled
Sauna
When: 08:00 - Tuesday 10 November 2026
Session: 90 min - Public - Core
People: 2
Add-ons: Towel × 1
Paid: £45
Status: Past
== Events
Full Moon Sauna
When: 19:00 - Tuesday 1 December 2026
People: 2
Paid: £60
Status: Upcoming
== Orders
Order number: PAD-10005
Placed: Tuesday 10 November 2026 - Online
Items: Gift card £25
Total paid: £25
Card: Apple Pay
Status: Paid
Order number: PAD-10004
Placed: Tuesday 10 November 2026 - At The Paddock
Items: Candle
Promo code: ALLTEN
Total paid: £22.95
Delivered to: Mo Member, 1 Mill Lane, Top floor, Hebden Bridge, HX7 1AA, United Kingdom
Status: Preparing
Order number: PAD-10003
Placed: Tuesday 10 November 2026 - At The Paddock
Items: Full Moon Sauna (2 people)
Total paid: £60
Status: Paid
Order number: PAD-10002
Placed: Tuesday 10 November 2026 - At The Paddock
Items: Sauna (2 people)
Total paid: £40
Status: Paid
Order number: PAD-10001
Placed: Tuesday 10 November 2026 - At The Paddock
Items: Sauna (1 person)
Total paid: £20
Status: Paid
== Waivers you’ve signed
Sauna & Cold Plunge Disclaimer
Signed for: Your account
Signed: 09:00 - Saturday 10 January 2026
Version: v3
Sauna & Cold Plunge Disclaimer
Signed for: Sauna, 08:00 - Tuesday 10 November 2026
Signed: 18:15 - Monday 9 November 2026
Version: v3
Sauna & Cold Plunge Disclaimer
Signed for: Full Moon Sauna, 19:00 - Tuesday 1 December 2026
Signed: 18:20 - Monday 9 November 2026
Version: v3
Event Waiver - Full Moon Sauna
Signed for: Full Moon Sauna, 19:00 - Tuesday 1 December 2026
Signed: 18:21 - Monday 9 November 2026
Version: moon-1
== Messages you’ve sent us
Events
Sent: 12:00 - Monday 2 March 2026
Message: Is the Full Moon Sauna outside?
Gift cards & shop
Sent: 09:30 - Wednesday 1 July 2026
Order number: PAD-10004
Message: My candle came broken.

Can I swap it?
== What isn’t in this copy
The names and details of anyone you booked for: they’re counted, not named.
The codes of gift cards you’ve bought, and who they were for.
Your full card number, which we never see or keep.
Notes our team have made.
If you’d like anything else we hold about you, or something here is wrong, reply to the email this came with and we’ll help.`

describe('what is in it', () => {
  it('everything the club holds about them, and not one field more; Stripe isn’t asked', () =>
    scene(async (context) => {
      await twoHistories(context)
      const { held } = await filesFor(MO)
      expect(held).toEqual(MO_HOLDS)
      expect(context.stripe.calls).toEqual([])
    }))

  it('in words, as the account’s pages say it', () =>
    scene(async (context) => {
      await twoHistories(context)
      expect(wordsOf((await filesFor(MO)).page).join('\n')).toBe(MO_READS)
    }))

  it('no staff note, no id of ours, Stripe’s or Sanity’s, no gift card’s code or who it was for, no guest’s name, and no order nobody paid for', () =>
    scene(async (context) => {
      await twoHistories(context)
      // Every one of them is really there to be left out.
      const held = JSON.stringify(await everyRow(db))
      for (const [table, column] of STAFF_WRITE) expect(held).toContain(`${NOTE} on ${table}.${column}`)
      const leftOut: Array<[what: string, pattern: RegExp]> = [
        ['a staff note', /STAFF NOTE/],
        ['a member of staff', /\bJo\b|jo@example\.com/],
        ['an id of ours', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/],
        ['a Stripe id', /\b(?:cus|pm|pi|ch|sub|price|prod|seti|in|re)_\w|W92OFINGERPRINT/],
        ['a Sanity id', /sanity-/],
        ['a gift card’s code, or who it was for', /W92OGAIL|7788|Happy birthday/],
        ['a guest', /Gail|gail@|1991/],
        ['an unpaid order', /PAD-10006|Unpaid Road|LS1|44\.95/],
        ['a phone kept for an order that hasn’t been paid', /900999/],
        // The contact form's own name and number: anyone can type them, with anyone's email.
        ['what else was typed into the contact form', /Typed Name|900111/],
      ]
      for (const [what, pattern] of leftOut) expect(held.match(pattern) ?? `no row has ${what}`, what).not.toBe(`no row has ${what}`)
      const { page, json, email } = await filesFor(MO)
      for (const [what, pattern] of leftOut) {
        for (const [file, content] of [['the page', page], ['the JSON', json], ['the email', `${email.subject}\n${email.text}\n${email.html}`]] as const) expect(content.match(pattern)?.[0] ?? null, `${what} in ${file}`).toBeNull()
      }
    }))

  it('a session and an event an unfinished checkout holds aren’t in it, nor the waivers signed for them; paid for, they are', () =>
    scene(async (context) => {
      const orders = [(await desk(context, SEAT)).orderId, (await desk(context, PLACE)).orderId]
      await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-11-09T18:15:00Z', waiver_method = 'checkout'")
      await db.query("UPDATE event_attendees SET waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-11-09T18:20:00Z', event_waiver_accepted = true, event_waiver_version = 'moon-1', event_waiver_accepted_at = '2026-11-09T18:21:00Z'")
      const heldWhile = async (paymentStatus: 'pending' | 'paid') => {
        await db.query('UPDATE orders SET payment_status = $3 WHERE id IN ($1, $2)', [...orders, paymentStatus])
        const held = await dataHeldOn(db, ID.member, '2026-11-10T09:00:00Z')
        return { bookings: held.bookings.length, events: held.events.length, orders: held.orders.length, waivers: held.waivers.map((one) => [one.waiver, one.signedFor?.name]) }
      }
      expect(await heldWhile('pending')).toEqual({ bookings: 0, events: 0, orders: 0, waivers: [] })
      expect(await heldWhile('paid')).toEqual({ bookings: 1, events: 1, orders: 2, waivers: [['club', 'Sauna'], ['club', 'Full Moon Sauna'], ['event', 'Full Moon Sauna']] })
    }))

  it('nothing of another customer’s is in it, either way round; their own is', () =>
    scene(async (context) => {
      await twoHistories(context)
      const MOS = ['Mo', 'Member', 'mo@example.com', '07700 900123', '1 Mill Lane', 'HX7 1AA', 'Candle', 'ALLTEN', 'Towel', 'PAD-10004', '22.95', '60.00', 'v3', 'moon-1', 'My candle came broken']
      const SAMS = ['Sam', 'sam@example.com', '07700 900456', '22 Station Road', 'OL14 5AB', 'Mug', 'FIVER', 'Robe', 'PAD-10009', '30.00', '80.00', '61.00', 'v2', 'moon-2', 'Where do I park the van']
      const named = (words: string[], content: string) => words.filter((word) => new RegExp(`(?<![\\w.])${word.replace(/[.+]/g, '\\$&')}(?![\\w])`).test(content))
      for (const [who, own, others] of [[MO, MOS, SAMS], [SAM, SAMS, MOS]] as const) {
        const { json, page, email } = await filesFor(who)
        expect(named(own, json)).toEqual(own)
        expect([named(others, json), named(others, page), named(others, `${email.to}\n${email.text}`)]).toEqual([[], [], []])
      }
    }))

  it('someone who has only just made an account: each part says it is empty', () =>
    scene(
      async () => {
        const { held, page } = await filesFor(SAM)
        expect(held).toMatchObject({
          details: { phone: null, address: null, savedCard: null, dateOfBirth: null },
          preferences: { emailNews: false, textNews: false, textNewsSince: null, birthdayTreat: false, bookingReminders: true },
          memberships: [], passes: [], storeCredit: { balance: '0.00', history: [] }, bookings: [], events: [], orders: [], waivers: [], contactMessages: [],
        })
        const words = wordsOf(page)
        expect([FILE.memberships, 'Session passes', FILE.bookings, FILE.events, 'Orders', FILE.waivers, FILE.contactMessages].map((title) => part(words, title))).toEqual([FILE.noMemberships, FILE.noPasses, FILE.noBookings, FILE.noEvents, FILE.noOrders, FILE.noWaivers, FILE.noContactMessages].map((none) => [none]))
      },
      async (seedDb) => {
        await seedDb.query('DELETE FROM customer_session_passes WHERE customer_id = $1', [ID.customer])
        await seedDb.query('UPDATE customers SET store_credit_balance = 0, saved_payment_method_id = NULL, saved_card_last4 = NULL, saved_card_brand = NULL, date_of_birth = NULL WHERE id = $1', [ID.customer])
      }
    ))

  it('a membership whose payment failed is in it, with Stripe still not asked', () =>
    scene(
      async ({ stripe }) => {
        const { held, page } = await filesFor(MO)
        expect(held.memberships).toMatchObject([{ name: 'Core', status: 'payment_failed' }])
        expect(part(wordsOf(page), FILE.memberships).slice(0, 2)).toEqual(['Core - Monthly', `${FILE.status}: Payment failed`])
        expect(stripe.calls).toEqual([])
      },
      async (seedDb) => void (await seedDb.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership]))
    ))

  it('W96 (W111): a member from Wix past their payment day with no card is "Card needed" in both files, as their Membership card says: nothing was tried, so nothing failed', () =>
    scene(
      async () => {
        const { held, page } = await filesFor(MO)
        expect(held.memberships).toMatchObject([{ name: 'Core', status: 'card_needed' }])
        expect(part(wordsOf(page), FILE.memberships).slice(0, 2)).toEqual(['Core - Monthly', `${FILE.status}: Card needed`])
      },
      async (seedDb) =>
        void (await seedDb.query("UPDATE customer_memberships SET subscription_status = 'past_due', stripe_subscription_id = NULL, wix_order_id = 'wix-order-mo' WHERE id = $1", [ID.membership]))
    ))
})

// --- The two files, and the email they go with

describe('the files', () => {
  it('the page opens with no connection, and nothing a customer typed can become part of it; the JSON has it as typed', () =>
    scene(
      async () => {
        const { page, json, held, email } = await filesFor(MO)
        expect(page.startsWith('<!DOCTYPE html><html lang="en-GB">') && page.endsWith('</html>')).toBe(true)
        expect(page.match(/<(?:script|img|a|link|iframe|object|form|svg|base)\b|https?:|url\(|@import/gi)).toBeNull()
        expect(part(wordsOf(page), FILE.details).slice(0, 3)).toEqual(['Name: <script>alert("1")</script> Member', 'Email: mo@example.com', 'Mobile number: "><img src=x onerror=alert(2)>'])
        expect([held.details.firstName, held.details.phone]).toEqual(['<script>alert("1")</script>', '"><img src=x onerror=alert(2)>'])
        expect(() => JSON.parse(json) as unknown).not.toThrow()
        expect(email.html).not.toContain('<script')
      },
      async (seedDb) => void (await seedDb.query("UPDATE customers SET first_name = $2, phone = $3 WHERE id = $1", [ID.member, '<script>alert("1")</script>', '"><img src=x onerror=alert(2)>']))
    ))

  it('its email: what is attached, the day it was asked for, and what to do if it wasn’t them', () =>
    scene(async () => {
      const { email } = await filesFor(MO)
      expect([email.to, email.subject]).toEqual(['mo@example.com', 'The copy of your data you asked for'])
      expect(linesOf(email.text)).toEqual([
        'https://paddock.test',
        'YOUR DATA',
        'Hi Mo, here is a copy of the details, bookings and orders we hold for you, as of 10 November 2026.',
        'What’s attached:',
        'your-paddock-data.html: to read. It opens in any web browser.',
        'your-paddock-data.json: the same, for a computer to read.',
        'If you didn’t ask for this:',
        'Reply to this email straight away and we’ll help.',
        '©2026 The Paddock Wellness Club',
      ])
      expect(email.attachments.map((file) => [file.filename, file.contentType])).toEqual([
        [DATA_FILES.toRead, 'text/html; charset=utf-8'],
        [DATA_FILES.forAComputer, 'application/json; charset=utf-8'],
      ])
    }))

  it('sent by the schedule as they were made, every character kept; made then, from what is held then, and dated when it was asked for', () =>
    scene(async () => {
      const key = crypto.randomUUID()
      await ask({ key })
      later(20 * 60)
      await db.query("UPDATE customers SET phone = '07700 900777', city = 'Ynys Môn' , address_line1 = '1 Café Row' WHERE id = $1", [ID.member])
      const posted: Array<{ to: string[]; attachments: Array<{ filename: string; content: string }> }> = []
      const sender = resendSender({
        apiKey: 'test',
        fetch: async (_url, init) => {
          posted.push(JSON.parse(String(init?.body)) as (typeof posted)[number])
          return Response.json({ id: 'sent-1' })
        },
      })
      expect(await drainOutbox(db, sender, { ...EMAIL_CONFIG, from: 'The Paddock <test@paddock.test>' }, { filter: { all: true }, limit: 20 })).toMatchObject({ claimed: 1, sent: 1 })
      expect(posted.map((one) => one.to)).toEqual([['mo@example.com']])
      const [page, json] = (posted[0]?.attachments ?? []).map((file) => Buffer.from(file.content, 'base64').toString('utf8'))
      expect(JSON.parse(json ?? '{}')).toMatchObject({ askedAt: '2026-11-10T09:00:01+00:00', details: { phone: '07700 900777', address: { line1: '1 Café Row', city: 'Ynys Môn' } } })
      expect(page).toContain('1 Café Row, Ynys Môn')
      expect(await state()).toMatchObject({ latest: { sent: true } })
      // Kept nowhere: the row says only who asked, and the address.
      expect((await owed())[0]).toMatchObject({ recipient: 'mo@example.com', details: {} })
    }))

  it.each<[what: string, reason: string, happens: () => Promise<unknown>]>([
    ['the account has another address now', 'address_changed', () => db.query("UPDATE customers SET email = 'mo.new@example.com' WHERE id = $1", [ID.member])],
    ['the account has closed', 'account_closed', () => closeAs(db)],
    ['the address has been taken off the row', 'no_row', () => db.query("UPDATE email_outbox SET recipient = NULL WHERE kind = 'data_export'")],
  ])('never sent once %s', (_what, reason, happens) =>
    scene(async () => {
      const { row } = await filesFor(MO)
      await happens()
      expect(await composed(db, row)).toEqual({ kind: 'skip', reason })
    }, membershipOver)
  )
})

/** The rule itself reads one customer, whoever asks. */
it('a customer who isn’t there is an error, never an empty copy', () =>
  scene(async () => {
    await expect(dataHeldOn(db, '33000000-0000-4000-8000-00000000f4ff', '2026-11-10T09:00:00Z')).rejects.toThrow('was not found')
  }))
