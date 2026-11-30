// Brief W89f item 3 (L13; WQ98 amended): sending what the outbox owes. Run straight after the transaction that wrote
// the rows commits (the routes: drainAfterCommit in server/email/send-now.ts) and by the 5-minute schedule
// (server/scheduled.ts), so a send that fails, or a Worker that stops mid-send, is picked up again.
//
// Each row is claimed first (outbox.ts: never two senders on one row), made into its email (compose.ts), and sent with
// Resend's Idempotency-Key = the row's key, so a try whose answer was lost and is made again sends nothing more
// (Resend keeps a key 24 hours; every retry here falls well inside them). How it went is recorded on the row:
//  - sent (Resend's id), or Resend saying the key was used on a request already (`sent_before`): that try's email went;
//  - nothing to send (the composer's `skip`): ended, never listed;
//  - Resend busy with the same key, or no answer: let go and tried again a minute later, not counted;
//  - anything else: a failed try, tried again later, and given up after EMAIL_MAX_ATTEMPTS (or at once for an email
//    Resend refuses for good, as an address that isn't one), when staff see it on the stuck list.
// A fault never stops the run: each row's own outcome is recorded and the next row is tried.
import 'server-only'
import type { Db } from '@/server/db'
import { composeEmail, type Attachment, type EmailConfig } from './compose'
import { claimOwedEmails, markEmailFailed, markEmailSent, markEmailSkipped, releaseEmail, type OutboxFilter } from './outbox'

/** One email for the sender: its key is Resend's Idempotency-Key. */
export interface SendRequest {
  key: string
  from: string
  replyTo: string | null
  to: string
  subject: string
  html: string
  text: string
  attachments: Attachment[]
}

/** How a send went, as the sender read Resend's answer. */
export type SendResult =
  | { outcome: 'sent'; id: string }
  /** Resend: this key was used on a request already (within its 24 hours), so that request's email went. */
  | { outcome: 'sent_before'; detail: string }
  /** Resend is still sending a request with this key, or it didn't answer: try again soon. */
  | { outcome: 'busy'; detail: string }
  /** Refused: `retry` false for a refusal that will never change (an address that isn't one). */
  | { outcome: 'failed'; error: string; retry: boolean }

export interface EmailSender {
  send(request: SendRequest): Promise<SendResult>
}

/** What sending needs beyond the composer's settings: who it is from (the test sender until the client's DNS, WQ98). */
export interface DrainConfig extends EmailConfig {
  from: string
}

export interface DrainResult {
  claimed: number
  sent: number
  skipped: number
  failed: number
  givenUp: number
  busy: number
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/**
 * Sends up to `limit` owed rows (those of one order, one key, or any), each once. The schedule passes its own limit and
 * runs again 5 minutes later for the rest. Past `deadline` (ms; a route's answer shouldn't wait on Resend) the rows not
 * yet sent are let go, not counted, for the schedule.
 */
export async function drainOutbox(db: Db, sender: EmailSender, config: DrainConfig, options: { filter: OutboxFilter; limit: number; deadline?: number; now?: () => number }): Promise<DrainResult> {
  const now = options.now ?? Date.now
  const result: DrainResult = { claimed: 0, sent: 0, skipped: 0, failed: 0, givenUp: 0, busy: 0 }
  const rows = await claimOwedEmails(db, options.filter, options.limit)
  result.claimed = rows.length
  for (const row of rows) {
    if (options.deadline !== undefined && now() > options.deadline) {
      await releaseEmail(db, row.id, 'Left for the schedule: the press that owed it ran out of time.')
      result.busy += 1
      continue
    }
    try {
      const composed = await composeEmail(db, row, config)
      if (composed.kind === 'skip') {
        await markEmailSkipped(db, row.id, composed.reason)
        result.skipped += 1
        continue
      }
      if (composed.kind === 'fault') {
        const { givenUp } = await markEmailFailed(db, row, composed.error, { retry: composed.retry })
        result.failed += 1
        if (givenUp) result.givenUp += 1
        continue
      }
      let sent: SendResult
      try {
        sent = await sender.send({ key: row.key, from: config.from, replyTo: config.clubAddress, ...composed.email })
      } catch (err) {
        // No answer: Resend may have it. The same key next time sends nothing more if it did.
        sent = { outcome: 'failed', error: `No answer from Resend: ${explain(err)}`, retry: true }
      }
      if (sent.outcome === 'sent') {
        await markEmailSent(db, row.id, sent.id)
        result.sent += 1
      } else if (sent.outcome === 'sent_before') {
        await markEmailSent(db, row.id, null, `Resend had this key already: ${sent.detail}`)
        result.sent += 1
      } else if (sent.outcome === 'busy') {
        await releaseEmail(db, row.id, sent.detail)
        result.busy += 1
      } else {
        const { givenUp } = await markEmailFailed(db, row, sent.error, { retry: sent.retry })
        result.failed += 1
        if (givenUp) result.givenUp += 1
      }
    } catch (err) {
      // A database fault making or recording it: a failed try (the claim ends by itself if this can't be written).
      try {
        const { givenUp } = await markEmailFailed(db, row, explain(err))
        if (givenUp) result.givenUp += 1
      } catch {
        // The claim runs out (EMAIL_CLAIM_MINUTES) and the schedule tries it again.
      }
      result.failed += 1
    }
  }
  return result
}
