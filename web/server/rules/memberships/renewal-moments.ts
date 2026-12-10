// Brief W92fg-s3 (the W92fg review's S3; the W92fg-fixes report 1.9, built as the lead asked): when a cancelled
// membership with a Stripe subscription ends, on Stripe's own clock.
//
// The Stripe test clock (briefs/W92fg-s3-report.md 1.2-1.4) showed what Stripe does with W40's `cancel_at`, London
// midnight of its end day: a renewal into the period that holds `cancel_at` is shortened to it and prorated, whatever
// `proration_behavior` the cancel was sent with (an ordinary monthly membership cancelled inside its minimum term was
// quoted £45.00 and charged £44.12); a `cancel_at` a little after a renewal makes a renewal into a tiny period, a stray
// draft invoice. A `cancel_at` exactly at one of Stripe's renewal moments ends the subscription there, with the last
// renewal taken in full and no invoice after it. So a cancel ends at a renewal moment:
//
//   Stripe's renewals: monthly, the anchor's day of the month (a shorter month's last day, then back) at the anchor's
//     time, both in UTC (`monthlyRenewalAt`). The next is the current period's end, which must be one of them.
//   The end: monthly, the first renewal from the current period's end whose London date is on or after the day before
//     W40's end day (Q33, cancel.ts `membershipEnd`); yearly, the current period's end.
//   The payments left: Stripe's renewals before it, as London dates.
//   The last day: the London date of `cancel_at`, less a day. That is the webhook's own sum when it copies Stripe's end
//     onto the row (membership_sync_cancel_at_period_end) and the 20-minute check's (left.ts ROW_AGAINST_STRIPE_SQL).
//
// The day before W40's end day, not the day itself: an anchor between 23:00 and 00:00 UTC renews on the day before in
// London while Britain is on GMT (the review's case 2), and the end day's own renewal would add a third payment to a
// two-month term.
import 'server-only'
import type Stripe from 'stripe'
import { getSubscriptionPeriodEnd } from '@/app/api/stripe/webhook/dispatch'
import { londonToday } from '@/server/rules/time/london-time'
import type { StripeClient } from '@/server/stripe/client'
import { NoTimeLeft, sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'

/** A subscription's renewals, as Stripe was read before M1 (times in seconds). */
export interface StripeTerm {
  subscriptionId: string
  /** `billing_cycle_anchor`: Stripe's renewals run from it. W41's `trial_end` resets it (the clock's case D). */
  anchor: number
  /** `items.data[0].current_period_end` (dispatch.ts `getSubscriptionPeriodEnd`): the next renewal. */
  periodEnd: number
}

/** "YYYY-MM-DD", the day before, on the date digits. */
export const dayBefore = (isoDate: string): string => {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10)
}

/** "YYYY-MM-DD", the day after: the first day a membership no longer covers, from its last (`cancel_effective_date`). */
export const dayAfter = (isoDate: string): string => {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10)
}

/** The London date of a moment in seconds, "YYYY-MM-DD". */
export const londonDateOf = (seconds: number): string => londonToday(new Date(seconds * 1000))

/**
 * Stripe's monthly renewal `months` months on from the anchor: the anchor's day of the month in UTC (a shorter month's
 * last day), at the anchor's UTC time. Anchored on 31 January 13:00, it renews 28 February 13:00, then 31 March 13:00
 * (the clock's case F).
 */
export function monthlyRenewalAt(anchor: number, months: number): number {
  const at = new Date(anchor * 1000)
  const year = at.getUTCFullYear()
  const month = at.getUTCMonth() + months
  // Day 0 of the month after is the month's last day.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Date.UTC(year, month, Math.min(at.getUTCDate(), lastDay), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()) / 1000
}

/** Where a cancel ends on Stripe's clock. */
export interface RenewalEnd {
  /** Stripe's `cancel_at`: a renewal moment, in seconds. */
  cancelAt: number
  /** The London date of `cancelAt`: the first day the membership no longer covers. */
  endDate: string
  /** The last day of access: the day before `endDate`. */
  cancelEffectiveDate: string
  /** The renewals Stripe still takes before `cancelAt`, as London dates, soonest first. */
  paymentDays: string[]
}

const endAt = (cancelAt: number, paymentDays: string[]): RenewalEnd => {
  const endDate = londonDateOf(cancelAt)
  return { cancelAt, endDate, cancelEffectiveDate: dayBefore(endDate), paymentDays }
}

/**
 * The end on Stripe's clock (this file's top), from W40's end day (`w40EndDate`). Null when the current period's end
 * isn't one of the anchor's monthly renewals: Stripe's dates don't follow their usual run (a period shortened in Stripe
 * by hand, say), so no renewal moment can be worked out.
 */
export function endAtRenewal(term: StripeTerm, w40EndDate: string, yearly: boolean): RenewalEnd | null {
  if (yearly) return endAt(term.periodEnd, [])
  let first = 0
  while (monthlyRenewalAt(term.anchor, first) < term.periodEnd) first += 1
  if (monthlyRenewalAt(term.anchor, first) !== term.periodEnd) return null
  const from = dayBefore(w40EndDate)
  const paymentDays: string[] = []
  for (let months = first; ; months += 1) {
    const at = monthlyRenewalAt(term.anchor, months)
    const day = londonDateOf(at)
    // YYYY-MM-DD compares in date order.
    if (day >= from) return endAt(at, paymentDays)
    paymentDays.push(day)
  }
}

/** What the read before M1 found. */
export type StripeTermRead =
  | { kind: 'read'; term: StripeTerm }
  /** Stripe shows the subscription ended: nothing renews, so W40's own sum stands, as before (its step is then moot). */
  | { kind: 'ended' }
  /** Stripe can't find it with the key in use (deleted, or the other mode's): W40's step refuses this for good. */
  | { kind: 'missing'; message: string }
  /** No clear answer, or no anchor or period end in it: nothing can be worked out, and nothing is written. */
  | { kind: 'unread'; message: string }

/** One read of the subscription (never a send), under the request's Stripe deadline. Never throws for Stripe. */
export async function readStripeTerm(stripe: StripeClient, subscriptionId: string, timing: StripeTiming | undefined): Promise<StripeTermRead> {
  let subscription: Stripe.Subscription
  try {
    subscription = await stripe.subscriptions.retrieve(subscriptionId, undefined, sendOptions(timing))
  } catch (err) {
    if (err instanceof NoTimeLeft) return { kind: 'unread', message: err.message }
    const failure = readStripeFailure(err)
    // As W40's step (left.ts trySendStep) words it.
    if (failure.code === 'resource_missing') return { kind: 'missing', message: `Stripe can't find subscription ${subscriptionId} with the key in use.` }
    return { kind: 'unread', message: `not read (${failure.message})` }
  }
  // As W40's step: a cancel date for a subscription that has ended is moot (left.ts hasEnded, endedAnswer).
  if (subscription.status === 'canceled') return { kind: 'ended' }
  const periodEnd = getSubscriptionPeriodEnd(subscription)
  const anchor = subscription.billing_cycle_anchor
  if (typeof periodEnd !== 'number' || typeof anchor !== 'number') return { kind: 'unread', message: `subscription ${subscriptionId} gave no period end or billing anchor` }
  return { kind: 'read', term: { subscriptionId, anchor, periodEnd } }
}
