// Ported from backend/paddock/createOrder.ts: every sum and refusal it makes before money moves.
import 'server-only'
import type {
  BasketAddonLine,
  BasketBooking,
  BasketBookingAddon,
  BasketBookingQuote,
  BasketDelivery,
  BasketEvent,
  BasketEventQuote,
  BasketGiftCard,
  BasketGiftCardQuote,
  BasketLine,
  BasketLineRef,
  BasketPostage,
  BasketProblem,
  BasketProblemStage,
  BasketProductLine,
  BasketPromo,
  BasketQuoteInput,
  BasketQuoteOutput,
  PromoEligibleLine,
} from '@/contracts'
import type { Queryable } from '@/server/db'
import { spendable } from '@/server/rules/credits/addon-credits'
import { applyPromoCode } from '@/server/rules/promo/promo-codes'
import { amountLeftToPay, exceedsAmount, round2 } from './amounts'
import {
  bookingProblem,
  bookingPromoKeys,
  GIFT_CARD_SOURCE_REMOVED_MESSAGE,
  namedCover,
  PAID,
  priceBooking,
  type PricedBooking,
  type SeatOneCover,
} from './basket-booking'
import { checkEvent, eventFullProblem, eventPlaceKey, eventPromoLines, type PricedEvent } from './basket-event'
import { basketLists, basketShapeProblem, lineRef, sentAsLists, type BasketLists } from './basket-lists'
import { addonMemberPriced, addonPriceFor, addonPriceGap, variantMemberPriced, variantPriceFor, variantPriceGap } from './catalog-price'
import {
  ADDON_MEMBER_PRICE_ONLY_MESSAGE,
  ADDON_PRICE_NOT_SET_MESSAGE,
  EVENT_TWICE_MESSAGE,
  GIFT_CARD_USED_TWICE_MESSAGE,
  PASS_TYPE_NOT_SET_UP_MESSAGE,
  PRODUCT_MEMBER_PRICE_ONLY_MESSAGE,
  PRODUCT_PRICE_NOT_SET_MESSAGE,
} from './failure-messages'
import { loadBasketFacts, type BasketAddonFacts, type BasketFacts, type BasketMembershipCreditFacts, type BasketPassCreditFacts, type BasketVariantFacts } from './load-basket'
import { orderRefusal } from './order-refusal'

/**
 * The only place a basket's prices are added up: the staff quote now, and the order and the website
 * from W06 on, so a quote and the money taken can't differ. No staff or customer context in here:
 * the route decides what its caller may do and says so in `options`.
 *
 * Things that stop the basket come back in `problems`, not as errors, so a screen can show them.
 * The first is what createOrder would have refused with, so the checks run in its order.
 *
 * W03-decisions settled six differences from createOrder, and each is marked below:
 *   Q1, Q2: postage and standalone add-ons are paid before credit spills onto the membership.
 *   Q3: a membership and a pass in one buy-new basket are both real lines.
 *   Q4: a shipped gift card counts towards free postage.
 *   Q5: a buy-new booking keeps its delivery address and special requests.
 *   Q6: a promo discounts the paid seats of a buy-new booking (the server's rule, kept).
 * Q23 and Q24 changed createOrder too, so they are rules here and not differences:
 *   Q23: free postage is judged on the corrected price, never one sent without Manage pricing.
 *   Q24: a promo applies to a private booking, on its whole price.
 *
 * W86b (W86a plan 2 and 3, WQ110-WQ116): a basket holds lists of bookings, events and gift cards (bought and used),
 * and the rule only ever sees the lists (basket-lists.ts). Each section runs over its list in basket order, so a
 * basket of one of each is priced, and refused, exactly as before. Every line's problems are collected, each naming its
 * line; the first is still what the order refuses with. Across the lines:
 *   - session credits are shared: staff name each booking's source and a period, a pass or a plan bought here covers
 *     only as many bookings as it has sessions left; with `auto` the Worker gives credits to the earliest sessions
 *     first, from the customer's own membership, then their own passes (soonest to expire), then a membership or pass
 *     bought in this order (WQ112);
 *   - a membership bought in this order gives the member price on products and add-ons straight away (WQ113; add-on
 *     credits stay Herd-only), for a basket sent in list form until W86d (Wayne, 29 Nov);
 *   - one booking a day: the later of two on one day is refused (WQ116);
 *   - the promo's keys: the first booking and event keep today's, later ones are indexed (W86a lead call L4);
 *   - several gift cards used to pay, store credit first (WQ115).
 */

export interface PriceBasketOptions {
  /** Whether a line's sent price counts. Off, a sent price is ignored and the system price stands. */
  allowPriceOverrides?: boolean
  /**
   * W86b (W86a plan 3, lead call L6): the website's bag only (no route sets it yet). The bookings and events with a
   * problem are left out of the lines and totals, each answered `leftOut` with its problem, and the rest priced as a
   * basket of its own. The order never leaves anything out: the figure confirmed is the figure taken.
   */
  leaveOutFlagged?: boolean
  /**
   * W86b: whether the basket was sent in list form (basket-lists.ts, sentAsLists). Read from the basket when missing;
   * the order passes it, since T1 reads the lists turned back into single fields.
   */
  listForm?: boolean
  /**
   * W86e (W86a plan 6): whether the guests' and attendees' details are checked (names, the account holder's date of
   * birth, the 18+ tick). Off only for the website's bag, which has no details yet: their number is still checked.
   * Missing: on, as the staff quote and every order.
   */
  checkGuestDetails?: boolean
  /**
   * W86e: problems the caller found on bookings and events by a rule of its own (the website's online booking rule,
   * WQ66), each naming its line. Put first among the basket's problems, and with `leaveOutFlagged` their lines are left
   * out like any other flagged line. No staff route sets it.
   */
  lineProblems?: readonly BasketProblem[]
  /**
   * W89b (WQ129): the website's checkout ticks, one per kind of credit, "you may use these". Off, the Worker gives no
   * credit of that kind to an `auto` booking or add-on (the customer's own or one bought in this order); it still
   * chooses which sessions and which membership or pass (WQ112). Missing: every kind allowed. No staff route sets it.
   */
  creditsAllowed?: { membership: boolean; sessionPass: boolean; addOns: boolean }
  /**
   * W89b: the website's checkout quote, where the way to pay is chosen on the page after the quote: no method is asked
   * for, and a membership needs no card saved beforehand (it comes with the payment, W89c). No staff route sets it.
   */
  paymentChosenLater?: boolean
  /**
   * W89c (W89a plan L1, 3.3): the website's order, whose one way to pay is `website` (the customer's card in the browser):
   * the only method accepted with it, and refused (`invalid_payment_method`) on every other route, so no staff press
   * can place one. It takes the reader's one amount (the basket and a membership's first payment together, no invoice of
   * its own), and nothing left to pay is no refusal: the order is paid in T1. No staff route sets it.
   */
  websiteOrder?: boolean
}

/** W89b (WQ129): every kind of credit allowed (the staff routes, and the website before the customer unticks one). */
const ALL_CREDITS = { membership: true, sessionPass: true, addOns: true } as const

/**
 * W89b (W89a plan L17, WQ113): the add-ons the Worker chooses for (`auto`): the customer's own Herd membership's add-on
 * credits, while they allow them and the membership has enough for the whole line, in basket order, then paid. A
 * booking its payer doesn't attend draws no credit (backend log 1). Staff-named lines are as sent.
 *
 * W89d (WQ141): then a yearly membership bought in this order, which is Herd from day one: its add-on credits (the plan's
 * `addons_included`) cover add-ons in the same order, as its session credits cover sessions, after the customer's own
 * (WQ112's order; online a customer with an active membership can't buy another, WQ120, so it is one or the other). A
 * line given it names no membership (`membershipId` null: the one being bought), as a staff buy-new booking's add-on
 * credit does. A monthly one still waits for Herd (`newPlan` null).
 *
 * W92c2 (WQ201): the customer's own membership's add-on credits are its period's own and its bonus together (the order
 * spends the period's own first: credits/addon-credits.ts).
 *
 * W92c2a (the W92c2 review's should-fix 4): "their own Herd membership" is their live Herd membership with the most add-on
 * credits to spend (`own_addon_membership`), not the one whose session credits the bookings use: a customer holding a
 * newer membership that isn't Herd still spends the older Herd one's.
 *
 * W92lmn: also the choice for add-ons a customer adds to a booking they have (customer/booking-changes.ts).
 */
type ChosenAddonLine = Omit<BasketAddonLine, 'redemptionSource'> & { redemptionSource?: 'paid' | 'membership_credit' | undefined }

export function chooseAddonCredits(
  bookings: ReadonlyArray<Pick<BasketBooking, 'addons' | 'accountHolderAttending'>>,
  own: BasketFacts['own_addon_membership'],
  allowed: boolean,
  newPlan: { credits: number } | null
): ChosenAddonLine[][] {
  let left = own && own.is_herd && allowed ? spendable(own) : 0
  let newLeft = newPlan && allowed ? newPlan.credits : 0
  return bookings.map((booking) =>
    (booking.addons ?? []).map((line): ChosenAddonLine => {
      // A staff-named line is the same object as sent (nothing about it changes).
      if (line.redemptionSource !== 'auto') return line as ChosenAddonLine
      const attends = booking.accountHolderAttending !== false && line.quantity >= 1
      if (attends && own !== null && left >= line.quantity) {
        left -= line.quantity
        return { ...line, redemptionSource: 'membership_credit' as const, membershipId: own.id }
      }
      if (attends && newLeft >= line.quantity) {
        newLeft -= line.quantity
        return { ...line, redemptionSource: 'membership_credit' as const, membershipId: null }
      }
      return { ...line, redemptionSource: 'paid' as const, membershipId: null }
    })
  )
}

const money = (value: string): number => Number.parseFloat(value)

/**
 * W14 (W9-3, W7-7): whether an amount staff typed is whole pennies. A fraction of a penny is refused at
 * entry (the quote shows it as a problem and the order refuses it), never rounded: rounding gave three
 * different figures for one amount (W09 review L2).
 */
export function wholePennies(amount: number): boolean {
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6
}

export const SUB_PENNY_GIFT_CARD_MESSAGE = 'Enter the gift card amount in pounds and pence, with no more than two decimal places.'
export const SUB_PENNY_PAYMENT_MESSAGE = 'Enter the gift card and store credit amounts in pounds and pence, with no more than two decimal places.'
/** W58 (Q55): a press or quote that sends both the store credit choice and an amount: one or the other. */
export const STORE_CREDIT_CHOICE_CONFLICT_MESSAGE =
  'Send either the store credit choice (use it or not) or a store credit amount, not both. Reload the page and try again.'
/** W58 (Q55, W35 20): the store credit the order would take now isn't what the confirm line said. */
export const storeCreditChangedMessage = (now: number): string =>
  `The store credit this order uses has changed to £${now.toFixed(2)} (the customer's balance changed since the page loaded). Check it with the customer and confirm again.`

/**
 * The system prices (catalog-price.ts). An item with no price for this customer is refused below (W55a: none set at
 * all; W55b: a member price only, for a non-member), in the quote, the order and the website alike. The 0 here only
 * fills in the figures of a basket that is refused, so it is never charged.
 */
const addonSystemPrice = (addon: BasketAddonFacts, member: boolean): number => money(addonPriceFor(addon, member) ?? '0')

const variantSystemPrice = (variant: BasketVariantFacts, member: boolean): number => money(variantPriceFor(variant, member) ?? '0')

const STANDALONE_CREDIT_MESSAGE = 'An add-on credit can only pay for an add-on on a booking. Charge this add-on, or add it to the booking.'

const PRICE_REASON_MESSAGE =
  'A price on this order was changed from the system price — enter a reason for the price change (up to 200 characters) on that line before completing the order.'

interface PricedLine {
  system: number
  unitPrice: number
  /** Trimmed, and only when the price differs from the system price. */
  overrideReason: string | null
  needsReason: boolean
}

function priceLine(sent: number | undefined, system: number, reason: string | null | undefined, allowOverrides: boolean): PricedLine {
  const unitPrice = allowOverrides && sent !== undefined ? sent : system
  const differs = round2(unitPrice) !== round2(system)
  const trimmed = (reason ?? '').trim()
  return { system, unitPrice, overrideReason: differs && trimmed ? trimmed : null, needsReason: differs && !trimmed }
}

function isShipped(line: BasketProductLine, variant: BasketVariantFacts | undefined): boolean {
  const method = variant?.fulfillment_method
  return method === 'shipping' || (method === 'both' && line.fulfillmentChoice === 'shipping')
}

function normaliseAddress(input: BasketQuoteInput['shippingAddress']): BasketDelivery['address'] | null {
  if (!input) return null
  const trim = (value: string | null | undefined) => (value ?? '').trim()
  return {
    name: trim(input.name),
    line1: trim(input.line1),
    line2: trim(input.line2) || null,
    city: trim(input.city),
    postcode: trim(input.postcode),
    country: trim(input.country) || 'United Kingdom',
  }
}

function addressProblem(address: BasketDelivery['address'] | null): string | null {
  if (!address) {
    return "This order includes an item that must be shipped — a delivery address is required. Add it in the checkout's Delivery address step."
  }
  const missing: string[] = []
  if (!address.name) missing.push('recipient name')
  if (!address.line1) missing.push('address line 1')
  if (!address.city) missing.push('town/city')
  if (!address.postcode) missing.push('postcode')
  if (missing.length === 0) return null
  return `The delivery address is incomplete — ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} required.`
}

/** The amount of a gift card being bought, or why it can't be. */
function resolveGiftCard(giftCard: BasketGiftCard, facts: BasketFacts, line: BasketLineRef): { amount: number; problem: BasketProblem | null } {
  const stop = (reason: string, message?: string) => ({
    amount: 0,
    problem: { stage: 'validation' as const, reason, ...(message ? { message } : {}), line },
  })
  if (giftCard.giftCardPresetId && giftCard.giftCardTypeId) {
    return stop('gift_card_selection_required', 'Choose either a preset amount or a custom amount, not both.')
  }

  let amount: number
  if (giftCard.giftCardPresetId) {
    const preset = facts.gift_card_presets.find((row) => row.id === giftCard.giftCardPresetId)
    if (!preset) return stop('gift_card_preset_not_found')
    if (!preset.active) return stop('gift_card_preset_inactive')
    amount = money(preset.amount)
  } else if (giftCard.giftCardTypeId) {
    const type = facts.gift_card_types.find((row) => row.id === giftCard.giftCardTypeId)
    if (!type) return stop('gift_card_type_not_found')
    if (!type.active) return stop('gift_card_type_inactive')
    if (!type.custom_amount_enabled) return stop('gift_card_custom_amount_not_allowed')
    const custom = giftCard.amount ?? 0
    if (!Number.isFinite(custom) || custom <= 0) return stop('invalid_gift_card_amount')
    // W14 (W7-7, W07 review L2): an amount with a fraction of a penny is refused, never rounded.
    if (!wholePennies(custom)) return stop('invalid_gift_card_amount', SUB_PENNY_GIFT_CARD_MESSAGE)
    const min = type.custom_amount_min === null ? null : money(type.custom_amount_min)
    const max = type.custom_amount_max === null ? null : money(type.custom_amount_max)
    if ((min !== null && custom < min) || (max !== null && custom > max)) return stop('gift_card_amount_out_of_range')
    amount = custom
  } else {
    return stop('gift_card_selection_required', 'Select a gift card preset or a custom-amount gift card type.')
  }

  if (!['digital', 'pickup', 'shipping'].includes(giftCard.fulfillmentMethod ?? '')) return stop('invalid_gift_card_fulfillment')
  return { amount, problem: null }
}

/** An add-on on a booking, with its booking's line for its problems and whether that booking buys a membership. */
interface AttachedAddon {
  line: BasketAddonLine
  ref: BasketLineRef
  onBuyNewMembership: boolean
}

/**
 * Claims run line by line, so two lines on one membership draw on the same credits, across every booking in the
 * basket. W86b: every line that goes over is refused, on its booking. W92c2 (WQ201): a membership's credits are its
 * period's own and its bonus together.
 */
function addonCreditProblems(lines: readonly AttachedAddon[], facts: BasketFacts, newMembership: { credits: number; isHerd: boolean } | null): BasketProblem[] {
  const spent = new Map<string, number>()
  const problems: BasketProblem[] = []
  const refuse = (reason: string, line: BasketLineRef) => problems.push({ stage: 'booking', reason, line })
  for (const { line, ref } of lines) {
    if (line.redemptionSource !== 'membership_credit') continue
    const row = line.membershipId ? facts.addon_credits?.find((m) => m.id === line.membershipId) : null
    if (line.membershipId && !row?.usable) {
      refuse('addon_membership_not_found', ref)
      continue
    }
    const held = row ? { credits: spendable(row), isHerd: row.is_herd } : newMembership
    if (!held) continue
    const key = line.membershipId ?? 'new'
    const total = (spent.get(key) ?? 0) + line.quantity
    if (!held.isHerd) refuse('addon_membership_too_new', ref)
    else if (total > held.credits) refuse('insufficient_addon_membership_credit', ref)
    else spent.set(key, total)
  }
  return problems
}

/**
 * Stock is claimed line by line, so two lines of one variant share what's there. W86b: every line that goes over is
 * refused, with how many it can still have (`available`), so the bag can lower its own quantity.
 */
function stockProblems(lines: readonly BasketProductLine[], variants: ReadonlyMap<string, BasketVariantFacts>): BasketProblem[] {
  const taken = new Map<string, number>()
  const problems: BasketProblem[] = []
  lines.forEach((line, i) => {
    const variant = variants.get(line.productVariantId)
    if (!variant) return
    const before = taken.get(variant.id) ?? 0
    if (before + line.quantity > variant.stock_quantity) {
      problems.push({
        stage: 'product',
        reason: 'insufficient_stock',
        productVariantId: line.productVariantId,
        available: Math.max(0, variant.stock_quantity - before),
        line: lineRef('product', i, line.lineId),
      })
      return
    }
    taken.set(variant.id, before + line.quantity)
  })
  return problems
}

/**
 * W89b (L17): the add-on credit facts with the customer's own membership's beside them, so an add-on the Worker gave
 * its credit (chooseAddonCredits) is checked as a staff-named one is. Its own row when it is named already. W92c2a: the
 * membership the Worker chooses add-on credits from (`own_addon_membership`).
 */
function withOwnAddonCredits(facts: BasketFacts): BasketFacts {
  const own = facts.own_addon_membership
  const named = facts.addon_credits ?? []
  if (!own || named.some((row) => row.id === own.id)) return facts
  const row = { id: own.id, usable: true, is_herd: own.is_herd, addon_credits_remaining: own.addon_credits_remaining, bonus_addon_credits: own.bonus_addon_credits }
  return { ...facts, addon_credits: [...named, row] }
}

/** What is left of a credit once the bookings before have drawn theirs. */
const creditsLeft = (membership: BasketMembershipCreditFacts, used: ReadonlyMap<string, number>): number =>
  (membership.credits_remaining ?? 0) - (used.get(membership.id) ?? 0)
const sessionsLeft = (pass: BasketPassCreditFacts, used: ReadonlyMap<string, number>): number => pass.sessions_remaining - (used.get(pass.id) ?? 0)
const bump = (used: Map<string, number>, id: string) => used.set(id, (used.get(id) ?? 0) + 1)

interface Covers {
  covers: SeatOneCover[]
  /** Per booking, what its staff-named membership or pass has left once the bookings before it drew theirs. */
  membershipCredit: Array<BasketMembershipCreditFacts | null>
  passCredit: Array<BasketPassCreditFacts | null>
  newCreditShort: Array<'membership' | 'session_pass' | null>
}

/**
 * W86b (W86a plan 2.1, WQ112): which credit covers each booking's seat 1. Staff-named sources first, in basket order,
 * each drawing on what the bookings before it left; then the `auto` bookings, earliest session first (then basket
 * order), from the customer's own membership, their own passes (soonest to expire first), the membership bought in
 * this order, the pass bought in this order, else paid. Only a public seat a credit can cover is ever covered.
 */
function seatCovers(
  bookings: readonly BasketBooking[],
  facts: BasketFacts,
  skip: ReadonlySet<number>,
  plan: BasketFacts['plan'],
  passType: BasketFacts['pass_type'],
  listForm: boolean,
  allowed: { membership: boolean; sessionPass: boolean } = ALL_CREDITS
): Covers {
  const covers = bookings.map((): SeatOneCover => PAID)
  const membershipCredit = bookings.map((): BasketMembershipCreditFacts | null => null)
  const passCredit = bookings.map((): BasketPassCreditFacts | null => null)
  const newCreditShort = bookings.map((): 'membership' | 'session_pass' | null => null)
  const usedMemberships = new Map<string, number>()
  const usedPasses = new Map<string, number>()
  let usedNewMembership = 0
  let usedNewPass = 0
  const newPlanSessions = plan ? (plan.is_unlimited ? Number.POSITIVE_INFINITY : (plan.sessions_included ?? 0)) : 0
  const newPassSessions = passType ? (passType.sessions_included ?? 0) : 0

  bookings.forEach((booking, i) => {
    const session = facts.sessions[i] ?? null
    const source = booking.redemptionSource
    if (source === 'auto' || skip.has(i)) return
    const cover = namedCover(booking, session)
    covers[i] = cover
    if (session?.booking_type === 'private') return
    if (source === 'membership_credit') {
      const membership = facts.membership_credits.find((row) => row.id === booking.membershipId) ?? null
      if (!membership) return
      const left = creditsLeft(membership, usedMemberships)
      membershipCredit[i] = { ...membership, credits_remaining: left }
      if (cover.payBy === 'membership_credit' && (membership.is_unlimited || left > 0)) bump(usedMemberships, membership.id)
    } else if (source === 'session_pass_credit') {
      const pass = facts.pass_credits.find((row) => row.id === booking.sessionPassId) ?? null
      if (!pass) return
      const left = sessionsLeft(pass, usedPasses)
      passCredit[i] = { ...pass, sessions_remaining: left }
      if (left > 0) bump(usedPasses, pass.id)
    } else if (source === 'buy_new_membership' && cover.payBy === 'membership_credit' && plan) {
      usedNewMembership += 1
      if (usedNewMembership > newPlanSessions) newCreditShort[i] = 'membership'
    } else if (source === 'buy_new_session_pass' && passType) {
      usedNewPass += 1
      if (usedNewPass > newPassSessions) newCreditShort[i] = 'session_pass'
    }
  })

  const autos = bookings
    .map((booking, i) => ({ booking, i, startsAt: facts.sessions[i]?.starts_at ?? '' }))
    // W89b (backend log 1): a booking its payer doesn't attend draws no credit, and isn't priced at a plan's terms.
    .filter(({ booking, i }) => booking.redemptionSource === 'auto' && booking.accountHolderAttending !== false && !skip.has(i))
    .sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.i - b.i))
  const own = facts.own_membership
  for (const { i } of autos) {
    const session = facts.sessions[i] ?? null
    const seat1 = session?.seats?.[0]
    if (!session || session.booking_type !== 'public' || !seat1) continue
    // W89b (WQ129): only the kinds the customer allows, their own or one bought here.
    if (allowed.membership && own && seat1.credit_eligible && (own.is_unlimited || creditsLeft(own, usedMemberships) > 0)) {
      bump(usedMemberships, own.id)
      covers[i] = { payBy: 'membership_credit', creditFrom: { kind: 'membership', id: own.id }, newPlanTerms: false }
      continue
    }
    const pass = allowed.sessionPass
      ? facts.pass_credits.find((row) => row.expiry_date >= facts.today && sessionsLeft(row, usedPasses) > 0 && row.covers_sessions.includes(session.id))
      : undefined
    if (pass) {
      bump(usedPasses, pass.id)
      covers[i] = { payBy: 'session_pass_credit', creditFrom: { kind: 'session_pass', id: pass.id }, newPlanTerms: false }
      continue
    }
    if (allowed.membership && plan && session.plan_seat?.credit_eligible && usedNewMembership < newPlanSessions) {
      usedNewMembership += 1
      covers[i] = { payBy: 'membership_credit', creditFrom: { kind: 'membership', id: null }, newPlanTerms: true }
      continue
    }
    if (allowed.sessionPass && passType && passType.covers_sessions.includes(session.id) && usedNewPass < newPassSessions) {
      usedNewPass += 1
      covers[i] = { payBy: 'session_pass_credit', creditFrom: { kind: 'session_pass', id: null }, newPlanTerms: false }
      continue
    }
    // W86e (WQ119): beside a membership bought here that can't cover this session (its sessions used up, or a Peak
    // session on Core), seat 1 is paid as a member of that plan pays (plan_seat_terms), not the public price. For a
    // basket sent in list form only, as WQ113 (WQ117).
    if (plan && listForm && session.plan_seat) covers[i] = { payBy: 'paid', creditFrom: null, newPlanTerms: true }
  }
  return { covers, membershipCredit, passCredit, newCreditShort }
}

/** What priceLists answers, before leaveOutFlagged puts a reduced basket's answer beside it. */
type Priced = BasketQuoteOutput

function priceLists(input: BasketQuoteInput, lists: BasketLists, facts: BasketFacts, options: PriceBasketOptions): Priced {
  const allowOverrides = options.allowPriceOverrides === true
  const { bookings, events, giftCards, giftCardsUsed, replacesMembershipId } = lists
  const payment = input.payment
  const method = payment?.method || undefined
  const standalone = input.standaloneAddons ?? []
  const products = input.products ?? []
  const planId = input.membershipPlanId || undefined
  const passTypeId = input.sessionPassTypeId || undefined
  const buysNewMembership = bookings.some((booking) => booking.redemptionSource === 'buy_new_membership')
  const buysNewPass = bookings.some((booking) => booking.redemptionSource === 'buy_new_session_pass')
  const buysNew = buysNewMembership || buysNewPass
  const member = facts.customer?.has_active_membership === true
  const bookingRef = (i: number) => lineRef('booking', i, bookings[i]?.lineId)

  const problems: BasketProblem[] = []
  const refuse = (stage: BasketProblemStage, reason: string, message?: string, line?: BasketLineRef) => {
    problems.push({ stage, reason, ...(message ? { message } : {}), ...(line ? { line } : {}) })
  }

  // --- The basket itself
  const shape = basketShapeProblem(input)
  if (shape) problems.push(shape)
  if (bookings.length === 0 && standalone.length === 0 && products.length === 0 && !planId && !passTypeId && giftCards.length === 0 && events.length === 0) {
    refuse('validation', 'empty_order')
  }
  const sourceRemoved = new Set(bookings.flatMap((booking, i) => (booking.redemptionSource === 'gift_card' ? [i] : [])))
  for (const i of sourceRemoved) refuse('validation', 'gift_card_source_removed', GIFT_CARD_SOURCE_REMOVED_MESSAGE, bookingRef(i))
  if (input.customerId && !facts.customer) refuse('validation', 'customer_not_found')

  // Private bookings are always paid with real money, whatever the credit.
  const named = ['membership_credit', 'session_pass_credit', 'buy_new_membership', 'buy_new_session_pass']
  const creditOnPrivate = new Set(
    bookings.flatMap((booking, i) => (named.includes(booking.redemptionSource) && facts.sessions[i]?.booking_type === 'private' ? [i] : []))
  )
  for (const i of creditOnPrivate) refuse('booking', 'private_booking_requires_real_payment', undefined, bookingRef(i))

  // --- Membership
  const frequency = input.membershipBillingFrequency
  let plan = null as BasketFacts['plan']
  let membershipPrice = 0
  if (planId) {
    if (frequency !== 'monthly' && frequency !== 'yearly') refuse('validation', 'membership_billing_frequency_required')
    else if (!facts.plan) refuse('validation', 'membership_plan_not_found')
    else if (facts.plan.active === false) refuse('validation', 'membership_plan_inactive')
    else {
      const price = frequency === 'yearly' ? facts.plan.price_yearly : facts.plan.price_monthly
      if (price === null) refuse('validation', 'membership_plan_price_not_set')
      else {
        plan = facts.plan
        membershipPrice = money(price)
      }
    }
  }
  const firstBuyingNew = (source: string) => bookings.findIndex((booking) => booking.redemptionSource === source)
  if (buysNewMembership) {
    const ref = bookingRef(firstBuyingNew('buy_new_membership'))
    if (!planId) refuse('validation', 'booking_membership_plan_required', undefined, ref)
    // Unlimited plans store sessions_included = 0 but still grant credit.
    else if (plan && !plan.is_unlimited && (plan.sessions_included ?? 0) <= 0) refuse('validation', 'booking_membership_plan_grants_no_sessions', undefined, ref)
  }
  // W86b (WQ113): a membership bought in this order gives the member price on products and add-ons at once. Wayne, 29
  // Nov: for a basket sent in list form only, until W86d, because the published New Order fills its price boxes at the
  // non-member price and sends them (a Manage pricing press would be refused for want of a reason).
  const catalogMember = member || (plan !== null && options.listForm === true)

  // --- Session pass
  let passType = null as BasketFacts['pass_type']
  if (passTypeId) {
    if (!facts.pass_type) refuse('validation', 'session_pass_type_not_found')
    else if (facts.pass_type.active === false) refuse('validation', 'session_pass_type_inactive')
    // W55a (review S4): no price would sell it free, and a pass bought on its own with no sessions would give none.
    // A pass bought for a booking keeps its own older refusal for no sessions (booking_session_pass_type_grants_no_sessions).
    else if (facts.pass_type.price === null || (!buysNewPass && (facts.pass_type.sessions_included ?? 0) < 1)) {
      refuse('validation', 'session_pass_type_not_set_up', PASS_TYPE_NOT_SET_UP_MESSAGE)
    } else passType = facts.pass_type
  }
  const passPrice = passType ? money(passType.price ?? '0') : 0
  if (buysNewPass) {
    const first = firstBuyingNew('buy_new_session_pass')
    if (!passTypeId) refuse('validation', 'booking_session_pass_type_required', undefined, bookingRef(first))
    else if (passType && (passType.sessions_included ?? 0) <= 0) refuse('validation', 'booking_session_pass_type_grants_no_sessions', undefined, bookingRef(first))
    else if (passType) {
      bookings.forEach((booking, i) => {
        if (booking.redemptionSource !== 'buy_new_session_pass' || passType.covers_sessions.includes(booking.sessionId)) return
        refuse('validation', 'booking_session_pass_type_not_valid_for_band', "A Core pass can't be used for a Peak or holiday session. Choose an All-Access pass or another way to pay.", bookingRef(i))
      })
    }
  }

  // --- Exhausted membership to replace
  if (replacesMembershipId) {
    const old = facts.exhausted
    if (!buysNewMembership) refuse('validation', 'cancel_membership_requires_buy_new_membership')
    else if (!old) refuse('validation', 'exhausted_membership_not_found')
    // cancel_effective_date is the last day of access, so that day itself still counts.
    else if (old.subscription_status !== 'active' || (old.cancel_effective_date !== null && old.cancel_effective_date < facts.today)) {
      refuse('validation', 'exhausted_membership_not_active')
    } else if (old.is_unlimited || (old.credits_remaining ?? 0) > 0) refuse('validation', 'exhausted_membership_still_has_credit')
  }

  // --- Products. Every quantity first, then every line, so the first problem is still createOrder's.
  const variants = new Map((facts.variants ?? []).map((row) => [row.id, row]))
  const productRef = (i: number) => lineRef('product', i, products[i]?.lineId)
  products.forEach((line, i) => {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) refuse('validation', 'invalid_product_quantity', undefined, productRef(i))
  })
  products.forEach((line, i) => {
    const variant = variants.get(line.productVariantId)
    const gap = variant ? variantPriceGap(variant, catalogMember) : null
    const reason = !variant ? 'product_variant_not_found' : variant.product_active === false ? 'product_inactive' : gap ? 'product_price_not_set' : null
    if (!reason) return
    const words = reason !== 'product_price_not_set' ? null : gap === 'member_only' ? PRODUCT_MEMBER_PRICE_ONLY_MESSAGE : PRODUCT_PRICE_NOT_SET_MESSAGE
    problems.push({ stage: 'validation', reason, productVariantId: line.productVariantId, ...(words ? { message: words } : {}), line: productRef(i) })
  })

  // --- Events. One line per event (W86a lead call L2): the same event again is refused on the later line.
  const eventRef = (j: number) => lineRef('event', j, events[j]?.lineId)
  const pricedEvents: Array<PricedEvent | null> = events.map((event, j) => {
    if (events.slice(0, j).some((earlier) => earlier.eventId === event.eventId)) {
      refuse('event', 'event_twice', EVENT_TWICE_MESSAGE, eventRef(j))
      return null
    }
    const checked = checkEvent(event, facts.events[j] ?? null, options.checkGuestDetails !== false)
    if (checked.problem) problems.push({ ...checked.problem, line: eventRef(j) })
    return checked.line
  })

  // --- Prices, before postage: the shipped value is measured on them. Worked out here so that
  // their refusals can still come in createOrder's order, after postage.
  const addons = new Map((facts.addons ?? []).map((row) => [row.id, row]))
  const priceAddon = (line: BasketAddonLine): PricedLine => {
    const addon = addons.get(line.addonId)
    return priceLine(line.unitPrice, addon ? addonSystemPrice(addon, catalogMember) : (line.unitPrice ?? 0), line.priceOverrideReason, allowOverrides)
  }
  // W89b (L17): `auto` add-ons are given their credit or paid here, before anything reads them. W89d (WQ141): a yearly
  // membership bought here gives its add-on credits too.
  const allowedCredits = options.creditsAllowed ?? ALL_CREDITS
  const yearlyBought = plan && frequency === 'yearly' ? { credits: plan.addons_included ?? 0 } : null
  const attachedOf = chooseAddonCredits(bookings, facts.own_addon_membership, allowedCredits.addOns, yearlyBought)
  // W89d (WQ141): whether the Worker gave an `auto` add-on the new membership's credit (none named: the one bought here).
  const autoOnNewMembership = bookings.some((booking, i) =>
    (booking.addons ?? []).some((sent, k) => sent.redemptionSource === 'auto' && attachedOf[i]?.[k]?.redemptionSource === 'membership_credit' && !attachedOf[i]?.[k]?.membershipId)
  )
  const pricedAttached = attachedOf.map((lines) => lines.map(priceAddon))
  const pricedStandalone = standalone.map(priceAddon)
  const pricedProducts = products.map((line) => {
    const variant = variants.get(line.productVariantId)
    return priceLine(line.unitPrice, variant ? variantSystemPrice(variant, catalogMember) : (line.unitPrice ?? 0), line.priceOverrideReason, allowOverrides)
  })
  const giftCardsBought = giftCards.map((card, k) => resolveGiftCard(card, facts, lineRef('gift_card', k, card.lineId)))
  const giftCardBoughtTotal = giftCardsBought.reduce((sum, card) => sum + card.amount, 0)

  // --- Delivery and postage
  const shippedProduct = products.some((line) => isShipped(line, variants.get(line.productVariantId)))
  const needsShipping = shippedProduct || giftCards.some((card) => card.fulfillmentMethod === 'shipping')
  const address = normaliseAddress(input.shippingAddress)
  let postage: BasketPostage | null = null
  if (needsShipping) {
    const missing = addressProblem(address)
    if (missing) refuse('validation', 'shipping_address_required', missing)

    const postageMethod = input.postageMethod === 'standard' || input.postageMethod === 'express' ? input.postageMethod : null
    // Q4: a shipped gift card counts, as the screen has always said. Q23: on corrected prices.
    const shippedValue =
      products.reduce((sum, line, i) => (isShipped(line, variants.get(line.productVariantId)) ? sum + (pricedProducts[i]?.unitPrice ?? 0) * line.quantity : sum), 0) +
      giftCards.reduce((sum, card, k) => (card.fulfillmentMethod === 'shipping' ? sum + (giftCardsBought[k]?.amount ?? 0) : sum), 0)
    let amount = 0
    if (!postageMethod) {
      refuse('validation', 'postage_method_required', 'This order includes an item that must be shipped — choose a postage option (Standard or Express) in the Delivery address step.')
    } else if (!facts.postage) {
      refuse('validation', 'postage_settings_missing', 'Postage settings have not been configured yet — run the postage_settings migration to set them up.')
    } else {
      const threshold = money(facts.postage.free_shipping_threshold)
      // A threshold of 0 means no free postage.
      if (postageMethod === 'express') amount = money(facts.postage.express_price)
      // W14 (W7-6, W07 review L1): compared in pennies, so £16.65 × 3 reaches a £49.95 threshold.
      else amount = threshold > 0 && Math.round(shippedValue * 100) >= Math.round(threshold * 100) ? 0 : money(facts.postage.standard_price)
    }
    postage = { method: postageMethod, amount, shippedValue: round2(shippedValue) }
  }
  const postageAmount = postage?.amount ?? 0

  // --- Add-ons. Those on the bookings (in booking order), then those on their own, as createOrder listed them.
  const attached: AttachedAddon[] = bookings.flatMap((booking, i) =>
    attachedOf[i]?.map((line) => ({ line, ref: bookingRef(i), onBuyNewMembership: booking.redemptionSource === 'buy_new_membership' })) ?? []
  )
  const allAddons = [...attached, ...standalone.map((line, i) => ({ line, ref: lineRef('addon', i, line.lineId), onBuyNewMembership: false }))]
  for (const { line, ref } of allAddons) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) refuse('validation', 'invalid_addon_quantity', undefined, ref)
  }
  const creditWithoutMembership = (line: BasketAddonLine) => line.redemptionSource === 'membership_credit' && !line.membershipId
  // On a buy-new booking a missing membership means the one being bought. W89d (WQ141): asked of the lines as sent, so a
  // line the Worker gave the new yearly membership's credit (sent `auto`) is never refused for naming none. A staff line
  // is the same object either way (chooseAddonCredits), so staff orders are as before.
  bookings.forEach((booking, i) => {
    if (booking.redemptionSource !== 'buy_new_membership' && (booking.addons ?? []).some(creditWithoutMembership)) {
      refuse('validation', 'addon_membership_id_required', undefined, bookingRef(i))
    }
  })
  // Only an add-on on a booking can draw an add-on credit.
  standalone.forEach((line, i) => {
    if (line.redemptionSource === 'membership_credit') refuse('validation', 'standalone_addon_credit_not_allowed', STANDALONE_CREDIT_MESSAGE, lineRef('addon', i, line.lineId))
  })
  for (const { line, ref } of allAddons) {
    const addon = addons.get(line.addonId)
    const gap = addon ? addonPriceGap(addon, catalogMember) : null
    const reason = !addon ? 'addon_not_found' : addon.active === false ? 'addon_inactive' : gap ? 'addon_price_not_set' : null
    if (!reason) continue
    const words = reason !== 'addon_price_not_set' ? undefined : gap === 'member_only' ? ADDON_MEMBER_PRICE_ONLY_MESSAGE : ADDON_PRICE_NOT_SET_MESSAGE
    refuse('validation', reason, words, ref)
  }

  const needingReason = [
    ...pricedAttached.flatMap((lines, i) => lines.map((priced) => ({ priced, ref: bookingRef(i) }))),
    ...pricedStandalone.map((priced, i) => ({ priced, ref: lineRef('addon', i, standalone[i]?.lineId) })),
    ...pricedProducts.map((priced, i) => ({ priced, ref: productRef(i) })),
  ].filter(({ priced }) => priced.needsReason)
  for (const { ref } of needingReason) refuse('validation', 'price_override_reason_required', PRICE_REASON_MESSAGE, ref)

  for (const card of giftCardsBought) if (card.problem) problems.push(card.problem)

  // --- Payment parts. W89c: `website` only on the website's order, and only it there.
  if (method && !(options.websiteOrder === true ? ['website'] : ['card', 'reader', 'cash']).includes(method)) refuse('validation', 'invalid_payment_method')
  if (plan && method === 'cash') {
    refuse(
      'payment',
      'membership_cash_not_accepted',
      "Memberships are billed by Stripe and cannot be paid in cash. The saved card on file is charged for the membership's renewals (a gift card or store credit can reduce the first payment). Take a card on the reader to save one first if needed."
    )
  }

  // W86b (WQ115): each gift card used to pay, in the order given.
  const giftCardsApplied: Array<{ giftCardId: string; amount: number }> = []
  giftCardsUsed.forEach((used, j) => {
    const { amount } = used
    const ref = lineRef('gift_card_used', j)
    const card = facts.redeemed_gift_cards.find((row) => row.id === used.giftCardId)
    if (giftCardsUsed.slice(0, j).some((earlier) => earlier.giftCardId === used.giftCardId)) refuse('validation', 'gift_card_used_twice', GIFT_CARD_USED_TWICE_MESSAGE, ref)
    else if (!Number.isFinite(amount) || amount <= 0) refuse('validation', 'gift_card_amount_invalid', undefined, ref)
    // W14 (W9-3, W09 F2): refused, never rounded, so the ledger, the balance and the answer agree.
    else if (!wholePennies(amount)) refuse('validation', 'gift_card_amount_invalid', SUB_PENNY_PAYMENT_MESSAGE, ref)
    else if (!card) refuse('validation', 'gift_card_not_found', undefined, ref)
    else if (card.voided) refuse('validation', 'gift_card_voided', undefined, ref)
    // Valid through its expiry date (London).
    else if (card.expiry_date < facts.today) refuse('validation', 'gift_card_expired', undefined, ref)
    else if (money(card.remaining_balance) <= 0 || amount > money(card.remaining_balance)) refuse('validation', 'gift_card_insufficient_or_invalid', undefined, ref)
    else giftCardsApplied.push({ giftCardId: used.giftCardId, amount })
  })
  const giftCardApplied = giftCardsApplied.reduce((sum, card) => sum + card.amount, 0)

  let storeCreditApplied = 0
  // W58 (Wayne's Q55): the choice, as New Order's ticked line and the website send it. With it, the Worker works out
  // the amount (below, once the amount due is known), so an amount sent beside it is refused rather than guessed at.
  const storeCreditChoice = payment?.useStoreCredit
  if (storeCreditChoice !== undefined && payment?.storeCredit) refuse('validation', 'store_credit_choice_conflict', STORE_CREDIT_CHOICE_CONFLICT_MESSAGE)
  else if (payment?.storeCredit) {
    const { amount } = payment.storeCredit
    if (!Number.isFinite(amount) || amount <= 0) refuse('validation', 'store_credit_amount_invalid')
    else if (!wholePennies(amount)) refuse('validation', 'store_credit_amount_invalid', SUB_PENNY_PAYMENT_MESSAGE)
    else if (!facts.customer) {
      // A guest has no store credit. A missing customer was already refused above.
      if (!input.customerId) refuse('validation', 'customer_not_found')
    } else if (amount > money(facts.customer.store_credit_balance)) refuse('validation', 'store_credit_insufficient')
    else storeCreditApplied = amount
  }

  const onReader = method === 'reader'
  // W89c (W89a plan 3.3): the website's one payment takes the basket and a membership's first payment, as the tap does.
  const oneAmount = onReader || method === 'website'
  if (plan && payment && !onReader && !facts.customer?.has_saved_card && options.paymentChosenLater !== true) {
    refuse(
      'payment',
      'membership_no_saved_card',
      "This customer has no saved card. A membership always needs one — the card on file is charged for the membership's renewals (a gift card or store credit can reduce the first payment, but the card must be on file) — save a card on the card reader first, then retry checkout."
    )
  }
  if (plan && onReader && payment?.readerSaveCard !== true) {
    refuse(
      'payment',
      'reader_save_card_required',
      'Saving the card on the reader is required for a membership — the saved card is charged for the membership\'s renewals. Tick "Save this card for future charges?" (the customer must agree) before charging.'
    )
  }

  // --- Bookings. createOrder only reaches createBooking once all of the above has passed.
  const { covers, membershipCredit, passCredit, newCreditShort } = seatCovers(bookings, facts, sourceRemoved, plan, passType, options.listForm === true, allowedCredits)
  const pricedBookings: Array<PricedBooking | null> = bookings.map((booking, i) =>
    sourceRemoved.has(i) ? null : priceBooking(booking, facts.sessions[i] ?? null, covers[i] ?? PAID, i)
  )
  // W86b (WQ116): the later of two bookings on one London day is refused, in basket order.
  const dayTaken = new Set<string>()
  const bookingRefusals = bookings.map((booking, i) => {
    const session = facts.sessions[i] ?? null
    const sameDayInBasket = session !== null && dayTaken.has(session.session_date)
    if (session && !sourceRemoved.has(i)) dayTaken.add(session.session_date)
    if (sourceRemoved.has(i) || creditOnPrivate.has(i)) return null
    const refused = bookingProblem(booking, {
      session,
      today: facts.today,
      membershipCredit: membershipCredit[i] ?? null,
      passCredit: passCredit[i] ?? null,
      sameDayInBasket,
      newCreditShort: newCreditShort[i] ?? null,
      checkGuestDetails: options.checkGuestDetails !== false,
    })
    return refused ? { ...refused, line: bookingRef(i) } : null
  })
  // W89d (WQ141): also when the Worker gave an `auto` add-on its credit, so that line is checked as a staff one is.
  const newMembership = (buysNewMembership || autoOnNewMembership) && plan ? { credits: plan.addons_included ?? 0, isHerd: frequency === 'yearly' } : null

  // --- Promo. Gift cards, postage and attached add-ons are never eligible. Lines in basket order (W86b).
  const promoText = input.promoCode?.trim() ?? ''
  const promoLines: PromoEligibleLine[] = pricedBookings.flatMap((priced) => priced?.promoLines ?? [])
  standalone.forEach((line, i) => {
    const addon = addons.get(line.addonId)
    const unitPrice = pricedStandalone[i]?.unitPrice ?? 0
    // W74b: at the member price, and that below what a non-member pays (catalog-price.ts). W86b (WQ113): a membership
    // bought here counts.
    const memberPriced = catalogMember && addon !== undefined && addonMemberPriced(addon, unitPrice)
    promoLines.push({ key: `addon:${i}`, itemType: 'addon', amount: unitPrice * line.quantity, isMemberPriced: memberPriced })
  })
  products.forEach((line, i) => {
    const variant = variants.get(line.productVariantId)
    const unitPrice = pricedProducts[i]?.unitPrice ?? 0
    const memberPriced = catalogMember && variant !== undefined && variantMemberPriced(variant, unitPrice)
    promoLines.push({ key: `product:${i}`, itemType: 'product', amount: unitPrice * line.quantity, isMemberPriced: memberPriced })
  })
  if (passType && passPrice > 0.005) promoLines.push({ key: 'session_pass', itemType: 'session_pass', amount: passPrice, isMemberPriced: false })
  if (plan && membershipPrice > 0.005) promoLines.push({ key: 'membership', itemType: 'membership', amount: membershipPrice, isMemberPriced: false })
  pricedEvents.forEach((priced, j) => {
    if (priced) promoLines.push(...eventPromoLines(priced, j))
  })

  let promo: BasketPromo | null = null
  let promoProblem: BasketProblem | null = null
  if (promoText) {
    const shown = promoText.toUpperCase()
    if (!facts.promo) {
      promoProblem = { stage: 'validation', reason: 'promo_code_invalid', message: `Promo code "${shown}" does not exist.` }
    } else {
      const { total_uses: totalUses, customer_uses: usesByThisCustomer, ...row } = facts.promo
      const result = applyPromoCode({
        promo: row,
        usage: { totalUses, usesByThisCustomer },
        todayLondon: facts.today,
        customerId: input.customerId ?? '',
        lines: promoLines,
      })
      if (result.ok) promo = { promoId: result.promoId, code: result.code, discountTotal: result.discountTotal, perLine: result.perLine }
      else promoProblem = { stage: 'validation', reason: 'promo_code_invalid', message: `Promo code "${shown}" cannot be used: ${result.message}` }
    }
  }

  // A buy-new order works its promo out before it writes anything; a normal one after the stock.
  const laterProblems = [
    ...(buysNew ? [promoProblem] : []),
    ...bookingRefusals,
    ...addonCreditProblems(attached, withOwnAddonCredits(facts), newMembership),
    ...stockProblems(products, variants),
    ...(buysNew ? [] : [promoProblem]),
    ...pricedEvents.map((priced, j) => {
      const full = priced ? eventFullProblem(priced) : null
      return full ? { ...full, line: eventRef(j) } : null
    }),
  ]
  problems.push(...laterProblems.filter((problem) => problem !== null))

  // --- Promo shares
  const share = (key: string): number => promo?.perLine.find((line) => line.key === key)?.discount ?? 0
  const sumOf = (values: number[]): number => round2(values.reduce((sum, value) => sum + value, 0))
  // Q24: a private booking's share is on its one whole-price line, the others' on their seats.
  const bookingDiscounts = pricedBookings.map((priced, i) => {
    if (!priced) return 0
    const keys = bookingPromoKeys(i)
    return round2(sumOf(priced.seats.map((seat) => share(keys.seat(seat.seatNo)))) + share(keys.whole))
  })
  const eventDiscounts = pricedEvents.map((priced, j) => (priced ? sumOf(priced.places.map((place) => share(eventPlaceKey(j, place.place_no)))) : 0))
  const passDiscount = share('session_pass')
  const membershipDiscount = share('membership')

  // --- Totals. order_total stays at list price, with the promo held separately.
  const bookingPrice = pricedBookings.reduce((sum, priced) => sum + (priced?.price ?? 0), 0)
  const bookingDiscount = sumOf(bookingDiscounts)
  const paidAttached = attachedOf.reduce(
    (sum, lines, i) => sum + lines.reduce((inner, line, k) => ((line.redemptionSource ?? 'paid') === 'paid' ? inner + (pricedAttached[i]?.[k]?.unitPrice ?? 0) * line.quantity : inner), 0),
    0
  )
  const standaloneTotal = standalone.reduce((sum, line, i) => sum + (pricedStandalone[i]?.unitPrice ?? 0) * line.quantity, 0)
  const productTotal = products.reduce((sum, line, i) => sum + (pricedProducts[i]?.unitPrice ?? 0) * line.quantity, 0)
  const eventTotal = pricedEvents.reduce((sum, priced) => sum + (priced?.listTotal ?? 0), 0)
  const eventDiscount = sumOf(eventDiscounts)
  const orderTotal = bookingPrice + paidAttached + standaloneTotal + productTotal + membershipPrice + passPrice + giftCardBoughtTotal + eventTotal + postageAmount
  const addonDiscounts = standalone.reduce((sum, _, i) => sum + share(`addon:${i}`), 0)
  const productDiscounts = products.reduce((sum, _, i) => sum + share(`product:${i}`), 0)
  // Q1, Q2: everything but the membership, postage and standalone add-ons included. Gift card and
  // store credit pay all of this before any of it spills onto the membership's first payment.
  const nonMembershipDue =
    bookingPrice -
    bookingDiscount +
    paidAttached +
    standaloneTotal -
    addonDiscounts +
    productTotal -
    productDiscounts +
    passPrice -
    passDiscount +
    giftCardBoughtTotal +
    eventTotal -
    eventDiscount +
    postageAmount
  const firstPayment = plan ? Math.max(0, membershipPrice - membershipDiscount) : 0
  const totalDue = nonMembershipDue + firstPayment
  // W58 (Q55): ticked, as much of the balance as the amount due leaves after the gift card staff chose (store credit
  // is used first: the gift card is the part staff size around it), in whole pennies; unticked, none. A guest has none.
  // W86b (WQ115): after every gift card used.
  if (storeCreditChoice === true && facts.customer) {
    const room = Math.max(0, Math.floor(round2(totalDue - giftCardApplied) * 100 + 1e-6) / 100)
    storeCreditApplied = Math.min(Math.floor(money(facts.customer.store_credit_balance) * 100 + 1e-6) / 100, room)
  }
  const credits = giftCardApplied + storeCreditApplied
  const spill = Math.max(0, Math.min(credits - nonMembershipDue, firstPayment))
  const spillFromStoreCredit = Math.min(storeCreditApplied, spill)
  const remainder = amountLeftToPay(nonMembershipDue, giftCardApplied, storeCreditApplied)
  // The one reader tap covers the membership's first payment too.
  const readerAmount = round2(Math.max(0, nonMembershipDue - credits) + Math.max(0, firstPayment - Math.max(0, credits - nonMembershipDue)))
  const amountDueTotal = round2(totalDue)

  // --- The amount checks, which mean nothing while something else is wrong
  if (problems.length === 0) {
    const toCharge = oneAmount ? readerAmount : remainder
    if (exceedsAmount(giftCardApplied, totalDue)) {
      problems.push({ stage: 'payment', reason: 'gift_card_amount_exceeds_total', amountDueTotal })
    } else if (exceedsAmount(credits, totalDue)) {
      problems.push({ stage: 'payment', reason: 'store_credit_amount_exceeds_total', amountDueTotal })
    } else if (payment && toCharge > 0 && !method && options.paymentChosenLater !== true) {
      problems.push({ stage: 'payment', reason: 'payment_method_required', amountDueTotal })
    } else if (onReader && toCharge <= 0.005) {
      problems.push({
        stage: 'payment',
        reason: 'reader_nothing_to_charge',
        message: plan
          ? 'Nothing is left for the card reader to charge (the basket is fully covered by credit — and a membership still needs a saved card for its renewals, so use the saved-card flow). Remove the credit parts or use a different payment method.'
          : 'The amount due has changed. Check it with the customer and confirm again.',
        amountDueTotal,
      })
    }
  }

  // --- The lines, in the order createOrder writes them
  const line = (fields: Pick<BasketLine, 'kind' | 'key' | 'unitPrice' | 'lineTotal'> & Partial<BasketLine>): BasketLine => ({
    itemId: null,
    name: null,
    quantity: 1,
    discount: 0,
    systemUnitPrice: null,
    priceOverrideReason: null,
    ...fields,
    unitPrice: round2(fields.unitPrice),
    lineTotal: round2(fields.lineTotal),
  })
  const membershipLine = plan
    ? [line({ kind: 'membership', key: 'membership', itemId: plan.id, name: plan.name, unitPrice: membershipPrice, lineTotal: membershipPrice, discount: membershipDiscount })]
    : []
  const passLine = passType
    ? [line({ kind: 'session_pass', key: 'session_pass', itemId: passType.id, name: passType.name, unitPrice: passPrice, lineTotal: passPrice, discount: passDiscount })]
    : []
  // W86b: the first booking's, event's and gift card's lines keep their keys; later ones are indexed.
  const bookingLines = pricedBookings.flatMap((priced, i) =>
    priced ? [line({ kind: 'booking', key: i === 0 ? 'booking' : `booking:${i}`, unitPrice: priced.price, lineTotal: priced.price, discount: bookingDiscounts[i] ?? 0 })] : []
  )
  const eventOrderLines = pricedEvents.flatMap((priced, j) =>
    priced
      ? [
          line({
            kind: 'event',
            key: j === 0 ? 'event' : `event:${j}:line`,
            itemId: priced.facts.id,
            name: priced.facts.name,
            quantity: priced.places.length,
            unitPrice: priced.listTotal / priced.places.length,
            lineTotal: priced.listTotal,
            discount: eventDiscounts[j] ?? 0,
          }),
        ]
      : []
  )
  const addonLines = standalone.map((item, i) => {
    const priced = pricedStandalone[i] as PricedLine
    return line({
      kind: 'addon',
      key: `addon:${i}`,
      itemId: item.addonId,
      name: addons.get(item.addonId)?.name ?? null,
      quantity: item.quantity,
      unitPrice: priced.unitPrice,
      lineTotal: priced.unitPrice * item.quantity,
      discount: share(`addon:${i}`),
      systemUnitPrice: priced.system,
      priceOverrideReason: priced.overrideReason,
    })
  })
  const productLines = products.map((item, i) => {
    const priced = pricedProducts[i] as PricedLine
    return line({
      kind: 'product',
      key: `product:${i}`,
      itemId: item.productVariantId,
      name: variants.get(item.productVariantId)?.product_name ?? null,
      quantity: item.quantity,
      unitPrice: priced.unitPrice,
      lineTotal: priced.unitPrice * item.quantity,
      discount: share(`product:${i}`),
      systemUnitPrice: priced.system,
      priceOverrideReason: priced.overrideReason,
    })
  })
  const giftCardLines = giftCardsBought.flatMap((card, k) =>
    card.problem ? [] : [line({ kind: 'gift_card', key: k === 0 ? 'gift_card' : `gift_card:${k}`, unitPrice: card.amount, lineTotal: card.amount })]
  )
  const postageLine = postage ? [line({ kind: 'postage', key: 'postage', unitPrice: postageAmount, lineTotal: postageAmount })] : []
  // Q3: a buy-new order writes the membership and the pass ahead of the booking that needs them.
  const lines = [
    ...(buysNew ? [...membershipLine, ...passLine] : []),
    ...bookingLines,
    ...eventOrderLines,
    ...addonLines,
    ...productLines,
    ...(buysNew ? [] : [...membershipLine, ...passLine]),
    ...giftCardLines,
    ...postageLine,
  ]

  const bookingQuotes: BasketBookingQuote[] = bookings.map((booking, i) => {
    const priced = pricedBookings[i] ?? null
    const session = facts.sessions[i] ?? null
    const keys = bookingPromoKeys(i)
    return {
      sessionId: booking.sessionId,
      bookingType: session?.booking_type ?? null,
      band: session?.band_code && session.band_name ? { code: session.band_code, name: session.band_name } : null,
      redemptionSource: priced?.recordedSource ?? 'paid',
      price: round2(priced?.price ?? 0),
      discount: bookingDiscounts[i] ?? 0,
      seats: (priced?.seats ?? []).map((seat) => ({ ...seat, discount: share(keys.seat(seat.seatNo)) })),
      addons: (attachedOf[i] ?? []).map((item, k): BasketBookingAddon => {
        const pricedAddon = pricedAttached[i]?.[k] as PricedLine
        const redemptionSource = item.redemptionSource ?? 'paid'
        return {
          addonId: item.addonId,
          name: addons.get(item.addonId)?.name ?? null,
          quantity: item.quantity,
          unitPrice: round2(pricedAddon.unitPrice),
          systemUnitPrice: round2(pricedAddon.system),
          redemptionSource,
          membershipId: redemptionSource === 'membership_credit' ? item.membershipId ?? null : null,
          charged: redemptionSource === 'paid' ? round2(pricedAddon.unitPrice * item.quantity) : 0,
        }
      }),
      // Q5: kept on a buy-new booking too.
      specialRequests: booking.specialRequests?.trim().slice(0, 500) || null,
      lineId: booking.lineId ?? null,
      leftOut: false,
    }
  })

  const eventQuotes: BasketEventQuote[] = events.map((event, j) => {
    const priced = pricedEvents[j] ?? null
    const eventFacts = facts.events[j] ?? null
    return {
      eventId: event.eventId,
      name: eventFacts?.name ?? null,
      places: (priced?.places ?? []).map((place) => ({
        placeNo: place.place_no,
        attendeeType: place.attendee_type,
        priceLevel: place.price_level,
        unitPrice: money(place.unit_price),
        discount: share(eventPlaceKey(j, place.place_no)),
      })),
      listTotal: priced?.listTotal ?? 0,
      discount: eventDiscounts[j] ?? 0,
      placesLeft: eventFacts?.places_left ?? null,
      lineId: event.lineId ?? null,
      leftOut: false,
    }
  })

  const giftCardQuotes: BasketGiftCardQuote[] = giftCards.map((card, k) => ({
    lineId: card.lineId ?? null,
    amount: round2(giftCardsBought[k]?.amount ?? 0),
    fulfillmentMethod: card.fulfillmentMethod ?? null,
  }))

  const creditSeats = pricedBookings.reduce((sum, priced) => sum + (priced?.seats.filter((seat) => seat.payBy !== 'paid').length ?? 0), 0)

  return {
    lines,
    // The first of each, as before W86b: null when it couldn't be priced.
    booking: pricedBookings[0] ? (bookingQuotes[0] ?? null) : null,
    event: pricedEvents[0] ? (eventQuotes[0] ?? null) : null,
    bookings: bookingQuotes,
    events: eventQuotes,
    giftCards: giftCardQuotes,
    postage,
    // Q5: kept on a buy-new order too.
    delivery: needsShipping && address ? { address, saveToCustomer: input.saveShippingAddressToCustomer === true } : null,
    promo,
    totals: {
      orderTotal: round2(orderTotal),
      promoDiscount: promo?.discountTotal ?? 0,
      nonMembershipDue: round2(nonMembershipDue),
      membershipFirstPayment: round2(firstPayment),
      amountDue: amountDueTotal,
      giftCardApplied: round2(giftCardApplied),
      storeCreditApplied: round2(storeCreditApplied),
      spillToMembership: round2(spill),
      spillFromStoreCredit: round2(spillFromStoreCredit),
      spillFromGiftCard: round2(spill - spillFromStoreCredit),
      membershipToPay: round2(firstPayment - spill),
      toCollect: { card: round2(remainder), reader: readerAmount, cash: round2(remainder) },
      firstInvoice: plan && !oneAmount ? round2(firstPayment - spill) : 0,
      creditsUsed: { sessions: creditSeats },
      giftCardsApplied: giftCardsApplied.map((card) => ({ giftCardId: card.giftCardId, amount: round2(card.amount) })),
    },
    problems,
  }
}

/** The places in `full` of the lines kept in a reduced basket, so its problems name the lines as the customer sent them. */
function remapLine(problem: BasketProblem, kept: { booking: number[]; event: number[] }): BasketProblem {
  const { line } = problem
  if (!line || (line.kind !== 'booking' && line.kind !== 'event')) return problem
  const index = (line.kind === 'booking' ? kept.booking : kept.event)[line.index] ?? line.index
  return { ...problem, line: { ...line, index } }
}

export function priceFromFacts(input: BasketQuoteInput, facts: BasketFacts, given: PriceBasketOptions = {}): BasketQuoteOutput {
  const options: PriceBasketOptions = { ...given, listForm: given.listForm ?? sentAsLists(input) }
  const lists = basketLists(input)
  const priced = priceLists(input, lists, facts, options)
  // W86e: the caller's own problems on lines (the website's online booking rule) come first.
  const extra = options.lineProblems ?? []
  const full = extra.length === 0 ? priced : { ...priced, problems: [...extra, ...priced.problems] }
  if (options.leaveOutFlagged !== true) return full

  // W86b (W86a plan 3, lead call L6): the bookings and events with a problem are left out, and the rest priced alone.
  // Leaving a line out only takes away what it would have used (a credit, a day, places), so the rest has no new ones.
  const flagged = (kind: 'booking' | 'event') => new Set(full.problems.flatMap((problem) => (problem.line?.kind === kind ? [problem.line.index] : [])))
  const flaggedBookings = flagged('booking')
  const flaggedEvents = flagged('event')
  if (flaggedBookings.size === 0 && flaggedEvents.size === 0) return full
  const kept = {
    booking: lists.bookings.flatMap((_, i) => (flaggedBookings.has(i) ? [] : [i])),
    event: lists.events.flatMap((_, j) => (flaggedEvents.has(j) ? [] : [j])),
  }
  const reducedLists: BasketLists = {
    ...lists,
    bookings: kept.booking.map((i) => lists.bookings[i] as BasketBooking),
    events: kept.event.map((j) => lists.events[j] as BasketEvent),
  }
  const reducedFacts: BasketFacts = {
    ...facts,
    sessions: kept.booking.map((i) => facts.sessions[i] ?? null),
    events: kept.event.map((j) => facts.events[j] ?? null),
  }
  // The reduced basket in list form only, so its shape check reads the lists.
  const reducedInput: BasketQuoteInput = { ...input, bookings: reducedLists.bookings, events: reducedLists.events }
  delete reducedInput.booking
  delete reducedInput.event
  const reduced = priceLists(reducedInput, reducedLists, reducedFacts, options)

  const bookings = lists.bookings.map((_, i) => {
    const at = kept.booking.indexOf(i)
    return at >= 0 ? (reduced.bookings[at] as BasketBookingQuote) : { ...(full.bookings[i] as BasketBookingQuote), leftOut: true }
  })
  const events = lists.events.map((_, j) => {
    const at = kept.event.indexOf(j)
    return at >= 0 ? (reduced.events[at] as BasketEventQuote) : { ...(full.events[j] as BasketEventQuote), leftOut: true }
  })
  const leftOutProblems = full.problems.filter(
    (problem) => (problem.line?.kind === 'booking' && flaggedBookings.has(problem.line.index)) || (problem.line?.kind === 'event' && flaggedEvents.has(problem.line.index))
  )
  return {
    ...reduced,
    booking: bookings[0] ?? null,
    event: events[0] ?? null,
    bookings,
    events,
    problems: [...reduced.problems.map((problem) => remapLine(problem, kept)), ...leftOutProblems],
  }
}

/**
 * Prices a whole basket in one database read. See load-basket.ts. W86b: a basket that can't be read at all (both forms
 * of a kind, or more than an order can hold) is refused before the read, as the order refuses it.
 */
export async function priceBasket(q: Queryable, input: BasketQuoteInput, options: PriceBasketOptions = {}): Promise<BasketQuoteOutput> {
  const shape = basketShapeProblem(input)
  if (shape) throw orderRefusal(shape)
  return priceFromFacts(input, await loadBasketFacts(q, input), options)
}
