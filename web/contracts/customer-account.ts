import { z } from 'zod'
import { calendarFactsSchema } from './order-view'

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
//
// The customer is always the token's. Another customer's booking, one that doesn't exist, and one an unpaid checkout
// holds (WQ103) are all not found, in the same words. Money is text in pounds and pence ("45.00"), summed by Postgres:
// the site makes no sum. A time is the real moment, ISO with London's offset then ("2026-11-12T08:00:00+00:00"), as the
// order read's (contracts/order-view.ts).

const money = z.string()
/** A moment, ISO with London's offset then ("2026-11-12T08:00:00+00:00"). */
const moment = z.string()

/** A list's read: nothing is sent (the customer is the token's), as `GET me`. */
export const customerAccountListInputSchema = z.object({})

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
  /** Places paid with a session credit (a membership's or a session pass's). */
  sessionCredits: z.number().int(),
  /** Add-ons paid with the membership's add-on credits, counted by quantity. */
  addOnCredits: z.number().int(),
})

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
})

/**
 * One session booking (the booking detail page). `cutoffs` (L-A3, L-A19): the moments moving or cancelling online, and
 * adding add-ons, close: 24 and 2 real hours before the session's start, across a clock change too. `offers`: what the
 * page may offer now (confirmed, not checked in, before its cut-off; a move public sessions only). The page's first cut:
 * each change's own rule decides again under the booking's lock when it is pressed (L-A3), with its own words.
 */
export const customerBookingDetailSchema = customerBookingSchema.extend({
  places: z.array(customerBookingPlaceSchema),
  payments: z.array(customerBookingPaymentSchema),
  cutoffs: z.strictObject({ moveOrCancel: moment, addOns: moment }),
  offers: z.strictObject({ move: z.boolean(), cancel: z.boolean(), addOns: z.boolean() }),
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
})
export type CustomerEventBookingDetail = z.infer<typeof customerEventBookingDetailSchema>
