-- 056: members change plan (brief W96; Wayne's WQ278 to WQ284 and WQ366, and his four answers of 17 Dec 2026); 17 Dec 2026.
-- NOT APPLIED by W96. The lead applies it, with Wayne's yes, AFTER 055 and BEFORE the W96 Worker is pushed.
-- The W96 Worker reads the new table and columns, so it must not be live before this is. The Worker before it never reads them.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * a membership's plan never changes, and nothing records that it should.
-- After:
--   * public.membership_plan_changes, one row for each change of plan: from which plan to which, when it counts from, what was
--     taken for it, and the credits before and after. At most one change being charged for, and one waiting for the
--     renewal, for each membership.
--   * public.membership_plan_change_figures(membership, plan): the credits a change to that plan would leave, for what is shown
--     before a press and for the change itself, so the two can't differ. Example: Bea is on Foal (4 sessions) and has used 3.
--     On Yearling (8 sessions) she has 8 - 3 = 5 left. Back on Foal the same month she has 4 - 3 = 1 again, never 4.
--   * public.apply_membership_plan_change(change, at the renewal): the one place a membership's plan is written.
--   * allocate_membership_credit_periods() first applies each change whose day has come, then gives that day's credits, so
--     nobody is given a month of the plan they have left. A membership from Wix still waiting for a card keeps its change
--     until its first payment here.
--   * four columns on membership_credit_periods: what the last change of plan in that month left, so a second one counts what
--     was used before the first. Null until a plan is changed.
--   * three more kinds of email.
--
-- What changes, exactly: one new table, four new columns, two new functions, one changed function and the email kinds' check.
-- No row's existing value is changed, and nothing is sent.
--
-- Locks: membership_credit_periods and email_outbox for a moment, while columns are added and the kinds are checked against
-- their rows; customer_memberships, membership_plans, orders and staff for a moment, for the new table's references.
-- lock_timeout is 5s: if a long transaction holds one, this stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect as shown (055 applied); if not, stop and tell the builder.
--   * 055 is in, and nothing of 056 is there:
--         SELECT to_regclass('public.import_rows') IS NOT NULL AS has_055, to_regclass('public.membership_plan_changes') IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('plan_adjustment', 'plan_allocated', 'addon_adjustment', 'addon_allocated')) AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('membership_plan_change_figures', 'apply_membership_plan_change')) AS no_056;
--     -> true, true
--   * the credit job is the one 055 left, word for word, and the outbox takes its 50 kinds:
--         SELECT (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.allocate_membership_credit_periods()'::regprocedure) AS credit_job, (SELECT count(*) FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''[a-z_]+''::text', 'g') WHERE c.conname = 'email_outbox_kind_check') AS kinds;
--     -> 9acb51e2556786b4f35bfb8bdb7eda9a, 50
--
-- Checks after applying (each answers as shown):
--   * the table is empty, no month's credits are marked, and the outbox takes 53 kinds:
--         SELECT (SELECT count(*) FROM public.membership_plan_changes) AS changes, (SELECT count(*) FROM public.membership_credit_periods WHERE num_nonnulls(plan_adjustment, plan_allocated, addon_adjustment, addon_allocated) > 0) AS marked, (SELECT count(*) FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''[a-z_]+''::text', 'g') WHERE c.conname = 'email_outbox_kind_check') AS kinds;
--     -> 0, 0, 53
--   * what the Worker's role may do (read, add, change, delete) with the table, and that it may run the two functions:
--         SELECT has_table_privilege('paddock_worker', 'public.membership_plan_changes', 'SELECT')::int::text || has_table_privilege('paddock_worker', 'public.membership_plan_changes', 'INSERT')::int::text || has_table_privilege('paddock_worker', 'public.membership_plan_changes', 'UPDATE')::int::text || has_table_privilege('paddock_worker', 'public.membership_plan_changes', 'DELETE')::int::text AS rights, has_function_privilege('paddock_worker', 'public.membership_plan_change_figures(uuid, uuid)', 'EXECUTE') AND has_function_privilege('paddock_worker', 'public.apply_membership_plan_change(uuid, boolean)', 'EXECUTE') AS may_run;
--     -> 1110, true
--   * nobody signed in to the website, or with no login, may read or change the table or run either function, and it has row security on:
--         SELECT bool_or(has_table_privilege(role, 'public.membership_plan_changes', 'SELECT, INSERT, UPDATE, DELETE') OR has_function_privilege(role, 'public.membership_plan_change_figures(uuid, uuid)', 'EXECUTE') OR has_function_privilege(role, 'public.apply_membership_plan_change(uuid, boolean)', 'EXECUTE')) AS anyone, (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.membership_plan_changes'::regclass) AS row_security FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role;
--     -> false, true
--   * a membership can have one change being charged for and one waiting, never two of either:
--         SELECT string_agg(indexname, ' ' ORDER BY indexname) AS one_each FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'membership_plan_changes' AND indexdef LIKE 'CREATE UNIQUE INDEX%(membership_id) WHERE%';
--     -> membership_plan_changes_one_charging membership_plan_changes_one_scheduled
--   * the hourly credit job still runs, and makes nothing it has already made:
--         SELECT public.allocate_membership_credit_periods() >= 0 AS ran, public.allocate_membership_credit_periods() AS again;
--     -> true, 0

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.membership_plan_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id uuid NOT NULL REFERENCES public.customer_memberships (id),
  kind text NOT NULL CHECK (kind IN ('upgrade', 'same_price', 'waiting', 'renewal')),
  status text NOT NULL CHECK (status IN ('charging', 'scheduled', 'done', 'failed', 'undone')),
  from_plan_id uuid NOT NULL REFERENCES public.membership_plans (id),
  to_plan_id uuid NOT NULL REFERENCES public.membership_plans (id),
  from_billing text NOT NULL CHECK (from_billing IN ('monthly', 'yearly')),
  to_billing text NOT NULL CHECK (to_billing IN ('monthly', 'yearly')),
  effective_date date NOT NULL,
  amount numeric(10,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  stripe_payment_intent_id text,
  order_id uuid REFERENCES public.orders (id),
  channel text NOT NULL CHECK (channel IN ('staff', 'customer')),
  staff_id uuid REFERENCES public.staff (id),
  credit_period_id uuid REFERENCES public.membership_credit_periods (id) ON DELETE SET NULL,
  sessions_before integer,
  sessions_after integer,
  addons_before integer,
  addons_after integer,
  end_reason text,
  failure_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT membership_plan_changes_changes CHECK (from_plan_id <> to_plan_id OR from_billing <> to_billing),
  CONSTRAINT membership_plan_changes_finished CHECK ((status IN ('charging', 'scheduled')) = (finished_at IS NULL)),
  CONSTRAINT membership_plan_changes_scheduled CHECK (status <> 'scheduled' OR (kind = 'renewal' AND amount = 0))
);
CREATE UNIQUE INDEX membership_plan_changes_one_charging ON public.membership_plan_changes (membership_id) WHERE status = 'charging';
CREATE UNIQUE INDEX membership_plan_changes_one_scheduled ON public.membership_plan_changes (membership_id) WHERE status = 'scheduled';
CREATE INDEX membership_plan_changes_membership_id_idx ON public.membership_plan_changes (membership_id, created_at);
CREATE UNIQUE INDEX membership_plan_changes_order_id_key ON public.membership_plan_changes (order_id) WHERE order_id IS NOT NULL;
ALTER TABLE public.membership_plan_changes ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.membership_plan_changes IS 'One row for each change of a membership''s plan (W96). charging: the card is being charged, and nothing has changed yet. scheduled: it happens at the renewal (effective_date). done, failed, undone: over.';
COMMENT ON COLUMN public.membership_plan_changes.kind IS 'upgrade: dearer, at once, the difference charged. same_price: at once, nothing to pay. waiting: at once and free, for a membership from Wix with no payment taken here yet. renewal: cheaper, or monthly to yearly, from the renewal.';
COMMENT ON COLUMN public.membership_plan_changes.end_reason IS 'Why a scheduled change was undone: undone (somebody pressed Undo), replaced (by another change), cancelled (the membership was cancelled), ended (it ended before the day), not_made (Stripe refused it).';
COMMENT ON COLUMN public.membership_plan_changes.sessions_after IS 'Sessions left just after it. Null on an Unlimited plan, or with no month of credits running.';
REVOKE ALL ON public.membership_plan_changes FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.membership_plan_changes TO paddock_worker;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.membership_plan_changes FROM paddock_worker;

ALTER TABLE public.membership_credit_periods ADD COLUMN plan_adjustment integer, ADD COLUMN plan_allocated integer, ADD COLUMN addon_adjustment integer, ADD COLUMN addon_allocated integer;
COMMENT ON COLUMN public.membership_credit_periods.plan_adjustment IS 'After a change of plan in this month (W96): what the month''s sessions were above or below the plan''s own number (staff''s adjustments; for a membership from Wix, less what was used there).';
COMMENT ON COLUMN public.membership_credit_periods.plan_allocated IS 'credits_allocated just after that change: the difference since is staff''s adjustments after it.';
COMMENT ON COLUMN public.membership_credit_periods.addon_adjustment IS 'As plan_adjustment, for the membership''s add-on credits: what has been used, as a minus number.';
COMMENT ON COLUMN public.membership_credit_periods.addon_allocated IS 'The membership''s addon_credits_remaining just after that change: the difference since is what has been used after it.';

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN (
  'order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order',
  'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled',
  'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed',
  'account_close_code', 'account_closed', 'data_export', 'booking_reminder', 'guest_booking_reminder', 'event_moved',
  'guest_event_moved', 'booking_guest_removed', 'event_places_removed', 'contact_message', 'contact_message_received',
  'booking_payment_needed', 'membership_payment_failed', 'membership_ended', 'membership_renewed', 'membership_renewal_soon',
  'card_expiring', 'payment_date_changed', 'membership_price_changed', 'herd_joined', 'refund_confirmation',
  'store_credit_added', 'order_ready', 'order_posted', 'pass_expiring', 'pass_used_up', 'gift_card_expiring',
  'gift_card_extended', 'guest_waiver_reminder', 'staff_daily_summary', 'staff_alert', 'staff_new_booking',
  'wix_membership', 'wix_card_reminder', 'wix_pass', 'membership_plan_changed', 'membership_plan_change_scheduled',
  'membership_plan_change_undone'));

-- What a change of membership p_membership_id to plan p_to_plan_id would leave in the month of credits running today (London).
-- A read: the caller that then writes holds the credit period's lock and the membership's. No row for an unknown plan or
-- membership; the period's columns are null with no month running.
CREATE FUNCTION public.membership_plan_change_figures(p_membership_id uuid, p_to_plan_id uuid)
 RETURNS TABLE (period_id uuid, period_start date, period_end date, unlimited_before boolean, allocated_before integer, used integer,
                unlimited_after boolean, adjustment integer, allocated_after integer, addons_before integer, addon_adjustment integer, addons_after integer)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, p.period_start, p.period_end, p.is_unlimited, p.credits_allocated, mcc.credits_used,
         np.is_unlimited, a.sessions,
         case when p.id is null then null when np.is_unlimited then 0 else greatest(coalesce(np.sessions_included, 0) + a.sessions, 0) end,
         cm.addon_credits_remaining, a.addons,
         case when p.id is null then cm.addon_credits_remaining else greatest(coalesce(np.addons_included, 0) + a.addons, 0) end
  from customer_memberships cm
  join membership_plans op on op.id = cm.plan_id
  join membership_plans np on np.id = p_to_plan_id
  left join membership_current_credits mcc on mcc.membership_id = cm.id
  left join membership_credit_periods p on p.id = mcc.period_id
  cross join lateral (
    -- What this month is above or below its plan's own number. After a change of plan this month it is what that change
    -- worked out, and whatever staff have added or taken away since. An Unlimited month has none of its own.
    select case when p.plan_adjustment is not null then p.plan_adjustment + (p.credits_allocated - p.plan_allocated)
                when p.is_unlimited then 0
                else p.credits_allocated - coalesce(op.sessions_included, 0) end as sessions,
           case when p.addon_adjustment is not null then p.addon_adjustment + (cm.addon_credits_remaining - p.addon_allocated)
                else cm.addon_credits_remaining - coalesce(op.addons_included, 0) end as addons
  ) a
  where cm.id = p_membership_id
$function$;
REVOKE ALL ON FUNCTION public.membership_plan_change_figures(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.membership_plan_change_figures(uuid, uuid) TO paddock_worker;

-- The membership's plan, its billing and its credits, from change p_change_id, and the change done. The caller holds the
-- locks (the credit period's, then the membership's, then the change's). At once (p_at_renewal false): the month running now gets
-- the new plan's credits, less what has been used. At the renewal: the month running now was paid for on the old plan, so it
-- is only ever raised; the next month is the new plan's.
CREATE FUNCTION public.apply_membership_plan_change(p_change_id uuid, p_at_renewal boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c membership_plan_changes%rowtype;
  f record;
  sessions integer;
  addons integer;
  unlimited boolean;
begin
  select * into c from membership_plan_changes where id = p_change_id and status in ('charging', 'scheduled');
  if not found then raise exception 'Plan change % is not open', p_change_id; end if;
  select * into f from membership_plan_change_figures(c.membership_id, c.to_plan_id);
  if not found then raise exception 'Plan change % has no membership or no plan', p_change_id; end if;
  unlimited := f.unlimited_after or (p_at_renewal and f.unlimited_before);
  sessions := case when unlimited then 0 when p_at_renewal then greatest(f.allocated_before, f.allocated_after) else f.allocated_after end;
  addons := case when p_at_renewal then greatest(f.addons_before, f.addons_after) else f.addons_after end;
  if f.period_id is not null then
    update membership_credit_periods
    set is_unlimited = unlimited, credits_allocated = sessions, plan_adjustment = f.adjustment, plan_allocated = sessions,
        addon_adjustment = f.addon_adjustment, addon_allocated = addons
    where id = f.period_id;
  end if;
  update customer_memberships
  set plan_id = c.to_plan_id, billing_frequency = c.to_billing, addon_credits_remaining = addons,
      -- Yearly members are in the Herd from the first day, unless staff have set it by hand (refresh_herd_flags).
      is_herd = case when c.to_billing = 'yearly' and herd_override is null then true else is_herd end,
      updated_at = now()
  where id = c.membership_id;
  update membership_plan_changes
  set status = 'done', finished_at = now(), credit_period_id = f.period_id,
      sessions_before = case when f.period_id is null or f.unlimited_before then null else greatest(f.allocated_before - f.used, 0) end,
      sessions_after = case when f.period_id is null or unlimited then null else greatest(sessions - f.used, 0) end,
      addons_before = f.addons_before, addons_after = addons
  where id = c.id;
end;
$function$;
REVOKE ALL ON FUNCTION public.apply_membership_plan_change(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_membership_plan_change(uuid, boolean) TO paddock_worker;

-- As 055 left it, but changes of plan whose day has come are applied first.
CREATE OR REPLACE FUNCTION public.allocate_membership_credit_periods()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  today date := (now() at time zone 'Europe/London')::date;
  inserted integer := 0;
  due record;
begin
  -- 056: each scheduled change whose day has come, before any credits are given. Never waits for a lock: one whose
  -- membership a press holds now is left for the next run, and is given no credits until then (below).
  for due in
    select c.id, c.membership_id
    from membership_plan_changes c
    join customer_memberships cm on cm.id = c.membership_id
    where c.status = 'scheduled'
      and (c.effective_date <= today or cm.subscription_status = 'cancelled')
      -- Waiting for a card (from Wix, no subscription): it counts from the first payment here, which is when this runs again.
      and not (cm.wix_order_id is not null and coalesce(cm.stripe_subscription_id, '') = '' and cm.subscription_status <> 'cancelled')
    order by c.membership_id
  loop
    perform 1 from membership_credit_periods p where p.membership_id = due.membership_id and today between p.period_start and p.period_end for no key update skip locked;
    if not found and exists (select 1 from membership_credit_periods p where p.membership_id = due.membership_id and today between p.period_start and p.period_end) then continue; end if;
    perform 1 from customer_memberships cm where cm.id = due.membership_id for no key update skip locked;
    if not found then continue; end if;
    perform 1 from membership_plan_changes c where c.id = due.id and c.status = 'scheduled' for update skip locked;
    if not found then continue; end if;
    if exists (select 1 from customer_memberships cm join membership_plan_changes c on c.membership_id = cm.id
               where c.id = due.id and cm.subscription_status in ('active', 'past_due') and (cm.cancel_effective_date is null or cm.cancel_effective_date >= c.effective_date)) then
      perform public.apply_membership_plan_change(due.id, true);
      insert into audit_log (actor_type, actor_id, action, entity_type, entity_id, details)
      select 'system', 'credit-job', 'membership.plan_change', 'membership', c.membership_id::text,
             jsonb_build_object('changeId', c.id, 'state', 'done', 'how', 'renewal', 'kind', c.kind, 'fromPlanId', c.from_plan_id, 'toPlanId', c.to_plan_id,
                                'fromBilling', c.from_billing, 'toBilling', c.to_billing, 'effectiveDate', c.effective_date)
      from membership_plan_changes c where c.id = due.id;
    else
      update membership_plan_changes set status = 'undone', end_reason = 'ended', finished_at = now() where id = due.id;
      insert into audit_log (actor_type, actor_id, action, entity_type, entity_id, details)
      values ('system', 'credit-job', 'membership.plan_change', 'membership', due.membership_id::text, jsonb_build_object('changeId', due.id, 'state', 'undone', 'how', 'ended'));
    end if;
  end loop;

  with eligible as (
    select cm.id as membership_id, coalesce(cm.credits_from, cm.start_date) as start_date, cm.cancel_effective_date,
           p.sessions_included, p.is_unlimited,
           -- whole months elapsed since start (anchored to start day), never negative. 055: a membership imported from
           -- Wix counts from its first renewal here, so it has no period of ours until that day.
           greatest(0,
             (extract(year from age(today, coalesce(cm.credits_from, cm.start_date)))::int * 12
              + extract(month from age(today, coalesce(cm.credits_from, cm.start_date)))::int)) as n
    from customer_memberships cm
    join membership_plans p on p.id = cm.plan_id
    where cm.start_date is not null
      and cm.start_date <= today
      and (
        (cm.subscription_status = 'active' and (cm.cancel_effective_date is null or cm.cancel_effective_date >= today))
        or (cm.subscription_status = 'cancelled' and cm.cancel_effective_date >= today)
      )
      -- 056: one whose change of plan was due and couldn't be applied just now.
      and not exists (select 1 from membership_plan_changes w where w.membership_id = cm.id and w.status = 'scheduled' and w.effective_date <= today
                        and not (cm.wix_order_id is not null and coalesce(cm.stripe_subscription_id, '') = ''))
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

-- A Worker rollback that keeps 056: the credit job still applies what is scheduled, and the older Worker shows the new plan
-- from that day. A change being charged for is settled by nobody until a W96 Worker is back, so turn member_plan_changes
-- off and wait for the Orders page's list to have no plan change on it first, or fix forward.
--
-- Down (only once the Worker is back on one from before W96).
-- RUN IT AS ONE TRANSACTION: it stops with nothing changed while any change is being charged for or waiting for its renewal, or
-- any of its emails is in the outbox, and only then takes 056 away. A change already made stands: the membership keeps its
-- plan and its credits, and the record of the change goes. The function below is the one before 056, word for word:
--   LOCK TABLE public.customer_memberships, public.membership_plan_changes, public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.membership_plan_changes WHERE status IN ('charging', 'scheduled')) OR EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('membership_plan_changed', 'membership_plan_change_scheduled', 'membership_plan_change_undone')) THEN RAISE EXCEPTION 'A change of plan is still open, or its emails are still here'; END IF; END $$;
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
--       select cm.id as membership_id, coalesce(cm.credits_from, cm.start_date) as start_date, cm.cancel_effective_date,
--              p.sessions_included, p.is_unlimited,
--              -- whole months elapsed since start (anchored to start day), never negative. 055: a membership imported from
--              -- Wix counts from its first renewal here, so it has no period of ours until that day.
--              greatest(0,
--                (extract(year from age(today, coalesce(cm.credits_from, cm.start_date)))::int * 12
--                 + extract(month from age(today, coalesce(cm.credits_from, cm.start_date)))::int)) as n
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
--       returning id, membership_id, period_start
--     ), topped_up as (
--       -- 042 (WQ201): a new period after the membership's first sets its add-on credits to the plan's allowance (unused
--       -- ones don't carry over) and names the period they are for. Bonus add-on credits are left as they are. The first
--       -- period keeps what the purchase gave.
--       update customer_memberships cm
--       set addon_credits_remaining = coalesce(p.addons_included, 0),
--           addon_credits_period_id = ins.id,
--           updated_at = now()
--       from ins, membership_plans p
--       where cm.id = ins.membership_id
--         and p.id = cm.plan_id
--         and exists (select 1 from membership_credit_periods earlier
--                     where earlier.membership_id = ins.membership_id and earlier.period_start < ins.period_start)
--       returning cm.id
--     )
--     select count(*) into inserted from ins;
--     return inserted;
--   end;
--   $function$;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text, 'membership_renewed'::text, 'membership_renewal_soon'::text, 'card_expiring'::text, 'payment_date_changed'::text, 'membership_price_changed'::text, 'herd_joined'::text, 'refund_confirmation'::text, 'store_credit_added'::text, 'order_ready'::text, 'order_posted'::text, 'pass_expiring'::text, 'pass_used_up'::text, 'gift_card_expiring'::text, 'gift_card_extended'::text, 'guest_waiver_reminder'::text, 'staff_daily_summary'::text, 'staff_alert'::text, 'staff_new_booking'::text, 'wix_membership'::text, 'wix_card_reminder'::text, 'wix_pass'::text])));
--   ALTER TABLE public.membership_credit_periods DROP COLUMN plan_adjustment, DROP COLUMN plan_allocated, DROP COLUMN addon_adjustment, DROP COLUMN addon_allocated;
--   DROP FUNCTION public.apply_membership_plan_change(uuid, boolean);
--   DROP FUNCTION public.membership_plan_change_figures(uuid, uuid);
--   DROP TABLE public.membership_plan_changes;
