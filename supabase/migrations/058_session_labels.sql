-- 058: a session can have a label, "Women Only" or "Silent" (brief W123; the client's WQ417 and Wayne's WQ425); 19 Dec 2026.
-- NOT APPLIED by W123. The lead applies it, with Wayne's yes, BEFORE the W123 Worker is pushed.
-- The W123 Worker reads the new columns wherever it names a session, so it must not be live before this is. The Worker before
-- it never reads them. It doesn't matter whether 057 (no Tuesday in it) or the import from Wix has run first.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * a session's only name is its service type's, so nobody can tell that Tuesday 17:45 is for women only.
-- After:
--   * service_type_schedule_slots.label and sessions.label: text, 1 to 40 characters with no space at either end, or null (none).
--     The Worker names a session "Contrast Therapy - Women Only" from it (server/rules/sessions/session-name.ts). It is a name
--     and nothing else: the price, band, credits, passes, capacity and the one-sauna rule go by the service type, as before.
--   * generate_upcoming_sessions() gives each session it makes its slot's label (a day reopened by Unblock Day is made by this
--     job too). Nothing else in it changes.
--   * the Contrast Therapy (public) slots on Tuesday at 17:45 and 19:00 are labelled "Women Only" and "Silent", and so is every
--     session of theirs still to come, a blocked one too. The private slots and sessions at those times have no label.
--   * one audit row, `timetable.labelled` by `migration-058`, with the slots and the sessions labelled.
--
-- To change a label later (until the staff app can), run both, as one transaction, with the weekday (0 is Sunday), time and words:
--     UPDATE public.service_type_schedule_slots SET label = 'Silent', updated_at = now() WHERE service_type_id = 'c31f1771-aed9-425b-a1d4-826e194a6202' AND day_of_week = 2 AND start_time = '19:00';
--     UPDATE public.sessions SET label = 'Silent' WHERE service_type_id = 'c31f1771-aed9-425b-a1d4-826e194a6202' AND start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND extract(dow FROM start_time AT TIME ZONE 'UTC') = 2 AND (start_time AT TIME ZONE 'UTC')::time = '19:00';
--   A slot staff remove and add again has no label, and neither do the sessions made from it after.
--
-- Locks: the nightly job's own row, then both tables for a moment, while the columns are added and the labels written.
-- lock_timeout is 5s: if a long transaction holds one, this stops rather than queueing every booking behind it; run it again.
--
-- Check first (read-only). Expect as shown; if not, stop and tell the builder.
--   * the nightly job is the one 034 left, word for word, and neither column is there yet:
--         SELECT (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.generate_upcoming_sessions(integer)'::regprocedure) AS job, (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('sessions', 'service_type_schedule_slots') AND column_name = 'label') AS columns_there;
--     -> 61ebe9aa39ab678170e696b8996c4faf, 0
--   * the two slots, each once, and how many sessions of theirs are still to come:
--         SELECT string_agg(to_char(sl.start_time, 'HH24:MI') || ' ' || (SELECT count(*) FROM public.sessions s WHERE s.service_type_id = sl.service_type_id AND s.start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND extract(dow FROM s.start_time AT TIME ZONE 'UTC') = 2 AND (s.start_time AT TIME ZONE 'UTC')::time = sl.start_time), ', ' ORDER BY sl.start_time) AS slots FROM public.service_type_schedule_slots sl WHERE sl.service_type_id = 'c31f1771-aed9-425b-a1d4-826e194a6202' AND sl.day_of_week = 2 AND sl.start_time IN ('17:45', '19:00');
--     -> 17:45 14, 19:00 14
--     (On 19 Dec, made up to 27 March. The job adds one of each for every Tuesday it reaches: the next is 30 March. From 22 Dec
--     at 17:45 each is one fewer once it has started.)
--
-- Checks after applying (each answers as shown):
--   * the labelled slots, and there are no others:
--         SELECT string_agg(st.name || ' ' || sl.day_of_week || ' ' || to_char(sl.start_time, 'HH24:MI') || ' ' || sl.label, ', ' ORDER BY sl.start_time) AS slots FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE sl.label IS NOT NULL;
--     -> Contrast Therapy 2 17:45 Women Only, Contrast Therapy 2 19:00 Silent
--   * the labelled sessions, by label, type, weekday and time (the two counts as in "Check first"):
--         SELECT string_agg(what || ' ' || n, ', ' ORDER BY what) AS sessions FROM (SELECT s.label || ': ' || st.name || ' ' || extract(dow FROM s.start_time AT TIME ZONE 'UTC') || ' ' || to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') AS what, count(*) AS n FROM public.sessions s JOIN public.service_types st ON st.id = s.service_type_id WHERE s.label IS NOT NULL GROUP BY 1) x;
--     -> Silent: Contrast Therapy 2 19:00 14, Women Only: Contrast Therapy 2 17:45 14
--   * no session still to come at a labelled slot's time is without its label (run it again the morning after):
--         SELECT count(*) AS without FROM public.sessions s JOIN public.service_type_schedule_slots sl ON sl.service_type_id = s.service_type_id AND sl.day_of_week = extract(dow FROM s.start_time AT TIME ZONE 'UTC') AND sl.start_time = (s.start_time AT TIME ZONE 'UTC')::time WHERE s.start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND s.label IS DISTINCT FROM sl.label;
--     -> 0
--   * the job is the new one, it still runs as its owner, and the Worker may read both columns:
--         SELECT md5(prosrc) AS job, prosecdef AS as_owner, has_column_privilege('paddock_worker', 'public.sessions', 'label', 'SELECT') AND has_column_privilege('paddock_worker', 'public.service_type_schedule_slots', 'label', 'SELECT') AS may_read FROM pg_proc WHERE oid = 'public.generate_upcoming_sessions(integer)'::regprocedure;
--     -> 6ae427c01acd5954fb24fa6c201af487, true, true
--   * what the audit row says it did:
--         SELECT jsonb_array_length(details->'slots') AS slots, jsonb_array_length(details->'sessions') AS sessions FROM public.audit_log WHERE action = 'timetable.labelled' AND actor_id = 'migration-058';
--     -> 2, 28

SET LOCAL lock_timeout = '5s';

-- The nightly job's own row first, so it isn't half way through a run.
DO $$ BEGIN PERFORM 1 FROM public.sessions_made_up_to WHERE id FOR UPDATE; END $$;

ALTER TABLE public.service_type_schedule_slots ADD COLUMN label text CONSTRAINT service_type_schedule_slots_label_check CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 40);
ALTER TABLE public.sessions ADD COLUMN label text CONSTRAINT sessions_label_check CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 40);
COMMENT ON COLUMN public.service_type_schedule_slots.label IS 'What its sessions are called after their type''s name ("Women Only"), or null. The nightly job copies it to each session it makes (058).';
COMMENT ON COLUMN public.sessions.label IS 'What it is called after its type''s name ("Women Only"), or null. A name only: prices and rules go by the type (058).';

CREATE OR REPLACE FUNCTION public.generate_upcoming_sessions(horizon_days integer DEFAULT 98)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_edge date; v_target date; v_inserted int; v_skipped date[]; v_days date[]; v_open date[]; v_closed date[];
begin
  -- 032 (W51-1): the band guard, shared, before anything is written. A band-window save holds these rows, so a
  -- session made here is banded by the windows the save leaves, and a save that starts later waits for this run.
  perform 1 from session_bands order by id for share;
  v_target := (now() at time zone 'Europe/London')::date + horizon_days;
  -- 032 (GB3): the job's own date, not the furthest session. Locked, so two runs at once take turns. With no row
  -- (a database never set up) it starts from today, and writes the row below.
  select made_up_to, closed_days_skipped into v_edge, v_skipped from sessions_made_up_to where id for update;
  if not found then v_edge := (now() at time zone 'Europe/London')::date - 1; v_skipped := '{}'; end if;
  -- 032 (closed dates): the days this run is for. Each day after the job's date up to the target, and each closed
  -- day an earlier run left out that hasn't passed. Then one lock for each, in date order: the lock Block Day,
  -- Unblock Day and a one-off session take for their date, so no date is closed or reopened while this run makes it.
  -- Then which of them are closed, read after the locks (a new statement sees what a press that held one committed).
  select coalesce(array_agg(q.day order by q.day), '{}') into v_days
    from (select g.day_ts::date as day from generate_series((v_edge + 1)::timestamp, v_target::timestamp, interval '1 day') as g(day_ts)
          union
          select s.day from unnest(v_skipped) as s(day) where s.day >= (now() at time zone 'Europe/London')::date) q;
  if v_days = '{}' then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('session_day:' || to_char(l.day, 'YYYY-MM-DD'), 0)) from unnest(v_days) as l(day);
  select coalesce(array_agg(q.day order by q.day) filter (where c.closed_on is null), '{}'),
         coalesce(array_agg(q.day order by q.day) filter (where c.closed_on is not null), '{}')
    into v_open, v_closed
    from unnest(v_days) as q(day) left join closed_dates c on c.closed_on = q.day;

  insert into sessions (service_type_id, start_time, end_time, type, capacity, status, label)
  -- 058: a session has its slot's label ('Women Only'), or none.
  -- 034 (H11): a session's time is London's wall-clock digits stored as UTC, named here, so the row is the same
  -- whatever zone the connection running the job is in.
  select svc.id, ((d.day + sl.start_time) at time zone 'UTC'),
         ((d.day + sl.start_time) at time zone 'UTC') + (svc.duration || ' minutes')::interval,
         svc.booking_type, svc.capacity, 'open', sl.label
  from unnest(v_open) as g(day_ts)
  cross join lateral (select g.day_ts::date as day) d
  join service_type_schedule_slots sl on sl.day_of_week = extract(dow from d.day)::smallint
  join service_types svc on svc.id = sl.service_type_id
  where svc.active and svc.duration is not null and svc.duration > 0 and svc.booking_type is not null
  on conflict (service_type_id, start_time) do nothing;

  get diagnostics v_inserted = row_count;
  -- 032 (GB3): made up to the target, whether or not any slot fell on those days (never moved back by a run with a
  -- shorter horizon). The closed days this run left out are kept, so a later run makes one that has been reopened.
  insert into sessions_made_up_to (id, made_up_to, closed_days_skipped) values (true, greatest(v_edge, v_target), v_closed)
  on conflict (id) do update set made_up_to = excluded.made_up_to, closed_days_skipped = excluded.closed_days_skipped, updated_at = now();
  return v_inserted;
end $function$;

DO $migration$
DECLARE
  -- Contrast Therapy, the public one.
  v_public CONSTANT uuid := 'c31f1771-aed9-425b-a1d4-826e194a6202';
  v_slots jsonb;
  v_sessions jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.service_types WHERE id = v_public AND booking_type = 'public' AND name = 'Contrast Therapy') THEN
    RAISE EXCEPTION 'Migration 058 stopped: Contrast Therapy is not the service type it was written for. Nothing was changed.';
  END IF;

  WITH labelled AS (
    UPDATE public.service_type_schedule_slots
       SET label = CASE start_time WHEN TIME '17:45' THEN 'Women Only' ELSE 'Silent' END, updated_at = now()
     WHERE service_type_id = v_public AND day_of_week = 2 AND start_time IN (TIME '17:45', TIME '19:00')
    RETURNING id, start_time, label)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'start', to_char(start_time, 'HH24:MI'), 'label', label) ORDER BY start_time), '[]') INTO v_slots FROM labelled;
  IF jsonb_array_length(v_slots) <> 2 THEN
    RAISE EXCEPTION 'Migration 058 stopped: % of the two Tuesday slots (17:45 and 19:00) are there. Nothing was changed.', jsonb_array_length(v_slots);
  END IF;

  WITH labelled AS (
    UPDATE public.sessions s
       SET label = sl.label
      FROM public.service_type_schedule_slots sl
     WHERE sl.label IS NOT NULL AND s.service_type_id = sl.service_type_id
       AND extract(dow FROM s.start_time AT TIME ZONE 'UTC') = sl.day_of_week AND (s.start_time AT TIME ZONE 'UTC')::time = sl.start_time
       -- Still to come, on the wall clock sessions store their times in: London's, labelled UTC.
       AND s.start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC')
    RETURNING s.id, s.start_time, s.label)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'start', to_char(start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'), 'label', label) ORDER BY start_time), '[]') INTO v_sessions FROM labelled;

  INSERT INTO public.audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
  VALUES ('system', 'migration-058', 'timetable.labelled', 'timetable', '058', 'migration-058', jsonb_build_object('brief', 'W123', 'slots', v_slots, 'sessions', v_sessions));
  RAISE NOTICE 'Migration 058: % slots and % sessions labelled.', jsonb_array_length(v_slots), jsonb_array_length(v_sessions);
END
$migration$;

-- Down (only once the Worker from before W123 is live again: the W123 Worker reads the columns). RUN IT AS ONE TRANSACTION.
-- Every label goes, so the Women Only and Silent sessions are sold as ordinary ones again: block them first if that matters.
--   SET LOCAL lock_timeout = '5s';
--   CREATE OR REPLACE FUNCTION public.generate_upcoming_sessions(horizon_days integer DEFAULT 98)
--    RETURNS integer
--    LANGUAGE plpgsql
--    SECURITY DEFINER
--    SET search_path TO 'public'
--   AS $function$
--   declare v_edge date; v_target date; v_inserted int; v_skipped date[]; v_days date[]; v_open date[]; v_closed date[];
--   begin
--     -- 032 (W51-1): the band guard, shared, before anything is written. A band-window save holds these rows, so a
--     -- session made here is banded by the windows the save leaves, and a save that starts later waits for this run.
--     perform 1 from session_bands order by id for share;
--     v_target := (now() at time zone 'Europe/London')::date + horizon_days;
--     -- 032 (GB3): the job's own date, not the furthest session. Locked, so two runs at once take turns. With no row
--     -- (a database never set up) it starts from today, and writes the row below.
--     select made_up_to, closed_days_skipped into v_edge, v_skipped from sessions_made_up_to where id for update;
--     if not found then v_edge := (now() at time zone 'Europe/London')::date - 1; v_skipped := '{}'; end if;
--     -- 032 (closed dates): the days this run is for. Each day after the job's date up to the target, and each closed
--     -- day an earlier run left out that hasn't passed. Then one lock for each, in date order: the lock Block Day,
--     -- Unblock Day and a one-off session take for their date, so no date is closed or reopened while this run makes it.
--     -- Then which of them are closed, read after the locks (a new statement sees what a press that held one committed).
--     select coalesce(array_agg(q.day order by q.day), '{}') into v_days
--       from (select g.day_ts::date as day from generate_series((v_edge + 1)::timestamp, v_target::timestamp, interval '1 day') as g(day_ts)
--             union
--             select s.day from unnest(v_skipped) as s(day) where s.day >= (now() at time zone 'Europe/London')::date) q;
--     if v_days = '{}' then return 0; end if;
--     perform pg_advisory_xact_lock(hashtextextended('session_day:' || to_char(l.day, 'YYYY-MM-DD'), 0)) from unnest(v_days) as l(day);
--     select coalesce(array_agg(q.day order by q.day) filter (where c.closed_on is null), '{}'),
--            coalesce(array_agg(q.day order by q.day) filter (where c.closed_on is not null), '{}')
--       into v_open, v_closed
--       from unnest(v_days) as q(day) left join closed_dates c on c.closed_on = q.day;
--
--     insert into sessions (service_type_id, start_time, end_time, type, capacity, status)
--     -- 034 (H11): a session's time is London's wall-clock digits stored as UTC, named here, so the row is the same
--     -- whatever zone the connection running the job is in.
--     select svc.id, ((d.day + sl.start_time) at time zone 'UTC'),
--            ((d.day + sl.start_time) at time zone 'UTC') + (svc.duration || ' minutes')::interval,
--            svc.booking_type, svc.capacity, 'open'
--     from unnest(v_open) as g(day_ts)
--     cross join lateral (select g.day_ts::date as day) d
--     join service_type_schedule_slots sl on sl.day_of_week = extract(dow from d.day)::smallint
--     join service_types svc on svc.id = sl.service_type_id
--     where svc.active and svc.duration is not null and svc.duration > 0 and svc.booking_type is not null
--     on conflict (service_type_id, start_time) do nothing;
--
--     get diagnostics v_inserted = row_count;
--     -- 032 (GB3): made up to the target, whether or not any slot fell on those days (never moved back by a run with a
--     -- shorter horizon). The closed days this run left out are kept, so a later run makes one that has been reopened.
--     insert into sessions_made_up_to (id, made_up_to, closed_days_skipped) values (true, greatest(v_edge, v_target), v_closed)
--     on conflict (id) do update set made_up_to = excluded.made_up_to, closed_days_skipped = excluded.closed_days_skipped, updated_at = now();
--     return v_inserted;
--   end $function$;
--   ALTER TABLE public.sessions DROP COLUMN label;
--   ALTER TABLE public.service_type_schedule_slots DROP COLUMN label;
