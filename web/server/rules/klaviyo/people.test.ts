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

describe('a sign-up confirmed in Klaviyo ticks news here (W107, item 3)', () => {
  const minutesAgo = (minutes: number) => minutesFromNow(-minutes)
  const consents = async (id: string) => (await db.query<Record<string, unknown>>('SELECT marketing_consent AS news, birthday_marketing_consent AS birthday, sms_consent_at AS texts FROM customers WHERE id = $1::uuid', [id]))[0]
  const lines = () => db.query<Record<string, unknown>>("SELECT actor_type, actor_id, action, entity_type, entity_id, details FROM audit_log ORDER BY at, ctid")
  /** Their footer sign-up, then the press on the link in Klaviyo's email. */
  const confirms = async (email: string, at: string) => {
    await klaviyo.client.subscribe(email, 'Website footer')
    klaviyo.confirm(email, at)
  }

  it('signing up changes nothing; confirming does, with a line that says Klaviyo, and nothing else of theirs', async () => {
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: false, date_of_birth: '1990-03-04' })
    await klaviyo.client.subscribe(BEA, 'Website footer')
    expect(await run()).toMatchObject({ confirmed: 0, failed: [] })
    expect(await wantsNews(bea)).toBe(false)
    klaviyo.confirm(BEA, minutesAgo(1))
    expect(await run()).toMatchObject({ confirmed: 1, failed: [] })
    expect(await consents(bea)).toEqual({ news: true, birthday: false, texts: null })
    expect(await lines()).toEqual([{ actor_type: 'system', actor_id: null, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: bea, details: { channel: 'klaviyo', how: 'confirmed', marketingConsent: true } }])
  })

  it('once: Klaviyo isn’t told it back (no second email asking them to confirm), and later runs change nothing', async () => {
    await customer({ marketing_consent: false })
    await confirms(BEA, minutesAgo(1))
    await run()
    klaviyo.calls = []
    expect(await run()).toMatchObject({ confirmed: 0, told: 0, failed: [] })
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual([])
    expect(await lines()).toHaveLength(1)
  })

  it('whatever the capitals, in the account or at Klaviyo', async () => {
    const bea = await customer({ email: 'Bea@PaddockGuests.co.uk', marketing_consent: false })
    await confirms(BEA, minutesAgo(1))
    klaviyo.profile(BEA).typed = 'BEA@paddockguests.co.uk'
    expect(await run()).toMatchObject({ confirmed: 1 })
    expect(await wantsNews(bea)).toBe(true)
  })

  it('not an address with no account, a closed one’s, or another customer’s', async () => {
    const cat = await customer({ email: 'cat@paddockguests.co.uk', marketing_consent: false })
    const closed = await customer({ marketing_consent: false })
    // As a close leaves it but for the address, to show that being closed is what is looked at.
    await db.query('UPDATE customers SET closed_at = now() WHERE id = $1', [closed])
    await confirms(BEA, minutesAgo(1))
    await confirms('nobody@paddockguests.co.uk', minutesAgo(1))
    expect(await run()).toMatchObject({ confirmed: 0, failed: [] })
    expect([await wantsNews(cat), await wantsNews(closed)]).toEqual([false, false])
  })

  it('one who confirmed before opening the account: ticked too, as Klaviyo does email them', async () => {
    await confirms(BEA, minutesAgo(60 * 24 * 3))
    await run()
    const bea = await customer({ marketing_consent: false })
    expect(await run()).toMatchObject({ confirmed: 1 })
    expect(await wantsNews(bea)).toBe(true)
  })

  it('unticked in the account afterwards, it stays off, though the confirmation is still read: before Klaviyo is told, while it is slow to take it, and after', async () => {
    const bea = await customer({ marketing_consent: false })
    await confirms(BEA, minutesAgo(1))
    await run()
    await change(bea, 'marketing_consent = false')
    // Klaviyo away, so it isn't told: still off.
    klaviyo.next = [null, null, { status: 400 }]
    expect(await run()).toMatchObject({ told: 0, confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
    await waited()
    expect(await run()).toMatchObject({ told: 1, confirmed: 0 })
    expect(klaviyo.profile(BEA).news).toBe('off')
    // Klaviyo still says they are on, as while its own job waits its turn.
    Object.assign(klaviyo.profile(BEA), { news: 'on', unsubscribes: [] })
    expect(await run()).toMatchObject({ confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('ticked in the account, confirmed, then unticked before the next run: off', async () => {
    const bea = await customer()
    await run()
    klaviyo.confirm(BEA)
    await change(bea, 'marketing_consent = false')
    klaviyo.next = [null, null, { status: 400 }]
    expect(await run()).toMatchObject({ confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('a “no” on record here since they confirmed stands, though Klaviyo was never told of them', async () => {
    const bea = await customer({ marketing_consent: false })
    await confirms(BEA, minutesAgo(2))
    await insert(db, 'audit_log', { at: minutesAgo(1), actor_type: 'customer', actor_id: bea, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: bea, details: { channel: 'customer', marketingConsent: false } })
    expect(await run()).toMatchObject({ confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('one who had said no, then signs up in the footer and confirms: on again', async () => {
    const bea = await customer()
    await run()
    await change(bea, 'marketing_consent = false')
    await run()
    await insert(db, 'audit_log', { at: minutesAgo(5), actor_type: 'customer', actor_id: bea, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: bea, details: { channel: 'customer', marketingConsent: false } })
    await confirms(BEA, minutesFromNow(1))
    expect(await run()).toMatchObject({ confirmed: 1 })
    expect(await wantsNews(bea)).toBe(true)
  })

  it('an unsubscribe in Klaviyo after that turns it off here again, and it stays off', async () => {
    const bea = await customer({ marketing_consent: false })
    await confirms(BEA, minutesAgo(2))
    await run()
    klaviyo.leaves(BEA, minutesAgo(1))
    expect(await run()).toMatchObject({ left: 1, confirmed: 0 })
    expect(await run()).toMatchObject({ left: 0, confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('unticked after a confirmed sign-up, Klaviyo is told, as for any other', async () => {
    const bea = await customer({ marketing_consent: false })
    await confirms(BEA, minutesAgo(1))
    await run()
    await change(bea, 'marketing_consent = false')
    expect(await run()).toMatchObject({ told: 1 })
    expect(klaviyo.profile(BEA).news).toBe('off')
  })

  it('the read failing holds up nothing else, whatever Klaviyo says, and the next run that can finds them', async () => {
    const bea = await customer({ marketing_consent: false })
    await customer({ email: 'cat@paddockguests.co.uk' })
    await confirms(BEA, minutesAgo(1))
    const { client } = klaviyo
    const refused = { ok: false as const, again: true, stop: true, error: 'Klaviyo 403 not_allowed' }
    expect(await run({ ...client, confirmedSince: async () => refused })).toMatchObject({ told: 1, confirmed: 0, failed: [{ what: 'confirmed', error: 'Klaviyo 403 not_allowed' }] })
    expect(await wantsNews(bea)).toBe(false)
    expect(await run()).toMatchObject({ confirmed: 1, failed: [] })
  })

  it('each read goes back 30 days', async () => {
    const asked: string[] = []
    const { client } = klaviyo
    await run({ ...client, confirmedSince: (since) => (asked.push(since), client.confirmedSince(since)) })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(Math.round((Date.now() - Date.parse(asked[0] as string)) / 86_400_000)).toBe(30)
  })

  it('news off and the birthday treat on, so known to Klaviyo already: ticked, and the birthday stays as it was told', async () => {
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    await run()
    await confirms(BEA, minutesAgo(1))
    expect(await run()).toMatchObject({ confirmed: 1, told: 0 })
    expect(await consents(bea)).toMatchObject({ news: true, birthday: true })
    expect(await person(bea)).toMatchObject({ email: BEA, subscribed: true, birthday: '1990-03-04' })
  })

  it('a new address Klaviyo is still to be told of waits for that, so the old one is still taken off', async () => {
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    await run()
    await change(bea, "email = 'bea.new@paddockguests.co.uk'")
    await confirms('bea.new@paddockguests.co.uk', minutesAgo(1))
    klaviyo.next = [null, null, { status: 400 }]
    expect(await run()).toMatchObject({ confirmed: 0 })
    expect(await person(bea)).toMatchObject({ email: BEA, subscribed: false })
    await waited()
    expect(await run()).toMatchObject({ told: 1, confirmed: 1 })
    expect(klaviyo.profile(BEA).properties).toEqual({})
    expect(await person(bea)).toMatchObject({ email: 'bea.new@paddockguests.co.uk', subscribed: true, old_emails: [BEA] })
  })

  it('a made-up address is left alone', async () => {
    const bea = await customer({ email: 'bea@example.com', marketing_consent: false })
    klaviyo.confirm('bea@example.com', minutesAgo(1))
    expect(await run()).toMatchObject({ confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })
})

describe('an account opened, or its address changed: Klaviyo is asked about that address once (W108)', () => {
  const NEW = 'bea.new@paddockguests.co.uk'
  const daysAgo = (days: number) => minutesFromNow(-days * 24 * 60)
  /** The addresses Klaviyo is asked about by themselves, in order. */
  let asked: string[]
  let client: typeof klaviyo.client
  beforeEach(() => {
    asked = []
    const real = klaviyo.client
    client = { ...real, confirmedAt: (email) => (asked.push(email), real.confirmedAt(email)) }
  })
  const lines = () => db.query<Record<string, unknown>>('SELECT actor_type, actor_id, action, entity_type, entity_id, details FROM audit_log ORDER BY at, ctid')
  const saidNo = (id: string, at: string) => insert(db, 'audit_log', { at, actor_type: 'customer', actor_id: id, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: id, details: { channel: 'customer', marketingConsent: false } })
  /** As Change email leaves it (customer/email-change.ts). */
  const moves = async (id: string, from: string, to: string) => {
    await db.query('UPDATE customers SET email = $2::text WHERE id = $1::uuid', [id, to])
    await insert(db, 'audit_log', { at: new Date().toISOString(), actor_type: 'customer', actor_id: id, action: 'customer.email_changed', entity_type: 'customer', entity_id: id, details: { channel: 'customer', from, to } })
  }

  it('one who confirmed long before opening the account: ticked by the next run, with the same line, and nothing else of theirs', async () => {
    klaviyo.confirm(BEA, daysAgo(40))
    const bea = await customer({ email: 'Bea@PaddockGuests.co.uk', marketing_consent: false })
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 1, told: 0, failed: [] })
    expect(asked).toEqual([BEA])
    expect(await db.query('SELECT marketing_consent AS news, birthday_marketing_consent AS birthday, sms_consent_at AS texts FROM customers WHERE id = $1::uuid', [bea])).toEqual([{ news: true, birthday: false, texts: null }])
    expect(await lines()).toEqual([{ actor_type: 'system', actor_id: null, action: 'customer.marketing_consent', entity_type: 'customer', entity_id: bea, details: { channel: 'klaviyo', how: 'confirmed', marketingConsent: true } }])
    // Klaviyo isn't told it back (no second email asking them to confirm), and isn't asked again.
    klaviyo.calls = []
    expect(await run(client)).toMatchObject({ asked: 0, confirmed: 0, told: 0 })
    expect([asked, klaviyo.calls.filter((call) => call.startsWith('POST'))]).toEqual([[BEA], []])
  })

  it('nobody Klaviyo can say confirmed is ticked: unknown there, still to confirm, put there by staff, or gone since; each is asked about once', async () => {
    const emails = ['unknown', 'waiting', 'staff', 'left'].map((name) => `${name}@paddockguests.co.uk`)
    await klaviyo.client.subscribe('waiting@paddockguests.co.uk', 'Website footer')
    klaviyo.putOnList('staff@paddockguests.co.uk', true, daysAgo(40))
    klaviyo.confirm('left@paddockguests.co.uk', daysAgo(40))
    klaviyo.leaves('left@paddockguests.co.uk', daysAgo(35))
    const ids: string[] = []
    for (const email of emails) ids.push(await customer({ email, marketing_consent: false }))
    expect(await run(client)).toMatchObject({ asked: 4, confirmed: 0, told: 0, failed: [] })
    expect([...asked].sort()).toEqual([...emails].sort())
    expect(await run(client)).toMatchObject({ asked: 0 })
    expect(asked).toHaveLength(4)
    for (const id of ids) expect(await wantsNews(id)).toBe(false)
    expect(await lines()).toEqual([])
  })

  it('one asked about and not ticked who confirms later is ticked then, and one who ticks the box themselves goes on the list as anybody does', async () => {
    const bea = await customer({ marketing_consent: false })
    const cat = await customer({ email: 'cat@paddockguests.co.uk', marketing_consent: false })
    await run(client)
    klaviyo.confirm(BEA)
    await change(cat, 'marketing_consent = true')
    expect(await run(client)).toMatchObject({ asked: 0, confirmed: 1, told: 1 })
    expect(await wantsNews(bea)).toBe(true)
    expect(klaviyo.profile('cat@paddockguests.co.uk').news).toBe('waiting')
  })

  it('not one who wants news already, whose account is closed, whose address is made up, or who was here before Klaviyo was', async () => {
    await customer()
    const closed = await customer({ email: 'closed@paddockguests.co.uk', marketing_consent: false })
    await change(closed, 'closed_at = now()')
    await customer({ email: 'bea@example.com', marketing_consent: false })
    klaviyo.confirm('before@paddockguests.co.uk', daysAgo(40))
    const before = await customer({ email: 'before@paddockguests.co.uk', marketing_consent: false })
    await change(before, "created_at = now() - interval '2 days'")
    expect(await run(client)).toMatchObject({ asked: 0, confirmed: 0 })
    expect(asked).toEqual([])
    expect(await wantsNews(before)).toBe(false)
  })

  it('an address changed: the new one is asked about, once, whether or not Klaviyo knew of them', async () => {
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    const old = await customer({ email: 'old@paddockguests.co.uk', marketing_consent: false })
    await change(old, "created_at = now() - interval '2 days'")
    await run(client)
    for (const email of [NEW, 'old.new@paddockguests.co.uk']) klaviyo.confirm(email, daysAgo(40))
    asked = []
    await moves(bea, BEA, NEW)
    await moves(old, 'old@paddockguests.co.uk', 'old.new@paddockguests.co.uk')
    expect(await run(client)).toMatchObject({ asked: 2, confirmed: 2, told: 1, failed: [] })
    expect([...asked].sort()).toEqual([NEW, 'old.new@paddockguests.co.uk'])
    expect([await wantsNews(bea), await wantsNews(old)]).toEqual([true, true])
    // The old address is still taken off, and the birthday goes with them.
    expect(klaviyo.profile(BEA).properties).toEqual({})
    expect(klaviyo.profile(NEW).properties).toEqual({ Birthday: '1990-03-04', 'Birthday treat': true })
    expect(await person(bea)).toMatchObject({ email: NEW, subscribed: true, birthday: '1990-03-04', old_emails: [BEA] })
    expect(await run(client)).toMatchObject({ asked: 0, confirmed: 0, told: 0 })
  })

  it('an address changed after the first was asked about and not found is asked about too', async () => {
    const bea = await customer({ marketing_consent: false })
    await run(client)
    await moves(bea, BEA, NEW)
    klaviyo.confirm(NEW, daysAgo(40))
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 1 })
    expect(asked).toEqual([BEA, NEW])
    expect(await wantsNews(bea)).toBe(true)
  })

  it('wanting news as the address changes, nothing is asked: they are told of as before', async () => {
    const bea = await customer()
    await run(client)
    await moves(bea, BEA, NEW)
    expect(await run(client)).toMatchObject({ asked: 0, told: 1 })
    expect(klaviyo.profile(NEW).news).toBe('waiting')
  })

  it('a “no” of theirs since they confirmed stands: on the account they opened, and when its address changes', async () => {
    klaviyo.confirm(BEA, daysAgo(40))
    klaviyo.confirm(NEW, daysAgo(40))
    const bea = await customer({ marketing_consent: false })
    await saidNo(bea, daysAgo(1))
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 0 })
    await moves(bea, BEA, NEW)
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 0 })
    expect(await wantsNews(bea)).toBe(false)
  })

  it('unticked and moved before Klaviyo has heard of either: told no of the old address, and the new one isn’t ticked', async () => {
    klaviyo.confirm(NEW, daysAgo(40))
    const bea = await customer()
    await run(client)
    await change(bea, 'marketing_consent = false')
    await moves(bea, BEA, NEW)
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 0, told: 1 })
    expect(klaviyo.profile(BEA).news).toBe('off')
    expect(await wantsNews(bea)).toBe(false)
  })

  it('a birthday treat ticked as the account is opened: asked about all the same, and the birthday goes', async () => {
    klaviyo.confirm(BEA, daysAgo(40))
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 1, told: 1, failed: [] })
    expect(await wantsNews(bea)).toBe(true)
    expect(klaviyo.profile(BEA).properties).toEqual({ Birthday: '1990-03-04', 'Birthday treat': true })
    expect(klaviyo.calls.filter((call) => call.startsWith('POST'))).toEqual(['POST profile-import'])
  })

  it('a birthday treat ticked after they were asked about: they aren’t asked about again', async () => {
    const bea = await customer({ marketing_consent: false, date_of_birth: '1990-03-04' })
    await run(client)
    await change(bea, 'birthday_marketing_consent = true')
    expect(await run(client)).toMatchObject({ asked: 0, told: 1 })
    expect(asked).toEqual([BEA])
  })

  it('Klaviyo not answering: nothing is lost, it waits its turn, and is asked again', async () => {
    klaviyo.confirm(BEA, daysAgo(40))
    const bea = await customer({ marketing_consent: false })
    const away = { ok: false as const, again: true, stop: true, error: 'Klaviyo 503' }
    expect(await run({ ...client, confirmedAt: async () => away })).toMatchObject({ asked: 0, confirmed: 0, failed: [{ what: 'confirmed', error: 'Klaviyo 503' }] })
    expect(await person(bea)).toMatchObject({ attempts: 1, waiting: true, last_error: 'Klaviyo 503' })
    expect(await run(client)).toMatchObject({ asked: 0, confirmed: 0 })
    await waited()
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 1, failed: [] })
    expect(await person(bea)).toMatchObject({ subscribed: true, attempts: 0, waiting: false, last_error: null })
  })

  it('the same for a changed address: the question failed, the change itself waits, and is done whole the next time', async () => {
    const bea = await customer({ marketing_consent: false, birthday_marketing_consent: true, date_of_birth: '1990-03-04' })
    await run(client)
    klaviyo.confirm(NEW, daysAgo(40))
    await moves(bea, BEA, NEW)
    expect(await run({ ...client, confirmedAt: async () => ({ ok: false, again: false, stop: false, error: 'Klaviyo 400' }) })).toMatchObject({ told: 0, failed: [{ what: 'confirmed', error: 'Klaviyo 400' }] })
    expect(await person(bea)).toMatchObject({ email: BEA, waiting: true })
    await waited()
    expect(await run(client)).toMatchObject({ asked: 1, confirmed: 1, told: 1, failed: [] })
    expect(await person(bea)).toMatchObject({ email: NEW, subscribed: true, birthday: '1990-03-04', old_emails: [BEA] })
  })

  it('the read of everybody who confirmed failing for good reason (Klaviyo away) ends the run: nobody is asked about', async () => {
    await customer({ marketing_consent: false })
    expect(await run({ ...client, confirmedSince: async () => ({ ok: false, again: true, stop: true, error: 'Klaviyo 503' }) })).toMatchObject({ asked: 0, failed: [{ what: 'confirmed', error: 'Klaviyo 503' }] })
    expect(asked).toEqual([])
  })

  it('last of all, with what is left of the run: many opened at once (an import) hold up nothing Klaviyo is owed', async () => {
    await db.query("INSERT INTO customers (first_name, last_name, email, marketing_consent) SELECT 'A', 'Member', 'm' || n || '@paddockguests.co.uk', false FROM generate_series(1, 55) AS n")
    const cat = await customer({ email: 'cat@paddockguests.co.uk' })
    await insert(db, 'klaviyo_outbox', { key: 'newsletter:1', kind: 'newsletter', emails: ['dee@paddockguests.co.uk'] })
    // Fifty in all: one told, one sent, and each of those two's last look, which found nobody else.
    expect(await run(client)).toMatchObject({ told: 1, sent: 1, asked: 46, failed: [] })
    expect((await person(cat))?.subscribed).toBe(true)
    expect(await run(client)).toMatchObject({ told: 0, asked: 9 })
    expect(new Set(asked).size).toBe(55)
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
