import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { cancelAndRefund } from '@/server/rules/bookings/cancel'
import { moveBooking } from '@/server/rules/bookings/move'
import { removeGuest } from '@/server/rules/bookings/remove-guest'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { EMAIL_KINDS, EMAIL_KIND_WORDS, type OutboxRow } from '@/server/rules/email/outbox'
import { cancelEventPlaces, cancelEventPlacesForCustomer } from '@/server/rules/events/cancel-places'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { NOT_THE_DESK_ORDERS_OWN, OUTBOX_WRITTEN_BY_SQL } from '@/server/rules/testing/desk-order-emails'
import { DOWN_050, KINDS_050 } from '@/server/rules/testing/migration-050'
import { ID, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'

// Brief W92z2 (the W92z audit's N-emails 5 and 2; Wayne, 14 Dec: yes to 5), on the replay's live schema:
//  - N-emails 5: when the DESK takes a guest off a session booking, or some (not all) of an event booking's places, the
//    BOOKER is emailed who was taken off and what came back: `booking_guest_removed:<place>` and
//    `event_places_removed:<event booking>:<the press's first place>`, written in the transaction that makes the removal
//    final (the press's own when nothing goes back to a card; the refund's finish, R2, when something does), never when
//    the removal is undone, never for the customer's own cancel online, never for a whole cancel (that email exists).
//    Migration 050 adds the two kinds: until it is applied nothing is written, and the removal is made all the same.
//  - N-emails 2: a guest taken off is told the session they were on (kept on the row), not the one the booking has
//    moved to by the time the email is sent.
// The replay's clock is 10 Nov 2026 09:00. Sam's £20 seat is on Thursday 12 Nov 10:00 (Sauna); the later session Friday
// 20 Nov 10:00; the event (Full Moon Sauna, £40 a place) Tuesday 1 Dec 19:00.

vi.setConfig({ testTimeout: 180_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

/** As the owner: migration 050's two kinds in the outbox's check (whatever the saved schema holds), and the test role back. */
const WITH_050 = `RESET ROLE; ${KINDS_050} GRANT DELETE ON public.reminder_opt_outs TO paddock_worker; SET ROLE paddock_worker;`
/** As the owner: the database as it is before 050 (its Down, in one transaction: the twenty-two kinds). */
const WITHOUT_050 = `RESET ROLE; BEGIN; ${DOWN_050} COMMIT; SET ROLE paddock_worker;`

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
  await environment.database.pg.exec(WITH_050)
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
const tick = () => vi.setSystemTime(Date.now() + 1000)
/** Sam and Alex, £40, on the saved card, on 12 Nov. */
async function samsTwo({ call }: ScenarioContext): Promise<{ bookingId: string; alexs: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, booking: paidSeat([sam, alex]), ...onCard })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  const [guest] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Alex Guest'", [placed.bookingId])
  return { bookingId: placed.bookingId, alexs: guest?.id as string }
}
const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
const joAttending = { name: 'Jo Guest', email: 'jo@example.com', isAccountHolder: false }
/** Sam and his guests at the event, £40 a place on the saved card. The places, in the order given. */
async function samsEvent({ call }: ScenarioContext, attendees: Array<Record<string, unknown>> = [samAttending, alexAttending]): Promise<{ eventBookingId: string; places: string[] }> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  tick()
  const eventBookingId = String(placed['eventBookingId'])
  const rows = await db.query<{ id: string; name: string }>('SELECT id, name FROM event_attendees WHERE event_booking_id = $1::uuid', [eventBookingId])
  return { eventBookingId, places: attendees.map((attendee) => rows.find((row) => row.name === attendee['name'])?.id as string) }
}

/** Staff's Remove Guest as the dialog presses it: the quote, then the removal with the amount quoted. */
async function removeAtTheDesk(context: Context, guestId: string, refundMethod?: 'card' | 'credit') {
  const quoted = await removeGuest(db, guestId, {}, context.staff)
  const amount = quoted.quote?.refundAmount ?? 0
  const answer = await removeGuest(db, guestId, { confirmedRefundAmount: amount, ...(amount > 0 && refundMethod ? { refundMethod } : {}) }, context.staff)
  tick()
  return answer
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
const keysOwed = async () => (await outbox()).map((row) => row.key)
const outboxWrittenBy = async () => [...new Set((await db.query<{ txn: string }>(OUTBOX_WRITTEN_BY_SQL)).map((row) => row.txn))]
const rowWrittenBy = async (entityType: string, entityId: string, action: string) =>
  (await db.query<{ txn: string }>('SELECT xmin::text AS txn FROM audit_log WHERE entity_type = $1 AND entity_id = $2 AND action = $3 ORDER BY at DESC, ctid DESC LIMIT 1', [entityType, entityId, action]))[0]?.txn
const madeBy = async (bookingId: string) => (await db.query<{ id: string }>("SELECT order_id AS id FROM order_line_items WHERE booking_id = $1::uuid AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.id
const stillOn = async (guestId: string) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM booking_guests WHERE id = $1::uuid', [guestId]))[0]?.n === 1

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92z2-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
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
const FOOTER = ['If you have any questions, you can contact us by replying to this email.', '©2026 The Paddock Wellness Club']
const STORE_CREDIT_NOTE = 'Store credit never expires and can be used on anything at checkout.'

// ---------------------------------------------------------------------------------------------------------------------

describe('N-emails 5 (sessions): the desk takes a guest off, and the booker is told who and what came back', () => {
  it('to store credit (finished in the press): the booker’s row, written by the transaction that removed the guest, and its email', async () => {
    await run('guest-off-store-credit', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      expect(await removeAtTheDesk(context, alexs, 'credit')).toMatchObject({ removed: true, storeCreditRefundedAmount: 20 })
      const key = `booking_guest_removed:${alexs}`
      expect((await outbox()).find((row) => row.key === key)).toEqual({
        key,
        kind: 'booking_guest_removed',
        recipient: 'sam@example.com',
        order_id: await madeBy(bookingId),
        subject_id: bookingId,
        details: { by: 'desk', cancel: { storeCredit: '20.00', credit: null, addOnCredits: 0 }, removed: { booking: bookingId, name: 'Alex Guest', session: ID.session } },
      })
      // The guest's own email is owed beside it, as before, and one transaction wrote both: the removal's.
      expect(await keysOwed()).toEqual([key, `guest_booking_cancelled:${alexs}`])
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('booking', bookingId, 'booking.guest_remove')])
      const email = await emailOf(key)
      expect(email).toMatchObject({ to: 'sam@example.com', subject: 'A guest has been taken off your booking', attachments: [] })
      expect(linesOf(email.text)).toEqual([
        'https://paddock.test',
        'A GUEST HAS BEEN TAKEN OFF YOUR BOOKING',
        'Hi Sam, our team has taken a guest off your booking at the Paddock.',
        'Taken off:',
        'Alex Guest',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        'What you get back:',
        '£20 added to your store credit',
        STORE_CREDIT_NOTE,
        `View your booking https://paddock.test/account/bookings/${bookingId}`,
        ...FOOTER,
      ])
    })
  })

  it('to the card: owed by the refund that finishes it (R2), not before, with what went back to the card', async () => {
    await run('guest-off-card', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      expect(await removeAtTheDesk(context, alexs, 'card')).toMatchObject({ removed: true, cardRefundedAmount: 20 })
      const key = `booking_guest_removed:${alexs}`
      expect((await rowOf(key)).details).toEqual({ by: 'desk', cancel: { storeCredit: '0.00', card: '20.00', credit: null, addOnCredits: 0 }, removed: { booking: bookingId, name: 'Alex Guest', session: ID.session } })
      const finished = await rowWrittenBy('booking', bookingId, 'booking.guest_remove')
      expect(await outboxWrittenBy()).toEqual([finished])
      expect(await rowWrittenBy('booking', bookingId, 'booking.refund_claimed')).not.toBe(finished)
      const lines = linesOf((await emailOf(key)).text)
      expect(lines.slice(lines.indexOf('What you get back:'), lines.indexOf('What you get back:') + 3)).toEqual(['What you get back:', '£20 back to your card', `View your booking https://paddock.test/account/bookings/${bookingId}`])
    })
  })

  it('the first card part refused: the guest is put back, and the booker is owed nothing', async () => {
    await run('guest-off-card-refused', async (context) => {
      const { alexs } = await samsTwo(context)
      ;(context.stripe as FakeStripe).failNext('refunds.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      await expect(removeAtTheDesk(context, alexs, 'card')).rejects.toThrow()
      expect([await stillOn(alexs), await keysOwed()]).toEqual([true, []])
    })
  })

  it('nothing back (inside 24 hours): told who was taken off, with nothing about money', async () => {
    await run('guest-off-inside-24-hours', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      vi.setSystemTime(new Date('2026-11-11T12:00:00Z'))
      expect(await removeAtTheDesk(context, alexs)).toMatchObject({ removed: true, refundedAmount: 0 })
      const key = `booking_guest_removed:${alexs}`
      expect((await rowOf(key)).details).toMatchObject({ by: 'desk', cancel: { storeCredit: '0.00', credit: null, addOnCredits: 0 } })
      expect(linesOf((await emailOf(key)).text)).toEqual([
        'https://paddock.test',
        'A GUEST HAS BEEN TAKEN OFF YOUR BOOKING',
        'Hi Sam, our team has taken a guest off your booking at the Paddock.',
        'Taken off:',
        'Alex Guest',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        `View your booking https://paddock.test/account/bookings/${bookingId}`,
        ...FOOTER,
      ])
    })
  })

  it('a guest with no address of their own: the booker is told all the same (and only the booker)', async () => {
    await run('guest-off-no-email', async (context) => {
      const { alexs } = await samsTwo(context)
      await db.query('UPDATE booking_guests SET guest_email = NULL WHERE id = $1::uuid', [alexs])
      expect(await removeAtTheDesk(context, alexs, 'credit')).toMatchObject({ removed: true })
      expect(await keysOwed()).toEqual([`booking_guest_removed:${alexs}`])
    })
  })

  it('the booking moved, then cancelled, before the email went: it still goes, with the session the guest was taken off and its own money (the cancel’s email says only the cancel’s)', async () => {
    await run('guest-off-then-cancelled', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      await removeAtTheDesk(context, alexs, 'credit')
      await moveBooking(db, bookingId, { newSessionId: ID.laterPublicSession, confirmed: true, figures: { amountDue: 0 } } as never, context.staff as never)
      tick()
      await cancelAndRefund(db, bookingId, { refundMethod: 'credit', confirmed: { refund: 20 } }, context.staff)
      expect(linesOf((await emailOf(`booking_guest_removed:${alexs}`)).text)).toEqual([
        'https://paddock.test',
        'A GUEST HAS BEEN TAKEN OFF YOUR BOOKING',
        'Hi Sam, our team has taken a guest off your booking at the Paddock.',
        'Taken off:',
        'Alex Guest',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        'What you get back:',
        '£20 added to your store credit',
        STORE_CREDIT_NOTE,
        // No button: the booking it would open is cancelled.
        ...FOOTER,
      ])
    })
  })

  it('before migration 050 (the check doesn’t name the kind): the guest is taken off and emailed as before, and no row is written for the booker', async () => {
    await run('guest-off-before-050', async (context) => {
      const { alexs } = await samsTwo(context)
      await environment.database.pg.exec(WITHOUT_050)
      try {
        expect(await removeAtTheDesk(context, alexs, 'credit')).toMatchObject({ removed: true, storeCreditRefundedAmount: 20 })
        expect([await stillOn(alexs), await keysOwed()]).toEqual([false, [`guest_booking_cancelled:${alexs}`]])
      } finally {
        await environment.database.pg.exec(WITH_050)
      }
    })
    await run('guest-off-card-before-050', async (context) => {
      const { alexs } = await samsTwo(context)
      await environment.database.pg.exec(WITHOUT_050)
      try {
        expect(await removeAtTheDesk(context, alexs, 'card')).toMatchObject({ removed: true, cardRefundedAmount: 20 })
        expect(await keysOwed()).toEqual([`guest_booking_cancelled:${alexs}`])
      } finally {
        await environment.database.pg.exec(WITH_050)
      }
    })
  })
})

describe('N-emails 5 (events): the desk takes some of a booking’s places off, and the booker is told', () => {
  it('one place of two, to store credit: the booker’s row (keyed by the press’s first place) and its email; the guest’s as before', async () => {
    await run('place-off-store-credit', async (context) => {
      const { eventBookingId, places } = await samsEvent(context)
      const alexPlace = places[1] as string
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', attendeeIds: [alexPlace], confirmed: { refund: 40 } }, context.staff)
      const key = `event_places_removed:${eventBookingId}:${alexPlace}`
      expect(await keysOwed()).toEqual([key, `guest_booking_cancelled:${alexPlace}`])
      expect(await rowOf(key)).toMatchObject({
        kind: 'event_places_removed',
        recipient: 'sam@example.com',
        subject_id: eventBookingId,
        order_id: expect.any(String),
        details: { cancel: { storeCredit: '40.00', credit: null, addOnCredits: 0, places: 1 }, by: 'desk', placesRemoved: [alexPlace] },
      })
      expect(await outboxWrittenBy()).toEqual([await rowWrittenBy('event_booking', eventBookingId, 'event_booking.cancel_places')])
      const email = await emailOf(key)
      expect(email).toMatchObject({ to: 'sam@example.com', subject: 'A place has been taken off your event booking', attachments: [] })
      expect(linesOf(email.text)).toEqual([
        'https://paddock.test',
        'A PLACE HAS BEEN TAKEN OFF YOUR EVENT BOOKING',
        'Hi Sam, our team has taken a place off your event booking at the Paddock.',
        'Taken off:',
        'Alex Guest',
        'Your event:',
        'Full Moon Sauna',
        '19:00 - Tuesday 1 December',
        'What you get back:',
        '£40 added to your store credit',
        STORE_CREDIT_NOTE,
        `View your booking https://paddock.test/account/events/${eventBookingId}`,
        ...FOOTER,
      ])
    })
  })

  it('two places of three, to the card: owed by the refund’s finish, in the words for several', async () => {
    await run('places-off-card', async (context) => {
      const { eventBookingId, places } = await samsEvent(context, [samAttending, alexAttending, joAttending])
      const [, alexPlace, joPlace] = places as [string, string, string]
      // The key names the first of the press's places as the booking holds them (the order they were entered in), never
      // the smaller of two random ids, which made the key a matter of chance from run to run. So that the two are never
      // the same place here, whichever ids this run was given, the place with the LARGER id is the one entered first:
      // Alex's was; if Jo's id is the larger, Jo's place is put a second before Alex's.
      const joFirst = joPlace > alexPlace
      if (joFirst) await db.query("UPDATE event_attendees SET created_at = created_at - interval '1 second' WHERE id = $1::uuid", [joPlace])
      const [first, second] = joFirst ? [joPlace, alexPlace] : [alexPlace, joPlace]
      // The press lists them the other way round, which changes nothing.
      await cancelEventPlaces(db, eventBookingId, { refund: 'card', attendeeIds: [second, first], confirmed: { refund: 80 } }, context.staff)
      const key = `event_places_removed:${eventBookingId}:${first}`
      expect(await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE kind = 'event_places_removed'")).toEqual([{ key }])
      const row = await rowOf(key)
      expect(row.details).toMatchObject({ cancel: { storeCredit: '0.00', card: '80.00', places: 2 }, by: 'desk' })
      expect((row.details as { placesRemoved?: string[] }).placesRemoved).toEqual([first, second])
      const lines = linesOf((await emailOf(key)).text)
      expect(lines.slice(1, 3)).toEqual(['PLACES HAVE BEEN TAKEN OFF YOUR EVENT BOOKING', 'Hi Sam, our team has taken 2 places off your event booking at the Paddock.'])
      expect(lines.slice(lines.indexOf('Taken off:'), lines.indexOf('Your event:'))).toEqual(['Taken off:', ...(joFirst ? ['Jo Guest', 'Alex Guest'] : ['Alex Guest', 'Jo Guest'])])
      expect(lines).toContain('£80 back to your card')
      expect((await emailOf(key)).subject).toBe('Places have been taken off your event booking')
    })
  })

  it('every place (the booking itself cancelled): the cancel’s own email, and none of this kind', async () => {
    await run('places-off-whole', async (context) => {
      const { eventBookingId, places } = await samsEvent(context)
      await cancelEventPlaces(db, eventBookingId, { refund: 'credit', confirmed: { refund: 80 } }, context.staff)
      expect(await keysOwed()).toEqual([`event_booking_cancelled:${eventBookingId}`, `guest_booking_cancelled:${places[1]}`])
    })
  })

  it('the customer’s own cancel of one place online: none (they see it on screen)', async () => {
    await run('place-off-online', async (context) => {
      const { eventBookingId, places } = await samsEvent(context)
      await cancelEventPlacesForCustomer(db, eventBookingId, { attendeeIds: [places[1] as string], confirmed: { refund: 40 } }, { id: ID.customer }, crypto.randomUUID())
      expect(await keysOwed()).toEqual([`guest_booking_cancelled:${places[1]}`])
    })
  })

  it('before migration 050: the place is taken off and its guest emailed as before, and no row is written for the booker', async () => {
    await run('place-off-before-050', async (context) => {
      const { eventBookingId, places } = await samsEvent(context)
      await environment.database.pg.exec(WITHOUT_050)
      try {
        expect(await cancelEventPlaces(db, eventBookingId, { refund: 'credit', attendeeIds: [places[1] as string], confirmed: { refund: 40 } }, context.staff)).toMatchObject({ places: 1 })
        expect(await keysOwed()).toEqual([`guest_booking_cancelled:${places[1]}`])
      } finally {
        await environment.database.pg.exec(WITH_050)
      }
    })
  })
})

describe('N-emails 5: the two kinds', () => {
  it('are the twenty-third and twenty-fourth the outbox names, in migration 050’s order, each with its words for the stuck list', () => {
    expect(EMAIL_KINDS.slice(22, 24)).toEqual(['booking_guest_removed', 'event_places_removed'])
    expect([EMAIL_KIND_WORDS['booking_guest_removed' as keyof typeof EMAIL_KIND_WORDS], EMAIL_KIND_WORDS['event_places_removed' as keyof typeof EMAIL_KIND_WORDS]]).toEqual([
      'the customer’s guest taken off email',
      'the customer’s event places taken off email',
    ])
  })
})

describe('N-emails 2: a guest taken off is told the session they were on', () => {
  it('the booking moved after they were taken off, before the email went: 12 November, where they were, not 20 November', async () => {
    await run('removed-then-moved', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      await removeAtTheDesk(context, alexs, 'credit')
      const key = `guest_booking_cancelled:${alexs}`
      expect((await rowOf(key)).details).toEqual({ row: 'guest', by: 'desk', removed: { booking: bookingId, name: 'Alex Guest', session: ID.session } })
      await moveBooking(db, bookingId, { newSessionId: ID.laterPublicSession, confirmed: true, figures: { amountDue: 0 } } as never, context.staff as never)
      const email = await emailOf(key)
      expect(linesOf(email.text).slice(3, 6)).toEqual(['Your session:', 'Sauna', '10:00 - Thursday 12 November - 60 min'])
      expect(email.text).not.toContain('20 November')
      // Its file cancels the entry they hold: that Thursday's, newer than any file they were sent.
      const file = (email.attachments[0]?.content ?? '').replace(/\r\n[ \t]/g, '')
      for (const line of ['METHOD:CANCEL', 'DTSTART:20261112T100000Z', 'DTEND:20261112T110000Z', 'SEQUENCE:2']) expect(file).toContain(`\r\n${line}\r\n`)
      // The booker's email about the same removal names the same session.
      expect(linesOf((await emailOf(`booking_guest_removed:${alexs}`)).text)).toContain('10:00 - Thursday 12 November - 60 min')
    })
  })

  it('a row written before the session was kept: the booking’s session as it is, as before', async () => {
    await run('removed-row-before', async (context) => {
      const { bookingId, alexs } = await samsTwo(context)
      await removeAtTheDesk(context, alexs, 'credit')
      const key = `guest_booking_cancelled:${alexs}`
      await db.query("UPDATE email_outbox SET details = details #- '{removed,session}' WHERE key = $1", [key])
      await moveBooking(db, bookingId, { newSessionId: ID.laterPublicSession, confirmed: true, figures: { amountDue: 0 } } as never, context.staff as never)
      expect(linesOf((await emailOf(key)).text).slice(3, 6)).toEqual(['Your session:', 'Sauna', '10:00 - Friday 20 November - 60 min'])
    })
  })
})
