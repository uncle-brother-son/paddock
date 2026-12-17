// Brief W92g (the W92 plan's 5.2 "W92g"; R1, R7, R8; G20): the website's Cancel membership and Keep my membership, as the
// three customer routes call them. The rule is W40's own (memberships/cancel.ts) on the customer channel, as staff's
// cancel and undo run it: this file works out the quote's figures by that rule, checks under M1's lock that the figures
// the customer confirmed still stand (R7: the quote and the press run the same rule; the site never sums), queues the
// customer's email in M1's own transaction, and puts every refusal, and Stripe's unclear answer, into the customer's
// words (membership-words.ts), so no staff sentence or Stripe's own words reach the website.
//
// The quote is a read: W40's facts without the lock, then M1's own checks in M1's order (`checkFound`, `checkCancel`), so
// it says why not in the words the press would. Not found (not theirs, not there, or held by an unpaid checkout: WQ103)
// is refused, as every account read refuses it, in the same words; any other check is `blocked`, in the answer.
//
// W92fg-s3 (the W92fg review's S3): a membership with a subscription ends at one of Stripe's own renewal moments, and its
// payments are Stripe's renewals before then (memberships/renewal-moments.ts), so the quote reads the subscription too
// (W40's `stripeSeenFor`, as the press does before M1). Stripe unread, or its dates and the row's differ: the quote is
// `blocked` (in the website's words); the press answers the first `try_again` (nothing was written) and the second
// `figures_changed`, with the quote as it now stands.
import 'server-only'
import type {
  CustomerContext,
  CustomerMembershipCancelFigures,
  CustomerMembershipCancelInput,
  CustomerMembershipCancelOutput,
  CustomerMembershipCancelQuote,
  CustomerMembershipKeepOutput,
  MembershipCancelOutput,
} from '@/contracts'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { queueMembershipEmail, type MembershipEmailKind } from '@/server/rules/email/membership-emails'
import {
  cancelMembership,
  checkCancel,
  checkFound,
  endOf,
  MINIMUM_TERM_MONTHS,
  membershipEnd,
  readMembershipFacts,
  stripeSeenFor,
  undoMembershipCancel,
  type Action,
  type CancelActor,
  type CancelEnd,
  type CancelOptions,
  type CancellableFacts,
  type MembershipFacts,
} from '@/server/rules/memberships/cancel'
import { PROCESSING_MINUTES } from '@/server/rules/orders/pending-order'
import type { StripeClient } from '@/server/stripe/client'
import { CUSTOMER_MEMBERSHIP_WORDS, membershipRefusalWords } from './membership-words'

/** W92fg-s3: what the quote needs to read the subscription: Stripe, and the request's start (for the Stripe deadline). */
export interface CustomerMembershipStripe {
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  stripe: () => StripeClient
}

/** What a press needs beyond the membership: the customer (the token's), the request, the press's own key, Stripe. */
export interface CustomerMembershipPress extends CustomerMembershipStripe {
  customer: CustomerContext
  requestId: string
  /** The press's Idempotency-Key: its email's key, so the same press sent again writes no second email. */
  pressKey: string
}

/**
 * A press's answer for the customer, and the keys of the emails to send now: only once the change is done everywhere
 * (Stripe has done it, or there was no subscription to change). With no clear answer from Stripe they wait, and the
 * 5-minute schedule sends them once their wait is over, if the change still stands (membership-emails.ts).
 */
export interface CustomerMembershipDone<Answer> {
  answer: Answer
  emails: string[]
}

const customerActor = (customer: CustomerContext): CancelActor => ({ channel: 'customer', id: customer.customerId })

const reasonOf = (err: ApiError): string => (err.details as { reason?: string } | undefined)?.reason ?? 'refused'

/**
 * A W40 refusal as the customer is told it: the same code and reason, the customer's words, and nothing else of W40's
 * details. W40's own words (Stripe's, for `stripe_refused`) go to the log, so a refusal can be traced.
 */
function forCustomer(err: unknown, action: Action, quote?: CustomerMembershipCancelQuote): unknown {
  if (!(err instanceof ApiError)) return err
  const reason = reasonOf(err)
  const message = membershipRefusalWords(reason, action)
  return new ApiError(err.code, message, { logDetail: err.logDetail ?? `${reason}: ${err.message}`, details: { reason, message, ...(quote ? { quote } : {}) } })
}

/**
 * W92fg-fixes (the W92fg review's S1): M1 rolled back by the database (W40's `notWritten`): nothing changed, a definite
 * refusal (CONFLICT, `try_again`), so the page lets the press's key go, as the account's saves (account-details.ts,
 * `nothingSaved`) and the booking cancels (bookings/cancel.ts, `notSavedFor`) answer theirs.
 */
const notWritten = (logDetail: string): ApiError =>
  new ApiError('CONFLICT', CUSTOMER_MEMBERSHIP_WORDS.tryAgain, { logDetail, details: { reason: 'try_again', message: CUSTOMER_MEMBERSHIP_WORDS.tryAgain } })

/** R7: the day or the payments are no longer what the customer confirmed. Nothing is written. */
const figuresChanged = (logDetail?: string): ApiError =>
  new ApiError('CONFLICT', CUSTOMER_MEMBERSHIP_WORDS.figuresChanged, { ...(logDetail ? { logDetail } : {}), details: { reason: 'figures_changed', message: CUSTOMER_MEMBERSHIP_WORDS.figuresChanged } })

const billingOf = (facts: MembershipFacts): CustomerMembershipCancelQuote['billing'] => (facts.billing_frequency === 'yearly' ? 'yearly' : 'monthly')

/**
 * Monthly: the minimum term, complete once a cancel would end at the next renewal (the Membership page's rule: W40's end
 * day, Q33's term; the moment it ends at is Stripe's, `endOf`).
 */
function minimumTermOf(facts: MembershipFacts): CustomerMembershipCancelQuote['minimumTerm'] {
  if (billingOf(facts) === 'yearly') return null
  const next = facts.next_renewal_date
  // W110: one waiting for a card can be cancelled any time before its renewal date.
  if (facts.waiting) return { months: MINIMUM_TERM_MONTHS, complete: true }
  return { months: MINIMUM_TERM_MONTHS, complete: next !== null && membershipEnd({ startDate: facts.start_date, nextRenewalDate: next, billingFrequency: facts.billing_frequency }).endDate === next }
}

/**
 * The figures a cancel of these facts gives (R7: the quote's and the press's alike): the day it ends, and each renewal
 * still to take before then at the plan's price for the billing (the Membership page's next payment). W92fg-s3: the
 * renewals are the end's own (`CancelEnd.paymentDays`: Stripe's, with a subscription).
 */
function figuresOf(facts: CancellableFacts, end: CancelEnd): CustomerMembershipCancelFigures {
  const days = end.paymentDays
  const price = facts.price
  if (days.length > 0 && price === null) throw new Error(`Membership ${facts.id} has payments left and its plan has no price for its billing.`)
  return { endsOn: end.endDate, paymentsLeft: price === null ? [] : days.map((on) => ({ on, amount: price })) }
}

/** Whether what the customer confirmed is what a cancel does now: the same day, the same payments on the same days. */
function confirmedAsNow(now: CustomerMembershipCancelFigures, confirmed: CustomerMembershipCancelFigures | undefined): boolean {
  if (!confirmed || confirmed.endsOn !== now.endsOn || confirmed.paymentsLeft.length !== now.paymentsLeft.length) return false
  return now.paymentsLeft.every((payment, index) => confirmed.paymentsLeft[index]?.on === payment.on && confirmed.paymentsLeft[index]?.amount === payment.amount)
}

/**
 * GET /api/v1/customer/memberships/:membershipId/cancel/quote. W92fg-s3: with a subscription, Stripe is read once
 * (after M1's checks pass), for its renewals.
 */
export async function quoteCustomerMembershipCancel(db: Db, membershipId: string, customer: CustomerContext, reading: CustomerMembershipStripe): Promise<CustomerMembershipCancelQuote> {
  const facts = await readMembershipFacts(db, membershipId)
  try {
    const cancellable = await checkCancel(db, checkFound('cancel', facts, customerActor(customer)))
    const figures = figuresOf(cancellable, endOf(cancellable, await stripeSeenFor(cancellable, reading.stripe, reading.startedAt)))
    return { membershipId, canCancel: true, billing: billingOf(cancellable), endsOn: figures.endsOn, paymentsLeft: figures.paymentsLeft, minimumTerm: minimumTermOf(cancellable), ...(figures.endsOn <= cancellable.today ? { endsToday: true as const } : {}), ...(cancellable.plan_scheduled ? { dropsPlanChange: true as const } : {}), blocked: null }
  } catch (err) {
    // Not theirs, not there, or held by an unpaid checkout: refused, in the same words for all three.
    if (!facts || !(err instanceof ApiError) || err.code === 'NOT_FOUND') throw forCustomer(err, 'cancel')
    const reason = reasonOf(err)
    return {
      membershipId,
      canCancel: false,
      billing: billingOf(facts),
      endsOn: null,
      paymentsLeft: [],
      minimumTerm: minimumTermOf(facts),
      blocked: { reason, message: membershipRefusalWords(reason, 'cancel') },
    }
  }
}

/** Stripe gave no clear answer: the change is made here, and the automatic check finishes it in Stripe. */
const confirmingOf = (left: unknown): CustomerMembershipCancelOutput['confirming'] => (left ? { message: CUSTOMER_MEMBERSHIP_WORDS.confirming } : null)

/**
 * A press's email (W92g; WQ211: staff's cancel and undo too, through their routes): `written`, W40's hook, queues it in
 * M1's own transaction, so it commits or rolls back with the change, keyed by the press's key (one per press); a cancel's
 * with the day it ends and the payments still to take (`figuresOf`, as the quote gives them). `toSendNow` gives its key
 * once the press has answered, only when Stripe has done the change (or there was no subscription to change): with no
 * clear answer it waits, and the 5-minute schedule sends it once its wait is over, if the change still stands.
 */
export function membershipEmailOf(
  kind: MembershipEmailKind,
  pressKey: string
): { written: NonNullable<CancelOptions['written']>; toSendNow: (done: Pick<MembershipCancelOutput, 'left'>) => string[] } {
  let keys: string[] = []
  return {
    written: async (tx, facts, end) => {
      if (kind === 'membership_cancel_undone') {
        keys = await queueMembershipEmail(tx, kind, facts.id, pressKey, null, PROCESSING_MINUTES)
        return
      }
      if (!end || facts.next_renewal_date === null) throw new Error(`Membership ${facts.id}'s cancel was written with no end.`)
      const figures = figuresOf({ ...facts, next_renewal_date: facts.next_renewal_date }, end)
      keys = await queueMembershipEmail(tx, kind, facts.id, pressKey, { endsOn: figures.endsOn, lastDay: end.cancelEffectiveDate, payments: figures.paymentsLeft }, PROCESSING_MINUTES)
    },
    toSendNow: (done) => (done.left ? [] : keys),
  }
}

/**
 * POST /api/v1/customer/memberships/:membershipId/cancel: W40's cancel on the customer channel, with the figures the
 * customer confirmed (R7), checked under M1's lock; its email queued in M1.
 */
export async function cancelCustomerMembership(
  db: Db,
  membershipId: string,
  input: CustomerMembershipCancelInput,
  press: CustomerMembershipPress
): Promise<CustomerMembershipDone<CustomerMembershipCancelOutput>> {
  const email = membershipEmailOf('membership_cancel_scheduled', press.pressKey)
  try {
    const done = await cancelMembership(db, membershipId, {
      actor: customerActor(press.customer),
      requestId: press.requestId,
      startedAt: press.startedAt,
      stripe: press.stripe,
      notWritten,
      confirmCancel: (facts, end) => {
        // R7: what the customer confirmed must be what the cancel does now; else nothing is written.
        if (!confirmedAsNow(figuresOf(facts, end), input.confirmed)) throw figuresChanged()
      },
      written: email.written,
    })
    // A cancel's answer always has its end (W40); none would be a fault, never an empty day on the page.
    const endsOn = done.endDate
    if (!endsOn) throw new Error(`Membership ${membershipId}'s cancel answered with no end date.`)
    return { answer: { membershipId, endsOn, confirming: confirmingOf(done.left) }, emails: email.toSendNow(done) }
  } catch (err) {
    if (!(err instanceof ApiError)) throw err
    const reason = reasonOf(err)
    // W92fg-s3: Stripe couldn't be read before M1, so nothing was written: a definite refusal, as the database's (S1).
    if (reason === 'stripe_unread') throw notWritten(err.logDetail ?? `stripe_unread: ${err.message}`)
    // R7: the figures have changed. W92fg-s3: or the row's dates and Stripe's differ (a renewal or a payment date change
    // between the quote and the press, say), so the figures shown can't stand either. Nothing was written; the quote is
    // read again, as it now stands.
    if (reason === 'figures_changed' || reason === 'stripe_dates_differ') {
      const changed = reason === 'figures_changed' ? err : figuresChanged(`stripe_dates_differ: ${err.message}`)
      throw forCustomer(changed, 'cancel', await quoteCustomerMembershipCancel(db, membershipId, press.customer, press).catch(() => undefined))
    }
    throw forCustomer(err, 'cancel')
  }
}

/** POST /api/v1/customer/memberships/:membershipId/keep: W40's undo on the customer channel; its email queued in M1. */
export async function keepCustomerMembership(db: Db, membershipId: string, press: CustomerMembershipPress): Promise<CustomerMembershipDone<CustomerMembershipKeepOutput>> {
  const email = membershipEmailOf('membership_cancel_undone', press.pressKey)
  try {
    const done = await undoMembershipCancel(db, membershipId, {
      actor: customerActor(press.customer),
      requestId: press.requestId,
      startedAt: press.startedAt,
      stripe: press.stripe,
      notWritten,
      written: email.written,
    })
    return { answer: { membershipId, confirming: confirmingOf(done.left) }, emails: email.toSendNow(done) }
  } catch (err) {
    throw forCustomer(err, 'undo_cancel')
  }
}
