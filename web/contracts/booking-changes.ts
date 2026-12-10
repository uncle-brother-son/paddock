import { z } from 'zod'
import { bookingChangePayAskSchema, bookingChangePayInputSchema, bookingChangePaymentSchema, bookingChangePayQuoteSchema } from './booking-payments'

// Brief W92lmn (the W92 account plan's W92l to W92n; L-A3 to L-A5, L-A19; WQ195, WQ240, WQ241): the signed-in
// customer's own changes to a booking they already have. Each change is two routes under
// POST /api/v1/customer/bookings/:bookingId/:
//   addons/quote   addons     add-ons, until 2 hours before the session starts
//   guests/quote   guests     one guest, until 2 hours before
//   move/quote     move       to another public session, until 24 hours before the session it is on now
//   settle/quote   settle     pay for one their membership no longer covers (Payment needed), before its pay-by and its start
// A quote is a read: what the change would cost them and how it can be paid (booking-payments.ts), or the refusal its
// press would get, in their words. A press (with an Idempotency-Key) makes the change at the figures it sends back, as
// they were shown (R7, Q18), and answers the payment for the browser to confirm when something is left for a card.
// Money is text in pounds and pence ("15.00"); every figure is the Worker's. Every object is strict, so a customer id, a
// price or a membership in a body is refused. In its own file, exported last from index.ts, so the staff app's generated
// types keep the order of every earlier union.

/** Money as the page shows it, text in pounds and pence. */
const moneyText = z.string().max(12)

/** A document's id, as Sanity writes one (the bag's own pattern, contracts/bag.ts): the website holds no database ids. */
const sanityId = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/, "That isn't a Sanity document's id.")

/**
 * A booking's or a session's own id, in small letters as the database writes one: a booking's records (a refund still
 * being checked, what its payments took) are found by its id as text, so one sent in capitals would find none of them.
 */
const databaseId = z.guid().toLowerCase()

/**
 * What every change's press answers. `payment` null: nothing was left for a card, and the change is made. Otherwise the
 * change is held, and made once the browser has confirmed the payment (`POST booking-payments/:pendingId/finish`).
 */
export const bookingChangeOutputSchema = z.strictObject({ bookingId: z.string(), payment: bookingChangePaymentSchema.nullable() })
export type BookingChangeOutput = z.infer<typeof bookingChangeOutputSchema>

/**
 * Why a change was refused, quoted or pressed, in the customer's words (server/rules/customer/change-words.ts). The
 * payment's own refusals (`bookingPaymentRefusalSchema`) come as they are there. `field`, on the error itself, names the
 * field of a guest's that is missing or wrong (`name`, `email`, `over18`).
 */
export const bookingChangeRefusalSchema = z.strictObject({ reason: z.string(), message: z.string() })
export type BookingChangeRefusal = z.infer<typeof bookingChangeRefusalSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Add-ons (W92l)

/** An add-on chosen, and how many: its Sanity id, as the website has it. */
export const bookingAddOnChoiceSchema = z.strictObject({ addOn: sanityId, quantity: z.number().int().min(1).max(20) })
export type BookingAddOnChoice = z.infer<typeof bookingAddOnChoiceSchema>

const addOnChoices = z.array(bookingAddOnChoiceSchema).min(1).max(20)

export const bookingAddOnsQuoteInputSchema = z.strictObject({ addOns: addOnChoices, pay: bookingChangePayAskSchema })
export type BookingAddOnsQuoteInput = z.infer<typeof bookingAddOnsQuoteInputSchema>
export const bookingAddOnsQuoteRouteInputSchema = bookingAddOnsQuoteInputSchema.extend({ bookingId: databaseId })

/** The add-ons as they would be added, in the order chosen. */
export const bookingAddOnsQuoteSchema = z.strictObject({
  bookingId: z.string(),
  addOns: z.array(
    z.strictObject({
      addOn: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      /** What the line comes to, at this customer's own price (the member's, or a sale's); "0.00" when credits cover it. */
      price: moneyText,
      /** How many of their add-on credits cover it: all of the line, or 0 when it is paid for (WQ112, WQ201). */
      credits: z.number().int(),
    })
  ),
  /** The add-on credits the lines use together: the press sends it back (`credits`). */
  credits: z.number().int(),
  pay: bookingChangePayQuoteSchema,
})
export type BookingAddOnsQuote = z.infer<typeof bookingAddOnsQuoteSchema>

export const bookingAddOnsInputSchema = z.strictObject({
  addOns: addOnChoices,
  /** The add-on credits the quote said these would use: the press uses that many, or is refused. */
  credits: z.number().int().min(0),
  pay: bookingChangePayInputSchema,
})
export type BookingAddOnsInput = z.infer<typeof bookingAddOnsInputSchema>
export const bookingAddOnsRouteInputSchema = bookingAddOnsInputSchema.extend({ bookingId: databaseId })

// ---------------------------------------------------------------------------------------------------------------------
// A guest (WQ195)

export const bookingGuestQuoteInputSchema = z.strictObject({ pay: bookingChangePayAskSchema })
export type BookingGuestQuoteInput = z.infer<typeof bookingGuestQuoteInputSchema>
export const bookingGuestQuoteRouteInputSchema = bookingGuestQuoteInputSchema.extend({ bookingId: databaseId })

/** One more person on the booking. `price`: a place in a public session, or what a private hire of that many costs more. */
export const bookingGuestQuoteSchema = z.strictObject({ bookingId: z.string(), price: moneyText, pay: bookingChangePayQuoteSchema })
export type BookingGuestQuote = z.infer<typeof bookingGuestQuoteSchema>

/** The guest's details as the checkout asks them (contracts/bag.ts): their name, their email, and the 18 or over tick. */
export const bookingGuestInputSchema = z.strictObject({
  name: z.string().max(200),
  email: z.string().max(320),
  over18: z.boolean(),
  pay: bookingChangePayInputSchema,
})
export type BookingGuestInput = z.infer<typeof bookingGuestInputSchema>
export const bookingGuestRouteInputSchema = bookingGuestInputSchema.extend({ bookingId: databaseId })

// ---------------------------------------------------------------------------------------------------------------------
// A move (W92m; L-A19, WQ240)

/**
 * What a move does with the session credit their own place was booked with (Wayne's Q34, Q54). `kind`: a membership's
 * credit, or a session of a pass. `outcome`:
 * - `kept`: it covers the new session too;
 * - `current_membership`: its own membership has ended, and a credit of their current one covers it instead;
 * - `given_back`: it doesn't cover the new session, so the place is paid for, and they have the credit to use again;
 * - `lost`: the same, but its month or its pass has ended, so it can't be used again.
 */
export const bookingMoveCreditSchema = z.strictObject({
  kind: z.enum(['session', 'pass']),
  outcome: z.enum(['kept', 'current_membership', 'given_back', 'lost']),
})
export type BookingMoveCredit = z.infer<typeof bookingMoveCreditSchema>

/** The session to move to: one of those the booking panel lists (`shop/booking-sessions`). */
export const bookingMoveQuoteInputSchema = z.strictObject({ session: databaseId, pay: bookingChangePayAskSchema })
export type BookingMoveQuoteInput = z.infer<typeof bookingMoveQuoteInputSchema>
export const bookingMoveQuoteRouteInputSchema = bookingMoveQuoteInputSchema.extend({ bookingId: databaseId })

/** The booking moved to another session, everyone on it: what it costs them, or gives back. */
export const bookingMoveQuoteSchema = z.strictObject({
  bookingId: z.string(),
  to: z.strictObject({
    session: z.string(),
    /** The real moment it starts, ISO with London's offset then. */
    startsAt: z.string(),
    minutes: z.number().int(),
    /** "Contrast Therapy". */
    name: z.string(),
    /** "Off-Peak", "Core", "Peak". */
    band: z.string().nullable(),
  }),
  /** What a cheaper session puts on their store credit (L-A5: never on a card); "0.00" when nothing. */
  storeCreditBack: moneyText,
  /** Their session credit, when their own place was booked with one; null when it wasn't. */
  credit: bookingMoveCreditSchema.nullable(),
  /** What a dearer one costs; nothing due when it costs the same or less. */
  pay: bookingChangePayQuoteSchema,
})
export type BookingMoveQuote = z.infer<typeof bookingMoveQuoteSchema>

/** `storeCreditBack` and `credit` as the quote gave them: the move is made only while they still stand. */
export const bookingMoveInputSchema = z.strictObject({
  session: databaseId,
  storeCreditBack: moneyText,
  credit: bookingMoveCreditSchema.nullable(),
  pay: bookingChangePayInputSchema,
})
export type BookingMoveInput = z.infer<typeof bookingMoveInputSchema>
export const bookingMoveRouteInputSchema = bookingMoveInputSchema.extend({ bookingId: databaseId })

// ---------------------------------------------------------------------------------------------------------------------
// Paying for a Payment needed booking (W92n; R9, WQ241)

export const bookingSettleQuoteInputSchema = z.strictObject({ pay: bookingChangePayAskSchema })
export type BookingSettleQuoteInput = z.infer<typeof bookingSettleQuoteInputSchema>
export const bookingSettleQuoteRouteInputSchema = bookingSettleQuoteInputSchema.extend({ bookingId: databaseId })

/** `price`: their own place, at what it cost when it was booked on the session credit that no longer covers it. */
export const bookingSettleQuoteSchema = z.strictObject({ bookingId: z.string(), price: moneyText, pay: bookingChangePayQuoteSchema })
export type BookingSettleQuote = z.infer<typeof bookingSettleQuoteSchema>

export const bookingSettleInputSchema = z.strictObject({ pay: bookingChangePayInputSchema })
export type BookingSettleInput = z.infer<typeof bookingSettleInputSchema>
export const bookingSettleRouteInputSchema = bookingSettleInputSchema.extend({ bookingId: databaseId })
