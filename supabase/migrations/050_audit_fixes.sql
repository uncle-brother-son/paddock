-- 050: no sign-in by password; rights nobody uses taken away; the Worker may delete an opt-out; two email kinds
-- (brief W92z2: the W92z audit's S-presignup, M-herd-rpc, N-emails 5 and 6; WQ264); 14 Dec 2026.
-- NOT APPLIED by W92z2. The lead applies it, with Wayne's yes, BEFORE the W92z2 Worker is pushed, and BEFORE Wayne turns
-- the hook on in Supabase's dashboard (the switch names a function this file makes: part 1).
-- Safe in either order with the Worker: the Worker before W92z2 uses nothing 050 takes away and nothing it adds, and the
-- W92z2 Worker asks the database first before it writes a row of a new kind or deletes an opt-out. So the order is for
-- the customer, not for safety: WITHOUT 050 NO BOOKER IS EMAILED WHEN THE DESK TAKES A GUEST OR SOME EVENT PLACES OFF, AND
-- TICKING "BOOKING REMINDERS" BACK ON DOESN'T CLEAR AN EARLIER "DON'T SEND ME REMINDERS".
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- It does five things.
--
-- 1. SIGN-IN BY PASSWORD REFUSED (S-presignup; WQ264's second fix; the first is the "Confirm signup" email with no
--    button, which Wayne pastes).
--    Before: Supabase's email sign-in takes a password as well as a code, and has no switch for codes only. The website
--    only ever asks for a code. But anyone can send Supabase a sign-up with a member's address and a password of their
--    own, and if that member then confirms the login, sign in as them with it.
--    After: a function, public.custom_access_token_hook(jsonb), for Supabase's "Customize Access Token (JWT) Claims"
--    hook. Once the hook is on, Supabase Auth calls it, as its own role supabase_auth_admin, inside the transaction that
--    makes every access token (each sign-in, and each refresh of one), with what it is about to put in the token and how
--    the person proved who they are (`authentication_method`). For a password the function answers with an error, and
--    Supabase then makes no token and no session (it rolls the sign-in back and answers 403 with the function's words).
--    For anything else it gives back what it was sent, unchanged. It reads and writes no table.
--      - refused: `authentication_method` = `password` (Supabase's password sign-in, and a sign-up that signs in at
--        once); and a refresh of a session first made with a password (`claims.amr` names `password`), so one opened
--        before the switch goes on can't be kept alive.
--      - not refused (each read in Supabase Auth's own code at v2.199.0, the version live runs): the emailed code and the
--        button in our "Magic Link" email (both `otp`: every POST /verify), Change email's code (`otp`), and a refresh
--        of any of those (`token_refresh`, its `amr` still `otp`). Supabase's other methods (`magiclink`,
--        `email/signup`, `recovery`, `email_change`, `invite`, `oauth` and the rest) are let through too: the website
--        uses none of them, and refusing only `password` means a method Supabase adds or renames can't lock customers
--        out.
--    THE FUNCTION DOES NOTHING UNTIL WAYNE TURNS THE HOOK ON: Supabase dashboard > Authentication > Hooks > "Customize
--    Access Token (JWT) Claims hook" > Postgres > schema `public` > function `custom_access_token_hook` > enable. The
--    same switch turns it off; nothing in the database changes either way.
--    Example: Sam signs in with the code from his email. Supabase asks the function with `"authentication_method":
--    "otp"`, gets its question back, and signs him in as before. Someone who has set a password on a login sends it to
--    /auth/v1/token?grant_type=password: the function answers `{"error": {"http_code": 403, "message": "Passwords are
--    not used for The Paddock. Sign in with the code we email you."}}`, Supabase answers them 403 with those words, and
--    no session is made.
--
-- 2. TWO FUNCTIONS NO LONGER EVERYONE'S TO RUN (M-herd-rpc).
--    Before: public.refresh_herd_flags() and public.rls_auto_enable() run as their owner, postgres (SECURITY DEFINER),
--    and anyone may run them: both were made before the migrations, with Postgres' own default (EXECUTE for PUBLIC). So
--    the website's public key can call the first through Supabase's Data API (POST /rest/v1/rpc/refresh_herd_flags) and
--    run its UPDATE of customer_memberships as postgres.
--    After: only their owner and the Worker's role may run them. The hourly job (`refresh-herd-flags`, which runs as
--    postgres, the owner) and the Worker's own call (catalog/plans.ts, as paddock_worker) go on as before.
--    rls_auto_enable is the function of live's event trigger `ensure_rls`: Postgres runs it for the trigger whoever
--    made the table, whether or not they may run it themselves.
--    NOTE for every later migration: a new function in public is still everyone's unless its own migration takes
--    PUBLIC's EXECUTE away (as 047 did and part 1 does). The default for what postgres makes in public only ADDS the
--    Worker's role; it can't remove Postgres' own default. The last check below finds one that was missed.
--
-- 3. RIGHTS ON TABLES THAT ANON AND AUTHENTICATED NEVER USE (M-herd-rpc's optional part).
--    Before: the two roles Supabase's Data API runs requests as hold TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on 45
--    tables and the one view (every one but 047's account_close_codes and 049's reminder_opt_outs), and every table
--    postgres makes in public gives them the same. No API Supabase offers can use those rights, and nothing on the
--    website reads a table through Supabase; but row level security doesn't stop a TRUNCATE, so they are the wrong
--    rights to leave about.
--    After: neither role has any right on any table or view in public, and a table postgres makes there gives them
--    none. service_role, the Worker's role and postgres keep exactly what they have.
--    Not changed, because postgres can't change another role's defaults: a table supabase_admin made in public would
--    still give both roles everything. No migration runs as supabase_admin.
--
-- 4. THE WORKER MAY DELETE AN OPT-OUT (N-emails 6; Wayne, 14 Dec: both ways).
--    Before: on public.reminder_opt_outs (049) the Worker's role may read a row and add one, nothing more.
--    After: it may delete one too. From W92z2 a customer who ticks "Booking reminders" back on in Preferences has an
--    earlier "Don't send me reminders" for their address cleared, so the tick means what it says for the bookings they
--    are a guest on as well as their own. The W92z2 Worker deletes only when the database says it may, so without 050
--    the tick is still saved and the opt-out stays.
--
-- 5. TWO EMAIL KINDS (N-emails 5; Wayne, 14 Dec: yes).
--    Before: email_outbox_kind_check allows twenty-two kinds (040's six, 044's five, 045's one, 046's three, 047's
--    three, 049's four).
--    After: it allows two more, and every existing row stays as it is:
--      - `booking_guest_removed`: to the booker, when the desk takes a guest off a session booking;
--      - `event_places_removed`: to the booker, when the desk takes some, not all, of an event booking's places off.
--    The W92z2 Worker writes a row of either only when the check names its kind (as for every kind since 044).
--
-- What changes, exactly: one function made and given to one role; EXECUTE on two functions taken from PUBLIC; four
-- rights on 45 tables and one view taken from two roles, and the same four from the default for new tables; one right on
-- one table given to the Worker's role; one check dropped and made again with the two kinds added after the twenty-two.
-- No row is written, and no table, column or index changes.
--
-- Locks: email_outbox for a moment (the new check reads its rows once). Every website order marked paid, every guest
-- waiver signed, every customer cancel or change online, every reminder and every change of a customer's email writes a
-- row there, so each waits for it. lock_timeout is 5s: if a long transaction holds the table, this stops rather than
-- queueing them behind it; run it again. The rights are lines in the catalogue: taking them away locks no table (the
-- file's test applies it while another connection holds customers and bookings).
--
-- Check first (read-only). Expect as shown (each was read on live on 14 Dec 2026); if not, stop and tell the builder.
--   * nothing of the hook's is there, and Supabase Auth's own role is, inheriting nothing and reaching schema public:
--         SELECT to_regprocedure('public.custom_access_token_hook(jsonb)') IS NULL AS no_function, (SELECT count(*) FROM pg_roles WHERE rolname = 'supabase_auth_admin' AND NOT rolsuper AND NOT rolinherit) AS auth_role, has_schema_privilege('supabase_auth_admin', 'public', 'USAGE') AS reaches_public;
--     -> true, 1, true
--   * the two functions are everyone's to run (the `=X` is PUBLIC):
--         SELECT string_agg(proname || ' ' || proacl::text, '; ' ORDER BY proname) AS rights FROM pg_proc WHERE oid IN ('public.refresh_herd_flags()'::regprocedure, 'public.rls_auto_enable()'::regprocedure);
--     -> refresh_herd_flags {=X/postgres,postgres=X/postgres,paddock_worker=X/postgres}; rls_auto_enable {=X/postgres,postgres=X/postgres,paddock_worker=X/postgres}
--   * anon and authenticated hold the four rights on 46 tables and views, every one given by postgres (a REVOKE takes
--     away only what the role running it gave, so this file must be run as postgres):
--         SELECT count(DISTINCT c.oid) AS relations, string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type) AS rights, string_agg(DISTINCT pg_get_userbyid(a.grantor), ', ') AS given_by FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p', 'f') AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated');
--     -> 46, MAINTAIN, REFERENCES, TRIGGER, TRUNCATE, postgres
--   * a table postgres makes in public gives both the same:
--         SELECT string_agg(who || ' ' || rights, '; ' ORDER BY who COLLATE "C") AS new_tables FROM (SELECT pg_get_userbyid(a.grantee) AS who, string_agg(a.privilege_type, ' ' ORDER BY a.privilege_type COLLATE "C") AS rights FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 'public'::regnamespace AND d.defaclobjtype = 'r' GROUP BY 1) AS given;
--     -> anon MAINTAIN REFERENCES TRIGGER TRUNCATE; authenticated MAINTAIN REFERENCES TRIGGER TRUNCATE; paddock_worker DELETE INSERT SELECT UPDATE; postgres DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE; service_role DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE
--   * the Worker can't delete an opt-out, the check allows the twenty-two kinds, and no row holds any other:
--         SELECT has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'DELETE') AS may_delete, pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed', 'account_close_code', 'account_closed', 'data_export', 'booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved')) AS others FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> false, CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text]))), 0
--
-- Checks after applying (each answers as shown):
--   * the hook's function is postgres's, runs as its caller (not as its owner), carries its own empty search path, and
--     is postgres's and Supabase Auth's alone:
--         SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS runs_as_owner, array_to_string(proconfig, ', ') AS settings, proacl::text AS rights FROM pg_proc WHERE oid = 'public.custom_access_token_hook(jsonb)'::regprocedure;
--     -> postgres, false, search_path="", {postgres=X/postgres,supabase_auth_admin=X/postgres}
--   * who may call it (Supabase Auth's role; postgres and Supabase's own superuser always may; not the Worker's role):
--         SELECT string_agg(rolname, ', ' ORDER BY rolname) AS may_call FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' AND has_function_privilege(oid, 'public.custom_access_token_hook(jsonb)', 'EXECUTE');
--     -> postgres, supabase_admin, supabase_auth_admin
--   * what it answers: a password, a code, a refresh, and a refresh of a session a password made:
--         SELECT public.custom_access_token_hook('{"authentication_method": "password", "claims": {"amr": [{"method": "password"}]}}'::jsonb)::text AS password, public.custom_access_token_hook('{"authentication_method": "otp", "claims": {"amr": [{"method": "otp"}]}}'::jsonb)::text AS code, public.custom_access_token_hook('{"authentication_method": "token_refresh", "claims": {"amr": [{"method": "otp"}]}}'::jsonb)::text AS refresh, public.custom_access_token_hook('{"authentication_method": "token_refresh", "claims": {"amr": [{"method": "password"}]}}'::jsonb)::text AS password_refresh;
--     -> {"error": {"message": "Passwords are not used for The Paddock. Sign in with the code we email you.", "http_code": 403}}, {"claims": {"amr": [{"method": "otp"}]}, "authentication_method": "otp"}, {"claims": {"amr": [{"method": "otp"}]}, "authentication_method": "token_refresh"}, {"error": {"message": "Passwords are not used for The Paddock. Sign in with the code we email you.", "http_code": 403}}
--   * the two functions are closed to PUBLIC:
--         SELECT string_agg(proname || ' ' || proacl::text, '; ' ORDER BY proname) AS rights FROM pg_proc WHERE oid IN ('public.refresh_herd_flags()'::regprocedure, 'public.rls_auto_enable()'::regprocedure);
--     -> refresh_herd_flags {postgres=X/postgres,paddock_worker=X/postgres}; rls_auto_enable {postgres=X/postgres,paddock_worker=X/postgres}
--   * the hourly job and the Worker still run the Herd function, the API's roles and Supabase Auth's can't, and the
--     event trigger is still on (`O`):
--         SELECT has_function_privilege('postgres', 'public.refresh_herd_flags()', 'EXECUTE') AS hourly_job, has_function_privilege('paddock_worker', 'public.refresh_herd_flags()', 'EXECUTE') AS worker, (SELECT bool_or(has_function_privilege(r, 'public.refresh_herd_flags()', 'EXECUTE')) FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) AS r) AS api_roles, (SELECT evtenabled::text FROM pg_event_trigger WHERE evtname = 'ensure_rls') AS rls_trigger;
--     -> true, true, false, O
--   * anon and authenticated hold nothing on any table or view in public (none given, and none usable any other way):
--         SELECT count(DISTINCT c.oid) AS relations, (SELECT count(*) FROM pg_class t, unnest(ARRAY['anon', 'authenticated']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS p WHERE t.relnamespace = 'public'::regnamespace AND t.relkind IN ('r', 'v', 'm', 'p', 'f') AND has_table_privilege(r, t.oid, p)) AS usable FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p', 'f') AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated');
--     -> 0, 0
--   * a table postgres makes in public gives them nothing, and service_role and the Worker's role what they had:
--         SELECT string_agg(who || ' ' || rights, '; ' ORDER BY who COLLATE "C") AS new_tables FROM (SELECT pg_get_userbyid(a.grantee) AS who, string_agg(a.privilege_type, ' ' ORDER BY a.privilege_type COLLATE "C") AS rights FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 'public'::regnamespace AND d.defaclobjtype = 'r' GROUP BY 1) AS given;
--     -> paddock_worker DELETE INSERT SELECT UPDATE; postgres DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE; service_role DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE
--   * the Worker may read, add and delete an opt-out, and still not change one or empty the table; anon, authenticated
--     and service_role can do nothing with it:
--         SELECT has_table_privilege('paddock_worker', oid, 'SELECT') AND has_table_privilege('paddock_worker', oid, 'INSERT') AND has_table_privilege('paddock_worker', oid, 'DELETE') AS worker_may, has_table_privilege('paddock_worker', oid, 'UPDATE') OR has_table_privilege('paddock_worker', oid, 'TRUNCATE') AS worker_more, (SELECT bool_or(has_table_privilege(r, oid, p)) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p) AS others FROM pg_class WHERE oid = 'public.reminder_opt_outs'::regclass;
--     -> true, false, false
--   * the check allows the twenty-four kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text])))
--   * standing: no SECURITY DEFINER function in public that anon or authenticated may run (run it after every later
--     migration that makes a function; one named here was made without its REVOKE ... FROM PUBLIC):
--         SELECT count(*) AS open, string_agg(p.proname, ', ' ORDER BY p.proname) AS which FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
--     -> 0, null
--   * standing: the two kinds' emails owed and due, and those given up (each should be 0 most of the time; a given-up
--     one is on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('booking_guest_removed', 'event_places_removed');
--     -> 0, 0
--
-- Before Wayne turns the hook on (read-only, on live; not in the file's test, which has no Supabase Auth):
--   * no session was made with a password (one would be signed out at its next refresh, up to an hour later; read on
--     live on 14 Dec 2026: 0 of 13):
--         SELECT count(*) AS password_sessions FROM auth.mfa_amr_claims WHERE authentication_method = 'password';
--     -> 0
-- After he turns it on, the lead's test on the live site: sign in with an emailed code; press Sign in in a "Magic Link"
-- email (an address that has signed in before); change an email address; leave a signed-in tab an hour and press
-- something (a refresh). Each must work as before. If one doesn't, turn the hook off (the same switch) and tell the
-- builder.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.custom_access_token_hook(event jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = ''
AS $$
  SELECT CASE
    WHEN event->>'authentication_method' = 'password'
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(event->'claims'->'amr') = 'array' THEN event->'claims'->'amr' ELSE '[]'::jsonb END) AS entry
        WHERE entry->>'method' = 'password' OR entry = '"password"'::jsonb
      )
    THEN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Passwords are not used for The Paddock. Sign in with the code we email you.'))
    ELSE event
  END
$$;
COMMENT ON FUNCTION public.custom_access_token_hook(jsonb) IS 'Supabase Auth''s "Customize Access Token (JWT) Claims" hook (W92z2, WQ264): refuses a sign-in by password, and the refresh of a session a password made, with a 403; gives anything else back unchanged. Called only by supabase_auth_admin, and only while the hook is on in the dashboard (Authentication > Hooks). Never drop it while that switch is on: every sign-in would fail.';
REVOKE ALL ON FUNCTION public.custom_access_token_hook(jsonb) FROM PUBLIC, anon, authenticated, service_role, paddock_worker;
GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) TO supabase_auth_admin;

REVOKE EXECUTE ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;

GRANT DELETE ON public.reminder_opt_outs TO paddock_worker;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text]));

-- A Worker rollback that keeps 050: a Worker from before W92z2 writes no row of the two kinds, deletes no opt-out, and
-- can't make one of those rows into its email. One still owed when it goes live is tried by its schedule, fails each
-- time and is given up after the usual tries, then listed on the staff Orders page's stuck list with the address it was
-- for. The hook, the closed functions and the rights taken from anon and authenticated don't depend on the Worker at
-- all: they stay as they are.
--
-- Down (only after the Worker is back on one from before W92z2, which writes neither kind and deletes no opt-out).
-- RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while a row of either
-- kind is there (the old check would refuse it: an owed one must be sent or given up first, and the rows of ones that
-- ended are the only record those emails went, so whether to delete them is Wayne's call), and only then puts the
-- twenty-two-kind check back and takes the Worker's DELETE on the opt-outs away:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('booking_guest_removed', 'event_places_removed')) THEN RAISE EXCEPTION 'An email about a guest or places taken off is in the outbox: the old check would refuse it'; END IF; END $$;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text]));
--   REVOKE DELETE ON public.reminder_opt_outs FROM paddock_worker;
-- What the Down leaves, on purpose. (1) The rights 050 took from PUBLIC, anon and authenticated: nothing used them, so
-- there is nothing to go back to, and giving them back would reopen what 050 closed. (2) The hook's function. While the
-- dashboard's switch is on, Supabase calls it for every sign-in and every refresh, and with no function there each one
-- fails: so it is never dropped by a script. To stop refusing passwords, turn the hook off; the function can stay. To
-- take the function away as well: TURN THE HOOK OFF IN THE DASHBOARD FIRST (Authentication > Hooks), sign in on the
-- website to see it still works, and only then run `DROP FUNCTION public.custom_access_token_hook(jsonb);` on its own.
