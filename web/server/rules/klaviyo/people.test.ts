import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { FakeKlaviyo } from '@/server/rules/testing/fake-klaviyo'
import { removeFromKlaviyo } from './closed'
import { runKlaviyo } from './run'

// Brief W106 (part 3): marketing consent kept the same here and in Klaviyo, both ways, and a closed account taken out of it,
// by the 5-minute run, on the live schema with migration 054 in it. Klaviyo is the stand-in (testing/fake-klaviyo.ts).
// Whether a tick was made at the checkout, in the account or at the desk makes no difference: each changes the customer, and
// the run compares the customer with what Klaviyo was last told.

const BEA = 'bea@paddockguests.co.uk'

let database: TestDatabase
let db: Db
let klaviyo: FakeKlaviyo
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
}, 120_000)
afterAll(() => database.stop())
beforeEach(async () => {
  klaviyo = new FakeKlaviyo()
  await database.pg.exec("RESET ROLE; DELETE FROM klaviyo_outbox; DELETE FROM klaviyo_people; DELETE FROM klaviyo_settings; DELETE FROM audit_log; DELETE FROM customers; DELETE FROM staff; INSERT INTO klaviyo_settings (id, events_from, unsubscribes_read_to) VALUES (true, now() - interval '1 day', now() - interval '1 day'); SET ROLE paddock_worker;")
})

const run = (client = klaviyo.client) => runKlaviyo(db, { client, requestId: 'klaviyo-test' })
const customer = (row: Record<string, unknown> = {}) => fixtures.customer(db, { email: BEA, marketing_consent: true, ...row })
const change = (id: string, set: string) => {
  const sql = `UPDATE customers SET ${set} WHERE id = $1::uuid`
  return db.query(sql, [id])
}
const wantsNews = async (id: string) => (await db.query<{ on: boolean }>('SELECT marketing_consent AS on FROM customers WHERE id = $1::uuid', [id]))[0]?.on
const person = async (id: string) => (await db.query<Record<string, unknown>>('SELECT email, subscribed, birthday::text AS birthday, old_emails, attempts, last_error, (next_attempt_at > now()) AS waiting, claimed_until FROM klaviyo_people WHERE customer_id = $1::uuid', [id]))[0]
/** The wait before the next try is over, and so is any claim. */
const waited = () => db.query("UPDATE klaviyo_people SET next_attempt_at = now() - interval '1 second', claimed_until = NULL")
const removalWaited = () => db.query("UPDATE klaviyo_outbox SET next_attempt_at = now() - interval '1 second', claimed_until = NULL")
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

describe('our ticks reach Klaviyo', () => {
  it('one who wants news is put on the list once, however many runs see them; one who doesn’t is never heard of there', async () => {
    const bea = await customer()
    await customer({ email: 'cat@paddockguests.co.uk', marketing_consent: false })
    expect(await run()).toMatchObject({ ran: true, told: 1, failed: [] })
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'waiting', source: 'Website account' })
    expect([...klaviyo.profiles.keys()]).toEqual([BEA])
    expect(await person(bea)).toMatchObject({ email: BEA, subscribed: true, birthday: null, attempts: 0, last_error: null, claimed_until: null })
    klaviyo.calls = []
    expect(await run()).toMatchObject({ told: 0 })
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual([])
  })

  it('turned off they are unsubscribed, once; turned on again they are back on the list', async () => {
    const bea = await customer()
    await run()
    klaviyo.confirm(BEA)
    await change(bea, 'marketing_consent = false')
    await run()
    expect(klaviyo.profile(BEA).news).toBe('off')
    klaviyo.calls = []
    await run()
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual([])
    await change(bea, 'marketing_consent = true')
    await run()
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'waiting', unsubscribes: [] })
  })

  it('a birthday goes only with the birthday treat ticked, changes with it, and is taken away when it is unticked; none of it asks them to confirm again', async () => {
    const bea = await customer({ date_of_birth: '1990-03-04' })
    await run()
    expect(klaviyo.profile(BEA).properties).toEqual({})
    klaviyo.calls = []
    await change(bea, 'birthday_marketing_consent = true')
    await run()
    expect(klaviyo.profile(BEA).properties).toEqual({ Birthday: '1990-03-04', 'Birthday treat': true })
    await change(bea, "date_of_birth = '1990-03-05'")
    await run()
    expect(klaviyo.profile(BEA).properties).toEqual({ Birthday: '1990-03-05', 'Birthday treat': true })
    await change(bea, 'birthday_marketing_consent = false')
    await run()
    expect(klaviyo.profile(BEA).properties).toEqual({})
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual(['POST profile-import', 'POST profile-import', 'POST profile-import'])
  })

  it('the birthday treat ticked with news off: the birthday goes, and nobody is subscribed; with no date of birth nothing goes', async () => {
    await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    await customer({ email: 'cat@paddockguests.co.uk', marketing_consent: false, birthday_marketing_consent: true, date_of_birth: null })
    await run()
    expect([...klaviyo.profiles]).toEqual([[BEA, expect.objectContaining({ news: 'never', properties: { Birthday: '1990-03-04', 'Birthday treat': true } })]])
  })

  it('an email changed: the old address is unsubscribed and its birthday taken away, the new one asked to confirm, and the old one remembered', async () => {
    const bea = await customer({ birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    await run()
    await change(bea, "email = 'Bea.New@paddockguests.co.uk'")
    await run()
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'off', properties: {} })
    expect(klaviyo.profile('bea.new@paddockguests.co.uk')).toMatchObject({ news: 'waiting', properties: { Birthday: '1990-03-04' } })
    expect(await person(bea)).toMatchObject({ email: 'bea.new@paddockguests.co.uk', subscribed: true, old_emails: [BEA] })
    // Only its capitals changed: the same address.
    klaviyo.calls = []
    await change(bea, "email = 'bea.new@PADDOCKGUESTS.co.uk'")
    await run()
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual([])
  })

  it('an address that is another customer’s now, who wants news, isn’t unsubscribed for the one who left it', async () => {
    const bea = await customer()
    await run()
    await change(bea, "email = 'bea.new@paddockguests.co.uk'")
    await customer({ first_name: 'Dee' })
    await run()
    expect(klaviyo.profile(BEA).news).toBe('waiting')
    expect(klaviyo.profile('bea.new@paddockguests.co.uk').news).toBe('waiting')
  })

  it('a made-up address is never sent', async () => {
    for (const email of ['a@example.com', 'b@mail.example.org', 'c@test.com', 'd@paddock.test', 'e@closed.invalid', 'f@localhost']) await customer({ email })
    await run()
    expect(klaviyo.profiles.size).toBe(0)
  })

  it('two runs at once tell Klaviyo once', async () => {
    const bea = await customer()
    await db.query("INSERT INTO klaviyo_people (customer_id, email, claimed_until) VALUES ($1, $2, now() + interval '5 minutes')", [bea, BEA])
    expect(await run()).toMatchObject({ told: 0 })
    await waited()
    expect(await run()).toMatchObject({ told: 1 })
  })
})

describe('an outage', () => {
  it('nobody is lost: Klaviyo not answering ends the run, and the next one that can tells them all', async () => {
    const bea = await customer()
    await customer({ email: 'cat@paddockguests.co.uk' })
    klaviyo.next = [null, null, 'none']
    const failed = await run()
    expect(failed).toMatchObject({ told: 0, failed: [{ what: 'consent', error: expect.stringContaining('No answer from Klaviyo') }] })
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1)
    const people = await db.query<{ customer_id: string; waiting: boolean; attempts: number }>('SELECT customer_id, next_attempt_at > now() AS waiting, attempts FROM klaviyo_people')
    expect(people).toMatchObject([{ waiting: true, attempts: 1 }])
    await waited()
    expect(await run()).toMatchObject({ told: 2, failed: [] })
    expect((await person(bea))?.subscribed).toBe(true)
  })

  it('the wait before each try grows, to six hours at most, and it is never given up', async () => {
    const bea = await customer()
    const waits: number[] = []
    for (let n = 0; n < 10; n += 1) {
      klaviyo.next = [null, null, { status: 503 }]
      await run()
      const [row] = await db.query<{ minutes: number }>('SELECT round(extract(epoch FROM next_attempt_at - now()) / 60)::int AS minutes FROM klaviyo_people WHERE customer_id = $1', [bea])
      waits.push(row?.minutes ?? 0)
      await waited()
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 320, 360, 360, 360])
    expect(await run()).toMatchObject({ told: 1 })
  })

  it('a refusal of one address doesn’t hold the others up, and that one is tried again tomorrow', async () => {
    const bea = await customer()
    await customer({ email: 'cat@paddockguests.co.uk' })
    klaviyo.next = [null, null, { status: 400, detail: `${BEA} is suppressed` }]
    const done = await run()
    expect(done).toMatchObject({ told: 1, failed: [{ what: 'consent', error: 'Klaviyo 400 told_to: [address] is suppressed' }] })
    const refused = await db.query<{ hours: number }>('SELECT round(extract(epoch FROM next_attempt_at - now()) / 3600)::int AS hours FROM klaviyo_people WHERE last_error IS NOT NULL')
    expect(refused).toEqual([{ hours: 24 }])
    expect(bea).toBeTruthy()
  })

  it('part done, only the rest is done again', async () => {
    const bea = await customer({ birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    klaviyo.next = [null, null, null, { status: 500 }]
    await run()
    expect(await person(bea)).toMatchObject({ subscribed: true, birthday: null, waiting: true })
    await waited()
    klaviyo.calls = []
    await run()
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual(['POST profile-import'])
  })
})

describe('an unsubscribe in Klaviyo turns news off here', () => {
  const unsubscribed = async () => {
    const bea = await customer()
    await run()
    return bea
  }

  it('off, with a line saying how, and Klaviyo isn’t told it back; the next run finds nothing new', async () => {
    const bea = await unsubscribed()
    klaviyo.leaves(BEA, minutesFromNow(1))
    expect(await run()).toMatchObject({ left: 1, told: 0 })
    expect(await wantsNews(bea)).toBe(false)
    const audited = await db.query<Record<string, unknown>>('SELECT actor_type, actor_id, action, entity_type, entity_id, details FROM audit_log')
    expect(audited).toEqual([{ actor_type: 'system', actor_id: null, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: bea, details: { channel: 'klaviyo', how: 'unsubscribed', marketingConsent: false } }])
    klaviyo.calls = []
    expect(await run()).toMatchObject({ left: 0, told: 0 })
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual([])
  })

  it('from the club’s list alone, or an email marked as spam: the same', async () => {
    for (const [reason, list] of [['UNSUBSCRIBE', 'SzMHJt'], ['SPAM_COMPLAINT', null]] as const) {
      const bea = await customer({ email: `${reason}@paddockguests.co.uk` })
      await run()
      klaviyo.leaves(`${reason}@paddockguests.co.uk`, minutesFromNow(1), reason, list)
      await run()
      expect(await wantsNews(bea), reason).toBe(false)
    }
  })

  it('a bounce changes nothing here: it says nothing about what they want', async () => {
    const bea = await unsubscribed()
    klaviyo.leaves(BEA, minutesFromNow(1), 'HARD_BOUNCE')
    await run()
    expect(await wantsNews(bea)).toBe(true)
  })

  it('one who ticks again afterwards is put back on the list, and the old unsubscribe doesn’t turn it off again', async () => {
    const bea = await unsubscribed()
    klaviyo.leaves(BEA, new Date(Date.now() + 1).toISOString())
    await run()
    await change(bea, 'marketing_consent = true')
    const before = klaviyo.profile(BEA).unsubscribes
    await run()
    // As Klaviyo might still list it: from before they were put back.
    klaviyo.profile(BEA).unsubscribes = before.map((left) => ({ ...left, timestamp: minutesFromNow(-5) }))
    expect(await run()).toMatchObject({ left: 0 })
    expect(await wantsNews(bea)).toBe(true)
  })

  it('an unsubscribe from before they ticked is no answer to the tick', async () => {
    const bea = await customer()
    klaviyo.leaves(BEA, minutesFromNow(-60))
    await run()
    expect(await wantsNews(bea)).toBe(true)
    expect(klaviyo.profile(BEA).news).toBe('waiting')
  })

  it('reading them failed: nothing is marked as read, and the next run that can finds them', async () => {
    const bea = await unsubscribed()
    const [was] = await db.query<{ at: string }>('SELECT unsubscribes_read_to::text AS at FROM klaviyo_settings')
    klaviyo.leaves(BEA, minutesFromNow(1))
    klaviyo.next = [null, 'none']
    expect(await run()).toMatchObject({ left: 0, failed: [{ what: 'unsubscribes' }] })
    expect(await db.query('SELECT unsubscribes_read_to::text AS at FROM klaviyo_settings')).toEqual([was])
    expect(await run()).toMatchObject({ left: 1 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('each read starts a little before the last one ended', async () => {
    await run()
    const asked: string[] = []
    const { client } = klaviyo
    await run({ ...client, unsubscribesSince: (since) => (asked.push(since), client.unsubscribesSince(since)) })
    const minutes = (Date.now() - Date.parse(asked[0] as string)) / 60_000
    expect(Math.round(minutes)).toBe(10)
  })
})

describe('an account closed', () => {
  const closed = async (id: string, email: string) =>
    db.transaction(async (tx) => {
      await tx.query("UPDATE customers SET closed_at = now(), closed_email = email, email = 'closed-' || id || '@closed.invalid', marketing_consent = false, birthday_marketing_consent = false WHERE id = $1", [id])
      await removeFromKlaviyo(tx, id, email)
    })
  const owed = () => db.query<Record<string, unknown>>('SELECT kind, emails, step, (sent_at IS NOT NULL) AS sent, given_up_at FROM klaviyo_outbox')

  it('is unsubscribed and suppressed in the next run, and deleted from Klaviyo a quarter of an hour later, with every address it had; no address is kept', async () => {
    const bea = await customer()
    await run()
    await change(bea, "email = 'bea.new@paddockguests.co.uk'")
    await run()
    await closed(bea, 'bea.new@paddockguests.co.uk')
    expect(await person(bea)).toBeUndefined()
    await run()
    for (const email of [BEA, 'bea.new@paddockguests.co.uk']) expect(klaviyo.profile(email), email).toMatchObject({ news: 'off', suppressed: true })
    expect(klaviyo.deleted).toEqual([])
    const [wait] = await db.query<{ minutes: number }>('SELECT round(extract(epoch FROM next_attempt_at - now()) / 60)::int AS minutes FROM klaviyo_outbox')
    expect(wait).toEqual({ minutes: 15 })
    await run()
    expect(klaviyo.deleted).toEqual([])
    await removalWaited()
    await run()
    expect([...klaviyo.deleted].sort()).toEqual(['bea.new@paddockguests.co.uk', BEA])
    expect(await owed()).toEqual([{ kind: 'remove', emails: [], step: 'delete', sent: true, given_up_at: null }])
  })

  it('that Klaviyo never heard of is not made there', async () => {
    const bea = await customer({ marketing_consent: false })
    await closed(bea, BEA)
    await run()
    expect(klaviyo.profiles.size).toBe(0)
    expect(await owed()).toMatchObject([{ emails: [], sent: true }])
  })

  it('that signed up in the footer and never ticked here is removed too', async () => {
    await klaviyo.client.subscribe(BEA, 'Website footer')
    const bea = await customer({ marketing_consent: false })
    await closed(bea, BEA)
    await run()
    await removalWaited()
    await run()
    expect(klaviyo.deleted).toEqual([BEA])
  })

  it('whose owner has opened another with the same address and wants news there keeps the new one’s profile', async () => {
    const bea = await customer()
    await run()
    await closed(bea, BEA)
    await customer({ first_name: 'Bea' })
    await run()
    await removalWaited()
    await run()
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'waiting', suppressed: false })
    expect(klaviyo.deleted).toEqual([])
    expect(await owed()).toMatchObject([{ emails: [], sent: true }])
  })

  it('is never given up, however long Klaviyo is away or whatever it says', async () => {
    const bea = await customer()
    await run()
    await closed(bea, BEA)
    for (const instead of ['none' as const, { status: 500 }, { status: 400 }, { status: 403 }]) {
      klaviyo.next = [null, null, instead]
      await run()
      expect(await owed()).toMatchObject([{ emails: [BEA], sent: false, given_up_at: null }])
      await removalWaited()
    }
    await db.query("UPDATE klaviyo_outbox SET created_at = now() - interval '40 days'")
    await run()
    expect(klaviyo.profile(BEA).suppressed).toBe(true)
  })
})

describe('what the run needs', () => {
  it('no key, or migration 054 not in yet: nothing is asked or written, and it says which', async () => {
    await customer()
    expect(await runKlaviyo(db, { client: null, requestId: 'r' })).toEqual({ ran: false, missing: 'KLAVIYO_PRIVATE_KEY' })
    const without = { ...db, query: ((sql: string, params?: never[]) => (sql.includes('to_regclass') ? Promise.resolve([{ there: false }]) : db.query(sql, params))) as Db['query'] } as Db
    expect(await runKlaviyo(without, { client: klaviyo.client, requestId: 'r' })).toEqual({ ran: false, missing: 'migration 054' })
    expect(klaviyo.calls).toEqual([])
    expect(await db.query('SELECT 1 FROM klaviyo_people')).toEqual([])
  })

  it('stops starting new work when its time is up', async () => {
    await customer()
    expect(await runKlaviyo(db, { client: klaviyo.client, requestId: 'r', deadline: Date.now() - 1 })).toMatchObject({ ran: true, told: 0 })
    expect(klaviyo.profiles.size).toBe(0)
  })

  it('a closed account without 054 is closed all the same', async () => {
    const asked: string[] = []
    const tx = { query: async (sql: string) => (asked.push(sql), [{ there: false }]) }
    await removeFromKlaviyo(tx as never, crypto.randomUUID(), BEA)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('to_regclass')
  })

  it('no line it answers with names anybody', async () => {
    await insert(db, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'jo@paddockguests.co.uk' })
    await customer()
    klaviyo.next = [null, null, { status: 400, detail: `${BEA} refused` }]
    expect(JSON.stringify(await run())).not.toContain('@')
  })
})
