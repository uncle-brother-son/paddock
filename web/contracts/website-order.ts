import { z } from 'zod'
import { bagQuoteInputSchema } from './bag'

// Brief W89c (the W89a plan's W89c row, sections 2, 3.1 to 3.8 and 7; WQ140): the website's order. Two routes, one
// rule: `POST /api/v1/customer/orders` (the customer is the token's) and `POST /api/v1/shop/orders` (a guest, always a
// new email, WQ140). Each places what the checkout quote priced (contracts/bag.ts, checkout mode), so the body is the
// quote's own, with the contact, the ticks and the figures the page showed. Never a price, a customer id, a membership
// or pass id, a way to pay a session, or a gift card's id (codes only). Every object is strict, so an unknown key is
// refused. Then settle (`POST /api/v1/{customer|shop}/orders/:orderId/settle`), which reads the payment from Stripe,
// and the email check (`POST /api/v1/shop/checkout/email`). In its own file, exported last from index.ts, so the staff
// app's generated types keep the order of every earlier union.

// The checkout quote's own fields, but its `mode` (an order is always a checkout's) and the bag's `promoCode` (the
// checkout's codes are `codes`).
const checkoutFields = bagQuoteInputSchema.omit({ mode: true, promoCode: true }).shape

/** Money as the page shows it, text in pounds and pence ("48.00"), as every shop answer gives it. */
const moneyText = z.string().max(12)

/**
 * The ticks in Confirm (W89a plan 1, WQ94): the Terms & Conditions, always; the Health & Safety tick when the customer
 * attends a session or an event; the event's own waiver when they attend an event that has one. W89d (W89a plan 3.3):
 * the membership agreement in Payment when a membership is bought ("I agree to pay £45.00 today and £45.00 monthly
 * from 12 December until I cancel ... My card will be saved for renewals."), its figures the checkout quote's
 * `membershipTerms`.
 */
export const websiteOrderAgreedSchema = z.strictObject({
  terms: z.boolean(),
  safety: z.boolean().optional(),
  eventWaiver: z.boolean().optional(),
  membership: z.boolean().optional(),
})
export type WebsiteOrderAgreed = z.infer<typeof websiteOrderAgreedSchema>

/** What the page showed when Pay was pressed (W89a plan 3.2): refused as "total changed" when either differs now. */
export const websiteOrderConfirmedSchema = z.strictObject({ amountDue: moneyText, toPay: moneyText })

/** Contact and Delivery's own fields a signed-in customer sends: a mobile, and the two news ticks. */
const contactShape = {
  phone: z.string().max(40).optional(),
  /** "Email me with news and offers": turned on, never off. */
  emailNews: z.boolean().optional(),
  /** "Text me with news and offers" (customers.sms_consent_at). */
  textNews: z.boolean().optional(),
}

const orderShape = {
  ...checkoutFields,
  agreed: websiteOrderAgreedSchema,
  confirmed: websiteOrderConfirmedSchema,
  /** Pay with the card in Stripe's fields (or a wallet), or the customer's own saved card (signed in only). Missing: a card. */
  payWith: z.enum(['card', 'saved_card']).optional(),
  /** "Save this card for next time": the card becomes the customer's one saved card once the payment goes through. */
  saveCard: z.boolean().optional(),
}

/**
 * `POST /api/v1/customer/orders`: the customer is the token's; their email is their account's. W90a2 (WQ149): `bookNow`,
 * the booking panel's Book now with nothing to pay: the Worker asks the checkout quote's `bookNow` again and refuses
 * anything but `direct` (`checkout_needed`, nothing written). Placed, the customer's own place is filled from their
 * record (their name, their held date of birth), and the Terms and the Health & Safety waiver are their earlier
 * acceptance carried over (recorded at the current version, method `checkout`, as a checkout's): `agreed` is not read.
 */
export const customerOrderInputSchema = z.strictObject({ ...orderShape, contact: z.strictObject(contactShape).optional(), bookNow: z.literal(true).optional() })
export type CustomerOrderInput = z.infer<typeof customerOrderInputSchema>

/** `POST /api/v1/shop/orders`: a guest gives their email (a new one: one on file needs the emailed code, WQ140). */
export const guestOrderInputSchema = z.strictObject({
  ...orderShape,
  payWith: z.enum(['card']).optional(),
  contact: z.strictObject({ email: z.string().max(320), ...contactShape }),
})
export type GuestOrderInput = z.infer<typeof guestOrderInputSchema>

export const websiteOrderOutputSchema = z.strictObject({
  orderId: z.string(),
  /** WQ133: the order's number, shown as "PAD-10046". */
  orderNumber: z.string(),
  /** `paid`: nothing was left to pay, or it is paid. `pending_payment`: confirm `payment` in the browser, then settle. */
  status: z.enum(['paid', 'pending_payment']),
  /** A guest's: what settle and the order's own page take to show it is theirs (W89a plan L11). Never logged. */
  token: z.string().optional(),
  /**
   * What to confirm in the browser, the Worker's own figure. Null when nothing is left to pay. `kind`: `payment`, a
   * PaymentIntent (`paymentIntentId`; Stripe.js confirmCardPayment, or a wallet's confirmPayment); W89d (W89a plan L10):
   * `setup`, a SetupIntent (`setupIntentId`; confirmCardSetup) when a membership is bought and nothing is to be paid
   * today (store credit or gift cards cover it): the card is saved for its renewals and nothing is charged.
   */
  payment: z
    .strictObject({
      kind: z.enum(['payment', 'setup']),
      paymentIntentId: z.string().optional(),
      setupIntentId: z.string().optional(),
      clientSecret: z.string(),
      amount: moneyText,
      savedCard: z.boolean(),
    })
    .nullable(),
})
export type WebsiteOrderOutput = z.infer<typeof websiteOrderOutputSchema>

/** Settle: the order from the path; a guest's with its token (the body, never the address). */
export const customerSettleInputSchema = z.strictObject({ orderId: z.guid() })
export const guestSettleInputSchema = z.strictObject({ orderId: z.guid(), token: z.string().max(200) })

/**
 * What the payment came to (W89a plan 3.1 step 7): `paid` (the bag is emptied and the confirmation shown); `pending`
 * (still being confirmed: ask again, then say an email will follow); `not_paid` (nothing was taken and nothing is
 * held: Pay again makes a new order).
 */
export const websiteSettleOutputSchema = z.strictObject({
  orderId: z.string(),
  status: z.enum(['paid', 'pending', 'not_paid']),
  /** The customer's words for `pending` and `not_paid`. */
  message: z.string().optional(),
})
export type WebsiteSettleOutput = z.infer<typeof websiteSettleOutputSchema>

/** The email check (W89a plan L20, WQ140): whether an email already has an account, so the page asks for the code. */
export const checkoutEmailInputSchema = z.strictObject({ email: z.string().max(320) })
export const checkoutEmailOutputSchema = z.strictObject({ onFile: z.boolean() })
export type CheckoutEmailOutput = z.infer<typeof checkoutEmailOutputSchema>

/** Why the order was refused, in the customer's words (server/rules/orders/website-words.ts). Nothing was written. */
export const websiteOrderRefusalReasonSchema = z.enum([
  'switched_off',
  'not_built',
  'too_many_tries',
  'security_check',
  'email_needs_code',
  'details_needed',
  'terms_needed',
  'line_unavailable',
  'code_problem',
  'order_still_processing',
  'total_changed',
  'waiver_unavailable',
  'payment_not_started',
  'payment_unconfirmed',
  'not_saved',
  'cannot_buy',
  // W89c2 (W89c review S2): the route layer's own refusals on the website's routes (`public` and `customer`), in the
  // website's words: CONFLICT (a press with the key still running; `key_stuck`: it stopped part way, over 5 minutes ago),
  // IDEMPOTENCY_MISMATCH (the key was used for another body). Its VALIDATION is `details_needed`.
  'still_working',
  'key_stuck',
  'refresh_needed',
  // W90a2 (WQ149): a Book now press the checkout quote no longer answers `direct` for: the panel goes to the checkout.
  'checkout_needed',
])
export type WebsiteOrderRefusalReason = z.infer<typeof websiteOrderRefusalReasonSchema>

/** A refusal's `details`: the reason, the words, and what it is about (a line, the fields, the codes, the new total). */
export const websiteOrderRefusalDetailsSchema = z.strictObject({
  reason: websiteOrderRefusalReasonSchema,
  message: z.string(),
  /** The line it is about (`line_unavailable`), as the quote's problems name it. */
  line: z.strictObject({ kind: z.string(), index: z.number().int(), lineId: z.string().optional() }).optional(),
  /** `details_needed`: every field missing, by its place in the request, as the checkout quote names them. */
  fields: z.array(z.strictObject({ path: z.string(), reason: z.string(), message: z.string() })).optional(),
  /** `terms_needed`: the ticks missing (W89d: `membership`, the membership agreement). */
  ticks: z.array(z.enum(['terms', 'safety', 'eventWaiver', 'membership'])).optional(),
  /** `code_problem`: each code that can't be used, with why. */
  codes: z.array(z.strictObject({ code: z.string(), reason: z.string(), message: z.string() })).optional(),
  /** `total_changed`: what is true now. */
  amountDue: moneyText.optional(),
  toPay: moneyText.optional(),
  /** `payment_unconfirmed`: the order is held; settle (or the email) says how it ends. */
  orderId: z.string().optional(),
})
export type WebsiteOrderRefusalDetails = z.infer<typeof websiteOrderRefusalDetailsSchema>
