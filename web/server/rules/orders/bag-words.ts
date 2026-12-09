// Brief W86e (W86a plan 6): what the website's bag says about a line it can't sell as it is, and about the bag
// itself. The customer's words, not staff's: the rule's own reasons (price-basket.ts, the online booking rule) are
// turned into these by bag-quote.ts.
import 'server-only'
import type { BagProblemReason } from '@/contracts'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const BAG_WORDS = {
  session_full: 'This session is now full.',
  not_enough_spaces: (left: number) => `Only ${plural(left, 'space is', 'spaces are')} left in this session.`,
  too_many_people: (most: number) => `This session takes up to ${plural(most, 'person', 'people')}.`,
  booking_closed: 'Online booking for this session has closed.',
  session_unavailable: "This session isn't available.",
  already_booked_that_day: 'You already have a session on this day.',
  addon_unavailable: "An add-on on this booking isn't available. Edit the add-ons to carry on.",
  details_needed: "Some details are missing. Check everyone's name, and the date of birth asked for.",
  event_full: 'This event is now full.',
  not_enough_places: (left: number) => `Only ${plural(left, 'place is', 'places are')} left on this event.`,
  members_only: 'This event is for members only.',
  not_released_yet: "Members can book this event now. It isn't open to everyone yet.",
  event_started: 'This event has already started.',
  event_cancelled: 'This event has been cancelled.',
  event_twice: 'This event is already in your bag.',
  sold_out: 'Sold out.',
  quantity_reduced: (left: number) => `Only ${left} left. Quantity reduced to ${left}.`,
  not_on_sale: {
    product: "This product isn't on sale.",
    members_only_product: 'Only members can buy this.',
    event: "This event isn't on sale.",
    membership: "This membership isn't on sale.",
    session_pass: "This session pass isn't on sale.",
    gift_card: "This gift card isn't on sale.",
  },
  amount_not_allowed: {
    /** Not one of the type's amounts on sale, and the type takes no Other amount. */
    gift_card: "This amount isn't available.",
    /** W93d (WQ231; draft words): a physical card at an amount that isn't one of its type's amounts on sale. */
    physical_gift_card: "This amount isn't available for a physical gift card. Choose one of the amounts on the gift card page.",
  },
  /** WQ120 (Wayne, 29 Nov). */
  already_a_member: 'You already have a membership. To change it, contact us.',
  empty_bag: 'Your bag is empty.',
  postage_unavailable: "Delivery isn't available right now. Please try again later.",
  cannot_buy: "This can't be bought right now.",
  // promo_code: the promo rule's own words (promo/promo-codes.ts), which are already the customer's.
} as const satisfies Record<Exclude<BagProblemReason, 'promo_code'>, unknown>
