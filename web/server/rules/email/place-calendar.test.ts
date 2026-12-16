import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { cancelAndRefund } from '@/server/rules/bookings/cancel'
import { moveBooking } from '@/server/rules/bookings/move'
import { removeGuest } from '@/server/rules/bookings/remove-guest'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { cancelEventPlaces } from '@/server/rules/events/cancel-places'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { KINDS_050 } from '@/server/rules/testing/migration-050'
import { ID, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { readWaiverView, signGuestWaiver } from '@/server/rules/waivers/guest-waiver'
import { placeCalendarFacts } from '@/lib/calendar/ics'

// Brief W92z2 (the W92z audit's M-cal-uid; the brief chose the full fix), on the replay's live schema. Every calendar
// file a guest or an attendee is given carries a UID of their OWN place, `place-<their place's id>@…`: the waiver page's
// Add to calendar, the signed copy, the reminder, the moved email, the cancel. The booker's files keep the booking's
// (`booking-<id>@…`, `event-<event booking>@…`). So a CANCEL for one place can never take another person's entry out of
// a calendar they share (a couple's or a family's one address), nor the entry of the same person added back as a new
// place; and each UID's SEQUENCE only ever goes up (the booking's revision; a cancel's one higher).
// This changes W92q's D3, which gave a guest's files the booking's own UID.
// The replay's clock is 10 Nov 2026 09:00. Sam's seats are on Thursday 12 Nov 10:00 (Sauna); the later session Friday
// 20 Nov 10:00; the event (Full Moon Sauna) Tuesday 1 Dec 19:00-21:00.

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
  // Migration 050's two kinds (a desk removal owes the booker one), whatever the saved schema holds.
  await environment.database.pg.exec(`RESET ROLE; ${KINDS_050} SET ROLE paddock_worker;`)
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
/** Jo shares Alex's address (a couple, or a family, with one email). */
const jo = { name: 'Jo Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const tick = () => vi.setSystemTime(Date.now() + 1000)
const at = (iso: string) => vi.setSystemTime(Date.parse(iso))
async function booked({ call }: ScenarioContext, people: Array<{ name: string; email: string }>): Promise<string> {
  const placed = (await call('createOrder', { customerId: ID.customer, booking: paidSeat(people as never), ...onCard })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  return placed.bookingId
}
const guestRow = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = $2::text', [bookingId, name]))[0]?.id as string

const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
const joAttending = { name: 'Jo Guest', email: 'alex@example.com', isAccountHolder: false }
async function eventFor({ call }: ScenarioContext, attendees: unknown[]): Promise<string> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  return String(placed['eventBookingId'])
}
const placeOf = async (eventBookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid AND name = $2::text', [eventBookingId, name]))[0]?.id as string
const EVENT_DETAILS = { eventId: ID.event, startsAt: '2026-12-01T19:00:00.000Z', endsAt: '2026-12-01T21:00:00.000Z', capacity: 10, access: 'public', publicReleaseAt: null, pricePublic: 40, pricePreHerd: 30, priceHerd: 20, refundCutoffAt: '2026-11-30T19:00:00.000Z' }
async function editEvent({ call }: ScenarioContext, more: Record<string, unknown>): Promise<void> {
  const answer = (await call('setEventDetails', { ...EVENT_DETAILS, ...more })) as Record<string, unknown>
  if (answer['updated'] !== true) throw new Error(`The edit failed: ${JSON.stringify(answer)}`)
  tick()
}

/** Staff's Remove Guest as the dialog presses it: the quote, then the removal with the amount quoted. */
async function removeAtTheDesk(context: Context, guestId: string, refundMethod?: 'card' | 'credit') {
  const quoted = await removeGuest(db, guestId, {}, context.staff)
  const amount = quoted.quote?.refundAmount ?? 0
  const answer = await removeGuest(db, guestId, { confirmedRefundAmount: amount, ...(amount > 0 && refundMethod ? { refundMethod } : {}) }, context.staff)
  tick()
  return answer
}
const deskMove = async (context: Context, bookingId: string, newSessionId: string) => {
  await moveBooking(db, bookingId, { newSessionId, confirmed: true, figures: { amountDue: 0 } } as never, context.staff as never)
  tick()
}
const signNow = (kind: 'guest' | 'attendee', rowId: string) => signGuestWaiver(db, { kind, rowId }, { waiverVersion: async () => 'v1', requestId: crypto.randomUUID(), pageVersion: 'v1' })
const queue = async () => (await queueDueReminders(db, { orderSwitch: 'booking_reminders' })).keys

// --- What the tests read

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92z2-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
async function emailOf(key: string): Promise<ComposedEmail> {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  const made = await composeEmail(db, row, CONFIG)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
/** The one key of a kind about a place or a booking (a moved email's key ends with its move's own id). */
async function keyOf(kind: string, subjectId: string): Promise<string> {
  const keys = (await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE kind = $1 AND subject_id = $2::uuid ORDER BY created_at, key', [kind, subjectId])).map((row) => row.key)
  if (keys.length !== 1) throw new Error(`${kind} about ${subjectId}: ${JSON.stringify(keys)}`)
  return keys[0] as string
}
interface FileFacts {
  to: string
  method: string | null
  uid: string | null
  sequence: string | null
  start: string | null
}
/** An email's one calendar file: who it went to, and what a calendar reads of it. */
function fileOf(email: ComposedEmail): FileFacts {
  const files = email.attachments.filter((one) => one.contentType.startsWith('text/calendar'))
  if (files.length !== 1) throw new Error(`The email to ${email.to} has ${files.length} calendar files.`)
  const text = (files[0]?.content ?? '').replace(/\r\n[ \t]/g, '')
  const field = (name: string) => new RegExp(`\\r\\n${name}:([^\\r\\n]*)`).exec(text)?.[1] ?? null
  return { to: email.to, method: field('METHOD'), uid: field('UID'), sequence: field('SEQUENCE'), start: field('DTSTART') }
}
const fileFor = async (key: string) => fileOf(await emailOf(key))
/** The waiver page's Add to calendar facts for a place (the signed copy's file is made from the same read). */
const pageFacts = async (kind: 'guest' | 'attendee', rowId: string) => (await readWaiverView(db, { kind, rowId })).booking?.calendar ?? null

const DOMAIN = '@thepaddockwellnessclub.co.uk'
const placeUid = (placeId: string) => `place-${placeId}${DOMAIN}`
const bookingUid = (bookingId: string) => `booking-${bookingId}${DOMAIN}`
const eventUid = (eventBookingId: string) => `event-${eventBookingId}${DOMAIN}`

// ---------------------------------------------------------------------------------------------------------------------

describe('M-cal-uid: two people on one booking who share an address', () => {
  it('a session: the desk takes Alex off; the CANCEL that address gets is for Alex’s own entry, and Jo’s files (page, signed copy, reminder) are another entry, which no cancel has touched', async () => {
    await run('uid-shared-address-session', async (context) => {
      const bookingId = await booked(context, [sam, alex, jo])
      const alexs = await guestRow(bookingId, 'Alex Guest')
      const jos = await guestRow(bookingId, 'Jo Guest')
      // Each one's waiver page, before anything: their own entry.
      expect([(await pageFacts('guest', alexs))?.uid, (await pageFacts('guest', jos))?.uid]).toEqual([placeUid(alexs), placeUid(jos)])
      await removeAtTheDesk(context, alexs, 'credit')
      const cancel = await fileFor(`guest_booking_cancelled:${alexs}`)
      expect(cancel).toEqual({ to: 'alex@example.com', method: 'CANCEL', uid: placeUid(alexs), sequence: '1', start: '20261112T100000Z' })
      // Jo is still booked, and is sent everything at the same address afterwards.
      expect(await pageFacts('guest', jos)).toMatchObject({ uid: placeUid(jos), sequence: 0 })
      await signNow('guest', jos)
      const signed = await fileFor(`guest_waiver_signed:${jos}`)
      at('2026-11-11T10:00:00Z')
      await queue()
      const reminder = await fileFor(`guest_booking_reminder:${jos}:2026-11-12T10:00`)
      for (const file of [signed, reminder]) expect(file).toEqual({ to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(jos), sequence: '0', start: '20261112T100000Z' })
      expect([signed.uid, reminder.uid]).not.toContain(cancel.uid)
      // The booker's own reminder is the booking's entry, as before.
      expect(await fileFor(`booking_reminder:${bookingId}:2026-11-12T10:00`)).toMatchObject({ to: 'sam@example.com', method: 'PUBLISH', uid: bookingUid(bookingId), sequence: '0' })
    })
  })

  it('an event: the desk takes Alex’s place off; the CANCEL is for that place’s entry, and Jo’s reminder is Jo’s own', async () => {
    await run('uid-shared-address-event', async (context) => {
      const eventBookingId = await eventFor(context, [samAttending, alexAttending, joAttending])
      const alexPlace = await placeOf(eventBookingId, 'Alex Guest')
      const joPlace = await placeOf(eventBookingId, 'Jo Guest')
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', attendeeIds: [alexPlace], confirmed: { refund: 40 } }, context.staff)
      const cancel = await fileFor(`guest_booking_cancelled:${alexPlace}`)
      expect(cancel).toEqual({ to: 'alex@example.com', method: 'CANCEL', uid: placeUid(alexPlace), sequence: '1', start: '20261201T190000Z' })
      at('2026-11-30T19:00:00Z')
      await queue()
      // W105: the booking's reminder, with its file, goes to a guest who has signed (the waiver to sign goes to one who hasn't).
      await db.query('UPDATE event_attendees SET waiver_accepted = true WHERE id = $1', [joPlace])
      expect(await fileFor(`guest_booking_reminder:${joPlace}:2026-12-01T19:00`)).toEqual({ to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(joPlace), sequence: '0', start: '20261201T190000Z' })
      expect(await fileFor(`booking_reminder:${eventBookingId}:2026-12-01T19:00`)).toMatchObject({ to: 'sam@example.com', uid: eventUid(eventBookingId), sequence: '0' })
    })
  })
})

describe('M-cal-uid: a guest taken off and added back', () => {
  it('the CANCEL was for the place that is gone; the new place’s signed copy and reminder are a new entry, which that cancel is not newer than', async () => {
    await run('uid-guest-added-back', async (context) => {
      const bookingId = await booked(context, [sam, alex])
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await removeAtTheDesk(context, alexs, 'credit')
      const cancel = await fileFor(`guest_booking_cancelled:${alexs}`)
      expect(cancel).toMatchObject({ method: 'CANCEL', uid: placeUid(alexs), sequence: '1' })
      const adding = { bookingId, guestName: 'Alex Guest', guestEmail: 'alex@example.com', guestsOver18Confirmed: true }
      await context.call('addBookingGuest', adding)
      await context.call('addBookingGuest', { ...adding, payment: { method: 'card' } })
      tick()
      const alexAgain = await guestRow(bookingId, 'Alex Guest')
      expect(alexAgain).not.toBe(alexs)
      await signNow('guest', alexAgain)
      const signed = await fileFor(`guest_waiver_signed:${alexAgain}`)
      at('2026-11-11T10:00:00Z')
      await queue()
      const reminder = await fileFor(`guest_booking_reminder:${alexAgain}:2026-11-12T10:00`)
      for (const file of [signed, reminder]) expect(file).toMatchObject({ to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexAgain), sequence: '0' })
    })
  })
})

describe('M-cal-uid: all of one person’s files are one entry, its SEQUENCE only going up', () => {
  it('a session guest: the page 0, the signed copy 0, the desk’s move 1 (the new time), the reminder 1, the cancel 2; the booker’s the same numbers on the booking’s own entry', async () => {
    await run('uid-one-guest-session', async (context) => {
      const bookingId = await booked(context, [sam, alex])
      const alexs = await guestRow(bookingId, 'Alex Guest')
      const page = await pageFacts('guest', alexs)
      expect(page).toMatchObject({ uid: placeUid(alexs), sequence: 0, startsAt: '2026-11-12T10:00:00+00:00' })
      await signNow('guest', alexs)
      const signed = await fileFor(`guest_waiver_signed:${alexs}`)
      await deskMove(context, bookingId, ID.laterPublicSession)
      const moved = await fileFor(await keyOf('guest_booking_moved', alexs))
      const samsMoved = await fileFor(await keyOf('booking_moved', bookingId))
      expect(await pageFacts('guest', alexs)).toMatchObject({ uid: placeUid(alexs), sequence: 1, startsAt: '2026-11-20T10:00:00+00:00' })
      at('2026-11-19T10:00:00Z')
      await queue()
      const reminder = await fileFor(`guest_booking_reminder:${alexs}:2026-11-20T10:00`)
      const samsReminder = await fileFor(`booking_reminder:${bookingId}:2026-11-20T10:00`)
      at('2026-11-19T12:00:00Z')
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 40 }, clubCancelled: true }, context.staff)
      const cancelled = await fileFor(`guest_booking_cancelled:${alexs}`)
      const samsCancelled = await fileFor(`booking_cancelled:${bookingId}`)
      expect([signed, moved, reminder, cancelled]).toEqual([
        { to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexs), sequence: '0', start: '20261112T100000Z' },
        { to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexs), sequence: '1', start: '20261120T100000Z' },
        { to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexs), sequence: '1', start: '20261120T100000Z' },
        { to: 'alex@example.com', method: 'CANCEL', uid: placeUid(alexs), sequence: '2', start: '20261120T100000Z' },
      ])
      expect([samsMoved, samsReminder, samsCancelled]).toEqual([
        { to: 'sam@example.com', method: 'PUBLISH', uid: bookingUid(bookingId), sequence: '1', start: '20261120T100000Z' },
        { to: 'sam@example.com', method: 'PUBLISH', uid: bookingUid(bookingId), sequence: '1', start: '20261120T100000Z' },
        { to: 'sam@example.com', method: 'CANCEL', uid: bookingUid(bookingId), sequence: '2', start: '20261120T100000Z' },
      ])
    })
  })

  it('an event attendee: the page 0, the event’s new time 1, the reminder 1, the cancel 2; the booker’s the same numbers on the event booking’s own entry', async () => {
    await run('uid-one-attendee-event', async (context) => {
      const eventBookingId = await eventFor(context, [samAttending, alexAttending])
      const alexPlace = await placeOf(eventBookingId, 'Alex Guest')
      expect(await pageFacts('attendee', alexPlace)).toMatchObject({ uid: placeUid(alexPlace), sequence: 0, startsAt: '2026-12-01T19:00:00+00:00' })
      // The cut-off stays ahead of the cancel below (a cancel after it asks for a reason).
      await editEvent(context, { startsAt: '2026-12-02T18:30:00.000Z', endsAt: '2026-12-02T20:30:00.000Z', refundCutoffAt: '2026-12-02T12:00:00.000Z' })
      const moved = await fileFor(await keyOf('guest_event_moved', alexPlace))
      const samsMoved = await fileFor(await keyOf('event_moved', eventBookingId))
      expect(await pageFacts('attendee', alexPlace)).toMatchObject({ uid: placeUid(alexPlace), sequence: 1 })
      at('2026-12-01T18:30:00Z')
      await queue()
      // W105: the booking's reminder, with its file, goes to a guest who has signed.
      await db.query('UPDATE event_attendees SET waiver_accepted = true WHERE id = $1', [alexPlace])
      const reminder = await fileFor(`guest_booking_reminder:${alexPlace}:2026-12-02T18:30`)
      const samsReminder = await fileFor(`booking_reminder:${eventBookingId}:2026-12-02T18:30`)
      at('2026-12-01T19:00:00Z')
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', confirmed: { refund: 80 } }, context.staff)
      const cancelled = await fileFor(`guest_booking_cancelled:${alexPlace}`)
      const samsCancelled = await fileFor(`event_booking_cancelled:${eventBookingId}`)
      expect([moved, reminder, cancelled]).toEqual([
        { to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexPlace), sequence: '1', start: '20261202T183000Z' },
        { to: 'alex@example.com', method: 'PUBLISH', uid: placeUid(alexPlace), sequence: '1', start: '20261202T183000Z' },
        { to: 'alex@example.com', method: 'CANCEL', uid: placeUid(alexPlace), sequence: '2', start: '20261202T183000Z' },
      ])
      expect([samsMoved, samsReminder, samsCancelled]).toEqual([
        { to: 'sam@example.com', method: 'PUBLISH', uid: eventUid(eventBookingId), sequence: '1', start: '20261202T183000Z' },
        { to: 'sam@example.com', method: 'PUBLISH', uid: eventUid(eventBookingId), sequence: '1', start: '20261202T183000Z' },
        { to: 'sam@example.com', method: 'CANCEL', uid: eventUid(eventBookingId), sequence: '2', start: '20261202T183000Z' },
      ])
    })
  })
})

describe('M-cal-uid: placeCalendarFacts (lib/calendar/ics.ts)', () => {
  it('the place’s own UID at the booking’s domain; the title, the times and the SEQUENCE kept', () => {
    const facts = { uid: 'booking-7f1c@thepaddockwellnessclub.co.uk', title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: null, sequence: 3 }
    expect(placeCalendarFacts(facts, 'ab12')).toEqual({ ...facts, uid: 'place-ab12@thepaddockwellnessclub.co.uk' })
    expect(placeCalendarFacts({ ...facts, uid: 'no-domain' }, 'ab12').uid).toBe('place-ab12')
  })
})

describe('M-cal-uid: a place with no entry of its own keeps the booking’s', () => {
  it('a guest with the booker’s address (in any case, spaces round it), or with none: the page and the signed copy are the booking’s entry, which the booker’s own files change', async () => {
    await run('uid-bookers-address', async (context) => {
      const bookingId = await booked(context, [sam, alex])
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query("UPDATE booking_guests SET guest_email = ' SAM@Example.com ' WHERE id = $1::uuid", [alexs])
      expect((await pageFacts('guest', alexs))?.uid).toBe(bookingUid(bookingId))
      await signNow('guest', alexs)
      expect(await fileFor(`guest_waiver_signed:${alexs}`)).toMatchObject({ to: 'SAM@Example.com', method: 'PUBLISH', uid: bookingUid(bookingId), sequence: '0' })
      await db.query('UPDATE booking_guests SET guest_email = NULL WHERE id = $1::uuid', [alexs])
      expect((await pageFacts('guest', alexs))?.uid).toBe(bookingUid(bookingId))
      // The same for an attendee's place.
      const eventBookingId = await eventFor(context, [samAttending, alexAttending])
      const alexPlace = await placeOf(eventBookingId, 'Alex Guest')
      expect((await pageFacts('attendee', alexPlace))?.uid).toBe(placeUid(alexPlace))
      await db.query("UPDATE event_attendees SET email = 'sam@EXAMPLE.com' WHERE id = $1::uuid", [alexPlace])
      expect((await pageFacts('attendee', alexPlace))?.uid).toBe(eventUid(eventBookingId))
      await db.query("UPDATE event_attendees SET email = '  ' WHERE id = $1::uuid", [alexPlace])
      expect((await pageFacts('attendee', alexPlace))?.uid).toBe(eventUid(eventBookingId))
    })
  })
})
