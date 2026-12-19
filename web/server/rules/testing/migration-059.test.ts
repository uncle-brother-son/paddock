import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { planList, type ListedDocument } from '../../../../studio/lib/listOrder'
import type { Db } from '@/server/db'
import { listAddons } from '@/server/rules/catalog/items'
import { insert } from './database'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W124 (WQ430): migration 059, an add-on's place in the order the client drags them into. Written but NOT applied to
// live; the lead applies it before the W124 Worker is pushed. The saved schema carries it already, as it carried 038 to 058.
// Here on real Postgres with live's add-ons (19 Dec 2026): the order it gives is the one before it, its ranks are the ones the
// seed in Sanity gives, the file's own checks, and its Down.

const SQL_059 = readFileSync(path.resolve(__dirname, '../../../../supabase/migrations/059_addons_sort_rank.sql'), 'utf8')
const LINES = SQL_059.split('\n')
const DOWN_059 = LINES.slice(LINES.findIndex((line) => line.startsWith('-- Down (')) + 1)
  .map((line) => line.replace(/^--( {3})?/, ''))
  .join('\n')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
/** The file's queries under a heading, each with the answer it says to expect. */
const checksIn = (heading: string, next: string) => {
  const part = LINES.slice(LINES.findIndex((line) => line.startsWith(heading)), LINES.findIndex((line) => line.startsWith(next)))
  return part.flatMap((line, i) => (/^-- {9}SELECT /.test(line) ? [{ sql: line.replace(/^-- {9}/, ''), expected: (part.slice(i + 1).find((one) => /^-- {5}-> /.test(one)) as string).replace(/^-- {5}-> /, '') }] : []))
}

/** Live's add-ons: their names as typed, a space at the end of two, made in no order of theirs. */
const LIVE: Array<[name: string, category: string]> = [
  ['High Brown Knoll', 'food_drink'],
  ['Lumb Falls', 'food_drink'],
  ['Tom Tittiman', 'food_drink'],
  ['Robe Hire', 'amenities'],
  ['Towel Hire ', 'amenities'],
  ['Hot Chocolate ', 'food_drink'],
  ['Hot Chocolate (with Marshmallow)', 'food_drink'],
]
const TODAY = ['Robe Hire', 'Towel Hire', 'High Brown Knoll', 'Hot Chocolate', 'Hot Chocolate (with Marshmallow)', 'Lumb Falls', 'Tom Tittiman']

describe("migration 059 (brief W124): an add-on's place in the list", () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<unknown> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as unknown
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  }
  const rows = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => Array.from(await pg.admin.unsafe<T[]>(sql))
  const isIn = async () => (await rows("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'addons' AND column_name = 'sort_rank'")).length === 1
  const run = async (sql: string): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(sql)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await rows(sql))[0] ?? {})
      .map(String)
      .join(', ')

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // How the saved schema was given 059 (as W123 did for 058): with W124_CATALOG_OUT set, the file is applied to this throwaway
    // Postgres if the saved schema doesn't have it, and the catalogue written there for `npm run schema:test -- --from <path>`.
    if (process.env.W124_CATALOG_OUT) {
      if (!(await isIn())) await run(SQL_059)
      writeFileSync(process.env.W124_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())
  beforeEach(async () => {
    if (await isIn()) await run(DOWN_059)
    await pg.admin.unsafe('TRUNCATE public.addons CASCADE')
    for (const [name, category] of LIVE) await insert(db, 'addons', { sanity_addon_id: `doc ${name.trim()}`, name, category, base_price: '5.00', active: true })
  })

  it('says it is not applied and comes before the Worker; one transaction with a lock time limit; it touches the one column', () => {
    expect(SQL_059).toContain("-- NOT APPLIED by W124. The lead applies it, with Wayne's yes, BEFORE the W124 Worker is pushed.")
    const body = LINES.filter((line) => !line.trimStart().startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/^(CREATE|ALTER|DROP).*/gm)).toEqual(['ALTER TABLE public.addons ADD COLUMN sort_rank text;'])
    expect(body.match(/(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE) public\.\w+/g)).toEqual(['UPDATE public.addons'])
  })

  it('the saved schema carries it; its Down takes it away; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      const saved = await catalog(fresh)
      expect(JSON.stringify(await catalog())).not.toContain('sort_rank')
      await run(SQL_059)
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it("nothing moves: the list is today's, by the Worker's own read, and nothing else about an add-on changes but updated_at", async () => {
    const before = await rows('SELECT id, sanity_addon_id, name, category, base_price, active, sku, created_at FROM addons ORDER BY id')
    expect((await rows<{ name: string }>('SELECT name FROM addons ORDER BY category, name')).map(({ name }) => name.trim())).toEqual(TODAY)
    await run(SQL_059)
    expect((await listAddons(db, { channel: 'customer' })).map((row) => String(row['name']).trim())).toEqual(TODAY)
    expect(await rows('SELECT id, sanity_addon_id, name, category, base_price, active, sku, created_at FROM addons ORDER BY id')).toEqual(before)
  })

  it('each rank is the one the seed in Sanity gives it, so its deliveries move nothing', async () => {
    for (let i = 0; i < 40; i += 1) await insert(db, 'addons', { sanity_addon_id: `doc More ${100 + i}`, name: `More ${100 + i}`, category: 'services' })
    await run(SQL_059)
    const documents = (await rows<{ sanity_addon_id: string; name: string; category: string }>('SELECT sanity_addon_id, name, category FROM addons ORDER BY id')).map(
      (row): ListedDocument => ({ _id: row.sanity_addon_id, _type: 'addon', _createdAt: '2026-12-19T00:00:00Z', name: row.name, category: row.category })
    )
    const seeded = planList(documents, 'addon').order.map(({ id, orderRank }) => [id, orderRank])
    expect((await rows<{ id: string; rank: string }>('SELECT sanity_addon_id AS id, sort_rank AS rank FROM addons ORDER BY sort_rank COLLATE "C"')).map(({ id, rank }) => [id, rank])).toEqual(seeded)
  })

  it('it stops, with nothing changed, at more add-ons than two digits can number', async () => {
    await pg.admin.unsafe("INSERT INTO addons (name, category) SELECT 'Many ' || n, 'services' FROM generate_series(1, 73) n")
    await run(SQL_059)
    expect((await rows<{ last: string }>('SELECT max(sort_rank COLLATE "C") AS last FROM addons'))[0]?.last).toBe('0|1000zc:')
    await run(DOWN_059)
    await pg.admin.unsafe("INSERT INTO addons (name, category) VALUES ('One more', 'services')")
    await expect(run(SQL_059)).rejects.toThrow('Migration 059 stopped: 81 add-ons')
    expect(await isIn()).toBe(false)
  })

  it("the file's own checks answer as it says, before it and after it", async () => {
    const [first, after] = [checksIn('-- Check first', '-- Checks after'), checksIn('-- Checks after', 'SET LOCAL')]
    expect([first.length, after.length]).toEqual([2, 3])
    for (const check of first) expect(await text(check.sql), check.sql).toBe(check.expected)
    await run(SQL_059)
    for (const check of after) expect(await text(check.sql), check.sql).toBe(check.expected)
  })
})
