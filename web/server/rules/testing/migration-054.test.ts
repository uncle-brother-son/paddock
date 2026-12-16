import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures, insert } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_054, DOWN_054_STATEMENTS, SQL_054 } from './migration-054'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W106: migration 054 makes the three tables the Worker keeps for Klaviyo: its settings, what each customer's Klaviyo
// profile was last told, and what is owed. Written but NOT applied to live; the lead applies it, after 053, before the W106
// Worker is pushed. The saved schema carries it already, as it carried 038 to 053. This file holds the two to each other on
// real Postgres, and holds the rights, which the saved schema doesn't keep. What the Worker writes is held in server/rules/klaviyo/.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const TABLES = ['klaviyo_outbox', 'klaviyo_people', 'klaviyo_settings']

/** The line under the one holding `mark` that `shape` matches, its comment mark taken off. */
const under = (mark: string, shape: RegExp): string => {
  const lines = SQL_054.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const found = lines.slice(from + 1).find((line) => shape.test(line))
  if (from < 0 || !found) throw new Error(`Nothing under "${mark}" in migration 054.`)
  return found.replace(shape, '')
}
/** A header check's SQL, and what the header says it answers. */
const checkUnder = (mark: string): string => under(mark, /^-- {9}(?=\S)/)
const answerUnder = (mark: string): string => under(mark, /^-- {5}-> /)

interface Catalog {
  tables: Array<{ name: string }>
  [key: string]: unknown
}

describe('migration 054 (brief W106): Klaviyo', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const tablesIn = (from: Catalog): string[] => from.tables.map((one) => one.name).filter((name) => TABLES.includes(name))
  /** The file as the lead applies it, and the Down as its footer says to run it: each one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_054)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_054)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await pg.admin.unsafe(sql))[0] ?? {})
      .map((value) => (value === null ? 'null' : String(value)))
      .join(', ')

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // Live's roles, and its default rights for a table postgres makes in public (read on 16 Dec 2026): 054's own REVOKEs
    // must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // How the saved schema was given 054 (as W104 did for 053): with W106_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W106_CATALOG_OUT) {
      if (tablesIn(await catalog()).length === 0) await apply()
      writeFileSync(process.env.W106_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 054 in, put there by the file itself, so its rights and its row are the file's. */
  beforeEach(async () => {
    if (tablesIn(await catalog()).length > 0) await pg.admin.unsafe('DROP TABLE public.klaviyo_outbox; DROP TABLE public.klaviyo_people; DROP TABLE public.klaviyo_settings;')
    await apply()
  })

  it('says it is not applied, comes after 053, and goes on as one transaction with a lock time limit, touching nothing older', () => {
    expect(SQL_054).toContain("-- NOT APPLIED by W106. The lead applies it, with Wayne's yes, AFTER 053 and BEFORE the W106 Worker is pushed.")
    expect(SQL_054).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_054.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/CREATE TABLE public\.\w+/g)).toEqual(['CREATE TABLE public.klaviyo_settings', 'CREATE TABLE public.klaviyo_people', 'CREATE TABLE public.klaviyo_outbox'])
    expect(body.match(/INSERT INTO public\.\w+/g)).toEqual(['INSERT INTO public.klaviyo_settings'])
    expect([...body.matchAll(/ALTER TABLE public\.(\w+)/g)].map((found) => found[1]).sort()).toEqual(TABLES)
    expect(body).not.toMatch(/\b(UPDATE public|DELETE FROM|TRUNCATE TABLE|GRANT ALL|DROP)\b/)
    expect(DOWN_054_STATEMENTS).toHaveLength(5)
  })

  it('the saved schema carries it; with its Down run the catalogue is 053’s; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      const saved = await catalog(fresh)
      expect(tablesIn(saved)).toEqual(TABLES)
      expect(await catalog()).toEqual(saved)
      await runDown()
      const before = await catalog()
      expect(tablesIn(before)).toEqual([])
      expect(before.tables).toEqual(saved.tables.filter((one) => !TABLES.includes(one.name)))
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it("the header's own SQL answers as it says, before it is applied and after", async () => {
    await runDown()
    const first = '053 is in, and nothing of 054 is there'
    expect(await text(checkUnder(first))).toBe(answerUnder(first))
    await apply()
    expect(await text(checkUnder(first))).toBe('true, false')
    for (const mark of ["the settings' one row", "what the Worker's role may do", 'nobody signed in to the website', 'standing, once the Worker is on']) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
  })

  it("the Worker's role does what it needs and no more; nobody else sees any of it", async () => {
    const customer = await fixtures.customer(db)
    await db.query('UPDATE klaviyo_settings SET unsubscribes_read_to = now() WHERE id = true')
    await db.query("INSERT INTO klaviyo_people (customer_id, email) VALUES ($1, 'bea@mail.test')", [customer])
    await db.query('DELETE FROM klaviyo_people')
    await db.query("INSERT INTO klaviyo_outbox (key, kind, emails) VALUES ('remove:1', 'remove', ARRAY['bea@mail.test'])")
    for (const refused of ['INSERT INTO klaviyo_settings (id) VALUES (true)', 'DELETE FROM klaviyo_settings', 'DELETE FROM klaviyo_outbox', 'TRUNCATE klaviyo_people']) {
      await expect(db.query(refused), refused).rejects.toThrow(/permission denied/)
    }
    for (const role of ['anon', 'authenticated', 'service_role'])
      for (const table of TABLES) await expect(pg.admin.begin((tx) => tx.unsafe(`SET LOCAL ROLE ${role}; SELECT * FROM public.${table}`)), `${role} ${table}`).rejects.toThrow(/permission denied/)
  })

  it('holds one row of settings, the three kinds, one ending a row, and an order only for an order’s row; a customer’s row goes with them', async () => {
    await expect(pg.admin.unsafe('INSERT INTO public.klaviyo_settings (id) VALUES (true)')).rejects.toThrow(/duplicate key/)
    await expect(pg.admin.unsafe('INSERT INTO public.klaviyo_settings (id) VALUES (false)')).rejects.toThrow(/klaviyo_settings_id_check/)
    await expect(db.query("INSERT INTO klaviyo_outbox (key, kind) VALUES ('a', 'consent')")).rejects.toThrow(/klaviyo_outbox_kind_check/)
    await expect(db.query("INSERT INTO klaviyo_outbox (key, kind) VALUES ('a', 'order')")).rejects.toThrow(/klaviyo_outbox_order_check/)
    await expect(db.query("INSERT INTO klaviyo_outbox (key, kind, sent_at, given_up_at) VALUES ('a', 'remove', now(), now())")).rejects.toThrow(/klaviyo_outbox_one_ending_check/)
    const customer = await fixtures.customer(db)
    await db.query("INSERT INTO klaviyo_people (customer_id, email) VALUES ($1, 'bea@mail.test')", [customer])
    const order = await insert(db, 'orders', { customer_id: customer, order_total: 10, payment_status: 'paid' })
    await db.query("INSERT INTO klaviyo_outbox (key, kind, order_id) VALUES ('order:1', 'order', $1)", [order])
    await expect(db.query("INSERT INTO klaviyo_outbox (key, kind, order_id) VALUES ('order:1', 'order', $1)", [order])).rejects.toThrow(/klaviyo_outbox_key_key/)
    await pg.admin.unsafe(`DELETE FROM public.orders WHERE id = '${order}'; DELETE FROM public.customers WHERE id = '${customer}'`)
    expect(await db.query('SELECT (SELECT count(*) FROM klaviyo_people)::int AS people, (SELECT count(*) FROM klaviyo_outbox)::int AS owed')).toEqual([{ people: 0, owed: 0 }])
  })

  it('the Down refuses, with nothing changed, while a closed account is still to be removed from Klaviyo (a given-up one too); once removed it takes all of 054 away', async () => {
    await db.query("INSERT INTO klaviyo_outbox (key, kind, emails) VALUES ('remove:1', 'remove', ARRAY['bea@mail.test'])")
    for (const givenUp of [false, true]) {
      await db.query('UPDATE klaviyo_outbox SET given_up_at = CASE WHEN $1::text::boolean THEN now() END', [String(givenUp)])
      await expect(runDown(), `given up: ${givenUp}`).rejects.toThrow(/A closed account is still to be removed from Klaviyo/)
      expect(tablesIn(await catalog())).toEqual(TABLES)
    }
    await db.query('UPDATE klaviyo_outbox SET given_up_at = NULL, sent_at = now()')
    await runDown()
    expect(tablesIn(await catalog())).toEqual([])
  })
})
