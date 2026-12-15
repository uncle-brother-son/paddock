import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { composeEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { ID, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W92z2 (the W92z audit's N-emails 6; Wayne, 14 Dec 2026: both), the first half, on the replay's live schema: a
// guest or an attendee whose address is a customer's own, with that customer's Preferences "Booking reminders" tick OFF,
// gets no guest reminder either. The address is matched as sign-in matches one (trimmed, in any case); a closed account's
// record counts for nothing. Asked when the reminder is owed (email/reminders.ts) and again when it is sent
// (email/compose.ts), as the booker's own tick is. (The other half, the tick turned back on taking back "Don't send me
// reminders", is customer/account-details.test.ts's.)
// The replay's clock is 10 Nov 2026 09:00. Sam's seats are on Thursday 12 Nov 10:00; the event Tuesday 1 Dec 19:00. Mo
// (ID.member) is the customer whose address the guest's place has.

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

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w92z2-${name}`,
      seed: seedToMove,
      async run(context) {
        replayStripe.current = context.stripe
        try {
          await steps(context)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const at = (iso: string) => vi.setSystemTime(Date.parse(iso))
const queue = async () => (await queueDueReminders(db, { orderSwitch: 'booking_reminders' })).keys

/** Sam and Alex on 12 Nov, Alex's place given Mo's address as a guest's is typed: other letters' case, spaces round it. */
async function samsWithMosAddress({ call }: ScenarioContext): Promise<{ bookingId: string; place: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, booking: paidSeat([sam, alex]), ...onCard })) as { bookingId?: string }
  if (!placed.bookingId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  vi.setSystemTime(Date.now() + 1000)
  const [guest] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Alex Guest'", [placed.bookingId])
  const place = guest?.id as string
  await db.query("UPDATE booking_guests SET guest_email = '  ' || upper((SELECT email FROM customers WHERE id = $2::uuid)) || ' ' WHERE id = $1::uuid", [place, ID.member])
  return { bookingId: placed.bookingId, place }
}
const samAttending = { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true }
const alexAttending = { name: 'Alex Guest', email: 'alex@example.com', isAccountHolder: false }
/** The same at the event. */
async function samsEventWithMosAddress({ call }: ScenarioContext): Promise<{ eventBookingId: string; place: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [samAttending, alexAttending] }, ...onCard })) as Record<string, unknown>
  if (placed['success'] !== true) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  vi.setSystemTime(Date.now() + 1000)
  const eventBookingId = String(placed['eventBookingId'])
  const [attendee] = await db.query<{ id: string }>("SELECT id FROM event_attendees WHERE event_booking_id = $1::uuid AND name = 'Alex Guest'", [eventBookingId])
  const place = attendee?.id as string
  await db.query("UPDATE event_attendees SET email = '  ' || upper((SELECT email FROM customers WHERE id = $2::uuid)) || ' ' WHERE id = $1::uuid", [place, ID.member])
  return { eventBookingId, place }
}
const mosTick = (on: boolean) => db.query('UPDATE customers SET booking_reminders = $2::boolean WHERE id = $1::uuid', [ID.member, on])

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92z2-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
async function composed(key: string) {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  const made = await composeEmail(db, row, CONFIG)
  return made.kind === 'email' ? { kind: 'email', to: made.email.to } : made
}

describe('N-emails 6: a guest whose own account has Booking reminders off gets no guest reminder', () => {
  it('a session guest: none owed while the tick is off (the booker’s still is); owed by the next run once it is on again', async () => {
    await run('guest-tick-off-session', async (context) => {
      const { bookingId, place } = await samsWithMosAddress(context)
      await mosTick(false)
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`])
      await mosTick(true)
      at('2026-11-11T10:05:00Z')
      const key = `guest_booking_reminder:${place}:2026-11-12T10:00`
      expect(await queue()).toEqual([key])
      expect(await composed(key)).toMatchObject({ kind: 'email' })
    })
  })

  it('an event attendee: the same', async () => {
    await run('guest-tick-off-event', async (context) => {
      const { eventBookingId, place } = await samsEventWithMosAddress(context)
      await mosTick(false)
      at('2026-11-30T19:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${eventBookingId}:2026-12-01T19:00`])
      await mosTick(true)
      at('2026-11-30T19:05:00Z')
      expect(await queue()).toEqual([`guest_booking_reminder:${place}:2026-12-01T19:00`])
    })
  })

  it('owed while the tick was on, then the tick turned off before it was sent: ended with nothing sent (`reminders_off`), a session’s and an event’s', async () => {
    await run('guest-tick-off-at-send', async (context) => {
      const { place } = await samsWithMosAddress(context)
      const event = await samsEventWithMosAddress(context)
      at('2026-11-11T10:00:00Z')
      const key = `guest_booking_reminder:${place}:2026-11-12T10:00`
      expect(await queue()).toContain(key)
      await mosTick(false)
      expect(await composed(key)).toEqual({ kind: 'skip', reason: 'reminders_off' })
      await mosTick(true)
      at('2026-11-30T19:00:00Z')
      const eventKey = `guest_booking_reminder:${event.place}:2026-12-01T19:00`
      expect(await queue()).toContain(eventKey)
      await mosTick(false)
      expect(await composed(eventKey)).toEqual({ kind: 'skip', reason: 'reminders_off' })
    })
  })

  it('only an open account’s own tick counts: a closed record with that address and the tick off stops nothing; nor does someone else’s tick', async () => {
    await run('guest-tick-off-closed', async (context) => {
      const { bookingId, place } = await samsWithMosAddress(context)
      // Mo's record as closed (a close turns the tick off and takes the login away), its address kept here to ask the one condition.
      await db.query('UPDATE customers SET booking_reminders = false, closed_at = now(), auth_user_id = NULL WHERE id = $1::uuid', [ID.member])
      at('2026-11-11T10:00:00Z')
      const key = `guest_booking_reminder:${place}:2026-11-12T10:00`
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, key])
      expect(await composed(key)).toMatchObject({ kind: 'email' })
    })
    await run('guest-tick-off-another', async (context) => {
      const { bookingId, place } = await samsWithMosAddress(context)
      // Alex's place back on an address no customer has; Mo's tick off is nothing to it.
      await db.query("UPDATE booking_guests SET guest_email = 'alex@example.com' WHERE id = $1::uuid", [place])
      await mosTick(false)
      at('2026-11-11T10:00:00Z')
      expect(await queue()).toEqual([`booking_reminder:${bookingId}:2026-11-12T10:00`, `guest_booking_reminder:${place}:2026-11-12T10:00`])
    })
  })
})
