-- 059: add-ons in the order the client drags them into in Sanity (brief W124; WQ430); 19 Dec 2026.
-- NOT APPLIED by W124. The lead applies it, with Wayne's yes, BEFORE the W124 Worker is pushed.
-- The W124 Worker reads and writes the new column wherever it lists an add-on, so it must not be live before this is. The
-- Worker before it never reads it.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * add-ons are listed by category, then by name.
-- After:
--   * addons.sort_rank: text, or null (none). The document's `orderRank` in Sanity, written by the webhook each time the
--     add-on is dragged or published. Compared letter by letter (COLLATE "C"); one with none comes last, by name.
--   * every add-on there now has a rank that keeps today's order, so nothing moves. They are the same ranks the seed in
--     Sanity gives the same order (studio/lib/listOrder.ts), so the seed's deliveries change nothing either.
-- Nothing else about an add-on changes: no price, stock or On sale. No audit row: it is a copy of Sanity's content, as the
-- name and the picture are.
--
-- Locks: addons, for a moment. lock_timeout is 5s: if a long transaction holds it, this stops; run it again.
--
-- Check first (read-only). Expect as shown; if not, stop and tell the builder.
--   * the column is not there yet, and there are no more add-ons than the two letters of a seeded rank can number (80):
--         SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'addons' AND column_name = 'sort_rank') AS column_there, (SELECT count(*) <= 80 FROM public.addons) AS few_enough;
--     -> 0, true
--   * today's order (keep the answer: it must be the same afterwards):
--         SELECT string_agg(btrim(name), ', ' ORDER BY category, name) AS today FROM public.addons;
--     -> Robe Hire, Towel Hire, High Brown Knoll, Hot Chocolate, Hot Chocolate (with Marshmallow), Lumb Falls, Tom Tittiman
--     (On 19 Dec. An add-on the client has added since is in it too.)
--
-- Checks after applying (each answers as shown):
--   * the new order is today's, and everything has a rank:
--         SELECT string_agg(btrim(name), ', ' ORDER BY sort_rank COLLATE "C" NULLS LAST, name, id) AS now FROM public.addons;
--     -> Robe Hire, Towel Hire, High Brown Knoll, Hot Chocolate, Hot Chocolate (with Marshmallow), Lumb Falls, Tom Tittiman
--   * the first rank and the last, how many differ, and how many have none:
--         SELECT min(sort_rank COLLATE "C") AS first, max(sort_rank COLLATE "C") AS last, count(DISTINCT sort_rank) AS ranks, count(*) FILTER (WHERE sort_rank IS NULL) AS none FROM public.addons;
--     -> 0|100008:, 0|10002w:, 7, 0
--   * the Worker may read and write it:
--         SELECT has_column_privilege('paddock_worker', 'public.addons', 'sort_rank', 'SELECT') AS may_read, has_column_privilege('paddock_worker', 'public.addons', 'sort_rank', 'UPDATE') AS may_write;
--     -> true, true

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.addons ADD COLUMN sort_rank text;
COMMENT ON COLUMN public.addons.sort_rank IS 'Its place in the list of add-ons: the Sanity document''s orderRank, written by the webhook. Compare with COLLATE "C"; null is last (059).';

DO $migration$
DECLARE
  v_digits CONSTANT text := '0123456789abcdefghijklmnopqrstuvwxyz';
  v_addons integer;
BEGIN
  SELECT count(*) INTO v_addons FROM public.addons;
  IF v_addons > 80 THEN
    RAISE EXCEPTION 'Migration 059 stopped: % add-ons are more than it can number. Nothing was changed.', v_addons;
  END IF;
  -- A rank as the Studio's list writes one: "0|1000" and two digits in base 36, 16 apart from 8, then ":".
  UPDATE public.addons a
     SET sort_rank = '0|1000' || substr(v_digits, p.place / 36 + 1, 1) || substr(v_digits, p.place % 36 + 1, 1) || ':'
    FROM (SELECT id, (row_number() OVER (ORDER BY category, name, id))::integer * 16 - 8 AS place FROM public.addons) p
   WHERE p.id = a.id;
  RAISE NOTICE 'Migration 059: % add-ons given their place in today''s order.', v_addons;
END
$migration$;

-- Down (only once the Worker from before W124 is live again: the W124 Worker reads the column). RUN IT AS ONE TRANSACTION.
--   SET LOCAL lock_timeout = '5s';
--   ALTER TABLE public.addons DROP COLUMN sort_rank;
