// New in W10: an order T1 leaves pending for Stripe (W03-plan 2.1 and 2.5). Its record is the order
// row itself, with this snapshot in orders.reader_payment, committed before any Stripe call. W11 adds
// the reader's. W13 adds the membership's part (what the subscription needs) and the compensation mark.
import 'server-only'
import type { PlaceOrderInput } from '@/contracts'
import type { Queryable } from '@/server/db'
import type { NewsTicks } from '@/server/rules/customer/news-consents'
import { basketLists } from './basket-lists'

/**
 * What a pending order carries in orders.reader_payment. A superset of the old reader snapshot
 * (backend/paddock/shared/readerOrderRollback.ts, ReaderPaymentSnapshot), so the old code can still
 * read a Worker order: `flow`, `expected_amount`, `save_card`, `save_address_to_customer`,
 * `gift_card_redemption`, `payment_intent_id` (the reader's) and `created_at` mean what they meant
 * there. The rest is new (W03-plan 2.5).
 */
// Types, not interfaces, so they can be bound to a query as jsonb.
type PendingCommon = {
  flow: 'checkout'
  /** Who placed it: staff, for every order the staff app sends. */
  channel: 'staff'
  /** The card's or the reader's part, in pounds: what Stripe takes and T2 checks, to the penny. */
  expected_amount: number
  /** Whether T2 saves the order's delivery address to the customer, as old finalise did. */
  save_address_to_customer: boolean
  /** The request that placed it, to find its log. */
  request_id: string
  gift_card_redemption?: { gift_card_id: string; amount: number }
  /** W86c1 (WQ115): several gift cards used to pay, in the order given, instead of `gift_card_redemption`. */
  gift_card_redemptions?: Array<{ gift_card_id: string; amount: number }>
  /** When T1 wrote it (the transaction's time). */
  created_at?: string
  /**
   * W12 (W10 review L1): the booking as T1 wrote it (it was written `confirmed`), so the undo can see
   * whether old code has changed it since (cancelled, moved, a guest added or removed) and refuse
   * (`changed_since`) rather than give its places and pass session back a second time. Absent on an
   * order with no booking, and on a record written before W12. W86c1: an order of one booking still writes it.
   */
  held_booking?: HeldBooking
  /**
   * W86c1 (W86a plan 4.4): an order of several bookings, each as T1 wrote it, with its id, in basket order, instead of
   * `held_booking`. Read with heldBookingsOf, which also reads `held_booking` (orders pending across the release).
   */
  held_bookings?: Array<HeldBooking & { booking_id: string }>
  /**
   * W13: the membership the order sells, written by T1 with everything its subscription needs, so a
   * retry (here, or reconcile's) sends exactly the same requests under the same keys. The old reader
   * snapshot's `membership` fields (`plan_id`, `plan_name`, `billing_frequency`, `price`,
   * `first_payment_amount`, `membership_row_id`) mean what they meant there, so the old finalise can
   * still read a Worker membership order (W03-plan 3.2, switching back).
   */
  membership?: PendingMembership
  /**
   * W13: the customer's exhausted subscription to cancel last (Q8), the old snapshot's field. Its
   * membership row is cancelled locally by T2, not T1, so the undo never has a membership to put back
   * (the old snapshot's `exhausted_membership_previous` is never written).
   */
  exhausted_membership_stripe_id?: string
  /** W13: the exhausted membership's row, which T2 marks cancelled with no add-on credits, as createOrder did. */
  replaces_membership_id?: string
  /**
   * W13: written (and committed) before the first step that reverses money: cancelling the order's new
   * subscription, refunding what Stripe took. T2 refuses an order carrying it, for good: a refunded
   * payment still reads `succeeded`. Only the undo, once every step is confirmed, ends it (with the order).
   */
  compensation?: Compensation
}

/** W13: what the membership's subscription needs, and what is known of it once made. */
export type PendingMembership = {
  plan_id: string
  plan_name: string
  billing_frequency: 'monthly' | 'yearly'
  /** The plan's price for the frequency, in pounds: what Stripe's price must be, to the penny. */
  price: number
  /** The price less the promo's share (the old field's meaning). */
  first_payment_amount: number
  /** What the subscription's first invoice takes from the card, in pounds: 0 on the reader (the tap took it). */
  first_invoice: number
  /** The one-off coupon on the first invoice, in pounds: the price less first_invoice. 0 means none. */
  coupon_amount: number
  /** The coupon's name on the Stripe invoice, as the old route named it. */
  coupon_name: string
  /** The plan's Stripe price for the frequency, as T1 read it. Null when the plan has none (refused in T1). */
  stripe_price_id: string
  /** The plan's add-on credits, for the row T2 writes. */
  addons_included: number
  /** Buy-new (Q3, bug 5): the row T1 wrote so the booking could draw its credit; T2 patches it. */
  membership_row_id?: string
  /** Set once Stripe has made the subscription (the guarded write after it), else found by reconcile. */
  subscription_id?: string
  /** The first invoice's PaymentIntent, when it took money (null when the coupon covered it). */
  subscription_payment_intent_id?: string | null
  /**
   * W13a (B1): the reader's finalise is about to ask Stripe for the subscription (membership.ts,
   * markSubscriptionStarting): when (the database's clock) and which press. A compensation that found no
   * subscription waits while it is younger than SUBSCRIPTION_START_GUARD_SECONDS, then lists Stripe again.
   */
  subscription_started_at?: string
  subscription_started_by?: string
}

/** W13: the compensation mark. */
export type Compensation = {
  why: string
  started_at: string
}

/** The booking a pending order holds, as T1 wrote it. */
export type HeldBooking = { session_id: string; party_size: number }

/**
 * A saved-card order (W10). It never has `payment_intent_id`: that field is the old reader's, and the
 * old sweep, the stuck list and the booking checks read an order that has one as an open reader
 * payment. The old sweep would then try to cancel the charge through the terminal route and roll the
 * order back. The charge's PaymentIntent goes in `charge_payment_intent_id` once T2 has seen it succeed.
 */
export type CardSnapshot = PendingCommon & {
  method: 'card'
  save_card: false
  /** The customer's Stripe customer and saved card, as T1 read them under the customer's lock. */
  stripe_customer_id: string
  payment_method_id: string
  /** What the charge says on Stripe, fixed here so a retry sends exactly the same request. */
  charge_description: string
  /** Set by T2 when the charge has been seen to succeed. */
  charge_payment_intent_id: string | null
  /**
   * W12: the mode of the Stripe key the charge is sent with (true for live), written by T1, so reconcile
   * takes "no payment for this order in Stripe" as "nothing was taken" only from a key of this mode.
   */
  livemode?: boolean
}

/**
 * A reader order (W11), as createOrder's reader branch left it, but committed by T1 before the intent
 * exists (bug 14). Once Stripe has made the intent, `payment_intent_id` and the Stripe customer it is
 * for are written onto it (reader-intent.ts): the old reader's own field, on purpose, so the old
 * finalise, cancel, sweep and stuck list can still read a Worker reader order (W03-plan 3.2, switching
 * back), and the old booking checks keep the booking safe while the payment is open.
 */
export type ReaderSnapshot = PendingCommon & {
  method: 'reader'
  /** The customer agreed to save the card: the intent asks Stripe for a reusable one, and T2 saves it. */
  save_card: boolean
  /** The customer's Stripe customer: as T1 read it (null when they have none yet), then the one the intent is for. */
  stripe_customer_id: string | null
  /** The reader's intent, once Stripe has made it. */
  payment_intent_id?: string
  /**
   * The Stripe mode the intent was made in (true for live), written with it (W11a, review L1). Stripe
   * answers 404 for an intent made with a key of the other mode, so cancel and reconcile take a 404 as
   * "never existed" only from a key of this mode. W12: T1 writes the key's mode first, so an order held
   * before its intent was written carries it too (reconcile's listing).
   */
  livemode?: boolean
}

/**
 * W89c (W89a plan L1): a website order, the reader's pieces for a customer's own card: T1 commits it before the
 * PaymentIntent exists, then the Worker makes the intent (`<orderId>:website-intent`), writes it here
 * (`payment_intent_id`, the reader's own field, so money-left.ts reads the order as one card payment, as a reader's),
 * and the customer confirms it in the browser. One settle function finishes it (website-settle.ts): the page, Stripe's
 * `payment_intent.succeeded` notice and reconcile. T2 records `card`, or `split` with a gift card.
 *
 * W89d (W89a plan 3.3, L9, L10): a membership bought here carries `membership` (PendingCommon's, as the card's and the
 * reader's records do: the plan, its price, the Stripe price, a coupon covering its whole first invoice, as the reader's,
 * since the one payment takes the first payment with the rest; and the buy-new row T1 wrote when the order draws on it),
 * and settle starts its subscription before T2. With nothing to pay today (store credit or gift cards cover it all) the
 * card is saved by a SetupIntent instead (`setup_intent_id`, never `payment_intent_id`, so nothing reads it as a card
 * payment), and `expected_amount` is 0. Never `exhausted_membership_stripe_id` or `replaces_membership_id`: online, a
 * customer with an active membership can't buy another (WQ120), so nothing is replaced (Q8 never arises).
 */
export type WebsiteSnapshot = Omit<PendingCommon, 'channel'> & {
  method: 'website'
  /** The customer, on the website (the order's own customer: the token's, or a guest's new record). */
  channel: 'customer'
  /**
   * Save the card the customer pays with (their "Save this card", or W89d a membership bought with a new card): the
   * intent asks Stripe for a reusable one, T2 saves it.
   */
  save_card: boolean
  /** The customer's Stripe customer: as T1 read it (null when they have none yet), then the one the intent is for. */
  stripe_customer_id: string | null
  /** Paying with the customer's saved card (signed in): the card T1 read under the customer's lock, put on the intent. */
  payment_method_id?: string
  /** The intent, once Stripe has made it. */
  payment_intent_id?: string
  /** W89d (W89a plan L10): a membership with nothing to pay today: its card-save (SetupIntent), once Stripe has made it. */
  setup_intent_id?: string
  /** The Stripe mode of the key the intent is made with (true for live), as the reader's record. */
  livemode?: boolean
  /**
   * W89a plan L5 (WQ140: a guest is only ever a new email): T1 made the customer's record. The undo removes it with the
   * order when nothing else names it (undo-order.ts), so a refused first attempt leaves no account behind.
   */
  customer_made?: true
  /**
   * W89a plan 2.1 and 2.2: what T2 saves to a signed-in customer's record where it holds none (never over one held):
   * the date of birth they gave, the mobile, and the delivery address (`address`: the order's own). The news ticks turn
   * consent on, never off (W92e2: each with its audit row, customer/news-consents.ts). Absent for a guest's new record,
   * which T1 wrote with them.
   */
  save_if_none?: { date_of_birth?: string; phone?: string; address?: true; email_news?: true; text_news?: true }
  /** T2: the card that paid, as Stripe's charge gives it (W89a plan 3.1 step 7: for the confirmation and the receipt). */
  card?: { brand: string | null; last4: string | null; wallet: string | null }
}

/** W92e2: the news ticks a website order's where-none save carries (none for any other record). */
export const newsTicksOf = (saveIfNone: WebsiteSnapshot['save_if_none'] | undefined): NewsTicks => ({
  emailNews: saveIfNone?.email_news === true,
  textNews: saveIfNone?.text_news === true,
})

export type PendingSnapshot = CardSnapshot | ReaderSnapshot | WebsiteSnapshot

/**
 * W92o3 (the W92o review's S1): the snapshot as the record of a removed order keeps it (`order.undo`, and staff's close by
 * hand): all of it but the mobile and the date of birth the customer typed at checkout. Nothing reads those two there, and
 * the record is kept for good, past the day they close their account.
 */
export function snapshotForRecord(snapshot: PendingSnapshot | null): PendingSnapshot | null {
  if (!snapshot || !('save_if_none' in snapshot) || !snapshot.save_if_none) return snapshot
  const asked = { ...snapshot.save_if_none }
  delete asked.phone
  delete asked.date_of_birth
  return { ...snapshot, save_if_none: asked }
}

/**
 * How long a pending order that isn't a Worker card or reader order counts as still being processed
 * (W03-decisions Q10, Q14). A Worker card or reader order counts until it is settled, however old. W89c (W89a plan L18):
 * a website order too.
 */
export const PROCESSING_MINUTES = 15

/**
 * W89c: the pending methods the Worker writes, as SQL text for `reader_payment->>'method' IN (...)`: the saved card, the
 * reader and the website. Every read that asks "is this order still being paid?" (Q10, WQ118, reconcile, the stuck
 * list, changed-elsewhere, the payment date change) names them through this, so a new method is added in one place.
 */
export const WORKER_PENDING_METHODS_SQL = "('card', 'reader', 'website')"

/**
 * W92lmn2 (the W92lmn review's S1 and O1): whether an order of the customer's still being paid for holds a membership or
 * session pass it is buying, as SQL text; `customer` is the customer's id in the query around it. T1 writes a pass always,
 * and a membership (`active`, Herd with its add-on credits when yearly) when something in the order draws on it, so until
 * T2 they read as paid for: member prices, session and add-on credits, all for nothing. And once anything else names one,
 * the undo of its order can't remove it: the order is stuck, and the customer keeps what they never paid for.
 *
 * So while this is true nothing of theirs that would read them is priced or written: their own booking changes
 * (bookings/customer-change.ts) and any website order (website-order.ts), and at the desk a New Order (place-order.ts),
 * add-ons (bookings/add-guest.ts) and a Move (bookings/move.ts). Whoever took the order, and however old it is: it ends
 * with its payment (T2) or its undo. Every one of them asks it after the customer's lock, which T1 takes first, so of an
 * order and a change pressed at once the second sees the first.
 */
export const buyingUnpaidSql = (customer: string): string => `(EXISTS (
    SELECT 1 FROM customer_memberships bm JOIN order_line_items bl ON bl.id = bm.order_line_item_id JOIN orders bo ON bo.id = bl.order_id
    WHERE bm.customer_id = ${customer} AND bo.payment_status = 'pending')
  OR EXISTS (
    SELECT 1 FROM customer_session_passes bp JOIN order_line_items bl ON bl.id = bp.order_line_item_id JOIN orders bo ON bo.id = bl.order_id
    WHERE bp.customer_id = ${customer} AND bo.payment_status = 'pending'))`
const BUYING_UNPAID_SQL = `SELECT ${buyingUnpaidSql('$1::uuid')} AS unpaid`

/** The same, asked on its own. */
export async function buyingUnpaid(db: Queryable, customerId: string): Promise<boolean> {
  const [row] = await db.query<{ unpaid: boolean }>(BUYING_UNPAID_SQL, [customerId])
  return row?.unpaid === true
}

/**
 * T1's bookings, for the pending record (W12): each one's session and party size, as written (status `confirmed`).
 * W86c1 (W86a plan 4.4): one booking is recorded as before, in `held_booking`, so a single-booking order's record is
 * unchanged; several are `held_bookings`, each with the id T1 gave it. `ids` are the bookings' ids, in basket order.
 */
export function heldBookings(input: PlaceOrderInput, ids: readonly string[]): Pick<PendingCommon, 'held_booking' | 'held_bookings'> {
  const { bookings } = basketLists(input)
  const [only] = bookings
  if (!only) return {}
  if (bookings.length === 1) return { held_booking: { session_id: only.sessionId, party_size: only.guests.length } }
  return {
    held_bookings: bookings.map((booking, i) => ({ booking_id: ids[i] as string, session_id: booking.sessionId, party_size: booking.guests.length })),
  }
}

/**
 * W86c1: what the record holds, as a list, whichever form it was written in: `held_bookings`; else the one
 * `held_booking` of a record written before W86c1 (or of a single-booking order), with no id; else none.
 */
export function heldBookingsOf(snapshot: Pick<PendingCommon, 'held_booking' | 'held_bookings'> | null | undefined): Array<HeldBooking & { booking_id?: string }> {
  if (snapshot?.held_bookings) return snapshot.held_bookings
  return snapshot?.held_booking ? [snapshot.held_booking] : []
}

/**
 * W86c1 (WQ115): the gift cards used to pay, for the pending record: one as before (`gift_card_redemption`), several
 * as `gift_card_redemptions`.
 */
export function giftCardRedemptions(input: PlaceOrderInput): Pick<PendingCommon, 'gift_card_redemption' | 'gift_card_redemptions'> {
  const used = basketLists(input).giftCardsUsed.map((card) => ({ gift_card_id: card.giftCardId, amount: card.amount }))
  const [only] = used
  if (!only) return {}
  return used.length === 1 ? { gift_card_redemption: only } : { gift_card_redemptions: used }
}

/**
 * What the charge says on Stripe, word for word as createOrder built it: the kinds of thing in the
 * basket, in its order. A membership never appears: createOrder named it only when no subscription had
 * been made, which on the card can't happen (W13: the subscription comes before the charge). W86c1: several of a kind
 * are said in the plural; one of each is word for word as before (a retried charge sends the description fixed at T1).
 */
export function chargeDescription(input: PlaceOrderInput): string {
  const { bookings, giftCards, events } = basketLists(input)
  const addons = [...bookings.flatMap((booking) => booking.addons ?? []), ...(input.standaloneAddons ?? [])]
  const kind = (count: number, one: string, several: string): string | null => (count === 0 ? null : count === 1 ? one : several)
  const parts = [
    kind(bookings.length, 'booking', 'bookings'),
    addons.length > 0 ? 'add-ons' : null,
    (input.products ?? []).length > 0 ? 'merchandise' : null,
    input.sessionPassTypeId ? 'session pass' : null,
    kind(giftCards.length, 'gift card', 'gift cards'),
    kind(events.length, 'event', 'events'),
  ]
  return `Staff-created order for ${parts.filter(Boolean).join(', ')}`
}
