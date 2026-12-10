import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { insert } from './database'
import { DOWN_043, SQL_043 } from './migration-043'
import { DOWN_047 } from './migration-047'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W89b item 5 (the W89a plan 10.1; WQ133): migration 039 lets a session guest's waiver be recorded at checkout,
// gives customers a record of agreeing to texts, and numbers orders from 10001. Written but NOT applied to live; the
// lead applies it before the W89c Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it
// already, as 036 to 038, with its sequence (the generator learnt sequences for it). This file holds the two to each
// other on real Postgres (the saved schema with 039's Down run differs only in what 039 adds; 039 applied again is the
// saved schema, to the last character of the catalogue) and holds what 039 is: existing orders numbered in the order
// they were made, the next order the number after, no two the same, the header's own checks, a Down that refuses while
// a guest's waiver was recorded at checkout.

const MIGRATION = path.resolve(__dirname, '../../../../supabase/migrations/039_checkout_waiver_sms_order_number.sql')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const WAIVER_CHECK = 'booking_guests_waiver_method_check'
const NUMBER_KEY = 'orders_order_number_key'
const SEQUENCE = 'orders_order_number_seq'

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
  if (from < 0) throw new Error("Migration 039's Down wasn't found.")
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
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 039.`)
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
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  sequences: Array<Record<string, unknown>> | null
  [key: string]: unknown
}

describe('migration 039 (brief W89b item 5): the checkout waiver method, text consent, order numbers', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const columnOf = (from: Catalog, table: string, name: string): Column | undefined => from.tables.find((one) => one.name === table)?.columns.find((one) => one.name === name)
  const constraintOf = (from: Catalog, name: string) => from.constraints.find((one) => one.name === name)
  const carries = (from: Catalog): boolean => columnOf(from, 'orders', 'order_number') !== undefined
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(migration())))
  /** The Down as its header says to run it: all of it, as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(down().join('\n'))))
  /** An order of the seed's customer, made at `at`. */
  const order = (at: string): Promise<string> =>
    insert(db, 'orders', { customer_id: ID.customer, order_total: '10.00', payment_status: 'paid', payment_method: 'cash', order_source: 'staff_created', created_at: at })
  /** A guest on a booking of the seed's customer (the seed has none), for the waiver check. */
  let guestId: string | null = null
  const guest = async (): Promise<string> => {
    if (guestId) return guestId
    const booking = await insert(db, 'bookings', { session_id: ID.session, customer_id: ID.customer, party_size: 2, price_paid: '40', status: 'confirmed' })
    guestId = await insert(db, 'booking_guests', { booking_id: booking, guest_type: 'additional_guest', guest_name: 'Alex Guest', guest_email: 'alex@example.test' })
    return guestId
  }
  const numbers = async (): Promise<Array<{ id: string; order_number: string }>> =>
    (await pg.admin.unsafe('SELECT id::text, order_number::text FROM public.orders ORDER BY created_at, id')) as unknown as Array<{ id: string; order_number: string }>

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // W92o: 047's four customers columns come after 043's, so 047 is out for this file (migration-047.test.ts holds it).
    await pg.admin.begin((tx) => tx.unsafe(DOWN_047))
    // How the saved schema was given 039 (as W86c2 did for 038): with W89B_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres 17.6 if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W89B_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W89B_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 039 in, no order and no guest waiver recorded at checkout. */
  beforeEach(async () => {
    await pg.admin.unsafe("UPDATE public.booking_guests SET waiver_method = NULL WHERE waiver_method = 'checkout'")
    await pg.admin.unsafe('DELETE FROM public.orders')
    if (!carries(await catalog())) await apply()
  })

  it('the file says it is not applied by W89b and must be applied as one transaction, and is: the check with checkout, the text consent, the numbered orders with their sequence, key and grant; its Down only after the Worker reads none of it, as one transaction, refusing while a guest waiver was recorded at checkout', () => {
    const sql = migration()
    expect(sql).toContain("-- NOT APPLIED by W89b. The lead applies it, with Wayne's yes, BEFORE the W89c Worker is pushed")
    expect(sql).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `ALTER TABLE public.booking_guests DROP CONSTRAINT ${WAIVER_CHECK};`,
      `ALTER TABLE public.booking_guests ADD CONSTRAINT ${WAIVER_CHECK} CHECK (waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text, 'checkout'::text]));`,
      'ALTER TABLE public.customers ADD COLUMN sms_consent_at timestamp with time zone;',
      `COMMENT ON COLUMN public.customers.sms_consent_at IS 'When the customer ticked "Text me with news and offers" (backend log 13). Null is no consent.';`,
      'ALTER TABLE public.orders ADD COLUMN order_number bigint;',
      `CREATE SEQUENCE public.${SEQUENCE} AS bigint START WITH 10001 MINVALUE 10001 OWNED BY public.orders.order_number;`,
      'UPDATE public.orders o SET order_number = n.number FROM (SELECT id, 10000 + row_number() OVER (ORDER BY created_at, id) AS number FROM public.orders) n WHERE n.id = o.id;',
      `SELECT setval('public.${SEQUENCE}', COALESCE((SELECT max(order_number) FROM public.orders), 10000) + 1, false);`,
      `ALTER TABLE public.orders ALTER COLUMN order_number SET DEFAULT nextval('public.${SEQUENCE}'::regclass);`,
      'ALTER TABLE public.orders ALTER COLUMN order_number SET NOT NULL;',
      `ALTER TABLE public.orders ADD CONSTRAINT ${NUMBER_KEY} UNIQUE (order_number);`,
      "COMMENT ON COLUMN public.orders.order_number IS 'What the customer reads as PAD-<number> (WQ133): 10001 upwards, in the order orders were made.';",
      `GRANT USAGE, SELECT ON SEQUENCE public.${SEQUENCE} TO paddock_worker;`,
      // W89f2 follow-up: the UPDATE the database's default privileges would add, taken back (as the lead did on live).
      `REVOKE UPDATE ON SEQUENCE public.${SEQUENCE} FROM paddock_worker;`,
    ])
    expect(sql).toContain('-- Down (only after the Worker is back on a version that reads none of it')
    expect(sql).toContain('RUN IT AS ONE TRANSACTION')
    expect(down()).toEqual([
      'LOCK TABLE public.booking_guests IN SHARE ROW EXCLUSIVE MODE;',
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.booking_guests WHERE waiver_method = 'checkout') THEN RAISE EXCEPTION 'A guest waiver was recorded at checkout: record it another way first'; END IF; END $$;",
      `ALTER TABLE public.booking_guests DROP CONSTRAINT ${WAIVER_CHECK};`,
      `ALTER TABLE public.booking_guests ADD CONSTRAINT ${WAIVER_CHECK} CHECK (waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text]));`,
      'ALTER TABLE public.customers DROP COLUMN sms_consent_at;',
      `ALTER TABLE public.orders DROP CONSTRAINT ${NUMBER_KEY};`,
      'ALTER TABLE public.orders DROP COLUMN order_number;',
    ])
  })

  it('the saved schema carries 039, its sequence too; with its Down run the catalogue differs only in what 039 adds; applied again it is the saved schema, to the last character', async () => {
    const saved = await catalog()
    expect(columnOf(saved, 'orders', 'order_number')).toMatchObject({ name: 'order_number', type: 'bigint', notNull: true, default: `nextval('${SEQUENCE}'::regclass)` })
    expect(columnOf(saved, 'customers', 'sms_consent_at')).toMatchObject({ type: 'timestamp with time zone', notNull: false, default: null })
    expect(constraintOf(saved, NUMBER_KEY)).toEqual({ table: 'orders', name: NUMBER_KEY, type: 'u', definition: 'UNIQUE (order_number)' })
    expect(constraintOf(saved, WAIVER_CHECK)?.definition).toBe("CHECK ((waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text, 'checkout'::text])))")
    expect(saved.sequences).toEqual([
      { name: SEQUENCE, type: 'bigint', start: '10001', increment: '1', min: '10001', max: '9223372036854775807', cache: '1', cycle: false, ownedBy: 'orders.order_number' },
    ])
    // W92d: 043's three customers columns come after 039's sms_consent_at, so 043 is taken out first and put back last
    // (migration-043.ts): 039 put back alone would put its column after them.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_043))
    await runDown()
    const before = await catalog()
    expect(columnOf(before, 'orders', 'order_number')).toBeUndefined()
    expect(columnOf(before, 'customers', 'sms_consent_at')).toBeUndefined()
    expect(constraintOf(before, NUMBER_KEY)).toBeUndefined()
    expect(constraintOf(before, WAIVER_CHECK)?.definition).toBe("CHECK ((waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text])))")
    expect(before.sequences).toBeNull()
    await apply()
    await pg.admin.begin((tx) => tx.unsafe(SQL_043))
    expect(await catalog()).toEqual(saved)
  })

  it('applied over existing orders it numbers them from 10001 in the order they were made (then their id); the next order takes the number after; no two the same', async () => {
    await runDown()
    const late = await order('2026-11-03 10:00:00+00')
    const early = await order('2026-11-01 10:00:00+00')
    const middle = await order('2026-11-02 10:00:00+00')
    await apply()
    expect(await numbers()).toEqual([
      { id: early, order_number: '10001' },
      { id: middle, order_number: '10002' },
      { id: late, order_number: '10003' },
    ])
    const next = await order('2026-11-04 10:00:00+00')
    expect((await numbers()).find((row) => row.id === next)?.order_number).toBe('10004')
    await expect(db.query('UPDATE orders SET order_number = 10001 WHERE id = $1', [next])).rejects.toThrow(new RegExp(NUMBER_KEY))
    await expect(db.query('UPDATE orders SET order_number = NULL WHERE id = $1', [next])).rejects.toThrow(/order_number/)
  })

  it('with no order at all, the first order is 10001', async () => {
    await runDown()
    await apply()
    const first = await order('2026-11-05 10:00:00+00')
    expect((await numbers()).find((row) => row.id === first)?.order_number).toBe('10001')
  })

  it('a session guest\'s waiver can be recorded at checkout; any other method is still refused; a customer starts with no text consent', async () => {
    const id = await guest()
    await db.query("UPDATE booking_guests SET waiver_method = 'checkout' WHERE id = $1", [id])
    await expect(db.query("UPDATE booking_guests SET waiver_method = 'phone' WHERE id = $1", [id])).rejects.toThrow(new RegExp(WAIVER_CHECK))
    expect((await db.query<{ consent: string | null }>('SELECT sms_consent_at AS consent FROM customers WHERE id = $1', [ID.customer]))[0]?.consent).toBeNull()
  })

  it("the header's own checks answer as it says, before and after", async () => {
    await runDown()
    await order('2026-11-01 10:00:00+00')
    await order('2026-11-02 10:00:00+00')
    expect((await pg.admin.unsafe(checkUnder('no session guest holds a waiver method the new check')))[0]?.['count']).toBe('0')
    expect((await pg.admin.unsafe(checkUnder('nothing called orders_order_number_seq')))[0]?.['found']).toBe('0')
    await apply()
    expect((await pg.admin.unsafe(checkUnder('every order numbered, none twice, from 10001')))[0]?.['numbered']).toBe(true)
    expect((await pg.admin.unsafe(checkUnder('the next order takes the number after the last')))[0]).toEqual({
      sequence: `public.${SEQUENCE}`,
      column_default: `nextval('${SEQUENCE}'::regclass)`,
    })
    expect((await pg.admin.unsafe(checkUnder('no customer has agreed to texts yet')))[0]).toEqual({
      consents: '0',
      waiver_methods: "CHECK ((waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text, 'checkout'::text])))",
    })
  })

  it('the Down, run as one transaction while a guest waiver was recorded at checkout, refuses with its words and drops nothing', async () => {
    const id = await guest()
    await db.query("UPDATE booking_guests SET waiver_method = 'checkout' WHERE id = $1", [id])
    const saved = await catalog()
    await expect(runDown()).rejects.toThrow('A guest waiver was recorded at checkout: record it another way first')
    expect(await catalog()).toEqual(saved)
    await db.query('UPDATE booking_guests SET waiver_method = NULL WHERE id = $1', [id])
    await runDown()
    expect(carries(await catalog())).toBe(false)
  })

  const SETVAL_SQL = `SELECT setval('public.${SEQUENCE}', 10001)`
  it("W89f2 follow-up: applied where the default privileges give the Worker every right on a new sequence (live's give it USAGE, SELECT, UPDATE), the Worker can number an order but never setval the numbers", async () => {
    const rights = async (): Promise<boolean[]> =>
      Object.values((await pg.admin.unsafe(`SELECT has_sequence_privilege('paddock_worker', 'public.${SEQUENCE}', 'USAGE') AS u, has_sequence_privilege('paddock_worker', 'public.${SEQUENCE}', 'SELECT') AS s, has_sequence_privilege('paddock_worker', 'public.${SEQUENCE}', 'UPDATE') AS w`))[0] ?? {}) as boolean[]
    await runDown()
    await pg.admin.unsafe('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO paddock_worker')
    try {
      await apply()
      expect(await rights()).toEqual([true, true, false])
      await order('2026-11-01 10:00:00+00')
      expect((await numbers()).map((one) => one.order_number)).toEqual(['10001'])
      await expect(db.query(SETVAL_SQL)).rejects.toThrow(/permission denied/)
    } finally {
      await pg.admin.unsafe('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM paddock_worker')
    }
  })
})
