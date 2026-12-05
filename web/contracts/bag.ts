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
    /**
     * W89b (backend log 1): the customer paying attends this session ("I'm attending", on at first). Missing: they
     * do. Off, the first person is a guest like the rest (a name and an email, no date of birth), every seat is at the
     * public price and no credit is used.
     */
    accountHolderAttending: z.boolean().optional(),
    /** W89b: "Include a message to your booking" (the booking's special requests). */
    message: z.string().max(500).optional(),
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
  // --- W89b: the checkout's own choices (W89a plan 2.3). Read in checkout mode only; the bag sends none of them.
  /**
   * Collect or Deliver, once for the order (backend log 12): a product that can be either, and a physical gift card
   * (W89a plan L15), go the way chosen; posted-only and collect-only items always go their own way. The address is
   * typed (WQ95: no lookup), UK only.
   */
  delivery: z
    .strictObject({
      method: z.enum(['collect', 'deliver']),
      address: z
        .strictObject({
          firstName: z.string().max(100),
          lastName: z.string().max(100),
          line1: z.string().max(200),
          line2: z.string().max(200).optional(),
          city: z.string().max(100),
          postcode: z.string().max(12),
        })
        .optional(),
    })
    .optional(),
  /** WQ129: the Payment section's ticks, one per kind of credit: "use these". Missing: every kind allowed. */
  credits: z.strictObject({ membership: z.boolean(), sessionPass: z.boolean(), addOns: z.boolean() }).optional(),
  /** The store credit chosen with the stepper, as money text ("12.00"): signed in only. Missing: none (unticked, as drawn). */
  storeCredit: z.strictObject({ amount: z.string().max(12) }).optional(),
  /**
   * The codes typed into "Discount code or gift card", in the order typed: each is tried as a discount code, then as a
   * gift card code (one discount code per order, several gift cards: WQ115).
   */
  codes: z.array(z.string().max(40)).max(11).optional(),
  /**
   * The customer's own name and date of birth where no other section asks for them (WQ131: a guest's name in Contact)
   * and where a membership or pass needs them (backend log 10: 18 or over; W90d7, WQ182: in Contact too). W90d3
   * (WQ181): a customer who attends a session or an event in the order has given both on their own place ("You"), so
   * `buyer` is asked only of one who attends nothing.
   */
  buyer: z
    .strictObject({ firstName: z.string().max(100).optional(), lastName: z.string().max(100).optional(), dateOfBirth: z.string().max(10).optional() })
    .optional(),
  /**
   * W90d3 (WQ181): the membership or pass in this bag was chosen in the checkout's own "Add a membership or pass", on
   * this checkout (the page says so; it changes only whether that section is still shown, never a price or a rule).
   * Missing or false: it was in the bag already (bought from its own page), and the section is not an offer to show.
   */
  offerChosen: z.boolean().optional(),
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

/**
 * W90a2 (WQ148): a booking's or an event's one figure, at the right of its line in the bag and the checkout summary:
 * the credits used on the line (its seats a membership or pass covers, and its add-ons an add-on credit covers) and
 * the money paid on it (the paid seats or the private price, the guests and the add-ons), before the discount, which
 * the summary takes off on its own line. The site writes it as "1 credit + £18", "2 credits" or "£75" and adds nothing.
 */
export const bagLineFigureSchema = z.strictObject({ credits: z.number().int(), money: z.string() })
export type BagLineFigure = z.infer<typeof bagLineFigureSchema>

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
  /** W90a2 (WQ148): the line's figure (credits and money). */
  figure: bagLineFigureSchema,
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
  /** W90a2 (WQ148): the line's figure (an event takes no credits: its money only). */
  figure: bagLineFigureSchema,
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

// --- W89b: the checkout's own answer (W89a plan 2.3), only in checkout mode.

/** Why a code typed in "Discount code or gift card" can't be used (backend log 17's errors). */
export const checkoutCodeReasonSchema = z.enum([
  'not_recognised',
  'expired',
  'already_used',
  'not_valid_for_bag',
  'minimum_spend',
  'limit_reached',
  'one_discount_only',
  'no_balance',
  'not_needed',
  'too_many_tries',
])
export type CheckoutCodeReason = z.infer<typeof checkoutCodeReasonSchema>

/** A field the checkout can't go ahead without, named by its place in the request ("bookings.0.guests.1.email"). */
export const checkoutFieldReasonSchema = z.enum(['required', 'invalid', 'under_18', 'not_confirmed'])
export type CheckoutFieldReason = z.infer<typeof checkoutFieldReasonSchema>

/**
 * One kind of credit in the Payment section (WQ129): what this order uses and what is left after it. `of`: the period's
 * allowance or the pass's sessions ("3/4 available this month", "2/5 available"); null when unlimited or several passes.
 * `boughtHere`: the membership or pass bought in this order. W90a3: `covers`: this kind would cover something in this
 * order were it the only kind ticked (a pass beside a membership that took the place: true; a Core pass beside only Peak
 * sessions: false), so a ticked kind is drawn greyed only when it can't be used here at all. Null when the customer has
 * none of the kind. W90d4 (WQ185): null too when the order holds nothing that kind of credit pays for: a membership's or
 * a pass's with no public session kept in it, an add-on credit's with no session booking kept in it. So a bag of a
 * pass, a membership, a gift card, products or events alone has no credit row at all. W92c2 (WQ201): on the add-on
 * row, `left` and `of` are the period's own (they reset with the session credits); `bonus`, the bonus add-on credits
 * staff gave that are left after this order (spent after the period's own, never reset), only when there are some.
 */
const creditRowSchema = z
  .strictObject({
    used: z.number().int(),
    left: z.number().int().nullable(),
    of: z.number().int().nullable(),
    boughtHere: z.boolean(),
    covers: z.boolean(),
    bonus: z.number().int().positive().optional(),
  })
  .nullable()

export const bagCheckoutAnswerSchema = z.strictObject({
  /**
   * WQ131: a guest gives their name in Contact (`nameNeeded`: no other section asks). `dateOfBirthNeeded` (W90d3,
   * WQ181): the buyer of a membership or pass who attends nothing in the order, and whose account holds no date of
   * birth, gives their own details in Contact (W90d7, WQ182; `buyer`: a date of birth, and a guest their name too).
   * One who attends a session or an event gave them on their own place, and is not asked twice.
   */
  contact: z.strictObject({ nameNeeded: z.boolean(), dateOfBirthNeeded: z.boolean() }),
  /** Collect or Deliver: `choice` when anything can go either way; `addressRequired` when anything is posted. */
  delivery: z.strictObject({
    choice: z.boolean(),
    posted: z.boolean(),
    collected: z.boolean(),
    addressRequired: z.boolean(),
    /** Standard and Express with what each would cost this order (empty when nothing is posted). */
    options: z.array(z.strictObject({ method: z.enum(['standard', 'express']), amount: money })),
  }),
  /**
   * WQ130, WQ150: "Add a membership or pass" shows with a public session the customer attends and no live membership or
   * pass at all. W90d3 (WQ181): and never when the bag already holds a membership or pass, but one chosen in this
   * section on this checkout (`offerChosen`: the section stays, so the choice can be changed or taken back). W90d7
   * (WQ182): a buyer who still owes their own details gives them in Contact, and no longer keeps the section.
   */
  membershipOffer: z.strictObject({ show: z.boolean() }),
  credits: z.strictObject({ membership: creditRowSchema, sessionPass: creditRowSchema, addOns: creditRowSchema }),
  /** Signed in with store credit: the balance, what this order uses, and the most it could. Null otherwise. */
  storeCredit: z.strictObject({ available: money, used: money, most: money }).nullable(),
  /** Each code typed, in order: a discount or a gift card, or why it can't be used. Never more than was typed. */
  codes: z.array(
    z.strictObject({
      code: z.string(),
      kind: z.enum(['discount', 'gift_card']).nullable(),
      /** A gift card's last four characters ("PKDS"). */
      last4: z.string().nullable(),
      used: money.nullable(),
      /** A gift card's balance left after this order. */
      left: money.nullable(),
      problem: z.strictObject({ reason: checkoutCodeReasonSchema, message: z.string() }).nullable(),
    })
  ),
  /** Every gift card used, together (the summary's "Gift card" lines are each code's `used`). */
  giftCardsUsed: money,
  /** What the card or wallet pays: the basket and a membership's first payment, after store credit and gift cards. */
  toPay: money,
  /** False only when nothing is left to pay and no membership is bought (NOTHING LEFT TO PAY, Book now). */
  cardNeeded: z.boolean(),
  savedCard: z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable() }).nullable(),
  /** The membership agreement's figures: "I agree to pay £45.00 today and £45.00 monthly from 12 December ...". */
  membershipTerms: z
    .strictObject({ today: money, recurring: money, billing: z.enum(['monthly', 'yearly']), renewsFrom: z.string(), minimumMonths: z.number().int().nullable() })
    .nullable(),
  /** Every field the checkout can't go ahead without, each linked from CheckoutNotice (log 17). */
  fields: z.array(z.strictObject({ path: z.string(), reason: checkoutFieldReasonSchema, message: z.string() })),
  /**
   * W90d4 (WQ178): which of Confirm's two waiver ticks this order asks for, by the rule the order asks them with
   * (`waiverTicks` in server/rules/orders/checkout-quote.ts). `safety`, the Sauna & Cold Plunge Disclaimer: the
   * customer attends a session kept in the order, or an event kept in it that asks for the disclaimer (the event's own
   * switch, on unless staff turn it off). `eventWaiver`: they attend an event kept in the order that has a waiver of
   * its own. The Terms tick is always asked; the membership agreement goes by `membershipTerms`.
   */
  ticks: z.strictObject({ safety: z.boolean(), eventWaiver: z.boolean() }),
  /**
   * W90d5 (the W90d4 review's S1): the events the Event Waiver tick accepts the own waiver of (`ticks.eventWaiver`), by
   * their Sanity ids, each once, in the bag's order. The tick's popup shows each one's Extra Waiver after Events
   * settings' summary, as a guest's waiver page does, so the order records (at the event's own version) what was shown.
   * Empty when that tick isn't asked.
   */
  eventWaivers: z.array(sanityId),
  /**
   * W90a2 (WQ149): what the booking panel's Book now does with this order. `direct`: it is placed at once, with no
   * checkout (signed in; only session bookings, each for the customer alone and kept; nothing to pay and no card
   * needed; a date of birth held; and the current Health & Safety version, with the Terms, accepted at checkout on an
   * earlier booking or event place of theirs). `checkout`: anything else; the panel goes to /checkout. The panel never
   * decides this itself; the order asks it again (contracts/website-order.ts `bookNow`).
   */
  bookNow: z.enum(['direct', 'checkout']),
})
export type BagCheckoutAnswer = z.infer<typeof bagCheckoutAnswerSchema>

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
  /** W89b: checkout mode only (absent in bag mode, so the bag's answer is as it was). */
  checkout: bagCheckoutAnswerSchema.optional(),
})
export type BagQuoteOutput = z.infer<typeof bagQuoteOutputSchema>
