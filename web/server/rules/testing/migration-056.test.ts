import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures, insert } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_056, SQL_056 } from './migration-056'
import { DOWN_061 } from './migration-061'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W96: migration 056, members change plan. Written but NOT applied to live; the lead applies it, after 055, before the
// W96 Worker is pushed. The saved schema carries it already, as it carried 038 to 055. This file holds the two to each other
// on real Postgres, and holds what its functions do: the credits a change leaves, and the changes the credit job applies.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')

/** The line under the one holding `mark` that `shape` matches, its comment mark taken off. */
const under = (mark: string, shape: RegExp): string => {
  const lines = SQL_056.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const found = lines.slice(from + 1).find((line) => shape.test(line))
  if (from < 0 || !found) throw new Error(`Nothing under "${mark}" in migration 056.`)
  return found.replace(shape, '')
}
const checkUnder = (mark: string): string => under(mark, /^-- {9}(?=\S)/)
const answerUnder = (mark: string): string => under(mark, /^-- {5}-> /)

interface Catalog {
  tables: Array<{ name: string }>
  [key: string]: unknown
}

describe('migration 056 (brief W96): members change plan', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const isIn = async (): Promise<boolean> => (await catalog()).tables.some((one) => one.name === 'membership_plan_changes')
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_056)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_056)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await pg.admin.unsafe(sql))[0] ?? {})
      .map((value) => (value === null ? 'null' : String(value)))
      .join(', ')
  const clear = async (): Promise<void> =>
    void (await pg.admin.unsafe('TRUNCATE public.membership_plan_changes, public.customers, public.sessions, public.service_types, public.membership_plans, public.email_outbox CASCADE'))

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // How the saved schema was given 056 (as W110 did for 055): with W96_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W96_CATALOG_OUT) {
      if (!(await isIn())) await apply()
      writeFileSync(process.env.W96_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 056 in, put there by the file itself, so its rights and its functions are the file's. */
  beforeEach(async () => {
    if (await isIn()) {
      await clear()
      await runDown()
    }
    await apply()
  })

  it('says it is not applied, comes after 055 and before the Worker, and goes on as one transaction with a lock time limit', () => {
    expect(SQL_056).toContain("-- NOT APPLIED by W96. The lead applies it, with Wayne's yes, AFTER 055 and BEFORE the W96 Worker is pushed.")
    expect(SQL_056).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_056.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/CREATE TABLE public\.\w+/g)).toEqual(['CREATE TABLE public.membership_plan_changes'])
    expect(body).not.toMatch(/\b(INSERT INTO public|UPDATE public|DELETE FROM|TRUNCATE TABLE|GRANT ALL|DROP TABLE|DROP COLUMN)\b/)
  })

  it('the saved schema carries it; its Down takes it away; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      // 061's kind of email comes after 056's: taken out of the saved schema first.
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_061))
      const saved = await catalog(fresh)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await isIn()).toBe(false)
      expect(JSON.stringify(await catalog())).not.toMatch(/plan_change|plan_adjustment|plan_allocated|addon_allocated/)
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it("the header's own SQL answers as it says, before it is applied and after", async () => {
    await runDown()
    const before = ['055 is in, and nothing of 056 is there', 'the credit job is the one 055 left']
    for (const mark of before) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    await apply()
    expect(await text(checkUnder(before[0] as string))).toBe('true, false')
    for (const mark of ['the table is empty', "what the Worker's role may do", 'nobody signed in to the website', 'a membership can have one change', 'the hourly credit job still runs']) {
      expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    }
  })

  // --- What it does

  let foal: string
  let yearling: string
  let champion: string
  let days: { today: string; ago20: string; in9: string; in10: string; yesterday: string; ago31: string }
  let member: string
  let period: string

  const one = async <T>(sql: string, values: unknown[] = []): Promise<T> => (await db.query<T>(sql, values as never[]))[0] as T
  const run = async (): Promise<number> => Number((await one<{ n: number }>('SELECT allocate_membership_credit_periods() AS n')).n)
  const row = (id = member) =>
    one<{ plan: string; billing: string; addons: number; herd: boolean }>('SELECT plan_id AS plan, billing_frequency AS billing, addon_credits_remaining AS addons, is_herd AS herd FROM customer_memberships WHERE id = $1', [id])
  const month = (id = period) => one<{ unlimited: boolean; allocated: number }>('SELECT is_unlimited AS unlimited, credits_allocated AS allocated FROM membership_credit_periods WHERE id = $1', [id])
  const left = async (id = member): Promise<number | null> => (await one<{ left: number | null } | undefined>('SELECT credits_remaining AS left FROM membership_current_credits WHERE membership_id = $1', [id]))?.left ?? null
  const change = (toPlan: string, more: Record<string, unknown> = {}) =>
    insert(db, 'membership_plan_changes', { membership_id: member, kind: 'same_price', status: 'charging', from_plan_id: foal, to_plan_id: toPlan, from_billing: 'monthly', to_billing: 'monthly', effective_date: days.today, channel: 'staff', ...more })
  /** A change now, from whichever plan the member is on. */
  const changeNow = async (toPlan: string): Promise<void> => {
    const { plan } = await row()
    const id = await change(toPlan, { from_plan_id: plan })
    await db.query('SELECT apply_membership_plan_change($1::uuid, false)', [id])
  }
  let booked = 0
  const use = async (count: number): Promise<void> => {
    const service = await fixtures.serviceType(db)
    for (let i = 0; i < count; i += 1) {
      booked += 1
      const day = `2031-${String(1 + Math.floor(booked / 28)).padStart(2, '0')}-${String(1 + (booked % 28)).padStart(2, '0')}`
      const session = await fixtures.session(db, { service_type_id: service, start_time: `${day} 10:00+00`, end_time: `${day} 11:00+00` })
      const { customer } = await one<{ customer: string }>('SELECT customer_id AS customer FROM customer_memberships WHERE id = $1', [member])
      await fixtures.booking(db, { customer_id: customer, session_id: session, start_time: `${day} 10:00+00`, end_time: `${day} 11:00+00`, redemption_source: 'membership_credit', redeemed_membership_id: member, credit_period_id: period })
    }
  }

  beforeEach(async () => {
    foal = await fixtures.plan(db, { name: 'Foal', sessions_included: 4, addons_included: 1 })
    yearling = await fixtures.plan(db, { name: 'Yearling', sessions_included: 8, addons_included: 2 })
    champion = await fixtures.plan(db, { name: 'Champion', sessions_included: 0, addons_included: 4, is_unlimited: true })
    days = await one("SELECT d::text AS today, (d - 20)::text AS ago20, (d + 9)::text AS in9, (d + 10)::text AS in10, (d - 1)::text AS yesterday, (d - 31)::text AS ago31 FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d) x")
    member = await fixtures.membership(db, { customer_id: await fixtures.customer(db), plan_id: foal, billing_frequency: 'monthly', start_date: days.ago20, next_renewal_date: days.in10, addon_credits_remaining: 1 })
    period = await insert(db, 'membership_credit_periods', { membership_id: member, period_start: days.ago20, period_end: days.in9, credits_allocated: 4, is_unlimited: false })
  })

  it('one change being charged and one waiting, for each membership; the Worker can never delete one; the Down refuses while one is open', async () => {
    await change(yearling)
    await expect(change(champion)).rejects.toThrow(/membership_plan_changes_one_charging/)
    await change(yearling, { kind: 'renewal', status: 'scheduled' })
    await expect(change(champion, { kind: 'renewal', status: 'scheduled' })).rejects.toThrow(/membership_plan_changes_one_scheduled/)
    await expect(change(foal)).rejects.toThrow(/membership_plan_changes_changes/)
    await expect(change(yearling, { status: 'done' })).rejects.toThrow(/membership_plan_changes_finished/)
    await expect(db.query('DELETE FROM membership_plan_changes')).rejects.toThrow(/permission denied/)
    await expect(runDown()).rejects.toThrow(/A change of plan is still open/)
    expect(await isIn()).toBe(true)
  })

  it('at once: the new plan’s sessions less what has been used, and back again counts the same ones (4 with 3 used, to 8: 5 left, back: 1)', async () => {
    await use(3)
    await changeNow(yearling)
    expect([await left(), await month(), await row()]).toEqual([5, { unlimited: false, allocated: 8 }, { plan: yearling, billing: 'monthly', addons: 2, herd: false }])
    expect(await one('SELECT status, sessions_before, sessions_after, addons_before, addons_after FROM membership_plan_changes')).toEqual({ status: 'done', sessions_before: 1, sessions_after: 5, addons_before: 1, addons_after: 2 })
    await changeNow(foal)
    expect([await left(), (await row()).addons]).toEqual([1, 1])
  })

  it('never below zero, and what was used on the bigger plan still counts after going down and up again', async () => {
    await changeNow(yearling)
    await use(6)
    await changeNow(foal)
    expect(await left()).toBe(0)
    await changeNow(yearling)
    expect(await left()).toBe(2)
  })

  it('a membership from Wix with 1 of its 4 sessions left there has 5 of 8 on Yearling, Unlimited on Champion, and 1 again on Foal', async () => {
    await db.query('UPDATE membership_credit_periods SET credits_allocated = 1 WHERE id = $1', [period])
    await changeNow(yearling)
    expect(await left()).toBe(5)
    await changeNow(champion)
    expect([await left(), await month()]).toEqual([null, { unlimited: true, allocated: 0 }])
    await changeNow(foal)
    expect([await left(), await month()]).toEqual([1, { unlimited: false, allocated: 1 }])
  })

  it('keeps what staff added this month, before the change or after it', async () => {
    await db.query('UPDATE membership_credit_periods SET credits_allocated = credits_allocated + 2 WHERE id = $1', [period])
    await changeNow(yearling)
    expect(await left()).toBe(10)
    await db.query('UPDATE membership_credit_periods SET credits_allocated = credits_allocated + 3 WHERE id = $1', [period])
    await changeNow(foal)
    expect(await left()).toBe(9)
  })

  it('add-on credits too: changing back and forth never gives one that has been used', async () => {
    const spend = (count: number) => db.query('UPDATE customer_memberships SET addon_credits_remaining = addon_credits_remaining - $1 WHERE id = $2', [count, member])
    await spend(1)
    await changeNow(champion)
    expect((await row()).addons).toBe(3)
    await spend(3)
    await changeNow(foal)
    expect((await row()).addons).toBe(0)
    await changeNow(champion)
    expect((await row()).addons).toBe(0)
  })

  it('with no month of credits running it changes the plan alone', async () => {
    await db.query('DELETE FROM membership_credit_periods WHERE id = $1', [period])
    await changeNow(champion)
    expect(await row()).toEqual({ plan: champion, billing: 'monthly', addons: 1, herd: false })
  })

  describe('the credit job', () => {
    /** The renewal is today: the month paid for ended yesterday. */
    const renewsToday = async (): Promise<void> => {
      await db.query('UPDATE customer_memberships SET start_date = ($1::date - interval \'1 month\')::date, next_renewal_date = $1::date WHERE id = $2', [days.today, member])
      await db.query("UPDATE membership_credit_periods SET period_start = ($1::date - interval '1 month')::date, period_end = $1::date - 1 WHERE id = $2", [days.today, period])
    }
    const schedule = (toPlan: string, more: Record<string, unknown> = {}) => change(toPlan, { kind: 'renewal', status: 'scheduled', ...more })
    const newest = () => one<{ allocated: number; unlimited: boolean }>('SELECT credits_allocated AS allocated, is_unlimited AS unlimited FROM membership_credit_periods WHERE membership_id = $1 ORDER BY period_start DESC LIMIT 1', [member])
    const state = (id: string) => one('SELECT status, end_reason FROM membership_plan_changes WHERE id = $1', [id])

    it('applies a change on its day and gives the new plan’s credits, never the old one’s; a second run does nothing', async () => {
      await renewsToday()
      const id = await schedule(yearling)
      expect(await run()).toBe(1)
      expect([await row(), await newest(), await state(id)]).toEqual([
        { plan: yearling, billing: 'monthly', addons: 2, herd: false },
        { allocated: 8, unlimited: false },
        { status: 'done', end_reason: null },
      ])
      expect(await run()).toBe(0)
      expect(await db.query("SELECT details->>'how' AS how, details->>'changeId' AS id FROM audit_log WHERE action = 'membership.plan_change'")).toEqual([{ how: 'renewal', id }])
    })

    it('leaves one whose day is tomorrow exactly as it is', async () => {
      const id = await schedule(yearling, { effective_date: (await one<{ d: string }>('SELECT ($1::date + 1)::text AS d', [days.today])).d })
      await run()
      expect([(await row()).plan, await state(id)]).toEqual([foal, { status: 'scheduled', end_reason: null }])
    })

    it('yearly: in the Herd from that day, unless staff have set it by hand', async () => {
      await renewsToday()
      await schedule(foal, { to_billing: 'yearly' })
      await run()
      expect(await row()).toMatchObject({ plan: foal, billing: 'yearly', herd: true })
      await db.query("UPDATE customer_memberships SET billing_frequency = 'monthly', is_herd = false, herd_override = false WHERE id = $1", [member])
      await schedule(foal, { to_billing: 'yearly' })
      await run()
      expect(await row()).toMatchObject({ billing: 'yearly', herd: false })
    })

    it('a payment date that has moved: the month already running is only ever raised, and the next one is the new plan’s', async () => {
      await schedule(yearling)
      await run()
      expect([(await row()).plan, await left(), (await row()).addons]).toEqual([yearling, 8, 2])
      await schedule(foal, { from_plan_id: yearling })
      await run()
      expect([(await row()).plan, await left(), (await row()).addons]).toEqual([foal, 8, 2])
    })

    it('one waiting for its first payment keeps its change until it has a subscription', async () => {
      await renewsToday()
      await db.query("UPDATE customer_memberships SET wix_order_id = 'o1', credits_from = $1::date WHERE id = $2", [days.today, member])
      const id = await schedule(yearling)
      expect(await run()).toBe(1)
      expect([(await row()).plan, await state(id), (await newest()).allocated]).toEqual([foal, { status: 'scheduled', end_reason: null }, 4])
      await db.query("UPDATE customer_memberships SET stripe_subscription_id = 'sub_1' WHERE id = $1", [member])
      await run()
      expect([(await row()).plan, await state(id), await left()]).toEqual([yearling, { status: 'done', end_reason: null }, 8])
    })

    it('a renewal that has failed still moves plan; one that ended, or ends before the day, doesn’t', async () => {
      await renewsToday()
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [member])
      const failing = await schedule(yearling)
      await run()
      expect([(await row()).plan, await state(failing)]).toEqual([yearling, { status: 'done', end_reason: null }])
      const ended = await schedule(foal, { from_plan_id: yearling })
      await db.query("UPDATE customer_memberships SET subscription_status = 'active', cancel_effective_date = $1::date WHERE id = $2", [days.yesterday, member])
      await run()
      expect([(await row()).plan, await state(ended)]).toEqual([yearling, { status: 'undone', end_reason: 'ended' }])
      const gone = await schedule(foal, { from_plan_id: yearling, effective_date: days.in10 })
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1", [member])
      await run()
      expect(await state(gone)).toEqual({ status: 'undone', end_reason: 'ended' })
    })

    it('never waits for a press: one it can’t lock gets no credits until the run that applies it, and everyone else gets theirs', async () => {
      await renewsToday()
      const id = await schedule(yearling)
      const other = await fixtures.membership(db, { customer_id: await fixtures.customer(db), plan_id: foal, billing_frequency: 'monthly', start_date: days.today })
      const held = pg.connect()
      await held.transaction(async (tx) => {
        await tx.query('SELECT id FROM customer_memberships WHERE id = $1 FOR NO KEY UPDATE', [member])
        expect(await run()).toBe(1)
        expect([await state(id), await left(), await left(other)]).toEqual([{ status: 'scheduled', end_reason: null }, null, 4])
      })
      expect(await run()).toBe(1)
      expect([await state(id), await left()]).toEqual([{ status: 'done', end_reason: null }, 8])
    })
  })
})
