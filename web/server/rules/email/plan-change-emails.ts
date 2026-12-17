// Brief W96: the emails a change of plan owes the member, at the desk or online, written into the outbox in the change's own
// transaction (memberships/plan-change.ts): `membership_plan_changed` (it is done), `membership_plan_change_scheduled` (it is
// for the renewal) and `membership_plan_change_undone` (it won't happen). Migration 056 lets the table hold the three.
//
// A row keeps only the change's id: what it says is read when it is sent (compose-due.ts), and it is sent only while it is still
// true. Each waits until Stripe has answered, as a cancel's does (membership-emails.ts): the route makes it due at once when Stripe
// has done its part. A membership from Wix has every email held until `wix_emails` is on (wix-emails.ts), these too.
//
// Imports nothing that can reach back, as membership-emails.ts.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN } from './sql'

export const PLAN_CHANGE_EMAIL_KINDS = ['membership_plan_changed', 'membership_plan_change_scheduled', 'membership_plan_change_undone'] as const
export type PlanChangeEmailKind = (typeof PLAN_CHANGE_EMAIL_KINDS)[number]

/** `details.planChange` on its row. */
export interface PlanChangeEmailFacts {
  changeId: string
}

/** `$1` the key, `$2` the kind, `$3` the membership, `$4` `details`, `$5` the minutes it waits, `$6` its order. To the customer's own address (none: nothing written). */
const QUEUE_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details, next_attempt_at)
SELECT $1::text, $2::text, $6::uuid, m.id, btrim(c.email), $4::jsonb, now() + make_interval(mins => $5::int)
  FROM customer_memberships m JOIN customers c ON c.id = m.customer_id
 WHERE m.id = $3::uuid AND ${EMAIL_GIVEN('c.email')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** One email for a change. `pressKey`: the request's, so a change scheduled again after Stripe refused its undo owes no second. */
export async function queuePlanChangeEmail(tx: Tx, kind: PlanChangeEmailKind, change: { id: string; membershipId: string; orderId?: string | null }, pressKey: string, waitMinutes: number): Promise<string[]> {
  const facts: PlanChangeEmailFacts = { changeId: change.id }
  const rows = await tx.query<{ key: string }>(QUEUE_SQL, [`${kind}:${change.id}:${pressKey}`, kind, change.membershipId, { planChange: { ...facts } }, waitMinutes, change.orderId ?? null])
  return rows.map((row) => row.key)
}

/** The press was put back because Stripe refused it: its emails are ended, so that the same undo made later is told of once. */
const NOT_MADE_SQL = `
UPDATE email_outbox SET skipped_reason = 'stripe_refused'
 WHERE key = ANY($1::text[]) AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND claimed_until IS NULL`
export async function endPlanChangeEmails(tx: Tx, keys: readonly string[]): Promise<void> {
  if (keys.length > 0) await tx.query(NOT_MADE_SQL, [[...keys]])
}
