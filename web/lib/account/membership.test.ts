import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ACTIVE,
  CANCELLING,
  CANCELLING_IN_TERM,
  ENDED,
  EVERY_STATE,
  FROM_WIX,
  HERD_ACTIVE,
  HERD_BY_HAND,
  HERD_CANCELLING,
  HERD_ONE_PERIOD,
  HERD_PAYMENT_FAILED,
  KEPT_OUT,
  LAST_TRY,
  NO_ADD_ONS,
  NO_MEMBERSHIPS,
  NOT_DRAWN,
  ONE_ACTIVE,
  ONE_ENDED,
  ONE_HERD,
  PAYMENT_FAILED,
  SETTING_UP_CARD,
  TRY_UNKNOWN,
  TWO_ENDED,
  TWO_RUNNING,
  UNLIMITED,
  WAITING_FOR_CARD,
  WAITING_NOT_TOLD,
  WAITING_PAYMENT_DUE,
} from '@/components/account/sample-memberships'
import { customerMembershipsOutputSchema, type CustomerMembership } from '@/contracts/customer-account'
import { shortDayMonthLine } from '@/lib/dates'
import { membershipsAddress } from '@/lib/memberships/cards'

import { ACCOUNT_ASKS, ACCOUNT_READ_ADDRESS } from './api'
import { accountMembershipCards, membershipCard, membershipHeading, membershipTag, type MembershipCardView } from './membership'
import { MEMBERSHIP_PRESSES, type MembershipPresses } from './presses'

// W92c: what the account's Membership page draws from the Worker's read, and how it asks. Figma's words are checked word
// for word (MembershipCard 1104:19510 and its seven states; WQ123: "£45" for Figma's "£45.00"; WQ194: one try day).

/**
 * Every press off (W92c's day: none built). W92g builds Cancel membership and Keep my membership, W92h Update card
 * (MEMBERSHIP_PRESSES).
 */
const OFF: MembershipPresses = { updateCard: false, cancelMembership: false, keepMembership: false, payNow: false, changePlan: false }
const ON: MembershipPresses = { updateCard: true, cancelMembership: true, keepMembership: true, payNow: true, changePlan: true }

/** A card as words, in the order the page draws them. */
const wordsOf = (card: MembershipCardView) => ({
  title: card.title,
  tag: card.tag,
  meta: card.meta,
  failedNote: card.failedNote,
  periods: card.periods.map((period) => [period.title, period.tag, period.used.map((row) => [row.label, row.value])]),
  addOnCredits: card.addOnCredits,
  rows: card.rows.map((row) => [row.label, row.value]),
  actions: card.actions.map((action) => [action.words, action.primary ? 'primary' : 'secondary']),
})

const card = (membership: CustomerMembership, presses: MembershipPresses = OFF, rejoin = false) => wordsOf(membershipCard(membership, presses, rejoin))

const SUMMARY = [
  ['Next payment', '£45 on 12 November 2026'],
  ['Minimum term', '2 months'],
  ['Herd status', 'Joins the Herd 12 March 2027'],
  ['Member since', '12 September 2026'],
]
const USED = [
  ['Used 29 October', 'Contrast Therapy'],
  ['Used 20 October', 'Contrast Therapy'],
]

describe('MembershipCard: Figma’s seven states, word for word', () => {
  it('Herd Member=no, Status=active (1104:19509)', () => {
    expect(card(ACTIVE, ON)).toEqual({
      title: 'Core - 4 Sessions - Monthly',
      tag: 'Active',
      meta: 'Credits reset on 12 November 2026',
      failedNote: [],
      periods: [[null, '2 of 4 left', USED]],
      addOnCredits: { tag: '1 credit', note: 'Unlocked when you join the Herd on the 12 March 2027' },
      rows: SUMMARY,
      actions: [
        ['Update card (••••1234)', 'secondary'],
        ['Cancel membership', 'secondary'],
      ],
    })
  })

  it('Herd Member=yes, Status=active (1104:19508): two periods, each titled with its days', () => {
    expect(card(HERD_ACTIVE, ON)).toEqual({
      title: 'Core - 4 Sessions - Monthly',
      tag: 'Active',
      meta: 'Credits reset on 12 November 2026',
      failedNote: [],
      periods: [
        ['12 Oct - 12 Nov', '2 of 4 left', USED],
        ['12 Nov - 12 Dec', '3 of 4 left', [['Used 22 November', 'Contrast Therapy']]],
      ],
      addOnCredits: { tag: '1 of 1 left', note: 'Available to spend in your next booking' },
      // Not drawn: a Herd member's row (Figma's every card says "Joins the Herd 12 March 2027").
      rows: [SUMMARY[0], SUMMARY[1], ['Herd status', 'Joined the Herd 12 March 2026'], ['Member since', '12 September 2025']],
      actions: [
        ['Update card (••••1234)', 'secondary'],
        ['Cancel membership', 'secondary'],
      ],
    })
  })

  it('Herd Member=no, Status=payment failed (1170:11838): WQ194’s one try day; Update card primary', () => {
    expect(card(PAYMENT_FAILED, ON)).toEqual({
      title: 'Core - 4 Sessions - Monthly',
      tag: 'Payment failed',
      // None given while the renewal is unpaid: no reset day, no session credits (Figma draws the active card's).
      meta: null,
      failedNote: ['We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.', '1 booking needs paying by 18:00 - Saturday 14 November.'],
      periods: [],
      addOnCredits: { tag: '1 credit', note: 'Unlocked when you join the Herd on the 12 March 2027' },
      rows: SUMMARY,
      // W92g: Figma draws Cancel membership here too, but W40's rule refuses a cancel while a payment has failed
      // (`not_active`), so it isn't offered (WQ198: hidden, not inert).
      actions: [['Update card (••••1234)', 'primary']],
    })
  })

  it('W111: one from Wix past its day with no card says "Card needed", as nothing was tried; every other tag is as it was', () => {
    expect([WAITING_PAYMENT_DUE, { ...WAITING_PAYMENT_DUE, waitingForCard: { settingUp: true } }].map(membershipTag)).toEqual(['Card needed', 'Card needed'])
    expect([ACTIVE, PAYMENT_FAILED, LAST_TRY, TRY_UNKNOWN, CANCELLING, ENDED, WAITING_FOR_CARD, SETTING_UP_CARD, WAITING_NOT_TOLD].map(membershipTag)).toEqual([
      'Active',
      'Payment failed',
      'Payment failed',
      'Payment failed',
      'Ends 12 November',
      'Ended',
      'Active',
      'Active',
      'Active',
    ])
  })

  it('Herd Member=yes, Status=payment failed (1170:11937): the add-on credits stay, but nothing is spendable', () => {
    const words = card(HERD_PAYMENT_FAILED, ON)
    expect(words.tag).toBe('Payment failed')
    expect(words.addOnCredits).toEqual({ tag: '1 of 1 left', note: null })
    // W92g: no Cancel membership while a payment has failed (W40: `not_active`).
    expect(words.actions).toEqual([['Update card (••••1234)', 'primary']])
  })

  it('Herd Member=no, Status=cancelling (1170:11890): "Ends 12 November", Membership ends first, Keep my membership', () => {
    expect(card(CANCELLING, ON)).toEqual({
      title: 'Core - 4 Sessions - Monthly',
      tag: 'Ends 12 November',
      // The credits would reset only on the day it ends: no reset day (Figma draws one).
      meta: null,
      failedNote: [],
      periods: [[null, '2 of 4 left', USED]],
      // It ends before its Herd day: no day is given (Figma draws "12 March 2027").
      addOnCredits: { tag: '1 credit', note: 'Unlocked when you join the Herd' },
      rows: [['Membership ends', '12 November 2026'], SUMMARY[1], ['Herd status', 'Not in the Herd'], SUMMARY[3]],
      actions: [
        ['Update card (••••1234)', 'secondary'],
        ['Keep my membership', 'secondary'],
      ],
    })
  })

  it('Herd Member=yes, Status=cancelling (1170:11989)', () => {
    const words = card(HERD_CANCELLING, ON)
    expect([words.tag, words.addOnCredits]).toEqual(['Ends 12 November', { tag: '1 of 1 left', note: 'Available to spend in your next booking' }])
  })

  it('Herd Member=no, Status=ended (1185:4087): two rows and Rejoin; nothing else', () => {
    expect(card(ENDED, ON, true)).toEqual({
      title: 'Core - 4 Sessions - Monthly',
      tag: 'Ended',
      meta: null,
      failedNote: [],
      periods: [],
      addOnCredits: null,
      rows: [
        ['Membership ended', '12 November 2026'],
        ['Member from', '12 September 2026'],
      ],
      actions: [['Rejoin', 'primary']],
    })
  })
})

describe('MembershipCard: what Figma doesn’t draw', () => {
  it('WQ194: Stripe won’t try again, the try couldn’t be read; the bookings to pay counted', () => {
    expect(card(LAST_TRY, ON).failedNote).toEqual(['We couldn’t take £45 on 12 November. That was our last try, so your membership is about to end. Update your card to keep your membership.'])
    expect(card(TRY_UNKNOWN, ON).failedNote).toEqual(['We couldn’t take £45 on 12 November. Update your card to keep your membership.', '2 bookings need paying by 18:00 - Saturday 14 November.'])
    // With Update card not built, its sentence is not offered either (WQ198's rule). W92h built it: "the page", below.
    expect(card(PAYMENT_FAILED).failedNote).toEqual(['We couldn’t take £45 on 12 November. We’ll try again on 13 November.', '1 booking needs paying by 18:00 - Saturday 14 November.'])
    expect(card(LAST_TRY).failedNote).toEqual(['We couldn’t take £45 on 12 November. That was our last try, so your membership is about to end.'])
  })

  it('a failed payment with no figure, no day or no pay-by time says what it can', () => {
    const failed = PAYMENT_FAILED.paymentFailed as NonNullable<CustomerMembership['paymentFailed']>
    const noted = (change: Partial<typeof failed>) => card({ ...PAYMENT_FAILED, paymentFailed: { ...failed, ...change } }).failedNote
    expect(noted({ amount: null })).toEqual(['We couldn’t take your payment on 12 November. We’ll try again on 13 November.', '1 booking needs paying by 18:00 - Saturday 14 November.'])
    expect(noted({ dueOn: null })).toEqual(['We couldn’t take £45. We’ll try again on 13 November.', '1 booking needs paying by 18:00 - Saturday 14 November.'])
    expect(noted({ amount: null, dueOn: null, payBy: null })).toEqual(['We couldn’t take your payment. We’ll try again on 13 November.', '1 booking needs paying.'])
    // Pence as the site writes them; the pay-by moment in London (23:30 on 14 November in GMT is still the 14th; 23:30Z in
    // summer is 00:30 on the next London day).
    expect(noted({ amount: '40.50' })[0]).toBe('We couldn’t take £40.50 on 12 November. We’ll try again on 13 November.')
    expect(noted({ payBy: '2026-11-14T23:30:00+00:00' })[1]).toBe('1 booking needs paying by 23:30 - Saturday 14 November.')
    expect(noted({ payBy: '2026-07-14T23:30:00+00:00' })[1]).toBe('1 booking needs paying by 00:30 - Wednesday 15 July.')
  })

  it("W92e2 (the batch 1 review's 7): the pay-by is the moment the booking lapses, so it carries its time, as the Dashboard's item does", () => {
    const failed = PAYMENT_FAILED.paymentFailed as NonNullable<CustomerMembership['paymentFailed']>
    const noted = (change: Partial<typeof failed>) => card({ ...PAYMENT_FAILED, paymentFailed: { ...failed, ...change } }).failedNote
    // The review's case: a renewal failed at 10:00 on Friday 4 December; its credit booking for Tuesday the 8th must be
    // paid by 10:00 on Monday the 7th (the flag's time plus 72 hours), when the lapse sweep cancels it.
    expect(noted({ payBy: '2026-12-07T10:00:00+00:00' })[1]).toBe('1 booking needs paying by 10:00 - Monday 7 December.')
    // A session sooner than that: its own start, the same day ("by 5 December" said nothing of the 08:00).
    expect(noted({ payBy: '2026-12-05T08:00:00+00:00' })[1]).toBe('1 booking needs paying by 08:00 - Saturday 5 December.')
  })

  it('a cancel inside the minimum term: the payment still to come, then the end', () => {
    expect(card(CANCELLING_IN_TERM).rows).toEqual([
      ['Next payment', '£45 on 12 November 2026'],
      ['Membership ends', '12 December 2026'],
      ['Minimum term', '2 months'],
      ['Herd status', 'Not in the Herd'],
      ['Member since', '12 October 2026'],
    ])
    expect(card(CANCELLING_IN_TERM).tag).toBe('Ends 12 December')
  })

  it('an unlimited yearly plan: "Unlimited", no reset day, no minimum term; money with its thousands marked', () => {
    expect(card(UNLIMITED)).toEqual({
      title: 'Champion - All-Access - Yearly',
      tag: 'Active',
      meta: null,
      failedNote: [],
      periods: [
        [
          null,
          'Unlimited',
          [
            ['Used 8 November', 'Contrast Therapy'],
            ['Used 3 November', 'Private Sauna (60 min)'],
          ],
        ],
      ],
      // W92c2a (the W92c2 review's should-fix 7): no reset day under the title, but one under the add-on credits.
      addOnCredits: { tag: '3 of 4 left', note: 'Available to spend in your next booking', resets: 'Resets on 1 December' },
      rows: [
        ['Next payment', '£1,600 on 1 February 2027'],
        ['Herd status', 'Joined the Herd 1 February 2026'],
        ['Member since', '1 February 2026'],
      ],
      actions: [],
    })
  })

  it('add-on credits: none given and none held, none left, more held than given, a plan that gives none', () => {
    expect(card(NO_ADD_ONS).addOnCredits).toBeNull()
    expect(card(NO_ADD_ONS).periods).toEqual([[null, '4 of 4 left', []]])
    const herd = (addOnCredits: CustomerMembership['addOnCredits']) => card({ ...HERD_ONE_PERIOD, addOnCredits }).addOnCredits
    expect(herd({ left: 0, of: 1 })).toEqual({ tag: '0 of 1 left', note: null })
    expect(herd({ left: 3, of: 1 })).toEqual({ tag: '3 credits', note: 'Available to spend in your next booking' })
    expect(herd({ left: 2, of: null })).toEqual({ tag: '2 credits', note: 'Available to spend in your next booking' })
    expect(card({ ...ACTIVE, addOnCredits: { left: 0, of: 1 } }).addOnCredits).toEqual({ tag: '0 credits', note: 'Unlocked when you join the Herd on the 12 March 2027' })
  })

  it('W92c2 (WQ201): the bonus the club gave beside the month’s own; the bonus alone when the plan gives none and none are held', () => {
    const herd = (addOnCredits: CustomerMembership['addOnCredits']) => card({ ...HERD_ONE_PERIOD, addOnCredits }).addOnCredits
    const available = 'Available to spend in your next booking'
    expect(herd({ left: 1, of: 1, bonus: 2 })).toEqual({ tag: '1 of 1 left + 2 bonus', note: available })
    // The month's own all spent: the bonus is still there to spend.
    expect(herd({ left: 0, of: 1, bonus: 2 })).toEqual({ tag: '0 of 1 left + 2 bonus', note: available })
    expect(herd({ left: 0, of: null, bonus: 2 })).toEqual({ tag: '2 bonus credits', note: available })
    expect(herd({ left: 0, of: null, bonus: 1 })).toEqual({ tag: '1 bonus credit', note: available })
    expect(herd({ left: 3, of: 1, bonus: 1 })).toEqual({ tag: '3 credits + 1 bonus', note: available })
    // While a payment has failed nothing is spendable: no note, the counts stay.
    expect(card({ ...HERD_PAYMENT_FAILED, addOnCredits: { left: 0, of: 1, bonus: 2 } }).addOnCredits).toEqual({ tag: '0 of 1 left + 2 bonus', note: null })
    // Before the Herd.
    expect(card({ ...ACTIVE, addOnCredits: { left: 1, of: 1, bonus: 2 } }).addOnCredits).toEqual({ tag: '1 credit + 2 bonus', note: 'Unlocked when you join the Herd on the 12 March 2027' })
    expect(card({ ...ACTIVE, addOnCredits: { left: 0, of: 1, bonus: 2 } }).addOnCredits).toEqual({ tag: '2 bonus credits', note: 'Unlocked when you join the Herd on the 12 March 2027' })
    // An ended membership shows none.
    expect(card({ ...ENDED, addOnCredits: { left: 0, of: 1, bonus: 2 } }).addOnCredits).toBeNull()
  })

  it('W92c2a (the W92c2 review’s should-fix 7): the add-on credits’ reset day only when the Worker gives it (an unlimited plan’s), its own line', () => {
    const unlimited = (addOnCredits: CustomerMembership['addOnCredits']) => card({ ...UNLIMITED, addOnCredits }).addOnCredits
    expect(unlimited({ left: 4, of: 4, resetsOn: '2026-12-28' })).toEqual({ tag: '4 of 4 left', note: 'Available to spend in your next booking', resets: 'Resets on 28 December' })
    // None given: no line (a bonus alone never resets).
    expect(unlimited({ left: 0, of: null, bonus: 2 })).toEqual({ tag: '2 bonus credits', note: 'Available to spend in your next booking' })
    // With nothing to spend, or a payment failed: still the day, as the counts.
    expect(unlimited({ left: 0, of: 4, resetsOn: '2026-12-28' })).toEqual({ tag: '0 of 4 left', note: null, resets: 'Resets on 28 December' })
    expect(card({ ...UNLIMITED, status: 'payment_failed', addOnCredits: { left: 2, of: 4, resetsOn: '2026-12-28' } }).addOnCredits).toEqual({ tag: '2 of 4 left', note: null, resets: 'Resets on 28 December' })
    // Before the Herd.
    expect(card({ ...UNLIMITED, herd: { member: false, on: '2027-02-01' }, addOnCredits: { left: 4, of: 4, resetsOn: '2026-12-28' } }).addOnCredits).toEqual({
      tag: '4 credits',
      note: 'Unlocked when you join the Herd on the 1 February 2027',
      resets: 'Resets on 28 December',
    })
    // A limited plan's day is under its title ("Credits reset on …"), never twice.
    expect(card(HERD_ONE_PERIOD).addOnCredits).not.toHaveProperty('resets')
  })

  it('the Herd set by the club’s hand: in it with no day, kept out with none', () => {
    expect(card(HERD_BY_HAND).rows[2]).toEqual(['Herd status', 'In the Herd'])
    expect(card(KEPT_OUT).rows[2]).toEqual(['Herd status', 'Not in the Herd'])
    expect(card(KEPT_OUT).addOnCredits).toEqual({ tag: '1 credit', note: 'Unlocked when you join the Herd' })
  })

  it('one period has no title, its tag beside "Session credits"', () => {
    expect(card(HERD_ONE_PERIOD).periods).toEqual([[null, '2 of 4 left', USED]])
  })

  it('WQ228 (W92i2): with no card saved the button reads "Add card", as the popup it opens; with a card saved, "Update card" and its last four digits', () => {
    expect(card({ ...ACTIVE, card: null }, ON).actions[0]).toEqual(['Add card', 'secondary'])
    // On a failed payment it is still the one button to stand out.
    expect(card({ ...PAYMENT_FAILED, card: null }, ON).actions[0]).toEqual(['Add card', 'primary'])
    expect(card({ ...CANCELLING, card: null }, ON).actions).toEqual([['Add card', 'secondary'], ['Keep my membership', 'secondary']])
    // A card is saved (whatever is known of its brand): there is one to update.
    expect(card({ ...ACTIVE, card: { brand: null, last4: '4242' } }, ON).actions[0]).toEqual(['Update card (••••4242)', 'secondary'])
    // The words never differ from the popup the press opens: "Add card" exactly when it opens Add card.
    const NO_CARD = [ACTIVE, PAYMENT_FAILED, CANCELLING].map((membership) => ({ ...membership, card: null }))
    for (const membership of [...EVERY_STATE.memberships, ...NOT_DRAWN.memberships, ...NO_CARD]) {
      for (const action of membershipCard(membership, MEMBERSHIP_PRESSES).actions) {
        if (action.kind === 'update_card') expect([membership.membershipId, action.words === 'Add card']).toEqual([membership.membershipId, action.opens.mode === 'add'])
      }
    }
  })

  it('WQ230 (W92i3): with no card saved the failed payment’s note ends "Add a card to keep your membership.", as its button reads "Add card"; with a card saved, "Update your card to keep your membership."', () => {
    expect(card({ ...PAYMENT_FAILED, card: null }, ON).failedNote).toEqual(['We couldn’t take £45 on 12 November. We’ll try again on 13 November. Add a card to keep your membership.', '1 booking needs paying by 18:00 - Saturday 14 November.'])
    expect(card({ ...LAST_TRY, card: null }, ON).failedNote).toEqual(['We couldn’t take £45 on 12 November. That was our last try, so your membership is about to end. Add a card to keep your membership.'])
    expect(card({ ...TRY_UNKNOWN, card: null }, ON).failedNote[0]).toBe('We couldn’t take £45 on 12 November. Add a card to keep your membership.')
    // A card saved, whatever is known of its brand: there is one to update.
    expect(card({ ...PAYMENT_FAILED, card: { brand: null, last4: '4242' } }, ON).failedNote[0]).toBe('We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.')
    // The card press not built (WQ198): neither sentence, card or no card.
    expect(card({ ...PAYMENT_FAILED, card: null }).failedNote[0]).toBe('We couldn’t take £45 on 12 November. We’ll try again on 13 November.')
    // The note's last sentence and the button's words never differ: "Add a card…" exactly when the button reads "Add card".
    const failing = [PAYMENT_FAILED, LAST_TRY, TRY_UNKNOWN]
    for (const membership of [...failing, ...failing.map((one) => ({ ...one, card: null }))]) {
      const view = membershipCard(membership, MEMBERSHIP_PRESSES)
      const button = view.actions.find((action) => action.kind === 'update_card')?.words
      expect([membership.membershipId, view.failedNote[0]?.endsWith(' Add a card to keep your membership.')]).toEqual([membership.membershipId, button === 'Add card'])
      expect([membership.membershipId, view.failedNote[0]?.endsWith(' Update your card to keep your membership.')]).toEqual([membership.membershipId, button !== 'Add card'])
    }
  })

  it('W110: a membership from Wix with no card yet asks for one before its payment day, and the button stands out; its cancel stays', () => {
    const words = card(WAITING_FOR_CARD, ON)
    expect([words.tag, words.failedNote]).toEqual(['Active', ['Add a card before 12 November 2026 to keep your membership. We’ll take £45 from it that day, and nothing before.']])
    expect(words.rows[0]).toEqual(['Next payment', '£45 on 12 November 2026'])
    expect(words.rows.map(([label]) => label)).not.toContain('Minimum term')
    expect(words.actions).toEqual([['Add card', 'primary'], ['Cancel membership', 'secondary']])
    // One cancelling has nothing more to pay: it asks for no card.
    expect(card({ ...CANCELLING, card: null, waitingForCard: { settingUp: false } }, ON).failedNote).toEqual([])
  })

  it('W110: a card added and still being set up says so, and asks for nothing; before and after the payment day', () => {
    const SETTING_UP = ['We’re setting up your card with our payment provider. There’s nothing more you need to do.']
    expect([card(SETTING_UP_CARD, ON).failedNote, card(SETTING_UP_CARD, ON).actions[0]]).toEqual([SETTING_UP, ['Add card', 'secondary']])
    expect(card({ ...WAITING_PAYMENT_DUE, waitingForCard: { settingUp: true } }, ON).failedNote).toEqual(SETTING_UP)
  })

  it('W110: its payment day come with no card has its own tag (W111), and Add card says what saving the card takes; W110b: in its own words, as nothing was ever tried', () => {
    const words = card(WAITING_PAYMENT_DUE, ON)
    expect([words.tag, words.failedNote, words.actions]).toEqual([
      'Card needed',
      ['We still need a card for your membership. Add one by 14 November 2026 to keep it.', '1 booking needs paying by 18:00 - Saturday 14 November.'],
      [['Add card', 'primary']],
    ])
    // Nobody else's last try reads so, card or no card.
    for (const membership of [LAST_TRY, { ...LAST_TRY, card: null }]) expect(card(membership, ON).failedNote[0]).toContain('That was our last try')
    const opens = (membership: CustomerMembership) => membershipCard(membership, MEMBERSHIP_PRESSES).actions.map((action) => (action.kind === 'update_card' ? action.opens : null))[0]
    // The save itself takes it: there is no renewal at Stripe for the popup to pay.
    expect(opens(WAITING_PAYMENT_DUE)).toEqual({ mode: 'add', pay: null, takes: '45.00' })
    expect(opens(WAITING_FOR_CARD)).toEqual({ mode: 'add', pay: null })
    expect(opens(WAITING_NOT_TOLD)).toEqual({ mode: 'add', pay: null, takes: '45.00' })
  })

  it('W110b: its payment day come before anybody was told: it runs on, says the payment is due, and never to add a card before a day gone by', () => {
    const words = card(WAITING_NOT_TOLD, ON)
    expect([words.tag, words.failedNote, words.rows[0]]).toEqual(['Active', ['We still need a card for your membership. Add one to keep it.'], ['Payment due', '£45 on 12 November 2026']])
    expect(words.actions).toEqual([['Add card', 'primary'], ['Cancel membership', 'secondary']])
  })

  it('a period’s days as the Herd card writes them: "12 Oct", "1 Sep"', () => {
    expect(['2026-10-12', '2026-09-01', '2027-01-31', 'not a day'].map(shortDayMonthLine)).toEqual(['12 Oct', '1 Sep', '31 Jan', ''])
  })
})

describe('the page', () => {
  it('"Your membership"; not drawn, "Your memberships" for more than one', () => {
    expect([membershipHeading(0), membershipHeading(1), membershipHeading(2)]).toEqual(['Your membership', 'Your membership', 'Your memberships'])
  })

  it('no press is offered until it is built: W92h’s Update card (on every card still running), W92g’s Cancel membership (on an active card) and Keep my membership (on a cancelling one); W92i’s pay now has no button of its own (Update card’s popup pays)', () => {
    expect(MEMBERSHIP_PRESSES).toEqual({ updateCard: true, cancelMembership: true, keepMembership: true, payNow: true, changePlan: true })
    const kinds = (memberships: CustomerMembership[], presses: MembershipPresses) => memberships.map((membership) => membershipCard(membership, presses).actions.map((action) => action.kind))
    // ACTIVE, HERD_ACTIVE, PAYMENT_FAILED, HERD_PAYMENT_FAILED, CANCELLING, HERD_CANCELLING, ENDED.
    expect(kinds(EVERY_STATE.memberships, MEMBERSHIP_PRESSES)).toEqual([['update_card', 'cancel'], ['update_card', 'cancel'], ['update_card'], ['update_card'], ['update_card', 'keep'], ['update_card', 'keep'], []])
    // LAST_TRY, TRY_UNKNOWN (failed payments), CANCELLING_IN_TERM, UNLIMITED, NO_ADD_ONS, HERD_BY_HAND, KEPT_OUT, HERD_ONE_PERIOD.
    expect(kinds(NOT_DRAWN.memberships, MEMBERSHIP_PRESSES)).toEqual([
      ['update_card'],
      ['update_card'],
      ['update_card', 'keep'],
      ['update_card', 'cancel'],
      ['update_card', 'cancel'],
      ['update_card', 'cancel'],
      ['update_card', 'cancel'],
      ['update_card', 'cancel'],
    ])
    for (const membership of [...EVERY_STATE.memberships, ...NOT_DRAWN.memberships]) expect(membershipCard(membership, OFF).actions).toEqual([])
    // W92h: as built, Update card is the one button to stand out on a failed payment, whose note sends the customer to it.
    const failed = membershipCard(PAYMENT_FAILED, MEMBERSHIP_PRESSES)
    // W92i (WQ224): and the popup it opens also offers to pay the failed renewal; an active card's only saves a card.
    expect(failed.actions).toEqual([{ kind: 'update_card', words: 'Update card (••••1234)', primary: true, opens: { mode: 'update', pay: { membershipId: 'membership-failed' } } }])
    // W92i (the W92h report's noticed 2): the line that sends them to it stays, now that the popup takes the payment.
    expect(failed.failedNote[0]).toBe('We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.')
    expect(membershipCard(ACTIVE, MEMBERSHIP_PRESSES).actions[0]).toEqual({ kind: 'update_card', words: 'Update card (••••1234)', primary: false, opens: { mode: 'update', pay: null } })
  })

  it('W92i: what Update card opens. A failed payment: the popup that also pays the renewal, for that membership (never another’s); the W92h report’s noticed 5: Add card when the read names no card; paying not built: W92h’s popup', () => {
    const opens = (membership: CustomerMembership, presses: MembershipPresses = MEMBERSHIP_PRESSES) => membershipCard(membership, presses).actions.flatMap((action) => (action.kind === 'update_card' ? [action.opens] : []))
    expect(opens(PAYMENT_FAILED)).toEqual([{ mode: 'update', pay: { membershipId: PAYMENT_FAILED.membershipId } }])
    expect(opens(HERD_PAYMENT_FAILED)).toEqual([{ mode: 'update', pay: { membershipId: HERD_PAYMENT_FAILED.membershipId } }])
    expect(opens({ ...PAYMENT_FAILED, card: null })).toEqual([{ mode: 'add', pay: { membershipId: PAYMENT_FAILED.membershipId } }])
    expect(opens({ ...ACTIVE, card: null })).toEqual([{ mode: 'add', pay: null }])
    for (const membership of [ACTIVE, CANCELLING]) expect(opens(membership)).toEqual([{ mode: 'update', pay: null }])
    expect(opens(PAYMENT_FAILED, { ...MEMBERSHIP_PRESSES, payNow: false })).toEqual([{ mode: 'update', pay: null }])
    // Every other press says nothing of a popup.
    for (const membership of [...EVERY_STATE.memberships, ...NOT_DRAWN.memberships]) {
      for (const action of membershipCard(membership, MEMBERSHIP_PRESSES).actions) expect('opens' in action, action.kind).toBe(action.kind === 'update_card')
    }
  })

  it("W92fg-fixes (the W92g report's noticed 1): Cancel membership only when the read says W40 would take it: a paused membership, or one with no status (read as active), offers none", () => {
    expect(membershipCard(ACTIVE, MEMBERSHIP_PRESSES).actions.map((action) => action.kind)).toEqual(['update_card', 'cancel'])
    const paused: CustomerMembership = { ...ACTIVE, membershipId: 'membership-paused', offers: { cancel: false } }
    // W92h: its card can still be updated.
    expect(membershipCard(paused, MEMBERSHIP_PRESSES).actions.map((action) => action.kind)).toEqual(['update_card'])
    expect(membershipCard(paused, MEMBERSHIP_PRESSES).state).toBe('active')
  })

  it('Rejoin goes on the latest to end, only when none is running and a page holds the Membership cards', () => {
    const rejoined = (memberships: CustomerMembership[], address: string | null) => accountMembershipCards(memberships, OFF, address).map((view) => view.actions.map((action) => action.kind))
    expect(rejoined(ONE_ENDED.memberships, '/memberships-and-passes#join')).toEqual([['rejoin']])
    expect(rejoined(TWO_ENDED.memberships, '/memberships-and-passes#join')).toEqual([['rejoin'], []])
    expect(rejoined(TWO_RUNNING.memberships, '/memberships-and-passes#join')).toEqual([[], [], []])
    expect(rejoined(ONE_ENDED.memberships, null)).toEqual([[]])
    expect(rejoined(NO_MEMBERSHIPS.memberships, '/memberships-and-passes#join')).toEqual([])
    // In the Worker's order: the running ones first, then the ended.
    expect(accountMembershipCards(TWO_RUNNING.memberships, OFF, null).map((view) => [view.title, view.tag])).toEqual([
      ['Champion - All-Access - Yearly', 'Active'],
      ['Foal - Core - Monthly', 'Active'],
      ['Foal - All-Access - Monthly', 'Ended'],
    ])
  })

  it('Rejoin goes to the Membership cards, on the page that holds them, at their section', () => {
    expect([
      membershipsAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: null }),
      membershipsAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: 'join' }),
      membershipsAddress({ slug: 'home', isHome: true, sectionId: null }),
      // An id that is no Section ID is left out: the section's own.
      membershipsAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: 'Not An Id' }),
    ]).toEqual(['/memberships-and-passes#memberships', '/memberships-and-passes#join', '/#memberships', '/memberships-and-passes#memberships'])
  })
})

describe('the read', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }))

  it('asks this site with the login, never cached', async () => {
    expect(ACCOUNT_READ_ADDRESS.memberships).toBe('/api/v1/customer/memberships')
    const fetched = reply(200, { ok: true, data: ONE_HERD })
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_ASKS.memberships('login-1')).toEqual({ kind: 'answer', answer: ONE_HERD })
    const [called, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    expect([called, init.cache, init.headers]).toEqual(['/api/v1/customer/memberships', 'no-store', { authorization: 'Bearer login-1' }])
  })

  it('reads the answer through its contract: a staff field, or a state it doesn’t know, is a fault', async () => {
    const answers = [
      { memberships: [{ ...ACTIVE, stripeSubscriptionId: 'sub_1' }] },
      { memberships: [{ ...ACTIVE, herdOverride: true }] },
      { memberships: [{ ...ACTIVE, pendingPaymentDate: '2026-12-01' }] },
      { memberships: [{ ...ACTIVE, status: 'trialing' }] },
      { memberships: [{ ...PAYMENT_FAILED, paymentFailed: { ...PAYMENT_FAILED.paymentFailed, nextTry: { kind: 'on', day: '2026-11-13', at: 1 } } }] },
    ]
    for (const answer of answers) {
      vi.stubGlobal('fetch', reply(200, { ok: true, data: answer }))
      expect(await ACCOUNT_ASKS.memberships('login-1')).toEqual({ kind: 'fault' })
    }
    vi.stubGlobal('fetch', reply(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }))
    expect(await ACCOUNT_ASKS.memberships('login-1')).toEqual({ kind: 'signed_out' })
  })

  it('the stories’ samples are answers the Worker could give, through its contract', () => {
    for (const answer of [ONE_ACTIVE, ONE_HERD, ONE_ENDED, NO_MEMBERSHIPS, TWO_RUNNING, TWO_ENDED, EVERY_STATE, NOT_DRAWN, FROM_WIX]) {
      expect(customerMembershipsOutputSchema.safeParse(answer).success).toBe(true)
    }
  })
})
