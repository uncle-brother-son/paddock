import { z } from 'zod'
import { customerOrderItemSchema } from './customer-account'

// Brief W92o (the W92 account plan's W92o; Q-A7 to Q-A9; G3, G12, G13; L-A8, L-A9, L-A12; WQ242 to WQ244): the
// signed-in customer's Close my account and Download my data. W92o2 (WQ253, WQ254): a membership that hasn't ended has to
// end first, so closing never cancels one and nothing is ever taken afterwards; and both wait seven days after a change
// of the account's email (`waitUntil`).
//
//   GET  /api/v1/customer/close        what has to be sorted out first, and what closing would do (a read)
//   POST /api/v1/customer/close/code   email them a 6-digit code (refused while anything stands in the way)
//   POST /api/v1/customer/close        close it: the code, and what the page showed them (Q18)
//   GET  /api/v1/customer/export       the latest copy they asked for, and when they can ask for another (a read)
//   POST /api/v1/customer/export       email them a copy of everything the club holds about them
//
// The customer is always the token's: no id, email or price in a body. Each press needs an Idempotency-Key. Off unless
// ORDER_SWITCH names `customer_close`: ACCOUNT_PATH_OFF, `switched_off`, before a press key is claimed.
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
  /** A refund on its way to them: one still being sent, or (W92o3) a place they paid for at an event the club has called off. */
  z.strictObject({ kind: z.literal('refund_open') }),
  /** A payment of theirs that is still being taken (a checkout, or a change to a booking). */
  z.strictObject({ kind: z.literal('payment_open') }),
  /**
   * W92o3: a payment of theirs that the club has to settle with them, as it may have to go back: one taken after their
   * membership had ended, one for a new payment date or a failed renewal that got no clear answer, or the first of a
   * membership whose order came to nothing.
   */
  z.strictObject({ kind: z.literal('payment_to_check') }),
  /**
   * WQ253: a membership that hasn't ended, one entry each. `renewing`: no end is set (they cancel it first). `ending`: it
   * is set to end, on `endsOn`, the first day it no longer covers (null for the other two). `past_end`: that day has gone
   * by and it is still live at Stripe, so a payment could still be taken: the club sorts that out with them.
   */
  z.strictObject({ kind: z.literal('membership'), membershipId: z.string(), name: z.string(), state: z.enum(['renewing', 'ending', 'past_end']), endsOn: day.nullable() }),
])
export type AccountCloseBlocker = z.infer<typeof accountCloseBlockerSchema>

// ---------------------------------------------------------------------------------------------------------------------
// What closing would do

/** A pass with sessions left: they are lost. */
export const accountClosePassSchema = z.strictObject({ passId: z.string(), name: z.string(), sessionsLeft: z.number().int() })
export type AccountClosePass = z.infer<typeof accountClosePassSchema>

export const accountCloseQuoteSchema = z.strictObject({
  /** The account's address: where the code and the confirmation go. */
  email: z.string(),
  /** Nothing is in the way: `waitUntil` is null and `blockers` is empty. */
  canClose: z.boolean(),
  /** WQ254: the account's email changed in the last seven days: the first day it can be closed. Null: no wait. */
  waitUntil: day.nullable(),
  blockers: z.array(accountCloseBlockerSchema),
  /** The passes with sessions left, given only when nothing is in the way. */
  passes: z.array(accountClosePassSchema),
})
export type AccountCloseQuote = z.infer<typeof accountCloseQuoteSchema>

// ---------------------------------------------------------------------------------------------------------------------
// The presses

export const accountCloseCodeInputSchema = z.strictObject({})

/** The code is on its way. `expiresAt`: ten minutes on; `againAt`: when another can be asked for. */
export const accountCloseCodeOutputSchema = z.strictObject({ expiresAt: moment, againAt: moment })
export type AccountCloseCodeOutput = z.infer<typeof accountCloseCodeOutputSchema>

/** What the page showed and the customer ticked (Q18): the passes whose sessions are lost. */
export const accountCloseConfirmedSchema = z.strictObject({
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

/**
 * The latest copy asked for that went, or is still going; `againAt`: when another can be asked for (null: now);
 * `waitUntil` (WQ254): the account's email changed in the last seven days: the first day a copy can be asked for.
 */
export const accountExportStateSchema = z.strictObject({
  latest: z.strictObject({ askedAt: moment, sent: z.boolean() }).nullable(),
  againAt: moment.nullable(),
  waitUntil: day.nullable(),
})
export type AccountExportState = z.infer<typeof accountExportStateSchema>

/** The read adds the account's address, where the copy goes. */
export const accountExportSchema = accountExportStateSchema.extend({ email: z.string() })
export type AccountExport = z.infer<typeof accountExportSchema>

export const accountExportInputSchema = z.strictObject({})

// ---------------------------------------------------------------------------------------------------------------------
// Refusals

/**
 * Why a press (or a read) was refused, with the customer's words: `switched_off` (`kinds`, the kinds off);
 * `email_changed`: the account's email changed in the last seven days (WQ254; `quote`, as it now stands, but not from a
 * copy of their data); `blocked`: something has to be sorted out first (`quote`); `figures_changed`: the passes are no
 * longer what they confirmed (`quote`); `code_wrong`: not the code sent (a try is used); `code_expired`: no code that can
 * be used (older than ten minutes, five tries, used, or none asked for); `too_soon`: another code, or another copy of
 * their data, asked for too soon (`againAt`); `too_many_tries`: the limiter; `try_again`: the database rolled it back.
 * Every one is definite: nothing was done, so the page's next press has a new key.
 */
export const ACCOUNT_CLOSE_REFUSALS = ['switched_off', 'email_changed', 'blocked', 'figures_changed', 'code_wrong', 'code_expired', 'too_soon', 'too_many_tries', 'try_again'] as const
export type AccountCloseRefusalReason = (typeof ACCOUNT_CLOSE_REFUSALS)[number]

export const accountCloseRefusalSchema = z.strictObject({
  reason: z.enum(ACCOUNT_CLOSE_REFUSALS),
  message: z.string(),
  kinds: z.array(z.string()).optional(),
  quote: accountCloseQuoteSchema.optional(),
  againAt: moment.optional(),
})
export type AccountCloseRefusal = z.infer<typeof accountCloseRefusalSchema>
