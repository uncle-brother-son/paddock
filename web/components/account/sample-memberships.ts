import type { CustomerMembership, CustomerMembershipsOutput } from '@/contracts/customer-account'

// W92c: the Worker's read (GET /api/v1/customer/memberships) as the account's Membership stories answer it. Each is
// one of MembershipCard's seven states (Figma 04 Components 1104:19510) with Figma's own words where the Worker would
// give them ("Core - 4 Sessions", £45, a card ending 1234, member since 12 September 2026), and what the Worker's rules
// make where Figma's can't be (briefs/W92c-report.md lists each):
// - a Herd member joined the Herd: Figma's every card says "Joins the Herd 12 March 2027", six months from 12 September
//   2026, so the Herd cards here started a year earlier;
// - a failed payment gives no session credits: none are given while a renewal is unpaid, so no period runs and no
//   reset day is known (Figma draws the active card's);
// - a cancelling card has no reset day when its credits would reset only on the day it ends (Figma draws one), and no
//   Herd day when it ends first (Figma draws "Joins the Herd 12 March 2027" on a membership ending 12 November 2026);
// - two credit periods (Figma's Herd card) can't arise today (a period is given on its own first day, and a period
//   that has ended is not listed), but the read allows them, so the story keeps Figma's layout.

/** Herd Member=no, Status=active (1104:19509). */
export const ACTIVE: CustomerMembership = {
  membershipId: 'membership-active',
  name: 'Core - 4 Sessions',
  level: 'core',
  billing: 'monthly',
  status: 'active',
  startedOn: '2026-09-12',
  endsOn: null,
  creditsResetOn: '2026-11-12',
  sessionCredits: [
    {
      from: '2026-10-12',
      until: '2026-11-12',
      unlimited: false,
      credits: 4,
      left: 2,
      used: [
        { on: '2026-10-29', name: 'Contrast Therapy' },
        { on: '2026-10-20', name: 'Contrast Therapy' },
      ],
    },
  ],
  addOnCredits: { left: 1, of: 1 },
  herd: { member: false, on: '2027-03-12' },
  nextPayment: { amount: '45.00', on: '2026-11-12' },
  minimumTerm: { months: 2, complete: true },
  card: { brand: 'visa', last4: '1234' },
  paymentFailed: null,
  offers: { cancel: true },
}

/** Herd Member=yes, Status=active (1104:19508; the desktop and phone frames' card): two periods, as drawn. */
export const HERD_ACTIVE: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-herd',
  startedOn: '2025-09-12',
  sessionCredits: [
    ACTIVE.sessionCredits[0] as CustomerMembership['sessionCredits'][number],
    { from: '2026-11-12', until: '2026-12-12', unlimited: false, credits: 4, left: 3, used: [{ on: '2026-11-22', name: 'Contrast Therapy' }] },
  ],
  herd: { member: true, on: '2026-03-12' },
}

/** Herd Member=yes, one period: Session credits' tag beside its title (as every other drawn card). */
export const HERD_ONE_PERIOD: CustomerMembership = { ...HERD_ACTIVE, membershipId: 'membership-herd-one', sessionCredits: ACTIVE.sessionCredits }

/**
 * Herd Member=no, Status=payment failed (1170:11838), as the Worker answers it: the renewal of 12 November unpaid,
 * Stripe trying again on 13 November (WQ194), one booking to pay by 14 November.
 */
export const PAYMENT_FAILED: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-failed',
  status: 'payment_failed',
  creditsResetOn: null,
  sessionCredits: [],
  paymentFailed: { amount: '45.00', dueOn: '2026-11-12', nextTry: { kind: 'on', day: '2026-11-13' }, bookingsToPay: 1, payBy: '2026-11-14T18:00:00+00:00' },
  offers: { cancel: false },
}

/** Herd Member=yes, Status=payment failed (1170:11937). */
export const HERD_PAYMENT_FAILED: CustomerMembership = { ...PAYMENT_FAILED, membershipId: 'membership-herd-failed', startedOn: '2025-09-12', herd: { member: true, on: '2026-03-12' } }

/** Not drawn: Stripe won't try again (its last try failed), and no booking to pay. */
export const LAST_TRY: CustomerMembership = {
  ...PAYMENT_FAILED,
  membershipId: 'membership-last-try',
  paymentFailed: { amount: '45.00', dueOn: '2026-11-12', nextTry: { kind: 'none' }, bookingsToPay: 0, payBy: null },
}

/** Not drawn: Stripe couldn't be read just then (the page says nothing of a try), and two bookings to pay. */
export const TRY_UNKNOWN: CustomerMembership = {
  ...PAYMENT_FAILED,
  membershipId: 'membership-try-unknown',
  paymentFailed: { amount: '45.00', dueOn: '2026-11-12', nextTry: { kind: 'unknown' }, bookingsToPay: 2, payBy: '2026-11-14T18:00:00+00:00' },
}

/** Herd Member=no, Status=cancelling (1170:11890): ends 12 November, no payment left, before its Herd day. */
export const CANCELLING: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-cancelling',
  status: 'cancelling',
  endsOn: '2026-11-12',
  creditsResetOn: null,
  herd: { member: false, on: null },
  nextPayment: null,
  offers: { cancel: false },
}

/** Herd Member=yes, Status=cancelling (1170:11989). */
export const HERD_CANCELLING: CustomerMembership = { ...CANCELLING, membershipId: 'membership-herd-cancelling', startedOn: '2025-09-12', herd: { member: true, on: '2026-03-12' } }

/** Not drawn: cancelled inside the minimum term, so one payment is still to come before it ends. */
export const CANCELLING_IN_TERM: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-cancelling-in-term',
  status: 'cancelling',
  startedOn: '2026-10-12',
  endsOn: '2026-12-12',
  sessionCredits: [{ from: '2026-10-12', until: '2026-11-12', unlimited: false, credits: 4, left: 3, used: [{ on: '2026-10-29', name: 'Contrast Therapy' }] }],
  herd: { member: false, on: null },
  minimumTerm: { months: 2, complete: false },
  offers: { cancel: false },
}

/**
 * W92g, not drawn: active inside its minimum term (started 12 October), so a cancel ends it on 12 December with one more
 * payment, 12 November (sample-writes.ts, MEMBERSHIP_QUOTE_IN_TERM).
 */
export const ACTIVE_IN_TERM: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-in-term',
  startedOn: '2026-10-12',
  sessionCredits: CANCELLING_IN_TERM.sessionCredits,
  herd: { member: false, on: '2027-04-12' },
  minimumTerm: { months: 2, complete: false },
}

/**
 * W92g, not drawn: started 25 October, its payments moved to the 15th (a payment date change), so a cancel ends it on 25
 * December with two more payments, 15 November and 15 December (MEMBERSHIP_QUOTE_TWO_PAYMENTS).
 */
export const ACTIVE_MOVED: CustomerMembership = {
  ...ACTIVE_IN_TERM,
  membershipId: 'membership-moved',
  startedOn: '2026-10-25',
  creditsResetOn: '2026-11-15',
  sessionCredits: [{ from: '2026-10-25', until: '2026-11-15', unlimited: false, credits: 4, left: 3, used: [{ on: '2026-10-29', name: 'Contrast Therapy' }] }],
  herd: { member: false, on: '2027-04-25' },
  nextPayment: { amount: '45.00', on: '2026-11-15' },
}

/** Herd Member=no, Status=ended (1185:4087; the Ended frames' card). */
export const ENDED: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-ended',
  status: 'ended',
  endsOn: '2026-11-12',
  creditsResetOn: null,
  sessionCredits: [],
  addOnCredits: null,
  herd: null,
  nextPayment: null,
  minimumTerm: null,
  card: null,
  offers: { cancel: false },
}

/**
 * Not drawn: a yearly unlimited plan (the live Champion's shape): "Unlimited", no reset day under the title, no minimum
 * term. W92c2a (the W92c2 review's should-fix 7): its add-on credits' reset day, the period's `until` ("Resets on 1
 * December").
 */
export const UNLIMITED: CustomerMembership = {
  membershipId: 'membership-unlimited',
  name: 'Champion - All-Access',
  level: 'all_access',
  billing: 'yearly',
  status: 'active',
  startedOn: '2026-02-01',
  endsOn: null,
  creditsResetOn: null,
  sessionCredits: [
    {
      from: '2026-11-01',
      until: '2026-12-01',
      unlimited: true,
      credits: null,
      left: null,
      used: [
        { on: '2026-11-08', name: 'Contrast Therapy' },
        { on: '2026-11-03', name: 'Private Sauna (60 min)' },
      ],
    },
  ],
  addOnCredits: { left: 3, of: 4, resetsOn: '2026-12-01' },
  herd: { member: true, on: '2026-02-01' },
  nextPayment: { amount: '1600.00', on: '2027-02-01' },
  minimumTerm: null,
  card: { brand: 'mastercard', last4: '4444' },
  paymentFailed: null,
  offers: { cancel: true },
}

/** Not drawn: a plan with no add-on credits and none held (no Add-on credits section), with no credit used yet. */
export const NO_ADD_ONS: CustomerMembership = {
  ...ACTIVE,
  membershipId: 'membership-no-add-ons',
  name: 'Trial - Core',
  sessionCredits: [{ from: '2026-11-03', until: '2026-12-03', unlimited: false, credits: 4, left: 4, used: [] }],
  creditsResetOn: '2026-12-03',
  addOnCredits: null,
  startedOn: '2026-11-03',
  herd: { member: false, on: '2027-05-03' },
  nextPayment: { amount: '30.00', on: '2026-12-03' },
  minimumTerm: { months: 2, complete: false },
}

/** Not drawn: the club set the Herd by hand: in it with no day, and kept out of it with none. */
export const HERD_BY_HAND: CustomerMembership = { ...HERD_ONE_PERIOD, membershipId: 'membership-herd-by-hand', herd: { member: true, on: null } }
export const KEPT_OUT: CustomerMembership = { ...ACTIVE, membershipId: 'membership-kept-out', herd: { member: false, on: null } }

/**
 * W92c2 (WQ201), not drawn: bonus add-on credits the club gave, beside the month's own ("1 of 1 left + 2 bonus"); the
 * month's own spent and the bonus left ("0 of 1 left + 2 bonus"); a plan that gives none, with a bonus alone ("1 bonus
 * credit"); and before the Herd ("1 credit + 2 bonus").
 */
export const HERD_BONUS: CustomerMembership = { ...HERD_ONE_PERIOD, membershipId: 'membership-herd-bonus', addOnCredits: { left: 1, of: 1, bonus: 2 } }
export const HERD_BONUS_OWN_SPENT: CustomerMembership = { ...HERD_ONE_PERIOD, membershipId: 'membership-herd-bonus-spent', addOnCredits: { left: 0, of: 1, bonus: 2 } }
export const HERD_BONUS_ALONE: CustomerMembership = { ...HERD_ONE_PERIOD, membershipId: 'membership-herd-bonus-alone', addOnCredits: { left: 0, of: null, bonus: 1 } }
export const BONUS_BEFORE_HERD: CustomerMembership = { ...ACTIVE, membershipId: 'membership-bonus-before-herd', addOnCredits: { left: 1, of: 1, bonus: 2 } }

/**
 * W110, not drawn: a membership from Wix with no card here yet (no minimum term; no card shown for it, whatever the account
 * has saved); a card added, still being set up; and its payment day come with no card: adding one takes the payment.
 */
export const WAITING_FOR_CARD: CustomerMembership = { ...ACTIVE, membershipId: 'membership-waiting', minimumTerm: null, card: null, waitingForCard: { settingUp: false } }
export const SETTING_UP_CARD: CustomerMembership = { ...WAITING_FOR_CARD, membershipId: 'membership-setting-up', waitingForCard: { settingUp: true } }
export const WAITING_PAYMENT_DUE: CustomerMembership = {
  ...LAST_TRY,
  membershipId: 'membership-waiting-due',
  minimumTerm: null,
  card: null,
  paymentFailed: { amount: '45.00', dueOn: '2026-11-12', nextTry: { kind: 'none' }, bookingsToPay: 1, payBy: '2026-11-14T18:00:00+00:00', takenOnSave: true, noCardYet: { by: '2026-11-14', settingUp: false } },
  waitingForCard: { settingUp: false },
}
/** W110b, not drawn: its payment day has come, and its three days haven't started (the Wix emails are off): it runs on, with the payment due. */
export const WAITING_NOT_TOLD: CustomerMembership = { ...WAITING_FOR_CARD, membershipId: 'membership-waiting-not-told', waitingForCard: { settingUp: false, due: true } }

/** The pages' answers. */
export const ONE_ACTIVE: CustomerMembershipsOutput = { memberships: [ACTIVE] }
export const ONE_HERD: CustomerMembershipsOutput = { memberships: [HERD_ACTIVE] }
export const ONE_ENDED: CustomerMembershipsOutput = { memberships: [ENDED] }
export const NO_MEMBERSHIPS: CustomerMembershipsOutput = { memberships: [] }

/** Not drawn: two running memberships (as one live customer has: a yearly Champion and a monthly Foal) and an ended one. */
export const TWO_RUNNING: CustomerMembershipsOutput = {
  memberships: [UNLIMITED, { ...ACTIVE, name: 'Foal - Core', membershipId: 'membership-foal' }, { ...ENDED, name: 'Foal - All-Access', membershipId: 'membership-old', startedOn: '2026-05-12', endsOn: '2026-08-12' }],
}

/** Not drawn: two ended memberships and none running: Rejoin on the latest to end only. */
export const TWO_ENDED: CustomerMembershipsOutput = {
  memberships: [ENDED, { ...ENDED, name: 'Foal - All-Access', membershipId: 'membership-older', startedOn: '2026-03-01', endsOn: '2026-06-01' }],
}

/** Every state of the card, for the stories that show each (and its Herd variant) one under another. */
export const EVERY_STATE: CustomerMembershipsOutput = {
  memberships: [ACTIVE, HERD_ACTIVE, PAYMENT_FAILED, HERD_PAYMENT_FAILED, CANCELLING, HERD_CANCELLING, ENDED],
}

/** Every state Figma doesn't draw. */
export const NOT_DRAWN: CustomerMembershipsOutput = {
  memberships: [LAST_TRY, TRY_UNKNOWN, CANCELLING_IN_TERM, UNLIMITED, NO_ADD_ONS, HERD_BY_HAND, KEPT_OUT, HERD_ONE_PERIOD],
}

/** W110, not drawn: the memberships from Wix with no card yet. */
export const FROM_WIX: CustomerMembershipsOutput = { memberships: [WAITING_FOR_CARD, SETTING_UP_CARD, WAITING_PAYMENT_DUE, WAITING_NOT_TOLD] }

/** W92c2 (WQ201), not drawn: bonus add-on credits. */
export const BONUS_CREDITS: CustomerMembershipsOutput = {
  memberships: [HERD_BONUS, HERD_BONUS_OWN_SPENT, HERD_BONUS_ALONE, BONUS_BEFORE_HERD],
}

/** W92g: the pages its Cancel membership and Keep my membership stories open on. */
export const ONE_CANCELLING: CustomerMembershipsOutput = { memberships: [CANCELLING] }
export const ONE_IN_TERM: CustomerMembershipsOutput = { memberships: [ACTIVE_IN_TERM] }
export const ONE_MOVED: CustomerMembershipsOutput = { memberships: [ACTIVE_MOVED] }
export const ONE_YEARLY: CustomerMembershipsOutput = { memberships: [UNLIMITED] }
