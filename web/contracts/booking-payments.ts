import { z } from 'zod'

// Brief W92k (the W92 account plan's W92k row and 5.2; R6, L-A5 to L-A7): a customer paying in the browser for a change
// to a booking they already have: a move, add-ons or a guest, or a booking still waiting for its payment. The changes'
// own routes are W92l to W92n's; this file holds what all three share: how a change can be paid, as each one's quote
// takes and gives it and its press sends it back; the payment their press answers with for the browser to confirm; and
// `POST /api/v1/customer/booking-payments/:pendingId/finish`, which reads that payment from Stripe and finishes or
// undoes the change. Every object is strict, so a customer id or an amount in the body is refused. In its own file,
// exported last from index.ts, so the staff app's generated types keep the order of every earlier union.

/** Money as the page shows it, text in pounds and pence ("15.00"), as every website answer gives it. */
const moneyText = z.string().max(12)

/**
 * What the customer has chosen to use before a card (WQ240), as each change's quote takes it: some of their store credit
 * (the amount) and one gift card (its code, as typed). Null: neither asked for.
 */
export const bookingChangePayAskSchema = z.strictObject({ storeCredit: moneyText.nullable(), giftCard: z.string().max(40).nullable() })
export type BookingChangePayAsk = z.infer<typeof bookingChangePayAskSchema>

/**
 * How a change to a booking can be paid (WQ240), as each change's quote gives it: what it comes to, what the customer's
 * store credit and one gift card would take off as they asked, and what that leaves for a card, every figure the
 * Worker's. The page shows them as they come, sums nothing (WQ123) and sends them back as confirmed (R7). One gift
 * card: a booking change takes one (bookings/settle.ts, move.ts, add-guest.ts).
 */
export const bookingChangePayQuoteSchema = z.strictObject({
  /** What the change comes to, before any store credit or gift card. */
  amountDue: moneyText,
  /** Their store credit: the balance, what this change would use as asked, and the most it could. Null: none to use. */
  storeCredit: z.strictObject({ available: moneyText, used: moneyText, most: moneyText }).nullable(),
  /**
   * The gift card asked about: its last four characters, what it would pay and what that leaves on it; or why it can't
   * be used, in the customer's words (nothing is then taken from it). Null: none was asked about.
   */
  giftCard: z
    .strictObject({
      code: z.string(),
      last4: z.string().nullable(),
      used: moneyText.nullable(),
      left: moneyText.nullable(),
      problem: z.strictObject({ reason: z.string(), message: z.string() }).nullable(),
    })
    .nullable(),
  /** What a card or wallet pays: what the two leave. Never an amount Stripe can't take (30p is its smallest). */
  toPay: moneyText,
  /** False: nothing is left for a card, so none is asked for. */
  cardNeeded: z.boolean(),
  savedCard: z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable() }).nullable(),
})
export type BookingChangePayQuote = z.infer<typeof bookingChangePayQuoteSchema>

/**
 * The same, as each change's press sends it back: what the customer was shown and agreed to (R7), so the Worker makes
 * the change only if every figure still stands. Every field is always sent (null: not used), so a figure left out is a
 * refusal and never read as nothing to pay. `payWith`: a card (typed, or a wallet's) or their saved card; null when
 * nothing is left for one.
 */
export const bookingChangePayInputSchema = z.strictObject({
  storeCredit: moneyText.nullable(),
  giftCard: z.strictObject({ code: z.string().max(40), amount: moneyText }).nullable(),
  payWith: z.enum(['card', 'saved_card']).nullable(),
  confirmed: z.strictObject({ amountDue: moneyText, toPay: moneyText }),
})
export type BookingChangePayInput = z.infer<typeof bookingChangePayInputSchema>

/**
 * The payment the browser confirms for a change to a booking, the Worker's own figure: what the change leaves for a card
 * after any store credit and gift card. The change is already held (its places and credit taken) until it is finished.
 * Confirmed with Stripe.js (confirmCardPayment, or a wallet's confirmPayment), then `finish`, however it went.
 */
export const bookingChangePaymentSchema = z.strictObject({
  /** The change's own record: what `finish` takes. */
  pendingId: z.string(),
  paymentIntentId: z.string(),
  /**
   * What the browser confirms the payment with. Absent only from a stored answer (the same press sent again, its answer
   * lost) 15 minutes or more after the press: the payment has been finished or cancelled by then and its secret taken out
   * (server/http/idempotency.ts, `pruneClientSecrets`), so the page asks how it ended (`finish`) and confirms nothing.
   */
  clientSecret: z.string().optional(),
  amount: moneyText,
  /** The customer's saved card is on the payment, so the browser confirms it with no card fields (3D Secure as Stripe asks). */
  savedCard: z.boolean(),
})
export type BookingChangePayment = z.infer<typeof bookingChangePaymentSchema>

/** `POST /api/v1/customer/booking-payments/:pendingId/finish`: the change's record, from the path. The customer is the token's. */
export const finishBookingPaymentInputSchema = z.strictObject({ pendingId: z.guid() })
export type FinishBookingPaymentInput = z.infer<typeof finishBookingPaymentInputSchema>

/**
 * What the payment came to, read from Stripe: `paid` (the change is made); `pending` (not settled yet: ask again, and
 * Stripe's own notice or the 5-minute check settles it either way); `not_paid` (nothing was taken, or what was taken is
 * being refunded, and the booking is as it was: paying again is a new press).
 */
export const finishBookingPaymentOutputSchema = z.strictObject({
  pendingId: z.string(),
  status: z.enum(['paid', 'pending', 'not_paid']),
  /** The customer's words for `pending` and `not_paid`. */
  message: z.string().optional(),
})
export type FinishBookingPaymentOutput = z.infer<typeof finishBookingPaymentOutputSchema>

/** Why paying for a booking change was refused, in the customer's words (server/rules/customer/booking-payment-words.ts). */
export const bookingPaymentRefusalReasonSchema = z.enum([
  // `website_flows` or `booking_changes` is off (L-A2): nothing was changed or taken.
  'switched_off',
  // Not theirs, not there, or not a payment made on the website: the same words for all three.
  'payment_not_found',
  // Stripe refused to start the payment: nothing was taken, and the booking is as it was.
  'payment_not_started',
  // No clear answer when the payment was started: nothing was or can be taken, and the change is held until it is undone.
  'payment_unconfirmed',
])
export type BookingPaymentRefusalReason = z.infer<typeof bookingPaymentRefusalReasonSchema>

export const bookingPaymentRefusalSchema = z.strictObject({
  reason: bookingPaymentRefusalReasonSchema,
  message: z.string(),
  /** `switched_off`: the kinds that are off, for the log and the report. */
  kinds: z.array(z.string()).optional(),
})
export type BookingPaymentRefusal = z.infer<typeof bookingPaymentRefusalSchema>
