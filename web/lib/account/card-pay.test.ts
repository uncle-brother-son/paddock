import { describe, expect, it } from 'vitest'

import { ACTIVE, ENDED, PAYMENT_FAILED } from '@/components/account/sample-memberships'
import {
  CARD_SAVED,
  PAID,
  PAID_AFTER_END,
  PAID_ALREADY,
  PAID_NEW_CARD,
  PAID_UPDATING,
  PAY_BANK_CONFIRMATION,
  PAY_BUSY,
  PAY_CARD_NOT_READY,
  PAY_CARD_NOT_USABLE,
  PAY_CONFIRMING,
  PAY_DECLINED,
  PAY_ENDED,
  PAY_FIGURES_CHANGED,
  PAY_FIGURES_CHANGED_BARE,
  PAY_FIGURES_CHANGED_NEW_CARD,
  PAY_GET_IN_TOUCH,
  PAY_NO_SAVED_CARD,
  PAY_NOT_FOUND,
  PAY_NOT_TAKEN,
  PAY_NOTHING_TO_PAY,
  PAY_QUOTE,
  PAY_QUOTE_BANK_CONFIRMATION,
  PAY_QUOTE_BUSY,
  PAY_QUOTE_CARD_NOT_MOVED,
  PAY_QUOTE_CARD_NOT_READY,
  PAY_QUOTE_ENDED,
  PAY_QUOTE_GET_IN_TOUCH,
  PAY_QUOTE_NEW_CARD,
  PAY_QUOTE_NEW_CARD_NOT_READY,
  PAY_QUOTE_NO_CARD,
  PAY_QUOTE_NOTHING_TO_PAY,
  PAY_QUOTE_PENCE,
  PAY_QUOTE_STILL_CONFIRMING,
  PAY_STILL_CONFIRMING,
  PAY_TOO_MANY_TRIES,
  PAY_TRY_AGAIN,
  PAYMENTS_OFF,
} from '@/components/account/sample-writes'
import {
  CUSTOMER_PAYMENT_REFUSALS,
  customerPaymentRefusalSchema,
  customerPaymentRetryFiguresSchema,
  customerPaymentRetryInputSchema,
  customerPaymentRetryOutputSchema,
  customerPaymentRetryQuoteSchema,
  type CustomerPaymentRetryQuote,
} from '@/contracts/customer-account'
import { CUSTOMER_PAYMENT_WORDS } from '@/server/rules/customer/payment-words'

import { CARD_PRESS, cardTurnOf, UPDATE_CARD_ONLY } from './card'
import {
  cardPaidToast,
  cardPaidTone,
  cardPayWords,
  cardStillSettingUp,
  NOTHING_TO_PAY,
  opensOnSavedCard,
  PAY_FIGURES_CHANGED as FIGURES_CHANGED,
  payFiguresOf,
  payNotice,
  payOfferOf,
  quoteOfRefusal,
  savedCardOf,
  wayChosen,
  type PayOffer,
} from './card-pay'
import { MEMBERSHIP_PRESSES } from './presses'
import { ACCOUNT_CARD_PAY_COPY } from './words'
import { PressKeys, type AccountWrite } from './writes'

// W92i (WQ224): what the card popup offers and says about paying a failed renewal, from the Worker's quote and its
// press's answers (server/rules/customer/payment-retry.ts): the offer each quote makes, the words (drafts: Figma draws
// none of it), the figures a press sends back (R7: the amount as it came, never made here), what is said when the
// payment isn't taken, the toasts, who opens the popup for a payment, and the samples the stories answer with, tied to
// the Worker's own words and contracts.

const VISA = { brand: 'visa', last4: '1234' }
const MASTERCARD = { brand: 'mastercard', last4: '4444' }
const quoted = (quote: CustomerPaymentRetryQuote): AccountWrite<CustomerPaymentRetryQuote> => ({ kind: 'done', answer: quote })

describe('the words (not drawn: drafts for Wayne)', () => {
  it('the button, the confirm line, a wallet’s line, the notices and the toasts, word for word', () => {
    const W = ACCOUNT_CARD_PAY_COPY
    expect([W.saveAndPay('£45'), W.pay('£45')]).toEqual(['Save card and pay £45', 'Pay £45'])
    expect(W.confirmNewCard('£45')).toBe('We’ll save your card, then take £45 from it now.')
    expect(W.confirmSavedCard('£45', 'Visa •••• 1234')).toBe('We’ll take £45 from your Visa •••• 1234 now.')
    expect(W.walletLine('£45', 'Apple Pay')).toBe('Save your card and pay £45 with Apple Pay using the button below')
    expect([W.checking, W.paying, W.savingAndPaying]).toEqual(['Checking your payment', 'Taking your payment', 'Saving your card and taking your payment'])
    expect(W.notChecked).toBe('We couldn’t check your payment just now, so this will only save your card.')
    expect(W.savedNotPaid('Your card was declined. Nothing has been taken.')).toBe('Your card is saved, but we couldn’t take your payment. Your card was declined. Nothing has been taken.')
    expect(W.payNoAnswer).toBe('We couldn’t confirm that your payment was taken. Please try again.')
    expect(W.savedPayNoAnswer).toBe('Your card is saved. We couldn’t confirm that your payment was taken. Please try again.')
    // A payment with no answer may have gone through: its words never say that nothing was taken.
    for (const words of [W.payNoAnswer, W.savedPayNoAnswer]) expect(words).not.toMatch(/nothing (has been|was) taken/i)
    // The brief's draft, and the one for a renewal Stripe's own try had paid by then.
    expect(W.paid).toBe('Payment made. Your membership is active again.')
    expect(W.alreadyPaid).toBe('Your payment had already gone through. Your membership is active again.')
  })
})

describe('what the popup offers, from the quote', () => {
  it('an amount the saved card can pay as things stand: both ways ("Pay" with the saved card, "Save card and pay" with a new one); nothing to say', () => {
    expect(payOfferOf(quoted(PAY_QUOTE))).toEqual({ kind: 'read', offer: { kind: 'pay', amount: '45.00', savedCard: VISA }, note: null, stale: false })
    expect(payOfferOf(quoted(PAY_QUOTE_PENCE))).toMatchObject({ offer: { kind: 'pay', amount: '44.12', savedCard: VISA } })
  })

  it('no card saved yet: "Save card and pay" alone, and nothing said (the popup is how a card is added)', () => {
    expect(payOfferOf(quoted(PAY_QUOTE_NO_CARD))).toEqual({ kind: 'read', offer: { kind: 'pay', amount: '45.00', savedCard: null }, note: null, stale: false })
  })

  const offerOf = (quote: CustomerPaymentRetryQuote): PayOffer => {
    const read = payOfferOf(quoted(quote))
    return read.kind === 'read' ? read.offer : NOTHING_TO_PAY
  }

  it('WQ229 (W92i3): while Update card’s opening quote is read no way is chosen for the customer (so New Card’s fields aren’t opened, and the popup doesn’t change shape under them); Add card, with no saved card to choose, opens on a card as before; a way they pick themselves is chosen at once; once it is read, theirs, the saved card the popup chose (WQ227), or else a card', () => {
    const asking: PayOffer = { kind: 'asking' }
    const [UPDATE, ADD] = [true, false]
    expect(wayChosen(asking, null, UPDATE)).toBeNull()
    // No card saved (Add card): there is none for the quote to choose, so a card from the start, and no change of shape.
    expect(wayChosen(asking, null, ADD)).toBe('card')
    // Their own pick while the quote is read stands, then and after.
    const picks = ['card', 'apple_pay', 'google_pay'] as const
    for (const cardSaved of [UPDATE, ADD]) {
      expect(picks.map((picked) => wayChosen(asking, picked, cardSaved))).toEqual([...picks])
      for (const offer of [offerOf(PAY_QUOTE), offerOf(PAY_QUOTE_NO_CARD), NOTHING_TO_PAY]) expect(picks.map((picked) => wayChosen(offer, picked, cardSaved))).toEqual([...picks])
      // Read, and nothing picked: a card (New Card), whatever the quote says; the saved card only by the popup's own choice (WQ227).
      expect([offerOf(PAY_QUOTE), offerOf(PAY_QUOTE_NO_CARD), offerOf(PAY_QUOTE_CARD_NOT_MOVED), offerOf(PAY_QUOTE_CARD_NOT_READY), NOTHING_TO_PAY].map((offer) => wayChosen(offer, null, cardSaved))).toEqual(['card', 'card', 'card', 'card', 'card'])
      expect(wayChosen(offerOf(PAY_QUOTE), 'saved_card', cardSaved)).toBe('saved_card')
      // A popup opened with no failed renewal (W92h's own) is never asking: a card from the start, as before.
      expect(wayChosen(NOTHING_TO_PAY, null, cardSaved)).toBe('card')
    }
  })

  it('WQ227 (W92i2): the opening quote chooses the saved card ("Pay £45" as the popup opens, New Card second) only when it can pay as things stand, and only for a customer who has done nothing with the ways to pay meanwhile', () => {
    // The saved card can pay, and nothing touched: chosen.
    expect([opensOnSavedCard(offerOf(PAY_QUOTE), true), opensOnSavedCard(offerOf(PAY_QUOTE_PENCE), true)]).toEqual([true, true])
    // A way already picked, a card begun or the focus among the ways to pay: never changed under the customer.
    expect(opensOnSavedCard(offerOf(PAY_QUOTE), false)).toBe(false)
    // Only a card saved now can pay (none saved; the saved one not the membership's): New Card, as before.
    expect([PAY_QUOTE_NO_CARD, PAY_QUOTE_CARD_NOT_MOVED, { ...PAY_QUOTE, canPay: false }].map((quote) => opensOnSavedCard(offerOf(quote), true))).toEqual([false, false, false])
    // Nothing to pay from here (the card still being set up, nothing owed, a quote refused or unread), or still asking: New Card.
    const nothing = [PAY_QUOTE_CARD_NOT_READY, PAY_QUOTE_NOTHING_TO_PAY, PAY_QUOTE_STILL_CONFIRMING, PAY_QUOTE_ENDED]
    expect(nothing.map((quote) => opensOnSavedCard(offerOf(quote), true))).toEqual([false, false, false, false])
    expect([opensOnSavedCard(NOTHING_TO_PAY, true), opensOnSavedCard({ kind: 'asking' }, true)]).toEqual([false, false])
  })

  it('the saved card not the membership’s card, with no save in hand (R4): never offered to pay with; a card saved now can, and nothing is said (W92i2: "try again in a few minutes" is never shown over a button that saves a card)', () => {
    expect(payOfferOf(quoted(PAY_QUOTE_CARD_NOT_MOVED))).toEqual({ kind: 'read', offer: { kind: 'pay', amount: '45.00', savedCard: null }, note: null, stale: false })
    // W92i3 (the W92i2 report's noticed 6): the Worker's own reason for it, `card_not_usable`, whose words say what
    // helps (a card saved now). The popup answers it itself ("Save card and pay"), so they aren't shown over the button.
    expect(PAY_QUOTE_CARD_NOT_MOVED.blocked).toEqual({ reason: 'card_not_usable', message: 'Your saved card can’t be used for this payment. Add a card to pay.' })
    // `card_not_ready` with an amount (the Worker no longer gives it: W92i3) is still answered the same way.
    expect(payOfferOf(quoted({ ...PAY_QUOTE_CARD_NOT_READY, amount: '45.00' }))).toMatchObject({ offer: { kind: 'pay', savedCard: null }, note: null })
    // The saved card is only ever offered on the Worker's `canPay`, whatever card the quote names.
    expect(PAY_QUOTE_CARD_NOT_MOVED.card).toEqual(VISA)
    expect(payOfferOf(quoted({ ...PAY_QUOTE, canPay: false }))).toMatchObject({ offer: { savedCard: null } })
    // `canPay` with no card to name (the Worker never says so): nothing to confirm a payment on, so a new card only.
    expect(payOfferOf(quoted({ ...PAY_QUOTE, card: null }))).toMatchObject({ offer: { kind: 'pay', savedCard: null } })
    // Any other reason given with an amount (the Worker gives none): its words still show.
    expect(payOfferOf(quoted({ ...PAY_QUOTE, canPay: false, blocked: { reason: 'busy', message: 'Busy just now.' } }))).toMatchObject({ offer: { kind: 'pay', savedCard: null }, note: 'Busy just now.' })
  })

  it('W92i2 (the batch 3 review’s S1): the saved card still being set up (a save in hand): no amount, so nothing to pay from here, in the Worker’s words; "Save card and pay" is never offered under them', () => {
    expect(payOfferOf(quoted(PAY_QUOTE_CARD_NOT_READY))).toEqual({
      kind: 'read',
      offer: NOTHING_TO_PAY,
      note: 'We’re still setting up your card with our payment provider. Please try again in a few minutes.',
      stale: true,
    })
    expect(payOfferOf(quoted(PAY_QUOTE_NEW_CARD_NOT_READY))).toMatchObject({ offer: NOTHING_TO_PAY })
  })

  it('no amount: nothing to pay from here, in the Worker’s words for why, and the page behind reads again', () => {
    const blocked = [PAY_QUOTE_STILL_CONFIRMING, PAY_QUOTE_BANK_CONFIRMATION, PAY_QUOTE_BUSY, PAY_QUOTE_NOTHING_TO_PAY, PAY_QUOTE_ENDED, PAY_QUOTE_GET_IN_TOUCH]
    expect(blocked.map((quote) => payOfferOf(quoted(quote)))).toEqual(blocked.map((quote) => ({ kind: 'read', offer: NOTHING_TO_PAY, note: quote.blocked?.message, stale: true })))
    expect(payOfferOf(quoted(PAY_QUOTE_BANK_CONFIRMATION))).toMatchObject({ note: 'Your bank wants to confirm this payment. Please call us.' })
    // No amount and no reason given (the Worker always gives one): still nothing to pay.
    expect(payOfferOf(quoted({ ...PAY_QUOTE, amount: null, canPay: false }))).toEqual({ kind: 'read', offer: NOTHING_TO_PAY, note: null, stale: true })
  })

  it('an amount the press couldn’t send back as it came, or of nothing: no payment is offered (never one made up here)', () => {
    for (const amount of ['45', '45.5', '£45.00', '45.000', '', '0.00', '-45.00', '1e2']) {
      expect(payOfferOf(quoted({ ...PAY_QUOTE, amount })), amount).toEqual({ kind: 'read', offer: NOTHING_TO_PAY, note: 'We couldn’t check your payment just now, so this will only save your card.', stale: false })
    }
  })

  it('the quote refused: the popup only saves a card. The switch off: nothing said, nothing read again (as before W92i); not found: the page behind reads again', () => {
    expect(payOfferOf(PAYMENTS_OFF)).toEqual({ kind: 'read', offer: NOTHING_TO_PAY, note: null, stale: false })
    expect(payOfferOf(PAY_NOT_FOUND)).toEqual({ kind: 'read', offer: NOTHING_TO_PAY, note: null, stale: true })
  })

  it('no answer, or a key given up on: the popup only saves a card, and says it takes no payment; a login the Worker won’t take is its own answer', () => {
    const none = { kind: 'read', offer: NOTHING_TO_PAY, note: 'We couldn’t check your payment just now, so this will only save your card.', stale: false }
    expect(payOfferOf({ kind: 'no_answer' })).toEqual(none)
    expect(payOfferOf({ kind: 'stuck' })).toEqual(none)
    expect(payOfferOf({ kind: 'signed_out' })).toEqual({ kind: 'signed_out' })
  })
})

describe('the popup’s words while it offers a payment', () => {
  it('with a new card: "Save card and pay £45" (WQ224), the confirm line, a wallet’s line; with the saved card: "Pay £45" and the card named', () => {
    const fresh = cardPayWords('45.00', null)
    expect({ ...fresh, walletLine: fresh.walletLine('Google Pay') }).toEqual({
      button: 'Save card and pay £45',
      confirm: 'We’ll save your card, then take £45 from it now.',
      walletLine: 'Save your card and pay £45 with Google Pay using the button below',
      busy: 'Saving your card and taking your payment',
    })
    const saved = cardPayWords('45.00', VISA)
    expect({ ...saved, walletLine: saved.walletLine('Apple Pay') }).toEqual({
      button: 'Pay £45',
      confirm: 'We’ll take £45 from your Visa •••• 1234 now.',
      walletLine: 'Save your card and pay £45 with Apple Pay using the button below',
      busy: 'Taking your payment',
    })
  })

  it('the amount is the quote’s own, written the site’s one way (WQ123): pence kept when there are some, thousands marked; a card with no brand is "Card"', () => {
    expect(cardPayWords('44.12', null).button).toBe('Save card and pay £44.12')
    expect(cardPayWords('44.12', MASTERCARD)).toMatchObject({ button: 'Pay £44.12', confirm: 'We’ll take £44.12 from your Mastercard •••• 4444 now.' })
    expect(cardPayWords('1600.00', null).confirm).toBe('We’ll save your card, then take £1,600 from it now.')
    expect(cardPayWords('45.00', { brand: null, last4: '1234' }).confirm).toBe('We’ll take £45 from your Card •••• 1234 now.')
    expect(cardPayWords('45.00', { brand: 'visa', last4: '' }).confirm).toBe('We’ll take £45 from your Visa now.')
    expect(cardPayWords('45.00', { brand: null, last4: '' }).confirm).toBe('We’ll take £45 from your saved card now.')
  })
})

describe('what a press sends back as confirmed (R7, Q18)', () => {
  it('the amount as the quote gave it and the card’s brand and last four, nothing else: what the contract takes', () => {
    const figures = payFiguresOf(PAY_QUOTE.amount ?? '', VISA)
    expect(figures).toEqual({ amount: '45.00', card: { brand: 'visa', last4: '1234' } })
    expect(customerPaymentRetryFiguresSchema.safeParse(figures).success).toBe(true)
    expect(customerPaymentRetryInputSchema.safeParse({ confirmed: figures }).success).toBe(true)
    // A body that names a customer, or a Stripe id, is refused by the contract.
    expect(customerPaymentRetryInputSchema.safeParse({ confirmed: figures, customerId: 'someone-else' }).success).toBe(false)
    expect(customerPaymentRetryInputSchema.safeParse({ confirmed: { ...figures, paymentMethodId: 'pm_1' } }).success).toBe(false)
  })

  it('the card a save answered goes back by its brand and last four alone (its expiry with it would be refused), and is the card the quote then names', () => {
    expect(customerPaymentRetryFiguresSchema.safeParse({ amount: '45.00', card: CARD_SAVED.card }).success).toBe(false)
    const card = savedCardOf(CARD_SAVED)
    expect(card).toEqual(MASTERCARD)
    expect(payFiguresOf('45.00', CARD_SAVED.card)).toEqual({ amount: '45.00', card: MASTERCARD })
    expect(customerPaymentRetryFiguresSchema.safeParse(payFiguresOf('45.00', card)).success).toBe(true)
    expect(card).toEqual(PAY_QUOTE_NEW_CARD.card)
  })

  it('the payment’s press has its own name (so its own key): kept for the same figures (no answer: the same press again), new for other figures', () => {
    expect(CARD_PRESS).toEqual({ setup: 'card-setup', save: 'card-save', pay: 'card-pay' })
    let made = 0
    const keys = new PressKeys(() => `key-${(made += 1)}`)
    const keyOf = (amount: string, card: { brand: string | null; last4: string }) => keys.keyFor(CARD_PRESS.pay, JSON.stringify(payFiguresOf(amount, card)))
    expect([keyOf('45.00', VISA), keyOf('45.00', VISA)]).toEqual(['key-1', 'key-1'])
    expect(keyOf('44.12', VISA)).toBe('key-2')
    expect(keyOf('44.12', MASTERCARD)).toBe('key-3')
    // Answered (paid, or refused): the key is let go, and the same figures again are a new press.
    keys.answered(CARD_PRESS.pay)
    expect(keyOf('44.12', MASTERCARD)).toBe('key-4')
  })
})

describe('a press that didn’t take the payment', () => {
  it('a refusal is the Worker’s words; when this press saved the card first, that the card is saved, then why the payment wasn’t taken', () => {
    expect(payNotice(PAY_DECLINED, false)).toBe('Your card was declined. Nothing has been taken.')
    expect(payNotice(PAY_DECLINED, true)).toBe('Your card is saved, but we couldn’t take your payment. Your card was declined. Nothing has been taken.')
    expect(payNotice(PAY_BANK_CONFIRMATION, false)).toBe('Your bank wants to confirm this payment. Please call us.')
    expect(payNotice(PAY_BANK_CONFIRMATION, true)).toBe('Your card is saved, but we couldn’t take your payment. Your bank wants to confirm this payment. Please call us.')
  })

  it('no answer (or a key given up on): it may have gone through, so the popup’s own words, with the card saved said first when this press saved it', () => {
    for (const result of [{ kind: 'no_answer' } as const, { kind: 'stuck' } as const]) {
      expect(payNotice(result, false)).toBe('We couldn’t confirm that your payment was taken. Please try again.')
      expect(payNotice(result, true)).toBe('Your card is saved. We couldn’t confirm that your payment was taken. Please try again.')
    }
  })

  it('the figures changed (R7): the quote the refusal gives is what the popup offers next; none, or one it can’t read, and the popup asks again', () => {
    expect(FIGURES_CHANGED).toBe('figures_changed')
    expect(quoteOfRefusal(PAY_FIGURES_CHANGED)).toEqual(PAY_QUOTE_PENCE)
    expect(payOfferOf(quoted(quoteOfRefusal(PAY_FIGURES_CHANGED_NEW_CARD) as CustomerPaymentRetryQuote))).toMatchObject({ offer: { kind: 'pay', amount: '44.12', savedCard: MASTERCARD } })
    expect(quoteOfRefusal(PAY_FIGURES_CHANGED_BARE)).toBeNull()
    expect(quoteOfRefusal({ ...PAY_FIGURES_CHANGED_BARE, quote: { membershipId: 'membership-failed', amount: '44.12' } })).toBeNull()
    expect(quoteOfRefusal({ ...PAY_FIGURES_CHANGED_BARE, quote: { ...PAY_QUOTE_PENCE, paymentMethodId: 'pm_1' } })).toBeNull()
    // Only that refusal carries one; and an answer, or no answer, has none.
    expect(quoteOfRefusal({ ...PAY_DECLINED, quote: PAY_QUOTE })).toBeNull()
    expect([{ kind: 'no_answer' } as const, { kind: 'signed_out' } as const, { kind: 'done', answer: PAID } as const].map(quoteOfRefusal)).toEqual([null, null, null])
  })
})

describe('W92i2 (the batch 3 review’s S1): after a payment refused, a card still being set up stays on offer', () => {
  const inHand = quoted(PAY_QUOTE_NEW_CARD_NOT_READY)

  it('the quote asked again names that card as not ready, with no amount (a save is in hand): the popup keeps what it offered ("Pay £45" with it) and never asks for the card again', () => {
    expect(PAY_QUOTE_NEW_CARD_NOT_READY).toMatchObject({ amount: null, canPay: false, card: MASTERCARD, blocked: { reason: 'card_not_ready' } })
    expect(cardStillSettingUp(inHand, MASTERCARD)).toBe(true)
    // The card a save answered, as the popup holds it.
    expect(cardStillSettingUp(inHand, savedCardOf(CARD_SAVED))).toBe(true)
    expect(cardStillSettingUp(quoted(PAY_QUOTE_CARD_NOT_READY), VISA)).toBe(true)
    // Read from that quote alone there is nothing to pay: the popup would go back to asking for a card.
    expect(payOfferOf(inHand)).toMatchObject({ offer: NOTHING_TO_PAY })
  })

  it('another card than the one on offer (replaced meanwhile), or none named: not kept (the popup offers what the quote says)', () => {
    expect(cardStillSettingUp(inHand, VISA)).toBe(false)
    expect(cardStillSettingUp(inHand, { brand: 'visa', last4: '4444' })).toBe(false)
    expect(cardStillSettingUp(inHand, { brand: 'mastercard', last4: '4445' })).toBe(false)
    expect(cardStillSettingUp(inHand, { brand: null, last4: '4444' })).toBe(false)
    expect(cardStillSettingUp(quoted({ ...PAY_QUOTE_NEW_CARD_NOT_READY, card: null }), MASTERCARD)).toBe(false)
  })

  it('an amount given (a card saved now would pay it), any other reason, nothing in the way, or a quote refused or not answered: not kept', () => {
    expect(cardStillSettingUp(quoted({ ...PAY_QUOTE_CARD_NOT_MOVED, card: MASTERCARD }), MASTERCARD)).toBe(false)
    for (const quote of [PAY_QUOTE_STILL_CONFIRMING, PAY_QUOTE_BANK_CONFIRMATION, PAY_QUOTE_BUSY, PAY_QUOTE_NOTHING_TO_PAY, PAY_QUOTE_ENDED, PAY_QUOTE_GET_IN_TOUCH]) {
      expect(cardStillSettingUp(quoted(quote), VISA), quote.blocked?.reason).toBe(false)
    }
    expect(cardStillSettingUp(quoted(PAY_QUOTE), VISA)).toBe(false)
    expect(cardStillSettingUp(quoted(PAY_QUOTE_NO_CARD), VISA)).toBe(false)
    expect(cardStillSettingUp(quoted({ ...PAY_QUOTE, amount: null, canPay: false }), VISA)).toBe(false)
    for (const read of [PAYMENTS_OFF, PAY_NOT_FOUND, PAY_CARD_NOT_READY, { kind: 'no_answer' } as const, { kind: 'stuck' } as const, { kind: 'signed_out' } as const]) {
      expect(cardStillSettingUp(read, VISA), read.kind).toBe(false)
    }
  })
})

describe('the toasts', () => {
  it('paid: the brief’s draft; a renewal Stripe’s own try had paid by then says so; with `confirming`, the Worker’s words alone (it isn’t active again yet)', () => {
    expect(cardPaidToast(PAID)).toBe('Payment made. Your membership is active again.')
    expect(cardPaidToast(PAID_NEW_CARD)).toBe('Payment made. Your membership is active again.')
    expect(cardPaidToast(PAID_ALREADY)).toBe('Your payment had already gone through. Your membership is active again.')
    expect(cardPaidToast(PAID_UPDATING)).toBe('Your payment has gone through. We’re bringing your membership up to date.')
    expect(cardPaidToast(PAY_CONFIRMING)).toBe('We’re confirming this payment with our payment provider. You don’t need to pay again.')
    expect(cardPaidToast(PAID_AFTER_END)).toBe('Your payment went through, but your membership had already ended. We’ll be in touch to refund it.')
    expect(cardPaidToast({ ...PAID_ALREADY, confirming: PAID_UPDATING.confirming })).toBe('Your payment has gone through. We’re bringing your membership up to date.')
  })

  it('WQ251: the tick only once the membership is active again; gold with the ⓘ for anything still to come (`confirming`)', () => {
    for (const paid of [PAID, PAID_NEW_CARD, PAID_ALREADY]) expect(cardPaidTone(paid)).toBe('success')
    for (const waiting of [PAY_CONFIRMING, PAID_UPDATING, PAID_AFTER_END, { ...PAID_ALREADY, confirming: PAID_UPDATING.confirming }]) expect(cardPaidTone(waiting)).toBe('info')
  })
})

describe('who opens the popup for a payment', () => {
  it('paying a failed renewal is built (`payNow`), so a membership whose payment failed opens the popup for it; one that hasn’t, never', () => {
    expect(MEMBERSHIP_PRESSES.payNow).toBe(true)
    expect(cardTurnOf(PAYMENT_FAILED, MEMBERSHIP_PRESSES)).toEqual({ mode: 'update', pay: { membershipId: 'membership-failed' } })
    expect(cardTurnOf(ACTIVE, MEMBERSHIP_PRESSES)).toEqual({ mode: 'update', pay: null })
    expect(cardTurnOf(ACTIVE, MEMBERSHIP_PRESSES)).toEqual(UPDATE_CARD_ONLY)
    // Not built (a story's, or a slice before this one): W92h's popup, whatever the membership owes.
    expect(cardTurnOf(PAYMENT_FAILED, { payNow: false })).toEqual({ mode: 'update', pay: null })
  })

  it('the W92h report’s noticed 5: Add card when the read names no card for the membership, with its failed renewal to pay all the same', () => {
    expect(cardTurnOf({ ...PAYMENT_FAILED, card: null }, MEMBERSHIP_PRESSES)).toEqual({ mode: 'add', pay: { membershipId: 'membership-failed' } })
    expect(cardTurnOf({ ...ACTIVE, card: null }, MEMBERSHIP_PRESSES)).toEqual({ mode: 'add', pay: null })
    expect(cardTurnOf(ENDED, MEMBERSHIP_PRESSES)).toEqual({ mode: 'add', pay: null })
  })
})

describe('the samples the stories answer with', () => {
  it('carry the Worker’s own words (server/rules/customer/payment-words.ts), one for every reason its contract names', () => {
    const W = CUSTOMER_PAYMENT_WORDS
    const refusals = [
      PAYMENTS_OFF,
      PAY_NOT_FOUND,
      PAY_NOTHING_TO_PAY,
      PAY_ENDED,
      PAY_NO_SAVED_CARD,
      PAY_CARD_NOT_READY,
      PAY_STILL_CONFIRMING,
      PAY_BUSY,
      PAY_FIGURES_CHANGED_BARE,
      PAY_DECLINED,
      PAY_BANK_CONFIRMATION,
      PAY_NOT_TAKEN,
      PAY_GET_IN_TOUCH,
      PAY_TRY_AGAIN,
      PAY_TOO_MANY_TRIES,
      PAY_CARD_NOT_USABLE,
    ]
    expect(refusals.map((one) => [one.reason, one.message])).toEqual([
      ['switched_off', W.switchedOff],
      ['membership_not_found', W.notFound],
      ['nothing_to_pay', W.nothingToPay],
      ['membership_ended', W.membershipEnded],
      ['no_saved_card', W.noSavedCard],
      ['card_not_ready', W.cardNotReady],
      ['still_confirming', W.stillConfirming],
      ['busy', W.busy],
      ['figures_changed', W.figuresChanged],
      ['declined', W.declined(W.declinedPlainly)],
      ['bank_confirmation', W.bankConfirmation],
      ['not_taken', W.notTaken],
      ['get_in_touch', W.getInTouch],
      ['try_again', W.tryAgain],
      // W92i2 (the batch 3 review's S2): the route's own, from its gate.
      ['too_many_tries', W.tooManyTries],
      // W92i3 (the W92i2 report's noticed 6): the saved card can't be charged and no save of it is in hand.
      ['card_not_usable', W.cardNotUsable],
    ])
    expect(refusals.map((one) => one.reason)).toEqual([...CUSTOMER_PAYMENT_REFUSALS])
    for (const one of refusals) expect(customerPaymentRefusalSchema.safeParse({ reason: one.reason, message: one.message }).success, one.reason).toBe(true)
    for (const one of [PAY_FIGURES_CHANGED, PAY_FIGURES_CHANGED_NEW_CARD]) expect(customerPaymentRefusalSchema.safeParse({ reason: one.reason, message: one.message, quote: one.quote }).success).toBe(true)
  })

  it('the quotes and the answers are ones the Worker could give, in its words', () => {
    const W = CUSTOMER_PAYMENT_WORDS
    const quotes = [
      PAY_QUOTE,
      PAY_QUOTE_NEW_CARD,
      PAY_QUOTE_PENCE,
      PAY_QUOTE_NO_CARD,
      PAY_QUOTE_CARD_NOT_MOVED,
      PAY_QUOTE_CARD_NOT_READY,
      PAY_QUOTE_NEW_CARD_NOT_READY,
      PAY_QUOTE_STILL_CONFIRMING,
      PAY_QUOTE_BANK_CONFIRMATION,
      PAY_QUOTE_BUSY,
      PAY_QUOTE_NOTHING_TO_PAY,
      PAY_QUOTE_ENDED,
      PAY_QUOTE_GET_IN_TOUCH,
    ]
    for (const quote of quotes) expect(customerPaymentRetryQuoteSchema.safeParse(quote).success, quote.blocked?.reason ?? 'payable').toBe(true)
    expect(quotes.flatMap((quote) => (quote.blocked ? [[quote.blocked.reason, quote.blocked.message]] : []))).toEqual([
      ['no_saved_card', W.noSavedCard],
      ['card_not_usable', W.cardNotUsable],
      ['card_not_ready', W.cardNotReady],
      ['card_not_ready', W.cardNotReady],
      ['still_confirming', W.stillConfirming],
      ['bank_confirmation', W.bankConfirmation],
      ['busy', W.busy],
      ['nothing_to_pay', W.nothingToPay],
      ['membership_ended', W.membershipEnded],
      ['get_in_touch', W.getInTouch],
    ])
    // The Worker gives an amount only with nothing in the way, or with something a card save puts right (W92i2: so not
    // while a save is in hand: the saved card still being set up); `canPay` only with nothing in the way.
    expect(quotes.map((quote) => [quote.amount !== null, quote.canPay])).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [true, false],
      [true, false],
      [false, false],
      [false, false],
      [false, false],
      [false, false],
      [false, false],
      [false, false],
      [false, false],
      [false, false],
    ])
    for (const done of [PAID, PAID_NEW_CARD, PAID_ALREADY, PAID_UPDATING, PAY_CONFIRMING, PAID_AFTER_END]) expect(customerPaymentRetryOutputSchema.safeParse(done).success).toBe(true)
    expect([PAID_UPDATING.confirming?.message, PAY_CONFIRMING.confirming?.message, PAID_AFTER_END.confirming?.message]).toEqual([W.paidUpdating, W.confirming, W.paidAfterEnd])
    // The samples are for the failing sample membership, whose own figure the quote's amount is.
    expect([PAY_QUOTE.membershipId, PAID.membershipId]).toEqual([PAYMENT_FAILED.membershipId, PAYMENT_FAILED.membershipId])
    expect(PAY_QUOTE.amount).toBe(PAYMENT_FAILED.paymentFailed?.amount)
    expect(PAY_QUOTE.card).toEqual(PAYMENT_FAILED.card)
  })
})
