import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { POST as stopRoute } from '@/app/api/v1/shop/reminders/stop/route'
import { signRemindersLinkWith, signWaiverLinkWith } from '@/server/http/link-token'
import { cancelAndRefund } from '@/server/rules/bookings/cancel'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { queueDueReminders, stopReminders } from '@/server/rules/email/reminders'
import { queueDueEmails } from '@/server/rules/email/due-emails'
import { cancelEventPlaces } from '@/server/rules/events/cancel-places'
import { problemsOf } from '@/server/rules/testing/ics-problems'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { EMAILS_FROM_SQL } from '@/server/rules/testing/outbox-emails'
import { ID, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W92p item 1 (WQ261): the booking reminder, 24 hours before, written by the 5-minute schedule (email/reminders.ts)
// and made when it is sent (compose.ts); and item 4: an event whose time staff change emails each attendee its new time
// (catalog/events.ts, email/change-emails.ts). On the replay's live schema, which carries migration 049 (not applied live).
// The replay's clock is 10 Nov 2026 09:00 (London is on GMT in November: its wall clock is UTC's). Sam's £20 seat is on
// 12 Nov 10:00 (Sauna); Peak is 14 Nov 18:00; the later session 20 Nov 10:00; the event (Full Moon Sauna) 1 Dec 19:00.

vi.setConfig({ testTimeout: 120_000 })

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

type Context = ScenarioContext & { staff: { actor: { type: 'staff'; id: string }; requestId: string; stripe: () => never; canIssueRefunds: true } }
const run = (name: string, steps: (context: Context) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w92p-${name}`,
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

// --- The bookings

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const at = (iso: string) => vi.setSystemTime(Date.parse(iso))
const booked = async ({ call }: ScenarioContext, order: Record<string, unknown>) => {
  const placed = (await call('createOrder', { customerId: ID.customer, ...order })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  vi.setSystemTime(Date.now() + 1000)
  return placed.bookingId
}
/** Sam and Alex, £40, on the saved card, at 12 Nov 10:00 (or another session). */
const samsTwo = (context: ScenarioContext, sessionId: string = ID.session) => booked(context, { booking: { ...paidSeat([sam, alex]), sessionId }, ...onCard })
const guestRow = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = $2::text', [bookingId, name]))[0]?.id as string
const madeBy = async (bookingId: string) => (await db.query<{ id: string }>("SELECT order_id AS id FROM order_line_items WHERE booking_id = $1::uuid AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.id

const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
async function samsEvent({ call }: ScenarioContext): Promise<{ eventBookingId: string; alexPlace: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [samAttending, alexAttending] }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  vi.setSystemTime(Date.now() + 1000)
  const eventBookingId = String(placed['eventBookingId'])
  const [, alexPlace] = (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid ORDER BY created_at, id', [eventBookingId])).map((row) => row.id)
  return { eventBookingId, alexPlace: alexPlace as string }
}
/** The event's edit dialog's fields as seeded (1 Dec 19:00 to 21:00), with `more` changed. */
const EVENT_DETAILS = { eventId: ID.event, startsAt: '2026-12-01T19:00:00.000Z', endsAt: '2026-12-01T21:00:00.000Z', capacity: 10, access: 'public', publicReleaseAt: null, pricePublic: 40, pricePreHerd: 30, priceHerd: 20, refundCutoffAt: '2026-11-30T19:00:00.000Z' }
const editEvent = async ({ call }: ScenarioContext, more: Record<string, unknown>) => {
  const answer = (await call('setEventDetails', { ...EVENT_DETAILS, ...more })) as Record<string, unknown>
  if (answer['updated'] !== true) throw new Error(`The edit failed: ${JSON.stringify(answer)}`)
  vi.setSystemTime(Date.now() + 1000)
}

// --- What the tests read

const ON = { orderSwitch: 'booking_reminders' }
const CLOSE_SQL =
  "UPDATE customers SET closed_at = $2::timestamptz, closed_email = email, email = 'closed-' || id || '@closed.invalid', closed_auth_user_id = auth_user_id, auth_user_id = NULL WHERE id = $1"
const queue = async () => (await queueDueReminders(db, ON)).keys
interface Owed {
  key: string
  kind: string
  recipient: string | null
  order_id: string | null
  subject_id: string | null
  details: Record<string, unknown>
}
const owed = (like: string) => db.query<Owed>('SELECT key, kind, recipient, order_id, subject_id, details FROM email_outbox WHERE kind LIKE $1 ORDER BY kind, key', [like])

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92p-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
const rowOf = async (key: string): Promise<OutboxRow> => {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return row
}
const composed = async (key: string) => composeEmail(db, await rowOf(key), CONFIG)
async function emailOf(key: string): Promise<ComposedEmail> {
  const made = await composed(key)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
/** With W92P_EMAILS_OUT set (a folder), the email's HTML is kept there as `<name>.html`, for the report's pictures. */
function preview(name: string, email: ComposedEmail): void {
  const folder = process.env.W92P_EMAILS_OUT
  if (folder) writeFileSync(path.join(folder, `${name}.html`), email.html)
}
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
const unfolded = (file: string | undefined): string => (file ?? '').replace(/\r\n[ \t]/g, '')
const PUBLISH = 'text/calendar; charset=utf-8; method=PUBLISH'
const bookingUid = (bookingId: string) => `booking-${bookingId}@thepaddockwellnessclub.co.uk`
const eventUid = (eventBookingId: string) => `event-${eventBookingId}@thepaddockwellnessclub.co.uk`
/** W92z2 (M-cal-uid): a guest's or an attendee's files are their own place's entry, never the booking's. */
const placeUid = (placeId: string) => `place-${placeId}@thepaddockwellnessclub.co.uk`
/** The one file an email attaches: published, to the spec at `sequence`, with these lines. */
function oneFile(email: ComposedEmail, sequence: number, lines: string[]): void {
  expect(email.attachments.map((file) => file.contentType)).toEqual([PUBLISH])
  const content = email.attachments[0]?.content ?? ''
  expect(problemsOf(content, sequence)).toEqual([])
  for (const line of lines) expect(unfolded(content)).toContain(`\r\n${line}\r\n`)
}

// ---------------------------------------------------------------------------------------------------------------------

describe('W92p item 1: who is owed a reminder, and when', () => {
  it('a session booked days ahead: 24 hours before, the booker and the guest each owed one, not a minute earlier, and once', async () => {
    await run('reminder-session', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T09:59:00Z')
      expect(await queue()).toEqual([])
      at('2026-11-11T10:00:00Z')
      const keys = [`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${alexs}:2026-11-12T10:00`]
      expect(await queue()).toEqual(keys)
      const order = await madeBy(bookingId)
      expect(await owed('%reminder')).toEqual([
        { key: keys[0], kind: 'booking_reminder', recipient: 'sam@example.com', order_id: order, subject_id: bookingId, details: { reminder: { kind: 'session', start: '2026-11-12T10:00' } } },
        { key: keys[1], kind: 'guest_booking_reminder', recipient: 'alex@example.com', order_id: order, subject_id: alexs, details: { row: 'guest', reminder: { kind: 'session', start: '2026-11-12T10:00' } } },
      ])
      // Once: every later run until the start writes nothing more; none after it.
      for (const later of ['2026-11-11T10:05:00Z', '2026-11-12T09:55:00Z', '2026-11-12T10:05:00Z']) {
        at(later)
        expect(await queue(), later).toEqual([])
      }
      expect(await owed('%reminder')).toHaveLength(2)
    })
  })

  it('a booking made less than 24 hours before its session gets none; nor does a guest added inside the 24 hours', async () => {
    await run('reminder-late-booking', async (context) => {
      at('2026-11-11T10:01:00Z')
      const bookingId = await samsTwo(context)
      at('2026-11-11T10:05:00Z')
      expect(await queue()).toEqual([])
      expect(await owed('%reminder')).toEqual([])
      expect(bookingId).toBeTruthy()
    })
    await run('reminder-late-guest', async (context) => {
      const bookingId = await samsTwo(context)
      // A guest whose place was made after 24 hours before (as Add Guest would make it): the booker's and Alex's only.
      await db.query("INSERT INTO booking_guests (booking_id, guest_type, guest_name, guest_email, created_at) VALUES ($1::uuid, 'additional_guest', 'Bea Late', 'bea@example.com', '2026-11-11T10:30:00Z')", [bookingId])
      at('2026-11-11T11:00:00Z')
      expect((await queue()).map((key) => key.split(':')[0])).toEqual(['booking_reminder', 'guest_booking_reminder'])
      expect((await owed('%reminder')).map((row) => row.recipient)).toEqual(['sam@example.com', 'alex@example.com'])
    })
  })

  it("the booker's Preferences tick off: none to the booker, the guests still get theirs; turned off after it was owed, it isn't sent", async () => {
    await run('reminder-tick-off', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1', [ID.customer])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`guest_booking_reminder:${await guestRow(bookingId, 'Alex Guest')}:2026-11-12T10:00`])
    })
    await run('reminder-tick-off-later', async (context) => {
      const bookingId = await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      await queue()
      await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1', [ID.customer])
      expect(await composed(`booking_reminder:${bookingId}:2026-11-12T10:00`)).toEqual({ kind: 'skip', reason: 'reminders_off' })
    })
  })

  it('none to a cancelled booking; one cancelled after it was owed is not sent (the booker\'s or the guest\'s)', async () => {
    await run('reminder-cancelled', async (context) => {
      const bookingId = await samsTwo(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 40 } }, context.staff)
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([])
    })
    await run('reminder-cancelled-later', async (context) => {
      const bookingId = await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      const keys = await queue()
      await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [bookingId])
      for (const key of keys) expect(await composed(key), key).toEqual({ kind: 'skip', reason: 'booking_cancelled' })
    })
    await run('reminder-guest-removed-later', async (context) => {
      const bookingId = await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      const [booker, alexs] = await queue()
      await db.query('DELETE FROM booking_guests WHERE id = $1', [await guestRow(bookingId, 'Alex Guest')])
      expect(await composed(alexs as string)).toEqual({ kind: 'skip', reason: 'place_gone' })
      expect((await composed(booker as string)).kind).toBe('email')
    })
  })

  it('a closed account: none to the booker or the guests; closed after it was owed, not sent', async () => {
    await run('reminder-closed', async (context) => {
      await samsTwo(context)
      // As Close my account leaves the record (customers_closed_check): the mark, a made-up address, the old one kept apart.
      await db.query(CLOSE_SQL, [ID.customer, '2026-11-10T12:00:00Z'])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([])
    })
    await run('reminder-closed-later', async (context) => {
      await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      const keys = await queue()
      expect(keys).toHaveLength(2)
      await db.query(CLOSE_SQL, [ID.customer, '2026-11-11T10:01:00Z'])
      for (const key of keys) expect(await composed(key), key).toEqual({ kind: 'skip', reason: 'account_closed' })
    })
  })

  it('a guest who asked for none (any case, any spaces) gets none, on any booking; asked after it was owed, it is not sent; the booker is unaffected', async () => {
    await run('reminder-opted-out', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      const keys = await queue()
      expect(await stopReminders(db, { kind: 'guest', rowId: alexs }, ON)).toBe('stopped')
      // Twice: the same.
      expect(await stopReminders(db, { kind: 'guest', rowId: alexs }, ON)).toBe('stopped')
      expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([{ email: 'alex@example.com' }])
      expect(await composed(keys[1] as string)).toEqual({ kind: 'skip', reason: 'opted_out' })
      expect((await composed(keys[0] as string)).kind).toBe('email')
      // Alex on another booking, typed another way: still none.
      await db.query("UPDATE booking_guests SET guest_email = '  ALEX@Example.com ' WHERE id = $1", [alexs])
      await db.query("UPDATE email_outbox SET key = key || ':old' WHERE kind = 'guest_booking_reminder'")
      expect(await queue()).toEqual([])
    })
    await run('reminder-opt-out-gone', async () => {
      expect(await stopReminders(db, { kind: 'guest', rowId: '10000000-0000-4000-8000-0000000000ff' }, ON)).toBe('no_longer_valid')
      expect(await stopReminders(db, { kind: 'attendee', rowId: '10000000-0000-4000-8000-0000000000ff' }, ON)).toBe('no_longer_valid')
      expect(await stopReminders(db, { kind: 'guest', rowId: '10000000-0000-4000-8000-0000000000ff' }, { orderSwitch: 'lapse_sweep' })).toBe('off')
      expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([])
    })
  })

  it('a guest with no email, or the booker\'s own, gets none; a Payment needed booking gets none', async () => {
    await run('reminder-no-guest-email', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query("UPDATE booking_guests SET guest_email = '  ' WHERE id = $1", [alexs])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`])
      await db.query("UPDATE booking_guests SET guest_email = ' Sam@Example.com' WHERE id = $1", [alexs])
      expect(await queue()).toEqual([])
    })
    await run('reminder-payment-needed', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query("UPDATE bookings SET status = 'payment_needed' WHERE id = $1", [bookingId])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([])
    })
  })

  // W92z2 (a planted bug no test caught): the booker's own place keeps the address they booked with. Once it is no longer
  // the account's (they changed their email since), only "not a guest's place" stops it being reminded as a guest's, at an
  // address they have left.
  it("the booker's own place never gets a guest's reminder, whatever address is on it (a session's, an event's)", async () => {
    await run('reminder-holders-own-place', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query("UPDATE booking_guests SET guest_email = 'sam.before@example.com' WHERE booking_id = $1::uuid AND guest_type = 'account_holder'", [bookingId])
      expect(await db.query("SELECT guest_email FROM booking_guests WHERE booking_id = $1::uuid AND guest_type = 'account_holder'", [bookingId])).toEqual([{ guest_email: 'sam.before@example.com' }])
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${alexs}:2026-11-12T10:00`])
      expect((await owed('%reminder')).map((row) => row.recipient)).toEqual(['sam@example.com', 'alex@example.com'])
    })
    await run('reminder-holders-own-event-place', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await db.query("UPDATE event_attendees SET email = 'sam.before@example.com' WHERE event_booking_id = $1::uuid AND attendee_type = 'account_holder'", [eventBookingId])
      expect(await db.query("SELECT email FROM event_attendees WHERE event_booking_id = $1::uuid AND attendee_type = 'account_holder'", [eventBookingId])).toEqual([{ email: 'sam.before@example.com' }])
      at('2026-11-30T19:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${eventBookingId}:2026-12-01T19:00`, `guest_booking_reminder:${alexPlace}:2026-12-01T19:00`])
      expect((await owed('%reminder')).map((row) => row.recipient)).toEqual(['sam@example.com', 'alex@example.com'])
    })
  })

  it('the switch not naming `booking_reminders`: nothing read, nothing written', async () => {
    await run('reminder-switch-off', async (context) => {
      await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      expect(await queueDueReminders(db, { orderSwitch: 'lapse_sweep,card_moves' })).toEqual({ ran: false, keys: [] })
      expect(await queueDueReminders(db, { orderSwitch: null })).toEqual({ ran: false, keys: [] })
      expect(await owed('%reminder')).toEqual([])
    })
  })
})

describe('W92p item 1: a moved booking is reminded for its new time, never twice for one time', () => {
  it('moved days ahead: reminded for the new time; the reminder owed for the old time is not sent; its file is the moved one (SEQUENCE 1)', async () => {
    await run('reminder-moved', async (context) => {
      const bookingId = await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      const [old] = await queue()
      at('2026-11-11T10:30:00Z')
      expect(await context.call('moveBooking', { bookingId, newSessionId: ID.laterPublicSession, confirmed: true, figures: { amountDue: 0 } })).toMatchObject({ moved: true })
      expect(await composed(old as string)).toEqual({ kind: 'skip', reason: 'moved' })
      at('2026-11-19T09:59:00Z')
      expect(await queue()).toEqual([])
      at('2026-11-19T10:00:00Z')
      const keys = await queue()
      expect(keys).toEqual([`booking_reminder:${bookingId}:2026-11-20T10:00`, `guest_booking_reminder:${await guestRow(bookingId, 'Alex Guest')}:2026-11-20T10:00`])
      const email = await emailOf(keys[0] as string)
      oneFile(email, 1, [`UID:${bookingUid(bookingId)}`, 'SEQUENCE:1', 'DTSTART:20261120T100000Z', 'DTEND:20261120T110000Z'])
      expect(linesOf(email.text)).toContain('10:00 - Friday 20 November - 60 min')
    })
  })

  it('moved into a session less than 24 hours away: none for it (it reached that time too late)', async () => {
    await run('reminder-moved-late', async (context) => {
      const bookingId = await samsTwo(context, ID.laterPublicSession)
      at('2026-11-11T12:00:00Z')
      expect(await context.call('moveBooking', { bookingId, newSessionId: ID.session, confirmed: true, figures: { amountDue: 0 } })).toMatchObject({ moved: true })
      at('2026-11-11T12:05:00Z')
      expect(await queue()).toEqual([])
    })
  })

  it('moved away and back to a time already reminded: that time is never reminded again (one key per start)', async () => {
    await run('reminder-moved-back', async (context) => {
      const bookingId = await samsTwo(context, ID.laterPublicSession)
      at('2026-11-10T10:00:00Z')
      await context.call('moveBooking', { bookingId, newSessionId: ID.peakSession, confirmed: true, payment: { method: 'cash', confirmedCashAmount: 11 }, figures: { amountDue: 11, toCollect: 11 } })
      at('2026-11-13T18:00:00Z')
      const peak = await queue()
      expect(peak).toEqual([`booking_reminder:${bookingId}:2026-11-14T18:00`, `guest_booking_reminder:${await guestRow(bookingId, 'Alex Guest')}:2026-11-14T18:00`])
      // Its key names the start, so a second run, or a booking that came back to it, writes the same key: never a second.
      const again = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM email_outbox WHERE key LIKE '%:2026-11-14T18:00'")
      expect(again).toEqual([{ n: 2 }])
    })
  })
})

describe('W92p item 1: what the reminder says', () => {
  it("the booker's: the session's name, when, how long, how many; a guest's waiver still to sign; View your booking; Find us; the calendar file (the Add to calendar UID, SEQUENCE 0)", async () => {
    await run('reminder-email-booker', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query("UPDATE booking_guests SET waiver_accepted = true WHERE booking_id = $1 AND guest_type = 'account_holder'", [bookingId])
      at('2026-11-11T10:00:00Z')
      const [key] = await queue()
      const email = await emailOf(key as string)
      expect(email.to).toBe('sam@example.com')
      expect(email.subject).toBe('Your session at The Paddock is tomorrow')
      const lines = linesOf(email.text)
      expect(lines).toEqual(
        expect.arrayContaining([
          'SEE YOU TOMORROW',
          'Hi Sam, this is a reminder of your session at the Paddock tomorrow.',
          'Your session:',
          'Sauna',
          '10:00 - Thursday 12 November - 60 min',
          '2 people',
          '1 of your guests hasn’t signed their waiver yet. You can send them their link again from your booking.',
          `View your booking ${CONFIG.site}/account/bookings/${bookingId}`,
          'Before you arrive:',
          'Find us at:',
          'If you have any questions, you can contact us by replying to this email.',
        ])
      )
      expect(email.html).not.toContain('/reminders/stop')
      preview('01-reminder-booker-session', email)
      oneFile(email, 0, [`UID:${bookingUid(bookingId)}`, 'SEQUENCE:0', 'DTSTART:20261112T100000Z', 'DTEND:20261112T110000Z', 'SUMMARY:Sauna'])
    })
  })

  it("a guest's, once they have signed: their own Don't send me reminders link, which stops them, and no waiver to sign", async () => {
    await run('reminder-email-guest', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      // W105 (item 1): one who hasn't gets the waiver reminder in its place (below).
      await db.query('UPDATE booking_guests SET waiver_accepted = true WHERE id = $1', [alexs])
      at('2026-11-11T10:00:00Z')
      const [, key] = await queue()
      const email = await emailOf(key as string)
      expect([email.to, email.subject]).toEqual(['alex@example.com', 'Your session at The Paddock is tomorrow'])
      const lines = linesOf(email.text)
      expect(lines).toContain('Hi Alex, this is a reminder of the session Sam Test booked you into at the Paddock tomorrow.')
      expect(email.text).not.toContain('/waiver#')
      expect(email.text).not.toContain('signed your waiver')
      const stop = new RegExp(`${CONFIG.site.replaceAll('.', '\\.')}/reminders/stop#(guest\\.${alexs}\\.[A-Za-z0-9._-]+)`).exec(email.text)?.[1]
      expect(stop).toBe(await signRemindersLinkWith('guest', alexs, CONFIG.linkSecret as string, Date.parse((await rowOf(key as string)).created_at)))
      expect(lines.some((line) => line.startsWith('View your booking'))).toBe(false)
      preview('02-reminder-guest-session', email)
      // W92z2 (M-cal-uid): Alex's own place's entry.
      oneFile(email, 0, [`UID:${placeUid(alexs)}`, 'SEQUENCE:0'])
    })
  })
})

describe('W92p item 1: events', () => {
  it("an event booking: the booker's and each attendee's with an email, 24 hours before; a cancelled place, a booker's tick off or a closed account gets none; the event's file (its UID, SEQUENCE 0)", async () => {
    await run('reminder-event', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      at('2026-11-30T18:59:00Z')
      expect(await queue()).toEqual([])
      at('2026-11-30T19:00:00Z')
      const keys = [`booking_reminder:${eventBookingId}:2026-12-01T19:00`, `guest_booking_reminder:${alexPlace}:2026-12-01T19:00`]
      expect(await queue()).toEqual(keys)
      expect((await owed('%reminder')).map((row) => [row.recipient, row.details])).toEqual([
        ['sam@example.com', { reminder: { kind: 'event', start: '2026-12-01T19:00' } }],
        ['alex@example.com', { row: 'attendee', reminder: { kind: 'event', start: '2026-12-01T19:00' } }],
      ])
      const email = await emailOf(keys[0] as string)
      expect(email.subject).toBe('Your event at The Paddock is tomorrow')
      expect(linesOf(email.text)).toEqual(expect.arrayContaining(['Full Moon Sauna', '2 people']))
      preview('03-reminder-booker-event', email)
      oneFile(email, 0, [`UID:${eventUid(eventBookingId)}`, 'SEQUENCE:0', 'DTSTART:20261201T190000Z'])
      // W92z2 (M-cal-uid): the attendee's file is their own place's entry. W105: on the booking reminder, once they have signed.
      await db.query('UPDATE event_attendees SET waiver_accepted = true WHERE id = $1', [alexPlace])
      oneFile(await emailOf(keys[1] as string), 0, [`UID:${placeUid(alexPlace)}`])
    })
    await run('reminder-event-place-cancelled-later', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      at('2026-11-30T19:00:00Z')
      const [booker, alexs] = await queue()
      await db.query('UPDATE event_attendees SET cancelled_at = now() WHERE id = $1', [alexPlace])
      expect(await composed(alexs as string)).toEqual({ kind: 'skip', reason: 'booking_cancelled' })
      expect((await composed(booker as string)).kind).toBe('email')
      expect(booker).toBe(`booking_reminder:${eventBookingId}:2026-12-01T19:00`)
    })
    await run('reminder-event-tick-off', async (context) => {
      const { alexPlace } = await samsEvent(context)
      await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1', [ID.customer])
      at('2026-11-30T19:00:00Z')
      expect(await queue()).toEqual([`guest_booking_reminder:${alexPlace}:2026-12-01T19:00`])
    })
    await run('reminder-event-closed', async (context) => {
      await samsEvent(context)
      await db.query(CLOSE_SQL, [ID.customer, '2026-11-10T12:00:00Z'])
      at('2026-11-30T19:00:00Z')
      expect(await queue()).toEqual([])
    })
    await run('reminder-event-place-cancelled', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await cancelEventPlaces(db, eventBookingId, { attendeeIds: [alexPlace], refund: 'credit', confirmed: { refund: 40 } }, context.staff)
      expect(await db.query('SELECT cancelled_at IS NOT NULL AS gone FROM event_attendees WHERE id = $1', [alexPlace])).toEqual([{ gone: true }])
      at('2026-11-30T19:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${eventBookingId}:2026-12-01T19:00`])
    })
  })
})

// Brief W105 items 1 and 2 (WQ317). One row a guest's place and start, so never two emails; which of the two it is, read as it
// is sent.
describe('W105 item 1: a guest gets one reminder: to sign their waiver while it is unsigned, or the booking’s once it is signed', () => {
  const sign = (place: string, signed = true) => db.query('UPDATE booking_guests SET waiver_accepted = $1, waiver_accepted_at = CASE WHEN $1 THEN now() END WHERE id = $2', [signed, place])
  const WAIVER_SUBJECT = 'Please sign your waiver before your session'
  const REMINDER_SUBJECT = 'Your session at The Paddock is tomorrow'
  /** Each of these begins a line of the email's text (a bullet's after its dot), in this order. */
  function inOrder(email: ComposedEmail, starts: string[]): void {
    const lines = linesOf(email.text).map((line) => line.replace(/^•\s*/, ''))
    let from = 0
    for (const start of starts) {
      const found = lines.findIndex((line, index) => index >= from && line.startsWith(start))
      expect(found, `"${start}" after line ${from} of:\n${lines.join('\n')}`).toBeGreaterThanOrEqual(from)
      from = found + 1
    }
  }
  const linkDate = async (key: string) => Date.parse((await rowOf(key)).created_at)

  it('not signed: the waiver reminder alone, with their own link, and no booking reminder beside it from any part of the schedule', async () => {
    await run('one-reminder-unsigned', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query(EMAILS_FROM_SQL)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      await queue()
      expect((await queueDueEmails(db)).failed).toEqual([])
      const rows = await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE recipient = 'alex@example.com' AND kind LIKE '%reminder'")
      expect(rows).toEqual([{ key: `guest_booking_reminder:${alexs}:2026-11-12T10:00` }])
      const email = await emailOf(rows[0]?.key as string)
      preview('06-guest-unsigned-tomorrow', email)
      expect([email.to, email.subject]).toEqual(['alex@example.com', WAIVER_SUBJECT])
      // W105b (Wayne, 16 Dec 2026): its own opening and button first, then all that the booking reminder carries: what to bring,
      // the address, their own link to stop reminders, and the calendar file (their own place's entry).
      const key = rows[0]?.key as string
      inOrder(email, [
        'YOUR WAIVER STILL NEEDS SIGNING',
        'Hi Alex, your session at the Paddock is tomorrow and you haven’t signed your waiver yet.',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        'Everyone needs to sign one before their session. It only takes a minute.',
        `Sign waiver ${CONFIG.site}/waiver#${await signWaiverLinkWith('guest', alexs, CONFIG.linkSecret as string, await linkDate(key))}`,
        'Before you arrive:',
        'Arrive 10 minutes before your session to check in.',
        'Bring swimwear and a water bottle. Towels and robes can be hired.',
        'Find us at:',
        'The Paddock, Old Town, Hebden Bridge, HX7 8SW',
        'If you have any questions, you can contact us by replying to this email.',
        `Don’t want these reminders? Don’t send me reminders ${CONFIG.site}/reminders/stop#${await signRemindersLinkWith('guest', alexs, CONFIG.linkSecret as string, await linkDate(key))}`,
      ])
      // W106: its sentence is a plain line, as the booking reminder's: no label of its own over it, beside "Before you arrive:".
      const labels = linesOf(email.text).filter((line) => line.endsWith(':'))
      expect(labels).toEqual(['Your session:', 'Before you arrive:', 'Find us at:'])
      oneFile(email, 0, [`UID:${placeUid(alexs)}`, 'SEQUENCE:0', 'DTSTART:20261112T100000Z', 'DTEND:20261112T110000Z', 'SUMMARY:Sauna'])
      // Never once the session has begun.
      at('2026-11-12T10:00:00Z')
      expect(await composed(rows[0]?.key as string)).toEqual({ kind: 'skip', reason: 'started' })
    })
  })

  it('already signed: the booking reminder alone', async () => {
    await run('one-reminder-signed', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query(EMAILS_FROM_SQL)
      await sign(await guestRow(bookingId, 'Alex Guest'))
      at('2026-11-11T10:00:00Z')
      const [, key] = await queue()
      await queueDueEmails(db)
      expect(await db.query("SELECT kind FROM email_outbox WHERE recipient = 'alex@example.com' AND kind LIKE '%reminder'")).toEqual([{ kind: 'guest_booking_reminder' }])
      expect((await emailOf(key as string)).subject).toBe(REMINDER_SUBJECT)
    })
  })

  it('signs between its being owed and its being sent: the booking reminder; signs after it has gone: nothing more', async () => {
    await run('one-reminder-between', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query(EMAILS_FROM_SQL)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      const [, key] = await queue()
      expect((await emailOf(key as string)).subject).toBe(WAIVER_SUBJECT)
      await sign(alexs)
      const signed = await emailOf(key as string)
      expect(signed.subject).toBe(REMINDER_SUBJECT)
      expect(signed.text).not.toContain('/waiver#')
      // Sent as the waiver reminder, then signed: no run owes another.
      await sign(alexs, false)
      await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [key as string])
      await sign(alexs)
      for (const later of ['2026-11-11T10:05:00Z', '2026-11-12T09:55:00Z']) {
        at(later)
        expect(await queue(), later).toEqual([])
        expect((await queueDueEmails(db)).keys.filter((one) => one.includes('reminder')), later).toEqual([])
      }
    })
  })

  it('an event’s guest the same: the waiver reminder while the event asks for a waiver they haven’t signed, or else the booking reminder', async () => {
    await run('one-reminder-event', async (context) => {
      const { alexPlace } = await samsEvent(context)
      at('2026-11-30T19:00:00Z')
      const [, key] = await queue()
      expect(key).toBe(`guest_booking_reminder:${alexPlace}:2026-12-01T19:00`)
      const unsigned = await emailOf(key as string)
      preview('07-guest-unsigned-event', unsigned)
      expect(unsigned.subject).toBe('Please sign your waiver before your event')
      // W105b: an event's the same, in an event's own words.
      inOrder(unsigned, [
        'YOUR WAIVER STILL NEEDS SIGNING',
        'Hi Alex, your event at the Paddock is tomorrow and you haven’t signed your waiver yet.',
        'Your event:',
        'Full Moon Sauna',
        'Everyone needs to sign one before the event. It only takes a minute.',
        `Sign waiver ${CONFIG.site}/waiver#${await signWaiverLinkWith('attendee', alexPlace, CONFIG.linkSecret as string, await linkDate(key as string))}`,
        'Before you arrive:',
        'Arrive 10 minutes before your event starts to check in.',
        'Bring swimwear and a water bottle. Towels and robes can be hired.',
        'Find us at:',
        'The Paddock, Old Town, Hebden Bridge, HX7 8SW',
        'If you have any questions, you can contact us by replying to this email.',
        `Don’t want these reminders? Don’t send me reminders ${CONFIG.site}/reminders/stop#${await signRemindersLinkWith('attendee', alexPlace, CONFIG.linkSecret as string, await linkDate(key as string))}`,
      ])
      oneFile(unsigned, 0, [`UID:${placeUid(alexPlace)}`, 'SEQUENCE:0', 'DTSTART:20261201T190000Z', 'SUMMARY:Full Moon Sauna'])
      await db.query('UPDATE events SET needs_disclaimer = false WHERE id = $1', [ID.event])
      expect((await emailOf(key as string)).subject).toBe('Your event at The Paddock is tomorrow')
    })
  })

  it('a guest who asked for no reminders gets neither, nor one whose own account has them off', async () => {
    await run('one-reminder-opted-out', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      const [, key] = await queue()
      await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('alex@example.com')")
      expect(await composed(key as string)).toEqual({ kind: 'skip', reason: 'opted_out' })
      await db.query('DELETE FROM reminder_opt_outs')
      await db.query("UPDATE booking_guests SET guest_email = 'mo@example.com' WHERE id = $1", [alexs])
      await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1', [ID.member])
      expect(await composed(key as string)).toEqual({ kind: 'skip', reason: 'reminders_off' })
    })
  })

  it('a waiver reminder W104 wrote as a row of its own, still waiting when this goes live, sends nothing: the guest’s one reminder goes by itself', async () => {
    await run('one-reminder-old-row', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      at('2026-11-11T10:00:00Z')
      const old = `guest_waiver_reminder:${alexs}:2026-11-12T10:00`
      await db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient, details) VALUES ($1, 'guest_waiver_reminder', $2::uuid, 'alex@example.com', $3::text::jsonb)", [old, alexs, JSON.stringify({ row: 'guest', reminder: { kind: 'session', start: '2026-11-12T10:00' } })])
      expect(await composed(old)).toEqual({ kind: 'skip', reason: 'one_reminder' })
    })
  })
})

describe('W105 item 2: a reminder sent on the day itself says today', () => {
  it('the booker’s, and a guest’s who has signed: the subject, the title and the line', async () => {
    await run('reminder-today', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query('UPDATE booking_guests SET waiver_accepted = true WHERE booking_id = $1', [bookingId])
      at('2026-11-12T00:30:00Z')
      const [bookers, guests] = await queue()
      const theirs = await emailOf(bookers as string)
      preview('08-reminder-booker-today', theirs)
      expect(theirs.subject).toBe('Your session at The Paddock is today')
      expect(linesOf(theirs.text)).toEqual(expect.arrayContaining(['SEE YOU TODAY', 'Hi Sam, this is a reminder of your session at the Paddock today.']))
      const alexs = await emailOf(guests as string)
      preview('09-reminder-guest-today', alexs)
      expect(alexs.subject).toBe('Your session at The Paddock is today')
      expect(linesOf(alexs.text)).toContain('Hi Alex, this is a reminder of the session Sam Test booked you into at the Paddock today.')
      for (const email of [theirs, alexs]) expect(`${email.subject} ${email.html}`).not.toMatch(/tomorrow/i)
    })
  })

  it('owed the day before and sent after midnight: today; a minute before midnight, tomorrow; an event’s the same', async () => {
    await run('reminder-over-midnight', async (context) => {
      await samsTwo(context)
      at('2026-11-11T10:00:00Z')
      const [key] = await queue()
      at('2026-11-11T23:59:00Z')
      expect((await emailOf(key as string)).subject).toBe('Your session at The Paddock is tomorrow')
      at('2026-11-12T00:00:00Z')
      expect((await emailOf(key as string)).subject).toBe('Your session at The Paddock is today')
    })
    // In summer London's midnight is 23:00 by UTC: the day is London's.
    await run('reminder-over-midnight-in-summer', async (context) => {
      await samsTwo(context)
      await db.query("UPDATE sessions SET start_time = '2027-06-10 10:00:00+00', end_time = '2027-06-10 11:00:00+00' WHERE id = $1", [ID.session])
      at('2027-06-09T22:30:00Z')
      const [key] = await queue()
      expect((await emailOf(key as string)).subject).toBe('Your session at The Paddock is tomorrow')
      at('2027-06-09T23:30:00Z')
      expect((await emailOf(key as string)).subject).toBe('Your session at The Paddock is today')
    })
    await run('reminder-event-today', async (context) => {
      await samsEvent(context)
      at('2026-12-01T09:00:00Z')
      const [key] = await queue()
      expect((await emailOf(key as string)).subject).toBe('Your event at The Paddock is today')
    })
  })

  it('a guest who hasn’t signed, on the day: the waiver reminder says today', async () => {
    await run('waiver-today', async (context) => {
      await samsTwo(context)
      at('2026-11-12T09:30:00Z')
      const [, key] = await queue()
      const email = await emailOf(key as string)
      preview('10-guest-unsigned-today', email)
      expect(linesOf(email.text)).toContain('Hi Alex, your session at the Paddock is today and you haven’t signed your waiver yet.')
    })
  })
})

describe('W92p item 4: an event whose time staff change emails each attendee its new time', () => {
  it("the start moved: the booker's and Alex's, owed by the edit itself, at the event's next revision; the new time and the old; the moved file (same UID, SEQUENCE 1)", async () => {
    await run('event-moved', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await editEvent(context, { startsAt: '2026-12-02T18:30:00.000Z', endsAt: '2026-12-02T20:30:00.000Z' })
      const rows = await owed('%event_moved')
      // W92z2 (M-end-only): the row keeps the end it had too (`wasEnd`), so a change of the end alone can be said.
      const eventMove = { revision: 1, was: '2026-12-01T19:00:00.000Z', wasEnd: '2026-12-01T21:00:00.000Z' }
      expect(rows).toEqual([
        { key: `event_moved:${eventBookingId}:1`, kind: 'event_moved', recipient: 'sam@example.com', order_id: expect.any(String), subject_id: eventBookingId, details: { eventMove } },
        { key: `guest_event_moved:${alexPlace}:1`, kind: 'guest_event_moved', recipient: 'alex@example.com', order_id: expect.any(String), subject_id: alexPlace, details: { row: 'attendee', eventMove } },
      ])
      // The edit's own transaction wrote them.
      const [edit] = await db.query<{ txn: string }>("SELECT xmin::text AS txn FROM audit_log WHERE action = 'event.details_set' ORDER BY at DESC, ctid DESC LIMIT 1")
      expect([...new Set((await db.query<{ txn: string }>("SELECT xmin::text AS txn FROM email_outbox WHERE kind LIKE '%event_moved'")).map((row) => row.txn))]).toEqual([edit?.txn])
      const email = await emailOf(`event_moved:${eventBookingId}:1`)
      expect(email.subject).toBe('Your event has moved')
      const said = linesOf(email.text)
      expect(said).toEqual(expect.arrayContaining(['Hi Sam, your event at the Paddock has moved to a new time.', 'Full Moon Sauna', 'It was:', `View your booking ${CONFIG.site}/account/events/${eventBookingId}`]))
      // The new time, then the old (London's wall clock).
      expect(said.findIndex((line) => line.startsWith('18:30 - Wednesday 2 December'))).toBeLessThan(said.findIndex((line) => line.startsWith('19:00 - Tuesday 1 December')))
      expect(said.some((line) => line.startsWith('19:00 - Tuesday 1 December'))).toBe(true)
      oneFile(email, 1, [`UID:${eventUid(eventBookingId)}`, 'SEQUENCE:1', 'DTSTART:20261202T183000Z', 'DTEND:20261202T203000Z'])
      const guests = await emailOf(`guest_event_moved:${alexPlace}:1`)
      expect(guests.subject).toBe('Your event at The Paddock has moved')
      expect(linesOf(guests.text)).toContain('Hi Alex, the event Sam Test booked you on has moved to a new time.')
      // W92z2 (M-cal-uid): the attendee's moved file is their own place's entry, at the event's revision.
      oneFile(guests, 1, [`UID:${placeUid(alexPlace)}`, 'SEQUENCE:1'])
      preview('04-event-moved-booker', email)
      preview('05-event-moved-guest', guests)
      // Moved again: revision 2 owed; the first edit's emails are not sent (a newer one is owed).
      await editEvent(context, { startsAt: '2026-12-03T18:30:00.000Z', endsAt: '2026-12-03T20:30:00.000Z' })
      expect((await owed('%event_moved')).map((row) => row.key)).toEqual([`event_moved:${eventBookingId}:1`, `event_moved:${eventBookingId}:2`, `guest_event_moved:${alexPlace}:1`, `guest_event_moved:${alexPlace}:2`])
      expect(await composed(`event_moved:${eventBookingId}:1`)).toEqual({ kind: 'skip', reason: 'moved_again' })
      oneFile(await emailOf(`event_moved:${eventBookingId}:2`), 2, ['SEQUENCE:2', 'DTSTART:20261203T183000Z'])
      // The reminder for the new time carries the same revision as the moved email's file.
      at('2026-12-02T18:30:00Z')
      const [reminder] = await queue()
      expect(reminder).toBe(`booking_reminder:${eventBookingId}:2026-12-03T18:30`)
      oneFile(await emailOf(reminder as string), 2, [`UID:${eventUid(eventBookingId)}`, 'SEQUENCE:2'])
    })
  })

  it('an edit that leaves the time as it was (a price, the capacity) owes no email; a cancelled place gets none', async () => {
    await run('event-not-moved', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await editEvent(context, { pricePublic: 45, capacity: 12 })
      expect(await owed('%event_moved')).toEqual([])
      await cancelEventPlaces(db, eventBookingId, { attendeeIds: [alexPlace], refund: 'credit', confirmed: { refund: 40 } }, context.staff)
      await editEvent(context, { endsAt: '2026-12-01T21:30:00.000Z' })
      expect((await owed('%event_moved')).map((row) => row.key)).toEqual([`event_moved:${eventBookingId}:1`])
    })
  })
})

describe("W92p item 1: POST /api/v1/shop/reminders/stop, the guest's Don't send me reminders page", () => {
  const SECRET = 'w92p-the-link-signing-secret-for-these-tests-only'
  /** The route's answer: its status, and the state it says (the envelope's request id left out). */
  const press = async (body: unknown): Promise<{ status: number; body: { ok: boolean; data?: { state: string } } }> => {
    const response = await stopRoute(new Request('https://worker.test/api/v1/shop/reminders/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const answer = (await response.json()) as { ok: boolean; data?: { state: string } }
    return { status: response.status, body: { ok: answer.ok, ...(answer.data ? { data: answer.data } : {}) } }
  }
  const optOuts = () => db.query<{ email: string }>('SELECT email FROM reminder_opt_outs ORDER BY email')

  it('its own link stops reminders to that address (twice: the same); a link changed, of another kind or scope, or for a place gone, writes nothing and says no longer valid; off, nothing', async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    try {
      await run('reminder-stop-route', async (context) => {
        const bookingId = await samsTwo(context)
        const alexs = await guestRow(bookingId, 'Alex Guest')
        const link = await signRemindersLinkWith('guest', alexs, SECRET)
        vi.stubEnv('ORDER_SWITCH', 'lapse_sweep')
        expect(await press({ link })).toEqual({ status: 200, body: { ok: true, data: { state: 'off' } } })
        expect(await optOuts()).toEqual([])
        vi.stubEnv('ORDER_SWITCH', 'booking_reminders')
        // A signature's last character holds two bits nothing reads, so the one changed is in its middle.
        const middle = link.length - 20
        const refused = [
          `${link.slice(0, middle)}${link[middle] === 'A' ? 'B' : 'A'}${link.slice(middle + 1)}`,
          await signWaiverLinkWith('guest', alexs, SECRET),
          await signRemindersLinkWith('attendee', alexs, SECRET),
          await signRemindersLinkWith('guest', '10000000-0000-4000-8000-0000000000ff', SECRET),
          await signRemindersLinkWith('guest', alexs, 'another-secret-that-is-long-enough-to-sign-with'),
          'guest.not-a-link',
        ]
        for (const wrong of refused) expect(await press({ link: wrong }), wrong).toEqual({ status: 200, body: { ok: true, data: { state: 'no_longer_valid' } } })
        expect(await optOuts()).toEqual([])
        expect(await press({ link })).toEqual({ status: 200, body: { ok: true, data: { state: 'stopped' } } })
        expect(await press({ link })).toEqual({ status: 200, body: { ok: true, data: { state: 'stopped' } } })
        expect(await optOuts()).toEqual([{ email: 'alex@example.com' }])
        // Only that address: Sam's own reminder is still owed.
        at('2026-11-11T10:00:00Z')
        expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`])
        // The body is strict and the link bounded.
        expect((await press({ link, more: true })).status).toBe(400)
        expect((await press({ link: 'x'.repeat(201) })).status).toBe(400)
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
