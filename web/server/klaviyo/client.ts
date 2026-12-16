// Brief W106 (part 3): Klaviyo, as the Worker talks to it. Every call to Klaviyo is in this file, from the Worker's own
// private key (KLAVIYO_PRIVATE_KEY, a secret), never from the browser: the site carries no Klaviyo script. Plain fetch, as
// server/email/resend.ts, with a time limit; a test hands in its own fetch, and under vitest no real one can be used at all.
//
// What the calls do (Klaviyo's API, revision 2026-10-15):
//  - `subscribe`: the address onto the club's list. The list is double opt-in, so Klaviyo emails them to confirm, and they
//    are on it once they do. An earlier unsubscribe of theirs is lifted.
//  - `unsubscribe`: no marketing email from Klaviyo at all. Asked without naming the list: naming it would only take them
//    off that one, and somebody who hasn't confirmed yet isn't on it.
//  - `suppress`: never to be emailed. Klaviyo makes a profile for an address it doesn't know, so ask `known` first.
//  - `setProperties`: the birthday. Never subscribes anybody.
//  - `event`: something a customer did. `uniqueId` sent twice for the same profile and event is recorded once.
//  - `requestDeletion`: the profile and everything on it, deleted for good. Klaviyo does it within days, by itself.
//  - `unsubscribesSince`: who unsubscribed, or marked an email as spam, on or after a moment.
//  - `confirmedSince`: who is on the list because they pressed the link in the email that asks them to confirm (W107), of
//    those who joined it on or after a moment. Klaviyo can't be asked for them by their consent, only for who joined when,
//    so each one's consent is looked at here: subscribed, by double opt-in, and not gone since. Somebody staff added to the
//    list, or imported, never confirmed anything and isn't one of them.
//  - `confirmedAt`: the same of one address, however long ago it joined (W108): when, or null. The list's own people can be
//    asked for by their address too.
//
// How a call went says what to do about it: `again` (it may work later) and `stop` (nothing else will work now either: no
// answer, too many calls, or the key refused). The error's words are Klaviyo's, with any address taken out, so they can be
// logged; the key is in no error.
import 'server-only'

export const KLAVIYO_API = 'https://a.klaviyo.com'
export const KLAVIYO_REVISION = '2026-10-15'
/** The club's one list, "Email List" (double opt-in). Its id is not a secret. */
export const KLAVIYO_LIST = 'SzMHJt'

/** How long one call may take before it counts as no answer. */
export const KLAVIYO_TIMEOUT_MS = 10_000
/** How many pages of people one read takes at most (100 each). More than that fails the read, and the run says so. */
const MOST_PAGES = 50

export type KlaviyoRefusal = {
  ok: false
  /** Whether the same call may work later. */
  again: boolean
  /** Whether no other call is worth making now. */
  stop: boolean
  error: string
  /** How long Klaviyo asked us to wait. */
  waitSeconds?: number
}
export type KlaviyoAnswer<T = null> = { ok: true; data: T } | KlaviyoRefusal

export interface KlaviyoEvent {
  name: string
  email: string
  /** When it happened, ISO. */
  time: string
  uniqueId: string
  properties: Record<string, unknown>
  /** In pounds. */
  value?: number
}

/** Somebody who unsubscribed, or who confirmed a sign-up. */
export interface KlaviyoPerson {
  email: string
  /** When, ISO. */
  at: string
}

export interface KlaviyoClient {
  subscribe(email: string, source: string): Promise<KlaviyoAnswer>
  unsubscribe(email: string): Promise<KlaviyoAnswer>
  suppress(email: string): Promise<KlaviyoAnswer>
  setProperties(email: string, change: { set?: Record<string, string | boolean>; unset?: string[] }): Promise<KlaviyoAnswer>
  event(event: KlaviyoEvent): Promise<KlaviyoAnswer>
  known(email: string): Promise<KlaviyoAnswer<boolean>>
  requestDeletion(email: string): Promise<KlaviyoAnswer>
  unsubscribesSince(since: string): Promise<KlaviyoAnswer<KlaviyoPerson[]>>
  confirmedSince(since: string): Promise<KlaviyoAnswer<KlaviyoPerson[]>>
  confirmedAt(email: string): Promise<KlaviyoAnswer<string | null>>
}

/** The private key as the environment holds it; null when there is none (nothing is sent to Klaviyo or read from it). */
export function klaviyoKey(env: { KLAVIYO_PRIVATE_KEY?: string | undefined }): string | null {
  return env.KLAVIYO_PRIVATE_KEY?.trim() || null
}

const DONE: KlaviyoAnswer = { ok: true, data: null }

/** An error's words with any address, and the key, taken out, so they can be logged. */
const withoutPrivate = (words: string, apiKey: string): string => words.replaceAll(apiKey, '[key]').replace(/[^\s"'<>(),]+@[^\s"'<>(),]+/g, '[address]').slice(0, 300)

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A profile as the subscribe and unsubscribe calls take one. */
const consenting = (email: string, consent: 'SUBSCRIBED' | 'UNSUBSCRIBED') => ({ type: 'profile', attributes: { email, subscriptions: { email: { marketing: { consent } } } } })

/** The reasons on a profile that are the person's own doing. A bounce or staff's own suppression says nothing about consent. */
const THEIR_OWN = new Set(['UNSUBSCRIBE', 'SPAM_COMPLAINT'])

/** What a profile says of itself, and of its consent to marketing emails. */
function read(profile: unknown): { attributes: Record<string, unknown>; marketing: Record<string, unknown> } {
  const attributes = record(record(profile).attributes)
  return { attributes, marketing: record(record(record(attributes.subscriptions).email).marketing) }
}

/** When somebody last left, of what a profile says; null when they didn't, or not since then. */
function lastLeft(profile: unknown, since: number): KlaviyoPerson | null {
  const { attributes, marketing } = read(profile)
  const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : [])
  const left = [...list(marketing.suppression), ...list(marketing.list_suppressions).filter((one) => one.list_id === KLAVIYO_LIST)]
    .filter((one) => THEIR_OWN.has(text(one.reason)) && Date.parse(text(one.timestamp)) >= since)
    .map((one) => text(one.timestamp))
    .sort((a, b) => Date.parse(b) - Date.parse(a))
  const email = text(attributes.email)
  return left[0] && email ? { email, at: left[0] } : null
}

/** When somebody on the list confirmed, of what a profile says: the later of joining it and their consent. Null when they never did, or have left since. */
function confirmed(profile: unknown): KlaviyoPerson | null {
  const { attributes, marketing } = read(profile)
  // Klaviyo's `double_optin` is true only for somebody who was sent the email that asks them to confirm, and did.
  if (marketing.consent !== 'SUBSCRIBED' || marketing.double_optin !== true) return null
  const at = [text(attributes.joined_group_at), text(marketing.consent_timestamp)].filter((one) => !Number.isNaN(Date.parse(one))).sort((a, b) => Date.parse(b) - Date.parse(a))[0]
  const email = text(attributes.email)
  return at && email && !lastLeft(profile, Date.parse(at)) ? { email, at } : null
}

/** The client for Klaviyo's API. `fetch` given by tests only; under vitest the real one is refused. */
export function klaviyoClient(options: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number }): KlaviyoClient {
  if (!options.fetch && process.env.VITEST) throw new Error('No real Klaviyo is asked from a test: give klaviyoClient a fetch.')
  const send = options.fetch ?? globalThis.fetch.bind(globalThis)

  async function call(address: string, body?: unknown): Promise<KlaviyoAnswer<unknown>> {
    let response: Response
    try {
      response = await send(address, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Klaviyo-API-Key ${options.apiKey}`,
          revision: KLAVIYO_REVISION,
          Accept: 'application/vnd.api+json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/vnd.api+json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? KLAVIYO_TIMEOUT_MS),
      })
    } catch (err) {
      return { ok: false, again: true, stop: true, error: `No answer from Klaviyo: ${withoutPrivate(err instanceof Error ? `${err.name}: ${err.message}` : String(err), options.apiKey)}` }
    }
    const answer: unknown = await response.json().catch(() => null)
    if (response.ok) return { ok: true, data: answer }
    const errors = record(answer).errors
    const first = record(Array.isArray(errors) ? errors[0] : null)
    const error = `Klaviyo ${response.status}${text(first.code) ? ` ${text(first.code)}` : ''}${text(first.detail) ? `: ${withoutPrivate(text(first.detail), options.apiKey)}` : ''}`
    const wait = Number(response.headers.get('retry-after') ?? '')
    // 401 and 403 are the key's: nothing else goes either, and everything does once it is put right.
    const stop = response.status === 429 || response.status === 401 || response.status === 403 || response.status >= 500
    return { ok: false, again: stop, stop, error, ...(wait > 0 ? { waitSeconds: wait } : {}) }
  }

  const post = async (path: string, type: string, attributes: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<KlaviyoAnswer> => {
    const answer = await call(`${KLAVIYO_API}/api/${path}`, { data: { type, attributes, ...more } })
    return answer.ok ? DONE : answer
  }

  /** Everyone `filter` finds (of everybody, or of a list's people), a page at a time. The next page's address is Klaviyo's own, and followed nowhere else. */
  async function profiles(filter: string, sort: string, path = 'profiles', fields = 'email,subscriptions'): Promise<KlaviyoAnswer<unknown[]>> {
    const first = new URL(`${KLAVIYO_API}/api/${path}`)
    for (const [name, value] of [['additional-fields[profile]', 'subscriptions'], ['fields[profile]', fields], ['filter', filter], ['sort', sort], ['page[size]', '100']] as const) first.searchParams.set(name, value)
    const found: unknown[] = []
    let next: string | null = first.toString()
    for (let page = 0; next !== null; page += 1) {
      if (page >= MOST_PAGES) return { ok: false, again: true, stop: false, error: `Klaviyo has more than ${MOST_PAGES} pages of people to read` }
      if (new URL(next).origin !== KLAVIYO_API) return { ok: false, again: true, stop: false, error: "Klaviyo's next page is not at Klaviyo" }
      const answer = await call(next)
      if (!answer.ok) return answer
      const body = record(answer.data)
      if (!Array.isArray(body.data)) return { ok: false, again: true, stop: false, error: 'Klaviyo answered with no list of people' }
      found.push(...(body.data as unknown[]))
      next = text(record(body.links).next) || null
    }
    return { ok: true, data: found }
  }

  /** Who `filter` finds of the people on the club's list, as each stands now: null for one who never confirmed, or has left. */
  const onTheList = async (filter: string): Promise<KlaviyoAnswer<(KlaviyoPerson | null)[]>> => {
    const answer = await profiles(filter, 'joined_group_at', `lists/${KLAVIYO_LIST}/profiles`, 'email,joined_group_at,subscriptions')
    return answer.ok ? { ok: true, data: answer.data.map(confirmed) } : answer
  }

  return {
    subscribe: (email, source) =>
      post('profile-subscription-bulk-create-jobs', 'profile-subscription-bulk-create-job', { custom_source: source, profiles: { data: [consenting(email, 'SUBSCRIBED')] } }, { relationships: { list: { data: { type: 'list', id: KLAVIYO_LIST } } } }),
    unsubscribe: (email) => post('profile-subscription-bulk-delete-jobs', 'profile-subscription-bulk-delete-job', { profiles: { data: [consenting(email, 'UNSUBSCRIBED')] } }),
    suppress: (email) => post('profile-suppression-bulk-create-jobs', 'profile-suppression-bulk-create-job', { profiles: { data: [{ type: 'profile', attributes: { email } }] } }),
    setProperties: (email, { set = {}, unset = [] }) => post('profile-import', 'profile', { email, properties: set }, unset.length > 0 ? { meta: { patch_properties: { unset } } } : {}),
    event: ({ name, email, time, uniqueId, properties, value }) =>
      post('events', 'event', {
        properties,
        time,
        unique_id: uniqueId,
        ...(value === undefined ? {} : { value, value_currency: 'GBP' }),
        metric: { data: { type: 'metric', attributes: { name } } },
        profile: { data: { type: 'profile', attributes: { email } } },
      }),
    async known(email) {
      const address = new URL(`${KLAVIYO_API}/api/profiles`)
      address.searchParams.set('fields[profile]', 'email')
      address.searchParams.set('filter', `equals(email,${JSON.stringify(email)})`)
      const answer = await call(address.toString())
      if (!answer.ok) return answer
      const found = record(answer.data).data
      return Array.isArray(found) ? { ok: true, data: found.length > 0 } : { ok: false, again: true, stop: false, error: 'Klaviyo answered with no list of people' }
    },
    requestDeletion: (email) => post('data-privacy-deletion-jobs', 'data-privacy-deletion-job', { profile: { data: { type: 'profile', attributes: { email } } } }),
    async unsubscribesSince(since) {
      const last = new Map<string, KlaviyoPerson>()
      const marketing = 'subscriptions.email.marketing'
      for (const where of ['suppression', 'list_suppressions'] as const) {
        const field = `${marketing}.${where}.timestamp`
        const recent = `greater-or-equal(${field},${since})`
        // Klaviyo answers about a list's own only when the list is named ("You must specify a list id.": the first run on live).
        const answer = await profiles(where === 'suppression' ? recent : `and(equals(${marketing}.list_suppressions.list_id,"${KLAVIYO_LIST}"),${recent})`, field)
        if (!answer.ok) return answer
        for (const profile of answer.data) {
          const left = lastLeft(profile, Date.parse(since))
          const before = left ? last.get(left.email.toLowerCase()) : undefined
          if (left && (!before || Date.parse(left.at) > Date.parse(before.at))) last.set(left.email.toLowerCase(), left)
        }
      }
      return { ok: true, data: [...last.values()] }
    },
    async confirmedSince(since) {
      const answer = await onTheList(`greater-or-equal(joined_group_at,${since})`)
      return answer.ok ? { ok: true, data: answer.data.filter((one) => one !== null) } : answer
    },
    async confirmedAt(email) {
      const answer = await onTheList(`equals(email,${JSON.stringify(email)})`)
      if (!answer.ok) return answer
      return { ok: true, data: answer.data.find((one) => one?.email.trim().toLowerCase() === email.trim().toLowerCase())?.at ?? null }
    },
  }
}
