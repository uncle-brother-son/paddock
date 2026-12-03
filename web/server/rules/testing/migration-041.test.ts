import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W90d4 item 1 (WQ178): migration 041 gives each event its own switch for the Sauna & Cold Plunge Disclaimer
// (`events.needs_disclaimer`, true by default, every existing event true). Written but NOT applied to live; the lead
// applies it before the W90d4 Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it
// already, as it carried 038 to 040. This file holds the two to each other on real Postgres (the saved schema with
// 041's Down run differs only in the column; 041 applied again is the saved schema, to the last character of the
// catalogue) and holds what 041 is: no row written, every event true, never empty, the header's own checks, and a
// column the Worker's own role reads and writes. What the Worker does with it is held where each rule is
// (server/rules/events/admin.test.ts, "W90d4 (WQ178)", and the tests it names).

const MIGRATION = path.resolve(__dirname, '../../../../supabase/migrations/041_events_needs_disclaimer.sql')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const COMMENT =
  "COMMENT ON COLUMN public.events.needs_disclaimer IS 'Whether this event asks its attendees for the Sauna & Cold Plunge Disclaimer (the standard waiver). Set from the Sanity event''s switch by the webhook; true unless staff turn it off there. Off, a place is asked only for the event''s own waiver (has_extra_waiver), if it has one.';"

const migration = (): string => readFileSync(MIGRATION, 'utf8')
/** The file's own statements: every line that isn't a comment or empty. */
const statements = (): string[] =>
  migration()
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')
/** The Down in the footer, its comment marks taken off. */
const down = (): string[] => {
  const lines = migration().split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 041's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
}
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = migration().split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 041.`)
  return sql.replace(/^-- {9}/, '')
}

interface Column {
  name: string
  type: string
  notNull: boolean
  default: string | null
}
interface Catalog {
  tables: Array<{ name: string; columns: Column[] }>
  [key: string]: unknown
}

describe('migration 041 (brief W90d4 item 1, WQ178): each event says whether it asks for the Sauna & Cold Plunge Disclaimer', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const columnOf = (from: Catalog): Column | undefined => from.tables.find((one) => one.name === 'events')?.columns.find((one) => one.name === 'needs_disclaimer')
  const carries = (from: Catalog): boolean => columnOf(from) !== undefined
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(migration())))
  /** The Down as its header says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(down().join('\n'))))

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // How the saved schema was given 041 (as W89f did for 040): with W90D4_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W90D4_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W90D4_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 041 in, the seed's event asking for the disclaimer. */
  beforeEach(async () => {
    if (!carries(await catalog())) await apply()
    await pg.admin.unsafe('UPDATE public.events SET needs_disclaimer = true WHERE NOT needs_disclaimer')
  })

  it('the file says it is not applied by W90d4 and must be applied as one transaction, and is: a lock time limit, the column and its comment; its Down only after the Worker is back on W90d3 or earlier', () => {
    const sql = migration()
    expect(sql).toContain("-- NOT APPLIED by W90d4. The lead applies it, with Wayne's yes, BEFORE the W90d4 Worker is pushed")
    expect(sql).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual(["SET LOCAL lock_timeout = '5s';", 'ALTER TABLE public.events ADD COLUMN needs_disclaimer boolean NOT NULL DEFAULT true;', COMMENT])
    expect(sql).toContain('-- Down (only after the Worker is back on 8456135 (W90d3) or earlier: ')
    expect(sql).toContain('RUN IT AS ONE TRANSACTION')
    expect(down()).toEqual(['ALTER TABLE public.events DROP COLUMN needs_disclaimer;'])
  })

  it('the saved schema carries 041; with its Down run the catalogue differs only in the column; applied again it is the saved schema, to the last character', async () => {
    const saved = await catalog()
    expect(columnOf(saved)).toMatchObject({ name: 'needs_disclaimer', type: 'boolean', notNull: true, default: 'true' })
    await runDown()
    const before = await catalog()
    expect(columnOf(before)).toBeUndefined()
    // Put back where the saved schema has it, last (it is the table's newest column), and they are the same.
    const savedTable = saved.tables.find((one) => one.name === 'events')
    const beforeTable = before.tables.find((one) => one.name === 'events')
    expect(savedTable?.columns.at(-1)?.name).toBe('needs_disclaimer')
    beforeTable?.columns.push(columnOf(saved) as Column)
    expect(before).toEqual(saved)
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over the events there are it writes no row: each reads true, as before the switch existed; a new event is true too, and it can never be empty', async () => {
    await runDown()
    const rows = () => pg.admin.unsafe('SELECT id, name, has_extra_waiver, places_booked, updated_at, xmin::text AS written_by FROM public.events ORDER BY id')
    const before = await rows()
    expect(before.length).toBeGreaterThan(0)
    await apply()
    expect(await rows()).toEqual(before)
    expect(await db.query('SELECT DISTINCT needs_disclaimer FROM events')).toEqual([{ needs_disclaimer: true }])
    // A new event (as the Sanity webhook made one before W90d4: no word about the switch) asks for the disclaimer.
    const [made] = await db.query<{ needs_disclaimer: boolean }>("INSERT INTO events (sanity_event_id, name, active) VALUES ('w90d4-new-event', 'A new event', false) RETURNING needs_disclaimer")
    expect(made?.needs_disclaimer).toBe(true)
    await expect(db.query("UPDATE events SET needs_disclaimer = NULL WHERE sanity_event_id = 'w90d4-new-event'")).rejects.toThrow(/null value in column "needs_disclaimer"/)
    await pg.admin.unsafe("DELETE FROM public.events WHERE sanity_event_id = 'w90d4-new-event'")
  })

  it("the Worker's own role reads the switch and turns it off and on (what the Sanity webhook does), with no grant of its own in the file", async () => {
    await db.query('UPDATE events SET needs_disclaimer = false WHERE id = $1', [ID.event])
    expect((await db.query<{ needs_disclaimer: boolean }>('SELECT needs_disclaimer FROM events WHERE id = $1', [ID.event]))[0]?.needs_disclaimer).toBe(false)
    await db.query('UPDATE events SET needs_disclaimer = true WHERE id = $1', [ID.event])
    expect((await db.query<{ needs_disclaimer: boolean }>('SELECT needs_disclaimer FROM events WHERE id = $1', [ID.event]))[0]?.needs_disclaimer).toBe(true)
    expect(migration()).not.toMatch(/^\s*(GRANT|REVOKE)\b/m)
  })

  it("the header's own checks answer as it says: 0 before, the column as described after, and no event with the switch off", async () => {
    await runDown()
    expect((await pg.admin.unsafe(checkUnder('nothing called needs_disclaimer on events yet')))[0]?.['count']).toBe('0')
    await apply()
    expect((await pg.admin.unsafe(checkUnder('the column, never empty, true by default')))[0]).toEqual({ data_type: 'boolean', is_nullable: 'NO', column_default: 'true' })
    expect((await pg.admin.unsafe(checkUnder('every event asks for the disclaimer')))[0]?.['count']).toBe('0')
  })

  it('the Down, run as one transaction, takes the column away and nothing else, whatever the switches say; 041 again puts every event back to asking', async () => {
    await db.query('UPDATE events SET needs_disclaimer = false WHERE id = $1', [ID.event])
    const names = async (): Promise<string[]> => ((await catalog()).tables.find((one) => one.name === 'events')?.columns ?? []).map((column) => column.name)
    const withIt = await names()
    await runDown()
    expect(await names()).toEqual(withIt.filter((name) => name !== 'needs_disclaimer'))
    await apply()
    expect(await db.query('SELECT DISTINCT needs_disclaimer FROM events')).toEqual([{ needs_disclaimer: true }])
  })
})
