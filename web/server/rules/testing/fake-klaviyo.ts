import { KLAVIYO_LIST, KLAVIYO_REVISION, klaviyoClient, type KlaviyoClient } from '@/server/klaviyo/client'

// Brief W106: a stand-in for Klaviyo's API, for tests: the real client (server/klaviyo/client.ts) talks to it through the
// fetch it is handed, so what is sent is held to the shapes of Klaviyo's own API definition (revision 2026-10-15), and
// nothing is ever sent to Klaviyo. It keeps its profiles as Klaviyo does: a double opt-in list (subscribed only once they
// confirm), an unsubscribe that lasts until they are subscribed again, an event recorded once for its unique id.

export const FAKE_KEY = 'pk_for_these_tests_only'

export interface FakeProfile {
  /** `waiting`: sent the email that asks them to confirm. */
  news: 'never' | 'waiting' | 'on' | 'off'
  suppressed: boolean
  properties: Record<string, unknown>
  /** When they last joined the list, and when their consent was recorded; null for neither yet. */
  joined: string | null
  consentAt: string | null
  /** Klaviyo's own: true only when they were sent the email that asks them to confirm, and confirmed. */
  doubleOptIn: boolean
  /** Who unsubscribed them, and when: ours through the API, or themselves from an email. */
  unsubscribes: { reason: string; timestamp: string; list: string | null }[]
  source?: string
  /** The address as Klaviyo holds it, when its capitals are other than ours. */
  typed?: string
}
export interface FakeEvent {
  name: string
  email: string
  time: string
  id: string
  value: number | undefined
  currency: string | undefined
  properties: Record<string, unknown>
}
interface Body {
  data: { type: string; attributes: Record<string, unknown>; relationships?: { list: { data: { type: string; id: string } } }; meta?: unknown }
}
type Person = { type: string; attributes: { email: string; subscriptions?: { email: { marketing: { consent: string } } } } }

export class FakeKlaviyo {
  profiles = new Map<string, FakeProfile>()
  events: FakeEvent[] = []
  deleted: string[] = []
  /** Each call made: "POST profile-import". */
  calls: string[] = []
  /** Answers to give instead, one a call, in order; null lets the call through, 'none' is no answer at all. */
  next: (null | 'none' | { status: number; detail?: string; headers?: Record<string, string> })[] = []
  /** How many people a page of `GET /api/profiles` holds. */
  pageSize = 100

  readonly client: KlaviyoClient = klaviyoClient({ apiKey: FAKE_KEY, fetch: (address, options) => this.answer(String(address), options) })

  profile(email: string): FakeProfile {
    const key = email.toLowerCase()
    const found = this.profiles.get(key) ?? { news: 'never', suppressed: false, properties: {}, joined: null, consentAt: null, doubleOptIn: false, unsubscribes: [] }
    this.profiles.set(key, found)
    return found
  }
  /** They press the link in the email that asks them to confirm. */
  confirm(email: string, at = new Date().toISOString()): void {
    Object.assign(this.profile(email), { news: 'on', joined: at, consentAt: at, doubleOptIn: true, unsubscribes: [] })
  }
  /** Staff put them on the list in Klaviyo: by hand (no consent), or with an import that says they consented. Neither asks them to confirm. */
  putOnList(email: string, consented: boolean, at = new Date().toISOString()): void {
    Object.assign(this.profile(email), { news: consented ? 'on' : 'never', joined: at, consentAt: consented ? at : null })
  }
  /** They unsubscribe from an email (or mark it as spam): from everything, or from a list alone. */
  leaves(email: string, at: string, reason = 'UNSUBSCRIBE', list: string | null = null): void {
    const profile = this.profile(email)
    profile.news = 'off'
    profile.unsubscribes.push({ reason, timestamp: at, list })
  }
  eventsCalled(name: string): FakeEvent[] {
    return this.events.filter((event) => event.name === name)
  }

  /** What Klaviyo answers a call with. */
  async answer(address: string, options: RequestInit | undefined): Promise<Response> {
    const url = new URL(address)
    const method = options?.method ?? 'GET'
    const headers = new Headers(options?.headers)
    if (url.origin !== 'https://a.klaviyo.com') throw new Error(`Not Klaviyo: ${url.origin}`)
    if (headers.get('authorization') !== `Klaviyo-API-Key ${FAKE_KEY}`) return refusal(401, 'Missing or invalid key')
    if (headers.get('revision') !== KLAVIYO_REVISION) return refusal(400, 'No revision')
    if (!(options?.signal instanceof AbortSignal)) throw new Error('A call with no time limit')
    const path = url.pathname.replace('/api/', '')
    this.calls.push(`${method} ${path}`)
    const instead = this.next.shift() ?? null
    if (instead === 'none') throw new TypeError('fetch failed')
    if (instead) return refusal(instead.status, instead.detail ?? 'Told to', instead.headers)
    if (method === 'GET' && path === 'profiles') return this.list(url)
    const list = /^lists\/([^/]+)\/profiles$/.exec(path)
    if (method === 'GET' && list) return this.onList(String(list[1]), url)
    if (method !== 'POST' || headers.get('content-type') !== 'application/vnd.api+json') return refusal(415, 'Not JSON:API')
    const body = JSON.parse(String(options?.body)) as Body
    const attributes = body.data.attributes
    switch (`${path} ${body.data.type}`) {
      case 'profile-subscription-bulk-create-jobs profile-subscription-bulk-create-job': {
        if (body.data.relationships?.list.data.id !== KLAVIYO_LIST || body.data.relationships.list.data.type !== 'list') return refusal(404, 'No such list')
        if ('historical_import' in attributes) return refusal(400, 'That would skip the confirming email')
        for (const person of people(attributes)) {
          if (person.attributes.subscriptions?.email.marketing.consent !== 'SUBSCRIBED') return refusal(400, 'No consent')
          const profile = this.profile(person.attributes.email)
          if (profile.news !== 'on') profile.news = 'waiting'
          Object.assign(profile, { suppressed: false, unsubscribes: [], source: attributes.custom_source })
        }
        return new Response(null, { status: 202 })
      }
      case 'profile-subscription-bulk-delete-jobs profile-subscription-bulk-delete-job': {
        for (const person of people(attributes)) {
          if (person.attributes.subscriptions?.email.marketing.consent !== 'UNSUBSCRIBED') return refusal(400, 'No consent')
          this.leaves(person.attributes.email, new Date().toISOString())
        }
        return new Response(null, { status: 202 })
      }
      case 'profile-suppression-bulk-create-jobs profile-suppression-bulk-create-job': {
        for (const person of people(attributes)) this.profile(person.attributes.email).suppressed = true
        return Response.json({ data: { type: 'profile-suppression-bulk-create-job', id: '1' } }, { status: 202 })
      }
      case 'profile-import profile': {
        const profile = this.profile(String(attributes.email))
        Object.assign(profile.properties, attributes.properties)
        for (const name of (body.data.meta as { patch_properties?: { unset?: string[] } } | undefined)?.patch_properties?.unset ?? []) delete profile.properties[name]
        return Response.json({ data: { type: 'profile', id: '1' } }, { status: 200 })
      }
      case 'events event': {
        const metric = attributes.metric as { data: { type: 'metric'; attributes: { name: string } } }
        const person = attributes.profile as { data: Person }
        const event: FakeEvent = {
          name: metric.data.attributes.name,
          email: person.data.attributes.email,
          time: String(attributes.time),
          id: String(attributes.unique_id),
          value: attributes.value as number | undefined,
          currency: attributes.value_currency as string | undefined,
          properties: attributes.properties as Record<string, unknown>,
        }
        this.profile(event.email)
        if (!this.events.some((one) => one.name === event.name && one.email === event.email && one.id === event.id)) this.events.push(event)
        return new Response(null, { status: 202 })
      }
      case 'data-privacy-deletion-jobs data-privacy-deletion-job': {
        const email = (attributes.profile as { data: Person }).data.attributes.email
        this.profiles.delete(email.toLowerCase())
        this.deleted.push(email)
        return new Response(null, { status: 202 })
      }
      default:
        return refusal(404, `No ${path} of type ${body.data.type}`)
    }
  }

  /**
   * `GET /api/lists/<id>/profiles`: who is on the list, a page at a time. Held to what Klaviyo's definition allows (revision
   * 2026-10-15): the list's own people are filtered by when they joined, or by one address (W108), and by nothing of their consent, sorted by joining alone,
   * at most 100 a page, and their subscriptions come only when asked for. One sent the confirming email isn't on it yet. One
   * who has unsubscribed is kept on it here, so that a read that trusts the list alone is caught.
   */
  private onList(list: string, url: URL): Response {
    if (list !== KLAVIYO_LIST) return refusal(404, 'A list with that id does not exist.')
    const known = new Set(['additional-fields[profile]', 'fields[profile]', 'filter', 'page[cursor]', 'page[size]', 'sort'])
    const unknown = [...url.searchParams.keys()].find((name) => !known.has(name))
    if (unknown) return refusal(400, `'${unknown}' is not a valid parameter.`)
    const given = (name: string) => (url.searchParams.get(name) ?? '').split(',').filter(Boolean)
    const fields = given('fields[profile]')
    const field = fields.find((name) => !['email', 'joined_group_at', 'subscriptions', 'created', 'updated'].includes(name))
    if (field) return refusal(400, `'${field}' is not a valid field.`)
    const sort = url.searchParams.get('sort') ?? 'joined_group_at'
    if (!/^-?joined_group_at$/.test(sort)) return refusal(400, `'${sort}' is not a valid sort field.`)
    const size = Number(url.searchParams.get('page[size]') ?? 20)
    if (!Number.isInteger(size) || size < 1 || size > 100) return refusal(400, 'Page size must be an integer between 1 and 100.')
    const filter = url.searchParams.get('filter')
    const only = filter === null ? null : (/^equals\(email,"([^"]+)"\)$/.exec(filter)?.[1] ?? null)
    const since = filter === null || only !== null ? '1970-01-01T00:00:00Z' : /^greater-or-equal\(joined_group_at,(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))\)$/.exec(filter)?.[1]
    if (!since) return refusal(400, `Invalid filter: ${filter}`)
    const there = [...this.profiles]
      .filter(([email, profile]) => profile.joined !== null && Date.parse(profile.joined) >= Date.parse(since) && (only === null || email === only.toLowerCase()))
      .sort(([, a], [, b]) => (Date.parse(String(a.joined)) - Date.parse(String(b.joined))) * (sort.startsWith('-') ? -1 : 1))
    const page = Math.min(size, this.pageSize)
    const from = Number(url.searchParams.get('page[cursor]') ?? 0)
    const next = new URL(url)
    next.searchParams.set('page[cursor]', String(from + page))
    return Response.json({
      data: there.slice(from, from + page).map(([email, profile]) => {
        const told = (one: boolean) => profile.unsubscribes.filter((left) => (left.list !== null) === one).map((left) => ({ reason: left.reason, timestamp: left.timestamp, ...(one ? { list_id: left.list } : {}) }))
        const consent = { never: 'NEVER_SUBSCRIBED', waiting: 'NEVER_SUBSCRIBED', on: 'SUBSCRIBED', off: 'UNSUBSCRIBED' }[profile.news]
        const marketing = { can_receive_email_marketing: !profile.suppressed && told(false).length === 0, consent, consent_timestamp: profile.consentAt, double_optin: profile.news === 'never' ? null : profile.doubleOptIn, suppression: told(false), list_suppressions: told(true) }
        const all = { email: profile.typed ?? email, joined_group_at: profile.joined, ...(given('additional-fields[profile]').includes('subscriptions') ? { subscriptions: { email: { marketing } } } : {}) }
        return { type: 'profile', id: email, attributes: Object.fromEntries(Object.entries(all).filter(([name]) => fields.length === 0 || name === 'joined_group_at' || fields.includes(name))) }
      }),
      links: { next: from + page < there.length ? next.toString() : null },
    })
  }

  /** `GET /api/profiles`: the one filter each read uses, a page at a time. */
  private list(url: URL): Response {
    const filter = url.searchParams.get('filter') ?? ''
    const one = /^equals\(email,"(.*)"\)$/.exec(filter)
    if (one) {
      const found = this.profiles.has(String(one[1]).toLowerCase())
      return Response.json({ data: found ? [{ type: 'profile', id: '1', attributes: { email: one[1] } }] : [], links: { next: null } })
    }
    const everything = /^greater-or-equal\(subscriptions\.email\.marketing\.suppression\.timestamp,([^)]+)\)$/.exec(filter)
    const oneList = /^and\(equals\(subscriptions\.email\.marketing\.list_suppressions\.list_id,"([^"]+)"\),greater-or-equal\(subscriptions\.email\.marketing\.list_suppressions\.timestamp,([^)]+)\)\)$/.exec(filter)
    // As the real Klaviyo answered on live, 16 Dec 2026: a list's suppressions are asked of one list at a time.
    if (!oneList && filter.includes('list_suppressions')) return refusal(400, 'You must specify a list id.')
    const since = oneList?.[2] ?? everything?.[1]
    if (!since || url.searchParams.get('additional-fields[profile]') !== 'subscriptions') return refusal(400, `Not a filter: ${filter}`)
    const asked = oneList?.[1] ?? null
    const matching = [...this.profiles].filter(([, profile]) => profile.unsubscribes.some((left) => left.list === asked && Date.parse(left.timestamp) >= Date.parse(since)))
    const from = Number(url.searchParams.get('page[cursor]') ?? 0)
    const next = new URL(url)
    next.searchParams.set('page[cursor]', String(from + this.pageSize))
    return Response.json({
      data: matching.slice(from, from + this.pageSize).map(([email, profile]) => {
        const told = (list: boolean) => profile.unsubscribes.filter((left) => (left.list !== null) === list).map((left) => ({ reason: left.reason, timestamp: left.timestamp, ...(list ? { list_id: left.list } : {}) }))
        return { type: 'profile', id: email, attributes: { email, subscriptions: { email: { marketing: { consent: 'UNSUBSCRIBED', suppression: told(false), list_suppressions: told(true) } } } } }
      }),
      links: { next: from + this.pageSize < matching.length ? next.toString() : null },
    })
  }
}

const people = (attributes: Record<string, unknown>): Person[] => (attributes.profiles as { data: Person[] }).data
const refusal = (status: number, detail: string, headers: Record<string, string> = {}): Response =>
  Response.json({ errors: [{ id: '1', status, code: 'told_to', title: 'Refused', detail }] }, { status, headers })
