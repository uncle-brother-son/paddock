import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as cancelRoute } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/route'
import { POST as cancelQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/quote/route'
import { POST as moveRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/route'
import { POST as moveQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/move/quote/route'
import { POST as deskCancelCreditRoute } from '@/app/api/v1/staff/bookings/[bookingId]/cancel-credit/route'
import { POST as deskGuestsRoute } from '@/app/api/v1/staff/bookings/[bookingId]/guests/route'
import { POST as deskMoveRoute } from '@/app/api/v1/staff/bookings/[bookingId]/move/route'
import { POST as deskMoveQuoteRoute } from '@/app/api/v1/staff/bookings/[bookingId]/move/quote/route'
import { POST as deskRemoveRoute } from '@/app/api/v1/staff/bookings/guests/[guestId]/remove/route'
import { POST as deskRemoveQuoteRoute } from '@/app/api/v1/staff/bookings/guests/[guestId]/remove/quote/route'
import type { BookingChangeOutput, BookingMoveQuote, CustomerBookingCancelOutput, CustomerBookingCancelQuote } from '@/contracts'
import type { Db } from '@/server/db'
import { holdForWriting, planOf, readFacts, reportOf, undoRun, writePlan } from '../../../../scripts/wix-membership-bookings/bookings.mjs'
import { dataOf, finishPayment, LOGINS_SQL, MO, ON_A_CARD, payingAs, post, refusalOf, SAM, seedToMove } from './customer-changes'
import { insert } from './database'
import { bea, ID, memberCredit, mo, paidSeat } from './replay/scenarios'
import { replayStripe } from './replay/stripe-binding'
import { BOOKING_KINDS_ON, withSwitch } from './sweep/booking-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment, type ScenarioContext } from './sweep/run'
import { workerSide } from './sweep/worker'

// Brief W136 (WQ509): the bookings members made on Wix with their membership (scripts/wix-membership-bookings), as the import
// left them, then run through the script, then moved, cancelled and given guests through the website's and the desk's routes.
//
// The replay's clock is 10 Nov 2026 09:00. Mo is a Core member whose credit month is 10 Nov to 9 Dec; Sam has no membership.
// Core is £20 (12 and 20 Nov) and a member's credit covers it; so it does Quiet, £25 (16 Nov); Peak, £25.50 (14 Nov), it
// doesn't: there a Core member pays £21.68.

vi.setConfig({ testTimeout: 60_000 })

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
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    throw new Error('no Cloudflare context')
  },
}))
vi.mock('@/server/email/resend', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/server/email/resend')>()), sendOwedEmailsNow: async () => null }))

const KEY = 'test-staff-api-key'
let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

const QUIET = { band: '10000000-0000-4000-8000-0000000000b1', session: '10000000-0000-4000-8000-0000000000b2' }
const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w136-${name}`,
      async seed(seedDb, stripe) {
        await seedToMove(seedDb, stripe)
        await insert(seedDb, 'session_bands', { id: QUIET.band, code: 'quiet', name: 'Quiet', price: '25.00' })
        await insert(seedDb, 'membership_band_terms', { membership_level: 'core', band_id: QUIET.band, credit_eligible: true })
        await insert(seedDb, 'sessions', { id: QUIET.session, service_type_id: ID.serviceType, start_time: '2026-11-16 10:00:00+00', end_time: '2026-11-16 11:00:00+00', type: 'public', capacity: 10, band_id: QUIET.band })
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

// --- A booking as the import wrote it

const MEMBERSHIP = 'Paid on Wix with a membership'
interface Wix {
  customer?: string
  session?: string
  people?: number
  /** The day it was made on Wix. */
  made?: string
  paid?: string
  more?: Record<string, unknown>
}
let wixId = 0
async function fromWix({ customer = ID.member, session = ID.session, people = 1, made = '2026-11-10', paid = MEMBERSHIP, more = {} }: Wix = {}): Promise<string> {
  const id = crypto.randomUUID()
  const [at] = await db.query<{ starts: string; ends: string; band: string | null }>('SELECT start_time::text AS starts, end_time::text AS ends, band_id AS band FROM sessions WHERE id = $1::uuid', [session])
  await insert(db, 'bookings', {
    id, session_id: session, customer_id: customer, party_size: people, status: 'confirmed', price_paid: '0', redemption_source: 'paid',
    start_time: at?.starts, end_time: at?.ends, band_id: at?.band, wix_booking_id: `wix-${(wixId += 1)}`, paid_elsewhere: paid, ...more,
  })
  for (let n = 0; n < people; n += 1) {
    await insert(db, 'booking_guests', {
      booking_id: id, guest_type: n === 0 ? 'account_holder' : 'additional_guest', guest_name: n === 0 ? 'The Booker' : `Guest ${n}`, waiver_accepted: true, waiver_version: 'Wix',
      waiver_accepted_at: `${made}T08:00:00Z`, unit_price: '0', pay_by: 'paid', created_at: `2026-11-10T08:00:00.00${n}Z`,
    })
  }
  if (more.status !== 'cancelled') await db.query('UPDATE sessions SET total_booked = total_booked + $2::int WHERE id = $1::uuid', [session, people])
  return id
}
/** Wix's "sessions left": what the import gave the month, the sessions already booked on Wix left out of it. */
const sessionsLeft = (n: number) => db.query('UPDATE membership_credit_periods SET credits_allocated = $2::int WHERE id = $1::uuid', [ID.creditPeriod, n])

// --- The script, as index.mjs runs it

const write = () =>
  db.transaction(async (tx) => {
    await holdForWriting(tx)
    const facts = await readFacts(tx, { hold: true })
    const plan = planOf(facts)
    const runId = await writePlan(tx, facts, plan)
    return { plan, runId, report: reportOf(facts, plan, runId) }
  })
const undo = (runId: string, { write: writes = true } = {}) =>
  db.transaction(async (tx) => {
    if (writes) await holdForWriting(tx)
    return undoRun(tx, await readFacts(tx, { hold: writes }), runId, { write: writes })
  })

// --- What the tests read

/** Mo's credits left, as every screen reads them. */
const creditsLeft = async () => (await db.query<{ left: number }>('SELECT credits_remaining AS left FROM membership_current_credits WHERE membership_id = $1::uuid', [ID.membership]))[0]?.left
const bookingOf = async (id: string) =>
  (
    await db.query<Record<string, unknown>>(
      'SELECT session_id AS session, status, price_paid::text AS paid, redemption_source AS source, credit_period_id AS period, redeemed_membership_id AS membership FROM bookings WHERE id = $1::uuid',
      [id]
    )
  )[0]
const seatsOf = async (id: string) =>
  (await db.query<{ price: string | null; by: string }>('SELECT unit_price::text AS price, pay_by AS by FROM booking_guests WHERE booking_id = $1::uuid ORDER BY created_at, id', [id])).map((seat) => [seat.price, seat.by])
const balanceOf = async (customerId: string) => (await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1::uuid', [customerId]))[0]?.balance
/** Every row the script can touch, without the time a row was last written. */
const everything = async () => ({
  bookings: await db.query("SELECT to_jsonb(b) - 'updated_at' AS row FROM bookings b ORDER BY b.id"),
  seats: await db.query('SELECT to_jsonb(g) AS row FROM booking_guests g ORDER BY g.id'),
  months: await db.query('SELECT to_jsonb(p) AS row FROM membership_credit_periods p ORDER BY p.id'),
  memberships: await db.query('SELECT to_jsonb(m) AS row FROM customer_memberships m ORDER BY m.id'),
  customers: await db.query('SELECT to_jsonb(c) AS row FROM customers c ORDER BY c.id'),
  sessions: await db.query('SELECT to_jsonb(s) AS row FROM sessions s ORDER BY s.id'),
})

// --- The website's presses, as the page makes them, and the desk's

const url = (bookingId: string, press: string) => `/api/v1/customer/bookings/${bookingId}/${press}`
const quoteMove = (bookingId: string, session: string, as = MO) => post<BookingMoveQuote>(moveQuoteRoute, url(bookingId, 'move/quote'), { bookingId }, { session, pay: ON_A_CARD }, { as })
async function moves(bookingId: string, session: string, as = MO) {
  const quote = dataOf(await quoteMove(bookingId, session, as))
  const body = { session, storeCreditBack: quote.storeCreditBack, credit: quote.credit, pay: payingAs(quote) }
  return dataOf(await post<BookingChangeOutput>(moveRoute, url(bookingId, 'move'), { bookingId }, body, { as, key: crypto.randomUUID() }))
}
async function cancels(bookingId: string, as = MO) {
  const { storeCredit } = dataOf(await post<CustomerBookingCancelQuote>(cancelQuoteRoute, url(bookingId, 'cancel/quote'), { bookingId }, {}, { as }))
  return dataOf(await post<CustomerBookingCancelOutput>(cancelRoute, url(bookingId, 'cancel'), { bookingId }, { confirmed: { storeCredit } }, { as, key: crypto.randomUUID() }))
}

type DeskAnswer = { ok: boolean; data?: Record<string, unknown>; error?: { details?: { reason?: string; priceImpact?: Record<string, unknown> } } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
const desk = (route: unknown, params: Record<string, string>, body: unknown): Promise<DeskAnswer> =>
  withSwitch(BOOKING_KINDS_ON, async () => {
    const response = await (route as Handler)(
      new Request('https://worker.test/api/v1/staff/bookings', {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve(params) }
    )
    return (await response.json()) as DeskAnswer
  })
const impactOf = async (bookingId: string, newSessionId: string) =>
  (await desk(deskMoveQuoteRoute, { bookingId }, { newSessionId })).data?.priceImpact as { amountDue: number; legacyPricing: boolean; seatDeltas: Array<Record<string, unknown>> }
const deskMoves = async (bookingId: string, newSessionId: string) =>
  desk(deskMoveRoute, { bookingId }, { newSessionId, confirmed: true, figures: { amountDue: (await impactOf(bookingId, newSessionId)).amountDue, toCollect: 0 } })

// --- The balances

describe('what the script changes today: nothing anybody has', () => {
  it('every booking still to come is on the credit month it was made in, and nobody’s credits left move; a second run finds nothing to do', async () => {
    await run('balances', async () => {
      // Wix said 2 left, with these three already booked.
      await sessionsLeft(2)
      const own = [await fromWix(), await fromWix({ session: ID.laterPublicSession }), await fromWix({ session: QUIET.session, people: 2 })]
      const before = await everything()
      expect(await creditsLeft()).toBe(2)

      const { report, plan } = await write()
      expect(await creditsLeft()).toBe(2)
      expect(plan.left).toEqual({})
      for (const id of own) expect(await bookingOf(id)).toMatchObject({ status: 'confirmed', source: 'membership_credit', period: ID.creditPeriod, membership: null })
      expect(await seatsOf(own[0] as string)).toEqual([['20.00', 'membership_credit']])
      expect([await seatsOf(own[2] as string), (await bookingOf(own[2] as string))?.paid]).toEqual([[['25.00', 'membership_credit'], ['25.00', 'paid']], '25.00'])
      // Wix's 2, and the three it had left out, so the month's own sum is right too.
      expect(await db.query('SELECT credits_allocated AS n FROM membership_credit_periods')).toEqual([{ n: 5 }])
      expect(report).toContain('- put on the member’s credits: 3 (1 people), 0 of them Unlimited')
      expect(report).toContain('priced at their session’s band, as paid: 1 (£25.00 in all)')
      const after = await everything()
      expect([after.memberships, after.customers, after.sessions]).toEqual([before.memberships, before.customers, before.sessions])

      const again = await write()
      expect([again.plan.bookings, again.plan.left]).toEqual([[], { done: 3 }])
      expect(await everything()).toEqual(after)
    })
  })

  it('an Unlimited month counts nothing, before or after', async () => {
    await run('unlimited', async () => {
      await db.query('UPDATE membership_credit_periods SET is_unlimited = true, credits_allocated = 0')
      const id = await fromWix()
      await write()
      expect(await bookingOf(id)).toMatchObject({ source: 'membership_credit', period: ID.creditPeriod })
      expect(await db.query('SELECT credits_allocated AS n, is_unlimited AS u FROM membership_credit_periods')).toEqual([{ n: 0, u: true }])
      expect((await moves(id, ID.laterPublicSession)).payment).toBeNull()
      expect(await cancels(id)).toMatchObject({ creditReturned: 'membership_credit', creditUsableAgain: true })
    })
  })

  it('a run that would change somebody’s credits stops, and writes nothing', async () => {
    await run('stops', async () => {
      await fromWix()
      const before = await everything()
      const spoilt = db.transaction(async (tx) => {
        const facts = await readFacts(tx, { hold: true })
        const plan = planOf(facts)
        // As if its month counted nothing, so the allowance isn't raised with it.
        for (const one of plan.bookings) one.period = { ...one.period, is_unlimited: true }
        return writePlan(tx, facts, plan)
      })
      await expect(spoilt).rejects.toThrow('Somebody’s credits left would have changed. Nothing was changed.')
      expect(await everything()).toEqual(before)
    })
  })

  it('a membership that stops being paid for doesn’t reach one: it stays confirmed, as today', async () => {
    await run('lapse', async () => {
      const id = await fromWix({ session: ID.laterPublicSession })
      await write()
      const [flagged] = await db.query<{ n: number }>("SELECT public.flag_uncovered_credit_bookings($1::uuid, '2026-11-10'::date) AS n", [ID.membership])
      expect([flagged?.n, (await bookingOf(id))?.status]).toEqual([0, 'confirmed'])
    })
  })

  it('left alone: already started, private, checked in, paid for here, or cancelled by staff', async () => {
    await run('left', async () => {
      await db.query("UPDATE sessions SET start_time = '2026-11-10 08:00:00+00', end_time = '2026-11-10 09:00:00+00' WHERE id = $1::uuid", [ID.peakSession])
      await fromWix({ session: ID.peakSession })
      await fromWix({ customer: ID.customer, session: ID.privateSession, paid: 'Nothing to pay on Wix' })
      await fromWix({ more: { checked_in_at: '2026-11-10T08:30:00Z' } })
      await fromWix({ session: ID.laterPublicSession, more: { price_paid: '5.50' } })
      await fromWix({ session: QUIET.session, more: { status: 'cancelled', cancelled_at: '2026-11-10T08:30:00Z' } })
      const before = await everything()
      expect((await write()).plan.left).toEqual({ started: 1, private: 1, changed: 2, staff: 1 })
      expect(await everything()).toEqual(before)
    })
  })
})

// --- Moving

describe('moved', () => {
  it('to the same band, and to another the membership covers: free, online and at the desk', async () => {
    await run('covered', async ({ stripe }) => {
      await sessionsLeft(0)
      const id = await fromWix()
      await write()
      expect(dataOf(await quoteMove(id, ID.laterPublicSession))).toMatchObject({ storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'kept' }, pay: { amountDue: '0.00' } })
      expect((await moves(id, ID.laterPublicSession)).payment).toBeNull()
      expect((await deskMoves(id, QUIET.session)).data).toMatchObject({ moved: true })
      expect(await bookingOf(id)).toMatchObject({ session: QUIET.session, paid: '0.00', source: 'membership_credit', period: ID.creditPeriod })
      expect([await creditsLeft(), stripe.calls.filter((call) => call.method === 'paymentIntents.create')]).toEqual([0, []])
    })
  })

  it('to a band it doesn’t cover: the whole price there and the credit back, exactly as a booking made here', async () => {
    await run('not-covered', async ({ call, stripe }) => {
      const here = (await call('createOrder', { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })) as { bookingId: string }
      const madeHere = [await impactOf(here.bookingId, ID.peakSession), { ...dataOf(await quoteMove(here.bookingId, ID.peakSession)), bookingId: null }]
      await cancels(here.bookingId)

      await sessionsLeft(0)
      const id = await fromWix()
      await write()
      const quote = dataOf(await quoteMove(id, ID.peakSession))
      expect([await impactOf(id, ID.peakSession), { ...quote, bookingId: null }]).toEqual(madeHere)
      expect(quote).toMatchObject({ credit: { kind: 'session', outcome: 'given_back' }, pay: { amountDue: '21.68' } })
      const { payment } = await moves(id, ID.peakSession)
      expect(payment).not.toBeNull()
      stripe.confirmCardPayment(payment?.paymentIntentId as string)
      expect(dataOf(await finishPayment(payment?.pendingId as string, MO)).status).toBe('paid')
      expect(await bookingOf(id)).toMatchObject({ session: ID.peakSession, paid: '21.68', source: 'paid', period: null })
      expect(await creditsLeft()).toBe(1)
    })
  })

  it('after the membership’s last day, or once it has ended: the whole price, as any membership booking', async () => {
    await run('last-day', async () => {
      const id = await fromWix()
      await write()
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-18' WHERE id = $1::uuid", [ID.membership])
      expect((await impactOf(id, QUIET.session)).amountDue).toBe(0)
      expect(await impactOf(id, ID.laterPublicSession)).toMatchObject({ amountDue: 20, seatDeltas: [{ payBy: 'paid', creditReleased: true }] })
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-09' WHERE id = $1::uuid", [ID.membership])
      expect(await impactOf(id, QUIET.session)).toMatchObject({ amountDue: 25, seatDeltas: [{ creditReleased: true }] })
    })
  })

  it('a member who has left and rejoined: on the membership they have now (Q54), which the booking then names', async () => {
    await run('rejoined', async () => {
      const id = await fromWix()
      await write()
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-09' WHERE id = $1::uuid", [ID.membership])
      const membership = await insert(db, 'customer_memberships', { customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-10', subscription_status: 'active', billing_frequency: 'monthly', created_at: '2026-11-10T08:00:00Z' })
      const period = await insert(db, 'membership_credit_periods', { membership_id: membership, period_start: '2026-11-10', period_end: '2026-12-09', credits_allocated: 4 })
      expect((await deskMoves(id, ID.laterPublicSession)).data).toMatchObject({ moved: true })
      expect(await bookingOf(id)).toMatchObject({ paid: '0.00', source: 'membership_credit', period, membership })
    })
  })

  it('with a guest: the guest’s difference only, and nothing in the same band', async () => {
    await run('guest', async () => {
      const id = await fromWix({ people: 2 })
      await write()
      expect((await impactOf(id, ID.laterPublicSession)).amountDue).toBe(0)
      expect(await impactOf(id, QUIET.session)).toMatchObject({ amountDue: 5, seatDeltas: [{ delta: 0, payBy: 'membership_credit' }, { delta: 5, payBy: 'paid' }] })
      expect(dataOf(await quoteMove(id, QUIET.session)).pay.amountDue).toBe('5.00')
      expect((await moves(id, ID.laterPublicSession)).payment).toBeNull()
      expect(await bookingOf(id)).toMatchObject({ paid: '20.00', source: 'membership_credit' })
    })
  })
})

// --- Cancelling, and guests

describe('cancelled', () => {
  it('online: the credit is theirs to use again, and a guest’s price goes to store credit', async () => {
    await run('cancel', async () => {
      await sessionsLeft(1)
      const id = await fromWix({ people: 2 })
      await write()
      expect(await creditsLeft()).toBe(1)
      expect(await cancels(id)).toMatchObject({ storeCreditRefunded: 20, creditReturned: 'membership_credit', creditUsableAgain: true })
      expect([await creditsLeft(), await balanceOf(ID.member)]).toEqual([2, '20.00'])
    })
  })

  it('at the desk, with Cancel & return credit', async () => {
    await run('desk-cancel', async () => {
      await sessionsLeft(1)
      const id = await fromWix()
      await write()
      expect((await desk(deskCancelCreditRoute, { bookingId: id }, { confirmed: { addonsRefund: 0 } })).ok).toBe(true)
      expect([(await bookingOf(id))?.status, await creditsLeft()]).toEqual(['cancelled', 2])
    })
  })

  it('one made in a month that has ended: its ended month is there for it, and nothing comes back to use', async () => {
    await run('earlier-month', async () => {
      await sessionsLeft(3)
      const ids = [await fromWix({ made: '2026-10-20' }), await fromWix({ made: '2026-11-09', session: ID.laterPublicSession }), await fromWix({ made: '2026-09-10', session: QUIET.session })]
      const { report } = await write()
      expect(report).toContain('to use: 3 (ended months added: 2)')
      expect(await db.query('SELECT period_start::text AS first, period_end::text AS last, credits_allocated AS n FROM membership_credit_periods ORDER BY period_start')).toEqual([
        { first: '2026-09-10', last: '2026-10-09', n: 1 },
        { first: '2026-10-10', last: '2026-11-09', n: 2 },
        { first: '2026-11-10', last: '2026-12-09', n: 3 },
      ])
      expect(await creditsLeft()).toBe(3)
      // Moved as any other: the membership covers the new session.
      const again = await insert(db, 'sessions', { service_type_id: ID.serviceType, start_time: '2026-11-24 10:00:00+00', end_time: '2026-11-24 11:00:00+00', type: 'public', capacity: 10, band_id: ID.band })
      expect((await impactOf(ids[0] as string, again)).amountDue).toBe(0)
      expect(await cancels(ids[0] as string)).toMatchObject({ creditReturned: 'membership_credit', creditUsableAgain: false })
      expect(await creditsLeft()).toBe(3)
      // The nightly job finds its months as they should be.
      expect(await db.query('SELECT public.allocate_membership_credit_periods() AS made')).toEqual([{ made: 0 }])
    })
  })

  it('online before the script ran: the credit it would have got, once; nothing for one staff cancelled or a person with no membership', async () => {
    await run('cancelled-before', async () => {
      await sessionsLeft(0)
      const [first, second] = [await fromWix(), await fromWix({ session: ID.laterPublicSession })]
      const nobodys = await fromWix({ customer: ID.customer, session: QUIET.session })
      expect(await cancels(first)).toMatchObject({ creditReturned: null, storeCreditRefunded: 0 })
      await cancels(nobodys, SAM)
      expect(await creditsLeft()).toBe(0)
      const { report, plan } = await write()
      expect(await creditsLeft()).toBe(1)
      expect(report).toContain('- cancelled online already, the credit given back: 1 (1 people), 1 of them to use now')
      expect(report).toContain('the same for every member, but for the 1 given back.')
      expect(plan.left).toEqual({ staff: 1 })
      expect(await bookingOf(first)).toMatchObject({ status: 'cancelled', source: 'membership_credit' })
      // And the other, cancelled after it.
      await cancels(second)
      expect(await creditsLeft()).toBe(2)
      expect((await write()).plan.bookings).toEqual([])
    })
  })
})

describe('guests at the desk', () => {
  it('one added pays their own price; the Wix guest removed gives back theirs, and the credit stays on the booking', async () => {
    await run('guests', async () => {
      await sessionsLeft(1)
      const id = await fromWix({ people: 2 })
      await write()
      const asked = await desk(deskGuestsRoute, { bookingId: id }, bea)
      expect(asked.error?.details?.priceImpact ?? asked.data?.priceImpact).toMatchObject({ amountDue: 20 })
      const [guest] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Guest 1'", [id])
      const guestId = guest?.id as string
      expect((await desk(deskRemoveQuoteRoute, { guestId }, {})).data).toMatchObject({ quote: { refundAmount: 20, refundable: true } })
      expect((await desk(deskRemoveRoute, { guestId }, { confirmedRefundAmount: 20, refundMethod: 'credit' })).ok).toBe(true)
      expect(await bookingOf(id)).toMatchObject({ paid: '0.00', source: 'membership_credit', period: ID.creditPeriod })
      expect([await balanceOf(ID.member), await creditsLeft()]).toEqual(['20.00', 1])
    })
  })
})

// --- No membership now

describe('nobody’s membership covers it now', () => {
  it.each([MEMBERSHIP, 'Nothing to pay on Wix'])('%s: the desk moves it for nothing, and the website says to get in touch', async (paid) => {
    await run(`unpriced-${paid.length}`, async () => {
      const id = await fromWix({ customer: ID.customer, people: 3, paid })
      const { report } = await write()
      expect(report).toContain('- no membership now, so the places have no price: 1 (1 people, 3 places)')
      expect(await bookingOf(id)).toMatchObject({ source: 'paid', paid: '0.00', period: null })
      expect((await seatsOf(id)).map(([price]) => price)).toEqual([null, null, null])
      expect(refusalOf(await quoteMove(id, ID.peakSession, SAM))).toMatchObject({ code: 'CONFLICT', reason: 'places_unpriced' })
      expect(await impactOf(id, ID.peakSession)).toMatchObject({ amountDue: 0, legacyPricing: true })
      expect((await deskMoves(id, ID.peakSession)).data).toMatchObject({ moved: true })
      expect(await bookingOf(id)).toMatchObject({ session: ID.peakSession, paid: '0.00' })
    })
  })
})

it('“Nothing to pay on Wix” has no price even when the person is a member: it wasn’t on their membership', async () => {
  await run('nothing-to-pay', async () => {
    await sessionsLeft(2)
    const id = await fromWix({ paid: 'Nothing to pay on Wix' })
    await write()
    expect([await seatsOf(id), (await bookingOf(id))?.source, await creditsLeft()]).toEqual([[[null, 'paid']], 'paid', 2])
  })
})

// --- The undo

describe('the undo', () => {
  /** One of each: two on a credit (one with a guest, in an ended month), one cancelled before, one with no membership. */
  async function oneOfEach() {
    await sessionsLeft(1)
    const ids = { own: await fromWix(), earlier: await fromWix({ made: '2026-10-20', session: ID.laterPublicSession, people: 2 }), before: await fromWix({ session: QUIET.session }), nobodys: await fromWix({ customer: ID.customer }) }
    await cancels(ids.before)
    return ids
  }

  it('puts every row back as it was; a dry run of it writes nothing; it can be run again after', async () => {
    await run('undo', async () => {
      await oneOfEach()
      const before = await everything()
      const { runId } = await write()
      const after = await everything()
      expect(after).not.toEqual(before)
      expect(await undo(runId, { write: false })).toContain('- put back as they were: 4')
      expect(await everything()).toEqual(after)
      expect(await undo(runId)).toContain('- put back as they were: 4')
      expect(await everything()).toEqual(before)
      expect(await undo(runId)).toContain('- left, undone already: 4')
      expect(await everything()).toEqual(before)
      expect((await write()).plan.bookings).toHaveLength(4)
    })
  })

  it('leaves one moved since, and a credit used since, and takes nothing from anybody', async () => {
    await run('undo-used', async ({ call }) => {
      const ids = await oneOfEach()
      const { runId } = await write()
      // Two left: one Mo always had, and the one given back. Both used.
      await moves(ids.own, QUIET.session)
      for (const day of ['24', '25']) {
        const sessionId = await insert(db, 'sessions', { service_type_id: ID.serviceType, start_time: `2026-11-${day} 10:00:00+00`, end_time: `2026-11-${day} 11:00:00+00`, type: 'public', capacity: 10, band_id: ID.band })
        await call('createOrder', { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit, sessionId }, payment: {} })
      }
      expect(await creditsLeft()).toBe(0)
      const report = await undo(runId)
      expect(report).toContain('- put back as they were: 2')
      expect(report).toContain('- left, moved, cancelled or changed since, so it stays as it is now: 1')
      expect(report).toContain('- left, the credit given back has been used: 1')
      expect(await creditsLeft()).toBe(0)
      expect(await bookingOf(ids.own)).toMatchObject({ session: QUIET.session, source: 'membership_credit' })
      expect(await bookingOf(ids.earlier)).toMatchObject({ source: 'paid', period: null, paid: '0.00' })
    })
  })

  it('leaves one whose credit month has changed plan since', async () => {
    await run('undo-plan', async () => {
      const id = await fromWix()
      const { runId } = await write()
      await db.query('UPDATE membership_credit_periods SET plan_allocated = credits_allocated WHERE id = $1::uuid', [ID.creditPeriod])
      expect(await undo(runId)).toContain('- left, its credit month has changed plan since: 1')
      expect((await bookingOf(id))?.source).toBe('membership_credit')
    })
  })

  it('refuses an id that is no run’s', async () => {
    await run('undo-unknown', async () => {
      await expect(undo(crypto.randomUUID())).rejects.toThrow('No run has that id.')
    })
  })
})

// --- The command

describe('the command', () => {
  const TOOL = path.resolve(__dirname, '../../../../scripts/wix-membership-bookings/index.mjs')
  const command = (...args: string[]) => promisify(execFile)(process.execPath, [TOOL, ...args], { env: { ...process.env, IMPORT_DATABASE_URL: environment.database.url } })

  it('a dry run unless --write is given, printing counts only; its undo the same', async () => {
    await run('command', async () => {
      const id = await fromWix()
      const before = await everything()
      const dry = await command()
      expect(dry.stdout).toMatch(/^A dry run: nothing was written\.\n/)
      expect(dry.stdout).not.toMatch(/Booker|Member|example\.com|[0-9a-f]{8}-/)
      expect(await everything()).toEqual(before)

      const written = await command('--write')
      expect((await bookingOf(id))?.source).toBe('membership_credit')
      const runId = /([0-9a-f-]{36})\n/.exec(written.stdout)?.[1] as string
      expect((await command('--undo', runId)).stdout).toMatch(/^A dry run of the undo/)
      expect((await bookingOf(id))?.source).toBe('membership_credit')
      await command('--undo', runId, '--write')
      expect(await everything()).toEqual(before)
      await expect(command('--wrtie')).rejects.toMatchObject({ stderr: 'Stopped: I don’t know what --wrtie is.\n' })
    })
  })
})
