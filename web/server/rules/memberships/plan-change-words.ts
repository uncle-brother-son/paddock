// Brief W96: every word staff see about a member's change of plan. The customer's own are in customer/plan-change-words.ts;
// the screens put the figures of the quote into their own sentences. Drafts for Wayne.
import 'server-only'
import { CARD_FLOW_PAID_NOT_FINISHED_MESSAGE, CHANGE_PAYMENT_UNCONFIRMED_MESSAGE } from '@/server/rules/bookings/failure-messages'
import { ORDER_STILL_PROCESSING_MESSAGE } from '@/server/rules/orders/failure-messages'

/** Why a plan can't be changed, by reason. Nothing has been changed or charged by any of them. */
export const PLAN_CHANGE_REFUSALS = {
  membership_not_found: 'Membership not found.',
  permission_denied: 'Needs the Issue refunds permission to change a plan.',
  held_unpaid: "This membership's order hasn't been paid yet, so its plan can't be changed. Find the order on the Orders page.",
  not_active: "This membership isn't active.",
  payment_failing: "A payment is failing on this membership. Its plan can be changed once it's paid.",
  cancel_scheduled: 'This membership is set to end. Undo the cancellation first, then change the plan.',
  payment_date_changing: "A payment date change is in progress for this membership. Try again once it's finished.",
  plan_changing: "A change of plan is already being paid for on this membership. Don't press again: it's finished automatically.",
  card_being_set_up: "This member's card is being set up now. Try again in a few minutes.",
  no_renewal_date: "This membership has no next payment date, so a change can't be worked out. Tell a manager.",
  renewal_due_today: "Today's payment for this membership hasn't gone through yet, so its plan can't be changed until it has. Try again after the payment.",
  no_subscription: 'This membership has no Stripe subscription, so its plan can’t be changed. Tell a manager.',
  still_sending: 'The last change to this membership is still being sent to Stripe. Try again in 15 minutes.',
  same_plan: 'This is the plan they have now.',
  already_scheduled: 'This change is already scheduled.',
  yearly_to_monthly: "A yearly membership can't move to monthly.",
  plan_unavailable: "This plan isn't on sale, or has no price for that billing.",
  no_saved_card: 'The customer has no saved card to charge. Save their card on the reader first, then change the plan.',
  order_still_processing: ORDER_STILL_PROCESSING_MESSAGE,
  stripe_unread: "Stripe couldn't be reached to check this membership, so nothing was changed. Try again in a few minutes.",
  stripe_differs: "This membership and its subscription in Stripe don't match, so nothing was changed. Try again in a few minutes. If it's the same, tell a manager.",
  price_differs: "This plan's price in Stripe isn't the one shown here, so nothing was changed. Tell a manager.",
  figures_changed: 'The figures have changed since this was opened. Nothing was changed. Check the new ones with the customer and press again.',
  nothing_scheduled: 'This change is no longer scheduled. Refresh the page.',
  plan_off_sale: "The plan they have now is off sale, and Stripe won't move anyone back to it, so this change can't be undone.",
  stripe_refused: 'Stripe refused the change, so nothing was changed. Tell a manager.',
  try_again: 'Nothing was changed. Please try again.',
} as const
export type PlanChangeRefusalReason = keyof typeof PLAN_CHANGE_REFUSALS

const money = (pounds: number): string => `£${pounds.toFixed(2)}`

export const PLAN_CHANGE_WORDS = {
  /** On the customer's card statement and in Stripe. */
  chargeDescription: (from: string, to: string): string => `Change of plan: ${from} to ${to}`,
  declined: (stripeMessage: string): string => `The card was declined: ${stripeMessage}. Nothing was charged and the plan hasn't changed.`,
  needsApproval: "The customer's bank wants them to approve this payment, which can't be done from here. Nothing was charged and the plan hasn't changed. They can save a card again and try once more.",
  notCompleted: (status: string): string => `the payment didn't complete (${status})`,
  notSent: "The card was not charged: there was no time left to ask Stripe. The plan hasn't changed. Try again.",
  held: CHANGE_PAYMENT_UNCONFIRMED_MESSAGE,
  paidNotFinished: CARD_FLOW_PAID_NOT_FINISHED_MESSAGE,
  confirming: "Saved here, but Stripe hasn't confirmed it yet. The automatic check keeps sending it (every 5 minutes), and it's listed on the Orders page until Stripe shows it. Don't press again.",
  /** The membership changed while the card was being charged. */
  noLongerFits: 'the membership changed while the card was being charged',
  refundedInFull: (why: string): string => `The plan wasn't changed (${why}). The charge was refunded in full.`,
  refundHeld: (why: string): string =>
    `The plan wasn't changed (${why}), and the refund of the charge hasn't been confirmed yet. The automatic check will finish it: don't take payment again. Check the Orders page in a few minutes.`,
  refundRefused: (why: string, amount: number, paymentIntentId: string, refundMessage: string): string =>
    `The plan wasn't changed (${why}), and the ${money(amount)} charge (${paymentIntentId}) couldn't be refunded automatically (${refundMessage}). It's listed on the Orders page: refund it in Stripe by hand, then close the line there.`,
  endedElsewhere: 'This change of plan has already ended. Refresh the page.',
} as const

const DONT_CHARGE_AGAIN = "Don't change the plan or take the payment again."
const CLOSE_IT = 'Then press Close (needs the Issue refunds permission).'

/** The stuck list's line for a change of plan whose charge is held, by what it waits on. A reason with none here uses the list's own words. */
export const PLAN_CHANGE_STUCK_WORDS: Readonly<Record<string, string>> = {
  waiting: `A change of plan didn't finish cleanly: its charge may or may not have been taken. The automatic check, every 5 minutes, looks for the payment in Stripe and finishes the change or ends it; it never charges again. ${DONT_CHARGE_AGAIN}`,
  finalise_failed: `A change of plan's charge was taken, but the change couldn't be recorded yet. The automatic check tries again every 5 minutes. ${DONT_CHARGE_AGAIN}`,
  refund_unconfirmed: `A change of plan wasn't made, and the refund of its charge hasn't been confirmed yet. The automatic check tries again every 5 minutes. ${DONT_CHARGE_AGAIN}`,
  refund_refused: `A change of plan wasn't made, and Stripe refused the refund of its charge, so the customer has paid for a change that didn't happen. Refund that payment in Stripe by hand (or tell a manager if Stripe won't). ${CLOSE_IT}`,
  refunded_elsewhere: `A change of plan's charge was taken and has since been refunded outside the booking system, so the automatic check has stopped and the plan wasn't changed. ${CLOSE_IT}`,
  fail_failed: "A change of plan took no money, but it couldn't be ended yet. The automatic check tries again every 5 minutes.",
  payment_processing: `A change of plan's charge is still being processed by the customer's bank. Once Stripe says whether it went through, the automatic check finishes the change or ends it. ${DONT_CHARGE_AGAIN}`,
  payment_needs_action: `A change of plan's charge is waiting for a step Stripe needs, which can't be done from here, so it won't finish on its own. Tell a manager: cancel that payment in Stripe, and the automatic check ends the change within 5 minutes. ${DONT_CHARGE_AGAIN}`,
}

export const PLAN_CHANGE_CLOSE_WORDS = {
  closed: (found: string): string => `Closed. The change of plan is recorded as not made, and the membership can be changed again. What Stripe last showed: ${found}. Nothing was sent to Stripe.`,
  notListed: 'This change of plan is no longer on hold (it was finished or ended in the meantime). Nothing was changed.',
  stillChecking: "The automatic check is still working on this change of plan, so it can't be closed by hand. Nothing was changed. Wait for the next check (every 5 minutes) and look again.",
} as const

/**
 * A member's subscription not yet (or not at all) on the price their next payment should be, after a change of plan was made,
 * scheduled, undone or dropped by a cancel: the stuck list's line (left.ts, `stepWords`). Between monthly and yearly nobody should
 * do it by hand: without the renewal's own moment beside it, Stripe would give the year away (left.ts says why).
 */
export const PLAN_CHANGE_STEP_WORDS = {
  left: (subscriptionId: string): string =>
    `A member's change of plan was made, scheduled or undone, but their subscription (${subscriptionId}) couldn't be confirmed on the right price in Stripe yet, so their next payment could still be at the old one. The automatic check tries again every 5 minutes. If this is still here after an hour, tell a manager.`,
  refused: (subscriptionId: string): string =>
    `A member's change of plan was made, scheduled or undone, but Stripe refused to move their subscription (${subscriptionId}) to the right price, so the automatic check has stopped trying and their next payment will be at the old one. Tell a manager. Between two monthly plans, or two yearly ones, the subscription can be moved to the right plan's price in Stripe by hand, with no proration. Between monthly and yearly, don't change it by hand: ask for help first. Then press Mark sorted (needs the Issue refunds permission).`,
  missing: (subscriptionId: string): string =>
    `A member's change of plan was made, scheduled or undone, but Stripe can't find their subscription (${subscriptionId}) with the club's payment account details, so the automatic check has stopped trying. Tell a manager. Once the membership and Stripe agree, press Mark sorted (needs the Issue refunds permission).`,
} as const
