import { z } from 'zod'

// Brief W94a (WQ255): the signed-in customer's membership payments, each with a receipt they can open in the account,
// since Stripe's own receipts go off at launch.
//
//   GET /api/v1/customer/membership-payments            every payment for their memberships, newest first (a read)
//   GET /api/v1/customer/membership-payments/:number    one payment Stripe took for a membership: its receipt (a read)
//
// Where each payment is: the first one, a payment date change and (W96) a change of plan were taken by an order (the
// order's own receipt has them); a renewal, one paid later by a retry too, was taken by Stripe on the membership's
// subscription, and only Stripe holds them (nothing here writes them down: the W94a report says why no table), so both
// reads ask Stripe and write nothing. A failed attempt is no payment and is never listed.
//
// The customer is always the token's. A receipt is found only among the payments of the customer's own memberships:
// another customer's, one that doesn't exist and one of a closed account are all not found, in the same words. A
// receipt's `number` is the invoice number Stripe printed on the receipts it sent (and staff can search for), never an
// id of Stripe's (L-A1). No refund figure (L-A1): only whether a payment was refunded, in part or in full. Money is text
// in pounds and pence, a day is London's ("2026-12-12"). Every object is strict. In its own file, exported last from
// index.ts, so the staff app's generated types keep every earlier order.

const money = z.string()
const day = z.string()

/** The card a payment took, as the order read names one (contracts/order-view.ts), so the site words both alike. */
const paymentCardSchema = z.strictObject({ brand: z.string().nullable(), last4: z.string().nullable(), wallet: z.string().nullable() })

/**
 * What a payment was for: the membership's first payment; a renewal (also one that failed and was paid later, by Stripe's
 * own retry or the customer's or the club's press); a change of plan (the difference, charged by an order; or one made in
 * Stripe itself, which charged for it); a change of the payment date (charged by an order, at the Paddock); `other`,
 * anything else Stripe took for the subscription.
 */
export const MEMBERSHIP_PAYMENT_KINDS = ['first', 'renewal', 'plan_change', 'payment_date_change', 'other'] as const

/** Whether a payment has been given back since: none of it, part of it, or all of it. */
export const MEMBERSHIP_PAYMENT_REFUNDS = ['none', 'part', 'full'] as const

/**
 * One payment, as the Membership page lists it (date, plan, amount, card) and where its receipt is: Stripe's payment for
 * the membership (`membership`: its own receipt page, by number), or the order that took it (`order`: the order's
 * receipt). `amount` is what was paid; for an order's membership line, the line's figure, as the order's receipt shows it.
 */
export const membershipPaymentSchema = z.strictObject({
  kind: z.enum(MEMBERSHIP_PAYMENT_KINDS),
  paidOn: day,
  name: z.string(),
  amount: money,
  card: paymentCardSchema.nullable(),
  refund: z.enum(MEMBERSHIP_PAYMENT_REFUNDS),
  receipt: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('membership'), number: z.string() }), z.strictObject({ kind: z.literal('order'), orderId: z.string() })]),
})
export type MembershipPayment = z.infer<typeof membershipPaymentSchema>

export const membershipPaymentsOutputSchema = z.strictObject({ payments: z.array(membershipPaymentSchema) })
export type MembershipPaymentsOutput = z.infer<typeof membershipPaymentsOutputSchema>

/** An invoice number as Stripe makes them ("TQVDRXF4-0032"): letters, digits and hyphens. */
export const membershipReceiptInputSchema = z.strictObject({ number: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/) })
export type MembershipReceiptInput = z.infer<typeof membershipReceiptInputSchema>

/**
 * One payment Stripe took for a membership, as its receipt shows it (the order receipt's parts, W90c): who it was for
 * (as the order receipt's Billed to), the day it was paid, the plan and how often it is paid, the time it paid for (from
 * the first day to the day after the last, as the Membership page's periods), what was paid, the card that paid it, and
 * whether it has been refunded since. `number` is its reference.
 */
export const membershipReceiptOutputSchema = z.strictObject({
  number: z.string(),
  kind: z.enum(MEMBERSHIP_PAYMENT_KINDS),
  paidOn: day,
  name: z.string(),
  billing: z.enum(['monthly', 'yearly']).nullable(),
  period: z.strictObject({ from: day, until: day }).nullable(),
  amount: money,
  card: paymentCardSchema.nullable(),
  refund: z.enum(MEMBERSHIP_PAYMENT_REFUNDS),
  customer: z.strictObject({ firstName: z.string().nullable(), email: z.string() }),
  /**
   * W94b (WQ263): the VAT included in what the invoice charged (Stripe's total, after any discount, before the
   * customer's Stripe balance: how it was paid changes nothing), as at the payment: a sixth (20%, lib/vat.ts). Null
   * when it charged nothing.
   */
  vatIncluded: money.nullable(),
})
export type MembershipReceiptOutput = z.infer<typeof membershipReceiptOutputSchema>
