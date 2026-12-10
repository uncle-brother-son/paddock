// Brief W92lmn (the W92 account plan's W92m; Wayne's Q34): whether the session credit a customer's own move gives back can
// be used again. The website says which before they confirm, and the email afterwards: a credit that comes back to a month
// or a pass that has ended, or to a membership that has, is nobody's to use, and saying "it's back for you to use" would
// promise something New Order and the checkout both refuse.
//
// Used by the move only (move.ts: its quote and C1; orders/reader-flow.ts: C2, once a card has paid for it). A cancel
// answers the same question by the credit's month alone (cancel.ts, `creditUsableAgain`).
import 'server-only'
import type { Queryable } from '@/server/db'

/** The credit given back: a membership's, by the period it was for, or a session of a pass. Null: the booking names none. */
export type CreditGivenBack = { periodId: string | null } | { passId: string | null }

const LONDON_TODAY = "(now() AT TIME ZONE 'Europe/London')::date"

/**
 * A membership's credit is used from the period covering today, by a member whose membership is on (quote_booking's own
 * test: active, and not past its last day). `$1`: the period.
 */
const PERIOD_USABLE_SQL = `SELECT p.id FROM membership_credit_periods p JOIN customer_memberships cm ON cm.id = p.membership_id
 WHERE p.id = $1::uuid AND ${LONDON_TODAY} BETWEEN p.period_start AND p.period_end
   AND cm.subscription_status = 'active' AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= ${LONDON_TODAY})`

/** A pass takes its session back, and can be used, until it expires: the move's own test for giving it back. `$1`: the pass. */
const PASS_USABLE_SQL = `SELECT id FROM customer_session_passes WHERE id = $1::uuid AND expiry_date >= ${LONDON_TODAY}`

export async function creditUsableAgain(db: Queryable, credit: CreditGivenBack): Promise<boolean> {
  if ('passId' in credit) return credit.passId !== null && (await db.query(PASS_USABLE_SQL, [credit.passId])).length > 0
  return credit.periodId !== null && (await db.query(PERIOD_USABLE_SQL, [credit.periodId])).length > 0
}
