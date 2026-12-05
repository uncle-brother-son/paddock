-- 042: add-on credits are given each credit period, like session credits; bonus add-on credits are spendable (brief
-- W92c2; WQ201, 4 Dec 2026).
-- NOT APPLIED by W92c2. The lead applies it, with Wayne's yes, BEFORE the W92c2 Worker is pushed (batch 1), and runs
-- the "Checks after" below on live just before the push: if the apply stopped (its 5s lock time limit), don't push.
-- The W92c2 Worker (and every later one) names the new columns in statements that run on every booking order and every
-- order undo, not only where an add-on credit is used, and Postgres refuses a whole statement that names a missing
-- column, whatever rows it touches. So WITHOUT 042 THE W92c2 WORKER CAN'T take any booking order (a New Order, or a
-- website order with a booking: even one paid seat with no add-on), undo any order (a declined card's, a product-only
-- order's too: its stock, store credit, gift card and places stay taken, for a person to sort), close a held order by
-- hand, or remove any add-on, paid or on credit; nor cancel a booking with add-ons (Cancel & Refund, the club's
-- cancel, the customer's online cancel and its quote), nor add a guest with an add-on. (W92c2a, the W92c2 review's
-- must-fix 2: these words said only add-ons on credit would fail.) The Worker live today, and the batch's own Worker up
-- to W92c (58ecb83), name none of them, so 042 can go on at any time before; push the Worker the SAME DAY (not across
-- London midnight), because until it is on, the old Worker gives a returned add-on credit back to the count whatever
-- period it was spent in.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * customer_memberships.addon_credits_remaining is set to the plan's addons_included when the membership is bought,
--     and nothing ever tops it up: a member who spends their monthly add-on credit has none the next month.
--   * customer_memberships.bonus_addon_credits (credits staff give) is shown on the staff list only: nothing spends it.
-- After:
--   * allocate_membership_credit_periods(), when it gives a membership a new credit period AFTER ITS FIRST, sets that
--     membership's addon_credits_remaining to its plan's addons_included (set, not added: unused ones don't carry
--     over, as session credits don't) and addon_credits_period_id to the new period. The first period keeps what the
--     purchase gave. bonus_addon_credits is never touched by it. The Herd rule is unchanged (only Herd members spend
--     them; a member not in the Herd yet is topped up too, and spends them once they join).
--   * addon_order_lines records, for a line paid with add-on credits, the period its credits came from
--     (addon_credits_period_id: the membership's own when they were spent) and how many came from bonus
--     (bonus_credits_used). The Worker spends the period's own first, then bonus; a return gives the bonus part back to
--     bonus, and the period part back to the count only while the count is still for that period (a credit spent last
--     month and returned this month is gone, as a session credit is).
--   * bonus_addon_credits can never go below zero (as 025 did for addon_credits_remaining).
--     Example: Jo's plan gives 1 add-on credit a month and staff gave her 2 bonus. On the 3rd of each month her new
--     period sets her count to 1, whatever she left; her 2 bonus stay. A towel on credit takes her 1; a second towel
--     takes 1 bonus. Cancelled the same month, the first goes back to her count and the second to her bonus; cancelled
--     after the next 3rd, only the bonus one comes back.
--
-- What changes, exactly: three columns (two on addon_order_lines, one on customer_memberships), two CHECKs, three
-- column comments, and one function (allocate_membership_credit_periods: its insert now also returns the new period's
-- id and start, and one more step tops up; its eligibility, period arithmetic, cap, ON CONFLICT, signature, SECURITY
-- DEFINER, search_path, grants and what it returns are as 029 left them). No row is written by the migration itself:
-- the columns are added with constant defaults (catalogue only), and no live member's count changes when it is
-- applied; each member's first top-up is at their next period (the next run of the function that gives them one).
--
-- Locks: customer_memberships and addon_order_lines for a moment each, and each CHECK reads its table once. lock_timeout
-- is 5s: if a long transaction holds one of them, it stops rather than queueing the club behind it; run it again.
-- From then on the function updates the rows of the memberships it gives a new period, inside its own statement, so
-- two runs at the same moment (the hourly job and a renewal's webhook just after London midnight) can deadlock:
-- Postgres stops one, the hourly job's next run or Stripe's next try of the webhook does it again, and nothing is given
-- twice (the period and its top-up are one statement).
--
-- Check first (read-only). Expect 0 each; if not, stop and tell the builder.
--   * nothing called addon_credits_period_id or bonus_credits_used yet:
--         SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('addon_credits_period_id', 'bonus_credits_used');
--     -> 0
--   * no add-on credits ever given or taken by staff (before 042 a staff change went into addon_credits_remaining,
--     which the next period would reset; they would be moved to bonus first):
--         SELECT count(*) FROM public.membership_credit_adjustments WHERE credit_type = 'addon';
--     -> 0
--   * no bonus below zero (the new CHECK would refuse it):
--         SELECT count(*) FROM public.customer_memberships WHERE bonus_addon_credits < 0;
--     -> 0
--   * no add-on line with a quantity below zero (the new line CHECK reads 0 <= quantity on every line, and would
--     refuse one; W92c2a, the review's should-fix 6):
--         SELECT count(*) FROM public.addon_order_lines WHERE quantity < 0;
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * the three columns:
--         SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('addon_credits_period_id', 'bonus_credits_used') ORDER BY table_name, column_name;
--     -> addon_order_lines, addon_credits_period_id, uuid, YES, null; addon_order_lines, bonus_credits_used, integer, NO, 0; customer_memberships, addon_credits_period_id, uuid, YES, null
--   * no count was changed and no line given a period by the migration:
--         SELECT count(*) FROM public.customer_memberships WHERE addon_credits_period_id IS NOT NULL;
--     -> 0
--   * the function tops up:
--         SELECT pg_get_functiondef('public.allocate_membership_credit_periods()'::regprocedure) LIKE '%addon_credits_period_id = ins.id%' AS tops_up;
--     -> true
--   * the two CHECKs are on (W92c2a, the review's should-fix 6):
--         SELECT count(*) FROM pg_constraint WHERE conname IN ('customer_memberships_bonus_addon_credits_check', 'addon_order_lines_bonus_credits_used_check');
--     -> 2

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.customer_memberships ADD COLUMN addon_credits_period_id uuid;
COMMENT ON COLUMN public.customer_memberships.addon_credits_period_id IS 'The credit period whose add-on credits addon_credits_remaining holds: set when a new period after the first tops them up to the plan''s addons_included (allocate_membership_credit_periods). Null until the first top-up: the credits the purchase gave. A credit spent from the count goes back to it only while this still names the period it was spent in.';
ALTER TABLE public.customer_memberships ADD CONSTRAINT customer_memberships_bonus_addon_credits_check CHECK (bonus_addon_credits >= 0);
ALTER TABLE public.addon_order_lines ADD COLUMN addon_credits_period_id uuid;
COMMENT ON COLUMN public.addon_order_lines.addon_credits_period_id IS 'A line paid with add-on credits: its membership''s addon_credits_period_id when they were spent (null: before its first top-up). The credits it took from the period go back only while the membership''s count is still for that period.';
ALTER TABLE public.addon_order_lines ADD COLUMN bonus_credits_used integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.addon_order_lines.bonus_credits_used IS 'How many of the line''s add-on credits came from its membership''s bonus_addon_credits (spent after the period''s own); they go back to bonus. 0 on a paid line.';
ALTER TABLE public.addon_order_lines ADD CONSTRAINT addon_order_lines_bonus_credits_used_check CHECK (bonus_credits_used >= 0 AND bonus_credits_used <= quantity);

CREATE OR REPLACE FUNCTION public.allocate_membership_credit_periods()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  today date := (now() at time zone 'Europe/London')::date;
  inserted integer := 0;
begin
  with eligible as (
    select cm.id as membership_id, cm.start_date, cm.cancel_effective_date,
           p.sessions_included, p.is_unlimited,
           -- whole months elapsed since start (anchored to start day), never negative
           greatest(0,
             (extract(year from age(today, cm.start_date))::int * 12
              + extract(month from age(today, cm.start_date))::int)) as n
    from customer_memberships cm
    join membership_plans p on p.id = cm.plan_id
    where cm.start_date is not null
      and cm.start_date <= today
      and (
        (cm.subscription_status = 'active' and (cm.cancel_effective_date is null or cm.cancel_effective_date >= today))
        or (cm.subscription_status = 'cancelled' and cm.cancel_effective_date >= today)
      )
  ), periods as (
    select membership_id, sessions_included, is_unlimited, cancel_effective_date,
           (start_date + make_interval(months => n))::date as period_start,
           ((start_date + make_interval(months => n + 1))::date - 1) as period_end
    from eligible
  ), ins as (
    insert into membership_credit_periods
      (membership_id, period_start, period_end, credits_allocated, is_unlimited)
    select membership_id, period_start,
           least(period_end, coalesce(cancel_effective_date, period_end)),
           case when is_unlimited then 0 else coalesce(sessions_included, 0) end,
           is_unlimited
    from periods
    where period_start <= today and period_end >= today
    on conflict (membership_id, period_start) do nothing
    returning id, membership_id, period_start
  ), topped_up as (
    -- 042 (WQ201): a new period after the membership's first sets its add-on credits to the plan's allowance (unused
    -- ones don't carry over) and names the period they are for. Bonus add-on credits are left as they are. The first
    -- period keeps what the purchase gave.
    update customer_memberships cm
    set addon_credits_remaining = coalesce(p.addons_included, 0),
        addon_credits_period_id = ins.id,
        updated_at = now()
    from ins, membership_plans p
    where cm.id = ins.membership_id
      and p.id = cm.plan_id
      and exists (select 1 from membership_credit_periods earlier
                  where earlier.membership_id = ins.membership_id and earlier.period_start < ins.period_start)
    returning cm.id
  )
  select count(*) into inserted from ins;
  return inserted;
end;
$function$;

-- After applying: the saved test schema carries 042 already (brief W92c2; migration-042.test.ts holds the two to each
-- other). When the next Worker brief refreshes it from live (web/server/rules/testing/README.md, "Refreshing the live
-- schema"), it should show nothing new.
--
-- Rollback: the Down below, with the bonus seen to first. Bonus add-on credits staff gave after 042 (from the W92c2
-- Worker on, every staff +N goes to bonus_addon_credits) stay there after the Down, and the W92c Worker and earlier
-- never spend them; and a later return of a line that used bonus goes to the count, as the line's parts are forgotten.
-- So once the Worker is back on 58ecb83 or earlier, and before the Down, the lead moves each membership's bonus into
-- its count, as a data change with Wayne's yes (W92c2a, the review's should-fix 5), for example:
--         UPDATE public.customer_memberships SET addon_credits_remaining = addon_credits_remaining + bonus_addon_credits, bonus_addon_credits = 0 WHERE bonus_addon_credits > 0;
--     and then checks:
--         SELECT count(*) FROM public.customer_memberships WHERE bonus_addon_credits > 0;
--     -> 0
--
-- Down (only after the Worker is back on 58ecb83 (W92c) or earlier: the W92c2 Worker names these columns in every
-- booking order, order undo and held-order close, in every add-on removal, and in every cancel or Add Guest with an
-- add-on, and all of those fail without them). RUN IT AS
-- ONE TRANSACTION. Counts already topped up stay as they are (with any bonus moved into them, above); a line's period
-- and bonus parts are forgotten, and the old Worker gives a returned add-on credit back to the count, as before 042:
--   SET LOCAL lock_timeout = '5s';
--   CREATE OR REPLACE FUNCTION public.allocate_membership_credit_periods()
--    RETURNS integer
--    LANGUAGE plpgsql
--    SECURITY DEFINER
--    SET search_path TO 'public'
--   AS $function$
--   declare
--     today date := (now() at time zone 'Europe/London')::date;
--     inserted integer := 0;
--   begin
--     with eligible as (
--       select cm.id as membership_id, cm.start_date, cm.cancel_effective_date,
--              p.sessions_included, p.is_unlimited,
--              -- whole months elapsed since start (anchored to start day), never negative
--              greatest(0,
--                (extract(year from age(today, cm.start_date))::int * 12
--                 + extract(month from age(today, cm.start_date))::int)) as n
--       from customer_memberships cm
--       join membership_plans p on p.id = cm.plan_id
--       where cm.start_date is not null
--         and cm.start_date <= today
--         and (
--           (cm.subscription_status = 'active' and (cm.cancel_effective_date is null or cm.cancel_effective_date >= today))
--           or (cm.subscription_status = 'cancelled' and cm.cancel_effective_date >= today)
--         )
--     ), periods as (
--       select membership_id, sessions_included, is_unlimited, cancel_effective_date,
--              (start_date + make_interval(months => n))::date as period_start,
--              ((start_date + make_interval(months => n + 1))::date - 1) as period_end
--       from eligible
--     ), ins as (
--       insert into membership_credit_periods
--         (membership_id, period_start, period_end, credits_allocated, is_unlimited)
--       select membership_id, period_start,
--              least(period_end, coalesce(cancel_effective_date, period_end)),
--              case when is_unlimited then 0 else coalesce(sessions_included, 0) end,
--              is_unlimited
--       from periods
--       where period_start <= today and period_end >= today
--       on conflict (membership_id, period_start) do nothing
--       returning 1
--     )
--     select count(*) into inserted from ins;
--     return inserted;
--   end;
--   $function$;
--   ALTER TABLE public.addon_order_lines DROP CONSTRAINT addon_order_lines_bonus_credits_used_check;
--   ALTER TABLE public.addon_order_lines DROP COLUMN bonus_credits_used;
--   ALTER TABLE public.addon_order_lines DROP COLUMN addon_credits_period_id;
--   ALTER TABLE public.customer_memberships DROP CONSTRAINT customer_memberships_bonus_addon_credits_check;
--   ALTER TABLE public.customer_memberships DROP COLUMN addon_credits_period_id;
