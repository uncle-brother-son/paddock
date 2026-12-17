import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { ADDON_CREDITS_BACK_WHILE_ACTIVE_SQL, CLAIM_ADDON_CREDITS_SQL } from '@/server/rules/credits/addon-credits'
import { fixtures, insert } from './database'
import { allocationIn as functionIn, MIGRATION_042 as MIGRATION } from './migration-042'
import { DOWN_055 } from './migration-055'
import { AFTER_056, DOWN_056 } from './migration-056'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W92c2 (WQ201, 4 Dec 2026): migration 042 tops a membership's add-on credits up at each credit period after its
// first, as session credits are given, and records where a line's add-on credits came from, so a return gives each part
// back where it came from. Written but NOT applied to live; the lead applies it before the W92c2 Worker is pushed. The
// saved schema (live-catalog.json, live-schema.sql) carries it already, as it carried 038 to 041. This file holds the
// two to each other on real Postgres (with 042's Down run the catalogue differs only in 042's objects, 029's function
// back; 042 applied again is the saved schema, to the last character) and holds what 042 is: no row written, a new
// period tops up (set, not added), the first period keeps what the purchase gave, the Herd rule and the bonus untouched,
// a return within the period goes back to it and one after a top-up doesn't, every way the function is run, the
// header's own checks, and columns the Worker's own role reads and writes. What the Worker does with them is held where
// each rule is (server/rules/credits/addon-credits.test.ts and the tests it names).

const MIGRATION_029 = path.resolve(__dirname, '../../../../supabase/migrations/029_credit_allocation_skips_active_memberships_past_their_cancel_date.sql')
const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const FUNCTION = 'allocate_membership_credit_periods'

const migration = (): string => readFileSync(MIGRATION, 'utf8')

/** The function as 029 left it: live's today. */
const AFTER_029 = functionIn(readFileSync(MIGRATION_029, 'utf8'))

/** What 042 adds after the periods' insert, which now answers each new period's id, membership and first day. */
const TOPPED_UP = `  ), topped_up as (
    -- 042 (WQ201): a new period after the membership's first sets its add-on credits to the plan's allowance (unused
    -- ones don't carry over) and names the period they are for. Bonus add-on credits are left as they are. The first
    -- period keeps what the purchase gave.
    update customer_memberships cm
    set addon_credits_remaining = coalesce(p.addons_included, 0),
        addon_credits_period_id = ins.id,
        updated_at = now()
    from ins, membership_plans p
    where cm.id = ins.membership_id
      and p.id = cm.plan_id
      and exists (select 1 from membership_credit_periods earlier
                  where earlier.membership_id = ins.membership_id and earlier.period_start < ins.period_start)
    returning cm.id
  )`

/** The function 042 leaves: 029's, its insert answering more, and the top-up after it. Nothing else. */
const AFTER_042 = AFTER_029.replace('    returning 1\n  )\n', `    returning id, membership_id, period_start\n${TOPPED_UP}\n`)

/** The file's statements outside the function: every line that isn't a comment or empty. */
const statementsOutside = (): string[] =>
  migration()
    .replace(`${functionIn(migration()).replace(/\n$/, '')};`, '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')

/** The Down in the footer, its comment marks taken off (the function's own lines keep their indent). */
const down = (): string => {
  const lines = migration().split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 042's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
    .join('\n')
}

/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = migration().split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 042.`)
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
  functions: Array<{ name: string; identity: string; definition: string }>
  [key: string]: unknown
}

const NEW_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  customer_memberships: ['addon_credits_period_id'],
  addon_order_lines: ['addon_credits_period_id', 'bonus_credits_used'],
}
const NEW_CONSTRAINTS = ['customer_memberships_bonus_addon_credits_check', 'addon_order_lines_bonus_credits_used_check']

/** A catalogue as it was before 042: its three columns and two checks out, 029's function back. */
const as029 = (from: Catalog): Catalog => ({
  ...from,
  tables: from.tables.map((table) => ({ ...table, columns: table.columns.filter((column) => !(NEW_COLUMNS[table.name] ?? []).includes(column.name)) })),
  constraints: from.constraints.filter((one) => !NEW_CONSTRAINTS.includes(one.name)),
  functions: from.functions.map((fn) => (fn.name === FUNCTION ? { ...fn, definition: AFTER_029 } : fn)),
})

interface MembershipState {
  addon_credits_remaining: number
  bonus_addon_credits: number
  addon_credits_period_id: string | null
  is_herd: boolean
  herd_override: boolean | null
}

describe('migration 042 (brief W92c2, WQ201): add-on credits are given each credit period, and bonus add-on credits are spendable', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean =>
    from.tables.find((one) => one.name === 'customer_memberships')?.columns.some((one) => one.name === 'addon_credits_period_id') === true
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(migration())))
  /** The Down as its header says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(down())))

  /** A date `days` from today in London, less `monthsBack` months (as the function reads today). */
  const day = async (days: number, monthsBack = 0): Promise<string> =>
    (await db.query<{ d: string }>("SELECT (((now() AT TIME ZONE 'Europe/London')::date - make_interval(months => $1::int))::date + $2::int)::text AS d", [monthsBack, days]))[0]
      ?.d as string
  const allocate = async (): Promise<number> => Number((await db.query<{ n: number }>('SELECT public.allocate_membership_credit_periods() AS n'))[0]?.n)
  /** A monthly member who started three months ago to the day: their current period is their fourth. */
  const member = async (planId: string, row: Record<string, unknown> = {}): Promise<string> =>
    fixtures.membership(db, { customer_id: await fixtures.customer(db), plan_id: planId, billing_frequency: 'monthly', start_date: await day(0, 3), ...row })
  /** A period the function gave them before (their third: `monthsIn` months after their first day), as it would make it. */
  const earlierPeriod = async (membershipId: string, monthsIn = 2): Promise<string> =>
    (
      await pg.admin.unsafe<{ id: string }[]>(
        `INSERT INTO public.membership_credit_periods (membership_id, period_start, period_end, credits_allocated, is_unlimited)
         SELECT id, (start_date + make_interval(months => $2::int))::date, (start_date + make_interval(months => $2::int + 1))::date - 1, 4, false
         FROM public.customer_memberships WHERE id = $1::uuid
         RETURNING id`,
        [membershipId, monthsIn]
      )
    )[0]?.id as string
  const stateOf = async (membershipId: string): Promise<MembershipState> =>
    (
      await db.query<MembershipState>(
        'SELECT addon_credits_remaining, bonus_addon_credits, addon_credits_period_id, is_herd, herd_override FROM customer_memberships WHERE id = $1',
        [membershipId]
      )
    )[0] as MembershipState
  const currentPeriod = async (membershipId: string): Promise<string | undefined> =>
    (await db.query<{ id: string }>("SELECT id FROM membership_credit_periods WHERE membership_id = $1 AND (now() AT TIME ZONE 'Europe/London')::date BETWEEN period_start AND period_end", [membershipId]))[0]?.id

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // W110: 055 changes this function again, and W96's 056 once more, and the saved schema carries them. Taken out first,
    // the latest first, each by its own Down, so this file holds 042 as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_056))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_055))
    // How the saved schema was given 042 (as W90d4 did for 041): with W92C2_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92C2_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92C2_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /**
   * The saved schema's own state before each test: 042 in, its function installed from the FILE (so the behaviour below
   * is the file's, as the lead applies it), and no membership an earlier test left given a period.
   */
  beforeEach(async () => {
    if (!carries(await catalog())) await apply()
    await pg.admin.unsafe(functionIn(migration()))
    await pg.admin.unsafe("UPDATE public.customer_memberships SET subscription_status = 'past_due'")
  })

  it('the file says it is not applied by W92c2 and must be applied as one transaction, and is: a lock time limit, the three columns with their comments, the two checks, and the function; its Down only after the Worker is back on W92c or earlier', () => {
    const sql = migration()
    expect(sql).toContain("-- NOT APPLIED by W92c2. The lead applies it, with Wayne's yes, BEFORE the W92c2 Worker is pushed")
    // W92c2a (the W92c2 review's must-fix 2): what fails without it, in full, and the check before the push.
    expect(sql).toContain('-- the "Checks after" below on live just before the push: if the apply stopped (its 5s lock time limit), don\'t push.')
    expect(sql).toContain("WITHOUT 042 THE W92c2 WORKER CAN'T take any booking order")
    expect(sql).not.toContain('every add-on on credit, its cancel and its removal fail')
    expect(sql).toContain('-- APPLY IT AS ONE TRANSACTION')
    const outside = statementsOutside()
    expect(outside.filter((line) => !line.startsWith('COMMENT ON COLUMN '))).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE public.customer_memberships ADD COLUMN addon_credits_period_id uuid;',
      'ALTER TABLE public.customer_memberships ADD CONSTRAINT customer_memberships_bonus_addon_credits_check CHECK (bonus_addon_credits >= 0);',
      'ALTER TABLE public.addon_order_lines ADD COLUMN addon_credits_period_id uuid;',
      'ALTER TABLE public.addon_order_lines ADD COLUMN bonus_credits_used integer NOT NULL DEFAULT 0;',
      'ALTER TABLE public.addon_order_lines ADD CONSTRAINT addon_order_lines_bonus_credits_used_check CHECK (bonus_credits_used >= 0 AND bonus_credits_used <= quantity);',
    ])
    expect(outside.filter((line) => line.startsWith('COMMENT ON COLUMN ')).map((line) => line.slice(0, line.indexOf(' IS ')))).toEqual([
      'COMMENT ON COLUMN public.customer_memberships.addon_credits_period_id',
      'COMMENT ON COLUMN public.addon_order_lines.addon_credits_period_id',
      'COMMENT ON COLUMN public.addon_order_lines.bonus_credits_used',
    ])
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2) // the statement, and the Down's
    expect(sql).toContain('-- Down (only after the Worker is back on 58ecb83 (W92c) or earlier: ')
    expect(sql).toContain('RUN IT AS\n-- ONE TRANSACTION')
    expect(sql).not.toMatch(/^\s*(GRANT|REVOKE)\b/im)
  })

  it("042's function is 029's with two changes only: its insert answers each new period, and the top-up after it; the Down puts 029's back, then takes the checks and columns away", () => {
    expect(AFTER_042).not.toBe(AFTER_029)
    expect(functionIn(migration())).toBe(AFTER_042)
    const before = AFTER_029.split('\n')
    const after = AFTER_042.split('\n')
    // The lines before the insert's answer, and from the count to the end, are 029's word for word.
    const answer = before.indexOf('    returning 1')
    expect(after.slice(0, answer)).toEqual(before.slice(0, answer))
    expect(after[answer]).toBe('    returning id, membership_id, period_start')
    expect(after.slice(after.indexOf('  select count(*) into inserted from ins;'))).toEqual(before.slice(before.indexOf('  select count(*) into inserted from ins;')))
    const steps = down().split('\n')
    const fnEnd = steps.indexOf('$function$;')
    expect(`${steps.slice(1, fnEnd + 1).join('\n').replace(/;$/, '')}\n`).toBe(AFTER_029)
    expect(steps[0]).toBe("SET LOCAL lock_timeout = '5s';")
    expect(steps.slice(fnEnd + 1)).toEqual([
      'ALTER TABLE public.addon_order_lines DROP CONSTRAINT addon_order_lines_bonus_credits_used_check;',
      'ALTER TABLE public.addon_order_lines DROP COLUMN bonus_credits_used;',
      'ALTER TABLE public.addon_order_lines DROP COLUMN addon_credits_period_id;',
      'ALTER TABLE public.customer_memberships DROP CONSTRAINT customer_memberships_bonus_addon_credits_check;',
      'ALTER TABLE public.customer_memberships DROP COLUMN addon_credits_period_id;',
    ])
  })

  it('the saved schema carries 042 (W96: both files hold its function as 056 leaves it, word for word); with its Down run the catalogue differs only in its objects; applied again it is the saved schema, to the last character; the grants are as they were', async () => {
    const savedJson = JSON.parse(readFileSync(path.join(__dirname, 'live-catalog.json'), 'utf8')) as Catalog | Array<{ catalog: Catalog }>
    const savedFile = Array.isArray(savedJson) ? (savedJson[0]?.catalog as Catalog) : savedJson
    expect(`${savedFile.functions.find((fn) => fn.name === FUNCTION)?.definition.trim()}\n`).toBe(AFTER_056)
    expect(readFileSync(path.join(__dirname, 'live-schema.sql'), 'utf8')).toContain(`${AFTER_056.trim()};`)

    const grants = async () => (await pg.admin.unsafe<{ acl: string | null }[]>(`SELECT proacl::text AS acl FROM pg_proc WHERE oid = 'public.${FUNCTION}()'::regprocedure`))[0]?.acl
    const saved = await catalog()
    const grantsBefore = await grants()
    expect(saved.functions.find((fn) => fn.name === FUNCTION)?.definition).toBe(AFTER_042)
    // The new columns are each table's newest, so they are last.
    expect(saved.tables.find((one) => one.name === 'customer_memberships')?.columns.at(-1)).toMatchObject({ name: 'addon_credits_period_id', type: 'uuid', notNull: false, default: null })
    expect(saved.tables.find((one) => one.name === 'addon_order_lines')?.columns.slice(-2)).toMatchObject([
      { name: 'addon_credits_period_id', type: 'uuid', notNull: false, default: null },
      { name: 'bonus_credits_used', type: 'integer', notNull: true, default: '0' },
    ])
    expect(saved.constraints.filter((one) => NEW_CONSTRAINTS.includes(one.name))).toEqual([
      { table: 'addon_order_lines', name: 'addon_order_lines_bonus_credits_used_check', type: 'c', definition: 'CHECK (((bonus_credits_used >= 0) AND (bonus_credits_used <= quantity)))' },
      { table: 'customer_memberships', name: 'customer_memberships_bonus_addon_credits_check', type: 'c', definition: 'CHECK ((bonus_addon_credits >= 0))' },
    ])

    await runDown()
    expect(await catalog()).toEqual(as029(saved))
    expect(await grants()).toBe(grantsBefore)
    await apply()
    expect(await catalog()).toEqual(saved)
    expect(await grants()).toBe(grantsBefore)
  })

  it('applied over the memberships and lines there are, it writes no row and changes no count: each new column reads none, and each comment is on', async () => {
    await runDown()
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const spent = await member(plan, { addon_credits_remaining: 0, bonus_addon_credits: 2, is_herd: true })
    await member(plan, { addon_credits_remaining: 3 })
    await earlierPeriod(spent)
    const serviceType = await fixtures.serviceType(db)
    const slot = { start_time: `${await day(3)} 10:00:00+00`, end_time: `${await day(3)} 11:00:00+00` }
    const session = await fixtures.session(db, { service_type_id: serviceType, band_id: await fixtures.band(db), ...slot })
    const booking = await fixtures.booking(db, { customer_id: await fixtures.customer(db), session_id: session, party_size: 1, ...slot })
    const addon = await insert(db, 'addons', { name: 'Towel', base_price: '3.00' })
    await insert(db, 'addon_order_lines', { booking_id: booking, addon_id: addon, quantity: 1, price_at_purchase: '0', sku_at_purchase: 'towel', redemption_source: 'membership_credit', redeemed_membership_id: spent })
    const rows = async () => ({
      memberships: await pg.admin.unsafe('SELECT id, addon_credits_remaining, bonus_addon_credits, is_herd, updated_at, xmin::text AS written_by FROM public.customer_memberships ORDER BY id'),
      lines: await pg.admin.unsafe('SELECT id, quantity, redeemed_membership_id, xmin::text AS written_by FROM public.addon_order_lines ORDER BY id'),
      periods: await pg.admin.unsafe('SELECT id, xmin::text AS written_by FROM public.membership_credit_periods ORDER BY id'),
    })
    const before = await rows()
    expect(before.memberships.length).toBeGreaterThan(1)
    await apply()
    expect(await rows()).toEqual(before)
    expect(await db.query('SELECT DISTINCT addon_credits_period_id FROM customer_memberships')).toEqual([{ addon_credits_period_id: null }])
    expect(await db.query('SELECT DISTINCT addon_credits_period_id, bonus_credits_used FROM addon_order_lines')).toEqual([{ addon_credits_period_id: null, bonus_credits_used: 0 }])
    const comments = await pg.admin.unsafe<{ col: string; said: string | null }[]>(
      `SELECT c.relname || '.' || a.attname AS col, col_description(c.oid, a.attnum) AS said
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relname IN ('customer_memberships', 'addon_order_lines') AND a.attname IN ('addon_credits_period_id', 'bonus_credits_used')
       ORDER BY 1`
    )
    expect(comments.map((one) => one.col)).toEqual(['addon_order_lines.addon_credits_period_id', 'addon_order_lines.bonus_credits_used', 'customer_memberships.addon_credits_period_id'])
    expect(comments.every((one) => (one.said ?? '').length > 40)).toBe(true)
  })

  it("a new period after the first sets the add-on credits to the plan's allowance (unused ones don't carry over) and names the period; the first period keeps what the purchase gave; the bonus and the Herd are untouched", async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const noAddons = await fixtures.plan(db, { sessions_included: 4 })
    // Jo (Herd): spent this month's; 2 bonus. Kim (Herd): 3 left over (staff gave 2 before 042). Sam: not in the Herd
    // yet, 1 unused. Pat: a plan with no add-on credits, 1 held. Lee: their first period is the one given now.
    const jo = await member(plan, { addon_credits_remaining: 0, bonus_addon_credits: 2, is_herd: true, herd_override: true })
    const kim = await member(plan, { addon_credits_remaining: 3, is_herd: true })
    const sam = await member(plan, { addon_credits_remaining: 1, is_herd: false })
    const pat = await member(noAddons, { addon_credits_remaining: 1, is_herd: true })
    const lee = await member(plan, { addon_credits_remaining: 5, bonus_addon_credits: 1, is_herd: false, start_date: await day(0) })
    for (const id of [jo, kim, sam, pat]) await earlierPeriod(id)

    expect(await allocate()).toBe(5)
    expect(await stateOf(jo)).toEqual({ addon_credits_remaining: 1, bonus_addon_credits: 2, addon_credits_period_id: await currentPeriod(jo), is_herd: true, herd_override: true })
    expect(await stateOf(kim)).toEqual({ addon_credits_remaining: 1, bonus_addon_credits: 0, addon_credits_period_id: await currentPeriod(kim), is_herd: true, herd_override: null })
    expect(await stateOf(sam)).toEqual({ addon_credits_remaining: 1, bonus_addon_credits: 0, addon_credits_period_id: await currentPeriod(sam), is_herd: false, herd_override: null })
    expect(await stateOf(pat)).toEqual({ addon_credits_remaining: 0, bonus_addon_credits: 0, addon_credits_period_id: await currentPeriod(pat), is_herd: true, herd_override: null })
    expect(await stateOf(lee)).toEqual({ addon_credits_remaining: 5, bonus_addon_credits: 1, addon_credits_period_id: null, is_herd: false, herd_override: null })
    expect(await currentPeriod(lee)).toBeDefined()
  })

  it('run again it gives nothing again: a credit spent after the top-up stays spent; a membership given no period (payment failed, ended) is not topped up', async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 2 })
    const jo = await member(plan, { addon_credits_remaining: 0, is_herd: true })
    const failing = await member(plan, { addon_credits_remaining: 0, is_herd: true })
    const ended = await member(plan, { addon_credits_remaining: 0, is_herd: true })
    for (const id of [jo, failing, ended]) await earlierPeriod(id)
    await pg.admin.unsafe("UPDATE public.customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [failing])
    await pg.admin.unsafe("UPDATE public.customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = $2::date WHERE id = $1", [ended, await day(-1)])

    expect(await allocate()).toBe(1)
    expect((await stateOf(jo)).addon_credits_remaining).toBe(2)
    expect(await db.query(CLAIM_ADDON_CREDITS_SQL, [1, 0, jo])).toHaveLength(1)
    expect(await allocate()).toBe(0)
    expect((await stateOf(jo)).addon_credits_remaining).toBe(1)
    for (const id of [failing, ended]) {
      expect(await currentPeriod(id)).toBeUndefined()
      expect(await stateOf(id)).toMatchObject({ addon_credits_remaining: 0, addon_credits_period_id: null })
    }
  })

  it("the renewal's webhook (membership_mark_paid) and the hourly job (run_membership_maintenance) top up as the function does", async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const renewing = await member(plan, { addon_credits_remaining: 0, is_herd: true, stripe_subscription_id: 'sub_042_renewing' })
    await earlierPeriod(renewing)
    // Their renewal failed (no period given), then the card was paid.
    await pg.admin.unsafe("UPDATE public.customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [renewing])
    expect(await db.query('SELECT public.membership_mark_paid($1::text, $2::timestamptz) AS answer', ['sub_042_renewing', new Date(Date.now() + 30 * 86_400_000).toISOString()])).toHaveLength(1)
    expect(await stateOf(renewing)).toMatchObject({ addon_credits_remaining: 1, addon_credits_period_id: await currentPeriod(renewing) })

    const hourly = await member(plan, { addon_credits_remaining: 0, is_herd: true })
    await earlierPeriod(hourly)
    await db.query('SELECT public.run_membership_maintenance()')
    expect(await stateOf(hourly)).toMatchObject({ addon_credits_remaining: 1, addon_credits_period_id: await currentPeriod(hourly) })
  })

  it("a line's credits go back where they came from: within the period both parts; after a top-up, only the bonus part (the period's own are gone, as a session credit is)", async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const jo = await member(plan, { addon_credits_remaining: 1, bonus_addon_credits: 2, is_herd: true })
    const last = await earlierPeriod(jo)
    // Last month's top-up named last month's period.
    await pg.admin.unsafe('UPDATE public.customer_memberships SET addon_credits_period_id = $2 WHERE id = $1', [jo, last])
    const claim = async () => (await db.query<{ id: string; addon_credits_period_id: string | null }>(CLAIM_ADDON_CREDITS_SQL, [1, 1, jo]))[0]
    const giveBack = async (periodId: string | null) =>
      (await db.query<{ period_back: number; bonus_back: number }>(ADDON_CREDITS_BACK_WHILE_ACTIVE_SQL, [1, 1, periodId, jo]))[0]

    // Two towels last month: the month's one, then a bonus one. Given back the same month: both parts.
    expect((await claim())?.addon_credits_period_id).toBe(last)
    expect(await stateOf(jo)).toMatchObject({ addon_credits_remaining: 0, bonus_addon_credits: 1 })
    expect(await giveBack(last)).toEqual({ period_back: 1, bonus_back: 1 })
    expect(await stateOf(jo)).toMatchObject({ addon_credits_remaining: 1, bonus_addon_credits: 2 })

    // Spent again last month; this month's period tops up; given back now: only the bonus one.
    expect((await claim())?.addon_credits_period_id).toBe(last)
    expect(await allocate()).toBe(1)
    const now = await currentPeriod(jo)
    expect(await stateOf(jo)).toMatchObject({ addon_credits_remaining: 1, bonus_addon_credits: 1, addon_credits_period_id: now })
    expect(await giveBack(last)).toEqual({ period_back: 0, bonus_back: 1 })
    expect(await stateOf(jo)).toMatchObject({ addon_credits_remaining: 1, bonus_addon_credits: 2 })
    // This month's, given back this month: both.
    expect((await claim())?.addon_credits_period_id).toBe(now)
    expect(await giveBack(now ?? null)).toEqual({ period_back: 1, bonus_back: 1 })
    expect(await stateOf(jo)).toMatchObject({ addon_credits_remaining: 1, bonus_addon_credits: 2 })
  })

  it('a claim takes the bonus only once the period\'s own are all taken; the checks refuse a bonus below zero and a line with more bonus credits than it holds', async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const jo = await member(plan, { addon_credits_remaining: 1, bonus_addon_credits: 1, is_herd: true })
    // The bonus first, with one of the period's own left: refused (no row).
    expect(await db.query(CLAIM_ADDON_CREDITS_SQL, [0, 1, jo])).toEqual([])
    expect(await db.query(CLAIM_ADDON_CREDITS_SQL, [1, 1, jo])).toHaveLength(1)
    await expect(pg.admin.unsafe('UPDATE public.customer_memberships SET bonus_addon_credits = -1 WHERE id = $1', [jo])).rejects.toThrow(/customer_memberships_bonus_addon_credits_check/)
    const serviceType = await fixtures.serviceType(db)
    const slot = { start_time: `${await day(4)} 10:00:00+00`, end_time: `${await day(4)} 11:00:00+00` }
    const session = await fixtures.session(db, { service_type_id: serviceType, band_id: await fixtures.band(db), ...slot })
    const booking = await fixtures.booking(db, { customer_id: await fixtures.customer(db), session_id: session, party_size: 1, ...slot })
    const addon = await insert(db, 'addons', { name: 'Robe', base_price: '5.00' })
    const line = { booking_id: booking, addon_id: addon, quantity: 1, price_at_purchase: '0', sku_at_purchase: 'robe', redemption_source: 'membership_credit', redeemed_membership_id: jo }
    await expect(insert(db, 'addon_order_lines', { ...line, bonus_credits_used: 2 })).rejects.toThrow(/addon_order_lines_bonus_credits_used_check/)
    await expect(insert(db, 'addon_order_lines', { ...line, bonus_credits_used: -1 })).rejects.toThrow(/addon_order_lines_bonus_credits_used_check/)
    // The Worker's own role writes and reads the three columns, with no grant of its own in the file.
    const lineId = await insert(db, 'addon_order_lines', { ...line, bonus_credits_used: 1, addon_credits_period_id: await currentPeriod(jo) ?? null })
    expect(await db.query('SELECT bonus_credits_used FROM addon_order_lines WHERE id = $1', [lineId])).toEqual([{ bonus_credits_used: 1 }])
    await db.query('UPDATE customer_memberships SET addon_credits_period_id = NULL WHERE id = $1', [jo])
    expect((await stateOf(jo)).addon_credits_period_id).toBeNull()
  })

  it("the header's own checks answer as it says: 0 each before; the three columns, no count changed and the function topping up after", async () => {
    await runDown()
    expect((await pg.admin.unsafe(checkUnder('nothing called addon_credits_period_id or bonus_credits_used yet')))[0]?.['count']).toBe('0')
    expect((await pg.admin.unsafe(checkUnder('no add-on credits ever given or taken by staff')))[0]?.['count']).toBe('0')
    expect((await pg.admin.unsafe(checkUnder('no bonus below zero')))[0]?.['count']).toBe('0')
    // W92c2a (the review's should-fix 6): a line below zero would stop the apply at the new line CHECK.
    expect((await pg.admin.unsafe(checkUnder('no add-on line with a quantity below zero')))[0]?.['count']).toBe('0')
    await apply()
    expect([...(await pg.admin.unsafe(checkUnder('the three columns:')))]).toEqual([
      { table_name: 'addon_order_lines', column_name: 'addon_credits_period_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
      { table_name: 'addon_order_lines', column_name: 'bonus_credits_used', data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      { table_name: 'customer_memberships', column_name: 'addon_credits_period_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
    ])
    expect((await pg.admin.unsafe(checkUnder('no count was changed and no line given a period by the migration')))[0]?.['count']).toBe('0')
    expect((await pg.admin.unsafe(checkUnder('the function tops up')))[0]?.['tops_up']).toBe(true)
    expect((await pg.admin.unsafe(checkUnder('the two CHECKs are on')))[0]?.['count']).toBe('2')
    // And with the Down run, they answer as before 042 again.
    await runDown()
    expect((await pg.admin.unsafe(checkUnder('the two CHECKs are on')))[0]?.['count']).toBe('0')
    await apply()
  })

  it("W92c2a (the review's should-fix 5): the rollback's data change moves each membership's bonus into its count, and its check then answers 0; the Down after it keeps the counts", async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const jo = await member(plan, { addon_credits_remaining: 1, bonus_addon_credits: 2, is_herd: true })
    const sam = await member(plan, { addon_credits_remaining: 0, bonus_addon_credits: 0, is_herd: true })
    expect(migration()).toContain('-- Rollback: the Down below, with the bonus seen to first.')
    await pg.admin.unsafe(checkUnder('its count, as a data change with Wayne'))
    expect((await pg.admin.unsafe(checkUnder('and then checks:')))[0]?.['count']).toBe('0')
    await runDown()
    const counts = await db.query<{ id: string; n: number }>('SELECT id, addon_credits_remaining AS n FROM customer_memberships WHERE id = ANY($1::uuid[]) ORDER BY addon_credits_remaining DESC', [[jo, sam]])
    expect(counts).toEqual([{ id: jo, n: 3 }, { id: sam, n: 0 }])
    await apply()
  })

  it('the Down, run as one transaction, takes 042 away and nothing else: counts already topped up stay; 042 again is the saved schema', async () => {
    const plan = await fixtures.plan(db, { sessions_included: 4, addons_included: 1 })
    const jo = await member(plan, { addon_credits_remaining: 0, is_herd: true })
    await earlierPeriod(jo)
    expect(await allocate()).toBe(1)
    const saved = await catalog()
    await runDown()
    expect(await catalog()).toEqual(as029(saved))
    expect((await db.query<{ n: number }>('SELECT addon_credits_remaining AS n FROM customer_memberships WHERE id = $1', [jo]))[0]?.n).toBe(1)
    await apply()
    expect(await catalog()).toEqual(saved)
  })
})
