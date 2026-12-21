import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as slotLabelQuoteRoute } from '@/app/api/v1/staff/catalog/schedule-slots/[slotId]/label/quote/route'
import { POST as slotLabelRoute } from '@/app/api/v1/staff/catalog/schedule-slots/[slotId]/label/route'
import { POST as slotAddRoute } from '@/app/api/v1/staff/catalog/service-types/[serviceTypeId]/schedule-slots/route'
import { GET as serviceTypesRoute } from '@/app/api/v1/staff/catalog/service-types/route'
import { POST as sessionLabelRoute } from '@/app/api/v1/staff/sessions/[sessionId]/label/route'
import { GET as sessionsRoute } from '@/app/api/v1/staff/sessions/route'
import type { SlotLabelQuoteRouteOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { STAFF_ADMIN_WORDS } from '@/server/rules/staff/failure-messages'
import { ADMIN_TEST_KEY, auditRowsOf, pressRoute, type AdminAnswer, type AdminRouteHandler } from '@/server/rules/testing/admin-routes'
import { fixtures, freezeNow, insert, startTestDatabase, unfreezeNow, type TestDatabase } from '@/server/rules/testing/database'
import { SESSION_ADMIN_NEW_WORDS } from './admin-failure-messages'

vi.setConfig({ testTimeout: 60_000 })

// Brief W147 (WQ544): staff set, change or clear a label. A weekly slot's, which its sessions still to come take with it, booked or
// not, and those that have started don't; one session's alone; and a new slot's. The label's own rule (migration 058's), who may,
// the figures a press confirms, and the audit rows. The nightly job at the same moment is in labels-postgres.test.ts.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))

const JO = 'jo@example.com'
const TIA = 'tia@example.com'
const INA = 'ina@example.com'
const NO_PRICING = STAFF_ADMIN_WORDS.pricingStaff.youDoNotHavePermissionManage
const INACTIVE = STAFF_ADMIN_WORDS.staffAccess.staffAccountInactiveAskAdminReactivate
const NEW = SESSION_ADMIN_NEW_WORDS
const UNKNOWN_ID = '10000000-0000-4000-8000-000000000f4f'
const LENGTH = { status: 400, reason: 'invalid_label', words: 'A label can have 1 to 40 characters.' }
const SPACES = { status: 400, reason: 'invalid_label', words: "A label can't start or end with a space." }
/** What the rule refuses, whichever route it is sent to. */
const REFUSED: ReadonlyArray<[string, unknown, typeof LENGTH]> = [
  ['empty text', '', LENGTH],
  ['41 characters', 'x'.repeat(41), LENGTH],
  ['a number', 7, LENGTH],
  ['a space before', ' Silent', SPACES],
  ['a space after', 'Silent ', SPACES],
  ['only a space', ' ', SPACES],
]

let database: TestDatabase
let db: Db
let jo = ''
let tia = ''
let sam = ''
let contrast = ''
let hire = ''
let slot = ''
/** Tuesdays at 19:00: one long past, and three to come (4, 11 and 18 March 2031), the second of them booked. */
let past = ''
let first = ''
let booked = ''
let third = ''

beforeAll(async () => {
  process.env.STAFF_API_KEY = ADMIN_TEST_KEY
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
})
afterAll(() => database.stop())

const sessionAt = (start: string, more: Record<string, unknown> = {}) =>
  insert(db, 'sessions', { service_type_id: contrast, start_time: `${start}:00+00`, end_time: `${start.slice(0, 10)} 23:30:00+00`, type: 'public', capacity: 6, ...more })

beforeEach(async () => {
  await database.pg.exec('RESET ROLE; TRUNCATE audit_log, api_idempotency, bookings, sessions, sessions_made_up_to, service_type_schedule_slots, service_types, band_rules, session_bands, customers, staff CASCADE; SET ROLE paddock_worker;')
  jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: JO, can_issue_refunds: true, can_manage_pricing: true })
  tia = await insert(db, 'staff', { role: 'staff', first_name: 'Tia', last_name: 'Team', email: TIA })
  await insert(db, 'staff', { role: 'staff', first_name: 'Ina', last_name: 'Gone', email: INA, active: false })
  sam = await fixtures.customer(db, { first_name: 'Sam', last_name: 'Test', email: 'sam@example.com' })
  contrast = await insert(db, 'service_types', { name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6 })
  hire = await insert(db, 'service_types', { name: 'Private Hire', booking_type: 'private', duration: 60, capacity: 10 })
  slot = await insert(db, 'service_type_schedule_slots', { service_type_id: contrast, day_of_week: 2, start_time: '19:00', label: 'Silent' })
  past = await sessionAt('2025-03-04 19:00', { label: 'Silent' })
  first = await sessionAt('2031-03-04 19:00', { label: 'Silent' })
  booked = await sessionAt('2031-03-11 19:00', { label: 'Silent' })
  third = await sessionAt('2031-03-18 19:00', { label: 'Silent' })
  await fixtures.booking(db, { session_id: booked, customer_id: sam, party_size: 1, price_paid: '20.00', redemption_source: 'paid', status: 'confirmed', start_time: '2031-03-11 19:00:00+00', end_time: '2031-03-11 20:00:00+00' })
})

const refusedWith = (answer: AdminAnswer) => ({ status: answer.status, reason: answer.reason, words: answer.error?.message })
const press = (route: AdminRouteHandler, params: Record<string, string>, body: unknown, email = JO, key?: string) => pressRoute<Record<string, unknown>>(route, 'POST', { email, params, body, ...(key ? { key } : {}) })
const read = <T>(route: AdminRouteHandler, query: Record<string, string>, params: Record<string, string> = {}, email = JO) =>
  pressRoute<T>((request, context) => route(new Request(`${request.url}?${new URLSearchParams(query)}`, { headers: request.headers }), context), 'GET', { email, params })
const quote = (label: string | null, email = JO, slotId = slot) => read<SlotLabelQuoteRouteOutput>(slotLabelQuoteRoute, label === null ? {} : { label }, { slotId }, email)
/** A press as the dialog makes it: the quote first, then the figures it showed. */
const labelSlot = async (label: string | null) => {
  const { sessions, toChange, ownLabels } = (await quote(label)).data as SlotLabelQuoteRouteOutput
  return press(slotLabelRoute, { slotId: slot }, { label, seen: { sessions, toChange, ownLabels } })
}
const labelSession = (sessionId: string, label: unknown, email = JO) => press(sessionLabelRoute, { sessionId }, { label }, email)
const slotLabel = async () => (await db.query<{ label: string | null }>('SELECT label FROM service_type_schedule_slots WHERE id = $1', [slot]))[0]?.label
const labels = async (...ids: string[]) => {
  const rows = await db.query<{ id: string; label: string | null }>('SELECT id, label FROM sessions')
  return ids.map((id) => rows.find((row) => row.id === id)?.label)
}
/** Everything as beforeEach left it, with nothing recorded. */
const nothingChanged = async () => {
  expect(await slotLabel()).toBe('Silent')
  expect(await labels(past, first, booked, third)).toEqual(['Silent', 'Silent', 'Silent', 'Silent'])
  expect(await auditRowsOf(db)).toEqual([])
}

describe("a weekly slot's label", () => {
  it('says what it would change, changing nothing; then the slot and its sessions still to come take it, the booked one too, and the past one keeps its own', async () => {
    expect((await quote('Quiet')).data).toEqual({ sessions: 3, toChange: 3, ownLabels: 0, own: [] })
    await nothingChanged()
    const answer = await labelSlot('Quiet')
    expect(answer.status).toBe(200)
    expect(answer.data).toMatchObject({ labelled: true, sessions: 3, slot: { id: slot, service_type_id: contrast, day_of_week: 2, start_time: '19:00:00', label: 'Quiet' } })
    expect(await slotLabel()).toBe('Quiet')
    expect(await labels(past, first, booked, third)).toEqual(['Silent', 'Quiet', 'Quiet', 'Quiet'])
    // The name alone: the booking and everything else on the session are as they were.
    expect(await db.query('SELECT status, price_paid::text AS paid FROM bookings')).toEqual([{ status: 'confirmed', paid: '20.00' }])
  })

  it('is cleared: the slot and its sessions still to come have none; and set again on a slot with none', async () => {
    expect((await labelSlot(null)).data).toMatchObject({ labelled: true, sessions: 3, slot: { label: null } })
    expect([await slotLabel(), ...(await labels(past, first, booked, third))]).toEqual([null, 'Silent', null, null, null])
    expect((await labelSlot('Women Only')).status).toBe(200)
    expect([await slotLabel(), ...(await labels(past, first, booked, third))]).toEqual(['Women Only', 'Silent', 'Women Only', 'Women Only', 'Women Only'])
  })

  it('reaches only that service, that weekday and that time', async () => {
    const others = [await sessionAt('2031-03-04 17:45'), await sessionAt('2031-03-05 19:00'), await sessionAt('2031-03-04 19:00', { service_type_id: hire, type: 'private' })]
    expect((await quote('Quiet')).data?.sessions).toBe(3)
    expect((await labelSlot('Quiet')).status).toBe(200)
    expect(await labels(...others)).toEqual([null, null, null])
  })

  it("from today by London's clock: a session later today takes it, one that has started today keeps its own, in summer too", async () => {
    // Tuesday 1 July 2031: 18:30 UTC is 19:30 in London, so the 19:00 session has started and the 20:00 one hasn't.
    const late = await insert(db, 'service_type_schedule_slots', { service_type_id: contrast, day_of_week: 2, start_time: '20:00', label: 'Silent' })
    const started = await sessionAt('2031-07-01 19:00', { label: 'Silent' })
    const tonight = await sessionAt('2031-07-01 20:00', { label: 'Silent' })
    await freezeNow(database.pg, '2031-07-01 18:30:00+00')
    try {
      expect((await quote('Quiet')).data).toEqual({ sessions: 0, toChange: 0, ownLabels: 0, own: [] })
      expect((await labelSlot('Quiet')).status).toBe(200)
      const seen = { sessions: 1, toChange: 1, ownLabels: 0 }
      expect((await quote('Quiet', JO, late)).data).toEqual({ ...seen, own: [] })
      expect((await press(slotLabelRoute, { slotId: late }, { label: 'Quiet', seen })).status).toBe(200)
    } finally {
      await unfreezeNow(database.pg)
    }
    expect(await labels(started, tonight)).toEqual(['Silent', 'Quiet'])
  })

  it('lists the sessions labelled on their own before it replaces them, one cleared on its own too; one that already shows the new label is no change', async () => {
    await labelSession(first, 'Christmas special')
    await labelSession(booked, null)
    await labelSession(third, 'Quiet')
    expect((await quote('Quiet')).data).toEqual({ sessions: 3, toChange: 2, ownLabels: 2, own: [{ date: '2031-03-04', label: 'Christmas special' }, { date: '2031-03-11', label: null }] })
    expect((await labelSlot('Quiet')).data).toMatchObject({ sessions: 3 })
    expect(await labels(first, booked, third)).toEqual(['Quiet', 'Quiet', 'Quiet'])
  })

  it('is refused `changed_since`, with the figures as they now are, when they are not the ones staff saw, or none were sent; nothing is written', async () => {
    const seen = { sessions: 3, toChange: 3, ownLabels: 0 }
    const later = await sessionAt('2031-03-25 19:00', { label: 'Silent' })
    const stale = await press(slotLabelRoute, { slotId: slot }, { label: 'Quiet', seen })
    expect(refusedWith(stale)).toEqual({ status: 409, reason: 'changed_since', words: NEW.countsChanged })
    expect((stale.error?.details as { counts?: unknown }).counts).toEqual({ sessions: 4, toChange: 4, ownLabels: 0 })
    expect(refusedWith(await press(slotLabelRoute, { slotId: slot }, { label: 'Quiet' }))).toMatchObject({ status: 409, reason: 'changed_since' })
    await db.query('DELETE FROM sessions WHERE id = $1', [later])
    await nothingChanged()
  })

  it('records who, and the slot and each session as they were and as they are, in one audit row; the same press again changes nothing more', async () => {
    const key = 'w147-label-press-key'
    const body = { label: 'Quiet', seen: { sessions: 3, toChange: 3, ownLabels: 0 } }
    const once = await press(slotLabelRoute, { slotId: slot }, body, JO, key)
    const again = await press(slotLabelRoute, { slotId: slot }, body, JO, key)
    expect([once.replayed, again.replayed, again.data]).toEqual([false, true, once.data])
    const rows = await auditRowsOf(db)
    expect(rows).toHaveLength(1)
    const sessions = (label: string) => [{ id: first, date: '2031-03-04', label }, { id: booked, date: '2031-03-11', label }, { id: third, date: '2031-03-18', label }]
    expect(rows[0]).toMatchObject({
      action: 'timetable.labelled',
      actor_type: 'staff',
      actor_id: jo,
      entity_type: 'schedule_slot',
      entity_id: slot,
      details: { key, sessions: 3, toChange: 3, ownLabels: 0, before: { slot: { id: slot, label: 'Silent' }, sessions: sessions('Silent') }, after: { slot: { id: slot, label: 'Quiet' }, sessions: sessions('Quiet') } },
    })
  })

  it('needs Manage pricing, to see the figures and to press, as every change to the timetable; a slot that is gone is refused', async () => {
    const seen = { sessions: 3, toChange: 3, ownLabels: 0 }
    const denied = { status: 403, reason: 'no_pricing_permission', words: NO_PRICING }
    expect(refusedWith(await quote('Quiet', TIA))).toEqual(denied)
    expect(refusedWith(await press(slotLabelRoute, { slotId: slot }, { label: 'Quiet', seen }, TIA))).toEqual(denied)
    expect(refusedWith(await press(slotLabelRoute, { slotId: slot }, { label: 'Quiet', seen }, INA))).toEqual({ status: 403, reason: undefined, words: INACTIVE })
    const gone = { status: 404, reason: 'slot_not_found', words: NEW.slotGone }
    expect(refusedWith(await quote('Quiet', JO, UNKNOWN_ID))).toEqual(gone)
    expect(refusedWith(await press(slotLabelRoute, { slotId: UNKNOWN_ID }, { label: 'Quiet', seen }))).toEqual(gone)
    await nothingChanged()
  })
})

describe("one session's label", () => {
  it('is set, changed and cleared for that session only, booked or not, by any active staff member; the slot and its other sessions keep theirs', async () => {
    expect((await labelSession(booked, 'Christmas special', TIA)).data).toEqual({ labelled: true, session: { id: booked, label: 'Christmas special' } })
    expect([await slotLabel(), ...(await labels(past, first, booked, third))]).toEqual(['Silent', 'Silent', 'Silent', 'Christmas special', 'Silent'])
    expect((await labelSession(booked, null, TIA)).data).toEqual({ labelled: true, session: { id: booked, label: null } })
    expect(await labels(first, booked, third)).toEqual(['Silent', null, 'Silent'])
    const rows = await auditRowsOf(db)
    expect(rows.map((row) => [row.action, row.actor_id, row.entity_type, row.entity_id, row.details.before, row.details.after])).toEqual([
      ['session.labelled', tia, 'session', booked, { id: booked, label: 'Silent' }, { id: booked, label: 'Christmas special' }],
      ['session.labelled', tia, 'session', booked, { id: booked, label: 'Christmas special' }, { id: booked, label: null }],
    ])
  })

  it('an inactive account and a session that is gone are refused, and nothing is written', async () => {
    expect(refusedWith(await labelSession(first, 'Quiet', INA))).toEqual({ status: 403, reason: undefined, words: INACTIVE })
    expect(refusedWith(await labelSession(UNKNOWN_ID, 'Quiet'))).toEqual({ status: 404, reason: 'session_not_found', words: NEW.sessionGone })
    await nothingChanged()
  })
})

describe('a new weekly slot takes a label straight away', () => {
  const add = (startTime: string, more: Record<string, unknown> = {}) => press(slotAddRoute, { serviceTypeId: contrast }, { dayOfWeek: 4, startTime, ...more })

  it('with one, with none, and with the field left out (the staff app from before W147); no session already made is touched', async () => {
    const thursday = await sessionAt('2031-03-06 18:00')
    expect((await add('18:00', { label: 'Sound Bath' })).data).toMatchObject({ start_time: '18:00:00', label: 'Sound Bath' })
    expect((await add('19:00', { label: null })).data).toMatchObject({ label: null })
    expect((await add('20:00')).data).toMatchObject({ label: null })
    expect(await labels(thursday)).toEqual([null])
    expect((await auditRowsOf(db)).map((row) => (row.details.after as { label: unknown }).label)).toEqual(['Sound Bath', null, null])
  })

  it.each(REFUSED)('%s is refused, and no slot is added', async (_what, label, refused) => {
    expect(refusedWith(await add('18:00', { label }))).toEqual(refused)
    expect(await db.query('SELECT id FROM service_type_schedule_slots')).toEqual([{ id: slot }])
  })
})

describe("the label's own rule, on both presses", () => {
  it.each(REFUSED)('%s is refused, and nothing is written', async (_what, label, refused) => {
    expect(refusedWith(await press(slotLabelRoute, { slotId: slot }, { label, seen: { sessions: 3, toChange: 3, ownLabels: 0 } }))).toEqual(refused)
    expect(refusedWith(await labelSession(first, label))).toEqual(refused)
    await nothingChanged()
  })

  it('a press that leaves the label out is refused, never taken as a clear', async () => {
    expect(refusedWith(await press(slotLabelRoute, { slotId: slot }, { seen: { sessions: 3, toChange: 3, ownLabels: 0 } }))).toEqual(LENGTH)
    expect(refusedWith(await press(sessionLabelRoute, { sessionId: first }, {}))).toEqual(LENGTH)
    await nothingChanged()
  })

  it('1 and 40 characters are taken, each counted as the database counts it; and the quote refuses what the press would', async () => {
    for (const label of ['x', 'x'.repeat(40), '\u{1F9D8}'.repeat(40)]) {
      expect((await labelSession(first, label)).status).toBe(200)
      expect((await labelSlot(label)).status).toBe(200)
      expect(await labels(first, third)).toEqual([label, label])
    }
    expect(refusedWith(await quote('x'.repeat(41)))).toEqual(LENGTH)
    expect(refusedWith(await quote('Silent '))).toEqual(SPACES)
  })
})

describe('the two reads staff change a label from', () => {
  it("the timetable gives each slot's label, and the calendar each session's, beside the name that has it", async () => {
    const types = await read<Array<{ id: string; schedule_slots: Array<{ id: string; label: string | null }> }>>(serviceTypesRoute, {})
    expect(types.data?.find((type) => type.id === contrast)?.schedule_slots).toMatchObject([{ id: slot, label: 'Silent' }])
    await labelSession(third, null)
    const calendar = await read<{ sessions: Array<{ id: string; label: string | null; service_type_name: string }> }>(sessionsRoute, { startDate: '2031-03-04', endDate: '2031-03-18' })
    expect(calendar.data?.sessions.map((row) => [row.id, row.label, row.service_type_name])).toEqual([
      [first, 'Silent', 'Contrast Therapy - Silent'],
      [booked, 'Silent', 'Contrast Therapy - Silent'],
      [third, null, 'Contrast Therapy'],
    ])
  })
})
