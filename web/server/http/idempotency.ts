import 'server-only'
import type { Queryable } from '@/server/db'
import { ApiError } from './errors'

/**
 * Stops a double click or a retry from running a write twice. The frontend creates one key per
 * user action and sends it as Idempotency-Key.
 *
 * The first call claims the key in api_idempotency before the handler runs, and stores the
 * response after it, whether that is a success or a failure: once a handler has started, a retry
 * with the same key gets that same answer and never re-runs it. A new attempt is a new key.
 *
 * A row can stay 'in_progress' if the Worker dies part way. Its key then answers CONFLICT until
 * the row is purged, on purpose: nothing can tell how far the handler got.
 *
 * W92i (W92h "Noticed" 4), the one exception to "never re-runs it": a route that says `internalNotStored`
 * has its key's row removed, not completed, when the handler's answer is INTERNAL (a fault nobody can read
 * the outcome from, such as a COMMIT with no answer). The same press again then runs the handler again,
 * which finds the truth by its own records (releaseIdempotencyKey; route.ts).
 */

/**
 * W58b (the W45 audit's row 7; W37 review L1, W49-W54 F1): a key still in progress this long after it was claimed
 * belongs to a press whose Worker died part way: pressing again can never get its answer. The CONFLICT then says so
 * (`reason: 'key_stuck'`), so the screen tells staff to close and check instead of "press again here". Longer than any
 * press runs, so a press still at work is never called stuck.
 */
export const KEY_STUCK_MINUTES = 5
export const KEY_STUCK_MESSAGE =
  "This press started more than 5 minutes ago and never finished, so pressing again here won't get its answer. Don't do it another way yet: close this, reload the page and check what was done (and the Orders page), then tell a manager if it isn't clear."

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/
const STRIPE_STEP = /^[A-Za-z0-9_.-]{1,64}$/

export interface IdempotencyScope {
  actorType: 'staff' | 'customer' | 'public'
  actorId: string
  endpoint: string
  key: string
}

export interface StoredResponse {
  status: number
  body: unknown
}

/** The Idempotency-Key header, which an idempotent route requires. */
export function readIdempotencyKey(headers: Headers): string {
  const key = headers.get('idempotency-key')
  if (!key) {
    throw new ApiError('VALIDATION', 'This request needs an Idempotency-Key header.', { field: 'Idempotency-Key' })
  }
  if (!IDEMPOTENCY_KEY.test(key)) {
    throw new ApiError('VALIDATION', 'The Idempotency-Key header must be 16 to 128 letters, digits, hyphens or underscores.', {
      field: 'Idempotency-Key',
    })
  }
  return key
}

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value
  const source = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(source)
      .sort()
      .map((key) => [key, sortKeys(source[key])])
  )
}

export async function hashRequest(input: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableStringify(input)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A claimed key's row, and (W58b) whether it has been in progress past KEY_STUCK_MINUTES. Fixed text. */
const CLAIMED_KEY_SQL = `SELECT request_hash, status, response, http_status, created_at < now() - interval '${KEY_STUCK_MINUTES} minutes' AS stuck FROM api_idempotency
     WHERE actor_type = $1 AND actor_id = $2 AND endpoint = $3 AND key = $4`

interface IdempotencyRow {
  request_hash: string
  status: 'in_progress' | 'done'
  response: unknown
  http_status: number | null
  stuck?: boolean | null
}

/**
 * Claims the key. Returns null when this call owns it and should run the handler, or the stored
 * response when the same request has already finished. Throws CONFLICT while it is still running
 * and IDEMPOTENCY_MISMATCH when the key was used for a different request.
 */
export async function claimIdempotencyKey(
  db: Queryable,
  scope: IdempotencyScope,
  requestHash: string
): Promise<StoredResponse | null> {
  const claimed = await db.query<{ key: string }>(
    `INSERT INTO api_idempotency (actor_type, actor_id, endpoint, key, request_hash, status)
     VALUES ($1, $2, $3, $4, $5, 'in_progress')
     ON CONFLICT (actor_type, actor_id, endpoint, key) DO NOTHING
     RETURNING key`,
    [scope.actorType, scope.actorId, scope.endpoint, scope.key, requestHash]
  )
  if (claimed.length > 0) return null

  const rows = await db.query<IdempotencyRow>(CLAIMED_KEY_SQL, [scope.actorType, scope.actorId, scope.endpoint, scope.key])
  const existing = rows[0]
  if (!existing) {
    throw new ApiError('CONFLICT', 'This request is already being processed')
  }
  if (existing.request_hash !== requestHash) {
    throw new ApiError('IDEMPOTENCY_MISMATCH', 'This Idempotency-Key was already used for a different request.')
  }
  if (existing.status !== 'done' || existing.http_status === null) {
    if (existing.stuck === true) throw new ApiError('CONFLICT', KEY_STUCK_MESSAGE, { details: { reason: 'key_stuck' } })
    throw new ApiError('CONFLICT', 'This request is already being processed')
  }
  return { status: existing.http_status, body: existing.response }
}

/**
 * W89c2 (W89c review S3): whether the key has a row already (a press with it running, finished, or stopped part way),
 * read without claiming it. A route's gate (defineRoute's `gate`) runs only for a key with none, before the claim, so a
 * press the gate refuses writes nothing; a key seen before goes on to the claim as ever (its stored answer, CONFLICT or
 * IDEMPOTENCY_MISMATCH), with no second gate (its Turnstile token was redeemed by its first press).
 */
export async function idempotencyKeySeen(db: Queryable, scope: IdempotencyScope): Promise<boolean> {
  const rows = await db.query<IdempotencyRow>(CLAIMED_KEY_SQL, [scope.actorType, scope.actorId, scope.endpoint, scope.key])
  return rows.length > 0
}

/** Stores the handler's final response against the claimed key. */
export async function completeIdempotencyKey(db: Queryable, scope: IdempotencyScope, response: StoredResponse): Promise<void> {
  await db.query(
    `UPDATE api_idempotency SET status = 'done', response = $1, http_status = $2
     WHERE actor_type = $3 AND actor_id = $4 AND endpoint = $5 AND key = $6`,
    [response.body as { [key: string]: unknown }, response.status, scope.actorType, scope.actorId, scope.endpoint, scope.key]
  )
}

/**
 * W92i (W92h "Noticed" 4): lets a claimed key go, by removing its row while it is still this press's own (in progress,
 * no answer stored). For a route that says an INTERNAL answer isn't to be kept (defineRoute's `internalNotStored`): the
 * same press again then finds no row, passes the route's gate again, claims the key afresh and runs the handler, which
 * finds what the first run left by the handler's own records. Whether a row was removed.
 */
export async function releaseIdempotencyKey(db: Queryable, scope: IdempotencyScope): Promise<boolean> {
  const rows = await db.query<{ key: string }>(
    `DELETE FROM api_idempotency
     WHERE actor_type = $1 AND actor_id = $2 AND endpoint = $3 AND key = $4 AND status = 'in_progress'
     RETURNING key`,
    [scope.actorType, scope.actorId, scope.endpoint, scope.key]
  )
  return rows.length > 0
}

/**
 * The idempotency key for one Stripe call. It is built from the id of the record written before
 * the call (the order, or a pending change's row), never from the request's Idempotency-Key: a
 * new request key after a crash must still reach the same Stripe key, or the customer could be
 * charged twice. `step` tells the calls for one record apart (e.g. 'charge', 'refund-charge').
 */
export function stripeIdempotencyKey(recordId: string, step: string): string {
  if (!STRIPE_STEP.test(step)) throw new Error(`Invalid Stripe idempotency step: ${step}`)
  return `${recordId}:${step}`
}

/** W14 (W11-9, W11 review L2): how long a stored answer keeps a client secret: the pending window (Q14). */
export const CLIENT_SECRET_WINDOW_MINUTES = 15

/**
 * Stripe asks that a client secret isn't kept. A stored answer keeps one (the reader's intent on the order
 * route, the setup intent's) only so that a press whose answer was lost gets it back with the same key; after
 * the pending window the intent is cancelled or finished (reconcile), so the secret is taken out of the stored
 * answer. The scheduled run calls this every 5 minutes; the rows themselves are purged after 7 days.
 *
 * W134: no staff answer holds a secret any more (the card reader is asked by id). The staff endpoints stay in the list for
 * the answers stored before that Worker went out.
 */
export async function pruneClientSecrets(db: Queryable): Promise<number> {
  const rows = await db.query<{ key: string }>(
    `UPDATE api_idempotency
        SET response = response #- '{data,pendingReaderPayment,clientSecret}' #- '{data,clientSecret}' #- '{data,payment,clientSecret}'
      WHERE (endpoint IN ('POST /api/v1/staff/orders', 'POST /api/v1/staff/terminal/setup-intents')
             -- W19: Settle on the reader keeps its intent's secret in its stored answer too; W20: so does Add Guest;
             -- W92lmn: so does Move.
             OR endpoint LIKE 'POST /api/v1/staff/bookings/%/settle'
             OR endpoint LIKE 'POST /api/v1/staff/bookings/%/guests'
             OR endpoint LIKE 'POST /api/v1/staff/bookings/%/move'
             -- W89c: the website's order keeps its PaymentIntent's secret too (data, payment, clientSecret).
             -- W92h: the account's card-save keeps its SetupIntent's (data, clientSecret).
             OR endpoint IN ('POST /api/v1/customer/orders', 'POST /api/v1/shop/orders', 'POST /api/v1/customer/card/setup')
             -- W92lmn (the W92k review's item 5): a customer's own booking change keeps its PaymentIntent's, as their order does.
             OR endpoint LIKE 'POST /api/v1/customer/bookings/%/addons'
             OR endpoint LIKE 'POST /api/v1/customer/bookings/%/guests'
             OR endpoint LIKE 'POST /api/v1/customer/bookings/%/move'
             OR endpoint LIKE 'POST /api/v1/customer/bookings/%/settle')
        AND created_at < now() - make_interval(mins => $1)
        AND (response #> '{data,pendingReaderPayment,clientSecret}' IS NOT NULL OR response #> '{data,clientSecret}' IS NOT NULL
             OR response #> '{data,payment,clientSecret}' IS NOT NULL)
      RETURNING key`,
    [CLIENT_SECRET_WINDOW_MINUTES]
  )
  return rows.length
}
