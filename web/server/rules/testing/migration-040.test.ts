import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { insert, startTestDatabase } from './database'
import { SQL_044 } from './migration-044'
import { SQL_045 } from './migration-045'
import { SQL_046 } from './migration-046'
import { DOWN_047 } from './migration-047'
import { DOWN_049 } from './migration-049'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W89f item 1 (the W89a plan's L13; WQ137): migration 040 adds the email outbox. Written but NOT applied to live;
// the lead applies it before the W89f Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it
// already, as 036 to 039. This file holds the two to each other on real Postgres (the saved schema with 040's Down run
// differs only by the table; 040 applied again is the saved schema, to the last character of the catalogue) and holds
// what 040 is: one table and nothing else, one row a key, the kinds it allows, one ending at most, the Worker's rights
// (no DELETE), an order's rows going with it, the header's own checks, a Down that refuses while an email is owed.

const MIGRATION = path.resolve(__dirname, '../../../../supabase/migrations/040_email_outbox.sql')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const TABLE = 'email_outbox'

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
  if (from < 0) throw new Error("Migration 040's Down wasn't found.")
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
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 040.`)
  return sql.replace(/^-- {9}/, '')
}

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string; type: string; notNull: boolean; default: string | null }> }>
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  indexes: Array<{ name: string; definition: string }>
  [key: string]: unknown
}

describe('migration 040 (brief W89f item 1): the email outbox', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const table = (from: Catalog) => from.tables.find((one) => one.name === TABLE)
  /** A catalogue with 040's table left out: what must be the same before and after it. */
  const without = (from: Catalog): Catalog => ({
    ...from,
    tables: from.tables.filter((one) => one.name !== TABLE),
    constraints: from.constraints.filter((one) => one.table !== TABLE),
    indexes: from.indexes.filter((index) => !index.name.startsWith(TABLE)),
  })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(migration())))
  /** The Down as its header says to run it: all of it, as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(down().join('\n'))))
  const order = (): Promise<string> => insert(db, 'orders', { customer_id: ID.customer, order_total: '10.00', payment_status: 'paid', payment_method: 'card', order_source: 'online' })
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // W92o: 047 adds three more kinds to the check (and more besides): out for this file (migration-047.test.ts). W92p:
    // and 049's four (and its table) before them (migration-049.test.ts).
    await pg.admin.begin((tx) => tx.unsafe(DOWN_049))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_047))
    // How the saved schema was given 040 (as W89b did for 039): with W89F_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres 17.6 if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W89F_CATALOG_OUT) {
      if (!table(await catalog())) await apply()
      writeFileSync(process.env.W89F_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 040 in, no email and no order. */
  beforeEach(async () => {
    if (!table(await catalog())) await apply()
    await pg.admin.unsafe('DELETE FROM public.email_outbox; DELETE FROM public.orders;')
  })

  it('the file says it is not applied by W89f and must be applied as one transaction, and is: a lock limit, the table, two indexes, row level security, a comment, the rights; nothing else written, changed or dropped; its Down only after the Worker writes none, as one transaction, refusing while an email is owed', () => {
    const sql = migration()
    expect(sql).toContain("-- NOT APPLIED by W89f. The lead applies it, with Wayne's yes, BEFORE the W89f Worker is pushed")
    expect(sql).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements().filter((line) => /^[A-Z]/.test(line)).map((line) => line.split(' ').slice(0, 4).join(' '))).toEqual([
      'SET LOCAL lock_timeout =',
      'CREATE TABLE public.email_outbox (',
      'CREATE INDEX email_outbox_owed_idx ON',
      'CREATE INDEX email_outbox_order_id_idx ON',
      'ALTER TABLE public.email_outbox ENABLE',
      'COMMENT ON TABLE public.email_outbox',
      'GRANT SELECT, INSERT, UPDATE',
      'REVOKE DELETE, TRUNCATE, REFERENCES,',
    ])
    const body = statements().join('\n')
    expect(body).toContain('GRANT SELECT, INSERT, UPDATE ON public.email_outbox TO paddock_worker;')
    // W89f2: the rights the database's default privileges would add, taken back (as the lead did on live).
    expect(body).toContain('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.email_outbox FROM paddock_worker;')
    expect(statements().filter((line) => !line.startsWith('REVOKE ')).join('\n')).not.toMatch(/\b(UPDATE public|DELETE FROM|TRUNCATE|INSERT INTO|DROP|ALTER COLUMN)\b/i)
    expect(body.match(/\bALTER TABLE\b/g)).toHaveLength(1)
    expect(down()).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL) THEN RAISE EXCEPTION 'An email is still owed: let it be sent first'; END IF; END $$;",
      'DROP TABLE public.email_outbox;',
    ])
  })

  it('the saved schema carries 040; with its Down run the catalogue has no such table and nothing else differs; applied again it is the saved schema, to the last character', async () => {
    const saved = await catalog()
    expect(table(saved)?.columns.map((column) => [column.name, column.type, column.notNull])).toEqual([
      ['id', 'uuid', true],
      ['key', 'text', true],
      ['kind', 'text', true],
      ['order_id', 'uuid', false],
      ['subject_id', 'uuid', false],
      ['recipient', 'text', false],
      ['details', 'jsonb', true],
      ['attempts', 'integer', true],
      ['last_error', 'text', false],
      ['next_attempt_at', 'timestamp with time zone', true],
      ['claimed_until', 'timestamp with time zone', false],
      ['sent_at', 'timestamp with time zone', false],
      ['provider_id', 'text', false],
      ['skipped_reason', 'text', false],
      ['given_up_at', 'timestamp with time zone', false],
      ['created_at', 'timestamp with time zone', true],
    ])
    expect(saved.constraints.filter((one) => one.table === TABLE).map((one) => one.name).sort()).toEqual([
      'email_outbox_attempts_check',
      'email_outbox_key_key',
      'email_outbox_kind_check',
      'email_outbox_one_ending_check',
      'email_outbox_order_id_fkey',
      'email_outbox_pkey',
    ])
    await runDown()
    const before = await catalog()
    expect(table(before)).toBeUndefined()
    expect(without(before)).toEqual(without(saved))
    await apply()
    // W92f: the saved schema carries 044 too, which widens 040's check: put back after 040, as the lead applies them.
    await pg.admin.begin((tx) => tx.unsafe(SQL_044))
    // W92j: and 045, which adds the twelfth kind to 044's check: put back after 044.
    await pg.admin.begin((tx) => tx.unsafe(SQL_045))
    // W92lmn: and 046, which adds three more: put back after 045.
    await pg.admin.begin((tx) => tx.unsafe(SQL_046))
    expect(await catalog()).toEqual(saved)
  })

  it("one row a key; only the six kinds; never two endings; attempts never below zero; the Worker's role reads, adds and changes rows and never deletes one; an order deleted takes its rows with it", async () => {
    const orderId = await order()
    await db.query("INSERT INTO email_outbox (key, kind, order_id, recipient) VALUES ($1, 'order_confirmation', $2::uuid, 'bob@example.test')", [`order_confirmation:${orderId}`, orderId])
    await expect(db.query("INSERT INTO email_outbox (key, kind, order_id) VALUES ($1, 'order_confirmation', $2::uuid)", [`order_confirmation:${orderId}`, orderId])).rejects.toThrow(/email_outbox_key_key/)
    await expect(db.query("INSERT INTO email_outbox (key, kind) VALUES ('x:1', 'newsletter')")).rejects.toThrow(/email_outbox_kind_check/)
    await expect(db.query("UPDATE email_outbox SET sent_at = now(), given_up_at = now()")).rejects.toThrow(/email_outbox_one_ending_check/)
    await expect(db.query('UPDATE email_outbox SET attempts = -1')).rejects.toThrow(/email_outbox_attempts_check/)
    await db.query("UPDATE email_outbox SET attempts = 1, last_error = 'try', sent_at = now()")
    await expect(db.query('DELETE FROM email_outbox')).rejects.toThrow(/permission denied/)
    const [row] = await db.query<{ details: unknown; attempts: number; next: boolean }>('SELECT details, attempts, next_attempt_at <= now() AS next FROM email_outbox')
    expect(row).toEqual({ details: {}, attempts: 1, next: true })
    expect((await pg.admin.unsafe("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.email_outbox'::regclass"))[0]?.['relrowsecurity']).toBe(true)
    await pg.admin.unsafe(`DELETE FROM public.orders WHERE id = '${orderId}'`)
    expect(await db.query('SELECT key FROM email_outbox')).toEqual([])
  })

  it("the header's own SQL runs: the check first before it is applied; after it, an empty table with row level security, the Worker's rights, and the standing count of emails owed and given up; the Down refuses while one is owed and drops the table once none is", async () => {
    await runDown()
    expect(await first(checkUnder('the table isn\'t there yet'))).toEqual([null])
    await apply()
    expect(await first(checkUnder('the table is there, empty'))).toEqual(['0', true])
    expect(await first(checkUnder("the Worker's role can read"))).toEqual([true])
    const standing = checkUnder('standing, once the W89f Worker is live')
    expect((await first(standing)).map(String)).toEqual(['0', '0'])
    const orderId = await order()
    await db.query("INSERT INTO email_outbox (key, kind, order_id) VALUES ($1, 'staff_new_order', $2::uuid), ('gift_card:1', 'gift_card', NULL)", [`staff_new_order:${orderId}`, orderId])
    await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key = 'gift_card:1'")
    expect((await first(standing)).map(String)).toEqual(['1', '1'])
    await expect(runDown()).rejects.toThrow(/An email is still owed/)
    expect(table(await catalog())).toBeDefined()
    await db.query("UPDATE email_outbox SET sent_at = now() WHERE kind = 'staff_new_order'")
    await runDown()
    expect(table(await catalog())).toBeUndefined()
  })

  it("W89f2: applied where the default privileges give the Worker every right on a new table (live's give it SELECT, INSERT, UPDATE, DELETE), the Worker is left with SELECT, INSERT and UPDATE only, and the header's check says so", async () => {
    const rights = async (): Promise<string[]> =>
      (await pg.admin.unsafe("SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'paddock_worker' AND table_schema = 'public' AND table_name = 'email_outbox' ORDER BY privilege_type")).map((row) => String(row['privilege_type']))
    await runDown()
    await pg.admin.unsafe('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO paddock_worker')
    try {
      await apply()
      expect(await rights()).toEqual(['INSERT', 'SELECT', 'UPDATE'])
      expect(await first(checkUnder("the Worker's role can read"))).toEqual([true])
      await expect(db.query('DELETE FROM email_outbox')).rejects.toThrow(/permission denied/)
      await expect(db.query('TRUNCATE email_outbox')).rejects.toThrow(/permission denied|must be owner/)
    } finally {
      await pg.admin.unsafe('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM paddock_worker')
    }
  })

  it("W89f2: the test databases' Worker role matches live on the outbox, set up afresh: no DELETE (database.ts, WORKER_ROLE_SQL), on real Postgres and on PGlite", async () => {
    const fresh = await startRealPostgres()
    try {
      expect(Object.values((await fresh.admin.unsafe("SELECT has_table_privilege('paddock_worker', 'public.email_outbox', 'DELETE') AS d"))[0] ?? {})).toEqual([false])
    } finally {
      await fresh.stop()
    }
    const lite = await startTestDatabase({ schema: 'live' })
    try {
      expect(await lite.db.query("SELECT has_table_privilege('paddock_worker', 'public.email_outbox', 'DELETE') AS d, has_table_privilege('paddock_worker', 'public.email_outbox', 'UPDATE') AS u")).toEqual([{ d: false, u: true }])
    } finally {
      await lite.stop()
    }
  }, 120_000)
})
