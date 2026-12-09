// Brief W92j (Q-A6 / WQ238): the notice a change of a customer's email owes the OLD address, written into the outbox
// (outbox.ts) in the change's own transaction (customer/email-change.ts), so it exists exactly when the change does:
// kind `email_changed_notice`. Migration 045 lets the table hold the kind.
//
// The row keeps the old address itself: once the change commits the record no longer holds it, and compose.ts makes the
// email from the row, never from the record's address (which is the new one). The new address is on `details`.
//
// Until 045 is applied the table's check doesn't name the kind, and a refused row would end the transaction it is
// written in, the change with it. So the statement writes the row only when the check names the kind: without 045 the
// change is still made, nothing is written here, and the change's audit row says the old address was not told.
//
// Kept out of outbox.ts, as cancel-emails.ts and membership-emails.ts are: this file imports nothing that can reach back.
import 'server-only'
import type { Queryable, Tx } from '@/server/db'
import { EMAIL_GIVEN } from './sql'

/** What a change of email set, kept on its notice's row in `details.emailChange`. */
export interface EmailChangeFacts {
  /** The address the customer's email was changed to. */
  to: string
}

/** A change's notice key: the customer and the change's own id, so each change is an email of its own and one change is never two. */
export const emailChangedNoticeKey = (customerId: string, changeId: string): string => `email_changed_notice:${customerId}:${changeId}`

/** Whether the table's check names the kind yet (migration 045). */
const KIND_LIVE_SQL = `
SELECT EXISTS (
  SELECT 1 FROM pg_constraint
   WHERE conname = 'email_outbox_kind_check' AND conrelid = 'public.email_outbox'::regclass
     AND pg_get_constraintdef(oid) LIKE '%''email_changed_notice''%'
) AS live`

/**
 * `$1` the key, `$2` the customer, `$3` the OLD address, `$4` `details`. Written only for an address someone typed, and
 * only when the check names the kind.
 */
const QUEUE_SQL = `
INSERT INTO email_outbox (key, kind, subject_id, recipient, details)
SELECT $1::text, 'email_changed_notice', $2::uuid, btrim($3::text), $4::jsonb
 WHERE ${EMAIL_GIVEN('$3::text')}
   AND EXISTS (
     SELECT 1 FROM pg_constraint
      WHERE conname = 'email_outbox_kind_check' AND conrelid = 'public.email_outbox'::regclass
        AND pg_get_constraintdef(oid) LIKE '%''email_changed_notice''%'
   )
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** How a change's notice went: written (its key), or why not. */
export type NoticeQueued = { notice: 'queued'; key: string } | { notice: 'no_old_address' | 'kind_not_live' }

/**
 * The notice a change of email owes the address the record held before it, written in the change's transaction, due at
 * once. `oldEmail` is that address, as the record held it.
 */
export async function queueEmailChangedNotice(tx: Tx, customerId: string, changeId: string, oldEmail: string, newEmail: string): Promise<NoticeQueued> {
  if (oldEmail.trim() === '') return { notice: 'no_old_address' }
  const facts: EmailChangeFacts = { to: newEmail }
  const key = emailChangedNoticeKey(customerId, changeId)
  const [written] = await tx.query<{ key: string }>(QUEUE_SQL, [key, customerId, oldEmail, { emailChange: facts }])
  if (written) return { notice: 'queued', key }
  const [check] = await tx.query<{ live: boolean }>(KIND_LIVE_SQL)
  // The check names the kind and nothing was written: this change's row is there already (the key is the change's own).
  return check?.live ? { notice: 'queued', key } : { notice: 'kind_not_live' }
}

/** The customer's notices still owed (not sent, ended or given up), oldest first: what a press sends at once. */
const OWED_SQL = `
SELECT key FROM email_outbox
 WHERE kind = 'email_changed_notice' AND subject_id = $1::uuid
   AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL
 ORDER BY created_at, key`

export async function owedEmailChangedNotices(db: Queryable, customerId: string): Promise<string[]> {
  return (await db.query<{ key: string }>(OWED_SQL, [customerId])).map((row) => row.key)
}
