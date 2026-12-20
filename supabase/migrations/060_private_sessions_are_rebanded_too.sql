-- 060: saving a day's band windows also re-bands future private sessions nobody has booked (brief W134 item 9; WQ484);
-- 20 Dec 2026.
-- NOT APPLIED by W134. The lead applies it, with Wayne's yes. Either order with the W134 Worker is safe: before this, that
-- Worker's save re-bands the public sessions only, as today, and says 0 private ones; the Worker before it calls the same
-- function and would show both kinds in its one figure.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * a save of a day's band windows (the staff app's Pricing page) calls reassign_session_bands(), which changes the band
--     of future PUBLIC sessions only. Example: on 19 Dec 2026 the weekend windows changed and 112 private sessions were left
--     on the old band, at the old price, until they were changed by hand.
-- After:
--   * it changes future private sessions too, under the same rules (the band was not set by hand; the session starts from
--     p_from on; the band would really change), and only those with no live booking. A booking that isn't cancelled keeps
--     its session's band, as its price was agreed at it.
--
-- What changes, exactly: one function replaced. It keeps its name, its argument and default, its answer (how many sessions
-- changed, now of both kinds), its language and its grants. No session is changed by the migration itself: the first save
-- of a day's windows after it does that. A save re-bands every day's sessions that are on the wrong band, not only the saved
-- day's, as it always has for public ones: see the check below.
--
-- The Worker's list of the sessions it locks first (SESSIONS_TO_REBAND_SQL, web/server/rules/pricing/admin.ts) has the same
-- conditions. Change one, change the other.
--
-- Check first (read-only):
--   * the private sessions the next save would change (expect 0: they were put right by hand on 19 Dec. If not 0, they are on
--     a band the windows don't give them; look at them before applying):
--         SELECT count(*) AS would_change FROM public.sessions s WHERE s.type = 'private' AND NOT s.band_overridden AND s.start_time >= ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND s.band_id IS DISTINCT FROM public.band_for_session_start(s.start_time) AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled');
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * the function is the new one, and the Worker may still call it:
--         SELECT pg_get_functiondef('public.reassign_session_bands(timestamp with time zone)'::regprocedure) LIKE '%s.type = ''private''%' AS is_new, has_function_privilege('paddock_worker', 'public.reassign_session_bands(timestamp with time zone)', 'EXECUTE') AS worker_may_call;
--     -> true, true

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.reassign_session_bands(p_from timestamp with time zone DEFAULT ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC'))
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE sessions s
  SET band_id = band_for_session_start(s.start_time)
  WHERE (s.type = 'public'
         OR (s.type = 'private'
             AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled')))
    AND s.band_overridden = false
    AND s.start_time >= p_from
    AND s.band_id IS DISTINCT FROM band_for_session_start(s.start_time);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

-- Down (the function as 032 left it; no session is changed back). RUN IT AS ONE TRANSACTION.
--   SET LOCAL lock_timeout = '5s';
--   CREATE OR REPLACE FUNCTION public.reassign_session_bands(p_from timestamp with time zone DEFAULT ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC'))
--    RETURNS integer
--    LANGUAGE plpgsql
--   AS $function$
--   DECLARE
--     v_count INTEGER;
--   BEGIN
--     UPDATE sessions s
--     SET band_id = band_for_session_start(s.start_time)
--     WHERE s.type = 'public'
--       AND s.band_overridden = false
--       AND s.start_time >= p_from
--       AND s.band_id IS DISTINCT FROM band_for_session_start(s.start_time);
--
--     GET DIAGNOSTICS v_count = ROW_COUNT;
--     RETURN v_count;
--   END;
--   $function$;
