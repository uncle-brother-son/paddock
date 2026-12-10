import type { CustomerBooking, CustomerDashboardOutput, CustomerEventBooking, CustomerMembership, CustomerMembershipPaymentFailed, CustomerPass } from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'

import { SAMPLE_BOOKINGS, SAMPLE_EVENT_BOOKINGS, WITH_PAYMENT_NEEDED } from './sample-bookings'
import { ACTIVE, CANCELLING, CANCELLING_IN_TERM, PAYMENT_FAILED, UNLIMITED } from './sample-memberships'

// W92d: the Worker's Dashboard read (GET /api/v1/customer/dashboard) as the account's Dashboard stories answer it, with
// Figma's own samples (Dashboard (Full) 1080:7833 and (Sparse) 1231:27378): £30.00 of store credit, Core - 4 Sessions
// with 2 of 4 left, an All-Access - 5 Session Pass with 3 of 5 left, Contrast Therapy at 08:00 on Thursday 12 November
// in 2 days, the Aufguss Session with Henry. Where the Worker's rules differ from Figma's drawing (briefs/W92d-report.md):
// - L-A14 puts the card before the pass (Figma draws "Session Pass expiring soon" first);
// - the visits, memberships and passes are the Bookings, Membership and Passes pages' own samples.

/** Every section of Figma's Full menu. */
export const FULL_SECTIONS: AccountSection[] = ['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences']

/** Figma's Sparse menu: Dashboard, Bookings, Orders, Store credit, Personal info, Preferences. */
export const SPARSE_SECTIONS: AccountSection[] = ['dashboard', 'bookings', 'orders', 'store_credit', 'details', 'preferences']

/** A brand-new account's menu (W85a): the Dashboard, Personal info and Preferences. */
export const NEW_SECTIONS: AccountSection[] = ['dashboard', 'details', 'preferences']

const NEXT_BOOKING = SAMPLE_BOOKINGS.upcoming[0] as CustomerBooking
const NEXT_EVENT = SAMPLE_EVENT_BOOKINGS.upcoming[0] as CustomerEventBooking
const PAY_FOR_BOOKING = WITH_PAYMENT_NEEDED.upcoming[0] as CustomerBooking

/** Figma's pass stat: "All-Access - 5 Session Pass", 3 of 5 left, expires 12 January 2027. */
export const SESSION_PASS: CustomerPass = {
  passId: 'pass-1',
  name: 'All-Access - 5 Session Pass',
  level: 'all_access',
  boughtOn: '2026-10-12',
  expiresOn: '2027-01-12',
  sessions: 5,
  sessionsLeft: 3,
  usedUpOn: null,
  state: 'active',
}

const BOB_INFO: CustomerDashboardOutput['info'] = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: '07700 900123',
  address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
  card: { brand: 'visa', last4: '1234' },
}

/**
 * Dashboard (Full), 1080:7833: three stats, the card and the pass needing attention, the next visit in 2 days, the next
 * event, every row of Your Info and Your Preferences.
 */
export const FULL_DASHBOARD: CustomerDashboardOutput = {
  firstName: 'Bob',
  sections: FULL_SECTIONS,
  storeCredit: '30.00',
  memberships: [ACTIVE],
  passes: [SESSION_PASS],
  attention: [
    { kind: 'card_expiring', brand: 'visa', last4: '1234', expMonth: 3, expYear: 2027, expired: false },
    { kind: 'pass_expiring', passId: SESSION_PASS.passId, name: SESSION_PASS.name, expiresOn: SESSION_PASS.expiresOn, sessionsLeft: 3, sessions: 5 },
  ],
  nextVisit: { ...NEXT_BOOKING, daysAway: 2 },
  nextEvent: NEXT_EVENT,
  info: BOB_INFO,
  preferences: { emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true },
}

/**
 * Dashboard (Sparse), 1231:27378: the store credit alone, the next visit, Your Info with Name and Email, every
 * preference (Birthday treat "No": a date of birth is kept).
 */
export const SPARSE_DASHBOARD: CustomerDashboardOutput = {
  firstName: 'Bob',
  sections: SPARSE_SECTIONS,
  storeCredit: '30.00',
  memberships: [],
  passes: [],
  attention: [],
  nextVisit: { ...NEXT_BOOKING, daysAway: 2 },
  nextEvent: null,
  info: { ...BOB_INFO, phone: null, address: null, card: null },
  preferences: { emailNews: true, textMessages: false, birthdayTreat: false, bookingReminders: true },
}

/**
 * Not drawn: a brand-new account (nothing bought, nothing booked, no date of birth): the greeting, Your next visit's
 * prompt, Your Info, and three preferences (no Birthday treat, G16; Booking reminders on, 043's default).
 */
export const NEW_DASHBOARD: CustomerDashboardOutput = {
  firstName: 'Bob',
  sections: NEW_SECTIONS,
  storeCredit: null,
  memberships: [],
  passes: [],
  attention: [],
  nextVisit: null,
  nextEvent: null,
  info: { ...BOB_INFO, phone: null, address: null, card: null },
  preferences: { emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true },
}

const FAILED_PAYMENT = PAYMENT_FAILED.paymentFailed as CustomerMembershipPaymentFailed

/**
 * Not drawn: a Herd member's unlimited plan with bonus add-on credits (its stat says them, W92c2a: "3 of 4 left + 2
 * bonus", reset on 1 December).
 */
const UNLIMITED_WITH_BONUS: CustomerMembership = { ...UNLIMITED, addOnCredits: { left: 3, of: 4, bonus: 2, resetsOn: '2026-12-01' } }

/**
 * Not drawn: every item that can need attention, in L-A14's order (the failed payment, the Payment needed booking, the
 * card, the pass, the membership ending), with the stats of the memberships they name: unlimited with a bonus, the
 * failed one ("Payment failed"), the cancelling one ("Ends on …"). The next visit is the Payment needed booking.
 */
export const EVERY_ATTENTION: CustomerDashboardOutput = {
  ...FULL_DASHBOARD,
  memberships: [UNLIMITED_WITH_BONUS, PAYMENT_FAILED, CANCELLING_IN_TERM],
  attention: [
    { kind: 'payment_failed', membershipId: PAYMENT_FAILED.membershipId, name: PAYMENT_FAILED.name, billing: 'monthly', card: { brand: 'visa', last4: '1234' }, paymentFailed: FAILED_PAYMENT },
    { kind: 'payment_needed', bookingId: PAY_FOR_BOOKING.bookingId, name: PAY_FOR_BOOKING.name, startsAt: PAY_FOR_BOOKING.startsAt, payBy: PAY_FOR_BOOKING.payBy },
    { kind: 'card_expiring', brand: 'visa', last4: '1234', expMonth: 11, expYear: 2026, expired: false },
    { kind: 'pass_expiring', passId: SESSION_PASS.passId, name: SESSION_PASS.name, expiresOn: SESSION_PASS.expiresOn, sessionsLeft: 3, sessions: 5 },
    { kind: 'membership_cancelling', membershipId: CANCELLING_IN_TERM.membershipId, name: CANCELLING_IN_TERM.name, billing: 'monthly', endsOn: '2026-12-12' },
  ],
  nextVisit: { ...PAY_FOR_BOOKING, daysAway: 3 },
}

/** W92n, not drawn: Dashboard (Full) with a booking waiting for its payment, listed first (L-A14); it is the next visit too. */
export const BOOKING_TO_PAY: CustomerDashboardOutput = {
  ...FULL_DASHBOARD,
  attention: [{ kind: 'payment_needed', bookingId: PAY_FOR_BOOKING.bookingId, name: PAY_FOR_BOOKING.name, startsAt: PAY_FOR_BOOKING.startsAt, payBy: PAY_FOR_BOOKING.payBy }, ...FULL_DASHBOARD.attention],
  nextVisit: { ...PAY_FOR_BOOKING, daysAway: 5 },
}

/** The same once it is paid for (or its payment is still being confirmed, when it is held as paid for): its item gone, the visit an ordinary one. */
export const BOOKING_PAID_FOR: CustomerDashboardOutput = { ...FULL_DASHBOARD, nextVisit: { ...PAY_FOR_BOOKING, tag: 'upcoming', payBy: null, paid: { money: '15.00', credits: 0 }, daysAway: 5 } }

/**
 * W92g, not drawn: Dashboard (Full) with its membership set to end (Figma's cancelling card, 12 November 2026): its stat
 * says so, and Membership ending, last, has Keep my membership.
 */
export const MEMBERSHIP_ENDING: CustomerDashboardOutput = {
  ...FULL_DASHBOARD,
  memberships: [CANCELLING],
  attention: [...FULL_DASHBOARD.attention, { kind: 'membership_cancelling', membershipId: CANCELLING.membershipId, name: CANCELLING.name, billing: 'monthly', endsOn: '2026-11-12' }],
}

/** The same once kept: the membership running again (renewing on 12 November 2026), Membership ending gone. */
export const MEMBERSHIP_KEPT_AGAIN: CustomerDashboardOutput = { ...FULL_DASHBOARD, memberships: [{ ...ACTIVE, membershipId: CANCELLING.membershipId }] }

/** Not drawn: the saved card's last month has gone by (it stays the card saved until it is replaced); a visit tomorrow. */
export const CARD_EXPIRED: CustomerDashboardOutput = {
  ...SPARSE_DASHBOARD,
  attention: [{ kind: 'card_expiring', brand: 'mastercard', last4: '4444', expMonth: 10, expYear: 2026, expired: true }],
  nextVisit: { ...NEXT_BOOKING, daysAway: 1 },
  info: { ...SPARSE_DASHBOARD.info, card: { brand: 'mastercard', last4: '4444' } },
}
