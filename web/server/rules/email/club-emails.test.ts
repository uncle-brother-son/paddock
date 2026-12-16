import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as settingsRoute, POST as setSettingsRoute } from '@/app/api/v1/staff/email-settings/route'
import type { Db } from '@/server/db'
import { openProblems, queueClubEmails } from '@/server/rules/email/club-emails'
import { composeEmail } from '@/server/rules/email/compose'
import { EMAIL_SETTINGS_WORDS } from '@/server/rules/email/settings'
import { STAFF_ADMIN_WORDS } from '@/server/rules/staff/failure-messages'
import { ADMIN_TEST_KEY, pressRoute } from '@/server/rules/testing/admin-routes'
import { insert } from '@/server/rules/testing/database'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { CLOSE_ACCOUNT_SQL, EMAILS_FROM_SQL, keepEmail, linesOf, OUTBOX_CONFIG, outboxReads } from '@/server/rules/testing/outbox-emails'
import { ID, mo, MO_SUBSCRIPTION, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W104 items 15 to 17: the club's own emails (club-emails.ts writes them, compose-club.ts makes them), and the
// setting that turns the new booking emails off (settings.ts, through its route). On the replay's live schema with
// migration 053's row. The clock starts at 10 Nov 2026 09:00 (London is on GMT).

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
  process.env.STAFF_API_KEY = ADMIN_TEST_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

const { row, rows, made, emailOf } = outboxReads(() => db)
const FRAN = 'front.desk@example.com'

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w104-club-${name}`,
      async seed(seedDb, stripe) {
        await seedToMove(seedDb, stripe)
        await seedDb.query(EMAILS_FROM_SQL)
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        await insert(seedDb, 'staff', { first_name: 'Fran', last_name: 'Desk', email: FRAN, role: 'staff', can_issue_refunds: false, can_manage_pricing: false, active: true })
      },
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

const at = (moment: string) => vi.setSystemTime(Date.parse(moment))
const minutesLater = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const HOURS = 60

async function queue(kind?: string): Promise<string[]> {
  const answer = await queueClubEmails(db)
  expect(answer.failed).toEqual([])
  return kind === undefined ? answer.keys : answer.keys.filter((key) => key.startsWith(`${kind}:`))
}
const one = async (kind: string): Promise<string> => {
  const keys = await queue(kind)
  expect(keys, kind).toHaveLength(1)
  return keys[0] as string
}

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const towels = (quantity: number) => ({ addons: [{ addonId: ID.addon, quantity, unitPrice: 5, systemUnitPrice: 5, redemptionSource: 'paid' }] })
const privateHire = { ...paidSeat([sam, alex]), sessionId: ID.privateSession }
const places = {
  eventId: ID.event,
  accountHolderAttending: true,
  guestsOver18Confirmed: true,
  attendees: [
    { name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01', isAccountHolder: true },
    { name: 'Bea Guest', email: 'bea@example.com', isAccountHolder: false },
  ],
}
async function ordered({ call }: ScenarioContext, order: Record<string, unknown>): Promise<{ orderId: string; bookingId: string; eventBookingId: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, ...onCard, ...order })) as Record<string, unknown>
  if (!placed['orderId']) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  minutesLater(1)
  return { orderId: String(placed['orderId']), bookingId: String(placed['bookingId'] ?? ''), eventBookingId: String(placed['eventBookingId'] ?? '') }
}

// ---------------------------------------------------------------------------------------------------------------------

describe('item 15: the next day’s summary', () => {
  it('from 18:00 London’s time the evening before, once; a missed run still owes it until 09:00 on the day', async () => {
    await run('summary-when', async () => {
      at('2026-11-11T17:59:00Z')
      expect(await queue('staff_daily_summary')).toEqual([])
      at('2026-11-11T18:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2026-11-12'])
      for (const later of ['2026-11-11T18:05:00Z', '2026-11-11T23:59:00Z', '2026-11-12T00:01:00Z', '2026-11-12T08:59:00Z']) {
        at(later)
        expect(await queue('staff_daily_summary'), later).toEqual([])
      }
      at('2026-11-12T18:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2026-11-13'])
    })
    await run('summary-missed', async () => {
      at('2026-11-12T08:59:00Z')
      const key = await one('staff_daily_summary')
      expect(key).toBe('staff_daily_summary:2026-11-12')
      expect((await emailOf(key)).subject).toBe('Today at The Paddock: Thursday 12 November')
    })
    await run('summary-too-late', async () => {
      at('2026-11-12T09:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual([])
    })
  })

  it('18:00 is London’s on both sides of the clocks changing: 28 March and 31 October 2027', async () => {
    await run('summary-clocks', async () => {
      at('2027-03-27T17:59:00Z')
      expect(await queue('staff_daily_summary')).toEqual([])
      at('2027-03-27T18:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2027-03-28'])
      at('2027-03-28T16:59:00Z')
      expect(await queue('staff_daily_summary')).toEqual([])
      at('2027-03-28T17:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2027-03-29'])
      at('2027-10-30T17:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2027-10-31'])
      at('2027-10-31T17:30:00Z')
      expect(await queue('staff_daily_summary')).toEqual([])
      at('2027-10-31T18:00:00Z')
      expect(await queue('staff_daily_summary')).toEqual(['staff_daily_summary:2027-11-01'])
    })
  })

  it('a day with nothing booked is told of too', async () => {
    await run('summary-nothing', async () => {
      at('2026-11-17T18:00:00Z')
      const email = await emailOf(await one('staff_daily_summary'))
      keepEmail('15-daily-summary-nothing-booked', email)
      expect(email).toMatchObject({ to: 'orders@paddock.test', subject: 'Tomorrow at The Paddock: Wednesday 18 November' })
      expect(linesOf(email)).toContain('Nothing booked tomorrow.')
    })
  })

  it('a full day: each session with its bookings, the event with its attendees, the add-ons counted, and who hasn’t signed', async () => {
    await run('summary-full', async (context) => {
      await db.query("UPDATE events SET starts_at = '2026-11-12 19:00:00+00', ends_at = '2026-11-12 21:00:00+00', refund_cutoff_at = '2026-11-11 19:00:00+00' WHERE id = $1", [ID.event])
      const seats = await ordered(context, { booking: { ...paidSeat([sam, alex]), ...towels(2) } })
      await ordered(context, { customerId: ID.member, booking: { ...paidSeat([mo]), ...towels(1) } })
      const bo = await insert(db, 'customers', { first_name: 'Bo', last_name: 'Hire', email: 'bo@example.com', date_of_birth: '1990-01-01' })
      const bosGuests = [{ name: 'Bo Hire', email: 'bo@example.com', dateOfBirth: '1990-01-01' }, { name: 'Cy Guest', email: 'cy@example.com' }]
      const robes = { addons: [{ addonId: ID.robe, quantity: 2, unitPrice: 10, systemUnitPrice: 10, redemptionSource: 'paid' }] }
      await ordered(context, { customerId: bo, booking: { ...paidSeat(bosGuests), sessionId: ID.privateSession, ...robes }, payment: { method: 'cash', confirmedCashAmount: 120 } })
      // Booked at its own time, where it has a price; then onto this day.
      await db.query("UPDATE sessions SET start_time = '2026-11-12 14:00:00+00', end_time = '2026-11-12 16:00:00+00' WHERE id = $1", [ID.privateSession])
      await ordered(context, { event: places })
      // On the day, but not happening: a checkout not finished, and a booking cancelled. And one on another day.
      const nobody = await insert(db, 'customers', { first_name: 'Not', last_name: 'Coming', email: 'not@example.com', date_of_birth: '1990-01-01' })
      await insert(db, 'bookings', { customer_id: nobody, session_id: ID.session, party_size: 2, price_paid: '0', status: 'cancelled' })
      await insert(db, 'bookings', { customer_id: nobody, session_id: ID.session, party_size: 1, price_paid: '20.00', status: 'pending', start_time: '2026-11-12 10:00:00+00', end_time: '2026-11-12 11:00:00+00' })
      await insert(db, 'bookings', { customer_id: nobody, session_id: ID.peakSession, party_size: 1, price_paid: '20.00', status: 'confirmed', start_time: '2026-11-14 18:00:00+00', end_time: '2026-11-14 19:00:00+00' })
      await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_accepted_at = now() WHERE guest_name = 'Mo Member'")
      await db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = now() + interval '1 day' WHERE id = $1", [seats.bookingId])
      at('2026-11-11T18:00:00Z')
      const email = await emailOf(await one('staff_daily_summary'))
      keepEmail('15-daily-summary', email)
      expect(email.subject).toBe('Tomorrow at The Paddock: Thursday 12 November')
      expect(linesOf(email)).toMatchInlineSnapshot(`
        [
          "https://paddock.test",
          "THURSDAY 12 NOVEMBER",
          "Tomorrow: 2 sessions with 5 people booked, and 1 event.",
          "10:00 - Sauna (public):",
          "Sam Test - 2 people - payment needed",
          "Mo Member - 1 person",
          "14:00 - Private Hire (private):",
          "Bo Hire - 2 people",
          "19:00 - Full Moon Sauna (event):",
          "Sam Test - 2 places",
          "Coming: Sam Test, Bea Guest",
          "Add-ons to get ready:",
          "2 x Robe",
          "3 x Towel",
          "Still to sign their waiver:",
          "Alex Guest - 10:00 - booked by Sam Test",
          "Sam Test - 10:00",
          "Bo Hire - 14:00",
          "Cy Guest - 14:00 - booked by Bo Hire",
          "Bea Guest - 19:00 - booked by Sam Test",
          "Sam Test - 19:00",
          "©2026 The Paddock Wellness Club",
        ]
      `)
    })
  })

  it('ended with nothing sent once its day has passed', async () => {
    await run('summary-past', async () => {
      at('2026-11-11T18:00:00Z')
      const key = await one('staff_daily_summary')
      at('2026-11-13T00:01:00Z')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'too_late' })
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

const audit = (action: string, entityType: string, entityId: string, details: unknown) =>
  db.query("INSERT INTO audit_log (actor_type, action, entity_type, entity_id, details, at) VALUES ('system', $1, $2, $3, $4::text::jsonb, now())", [action, entityType, entityId, JSON.stringify(details)])
const order = (more: Record<string, unknown>) => insert(db, 'orders', { customer_id: ID.customer, order_total: '12.00', payment_status: 'pending', order_source: 'staff_created', ...more })
const notice = (id: string, outcome: string | null) => db.query("INSERT INTO stripe_webhook_events (event_id, event_type, outcome) VALUES ($1, 'invoice.paid', $2)", [id, outcome])

/** Each problem, made the plainest way and old enough to tell of; and put right. */
const PROBLEMS: Record<string, { open(): Promise<string>; sort(): Promise<unknown>; subject: string; says: RegExp }> = {
  membership_overdue: {
    async open() {
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due', next_renewal_date = '2026-11-08' WHERE id = $1", [ID.membership])
      return `${ID.membership}:2026-11-08`
    },
    sort: () => db.query("UPDATE customer_memberships SET subscription_status = 'active', next_renewal_date = '2026-12-08' WHERE id = $1", [ID.membership]),
    subject: 'a membership payment is overdue',
    says: /^Mo Member’s Core membership payment of £40 was due on 8 November 2026 and hasn’t been paid\.$/,
  },
  order_stuck: {
    async open() {
      const id = await order({ reader_payment: JSON.stringify({ method: 'card', payment_intent_id: 'pi_w104_held', created_at: new Date().toISOString() }) })
      minutesLater(61)
      return id
    },
    sort: () => db.query("UPDATE orders SET payment_status = 'paid'"),
    subject: 'order PAD-',
    says: /^Order PAD-\d+ for Sam Test \(£12\) has been waiting for its payment for over an hour\.$/,
  },
  reader_refund: {
    async open() {
      const id = await order({ payment_status: 'failed' })
      await audit('order.charge_without_order', 'order', id, { paymentIntentId: 'pi_w104_late', amount: 1200 })
      minutesLater(1)
      await audit('order.reconcile', 'order', id, { outcome: 'refund_failed', refund: { paymentIntentId: 'pi_w104_late', state: 'failed' } })
      return 'pi_w104_late'
    },
    sort: () => db.query("UPDATE audit_log SET details = jsonb_set(details, '{refund,state}', '\"confirmed\"') WHERE details ? 'refund'"),
    subject: 'a payment needs refunding by hand',
    says: /^A payment of £12\.00 \(pi_w104_late\) .*press Mark refunded/,
  },
  webhook_error: {
    async open() {
      await notice('evt_w104_error', 'error')
      minutesLater(61)
      return ''
    },
    sort: () => db.query("UPDATE stripe_webhook_events SET outcome = 'processed'"),
    subject: 'messages from Stripe are failing',
    // Its own words, not the Orders page's: those speak of "this page".
    says: /^The booking system couldn’t take in 1 message from Stripe\. The oldest came in at 09:00 on Tuesday 10 November\.$/,
  },
  webhook_quiet: {
    async open() {
      await notice('evt_w104_last', 'processed')
      await db.query("UPDATE customer_memberships SET next_renewal_date = '2026-11-11' WHERE id = $1", [ID.membership])
      at('2026-11-13T10:00:00Z')
      return ''
    },
    sort: () => notice('evt_w104_new', 'processed'),
    subject: 'messages from Stripe have stopped',
    says: /^Nothing has arrived from Stripe since .+, and at least one membership payment should have come in since then\.$/,
  },
}

describe('item 16: something that needs a person', () => {
  it('nothing wrong: nothing is told', async () => {
    await run('alerts-none', async (context) => {
      await ordered(context, { booking: paidSeat([sam]) })
      expect(await openProblems(db)).toEqual({ problems: [], failed: [] })
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it.each(Object.keys(PROBLEMS))('%s: told of once; once more a day later if it is still open; then never again', async (problem) => {
    const { open, subject, says } = PROBLEMS[problem] as NonNullable<(typeof PROBLEMS)[string]>
    await run(`alert-${problem}`, async () => {
      const id = await open()
      const key = await one('staff_alert')
      expect(key.startsWith(`staff_alert:${problem}:${id}`)).toBe(true)
      const email = await emailOf(key)
      keepEmail(`16-alert-${problem.replaceAll('_', '-')}`, email)
      expect(email.to).toBe('orders@paddock.test')
      expect(email.subject.startsWith(`Needs attention: ${subject}`)).toBe(true)
      expect(linesOf(email).some((line) => says.test(line)), linesOf(email).join('\n')).toBe(true)
      expect(email.text).not.toMatch(/this page|undefined|null/)
      minutesLater(23 * HOURS)
      expect(await queue('staff_alert')).toEqual([])
      minutesLater(61)
      expect(await queue('staff_alert')).toEqual([`${key}:again`])
      const again = await emailOf(`${key}:again`)
      if (problem === 'membership_overdue') keepEmail('16-alert-reminder', again)
      expect(again.subject.startsWith(`Still needs attention: ${subject}`)).toBe(true)
      minutesLater(24 * HOURS)
      expect(await queue('staff_alert')).toEqual([])
      minutesLater(48 * HOURS)
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it.each(Object.keys(PROBLEMS))('%s: put right before the email goes, nothing is sent; put right within the day, no reminder', async (problem) => {
    const { open, sort } = PROBLEMS[problem] as NonNullable<(typeof PROBLEMS)[string]>
    await run(`sorted-${problem}`, async () => {
      await open()
      const key = await one('staff_alert')
      await sort()
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'sorted' })
      minutesLater(25 * HOURS)
      if (problem === 'webhook_quiet') await notice('evt_w104_newer', 'processed')
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it('not too soon: an order under an hour old, a membership due yesterday, a notice that failed just now', async () => {
    await run('alerts-too-soon', async () => {
      await order({ reader_payment: JSON.stringify({ method: 'card', payment_intent_id: 'pi_w104_new', created_at: new Date().toISOString() }) })
      await notice('evt_w104_now', 'error')
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due', next_renewal_date = '2026-11-09' WHERE id = $1", [ID.membership])
      minutesLater(59)
      expect(await queue('staff_alert')).toEqual([])
      at('2026-11-11T00:30:00Z')
      expect(await queue('staff_alert')).toHaveLength(3)
    })
  })

  it('a webhook failing notice after notice is one problem, not one a notice', async () => {
    await run('alerts-webhook-many', async () => {
      await notice('evt_w104_1', 'error')
      minutesLater(30)
      await notice('evt_w104_2', 'error')
      minutesLater(61)
      expect(await queue('staff_alert')).toHaveLength(1)
      // The oldest goes through and the next is now the oldest: still the same trouble.
      await db.query("UPDATE stripe_webhook_events SET outcome = 'processed' WHERE event_id = 'evt_w104_1'")
      minutesLater(30)
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it('Stripe quiet, but no payment was due: nothing is wrong', async () => {
    await run('alerts-quiet-and-fine', async () => {
      at('2026-11-20T10:00:00Z')
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it('an email given up: told of once, with no reminder; an alert that can’t be sent never owes another', async () => {
    await run('alerts-given-up', async (context) => {
      const { orderId } = await ordered(context, { booking: paidSeat([sam]) })
      await db.query("UPDATE email_outbox SET given_up_at = now(), attempts = 6, last_error = 'Resend said no.' WHERE order_id = $1 AND kind = 'order_confirmation'", [orderId])
      const key = await one('staff_alert')
      const email = await emailOf(key)
      keepEmail('16-alert-email-given-up', email)
      expect(email.subject).toBe('Needs attention: an email couldn’t be sent')
      expect(linesOf(email).some((line) => line.includes('to sam@example.com after 6 tries. The last try said: Resend said no. Check the address'))).toBe(true)
      minutesLater(25 * HOURS)
      expect(await queue('staff_alert')).toEqual([])
      await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key = $1", [key])
      expect(await queue('staff_alert')).toEqual([])
    })
  })

  it('one check that fails hides only itself', async () => {
    await run('alerts-one-fails', async () => {
      await (PROBLEMS['membership_overdue'] as NonNullable<(typeof PROBLEMS)[string]>).open()
      const failing = { ...db, query: ((sql: string, params?: never[]) => (sql.includes('FROM stripe_webhook_events w') ? Promise.reject(new Error('no such luck')) : db.query(sql, params))) as Db['query'] } as Db
      const answer = await queueClubEmails(failing)
      expect(answer.failed).toEqual([{ kind: 'staff_alert (webhook quiet)', error: 'Error: no such luck' }])
      expect(answer.keys).toEqual([`staff_alert:membership_overdue:${ID.membership}:2026-11-08`])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('item 17: new private hire and event bookings', () => {
  it('each is told of once, with who, when and how many; a public session isn’t', async () => {
    await run('new-bookings', async (context) => {
      await ordered(context, { booking: paidSeat([sam]) })
      expect(await queue('staff_new_booking')).toEqual([])
      const hire = await ordered(context, { booking: { ...privateHire, ...towels(2) } })
      const event = await ordered(context, { event: places })
      expect((await queue('staff_new_booking')).sort()).toEqual([`staff_new_booking:${hire.bookingId}`, `staff_new_booking:${event.eventBookingId}`].sort())
      expect(await queue('staff_new_booking')).toEqual([])

      const hired = await emailOf(`staff_new_booking:${hire.bookingId}`)
      keepEmail('17-new-private-hire', hired)
      expect(hired.to).toBe('orders@paddock.test')
      expect(hired.subject).toMatch(/^New private hire: .*13 November/)
      expect(linesOf(hired)).toEqual(expect.arrayContaining(['Sam Test has booked a private session for 2 people.', '2 x Towel', 'sam@example.com']))
      const joined = await emailOf(`staff_new_booking:${event.eventBookingId}`)
      keepEmail('17-new-event-booking', joined)
      expect(joined.subject).toBe('New event booking: Full Moon Sauna')
      expect(linesOf(joined)).toContain('Sam Test has booked 2 places.')

      await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [hire.bookingId])
      expect(await made(`staff_new_booking:${hire.bookingId}`)).toEqual({ kind: 'skip', reason: 'booking_cancelled' })
    })
  })

  it('a booking from the website is told of once its payment has gone through, not while it waits', async () => {
    await run('new-bookings-website', async () => {
      const bookingId = await insert(db, 'bookings', { customer_id: ID.customer, session_id: ID.privateSession, party_size: 4, price_paid: '100.00', status: 'pending' })
      expect(await queue('staff_new_booking')).toEqual([])
      await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [bookingId])
      expect(await queue('staff_new_booking')).toEqual([`staff_new_booking:${bookingId}`])
      await db.query(CLOSE_ACCOUNT_SQL, [ID.customer])
      expect((await emailOf(`staff_new_booking:${bookingId}`)).html).not.toContain('closed.invalid')
    })
  })

  it('the setting: on to start with; off, none; on again, only those made from then on. Manage pricing to change it', async () => {
    await run('new-bookings-setting', async (context) => {
      const get = () => pressRoute(settingsRoute, 'GET', { email: FRAN })
      const set = (newBookingEmails: boolean, email: string = REPLAY_USER.email) => pressRoute(setSettingsRoute, 'POST', { email, body: { newBookingEmails } })
      expect((await get()).data).toEqual({ newBookingEmails: true })
      expect((await set(false, FRAN)).error?.message).toBe(STAFF_ADMIN_WORDS.pricingStaff.youDoNotHavePermissionManage)
      expect((await get()).data).toEqual({ newBookingEmails: true })
      expect((await set(false)).data).toEqual({ newBookingEmails: false })
      const event = await ordered(context, { event: places })
      expect(await queue('staff_new_booking')).toEqual([])
      expect((await set(true)).data).toEqual({ newBookingEmails: true })
      expect(await queue('staff_new_booking')).toEqual([])
      minutesLater(1)
      const hire = await ordered(context, { booking: privateHire })
      // On pressed twice loses nothing made in between.
      expect((await set(true)).data).toEqual({ newBookingEmails: true })
      expect(await queue('staff_new_booking')).toEqual([`staff_new_booking:${hire.bookingId}`])
      expect(event.eventBookingId).not.toBe('')
      expect((await db.query<{ action: string }>("SELECT action FROM audit_log WHERE action = 'email_settings.set'")).length).toBeGreaterThanOrEqual(2)
    })
  })

  it('without 053 the setting says it isn’t set up, and the schedule writes nothing', async () => {
    await run('no-settings', async () => {
      await db.query('DELETE FROM email_settings')
      at('2026-11-11T18:00:00Z')
      expect(await queueClubEmails(db)).toEqual({ ran: false, keys: [], failed: [] })
      expect((await pressRoute(settingsRoute, 'GET', { email: FRAN })).error?.message).toBe(EMAIL_SETTINGS_WORDS.notSetUp)
    })
  })
})

describe('the club’s address', () => {
  it('missing: the email isn’t lost, it is tried again', async () => {
    await run('no-address', async () => {
      at('2026-11-11T18:00:00Z')
      const key = await one('staff_daily_summary')
      expect(await composeEmail(db, await row(key), { ...OUTBOX_CONFIG, staffAddress: null })).toMatchObject({ kind: 'fault', retry: true })
      expect(await rows('staff_daily_summary')).toHaveLength(1)
    })
  })
})
