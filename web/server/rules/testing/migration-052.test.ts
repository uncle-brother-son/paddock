import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { fixtures } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { DOWN_052, DOWN_052_STATEMENTS, SQL_052 } from './migration-052'
import { DOWN_053 } from './migration-053'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W103: migration 052 lets the email outbox hold the three emails about a membership payment that failed (051's
// twenty-six kinds to twenty-nine), and gives the Worker one function that deletes the contact form messages a closed
// account sent, with their emails' rows (WQ313). Written but NOT applied to live; the lead applies it before the W103
// Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it already, as it carried 038 to 051.
// This file holds the two to each other on real Postgres, what the function deletes, and who may call it (the saved
// schema keeps no rights). When the Worker calls it is held with the close (customer/close.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND_CHECK = 'email_outbox_kind_check'
const FUNCTION = 'delete_closed_customer_contact_messages'
const NEW_KINDS = ['booking_payment_needed', 'membership_payment_failed', 'membership_ended'] as const
const OLD_KINDS = EMAIL_KINDS.slice(0, 26)
const listOf = (kinds: readonly string[]): string => kinds.map((kind) => `'${kind}'::text`).join(', ')
const OLD_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf(OLD_KINDS)}])))`
const NEW_DEFINITION = `CHECK ((kind = ANY (ARRAY[${listOf([...OLD_KINDS, ...NEW_KINDS])}])))`

/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_052.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 052.`)
  return sql.replace(/^-- {9}/, '')
}
/** What the header says a check answers: the `->` line under its SQL. */
const answerUnder = (mark: string): string => {
  const lines = SQL_052.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const answer = lines.slice(from + 1).find((line) => /^-- {5}-> /.test(line))
  if (from < 0 || !answer) throw new Error(`No answer under "${mark}" in migration 052.`)
  return answer.replace(/^-- {5}-> /, '')
}

interface Catalog {
  constraints: Array<{ table: string; name: string; definition: string }>
  functions: Array<{ name: string }>
  [key: string]: unknown
}

describe('migration 052 (brief W103): the payment emails, and a closed account’s contact messages', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (from: RealPostgres = pg): Promise<Catalog> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean => from.functions.some((one) => one.name === FUNCTION)
  /** A catalogue as 051 left it. */
  const without052 = (from: Catalog): Catalog => ({
    ...from,
    constraints: from.constraints.map((one) => (one.name === KIND_CHECK ? { ...one, definition: OLD_DEFINITION } : one)),
    functions: from.functions.filter((one) => one.name !== FUNCTION),
  })
  /** The file as the lead applies it, and the Down as its footer says to run it: each one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_052)))
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_052)))
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})
  const text = async (sql: string): Promise<string> => (await first(sql)).map((value) => (value === null ? 'null' : String(value))).join(', ')
  /** As the Worker's own role calls it. */
  const remove = async (customer: string): Promise<number | undefined> => (await db.query<{ n: number }>('SELECT public.delete_closed_customer_contact_messages($1::uuid) AS n', [customer]))[0]?.n
  /** A row as the Worker's own role writes one. */
  const write = (kind: string, subjectId: string | null = null) =>
    db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient) VALUES ($1, $2, $3::uuid, 'bob@example.test')", [`${kind}:${subjectId ?? crypto.randomUUID()}`, kind, subjectId])
  /** A message from an address, with its two emails. */
  async function message(email: string): Promise<string> {
    const [row] = await db.query<{ id: string }>("INSERT INTO contact_messages (name, email, subject, message) VALUES ('Bob', $1, 'other', 'Hello') RETURNING id", [email])
    const id = row?.id as string
    await write('contact_message', id)
    await write('contact_message_received', id)
    return id
  }
  const messages = async () => (await db.query<{ id: string }>('SELECT id FROM contact_messages')).map((row) => row.id).sort()
  const about = async (id: string) => (await db.query<{ kind: string }>('SELECT kind FROM email_outbox WHERE subject_id = $1::uuid ORDER BY kind', [id])).map((row) => row.kind)
  const closeIt = (customer: string, email: string) => db.query("UPDATE customers SET closed_at = now(), closed_email = $2::text, email = 'closed-' || id::text || '@closed.invalid' WHERE id = $1::uuid", [customer, email])

  beforeAll(async () => {
    pg = await startRealPostgres()
    // W104: 053's eighteen kinds, the last in the check, and its table are in the saved schema too (migration-053.test.ts
    // holds that). Taken out first, by its own Down, so this file holds 052 as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_053))
    db = pg.connect()
    // Live's roles, and its default rights for a function postgres makes in public (read on 16 Dec 2026), on top of
    // Postgres's own, which give every new function to everyone. 052's own REVOKE must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO paddock_worker;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // How the saved schema was given 052 (as W102 did for 051): with W103_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W103_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W103_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 052 in, put there by the file itself (so its rights are the file's), with no message and no email. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox; DELETE FROM public.contact_messages;')
    if (carries(await catalog())) await runDown()
    await apply()
  })

  it('says it is not applied, goes on as one transaction with a lock time limit, and writes no row', () => {
    expect(SQL_052).toContain("-- NOT APPLIED by W103. The lead applies it, with Wayne's yes, BEFORE the W103 Worker is pushed")
    expect(SQL_052).toContain('-- APPLY IT AS ONE TRANSACTION')
    const body = SQL_052.split('\n').filter((line) => !line.startsWith('--')).join('\n')
    expect(body.trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body).not.toMatch(/\b(INSERT INTO|UPDATE public|TRUNCATE TABLE|GRANT DELETE)\b/)
    expect(SQL_052).toContain('-- Down (only after the Worker is back on one from before W103')
    expect(DOWN_052_STATEMENTS).toHaveLength(5)
  })

  it("the saved schema carries it, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 051's; applied again it is the saved schema", async () => {
    expect(EMAIL_KINDS.slice(0, 29)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_053))
      const saved = await catalog(fresh)
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await catalog()).toEqual(without052(saved))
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
    expect(before).toHaveLength(26)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's role writes the three kinds and no other new one; without 052 they are refused", async () => {
    for (const kind of NEW_KINDS) await write(kind)
    await expect(write('newsletter')).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
  })

  it('deletes every message a closed account sent, in any capitals and with spaces round it, with their emails, and nothing else', async () => {
    const customer = await fixtures.customer(db)
    const lower = await message('bob@example.test')
    const capitals = await message('Bob@Example.TEST')
    const spaced = await message(' bob@example.test ')
    const other = await message('bobby@example.test')
    await write('order_confirmation', lower)
    await closeIt(customer, ' BOB@example.test')
    expect(await remove(customer)).toBe(3)
    expect(await messages()).toEqual([other])
    expect(await about(lower)).toEqual(['order_confirmation'])
    expect(await about(capitals)).toEqual([])
    expect(await about(spaced)).toEqual([])
    expect(await about(other)).toEqual(['contact_message', 'contact_message_received'])
    expect(await remove(customer)).toBe(0)
  })

  it('deletes nothing for an open account, whatever its email, for one already anonymised, or for no customer', async () => {
    const customer = await fixtures.customer(db)
    await db.query("UPDATE customers SET email = 'bea@example.test' WHERE id = $1::uuid", [customer])
    const id = await message('bea@example.test')
    expect(await remove(customer)).toBe(0)
    expect(await remove('00000000-0000-4000-8000-000000000000')).toBe(0)
    await closeIt(customer, 'bea@example.test')
    await db.query('UPDATE customers SET closed_email = NULL, anonymised_at = now() WHERE id = $1::uuid', [customer])
    expect(await remove(customer)).toBe(0)
    expect(await messages()).toEqual([id])
  })

  it("only the Worker's role may call it, and it still can't delete a message or an email itself", async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) expect(await first(`SELECT has_function_privilege('${role}', 'public.${FUNCTION}(uuid)', 'EXECUTE')`), role).toEqual([false])
    expect(await first(`SELECT has_function_privilege('paddock_worker', 'public.${FUNCTION}(uuid)', 'EXECUTE')`)).toEqual([true])
    await message('bob@example.test')
    await expect(db.query('DELETE FROM contact_messages')).rejects.toThrow(/permission denied/)
    await expect(db.query('DELETE FROM email_outbox')).rejects.toThrow(/permission denied/)
  })

  it("the header's own SQL answers as it says: before it is applied, after it, and the standing count", async () => {
    // The throwaway Postgres' own user stands for live's postgres.
    const me = await text('SELECT CURRENT_USER')
    const asLive = (answer: string): string => answer.replaceAll(me, 'postgres')
    await runDown()
    expect(await text(checkUnder('the check allows the twenty-six kinds, no row'))).toBe(answerUnder('the check allows the twenty-six kinds, no row'))
    await apply()
    for (const mark of ['the check allows the twenty-nine kinds', 'the function runs as postgres', "the Worker's role still has no right", "for a customer there isn't", "standing: the three kinds' emails"]) {
      expect(asLive(await text(checkUnder(mark))), mark).toBe(answerUnder(mark))
    }
    // The throwaway Postgres' own user and postgres are one role here, or two: each reads as postgres, once.
    const mayCall = [...new Set(asLive(await text(checkUnder('who may call the function'))).split(', '))].sort()
    expect(mayCall.join(', ')).toBe(answerUnder('who may call the function'))
    for (const kind of NEW_KINDS) await write(kind)
    expect(await text(checkUnder("standing: the three kinds' emails"))).toBe('3, 0')
  })

  it('the Down refuses with nothing changed while a row of the three is there; with none it takes all of 052 away', async () => {
    const withIt = await catalog()
    for (const kind of NEW_KINDS) {
      await write(kind)
      await expect(runDown(), kind).rejects.toThrow(/An email about a failed membership payment is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      await pg.admin.unsafe('DELETE FROM public.email_outbox')
    }
    await runDown()
    expect(await catalog()).toEqual(without052(withIt))
  })
})
