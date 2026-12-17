// Brief W96: what the website says when a member's own change of plan (or its undo, or the quote) is refused, or has no clear end
// yet: the rule's refusals (memberships/plan-change.ts) in the customer's words, never staff's (no Stripe, no "Tell a manager",
// no Orders page, no ids). Drafts for Wayne (none is drawn), with the site's apostrophes (’).
import 'server-only'
import type { ApiErrorCode, PlanChangeRefusal } from '@/contracts'
import { ApiError } from '@/server/http/errors'
import { CUSTOMER_MEMBERSHIP_WORDS } from './membership-words'

const GET_IN_TOUCH = 'We can’t change your plan online just now, so nothing has changed. Please try again later, or get in touch and we’ll help.'

export const CUSTOMER_PLAN_CHANGE_WORDS = {
  /** `customer_memberships` or `member_plan_changes` off. */
  switchedOff: CUSTOMER_MEMBERSHIP_WORDS.switchedOff,
  /** Past the limit on these presses from one address (the route's gate, before anything is read). */
  tooManyTries: 'Too many tries. Please wait a minute and try again.',
  /** The change is made here and not yet everywhere: the automatic check finishes it. */
  confirming: CUSTOMER_MEMBERSHIP_WORDS.confirming,
  getInTouch: GET_IN_TOUCH,
} as const

/** By the rule's own reason. One with none here (`permission_denied`, a subscription that can't be read as ours) is `getInTouch`. */
const BY_REASON: Readonly<Record<string, string>> = {
  membership_not_found: CUSTOMER_MEMBERSHIP_WORDS.notFound,
  not_active: 'This membership isn’t running, so its plan can’t be changed.',
  payment_failing: 'Your last payment hasn’t gone through. You can change your plan once it’s paid.',
  cancel_scheduled: 'Your membership is set to end. Choose Keep my membership first, then you can change your plan.',
  payment_date_changing: CUSTOMER_MEMBERSHIP_WORDS.paymentDateChanging,
  plan_changing: 'We’re still confirming your last change of plan. Please check again in 15 minutes before you try another.',
  card_being_set_up: 'We’re still setting up your card. Please try again in a few minutes.',
  renewal_due_today: CUSTOMER_MEMBERSHIP_WORDS.renewalDueToday,
  still_sending: CUSTOMER_MEMBERSHIP_WORDS.stillSending,
  same_plan: 'This is the plan you have now.',
  already_scheduled: 'You’ve already chosen this change.',
  yearly_to_monthly: 'A yearly membership can’t be changed to monthly.',
  plan_unavailable: 'This plan isn’t available just now. Please choose another.',
  no_saved_card: 'Add a card first. We’ll take the difference from it.',
  order_still_processing: 'We’re still taking another payment of yours. Please try again in a few minutes.',
  stripe_unread: 'We couldn’t reach our payment provider, so nothing has changed. Please try again in a few minutes.',
  figures_changed: 'The figures have changed since you opened this. Please check them and confirm again.',
  nothing_scheduled: 'This change isn’t booked in any more. Please refresh the page.',
  try_again: CUSTOMER_MEMBERSHIP_WORDS.tryAgain,
  not_sent: CUSTOMER_MEMBERSHIP_WORDS.tryAgain,
  payment_failed: 'Your card was declined. Nothing has been taken and your plan hasn’t changed. Please try again, or use another card.',
  payment_needs_authentication: 'Your bank wants you to approve this payment, which we can’t do from here. Nothing has been taken and your plan hasn’t changed. Please call us and we’ll help.',
  refunded: 'Your membership changed while we were taking the payment, so your plan hasn’t changed. We’ve refunded the payment in full.',
  ended_elsewhere: 'This change has already ended. Please refresh the page.',
}

/** The payment may have been taken, or is on its way back: the automatic check settles it, whatever the rule's reason for holding it. */
const HELD = 'We’re still confirming this payment. Please don’t try again: we’ll either finish the change or refund you.'

export const planChangeRefusalWords = (reason: string): string => (Object.hasOwn(BY_REASON, reason) ? (BY_REASON[reason] ?? GET_IN_TOUCH) : GET_IN_TOUCH)

/** A refusal in the website's words. `logDetail` (the rule's words, Stripe's, an id) goes to the Worker's log, never the answer. */
export function customerPlanChangeRefusal(code: ApiErrorCode, reason: string, extras: Omit<PlanChangeRefusal, 'reason' | 'message'> & { message?: string; logDetail?: string } = {}): ApiError {
  const { message: own, logDetail, ...rest } = extras
  const message = own ?? (rest.held ? HELD : planChangeRefusalWords(reason))
  const details: PlanChangeRefusal = { reason, message, ...rest }
  return new ApiError(code, message, { details, ...(logDetail !== undefined ? { logDetail } : {}) })
}
