import { afterEach, describe, expect, it, vi } from 'vitest'

import { ACTIVE, ACTIVE_MOVED, CANCELLING, CANCELLING_IN_TERM, ENDED, PAYMENT_FAILED, UNLIMITED } from '@/components/account/sample-memberships'
import {
  CARD_CONFIRMED,
  CARD_DECLINED,
  CARD_NOT_CONFIRMED,
  CARD_NOT_FOUND,
  CARD_NOT_REUSABLE,
  CARD_SAVED,
  CARD_SAVED_CONFIRMING,
  CARD_SETUP,
  CARD_TOO_MANY_TRIES,
  CARD_TRY_AGAIN,
  CARDS_OFF,
} from '@/components/account/sample-writes'
import { CUSTOMER_CARD_REFUSALS, customerCardRefusalSchema, customerCardSaveInputSchema, customerCardSaveOutputSchema, customerCardSetupOutputSchema, type CustomerMembership } from '@/contracts/customer-account'
import { setupIntentIdOf } from '@/lib/checkout/stripe'
import { CUSTOMER_CARD_WORDS } from '@/server/rules/customer/card-words'

import { CARD_PRESS, CARD_SHEET, cardPopupWords, cardRecurringOf, cardSavedToast, FIRST_SETUP_TRY, keepsCardSave, SETUP_KEY_LIFE_MS, setupAnswered, setupTryAt } from './card'
import { DETAILS_PRESSES, MEMBERSHIP_PRESSES } from './presses'
import { ACCOUNT_CARD_COPY, ACCOUNT_DETAILS_COPY } from './words'
import { PressKeys, type AccountWrite } from './writes'

// W92h: what the account says and does about saving a card online, from the Worker's two answers
// (server/rules/customer/card.ts): the popup's words by its mode (Figma's Update card 1399:38281 and 1177:20641, Add
// card 1399:38309 and 1180:24257, word for word), the words Figma doesn't draw (drafts for Wayne), the first press's
// key, when a confirmed card-save is sent again as it was, what Apple Pay is told of a member's renewals, the toasts,
// and the samples the stories answer with, tied to the Worker's own words and contracts.

/** Where the site is, for Apple Pay's "manage" address. */
const ORIGIN = 'https://paddock.test'
const MANAGE_AT = 'https://paddock.test/account/membership'

afterEach(() => {
  vi.useRealTimers()
})

describe('the popup’s words', () => {
  it('Figma’s, word for word: Update card with its line, Add card with none; Save card and Cancel on both; Replace card and Add card on Personal info', () => {
    // Every word that says what the popup does goes by its mode (W92i's mode gives its own): the wallet's line is tried on a name.
    const said = (mode: 'update' | 'add') => {
      const { walletLine, ...words } = cardPopupWords(mode)
      return { ...words, walletLine: walletLine('Apple Pay') }
    }
    expect(said('update')).toEqual({
      title: 'Update card',
      line: 'Your new card will be used for your orders and all your membership renewals.',
      save: 'Save card',
      walletLine: 'Save your card with Apple Pay using the button below',
      saved: 'Card replaced',
    })
    expect(said('add')).toEqual({ title: 'Add card', line: null, save: 'Save card', walletLine: 'Save your card with Apple Pay using the button below', saved: 'Card added' })
    const W = ACCOUNT_CARD_COPY
    expect([W.save, W.cancel, W.close, W.replaceCard, W.addCard]).toEqual(['Save card', 'Cancel', 'Close', 'Replace card', 'Add card'])
  })

  it('not drawn (drafts for Wayne): a wallet chosen, the card being saved, no answer, a wallet that goes', () => {
    const W = ACCOUNT_CARD_COPY
    expect([W.walletLine('Apple Pay'), W.walletLine('Google Pay')]).toEqual(['Save your card with Apple Pay using the button below', 'Save your card with Google Pay using the button below'])
    expect(W.saving).toBe('Saving your card')
    expect(W.cardUnavailable).toBe('We can’t save a card just now. Please try again in a moment.')
    expect(W.setupNoAnswer).toBe('We couldn’t start saving your card just now. Nothing has changed. Please try again.')
    expect(W.notConfirmed).toBe('We couldn’t check your card just now. Nothing has changed. Please try again.')
    expect(W.walletFailed).toBe('We couldn’t save the card from your wallet. Nothing has changed. Please try again or use a card.')
    expect(W.walletGone('Apple Pay')).toBe('Apple Pay isn’t available just now. Please use a card instead.')
    // The save with no answer may have gone through: its words never say that nothing changed.
    expect(W.saveNoAnswer).toBe('We couldn’t confirm that your card was saved. Please try again.')
    expect(W.saveNoAnswer).not.toMatch(/nothing has changed/i)
  })

  it('WQ226: with no card saved, Personal info’s note says a card can be added there (Figma’s "A card you save at checkout will show here." was drawn before the Add card tile)', () => {
    expect(ACCOUNT_DETAILS_COPY.noCard).toBe('No saved card yet. Add one here, or save one at checkout.')
  })

  it('the presses are built, so shown (WQ198): Replace card and Add card on Personal info, Update card on the Membership card and the Dashboard; W92j: and Change email on Personal info', () => {
    expect(DETAILS_PRESSES).toEqual({ replaceCard: true, changeEmail: true })
    expect(MEMBERSHIP_PRESSES.updateCard).toBe(true)
  })
})

describe('the popup’s two presses', () => {
  it('each has its own name (so its own key), and a wallet’s sheet is only for saving the card: nothing to pay', () => {
    // W92i: and the failed renewal's payment, a third press with its own name (lib/account/card-pay.test.ts).
    expect(CARD_PRESS).toEqual({ setup: 'card-setup', save: 'card-save', pay: 'card-pay' })
    expect(new Set(Object.values(CARD_PRESS)).size).toBe(3)
    // W92i: the sheet still only saves the card, with a renewal to pay too: Stripe's sheet for a card-save shows no amount.
    expect(CARD_SHEET).toEqual({ mode: 'setup', amount: 0, toPay: '0.00' })
  })

  it('the first press’s key is kept after no answer for ten minutes (the Worker forgets the secret it answered after 15), then the press is a new one', () => {
    expect(SETUP_KEY_LIFE_MS).toBe(10 * 60_000)
    expect(SETUP_KEY_LIFE_MS).toBeLessThan(15 * 60_000)
    const first = setupTryAt(FIRST_SETUP_TRY, 1_000)
    expect(first).toEqual({ attempt: 0, askedAt: 1_000 })
    // No answer: pressed again inside the ten minutes it is the same try (counted from when its key was first sent).
    expect(setupTryAt(first, 1_000 + 60_000)).toBe(first)
    expect(setupTryAt(first, 1_000 + SETUP_KEY_LIFE_MS)).toBe(first)
    // After them, a new try.
    expect(setupTryAt(first, 1_001 + SETUP_KEY_LIFE_MS)).toEqual({ attempt: 1, askedAt: 1_001 + SETUP_KEY_LIFE_MS })
    // With no time given (as the popup asks), the clock's.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'))
    const pressed = setupTryAt(FIRST_SETUP_TRY)
    expect(pressed).toEqual({ attempt: 0, askedAt: Date.parse('2026-12-08T10:00:00Z') })
    vi.setSystemTime(new Date('2026-12-08T10:10:01Z'))
    expect(setupTryAt(pressed).attempt).toBe(1)
  })

  it('the tries are what the press keys go by: the same try keeps its key, a new try or an answered press gets a new one', () => {
    let made = 0
    const keys = new PressKeys(() => `key-${(made += 1)}`)
    const keyOf = (attempt: number) => keys.keyFor(CARD_PRESS.setup, JSON.stringify(attempt))
    const first = setupTryAt(FIRST_SETUP_TRY, 0)
    const again = setupTryAt(first, 60_000)
    expect([keyOf(first.attempt), keyOf(again.attempt)]).toEqual(['key-1', 'key-1'])
    const late = setupTryAt(again, SETUP_KEY_LIFE_MS + 1)
    expect(keyOf(late.attempt)).toBe('key-2')
    // Answered (the Worker's answer or its refusal): the key is let go, and the next press starts its own ten minutes.
    keys.answered(CARD_PRESS.setup)
    const next = setupTryAt(setupAnswered(late), SETUP_KEY_LIFE_MS + 2)
    expect(next).toEqual({ attempt: 1, askedAt: SETUP_KEY_LIFE_MS + 2 })
    expect(keyOf(next.attempt)).toBe('key-3')
    // The save's key is its own, kept for the same card-save and new for another.
    const saveKey = (setupIntentId: string) => keys.keyFor(CARD_PRESS.save, JSON.stringify(setupIntentId))
    expect([saveKey('seti_1'), saveKey('seti_1'), saveKey('seti_2')]).toEqual(['key-4', 'key-4', 'key-5'])
  })

  it('a confirmed card-save is sent again as it was after no answer, and after a refusal that says nothing against it; any other refusal ends it', () => {
    const kept = (result: AccountWrite<unknown>) => keepsCardSave(result)
    // The save may have gone through (no answer), wasn't sent (no login), or its key was given up on: the same card-save again.
    expect([{ kind: 'no_answer' } as const, { kind: 'signed_out' } as const, { kind: 'stuck' } as const].map(kept)).toEqual([true, true, true])
    // The Worker's refusals, each reason its contract names. W92i2 (the batch 3 review's S2): too many tries is the
    // route's own, given before the card-save is read, so it says nothing against it: kept, and the press a minute
    // later sends only the save again (the card is never given to Stripe a second time).
    const byReason = Object.fromEntries([CARDS_OFF, CARD_NOT_FOUND, CARD_NOT_CONFIRMED, CARD_NOT_REUSABLE, CARD_TRY_AGAIN, CARD_TOO_MANY_TRIES].map((refusal) => [refusal.reason, kept(refusal)]))
    expect(byReason).toEqual({ switched_off: true, card_not_found: false, not_confirmed: false, not_reusable: false, try_again: true, too_many_tries: true })
    expect(Object.keys(byReason).sort()).toEqual([...CUSTOMER_CARD_REFUSALS].sort())
    // The route layer's own (a body it won't take, a reason the page doesn't know, none at all): a new card-save.
    expect([{ kind: 'refused', message: 'No.', reason: 'invalid', field: 'setupIntentId' } as const, { kind: 'refused', message: 'No.', reason: null, field: null } as const].map(kept)).toEqual([false, false])
    // Saved: nothing is left to send.
    expect(kept({ kind: 'done', answer: CARD_SAVED })).toBe(false)
  })
})

describe('Apple Pay’s recurring request for a member (log 14)', () => {
  it('the plan’s name, what it costs each month and from when, and where it is managed, as the checkout asks it', () => {
    expect(cardRecurringOf([ACTIVE], ORIGIN, '2026-11-01')).toEqual({ description: 'Core - 4 Sessions', amount: 4500, every: 'month', from: '2026-11-12', manageAt: MANAGE_AT })
  })

  it('a yearly plan is each year; of several, the one whose payment comes soonest, whatever their order', () => {
    expect(cardRecurringOf([UNLIMITED], ORIGIN, '2026-11-01')).toEqual({ description: 'Champion - All-Access', amount: 160000, every: 'year', from: '2027-02-01', manageAt: MANAGE_AT })
    expect(cardRecurringOf([UNLIMITED, ACTIVE_MOVED, ACTIVE], ORIGIN, '2026-11-01')).toMatchObject({ description: 'Core - 4 Sessions', from: '2026-11-12' })
    expect(cardRecurringOf([ACTIVE_MOVED, UNLIMITED], ORIGIN, '2026-11-01')).toMatchObject({ every: 'month', from: '2026-11-15' })
    // Cancelled inside its minimum term: a payment is still to come.
    expect(cardRecurringOf([CANCELLING_IN_TERM], ORIGIN, '2026-11-01')).toMatchObject({ amount: 4500, from: '2026-11-12' })
  })

  it('a renewal that failed and is still owed: its day has gone by, so from today (the day itself is not gone by)', () => {
    expect(cardRecurringOf([PAYMENT_FAILED], ORIGIN, '2026-11-13')).toEqual({ description: 'Core - 4 Sessions', amount: 4500, every: 'month', from: '2026-11-13', manageAt: MANAGE_AT })
    expect(cardRecurringOf([PAYMENT_FAILED], ORIGIN, '2026-11-12')?.from).toBe('2026-11-12')
  })

  it('today is London’s day when none is given (after midnight there in summer, still yesterday by UTC)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-30T23:30:00Z'))
    const owed: CustomerMembership = { ...PAYMENT_FAILED, nextPayment: { amount: '45.00', on: '2026-06-30' } }
    expect(cardRecurringOf([owed], ORIGIN)?.from).toBe('2026-07-01')
  })

  it('none: no membership, an ended one, one ending with no payment left, a figure or a day that can’t be read, nothing to pay', () => {
    const withPayment = (nextPayment: CustomerMembership['nextPayment']): CustomerMembership[] => [{ ...ACTIVE, nextPayment }]
    const none = [
      [],
      [ENDED],
      [CANCELLING],
      [{ ...ENDED, nextPayment: { amount: '45.00', on: '2026-11-12' } }],
      withPayment(null),
      withPayment({ amount: '45', on: '2026-11-12' }),
      withPayment({ amount: '0.00', on: '2026-11-12' }),
      withPayment({ amount: '45.00', on: '12 November 2026' }),
    ]
    expect(none.map((memberships) => cardRecurringOf(memberships, ORIGIN, '2026-11-01'))).toEqual(none.map(() => null))
    // One that can't be read never hides one that can.
    expect(cardRecurringOf([...withPayment({ amount: '45', on: '2026-11-02' }), UNLIMITED], ORIGIN, '2026-11-01')?.every).toBe('year')
  })
})

describe('the toasts', () => {
  it('"Card replaced" (drawn, 1180:24451) for Update card, "Card added" (not drawn) for Add card; the Worker’s words after when a membership isn’t moved yet', () => {
    expect(cardSavedToast('update', CARD_SAVED)).toBe('Card replaced')
    expect(cardSavedToast('add', CARD_SAVED)).toBe('Card added')
    expect(cardSavedToast('update', CARD_SAVED_CONFIRMING)).toBe('Card replaced. We’re confirming this with our payment provider.')
    expect(cardSavedToast('add', CARD_SAVED_CONFIRMING)).toBe('Card added. We’re confirming this with our payment provider.')
  })
})

describe('the samples the stories answer with', () => {
  it('carry the Worker’s own words (server/rules/customer/card-words.ts) and are answers it could give', () => {
    const W = CUSTOMER_CARD_WORDS
    const refusals = [CARDS_OFF, CARD_NOT_FOUND, CARD_NOT_CONFIRMED, CARD_NOT_REUSABLE, CARD_TRY_AGAIN, CARD_TOO_MANY_TRIES]
    expect(refusals.map((one) => [one.reason, one.message])).toEqual([
      ['switched_off', W.switchedOff],
      ['card_not_found', W.notFound],
      ['not_confirmed', W.notConfirmed],
      ['not_reusable', W.notReusable],
      ['try_again', W.tryAgain],
      ['too_many_tries', W.tooManyTries],
    ])
    // One for every reason the contract names.
    expect(refusals.map((one) => one.reason)).toEqual([...CUSTOMER_CARD_REFUSALS])
    for (const one of refusals) expect(customerCardRefusalSchema.safeParse({ reason: one.reason, message: one.message }).success, one.reason).toBe(true)
    expect(CARD_SAVED_CONFIRMING.confirming?.message).toBe(W.confirming)
    expect(customerCardSetupOutputSchema.safeParse(CARD_SETUP).success).toBe(true)
    for (const done of [CARD_SAVED, CARD_SAVED_CONFIRMING]) expect(customerCardSaveOutputSchema.safeParse(done).success).toBe(true)
  })

  it('the card-save Stripe’s form answers is the one the Worker’s secret names, and an id the save’s contract takes', () => {
    expect(setupIntentIdOf(CARD_SETUP.clientSecret)).toBe(CARD_CONFIRMED.setupIntentId)
    expect(customerCardSaveInputSchema.safeParse({ setupIntentId: CARD_CONFIRMED.setupIntentId }).success).toBe(true)
    expect(CARD_CONFIRMED.cardWords).toBeNull()
    // The bank's own words for a card it refused: the page sends nothing to the Worker.
    expect(CARD_DECLINED.cardWords).toBe('Your card was declined.')
  })
})
