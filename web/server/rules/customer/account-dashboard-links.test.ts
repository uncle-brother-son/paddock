import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as bookingRoute } from '@/app/api/v1/customer/bookings/[bookingId]/route'
import { GET as dashboardRoute } from '@/app/api/v1/customer/dashboard/route'
import { GET as eventBookingRoute } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/route'
import { GET as meRoute } from '@/app/api/v1/customer/me/route'
import {
  customerBookingDetailSchema,
  customerDashboardOutputSchema,
  customerEventBookingDetailSchema,
  customerMeOutputSchema,
  type CustomerBookingDetail,
  type CustomerDashboardOutput,
  type CustomerEventBookingDetail,
  type CustomerMeOutput,
} from '@/contracts'
import { bookingAddress, bookingCard, bookingDetail, eventBookingAddress, eventBookingCard, eventBookingDetail } from '@/lib/account/bookings'
import { sectionOf } from '@/lib/account/sections'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'

// Brief W140 (WQ520), part 2: the client's "View booking" on the Dashboard's next visit did nothing. For each kind of
// booking live holds (live's own, read on 20 Dec 2026: new-site public and private, with guests, on a membership's
// credit, Payment needed; Wix's "Paid on Wix", with guests, private, unpriced, "Paid on Wix with a membership" as W136
// left it, on a credit month with no membership on it; an event booking), the Dashboard's card links to the booking's
// own page, that page's read answers it, under the contract the browser holds it to, and the page can be drawn from it;
// and "who am I" names the page's section, which is what the account's frame (AccountShell) shows a page by.
//
// The cause was none of these: it was the frame keeping its first "who am I" for the whole visit. A customer who signed in
// before their first booking was paid (at the checkout) had no Bookings section in it, so the booking's page was sent
// back to the Dashboard. The last test pins the read side of that: "who am I" gains the section once the order is paid,
// which the frame now asks again for (components/account/AccountShell.tsx; its story "A section had since signing in").
//
// Through the routes, as the website calls them, on the live schema; the login's token stands for its auth user id.
// The clock is vitest's fake Date (Sunday 20 December 2026, 10:00 GMT), which PGlite's now() follows. Each customer has
// one booking, on a day of its own.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const NOW = '2026-12-20T10:00:00Z'

type Answer<T> = { status: number; body: { ok: boolean; data?: T; error?: { code: string; message: string } } }
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function get<T>(handler: unknown, path: string, as: string, params: Record<string, string> = {}): Promise<Answer<T>> {
  const request = new Request(`https://worker.test/api/v1/customer/${path}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } })
  const response = await (handler as Route)(request, { params: Promise.resolve(params) })
  return { status: response.status, body: (await response.json()) as Answer<T>['body'] }
}

/** An answer the browser takes: 200, and its contract's shape (as lib/account/api.ts checks it). */
function taken<T>(answer: Answer<unknown>, schema: { safeParse: (data: unknown) => { success: boolean; error?: unknown } }): T {
  expect(answer.body.error ?? null).toBeNull()
  expect(answer.status).toBe(200)
  const checked = schema.safeParse(answer.body.data)
  expect(checked.error ?? null).toBeNull()
  return answer.body.data as T
}

const me = async (as: string) => taken<CustomerMeOutput>(await get(meRoute, 'me', as), customerMeOutputSchema)
const dashboard = async (as: string) => taken<CustomerDashboardOutput>(await get(dashboardRoute, 'dashboard', as), customerDashboardOutputSchema)

let database: TestDatabase
let db: Db
let publicType = ''
let privateType = ''
let band = ''
let plan = ''
let customers = 0
let day = 1

/** A customer of their own, signed in by `login`. */
async function customer(): Promise<{ id: string; login: string }> {
  customers += 1
  const login = `44000000-0000-4000-8000-1400000000${String(customers).padStart(2, '0')}`
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
  const id = await fixtures.customer(db, { first_name: 'Bob', last_name: 'Test', email: `w140-${customers}@example.com`, auth_user_id: login })
  return { id, login }
}

type Seat = { name?: string; price?: string; payBy?: string; wix?: boolean }

/** A booking on a session of its own, on the next free day from tomorrow at 10:00 London (stored labelled UTC), with its seats. */
async function booking(customerId: string, row: Record<string, unknown>, seats: Seat[], type: 'public' | 'private' = 'public'): Promise<string> {
  const start = new Date(Date.UTC(2026, 11, 20 + day, 10)).toISOString()
  day += 1
  const end = new Date(new Date(start).getTime() + 3_600_000).toISOString()
  const session = await fixtures.session(db, { service_type_id: type === 'public' ? publicType : privateType, type, band_id: band, start_time: start, end_time: end })
  const id = await fixtures.booking(db, { session_id: session, customer_id: customerId, party_size: seats.length, start_time: start, end_time: end, ...row })
  for (const [n, seat] of seats.entries()) {
    await insert(db, 'booking_guests', {
      booking_id: id,
      guest_type: n === 0 ? 'account_holder' : 'additional_guest',
      guest_name: seat.name ?? (n === 0 ? 'Bob Test' : `Guest ${n}`),
      unit_price: seat.price ?? '20.00',
      pay_by: seat.payBy ?? 'paid',
      created_at: `2026-12-01T08:00:00.00${n}Z`,
      ...(seat.wix ? { waiver_accepted: true, waiver_version: 'Wix', waiver_accepted_at: '2026-12-01T08:00:00Z' } : {}),
    })
  }
  return id
}

/** The booking's order (one line), paid unless `status` says otherwise. */
async function orderFor(customerId: string, bookingId: string, total: string, status = 'paid'): Promise<string> {
  const order = await insert(db, 'orders', { customer_id: customerId, order_total: total, payment_status: status, order_source: 'online', created_at: '2026-12-01T09:00:00Z' })
  await insert(db, 'order_line_items', { order_id: order, quantity: 1, item_type: 'booking', booking_id: bookingId, unit_price: total, line_total: total })
  return order
}

/** A member: a Core membership with its December credit month. */
async function member(customerId: string): Promise<{ membership: string; month: string }> {
  const membership = await fixtures.membership(db, { customer_id: customerId, plan_id: plan, billing_frequency: 'monthly', start_date: '2026-10-05', next_renewal_date: '2027-01-05' })
  const month = await insert(db, 'membership_credit_periods', { membership_id: membership, period_start: '2026-12-05', period_end: '2027-01-04', credits_allocated: 4 })
  return { membership, month }
}

const wix = (paid: string, more: Record<string, unknown> = {}) => ({ wix_booking_id: `wix-w140-${day}`, paid_elsewhere: paid, price_paid: '0.00', redemption_source: 'paid', ...more })

/** Each kind of upcoming session booking, as live holds them: who, and how it was made. */
const KINDS: Array<{ name: string; make: (customerId: string) => Promise<string> }> = [
  {
    name: 'new site, public, paid by card',
    make: async (c) => {
      const id = await booking(c, { price_paid: '20.00' }, [{}])
      await orderFor(c, id, '20.00')
      return id
    },
  },
  {
    name: 'new site, public, with guests',
    make: async (c) => {
      const id = await booking(c, { price_paid: '60.00' }, [{}, {}, {}])
      await orderFor(c, id, '60.00')
      return id
    },
  },
  {
    name: 'new site, private',
    make: async (c) => {
      const id = await booking(c, { price_paid: '90.00' }, [{ price: '90.00' }, { price: '0.00' }], 'private')
      await orderFor(c, id, '90.00')
      return id
    },
  },
  {
    name: "new site, on a membership's credit",
    make: async (c) => {
      const { membership, month } = await member(c)
      const id = await booking(c, { price_paid: '0.00', redemption_source: 'membership_credit', redeemed_membership_id: membership, credit_period_id: month }, [{ price: '0.00', payBy: 'membership_credit' }])
      await orderFor(c, id, '0.00')
      return id
    },
  },
  {
    name: 'new site, Payment needed',
    make: async (c) => booking(c, { status: 'payment_needed', payment_due_by: '2026-12-21T12:00:00Z', price_paid: '0.00' }, [{}]),
  },
  { name: 'Wix, "Paid on Wix"', make: async (c) => booking(c, wix('Paid on Wix'), [{ price: '0', wix: true }]) },
  { name: 'Wix, "Paid on Wix", with guests', make: async (c) => booking(c, wix('Paid on Wix'), [{ price: '0', wix: true }, { price: '0', wix: true }]) },
  { name: 'Wix, "Paid on Wix", private', make: async (c) => booking(c, wix('Paid on Wix'), [{ price: '0', wix: true }], 'private') },
  { name: 'Wix, unpriced ("Nothing to pay on Wix")', make: async (c) => booking(c, wix('Nothing to pay on Wix'), [{ price: '0', wix: true }, { price: '0', wix: true }]) },
  { name: 'Wix, "Paid on Wix with a membership", not on a month', make: async (c) => booking(c, wix('Paid on Wix with a membership'), [{ price: '0', wix: true }]) },
  {
    name: 'Wix, "Paid on Wix with a membership", on a credit month with no membership on it (W136)',
    make: async (c) => {
      const { month } = await member(c)
      return booking(c, wix('Paid on Wix with a membership', { redemption_source: 'membership_credit', credit_period_id: month }), [{ price: '0', payBy: 'membership_credit', wix: true }])
    },
  },
  {
    name: 'Wix, "Not paid on Wix", Payment needed, private',
    make: async (c) => booking(c, wix('Not paid on Wix', { status: 'payment_needed', payment_due_by: '2026-12-22T12:00:00Z' }), [{ price: '0', wix: true }], 'private'),
  },
]

beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  publicType = await fixtures.serviceType(db, { name: 'Contrast Therapy', sanity_service_type_id: 'contrast-therapy' })
  privateType = await fixtures.serviceType(db, { name: 'Private Hire', sanity_service_type_id: 'private-hire', booking_type: 'private', capacity: 6 })
  band = await fixtures.band(db, { name: 'Core' })
  plan = await fixtures.plan(db, { name: 'Foal - Core', level: 'core', sessions_included: 4, addons_included: 1, price_monthly: '49.00' })
})

afterAll(async () => {
  vi.useRealTimers()
  await database.stop()
})

describe("the Dashboard's next visit opens its page, for every kind of booking (W140)", () => {
  it.each(KINDS)('$name', async ({ make }) => {
    const { id, login } = await customer()
    const bookingId = await make(id)

    const next = (await dashboard(login)).nextVisit
    expect(next?.bookingId).toBe(bookingId)
    const href = bookingCard(next!).account?.href
    expect(href).toBe(bookingAddress(bookingId))
    expect(href).toBe(`/account/bookings/${bookingId}`)

    // The frame shows the page only when "who am I" names its section.
    expect((await me(login)).sections).toContain(sectionOf(href!))

    // The page's own read, as the browser asks for it and holds it to its contract, and the page drawn from it.
    const detail = taken<CustomerBookingDetail>(await get(bookingRoute, `bookings/${bookingId}`, login, { bookingId }), customerBookingDetailSchema)
    expect([detail.bookingId, detail.name, detail.tag]).toEqual([bookingId, next!.name, next!.tag])
    expect(bookingDetail(detail, true).title).toBe(next!.name)
  })

  it('an event booking: the next event opens its page', async () => {
    const { id, login } = await customer()
    const event = await fixtures.event(db, { name: 'Aufguss', starts_at: '2026-12-30T16:00:00Z', ends_at: '2026-12-30T18:00:00Z', refund_cutoff_at: null, active: false })
    const eventBookingId = await insert(db, 'event_bookings', { event_id: event, customer_id: id, places: 1, status: 'confirmed', price_paid: '22.50' })
    await insert(db, 'event_attendees', { event_booking_id: eventBookingId, attendee_type: 'account_holder', name: 'Bob Test', unit_price: '22.50', price_level: 'public' })

    const next = (await dashboard(login)).nextEvent
    expect(next?.eventBookingId).toBe(eventBookingId)
    const href = eventBookingCard(next!).account?.href
    expect(href).toBe(eventBookingAddress(eventBookingId))
    expect((await me(login)).sections).toContain(sectionOf(href!))
    const detail = taken<CustomerEventBookingDetail>(await get(eventBookingRoute, `event-bookings/${eventBookingId}`, login, { eventBookingId }), customerEventBookingDetailSchema)
    expect([detail.eventBookingId, detail.name]).toEqual([eventBookingId, next!.name])
    expect(eventBookingDetail(detail, null).title).toBe(next!.name)
  })

  it('a first booking paid after signing in: "who am I" names Bookings only once its order is paid (what the frame now asks again for)', async () => {
    const { id, login } = await customer()
    const bookingId = await booking(id, { price_paid: '20.00' }, [{}])
    const order = await orderFor(id, bookingId, '20.00', 'pending')
    // Signed in at the checkout, before paying: no Bookings section, and nothing on the Dashboard yet (WQ103).
    expect((await me(login)).sections).not.toContain('bookings')
    expect((await dashboard(login)).nextVisit).toBeNull()

    await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1::uuid", [order])
    // Paid: the Dashboard shows it at once (it is read each time it is drawn); "who am I" has the section only when asked again.
    expect((await dashboard(login)).nextVisit?.bookingId).toBe(bookingId)
    expect((await me(login)).sections).toContain('bookings')
  })
})
