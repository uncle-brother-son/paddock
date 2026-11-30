-- 040: the email outbox (brief W89f item 1; the W89a plan's lead call L13; WQ137, 30 Nov 2026).
-- NOT APPLIED by W89f. The lead applies it, with Wayne's yes, BEFORE the W89f Worker is pushed: that Worker writes a
-- row here in the same transaction as every website order it marks paid, and in every guest waiver it signs, so
-- without the table those transactions fail (the order is held for reconcile, the waiver isn't signed).
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
-- Applied on live by the lead on 30 Nov 2026. W89f2 added the REVOKE after the GRANT, as the lead then ran it on live:
-- the database's default privileges (`ALTER DEFAULT PRIVILEGES` for postgres in public) give paddock_worker SELECT,
-- INSERT, UPDATE and DELETE on every new table, so without it the Worker could delete an owed email. The REVOKE also
-- names TRUNCATE, REFERENCES and TRIGGER, which the default privileges don't give paddock_worker today, so that a later
-- change to them can't hand those over either.
--
-- Before:
--   * nothing records an email the Worker owes anyone: the sign-in email is Supabase's, and no other email is sent.
-- After:
--   * public.email_outbox: one row per email the Worker owes, with a key that says which email it is and makes a
--     second copy impossible (`order_confirmation:<order id>`, `guest_waiver:<booking guest or event attendee id>`,
--     `guest_waiver_signed:<the same row id>`, `gift_card:<gift card id>`, `membership_welcome:<membership id>`,
--     `staff_new_order:<order id>`). A row is written in the same transaction as what owes the email (a website order
--     marked paid, a guest's waiver signed), so an order that rolls back owes nothing. The Worker sends it after that
--     transaction commits, and again from its 5-minute schedule until it is sent, with Resend's Idempotency-Key set to
--     the row's key; each try is counted (`attempts`, `last_error`); a row that keeps failing is given up and listed
--     for staff. Example: a guest's order with one guest who gave an email, paid by card: two rows,
--     `order_confirmation:<order>` and `guest_waiver:<that guest's booking_guests id>`, each sent once.
--   * The row holds what to send, never what is in it: the kind, the order, the row it is about and the address it
--     goes to. The email itself is made when it is sent, from the database as it is then (so a gift card's code is in
--     its own email only, and never stored here).
--
-- What changes, exactly: one new table (empty) with its primary key, its unique key, three checks, a foreign key to
-- orders (an order deleted takes its unsent emails with it), two indexes, row level security on, a comment and the
-- Worker's role's rights (read, add and change; the rest taken back). No other table, column or row is touched.
--
-- Locks: a new table, and a foreign key to orders, which takes orders for a moment (SHARE ROW EXCLUSIVE: orders being
-- placed wait for it; it holds no row). lock_timeout is 5s: if a long transaction holds orders, it stops rather than
-- queueing every order behind it; run it again.
--
-- Check first (read-only). Expect each as shown; if not, stop and tell the builder.
--   * the table isn't there yet:
--         SELECT to_regclass('public.email_outbox') AS found;
--     -> null
--
-- Checks after applying (each answers as shown):
--   * the table is there, empty, with row level security on:
--         SELECT (SELECT count(*) FROM public.email_outbox) AS rows, relrowsecurity FROM pg_class WHERE oid = 'public.email_outbox'::regclass;
--     -> 0, true
--   * the Worker's role can read, add and change a row, and nothing more:
--         SELECT has_table_privilege('paddock_worker', 'public.email_outbox', 'SELECT') AND has_table_privilege('paddock_worker', 'public.email_outbox', 'INSERT') AND has_table_privilege('paddock_worker', 'public.email_outbox', 'UPDATE') AND NOT has_table_privilege('paddock_worker', 'public.email_outbox', 'DELETE') AND NOT has_table_privilege('paddock_worker', 'public.email_outbox', 'TRUNCATE') AND NOT has_table_privilege('paddock_worker', 'public.email_outbox', 'REFERENCES') AND NOT has_table_privilege('paddock_worker', 'public.email_outbox', 'TRIGGER') AS rights;
--     -> true
--   * standing, once the W89f Worker is live: emails still owed, and those given up (each should be 0 most of the time;
--     a given-up one is on the staff Orders page's stuck list):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.email_outbox;

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.email_outbox (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  key text NOT NULL,
  kind text NOT NULL,
  order_id uuid REFERENCES public.orders (id) ON DELETE CASCADE,
  subject_id uuid,
  recipient text,
  details jsonb DEFAULT '{}'::jsonb NOT NULL,
  attempts integer DEFAULT 0 NOT NULL,
  last_error text,
  next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
  claimed_until timestamp with time zone,
  sent_at timestamp with time zone,
  provider_id text,
  skipped_reason text,
  given_up_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT email_outbox_key_key UNIQUE (key),
  CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY['order_confirmation'::text, 'guest_waiver'::text, 'guest_waiver_signed'::text, 'gift_card'::text, 'membership_welcome'::text, 'staff_new_order'::text])),
  CONSTRAINT email_outbox_attempts_check CHECK (attempts >= 0),
  CONSTRAINT email_outbox_one_ending_check CHECK (num_nonnulls(sent_at, skipped_reason, given_up_at) <= 1)
);
CREATE INDEX email_outbox_owed_idx ON public.email_outbox (next_attempt_at) WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL;
CREATE INDEX email_outbox_order_id_idx ON public.email_outbox (order_id);
ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.email_outbox IS 'Emails the Worker owes (W89f, L13): one row per email, keyed by which email it is, written in the transaction that owes it, sent after commit and by the 5-minute schedule with Resend''s Idempotency-Key = key. Holds what to send, never the email itself.';
GRANT SELECT, INSERT, UPDATE ON public.email_outbox TO paddock_worker;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.email_outbox FROM paddock_worker;

-- Down (only after the Worker is back on a version that writes none: W89e and earlier). RUN IT AS ONE TRANSACTION: it
-- locks the table against writes, then stops with nothing dropped while any email is still owed (it would never be
-- sent: let the schedule send it, or note what it was first), and only then drops the table:
--   LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL) THEN RAISE EXCEPTION 'An email is still owed: let it be sent first'; END IF; END $$;
--   DROP TABLE public.email_outbox;
