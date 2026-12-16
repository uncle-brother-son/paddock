import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/v1/shop/newsletter/route'
import type { Db } from '@/server/db'
import { startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { FakeKlaviyo, FAKE_KEY } from '@/server/rules/testing/fake-klaviyo'
import { runKlaviyo } from './run'

// Brief W106 (part 3): the footer's newsletter sign-up, through POST /api/v1/shop/newsletter on the live schema: what it
// takes, what guards it, that Klaviyo is asked at once, and that Klaviyo being away loses nobody and refuses nobody.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
const limiter = vi.hoisted(() => ({ counted: [] as string[], full: false }))
vi.mock('@/server/http/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/http/rate-limit')>()),
  checkoutAllowed: async (_request: Request, what: string) => {
    limiter.counted.push(what)
    return !limiter.full
  },
}))
const fake = vi.hoisted(() => ({ client: null as unknown, keys: [] as string[] }))
vi.mock('@/server/klaviyo/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/klaviyo/client')>()
  return { ...real, klaviyoClient: (options: Parameters<typeof real.klaviyoClient>[0]) => (options.fetch ? real.klaviyoClient(options) : (fake.keys.push(options.apiKey), fake.client)) }
})

const BEA = 'bea@paddockguests.co.uk'
let database: TestDatabase
let db: Db
let klaviyo: FakeKlaviyo
let siteverify: { success: boolean; action: string; hostname: string }
let logged: string[]
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
}, 120_000)
afterAll(() => database.stop())
beforeEach(async () => {
  await database.pg.exec('RESET ROLE; DELETE FROM klaviyo_outbox; DELETE FROM klaviyo_settings; DELETE FROM api_idempotency; INSERT INTO klaviyo_settings (id) VALUES (true); SET ROLE paddock_worker;')
  klaviyo = new FakeKlaviyo()
  fake.client = klaviyo.client
  fake.keys.length = 0
  limiter.counted.length = 0
  limiter.full = false
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logged.push(String(line)))
  siteverify = { success: true, action: 'newsletter', hostname: 'localhost' }
  vi.stubEnv('TURNSTILE_SECRET_KEY', 'a-secret-for-these-tests-only')
  vi.stubEnv('KLAVIYO_PRIVATE_KEY', FAKE_KEY)
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(siteverify), { headers: { 'content-type': 'application/json' } }))
  return () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

interface Answer {
  status: number
  body: { ok: boolean; data?: unknown; error?: { code: string; message: string; details?: { reason?: string } } }
}
async function signUp(body: unknown, { key = crypto.randomUUID(), token = 'a-token' }: { key?: string; token?: string | null } = {}): Promise<Answer> {
  const response = await POST(
    new Request('https://paddock.test/api/v1/shop/newsletter', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key, ...(token === null ? {} : { 'turnstile-token': token }) },
      body: JSON.stringify(body),
    }) as never,
    { params: Promise.resolve({}) } as never
  )
  return { status: response.status, body: (await response.json()) as Answer['body'] }
}
const owed = () => db.query<Record<string, unknown>>('SELECT kind, emails, (sent_at IS NOT NULL) AS sent, skipped_reason, (given_up_at IS NOT NULL) AS given_up FROM klaviyo_outbox ORDER BY created_at')
const reasonOf = (answer: Answer) => [answer.status, answer.body.error?.details?.reason]

describe('a sign-up', () => {
  it('asks Klaviyo at once to put the address on the list; Klaviyo asks them to confirm', async () => {
    const answer = await signUp({ email: `  ${BEA} ` })
    expect(answer).toMatchObject({ status: 200, body: { ok: true, data: { signedUp: true } } })
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'waiting', source: 'Website footer' })
    expect(await owed()).toEqual([{ kind: 'newsletter', emails: [BEA], sent: true, skipped_reason: null, given_up: false }])
    expect(fake.keys).toEqual([FAKE_KEY])
  })

  it('the same press sent again (after no answer) is one sign-up', async () => {
    const key = crypto.randomUUID()
    await signUp({ email: BEA }, { key })
    expect((await signUp({ email: BEA }, { key })).body.data).toEqual({ signedUp: true })
    expect(klaviyo.calls).toHaveLength(1)
  })

  it.each(['', 'bea', 'bea@', 'bea@paddock', 'a@b.co,c@d.co', 'Bea <bea@paddockguests.co.uk>', null])('%j is refused, and nothing is written or asked', async (email) => {
    const answer = await signUp({ email })
    expect([answer.status, answer.body.error?.code]).toEqual([400, 'VALIDATION'])
    expect([await owed(), klaviyo.calls]).toEqual([[], []])
  })

  it('an address Klaviyo will never take is refused as one that isn’t an address', async () => {
    klaviyo.next = [{ status: 400, detail: 'Invalid email' }]
    const answer = await signUp({ email: BEA })
    expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual([400, 'VALIDATION', 'Enter a valid email address.'])
    expect(await owed()).toMatchObject([{ sent: false, given_up: true }])
  })

  it('a made-up address is answered as any other, and never sent', async () => {
    expect((await signUp({ email: 'test@example.com' })).status).toBe(200)
    expect(klaviyo.calls).toEqual([])
    expect(await owed()).toMatchObject([{ skipped_reason: 'made_up_address' }])
  })
})

describe('Klaviyo away', () => {
  it.each([['no answer', 'none' as const], ['failing', { status: 500 }], ['the key refused', { status: 401 }]])('%s: they are signed up all the same, and the 5-minute run sends it', async (_what, instead) => {
    klaviyo.next = [instead]
    expect((await signUp({ email: BEA })).status).toBe(200)
    expect(klaviyo.profiles.size).toBe(0)
    await db.query("UPDATE klaviyo_outbox SET next_attempt_at = now() - interval '1 second'")
    await runKlaviyo(db, { client: klaviyo.client, requestId: 'r' })
    expect(klaviyo.profile(BEA).news).toBe('waiting')
  })

  it('no key, or no table yet: refused as not open, with a log line that names nobody, and nothing is kept', async () => {
    vi.stubEnv('KLAVIYO_PRIVATE_KEY', '')
    expect(reasonOf(await signUp({ email: BEA }))).toEqual([501, 'switched_off'])
    expect(logged.filter((line) => line.includes('klaviyo'))).toEqual([JSON.stringify({ event: 'klaviyo.not_set_up', what: 'newsletter', missing: 'KLAVIYO_PRIVATE_KEY' })])
    expect(await owed()).toEqual([])
    vi.stubEnv('KLAVIYO_PRIVATE_KEY', FAKE_KEY)
    holder.db = { ...db, query: ((sql: string, params?: never[]) => (sql.includes('to_regclass') ? Promise.resolve([{ there: false }]) : db.query(sql, params))) as Db['query'], transaction: db.transaction.bind(db) } as Db
    try {
      expect(reasonOf(await signUp({ email: BEA }))).toEqual([501, 'switched_off'])
    } finally {
      holder.db = db
    }
    expect(logged.at(-1)).not.toContain(BEA)
  })
})

describe('what guards it', () => {
  it('Turnstile: no token, one refused, and one made for the contact form: 403 and nothing written', async () => {
    const refused = [await signUp({ email: BEA }, { token: null })]
    siteverify = { success: false, action: 'newsletter', hostname: 'localhost' }
    refused.push(await signUp({ email: BEA }))
    siteverify = { success: true, action: 'contact', hostname: 'localhost' }
    refused.push(await signUp({ email: BEA }))
    expect(refused.map(reasonOf)).toEqual([[403, 'security_check'], [403, 'security_check'], [403, 'security_check']])
    expect([await owed(), klaviyo.calls]).toEqual([[], []])
  })

  it('the caller’s own limit, counted as `newsletter`: 429 before Turnstile is asked', async () => {
    limiter.full = true
    expect(reasonOf(await signUp({ email: BEA }, { token: null }))).toEqual([429, 'too_many_tries'])
    expect(limiter.counted).toEqual(['newsletter'])
  })

  it('five a London day for one address, however it is typed, so nobody’s inbox can be filled; another address may still sign up', async () => {
    for (const email of [BEA, BEA.toUpperCase(), BEA, BEA, BEA]) expect((await signUp({ email })).status).toBe(200)
    const sixth = await signUp({ email: BEA })
    expect([...reasonOf(sixth), sixth.body.error?.message]).toEqual([429, 'too_many_tries', 'Too many tries with this email address today. Please try again tomorrow.'])
    expect((await signUp({ email: 'cat@paddockguests.co.uk' })).status).toBe(200)
    await db.query("UPDATE klaviyo_outbox SET created_at = created_at - interval '1 day'")
    expect((await signUp({ email: BEA })).status).toBe(200)
  })

  it('the address is kept two days for that count, then cleared', async () => {
    await signUp({ email: BEA })
    const run = () => runKlaviyo(db, { client: klaviyo.client, requestId: 'r' })
    await db.query("UPDATE klaviyo_outbox SET created_at = now() - interval '47 hours'")
    await run()
    expect(await owed()).toMatchObject([{ emails: [BEA] }])
    await db.query("UPDATE klaviyo_outbox SET created_at = now() - interval '49 hours'")
    await run()
    expect(await owed()).toMatchObject([{ emails: [], sent: true }])
  })
})
