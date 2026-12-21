// Brief W149 (Wayne's WQ557): the email that tells a member staff have added or removed credits on their membership,
// `membership_credits_adjusted`, written into the outbox in the adjustment's own transaction (memberships/credits.ts) when staff left
// "Email the customer" ticked. Migration 061 lets the table hold the kind.
//
// The row keeps what was adjusted and by how much, never the reason staff typed nor who they are: both are the club's own. What the
// member has now is read when it is sent (compose-due.ts). A membership from Wix has it held until `wix_emails` is on, as every
// email about one is (wix-emails.ts).
//
// Imports nothing that can reach back, as membership-emails.ts.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN, KIND_LIVE } from './sql'

/** `details.creditsAdjusted` on its row. */
export interface CreditsAdjustedFacts {
  creditType: 'session' | 'addon'
  /** As staff pressed it: more than 0 added, less than 0 removed. */
  amount: number
}

/**
 * How an adjustment's email went, as its audit row says it (`email`). `queued`: it is in the outbox. `not_asked`: staff took the
 * tick off. The rest: why none was written, though they asked.
 */
export type CreditsEmail = 'queued' | 'not_asked' | 'account_closed' | 'no_address' | 'membership_ended' | 'kind_not_live'

/** A membership (`m`) that has ended, by London's date: compose-due.ts asks it again as the email is sent. */
export const MEMBERSHIP_ENDED_SQL = `(m.subscription_status IS NOT DISTINCT FROM 'cancelled' OR COALESCE(m.cancel_effective_date < (now() AT TIME ZONE 'Europe/London')::date, false))`

export const creditsAdjustedKey = (adjustmentId: string): string => `membership_credits_adjusted:${adjustmentId}`

/** `$1` the key, `$2` the membership, `$3` `details`. Its order is the one that sold the membership, when one did. */
const QUEUE_SQL = `
WITH asked AS (
  SELECT l.order_id, m.id, btrim(c.email) AS email,
         CASE WHEN c.closed_at IS NOT NULL THEN 'account_closed'
              WHEN NOT ${EMAIL_GIVEN('c.email')} THEN 'no_address'
              WHEN ${MEMBERSHIP_ENDED_SQL} THEN 'membership_ended'
              WHEN NOT ${KIND_LIVE('membership_credits_adjusted')} THEN 'kind_not_live'
              ELSE 'queued' END AS email_is
    FROM customer_memberships m
    JOIN customers c ON c.id = m.customer_id
    LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
   WHERE m.id = $2::uuid
), written AS (
  INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
  SELECT $1::text, 'membership_credits_adjusted', order_id, id, email, $3::jsonb FROM asked WHERE email_is = 'queued'
  ON CONFLICT (key) DO NOTHING
)
SELECT email_is FROM asked`

/** The email one adjustment owes, once: its key is the adjustment's own. */
export async function queueCreditsAdjustedEmail(tx: Tx, adjustmentId: string, membershipId: string, facts: CreditsAdjustedFacts): Promise<CreditsEmail> {
  const [row] = await tx.query<{ email_is: CreditsEmail }>(QUEUE_SQL, [creditsAdjustedKey(adjustmentId), membershipId, { creditsAdjusted: { creditType: facts.creditType, amount: facts.amount } }])
  if (!row) throw new Error(`Membership ${membershipId} was adjusted but not found for its email.`)
  return row.email_is
}
