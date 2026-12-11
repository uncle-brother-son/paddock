import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db, Queryable } from '@/server/db'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { claimOwedEmail } from './outbox'

// Brief W92o3 (S6): the claim that keeps an email from going out twice (outbox.ts, CLAIM_SQL), now one row at a time, with
// two senders at once on a connection each: PGlite has only the one, so it can't show this.

describe('W92o3 (S6): two senders at once', () => {
  let pg: RealPostgres
  let db: Db
  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
  }, 120_000)
  afterAll(() => pg.stop())

  it('each takes a row of its own, in order, without waiting for the other; with none left a sender is told so; none is taken twice', async () => {
    for (const [key, minutesAgo] of [['first', 2], ['second', 1]] as const) {
      await db.query("INSERT INTO email_outbox (key, kind, next_attempt_at) VALUES ($1, 'data_export', now() - make_interval(mins => $2::int))", [key, minutesAgo])
    }
    const other = pg.connect()
    const claimed = async (as: Queryable) => (await claimOwedEmail(as, { all: true }))?.key ?? null
    // The first sender's claim isn't committed yet while the other claims: its row is passed over, not waited for.
    const taken = await db.transaction(async (tx) => [await claimed(tx), await claimed(other), await claimed(other)])
    expect(taken).toEqual(['first', 'second', null])
    expect([await claimed(db), await claimed(other)]).toEqual([null, null])
    expect(await db.query('SELECT key, attempts FROM email_outbox ORDER BY key')).toEqual([
      { key: 'first', attempts: 1 },
      { key: 'second', attempts: 1 },
    ])
  }, 20_000)
})
