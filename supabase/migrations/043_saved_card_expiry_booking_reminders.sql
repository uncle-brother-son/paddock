-- 043: the saved card's expiry, and whether the customer wants booking reminders (brief W92d; the W92 account plan 5.2
-- "W92d", lead calls L-A14 and L-A15; backend log 28; 5 Dec 2026).
-- NOT APPLIED by W92d. The lead applies it, with Wayne's yes, BEFORE the W92d Worker is pushed (batch 1, after 042),
-- and runs the "Checks after" below on live just before the push: if the apply stopped (its 5s lock time limit), don't
-- push. The W92d Worker names the new columns in the statement that marks an order paid (T2: every order paid by card,
-- whether a saved card, the reader or the website's checkout, every membership, and reconcile's own T2 of them), in
-- Replace card, in the account's Dashboard and in the card-expiry fill. From W92e on it names them too in the account's
-- details read (GET /api/v1/customer/details, which the signed-in checkout and Personal info both read) and in every
-- Personal info and Preferences save (each takes the customer's row by a statement naming booking_reminders, and the
-- Preferences read names it). Postgres refuses a whole statement that names a missing column, whatever rows it touches.
-- So WITHOUT 043 THE W92d WORKER CAN'T mark any card order paid (the money is taken and the order is held for a person),
-- save or replace a card, or show a customer their Dashboard; and from W92e on IT CAN'T READ A CUSTOMER'S DETAILS (the
-- signed-in checkout stops on that failed read, with none of the account's details and no saved card, and Personal info
-- can't load) OR SAVE Personal info or Preferences.
-- The Worker live today, and the batch's own Worker up to W92c2a (d074da9), name none of them, so 043 can go on at any
-- time before; a card saved between the apply and the push is filled later by the fill below.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * a customer's saved card is its payment method, last four and brand (customers.saved_payment_method_id,
--     saved_card_last4, saved_card_brand). Its expiry isn't kept, so nothing can say a card is about to expire.
--   * nothing says whether a customer wants booking reminders.
-- After:
--   * customers.saved_card_exp_month (1-12) and saved_card_exp_year: the saved card's expiry, as Stripe gives it.
--     From the W92d Worker on, every save writes them with the card (the website's checkout, a reader tap, Replace
--     card), and a save with no expiry from Stripe writes none, never the old card's. Both or neither (the CHECK). A card
--     saved before is filled by the Worker's scheduled run, which reads the card from Stripe a few customers at a time,
--     behind its own ORDER_SWITCH kind `card_expiry_fill` (off until the lead turns it on). It writes these two columns,
--     and the card's last four and brand where the row has none (WQ204); from W92e2 it also reads a card that has its
--     expiry but no last four, and there writes only the last four and brand, never the expiry. It writes nothing else,
--     and nothing on a row whose card changed after it read it. The account's Dashboard says "Card expiring" from the
--     first day of the card's last month (L-A14).
--   * customers.booking_reminders: true for every customer and every new one (backend log 28: booking reminders on
--     unless the customer turns them off). The Dashboard shows it; W92e lets the customer change it; W92p sends them.
--     Example: Jo saves a Visa ending 1234 that expires 03/2027 at the reader: her row holds 3 and 2027, and from
--     1 March 2027 her Dashboard asks her to replace it. She has never been asked about reminders: she is reminded.
--
-- What changes, exactly: three columns on customers (two integers that may be empty, one boolean never empty and true
-- by default), one CHECK and three column comments. No row is written: every customer reads no expiry and reminders on
-- (ADD COLUMN with a constant default, or none, changes only the catalogue); the CHECK reads the table once.
--
-- Locks: customers for a moment. lock_timeout is 5s: if a long transaction holds customers, it stops rather than
-- queueing every sale and sign-in behind it; run it again.
--
-- Check first (read-only). Expect 0 each; if not, stop and tell the builder.
--   * nothing called saved_card_exp_month, saved_card_exp_year or booking_reminders on customers yet:
--         SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name IN ('saved_card_exp_month', 'saved_card_exp_year', 'booking_reminders');
--     -> 0
--   * nothing called customers_saved_card_expiry_check yet:
--         SELECT count(*) FROM pg_constraint WHERE conname = 'customers_saved_card_expiry_check';
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * the three columns:
--         SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name IN ('saved_card_exp_month', 'saved_card_exp_year', 'booking_reminders') ORDER BY column_name;
--     -> booking_reminders, boolean, NO, true; saved_card_exp_month, integer, YES, null; saved_card_exp_year, integer, YES, null
--   * the CHECK, both or neither, a month 1 to 12 and a year 2000 to 2199:
--         SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'customers_saved_card_expiry_check';
--     -> CHECK ((((saved_card_exp_month IS NULL) AND (saved_card_exp_year IS NULL)) OR ((saved_card_exp_month IS NOT NULL) AND (saved_card_exp_year IS NOT NULL) AND ((saved_card_exp_month >= 1) AND (saved_card_exp_month <= 12)) AND ((saved_card_exp_year >= 2000) AND (saved_card_exp_year <= 2199)))))
--   * no row written: every customer reminded, no expiry held yet:
--         SELECT count(*) FILTER (WHERE NOT booking_reminders) AS reminders_off, count(*) FILTER (WHERE saved_card_exp_month IS NOT NULL OR saved_card_exp_year IS NOT NULL) AS expiries FROM public.customers;
--     -> 0, 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.customers ADD COLUMN saved_card_exp_month integer;
ALTER TABLE public.customers ADD COLUMN saved_card_exp_year integer;
ALTER TABLE public.customers ADD COLUMN booking_reminders boolean NOT NULL DEFAULT true;
ALTER TABLE public.customers ADD CONSTRAINT customers_saved_card_expiry_check CHECK ((saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL) OR (saved_card_exp_month IS NOT NULL AND saved_card_exp_year IS NOT NULL AND saved_card_exp_month BETWEEN 1 AND 12 AND saved_card_exp_year BETWEEN 2000 AND 2199));
COMMENT ON COLUMN public.customers.saved_card_exp_month IS 'The saved card''s expiry month (1-12), as Stripe gave it. Written with saved_payment_method_id on every card save from 043 on (none when Stripe gave none); a card saved before is filled by the Worker''s scheduled run (ORDER_SWITCH kind card_expiry_fill). Null: not known. Both or neither with saved_card_exp_year.';
COMMENT ON COLUMN public.customers.saved_card_exp_year IS 'The saved card''s expiry year (four digits), as Stripe gave it. Written and filled with saved_card_exp_month. Null: not known.';
COMMENT ON COLUMN public.customers.booking_reminders IS 'Whether the customer wants booking reminder emails (backend log 28). True unless they turn them off on the account''s Preferences.';

-- A Worker rollback that keeps 043 (W92e2; the batch 1 review's 9c). A Worker from before W92d changes a saved card (in
-- Replace card and in T2) but never its expiry, so each card saved while it is live keeps the previous card's expiry,
-- and the Dashboard's "Card expiring" would then be about the wrong card. The fill can't mend that: it reads only cards
-- with no expiry, or no last four. So if the Worker goes back to before W92d and 043 stays, then before a W92d-or-later
-- Worker is pushed again the lead (with Wayne's yes) runs the clearing step and its check, and turns `card_expiry_fill`
-- on (the fill then reads every saved card's expiry from Stripe again). The step writes nothing but the two expiry
-- columns (and the rows' updated_at, by the table's trigger).
--   * the clearing step, as one transaction:
--         UPDATE public.customers SET saved_card_exp_month = NULL, saved_card_exp_year = NULL WHERE saved_card_exp_month IS NOT NULL OR saved_card_exp_year IS NOT NULL;
--   * its check, no row holding an expiry:
--         SELECT count(*) AS expiries FROM public.customers WHERE saved_card_exp_month IS NOT NULL OR saved_card_exp_year IS NOT NULL;
--     -> 0

-- Down (only after the Worker is back on one from before W92d, d074da9 (W92c2a) or earlier: the W92d Worker names these
-- columns in the statement that marks an order paid, in Replace card, in the account's Dashboard and in the card-expiry
-- fill, and from W92e on in the account's details read and in every Personal info and Preferences save, and all of
-- them fail without them). RUN IT AS ONE TRANSACTION. What it loses: the cards' expiries (once 043 is
-- back, every card saved from then on has its own, and the fill, with its kind on, reads the rest from Stripe again)
-- and every customer's reminders choice (once 043 is back, everyone is reminded):
--   ALTER TABLE public.customers DROP CONSTRAINT customers_saved_card_expiry_check;
--   ALTER TABLE public.customers DROP COLUMN booking_reminders;
--   ALTER TABLE public.customers DROP COLUMN saved_card_exp_year;
--   ALTER TABLE public.customers DROP COLUMN saved_card_exp_month;
