import { z } from 'zod'

// Brief W89e (the W89a plan's W89e row; sections 6.1 to 6.3, 7, 8; L11, L12; WQ133, WQ135): what the confirmation page
// (and later the account's order page, WQ102) and a guest's waiver page read. In its own file, exported last from
// index.ts, so the staff app's generated types keep the order of every earlier union.
//
// The order: `GET /api/v1/customer/orders/:orderId` (the token's customer, their own orders only) and
// `POST /api/v1/shop/orders/:orderId/view` (a guest: the order's link token in the body, never the address).
// The waiver: `POST /api/v1/shop/waivers/view` and `POST /api/v1/shop/waivers/sign` (the waiver link in the body).
// Money is text in pounds and pence ("45.00"), as every shop answer gives it; the site still makes no sum. A session's
// or an event's time is the real moment, ISO with London's offset then ("2026-11-12T08:00:00+00:00"), as the shop's
// reads give it. Never a gift card's code (L12), a date of birth, the customer's store credit, or anything of another
// order.
//
// Brief W92b (the W92 account plan, 5.2 "W92b"): the account's order page reads it too, for orders placed at the
// Paddock as well as online, so it also says where an order was bought (`channel`), what paid the rest (`paidBy`: card
// or cash), the membership lines that sold no membership of their own (`membershipCharges`), add-ons bought on their
// own (`standaloneAddOns`), how each gift card goes and whether it has (`sentBy`, `fulfilled`) and whether a pass has
// expired (`expired`). Nothing staff-only: never a staff note, name or reason, a Stripe id, or a refund figure.
//
// WQ199 (a W92b follow-up): a private hire's booking gives its price as a whole (`hirePrice`), as its places carry none.

const money = z.string()
/** A session's or event's moment, ISO with London's offset (shop/events.ts, `londonIso`). */
const moment = z.string()

/** The order read: the order from the path; a guest's with its link token. */
export const customerOrderViewInputSchema = z.strictObject({ orderId: z.guid() })
export const guestOrderViewInputSchema = z.strictObject({ orderId: z.guid(), token: z.string().max(200) })

/** One place on a session booking: the account holder's own ("Your place") or a guest's. */
export const orderViewSeatSchema = z.strictObject({
  holder: z.boolean(),
  name: z.string(),
  /** Where a guest's waiver goes ("Waiver sent to …"); null when none was given. */
  email: z.string().nullable(),
  /** What the place cost; null on a booking that recorded no price per place (older staff bookings). */
  price: money.nullable(),
  /** How the place was paid: a credit shows as "1 credit". Null where the booking recorded none. */
  paidBy: z.enum(['paid', 'membership_credit', 'session_pass_credit']).nullable(),
  waiverSigned: z.boolean(),
})

/** An add-on this order bought for a booking ("One Towel Hire × 1"). */
export const orderViewAddonSchema = z.strictObject({
  name: z.string(),
  sanityAddonId: z.string().nullable(),
  quantity: z.number().int(),
  /** The line's price (each times how many); "0.00" on a credit. */
  price: money,
  credit: z.boolean(),
  /** "Ready on arrival" once staff have prepared it. */
  prepared: z.boolean(),
  removed: z.boolean(),
})

/**
 * The facts Add to calendar needs (W89a plan 6.2): the .ics is made by the site's one small module from these, in the
 * browser and in the emails, with the club's address the site already holds. `endsAt` null: an event with no end.
 * W94a (WQ257): `sequence`, the file's revision (SEQUENCE): the times the booking has been moved, so a moved booking's
 * file updates the entry its earlier file made (same `uid`). W92p (item 4): for an event, the times staff have changed
 * its start or its end (the event's own revision; before W92p it was always 0).
 */
export const calendarFactsSchema = z.strictObject({ uid: z.string(), title: z.string(), startsAt: moment, endsAt: moment.nullable(), sequence: z.number().int().min(0) })

export const orderViewBookingSchema = z.strictObject({
  bookingId: z.string(),
  /** The session's name (its service type): "Contrast Therapy". */
  name: z.string(),
  sanityServiceTypeId: z.string().nullable(),
  startsAt: moment,
  endsAt: moment,
  minutes: z.number().int(),
  type: z.enum(['public', 'private']).nullable(),
  /** "Off-Peak", "Core", "Peak". */
  band: z.string().nullable(),
  people: z.number().int(),
  status: z.enum(['pending', 'confirmed', 'payment_needed', 'cancelled', 'completed', 'no-show']),
  /** Not cancelled, and its session hasn't started (London's wall clock): UPCOMING. */
  upcoming: z.boolean(),
  /**
   * Its places, the account holder's first; empty when this order only added to a booking another order made. W92b:
   * only the order that made the booking (its first booking line) shows them; a later order's money for it is
   * `paidTowards`.
   */
  seats: z.array(orderViewSeatSchema),
  /**
   * W92b: what this order paid towards a booking another order made (at the Paddock: a guest added, a payment taken, a
   * move to a dearer session); null on the order that made it, and on an order that only added add-ons.
   */
  paidTowards: money.nullable(),
  /**
   * WQ199: a private hire's price, as a whole (its places carry none): this order's booking lines for it. Null on a
   * public booking, and on a private one another order made (this order's money for it is `paidTowards`).
   */
  hirePrice: money.nullable(),
  addons: z.array(orderViewAddonSchema),
  calendar: calendarFactsSchema,
})

export const orderViewAttendeeSchema = z.strictObject({
  holder: z.boolean(),
  name: z.string(),
  email: z.string().nullable(),
  price: money,
  priceLevel: z.enum(['public', 'pre_herd', 'herd']),
  /**
   * The Sauna & Cold Plunge Disclaimer (the Health & Safety waiver). W90d4 (WQ178): null when the event doesn't ask
   * for it (its own switch is off) and the place never signed one; one signed before the switch went off stays true.
   */
  waiverSigned: z.boolean().nullable(),
  /** The event's own waiver: null when it has none; false when it isn't signed at the event's current version. */
  eventWaiverSigned: z.boolean().nullable(),
  /**
   * The place was cancelled. W92b: on a cancelled booking, only a place taken off before the booking was cancelled is;
   * the places cancelled with it are the ones it held (as the account's event page lists them).
   */
  cancelled: z.boolean(),
})

export const orderViewEventSchema = z.strictObject({
  eventBookingId: z.string(),
  name: z.string(),
  sanityEventId: z.string().nullable(),
  startsAt: moment.nullable(),
  endsAt: moment.nullable(),
  /** Its places now; W92b: once cancelled, the places it held when it was. */
  places: z.number().int(),
  status: z.enum(['pending', 'confirmed', 'cancelled']),
  upcoming: z.boolean(),
  attendees: z.array(orderViewAttendeeSchema),
  /** Null for an event with no date yet. */
  calendar: calendarFactsSchema.nullable(),
})

export const orderViewProductSchema = z.strictObject({
  name: z.string(),
  /** The product's (one colour's) Sanity document, for its picture and colour. */
  sanityProductId: z.string().nullable(),
  size: z.string().nullable(),
  quantity: z.number().int(),
  price: money,
  /** PREPARING until staff tick it fulfilled. */
  fulfilled: z.boolean(),
  refunded: z.boolean(),
})

/** A gift card bought (never its code, L12): "Sent to Sam at … with your message". */
export const orderViewGiftCardSchema = z.strictObject({
  amount: money,
  format: z.enum(['digital', 'physical']),
  /**
   * W92b: how it reaches its recipient: emailed (digital), posted, or collected from the club (a physical card bought
   * for collection, online or at the Paddock's "Pickup").
   */
  sentBy: z.enum(['email', 'post', 'collect']),
  /** W92b: a physical card posted (staff's Mark Shipped) or handed over (Mark Picked Up); false for an emailed one. */
  fulfilled: z.boolean(),
  recipientName: z.string().nullable(),
  recipientEmail: z.string().nullable(),
  withMessage: z.boolean(),
  refunded: z.boolean(),
  /**
   * W92e: the gift card's id (never its code, L12), for the account's Resend gift card (`POST orders/:orderId/gift-cards/:giftCardId/email`).
   * Null on a line with no card (a paid order's line always has one).
   */
  giftCardId: z.string().nullable(),
  /**
   * W92e: whether it can be sent again: emailed (digital), not voided or refunded, and not expired (its last day is
   * today or later, London). The account's order page offers Resend gift card on it (G5); the press decides again,
   * with L-A10's limit (3 in a day) and its own words. The confirmation page and the emails don't read it.
   */
  resend: z.boolean(),
})

export const orderViewMembershipSchema = z.strictObject({
  name: z.string(),
  level: z.string().nullable(),
  sanityPlanId: z.string().nullable(),
  billing: z.enum(['monthly', 'yearly']).nullable(),
  /** What it costs each month or year ("45.00 a month"). */
  price: money,
  /** ACTIVE and the rest, as staff see it; null on a row with none. */
  status: z.enum(['active', 'paused', 'cancelled', 'past_due']).nullable(),
  /** "YYYY-MM-DD" (London dates, as the membership keeps them). */
  startDate: z.string(),
  nextPaymentDate: z.string().nullable(),
  /** Monthly: at least this many payments (MINIMUM_TERM_MONTHS); yearly: null (the year is the term). */
  minimumTermMonths: z.number().int().nullable(),
  /** Session credits a month; null when unlimited. */
  sessionsPerMonth: z.number().int().nullable(),
  unlimited: z.boolean(),
  addOnsPerMonth: z.number().int(),
  /**
   * The card that renews it ("Card for renewals"). Signed in: the customer's one saved card, as it is today. By a link
   * (and in the confirmation email): the order's own card, the one that paid it or that it saved, or null; never a card
   * saved on the account since (W90b2).
   */
  renewalCard: z.strictObject({ brand: z.string().nullable(), last4: z.string() }).nullable(),
})

export const orderViewPassSchema = z.strictObject({
  name: z.string(),
  level: z.string(),
  sanityPassTypeId: z.string().nullable(),
  price: money,
  sessions: z.number().int(),
  sessionsLeft: z.number().int(),
  /** "YYYY-MM-DD". */
  expiryDate: z.string(),
  /** W92b: its expiry day has gone by (London's date). */
  expired: z.boolean(),
})

/**
 * W92b: a membership line that sold no membership of its own. `payment_date_change`: what moving a membership's
 * payment date cost (staff's Change payment date, W41), with the new date. `membership`: a membership sold at the
 * Paddock whose membership isn't on the account (older sales, before each membership named its line). `plan_change`
 * (W96): the difference for moving to a dearer plan, which `name` is.
 */
export const orderViewMembershipChargeSchema = z.strictObject({
  kind: z.enum(['membership', 'payment_date_change', 'plan_change']),
  /** The plan's name ("Foal - Core"); null when the line names no plan. */
  name: z.string().nullable(),
  price: money,
  refunded: z.boolean(),
  /** A payment date change's new payment date ("2026-12-05"); null for the rest. */
  newPaymentDate: z.string().nullable(),
})

/** W92b: an add-on bought on its own, on no booking (a smoothie at the Paddock): "High Brown Knoll × 2". */
export const orderViewStandaloneAddOnSchema = z.strictObject({
  name: z.string(),
  sanityAddonId: z.string().nullable(),
  quantity: z.number().int(),
  /** The line's price (each times how many). */
  price: money,
  refunded: z.boolean(),
})

export const orderViewDeliverySchema = z.strictObject({
  /** Collected at the club, or posted (Standard or Express UK Delivery; null where the order didn't say which). */
  method: z.enum(['collect', 'standard', 'express']).nullable(),
  address: z
    .strictObject({ name: z.string().nullable(), line1: z.string(), line2: z.string().nullable(), city: z.string(), postcode: z.string(), country: z.string().nullable() })
    .nullable(),
})

export const orderViewTotalsSchema = z.strictObject({
  /** Every line at its price before any discount, postage left out. */
  subtotal: money,
  discount: money,
  promoCode: z.string().nullable(),
  postage: z.strictObject({ method: z.enum(['standard', 'express']).nullable(), amount: money }).nullable(),
  /** How many places and add-ons credits paid for ("Session credits 1"). */
  sessionCredits: z.number().int(),
  addOnCredits: z.number().int(),
  storeCredit: money,
  /** Each gift card that paid, by its code's last four only (L12). */
  giftCards: z.array(z.strictObject({ last4: z.string(), amount: money })),
  /** What the card (or wallet) paid: "Total paid (Visa •••• 1234)". */
  totalPaid: money,
  /**
   * W94b (WQ263): the VAT included in what the order charged for what it sold, as at the sale (a refund since changes
   * nothing): a sixth (20%, lib/vat.ts) of its lines and postage after the discount, the gift cards it sold left out
   * (VAT is due when one is spent). How it was paid changes nothing. Null when nothing on it carries VAT (only gift
   * cards sold, or places on credits alone: their VAT was on the membership or the pass). The receipt shows it.
   */
  vatIncluded: money.nullable(),
})

export const orderViewSchema = z.strictObject({
  /** When it was placed (ISO, UTC). */
  placedAt: z.string(),
  /** paid, or refunded since in part or whole. */
  payment: z.enum(['paid', 'partially_refunded', 'refunded']),
  /** W92b: where it was bought: on the website (`online`), or at the Paddock's desk (`paddock`). */
  channel: z.enum(['online', 'paddock']),
  /**
   * W92b: what took the money left once credits, store credit and gift cards had paid their share: a card (the
   * website's, or at the Paddock the saved card or the card reader) or cash (recorded as cash, or as split with no card,
   * as the refund figures count it). Null when nothing was left to pay, or the order recorded neither.
   */
  paidBy: z.enum(['card', 'cash']).nullable(),
  /**
   * "Thank you, Bob": the customer's first name, and where the confirmation went. W92z2 (the W92z audit's
   * N-closed-order-link): `email` is null once the customer's account is closed. The record then holds an address
   * nothing can be sent to, which is never answered: a page says nothing went anywhere, and offers no account with it.
   */
  customer: z.strictObject({ firstName: z.string(), email: z.string().nullable() }),
  memberships: z.array(orderViewMembershipSchema),
  /** W92b: the membership lines that sold no membership of their own (a payment date change, older Paddock sales). */
  membershipCharges: z.array(orderViewMembershipChargeSchema),
  passes: z.array(orderViewPassSchema),
  bookings: z.array(orderViewBookingSchema),
  events: z.array(orderViewEventSchema),
  products: z.array(orderViewProductSchema),
  /** W92b: add-ons bought on their own, on no booking. */
  standaloneAddOns: z.array(orderViewStandaloneAddOnSchema),
  giftCards: z.array(orderViewGiftCardSchema),
  /** Null when nothing is collected or posted. */
  delivery: orderViewDeliverySchema.nullable(),
  totals: orderViewTotalsSchema,
  /** The card that paid (a website order's, as Stripe gave it); null when no card paid or the order didn't keep it. */
  card: z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable(), wallet: z.string().nullable() }).nullable(),
})
export type OrderView = z.infer<typeof orderViewSchema>

/**
 * The order read's answer. `confirmed`: paid (or refunded since), with `order`. `pending`: still being confirmed (L21:
 * the page settles it, asks again, then says an email will follow), `message` and no `order`. `not_paid`: it wasn't
 * completed and nothing was charged (a payment that failed), `message` and no `order`. An order that isn't the
 * caller's, a token that doesn't fit, or an order undone (gone) is NOT_FOUND, all in the same words.
 */
export const orderViewOutputSchema = z.strictObject({
  orderId: z.string(),
  /** WQ133: "PAD-10046". */
  orderNumber: z.string(),
  status: z.enum(['confirmed', 'pending', 'not_paid']),
  message: z.string().optional(),
  order: orderViewSchema.nullable(),
})
export type OrderViewOutput = z.infer<typeof orderViewOutputSchema>

/**
 * A waiver page's read and its Sign: the guest's own link (the page's address is `/waiver#<link>`, W90b2: after `#`, so
 * it reaches no request line or log), in the body. Sign needs the tick, and
 * (W89f) the versions of what the page showed: `version`, the Health & Safety info page's Last updated date as the
 * page's own Sanity read gave it (W90c2, WQ157: the date staff set on the page, "2026-12-01", not when it was last
 * saved); `eventVersion`, for an event with its own waiver, `waivers.event.version` as this read gave it. Either one not
 * the version now: nothing signed (`waiver_changed`). W90d4 (WQ178): `version` is sent only when the page showed the
 * Health & Safety waiver (`waivers.healthAndSafety` was not null): an event that doesn't ask for it is signed with its
 * own waiver alone, and what the page was shown no longer being what the place is asked is `waiver_changed` too.
 */
export const waiverViewInputSchema = z.strictObject({ link: z.string().max(200) })
export const waiverSignInputSchema = z.strictObject({
  link: z.string().max(200),
  agreed: z.literal(true),
  version: z.string().max(100).nullable().optional(),
  eventVersion: z.string().max(200).nullable().optional(),
})

/**
 * A waiver page (W89a plan 6.3; Figma Guest waiver "Sign", "Signed", "Link no longer valid"). `sign`: the waiver to
 * sign; `signed`: signed (by this link, at checkout, or by staff), viewable for 400 days (WQ135); `no_longer_valid`:
 * anything else (the session has passed or the event ended unsigned, the booking or the place is cancelled, the guest
 * was removed, the link is changed, ended or another row's), with nothing more, so it never says which.
 */
export const waiverViewOutputSchema = z.strictObject({
  state: z.enum(['sign', 'signed', 'no_longer_valid']),
  /**
   * "Hi Jim": the guest's own name, and their email for "We've emailed a copy … to jim@…" and Create an account.
   * `hasAccount` (W90d3, WQ179): that email already has an account, so the signed page offers no Create an account.
   * The checkout's own meaning of it (WQ140, `checkoutEmailOnFile`): a customer record with the email in any case,
   * with a login yet or not. Nothing else of the account is said; false with no email.
   */
  guest: z.strictObject({ firstName: z.string(), name: z.string(), email: z.string().nullable(), hasAccount: z.boolean() }).nullable(),
  /** "Bob Test has booked you in." */
  bookedBy: z.string().nullable(),
  booking: z
    .strictObject({
      kind: z.enum(['session', 'event']),
      name: z.string(),
      /** The service type's Sanity id (a session) or the event's. */
      sanityId: z.string().nullable(),
      startsAt: moment.nullable(),
      endsAt: moment.nullable(),
      minutes: z.number().int().nullable(),
      type: z.enum(['public', 'private']).nullable(),
      calendar: calendarFactsSchema.nullable(),
    })
    .nullable(),
  /**
   * What is signed: the Health & Safety info page (WQ94: the page draws its text with the site's own read of the info
   * page at this slug; `version` is its Last updated date (WQ157), recorded when signed), and for an event with its own
   * waiver, that too (Events Settings' terms, then the event's extra waiver, as the event page shows them; `version` is
   * the event's, as staff check it). `signed`: what was recorded, or null. W90d4 (WQ178): `healthAndSafety` is null
   * for an event that doesn't ask for the Sauna & Cold Plunge Disclaimer (the event's own switch is off): to sign,
   * the page then shows the event's own waiver alone. Signed, it is still there when the place signed one before the
   * switch went off. An event that asks for neither has no page at all: its link is `no_longer_valid`, unless
   * something was signed before.
   */
  waivers: z
    .strictObject({
      healthAndSafety: z.strictObject({ slug: z.string(), signed: z.strictObject({ version: z.string().nullable(), at: z.string().nullable() }).nullable() }).nullable(),
      event: z.strictObject({ sanityEventId: z.string().nullable(), version: z.string().nullable(), signed: z.strictObject({ version: z.string().nullable(), at: z.string().nullable() }).nullable() }).nullable(),
    })
    .nullable(),
})
export type WaiverViewOutput = z.infer<typeof waiverViewOutputSchema>

/** Why a Sign was refused, in the guest's words (waivers/guest-waiver.ts). Nothing was written. */
export const waiverRefusalReasonSchema = z.enum(['waiver_unavailable', 'waiver_changed', 'details_needed'])
export const waiverRefusalDetailsSchema = z.strictObject({ reason: waiverRefusalReasonSchema, message: z.string() })
