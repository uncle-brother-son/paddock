import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { FakeStripe } from '@/server/stripe/fake'
import { insert } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W92o3 (item 8; the W92o review's small list): migration 048 takes off the two rules on customers that are left from
// before the Worker (002), when the website was to read the database itself. Written but NOT applied to live; the lead
// applies it. The saved schema keeps no policies and no rights, so it neither has these nor loses them: this file puts them
// on a real Postgres as 002 made them and as live has them (read on 11 Dec 2026), with live's own roles, and holds what
// taking them off changes (nothing today) and what it prevents.

const MIGRATIONS = path.resolve(__dirname, '../../../../supabase/migrations')
const SQL_048 = readFileSync(path.join(MIGRATIONS, '048_customers_old_policies.sql'), 'utf8')
const SQL_002 = readFileSync(path.join(MIGRATIONS, '002_rls_policies.sql'), 'utf8')
const LINES = SQL_048.split('\n')
const oneLine = (sql: string): string => sql.replace(/\s+/g, ' ').trim()

/** The file's own statements, its comment lines out. */
const STATEMENTS = oneLine(LINES.filter((line) => !line.startsWith('--')).join('\n'))
/** 048's Down, from its footer: each statement, its comment mark taken off. */
const DOWN = LINES.slice(LINES.findIndex((line) => line.startsWith('-- Down'))).filter((line) => /^-- {3}\S/.test(line)).map((line) => line.replace(/^-- {3}/, ''))
/** A header check's SQL, and what the header says it answers: the lines under the one holding `mark`. */
const under = (mark: string, shape: RegExp): string => {
  const line = LINES.slice(LINES.findIndex((one) => one.includes(mark)) + 1).find((one) => shape.test(one))
  if (!line || !SQL_048.includes(mark)) throw new Error(`Nothing under "${mark}" in migration 048.`)
  return line.replace(shape, '')
}
const CHECK = /^-- {9}(?=\S)/
const ANSWER = /^-- {5}-> /
/** What 002 wrote: the two on customers, and the first of the others that look the reader up there. */
const policy002 = (name: string): string => {
  const from = SQL_002.indexOf(`CREATE POLICY "${name}"`)
  return oneLine(SQL_002.slice(from, SQL_002.indexOf(';', from) + 1))
}
const TWO = ['Users can view own customer data', 'Users can update own customer data'] as const

describe('migration 048 (brief W92o3): the two old rules on customers taken off', () => {
  let pg: RealPostgres
  let db: Db
  const login = crypto.randomUUID()
  /** The file as the lead applies it, and its Down as its footer says: one transaction each. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_048)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN.join('\n'))))
  const answered = async (mark: string): Promise<string> =>
    Object.values((await pg.admin.unsafe(under(mark, CHECK)))[0] ?? {})
      .map(String)
      .join(', ')
  const policies = async () => Array.from(await pg.admin.unsafe("SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname"), (row) => `${row['tablename']}: ${row['policyname']}`)
  /** Signed in to Supabase in a browser, as whoever `login` is, asking the database itself. */
  const inABrowser = async <T,>(ask: (run: (sql: string) => Promise<T[]>) => Promise<unknown>): Promise<unknown> =>
    pg.admin.begin(async (tx) => {
      await tx.unsafe(`SELECT set_config('request.jwt.claims', '{"sub":"${login}"}', true)`)
      await tx.unsafe('SET LOCAL ROLE authenticated')
      return ask(async (sql) => Array.from(await tx.unsafe(sql)) as T[])
    })

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
      ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
      ${policy002('Users can view own bookings')}
      INSERT INTO auth.users (id) VALUES ('${login}');
      UPDATE public.customers SET auth_user_id = '${login}', store_credit_balance = 5 WHERE id = '${ID.member}';`)
    await insert(db, 'bookings', { session_id: ID.session, customer_id: ID.member, status: 'confirmed', price_paid: '20.00' })
  }, 120_000)
  afterAll(() => pg.stop())
  /** As live is today: both there. */
  beforeEach(async () => {
    if ((await policies()).length === 1) await runDown()
  })

  it('the file says it is not applied, and is a lock time limit and the two taken off; its Down puts back what 002 wrote', () => {
    expect(SQL_048).toContain("-- NOT APPLIED by W92o3. The lead applies it, with Wayne's yes.")
    expect(STATEMENTS).toBe(`SET LOCAL lock_timeout = '5s'; ${TWO.map((name) => `DROP POLICY "${name}" ON public.customers;`).join(' ')}`)
    expect(DOWN).toEqual(TWO.map((name) => policy002(name).replace(' ON customers ', ' ON public.customers ')))
  })

  it('its checks answer as they say, before and after; nothing else moves: no row, no other rule', async () => {
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT xmin::text AS written_by, c.* FROM public.customers c ORDER BY id'))
    const before = await rows()
    expect(await policies()).toEqual(['bookings: Users can view own bookings', `customers: ${TWO[1]}`, `customers: ${TWO[0]}`])
    for (const mark of ['the two are there as 002 wrote them', 'nobody they would hold may touch a customer']) expect(await answered(mark), mark).toBe(under(mark, ANSWER))
    await apply()
    for (const mark of ['no rule is left on customers', 'the Worker passes by rules of this kind']) expect(await answered(mark), mark).toBe(under(mark, ANSWER))
    expect(await policies()).toEqual(['bookings: Users can view own bookings'])
    expect(await rows()).toEqual(before)
  })

  it('what it prevents: with a right given by mistake, anyone signed in could set their own store credit; with the two gone they read and change nothing, on customers or on what looks them up there', async () => {
    await pg.admin.unsafe('GRANT SELECT, UPDATE ON public.customers TO authenticated; GRANT SELECT ON public.bookings TO authenticated;')
    const tried = () =>
      inABrowser<Record<string, unknown>>(async (run) => ({
        read: await run('SELECT first_name FROM public.customers'),
        bookings: await run('SELECT customer_id FROM public.bookings'),
        set: await run('UPDATE public.customers SET store_credit_balance = 500 RETURNING store_credit_balance::text AS now'),
      }))
    const credit = async () => (await db.query<{ credit: string }>('SELECT store_credit_balance::text AS credit FROM customers WHERE id = $1', [ID.member]))[0]?.credit
    try {
      expect(await tried()).toEqual({ read: [{ first_name: 'Mo' }], bookings: [{ customer_id: ID.member }], set: [{ now: '500.00' }] })
      expect(await credit()).toBe('500.00')
      await apply()
      expect(await tried()).toEqual({ read: [], bookings: [], set: [] })
      // The Worker reads and writes customers as it did.
      await db.query('UPDATE customers SET store_credit_balance = 5 WHERE id = $1', [ID.member])
      expect(await credit()).toBe('5.00')
    } finally {
      await pg.admin.unsafe('REVOKE SELECT, UPDATE ON public.customers FROM authenticated; REVOKE SELECT ON public.bookings FROM authenticated;')
    }
  })

  it('applied where one is missing it stops, with nothing changed; its Down then puts both back as they were', async () => {
    const asTheyWere = async () => Array.from(await pg.admin.unsafe("SELECT * FROM pg_policies WHERE tablename = 'customers' ORDER BY policyname"))
    const before = await asTheyWere()
    await apply()
    await expect(apply()).rejects.toThrow(/does not exist/)
    await runDown()
    expect(await asTheyWere()).toEqual(before)
  })
})
