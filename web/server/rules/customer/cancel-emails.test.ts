import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as bookingCancelRoute } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/route'
import { POST as bookingQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/quote/route'
import { GET as bookingRoute } from '@/app/api/v1/customer/bookings/[bookingId]/route'
import { POST as eventCancelRoute } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/cancel/route'
import { POST as eventQuoteRoute } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/cancel/quote/route'
import { GET as eventBookingRoute } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/route'
import type { CustomerBookingDetail, CustomerEventBookingDetail } from '@/contracts'
import { DbTimeoutError, type Db, type Tx } from '@/server/db'
import { RESEND_TEST_SENDER } from '@/server/email/resend'
import { setBookingCheckedIn } from '@/server/rules/bookings/admin'
import { cancelAndRefund } from '@/server/rules/bookings/cancel'
import { removeAddon } from '@/server/rules/bookings/remove-addon'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import type { CancelledFacts } from '@/server/rules/email/cancel-emails'
import type { OutboxFilter, OutboxRow } from '@/server/rules/email/outbox'
import { pressBy } from '@/server/rules/testing/admin-race'
import { NOT_THE_DESK_ORDERS_OWN, OUTBOX_WRITTEN_BY_SQL } from '@/server/rules/testing/desk-order-emails'
import { cardTitleStyle, textStylesOf } from '@/server/rules/testing/email-styles'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { ID, memberCredit, mo, paidSeat, sam, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import type { FakeStripe } from '@/server/stripe/fake'
import { CUSTOMER_CANCEL_WORDS as WORDS } from './cancel-words'

// Brief W92f (the W92 plan's 5.2 and L-A4), through the website's routes on the replay's live schema (migration 044
// in it), as W33's cancels.test.ts runs them:
//  - L-A4: a booking that has been checked in is never cancelled online (the quote says so, the press is refused);
//    staff's own cancel of it is as it was;
//  - the emails a customer's own cancel owes (`booking_cancelled`, `event_booking_cancelled`, each guest's
//    `guest_booking_cancelled`), written in the cancel's own transaction, so they exist exactly when the cancel does;
//    the route asks for exactly those to be sent once it has committed (here that send is recorded, never made);
//  - what the emails say (the lead's drafts: no cancel email is drawn), and the previews for Wayne when
//    W92F_EMAILS_OUT is set;
//  - a drain by a press's own keys (OutboxFilter `keys`);
//  - the booking after a cancel (the W92a report's 9): the account's reads say what came back with it (`cameBack`), and
//    an event booking's page what its cancel would give (`cancelStoreCredit`).
// migration-044.test.ts checks the table's CHECK itself. The replay's clock is 10 Nov 2026 09:00; the session is 12
// Nov 10:00 (60 minutes, Sauna); the event (Full Moon Sauna) is 1 Dec 19:00, cut-off 30 Nov 19:00.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the Supabase user's id (as cancels.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
/**
 * The route's send after commit, recorded and never made: the keys it was given, and which of them the database held
 * when it was asked (read on the route's own client, which can't happen inside the press's transaction).
 */
const sends = vi.hoisted(() => ({ asked: [] as Array<{ keys: string[]; found: string[] }> }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (db: Db, filter: OutboxFilter) => {
    const keys = 'keys' in filter ? [...filter.keys] : [`not a list of keys: ${JSON.stringify(filter)}`]
    const found = await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) ORDER BY key', [keys])
    sends.asked.push({ keys, found: found.map((row) => row.key) })
    return null
  },
}))

/** Sam (ID.customer) and Mo (ID.member) signed in. */
const SAM = '33000000-0000-4000-8000-00000000f201'
const MO = '33000000-0000-4000-8000-00000000f202'
/** ORDER_SWITCH with the website's cancels on (as cancels.test.ts). */
const CUSTOMER_KINDS_ON = 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,customer_cancels'

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'); SET ROLE paddock_worker;`)
})
afterAll(() => environment.stop())
beforeEach(() => {
  sends.asked.length = 0
})

async function seedWithSignIns(seedDb: Db, stripe: FakeStripe): Promise<void> {
  await seed(seedDb, stripe)
  await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
}

type Answer = {
  status: number
  replayed: boolean
  body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: { reason?: string; message?: string } } }
}
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type Call = { as?: string; key?: string }

async function call(route: unknown, url: string, params: Record<string, string>, body: unknown, { as = SAM, key }: Call = {}): Promise<Answer> {
  return withSwitch(CUSTOMER_KINDS_ON, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test${url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${as}`, ...(key ? { 'idempotency-key': key } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve(params) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}
const quoteBooking = (bookingId: string, options: Call = {}) => call(bookingQuoteRoute, `/api/v1/customer/bookings/${bookingId}/cancel/quote`, { bookingId }, {}, options)
const cancelBooking = (bookingId: string, storeCredit: number, options: Call = {}) =>
  call(bookingCancelRoute, `/api/v1/customer/bookings/${bookingId}/cancel`, { bookingId }, { confirmed: { storeCredit } }, { key: crypto.randomUUID(), ...options })
const quoteEvent = (eventBookingId: string) => call(eventQuoteRoute, `/api/v1/customer/event-bookings/${eventBookingId}/cancel/quote`, { eventBookingId }, {})
const cancelEvent = (eventBookingId: string, attendeeIds: string[] | undefined, storeCredit: number) =>
  call(
    eventCancelRoute,
    `/api/v1/customer/event-bookings/${eventBookingId}/cancel`,
    { eventBookingId },
    { ...(attendeeIds ? { attendeeIds } : {}), confirmed: { storeCredit } },
    { key: crypto.randomUUID() }
  )

/** A customer read (GET), as the account's pages ask it. */
async function read(route: unknown, url: string, params: Record<string, string>, as: string): Promise<Answer['body']> {
  const response = await (route as Handler)(new Request(`https://worker.test${url}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } }), { params: Promise.resolve(params) })
  return (await response.json()) as Answer['body']
}
const bookingPage = async (bookingId: string, as = SAM) => (await read(bookingRoute, `/api/v1/customer/bookings/${bookingId}`, { bookingId }, as)).data as unknown as CustomerBookingDetail
const eventBookingPage = async (eventBookingId: string) =>
  (await read(eventBookingRoute, `/api/v1/customer/event-bookings/${eventBookingId}`, { eventBookingId }, SAM)).data as unknown as CustomerEventBookingDetail

function refusedWith(answer: Answer, code: string, reason: string, message: string): void {
  expect(answer.status).toBe(409)
  expect(answer.body.error).toMatchObject({ code, message, details: { reason, message } })
}

// --- What the tests read

type Owed = { key: string; kind: string; recipient: string | null; subject_id: string | null; order_id: string | null; details: Record<string, unknown> }
const OUTBOX_SQL = `SELECT key, kind, recipient, subject_id, order_id, details FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY kind, key`
const outbox = () => db.query<Owed>(OUTBOX_SQL)
/** The transactions that wrote the outbox's rows (Postgres's own xmin). */
const outboxWrittenBy = async () => [...new Set((await db.query<{ txn: string }>(OUTBOX_WRITTEN_BY_SQL)).map((row) => row.txn))]
/** The transaction that wrote a cancel's own audit row. */
const cancelWrittenBy = async (entityType: string, entityId: string, action: string) =>
  (await db.query<{ txn: string }>('SELECT xmin::text AS txn FROM audit_log WHERE entity_type = $1 AND entity_id = $2 AND action = $3', [entityType, entityId, action]))[0]?.txn
const orderOf = async (bookingId: string) =>
  (await db.query<{ order_id: string }>("SELECT order_id FROM order_line_items WHERE booking_id = $1 AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.order_id ?? null
const guestPlace = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1 AND guest_name = $2', [bookingId, name]))[0]?.id as string
const balance = async (customerId = ID.customer) => Number((await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1', [customerId]))[0]?.balance)

/** Everything a refused cancel must leave as it was. */
async function snapshot(bookingId: string) {
  return {
    booking: (await db.query('SELECT status, checked_in_at IS NOT NULL AS checked_in, cancelled_at FROM bookings WHERE id = $1', [bookingId]))[0],
    places: (await db.query<{ n: number }>('SELECT total_booked AS n FROM sessions WHERE id = $1', [ID.session]))[0]?.n,
    balance: await balance(),
    storeCredit: (await db.query("SELECT 1 FROM store_credit_transactions WHERE customer_id = $1 AND reason = 'refund'", [ID.customer])).length,
    audit: (await db.query("SELECT 1 FROM audit_log WHERE entity_type = 'booking' AND entity_id = $1 AND action LIKE 'booking.%cancel%'", [bookingId])).length,
  }
}

// --- What the emails say

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92f-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
async function emailOf(key: string): Promise<ComposedEmail> {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  const made = await composeEmail(db, row, CONFIG)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
/** W92p item 3: a cancel email's calendar file. */
const CANCEL_TYPE = 'text/calendar; charset=utf-8; method=CANCEL'
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
/** The plain text a line at a time, blank lines left out, a no-break space read as a space. */
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
/** With W92F_EMAILS_OUT=<folder> set, an email is written there (HTML and text), for the pictures at 600 and 390 px. */
function preview(name: string, email: ComposedEmail): void {
  const out = process.env.W92F_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `To: ${email.to}\nSubject: ${email.subject}\nAttachments: ${email.attachments.length}\n\n${email.text}`)
}

// --- Bookings

type BookingContext = ScenarioContext & { bookingId: string }
async function withBooking(order: Record<string, unknown>, work: (context: BookingContext) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92f customer cancel emails',
      seed: seedWithSignIns,
      async run(context) {
        replayStripe.current = context.stripe
        const placed = (await context.call('createOrder', { customerId: ID.customer, ...order })) as { bookingId: string }
        if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
        vi.setSystemTime(Date.now() + 1000)
        try {
          await work({ ...context, bookingId: placed.bookingId })
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )
}

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const towel = { addonId: ID.addon, quantity: 1, unitPrice: 5, systemUnitPrice: 5, redemptionSource: 'paid' }
const onCard = { booking: paidSeat([sam]), payment: { method: 'card' } }
/** Sam and Alex (who gave an email) on the card, with a paid towel: £45. */
const twoOnCardWithTowel = { booking: { ...paidSeat([sam, alex]), addons: [towel] }, payment: { method: 'card' } }
const memberBooking = { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} }
/** 12 Nov 10:00, the session's start (November: London is on UTC). */
const SESSION_START = new Date('2026-11-12T10:00:00.000Z').getTime()

describe('W92f (the W92 plan\'s L-A4 and R3): a booking that has been checked in is never cancelled online', () => {
  it("checked in by staff's Check In (two days before its session): the quote is blocked as checked in, in the customer's words; the press is refused, changes nothing and writes no email; once the check-in is undone the customer can cancel", async () => {
    await withBooking(onCard, async ({ bookingId }) => {
      await setBookingCheckedIn(db, bookingId, true, pressBy(ID.staff))
      expect((await quoteBooking(bookingId)).body.data).toEqual({ bookingId, canCancel: false, storeCredit: 0, creditReturned: null, creditUsableAgain: false, blocked: { reason: 'checked_in', message: WORDS.checkedIn } })
      const before = await snapshot(bookingId)
      expect(before.booking).toMatchObject({ status: 'confirmed', checked_in: true })
      refusedWith(await cancelBooking(bookingId, 20), 'CONFLICT', 'checked_in', WORDS.checkedIn)
      expect(await snapshot(bookingId)).toEqual(before)
      expect(await outbox()).toEqual([])
      expect(sends.asked).toEqual([])

      await setBookingCheckedIn(db, bookingId, false, pressBy(ID.staff))
      expect((await quoteBooking(bookingId)).body.data).toMatchObject({ canCancel: true, storeCredit: 20, blocked: null })
      expect((await cancelBooking(bookingId, 20)).body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 20 })
    })
  })

  it("staff's own cancel of a checked-in booking is as it was (the guard is the customer's only): Cancel & Refund to store credit goes through; W92p (D1): and owes the cancel email, as every desk cancel does", async () => {
    await withBooking(onCard, async ({ bookingId, stripe }) => {
      await setBookingCheckedIn(db, bookingId, true, pressBy(ID.staff))
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true })
      expect((await snapshot(bookingId)).booking).toMatchObject({ status: 'cancelled', checked_in: true })
      expect((await outbox()).map((row) => row.key)).toEqual([`booking_cancelled:${bookingId}`])
    })
  })
})

describe("W92f (the W92 plan's 5.2): the emails a customer's own cancel owes, written in the cancel's own transaction", () => {
  it("a booking for two on the card with a paid towel (£45): the customer's email and their guest's, once each, written by the transaction that cancelled; the route asks for exactly those to be sent once it has committed; the website is never given the keys", async () => {
    await withBooking(twoOnCardWithTowel, async ({ bookingId }) => {
      const before = await balance()
      const key = crypto.randomUUID()
      const cancelled = await cancelBooking(bookingId, 45, { key })
      expect(cancelled.body.data).toEqual({ cancelled: true, bookingId, storeCreditRefunded: 45, storeCreditBalance: before + 45, creditReturned: null, creditUsableAgain: false, addonCreditsReturned: 0 })
      const alexPlace = await guestPlace(bookingId, 'Alex Guest')
      const orderId = await orderOf(bookingId)
      const keys = [`booking_cancelled:${bookingId}`, `guest_booking_cancelled:${alexPlace}`]
      expect(await outbox()).toEqual([
        { key: keys[0], kind: 'booking_cancelled', recipient: 'sam@example.com', subject_id: bookingId, order_id: orderId, details: { cancel: { storeCredit: '45.00', credit: null, addOnCredits: 0 } } },
        { key: keys[1], kind: 'guest_booking_cancelled', recipient: 'alex@example.com', subject_id: alexPlace, order_id: orderId, details: { row: 'guest' } },
      ])
      // One transaction wrote the cancel's own row and both emails.
      expect(await outboxWrittenBy()).toEqual([await cancelWrittenBy('booking', bookingId, 'booking.cancel')])
      expect(sends.asked.map((ask) => ({ keys: [...ask.keys].sort(), found: ask.found }))).toEqual([{ keys, found: keys }])

      // The same press again (its key): the first answer, nothing more written or sent.
      const again = await cancelBooking(bookingId, 45, { key })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, true, cancelled.body.data])
      // A new press: already cancelled, nothing more written or sent.
      refusedWith(await cancelBooking(bookingId, 45), 'CONFLICT', 'already_cancelled', WORDS.alreadyCancelled)
      expect((await outbox()).map((row) => row.key)).toEqual(keys)
      expect(sends.asked).toHaveLength(1)

      // What they say (the lead's drafts).
      const customer = await emailOf(keys[0] as string)
      preview('booking-cancelled', customer)
      expect(customer).toMatchObject({ to: 'sam@example.com', subject: 'Your booking is cancelled' })
      // W92p item 3: the cancel file, with the booking's own UID (email/desk-emails.test.ts holds its lines).
      expect(customer.attachments.map((file) => [file.filename, file.contentType])).toEqual([['sauna.ics', CANCEL_TYPE]])
      expect(customer.attachments[0]?.content.replace(/\r\n[ \t]/g, '')).toContain(`\r\nUID:booking-${bookingId}@thepaddockwellnessclub.co.uk\r\n`)
      // A part a line: none runs into the next.
      expect(linesOf(customer.text)).toEqual([
        'https://paddock.test',
        'YOUR BOOKING IS CANCELLED',
        'Hi Sam, your booking at the Paddock is cancelled.',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        '2 people',
        'What you get back:',
        '£45 added to your store credit',
        'Store credit never expires and can be used on anything at checkout.',
        'Book a session https://paddock.test/book',
        'If you have any questions, you can contact us by replying to this email.',
        '©2026 The Paddock Wellness Club',
      ])
      const guest = await emailOf(keys[1] as string)
      preview('guest-booking-cancelled', guest)
      expect(guest).toMatchObject({ to: 'alex@example.com', subject: 'Your place at The Paddock is cancelled' })
      // W92z2 (the W92z audit's M-cal-uid): the guest's cancel file is the customer's but for its UID: their own place's
      // entry (the one their waiver page and reminder gave them), never the booking's. Compared as a calendar reads them
      // (a folded UID line put back together).
      const unfoldedFile = (file: { filename: string; content: string; contentType: string }) => ({ ...file, content: file.content.replace(/\r\n[ \t]/g, '') })
      const asAlexs = (content: string) => content.replace(`UID:booking-${bookingId}@`, `UID:place-${alexPlace}@`)
      expect(guest.attachments.map(unfoldedFile)).toEqual(customer.attachments.map(unfoldedFile).map((file) => ({ ...file, content: asAlexs(file.content) })))
      expect(guest.attachments[0]?.content).toContain(`\r\nUID:place-${alexPlace}@thepaddockwellnessclub.co.uk\r\n`)
      expect(linesOf(guest.text)).toEqual([
        'https://paddock.test',
        'YOUR PLACE IS CANCELLED',
        'Hi Alex, Sam Test has cancelled the booking, so your place is cancelled too. You don’t need to do anything.',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        'Book a session https://paddock.test/book',
        'If you have any questions, you can contact us by replying to this email.',
        '©2026 The Paddock Wellness Club',
      ])
      // Nothing of the money goes to a guest.
      expect(guest.text).not.toContain('£')
      expect(guest.text).not.toContain('store credit')
      // W94a item 3 (WQ257): the session's name drawn as the order confirmation's booking card draws its title.
      for (const email of [customer, guest]) expect(textStylesOf(email.html, 'Sauna')).toEqual([await cardTitleStyle()])
    })
  })

  it("who is told: never the booker's own place (even with another address on it), nor a guest with no email, nor one given the booker's own address (in any case, with spaces)", async () => {
    const cy = { name: 'Cy Guest', email: 'cy@example.com' }
    const dee = { name: 'Dee Guest', email: 'dee@example.com' }
    await withBooking({ booking: paidSeat([sam, alex, cy, dee]), payment: { method: 'card' } }, async ({ bookingId }) => {
      // The booker's own place keeping an address that isn't the record's (one they had before a change): still theirs.
      await db.query("UPDATE booking_guests SET guest_email = 'sam.before@example.com' WHERE booking_id = $1 AND guest_type = 'account_holder'", [bookingId])
      await db.query("UPDATE booking_guests SET guest_email = '  SAM@Example.COM ' WHERE booking_id = $1 AND guest_name = 'Cy Guest'", [bookingId])
      await db.query("UPDATE booking_guests SET guest_email = NULL WHERE booking_id = $1 AND guest_name = 'Dee Guest'", [bookingId])
      const quote = await quoteBooking(bookingId)
      expect(quote.body.data).toMatchObject({ canCancel: true, storeCredit: 80 })
      expect((await cancelBooking(bookingId, 80)).body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 80 })
      expect((await outbox()).map((row) => [row.key, row.recipient])).toEqual([
        [`booking_cancelled:${bookingId}`, 'sam@example.com'],
        [`guest_booking_cancelled:${await guestPlace(bookingId, 'Alex Guest')}`, 'alex@example.com'],
      ])
    })
  })

  it("a membership credit booking: the member's email says their session credit is back, with no money and no store credit note", async () => {
    await withBooking(memberBooking, async ({ bookingId }) => {
      expect((await cancelBooking(bookingId, 0, { as: MO })).body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 0, creditReturned: 'membership_credit', creditUsableAgain: true })
      expect(await outbox()).toEqual([
        {
          key: `booking_cancelled:${bookingId}`,
          kind: 'booking_cancelled',
          recipient: 'mo@example.com',
          subject_id: bookingId,
          order_id: await orderOf(bookingId),
          details: { cancel: { storeCredit: '0.00', credit: 'membership_credit', addOnCredits: 0 } },
        },
      ])
      expect(await outboxWrittenBy()).toEqual([await cancelWrittenBy('booking', bookingId, 'booking.cancel_credit')])
      const email = await emailOf(`booking_cancelled:${bookingId}`)
      preview('booking-cancelled-member-credit', email)
      const lines = linesOf(email.text)
      expect(lines).toEqual(expect.arrayContaining(['Hi Mo, your booking at the Paddock is cancelled.', '1 person', 'What you get back:', 'Your session credit is back']))
      expect(email.text).not.toContain('£')
      expect(email.text).not.toContain('Store credit never expires')
      expect(textStylesOf(email.html, 'Sauna')).toEqual([await cardTitleStyle()])
    })
  })

  it('a refused cancel writes nothing and asks nothing to be sent: inside 24 hours, and a figure that has changed (Q18)', async () => {
    await withBooking(onCard, async ({ bookingId }) => {
      vi.setSystemTime(SESSION_START - 23 * 3600_000)
      refusedWith(await cancelBooking(bookingId, 20), 'CONFLICT', 'within_24_hours', WORDS.within24Hours)
      vi.setSystemTime(SESSION_START - 25 * 3600_000)
      refusedWith(await cancelBooking(bookingId, 19), 'CONFLICT', 'refund_changed', WORDS.figuresChanged)
      expect(await outbox()).toEqual([])
      expect(sends.asked).toEqual([])
    })
  })
})

// --- Event bookings

type EventContext = ScenarioContext & { orderId: string; eventBookingId: string; places: string[] }
const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
/** Sam and Alex at the public price on the card: £80. */
const eventOnCard = { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [samAttending, alexAttending] }, payment: { method: 'card' } }

async function onAnEventOrder(work: (context: EventContext) => Promise<void>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92f customer event cancel emails',
      seed: seedWithSignIns,
      async run(context) {
        replayStripe.current = context.stripe
        const placed = (await context.call('createOrder', { customerId: ID.customer, ...eventOnCard })) as Record<string, unknown>
        if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
        const eventBookingId = String(placed['eventBookingId'])
        const places = (await context.db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid ORDER BY created_at, id', [eventBookingId])).map((row) => row.id)
        vi.setSystemTime(Date.now() + 1000)
        try {
          await work({ ...context, orderId: String(placed['orderId']), eventBookingId, places })
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )
}

describe("W92f: an event booking's emails", () => {
  it("cancelled whole, as the website does (WQ196, £80): the customer's email with its two places and the store credit, and the guest's for their place, never the booker's own; one transaction", async () => {
    await onAnEventOrder(async ({ eventBookingId, orderId, places: [, alexPlace] }) => {
      expect((await quoteEvent(eventBookingId)).body.data).toMatchObject({ canCancel: true, places: 2, wholeBooking: true, storeCredit: 80 })
      expect((await cancelEvent(eventBookingId, undefined, 80)).body.data).toMatchObject({ cancelled: true, places: 2, bookingCancelled: true, storeCreditRefunded: 80 })
      const keys = [`event_booking_cancelled:${eventBookingId}`, `guest_booking_cancelled:${alexPlace}`]
      expect(await outbox()).toEqual([
        { key: keys[0], kind: 'event_booking_cancelled', recipient: 'sam@example.com', subject_id: eventBookingId, order_id: orderId, details: { cancel: { storeCredit: '80.00', credit: null, addOnCredits: 0, places: 2 } } },
        { key: keys[1], kind: 'guest_booking_cancelled', recipient: 'alex@example.com', subject_id: alexPlace, order_id: orderId, details: { row: 'attendee' } },
      ])
      expect(await outboxWrittenBy()).toEqual([await cancelWrittenBy('event_booking', eventBookingId, 'event_booking.cancel_places')])
      expect(sends.asked.map((ask) => ({ keys: [...ask.keys].sort(), found: ask.found }))).toEqual([{ keys, found: keys }])

      const customer = await emailOf(keys[0] as string)
      preview('event-booking-cancelled', customer)
      expect(customer).toMatchObject({ to: 'sam@example.com', subject: 'Your event booking is cancelled' })
      // W92p item 3: the event's cancel file, with the event booking's own UID.
      expect(customer.attachments.map((file) => [file.filename, file.contentType])).toEqual([['full-moon-sauna.ics', CANCEL_TYPE]])
      expect(customer.attachments[0]?.content.replace(/\r\n[ \t]/g, '')).toContain(`\r\nUID:event-${eventBookingId}@thepaddockwellnessclub.co.uk\r\n`)
      expect(linesOf(customer.text)).toEqual([
        'https://paddock.test',
        'YOUR EVENT BOOKING IS CANCELLED',
        'Hi Sam, your event booking at the Paddock is cancelled.',
        'Your event:',
        'Full Moon Sauna',
        '19:00 - Tuesday 1 December',
        '2 people',
        'What you get back:',
        '£80 added to your store credit',
        'Store credit never expires and can be used on anything at checkout.',
        'Book a session https://paddock.test/book',
        'If you have any questions, you can contact us by replying to this email.',
        '©2026 The Paddock Wellness Club',
      ])
      const guest = await emailOf(keys[1] as string)
      preview('guest-event-booking-cancelled', guest)
      expect(linesOf(guest.text)).toEqual(
        expect.arrayContaining(['Hi Alex, Sam Test has cancelled the booking, so your place is cancelled too. You don’t need to do anything.', 'Your event:', 'Full Moon Sauna', '19:00 - Tuesday 1 December'])
      )
      expect(guest.text).not.toContain('£')
      // W94a item 3 (WQ257): the event's name drawn as the order confirmation's event card draws its title (the booking card's style).
      for (const email of [customer, guest]) expect(textStylesOf(email.html, 'Full Moon Sauna')).toEqual([await cardTitleStyle()])
    })
  })

  it("one place at a time (W33's route still takes chosen places; the website sends none): the guest's email with their place; the customer's only with the cancel that ends the booking, for what that cancel gave", async () => {
    await onAnEventOrder(async ({ eventBookingId, places: [, alexPlace] }) => {
      expect((await cancelEvent(eventBookingId, [alexPlace as string], 40)).body.data).toMatchObject({ cancelled: true, places: 1, bookingCancelled: false })
      expect((await outbox()).map((row) => row.key)).toEqual([`guest_booking_cancelled:${alexPlace}`])
      // W92q (WQ262): the booking goes on, so Alex is told Sam took them off it, not that Sam cancelled the booking.
      expect(linesOf((await emailOf(`guest_booking_cancelled:${alexPlace}`)).text)).toContain('Hi Alex, Sam Test has taken you off their booking, so your place is cancelled. You don’t need to do anything.')
      expect((await cancelEvent(eventBookingId, undefined, 40)).body.data).toMatchObject({ cancelled: true, places: 1, bookingCancelled: true })
      expect(await outbox()).toEqual([
        expect.objectContaining({ key: `event_booking_cancelled:${eventBookingId}`, details: { cancel: { storeCredit: '40.00', credit: null, addOnCredits: 0, places: 1 } } }),
        expect.objectContaining({ key: `guest_booking_cancelled:${alexPlace}` }),
      ])
      expect(linesOf((await emailOf(`event_booking_cancelled:${eventBookingId}`)).text)).toEqual(expect.arrayContaining(['1 person', '£40 added to your store credit']))
    })
  })
})

/**
 * A database whose first transaction that leaves `cancelled` true runs in full (the cancel and its emails written) and
 * is then ended by Postgres as the loser of a deadlock, so nothing of it is kept; every other transaction is untouched.
 * `seen` holds the email keys that first run had written when it was ended.
 */
function deadlockingTheFirstCancel(cancelled: (tx: Tx) => Promise<boolean>): { flaky: Db; seen: string[][] } {
  const seen: string[][] = []
  const flaky = Object.create(db) as Db
  flaky.transaction = (async (work: (tx: Tx) => Promise<unknown>) => {
    if (seen.length > 0) return db.transaction(work as Parameters<Db['transaction']>[0])
    return db.transaction(async (tx) => {
      const out = await work(tx)
      if (!(await cancelled(tx))) return out
      seen.push((await tx.query<{ key: string }>("SELECT key FROM email_outbox WHERE kind LIKE '%cancelled' ORDER BY key")).map((row) => row.key))
      throw new DbTimeoutError('The database took too long to respond.', '40P01: deadlock detected')
    })
  }) as Db['transaction']
  return { flaky, seen }
}

describe('W92f: a cancel ended by a deadlock and run again (inC1) writes and sends its emails once, from the run that commits', () => {
  it("a session booking (£45): the first run's two emails go with its rollback; the second writes them again, and the route sends those", async () => {
    await withBooking(twoOnCardWithTowel, async ({ bookingId }) => {
      const before = await balance()
      const { flaky, seen } = deadlockingTheFirstCancel(async (tx) => (await tx.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [bookingId]))[0]?.status === 'cancelled')
      holder.db = flaky
      let answer: Answer
      try {
        answer = await cancelBooking(bookingId, 45)
      } finally {
        holder.db = db
      }
      const keys = [`booking_cancelled:${bookingId}`, `guest_booking_cancelled:${await guestPlace(bookingId, 'Alex Guest')}`]
      // The first run got as far as writing both emails before it was ended.
      expect(seen).toEqual([keys])
      expect(answer.body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 45, addonCreditsReturned: 0 })
      expect(await balance()).toBe(before + 45)
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [keys[0], { cancel: { storeCredit: '45.00', credit: null, addOnCredits: 0 } }],
        [keys[1], { row: 'guest' }],
      ])
      expect(await outboxWrittenBy()).toEqual([await cancelWrittenBy('booking', bookingId, 'booking.cancel')])
      expect(sends.asked.map((ask) => ({ keys: [...ask.keys].sort(), found: ask.found }))).toEqual([{ keys, found: keys }])
    })
  })

  it('an event booking cancelled whole (£80): the same', async () => {
    await onAnEventOrder(async ({ eventBookingId, places: [, alexPlace] }) => {
      const before = await balance()
      const { flaky, seen } = deadlockingTheFirstCancel(
        async (tx) => (await tx.query<{ status: string }>('SELECT status FROM event_bookings WHERE id = $1', [eventBookingId]))[0]?.status === 'cancelled'
      )
      holder.db = flaky
      let answer: Answer
      try {
        answer = await cancelEvent(eventBookingId, undefined, 80)
      } finally {
        holder.db = db
      }
      const keys = [`event_booking_cancelled:${eventBookingId}`, `guest_booking_cancelled:${alexPlace}`]
      expect(seen).toEqual([keys])
      expect(answer.body.data).toMatchObject({ cancelled: true, places: 2, bookingCancelled: true, storeCreditRefunded: 80 })
      expect(await balance()).toBe(before + 80)
      expect((await outbox()).map((row) => row.key)).toEqual(keys)
      expect(await outboxWrittenBy()).toEqual([await cancelWrittenBy('event_booking', eventBookingId, 'event_booking.cancel_places')])
      expect(sends.asked.map((ask) => ({ keys: [...ask.keys].sort(), found: ask.found }))).toEqual([{ keys, found: keys }])
    })
  })
})

describe("W92f (the W92a report's 9): the booking after a cancel says what came back", () => {
  it('cancelled online (£45: two on the card and a paid towel): tagged Cancelled, nothing to offer, and the £45 given to store credit; nothing came back before it', async () => {
    await withBooking(twoOnCardWithTowel, async ({ bookingId }) => {
      expect((await bookingPage(bookingId)).cameBack).toBeNull()
      expect((await cancelBooking(bookingId, 45)).body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 45 })
      const page = await bookingPage(bookingId)
      expect([page.tag, page.offers, page.cameBack]).toEqual(['cancelled', { pay: false, move: false, cancel: false, addOns: false, addGuest: false }, { storeCredit: '45.00', credit: null, addOnCredits: 0 }])
    })
  })

  it("staff removed the paid towel to store credit before the customer cancelled online: what came back is the cancel's £40, as the Store credit page says (the towel's £5 was a refund before it)", async () => {
    await withBooking(twoOnCardWithTowel, async ({ bookingId, stripe }) => {
      const [towelLine] = await db.query<{ id: string }>('SELECT id FROM addon_order_lines WHERE booking_id = $1', [bookingId])
      await removeAddon(db, towelLine?.id as string, { refund: 'credit', confirmed: { refund: 5 } }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true })
      // A second later (the replay's clock stands still; "at or after the cancel" must have a before).
      vi.setSystemTime(Date.now() + 1000)
      expect((await quoteBooking(bookingId)).body.data).toMatchObject({ canCancel: true, storeCredit: 40 })
      expect((await cancelBooking(bookingId, 40)).body.data).toMatchObject({ cancelled: true, storeCreditRefunded: 40 })
      expect((await bookingPage(bookingId)).cameBack).toEqual({ storeCredit: '40.00', credit: null, addOnCredits: 0 })
    })
  })

  it("a membership credit booking cancelled online: its session credit came back, and no store credit", async () => {
    await withBooking(memberBooking, async ({ bookingId }) => {
      expect((await cancelBooking(bookingId, 0, { as: MO })).body.data).toMatchObject({ cancelled: true, creditReturned: 'membership_credit', creditUsableAgain: true })
      expect((await bookingPage(bookingId, MO)).cameBack).toEqual({ storeCredit: null, credit: 'membership_credit', addOnCredits: 0 })
    })
  })

  it("whoever cancelled: staff's Cancel & Refund to store credit is said the same; one to the card says nothing came back as store credit (L-A1: a card refund isn't read)", async () => {
    await withBooking(onCard, async ({ bookingId, stripe }) => {
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true })
      expect((await bookingPage(bookingId)).cameBack).toEqual({ storeCredit: '20.00', credit: null, addOnCredits: 0 })
    })
    await withBooking(onCard, async ({ bookingId, stripe }) => {
      await cancelAndRefund(db, bookingId, { refundMethod: 'card', confirmed: { refund: 20 } }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => stripe, canIssueRefunds: true })
      const page = await bookingPage(bookingId)
      expect([page.tag, page.cameBack]).toEqual(['cancelled', { storeCredit: null, credit: null, addOnCredits: 0 }])
    })
  })

  it("an event booking: before, the page's note has what its cancel would give (the quote's own figure); after, what came back; with the cut-off passed, nothing to offer", async () => {
    await onAnEventOrder(async ({ eventBookingId }) => {
      const before = await eventBookingPage(eventBookingId)
      expect([before.offers, before.cancelStoreCredit, before.cameBack]).toEqual([{ cancel: true }, '80.00', null])
      expect((await quoteEvent(eventBookingId)).body.data).toMatchObject({ storeCredit: 80 })
      expect((await cancelEvent(eventBookingId, undefined, 80)).body.data).toMatchObject({ cancelled: true, bookingCancelled: true })
      const after = await eventBookingPage(eventBookingId)
      expect([after.tag, after.offers, after.cancelStoreCredit, after.cameBack]).toEqual(['cancelled', { cancel: false }, null, { storeCredit: '80.00' }])
    })
    await onAnEventOrder(async ({ eventBookingId }) => {
      // 30 Nov 19:00 is the event's cut-off (London is on UTC then).
      vi.setSystemTime(new Date('2026-11-30T19:00:01.000Z'))
      const page = await eventBookingPage(eventBookingId)
      expect([page.tag, page.offers, page.cancelStoreCredit, page.cameBack]).toEqual(['upcoming', { cancel: false }, null, null])
    })
  })

  it('an event booking cancelled a place at a time: what came back is what the cancel that ended it gave, as the Store credit page says (the first place was a refund before it)', async () => {
    await onAnEventOrder(async ({ eventBookingId, places: [, alexPlace] }) => {
      await cancelEvent(eventBookingId, [alexPlace as string], 40)
      expect((await eventBookingPage(eventBookingId)).cancelStoreCredit).toBe('40.00')
      vi.setSystemTime(Date.now() + 1000)
      await cancelEvent(eventBookingId, undefined, 40)
      expect((await eventBookingPage(eventBookingId)).cameBack).toEqual({ storeCredit: '40.00' })
    })
  })
})

describe("W92f: the quote says a credit comes back to use only when the cancel will give it back to use", () => {
  /** Sam's pass session, nothing paid. */
  const passBooking = { booking: { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass }, payment: {} }
  const usable = async (bookingId: string, as: string) => {
    const quote = (await quoteBooking(bookingId, { as })).body.data
    const cancelled = (await cancelBooking(bookingId, 0, { as })).body.data
    const page = await bookingPage(bookingId, as)
    return { quote: [quote?.['creditReturned'], quote?.['creditUsableAgain']], cancel: [cancelled?.['creditReturned'], cancelled?.['creditUsableAgain']], cameBack: page.cameBack?.credit ?? null }
  }

  it('a membership credit: back to use while the credit period it came from covers today; booked ahead on a period that has since ended, none of the three says it comes back', async () => {
    await withBooking(memberBooking, async ({ bookingId }) => {
      expect(await usable(bookingId, MO)).toEqual({ quote: ['membership_credit', true], cancel: ['membership_credit', true], cameBack: 'membership_credit' })
    })
    await withBooking(memberBooking, async ({ bookingId }) => {
      // The period the booking's credit came from ended yesterday (the clock is 10 Nov 2026).
      await db.query("UPDATE membership_credit_periods SET period_start = '2026-10-10', period_end = '2026-11-09' WHERE id = $1", [ID.creditPeriod])
      expect(await usable(bookingId, MO)).toEqual({ quote: ['membership_credit', false], cancel: ['membership_credit', false], cameBack: null })
    })
  })

  it('a pass session: back to use while the pass is unexpired; on a pass that has expired since, none of the three says it comes back', async () => {
    await withBooking(passBooking, async ({ bookingId }) => {
      expect(await usable(bookingId, SAM)).toEqual({ quote: ['session_pass_credit', true], cancel: ['session_pass_credit', true], cameBack: 'session_pass_credit' })
    })
    await withBooking(passBooking, async ({ bookingId }) => {
      await db.query("UPDATE customer_session_passes SET expiry_date = '2026-11-09' WHERE id = $1", [ID.ownedPass])
      expect(await usable(bookingId, SAM)).toEqual({ quote: ['session_pass_credit', false], cancel: ['session_pass_credit', false], cameBack: null })
    })
  })
})

describe('W92f: an email is made only while its booking, or its place, is cancelled', () => {
  const facts: CancelledFacts = { storeCredit: '20.00', credit: null, addOnCredits: 0 }
  const rowAbout = (kind: OutboxRow['kind'], subject: string, details: OutboxRow['details']): OutboxRow => ({
    id: crypto.randomUUID(),
    key: `${kind}:${subject}`,
    kind,
    order_id: null,
    subject_id: subject,
    recipient: 'sam@example.com',
    details,
    attempts: 0,
    created_at: new Date().toISOString(),
  })

  it("a row about a booking or a place that isn't cancelled, or is gone, is ended with nothing sent", async () => {
    await withBooking({ booking: paidSeat([sam, alex]), payment: { method: 'card' } }, async ({ bookingId }) => {
      const alexPlace = await guestPlace(bookingId, 'Alex Guest')
      expect(await composeEmail(db, rowAbout('booking_cancelled', bookingId, { cancel: facts }), CONFIG)).toEqual({ kind: 'skip', reason: 'not_cancelled' })
      expect(await composeEmail(db, rowAbout('guest_booking_cancelled', alexPlace, { row: 'guest' }), CONFIG)).toEqual({ kind: 'skip', reason: 'not_cancelled' })
      expect(await composeEmail(db, rowAbout('booking_cancelled', crypto.randomUUID(), { cancel: facts }), CONFIG)).toEqual({ kind: 'skip', reason: 'booking_gone' })
      expect(await composeEmail(db, rowAbout('event_booking_cancelled', crypto.randomUUID(), { cancel: facts }), CONFIG)).toEqual({ kind: 'skip', reason: 'booking_gone' })
      expect(await composeEmail(db, rowAbout('guest_booking_cancelled', crypto.randomUUID(), { row: 'attendee' }), CONFIG)).toEqual({ kind: 'skip', reason: 'place_gone' })
    })
  })
})

describe("W92f: a press's emails sent by their own keys (OutboxFilter `keys`)", () => {
  /** A sender that records each request and answers sent. */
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
  const DRAIN: DrainConfig = { ...CONFIG, from: RESEND_TEST_SENDER }

  it('the send after commit takes only the keys it is given, each once: another email owed waits for the schedule; one key is still a list of one', async () => {
    await withBooking({ booking: paidSeat([sam, alex]), payment: { method: 'card' } }, async ({ bookingId }) => {
      expect((await cancelBooking(bookingId, 40)).body.data).toMatchObject({ cancelled: true })
      const keys = (await outbox()).map((row) => row.key)
      expect(keys).toHaveLength(2)
      // Another email owed, as another press would leave it: not this press's.
      const other = crypto.randomUUID()
      await db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient, details) VALUES ($1, 'booking_cancelled', $2::uuid, 'someone@example.com', '{}'::jsonb)", [`booking_cancelled:${other}`, other])
      const { sender, sent } = recordingSender()
      expect(await drainOutbox(db, sender, DRAIN, { filter: { keys }, limit: 20 })).toMatchObject({ claimed: 2, sent: 2 })
      expect(sent.map((request) => [request.key, request.to])).toEqual(
        expect.arrayContaining([
          [keys[0], 'sam@example.com'],
          [keys[1], 'alex@example.com'],
        ])
      )
      expect(await drainOutbox(db, sender, DRAIN, { filter: { keys }, limit: 20 })).toMatchObject({ claimed: 0 })
      expect((await db.query('SELECT attempts, sent_at FROM email_outbox WHERE key = $1', [`booking_cancelled:${other}`]))[0]).toEqual({ attempts: 0, sent_at: null })
      // One key, as the waiver's route sends it: the other row now, ended as its booking is gone.
      expect(await drainOutbox(db, sender, DRAIN, { filter: { key: `booking_cancelled:${other}` }, limit: 5 })).toMatchObject({ claimed: 1, skipped: 1 })
      expect(sent).toHaveLength(2)
    })
  })
})

describe('W92f: no import circle through the outbox', () => {
  /** A file's imports that are kept at run time (an `import type` is not). */
  const runtimeImports = (relative: string): string[] => {
    const text = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
    return [...text.matchAll(/^import (?!type )(?:[^'"]*? from )?'([^']+)'/gm)].map((match) => match[1] as string)
  }

  it("the cancels write their emails through cancel-emails.ts, which imports nothing that can reach back: outbox.ts imports events/attendance.ts, whose own imports reach the cancels, and a cancel importing outbox.ts left outbox.ts's order SQL reading \"undefined\" whenever attendance.ts loaded first (every website order's emails, not only a cancel's)", () => {
    expect(runtimeImports('../email/cancel-emails.ts')).toEqual(['server-only', './sql'])
    expect(runtimeImports('../email/sql.ts')).toEqual([])
    for (const file of ['../bookings/cancel.ts', '../events/cancel-places.ts']) {
      const imports = runtimeImports(file)
      expect(imports, file).toContain('@/server/rules/email/cancel-emails')
      expect(imports.filter((name) => /email\/(outbox|compose|drain)$|server\/email\//.test(name)), file).toEqual([])
    }
  })
})
