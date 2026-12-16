import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { icsCancelFile, type CalendarFacts } from '@/lib/calendar/ics'
import { CLUB_ADDRESS } from '@/lib/email/parts'
import type { Db } from '@/server/db'
import { cancelAndRefund, cancelCredit, lapseBooking } from '@/server/rules/bookings/cancel'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { cancelEventPlaces } from '@/server/rules/events/cancel-places'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { NOT_THE_DESK_ORDERS_OWN, OUTBOX_WRITTEN_BY_SQL } from '@/server/rules/testing/desk-order-emails'
import { ID, memberCredit, mo, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W92p items 2 and 3, on the replay's live schema:
//  - item 2: a move made at the desk owes `booking_moved` and each guest's `guest_booking_moved`, as one made online does
//    (bookings/move.ts), with the moved booking's calendar file: moved for nothing or for cash in the press, cheaper with
//    the money back to the card once Stripe has it (R2), dearer on the saved card once the payment has landed (C2);
//  - item 3: every cancel email (booking, event, guest; desk and online) attaches a calendar file with the booking's own
//    UID, METHOD:CANCEL, STATUS:CANCELLED and SEQUENCE one higher than the booking's revision; and (Wayne, 14 Dec, the
//    report's D1) desk cancels owe the cancel emails too: staff's Cancel & Refund and Cancel & return credit, the club's
//    (Block Session / Block Day, a whole event) and the Payment needed lapse.
// The replay's clock is 10 Nov 2026 09:00. Sam's £20 seat is on 12 Nov 10:00 (Sauna); Peak is 14 Nov 18:00 (£25.50);
// the later session 20 Nov 10:00 (£20); the event (Full Moon Sauna) 1 Dec 19:00.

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
const booked = async ({ call }: ScenarioContext, customerId: string, order: Record<string, unknown>) => {
  const placed = (await call('createOrder', { customerId, ...order })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  // A second later (the replay's clock stands still; the move's or cancel's rows come after the order's).
  vi.setSystemTime(Date.now() + 1000)
  return placed.bookingId
}
/** Sam's own £20 seat on 12 Nov, on the saved card. */
const samsSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam]), ...onCard })
/** Sam and Alex, £40, on the saved card. */
const samsTwo = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam, alex]), ...onCard })
/** Sam's £25.50 seat at the Peak session on 14 Nov. */
const samsPeakSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: { ...paidSeat([sam]), sessionId: ID.peakSession }, ...onCard })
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
const moveTo = (context: ScenarioContext, bookingId: string, newSessionId: string, more: Record<string, unknown> = { figures: { amountDue: 0 } }) =>
  context.call('moveBooking', { bookingId, newSessionId, confirmed: true, ...more }) as Promise<Record<string, unknown>>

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
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
const unfolded = (file: string | undefined): string => (file ?? '').replace(/\r\n[ \t]/g, '')
const MOVED_TYPE = 'text/calendar; charset=utf-8; method=PUBLISH'
const CANCEL_TYPE = 'text/calendar; charset=utf-8; method=CANCEL'
const bookingUid = (bookingId: string) => `booking-${bookingId}@thepaddockwellnessclub.co.uk`
/** W92z2 (M-cal-uid): a guest's or an attendee's files are their own place's entry, never the booking's. */
const placeUid = (placeId: string) => `place-${placeId}@thepaddockwellnessclub.co.uk`
/** Sam's session on 12 Nov as Add to calendar gives it, at a revision. */
const thursday = (bookingId: string, sequence: number): CalendarFacts => ({ uid: bookingUid(bookingId), title: 'Sauna', startsAt: '2026-11-12T10:00:00+00:00', endsAt: '2026-11-12T11:00:00+00:00', sequence })
/** The cancel file an email owed at `key` should attach for `facts` (stamped when the email was owed). */
const cancelFileFor = async (key: string, facts: CalendarFacts) => ({ filename: 'sauna.ics', content: icsCancelFile(facts, { location: CLUB_ADDRESS, stampedAt: (await rowOf(key)).created_at }), contentType: CANCEL_TYPE })
const moveKey = (kind: string, subject: string) => expect.stringMatching(new RegExp(`^${kind}:${subject}:[0-9a-f-]{36}$`))

// ---------------------------------------------------------------------------------------------------------------------

describe('W92p item 2: a move made at the desk emails the customer and each guest, as one made online does', () => {
  it('moved for nothing (the same price): owed by the press, with the order that made the booking; the moved calendar file (SEQUENCE 1)', async () => {
    await run('desk-move-same-price', async (context) => {
      const bookingId = await samsTwo(context)
      expect(await moveTo(context, bookingId, ID.laterPublicSession)).toMatchObject({ moved: true })
      const alexs = await guestRow(bookingId, 'Alex Guest')
      const moved = { to: ID.laterPublicSession, from: ID.session }
      const order = await madeBy(bookingId)
      // W92z2 (N-emails 1): a desk move's rows say the desk made it (`by`), so the guest isn't told the booker did.
      expect(await outbox()).toEqual([
        { key: moveKey('booking_moved', bookingId), kind: 'booking_moved', recipient: 'sam@example.com', order_id: order, subject_id: bookingId, details: { by: 'desk', move: { ...moved, paid: '0.00', storeCredit: '0.00', credit: null } } },
        { key: moveKey('guest_booking_moved', alexs), kind: 'guest_booking_moved', recipient: 'alex@example.com', order_id: order, subject_id: alexs, details: { row: 'guest', by: 'desk', move: moved } },
      ])
      // One transaction wrote the move's own row and both emails.
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.move')])
      for (const row of await outbox()) {
        const email = await emailOf(row.key)
        expect(email.attachments.map((file) => [file.filename, file.contentType])).toEqual([['sauna.ics', MOVED_TYPE]])
        // W92z2 (M-cal-uid): Sam's file is the booking's entry, Alex's their own place's.
        expect(unfolded(email.attachments[0]?.content)).toContain(`\r\nUID:${row.kind === 'guest_booking_moved' ? placeUid(alexs) : bookingUid(bookingId)}\r\n`)
        expect(unfolded(email.attachments[0]?.content)).toContain('\r\nSEQUENCE:1\r\nDTSTART:20261120T100000Z\r\n')
      }
      expect(linesOf((await emailOf((await outbox())[0]?.key ?? '')).text).slice(2, 9)).toEqual([
        'Hi Sam, your booking at the Paddock has moved to a new time.',
        'Your new time:',
        'Sauna',
        '10:00 - Friday 20 November - 60 min',
        '2 people',
        'It was:',
        '10:00 - Thursday 12 November - 60 min',
      ])
    })
  })

  it('dearer, paid in cash at the desk: what was paid is said', async () => {
    await run('desk-move-cash', async (context) => {
      const bookingId = await samsSeat(context)
      expect(await moveTo(context, bookingId, ID.peakSession, { payment: { method: 'cash', confirmedCashAmount: 5.5 }, figures: { amountDue: 5.5, toCollect: 5.5 } })).toMatchObject({ moved: true })
      const [row, ...others] = await outbox()
      expect(others).toEqual([])
      expect(row).toMatchObject({ kind: 'booking_moved', details: { move: { to: ID.peakSession, from: ID.session, paid: '5.50', storeCredit: '0.00', credit: null } } })
      expect(linesOf((await emailOf(row?.key ?? '')).text)).toEqual(expect.arrayContaining(['What you paid:', '£5.50']))
    })
  })

  it('dearer, on the saved card: owed once the payment has landed, in the transaction that records it, keyed by the payment', async () => {
    await run('desk-move-saved-card', async (context) => {
      const bookingId = await samsSeat(context)
      expect(await moveTo(context, bookingId, ID.peakSession, { payment: { method: 'card' }, figures: { amountDue: 5.5, toCollect: 5.5 } })).toMatchObject({ moved: true })
      const [pending] = await db.query<{ id: string }>("SELECT id FROM pending_reader_payments WHERE record_id = $1::uuid AND flow = 'move'", [bookingId])
      const [row, ...others] = await outbox()
      expect(others).toEqual([])
      expect(row).toMatchObject({ key: `booking_moved:${bookingId}:${pending?.id}`, details: { move: { to: ID.peakSession, from: ID.session, paid: '5.50', storeCredit: '0.00', credit: null } } })
      expect((await emailOf(row?.key ?? '')).attachments.map((file) => file.contentType)).toEqual([MOVED_TYPE])
    })
  })

  it('cheaper, the difference back to the card: owed by the refund that finishes it, saying what went back to the card', async () => {
    await run('desk-move-cheaper-card', async (context) => {
      const bookingId = await samsPeakSeat(context)
      expect(await moveTo(context, bookingId, ID.session, { refundMethod: 'card', figures: { amountDue: -5.5 } })).toMatchObject({ moved: true })
      const [row, ...others] = await outbox()
      expect(others).toEqual([])
      expect(row).toMatchObject({ kind: 'booking_moved', details: { move: { to: ID.session, from: ID.peakSession, paid: '0.00', storeCredit: '0.00', card: '5.50', credit: null } } })
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.move')])
      expect(linesOf((await emailOf(row?.key ?? '')).text)).toEqual(expect.arrayContaining(['What you get back:', '£5.50 back to your card']))
    })
  })

  it('cheaper, to store credit, and a member’s credit given back: said as online', async () => {
    await run('desk-move-cheaper-credit', async (context) => {
      const bookingId = await samsPeakSeat(context)
      await moveTo(context, bookingId, ID.session, { refundMethod: 'credit', figures: { amountDue: -5.5 } })
      expect((await outbox())[0]).toMatchObject({ details: { move: { paid: '0.00', storeCredit: '5.50', credit: null } } })
    })
    await run('desk-move-member', async (context) => {
      const bookingId = await mosSeat(context)
      // Peak is never on a credit: the credit is given back, and the seat paid in cash.
      await moveTo(context, bookingId, ID.peakSession, { payment: { method: 'cash', confirmedCashAmount: 21.68 }, figures: { amountDue: 21.68, toCollect: 21.68 } })
      expect((await outbox())[0]).toMatchObject({ recipient: 'mo@example.com', details: { move: { paid: '21.68', credit: 'membership_credit' } } })
    })
  })
})

describe('W92p item 3 and D1: every cancel email attaches the cancel file; desk cancels owe the cancel emails too', () => {
  it("staff's Cancel & Refund to store credit: the customer's email and Alex's, by the transaction that cancelled; each attaches the cancel file (the booking's UID, SEQUENCE 1)", async () => {
    await run('desk-cancel-credit', async (context) => {
      const bookingId = await samsTwo(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 40 } }, context.staff)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      const keys = [`booking_cancelled:${bookingId}`, `guest_booking_cancelled:${alexs}`] as const
      const order = await madeBy(bookingId)
      expect(await outbox()).toEqual([
        // W92q (WQ262): the customer's row says who cancelled too.
        { key: keys[0], kind: 'booking_cancelled', recipient: 'sam@example.com', order_id: order, subject_id: bookingId, details: { cancel: { storeCredit: '40.00', credit: null, addOnCredits: 0 }, by: 'desk' } },
        { key: keys[1], kind: 'guest_booking_cancelled', recipient: 'alex@example.com', order_id: order, subject_id: alexs, details: { row: 'guest', by: 'desk' } },
      ])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.cancel')])
      const theirs = await emailOf(keys[0])
      expect(theirs.attachments).toEqual([await cancelFileFor(keys[0], thursday(bookingId, 0))])
      const content = unfolded(theirs.attachments[0]?.content)
      for (const line of ['METHOD:CANCEL', `UID:${bookingUid(bookingId)}`, 'SEQUENCE:1', 'DTSTART:20261112T100000Z', 'STATUS:CANCELLED']) expect(content).toContain(`\r\n${line}\r\n`)
      const guests = await emailOf(keys[1])
      // W92z2 (M-cal-uid): Alex's cancel file is for their own place's entry.
      expect(guests.attachments).toEqual([await cancelFileFor(keys[1], { ...thursday(bookingId, 0), uid: placeUid(alexs) })])
      // Staff cancelled it: Alex isn't told Sam did.
      expect(linesOf(guests.text)).toContain('Hi Alex, the booking Sam Test made is cancelled, so your place is cancelled too. You don’t need to do anything.')
    })
  })

  it('Cancel & Refund to the card: owed by the refund that finishes it, saying what went back to the card', async () => {
    await run('desk-cancel-card', async (context) => {
      const bookingId = await samsSeat(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'card', confirmed: { refund: 20 } }, context.staff)
      expect(await outbox()).toEqual([expect.objectContaining({ key: `booking_cancelled:${bookingId}`, details: { cancel: { storeCredit: '0.00', card: '20.00', credit: null, addOnCredits: 0 }, by: 'desk' } })])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.cancel')])
      expect(linesOf((await emailOf(`booking_cancelled:${bookingId}`)).text)).toEqual(expect.arrayContaining(['What you get back:', '£20 back to your card']))
    })
  })

  it("Cancel & return credit on a member's booking: their session credit is back", async () => {
    await run('desk-cancel-return-credit', async (context) => {
      const bookingId = await mosSeat(context)
      await cancelCredit(db, bookingId, {}, context.staff)
      expect(await outbox()).toEqual([expect.objectContaining({ key: `booking_cancelled:${bookingId}`, recipient: 'mo@example.com', details: { cancel: { storeCredit: '0.00', credit: 'membership_credit', addOnCredits: 0 }, by: 'desk' } })])
    })
  })

  it("the club's cancel (Block Session): the guest is told the Paddock cancelled it", async () => {
    await run('desk-cancel-club', async (context) => {
      const bookingId = await samsTwo(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 40 }, clubCancelled: true }, context.staff)
      const alexs = await guestRow(bookingId, 'Alex Guest')
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [`booking_cancelled:${bookingId}`, { cancel: { storeCredit: '40.00', credit: null, addOnCredits: 0 }, by: 'club' }],
        [`guest_booking_cancelled:${alexs}`, { row: 'guest', by: 'club' }],
      ])
      expect(linesOf((await emailOf(`guest_booking_cancelled:${alexs}`)).text)).toContain('Hi Alex, the Paddock has had to cancel this session, so your place is cancelled. You don’t need to do anything.')
    })
  })

  it('the Payment needed lapse: the customer is emailed', async () => {
    await run('desk-cancel-lapse', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = now() - interval '1 minute' WHERE id = $1", [bookingId])
      expect(await lapseBooking(db, bookingId, 'w92p-lapse')).toMatchObject({ outcome: 'lapsed' })
      expect(await outbox()).toEqual([expect.objectContaining({ key: `booking_cancelled:${bookingId}`, kind: 'booking_cancelled', recipient: 'mo@example.com' })])
      expect((await emailOf(`booking_cancelled:${bookingId}`)).attachments.map((file) => file.contentType)).toEqual([CANCEL_TYPE])
    })
  })

  it('a booking moved once, then cancelled: the cancel file is SEQUENCE 2, one higher than the moved file it takes off', async () => {
    await run('desk-cancel-after-move', async (context) => {
      const bookingId = await samsSeat(context)
      await moveTo(context, bookingId, ID.laterPublicSession)
      vi.setSystemTime(Date.now() + 1000)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, context.staff)
      const key = `booking_cancelled:${bookingId}`
      const facts = { ...thursday(bookingId, 1), startsAt: '2026-11-20T10:00:00+00:00', endsAt: '2026-11-20T11:00:00+00:00' }
      expect((await emailOf(key)).attachments).toEqual([await cancelFileFor(key, facts)])
      expect(unfolded((await emailOf(key)).attachments[0]?.content)).toContain('\r\nSEQUENCE:2\r\n')
    })
  })

  it('composed once the session has started (a send tried again that late): the email, with no file', async () => {
    await run('desk-cancel-late', async (context) => {
      const bookingId = await samsSeat(context)
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, context.staff)
      vi.setSystemTime(new Date('2026-11-12T10:00:01Z'))
      const late = await composed(`booking_cancelled:${bookingId}`)
      expect([late.kind, late.kind === 'email' ? late.email.attachments : null]).toEqual(['email', []])
    })
  })

  it("staff cancel an event booking to the card: the customer's email and the guest's, each with the event's cancel file (event-<booking> UID, SEQUENCE 1)", async () => {
    await run('desk-cancel-event', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      await cancelEventPlaces(db, eventBookingId, { refund: 'card', confirmed: { refund: 80 } }, context.staff)
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [`event_booking_cancelled:${eventBookingId}`, { cancel: { storeCredit: '0.00', card: '80.00', credit: null, addOnCredits: 0, places: 2 }, by: 'desk' }],
        [`guest_booking_cancelled:${alexPlace}`, { row: 'attendee', by: 'desk' }],
      ])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('event_booking', eventBookingId, 'event_booking.cancel_places')])
      for (const key of [`event_booking_cancelled:${eventBookingId}`, `guest_booking_cancelled:${alexPlace}`]) {
        const email = await emailOf(key)
        expect(email.attachments.map((file) => [file.filename, file.contentType])).toEqual([['full-moon-sauna.ics', CANCEL_TYPE]])
        const content = unfolded(email.attachments[0]?.content)
        // W92z2 (M-cal-uid): the booker's file is the event booking's entry, the guest's their own place's.
        const uid = key.startsWith('guest_') ? placeUid(alexPlace) : `event-${eventBookingId}@thepaddockwellnessclub.co.uk`
        for (const line of ['METHOD:CANCEL', `UID:${uid}`, 'SEQUENCE:1', 'DTSTART:20261201T190000Z', 'STATUS:CANCELLED']) expect(content).toContain(`\r\n${line}\r\n`)
      }
      expect(linesOf((await emailOf(`event_booking_cancelled:${eventBookingId}`)).text)).toEqual(expect.arrayContaining(['2 people', '£80 back to your card']))
    })
  })

  it('the club cancels the whole event: each booking’s press emails its customer and guests, the guests told the Paddock cancelled it', async () => {
    await run('desk-cancel-whole-event', async (context) => {
      const { eventBookingId, alexPlace } = await samsEvent(context)
      // As the event's own cancel leaves it (events/cancel-event.ts): off sale and cancelled.
      await db.query("UPDATE events SET active = false, cancelled_at = now(), cancelled_by = $2::uuid, cancel_reason = 'Storm' WHERE id = $1::uuid", [ID.event, ID.staff])
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', wholeEvent: true, confirmed: { refund: 80 } }, context.staff)
      expect((await outbox()).map((row) => [row.key, row.details])).toEqual([
        [`event_booking_cancelled:${eventBookingId}`, { cancel: { storeCredit: '80.00', credit: null, addOnCredits: 0, places: 2 }, by: 'club' }],
        [`guest_booking_cancelled:${alexPlace}`, { row: 'attendee', by: 'club' }],
      ])
      expect(linesOf((await emailOf(`guest_booking_cancelled:${alexPlace}`)).text)).toContain('Hi Alex, the Paddock has had to cancel this event, so your place is cancelled. You don’t need to do anything.')
    })
  })
})
