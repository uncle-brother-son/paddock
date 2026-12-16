import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures } from '@/server/rules/testing/database'
import { FakeKlaviyo, FAKE_KEY } from '@/server/rules/testing/fake-klaviyo'
import { deferred } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { removeFromKlaviyo } from './closed'
import { signUpToNewsletter } from './newsletter'
import { runKlaviyo } from './run'

// Brief W106 (part 3) on real Postgres 17.6, through the Worker's own driver, which reads and writes lists of addresses,
// dates and true or false its own way: two 5-minute runs at once, sign-ups for one address sent together, and one whole pass
// of each thing the run does.

const fake = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/server/klaviyo/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/klaviyo/client')>()
  return { ...real, klaviyoClient: (options: Parameters<typeof real.klaviyoClient>[0]) => (options.fetch ? real.klaviyoClient(options) : fake.client) }
})
vi.setConfig({ testTimeout: 60_000 })

let pg: RealPostgres
let first: Db
let second: Db
let klaviyo: FakeKlaviyo
beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await pg.stop()
})
beforeEach(async () => {
  vi.stubEnv('KLAVIYO_PRIVATE_KEY', FAKE_KEY)
  klaviyo = new FakeKlaviyo()
  fake.client = klaviyo.client
  await pg.admin.unsafe("DELETE FROM klaviyo_outbox; DELETE FROM klaviyo_people; DELETE FROM klaviyo_settings; DELETE FROM customers; INSERT INTO klaviyo_settings (id, unsubscribes_read_to) VALUES (true, now() - interval '1 day')")
})

const run = (db: Db) => runKlaviyo(db, { client: klaviyo.client, requestId: 'r' })
const made = (call: string) => klaviyo.calls.filter((one) => one === `POST ${call}`).length

describe('two at once', () => {
  it('two runs together tell Klaviyo of each customer and each sign-up once between them', async () => {
    for (let n = 0; n < 12; n += 1) await fixtures.customer(first, { email: `p${n}@paddockguests.co.uk`, marketing_consent: true })
    await first.query("INSERT INTO klaviyo_outbox (key, kind, emails) SELECT 'newsletter:' || n, 'newsletter', ARRAY['n' || n || '@paddockguests.co.uk'] FROM generate_series(1, 12) AS n")
    const [a, b] = await Promise.all([run(first), run(second)])
    if (!a.ran || !b.ran) throw new Error('A run did nothing.')
    expect([a.told + b.told, a.sent + b.sent, a.failed, b.failed]).toEqual([12, 12, [], []])
    expect(made('profile-subscription-bulk-create-jobs')).toBe(24)
    expect(klaviyo.profiles.size).toBe(24)
  })

  it('a run that found a customer just before another took them leaves them to it', async () => {
    await fixtures.customer(first, { email: 'bea@paddockguests.co.uk', marketing_consent: true })
    const asked = deferred()
    const answered = deferred()
    const slow = {
      ...klaviyo.client,
      subscribe: async (email: string, source: string) => {
        asked.resolve()
        await answered.promise
        return klaviyo.client.subscribe(email, source)
      },
    }
    let other: ReturnType<typeof runKlaviyo> | null = null
    /** The second connection, held up once between finding Bea and taking her: the other run takes her meanwhile, and is still asking Klaviyo. */
    const late: Db = new Proxy(second, {
      get(db, name) {
        const value: unknown = Reflect.get(db, name, db)
        if (typeof value !== 'function') return value
        if (name !== 'query') return value.bind(db) as unknown
        return async (sql: string, params?: never) => {
          const rows = await db.query(sql, params)
          if (other === null && sql.includes('FROM wanted')) {
            other = runKlaviyo(first, { client: slow, requestId: 'r' })
            await asked.promise
          }
          return rows
        }
      },
    })
    expect(await run(late)).toMatchObject({ told: 0, failed: [] })
    answered.resolve()
    expect(await other).toMatchObject({ told: 1, failed: [] })
    expect(made('profile-subscription-bulk-create-jobs')).toBe(1)
  })

  it('eight sign-ups for one address at once: five are kept and sent, three refused', async () => {
    const presses = await Promise.allSettled(Array.from({ length: 8 }, (_, n) => signUpToNewsletter(n % 2 ? first : second, 'bea@paddockguests.co.uk')))
    expect(presses.filter((one) => one.status === 'fulfilled')).toHaveLength(5)
    expect(made('profile-subscription-bulk-create-jobs')).toBe(5)
  })
})

describe('a sign-up confirmed in Klaviyo (W107, item 3)', () => {
  const lines = (id: string) => first.query('SELECT details FROM audit_log WHERE entity_id = $1', [id])

  it('two runs at once tick each customer once between them, with one line each', async () => {
    const ids: string[] = []
    for (let n = 0; n < 8; n += 1) {
      ids.push(await fixtures.customer(first, { email: `P${n}@paddockguests.co.uk`, marketing_consent: false }))
      klaviyo.confirm(`p${n}@paddockguests.co.uk`, new Date(Date.now() - 60_000).toISOString())
    }
    const [a, b] = await Promise.all([run(first), run(second)])
    if (!a.ran || !b.ran) throw new Error('A run did nothing.')
    expect([a.confirmed + b.confirmed, a.failed, b.failed]).toEqual([8, [], []])
    for (const id of ids) expect(await lines(id)).toEqual([{ details: { channel: 'klaviyo', how: 'confirmed', marketingConsent: true } }])
    expect(await first.query('SELECT count(*)::int AS on FROM customers WHERE marketing_consent')).toEqual([{ on: 8 }])
    expect(await run(first)).toMatchObject({ confirmed: 0, told: 0 })
  })

  it('an account closing as the run finds it is left closed, and nothing is written down of it again', async () => {
    const bea = await fixtures.customer(first, { email: 'bea@paddockguests.co.uk', marketing_consent: false })
    klaviyo.confirm('bea@paddockguests.co.uk', new Date(Date.now() - 60_000).toISOString())
    const closing = deferred()
    const commit = deferred()
    const close = first.transaction(async (tx) => {
      await tx.query("UPDATE customers SET closed_at = now(), closed_email = email, email = 'closed-' || id || '@closed.invalid' WHERE id = $1", [bea])
      await removeFromKlaviyo(tx, bea, 'bea@paddockguests.co.uk')
      closing.resolve()
      await commit.promise
    })
    await closing.promise
    const other = run(second)
    await expect.poll(async () => (await pg.admin.unsafe('SELECT 1 FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0')).length, { timeout: 5_000 }).toBe(1)
    commit.resolve()
    await close
    expect(await other).toMatchObject({ confirmed: 0, failed: [] })
    expect(await first.query('SELECT marketing_consent AS news FROM customers WHERE id = $1', [bea])).toEqual([{ news: false }])
    expect(await first.query('SELECT 1 FROM klaviyo_people')).toEqual([])
    expect(await lines(bea)).toEqual([])
  })

  it('unticked in the account as the run finds it (on, then off, while it waits): the “no” stands', async () => {
    const bea = await fixtures.customer(first, { email: 'bea@paddockguests.co.uk', marketing_consent: false })
    klaviyo.confirm('bea@paddockguests.co.uk', new Date(Date.now() - 60_000).toISOString())
    const pressed = deferred()
    const commit = deferred()
    const press = first.transaction(async (tx) => {
      await tx.query('UPDATE customers SET marketing_consent = false WHERE id = $1', [bea])
      await tx.query("INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, details) VALUES ('customer', $1, 'customer.marketing_consent', 'customer', $1, $2::text::jsonb)", [bea, JSON.stringify({ channel: 'customer', marketingConsent: false })])
      pressed.resolve()
      await commit.promise
    })
    await pressed.promise
    const other = run(second)
    await expect.poll(async () => (await pg.admin.unsafe('SELECT 1 FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0')).length, { timeout: 5_000 }).toBe(1)
    commit.resolve()
    await press
    expect(await other).toMatchObject({ confirmed: 0, failed: [] })
    expect(await first.query('SELECT marketing_consent AS news FROM customers WHERE id = $1', [bea])).toEqual([{ news: false }])
  })
})

describe('an account opened (W108): its address asked about', () => {
  const LONG_AGO = () => new Date(Date.now() - 40 * 86_400_000).toISOString()

  it('two runs at once ask about each new account once between them, and tick it once', async () => {
    const ids: string[] = []
    for (let n = 0; n < 8; n += 1) {
      klaviyo.confirm(`p${n}@paddockguests.co.uk`, LONG_AGO())
      ids.push(await fixtures.customer(first, { email: `P${n}@paddockguests.co.uk`, marketing_consent: false }))
    }
    const asked: string[] = []
    const client = { ...klaviyo.client, confirmedAt: (email: string) => (asked.push(email), klaviyo.client.confirmedAt(email)) }
    const [a, b] = await Promise.all([first, second].map((db) => runKlaviyo(db, { client, requestId: 'r' })))
    if (!a?.ran || !b?.ran) throw new Error('A run did nothing.')
    expect([a.asked + b.asked, a.confirmed + b.confirmed, a.failed, b.failed]).toEqual([8, 8, [], []])
    expect([...asked].sort()).toEqual(ids.map((_, n) => `p${n}@paddockguests.co.uk`))
    for (const id of ids) expect(await first.query('SELECT details FROM audit_log WHERE entity_id = $1', [id])).toEqual([{ details: { channel: 'klaviyo', how: 'confirmed', marketingConsent: true } }])
    expect(await run(first)).toMatchObject({ asked: 0, confirmed: 0, told: 0 })
  })

  it('an account closing as the run finds it: nobody is asked, and its address isn’t written down again', async () => {
    klaviyo.confirm('bea@paddockguests.co.uk', LONG_AGO())
    const bea = await fixtures.customer(first, { email: 'bea@paddockguests.co.uk', marketing_consent: false })
    const closing = deferred()
    const commit = deferred()
    const close = first.transaction(async (tx) => {
      await tx.query("UPDATE customers SET closed_at = now(), closed_email = email, email = 'closed-' || id || '@closed.invalid' WHERE id = $1", [bea])
      await removeFromKlaviyo(tx, bea, 'bea@paddockguests.co.uk')
      closing.resolve()
      await commit.promise
    })
    await closing.promise
    const other = run(second)
    await expect.poll(async () => (await pg.admin.unsafe('SELECT 1 FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0')).length, { timeout: 5_000 }).toBe(1)
    commit.resolve()
    await close
    expect(await other).toMatchObject({ asked: 0, confirmed: 0, failed: [] })
    expect(await first.query('SELECT 1 FROM klaviyo_people')).toEqual([])
    expect(await first.query('SELECT marketing_consent AS news FROM customers WHERE id = $1', [bea])).toEqual([{ news: false }])
  })

  it('unticked while Klaviyo is being asked: the “no” stands', async () => {
    klaviyo.confirm('bea@paddockguests.co.uk', LONG_AGO())
    const bea = await fixtures.customer(first, { email: 'bea@paddockguests.co.uk', marketing_consent: false })
    const client = {
      ...klaviyo.client,
      confirmedAt: async (email: string) => {
        await first.query("INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, details) VALUES ('customer', $1, 'customer.marketing_consent', 'customer', $1, $2::text::jsonb)", [bea, JSON.stringify({ channel: 'customer', marketingConsent: false })])
        return klaviyo.client.confirmedAt(email)
      },
    }
    expect(await runKlaviyo(second, { client, requestId: 'r' })).toMatchObject({ asked: 1, confirmed: 0, failed: [] })
    expect(await first.query('SELECT marketing_consent AS news FROM customers WHERE id = $1', [bea])).toEqual([{ news: false }])
  })
})

it('consent, birthday, a new address, an unsubscribe and a close, through the Worker’s driver', async () => {
  const bea = await fixtures.customer(first, { email: 'Bea@paddockguests.co.uk', marketing_consent: true, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
  expect(await run(first)).toMatchObject({ told: 1, failed: [] })
  expect(klaviyo.profile('bea@paddockguests.co.uk')).toMatchObject({ news: 'waiting', properties: { Birthday: '1990-03-04', 'Birthday treat': true } })
  expect(await run(first)).toMatchObject({ told: 0 })
  await first.query("UPDATE customers SET email = 'bea.new@paddockguests.co.uk' WHERE id = $1", [bea])
  expect(await run(first)).toMatchObject({ told: 1, failed: [] })
  expect(klaviyo.profile('bea@paddockguests.co.uk')).toMatchObject({ news: 'off', properties: {} })
  klaviyo.leaves('bea.new@paddockguests.co.uk', new Date(Date.now() + 60_000).toISOString())
  expect(await run(first)).toMatchObject({ left: 1, told: 0, failed: [] })
  expect(await first.query('SELECT marketing_consent AS news FROM customers WHERE id = $1', [bea])).toEqual([{ news: false }])
  await first.transaction(async (tx) => {
    await tx.query("UPDATE customers SET closed_at = now(), closed_email = email, email = 'closed-' || id || '@closed.invalid', birthday_marketing_consent = false WHERE id = $1", [bea])
    await removeFromKlaviyo(tx, bea, 'bea.new@paddockguests.co.uk')
  })
  expect(await run(first)).toMatchObject({ failed: [] })
  await first.query('UPDATE klaviyo_outbox SET next_attempt_at = now()')
  expect(await run(first)).toMatchObject({ sent: 1, failed: [] })
  expect([...klaviyo.deleted].sort()).toEqual(['bea.new@paddockguests.co.uk', 'bea@paddockguests.co.uk'])
  expect(await first.query('SELECT emails FROM klaviyo_outbox')).toEqual([{ emails: [] }])
})
