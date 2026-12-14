-- 049: the email outbox's kinds for the booking reminders and for an event's new time, and the addresses that asked for
-- no reminders (brief W92p; WQ259, WQ261); 14 Dec 2026.
-- NOT APPLIED by W92p. The lead applies it, with Wayne's yes, BEFORE the W92p Worker is pushed (and so before
-- ORDER_SWITCH names `booking_reminders`).
-- From W92p on the Worker writes a row of these kinds in the same transaction as what owes it: the 5-minute schedule's
-- reminders, 24 hours before a session or an event (email/reminders.ts), and an event whose start or end staff change
-- (catalog/events.ts, setEventDetails). The table's CHECK refuses a kind it doesn't name, and a refused row would end the
-- whole statement, an event's edit included, so the W92p Worker writes a row only when the check names its kind. So
-- WITHOUT 049 AN EVENT'S TIME IS STILL CHANGED, AND NOBODY IS EMAILED ABOUT IT; and the reminders, which read the opt-out
-- table, must stay off (`booking_reminders`): that is why 049 goes on before the push.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * email_outbox_kind_check allows eighteen kinds: 040's six (order_confirmation, guest_waiver, guest_waiver_signed,
--     gift_card, membership_welcome, staff_new_order), 044's five (booking_cancelled, event_booking_cancelled,
--     guest_booking_cancelled, membership_cancel_scheduled, membership_cancel_undone), 045's one (email_changed_notice),
--     046's three (booking_moved, guest_booking_moved, booking_confirmed) and 047's three (account_close_code,
--     account_closed, data_export).
--   * there is no table public.reminder_opt_outs.
-- After:
--   * it allows four more, and every existing row stays as it is:
--     - `booking_reminder` (key `booking_reminder:<booking or event booking>:<its start>`, the start as its London date and
--       time to the minute, as stored, e.g. `2026-11-12T08:00`: one for each start time, so
--       a moved booking is reminded for its new time and never twice for one; `subject_id` the booking or event booking;
--       `recipient` the customer; `details.reminder.kind` session or event);
--     - `guest_booking_reminder` (key `guest_booking_reminder:<the guest's place>:<its start>`; `subject_id` the place;
--       `recipient` the address their waiver went to);
--     - `event_moved` (key `event_moved:<event booking>:<the event's revision>`: one for each change of its time;
--       `subject_id` the event booking; `recipient` the customer);
--     - `guest_event_moved` (key `guest_event_moved:<the attendee's place>:<the event's revision>`; `subject_id` the place).
--     Example: Bob booked himself and Cat for 08:00 on Thursday 12 November. At 08:00 on Wednesday 11 November the schedule
--     owes `booking_reminder:<the booking>:2026-11-12T08:00` to bob@example.com (his "Booking reminders" tick is on)
--     and `guest_booking_reminder:<Cat's place>:2026-11-12T08:00` to cat@example.com, each sent once.
--   * a table, public.reminder_opt_outs: an address (lower case, no spaces round it) that pressed "Don't send me
--     reminders" in a guest's reminder, and when. Written only by the Worker (the website's opt-out route); a guest's
--     reminder is never owed to an address in it. A customer's own reminders follow their Preferences tick
--     (customers.booking_reminders, 043), not this table.
--
-- What changes, exactly: one table made (empty, row level security on, the Worker's role may read it and add to it and
-- nothing more), and one check dropped and made again with the four kinds added after the eighteen. No row is written.
--
-- Locks: email_outbox for a moment (the new check reads its rows once). Every website order marked paid, every guest
-- waiver signed, every customer cancel or change online and every change of a customer's email writes a row here, so
-- each waits for it. lock_timeout is 5s: if a long transaction holds the table, it stops rather than queueing them behind
-- it; run it again.
--
-- Check first (read-only). Expect as shown; if not, stop and tell the builder.
--   * the check allows the eighteen kinds, no row holds any other, and there is no opt-out table:
--         SELECT pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed', 'account_close_code', 'account_closed', 'data_export')) AS others, to_regclass('public.reminder_opt_outs') IS NULL AS no_table FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text]))), 0, true
--
-- Checks after applying (each answers as shown):
--   * the check allows the twenty-two kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text])))
--   * the opt-out table is there, empty, with row level security on; the Worker's role can read it and add a row and
--     nothing more; anon, authenticated and service_role can do nothing with it:
--         SELECT (SELECT count(*) FROM public.reminder_opt_outs) AS rows, relrowsecurity, has_table_privilege('paddock_worker', oid, 'SELECT') AND has_table_privilege('paddock_worker', oid, 'INSERT') AND NOT has_table_privilege('paddock_worker', oid, 'UPDATE') AND NOT has_table_privilege('paddock_worker', oid, 'DELETE') AND NOT has_table_privilege('paddock_worker', oid, 'TRUNCATE') AS worker, (SELECT bool_or(has_table_privilege(r, oid, p)) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p) AS others FROM pg_class WHERE oid = 'public.reminder_opt_outs'::regclass;
--     -> 0, true, true, false
--   * standing, once `booking_reminders` is on: the four kinds' emails owed and due, and those given up (each should be 0
--     most of the time; a given-up one is on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved');
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.reminder_opt_outs (
  email text NOT NULL PRIMARY KEY,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT reminder_opt_outs_email_check CHECK (email = lower(btrim(email)) AND email <> '')
);
ALTER TABLE public.reminder_opt_outs ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.reminder_opt_outs IS 'Addresses that pressed "Don''t send me reminders" in a guest''s booking reminder (W92p, WQ261): no guest reminder is owed to one. Lower case, trimmed. Written only by the Worker.';
REVOKE ALL ON public.reminder_opt_outs FROM anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.reminder_opt_outs TO paddock_worker;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.reminder_opt_outs FROM paddock_worker;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text]));

-- A Worker rollback that keeps 049: a Worker from before W92p writes no row of these kinds, reads no opt-out, and can't
-- make one of these rows into its email. One still owed when it goes live is tried by its schedule, fails each time and
-- is given up after the usual tries, then listed on the staff Orders page's stuck list with the address it was for.
-- Nothing else changes; the opt-outs stay for when W92p's Worker is back.
--
-- Down (only after the Worker is back on one from before W92p, which writes none of the four kinds and reads no
-- opt-out). RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while any row
-- of the four is there (the old check would refuse it: an owed one must be sent or given up first, and the rows of ones
-- that ended are the only record those emails went, so whether to delete them is Wayne's call) or any address has asked
-- for no reminders (the table is the only record of it), and only then takes the table away and puts the eighteen-kind
-- check back:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved')) THEN RAISE EXCEPTION 'A reminder or event time email is in the outbox: the old check would refuse it'; END IF; END $$;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.reminder_opt_outs) THEN RAISE EXCEPTION 'An address has asked for no reminders: the table is the only record of it'; END IF; END $$;
--   DROP TABLE public.reminder_opt_outs;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text]));
