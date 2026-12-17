// New in W40 (F-plan 4.3; brief W40 item 4; bugs FB5, FB6, FB20, FB22; Q33; W35 row 9; W36 review S1 and L1):
// a membership's cancellation scheduled, and undone. Ported from the staff app's setMembershipCancellation.ts, the
// two legacy routes (/api/memberships/cancel, /undo-cancel) and lib/membership-cancellation.ts, with the order
// turned round: the database first, Stripe second.
//
//   M1 (one transaction, under the membership's lock)
//      who may: staff with Issue refunds (FB20), or the membership's own customer (the channel)
//      cancel: found, active, no cancel scheduled, no payment date change in progress, a next renewal date (FB22)
//              that is after today in London (W40a: on the renewal day the payment must go through first; W111: but
//              for one waiting for a card, which has no payment in Stripe)
//      undo:   found, active, a cancel scheduled and not yet passed, no payment date change in progress    (FB5)
//      no step of the last change still being sent to Stripe                                               (S1)
//      the end date: monthly, the later of start + 2 months (clamped: Q33, FB6) and the next renewal;
//                    yearly, the next renewal
//      cancel_effective_date written (the day before the end: the last day of access), or cleared
//      audit row `membership.cancel_scheduled` / `membership.cancel_undone`, with the cancel_at it will send
//      the Stripe step left (memberships/left.ts), when the membership has a subscription
//   then Stripe, only with a subscription, found from the membership's own row and never from its order (row 9):
//      cancel_at set or cleared, with proration_behavior 'none' (L1)
//      went    : the step is marked done
//      refused : M1 put back in one transaction; Stripe's reason, in the old words
//      unclear : the step stays left; reconcile reads the subscription first and sends only if still needed
//
// Nothing here moves money, so nothing is held. The Stripe webhook (customer.subscription.updated) still copies the
// subscription's date onto the membership; cancel.test.ts holds the order of an unrelated event between M1 and the
// Stripe step.
//
// W92g (the W92 plan's 5.2 "W92g"; R1, R7, R8): the website's Cancel membership and Keep my membership run this rule on
// the customer channel (customer/membership-cancel.ts). For a customer, a membership an unpaid checkout holds (WQ103:
// T1 writes it active, with no subscription yet) is not found, as another customer's is. M1's checks are shared with
// the website's quote (`checkCancel`, read without the lock), so the quote and the press refuse alike; the renewals a
// cancel still leaves to be taken are W40's rule too (`renewalsLeft`). Two hooks are the website's: `confirmCancel`
// (the figures the customer was shown, checked under the lock before anything is written) and `written` (its email,
// queued in M1's own transaction).
//
// W92fg-fixes: the W92fg review's S1, a third hook, the website's (`notWritten`): M1 runs as bookings' C1 (inC1), once
// more after a deadlock, and a database failure that rolled it back is a definite refusal, so the page's next press has
// a new key; staff's M1 runs as before. WQ211: staff's two routes pass `written` too (the member's email).
//
// W92fg-s3 (the W92fg review's S3; briefs/W92fg-s3-report.md): a cancel with a subscription ends at one of Stripe's own
// renewal moments, never London midnight (renewal-moments.ts: the Stripe test clock showed W40's midnight prorated the
// last renewal, £44.12 taken of £45 quoted). Before M1, once M1's checks pass on the row as it stands, the subscription
// is read (`stripeSeenFor`: no clear answer refuses `stripe_unread`, with nothing written). M1 checks the row against
// what Stripe showed (the same subscription; the row's next renewal the London date of Stripe's period end, else
// `stripe_dates_differ`) and ends it at the first renewal on or after the day before W40's end day (yearly: the period's
// end). The payments a cancel leaves are Stripe's renewals before then (`CancelEnd.paymentDays`), for the quote, R7 and
// the email alike. Staff's cancel and the website's run the same sum. With no subscription (or one Stripe has ended),
// W40's London sum, as before.
//
// W92fg2 (F-2, the W92fg-s3 review): the read before Stripe writes nothing, so a database failure there, its COMMIT
// unanswered included, is a definite refusal on both channels (`readBeforeM1`): the website's `notWritten`, staff's
// CONFLICT `try_again`. M1 answers its own as before (`inM1`).
//
// W96: a change of plan waiting for the renewal goes with the cancel (plan-change-scheduled.ts, `dropScheduledForCancel`): the
// membership keeps the plan it has until it ends, and any payment still to come is at that plan's price. M1 ends it and leaves
// the old price as a second Stripe step. The end is sent first: refused, M1 is put back with the change and its price, which was
// never sent. Then the price; not confirmed, the cancel stands and that step stays left (briefs/W96-logs/cancel-proof.log: Stripe
// takes the two in either order, for a change to yearly too). A cancel undone doesn't bring the change back.
import 'server-only'
import type { MembershipCancelOutput } from '@/contracts'
import { audit } from '@/server/audit'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { accountRefusal } from '@/server/rules/account/refusal'
import { UNPAID_ORDER_SQL } from '@/server/rules/customer/sign-in'
import { addMonthsToIsoDate, londonWallClockToUtc } from '@/server/rules/time/london-time'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'
import { MEMBERSHIP_CANCEL_DIALOG_WORDS, MEMBERSHIP_CANCEL_NEW_WORDS, MEMBERSHIP_CANCEL_WORDS } from './failure-messages'
import { leaveStepReplacing, newestOf, recordStepDone, stepEndEntry, stepStillBeingSent, trySendStep, type LeftStep, type OpenStep, type StepBy } from './left'
import { formatIsoDate } from './payment-date-status'
import { dropScheduledForCancel, restoreScheduled, takeBackPriceStep, type DroppedChange } from './plan-change-scheduled'
import { dayBefore, endAtRenewal, londonDateOf, readStripeTerm, type StripeTerm } from './renewal-moments'
import { CARD_BEING_SET_UP_SQL, WAITING_SQL } from './waiting-sql'

export const CANCEL_SCHEDULED_ACTION = 'membership.cancel_scheduled'
export const CANCEL_UNDONE_ACTION = 'membership.cancel_undone'
/** A press Stripe refused, with the membership's date put back as it was. */
export const CANCEL_PUT_BACK_ACTION = 'membership.cancel_put_back'

/** The monthly minimum term: at least this many payments, so the end is never before start + this many months. */
export const MINIMUM_TERM_MONTHS = 2

/**
 * Who is acting, by channel (brief W40 item 4). Staff need Issue refunds, read from the signed-in staff member by
 * the route (FB20). A customer may only change their own membership, and needs no permission. W92g: the website's
 * routes are the customer's (lead call L12: they came with the website).
 */
export type CancelActor = { channel: 'staff'; id: string; canIssueRefunds: boolean } | { channel: 'customer'; id: string }

export interface CancelOptions {
  actor: CancelActor
  requestId: string
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  /** Made only when there is a subscription to change. */
  stripe: () => StripeClient
  /**
   * W92g (R7): a cancel's, run in M1 under the membership's lock once M1's checks have passed and before anything is
   * written, with the facts and the end the cancel would set. The website's cancel checks there that the figures the
   * customer was shown still stand, and throws its refusal when not, so nothing is written.
   */
  confirmCancel?: (facts: CancellableFacts, end: CancelEnd) => void
  /**
   * W92g: run in M1 after its writes, in its transaction: the website's press queues its email there, so the row commits
   * (or rolls back) with the change. W92fg-fixes (WQ211): staff's routes queue the member's email the same way.
   */
  written?: (tx: Tx, facts: MembershipFacts, end: CancelEnd | null) => Promise<void>
  /**
   * W92fg-fixes (the W92fg review's S1): the website's. Given, M1 runs as bookings' C1 does (inC1, bookings/money-in.ts):
   * once more after a deadlock, and a database failure that rolled it back (a lock or statement timeout, a write Postgres
   * refused) is this refusal, a definite answer with nothing written, so the page's next press has a new key. A refusal
   * of the rule's own and a COMMIT with no answer are not (the change may stand), nor is anything after M1 committed.
   * Staff pass none: M1 runs once, as before. W92fg2 (F-2): a cancel's read before Stripe writes nothing, so its every
   * database failure, a COMMIT with no answer too, is this refusal (staff's: a CONFLICT `try_again`).
   */
  notWritten?: (logDetail: string) => ApiError
}

export interface MembershipTerm {
  /** customer_memberships.start_date, YYYY-MM-DD. */
  startDate: string
  /** customer_memberships.next_renewal_date, YYYY-MM-DD. */
  nextRenewalDate: string
  billingFrequency: string | null
}

export interface MembershipEnd {
  /** The first day the membership no longer covers. */
  endDate: string
  /** customer_memberships.cancel_effective_date: the last day of access, the day before. */
  cancelEffectiveDate: string
  /**
   * Stripe's `cancel_at`: London midnight at the start of the end date, in seconds. W92fg-s3: only where there is no
   * subscription to send it to (or Stripe has ended it); a cancel's `CancelEnd` has Stripe's renewal moment.
   */
  cancelAt: number
}

/**
 * W92fg-s3: the end a cancel sets: with a subscription Stripe could read, at a Stripe renewal moment (renewal-moments.ts),
 * and the renewals Stripe still takes before it, as London dates (`paymentDays`); else W40's London sum and W40's own
 * renewals (`renewalsLeft`).
 */
export interface CancelEnd extends MembershipEnd {
  paymentDays: string[]
}

/** London midnight at the start of a date, in seconds: BST or GMT as that day has it. */
const londonMidnight = (isoDate: string): number => Math.floor(londonWallClockToUtc(`${isoDate}T00:00:00.000Z`).getTime() / 1000)

/**
 * When a cancelled membership ends. Yearly: the next renewal (the year paid for is the term). Anything else is
 * monthly, as the old code took it: the later of the next renewal and the minimum term's end, start + 2 months, where
 * a day the later month doesn't have is that month's last day (Q33). The old sum rolled over instead (FB6): started
 * 31 December, it gave 3 March, where this gives 28 February (29 in a leap year).
 */
export function membershipEnd(term: MembershipTerm): MembershipEnd {
  const minimumTermEnd = addMonthsToIsoDate(term.startDate, MINIMUM_TERM_MONTHS)
  // YYYY-MM-DD compares in date order.
  const endDate = term.billingFrequency === 'yearly' || term.nextRenewalDate >= minimumTermEnd ? term.nextRenewalDate : minimumTermEnd
  return { endDate, cancelEffectiveDate: dayBefore(endDate), cancelAt: londonMidnight(endDate) }
}

/**
 * Where the renewals run from: Stripe renews on its anchor's day each month (a shorter month's last day), so they are
 * the start date's run (start + 1 month, + 2, ...) when the next renewal is on it; after a payment date change (W41)
 * moved it off that run, the next renewal's own.
 */
function renewalRun(term: MembershipTerm): { from: string; months: number } {
  for (let months = 1; ; months += 1) {
    const day = addMonthsToIsoDate(term.startDate, months)
    // YYYY-MM-DD compares in date order.
    if (day === term.nextRenewalDate) return { from: term.startDate, months }
    if (day > term.nextRenewalDate) return { from: term.nextRenewalDate, months: 0 }
  }
}

/**
 * W92g (G20, R7): the renewals a cancel still leaves to be taken, soonest first: each from the next renewal on, before
 * the end date (the end date's own renewal is never taken: Stripe's `cancel_at` is London midnight at its start). None
 * when it ends at the next renewal (yearly; monthly once the minimum term is complete). The website's quote and its
 * press both count them so (customer/membership-cancel.ts). W92fg-s3: on London dates, so only where there is no
 * subscription (or Stripe has ended it): with one, the payments are Stripe's own renewals (`endOf`, renewal-moments.ts).
 */
export function renewalsLeft(term: MembershipTerm, end: Pick<MembershipEnd, 'endDate'>): string[] {
  const run = renewalRun(term)
  const days: string[] = []
  for (let months = run.months; ; months += 1) {
    const day = addMonthsToIsoDate(run.from, months)
    if (day >= end.endDate) return days
    days.push(day)
  }
}

/** M1's facts about a membership. W92g: exported for the website's quote and its hooks. */
export interface MembershipFacts {
  id: string
  customer_id: string
  start_date: string
  next_renewal_date: string | null
  billing_frequency: string | null
  subscription_status: string | null
  stripe_subscription_id: string | null
  cancel_effective_date: string | null
  today: string
  payment_date_changing: boolean
  /** W96: a change of plan being paid for; one waiting for the renewal. */
  plan_changing: boolean
  plan_scheduled: boolean
  /** W92g: the plan's price for the membership's billing (money text), as the account's Membership page reads it; null when the plan has none. */
  price: string | null
  /** W92g (WQ103): an unpaid checkout holds it (its own line on an order still being paid, or whose payment failed). */
  held_unpaid: boolean
  /** W110: imported from Wix and waiting for a card (waiting-for-card.ts): nothing is paid here yet, so a cancel ends it at its renewal date. */
  waiting: boolean
  /** W110: and its card is with Stripe now. */
  card_being_set_up: boolean
}

/**
 * Read in its own statement, after the lock: a statement that waited for a lock still sees the rows as they were
 * when it started (server/rules/README.md, "Locks before reads"). "A payment date change in progress" (W41, brief
 * item 4): a pending record of any age. It holds the membership until the press or reconcile settles it
 * (payment-date.ts); the old rule let one go after 15 minutes. W92g: the plan's price for its billing (the account's
 * Membership page's, customer/account-memberships.ts) and WQ103's unpaid checkout (customer/sign-in.ts), for the website.
 */
const FACTS_SQL = `
SELECT cm.id, cm.customer_id, cm.start_date::text AS start_date, cm.next_renewal_date::text AS next_renewal_date,
       cm.billing_frequency, cm.subscription_status, cm.stripe_subscription_id,
       cm.cancel_effective_date::text AS cancel_effective_date,
       (now() AT TIME ZONE 'Europe/London')::date::text AS today,
       EXISTS (SELECT 1 FROM membership_payment_date_changes p
               WHERE p.membership_id = cm.id AND p.status = 'pending') AS payment_date_changing,
       EXISTS (SELECT 1 FROM membership_plan_changes pc WHERE pc.membership_id = cm.id AND pc.status = 'charging') AS plan_changing,
       EXISTS (SELECT 1 FROM membership_plan_changes pc WHERE pc.membership_id = cm.id AND pc.status = 'scheduled') AS plan_scheduled,
       (SELECT (CASE WHEN cm.billing_frequency = 'yearly' THEN mp.price_yearly ELSE mp.price_monthly END)::numeric(10,2)::text
          FROM membership_plans mp WHERE mp.id = cm.plan_id) AS price,
       EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id
               WHERE l.id = cm.order_line_item_id AND ${UNPAID_ORDER_SQL}) AS held_unpaid,
       ${WAITING_SQL('cm')} AS waiting, ${CARD_BEING_SET_UP_SQL('cm')} AS card_being_set_up
FROM customer_memberships cm
WHERE cm.id = $1::uuid`

async function lockAndRead(tx: Tx, membershipId: string): Promise<MembershipFacts | null> {
  const locked = await tx.query('SELECT id FROM customer_memberships WHERE id = $1::uuid FOR NO KEY UPDATE', [membershipId])
  if (locked.length === 0) return null
  return (await tx.query<MembershipFacts>(FACTS_SQL, [membershipId]))[0] ?? null
}

/** W92g: M1's facts read without the lock, for the website's quote (what a cancel would do now; it writes nothing). */
export async function readMembershipFacts(db: Queryable, membershipId: string): Promise<MembershipFacts | null> {
  return (await db.query<MembershipFacts>(FACTS_SQL, [membershipId]))[0] ?? null
}

/** The two presses, as their refusals name them (`action`). */
export type Action = 'cancel' | 'undo_cancel'

/** What M1 did, for the Stripe step and for putting it back. */
interface Recorded {
  membership: MembershipCancelOutput['membership']
  /** The cancel's end. */
  end: CancelEnd | null
  /** cancel_effective_date before and after M1. */
  before: string | null
  after: string | null
  step: LeftStep | null
  /** Steps still open that this press's step replaced: left again if this press is put back. */
  replaced: OpenStep[]
  /** W96: the change of plan a cancel dropped, and its price step. */
  dropped: DroppedChange | null
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/**
 * M1's transaction. W92fg-fixes (S1): with `notWritten` (the website's presses), inC1's pattern: run once more after a
 * deadlock (M1 calls nothing outside the database, so a rerun is a fresh start), and a database failure that rolled it
 * back answered with `notWritten`. Only in a transaction it opened itself: in one it joined, the failure is the caller's.
 */
async function inM1<T>(db: Db, options: CancelOptions, work: (tx: Tx) => Promise<T>): Promise<T> {
  const notWritten = options.notWritten
  if (!notWritten || inOpenTransaction(db)) return db.transaction(work)
  try {
    try {
      return await db.transaction(work)
    } catch (err) {
      if (!isDeadlock(err)) throw err
      return await db.transaction(work)
    }
  } catch (err) {
    if (err instanceof ApiError || err instanceof DbCommitUnknownError || !(err instanceof DbError || postgresRefusal(err))) throw err
    throw notWritten(`M1 rolled back: ${explain(err)}`)
  }
}

/**
 * W92fg2 (F-2, the W92fg-s3 review): the cancel's read before Stripe, in inM1's transaction (the website's once more
 * after a deadlock, as M1). It writes nothing, so a database failure there, its COMMIT unanswered included, leaves
 * nothing changed: a definite refusal on both channels, so the next press has a new key. The website's is its
 * `notWritten` (`try_again`); staff's a CONFLICT `try_again` in their words. A refusal of the rule's own passes as it
 * came, and so does anything in a transaction the read joined (the failure is the caller's).
 */
async function readBeforeM1<T>(db: Db, options: CancelOptions, read: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await inM1(db, options, read)
  } catch (err) {
    if (err instanceof ApiError || inOpenTransaction(db) || !(err instanceof DbError || postgresRefusal(err))) throw err
    const logDetail = `The read before M1 failed, nothing written: ${explain(err)}`
    if (options.notWritten) throw options.notWritten(logDetail)
    const message = MEMBERSHIP_CANCEL_NEW_WORDS.nothingChanged
    throw new ApiError('CONFLICT', message, { logDetail, details: { reason: 'try_again', message, action: 'cancel' } })
  }
}

const by = (options: CancelOptions): StepBy => ({ actor: { type: options.actor.channel, id: options.actor.id }, requestId: options.requestId })

/** Who may, before anything is read: staff need Issue refunds, with the old words. */
function checkPermission(action: Action, options: CancelOptions): void {
  if (options.actor.channel === 'staff' && !options.actor.canIssueRefunds) {
    throw accountRefusal('FORBIDDEN', action, 'permission_denied', MEMBERSHIP_CANCEL_WORDS.permissionDenied)
  }
}

/**
 * M1's checks every press shares. A customer asking about someone else's membership is told it isn't found; W92g
 * (WQ103), and one an unpaid checkout holds (the account lists it nowhere, and its subscription is made when it is paid).
 * Exported for the website's quote.
 */
export function checkFound(action: Action, facts: MembershipFacts | null, actor: CancelActor): MembershipFacts {
  if (!facts || (actor.channel === 'customer' && (facts.customer_id !== actor.id || facts.held_unpaid))) {
    // The old route's own words (the dialog shows its own sentence for this reason).
    throw accountRefusal('NOT_FOUND', action, 'membership_not_found', MEMBERSHIP_CANCEL_WORDS.notFound)
  }
  // W92fg-fixes (the W92g report's noticed 4): staff are refused one too, in their own sentence (the dialog has none of
  // its own for `held_unpaid`, so it shows this one): T1 wrote it active with no subscription, which its payment makes.
  if (facts.held_unpaid) throw accountRefusal('CONFLICT', action, 'held_unpaid', MEMBERSHIP_CANCEL_NEW_WORDS.heldUnpaid)
  if (facts.subscription_status !== 'active') throw accountRefusal('CONFLICT', action, 'not_active', MEMBERSHIP_CANCEL_DIALOG_WORDS.not_active)
  return facts
}

/**
 * W92fg-fixes (the W92g report's noticed 1): whether the account offers Cancel membership on it: W40's standing checks,
 * the ones that hold until something changes the membership (`checkFound`'s active, `checkCancel`'s not set to end and
 * a next renewal date). The passing ones (a payment date being changed, the renewal day, a step still being sent) are
 * the quote's to say, in its words.
 */
export function cancelOffered(facts: Pick<MembershipFacts, 'subscription_status' | 'cancel_effective_date' | 'next_renewal_date'>): boolean {
  return facts.subscription_status === 'active' && facts.cancel_effective_date === null && facts.next_renewal_date !== null
}

/** A membership a cancel may be worked out for: one with a next renewal date. */
export type CancellableFacts = MembershipFacts & { next_renewal_date: string }

/**
 * M1's cancel checks after `checkFound`, in M1's order, each refusing with W40's reason and words. W92g (R7): the
 * website's quote runs them too, without the lock, so the quote and the press refuse alike.
 */
export async function checkCancel(q: Queryable, facts: MembershipFacts): Promise<CancellableFacts> {
  if (facts.cancel_effective_date !== null) throw accountRefusal('CONFLICT', 'cancel', 'already_cancelling', MEMBERSHIP_CANCEL_DIALOG_WORDS.already_cancelling)
  if (facts.payment_date_changing) throw accountRefusal('CONFLICT', 'cancel', 'payment_date_changing', MEMBERSHIP_CANCEL_NEW_WORDS.paymentDateChanging)
  // FB22: the old date sum threw on a missing date ("Cannot read properties of null"). Live has none.
  const nextRenewalDate = facts.next_renewal_date
  if (!nextRenewalDate) throw accountRefusal('CONFLICT', 'cancel', 'no_renewal_date', MEMBERSHIP_CANCEL_NEW_WORDS.noRenewalDate)
  // W40a (Wayne, 16 Nov; W40 review L1): the renewal is due today (or overdue) and its payment hasn't moved the
  // date on yet. The end would be today, a cancel_at already past and a last day of yesterday. YYYY-MM-DD compares
  // in date order; `today` is London's. W111: not one waiting for a card, which has no renewal in Stripe to wait for.
  if (!facts.waiting && nextRenewalDate <= facts.today) throw accountRefusal('CONFLICT', 'cancel', 'renewal_due_today', MEMBERSHIP_CANCEL_NEW_WORDS.renewalDueToday)
  if (facts.stripe_subscription_id && (await stepStillBeingSent(q, facts.stripe_subscription_id, 'cancel_at'))) {
    throw accountRefusal('CONFLICT', 'cancel', 'still_sending', MEMBERSHIP_CANCEL_NEW_WORDS.stillSending)
  }
  // W110: its first payment is being set up in Stripe, so whether there is a subscription to end isn't known yet.
  if (facts.card_being_set_up) throw accountRefusal('CONFLICT', 'cancel', 'still_sending', MEMBERSHIP_CANCEL_NEW_WORDS.stillSending)
  // W96: a change of plan whose charge is with Stripe, or whose price its own press may still be sending.
  if (facts.plan_changing || (facts.plan_scheduled && facts.stripe_subscription_id && (await stepStillBeingSent(q, facts.stripe_subscription_id, 'price')))) {
    throw accountRefusal('CONFLICT', 'cancel', 'still_sending', MEMBERSHIP_CANCEL_NEW_WORDS.stillSending)
  }
  return { ...facts, next_renewal_date: nextRenewalDate }
}

/** M1's undo checks after `checkFound`, in M1's order (W92g: shared, as `checkCancel`). */
export async function checkUndo(q: Queryable, facts: MembershipFacts): Promise<MembershipFacts> {
  if (facts.cancel_effective_date === null || facts.cancel_effective_date < facts.today) {
    throw accountRefusal('CONFLICT', 'undo_cancel', 'not_cancelling', MEMBERSHIP_CANCEL_DIALOG_WORDS.not_cancelling)
  }
  // W41 (brief item 4): a pending payment date change holds the membership against an undo too. One can only meet a
  // scheduled cancel that arrived after its P1 (the webhook copying a cancel made in Stripe, or a legacy cancel).
  if (facts.payment_date_changing) throw accountRefusal('CONFLICT', 'undo_cancel', 'payment_date_changing', MEMBERSHIP_CANCEL_NEW_WORDS.paymentDateChanging)
  // W96: the same for a change of plan whose charge is with Stripe.
  if (facts.plan_changing) throw accountRefusal('CONFLICT', 'undo_cancel', 'still_sending', MEMBERSHIP_CANCEL_NEW_WORDS.stillSending)
  if (facts.stripe_subscription_id && (await stepStillBeingSent(q, facts.stripe_subscription_id, 'cancel_at'))) {
    throw accountRefusal('CONFLICT', 'undo_cancel', 'still_sending', MEMBERSHIP_CANCEL_NEW_WORDS.stillSending)
  }
  return facts
}

/**
 * W92fg-s3: what the read before M1 found for the membership's subscription: its renewals (`term`), or null when Stripe
 * shows it ended (nothing renews: W40's London sum, as before, and W40's step finds it moot).
 */
export interface StripeSeen {
  subscriptionId: string
  term: StripeTerm | null
}

/**
 * W92fg-s3: the membership's subscription as Stripe has it, read once before M1 (never under M1's lock), or null with
 * no subscription. No clear answer: refused (`stripe_unread`), so nothing is written. Stripe can't find it: refused for
 * good, as W40's step refuses it (`stripe_refused`, the step's own sentence), now before anything is written. The
 * website's quote reads it the same way.
 */
export async function stripeSeenFor(facts: MembershipFacts, stripe: () => StripeClient, startedAt: number): Promise<StripeSeen | null> {
  const subscriptionId = facts.stripe_subscription_id || null
  if (!subscriptionId) return null
  const read = await readStripeTerm(stripe(), subscriptionId, stripeTiming(startedAt))
  if (read.kind === 'unread') {
    const message = MEMBERSHIP_CANCEL_NEW_WORDS.stripeUnread
    throw new ApiError('CONFLICT', message, { logDetail: `stripe_unread: ${read.message}`, details: { reason: 'stripe_unread', message, action: 'cancel' } })
  }
  if (read.kind === 'missing') throw accountRefusal('CONFLICT', 'cancel', 'stripe_refused', read.message)
  return { subscriptionId, term: read.kind === 'read' ? read.term : null }
}

/**
 * The end a cancel of these facts would set, and the payments it leaves. W92fg-s3: with a subscription, run in M1 with
 * what Stripe showed before it (`seen`), checked against the row first: the same subscription, and the row's next
 * renewal the London date of Stripe's current period end (a renewal, or a payment date change, landing between the read
 * and M1 makes them differ; so would a row Stripe disagrees with). Then the end on Stripe's clock (renewal-moments.ts),
 * from W40's end day. Anything else refuses `stripe_dates_differ`, with nothing written. With no subscription, or one
 * Stripe has ended, W40's London sum (`membershipEnd`, `renewalsLeft`), as before.
 */
export function endOf(facts: CancellableFacts, seen: StripeSeen | null): CancelEnd {
  const term: MembershipTerm = { startDate: facts.start_date, nextRenewalDate: facts.next_renewal_date, billingFrequency: facts.billing_frequency }
  // W110: a membership waiting for a card ends at its renewal date whatever its first day here: no payment is taken before it.
  // W111: once that date has come it ends today, never on a day gone by.
  const w40 = facts.waiting
    ? membershipEnd({ ...term, nextRenewalDate: facts.next_renewal_date > facts.today ? facts.next_renewal_date : facts.today, billingFrequency: 'yearly' })
    : membershipEnd(term)
  if ((seen?.subscriptionId ?? null) !== (facts.stripe_subscription_id || null)) {
    throw accountRefusal('CONFLICT', 'cancel', 'stripe_dates_differ', MEMBERSHIP_CANCEL_NEW_WORDS.stripeDatesUnclear)
  }
  if (!seen?.term) return { ...w40, paymentDays: facts.waiting ? [] : renewalsLeft(term, w40) }
  const stripeDay = londonDateOf(seen.term.periodEnd)
  if (stripeDay !== facts.next_renewal_date) {
    throw accountRefusal('CONFLICT', 'cancel', 'stripe_dates_differ', MEMBERSHIP_CANCEL_NEW_WORDS.stripeDatesDiffer(formatIsoDate(facts.next_renewal_date), formatIsoDate(stripeDay)))
  }
  const end = endAtRenewal(seen.term, w40.endDate, facts.billing_frequency === 'yearly')
  if (!end) throw accountRefusal('CONFLICT', 'cancel', 'stripe_dates_differ', MEMBERSHIP_CANCEL_NEW_WORDS.stripeDatesUnclear)
  return end
}

/**
 * M1's writes: the date, the audit row with the cancel_at it will send, and the Stripe step when there is a
 * subscription. `cancelAt` is null for an undo.
 */
async function record(tx: Tx, action: Action, facts: MembershipFacts, end: CancelEnd | null, options: CancelOptions): Promise<Recorded> {
  const after = end?.cancelEffectiveDate ?? null
  const cancelAt = end?.cancelAt ?? null
  const [membership] = await tx.query<MembershipCancelOutput['membership']>(
    `UPDATE customer_memberships SET cancel_effective_date = $1::date, updated_at = now() WHERE id = $2::uuid
     RETURNING id, cancel_effective_date::text AS cancel_effective_date, billing_frequency`,
    [after, facts.id]
  )
  if (!membership) throw new Error(`Membership ${facts.id} was locked but not updated.`)
  const left = facts.stripe_subscription_id
    ? await leaveStepReplacing(tx, { membershipId: facts.id, subscriptionId: facts.stripe_subscription_id, kind: 'cancel_at', want: { cancelAt } }, by(options))
    : null
  const dropped = action === 'cancel' ? await dropScheduledForCancel(tx, facts.id, by(options)) : null
  await audit.record(tx, {
    actorType: options.actor.channel,
    actorId: options.actor.id,
    action: action === 'cancel' ? CANCEL_SCHEDULED_ACTION : CANCEL_UNDONE_ACTION,
    entityType: 'membership',
    entityId: facts.id,
    requestId: options.requestId,
    details: {
      channel: options.actor.channel,
      cancelAt,
      ...(end ? { endDate: end.endDate } : {}),
      cancelEffectiveDate: { before: facts.cancel_effective_date, after },
      subscriptionId: facts.stripe_subscription_id,
      stepId: left?.step.id ?? null,
    },
  })
  return { membership, end, before: facts.cancel_effective_date, after, step: left?.step ?? null, replaced: left?.replaced ?? [], dropped }
}

/**
 * A press Stripe refused: M1 put back, in one transaction under the membership's lock. The date goes back to what
 * it was only if it is still what M1 wrote (the webhook may have copied Stripe's own date onto it since, and that is
 * then the truth). The step is closed as `undone`; if it had replaced a step still open (an earlier change Stripe
 * never confirmed), that wish is left again, because the database shows it once more (W40a: unless a newer press
 * has replaced this one's step meanwhile).
 */
async function putBack(db: Db, action: Action, recorded: Recorded & { step: LeftStep }, stripeSaid: string, options: CancelOptions): Promise<void> {
  await db.transaction(async (tx) => {
    const facts = await lockAndRead(tx, recorded.step.membershipId)
    const restored = facts !== null && facts.cancel_effective_date === recorded.after
    if (restored) await tx.query('UPDATE customer_memberships SET cancel_effective_date = $1::date, updated_at = now() WHERE id = $2::uuid', [recorded.before, recorded.step.membershipId])
    const earlier = recorded.replaced.at(-1)
    // W40a (W40 review L2): only while this press's step is still the newest. A newer press may have replaced it
    // meanwhile (the automatic check recorded it as refused, so it no longer made a new press wait): that press's
    // wish stands, and the older one left again would replace it.
    const stillNewest = (await newestOf(tx, recorded.step.id)) === recorded.step.id
    const again = earlier && stillNewest ? await leaveStepReplacing(tx, { membershipId: earlier.membershipId, subscriptionId: earlier.subscriptionId, kind: earlier.kind, want: earlier.want }, by(options)) : null
    // leaveStepReplacing closed this press's step as `replaced` by the one left again; with none, it is `undone` here
    // (unless a newer press's step has already closed it as `replaced`).
    await audit.recordAll(tx, [
      ...(again || !stillNewest ? [] : [stepEndEntry(recorded.step, 'undone', by(options), `Stripe refused: ${stripeSaid}`)]),
      {
        actorType: options.actor.channel,
        actorId: options.actor.id,
        action: CANCEL_PUT_BACK_ACTION,
        entityType: 'membership',
        entityId: recorded.step.membershipId,
        requestId: options.requestId,
        details: {
          was: action,
          stripeSaid,
          stepId: recorded.step.id,
          cancelEffectiveDate: { before: recorded.after, after: restored ? recorded.before : (facts?.cancel_effective_date ?? null) },
          restored,
          ...(again ? { leftAgain: again.step.id } : {}),
        },
      },
    ])
    // W96: the change of plan it dropped is back too, with its price. Not when the membership is set to end all the same (above).
    const { dropped } = recorded
    if (restored && dropped) {
      await restoreScheduled(tx, dropped.change, by(options), stripeSaid)
      if (dropped.left) await takeBackPriceStep(tx, dropped.left, by(options), stripeSaid)
    }
  })
}

/** W96: the old price of a dropped change of plan, once the end is in Stripe. Answers what is still to do: the step is listed, and the automatic check's. */
async function sendDroppedPrice(db: Db, dropped: DroppedChange | null, options: CancelOptions): Promise<Pick<MembershipCancelOutput, 'left'>> {
  if (!dropped?.left) return {}
  const { step } = dropped.left
  const answer = await trySendStep(options.stripe(), step, stripeTiming(options.startedAt))
  if (answer.kind !== 'done') return { left: { stepId: step.id, message: MEMBERSHIP_CANCEL_NEW_WORDS.left } }
  await recordStepDone(db, step, by(options), answer.detail).catch(() => false)
  return {}
}

/**
 * The Stripe step, after M1 has committed. With no subscription there is none (M1 only, as before). Went: the step is
 * marked done. Refused: M1 is put back and the press is refused with Stripe's reason (the old words: Stripe's own,
 * or "Failed to update Stripe subscription" when it gave none). No clear answer: the step stays left, and the answer
 * says so.
 */
async function sendToStripe(db: Db, action: Action, recorded: Recorded, options: CancelOptions): Promise<Pick<MembershipCancelOutput, 'left'> & { stripeUpdated: boolean }> {
  const { step } = recorded
  if (!step) return { stripeUpdated: false }
  const answer = await trySendStep(options.stripe(), step, stripeTiming(options.startedAt))
  if (answer.kind === 'done') {
    // If the row can't be written the step stays open: reconcile reads Stripe, finds it done, and writes it then.
    await recordStepDone(db, step, by(options), answer.detail).catch(() => false)
    return { stripeUpdated: true, ...(await sendDroppedPrice(db, recorded.dropped, options)) }
  }
  if (answer.kind === 'unclear') return { stripeUpdated: false, left: { stepId: step.id, message: MEMBERSHIP_CANCEL_NEW_WORDS.left } }
  const stripeSaid = answer.message.trim() || MEMBERSHIP_CANCEL_WORDS.stripeFailed
  await putBack(db, action, { ...recorded, step }, stripeSaid, options)
  throw accountRefusal('CONFLICT', action, 'stripe_refused', stripeSaid)
}

/**
 * setMembershipCancellation, cancel: true. The membership stops renewing at the end of its term; its status stays
 * active and its credits are untouched until then.
 */
export async function cancelMembership(db: Db, membershipId: string, options: CancelOptions): Promise<MembershipCancelOutput> {
  checkPermission('cancel', options)
  // W92fg-s3: Stripe's renewals, read before M1, for a membership M1's checks would let cancel. They run first, under
  // M1's lock in a transaction of their own (inM1's, for its answer to a database failure), so a press refused there
  // asks Stripe nothing and is refused in turn as W40's M1 refused it (W36 review S1: a press made while another's
  // transaction holds the row waits for it and is decided on what it wrote). Nothing is written, and the lock goes
  // before Stripe is asked. M1 runs the checks again under its lock, then checks the row against what Stripe showed
  // (`endOf`). W92fg2 (F-2): the read answers its own database failures (`readBeforeM1`).
  const before = await readBeforeM1(db, options, async (tx) => checkCancel(tx, checkFound('cancel', await lockAndRead(tx, membershipId), options.actor)))
  const seen = await stripeSeenFor(before, options.stripe, options.startedAt)
  const recorded = await inM1(db, options, async (tx) => {
    const facts = await checkCancel(tx, checkFound('cancel', await lockAndRead(tx, membershipId), options.actor))
    const end = endOf(facts, seen)
    // W92g (R7): the website's figures, checked under the lock before anything is written.
    options.confirmCancel?.(facts, end)
    const done = await record(tx, 'cancel', facts, end, options)
    await options.written?.(tx, facts, end)
    return done
  })
  if (!recorded.end) throw new Error(`Membership ${membershipId}'s cancellation was recorded with no end date.`)
  const sent = await sendToStripe(db, 'cancel', recorded, options)
  return { membership: recorded.membership, endDate: recorded.end.endDate, ...sent }
}

/**
 * setMembershipCancellation, cancel: false. Only while the cancellation is still to come: one whose last day has
 * passed is no longer pending (FB5: the old route cleared the date of a membership that had ended, which read as
 * running again, with credits, for no payment).
 */
export async function undoMembershipCancel(db: Db, membershipId: string, options: CancelOptions): Promise<MembershipCancelOutput> {
  checkPermission('undo_cancel', options)
  const recorded = await inM1(db, options, async (tx) => {
    const facts = await checkUndo(tx, checkFound('undo_cancel', await lockAndRead(tx, membershipId), options.actor))
    const done = await record(tx, 'undo_cancel', facts, null, options)
    await options.written?.(tx, facts, null)
    return done
  })
  const sent = await sendToStripe(db, 'undo_cancel', recorded, options)
  // The old undo answered the row alone; `left` is new.
  return { membership: recorded.membership, ...(sent.left ? { left: sent.left } : {}) }
}
