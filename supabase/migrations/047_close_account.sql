-- 047: an account its customer closes on the website (brief W92o; backend log 21; WQ242; the W92 account plan's L-A8, L-A9
-- and L-A12), and the email with a copy of everything held about them (WQ244); 10 Dec 2026.
-- NOT APPLIED by W92o. The lead applies it, with Wayne's yes, BEFORE the W92o Worker is pushed (and so before
-- ORDER_SWITCH names `customer_close`). It includes WQ242's function that removes one Supabase login, which Wayne has
-- agreed to and should know is in here when he says yes.
-- WITHOUT 047 every checkout by a signed-in customer fails, with `customer_close` on or off: their order reads `closed_at`
-- with the name on their record (orders/website-order.ts). The W92o Worker's own schedule fails its closed-accounts step every 5
-- minutes too (a line in its log: the rest of the run goes on) and, with `customer_close` on, nobody can read what closing
-- would do, be emailed a code, close an account or be sent their data. A Worker from before W92o reads and writes none of
-- it, so 047 can go on at any time before the push.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * a customer can't close their account. Deleting a login in Supabase (Authentication > Users) leaves its customer as
--     it was, unlinked (037), and the Worker can't reach Supabase's logins at all.
--   * email_outbox_kind_check allows fifteen kinds (040, 044, 045, 046).
-- After:
--   * customers has four more columns, all empty for every customer there is:
--     - `closed_at`: when the customer closed their account. The row itself is never deleted: bookings, memberships and
--       passes go with a deleted customer (their keys cascade), and orders, payments and signed waivers must be kept;
--     - `closed_email`: the email the account had, kept until it is anonymised. `email` (never empty, and one a customer) is
--       given `closed-<the customer's id>@closed.invalid` at the close, an address nothing can ever be sent to, so the real
--       one is free for a new account straight away;
--     - `closed_auth_user_id`: the Supabase login still to remove. It empties itself once that login is gone, whoever
--       removed it, so what is left to do is every row where it isn't empty;
--     - `anonymised_at`: when the name and `closed_email` were taken away: as a rule within minutes of the close, once the
--       email that says it is closed has gone. An account is closed only once every membership on it has ended and nothing
--       is owed either way (WQ253, WQ243), so no payment is ever taken after it.
--     Example: Bob's membership ends on 12 December and he closes his account on the 13th. His row keeps his name, and
--     `closed_email` his email, for the few minutes until he has been emailed; then the row reads "Closed account", with no
--     email, and his bookings, orders and waivers stay on it.
--   * customers_closed_check holds the four to each other: an open account has none of the other three; a closed one is
--     never linked to a login (so every customer route answers "not linked"); an anonymised one keeps no email. To open an
--     account again by hand, empty all four in one statement.
--   * public.account_close_codes: the 6-digit codes a customer closes their account with: whose, a keyed hash (never the
--     code), when it ends (10 minutes), how many wrong tries it has had (5 at most) and when it was used.
--   * public.remove_closed_customer_login(login) removes ONE Supabase login, and only one that belongs to a closed
--     account: the login must be some closed customer's `closed_auth_user_id`, and no customer may be linked to it. It
--     answers what it did: `removed`; `gone` (no such login: a second call is safe); `in_use` (a customer is linked to it:
--     its owner signed in again before it was removed and made a new account with it; nothing is removed); `not_closed`
--     (no closed account's: nothing is removed). It runs as its owner, postgres, who may delete a login (the third check
--     below); Supabase's own keys take the login's identities and sessions with it. Only `paddock_worker` may call it.
--     Example: Bob's login is removed straight after his close commits. Had he signed in again in between and made a new
--     account, it would answer `in_use`, and he would keep his new account.
--   * the outbox's check allows three more kinds, and every existing row stays as it is: `account_close_code` (key
--     `account_close_code:<the code's id>`), `account_closed` (key `account_closed:<customer>`) and `data_export` (key
--     `data_export:<customer>:<the press's own key>`); `subject_id` the customer (a code's: the code), `recipient` the
--     account's email.
--
-- What changes, exactly: four columns on customers with a check, a foreign key to auth.users (ON DELETE SET NULL, as
-- 037's) and its index; one new table (empty) with its checks, foreign key, index, row level security and rights; one
-- function and its rights; one check on email_outbox dropped and made again with three kinds added; comments. No row is
-- written.
--
-- Locks: customers (ACCESS EXCLUSIVE: every sale and sign-in waits), auth.users (SHARE ROW EXCLUSIVE, while the new key is
-- added) and email_outbox, each for a moment (a few hundred rows read). lock_timeout is 5s: if a long transaction holds
-- any of them, it stops rather than queueing everything behind it; run it again.
--
-- Check first (read-only). Expect each as shown; if not, stop and tell the builder.
--   * nothing of 047's is there yet:
--         SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name IN ('closed_at', 'closed_email', 'closed_auth_user_id', 'anonymised_at')) AS columns, to_regclass('public.account_close_codes') AS code_table, to_regprocedure('public.remove_closed_customer_login(uuid)') AS login_function;
--     -> 0, null, null
--   * the check allows the fifteen kinds, and no row holds any other:
--         SELECT pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed')) AS others FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text]))), 0
--   * whoever applies this may remove a login (postgres, whom the function runs as), no key to auth.users would refuse it,
--     and no trigger is on it (read on live on 10 Dec 2026: true, 0, 0):
--         SELECT has_table_privilege('postgres', 'auth.users', 'SELECT') AND has_table_privilege('postgres', 'auth.users', 'UPDATE') AND has_table_privilege('postgres', 'auth.users', 'DELETE') AND (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'postgres') AS may_remove, (SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND confrelid = 'auth.users'::regclass AND confdeltype NOT IN ('c', 'n')) AS keys_that_refuse, (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal) AS triggers;
--     -> true, 0, 0
--
-- Checks after applying (each answers as shown):
--   * no account is closed: no row was written:
--         SELECT count(*) AS closed FROM public.customers WHERE num_nonnulls(closed_at, closed_email, closed_auth_user_id, anonymised_at) > 0;
--     -> 0
--   * the check on a closed account:
--         SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'customers_closed_check';
--     -> CHECK ((((closed_at IS NOT NULL) OR ((closed_email IS NULL) AND (closed_auth_user_id IS NULL) AND (anonymised_at IS NULL))) AND ((closed_at IS NULL) OR (auth_user_id IS NULL)) AND ((anonymised_at IS NULL) OR (closed_email IS NULL))))
--   * both keys to Supabase's logins leave the customer and empty the column:
--         SELECT string_agg(conname || ': ' || pg_get_constraintdef(oid), '; ' ORDER BY conname) AS keys FROM pg_constraint WHERE conrelid = 'public.customers'::regclass AND contype = 'f' AND confrelid = 'auth.users'::regclass;
--     -> customers_auth_user_id_fkey: FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE SET NULL; customers_closed_auth_user_id_fkey: FOREIGN KEY (closed_auth_user_id) REFERENCES auth.users(id) ON DELETE SET NULL
--   * the function runs as postgres, with no search path to be led astray by:
--         SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS runs_as_owner, array_to_string(proconfig, ', ') AS settings FROM pg_proc WHERE oid = 'public.remove_closed_customer_login(uuid)'::regprocedure;
--     -> postgres, true, search_path=""
--   * who may call the function (the Worker's role; postgres and Supabase's own superuser always may):
--         SELECT string_agg(rolname, ', ' ORDER BY rolname) AS may_call FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' AND has_function_privilege(oid, 'public.remove_closed_customer_login(uuid)', 'EXECUTE');
--     -> paddock_worker, postgres, supabase_admin
--   * the function finds no such login, and says so (it removes nothing):
--         SELECT public.remove_closed_customer_login('00000000-0000-4000-8000-000000000000') AS answer;
--     -> gone
--   * the code table is there, empty, with row level security on; the Worker's role can read, add and change a row and
--     nothing more; anon, authenticated and service_role can do nothing with it:
--         SELECT (SELECT count(*) FROM public.account_close_codes) AS rows, relrowsecurity, has_table_privilege('paddock_worker', oid, 'SELECT') AND has_table_privilege('paddock_worker', oid, 'INSERT') AND has_table_privilege('paddock_worker', oid, 'UPDATE') AND NOT has_table_privilege('paddock_worker', oid, 'DELETE') AND NOT has_table_privilege('paddock_worker', oid, 'TRUNCATE') AS worker, (SELECT bool_or(has_table_privilege(r, oid, p)) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p) AS others FROM pg_class WHERE oid = 'public.account_close_codes'::regclass;
--     -> 0, true, true, false
--   * the check allows the eighteen kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text])))
--   * standing, once `customer_close` is on: closed accounts whose login is still there an hour after the close (the
--     schedule tries each again every 5 minutes, so one here means Supabase's side refuses it: read the Worker's log):
--         SELECT count(*) AS logins_left FROM public.customers WHERE closed_auth_user_id IS NOT NULL AND closed_at < now() - interval '1 hour';
--     -> 0
--   * standing, once `customer_close` is on: closed accounts that still hold a name 8 days after the close (it goes within
--     minutes, or a week after the email that says it is closed was given up (W92o3), so something is in the way that a person
--     should look at: a booking or a membership staff put on the account since, money owed to them, or no clear answer from
--     Stripe, which the Worker's log names every 5 minutes):
--         SELECT count(*) AS names_left FROM public.customers WHERE closed_at < now() - interval '8 days' AND anonymised_at IS NULL;
--     -> 0
--   * standing, once `customer_close` is on: the three kinds' emails owed and due, and those given up (each should be 0
--     most of the time; a given-up one is on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('account_close_code', 'account_closed', 'data_export');
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.customers ADD COLUMN closed_at timestamp with time zone;
ALTER TABLE public.customers ADD COLUMN closed_email text;
ALTER TABLE public.customers ADD COLUMN closed_auth_user_id uuid;
ALTER TABLE public.customers ADD COLUMN anonymised_at timestamp with time zone;
ALTER TABLE public.customers ADD CONSTRAINT customers_closed_check CHECK ((closed_at IS NOT NULL OR (closed_email IS NULL AND closed_auth_user_id IS NULL AND anonymised_at IS NULL)) AND (closed_at IS NULL OR auth_user_id IS NULL) AND (anonymised_at IS NULL OR closed_email IS NULL));
ALTER TABLE public.customers ADD CONSTRAINT customers_closed_auth_user_id_fkey FOREIGN KEY (closed_auth_user_id) REFERENCES auth.users (id) ON DELETE SET NULL;
CREATE INDEX customers_closed_auth_user_id_idx ON public.customers (closed_auth_user_id) WHERE closed_auth_user_id IS NOT NULL;
COMMENT ON COLUMN public.customers.closed_at IS 'When the customer closed their account on the website (W92o); empty while it is open. A closed row is never deleted and never linked to a login.';
COMMENT ON COLUMN public.customers.closed_email IS 'The email a closed account had, kept until anonymised_at; `email` then holds closed-<id>@closed.invalid, so the real one is free for a new account.';
COMMENT ON COLUMN public.customers.closed_auth_user_id IS 'The Supabase login of a closed account that is still to be removed (remove_closed_customer_login); empties itself once that login is gone.';
COMMENT ON COLUMN public.customers.anonymised_at IS 'When a closed account''s name and closed_email were taken away: within minutes of the close, unless something has been put on it since or is owed on it.';

CREATE TABLE public.account_close_codes (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES public.customers (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  tries integer DEFAULT 0 NOT NULL,
  used_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT account_close_codes_tries_check CHECK (tries >= 0 AND tries <= 5),
  CONSTRAINT account_close_codes_expires_after_start_check CHECK (expires_at > created_at)
);
CREATE INDEX account_close_codes_customer_id_idx ON public.account_close_codes (customer_id, created_at);
ALTER TABLE public.account_close_codes ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.account_close_codes IS 'The 6-digit codes a customer closes their account with (W92o, L-A12): a keyed hash, never the code; 10 minutes, 5 wrong tries. Written only by the Worker.';
REVOKE ALL ON public.account_close_codes FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.account_close_codes TO paddock_worker;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.account_close_codes FROM paddock_worker;

CREATE FUNCTION public.remove_closed_customer_login(p_login uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- The login's own row first, held until this ends: a sign-in linking it to a customer takes a key lock on it, so the
  -- two take turns. One that linked it first is seen below; one that comes after finds no login to link.
  PERFORM 1 FROM auth.users AS login WHERE login.id = p_login FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF EXISTS (SELECT 1 FROM public.customers AS c WHERE c.auth_user_id = p_login) THEN
    RETURN 'in_use';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers AS c WHERE c.closed_auth_user_id = p_login AND c.closed_at IS NOT NULL) THEN
    RETURN 'not_closed';
  END IF;
  DELETE FROM auth.users AS login WHERE login.id = p_login;
  RETURN 'removed';
END $$;
COMMENT ON FUNCTION public.remove_closed_customer_login(uuid) IS 'W92o (WQ242): removes one Supabase login, and only a closed account''s that no customer is linked to. Answers removed, gone, in_use or not_closed; safe to call twice. Only paddock_worker may call it.';
REVOKE ALL ON FUNCTION public.remove_closed_customer_login(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_closed_customer_login(uuid) TO paddock_worker;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text]));

-- A Worker rollback that keeps 047: a Worker from before W92o reads none of it. A closed account stays closed (nobody can
-- sign in to it, and its email is free), but one not yet anonymised keeps its name and email, and a login still to remove
-- stays, until W92o's Worker is back and its schedule carries on. An email of the three kinds still owed is tried, fails
-- each time, is given up after the usual tries and listed on the staff Orders page's stuck list.
--
-- Down (only after the Worker is back on one from before W92o, which reads none of these columns and writes none of the
-- three kinds). RUN IT AS ONE TRANSACTION: it locks both tables against writes, then stops with nothing changed while any
-- account is closed (the columns are the only record of which, of the email it had and of the login still to remove) or any
-- email of the three kinds is there (the old check would refuse it); only then does it take everything away. A close code
-- still in the table goes with it (it lasts 10 minutes):
--   LOCK TABLE public.customers, public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.customers WHERE closed_at IS NOT NULL) THEN RAISE EXCEPTION 'An account is closed: these columns are the only record of it'; END IF; END $$;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('account_close_code', 'account_closed', 'data_export')) THEN RAISE EXCEPTION 'A close account or data email is in the outbox: the old check would refuse it'; END IF; END $$;
--   DROP FUNCTION public.remove_closed_customer_login(uuid);
--   DROP TABLE public.account_close_codes;
--   ALTER TABLE public.customers DROP CONSTRAINT customers_closed_check;
--   ALTER TABLE public.customers DROP COLUMN anonymised_at;
--   ALTER TABLE public.customers DROP COLUMN closed_auth_user_id;
--   ALTER TABLE public.customers DROP COLUMN closed_email;
--   ALTER TABLE public.customers DROP COLUMN closed_at;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text]));
