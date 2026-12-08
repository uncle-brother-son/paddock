import { describe, expect, it } from 'vitest'

import { cardFieldProblems, EMPTY_CARD } from './card-fields'
import type { CardFieldChange } from './payment-seam'

// W92h: what a typed card needs before it is given to Stripe, the one rule the checkout's Pay and the account's Save
// card both ask (lib/checkout/card-fields.ts; the checkout's own until W92h, and unchanged for it).

const WHOLE: CardFieldChange = { empty: false, complete: true, error: null }
const TYPED = { cardNumber: WHOLE, cardExpiry: WHOLE, cardCvc: WHOLE }

describe('cardFieldProblems', () => {
  it('nothing typed: each field in the page’s order, in the checkout’s own words', () => {
    expect(cardFieldProblems({ ready: true, state: EMPTY_CARD, name: '', postcode: '' })).toEqual([
      { path: 'card.cardNumber', message: 'Enter your card number.' },
      { path: 'card.cardExpiry', message: 'Enter your card’s expiry date.' },
      { path: 'card.cardCvc', message: 'Enter your card’s security code.' },
      { path: 'card.name', message: 'Enter the name on your card.' },
      { path: 'card.postcode', message: 'Enter your card’s postcode.' },
    ])
  })

  it('a whole card with its name and postcode has none; spaces alone are not a name or a postcode', () => {
    expect(cardFieldProblems({ ready: true, state: TYPED, name: 'Bob Test', postcode: 'HX7 6AA' })).toEqual([])
    expect(cardFieldProblems({ ready: true, state: TYPED, name: '  ', postcode: ' ' }).map((problem) => problem.path)).toEqual(['card.name', 'card.postcode'])
  })

  it('Stripe’s own words while what is typed is wrong; a field begun and not finished is still asked for', () => {
    const state = { ...TYPED, cardNumber: { empty: false, complete: false, error: 'Your card number is invalid.' }, cardCvc: { empty: false, complete: false, error: null } }
    expect(cardFieldProblems({ ready: true, state, name: 'Bob Test', postcode: 'HX7 6AA' })).toEqual([
      { path: 'card.cardNumber', message: 'Your card number is invalid.' },
      { path: 'card.cardCvc', message: 'Enter your card’s security code.' },
    ])
  })

  it('Stripe not there (its script not loaded, no key): one problem under Card number, whatever is typed; not yet known is not that', () => {
    expect(cardFieldProblems({ ready: false, state: TYPED, name: 'Bob Test', postcode: 'HX7 6AA' })).toEqual([{ path: 'card.cardNumber', message: 'Card payments aren’t available just now. Please try again in a moment.' }])
    expect(cardFieldProblems({ ready: null, state: TYPED, name: 'Bob Test', postcode: 'HX7 6AA' })).toEqual([])
    expect(cardFieldProblems({ ready: null, state: EMPTY_CARD, name: '', postcode: '' })).toHaveLength(5)
  })

  it('W92h: where no payment is being made (the account’s card popup) the words for Stripe not being there are its own', () => {
    const unavailable = 'We can’t save a card just now. Please try again in a moment.'
    expect(cardFieldProblems({ ready: false, state: EMPTY_CARD, name: '', postcode: '', unavailable })).toEqual([{ path: 'card.cardNumber', message: unavailable }])
    // Only those words change: the fields' own stay the checkout's.
    expect(cardFieldProblems({ ready: true, state: EMPTY_CARD, name: '', postcode: '', unavailable })[0]).toEqual({ path: 'card.cardNumber', message: 'Enter your card number.' })
  })
})
