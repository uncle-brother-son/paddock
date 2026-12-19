-- The test data cleared before launch (brief W121; Wayne's WQ412 and WQ413); 19 Dec 2026. A ONE-OFF, and ONE-WAY: no Down.
-- NOT RUN by W121. The lead runs it, with Wayne's yes, on 19 Dec after the client call, BEFORE migration 057 and BEFORE the
-- import from Wix. It is not a migration: run it in the SQL editor or with execute_sql (as `postgres`), never
-- apply_migration, so it is in no list of migrations.
--
-- It is one DO block, so it is one transaction whatever it is run with: all of it happens or none of it does. To rehearse it
-- on live, put `BEGIN;` before it and `ROLLBACK;` after it, in the same run.
--
-- What goes (every row): everything that hangs off a customer (bookings, guests, event bookings, orders, memberships, credits,
-- passes, gift cards, store credit, promo code uses, reader payments, close codes, reminder opt-outs), the email and Klaviyo
-- outboxes, what Klaviyo was told, the stored presses, Stripe's (test) notices, and the undone rehearsal import. Then the two
-- sample events, the promo code TESTW54, and every customer and login but the three accounts in v_keep below.
-- What changes: the kept customers' Stripe ids, saved card and store credit are cleared (their names, address, consents and
-- login stay); every session's places taken, and any other event's, are 0.
-- What stays, row for row: every other table. The script takes a fingerprint of each before and after, and undoes itself if one
-- row of one differs. Products, variants and stock are as they were. The audit log is never touched, nor added to.
--
-- It stops, with nothing changed, when:
--   * the import from Wix has run (a batch not undone, a row of one, or anything with a Wix id): from then on there are real
--     customers here, and this must never be run again;
--   * there is a customer or a login it doesn't know: not one of the three, and not in v_test_ids, the 13 looked at on 19 Dec.
--     Look at who it is; if it is a test, add its id to v_test_ids and run it again;
--   * fewer than the two kept accounts found on 19 Dec are there (one has changed its address, say);
--   * there is a table it doesn't know;
--   * something holds a lock for 5 seconds (a press in progress): run it again.
-- While it runs (well under a second), a press in the staff app or on the website waits for it.
--
-- Check first (read-only). Each answer is live's at 12:57 on 19 Dec; the client's call since may have moved some.
--   * what goes:
--         SELECT (SELECT count(*) FROM public.customers) AS customers, (SELECT count(*) FROM public.orders) AS orders, (SELECT count(*) FROM public.order_line_items) AS lines, (SELECT count(*) FROM public.bookings) AS bookings, (SELECT count(*) FROM public.booking_guests) AS guests, (SELECT count(*) FROM public.addon_order_lines) AS addon_lines, (SELECT count(*) FROM public.event_bookings) AS event_bookings, (SELECT count(*) FROM public.event_attendees) AS attendees, (SELECT count(*) FROM public.customer_memberships) AS memberships, (SELECT count(*) FROM public.membership_credit_periods) AS credit_periods, (SELECT count(*) FROM public.membership_credit_adjustments) AS credit_adjustments, (SELECT count(*) FROM public.membership_payment_date_changes) AS date_changes, (SELECT count(*) FROM public.membership_plan_changes) AS plan_changes, (SELECT count(*) FROM public.customer_session_passes) AS passes, (SELECT count(*) FROM public.gift_cards) AS gift_cards, (SELECT count(*) FROM public.gift_card_redemptions) AS card_uses, (SELECT count(*) FROM public.store_credit_transactions) AS store_credit, (SELECT count(*) FROM public.promo_code_redemptions) AS promo_uses, (SELECT count(*) FROM public.pending_reader_payments) AS reader_payments, (SELECT count(*) FROM public.account_close_codes) AS close_codes, (SELECT count(*) FROM public.reminder_opt_outs) AS opt_outs, (SELECT count(*) FROM public.email_outbox) AS emails, (SELECT count(*) FROM public.klaviyo_outbox) AS klaviyo_outbox, (SELECT count(*) FROM public.klaviyo_people) AS klaviyo_people, (SELECT count(*) FROM public.api_idempotency) AS presses, (SELECT count(*) FROM public.stripe_webhook_events) AS notices, (SELECT count(*) FROM public.import_batches) AS batches, (SELECT count(*) FROM public.import_rows) AS import_rows;
--     -> 15 | 67 | 76 | 29 | 42 | 11 | 2 | 3 | 10 | 15 | 0 | 3 | 1 | 4 | 11 | 2 | 38 | 1 | 2 | 2 | 1 | 76 | 1 | 2 | 24 | 541 | 1 | 0
--   * what stays (keep this answer: it is asked again afterwards). `contact` is the website's contact form, which this doesn't
--     clear: if it isn't 0, see who wrote before running anything:
--         SELECT (SELECT count(*) FROM public.staff) AS staff, (SELECT count(*) FROM public.products) AS products, (SELECT count(*) FROM public.product_variants) AS variants, (SELECT sum(stock_quantity) FROM public.product_variants) AS stock, (SELECT count(*) FROM public.stock_adjustments) AS stock_history, (SELECT count(*) FROM public.product_categories) AS categories, (SELECT count(*) FROM public.addons) AS addons, (SELECT count(*) FROM public.membership_plans) AS plans, (SELECT count(*) FROM public.membership_band_terms) AS band_terms, (SELECT count(*) FROM public.session_pass_types) AS pass_types, (SELECT count(*) FROM public.gift_card_types) AS card_types, (SELECT count(*) FROM public.gift_card_presets) AS card_presets, (SELECT count(*) FROM public.service_types) AS service_types, (SELECT count(*) FROM public.service_type_price_tiers) AS tiers, (SELECT count(*) FROM public.service_type_schedule_slots) AS slots, (SELECT count(*) FROM public.session_bands) AS bands, (SELECT count(*) FROM public.band_rules) AS band_rules, (SELECT count(*) FROM public.closed_dates) AS closed_dates, (SELECT count(*) FROM public.sessions) AS sessions, (SELECT made_up_to FROM public.sessions_made_up_to) AS made_up_to, (SELECT count(*) FROM public.postage_settings) + (SELECT count(*) FROM public.email_settings) + (SELECT count(*) FROM public.klaviyo_settings) + (SELECT count(*) FROM public.membership_settings) AS settings, (SELECT count(*) FROM public.audit_log) AS audit_log, (SELECT count(*) FROM public.contact_messages) AS contact;
--     -> 4 | 3 | 12 | 292 | 26 | 3 | 3 | 7 | 6 | 4 | 1 | 5 | 3 | 30 | 129 | 3 | 12 | 0 | 2945 | 2027-03-27 | 4 | 481 | 0
--   * the accounts that stay (customers, then logins), and any customer or login it doesn't know (it would stop):
--         WITH keep AS (SELECT ARRAY['wayne@unclebrotherson.com', 'info@thepaddockwellnessclub.co.uk', 'helendalton81@gmail.com'] AS emails), known AS (SELECT ARRAY['599c1bb2-28ac-4fb3-bc6a-633a7f034241', '4b5721fd-18cc-48a3-8e29-1ab9dc4346cd', '03a95640-c9f8-4b36-9e46-2b75779cb738', '941b8027-9570-4c43-9019-d1a0e90e1594', 'd91c6a17-5078-4311-9c11-1ec559d769e6', '14ddf39c-d2c7-4881-a2f0-2495effddebc', 'f910c4ef-c1ea-47bd-bf9b-e0c8f84704ae', '41b5f50f-ba5c-49bd-bf53-2983e614c58b', '01b90382-a48e-4363-83fa-839aee118833', '8e02d898-422d-4796-95df-a6d2fb57a88b', '370b5c4e-2739-4a9d-a797-e95cc5cbf664', '47ccc121-35a2-4e81-b6ba-a5046d9b03ab', '962fc5fa-d324-45c5-b27f-09c471a05805']::uuid[] AS ids) SELECT (SELECT string_agg(c.email, ', ' ORDER BY c.email) FROM public.customers c, keep WHERE lower(btrim(c.email)) = ANY (keep.emails)) AS customers_kept, (SELECT string_agg(u.email, ', ' ORDER BY u.email) FROM auth.users u, keep WHERE lower(btrim(u.email)) = ANY (keep.emails)) AS logins_kept, (SELECT string_agg(c.id::text, ', ') FROM public.customers c, keep, known WHERE (lower(btrim(c.email)) = ANY (keep.emails)) IS NOT TRUE AND c.id <> ALL (known.ids)) AS unknown_customers, (SELECT string_agg(u.id::text, ', ') FROM auth.users u, keep, known WHERE (lower(btrim(u.email)) = ANY (keep.emails)) IS NOT TRUE AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.auth_user_id = u.id AND lower(btrim(c.email)) = ANY (keep.emails)) AND u.id <> ALL (known.ids)) AS unknown_logins;
--     -> helendalton81@gmail.com, wayne@unclebrotherson.com | helendalton81@gmail.com, wayne@unclebrotherson.com | null | null
--     (info@thepaddockwellnessclub.co.uk had neither a customer nor a login on 19 Dec. If it has one by then, it is kept.)
--   * the events, the promo codes, the Christmas test booking and its order, places taken, and no import:
--         SELECT (SELECT string_agg(name || ' ' || left(id::text, 8) || ' ' || places_booked, ', ' ORDER BY starts_at) FROM public.events) AS events, (SELECT string_agg(code, ', ' ORDER BY code) FROM public.promo_codes) AS promo_codes, (SELECT count(*) FROM public.bookings WHERE id::text LIKE '817881a4%') AS christmas_booking, (SELECT count(*) FROM public.orders WHERE id::text LIKE 'a00c56d1%') AS christmas_order, (SELECT count(*) || ' sessions, ' || sum(total_booked) || ' places' FROM public.sessions WHERE total_booked <> 0) AS taken, (SELECT string_agg(source || CASE WHEN undone_at IS NULL THEN ' NOT UNDONE' ELSE ' undone' END, ', ') FROM public.import_batches) AS imports;
--     -> Aufguss Session with Henry 887f9da6 2, Members Only Event 1a3909de 0 | TESTW54, TPWCSTAFF | 1 | 1 | 16 sessions, 33 places | rehearsal undone
--
-- Checks after (each answers as shown):
--   * the first query above ("what goes"):
--     -> 2 (or 3, with info@), then 0 in every other column
--   * the second query above ("what stays"): the same answer as before it was run. (A product, a price or a session somebody
--     saved in between moves it, and so does the audit log's count.)
--   * the third query above: the same answer as before.
--   * the accounts are clean, the counters match, and the events, the code and the Christmas rows are gone:
--         SELECT (SELECT count(*) FROM public.customers WHERE num_nonnulls(stripe_customer_id, saved_payment_method_id, saved_card_brand, saved_card_last4, saved_card_exp_month, saved_card_exp_year) > 0 OR store_credit_balance <> 0) AS not_clean, (SELECT count(*) FROM public.customers c WHERE c.auth_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.auth_user_id)) AS customers_with_login, (SELECT count(*) FROM auth.users) AS logins, (SELECT count(*) FROM public.sessions WHERE total_booked <> 0) AS sessions_taken, (SELECT count(*) FROM public.events WHERE places_booked <> 0) AS events_taken, (SELECT count(*) FROM public.events WHERE id::text LIKE '887f9da6%' OR id::text LIKE '1a3909de%') AS sample_events, (SELECT string_agg(code, ', ' ORDER BY code) FROM public.promo_codes) AS promo_codes, (SELECT count(*) FROM public.bookings WHERE id::text LIKE '817881a4%') + (SELECT count(*) FROM public.orders WHERE id::text LIKE 'a00c56d1%') AS christmas;
--     -> 0 | 2 | 2 | 0 | 0 | 0 | TPWCSTAFF | 0
--   * 057's second "Check first" query, from its own file: -> null

DO $cleanup$
DECLARE
  -- The three accounts that stay (Wayne, WQ413): the customer and the login, whatever the capitals.
  v_keep CONSTANT text[] := ARRAY['wayne@unclebrotherson.com', 'info@thepaddockwellnessclub.co.uk', 'helendalton81@gmail.com'];
  -- The test customers looked at on 19 Dec (13; no login but the kept ones'). A customer or a login that is neither kept nor
  -- here stops the script: add its id once somebody has looked at who it is.
  v_test_ids CONSTANT uuid[] := ARRAY[
    '599c1bb2-28ac-4fb3-bc6a-633a7f034241', '4b5721fd-18cc-48a3-8e29-1ab9dc4346cd', '03a95640-c9f8-4b36-9e46-2b75779cb738',
    '941b8027-9570-4c43-9019-d1a0e90e1594', 'd91c6a17-5078-4311-9c11-1ec559d769e6', '14ddf39c-d2c7-4881-a2f0-2495effddebc',
    'f910c4ef-c1ea-47bd-bf9b-e0c8f84704ae', '41b5f50f-ba5c-49bd-bf53-2983e614c58b', '01b90382-a48e-4363-83fa-839aee118833',
    '8e02d898-422d-4796-95df-a6d2fb57a88b', '370b5c4e-2739-4a9d-a797-e95cc5cbf664', '47ccc121-35a2-4e81-b6ba-a5046d9b03ab',
    '962fc5fa-d324-45c5-b27f-09c471a05805'];
  -- "Aufguss Session with Henry" and "Members Only Event".
  v_sample_events CONSTANT uuid[] := ARRAY['887f9da6-1d0b-434f-8635-61422681ecf6', '1a3909de-4a38-42bf-b078-1b010d1f93e9'];
  -- Every table of the live schema is in one of these three lists, or the script stops.
  v_goes CONSTANT text[] := ARRAY[
    'account_close_codes', 'addon_order_lines', 'api_idempotency', 'booking_guests', 'bookings', 'customer_memberships',
    'customer_session_passes', 'email_outbox', 'event_attendees', 'event_bookings', 'gift_card_redemptions', 'gift_cards',
    'import_batches', 'import_rows', 'klaviyo_outbox', 'klaviyo_people', 'membership_credit_adjustments',
    'membership_credit_periods', 'membership_payment_date_changes', 'membership_plan_changes', 'order_line_items', 'orders',
    'pending_reader_payments', 'promo_code_redemptions', 'reminder_opt_outs', 'store_credit_transactions', 'stripe_webhook_events'];
  v_part CONSTANT text[] := ARRAY['customers', 'events', 'promo_codes', 'sessions'];
  v_stays CONSTANT text[] := ARRAY[
    'addons', 'audit_log', 'band_rules', 'closed_dates', 'contact_messages', 'email_settings', 'gift_card_presets',
    'gift_card_types', 'klaviyo_settings', 'membership_band_terms', 'membership_plans', 'membership_settings',
    'postage_settings', 'product_categories', 'product_variants', 'products', 'service_type_price_tiers',
    'service_type_schedule_slots', 'service_types', 'session_bands', 'session_pass_types', 'sessions_made_up_to', 'staff',
    'stock_adjustments'];
  -- What is compared before and after: every column of every row that stays, but those this clears or counts again.
  v_prints CONSTANT text := $prints$
    SELECT jsonb_object_agg(x.t, x.print) FROM (
      SELECT 'customers' AS t, count(*) || ' ' || COALESCE(md5(string_agg((to_jsonb(c) - ARRAY['stripe_customer_id', 'saved_payment_method_id', 'saved_card_brand', 'saved_card_last4', 'saved_card_exp_month', 'saved_card_exp_year', 'store_credit_balance', 'updated_at'])::text, ',' ORDER BY c.id)), '') AS print
        FROM public.customers c WHERE lower(btrim(c.email)) = ANY ($1)
      UNION ALL
      SELECT 'events', count(*) || ' ' || COALESCE(md5(string_agg((to_jsonb(e) - ARRAY['places_booked', 'updated_at'])::text, ',' ORDER BY e.id)), '') FROM public.events e WHERE e.id <> ALL ($2)
      UNION ALL
      SELECT 'promo_codes', count(*) || ' ' || COALESCE(md5(string_agg(to_jsonb(p)::text, ',' ORDER BY p.id)), '') FROM public.promo_codes p WHERE p.code <> 'TESTW54'
      UNION ALL
      SELECT 'sessions', count(*) || ' ' || COALESCE(md5(string_agg((to_jsonb(s) - ARRAY['total_booked', 'updated_at'])::text, ',' ORDER BY s.id)), '') FROM public.sessions s
    ) x $prints$;
  v_before jsonb;
  v_after jsonb;
  v_print text;
  v_table text;
  v_found text;
  v_count bigint;
  v_gone bigint := 0;
  v_customers_kept bigint;
  v_logins_kept uuid[];
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- Every table is one it knows.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_found
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> ALL (v_goes || v_part || v_stays);
  IF v_found IS NOT NULL THEN RAISE EXCEPTION 'Nothing changed: a table this script does not know: %', v_found; END IF;

  -- Nobody writes meanwhile (reading goes on), so what is checked below is what is deleted.
  FOREACH v_table IN ARRAY v_goes || v_part LOOP EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', v_table); END LOOP;
  FOREACH v_table IN ARRAY v_stays LOOP EXECUTE format('LOCK TABLE public.%I IN SHARE MODE', v_table); END LOOP;

  -- Never after the import from Wix: there are real customers from then on.
  IF EXISTS (SELECT 1 FROM public.import_batches WHERE undone_at IS NULL OR source <> 'rehearsal')
     OR EXISTS (SELECT 1 FROM public.import_rows)
     OR EXISTS (SELECT 1 FROM public.bookings WHERE wix_booking_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.customer_memberships WHERE wix_order_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.customer_session_passes WHERE wix_order_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Nothing changed: the import from Wix has run. This script must not be run any more.';
  END IF;

  -- Who stays, and nobody else it doesn't know.
  SELECT count(*) INTO v_customers_kept FROM public.customers c WHERE lower(btrim(c.email)) = ANY (v_keep);
  IF v_customers_kept < 2 THEN
    RAISE EXCEPTION 'Nothing changed: % of the kept accounts found, and there were 2 on 19 December.', v_customers_kept;
  END IF;
  SELECT string_agg(c.id::text, ', ') INTO v_found FROM public.customers c
   WHERE (lower(btrim(c.email)) = ANY (v_keep)) IS NOT TRUE AND c.id <> ALL (v_test_ids);
  IF v_found IS NOT NULL THEN RAISE EXCEPTION 'Nothing changed: a customer this script does not know: %', v_found; END IF;
  -- A login is kept by its own address, or as the login of a kept customer.
  SELECT COALESCE(array_agg(u.id), '{}') INTO v_logins_kept FROM auth.users u
   WHERE lower(btrim(u.email)) = ANY (v_keep)
      OR EXISTS (SELECT 1 FROM public.customers c WHERE c.auth_user_id = u.id AND lower(btrim(c.email)) = ANY (v_keep));
  SELECT string_agg(u.id::text, ', ') INTO v_found FROM auth.users u WHERE u.id <> ALL (v_logins_kept) AND u.id <> ALL (v_test_ids);
  IF v_found IS NOT NULL THEN RAISE EXCEPTION 'Nothing changed: a login this script does not know: %', v_found; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.promo_codes WHERE code = 'TPWCSTAFF') THEN
    RAISE EXCEPTION 'Nothing changed: the promo code TPWCSTAFF, which stays, is not there.';
  END IF;

  EXECUTE v_prints INTO v_before USING v_keep, v_sample_events;
  FOREACH v_table IN ARRAY v_stays LOOP
    EXECUTE format('SELECT count(*) || '' '' || COALESCE(md5(string_agg(to_jsonb(t)::text, '','' ORDER BY to_jsonb(t)::text COLLATE "C")), '''') FROM public.%I t', v_table) INTO v_print;
    v_before := v_before || jsonb_build_object(v_table, v_print);
  END LOOP;

  -- The deletes, each table before the ones it points at. Orders, bookings and memberships point round in a ring (an order's
  -- line at its booking, the booking at the membership it used, the membership at the order line that bought it), so that last
  -- pointer, and a pass's, are let go first.
  UPDATE public.customer_memberships SET order_line_item_id = NULL WHERE order_line_item_id IS NOT NULL;
  UPDATE public.customer_session_passes SET order_line_item_id = NULL WHERE order_line_item_id IS NOT NULL;
  FOREACH v_table IN ARRAY ARRAY[
    'account_close_codes', 'reminder_opt_outs', 'klaviyo_people', 'klaviyo_outbox', 'email_outbox', 'api_idempotency',
    'stripe_webhook_events', 'import_rows', 'import_batches', 'pending_reader_payments',
    'gift_card_redemptions', 'store_credit_transactions', 'promo_code_redemptions',
    'membership_payment_date_changes', 'membership_plan_changes', 'membership_credit_adjustments',
    'addon_order_lines', 'booking_guests', 'event_attendees', 'order_line_items', 'orders', 'bookings', 'event_bookings',
    'gift_cards', 'membership_credit_periods', 'customer_memberships', 'customer_session_passes'] LOOP
    EXECUTE format('DELETE FROM public.%I', v_table);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_gone := v_gone + v_count;
  END LOOP;
  DELETE FROM public.events WHERE id = ANY (v_sample_events);
  DELETE FROM public.promo_codes WHERE code = 'TESTW54';
  DELETE FROM public.customers WHERE (lower(btrim(email)) = ANY (v_keep)) IS NOT TRUE;
  DELETE FROM auth.users WHERE id <> ALL (v_logins_kept);

  -- The kept accounts start clean: live Stripe makes them a new customer, and there is no card or credit.
  UPDATE public.customers
     SET stripe_customer_id = NULL, saved_payment_method_id = NULL, saved_card_brand = NULL, saved_card_last4 = NULL,
         saved_card_exp_month = NULL, saved_card_exp_year = NULL, store_credit_balance = 0;
  -- The counters: nothing is booked any more.
  UPDATE public.sessions SET total_booked = 0 WHERE total_booked <> 0;
  UPDATE public.events SET places_booked = 0 WHERE places_booked <> 0;

  -- Checked before it is kept: anything not as it should be undoes all of it.
  FOREACH v_table IN ARRAY v_goes LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', v_table) INTO v_count;
    IF v_count <> 0 THEN RAISE EXCEPTION 'Nothing changed: % rows would be left in %.', v_count, v_table; END IF;
  END LOOP;
  EXECUTE v_prints INTO v_after USING v_keep, v_sample_events;
  FOREACH v_table IN ARRAY v_stays LOOP
    EXECUTE format('SELECT count(*) || '' '' || COALESCE(md5(string_agg(to_jsonb(t)::text, '','' ORDER BY to_jsonb(t)::text COLLATE "C")), '''') FROM public.%I t', v_table) INTO v_print;
    v_after := v_after || jsonb_build_object(v_table, v_print);
  END LOOP;
  SELECT string_agg(b.key, ', ' ORDER BY b.key) INTO v_found FROM jsonb_each_text(v_before) b WHERE b.value IS DISTINCT FROM v_after->>b.key;
  IF v_found IS NOT NULL THEN RAISE EXCEPTION 'Nothing changed: rows that stay would differ in: %', v_found; END IF;
  IF (SELECT count(*) FROM public.customers) <> v_customers_kept
     OR (SELECT count(*) FROM auth.users) <> cardinality(v_logins_kept)
     OR EXISTS (SELECT 1 FROM public.events WHERE id = ANY (v_sample_events) OR places_booked <> 0)
     OR EXISTS (SELECT 1 FROM public.promo_codes WHERE code = 'TESTW54')
     OR EXISTS (SELECT 1 FROM public.sessions WHERE total_booked <> 0) THEN
    RAISE EXCEPTION 'Nothing changed: the customers, logins, events, promo codes or places taken would not be as they should.';
  END IF;

  RAISE NOTICE 'Cleared: % rows from % tables, and the test customers, sample events and TESTW54. Kept: % customers, % logins.',
    v_gone, cardinality(v_goes), v_customers_kept, cardinality(v_logins_kept);
END
$cleanup$;
