import { describe, expect, it, vi } from 'vitest'

import {
  ADD_ON_UNAVAILABLE,
  ADD_ONS_QUOTE,
  ADD_ONS_QUOTE_CREDIT,
  ADD_ONS_QUOTE_NOTHING,
  ADD_ONS_TOO_LATE,
  AFTER_ADD_ONS,
  AFTER_GUEST,
  AFTER_MOVE,
  AFTER_MOVE_CHEAPER,
  AFTER_MOVE_SAME,
  AFTER_SETTLE,
  AFTER_SETTLE_NO_CARD,
  CHANGE_AMOUNT_CHANGED,
  CHANGE_HELD,
  CHANGE_MADE,
  CHANGE_PAYMENT_OPEN,
  CHANGES_OFF,
  GUEST_QUOTE,
  GUEST_QUOTE_NOTHING,
  LAPSED_BOOKING,
  MOVE_CREDIT_CHANGED,
  MOVE_ONE_PER_DAY,
  MOVE_QUOTE,
  MOVE_QUOTE_CHEAPER,
  MOVE_QUOTE_CREDIT_BACK,
  MOVE_QUOTE_SAME,
  MOVE_REFUND_CHANGED,
  MOVE_SESSION_FULL,
  MOVE_TOO_LATE,
  PAY_BY_PASSED_BOOKING,
  PAYMENT_OPEN_BOOKING,
  SESSION_FULL,
  SETTLE_CANCELLED,
  SETTLE_NOTHING_TO_PAY,
  SETTLE_QUOTE,
  SETTLE_TOO_LATE,
  whilePaymentOpen,
} from '@/components/account/sample-booking-changes'
import { CHECKED_IN_BOOKING, INSIDE_24_HOURS_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING, PAYMENT_NEEDED_BOOKING, UPCOMING_BOOKING } from '@/components/account/sample-bookings'
import { CHANGE_PAID } from '@/components/account/sample-change-pay'
import { NO_WRITES } from '@/components/account/sample-writes'
import { SAMPLE_ADD_ONS, samplePublic } from '@/components/modules/booking/sample-book'
import {
  bookingAddOnsInputSchema,
  bookingAddOnsQuoteInputSchema,
  bookingAddOnsQuoteSchema,
  bookingChangeOutputSchema,
  bookingGuestInputSchema,
  bookingGuestQuoteInputSchema,
  bookingGuestQuoteSchema,
  bookingMoveInputSchema,
  bookingMoveQuoteInputSchema,
  bookingMoveQuoteSchema,
  bookingSettleInputSchema,
  bookingSettleQuoteInputSchema,
  bookingSettleQuoteSchema,
  type BookingMoveCredit,
  type BookingMoveQuote,
} from '@/contracts/booking-changes'
import { customerBookingDetailSchema } from '@/contracts/customer-account'
import { BOOKING_PAYMENT_WORDS } from '@/server/rules/customer/booking-payment-words'
import { ADD_ONS_REFUSAL_WORDS, GUEST_REFUSAL_WORDS, MOVE_REFUSAL_WORDS, SETTLE_REFUSAL_WORDS } from '@/server/rules/customer/change-words'
import { FIELD_WORDS } from '@/server/rules/orders/checkout-words'

import {
  addGuestOf,
  addOnLines,
  addOnsCallsOf,
  addOnsOf,
  chosenAddOns,
  guestCallsOf,
  guestPriceLine,
  guestProblems,
  guestSent,
  guestSessionLine,
  MOST_OF_ONE_ADD_ON,
  MOVE_FIGURES_CHANGED,
  moveButtonWords,
  moveCallsOf,
  movedToast,
  moveFrom,
  moveNote,
  moveOf,
  moveRows,
  NO_GUEST,
  payBookingOf,
  payBookingView,
  settleCallsOf,
  type GuestFields,
} from './booking-changes'
import { changePaySentOf } from './change-pay'
import { ACCOUNT_PRESSES, type AccountPresses } from './presses'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from './words'
import type { AccountWrites } from './writes'

// W92lmn: what the booking page's own changes say and send, from the Worker's reads, quotes and presses: Add add-ons
// (W92l: the panel 1399:34495, the pay popup 1399:34508), Add Guest (WQ195, WQ245: not drawn), the move (W92m: the
// panel 1174:15819, the popup 1135:10620), and paying for a Payment needed booking (W92n, G8: not drawn). Money as WQ123
// writes it ("£3" where Figma types "£3.00"), and every figure the Worker's.

const OFF: AccountPresses = { cancel: true, move: false, payBooking: false, addOns: false, addGuest: false }
const ASK = { storeCredit: null, giftCard: null }

describe('the samples', () => {
  it('each is what the contracts have, so the stories show nothing a Worker couldn’t answer', () => {
    for (const quote of [ADD_ONS_QUOTE, ADD_ONS_QUOTE_CREDIT, ADD_ONS_QUOTE_NOTHING]) expect(bookingAddOnsQuoteSchema.safeParse(quote).success).toBe(true)
    for (const quote of [GUEST_QUOTE, GUEST_QUOTE_NOTHING]) expect(bookingGuestQuoteSchema.safeParse(quote).success).toBe(true)
    for (const quote of [MOVE_QUOTE, MOVE_QUOTE_SAME, MOVE_QUOTE_CHEAPER, MOVE_QUOTE_CREDIT_BACK]) expect(bookingMoveQuoteSchema.safeParse(quote).success).toBe(true)
    expect(bookingSettleQuoteSchema.safeParse(SETTLE_QUOTE).success).toBe(true)
    for (const answer of [CHANGE_MADE, CHANGE_HELD]) expect(bookingChangeOutputSchema.safeParse(answer).success).toBe(true)
    for (const booking of [AFTER_ADD_ONS, AFTER_GUEST, AFTER_MOVE, AFTER_MOVE_SAME, AFTER_MOVE_CHEAPER, PAYMENT_OPEN_BOOKING]) expect(customerBookingDetailSchema.safeParse(booking).success).toBe(true)
    for (const booking of [AFTER_SETTLE, AFTER_SETTLE_NO_CARD, PAY_BY_PASSED_BOOKING, LAPSED_BOOKING, whilePaymentOpen(PAYMENT_NEEDED_BOOKING)]) expect(customerBookingDetailSchema.safeParse(booking).success).toBe(true)
  })

  it('the refusals are in the Worker’s own words, each under the reason it gives them for', () => {
    for (const one of [ADD_ONS_TOO_LATE, ADD_ON_UNAVAILABLE, CHANGE_AMOUNT_CHANGED, CHANGE_PAYMENT_OPEN]) expect(one.message).toBe(ADD_ONS_REFUSAL_WORDS[one.reason])
    for (const one of [SESSION_FULL, CHANGE_AMOUNT_CHANGED]) expect(one.message).toBe(GUEST_REFUSAL_WORDS[one.reason])
    for (const one of [MOVE_ONE_PER_DAY, MOVE_SESSION_FULL, MOVE_TOO_LATE, MOVE_REFUND_CHANGED, MOVE_CREDIT_CHANGED, CHANGE_AMOUNT_CHANGED]) expect(one.message).toBe(MOVE_REFUSAL_WORDS[one.reason])
    for (const one of [SETTLE_TOO_LATE, SETTLE_CANCELLED, SETTLE_NOTHING_TO_PAY, CHANGE_AMOUNT_CHANGED]) expect(one.message).toBe(SETTLE_REFUSAL_WORDS[one.reason])
    expect(CHANGES_OFF.message).toBe(BOOKING_PAYMENT_WORDS.switchedOff)
  })
})

describe('Pay for a Payment needed booking (W92n, WQ241; G8: not drawn)', () => {
  const view = payBookingOf(PAYMENT_NEEDED_BOOKING)!

  it('offered while the Worker says so and the press is built, and it is all such a booking offers: never past its pay-by, nor while its payment is open, nor for any other booking', () => {
    expect(view).toEqual({ bookingId: 'booking-5', service: 'Contrast Therapy', when: '10:00 - Sunday 15 November' })
    expect([addOnsOf(PAYMENT_NEEDED_BOOKING), addGuestOf(PAYMENT_NEEDED_BOOKING), moveOf(PAYMENT_NEEDED_BOOKING)]).toEqual([null, null, null])
    for (const booking of [PAY_BY_PASSED_BOOKING, whilePaymentOpen(PAYMENT_NEEDED_BOOKING), LAPSED_BOOKING, AFTER_SETTLE, UPCOMING_BOOKING, INSIDE_24_HOURS_BOOKING, CHECKED_IN_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING]) {
      expect(payBookingOf(booking)).toBeNull()
    }
    expect(payBookingOf(PAYMENT_NEEDED_BOOKING, { ...ACCOUNT_PRESSES, payBooking: false })).toBeNull()
    // The Dashboard's item names the same booking (it has no more of it than this).
    expect(payBookingView({ bookingId: 'booking-5', name: 'Contrast Therapy', startsAt: PAYMENT_NEEDED_BOOKING.startsAt })).toEqual(view)
  })

  it('its words: the popup’s title and note, its button once nothing is left for a card, the toast', () => {
    expect([WORDS.payTitle, WORDS.payNote, WORDS.payConfirm, WORDS.bookingPaid]).toEqual(['Pay for booking', 'Your booking is confirmed once it’s paid for.', 'Pay for booking', 'Booking confirmed'])
  })

  it('the quote: the ways to pay chosen, to its booking; the booking’s line, then their own place at the Worker’s figure', async () => {
    const bookingSettleQuote = vi.fn<AccountWrites['bookingSettleQuote']>(async () => ({ kind: 'done', answer: { ...SETTLE_QUOTE, price: '20.50' } }))
    const asked = { storeCredit: '12.00', giftCard: 'SEEDCARD' }
    expect(await settleCallsOf({ ...NO_WRITES, bookingSettleQuote }, view).quote('login', asked)).toEqual({
      kind: 'done',
      answer: {
        lines: [
          { key: 'session', label: 'Contrast Therapy', value: '10:00 - Sunday 15 November' },
          { key: 'place', label: 'Your place', value: '£20.50' },
        ],
        pay: SETTLE_QUOTE.pay,
        agreed: null,
      },
    })
    expect(bookingSettleQuote.mock.calls).toEqual([['login', 'booking-5', { pay: asked }]])
    expect(bookingSettleQuoteInputSchema.safeParse(bookingSettleQuote.mock.calls[0]?.[2]).success).toBe(true)
  })

  it('the press: to its booking, with the figures shown and nothing else, under its key; how its payment ended is the one route every change shares', async () => {
    const bookingSettle = vi.fn<AccountWrites['bookingSettle']>(async () => ({ kind: 'done', answer: CHANGE_HELD }))
    const bookingPaymentFinish = vi.fn<AccountWrites['bookingPaymentFinish']>(async () => ({ kind: 'done', answer: CHANGE_PAID }))
    const calls = settleCallsOf({ ...NO_WRITES, bookingSettle, bookingPaymentFinish }, view)
    const sent = changePaySentOf(SETTLE_QUOTE.pay, 'saved_card')
    expect(await calls.pay('login', 'press-key-0000000001', sent, null)).toEqual({ kind: 'done', answer: CHANGE_HELD })
    expect(bookingSettle.mock.calls).toEqual([['login', 'press-key-0000000001', 'booking-5', { pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } } }]])
    expect(bookingSettleInputSchema.safeParse(bookingSettle.mock.calls[0]?.[3]).success).toBe(true)
    expect(await calls.finish('login', 'pending-1')).toEqual({ kind: 'done', answer: CHANGE_PAID })
    expect(bookingPaymentFinish.mock.calls).toEqual([['login', 'pending-1']])
    // A refusal, no answer and a login it won't take come as they are.
    for (const answer of [SETTLE_TOO_LATE, { kind: 'no_answer' }, { kind: 'signed_out' }] as const) {
      expect(await settleCallsOf({ ...NO_WRITES, bookingSettleQuote: async () => answer }, view).quote('login', ASK)).toEqual(answer)
    }
  })
})

describe('Add add-ons: the panel (1399:34495)', () => {
  it('names the booking as Figma does, its people as booked, and the note with its cut-off', () => {
    expect(addOnsOf(UPCOMING_BOOKING)).toEqual({
      bookingId: 'booking-1',
      session: { service: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', when: '08:00 - Thursday 12 November', detail: '60 min - Public - Off-Peak' },
      people: [
        { key: 'you', label: 'You', value: 'Booked' },
        { key: 'guests', label: '1 Guest', value: 'Booked' },
      ],
      until: '06:00 on Thursday 12 November',
      note: 'You can add add-ons until 06:00 on Thursday 12 November. Add-ons can’t be removed online.',
    })
  })

  it('alone: "You"; more guests (not drawn); a private session with no band', () => {
    expect(addOnsOf({ ...UPCOMING_BOOKING, people: 1 })?.people).toEqual([{ key: 'you', label: 'You', value: 'Booked' }])
    expect(addOnsOf({ ...UPCOMING_BOOKING, people: 4 })?.people.map((row) => row.label)).toEqual(['You', '3 Guests'])
    expect(addOnsOf({ ...UPCOMING_BOOKING, type: 'private', band: null })?.session.detail).toBe('60 min - Private')
  })

  it('offered while the Worker says so and the press is built: inside 24 hours too (its own 2), never once checked in, cancelled, past, waiting for its payment or with one open', () => {
    expect(addOnsOf(INSIDE_24_HOURS_BOOKING)).not.toBeNull()
    for (const booking of [CHECKED_IN_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING, PAYMENT_NEEDED_BOOKING, PAYMENT_OPEN_BOOKING]) expect(addOnsOf(booking)).toBeNull()
    expect(addOnsOf(UPCOMING_BOOKING, OFF)).toBeNull()
  })

  it('what is asked for: the cards’ order, by their Sanity ids, none of one not chosen, and nothing the page doesn’t sell', () => {
    expect(chosenAddOns(SAMPLE_ADD_ONS, { 'smoothie-knoll': 2, 'towel-one': 1, robe: 0, gone: 4 })).toEqual([
      { addOn: 'towel-one', quantity: 1 },
      { addOn: 'smoothie-knoll', quantity: 2 },
    ])
    expect(chosenAddOns(SAMPLE_ADD_ONS, {})).toEqual([])
    // The most the contract takes of one, which the stepper stops at.
    expect(bookingAddOnsQuoteInputSchema.safeParse({ addOns: [{ addOn: 'robe', quantity: MOST_OF_ONE_ADD_ON }], pay: ASK }).success).toBe(true)
    expect(bookingAddOnsQuoteInputSchema.safeParse({ addOns: [{ addOn: 'robe', quantity: MOST_OF_ONE_ADD_ON + 1 }], pay: ASK }).success).toBe(false)
  })

  it('"Add-ons to add": each line as the Worker priced it for this customer; one on credits names them', () => {
    expect(addOnLines(ADD_ONS_QUOTE)).toEqual([
      { key: 'towel-one', label: 'One Towel Hire × 1', value: '£3' },
      { key: 'smoothie-knoll', label: 'Smoothie High Brown Knoll × 2', value: '£12' },
    ])
    expect(addOnLines(ADD_ONS_QUOTE_CREDIT).map((line) => line.value)).toEqual(['1 add-on credit', '£10'])
    // Two of one on two credits.
    const two = { ...ADD_ONS_QUOTE_CREDIT, addOns: [{ addOn: 'towel-one', name: 'One Towel Hire', quantity: 2, price: '0.00', credits: 2 }], credits: 2 }
    expect(addOnLines(two)).toEqual([{ key: 'towel-one', label: 'One Towel Hire × 2', value: '2 add-on credits' }])
  })
})

describe('Add add-ons: paying (1399:34508)', () => {
  const view = addOnsOf(UPCOMING_BOOKING)!
  const chosen = [
    { addOn: 'towel-one', quantity: 1 },
    { addOn: 'smoothie-knoll', quantity: 2 },
  ]

  it('the quote: the choice and the ways to pay chosen, to its booking; the booking’s own line first, then the add-ons', async () => {
    const bookingAddOnsQuote = vi.fn<AccountWrites['bookingAddOnsQuote']>(async () => ({ kind: 'done', answer: ADD_ONS_QUOTE }))
    const calls = addOnsCallsOf({ ...NO_WRITES, bookingAddOnsQuote }, view, chosen)
    const asked = { storeCredit: '12.00', giftCard: 'SEEDCARD' }
    expect(await calls.quote('login', asked)).toEqual({
      kind: 'done',
      answer: {
        lines: [
          { key: 'session', label: 'Contrast Therapy', value: '08:00 - Thursday 12 November' },
          { key: 'towel-one', label: 'One Towel Hire × 1', value: '£3' },
          { key: 'smoothie-knoll', label: 'Smoothie High Brown Knoll × 2', value: '£12' },
        ],
        pay: ADD_ONS_QUOTE.pay,
        agreed: { credits: 0 },
      },
    })
    expect(bookingAddOnsQuote.mock.calls).toEqual([['login', 'booking-1', { addOns: chosen, pay: asked }]])
    expect(bookingAddOnsQuoteInputSchema.safeParse(bookingAddOnsQuote.mock.calls[0]?.[2]).success).toBe(true)
  })

  it('the press: the same choice, the add-on credits the quote on screen said, and the figures shown, under its key', async () => {
    const bookingAddOns = vi.fn<AccountWrites['bookingAddOns']>(async () => ({ kind: 'done', answer: CHANGE_HELD }))
    const calls = addOnsCallsOf({ ...NO_WRITES, bookingAddOnsQuote: async () => ({ kind: 'done', answer: ADD_ONS_QUOTE_CREDIT }), bookingAddOns }, view, chosen)
    const quote = await calls.quote('login', ASK)
    if (quote.kind !== 'done') throw new Error('the quote answers')
    const sent = changePaySentOf(quote.answer.pay, 'saved_card')
    expect(await calls.pay('login', 'press-key-0000000001', sent, quote.answer.agreed)).toEqual({ kind: 'done', answer: CHANGE_HELD })
    expect(bookingAddOns.mock.calls).toEqual([['login', 'press-key-0000000001', 'booking-1', { addOns: chosen, credits: 1, pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '10.00', toPay: '10.00' } } }]])
    expect(bookingAddOnsInputSchema.safeParse(bookingAddOns.mock.calls[0]?.[3]).success).toBe(true)
  })

  it('a refusal, no answer and a login it won’t take come as they are; how the payment ended is the one route every change shares', async () => {
    const bookingPaymentFinish = vi.fn<AccountWrites['bookingPaymentFinish']>(async () => ({ kind: 'done', answer: CHANGE_PAID }))
    for (const answer of [ADD_ONS_TOO_LATE, { kind: 'no_answer' }, { kind: 'signed_out' }] as const) {
      expect(await addOnsCallsOf({ ...NO_WRITES, bookingAddOnsQuote: async () => answer }, view, chosen).quote('login', ASK)).toEqual(answer)
    }
    expect(await addOnsCallsOf({ ...NO_WRITES, bookingPaymentFinish }, view, chosen).finish('login', 'pending-1')).toEqual({ kind: 'done', answer: CHANGE_PAID })
    expect(bookingPaymentFinish.mock.calls).toEqual([['login', 'pending-1']])
  })
})

describe('Move: choosing a new time (1174:15819)', () => {
  it('names the booking as Figma’s card does, with what moves with it; knows the session it is on and opens on its day', () => {
    expect(moveOf(UPCOMING_BOOKING)).toEqual({
      bookingId: 'booking-1',
      session: { service: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', when: '08:00 - Thursday 12 November', detail: '60 min - Public - Off-Peak' },
      band: 'Off-Peak',
      sessionId: 'public-2026-11-12-08:00',
      day: '2026-11-12',
      people: 2,
      notice: 'Contrast Therapy - 08:00 - Thursday 12 November - 2 people. Choose a new public session. Your guests and add-ons move with it.',
      guests: [{ firstName: 'Jim', email: 'jim@gmail.com' }],
    })
    // The day is London's, whatever the moment's own is.
    expect(moveOf({ ...UPCOMING_BOOKING, startsAt: '2026-07-04T23:15:00Z' })?.day).toBe('2026-07-05')
  })

  it('says only what does move with it (not drawn): guests, add-ons, or neither', () => {
    const last = (booking: Parameters<typeof moveOf>[0]) => moveOf(booking)?.notice.split('Choose a new public session.')[1]
    expect(last({ ...UPCOMING_BOOKING, addons: [] })).toBe(' Your guests move with it.')
    expect(last({ ...UPCOMING_BOOKING, people: 1 })).toBe(' Your add-ons move with it.')
    expect(last({ ...UPCOMING_BOOKING, people: 1, addons: [] })).toBe('')
    expect(moveOf({ ...UPCOMING_BOOKING, people: 1, addons: [] })?.notice).toContain(' - 1 person. ')
  })

  it('offered while the Worker says so and the press is built: never inside 24 hours, a private session, checked in, cancelled, past, waiting for its payment or with one open', () => {
    const hire = { ...UPCOMING_BOOKING, type: 'private' as const, offers: { ...UPCOMING_BOOKING.offers, move: false } }
    for (const booking of [INSIDE_24_HOURS_BOOKING, hire, CHECKED_IN_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING, PAYMENT_NEEDED_BOOKING, PAYMENT_OPEN_BOOKING]) expect(moveOf(booking)).toBeNull()
    expect(moveOf(UPCOMING_BOOKING, OFF)).toBeNull()
  })
})

describe('Move: the popup (1135:10620)', () => {
  const view = moveOf(UPCOMING_BOOKING)!
  const peak = samplePublic('2026-11-14', '10:30', { band: 'Peak', price: '20.00' })
  const rowsOf = (...asked: Parameters<typeof moveRows>) => moveRows(...asked).map((row) => [row.label, row.value])

  it('Figma’s summary, note and button, word for word but for the site’s times (WQ69) and money (WQ123)', () => {
    expect(rowsOf(view, peak, MOVE_QUOTE)).toEqual([
      ['From', '08:00 - Thursday 12 November - Off-Peak'],
      ['To', '10:30 - Saturday 14 November - Peak'],
      ['People', '2'],
      ['Price difference', '£5 to pay'],
    ])
    expect(moveNote(MOVE_QUOTE, ['Jim'])).toBe('Your session credit still covers your place. We’ll email Jim the new time. If a new time is cheaper, the difference goes to your store credit.')
    expect(moveButtonWords(MOVE_QUOTE)).toBe('Confirm and pay £5')
    expect(movedToast(MOVE_QUOTE.to.startsAt)).toBe('Booking moved to Saturday 14 November, 10:30')
  })

  it('until the Worker has answered, the session chosen and no figure; then the session as the Worker has it', () => {
    expect(rowsOf(view, peak, null)).toEqual([
      ['From', '08:00 - Thursday 12 November - Off-Peak'],
      ['To', '10:30 - Saturday 14 November - Peak'],
      ['People', '2'],
      ['Price difference', null],
    ])
    expect(moveButtonWords(null)).toBe('Confirm')
    expect(rowsOf(view, peak, { ...MOVE_QUOTE, to: { ...MOVE_QUOTE.to, band: 'Core' } })[1]).toEqual(['To', '10:30 - Saturday 14 November - Core'])
  })

  it('the same price and cheaper (G10, not drawn): nothing to pay, so it confirms; what a cheaper one gives back', () => {
    expect(rowsOf(view, peak, MOVE_QUOTE_SAME).slice(-1)).toEqual([['Price difference', 'None']])
    expect(rowsOf(view, peak, MOVE_QUOTE_CHEAPER).slice(-1)).toEqual([['Price difference', '£5 to your store credit']])
    expect([moveButtonWords(MOVE_QUOTE_SAME), moveButtonWords(MOVE_QUOTE_CHEAPER)]).toEqual(['Confirm', 'Confirm'])
    // Figma's sentence about a cheaper time says nothing once this one is: the cancel's, of what store credit can do.
    expect(moveNote(MOVE_QUOTE_CHEAPER, ['Jim'])).toBe('Your session credit still covers your place. We’ll email Jim the new time. Store credit never expires and can be used on anything at checkout.')
  })

  it('until a session is chosen it is the one the booking is on', () => {
    expect(moveFrom(view)).toEqual({ id: 'public-2026-11-12-08:00', service: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', band: 'Off-Peak' })
    expect(rowsOf(view, moveFrom(view), null)[1]).toEqual(['To', '08:00 - Thursday 12 November - Off-Peak'])
  })

  it('the refusals that ask for the figures again are the Worker’s own for a move, each saying something has changed', () => {
    expect([...MOVE_FIGURES_CHANGED].sort()).toEqual(['amount_changed', 'credit_changed', 'refund_changed'])
    for (const reason of MOVE_FIGURES_CHANGED) expect(MOVE_REFUSAL_WORDS[reason]).toMatch(/ has changed since you opened this\. Please check /)
    const others = Object.entries(MOVE_REFUSAL_WORDS).filter(([reason]) => !MOVE_FIGURES_CHANGED.has(reason))
    expect(others.filter(([, words]) => words.includes('has changed since'))).toEqual([])
  })

  it('whom the move is sent to: guests by first name, nobody, no word of it; a place on no credit, none of that either', () => {
    const sentence = 'If a new time is cheaper, the difference goes to your store credit.'
    expect(moveNote({ ...MOVE_QUOTE, credit: null }, ['Jim', 'Ann'])).toBe(`We’ll email Jim and Ann the new time. ${sentence}`)
    expect(moveNote({ ...MOVE_QUOTE, credit: null }, [])).toBe(sentence)
  })

  it.each<[BookingMoveCredit['kind'], BookingMoveCredit['outcome'], string]>([
    ['session', 'kept', 'Your session credit still covers your place.'],
    ['pass', 'kept', 'Your session pass still covers your place.'],
    ['session', 'current_membership', 'A session credit from your current membership covers your place.'],
    ['session', 'given_back', 'Your session credit can’t be used for this session, so it goes back to you and you pay for your place instead.'],
    ['pass', 'given_back', 'Your session pass can’t be used for this session, so the session goes back on your pass and you pay for your place instead.'],
    ['session', 'lost', 'Your session credit has expired, so it can’t be used for this session or given back. You pay for your place instead.'],
    ['pass', 'lost', 'Your session pass has expired, so it can’t be used for this session or given back. You pay for your place instead.'],
  ])('what becomes of their credit (Q34, Q54; only the first is drawn): %s %s', (kind, outcome, words) => {
    expect(moveNote({ ...MOVE_QUOTE, credit: { kind, outcome } }, [])).toBe(`${words} If a new time is cheaper, the difference goes to your store credit.`)
  })

  it('another kind of session (not drawn) is named on both lines; one with no band has none', () => {
    const plunge = samplePublic('2026-11-14', '10:30', { service: 'Cold Plunge', band: 'Peak' })
    expect(rowsOf(view, plunge, null).slice(0, 2)).toEqual([
      ['From', '08:00 - Thursday 12 November - Contrast Therapy - Off-Peak'],
      ['To', '10:30 - Saturday 14 November - Cold Plunge - Peak'],
    ])
    expect(rowsOf({ ...view, band: null }, peak, { ...MOVE_QUOTE, to: { ...MOVE_QUOTE.to, band: null } }).slice(0, 2)).toEqual([
      ['From', '08:00 - Thursday 12 November'],
      ['To', '10:30 - Saturday 14 November'],
    ])
  })
})

describe('Move: asking, pressing and paying (WQ240)', () => {
  const view = moveOf(UPCOMING_BOOKING)!
  /** A session as the database writes one (the samples' are named by their day and time). */
  const SESSION = '00000000-0000-4000-8000-0000000000a1'
  const linesOf = async (answer: BookingMoveQuote) => {
    const quote = await moveCallsOf({ ...NO_WRITES, bookingMoveQuote: async () => ({ kind: 'done', answer }) }, view, SESSION).quote('login', ASK)
    if (quote.kind !== 'done') throw new Error('the quote answers')
    return quote.answer.lines.map((line) => [line.label, line.value])
  }

  it('the quote: the session chosen and the ways to pay, to its booking; the pay step’s lines are the new time and the difference', async () => {
    const bookingMoveQuote = vi.fn<AccountWrites['bookingMoveQuote']>(async () => ({ kind: 'done', answer: MOVE_QUOTE }))
    const asked = { storeCredit: '5.00', giftCard: 'SEEDCARD' }
    expect(await moveCallsOf({ ...NO_WRITES, bookingMoveQuote }, view, SESSION).quote('login', asked)).toEqual({
      kind: 'done',
      answer: {
        lines: [
          { key: 'session', label: 'Contrast Therapy', value: '10:30 - Saturday 14 November' },
          { key: 'difference', label: 'Price difference', value: '£5' },
        ],
        pay: MOVE_QUOTE.pay,
        agreed: { storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'kept' } },
      },
    })
    expect(bookingMoveQuote.mock.calls).toEqual([['login', 'booking-1', { session: SESSION, pay: asked }]])
    expect(bookingMoveQuoteInputSchema.safeParse(bookingMoveQuote.mock.calls[0]?.[2]).success).toBe(true)
  })

  it('what the press sends back is always on screen: a credit that no longer covers the place is a line of its own; a price that has changed by then says so', async () => {
    expect(await linesOf(MOVE_QUOTE_CREDIT_BACK)).toEqual([
      ['Contrast Therapy', '10:30 - Saturday 14 November'],
      ['Session credit', 'Returned'],
      ['Price difference', '£25'],
    ])
    expect((await linesOf({ ...MOVE_QUOTE_CREDIT_BACK, credit: { kind: 'session', outcome: 'lost' } }))[1]).toEqual(['Session credit', 'Not returned'])
    expect(await linesOf({ ...MOVE_QUOTE, credit: { kind: 'session', outcome: 'current_membership' } })).toHaveLength(2)
    expect((await linesOf(MOVE_QUOTE_CHEAPER)).at(-1)).toEqual(['Price difference', '£5 to your store credit'])
    expect((await linesOf(MOVE_QUOTE_SAME)).at(-1)).toEqual(['Price difference', 'None'])
  })

  it('the press: the same session, what the quote said of store credit and their credit, and the figures shown, under its key', async () => {
    const bookingMove = vi.fn<AccountWrites['bookingMove']>(async () => ({ kind: 'done', answer: CHANGE_HELD }))
    const calls = moveCallsOf({ ...NO_WRITES, bookingMoveQuote: async () => ({ kind: 'done', answer: MOVE_QUOTE_CREDIT_BACK }), bookingMove }, view, SESSION)
    const quote = await calls.quote('login', ASK)
    if (quote.kind !== 'done') throw new Error('the quote answers')
    const sent = changePaySentOf(quote.answer.pay, 'saved_card')
    expect(await calls.pay('login', 'press-key-0000000001', sent, quote.answer.agreed)).toEqual({ kind: 'done', answer: CHANGE_HELD })
    expect(bookingMove.mock.calls).toEqual([
      [
        'login',
        'press-key-0000000001',
        'booking-1',
        { session: SESSION, storeCreditBack: '0.00', credit: { kind: 'session', outcome: 'given_back' }, pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '25.00', toPay: '25.00' } } },
      ],
    ])
    expect(bookingMoveInputSchema.safeParse(bookingMove.mock.calls[0]?.[3]).success).toBe(true)
  })

  it('a cheaper one’s press sends the store credit they were shown it gives back', async () => {
    const bookingMove = vi.fn<AccountWrites['bookingMove']>(async () => ({ kind: 'done', answer: CHANGE_MADE }))
    const calls = moveCallsOf({ ...NO_WRITES, bookingMoveQuote: async () => ({ kind: 'done', answer: MOVE_QUOTE_CHEAPER }), bookingMove }, view, SESSION)
    const quote = await calls.quote('login', ASK)
    if (quote.kind !== 'done') throw new Error('the quote answers')
    await calls.pay('login', 'press-key-0000000002', changePaySentOf(quote.answer.pay, 'saved_card'), quote.answer.agreed)
    expect(bookingMove.mock.calls[0]?.[3]).toEqual({
      session: SESSION,
      storeCreditBack: '5.00',
      credit: { kind: 'session', outcome: 'kept' },
      pay: { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } },
    })
  })

  it('a refusal, no answer and a login it won’t take come as they are; how the payment ended is the one route every change shares', async () => {
    const bookingPaymentFinish = vi.fn<AccountWrites['bookingPaymentFinish']>(async () => ({ kind: 'done', answer: CHANGE_PAID }))
    for (const answer of [MOVE_ONE_PER_DAY, { kind: 'no_answer' }, { kind: 'signed_out' }] as const) {
      expect(await moveCallsOf({ ...NO_WRITES, bookingMoveQuote: async () => answer }, view, SESSION).quote('login', ASK)).toEqual(answer)
    }
    expect(await moveCallsOf({ ...NO_WRITES, bookingPaymentFinish }, view, SESSION).finish('login', 'pending-1')).toEqual({ kind: 'done', answer: CHANGE_PAID })
  })
})

describe('Add Guest (WQ195, not drawn)', () => {
  const ANN: GuestFields = { firstName: ' Ann ', lastName: 'Test', email: ' ann@gmail.com ', over18: true }
  const view = addGuestOf(UPCOMING_BOOKING)!

  it('offered while the Worker says so and the press is built, by its own offer and not the add-ons’', () => {
    expect(view).toEqual({ bookingId: 'booking-1', session: { service: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', when: '08:00 - Thursday 12 November', detail: '60 min - Public - Off-Peak' } })
    expect(addGuestOf(INSIDE_24_HOURS_BOOKING)).not.toBeNull()
    // Full (six people): add-ons still, a guest no more.
    const full = { ...UPCOMING_BOOKING, offers: { ...UPCOMING_BOOKING.offers, addGuest: false } }
    expect([addGuestOf(full), addOnsOf(full) === null]).toEqual([null, false])
    for (const booking of [CHECKED_IN_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING, PAYMENT_NEEDED_BOOKING, PAYMENT_OPEN_BOOKING]) expect(addGuestOf(booking)).toBeNull()
    expect(addGuestOf(UPCOMING_BOOKING, OFF)).toBeNull()
  })

  it('the session’s line over the form; what the place costs, the Worker’s figure', () => {
    expect(guestSessionLine(view)).toEqual({ key: 'session', label: 'Contrast Therapy', value: '08:00 - Thursday 12 November' })
    expect([guestPriceLine(GUEST_QUOTE), guestPriceLine(GUEST_QUOTE_NOTHING), guestPriceLine(null)].map((line) => [line.label, line.value])).toEqual([
      ['1 guest', '£15'],
      ['1 guest', '£0'],
      // Until the Worker has answered, no figure.
      ['1 guest', null],
    ])
  })

  it('every field is asked for before the payment, in the checkout’s words, the first first', () => {
    expect(guestProblems(NO_GUEST)).toEqual([
      { field: 'firstName', message: 'Enter a first name.' },
      { field: 'lastName', message: 'Enter a last name.' },
      { field: 'email', message: 'Enter an email address.' },
      { field: 'over18', message: 'Please confirm everyone else is 18 or over.' },
    ])
    expect(guestProblems({ ...ANN, firstName: '  ' })).toEqual([{ field: 'firstName', message: 'Enter a first name.' }])
    for (const email of ['ann', 'ann@gmail', 'ann @gmail.com', '@gmail.com']) expect(guestProblems({ ...ANN, email })).toEqual([{ field: 'email', message: 'Enter a valid email address.' }])
    expect(guestProblems({ ...ANN, over18: false })).toEqual([{ field: 'over18', message: 'Please confirm everyone else is 18 or over.' }])
    expect(guestProblems(ANN)).toEqual([])
    // As the Worker says them, should it have to.
    expect([FIELD_WORDS.not_confirmed, guestProblems({ ...ANN, email: 'ann' })[0]?.message]).toEqual(['Please confirm everyone else is 18 or over.', 'Enter a valid email address.'])
  })

  it('sent as the checkout sends a guest: one name, trimmed, no longer than the contract takes', () => {
    expect(guestSent(ANN)).toEqual({ name: 'Ann Test', email: 'ann@gmail.com', over18: true })
    const long = guestSent({ ...ANN, firstName: 'A'.repeat(150), lastName: 'B'.repeat(150) })
    expect(long.name).toHaveLength(200)
    expect(guestSent({ ...ANN, over18: false }).over18).toBe(false)
  })

  it('the quote and the press: to its booking, with the guest as typed and the figures shown', async () => {
    const bookingGuestQuote = vi.fn<AccountWrites['bookingGuestQuote']>(async () => ({ kind: 'done', answer: GUEST_QUOTE }))
    const bookingGuest = vi.fn<AccountWrites['bookingGuest']>(async () => ({ kind: 'done', answer: CHANGE_MADE }))
    const calls = guestCallsOf({ ...NO_WRITES, bookingGuestQuote, bookingGuest }, view, ANN)
    const quote = await calls.quote('login', ASK)
    expect(quote).toEqual({
      kind: 'done',
      answer: {
        lines: [
          { key: 'session', label: 'Contrast Therapy', value: '08:00 - Thursday 12 November' },
          { key: 'guest', label: 'Ann Test', value: '£15' },
        ],
        pay: GUEST_QUOTE.pay,
        agreed: null,
      },
    })
    if (quote.kind !== 'done') throw new Error('the quote answers')
    const sent = changePaySentOf(quote.answer.pay, 'card')
    expect(await calls.pay('login', 'press-key-0000000001', sent, quote.answer.agreed)).toEqual({ kind: 'done', answer: CHANGE_MADE })
    expect(bookingGuestQuote.mock.calls).toEqual([['login', 'booking-1', { pay: ASK }]])
    expect(bookingGuest.mock.calls).toEqual([['login', 'press-key-0000000001', 'booking-1', { name: 'Ann Test', email: 'ann@gmail.com', over18: true, pay: sent }]])
    expect(bookingGuestQuoteInputSchema.safeParse(bookingGuestQuote.mock.calls[0]?.[2]).success).toBe(true)
    expect(bookingGuestInputSchema.safeParse(bookingGuest.mock.calls[0]?.[3]).success).toBe(true)
    // A refusal as it came.
    expect(await guestCallsOf({ ...NO_WRITES, bookingGuestQuote: async () => SESSION_FULL }, view, ANN).quote('login', ASK)).toEqual(SESSION_FULL)
  })
})
