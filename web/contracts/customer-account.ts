import { z } from 'zod'
import { calendarFactsSchema } from './order-view'
import { ACCOUNT_SECTIONS } from './sign-in'

// Brief W92a (the W92 account plan, 5.2 "W92a"; lead calls L-A1, L-A17, L-A19; risks R1, R12): the customer account's
// own reads, field by field. In one file of its own, exported last from index.ts, so the staff app's generated types keep
// the order of every earlier union; the later W92 slices add theirs here (so index.ts changes once).
//
// L-A1: a customer read never answers a staff contract. Every field is named here and nothing staff-only is in any of
// them: no staff names or staff ids, no notes (special requests, cancel reasons), no Stripe ids, no date of birth, no
// refund or "money owed" figures. Each read has a test that holds this (customer/account-bookings.test.ts).
//
//   GET /api/v1/customer/bookings                          the session bookings, upcoming and past
//   GET /api/v1/customer/bookings/:bookingId               one session booking
//   GET /api/v1/customer/event-bookings                    the event bookings, upcoming and past
//   GET /api/v1/customer/event-bookings/:eventBookingId    one event booking
//   GET /api/v1/customer/orders                            W92b: the orders, newest first
//   GET /api/v1/customer/passes                            W92b: the session passes
//   GET /api/v1/customer/store-credit                      W92b: the balance and its movements (L-A11)
//   GET /api/v1/customer/memberships                       W92c: every membership, ended ones too
//   GET /api/v1/customer/dashboard                         W92d: the Dashboard, in one read
//   W92e: Personal info, Preferences and the resends (their own section, near the end)
//   W92g: Cancel membership and Keep my membership (their own section, near the end)
//   W92h: Update card and Add card (their own section, near the end)
//   W92i: Pay a failed renewal now (its own section, at the end)
//
// The customer is always the token's. Another customer's booking, one that doesn't exist, and one an unpaid checkout
// holds (WQ103) are all not found, in the same words. Money is text in pounds and pence ("45.00"), summed by Postgres:
// the site makes no sum. A time is the real moment, ISO with London's offset then ("2026-11-12T08:00:00+00:00"), as the
// order read's (contracts/order-view.ts).

const money = z.string()
/** A moment, ISO with London's offset then ("2026-11-12T08:00:00+00:00"). */
const moment = z.string()

/**
 * A list's read: nothing is sent (the customer is the token's), as `GET me`. W92z2 (the W92z audit's N-routes 2):
 * strict, so anything in the query (a `customerId`, an `email`) is refused (400), where it used to be dropped.
 */
export const customerAccountListInputSchema = z.strictObject({})

/**
 * One order that paid for a booking or an event booking ("Paid (Visa •••• 1234) £18.00", "Order PAD-10482"): every
 * order of it that was paid (refunded since or not), oldest first. Never an order still being paid, or one whose
 * payment failed (WQ103).
 */
export const customerPaymentSchema = z.strictObject({
  /** For View order (the account's order page). */
  orderId: z.string(),
  /** "PAD-10482" (WQ133). */
  orderNumber: z.string(),
  /**
   * What this order paid for this booking: its booking's (or event booking's) lines, and on a session booking its paid
   * add-ons, never more than the order took in all.
   */
  amount: money,
  /**
   * How the order was paid, in the order the money was taken (store credit, a gift card, then the card or cash). A
   * card at the Paddock (the card reader, or the saved card) is `card`. Empty when the order took no money (it cost
   * nothing, or credits paid for all of it).
   */
  paidWith: z.array(z.enum(['store_credit', 'gift_card', 'card', 'cash'])),
  /** The card, as the website's payment recorded it ("Visa •••• 1234", a wallet); null when none was recorded. */
  card: z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable(), wallet: z.string().nullable() }).nullable(),
})

/**
 * WQ197: one order that paid for a session booking, with the credits it used for it beside its money ("Paid 1 session
 * credit"; "£18 + 1 session credit"). Counted as the staff order panel counts them (orders/order-detail.ts): the
 * booking's places paid with a session credit are on the order that made the booking (its first booking line: a credit
 * is taken when the booking is made); an add-on's credits are on its own order, every line of it (taken off since or
 * not, as `amount` keeps a paid add-on's money; W92f shows what came back). An event booking's payments have none: no
 * credit pays for an event (a member pays the event's member price, `priceLevel`).
 */
export const customerBookingPaymentSchema = customerPaymentSchema.extend({
  /**
   * W92lmn: both null on a payment that wrote no order (Wayne's Q36): a move to a dearer session, or a Payment needed
   * booking, paid for with store credit, a gift card or cash and nothing on a card. `change` then says which it was for;
   * null on an order.
   */
  orderId: z.string().nullable(),
  orderNumber: z.string().nullable(),
  change: z.enum(['move', 'payment']).nullable(),
  /** Places paid with a session credit (a membership's or a session pass's). */
  sessionCredits: z.number().int(),
  /** Add-ons paid with the membership's add-on credits, counted by quantity. */
  addOnCredits: z.number().int(),
  /** W92lmn ("Order PAD-10519 - Add-ons"): the order paid for add-ons on the booking and none of its places. */
  addOnsOnly: z.boolean(),
})

/**
 * W92lmn ("Total paid £33", shown when there was more than one payment for the booking): what its listed payments come
 * to together, in money and credits, as each says its own (the site sums nothing). Not `paid`, what the booking is worth
 * now: a cheaper move gives money back (`storeCreditBack`), and its payments still took what they took.
 */
export const customerPaidInAllSchema = z.strictObject({ amount: money, sessionCredits: z.number().int(), addOnCredits: z.number().int() })

/** "1 of 2 signed": each place's waiver, as it stands. */
export const customerWaiversSchema = z.strictObject({ signed: z.number().int(), of: z.number().int() })

// ---------------------------------------------------------------------------------------------------------------------
// Session bookings

/**
 * L-A17: a cancelled booking is `cancelled` (shown under Past); `past` once its session has started; `payment_needed`
 * while it waits for a payment (its pay-by in `payBy`); else `upcoming`.
 */
export const customerBookingTagSchema = z.enum(['upcoming', 'past', 'cancelled', 'payment_needed'])

/** An add-on on the booking ("One Towel Hire × 1"). One taken off before a cancel isn't listed. */
export const customerBookingAddonSchema = z.strictObject({
  name: z.string(),
  sanityAddonId: z.string().nullable(),
  quantity: z.number().int(),
  /** The line's price (each times how many); "0.00" on a credit. */
  price: money,
  /** Paid for with membership add-on credits ("1 credit"). */
  credit: z.boolean(),
  /** "Ready on arrival": staff have prepared it. */
  ready: z.boolean(),
})

/** A session booking as the Bookings list shows it. */
export const customerBookingSchema = z.strictObject({
  bookingId: z.string(),
  /** The session's name (its service type): "Contrast Therapy". */
  name: z.string(),
  /** The service type's Sanity id, for its picture. */
  sanityServiceTypeId: z.string().nullable(),
  startsAt: moment,
  endsAt: moment,
  minutes: z.number().int(),
  type: z.enum(['public', 'private']).nullable(),
  /** "Off-Peak", "Core", "Peak". */
  band: z.string().nullable(),
  people: z.number().int(),
  waivers: customerWaiversSchema,
  addons: z.array(customerBookingAddonSchema),
  /**
   * "£18.00 + 1 credit": `money` is the seats' money the booking holds (net of any promo, less any part refund; a
   * cancelled booking keeps what it held) and its paid add-ons; `credits`, the places and add-ons paid with credits.
   */
  paid: z.strictObject({ money, credits: z.number().int() }),
  tag: customerBookingTagSchema,
  /** When a Payment needed booking must be paid by; null otherwise. */
  payBy: moment.nullable(),
  /** Add to calendar's facts (the confirmation page's, the same .ics entry): an upcoming booking only. */
  calendar: calendarFactsSchema.nullable(),
})
export type CustomerBooking = z.infer<typeof customerBookingSchema>

/** The Bookings page's tabs: upcoming soonest first, past (cancelled included, L-A17) newest first. */
export const customerBookingsOutputSchema = z.strictObject({
  upcoming: z.array(customerBookingSchema),
  past: z.array(customerBookingSchema),
})
export type CustomerBookingsOutput = z.infer<typeof customerBookingsOutputSchema>

export const customerBookingInputSchema = z.strictObject({ bookingId: z.guid() })

/** A place on the booking: the account holder's own ("Your place") or a guest's. Never a date of birth. */
export const customerBookingPlaceSchema = z.strictObject({
  holder: z.boolean(),
  name: z.string(),
  /** Where a guest's waiver went ("Waiver sent to …"); null when none was given. */
  email: z.string().nullable(),
  /** What the place cost; null on a booking that recorded no price per place (older bookings made at the Paddock). */
  price: money.nullable(),
  /** How the place was paid: a credit shows as "1 session credit". Null where the booking recorded none. */
  paidBy: z.enum(['paid', 'membership_credit', 'session_pass_credit']).nullable(),
  waiverSigned: z.boolean(),
  /** W92e: the place's own id, for Resend waiver email (`POST bookings/guests/:guestId/waiver-email`). */
  guestId: z.string(),
  /**
   * W92e: whether the page offers Resend waiver email on this place: a guest's (never the booker's own), still to sign,
   * with an email, on a booking still to come (Upcoming or Payment needed), W92lmn2: with no payment open on it
   * (`paymentOpen`: the place may not be paid for yet). The page's first cut: the press decides again under the booking's
   * hold, with L-A10's limits (once in 10 minutes, 5 in a day) and its own words.
   */
  resendWaiver: z.boolean(),
  /**
   * W92z2 (the W92z audit's N-screens 1): whether a booking reminder is still to be written for this place, as things
   * stand: a guest's (never the booker's own), by the reminder queue's own conditions (email/reminders.ts): a confirmed
   * booking that reached its session 24 hours or more before it, the guest on it that early, with an email that isn't
   * the booker's, nor one that asked for no reminders, nor an account's own with its Booking reminders tick off, and
   * `booking_reminders` on. False once it is written, and from the session's start. The page's WaiverNote says "We’ll
   * remind Jim before your session." only for places that have it.
   */
  reminderToCome: z.boolean(),
})

/**
 * One session booking (the booking detail page). `cutoffs` (L-A3, L-A19): the moments moving or cancelling online, and
 * adding add-ons, close: 24 and 2 real hours before the session's start, across a clock change too. `offers`: what the
 * page may offer now (confirmed, not checked in, before its cut-off; a move public sessions only). The page's first cut:
 * each change's own rule decides again under the booking's lock when it is pressed (L-A3), with its own words.
 * W92lmn: nothing is offered while a payment is open on the booking (`paymentOpen`); `addGuest` (WQ195) closes when the
 * add-ons do, and isn't offered once the booking has as many people as one can (6 in a public session, 10 in a private).
 */
export const customerBookingDetailSchema = customerBookingSchema.extend({
  /** W92lmn (W92m): the session it is on, by the id the booking panel's day names it by: "Current" when a new time is chosen. */
  sessionId: z.string(),
  places: z.array(customerBookingPlaceSchema),
  payments: z.array(customerBookingPaymentSchema),
  paidInAll: customerPaidInAllSchema,
  /**
   * W92lmn: what moving the booking to a cheaper session has put on their store credit, in all, moved online or at the
   * Paddock; null when nothing has. (A move at the Paddock can give the difference back to the card instead: that isn't
   * here, as in `cameBack`.)
   */
  storeCreditBack: money.nullable(),
  cutoffs: z.strictObject({ moveOrCancel: moment, addOns: moment }),
  /** `pay` (W92n): a Payment needed booking that can still be paid for, before its pay-by and its start. The rest wait until it is. */
  offers: z.strictObject({ pay: z.boolean(), move: z.boolean(), cancel: z.boolean(), addOns: z.boolean(), addGuest: z.boolean() }),
  /**
   * W92lmn (the W92k review's item 4): a payment for the booking is still being confirmed, the customer's own in their
   * browser or one being taken at the Paddock (the staff booking page's own test). Until it settles, within 15 minutes,
   * what it is paying for shows on the booking as if it were made, so the page says a payment is being confirmed and
   * offers no change.
   */
  paymentOpen: z.boolean(),
  /**
   * W92f (the W92a report's 9, "refunds aren't shown"): on a cancelled booking, what came back with its cancel, whoever
   * cancelled it. `storeCredit`: the store credit given for the booking at or after its cancel, as the Store credit page
   * counts it ("Booking cancelled (…)"); null when none was. `credit`: the session credit (a membership's or a pass's)
   * it gave back to use again; null when none was, or its period or pass had ended. `addOnCredits`: the add-on credits
   * it gave back. Money back to a card is not here (the brief asks for store credit and credits; a card refund shows on
   * the customer's statement). Null on a booking that isn't cancelled.
   */
  cameBack: z
    .strictObject({ storeCredit: money.nullable(), credit: z.enum(['membership_credit', 'session_pass_credit']).nullable(), addOnCredits: z.number().int() })
    .nullable(),
  /**
   * W92fg2 (WQ218): why Cancel isn't offered, when the only reason is that its cut-off has passed, in the website
   * cancel's own reason (`within_24_hours`: a confirmed booking still to come, not checked in, less than 24 real hours
   * before its start), by the same first cut as `offers.cancel`. The page then says it can no longer be cancelled
   * online, with a way to get in touch. Null while Cancel is offered, and for any other reason (cancelled, past,
   * Payment needed, checked in, not confirmed, W92lmn: a payment still being confirmed).
   */
  cancelClosed: z.enum(['within_24_hours']).nullable(),
})
export type CustomerBookingDetail = z.infer<typeof customerBookingDetailSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Event bookings

/** L-A17: a cancelled event booking (by the customer, or the club's whole-event cancel) is `cancelled`, under Past. */
export const customerEventBookingTagSchema = z.enum(['upcoming', 'past', 'cancelled'])

/** An event booking as the Events list shows it. */
export const customerEventBookingSchema = z.strictObject({
  eventBookingId: z.string(),
  name: z.string(),
  /** The event's Sanity id, for its picture and words. */
  sanityEventId: z.string().nullable(),
  startsAt: moment.nullable(),
  endsAt: moment.nullable(),
  /** The places still booked; on a cancelled booking, the places cancelled with it. */
  places: z.number().int(),
  /** Of those places, the ones asked to sign a waiver; null when none is asked to sign any. */
  waivers: customerWaiversSchema.nullable(),
  /** What the event booking holds (net of any promo). */
  paid: money,
  tag: customerEventBookingTagSchema,
  /** Add to calendar's facts: an upcoming event booking with a date only. */
  calendar: calendarFactsSchema.nullable(),
})
export type CustomerEventBooking = z.infer<typeof customerEventBookingSchema>

/** The Events page's tabs: upcoming soonest first, past (cancelled included) newest first. */
export const customerEventBookingsOutputSchema = z.strictObject({
  upcoming: z.array(customerEventBookingSchema),
  past: z.array(customerEventBookingSchema),
})
export type CustomerEventBookingsOutput = z.infer<typeof customerEventBookingsOutputSchema>

export const customerEventBookingInputSchema = z.strictObject({ eventBookingId: z.guid() })

/**
 * A place the event booking holds: the account holder's own or a guest's (a place cancelled on its own before isn't
 * listed; on a cancelled booking, the places cancelled with it are). Never a date of birth.
 */
export const customerEventPlaceSchema = z.strictObject({
  holder: z.boolean(),
  name: z.string(),
  email: z.string().nullable(),
  price: money,
  /** Anything but `public` is a member's price ("Member price"). */
  priceLevel: z.enum(['public', 'pre_herd', 'herd']),
  /** The Sauna & Cold Plunge Disclaimer: null when the event doesn't ask for it and the place never signed one (WQ178). */
  waiverSigned: z.boolean().nullable(),
  /** The event's own waiver: null when it has none; false when it isn't signed at the event's current version. */
  eventWaiverSigned: z.boolean().nullable(),
  /** W92e: the place's own id, for Resend waiver email (`POST event-bookings/attendees/:attendeeId/waiver-email`). */
  attendeeId: z.string(),
  /**
   * W92e: whether the page offers Resend waiver email on this place: a guest's (never the booker's own) with something
   * still to sign (the disclaimer the event asks for, or its own waiver), with an email, on a confirmed booking of an
   * event still to come. The press decides again under the event's hold, with L-A10's limits and its own words.
   */
  resendWaiver: z.boolean(),
  /**
   * W92z2 (N-screens 1): whether a booking reminder is still to be written for this place, as a session booking's place
   * has it: a guest's place still on a confirmed booking of an event not called off, on it 24 hours or more before the
   * event's time as it now stands, with an email that isn't the booker's, nor one that asked for none, nor an account's
   * own with its Booking reminders tick off.
   */
  reminderToCome: z.boolean(),
})

/**
 * One event booking (the event booking page). `cancelUntil` (Q43): the event's own cancel cut-off, its start when it
 * has none. `offers.cancel` (WQ196, whole booking only): confirmed, the event not cancelled, before its cut-off, no
 * place checked in. The page's first cut: the cancel's own rule decides again when it is pressed.
 */
export const customerEventBookingDetailSchema = customerEventBookingSchema.extend({
  attendees: z.array(customerEventPlaceSchema),
  /** Money only: no credit pays for an event (WQ197). */
  payments: z.array(customerPaymentSchema),
  cancelUntil: moment.nullable(),
  offers: z.strictObject({ cancel: z.boolean() }),
  /**
   * W92f: what cancelling the whole booking would add to store credit now, the cancel's own figure (Q43's function, as
   * the cancel quote gives it), for the page's cut-off note ("£45 will be added to your store credit"). Null unless
   * `offers.cancel`.
   */
  cancelStoreCredit: money.nullable(),
  /**
   * W92f: on a cancelled event booking, the store credit given with its cancel (at or after it, as the Store credit page
   * counts "Event booking cancelled (…)"); `storeCredit` null when none was. Money back to a card is not here (as on a
   * session booking). Null on an event booking that isn't cancelled.
   */
  cameBack: z.strictObject({ storeCredit: money.nullable() }).nullable(),
  /**
   * W92fg2 (WQ218): why Cancel isn't offered, when the only reason is that the event's cut-off has passed, in the
   * website cancel's own reason (`after_cutoff`: a confirmed booking of an event still to come and not called off, no
   * place checked in, Q43's function saying its cut-off is behind it). The page then says it can no longer be cancelled
   * online, with a way to get in touch. Null while Cancel is offered, and for any other reason (cancelled, past, a place
   * checked in, anything the function refuses).
   */
  cancelClosed: z.enum(['after_cutoff']).nullable(),
})
export type CustomerEventBookingDetail = z.infer<typeof customerEventBookingDetailSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Orders (W92b)
//
//   GET /api/v1/customer/orders           every order of theirs that was paid (refunded since or not), newest first
//
// One order's page is the order read the confirmation already uses (GET /api/v1/customer/orders/:orderId,
// contracts/order-view.ts). An order still being paid, or whose payment failed, is listed nowhere (WQ103).

/**
 * G19: an order's StatusTag in the Orders list. `refunded` and `part_refunded`: its payment, refunded since in whole or
 * in part. Otherwise, for an order with something to post or collect (a product, a physical gift card; one refunded is
 * left out): `preparing` while any of them is still to be posted or handed over; then `dispatched` when any went by
 * post, else `collected`. Anything else is `paid` (sessions, events, memberships, passes, digital gift cards). A
 * membership order is `paid` (or refunded).
 */
export const customerOrderStatusSchema = z.enum(['paid', 'part_refunded', 'refunded', 'preparing', 'dispatched', 'collected'])

/**
 * One thing an order bought, a line of its card: "Contrast Therapy (2 people)", "The Paddock T-Shirt × 1", "Gift card
 * £60". In the order page's order: memberships and passes, sessions, events, products and add-ons, gift cards.
 */
export const customerOrderItemSchema = z.strictObject({
  /**
   * `booking`: a session booking this order made; `booking_payment`: money it paid towards a booking another order
   * made (at the Paddock: a guest added, a payment taken by card, a move to a dearer session); `add_on`: an add-on it
   * added to a booking another order made, or one bought on its own; `membership`: a membership it sold (or a
   * membership line whose membership isn't on the account); `payment_date_change`: the charge for moving a
   * membership's payment date; `plan_change` (W96): the difference for moving to a dearer plan, by its new name.
   */
  kind: z.enum(['membership', 'payment_date_change', 'session_pass', 'booking', 'booking_payment', 'event', 'product', 'add_on', 'gift_card', 'plan_change']),
  /** The session's, event's, product's, add-on's, plan's or pass's name; empty for a gift card. */
  name: z.string(),
  /** A booking's people (and an event booking's places bought), a product's or add-on's quantity; 1 for the rest. */
  count: z.number().int(),
  /** A gift card's value; null for the rest. */
  amount: money.nullable(),
  /** A membership's billing ("- first month"); null for the rest, and for a line whose membership isn't on the account. */
  billing: z.enum(['monthly', 'yearly']).nullable(),
})

/** An order in the Orders list (Figma OrderCard, 1175:14716). */
export const customerOrderSchema = z.strictObject({
  /** For View order (the account's order page). */
  orderId: z.string(),
  /** "PAD-10482" (WQ133). */
  orderNumber: z.string(),
  /** The London day it was placed ("2026-11-10"). */
  placedOn: z.string(),
  /** Bought on the website, or at the Paddock's desk. */
  channel: z.enum(['online', 'paddock']),
  status: customerOrderStatusSchema,
  /** What it took once credits, store credit and gift cards had paid their share: the order page's "Total paid". */
  totalPaid: money,
  items: z.array(customerOrderItemSchema),
})
export type CustomerOrder = z.infer<typeof customerOrderSchema>

export const customerOrdersOutputSchema = z.strictObject({ orders: z.array(customerOrderSchema) })
export type CustomerOrdersOutput = z.infer<typeof customerOrdersOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Session passes (W92b)
//
//   GET /api/v1/customer/passes           every pass of theirs: the ones still to use first (soonest to expire first),
//                                         then the used up and expired (newest bought first)

/**
 * A session pass. `active`: sessions left and not expired; `used`: none left (whatever its date); `expired`: sessions
 * left, but its expiry day has gone by (London's date).
 */
export const customerPassSchema = z.strictObject({
  passId: z.string(),
  /** The pass type's name, as the club names it in its catalogue ("5 Session - All-Access"). */
  name: z.string(),
  /** Which sessions it is used for ("Used for all session types"): the pass type's level; null when it is neither. */
  level: z.enum(['core', 'all_access']).nullable(),
  /** London days ("2026-10-12"). */
  boughtOn: z.string(),
  expiresOn: z.string(),
  /** "3 of 5 left": the sessions it gives, and those still to use. */
  sessions: z.number().int(),
  sessionsLeft: z.number().int(),
  /** "Used up 30 September 2026": the London day its last session was booked, once none is left; null until then. */
  usedUpOn: z.string().nullable(),
  state: z.enum(['active', 'used', 'expired']),
})
export type CustomerPass = z.infer<typeof customerPassSchema>

export const customerPassesOutputSchema = z.strictObject({ passes: z.array(customerPassSchema) })
export type CustomerPassesOutput = z.infer<typeof customerPassesOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Store credit (W92b)
//
//   GET /api/v1/customer/store-credit     the balance, and every movement of it, newest first

/**
 * L-A11: a movement of store credit, in what it means to the customer, never the staff's note or who made it.
 * - `used`: spent (on an order; at the Paddock on a booking, which writes no order of its own: Q36);
 * - `refund`: money back (from an order, or for a booking or event booking that wasn't cancelled by it: a guest
 *   removed, a cheaper move);
 * - `booking_cancelled`, `event_booking_cancelled`: money back for a booking or event booking that this refund
 *   cancelled (the refund on or after its cancel);
 * - `added`, `taken_off`: the club changed it by hand (staff's Adjust store credit);
 * - `returned`: given back because the payment it went towards wasn't completed;
 * - `gift_card_moved`: a gift card's balance moved to store credit.
 */
export const customerStoreCreditKindSchema = z.enum(['used', 'refund', 'booking_cancelled', 'event_booking_cancelled', 'added', 'taken_off', 'returned', 'gift_card_moved'])

export const customerStoreCreditMovementSchema = z.strictObject({
  /** The London day it happened ("2026-11-10"). */
  on: z.string(),
  /** Signed: "-12.00" spent, "15.00" given. */
  amount: money,
  kind: customerStoreCreditKindSchema,
  /** "PAD-10482": the order it was used on, refunded from or went towards; null when it names none. */
  orderNumber: z.string().nullable(),
  /** The session booking or event booking it was for: its name and the London day it is on ("Contrast Therapy", "2026-10-09"). */
  booking: z.strictObject({ kind: z.enum(['session', 'event']), name: z.string(), on: z.string().nullable() }).nullable(),
  /** A gift card moved to store credit: the last four of its code only (L12). */
  giftCardLast4: z.string().nullable(),
})
export type CustomerStoreCreditMovement = z.infer<typeof customerStoreCreditMovementSchema>

export const customerStoreCreditOutputSchema = z.strictObject({
  /** What can be spent now. */
  balance: money,
  movements: z.array(customerStoreCreditMovementSchema),
})
export type CustomerStoreCreditOutput = z.infer<typeof customerStoreCreditOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Memberships (W92c)
//
//   GET /api/v1/customer/memberships      every membership of theirs, ended ones too (backend log 26): the ones still
//                                         running first (the oldest first), then the ended (the latest to end first)
//
// Never the subscription's Stripe id, the staff's Herd override, or a payment date change's staff fields (the staff
// read, `customerMemberships`, sends those). Days are London days ("2026-11-12").

/**
 * Where a membership stands, by London's date:
 * - `active`: paid up. Stripe's "trialing", while a payment date change waits for its new date, is active here
 *   (backend log 19): the membership's row stays active through it;
 * - `payment_failed`: its renewal payment failed and hasn't been paid since (past due), with what is owed in
 *   `paymentFailed`;
 * - `cancelling`: it ends on `endsOn` and is in use until then;
 * - `ended`: over (its last day has gone by, or it was cancelled with none left).
 */
export const customerMembershipStatusSchema = z.enum(['active', 'payment_failed', 'cancelling', 'ended'])

/** A session one of a period's credits paid for: the London day it is on and its name ("Used 29 October", "Contrast Therapy"). */
export const customerMembershipCreditUseSchema = z.strictObject({ on: z.string(), name: z.string() })

/**
 * A credit period ("12 Oct - 12 Nov", "2 of 4 left" or Unlimited): the one running today, and any later one given
 * already. `from`: its first day; `until`: the day after its last (the credits reset then, or the membership ends).
 * `credits` and `left` are null on an unlimited plan. `used`: each session paid for with one of its credits, newest
 * first (never one an unpaid checkout holds, WQ103, though its credit is held: `left` counts it).
 */
export const customerMembershipPeriodSchema = z.strictObject({
  from: z.string(),
  until: z.string(),
  unlimited: z.boolean(),
  credits: z.number().int().nullable(),
  left: z.number().int().nullable(),
  used: z.array(customerMembershipCreditUseSchema),
})
export type CustomerMembershipPeriod = z.infer<typeof customerMembershipPeriodSchema>

/**
 * WQ194: Stripe's next try at a failed payment, read from Stripe (its newest invoice's `next_payment_attempt`): `on` a
 * London day; `none` when Stripe will not try again (the membership is about to end); `unknown` when it can't be told
 * just now (Stripe couldn't be read, or the invoice is no longer open), when nothing is said of a try.
 */
export const customerMembershipNextTrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('on'), day: z.string() }),
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('unknown') }),
])
export type CustomerMembershipNextTry = z.infer<typeof customerMembershipNextTrySchema>

/**
 * A failed payment: what is still to pay (Stripe's own figure when it can be read, else the plan's price; null when
 * neither is known), the day it was due, Stripe's next try (WQ194), and the bookings paid with this membership's
 * credits that now need paying, with the soonest pay-by. W92d: named, for the Dashboard's attention item too.
 */
export const customerMembershipPaymentFailedSchema = z.strictObject({
  amount: money.nullable(),
  dueOn: z.string().nullable(),
  nextTry: customerMembershipNextTrySchema,
  bookingsToPay: z.number().int(),
  payBy: moment.nullable(),
  /** W110: a membership from Wix whose payment day came with no card: adding one takes the payment at once. Only when it does. */
  takenOnSave: z.literal(true).optional(),
  /**
   * W110b: a membership from Wix with no card here, which no payment was ever tried for. `by`: the last day a card added keeps
   * it (YYYY-MM-DD); null when that isn't known. `settingUp`: one was added, and is still being set up. Only for those.
   */
  noCardYet: z.strictObject({ by: z.string().nullable(), settingUp: z.boolean() }).optional(),
})
export type CustomerMembershipPaymentFailed = z.infer<typeof customerMembershipPaymentFailedSchema>

/** The card a membership's renewals are taken from: the account's saved card (W42), as staff see it. */
export const customerSavedCardSchema = z.strictObject({ brand: z.string().nullable(), last4: z.string() })

export const customerMembershipSchema = z.strictObject({
  /** For the presses that come later (cancel, keep, update card, pay now: W92g-W92i). */
  membershipId: z.string(),
  /** The plan's name, as the club names it ("Foal - Core"). */
  name: z.string(),
  level: z.enum(['core', 'all_access']).nullable(),
  /** A membership with none recorded is monthly, as the cancel rule takes it (W40). */
  billing: z.enum(['monthly', 'yearly']),
  status: customerMembershipStatusSchema,
  /** Its first day ("Member since", "Member from"). */
  startedOn: z.string(),
  /**
   * The day it ends: the first day it no longer covers (W40's end date, the day after its last). Set while it is
   * cancelling (and on a failing membership that has an end), and once it has ended ("Membership ended"); null while
   * it runs on, or an ended one's day isn't known.
   */
  endsOn: z.string().nullable(),
  /** "Credits reset on 12 November 2026": the running period's `until`. Null on an unlimited plan, once ended, or when it ends first. */
  creditsResetOn: z.string().nullable(),
  /** The running credit period and any later one given; none once ended. */
  sessionCredits: z.array(customerMembershipPeriodSchema),
  /**
   * Add-on credits: `left` held now; `of` what the plan gives (null when it gives none). Usable once in the Herd
   * (`herd.member`). Null once ended, or when the plan gives none and none are held. W92c2 (WQ201): `left` and `of` are
   * this credit period's (they reset with the session credits on `creditsResetOn`); `bonus`, extra add-on credits the
   * club gave that are left (used after the period's own, kept until used), only when there are some. W92c2a (the W92c2
   * review's should-fix 7): `resetsOn`, the day this period's own reset (the running period's `until`), only on an
   * unlimited plan's card, which has no `creditsResetOn` (its sessions don't run out): when the plan gives add-on credits
   * or some of the period's own are held, and the membership runs on past that day.
   */
  addOnCredits: z
    .strictObject({ left: z.number().int(), of: z.number().int().nullable(), bonus: z.number().int().positive().optional(), resetsOn: z.string().optional() })
    .nullable(),
  /**
   * The Herd: `member`, and `on` the day they joined; or not yet, and `on` the day they join. `on` is null when it
   * can't be told (the club set their Herd status by hand), and, not yet in it, when the membership ends first (the day
   * would fall on or after `endsOn`). Null once ended.
   */
  herd: z.strictObject({ member: z.boolean(), on: z.string().nullable() }).nullable(),
  /**
   * The next renewal: the plan's price for the billing, and its day. Null once ended, when no renewal falls before the
   * end, or when it isn't known.
   */
  nextPayment: z.strictObject({ amount: money, on: z.string() }).nullable(),
  /** Monthly: the minimum term (2 months) and whether it is complete (no payment due beyond the next). Null for yearly (the year is the term) or ended. */
  minimumTerm: z.strictObject({ months: z.number().int(), complete: z.boolean() }).nullable(),
  /** The card its renewals are taken from: the account's saved card (W42). Null when none, or ended. */
  card: customerSavedCardSchema.nullable(),
  /** A failed payment (`customerMembershipPaymentFailedSchema`); null unless its status is `payment_failed`. */
  paymentFailed: customerMembershipPaymentFailedSchema.nullable(),
  /**
   * W92fg-fixes (the W92g report's noticed 1): what W40's own rule lets the customer start. `cancel`: running (`active`),
   * with a next renewal date, not set to end (W40's standing checks, `cancelOffered` in memberships/cancel.ts); a passing
   * reason (a payment date being changed, the renewal day, a change still with Stripe) is the quote's to say. A paused
   * membership, or one with no status, reads as active but offers no Cancel. `changePlan` (W96): running, with no end set,
   * and plan changes switched on; why one can't be made just now is its quote's to say.
   */
  offers: z.strictObject({ cancel: z.boolean(), changePlan: z.literal(true).optional() }),
  /** W96: the plan it changes to at its next renewal, `on`; `nextPayment` is already that plan's price. Only with one scheduled. */
  scheduledPlan: z
    .strictObject({ changeId: z.string(), planId: z.string(), name: z.string(), billing: z.enum(['monthly', 'yearly']), price: money.nullable(), on: z.string() })
    .optional(),
  /**
   * W110: a membership from Wix with no card here yet (memberships/waiting-for-card.ts): it runs until `nextPayment`'s day,
   * and that payment needs a card. `settingUp`: one was added, and is still being set up. Only while it waits (`card` is
   * then null, whatever card the account has saved: no payment is taken from that one). `due` (W110b): that day has come and
   * the membership runs on, so a card added pays it at once.
   */
  waitingForCard: z.strictObject({ settingUp: z.boolean(), due: z.literal(true).optional() }).optional(),
})
export type CustomerMembership = z.infer<typeof customerMembershipSchema>

export const customerMembershipsOutputSchema = z.strictObject({ memberships: z.array(customerMembershipSchema) })
export type CustomerMembershipsOutput = z.infer<typeof customerMembershipsOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard (W92d)
//
//   GET /api/v1/customer/dashboard        the Dashboard in one read (backend log 28; the W92 plan's section 2): the
//                                         stats, what needs the customer's attention (L-A14), the next visit and the
//                                         next event, their info and preferences, and the menu's sections
//
// Made from the reads above, by their own rules (the bookings, event bookings, memberships, passes and store credit),
// so the Dashboard and each section's page always say the same; and one statement of its own for the saved card's
// expiry (043), the preferences and London's today. L-A1: never the card's payment method or a Stripe id, never the
// date of birth (only whether there is one, for Birthday treat: G16), nothing staff-only. Backend log 28: a part with
// nothing to show is left out (a store credit of nothing, no next event); the next visit is null when nothing is
// booked (the page shows its Book a session prompt then).

/**
 * Needs your attention (L-A14), in this order, payment problems first:
 * - `payment_failed`: a running membership whose renewal failed (its plan's name and billing, its card, what failed);
 * - `payment_needed`: a session booking still to come that waits for a payment (its name, start and pay-by);
 * - `card_expiring`: the saved card, from the first day of its last month (`expired` once that month has gone by: the
 *   card is still the one saved until it is replaced);
 * - `pass_expiring`: a pass with sessions left whose last day is within 14 days (today's included);
 * - `membership_cancelling`: a membership set to end, and the day it ends (the first day it no longer covers).
 * Within a kind, as each page lists them: memberships oldest first, bookings soonest first, passes soonest to expire.
 */
export const customerAttentionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('payment_failed'),
    membershipId: z.string(),
    name: z.string(),
    billing: z.enum(['monthly', 'yearly']),
    card: customerSavedCardSchema.nullable(),
    paymentFailed: customerMembershipPaymentFailedSchema,
  }),
  z.strictObject({ kind: z.literal('payment_needed'), bookingId: z.string(), name: z.string(), startsAt: moment, payBy: moment.nullable() }),
  z.strictObject({
    kind: z.literal('card_expiring'),
    brand: z.string().nullable(),
    last4: z.string(),
    /** As Stripe gave them: the month (1-12) and the four-digit year. */
    expMonth: z.number().int(),
    expYear: z.number().int(),
    expired: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('pass_expiring'), passId: z.string(), name: z.string(), expiresOn: z.string(), sessionsLeft: z.number().int(), sessions: z.number().int() }),
  z.strictObject({ kind: z.literal('membership_cancelling'), membershipId: z.string(), name: z.string(), billing: z.enum(['monthly', 'yearly']), endsOn: z.string() }),
])
export type CustomerAttention = z.infer<typeof customerAttentionSchema>

/**
 * The customer's preferences (backend log 28): Email news and offers (`marketing_consent`), Text messages
 * (`sms_consent_at` set), Birthday treat (null without a date of birth: the row isn't shown, G16), Booking reminders
 * (043; on unless turned off). The Dashboard shows them; W92e's Preferences page reads and saves them.
 */
export const customerPreferencesSchema = z.strictObject({ emailNews: z.boolean(), textMessages: z.boolean(), birthdayTreat: z.boolean().nullable(), bookingReminders: z.boolean() })
export type CustomerPreferences = z.infer<typeof customerPreferencesSchema>

export const customerDashboardOutputSchema = z.strictObject({
  /** "Hey Bob". */
  firstName: z.string(),
  /** The menu's sections, as `GET me` gives them (contracts/sign-in.ts). */
  sections: z.array(z.enum(ACCOUNT_SECTIONS)),
  /** The store credit stat: the balance, when there is some to spend; null when there is none. */
  storeCredit: money.nullable(),
  /** A stat for each membership still running (any status but `ended`), as the Membership page reads it. */
  memberships: z.array(customerMembershipSchema),
  /** A stat for each pass still to use (`active`), soonest to expire first, as the Passes page reads it. */
  passes: z.array(customerPassSchema),
  attention: z.array(customerAttentionSchema),
  /**
   * Your next visit: the soonest session booking still to come (a Payment needed one included), as the Bookings list
   * reads it, with `daysAway`, the London days from today to its day ("In 2 days": 0 today, 1 tomorrow). Null when
   * nothing is booked.
   */
  nextVisit: customerBookingSchema.extend({ daysAway: z.number().int() }).nullable(),
  /** Your next event: the soonest event booking still to come, as the Events list reads it. Null when none. */
  nextEvent: customerEventBookingSchema.nullable(),
  /**
   * Your info. The phone, the delivery address (whole enough to post to: a first line, a town and a postcode) and the
   * saved card only when the account holds them (as the checkout's details read them: contracts/checkout.ts).
   */
  info: z.strictObject({
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    address: z.strictObject({ line1: z.string(), line2: z.string().nullable(), city: z.string(), postcode: z.string() }).nullable(),
    card: customerSavedCardSchema.nullable(),
  }),
  /** Your preferences (`customerPreferencesSchema`). */
  preferences: customerPreferencesSchema,
})
export type CustomerDashboardOutput = z.infer<typeof customerDashboardOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Personal info, preferences and resends (W92e)
//
//   POST /api/v1/customer/details                                              save the names and the mobile
//   POST /api/v1/customer/address                                              save or remove the delivery address
//   GET  /api/v1/customer/preferences                                          the preferences
//   POST /api/v1/customer/preferences                                          save them
//   POST /api/v1/customer/bookings/guests/:guestId/waiver-email                send a guest's waiver email again
//   POST /api/v1/customer/event-bookings/attendees/:attendeeId/waiver-email    the same, for a guest at an event
//   POST /api/v1/customer/orders/:orderId/gift-cards/:giftCardId/email         send a digital gift card again
//
// Every write: the customer is the token's; a press key (Idempotency-Key) each; off unless ORDER_SWITCH names
// `customer_details` (ACCOUNT_PATH_OFF, reason `switched_off`, in the website's words, asked before the key is claimed so
// a press refused then leaves it unused: L-A2). Personal info and Preferences write under the customer's own row lock,
// with one audit row naming what changed (each consent its own, `how: 'account'`), and never the email (W92j changes
// it) or the date of birth (staff do). W92e2 (WQ206): a changed name is also written, in the same transaction, on the
// customer's own place on each booking and event booking still to come (past and cancelled ones keep the name they
// had); the audit row counts them. A resend goes only to the address already on the place or the gift card, with
// L-A10's limits, one outbox row per press. Refusals in the website's words (`customerAccountRefusalSchema`); a field's
// names the field (`error.field`, as the input names it). The route layer's own (a press still working or stuck, a
// press key sent again with other values, a value the input can't take) come as the checkout's do
// (`websiteOrderRefusalDetailsSchema`): either way `details.message` is the words to show.

/**
 * Personal info's three fields as the page showed them (`seen`): the first and last name and the mobile (blank: none).
 * W92f (the W92e34 review's M1): no length limits. `seen` is only compared with what is sent, never written, and it
 * carries what the record holds, which needn't fit the limits on what is written (a longer mobile saved before W39's
 * limits): with them, every save of that customer's page was refused, even one shortening it.
 */
const customerDetailsSeenSchema = z.strictObject({
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
})

/**
 * W92f (M1): a field Save details writes keeps the checkout's limits (W39: 100 for a name, 30 for the mobile). One sent as
 * the page showed it is not written, so it isn't held to them: an older record's longer mobile never stops a name change.
 * "As the page showed it" is the rule's own test (customer/account-details.ts): the spaces round each gone, a blank none.
 */
const writtenWithin =
  (max: number) =>
  (sent: string, seen: string): boolean =>
    sent.length <= max || (sent.trim() || null) === (seen.trim() || null)
const nameWithin = writtenWithin(100)
const mobileWithin = writtenWithin(30)

/**
 * Personal info's Save details: the three fields as they now are, and `seen`, the three as the page showed them (its
 * read, or its last save's answer). W92e4 (the W92e3 report's noticed 1): only a field the customer changed (sent unlike
 * `seen`, each trimmed, a blank mobile none) is written and audited, so a page opened before a change made elsewhere
 * (another tab, staff, the checkout saving a mobile where none was held) never undoes it; and the customer's own place on
 * what is still to come is renamed (WQ206) only when the name the record holds changes. The email and the date of birth
 * are not here. W92f (M1): the limits apply to the fields changed (each refused under its own name, as a field too long
 * always was), never to one sent as the page showed it.
 */
export const customerDetailsSaveInputSchema = z
  .strictObject({
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string(),
    seen: customerDetailsSeenSchema,
  })
  .refine((input) => nameWithin(input.firstName, input.seen.firstName), { message: 'At most 100 characters.', path: ['firstName'] })
  .refine((input) => nameWithin(input.lastName, input.seen.lastName), { message: 'At most 100 characters.', path: ['lastName'] })
  .refine((input) => mobileWithin(input.phone, input.seen.phone), { message: 'At most 30 characters.', path: ['phone'] })
export type CustomerDetailsSaveInput = z.infer<typeof customerDetailsSaveInputSchema>

/**
 * The delivery address (UK, typed: WQ95), or null to remove the one saved. `line2` blank: none. Saved as the checkout
 * takes it: the postcode checked for a UK shape and kept in capitals.
 */
export const customerAddressSaveInputSchema = z.strictObject({
  address: z.strictObject({ line1: z.string().max(200), line2: z.string().max(200), city: z.string().max(100), postcode: z.string().max(12) }).nullable(),
})
export type CustomerAddressSaveInput = z.infer<typeof customerAddressSaveInputSchema>

/**
 * Preferences' Save: each switch as it now is, and `seen`, the switches as the page showed them (its read, or its last
 * save's answer). W92e2: only a switch the customer changed (sent unlike `seen`) is written and audited, so a page opened
 * before a change made elsewhere (another tab, the checkout) never undoes it. `birthdayTreat` left out keeps it as it is
 * (the page shows it only with a date of birth, G16); turned on without a date of birth is refused.
 */
export const customerPreferencesSaveInputSchema = z.strictObject({
  emailNews: z.boolean(),
  textMessages: z.boolean(),
  birthdayTreat: z.boolean().optional(),
  bookingReminders: z.boolean(),
  seen: customerPreferencesSchema,
})
export type CustomerPreferencesSaveInput = z.infer<typeof customerPreferencesSaveInputSchema>

export const customerGuestWaiverEmailInputSchema = z.strictObject({ guestId: z.guid() })
export const customerAttendeeWaiverEmailInputSchema = z.strictObject({ attendeeId: z.guid() })
export const customerGiftCardEmailInputSchema = z.strictObject({ orderId: z.guid(), giftCardId: z.guid() })

/** A resend's answer: the email is queued and sent at once (the outbox sends it on the 5-minute schedule if it can't be). */
export const customerResendOutputSchema = z.strictObject({ status: z.literal('sent') })
export type CustomerResendOutput = z.infer<typeof customerResendOutputSchema>

/**
 * Why a W92e press was refused, with the website's words:
 * - `switched_off`: `customer_details` is off (`kinds` names it);
 * - `required`, `invalid`: a field (`error.field`) is missing, or isn't one the club can use (a postcode not of a UK shape);
 * - `no_date_of_birth`: Birthday treat turned on (by this press) by a customer with no date of birth held;
 * - `not_found`: the place or the gift card isn't one of theirs, or isn't there (the same words either way);
 * - `own_place`: the booker's own place (they sign as they book; there is no email for it);
 * - `nothing_to_sign`, `cancelled`, `ended`, `no_email`: the waiver email can't go (signed already, or asked nothing; the
 *   booking or place cancelled; the session or event over; no address on the place);
 * - `payment_open` (W92lmn2): nor while a payment is still being confirmed for the guest's booking;
 * - `sent_recently`, `daily_limit`: L-A10's limits (a waiver email once in 10 minutes and 5 in a day; a gift card 3 in a day);
 * - `not_emailed`, `voided`, `expired`: the gift card is a physical one, or can no longer be used;
 * - `try_again` (W92e4, the W92e3 report's noticed 2): Save details was ended twice by Postgres in a deadlock (another
 *   change to the same customer at the same moment), so nothing was saved: a definite refusal, so the page's next press
 *   has a new key. W92f (the W92e34 review's S1): also Save details, Save address or Preferences rolled back by any other
 *   database failure (a lock or statement timeout, a write Postgres refused); only a COMMIT with no answer stays INTERNAL.
 */
export const CUSTOMER_ACCOUNT_REFUSALS = [
  'switched_off',
  'required',
  'invalid',
  'no_date_of_birth',
  'not_found',
  'own_place',
  'nothing_to_sign',
  'cancelled',
  'ended',
  'no_email',
  'payment_open',
  'sent_recently',
  'daily_limit',
  'not_emailed',
  'voided',
  'expired',
  'try_again',
] as const
export type CustomerAccountRefusalReason = (typeof CUSTOMER_ACCOUNT_REFUSALS)[number]

export const customerAccountRefusalSchema = z.strictObject({
  reason: z.enum(CUSTOMER_ACCOUNT_REFUSALS),
  message: z.string(),
  /** `switched_off`: the switch kinds that are off. */
  kinds: z.array(z.string()).optional(),
})
export type CustomerAccountRefusal = z.infer<typeof customerAccountRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Cancel membership and Keep my membership (W92g)
//
//   GET  /api/v1/customer/memberships/:membershipId/cancel/quote   what cancelling would mean now (the day it would end,
//                                                                  the payments still to take before then), or why it
//                                                                  can't be cancelled now (`blocked`)
//   POST /api/v1/customer/memberships/:membershipId/cancel         cancel it from that day, with the figures the customer
//                                                                  was shown (`confirmed`)
//   POST /api/v1/customer/memberships/:membershipId/keep           undo a cancel still to come (Keep my membership)
//
// W40's own rule on the customer channel (server/rules/memberships/cancel.ts), as staff's cancel and undo: the quote runs
// the cancel's own checks in the cancel's order, and the cancel sends back the figures the quote gave (R7): if they are no
// longer what it would do, nothing is changed and it is refused (`figures_changed`) with the quote as it now stands. The
// customer is the token's; a membership that isn't theirs, or that an unpaid checkout holds (WQ103), isn't found, in the
// same words. W40's refusals in the website's words (`customerMembershipRefusalSchema`, R8). A press key on each press
// (Idempotency-Key). Off unless ORDER_SWITCH names `customer_memberships` and `membership_changes` (ACCOUNT_PATH_OFF,
// reason `switched_off`, `kinds` the ones off), asked before a press key is claimed; the quote asks too. Stripe's answer
// not clear: the change is made here and the automatic check finishes it in Stripe (`confirming`, in the website's words).

export const customerMembershipInputSchema = z.strictObject({ membershipId: z.guid() })

/** A payment still to be taken before the membership ends: its London day, at the plan's price for the billing. */
export const customerMembershipPaymentLeftSchema = z.strictObject({ on: z.string(), amount: money })
export type CustomerMembershipPaymentLeft = z.infer<typeof customerMembershipPaymentLeftSchema>

/** What the customer was shown and confirms (R7): the quote's day and payments, sent back as they came. */
export const customerMembershipCancelFiguresSchema = z.strictObject({ endsOn: z.string(), paymentsLeft: z.array(customerMembershipPaymentLeftSchema) })
export type CustomerMembershipCancelFigures = z.infer<typeof customerMembershipCancelFiguresSchema>

/** Why it can't be cancelled now, in the website's words (W40's reason). */
export const customerMembershipCancelBlockedSchema = z.strictObject({ reason: z.string(), message: z.string() })
export type CustomerMembershipCancelBlocked = z.infer<typeof customerMembershipCancelBlockedSchema>

export const customerMembershipCancelQuoteSchema = z.strictObject({
  membershipId: z.string(),
  /** False when `blocked` says why not. */
  canCancel: z.boolean(),
  /** A membership with none recorded is monthly, as the cancel rule takes it (W40). */
  billing: z.enum(['monthly', 'yearly']),
  /** The day it would end: the first day it no longer covers (W40's end date, the day after its last). Null when blocked. */
  endsOn: z.string().nullable(),
  /**
   * The payments still to be taken before it ends, soonest first: each renewal from the next up to that day. None when it
   * ends at its next renewal (a yearly membership; a monthly one past its minimum term), and none when blocked.
   */
  paymentsLeft: z.array(customerMembershipPaymentLeftSchema),
  /** Monthly: the minimum term (2 months) and whether it is complete, as the Membership page reads it. Null for yearly. */
  minimumTerm: z.strictObject({ months: z.number().int(), complete: z.boolean() }).nullable(),
  /** W96 (W111): `endsOn` is today, so there is no time left to change their mind. */
  endsToday: z.literal(true).optional(),
  /** W96: a change of plan is waiting for the renewal, and goes with the cancel. */
  dropsPlanChange: z.literal(true).optional(),
  blocked: customerMembershipCancelBlockedSchema.nullable(),
})
export type CustomerMembershipCancelQuote = z.infer<typeof customerMembershipCancelQuoteSchema>

/** `confirmed`: required by the rule (a cancel without it is refused as `figures_changed`, with the quote). */
export const customerMembershipCancelInputSchema = z.strictObject({ confirmed: customerMembershipCancelFiguresSchema.optional() })
export type CustomerMembershipCancelInput = z.infer<typeof customerMembershipCancelInputSchema>
export const customerMembershipCancelRouteInputSchema = customerMembershipCancelInputSchema.extend({ membershipId: z.guid() })

/** Stripe gave no clear answer: the change is made here and is being finished in Stripe. The website's words to show. */
export const customerMembershipConfirmingSchema = z.strictObject({ message: z.string() })

export const customerMembershipCancelOutputSchema = z.strictObject({
  membershipId: z.string(),
  /** The day it ends: the first day it no longer covers. */
  endsOn: z.string(),
  confirming: customerMembershipConfirmingSchema.nullable(),
})
export type CustomerMembershipCancelOutput = z.infer<typeof customerMembershipCancelOutputSchema>

export const customerMembershipKeepOutputSchema = z.strictObject({
  membershipId: z.string(),
  confirming: customerMembershipConfirmingSchema.nullable(),
})
export type CustomerMembershipKeepOutput = z.infer<typeof customerMembershipKeepOutputSchema>

/**
 * Why a W92g press (or the quote) was refused, with the website's words: `switched_off` (`kinds` the switch kinds off);
 * W40's own reasons (`membership_not_found`, `not_active`, `already_cancelling`, `payment_date_changing`,
 * `no_renewal_date`, `renewal_due_today`, `still_sending`, `not_cancelling`, `stripe_refused`: Stripe refused the change,
 * which is put back); `figures_changed`: the day or the payments are no longer what the customer confirmed (`quote`: as
 * they now are), nothing changed; `try_again` (W92fg-fixes, the W92fg review's S1): a cancel or keep the database rolled
 * back (a lock or statement timeout, a write it refused), nothing changed, a definite refusal so the page's next press has
 * a new key (only a COMMIT with no answer, or a failure after the change committed, stays INTERNAL). W92fg2 (F-2): a
 * cancel's read before Stripe writes nothing, so any database failure there is `try_again`, its COMMIT unanswered too.
 */
export const CUSTOMER_MEMBERSHIP_REFUSALS = [
  'switched_off',
  'membership_not_found',
  'not_active',
  'already_cancelling',
  'payment_date_changing',
  'no_renewal_date',
  'renewal_due_today',
  'still_sending',
  'not_cancelling',
  'figures_changed',
  'stripe_refused',
  'try_again',
] as const
export type CustomerMembershipRefusalReason = (typeof CUSTOMER_MEMBERSHIP_REFUSALS)[number]

export const customerMembershipRefusalSchema = z.strictObject({
  reason: z.enum(CUSTOMER_MEMBERSHIP_REFUSALS),
  message: z.string(),
  kinds: z.array(z.string()).optional(),
  quote: customerMembershipCancelQuoteSchema.optional(),
})
export type CustomerMembershipRefusal = z.infer<typeof customerMembershipRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Update card and Add card (W92h)
//
//   POST /api/v1/customer/card/setup   a card-save (Stripe's SetupIntent) for the popup's card fields or wallet button:
//                                      its client secret, which Stripe's own form confirms the card with
//   POST /api/v1/customer/card         the card that card-save left, saved as the customer's card, and each of their
//                                      live memberships' renewals moved to it
//
// The customer is the token's: nothing in either body names one, and a body that does is refused. The card-save is made
// for the customer's own Stripe customer (made if they have none, as the checkout makes it), cards only (Apple Pay and
// Google Pay are cards), for use when they aren't there (a renewal). The save reads it from Stripe and refuses it unless
// it is theirs (another customer's, and one that isn't there, are not found in the same words), Stripe confirmed it, and
// its card can be charged later; then the desk's own rule (W42, server/rules/customers/saved-card.ts): the newest card
// wins, each live membership is moved by a card step (sent again by the automatic check when Stripe's answer isn't
// clear: `confirming`), and no payment is taken (Q45). A press key on each (Idempotency-Key). Off unless ORDER_SWITCH
// names `customer_cards` and `card_moves` (ACCOUNT_PATH_OFF, reason `switched_off`, `kinds` the ones off), asked before a
// press key is claimed. W92i2: then each press is counted against the caller's address (10 a minute, each press its own
// count); past it, RATE_LIMITED, reason `too_many_tries`, also before the key. Refusals in the website's words
// (`customerCardRefusalSchema`); the route layer's own come as the checkout's do (`websiteOrderRefusalDetailsSchema`).
// W92z2 (the W92z audit's N-routes 1): the save reads from Stripe only a card-save that POST card/setup made for this
// customer (kept on record when it is made); any other id is `card_not_found` before Stripe is asked.

/** POST card/setup: nothing is sent. */
export const customerCardSetupInputSchema = z.strictObject({})

/** The card-save's client secret, for Stripe's form on the page, and nothing else (no Stripe id). */
export const customerCardSetupOutputSchema = z.strictObject({ clientSecret: z.string() })
export type CustomerCardSetupOutput = z.infer<typeof customerCardSetupOutputSchema>

/** POST card: the card-save the page confirmed with Stripe, by the id Stripe's form answered ("seti_..."). */
export const customerCardSaveInputSchema = z.strictObject({ setupIntentId: z.string().regex(/^seti_[A-Za-z0-9_]{1,250}$/) })
export type CustomerCardSaveInput = z.infer<typeof customerCardSaveInputSchema>

export const customerCardSaveOutputSchema = z.strictObject({
  /** The card now saved, as GET details gives it (Personal info shows it at once): its expiry null when Stripe gave none. */
  card: z.strictObject({ brand: z.string().nullable(), last4: z.string(), expMonth: z.number().int().nullable(), expYear: z.number().int().nullable() }),
  /**
   * The card is saved, and a membership's renewals couldn't be moved to it yet (Stripe refused, or its answer wasn't
   * clear): the automatic check sends it again. The website's words to show. Null: every live membership is moved.
   */
  confirming: customerMembershipConfirmingSchema.nullable(),
})
export type CustomerCardSaveOutput = z.infer<typeof customerCardSaveOutputSchema>

/**
 * Why a W92h press was refused, with the website's words; nothing is saved by any of them:
 * - `switched_off`: `customer_cards` or `card_moves` is off (`kinds` the ones off);
 * - `card_not_found`: the card-save isn't this customer's, or isn't there (the same words either way);
 * - `not_confirmed`: Stripe hasn't confirmed the card (the bank said no, or the form never finished);
 * - `not_reusable`: the card can't be charged later (Stripe didn't keep it for that, or didn't attach it to the customer);
 * - `try_again`: Stripe couldn't be asked or read, or the database rolled the save back: a definite refusal, so the
 *   page's next press has a new key (only a COMMIT with no answer stays INTERNAL);
 * - `too_many_tries` (W92i2): too many of this press from the caller's address in a minute. Nothing was read, so it
 *   says nothing against a card-save Stripe confirmed: the page sends that save again, in a minute.
 */
export const CUSTOMER_CARD_REFUSALS = ['switched_off', 'card_not_found', 'not_confirmed', 'not_reusable', 'try_again', 'too_many_tries'] as const
export type CustomerCardRefusalReason = (typeof CUSTOMER_CARD_REFUSALS)[number]

export const customerCardRefusalSchema = z.strictObject({
  reason: z.enum(CUSTOMER_CARD_REFUSALS),
  message: z.string(),
  /** `switched_off`: the switch kinds that are off. */
  kinds: z.array(z.string()).optional(),
})
export type CustomerCardRefusal = z.infer<typeof customerCardRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Pay a failed renewal now (W92i; WQ224: "Save card and pay £45.00", and "Pay £45.00" with the saved card)
//
//   GET  /api/v1/customer/memberships/:membershipId/retry-payment/quote   what paying the failed renewal would take now
//                                                                         (the amount Stripe still shows to pay, the
//                                                                         saved card), or why it can't be paid now
//   POST /api/v1/customer/memberships/:membershipId/retry-payment         pay it, on the saved card, with the figures the
//                                                                         customer was shown (`confirmed`)
//
// W47r's own rule ("Try the payment again now", server/rules/memberships/retry-payment.ts) with the customer as the
// caller: the membership must be the token's customer's own (another customer's, one that isn't there, and one an unpaid
// checkout holds are not found, in the same words); nothing in either request names a customer, and a body that does is
// refused. No Stripe id reaches the page (L-A1): the customer confirms the amount and the card as the page shows them,
// and the Worker checks both against Stripe and the saved card as they are now (R7, Q18): changed, nothing is taken and
// the press is refused (`figures_changed`) with the quote as it now stands. W47r's guards stand (R4): the card charged is
// the customer's saved card, only while it is the subscription's card and no card step is open; one send per press, from
// the press's own record. A press key on the press (Idempotency-Key). Off unless ORDER_SWITCH names `customer_payments`
// and `payment_retries` (ACCOUNT_PATH_OFF, reason `switched_off`, `kinds` the ones off), asked before a press key is
// claimed; the quote asks too. W92i2: then the press is counted against the caller's address (10 a minute, its own
// count); past it, RATE_LIMITED, reason `too_many_tries`, also before the key. The quote, a read, is not counted.
// Refusals in the website's words (`customerPaymentRefusalSchema`).

/** Pounds and pence as the quote gave them, sent back as they came ("45.00"). */
const moneyShown = z.string().regex(/^\d{1,7}\.\d{2}$/)

/**
 * Why a W92i press (or its quote) was refused, with the website's words; nothing was taken by any of them:
 * - `switched_off`: `customer_payments` or `payment_retries` is off (`kinds` the ones off);
 * - `membership_not_found`: not theirs, not there, or held by an unpaid checkout (the same words for all three);
 * - `nothing_to_pay`: the membership isn't behind on a payment (it may just have gone through);
 * - `membership_ended`: its last day has passed, or Stripe shows it cancelled or at its cancel date;
 * - `no_saved_card`: no card is saved yet (the popup's "Save card and pay" saves one first);
 * - `card_not_ready`: the saved card can't be charged yet (R4) and a card save of the customer's is in hand (a card
 *   step is open): the page waits, and asks for no second card. The quote names no `amount` with it (W92i2). A press
 *   whose card changed under its locks is refused so too;
 * - `card_not_usable` (W92i3): the saved card can't be charged (R4: it isn't the subscription's card) and no card save
 *   is in hand, so waiting changes nothing. The quote still names the `amount` with it: a card saved now would pay it;
 * - `still_confirming`: an earlier payment of this renewal has no clear end yet;
 * - `busy`: another change to the membership is being made (a payment date change, a cancel or undo step);
 * - `figures_changed`: the amount or the card is no longer what the customer confirmed (`quote`: as they now are);
 * - `declined`: the bank said no, in its own words;
 * - `bank_confirmation`: the bank wants the customer to confirm the payment (3D Secure), which can't be done here;
 *   said again, by the quote and by a press, for as long as that payment is left waiting on them (nothing taken);
 * - `not_taken`: Stripe refused the payment for a reason that isn't the bank's;
 * - `get_in_touch`: something the website can't put right (no subscription, an invoice that isn't open);
 * - `try_again`: Stripe couldn't be read or reached in time, or the database rolled the press back: a definite refusal,
 *   so the page's next press has a new key (only a COMMIT with no answer stays INTERNAL, and that answer isn't stored);
 * - `too_many_tries` (W92i2): too many payment presses from the caller's address in a minute (the press only; a quote
 *   never gives it). Nothing was read or sent by this press.
 */
export const CUSTOMER_PAYMENT_REFUSALS = [
  'switched_off',
  'membership_not_found',
  'nothing_to_pay',
  'membership_ended',
  'no_saved_card',
  'card_not_ready',
  'still_confirming',
  'busy',
  'figures_changed',
  'declined',
  'bank_confirmation',
  'not_taken',
  'get_in_touch',
  'try_again',
  'too_many_tries',
  'card_not_usable',
] as const
export type CustomerPaymentRefusalReason = (typeof CUSTOMER_PAYMENT_REFUSALS)[number]

/** Why the saved card can't be charged for it now, in the website's words (one of the reasons above). */
export const customerPaymentRetryBlockedSchema = z.strictObject({ reason: z.enum(CUSTOMER_PAYMENT_REFUSALS), message: z.string() })
export type CustomerPaymentRetryBlocked = z.infer<typeof customerPaymentRetryBlockedSchema>

export const customerPaymentRetryQuoteSchema = z.strictObject({
  membershipId: z.string(),
  /**
   * Pounds still to pay on the failed renewal, as Stripe has it now ("45.00"): what "Save card and pay" and "Pay" name
   * and take. Null when there is nothing the website can take (`blocked` says why): then no pay press is offered.
   */
  amount: money.nullable(),
  /** The customer's saved card, the only card a press charges. Null: none saved yet. */
  card: customerSavedCardSchema.nullable(),
  /**
   * True: a press now would take `amount` on `card` (no new card needed). False with an `amount`: it can be paid once
   * a card is saved ("Save card and pay"); `blocked` says what stands in the way of the saved card as it is
   * (`no_saved_card`, or, W92i3, `card_not_usable`). W92i2: false with no `amount` and `blocked` `card_not_ready`:
   * `card` was saved and is still being set up (a card step of the customer's is open), so no second save is offered.
   */
  canPay: z.boolean(),
  /** How many of the membership's bookings are waiting for this payment. */
  bookingsToPay: z.number().int(),
  blocked: customerPaymentRetryBlockedSchema.nullable(),
})
export type CustomerPaymentRetryQuote = z.infer<typeof customerPaymentRetryQuoteSchema>

/** What the customer was shown and confirms (R7): the amount as the quote gave it, and the card to be charged. */
export const customerPaymentRetryFiguresSchema = z.strictObject({ amount: moneyShown, card: customerSavedCardSchema })
export type CustomerPaymentRetryFigures = z.infer<typeof customerPaymentRetryFiguresSchema>

/** `confirmed`: required by the rule (a press without it is refused as `figures_changed`, with the quote). */
export const customerPaymentRetryInputSchema = z.strictObject({ confirmed: customerPaymentRetryFiguresSchema.optional() })
export type CustomerPaymentRetryInput = z.infer<typeof customerPaymentRetryInputSchema>
export const customerPaymentRetryRouteInputSchema = customerPaymentRetryInputSchema.extend({ membershipId: z.guid() })

export const customerPaymentRetryOutputSchema = z.strictObject({
  membershipId: z.string(),
  /**
   * Pounds this press took on the card ("45.00"). "0.00": one of Stripe's own tries had already paid the renewal, so
   * this press took nothing (`alreadyPaid`). Null while nobody can say yet whether it was taken (`confirming`, with no
   * clear answer yet); with `confirming` and an amount, the money went through and the membership isn't up to date yet.
   */
  amount: money.nullable(),
  alreadyPaid: z.boolean(),
  /** The card the payment was sent to (the saved card). */
  card: customerSavedCardSchema.nullable(),
  /** The membership's bookings that were waiting for this payment and are confirmed again. */
  bookingsConfirmed: z.number().int(),
  /**
   * Null: the renewal is paid and the membership is active again. Else the payment has no clear end yet (the bank or
   * Stripe is still working on it), or it went through and the membership isn't up to date yet: the automatic check
   * finishes it, and nothing is left to press. The website's words to show.
   */
  confirming: customerMembershipConfirmingSchema.nullable(),
})
export type CustomerPaymentRetryOutput = z.infer<typeof customerPaymentRetryOutputSchema>

/** The `details` of a refused press or quote: its reason (CUSTOMER_PAYMENT_REFUSALS) and the website's words. */
export const customerPaymentRefusalSchema = z.strictObject({
  reason: z.enum(CUSTOMER_PAYMENT_REFUSALS),
  message: z.string(),
  /** `switched_off`: the switch kinds that are off. */
  kinds: z.array(z.string()).optional(),
  /** `figures_changed`: the quote as it now stands. */
  quote: customerPaymentRetryQuoteSchema.optional(),
})
export type CustomerPaymentRefusal = z.infer<typeof customerPaymentRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Change email (W92j; Q-A6, WQ238; the W92 plan's R10 and L-A16)
//
//   POST /api/v1/customer/email/check   whether the signed-in customer may change their email to the address they typed:
//                                       it is an address, it isn't theirs already, and no other customer holds it (in
//                                       any case). Asked before Supabase is asked to send the code. Writes nothing.
//   POST /api/v1/customer/email/sync    the customer's record given the address their sign-in now has, once Supabase has
//                                       confirmed the change (the 6-digit code it sent to the new address, typed in)
//
// The customer is the token's, and so is the address: sync reads the sign-in's own email from Supabase with the
// customer's token; nothing in its body names an address or a customer, and a body that does is refused. Under the
// customer's lock it refuses when another customer holds the address (in any case), then writes the record's email with
// an audit row of the old and the new address, owes the OLD address a notice email (kind `email_changed_notice`,
// migration 045), and, after that commits, gives the customer's Stripe customer the new address under a key (left for
// the automatic check when Stripe's answer isn't clear). A record that already holds the sign-in's address is left as
// it is (`changed` false), so the press is safe to send again. A sign-in also mends a record left behind its login
// (server/rules/customer/sign-in.ts, L-A16). A press key on sync (Idempotency-Key). Off unless ORDER_SWITCH names
// `customer_email` (ACCOUNT_PATH_OFF, reason `switched_off`), asked before a press key is claimed; then each press is
// counted against the caller's address (10 a minute, each its own count); past it, RATE_LIMITED, reason
// `too_many_tries`, also before the key. Refusals in the website's words (`customerEmailRefusalSchema`). The code
// itself (sending it, a wrong or expired one, asking again too soon) is Supabase's, answered to the page by Supabase.

/** POST email/check: the address the customer typed, as typed. */
export const customerEmailCheckInputSchema = z.strictObject({ email: z.string().max(320) })
export type CustomerEmailCheckInput = z.infer<typeof customerEmailCheckInputSchema>

/** The address as the record would hold it (the spaces round it gone, in small letters): what the page asks Supabase to send the code to. */
export const customerEmailCheckOutputSchema = z.strictObject({ email: z.string() })
export type CustomerEmailCheckOutput = z.infer<typeof customerEmailCheckOutputSchema>

/** POST email/sync: nothing is sent. */
export const customerEmailSyncInputSchema = z.strictObject({})

export const customerEmailSyncOutputSchema = z.strictObject({
  /** The email the customer's record holds now: their sign-in's. */
  email: z.string(),
  /** True: this press (or the sign-in a moment before it) changed the record. False: it held this address already. */
  changed: z.boolean(),
})
export type CustomerEmailSyncOutput = z.infer<typeof customerEmailSyncOutputSchema>

/**
 * Why a W92j press was refused, with the website's words; nothing is written by any of them:
 * - `switched_off`: `customer_email` is off (`kinds`: the kind);
 * - `email_invalid` (check): what was typed can't be an email address;
 * - `same_email` (check): it is the customer's own address already;
 * - `email_taken`: another customer holds the address, in any case (never whose). From the check, before any code is
 *   sent; from sync, when one took it between the code and the press (the sign-in then has the new address and the
 *   record the old one: the words ask the customer to get in touch);
 * - `try_again`: the database rolled the press back: a definite refusal, so the page's next press has a new key (only a
 *   COMMIT with no answer stays INTERNAL, and that answer isn't stored);
 * - `too_many_tries`: too many of this press from the caller's address in a minute. Nothing was read or written.
 */
export const CUSTOMER_EMAIL_REFUSALS = ['switched_off', 'email_invalid', 'same_email', 'email_taken', 'try_again', 'too_many_tries'] as const
export type CustomerEmailRefusalReason = (typeof CUSTOMER_EMAIL_REFUSALS)[number]

export const customerEmailRefusalSchema = z.strictObject({
  reason: z.enum(CUSTOMER_EMAIL_REFUSALS),
  message: z.string(),
  /** `switched_off`: the switch kinds that are off. */
  kinds: z.array(z.string()).optional(),
})
export type CustomerEmailRefusal = z.infer<typeof customerEmailRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// A stuck email change, for staff (W92j2; WQ246, the W92j review's S1)
//
//   GET /api/v1/staff/customers/stuck-emails   every customer whose record and sign-in have different addresses and
//                                               can't be put right by the sign-in (staff only; Overview's "Needs
//                                               attention: sign-ins")
//
// Two ways in, the same gap (server/rules/customer/email-stuck.ts): a sign-in's address another customer's record
// holds, so the record couldn't take it (`email_change`: Change email's press, or a sign-in's mend); and a sign-in
// turned away because the record with its address is linked to another sign-in (`sign_in`, W85a). A line goes once
// the record and the sign-in agree again: the record takes the address, its email changes again, a sign-in finds the
// two the same, or (`sign_in`) the record moves off the address or is linked to another sign-in.

export const STUCK_EMAIL_KINDS = ['email_change', 'sign_in'] as const
export type StuckEmailKind = (typeof STUCK_EMAIL_KINDS)[number]

export const stuckEmailSchema = z.strictObject({
  customerId: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  /** The address the customer's record holds. */
  recordEmail: z.string(),
  /**
   * The address the sign-in has, as last seen: the one the record couldn't take (`email_change`), or the one the
   * turned-away sign-in had (`sign_in`: the record's own).
   */
  loginEmail: z.string(),
  kind: z.enum(STUCK_EMAIL_KINDS),
  /** When it was last refused (ISO). */
  since: z.string(),
  /** `email_change`: the other customer whose record holds the address now; null when none does (or `sign_in`). */
  heldBy: z.strictObject({ customerId: z.string(), name: z.string() }).nullable(),
})
export type StuckEmail = z.infer<typeof stuckEmailSchema>

/** Longest waiting first. */
export const stuckEmailsOutputSchema = z.strictObject({ customers: z.array(stuckEmailSchema) })
export type StuckEmailsOutput = z.infer<typeof stuckEmailsOutputSchema>
