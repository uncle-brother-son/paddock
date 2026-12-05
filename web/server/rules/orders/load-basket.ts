import 'server-only'
import type { BasketQuoteInput, EventQuotePlace } from '@/contracts'
import type { Queryable, SqlParam } from '@/server/db'
import type { PromoCodeRow } from '@/server/rules/promo/promo-codes'
import { basketLists } from './basket-lists'
import { MAX_GUESTS_PER_PRIVATE_BOOKING } from './guest-validation'
import { PROCESSING_MINUTES, WORKER_PENDING_METHODS_SQL } from './pending-order'

/**
 * Everything a basket's price depends on, read in ONE statement. A database round trip through
 * Hyperdrive costs about 20 ms, and every id a basket needs is in the request, so nothing has to
 * wait for an earlier answer. One statement is also one snapshot: a price can't change between two
 * reads of the same quote.
 *
 * quote_booking and quote_event raise on what they can't price. An error would lose the whole read,
 * so each call sits behind a CASE that tests what the function raises on, and "no seats" or
 * "no places" in the answer means it couldn't be priced. Money is read as text, as the old code got
 * it, because a number in JSON would lose its trailing zeros.
 */

export interface BasketCustomerFacts {
  id: string
  store_credit_balance: string
  has_saved_card: boolean
  has_active_membership: boolean
  /** The saved card's Stripe customer and payment method, for the charge (W10). */
  stripe_customer_id: string | null
  saved_payment_method_id: string | null
  /**
   * An order of theirs still pending: a Worker card or reader order (`reader_payment.method` 'card' or
   * 'reader', W11) however old, until T2 or the undo settles it; any other pending order for 15 minutes
   * (W03-decisions Q10, as changed by "W10 review calls", which W11 applies to the reader). W89c (W89a plan L18): a
   * website order (`website`) however old too.
   */
  has_order_processing: boolean
}

export interface BasketSeatFacts {
  seat_no: number
  seat_kind: 'account_holder' | 'guest'
  list_price: string
  unit_price: string
  credit_eligible: boolean
  discount_percent: string
}

export interface BasketSessionFacts {
  /** W86b: the booking's place in the basket's list. */
  position: number
  id: string
  /** W86b: the session's start, London digits ("2026-11-12 10:00:00"), so earliest-first is a text order. */
  starts_at: string
  /** W86b: its London date, for one booking a day across the basket. */
  session_date: string
  status: string
  capacity: number
  total_booked: number
  band_id: string | null
  booking_type: 'public' | 'private' | null
  started: boolean
  band_list_price: string | null
  band_code: string | null
  band_name: string | null
  time_conflict: boolean
  duplicate_day: boolean
  /** The private tier for this party size. Null when none matches; its price can be null. */
  private_tier: { price: string | null } | null
  /** From quote_booking. Null when the session can't be priced. */
  seats: BasketSeatFacts[] | null
  /** The new plan's terms for this session, when one is being bought. */
  plan_seat: { credit_eligible: boolean; discount_percent: string; list_price: string; unit_price: string } | null
}

export interface BasketPlanFacts {
  id: string
  name: string
  price_monthly: string | null
  price_yearly: string | null
  active: boolean | null
  is_unlimited: boolean
  sessions_included: number | null
  addons_included: number | null
  /** W13: the plan's Stripe prices, which the subscription is made on. Absent in older fixtures. */
  stripe_price_id?: string | null
  stripe_price_id_yearly?: string | null
}

export interface BasketPassTypeFacts {
  id: string
  name: string
  price: string | null
  active: boolean | null
  sessions_included: number | null
  /** How long a pass bought today lasts (W07: the pass row's expiry date). */
  expiry_months: number | null
  /** W86b: the basket's sessions this pass type covers (pass_covers_session). */
  covers_sessions: string[]
}

export interface BasketMembershipCreditFacts {
  id: string
  is_unlimited: boolean | null
  /** What is left of the period covering today: shared by every booking in the basket that draws on it (W86b). */
  credits_remaining: number | null
}

/**
 * W89b: the customer's own membership (an `auto` basket's), with what the checkout's credit rows show: the period's
 * allocation ("3/4 this month"). W92c2a: its add-on credits are no longer read with it (`BasketOwnAddonMembershipFacts`).
 */
export interface BasketOwnMembershipFacts extends BasketMembershipCreditFacts {
  credits_allocated: number | null
}

/**
 * W92c2a (the W92c2 review's should-fix 4): the customer's own membership an `auto` add-on's credit comes from (WQ113),
 * with what the checkout's add-on credit row shows: their active Herd membership with the most add-on credits to spend
 * (the period's own and the bonus together), the newest of any that have as many. Not always the membership whose
 * session credits an `auto` booking uses (`own_membership`, their newest with a level): a customer can hold two (the
 * desk allowed it before WQ120), and the newer may not be Herd.
 */
export interface BasketOwnAddonMembershipFacts {
  id: string
  is_herd: boolean
  /** The period's own add-on credits (W92c2: topped up each credit period). */
  addon_credits_remaining: number
  /** W92c2 (WQ201): staff's bonus add-on credits, spent after the period's own. */
  bonus_addon_credits: number
  addons_included: number | null
}

export interface BasketPassCreditFacts {
  id: string
  sessions_remaining: number
  /** W89b: the sessions its type gives ("2/5"). Absent in older fixtures. */
  sessions_included?: number | null
  expiry_date: string
  /** W86b: the basket's sessions this pass covers (pass_covers_session). */
  covers_sessions: string[]
}

export interface BasketGiftCardPresetFacts {
  id: string
  amount: string
  active: boolean
  /** The preset's type's (W07: the gift card's expiry date). */
  expiry_months: number | null
}

export interface BasketGiftCardTypeFacts {
  id: string
  active: boolean
  custom_amount_enabled: boolean
  custom_amount_min: string | null
  custom_amount_max: string | null
  expiry_months: number | null
}

export interface BasketRedeemedGiftCardFacts {
  id: string
  remaining_balance: string
  voided: boolean | null
  expiry_date: string
}

export interface BasketExhaustedFacts {
  /** W13: the subscription T2's caller cancels last (Q8). Absent in older fixtures. */
  stripe_subscription_id?: string | null
  subscription_status: string
  cancel_effective_date: string | null
  is_unlimited: boolean | null
  credits_remaining: number | null
}

export interface BasketAddonFacts {
  id: string
  name: string
  active: boolean | null
  member_price: string | null
  sale_price: string | null
  base_price: string | null
}

export interface BasketVariantFacts {
  id: string
  stock_quantity: number
  product_name: string
  product_active: boolean | null
  fulfillment_method: string | null
  member_price: string | null
  sale_price: string | null
  base_price: string | null
  price_override: string | null
}

export interface BasketAddonCreditFacts {
  id: string
  /** Belongs to this customer, active and not past a scheduled cancellation. */
  usable: boolean
  is_herd: boolean
  /** The period's own add-on credits (W92c2: topped up each credit period). */
  addon_credits_remaining: number
  /** W92c2 (WQ201): staff's bonus add-on credits, spent after the period's own. Absent in older fixtures: none. */
  bonus_addon_credits?: number
}

export interface BasketEventFacts {
  /** W86b: the event line's place in the basket's list. */
  position: number
  id: string
  name: string
  /** The London date of the event. */
  event_date: string | null
  public_release_at: string | null
  price_public: string | null
  active: boolean
  cancelled: boolean
  places_left: number | null
  prices_set: boolean
  block_reason: string | null
  /** From quote_event. Null when it couldn't be priced. */
  places: EventQuotePlace[] | null
}

/**
 * W86b (W86a plan 3): per line. `sessions` and `events` hold one entry per booking and per event line, in the basket's
 * order, null where the session or event wasn't found; everything else that a line names is a list read by id.
 */
export interface BasketFacts {
  /** The London date, from the database's clock. */
  today: string
  customer: BasketCustomerFacts | null
  sessions: Array<BasketSessionFacts | null>
  plan: BasketPlanFacts | null
  pass_type: BasketPassTypeFacts | null
  /** The customer's active memberships a booking names for its credit. */
  membership_credits: BasketMembershipCreditFacts[]
  /**
   * W86b (WQ112): for a basket with an `auto` booking, the customer's own membership: their newest active one with a
   * level, the one quote_booking prices seat 1 by, with the credits left in the period covering today. Null otherwise.
   */
  own_membership: BasketOwnMembershipFacts | null
  /**
   * W92c2a (the W92c2 review's should-fix 4): for a basket with an `auto` booking, the customer's own membership whose
   * add-on credits an `auto` add-on may take: their active Herd one with the most to spend. Null otherwise.
   */
  own_addon_membership: BasketOwnAddonMembershipFacts | null
  /**
   * The customer's passes a booking names, and (for an `auto` booking) every pass of theirs with a session left and not
   * expired, soonest to expire first.
   */
  pass_credits: BasketPassCreditFacts[]
  exhausted: BasketExhaustedFacts | null
  addons: BasketAddonFacts[] | null
  variants: BasketVariantFacts[] | null
  addon_credits: BasketAddonCreditFacts[] | null
  events: Array<BasketEventFacts | null>
  gift_card_presets: BasketGiftCardPresetFacts[]
  gift_card_types: BasketGiftCardTypeFacts[]
  redeemed_gift_cards: BasketRedeemedGiftCardFacts[]
  promo: (PromoCodeRow & { total_uses: number; customer_uses: number }) | null
  postage: { standard_price: string; express_price: string; free_shipping_threshold: string } | null
}

/** The row as the statement answers it, before the per-line lists are put in the basket's order. */
type FactsRow = Omit<BasketFacts, 'sessions' | 'events' | 'membership_credits' | 'pass_credits' | 'gift_card_presets' | 'gift_card_types' | 'redeemed_gift_cards'> & {
  sessions: BasketSessionFacts[] | null
  events: BasketEventFacts[] | null
  membership_credits: BasketMembershipCreditFacts[] | null
  pass_credits: BasketPassCreditFacts[] | null
  gift_card_presets: BasketGiftCardPresetFacts[] | null
  gift_card_types: BasketGiftCardTypeFacts[] | null
  redeemed_gift_cards: BasketRedeemedGiftCardFacts[] | null
}

/**
 * W86e: `extra` is more columns for the same one statement (the website's bag quote: each session's online state and
 * start, each event's start), starting with a comma, which may use `bk`, `london` and the parameters. Empty: the
 * statement as it always was.
 */
const factsSql = (extra: string): string => `
WITH london AS (SELECT (now() AT TIME ZONE 'Europe/London')::date AS today),
bk AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS b(position int, session_id uuid, party int, holder boolean))
SELECT
  (SELECT today::text FROM london) AS today,

  (SELECT jsonb_build_object(
            'id', c.id,
            'store_credit_balance', c.store_credit_balance::text,
            'has_saved_card', COALESCE(c.saved_payment_method_id, '') <> '',
            'has_active_membership', EXISTS (
              SELECT 1 FROM customer_memberships cm
              WHERE cm.customer_id = c.id AND cm.subscription_status = 'active'
                AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))),
            'stripe_customer_id', c.stripe_customer_id,
            'saved_payment_method_id', c.saved_payment_method_id,
            'has_order_processing', EXISTS (
              SELECT 1 FROM orders o
              WHERE o.customer_id = c.id AND o.payment_status = 'pending'
                AND (o.reader_payment->>'method' IN ${WORKER_PENDING_METHODS_SQL} OR o.created_at > now() - interval '${PROCESSING_MINUTES} minutes')))
   FROM customers c WHERE c.id = $1::uuid) AS customer,

  (SELECT jsonb_agg(jsonb_build_object(
            'position', bk.position,
            'id', s.id,
            'starts_at', (s.start_time AT TIME ZONE 'UTC')::text,
            'session_date', (s.start_time AT TIME ZONE 'UTC')::date::text,
            'status', s.status,
            'capacity', s.capacity,
            'total_booked', s.total_booked,
            'band_id', s.band_id,
            'booking_type', st.booking_type,
            'started', (s.start_time AT TIME ZONE 'UTC') <= (now() AT TIME ZONE 'Europe/London'),
            'band_list_price', sb.price::text,
            'band_code', sb.code,
            'band_name', sb.name,
            'time_conflict', EXISTS (
              SELECT 1 FROM sessions s2
              JOIN bookings b2 ON b2.session_id = s2.id AND b2.status IN ('confirmed', 'pending', 'payment_needed')
              WHERE s2.service_type_id <> s.service_type_id AND s2.start_time < s.end_time AND s2.end_time > s.start_time),
            'duplicate_day', EXISTS (
              SELECT 1 FROM bookings b3
              JOIN sessions s3 ON s3.id = b3.session_id
              WHERE b3.customer_id = $1::uuid
                AND b3.status IN ('pending', 'confirmed', 'payment_needed')
                AND (s3.start_time AT TIME ZONE 'UTC')::date = (s.start_time AT TIME ZONE 'UTC')::date),
            'private_tier', (
              SELECT jsonb_build_object('price', t.price::text)
              FROM service_type_price_tiers t
              WHERE t.service_type_id = s.service_type_id AND t.band_id = s.band_id
                AND t.min_people <= bk.party AND t.max_people >= bk.party
              LIMIT 1),
            'seats', CASE WHEN s.type = 'public' AND s.band_id IS NOT NULL AND bk.party >= 1 THEN (
              SELECT jsonb_agg(jsonb_build_object(
                       'seat_no', q.seat_no,
                       'seat_kind', q.seat_kind,
                       'list_price', q.list_price::text,
                       'unit_price', q.unit_price::text,
                       'credit_eligible', q.credit_eligible,
                       'discount_percent', q.discount_percent::text) ORDER BY q.seat_no)
              -- W89b: a payer who does not attend is quoted for nobody, so seat 1 is at the guests' price.
              FROM quote_booking(s.id, CASE WHEN bk.holder THEN $1::uuid END, bk.party) q) END,
            'plan_seat', (
              SELECT jsonb_build_object(
                       'credit_eligible', p.credit_eligible,
                       'discount_percent', p.discount_percent::text,
                       'list_price', p.list_price::text,
                       'unit_price', p.unit_price::text)
              FROM plan_seat_terms($4::uuid, s.id) p)) ORDER BY bk.position)
   FROM bk
   JOIN sessions s ON s.id = bk.session_id
   LEFT JOIN service_types st ON st.id = s.service_type_id
   LEFT JOIN session_bands sb ON sb.id = s.band_id) AS sessions,

  (SELECT jsonb_build_object(
            'id', mp.id, 'name', mp.name,
            'price_monthly', mp.price_monthly::text, 'price_yearly', mp.price_yearly::text,
            'active', mp.active, 'is_unlimited', mp.is_unlimited,
            'sessions_included', mp.sessions_included, 'addons_included', mp.addons_included,
            'stripe_price_id', mp.stripe_price_id, 'stripe_price_id_yearly', mp.stripe_price_id_yearly)
   FROM membership_plans mp WHERE mp.id = $4::uuid) AS plan,

  (SELECT jsonb_build_object(
            'id', spt.id, 'name', spt.name, 'price', spt.price::text, 'active', spt.active,
            'sessions_included', spt.sessions_included, 'expiry_months', spt.expiry_months,
            'covers_sessions', (SELECT COALESCE(jsonb_agg(bk.session_id ORDER BY bk.position), '[]'::jsonb) FROM bk WHERE pass_covers_session(spt.id, bk.session_id)))
   FROM session_pass_types spt WHERE spt.id = $6::uuid) AS pass_type,

  (SELECT jsonb_agg(jsonb_build_object('id', cm.id, 'is_unlimited', mcc.is_unlimited, 'credits_remaining', mcc.credits_remaining) ORDER BY cm.id)
   FROM customer_memberships cm
   LEFT JOIN membership_current_credits mcc ON mcc.membership_id = cm.id
   WHERE cm.id = ANY($7::uuid[]) AND cm.customer_id = $1::uuid AND cm.subscription_status = 'active'
     AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))) AS membership_credits,

  (SELECT jsonb_build_object('id', cm.id, 'is_unlimited', mcc.is_unlimited, 'credits_remaining', mcc.credits_remaining,
            'credits_allocated', mcc.credits_allocated)
   FROM customer_memberships cm
   JOIN membership_plans mp ON mp.id = cm.plan_id
   LEFT JOIN membership_current_credits mcc ON mcc.membership_id = cm.id
   WHERE $3::boolean AND cm.customer_id = $1::uuid AND cm.subscription_status = 'active'
     AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))
     AND mp.level IS NOT NULL
   ORDER BY cm.created_at DESC
   LIMIT 1) AS own_membership,

  -- W92c2a (the W92c2 review's should-fix 4): the live Herd membership with the most add-on credits to spend.
  (SELECT jsonb_build_object('id', cm.id, 'is_herd', cm.is_herd,
            'addon_credits_remaining', cm.addon_credits_remaining, 'bonus_addon_credits', cm.bonus_addon_credits,
            'addons_included', mp.addons_included)
   FROM customer_memberships cm
   JOIN membership_plans mp ON mp.id = cm.plan_id
   WHERE $3::boolean AND cm.customer_id = $1::uuid AND cm.subscription_status = 'active'
     AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))
     AND cm.is_herd
   ORDER BY cm.addon_credits_remaining + cm.bonus_addon_credits DESC, cm.created_at DESC, cm.id
   LIMIT 1) AS own_addon_membership,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', csp.id, 'sessions_remaining', csp.sessions_remaining, 'expiry_date', csp.expiry_date::text,
            'sessions_included', (SELECT spt2.sessions_included FROM session_pass_types spt2 WHERE spt2.id = csp.pass_type_id),
            'covers_sessions', (SELECT COALESCE(jsonb_agg(bk.session_id ORDER BY bk.position), '[]'::jsonb) FROM bk WHERE pass_covers_session(csp.pass_type_id, bk.session_id)))
            ORDER BY csp.expiry_date, csp.id)
   FROM customer_session_passes csp
   WHERE csp.customer_id = $1::uuid
     AND (csp.id = ANY($8::uuid[])
          OR ($3::boolean AND csp.sessions_remaining > 0 AND csp.expiry_date >= (SELECT today FROM london)))) AS pass_credits,

  (SELECT jsonb_build_object(
            'stripe_subscription_id', cm.stripe_subscription_id,
            'subscription_status', cm.subscription_status,
            'cancel_effective_date', cm.cancel_effective_date::text,
            'is_unlimited', mcc.is_unlimited,
            'credits_remaining', mcc.credits_remaining)
   FROM customer_memberships cm
   LEFT JOIN membership_current_credits mcc ON mcc.membership_id = cm.id
   WHERE cm.id = $9::uuid AND cm.customer_id = $1::uuid) AS exhausted,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', a.id, 'name', a.name, 'active', a.active,
            'member_price', a.member_price::text, 'sale_price', a.sale_price::text, 'base_price', a.base_price::text))
   FROM addons a WHERE a.id = ANY($10::uuid[])) AS addons,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', pv.id, 'stock_quantity', pv.stock_quantity,
            'product_name', p.name, 'product_active', p.active, 'fulfillment_method', p.fulfillment_method,
            'member_price', p.member_price::text, 'sale_price', p.sale_price::text, 'base_price', p.base_price::text,
            'price_override', pv.price_override::text))
   FROM product_variants pv JOIN products p ON p.id = pv.product_id WHERE pv.id = ANY($11::uuid[])) AS variants,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', cm.id,
            'usable', cm.customer_id IS NOT DISTINCT FROM $1::uuid AND cm.subscription_status = 'active'
                      AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london)),
            'is_herd', cm.is_herd,
            'addon_credits_remaining', cm.addon_credits_remaining, 'bonus_addon_credits', cm.bonus_addon_credits))
   FROM customer_memberships cm WHERE cm.id = ANY($12::uuid[])) AS addon_credits,

  (SELECT jsonb_agg(jsonb_build_object(
            'position', x.position,
            'id', e.id, 'name', e.name,
            'event_date', (e.starts_at AT TIME ZONE 'UTC')::date::text,
            'public_release_at', e.public_release_at,
            'price_public', e.price_public::text,
            'active', e.active,
            'cancelled', e.cancelled_at IS NOT NULL,
            'places_left', e.capacity - e.places_booked,
            'prices_set', e.price_public IS NOT NULL AND e.price_pre_herd IS NOT NULL AND e.price_herd IS NOT NULL,
            'block_reason', event_booking_block_reason(e.id, $1::uuid, $5::text),
            'places', CASE WHEN x.places >= 1 AND e.price_public IS NOT NULL AND e.price_pre_herd IS NOT NULL AND e.price_herd IS NOT NULL THEN (
              SELECT jsonb_agg(jsonb_build_object(
                       'place_no', q.place_no,
                       'attendee_type', q.attendee_type,
                       'price_level', q.price_level,
                       'unit_price', q.unit_price::text) ORDER BY q.place_no)
              FROM quote_event(e.id, $1::uuid, x.places, x.holder, $5::text) q) END) ORDER BY x.position)
   FROM jsonb_to_recordset($13::jsonb) AS x(position int, event_id uuid, places int, holder boolean)
   JOIN events e ON e.id = x.event_id) AS events,

  (SELECT jsonb_agg(jsonb_build_object('id', gp.id, 'amount', gp.amount::text, 'active', gp.active, 'expiry_months', gpt.expiry_months))
   FROM gift_card_presets gp LEFT JOIN gift_card_types gpt ON gpt.id = gp.gift_card_type_id
   WHERE gp.id = ANY($14::uuid[])) AS gift_card_presets,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', gt.id, 'active', gt.active, 'custom_amount_enabled', gt.custom_amount_enabled,
            'custom_amount_min', gt.custom_amount_min::text, 'custom_amount_max', gt.custom_amount_max::text,
            'expiry_months', gt.expiry_months))
   FROM gift_card_types gt WHERE gt.id = ANY($15::uuid[])) AS gift_card_types,

  (SELECT jsonb_agg(jsonb_build_object(
            'id', g.id, 'remaining_balance', g.remaining_balance::text, 'voided', g.voided, 'expiry_date', g.expiry_date::text))
   FROM gift_cards g WHERE g.id = ANY($16::uuid[])) AS redeemed_gift_cards,

  (SELECT jsonb_build_object(
            'id', pc.id, 'code', pc.code, 'description', pc.description,
            'discount_type', pc.discount_type, 'discount_value', pc.discount_value::text,
            'applies_to', pc.applies_to, 'applies_on_member_prices', pc.applies_on_member_prices,
            'expires_on', pc.expires_on::text, 'max_total_uses', pc.max_total_uses,
            'one_use_per_customer', pc.one_use_per_customer, 'min_spend', pc.min_spend::text,
            'restricted_customer_id', pc.restricted_customer_id, 'active', pc.active,
            'total_uses', (SELECT count(*) FROM promo_code_redemptions r WHERE r.promo_code_id = pc.id),
            'customer_uses', (SELECT count(*) FROM promo_code_redemptions r WHERE r.promo_code_id = pc.id AND r.customer_id = $1::uuid))
   FROM promo_codes pc WHERE upper(pc.code) = upper($17::text) LIMIT 1) AS promo,

  (SELECT jsonb_build_object(
            'standard_price', ps.standard_price::text, 'express_price', ps.express_price::text,
            'free_shipping_threshold', ps.free_shipping_threshold::text)
   FROM postage_settings ps LIMIT 1) AS postage${extra}
`

function validFrequency(value: string | null | undefined): 'monthly' | 'yearly' | null {
  return value === 'monthly' || value === 'yearly' ? value : null
}

const unique = (values: Array<string | null | undefined>): string[] => [...new Set(values.filter((value): value is string => Boolean(value)))]

const FACTS_SQL = factsSql('')

/** One read for the whole basket, whatever is in it (W86b: however many bookings, events and gift cards). */
export async function loadBasketFacts(q: Queryable, input: BasketQuoteInput): Promise<BasketFacts> {
  return loadBasketFactsWith<object>(q, input, '')
}

/**
 * W86e: the same one read with more columns (`extra`, as factsSql says), answered beside the facts under their own
 * names. The website's bag quote uses it; nothing else does.
 */
export async function loadBasketFactsWith<E extends object>(q: Queryable, input: BasketQuoteInput, extra: string): Promise<BasketFacts & E> {
  const { bookings, events, giftCards, giftCardsUsed, replacesMembershipId } = basketLists(input)
  const attached = bookings.flatMap((booking) => booking.addons ?? [])
  const addonLines = [...attached, ...(input.standaloneAddons ?? [])]
  // Past the largest party nothing can be booked, so the rule refuses it before using any price.
  const bookingRows = bookings.map((booking, position) => ({
    position,
    session_id: booking.sessionId,
    party: Math.min(booking.guests.length, MAX_GUESTS_PER_PRIVATE_BOOKING + 1),
    // W89b: false only for a website booking its payer doesn't attend (backend log 1).
    holder: booking.accountHolderAttending !== false,
  }))
  const eventRows = events.map((event, position) => ({
    position,
    event_id: event.eventId,
    places: Math.min(event.attendees.length, 1_000),
    holder: event.accountHolderAttending === true,
  }))
  const params: SqlParam[] = [
    input.customerId ?? null,
    bookingRows,
    bookings.some((booking) => booking.redemptionSource === 'auto'),
    input.membershipPlanId ?? null,
    input.membershipPlanId ? validFrequency(input.membershipBillingFrequency) : null,
    input.sessionPassTypeId ?? null,
    unique(bookings.map((booking) => (booking.redemptionSource === 'membership_credit' ? booking.membershipId : null))),
    unique(bookings.map((booking) => (booking.redemptionSource === 'session_pass_credit' ? booking.sessionPassId : null))),
    replacesMembershipId,
    unique(addonLines.map((line) => line.addonId)),
    unique((input.products ?? []).map((line) => line.productVariantId)),
    unique(attached.map((line) => line.membershipId)),
    eventRows,
    unique(giftCards.map((card) => card.giftCardPresetId)),
    unique(giftCards.map((card) => card.giftCardTypeId)),
    unique(giftCardsUsed.map((card) => card.giftCardId)),
    input.promoCode?.trim() || null,
  ]
  const row = (await q.query<FactsRow & E>(extra ? factsSql(extra) : FACTS_SQL, params))[0] as FactsRow & E
  const sessions = row.sessions ?? []
  const eventFacts = row.events ?? []
  return {
    ...row,
    sessions: bookings.map((_, position) => sessions.find((session) => session.position === position) ?? null),
    events: events.map((_, position) => eventFacts.find((event) => event.position === position) ?? null),
    membership_credits: row.membership_credits ?? [],
    pass_credits: row.pass_credits ?? [],
    gift_card_presets: row.gift_card_presets ?? [],
    gift_card_types: row.gift_card_types ?? [],
    redeemed_gift_cards: row.redeemed_gift_cards ?? [],
  }
}
