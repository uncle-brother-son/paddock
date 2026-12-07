import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { DOWN_044, DOWN_044_STATEMENTS, SQL_044 } from './migration-044'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { seed } from './replay/scenarios'

// Brief W92f (the W92 account plan 5.2 "W92f"): migration 044 lets the email outbox hold the three kinds a customer's
// own cancel online owes (`booking_cancelled`, `event_booking_cancelled`, `guest_booking_cancelled`), widening
// email_outbox_kind_check. Written but NOT applied to live; the lead applies it before `customer_cancels` is turned on
// (simplest, before the W92f Worker is pushed). The saved schema (live-catalog.json, live-schema.sql) carries it
// already, as it carried 038 to 043. This file holds the two to each other on real Postgres (the saved schema with
// 044's Down run differs only in the check, which is 040's again; 044 applied again is the saved schema) and holds
// what 044 is: no row written, the Worker's nine kinds and no other, the header's own checks, and a Down that refuses
// while any row of the three is there. What the Worker writes with them is held where each rule is
// (server/rules/customer/cancel-emails.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const CHECK = 'email_outbox_kind_check'
const OLD_KINDS = ['order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order'] as const
const NEW_KINDS = ['booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled'] as const
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
/** The check as Postgres gives it back (pg_get_constraintdef): 040's, and 044's. */
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, ...NEW_KINDS])

/** The file's own statements: every line that isn't a comment or empty. */
const statements = (): string[] => SQL_044.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.trim() !== '')
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_044.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 044.`)
  return sql.replace(/^-- {9}/, '')
}

interface Catalog {
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  [key: string]: unknown
}

describe("migration 044 (brief W92f): the email outbox holds a customer's cancel emails", () => {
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
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_044)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_044)))
  /** A row as the Worker's own role writes one (outbox.ts): a key, its kind, and the address. */
  const write = (kind: string, key = `${kind}:${crypto.randomUUID()}`) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [key, kind])
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // How the saved schema was given 044 (as W92d did for 043): with W92F_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92F_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92F_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** The saved schema's own state before each test: 044 in, no email. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    if (!carries(await catalog())) await apply()
  })

  it('the file says it is not applied by W92f and must be applied as one transaction, and is: a lock time limit, the check dropped and made again with the three kinds after the six, nothing else; its Down only after the Worker is back on one from before W92f, as one transaction, refusing while a row of the three is there', () => {
    expect(SQL_044).toContain("-- NOT APPLIED by W92f. The lead applies it, with Wayne's yes, BEFORE ORDER_SWITCH names `customer_cancels`")
    expect(SQL_044).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements()).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${[...OLD_KINDS, ...NEW_KINDS].map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
    expect(SQL_044).not.toMatch(/^\s*(GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/m)
    expect(SQL_044).toContain('-- Down (only after the Worker is back on one from before W92f, which writes none of the three kinds). RUN IT AS ONE')
    expect(DOWN_044_STATEMENTS).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})) THEN RAISE EXCEPTION 'A cancel email is in the outbox: the old check would refuse it'; END IF; END $$;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${CHECK} CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
  })

  it("the saved schema carries 044, and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue differs only in the check, which is 040's; applied again it is the saved schema, to the last character", async () => {
    expect([...EMAIL_KINDS]).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const saved = await catalog()
    expect(checkOf(saved)).toEqual({ table: 'email_outbox', name: CHECK, type: 'c', definition: NEW_DEFINITION })
    await runDown()
    expect(await catalog()).toEqual(withCheck(saved, OLD_DEFINITION))
    await apply()
    expect(await catalog()).toEqual(saved)
  })

  it('applied over the emails there are it writes no row, and every row of the six kinds stays as it is', async () => {
    await runDown()
    for (const kind of OLD_KINDS) await write(kind)
    await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'resend-1' WHERE kind = 'order_confirmation'")
    const rows = async () => Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, provider_id, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key'))
    const before = await rows()
    expect(before).toHaveLength(OLD_KINDS.length)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it("the Worker's own role writes a row of each of the nine kinds and of no other kind; without 044 the three new kinds are refused", async () => {
    for (const kind of [...OLD_KINDS, ...NEW_KINDS]) await write(kind)
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox'))[0]?.n).toBe(OLD_KINDS.length + NEW_KINDS.length)
    await expect(write('newsletter')).rejects.toThrow(new RegExp(CHECK))
    await expect(write('booking_moved')).rejects.toThrow(new RegExp(CHECK))
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})`)
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(CHECK))
    await write('guest_waiver')
  })

  it("the header's own SQL runs: the check first answers 040's six kinds and no other row before it is applied; after it, the nine; the standing count of cancel emails owed and given up", async () => {
    await runDown()
    expect(await first(checkUnder('the check allows the six kinds, and no row holds any other'))).toEqual([OLD_DEFINITION, '0'])
    expect(SQL_044).toContain(`--     -> ${OLD_DEFINITION}, 0`)
    await apply()
    expect(await first(checkUnder('the check allows the nine kinds'))).toEqual([NEW_DEFINITION])
    expect(SQL_044).toContain(`--     -> ${NEW_DEFINITION}`)
    const standing = checkUnder('standing, once `customer_cancels` is on')
    expect((await first(standing)).map(String)).toEqual(['0', '0'])
    await write('booking_cancelled', 'booking_cancelled:owed')
    await write('guest_booking_cancelled', 'guest_booking_cancelled:given-up')
    await write('order_confirmation', 'order_confirmation:not-counted')
    await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key = 'guest_booking_cancelled:given-up'")
    expect((await first(standing)).map(String)).toEqual(['1', '1'])
  })

  it('the Down, run as one transaction, refuses with nothing changed while a row of the three kinds is there, owed or ended; with none it puts back the six-kind check and nothing else', async () => {
    await write('event_booking_cancelled', 'event_booking_cancelled:sent')
    await db.query("UPDATE email_outbox SET sent_at = now() WHERE key = 'event_booking_cancelled:sent'")
    const withIt = await catalog()
    await expect(runDown()).rejects.toThrow(/A cancel email is in the outbox/)
    expect(await catalog()).toEqual(withIt)
    await pg.admin.unsafe("DELETE FROM public.email_outbox WHERE key = 'event_booking_cancelled:sent'")
    await write('gift_card', 'gift_card:kept')
    await runDown()
    expect(await catalog()).toEqual(withCheck(withIt, OLD_DEFINITION))
    expect((await db.query<{ key: string }>('SELECT key FROM email_outbox'))).toEqual([{ key: 'gift_card:kept' }])
  })
})
