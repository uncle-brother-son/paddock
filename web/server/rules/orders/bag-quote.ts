// Brief W86e (W86a plan 6; WQ110-WQ120): the website's bag quote. The bag is priced by the one rule the order uses
// (price-basket.ts), so the bag's figure and the money taken can't differ; this file only maps the website's bag onto
// a basket and the rule's answer onto what the bag draws.
import 'server-only'
import type {
  BagCheckoutAnswer,
  BagEventAnswer,
  BagBookingAnswer,
  BagGiftCardAnswer,
  BagMembershipAnswer,
  BagProblem,
  BagProductAnswer,
  BagQuoteInput,
  BagQuoteOutput,
  BagSessionPassAnswer,
  BasketBooking,
  BasketEvent,
  BasketGiftCard,
  BasketProblem,
  BasketProductLine,
  BasketQuoteInput,
  BasketQuoteOutput,
} from '@/contracts'
import type { Queryable } from '@/server/db'
import {
  GROUPS_SQL,
  mostPeopleOnline,
  onlineBookingRefusal,
  onlineSessionStateSql,
  SPOTS_LEFT_SQL,
  type GroupPrice,
  type OnlineSession,
  type OnlineSessionState,
} from '@/server/rules/sessions/online-booking'
import { londonIso } from '@/server/rules/shop/events'
import { checkOtherAmount, otherAmountLimits } from '@/server/rules/shop/gift-card-amount'
import { LIVE_MEMBERSHIP_STATUSES } from '@/server/rules/customers/card-steps'
import { MINIMUM_TERM_MONTHS } from '@/server/rules/memberships/cancel'
import { addMonthsToIsoDate } from '@/server/rules/time/london-time'
import { BAG_WORDS } from './bag-words'
import { lineRef } from './basket-lists'
import { bookNowWay } from './book-now'
import { CODE_WORDS, fieldWords } from './checkout-words'
import {
  buyerOwes,
  checkoutFields,
  choosePayment,
  codesToFind,
  codesTyped,
  creditRowsShown,
  discountCode,
  discountProblem,
  giftCardIdsToRead,
  offerShown,
  sortCodes,
  waiverTicks,
  type CheckoutPayment,
  type CodeIds,
  type CodeLimiter,
  type SortedCode,
} from './checkout-quote'
import { GIFT_CARD_KEY_SQL } from './gift-card-code'
import { loadBasketFactsWith, type BasketFacts } from './load-basket'
import { priceFromFacts, type PriceBasketOptions } from './price-basket'

/**
 * Who is asking. Null: the public route (nobody signed in: public prices, no credits, a members-only event refused).
 * Otherwise the customer the token names (never the body's: the input has no customer field).
 */
export type BagCustomer = string | null

// --- The website's ids. Sanity's, but a session's (Wayne, 29 Nov): one read turns them into the database's.

interface BagIds {
  variants: Array<{ product: string; size: string | null; id: string }>
  addons: Array<{ sanity: string; id: string }>
  events: Array<{ sanity: string; id: string }>
  plan_id: string | null
  pass_type_id: string | null
  gift_card_types: Array<{
    sanity: string
    id: string
    active: boolean
    custom_amount_enabled: boolean
    custom_amount_min: string | null
    custom_amount_max: string | null
    presets: Array<{ id: string; amount: string }>
  }>
  /**
   * WQ120 (W89d2 S1): the signed-in customer has a live membership, `active` or `past_due` (a renewal failing, its
   * subscription still live in Stripe), its last day not passed. Online only: the basket's own `has_active_membership`
   * (member prices, load-basket.ts) counts `active` alone and is unchanged.
   */
  has_live_membership: boolean
  /**
   * W90a3 (WQ150): the signed-in customer holds a live pass: not expired (London), with a session left. A pass with every
   * session used is finished, so it no longer hides the checkout's offer.
   */
  has_live_pass: boolean
  /**
   * W89b: what the checkout shows of the signed-in customer: whether a date of birth is held (never asked again,
   * backend log 10), and their saved card. Null for a guest.
   */
  customer: { date_of_birth: string | null; saved_card_brand: string | null; saved_card_last4: string | null } | null
}

/** W89b: the ids read with the codes typed (checkout-quote.ts). */
export type BagIdsWithCodes = BagIds & CodeIds

/**
 * W89d2 (S1): the membership statuses WQ120 counts, as the card steps do (a failing renewal's subscription is still live
 * in Stripe, and Stripe's next retry would bill it beside a second membership).
 */
const LIVE_STATUSES_SQL = `(${LIVE_MEMBERSHIP_STATUSES.map((status) => `'${status}'`).join(', ')})`

const IDS_SQL = `
SELECT
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('product', p.sanity_product_id, 'size', pv.size, 'id', pv.id)), '[]'::jsonb)
   FROM product_variants pv JOIN products p ON p.id = pv.product_id WHERE p.sanity_product_id = ANY($1::text[])) AS variants,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('sanity', a.sanity_addon_id, 'id', a.id)), '[]'::jsonb)
   FROM addons a WHERE a.sanity_addon_id = ANY($2::text[])) AS addons,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('sanity', e.sanity_event_id, 'id', e.id)), '[]'::jsonb)
   FROM events e WHERE e.sanity_event_id = ANY($3::text[])) AS events,
  (SELECT mp.id FROM membership_plans mp WHERE mp.sanity_plan_id = $4::text) AS plan_id,
  (SELECT spt.id FROM session_pass_types spt WHERE spt.sanity_pass_type_id = $5::text) AS pass_type_id,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'sanity', gt.sanity_gift_card_type_id, 'id', gt.id, 'active', gt.active,
            'custom_amount_enabled', gt.custom_amount_enabled,
            'custom_amount_min', gt.custom_amount_min::text, 'custom_amount_max', gt.custom_amount_max::text,
            'presets', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', gp.id, 'amount', gp.amount::text) ORDER BY gp.amount), '[]'::jsonb)
                        FROM gift_card_presets gp WHERE gp.gift_card_type_id = gt.id AND gp.active))), '[]'::jsonb)
   FROM gift_card_types gt WHERE gt.sanity_gift_card_type_id = ANY($6::text[])) AS gift_card_types,
  EXISTS (
    SELECT 1 FROM customer_memberships cm
    WHERE cm.customer_id = $7::uuid AND cm.subscription_status IN ${LIVE_STATUSES_SQL}
      AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (now() AT TIME ZONE 'Europe/London')::date)) AS has_live_membership,
  EXISTS (
    SELECT 1 FROM customer_session_passes csp
    WHERE csp.customer_id = $7::uuid AND csp.sessions_remaining > 0
      AND csp.expiry_date >= (now() AT TIME ZONE 'Europe/London')::date) AS has_live_pass,
  (SELECT jsonb_build_object('date_of_birth', c.date_of_birth::text, 'saved_card_brand', c.saved_card_brand, 'saved_card_last4', c.saved_card_last4)
   FROM customers c WHERE c.id = $7::uuid) AS customer,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', g.code, 'id', g.id)), '[]'::jsonb)
   FROM gift_cards g WHERE ${GIFT_CARD_KEY_SQL} = ANY($8::text[])) AS gift_card_codes,
  (SELECT COALESCE(jsonb_agg(DISTINCT upper(pc.code)), '[]'::jsonb)
   FROM promo_codes pc WHERE upper(pc.code) = ANY($8::text[])) AS promo_codes
`

/**
 * An id no row has, for a Sanity id the database doesn't know: the rule then refuses the line with its own reason
 * (not found), on the line it was sent on. One per kind and place, so two unknown events are never "the same event".
 */
const unknownId = (kind: number, index: number): string => `ffffffff-ffff-4fff-bfff-${String(kind).padStart(4, '0')}${String(index).padStart(8, '0')}`
const UNKNOWN = { variant: 1, addon: 2, event: 3, plan: 4, pass: 5, giftCardType: 6 } as const

// --- The same one facts read, with what only the bag needs (W86a plan 6: one statement for the prices).

export interface BagSessionExtra {
  position: number
  starts_at: string
  minutes: number
  booking_type: 'public' | 'private' | null
  state: OnlineSessionState
  spots_left: number
  prices: GroupPrice[]
}
export interface BagExtras {
  bag_sessions: BagSessionExtra[] | null
  /**
   * W89c: and whether the event has a waiver of its own (the checkout's Event Waiver tick, W89a plan L14). W90d4
   * (WQ178): and whether it asks for the Sauna & Cold Plunge Disclaimer (`needs_disclaimer`, the event's own switch).
   */
  bag_events: Array<{ position: number; starts_at: string; has_extra_waiver: boolean; needs_disclaimer: boolean }> | null
  /** W89d2 (S1): WQ120's flag (BagIds' `has_live_membership`), read again in T1 under the customer's lock. */
  has_live_membership: boolean
}

/**
 * Each session's online state (WQ66, the one rule), its start and length; each event's start (W89c: and whether it has
 * a waiver of its own). Exported for the website's order (website-order.ts), which asks the same rule again at Pay.
 * W89d2 (S1): and WQ120's live membership, for T1 to ask again under the customer's lock (`$1` is the customer).
 */
export const BAG_EXTRA_SQL = `,
  (SELECT jsonb_agg(jsonb_build_object(
            'position', bk.position,
            'starts_at', ${londonIso('s.start_time')},
            'minutes', (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int,
            'booking_type', st.booking_type,
            'state', ${onlineSessionStateSql('s', 'st')},
            'spots_left', ${SPOTS_LEFT_SQL},
            'prices', ${GROUPS_SQL}))
   FROM bk JOIN sessions s ON s.id = bk.session_id JOIN service_types st ON st.id = s.service_type_id) AS bag_sessions,
  (SELECT jsonb_agg(jsonb_build_object('position', x.position, 'starts_at', ${londonIso('e.starts_at')}, 'has_extra_waiver', e.has_extra_waiver, 'needs_disclaimer', e.needs_disclaimer))
   FROM jsonb_to_recordset($13::jsonb) AS x(position int, event_id uuid, places int, holder boolean)
   JOIN events e ON e.id = x.event_id) AS bag_events,
  EXISTS (
    SELECT 1 FROM customer_memberships cm
    WHERE cm.customer_id = $1::uuid AND cm.subscription_status IN ${LIVE_STATUSES_SQL}
      AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= (SELECT today FROM london))) AS has_live_membership`

// --- Money

const text = (amount: number): string => (Math.round(amount * 100) / 100).toFixed(2)
const pence = (money: string): number => Math.round(Number(money) * 100)
/** W88 (WQ122): prices added in whole pence, as text; null with none to add (no guests). */
const together = (amounts: readonly number[]): string | null =>
  amounts.length === 0 ? null : text(amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100)

/**
 * W90a2 (WQ148): a booking's figure: the credits used on it (each seat a membership or pass covers, and each add-on an
 * add-on credit covers, by its quantity) and the money paid on it (the paid seats or the private price, and every
 * add-on's charge), added in whole pence, before the discount.
 */
function bookingFigure(priced: BasketQuoteOutput['bookings'][number] | undefined): BagBookingAnswer['figure'] {
  if (!priced) return { credits: 0, money: '0.00' }
  const seatCredits = priced.bookingType === 'public' ? priced.seats.filter((seat) => seat.payBy !== 'paid').length : 0
  const addOnCredits = priced.addons.filter((addon) => addon.redemptionSource === 'membership_credit').reduce((sum, addon) => sum + addon.quantity, 0)
  const money = Math.round(priced.price * 100) + priced.addons.reduce((sum, addon) => sum + Math.round(addon.charged * 100), 0)
  return { credits: seatCredits + addOnCredits, money: text(money / 100) }
}

// --- The basket

export interface Mapped {
  basket: BasketQuoteInput
  /** A gift card refused before pricing (its amount, WQ63), by its place in the bag. */
  giftCardProblems: Map<number, BagProblem>
  /** Where each gift card sent sits in the basket (null: refused before pricing). */
  giftCardAt: Array<number | null>
  /** WQ120: the membership was left out because the customer already has one. */
  alreadyAMember: boolean
}

const blankPeople = (n: number) => Array.from({ length: n }, () => ({ name: null, email: null, dateOfBirth: null }))

/** W89c: exported for the website's order (website-order.ts), so the order's basket is the quote's own. */
export function mapBag(input: BagQuoteInput, ids: BagIds, customer: BagCustomer, promoCode: string | null): Mapped {
  const checkout = input.mode === 'checkout'
  const addonId = (sanity: string, i: number) => ids.addons.find((row) => row.sanity === sanity)?.id ?? unknownId(UNKNOWN.addon, i)
  // W89b: Collect or Deliver, once for the order, in checkout mode (backend log 12). The bag keeps each line's own.
  const delivery = checkout ? (input.delivery ?? null) : null

  let addonCount = 0
  const bookings: BasketBooking[] = (input.bookings ?? []).map((line) => ({
    sessionId: line.session,
    guests: checkout && line.guests ? line.guests.map((g) => ({ name: g.name, email: g.email ?? null, dateOfBirth: g.dateOfBirth ?? null })) : blankPeople(line.people),
    // WQ112: the Worker chooses, always.
    redemptionSource: 'auto',
    // W89b (L17, WQ113): and chooses whether an add-on is a Herd member's credit.
    addons: (line.addOns ?? []).map((addOn) => ({ addonId: addonId(addOn.addOn, addonCount++), quantity: addOn.quantity, redemptionSource: 'auto' as const })),
    ...(line.guestsOver18Confirmed !== undefined ? { guestsOver18Confirmed: line.guestsOver18Confirmed } : {}),
    // W89b (backend log 1): the payer not attending.
    ...(line.accountHolderAttending === false ? { accountHolderAttending: false } : {}),
    ...(checkout && line.message?.trim() ? { specialRequests: line.message.trim() } : {}),
    lineId: line.lineId,
  }))

  const events: BasketEvent[] = (input.events ?? []).map((line, j) => {
    const holder = line.accountHolderAttending
    const people = checkout && line.attendees ? line.attendees : blankPeople(line.places)
    return {
      eventId: ids.events.find((row) => row.sanity === line.event)?.id ?? unknownId(UNKNOWN.event, j),
      attendees: people.map((person, i) => ({ name: person.name, email: person.email ?? null, dateOfBirth: person.dateOfBirth ?? null, isAccountHolder: holder && i === 0 })),
      accountHolderAttending: holder,
      ...(line.guestsOver18Confirmed !== undefined ? { guestsOver18Confirmed: line.guestsOver18Confirmed } : {}),
      lineId: line.lineId,
    }
  })

  const products: BasketProductLine[] = (input.products ?? []).map((line, i) => ({
    productVariantId: ids.variants.find((row) => row.product === line.product && row.size === line.size)?.id ?? unknownId(UNKNOWN.variant, i),
    quantity: line.quantity,
    // W89b: the order's choice decides a product that can go either way (one that can only go one way ignores it).
    fulfillmentChoice: delivery ? (delivery.method === 'deliver' ? 'shipping' : 'pickup') : (line.fulfillment ?? null),
    lineId: line.lineId,
  }))

  // A gift card's amount: a preset's on sale, else (a digital card only: W93d, WQ231) an Other amount by WQ63's rule
  // (whole pounds within the limits).
  const giftCardProblems = new Map<number, BagProblem>()
  const giftCards: BasketGiftCard[] = []
  const giftCardAt: Array<number | null> = []
  ;(input.giftCards ?? []).forEach((line, k) => {
    const type = ids.gift_card_types.find((row) => row.sanity === line.giftCard)
    const refuse = (problem: BagProblem) => {
      giftCardProblems.set(k, problem)
      giftCardAt.push(null)
    }
    if (type && !type.active) return refuse({ reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.gift_card })
    const common = {
      // W89b (W89a plan L15): a physical card follows the order's Collect or Deliver; the bag posts it (WQ96).
      fulfillmentMethod: line.format === 'physical' ? (delivery?.method === 'collect' ? 'pickup' : 'shipping') : 'digital',
      recipientName: line.recipient?.name ?? null,
      recipientEmail: line.recipient?.email ?? null,
      giftMessage: line.recipient?.message ?? null,
      lineId: line.lineId,
    }
    let card: BasketGiftCard
    if (!type) card = { ...common, giftCardTypeId: unknownId(UNKNOWN.giftCardType, k), amount: 0 }
    else {
      const preset = Number.isFinite(Number(line.amount)) ? type.presets.find((row) => pence(row.amount) === pence(line.amount)) : undefined
      if (preset) card = { ...common, giftCardPresetId: preset.id }
      else if (line.format === 'physical') {
        // W93d (WQ231): a physical card is only ever one of its type's amounts on sale. The gift card page offers it
        // no Other amount, so one that arrives with another (a bag filled before the rule, an amount since taken off
        // sale, a request the page didn't make) is refused before WQ63's rule is asked, and never in that rule's
        // words: there is no Other field for the customer to put right. Website only: the desk's rule
        // (price-basket.ts) is as it was.
        return refuse({ reason: 'amount_not_allowed', message: BAG_WORDS.amount_not_allowed.physical_gift_card })
      } else {
        const limits = otherAmountLimits(type.custom_amount_enabled, type.custom_amount_min, type.custom_amount_max)
        if (!limits) return refuse({ reason: 'amount_not_allowed', message: BAG_WORDS.amount_not_allowed.gift_card })
        const other = checkOtherAmount(line.amount, limits)
        if (!other.ok) return refuse({ reason: 'amount_not_allowed', message: other.message })
        card = { ...common, giftCardTypeId: type.id, amount: Number(other.amount) }
      }
    }
    giftCardAt.push(giftCards.length)
    giftCards.push(card)
  })

  // WQ120: online, a signed-in customer with a live membership (W89d2 S1: active, or its renewal failing) can't buy
  // another (the customer route only).
  const alreadyAMember = customer !== null && ids.has_live_membership && Boolean(input.membership)
  const membership = alreadyAMember ? null : input.membership
  const basket: BasketQuoteInput = {
    ...(customer !== null ? { customerId: customer } : {}),
    // Always the lists (sentAsLists): the website is a list-form basket (WQ113, WQ117, WQ119).
    bookings,
    events,
    giftCards,
    products,
    ...(membership ? { membershipPlanId: ids.plan_id ?? unknownId(UNKNOWN.plan, 0), membershipBillingFrequency: membership.billing } : {}),
    ...(input.sessionPass ? { sessionPassTypeId: ids.pass_type_id ?? unknownId(UNKNOWN.pass, 0) } : {}),
    // W89b: the discount code the codes found (checkout-quote.ts), or none.
    ...(promoCode ? { promoCode } : {}),
    // The bag's first choice is Standard; it only counts when something is posted.
    postageMethod: input.postageMethod ?? 'standard',
    // W89b: the address typed at checkout (WQ95), UK only.
    ...(delivery?.address
      ? {
          shippingAddress: {
            name: `${delivery.address.firstName.trim()} ${delivery.address.lastName.trim()}`.trim(),
            line1: delivery.address.line1,
            line2: delivery.address.line2 ?? null,
            city: delivery.address.city,
            postcode: delivery.address.postcode.trim().toUpperCase(),
            country: 'United Kingdom',
          },
        }
      : {}),
  }
  return { basket, giftCardProblems, giftCardAt, alreadyAMember }
}

// --- The rule's reasons, in the customer's words

const onLine = (problems: readonly BasketProblem[], kind: NonNullable<BasketProblem['line']>['kind'], index: number): BasketProblem | null =>
  problems.find((problem) => problem.line?.kind === kind && problem.line.index === index) ?? null

/** The rule's reasons that are a person's details, never the line's availability. W89c: exported for the order's refusals. */
export const DETAILS = new Set([
  'no_guests',
  'guest_name_required',
  'guest_dob_required',
  'guest_dob_invalid',
  'guest_under_18',
  'guests_over_18_not_confirmed',
  'event_places_invalid',
  'event_account_holder_invalid',
  'event_attendee_name_required',
  'event_attendee_dob_required',
  'event_attendee_dob_invalid',
  'event_attendee_under_18',
])

/** A booking's problem: the online rule's (first) or the order's own. W89c: exported for the order's refusals too. */
export function bookingWords(problem: BasketProblem, session: BagSessionExtra | null, people: number): BagProblem {
  const reason = problem.reason
  const spaces = session?.spots_left ?? 0
  const full = (): BagProblem => (spaces > 0 ? { reason: 'not_enough_spaces', message: BAG_WORDS.not_enough_spaces(spaces) } : { reason: 'session_full', message: BAG_WORDS.session_full })
  if (reason === 'online_full' || reason === 'insufficient_capacity') return full()
  if (reason === 'online_too_many' || reason === 'too_many_guests') {
    const most = session ? mostPeopleOnline(onlineOf(session)) : 0
    if (session?.booking_type === 'public' && spaces < people) return full()
    return most > 0 ? { reason: 'too_many_people', message: BAG_WORDS.too_many_people(most) } : { reason: 'session_unavailable', message: BAG_WORDS.session_unavailable }
  }
  if (reason === 'online_closed' || reason === 'session_already_started') return { reason: 'booking_closed', message: BAG_WORDS.booking_closed }
  if (reason === 'duplicate_day_booking') return { reason: 'already_booked_that_day', message: BAG_WORDS.already_booked_that_day }
  if (DETAILS.has(reason)) return { reason: 'details_needed', message: problem.message ?? BAG_WORDS.details_needed }
  if (reason.startsWith('addon_') || reason === 'invalid_addon_quantity') return { reason: 'addon_unavailable', message: BAG_WORDS.addon_unavailable }
  return { reason: 'session_unavailable', message: BAG_WORDS.session_unavailable }
}

export function eventWords(problem: BasketProblem, placesLeft: number | null): BagProblem {
  switch (problem.reason) {
    case 'event_full':
      return (placesLeft ?? 0) > 0 ? { reason: 'not_enough_places', message: BAG_WORDS.not_enough_places(placesLeft ?? 0) } : { reason: 'event_full', message: BAG_WORDS.event_full }
    case 'event_members_only':
      return { reason: 'members_only', message: BAG_WORDS.members_only }
    case 'event_not_released_yet':
      return { reason: 'not_released_yet', message: BAG_WORDS.not_released_yet }
    case 'event_started':
      return { reason: 'event_started', message: BAG_WORDS.event_started }
    case 'event_cancelled':
      return { reason: 'event_cancelled', message: BAG_WORDS.event_cancelled }
    case 'event_twice':
      return { reason: 'event_twice', message: BAG_WORDS.event_twice }
    default:
      if (DETAILS.has(problem.reason)) return { reason: 'details_needed', message: problem.message ?? BAG_WORDS.details_needed }
      return { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.event }
  }
}

export function productWords(problem: BasketProblem): BagProblem {
  if (problem.reason === 'insufficient_stock') {
    const left = problem.available ?? 0
    return left > 0 ? { reason: 'quantity_reduced', message: BAG_WORDS.quantity_reduced(left) } : { reason: 'sold_out', message: BAG_WORDS.sold_out }
  }
  if (problem.reason === 'product_price_not_set' && problem.message?.includes('member')) {
    return { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.members_only_product }
  }
  return { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.product }
}

export const onlineOf = (session: BagSessionExtra): OnlineSession => ({
  type: session.booking_type ?? 'public',
  state: session.state,
  spotsLeft: session.spots_left,
  prices: session.prices,
})

/** A refusal of the membership or the pass itself (not on sale, no price). W89d: exported for the order's refusals. */
export const isMembershipProblem = (problem: BasketProblem) => !problem.line && problem.reason.startsWith('membership_plan')
export const isPassProblem = (problem: BasketProblem) => !problem.line && problem.reason.startsWith('session_pass_type')

/** The bag's own problems: the promo, postage, an empty bag (only when nothing at all was sent). */
function bagProblems(quote: BasketQuoteOutput, sentAnything: boolean): BagProblem[] {
  return quote.problems.flatMap((problem): BagProblem[] => {
    if (problem.line || isMembershipProblem(problem) || isPassProblem(problem)) return []
    switch (problem.reason) {
      case 'promo_code_invalid':
        return [{ reason: 'promo_code', message: problem.message ?? BAG_WORDS.cannot_buy }]
      case 'empty_order':
        return sentAnything ? [] : [{ reason: 'empty_bag', message: BAG_WORDS.empty_bag }]
      // The address is the checkout's (W86a plan 6: the bag sends none).
      case 'shipping_address_required':
        return []
      case 'postage_settings_missing':
      case 'postage_method_required':
        return [{ reason: 'postage_unavailable', message: BAG_WORDS.postage_unavailable }]
      default:
        return [{ reason: 'cannot_buy', message: BAG_WORDS.cannot_buy }]
    }
  })
}

// --- The quote

/**
 * The bag priced, for `customer` (null: nobody signed in). Two reads: the website's ids, then the basket's one facts
 * statement (with each session's online state). Everything after is priceFromFacts on those facts: a line with a
 * problem is left out and the rest priced (lead call L6); a product short of stock is priced at what is left.
 */
export interface BagQuoteDeps {
  /** W89b (W89a plan 4): counts each code that is neither a discount code nor a gift card's against the caller. */
  codeLimiter?: CodeLimiter | null
  /**
   * W90a2 (WQ149): the Health & Safety page's version now (waiver-version.ts), for the checkout answer's `bookNow`. Asked
   * only for a signed-in order Book now could place at once (book-now.ts); none given, `bookNow` is always `checkout`.
   */
  waiverVersion?: (() => Promise<string | null>) | null
}

/**
 * The website's ids read (IDS_SQL): the Sanity ids sent to the database's, the codes typed, whether the customer has an
 * active membership, and (signed in) their date of birth and saved card. W89c: exported for the website's order, which
 * reads them the same way before its T1.
 */
export async function readBagIds(db: Queryable, input: Pick<BagQuoteInput, 'products' | 'giftCards' | 'bookings' | 'events' | 'membership' | 'sessionPass'>, customer: BagCustomer, typed: readonly string[]): Promise<BagIdsWithCodes> {
  const sent = {
    products: input.products ?? [],
    giftCards: input.giftCards ?? [],
    addOns: (input.bookings ?? []).flatMap((line) => line.addOns ?? []),
  }
  const [found] = await db.query<BagIdsWithCodes>(IDS_SQL, [
    [...new Set(sent.products.map((line) => line.product))],
    [...new Set(sent.addOns.map((line) => line.addOn))],
    [...new Set((input.events ?? []).map((line) => line.event))],
    input.membership?.membershipPlan ?? null,
    input.sessionPass?.sessionPass ?? null,
    [...new Set(sent.giftCards.map((line) => line.giftCard))],
    customer,
    codesToFind(typed),
  ])
  return found as BagIdsWithCodes
}

export async function quoteBag(db: Queryable, input: BagQuoteInput, customer: BagCustomer, deps: BagQuoteDeps = {}): Promise<BagQuoteOutput> {
  const checkout = input.mode === 'checkout'
  // W89b: the codes typed (checkout: the "Discount code or gift card" field; the bag: its promo code), looked up in the
  // same first read.
  const typed = checkout ? codesTyped(input) : codesTyped({ promoCode: input.promoCode })
  const ids = await readBagIds(db, input, customer, typed)
  const sorted = await sortCodes(typed, ids, deps.codeLimiter ?? null)
  const tooManyTries = sorted.some((row) => row.problem?.reason === 'too_many_tries')
  // The bag keeps W86e's promo code as typed (an unknown one is "does not exist"), unless past the limit.
  const promo = checkout ? discountCode(sorted) : tooManyTries ? null : input.promoCode?.trim() || null
  const mapped = mapBag(input, ids, customer, promo)
  // The gift cards typed are read with the facts (their balances), though the basket is first priced without them.
  const cardIds = giftCardIdsToRead(sorted)
  const factsBasket: BasketQuoteInput = cardIds.length > 0 ? { ...mapped.basket, payment: { giftCards: cardIds.map((giftCardId) => ({ giftCardId, amount: 0 })) } } : mapped.basket
  const facts = await loadBasketFactsWith<BagExtras>(db, factsBasket, BAG_EXTRA_SQL)

  // WQ66: the online booking rule, asked again for every booking.
  const sessionAt = (i: number): BagSessionExtra | null => facts.bag_sessions?.find((row) => row.position === i) ?? null
  const online: BasketProblem[] = (input.bookings ?? []).flatMap((line, i) => {
    const session = sessionAt(i)
    const refused = session ? onlineBookingRefusal(onlineOf(session), line.people) : null
    return refused ? [{ stage: 'booking' as const, reason: `online_${refused}`, line: lineRef('booking', i, line.lineId) }] : []
  })
  const options: PriceBasketOptions = {
    allowPriceOverrides: false,
    leaveOutFlagged: true,
    listForm: true,
    // W89b: never on a line: in checkout mode the details are the checkout's fields (checkoutFields), all of them,
    // and a missing name never takes a booking out of the totals while the customer is typing.
    checkGuestDetails: false,
    lineProblems: online,
    // W89b (WQ129): the Payment section's ticks; the bag allows every kind.
    ...(checkout && input.credits ? { creditsAllowed: input.credits } : {}),
  }
  const first = priceFromFacts(mapped.basket, facts, options)

  // Products with a problem are left out (or, short of stock, lowered to what is left), and the rest is priced again
  // from the same facts.
  let changed = false
  const productAt: Array<number | null> = []
  const products: BasketProductLine[] = []
  ;(mapped.basket.products ?? []).forEach((line, i) => {
    const problem = onLine(first.problems, 'product', i)
    const quantity = !problem ? line.quantity : problem.reason === 'insufficient_stock' ? (problem.available ?? 0) : 0
    if (quantity !== line.quantity) changed = true
    productAt.push(quantity > 0 ? products.length : null)
    if (quantity > 0) products.push({ ...line, quantity })
  })
  // A gift card, a membership or a pass the rule refuses is never in its lines or totals (priced at nothing): only its
  // words are needed.
  const membershipRefused = first.problems.find(isMembershipProblem) ?? null
  const passRefused = first.problems.find(isPassProblem) ?? null
  const kept: BasketQuoteInput = changed ? { ...mapped.basket, products } : mapped.basket
  const unpaid = changed ? priceFromFacts(kept, facts, options) : first
  if (!checkout) {
    const bag = answer(input, { mapped, facts, first, quote: unpaid, productAt, membershipRefused, passRefused, sessionAt })
    return tooManyTries ? { ...bag, problems: [...bag.problems, { reason: 'promo_code', message: CODE_WORDS.too_many_tries }] } : bag
  }

  // W89b (W89a plan L7): the website's payment order on what is due: the store credit chosen, then the gift cards in
  // the order typed, then the card. Priced once more from the same facts with them, so the totals are the rule's.
  const balance = customer !== null && facts.customer ? Number(facts.customer.store_credit_balance) : null
  const payment = choosePayment({
    sorted,
    cards: facts.redeemed_gift_cards,
    today: facts.today,
    due: unpaid.totals.amountDue,
    balance,
    chosen: customer !== null ? (input.storeCredit?.amount ?? null) : null,
  })
  const parts = {
    ...(payment.storeCredit > 0 ? { storeCredit: { amount: payment.storeCredit } } : {}),
    ...(payment.giftCards.length > 0 ? { giftCards: payment.giftCards } : {}),
  }
  const quote = Object.keys(parts).length > 0 ? priceFromFacts({ ...kept, payment: parts }, facts, { ...options, paymentChosenLater: true }) : unpaid
  const bag = answer(input, { mapped, facts, first, quote, productAt, membershipRefused, passRefused, sessionAt })
  // W90a3: each kind of credit priced as the only one ticked, from the same facts, for its row's `covers`.
  const alone = (kind: CreditKind): BasketQuoteOutput => priceFromFacts(kept, facts, { ...options, creditsAllowed: { membership: kind === 'membership', sessionPass: kind === 'sessionPass', addOns: kind === 'addOns' } })
  const priced: BagQuoteOutput = { ...bag, checkout: checkoutAnswer(input, { customer, ids, facts, quote, alone, due: unpaid.totals.amountDue, balance, payment, sorted, mapped }) }
  // W90a2 (WQ149): whether the booking panel's Book now places this order at once (book-now.ts).
  const bookNow = await bookNowWay(db, { input, quote: priced, customer, dateOfBirthHeld: Boolean(ids.customer?.date_of_birth), waiverVersion: deps.waiverVersion ?? null })
  return bookNow === 'direct' && priced.checkout ? { ...priced, checkout: { ...priced.checkout, bookNow } } : priced
}

// --- W89b: the checkout's own answer (W89a plan 2.3)

interface CheckoutParts {
  customer: BagCustomer
  ids: BagIdsWithCodes
  facts: BasketFacts & BagExtras
  quote: BasketQuoteOutput
  /** W90a3: the order priced with only that kind of credit ticked (the same facts, no payment parts). */
  alone: (kind: CreditKind) => BasketQuoteOutput
  /** What the order takes before store credit and gift cards. */
  due: number
  balance: number | null
  payment: CheckoutPayment
  sorted: readonly SortedCode[]
  mapped: Mapped
}

const asPence = (amount: number): number => Math.round(amount * 100)

function checkoutAnswer(input: BagQuoteInput, parts: CheckoutParts): BagCheckoutAnswer {
  const { customer, ids, facts, quote, payment } = parts
  const signedIn = customer !== null
  const bookingsKept = quote.bookings.map((booking, i) => ({ booking, line: input.bookings?.[i] })).filter(({ booking }) => !booking.leftOut)
  const attending = (line: { accountHolderAttending?: boolean | undefined } | undefined) => line?.accountHolderAttending !== false
  const eventsKept = quote.events.map((event, j) => ({ event, line: input.events?.[j] })).filter(({ event }) => !event.leftOut)
  const membershipLine = quote.lines.find((line) => line.kind === 'membership') ?? null
  const buying = Boolean(input.membership) || Boolean(input.sessionPass)

  // --- Delivery (backend log 12; WQ95, WQ96)
  const variants = new Map((facts.variants ?? []).map((row) => [row.id, row]))
  const sentProducts = parts.mapped.basket.products ?? []
  const either = sentProducts.some((line) => variants.get(line.productVariantId)?.fulfillment_method === 'both') || (input.giftCards ?? []).some((card) => card.format === 'physical')
  const posted = quote.postage !== null
  const collected =
    sentProducts.some((line) => {
      const method = variants.get(line.productVariantId)?.fulfillment_method
      return method === 'pickup' || (method === 'both' && line.fulfillmentChoice !== 'shipping')
    }) || (parts.mapped.basket.giftCards ?? []).some((card) => card.fulfillmentMethod === 'pickup')
  const settings = facts.postage
  const shipped = asPence(quote.postage?.shippedValue ?? 0)
  const threshold = settings ? asPence(Number(settings.free_shipping_threshold)) : 0
  const options: BagCheckoutAnswer['delivery']['options'] =
    posted && settings
      ? [
          { method: 'standard', amount: threshold > 0 && shipped >= threshold ? '0.00' : Number(settings.standard_price).toFixed(2) },
          { method: 'express', amount: Number(settings.express_price).toFixed(2) },
        ]
      : []

  // --- Contact (WQ131): a guest gives their name where no other section asks for it. W90d3 (WQ181): the buyer of a
  // membership or pass gives their own details only when no place of theirs in the order has them (`buyerOwes`): one
  // who attends a session or an event kept in the order gave them there. W90d7 (WQ182): the page asks them in Contact.
  const attendsSomething = bookingsKept.some(({ line }) => attending(line)) || eventsKept.some(({ line }) => line?.accountHolderAttending === true)
  const nameAskedElsewhere = posted || attendsSomething || buying
  const dateOfBirthHeld = Boolean(ids.customer?.date_of_birth)
  const owes = buyerOwes({ buying, attends: attendsSomething, signedIn, dateOfBirthHeld })
  const contact = {
    nameNeeded: !signedIn && !nameAskedElsewhere,
    dateOfBirthNeeded: owes.dateOfBirth,
  }

  // --- The membership offer (WQ130, backend log 23; WQ150 tightens it): a public session the customer attends, and no
  // live membership (WQ120; W89d2 S1: a failing one too) or live pass at all, whatever it has left or could cover here.
  // With neither, nothing of theirs can cover the session, so its seat is paid. W90d3 (WQ181): never for a membership
  // or pass already in the bag, but one chosen in the offer itself (`offerShown`; W90d7, WQ182: no other exception).
  const attendsPublic = bookingsKept.some(({ booking, line }) => booking.bookingType === 'public' && attending(line))
  const offerable = !ids.has_live_membership && !ids.has_live_pass && attendsPublic
  const membershipOffer = { show: offerShown({ buying, chosenInOffer: buying && input.offerChosen === true, offerable }) }

  // --- Credits (WQ129): per kind the customer has, what this order uses and what is left. W90a3: and whether the kind,
  // ticked alone, would cover something here (`covers`), so the page greys a ticked kind only when it can't be used.
  // W90d4 (WQ185): and no row at all for a kind the order holds nothing for (`creditRowsShown`): a session credit with
  // no public session kept in the order, an add-on credit with no session booking kept in it.
  const rows = creditRows(input, facts, quote)
  const shown = creditRowsShown({ publicSessions: bookingsKept.filter(({ booking }) => booking.bookingType === 'public').length, sessionBookings: bookingsKept.length })
  const covers = (kind: CreditKind) => (creditRows(input, facts, parts.alone(kind))[kind]?.used ?? 0) > 0
  const withCovers = (kind: CreditKind) => {
    const row = shown[kind] ? rows[kind] : null
    return row ? { ...row, covers: row.used > 0 || covers(kind) } : null
  }
  const membership = withCovers('membership')
  const sessionPass = withCovers('sessionPass')
  const addOns = withCovers('addOns')

  // --- Payment
  const storeCredit =
    signedIn && parts.balance !== null && parts.balance > 0
      ? {
          available: parts.balance.toFixed(2),
          used: payment.storeCredit.toFixed(2),
          most: (Math.min(Math.floor(parts.balance * 100 + 1e-6), Math.max(0, asPence(parts.due))) / 100).toFixed(2),
        }
      : null
  const discount = discountProblem(quote.problems)
  const codes = payment.codes.map((row) =>
    row.kind === 'discount' && row.problem === null
      ? discount
        ? { ...row, problem: discount }
        : { ...row, used: (quote.promo?.discountTotal ?? 0).toFixed(2) }
      : row
  )
  const toPay = quote.totals.toCollect.reader
  const plan = facts.plan
  const billing = input.membership?.billing ?? 'monthly'
  const membershipTerms =
    membershipLine && plan
      ? {
          today: quote.totals.membershipToPay.toFixed(2),
          recurring: membershipLine.unitPrice.toFixed(2),
          billing,
          renewsFrom: addMonthsToIsoDate(facts.today, billing === 'yearly' ? 12 : 1),
          minimumMonths: billing === 'monthly' ? MINIMUM_TERM_MONTHS : null,
        }
      : null

  const fields = checkoutFields(input, {
    signedIn,
    dateOfBirthHeld,
    // The buyer's name: in Contact (WQ131), and for a guest buying a membership or pass who attends nothing in the
    // order (W90d3: one who attends gave it on their own place; W90d7: asked in Contact too).
    nameNeeded: contact.nameNeeded || owes.name,
    dateOfBirthNeeded: owes.dateOfBirth,
    addressRequired: posted,
    bookingLeftOut: quote.bookings.map((booking) => booking.leftOut),
    eventLeftOut: quote.events.map((event) => event.leftOut),
    today: facts.today,
  })
  if (payment.storeCreditInvalid) fields.push({ path: 'storeCredit.amount', reason: 'invalid', message: fieldWords('invalid', 'storeCredit') })
  const waivers = orderWaiverTicks(input, facts, { booking: (i) => !(quote.bookings[i]?.leftOut ?? true), event: (j) => !(quote.events[j]?.leftOut ?? true) })

  return {
    contact,
    delivery: { choice: either, posted, collected, addressRequired: posted, options },
    membershipOffer,
    credits: { membership, sessionPass, addOns },
    storeCredit,
    codes,
    giftCardsUsed: payment.giftCards.reduce((sum, card) => sum + card.amount, 0).toFixed(2),
    toPay: toPay.toFixed(2),
    cardNeeded: asPence(toPay) > 0 || membershipLine !== null,
    savedCard: signedIn && ids.customer?.saved_card_last4 ? { brand: ids.customer.saved_card_brand, last4: ids.customer.saved_card_last4 } : null,
    membershipTerms,
    fields,
    // W90d4 (WQ178): Confirm's waiver ticks, for the sessions and events kept in the order. W90d5 (S1): and the events
    // whose own waiver the Event Waiver tick accepts, for its popup to show.
    ticks: { safety: waivers.safety, eventWaiver: waivers.eventWaiver },
    eventWaivers: waivers.eventWaivers,
    // W90a2 (WQ149): `direct` only once book-now.ts has said so (quoteBag).
    bookNow: 'checkout',
  }
}

/**
 * W90d4 (WQ178): Confirm's waiver ticks for an order (`waiverTicks`, checkout-quote.ts), from the bag as sent and the
 * facts read: the sessions and events kept in it (`kept`, by their place in the bag) that the customer attends. An
 * event the read holds nothing for asks the disclaimer (the safe side). Exported for the order (website-order.ts),
 * which keeps every line.
 *
 * W90d5 (the W90d4 review's S1): and `eventWaivers`, the events whose own waiver the Event Waiver tick accepts, from
 * the same events the tick is asked for: their Sanity ids as the bag sends them, each once, in the bag's order. The
 * checkout's popup for that tick shows each one's Extra Waiver (the quote's `eventWaivers`).
 */
export function orderWaiverTicks(input: BagQuoteInput, facts: BagExtras, kept: { booking: (i: number) => boolean; event: (j: number) => boolean }): { safety: boolean; eventWaiver: boolean; eventWaivers: string[] } {
  const events = (input.events ?? []).flatMap((line, j) => {
    if (!kept.event(j) || line.accountHolderAttending !== true) return []
    const row = facts.bag_events?.find((one) => one.position === j)
    return [{ sanityEventId: line.event, needsDisclaimer: row?.needs_disclaimer !== false, hasOwnWaiver: row?.has_extra_waiver === true }]
  })
  return {
    ...waiverTicks({ attendsSession: (input.bookings ?? []).some((line, i) => kept.booking(i) && line.accountHolderAttending !== false), events }),
    eventWaivers: [...new Set(events.filter((event) => event.hasOwnWaiver).map((event) => event.sanityEventId))],
  }
}

/** The checkout's three kinds of credit, as its ticks name them (WQ129). */
export type CreditKind = 'membership' | 'sessionPass' | 'addOns'
type CreditRow = Omit<NonNullable<BagCheckoutAnswer['credits']['membership']>, 'covers'>

/**
 * WQ129: per kind the customer has (their own, or one bought here), what `quote` uses of it and what is left after it.
 * W90a3: asked of the checkout's quote and of the order priced with one kind alone (`covers`).
 */
function creditRows(input: BagQuoteInput, facts: BasketFacts & BagExtras, quote: BasketQuoteOutput): Record<CreditKind, CreditRow | null> {
  const bookingsKept = quote.bookings.filter((booking) => !booking.leftOut)
  const seats = bookingsKept.flatMap((booking) => booking.seats)
  const membershipLine = quote.lines.find((line) => line.kind === 'membership') ?? null
  const passLine = quote.lines.find((line) => line.kind === 'session_pass') ?? null
  const usedFrom = (kind: 'membership' | 'session_pass', id: string | null) => seats.filter((seat) => seat.creditFrom?.kind === kind && seat.creditFrom.id === id).length
  const own = facts.own_membership
  let membership: CreditRow | null = null
  if (own) {
    const used = usedFrom('membership', own.id)
    membership = own.is_unlimited
      ? { used, left: null, of: null, boughtHere: false }
      : { used, left: Math.max(0, (own.credits_remaining ?? 0) - used), of: own.credits_allocated ?? null, boughtHere: false }
  } else if (membershipLine && facts.plan) {
    const used = usedFrom('membership', null)
    const of = facts.plan.is_unlimited ? null : (facts.plan.sessions_included ?? 0)
    membership = { used, left: of === null ? null : Math.max(0, of - used), of, boughtHere: true }
  }
  const usablePasses = facts.pass_credits.filter((pass) => pass.sessions_remaining > 0 && pass.expiry_date >= facts.today)
  let sessionPass: CreditRow | null = null
  if (usablePasses.length > 0) {
    const used = usablePasses.reduce((sum, pass) => sum + usedFrom('session_pass', pass.id), 0)
    const left = usablePasses.reduce((sum, pass) => sum + pass.sessions_remaining, 0) - used
    sessionPass = { used, left: Math.max(0, left), of: usablePasses.length === 1 ? (usablePasses[0]?.sessions_included ?? null) : null, boughtHere: false }
  } else if (passLine && facts.pass_type) {
    const used = usedFrom('session_pass', null)
    const of = facts.pass_type.sessions_included ?? 0
    sessionPass = { used, left: Math.max(0, of - used), of, boughtHere: true }
  }
  let addOns: CreditRow | null = null
  // W92c2a (the W92c2 review's should-fix 4): the membership the Worker takes add-on credits from (its live Herd one with
  // the most to spend), which may not be the one the membership row above shows.
  const addonOwn = facts.own_addon_membership
  if (addonOwn?.is_herd) {
    const used = bookingsKept.reduce((sum, booking) => sum + booking.addons.filter((addon) => addon.redemptionSource === 'membership_credit').reduce((inner, addon) => inner + addon.quantity, 0), 0)
    // W92c2 (WQ201): the period's own are spent first, then bonus. `left`: the period's own after this order; `bonus`:
    // the bonus left after it, when there is some.
    const fromPeriod = Math.min(used, Math.max(0, addonOwn.addon_credits_remaining))
    const bonusLeft = Math.max(0, addonOwn.bonus_addon_credits - (used - fromPeriod))
    // `of`: the plan's monthly allowance ("1/1 available this month"); none when the plan gives none (bonus credits only).
    addOns = {
      used,
      left: Math.max(0, addonOwn.addon_credits_remaining - fromPeriod),
      of: addonOwn.addons_included ? addonOwn.addons_included : null,
      boughtHere: false,
      ...(bonusLeft > 0 ? { bonus: bonusLeft } : {}),
    }
  } else if (membershipLine && facts.plan && input.membership?.billing === 'yearly' && (facts.plan.addons_included ?? 0) > 0) {
    // W89d (WQ141): a yearly membership bought here is Herd from day one, so its add-on credits are this order's too.
    const of = facts.plan.addons_included ?? 0
    const used = bookingsKept.reduce(
      (sum, booking) => sum + booking.addons.filter((addon) => addon.redemptionSource === 'membership_credit' && addon.membershipId === null).reduce((inner, addon) => inner + addon.quantity, 0),
      0
    )
    addOns = { used, left: Math.max(0, of - used), of, boughtHere: true }
  }
  return { membership, sessionPass, addOns }
}

interface Priced {
  mapped: Mapped
  facts: BasketFacts & BagExtras
  first: BasketQuoteOutput
  quote: BasketQuoteOutput
  productAt: Array<number | null>
  membershipRefused: BasketProblem | null
  passRefused: BasketProblem | null
  sessionAt: (i: number) => BagSessionExtra | null
}

function answer(input: BagQuoteInput, priced: Priced): BagQuoteOutput {
  const { mapped, facts, first, quote, productAt, sessionAt } = priced
  const lineOf = (key: string) => quote.lines.find((line) => line.key === key) ?? null

  const bookings = (input.bookings ?? []).map((line, i): BagBookingAnswer => {
    const priced = quote.bookings[i]
    const session = sessionAt(i)
    const problem = onLine(quote.problems, 'booking', i)
    return {
      lineId: line.lineId,
      session: line.session,
      startsAt: session?.starts_at ?? null,
      minutes: session?.minutes ?? null,
      bookingType: priced?.bookingType ?? null,
      band: priced?.band?.name ?? null,
      people: line.people,
      seats:
        priced?.bookingType === 'public'
          ? priced.seats.map((seat) => ({
              who: seat.kind === 'account_holder' ? ('you' as const) : ('guest' as const),
              payBy: seat.payBy,
              price: seat.payBy === 'paid' ? text(seat.unitPrice ?? 0) : '0.00',
              creditFrom: seat.creditFrom ? { kind: seat.creditFrom.kind, boughtHere: seat.creditFrom.id === null } : null,
            }))
          : [],
      addOns: (priced?.addons ?? []).map((addon, k) => ({
        addOn: line.addOns?.[k]?.addOn ?? '',
        name: addon.name,
        quantity: addon.quantity,
        charged: text(addon.charged),
      })),
      price: text(priced?.price ?? 0),
      // WQ122: the guests' seats (a guest always pays, by the seat's own price; a private booking has none).
      guestsPrice:
        priced?.bookingType === 'public'
          ? together(priced.seats.filter((seat) => seat.kind !== 'account_holder').map((seat) => (seat.payBy === 'paid' ? (seat.unitPrice ?? 0) : 0)))
          : null,
      discount: text(priced?.discount ?? 0),
      figure: bookingFigure(priced),
      leftOut: priced?.leftOut ?? true,
      problem: problem ? bookingWords(problem, session, line.people) : null,
    }
  })

  const events = (input.events ?? []).map((line, j): BagEventAnswer => {
    const priced = quote.events[j]
    const eventFacts = facts.events[j] ?? null
    const placesLeft = eventFacts?.places_left === null || eventFacts?.places_left === undefined ? null : Math.max(0, eventFacts.places_left)
    const problem = onLine(quote.problems, 'event', j)
    return {
      lineId: line.lineId,
      event: line.event,
      startsAt: facts.bag_events?.find((row) => row.position === j)?.starts_at ?? null,
      places: (priced?.places ?? []).map((place) => ({
        who: place.attendeeType === 'account_holder' ? ('you' as const) : ('guest' as const),
        priceLevel: place.priceLevel,
        price: text(place.unitPrice),
        publicPrice: eventFacts?.price_public ? text(Number(eventFacts.price_public)) : null,
      })),
      price: text(priced?.listTotal ?? 0),
      // WQ122: every place but the account holder's, each at its own price.
      guestsPrice: together((priced?.places ?? []).filter((place) => place.attendeeType !== 'account_holder').map((place) => place.unitPrice)),
      discount: text(priced?.discount ?? 0),
      // W90a2 (WQ148): an event takes no credits; its figure is its places' money (as `price`).
      figure: { credits: 0, money: text(priced?.listTotal ?? 0) },
      placesLeft,
      leftOut: priced?.leftOut ?? true,
      problem: problem ? eventWords(problem, placesLeft) : null,
    }
  })

  const products = (input.products ?? []).map((line, i): BagProductAnswer => {
    const at = productAt[i] ?? null
    const kept = at === null ? null : lineOf(`product:${at}`)
    const before = onLine(first.problems, 'product', i)
    const after = at === null ? null : onLine(quote.problems, 'product', at)
    const problem = before ?? after
    const shown = first.lines.find((row) => row.key === `product:${i}`)
    return {
      lineId: line.lineId,
      product: line.product,
      size: line.size,
      quantity: kept?.quantity ?? 0,
      unitPrice: text(kept?.unitPrice ?? shown?.unitPrice ?? 0),
      lineTotal: text(kept?.lineTotal ?? 0),
      discount: text(kept?.discount ?? 0),
      available: kept !== null,
      leftOut: kept === null,
      problem: problem ? productWords(problem) : null,
    }
  })

  const giftCards = (input.giftCards ?? []).map((line, k): BagGiftCardAnswer => {
    // Its place in the basket (null: refused before pricing, by WQ63's rule or its type off sale).
    const at = mapped.giftCardAt[k] ?? null
    const refused = at === null ? null : onLine(quote.problems, 'gift_card', at)
    const kept = at === null || refused ? null : (quote.giftCards[at] ?? null)
    const early = mapped.giftCardProblems.get(k) ?? null
    return {
      lineId: line.lineId,
      giftCard: line.giftCard,
      format: line.format,
      amount: text(kept?.amount ?? (Number.isFinite(Number(line.amount)) ? Number(line.amount) : 0)),
      leftOut: kept === null,
      problem: early ?? (refused ? { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.gift_card } : null),
    }
  })

  let membership: BagMembershipAnswer | null = null
  if (input.membership) {
    const kept = lineOf('membership')
    const problem: BagProblem | null = mapped.alreadyAMember
      ? { reason: 'already_a_member', message: BAG_WORDS.already_a_member }
      : priced.membershipRefused || !kept
        ? { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.membership }
        : null
    const plan = facts.plan
    membership = {
      membershipPlan: input.membership.membershipPlan,
      billing: input.membership.billing,
      price: text(kept?.unitPrice ?? 0),
      discount: text(kept?.discount ?? 0),
      renewsOn: addMonthsToIsoDate(facts.today, input.membership.billing === 'yearly' ? 12 : 1),
      creditsUsable: kept !== null && plan !== null && (plan.is_unlimited || (plan.sessions_included ?? 0) > 0),
      leftOut: kept === null,
      problem,
    }
  }

  let sessionPass: BagSessionPassAnswer | null = null
  if (input.sessionPass) {
    const kept = lineOf('session_pass')
    const passType = facts.pass_type
    sessionPass = {
      sessionPass: input.sessionPass.sessionPass,
      price: text(kept?.unitPrice ?? 0),
      discount: text(kept?.discount ?? 0),
      sessions: passType?.sessions_included ?? 0,
      expiresOn: addMonthsToIsoDate(facts.today, passType?.expiry_months ?? 12),
      leftOut: kept === null,
      problem: priced.passRefused || !kept ? { reason: 'not_on_sale', message: BAG_WORDS.not_on_sale.session_pass } : null,
    }
  }

  const postage = quote.postage
  const threshold = facts.postage ? Number(facts.postage.free_shipping_threshold) : 0
  const sentAnything =
    (input.bookings ?? []).length + (input.events ?? []).length + (input.products ?? []).length + (input.giftCards ?? []).length > 0 || Boolean(input.membership) || Boolean(input.sessionPass)
  return {
    bookings,
    events,
    products,
    giftCards,
    membership,
    sessionPass,
    totals: {
      creditsUsed: { sessions: quote.totals.creditsUsed.sessions },
      subtotal: text(quote.totals.orderTotal - (postage?.amount ?? 0)),
      postage: postage?.method ? { method: postage.method, amount: text(postage.amount), freeOver: threshold > 0 ? text(threshold) : null } : null,
      promoDiscount: text(quote.totals.promoDiscount),
      total: text(quote.totals.amountDue),
    },
    problems: bagProblems(quote, sentAnything),
  }
}
