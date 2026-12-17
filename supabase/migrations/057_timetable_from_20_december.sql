-- 057: the client's timetable from 20 December (briefs W114, W114b and W114c; the client's answers of 17 Dec 2026, WQ384 to
-- WQ389, and Wayne's WQ396 and WQ398); 17 Dec 2026.
-- NOT APPLIED by W114. The lead applies it, with Wayne's yes, BEFORE Saturday's import from Wix (the import finds its
-- sessions by these times, and prices a booking it can't take from Wix at its session's band). No Worker or staff app change
-- depends on it. It changes rows only: no table, column or function.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * Thursdays: Contrast Therapy and Private 60 min at 07:00, 08:15, 09:30, 10:45, 12:00, 14:45, 16:00, 17:15, 18:30, 19:45.
--   * Fridays: Contrast Therapy and Private 60 min at 09:30, 10:45, 12:00, 13:15, 14:30, 15:45, 17:00, 18:15, 19:30;
--     Private 120 min at 09:30, 12:00, 14:30, 17:00.
--   * The eight special days below have the sessions their weekday's slots made.
-- After:
--   * The weekly slots (what the nightly job makes from): Thursdays also at 13:15 (Contrast Therapy and Private 60 min).
--     Fridays: Contrast Therapy and Private 60 min at 09:00, 10:15, 11:30, 12:45, 14:30, 15:45, 17:00, 18:15, 19:30; Private
--     120 min at 09:00, 11:30, 14:30, 17:00. Every other day's slots are as they were.
--   * The sessions already made, from 20 Dec on, to match: every Thursday and Friday as the new slots, and eight special days
--     that copy Wix exactly that day (their slots aren't changed). There is one sauna, so a private session and a public one
--     never overlap (WQ396): public sessions at Wix's public times, Private 60 min only at Wix's free private times, and no
--     Private 120 min (Wix sells none). What is already booked on Wix those days (privates, the 90-minute sessions, the
--     Winter Solstice and Women's Only specials) comes in through the import, so these lists leave its times out:
--       Sun 20 Dec: public 08:15, 09:30, 10:45, 14:30, 15:45, 17:00, 18:15; private 07:00, 13:15 (Wix: private 12:00 booked);
--       Mon 21 Dec: public 09:30, 10:45, 12:45, 14:00, 18:00, 19:15; private 07:00, 08:15 (Wix: Solstice special 15:45-17:45);
--       Fri 25 Dec: public 08:30, 09:45, 11:00; no private (Wix: private 07:00 and 12:00 booked);
--       Sat 26 Dec: public 11:15, 12:30, 13:45; no private (Wix: private 10:00 and 14:45 booked);
--       Sun 27 Dec: public 08:15, 09:30, 15:45, 17:00, 18:15; private 07:00 (Wix: 90-min public 10:45-12:15, private 12:30,
--                   90-min private 14:00-15:30);
--       Mon 28 Dec: public 09:30, 13:00, 14:15, 15:30, 16:45, 18:00, 19:15; private 07:00, 08:15 (Wix: 90-min private 10:45-12:15);
--       Thu 31 Dec: public 07:00, 08:15, 09:30, 10:45, 12:00, 14:15, 15:30, 16:45; private 13:00, 19:15 (Wix: private 18:00 booked);
--       Fri  1 Jan: public 09:30, 10:45, 12:00, 13:15, 14:30, 15:45, 17:00; private 07:00, 08:15, 18:00, 19:15.
--     "public" is Contrast Therapy, "private" Contrast Therapy - Private 60 min. A Wix private booked at one of the private
--     times before the import joins that Private 60 min session (the import joins a session of its type and start).
--   * A session at a time that goes is deleted ONLY when nothing touches it: no booking of any status, no places counted, not
--     blocked, its band not set by hand, and no payment, order or unsent email that names it. One that is touched is left as it
--     is (the brief's rule) and listed in this migration's audit row. On 17 Dec that was one: Fri 25 Dec 12:00 Contrast Therapy,
--     with the 2 Dec test booking (2 people) and that booking's paid order. Saturday's test-data clean-up, run before this, is
--     to take both out (deleted, so no booking of any status and no order names the session); then it is deleted here like
--     the rest. If it is left, it is a public session at the time of a Wix private booking: the "Check first" below shows it.
--   * A new session is made as the nightly job makes one: open, its type's capacity, its band given by the database's own
--     trigger (so its price is its band's, as any other at that time). None on a closed date, none already started.
--   * The nightly job only ever makes the days after `sessions_made_up_to` (2027-03-25 on 17 Dec), so it never makes the eight
--     days' removed sessions again. One way it would: Block Day then Unblock Day on one of those eight days (the job makes a
--     reopened day from the slots). Don't block those days whole.
--   * W114c (WQ398): Christmas Day and Boxing Day at £25 a person, as Wix charges. A fourth band, Holiday (code `holiday`),
--     £25.00, after Peak in the bands' order, with NO band rules: no weekday or time ever gives it by itself. In every rule but
--     its price it is Peak: its membership terms are copies of Peak's rows, whatever they are (on 17 Dec: All-Access may use a
--     credit; Core may not, and pays 12.5% less), so a Core pass doesn't cover it either (pass_covers_session reads those
--     terms), member prices are Peak's percentage of £25, and the website and the staff app show it by its name, as any band.
--     No private tiers: there is no private session on those days to price (W114b), and nothing requires one per band. The
--     six public sessions of those days (25 Dec 08:30, 09:45, 11:00; 26 Dec 11:15, 12:30, 13:45) get it as set by hand
--     (`band_overridden`), so no re-band and no band-window save gives them back their weekday's band. What the import brings
--     those days keeps Wix's price ("Paid on Wix"); its private one-offs those days get their weekday's band, as any one-off.
--   * One audit row, `timetable.changed` by `migration-057`, with every slot added and removed, every session deleted (its id,
--     type and time), every session made, every one left because something touches it, and the Holiday band with its terms
--     and its six sessions. The Down reads it.
--
-- Locks: the band guard (session_bands, shared) and each day's own lock, as the nightly job, Block Day and a one-off session
-- take them, so none of those runs on these days meanwhile; then the days' sessions, so no booking is made on one while it is
-- deleted. A booking press waiting on one goes ahead after, on the session as it is then. W114c: Peak's membership terms
-- are held (shared) while Holiday's are copied from them, so a pricing-page save of one waits. lock_timeout is 5s: if a long
-- transaction holds one, this stops rather than queueing every order behind it; run it again.
--
-- Check first (read-only). Expect as shown (the timetable as it was on 17 Dec); if not, stop and tell the builder.
--   * the three service types, and Thursday's and Friday's slots, as they were:
--         SELECT string_agg(st.name || ' ' || sl.day_of_week || ' ' || to_char(sl.start_time, 'HH24:MI'), ', ' ORDER BY sl.day_of_week, st.name, sl.start_time) FILTER (WHERE sl.day_of_week IN (4, 5)) AS slots, (SELECT made_up_to >= DATE '2026-12-31' FROM public.sessions_made_up_to) AS made_far_enough, (SELECT count(*) FROM public.closed_dates WHERE closed_on >= DATE '2026-12-20') AS closed FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id;
--     -> Contrast Therapy 4 07:00, Contrast Therapy 4 08:15, Contrast Therapy 4 09:30, Contrast Therapy 4 10:45, Contrast Therapy 4 12:00, Contrast Therapy 4 14:45, Contrast Therapy 4 16:00, Contrast Therapy 4 17:15, Contrast Therapy 4 18:30, Contrast Therapy 4 19:45, Contrast Therapy - Private 120 min 4 07:00, Contrast Therapy - Private 120 min 4 09:30, Contrast Therapy - Private 120 min 4 14:45, Contrast Therapy - Private 120 min 4 17:15, Contrast Therapy - Private 60 min 4 07:00, Contrast Therapy - Private 60 min 4 08:15, Contrast Therapy - Private 60 min 4 09:30, Contrast Therapy - Private 60 min 4 10:45, Contrast Therapy - Private 60 min 4 12:00, Contrast Therapy - Private 60 min 4 14:45, Contrast Therapy - Private 60 min 4 16:00, Contrast Therapy - Private 60 min 4 17:15, Contrast Therapy - Private 60 min 4 18:30, Contrast Therapy - Private 60 min 4 19:45, Contrast Therapy 5 09:30, Contrast Therapy 5 10:45, Contrast Therapy 5 12:00, Contrast Therapy 5 13:15, Contrast Therapy 5 14:30, Contrast Therapy 5 15:45, Contrast Therapy 5 17:00, Contrast Therapy 5 18:15, Contrast Therapy 5 19:30, Contrast Therapy - Private 120 min 5 09:30, Contrast Therapy - Private 120 min 5 12:00, Contrast Therapy - Private 120 min 5 14:30, Contrast Therapy - Private 120 min 5 17:00, Contrast Therapy - Private 60 min 5 09:30, Contrast Therapy - Private 60 min 5 10:45, Contrast Therapy - Private 60 min 5 12:00, Contrast Therapy - Private 60 min 5 13:15, Contrast Therapy - Private 60 min 5 14:30, Contrast Therapy - Private 60 min 5 15:45, Contrast Therapy - Private 60 min 5 17:00, Contrast Therapy - Private 60 min 5 18:15, Contrast Therapy - Private 60 min 5 19:30 | true | 0
--   * the sessions at a time that goes which something touches, so will be left (after Saturday's clean-up expect none; any
--     other: list it for Wayne before applying, with what is on it):
--         SELECT string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI') || ' ' || st.name || ' (' || s.total_booked || ' booked, ' || (SELECT count(*) FROM public.bookings b WHERE b.session_id = s.id) || ' bookings, ' || (SELECT count(*) FROM public.orders o WHERE o.reader_payment IS NOT NULL AND o.reader_payment::text LIKE '%' || s.id::text || '%') || ' orders, ' || (SELECT count(*) FROM public.pending_reader_payments p WHERE p.status = 'pending' AND p.snapshot::text LIKE '%' || s.id::text || '%') + (SELECT count(*) FROM public.email_outbox x WHERE num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) = 0 AND x.details::text LIKE '%' || s.id::text || '%') || ' payments or emails, ' || s.status || ')', '; ' ORDER BY s.start_time, st.name) AS left_as_they_are FROM public.sessions s JOIN public.service_types st ON st.id = s.service_type_id WHERE s.start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND (s.start_time AT TIME ZONE 'UTC')::date >= DATE '2026-12-20' AND ((extract(dow FROM s.start_time AT TIME ZONE 'UTC') = 5 AND to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') IN ('09:30', '10:45', '12:00', '13:15')) OR (s.start_time AT TIME ZONE 'UTC')::date IN (DATE '2026-12-20', DATE '2026-12-21', DATE '2026-12-25', DATE '2026-12-26', DATE '2026-12-27', DATE '2026-12-28', DATE '2026-12-31', DATE '2027-01-01')) AND (s.total_booked <> 0 OR s.status <> 'open' OR s.band_overridden OR EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id) OR EXISTS (SELECT 1 FROM public.pending_reader_payments p WHERE p.status = 'pending' AND p.snapshot::text LIKE '%' || s.id::text || '%') OR EXISTS (SELECT 1 FROM public.orders o WHERE o.reader_payment IS NOT NULL AND o.reader_payment::text LIKE '%' || s.id::text || '%') OR EXISTS (SELECT 1 FROM public.email_outbox x WHERE num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) = 0 AND x.details::text LIKE '%' || s.id::text || '%'));
--     -> null
--     (On 17 Dec, before the clean-up, it was: Fri 25 Dec 12:00 Contrast Therapy (2 booked, 1 bookings, 1 orders, 0 payments
--     or emails, open): the 2 Dec test booking (817881a4) and its paid order (a00c56d1), whose reader payment names the
--     session. The clean-up has to take out BOTH: 057 leaves a session that a booking of any status, or an order, names. If it
--     still shows, 057 would keep that public 12:00 beside Wix's private 12:00: stop, and clean it up first.
--     This lists every session on the eight days that is touched, at a time that stays or goes; on 17 Dec there were none
--     but that one.)
--   * W114c: the bands as they were, no Holiday band yet, and Peak's membership terms (what Holiday's are copied from):
--         SELECT string_agg(b.code || ' ' || b.price || ' ' || b.active, ', ' ORDER BY b.sort_order, b.code) AS bands, (SELECT string_agg(t.membership_level || ' ' || t.credit_eligible || ' ' || t.discount_percent, ', ' ORDER BY t.membership_level) FROM public.membership_band_terms t JOIN public.session_bands p ON p.id = t.band_id WHERE p.code = 'peak') AS peak_terms FROM public.session_bands b;
--     -> off_peak 15.00 true, core 17.50 true, peak 20.00 true | all_access true 0.00, core false 12.50
--     (Peak's terms may differ if the client has changed them: Holiday copies them as they are. Any band other than these
--     three, or a Holiday already there: stop, and tell the builder.)
--
-- Checks after applying (each answers as shown):
--   * Thursday's and Friday's slots:
--         SELECT string_agg(st.name || ' ' || sl.day_of_week || ' ' || to_char(sl.start_time, 'HH24:MI'), ', ' ORDER BY sl.day_of_week, st.name, sl.start_time) AS slots FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE sl.day_of_week IN (4, 5) AND st.name <> 'Contrast Therapy - Private 60 min';
--     -> Contrast Therapy 4 07:00, Contrast Therapy 4 08:15, Contrast Therapy 4 09:30, Contrast Therapy 4 10:45, Contrast Therapy 4 12:00, Contrast Therapy 4 13:15, Contrast Therapy 4 14:45, Contrast Therapy 4 16:00, Contrast Therapy 4 17:15, Contrast Therapy 4 18:30, Contrast Therapy 4 19:45, Contrast Therapy - Private 120 min 4 07:00, Contrast Therapy - Private 120 min 4 09:30, Contrast Therapy - Private 120 min 4 14:45, Contrast Therapy - Private 120 min 4 17:15, Contrast Therapy 5 09:00, Contrast Therapy 5 10:15, Contrast Therapy 5 11:30, Contrast Therapy 5 12:45, Contrast Therapy 5 14:30, Contrast Therapy 5 15:45, Contrast Therapy 5 17:00, Contrast Therapy 5 18:15, Contrast Therapy 5 19:30, Contrast Therapy - Private 120 min 5 09:00, Contrast Therapy - Private 120 min 5 11:30, Contrast Therapy - Private 120 min 5 14:30, Contrast Therapy - Private 120 min 5 17:00
--   * Private 60 min has the same slots as Contrast Therapy, every day of the week:
--         SELECT count(*) AS differences FROM ((SELECT day_of_week, start_time FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE st.name = 'Contrast Therapy' EXCEPT SELECT day_of_week, start_time FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE st.name = 'Contrast Therapy - Private 60 min') UNION ALL (SELECT day_of_week, start_time FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE st.name = 'Contrast Therapy - Private 60 min' EXCEPT SELECT day_of_week, start_time FROM public.service_type_schedule_slots sl JOIN public.service_types st ON st.id = sl.service_type_id WHERE st.name = 'Contrast Therapy')) d;
--     -> 0
--   * every session from 20 Dec on, but on the eight days, is at a time its weekday's slots have (run it before the import:
--     its one-off sessions are at other times):
--         SELECT string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI') || ' ' || st.name, '; ') AS out_of_place FROM public.sessions s JOIN public.service_types st ON st.id = s.service_type_id WHERE s.start_time > ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC') AND (s.start_time AT TIME ZONE 'UTC')::date >= DATE '2026-12-20' AND (s.start_time AT TIME ZONE 'UTC')::date NOT IN (DATE '2026-12-20', DATE '2026-12-21', DATE '2026-12-25', DATE '2026-12-26', DATE '2026-12-27', DATE '2026-12-28', DATE '2026-12-31', DATE '2027-01-01') AND NOT EXISTS (SELECT 1 FROM public.service_type_schedule_slots sl WHERE sl.service_type_id = s.service_type_id AND sl.day_of_week = extract(dow FROM s.start_time AT TIME ZONE 'UTC') AND sl.start_time = (s.start_time AT TIME ZONE 'UTC')::time);
--     -> null
--   * the eight days, each as listed above (Contrast Therapy's times / Private 60 min's / Private 120 min's, "-" for none):
--         SELECT string_agg(day || ': ' || times, ' | ' ORDER BY day) FROM (SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COALESCE(string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI'), ' ' ORDER BY s.start_time) FILTER (WHERE st.name = 'Contrast Therapy'), '-') || ' / ' || COALESCE(string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI'), ' ' ORDER BY s.start_time) FILTER (WHERE st.name = 'Contrast Therapy - Private 60 min'), '-') || ' / ' || COALESCE(string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI'), ' ' ORDER BY s.start_time) FILTER (WHERE st.name = 'Contrast Therapy - Private 120 min'), '-') AS times FROM public.sessions s JOIN public.service_types st ON st.id = s.service_type_id WHERE (s.start_time AT TIME ZONE 'UTC')::date IN (DATE '2026-12-20', DATE '2026-12-21', DATE '2026-12-25', DATE '2026-12-26', DATE '2026-12-27', DATE '2026-12-28', DATE '2026-12-31', DATE '2027-01-01') GROUP BY 1) d;
--     -> 2026-12-20: 08:15 09:30 10:45 14:30 15:45 17:00 18:15 / 07:00 13:15 / - | 2026-12-21: 09:30 10:45 12:45 14:00 18:00 19:15 / 07:00 08:15 / - | 2026-12-25: 08:30 09:45 11:00 / - / - | 2026-12-26: 11:15 12:30 13:45 / - / - | 2026-12-27: 08:15 09:30 15:45 17:00 18:15 / 07:00 / - | 2026-12-28: 09:30 13:00 14:15 15:30 16:45 18:00 19:15 / 07:00 08:15 / - | 2026-12-31: 07:00 08:15 09:30 10:45 12:00 14:15 15:30 16:45 / 13:00 19:15 / - | 2027-01-01: 09:30 10:45 12:00 13:15 14:30 15:45 17:00 / 07:00 08:15 18:00 19:15 / -
--     (If the import has run already, its one-off sessions are in this too.)
--   * on the eight days no two open sessions overlap, of any type (one sauna). Run it again after the import, which adds its
--     bookings' one-off sessions: still null.
--         SELECT string_agg(to_char(a.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' ' || sa.name || ' with ' || to_char(b.start_time AT TIME ZONE 'UTC', 'HH24:MI') || ' ' || sb.name, '; ' ORDER BY a.start_time, b.start_time) AS overlaps FROM public.sessions a JOIN public.service_types sa ON sa.id = a.service_type_id JOIN public.sessions b ON b.id <> a.id AND (b.start_time, b.id) > (a.start_time, a.id) AND b.start_time < a.end_time AND b.end_time > a.start_time AND b.status = 'open' JOIN public.service_types sb ON sb.id = b.service_type_id WHERE a.status = 'open' AND (a.start_time AT TIME ZONE 'UTC')::date IN (DATE '2026-12-20', DATE '2026-12-21', DATE '2026-12-25', DATE '2026-12-26', DATE '2026-12-27', DATE '2026-12-28', DATE '2026-12-31', DATE '2027-01-01');
--     -> null
--   * W114c: the Holiday band (£25, no rules), its terms as Peak's (none unlike them), its six sessions, set by hand:
--         SELECT b.name || ' ' || b.price || ' ' || b.active || ' ' || (b.sort_order > (SELECT p.sort_order FROM public.session_bands p WHERE p.code = 'peak')) AS holiday, (SELECT count(*) FROM public.band_rules r WHERE r.band_id = b.id) AS rules, (SELECT string_agg(t.membership_level || ' ' || t.credit_eligible || ' ' || t.discount_percent, ', ' ORDER BY t.membership_level) FROM public.membership_band_terms t WHERE t.band_id = b.id) AS terms, (SELECT count(*) FROM ((SELECT t.membership_level, t.credit_eligible, t.discount_percent FROM public.membership_band_terms t WHERE t.band_id = b.id EXCEPT SELECT t.membership_level, t.credit_eligible, t.discount_percent FROM public.membership_band_terms t JOIN public.session_bands p ON p.id = t.band_id WHERE p.code = 'peak') UNION ALL (SELECT t.membership_level, t.credit_eligible, t.discount_percent FROM public.membership_band_terms t JOIN public.session_bands p ON p.id = t.band_id WHERE p.code = 'peak' EXCEPT SELECT t.membership_level, t.credit_eligible, t.discount_percent FROM public.membership_band_terms t WHERE t.band_id = b.id)) d) AS unlike_peak, (SELECT string_agg(to_char(s.start_time AT TIME ZONE 'UTC', 'DD Mon HH24:MI') || ' ' || st.name || CASE WHEN s.band_overridden THEN '' ELSE ' (not set by hand)' END, ', ' ORDER BY s.start_time) FROM public.sessions s JOIN public.service_types st ON st.id = s.service_type_id WHERE s.band_id = b.id) AS sessions FROM public.session_bands b WHERE b.code = 'holiday';
--     -> Holiday 25.00 true true | 0 | all_access true 0.00, core false 12.50 | 0 | 25 Dec 08:30 Contrast Therapy, 25 Dec 09:45 Contrast Therapy, 25 Dec 11:00 Contrast Therapy, 26 Dec 11:15 Contrast Therapy, 26 Dec 12:30 Contrast Therapy, 26 Dec 13:45 Contrast Therapy
--   * what the audit row says it did (figures for live on 17 Dec at 22:45, with the clean-up's booking and order taken out; a session
--     made or deleted since moves them a little):
--         SELECT jsonb_array_length(details->'slotsAdded') AS slots_added, jsonb_array_length(details->'slotsRemoved') AS slots_removed, jsonb_array_length(details->'deleted') AS deleted, jsonb_array_length(details->'made') AS made, details->'left' AS left_ FROM public.audit_log WHERE action = 'timetable.changed' AND actor_id = 'migration-057';
--     -> 12 | 10 | 259 | 168 | []
--     (Without the clean-up it would be 258 deleted and that one session left: [{"id": "8139835a-1b00-4975-beb4-d033b815f449",
--     "why": "bookings", "start": "2026-12-25T12:00", "serviceTypeId": "c31f1771-aed9-425b-a1d4-826e194a6202"}].
--     Of the 259, 149 are on the eight days, and 32 of the 168 made. Made up to 25 Mar 2027: each night the job makes one more
--     day, and a Thursday or a Friday made before this is applied adds 2, or 10 and 10, to the figures.)
--   * a Friday and a Thursday on the website (the lead, after): GET /api/v1/shop/sessions?date=2027-01-08 and ?date=2027-01-07
--     show the new times, at the same band and price as a session at that time had before (09:00 to 15:45 Core, £17.50 a
--     place; 17:00 on Peak, £20; Thursday 13:15 Off-Peak, £15).
--   * Christmas on the website (the lead, after): ?date=2026-12-25 and ?date=2026-12-26 show each public session with the
--     band "Holiday" at £25.00 a place; ?date=2026-12-24 and ?date=2026-12-27 as before (24 Dec Off-Peak £15 to 17:00, then
--     Core £17.50; 27 Dec Peak £20).

SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
  v_public CONSTANT uuid := 'c31f1771-aed9-425b-a1d4-826e194a6202';
  v_private60 CONSTANT uuid := 'c2766646-7e04-480e-82fc-0fd08cb15f4a';
  v_private120 CONSTANT uuid := 'a551aabb-b5bb-4957-a8bc-802f51c16b43';
  -- The eight days that copy Wix exactly (W114b).
  v_special CONSTANT date[] := ARRAY[DATE '2026-12-20', DATE '2026-12-21', DATE '2026-12-25', DATE '2026-12-26', DATE '2026-12-27', DATE '2026-12-28', DATE '2026-12-31', DATE '2027-01-01'];
  -- The wall clock, as sessions store their times: London's, labelled UTC.
  v_now CONSTANT timestamptz := ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC');
  v_to date;
  v_added jsonb;
  v_removed jsonb;
  v_deleted jsonb;
  v_made jsonb;
  v_left jsonb;
  v_count int;
  -- W114c: Christmas Day and Boxing Day, the Holiday band's two days.
  v_holiday_days CONSTANT date[] := ARRAY[DATE '2026-12-25', DATE '2026-12-26'];
  v_peak uuid;
  v_holiday uuid;
  v_holiday_terms jsonb;
  v_holiday_sessions jsonb;
BEGIN
  IF (SELECT count(*) FROM public.service_types WHERE (id, name, duration, booking_type) IN (
        (v_public, 'Contrast Therapy', 60, 'public'), (v_private60, 'Contrast Therapy - Private 60 min', 60, 'private'),
        (v_private120, 'Contrast Therapy - Private 120 min', 120, 'private'))) <> 3 THEN
    RAISE EXCEPTION 'Migration 057 stopped: the three service types are not the ones it was written for. Nothing was changed.';
  END IF;
  SELECT made_up_to INTO v_to FROM public.sessions_made_up_to WHERE id;
  IF v_to IS NULL OR v_to < DATE '2026-12-31' THEN
    RAISE EXCEPTION 'Migration 057 stopped: sessions are made up to %, not past 31 December. Nothing was changed.', v_to;
  END IF;
  SELECT id INTO v_peak FROM public.session_bands WHERE code = 'peak' AND active;
  IF v_peak IS NULL OR EXISTS (SELECT 1 FROM public.session_bands WHERE code = 'holiday') THEN
    RAISE EXCEPTION 'Migration 057 stopped: there is no Peak band to copy, or a Holiday band is there already. Nothing was changed.';
  END IF;

  -- The nightly job's guards (migration 032), in its order: the band guard, then each day's lock in date order.
  PERFORM 1 FROM public.session_bands ORDER BY id FOR SHARE;
  CREATE TEMP TABLE w114_days ON COMMIT DROP AS
    SELECT g.day::date AS day, extract(dow FROM g.day)::smallint AS dow, g.day::date = ANY (v_special) AS one_day
      FROM generate_series(DATE '2026-12-20', v_to, interval '1 day') AS g(day)
     WHERE extract(dow FROM g.day) IN (4, 5) OR g.day::date = ANY (v_special);
  PERFORM pg_advisory_xact_lock(hashtextextended('session_day:' || to_char(d.day, 'YYYY-MM-DD'), 0)) FROM (SELECT day FROM w114_days ORDER BY day) d;

  -- 1. The weekly slots.
  CREATE TEMP TABLE w114_slots ON COMMIT DROP AS
    SELECT t.service_type_id, t.dow::smallint AS dow, t.at::time AS at
      FROM (SELECT v_public AS service_type_id, 4 AS dow, unnest(ARRAY['07:00', '08:15', '09:30', '10:45', '12:00', '13:15', '14:45', '16:00', '17:15', '18:30', '19:45']) AS at
            UNION ALL SELECT v_private60, 4, unnest(ARRAY['07:00', '08:15', '09:30', '10:45', '12:00', '13:15', '14:45', '16:00', '17:15', '18:30', '19:45'])
            UNION ALL SELECT v_private120, 4, unnest(ARRAY['07:00', '09:30', '14:45', '17:15'])
            UNION ALL SELECT v_public, 5, unnest(ARRAY['09:00', '10:15', '11:30', '12:45', '14:30', '15:45', '17:00', '18:15', '19:30'])
            UNION ALL SELECT v_private60, 5, unnest(ARRAY['09:00', '10:15', '11:30', '12:45', '14:30', '15:45', '17:00', '18:15', '19:30'])
            UNION ALL SELECT v_private120, 5, unnest(ARRAY['09:00', '11:30', '14:30', '17:00'])) t;
  -- What Thursday and Friday had, for the sessions made from them.
  CREATE TEMP TABLE w114_old_slots ON COMMIT DROP AS
    SELECT service_type_id, day_of_week AS dow, start_time AS at FROM public.service_type_schedule_slots WHERE day_of_week IN (4, 5);
  WITH gone AS (
    DELETE FROM public.service_type_schedule_slots sl
     WHERE sl.day_of_week IN (4, 5) AND NOT EXISTS (SELECT 1 FROM w114_slots w WHERE w.service_type_id = sl.service_type_id AND w.dow = sl.day_of_week AND w.at = sl.start_time)
    RETURNING sl.id, sl.service_type_id, sl.day_of_week, sl.start_time
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'serviceTypeId', service_type_id, 'dayOfWeek', day_of_week, 'startTime', to_char(start_time, 'HH24:MI')) ORDER BY day_of_week, service_type_id, start_time), '[]') INTO v_removed FROM gone;
  WITH made AS (
    INSERT INTO public.service_type_schedule_slots (service_type_id, day_of_week, start_time)
    SELECT w.service_type_id, w.dow, w.at FROM w114_slots w ORDER BY w.dow, w.service_type_id, w.at
    ON CONFLICT (service_type_id, day_of_week, start_time) DO NOTHING
    RETURNING id, service_type_id, day_of_week, start_time
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'serviceTypeId', service_type_id, 'dayOfWeek', day_of_week, 'startTime', to_char(start_time, 'HH24:MI')) ORDER BY day_of_week, service_type_id, start_time), '[]') INTO v_added FROM made;

  -- 2. The times each day should have: the eight days Wix's (public, then Private 60 min; never Private 120 min); every
  --    other Thursday and Friday the new slots.
  CREATE TEMP TABLE w114_wanted ON COMMIT DROP AS
    SELECT d.day, w.service_type_id, w.at FROM w114_days d JOIN w114_slots w ON w.dow = d.dow WHERE NOT d.one_day
    UNION ALL
    SELECT t.day, t.service_type_id, unnest(t.times)::time
      FROM (VALUES (DATE '2026-12-20', v_public, ARRAY['08:15', '09:30', '10:45', '14:30', '15:45', '17:00', '18:15']),
                   (DATE '2026-12-20', v_private60, ARRAY['07:00', '13:15']),
                   (DATE '2026-12-21', v_public, ARRAY['09:30', '10:45', '12:45', '14:00', '18:00', '19:15']),
                   (DATE '2026-12-21', v_private60, ARRAY['07:00', '08:15']),
                   (DATE '2026-12-25', v_public, ARRAY['08:30', '09:45', '11:00']),
                   (DATE '2026-12-26', v_public, ARRAY['11:15', '12:30', '13:45']),
                   (DATE '2026-12-27', v_public, ARRAY['08:15', '09:30', '15:45', '17:00', '18:15']),
                   (DATE '2026-12-27', v_private60, ARRAY['07:00']),
                   (DATE '2026-12-28', v_public, ARRAY['09:30', '13:00', '14:15', '15:30', '16:45', '18:00', '19:15']),
                   (DATE '2026-12-28', v_private60, ARRAY['07:00', '08:15']),
                   (DATE '2026-12-31', v_public, ARRAY['07:00', '08:15', '09:30', '10:45', '12:00', '14:15', '15:30', '16:45']),
                   (DATE '2026-12-31', v_private60, ARRAY['13:00', '19:15']),
                   (DATE '2027-01-01', v_public, ARRAY['09:30', '10:45', '12:00', '13:15', '14:30', '15:45', '17:00']),
                   (DATE '2027-01-01', v_private60, ARRAY['07:00', '08:15', '18:00', '19:15'])) t(day, service_type_id, times);
  IF (SELECT count(DISTINCT day) FROM w114_wanted WHERE day = ANY (v_special)) <> 8 THEN
    RAISE EXCEPTION 'Migration 057 stopped: the eight days'' times are not all there. Nothing was changed.';
  END IF;

  -- 3. The days' sessions still to come, locked: no booking is made on one from here to the end of this transaction.
  PERFORM 1 FROM public.sessions s JOIN w114_days d ON d.day = (s.start_time AT TIME ZONE 'UTC')::date WHERE s.start_time > v_now ORDER BY s.id FOR UPDATE OF s;

  -- The sessions at a time that goes: on the eight days, any of the three types' at a time not wanted; on another Thursday or
  -- Friday, one its old slots made at a time the new ones don't have (never a one-off staff made). `touched`: why it stays.
  CREATE TEMP TABLE w114_going ON COMMIT DROP AS
    SELECT s.id, s.service_type_id, to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS start,
           CASE WHEN EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id) THEN 'bookings'
                WHEN s.total_booked <> 0 THEN 'places counted'
                WHEN s.status <> 'open' THEN 'blocked'
                WHEN s.band_overridden THEN 'band set by hand'
                WHEN EXISTS (SELECT 1 FROM public.pending_reader_payments p WHERE p.status = 'pending' AND p.snapshot::text LIKE '%' || s.id::text || '%') THEN 'a payment'
                WHEN EXISTS (SELECT 1 FROM public.orders o WHERE o.reader_payment IS NOT NULL AND o.reader_payment::text LIKE '%' || s.id::text || '%') THEN 'an order'
                WHEN EXISTS (SELECT 1 FROM public.email_outbox x WHERE num_nonnulls(x.sent_at, x.skipped_reason, x.given_up_at) = 0 AND x.details::text LIKE '%' || s.id::text || '%') THEN 'an email'
           END AS touched
      FROM public.sessions s
      JOIN w114_days d ON d.day = (s.start_time AT TIME ZONE 'UTC')::date
     WHERE s.start_time > v_now AND s.service_type_id IN (v_public, v_private60, v_private120)
       AND NOT EXISTS (SELECT 1 FROM w114_wanted w WHERE w.day = d.day AND w.service_type_id = s.service_type_id AND w.at = (s.start_time AT TIME ZONE 'UTC')::time)
       AND (d.one_day OR EXISTS (SELECT 1 FROM w114_old_slots o WHERE o.service_type_id = s.service_type_id AND o.dow = d.dow AND o.at = (s.start_time AT TIME ZONE 'UTC')::time));

  -- 4. Deleted, the untouched ones (asked again as it is deleted: a booking takes the session with it).
  WITH gone AS (
    DELETE FROM public.sessions s USING w114_going g
     WHERE s.id = g.id AND g.touched IS NULL AND s.total_booked = 0 AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id)
    RETURNING s.id, g.service_type_id, g.start
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'serviceTypeId', service_type_id, 'start', start) ORDER BY start, service_type_id), '[]') INTO v_deleted FROM gone;
  SELECT count(*) INTO v_count FROM w114_going WHERE touched IS NULL;
  IF jsonb_array_length(v_deleted) <> v_count THEN
    RAISE EXCEPTION 'Migration 057 stopped: % sessions deleted, not %. Nothing was changed.', jsonb_array_length(v_deleted), v_count;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'serviceTypeId', service_type_id, 'start', start, 'why', touched) ORDER BY start, service_type_id), '[]') INTO v_left FROM w114_going WHERE touched IS NOT NULL;

  -- 5. Made, the times wanted that have no session, as the nightly job makes one. Not on a closed date, nor one started.
  WITH made AS (
    INSERT INTO public.sessions (service_type_id, start_time, end_time, type, capacity, status)
    SELECT st.id, (w.day + w.at), (w.day + w.at) + (st.duration || ' minutes')::interval, st.booking_type, st.capacity, 'open'
      FROM w114_wanted w JOIN public.service_types st ON st.id = w.service_type_id
     WHERE st.active AND (w.day + w.at) AT TIME ZONE 'UTC' > v_now AND NOT EXISTS (SELECT 1 FROM public.closed_dates c WHERE c.closed_on = w.day)
     ORDER BY w.day, w.at, st.id
    ON CONFLICT (service_type_id, start_time) DO NOTHING
    RETURNING id, service_type_id, start_time
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'serviceTypeId', service_type_id, 'start', to_char(start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')) ORDER BY start_time, service_type_id), '[]') INTO v_made FROM made;

  -- 6. W114c (WQ398): the Holiday band, £25, after Peak in the bands' order and with no band rules, so nothing but this
  --    gives it. Its membership terms are Peak's rows copied as they are (held while they are read), so in every rule but
  --    its price it is Peak. No private tiers: no private session is made on its two days.
  INSERT INTO public.session_bands (code, name, price, sort_order, active)
  SELECT 'holiday', 'Holiday', 25.00, max(sort_order) + 1, true FROM public.session_bands
  RETURNING id INTO v_holiday;
  PERFORM 1 FROM public.membership_band_terms WHERE band_id = v_peak ORDER BY id FOR SHARE;
  WITH copied AS (
    INSERT INTO public.membership_band_terms (membership_level, band_id, credit_eligible, discount_percent)
    SELECT t.membership_level, v_holiday, t.credit_eligible, t.discount_percent FROM public.membership_band_terms t WHERE t.band_id = v_peak ORDER BY t.membership_level
    RETURNING id, membership_level, credit_eligible, discount_percent
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'level', membership_level, 'creditEligible', credit_eligible, 'discountPercent', discount_percent) ORDER BY membership_level), '[]') INTO v_holiday_terms FROM copied;
  --    The six public sessions of Christmas Day and Boxing Day (the days' public times above, made here or there already),
  --    on it as set by hand: the trigger, a re-band and a band-window save leave a session set by hand alone.
  WITH holiday AS (
    UPDATE public.sessions s SET band_id = v_holiday, band_overridden = true, updated_at = now()
      FROM w114_wanted w
     WHERE w.day = ANY (v_holiday_days) AND w.service_type_id = v_public AND s.service_type_id = v_public AND s.start_time = (w.day + w.at) AT TIME ZONE 'UTC'
    RETURNING s.id, s.start_time
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'start', to_char(start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')) ORDER BY start_time), '[]') INTO v_holiday_sessions FROM holiday;
  IF jsonb_array_length(v_holiday_sessions) <> 6 THEN
    RAISE EXCEPTION 'Migration 057 stopped: % sessions on Christmas Day and Boxing Day to put on the Holiday band, not 6. Nothing was changed.', jsonb_array_length(v_holiday_sessions);
  END IF;

  INSERT INTO public.audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
  VALUES ('system', 'migration-057', 'timetable.changed', 'timetable', '057', 'migration-057',
          jsonb_build_object('brief', 'W114c', 'slotsAdded', v_added, 'slotsRemoved', v_removed, 'deleted', v_deleted, 'made', v_made, 'left', v_left,
                             'holidayBand', jsonb_build_object('id', v_holiday, 'code', 'holiday', 'price', '25.00', 'copiedFrom', v_peak, 'terms', v_holiday_terms), 'holiday', v_holiday_sessions));
  RAISE NOTICE 'Migration 057: % slots added, % removed; % sessions deleted, % made, % left as they are; % on the Holiday band.', jsonb_array_length(v_added), jsonb_array_length(v_removed), jsonb_array_length(v_deleted), jsonb_array_length(v_made), jsonb_array_length(v_left), jsonb_array_length(v_holiday_sessions);
END
$migration$;

-- Down (only before the import from Wix has run, or after its undo: its bookings and one-off sessions are on these times).
-- RUN IT AS ONE TRANSACTION. It puts the slots back, deletes the sessions 057 made that nothing touches, and makes again the
-- sessions 057 deleted (with new ids), from 057's audit row. A session 057 made that has a booking now stays, and is listed.
-- W114c: then the Holiday band goes, with every row on it (its terms, and any band rule or private tier staff gave it since),
-- once its sessions are gone or given back their weekday's band. It stops, with nothing changed, while a booking names the
-- Holiday band (one sold on Christmas Day or Boxing Day): that booking's record isn't rewritten.
--   SET LOCAL lock_timeout = '5s';
--   DO $down$
--   DECLARE v_row jsonb; v_left jsonb; v_holiday uuid; v_now CONSTANT timestamptz := ((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC');
--   BEGIN
--     SELECT details INTO v_row FROM public.audit_log WHERE action = 'timetable.changed' AND actor_id = 'migration-057' ORDER BY at DESC LIMIT 1;
--     IF v_row IS NULL THEN RAISE EXCEPTION 'No audit row of migration 057: nothing to take back.'; END IF;
--     v_holiday := (v_row->'holidayBand'->>'id')::uuid;
--     PERFORM 1 FROM public.session_bands WHERE id IS DISTINCT FROM v_holiday ORDER BY id FOR SHARE;
--     PERFORM 1 FROM public.session_bands WHERE id = v_holiday FOR UPDATE;
--     IF EXISTS (SELECT 1 FROM public.bookings b WHERE b.band_id = v_holiday) THEN
--       RAISE EXCEPTION 'Migration 057''s Down stopped: a booking is on the Holiday band (%). Nothing was changed.', (SELECT string_agg(b.id::text, ', ') FROM public.bookings b WHERE b.band_id = v_holiday);
--     END IF;
--     PERFORM 1 FROM public.sessions s WHERE s.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_row->'made') x) ORDER BY s.id FOR UPDATE;
--     DELETE FROM public.service_type_schedule_slots sl USING jsonb_array_elements(v_row->'slotsAdded') x WHERE sl.id = (x->>'id')::uuid;
--     INSERT INTO public.service_type_schedule_slots (service_type_id, day_of_week, start_time)
--     SELECT (x->>'serviceTypeId')::uuid, (x->>'dayOfWeek')::smallint, (x->>'startTime')::time FROM jsonb_array_elements(v_row->'slotsRemoved') x
--     ON CONFLICT (service_type_id, day_of_week, start_time) DO NOTHING;
--     SELECT COALESCE(jsonb_agg(x), '[]') INTO v_left FROM jsonb_array_elements(v_row->'made') x JOIN public.sessions s ON s.id = (x->>'id')::uuid
--      WHERE s.total_booked <> 0 OR s.status <> 'open' OR EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id);
--     DELETE FROM public.sessions s USING jsonb_array_elements(v_row->'made') x
--      WHERE s.id = (x->>'id')::uuid AND s.total_booked = 0 AND s.status = 'open' AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.session_id = s.id);
--     INSERT INTO public.sessions (service_type_id, start_time, end_time, type, capacity, status)
--     SELECT st.id, (x->>'start')::timestamp AT TIME ZONE 'UTC', ((x->>'start')::timestamp AT TIME ZONE 'UTC') + (st.duration || ' minutes')::interval, st.booking_type, st.capacity, 'open'
--       FROM jsonb_array_elements(v_row->'deleted') x JOIN public.service_types st ON st.id = (x->>'serviceTypeId')::uuid
--      WHERE ((x->>'start')::timestamp AT TIME ZONE 'UTC') > v_now
--     ON CONFLICT (service_type_id, start_time) DO NOTHING;
--     PERFORM 1 FROM public.sessions s WHERE s.band_id = v_holiday ORDER BY s.id FOR UPDATE;
--     UPDATE public.sessions s SET band_id = public.band_for_session_start(s.start_time), band_overridden = false, updated_at = now() WHERE s.band_id = v_holiday;
--     DELETE FROM public.band_rules WHERE band_id = v_holiday;
--     DELETE FROM public.service_type_price_tiers WHERE band_id = v_holiday;
--     DELETE FROM public.membership_band_terms WHERE band_id = v_holiday;
--     DELETE FROM public.session_bands WHERE id = v_holiday;
--     INSERT INTO public.audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
--     VALUES ('system', 'migration-057-down', 'timetable.changed', 'timetable', '057', 'migration-057-down', jsonb_build_object('brief', 'W114c', 'undone', true, 'madeAndKept', v_left, 'holidayBandRemoved', v_holiday));
--     RAISE NOTICE 'Migration 057 taken back, and the Holiday band removed. Sessions 057 made that are booked now, and stay: %', v_left;
--   END
--   $down$;
