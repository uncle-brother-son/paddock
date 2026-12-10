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
 * W92c2a (should-fix 4; shared since W92lmn): the membership whose add-on credits the Worker spends when nobody names
 * one, read as JSON: the customer's live Herd membership with the most to spend, the newest of two alike. The checkout's
 * basket (orders/load-basket.ts) and a customer's add-ons for a booking they have (customer/booking-changes.ts) ask the
 * same. `customer` and `today`: the statement's own SQL for the customer's id and London's date; `when`: the caller's own
 * condition, before the rest.
 */
export const ownAddonMembershipSql = ({ customer, today, when }: { customer: string; today: string; when?: string }): string => `(SELECT jsonb_build_object('id', cm.id, 'is_herd', cm.is_herd,
            'addon_credits_remaining', cm.addon_credits_remaining, 'bonus_addon_credits', cm.bonus_addon_credits,
            'addons_included', mp.addons_included)
   FROM customer_memberships cm
   JOIN membership_plans mp ON mp.id = cm.plan_id
   WHERE ${when ? `${when} AND ` : ''}cm.customer_id = ${customer} AND cm.subscription_status = 'active'
     AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= ${today})
     AND cm.is_herd
   ORDER BY cm.addon_credits_remaining + cm.bonus_addon_credits DESC, cm.created_at DESC, cm.id
   LIMIT 1)`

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

/** W92c2a (the W92c2 review's should-fix 3): one credit line's give-back, as `addonCreditLinesBackSql` answers it. */
export interface AddonCreditLineBack {
  /** The add-on's name. */
  addon: string
  membershipId: string
  /** The line's add-on credits. */
  credits: number
  /** What went back to the month's own count: none once a new month's credits have started since the line was paid. */
  periodBack: number
  /** What went back to the bonus: the line's bonus part, always. */
  bonusBack: number
}

/**
 * W92c2a (the W92c2 review's should-fix 3): what `addonCreditsBackFromLines` gave back, line by line, as a JSON list
 * (the oldest line first), for the statement that gave it back to answer, so it records and words only what went back.
 * Each credit line `lines` picks out of addon_order_lines `a` drawn on a membership the give-back's UPDATE returned
 * (`given`: its CTE, answering the membership's `id` and `addon_credits_period_id`), with its add-on's name, its
 * credits, and the two parts the give-back added: the bonus part always, the period part only while the count is still
 * for the line's period. The same statement reads the same lines, so this is what went back.
 */
export function addonCreditLinesBackSql(given: string, lines: string): string {
  return `(SELECT COALESCE(json_agg(json_build_object(
          'addon', ad.name, 'membershipId', a.redeemed_membership_id, 'credits', a.quantity,
          'periodBack', CASE WHEN a.addon_credits_period_id IS NOT DISTINCT FROM g.addon_credits_period_id THEN a.quantity - a.bonus_credits_used ELSE 0 END,
          'bonusBack', a.bonus_credits_used)
        ORDER BY a.created_at, a.id), '[]'::json)
       FROM addon_order_lines a JOIN ${given} g ON g.id = a.redeemed_membership_id JOIN addons ad ON ad.id = a.addon_id
       WHERE ${lines} AND a.redemption_source = 'membership_credit')`
}

/** W92c2a: a line's credits that didn't go back (its month's part, once a new month's credits had started). */
export const creditsNotBack = (line: AddonCreditLineBack): number => line.credits - line.periodBack - line.bonusBack
