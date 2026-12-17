// W14 (W03-plan 3.2, W03-decisions Q7): which kinds of order the Worker takes. The rest answer
// ORDER_PATH_OFF before anything is touched. W16: the old code is gone, so this is an emergency off switch:
// a kind switched off places nothing, and the staff app says so.
import 'server-only'
import type { PlaceOrderInput } from '@/contracts'
import { ApiError } from '@/server/http/errors'

/**
 * The kinds the ORDER_SWITCH secret can list, comma or space separated. Empty or unset means every
 * kind is off. W17 (D-plan 4.9): `booking_changes` (every step D booking change that moves money) and
 * `reader_flows` (Move, Settle and Add Guest on the reader) are checked by the booking routes as each
 * slice builds them (server/rules/bookings/booking-switch.ts); a card flow also needs `saved_card`, and
 * (W18) a reader flow also needs `reader`. Taking `reader` out stops New Order's reader now, and the booking
 * changes on the reader as W19 / W20 / W24 move them to the Worker (until then they are the old Retool code,
 * which reads no switch).
 *
 * W27 (E-plan 4.10, lead call L3): `order_refunds` (an order's lines refunded, and money owed on an order given) and
 * `event_cancels` (an event place, booking or whole event cancelled with money back) are step E's, checked by its
 * routes as W28 and W30 build them (server/rules/refunds/refund-switch.ts). Both are off until the lead adds them to
 * the secret, and neither turns any order or booking change on.
 *
 * W33 (E-plan 4.11, lead call L9): `customer_cancels` is the website's own cancels (/api/v1/customer/.../cancel and
 * their quotes), checked by server/rules/customer/cancel-switch.ts. Off until the website is built and the lead adds
 * it; it turns nothing else on, and no staff route asks for it.
 *
 * W36 (F-plan 4.11, lead call L3): `membership_changes` is step F's one kind, for its three actions that touch Stripe
 * (a membership's cancel and undo, a payment date change, and moving memberships to a replaced card), checked by
 * server/rules/memberships/membership-switch.ts as W40 to W42 build them. Off until the lead adds it to the secret;
 * it turns nothing else on. Step F's other actions (credits, Herd, store credit, gift cards, customers) are one
 * transaction with nothing to stop part way, and need no kind.
 *
 * W41a (lead call, 17 Nov 2026): `payment_date_changes` is the payment date change's own kind (the new press, and
 * the legacy change-payment-date route's guard), so it can be switched off, and the old way put back, without taking
 * W40's cancel and undo with it. `membership_changes` keeps the cancel, the undo and (W42) the replaced card. Off
 * until the lead adds it to the secret; it turns nothing else on.
 *
 * W42 (brief item 1): `card_moves` is the replaced card's own kind, as W41a's for the date change: on, saving a
 * customer's card also moves each of their live memberships' renewals to it (server/rules/customers/saved-card.ts).
 * Off (W68, H5), the save is refused, and (W68a) so is its setup intent, before any tap, whatever `membership_changes`
 * says (which keeps the cancel and the undo only). It turns nothing else on.
 * W42a: on, an order's T2 that writes a membership or saves a card on the reader also leaves a card step for each of
 * the customer's live memberships against their saved card (finalise-order.ts); W68: off, T2 finishes the order, saves
 * no card and leaves no step.
 *
 * W43 (brief item 1; F-plan 4.8): `lapse_sweep` is the lapse sweep's own kind. On, each scheduled run cancels the
 * payment-needed bookings past their deadline (server/rules/bookings/lapse-sweep.ts) before it reconciles. Off (W68,
 * H5), lapsing pauses: a booking past its deadline keeps its places until the kind is on again. There is no other sweep
 * (the database's own went with migrations 028 and 034). No route asks for it, and it turns nothing else on.
 *
 * W47r (brief item 1): `payment_retries` is "Try the payment again now"'s own kind: a past-due member's open renewal
 * invoice paid from the desk on their saved card (server/rules/memberships/retry-payment.ts). Asked by its press and
 * its quote, and by nothing else. Off until the lead adds it to the secret; it turns nothing else on, and no other
 * kind turns it on. Reconcile never asks: a retry held when the kind is switched off is still settled.
 *
 * W48 (G-plan 4.6, lead call L3): `plan_changes` is step G's one kind, for its three actions that touch Stripe and
 * the members already on a plan: a membership plan made, a plan's price changed (which moves its live members to the
 * new price), and a plan put on or taken off sale (server/rules/catalog/plan-switch.ts). No route asks for it until
 * W57 builds them. Off until the lead adds it to the secret; it turns nothing else on, and no other kind turns it on.
 * Step G's other actions (prices of everything else, bands, promo codes, stock, sessions, staff, check-in and the
 * reads) are one transaction with nothing to stop part way, and need no kind. Reconcile never asks: a price change
 * that is held, and a member's move that was left, are still finished.
 *
 * W89c (W89a plan L19): `website_orders` is the website's own orders (POST /api/v1/{customer|shop}/orders) and the
 * checkout's email check, checked by server/rules/orders/website-switch.ts. Off until the lead adds it (after the
 * end-to-end run, W90d); off, those routes answer "switched off" in the customer's words before anything is read. It
 * turns nothing else on, and no other kind turns it on. Settle, the webhook and reconcile never ask: an order placed
 * while it was on is still finished, or undone, once it is off.
 *
 * W92d (migration 043, lead call L-A15): `card_expiry_fill` is the card-expiry fill's own kind. On, each scheduled run
 * (after reconcile) reads up to 5 customers' saved cards that have no expiry from Stripe and writes the two expiry
 * columns (server/rules/customers/card-expiry-fill.ts); off, it reads and writes nothing. Every card saved from 043 on
 * has its expiry already: the fill is for the cards saved before, so the lead turns it on after 043 is applied and the
 * W92d Worker is live, and may turn it off once the run's log says none is left. No route asks for it, it turns
 * nothing else on, and no other kind turns it on.
 *
 * W92e (the W92 account plan's lead call L-A2): `customer_details` is the customer's own account changes on the
 * website: Personal info (names, mobile, address), Preferences, and the Resend buttons (a guest's waiver email, a gift
 * card's), each a route under /api/v1/customer/ checked by server/rules/customer/account-switch.ts in its gate, before
 * its press key is claimed. Off until the lead adds it after batch 1's live check; off, the pages still show and read,
 * and a press is refused (ACCOUNT_PATH_OFF) in the customer's words with nothing written. W92j's Change email joins it.
 * It turns nothing else on, and no other kind turns it on. No money: nothing to finish or undo once it is off.
 *
 * W92g (the W92 account plan's lead call L-A2): `customer_memberships` is the customer's own membership changes on the
 * website: Cancel membership (its quote and its press) and Keep my membership from W92g (W92h: the card presses have
 * their own kind, `customer_cards`, below). Each of W92g's routes under /api/v1/customer/memberships/:membershipId/
 * (cancel/quote, cancel and keep; not W92i's two retry-payment routes there, which ask `customer_payments`, below)
 * asks it in its gate (server/rules/customer/account-switch.ts), before its press key is claimed, together with
 * `membership_changes` (the kind staff's cancel and undo of the same Stripe subscription need), so stopping staff's
 * stops the website's too. Off until the lead adds it after batch 2's live check; off, the Membership page and the
 * Dashboard still show and read, and a press (or the cancel's quote) is refused (ACCOUNT_PATH_OFF) in the customer's
 * words with nothing written. It turns nothing else on, and no other kind turns it on. Reconcile never asks: a change
 * left with no clear answer from Stripe is still finished once the kind is off.
 *
 * W92h (the W92 account plan's lead call L-A2): `customer_cards` is the customer's own card presses on the website:
 * Update card and Add card (POST /api/v1/customer/card/setup, the card-save Stripe's form confirms, and POST
 * /api/v1/customer/card, the card it left saved by W42's rule). Each asks it in its gate
 * (server/rules/customer/account-switch.ts), before its press key is claimed, together with `card_moves` (the kind the
 * desk's save of a card needs: the same rule and the same card steps), so stopping the desk's stops the website's too.
 * Off until the lead adds it after batch 3's live check; off, Personal info, the Membership page and the Dashboard still
 * show and read, and a press is refused (ACCOUNT_PATH_OFF) in the customer's words with nothing asked of Stripe and
 * nothing written. It turns nothing else on, and no other kind turns it on. Reconcile never asks: a membership's move
 * to the new card left with no clear answer from Stripe is still finished once the kind is off.
 *
 * W92i (the W92 account plan's lead call L-A2; WQ224): `customer_payments` is the customer's own payment of a failed
 * renewal on the website: "Save card and pay" and "Pay" (GET and POST
 * /api/v1/customer/memberships/:membershipId/retry-payment, its quote and its press), W47r's rule with the customer as
 * the caller (server/rules/customer/payment-retry.ts). Each asks it in its gate
 * (server/rules/customer/account-switch.ts), before a press key is claimed, together with `payment_retries` (the kind
 * the desk's "Try the payment again now" needs: the same rule, the same record and the same one send), so stopping the
 * desk's stops the website's too. Off until the lead adds it after batch 3's live check; off, the Membership page and
 * the Dashboard still show and read, the card presses still work (`customer_cards`), and the quote and the press are
 * refused (ACCOUNT_PATH_OFF) in the customer's words with nothing read from Stripe, nothing written and nothing taken.
 * It turns nothing else on, and no other kind turns it on. Reconcile never asks: a payment left with no clear answer
 * from Stripe is still settled once the kind is off.
 *
 * W92j (Q-A6 / WQ238; the W92 account plan's lead call L-A2): `customer_email` is the customer's own Change email on the
 * website, a kind of its own (W92e's note above said it would join `customer_details`; the W92j brief gave it its own,
 * so it can be stopped without stopping Personal info): the check before a code is sent (POST
 * /api/v1/customer/email/check), the record given the sign-in's new address (POST /api/v1/customer/email/sync), and the
 * mend of a record left behind its login at sign-in (L-A16; server/rules/customer/sign-in.ts). The two routes ask it in
 * their gates (server/rules/customer/account-switch.ts), before a press key is claimed; the sign-in routes ask it before
 * they mend. Off until the lead adds it after the batch's live check; off, Personal info still shows and reads, the two
 * presses are refused (ACCOUNT_PATH_OFF) in the customer's words with nothing written, and a sign-in leaves a record as
 * it is (as before W92j). It can't stop Supabase changing a login's own email (that is Supabase's, with its own code to
 * the new address): off, such a login's record keeps its old address until the kind is on again and they next sign in.
 * It turns nothing else on, and no other kind turns it on. Reconcile never asks: a Stripe customer's email left with no
 * clear answer from Stripe is still given once the kind is off.
 *
 * W92k (the W92 account plan's lead call L-A2): `website_flows` is a customer paying in the browser for a change to a
 * booking they already have: the third method (`website`) of the flow Settle, Move and Add Guest share
 * (server/rules/bookings/website-flow.ts). The three rules ask it of every customer's press, however that press is paid
 * for, together with `booking_changes` (the kind the desk's same changes need), before anything is read
 * (server/rules/customer/account-switch.ts), so stopping the desk's stops the website's too; W92l to W92n's routes ask it
 * in their gates as well, beside a kind of their own (`customer_bookings`). Off until the lead adds it after those
 * slices' live check: until then no route starts one. It turns nothing else on, and no other kind turns it on; a staff
 * press never asks it. The finish (POST /api/v1/customer/booking-payments/:pendingId/finish), Stripe's notice and
 * reconcile never ask: a payment started while it was on is still finished, undone or refunded once it is off.
 *
 * W92o (the W92 account plan's lead call L-A2; Q-A7, WQ244): `customer_close` is a customer closing their own account on
 * the website, or being sent a copy of what the club holds about them: what closing would do (GET
 * /api/v1/customer/close), the 6-digit code (POST /api/v1/customer/close/code), the close (POST /api/v1/customer/close)
 * and the copy (GET and POST /api/v1/customer/export). Each asks it in its gate (server/rules/customer/account-switch.ts),
 * before a press key is claimed, and asks no other kind: a membership has to have ended before an account is closed
 * (WQ253), so a close changes nothing in Stripe. Off until the lead adds it after the batch's live check, with migration
 * 047 applied; off, all five are refused (ACCOUNT_PATH_OFF) in the customer's words with nothing read, written or sent. It
 * turns nothing else on, and no other kind turns it on. The schedule never asks: an account closed while it was on still
 * has its sign-in removed and its name taken away once it is off (server/rules/customer/closed-accounts.ts), and an email
 * already owed is still sent.
 *
 * W92p (WQ261): `booking_reminders` is the 5-minute schedule's booking reminders, 24 hours before a session or an event
 * (server/rules/email/reminders.ts), and the "Don't send me reminders" link in a guest's reminder (POST
 * /api/v1/shop/reminders/stop, the page /reminders/stop). Off until the lead adds it after the W92p live check, with
 * migration 049 applied; off, the schedule owes no reminder and reads nothing for them, and the link's press answers
 * `off` (the page says reminders aren't being sent just now) with nothing written. A reminder already owed is still sent. It turns nothing else on, and no other kind turns it on. An event's new
 * time (W92p item 4) and the desk's cancel and move emails ask no kind: they are owed once 049 (and 044, 046) are applied.
 *
 * W96 (WQ278 to WQ284, WQ366): `member_plan_changes` is a member's change of plan, at the desk and online: its quote, the
 * change and its undo (server/rules/memberships/plan-change.ts). Not `plan_changes`, which is the catalogue's own prices. The
 * website's also needs `customer_memberships`. Off until the lead adds it, with migration 056 applied; off, all of them are
 * refused before anything is read. It stops new changes only: a charge on hold is still settled, a step left is still sent,
 * and a change already scheduled still happens on its day.
 */
export const ORDER_KINDS = [
  'no_stripe',
  'saved_card',
  'reader',
  'membership',
  'reader_flows',
  'booking_changes',
  'order_refunds',
  'event_cancels',
  'customer_cancels',
  'membership_changes',
  'payment_date_changes',
  'card_moves',
  'lapse_sweep',
  'payment_retries',
  'plan_changes',
  'website_orders',
  'card_expiry_fill',
  'customer_details',
  'customer_memberships',
  'customer_cards',
  'customer_payments',
  'customer_email',
  'website_flows',
  'customer_close',
  'booking_reminders',
  'member_plan_changes',
] as const
export type OrderKind = (typeof ORDER_KINDS)[number]

/**
 * The kind a basket is, decided from what was sent, before anything is read:
 * - any membership is `membership`, whatever the method (on the reader, on the saved card, or with
 *   gift card and store credit only: a membership always needs Stripe; cash is refused by the order);
 * - otherwise the reader is `reader` and the saved card `saved_card`, even when nothing is left for it
 *   to take (the order then refuses with its own reason, as placeOrder needs Stripe for either);
 * - anything else is `no_stripe`: cash, gift card or store credit alone, nothing owed, or no method.
 */
export function orderKind(
  input: Pick<PlaceOrderInput, 'membershipPlanId' | 'payment'>
): Exclude<OrderKind, 'reader_flows' | 'booking_changes' | 'order_refunds' | 'event_cancels' | 'customer_cancels' | 'membership_changes' | 'payment_date_changes' | 'card_moves' | 'lapse_sweep' | 'payment_retries' | 'plan_changes' | 'website_orders' | 'card_expiry_fill' | 'customer_details' | 'customer_memberships' | 'customer_cards' | 'customer_payments' | 'customer_email' | 'website_flows' | 'customer_close' | 'booking_reminders' | 'member_plan_changes'> {
  if (input.membershipPlanId) return 'membership'
  const method = input.payment?.method
  if (method === 'reader') return 'reader'
  if (method === 'card') return 'saved_card'
  return 'no_stripe'
}

/** The kinds a switch value turns on. Unknown words are ignored, so a typo turns nothing on. */
export function kindsOn(switchValue: string | undefined | null): ReadonlySet<OrderKind> {
  const words = (switchValue ?? '').split(/[\s,]+/).map((word) => word.trim().toLowerCase())
  return new Set(ORDER_KINDS.filter((kind) => words.includes(kind)))
}

export const ORDER_PATH_OFF_MESSAGE = 'This kind of order is switched off in the booking system. Tell a manager.'

/** ORDER_PATH_OFF when the basket's kind is off, else null. The quote never asks. */
export function orderPathOff(input: Pick<PlaceOrderInput, 'membershipPlanId' | 'payment'>, switchValue: string | undefined | null): ApiError | null {
  const kind = orderKind(input)
  if (kindsOn(switchValue).has(kind)) return null
  return new ApiError('ORDER_PATH_OFF', ORDER_PATH_OFF_MESSAGE, { details: { kind } })
}
