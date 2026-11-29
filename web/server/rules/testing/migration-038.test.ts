import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { insert } from './database'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W86c2 item 2 (the W86a plan 5.2 item 3): migration 038 gives each event booking its own money owed, so two
// events in one order don't share one figure. Written but NOT applied to live; the lead applies it before the W86c2
// Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it already, as 036 and 037. This file
// holds the two to each other on real Postgres (the saved schema with 038's Down run differs only in the column and its
// check; 038 applied again is the saved schema, to the last character of the catalogue) and holds what 038 is: no row
// written, a figure below £0 refused, the header's own checks, a Down that counts what is owed first. What the Worker
// does with the figure is held in server/rules/events/several-events-money.test.ts and the event and order refund tests.

const MIGRATION = path.resolve(__dirname, '../../../../supabase/migrations/038_event_bookings_refund_owed_amount.sql')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const CHECK = 'event_bookings_refund_owed_amount_check'
const COMMENT =
  "COMMENT ON COLUMN public.event_bookings.refund_owed_amount IS 'Card refund money still owed to the customer on this event booking: Stripe refused it, never got it, or failed it later. Given with Refund the rest on its order, or cleared with It already arrived; never given as store credit by the system.';"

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
  if (from < 0) throw new Error("Migration 038's Down wasn't found.")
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
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 038.`)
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
  [key: string]: unknown
}

describe('migration 038 (brief W86c2 item 2): each event booking has its own money owed', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const columnOf = (from: Catalog): Column | undefined => from.tables.find((one) => one.name === 'event_bookings')?.columns.find((one) => one.name === 'refund_owed_amount')
  const checkOf = (from: Catalog) => from.constraints.find((one) => one.name === CHECK)
  const carries = (from: Catalog): boolean => columnOf(from) !== undefined
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(migration())))
  /** The Down's two statements after its count. */
  const runDown = async (): Promise<void> => {
    const [, dropCheck, dropColumn] = down()
    await pg.admin.begin(async (tx) => {
      await tx.unsafe(dropCheck as string)
      await tx.unsafe(dropColumn as string)
    })
  }
  /** An event booking of the seed's customer on the seed's event, as the order statement writes one. */
  const eventBooking = (places: number): Promise<string> =>
    insert(db, 'event_bookings', { event_id: ID.event, customer_id: ID.customer, places, status: 'confirmed', account_holder_attending: true, price_paid: '20.00' })

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // How the saved schema was given 038 (as W53 did for 033): with W86C2_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres 17.6 if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W86C2_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W86C2_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 038 in, no event booking. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.event_bookings')
    if (!carries(await catalog())) await apply()
  })

  it('the file says it is not applied by W86c2 and must be applied as one transaction, and is: a lock time limit, the column with its check and its comment; its Down counts what is owed first', () => {
    const sql = migration()
    expect(sql).toContain("-- NOT APPLIED by W86c2. The lead applies it, with Wayne's yes, BEFORE the W86c2 Worker is pushed")
    expect(sql).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE public.event_bookings ADD COLUMN refund_owed_amount numeric(10,2) NOT NULL DEFAULT 0;',
      `ALTER TABLE public.event_bookings ADD CONSTRAINT ${CHECK} CHECK (refund_owed_amount >= 0);`,
      COMMENT,
    ])
    expect(down()).toEqual([
      'SELECT count(*) FROM public.event_bookings WHERE refund_owed_amount <> 0;',
      `ALTER TABLE public.event_bookings DROP CONSTRAINT ${CHECK};`,
      'ALTER TABLE public.event_bookings DROP COLUMN refund_owed_amount;',
    ])
  })

  it('the saved schema carries 038; with its Down run the catalogue differs only in the column and its check; applied again it is the saved schema, to the last character', async () => {
    const saved = await catalog()
    expect(columnOf(saved)).toMatchObject({ type: 'numeric(10,2)', notNull: true, default: '0' })
    expect(checkOf(saved)).toEqual({ table: 'event_bookings', name: CHECK, type: 'c', definition: 'CHECK ((refund_owed_amount >= (0)::numeric))' })
    await runDown()
    const before = await catalog()
    expect(columnOf(before)).toBeUndefined()
    expect(checkOf(before)).toBeUndefined()
    // Put back where the saved schema has them, the column last (it is the table's newest), and they are the same.
    const savedTable = saved.tables.find((one) => one.name === 'event_bookings')
    const beforeTable = before.tables.find((one) => one.name === 'event_bookings')
    expect(savedTable?.columns.at(-1)?.name).toBe('refund_owed_amount')
    beforeTable?.columns.push(columnOf(saved) as Column)
    before.constraints.splice(
      saved.constraints.findIndex((one) => one.name === CHECK),
      0,
      checkOf(saved) as Catalog['constraints'][number]
    )
    expect(before).toEqual(saved)
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over event booking rows it writes none, each owes £0 of its own; a figure below £0 is refused', async () => {
    await runDown()
    const ids = [await eventBooking(1), await eventBooking(2)]
    const rows = () => pg.admin.unsafe('SELECT id, places, price_paid::text AS price_paid, updated_at, xmin::text AS written_by FROM public.event_bookings ORDER BY id')
    const before = await rows()
    await apply()
    expect(await rows()).toEqual(before)
    expect(await db.query('SELECT refund_owed_amount::text AS owed FROM event_bookings WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).toEqual([{ owed: '0.00' }, { owed: '0.00' }])
    await expect(db.query('UPDATE event_bookings SET refund_owed_amount = -1 WHERE id = $1', [ids[0]])).rejects.toThrow(new RegExp(CHECK))
    await db.query('UPDATE event_bookings SET refund_owed_amount = 12.5 WHERE id = $1', [ids[0]])
    expect((await db.query<{ owed: string }>('SELECT refund_owed_amount::text AS owed FROM event_bookings WHERE id = $1', [ids[0]]))[0]?.owed).toBe('12.50')
  })

  it("the header's own checks answer as it says: 0 before (no order with an event line owes), the column as described after, and 0 owed on any event booking", async () => {
    await runDown()
    await eventBooking(1)
    expect((await pg.admin.unsafe(checkUnder('money owed on an order that has an event line')))[0]?.['count']).toBe('0')
    await apply()
    expect((await pg.admin.unsafe(checkUnder('the column, never empty, 0 to begin with')))[0]).toEqual({
      data_type: 'numeric',
      numeric_precision: 10,
      numeric_scale: 2,
      is_nullable: 'NO',
      column_default: '0',
    })
    expect((await pg.admin.unsafe(checkUnder('no event booking owes anything of its own yet')))[0]?.['count']).toBe('0')
  })

  it("the Down's count answers what is owed first: 1 with an event booking owing, so the Down needs a decision then", async () => {
    const owing = await eventBooking(1)
    await db.query('UPDATE event_bookings SET refund_owed_amount = 20 WHERE id = $1', [owing])
    const [count] = down()
    expect((await pg.admin.unsafe(count as string))[0]?.['count']).toBe('1')
  })
})
