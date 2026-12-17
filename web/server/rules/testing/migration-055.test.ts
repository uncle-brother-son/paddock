import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures, insert } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_055, SQL_055 } from './migration-055'
import { DOWN_056 } from './migration-056'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W110: migration 055, what the import from Wix needs. Written but NOT applied to live; the lead applies it, after
// 054, before the W110 Worker is pushed. The saved schema carries it already, as it carried 038 to 054. This file holds the
// two to each other on real Postgres, and holds what its two functions and its constraint now do.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')

/** The line under the one holding `mark` that `shape` matches, its comment mark taken off. */
const under = (mark: string, shape: RegExp): string => {
  const lines = SQL_055.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const found = lines.slice(from + 1).find((line) => shape.test(line))
  if (from < 0 || !found) throw new Error(`Nothing under "${mark}" in migration 055.`)
  return found.replace(shape, '')
}
const checkUnder = (mark: string): string => under(mark, /^-- {9}(?=\S)/)
const answerUnder = (mark: string): string => under(mark, /^-- {5}-> /)

interface Catalog {
  tables: Array<{ name: string }>
  [key: string]: unknown
}

describe('migration 055 (brief W110): the import from Wix', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const isIn = async (): Promise<boolean> => (await catalog()).tables.some((one) => one.name === 'import_rows')
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_055)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_055)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await pg.admin.unsafe(sql))[0] ?? {})
      .map((value) => (value === null ? 'null' : String(value)))
      .join(', ')
  const clear = async (): Promise<void> =>
    void (await pg.admin.unsafe('TRUNCATE public.customers, public.sessions, public.service_types, public.membership_plans, public.email_outbox CASCADE; DELETE FROM public.import_rows; DELETE FROM public.import_batches;'))

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // W96: 056 changes the credit job and the email kinds again, and the saved schema carries it. Taken out first, by its own
    // Down, so this file holds 055 as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_056))
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      INSERT INTO public.email_settings (id) VALUES (true) ON CONFLICT DO NOTHING;`)
    // How the saved schema was given 055 (as W106 did for 054): with W110_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W110_CATALOG_OUT) {
      if (!(await isIn())) await apply()
      writeFileSync(process.env.W110_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 055 in, put there by the file itself, so its rights and its functions are the file's. */
  beforeEach(async () => {
    if (await isIn()) {
      await clear()
      await runDown()
    }
    await apply()
  })

  it('says it is not applied, comes after 054 and before the Worker, and goes on as one transaction with a lock time limit', () => {
    expect(SQL_055).toContain("-- NOT APPLIED by W110. The lead applies it, with Wayne's yes, AFTER 054 and BEFORE the W110 Worker is pushed.")
    expect(SQL_055).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_055.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/CREATE TABLE public\.\w+/g)).toEqual(['CREATE TABLE public.import_batches', 'CREATE TABLE public.import_rows'])
    // It writes no row: what it adds is empty or at its default.
    expect(body).not.toMatch(/\b(INSERT INTO public|UPDATE public|DELETE FROM|TRUNCATE TABLE|GRANT ALL|DROP TABLE|DROP COLUMN)\b/)
  })

  it('the saved schema carries it; its Down takes it away; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_056))
      const saved = await catalog(fresh)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await isIn()).toBe(false)
      expect(JSON.stringify(await catalog())).not.toMatch(/wix|credits_from|paid_elsewhere|import_batches/)
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it("the header's own SQL answers as it says, before it is applied and after", async () => {
    await runDown()
    const first = '054 is in, and nothing of 055 is there'
    expect(await text(checkUnder(first))).toBe(answerUnder(first))
    await apply()
    expect(await text(checkUnder(first))).toBe('true, false')
    for (const mark of ['the switch is off', "what the Worker's role may do", 'nobody signed in to the website', 'the hourly credit job still runs']) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
  })

  it('keeps each Wix id once in each kind, and the Down refuses, with nothing changed, while anything imported is here', async () => {
    const batch = (await db.query<{ id: string }>("INSERT INTO import_batches (source) VALUES ('wix') RETURNING id"))[0]?.id
    const add = (kind: string, wixId: string) => db.query("INSERT INTO import_rows (batch_id, kind, wix_id, entity_id, made) VALUES ($1::uuid, $2, $3, gen_random_uuid(), true)", [batch, kind, wixId])
    await add('pass', 'a')
    await add('membership', 'a')
    await expect(add('pass', 'a')).rejects.toThrow(/import_rows_once/)
    await expect(add('thing', 'a')).rejects.toThrow(/import_rows_kind_check/)
    await expect(db.query('DELETE FROM import_batches')).rejects.toThrow(/permission denied/)
    await expect(runDown()).rejects.toThrow(/Something imported from Wix is still here/)
    expect(await isIn()).toBe(true)
  })

  describe("a booking's two rules", () => {
    let customer: string
    let first: string
    let sameDay: string
    let overlapping: string
    let nextDay: string
    const book = (sessionId: string, start: string, end: string, row: Record<string, unknown> = {}) =>
      fixtures.booking(db, { customer_id: customer, session_id: sessionId, start_time: start, end_time: end, ...row })
    const T = { at10: '2027-01-11 10:00+00', at11: '2027-01-11 11:00+00', at1030: '2027-01-11 10:30+00', at1130: '2027-01-11 11:30+00', at14: '2027-01-11 14:00+00', at15: '2027-01-11 15:00+00', next10: '2027-01-12 10:00+00', next11: '2027-01-12 11:00+00' }

    beforeEach(async () => {
      customer = await fixtures.customer(db)
      const service = await fixtures.serviceType(db)
      const other = await fixtures.serviceType(db)
      first = await fixtures.session(db, { service_type_id: service, start_time: T.at10, end_time: T.at11 })
      overlapping = await fixtures.session(db, { service_type_id: other, start_time: T.at1030, end_time: T.at1130 })
      sameDay = await fixtures.session(db, { service_type_id: service, start_time: T.at14, end_time: T.at15 })
      nextDay = await fixtures.session(db, { service_type_id: service, start_time: T.next10, end_time: T.next11 })
    })

    it('an imported booking goes in on a day the customer has one; a booking made here is still refused that day', async () => {
      await book(first, T.at10, T.at11, { wix_booking_id: 'w1' })
      await book(sameDay, T.at14, T.at15, { wix_booking_id: 'w2' })
      await expect(book(sameDay, T.at14, T.at15)).rejects.toThrow(/Only one booking per customer per day/)
    })

    it('an imported one may change its status where it is, and is refused moved onto a day the customer has one', async () => {
      await book(first, T.at10, T.at11, { wix_booking_id: 'w1' })
      const second = await book(sameDay, T.at14, T.at15, { wix_booking_id: 'w2', status: 'payment_needed' })
      await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [second])
      const third = await book(nextDay, T.next10, T.next11, { wix_booking_id: 'w3' })
      await expect(db.query('UPDATE bookings SET session_id = $1, start_time = $2, end_time = $3 WHERE id = $4', [sameDay, T.at14, T.at15, third])).rejects.toThrow(/Only one booking per customer per day/)
    })

    it('two bookings at overlapping times are refused, imported or not, unless the imported one is marked; moving it ends the mark', async () => {
      await book(first, T.at10, T.at11)
      customer = await fixtures.customer(db)
      await expect(book(overlapping, T.at1030, T.at1130, { wix_booking_id: 'w1' })).rejects.toThrow(/bookings_no_cross_session_overlap/)
      const marked = await book(overlapping, T.at1030, T.at1130, { wix_booking_id: 'w1', wix_overlap: true })
      await expect(book(nextDay, T.next10, T.next11, { wix_overlap: true })).rejects.toThrow(/bookings_wix_overlap_check/)
      await db.query('UPDATE bookings SET session_id = $1, start_time = $2, end_time = $3 WHERE id = $4', [nextDay, T.next10, T.next11, marked])
      expect(await db.query('SELECT wix_overlap FROM bookings WHERE id = $1', [marked])).toEqual([{ wix_overlap: false }])
      await expect(db.query('UPDATE bookings SET session_id = $1, start_time = $2, end_time = $3 WHERE id = $4', [overlapping, T.at1030, T.at1130, marked])).rejects.toThrow(/bookings_no_cross_session_overlap/)
    })
  })

  it('credits count from credits_from when there is one: none before it, one from it, never over the imported days; every other membership as before', async () => {
    const customer = await fixtures.customer(db)
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const [day] = await db.query<{ today: string; in10: string; in9: string; ago80: string; ago20: string }>(
      "SELECT d::text AS today, (d + 10)::text AS in10, (d + 9)::text AS in9, (d - 80)::text AS ago80, (d - 20)::text AS ago20 FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d) x"
    )
    if (!day) throw new Error('no day')
    const imported = await fixtures.membership(db, { customer_id: customer, plan_id: plan, start_date: day.ago80, next_renewal_date: day.in10, wix_order_id: 'o1', credits_from: day.in10, addon_credits_remaining: 0 })
    const ours = await fixtures.membership(db, { customer_id: await fixtures.customer(db), plan_id: plan, start_date: day.ago20 })
    await insert(db, 'membership_credit_periods', { membership_id: imported, period_start: day.ago20, period_end: day.in9, credits_allocated: 2, is_unlimited: false })
    const run = async () => Number((await db.query<{ n: number }>('SELECT allocate_membership_credit_periods() AS n'))[0]?.n)
    const starts = async (id: string) => (await db.query<{ s: string }>('SELECT period_start::text AS s FROM membership_credit_periods WHERE membership_id = $1 ORDER BY 1', [id])).map((row) => row.s)
    expect(await run()).toBe(1)
    expect(await starts(imported)).toEqual([day.ago20])
    expect(await starts(ours)).toEqual([day.ago20])
    // The renewal day: the imported days over, its first period here starts that day, and its add-on credits are the plan's.
    await db.query("UPDATE customer_memberships SET credits_from = $1::date WHERE id = $2", [day.today, imported])
    await db.query('UPDATE membership_credit_periods SET period_end = $1::date - 1 WHERE membership_id = $2', [day.today, imported])
    expect(await run()).toBe(1)
    expect(await starts(imported)).toEqual([day.ago20, day.today])
    expect(await db.query('SELECT addon_credits_remaining FROM customer_memberships WHERE id = $1', [imported])).toEqual([{ addon_credits_remaining: 1 }])
  })
})
