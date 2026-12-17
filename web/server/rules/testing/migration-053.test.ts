import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { fixtures } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_053, DOWN_053_STATEMENTS, SQL_053 } from './migration-053'
import { DOWN_055 } from './migration-055'
import { DOWN_056 } from './migration-056'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W104: migration 053 lets the email outbox hold W104's eighteen kinds (052's twenty-nine to forty-seven), makes the
// one-row email_settings table, and ends the "joined the Herd" email for whoever is in the Herd already. Written but NOT
// applied to live; the lead applies it, after 052, before the W104 Worker is pushed. The saved schema (live-catalog.json,
// live-schema.sql) carries it already, as it carried 038 to 052. This file holds the two to each other on real Postgres,
// and holds the rights, which the saved schema doesn't keep. What the Worker writes is held in server/rules/email/.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND_CHECK = 'email_outbox_kind_check'
const TABLE = 'email_settings'
const OLD_KINDS = EMAIL_KINDS.slice(0, 29)
const NEW_KINDS = [
  'membership_renewed',
  'membership_renewal_soon',
  'card_expiring',
  'payment_date_changed',
  'membership_price_changed',
  'herd_joined',
  'refund_confirmation',
  'store_credit_added',
  'order_ready',
  'order_posted',
  'pass_expiring',
  'pass_used_up',
  'gift_card_expiring',
  'gift_card_extended',
  'guest_waiver_reminder',
  'staff_daily_summary',
  'staff_alert',
  'staff_new_booking',
] as const
const listOf = (kinds: readonly string[]): string => kinds.map((kind) => `'${kind}'::text`).join(', ')
const OLD_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf(OLD_KINDS)}])))`
const NEW_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf([...OLD_KINDS, ...NEW_KINDS])}])))`

/** The line under the one holding `mark` that `shape` matches, its comment mark taken off. */
const under = (mark: string, shape: RegExp): string => {
  const lines = SQL_053.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const found = lines.slice(from + 1).find((line) => shape.test(line))
  if (from < 0 || !found) throw new Error(`Nothing under "${mark}" in migration 053.`)
  return found.replace(shape, '')
}
/** A header check's SQL, and what the header says it answers. */
const checkUnder = (mark: string): string => under(mark, /^-- {9}(?=\S)/)
const answerUnder = (mark: string): string => under(mark, /^-- {5}-> /)

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string }> }>
  constraints: Array<{ table: string; name: string; definition: string }>
  [key: string]: unknown
}

describe('migration 053 (brief W104): the rest of the emails', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean => from.tables.some((one) => one.name === TABLE)
  /** The file as the lead applies it, and the Down as its footer says to run it: each one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_053)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_053)))
  const text = async (sql: string): Promise<string> =>
    Object.values((await pg.admin.unsafe(sql))[0] ?? {})
      .map((value) => (value === null ? 'null' : String(value)))
      .join(', ')
  /** A row as the Worker's own role writes one. */
  const write = (kind: string) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [`${kind}:${crypto.randomUUID()}`, kind])
  const membership = async (inTheHerd: boolean): Promise<string> =>
    fixtures.membership(db, { customer_id: await fixtures.customer(db), plan_id: await fixtures.plan(db), billing_frequency: 'monthly', is_herd: inTheHerd })

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    // W110: 055's three kinds and W96's three (056) are the last in the check, and 055's switch is in 053's table. Taken out
    // first, the latest first, each by its own Down, so this file holds 053 as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_056))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_055))
    // Live's roles, and its default rights for a table postgres makes in public (read on 16 Dec 2026): the Worker's role may
    // change and delete, service_role may do anything. 053's own REVOKEs must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // How the saved schema was given 053 (as W103 did for 052): with W104_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W104_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W104_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 053 in, put there by the file itself (so its rights and its row are the file's), with no email and no membership. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox; DELETE FROM public.customer_memberships;')
    if (carries(await catalog())) await runDown()
    await apply()
  })

  it('says it is not applied, comes after 052, and goes on as one transaction with a lock time limit', () => {
    expect(SQL_053).toContain("-- NOT APPLIED by W104. The lead applies it, with Wayne's yes, AFTER 052 and BEFORE the W104 Worker is pushed.")
    expect(SQL_053).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_053.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/INSERT INTO public\.\w+/g)).toEqual(['INSERT INTO public.email_settings', 'INSERT INTO public.email_outbox'])
    expect(body).not.toMatch(/\b(UPDATE public|DELETE FROM|TRUNCATE TABLE|GRANT ALL)\b/)
    expect(SQL_053).toContain('-- Down (only after the Worker is back on one from before W104')
    expect(DOWN_053_STATEMENTS).toHaveLength(6)
  })

  it("the saved schema carries it, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 052's; applied again it is the saved schema", async () => {
    expect(EMAIL_KINDS.slice(0, 47)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_056))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_055))
      const saved = await catalog(fresh)
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      expect(await catalog()).toEqual(saved)
      await runDown()
      const before = await catalog()
      expect(before.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(OLD_DEFINITION)
      expect(carries(before)).toBe(false)
      expect(before.tables).toEqual(saved.tables.filter((one) => one.name !== TABLE))
      expect(before.constraints.filter((one) => one.name !== KIND_CHECK)).toEqual(saved.constraints.filter((one) => one.name !== KIND_CHECK && one.table !== TABLE))
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('applied over the emails there are, every row stays as it is', async () => {
    await runDown()
    for (const kind of OLD_KINDS) await write(kind)
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, xmin::text AS written_by FROM public.email_outbox ORDER BY key'))
    const before = await rows()
    expect(before).toHaveLength(29)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's role writes the eighteen kinds and no other new one; without 053 they are refused", async () => {
    for (const kind of NEW_KINDS) await write(kind)
    await expect(write('newsletter')).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
  })

  it("the settings are one row, which the Worker's role reads and changes and can neither add to nor delete, and nobody else sees", async () => {
    expect(await db.query<{ on: boolean; from_now: boolean }>('SELECT new_booking_emails AS on, emails_from = new_booking_emails_from AS from_now FROM email_settings')).toEqual([{ on: true, from_now: true }])
    await db.query('UPDATE email_settings SET new_booking_emails = false WHERE id = true')
    await expect(db.query('INSERT INTO email_settings (id) VALUES (true)')).rejects.toThrow(/permission denied/)
    await expect(db.query('DELETE FROM email_settings')).rejects.toThrow(/permission denied/)
    await expect(pg.admin.unsafe('INSERT INTO public.email_settings (id) VALUES (true)')).rejects.toThrow(/duplicate key/)
    await expect(pg.admin.unsafe('INSERT INTO public.email_settings (id) VALUES (false)')).rejects.toThrow(/email_settings_id_check/)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await expect(pg.admin.begin((tx) => tx.unsafe(`SET LOCAL ROLE ${role}; SELECT * FROM public.email_settings`)), role).rejects.toThrow(/permission denied/)
    }
  })

  it('whoever is in the Herd already has the email for it ended with nothing sent, and nobody else does', async () => {
    const already = await membership(true)
    await membership(false)
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    await apply()
    expect(await db.query('SELECT key, kind, subject_id, recipient, skipped_reason, sent_at FROM email_outbox')).toEqual([
      { key: `herd_joined:${already}`, kind: 'herd_joined', subject_id: already, recipient: null, skipped_reason: 'in_the_herd_already', sent_at: null },
    ])
  })

  it("the header's own SQL answers as it says: before it is applied, after it, and the standing count", async () => {
    await membership(true)
    await membership(true)
    await runDown()
    for (const mark of ['the check allows the twenty-nine kinds', 'how many memberships are in the Herd']) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    await apply()
    for (const mark of ['the check allows the forty-seven kinds', "the settings' one row", "what the Worker's role may do with it", 'nobody signed in to the website', 'each membership in the Herd has its ended row', "standing: the new kinds' emails"]) {
      expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    }
    for (const kind of NEW_KINDS) await write(kind)
    expect(await text(checkUnder("standing: the new kinds' emails"))).toBe('18, 0')
  })

  it("the Down refuses with nothing changed while a row of the eighteen is there other than 053's own; with none it takes all of 053 away", async () => {
    await membership(true)
    await runDown()
    await apply()
    const withIt = await catalog()
    for (const kind of NEW_KINDS) {
      await write(kind)
      await expect(runDown(), kind).rejects.toThrow(/One of W104's emails is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      await pg.admin.unsafe("DELETE FROM public.email_outbox WHERE skipped_reason IS NULL")
    }
    await runDown()
    expect(carries(await catalog())).toBe(false)
    expect(await db.query('SELECT count(*)::int AS n FROM email_outbox')).toEqual([{ n: 0 }])
  })
})
