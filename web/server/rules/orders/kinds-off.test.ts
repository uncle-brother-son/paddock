import { describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { lapseSweep } from '@/server/rules/bookings/lapse-sweep'
import { bookingPathOff } from '@/server/rules/bookings/booking-switch'
import { planChangePathOff } from '@/server/rules/catalog/plan-switch'
import { fillCardExpiries } from '@/server/rules/customers/card-expiry-fill'
import { cardMovePathOff, membershipChangePathOff, memberPlanChangePathOff, paymentDatePathOff, paymentRetryPathOff } from '@/server/rules/memberships/membership-switch'
import { accountClosePathOff, customerCardsPathOff, customerDetailsPathOff, customerEmailPathOff, customerMembershipsPathOff, customerPaymentsPathOff, websiteFlowsPathOff } from '@/server/rules/customer/account-switch'
import { customerCancelPathOff } from '@/server/rules/customer/cancel-switch'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { eventCancelPathOff, orderRefundPathOff } from '@/server/rules/refunds/refund-switch'
import type { StripeClient } from '@/server/stripe/client'
import { ORDER_KINDS, orderPathOff, type OrderKind } from './order-switch'
import { websiteOrdersOff } from './website-switch'

// Brief W68 item 2 (H5; lead call L-H3; the W45 audit's rows 50 and 59): every switch kind is a stop. With one kind off and
// every other on, what it gates refuses (or, for the lapse sweep, pauses): nothing is done another way. One test per kind;
// the gates themselves, with their words, are held beside each, and the routes by their own tests. The two that had another
// way until W68 are held end to end in customers/saved-card.test.ts and bookings/lapse-sweep.test.ts.

/** What each kind gates, asked with the switch given: the refusal's code, or 'paused', or null when it goes ahead. */
const GATES: Readonly<Record<OrderKind, (switchValue: string) => Promise<string | null> | string | null>> = {
  no_stripe: (on) => orderPathOff({ payment: { method: 'cash' } } as Parameters<typeof orderPathOff>[0], on)?.code ?? null,
  saved_card: (on) => orderPathOff({ payment: { method: 'card' } } as Parameters<typeof orderPathOff>[0], on)?.code ?? null,
  reader: (on) => orderPathOff({ payment: { method: 'reader' } } as Parameters<typeof orderPathOff>[0], on)?.code ?? null,
  membership: (on) => orderPathOff({ membershipPlanId: 'plan', payment: { method: 'card' } } as Parameters<typeof orderPathOff>[0], on)?.code ?? null,
  reader_flows: (on) => bookingPathOff('reader', on)?.code ?? null,
  booking_changes: (on) => bookingPathOff('cash', on)?.code ?? null,
  order_refunds: (on) => orderRefundPathOff(on)?.code ?? null,
  event_cancels: (on) => eventCancelPathOff('card', on)?.code ?? null,
  customer_cancels: (on) => customerCancelPathOff(on)?.code ?? null,
  membership_changes: (on) => membershipChangePathOff(on)?.code ?? null,
  payment_date_changes: (on) => paymentDatePathOff(on)?.code ?? null,
  card_moves: (on) => cardMovePathOff(on)?.code ?? null,
  lapse_sweep: async (on) => {
    // A database that fails if it is asked anything: off, the sweep reads nothing.
    const asked: string[] = []
    const db = { query: async (sql: string) => (asked.push(sql), []) } as unknown as Db
    const run = await lapseSweep(db, { requestId: 'kinds-off', orderSwitch: on })
    return !run.ran && asked.length === 0 ? 'paused' : null
  },
  payment_retries: (on) => paymentRetryPathOff(on)?.code ?? null,
  plan_changes: (on) => planChangePathOff(on)?.code ?? null,
  // W89c (W89a plan L19): the website's orders and the checkout's email check.
  website_orders: (on) => websiteOrdersOff(on)?.code ?? null,
  // W92d (043, L-A15): the card-expiry fill. A database and a Stripe that note anything asked: off, nothing is.
  card_expiry_fill: async (on) => {
    const asked: string[] = []
    const db = { query: async (sql: string) => (asked.push(sql), []) } as unknown as Db
    const stripe = { paymentMethods: { retrieve: async (id: string) => (asked.push(id), {}) } } as unknown as StripeClient
    const run = await fillCardExpiries(db, stripe, { orderSwitch: on })
    return !run.ran && asked.length === 0 ? 'paused' : null
  },
  // W92e (L-A2): the account's Personal info, Preferences and Resend buttons.
  customer_details: (on) => customerDetailsPathOff(on)?.code ?? null,
  // W92g (L-A2): the account's Cancel membership (its quote too) and Keep my membership.
  customer_memberships: (on) => customerMembershipsPathOff(on)?.code ?? null,
  // W92h (L-A2): the account's Update card and Add card (the card-save's setup, and the save).
  customer_cards: (on) => customerCardsPathOff(on)?.code ?? null,
  // W92i (L-A2): the account's payment of a failed renewal ("Save card and pay", "Pay"), and its quote.
  customer_payments: (on) => customerPaymentsPathOff(on)?.code ?? null,
  // W92j (L-A2): the account's Change email (its check, its sync, and the mend at sign-in).
  customer_email: (on) => customerEmailPathOff(on)?.code ?? null,
  // W92k (L-A2): a change to a booking the customer pays for in their browser (Move, add-ons, Settle).
  website_flows: (on) => websiteFlowsPathOff(on)?.code ?? null,
  // W92o (L-A2): Close my account (what it would do, the code and the close) and, on this kind alone, Download my data.
  customer_close: (on) => accountClosePathOff(on)?.code ?? null,
  // W92p (049, WQ261): the booking reminders the 5-minute schedule writes. A database that notes anything asked: off, nothing is.
  booking_reminders: async (on) => {
    const asked: string[] = []
    const db = { query: async (sql: string) => (asked.push(sql), []) } as unknown as Db
    const run = await queueDueReminders(db, { orderSwitch: on })
    return !run.ran && asked.length === 0 ? 'paused' : null
  },
  // W96 (056): a member's change of plan, from the desk and the website (which needs customer_memberships too), and its undo.
  member_plan_changes: (on) => memberPlanChangePathOff(on)?.code ?? null,
}
const EXPECTED: Readonly<Record<OrderKind, string>> = {
  no_stripe: 'ORDER_PATH_OFF',
  saved_card: 'ORDER_PATH_OFF',
  reader: 'ORDER_PATH_OFF',
  membership: 'ORDER_PATH_OFF',
  reader_flows: 'BOOKING_PATH_OFF',
  booking_changes: 'BOOKING_PATH_OFF',
  order_refunds: 'REFUND_PATH_OFF',
  event_cancels: 'REFUND_PATH_OFF',
  customer_cancels: 'REFUND_PATH_OFF',
  membership_changes: 'MEMBERSHIP_PATH_OFF',
  payment_date_changes: 'MEMBERSHIP_PATH_OFF',
  card_moves: 'MEMBERSHIP_PATH_OFF',
  lapse_sweep: 'paused',
  payment_retries: 'MEMBERSHIP_PATH_OFF',
  plan_changes: 'MEMBERSHIP_PATH_OFF',
  website_orders: 'ORDER_PATH_OFF',
  card_expiry_fill: 'paused',
  customer_details: 'ACCOUNT_PATH_OFF',
  customer_memberships: 'ACCOUNT_PATH_OFF',
  customer_cards: 'ACCOUNT_PATH_OFF',
  customer_payments: 'ACCOUNT_PATH_OFF',
  customer_email: 'ACCOUNT_PATH_OFF',
  website_flows: 'ACCOUNT_PATH_OFF',
  customer_close: 'ACCOUNT_PATH_OFF',
  booking_reminders: 'paused',
  member_plan_changes: 'MEMBERSHIP_PATH_OFF',
}

describe('every switch kind off refuses or pauses (W68, H5)', () => {
  it.each(ORDER_KINDS)('%s off, every other kind on', async (kind) => {
    const others = ORDER_KINDS.filter((one) => one !== kind).join(',')
    expect(await GATES[kind](others)).toBe(EXPECTED[kind])
    // On, it goes ahead; and no other kind's gate is moved by this one.
    expect(await GATES[kind](ORDER_KINDS.join(','))).toBeNull()
    for (const other of ORDER_KINDS.filter((one) => one !== kind)) {
      // A reader flow needs the booking and reader kinds too (W17), so it stops with any of the three. W92g: the
      // website's membership presses need staff's membership_changes too (the same Stripe changes), so they stop with it.
      // W92h: the website's card presses need the desk's card_moves too (the same rule and card steps), so they stop with it.
      // W92i: the website's payment of a failed renewal needs the desk's payment_retries too (the same rule and record).
      // W92k: a booking change paid for in the browser needs the desk's booking_changes too (the same three rules).
      // W92o2: closing an account (W92o) stands on its own kind alone: a membership ends before it, never in it (WQ253).
      const needsIt =
        (other === 'website_flows' && kind === 'booking_changes') ||
        (other === 'reader_flows' && (kind === 'booking_changes' || kind === 'reader')) ||
        (other === 'customer_memberships' && kind === 'membership_changes') ||
        (other === 'customer_cards' && kind === 'card_moves') ||
        (other === 'customer_payments' && kind === 'payment_retries')
      expect(await GATES[other](others), `${other} with ${kind} off`).toBe(needsIt ? EXPECTED[other] : null)
    }
  })

  it('an unset switch is every kind off', async () => {
    for (const kind of ORDER_KINDS) expect(await GATES[kind](''), kind).toBe(EXPECTED[kind])
  })
})
