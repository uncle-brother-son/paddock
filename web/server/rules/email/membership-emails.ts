// Brief W92g (the W92 plan's 5.2 "W92g"): the emails a customer's own Cancel membership and Keep my membership owe,
// written into the outbox (outbox.ts) in W40's M1 transaction (memberships/cancel.ts, its `written` hook), so they exist
// exactly when the change does: `membership_cancel_scheduled` (the day it ends and the payments still to take, as the
// customer confirmed them) and `membership_cancel_undone`. Migration 044 lets the table hold the two kinds. W92fg-fixes
// (WQ211): staff's cancel and undo owe the member the same two, through the same hook (customer/membership-cancel.ts,
// `membershipEmailOf`, passed by staff's two routes); the rule itself writes none.
//
// Each row waits (`next_attempt_at`, the caller's minutes) until the press has had Stripe's answer: the route makes it
// due at once when Stripe has done the change (`membershipEmailsDueNow`) and sends it; otherwise the 5-minute schedule
// takes it once the wait is over. compose.ts then holds it (`wait`, never counted as a try) while a cancel-date step for
// the membership is still open (W40's left.ts: the automatic check still has it, or Stripe refused it and a person has
// it), and makes it only if the change still stands once that step has closed: a change Stripe refused is put back,
// and its email is ended with nothing sent.
//
// Kept out of outbox.ts, as cancel-emails.ts is and for the same reason: outbox.ts reaches the cancels' modules. This
// file imports nothing that can reach back.
import 'server-only'
import type { Queryable, Tx } from '@/server/db'
import { EMAIL_GIVEN } from './sql'

/** The two kinds (outbox.ts's EMAIL_KINDS has them; migration 044 lets the table hold them). */
export type MembershipEmailKind = 'membership_cancel_scheduled' | 'membership_cancel_undone'

/**
 * What a customer's cancel online set, kept on its email's row in `details.membership`: the cancel's own figures, which
 * never change. The plan's name and the customer's are read when it is sent, as every email's are (compose.ts).
 */
export interface MembershipCancelFacts {
  /** The first day it no longer covers, YYYY-MM-DD. */
  endsOn: string
  /** `cancel_effective_date` as the cancel wrote it: the email is sent only while it still is. */
  lastDay: string
  /** The payments still to take before then, soonest first, as the customer confirmed them (money text). */
  payments: Array<{ on: string; amount: string }>
}

/** A press's email key: the kind, the membership and the press's own key, so each press is an email of its own and the same press sent again is not. */
export const membershipEmailKey = (kind: MembershipEmailKind, membershipId: string, pressKey: string): string => `${kind}:${membershipId}:${pressKey}`

/**
 * `$1` the key, `$2` the kind, `$3` the membership, `$4` `details`, `$5` the minutes it waits. To the customer's own
 * address (none: nothing written), with the order that sold the membership when one did.
 */
const QUEUE_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details, next_attempt_at)
SELECT $1::text, $2::text, l.order_id, m.id, btrim(c.email), $4::jsonb, now() + make_interval(mins => $5::int)
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.id = $3::uuid AND ${EMAIL_GIVEN('c.email')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * The email a customer's own cancel or undo owes, written in M1's transaction, waiting `waitMinutes` before the schedule
 * may send it. Answers the key written (none when the customer has no address, or this press wrote it already).
 */
export async function queueMembershipEmail(
  tx: Tx,
  kind: MembershipEmailKind,
  membershipId: string,
  pressKey: string,
  facts: MembershipCancelFacts | null,
  waitMinutes: number
): Promise<string[]> {
  const details = facts ? { membership: { ...facts, payments: facts.payments.map((payment) => ({ ...payment })) } } : {}
  return (await tx.query<{ key: string }>(QUEUE_SQL, [membershipEmailKey(kind, membershipId, pressKey), kind, membershipId, details, waitMinutes])).map((row) => row.key)
}

/** Still waiting, unsent and unclaimed: made due now. */
const DUE_NOW_SQL = `
UPDATE email_outbox SET next_attempt_at = now()
 WHERE key = ANY($1::text[]) AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND claimed_until IS NULL
   AND next_attempt_at > now()`

/** Stripe has done the change: the press's emails are due now, for the route to send at once. */
export async function membershipEmailsDueNow(db: Queryable, keys: readonly string[]): Promise<void> {
  if (keys.length > 0) await db.query(DUE_NOW_SQL, [[...keys]])
}
