-- 038: each event booking's own money owed (brief W86c2 item 2; the W86a plan 5.2 item 3; WQ110, 28 Nov 2026).
-- NOT APPLIED by W86c2. The lead applies it, with Wayne's yes, BEFORE the W86c2 Worker is pushed: from then on the
-- Worker reads and writes event_bookings.refund_owed_amount, and an order may hold more than one event.
-- APPLY IT AS ONE TRANSACTION (`apply_migration`, or the SQL editor's one multi-statement run).
--
-- Before:
--   * an event booking has no money owed of its own: card money a place cancel should have given back and didn't
--     (Stripe refused it, never got it, or failed it later) is left on the event's ORDER (orders.refund_owed_amount,
--     023), as E-plan 4.4 had it while an order held one event. Two events in one order would share that one figure.
--     Example: a place of each of two events cancelled to the card, both refunds refused: the order owes £50, each
--     event's attendee row shows £50, and Refund the rest records all £50 on the first event's line.
-- After:
--   * event_bookings.refund_owed_amount, as bookings have (020): what is owed on that event booking alone. The order's
--     own figure is then its other lines' (products, gift cards sold, a membership, a pass). Staff still settle both
--     from the order: Refund the rest and It already arrived on the order take its own figure and its event bookings'
--     together, so the staff app is unchanged. Example: the same two refusals leave £20 owed on event A's booking and
--     £30 on event B's, each attendee row shows its own, and Refund the rest gives £50 with £20 recorded on A's line
--     and £30 on B's.
--
-- What changes, exactly: one column (numeric(10,2), never empty, 0 to begin with), its check (never below 0) and its
-- comment. No row is written: every event booking starts owing nothing of its own, as nothing could owe on one before.
--
-- Locks: event_bookings for a moment (ADD COLUMN with a constant default changes only the catalogue; the check reads
-- every row once, a few hundred). lock_timeout is 5s: if a long transaction holds event_bookings, it stops rather than
-- queueing every event sale behind it; run it again.
--
-- Check first (read-only). Expect 0; if not, stop and tell the builder. Money owed on an order with an event line may
-- be an event's: after 038 it would stay on the order's own figure, still owed and still settled from the order, but
-- no longer shown on the event's attendee row.
--   * money owed on an order that has an event line:
--         SELECT count(*) FROM public.orders o WHERE o.refund_owed_amount > 0 AND EXISTS (SELECT 1 FROM public.order_line_items oli WHERE oli.order_id = o.id AND oli.item_type = 'event');
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * the column, never empty, 0 to begin with:
--         SELECT data_type, numeric_precision, numeric_scale, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'event_bookings' AND column_name = 'refund_owed_amount';
--     -> numeric, 10, 2, NO, 0
--   * no event booking owes anything of its own yet:
--         SELECT count(*) FROM public.event_bookings WHERE refund_owed_amount <> 0;
--     -> 0

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.event_bookings ADD COLUMN refund_owed_amount numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE public.event_bookings ADD CONSTRAINT event_bookings_refund_owed_amount_check CHECK (refund_owed_amount >= 0);
COMMENT ON COLUMN public.event_bookings.refund_owed_amount IS 'Card refund money still owed to the customer on this event booking: Stripe refused it, never got it, or failed it later. Given with Refund the rest on its order, or cleared with It already arrived; never given as store credit by the system.';

-- Down (only after the Worker is back on 2223382 or earlier: 2d9dcbd and later read and write this column in the
-- Orders list, the money owed list, the attendee list, the order refund figures, Refund the rest, It already arrived and
-- every place cancel, and all of them break without it). RUN IT AS ONE TRANSACTION: it locks event_bookings against
-- writes, then stops with nothing dropped if any event booking still owes money (settle it first, or what is owed
-- would be lost), and only then drops the check and the column (W86c2a, the W86c2 review's S2):
--   LOCK TABLE public.event_bookings IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.event_bookings WHERE refund_owed_amount <> 0) THEN RAISE EXCEPTION 'An event booking still owes money: settle it first'; END IF; END $$;
--   ALTER TABLE public.event_bookings DROP CONSTRAINT event_bookings_refund_owed_amount_check;
--   ALTER TABLE public.event_bookings DROP COLUMN refund_owed_amount;
