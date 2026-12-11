// Brief W89f item 3 (L13; WQ98 amended): sending what the outbox owes. Run straight after the transaction that wrote
// the rows commits (the routes: sendOwedEmailsNow in server/email/resend.ts) and by the 5-minute schedule
// (server/scheduled.ts), so a send that fails, or a Worker that stops mid-send, is picked up again.
//
// Each row is claimed first (outbox.ts: never two senders on one row), one at a time, made into its email (compose.ts),
// and sent with Resend's Idempotency-Key = the row's key, so a try whose answer was lost and is made again sends nothing
// more (Resend keeps a key 24 hours; every retry here falls well inside them). How it went is recorded on the row:
//  - sent (Resend's id);
//  - Resend saying the key was used on a different request already (`sent_before`): sent, but only when an earlier try
//    of this row went unanswered (below); otherwise a failed try;
//  - nothing to send (the composer's `skip`): ended, never listed;
//  - not yet (the composer's `wait`, W92g: a membership's change still with Stripe): let go, not counted, and made
//    again by a later run (counted with `busy`);
//  - Resend busy with the same key: let go and tried again a minute later, not counted;
//  - anything else (no answer included): a failed try, tried again later, and given up after EMAIL_MAX_ATTEMPTS (or at
//    once for an email Resend refuses for good, as an address that isn't one), when staff see it on the stuck list;
//  - W92o3: nothing at all, when the Worker stopped part way (an email too big for its memory): the try is counted all the
//    same, and once every try has gone so the claim itself gives the row up (outbox.ts).
// A fault never stops the run: each row's own outcome is recorded and the next row is tried.
//
// W90b2 (the W90b review's S6): "this key was used on a different request" means an email went only if the earlier
// request under the key was one Resend took. Resend doesn't say whether it also keeps the key of a request it answered
// with an error. If it does, a first try answered 500 followed by a try that differs (a picture read this time and not
// last) would be answered 409 with nothing ever sent, and reading that as sent would lose the email without a word to
// staff. So the 409 counts as sent only when some earlier try of the row may have reached Resend unheard: its send had
// no answer, or its sender stopped part way (both noted on the row, `details.unanswered`). With every earlier try
// answered, it is a failed try, tried again and then listed for staff.
import 'server-only'
import type { Db } from '@/server/db'
import { composeEmail, type Attachment, type EmailConfig } from './compose'
import { claimOwedEmail, markEmailFailed, markEmailSent, markEmailSkipped, releaseEmail, type OutboxFilter } from './outbox'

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
  /** Resend: this key was used on a different request already (within its 24 hours). Whether that request's email went is the drain's to judge (S6). */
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
 * runs again 5 minutes later for the rest. Past `deadline` (ms; a route's answer shouldn't wait on Resend) no more are
 * claimed: the rows not yet sent are the schedule's, with no try used.
 */
export async function drainOutbox(db: Db, sender: EmailSender, config: DrainConfig, options: { filter: OutboxFilter; limit: number; deadline?: number; now?: () => number }): Promise<DrainResult> {
  const now = options.now ?? Date.now
  const result: DrainResult = { claimed: 0, sent: 0, skipped: 0, failed: 0, givenUp: 0, busy: 0 }
  while (result.claimed < options.limit && (options.deadline === undefined || now() <= options.deadline)) {
    const row = await claimOwedEmail(db, options.filter)
    if (!row) break
    result.claimed += 1
    if (row.given_up) {
      result.givenUp += 1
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
      if (composed.kind === 'wait') {
        // W92g: not a try. Let go uncounted, so a row that waits long is never given up for it.
        await releaseEmail(db, row.id, composed.why)
        result.busy += 1
        continue
      }
      let sent: SendResult
      // S6: this try's send had no answer, so Resend may have taken it: noted on the row with the failed try.
      let unanswered = false
      try {
        sent = await sender.send({ key: row.key, from: config.from, replyTo: config.clubAddress, ...composed.email })
      } catch (err) {
        // No answer: Resend may have it. The same key next time sends nothing more if it did.
        unanswered = true
        sent = { outcome: 'failed', error: `No answer from Resend: ${explain(err)}`, retry: true }
      }
      // S6: the key was used on a different request. That request's email went only if it was one Resend took: a try
      // of this row that went unanswered. With every earlier try answered, nothing is known to have been sent.
      if (sent.outcome === 'sent_before' && row.details.unanswered !== true) {
        sent = { outcome: 'failed', error: `Resend says this email's key was used on a different request, and every earlier try was answered as not sent, so nothing is known to have gone: ${sent.detail}`, retry: true }
      }
      if (sent.outcome === 'sent') {
        await markEmailSent(db, row.id, sent.id)
        result.sent += 1
      } else if (sent.outcome === 'sent_before') {
        await markEmailSent(db, row.id, null, `Resend had this key already, from a try that had no answer: ${sent.detail}`)
        result.sent += 1
      } else if (sent.outcome === 'busy') {
        await releaseEmail(db, row.id, sent.detail)
        result.busy += 1
      } else {
        const { givenUp } = await markEmailFailed(db, row, sent.error, { retry: sent.retry, unanswered })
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
