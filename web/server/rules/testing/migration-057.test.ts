import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shopSessions } from '@/server/rules/shop/booking'
import { fixtures, freezeNow, insert, startTestDatabase, type TestDatabase } from './database'

// Brief W114: migration 057, the client's timetable from 20 December. Written but NOT applied to live; the lead applies it
// before Saturday's import. Rows only, so the saved schema doesn't change. Here on the saved schema with the three live
// service types (their own ids, as the file names them), their slots as they were on 17 Dec, and the nightly job's sessions
// from Friday 18 December: the slots and the sessions after it, what it leaves, the prices, and its Down.

const SQL_057 = readFileSync(path.resolve(__dirname, '../../../../supabase/migrations/057_timetable_from_20_december.sql'), 'utf8')
/** The Down from the footer, as it says to run it: its comment marks taken off. */
const DOWN_057 = (() => {
  const lines = SQL_057.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  return lines
    .slice(from)
    .filter((line) => line.startsWith('--   '))
    .map((line) => line.slice(5))
    .join('\n')
})()

const PUBLIC = 'c31f1771-aed9-425b-a1d4-826e194a6202'
const PRIVATE_60 = 'c2766646-7e04-480e-82fc-0fd08cb15f4a'
const PRIVATE_120 = 'a551aabb-b5bb-4957-a8bc-802f51c16b43'
const EVERY_DAY = ['08:15', '09:30', '10:45', '12:00', '13:15', '15:00', '16:15', '17:30', '18:45']
/** 17 Dec's slots: Sunday's, Monday's, Thursday's and Friday's (the rest aren't touched, and aren't needed here). */
const SLOTS: Array<[number, string[], string[]]> = [
  [0, EVERY_DAY, ['08:15', '10:45', '15:00', '17:30']],
  [1, ['09:30', '10:45', '12:00', '13:15', '15:30', '16:45', '18:00', '19:15'], ['09:30', '12:00', '15:30', '18:00']],
  [4, ['07:00', '08:15', '09:30', '10:45', '12:00', '14:45', '16:00', '17:15', '18:30', '19:45'], ['07:00', '09:30', '14:45', '17:15']],
  [5, ['09:30', '10:45', '12:00', '13:15', '14:30', '15:45', '17:00', '18:15', '19:30'], ['09:30', '12:00', '14:30', '17:00']],
]

describe('migration 057 (brief W114): the timetable from 20 December', () => {
  let t: TestDatabase
  const rows = <R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> => t.db.query<R>(sql, params as never[])
  /** One day's times by type: Contrast Therapy's, then Private 60 min's, then Private 120 min's; a booked one marked. */
  const day = async (date: string): Promise<string[]> =>
    (
      await rows<{ times: string }>(
        `SELECT string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') || CASE WHEN s.total_booked > 0 THEN '*' ELSE '' END, ' ' ORDER BY s.start_time) AS times
           FROM sessions s WHERE (s.start_time AT TIME ZONE 'UTC')::date = $1::date GROUP BY s.service_type_id
          ORDER BY array_position(ARRAY[$2, $3, $4]::uuid[], s.service_type_id)`,
        [date, PUBLIC, PRIVATE_60, PRIVATE_120]
      )
    ).map((row) => row.times)
  const slots = async (dow: number) =>
    (await rows<{ times: string }>("SELECT string_agg(to_char(start_time, 'HH24:MI'), ' ' ORDER BY start_time) AS times FROM service_type_schedule_slots WHERE day_of_week = $1 GROUP BY service_type_id ORDER BY array_position(ARRAY[$2, $3, $4]::uuid[], service_type_id)", [dow, PUBLIC, PRIVATE_60, PRIVATE_120])).map((row) => row.times)
  /** A Friday's and a Thursday's website sessions: public with band and price, private 60 with band and the smallest group's price. */
  const quote = async (date: string) => {
    const sessions = await shopSessions(t.db, date)
    return {
      public: sessions.public.map((one) => `${one.startsAt.slice(11, 16)} ${one.band} ${one.price}`),
      private60: (sessions.private.find((length) => length.minutes === 60)?.sessions ?? []).map((one) => `${one.startsAt.slice(11, 16)} ${one.band} ${one.prices[0]?.price}`),
    }
  }
  let booked: string
  /** The nightly job, run as far as `last`, whatever today's real date is. */
  const upTo = (last: string) => `SELECT public.generate_upcoming_sessions(DATE '${last}' - (pg_catalog.now() AT TIME ZONE 'Europe/London')::date);`

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
    await freezeNow(t.pg, '2026-12-17T21:00:00Z')
    await t.pg.exec('RESET ROLE')
    // The bands as live has them on those days: Thursday Off-Peak to 17:00 then Core; Friday Core to 17:00 then Peak; Core at weekends and Mondays.
    const offPeak = await fixtures.band(t.db, { code: 'off_peak', name: 'Off-Peak', price: '15.00' })
    const core = await fixtures.band(t.db, { code: 'core', name: 'Core', price: '17.50' })
    const peak = await fixtures.band(t.db, { code: 'peak', name: 'Peak', price: '20.00' })
    for (const [band, dow, from, to] of [[offPeak, 4, '00:00', '17:00'], [core, 4, '17:00', '24:00'], [core, 5, '00:00', '17:00'], [peak, 5, '17:00', '24:00'], [core, 0, '00:00', '24:00'], [core, 1, '00:00', '24:00']] as const) {
      await insert(t.db, 'band_rules', { band_id: band, day_of_week: dow, from_time: from, to_time: to })
    }
    await insert(t.db, 'service_types', { id: PUBLIC, name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6, active: true })
    await insert(t.db, 'service_types', { id: PRIVATE_60, name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10, active: true })
    await insert(t.db, 'service_types', { id: PRIVATE_120, name: 'Contrast Therapy - Private 120 min', booking_type: 'private', duration: 120, capacity: 10, active: true })
    for (const band of [offPeak, core, peak]) {
      await insert(t.db, 'service_type_price_tiers', { service_type_id: PRIVATE_60, band_id: band, min_people: 1, max_people: 6, price: band === peak ? '120.00' : band === core ? '105.00' : '90.00' })
    }
    for (const [dow, open, long] of SLOTS) {
      for (const at of open) for (const type of [PUBLIC, PRIVATE_60]) await insert(t.db, 'service_type_schedule_slots', { service_type_id: type, day_of_week: dow, start_time: at })
      for (const at of long) await insert(t.db, 'service_type_schedule_slots', { service_type_id: PRIVATE_120, day_of_week: dow, start_time: at })
    }
    // The nightly job reads the real clock (it sets its own search path), so it is given the days to make: 18 Dec to 25 Mar.
    await t.pg.exec(`TRUNCATE public.sessions_made_up_to; INSERT INTO public.sessions_made_up_to (made_up_to) VALUES ('2026-12-17'); ${upTo('2027-03-25')}`)
    // Live's one booking on a time that goes: Christmas Day 12:00, 2 people.
    const [christmas] = await rows<{ id: string }>("SELECT id FROM sessions WHERE service_type_id = $1 AND start_time = '2026-12-25 12:00+00'", [PUBLIC])
    booked = christmas?.id as string
    // A one-off staff made on a Thursday, at a time no slot has: not the old slots' doing, so it stays.
    await fixtures.session(t.db, { service_type_id: PRIVATE_60, start_time: '2027-01-14 06:00:00+00', end_time: '2027-01-14 07:00:00+00', type: 'private', capacity: 10 })
    const customer = await fixtures.customer(t.db)
    await fixtures.booking(t.db, { customer_id: customer, session_id: booked, party_size: 2, start_time: '2026-12-25 12:00+00', end_time: '2026-12-25 13:00+00' })
    await t.db.query('UPDATE sessions SET total_booked = 2 WHERE id = $1', [booked])
  }, 120_000)
  afterAll(() => t.stop())

  it('before: the old Thursdays and Fridays, at their bands’ prices', async () => {
    expect(await rows("SELECT made_up_to::text FROM sessions_made_up_to")).toEqual([{ made_up_to: '2027-03-25' }])
    expect(await quote('2027-01-08')).toEqual({
      public: ['09:30 Core 17.50', '10:45 Core 17.50', '12:00 Core 17.50', '13:15 Core 17.50', '14:30 Core 17.50', '15:45 Core 17.50', '17:00 Peak 20.00', '18:15 Peak 20.00', '19:30 Peak 20.00'],
      private60: ['09:30 Core 105.00', '10:45 Core 105.00', '12:00 Core 105.00', '13:15 Core 105.00', '14:30 Core 105.00', '15:45 Core 105.00', '17:00 Peak 120.00', '18:15 Peak 120.00', '19:30 Peak 120.00'],
    })
  })

  it('after: the slots, every Thursday and Friday, the four days, the one left, and the audit row', async () => {
    await t.pg.exec(`BEGIN; ${SQL_057}; COMMIT;`)
    expect(await slots(4)).toEqual([
      '07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45',
      '07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45',
      '07:00 09:30 14:45 17:15',
    ])
    expect(await slots(5)).toEqual(['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00'])
    expect(await slots(0)).toEqual([EVERY_DAY.join(' '), EVERY_DAY.join(' '), '08:15 10:45 15:00 17:30'])

    // Tomorrow (Friday 18 Dec) is before the change.
    expect(await day('2026-12-18')).toEqual(['09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 12:00 14:30 17:00'])
    const friday = ['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00']
    for (const date of ['2027-01-01', '2027-01-08', '2027-03-19']) expect(await day(date), date).toEqual(friday)
    // Christmas Day's 12:00 has a booking: left as it is, beside the new times.
    expect(await day('2026-12-25')).toEqual(['09:00 10:15 11:30 12:00* 12:45 14:30 15:45 17:00 18:15 19:30', friday[1], friday[2]])
    const thursday = ['07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 08:15 09:30 10:45 12:00 13:15 14:45 16:00 17:15 18:30 19:45', '07:00 09:30 14:45 17:15']
    for (const date of ['2026-12-24', '2027-01-07', '2027-03-25']) expect(await day(date), date).toEqual(thursday)
    expect(await day('2027-01-14')).toEqual([thursday[0], `06:00 ${thursday[1]}`, thursday[2]])
    expect(await day('2026-12-20')).toEqual(['08:15 09:30 10:45 14:30 15:45 17:00 18:15', '08:15 09:30 10:45 14:30 15:45 17:00 18:15', '08:15 10:45 14:30 17:00'])
    expect(await day('2026-12-27')).toEqual(['08:15 09:30 15:45 17:00 18:15', '08:15 09:30 15:45 17:00 18:15', '08:15 15:45'])
    expect(await day('2026-12-28')).toEqual(['09:30 13:00 14:15 15:30 16:45 18:00 19:15', '09:30 13:00 14:15 15:30 16:45 18:00 19:15', '13:00 15:30 18:00'])
    expect(await day('2026-12-31')).toEqual(['07:00 08:15 09:30 10:45 12:00 14:15 15:30 16:45', '07:00 08:15 09:30 10:45 12:00 14:15 15:30 16:45', '07:00 09:30 14:15'])
    // Other Sundays and Mondays as their slots.
    expect(await day('2027-01-03')).toEqual([EVERY_DAY.join(' '), EVERY_DAY.join(' '), '08:15 10:45 15:00 17:30'])

    const [audit] = await rows<{ details: Record<string, unknown[]> }>("SELECT details FROM audit_log WHERE action = 'timetable.changed' AND actor_id = 'migration-057'")
    const size = (key: string) => audit?.details[key]?.length
    // The file's "Checks after" figures for 17 Dec.
    expect([size('slotsAdded'), size('slotsRemoved'), size('deleted'), size('made')]).toEqual([12, 10, 180, 185])
    expect(audit?.details['left']).toEqual([{ id: booked, serviceTypeId: PUBLIC, start: '2026-12-25T12:00', why: 'bookings' }])
    expect(await rows('SELECT count(*)::int AS n FROM bookings WHERE session_id = $1', [booked])).toEqual([{ n: 1 }])
  })

  it('after: new sessions at the band and price of the time they are at', async () => {
    expect(await quote('2027-01-08')).toEqual({
      public: ['09:00 Core 17.50', '10:15 Core 17.50', '11:30 Core 17.50', '12:45 Core 17.50', '14:30 Core 17.50', '15:45 Core 17.50', '17:00 Peak 20.00', '18:15 Peak 20.00', '19:30 Peak 20.00'],
      private60: ['09:00 Core 105.00', '10:15 Core 105.00', '11:30 Core 105.00', '12:45 Core 105.00', '14:30 Core 105.00', '15:45 Core 105.00', '17:00 Peak 120.00', '18:15 Peak 120.00', '19:30 Peak 120.00'],
    })
    expect((await quote('2027-01-07')).public.filter((one) => one.startsWith('12:00') || one.startsWith('13:15') || one.startsWith('17:15'))).toEqual(['12:00 Off-Peak 15.00', '13:15 Off-Peak 15.00', '17:15 Core 17.50'])
    expect(await rows("SELECT capacity, type, status FROM sessions WHERE service_type_id = $1 AND start_time = '2027-01-07 13:15+00'", [PRIVATE_60])).toEqual([{ capacity: 10, type: 'private', status: 'open' }])
  })

  it('after: the nightly job adds new days from the new slots, and never the four days’ removed sessions', async () => {
    await t.pg.exec(`RESET ROLE; ${upTo('2027-03-26')}`)
    expect(await day('2026-12-27')).toEqual(['08:15 09:30 15:45 17:00 18:15', '08:15 09:30 15:45 17:00 18:15', '08:15 15:45'])
    expect(await day('2027-03-26')).toEqual(['09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 10:15 11:30 12:45 14:30 15:45 17:00 18:15 19:30', '09:00 11:30 14:30 17:00'])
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
    await t.pg.exec(`RESET ROLE; BEGIN; ${DOWN_057}; COMMIT;`)
    expect(await slots(5)).toEqual(['09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 12:00 14:30 17:00'])
    expect(await slots(4)).toEqual(SLOTS[2] && [SLOTS[2][1].join(' '), SLOTS[2][1].join(' '), SLOTS[2][2].join(' ')])
    expect(await day('2027-01-15')).toEqual(['09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30', '09:30 12:00 14:30 17:00'])
    expect(await day('2026-12-27')).toEqual([EVERY_DAY.join(' '), EVERY_DAY.join(' '), '08:15 10:45 15:00 17:30'])
    expect((await day('2027-01-08'))[0]).toBe('09:00 09:30 10:45 12:00 13:15 14:30 15:45 17:00 18:15 19:30')
  })
})
