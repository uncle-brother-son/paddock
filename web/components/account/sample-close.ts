import type { AccountCloseBlocker, AccountCloseOutput, AccountCloseQuote, AccountExport, AccountExportState } from '@/contracts/account-close'
import type { AccountWrite } from '@/lib/account/writes'

import { refused } from './sample-writes'

// W92o: the Worker's answers for Close my account and Download my data, as a story or a test gives them, with Figma's own
// customer in them (02 Designs - Stage 1: blocked 1067:7981, confirm 1067:8100, enter code 1086:13933, closed 1067:8329;
// Preferences' Your data 1062:8200), and the ones Figma doesn't draw. Each refusal is in the Worker's words
// (server/rules/customer/close-words.ts), held to them by lib/account/close.test.ts. W92o2: Figma's customer closes with a
// membership, and nobody can now (WQ253): what is left of theirs on the pages after the list is the pass.

const EMAIL = 'bob@gmail.com'

/** Nothing in the way, and Figma's 3 sessions left on a pass (1067:8152). */
export const CLOSE_QUOTE: AccountCloseQuote = {
  email: EMAIL,
  canClose: true,
  waitUntil: null,
  blockers: [],
  passes: [{ passId: 'pass-all-access', name: '5 Session - All-Access', sessionsLeft: 3 }],
}

/** G13: no pass. */
export const CLOSE_QUOTE_NOTHING: AccountCloseQuote = { ...CLOSE_QUOTE, passes: [] }

/** Two passes. */
export const CLOSE_QUOTE_SEVERAL: AccountCloseQuote = { ...CLOSE_QUOTE, passes: [...CLOSE_QUOTE.passes, { passId: 'pass-core', name: '10 Session - Core', sessionsLeft: 1 }] }

/** What has to be sorted out first, as Figma draws it (1067:8033): two bookings, an event, an order to collect, store credit. */
export const CLOSE_BLOCKERS: AccountCloseBlocker[] = [
  {
    kind: 'bookings',
    bookings: [
      { bookingId: 'booking-thursday', name: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00' },
      { bookingId: 'booking-saturday', name: 'Contrast Therapy', startsAt: '2026-11-14T09:15:00+00:00' },
    ],
  },
  { kind: 'events', events: [{ eventBookingId: 'event-aufguss', name: 'Aufguss Session with Henry', startsAt: '2026-11-21T16:00:00+00:00' }] },
  {
    kind: 'orders',
    orders: [{ orderId: 'order-10490', orderNumber: 'PAD-10490', items: [{ kind: 'product', name: 'The Paddock T-Shirt', count: 1, amount: null, billing: null }], toPost: false }],
  },
  { kind: 'store_credit', amount: '30.00' },
]

/** With anything in the way, or in the seven days after a change of email (`waitUntil`), nothing of what closing would do is given. */
export const blockedBy = (blockers: AccountCloseBlocker[], waitUntil: string | null = null): AccountCloseQuote => ({ email: EMAIL, canClose: false, waitUntil, blockers, passes: [] })

export const CLOSE_QUOTE_BLOCKED: AccountCloseQuote = blockedBy(CLOSE_BLOCKERS)

/** WQ254: the email was changed on 10 November, and nothing else is in the way. */
export const CLOSE_QUOTE_WAITS: AccountCloseQuote = blockedBy([], '2026-11-17')

// WQ253: a membership is in the way until it has ended.
type CloseMembership = Extract<AccountCloseBlocker, { kind: 'membership' }>
/** It still renews. */
export const MEMBERSHIP_RENEWING: CloseMembership = { kind: 'membership', membershipId: 'membership-core', name: 'Core - 4 Sessions', state: 'renewing', endsOn: null }
/** It has been cancelled, and ends on 12 December. */
export const MEMBERSHIP_ENDING: CloseMembership = { kind: 'membership', membershipId: 'membership-yearly', name: 'All-Access - Unlimited', state: 'ending', endsOn: '2026-12-12' }
/** Its last day has gone by and Stripe still has it. */
export const MEMBERSHIP_PAST_ITS_END: CloseMembership = { ...MEMBERSHIP_RENEWING, state: 'past_end' }

/**
 * The rows Figma doesn't draw (G12, WQ243, WQ253): money they owe, their memberships, money owed to them, what is still on its
 * way, and (W92o3) a payment staff have to check with them.
 */
export const CLOSE_MONEY_BLOCKERS: AccountCloseBlocker[] = [
  { kind: 'bookings_to_pay', bookings: [{ bookingId: 'booking-unpaid', name: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00' }] },
  {
    kind: 'orders',
    orders: [{ orderId: 'order-10491', orderNumber: 'PAD-10491', items: [{ kind: 'product', name: 'Cap', count: 2, amount: null, billing: null }, { kind: 'gift_card', name: '', count: 1, amount: '60.00', billing: null }], toPost: true }],
  },
  { kind: 'memberships_to_pay', memberships: [{ membershipId: 'membership-core', name: 'Core - 4 Sessions' }] },
  MEMBERSHIP_RENEWING,
  MEMBERSHIP_ENDING,
  { kind: 'owed_to_you', amount: '20.00' },
  { kind: 'refund_open' },
  { kind: 'payment_open' },
  { kind: 'payment_to_check' },
]

/** The code is on its way: it works for ten minutes, and another can be asked for after one. */
export const CODE_SENT: AccountWrite<{ expiresAt: string; againAt: string }> = { kind: 'done', answer: { expiresAt: '2099-01-01T09:10:00+00:00', againAt: '2099-01-01T09:01:00+00:00' } }

export const CLOSED: AccountWrite<AccountCloseOutput> = { kind: 'done', answer: { closed: true } }

// The refusals, in the Worker's words.
export const CLOSE_OFF = refused('Sorry, we can’t make this change online right now. Please try again later.', 'switched_off')
export const CODE_WRONG = refused('That code isn’t right or has expired. Check the latest email, or resend a new code.', 'code_wrong', 'code')
export const CODE_EXPIRED = refused('That code can’t be used any more. Please resend a new code.', 'code_expired', 'code')
export const CODE_TOO_SOON = refused('Please wait a minute before asking for another code.', 'too_soon')
export const CODES_ALL_SENT = refused('We’ve sent you 5 codes in the last hour. Please wait a while before asking for another.', 'too_soon')
export const CLOSE_TRY_AGAIN = refused('Nothing has changed. Please try again.', 'try_again')
/** Something came up since the page was read (a booking made at the desk, say): the list as it now stands. */
export const CLOSE_NOW_BLOCKED = {
  ...refused('There’s something to sort out before you can close your account. Please take a look and try again.', 'blocked'),
  quote: blockedBy(CLOSE_BLOCKERS.slice(0, 1)),
}
/** Q18: a session has been used since they confirmed, so two are left to lose. */
export const CLOSE_FIGURES_CHANGED = {
  ...refused('Your passes have changed since you opened this. Please check them and confirm again.', 'figures_changed'),
  quote: { ...CLOSE_QUOTE, passes: [{ passId: 'pass-all-access', name: '5 Session - All-Access', sessionsLeft: 2 }] } satisfies AccountCloseQuote,
}

/** WQ254: the email was changed on 10 November, found by a press, with the page as it now stands. */
const EMAIL_CHANGED = 'For your security, you can do this from 17 November 2026, 7 days after your email address was changed.'
export const CLOSE_EMAIL_CHANGED = { ...refused(EMAIL_CHANGED, 'email_changed'), quote: CLOSE_QUOTE_WAITS }

/** No copy of their data asked for yet. */
export const NO_COPY_YET: AccountExport = { email: EMAIL, latest: null, againAt: null, waitUntil: null }
/** A copy asked for and still to go, as the press answers. */
export const COPY_ASKED: AccountExportState = { latest: { askedAt: '2026-11-10T09:00:00+00:00', sent: false }, againAt: '2026-11-10T10:00:00+00:00', waitUntil: null }
/** The same copy, gone; another can be asked for in an hour from when it was asked. */
export const COPY_SENT: AccountExport = { email: EMAIL, latest: { askedAt: '2026-11-10T09:00:00+00:00', sent: true }, againAt: '2026-11-10T10:00:00+00:00', waitUntil: null }
/** The hour has gone by. */
export const COPY_SENT_LONG_AGO: AccountExport = { ...COPY_SENT, againAt: null }
/** WQ254: none can be asked for until seven days after the change of email. */
export const COPY_WAITS: AccountExport = { ...NO_COPY_YET, waitUntil: '2026-11-17' }
export const COPY_EMAIL_CHANGED = refused(EMAIL_CHANGED, 'email_changed')
export const COPY_TOO_SOON = refused('You can ask for one copy an hour. Please try again a little later.', 'too_soon')
