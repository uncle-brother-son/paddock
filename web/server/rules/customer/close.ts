// Brief W92o (the W92 account plan's W92o; Q-A7, G12, L-A8, L-A12, R5; WQ242, WQ243): Close my account, as the customer
// routes call it. Never a deleted row: bookings, memberships and passes go with a deleted customer, and orders, payments
// and signed waivers have to be kept, so the record is closed, and its name taken away later (closed-accounts.ts).
//
// The quote and the press run one rule (`closeFactsOf`; Q18, as R7's membership cancel): what has to be sorted out first
// (close-blockers.ts), and what closing would do: each running membership cancelled at the end of its term by W40's own
// checks and end (memberships/cancel.ts), the payments still to take, and the pass sessions lost.
//
// The press, in order:
//   1. the code (close-code.ts): a wrong guess is counted and committed whatever happens next;
//   2. Stripe read once for each membership it would cancel, never under a lock;
//   3. one transaction, the customer's row locked FOR UPDATE first (so a booking, an order or a payment of theirs either
//      committed before it and is read below, or waits, and then finds the account closed: the website's is refused
//      (orders/website-order.ts), and one staff make goes on the closed record), then their memberships in id order:
//      the sign-in still this customer's; everything to sort out first read again, and any of it refuses (R5); what the
//      customer confirmed still what closing does, else refused with it as it now stands; each membership cancelled
//      (W40's date, its Stripe step left, its audit row); the code used; the record closed: the login unlinked, so every
//      customer route answers "not linked" at once, the email moved aside, so its owner can open a new account with it
//      straight away (L-A8), and the phone, date of birth, address and consents taken off; the saved card too, unless a
//      membership payment is still to be taken with it; an audit row; "your account is closed" queued to the old address;
//   4. after the commit, none of it able to fail the press: the login removed (WQ242), and each membership's end sent to
//      Stripe.
// A membership Stripe then refuses to end is never put back, unlike a cancel of its own (W40): its owner has gone and
// could not try again. The step stays left: reconcile sends it again, and a second refusal is listed for staff.
import 'server-only'
import type { AccountCloseConfirmed, AccountCloseInput, AccountCloseMembership, AccountCloseOutput, AccountCloseQuote, CustomerContext } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { accountRefusal } from '@/server/rules/account/refusal'
import { queueAccountClosedEmail } from '@/server/rules/email/close-emails'
import { endOf, recordCancelInClose, renewalsLeft, stripeSeenFor, type CancelEnd, type CancellableFacts, type MembershipFacts, type StripeSeen } from '@/server/rules/memberships/cancel'
import { MEMBERSHIP_CANCEL_NEW_WORDS } from '@/server/rules/memberships/failure-messages'
import { recordStepDone, trySendStep, type LeftStep } from '@/server/rules/memberships/left'
import { dayAfter } from '@/server/rules/memberships/renewal-moments'
import type { StripeClient } from '@/server/stripe/client'
import { stripeTiming } from '@/server/stripe/deadline'
import { listCustomerPasses } from './account-money'
import { blockedQuote, membershipBlocker, readCloseStanding, reasonOf, refusedByBlockers, type RunningMembership } from './close-blockers'
import { checkCloseCode, spendCloseCode } from './close-code'
import { beforeWriting, inCloseTransaction, notLinked } from './close-press'
import { ACCOUNT_CLOSE_WORDS as WORDS, closeRefusal } from './close-words'
import { DETAILS_OFF_SQL, removeClosedLogin, SAVED_CARD_OFF_SQL } from './closed-accounts'
import { EMAIL_CHANGE_CLEARED_ACTION } from './email-change'
import { stuckEmailOpen } from './email-stuck'
import { figuresOf, minimumTermOf } from './membership-cancel'

/** The account was closed. Its details: the memberships and when each ends, the passes, and the day the name is kept until; never an address. */
export const ACCOUNT_CLOSED_ACTION = 'customer.account_closed'

/** What the rule needs to read Stripe: the client, made only when it is needed, and the request's start (its deadline). */
export interface CloseReading {
  stripe: () => StripeClient
  startedAt: number
}

export interface ClosePress extends CloseReading {
  /** The signed-in customer (the token's). */
  customer: CustomerContext
  requestId: string
}

/** One membership's cancel, ready for the close to write: the facts it was worked out from, and the end. */
interface Cancel {
  facts: CancellableFacts
  end: CancelEnd
}

/** The end and the payments left of a membership set to end already: closing changes nothing about it. */
function endingAlready(facts: MembershipFacts): Pick<AccountCloseMembership, 'endsOn' | 'paymentsLeft'> {
  if (facts.cancel_effective_date === null) throw new Error(`Membership ${facts.id} is not set to end.`)
  const endsOn = dayAfter(facts.cancel_effective_date)
  const { price, next_renewal_date: next } = facts
  if (next === null || price === null) return { endsOn, paymentsLeft: [] }
  const days = renewalsLeft({ startDate: facts.start_date, nextRenewalDate: next, billingFrequency: facts.billing_frequency }, { endDate: endsOn })
  return { endsOn, paymentsLeft: days.map((on) => ({ on, amount: price })) }
}

/**
 * What closing this account means now: the page's quote, and the cancels a close would write. `seenOf`: what Stripe shows
 * of a membership's subscription (the read asks Stripe; the close's transaction, what was read before it). With anything
 * to sort out first, only that is said, and Stripe is never asked.
 */
async function closeFactsOf(q: Queryable, customer: { customerId: string; email: string }, seenOf: (facts: CancellableFacts) => Promise<StripeSeen | null>): Promise<{ quote: AccountCloseQuote; cancels: Cancel[] }> {
  const { blockers, running } = await readCloseStanding(q, customer.customerId)
  if (blockers.length > 0) return { quote: blockedQuote(customer.email, blockers), cancels: [] }

  const cancels: Cancel[] = []
  const memberships: AccountCloseMembership[] = []
  const stated = (one: RunningMembership, how: Pick<AccountCloseMembership, 'endsOn' | 'paymentsLeft'>): AccountCloseMembership => ({
    membershipId: one.facts.id,
    name: one.name,
    cancels: one.cancels,
    inMinimumTerm: minimumTermOf(one.facts)?.complete === false,
    ...how,
  })
  for (const one of running) {
    if (!one.cancels) {
      memberships.push(stated(one, endingAlready(one.facts)))
      continue
    }
    try {
      const end = endOf(one.facts, await seenOf(one.facts))
      memberships.push(stated(one, figuresOf(one.facts, end)))
      cancels.push({ facts: one.facts, end })
    } catch (err) {
      // W40's own: Stripe not read, without it, or with other dates than the membership's.
      if (!(err instanceof ApiError)) throw err
      blockers.push(membershipBlocker(one.facts.id, one.name, reasonOf(err)))
    }
  }
  if (blockers.length > 0) return { quote: blockedQuote(customer.email, blockers), cancels: [] }

  const passes = (await listCustomerPasses(q, customer.customerId)).passes.filter((pass) => pass.state === 'active').map(({ passId, name, sessionsLeft }) => ({ passId, name, sessionsLeft }))
  // YYYY-MM-DD sorts in date order.
  const lastPayment = memberships.flatMap((m) => m.paymentsLeft.map((payment) => payment.on)).sort().at(-1) ?? null
  return { quote: { email: customer.email, canClose: true, blockers: [], memberships, passes, detailsKeptUntil: lastPayment }, cancels }
}

/** GET /api/v1/customer/close. Nothing is written. */
export async function quoteAccountClose(db: Db, customer: CustomerContext, reading: CloseReading): Promise<AccountCloseQuote> {
  const { quote } = await closeFactsOf(db, { customerId: customer.customerId, email: customer.email.trim() }, (facts) => stripeSeenFor(facts, reading.stripe, reading.startedAt))
  return quote
}

/** Whether what the customer ticked is what closing does now: the same memberships, ends and payments, and the same passes. */
function confirmedAsNow(now: AccountCloseQuote, confirmed: AccountCloseConfirmed): boolean {
  const memberships = now.memberships.map(({ membershipId, endsOn, paymentsLeft }) => ({ membershipId, endsOn, paymentsLeft: paymentsLeft.map(({ on, amount }) => ({ on, amount })) }))
  const passes = now.passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft }))
  const asSent = (of: AccountCloseConfirmed) =>
    JSON.stringify([
      of.memberships.map((m) => [m.membershipId, m.endsOn, m.paymentsLeft.map((payment) => [payment.on, payment.amount])]),
      of.passes.map((pass) => [pass.passId, pass.sessionsLeft]),
    ])
  return asSent({ memberships, passes }) === asSent(confirmed)
}

/**
 * Refuses when anything has to be sorted out first, or what was confirmed is no longer what closing does. `passing`: the
 * membership reasons that are over a moment later, with nothing else in the way: the press is refused `try_again`, and the
 * next one reads them afresh.
 */
function refuseUnlessAsConfirmed(quote: AccountCloseQuote, confirmed: AccountCloseConfirmed, passing: readonly string[]): void {
  if (!quote.canClose) {
    const reasons = quote.blockers.map((b) => (b.kind === 'membership' ? b.reason : b.kind))
    if (reasons.every((reason) => passing.includes(reason))) throw closeRefusal('CONFLICT', 'try_again', WORDS.tryAgain, { logDetail: `${reasons.join(', ')}: no membership was cancelled, and nothing was written.` })
    throw refusedByBlockers(quote.email, quote.blockers)
  }
  if (!confirmedAsNow(quote, confirmed)) throw closeRefusal('CONFLICT', 'figures_changed', WORDS.figuresChanged, { quote })
}

const LOCK_SQL = 'SELECT btrim(email) AS email, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR UPDATE'
/** Every membership of theirs, with a subscription or none, in id order, after the customer (LOCK_ORDER). */
const LOCK_MEMBERSHIPS_SQL = 'SELECT id FROM customer_memberships WHERE customer_id = $1::uuid ORDER BY id FOR NO KEY UPDATE'

/**
 * The record closed (migration 047's columns). The name stays until the last membership payment has been taken, with the
 * address in `closed_email` for its receipt; `email` gets one nothing can ever be sent to, so the real one is free.
 */
const closeSql = (withTheCard: boolean): string => `
UPDATE customers
   SET closed_at = now(), closed_email = btrim(email), closed_auth_user_id = auth_user_id, auth_user_id = NULL,
       email = 'closed-' || id::text || '@closed.invalid',
       ${DETAILS_OFF_SQL}${withTheCard ? `,\n       ${SAVED_CARD_OFF_SQL}` : ''}
 WHERE id = $1::uuid`
const CLOSE_SQL = closeSql(true)
/** A membership payment is still to be taken with the saved card. */
const CLOSE_KEEPING_CARD_SQL = closeSql(false)

/** What the transaction left to do once it has committed. */
interface Closed {
  steps: LeftStep[]
  emails: string[]
}

async function writeClose(tx: Tx, codeId: string, confirmed: AccountCloseConfirmed, seen: ReadonlyMap<string, StripeSeen | null>, press: ClosePress): Promise<Closed> {
  const { customerId, authUserId } = press.customer
  const [row] = await tx.query<{ email: string; auth_user_id: string | null }>(LOCK_SQL, [customerId])
  if (!row || row.auth_user_id !== authUserId) throw notLinked()
  await tx.query(LOCK_MEMBERSHIPS_SQL, [customerId])

  // Read after the locks, each in a statement of its own. Stripe isn't asked again: a membership that came since it was
  // (bought at the desk) wasn't read, and one that renewed since has other dates now. Both are over by the next press.
  const { quote, cancels } = await closeFactsOf(tx, { customerId, email: row.email }, async (facts) => {
    const shown = seen.get(facts.id)
    if (shown === undefined) throw accountRefusal('CONFLICT', 'cancel', 'stripe_unread', MEMBERSHIP_CANCEL_NEW_WORDS.stripeUnread)
    return shown
  })
  refuseUnlessAsConfirmed(quote, confirmed, ['stripe_unread', 'stripe_dates_differ'])
  await spendCloseCode(tx, codeId)

  const steps: LeftStep[] = []
  for (const { facts, end } of cancels) {
    const step = await recordCancelInClose(tx, facts, end, { actor: { channel: 'customer', id: customerId }, requestId: press.requestId })
    if (step) steps.push(step)
  }
  await tx.query(quote.detailsKeptUntil === null ? CLOSE_SQL : CLOSE_KEEPING_CARD_SQL, [customerId])

  const entry = (action: string, details: Record<string, unknown>) => ({
    actorType: 'customer' as const,
    actorId: customerId,
    action,
    entityType: 'customer',
    entityId: customerId,
    requestId: press.requestId,
    details: { channel: 'customer', ...details },
  })
  await audit.record(
    tx,
    entry(ACCOUNT_CLOSED_ACTION, {
      how: 'account',
      memberships: quote.memberships.map((m) => ({ membershipId: m.membershipId, cancelled: m.cancels, endsOn: m.endsOn, paymentsLeft: m.paymentsLeft.length })),
      passes: quote.passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft })),
      detailsKeptUntil: quote.detailsKeptUntil,
    })
  )
  // A line staff are shown for a sign-in that moved on from the record (email-stuck.ts): there is no sign-in to put right now.
  if (await stuckEmailOpen(tx, customerId)) await audit.record(tx, entry(EMAIL_CHANGE_CLEARED_ACTION, { how: 'account_closed' }))
  return { steps, emails: await queueAccountClosedEmail(tx, customerId, row.email, { memberships: quote.memberships, passes: quote.passes, detailsKeptUntil: quote.detailsKeptUntil }) }
}

/**
 * After the commit: the login removed, and each membership's end sent to Stripe. Never throws: the account is closed, and
 * whatever fails here is done by the 5-minute schedule (a login still to remove, closed-accounts.ts; a step still left,
 * reconcile), so the customer is never told their account isn't closed when it is.
 */
async function afterClose(db: Db, steps: readonly LeftStep[], press: ClosePress): Promise<void> {
  const quietly = (work: () => Promise<unknown>) => work().catch(() => undefined)
  await quietly(() => removeClosedLogin(db, press.customer.customerId))
  for (const step of steps) {
    await quietly(async () => {
      const answer = await trySendStep(press.stripe(), step, stripeTiming(press.startedAt))
      if (answer.kind === 'done') await recordStepDone(db, step, { actor: { type: 'customer', id: press.customer.customerId }, requestId: press.requestId }, answer.detail)
    })
  }
}

/** POST /api/v1/customer/close. Answers the emails' keys too, for the route to send now. */
export async function closeAccount(db: Db, input: AccountCloseInput, press: ClosePress): Promise<{ answer: AccountCloseOutput; emails: string[] }> {
  const { customer } = press
  const codeId = await beforeWriting(() => checkCloseCode(db, customer.customerId, input.code))
  // Stripe read once, before any lock, and what it showed kept for the same sum under the lock.
  const seen = new Map<string, StripeSeen | null>()
  const { quote } = await beforeWriting(() =>
    closeFactsOf(db, { customerId: customer.customerId, email: customer.email.trim() }, async (facts) => {
      const shown = await stripeSeenFor(facts, press.stripe, press.startedAt)
      seen.set(facts.id, shown)
      return shown
    })
  )
  refuseUnlessAsConfirmed(quote, input.confirmed, ['stripe_unread'])
  const { steps, emails } = await inCloseTransaction(db, (tx) => writeClose(tx, codeId, input.confirmed, seen, press))
  await afterClose(db, steps, press)
  return { answer: { closed: true }, emails }
}
