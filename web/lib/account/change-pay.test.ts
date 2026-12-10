import { describe, expect, it } from 'vitest'

import { CHANGE_PAY_QUOTES } from '@/components/account/sample-change-pay'
import { bookingChangePayAskSchema, bookingChangePayInputSchema, bookingChangePayQuoteSchema, type BookingChangePayment, type BookingChangePayQuote, type FinishBookingPaymentOutput } from '@/contracts/booking-payments'
import type { PaymentAsked } from '@/lib/checkout/place-order'
import { CHECKOUT_COPY } from '@/lib/checkout/words'

import { changePayChoice, changePayRows, changePaySentOf, giftCardApplied, giftCardWords, payForChange, type ChangePayAnswer, type ChangePayEnd } from './change-pay'
import { ACCOUNT_CHANGE_PAY_COPY as WORDS } from './words'
import type { AccountWrite } from './writes'

// W92k (WQ240, WQ245): the rules of the one "pay for a change" step (components/account/ChangePayPopup.tsx), which W92l
// to W92n's changes share: what its rows say of the Worker's quote, what a press sends back as confirmed, and how a
// press goes: the change held, Stripe's confirm in the browser, then the Worker asked how it ended until it says.

const { addOns, storeCredit, giftCard, nothingLeft, noSavedCard } = CHANGE_PAY_QUOTES

const PAYMENT: BookingChangePayment = { pendingId: 'pending-1', paymentIntentId: 'pi_1', clientSecret: 'pi_1_secret_1', amount: '15.00', savedCard: false }

const done = <Answer>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })
const ended = (status: FinishBookingPaymentOutput['status'], message?: string): AccountWrite<FinishBookingPaymentOutput> => done({ pendingId: 'pending-1', status, ...(message === undefined ? {} : { message }) })
const STILL = ended('pending', 'The Worker’s own words: still being confirmed.')

/** One press against a scripted Worker and Stripe: what it came to, and everything that was asked, in order. */
async function pressed(script: {
  press?: AccountWrite<ChangePayAnswer> | null
  /** Stripe's answer: the bank's words for a refused card, none, or a fault. */
  stripe?: string | null | 'throws'
  /** What `finish` answers, in order (the last again). */
  finish?: readonly AccountWrite<FinishBookingPaymentOutput>[]
}): Promise<{ end: ChangePayEnd<ChangePayAnswer> | null; asked: string[]; confirmed: PaymentAsked[] }> {
  const asked: string[] = []
  const confirmed: PaymentAsked[] = []
  let time = 0
  let finishes = 0
  const answers = script.finish ?? [ended('paid')]
  const end = await payForChange({
    press: async () => {
      asked.push('press')
      return script.press === undefined ? done({ payment: PAYMENT }) : script.press
    },
    confirm: async (payment) => {
      asked.push('confirm')
      confirmed.push(payment)
      if (script.stripe === 'throws') throw new Error('Stripe.js went away')
      return { cardWords: script.stripe ?? null }
    },
    finish: async (pendingId) => {
      asked.push(`finish ${pendingId}`)
      return answers[Math.min(finishes++, answers.length - 1)] ?? { kind: 'no_answer' }
    },
    clock: {
      now: () => time,
      wait: async (ms) => {
        asked.push(`wait ${ms}`)
        time += ms
      },
    },
  })
  return { end, asked, confirmed }
}

describe('the samples', () => {
  it('each is a quote as the contract has it (the stories show nothing a Worker couldn’t answer)', () => {
    for (const [name, quote] of Object.entries(CHANGE_PAY_QUOTES)) expect(bookingChangePayQuoteSchema.safeParse(quote).success, name).toBe(true)
  })

  it('the contracts take no customer, no staff and no card id with the figures, and no figure left out', () => {
    expect(bookingChangePayQuoteSchema.safeParse({ ...addOns, customerId: 'someone-else' }).success).toBe(false)
    expect(bookingChangePayQuoteSchema.safeParse({ ...addOns, savedCard: { brand: 'visa', last4: '1234', paymentMethodId: 'pm_1' } }).success).toBe(false)
    expect(bookingChangePayAskSchema.safeParse({ storeCredit: '12.00', giftCard: null, customerId: 'someone-else' }).success).toBe(false)
    const sent = changePaySentOf(addOns, 'card')
    for (const extra of [{ customerId: 'someone-else' }, { staffId: 'staff-1' }, { amount: '0.01' }]) expect(bookingChangePayInputSchema.safeParse({ ...sent, ...extra }).success).toBe(false)
    for (const field of ['storeCredit', 'giftCard', 'payWith', 'confirmed']) {
      expect(bookingChangePayInputSchema.safeParse(Object.fromEntries(Object.entries(sent).filter(([key]) => key !== field))).success, field).toBe(false)
    }
    expect(bookingChangePayInputSchema.safeParse({ ...sent, confirmed: { amountDue: '15.00' } }).success).toBe(false)
  })
})

describe('the rows under the change’s own lines', () => {
  it('"To pay" is what a card pays, as the Worker gives it; what store credit and a gift card take off is above it', () => {
    expect(changePayRows(addOns)).toEqual([{ key: 'to-pay', label: 'To pay', value: '£15' }])
    expect(changePayRows(storeCredit)).toEqual([
      { key: 'store-credit', label: 'Store credit', value: '−£12' },
      { key: 'to-pay', label: 'To pay', value: '£3' },
    ])
    expect(changePayRows(giftCard)).toEqual([
      { key: 'gift-card', label: 'Gift card: ••••PKDS', value: '−£5.50' },
      { key: 'to-pay', label: 'To pay', value: '£9.50' },
    ])
    expect(changePayRows(nothingLeft).at(-1)).toEqual({ key: 'to-pay', label: 'To pay', value: '£0' })
  })

  it('nothing is summed here (WQ123): figures that don’t add up are written as they came', () => {
    const odd: BookingChangePayQuote = { ...storeCredit, amountDue: '15.00', toPay: '2.75' }
    expect(changePayRows(odd)).toEqual([
      { key: 'store-credit', label: 'Store credit', value: '−£12' },
      { key: 'to-pay', label: 'To pay', value: '£2.75' },
    ])
    expect(changePaySentOf(odd, 'card')).toMatchObject({ confirmed: { amountDue: '15.00', toPay: '2.75' } })
  })

  it('a gift card that can’t be used takes nothing off and is no chip: its words are the Worker’s', () => {
    const used = giftCard.giftCard
    if (!used) throw new Error('the sample has a gift card')
    const refused: BookingChangePayQuote = { ...addOns, giftCard: { ...used, used: null, left: null, problem: { reason: 'no_balance', message: 'There is no balance left on this gift card.' } } }
    expect(giftCardWords(refused)).toBe('There is no balance left on this gift card.')
    expect(giftCardApplied(refused)).toBeNull()
    expect(changePayRows(refused)).toEqual([{ key: 'to-pay', label: 'To pay', value: '£15' }])
    expect(changePaySentOf(refused, 'card').giftCard).toBeNull()
  })

  it('a gift card with a problem pays nothing even if a figure came with it: no row, no chip, and none sent', () => {
    const used = giftCard.giftCard
    if (!used) throw new Error('the sample has a gift card')
    const odd: BookingChangePayQuote = { ...giftCard, giftCard: { ...used, problem: { reason: 'no_balance', message: 'There is no balance left on this gift card.' } } }
    expect(odd.giftCard?.used).toBe('5.50')
    expect(changePayRows(odd).map((row) => row.key)).toEqual(['to-pay'])
    expect(giftCardApplied(odd)).toBeNull()
    expect(changePaySentOf(odd, 'card').giftCard).toBeNull()
  })

  it('a gift card that isn’t needed yet (store credit covers it all) stays on, as the checkout keeps it, and takes nothing off', () => {
    const used = giftCard.giftCard
    if (!used) throw new Error('the sample has a gift card')
    const spare: BookingChangePayQuote = { ...nothingLeft, giftCard: { ...used, used: null, left: null, problem: { reason: 'not_needed', message: 'This gift card isn’t needed.' } } }
    expect(giftCardWords(spare)).toBeNull()
    expect(giftCardApplied(spare)).toEqual({ code: 'PADDOCKPKDS', chip: '••••PKDS', line: null })
    expect(changePayRows(spare).map((row) => row.key)).toEqual(['store-credit', 'to-pay'])
    expect(changePaySentOf(spare, 'card').giftCard).toBeNull()
  })

  it('a gift card in use shows its last four only, what it pays and what is left on it, in the checkout’s words', () => {
    expect(giftCardApplied(giftCard)).toEqual({ code: 'PADDOCKPKDS', chip: '••••PKDS', line: CHECKOUT_COPY.giftCardLine('PKDS', '£5.50', '£0') })
    expect(giftCardWords(giftCard)).toBeNull()
    expect(giftCardApplied(addOns)).toBeNull()
  })
})

describe('the choice the step shows and asks with next', () => {
  it('is the quote’s: nothing chosen, store credit, a gift card', () => {
    expect(changePayChoice(addOns)).toEqual({ storeCredit: null, giftCard: null })
    expect(changePayChoice(storeCredit)).toEqual({ storeCredit: '12.00', giftCard: null })
    expect(changePayChoice(giftCard)).toEqual({ storeCredit: null, giftCard: 'PADDOCKPKDS' })
  })

  it('the store credit is what the Worker uses, whatever was asked for: the row, the stepper and the press say one figure', () => {
    // £12 was ticked, and £10 of it was left by the time the Worker answered.
    const less: BookingChangePayQuote = { ...storeCredit, storeCredit: { available: '10.00', used: '10.00', most: '10.00' }, toPay: '5.00' }
    expect(changePayChoice(less).storeCredit).toBe('10.00')
    expect(changePaySentOf(less, 'card').storeCredit).toBe('10.00')
    // All of it gone: no longer ticked.
    expect(changePayChoice({ ...addOns, storeCredit: null }).storeCredit).toBeNull()
  })

  it('a gift card that can’t be used is let go; one only not needed yet stays on', () => {
    const on = giftCard.giftCard
    if (!on) throw new Error('the sample has a gift card')
    expect(changePayChoice(CHANGE_PAY_QUOTES.giftCardUnknown).giftCard).toBeNull()
    expect(changePayChoice({ ...nothingLeft, giftCard: { ...on, used: null, left: null, problem: { reason: 'not_needed', message: 'This gift card isn’t needed.' } } })).toEqual({ storeCredit: '15.00', giftCard: 'PADDOCKPKDS' })
  })

  it('is what the contract takes to ask with', () => {
    for (const [name, quote] of Object.entries(CHANGE_PAY_QUOTES)) expect(bookingChangePayAskSchema.safeParse(changePayChoice(quote)).success, name).toBe(true)
  })
})

describe('what a press sends back as confirmed (R7)', () => {
  it('the quote’s own figures: what the change comes to, what each way takes, and what is left for a card', () => {
    expect(changePaySentOf(addOns, 'saved_card')).toEqual({ storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } })
    expect(changePaySentOf(storeCredit, 'card')).toEqual({ storeCredit: '12.00', giftCard: null, payWith: 'card', confirmed: { amountDue: '15.00', toPay: '3.00' } })
    expect(changePaySentOf(giftCard, 'card')).toEqual({ storeCredit: null, giftCard: { code: 'PADDOCKPKDS', amount: '5.50' }, payWith: 'card', confirmed: { amountDue: '15.00', toPay: '9.50' } })
  })

  it('is the press’s contract, whatever the figures and the way to pay', () => {
    for (const [name, quote] of Object.entries(CHANGE_PAY_QUOTES)) {
      for (const way of ['card', 'saved_card', 'apple_pay', 'google_pay'] as const) expect(bookingChangePayInputSchema.safeParse(changePaySentOf(quote, way)).success, `${name} by ${way}`).toBe(true)
    }
  })

  it('a wallet pays as a card does (the Worker’s payment is for cards; the saved card is put on it only when chosen)', () => {
    expect(changePaySentOf(noSavedCard, 'apple_pay').payWith).toBe('card')
    expect(changePaySentOf(noSavedCard, 'google_pay').payWith).toBe('card')
  })

  it('with nothing left for a card it names none, whatever was chosen before', () => {
    expect(changePaySentOf(nothingLeft, 'saved_card')).toEqual({ storeCredit: '15.00', giftCard: null, payWith: null, confirmed: { amountDue: '15.00', toPay: '0.00' } })
  })

  it('store credit offered but not used is not sent', () => {
    expect(addOns.storeCredit).toMatchObject({ used: '0.00' })
    expect(changePaySentOf(addOns, 'card').storeCredit).toBeNull()
  })
})

describe('a press, to its end', () => {
  it('the change is held, Stripe confirms it in the browser, and the Worker says it is paid', async () => {
    const { end, asked, confirmed } = await pressed({})
    expect(end).toEqual({ kind: 'paid', answer: { payment: PAYMENT } })
    expect(asked).toEqual(['press', 'confirm', 'finish pending-1'])
    expect(confirmed).toEqual([{ kind: 'payment', clientSecret: 'pi_1_secret_1', savedCard: false }])
  })

  it('the saved card is told to Stripe as the saved card (no card fields)', async () => {
    const { confirmed } = await pressed({ press: done({ payment: { ...PAYMENT, savedCard: true } }) })
    expect(confirmed).toEqual([{ kind: 'payment', clientSecret: 'pi_1_secret_1', savedCard: true }])
  })

  it('nothing was left for a card: the change is made, and neither Stripe nor the finish is asked', async () => {
    const { end, asked } = await pressed({ press: done({ payment: null }) })
    expect(end).toEqual({ kind: 'paid', answer: { payment: null } })
    expect(asked).toEqual(['press'])
  })

  it('Stripe.js is never taken at its word: it says yes, the Worker says no, and it is not paid', async () => {
    const { end } = await pressed({ stripe: null, finish: [ended('not_paid', 'The Worker’s own words: nothing has been charged.')] })
    expect(end).toEqual({ kind: 'not_paid', message: 'The Worker’s own words: nothing has been charged.', cardWords: null })
  })

  it('a card the bank refused is still asked about (so the change is undone at once), and its words are kept for the card’s fields; the notice says only that nothing was charged (WQ174)', async () => {
    const { end, asked } = await pressed({ stripe: 'Your card was declined.', finish: [ended('not_paid', 'Your bank didn’t confirm the payment.')] })
    expect(asked).toEqual(['press', 'confirm', 'finish pending-1'])
    expect(end).toEqual({ kind: 'not_paid', message: WORDS.cardRefused, cardWords: 'Your card was declined.' })
  })

  it('a card the bank refused, then paid all the same (the customer’s bank changed its mind in the window): the Worker’s yes wins', async () => {
    const { end } = await pressed({ stripe: 'Your card was declined.', finish: [ended('paid')] })
    expect(end).toEqual({ kind: 'paid', answer: { payment: PAYMENT } })
  })

  it('a fault in Stripe.js says nothing of the payment: the Worker is asked', async () => {
    const { end, asked } = await pressed({ stripe: 'throws' })
    expect(asked).toEqual(['press', 'confirm', 'finish pending-1'])
    expect(end?.kind).toBe('paid')
  })

  it('still being confirmed: asked again every 2 seconds until it is', async () => {
    const { end, asked } = await pressed({ finish: [STILL, STILL, ended('paid')] })
    expect(asked).toEqual(['press', 'confirm', 'finish pending-1', 'wait 2000', 'finish pending-1', 'wait 2000', 'finish pending-1'])
    expect(end?.kind).toBe('paid')
  })

  it('still being confirmed after 30 seconds: the page stops asking and waits, in the Worker’s words (Stripe’s notice or the 5-minute check ends it)', async () => {
    const { end, asked } = await pressed({ finish: [STILL] })
    expect(end).toEqual({ kind: 'waiting', message: 'The Worker’s own words: still being confirmed.' })
    expect(asked.filter((one) => one === 'finish pending-1')).toHaveLength(16)
  })

  it.each([
    ['no answer', { kind: 'no_answer' }],
    ['a login that has ended', { kind: 'signed_out' }],
    ['a refusal that says nothing of the payment', { kind: 'refused', message: 'Too many tries. Please wait a minute and try again.', reason: 'too_many_tries', field: null }],
  ] as const)('once Stripe has answered, %s from the finish is asked again, and never said as "nothing has been charged"', async (_name, answer) => {
    expect((await pressed({ finish: [answer, ended('paid')] })).end?.kind).toBe('paid')
    const { end } = await pressed({ finish: [answer] })
    expect(end).toEqual({ kind: 'waiting', message: WORDS.stillConfirming })
    expect(WORDS.stillConfirming).not.toMatch(/nothing has been charged/i)
  })

  it('a payment the Worker doesn’t have for them: its words, and nothing more is asked', async () => {
    const gone = { kind: 'refused', message: 'We couldn’t find that payment.', reason: 'payment_not_found', field: null } as const
    const { end, asked } = await pressed({ finish: [gone] })
    expect(end).toEqual({ kind: 'refused', message: 'We couldn’t find that payment.', reason: 'payment_not_found' })
    expect(asked).toEqual(['press', 'confirm', 'finish pending-1'])
  })

  it('the same press answered again without its secret (15 minutes on): nothing is given to Stripe, and the Worker says how it ended', async () => {
    const bare: BookingChangePayment = { pendingId: PAYMENT.pendingId, paymentIntentId: PAYMENT.paymentIntentId, amount: PAYMENT.amount, savedCard: false }
    const { end, asked } = await pressed({ press: done({ payment: bare }), finish: [ended('not_paid', 'The Worker’s own words: nothing has been charged.')] })
    expect(asked).toEqual(['press', 'finish pending-1'])
    expect(end).toEqual({ kind: 'not_paid', message: 'The Worker’s own words: nothing has been charged.', cardWords: null })
  })

  it.each([
    ['refused', { kind: 'refused', message: 'This session is now full.', reason: 'session_full', field: null }, { kind: 'refused', message: 'This session is now full.', reason: 'session_full' }],
    ['no answer (it may have gone through)', { kind: 'no_answer' }, { kind: 'no_answer' }],
    ['a key the Worker gave up on', { kind: 'stuck' }, { kind: 'no_answer' }],
    ['a login it won’t take', { kind: 'signed_out' }, { kind: 'signed_out' }],
  ] as const)('the press itself %s: nothing is given to Stripe and nothing finished', async (_name, answer, end) => {
    const run = await pressed({ press: answer })
    expect(run.end).toEqual(end)
    expect(run.asked).toEqual(['press'])
  })

  it('a press that wasn’t sent (another was on its way) comes to nothing', async () => {
    expect(await pressed({ press: null })).toMatchObject({ end: null, asked: ['press'] })
  })
})
