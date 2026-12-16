-- 052: the three emails about a membership payment that failed, and a closed account's contact form messages deleted with it
-- (brief W103; WQ313, WQ315); 16 Dec 2026.
-- NOT APPLIED by W103. The lead applies it, with Wayne's yes, BEFORE the W103 Worker is pushed.
-- Safe in either order with the Worker before it: that one writes none of the three kinds and calls no such function. But
-- WITHOUT 052 the W103 Worker can't close an account (its customer is told it didn't work and to try again, and nothing
-- of theirs changes), and writes none of the three emails (it asks the check first, so no payment notice from Stripe fails
-- for it, and those emails are never sent later).
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * email_outbox_kind_check allows twenty-six kinds (040's six, 044's five, 045's one, 046's three, 047's three, 049's
--     four, 050's two, 051's two).
--   * a contact form message is deleted only when it is 12 months old (051). The Worker's role can read and add messages,
--     and can't delete one, nor a row of the outbox.
-- After:
--   * the outbox's check allows three more kinds, and every existing row stays as it is (`subject_id` the membership,
--     `recipient` its customer's email):
--     - `booking_payment_needed` (key `booking_payment_needed:<membership>:<the moment>`): a renewal failed, and bookings
--       made with its credits now need paying for. One for a failure, naming every booking it flagged;
--     - `membership_payment_failed` (key `membership_payment_failed:<Stripe's invoice>:<which try>`): one for each time
--       Stripe tries the renewal and it fails;
--     - `membership_ended` (key `membership_ended:<membership>`): Stripe ended it because no try was paid.
--   * a function, public.delete_closed_customer_contact_messages(customer): deletes the contact form messages sent from a
--     CLOSED account's email, in any capitals, with their two outbox rows, and answers how many messages it deleted. It
--     goes by `closed_email`, which only a closed account not yet anonymised has (047), so for any other customer it
--     deletes nothing and answers 0. The Worker calls it in the transaction that closes the account.
--     A function and not a right to delete: with the right, a mistake in the Worker could empty the table, which is the
--     only record of what people wrote, or the outbox. With this it can only ever remove what a closed account sent.
--     It runs as its owner, postgres. Only `paddock_worker` may call it.
--     Example: Bob wrote from bob@example.com in March and from Bob@Example.com in May. He closes his account in June: both
--     messages go as it closes, with the four rows of their emails. Bea's message stays.
--
-- What changes, exactly: one check dropped and made again with the three kinds added after the twenty-six; one function and
-- its rights; a comment. No row is written.
--
-- Locks: email_outbox for a moment (the new check reads its rows once). Every paid order, every guest waiver signed, every
-- cancel or change of a booking and every reminder writes a row there, so each waits for it. lock_timeout is 5s: if a long
-- transaction holds the table, this stops rather than queueing them behind it; run it again.
--
-- Check first (read-only). Expect as shown (read on live on 16 Dec 2026); if not, stop and tell the builder.
--   * the check allows the twenty-six kinds, no row holds any other, and nothing of 052 is there:
--         SELECT pg_get_constraintdef(oid) AS kinds, (SELECT count(*) FROM public.email_outbox WHERE kind NOT IN ('order_confirmation', 'guest_waiver', 'guest_waiver_signed', 'gift_card', 'membership_welcome', 'staff_new_order', 'booking_cancelled', 'event_booking_cancelled', 'guest_booking_cancelled', 'membership_cancel_scheduled', 'membership_cancel_undone', 'email_changed_notice', 'booking_moved', 'guest_booking_moved', 'booking_confirmed', 'account_close_code', 'account_closed', 'data_export', 'booking_reminder', 'guest_booking_reminder', 'event_moved', 'guest_event_moved', 'booking_guest_removed', 'event_places_removed', 'contact_message', 'contact_message_received')) AS others, to_regprocedure('public.delete_closed_customer_contact_messages(uuid)') IS NULL AS no_function FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text]))), 0, true
--
-- Checks after applying (each answers as shown):
--   * the check allows the twenty-nine kinds:
--         SELECT pg_get_constraintdef(oid) AS kinds FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text])))
--   * the function runs as postgres, with no search path to be led astray by:
--         SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS runs_as_owner, array_to_string(proconfig, ', ') AS settings FROM pg_proc WHERE oid = 'public.delete_closed_customer_contact_messages(uuid)'::regprocedure;
--     -> postgres, true, search_path=""
--   * who may call the function (the Worker's role; postgres and Supabase's own superuser always may):
--         SELECT string_agg(rolname, ', ' ORDER BY rolname) AS may_call FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' AND has_function_privilege(oid, 'public.delete_closed_customer_contact_messages(uuid)', 'EXECUTE');
--     -> paddock_worker, postgres, supabase_admin
--   * the Worker's role still has no right of its own to delete a message or an email:
--         SELECT has_table_privilege('paddock_worker', 'public.contact_messages', 'DELETE') AS messages, has_table_privilege('paddock_worker', 'public.email_outbox', 'DELETE') AS emails;
--     -> false, false
--   * the function, for a customer there isn't, deletes nothing and says so:
--         SELECT public.delete_closed_customer_contact_messages('00000000-0000-4000-8000-000000000000') AS deleted;
--     -> 0
--   * standing: the three kinds' emails owed and due, and those given up (each should be 0 most of the time; a given-up one
--     is on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox WHERE kind IN ('booking_payment_needed', 'membership_payment_failed', 'membership_ended');
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text]));

CREATE FUNCTION public.delete_closed_customer_contact_messages(p_customer uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE n integer;
BEGIN
  WITH theirs AS (
    DELETE FROM public.contact_messages m USING public.customers c
     WHERE c.id = p_customer AND c.closed_at IS NOT NULL AND lower(btrim(m.email)) = lower(btrim(c.closed_email))
    RETURNING m.id
  ), emails AS (
    DELETE FROM public.email_outbox o USING theirs WHERE o.subject_id = theirs.id AND o.kind IN ('contact_message', 'contact_message_received')
  )
  SELECT count(*) INTO n FROM theirs;
  RETURN n;
END
$$;
COMMENT ON FUNCTION public.delete_closed_customer_contact_messages(uuid) IS 'W103 (WQ313): deletes the contact form messages sent from a closed account''s email, in any capitals, with their two outbox rows. Goes by customers.closed_email, so for an open or an anonymised account it deletes nothing. Answers how many messages. Only paddock_worker may call it.';
REVOKE ALL ON FUNCTION public.delete_closed_customer_contact_messages(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_closed_customer_contact_messages(uuid) TO paddock_worker;

-- A Worker rollback that keeps 052: a Worker from before W103 writes none of the three kinds, calls no such function (a
-- closed account's messages stay until they are 12 months old) and can't make one of the three emails. One still owed
-- when it goes live is tried by its schedule, fails each time and is given up after the usual tries, then listed on the
-- staff Orders page's stuck list.
--
-- Down (only after the Worker is back on one from before W103, which neither writes the three kinds nor calls the function).
-- RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while a row of the three
-- is there (the old check would refuse it: whether to delete it is Wayne's call), and only then takes the function away
-- and puts the twenty-six-kind check back:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('booking_payment_needed', 'membership_payment_failed', 'membership_ended')) THEN RAISE EXCEPTION 'An email about a failed membership payment is in the outbox: the old check would refuse it'; END IF; END $$;
--   DROP FUNCTION public.delete_closed_customer_contact_messages(uuid);
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text]));
