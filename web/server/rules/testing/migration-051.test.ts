import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { startTestDatabase } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { CRON_SQL, DOWN_051, DOWN_051_STATEMENTS, SQL_051 } from './migration-051'
import { DOWN_052 } from './migration-052'
import { DOWN_053 } from './migration-053'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W102: migration 051 makes the table the website's contact form saves its messages in, lets the email outbox hold
// their two emails (`contact_message`, `contact_message_received`: 050's twenty-four kinds to twenty-six), and clears
// messages out after 12 months, every night. Written but NOT applied to live; the lead applies it before the W102 Worker
// is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it already, as it carried 038 to 050. This
// file holds the two to each other on real Postgres, and holds what 051 is and what its clear-out deletes. The saved
// schema keeps no rights, so who may read a message is held here only, with the file applied over live's own roles and
// default rights as 050 left them. What the Worker writes is held where the rule is (server/rules/contact/messages.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND_CHECK = 'email_outbox_kind_check'
const TABLE = 'contact_messages'
const PURGE = 'purge_contact_messages'
const NEW_KINDS = ['contact_message', 'contact_message_received'] as const
const OLD_KINDS = EMAIL_KINDS.slice(0, 24)
const listOf = (kinds: readonly string[]): string => kinds.map((kind) => `'${kind}'::text`).join(', ')
const OLD_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf(OLD_KINDS)}])))`
const NEW_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf([...OLD_KINDS, ...NEW_KINDS])}])))`

/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_051.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 051.`)
  return sql.replace(/^-- {9}/, '')
}
/** What the header says a check answers: the `->` line under its SQL. */
const answerUnder = (mark: string): string => {
  const lines = SQL_051.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const answer = lines.slice(from + 1).find((line) => /^-- {5}-> /.test(line))
  if (from < 0 || !answer) throw new Error(`No answer under "${mark}" in migration 051.`)
  return answer.replace(/^-- {5}-> /, '')
}

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string; type: string; notNull: boolean }> }>
  constraints: Array<{ table: string; name: string; definition: string }>
  functions: Array<{ name: string }>
  [key: string]: unknown
}

describe("migration 051 (brief W102): the contact form's messages", () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean => from.tables.some((one) => one.name === TABLE)
  /** A catalogue as 050 left it. */
  const without051 = (from: Catalog): Catalog => ({
    ...from,
    tables: from.tables.filter((one) => one.name !== TABLE),
    constraints: from.constraints.filter((one) => one.table !== TABLE).map((one) => (one.name === KIND_CHECK ? { ...one, definition: OLD_DEFINITION } : one)),
    functions: from.functions.filter((one) => one.name !== PURGE),
  })
  /** The file as the lead applies it, and the Down as its footer says to run it: each one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_051)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_051)))
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})
  const text = async (sql: string): Promise<string> => (await first(sql)).map((value) => (value === null ? 'null' : String(value))).join(', ')
  const purge = async (): Promise<unknown> => (await first(`SELECT public.${PURGE}()`))[0]
  /** A row as the Worker's own role writes one. */
  const write = (kind: string, subjectId: string | null = null) =>
    db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient) VALUES ($1, $2, $3::uuid, 'bob@example.test')", [`${kind}:${subjectId ?? crypto.randomUUID()}`, kind, subjectId])
  /** A message as old as `age` says, with its two emails. */
  async function message(name: string, age: string): Promise<string> {
    const [row] = await db.query<{ id: string }>(
      "INSERT INTO contact_messages (name, email, subject, message, created_at) VALUES ($1, 'bob@example.test', 'other', 'Hello', now() - $2::text::interval) RETURNING id",
      [name, age]
    )
    const id = row?.id as string
    for (const kind of NEW_KINDS) await write(kind, id)
    return id
  }
  const names = async () => (await db.query<{ name: string }>('SELECT name FROM contact_messages ORDER BY name')).map((row) => row.name)

  beforeAll(async () => {
    pg = await startRealPostgres()
    // W103: 052's three kinds, the last in the check, and its function are in the saved schema too (migration-052.test.ts
    // holds that), and W104's 053 after it. Taken out first, the latest first, each by its own Down, so this file holds 051
    // as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_053))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_052))
    db = pg.connect()
    // Live's roles, and its default rights for a table postgres makes in public, as 050 left them: the Worker's role may
    // change and delete, and service_role may do anything. 051's own REVOKEs must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ${CRON_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO paddock_worker;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // How the saved schema was given 051 (as W92z2 did for 050): with W102_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W102_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W102_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 051 in, put there by the file itself (so its rights are the file's), with no message and no email. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    if (carries(await catalog())) {
      await pg.admin.unsafe(`DELETE FROM public.${TABLE}`)
      await runDown()
    }
    await apply()
  })

  it('says it is not applied, goes on as one transaction with a lock time limit, and writes no row', () => {
    expect(SQL_051).toContain("-- NOT APPLIED by W102. The lead applies it, with Wayne's yes, BEFORE the W102 Worker is pushed")
    expect(SQL_051).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_051.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body).not.toMatch(/\b(INSERT INTO|UPDATE public|TRUNCATE TABLE)\b/)
    expect(SQL_051).toContain('-- Down (only after the Worker is back on one from before W102')
    expect(DOWN_051_STATEMENTS).toHaveLength(8)
  })

  it("the saved schema carries it, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 050's; applied again it is the saved schema", async () => {
    expect(EMAIL_KINDS.slice(0, 26)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_053))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_052))
      const saved = await catalog(fresh)
      expect(saved.tables.find((one) => one.name === TABLE)?.columns.map((column) => [column.name, column.type, column.notNull])).toEqual([
        ['id', 'uuid', true],
        ['name', 'text', true],
        ['email', 'text', true],
        ['mobile', 'text', false],
        ['subject', 'text', true],
        ['order_number', 'text', false],
        ['message', 'text', true],
        ['created_at', 'timestamp with time zone', true],
      ])
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await catalog()).toEqual(without051(saved))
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
    expect(before).toHaveLength(24)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's role writes the two kinds and no other new one; without 051 they are refused", async () => {
    for (const kind of NEW_KINDS) await write(kind)
    await expect(write('newsletter')).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
  })

  it('the Worker reads and adds a message and never changes or deletes one; nobody else reads one; row level security is on', async () => {
    await message('Bob', '0 days')
    expect(await names()).toEqual(['Bob'])
    await expect(db.query("UPDATE contact_messages SET name = 'Bea'")).rejects.toThrow(/permission denied/)
    await expect(db.query('DELETE FROM contact_messages')).rejects.toThrow(/permission denied/)
    await expect(db.query('TRUNCATE contact_messages')).rejects.toThrow(/permission denied|must be owner/)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const right of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        expect(await first(`SELECT has_table_privilege('${role}', 'public.${TABLE}', '${right}') AS may`), `${role} ${right}`).toEqual([false])
      }
    }
    expect(await first(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${TABLE}'::regclass`)).toEqual([true])
  })

  it('the clear-out deletes a message more than 12 months old with its two emails, and nothing else: not one a day younger, not another email about the same id', async () => {
    const old = await message('Old', '12 months 1 day')
    const young = await message('Young', '11 months 29 days')
    await message('Today', '0 days')
    await write('order_confirmation', old)
    expect(await purge()).toBe(1)
    expect(await names()).toEqual(['Today', 'Young'])
    const left = (await db.query<{ key: string }>('SELECT key FROM email_outbox ORDER BY key')).map((row) => row.key)
    expect(left.filter((key) => key.endsWith(old))).toEqual([`order_confirmation:${old}`])
    expect(left.filter((key) => key.endsWith(young))).toEqual([`contact_message:${young}`, `contact_message_received:${young}`])
    expect(left).toHaveLength(5)
    expect(await purge()).toBe(0)
  })

  it('the clear-out is scheduled once a night at 03:35, beside the other, and only its owner may run it', async () => {
    const jobs = async () => Array.from(await pg.admin.unsafe('SELECT jobname, schedule, command FROM cron.job ORDER BY jobname')).map((row) => ({ ...row }))
    const other = { jobname: 'purge-api-idempotency', schedule: '25 3 * * *', command: 'select public.purge_api_idempotency();' }
    expect(await jobs()).toEqual([other, { jobname: 'purge-contact-messages', schedule: '35 3 * * *', command: 'select public.purge_contact_messages();' }])
    await expect(db.query('SELECT public.purge_contact_messages()')).rejects.toThrow(/permission denied for function/)
    for (const role of ['anon', 'authenticated', 'service_role']) expect(await first(`SELECT has_function_privilege('${role}', 'public.${PURGE}()', 'EXECUTE')`), role).toEqual([false])
    await runDown()
    expect(await jobs()).toEqual([other])
  })

  it("the header's own SQL answers as it says: before it is applied, after it, and the standing count", async () => {
    await runDown()
    const others = 'the check allows the twenty-four kinds'
    const before = 'the nightly clear-out this one goes beside'
    // The throwaway Postgres' own user stands for live's postgres in the job's line.
    const me = await text('SELECT CURRENT_USER')
    const asLive = (answer: string): string => answer.replaceAll(me, 'postgres')
    expect(asLive(await text(checkUnder(others)))).toBe(answerUnder(others))
    expect(asLive(await text(checkUnder(before)))).toBe(answerUnder(before))
    await apply()
    for (const mark of ['the check allows the twenty-six kinds', 'the table is there, empty', 'the clear-out runs as its caller', 'both nightly clear-outs are scheduled', 'standing: no message is older']) {
      expect(asLive(await text(checkUnder(mark))), mark).toBe(answerUnder(mark))
    }
    await message('Old', '13 months')
    await message('Today', '0 days')
    expect(await text(checkUnder('standing: no message is older'))).toBe('1, 4, 0')
  })

  it('the Down refuses with nothing changed while a message or a row of either kind is there; with none it takes all of 051 away', async () => {
    const withIt = await catalog()
    await message('Bob', '0 days')
    await expect(runDown()).rejects.toThrow(/There are contact form messages/)
    await pg.admin.unsafe(`DELETE FROM public.${TABLE}`)
    await expect(runDown()).rejects.toThrow(/A contact form email is in the outbox/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    expect(await catalog()).toEqual(without051(withIt))
  })

  it("the test databases' Worker role matches live on the table: no UPDATE, no DELETE (database.ts, WORKER_ROLE_SQL)", async () => {
    const lite = await startTestDatabase({ schema: 'live' })
    try {
      expect(
        await lite.db.query(
          "SELECT has_table_privilege('paddock_worker', 'public.contact_messages', 'INSERT') AS i, has_table_privilege('paddock_worker', 'public.contact_messages', 'UPDATE') AS u, has_table_privilege('paddock_worker', 'public.contact_messages', 'DELETE') AS d"
        )
      ).toEqual([{ i: true, u: false, d: false }])
    } finally {
      await lite.stop()
    }
  }, 120_000)
})
