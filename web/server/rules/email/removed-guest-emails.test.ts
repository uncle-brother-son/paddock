import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { icsCancelFile, type CalendarFacts } from '@/lib/calendar/ics'
import { CLUB_ADDRESS } from '@/lib/email/parts'
import type { Db } from '@/server/db'
import { cancelAndRefund, lapseBooking } from '@/server/rules/bookings/cancel'
import { removeGuest } from '@/server/rules/bookings/remove-guest'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { cancelEventPlaces } from '@/server/rules/events/cancel-places'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { NOT_THE_DESK_ORDERS_OWN, OUTBOX_WRITTEN_BY_SQL } from '@/server/rules/testing/desk-order-emails'
import { problemsOf } from '@/server/rules/testing/ics-problems'
import { ID, memberCredit, mo, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'

// Brief W92q (WQ262), on the replay's live schema:
//  - item 1: Remove Guest at the desk owes the removed guest `guest_booking_cancelled` when they have an email (not the
//    booker's), in the transaction that makes the removal final: the press's own when nothing goes back to a card, the
//    refund's finish (R2) when it does; never when the first card part is refused (the guest is put back). It keeps the
//    booking and the guest's name on the row (the place's row is deleted), and attaches the cancel file: the booking's own
//    UID (the guest's waiver and reminder files carry it), METHOD:CANCEL, SEQUENCE one higher than its revision. Its words
//    say the desk took them off (W92p's D5). An event attendee taken off at the desk (some places of a booking that
//    goes on) is told the same, not that the booking is cancelled.
//  - item 2: the booker's own cancel email says who cancelled: the club (Block Session / Block Day, a whole event), the
//    Payment needed lapse (not paid by its deadline), the desk (the team). Their own cancel online keeps its words
//    (customer/cancel-emails.test.ts pins them).
// The replay's clock is 10 Nov 2026 09:00. Sam's £20 seat is on 12 Nov 10:00 (Sauna); the event (Full Moon Sauna) 1 Dec
// 19:00.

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

type Staff = { actor: { type: 'staff'; id: string }; requestId: string; stripe: () => never; canIssueRefunds: true }
type Context = ScenarioContext & { staff: Staff }
const run = (name: string, steps: (context: Context) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w92q-${name}`,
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
const booked = async ({ call }: ScenarioContext, customerId: string, order: Record<string, unknown>) => {
  const placed = (await call('createOrder', { customerId, ...order })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  // A second later (the replay's clock stands still; the removal's or cancel's rows come after the order's).
  vi.setSystemTime(Date.now() + 1000)
  return placed.bookingId
}
/** Sam and Alex, £40, on the saved card. */
const samsTwo = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam, alex]), ...onCard })
/** Sam's own £20 seat on 12 Nov, on the saved card. */
const samsSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam]), ...onCard })
/** Mo's, on the membership's credit. */
const mosSeat = (context: ScenarioContext) => booked(context, ID.member, { booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })

const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
/** Sam and Alex at the event, £80 on the saved card. */
async function samsEvent({ call }: ScenarioContext): Promise<{ eventBookingId: string; alexPlace: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [samAttending, alexAttending] }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  vi.setSystemTime(Date.now() + 1000)
  const eventBookingId = String(placed['eventBookingId'])
  const [, alexPlace] = (await db.query<{ id: string }>('SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid ORDER BY created_at, id', [eventBookingId])).map((row) => row.id)
  return { eventBookingId, alexPlace: alexPlace as string }
}

// --- What the tests read

interface Owed {
  key: string
  kind: string
  recipient: string | null
  order_id: string | null
  subject_id: string | null
  details: Record<string, unknown>
}
const OUTBOX_SQL = `SELECT key, kind, recipient, order_id, subject_id, details FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY kind, key`
const outbox = () => db.query<Owed>(OUTBOX_SQL)
const outboxWrittenBy = async () => [...new Set((await db.query<{ txn: string }>(OUTBOX_WRITTEN_BY_SQL)).map((row) => row.txn))]
const rowWrittenBy = async (entityType: string, entityId: string, action: string) =>
  (await db.query<{ txn: string }>('SELECT xmin::text AS txn FROM audit_log WHERE entity_type = $1 AND entity_id = $2 AND action = $3 ORDER BY at DESC, ctid DESC LIMIT 1', [entityType, entityId, action]))[0]?.txn
const madeBy = async (bookingId: string) => (await db.query<{ id: string }>("SELECT order_id AS id FROM order_line_items WHERE booking_id = $1::uuid AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.id
const guestRow = async (bookingId: string, name: string) => (await db.query<{ id: string }>('SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = $2::text', [bookingId, name]))[0]?.id as string
const stillOn = async (guestId: string) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM booking_guests WHERE id = $1::uuid', [guestId]))[0]?.n === 1

/** Staff's Remove Guest as the dialog presses it: the quote, then the removal with the amount quoted. */
async function removeAtTheDesk(context: Context, guestId: string, refundMethod?: 'card' | 'credit') {
  const quoted = await removeGuest(db, guestId, {}, context.staff)
  const amount = quoted.quote?.refundAmount ?? 0
  return removeGuest(db, guestId, { confirmedRefundAmount: amount, ...(amount > 0 && refundMethod ? { refundMethod } : {}) }, context.staff)
}

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92q-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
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
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
const unfolded = (file: string | undefined): string => (file ?? '').replace(/\r\n[ \t]/g, '')
const CANCEL_TYPE = 'text/calendar; charset=utf-8; method=CANCEL'
const bookingUid = (bookingId: string) => `booking-${bookingId}@thepaddockwellnessclub.co.uk`
/** W92z2 (M-cal-uid): a guest's or an attendee's files are their own place's entry, never the booking's. */
const placeUid = (placeId: string) => `place-${placeId}@thepaddockwellnessclub.co.uk`
/** Sam's session on 12 Nov as Add to calendar (and the guest's waiver email) gives it, at a revision. */
const thursday = (bookingId: string, sequence: number): CalendarFacts => ({ uid: bookingUid(bookingId), title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', sequence })
const cancelFileFor = async (key: string, facts: CalendarFacts) => ({ filename: 'sauna.ics', content: icsCancelFile(facts, { location: CLUB_ADDRESS, stampedAt: (await rowOf(key)).created_at }), contentType: CANCEL_TYPE })
const REMOVED_AT_THE_DESK = 'Hi Alex, you’ve been taken off the booking Sam Test made, so your place is cancelled. You don’t need to do anything.'

// ---------------------------------------------------------------------------------------------------------------------

describe('W92q item 1: Remove Guest at the desk emails the removed guest', () => {
  it('to store credit (finished in the press): the guest’s email, by the transaction that removed them, keeping the booking, their name and the session; the cancel file for their own place’s entry (SEQUENCE 1)', async () => {
    await run('remove-guest-store-credit', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect(await removeAtTheDesk(context, alexs, 'credit')).toMatchObject({ removed: true, storeCreditRefundedAmount: 20 })
      const key = `guest_booking_cancelled:${alexs}`
      // W92z2 (N-emails 2): the session they were taken off is kept too. (N-emails 5): the booker is told, by the same
      // transaction (taken-off-emails.test.ts has that email's own tests).
      const removed = { booking: bookingId, name: 'Alex Guest', session: ID.session }
      const order = await madeBy(bookingId)
      expect(await outbox()).toEqual([
        { key: `booking_guest_removed:${alexs}`, kind: 'booking_guest_removed', recipient: 'sam@example.com', order_id: order, subject_id: bookingId, details: { by: 'desk', cancel: { storeCredit: '20.00', credit: null, addOnCredits: 0 }, removed } },
        { key, kind: 'guest_booking_cancelled', recipient: 'alex@example.com', order_id: order, subject_id: alexs, details: { row: 'guest', by: 'desk', removed } },
      ])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.guest_remove')])
      const email = await emailOf(key)
      expect(email.to).toBe('alex@example.com')
      expect(email.subject).toBe('Your place at The Paddock is cancelled')
      expect(linesOf(email.text).slice(1, 6)).toEqual(['YOUR PLACE IS CANCELLED', REMOVED_AT_THE_DESK, 'Your session:', 'Sauna', '10:00 - Thursday 12 November - 60 min'])
      expect(email.text).not.toContain('£')
      // W92z2 (M-cal-uid): the CANCEL is for Alex's own place's entry, never the booking's (which Sam and Jo keep).
      expect(email.attachments).toEqual([await cancelFileFor(key, { ...thursday(bookingId, 0), uid: placeUid(alexs) })])
      const content = email.attachments[0]?.content ?? ''
      for (const line of ['METHOD:CANCEL', `UID:${placeUid(alexs)}`, 'SEQUENCE:1', 'DTSTART:20261112T100000Z', 'STATUS:CANCELLED']) expect(unfolded(content)).toContain(`\r\n${line}\r\n`)
      // The .ics validator, on the very file the email attaches.
      expect(problemsOf(content, 1, 'CANCEL')).toEqual([])
    })
  })

  it('to the card: owed by the refund that finishes it (R2), not before', async () => {
    await run('remove-guest-card', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect(await removeAtTheDesk(context, alexs, 'card')).toMatchObject({ removed: true, cardRefundedAmount: 20 })
      const removed = { booking: bookingId, name: 'Alex Guest', session: ID.session }
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [`booking_guest_removed:${alexs}`, { by: 'desk', cancel: { storeCredit: '0.00', card: '20.00', credit: null, addOnCredits: 0 }, removed }],
        [`guest_booking_cancelled:${alexs}`, { row: 'guest', by: 'desk', removed }],
      ])
      // R2 writes the removal's own row; R1 wrote the claim, in a transaction before it.
      const finished = await rowWrittenBy('booking', bookingId, 'booking.guest_remove')
      expect(await outboxWrittenBy()).toEqual([finished])
      expect(await rowWrittenBy('booking', bookingId, 'booking.refund_claimed')).not.toBe(finished)
      expect(linesOf((await emailOf(`guest_booking_cancelled:${alexs}`)).text)).toContain(REMOVED_AT_THE_DESK)
    })
  })

  it('the first card part refused: the guest is put back, and nothing is owed', async () => {
    await run('remove-guest-card-refused', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      ;(context.stripe as FakeStripe).failNext('refunds.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      await expect(removeAtTheDesk(context, alexs, 'card')).rejects.toThrow()
      expect(await stillOn(alexs)).toBe(true)
      expect(await outbox()).toEqual([])
    })
  })

  it('nothing back (inside 24 hours): owed by the press that removed them', async () => {
    await run('remove-guest-inside-24-hours', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      vi.setSystemTime(new Date('2026-11-11T12:00:00Z'))
      expect(await removeAtTheDesk(context, alexs)).toMatchObject({ removed: true, refundedAmount: 0 })
      expect((await outbox()).map((row) => row.key)).toEqual([`booking_guest_removed:${alexs}`, `guest_booking_cancelled:${alexs}`])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.guest_remove')])
      expect((await emailOf(`guest_booking_cancelled:${alexs}`)).attachments).toEqual([await cancelFileFor(`guest_booking_cancelled:${alexs}`, { ...thursday(bookingId, 0), uid: placeUid(alexs) })])
    })
  })

  it('a guest with no email, or with the booker’s own address: none owed to the guest (W92z2, N-emails 5: the booker’s own is, once)', async () => {
    await run('remove-guest-no-email', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query('UPDATE booking_guests SET guest_email = NULL WHERE id = $1::uuid', [alexs])
      expect(await removeAtTheDesk(context, alexs, 'credit')).toMatchObject({ removed: true })
      expect((await outbox()).map((row) => [row.key, row.recipient])).toEqual([[`booking_guest_removed:${alexs}`, 'sam@example.com']])
    })
    await run('remove-guest-blank-email', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query("UPDATE booking_guests SET guest_email = '  ' WHERE id = $1::uuid", [alexs])
      expect(await removeAtTheDesk(context, alexs, 'card')).toMatchObject({ removed: true })
      expect((await outbox()).map((row) => [row.key, row.recipient])).toEqual([[`booking_guest_removed:${alexs}`, 'sam@example.com']])
    })
    await run('remove-guest-bookers-email', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await db.query("UPDATE booking_guests SET guest_email = ' SAM@example.com' WHERE id = $1::uuid", [alexs])
      expect(await removeAtTheDesk(context, alexs, 'card')).toMatchObject({ removed: true })
      expect((await outbox()).map((row) => [row.key, row.recipient])).toEqual([[`booking_guest_removed:${alexs}`, 'sam@example.com']])
    })
  })

  it('composed after the session has started (a send tried again that late): the email, with no file', async () => {
    await run('remove-guest-late', async (context) => {
      const bookingId = await samsTwo(context)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      await removeAtTheDesk(context, alexs, 'credit')
      vi.setSystemTime(new Date('2026-11-12T10:00:01Z'))
      const late = await composed(`guest_booking_cancelled:${alexs}`)
      expect([late.kind, late.kind === 'email' ? late.email.attachments : null]).toEqual(['email', []])
    })
  })

  it('an event attendee taken off at the desk (the booking goes on): told they were taken off, not that the booking is cancelled', async () => {
    await run('remove-attendee', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', attendeeIds: [alexPlace], confirmed: { refund: 40 } }, context.staff)
      // W92z2 (N-emails 5): the booker is told a place came off too (taken-off-emails.test.ts has that email's own tests).
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [`event_places_removed:${eventBookingId}:${alexPlace}`, { by: 'desk', cancel: { storeCredit: '40.00', credit: null, addOnCredits: 0, places: 1 }, placesRemoved: [alexPlace] }],
        [`guest_booking_cancelled:${alexPlace}`, { row: 'attendee', by: 'desk' }],
      ])
      const email = await emailOf(`guest_booking_cancelled:${alexPlace}`)
      expect(linesOf(email.text)).toContain(REMOVED_AT_THE_DESK)
      const content = email.attachments[0]?.content ?? ''
      // W92z2 (M-cal-uid): the CANCEL is for Alex's own place's entry.
      expect(unfolded(content)).toContain(`\r\nUID:${placeUid(alexPlace)}\r\n`)
      expect(problemsOf(content, 1, 'CANCEL')).toEqual([])
    })
  })
})

describe('W92q item 2: the booker’s cancel email says who cancelled', () => {
  const introOf = async (key: string) => linesOf((await emailOf(key)).text)[2]

  it('staff’s Cancel & Refund: cancelled by the team', async () => {
    await run('who-desk', async (context) => {
      const bookingId = await samsSeat(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, context.staff)
      expect((await outbox()).map((row) => row.details)).toEqual([{ cancel: { storeCredit: '20.00', credit: null, addOnCredits: 0 }, by: 'desk' }])
      expect(await introOf(`booking_cancelled:${bookingId}`)).toBe('Hi Sam, your booking at the Paddock has been cancelled by our team.')
    })
  })

  it('the club’s cancel (Block Session / Block Day): the Paddock had to cancel; the guest’s words as W92p left them', async () => {
    await run('who-club', async (context) => {
      const bookingId = await samsTwo(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'card', confirmed: { refund: 40 }, clubCancelled: true }, context.staff)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect((await outbox()).map((row) => [row.key, row.details.by])).toEqual([
        [`booking_cancelled:${bookingId}`, 'club'],
        [`guest_booking_cancelled:${alexs}`, 'club'],
      ])
      expect(await introOf(`booking_cancelled:${bookingId}`)).toBe('Hi Sam, we’re sorry, but the Paddock has had to cancel this session, so your booking is cancelled.')
      expect(await introOf(`guest_booking_cancelled:${alexs}`)).toBe('Hi Alex, the Paddock has had to cancel this session, so your place is cancelled. You don’t need to do anything.')
    })
  })

  it('the Payment needed lapse: released as it wasn’t paid for by its deadline', async () => {
    await run('who-lapse', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = now() - interval '1 minute' WHERE id = $1", [bookingId])
      expect(await lapseBooking(db, bookingId, 'w92q-lapse')).toMatchObject({ outcome: 'lapsed' })
      expect((await outbox()).map((row) => [row.key, row.details.by])).toEqual([[`booking_cancelled:${bookingId}`, 'lapse']])
      expect(await introOf(`booking_cancelled:${bookingId}`)).toBe('Hi Mo, your booking at the Paddock has been released, as it wasn’t paid for by its deadline.')
    })
  })

  it('a lapsed booking’s guest is told as a desk cancel tells them (W92p’s D5)', async () => {
    await run('who-lapse-guest', async (context) => {
      const bookingId = await samsTwo(context)
      await db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = now() - interval '1 minute' WHERE id = $1", [bookingId])
      expect(await lapseBooking(db, bookingId, 'w92q-lapse-guest')).toMatchObject({ outcome: 'lapsed' })
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect(await introOf(`guest_booking_cancelled:${alexs}`)).toBe('Hi Alex, the booking Sam Test made is cancelled, so your place is cancelled too. You don’t need to do anything.')
    })
  })

  it('an event booking cancelled at the desk, and the whole event by the club', async () => {
    await run('who-event-desk', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await cancelEventPlaces(db, eventBookingId, { refund: 'card', confirmed: { refund: 80 } }, context.staff)
      expect((await rowOf(`event_booking_cancelled:${eventBookingId}`)).details.by).toBe('desk')
      expect(await introOf(`event_booking_cancelled:${eventBookingId}`)).toBe('Hi Sam, your event booking at the Paddock has been cancelled by our team.')
    })
    await run('who-event-club', async (context) => {
      const { eventBookingId } = await samsEvent(context)
      await db.query("UPDATE events SET active = false, cancelled_at = now(), cancelled_by = $2::uuid, cancel_reason = 'Storm' WHERE id = $1::uuid", [ID.event, ID.staff])
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', wholeEvent: true, confirmed: { refund: 80 } }, context.staff)
      expect((await rowOf(`event_booking_cancelled:${eventBookingId}`)).details.by).toBe('club')
      expect(await introOf(`event_booking_cancelled:${eventBookingId}`)).toBe('Hi Sam, we’re sorry, but the Paddock has had to cancel this event, so your booking is cancelled.')
    })
  })
})
