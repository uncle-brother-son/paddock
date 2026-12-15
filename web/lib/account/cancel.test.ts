import { describe, expect, it } from 'vitest'

import {
  AFTER_CUTOFF_EVENT,
  CHECKED_IN_BOOKING,
  FREE_EVENT,
  INSIDE_24_HOURS_BOOKING,
  JUST_CANCELLED_BOOKING,
  JUST_CANCELLED_EVENT,
  PAST_BOOKING,
  PAST_EVENT,
  PAYMENT_NEEDED_BOOKING,
  UPCOMING_BOOKING,
  UPCOMING_EVENT,
} from '@/components/account/sample-bookings'
import { LAPSED_BOOKING, PAY_BY_PASSED_BOOKING, PAYMENT_OPEN_BOOKING, whilePaymentOpen } from '@/components/account/sample-booking-changes'
import {
  BOOKING_CANCELLED,
  BOOKING_CHECKED_IN,
  BOOKING_FIGURES_CHANGED,
  BOOKING_FIGURES_CHANGED_BLOCKED,
  BOOKING_INSIDE_24_HOURS,
  BOOKING_PAYMENT_OPEN,
  BOOKING_QUOTE,
  BOOKING_QUOTE_CREDIT_LOST,
  EVENT_AFTER_CUTOFF,
  EVENT_CANCELLED,
  EVENT_FIGURES_CHANGED,
  EVENT_QUOTE,
  FIGURES_CHANGED_REFUSAL,
  NO_WRITES,
} from '@/components/account/sample-writes'
import {
  customerBookingCancelOutputSchema,
  customerBookingCancelQuoteSchema,
  customerCancelRefusalDetailsSchema,
  customerEventCancelOutputSchema,
  customerEventCancelQuoteSchema,
} from '@/contracts/customer-cancels'

import {
  bookingCancelOf,
  bookingDoneView,
  bookingNoteOf,
  bookingQuoteView,
  cancelCallsOf,
  cancelledToast,
  cancelNote,
  cancelRows,
  changedQuoteOf,
  eventCancelOf,
  eventDoneView,
  eventNoteOf,
  eventQuoteView,
  FIGURES_CHANGED,
  toldOf,
  type NoteView,
} from './cancel'
import { ACCOUNT_PRESSES, type AccountPresses } from './presses'
import type { AccountWrite, AccountWrites } from './writes'

// W92f: what the account's booking and event booking pages say about cancelling online, from the Worker's reads and
// its cancel's quote and answer (W33's routes): the Cancel button and the note under the card's buttons, the popup's
// question, summary and note, its refusals, and the toast. Figma's words (1135:10658, 1060:7473, 1061:7499, 1180:24472)
// word for word, money as WQ123 writes it ("£18" where Figma types "£18.00").

const OFF: AccountPresses = { cancel: false, move: false, payBooking: false, addOns: false, addGuest: false }

/** A note's words as they read, its links' words among them. */
const said = (note: NoteView | null): string | null => (note === null ? null : note.map((part) => part.words).join(''))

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
    expect(bookingNoteOf(UPCOMING_BOOKING)).toEqual([{ words: 'You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session.', href: null }])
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
    expect(eventNoteOf(UPCOMING_EVENT)).toEqual([{ words: 'You can cancel until 16:00 on Friday 25 December, 48 hours before the event. £45 will be added to your store credit.', href: null }])
    // An event with no date: no "at".
    expect(eventCancelOf({ ...FREE_EVENT, startsAt: null, endsAt: null })?.question).toBe('Cancel Open Morning for 1 person?')
  })

  it('an event’s note: no cut-off of its own (its start, Q43) or part of an hour says when alone; nothing to give back, no second sentence', () => {
    expect(said(eventNoteOf(FREE_EVENT))).toBe('You can cancel until 09:00 on Saturday 9 January.')
    expect(said(eventNoteOf({ ...UPCOMING_EVENT, cancelUntil: '2026-12-27T15:00:00+00:00' }))).toBe('You can cancel until 15:00 on Sunday 27 December, 1 hour before the event. £45 will be added to your store credit.')
    expect(said(eventNoteOf({ ...UPCOMING_EVENT, cancelUntil: '2026-12-27T14:30:00+00:00', cancelStoreCredit: '4.50' }))).toBe('You can cancel until 14:30 on Sunday 27 December. £4.50 will be added to your store credit.')
    expect(said(eventNoteOf({ ...UPCOMING_EVENT, cancelStoreCredit: '0.00' }))).toBe('You can cancel until 16:00 on Friday 25 December, 48 hours before the event.')
  })

  it('offered only while the Worker says the page may and the press is built (WQ198)', () => {
    expect([bookingCancelOf(PAST_BOOKING), bookingNoteOf(PAST_BOOKING), eventCancelOf(PAST_EVENT), eventNoteOf(PAST_EVENT)]).toEqual([null, null, null, null])
    expect([bookingCancelOf(UPCOMING_BOOKING, OFF), bookingNoteOf(UPCOMING_BOOKING, OFF), eventCancelOf(UPCOMING_EVENT, OFF), eventNoteOf(UPCOMING_EVENT, OFF)]).toEqual([null, null, null, null])
    expect(bookingCancelOf({ ...UPCOMING_BOOKING, offers: { ...UPCOMING_BOOKING.offers, cancel: false } })).toBeNull()
  })

  it('W92fg2 (WQ218, not drawn): once the cut-off alone stops it, the note says it can no longer be cancelled online, “contact us” a link to the Contact page', () => {
    expect(bookingNoteOf(INSIDE_24_HOURS_BOOKING)).toEqual([
      { words: 'It’s less than 24 hours until your session, so it can no longer be cancelled online. Please ', href: null },
      { words: 'contact us', href: '/contact' },
      { words: ' if you need help.', href: null },
    ])
    expect(eventNoteOf(AFTER_CUTOFF_EVENT)).toEqual([
      { words: 'The cut-off for cancelling has passed, so this booking can no longer be cancelled online. Please ', href: null },
      { words: 'contact us', href: '/contact' },
      { words: ' if you need help.', href: null },
    ])
    expect(said(bookingNoteOf(INSIDE_24_HOURS_BOOKING))).toBe('It’s less than 24 hours until your session, so it can no longer be cancelled online. Please contact us if you need help.')
    expect(said(eventNoteOf(AFTER_CUTOFF_EVENT))).toBe('The cut-off for cancelling has passed, so this booking can no longer be cancelled online. Please contact us if you need help.')
    // Still no Cancel button: the note is all.
    expect([bookingCancelOf(INSIDE_24_HOURS_BOOKING), eventCancelOf(AFTER_CUTOFF_EVENT)]).toEqual([null, null])
    // The Worker gives no reason for anything else (checked in, cancelled, past, Payment needed …), so nothing is said.
    for (const booking of [CHECKED_IN_BOOKING, JUST_CANCELLED_BOOKING, PAST_BOOKING]) expect(bookingNoteOf(booking)).toBeNull()
    for (const booking of [JUST_CANCELLED_EVENT, PAST_EVENT]) expect(eventNoteOf(booking)).toBeNull()
    // Nor while the press isn't built (WQ198: no word of a cancel the page can't make).
    expect([bookingNoteOf(INSIDE_24_HOURS_BOOKING, OFF), eventNoteOf(AFTER_CUTOFF_EVENT, OFF)]).toEqual([null, null])
  })

  it('W92m (1060:7473): "move or cancel" while the page offers both; the cancel alone where a move isn’t (a private session), or isn’t built', () => {
    const cancelOnly = 'You can cancel until 08:00 on Wednesday 11 November, 24 hours before your session.'
    expect(said(bookingNoteOf({ ...UPCOMING_BOOKING, type: 'private', offers: { ...UPCOMING_BOOKING.offers, move: false } }))).toBe(cancelOnly)
    expect(said(bookingNoteOf(UPCOMING_BOOKING, { ...ACCOUNT_PRESSES, move: false }))).toBe(cancelOnly)
  })

  it('W92l (1060:7473): while the page offers add-ons, the note says until when, after the cancel’s sentence, or after WQ218’s once cancelling has closed', () => {
    const until = '06:00 on Thursday 12 November'
    expect(said(bookingNoteOf(UPCOMING_BOOKING, ACCOUNT_PRESSES, until))).toBe(
      'You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session. You can add add-ons until 06:00 on Thursday 12 November.'
    )
    const closed = bookingNoteOf(INSIDE_24_HOURS_BOOKING, ACCOUNT_PRESSES, until)
    expect(said(closed)).toBe('It’s less than 24 hours until your session, so it can no longer be cancelled online. Please contact us if you need help. You can add add-ons until 06:00 on Thursday 12 November.')
    expect(closed?.filter((part) => part.href !== null)).toEqual([{ words: 'contact us', href: '/contact' }])
    // No cancel to speak of (not a case the Worker gives today): its sentence alone, with no space before it.
    expect(said(bookingNoteOf({ ...UPCOMING_BOOKING, offers: { ...UPCOMING_BOOKING.offers, cancel: false } }, ACCOUNT_PRESSES, until))).toBe('You can add add-ons until 06:00 on Thursday 12 November.')
  })

  it('W92l (the W92k review’s item 4, not drawn): while a payment for it is still being confirmed, the note says so and nothing else', () => {
    const waiting = 'A payment for this booking is still being confirmed. You can change your booking once it’s done, usually within 15 minutes.'
    expect(bookingNoteOf(PAYMENT_OPEN_BOOKING)).toEqual([{ words: waiting, href: null }])
    expect(bookingCancelOf(PAYMENT_OPEN_BOOKING)).toBeNull()
    // A Payment needed booking being paid for, too; never one that is over or cancelled, which can't be changed anyway.
    expect(said(bookingNoteOf({ ...PAYMENT_OPEN_BOOKING, tag: 'payment_needed' }))).toBe(waiting)
    for (const tag of ['past', 'cancelled'] as const) expect(bookingNoteOf({ ...PAYMENT_OPEN_BOOKING, tag })).toBeNull()
    expect(bookingNoteOf(PAYMENT_OPEN_BOOKING, OFF)).toBeNull()
  })

  it('W92n (G8, not drawn): a Payment needed booking’s note says until when it can be paid for, and what happens then; once that has passed, whom to ask', () => {
    expect(bookingNoteOf(PAYMENT_NEEDED_BOOKING)).toEqual([{ words: 'Pay by 12:00 on Thursday 12 November to keep this booking. After that it will be cancelled.', href: null }])
    // One with no pay-by kept can be paid for until its session starts.
    expect(said(bookingNoteOf({ ...PAYMENT_NEEDED_BOOKING, payBy: null }))).toBe('Pay before your session starts to keep this booking.')
    expect(bookingNoteOf(PAY_BY_PASSED_BOOKING)).toEqual([
      { words: 'The time to pay for this booking online has passed. Please ', href: null },
      { words: 'contact us', href: '/contact' },
      { words: ' if you need help.', href: null },
    ])
    // While its payment is still being confirmed, only that; once it has been cancelled, nothing.
    expect(said(bookingNoteOf(whilePaymentOpen(PAYMENT_NEEDED_BOOKING)))).toBe(said(bookingNoteOf(PAYMENT_OPEN_BOOKING)))
    expect(bookingNoteOf(LAPSED_BOOKING)).toBeNull()
    // Nor while the press isn't built (WQ198).
    for (const booking of [PAYMENT_NEEDED_BOOKING, PAY_BY_PASSED_BOOKING]) expect([bookingNoteOf(booking, { ...ACCOUNT_PRESSES, payBooking: false }), bookingNoteOf(booking, OFF)]).toEqual([null, null])
    // Paying is all it offers: no Cancel.
    expect(bookingCancelOf(PAYMENT_NEEDED_BOOKING)).toBeNull()
  })

  it('the guests told: each guest’s place with an address, never the booker’s own place, nor a guest at the booker’s address', () => {
    const places: (typeof UPCOMING_BOOKING)['places'] = [
      ...UPCOMING_BOOKING.places,
      { holder: false, name: 'Ann Test', email: ' BOB@gmail.com ', price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-9', resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Sam', email: null, price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-10', resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Kim Test', email: 'kim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-11', resendWaiver: false, reminderToCome: false },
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

  it('W92fg2 (noticed 10): a refusal for changed figures gives the quote as it now stands, read by the booking’s kind; none, or one that kind’s contract doesn’t take, asks again', () => {
    expect(changedQuoteOf('booking', BOOKING_FIGURES_CHANGED)).toEqual(bookingQuoteView({ ...BOOKING_QUOTE, storeCredit: 15 }))
    expect(changedQuoteOf('event', EVENT_FIGURES_CHANGED)).toEqual(eventQuoteView({ ...EVENT_QUOTE, storeCredit: 40 }))
    expect(cancelRows(changedQuoteOf('event', EVENT_FIGURES_CHANGED) as NonNullable<ReturnType<typeof changedQuoteOf>>).map(({ value }) => value)).toEqual(['£40'])
    // New figures that can't be cancelled now: why, in the Worker's words, as a quote's.
    expect(changedQuoteOf('booking', BOOKING_FIGURES_CHANGED_BLOCKED)?.blocked).toBe(BOOKING_INSIDE_24_HOURS.blocked?.message)
    // None (the Worker's read again failed), the other kind's, or one no contract takes: asked again.
    expect(changedQuoteOf('booking', FIGURES_CHANGED_REFUSAL)).toBeNull()
    expect([changedQuoteOf('booking', EVENT_FIGURES_CHANGED), changedQuoteOf('event', BOOKING_FIGURES_CHANGED)]).toEqual([null, null])
    expect(changedQuoteOf('booking', { ...BOOKING_FIGURES_CHANGED, quote: { storeCredit: 15 } })).toBeNull()
    // Another refusal with a quote, or an answer: not a change of figures.
    expect(changedQuoteOf('booking', { ...BOOKING_FIGURES_CHANGED, reason: 'within_24_hours' })).toBeNull()
    expect(changedQuoteOf('booking', { ...BOOKING_FIGURES_CHANGED, reason: null })).toBeNull()
    expect(changedQuoteOf('booking', { kind: 'done', answer: BOOKING_QUOTE })).toBeNull()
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
    // W92fg2: the refusals with their quotes, as the Worker's refusal details are.
    for (const refusal of [FIGURES_CHANGED_REFUSAL, BOOKING_FIGURES_CHANGED, BOOKING_FIGURES_CHANGED_BLOCKED, EVENT_FIGURES_CHANGED]) {
      expect(customerCancelRefusalDetailsSchema.safeParse({ reason: refusal.reason, message: refusal.message, ...('quote' in refusal ? { quote: refusal.quote } : {}) }).success, refusal.reason).toBe(true)
    }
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
