import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { startTestDatabase } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_049, DOWN_049_STATEMENTS, SQL_049 } from './migration-049'
import { DOWN_050 } from './migration-050'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { seed } from './replay/scenarios'

// Brief W92p (WQ259, WQ261): migration 049 lets the email outbox hold the booking reminders and an event's new time
// (`booking_reminder`, `guest_booking_reminder`, `event_moved`, `guest_event_moved`), widening email_outbox_kind_check
// from 047's eighteen kinds to twenty-two, and makes the table of addresses that asked for no reminders
// (`reminder_opt_outs`). Written but NOT applied to live; the lead applies it before the W92p Worker is pushed. The saved
// schema (live-catalog.json, live-schema.sql) carries it already, as it carried 038 to 047. This file holds the two to
// each other on real Postgres (049's Down run, the catalogue is 047's; 049 applied again is the saved schema) and holds
// what 049 is. The saved schema keeps no rights, so who may read and add an opt-out is held here only, with the file
// applied over live's own roles and default rights (as migration-047.test.ts does). What the Worker writes with it all is
// held where the rule is (server/rules/email/reminders.test.ts, event-moved-emails.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND_CHECK = 'email_outbox_kind_check'
const OPT_OUTS = 'reminder_opt_outs'
/** 040's six, 044's five, 045's one, 046's three and 047's three. */
const OLD_KINDS = [
  'order_confirmation',
  'guest_waiver',
  'guest_waiver_signed',
  'gift_card',
  'membership_welcome',
  'staff_new_order',
  'booking_cancelled',
  'event_booking_cancelled',
  'guest_booking_cancelled',
  'membership_cancel_scheduled',
  'membership_cancel_undone',
  'email_changed_notice',
  'booking_moved',
  'guest_booking_moved',
  'booking_confirmed',
  'account_close_code',
  'account_closed',
  'data_export',
] as const
const NEW_KINDS = ['booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved'] as const
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, ...NEW_KINDS])

/** The file's own statements, each as one line: the comment lines out, a statement over several lines joined. */
const statements = (): string[] => {
  const body = SQL_049.split('\n').filter((line) => !line.trimStart().startsWith('--'))
  const found: string[] = []
  let current = ''
  for (const line of body) {
    current += `${line}\n`
    if (/;\s*$/.test(line)) {
      found.push(current.replace(/\s+/g, ' ').trim())
      current = ''
    }
  }
  if (current.trim() !== '') throw new Error(`Migration 049 ends part way through a statement: ${current}`)
  return found
}
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_049.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 049.`)
  return sql.replace(/^-- {9}/, '')
}
/** What the header says a check answers: the `->` line straight under its SQL. */
const answerUnder = (mark: string): string => {
  const lines = SQL_049.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const answer = lines.slice(from + 1).find((line) => /^-- {5}-> /.test(line))
  if (from < 0 || !answer) throw new Error(`No answer under "${mark}" in migration 049.`)
  return answer.replace(/^-- {5}-> /, '')
}

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string; type: string; notNull: boolean; default: string | null }> }>
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  indexes: Array<{ name: string; definition: string }>
  [key: string]: unknown
}

describe('migration 049 (brief W92p): the booking reminders and an event\'s new time', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean => from.tables.some((one) => one.name === OPT_OUTS)
  /** A catalogue as 047 left it: the opt-out table, its checks and key out, and the eighteen kinds. */
  const without049 = (from: Catalog): Catalog => ({
    ...from,
    tables: from.tables.filter((table) => table.name !== OPT_OUTS),
    constraints: from.constraints.filter((one) => one.table !== OPT_OUTS).map((one) => (one.name === KIND_CHECK ? { ...one, definition: OLD_DEFINITION } : one)),
    indexes: from.indexes.filter((one) => !one.name.startsWith(OPT_OUTS)),
  })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_049)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_049)))
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})
  const text = async (sql: string): Promise<string> => (await first(sql)).map((value) => (value === null ? 'null' : String(value))).join(', ')
  /** A row as the Worker's own role writes one: a key, its kind, and the address. */
  const write = (kind: string, key = `${kind}:${crypto.randomUUID()}`) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [key, kind])

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // Live's roles and default rights for what postgres makes in public (as migration-047.test.ts sets them): a new table
    // is the Worker's (SELECT, INSERT, UPDATE, DELETE) and service_role's, with TRUNCATE, REFERENCES and TRIGGER for anon
    // and authenticated. 049's own REVOKEs must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT TRUNCATE, REFERENCES, TRIGGER ON TABLES TO anon, authenticated;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // W92z2: the saved schema carries 050 too, which adds two kinds after 049's and lets the Worker delete an opt-out
    // (migration-050.test.ts holds that). Taken out first, by its own Down, so this file holds 049 as it was applied: the
    // twenty-two kinds, and no DELETE. (050's Down leaves the hook's function, which 049 has nothing to do with.)
    await pg.admin.begin((tx) => tx.unsafe(DOWN_050))
    // How the saved schema was given 049 (as W92o did for 047): with W92P_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92P_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92P_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 049 in, put there by the file itself (so its rights are the file's, not the test set-up's), no email, no opt-out. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    if (carries(await catalog())) {
      await pg.admin.unsafe(`DELETE FROM public.${OPT_OUTS}`)
      await runDown()
    }
    await apply()
  })

  it('the file says it is not applied by W92p and must be applied as one transaction, and is: a lock time limit, the opt-out table and its rights, the check dropped and made again with the four kinds after the eighteen; no row written; its Down only after the Worker is back on one from before W92p, as one transaction, refusing while a row of the four or an opt-out is there', () => {
    expect(SQL_049).toContain("-- NOT APPLIED by W92p. The lead applies it, with Wayne's yes, BEFORE the W92p Worker is pushed")
    expect(SQL_049).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements().map((one) => (one.startsWith('COMMENT ') ? (one.split(' IS ')[0] as string) : one))).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `CREATE TABLE public.${OPT_OUTS} ( email text NOT NULL PRIMARY KEY, created_at timestamp with time zone DEFAULT now() NOT NULL, CONSTRAINT ${OPT_OUTS}_email_check CHECK (email = lower(btrim(email)) AND email <> '') );`,
      `ALTER TABLE public.${OPT_OUTS} ENABLE ROW LEVEL SECURITY;`,
      `COMMENT ON TABLE public.${OPT_OUTS}`,
      `REVOKE ALL ON public.${OPT_OUTS} FROM anon, authenticated, service_role;`,
      `GRANT SELECT, INSERT ON public.${OPT_OUTS} TO paddock_worker;`,
      `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.${OPT_OUTS} FROM paddock_worker;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${KIND_CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${KIND_CHECK} CHECK (kind = ANY (ARRAY[${[...OLD_KINDS, ...NEW_KINDS].map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
    expect(SQL_049.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n')).not.toMatch(/\b(INSERT INTO|UPDATE public|DELETE FROM|TRUNCATE TABLE)\b/)
    expect(SQL_049).toContain('-- Down (only after the Worker is back on one from before W92p, which writes none of the four kinds and reads no')
    expect(SQL_049).toContain('RUN IT AS ONE TRANSACTION')
    expect(DOWN_049_STATEMENTS).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})) THEN RAISE EXCEPTION 'A reminder or event time email is in the outbox: the old check would refuse it'; END IF; END $$;`,
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.${OPT_OUTS}) THEN RAISE EXCEPTION 'An address has asked for no reminders: the table is the only record of it'; END IF; END $$;`,
      `DROP TABLE public.${OPT_OUTS};`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${KIND_CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${KIND_CHECK} CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
  })

  it("the saved schema carries 049, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 047's, to the last character; applied again it is the saved schema", async () => {
    expect(EMAIL_KINDS.slice(0, 22)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      // W92z2: the saved schema as 049 left it, 050's two kinds out (as in beforeAll).
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_050))
      const raw = (await fresh.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
      const saved = typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
      expect(saved.tables.find((one) => one.name === OPT_OUTS)?.columns.map((column) => [column.name, column.type, column.notNull])).toEqual([
        ['email', 'text', true],
        ['created_at', 'timestamp with time zone', true],
      ])
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await catalog()).toEqual(without049(saved))
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('applied over the emails there are it writes no row, and every row of the eighteen kinds stays as it is', async () => {
    await runDown()
    for (const kind of OLD_KINDS) await write(kind)
    await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'resend-1' WHERE kind = 'order_confirmation'")
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, provider_id, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key'))
    const before = await rows()
    expect(before).toHaveLength(OLD_KINDS.length)
    await apply()
    expect(await rows()).toEqual(before)
    expect(await text(`SELECT count(*) FROM public.${OPT_OUTS}`)).toBe('0')
  })

  it("the Worker's own role writes a row of each of the twenty-two kinds and of no other kind; without 049 the four are refused, and the eighteen still go in", async () => {
    for (const kind of [...OLD_KINDS, ...NEW_KINDS]) await write(kind)
    for (const other of ['newsletter', 'event_reminder', 'session_reminder']) await expect(write(other)).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})`)
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
    await write('data_export')
  })

  it('the opt-out table: the Worker reads and adds an address and never changes or deletes one; nobody else reads or changes it; an address is held once, lower case and trimmed', async () => {
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test')")
    expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([{ email: 'cat@example.test' }])
    await expect(db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test')")).rejects.toThrow(/reminder_opt_outs_pkey/)
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test') ON CONFLICT (email) DO NOTHING")
    for (const bad of ['Cat@example.test', ' cat2@example.test', '']) await expect(db.query('INSERT INTO reminder_opt_outs (email) VALUES ($1)', [bad]), JSON.stringify(bad)).rejects.toThrow(/reminder_opt_outs_email_check/)
    await expect(db.query("UPDATE reminder_opt_outs SET email = 'dog@example.test'")).rejects.toThrow(/permission denied/)
    await expect(db.query('DELETE FROM reminder_opt_outs')).rejects.toThrow(/permission denied/)
    await expect(db.query('TRUNCATE reminder_opt_outs')).rejects.toThrow(/permission denied|must be owner/)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const right of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        expect(await first(`SELECT has_table_privilege('${role}', 'public.${OPT_OUTS}', '${right}') AS may`), `${role} ${right}`).toEqual([false])
      }
    }
    expect(await first(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${OPT_OUTS}'::regclass`)).toEqual([true])
  })

  it("the header's own SQL answers as it says: before it is applied, after it, and the standing count", async () => {
    await runDown()
    const before = 'the check allows the eighteen kinds, no row holds any other, and there is no opt-out table'
    expect(await text(checkUnder(before))).toBe(answerUnder(before))
    await apply()
    for (const mark of ['the check allows the twenty-two kinds', 'the opt-out table is there, empty']) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    const standing = "standing, once `booking_reminders` is on: the four kinds' emails"
    expect(await text(checkUnder(standing))).toBe(answerUnder(standing))
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:owed`)
      await write(kind, `${kind}:given-up`)
      await write(kind, `${kind}:sent`)
    }
    await write('order_confirmation', 'order_confirmation:not-counted')
    await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key LIKE '%:given-up'")
    await db.query("UPDATE email_outbox SET sent_at = now() WHERE key LIKE '%:sent'")
    expect(await text(checkUnder(standing))).toBe('4, 4')
  })

  it('the Down, run as one transaction, refuses with nothing changed while a row of any of the four is there, owed or ended, or while an address has asked for no reminders; with none it takes all of 049 away', async () => {
    const withIt = await catalog()
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:sent`)
      await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [`${kind}:sent`])
      await expect(runDown(), kind).rejects.toThrow(/A reminder or event time email is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${kind}:sent'`)
    }
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test')")
    await expect(runDown()).rejects.toThrow(/An address has asked for no reminders/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe(`DELETE FROM public.${OPT_OUTS}`)
    await write('data_export', 'data_export:kept')
    await runDown()
    expect(await catalog()).toEqual(without049(withIt))
    expect(await db.query<{ key: string }>('SELECT key FROM email_outbox')).toEqual([{ key: 'data_export:kept' }])
  })

  it("the test databases' Worker role matches live on the opt-out table, set up afresh: no UPDATE (database.ts, WORKER_ROLE_SQL; the DELETE 049 held back is 050's to give: migration-050.test.ts)", async () => {
    const lite = await startTestDatabase({ schema: 'live' })
    try {
      expect(
        await lite.db.query(
          "SELECT has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'INSERT') AS i, has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'UPDATE') AS u"
        )
      ).toEqual([{ i: true, u: false }])
    } finally {
      await lite.stop()
    }
  }, 120_000)
})
