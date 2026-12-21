import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { DOWN_061, SQL_061 } from './migration-061'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W149 (WQ557): migration 061, the outbox takes `membership_credits_adjusted`. Written but NOT applied to live. On real
// Postgres: the file and its Down, its own checks, and the kinds held to the Worker's.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND = 'membership_credits_adjusted'

/** The query under the header's line holding `mark`, and the answer the file gives. */
const check = (mark: string): { sql: string; expected: string } => {
  const lines = SQL_061.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const [sql, answer] = [lines[from + 1] ?? '', lines[from + 2] ?? '']
  if (from < 0 || !/^-- {9}SELECT /.test(sql) || !/^-- {5}-> /.test(answer)) throw new Error(`Nothing under "${mark}" in migration 061.`)
  return { sql: sql.slice(11), expected: answer.replace(/^-- {5}-> /, '') }
}

describe('migration 061 (brief W149): the credits updated email', () => {
  let pg: RealPostgres
  const catalog = async (from: RealPostgres = pg): Promise<unknown> => {
    const raw = (await from.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as unknown
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  }
  const run = async (sql: string): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(sql)))
  const text = async (sql: string): Promise<string> => Object.values((await pg.admin.unsafe(sql))[0] ?? {}).map(String).join(', ')
  const owe = (kind: string) => pg.admin`INSERT INTO email_outbox (key, kind, recipient) VALUES (${`${kind}:1`}, ${kind}, 'mo@example.com')`

  beforeAll(async () => {
    pg = await startRealPostgres()
  }, 120_000)
  afterAll(() => pg.stop())
  /** 061 in, put there by the file itself. */
  beforeEach(async () => {
    await pg.admin.unsafe('TRUNCATE public.email_outbox CASCADE')
    await run(DOWN_061)
    await run(SQL_061)
  })

  it('says it is not applied, and comes before the Worker; one transaction with a lock time limit; it replaces the one check and touches no row', () => {
    expect(SQL_061).toContain("-- NOT APPLIED by W149. The lead applies it, with Wayne's yes, AFTER 060 and BEFORE the W149 Worker is pushed.")
    const body = SQL_061.split('\n').filter((line) => !line.startsWith('--')).join('\n').trim()
    expect(body.startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true)
    expect(body.match(/\b(ALTER TABLE|CREATE|DROP TABLE|INSERT|UPDATE|DELETE|TRUNCATE|GRANT)\b[^;(]*/g)).toEqual([
      'ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check',
      'ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK ',
    ])
  })

  it('the saved schema carries it; its Down takes that one kind out of the check and nothing else; applied again it is the saved schema', async () => {
    const fresh = await startRealPostgres()
    try {
      const saved = await catalog(fresh)
      expect(await catalog()).toEqual(saved)
      await run(DOWN_061)
      expect(JSON.stringify(await catalog())).toBe(JSON.stringify(saved).replace(`, '${KIND}'::text`, ''))
      await run(SQL_061)
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('the kinds it leaves are the Worker’s, one for one and in order', async () => {
    const definition = await text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'email_outbox_kind_check'")
    const kinds = [...definition.matchAll(/'([a-z_]+)'::text/g)].map(([, kind]) => kind)
    expect([...kinds].sort()).toEqual([...EMAIL_KINDS].sort())
    expect(kinds.at(-1)).toBe(KIND)
  })

  it("the header's own checks answer as it says, before it is applied and after", async () => {
    const [before, after] = [check('the check is the one 056 left'), check('the outbox takes 54 kinds')]
    await run(DOWN_061)
    expect(await text(before.sql)).toBe(before.expected)
    expect(await text(after.sql)).toBe('53')
    await run(SQL_061)
    expect(await text(after.sql)).toBe(after.expected)
  })

  it('the table takes the kind once it is in, and not before; the Down refuses while one is there, and changes nothing', async () => {
    await run(DOWN_061)
    await expect(owe(KIND)).rejects.toThrow(/email_outbox_kind_check/)
    await run(SQL_061)
    await owe(KIND)
    await expect(run(DOWN_061)).rejects.toThrow(/Emails about adjusted credits are still here/)
    expect(await text(check('the outbox takes 54 kinds').sql)).toBe('54')
  })
})
