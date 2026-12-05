// W92c2 (WQ201): where an add-on credit is spent from and given back to. A membership holds two counts: the period's
// own (customer_memberships.addon_credits_remaining, set to the plan's addons_included at each new credit period after
// the first by migration 042's allocate_membership_credit_periods, and named by addon_credits_period_id) and its bonus
// (bonus_addon_credits, given by staff, never reset). A spend takes the period's own first, then bonus. A line paid
// with them records the period its count was for (addon_order_lines.addon_credits_period_id) and how many came from
// bonus (bonus_credits_used), so a return gives each part back where it came from: the bonus part to bonus always, and
// the period part to the count only while the count is still for that period (a credit spent last month and returned
// this month is gone, as a session credit is).
import 'server-only'

/** W92c2: everything a membership can spend now (only a Herd member's, and only while it is live: the callers' checks). */
export const spendable = (counts: { addon_credits_remaining: number; bonus_addon_credits?: number | null | undefined }): number =>
  counts.addon_credits_remaining + (counts.bonus_addon_credits ?? 0)

/**
 * W92c2: each line's credits from bonus, for lines drawn on one membership in the order given, the period's own first
 * (`periodLeft` of them): a line takes what is left of the period's own, and the rest from bonus.
 */
export function bonusPerLine(periodLeft: number, quantities: readonly number[]): number[] {
  let left = Math.max(0, periodLeft)
  return quantities.map((quantity) => {
    const fromPeriod = Math.min(left, quantity)
    left -= fromPeriod
    return quantity - fromPeriod
  })
}

/** W92c2: the period's own count, read under the membership's lock before a claim splits a spend (add-guest.ts). */
export const ADDON_COUNT_SQL = 'SELECT addon_credits_remaining, is_herd FROM customer_memberships WHERE id = $1::uuid'

/**
 * W92c2: the claim of add-on credits from one membership, as parts: `$1` from the period's own, `$2` from bonus, `$3` the
 * membership. Only a Herd member's, and only with enough of each; bonus only once the period's own are all taken (the
 * spend order, checked by the statement itself as well as by the caller's split). Returns the period the count was for,
 * which each line it pays for records.
 */
export const CLAIM_ADDON_CREDITS_SQL = `UPDATE customer_memberships
SET addon_credits_remaining = addon_credits_remaining - $1::int, bonus_addon_credits = bonus_addon_credits - $2::int, updated_at = now()
WHERE id = $3::uuid AND is_herd = true AND addon_credits_remaining >= $1::int AND bonus_addon_credits >= $2::int
  AND ($2::int = 0 OR addon_credits_remaining = $1::int)
RETURNING id, addon_credits_period_id`

/**
 * W92c2: one line's credits back to its membership: `$1` the line's credits from the period, `$2` from bonus, `$3` the
 * period they were spent in (the line's addon_credits_period_id), `$4` the membership. The period part goes back only
 * while the membership's count is still for that period. Answers what went back of each.
 */
const BACK = `UPDATE customer_memberships m
SET addon_credits_remaining = m.addon_credits_remaining + CASE WHEN m.addon_credits_period_id IS NOT DISTINCT FROM $3::uuid THEN $1::int ELSE 0 END,
    bonus_addon_credits = m.bonus_addon_credits + $2::int,
    updated_at = now()
WHERE m.id = $4::uuid`
const BACK_ANSWER = `
RETURNING CASE WHEN m.addon_credits_period_id IS NOT DISTINCT FROM $3::uuid THEN $1::int ELSE 0 END AS period_back, $2::int AS bonus_back`
/** Whatever the membership's state: an undo putting back what its own press took (reader-flow.ts, Add Guest's flow). */
export const ADDON_CREDITS_BACK_SQL = `${BACK}${BACK_ANSWER}`
/** As before W92c2: given back only while the membership is active and not past its last day. */
export const ADDON_CREDITS_BACK_WHILE_ACTIVE_SQL = `${BACK} AND m.subscription_status = 'active'
  AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date >= (now() AT TIME ZONE 'Europe/London')::date)${BACK_ANSWER}`

/**
 * W92c2: what a cancel gave back taken again (its undo): `$1` the period part it gave, `$2` the bonus part, `$3` the
 * period the line's credits were spent in, `$4` the membership. The period part is taken only while the count is still
 * for that period (a new period has reset it since: nothing of it is left to take), and never below zero; no row when
 * either is short (spent meanwhile).
 */
export const TAKE_ADDON_CREDITS_BACK_SQL = `UPDATE customer_memberships m
SET addon_credits_remaining = m.addon_credits_remaining - CASE WHEN m.addon_credits_period_id IS NOT DISTINCT FROM $3::uuid THEN $1::int ELSE 0 END,
    bonus_addon_credits = m.bonus_addon_credits - $2::int,
    updated_at = now()
WHERE m.id = $4::uuid AND m.bonus_addon_credits >= $2::int
  AND (m.addon_credits_period_id IS DISTINCT FROM $3::uuid OR m.addon_credits_remaining >= $1::int)
RETURNING m.id`

/**
 * W92c2: the SET of an UPDATE of customer_memberships `m` that gives back the add-on credits of the lines that `lines`
 * picks out of addon_order_lines `a` (a condition on `a`): each line's bonus part to bonus, and its period part to the
 * count only while the count is still for the period it was spent in. Read from the lines themselves, so a statement
 * that gives back what an order took needs no new figures recorded (undo-order.ts, close-stuck.ts, reader-flow.ts).
 */
export function addonCreditsBackFromLines(lines: string): string {
  const drawn = `${lines} AND a.redeemed_membership_id = m.id AND a.redemption_source = 'membership_credit'`
  return `addon_credits_remaining = m.addon_credits_remaining + COALESCE((
      SELECT sum(a.quantity - a.bonus_credits_used) FROM addon_order_lines a
      WHERE ${drawn} AND a.addon_credits_period_id IS NOT DISTINCT FROM m.addon_credits_period_id), 0)::int,
    bonus_addon_credits = m.bonus_addon_credits + COALESCE((SELECT sum(a.bonus_credits_used) FROM addon_order_lines a WHERE ${drawn}), 0)::int`
}
