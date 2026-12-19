import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures, insert } from './database'
import { down034, migration034 } from './migration-034'
import { DOWN_058, JOB_058, SQL_058 } from './migration-058'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W123: migration 058, a label on a weekly slot and on a session ("Women Only", "Silent"). Written but NOT applied to live;
// the lead applies it before the W123 Worker is pushed. The saved schema carries it already, as it carried 038 to 056. Here
// on real Postgres with live's Tuesday: what it labels and what it leaves, the nightly job's copy, its refusals, the file's own
// checks, and its Down. What a label does to a session's name is sessions/session-name.test.ts.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const LINES = SQL_058.split('\n')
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

/** Live's own ids: the file names the public one. */
const PUBLIC = 'c31f1771-aed9-425b-a1d4-826e194a6202'
const PRIVATE_60 = 'c2766646-7e04-480e-82fc-0fd08cb15f4a'
const TUESDAYS = ['07:00', '17:45', '19:00']

describe('migration 058 (brief W123): a label on a slot and on a session', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<unknown> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as unknown
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  }
  const rows = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => Array.from(await pg.admin.unsafe<T[]>(sql))
  const isIn = async (): Promise<boolean> => (await rows("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'sessions' AND column_name = 'label'")).length === 1
  const apply = async (sql = SQL_058): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(sql)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_058)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await rows(sql))[0] ?? {})
      .map((value) => (value === null ? 'null' : String(value)))
      .join(', ')
  const runJob = async (days: number): Promise<number> => Number((await rows<{ n: number }>(`SELECT public.generate_upcoming_sessions(${days}) AS n`))[0]?.n)
  /** Every session at a Tuesday time, as "time, type, label: how many". */
  const labels = async () =>
    (await rows<{ what: string; n: number }>(
      "SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') || ' ' || s.type || ' ' || COALESCE(s.label, '-') AS what, count(*)::int AS n FROM sessions s WHERE extract(dow FROM s.start_time AT TIME ZONE 'UTC') = 2 GROUP BY 1 ORDER BY 1"
    )).map(({ what, n }) => `${what}: ${n}`)
  const upcoming = async (time: string): Promise<number> =>
    Number((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE service_type_id = '${PUBLIC}' AND extract(dow FROM start_time AT TIME ZONE 'UTC') = 2 AND (start_time AT TIME ZONE 'UTC')::time = '${time}' AND start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC')`))[0]?.n)

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // How the saved schema was given 058 (as W96 did for 056): with W123_CATALOG_OUT set, the file is applied to this throwaway
    // Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W123_CATALOG_OUT) {
      if (!(await isIn())) {
        await timetable()
        await apply()
      }
      writeFileSync(process.env.W123_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** Live's public and private 60 minutes, each on Tuesday and Wednesday at the three times, made 98 days ahead, and one Tuesday gone by. */
  const timetable = async (): Promise<void> => {
    await pg.admin.unsafe('TRUNCATE public.sessions, public.service_type_schedule_slots, public.service_types, public.band_rules, public.session_bands, public.sessions_made_up_to, public.closed_dates, public.audit_log CASCADE')
    const core = await fixtures.band(db, { code: 'core', name: 'Core', price: '17.50' })
    for (let day = 0; day <= 6; day += 1) await insert(db, 'band_rules', { band_id: core, day_of_week: day, from_time: '00:00', to_time: '24:00' })
    await insert(db, 'service_types', { id: PUBLIC, name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6, active: true })
    await insert(db, 'service_types', { id: PRIVATE_60, name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10, active: true })
    for (const type of [PUBLIC, PRIVATE_60]) for (const day of [2, 3]) for (const time of TUESDAYS) await insert(db, 'service_type_schedule_slots', { service_type_id: type, day_of_week: day, start_time: time })
    await runJob(98)
    await pg.admin.unsafe(
      `INSERT INTO sessions (service_type_id, start_time, end_time, type, capacity) SELECT '${PUBLIC}', d + time '17:45', d + time '18:45', 'public', 6 FROM (SELECT (date_trunc('week', now() AT TIME ZONE 'Europe/London') - interval '6 days') AT TIME ZONE 'UTC' AS d) x`.replaceAll("d + time '", "d + interval '")
    )
  }

  /** 058 taken out, and live's timetable made by the job 034 left. */
  beforeEach(async () => {
    if (await isIn()) await runDown()
    await timetable()
  })

  it('says it is not applied and comes before the Worker; one transaction with a lock time limit; it touches the two columns, the job, the labels and one audit row', () => {
    expect(SQL_058).toContain("-- NOT APPLIED by W123. The lead applies it, with Wayne's yes, BEFORE the W123 Worker is pushed.")
    expect(SQL_058).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = LINES.filter((line) => !line.trimStart().startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/^(CREATE|ALTER|DROP)[^(]*/gm)?.map((line) => line.trim())).toEqual([
      'ALTER TABLE public.service_type_schedule_slots ADD COLUMN label text CONSTRAINT service_type_schedule_slots_label_check CHECK',
      'ALTER TABLE public.sessions ADD COLUMN label text CONSTRAINT sessions_label_check CHECK',
      'CREATE OR REPLACE FUNCTION public.generate_upcoming_sessions',
    ])
    expect(body.match(/(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE) public\.\w+/g)).toEqual(['UPDATE public.service_type_schedule_slots', 'UPDATE public.sessions', 'INSERT INTO public.audit_log'])
  })

  it("the nightly job is 034's, word for word, but for the label; the Down puts 034's back", async () => {
    const job034 = migration034().slice(migration034().indexOf('CREATE OR REPLACE FUNCTION'), migration034().indexOf('end $function$;') + 'end $function$;'.length)
    const ours = JOB_058.replace("status, label)\n  -- 058: a session has its slot's label ('Women Only'), or none.\n", 'status)\n').replace("'open', sl.label\n", "'open'\n")
    expect(ours).toBe(job034)
    expect(DOWN_058).toContain(job034)
    expect(down034()).not.toContain('label')
  })

  it('the saved schema carries it; its Down takes it away; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      const saved = await catalog(fresh)
      expect(JSON.stringify(await catalog())).not.toContain('label')
      await apply()
      expect(await catalog()).toEqual(saved)
      await runDown()
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('labels the two public Tuesday slots and their sessions still to come, a blocked one too: no private one, no other time or day, none gone by; nothing else about them changes', async () => {
    await pg.admin.unsafe(`UPDATE sessions SET status = 'blocked', blocked_reason = 'Private hire' WHERE id = (SELECT id FROM sessions WHERE service_type_id = '${PUBLIC}' AND (start_time AT TIME ZONE 'UTC')::time = '19:00' AND extract(dow FROM start_time AT TIME ZONE 'UTC') = 2 AND start_time > now() + interval '1 day' ORDER BY start_time LIMIT 1)`)
    const AS_IT_WAS = "SELECT id, service_type_id, start_time, end_time, type, capacity, total_booked, status, blocked_reason, band_id, band_overridden, created_at FROM sessions ORDER BY id"
    const before = await rows(AS_IT_WAS)
    const [women, silent] = [await upcoming('17:45'), await upcoming('19:00')]
    expect(women).toBeGreaterThanOrEqual(14)
    await apply()
    const gone = Number((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE service_type_id = '${PUBLIC}' AND (start_time AT TIME ZONE 'UTC')::time = '17:45' AND extract(dow FROM start_time AT TIME ZONE 'UTC') = 2 AND label IS NULL`))[0]?.n)
    expect(gone).toBeGreaterThanOrEqual(1)
    const shown = await labels()
    expect(shown.filter((one) => / public (Women Only|Silent)/.test(one))).toEqual([`17:45 public Women Only: ${women}`, `19:00 public Silent: ${silent}`])
    expect(shown.filter((one) => one.includes('private')).every((one) => one.includes(' private -: '))).toBe(true)
    expect(await rows('SELECT count(*)::int AS n FROM sessions WHERE label IS NOT NULL')).toEqual([{ n: women + silent }])
    expect(await rows("SELECT label FROM sessions WHERE status = 'blocked'")).toEqual([{ label: 'Silent' }])
    expect(await rows('SELECT day_of_week AS day, start_time::text AS at, label FROM service_type_schedule_slots WHERE label IS NOT NULL ORDER BY start_time')).toEqual([
      { day: 2, at: '17:45:00', label: 'Women Only' },
      { day: 2, at: '19:00:00', label: 'Silent' },
    ])
    expect(await rows(AS_IT_WAS)).toEqual(before)
    const [audit] = await rows<{ actor_type: string; details: { slots: Array<{ start: string; label: string }>; sessions: Array<{ label: string }> } }>("SELECT actor_type, details FROM audit_log WHERE action = 'timetable.labelled' AND actor_id = 'migration-058'")
    expect([audit?.actor_type, audit?.details.slots.map(({ start, label }) => `${start} ${label}`), audit?.details.sessions.length]).toEqual(['system', ['17:45 Women Only', '19:00 Silent'], women + silent])
  })

  it("the job gives each session it makes its slot's label, and none where the slot has none; a closed day reopened is made with it too", async () => {
    await apply()
    const before = await upcoming('17:45')
    expect(await runJob(98 + 14)).toBeGreaterThan(0)
    expect(await upcoming('17:45')).toBe(before + 2)
    expect(await text(CHECKS_AFTER[2]?.sql as string)).toBe('0')
    expect((await labels()).filter((one) => one.includes('private') || one.startsWith('07:00')).every((one) => one.includes(' -: '))).toBe(true)
    // A Tuesday closed before the job reached it, then reopened: made by a later run.
    const [next] = await rows<{ day: string }>("SELECT (made_up_to + ((9 - extract(dow FROM made_up_to)::int - 1) % 7) + 1)::text AS day FROM sessions_made_up_to")
    const day = next?.day as string
    expect(new Date(`${day}T00:00:00Z`).getUTCDay()).toBe(2)
    const jo = await insert(db, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w123-058@example.com' })
    await pg.admin.unsafe("INSERT INTO closed_dates (closed_on, reason, closed_by) VALUES ($1::date, 'Closed', $2::uuid)", [day, jo])
    await runJob(98 + 28)
    const on = async () => rows(`SELECT to_char(start_time AT TIME ZONE 'UTC', 'HH24:MI') AS at, label FROM sessions WHERE service_type_id = '${PUBLIC}' AND (start_time AT TIME ZONE 'UTC')::date = '${day}' ORDER BY start_time`)
    expect(await on()).toEqual([])
    await pg.admin.unsafe('DELETE FROM closed_dates; DELETE FROM staff')
    await runJob(98 + 28)
    expect(await on()).toEqual([{ at: '07:00', label: null }, { at: '17:45', label: 'Women Only' }, { at: '19:00', label: 'Silent' }])
  })

  it('a label is 1 to 40 characters with no space at either end, or none, on both tables', async () => {
    await apply()
    for (const table of ['sessions', 'service_type_schedule_slots']) {
      const set = (label: string) => pg.admin.unsafe(`UPDATE ${table} SET label = $1 WHERE id = (SELECT id FROM ${table} ORDER BY id LIMIT 1)`, [label])
      for (const bad of ['', ' ', ' Silent', 'Silent ', 'x'.repeat(41)]) await expect(set(bad), `${table} "${bad}"`).rejects.toThrow(new RegExp(`${table}_label_check`))
      await set('x'.repeat(40))
    }
  })

  it('it stops, with nothing changed, when Contrast Therapy or either slot is not what it was written for', async () => {
    const stops = async (change: string, says: RegExp) => {
      await pg.admin.unsafe(change)
      await expect(apply()).rejects.toThrow(says)
      expect(await isIn()).toBe(false)
      expect(await rows('SELECT count(*)::int AS n FROM audit_log')).toEqual([{ n: 0 }])
    }
    await stops(`DELETE FROM service_type_schedule_slots WHERE service_type_id = '${PUBLIC}' AND day_of_week = 2 AND start_time = '19:00'`, /Migration 058 stopped: 1 of the two Tuesday slots/)
    await stops(`UPDATE service_types SET name = 'Sauna' WHERE id = '${PUBLIC}'`, /Migration 058 stopped: Contrast Therapy is not the service type/)
  })

  it("the file's own checks answer as it says, before it and after it", async () => {
    // As live has it: the Worker's own rights are the test role's, and the counts are today's.
    const [women, silent] = [await upcoming('17:45'), await upcoming('19:00')]
    const today = (expected: string) => expected.replace('17:45 14, 19:00 14', `17:45 ${women}, 19:00 ${silent}`).replace('19:00 14, Women', `19:00 ${silent}, Women`).replace(/17:45 14$/, `17:45 ${women}`).replace('2, 28', `2, ${women + silent}`)
    expect([CHECK_FIRST.length, CHECKS_AFTER.length]).toEqual([2, 5])
    for (const check of CHECK_FIRST) expect(await text(check.sql), check.sql).toBe(today(check.expected))
    await apply()
    for (const check of CHECKS_AFTER) expect(await text(check.sql), check.sql).toBe(today(check.expected))
    // Its way to change a label: the slot and its sessions, by the header's own two statements.
    const change = LINES.filter((line) => /^-- {5}UPDATE /.test(line)).map((line) => line.slice(7))
    expect(change).toHaveLength(2)
    await pg.admin.unsafe('UPDATE service_type_schedule_slots SET label = NULL; UPDATE sessions SET label = NULL')
    await pg.admin.begin((tx) => tx.unsafe(change.join('\n')))
    expect(await rows('SELECT count(*)::int AS n FROM sessions WHERE label IS NOT NULL')).toEqual([{ n: silent }])
    expect(await text(CHECKS_AFTER[2]?.sql as string)).toBe('0')
  })
})
