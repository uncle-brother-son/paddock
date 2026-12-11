// Brief W92g (the W92 plan's 5.2 "W92g"; R8; L-A2): what the website says when Cancel membership or Keep my membership
// (or the cancel's quote) is refused, and when Stripe's answer isn't clear: W40's refusals (memberships/cancel.ts) in the
// customer's words, never staff's (no Stripe, no "Tell a manager", no Orders page). Drafts for Wayne (WQ139: none of
// these is drawn), with the site's apostrophes (’). The lead's drafts are marked.
import 'server-only'
import type { CustomerMembershipRefusalReason } from '@/contracts'

export const CUSTOMER_MEMBERSHIP_WORDS = {
  /** `customer_memberships` or `membership_changes` off (L-A2): W92e's sentence, with the site's apostrophe. */
  switchedOff: 'Sorry, we can’t make this change online right now. Please try again later.',
  /** Not theirs, not there, or held by an unpaid checkout (WQ103): the same words for all three. */
  notFound: 'We couldn’t find that membership.',
  /** W40's `not_active`: not running (a payment overdue, or ended). The page offers Cancel only on an active card. */
  notActive: 'We can’t change your membership online right now. Please get in touch and we’ll help.',
  alreadyCancelling: 'Your membership is already set to end.',
  paymentDateChanging: 'Your payment date is being changed just now. Please try again in a few minutes.',
  /** W40's `no_renewal_date` (live has none). */
  noRenewalDate: 'We can’t cancel your membership online. Please get in touch and we’ll help.',
  /** W40a's `renewal_due_today`: the renewal is due today (or overdue) and hasn't been paid yet. */
  renewalDueToday: 'Your membership renews today. Please try again once today’s payment has gone through.',
  /** W40's `still_sending`: the last change is inside its 15 minutes. */
  stillSending: 'We’re still confirming your last change with our payment provider. Please try again in 15 minutes.',
  /** W40's `not_cancelling`. */
  notCancelling: 'Your membership isn’t set to end, so there’s nothing to keep.',
  /** R7: the day or the payments differ from what the customer confirmed. Shown over the new figures. */
  figuresChanged: 'Your membership’s details have changed since you opened this. Please check them and confirm again.',
  /** Stripe refused the change, which is put back (W40). */
  stripeRefusedCancel: 'We couldn’t cancel your membership just now, so nothing has changed. Please try again, or get in touch and we’ll help.',
  stripeRefusedKeep: 'We couldn’t keep your membership just now, so it’s still set to end. Please try again, or get in touch and we’ll help.',
  /**
   * W92fg-fixes (the W92fg review's S1; the brief's words): the database rolled the press back (a lock or statement
   * timeout, a write it refused), so nothing changed and the next press is a new one.
   */
  tryAgain: 'Nothing has changed. Please try again.',
  /** The lead's draft: Stripe's answer wasn't clear; the change is made here and the automatic check finishes it. WQ214: the first sentence only. */
  confirming: 'We’re confirming this with our payment provider.',
  /** A reason with no words of its own (none is expected). */
  fallback: 'We couldn’t change your membership online. Please get in touch and we’ll help.',
  /** W92fg-s3, the quote's: Stripe couldn't be read for the membership's renewal dates just now. */
  stripeUnread: 'We couldn’t check your membership just now. Please try again in a few minutes.',
  /** W92fg-s3, the quote's: the membership's next payment date and Stripe's differ (a renewal landing, say). */
  stripeDatesDiffer: 'We can’t cancel your membership online just now. Please try again later, or get in touch and we’ll help.',
  /** W94a (WQ255): a receipt that isn't theirs, isn't there, or isn't a payment: the same words for all. */
  receiptNotFound: 'We couldn’t find that receipt.',
  /** W94a (WQ255): Stripe, which holds the payments, couldn't be read just now. */
  paymentsUnread: 'We couldn’t load your membership payments just now. Please try again in a few minutes.',
} as const

/** The customer's words for each refusal of a press (`cancel`, or `undo_cancel`: Keep my membership), by W40's reason. */
const REFUSAL_WORDS: Readonly<Record<Exclude<CustomerMembershipRefusalReason, 'switched_off'>, (action: 'cancel' | 'undo_cancel') => string>> = {
  membership_not_found: () => CUSTOMER_MEMBERSHIP_WORDS.notFound,
  not_active: () => CUSTOMER_MEMBERSHIP_WORDS.notActive,
  already_cancelling: () => CUSTOMER_MEMBERSHIP_WORDS.alreadyCancelling,
  payment_date_changing: () => CUSTOMER_MEMBERSHIP_WORDS.paymentDateChanging,
  no_renewal_date: () => CUSTOMER_MEMBERSHIP_WORDS.noRenewalDate,
  renewal_due_today: () => CUSTOMER_MEMBERSHIP_WORDS.renewalDueToday,
  still_sending: () => CUSTOMER_MEMBERSHIP_WORDS.stillSending,
  not_cancelling: () => CUSTOMER_MEMBERSHIP_WORDS.notCancelling,
  figures_changed: () => CUSTOMER_MEMBERSHIP_WORDS.figuresChanged,
  stripe_refused: (action) => (action === 'cancel' ? CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedCancel : CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedKeep),
  try_again: () => CUSTOMER_MEMBERSHIP_WORDS.tryAgain,
}

/**
 * W92fg-s3: the quote's own reasons (its `blocked`, never a press's refusal: the press answers the first `try_again` and
 * the second `figures_changed`), so the press's list in the contract is unchanged.
 */
const QUOTE_ONLY_WORDS: Readonly<Record<string, string>> = {
  stripe_unread: CUSTOMER_MEMBERSHIP_WORDS.stripeUnread,
  stripe_dates_differ: CUSTOMER_MEMBERSHIP_WORDS.stripeDatesDiffer,
}

/** The customer's words for a W40 refusal of this press; a reason with none of its own (staff's `permission_denied`) falls back. */
export function membershipRefusalWords(reason: string, action: 'cancel' | 'undo_cancel'): string {
  const words = Object.hasOwn(REFUSAL_WORDS, reason) ? REFUSAL_WORDS[reason as keyof typeof REFUSAL_WORDS] : null
  if (words) return words(action)
  return Object.hasOwn(QUOTE_ONLY_WORDS, reason) ? (QUOTE_ONLY_WORDS[reason] ?? CUSTOMER_MEMBERSHIP_WORDS.fallback) : CUSTOMER_MEMBERSHIP_WORDS.fallback
}
