import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { DOWN_043, DOWN_043_STATEMENTS, SQL_043 } from './migration-043'
import { DOWN_047 } from './migration-047'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W92d (the W92 account plan 5.2 "W92d"; L-A15; backend log 28): migration 043 keeps the saved card's expiry
// (`customers.saved_card_exp_month`, `saved_card_exp_year`: both or neither, a month 1 to 12 and a year 2000 to 2199)
// and whether the customer wants booking reminders (`customers.booking_reminders`, true by default). Written but NOT
// applied to live; the lead applies it before the W92d Worker is pushed. The saved schema (live-catalog.json,
// live-schema.sql) carries it already, as it carried 038 to 042. This file holds the two to each other on real Postgres
// (the saved schema with 043's Down run is the saved schema without its three columns and its CHECK, to the last
// character; 043 applied again is the saved schema) and holds what 043 is: no row written, every customer with no
// expiry and reminders on, the CHECK's edges, the header's own checks, and columns the Worker's own role reads and
// writes. What the Worker does with them is held where each rule is (server/rules/customers/saved-card.test.ts,
// orders/finalise-order expiry tests, customers/card-expiry-fill.test.ts, customer/account-dashboard.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const NEW_COLUMNS: readonly string[] = ['saved_card_exp_month', 'saved_card_exp_year', 'booking_reminders']
const CHECK = 'customers_saved_card_expiry_check'
// Both IS NOT NULL in the second branch: without them a month with no year makes that branch NULL, and a CHECK lets
// NULL through (W92d's own first try did; this file's CHECK test caught it).
const CHECK_SQL = `ALTER TABLE public.customers ADD CONSTRAINT ${CHECK} CHECK ((saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL) OR (saved_card_exp_month IS NOT NULL AND saved_card_exp_year IS NOT NULL AND saved_card_exp_month BETWEEN 1 AND 12 AND saved_card_exp_year BETWEEN 2000 AND 2199));`
/** The CHECK as Postgres gives it back (pg_get_constraintdef), and as the header's check says. */
const CHECK_DEFINITION =
  'CHECK ((((saved_card_exp_month IS NULL) AND (saved_card_exp_year IS NULL)) OR ((saved_card_exp_month IS NOT NULL) AND (saved_card_exp_year IS NOT NULL) AND ((saved_card_exp_month >= 1) AND (saved_card_exp_month <= 12)) AND ((saved_card_exp_year >= 2000) AND (saved_card_exp_year <= 2199)))))'
const NEW_CUSTOMER = 'w92d-043-new@example.test'

/** The file's own statements: every line that isn't a comment or empty. */
const statements = (): string[] => SQL_043.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_043.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 043.`)
  return sql.replace(/^-- {9}/, '')
}

interface Column {
  name: string
  type: string
  notNull: boolean
  default: string | null
  [key: string]: unknown
}
interface Catalog {
  tables: Array<{ name: string; columns: Column[] }>
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  [key: string]: unknown
}

describe("migration 043 (brief W92d, L-A15, backend log 28): the saved card's expiry, and booking reminders", () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const customersOf = (from: Catalog): Column[] => from.tables.find((one) => one.name === 'customers')?.columns ?? []
  const carries = (from: Catalog): boolean => customersOf(from).some((one) => one.name === 'booking_reminders')
  /** A catalogue without 043: its three columns and its CHECK taken out, everything else as it is. */
  const without043 = (from: Catalog): Catalog => ({
    ...from,
    tables: from.tables.map((table) => (table.name === 'customers' ? { ...table, columns: table.columns.filter((one) => !NEW_COLUMNS.includes(one.name)) } : table)),
    constraints: from.constraints.filter((one) => one.name !== CHECK),
  })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_043)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_043)))
  /** What every customer holds of 043's columns, each distinct row once. */
  const held = () => db.query<{ saved_card_exp_month: number | null; saved_card_exp_year: number | null; booking_reminders: boolean }>('SELECT DISTINCT saved_card_exp_month, saved_card_exp_year, booking_reminders FROM customers')

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // W92o: the saved schema carries 047 too, whose four customers columns come after 043's three (migration-047.test.ts
    // holds it). Taken out first, by its own Down, so this file holds 043 as it was applied: its columns last.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_047))
    // How the saved schema was given 043 (as W92c2 did for 042): with W92D_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92D_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92D_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 043 in, the seed's customer with no expiry and reminders on. */
  beforeEach(async () => {
    if (!carries(await catalog())) await apply()
    await pg.admin.unsafe('UPDATE public.customers SET saved_card_exp_month = NULL, saved_card_exp_year = NULL, booking_reminders = true')
    await pg.admin.unsafe(`DELETE FROM public.customers WHERE email = '${NEW_CUSTOMER}'`)
  })

  it('the file says it is not applied by W92d and must be applied as one transaction, and is: a lock time limit, the three columns, the CHECK and three comments, no grant; its Down only after the Worker is back on one from before W92d, as one transaction', () => {
    expect(SQL_043).toContain("-- NOT APPLIED by W92d. The lead applies it, with Wayne's yes, BEFORE the W92d Worker is pushed (batch 1, after 042)")
    expect(SQL_043).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE public.customers ADD COLUMN saved_card_exp_month integer;',
      'ALTER TABLE public.customers ADD COLUMN saved_card_exp_year integer;',
      'ALTER TABLE public.customers ADD COLUMN booking_reminders boolean NOT NULL DEFAULT true;',
      CHECK_SQL,
      expect.stringMatching(/^COMMENT ON COLUMN public\.customers\.saved_card_exp_month IS '.+';$/),
      expect.stringMatching(/^COMMENT ON COLUMN public\.customers\.saved_card_exp_year IS '.+';$/),
      expect.stringMatching(/^COMMENT ON COLUMN public\.customers\.booking_reminders IS '.+';$/),
    ])
    expect(SQL_043).not.toMatch(/^\s*(GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/m)
    expect(SQL_043).toContain('-- Down (only after the Worker is back on one from before W92d, d074da9 (W92c2a) or earlier: ')
    expect(SQL_043).toContain('RUN IT AS ONE TRANSACTION')
    expect(DOWN_043_STATEMENTS).toEqual([
      `ALTER TABLE public.customers DROP CONSTRAINT ${CHECK};`,
      'ALTER TABLE public.customers DROP COLUMN booking_reminders;',
      'ALTER TABLE public.customers DROP COLUMN saved_card_exp_year;',
      'ALTER TABLE public.customers DROP COLUMN saved_card_exp_month;',
    ])
  })

  it('the saved schema carries 043 (its three columns last on customers, its CHECK); with its Down run the catalogue is the saved one without them, to the last character; applied again it is the saved schema', async () => {
    const saved = await catalog()
    expect(customersOf(saved).slice(-3).map(({ name, type, notNull, default: given }) => ({ name, type, notNull, default: given }))).toEqual([
      { name: 'saved_card_exp_month', type: 'integer', notNull: false, default: null },
      { name: 'saved_card_exp_year', type: 'integer', notNull: false, default: null },
      { name: 'booking_reminders', type: 'boolean', notNull: true, default: 'true' },
    ])
    expect(saved.constraints.find((one) => one.name === CHECK)).toEqual({ table: 'customers', name: CHECK, type: 'c', definition: CHECK_DEFINITION })
    await runDown()
    expect(await catalog()).toEqual(without043(saved))
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over the customers there are it writes no row: each reads no expiry and reminders on; a new customer the same; reminders can never be empty', async () => {
    await runDown()
    const rows = async () =>
      Array.from(await pg.admin.unsafe('SELECT id, email, saved_payment_method_id, saved_card_last4, saved_card_brand, updated_at, xmin::text AS written_by FROM public.customers ORDER BY id'))
    const before = await rows()
    expect(before.length).toBeGreaterThan(0)
    await apply()
    expect(await rows()).toEqual(before)
    expect(await held()).toEqual([{ saved_card_exp_month: null, saved_card_exp_year: null, booking_reminders: true }])
    // A new customer (as every writer made one before W92d: no word about either).
    const [made] = await db.query<{ id: string; saved_card_exp_month: number | null; saved_card_exp_year: number | null; booking_reminders: boolean }>(
      'INSERT INTO customers (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING id, saved_card_exp_month, saved_card_exp_year, booking_reminders',
      ['New', 'Customer', NEW_CUSTOMER]
    )
    expect(made).toMatchObject({ saved_card_exp_month: null, saved_card_exp_year: null, booking_reminders: true })
    await expect(db.query('UPDATE customers SET booking_reminders = NULL WHERE id = $1::uuid', [made?.id])).rejects.toThrow(/null value in column "booking_reminders"/)
  })

  it("the CHECK: both or neither, a whole month 1 to 12 and a year 2000 to 2199; the Worker's own role writes a card's expiry, clears it, and turns reminders off and on", async () => {
    const set = (month: number | null, year: number | null) =>
      db.query('UPDATE customers SET saved_card_exp_month = $2::integer, saved_card_exp_year = $3::integer WHERE id = $1::uuid', [ID.customer, month, year])
    const expiry = async () =>
      (await db.query<{ month: number | null; year: number | null }>('SELECT saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1::uuid', [ID.customer]))[0]
    for (const [month, year] of [[3, 2027], [1, 2000], [12, 2199]] as const) {
      await set(month, year)
      expect(await expiry()).toEqual({ month, year })
    }
    await set(null, null)
    expect(await expiry()).toEqual({ month: null, year: null })
    for (const [month, year] of [[3, null], [null, 2027], [0, 2027], [13, 2027], [-3, 2027], [3, 1999], [3, 2200], [3, 27]] as const) {
      await expect(set(month, year), `${month}/${year}`).rejects.toThrow(new RegExp(CHECK))
    }
    expect(await expiry()).toEqual({ month: null, year: null })
    await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1::uuid', [ID.customer])
    expect((await db.query<{ on: boolean }>('SELECT booking_reminders AS on FROM customers WHERE id = $1::uuid', [ID.customer]))[0]?.on).toBe(false)
    await db.query('UPDATE customers SET booking_reminders = true WHERE id = $1::uuid', [ID.customer])
    expect((await db.query<{ on: boolean }>('SELECT booking_reminders AS on FROM customers WHERE id = $1::uuid', [ID.customer]))[0]?.on).toBe(true)
  })

  it("the header's own checks answer as it says: 0 before; after, the three columns, the CHECK and no row written", async () => {
    await runDown()
    expect((await pg.admin.unsafe(checkUnder('nothing called saved_card_exp_month, saved_card_exp_year or booking_reminders')))[0]?.['count']).toBe('0')
    expect((await pg.admin.unsafe(checkUnder('nothing called customers_saved_card_expiry_check yet')))[0]?.['count']).toBe('0')
    await apply()
    expect(Array.from(await pg.admin.unsafe(checkUnder('the three columns:')))).toEqual([
      { column_name: 'booking_reminders', data_type: 'boolean', is_nullable: 'NO', column_default: 'true' },
      { column_name: 'saved_card_exp_month', data_type: 'integer', is_nullable: 'YES', column_default: null },
      { column_name: 'saved_card_exp_year', data_type: 'integer', is_nullable: 'YES', column_default: null },
    ])
    expect((await pg.admin.unsafe(checkUnder('the CHECK, both or neither')))[0]?.['definition']).toBe(CHECK_DEFINITION)
    expect(SQL_043).toContain(`--     -> ${CHECK_DEFINITION}`)
    expect((await pg.admin.unsafe(checkUnder('no row written: every customer reminded')))[0]).toEqual({ reminders_off: '0', expiries: '0' })
  })

  it('the Down, run as one transaction, takes away the three columns and the CHECK and nothing else, whatever a customer holds; 043 again puts every customer back to no expiry and reminders on', async () => {
    await db.query('UPDATE customers SET saved_card_exp_month = 3, saved_card_exp_year = 2027, booking_reminders = false WHERE id = $1::uuid', [ID.customer])
    const withIt = await catalog()
    await runDown()
    expect(await catalog()).toEqual(without043(withIt))
    await apply()
    expect(await held()).toEqual([{ saved_card_exp_month: null, saved_card_exp_year: null, booking_reminders: true }])
  })

  it("W92e2 (the batch 1 review's 9c): the rollback note's clearing step, run as one transaction, takes every expiry away and nothing else; its check answers as it says", async () => {
    await db.query('UPDATE customers SET saved_card_exp_month = 3, saved_card_exp_year = 2027, booking_reminders = false WHERE id = $1::uuid', [ID.customer])
    const rest = async () => Array.from(await pg.admin.unsafe('SELECT id, email, saved_payment_method_id, saved_card_last4, saved_card_brand, booking_reminders FROM public.customers ORDER BY id'))
    const before = await rest()
    const check = checkUnder('its check, no row holding an expiry')
    expect((await pg.admin.unsafe(check))[0]?.['expiries']).toBe('1')
    await pg.admin.begin((tx) => tx.unsafe(checkUnder('the clearing step, as one transaction')))
    expect((await pg.admin.unsafe(check))[0]?.['expiries']).toBe('0')
    expect(await rest()).toEqual(before)
    expect(SQL_043).toContain(`${check}\n--     -> 0`)
  })
})
