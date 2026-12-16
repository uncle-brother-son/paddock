-- 051: the messages sent with the website's contact form, kept 12 months, and their two emails (brief W102); 15 Dec 2026.
-- NOT APPLIED by W102. The lead applies it, with Wayne's yes, BEFORE the W102 Worker is pushed.
-- Safe in either order with the Worker: the Worker before W102 knows nothing of any of this. But WITHOUT 051 NO MESSAGE CAN
-- BE SENT: the W102 Worker saves a message before anything else, so with no table the form says "Sorry, your message
-- didn't send" and gives the club's email address instead.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * there is no table public.contact_messages and no function public.purge_contact_messages().
--   * email_outbox_kind_check allows twenty-four kinds (040's six, 044's five, 045's one, 046's three, 047's three, 049's
--     four, 050's two).
--   * one nightly job clears old rows out: `purge-api-idempotency`, 03:25 UTC (012).
-- After:
--   * a table, public.contact_messages: one row for each message sent: who (name, email, and a mobile number when they gave
--     one), what about (`subject`, one of the form's seven: web/lib/contact/subjects.ts; `order_number` when they gave
--     one), the message, and when. The Worker's role may read it and add to it, and nothing more; nobody else may do
--     anything with it.
--   * the outbox's check allows two more kinds, and every existing row stays as it is:
--     - `contact_message` (key `contact_message:<the message>`; `recipient` the email in Site Settings; replies go to the
--       sender): the message, to the club;
--     - `contact_message_received` (key `contact_message_received:<the message>`; `recipient` the sender): "We've got your
--       message". It never repeats what they wrote.
--     Both are written in the transaction that saves the message, with `subject_id` the message.
--   * a function, public.purge_contact_messages(), and a second nightly job, `purge-contact-messages`, 03:35 UTC, which
--     deletes every message more than 12 months old, and that message's two outbox rows with it (the sender's address is
--     on one of them). It runs as its caller, the job's own user postgres: no other role may run it.
--     Example: Bob writes on 15 December 2026. At 03:35 on 16 December 2027 his message and the rows of its two emails go.
--
-- Whether a message's emails went is on their outbox rows, not copied to this table (so there is one record of it):
--     SELECT m.created_at, m.name, m.subject, o.kind, o.sent_at, o.given_up_at, o.last_error FROM public.contact_messages m JOIN public.email_outbox o ON o.subject_id = m.id AND o.kind IN ('contact_message', 'contact_message_received') ORDER BY m.created_at DESC, o.kind;
--
-- What changes, exactly: one table made (empty, row level security on), one function made, one job scheduled, and one
-- check dropped and made again with the two kinds added after the twenty-four. No row is written.
--
-- Locks: email_outbox for a moment (the new check reads its rows once). Every website order marked paid, every guest
-- waiver signed, every customer cancel or change online, every reminder and every change of a customer's email writes a
-- row there, so each waits for it. lock_timeout is 5s: if a long transaction holds the table, this stops rather than
-- queueing them behind it; run it again.
--
-- Check first (read-only). Expect as shown (each was read on live on 15 Dec 2026); if not, stop and tell the builder.
--   * the check allows the twenty-four kinds, no row holds any other, and nothing of 051 is there:
--         SELECT pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed', 'account_close_code', 'account_closed', 'data_export', 'booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved', 'booking_guest_removed', 'event_places_removed')) AS others, to_regclass('public.contact_messages') IS NULL AS no_table, to_regprocedure('public.purge_contact_messages()') IS NULL AS no_function FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text]))), 0, true, true
--   * the nightly clear-out this one goes beside, and none of its own yet:
--         SELECT string_agg(jobname || ' ' || schedule || ' ' || username, '; ' ORDER BY jobname) AS clear_outs FROM cron.job WHERE jobname LIKE 'purge-%';
--     -> purge-api-idempotency 25 3 * * * postgres
--
-- Checks after applying (each answers as shown):
--   * the check allows the twenty-six kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text])))
--   * the table is there, empty, with row level security on; the Worker's role can read it and add a row and nothing
--     more; anon, authenticated and service_role can do nothing with it:
--         SELECT (SELECT count(*) FROM public.contact_messages) AS rows, relrowsecurity, has_table_privilege('paddock_worker', oid, 'SELECT') AND has_table_privilege('paddock_worker', oid, 'INSERT') AND NOT has_table_privilege('paddock_worker', oid, 'UPDATE') AND NOT has_table_privilege('paddock_worker', oid, 'DELETE') AND NOT has_table_privilege('paddock_worker', oid, 'TRUNCATE') AS worker, (SELECT bool_or(has_table_privilege(r, oid, p)) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p) AS others FROM pg_class WHERE oid = 'public.contact_messages'::regclass;
--     -> 0, true, true, false
--   * the clear-out runs as its caller, and only its owner may run it:
--         SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS runs_as_owner, proacl::text AS rights FROM pg_proc WHERE oid = 'public.purge_contact_messages()'::regprocedure;
--     -> postgres, false, {postgres=X/postgres}
--   * both nightly clear-outs are scheduled:
--         SELECT string_agg(jobname || ' ' || schedule || ' ' || username, '; ' ORDER BY jobname) AS jobs FROM cron.job WHERE jobname LIKE 'purge-%';
--     -> purge-api-idempotency 25 3 * * * postgres; purge-contact-messages 35 3 * * * postgres
--   * the morning after, that it ran (one `succeeded` line for each night since):
--         SELECT d.status, d.return_message, d.start_time FROM cron.job_run_details d JOIN cron.job j USING (jobid) WHERE j.jobname = 'purge-contact-messages' ORDER BY d.start_time DESC LIMIT 3;
--   * standing: no message is older than 12 months and a day, and the two kinds' emails owed and due, and those given up
--     (each should be 0 most of the time; a given-up one is on the staff Orders page's stuck list):
--         SELECT (SELECT count(*) FROM public.contact_messages WHERE created_at < now() - interval '12 months 1 day') AS too_old, count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('contact_message', 'contact_message_received');
--     -> 0, 0, 0

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.contact_messages (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  mobile text,
  subject text NOT NULL,
  order_number text,
  message text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.contact_messages IS 'Messages sent with the website''s contact form (W102). Written only by the Worker; deleted after 12 months by the nightly purge_contact_messages(). Whether its emails went is on its email_outbox rows (subject_id is the message).';
REVOKE ALL ON public.contact_messages FROM anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.contact_messages TO paddock_worker;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.contact_messages FROM paddock_worker;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text]));

CREATE OR REPLACE FUNCTION public.purge_contact_messages() RETURNS integer
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE n integer;
BEGIN
  WITH old AS (
    DELETE FROM public.contact_messages WHERE created_at < now() - interval '12 months' RETURNING id
  ), emails AS (
    DELETE FROM public.email_outbox o USING old WHERE o.subject_id = old.id AND o.kind IN ('contact_message', 'contact_message_received')
  )
  SELECT count(*) INTO n FROM old;
  RETURN n;
END
$$;
COMMENT ON FUNCTION public.purge_contact_messages() IS 'Deletes contact form messages more than 12 months old, with their two outbox rows (W102). Run nightly by the purge-contact-messages job, as postgres.';
REVOKE ALL ON FUNCTION public.purge_contact_messages() FROM PUBLIC, anon, authenticated, service_role, paddock_worker;

DO $$ BEGIN IF to_regclass('cron.job') IS NOT NULL THEN PERFORM cron.schedule('purge-contact-messages', '35 3 * * *', 'select public.purge_contact_messages();'); END IF; END $$;

-- A Worker rollback that keeps 051: a Worker from before W102 writes no message and no row of the two kinds, and can't make
-- one of those rows into its email. One still owed when it goes live is tried by its schedule, fails each time and is
-- given up after the usual tries, then listed on the staff Orders page's stuck list; the message itself is safe in the
-- table. The clear-out goes on as before.
--
-- Down (only after the Worker is back on one from before W102, which writes neither the table nor the two kinds).
-- RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while a message is there,
-- or a row of either kind (the table is the only record of what people wrote, and the old check would refuse the rows:
-- whether to delete them is Wayne's call), and only then stops the nightly job, takes the function and the table away and
-- puts the twenty-four-kind check back:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.contact_messages) THEN RAISE EXCEPTION 'There are contact form messages: the table is the only record of them'; END IF; END $$;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('contact_message', 'contact_message_received')) THEN RAISE EXCEPTION 'A contact form email is in the outbox: the old check would refuse it'; END IF; END $$;
--   DO $$ BEGIN IF to_regclass('cron.job') IS NOT NULL THEN PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'purge-contact-messages'; END IF; END $$;
--   DROP FUNCTION public.purge_contact_messages();
--   DROP TABLE public.contact_messages;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text]));
