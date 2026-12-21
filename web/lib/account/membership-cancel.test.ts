import { describe, expect, it } from 'vitest'

import { ACTIVE, ACTIVE_IN_TERM, ACTIVE_MOVED, CANCELLING, PAYMENT_FAILED, UNLIMITED } from '@/components/account/sample-memberships'
import {
  MEMBERSHIP_ALREADY_ENDING,
  MEMBERSHIP_CANCEL_STRIPE_REFUSED,
  MEMBERSHIP_CANCELLED,
  MEMBERSHIP_CANCELLED_CONFIRMING,
  MEMBERSHIP_DATE_CHANGING,
  MEMBERSHIP_FIGURES_CHANGED,
  MEMBERSHIP_FIGURES_CHANGED_BARE,
  MEMBERSHIP_KEEP_STILL_SENDING,
  MEMBERSHIP_KEEP_STRIPE_REFUSED,
  MEMBERSHIP_KEPT,
  MEMBERSHIP_KEPT_CONFIRMING,
  MEMBERSHIP_NO_RENEWAL_DATE,
  MEMBERSHIP_NOT_ACTIVE,
  MEMBERSHIP_NOT_FOUND,
  MEMBERSHIP_NOTHING_TO_KEEP,
  MEMBERSHIP_QUOTE,
  MEMBERSHIP_QUOTE_IN_TERM,
  MEMBERSHIP_QUOTE_TWO_PAYMENTS,
  MEMBERSHIP_QUOTE_YEARLY,
  MEMBERSHIP_RENEWS_TODAY,
  MEMBERSHIP_STILL_SENDING,
  MEMBERSHIPS_OFF,
  NO_WRITES,
} from '@/components/account/sample-writes'
import { customerMembershipCancelOutputSchema, customerMembershipCancelQuoteSchema, customerMembershipKeepOutputSchema, customerMembershipsOutputSchema, type CustomerMembershipCancelQuote } from '@/contracts/customer-account'
import { CUSTOMER_MEMBERSHIP_WORDS } from '@/server/rules/customer/membership-words'

import { membershipCard } from './membership'
import { changedQuoteOf, keepPressOf, MEMBERSHIP_FIGURES_CHANGED as CHANGED_REASON, membershipCancelCallsOf, membershipCancelledToast, membershipKeptToast, membershipQuoteView, type MembershipQuoteView } from './membership-cancel'
import { MEMBERSHIP_PRESSES } from './presses'
import type { AccountWrite, AccountWrites } from './writes'

// W92g: what the account says about cancelling and keeping a membership online, from the Worker's quote and answers
// (server/rules/customer/membership-cancel.ts): the popup's question, summary and note (Figma's Cancel membership,
// 1170:12340 and 1177:20580, word for word but for the money, WQ123's "£45", and one word, "from" for "after"), G20's
// payments still to make (the lead's draft), its refusals in the Worker's words, the calls, and the toasts.

/** A quote's popup as words: the question, the summary's lines, the note; or why not. */
function wordsOf(view: MembershipQuoteView) {
  if (view.kind === 'blocked') return { blocked: view.words }
  return { question: view.question, rows: view.rows.map((row) => [row.label, row.value]), note: view.note }
}

describe('the presses (WQ198: built, so shown)', () => {
  it('Cancel membership on an active card; Keep my membership on a cancelling one; neither on a failed payment (W40 refuses both: not_active)', () => {
    // W92h's Update card is on every card still running (lib/account/card.test.ts); these are the cancel's and the keep's.
    const actions = (membership: Parameters<typeof membershipCard>[0]) =>
      membershipCard(membership, MEMBERSHIP_PRESSES)
        .actions.filter((action) => action.kind !== 'update_card')
        // W96's Change plan is lib/account/plan-change.test.ts's: none of these offers it.
        .map((action) => [action.kind, action.words, action.primary])
    expect(actions(ACTIVE)).toEqual([['cancel', 'Cancel membership', false]])
    expect(actions(CANCELLING)).toEqual([['keep', 'Keep my membership', false]])
    expect(actions(PAYMENT_FAILED)).toEqual([])
    expect(actions({ ...CANCELLING, status: 'payment_failed' })).toEqual([])
    expect(MEMBERSHIP_PRESSES).toEqual({ updateCard: true, cancelMembership: true, keepMembership: true, payNow: true, changePlan: true })
  })

  it('a Keep press is its membership’s own (its key is never another membership’s)', () => {
    expect([keepPressOf('membership-a'), keepPressOf('membership-b')]).toEqual(['keep:membership-a', 'keep:membership-b'])
  })
})

describe('the popup (Cancel membership 1170:12340, 1177:20580)', () => {
  it('Figma’s popup, word for word but for "from": no more payments, the minimum term complete', () => {
    expect(wordsOf(membershipQuoteView(MEMBERSHIP_QUOTE))).toEqual({
      question: 'Your membership will end on 12 November 2026, at the end of your current month.',
      rows: [
        ['Membership ends', '12 November 2026'],
        ['Payments left', 'None'],
        ['Credits', 'Usable until the end date'],
      ],
      // Figma: "Bookings after 12 November": the day it ends is the first day it no longer covers.
      note: 'Your 2-month minimum term is complete, so there are no more payments. Bookings from 12 November will need paying for or cancelling. You can change your mind any time before then.',
    })
  })

  it('G20 (the lead’s draft): inside the minimum term, one more payment; two after a payment date change', () => {
    expect(wordsOf(membershipQuoteView(MEMBERSHIP_QUOTE_IN_TERM))).toEqual({
      question: 'Your membership will end on 12 December 2026. You have 1 more payment of £45 to make, on 12 November 2026.',
      rows: [
        ['Membership ends', '12 December 2026'],
        ['Payments left', '1 payment of £45'],
        ['Credits', 'Usable until the end date'],
      ],
      note: 'You’re still within your 2-month minimum term, so this payment is still due. Bookings from 12 December will need paying for or cancelling. You can change your mind any time before then.',
    })
    expect(wordsOf(membershipQuoteView(MEMBERSHIP_QUOTE_TWO_PAYMENTS))).toEqual({
      question: 'Your membership will end on 25 December 2026. You have 2 more payments of £45 to make, on 15 November 2026 and 15 December 2026.',
      rows: [
        ['Membership ends', '25 December 2026'],
        ['Payments left', '2 payments of £45'],
        ['Credits', 'Usable until the end date'],
      ],
      note: 'You’re still within your 2-month minimum term, so these payments are still due. Bookings from 25 December will need paying for or cancelling. You can change your mind any time before then.',
    })
  })

  it('not drawn: payments of different amounts are each named; a yearly membership ends at its renewal with no minimum term', () => {
    const mixed: CustomerMembershipCancelQuote = {
      ...MEMBERSHIP_QUOTE_TWO_PAYMENTS,
      paymentsLeft: [
        { on: '2026-11-15', amount: '45.00' },
        { on: '2026-12-15', amount: '47.50' },
      ],
    }
    const view = wordsOf(membershipQuoteView(mixed))
    expect([view.question, view.rows?.[1]]).toEqual(['Your membership will end on 25 December 2026. You have 2 more payments to make: £45 on 15 November 2026 and £47.50 on 15 December 2026.', ['Payments left', '2 payments']])
    expect(wordsOf(membershipQuoteView(MEMBERSHIP_QUOTE_YEARLY))).toEqual({
      question: 'Your membership will end on 1 February 2027, at the end of your current year.',
      rows: [
        ['Membership ends', '1 February 2027'],
        ['Payments left', 'None'],
        ['Credits', 'Usable until the end date'],
      ],
      note: 'There are no more payments. Bookings from 1 February will need paying for or cancelling. You can change your mind any time before then.',
    })
  })

  it('W143: a £0 plan (a staff plan) inside its minimum term: no £0 payment in the words, which the cancel still sends back as it came; a paid member’s popup is unchanged', () => {
    const free: CustomerMembershipCancelQuote = { ...MEMBERSHIP_QUOTE_IN_TERM, paymentsLeft: [{ on: '2026-11-12', amount: '0.00' }] }
    const view = membershipQuoteView(free)
    expect(wordsOf(view)).toEqual({
      question: 'Your membership will end on 12 December 2026. There are no more payments to make.',
      rows: [
        ['Membership ends', '12 December 2026'],
        ['Payments left', 'None'],
        ['Credits', 'Usable until the end date'],
      ],
      note: 'Bookings from 12 December will need paying for or cancelling. You can change your mind any time before then.',
    })
    expect(view.kind === 'cancellable' ? view.confirmed : null).toEqual({ endsOn: '2026-12-12', paymentsLeft: [{ on: '2026-11-12', amount: '0.00' }] })
    // Paid: word for word as G20's test above has it.
    expect(wordsOf(membershipQuoteView(MEMBERSHIP_QUOTE_IN_TERM))).toEqual({
      question: 'Your membership will end on 12 December 2026. You have 1 more payment of £45 to make, on 12 November 2026.',
      rows: [
        ['Membership ends', '12 December 2026'],
        ['Payments left', '1 payment of £45'],
        ['Credits', 'Usable until the end date'],
      ],
      note: 'You’re still within your 2-month minimum term, so this payment is still due. Bookings from 12 December will need paying for or cancelling. You can change your mind any time before then.',
    })
    // A paid payment beside a £0 one: only the paid one is said.
    const mixed = wordsOf(membershipQuoteView({ ...MEMBERSHIP_QUOTE_TWO_PAYMENTS, paymentsLeft: [{ on: '2026-11-15', amount: '45.00' }, { on: '2026-12-15', amount: '0.00' }] }))
    expect([mixed.question, mixed.rows?.[1], mixed.note]).toEqual([
      'Your membership will end on 25 December 2026. You have 1 more payment of £45 to make, on 15 November 2026.',
      ['Payments left', '1 payment of £45'],
      'You’re still within your 2-month minimum term, so this payment is still due. Bookings from 25 December will need paying for or cancelling. You can change your mind any time before then.',
    ])
  })

  it('W96 (W111): ending today (a member from Wix past their payment day), it doesn’t say they can change their mind before then; a change of plan still to come is said to go', () => {
    const note = (quote: CustomerMembershipCancelQuote) => wordsOf(membershipQuoteView(customerMembershipCancelQuoteSchema.parse(quote))).note
    expect(note({ ...MEMBERSHIP_QUOTE, endsToday: true })).toBe('Your 2-month minimum term is complete, so there are no more payments. Bookings from 12 November will need paying for or cancelling.')
    expect(note({ ...MEMBERSHIP_QUOTE_YEARLY, endsToday: true })).toBe('There are no more payments. Bookings from 1 February will need paying for or cancelling.')
    expect(note({ ...MEMBERSHIP_QUOTE, dropsPlanChange: true })).toBe(
      'Your 2-month minimum term is complete, so there are no more payments. Your change of plan won’t go ahead. Bookings from 12 November will need paying for or cancelling. You can change your mind any time before then.'
    )
  })

  it('R7: the cancel sends back the day and the payments as the quote gave them, nothing worked out', () => {
    const view = membershipQuoteView(MEMBERSHIP_QUOTE_TWO_PAYMENTS)
    expect(view.kind === 'cancellable' ? view.confirmed : null).toEqual({ endsOn: '2026-12-25', paymentsLeft: MEMBERSHIP_QUOTE_TWO_PAYMENTS.paymentsLeft })
    expect(view.kind === 'cancellable' ? view.confirmed.paymentsLeft : null).toBe(MEMBERSHIP_QUOTE_TWO_PAYMENTS.paymentsLeft)
    // The reason a cancel is refused when they have changed: the popup asks again.
    expect(CHANGED_REASON).toBe('figures_changed')
  })

  it('R8: why it can’t be cancelled now, in the Worker’s words, in the question’s place; none given, the Worker’s fallback', () => {
    for (const quote of [MEMBERSHIP_RENEWS_TODAY, MEMBERSHIP_DATE_CHANGING, MEMBERSHIP_STILL_SENDING, MEMBERSHIP_ALREADY_ENDING, MEMBERSHIP_NOT_ACTIVE, MEMBERSHIP_NO_RENEWAL_DATE]) {
      expect(wordsOf(membershipQuoteView(quote)), quote.blocked?.reason).toEqual({ blocked: quote.blocked?.message })
    }
    expect(wordsOf(membershipQuoteView({ ...MEMBERSHIP_RENEWS_TODAY, blocked: null }))).toEqual({ blocked: CUSTOMER_MEMBERSHIP_WORDS.fallback })
    // A quote saying it can be cancelled but with no day can't be shown as one.
    expect(membershipQuoteView({ ...MEMBERSHIP_QUOTE, endsOn: null }).kind).toBe('blocked')
  })

  it('the samples carry the Worker’s own words (server/rules/customer/membership-words.ts) and are answers it could give', () => {
    const W = CUSTOMER_MEMBERSHIP_WORDS
    expect([MEMBERSHIP_RENEWS_TODAY, MEMBERSHIP_DATE_CHANGING, MEMBERSHIP_STILL_SENDING, MEMBERSHIP_ALREADY_ENDING, MEMBERSHIP_NOT_ACTIVE, MEMBERSHIP_NO_RENEWAL_DATE].map((quote) => quote.blocked?.message)).toEqual([
      W.renewalDueToday,
      W.paymentDateChanging,
      W.stillSending,
      W.alreadyCancelling,
      W.notActive,
      W.noRenewalDate,
    ])
    expect(
      [MEMBERSHIP_FIGURES_CHANGED, MEMBERSHIP_CANCEL_STRIPE_REFUSED, MEMBERSHIP_KEEP_STRIPE_REFUSED, MEMBERSHIP_KEEP_STILL_SENDING, MEMBERSHIP_NOTHING_TO_KEEP, MEMBERSHIP_NOT_FOUND, MEMBERSHIPS_OFF].map((one) => [one.reason, one.message])
    ).toEqual([
      ['figures_changed', W.figuresChanged],
      ['stripe_refused', W.stripeRefusedCancel],
      ['stripe_refused', W.stripeRefusedKeep],
      ['still_sending', W.stillSending],
      ['not_cancelling', W.notCancelling],
      ['membership_not_found', W.notFound],
      ['switched_off', W.switchedOff],
    ])
    expect(MEMBERSHIP_CANCELLED_CONFIRMING.confirming?.message).toBe(W.confirming)
    for (const quote of [MEMBERSHIP_QUOTE, MEMBERSHIP_QUOTE_IN_TERM, MEMBERSHIP_QUOTE_TWO_PAYMENTS, MEMBERSHIP_QUOTE_YEARLY, MEMBERSHIP_RENEWS_TODAY, MEMBERSHIP_NO_RENEWAL_DATE]) {
      expect(customerMembershipCancelQuoteSchema.safeParse(quote).success, quote.membershipId).toBe(true)
    }
    for (const done of [MEMBERSHIP_CANCELLED, MEMBERSHIP_CANCELLED_CONFIRMING]) expect(customerMembershipCancelOutputSchema.safeParse(done).success).toBe(true)
    for (const done of [MEMBERSHIP_KEPT, MEMBERSHIP_KEPT_CONFIRMING]) expect(customerMembershipKeepOutputSchema.safeParse(done).success).toBe(true)
    expect(customerMembershipsOutputSchema.safeParse({ memberships: [ACTIVE_IN_TERM, ACTIVE_MOVED, UNLIMITED] }).success).toBe(true)
    // Each quote is its card's: the day it ends is its card's next payment, or its minimum term's end.
    expect([MEMBERSHIP_QUOTE.membershipId, MEMBERSHIP_QUOTE_IN_TERM.membershipId, MEMBERSHIP_QUOTE_TWO_PAYMENTS.membershipId, MEMBERSHIP_QUOTE_YEARLY.membershipId]).toEqual([
      ACTIVE.membershipId,
      ACTIVE_IN_TERM.membershipId,
      ACTIVE_MOVED.membershipId,
      UNLIMITED.membershipId,
    ])
    expect([MEMBERSHIP_QUOTE.endsOn, MEMBERSHIP_QUOTE_IN_TERM.paymentsLeft[0]?.on, MEMBERSHIP_QUOTE_TWO_PAYMENTS.paymentsLeft[0]?.on, MEMBERSHIP_QUOTE_YEARLY.endsOn]).toEqual([
      ACTIVE.nextPayment?.on,
      ACTIVE_IN_TERM.nextPayment?.on,
      ACTIVE_MOVED.nextPayment?.on,
      UNLIMITED.nextPayment?.on,
    ])
  })

  it('the calls: the quote read for the popup, a refusal as it came; the cancel with its key and the figures shown, to its membership', async () => {
    const asked: unknown[][] = []
    const done = <Answer>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })
    let quote: AccountWrite<CustomerMembershipCancelQuote> = done(MEMBERSHIP_QUOTE)
    const writes: AccountWrites = {
      ...NO_WRITES,
      membershipCancelQuote: async (...args) => {
        asked.push(['membershipCancelQuote', ...args])
        return quote
      },
      membershipCancel: async (...args) => {
        asked.push(['membershipCancel', ...args])
        return done(MEMBERSHIP_CANCELLED)
      },
    }
    const calls = membershipCancelCallsOf(writes, 'membership-active')
    expect(await calls.quote('login')).toEqual({ kind: 'done', answer: membershipQuoteView(MEMBERSHIP_QUOTE) })
    quote = MEMBERSHIPS_OFF
    expect(await calls.quote('login')).toEqual(MEMBERSHIPS_OFF)
    expect(await calls.cancel('login', 'key-1', { endsOn: '2026-11-12', paymentsLeft: [] })).toEqual(done(MEMBERSHIP_CANCELLED))
    expect(asked).toEqual([
      ['membershipCancelQuote', 'login', 'membership-active'],
      ['membershipCancelQuote', 'login', 'membership-active'],
      ['membershipCancel', 'login', 'key-1', 'membership-active', { endsOn: '2026-11-12', paymentsLeft: [] }],
    ])
  })

  it("W92fg-fixes (the W92g report's noticed 10): a cancel refused for changed figures gives the quote as it now stands, shown as the popup shows a quote; none, one its contract won't take, or another refusal's, gives none", () => {
    const moved = { ...MEMBERSHIP_QUOTE, endsOn: '2026-11-15' }
    expect(customerMembershipCancelQuoteSchema.safeParse(MEMBERSHIP_FIGURES_CHANGED.quote).success).toBe(true)
    expect(changedQuoteOf(MEMBERSHIP_FIGURES_CHANGED)).toEqual(membershipQuoteView(moved))
    expect((changedQuoteOf(MEMBERSHIP_FIGURES_CHANGED) as Extract<MembershipQuoteView, { kind: 'cancellable' }>).confirmed).toEqual({ endsOn: '2026-11-15', paymentsLeft: [] })
    expect(changedQuoteOf({ ...MEMBERSHIP_FIGURES_CHANGED, quote: MEMBERSHIP_RENEWS_TODAY })).toEqual({ kind: 'blocked', words: MEMBERSHIP_RENEWS_TODAY.blocked?.message })
    expect(changedQuoteOf(MEMBERSHIP_FIGURES_CHANGED_BARE)).toBeNull()
    expect(changedQuoteOf({ ...MEMBERSHIP_FIGURES_CHANGED, quote: { endsOn: '2026-11-15' } })).toBeNull()
    expect(changedQuoteOf({ ...MEMBERSHIP_CANCEL_STRIPE_REFUSED, quote: moved })).toBeNull()
    expect(changedQuoteOf({ kind: 'done', answer: moved })).toBeNull()
  })
})

describe('the toasts (not drawn: the toasts sheet has none for a membership)', () => {
  it('cancelled: when it ends; kept; Stripe’s answer not clear: the Worker’s words after', () => {
    expect(membershipCancelledToast(MEMBERSHIP_CANCELLED)).toBe('Membership cancelled. It ends on 12 November 2026')
    expect(membershipKeptToast(MEMBERSHIP_KEPT)).toBe('Membership kept')
    expect(membershipCancelledToast(MEMBERSHIP_CANCELLED_CONFIRMING)).toBe('Membership cancelled. It ends on 12 November 2026. We’re confirming this with our payment provider.')
    expect(membershipKeptToast(MEMBERSHIP_KEPT_CONFIRMING)).toBe('Membership kept. We’re confirming this with our payment provider.')
  })
})
