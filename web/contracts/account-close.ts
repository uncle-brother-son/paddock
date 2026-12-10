import { z } from 'zod'
import { customerMembershipPaymentLeftSchema, customerOrderItemSchema } from './customer-account'

// Brief W92o (the W92 account plan's W92o; Q-A7 to Q-A9; G3, G12, G13; L-A8, L-A9, L-A12; WQ242 to WQ244): the
// signed-in customer's Close my account and Download my data.
//
//   GET  /api/v1/customer/close        what has to be sorted out first, and what closing would do (a read)
//   POST /api/v1/customer/close/code   email them a 6-digit code (refused while anything has to be sorted out first)
//   POST /api/v1/customer/close        close it: the code, and what the page showed them (Q18)
//   GET  /api/v1/customer/export       the latest copy they asked for, and when they can ask for another (a read)
//   POST /api/v1/customer/export       email them a copy of everything the club holds about them
//
// The customer is always the token's: no id, email or price in a body. Each press needs an Idempotency-Key. Off unless
// ORDER_SWITCH names `customer_close` (and, for the close's three, `membership_changes`: closing cancels memberships at
// Stripe as the membership's own Cancel does): ACCOUNT_PATH_OFF, `switched_off`, before a press key is claimed.
// Money is text in pounds and pence, a day is London's ("2026-12-12"), a moment is ISO with its offset. Every object is
// strict. In its own file, exported last from index.ts, so the staff app's generated types keep every earlier order.

const moneyText = z.string()
const day = z.string()
const moment = z.string()

// ---------------------------------------------------------------------------------------------------------------------
// What has to be sorted out first

const closeBookingSchema = z.strictObject({ bookingId: z.string(), name: z.string(), startsAt: moment })

/** One thing to sort out before the account can be closed: one row of the page. */
export const accountCloseBlockerSchema = z.discriminatedUnion('kind', [
  /** Session bookings still to come, soonest first. */
  z.strictObject({ kind: z.literal('bookings'), bookings: z.array(closeBookingSchema) }),
  /** Bookings waiting to be paid for (Payment needed), whether or not their session has started: money they owe. */
  z.strictObject({ kind: z.literal('bookings_to_pay'), bookings: z.array(closeBookingSchema) }),
  /** Event bookings still to come, soonest first (one with no date yet has none). */
  z.strictObject({ kind: z.literal('events'), events: z.array(z.strictObject({ eventBookingId: z.string(), name: z.string(), startsAt: moment.nullable() })) }),
  /**
   * Orders with something still to post or hand over, newest first: `items`, only those things (products and physical
   * gift cards); `toPost`, whether any of them is posted (else they are all to collect).
   */
  z.strictObject({
    kind: z.literal('orders'),
    orders: z.array(z.strictObject({ orderId: z.string(), orderNumber: z.string(), items: z.array(customerOrderItemSchema), toPost: z.boolean() })),
  }),
  /** Store credit still on the account. */
  z.strictObject({ kind: z.literal('store_credit'), amount: moneyText }),
  /** Memberships whose last payment failed: money they owe. */
  z.strictObject({ kind: z.literal('memberships_to_pay'), memberships: z.array(z.strictObject({ membershipId: z.string(), name: z.string() })) }),
  /** WQ243: money the club owes them (a refund that never reached them), over every order and booking. */
  z.strictObject({ kind: z.literal('owed_to_you'), amount: moneyText }),
  /** A refund that is still being sent to them. */
  z.strictObject({ kind: z.literal('refund_open') }),
  /** A payment of theirs that is still being taken (a checkout, or a change to a booking). */
  z.strictObject({ kind: z.literal('payment_open') }),
  /** A running membership that can't be cancelled just now: the cancel's own reason and words (W40, W92g). */
  z.strictObject({ kind: z.literal('membership'), membershipId: z.string(), name: z.string(), reason: z.string(), message: z.string() }),
])
export type AccountCloseBlocker = z.infer<typeof accountCloseBlockerSchema>

// ---------------------------------------------------------------------------------------------------------------------
// What closing would do

/** A membership that is still running, and how it ends once the account is closed. */
export const accountCloseMembershipSchema = z.strictObject({
  membershipId: z.string(),
  name: z.string(),
  /** Closing cancels it. False: it is set to end already, and closing changes nothing about it. */
  cancels: z.boolean(),
  /** Monthly, and its 2-month minimum term isn't complete, so a payment is still to be taken. */
  inMinimumTerm: z.boolean(),
  /** The first day it no longer covers. */
  endsOn: day,
  /** The payments still to be taken before then, soonest first. */
  paymentsLeft: z.array(customerMembershipPaymentLeftSchema),
})
export type AccountCloseMembership = z.infer<typeof accountCloseMembershipSchema>

/** A pass with sessions left: they are lost. */
export const accountClosePassSchema = z.strictObject({ passId: z.string(), name: z.string(), sessionsLeft: z.number().int() })
export type AccountClosePass = z.infer<typeof accountClosePassSchema>

export const accountCloseQuoteSchema = z.strictObject({
  /** The account's address: where the code and the confirmation go. */
  email: z.string(),
  /** Nothing has to be sorted out first (`blockers` is empty). */
  canClose: z.boolean(),
  blockers: z.array(accountCloseBlockerSchema),
  /**
   * What closing would do, worked out only when nothing is in the way: with anything in `blockers`, no membership, no
   * pass and no day is given (Stripe isn't asked about a membership until then). Every membership still running.
   */
  memberships: z.array(accountCloseMembershipSchema),
  passes: z.array(accountClosePassSchema),
  /** The day of the last membership payment: their name and email are kept until it has been taken. Null: none is left. */
  detailsKeptUntil: day.nullable(),
})
export type AccountCloseQuote = z.infer<typeof accountCloseQuoteSchema>

// ---------------------------------------------------------------------------------------------------------------------
// The presses

export const accountCloseCodeInputSchema = z.strictObject({})

/** The code is on its way. `expiresAt`: ten minutes on; `againAt`: when another can be asked for. */
export const accountCloseCodeOutputSchema = z.strictObject({ expiresAt: moment, againAt: moment })
export type AccountCloseCodeOutput = z.infer<typeof accountCloseCodeOutputSchema>

/** What the page showed and the customer ticked (Q18): the same memberships, ends and payments, and the same passes. */
export const accountCloseConfirmedSchema = z.strictObject({
  memberships: z.array(z.strictObject({ membershipId: z.string().max(64), endsOn: z.string().max(10), paymentsLeft: z.array(customerMembershipPaymentLeftSchema).max(24) })).max(50),
  passes: z.array(z.strictObject({ passId: z.string().max(64), sessionsLeft: z.number().int() })).max(500),
})
export type AccountCloseConfirmed = z.infer<typeof accountCloseConfirmedSchema>

export const accountCloseInputSchema = z.strictObject({
  /** The six digits from the email. */
  code: z.string().max(20),
  confirmed: accountCloseConfirmedSchema,
})
export type AccountCloseInput = z.infer<typeof accountCloseInputSchema>

/**
 * Closed, for good. Nothing more is said of the account: the page has the rest from the read, and this answer is kept
 * a week against its press key. The sign-in is no customer's by then, so the same press sent again is answered
 * CUSTOMER_NOT_LINKED (UNAUTHORISED once its token has run out, within the hour): after no answer, the page reads
 * CUSTOMER_NOT_LINKED as closed.
 */
export const accountCloseOutputSchema = z.strictObject({ closed: z.literal(true) })
export type AccountCloseOutput = z.infer<typeof accountCloseOutputSchema>

// ---------------------------------------------------------------------------------------------------------------------
// Download my data

/** The latest copy asked for that went, or is still going; `againAt`: when another can be asked for (null: now). */
export const accountExportStateSchema = z.strictObject({
  latest: z.strictObject({ askedAt: moment, sent: z.boolean() }).nullable(),
  againAt: moment.nullable(),
})
export type AccountExportState = z.infer<typeof accountExportStateSchema>

/** The read adds the account's address, where the copy goes. */
export const accountExportSchema = accountExportStateSchema.extend({ email: z.string() })
export type AccountExport = z.infer<typeof accountExportSchema>

export const accountExportInputSchema = z.strictObject({})

// ---------------------------------------------------------------------------------------------------------------------
// Refusals

/**
 * Why a press (or a read) was refused, with the customer's words: `switched_off` (`kinds`, the kinds off); `blocked`:
 * something has to be sorted out first (`quote`: as it now stands); `figures_changed`: the memberships or passes are no
 * longer what they confirmed (`quote`); `code_wrong`: not the code sent (a try is used); `code_expired`: no code that can
 * be used (older than ten minutes, five tries, used, or none asked for); `too_soon`: another code, or another copy of
 * their data, asked for too soon (`againAt`); `too_many_tries`: the limiter; `try_again`: the database rolled it back.
 * Every one is definite: nothing was done, so the page's next press has a new key.
 */
export const ACCOUNT_CLOSE_REFUSALS = ['switched_off', 'blocked', 'figures_changed', 'code_wrong', 'code_expired', 'too_soon', 'too_many_tries', 'try_again'] as const
export type AccountCloseRefusalReason = (typeof ACCOUNT_CLOSE_REFUSALS)[number]

export const accountCloseRefusalSchema = z.strictObject({
  reason: z.enum(ACCOUNT_CLOSE_REFUSALS),
  message: z.string(),
  kinds: z.array(z.string()).optional(),
  quote: accountCloseQuoteSchema.optional(),
  againAt: moment.optional(),
})
export type AccountCloseRefusal = z.infer<typeof accountCloseRefusalSchema>
