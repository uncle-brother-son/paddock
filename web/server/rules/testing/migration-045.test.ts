import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { DOWN_045, DOWN_045_STATEMENTS, SQL_045 } from './migration-045'
import { DOWN_046 } from './migration-046'
import { DOWN_047 } from './migration-047'
import { DOWN_049 } from './migration-049'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { seed } from './replay/scenarios'

// Brief W92j (the W92 account plan 5.2 "W92j"; Q-A6 / WQ238): migration 045 lets the email outbox hold the notice a
// changed email owes the old address (`email_changed_notice`), widening email_outbox_kind_check from 044's eleven kinds
// to twelve. Written but not applied by W92j; the lead applied it before the W92j Worker was pushed. The saved schema
// (live-catalog.json, live-schema.sql) carries it already, as it carried 038 to 044. This file holds the two to each
// other on real Postgres (the saved schema with 045's Down run differs only in the check, which is 044's again; 045
// applied again is the saved schema) and holds what 045 is: no row written, the Worker's twelve kinds and no other, the
// header's own checks, and a Down that refuses while any row of the kind is there. What the Worker writes with it, and
// what it does while the check doesn't name the kind, is held where the rule is (server/rules/customer/email-change.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const CHECK = 'email_outbox_kind_check'
/** 040's six and 044's five. */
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
] as const
const NEW_KIND = 'email_changed_notice'
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
/** The check as Postgres gives it back (pg_get_constraintdef): 044's, and 045's. */
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, NEW_KIND])

/** The file's own statements: every line that isn't a comment or empty. */
const statements = (): string[] => SQL_045.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_045.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 045.`)
  return sql.replace(/^-- {9}/, '')
}

interface Catalog {
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  [key: string]: unknown
}

describe('migration 045 (brief W92j): the email outbox holds the notice a changed email owes the old address', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const checkOf = (from: Catalog) => from.constraints.find((one) => one.name === CHECK)
  const carries = (from: Catalog): boolean => checkOf(from)?.definition === NEW_DEFINITION
  /** The catalogue with the check as `definition` says, everything else as it is. */
  const withCheck = (from: Catalog, definition: string): Catalog => ({ ...from, constraints: from.constraints.map((one) => (one.name === CHECK ? { ...one, definition } : one)) })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_045)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_045)))
  /** A row as the Worker's own role writes one: a key, its kind, and the address. */
  const write = (kind: string, key = `${kind}:${crypto.randomUUID()}`) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [key, kind])
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // W92lmn: the saved schema carries 046 too, which adds three kinds to 045's check (migration-046.test.ts holds that).
    // Taken out first, by its own Down, so this file holds 045 as it was applied: the twelve kinds. W92o: and 047's
    // three before those. W92p: and 049's four (and its table) before those.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_049))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_047))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_046))
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 045 in, no email, no change of email recorded. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await pg.admin.unsafe("DELETE FROM public.audit_log WHERE action = 'customer.email_changed'")
    if (!carries(await catalog())) await apply()
  })

  it('the file says it is not applied by W92j and must be applied as one transaction, and is: a lock time limit, the check dropped and made again with the one kind after the eleven, nothing else; its Down only after the Worker is back on one from before W92j, as one transaction, refusing while a row of the kind is there', () => {
    expect(SQL_045).toContain("-- NOT APPLIED by W92j. The lead applies it, with Wayne's yes, BEFORE the W92j Worker is pushed")
    expect(SQL_045).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${[...OLD_KINDS, NEW_KIND].map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
    expect(SQL_045).not.toMatch(/^\s*(GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/m)
    expect(SQL_045).toContain('-- Down (only after the Worker is back on one from before W92j, which writes no row of the kind). RUN IT AS ONE')
    expect(DOWN_045_STATEMENTS).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind = '${NEW_KIND}') THEN RAISE EXCEPTION 'An email-changed notice is in the outbox: the old check would refuse it'; END IF; END $$;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
  })

  it("the saved schema carries 045, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue differs only in the check, which is 044's; applied again it is the saved schema, to the last character", async () => {
    // W92lmn: the Worker's list has 046's after these; the first twelve are 045's.
    expect(EMAIL_KINDS.slice(0, 12)).toEqual([...OLD_KINDS, NEW_KIND])
    const saved = await catalog()
    expect(checkOf(saved)).toEqual({ table: 'email_outbox', name: CHECK, type: 'c', definition: NEW_DEFINITION })
    await runDown()
    expect(await catalog()).toEqual(withCheck(saved, OLD_DEFINITION))
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over the emails there are it writes no row, and every row of the eleven kinds stays as it is', async () => {
    await runDown()
    for (const kind of OLD_KINDS) await write(kind)
    await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'resend-1' WHERE kind = 'order_confirmation'")
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, provider_id, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key'))
    const before = await rows()
    expect(before).toHaveLength(OLD_KINDS.length)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's own role writes a row of each of the twelve kinds and of no other kind; without 045 the new kind is refused, and the eleven still go in", async () => {
    for (const kind of [...OLD_KINDS, NEW_KIND]) await write(kind)
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox'))[0]?.n).toBe(OLD_KINDS.length + 1)
    await expect(write('newsletter')).rejects.toThrow(new RegExp(CHECK))
    await expect(write('email_changed')).rejects.toThrow(new RegExp(CHECK))
    await expect(write('email_change_code')).rejects.toThrow(new RegExp(CHECK))
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE kind = '${NEW_KIND}'`)
    await runDown()
    await expect(write(NEW_KIND)).rejects.toThrow(new RegExp(CHECK))
    await write('membership_cancel_undone')
  })

  it("the header's own SQL runs: the check first answers 044's eleven kinds and no other row before it is applied; after it, the twelve; the standing count of the notices owed and due, those given up, and the changes whose old address was never told", async () => {
    await runDown()
    expect(await first(checkUnder('the check allows the eleven kinds, and no row holds any other'))).toEqual([OLD_DEFINITION, '0'])
    expect(SQL_045).toContain(`--     -> ${OLD_DEFINITION}, 0`)
    await apply()
    expect(await first(checkUnder('the check allows the twelve kinds'))).toEqual([NEW_DEFINITION])
    expect(SQL_045).toContain(`--     -> ${NEW_DEFINITION}`)
    const standing = checkUnder('standing, once `customer_email` is on')
    expect((await first(standing)).map(String)).toEqual(['0', '0', '0'])
    expect(SQL_045).toContain('--     -> 0, 0, 0')
    await write(NEW_KIND, `${NEW_KIND}:owed`)
    await write(NEW_KIND, `${NEW_KIND}:given-up`)
    await write(NEW_KIND, `${NEW_KIND}:sent`)
    await write('order_confirmation', 'order_confirmation:not-counted')
    await db.query('UPDATE email_outbox SET given_up_at = now() WHERE key = $1', [`${NEW_KIND}:given-up`])
    await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [`${NEW_KIND}:sent`])
    expect((await first(standing)).map(String)).toEqual(['1', '1', '0'])
    // A change made while the check didn't name the kind: its audit row says so (customer/email-change.ts).
    const customer = crypto.randomUUID()
    await pg.admin.unsafe(
      `INSERT INTO public.audit_log (actor_type, actor_id, action, entity_type, entity_id, details) VALUES
         ('customer', '${customer}', 'customer.email_changed', 'customer', '${customer}', '{"notice": "kind_not_live"}'::jsonb),
         ('customer', '${customer}', 'customer.email_changed', 'customer', '${customer}', '{"notice": "queued"}'::jsonb)`
    )
    expect((await first(standing)).map(String)).toEqual(['1', '1', '1'])
  })

  it('the Down, run as one transaction, refuses with nothing changed while a row of the kind is there, owed or ended; with none it puts back the eleven-kind check and nothing else', async () => {
    await write(NEW_KIND, `${NEW_KIND}:sent`)
    await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [`${NEW_KIND}:sent`])
    const withIt = await catalog()
    await expect(runDown()).rejects.toThrow(/An email-changed notice is in the outbox/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${NEW_KIND}:sent'`)
    await write(NEW_KIND, `${NEW_KIND}:owed`)
    await expect(runDown()).rejects.toThrow(/An email-changed notice is in the outbox/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${NEW_KIND}:owed'`)
    await write('membership_cancel_scheduled', 'membership_cancel_scheduled:kept')
    await runDown()
    expect(await catalog()).toEqual(withCheck(withIt, OLD_DEFINITION))
    expect((await db.query<{ key: string }>('SELECT key FROM email_outbox'))).toEqual([{ key: 'membership_cancel_scheduled:kept' }])
  })
})
