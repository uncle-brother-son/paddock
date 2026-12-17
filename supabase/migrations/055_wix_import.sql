-- 055: what the import from Wix needs (brief W110; Wayne, 16 Dec 2026); 16 Dec 2026.
-- NOT APPLIED by W110. The lead applies it, with Wayne's yes, AFTER 054 and BEFORE the W110 Worker is pushed.
-- The W110 Worker reads the new columns, so it must not be live before this is. The Worker before it never reads them.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * nothing in the database says that a row came from Wix.
--   * a membership's monthly credits are always counted from its start date.
--   * one booking per customer per day, and no two live bookings at overlapping times in different sessions, for every booking.
-- After:
--   * public.import_batches, one row for each run of the import, and public.import_rows, one row for each thing it made or
--     matched, by its Wix id. A second run finds them and adds only what is new; the undo reads them to take a batch out.
--   * customer_memberships.wix_order_id, customer_session_passes.wix_order_id and bookings.wix_booking_id: the Wix id of an
--     imported row, null on every other.
--   * customer_memberships.credits_from: the day an imported membership's monthly credits count from, null on every other.
--     Example: Bea joined on Wix on 31 July and next pays on 30 December. Her credits here run from 30 December, not from a
--     31st, so her first month here never overlaps the days she has already paid Wix for.
--   * bookings.paid_elsewhere: the note staff see, "Paid on Wix", null on every other booking.
--   * bookings.wix_overlap: true only on an imported booking that overlaps another, which Wix allowed and this database refuses.
--     It ends when the booking is moved.
--   * the one-a-day rule lets an imported booking in, and lets its status change while it stays in its session. A booking made
--     here is still refused on a day the customer has an imported one, and so is an imported one moved onto such a day.
--   * email_settings.wix_emails: off. While it is off nothing is sent about an imported membership or pass.
--   * three more kinds of email.
--
-- What changes, exactly: two new tables, seven new columns, three indexes, two functions
-- (allocate_membership_credit_periods, enforce_one_booking_per_customer_day), one exclusion constraint on bookings and the
-- email kinds' check. No row's existing value is changed, and nothing is sent.
--
-- Locks: bookings, customer_memberships, customer_session_passes, email_outbox and email_settings for a moment, while columns
-- are added and the two constraints are checked against their rows (28 bookings on 16 Dec 2026). lock_timeout is 5s: if a
-- long transaction holds one, this stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect as shown (054 applied); if not, stop and tell the builder.
--   * 054 is in, and nothing of 055 is there:
--         SELECT to_regclass('public.klaviyo_outbox') IS NOT NULL AS has_054, to_regclass('public.import_batches') IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('wix_order_id', 'wix_booking_id', 'wix_overlap', 'paid_elsewhere', 'credits_from', 'wix_emails')) AS no_055;
--     -> true, true
--
-- Checks after applying (each answers as shown):
--   * the switch is off, and no row is marked as Wix's:
--         SELECT (SELECT bool_or(wix_emails) FROM public.email_settings) AS emails_on, (SELECT count(*) FROM public.customer_memberships WHERE wix_order_id IS NOT NULL OR credits_from IS NOT NULL) + (SELECT count(*) FROM public.customer_session_passes WHERE wix_order_id IS NOT NULL) + (SELECT count(*) FROM public.bookings WHERE wix_booking_id IS NOT NULL OR paid_elsewhere IS NOT NULL OR wix_overlap) + (SELECT count(*) FROM public.import_rows) AS wix_rows;
--     -> false, 0
--   * what the Worker's role may do (read, add, change, delete) with the two tables:
--         SELECT string_agg(has_table_privilege('paddock_worker', t, 'SELECT')::int::text || has_table_privilege('paddock_worker', t, 'INSERT')::int::text || has_table_privilege('paddock_worker', t, 'UPDATE')::int::text || has_table_privilege('paddock_worker', t, 'DELETE')::int::text, ' ' ORDER BY n) AS rights FROM unnest(ARRAY['public.import_batches', 'public.import_rows']) WITH ORDINALITY AS tables(t, n);
--     -> 1110 1111
--   * nobody signed in to the website, or with no login, may read or change either, and each has row security on:
--         SELECT bool_or(has_table_privilege(role, t, 'SELECT, INSERT, UPDATE, DELETE')) AS anyone, (SELECT count(*) FROM pg_class WHERE oid IN ('public.import_batches'::regclass, 'public.import_rows'::regclass) AND relrowsecurity) AS row_security FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role CROSS JOIN unnest(ARRAY['public.import_batches', 'public.import_rows']) AS t;
--     -> false, 2
--   * the hourly credit job still runs, and makes nothing it has already made:
--         SELECT public.allocate_membership_credit_periods() >= 0 AS ran, public.allocate_membership_credit_periods() AS again;
--     -> true, 0

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('wix', 'rehearsal')),
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.import_batches IS 'One row for each run of the import from Wix (W110), or of its rehearsal. undone_at is when the undo took its rows out.';
REVOKE ALL ON public.import_batches FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.import_batches TO paddock_worker;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.import_batches FROM paddock_worker;

CREATE TABLE public.import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.import_batches (id),
  kind text NOT NULL CHECK (kind IN ('customer', 'membership', 'pass', 'session', 'booking', 'gift_card')),
  wix_id text NOT NULL,
  entity_id uuid NOT NULL,
  made boolean NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT import_rows_once UNIQUE (kind, wix_id)
);
CREATE INDEX import_rows_batch_id_idx ON public.import_rows (batch_id);
ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.import_rows IS 'One row for each thing the import from Wix made or matched (W110), by its Wix id: what a second run leaves alone, and what the undo takes out (only the rows it made). A customer is kept by a hash of their address, never the address. Holds no name, address or phone number.';
REVOKE ALL ON public.import_rows FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_rows TO paddock_worker;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.import_rows FROM paddock_worker;

ALTER TABLE public.customer_memberships ADD COLUMN wix_order_id text, ADD COLUMN credits_from date;
CREATE UNIQUE INDEX customer_memberships_wix_order_id_key ON public.customer_memberships (wix_order_id) WHERE wix_order_id IS NOT NULL;
COMMENT ON COLUMN public.customer_memberships.wix_order_id IS 'The Wix order an imported membership came from (W110). With no Stripe subscription and no last day, the membership is waiting for a card.';
COMMENT ON COLUMN public.customer_memberships.credits_from IS 'The day monthly credit periods count from when it is not start_date (W110): an imported membership''s first renewal here.';

ALTER TABLE public.customer_session_passes ADD COLUMN wix_order_id text;
CREATE UNIQUE INDEX customer_session_passes_wix_order_id_key ON public.customer_session_passes (wix_order_id) WHERE wix_order_id IS NOT NULL;
COMMENT ON COLUMN public.customer_session_passes.wix_order_id IS 'The Wix order an imported pass came from (W110).';

ALTER TABLE public.bookings ADD COLUMN wix_booking_id text, ADD COLUMN paid_elsewhere text, ADD COLUMN wix_overlap boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX bookings_wix_booking_id_key ON public.bookings (wix_booking_id) WHERE wix_booking_id IS NOT NULL;
ALTER TABLE public.bookings ADD CONSTRAINT bookings_wix_overlap_check CHECK (NOT wix_overlap OR wix_booking_id IS NOT NULL);
COMMENT ON COLUMN public.bookings.wix_booking_id IS 'The Wix booking an imported booking came from (W110).';
COMMENT ON COLUMN public.bookings.paid_elsewhere IS 'Where an imported booking was paid for, as staff read it (W110): "Paid on Wix". No payment here stands behind it.';
COMMENT ON COLUMN public.bookings.wix_overlap IS 'An imported booking that overlaps another in a different session (W110): bookings_no_cross_session_overlap leaves it out until it is moved.';

ALTER TABLE public.bookings DROP CONSTRAINT bookings_no_cross_session_overlap;
ALTER TABLE public.bookings ADD CONSTRAINT bookings_no_cross_session_overlap EXCLUDE USING gist (tstzrange(start_time, end_time, '[)'::text) WITH &&, session_id WITH <>) WHERE ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'payment_needed'::text])) AND NOT wix_overlap);

ALTER TABLE public.email_settings ADD COLUMN wix_emails boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.email_settings.wix_emails IS 'Whether emails about memberships and passes imported from Wix may go (W110), and whether one with no card by its payment day may start its three days before it ends (W110b). Off until Wayne has approved the words; what is owed meanwhile is held, not lost.';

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
  'wix_membership', 'wix_card_reminder', 'wix_pass'));

-- As 042 left it, but the periods count from credits_from when the membership has one.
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

CREATE OR REPLACE FUNCTION public.enforce_one_booking_per_customer_day()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_day DATE;
BEGIN
  -- 055: an imported booking is let in whatever Wix allowed, and may change its status while it stays where it is. Once it
  -- moves it is a booking like any other, and the overlap rule counts it again.
  IF NEW.wix_booking_id IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      RETURN NEW;
    END IF;
    IF NEW.session_id = OLD.session_id AND NEW.customer_id = OLD.customer_id THEN
      RETURN NEW;
    END IF;
    IF NEW.session_id <> OLD.session_id THEN
      NEW.wix_overlap := false;
    END IF;
  END IF;

  IF NEW.status NOT IN ('pending', 'confirmed', 'payment_needed') THEN
    RETURN NEW;
  END IF;

  SELECT (s.start_time AT TIME ZONE 'UTC')::DATE INTO v_day
  FROM sessions s WHERE s.id = NEW.session_id;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.customer_id::TEXT || v_day::TEXT, 0));

  IF EXISTS (
    SELECT 1
    FROM bookings b
    JOIN sessions s ON s.id = b.session_id
    WHERE b.customer_id = NEW.customer_id
      AND b.id <> NEW.id
      AND b.status IN ('pending', 'confirmed', 'payment_needed')
      AND (s.start_time AT TIME ZONE 'UTC')::DATE = v_day
  ) THEN
    RAISE EXCEPTION 'This customer already has a booking on %. Only one booking per customer per day is allowed.',
      to_char(v_day, 'DD Mon YYYY');
  END IF;

  RETURN NEW;
END;
$function$;

-- A Worker rollback that keeps 055: a Worker from before W110 reads none of the new columns. It would send the failed-payment
-- and Payment needed emails of an imported membership whatever the switch says, so undo the import first, or fix forward.
--
-- Down (only after the import's undo, and once the Worker is back on one from before W110).
-- RUN IT AS ONE TRANSACTION: it stops with nothing changed while anything imported from Wix is still here, and only then
-- takes 055 away. The two functions below are the ones before 055, word for word:
--   LOCK TABLE public.bookings, public.customer_memberships, public.customer_session_passes, public.email_outbox, public.import_rows IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.import_rows) OR EXISTS (SELECT 1 FROM public.bookings WHERE wix_booking_id IS NOT NULL) OR EXISTS (SELECT 1 FROM public.customer_memberships WHERE wix_order_id IS NOT NULL OR credits_from IS NOT NULL) OR EXISTS (SELECT 1 FROM public.customer_session_passes WHERE wix_order_id IS NOT NULL) OR EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('wix_membership', 'wix_card_reminder', 'wix_pass')) THEN RAISE EXCEPTION 'Something imported from Wix is still here'; END IF; END $$;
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
--   CREATE OR REPLACE FUNCTION public.enforce_one_booking_per_customer_day()
--    RETURNS trigger
--    LANGUAGE plpgsql
--   AS $function$
--   DECLARE
--     v_day DATE;
--   BEGIN
--     IF NEW.status NOT IN ('pending', 'confirmed', 'payment_needed') THEN
--       RETURN NEW;
--     END IF;
--
--     SELECT (s.start_time AT TIME ZONE 'UTC')::DATE INTO v_day
--     FROM sessions s WHERE s.id = NEW.session_id;
--
--     PERFORM pg_advisory_xact_lock(hashtextextended(NEW.customer_id::TEXT || v_day::TEXT, 0));
--
--     IF EXISTS (
--       SELECT 1
--       FROM bookings b
--       JOIN sessions s ON s.id = b.session_id
--       WHERE b.customer_id = NEW.customer_id
--         AND b.id <> NEW.id
--         AND b.status IN ('pending', 'confirmed', 'payment_needed')
--         AND (s.start_time AT TIME ZONE 'UTC')::DATE = v_day
--     ) THEN
--       RAISE EXCEPTION 'This customer already has a booking on %. Only one booking per customer per day is allowed.',
--         to_char(v_day, 'DD Mon YYYY');
--     END IF;
--
--     RETURN NEW;
--   END;
--   $function$;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text, 'membership_renewed'::text, 'membership_renewal_soon'::text, 'card_expiring'::text, 'payment_date_changed'::text, 'membership_price_changed'::text, 'herd_joined'::text, 'refund_confirmation'::text, 'store_credit_added'::text, 'order_ready'::text, 'order_posted'::text, 'pass_expiring'::text, 'pass_used_up'::text, 'gift_card_expiring'::text, 'gift_card_extended'::text, 'guest_waiver_reminder'::text, 'staff_daily_summary'::text, 'staff_alert'::text, 'staff_new_booking'::text])));
--   ALTER TABLE public.email_settings DROP COLUMN wix_emails;
--   ALTER TABLE public.bookings DROP CONSTRAINT bookings_no_cross_session_overlap;
--   ALTER TABLE public.bookings ADD CONSTRAINT bookings_no_cross_session_overlap EXCLUDE USING gist (tstzrange(start_time, end_time, '[)'::text) WITH &&, session_id WITH <>) WHERE ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'payment_needed'::text])));
--   ALTER TABLE public.bookings DROP COLUMN wix_overlap, DROP COLUMN paid_elsewhere, DROP COLUMN wix_booking_id;
--   ALTER TABLE public.customer_session_passes DROP COLUMN wix_order_id;
--   ALTER TABLE public.customer_memberships DROP COLUMN credits_from, DROP COLUMN wix_order_id;
--   DROP TABLE public.import_rows;
--   DROP TABLE public.import_batches;
