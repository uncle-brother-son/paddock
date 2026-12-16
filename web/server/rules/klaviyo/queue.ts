// Brief W106 (part 3): sending what `klaviyo_outbox` owes: a newsletter sign-up, an order's events, a closed account's
// removal. As the emails' outbox (email/drain.ts): each row is claimed first, one at a time, so two runs never send the
// same one, and how it went is written on it. A sign-up and an order are given up after 7 days, or at once when Klaviyo
// will never take them; a removal never is. Orders go last: somebody waiting to be put on the list, or taken out, is first.
import 'server-only'
import type { Db } from '@/server/db'
import type { KlaviyoClient, KlaviyoRefusal } from '@/server/klaviyo/client'
import { takeOut } from './closed'
import { ORDER_DAYS, sendOrder } from './orders'
import { CLAIM, mayGoOn, waitMinutes, type Budget, type Failure } from './shared'

/** Where a newsletter sign-up came from, as Klaviyo shows it on the profile. */
const FOOTER = 'Website footer'
/** The longest wait between tries, in minutes. */
const LONGEST_WAIT = 6 * 60
const REMOVAL_WAIT = 24 * 60
/** How long after a closed account is unsubscribed its deletion is asked for (closed.ts says why). */
const DELETE_AFTER = 15

const OWED = 'num_nonnulls(sent_at, skipped_reason, given_up_at) = 0'
const CLAIM_SQL = `
UPDATE klaviyo_outbox
   SET attempts = attempts + 1, claimed_until = now() + ${CLAIM}
 WHERE id = (SELECT id FROM klaviyo_outbox
              WHERE ${OWED} AND next_attempt_at <= now() AND (claimed_until IS NULL OR claimed_until <= now()) AND ($1::uuid IS NULL OR id = $1::uuid)
              ORDER BY (kind = 'order'), next_attempt_at, created_at
              LIMIT 1
              FOR UPDATE SKIP LOCKED)
RETURNING id, kind, order_id, emails, step, attempts, created_at < now() - ${ORDER_DAYS} AS too_old`
const SENT_SQL = "UPDATE klaviyo_outbox SET sent_at = now(), last_error = NULL, claimed_until = NULL, emails = CASE WHEN kind = 'remove' THEN '{}' ELSE emails END WHERE id = $1::uuid"
const SKIPPED_SQL = 'UPDATE klaviyo_outbox SET skipped_reason = $2::text, claimed_until = NULL WHERE id = $1::uuid'
const GIVEN_UP_SQL = 'UPDATE klaviyo_outbox SET given_up_at = now(), last_error = COALESCE($2::text, last_error), claimed_until = NULL WHERE id = $1::uuid'
const LATER_SQL = "UPDATE klaviyo_outbox SET last_error = $2::text, next_attempt_at = now() + $3::int * interval '1 minute', claimed_until = NULL WHERE id = $1::uuid"
const TO_DELETE_SQL = "UPDATE klaviyo_outbox SET step = 'delete', emails = $2::text[], attempts = 0, last_error = NULL, next_attempt_at = now() + $3::int * interval '1 minute', claimed_until = NULL WHERE id = $1::uuid"
const CLEAR_SQL = `UPDATE klaviyo_outbox SET emails = '{}' WHERE kind = 'newsletter' AND emails <> '{}' AND NOT ${OWED} AND created_at < now() - interval '2 days'`

interface OwedRow {
  id: string
  kind: 'newsletter' | 'order' | 'remove'
  order_id: string | null
  emails: string[]
  step: string | null
  attempts: number
  too_old: boolean
}

type Went = { sent: true } | { skip: string } | { toDelete: string[] } | KlaviyoRefusal

async function send(db: Db, client: KlaviyoClient, row: OwedRow): Promise<Went> {
  if (row.kind === 'order') return row.order_id ? sendOrder(db, client, row.order_id) : { skip: 'no_order' }
  if (row.kind === 'remove') return takeOut(db, client, row)
  const [email] = row.emails
  if (!email) return { skip: 'no_address' }
  const answer = await client.subscribe(email, FOOTER)
  return answer.ok ? { sent: true } : answer
}

export type Outcome = { outcome: 'sent' | 'skipped' | 'waiting' } | { outcome: 'given_up' | 'failed'; failure: Failure; stop: boolean }

/** Sends one owed row (the one named, or the next) and writes down how it went; null when none is due. */
export async function sendNext(db: Db, client: KlaviyoClient, id: string | null = null): Promise<Outcome | null> {
  const [row] = await db.query<OwedRow>(CLAIM_SQL, [id])
  if (!row) return null
  const never = row.kind === 'remove'
  if (row.too_old && !never) {
    await db.query(GIVEN_UP_SQL, [row.id, null])
    return { outcome: 'given_up', failure: { what: row.kind, error: 'Not sent in 7 days' }, stop: false }
  }
  const went = await send(db, client, row)
  if ('sent' in went || ('toDelete' in went && went.toDelete.length === 0)) {
    await db.query(SENT_SQL, [row.id])
    return { outcome: 'sent' }
  }
  if ('skip' in went) {
    await db.query(SKIPPED_SQL, [row.id, went.skip])
    return { outcome: 'skipped' }
  }
  if ('toDelete' in went) {
    await db.query(TO_DELETE_SQL, [row.id, went.toDelete, DELETE_AFTER])
    return { outcome: 'waiting' }
  }
  const failure: Failure = { what: row.kind, error: went.error }
  if (!went.again && !never) {
    await db.query(GIVEN_UP_SQL, [row.id, went.error])
    return { outcome: 'given_up', failure, stop: went.stop }
  }
  await db.query(LATER_SQL, [row.id, went.error, waitMinutes(row.attempts, never ? REMOVAL_WAIT : LONGEST_WAIT, went.waitSeconds)])
  return { outcome: 'failed', failure, stop: went.stop }
}

/** Sends what is owed until nothing is due, the run's time is up, or Klaviyo says to stop. */
export async function sendOwed(db: Db, client: KlaviyoClient, budget: Budget): Promise<{ sent: number; skipped: number; givenUp: number; failed: Failure[] }> {
  const result = { sent: 0, skipped: 0, givenUp: 0, failed: [] as Failure[] }
  while (mayGoOn(budget)) {
    budget.left -= 1
    const went = await sendNext(db, client)
    if (!went) break
    if (went.outcome === 'sent') result.sent += 1
    if (went.outcome === 'skipped') result.skipped += 1
    if (went.outcome === 'given_up') result.givenUp += 1
    if ('failure' in went) {
      result.failed.push(went.failure)
      if (went.stop) break
    }
  }
  return result
}

/** A sign-up's address is kept 2 days, for the day's count of it (newsletter.ts), and then cleared. */
export const clearSignUps = (db: Db): Promise<unknown> => db.query(CLEAR_SQL)
