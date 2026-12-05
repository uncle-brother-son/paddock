// New in W06: the row locks that make an order's checks hold until it commits (W03-plan 2.4). W09
// adds the promo code and the gift card used to pay. W10 puts an existing order first. W86c1: every kind is a list,
// sorted by id inside its place, and an `auto` booking locks the customer's own credits.
import 'server-only'
import type { Tx } from '@/server/db'

/**
 * The one order every money transaction takes its row locks in (W03-plan 2.4 item 8). Two
 * transactions that lock the same rows in opposite orders can deadlock; taking them in one order
 * can't. T2, the undo and every later Worker write must keep to it. A slice that adds a lock adds it
 * in its place here, not at the end.
 *
 * W10: an existing order comes first. T2 and the undo lock it before anything else (FOR UPDATE), and
 * then only rows after it. T1 never locks an existing order (it writes a new one, which nobody else
 * can see), so a T1 holding a customer and an undo holding an order and waiting for that customer
 * can't wait for each other.
 *
 * W17 (D-plan 4.5): an existing booking comes straight after the order. A booking change (step D) locks the booking
 * first, then the rows after it; a flow's finalise and undo, and a refund's R2, lock their own record first (the
 * pending_reader_payments row, the claim), then the booking. T1 of an order never locks an existing booking (it
 * writes a new one). W19 (W17 review S2): step C's undo (undo-order.ts, and the manual close that runs it) does: it
 * deletes the order's booking, so it locks that booking straight after the order, before the customer. T2 writes no
 * booking row. server/rules/bookings/locks.ts takes these for a booking change. W86c1: the undo locks every booking of
 * the order there, in id order.
 *
 * W27 (E-plan 4.2): an existing event booking comes straight after its event. A refund of an order's lines or a
 * cancel of an event booking's places (step E) locks the order first, then the rows after it that its lines need, and
 * the event booking's row only once its event is held (server/rules/refunds/locks.ts). T2 and the undo, which also
 * write an order's event booking, hold that order first, so they queue behind the same lock.
 *
 * W48 (G-plan 4.2 item 2): a row a step G admin action edits comes first of all: a staff member, a catalogue item (a
 * service type, a tier, a product, an add-on, a pass type, a gift card type or preset, a membership plan), a weekly
 * slot, a band or its windows, a member band term, the postage or membership settings. An admin write locks its own
 * row first (server/rules/admin/locks.ts), as T2 locks its order, and then only rows after it: the sessions a
 * timetable or band change reaches, a plan's memberships. Only one money transaction locks one of these rows, and it
 * takes it first: W57 (W57a: L5 of the W57 review), a membership order's T2 takes its plan's row FOR SHARE before its
 * order (orders/finalise-order.ts; catalog/plan-stripe.ts, PLAN_PRICES_FOR_SHARE_SQL), so it and a price change's D2
 * (the plan FOR NO KEY UPDATE, then its memberships) take turns. Every other order reads prices and never locks them.
 * So nothing here can be waiting for an admin row while holding a later row. An admin
 * action on a row this list already names (a session blocked or moved, an event's details, a promo code, a
 * variant's stock) takes that row's own place: 'session' stays where it is, after the booking and the customer,
 * which is where an order's capacity claim and a booking change take it. W51 proves that place with a race test (a
 * block against a new order on the same session).
 *
 * W86c1 (W86a plan 4.3): inside each place, many rows of a kind are taken in id order, whatever order the basket
 * lists them in, so two orders on the same sessions (or events, passes, periods, gift cards) the other way round
 * queue instead of deadlocking.
 */
export const LOCK_ORDER = [
  'admin_row',
  'order',
  'booking',
  'customer',
  'promo_code',
  'session',
  'credit_period',
  'session_pass',
  'membership',
  'product_variants',
  'event',
  'event_booking',
  'gift_card',
] as const

export interface LockTargets {
  customerId: string
  /** The promo code as typed (trimmed), matched without case as the facts match it (W09). */
  promoCode: string | null
  /** W86c1: every session the order claims places on, locked in id order. */
  sessionIds: readonly string[]
  /** Memberships whose session credit pays a seat 1: the credit period of each covering today is locked, in id order. */
  creditMembershipIds: readonly string[]
  /**
   * W86c1 (W86b report, "What W86c1 must know"): a booking on `auto`, whose credit the Worker chooses from the facts. The
   * customer's own credits are locked before the facts are read, so what is chosen is current until commit: the
   * credit period covering today of every active membership of theirs, and every pass of theirs with a session left
   * that hasn't expired.
   */
  customersOwnCredits: boolean
  /**
   * W89c (W89b "Noticed" 2): an add-on on `auto`, whose add-on credit the Worker chooses from the customer's own Herd
   * membership (price-basket.ts, chooseAddonCredits). Every active membership of the customer's is locked, in the
   * memberships' place, before the facts are read, so two orders at once can't both be priced with the last add-on
   * credit: the second waits, then reads what the first left. Missing: false. W92c2a: the facts choose among them
   * (load-basket.ts, `own_addon_membership`: their live Herd one with the most add-on credits to spend).
   */
  customersOwnAddonCredits?: boolean
  /** The passes a seat takes a session from (or gives one back to), locked in id order. */
  sessionPassIds: readonly string[]
  /** Memberships an add-on credit is drawn from, locked in id order. */
  addonMembershipIds: readonly string[]
  /** Product variants whose stock the order claims, locked in id order (W07). */
  productVariantIds: readonly string[]
  /** The events whose places the order claims (W08), locked in id order (W86c1). */
  eventIds: readonly string[]
  /**
   * The gift cards used to pay (W09; W86c1: several, WQ115), locked in id order. Never one bought in the same basket:
   * that one is new.
   */
  giftCardIds: readonly string[]
}

export interface HeldLocks {
  /** The sessions that exist, in the order locked (id order). */
  sessionIds: string[]
  /** The credit periods covering today's London date that were locked, each with its membership, in id order. */
  creditPeriods: Array<{ id: string; membershipId: string }>
  sessionPassIds: string[]
  membershipIds: string[]
  /** The variants that exist, in the order they were locked. */
  variantIds: string[]
  /** The events that exist (W08). */
  eventIds: string[]
  /** The promo code's row, when the code exists (W09). */
  promoCodeId: string | null
  /** The gift cards used to pay that exist (W09). */
  giftCardIds: string[]
}

/**
 * One statement that locks, in LOCK_ORDER, everything an order's checks depend on. Each lateral
 * subquery names the one before it, so Postgres can't run it until the one before has run and taken
 * its lock: the customer, then the sessions, then the credit periods, then the passes, then the
 * memberships, then the product variants (W07), then the events (W08), each set sorted by id (a locking SELECT sorts
 * before it locks), so two orders taking the same rows of a kind in opposite basket order queue instead of
 * deadlocking, and the places the facts count are current until commit. W09 adds
 * the promo code after the customer and the gift cards used to pay last, so the uses the facts count
 * and the balances they read are current until commit too. The test on real Postgres proves the order
 * by holding each row in turn.
 *
 * The credit periods are locked in their own statement, before anything reads them, because Postgres only
 * re-checks a locked row that its holder changed: a guarded INSERT that waited for the lock would
 * still count the bookings it saw before waiting, and spend a credit that had gone (2.4 item 2).
 * W86c1: with `$10` (a booking on `auto`), the periods of every active membership of the customer's and every pass of
 * theirs with a session left are locked too: the facts choose among them (load-basket.ts, `own_membership` and
 * `pass_credits`), and the order spends what they chose.
 *
 * FOR NO KEY UPDATE is the lock an UPDATE of the row takes. It waits for another order, a claim and
 * the old createBooking's FOR UPDATE OF p, as FOR UPDATE would, but not for an insert that only
 * points at the row (a booking's or an order's foreign key on the customer or the session), which
 * FOR UPDATE would hold up for the whole of T1.
 *
 * The promo code is the one row locked FOR UPDATE, for the reverse reason (W09). Its only claim is an
 * insert that points at it: a promo_code_redemptions row. The old createOrder inserts its row, then
 * counts (createOrder.ts, claimPromoRedemption), and can't see T1's row until T1 commits. FOR UPDATE
 * makes that insert's foreign key check (FOR KEY SHARE) wait for T1, so the old order's count then
 * sees T1's use and it refuses: one code, one last use, whichever runs first. Nothing else points at
 * a promo code, so nothing else waits.
 */
/**
 * W28 (W27 "Noticed" 1): exported for its test only (server/rules/orders/lock-statements.test.ts). Postgres usually
 * runs the laterals in the order written even without the reference to the one before, so a missing reference changes
 * nothing a race test can see until the day the planner reorders them. The test reads lockForOrder's statement itself.
 */
export const ORDER_LOCK_SQL = `
SELECT s.ids AS session_ids, p.periods AS credit_periods, sp.ids AS session_pass_ids, m.ids AS membership_ids, v.ids AS variant_ids,
       e.ids AS event_ids, pc.id AS promo_code_id, g.ids AS gift_card_ids
FROM (SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE) c
LEFT JOIN LATERAL (
  SELECT id FROM promo_codes WHERE upper(code) = upper($8::text) AND c.id IS NOT NULL FOR UPDATE
) pc ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM sessions
    WHERE id = ANY($2::uuid[]) AND (pc.id IS NULL OR pc.id IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) s ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids,
         jsonb_agg(jsonb_build_object('id', locked.id, 'membership_id', locked.membership_id) ORDER BY locked.id) AS periods
  FROM (
    SELECT id, membership_id FROM membership_credit_periods
    WHERE (membership_id = ANY($3::uuid[])
           OR ($10::boolean AND membership_id IN (
             SELECT cm.id FROM customer_memberships cm WHERE cm.customer_id = $1::uuid AND cm.subscription_status = 'active')))
      AND (now() AT TIME ZONE 'Europe/London')::date BETWEEN period_start AND period_end
      AND (s.ids IS NULL OR s.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) p ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM customer_session_passes
    WHERE (id = ANY($4::uuid[])
           OR ($10::boolean AND customer_id = $1::uuid AND sessions_remaining > 0
               AND expiry_date >= (now() AT TIME ZONE 'Europe/London')::date))
      AND (p.ids IS NULL OR p.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) sp ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM customer_memberships
    WHERE (id = ANY($5::uuid[]) OR ($11::boolean AND customer_id = $1::uuid AND subscription_status = 'active'))
      AND (sp.ids IS NULL OR sp.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) m ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM product_variants
    WHERE id = ANY($6::uuid[]) AND (m.ids IS NULL OR m.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) v ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM events
    WHERE id = ANY($7::uuid[]) AND (v.ids IS NULL OR v.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) e ON true
LEFT JOIN LATERAL (
  SELECT array_agg(locked.id ORDER BY locked.id) AS ids
  FROM (
    SELECT id FROM gift_cards
    WHERE id = ANY($9::uuid[]) AND (e.ids IS NULL OR e.ids IS NOT NULL)
    ORDER BY id
    FOR NO KEY UPDATE
  ) locked
) g ON true`

const sortedIds = (ids: readonly string[]): string[] => [...new Set(ids)].sort()

/** Null when the customer doesn't exist: nothing else is locked then. */
export async function lockForOrder(tx: Tx, targets: LockTargets): Promise<HeldLocks | null> {
  const rows = await tx.query<{
    session_ids: string[] | null
    credit_periods: Array<{ id: string; membership_id: string }> | null
    session_pass_ids: string[] | null
    membership_ids: string[] | null
    variant_ids: string[] | null
    event_ids: string[] | null
    promo_code_id: string | null
    gift_card_ids: string[] | null
  }>(ORDER_LOCK_SQL, [
    targets.customerId,
    sortedIds(targets.sessionIds),
    sortedIds(targets.creditMembershipIds),
    sortedIds(targets.sessionPassIds),
    sortedIds(targets.addonMembershipIds),
    sortedIds(targets.productVariantIds),
    sortedIds(targets.eventIds),
    targets.promoCode,
    sortedIds(targets.giftCardIds),
    targets.customersOwnCredits,
    targets.customersOwnAddonCredits === true,
  ])
  const row = rows[0]
  if (!row) return null
  return {
    sessionIds: row.session_ids ?? [],
    creditPeriods: (row.credit_periods ?? []).map((period) => ({ id: period.id, membershipId: period.membership_id })),
    sessionPassIds: row.session_pass_ids ?? [],
    membershipIds: row.membership_ids ?? [],
    variantIds: row.variant_ids ?? [],
    eventIds: row.event_ids ?? [],
    promoCodeId: row.promo_code_id,
    giftCardIds: row.gift_card_ids ?? [],
  }
}
