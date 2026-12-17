// Brief W96: what a membership renews on, as SQL for the reads that show or use its next payment. A change of plan waiting for the
// renewal (membership_plan_changes, `scheduled`) is what that renewal takes: its plan, its billing and its price, though the
// membership keeps its own plan until the day. Imports nothing, as waiting-sql.ts. `m` is the membership's name in the statement.

/** `LEFT JOIN`s the membership's scheduled change (one at most) as `s`. */
export const SCHEDULED_JOIN = (m: string, s: string): string => `LEFT JOIN membership_plan_changes ${s} ON ${s}.membership_id = ${m}.id AND ${s}.status = 'scheduled'`

const PRICE_OF = (plan: string, billing: string): string => `(CASE WHEN ${billing} = 'yearly' THEN ${plan}.price_yearly ELSE ${plan}.price_monthly END)::numeric(10,2)::text`

/** One value of the plan `m` renews on. */
const RENEWAL_PLAN = (m: string, value: string): string =>
  `(SELECT ${value} FROM membership_plans rp ${SCHEDULED_JOIN(m, 'rs')} WHERE rp.id = COALESCE(rs.to_plan_id, ${m}.plan_id))`

/** What the next renewal takes, as money text; null when that plan has no price for that billing. */
export const RENEWAL_PRICE_SQL = (m: string): string => RENEWAL_PLAN(m, PRICE_OF('rp', `COALESCE(rs.to_billing, ${m}.billing_frequency)`))
/** The name of the plan it is for, and how often it is paid. */
export const RENEWAL_PLAN_NAME_SQL = (m: string): string => RENEWAL_PLAN(m, 'rp.name')
export const RENEWAL_BILLING_SQL = (m: string): string => RENEWAL_PLAN(m, `COALESCE(rs.to_billing, ${m}.billing_frequency)`)

/** Monthly to yearly, waiting for the renewal: Stripe's subscription is yearly already, while the row says monthly until the day. */
export const GOING_YEARLY_SQL = (m: string): string => `EXISTS (SELECT 1 FROM membership_plan_changes gy WHERE gy.membership_id = ${m}.id AND gy.status = 'scheduled' AND gy.to_billing <> gy.from_billing)`

/** How often it was paid when it was sold (the order that sold it says which plan, not this): before its first change of plan. */
export const SOLD_BILLING_SQL = (m: string): string =>
  `COALESCE((SELECT sb.from_billing FROM membership_plan_changes sb WHERE sb.membership_id = ${m}.id AND sb.status = 'done' ORDER BY sb.finished_at, sb.created_at LIMIT 1), ${m}.billing_frequency)`

/** The scheduled change as the screens show it (contracts/plan-change.ts, scheduledPlanChangeSchema), as JSON; null with none. */
export const SCHEDULED_CHANGE_SQL = (m: string): string => `(SELECT json_build_object('changeId', sc.id, 'planId', sc.to_plan_id, 'name', scp.name, 'billing', sc.to_billing,
         'price', ${PRICE_OF('scp', 'sc.to_billing')}, 'on', sc.effective_date::text)
    FROM membership_plan_changes sc JOIN membership_plans scp ON scp.id = sc.to_plan_id WHERE sc.membership_id = ${m}.id AND sc.status = 'scheduled')`
