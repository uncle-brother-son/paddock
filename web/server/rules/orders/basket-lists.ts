// W86b (W86a plan 1, WQ110, WQ115): the basket's lists. A kind may come as the old single field (what the published
// staff app sends) or as its list; the rules only ever see lists.
import 'server-only'
import type { BasketBooking, BasketEvent, BasketGiftCard, BasketGiftCardUsed, BasketLineRef, BasketProblem, BasketQuoteInput } from '@/contracts'
import { BASKET_SHAPE_CONFLICT_MESSAGE, basketTooLargeMessage, REPLACES_MEMBERSHIP_CONFLICT_MESSAGE } from './failure-messages'

export interface BasketLists {
  bookings: BasketBooking[]
  events: BasketEvent[]
  /** Gift cards bought. */
  giftCards: BasketGiftCard[]
  /** Gift cards used to pay, in the order given. */
  giftCardsUsed: BasketGiftCardUsed[]
  /** The exhausted membership the one bought here replaces, from the basket or (the old place) a booking. */
  replacesMembershipId: string | null
}

/** W86a lead call L1: so one quote can't be made to price hundreds of lines. */
export const BASKET_CAPS = { bookings: 10, events: 10, giftCards: 10, giftCardsUsed: 10, products: 30, standaloneAddons: 20 } as const

const CAP_WORDS: Record<keyof typeof BASKET_CAPS, string> = {
  bookings: 'bookings',
  events: 'events',
  giftCards: 'gift cards bought',
  giftCardsUsed: 'gift cards used to pay',
  products: 'product lines',
  standaloneAddons: 'add-ons on their own',
}

const listOf = <T>(single: T | undefined, list: T[] | undefined): T[] => list ?? (single ? [single] : [])

/** The basket's lists. With both forms of a kind sent (refused by basketShapeProblem), the list. */
export function basketLists(input: BasketQuoteInput): BasketLists {
  const bookings = listOf(input.booking, input.bookings)
  const fromBooking = bookings.find((booking) => booking.cancelExhaustedMembershipId)?.cancelExhaustedMembershipId ?? null
  return {
    bookings,
    events: listOf(input.event, input.events),
    giftCards: listOf(input.giftCard, input.giftCards),
    giftCardsUsed: listOf(input.payment?.giftCard, input.payment?.giftCards),
    replacesMembershipId: input.replacesMembershipId || fromBooking,
  }
}

/**
 * Why the basket can't be read at all, before anything is: both forms of a kind, two different memberships to replace,
 * or more of something than an order can hold. The quote and the order refuse it (a VALIDATION error).
 */
export function basketShapeProblem(input: BasketQuoteInput): BasketProblem | null {
  const both =
    (input.booking && input.bookings) || (input.event && input.events) || (input.giftCard && input.giftCards) || (input.payment?.giftCard && input.payment.giftCards)
  if (both) return { stage: 'validation', reason: 'basket_shape_conflict', message: BASKET_SHAPE_CONFLICT_MESSAGE }

  const lists = basketLists(input)
  const named = new Set([input.replacesMembershipId, ...lists.bookings.map((booking) => booking.cancelExhaustedMembershipId)].filter((value): value is string => Boolean(value)))
  if (named.size > 1) return { stage: 'validation', reason: 'replaces_membership_conflict', message: REPLACES_MEMBERSHIP_CONFLICT_MESSAGE }

  const counts: Record<keyof typeof BASKET_CAPS, number> = {
    bookings: lists.bookings.length,
    events: lists.events.length,
    giftCards: lists.giftCards.length,
    giftCardsUsed: lists.giftCardsUsed.length,
    products: (input.products ?? []).length,
    standaloneAddons: (input.standaloneAddons ?? []).length,
  }
  for (const kind of Object.keys(BASKET_CAPS) as Array<keyof typeof BASKET_CAPS>) {
    if (counts[kind] > BASKET_CAPS[kind]) {
      return { stage: 'validation', reason: 'basket_too_large', message: basketTooLargeMessage(CAP_WORDS[kind], BASKET_CAPS[kind]) }
    }
  }
  return null
}

/**
 * Whether any kind of the basket came as its list: the website, and New Order from W86d. The published staff app sends
 * single fields only. Until W86f removes the single fields, a list-form basket is the one that gets W86b's new answers
 * (the order's lists, a refusal's line) and WQ113's member prices (Wayne, 29 Nov: New Order's price boxes don't count a
 * membership in the basket until W86d).
 */
export function sentAsLists(input: BasketQuoteInput): boolean {
  return input.bookings !== undefined || input.events !== undefined || input.giftCards !== undefined || input.payment?.giftCards !== undefined
}

/** A line's reference for its problems: its kind, its place in its own list, and its id when one was sent. */
export function lineRef(kind: BasketLineRef['kind'], index: number, lineId?: string | null): BasketLineRef {
  return { kind, index, ...(lineId ? { lineId } : {}) }
}
