import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { quoteBag } from '@/server/rules/orders/bag-quote'
import { shopSessions } from '@/server/rules/shop/booking'
import { readFacts } from '../../../../scripts/import-wix/database.mjs'
import { makePlan } from '../../../../scripts/import-wix/plan.mjs'
import { fixtures, freezeNow, insert, startTestDatabase, type TestDatabase } from './database'

// Briefs W114 and W114b: migration 057, the client's timetable from 20 December. Written but NOT applied to live; the lead
// applies it before Saturday's import. Rows only, so the saved schema doesn't change. Here on the saved schema with the three
// live service types (their own ids, as the file names them), their slots as they were on 17 Dec, and the nightly job's
// sessions from Friday 18 December: the slots and the sessions after it, the eight days that copy Wix (WQ396), what it
// leaves, the prices, the import on top of it, the file's own checks, and its Down.

const SQL_057 = readFileSync(path.resolve(__dirname, '../../../../supabase/migrations/057_timetable_from_20_december.sql'), 'utf8')
const LINES = SQL_057.split('\n')
/** The Down from the footer, as it says to run it: its comment marks taken off. */
const DOWN_057 = (() => {
  const from = LINES.findIndex((line) => line.startsWith('-- Down ('))
  return LINES.slice(from)
    .filter((line) => line.startsWith('--   '))
    .map((line) => line.slice(5))
    .join('\n')
})()
/** The file's "Check first" or "Checks after" queries, each with the answer it says to expect. */
const checksIn = (heading: string, next: string) => {
  const from = LINES.findIndex((line) => line.startsWith(heading))
  const to = LINES.findIndex((line, i) => i > from && line.startsWith(next))
  const out: Array<{ sql: string; expected: string }> = []
  for (let i = from; i < to; i++) {
    const line = LINES[i] as string
    if (!/^-- {9}SELECT /.test(line)) continue
    const answer = LINES.slice(i + 1, to).find((one) => /^-- {5}-> /.test(one)) as string
    out.push({ sql: line.replace(/^-- {9}/, ''), expected: answer.replace(/^-- {5}-> /, '') })
  }
  return out
}
const CHECK_FIRST = checksIn('-- Check first', '-- Checks after')
const CHECKS_AFTER = checksIn('-- Checks after', 'SET LOCAL')

const PUBLIC = 'c31f1771-aed9-425b-a1d4-826e194a6202'
const PRIVATE_60 = 'c2766646-7e04-480e-82fc-0fd08cb15f4a'
const PRIVATE_120 = 'a551aabb-b5bb-4957-a8bc-802f51c16b43'
const EVERY_DAY = ['08:15', '09:30', '10:45', '12:00', '13:15', '15:00', '16:15', '17:30', '18:45']
/** 17 Dec's slots: Sunday's, Monday's, Thursday's, Friday's and Saturday's (the rest aren't touched, and aren't needed here). */
const SLOTS: Array<[number, string[], string[]]> = [
  [0, EVERY_DAY, ['08:15', '10:45', '15:00', '17:30']],
  [1, ['09:30', '10:45', '12:00', '13:15', '15:30', '16:45', '18:00', '19:15'], ['09:30', '12:00', '15:30', '18:00']],
  [4, ['07:00', '08:15', '09:30', '10:45', '12:00', '14:45', '16:00', '17:15', '18:30', '19:45'], ['07:00', '09:30', '14:45', '17:15']],
  [5, ['09:30', '10:45', '12:00', '13:15', '14:30', '15:45', '17:00', '18:15', '19:30'], ['09:30', '12:00', '14:30', '17:00']],
  [6, ['07:00', '08:15', '09:30', '10:45', '12:00', '14:00', '15:15', '16:30', '17:45', '19:00'], ['07:00', '09:30', '14:00', '16:30']],
]
/** W114b, the brief's table (Wix on 17 Dec): each special day's public times, then its Private 60 min times. No Private 120. */
const EIGHT: Record<string, [string, string]> = {
  '2026-12-20': ['08:15 09:30 10:45 14:30 15:45 17:00 18:15', '07:00 13:15'],
  '2026-12-21': ['09:30 10:45 12:45 14:00 18:00 19:15', '07:00 08:15'],
  '2026-12-25': ['08:30 09:45 11:00', ''],
  '2026-12-26': ['11:15 12:30 13:45', ''],
  '2026-12-27': ['08:15 09:30 15:45 17:00 18:15', '07:00'],
  '2026-12-28': ['09:30 13:00 14:15 15:30 16:45 18:00 19:15', '07:00 08:15'],
  '2026-12-31': ['07:00 08:15 09:30 10:45 12:00 14:15 15:30 16:45', '13:00 19:15'],
  '2027-01-01': ['09:30 10:45 12:00 13:15 14:30 15:45 17:00', '07:00 08:15 18:00 19:15'],
}
/** What was booked on Wix those days on 17 Dec, which the import brings as one-offs: day, start, end, a title Wix uses. */
const BOOKED_ON_WIX: Array<[string, string, string, string]> = [
  ['2026-12-20', '12:00', '13:00', 'Private Session 60 minute'],
  ['2026-12-21', '15:45', '17:45', 'Winter Soltice Special'],
  ['2026-12-25', '07:00', '08:00', 'Private Session 60 minute'],
  ['2026-12-25', '12:00', '13:00', 'Private Session 60 minute'],
  ['2026-12-26', '10:00', '11:00', 'Private Session 60 minute'],
  ['2026-12-26', '14:45', '15:45', 'Private Session 60 minute'],
  ['2026-12-27', '10:45', '12:15', 'Contrast Therapy 90 minute'],
  ['2026-12-27', '12:30', '13:30', 'Private Session 60 minute'],
  ['2026-12-27', '14:00', '15:30', 'Private Session 90 minute'],
  ['2026-12-28', '10:45', '12:15', 'Private Session 90 minute'],
  ['2026-12-31', '18:00', '19:00', 'Private Session 60 minute'],
]

/** What the club has on 17 Dec: the bands as live has them, the three types, their slots, the nightly job's sessions. */
async function club(t: TestDatabase): Promise<void> {
  await freezeNow(t.pg, '2026-12-17T21:00:00Z')
  await t.pg.exec('RESET ROLE')
  // Live's bands those days (W114b-logs/1-figures-on-live.json): Thursday and Monday Off-Peak to 17:00 then Core; Friday Core
  // to 17:00 then Peak; Saturday and Sunday Peak.
  const offPeak = await fixtures.band(t.db, { code: 'off_peak', name: 'Off-Peak', price: '15.00', sort_order: 1 })
  const core = await fixtures.band(t.db, { code: 'core', name: 'Core', price: '17.50', sort_order: 2 })
  const peak = await fixtures.band(t.db, { code: 'peak', name: 'Peak', price: '20.00', sort_order: 3 })
  for (const [band, dow, from, to] of [[offPeak, 4, '00:00', '17:00'], [core, 4, '17:00', '24:00'], [core, 5, '00:00', '17:00'], [peak, 5, '17:00', '24:00'], [peak, 0, '00:00', '24:00'], [offPeak, 1, '00:00', '17:00'], [core, 1, '17:00', '24:00'], [peak, 6, '00:00', '24:00']] as const) {
    await insert(t.db, 'band_rules', { band_id: band, day_of_week: dow, from_time: from, to_time: to })
  }
  // W114c: live's membership terms (W114c-logs/1-bands-on-live.json): both levels use credits on Off-Peak and Core; on Peak
  // All-Access does, and Core doesn't and pays 12.5% less. The Holiday band copies Peak's.
  for (const [band, level, eligible, discount] of [[offPeak, 'all_access', true, '0.00'], [offPeak, 'core', true, '0.00'], [core, 'all_access', true, '0.00'], [core, 'core', true, '0.00'], [peak, 'all_access', true, '0.00'], [peak, 'core', false, '12.50']] as const) {
    await insert(t.db, 'membership_band_terms', { band_id: band, membership_level: level, credit_eligible: eligible, discount_percent: discount })
  }
  await insert(t.db, 'service_types', { id: PUBLIC, name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6, active: true })
  await insert(t.db, 'service_types', { id: PRIVATE_60, name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10, active: true })
  await insert(t.db, 'service_types', { id: PRIVATE_120, name: 'Contrast Therapy - Private 120 min', booking_type: 'private', duration: 120, capacity: 10, active: true })
  for (const band of [offPeak, core, peak]) {
    await insert(t.db, 'service_type_price_tiers', { service_type_id: PRIVATE_60, band_id: band, min_people: 1, max_people: 6, price: band === peak ? '120.00' : band === core ? '105.00' : '90.00' })
    // Priced, so the website would show a Private 120 min session if one were there.
    await insert(t.db, 'service_type_price_tiers', { service_type_id: PRIVATE_120, band_id: band, min_people: 1, max_people: 6, price: '200.00' })
  }
  for (const [dow, open, long] of SLOTS) {
    for (const at of open) for (const type of [PUBLIC, PRIVATE_60]) await insert(t.db, 'service_type_schedule_slots', { service_type_id: type, day_of_week: dow, start_time: at })
    for (const at of long) await insert(t.db, 'service_type_schedule_slots', { service_type_id: PRIVATE_120, day_of_week: dow, start_time: at })
  }
  // The nightly job reads the real clock (it sets its own search path), so it is given the days to make: 18 Dec to 25 Mar.
  await t.pg.exec(`TRUNCATE public.sessions_made_up_to; INSERT INTO public.sessions_made_up_to (made_up_to) VALUES ('2026-12-17'); ${upTo('2027-03-25')}`)
}
/** The nightly job, run as far as `last`, whatever today's real date is. */
const upTo = (last: string) => `SELECT public.generate_upcoming_sessions(DATE '${last}' - (pg_catalog.now() AT TIME ZONE 'Europe/London')::date);`

/** Helpers over one test database. */
const on = (get: () => TestDatabase) => {
  const rows = <R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> => get().db.query<R>(sql, params as never[])
  return {
    rows,
    /** One day's times by type: Contrast Therapy's, then Private 60 min's, then Private 120 min's; a booked one marked. */
    day: async (date: string): Promise<string[]> =>
      (
        await rows<{ times: string }>(
          `SELECT string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') || CASE WHEN s.total_booked > 0 THEN '*' ELSE '' END, ' ' ORDER BY s.start_time) AS times
             FROM sessions s WHERE (s.start_time AT TIME ZONE 'UTC')::date = $1::date GROUP BY s.service_type_id
            ORDER BY array_position(ARRAY[$2, $3, $4]::uuid[], s.service_type_id)`,
          [date, PUBLIC, PRIVATE_60, PRIVATE_120]
        )
      ).map((row) => row.times),
    /** The open sessions on the eight days that run into what Wix had booked those days. */
    intoWixBookings: async (): Promise<string[]> =>
      (
        await rows<{ clash: string }>(
          `SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' ' || st.name || ' with Wix ' || w.start || ' ' || w.title AS clash
             FROM sessions s JOIN service_types st ON st.id = s.service_type_id
             JOIN jsonb_to_recordset($1::text::jsonb) AS w(day text, start text, finish text, title text)
               ON s.start_time < (w.day || ' ' || w.finish || '+00')::timestamptz AND s.end_time > (w.day || ' ' || w.start || '+00')::timestamptz
            WHERE s.status = 'open' ORDER BY s.start_time`,
          [JSON.stringify(BOOKED_ON_WIX.map(([day, start, finish, title]) => ({ day, start, finish, title })))]
        )
      ).map((row) => row.clash),
    audit: async () => (await rows<{ details: Record<string, unknown[]> }>("SELECT details FROM audit_log WHERE action = 'timetable.changed' AND actor_id = 'migration-057'"))[0]?.details,
    /** A check's answer as the file writes it: the row's values joined by " | ", null as "null", json as JSON. */
    answer: async (sql: string) => {
      const [row] = await rows(sql)
      return Object.values(row ?? {})
        .map((value) => (value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value)))
        .join(' | ')
    },
  }
}
const apply = (t: TestDatabase) => t.pg.exec(`BEGIN; ${SQL_057}; COMMIT;`)
/** Each special day as `day` gives it: public, then Private 60 min (none on 25 and 26 Dec), never Private 120 min. */
const special = (date: string) => (EIGHT[date] as [string, string]).filter((times) => times !== '')

describe('migration 057 (briefs W114, W114b): the timetable from 20 December', () => {
  let t: TestDatabase
  const { rows, day, intoWixBookings, audit, answer } = on(() => t)
  const slots = async (dow: number) =>
    (await rows<{ times: string }>("SELECT string_agg(to_char(start_time, 'HH24:MI'), ' ' ORDER BY start_time) AS times FROM service_type_schedule_slots WHERE day_of_week = $1 GROUP BY service_type_id ORDER BY array_position(ARRAY[$2, $3, $4]::uuid[], service_type_id)", [dow, PUBLIC, PRIVATE_60, PRIVATE_120])).map((row) => row.times)
  /** A Friday's and a Thursday's website sessions: public with band and price, private 60 with band and the smallest group's price. */
  const quote = async (date: string) => {
    const sessions = await shopSessions(t.db, date)
    return {
      public: sessions.public.map((one) => `${one.startsAt.slice(11, 16)} ${one.band} ${one.price}`),
      private60: (sessions.private.find((length) => length.minutes === 60)?.sessions ?? []).map((one) => `${one.startsAt.slice(11, 16)} ${one.band} ${one.prices[0]?.price}`),
      lengths: sessions.private.map((length) => length.minutes),
    }
  }
  let booked: string

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
    await club(t)
    // Live's one booking on a time that goes: Christmas Day 12:00, 2 people (the 2 Dec test booking, before the clean-up).
    const [christmas] = await rows<{ id: string }>("SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = '2026-12-25 12:00+00'", [PUBLIC])
    booked = christmas?.id as string
    // A one-off staff made on a Thursday, at a time no slot has: not the old slots' doing, so it stays.
    await fixtures.session(t.db, { service_type_id: PRIVATE_60, start_time: '2027-01-14 06:00:00+00', end_time: '2027-01-14 07:00:00+00', type: 'private', capacity: 10 })
    const customer = await fixtures.customer(t.db)
    await fixtures.booking(t.db, { customer_id: customer, session_id: booked, party_size: 2, start_time: '2026-12-25 12:00+00', end_time: '2026-12-25 13:00+00' })
    await t.db.query('UPDATE sessions SET total_booked = 2 WHERE id = $1', [booked])
    // And its paid order, whose reader payment names the session, as on live.
    await insert(t.db, 'orders', { customer_id: customer, order_total: '35.00', payment_status: 'paid', reader_payment: JSON.stringify({ sessionId: booked }) })
  }, 120_000)
  afterAll(() => t.stop())

  it('before: the old Thursdays and Fridays, at their bands’ prices; the file’s check names the booked one', async () => {
    expect(await rows('SELECT made_up_to::text FROM sessions_made_up_to')).toEqual([{ made_up_to: '2027-03-25' }])
    expect(await quote('2027-01-08')).toEqual({
      public: ['09:30 Core 17.50', '10:45 Core 17.50', '12:00 Core 17.50', '13:15 Core 17.50', '14:30 Core 17.50', '15:45 Core 17.50', '17:00 Peak 20.00', '18:15 Peak 20.00', '19:30 Peak 20.00'],
      private60: ['09:30 Core 105.00', '10:45 Core 105.00', '12:00 Core 105.00', '13:15 Core 105.00', '14:30 Core 105.00', '15:45 Core 105.00', '17:00 Peak 120.00', '18:15 Peak 120.00', '19:30 Peak 120.00'],
      lengths: [60, 120],
    })
    expect(await answer(CHECK_FIRST[1]?.sql as string)).toBe('Fri 25 Dec 12:00 Contrast Therapy (2 booked, 1 bookings, 1 orders, 0 payments or emails, open)')
  })

  it('after: the slots, every Thursday and Friday, the eight days exactly, the one left, and the audit row', async () => {
    await apply(t)
    expect(await slots(5)).toEqual(['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00'])
    expect(await slots(4)).toEqual(['07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 09:30 14:45 17:15'])
    // The eight days never touch the slots of their weekdays.
    expect(await slots(0)).toEqual([EVERY_DAY.join(' '), EVERY_DAY.join(' '), '08:15 10:45 15:00 17:30'])
    expect(await slots(1)).toEqual(SLOTS[1] && [SLOTS[1][1].join(' '), SLOTS[1][1].join(' '), SLOTS[1][2].join(' ')])
    expect(await slots(6)).toEqual(SLOTS[4] && [SLOTS[4][1].join(' '), SLOTS[4][1].join(' '), SLOTS[4][2].join(' ')])

    // Tomorrow (Friday 18 Dec) is before the change.
    expect(await day('2026-12-18')).toEqual(['09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 12:00 14:30 17:00'])
    const friday = ['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00']
    for (const date of ['2027-01-08', '2027-01-15', '2027-03-19']) expect(await day(date), date).toEqual(friday)
    const thursday = ['07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 09:30 14:45 17:15']
    for (const date of ['2026-12-24', '2027-01-07', '2027-03-25']) expect(await day(date), date).toEqual(thursday)
    expect(await day('2027-01-14')).toEqual([thursday[0], `06:00 ${thursday[1]}`, thursday[2]])

    // W114b: each of the eight days exactly as Wix has it; no Private 120 min on any of them. Christmas Day's 12:00 has a
    // booking: left as it is (before Saturday's clean-up takes that test booking out).
    for (const date of Object.keys(EIGHT)) {
      expect(await day(date), date).toEqual(date === '2026-12-25' ? ['08:30 09:45 11:00 12:00*'] : special(date))
    }
    expect(await rows("SELECT count(*)::int AS n FROM sessions WHERE service_type_id = $1 AND (start_time AT TIME ZONE 'UTC')::date = ANY ($2::date[])", [PRIVATE_120, Object.keys(EIGHT)])).toEqual([{ n: 0 }])
    // No session of the club's open at a time Wix has booked, but the one left.
    expect(await intoWixBookings()).toEqual(['2026-12-25 12:00 Contrast Therapy with Wix 12:00 Private Session 60 minute'])
    // Other Sundays, Mondays and Saturdays as their slots.
    expect(await day('2027-01-03')).toEqual([EVERY_DAY.join(' '), EVERY_DAY.join(' '), '08:15 10:45 15:00 17:30'])
    expect(await day('2027-01-04')).toEqual(SLOTS[1] && [SLOTS[1][1].join(' '), SLOTS[1][1].join(' '), SLOTS[1][2].join(' ')])
    expect(await day('2027-01-02')).toEqual(SLOTS[4] && [SLOTS[4][1].join(' '), SLOTS[4][1].join(' '), SLOTS[4][2].join(' ')])

    const details = await audit()
    const size = (key: string) => details?.[key]?.length
    // Live's figures on 17 Dec at 22:45, before the clean-up (W114b-logs/1-figures-on-live.json).
    expect([size('slotsAdded'), size('slotsRemoved'), size('deleted'), size('made')]).toEqual([12, 10, 258, 168])
    expect(details?.['left']).toEqual([{ id: booked, serviceTypeId: PUBLIC, start: '2026-12-25T12:00', why: 'bookings' }])
    expect(await rows('SELECT count(*)::int AS n FROM bookings WHERE session_id = $1', [booked])).toEqual([{ n: 1 }])
  })

  it('after: new sessions at the band and price of the time they are at, the eight days’ too, and only 60-minute privates on them', async () => {
    expect(await quote('2027-01-08')).toEqual({
      public: ['09:00 Core 17.50', '10:15 Core 17.50', '11:30 Core 17.50', '12:45 Core 17.50', '14:30 Core 17.50', '15:45 Core 17.50', '17:00 Peak 20.00', '18:15 Peak 20.00', '19:30 Peak 20.00'],
      private60: ['09:00 Core 105.00', '10:15 Core 105.00', '11:30 Core 105.00', '12:45 Core 105.00', '14:30 Core 105.00', '15:45 Core 105.00', '17:00 Peak 120.00', '18:15 Peak 120.00', '19:30 Peak 120.00'],
      lengths: [60, 120],
    })
    expect((await quote('2027-01-07')).public.filter((one) => one.startsWith('12:00') || one.startsWith('13:15') || one.startsWith('17:15'))).toEqual(['12:00 Off-Peak 15.00', '13:15 Off-Peak 15.00', '17:15 Core 17.50'])
    expect(await rows("SELECT capacity, type, status FROM sessions WHERE service_type_id = $1 AND start_time = '2027-01-07 13:15+00'", [PRIVATE_60])).toEqual([{ capacity: 10, type: 'private', status: 'open' }])
    // The website's own read of the eight days: the same bands and prices live gives those times (the report's table), but
    // Christmas Day's and Boxing Day's public sessions, which are on the Holiday band at £25 (W114c, WQ398). Christmas Eve
    // (a Thursday as any other) and 27 Dec are as before. Christmas Day's 12:00 is the one left (its booking), not one of
    // the day's times: it keeps its band.
    expect(await quote('2026-12-24')).toEqual({
      public: ['07:00', '08:15', '09:30', '10:45', '12:00', '13:15', '14:45', '16:00'].map((at) => `${at} Off-Peak 15.00`).concat(['17:15', '18:30', '19:45'].map((at) => `${at} Core 17.50`)),
      private60: ['07:00', '08:15', '09:30', '10:45', '12:00', '13:15', '14:45', '16:00'].map((at) => `${at} Off-Peak 90.00`).concat(['17:15', '18:30', '19:45'].map((at) => `${at} Core 105.00`)),
      lengths: [60, 120],
    })
    const seen: Record<string, unknown> = {}
    for (const date of Object.keys(EIGHT)) seen[date] = await quote(date)
    expect(seen).toEqual({
      '2026-12-20': { public: ['08:15', '09:30', '10:45', '14:30', '15:45', '17:00', '18:15'].map((at) => `${at} Peak 20.00`), private60: ['07:00 Peak 120.00', '13:15 Peak 120.00'], lengths: [60] },
      '2026-12-21': { public: ['09:30 Off-Peak 15.00', '10:45 Off-Peak 15.00', '12:45 Off-Peak 15.00', '14:00 Off-Peak 15.00', '18:00 Core 17.50', '19:15 Core 17.50'], private60: ['07:00 Off-Peak 90.00', '08:15 Off-Peak 90.00'], lengths: [60] },
      '2026-12-25': { public: ['08:30 Holiday 25.00', '09:45 Holiday 25.00', '11:00 Holiday 25.00', '12:00 Core 17.50'], private60: [], lengths: [] },
      '2026-12-26': { public: ['11:15 Holiday 25.00', '12:30 Holiday 25.00', '13:45 Holiday 25.00'], private60: [], lengths: [] },
      '2026-12-27': { public: ['08:15', '09:30', '15:45', '17:00', '18:15'].map((at) => `${at} Peak 20.00`), private60: ['07:00 Peak 120.00'], lengths: [60] },
      '2026-12-28': { public: ['09:30', '13:00', '14:15', '15:30', '16:45'].map((at) => `${at} Off-Peak 15.00`).concat(['18:00 Core 17.50', '19:15 Core 17.50']), private60: ['07:00 Off-Peak 90.00', '08:15 Off-Peak 90.00'], lengths: [60] },
      '2026-12-31': { public: ['07:00', '08:15', '09:30', '10:45', '12:00', '14:15', '15:30', '16:45'].map((at) => `${at} Off-Peak 15.00`), private60: ['13:00 Off-Peak 90.00', '19:15 Core 105.00'], lengths: [60] },
      '2027-01-01': { public: ['09:30', '10:45', '12:00', '13:15', '14:30', '15:45'].map((at) => `${at} Core 17.50`).concat(['17:00 Peak 20.00']), private60: ['07:00 Core 105.00', '08:15 Core 105.00', '18:00 Peak 120.00', '19:15 Peak 120.00'], lengths: [60] },
    })
  })

  it('after: the nightly job adds new days from the new slots, and never the eight days’ removed sessions', async () => {
    await t.pg.exec(`RESET ROLE; ${upTo('2027-03-26')}`)
    for (const date of ['2026-12-20', '2026-12-21', '2026-12-26', '2026-12-27', '2027-01-01']) expect(await day(date), date).toEqual(special(date))
    expect(await day('2027-03-26')).toEqual(['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00'])
  })

  it('W114c: Holiday is Peak at £25: no rule gives it, its terms are Peak’s, a Core member pays and an All-Access member uses a credit', async () => {
    const band = async (code: string) => (await rows<{ id: string; name: string; price: string; sort_order: number }>('SELECT id, name, price::text AS price, sort_order FROM session_bands WHERE code = $1', [code]))[0]
    const holiday = await band('holiday')
    const peak = await band('peak')
    expect(holiday).toMatchObject({ name: 'Holiday', price: '25.00', sort_order: 4 })
    expect(await rows('SELECT count(*)::int AS n FROM band_rules WHERE band_id = $1', [holiday?.id])).toEqual([{ n: 0 }])
    expect(await rows('SELECT count(*)::int AS n FROM service_type_price_tiers WHERE band_id = $1', [holiday?.id])).toEqual([{ n: 0 }])
    const terms = async (id: string | undefined) => rows('SELECT membership_level, credit_eligible, discount_percent::text AS discount FROM membership_band_terms WHERE band_id = $1 ORDER BY membership_level', [id])
    expect(await terms(holiday?.id)).toEqual([
      { membership_level: 'all_access', credit_eligible: true, discount: '0.00' },
      { membership_level: 'core', credit_eligible: false, discount: '12.50' },
    ])
    expect(await terms(holiday?.id)).toEqual(await terms(peak?.id))
    // Exactly the six public sessions, set by hand; a re-band (as a band-window save runs it) leaves them alone, and no
    // session anywhere else is on it.
    const onHoliday = async () => (await rows<{ at: string }>("SELECT to_char(start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || CASE WHEN band_overridden THEN '' ELSE ' automatic' END || CASE WHEN service_type_id = $2 THEN '' ELSE ' not public' END AS at FROM sessions WHERE band_id = $1 ORDER BY start_time", [holiday?.id, PUBLIC])).map((row) => row.at)
    const six = ['2026-12-25 08:30', '2026-12-25 09:45', '2026-12-25 11:00', '2026-12-26 11:15', '2026-12-26 12:30', '2026-12-26 13:45']
    expect(await onHoliday()).toEqual(six)
    await t.pg.exec(`RESET ROLE; SELECT public.reassign_session_bands('2026-12-17 21:00+00');`)
    expect(await onHoliday()).toEqual(six)
    expect((await audit())?.['holiday']).toEqual(six.map((at) => expect.objectContaining({ start: at.replace(' ', 'T') })))

    // Members and pass holders, the same on a Holiday session as on a Peak one (27 Dec 08:15), but the price.
    const sessionAt = async (start: string) => (await rows<{ id: string }>('SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = $2::timestamptz', [PUBLIC, `${start}+00`]))[0]?.id as string
    const christmas = await sessionAt('2026-12-25 08:30')
    const sunday = await sessionAt('2026-12-27 08:15')
    const member = async (level: 'core' | 'all_access') => {
      const plan = await fixtures.plan(t.db, { level, sessions_included: 4, price_monthly: '40.00', active: true })
      const customer = await fixtures.customer(t.db)
      const membership = await fixtures.membership(t.db, { customer_id: customer, plan_id: plan, start_date: '2026-01-10', billing_frequency: 'monthly' })
      await insert(t.db, 'membership_credit_periods', { membership_id: membership, period_start: '2026-12-10', period_end: '2027-01-09', credits_allocated: 4 })
      return { plan, customer }
    }
    const core = await member('core')
    const allAccess = await member('all_access')
    const seatTerms = async (plan: string, session: string) => (await rows('SELECT credit_eligible, discount_percent::text AS discount, list_price::text AS list, unit_price::text AS unit FROM plan_seat_terms($1, $2)', [plan, session]))[0]
    expect(await seatTerms(core.plan, christmas)).toEqual({ credit_eligible: false, discount: '12.50', list: '25.00', unit: '21.88' })
    expect(await seatTerms(core.plan, sunday)).toEqual({ credit_eligible: false, discount: '12.50', list: '20.00', unit: '17.50' })
    expect(await seatTerms(allAccess.plan, christmas)).toEqual({ credit_eligible: true, discount: '0.00', list: '25.00', unit: '25.00' })
    const covers = async (level: string, session: string) => (await rows<{ covers: boolean }>('SELECT pass_covers_session($1, $2) AS covers', [await fixtures.passType(t.db, { level }), session]))[0]?.covers
    expect([await covers('core', christmas), await covers('all_access', christmas), await covers('core', sunday), await covers('all_access', sunday)]).toEqual([false, true, false, true])

    // The website's bag, signed in: what each seat pays, by what, and the band's name.
    const bag = async (customer: string | null, session: string) => {
      const answer = await quoteBag(t.db, { mode: 'bag', bookings: [{ lineId: 'b', session, people: 2 }] }, customer)
      const [line] = answer.bookings
      return { band: line?.band, seats: line?.seats.map((seat) => `${seat.payBy} ${seat.price}`), price: line?.price, problems: [...answer.problems, ...(line?.problem ? [line.problem] : [])] }
    }
    expect(await bag(null, christmas)).toEqual({ band: 'Holiday', seats: ['paid 25.00', 'paid 25.00'], price: '50.00', problems: [] })
    expect(await bag(core.customer, christmas)).toEqual({ band: 'Holiday', seats: ['paid 21.88', 'paid 25.00'], price: '46.88', problems: [] })
    expect(await bag(allAccess.customer, christmas)).toEqual({ band: 'Holiday', seats: ['membership_credit 0.00', 'paid 25.00'], price: '25.00', problems: [] })
    expect(await bag(core.customer, sunday)).toEqual({ band: 'Peak', seats: ['paid 17.50', 'paid 20.00'], price: '37.50', problems: [] })
    expect(await bag(allAccess.customer, sunday)).toEqual({ band: 'Peak', seats: ['membership_credit 0.00', 'paid 20.00'], price: '20.00', problems: [] })
  })

  it('stops with nothing changed on a database it wasn’t written for', async () => {
    const other = await startTestDatabase({ schema: 'live' })
    try {
      await other.pg.exec('RESET ROLE')
      await expect(other.pg.exec(`BEGIN; ${SQL_057}; COMMIT;`)).rejects.toThrow('not the ones it was written for')
    } finally {
      await other.stop()
    }
  })

  it('its Down puts the slots and the sessions back, and keeps one booked since', async () => {
    const [made] = await rows<{ id: string }>("SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = '2027-01-08 09:00+00'", [PUBLIC])
    await fixtures.booking(t.db, { customer_id: await fixtures.customer(t.db), session_id: made?.id, party_size: 1, start_time: '2027-01-08 09:00+00', end_time: '2027-01-08 10:00+00' })
    // W114c: while a booking is on the Holiday band (sold on Boxing Day), the Down stops with nothing changed.
    const [holiday] = await rows<{ id: string }>("SELECT id FROM session_bands WHERE code = 'holiday'")
    const [boxingDay] = await rows<{ id: string }>("SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = '2026-12-26 11:15+00'", [PUBLIC])
    const sold = await fixtures.booking(t.db, { customer_id: await fixtures.customer(t.db), session_id: boxingDay?.id, band_id: holiday?.id, party_size: 1, price_paid: '25.00', start_time: '2026-12-26 11:15+00', end_time: '2026-12-26 12:15+00' })
    await expect(t.pg.exec(`RESET ROLE; BEGIN; ${DOWN_057}; COMMIT;`)).rejects.toThrow(`a booking is on the Holiday band (${sold})`)
    await t.pg.exec('ROLLBACK')
    expect(await rows("SELECT count(*)::int AS n FROM session_bands WHERE code = 'holiday'")).toEqual([{ n: 1 }])
    expect(await slots(5)).toEqual(['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00'])
    // Taken out (as the import's undo takes out what it brought), the Down goes ahead. Christmas Day's 08:30, blocked by
    // staff since, is kept as any session 057 made that something touches, and given back its weekday's band.
    await t.db.query('DELETE FROM bookings WHERE id = $1', [sold])
    await t.db.query("UPDATE sessions SET status = 'blocked', blocked_reason = 'Closed' WHERE service_type_id = $1 AND start_time = '2026-12-25 08:30+00'", [PUBLIC])
    await t.pg.exec(`RESET ROLE; BEGIN; ${DOWN_057}; COMMIT;`)
    expect(await rows("SELECT count(*)::int AS n FROM session_bands WHERE code = 'holiday' OR id = $1", [holiday?.id])).toEqual([{ n: 0 }])
    expect(await rows('SELECT count(*)::int AS n FROM membership_band_terms WHERE band_id = $1', [holiday?.id])).toEqual([{ n: 0 }])
    expect(await rows("SELECT sb.code, s.band_overridden, s.status FROM sessions s JOIN session_bands sb ON sb.id = s.band_id WHERE s.service_type_id = $1 AND s.start_time = '2026-12-25 08:30+00'", [PUBLIC])).toEqual([{ code: 'core', band_overridden: false, status: 'blocked' }])
    expect((await quote('2026-12-26')).public).toEqual(['07:00', '08:15', '09:30', '10:45', '12:00', '14:00', '15:15', '16:30', '17:45', '19:00'].map((at) => `${at} Peak 20.00`))
    expect((await rows<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE actor_id = 'migration-057-down'"))[0]?.details).toMatchObject({ brief: 'W114c', holidayBandRemoved: holiday?.id })
    const asSlots = (i: number) => SLOTS[i] && [SLOTS[i][1].join(' '), SLOTS[i][1].join(' '), SLOTS[i][2].join(' ')]
    expect(await slots(5)).toEqual(asSlots(3))
    expect(await slots(4)).toEqual(asSlots(2))
    expect(await day('2027-01-15')).toEqual(asSlots(3))
    expect(await day('2026-12-27')).toEqual(asSlots(0))
    expect(await day('2026-12-21')).toEqual(asSlots(1))
    expect(await day('2026-12-26')).toEqual(asSlots(4))
    // Christmas Day: the old Friday again, with its booked 12:00 as it always was, and the blocked 08:30 kept.
    expect(await day('2026-12-25')).toEqual(['08:30 09:30 10:45 12:00* 13:15 14:30 15:45 17:00 18:15 19:30', ...(asSlots(3) as string[]).slice(1)])
    expect((await day('2027-01-08'))[0]).toBe('09:00 09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30')
  })
})

describe('migration 057 after Saturday’s clean-up (brief W114b): the file’s own checks, and the import on top of it', () => {
  let t: TestDatabase
  const { rows, day, intoWixBookings, audit, answer } = on(() => t)

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
    await club(t)
  }, 120_000)
  afterAll(() => t.stop())

  it('"Check first" answers as the file says', async () => {
    expect(CHECK_FIRST).toHaveLength(3)
    for (const check of CHECK_FIRST) expect(await answer(check.sql), check.sql.slice(0, 60)).toBe(check.expected)
  })

  it('"Checks after" answers as the file says, figures and all', async () => {
    await apply(t)
    expect(CHECKS_AFTER).toHaveLength(7)
    for (const check of CHECKS_AFTER) expect(await answer(check.sql), check.sql.slice(0, 60)).toBe(check.expected)
    for (const date of Object.keys(EIGHT)) expect(await day(date), date).toEqual(special(date))
    expect(await intoWixBookings()).toEqual([])
    const details = await audit()
    expect(details?.['left']).toEqual([])
  })

  it('the import: a Wix booking at a free private time joins 057’s Private 60 min; the booked ones are one-offs that run into nothing', async () => {
    const at = (date: string, time: string) => `${date}T${time}`
    const row = (key: string, start: string, title: string, people = '2', paid: { pay: string; payOption: string; amount: string } = { pay: 'PAID', payOption: 'ONLINE', amount: '' }) => ({
      key, id: key, status: 'CONFIRMED', startUTC: start, title, people, email: `wix-${key}@example.com`, created: '2026-12-01',
      firstName: '', lastName: '', phone: '', ...paid,
    })
    // What Wix had booked on 17 Dec, and three booked since at times 057 has: two private, one public.
    const booked = BOOKED_ON_WIX.map(([date, start, , title], i) => row(`bbbb00${String(i).padStart(2, '0')}`, at(date, start), title))
    const since = [row('cccc0001', at('2026-12-20', '07:00'), 'Private Session 60 minute'), row('cccc0002', at('2027-01-01', '18:00'), 'Private Session 60 minute'), row('cccc0003', at('2026-12-21', '12:45'), 'Weekday Contrast Therapy - 60 Minute', '1'),
      // W114c: two on Christmas Day's Holiday sessions: one paid on Wix (£40 for two), one to pay at the desk with no amount.
      row('cccc0004', at('2026-12-25', '09:45'), 'Weekday Contrast Therapy - 60 Minute', '2', { pay: 'PAID', payOption: 'ONLINE', amount: '40.00' }),
      row('cccc0005', at('2026-12-25', '11:00'), 'Weekday Contrast Therapy - 60 Minute', '2', { pay: 'NOT_PAID', payOption: 'OFFLINE', amount: '' })]
    const files = { contacts: [], orders: [], bookings: [...booked, ...since], giftCards: [], giftCardsHaveCodes: true, bookingsHaveAmounts: false, source: 'wix' }
    const facts = await readFacts(t.db, files)
    const plan = makePlan(files as never, facts as never, randomUUID as never)
    const sessionOf = (key: string) => plan.bookings.find((one: { wix: string }) => one.wix === key)?.session_id
    const ours = async (type: string, start: string) => (await rows<{ id: string }>('SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = $2::timestamptz', [type, `${start.replace('T', ' ')}+00`]))[0]?.id
    expect(sessionOf('cccc0001')).toBe(await ours(PRIVATE_60, '2026-12-20T07:00'))
    expect(sessionOf('cccc0002')).toBe(await ours(PRIVATE_60, '2027-01-01T18:00'))
    expect(sessionOf('cccc0003')).toBe(await ours(PUBLIC, '2026-12-21T12:45'))
    // W114c: they join 057's Holiday sessions. The one paid on Wix keeps Wix's price; nothing re-prices it. The one with no
    // amount owes at the session's band, £25 a place.
    const holiday = (await rows<{ id: string }>("SELECT id FROM session_bands WHERE code = 'holiday'"))[0]?.id
    const wix = (key: string) => plan.bookings.find((one: { wix: string }) => one.wix === key) as { session_id: string; band_id: string; price_paid: string; status: string; seats: Array<{ unit_price: string }> }
    expect(sessionOf('cccc0004')).toBe(await ours(PUBLIC, '2026-12-25T09:45'))
    expect(sessionOf('cccc0005')).toBe(await ours(PUBLIC, '2026-12-25T11:00'))
    expect([wix('cccc0004').band_id, wix('cccc0004').status, wix('cccc0004').price_paid, wix('cccc0004').seats.map((seat) => seat.unit_price)]).toEqual([holiday, 'confirmed', '40.00', ['20.00', '20.00']])
    expect([wix('cccc0005').band_id, wix('cccc0005').status, wix('cccc0005').price_paid, wix('cccc0005').seats.map((seat) => seat.unit_price)]).toEqual([holiday, 'payment_needed', '0.00', ['50.00', '0.00']])
    expect(plan.bookings).toHaveLength(BOOKED_ON_WIX.length + since.length)
    // Every booked one gets a session of its own, and closes and lengthens nothing of 057's.
    const made = plan.sessions.map((one: { start_time: string; end_time: string }) => `${one.start_time.slice(0, 16)}-${one.end_time.slice(11, 16)}`).sort()
    expect(made).toEqual(BOOKED_ON_WIX.map(([date, start, finish, title]) => `${date}T${start}-${/Soltice/.test(title) ? '16:45' : finish}`).sort())
    expect(plan.closing).toEqual([])
    expect(plan.lengthened).toEqual([])
    // Written as the import writes them, the file's one-sauna check still finds nothing.
    for (const one of plan.sessions as Array<Record<string, unknown>>) {
      await insert(t.db, 'sessions', { id: one.id, service_type_id: one.service_type_id, start_time: one.start_time, end_time: one.end_time, type: one.type, capacity: one.capacity, status: 'open' })
    }
    const overlaps = CHECKS_AFTER.find((check) => check.sql.includes(' AS overlaps '))
    expect(await answer(overlaps?.sql as string)).toBe('null')
  })
})

describe('migration 057 after a clean-up that took the test booking out but not its order (brief W114b)', () => {
  let t: TestDatabase
  const { rows, day, intoWixBookings, audit, answer } = on(() => t)

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
    await club(t)
    const [christmas] = await rows<{ id: string }>("SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = '2026-12-25 12:00+00'", [PUBLIC])
    await insert(t.db, 'orders', { customer_id: await fixtures.customer(t.db), order_total: '35.00', payment_status: 'paid', reader_payment: JSON.stringify({ sessionId: christmas?.id }) })
  }, 120_000)
  afterAll(() => t.stop())

  it('"Check first" shows the session, and 057 leaves it: an order names it', async () => {
    expect(await answer(CHECK_FIRST[1]?.sql as string)).toBe('Fri 25 Dec 12:00 Contrast Therapy (0 booked, 0 bookings, 1 orders, 0 payments or emails, open)')
    await apply(t)
    expect(await day('2026-12-25')).toEqual(['08:30 09:45 11:00 12:00'])
    expect((await audit())?.['left']).toEqual([expect.objectContaining({ start: '2026-12-25T12:00', why: 'an order' })])
    expect(await intoWixBookings()).toEqual(['2026-12-25 12:00 Contrast Therapy with Wix 12:00 Private Session 60 minute'])
    // The file's one-sauna check finds it once the import writes Wix's private 12:00 beside it.
    const overlaps = CHECKS_AFTER.find((check) => check.sql.includes(' AS overlaps '))
    expect(await answer(overlaps?.sql as string)).toBe('null')
    await fixtures.session(t.db, { service_type_id: PRIVATE_60, start_time: '2026-12-25 12:00:00+00', end_time: '2026-12-25 13:00:00+00', type: 'private', capacity: 10 })
    expect(await answer(overlaps?.sql as string)).toMatch(/^2026-12-25 12:00 Contrast Therapy( - Private 60 min)? with 12:00 Contrast Therapy( - Private 60 min)?$/)
  })
})
