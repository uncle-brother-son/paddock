import { z } from 'zod'
import { adminGetOrderLineItemsOutputSchema } from './admin'

// --- W91a (the staff app's Orders page; the lead's notes of 2 Dec, gaps 3 to 5): GET /api/v1/staff/orders/:orderId/detail,
// an order as the Orders page opens it. Every line, the add-ons bought with a booking too (they live in
// addon_order_lines, which the lines read never listed), each under its booking with the booking's places; how it was
// paid, in parts, with what has gone back to each; and how its products reach the customer. A read: nothing is written.
// The lines read (`GET orders/:orderId/lines`) is unchanged, so a staff app published before W91a reads it as before.
//
// In a file of its own, exported last from index.ts, so the types printed for the staff app (workerContracts.ts) only
// gain these.

export const orderDetailRouteInputSchema = z.object({ orderId: z.string() })
export type OrderDetailRouteInput = z.infer<typeof orderDetailRouteInputSchema>

/** One place on a booking line: who, and how it was paid, as booking_guests holds them. */
export const orderDetailPlaceSchema = z.object({
  name: z.string(),
  /** `account_holder` or `additional_guest`. */
  guest_type: z.string(),
  /** What the place cost, as stored (a credit place holds its value, not money taken); null on a private booking, priced as a whole. */
  unit_price: z.string().nullable(),
  /** How it was paid, as stored: `paid`, `session_pass_credit` or `membership_credit`; null where nothing was recorded. */
  pay_by: z.string().nullable(),
})
export type OrderDetailPlace = z.infer<typeof orderDetailPlaceSchema>

/**
 * A line of the order: a row of the lines read (`order_line`), or an add-on bought with a booking (`addon_line`, a row
 * of addon_order_lines: its `id` is that row's, `item_type` is `addon`, and it is refunded from its booking, never from
 * the order's lines).
 */
export const orderDetailLineSchema = adminGetOrderLineItemsOutputSchema.element.extend({
  source: z.enum(['order_line', 'addon_line']),
  /** An add-on line: the booking line of this order it sits under; null when its booking's line is on another order. */
  under_line_id: z.string().nullable(),
  /**
   * The booking's first line (any order): the booking's places as it stands now, account holder first (a guest added
   * later by Add Guest is listed here too, and a removed one is gone). Null on every other line, and on a later line
   * for the booking, which names this one's order (`places_on_order`). A place can't be tied to the order that paid for
   * it: New Order, Add Guest and the flows stamp places and lines from different clocks.
   */
  places: z.array(orderDetailPlaceSchema).nullable(),
  /**
   * A booking line: its session's start, as stored (London wall-clock digits labelled UTC, like the money list's
   * `sessionStart` and every session time: shown as written, never converted); null on every other line.
   */
  session_start: z.string().nullable(),
  /**
   * A booking line that isn't the booking's first (a later payment for it: an added guest, a dearer move, a settle): the
   * order whose line lists the places ("PAD-10048"); null on every other line.
   */
  places_on_order: z.string().nullable(),
  /** An add-on line: how it was paid (`paid` or `membership_credit`) and when it was removed, if it was; null on every other line. */
  addon_redemption_source: z.string().nullable(),
  addon_removed_at: z.string().nullable(),
  /** An add-on line whose price an older order counted inside its session line (before W05c): it adds nothing more to the total. */
  addon_in_session_line: z.boolean(),
  /** What the line adds to the order's total (an add-on on a credit, or inside its session line: 0.00). */
  counts_for: z.string(),
})
export type OrderDetailLine = z.infer<typeof orderDetailLineSchema>

/**
 * One part of how the order was paid. Money parts (`card`, `gift_card`, `store_credit`, `cash`) add up to the order's
 * total less its discount; `discount` is what the code took off; credits (`pass_credit`, `membership_credit`,
 * `addon_credit`) are counted, not money.
 */
export const orderDetailPaymentSchema = z.object({
  kind: z.enum(['card', 'gift_card', 'store_credit', 'cash', 'discount', 'pass_credit', 'membership_credit', 'addon_credit']),
  /**
   * The part in words: "Card · Visa •••• 4242" or "Apple Pay · Visa •••• 4242" (a website order holds its card), "Saved
   * card" or "Card reader" (a staff order doesn't), "Gift card •••• 8FZJ" (last four only), "1 pass session from 10
   * Session Pass".
   */
  label: z.string(),
  /** Money the part paid (a discount: what it took off); null for credits. */
  amount: z.string().nullable(),
  /** Credits: how many; null for money. */
  count: z.number().nullable(),
  /**
   * What has gone back to this part: card refunds to this card payment, cash handed back, store credit put back when
   * the order wasn't completed; null where nothing goes back to the part itself (a gift card's money is refunded as
   * store credit, `given_back_as_store_credit`).
   */
  refunded: z.string().nullable(),
  /** A card part: the card as the order holds it (a website order's); null on every other part, and where none is held. */
  card: z.object({ brand: z.string().nullable(), last4: z.string().nullable(), wallet: z.string().nullable() }).nullable(),
})
export type OrderDetailPayment = z.infer<typeof orderDetailPaymentSchema>

/** How the order's products reach the customer. */
export const orderDetailDeliverySchema = z.object({
  /** `delivery`: posted to the address; `collection`: collected at the club (no delivery address). */
  method: z.enum(['delivery', 'collection']),
  address: z
    .object({ name: z.string().nullable(), line1: z.string().nullable(), line2: z.string().nullable(), city: z.string().nullable(), postcode: z.string().nullable(), country: z.string().nullable() })
    .nullable(),
  /** Standard or Express, as the order recorded it; null where it recorded neither. */
  postage: z.enum(['standard', 'express']).nullable(),
  /** The delivery charge (its postage line); null when the order has no postage line. */
  charge: z.string().nullable(),
})
export type OrderDetailDelivery = z.infer<typeof orderDetailDeliverySchema>

/**
 * W104: what the order has to hand over at the club (products not posted, physical gift cards to pick up): whether any
 * of it is still here, and when staff marked it ready (`POST orders/:orderId/ready`), which emailed the customer.
 */
export const orderDetailCollectSchema = z.object({
  still_here: z.boolean(),
  ready_at: z.string().nullable(),
})
export type OrderDetailCollect = z.infer<typeof orderDetailCollectSchema>

export const orderDetailRouteOutputSchema = z.object({
  order_id: z.string(),
  /** "PAD-10053". */
  order_number: z.string().nullable(),
  order_total: z.string(),
  discount_amount: z.string(),
  /** Each line, in the order's order, each booking's add-ons straight after it; add-ons whose booking's line is on another order last. */
  lines: z.array(orderDetailLineSchema),
  /** What the lines add up to (`counts_for`), and whether that is the order's total. */
  lines_total: z.string(),
  lines_add_up: z.boolean(),
  payments: z.array(orderDetailPaymentSchema),
  /** What the money parts paid together, and whether that is the order's total less its discount. */
  paid_total: z.string(),
  paid_adds_up: z.boolean(),
  /** Store credit given back on the order's refunds (whatever part the money came from). */
  given_back_as_store_credit: z.string(),
  /** Null when the order has no product and no delivery address. */
  delivery: orderDetailDeliverySchema.nullable(),
  /** W104: null when the order has nothing to hand over at the club, or isn't paid. */
  collect: orderDetailCollectSchema.nullable(),
})
export type OrderDetailRouteOutput = z.infer<typeof orderDetailRouteOutputSchema>
