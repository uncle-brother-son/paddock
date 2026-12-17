// Brief W92c (the W92 account plan, 5.2 "W92c"; lead call L-A1; risks R1, R12; design gap G7; WQ194): the customer
// account's Membership page, as one read (contracts/customer-account.ts). Nothing is written, here or in Stripe.
//
// Whose: the customer is always the token's (the route passes `customer.customerId`, never anything sent), and every
// statement is limited to that customer's rows. WQ103 (sign-in.ts's rule, so the menu's section and this page agree):
// a membership an unpaid order sold is listed nowhere.
//
// L-A1, R12: the answer names every field (customerMembershipSchema). The subscription's Stripe id and the customer's
// Stripe id are read only to ask Stripe for a failed payment's next try and never leave this file; the staff's Herd
// override is read only as "set by hand or not"; nothing of a payment date change is read.
//
// Where each part comes from (the W92c report, section 3, has the table):
// - The state, by London's date: ended once cancelled (no booking can use it then) or once its last day
//   (`cancel_effective_date`) has gone by; else payment failed while past due; else cancelling while it has a last
//   day; else active. A payment date change keeps the row active (Stripe's "trialing" is never stored), so it reads as
//   active, with `next_renewal_date` as its next payment (backend log 19).
// - The credit periods: every period of the membership ending today or later (the database gives a period only on
//   its first day, so in practice the one running today), each with the sessions its credits paid for (a credit is
//   spent from the period running on the day it is booked, so a session can fall after its period's last day).
// - The Herd day: the first day `refresh_herd_flags()` would make it Herd (yearly: its first day; monthly: the first
//   of the four days from start + the waiting months on which the job's own test passes, so a 31 August start joins
//   on 1 March); not told when the club set the Herd status by hand, nor, before the Herd, when the membership ends
//   first.
// - The end: W40's end date (`membershipEnd`), the day after the last day; a membership refunded with no last day
//   ended on the day its line was refunded.
// - The next payment: the plan's price for the billing (renewals are charged at it: a promo takes off the first
//   payment only, and a price change moves every member at their next renewal, W57), on `next_renewal_date`. W96: with a
//   change of plan waiting for that renewal, the plan and billing it changes to (memberships/renews-on-sql.ts).
// - A failed payment (G7, WQ194): the unpaid renewal's day (`next_renewal_date` stays on it until it is paid); what is
//   still to pay and the next try from Stripe (two reads: the subscription, then its newest invoice), and the bookings
//   its credits paid for that now wait for a payment (`membership_mark_payment_failed` flagged them).
import 'server-only'
import type Stripe from 'stripe'
import { getSubscriptionLatestInvoiceId } from '@/app/api/stripe/webhook/dispatch'
import type { CustomerMembership, CustomerMembershipNextTry, CustomerMembershipPeriod, CustomerMembershipsOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { cancelOffered, MINIMUM_TERM_MONTHS, membershipEnd } from '@/server/rules/memberships/cancel'
import { londonDateOfSeconds } from '@/server/rules/memberships/payment-date'
import { RENEWAL_PRICE_SQL, SCHEDULED_CHANGE_SQL } from '@/server/rules/memberships/renews-on-sql'
import { CARD_BEING_SET_UP_SQL, CARD_BY_SQL, NO_CARD_SINCE_SQL, RENEWAL_MOMENT, WAITING_SQL } from '@/server/rules/memberships/waiting-sql'
import { LONDON_NOW_SQL } from '@/server/rules/time/london-day-sql'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { londonIsoOfMoment } from './account-bookings'
import { BOOKING_NOT_UNPAID_SQL, MEMBERSHIP_NOT_UNPAID_SQL } from './sign-in'

/** The waiting months before a monthly membership joins the Herd, as `refresh_herd_flags()` reads them. */
const WAIT_MONTHS_SQL = 'COALESCE((SELECT addon_credit_wait_months FROM membership_settings WHERE id), 6)'

/**
 * The first day `refresh_herd_flags()` makes membership `m` Herd: yearly, its first day (the job's test is true from
 * the start); monthly, the first of the four days from start + the waiting months (a day the later month lacks moves
 * the sum back, at most three days) on which the job's own test, `start_date <= day - wait months`, passes.
 */
const HERD_FROM_SQL = `
CASE WHEN m.billing_frequency = 'yearly' THEN m.start_date
     ELSE (SELECT min(d)::date
             FROM generate_series((m.start_date + make_interval(months => w.months))::timestamp,
                                  (m.start_date + make_interval(months => w.months))::timestamp + interval '3 days',
                                  interval '1 day') AS d
            WHERE m.start_date <= d - (w.months || ' months')::interval)
END`

/**
 * A booking `b` that membership `m`'s credits paid for and that waits for a payment since the renewal failed
 * (`flag_uncovered_credit_bookings`), as the Bookings page lists it (none an unpaid order holds, WQ103).
 */
const BOOKINGS_TO_PAY_SQL = `b.redeemed_membership_id = m.id AND b.redemption_source = 'membership_credit' AND b.status = 'payment_needed'
           AND ${BOOKING_NOT_UNPAID_SQL}`

/**
 * Every membership of the customer's but the ones an unpaid order sold (WQ103), with its plan, the account's saved
 * card, and what the page says of it. A period is one ending today or later. A booking a period's credit paid for is
 * counted in `used_count` whatever its order (its credit is held), and named in `used` only when no unpaid order holds
 * it. Stripe's ids are for the next try's read only.
 */
const MEMBERSHIPS_SQL = `
WITH w AS (SELECT ${WAIT_MONTHS_SQL} AS months)
SELECT m.id, mp.name, mp.level, m.billing_frequency, m.subscription_status,
       m.start_date::text AS start_date, m.next_renewal_date::text AS next_renewal_date,
       m.cancel_effective_date::text AS last_day, (m.cancel_effective_date + 1)::text AS end_date,
       to_char(rl.refunded_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS refunded_on,
       ${LONDON_NOW_SQL}::date::text AS today,
       mp.is_unlimited, COALESCE(mp.addons_included, 0) AS addons_included, m.addon_credits_remaining, m.bonus_addon_credits,
       m.is_herd, (m.herd_override IS NULL) AS herd_by_rule, (${HERD_FROM_SQL})::text AS herd_from,
       ${RENEWAL_PRICE_SQL('m')} AS price, ${SCHEDULED_CHANGE_SQL('m')} AS scheduled_plan,
       c.saved_card_brand, c.saved_card_last4, ${WAITING_SQL('m')} AS waiting, ${CARD_BEING_SET_UP_SQL('m')} AS setting_up,
       COALESCE(now() >= ${RENEWAL_MOMENT('m')}, false) AS renewal_come, ${CARD_BY_SQL(NO_CARD_SINCE_SQL('m'))}::text AS card_by,
       m.stripe_subscription_id, c.stripe_customer_id,
       (SELECT count(*)::int FROM bookings b
         WHERE ${BOOKINGS_TO_PAY_SQL}) AS bookings_to_pay,
       (SELECT ${londonIsoOfMoment('min(b.payment_due_by)')} FROM bookings b
         WHERE ${BOOKINGS_TO_PAY_SQL}) AS pay_by,
       COALESCE((
         SELECT json_agg(json_build_object(
                  'from', p.period_start::text, 'until', (p.period_end + 1)::text, 'unlimited', p.is_unlimited,
                  'allocated', p.credits_allocated,
                  'used_count', (SELECT count(*) FROM bookings b
                                  WHERE b.credit_period_id = p.id AND b.redemption_source = 'membership_credit' AND b.status <> 'cancelled'),
                  'used', COALESCE((
                    SELECT json_agg(json_build_object('on', to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'name', st.name)
                                    ORDER BY s.start_time DESC, b.id)
                      FROM bookings b
                      JOIN sessions s ON s.id = b.session_id
                      JOIN service_types st ON st.id = s.service_type_id
                     WHERE b.credit_period_id = p.id AND b.redemption_source = 'membership_credit' AND b.status <> 'cancelled'
                       AND ${BOOKING_NOT_UNPAID_SQL}), '[]'::json)
                ) ORDER BY p.period_start)
           FROM membership_credit_periods p
          WHERE p.membership_id = m.id AND p.period_end >= ${LONDON_NOW_SQL}::date), '[]'::json) AS periods
  FROM customer_memberships m
  CROSS JOIN w
  JOIN customers c ON c.id = m.customer_id
  JOIN membership_plans mp ON mp.id = m.plan_id
  LEFT JOIN order_line_items rl ON rl.id = m.order_line_item_id
 WHERE m.customer_id = $1::uuid
   AND ${MEMBERSHIP_NOT_UNPAID_SQL}
 ORDER BY m.start_date, m.created_at, m.id`

interface PeriodFacts {
  from: string
  until: string
  unlimited: boolean
  allocated: number
  used_count: number
  used: Array<{ on: string; name: string }>
}

interface MembershipFacts {
  id: string
  name: string
  level: string | null
  billing_frequency: string | null
  subscription_status: string | null
  start_date: string
  next_renewal_date: string | null
  last_day: string | null
  end_date: string | null
  refunded_on: string | null
  today: string
  is_unlimited: boolean
  addons_included: number
  addon_credits_remaining: number
  bonus_addon_credits: number
  is_herd: boolean
  herd_by_rule: boolean
  herd_from: string | null
  /** What the next renewal takes. */
  price: string | null
  scheduled_plan: CustomerMembership['scheduledPlan'] | null
  saved_card_brand: string | null
  saved_card_last4: string | null
  /** W110: from Wix, with no card here yet; and one is being set up. */
  waiting: boolean
  setting_up: boolean
  /** W110b: the renewal's moment has come; and, once its three days have started, the last day a card keeps it. */
  renewal_come: boolean
  card_by: string | null
  stripe_subscription_id: string | null
  stripe_customer_id: string | null
  bookings_to_pay: number
  pay_by: string | null
  periods: PeriodFacts[]
}

export interface MembershipsReadOptions {
  /** Made only when a failed payment's next try is to be read. */
  stripe: () => StripeClient
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  /** The clock (tests). */
  now?: () => number
  /** W96: the switch lets a customer change plan (customer/account-switch.ts, `customerPlanChangesPathOff`). */
  planChanges?: boolean
}

/** Whole pence as pounds and pence ("4500" to "45.00"): Stripe's amounts are whole pence. */
const poundsOfPence = (pence: number): string => `${Math.trunc(pence / 100)}.${String(pence % 100).padStart(2, '0')}`

const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))

/** What Stripe says of a failed payment: its next try, and what is still to pay on the invoice (whole pence) when it is open. */
interface StripeSays {
  nextTry: CustomerMembershipNextTry
  amountPence: number | null
}

const UNKNOWN: StripeSays = { nextTry: { kind: 'unknown' }, amountPence: null }

/**
 * WQ194: the next try at a failed renewal, read from Stripe: the subscription (its customer must be this customer's),
 * then its newest invoice, which is the one that failed (W46b). Two reads; nothing is sent. An open invoice with a
 * `next_payment_attempt` is tried again that day (London's); open with none, Stripe will not try again, and a
 * subscription Stripe has ended or is ending now won't be tried either: the membership is about to end. Anything else
 * says nothing of a try: an invoice paid already (the notice is on its way here), voided or written off, or Stripe not
 * read in time.
 */
async function readNextTry(stripe: StripeClient, row: MembershipFacts, timing: StripeTiming, nowMs: number): Promise<StripeSays> {
  if (!row.stripe_subscription_id || !row.stripe_customer_id) return UNKNOWN
  try {
    const subscription = await stripe.subscriptions.retrieve(row.stripe_subscription_id, undefined, sendOptions(timing))
    if (idOf(subscription.customer as string | { id: string } | null) !== row.stripe_customer_id) return UNKNOWN
    if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') return { nextTry: { kind: 'none' }, amountPence: null }
    // A subscription set to end (`cancel_at`) is not tried at or after its end.
    const endsAt = typeof subscription.cancel_at === 'number' ? subscription.cancel_at : null
    if (endsAt !== null && endsAt * 1000 <= nowMs) return { nextTry: { kind: 'none' }, amountPence: null }
    const invoiceId = getSubscriptionLatestInvoiceId(subscription)
    if (!invoiceId) return UNKNOWN
    const invoice: Stripe.Invoice = await stripe.invoices.retrieve(invoiceId, undefined, sendOptions(timing))
    if (invoice.status !== 'open') return UNKNOWN
    const amountPence = invoice.currency === 'gbp' && Number.isInteger(invoice.amount_remaining) && invoice.amount_remaining > 0 ? invoice.amount_remaining : null
    const next = typeof invoice.next_payment_attempt === 'number' ? invoice.next_payment_attempt : null
    const tried = next !== null && (endsAt === null || next < endsAt)
    return { nextTry: tried ? { kind: 'on', day: londonDateOfSeconds(next) } : { kind: 'none' }, amountPence }
  } catch {
    // Not read (no answer in time, Stripe refused or answered something else): nothing is said of a try.
    return UNKNOWN
  }
}

type Status = CustomerMembership['status']

/**
 * The state by London's date (`today`): see the header. A cancelled row has ended whatever its last day says: a booking
 * can't use it from then on (credits/credit-options.ts: only an `active` membership gives credit). `paused` (which
 * nothing writes) and no status read as active.
 */
function statusOf(row: MembershipFacts): Status {
  if (row.subscription_status === 'cancelled' || (row.last_day !== null && row.last_day < row.today)) return 'ended'
  if (row.subscription_status === 'past_due') return 'payment_failed'
  return row.last_day !== null ? 'cancelling' : 'active'
}

/**
 * The day it ends, or ended. Running: W40's end date (the day after the last). Ended: the same, or the day its line
 * was refunded when no last day was kept; never a day still to come (Stripe can end a subscription before the last
 * day kept for it, and the membership ends then): today in its place.
 */
function endOf(row: MembershipFacts, status: Status): string | null {
  if (status !== 'ended') return row.end_date
  const ended = row.end_date ?? row.refunded_on
  return ended !== null && ended > row.today ? row.today : ended
}

function periodOf(period: PeriodFacts): CustomerMembershipPeriod {
  const used = Number(period.used_count)
  return {
    from: period.from,
    until: period.until,
    unlimited: period.unlimited,
    credits: period.unlimited ? null : period.allocated,
    left: period.unlimited ? null : Math.max(period.allocated - used, 0),
    used: period.used,
  }
}

/**
 * The add-on credits: none once ended, or with a plan that gives none and nothing left. W92c2 (WQ201): `left` and `of`
 * are the period's own (reset each credit period, as the session credits); `bonus`, the bonus staff gave that is left
 * (spent after the period's own, never reset), only when there is some.
 *
 * W92c2a (the W92c2 review's should-fix 7): `periodResetsOn`, an unlimited plan's running period's `until` (the day
 * after its last, when the next period starts), when the membership runs on past it; then `resetsOn` says when the
 * period's own reset, while the plan gives some or some are held (each new period sets them to the plan's allowance:
 * migration 042). Null otherwise.
 */
function addOnCreditsOf(row: MembershipFacts, ended: boolean, periodResetsOn: string | null): CustomerMembership['addOnCredits'] {
  const bonus = Math.max(0, Number(row.bonus_addon_credits ?? 0))
  if (ended || (row.addons_included <= 0 && row.addon_credits_remaining <= 0 && bonus <= 0)) return null
  const resets = periodResetsOn !== null && (row.addons_included > 0 || row.addon_credits_remaining > 0) ? { resetsOn: periodResetsOn } : {}
  return { left: row.addon_credits_remaining, of: row.addons_included > 0 ? row.addons_included : null, ...(bonus > 0 ? { bonus } : {}), ...resets }
}

/** Monthly: complete once no payment is due beyond the next renewal (W40: a cancel then ends at that renewal). */
function minimumTermComplete(row: MembershipFacts): boolean {
  if (row.next_renewal_date === null) return false
  return membershipEnd({ startDate: row.start_date, nextRenewalDate: row.next_renewal_date, billingFrequency: row.billing_frequency }).endDate === row.next_renewal_date
}

/** W96: whether Change plan is offered: running, with a day to pay next and no end set. Anything passing is the quote's to say. */
const planChangeOffered = (row: MembershipFacts): boolean =>
  row.last_day === null && row.next_renewal_date !== null && (row.subscription_status === 'active' || (row.waiting && row.subscription_status === 'past_due'))

function membershipOf(row: MembershipFacts, stripeSays: StripeSays | null, planChanges: boolean): CustomerMembership {
  const status = statusOf(row)
  const ended = status === 'ended'
  const billing = row.billing_frequency === 'yearly' ? 'yearly' : 'monthly'
  const level = row.level === 'core' || row.level === 'all_access' ? row.level : null
  const endsOn = endOf(row, status)
  const periods = ended ? [] : row.periods.map(periodOf)
  // The running period is the first: none ends before today, and periods never overlap.
  const running = periods[0]
  const resetsOn = running && !running.unlimited && running.from <= row.today ? running.until : null
  // W92c2a (the W92c2 review's should-fix 7): an unlimited plan's card has no `creditsResetOn`, but its period's own
  // add-on credits still reset with the period (WQ201): the day, for the add-on credits.
  const unlimitedResetsOn = running && running.unlimited && running.from <= row.today && (endsOn === null || running.until < endsOn) ? running.until : null
  const nextRenews = row.next_renewal_date !== null && row.price !== null && (endsOn === null || row.next_renewal_date < endsOn)
  return {
    membershipId: row.id,
    name: row.name,
    level,
    billing,
    status,
    startedOn: row.start_date,
    endsOn,
    creditsResetOn: !ended && resetsOn !== null && (endsOn === null || resetsOn < endsOn) ? resetsOn : null,
    sessionCredits: periods,
    addOnCredits: addOnCreditsOf(row, ended, unlimitedResetsOn),
    herd: ended
      ? null
      : row.is_herd
        ? { member: true, on: row.herd_by_rule && row.herd_from !== null && row.herd_from <= row.today ? row.herd_from : null }
        : // The day they would join, only while the membership still runs on it (a cancelling one may end first).
          { member: false, on: row.herd_by_rule && row.herd_from !== null && (endsOn === null || row.herd_from < endsOn) ? row.herd_from : null },
    nextPayment: !ended && nextRenews ? { amount: row.price as string, on: row.next_renewal_date as string } : null,
    // W110: one waiting for a card can be cancelled any time before its payment day.
    minimumTerm: !ended && billing === 'monthly' && !row.waiting ? { months: MINIMUM_TERM_MONTHS, complete: minimumTermComplete(row) } : null,
    card: !ended && !row.waiting && row.saved_card_last4 ? { brand: row.saved_card_brand, last4: row.saved_card_last4 } : null,
    paymentFailed:
      status === 'payment_failed'
        ? {
            amount: stripeSays?.amountPence != null ? poundsOfPence(stripeSays.amountPence) : row.price,
            dueOn: row.next_renewal_date,
            nextTry: stripeSays?.nextTry ?? { kind: 'unknown' },
            bookingsToPay: Number(row.bookings_to_pay),
            payBy: row.pay_by,
            ...(row.waiting && !row.setting_up ? { takenOnSave: true as const } : {}),
            ...(row.waiting ? { noCardYet: { by: row.card_by, settingUp: row.setting_up } } : {}),
          }
        : null,
    // W92fg-fixes (the W92g report's noticed 1): W40's own standing checks, so a paused or status-less one offers none.
    offers: { cancel: !ended && cancelOffered({ subscription_status: row.subscription_status, cancel_effective_date: row.last_day, next_renewal_date: row.next_renewal_date }), ...(planChanges && planChangeOffered(row) ? { changePlan: true as const } : {}) },
    ...(row.scheduled_plan && !ended ? { scheduledPlan: row.scheduled_plan } : {}),
    ...(row.waiting ? { waitingForCard: { settingUp: row.setting_up, ...(status === 'active' && row.renewal_come && !row.setting_up ? { due: true as const } : {}) } } : {}),
  }
}

/** Running ones first, as read (oldest first); then the ended, the latest to end first. */
function inPageOrder(memberships: CustomerMembership[]): CustomerMembership[] {
  const running = memberships.filter((m) => m.status !== 'ended')
  const ended = memberships.filter((m) => m.status === 'ended').sort((a, b) => (b.endsOn ?? b.startedOn).localeCompare(a.endsOn ?? a.startedOn))
  return [...running, ...ended]
}

/**
 * GET /api/v1/customer/memberships: every membership of the customer's (see the header). Stripe is read only for a
 * membership whose payment has failed (WQ194), one after another inside the request's Stripe deadline.
 */
export async function listCustomerMemberships(db: Queryable, customerId: string, options: MembershipsReadOptions): Promise<CustomerMembershipsOutput> {
  const rows = await db.query<MembershipFacts>(MEMBERSHIPS_SQL, [customerId])
  const now = options.now ?? Date.now
  // Made at the first failed payment, once; null when it can't be made (the page is shown without the next try).
  let stripe: StripeClient | null | undefined
  const memberships: CustomerMembership[] = []
  for (const row of rows) {
    let stripeSays: StripeSays | null = null
    if (statusOf(row) === 'payment_failed') {
      if (stripe === undefined) stripe = clientOf(options.stripe)
      stripeSays = stripe ? await readNextTry(stripe, row, stripeTiming(options.startedAt, now), now()) : UNKNOWN
    }
    memberships.push(membershipOf(row, stripeSays, options.planChanges === true))
  }
  return { memberships: inPageOrder(memberships) }
}

function clientOf(make: () => StripeClient): StripeClient | null {
  try {
    return make()
  } catch {
    return null
  }
}
