import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Db } from '@/server/db'
import { SESSIONS_TO_REBAND_SQL, setBandRules } from '@/server/rules/pricing/admin'
import { getPricingConfig } from '@/server/rules/pricing/pricing-config'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { pressBy, sessionBlockedBy } from './admin-race'
import { fixtures, insert } from './database'
import { checksIn060, DOWN_060, REBAND_060, SQL_060 } from './migration-060'
import { deferred } from './race'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W134 item 9 (WQ484): migration 060, a save of a day's band windows re-bands the private sessions nobody has booked.
// Written but NOT applied to live. On real Postgres 17.6: the file and its Down, its own checks, the Worker's list beside
// the function's conditions, the figures on either side of the migration, and a booking made at the same moment as a save.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const SATURDAY = 6
// 1 March 2031 is a Saturday.
const SAT = '2031-03-01'

describe('migration 060 (brief W134): private sessions are re-banded too', () => {
  let pg: RealPostgres
  let first: Db
  let second: Db
  let jo = ''
  let core = ''
  let peak = ''
  let sauna = ''
  let hire = ''
  let customer = ''
  const catalog = async (from: RealPostgres = pg): Promise<unknown> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as unknown
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  }
  const run = async (sql: string): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(sql)))
  const text = async (sql: string): Promise<string> => Object.values((await pg.admin.unsafe(sql))[0] ?? {}).map(String).join(', ')
  let hour = 6
  const session = (type: 'public' | 'private', more: Record<string, unknown> = {}) => {
    const at = `${SAT} ${String((hour += 1)).padStart(2, '0')}`
    return insert(first, 'sessions', { service_type_id: type === 'public' ? sauna : hire, start_time: `${at}:00:00+00`, end_time: `${at}:59:00+00`, type, capacity: 10, band_id: core, ...more })
  }
  const bandOf = async (id: string) => ((await first.query<{ band_id: string }>('SELECT band_id FROM sessions WHERE id = $1', [id]))[0]?.band_id === core ? 'core' : 'peak')
  const peakAllDay = () => [{ bandId: peak, fromTime: '00:00', toTime: '24:00' }]
  const save = async (db: Db) => setBandRules(db, SATURDAY, peakAllDay(), (await getPricingConfig(first, true)).bandRulesStamps[SATURDAY], pressBy(jo))

  beforeAll(async () => {
    pg = await startRealPostgres()
    first = pg.connect()
    second = pg.connect()
    jo = await insert(first, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w134@example.com', can_issue_refunds: true, can_manage_pricing: true })
    core = await insert(first, 'session_bands', { code: 'core', name: 'Core', price: '20.00' })
    peak = await insert(first, 'session_bands', { code: 'peak', name: 'Peak', price: '25.50' })
    sauna = await insert(first, 'service_types', { name: 'Sauna', booking_type: 'public' })
    hire = await insert(first, 'service_types', { name: 'Private Hire', booking_type: 'private' })
    customer = await fixtures.customer(first)
  }, 120_000)
  afterAll(() => pg.stop())
  beforeEach(async () => {
    hour = 6
    await run(SQL_060)
    for (const table of ['audit_log', 'bookings', 'sessions', 'band_rules']) await pg.admin.unsafe(`DELETE FROM ${table}`)
    for (let day = 0; day <= 6; day++) await insert(first, 'band_rules', { band_id: core, day_of_week: day, from_time: '00:00', to_time: '24:00' })
  })

  it('says it is not applied; one transaction with a lock time limit; it replaces the one function and touches no row', () => {
    expect(SQL_060).toContain("-- NOT APPLIED by W134. The lead applies it, with Wayne's yes.")
    const body = SQL_060.split('\n').filter((line) => !line.startsWith('--')).join('\n').trim()
    expect(body).toBe(`SET LOCAL lock_timeout = '5s';\n\n${REBAND_060}`)
  })

  it('the saved schema carries it; its Down takes out those conditions alone; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      const saved = await catalog(fresh)
      await run(DOWN_060)
      const before = JSON.stringify(await catalog())
      expect(before).not.toContain("s.type = 'private'")
      const added = "(s.type = 'public'\n         OR (s.type = 'private'\n             AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled')))"
      expect(JSON.stringify(saved).replace(JSON.stringify(added).slice(1, -1), "s.type = 'public'")).toBe(before)
      await run(SQL_060)
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it("the Worker locks exactly the sessions the function changes: the two have the same conditions, word for word", () => {
    const conditions = (sql: string) => sql.slice(sql.indexOf('WHERE (s.type'), sql.lastIndexOf('band_for_session_start(s.start_time)')).replace(/\s+/g, ' ')
    expect(conditions(SESSIONS_TO_REBAND_SQL).replace(LONDON_WALL_CLOCK_NOW_SQL, 'p_from')).toBe(conditions(REBAND_060))
    expect(conditions(REBAND_060)).toContain("NOT EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled')")
  })

  it("the file's own checks answer as it says", async () => {
    const [before, after] = [checksIn060('-- Check first'), checksIn060('-- Checks after')]
    expect([before.length, after.length]).toEqual([1, 1])
    await run(DOWN_060)
    for (const check of before) expect(await text(check.sql), check.sql).toBe(check.expected)
    await run(SQL_060)
    for (const check of after) expect(await text(check.sql), check.sql).toBe(check.expected)
  })

  it('the Worker before or after the migration: the figures say what really changed', async () => {
    const [seat, unbooked] = [await session('public'), await session('private')]
    await run(DOWN_060)
    expect(await save(first)).toMatchObject({ rebandedSessions: 1, rebandedPublicSessions: 1, rebandedPrivateSessions: 0 })
    expect([await bandOf(seat), await bandOf(unbooked)]).toEqual(['peak', 'core'])
    // Applied: the next save of any day puts right the one left behind.
    await run(SQL_060)
    expect(await save(first)).toMatchObject({ rebandedSessions: 1, rebandedPublicSessions: 0, rebandedPrivateSessions: 1 })
    expect(await bandOf(unbooked)).toBe('peak')
  })

  it('a private session booked at the same moment as the save keeps its band: the save waits for the booking, then sees it', async () => {
    const [booked, unbooked] = [await session('private'), await session('private')]
    const [held, release] = [deferred(), deferred()]
    let holder = 0
    // As every booking is written: the session's row taken first, then the booking.
    const booking = first.transaction(async (tx) => {
      await tx.query('UPDATE sessions SET total_booked = capacity WHERE id = $1', [booked])
      await insert(tx as unknown as Db, 'bookings', { customer_id: customer, session_id: booked, redemption_source: 'paid', party_size: 4, price_paid: '100.00', status: 'confirmed' })
      holder = (await tx.query<{ pid: number }>('SELECT pg_backend_pid()::int AS pid'))[0]?.pid as number
      held.resolve()
      await release.promise
    })
    await held.promise
    const saving = save(second)
    await sessionBlockedBy(pg, holder)
    release.resolve()
    await booking
    expect(await saving).toMatchObject({ rebandedSessions: 1, rebandedPublicSessions: 0, rebandedPrivateSessions: 1 })
    expect([await bandOf(booked), await bandOf(unbooked)]).toEqual(['core', 'peak'])
  })
})
