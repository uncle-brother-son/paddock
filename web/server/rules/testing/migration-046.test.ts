import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { DOWN_046, DOWN_046_STATEMENTS, SQL_046 } from './migration-046'
import { DOWN_047 } from './migration-047'
import { DOWN_049 } from './migration-049'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { seed } from './replay/scenarios'

// Brief W92lmn (WQ247; the W92 account plan's W92m and W92n): migration 046 lets the email outbox hold the three kinds a
// customer's own change to a booking owes (`booking_moved`, `guest_booking_moved`, `booking_confirmed`), widening
// email_outbox_kind_check from 045's twelve kinds to fifteen. Written but NOT applied to live; the lead applies it before
// the W92lmn Worker is pushed. The saved schema (live-catalog.json, live-schema.sql) carries it already, as it carried 038
// to 045. This file holds the two to each other on real Postgres (the saved schema with 046's Down run differs only in
// the check, which is 045's again; 046 applied again is the saved schema) and holds what 046 is: no row written, the
// Worker's fifteen kinds and no other, the header's own checks, and a Down that refuses while any row of the three is
// there. What the Worker writes with them, and what it does while the check doesn't name them, is held where each rule is
// (server/rules/customer/booking-changes-move.test.ts and booking-changes-settle.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const CHECK = 'email_outbox_kind_check'
/** 040's six, 044's five and 045's one. */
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
] as const
const NEW_KINDS = ['booking_moved', 'guest_booking_moved', 'booking_confirmed'] as const
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
/** The check as Postgres gives it back (pg_get_constraintdef): 045's, and 046's. */
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, ...NEW_KINDS])

/** The file's own statements: every line that isn't a comment or empty. */
const statements = (): string[] => SQL_046.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_046.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 046.`)
  return sql.replace(/^-- {9}/, '')
}

interface Catalog {
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  [key: string]: unknown
}

describe('migration 046 (brief W92lmn): the email outbox holds the emails of a booking its own customer moves or pays for', () => {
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
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_046)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_046)))
  /** A row as the Worker's own role writes one: a key, its kind, and the address. */
  const write = (kind: string, key = `${kind}:${crypto.randomUUID()}`) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [key, kind])
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // W92o: the saved schema carries 047 too, which adds three kinds to 046's check, and more besides
    // (migration-047.test.ts holds that). Taken out first, so this file holds 046 as it was applied: the fifteen kinds.
    // W92p: and 049's four (and its table) before those (migration-049.test.ts).
    await pg.admin.begin((tx) => tx.unsafe(DOWN_049))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_047))
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 046 in, no email. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    if (!carries(await catalog())) await apply()
  })

  it('the file says it is not applied by W92lmn and must be applied as one transaction, and is: a lock time limit, the check dropped and made again with the three kinds after the twelve, nothing else; its Down only after the Worker is back on one from before W92lmn, as one transaction, refusing while a row of the three is there', () => {
    expect(SQL_046).toContain("-- NOT APPLIED by W92lmn. The lead applies it, with Wayne's yes, BEFORE the W92lmn Worker is pushed")
    expect(SQL_046).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${[...OLD_KINDS, ...NEW_KINDS].map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
    expect(SQL_046).not.toMatch(/^\s*(GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/m)
    expect(SQL_046).toContain('-- Down (only after the Worker is back on one from before W92lmn, which writes none of the three kinds). RUN IT AS ONE')
    expect(DOWN_046_STATEMENTS).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})) THEN RAISE EXCEPTION 'A booking change email is in the outbox: the old check would refuse it'; END IF; END $$;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
  })

  it("the saved schema carries 046, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue differs only in the check, which is 045's; applied again it is the saved schema, to the last character", async () => {
    // W92o: the Worker's list has 047's three after these; the first fifteen are 046's.
    expect(EMAIL_KINDS.slice(0, 15)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const saved = await catalog()
    expect(checkOf(saved)).toEqual({ table: 'email_outbox', name: CHECK, type: 'c', definition: NEW_DEFINITION })
    await runDown()
    expect(await catalog()).toEqual(withCheck(saved, OLD_DEFINITION))
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over the emails there are it writes no row, and every row of the twelve kinds stays as it is', async () => {
    await runDown()
    for (const kind of OLD_KINDS) await write(kind)
    await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'resend-1' WHERE kind = 'order_confirmation'")
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, provider_id, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key'))
    const before = await rows()
    expect(before).toHaveLength(OLD_KINDS.length)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's own role writes a row of each of the fifteen kinds and of no other kind; without 046 the three are refused, and the twelve still go in", async () => {
    for (const kind of [...OLD_KINDS, ...NEW_KINDS]) await write(kind)
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox'))[0]?.n).toBe(OLD_KINDS.length + NEW_KINDS.length)
    for (const other of ['newsletter', 'event_booking_moved', 'booking_paid']) await expect(write(other)).rejects.toThrow(new RegExp(CHECK))
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})`)
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(CHECK))
    await write('email_changed_notice')
  })

  it("the header's own SQL runs: the check first answers 045's twelve kinds and no other row before it is applied; after it, the fifteen; the standing count of the three kinds' emails owed and due, and given up", async () => {
    await runDown()
    expect(await first(checkUnder('the check allows the twelve kinds, and no row holds any other'))).toEqual([OLD_DEFINITION, '0'])
    expect(SQL_046).toContain(`--     -> ${OLD_DEFINITION}, 0`)
    await apply()
    expect(await first(checkUnder('the check allows the fifteen kinds'))).toEqual([NEW_DEFINITION])
    expect(SQL_046).toContain(`--     -> ${NEW_DEFINITION}`)
    const standing = checkUnder('standing, once `website_flows` is on')
    expect((await first(standing)).map(String)).toEqual(['0', '0'])
    expect(SQL_046).toContain('--     -> 0, 0')
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:owed`)
      await write(kind, `${kind}:given-up`)
      await write(kind, `${kind}:sent`)
    }
    await write('order_confirmation', 'order_confirmation:not-counted')
    await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key LIKE '%:given-up'")
    await db.query("UPDATE email_outbox SET sent_at = now() WHERE key LIKE '%:sent'")
    expect((await first(standing)).map(String)).toEqual(['3', '3'])
  })

  it('the Down, run as one transaction, refuses with nothing changed while a row of any of the three is there, owed or ended; with none it puts back the twelve-kind check and nothing else', async () => {
    const withIt = await catalog()
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:sent`)
      await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [`${kind}:sent`])
      await expect(runDown()).rejects.toThrow(/A booking change email is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${kind}:sent'`)
    }
    await write('booking_moved', 'booking_moved:owed')
    await expect(runDown()).rejects.toThrow(/A booking change email is in the outbox/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe("DELETE FROM public.email_outbox WHERE key = 'booking_moved:owed'")
    await write('email_changed_notice', 'email_changed_notice:kept')
    await runDown()
    expect(await catalog()).toEqual(withCheck(withIt, OLD_DEFINITION))
    expect(await db.query<{ key: string }>('SELECT key FROM email_outbox')).toEqual([{ key: 'email_changed_notice:kept' }])
  })
})
