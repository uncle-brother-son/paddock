import { beforeEach, describe, expect, it } from 'vitest'
import { FAKE_KEY, FakeKlaviyo } from '@/server/rules/testing/fake-klaviyo'
import { KLAVIYO_LIST, klaviyoClient, klaviyoKey } from './client'

// Brief W106 (part 3): what is sent to Klaviyo and how its answers are read. The stand-in (testing/fake-klaviyo.ts)
// refuses a call whose key, revision, list or shape isn't Klaviyo's, so a call that passes here is one Klaviyo takes.

const BEA = 'bea@paddockguests.co.uk'

let klaviyo: FakeKlaviyo
beforeEach(() => {
  klaviyo = new FakeKlaviyo()
})

describe('what is sent', () => {
  it('a sign-up goes on the list and waits for them to confirm; one who had unsubscribed may be emailed again', async () => {
    klaviyo.leaves(BEA, '2026-11-01T00:00:00Z')
    expect(await klaviyo.client.subscribe(BEA, 'Website footer')).toEqual({ ok: true, data: null })
    expect(klaviyo.profile(BEA)).toMatchObject({ news: 'waiting', suppressed: false, unsubscribes: [], source: 'Website footer' })
    expect(klaviyo.calls).toEqual(['POST profile-subscription-bulk-create-jobs'])
  })

  it('an unsubscribe, a suppression, a birthday set and taken away, and a deletion', async () => {
    await klaviyo.client.unsubscribe(BEA)
    expect(klaviyo.profile(BEA).news).toBe('off')
    await klaviyo.client.suppress(BEA)
    expect(klaviyo.profile(BEA).suppressed).toBe(true)
    await klaviyo.client.setProperties(BEA, { set: { Birthday: '1990-03-04', 'Birthday treat': true } })
    expect(klaviyo.profile(BEA).properties).toEqual({ Birthday: '1990-03-04', 'Birthday treat': true })
    await klaviyo.client.setProperties(BEA, { unset: ['Birthday', 'Birthday treat'] })
    expect(klaviyo.profile(BEA).properties).toEqual({})
    expect(await klaviyo.client.requestDeletion(BEA)).toEqual({ ok: true, data: null })
    expect(klaviyo.deleted).toEqual([BEA])
  })

  it('an unsubscribe never names the list (Klaviyo would then take them off that one alone)', async () => {
    const bodies: string[] = []
    const client = klaviyoClient({ apiKey: FAKE_KEY, fetch: async (_address, options) => (bodies.push(String(options?.body)), new Response(null, { status: 202 })) })
    await client.unsubscribe(BEA)
    await client.subscribe(BEA, 'Website footer')
    expect(bodies.map((body) => body.includes(KLAVIYO_LIST))).toEqual([false, true])
  })

  it('an event with its value in pounds, recorded once for its id', async () => {
    const event = { name: 'Placed Order', email: BEA, time: '2026-11-10T09:00:00Z', uniqueId: 'order-1', value: 45.5, properties: { OrderId: 'order-1' } }
    await klaviyo.client.event(event)
    await klaviyo.client.event(event)
    expect(klaviyo.events).toEqual([{ name: 'Placed Order', email: BEA, time: '2026-11-10T09:00:00Z', id: 'order-1', value: 45.5, currency: 'GBP', properties: { OrderId: 'order-1' } }])
    await klaviyo.client.event({ name: 'Booked Session', email: BEA, time: '2026-11-10T09:00:00Z', uniqueId: 'booking-1', properties: {} })
    expect(klaviyo.events[1]).toMatchObject({ value: undefined, currency: undefined })
  })

  it('whether an address is known', async () => {
    expect(await klaviyo.client.known(BEA)).toEqual({ ok: true, data: false })
    klaviyo.profile(BEA)
    expect(await klaviyo.client.known(BEA)).toEqual({ ok: true, data: true })
  })
})

describe('who has unsubscribed', () => {
  it('from everything or from the club’s list, or marked an email as spam; not a bounce, a suppression by staff, another list, or anything before the moment asked', async () => {
    klaviyo.leaves('all@paddockguests.co.uk', '2026-11-10T09:00:00+00:00')
    klaviyo.leaves('list@paddockguests.co.uk', '2026-11-10T10:00:00+00:00', 'UNSUBSCRIBE', KLAVIYO_LIST)
    klaviyo.leaves('spam@paddockguests.co.uk', '2026-11-10T11:00:00+00:00', 'SPAM_COMPLAINT')
    klaviyo.leaves('bounce@paddockguests.co.uk', '2026-11-10T11:00:00+00:00', 'HARD_BOUNCE')
    klaviyo.leaves('staff@paddockguests.co.uk', '2026-11-10T11:00:00+00:00', 'USER_SUPPRESSED')
    klaviyo.leaves('other@paddockguests.co.uk', '2026-11-10T11:00:00+00:00', 'UNSUBSCRIBE', 'Another')
    klaviyo.leaves('before@paddockguests.co.uk', '2026-11-09T11:00:00+00:00')
    expect(await klaviyo.client.unsubscribesSince('2026-11-10T00:00:00.000Z')).toEqual({
      ok: true,
      data: [
        { email: 'all@paddockguests.co.uk', at: '2026-11-10T09:00:00+00:00' },
        { email: 'spam@paddockguests.co.uk', at: '2026-11-10T11:00:00+00:00' },
        { email: 'list@paddockguests.co.uk', at: '2026-11-10T10:00:00+00:00' },
      ],
    })
  })

  it('one who unsubscribed, came back and unsubscribed again is told of at their last', async () => {
    klaviyo.leaves(BEA, '2026-11-10T09:00:00Z')
    klaviyo.leaves(BEA, '2026-11-10T12:00:00Z')
    expect(await klaviyo.client.unsubscribesSince('2026-11-10T00:00:00Z')).toEqual({ ok: true, data: [{ email: BEA, at: '2026-11-10T12:00:00Z' }] })
  })

  it('every page is read, and a page that fails fails the read', async () => {
    klaviyo.pageSize = 2
    for (const name of ['a', 'b', 'c', 'd', 'e']) klaviyo.leaves(`${name}@paddockguests.co.uk`, '2026-11-10T09:00:00Z')
    const all = await klaviyo.client.unsubscribesSince('2026-11-10T00:00:00Z')
    expect(all.ok && all.data.map((one) => one.email[0])).toEqual(['a', 'b', 'c', 'd', 'e'])
    klaviyo.next = [null, { status: 503 }]
    expect(await klaviyo.client.unsubscribesSince('2026-11-10T00:00:00Z')).toMatchObject({ ok: false, again: true, stop: true })
  })

  it('the key is never sent anywhere but Klaviyo, whatever the next page’s address says', async () => {
    const asked: string[] = []
    const client = klaviyoClient({
      apiKey: FAKE_KEY,
      fetch: async (address) => (asked.push(new URL(String(address)).origin), Response.json({ data: [], links: { next: 'https://elsewhere.example/api/profiles' } })),
    })
    expect(await client.unsubscribesSince('2026-11-10T00:00:00Z')).toMatchObject({ ok: false })
    expect(asked).toEqual(['https://a.klaviyo.com'])
  })
})

describe('who has confirmed (W107, item 3)', () => {
  it('one who pressed the link in Klaviyo’s email, at the moment they did; not one still to press it', async () => {
    await klaviyo.client.subscribe(BEA, 'Website footer')
    expect(await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')).toEqual({ ok: true, data: [] })
    klaviyo.confirm(BEA, '2026-11-10T09:00:00+00:00')
    expect(await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')).toEqual({ ok: true, data: [{ email: BEA, at: '2026-11-10T09:00:00+00:00' }] })
    expect(klaviyo.calls.at(-1)).toBe(`GET lists/${KLAVIYO_LIST}/profiles`)
  })

  it('being on the list is not enough: not one staff put there, by hand or with an import, nor one who has left since', async () => {
    const at = '2026-11-10T09:00:00Z'
    klaviyo.putOnList('hand@paddockguests.co.uk', false, at)
    klaviyo.putOnList('import@paddockguests.co.uk', true, at)
    for (const name of ['left', 'list', 'spam', 'bounce']) klaviyo.confirm(`${name}@paddockguests.co.uk`, at)
    klaviyo.leaves('left@paddockguests.co.uk', '2026-11-10T10:00:00Z')
    // Unsubscribed, were Klaviyo to list no reason for it.
    klaviyo.confirm('quiet@paddockguests.co.uk', at)
    klaviyo.profile('quiet@paddockguests.co.uk').news = 'off'
    // As Klaviyo would answer were the consent slower to change than the suppression.
    for (const [name, reason, list] of [['list', 'UNSUBSCRIBE', KLAVIYO_LIST], ['spam', 'SPAM_COMPLAINT', null], ['bounce', 'HARD_BOUNCE', null]] as const) {
      klaviyo.leaves(`${name}@paddockguests.co.uk`, '2026-11-10T10:00:00Z', reason, list)
      klaviyo.profile(`${name}@paddockguests.co.uk`).news = 'on'
    }
    // A bounce says nothing about what they want.
    expect(await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')).toEqual({ ok: true, data: [{ email: 'bounce@paddockguests.co.uk', at }] })
  })

  it('a consent given again after they joined counts from then, and one who joined before the moment asked is not read', async () => {
    klaviyo.confirm(BEA, '2026-11-10T09:00:00Z')
    klaviyo.profile(BEA).consentAt = '2026-11-12T09:00:00Z'
    // An unsubscribe from before they confirmed, were Klaviyo still to list it: no answer to what they said since.
    klaviyo.profile(BEA).unsubscribes = [{ reason: 'UNSUBSCRIBE', timestamp: '2026-11-11T09:00:00Z', list: null }]
    klaviyo.confirm('before@paddockguests.co.uk', '2026-11-09T09:00:00Z')
    expect(await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')).toEqual({ ok: true, data: [{ email: BEA, at: '2026-11-12T09:00:00Z' }] })
  })

  it('every page is read, and a page that fails fails the read', async () => {
    klaviyo.pageSize = 2
    for (const [index, name] of ['a', 'b', 'c', 'd', 'e'].entries()) klaviyo.confirm(`${name}@paddockguests.co.uk`, `2026-11-10T09:00:0${index}Z`)
    const all = await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')
    expect(all.ok && all.data.map((one) => one.email[0])).toEqual(['a', 'b', 'c', 'd', 'e'])
    klaviyo.next = [null, { status: 503 }]
    expect(await klaviyo.client.confirmedSince('2026-11-10T00:00:00Z')).toMatchObject({ ok: false, again: true, stop: true })
  })

  it('W108: one address, asked about by itself: when they confirmed, however long ago; null for nobody, one still to confirm, one staff added, and one who has left', async () => {
    klaviyo.confirm('other@paddockguests.co.uk', '2026-11-10T09:00:00Z')
    expect(await klaviyo.client.confirmedAt(BEA)).toEqual({ ok: true, data: null })
    await klaviyo.client.subscribe(BEA, 'Website footer')
    expect(await klaviyo.client.confirmedAt(BEA)).toEqual({ ok: true, data: null })
    klaviyo.putOnList('import@paddockguests.co.uk', true)
    expect(await klaviyo.client.confirmedAt('import@paddockguests.co.uk')).toEqual({ ok: true, data: null })
    klaviyo.confirm(BEA, '2020-01-02T09:00:00Z')
    klaviyo.calls = []
    expect(await klaviyo.client.confirmedAt(BEA)).toEqual({ ok: true, data: '2020-01-02T09:00:00Z' })
    expect(klaviyo.calls).toEqual([`GET lists/${KLAVIYO_LIST}/profiles`])
    klaviyo.profile(BEA).typed = 'Bea@PaddockGuests.co.uk'
    expect(await klaviyo.client.confirmedAt(BEA)).toEqual({ ok: true, data: '2020-01-02T09:00:00Z' })
    klaviyo.leaves(BEA, '2020-01-03T09:00:00Z')
    expect(await klaviyo.client.confirmedAt(BEA)).toEqual({ ok: true, data: null })
  })

  it('W108: an answer about somebody else is no answer about this address, and a refusal is one', async () => {
    const person = { type: 'profile', id: '1', attributes: { email: 'other@paddockguests.co.uk', joined_group_at: '2026-11-10T09:00:00Z', subscriptions: { email: { marketing: { consent: 'SUBSCRIBED', double_optin: true, consent_timestamp: '2026-11-10T09:00:00Z' } } } } }
    const asked: string[] = []
    const client = klaviyoClient({ apiKey: FAKE_KEY, fetch: async (address) => (asked.push(new URL(String(address)).searchParams.get('filter') ?? ''), Response.json({ data: [person], links: { next: null } })) })
    expect(await client.confirmedAt('bea+news@paddockguests.co.uk')).toEqual({ ok: true, data: null })
    expect(asked).toEqual(['equals(email,"bea+news@paddockguests.co.uk")'])
    expect(await client.confirmedAt('other@paddockguests.co.uk')).toEqual({ ok: true, data: '2026-11-10T09:00:00Z' })
    klaviyo.next = [{ status: 503 }]
    expect(await klaviyo.client.confirmedAt(BEA)).toMatchObject({ ok: false, again: true, stop: true })
  })

  it('the stand-in refuses what Klaviyo does: another list, a filter or a sort it has not, too long a page', async () => {
    const ask = async (path: string) => {
      let status = 0
      await klaviyoClient({ apiKey: FAKE_KEY, fetch: async (_address, options) => {
        const answer = await klaviyo.answer(`https://a.klaviyo.com/api/${path}`, options)
        status = answer.status
        return answer
      } }).known(BEA)
      return status
    }
    const list = `lists/${KLAVIYO_LIST}/profiles`
    expect(await ask(list)).toBe(200)
    for (const path of ['lists/Other/profiles', `${list}?filter=equals(subscriptions.email.marketing.consent,"SUBSCRIBED")`, `${list}?filter=greater-or-equal(joined_group_at,yesterday)`, `${list}?filter=greater-or-equal(created,2026-11-10T00:00:00Z)`, `${list}?sort=created`, `${list}?page[size]=200`, `${list}?fields[profile]=consent`, `${list}?since=1`]) expect(await ask(path), path).toBeGreaterThanOrEqual(400)
  })
})

describe('how a call went', () => {
  it.each([
    ['no answer', 'none' as const, { again: true, stop: true }],
    ['too many calls', { status: 429, headers: { 'retry-after': '12' } }, { again: true, stop: true, waitSeconds: 12 }],
    ['Klaviyo failing', { status: 500 }, { again: true, stop: true }],
    ['the key refused', { status: 401 }, { again: true, stop: true }],
    ['the key not allowed', { status: 403 }, { again: true, stop: true }],
    ['an address it won’t take', { status: 400 }, { again: false, stop: false }],
    ['not found', { status: 404 }, { again: false, stop: false }],
  ])('%s', async (_what, instead, expected) => {
    klaviyo.next = [instead]
    expect(await klaviyo.client.subscribe(BEA, 'Website footer')).toMatchObject({ ok: false, ...expected })
  })

  it('says why in Klaviyo’s words, without the address or the key', async () => {
    klaviyo.next = [{ status: 400, detail: `${BEA} is not a valid email (key ${FAKE_KEY})` }]
    const answer = await klaviyo.client.subscribe(BEA, 'Website footer')
    expect(answer).toMatchObject({ ok: false, error: 'Klaviyo 400 told_to: [address] is not a valid email (key [key])' })
  })
})

it('the key comes from the environment, trimmed; none or a blank one is none', () => {
  expect(klaviyoKey({ KLAVIYO_PRIVATE_KEY: ' pk_1 ' })).toBe('pk_1')
  for (const env of [{}, { KLAVIYO_PRIVATE_KEY: '' }, { KLAVIYO_PRIVATE_KEY: '  ' }]) expect(klaviyoKey(env)).toBeNull()
})

it('under a test no real Klaviyo is ever asked', () => {
  expect(() => klaviyoClient({ apiKey: FAKE_KEY })).toThrow(/No real Klaviyo/)
})
