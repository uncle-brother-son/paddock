-- 053: the rest of the emails (brief W104; Wayne, 16 Dec), and the one row of settings they go by; 16 Dec 2026.
-- NOT APPLIED by W104. The lead applies it, with Wayne's yes, AFTER 052 and BEFORE the W104 Worker is pushed.
-- Safe in either order with the Worker before it: that one writes none of the new kinds and never reads the new table. And
-- WITHOUT 053 the W104 Worker sends none of the new emails and stops nothing else: it asks for the table and the check
-- first. What happened before 053 is applied is never emailed about (`emails_from`, below).
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * email_outbox_kind_check allows twenty-nine kinds (051's twenty-six and 052's three).
--   * no setting says whether the club is emailed about new private hire and event bookings, and nothing says from when
--     the new emails start.
-- After:
--   * the outbox's check allows eighteen more kinds, and every existing row stays as it is:
--     - to a member: `membership_renewed`, `membership_renewal_soon`, `card_expiring`, `payment_date_changed`,
--       `membership_price_changed`, `herd_joined`;
--     - to a customer: `refund_confirmation`, `store_credit_added`, `order_ready`, `order_posted`, `pass_expiring`,
--       `pass_used_up`, `gift_card_expiring`, `gift_card_extended`;
--     - to a guest: `guest_waiver_reminder`;
--     - to the club: `staff_daily_summary`, `staff_alert`, `staff_new_booking`.
--   * a table of one row, public.email_settings:
--     - `emails_from`: when 053 was applied. Nothing that happened before it is emailed about, so the first run sends no
--       old refunds, price changes or bookings;
--     - `new_booking_emails`: whether the club is emailed about each new private hire and event booking. On. Staff with
--       Manage pricing turn it off and on in the staff app;
--     - `new_booking_emails_from`: when it was last turned on, so bookings made while it was off are never emailed about.
--     The Worker's role may read and change the row, and may not add or delete one. Nobody else may do anything.
--   * a member who is in the Herd already is never told they have just joined it: each such membership is given its
--     `herd_joined` row now, ended with nothing to send (`skipped_reason` 'in_the_herd_already').
--     Example: Bea has been in the Herd since March. She gets no email. Bob's add-on credits become usable in January: he
--     gets one that day.
--
-- What changes, exactly: one check dropped and made again with the eighteen kinds added after the twenty-nine; one table,
-- its row and its rights; one ended outbox row for each membership in the Herd (two on live on 16 Dec 2026).
--
-- Locks: email_outbox for a moment (the new check reads its rows once). Every paid order, every guest waiver signed, every
-- cancel or change of a booking and every reminder writes a row there, so each waits for it. lock_timeout is 5s: if a long
-- transaction holds the table, this stops rather than queueing them behind it; run it again.
--
-- Check first (read-only). Expect as shown (052 applied); if not, stop and tell the builder.
--   * the check allows the twenty-nine kinds, no row holds any other, and nothing of 053 is there:
--         SELECT pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed', 'account_close_code', 'account_closed', 'data_export', 'booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved', 'booking_guest_removed', 'event_places_removed', 'contact_message', 'contact_message_received', 'booking_payment_needed', 'membership_payment_failed', 'membership_ended')) AS others, to_regclass('public.email_settings') IS NULL AS no_table FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text]))), 0, true
--   * how many memberships are in the Herd (2 on live on 16 Dec 2026; any number is right, and the same count is checked after):
--         SELECT count(*) AS in_the_herd FROM public.customer_memberships WHERE is_herd;
--     -> 2
--
-- Checks after applying (each answers as shown):
--   * the check allows the forty-seven kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text, 'membership_renewed'::text, 'membership_renewal_soon'::text, 'card_expiring'::text, 'payment_date_changed'::text, 'membership_price_changed'::text, 'herd_joined'::text, 'refund_confirmation'::text, 'store_credit_added'::text, 'order_ready'::text, 'order_posted'::text, 'pass_expiring'::text, 'pass_used_up'::text, 'gift_card_expiring'::text, 'gift_card_extended'::text, 'guest_waiver_reminder'::text, 'staff_daily_summary'::text, 'staff_alert'::text, 'staff_new_booking'::text])))
--   * the settings' one row, on, from now:
--         SELECT count(*) AS settings_rows, bool_and(new_booking_emails) AS new_booking_emails, bool_and(emails_from = new_booking_emails_from AND emails_from > now() - interval '1 hour') AS from_now FROM public.email_settings;
--     -> 1, true, true
--   * what the Worker's role may do with it:
--         SELECT has_table_privilege('paddock_worker', 'public.email_settings', 'SELECT') AS may_read, has_table_privilege('paddock_worker', 'public.email_settings', 'UPDATE') AS may_change, has_table_privilege('paddock_worker', 'public.email_settings', 'INSERT') AS may_add, has_table_privilege('paddock_worker', 'public.email_settings', 'DELETE') AS may_delete;
--     -> true, true, false, false
--   * nobody signed in to the website, or with no login, may read or change it:
--         SELECT bool_or(has_table_privilege(role, 'public.email_settings', 'SELECT, INSERT, UPDATE, DELETE')) AS anyone FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role;
--     -> false
--   * each membership in the Herd has its ended row, and nobody is owed the email:
--         SELECT (SELECT count(*) FROM public.customer_memberships WHERE is_herd) = count(*) AS one_each, count(*) FILTER (WHERE skipped_reason IS NULL) AS owed FROM public.email_outbox WHERE kind = 'herd_joined';
--     -> true, 0
--   * standing: the new kinds' emails owed and due, and those given up (each should be 0 most of the time; a given-up one is
--     on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('membership_renewed', 'membership_renewal_soon', 'card_expiring', 'payment_date_changed', 'membership_price_changed', 'herd_joined', 'refund_confirmation', 'store_credit_added', 'order_ready', 'order_posted', 'pass_expiring', 'pass_used_up', 'gift_card_expiring', 'gift_card_extended', 'guest_waiver_reminder', 'staff_daily_summary', 'staff_alert', 'staff_new_booking');
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text, 'membership_renewed'::text, 'membership_renewal_soon'::text, 'card_expiring'::text, 'payment_date_changed'::text, 'membership_price_changed'::text, 'herd_joined'::text, 'refund_confirmation'::text, 'store_credit_added'::text, 'order_ready'::text, 'order_posted'::text, 'pass_expiring'::text, 'pass_used_up'::text, 'gift_card_expiring'::text, 'gift_card_extended'::text, 'guest_waiver_reminder'::text, 'staff_daily_summary'::text, 'staff_alert'::text, 'staff_new_booking'::text]));

CREATE TABLE public.email_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  emails_from timestamptz NOT NULL DEFAULT now(),
  new_booking_emails boolean NOT NULL DEFAULT true,
  new_booking_emails_from timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.email_settings ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.email_settings IS 'One row (W104): when the scheduled emails start (nothing before emails_from is emailed about), and whether the club is emailed about each new private hire and event booking. Read and changed only by the Worker.';
REVOKE ALL ON public.email_settings FROM anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.email_settings TO paddock_worker;
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.email_settings FROM paddock_worker;
INSERT INTO public.email_settings (id) VALUES (true);

INSERT INTO public.email_outbox (key, kind, subject_id, skipped_reason)
SELECT 'herd_joined:' || m.id, 'herd_joined', m.id, 'in_the_herd_already' FROM public.customer_memberships m WHERE m.is_herd;

-- A Worker rollback that keeps 053: a Worker from before W104 writes none of the eighteen kinds and reads no settings. It
-- can't make one of the new emails either: one still owed when it goes live is tried by its schedule, fails each time and
-- is given up after the usual tries, then listed on the staff Orders page's stuck list.
--
-- Down (only after the Worker is back on one from before W104, which neither writes the new kinds nor reads the table).
-- RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while a row of the new
-- kinds is there other than 053's own (the old check would refuse it: whether to delete it is Wayne's call), and only then
-- takes its own rows and the table away and puts the twenty-nine-kind check back:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('membership_renewed', 'membership_renewal_soon', 'card_expiring', 'payment_date_changed', 'membership_price_changed', 'herd_joined', 'refund_confirmation', 'store_credit_added', 'order_ready', 'order_posted', 'pass_expiring', 'pass_used_up', 'gift_card_expiring', 'gift_card_extended', 'guest_waiver_reminder', 'staff_daily_summary', 'staff_alert', 'staff_new_booking') AND (kind <> 'herd_joined' OR skipped_reason IS DISTINCT FROM 'in_the_herd_already')) THEN RAISE EXCEPTION 'One of W104''s emails is in the outbox: the old check would refuse it'; END IF; END $$;
--   DELETE FROM public.email_outbox WHERE kind = 'herd_joined' AND skipped_reason = 'in_the_herd_already';
--   DROP TABLE public.email_settings;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text]));
