import { z } from 'zod'

// Brief W86e (W86a plan 6; WQ110-WQ120): the website's bag quote. Two routes, one rule:
// `POST /api/v1/shop/bag-quote` (no sign-in: public prices, no credits) and `POST /api/v1/customer/bag-quote` (the
// customer is the token's, never the body's). Both are reads: nothing is held or written.
//
// The website sends what its bag holds (lib/shop/bag.ts): Sanity document ids for a product (with its size), an add-on,
// an event, a membership plan, a session pass and the gift card, and a session's own id (Wayne, 29 Nov: the Worker
// maps the Sanity ids, as every shop read uses them). Never a price, an override, a membership or pass id, a way to pay
// a session (the Worker always chooses: `auto`), or a payment. Every object is strict, so an unknown key (a
// `customerId`, a `price`) is refused. In its own file, exported last from index.ts, so the staff app's generated types
// keep the order of every earlier union.

/** A document's id, as Sanity writes one (the shop's own pattern, contracts/shop.ts). */
const sanityId = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/, "That isn't a Sanity document's id.")
/** The bag's own id for a line, echoed back on its answer. */
const lineId = z.string().min(1).max(64)

/** A person in checkout mode: a guest's name and email, and the account holder's date of birth ("YYYY-MM-DD"). */
export const bagPersonSchema = z.strictObject({
  name: z.string().max(200),
  email: z.string().max(320).optional(),
  dateOfBirth: z.string().max(10).optional(),
})
export type BagPerson = z.infer<typeof bagPersonSchema>

/** A session booking: the session, how many people, and the add-ons on it. In checkout mode, who they are. */
export const bagBookingSchema = z
  .strictObject({
    lineId,
    session: z.guid(),
    people: z.number().int().min(1).max(10),
    addOns: z
      .array(z.strictObject({ addOn: sanityId, quantity: z.number().int().min(1).max(20) }))
      .max(20)
      .optional(),
    /** Checkout mode: one per person, the account holder first (with their date of birth). */
    guests: z.array(bagPersonSchema).max(10).optional(),
    /** Checkout mode: "Everyone else in this booking is 18 or over". */
    guestsOver18Confirmed: z.boolean().optional(),
  })
  .refine((booking) => booking.guests === undefined || booking.guests.length === booking.people, {
    message: 'Send one guest for each person in the booking.',
    path: ['guests'],
  })
export type BagBooking = z.infer<typeof bagBookingSchema>

/** An event: how many places, and whether the account holder is one of them. In checkout mode, who they are. */
export const bagEventSchema = z
  .strictObject({
    lineId,
    event: sanityId,
    places: z.number().int().min(1).max(50),
    accountHolderAttending: z.boolean(),
    /** Checkout mode: one per place, the account holder first when attending (with their date of birth). */
    attendees: z.array(bagPersonSchema).max(50).optional(),
    guestsOver18Confirmed: z.boolean().optional(),
  })
  .refine((event) => event.attendees === undefined || event.attendees.length === event.places, {
    message: 'Send one attendee for each place.',
    path: ['attendees'],
  })
export type BagEvent = z.infer<typeof bagEventSchema>

/** A product in one size (`size` null for a product with no sizes). `fulfillment` only matters for one that can be either. */
export const bagProductSchema = z.strictObject({
  lineId,
  product: sanityId,
  size: z.string().max(40).nullable(),
  quantity: z.number().int().min(1).max(99),
  fulfillment: z.enum(['shipping', 'pickup']).optional(),
})
export type BagProduct = z.infer<typeof bagProductSchema>

/** A gift card bought: its type, a preset's or an Other amount as money text ("25.00"), and who it goes to. */
export const bagGiftCardSchema = z.strictObject({
  lineId,
  giftCard: sanityId,
  format: z.enum(['digital', 'physical']),
  amount: z.string().max(20),
  recipient: z.strictObject({ name: z.string().max(200), email: z.string().max(320), message: z.string().max(1000) }).nullable(),
})
export type BagGiftCard = z.infer<typeof bagGiftCardSchema>

/**
 * `POST /api/v1/shop/bag-quote` and `POST /api/v1/customer/bag-quote`. `mode`: `bag` prices what is there (guests'
 * details aren't asked for yet); `checkout` also checks the guests', the attendees' and the account holder's details.
 * At most 10 bookings, 10 events, 30 product lines and 10 gift cards (W86a lead call L1).
 */
export const bagQuoteInputSchema = z.strictObject({
  mode: z.enum(['bag', 'checkout']),
  bookings: z.array(bagBookingSchema).max(10).optional(),
  events: z.array(bagEventSchema).max(10).optional(),
  products: z.array(bagProductSchema).max(30).optional(),
  giftCards: z.array(bagGiftCardSchema).max(10).optional(),
  membership: z.strictObject({ membershipPlan: sanityId, billing: z.enum(['monthly', 'yearly']) }).nullish(),
  sessionPass: z.strictObject({ sessionPass: sanityId }).nullish(),
  promoCode: z.string().max(64).nullish(),
  /** Missing: Standard, the bag's first choice. Only counts when something is posted. */
  postageMethod: z.enum(['standard', 'express']).nullish(),
})
export type BagQuoteInput = z.infer<typeof bagQuoteInputSchema>

// --- The answer. Money is text in pounds and pence ("28.00"), as every shop read; the website formats it with
// `pounds` ("£28", WQ123) and makes no sum of its own (W77).

const money = z.string()

/** Why a line can't be bought as it is. A booking or event with one is left out of the totals (`leftOut`). */
export const bagProblemReasonSchema = z.enum([
  'session_full',
  'not_enough_spaces',
  'too_many_people',
  'booking_closed',
  'session_unavailable',
  'already_booked_that_day',
  'addon_unavailable',
  'details_needed',
  'event_full',
  'not_enough_places',
  'members_only',
  'not_released_yet',
  'event_started',
  'event_cancelled',
  'event_twice',
  'sold_out',
  'quantity_reduced',
  'not_on_sale',
  'amount_not_allowed',
  'already_a_member',
  'promo_code',
  'empty_bag',
  'postage_unavailable',
  'cannot_buy',
])
export type BagProblemReason = z.infer<typeof bagProblemReasonSchema>

export const bagProblemSchema = z.strictObject({ reason: bagProblemReasonSchema, message: z.string() })
export type BagProblem = z.infer<typeof bagProblemSchema>

/** How a credit covers a seat: the customer's own membership or pass, or one bought in this bag. */
const creditFrom = z.strictObject({ kind: z.enum(['membership', 'session_pass']), boughtHere: z.boolean() }).nullable()

export const bagBookingAnswerSchema = z.strictObject({
  lineId: z.string(),
  session: z.string(),
  /** ISO with the UK's own offset, to be formatted in Europe/London. Null when the session wasn't found. */
  startsAt: z.string().nullable(),
  minutes: z.number().int().nullable(),
  bookingType: z.enum(['public', 'private']).nullable(),
  /** The band's name ("Off-Peak"). */
  band: z.string().nullable(),
  people: z.number().int(),
  /** Public only, seat 1 the account holder ("You"). A private booking is priced as a whole (`price`). */
  seats: z.array(
    z.strictObject({
      who: z.enum(['you', 'guest']),
      payBy: z.enum(['paid', 'membership_credit', 'session_pass_credit']),
      /** What the seat adds to the booking: "0.00" when a credit covers it (`payBy`, the bag's "1 CREDIT"). Null on a private booking. */
      price: money.nullable(),
      creditFrom,
    })
  ),
  addOns: z.array(z.strictObject({ addOn: z.string(), name: z.string().nullable(), quantity: z.number().int(), charged: money })),
  /** The paid seats (or the private price), before the promo; the add-ons are apart. */
  price: money,
  /**
   * W88 (WQ122): the guests' seats together (every seat but the account holder's; a guest always pays), for the bag's
   * one "2 Guests" row. Null on a private booking (priced as a whole) and with no guests.
   */
  guestsPrice: money.nullable(),
  discount: money,
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagBookingAnswer = z.infer<typeof bagBookingAnswerSchema>

export const bagEventAnswerSchema = z.strictObject({
  lineId: z.string(),
  event: z.string(),
  startsAt: z.string().nullable(),
  places: z.array(
    z.strictObject({
      who: z.enum(['you', 'guest']),
      priceLevel: z.enum(['public', 'pre_herd', 'herd']),
      price: money,
      /** The public price, for the figure struck through beside a member's. */
      publicPrice: money.nullable(),
    })
  ),
  price: money,
  /** W88 (WQ122): the guests' places together (every place but the account holder's), for the bag's one "2 Guests Price" row. Null with no guests. */
  guestsPrice: money.nullable(),
  discount: money,
  placesLeft: z.number().int().nullable(),
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagEventAnswer = z.infer<typeof bagEventAnswerSchema>

export const bagProductAnswerSchema = z.strictObject({
  lineId: z.string(),
  product: z.string(),
  size: z.string().nullable(),
  /** As priced: lowered to what is left when fewer are left than asked for (`quantity_reduced`), 0 when none are. */
  quantity: z.number().int(),
  unitPrice: money,
  lineTotal: money,
  discount: money,
  /** Whether any of this size is left for this line. */
  available: z.boolean(),
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagProductAnswer = z.infer<typeof bagProductAnswerSchema>

export const bagGiftCardAnswerSchema = z.strictObject({
  lineId: z.string(),
  giftCard: z.string(),
  format: z.enum(['digital', 'physical']),
  amount: money,
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagGiftCardAnswer = z.infer<typeof bagGiftCardAnswerSchema>

export const bagMembershipAnswerSchema = z.strictObject({
  membershipPlan: z.string(),
  billing: z.enum(['monthly', 'yearly']),
  price: money,
  discount: money,
  /** Its first renewal, a London date ("2026-12-29"), if bought today. */
  renewsOn: z.string(),
  /** It gives session credits at once: "Your credits can be used on this order". */
  creditsUsable: z.boolean(),
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagMembershipAnswer = z.infer<typeof bagMembershipAnswerSchema>

export const bagSessionPassAnswerSchema = z.strictObject({
  sessionPass: z.string(),
  price: money,
  discount: money,
  sessions: z.number().int(),
  /** A London date, if bought today. */
  expiresOn: z.string(),
  leftOut: z.boolean(),
  problem: bagProblemSchema.nullable(),
})
export type BagSessionPassAnswer = z.infer<typeof bagSessionPassAnswerSchema>

export const bagQuoteOutputSchema = z.strictObject({
  /** Each line in the order sent, priced or left out. */
  bookings: z.array(bagBookingAnswerSchema),
  events: z.array(bagEventAnswerSchema),
  products: z.array(bagProductAnswerSchema),
  giftCards: z.array(bagGiftCardAnswerSchema),
  membership: bagMembershipAnswerSchema.nullable(),
  sessionPass: bagSessionPassAnswerSchema.nullable(),
  totals: z.strictObject({
    /** The session seats a credit covers (the bag's "Session Credit"). */
    creditsUsed: z.strictObject({ sessions: z.number().int() }),
    /** Every line kept, before the promo and postage. */
    subtotal: money,
    /** Null when nothing kept is posted. `freeOver`: Standard is free from this much posted (null: never free). */
    postage: z.strictObject({ method: z.enum(['standard', 'express']), amount: money, freeOver: money.nullable() }).nullable(),
    promoDiscount: money,
    /** What the order would take, before store credit and gift cards (the checkout's). */
    total: money,
  }),
  /** The bag's own problems, on no line: the promo code, an empty bag, postage. */
  problems: z.array(bagProblemSchema),
})
export type BagQuoteOutput = z.infer<typeof bagQuoteOutputSchema>
