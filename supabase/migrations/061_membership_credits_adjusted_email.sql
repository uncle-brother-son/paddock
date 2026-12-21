-- 061: one more kind of email, `membership_credits_adjusted` (brief W149; Wayne's WQ557); 21 Dec 2026.
-- NOT APPLIED by W149. The lead applies it, with Wayne's yes, AFTER 060 and BEFORE the W149 Worker is pushed.
-- The Worker before W149 never writes the kind. A W149 Worker without this still adjusts credits; it writes no email, and the
-- adjustment's audit row says so (`email: 'kind_not_live'`). That email is never sent later.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * staff add or remove a member's session or add-on credits (Adjust Credits), and the member isn't told.
-- After:
--   * the outbox takes the email that tells them.
--
-- What changes, exactly: the email kinds' check, with one kind more. No row is changed, and nothing is sent.
--
-- Locks: email_outbox for a moment, while its rows are checked. lock_timeout is 5s: if a long transaction holds it, this
-- stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect as shown; if not, stop and tell the builder.
--   * the check is the one 056 left, word for word (53 kinds):
--         SELECT md5(pg_get_constraintdef(oid)) AS definition FROM pg_constraint WHERE conname = 'email_outbox_kind_check';
--     -> 6c27969cdb45da108e266958e1c72bda
--
-- Check after applying:
--   * the outbox takes 54 kinds:
--         SELECT count(*) AS kinds FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''[a-z_]+''::text', 'g') WHERE c.conname = 'email_outbox_kind_check';
--     -> 54

SET LOCAL lock_timeout = '5s';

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
  'membership_plan_change_undone', 'membership_credits_adjusted'));

-- Down (only once the Worker is back on one from before W149).
-- RUN IT AS ONE TRANSACTION: it stops with nothing changed while any email of the kind is in the outbox, sent or not.
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind = 'membership_credits_adjusted') THEN RAISE EXCEPTION 'Emails about adjusted credits are still here'; END IF; END $$;
--   ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
--   ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK ((kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text, 'booking_cancelled'::text, 'event_booking_cancelled'::text, 'guest_booking_cancelled'::text, 'membership_cancel_scheduled'::text, 'membership_cancel_undone'::text, 'email_changed_notice'::text, 'booking_moved'::text, 'guest_booking_moved'::text, 'booking_confirmed'::text, 'account_close_code'::text, 'account_closed'::text, 'data_export'::text, 'booking_reminder'::text, 'guest_booking_reminder'::text, 'event_moved'::text, 'guest_event_moved'::text, 'booking_guest_removed'::text, 'event_places_removed'::text, 'contact_message'::text, 'contact_message_received'::text, 'booking_payment_needed'::text, 'membership_payment_failed'::text, 'membership_ended'::text, 'membership_renewed'::text, 'membership_renewal_soon'::text, 'card_expiring'::text, 'payment_date_changed'::text, 'membership_price_changed'::text, 'herd_joined'::text, 'refund_confirmation'::text, 'store_credit_added'::text, 'order_ready'::text, 'order_posted'::text, 'pass_expiring'::text, 'pass_used_up'::text, 'gift_card_expiring'::text, 'gift_card_extended'::text, 'guest_waiver_reminder'::text, 'staff_daily_summary'::text, 'staff_alert'::text, 'staff_new_booking'::text, 'wix_membership'::text, 'wix_card_reminder'::text, 'wix_pass'::text, 'membership_plan_changed'::text, 'membership_plan_change_scheduled'::text, 'membership_plan_change_undone'::text])));
