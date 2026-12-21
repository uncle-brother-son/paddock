import {
  customerMembershipCancelQuoteSchema,
  type CustomerMembershipCancelFigures,
  type CustomerMembershipCancelOutput,
  type CustomerMembershipCancelQuote,
  type CustomerMembershipKeepOutput,
  type CustomerMembershipPaymentLeft,
} from '@/contracts/customer-account'
import { dayMonthLine, yearDayLine } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { listed, someMoney } from './bookings'
import { ACCOUNT_MEMBERSHIP_CANCEL_COPY as WORDS } from './words'
import type { AccountWrite, AccountWrites } from './writes'

// W92g: cancelling and keeping a membership online, as the account's Membership page and Dashboard offer them. Cancel
// membership, on an active card, opens the Cancel membership popup (Figma 02 Designs - Stage 1: 1170:12340, on a phone
// 1177:20580; drawn for no more payments; G20, the payments still to make inside the minimum term, in the lead's draft
// words); Keep my membership, on a cancelling card and on the Dashboard's Membership ending, is sent at once (no popup is
// drawn for it); each with its toast. Words only: the day it ends and the payments are the Worker's quote (W40's rule,
// server/rules/customer/membership-cancel.ts), written the site's one way (`pounds`, the date lines), and sent back as
// they came with the cancel (R7). Nothing is worked out here but which words to use.

/** A line of the popup's summary (DetailRow, Show status off): "Membership ends | 12 November 2026". */
export type MembershipCancelRow = { key: string; label: string; value: string }

/**
 * What the popup shows of the quote:
 * - `blocked`: why it can't be cancelled now, in the Worker's words;
 * - `cancellable`: the question ("Your membership will end on …"), the summary, the note, and the day and payments the
 *   cancel sends back as they came (`confirmed`, R7: if they are no longer what the cancel would do, it is refused).
 */
export type MembershipQuoteView =
  | { kind: 'blocked'; words: string }
  | { kind: 'cancellable'; confirmed: CustomerMembershipCancelFigures; question: string; rows: MembershipCancelRow[]; note: string }

/**
 * Not drawn: a quote that can't be cancelled and gives no words (the Worker always gives some): the Worker's own
 * fallback's words (server/rules/customer/membership-words.ts).
 */
const CANNOT_CHANGE = 'We couldn’t change your membership online. Please get in touch and we’ll help.'

/** The payments' one amount, when they are all the same (the Worker gives the plan's price for each); null when not. */
function oneAmount(payments: readonly CustomerMembershipPaymentLeft[]): string | null {
  const [first] = payments
  return first && payments.every((payment) => payment.amount === first.amount) ? first.amount : null
}

/**
 * W143: the payments that take some money. A £0 one (a staff plan's) is no payment to make, so the words leave it out;
 * `confirmed` still sends the Worker's list back as it came (R7).
 */
const paymentsToMake = (quote: CustomerMembershipCancelQuote): readonly CustomerMembershipPaymentLeft[] => quote.paymentsLeft.filter((payment) => someMoney(payment.amount))

/** W143: payments are left inside the minimum term, but none takes any money. */
const onlyFreePayments = (quote: CustomerMembershipCancelQuote): boolean => quote.paymentsLeft.length > 0 && paymentsToMake(quote).length === 0

/**
 * The question: drawn, "Your membership will end on 12 November 2026, at the end of your current month." (no more
 * payments); not drawn, a yearly membership's; G20 (the lead's draft), "Your membership will end on 25 December 2026. You
 * have 1 more payment of £40 to make, on 25 November 2026."
 */
function questionOf(quote: CustomerMembershipCancelQuote, endsOn: string): string {
  const day = yearDayLine(endsOn)
  const payments = paymentsToMake(quote)
  if (onlyFreePayments(quote)) return WORDS.endsWithNoMorePayments(day)
  if (payments.length === 0) return quote.billing === 'yearly' ? WORDS.endsThisYear(day) : WORDS.endsThisMonth(day)
  const amount = oneAmount(payments)
  if (amount !== null) return WORDS.endsAfterPayments(day, payments.length, pounds(amount), listed(payments.map((payment) => yearDayLine(payment.on))))
  return WORDS.endsAfterPaymentsEach(day, payments.length, listed(payments.map((payment) => WORDS.paymentOn(pounds(payment.amount), yearDayLine(payment.on)))))
}

/** Payments left: "None" as drawn; not drawn, "1 payment of £40", "2 payments of £40". */
function paymentsLeftWords(payments: readonly CustomerMembershipPaymentLeft[]): string {
  if (payments.length === 0) return WORDS.none
  const amount = oneAmount(payments)
  return amount !== null ? WORDS.paymentsOf(payments.length, pounds(amount)) : WORDS.payments(payments.length)
}

/**
 * The note, as drawn: "Your 2-month minimum term is complete, so there are no more payments. Bookings from 12 November
 * will need paying for or cancelling. You can change your mind any time before then." Not drawn: inside the minimum term
 * (G20), why the payments are still due; a yearly membership, "There are no more payments." W96: nothing of changing their
 * mind when it ends today (a member from Wix past their payment day: W111), and that a change of plan still to come goes too.
 */
function noteOf(quote: CustomerMembershipCancelQuote, endsOn: string): string {
  const term = quote.minimumTerm
  const count = paymentsToMake(quote).length
  // W143: with only £0 payments left the question has said there are none to make: nothing of the term here.
  const first = onlyFreePayments(quote) ? null : count > 0 ? (term ? WORDS.termNotComplete(term.months, count) : null) : term?.complete ? WORDS.termComplete(term.months) : WORDS.noMorePayments
  return [...(first ? [first] : []), ...(quote.dropsPlanChange ? [WORDS.planChangeDropped] : []), WORDS.bookingsFrom(dayMonthLine(endsOn)), ...(quote.endsToday ? [] : [WORDS.changeYourMind])].join(' ')
}

export function membershipQuoteView(quote: CustomerMembershipCancelQuote): MembershipQuoteView {
  if (!quote.canCancel || quote.endsOn === null) return { kind: 'blocked', words: quote.blocked?.message ?? CANNOT_CHANGE }
  const endsOn = quote.endsOn
  return {
    kind: 'cancellable',
    confirmed: { endsOn, paymentsLeft: quote.paymentsLeft },
    question: questionOf(quote, endsOn),
    rows: [
      { key: 'ends', label: WORDS.membershipEnds, value: yearDayLine(endsOn) },
      { key: 'payments', label: WORDS.paymentsLeft, value: paymentsLeftWords(paymentsToMake(quote)) },
      { key: 'credits', label: WORDS.credits, value: WORDS.usableUntilEnd },
    ],
    note: noteOf(quote, endsOn),
  }
}

/** The popup's two calls: the quote (a read, no key) and the cancel (its press key, the day and payments shown). */
export type MembershipCancelCalls = {
  quote: (login: string) => Promise<AccountWrite<MembershipQuoteView>>
  cancel: (login: string, key: string, confirmed: CustomerMembershipCancelFigures) => Promise<AccountWrite<CustomerMembershipCancelOutput>>
}

/** The calls for a membership's cancel, by the page's presses (`writes`: a story gives its own). */
export function membershipCancelCallsOf(writes: AccountWrites, membershipId: string): MembershipCancelCalls {
  return {
    quote: async (login) => {
      const read = await writes.membershipCancelQuote(login, membershipId)
      return read.kind === 'done' ? { kind: 'done', answer: membershipQuoteView(read.answer) } : read
    },
    cancel: (login, key, confirmed) => writes.membershipCancel(login, key, membershipId, confirmed),
  }
}

/** The reason a cancel is refused because the day or the payments have changed since the quote (R7): the popup asks again. */
export const MEMBERSHIP_FIGURES_CHANGED = 'figures_changed'

/**
 * W92fg-fixes (the W92g report's noticed 10): the quote a cancel refused for changed figures gives (`details.quote`, read
 * again under the Worker's lock), as the popup shows a quote; null when it gave none or one its contract doesn't take
 * (the popup then asks again).
 */
export function changedQuoteOf(result: AccountWrite<unknown>): MembershipQuoteView | null {
  if (result.kind !== 'refused' || result.reason !== MEMBERSHIP_FIGURES_CHANGED || result.quote === undefined) return null
  const quote = customerMembershipCancelQuoteSchema.safeParse(result.quote)
  return quote.success ? membershipQuoteView(quote.data) : null
}

/**
 * W92fg-fixes (the W92fg review's S1): the cancel was rolled back by the database, nothing changed. The popup keeps the
 * figures and Cancel membership, with the Worker's words; the press's key is let go, so pressing again is a new press.
 */
export const MEMBERSHIP_TRY_AGAIN = 'try_again'

/** The Keep press's name (one per membership: its key is never another membership's). */
export const keepPressOf = (membershipId: string): string => `keep:${membershipId}`

/** Stripe's answer wasn't clear: the change is made, and the Worker's words say it is being confirmed. */
const withConfirming = (toast: string, confirming: { message: string } | null): string => (confirming ? WORDS.withConfirming(toast, confirming.message) : toast)

/** Not drawn: "Membership cancelled. It ends on 12 November 2026" (and the Worker's words when Stripe's answer wasn't clear). */
export const membershipCancelledToast = (done: CustomerMembershipCancelOutput): string => withConfirming(WORDS.cancelled(yearDayLine(done.endsOn)), done.confirming)

/** Not drawn: "Membership kept" (and the Worker's words when Stripe's answer wasn't clear). */
export const membershipKeptToast = (done: CustomerMembershipKeepOutput): string => withConfirming(WORDS.kept, done.confirming)
