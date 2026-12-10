import { describe, expect, it, vi } from 'vitest'

import {
  ADD_ON_UNAVAILABLE,
  ADD_ONS_QUOTE,
  ADD_ONS_QUOTE_CREDIT,
  ADD_ONS_QUOTE_NOTHING,
  ADD_ONS_TOO_LATE,
  AFTER_ADD_ONS,
  AFTER_GUEST,
  CHANGE_AMOUNT_CHANGED,
  CHANGE_HELD,
  CHANGE_MADE,
  CHANGE_PAYMENT_OPEN,
  CHANGES_OFF,
  GUEST_QUOTE,
  GUEST_QUOTE_NOTHING,
  PAYMENT_OPEN_BOOKING,
  SESSION_FULL,
} from '@/components/account/sample-booking-changes'
import { CHECKED_IN_BOOKING, INSIDE_24_HOURS_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING, PAYMENT_NEEDED_BOOKING, UPCOMING_BOOKING } from '@/components/account/sample-bookings'
import { CHANGE_PAID } from '@/components/account/sample-change-pay'
import { NO_WRITES } from '@/components/account/sample-writes'
import { SAMPLE_ADD_ONS } from '@/components/modules/booking/sample-book'
import { bookingAddOnsInputSchema, bookingAddOnsQuoteInputSchema, bookingAddOnsQuoteSchema, bookingChangeOutputSchema, bookingGuestInputSchema, bookingGuestQuoteInputSchema, bookingGuestQuoteSchema } from '@/contracts/booking-changes'
import { customerBookingDetailSchema } from '@/contracts/customer-account'
import { BOOKING_PAYMENT_WORDS } from '@/server/rules/customer/booking-payment-words'
import { ADD_ONS_REFUSAL_WORDS, GUEST_REFUSAL_WORDS } from '@/server/rules/customer/change-words'
import { FIELD_WORDS } from '@/server/rules/orders/checkout-words'

import { addGuestOf, addOnLines, addOnsCallsOf, addOnsOf, chosenAddOns, guestCallsOf, guestPriceLine, guestProblems, guestSent, guestSessionLine, MOST_OF_ONE_ADD_ON, NO_GUEST, type GuestFields } from './booking-changes'
import { changePaySentOf } from './change-pay'
import type { AccountPresses } from './presses'
import type { AccountWrites } from './writes'

// W92lmn: what the booking page's own changes say and send, from the Worker's reads, quotes and presses: Add add-ons
// (W92l: the panel 1399:34495, the pay popup 1399:34508) and Add Guest (WQ195, WQ245: not drawn). Money as WQ123 writes
// it ("£3" where Figma types "£3.00"), and every figure the Worker's.

const OFF: AccountPresses = { cancel: true, move: false, payBooking: false, addOns: false, addGuest: false }
const ASK = { storeCredit: null, giftCard: null }

describe('the samples', () => {
  it('each is what the contracts have, so the stories show nothing a Worker couldn’t answer', () => {
    for (const quote of [ADD_ONS_QUOTE, ADD_ONS_QUOTE_CREDIT, ADD_ONS_QUOTE_NOTHING]) expect(bookingAddOnsQuoteSchema.safeParse(quote).success).toBe(true)
    for (const quote of [GUEST_QUOTE, GUEST_QUOTE_NOTHING]) expect(bookingGuestQuoteSchema.safeParse(quote).success).toBe(true)
    for (const answer of [CHANGE_MADE, CHANGE_HELD]) expect(bookingChangeOutputSchema.safeParse(answer).success).toBe(true)
    for (const booking of [AFTER_ADD_ONS, AFTER_GUEST, PAYMENT_OPEN_BOOKING]) expect(customerBookingDetailSchema.safeParse(booking).success).toBe(true)
  })

  it('the refusals are in the Worker’s own words, each under the reason it gives them for', () => {
    for (const one of [ADD_ONS_TOO_LATE, ADD_ON_UNAVAILABLE, CHANGE_AMOUNT_CHANGED, CHANGE_PAYMENT_OPEN]) expect(one.message).toBe(ADD_ONS_REFUSAL_WORDS[one.reason])
    for (const one of [SESSION_FULL, CHANGE_AMOUNT_CHANGED]) expect(one.message).toBe(GUEST_REFUSAL_WORDS[one.reason])
    expect(CHANGES_OFF.message).toBe(BOOKING_PAYMENT_WORDS.switchedOff)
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
