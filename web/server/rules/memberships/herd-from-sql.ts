// The day a membership joins the Herd, as SQL for the reads that show it: the account's Membership page (W92c) and, W96, the
// quote of a change of plan, so the two can't differ. Imports nothing, as waiting-sql.ts. `m` is the membership's name in the
// statement.

/** The waiting months before a monthly membership joins the Herd, as `refresh_herd_flags()` reads them. */
const WAIT_MONTHS_SQL = 'COALESCE((SELECT addon_credit_wait_months FROM membership_settings WHERE id), 6)'

/**
 * The first day `refresh_herd_flags()` makes membership `m` Herd: yearly, its first day (the job's test is true from
 * the start); monthly, the first of the four days from start + the waiting months (a day the later month lacks moves
 * the sum back, at most three days) on which the job's own test, `start_date <= day - wait months`, passes.
 */
export const HERD_FROM_SQL = (m: string): string => `(
SELECT CASE WHEN ${m}.billing_frequency = 'yearly' THEN ${m}.start_date
            ELSE (SELECT min(d)::date
                    FROM generate_series((${m}.start_date + make_interval(months => hw.months))::timestamp,
                                         (${m}.start_date + make_interval(months => hw.months))::timestamp + interval '3 days',
                                         interval '1 day') AS d
                   WHERE ${m}.start_date <= d - (hw.months || ' months')::interval) END
  FROM (SELECT ${WAIT_MONTHS_SQL} AS months) hw)`
