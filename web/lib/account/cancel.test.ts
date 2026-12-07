import { describe, expect, it } from 'vitest'

import { FREE_EVENT, PAST_BOOKING, PAST_EVENT, UPCOMING_BOOKING, UPCOMING_EVENT } from '@/components/account/sample-bookings'
import {
  BOOKING_CANCELLED,
  BOOKING_CHECKED_IN,
  BOOKING_INSIDE_24_HOURS,
  BOOKING_PAYMENT_OPEN,
  BOOKING_QUOTE,
  BOOKING_QUOTE_CREDIT_LOST,
  EVENT_AFTER_CUTOFF,
  EVENT_CANCELLED,
  EVENT_QUOTE,
  NO_WRITES,
} from '@/components/account/sample-writes'
import { customerBookingCancelOutputSchema, customerBookingCancelQuoteSchema, customerEventCancelOutputSchema, customerEventCancelQuoteSchema } from '@/contracts/customer-cancels'

import {
  bookingCancelOf,
  bookingDoneView,
  bookingNoteOf,
  bookingQuoteView,
  cancelCallsOf,
  cancelledToast,
  cancelNote,
  cancelRows,
  eventCancelOf,
  eventDoneView,
  eventNoteOf,
  eventQuoteView,
  FIGURES_CHANGED,
  toldOf,
} from './cancel'
import type { AccountPresses } from './presses'
import type { AccountWrite, AccountWrites } from './writes'

// W92f: what the account's booking and event booking pages say about cancelling online, from the Worker's reads and
// its cancel's quote and answer (W33's routes): the Cancel button and the note under the card's buttons, the popup's
// question, summary and note, its refusals, and the toast. Figma's words (1135:10658, 1060:7473, 1061:7499, 1180:24472)
// word for word, money as WQ123 writes it ("£18" where Figma types "£18.00").

const OFF: AccountPresses = { cancel: false, move: false, payBooking: false }

describe('the Cancel press and its note (the detail cards, 1060:7473 and 1061:7499)', () => {
  it('a session booking: Figma’s button; the popup’s title, question and button; the guests the cancel tells', () => {
    expect(bookingCancelOf(UPCOMING_BOOKING)).toEqual({
      kind: 'booking',
      id: 'booking-1',
      button: 'Cancel Booking',
      title: 'Cancel booking',
      confirm: 'Cancel booking',
      question: 'Cancel Contrast Therapy at 08:00 on Thursday 12 November for 2 people?',
      guests: [{ firstName: 'Jim', email: 'jim@gmail.com' }],
    })
    expect(bookingNoteOf(UPCOMING_BOOKING)).toBe('You can cancel until 08:00 on Wednesday 11 November, 24 hours before your session.')
  })

  it('an event booking (G9: the session popup’s layout, the event’s words; WQ196 the whole booking)', () => {
    expect(eventCancelOf(UPCOMING_EVENT)).toEqual({
      kind: 'event',
      id: 'event-booking-1',
      button: 'Cancel event booking',
      title: 'Cancel event booking',
      confirm: 'Cancel event booking',
      question: 'Cancel Aufguss Session with Henry at 16:00 on Sunday 27 December for 2 people?',
      guests: [{ firstName: 'Jim', email: 'jim@gmail.com' }],
    })
    // Figma's note, word for word but for the money (WQ123).
    expect(eventNoteOf(UPCOMING_EVENT)).toBe('You can cancel until 16:00 on Friday 25 December, 48 hours before the event. £45 will be added to your store credit.')
    // An event with no date: no "at".
    expect(eventCancelOf({ ...FREE_EVENT, startsAt: null, endsAt: null })?.question).toBe('Cancel Open Morning for 1 person?')
  })

  it('an event’s note: no cut-off of its own (its start, Q43) or part of an hour says when alone; nothing to give back, no second sentence', () => {
    expect(eventNoteOf(FREE_EVENT)).toBe('You can cancel until 09:00 on Saturday 9 January.')
    expect(eventNoteOf({ ...UPCOMING_EVENT, cancelUntil: '2026-12-27T15:00:00+00:00' })).toBe('You can cancel until 15:00 on Sunday 27 December, 1 hour before the event. £45 will be added to your store credit.')
    expect(eventNoteOf({ ...UPCOMING_EVENT, cancelUntil: '2026-12-27T14:30:00+00:00', cancelStoreCredit: '4.50' })).toBe('You can cancel until 14:30 on Sunday 27 December. £4.50 will be added to your store credit.')
    expect(eventNoteOf({ ...UPCOMING_EVENT, cancelStoreCredit: '0.00' })).toBe('You can cancel until 16:00 on Friday 25 December, 48 hours before the event.')
  })

  it('offered only while the Worker says the page may and the press is built (WQ198)', () => {
    expect([bookingCancelOf(PAST_BOOKING), bookingNoteOf(PAST_BOOKING), eventCancelOf(PAST_EVENT), eventNoteOf(PAST_EVENT)]).toEqual([null, null, null, null])
    expect([bookingCancelOf(UPCOMING_BOOKING, OFF), bookingNoteOf(UPCOMING_BOOKING, OFF), eventCancelOf(UPCOMING_EVENT, OFF), eventNoteOf(UPCOMING_EVENT, OFF)]).toEqual([null, null, null, null])
    expect(bookingCancelOf({ ...UPCOMING_BOOKING, offers: { ...UPCOMING_BOOKING.offers, cancel: false } })).toBeNull()
  })

  it('the guests told: each guest’s place with an address, never the booker’s own place, nor a guest at the booker’s address', () => {
    const places: (typeof UPCOMING_BOOKING)['places'] = [
      ...UPCOMING_BOOKING.places,
      { holder: false, name: 'Ann Test', email: ' BOB@gmail.com ', price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-9', resendWaiver: false },
      { holder: false, name: 'Sam', email: null, price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-10', resendWaiver: false },
      { holder: false, name: 'Kim Test', email: 'kim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-11', resendWaiver: false },
    ]
    const guests = bookingCancelOf({ ...UPCOMING_BOOKING, places })?.guests ?? []
    expect(guests.map((guest) => guest.firstName)).toEqual(['Jim', 'Ann', 'Kim'])
    // As the Worker compares them (server/rules/email/cancel-emails.ts): trimmed, in any case.
    expect(toldOf(guests, 'Bob@Gmail.com')).toEqual(['Jim', 'Kim'])
    expect(toldOf(guests, null)).toEqual(['Jim', 'Ann', 'Kim'])
  })
})

describe('the popup (Cancel booking 1135:10658)', () => {
  it('Figma’s summary and note, word for word but for the money', () => {
    const quote = bookingQuoteView(BOOKING_QUOTE)
    expect(quote.blocked).toBeNull()
    expect(cancelRows(quote).map(({ label, value }) => [label, value])).toEqual([
      ['Added to your store credit', '£18'],
      ['Session credit', 'Returned'],
    ])
    expect(cancelNote(quote, ['Jim'])).toBe('Store credit never expires and can be used on anything at checkout. We’ll let Jim know the booking is cancelled.')
  })

  it('not drawn: a credit that comes back but can’t be used again says so, and why', () => {
    const month = bookingQuoteView(BOOKING_QUOTE_CREDIT_LOST)
    expect(cancelRows(month).map(({ value }) => value)).toEqual(['£18', 'Not returned'])
    expect(cancelNote(month, [])).toBe('Store credit never expires and can be used on anything at checkout. The month your session credit came from has ended, so it can’t be used again.')
    const pass = bookingQuoteView({ ...BOOKING_QUOTE_CREDIT_LOST, storeCredit: 0, creditReturned: 'session_pass_credit' })
    expect(cancelRows(pass).map(({ label, value }) => [label, value])).toEqual([['Session credit', 'Not returned']])
    expect(cancelNote(pass, ['Jim'])).toBe('The pass your session came from has expired, so the session can’t be used again. We’ll let Jim know the booking is cancelled.')
  })

  it('nothing comes back: no summary; the note only says who is told, or nothing', () => {
    const free = eventQuoteView({ ...EVENT_QUOTE, storeCredit: 0 })
    expect(cancelRows(free)).toEqual([])
    expect(cancelNote(free, [])).toBeNull()
    expect(cancelNote(free, ['Jim', 'Ann'])).toBe('We’ll let Jim and Ann know the booking is cancelled.')
    expect(cancelNote(free, ['Jim', 'Ann', 'Kim'])).toBe('We’ll let Jim, Ann and Kim know the booking is cancelled.')
    // An event's store credit; its credit is always none (WQ197: no credit pays for an event).
    expect(cancelRows(eventQuoteView(EVENT_QUOTE)).map(({ label, value }) => [label, value])).toEqual([['Added to your store credit', '£45']])
    expect(cancelRows(bookingQuoteView({ ...BOOKING_QUOTE, storeCredit: 1308.5, creditReturned: null })).map(({ value }) => value)).toEqual(['£1,308.50'])
  })

  it('the brief’s refusals, in the Worker’s words: inside 24 hours, a payment open, checked in, the cut-off passed', () => {
    expect([BOOKING_INSIDE_24_HOURS, BOOKING_PAYMENT_OPEN, BOOKING_CHECKED_IN].map((quote) => bookingQuoteView(quote).blocked)).toEqual([
      'Bookings can be cancelled online up to 24 hours before they start. This one starts in less than 24 hours, or has already started, so it can’t be cancelled online.',
      'A payment for this booking is still going through, so it can’t be cancelled just now. Please try again in a few minutes, or get in touch.',
      'This booking has already been checked in, so it can’t be cancelled online. Please get in touch if you need help.',
    ])
    expect(eventQuoteView(EVENT_AFTER_CUTOFF).blocked).toBe('The date for cancelling this event online has passed. Please get in touch if you need help.')
    // One that can't be cancelled and gives no words: the Worker's fallback.
    expect(bookingQuoteView({ ...BOOKING_INSIDE_24_HOURS, blocked: null }).blocked).toBe('We couldn’t cancel this online. Please get in touch and we’ll help.')
    // Q18: the two reasons the amount changed since the quote; the popup asks again.
    expect([...FIGURES_CHANGED].sort()).toEqual(['figures_changed', 'refund_changed'])
  })

  it('the calls: each kind’s quote and cancel, the Worker’s answer read for the popup, anything else as it came', async () => {
    const asked: unknown[][] = []
    const done = <Answer>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })
    const writes: AccountWrites = {
      ...NO_WRITES,
      bookingCancelQuote: async (...args) => {
        asked.push(['bookingCancelQuote', ...args])
        return done(BOOKING_QUOTE)
      },
      bookingCancel: async (...args) => {
        asked.push(['bookingCancel', ...args])
        return done(BOOKING_CANCELLED)
      },
      eventCancelQuote: async (...args) => {
        asked.push(['eventCancelQuote', ...args])
        return { kind: 'refused', message: 'No.', reason: 'after_cutoff', field: null }
      },
      eventCancel: async (...args) => {
        asked.push(['eventCancel', ...args])
        return done(EVENT_CANCELLED)
      },
    }
    const booking = cancelCallsOf(writes, { kind: 'booking', id: 'booking-1' })
    const event = cancelCallsOf(writes, { kind: 'event', id: 'event-booking-1' })
    expect(await booking.quote('login')).toEqual({ kind: 'done', answer: { blocked: null, storeCredit: 18, credit: { source: 'membership_credit', usable: true } } })
    expect(await booking.cancel('login', 'key-1', 18)).toEqual({ kind: 'done', answer: { storeCredit: 18, creditBack: true } })
    expect(await event.quote('login')).toEqual({ kind: 'refused', message: 'No.', reason: 'after_cutoff', field: null })
    expect(await event.cancel('login', 'key-2', 45)).toEqual({ kind: 'done', answer: { storeCredit: 45, creditBack: false } })
    expect(asked).toEqual([
      ['bookingCancelQuote', 'login', 'booking-1'],
      ['bookingCancel', 'login', 'key-1', 'booking-1', 18],
      ['eventCancelQuote', 'login', 'event-booking-1'],
      ['eventCancel', 'login', 'key-2', 'event-booking-1', 45],
    ])
  })

  it('the samples are answers the Worker could give, each through its own contract', () => {
    for (const quote of [BOOKING_QUOTE, BOOKING_QUOTE_CREDIT_LOST, BOOKING_INSIDE_24_HOURS, BOOKING_PAYMENT_OPEN, BOOKING_CHECKED_IN]) {
      expect(customerBookingCancelQuoteSchema.safeParse(quote).success, JSON.stringify(quote.blocked)).toBe(true)
    }
    for (const quote of [EVENT_QUOTE, EVENT_AFTER_CUTOFF]) expect(customerEventCancelQuoteSchema.safeParse(quote).success).toBe(true)
    expect(customerBookingCancelOutputSchema.safeParse(BOOKING_CANCELLED).success).toBe(true)
    expect(customerEventCancelOutputSchema.safeParse(EVENT_CANCELLED).success).toBe(true)
  })
})

describe('the toast once it is cancelled', () => {
  it('drawn (1180:24472, Figma’s sample booking, its credit back too): the store credit alone', () => {
    expect(cancelledToast('booking', bookingDoneView(BOOKING_CANCELLED))).toBe('Booking cancelled. £18 added to your store credit')
  })

  it('not drawn: the event’s; a credit back with no store credit; a credit that can’t be used again; nothing', () => {
    expect(cancelledToast('event', eventDoneView(EVENT_CANCELLED))).toBe('Event booking cancelled. £45 added to your store credit')
    expect(cancelledToast('booking', bookingDoneView({ ...BOOKING_CANCELLED, storeCreditRefunded: 0 }))).toBe('Booking cancelled. Your session credit is back')
    expect(cancelledToast('booking', bookingDoneView({ ...BOOKING_CANCELLED, storeCreditRefunded: 0, creditUsableAgain: false }))).toBe('Booking cancelled')
    expect(cancelledToast('event', eventDoneView({ ...EVENT_CANCELLED, storeCreditRefunded: 0 }))).toBe('Event booking cancelled')
    expect(cancelledToast('booking', bookingDoneView({ ...BOOKING_CANCELLED, storeCreditRefunded: 4.5, creditReturned: null, creditUsableAgain: false }))).toBe(
      'Booking cancelled. £4.50 added to your store credit'
    )
  })
})
