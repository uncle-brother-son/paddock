import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { moveBooking } from '@/server/rules/bookings/move'
import { composeEmail, type Composed, type EmailConfig } from '@/server/rules/email/compose'
import { markEmailSent, type OutboxRow } from '@/server/rules/email/outbox'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { bookingMovesSql, MOVE_CLAIM_OPEN } from '@/server/rules/email/sql'
import { calendarRevisionSql } from '@/server/rules/orders/order-view'
import { reconcile } from '@/server/rules/orders/reconcile'
import { BOOKING_CLAIMS } from '@/server/rules/refunds/pipeline'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { ID, paidSeat, sam, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import type { FakeStripe } from '@/server/stripe/fake'

// Brief W92z2 (the W92z audit's M-two-moves, M-end-only, N-emails 1 and 7), on the replay's live schema:
//  - M-two-moves: a move's email is built from the oldest change not yet emailed to that person. "It was" is the time
//    they were last told, and the money lines are those of every move since the last email that went. Back at the time
//    they were last told with no money moved, nothing is sent. Sessions and events;
//  - M-end-only: an event whose finishing time alone changed says so, with the end shown; the new file still goes;
//  - N-emails 1: a desk move's rows say `by: 'desk'`, and a guest is not told the booker moved it;
//  - N-emails 7: while a cheaper desk move's card refund is still to be recorded, no reminder is owed for the session
//    it moved the booking to.
// The replay's clock is 10 Nov 2026 09:00. Sam's £20 seat is on Thursday 12 Nov 10:00 (Sauna); Peak is Saturday 14 Nov
// 18:00 (£25.50 a seat); the later session Friday 20 Nov 10:00 (£20); the event (Full Moon Sauna, £40 a place) Tuesday
// 1 Dec 19:00 to 21:00. Every desk move here goes straight through the rule, as the staff route calls it.

vi.setConfig({ testTimeout: 180_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

type Staff = { actor: { type: 'staff'; id: string }; requestId: string; stripe: () => never; canIssueRefunds: true }
type Context = ScenarioContext & { staff: Staff }
const run = (name: string, steps: (context: Context) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w92z2-${name}`,
      seed: seedToMove,
      async run(context) {
        replayStripe.current = context.stripe
        try {
          await steps({ ...context, staff: { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), stripe: () => context.stripe as never, canIssueRefunds: true } })
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )

// --- The bookings and the presses

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
/** A second later: the replay's clock stands still, and each press's rows come after the one before. */
const tick = () => vi.setSystemTime(Date.now() + 1000)
const at = (iso: string) => vi.setSystemTime(Date.parse(iso))
const booked = async ({ call }: ScenarioContext, order: Record<string, unknown>) => {
  const placed = (await call('createOrder', { customerId: ID.customer, ...order })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  return placed.bookingId
}
/** Sam and Alex on the saved card: £40 on 12 Nov, or £51 at Peak. */
const samsTwo = (context: ScenarioContext, sessionId: string = ID.session) => booked(context, { booking: { ...paidSeat([sam, alex]), sessionId }, ...onCard })
/** Sam alone: £20 on 12 Nov, or £25.50 at Peak. */
const samsSeat = (context: ScenarioContext, sessionId: string = ID.session) => booked(context, { booking: { ...paidSeat([sam]), sessionId }, ...onCard })
const guestRow = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = $2::text', [bookingId, name]))[0]?.id as string
const sessionOf = async (bookingId: string) => (await db.query<{ session_id: string }>('SELECT session_id FROM bookings WHERE id = $1::uuid', [bookingId]))[0]?.session_id

/** Staff's Move, as the route calls the rule: the figures the dialog showed (`amountDue`, signed), and how it is paid or given back. */
async function deskMove(context: Context, bookingId: string, newSessionId: string, more: Record<string, unknown> = { figures: { amountDue: 0 } }) {
  const answer = await moveBooking(db, bookingId, { newSessionId, confirmed: true, ...more } as never, { ...context.staff, requestId: crypto.randomUUID() } as never)
  tick()
  return answer as unknown as Record<string, unknown>
}

const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
/** Sam and Alex at the event, £80 on the saved card. */
async function samsEvent({ call }: ScenarioContext): Promise<{ eventBookingId: string; alexPlace: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [samAttending, alexAttending] }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  const eventBookingId = String(placed['eventBookingId'])
  const [, alexPlace] = (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid ORDER BY created_at, id', [eventBookingId])).map((row) => row.id)
  return { eventBookingId, alexPlace: alexPlace as string }
}
const EVENT_DETAILS = { eventId: ID.event, startsAt: '2026-12-01T19:00:00.000Z', endsAt: '2026-12-01T21:00:00.000Z', capacity: 10, access: 'public', publicReleaseAt: null, pricePublic: 40, pricePreHerd: 30, priceHerd: 20, refundCutoffAt: '2026-11-30T19:00:00.000Z' }
/** Staff's edit of the event's details, as the page sends them: everything as it was but `more`. */
const editEvent = async ({ call }: ScenarioContext, more: Record<string, unknown>) => {
  const answer = (await call('setEventDetails', { ...EVENT_DETAILS, ...more })) as Record<string, unknown>
  if (answer['updated'] !== true) throw new Error(`The edit failed: ${JSON.stringify(answer)}`)
  tick()
}

// --- The outbox, and what each row makes

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92z2-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
const rowOf = async (key: string): Promise<OutboxRow> => {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return row
}
const composed = async (key: string): Promise<Composed> => composeEmail(db, await rowOf(key), CONFIG)
/** The rows of a kind, in the order they were written (each press here is a second after the one before). */
const keysOf = async (kind: string) => (await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE kind = $1 ORDER BY created_at, key', [kind])).map((row) => row.key)
const detailsOf = async (key: string) => (await rowOf(key)).details as Record<string, unknown>
/** A row as the sender leaves it once its email has gone (drain.ts). */
const sent = async (key: string) => markEmailSent(db, (await rowOf(key)).id, 'w92z2-test')

const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
const unfolded = (file: string | undefined): string => (file ?? '').replace(/\r\n[ \t]/g, '')
/** What a row makes: nothing (and why), or its email's subject, its lines from the greeting to the footer, and its calendar file's fields. */
async function made(key: string) {
  const result = await composed(key)
  if (result.kind !== 'email') return result
  const all = linesOf(result.email.text)
  const from = all.findIndex((line) => line.startsWith('Hi '))
  const to = all.findIndex((line) => line.startsWith('View your booking ') || line.startsWith('If you have any questions'))
  const file = unfolded(result.email.attachments.find((one) => one.contentType.startsWith('text/calendar'))?.content)
  const field = (name: string) => new RegExp(`\\r\\n${name}:([^\\r\\n]*)`).exec(file)?.[1] ?? null
  return { kind: 'email' as const, to: result.email.to, subject: result.email.subject, title: all[1], lines: all.slice(from, to), file: { method: field('METHOD'), uid: field('UID'), sequence: field('SEQUENCE'), start: field('DTSTART'), end: field('DTEND') } }
}
const STORE_CREDIT_NOTE = 'Store credit never expires and can be used on anything at checkout.'

// ---------------------------------------------------------------------------------------------------------------------

describe('M-two-moves (sessions): a move’s email is built from the oldest change not yet emailed to that person', () => {
  it('two desk moves inside one 5-minute send (the audit’s run): the first row ends with nothing sent; the second says where the booking was when they were last told, and the £11 the first gave to store credit', async () => {
    await run('two-desk-moves', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      expect(await deskMove(context, bookingId, ID.laterPublicSession, { refundMethod: 'credit', figures: { amountDue: -11 } })).toMatchObject({ moved: true })
      expect(await deskMove(context, bookingId, ID.session)).toMatchObject({ moved: true })
      const [first, second] = await keysOf('booking_moved')
      const [guestFirst, guestSecond] = await keysOf('guest_booking_moved')
      // Each row says which move of the booking it is, from the second on (a first move's row is as it always was).
      expect([(await detailsOf(first as string))['move'], (await detailsOf(second as string))['move']]).toEqual([
        { to: ID.laterPublicSession, from: ID.peakSession, paid: '0.00', storeCredit: '11.00', credit: null },
        { to: ID.session, from: ID.laterPublicSession, revision: 2, paid: '0.00', storeCredit: '0.00', credit: null },
      ])
      expect([(await detailsOf(guestFirst as string))['move'], (await detailsOf(guestSecond as string))['move']]).toEqual([
        { to: ID.laterPublicSession, from: ID.peakSession },
        { to: ID.session, from: ID.laterPublicSession, revision: 2 },
      ])

      expect(await made(first as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
      expect(await made(second as string)).toMatchObject({
        kind: 'email',
        to: 'sam@example.com',
        subject: 'Your booking has moved',
        lines: [
          'Hi Sam, your booking at the Paddock has moved to a new time.',
          'Your new time:',
          'Sauna',
          '10:00 - Thursday 12 November - 60 min',
          '2 people',
          'It was:',
          '18:00 - Saturday 14 November - 60 min',
          'What you get back:',
          '£11 added to your store credit',
          STORE_CREDIT_NOTE,
        ],
        file: { method: 'PUBLISH', uid: `booking-${bookingId}@thepaddockwellnessclub.co.uk`, sequence: '2', start: '20261112T100000Z' },
      })
      expect(await made(guestFirst as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
      expect(await made(guestSecond as string)).toMatchObject({
        kind: 'email',
        to: 'alex@example.com',
        lines: [expect.stringMatching(/^Hi Alex, /), 'Your new time:', 'Sauna', '10:00 - Thursday 12 November - 60 min', 'It was:', '18:00 - Saturday 14 November - 60 min'],
        file: { sequence: '2', start: '20261112T100000Z' },
      })
      // The second row composed first (a sender that took them the other way round): the same email, and the first still ends unsent.
      expect((await made(second as string)).kind).toBe('email')
      expect(await made(first as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
    })
  })

  it('the first move’s email went before the second move: the second says the time that email told them, and none of its money again', async () => {
    await run('first-move-sent', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      await deskMove(context, bookingId, ID.laterPublicSession, { refundMethod: 'credit', figures: { amountDue: -11 } })
      const [first] = await keysOf('booking_moved')
      const [guestFirst] = await keysOf('guest_booking_moved')
      expect(await made(first as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['10:00 - Friday 20 November - 60 min', 'It was:', '18:00 - Saturday 14 November - 60 min', '£11 added to your store credit']) })
      await sent(first as string)
      await sent(guestFirst as string)
      await deskMove(context, bookingId, ID.session)
      const second = (await keysOf('booking_moved'))[1] as string
      const guestSecond = (await keysOf('guest_booking_moved'))[1] as string
      expect(await made(second)).toMatchObject({
        kind: 'email',
        lines: ['Hi Sam, your booking at the Paddock has moved to a new time.', 'Your new time:', 'Sauna', '10:00 - Thursday 12 November - 60 min', '2 people', 'It was:', '10:00 - Friday 20 November - 60 min'],
      })
      expect(await made(guestSecond)).toMatchObject({ kind: 'email', lines: [expect.stringMatching(/^Hi Alex, /), 'Your new time:', 'Sauna', '10:00 - Thursday 12 November - 60 min', 'It was:', '10:00 - Friday 20 November - 60 min'] })
    })
  })

  it('three moves, the first email gone: the third carries the second’s money and the time the first email told them', async () => {
    await run('three-moves', async (context) => {
      const bookingId = await samsSeat(context)
      await deskMove(context, bookingId, ID.laterPublicSession)
      await sent((await keysOf('booking_moved'))[0] as string)
      await deskMove(context, bookingId, ID.peakSession, { payment: { method: 'cash', confirmedCashAmount: 5.5 }, figures: { amountDue: 5.5, toCollect: 5.5 } })
      await deskMove(context, bookingId, ID.session, { refundMethod: 'credit', figures: { amountDue: -5.5 } })
      const [, second, third] = await keysOf('booking_moved')
      expect(await made(second as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
      expect(await made(third as string)).toMatchObject({
        kind: 'email',
        lines: [
          'Hi Sam, your booking at the Paddock has moved to a new time.',
          'Your new time:',
          'Sauna',
          '10:00 - Thursday 12 November - 60 min',
          '1 person',
          'It was:',
          '10:00 - Friday 20 November - 60 min',
          'What you paid:',
          '£5.50',
          'What you get back:',
          '£5.50 added to your store credit',
          STORE_CREDIT_NOTE,
        ],
        file: { sequence: '3' },
      })
    })
  })

  it('there and back with no money moved: nothing is sent for either move, to the customer or the guest (`moved_back`)', async () => {
    await run('there-and-back', async (context) => {
      const bookingId = await samsTwo(context)
      await deskMove(context, bookingId, ID.laterPublicSession)
      await deskMove(context, bookingId, ID.session)
      for (const kind of ['booking_moved', 'guest_booking_moved']) {
        const [first, second] = await keysOf(kind)
        expect([await made(first as string), await made(second as string)], kind).toEqual([
          { kind: 'skip', reason: 'moved_again' },
          { kind: 'skip', reason: 'moved_back' },
        ])
      }
    })
  })

  it('there and back with money moved: the customer is told what they paid and were given back, in words that say it is back where it was; the guest, with no money to tell, nothing', async () => {
    await run('there-and-back-money', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      await deskMove(context, bookingId, ID.laterPublicSession, { refundMethod: 'credit', figures: { amountDue: -11 } })
      await deskMove(context, bookingId, ID.peakSession, { payment: { method: 'cash', confirmedCashAmount: 11 }, figures: { amountDue: 11, toCollect: 11 } })
      const [first, second] = await keysOf('booking_moved')
      expect(await made(first as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
      expect(await made(second as string)).toMatchObject({
        kind: 'email',
        subject: 'Your booking was moved and moved back',
        title: 'YOUR BOOKING WAS MOVED AND MOVED BACK',
        lines: [
          'Hi Sam, your booking at the Paddock was moved and then moved back, so it is at the time it was before.',
          'Your session:',
          'Sauna',
          '18:00 - Saturday 14 November - 60 min',
          '2 people',
          'What you paid:',
          '£11',
          'What you get back:',
          '£11 added to your store credit',
          STORE_CREDIT_NOTE,
        ],
        // The file still goes: a calendar holding the entry takes it back to the time, at the newer revision.
        file: { method: 'PUBLISH', sequence: '2', start: '20261114T180000Z' },
      })
      const [guestFirst, guestSecond] = await keysOf('guest_booking_moved')
      expect([await made(guestFirst as string), await made(guestSecond as string)]).toEqual([
        { kind: 'skip', reason: 'moved_again' },
        { kind: 'skip', reason: 'moved_back' },
      ])
    })
  })

  it('a later move still being paid for at the reader: the earlier move’s email waits; the payment cancelled, it goes, no email lost', async () => {
    await run('move-in-flight', async (context) => {
      const bookingId = await samsSeat(context)
      await deskMove(context, bookingId, ID.laterPublicSession)
      const [first] = await keysOf('booking_moved')
      await deskMove(context, bookingId, ID.peakSession, { payment: { method: 'reader' }, figures: { amountDue: 5.5, toCollect: 5.5 } })
      const [pending] = await db.query<{ id: string }>("SELECT id FROM pending_reader_payments WHERE record_id = $1::uuid AND flow = 'move' AND status = 'pending'", [bookingId])
      // The booking is on Peak while the reader waits, and the move's own emails are owed only once it is paid.
      expect([await sessionOf(bookingId), (await keysOf('booking_moved')).length, typeof pending?.id]).toEqual([ID.peakSession, 1, 'string'])
      // Waiting, with the reason in words (the sender keeps it on the row as its last note: drain.ts).
      expect(await made(first as string)).toEqual({ kind: 'wait', why: 'A later move of this booking is still being paid for or refunded: the email waits for how that ends.' })
      await context.call('cancelReaderPayment', { pendingId: pending?.id })
      expect(await sessionOf(bookingId)).toBe(ID.laterPublicSession)
      expect(await made(first as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['Your new time:', '10:00 - Friday 20 November - 60 min', 'It was:', '10:00 - Thursday 12 November - 60 min']) })
    })
  })

  it('an earlier row being sent at this moment: the later one waits for how it ends, so nothing is told twice', async () => {
    await run('earlier-being-sent', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      await deskMove(context, bookingId, ID.laterPublicSession, { refundMethod: 'credit', figures: { amountDue: -11 } })
      const [first] = await keysOf('booking_moved')
      // As the sender's claim leaves it (outbox.ts, claimOwedEmail): its email may be on its way.
      await db.query("UPDATE email_outbox SET claimed_until = now() + interval '5 minutes', attempts = attempts + 1 WHERE key = $1", [first])
      await deskMove(context, bookingId, ID.session)
      const second = (await keysOf('booking_moved'))[1] as string
      expect(await made(second)).toEqual({ kind: 'wait', why: 'An earlier change’s email is being sent at this moment: this one waits to see whether it went.' })
      await sent(first as string)
      expect(await made(second)).toMatchObject({ kind: 'email', lines: ['Hi Sam, your booking at the Paddock has moved to a new time.', 'Your new time:', 'Sauna', '10:00 - Thursday 12 November - 60 min', '2 people', 'It was:', '10:00 - Friday 20 November - 60 min'] })
    })
  })

  it('rows written before this (no `revision`): read in the order they were written', async () => {
    await run('rows-before', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      await deskMove(context, bookingId, ID.laterPublicSession, { refundMethod: 'credit', figures: { amountDue: -11 } })
      await deskMove(context, bookingId, ID.session)
      await db.query("UPDATE email_outbox SET details = details #- '{move,revision}' WHERE kind IN ('booking_moved', 'guest_booking_moved')")
      const [first, second] = await keysOf('booking_moved')
      expect(await made(first as string)).toEqual({ kind: 'skip', reason: 'moved_again' })
      expect(await made(second as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['It was:', '18:00 - Saturday 14 November - 60 min', '£11 added to your store credit']) })
    })
  })
})

describe('M-two-moves (events): an event’s moved email says the time they were last told', () => {
  it('there and back (19:00, 20:00, 19:00, as staff correcting a slip): nothing is sent, to the booker or the attendee', async () => {
    await run('event-there-and-back', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      await editEvent(context, {})
      for (const key of [`event_moved:${eventBookingId}`, `guest_event_moved:${alexPlace}`]) {
        expect([await made(`${key}:1`), await made(`${key}:2`)], key).toEqual([
          { kind: 'skip', reason: 'moved_again' },
          { kind: 'skip', reason: 'moved_back' },
        ])
      }
    })
  })

  it('two changes inside one send: "It was" is the time before the first; the first sent before the second, it is the time that email told them', async () => {
    await run('event-two-changes', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      await editEvent(context, { startsAt: '2026-12-02T18:30:00.000Z', endsAt: '2026-12-02T20:30:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:1`)).toEqual({ kind: 'skip', reason: 'moved_again' })
      // A change of the start keeps the words it had, with the start alone on each line.
      expect(await made(`event_moved:${eventBookingId}:2`)).toMatchObject({
        kind: 'email',
        subject: 'Your event has moved',
        lines: ['Hi Sam, your event at the Paddock has moved to a new time.', 'Your new time:', 'Full Moon Sauna', '18:30 - Wednesday 2 December', '2 people', 'It was:', '19:00 - Tuesday 1 December'],
        file: { method: 'PUBLISH', sequence: '2', start: '20261202T183000Z', end: '20261202T203000Z' },
      })
      expect(await made(`guest_event_moved:${alexPlace}:2`)).toMatchObject({
        kind: 'email',
        subject: 'Your event at The Paddock has moved',
        lines: ['Hi Alex, the event Sam Test booked you on has moved to a new time.', 'Your new time:', 'Full Moon Sauna', '18:30 - Wednesday 2 December', 'It was:', '19:00 - Tuesday 1 December'],
      })
    })
    await run('event-first-sent', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:1`)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['20:00 - Tuesday 1 December', 'It was:', '19:00 - Tuesday 1 December']) })
      await sent(`event_moved:${eventBookingId}:1`)
      await editEvent(context, { startsAt: '2026-12-02T18:30:00.000Z', endsAt: '2026-12-02T20:30:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:2`)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['18:30 - Wednesday 2 December', 'It was:', '20:00 - Tuesday 1 December']) })
    })
  })

  it('an event’s earlier row being sent at this moment: the later one waits for how it ends, then says the time that email told them', async () => {
    await run('event-earlier-being-sent', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      // A sender has the first row (its claim is open) when the second change is made.
      await db.query("UPDATE email_outbox SET claimed_until = now() + interval '5 minutes', attempts = attempts + 1 WHERE key = $1", [`event_moved:${eventBookingId}:1`])
      await editEvent(context, { startsAt: '2026-12-02T18:30:00.000Z', endsAt: '2026-12-02T20:30:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:2`)).toEqual({ kind: 'wait', why: 'An earlier change’s email is being sent at this moment: this one waits to see whether it went.' })
      await sent(`event_moved:${eventBookingId}:1`)
      expect(await made(`event_moved:${eventBookingId}:2`)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['18:30 - Wednesday 2 December', 'It was:', '20:00 - Tuesday 1 December']) })
    })
  })
})

describe('M-end-only: an event whose finishing time alone changed is told as that, with the end shown', () => {
  it('21:00 to 21:30: words about the finishing time, the end on both lines, and the new file (DTEND moved, SEQUENCE 1); the attendee the same', async () => {
    await run('event-end-only', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await editEvent(context, { endsAt: '2026-12-01T21:30:00.000Z' })
      // The row keeps the end it had, beside the start.
      expect((await detailsOf(`event_moved:${eventBookingId}:1`))['eventMove']).toEqual({ revision: 1, was: '2026-12-01T19:00:00.000Z', wasEnd: '2026-12-01T21:00:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:1`)).toMatchObject({
        kind: 'email',
        to: 'sam@example.com',
        subject: 'Your event’s finishing time has changed',
        title: 'YOUR EVENT’S FINISHING TIME HAS CHANGED',
        lines: [
          'Hi Sam, the finishing time of your event at the Paddock has changed. It starts at the same time as before.',
          'Your new time:',
          'Full Moon Sauna',
          '19:00 - 21:30 - Tuesday 1 December',
          '2 people',
          'It was:',
          '19:00 - 21:00 - Tuesday 1 December',
        ],
        file: { method: 'PUBLISH', uid: `event-${eventBookingId}@thepaddockwellnessclub.co.uk`, sequence: '1', start: '20261201T190000Z', end: '20261201T213000Z' },
      })
      expect(await made(`guest_event_moved:${alexPlace}:1`)).toMatchObject({
        kind: 'email',
        to: 'alex@example.com',
        subject: 'Your event at The Paddock has a new finishing time',
        title: 'YOUR EVENT’S FINISHING TIME HAS CHANGED',
        lines: [
          'Hi Alex, the finishing time of the event Sam Test booked you on has changed. It starts at the same time as before.',
          'Your new time:',
          'Full Moon Sauna',
          '19:00 - 21:30 - Tuesday 1 December',
          'It was:',
          '19:00 - 21:00 - Tuesday 1 December',
        ],
        file: { sequence: '1', end: '20261201T213000Z' },
      })
    })
  })

  it('the end changed and changed back inside one send: nothing is sent; the start and then the end changed: told as a move, from the time before both', async () => {
    await run('event-end-back', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await editEvent(context, { endsAt: '2026-12-01T21:30:00.000Z' })
      await editEvent(context, {})
      expect([await made(`event_moved:${eventBookingId}:1`), await made(`event_moved:${eventBookingId}:2`)]).toEqual([
        { kind: 'skip', reason: 'moved_again' },
        { kind: 'skip', reason: 'moved_back' },
      ])
    })
    await run('event-start-then-end', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:30:00.000Z' })
      expect(await made(`event_moved:${eventBookingId}:2`)).toMatchObject({
        kind: 'email',
        subject: 'Your event has moved',
        lines: ['Hi Sam, your event at the Paddock has moved to a new time.', 'Your new time:', 'Full Moon Sauna', '20:00 - Tuesday 1 December', '2 people', 'It was:', '19:00 - Tuesday 1 December'],
      })
    })
  })

  it('a row written before this (no `wasEnd`): the words it always had', async () => {
    await run('event-row-before', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-01T20:00:00.000Z', endsAt: '2026-12-01T22:00:00.000Z' })
      await db.query("UPDATE email_outbox SET details = details #- '{eventMove,wasEnd}' WHERE kind IN ('event_moved', 'guest_event_moved')")
      expect(await made(`event_moved:${eventBookingId}:1`)).toMatchObject({
        kind: 'email',
        subject: 'Your event has moved',
        lines: ['Hi Sam, your event at the Paddock has moved to a new time.', 'Your new time:', 'Full Moon Sauna', '20:00 - Tuesday 1 December', '2 people', 'It was:', '19:00 - Tuesday 1 December'],
      })
    })
  })
})

describe('N-emails 1: a move made at the desk says so on its rows, and a guest is not told the booker moved it', () => {
  it('the three ways a desk move is owed (the press, the saved card’s payment, the card refund’s finish): each row carries `by: desk`', async () => {
    await run('desk-by-press', async (context) => {
      const bookingId = await samsTwo(context)
      await deskMove(context, bookingId, ID.laterPublicSession)
      const [booker] = await keysOf('booking_moved')
      const [guest] = await keysOf('guest_booking_moved')
      expect(await detailsOf(booker as string)).toEqual({ move: { to: ID.laterPublicSession, from: ID.session, paid: '0.00', storeCredit: '0.00', credit: null }, by: 'desk' })
      expect(await detailsOf(guest as string)).toEqual({ row: 'guest', move: { to: ID.laterPublicSession, from: ID.session }, by: 'desk' })
      expect(await made(guest as string)).toMatchObject({
        kind: 'email',
        subject: 'Your session at The Paddock has moved',
        lines: ['Hi Alex, the booking Sam Test made has moved to a new time.', 'Your new time:', 'Sauna', '10:00 - Friday 20 November - 60 min', 'It was:', '10:00 - Thursday 12 November - 60 min'],
      })
      // The customer's own words are as they were: they never said who moved it.
      expect(await made(booker as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['Hi Sam, your booking at the Paddock has moved to a new time.']) })
      // The same row with no `by`, as a customer's own move online writes it: the booker moved it.
      await db.query("UPDATE email_outbox SET details = details - 'by' WHERE key = $1", [guest])
      expect(await made(guest as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['Hi Alex, Sam Test has moved the booking, so your session is at a new time.']) })
    })
    await run('desk-by-saved-card', async (context) => {
      const bookingId = await samsTwo(context)
      await deskMove(context, bookingId, ID.peakSession, { payment: { method: 'card' }, figures: { amountDue: 11, toCollect: 11 } })
      expect((await db.query<{ by: string | null }>("SELECT details->>'by' AS by FROM email_outbox WHERE kind LIKE '%booking_moved' ORDER BY kind")).map((row) => row.by)).toEqual(['desk', 'desk'])
    })
    await run('desk-by-card-refund', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      await deskMove(context, bookingId, ID.session, { refundMethod: 'card', figures: { amountDue: -11 } })
      expect((await db.query<{ by: string | null; card: string | null }>("SELECT details->>'by' AS by, details->'move'->>'card' AS card FROM email_outbox WHERE kind LIKE '%booking_moved' ORDER BY kind")).map((row) => [row.by, row.card])).toEqual([
        ['desk', '11.00'],
        ['desk', null],
      ])
    })
  })
})

describe('what email/sql.ts writes out for itself (it imports nothing, so these hold it to the rules it copies)', () => {
  it('counts a booking’s moves as its calendar revision is counted, and names a refund claim’s rows as the pipeline does', () => {
    expect(bookingMovesSql('b.id')).toBe(calendarRevisionSql('b.id'))
    const open = MOVE_CLAIM_OPEN('b.id')
    expect(open).toContain(`claimed.action = '${BOOKING_CLAIMS.claimed}' AND claimed.entity_type = '${BOOKING_CLAIMS.entityType}'`)
    expect(open).toContain(`finished.action = '${BOOKING_CLAIMS.finished}' AND finished.entity_type = '${BOOKING_CLAIMS.entityType}'`)
  })
})

describe('N-emails 7: a cheaper desk move to the card whose refund is not yet recorded on the booking', () => {
  const queue = async () => (await queueDueReminders(db, { orderSwitch: 'booking_reminders' })).keys
  const runReconcile = () => reconcile(db, replayStripe.current as FakeStripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })

  it('moved to a session 23 hours away, the refund’s record failing: no reminder is owed for it, before or after reconcile records the refund (W92p D10), and the moved email is owed then', async () => {
    await run('held-cheaper-move', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      at('2026-11-11T11:00:00Z')
      // The card refund goes (Stripe has it), and R2's own write of the move's row is refused: the booking is on its
      // new session with the refund's claim open, as it stays until reconcile.
      const pressed = await whileFailing(db, { table: 'audit_log', event: 'INSERT', when: "NEW.action = 'booking.move'" }, () =>
        deskMove(context, bookingId, ID.session, { refundMethod: 'card', figures: { amountDue: -11 } }).catch((err: unknown) => ({ threw: String(err) }))
      )
      expect(pressed).toMatchObject({ moved: true, held: {} })
      const state = async () => ({
        session: await sessionOf(bookingId),
        moveRows: (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'booking.move' AND entity_id = $1", [bookingId]))[0]?.n,
        claims: (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'booking.refund_claimed' AND entity_id = $1", [bookingId]))[0]?.n,
        finished: (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'booking.refund_finished' AND entity_id = $1", [bookingId]))[0]?.n,
        moved: (await keysOf('booking_moved')).length,
      })
      expect(await state()).toEqual({ session: ID.session, moveRows: 0, claims: 1, finished: 0, moved: 0 })
      at('2026-11-11T11:05:00Z')
      expect(await queue()).toEqual([])
      at('2026-11-11T11:20:00Z')
      expect((await runReconcile()).items.find((item) => item.kind === 'claim')).toMatchObject({ outcome: 'finalised' })
      expect(await state()).toEqual({ session: ID.session, moveRows: 1, claims: 1, finished: 1, moved: 1 })
      // The move reached the session inside 24 hours: no reminder (D10), and its own email says the time.
      expect(await queue()).toEqual([])
      expect(await made((await keysOf('booking_moved'))[0] as string)).toMatchObject({ kind: 'email', lines: expect.arrayContaining(['10:00 - Thursday 12 November - 60 min', '£11 back to your card']) })
    })
  })

  it('a booking not being moved keeps its reminder: owed 24 hours before, as before', async () => {
    await run('reminder-as-before', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${alexs}:2026-11-12T10:00`])
    })
  })

  // Two planted bugs no test caught: a reminder is held back only by a MOVE's claim, and only while that claim is open.
  /** The booking's refund claims: what each is for, and whether its finished row is written. */
  const claimsOf = (bookingId: string) =>
    db.query<{ kind: string; finished: boolean }>(
      `SELECT claimed.details->>'kind' AS kind,
              EXISTS (SELECT 1 FROM audit_log finished
                       WHERE finished.action = 'booking.refund_finished' AND finished.entity_id = claimed.entity_id AND finished.details->>'claimId' = claimed.id::text) AS finished
         FROM audit_log claimed
        WHERE claimed.action = 'booking.refund_claimed' AND claimed.entity_id = $1`,
      [bookingId]
    )

  it('a cheaper move to the card recorded days before: its claim finished, the reminder is owed when it is due, for the new time', async () => {
    await run('cheaper-move-then-reminder', async (context) => {
      const bookingId = await samsTwo(context, ID.peakSession)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect(await deskMove(context, bookingId, ID.session, { refundMethod: 'card', figures: { amountDue: -11 } })).toMatchObject({ moved: true })
      expect(await claimsOf(bookingId)).toEqual([{ kind: 'move', finished: true }])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${alexs}:2026-11-12T10:00`])
    })
  })

  it('a part refund to the card whose record is still to be written: the booking has not moved, so its reminder is owed as before', async () => {
    await run('held-part-refund-keeps-reminder', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      // The card refund goes, and the write that finishes its claim is refused: the claim stays open until reconcile.
      await whileFailing(db, { table: 'audit_log', event: 'INSERT', when: "NEW.action = 'booking.refund_finished'" }, () =>
        context.call('refundBooking', { bookingId, refundMethod: 'card', amount: 5, reason: 'A towel was missing.' }).catch((err: unknown) => ({ threw: String(err) }))
      )
      expect(await claimsOf(bookingId)).toEqual([{ kind: 'part_refund', finished: false }])
      expect(await sessionOf(bookingId)).toBe(ID.session)
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${alexs}:2026-11-12T10:00`])
    })
  })
})
