// Brief W89f item 3 (WQ98 amended; W89a plan 6.4, 10.4): the Worker's emails go out through Resend's API, from the
// Worker's own sending-only key, never from the browser. One POST per email with Resend's Idempotency-Key header set to
// the outbox row's key (drain.ts). Plain fetch, not Resend's SDK: one request and its answer, with a time limit, and a
// test can hand in its own fetch. Under vitest no real fetch can be used at all (no test sends a real email).
//
// The settings are the Worker's environment (the routes' process.env; the 5-minute schedule's own env, which has no
// process.env: server/scheduled.ts), each named here:
//  - RESEND_API_KEY (secret): a sending-only key. Unset: nothing is sent; the rows wait in the outbox.
//  - EMAIL_FROM: who it is from. Unset: Resend's test sender (`onboarding@resend.dev`), which delivers only to the
//    Resend account owner's own address until the client's domain is set up (WQ98 amended).
//  - EMAIL_REPLY_TO: the club's address, which replies go to and Get help with this order writes to (L23).
//  - STAFF_ORDERS_EMAIL: where the staff's "new order to fulfil" goes.
//  - EMAIL_SITE_URL: the site's origin for links and pictures. Unset: the live domain (lib/site.ts); the preview sets
//    its own so its links open the preview.
//  - LINK_SIGNING_SECRET (secret, W89c): the order's and the waivers' links. Read by the routes' own reader
//    (server/http/link-token.ts `readLinkSecret`, W90d2), so the emails and the routes always hold the same key.
//  - NEXT_PUBLIC_SANITY_PROJECT_ID and NEXT_PUBLIC_SANITY_DATASET (W89f2): where the cards' pictures are read. A route
//    has them (Next writes them into its build); the schedule only when they are set as Worker variables too. Unset:
//    the email goes with its picture boxes empty.
import 'server-only'
import { SITE_URL } from '@/lib/site'
import type { Db } from '@/server/db'
import { readLinkSecret } from '@/server/http/link-token'
import { drainOutbox, type DrainConfig, type DrainResult, type EmailSender, type SendRequest, type SendResult } from '@/server/rules/email/drain'
import type { OutboxFilter } from '@/server/rules/email/outbox'

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'

/** Resend's test sender (WQ98 amended): until the client's DNS is done it delivers only to the account owner. */
export const RESEND_TEST_SENDER = 'The Paddock Wellness Club <onboarding@resend.dev>'

/** How long one send may take before it counts as no answer (the next try, under the same key, sends nothing twice). */
export const RESEND_TIMEOUT_MS = 10_000

/** Resend's refusals that will never change for this email: given up at once and listed. */
const FOR_GOOD: ReadonlySet<string> = new Set(['validation_error', 'invalid_from_address', 'missing_required_field', 'invalid_parameter', 'invalid_attachment'])

/**
 * A file's text as Resend takes it, in one step. W92o3 (S6): built up a character at a time, the copy of a long visit
 * history took more memory than the Worker is given (128 MB), which stopped it part way.
 */
const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')

/** The sender for Resend's API. `fetch` given by tests only; under vitest the real one is refused. */
export function resendSender(options: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number }): EmailSender {
  if (!options.fetch && process.env.VITEST) throw new Error('No real email is sent from a test: give resendSender a fetch.')
  const send = options.fetch ?? globalThis.fetch.bind(globalThis)
  return {
    async send(request: SendRequest): Promise<SendResult> {
      const response = await send(RESEND_EMAILS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': request.key,
          'User-Agent': 'paddock-worker',
        },
        body: JSON.stringify({
          from: request.from,
          to: [request.to],
          subject: request.subject,
          html: request.html,
          text: request.text,
          ...(request.replyTo ? { reply_to: request.replyTo } : {}),
          ...(request.attachments.length > 0
            ? { attachments: request.attachments.map((file) => ({ filename: file.filename, content: base64(file.content), content_type: file.contentType })) }
            : {}),
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? RESEND_TIMEOUT_MS),
      })
      let body: { id?: unknown; name?: unknown; message?: unknown } = {}
      try {
        body = (await response.json()) as typeof body
      } catch {
        // No JSON: the status says enough.
      }
      const name = typeof body.name === 'string' ? body.name : ''
      const message = typeof body.message === 'string' ? body.message : ''
      if (response.ok && typeof body.id === 'string') return { outcome: 'sent', id: body.id }
      if (response.status === 409 && name === 'invalid_idempotent_request') return { outcome: 'sent_before', detail: message || name }
      if (response.status === 409 && name === 'concurrent_idempotent_requests') return { outcome: 'busy', detail: message || name }
      const error = `Resend ${response.status}${name ? ` ${name}` : ''}${message ? `: ${message}` : ''}`
      return { outcome: 'failed', error, retry: !FOR_GOOD.has(name) }
    },
  }
}

/** The environment's email settings, as named above. */
export interface EmailEnv {
  RESEND_API_KEY?: string | undefined
  EMAIL_FROM?: string | undefined
  EMAIL_REPLY_TO?: string | undefined
  STAFF_ORDERS_EMAIL?: string | undefined
  EMAIL_SITE_URL?: string | undefined
  LINK_SIGNING_SECRET?: string | undefined
  NEXT_PUBLIC_SANITY_PROJECT_ID?: string | undefined
  NEXT_PUBLIC_SANITY_DATASET?: string | undefined
}

const given = (value: string | undefined): string | null => (value && value.trim() !== '' ? value.trim() : null)

/** An https origin with no path ("https://example.co.uk"); anything else is the live domain. */
function siteOrigin(value: string | undefined): string {
  const text = given(value)
  if (!text) return SITE_URL
  try {
    const url = new URL(text)
    return url.protocol === 'https:' ? url.origin : SITE_URL
  } catch {
    return SITE_URL
  }
}

/** What sending needs from the environment; null when the Resend key isn't set (nothing can be sent). */
export function emailSettings(env: EmailEnv): { apiKey: string; config: DrainConfig } | null {
  const apiKey = given(env.RESEND_API_KEY)
  if (!apiKey) return null
  const projectId = given(env.NEXT_PUBLIC_SANITY_PROJECT_ID)
  const dataset = given(env.NEXT_PUBLIC_SANITY_DATASET)
  return {
    apiKey,
    config: {
      from: given(env.EMAIL_FROM) ?? RESEND_TEST_SENDER,
      site: siteOrigin(env.EMAIL_SITE_URL),
      // W90d2: read as the routes read it (the one reader), so a link an email carries is one a route opens.
      linkSecret: readLinkSecret(env.LINK_SIGNING_SECRET),
      clubAddress: given(env.EMAIL_REPLY_TO),
      staffAddress: given(env.STAFF_ORDERS_EMAIL),
      sanity: projectId && dataset ? { projectId, dataset } : null,
    },
  }
}

/** The settings as a request's process.env holds them (OpenNext copies the Worker's env there for requests). */
export function processEmailEnv(): EmailEnv {
  const env = process.env
  return {
    RESEND_API_KEY: env.RESEND_API_KEY,
    EMAIL_FROM: env.EMAIL_FROM,
    EMAIL_REPLY_TO: env.EMAIL_REPLY_TO,
    STAFF_ORDERS_EMAIL: env.STAFF_ORDERS_EMAIL,
    EMAIL_SITE_URL: env.EMAIL_SITE_URL,
    LINK_SIGNING_SECRET: env.LINK_SIGNING_SECRET,
    // Written out in full, so Next's build puts the values in (it does for `process.env.NEXT_PUBLIC_…` only).
    NEXT_PUBLIC_SANITY_PROJECT_ID: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID,
    NEXT_PUBLIC_SANITY_DATASET: process.env.NEXT_PUBLIC_SANITY_DATASET,
  }
}

/** How many of one press's rows are sent straight away (an order's: its confirmation, its guests, a gift card...). */
export const SEND_NOW_LIMIT = 20
/** How long a press waits on its emails before it answers, and on any one of them: the rest are the schedule's. */
export const SEND_NOW_BUDGET_MS = 6_000
export const SEND_NOW_TIMEOUT_MS = 5_000

/**
 * After the transaction that wrote them commits: the rows of one order (or one key) sent now, so the customer has
 * their emails within seconds. Never throws and never holds the answer up for long: anything not sent here (no key, a
 * failure, more rows than SEND_NOW_LIMIT) is sent by the 5-minute schedule.
 */
export async function sendOwedEmailsNow(db: Db, filter: OutboxFilter, deps: { env?: EmailEnv; sender?: EmailSender; log?: (entry: Record<string, unknown>) => void } = {}): Promise<DrainResult | null> {
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)))
  try {
    const settings = emailSettings(deps.env ?? processEmailEnv())
    if (!settings) return null
    const sender = deps.sender ?? resendSender({ apiKey: settings.apiKey, timeoutMs: SEND_NOW_TIMEOUT_MS })
    const result = await drainOutbox(db, sender, settings.config, { filter, limit: SEND_NOW_LIMIT, deadline: Date.now() + SEND_NOW_BUDGET_MS })
    if (result.failed > 0) log({ event: 'email.send_now', ...result })
    return result
  } catch (err) {
    log({ event: 'email.send_now_failed', error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    return null
  }
}
