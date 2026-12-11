import { describe, expect, it } from 'vitest'

import {
  blockedBy,
  CLOSE_BLOCKERS,
  CLOSE_EMAIL_CHANGED,
  CLOSE_FIGURES_CHANGED,
  CLOSE_MONEY_BLOCKERS,
  CLOSE_NOW_BLOCKED,
  CLOSE_OFF,
  CLOSE_QUOTE,
  CLOSE_QUOTE_BLOCKED,
  CLOSE_QUOTE_NOTHING,
  CLOSE_QUOTE_SEVERAL,
  CLOSE_QUOTE_WAITS,
  CLOSE_TRY_AGAIN,
  CODE_EXPIRED,
  CODE_TOO_SOON,
  CODE_WRONG,
  CODES_ALL_SENT,
  COPY_ASKED,
  COPY_EMAIL_CHANGED,
  COPY_SENT,
  COPY_SENT_LONG_AGO,
  COPY_TOO_SOON,
  COPY_WAITS,
  MEMBERSHIP_ENDING,
  MEMBERSHIP_PAST_ITS_END,
  MEMBERSHIP_RENEWING,
  NO_COPY_YET,
} from '@/components/account/sample-close'
import { accountCloseConfirmedSchema, accountCloseQuoteSchema, accountExportSchema, accountExportStateSchema, type AccountCloseBlocker, type AccountCloseQuote } from '@/contracts/account-close'
import { ACCOUNT_CLOSE_WORDS } from '@/server/rules/customer/close-words'

import { closeView, codeStillStands, dataCopyNote, refusedQuoteOf, type CloseBlockerRow, type CloseView } from './close'
import type { AccountWrite } from './writes'

// W92o: what Close my account's four pages and Preferences' Your data say, from the Worker's answers (contracts/account-
// close.ts): Figma's words (blocked 1067:7981, confirm 1067:8100, enter code 1086:13933, closed 1067:8329, Your data
// 1062:8200) word for word but for the site's one way of writing a visit's time (WQ69), a date with its year (WQ69) and
// money (WQ123), and the few named in lib/account/words.ts; the rows and sentences Figma doesn't draw (G12, G13, WQ243);
// and what the page sends back with the code, as it came (Q18). W92o2: a membership is in the way until it has ended
// (WQ253), so nothing Figma draws about one is on the pages that follow; and the seven days after a change of email
// (WQ254).

const WAIT = 'For your security, you can do this from 17 November 2026, 7 days after your email address was changed.'

const rowsOf = (blockers: AccountCloseBlocker[]): CloseBlockerRow[] => {
  const view = closeView(blockedBy(blockers))
  if (view.kind !== 'blocked') throw new Error('not blocked')
  return view.rows
}
/** A row as words: its title, the lines under it, the note, its button and where that goes. */
const wordsOf = (row: CloseBlockerRow) => [row.title, row.lines, row.note, row.link.words, row.link.href]

const confirmOf = (quote: AccountCloseQuote): Extract<CloseView, { kind: 'confirm' }> => {
  const view = closeView(quote)
  if (view.kind !== 'confirm') throw new Error('blocked')
  return view
}

describe('the samples are what the Worker answers', () => {
  it('each quote and copy fits its contract, and each refusal is in the Worker’s own words', () => {
    for (const quote of [CLOSE_QUOTE, CLOSE_QUOTE_BLOCKED, CLOSE_QUOTE_NOTHING, CLOSE_QUOTE_SEVERAL, CLOSE_QUOTE_WAITS, blockedBy(CLOSE_MONEY_BLOCKERS), blockedBy([MEMBERSHIP_PAST_ITS_END]), CLOSE_NOW_BLOCKED.quote, CLOSE_FIGURES_CHANGED.quote, CLOSE_EMAIL_CHANGED.quote]) {
      expect(accountCloseQuoteSchema.parse(quote)).toEqual(quote)
    }
    for (const copy of [NO_COPY_YET, COPY_SENT, COPY_SENT_LONG_AGO, COPY_WAITS]) expect(accountExportSchema.parse(copy)).toEqual(copy)
    expect(accountExportStateSchema.parse(COPY_ASKED)).toEqual(COPY_ASKED)
    expect([CLOSE_OFF, CLOSE_NOW_BLOCKED, CLOSE_FIGURES_CHANGED, CODE_WRONG, CODE_EXPIRED, CODE_TOO_SOON, CODES_ALL_SENT, CLOSE_TRY_AGAIN, COPY_TOO_SOON].map((refusal) => refusal.message)).toEqual([
      ACCOUNT_CLOSE_WORDS.switchedOff,
      ACCOUNT_CLOSE_WORDS.blocked,
      ACCOUNT_CLOSE_WORDS.figuresChanged,
      ACCOUNT_CLOSE_WORDS.codeWrong,
      ACCOUNT_CLOSE_WORDS.codeExpired,
      ACCOUNT_CLOSE_WORDS.codeTooSoon,
      ACCOUNT_CLOSE_WORDS.codesAllSent,
      ACCOUNT_CLOSE_WORDS.tryAgain,
      ACCOUNT_CLOSE_WORDS.exportTooSoon,
    ])
    for (const refusal of [CLOSE_EMAIL_CHANGED, COPY_EMAIL_CHANGED]) expect(refusal.message).toBe(ACCOUNT_CLOSE_WORDS.emailChanged('2026-11-17'))
  })
})

describe('what has to be sorted out first (1067:7981)', () => {
  it('Figma’s four rows: two bookings, an event, an order to collect and store credit, each with its button', () => {
    const view = closeView(CLOSE_QUOTE_BLOCKED)
    expect(view).toMatchObject({
      kind: 'blocked',
      title: 'Closing your account',
      intro: 'There are a few things to sort out before you can close your account. Once these are sorted, come back here to close your account.',
    })
    expect(rowsOf(CLOSE_BLOCKERS).map(wordsOf)).toEqual([
      ['Upcoming bookings', ['Contrast Therapy - 08:00 - Thursday 12 November', 'Contrast Therapy - 09:15 - Saturday 14 November'], 'Attend them or cancel them first', 'View bookings', '/account/bookings'],
      ['Upcoming event', ['Aufguss Session with Henry - Saturday 21 November'], 'Attend it or cancel it first', 'View events', '/account/events'],
      // Figma’s "Your item is ready to collect" can’t be known: nothing records that a thing is ready (words.ts).
      ['Shop order not yet collected', ['Order PAD-10490 - The Paddock T-Shirt'], 'Collect it from The Paddock first', 'View order', '/account/orders/order-10490'],
      ['Store credit £30', [], 'Get in touch and we’ll arrange a refund of your store credit.', 'Contact us', '/contact'],
    ])
  })

  it('not drawn: one thing alone says so; one booking, several events, an event with no date', () => {
    const [bookings, events] = CLOSE_BLOCKERS
    if (bookings?.kind !== 'bookings' || events?.kind !== 'events') throw new Error('the samples have moved')
    expect(closeView(blockedBy([bookings]))).toMatchObject({ intro: 'There’s one thing to sort out before you can close your account. Once it’s sorted, come back here to close your account.' })
    expect(rowsOf([{ ...bookings, bookings: bookings.bookings.slice(0, 1) }]).map(wordsOf)).toEqual([
      ['Upcoming booking', ['Contrast Therapy - 08:00 - Thursday 12 November'], 'Attend it or cancel it first', 'View bookings', '/account/bookings'],
    ])
    expect(rowsOf([{ ...events, events: [...events.events, { eventBookingId: 'event-undated', name: 'Moon Circle', startsAt: null }] }]).map(wordsOf)).toEqual([
      ['Upcoming events', ['Aufguss Session with Henry - Saturday 21 November', 'Moon Circle'], 'Attend them or cancel them first', 'View events', '/account/events'],
    ])
  })

  it('an event late in the evening is its London day', () => {
    expect(rowsOf([{ kind: 'events', events: [{ eventBookingId: 'event-late', name: 'Late Aufguss', startsAt: '2026-07-21T23:30:00+00:00' }] }])[0]?.lines).toEqual(['Late Aufguss - Wednesday 22 July'])
  })

  it('not drawn: orders still to be sent have a row of their own, apart from the ones to collect; several go to the Orders list', () => {
    const [, , orders] = CLOSE_BLOCKERS
    const toSend = CLOSE_MONEY_BLOCKERS.find((blocker) => blocker.kind === 'orders')
    if (orders?.kind !== 'orders' || toSend?.kind !== 'orders') throw new Error('the samples have moved')
    const [collect] = orders.orders
    const [send] = toSend.orders
    if (!collect || !send) throw new Error('the samples have moved')
    expect(rowsOf([{ kind: 'orders', orders: [send, collect] }]).map(wordsOf)).toEqual([
      ['Shop order not yet collected', ['Order PAD-10490 - The Paddock T-Shirt'], 'Collect it from The Paddock first', 'View order', '/account/orders/order-10490'],
      ['Shop order not yet sent', ['Order PAD-10491 - Cap × 2, Gift card £60'], 'You can close your account once it’s been sent.', 'View order', '/account/orders/order-10491'],
    ])
    expect(rowsOf([{ kind: 'orders', orders: [collect, { ...collect, orderId: 'order-2', orderNumber: 'PAD-2' }, send, { ...send, orderId: 'order-3', orderNumber: 'PAD-3' }] }]).map(wordsOf)).toEqual([
      ['Shop orders not yet collected', ['Order PAD-10490 - The Paddock T-Shirt', 'Order PAD-2 - The Paddock T-Shirt'], 'Collect them from The Paddock first', 'View orders', '/account/orders'],
      ['Shop orders not yet sent', ['Order PAD-10491 - Cap × 2, Gift card £60', 'Order PAD-3 - Cap × 2, Gift card £60'], 'You can close your account once they’ve been sent.', 'View orders', '/account/orders'],
    ])
  })

  it('not drawn (G12): money they owe; WQ243: "We owe you £X. Please contact us first"; what is still on its way; and (W92o3) a payment to check', () => {
    expect(rowsOf(CLOSE_MONEY_BLOCKERS).map(wordsOf)).toEqual([
      ['Payment needed', ['Contrast Therapy - 08:00 - Thursday 12 November'], 'Pay for it or cancel it first', 'View booking', '/account/bookings/booking-unpaid'],
      ['Shop order not yet sent', ['Order PAD-10491 - Cap × 2, Gift card £60'], 'You can close your account once it’s been sent.', 'View order', '/account/orders/order-10491'],
      ['Membership payment failed', ['Core - 4 Sessions'], 'Pay it or get in touch first', 'View membership', '/account/membership'],
      ['Your Core - 4 Sessions membership', [], 'Cancel your membership first, then you can close your account once it has ended.', 'View membership', '/account/membership'],
      ['Your All-Access - Unlimited membership', [], 'Your membership ends on 12 December 2026. You can close your account after that.', 'View membership', '/account/membership'],
      ['We owe you £20', [], 'Please contact us first', 'Contact us', '/contact'],
      ['A refund is on its way to you', [], 'You can close your account once it’s gone through.', 'Contact us', '/contact'],
      ['A payment is still going through', [], 'You can close your account once it’s finished. Please try again in a few minutes.', 'Contact us', '/contact'],
      ['We need to check a payment with you', [], 'Please contact us first', 'Contact us', '/contact'],
    ])
    const booking = (bookingId: string) => ({ bookingId, name: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00' })
    const membership = (membershipId: string, name: string) => ({ membershipId, name })
    expect(
      rowsOf([
        { kind: 'bookings_to_pay', bookings: [booking('a'), booking('b')] },
        { kind: 'memberships_to_pay', memberships: [membership('a', 'Core - 4 Sessions'), membership('b', 'All-Access - Unlimited')] },
      ]).map(wordsOf)
    ).toEqual([
      ['Payment needed', ['Contrast Therapy - 08:00 - Thursday 12 November', 'Contrast Therapy - 08:00 - Thursday 12 November'], 'Pay for them or cancel them first', 'View bookings', '/account/bookings'],
      ['Membership payments failed', ['Core - 4 Sessions', 'All-Access - Unlimited'], 'Pay them or get in touch first', 'View membership', '/account/membership'],
    ])
  })

  it('not drawn (WQ253): a membership is in the way until it has ended: cancel it first; the day it ends; or contact us, when that day has gone by', () => {
    const title = 'Your Core - 4 Sessions membership'
    expect(rowsOf([MEMBERSHIP_RENEWING]).map(wordsOf)).toEqual([[title, [], 'Cancel your membership first, then you can close your account once it has ended.', 'View membership', '/account/membership']])
    expect(rowsOf([{ ...MEMBERSHIP_ENDING, name: 'Core - 4 Sessions' }]).map(wordsOf)).toEqual([[title, [], 'Your membership ends on 12 December 2026. You can close your account after that.', 'View membership', '/account/membership']])
    expect(rowsOf([MEMBERSHIP_PAST_ITS_END]).map(wordsOf)).toEqual([[title, [], 'Please contact us first', 'Contact us', '/contact']])
  })

  it('every row has a key of its own, two memberships included', () => {
    const keys = rowsOf([...CLOSE_BLOCKERS, ...CLOSE_MONEY_BLOCKERS.filter((blocker) => blocker.kind !== 'orders')]).map((row) => row.key)
    expect(keys.filter((key) => key.startsWith('membership:'))).toHaveLength(2)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('not drawn (WQ254): after a change of email, the day it can be closed, alone; and after the usual words when there is something to sort out too', () => {
    expect(closeView(CLOSE_QUOTE_WAITS)).toEqual({ kind: 'blocked', title: 'Closing your account', intro: WAIT, rows: [] })
    const alone = closeView(blockedBy([MEMBERSHIP_RENEWING]))
    const both = closeView(blockedBy([MEMBERSHIP_RENEWING], '2026-11-17'))
    if (alone.kind !== 'blocked' || both.kind !== 'blocked') throw new Error('not blocked')
    expect(both).toEqual({ ...alone, intro: `${alone.intro} ${WAIT}` })
  })
})

describe('what closing does (1067:8100), and what the page sends back', () => {
  it('Figma’s 3 sessions on a pass, and nothing of its membership: nobody with one gets here (WQ253)', () => {
    expect(confirmOf(CLOSE_QUOTE)).toMatchObject({
      title: 'Close your account',
      intro: 'What happens to your passes',
      happens: [{ key: 'pass:pass-all-access', title: 'You’ll lose 3 sessions on your 5 Session - All-Access pass', body: 'Unused pass sessions can’t be refunded or transferred.' }],
      keep: 'We remove your sign-in, contact details, saved address and saved cards, and stop all emails. We keep records of past orders, payments and signed waivers because the law requires it, but they won’t be linked to your name.',
      tick: 'I understand I’ll lose my remaining pass sessions.',
      email: 'bob@gmail.com',
    })
  })

  it('Q18: sends back the passes as they came, and nothing more', () => {
    const { confirmed } = confirmOf(CLOSE_QUOTE)
    expect(confirmed).toEqual({ passes: [{ passId: 'pass-all-access', sessionsLeft: 3 }] })
    // Strict: a name or an email sent along would be refused.
    expect(accountCloseConfirmedSchema.parse(confirmed)).toEqual(confirmed)
    expect(confirmOf(CLOSE_QUOTE_NOTHING).confirmed).toEqual({ passes: [] })
    expect(confirmOf(CLOSE_QUOTE_SEVERAL).confirmed.passes.map((one) => one.passId)).toEqual(['pass-all-access', 'pass-core'])
  })

  it('G13: with no pass there is no panel, no line about one and no tick', () => {
    const view = confirmOf(CLOSE_QUOTE_NOTHING)
    expect([view.intro, view.happens, view.tick, view.keep]).toEqual([null, [], null, confirmOf(CLOSE_QUOTE).keep])
  })

  it('not drawn: two passes, one with one session left', () => {
    const view = confirmOf(CLOSE_QUOTE_SEVERAL)
    expect([view.intro, view.tick]).toEqual(['What happens to your passes', 'I understand I’ll lose my remaining pass sessions.'])
    expect(view.happens.map((item) => item.title)).toEqual(['You’ll lose 3 sessions on your 5 Session - All-Access pass', 'You’ll lose 1 session on your 10 Session - Core pass'])
  })
})

describe('the account closed (1067:8329)', () => {
  it('where the confirmation went and how to come back: no membership, no payment and no receipt to say anything about', () => {
    for (const quote of [CLOSE_QUOTE, CLOSE_QUOTE_NOTHING]) {
      expect(confirmOf(quote).closed).toEqual({
        intro: 'You’ve been signed out and we’ve sent a confirmation to bob@gmail.com.',
        parts: [{ key: 'changed-your-mind', title: 'Changed your mind?', body: 'You’re always welcome back. Create a new account any time.' }],
      })
    }
  })
})

describe('a refusal that gives the quote as it now stands', () => {
  it('is the list, or the new figures; anything else, or a quote that isn’t one, is none', () => {
    expect(refusedQuoteOf(CLOSE_NOW_BLOCKED)).toEqual(CLOSE_NOW_BLOCKED.quote)
    expect(refusedQuoteOf(CLOSE_FIGURES_CHANGED)).toEqual(CLOSE_FIGURES_CHANGED.quote)
    expect(refusedQuoteOf(CLOSE_EMAIL_CHANGED)).toEqual(CLOSE_QUOTE_WAITS)
    expect(refusedQuoteOf({ ...CLOSE_FIGURES_CHANGED, quote: { ...CLOSE_QUOTE, passes: 'three' } })).toBeNull()
    expect(refusedQuoteOf({ ...CLOSE_FIGURES_CHANGED, quote: undefined } as unknown as AccountWrite<unknown>)).toBeNull()
    // Only these three reasons show a new page: another refusal leaves the page as it is, whatever came with it.
    expect(refusedQuoteOf({ ...CODE_WRONG, quote: CLOSE_QUOTE })).toBeNull()
    expect(refusedQuoteOf({ kind: 'no_answer' })).toBeNull()
  })
})

describe('a code asked for again too soon', () => {
  it('the last one still stands until its ten minutes are up; none does before one was sent, or once it can’t be used', () => {
    const sent = { expiresAt: '2026-11-10T09:10:00+00:00' }
    expect(codeStillStands(sent, Date.parse('2026-11-10T09:00:30+00:00'))).toBe(true)
    expect(codeStillStands(sent, Date.parse('2026-11-10T09:10:00+00:00'))).toBe(false)
    expect(codeStillStands(null, Date.parse('2026-11-10T09:00:30+00:00'))).toBe(false)
    expect(codeStillStands({ expiresAt: 'soon' }, Date.parse('2026-11-10T09:00:30+00:00'))).toBe(false)
  })
})

describe('Download my data’s note (not drawn)', () => {
  it('says a copy is on its way; then that it has gone and when another can be asked for; and nothing once the hour is over', () => {
    expect(dataCopyNote(NO_COPY_YET, 'bob@gmail.com')).toBeNull()
    expect(dataCopyNote(COPY_ASKED, 'bob@gmail.com')).toBe('We’re putting your copy together. We’ll email it to bob@gmail.com in a few minutes.')
    expect(dataCopyNote(COPY_SENT, 'bob@gmail.com')).toBe('We’ve emailed you a copy of your data. You can ask for another after 10:00.')
    expect(dataCopyNote(COPY_SENT_LONG_AGO, 'bob@gmail.com')).toBeNull()
    // In summer, London's clock.
    expect(dataCopyNote({ latest: { askedAt: '2026-07-10T09:00:00+00:00', sent: true }, againAt: '2026-07-10T10:00:00+00:00', waitUntil: null }, 'bob@gmail.com')).toBe('We’ve emailed you a copy of your data. You can ask for another after 11:00.')
  })

  it('WQ254: after a change of email, the day one can be asked for, whatever became of the last', () => {
    expect(dataCopyNote(COPY_WAITS, 'bob@gmail.com')).toBe(WAIT)
    expect(dataCopyNote({ ...COPY_SENT, waitUntil: '2026-11-17' }, 'bob@gmail.com')).toBe(WAIT)
    // One still to go when the email changed is never sent, so it isn't said to be on its way.
    expect(dataCopyNote({ ...COPY_ASKED, waitUntil: '2026-11-17' }, 'bob@gmail.com')).toBe(WAIT)
  })
})
