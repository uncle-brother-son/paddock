-- 039: the website checkout's three changes to the schema (brief W89b item 5; the W89a plan 10.1; WQ133, 29 Nov 2026).
-- NOT APPLIED by W89b. The lead applies it, with Wayne's yes, BEFORE the W89c Worker is pushed (W89c writes the
-- account holder's checkout waiver and reads the order number). The W89b Worker neither reads nor writes any of it, so
-- it can go on before or after W89b's push.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run), at a quiet time: it
-- holds orders for as long as it takes to number them (a few hundred rows), and an order placed meanwhile waits at most
-- its own 5 s lock limit, then is refused with nothing written (the desk presses again).
-- W89f2 follow-up (30 Nov 2026): the REVOKE after the GRANT, which the lead has applied on live. The database's default
-- privileges give paddock_worker UPDATE on every new sequence as well, which would let it `setval` the order numbers
-- (reset or jump them); `nextval` needs only USAGE, and no Worker code calls `setval`.
--
-- Before:
--   * a session guest's waiver can be recorded only as `email_link` or `in_person`; an event attendee's already as
--     `checkout` too.
--   * a customer has no record of agreeing to texts.
--   * an order has only its uuid: nothing a customer can read out.
-- After:
--   * booking_guests_waiver_method_check allows `checkout` (backend log 12): the account holder's own waiver, accepted
--     with the safety tick at checkout, on their attendee row (W89c). Every existing row stays as it is.
--   * customers.sms_consent_at (backend log 13): when the customer ticked "Text me with news and offers"; null, as
--     every customer starts, is no consent. Its Klaviyo sync is its own brief (WQ3).
--   * orders.order_number (WQ133): PAD-10001 upwards. Existing orders are numbered in the order they were made (then
--     their id), from 10001; every new order takes the next from orders_order_number_seq, whoever places it (the staff
--     app's New Order too). Never empty, never two the same. Example: three orders made on 1, 2 and 3 Nov are 10001,
--     10002 and 10003, and the next order placed is 10004.
--
-- What changes, exactly: one check (dropped and made again with the third method), two columns (one empty to begin
-- with, one numbered), a sequence owned by the order number, a unique constraint, two comments, and the Worker's role
-- allowed to use the sequence. The only rows written are the existing orders' numbers.
--
-- Locks: booking_guests and customers for a moment each (the check reads every guest row once; ADD COLUMN with no
-- default changes only the catalogue). orders for the whole transaction (the numbering writes every row). lock_timeout
-- is 5s: if a long transaction holds one of them, it stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect each as shown; if not, stop and tell the builder.
--   * no session guest holds a waiver method the new check wouldn't allow:
--         SELECT count(*) FROM public.booking_guests WHERE waiver_method IS NOT NULL AND waiver_method NOT IN ('email_link', 'in_person', 'checkout');
--     -> 0
--   * nothing called orders_order_number_seq or order_number exists yet:
--         SELECT (SELECT count(*) FROM pg_class WHERE relname = 'orders_order_number_seq') + (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'order_number') AS found;
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * every order numbered, none twice, from 10001 with no gap:
--         SELECT count(*) = count(DISTINCT order_number) AND min(order_number) = 10001 AND max(order_number) = 10000 + count(*) AS numbered FROM public.orders;
--     -> true (or null when there are no orders)
--   * the next order takes the number after the last:
--         SELECT pg_get_serial_sequence('public.orders', 'order_number') AS sequence, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'order_number';
--     -> public.orders_order_number_seq, nextval('orders_order_number_seq'::regclass)
--   * no customer has agreed to texts yet, and the check allows checkout:
--         SELECT (SELECT count(*) FROM public.customers WHERE sms_consent_at IS NOT NULL) AS consents, pg_get_constraintdef(oid) AS waiver_methods FROM pg_constraint WHERE conname = 'booking_guests_waiver_method_check';
--     -> 0, CHECK ((waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text, 'checkout'::text])))

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.booking_guests DROP CONSTRAINT booking_guests_waiver_method_check;
ALTER TABLE public.booking_guests ADD CONSTRAINT booking_guests_waiver_method_check CHECK (waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text, 'checkout'::text]));

ALTER TABLE public.customers ADD COLUMN sms_consent_at timestamp with time zone;
COMMENT ON COLUMN public.customers.sms_consent_at IS 'When the customer ticked "Text me with news and offers" (backend log 13). Null is no consent.';

ALTER TABLE public.orders ADD COLUMN order_number bigint;
CREATE SEQUENCE public.orders_order_number_seq AS bigint START WITH 10001 MINVALUE 10001 OWNED BY public.orders.order_number;
UPDATE public.orders o SET order_number = n.number FROM (SELECT id, 10000 + row_number() OVER (ORDER BY created_at, id) AS number FROM public.orders) n WHERE n.id = o.id;
SELECT setval('public.orders_order_number_seq', COALESCE((SELECT max(order_number) FROM public.orders), 10000) + 1, false);
ALTER TABLE public.orders ALTER COLUMN order_number SET DEFAULT nextval('public.orders_order_number_seq'::regclass);
ALTER TABLE public.orders ALTER COLUMN order_number SET NOT NULL;
ALTER TABLE public.orders ADD CONSTRAINT orders_order_number_key UNIQUE (order_number);
COMMENT ON COLUMN public.orders.order_number IS 'What the customer reads as PAD-<number> (WQ133): 10001 upwards, in the order orders were made.';
GRANT USAGE, SELECT ON SEQUENCE public.orders_order_number_seq TO paddock_worker;
REVOKE UPDATE ON SEQUENCE public.orders_order_number_seq FROM paddock_worker;

-- Down (only after the Worker is back on a version that reads none of it: W89b and earlier read none; W89c and later
-- write `checkout` waivers and read order numbers). RUN IT AS ONE TRANSACTION: it locks booking_guests against writes,
-- then stops with nothing dropped if any guest's waiver was recorded at checkout (the old check would refuse that row:
-- record it another way first), and only then puts the old check back and drops the two columns and the sequence (the
-- numbers go with them; a later 039 numbers the orders again in the same order):
--   LOCK TABLE public.booking_guests IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.booking_guests WHERE waiver_method = 'checkout') THEN RAISE EXCEPTION 'A guest waiver was recorded at checkout: record it another way first'; END IF; END $$;
--   ALTER TABLE public.booking_guests DROP CONSTRAINT booking_guests_waiver_method_check;
--   ALTER TABLE public.booking_guests ADD CONSTRAINT booking_guests_waiver_method_check CHECK (waiver_method = ANY (ARRAY['email_link'::text, 'in_person'::text]));
--   ALTER TABLE public.customers DROP COLUMN sms_consent_at;
--   ALTER TABLE public.orders DROP CONSTRAINT orders_order_number_key;
--   ALTER TABLE public.orders DROP COLUMN order_number;
