-- 041: each event's own switch for the Sauna & Cold Plunge Disclaimer (brief W90d4 item 1; WQ178, 2 Dec 2026).
-- NOT APPLIED by W90d4. The lead applies it, with Wayne's yes, BEFORE the W90d4 Worker is pushed: from then on the
-- Worker reads events.needs_disclaimer wherever it asks whether an event place's standard waiver is outstanding, and
-- writes it from Sanity's event (the webhook), so without the column every one of those reads and every event publish
-- fails. The Worker live today (W90d3, 8456135) neither reads nor writes it, so 041 can go on at any time before.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * every event asks every attendee for the Sauna & Cold Plunge Disclaimer (the standard waiver: the Health & Safety
--     info page), and for the event's own waiver as well when it has one (events.has_extra_waiver).
-- After:
--   * events.needs_disclaimer says whether this event asks for the disclaimer. True for every event to begin with and
--     for every new one, so nothing changes until staff turn the switch off on an event in Sanity ("Needs the Sauna &
--     Cold Plunge Disclaimer") and publish it: the Worker's Sanity webhook then writes false, as it writes
--     has_extra_waiver. Off, the event's places are asked only for the event's own waiver, if it has one: at the
--     website's checkout, on a guest's emailed link (no email at all when the event asks for neither), and at the
--     desk. A waiver already signed is left as it is.
--     Example: a talk in the garden room, the switch off and no waiver of its own: no waiver tick for it at checkout,
--     no waiver email to its guests, and its attendee list shows no waiver outstanding.
--
-- What changes, exactly: one column (boolean, never empty, true by default) and its comment. No row is written: every
-- existing event reads true (ADD COLUMN with a constant default changes only the catalogue).
--
-- Locks: events for a moment. lock_timeout is 5s: if a long transaction holds events, it stops rather than queueing
-- every event sale behind it; run it again.
--
-- Check first (read-only). Expect 0; if not, stop and tell the builder.
--   * nothing called needs_disclaimer on events yet:
--         SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'needs_disclaimer';
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * the column, never empty, true by default:
--         SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'needs_disclaimer';
--     -> boolean, NO, true
--   * every event asks for the disclaimer:
--         SELECT count(*) FROM public.events WHERE NOT needs_disclaimer;
--     -> 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.events ADD COLUMN needs_disclaimer boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.events.needs_disclaimer IS 'Whether this event asks its attendees for the Sauna & Cold Plunge Disclaimer (the standard waiver). Set from the Sanity event''s switch by the webhook; true unless staff turn it off there. Off, a place is asked only for the event''s own waiver (has_extra_waiver), if it has one.';

-- Down (only after the Worker is back on 8456135 (W90d3) or earlier: the W90d4 Worker reads this column in the checkout
-- quote, the website's order, a guest's waiver link, the order read, the waiver emails, the event attendee list,
-- today's events, check-in, the desk's waiver flag and the customer profile, and writes it from the Sanity webhook, and
-- all of them fail without it). RUN IT AS ONE TRANSACTION. Every event then asks for the disclaimer again, which is the
-- safe side; an event's switch is still in Sanity, and is written again by publishing the event once 041 is back:
--   ALTER TABLE public.events DROP COLUMN needs_disclaimer;
