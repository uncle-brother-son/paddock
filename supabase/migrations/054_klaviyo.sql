-- 054: what the Worker owes Klaviyo, and what it last told it (brief W106; Wayne, 16 Dec 2026); 16 Dec 2026.
-- NOT APPLIED by W106. The lead applies it, with Wayne's yes, AFTER 053 and BEFORE the W106 Worker is pushed.
-- Safe in either order with the Worker before it: that one never reads the three tables. And WITHOUT 054 the W106 Worker
-- sends Klaviyo nothing and stops nothing else: it asks for the tables first. The footer's sign-up then says it isn't open.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * nothing in the database is about Klaviyo.
-- After, three tables:
--   * public.klaviyo_settings, one row:
--     - `events_from`: when 054 was applied. An order placed before it is never sent;
--     - `unsubscribes_read_to`: how far the Worker has read Klaviyo's unsubscribes.
--   * public.klaviyo_people, one row for each customer Klaviyo has been told about: the address it was told, whether it was
--     told they want news, and the birthday it was given. The 5-minute run compares each customer with their row and sends
--     only the difference, so a tick made anywhere (the checkout, the account, the desk) reaches Klaviyo, once.
--     Example: Bea turns Email news and offers off in her account. Her row still says she was told on, so within five
--     minutes Klaviyo is told to unsubscribe her, and her row then says off.
--   * public.klaviyo_outbox, one row for each thing owed that isn't a customer's consent: a newsletter sign-up, a paid
--     order's events, and a closed account's removal. Each is sent once, and tried again until it goes.
--   The Worker's role may read and change the settings; read, add, change and delete the people; and read, add and change
--   the outbox. Nobody else may do anything. An email address is kept in the outbox only until its row is done.
--
-- What changes, exactly: three new tables, their indexes, their rights and one row of settings. No existing table, row,
-- function or right is changed.
--
-- Locks: customers and orders for a moment (the new tables refer to them). lock_timeout is 5s: if a long transaction holds
-- one, this stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect as shown (053 applied); if not, stop and tell the builder.
--   * 053 is in, and nothing of 054 is there:
--         SELECT to_regclass('public.email_settings') IS NOT NULL AS has_053, to_regclass('public.klaviyo_settings') IS NULL AND to_regclass('public.klaviyo_people') IS NULL AND to_regclass('public.klaviyo_outbox') IS NULL AS no_054;
--     -> true, true
--
-- Checks after applying (each answers as shown):
--   * the settings' one row, from now:
--         SELECT count(*) AS settings_rows, bool_and(events_from = unsubscribes_read_to AND events_from > now() - interval '1 hour') AS from_now FROM public.klaviyo_settings;
--     -> 1, true
--   * what the Worker's role may do (read, add, change, delete) with the settings, the people and the outbox:
--         SELECT string_agg(has_table_privilege('paddock_worker', t, 'SELECT')::int::text || has_table_privilege('paddock_worker', t, 'INSERT')::int::text || has_table_privilege('paddock_worker', t, 'UPDATE')::int::text || has_table_privilege('paddock_worker', t, 'DELETE')::int::text, ' ' ORDER BY n) AS rights FROM unnest(ARRAY['public.klaviyo_settings', 'public.klaviyo_people', 'public.klaviyo_outbox']) WITH ORDINALITY AS tables(t, n);
--     -> 1010 1111 1110
--   * nobody signed in to the website, or with no login, may read or change any of them, and each has row security on:
--         SELECT bool_or(has_table_privilege(role, t, 'SELECT, INSERT, UPDATE, DELETE')) AS anyone, (SELECT count(*) FROM pg_class WHERE oid IN ('public.klaviyo_settings'::regclass, 'public.klaviyo_people'::regclass, 'public.klaviyo_outbox'::regclass) AND relrowsecurity) AS row_security FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role CROSS JOIN unnest(ARRAY['public.klaviyo_settings', 'public.klaviyo_people', 'public.klaviyo_outbox']) AS t;
--     -> false, 3
--   * standing, once the Worker is on: what is owed and due, and what was given up (each should be 0 most of the time):
--         SELECT count(*) FILTER (WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL AND next_attempt_at <= now()) AS owed, count(*) FILTER (WHERE given_up_at IS NOT NULL) AS given_up FROM public.klaviyo_outbox;
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.klaviyo_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  events_from timestamptz NOT NULL DEFAULT now(),
  unsubscribes_read_to timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.klaviyo_settings ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.klaviyo_settings IS 'One row (W106): orders placed before events_from are never sent to Klaviyo, and unsubscribes_read_to is how far its unsubscribes have been read. Read and changed only by the Worker.';
REVOKE ALL ON public.klaviyo_settings FROM anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.klaviyo_settings TO paddock_worker;
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.klaviyo_settings FROM paddock_worker;
INSERT INTO public.klaviyo_settings (id) VALUES (true);

CREATE TABLE public.klaviyo_people (
  customer_id uuid PRIMARY KEY REFERENCES public.customers (id) ON DELETE CASCADE,
  email text NOT NULL,
  subscribed boolean NOT NULL DEFAULT false,
  birthday date,
  old_emails text[] NOT NULL DEFAULT '{}',
  told_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_until timestamptz
);
ALTER TABLE public.klaviyo_people ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.klaviyo_people IS 'What Klaviyo was last told about a customer (W106): the address, whether they want news, and their birthday (only with their consent to the birthday treat). The 5-minute run sends the difference between this and the customer. Deleted when the account is closed, its addresses then in the outbox until Klaviyo has removed them.';
REVOKE ALL ON public.klaviyo_people FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.klaviyo_people TO paddock_worker;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.klaviyo_people FROM paddock_worker;

CREATE TABLE public.klaviyo_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('newsletter', 'order', 'remove')),
  order_id uuid REFERENCES public.orders (id) ON DELETE CASCADE,
  emails text[] NOT NULL DEFAULT '{}',
  step text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_until timestamptz,
  sent_at timestamptz,
  skipped_reason text,
  given_up_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT klaviyo_outbox_one_ending_check CHECK (num_nonnulls(sent_at, skipped_reason, given_up_at) <= 1),
  CONSTRAINT klaviyo_outbox_order_check CHECK ((kind = 'order') = (order_id IS NOT NULL))
);
CREATE INDEX klaviyo_outbox_owed_idx ON public.klaviyo_outbox (next_attempt_at) WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL;
CREATE INDEX klaviyo_outbox_order_id_idx ON public.klaviyo_outbox (order_id);
CREATE INDEX klaviyo_outbox_emails_idx ON public.klaviyo_outbox (created_at) WHERE emails <> '{}';
ALTER TABLE public.klaviyo_outbox ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.klaviyo_outbox IS 'What the Worker owes Klaviyo (W106): one row per newsletter sign-up, paid order and closed account, keyed by which it is, sent by the 5-minute schedule and tried again until it goes. Holds an email address only until its row is done.';
REVOKE ALL ON public.klaviyo_outbox FROM anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.klaviyo_outbox TO paddock_worker;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.klaviyo_outbox FROM paddock_worker;

-- A Worker rollback that keeps 054: a Worker from before W106 reads none of the three tables, so nothing more is sent to
-- Klaviyo and nothing is read from it. An unsubscribe made in Klaviyo meanwhile is read once the newer Worker is back.
--
-- Down (only after the Worker is back on one from before W106, which never reads the tables).
-- RUN IT AS ONE TRANSACTION: it locks the outbox against writes, then stops with nothing changed while a closed account is
-- still to be removed from Klaviyo (its address is nowhere else by then: whether to lose it is Wayne's call), and only
-- then takes the three tables away. Klaviyo keeps what it was told:
--   LOCK TABLE public.klaviyo_outbox IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.klaviyo_outbox WHERE kind = 'remove' AND sent_at IS NULL AND skipped_reason IS NULL) THEN RAISE EXCEPTION 'A closed account is still to be removed from Klaviyo'; END IF; END $$;
--   DROP TABLE public.klaviyo_outbox;
--   DROP TABLE public.klaviyo_people;
--   DROP TABLE public.klaviyo_settings;
