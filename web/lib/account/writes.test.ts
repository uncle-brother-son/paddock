import { afterEach, describe, expect, it, vi } from 'vitest'

import { ADD_ONS_QUOTE, CHANGE_HELD, CHANGE_MADE, GUEST_QUOTE, MOVE_ONE_PER_DAY, MOVE_QUOTE, SESSION_FULL, SETTLE_QUOTE, SETTLE_TOO_LATE } from '@/components/account/sample-booking-changes'
import { CHANGE_CONFIRMING, CHANGE_NOT_PAID, CHANGE_PAID } from '@/components/account/sample-change-pay'
import { CLOSE_EMAIL_CHANGED, CLOSE_FIGURES_CHANGED, CLOSE_NOW_BLOCKED, CLOSE_OFF, CLOSE_QUOTE, CLOSED, CODE_SENT, CODE_WRONG, CODES_ALL_SENT, COPY_ASKED, COPY_EMAIL_CHANGED, COPY_SENT, COPY_TOO_SOON } from '@/components/account/sample-close'
import {
  BOOKING_CANCELLED,
  BOOKING_QUOTE,
  CARD_SAVED,
  CARD_SAVED_CONFIRMING,
  CARD_SETUP,
  CARD_TOO_MANY_TRIES,
  EVENT_CANCELLED,
  EVENT_QUOTE,
  MEMBERSHIP_CANCELLED,
  MEMBERSHIP_KEPT,
  MEMBERSHIP_QUOTE_IN_TERM,
  PAID,
  PAID_NEW_CARD,
  PAY_BANK_CONFIRMATION,
  PAY_DECLINED,
  PAY_FIGURES_CHANGED,
  PAY_NOT_FOUND,
  PAY_QUOTE,
  PAY_QUOTE_PENCE,
  PAY_TOO_MANY_TRIES,
  PAY_TRY_AGAIN,
  PAYMENTS_OFF,
} from '@/components/account/sample-writes'
import { accountCloseCodeInputSchema, accountCloseInputSchema, accountCloseOutputSchema, accountExportInputSchema } from '@/contracts/account-close'
import { customerDetailsOutputSchema, type CustomerDetailsOutput } from '@/contracts/checkout'
import { customerCardSaveInputSchema, customerCardSetupInputSchema, customerPaymentRetryInputSchema, customerResendOutputSchema } from '@/contracts/customer-account'

import { ACCOUNT_WRITE_ADDRESS, ACCOUNT_WRITES, asRead, letsKeyGo, PressKeys, readAccountWrite, type AccountWrite } from './writes'

// W92e: how the account's presses go to the Worker and how their answers are read (the Worker's own answers, read the
// same way, are tied in server/rules/customer/account-details.test.ts). A refusal in the Worker's words, a field it
// names, no answer (the same press may go again with its key), a login it won't take; a key per press, kept after no
// answer and let go after an answer.

const DETAILS: CustomerDetailsOutput = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: '07700 900123',
  dateOfBirth: '1990-01-01',
  address: null,
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '0.00',
  emailChangeStuck: false,
}

const refusal = (code: string, message: string, details: Record<string, unknown> | null, field?: string) => ({
  ok: false,
  error: { code, message, ...(field !== undefined ? { field } : {}), ...(details ? { details } : {}) },
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readAccountWrite', () => {
  it('an answer the page can read is done; one it can’t (the wrong shape) is no answer', () => {
    expect(readAccountWrite(200, { ok: true, data: DETAILS }, customerDetailsOutputSchema)).toEqual({ kind: 'done', answer: DETAILS })
    expect(readAccountWrite(200, { ok: true, data: { status: 'sent' } }, customerResendOutputSchema)).toEqual({ kind: 'done', answer: { status: 'sent' } })
    expect(readAccountWrite(200, { ok: true, data: { firstName: 'Bob' } }, customerDetailsOutputSchema)).toEqual({ kind: 'no_answer' })
  })

  it('a refusal: the words in its details first (the account’s and the route layer’s give them), else the error’s; its reason and the field it names', () => {
    const field = refusal('VALIDATION', 'Enter a first name.', { reason: 'required', message: 'Enter a first name.' }, 'firstName')
    expect(readAccountWrite(400, field, customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Enter a first name.', reason: 'required', field: 'firstName' })
    const limit = refusal('CONFLICT', 'raw', { reason: 'sent_recently', message: 'We sent Jim’s waiver email in the last 10 minutes.' })
    expect(readAccountWrite(409, limit, customerResendOutputSchema)).toEqual({ kind: 'refused', message: 'We sent Jim’s waiver email in the last 10 minutes.', reason: 'sent_recently', field: null })
    expect(readAccountWrite(404, refusal('NOT_FOUND', 'Not found here.', null), customerResendOutputSchema)).toEqual({ kind: 'refused', message: 'Not found here.', reason: null, field: null })
  })

  it("W92fg-fixes (the W92g report's noticed 10): a refusal's `details.quote` comes with it as it came (its press's reader checks it); none, nothing added", () => {
    const quote = { membershipId: 'membership-active', endsOn: '2026-11-15' }
    const changed = refusal('CONFLICT', 'Changed.', { reason: 'figures_changed', message: 'Changed.', quote })
    expect(readAccountWrite(409, changed, customerResendOutputSchema)).toEqual({ kind: 'refused', message: 'Changed.', reason: 'figures_changed', field: null, quote })
    const none = readAccountWrite(409, refusal('CONFLICT', 'Changed.', { reason: 'figures_changed', message: 'Changed.', quote: null }), customerResendOutputSchema)
    expect(none).toEqual({ kind: 'refused', message: 'Changed.', reason: 'figures_changed', field: null })
    expect('quote' in none).toBe(false)
  })

  it('the switch off (501 with its reason) is a refusal in its words, not a fault', () => {
    const off = refusal('ACCOUNT_PATH_OFF', 'off', { reason: 'switched_off', message: 'Sorry, we can’t make this change online right now. Please try again later.', kinds: ['customer_details'] })
    expect(readAccountWrite(501, off, customerDetailsOutputSchema)).toEqual({ kind: 'refused', message: 'Sorry, we can’t make this change online right now. Please try again later.', reason: 'switched_off', field: null })
  })

  it('no answer: a fault (500 and up, no reason), the press still being worked on, nothing the page can read', () => {
    const bodies: [number, unknown][] = [
      [500, refusal('INTERNAL', 'Something went wrong.', null)],
      [503, null],
      [409, refusal('CONFLICT', 'Still working.', { reason: 'still_working', message: 'Still working.' })],
      [400, { ok: false }],
      [400, { ok: false, error: { code: 'VALIDATION', details: { reason: 'required' } } }],
      [502, 'Bad gateway'],
    ]
    for (const [status, body] of bodies) expect(readAccountWrite(status, body, customerDetailsOutputSchema), JSON.stringify(body)).toEqual({ kind: 'no_answer' })
  })

  it('a login the Worker won’t take (401, 403): signed out; a key it gave up on (key_stuck): stuck', () => {
    expect(readAccountWrite(401, refusal('UNAUTHORIZED', 'Sign in.', null), customerDetailsOutputSchema)).toEqual({ kind: 'signed_out' })
    expect(readAccountWrite(403, null, customerDetailsOutputSchema)).toEqual({ kind: 'signed_out' })
    expect(readAccountWrite(409, refusal('CONFLICT', 'Stuck.', { reason: 'key_stuck', message: 'Stuck.' }), customerDetailsOutputSchema)).toEqual({ kind: 'stuck' })
  })

  it('W92o: a login that is no customer’s any more (403, CUSTOMER_NOT_LINKED) says so, and only that: how the Close page knows its press with no answer closed the account', () => {
    expect(readAccountWrite(403, refusal('CUSTOMER_NOT_LINKED', 'raw', null), accountCloseOutputSchema)).toEqual({ kind: 'signed_out', notLinked: true })
    // A login that has run out (401), or is refused for anything else, says nothing of the account.
    expect(readAccountWrite(401, refusal('CUSTOMER_NOT_LINKED', 'raw', null), accountCloseOutputSchema)).toEqual({ kind: 'signed_out' })
    expect(readAccountWrite(401, refusal('UNAUTHORISED', 'raw', null), accountCloseOutputSchema)).toEqual({ kind: 'signed_out' })
    expect(readAccountWrite(403, refusal('FORBIDDEN', 'raw', null), accountCloseOutputSchema)).toEqual({ kind: 'signed_out' })
  })
})

describe('asRead', () => {
  it('W92o: a read asked as a press is: its answer; a refusal’s words (the switch off); a login the Worker won’t take; anything else a fault', () => {
    expect(asRead({ kind: 'done', answer: CLOSE_QUOTE })).toEqual({ kind: 'answer', answer: CLOSE_QUOTE })
    expect(asRead(CLOSE_OFF)).toEqual({ kind: 'not_found', message: CLOSE_OFF.message })
    expect(asRead({ kind: 'signed_out', notLinked: true })).toEqual({ kind: 'signed_out' })
    expect([asRead({ kind: 'no_answer' }), asRead({ kind: 'stuck' })]).toEqual([{ kind: 'fault' }, { kind: 'fault' }])
  })
})

describe('PressKeys', () => {
  it('the same press sent again keeps its key (after no answer); other values, or an answer, make a new one; each press its own', () => {
    let made = 0
    const keys = new PressKeys(() => `key-${(made += 1)}`)
    const first = keys.keyFor('details', '{"firstName":"Bob"}')
    expect(keys.keyFor('details', '{"firstName":"Bob"}')).toBe(first)
    const changed = keys.keyFor('details', '{"firstName":"Rob"}')
    expect(changed).not.toBe(first)
    expect(keys.keyFor('address', '{"firstName":"Rob"}')).not.toBe(changed)
    keys.answered('details')
    expect(keys.keyFor('details', '{"firstName":"Rob"}')).not.toBe(changed)
    expect(made).toBe(4)
  })

  it('a key is let go after an answer (done, refused) or a key the Worker gave up on; kept after no answer or no login', () => {
    const answers: AccountWrite<null>[] = [{ kind: 'done', answer: null }, { kind: 'refused', message: 'No.', reason: null, field: null }, { kind: 'stuck' }, { kind: 'no_answer' }, { kind: 'signed_out' }]
    expect(answers.map(letsKeyGo)).toEqual([true, true, true, false, false])
  })

  it('a new key is a random one, long enough for the Worker (16 and over)', () => {
    const keys = new PressKeys()
    const key = keys.keyFor('details', '{}')
    expect(key.length).toBeGreaterThanOrEqual(16)
    keys.answered('details')
    expect(keys.keyFor('details', '{}')).not.toBe(key)
  })
})

describe('the presses (ACCOUNT_WRITES)', () => {
  it('each goes to its Worker address as a POST with the login (Bearer) and the press key, and is read', async () => {
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { status: 'sent' } }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.guestWaiver('login-token', 'press-key-0000000001', 'guest/2')).toEqual({ kind: 'done', answer: { status: 'sent' } })
    expect(await ACCOUNT_WRITES.attendeeWaiver('login-token', 'press-key-0000000002', 'attendee-2')).toEqual({ kind: 'done', answer: { status: 'sent' } })
    expect(await ACCOUNT_WRITES.giftCard('login-token', 'press-key-0000000003', 'order-1', 'gift-card-1')).toEqual({ kind: 'done', answer: { status: 'sent' } })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address]) => address)).toEqual([
      '/api/v1/customer/bookings/guests/guest%2F2/waiver-email',
      '/api/v1/customer/event-bookings/attendees/attendee-2/waiver-email',
      '/api/v1/customer/orders/order-1/gift-cards/gift-card-1/email',
    ])
    const [, init] = calls[0]!
    expect([init.method, init.body, init.cache]).toEqual(['POST', '{}', 'no-store'])
    expect(init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' })
  })

  it('Save details, Save address and Save preferences send what was typed, to their own addresses', async () => {
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: DETAILS }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    // W92e4: Save details sends what the form showed beside what was typed (`seen`).
    await ACCOUNT_WRITES.details('t', 'k-0000000000000001', { firstName: 'Bob', lastName: 'Test', phone: '', seen: { firstName: 'Bob', lastName: 'Test', phone: '07700 900123' } })
    await ACCOUNT_WRITES.address('t', 'k-0000000000000002', { address: null })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.body])).toEqual([
      [ACCOUNT_WRITE_ADDRESS.details, '{"firstName":"Bob","lastName":"Test","phone":"","seen":{"firstName":"Bob","lastName":"Test","phone":"07700 900123"}}'],
      [ACCOUNT_WRITE_ADDRESS.address, '{"address":null}'],
    ])
  })

  it('W92f: a cancel’s quote goes with the login and no key; the cancel with its key and the store credit shown; each to its booking’s own address', async () => {
    const answers: unknown[] = [BOOKING_QUOTE, BOOKING_CANCELLED, EVENT_QUOTE, EVENT_CANCELLED]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.bookingCancelQuote('login-token', 'booking/1')).toEqual({ kind: 'done', answer: BOOKING_QUOTE })
    expect(await ACCOUNT_WRITES.bookingCancel('login-token', 'press-key-0000000001', 'booking/1', 18)).toEqual({ kind: 'done', answer: BOOKING_CANCELLED })
    expect(await ACCOUNT_WRITES.eventCancelQuote('login-token', 'event-booking-1')).toEqual({ kind: 'done', answer: EVENT_QUOTE })
    expect(await ACCOUNT_WRITES.eventCancel('login-token', 'press-key-0000000002', 'event-booking-1', 45)).toEqual({ kind: 'done', answer: EVENT_CANCELLED })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers])).toEqual([
      ['/api/v1/customer/bookings/booking%2F1/cancel/quote', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token' }],
      [
        '/api/v1/customer/bookings/booking%2F1/cancel',
        'POST',
        '{"confirmed":{"storeCredit":18}}',
        { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' },
      ],
      ['/api/v1/customer/event-bookings/event-booking-1/cancel/quote', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token' }],
      [
        '/api/v1/customer/event-bookings/event-booking-1/cancel',
        'POST',
        '{"confirmed":{"storeCredit":45}}',
        { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000002' },
      ],
    ])
  })

  it('W92f: a cancel’s refusals as the Worker gives them (409 with its quote; the switch off, 501): in its words, with its reason', async () => {
    const changed = refusal('CONFLICT', 'raw', { reason: 'refund_changed', message: 'The amount you would get back has changed. Please check the new amount and confirm again.', quote: BOOKING_QUOTE })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(changed), { status: 409 })))
    expect(await ACCOUNT_WRITES.bookingCancel('t', 'k-0000000000000001', 'b', 20)).toEqual({
      kind: 'refused',
      message: 'The amount you would get back has changed. Please check the new amount and confirm again.',
      reason: 'refund_changed',
      field: null,
      // W92fg-fixes (the W92g report's noticed 10): the quote comes with it (the booking popup reads it again, as before).
      quote: BOOKING_QUOTE,
    })
    const off = refusal('REFUND_PATH_OFF', 'raw', { reason: 'customer_cancels_off', message: 'Cancelling online isn’t available at the moment. Please get in touch and we’ll help.', kinds: ['customer_cancels'] })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(off), { status: 501 })))
    expect(await ACCOUNT_WRITES.eventCancelQuote('t', 'e')).toEqual({ kind: 'refused', message: 'Cancelling online isn’t available at the moment. Please get in touch and we’ll help.', reason: 'customer_cancels_off', field: null })
  })

  it('W92g: a membership cancel’s quote is a GET with the login and no key; the cancel posts its key and the figures shown; Keep its key alone; each to its membership’s own address', async () => {
    const answers: unknown[] = [MEMBERSHIP_QUOTE_IN_TERM, MEMBERSHIP_CANCELLED, MEMBERSHIP_KEPT]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const confirmed = { endsOn: '2026-12-12', paymentsLeft: [{ on: '2026-11-12', amount: '45.00' }] }
    expect(await ACCOUNT_WRITES.membershipCancelQuote('login-token', 'membership/1')).toEqual({ kind: 'done', answer: MEMBERSHIP_QUOTE_IN_TERM })
    expect(await ACCOUNT_WRITES.membershipCancel('login-token', 'press-key-0000000001', 'membership/1', confirmed)).toEqual({ kind: 'done', answer: MEMBERSHIP_CANCELLED })
    expect(await ACCOUNT_WRITES.membershipKeep('login-token', 'press-key-0000000002', 'membership/1')).toEqual({ kind: 'done', answer: MEMBERSHIP_KEPT })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers, init.cache])).toEqual([
      ['/api/v1/customer/memberships/membership%2F1/cancel/quote', undefined, undefined, { authorization: 'Bearer login-token' }, 'no-store'],
      [
        '/api/v1/customer/memberships/membership%2F1/cancel',
        'POST',
        '{"confirmed":{"endsOn":"2026-12-12","paymentsLeft":[{"on":"2026-11-12","amount":"45.00"}]}}',
        { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' },
        'no-store',
      ],
      ['/api/v1/customer/memberships/membership%2F1/keep', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000002' }, 'no-store'],
    ])
  })

  it('W92g: the refusals as the Worker gives them: the switch off (501) and not found (404) on the quote; the figures changed (409, with the quote) on the cancel; a fault is no answer', async () => {
    const off = refusal('ACCOUNT_PATH_OFF', 'raw', { reason: 'switched_off', message: 'Sorry, we can’t make this change online right now. Please try again later.', kinds: ['customer_memberships'] })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(off), { status: 501 })))
    expect(await ACCOUNT_WRITES.membershipCancelQuote('t', 'm')).toEqual({ kind: 'refused', message: 'Sorry, we can’t make this change online right now. Please try again later.', reason: 'switched_off', field: null })
    const missing = refusal('NOT_FOUND', 'We couldn’t find that membership.', { reason: 'membership_not_found', message: 'We couldn’t find that membership.' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(missing), { status: 404 })))
    expect(await ACCOUNT_WRITES.membershipKeep('t', 'k-0000000000000001', 'm')).toEqual({ kind: 'refused', message: 'We couldn’t find that membership.', reason: 'membership_not_found', field: null })
    const changed = refusal('CONFLICT', 'raw', { reason: 'figures_changed', message: 'Your membership’s details have changed since you opened this. Please check them and confirm again.', quote: MEMBERSHIP_QUOTE_IN_TERM })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(changed), { status: 409 })))
    expect(await ACCOUNT_WRITES.membershipCancel('t', 'k-0000000000000002', 'm', { endsOn: '2026-12-12', paymentsLeft: [] })).toEqual({
      kind: 'refused',
      message: 'Your membership’s details have changed since you opened this. Please check them and confirm again.',
      reason: 'figures_changed',
      field: null,
      // W92fg-fixes (the W92g report's noticed 10): the quote as it now stands, for the popup to show at once.
      quote: MEMBERSHIP_QUOTE_IN_TERM,
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal('INTERNAL', 'Something went wrong.', null)), { status: 500 })))
    expect(await ACCOUNT_WRITES.membershipCancelQuote('t', 'm')).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await ACCOUNT_WRITES.membershipCancelQuote('t', 'm')).toEqual({ kind: 'no_answer' })
  })

  it('W92h: the card-save is asked for with its key and nothing in its body; the save sends the card-save’s id under its own key; neither names a customer', async () => {
    const answers: unknown[] = [CARD_SETUP, CARD_SAVED, CARD_SAVED_CONFIRMING]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.cardSetup('login-token', 'press-key-0000000001')).toEqual({ kind: 'done', answer: CARD_SETUP })
    expect(await ACCOUNT_WRITES.cardSave('login-token', 'press-key-0000000002', 'seti_story1')).toEqual({ kind: 'done', answer: CARD_SAVED })
    expect(await ACCOUNT_WRITES.cardSave('login-token', 'press-key-0000000003', 'seti_story2')).toEqual({ kind: 'done', answer: CARD_SAVED_CONFIRMING })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers, init.cache])).toEqual([
      ['/api/v1/customer/card/setup', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
      ['/api/v1/customer/card', 'POST', '{"setupIntentId":"seti_story1"}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000002' }, 'no-store'],
      ['/api/v1/customer/card', 'POST', '{"setupIntentId":"seti_story2"}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000003' }, 'no-store'],
    ])
    expect([ACCOUNT_WRITE_ADDRESS.cardSetup, ACCOUNT_WRITE_ADDRESS.cardSave]).toEqual(['/api/v1/customer/card/setup', '/api/v1/customer/card'])
    // What each sends is all its contract takes (a strict object: a body naming a customer would be refused).
    expect(customerCardSetupInputSchema.safeParse(JSON.parse(String(calls[0]?.[1].body))).success).toBe(true)
    expect(customerCardSaveInputSchema.safeParse(JSON.parse(String(calls[1]?.[1].body))).success).toBe(true)
    expect(customerCardSaveInputSchema.safeParse({ setupIntentId: 'seti_story1', customerId: 'someone-else' }).success).toBe(false)
  })

  it('W92h: the card’s refusals as the Worker gives them: the switch off (501) on either press; not found (404), not confirmed, not reusable and try again (409) on the save; an answer it can’t read, or a fault, is no answer', async () => {
    const off = refusal('ACCOUNT_PATH_OFF', 'raw', { reason: 'switched_off', message: 'Sorry, we can’t make this change online right now. Please try again later.', kinds: ['customer_cards'] })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(off), { status: 501 })))
    const switchedOff = { kind: 'refused', message: 'Sorry, we can’t make this change online right now. Please try again later.', reason: 'switched_off', field: null }
    expect(await ACCOUNT_WRITES.cardSetup('t', 'k-0000000000000001')).toEqual(switchedOff)
    expect(await ACCOUNT_WRITES.cardSave('t', 'k-0000000000000002', 'seti_1')).toEqual(switchedOff)
    const refusals: [number, string, string, string][] = [
      [404, 'NOT_FOUND', 'card_not_found', 'We couldn’t find that card. Nothing has changed. Please try again.'],
      [409, 'CONFLICT', 'not_confirmed', 'We couldn’t confirm this card with your bank, so it hasn’t been saved. Please try again, or use a different card.'],
      [409, 'CONFLICT', 'not_reusable', 'This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.'],
      [409, 'CONFLICT', 'try_again', 'We couldn’t save your card just now. Nothing has changed. Please try again.'],
      // W92i2 (the batch 3 review's S2): too many tries (429) is a definite refusal, in the Worker's words, on either press.
      [429, 'RATE_LIMITED', 'too_many_tries', 'Too many tries. Please wait a minute and try again.'],
    ]
    for (const [status, code, reason, message] of refusals) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal(code, 'raw', { reason, message })), { status })))
      expect(await ACCOUNT_WRITES.cardSave('t', 'k-0000000000000003', 'seti_1'), reason).toEqual({ kind: 'refused', message, reason, field: null })
    }
    expect(await ACCOUNT_WRITES.cardSetup('t', 'k-0000000000000008')).toEqual(CARD_TOO_MANY_TRIES)
    // A card-save with no client secret, a saved card with no last four: nothing the page can read.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { id: 'seti_1' } }), { status: 200 })))
    expect(await ACCOUNT_WRITES.cardSetup('t', 'k-0000000000000004')).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { card: { brand: 'visa' }, confirming: null } }), { status: 200 })))
    expect(await ACCOUNT_WRITES.cardSave('t', 'k-0000000000000005', 'seti_1')).toEqual({ kind: 'no_answer' })
    // The save committed with no answer (INTERNAL), or the connection dropped: no answer, the key kept.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal('INTERNAL', 'Something went wrong.', null)), { status: 500 })))
    expect(await ACCOUNT_WRITES.cardSave('t', 'k-0000000000000006', 'seti_1')).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await ACCOUNT_WRITES.cardSetup('t', 'k-0000000000000007')).toEqual({ kind: 'no_answer' })
  })

  it('W92i: the failed renewal’s quote is a GET with the login and no key; the payment posts its key and the figures shown, as they came; each to its membership’s own address; neither names a customer', async () => {
    const answers: unknown[] = [PAY_QUOTE, PAID, PAID_NEW_CARD]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.paymentRetryQuote('login-token', 'membership/1')).toEqual({ kind: 'done', answer: PAY_QUOTE })
    expect(await ACCOUNT_WRITES.paymentRetry('login-token', 'press-key-0000000001', 'membership/1', { amount: '45.00', card: { brand: 'visa', last4: '1234' } })).toEqual({ kind: 'done', answer: PAID })
    expect(await ACCOUNT_WRITES.paymentRetry('login-token', 'press-key-0000000002', 'membership/1', { amount: '44.12', card: { brand: null, last4: '4444' } })).toEqual({ kind: 'done', answer: PAID_NEW_CARD })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers, init.cache])).toEqual([
      ['/api/v1/customer/memberships/membership%2F1/retry-payment/quote', undefined, undefined, { authorization: 'Bearer login-token' }, 'no-store'],
      [
        '/api/v1/customer/memberships/membership%2F1/retry-payment',
        'POST',
        '{"confirmed":{"amount":"45.00","card":{"brand":"visa","last4":"1234"}}}',
        { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' },
        'no-store',
      ],
      [
        '/api/v1/customer/memberships/membership%2F1/retry-payment',
        'POST',
        '{"confirmed":{"amount":"44.12","card":{"brand":null,"last4":"4444"}}}',
        { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000002' },
        'no-store',
      ],
    ])
    expect([ACCOUNT_WRITE_ADDRESS.paymentRetryQuote('m'), ACCOUNT_WRITE_ADDRESS.paymentRetry('m')]).toEqual(['/api/v1/customer/memberships/m/retry-payment/quote', '/api/v1/customer/memberships/m/retry-payment'])
    // What the press sends is all its contract takes (a strict object: a body naming a customer, or a card's Stripe id, would be refused).
    for (const sent of [calls[1], calls[2]]) expect(customerPaymentRetryInputSchema.safeParse(JSON.parse(String(sent?.[1].body))).success).toBe(true)
    expect(customerPaymentRetryInputSchema.safeParse({ confirmed: { amount: '45.00', card: { brand: 'visa', last4: '1234' } }, customerId: 'someone-else' }).success).toBe(false)
    expect(customerPaymentRetryInputSchema.safeParse({ confirmed: { amount: '45.00', card: { brand: 'visa', last4: '1234', paymentMethodId: 'pm_1' } } }).success).toBe(false)
  })

  it('W92i: the payment’s refusals as the Worker gives them: the switch off (501) and not found (404) on the quote and the press; the figures changed (409, with the quote); the bank’s no and its wanting to confirm (402); a fault, or an answer it can’t read, is no answer', async () => {
    const off = refusal('ACCOUNT_PATH_OFF', 'raw', { reason: 'switched_off', message: 'Sorry, we can’t take this payment online right now. Please try again later, or get in touch and we’ll help.', kinds: ['customer_payments'] })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(off), { status: 501 })))
    expect(await ACCOUNT_WRITES.paymentRetryQuote('t', 'm')).toEqual(PAYMENTS_OFF)
    expect(await ACCOUNT_WRITES.paymentRetry('t', 'k-0000000000000001', 'm', { amount: '45.00', card: { brand: 'visa', last4: '1234' } })).toEqual(PAYMENTS_OFF)
    const missing = refusal('NOT_FOUND', 'We couldn’t find that membership.', { reason: 'membership_not_found', message: 'We couldn’t find that membership.' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(missing), { status: 404 })))
    expect(await ACCOUNT_WRITES.paymentRetryQuote('t', 'm')).toEqual(PAY_NOT_FOUND)
    const changed = refusal('CONFLICT', 'raw', { reason: 'figures_changed', message: 'This payment has changed since you opened this. Please check it and try again.', quote: PAY_QUOTE_PENCE })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(changed), { status: 409 })))
    expect(await ACCOUNT_WRITES.paymentRetry('t', 'k-0000000000000002', 'm', { amount: '45.00', card: { brand: 'visa', last4: '1234' } })).toEqual(PAY_FIGURES_CHANGED)
    const byStatus: [number, string, { kind: 'refused'; message: string; reason: string; field: string | null }][] = [
      [402, 'PAYMENT_FAILED', PAY_DECLINED],
      [402, 'PAYMENT_NEEDS_AUTHENTICATION', PAY_BANK_CONFIRMATION],
      [409, 'CONFLICT', PAY_TRY_AGAIN],
      // W92i2 (the batch 3 review's S2): too many tries (429) is a definite refusal, in the Worker's words.
      [429, 'RATE_LIMITED', PAY_TOO_MANY_TRIES],
    ]
    for (const [status, code, sample] of byStatus) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal(code, 'raw', { reason: sample.reason, message: sample.message })), { status })))
      expect(await ACCOUNT_WRITES.paymentRetry('t', 'k-0000000000000003', 'm', { amount: '45.00', card: { brand: 'visa', last4: '1234' } }), sample.reason).toEqual(sample)
    }
    // A quote with a Stripe id in it, a payment with no membership named: nothing the page can read.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { ...PAY_QUOTE, invoiceId: 'in_1' } }), { status: 200 })))
    expect(await ACCOUNT_WRITES.paymentRetryQuote('t', 'm')).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { amount: '45.00' } }), { status: 200 })))
    expect(await ACCOUNT_WRITES.paymentRetry('t', 'k-0000000000000004', 'm', { amount: '45.00', card: { brand: 'visa', last4: '1234' } })).toEqual({ kind: 'no_answer' })
    // The press committed with no answer (INTERNAL), or the connection dropped: no answer, the key kept.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal('INTERNAL', 'Something went wrong.', null)), { status: 500 })))
    expect(await ACCOUNT_WRITES.paymentRetry('t', 'k-0000000000000005', 'm', { amount: '45.00', card: { brand: 'visa', last4: '1234' } })).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await ACCOUNT_WRITES.paymentRetryQuote('t', 'm')).toEqual({ kind: 'no_answer' })
  })

  it('W92k: a change’s payment is asked about with the login and nothing else: no key (it is safe twice), no amount and no customer, at its own address', async () => {
    const answers: unknown[] = [CHANGE_PAID, CHANGE_CONFIRMING, CHANGE_NOT_PAID]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('login-token', 'pending/1')).toEqual({ kind: 'done', answer: CHANGE_PAID })
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('login-token', 'pending/1')).toEqual({ kind: 'done', answer: CHANGE_CONFIRMING })
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('login-token', 'pending/1')).toEqual({ kind: 'done', answer: CHANGE_NOT_PAID })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    for (const [address, init] of calls) {
      expect([address, init.method, init.body, init.headers, init.cache]).toEqual(['/api/v1/customer/booking-payments/pending%2F1/finish', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token' }, 'no-store'])
    }
  })

  it('W92k: its refusals as the Worker gives them: someone else’s payment is one that isn’t there (404); a fault, a login it won’t take, or an answer it can’t read says nothing of the payment', async () => {
    const missing = refusal('NOT_FOUND', 'raw', { reason: 'payment_not_found', message: 'We couldn’t find that payment.' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(missing), { status: 404 })))
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('t', 'p')).toEqual({ kind: 'refused', message: 'We couldn’t find that payment.', reason: 'payment_not_found', field: null })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal('UNAUTHENTICATED', 'raw', null)), { status: 401 })))
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('t', 'p')).toEqual({ kind: 'signed_out' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal('INTERNAL', 'Something went wrong.', null)), { status: 500 })))
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('t', 'p')).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { pendingId: 'p', status: 'succeeded' } }), { status: 200 })))
    expect(await ACCOUNT_WRITES.bookingPaymentFinish('t', 'p')).toEqual({ kind: 'no_answer' })
  })

  it('W92lmn: add-ons and a guest, a quote and a press each: the quotes with the login and no key, the presses with theirs; each to its booking’s own address, naming no customer', async () => {
    const answers: unknown[] = [ADD_ONS_QUOTE, CHANGE_HELD, GUEST_QUOTE, CHANGE_MADE]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const ask = { storeCredit: null, giftCard: null }
    const pay = { ...ask, payWith: 'card' as const, confirmed: { amountDue: '15.00', toPay: '15.00' } }
    const addOns = [{ addOn: 'towel-one', quantity: 1 }]
    const guest = { name: 'Ann Test', email: 'ann@gmail.com', over18: true }
    expect(await ACCOUNT_WRITES.bookingAddOnsQuote('login-token', 'booking/1', { addOns, pay: ask })).toEqual({ kind: 'done', answer: ADD_ONS_QUOTE })
    expect(await ACCOUNT_WRITES.bookingAddOns('login-token', 'press-key-0000000001', 'booking/1', { addOns, credits: 0, pay })).toEqual({ kind: 'done', answer: CHANGE_HELD })
    expect(await ACCOUNT_WRITES.bookingGuestQuote('login-token', 'booking/1', { pay: ask })).toEqual({ kind: 'done', answer: GUEST_QUOTE })
    expect(await ACCOUNT_WRITES.bookingGuest('login-token', 'press-key-0000000002', 'booking/1', { ...guest, pay })).toEqual({ kind: 'done', answer: CHANGE_MADE })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    const login = { 'content-type': 'application/json', authorization: 'Bearer login-token' }
    expect(calls.map(([address, init]) => [address, init.method, JSON.parse(String(init.body)), init.headers, init.cache])).toEqual([
      ['/api/v1/customer/bookings/booking%2F1/addons/quote', 'POST', { addOns, pay: ask }, login, 'no-store'],
      ['/api/v1/customer/bookings/booking%2F1/addons', 'POST', { addOns, credits: 0, pay }, { ...login, 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
      ['/api/v1/customer/bookings/booking%2F1/guests/quote', 'POST', { pay: ask }, login, 'no-store'],
      ['/api/v1/customer/bookings/booking%2F1/guests', 'POST', { ...guest, pay }, { ...login, 'idempotency-key': 'press-key-0000000002' }, 'no-store'],
    ])
  })

  it('W92m: a move, a quote and a press: the quote with the login and no key, the press with its key and what the quote said of store credit and their session credit; nothing else said of it', async () => {
    const answers: unknown[] = [MOVE_QUOTE, CHANGE_HELD]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const session = '00000000-0000-4000-8000-0000000000a1'
    const ask = { storeCredit: null, giftCard: null }
    const pay = { ...ask, payWith: 'card' as const, confirmed: { amountDue: '5.00', toPay: '5.00' } }
    const agreed = { storeCreditBack: '0.00', credit: { kind: 'session' as const, outcome: 'kept' as const } }
    expect(await ACCOUNT_WRITES.bookingMoveQuote('login-token', 'booking/1', { session, pay: ask })).toEqual({ kind: 'done', answer: MOVE_QUOTE })
    expect(await ACCOUNT_WRITES.bookingMove('login-token', 'press-key-0000000001', 'booking/1', { session, ...agreed, pay })).toEqual({ kind: 'done', answer: CHANGE_HELD })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    const login = { 'content-type': 'application/json', authorization: 'Bearer login-token' }
    expect(calls.map(([address, init]) => [address, init.method, JSON.parse(String(init.body)), init.headers, init.cache])).toEqual([
      ['/api/v1/customer/bookings/booking%2F1/move/quote', 'POST', { session, pay: ask }, login, 'no-store'],
      ['/api/v1/customer/bookings/booking%2F1/move', 'POST', { session, ...agreed, pay }, { ...login, 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
    ])
    // Refused as the Worker says it; “nothing was saved” (500 with a reason) is a refusal, any other fault no answer.
    const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
    answer(409, refusal('CONFLICT', 'raw', { reason: MOVE_ONE_PER_DAY.reason, message: MOVE_ONE_PER_DAY.message }))
    expect(await ACCOUNT_WRITES.bookingMoveQuote('t', 'b', { session, pay: ask })).toEqual(MOVE_ONE_PER_DAY)
    answer(500, refusal('INTERNAL', 'raw', { reason: 'move_not_saved', message: 'Something went wrong and your booking wasn’t moved. You haven’t been charged. Please try again.' }))
    expect(await ACCOUNT_WRITES.bookingMove('t', 'k-0000000000000002', 'b', { session, ...agreed, pay })).toMatchObject({ kind: 'refused', reason: 'move_not_saved' })
    answer(500, refusal('INTERNAL', 'Something went wrong.', null))
    expect(await ACCOUNT_WRITES.bookingMove('t', 'k-0000000000000003', 'b', { session, ...agreed, pay })).toEqual({ kind: 'no_answer' })
    // Another route's answer can't be read as this one's.
    answer(200, { ok: true, data: GUEST_QUOTE })
    expect(await ACCOUNT_WRITES.bookingMoveQuote('t', 'b', { session, pay: ask })).toEqual({ kind: 'no_answer' })
  })

  it('W92n: paying for a Payment needed booking, a quote and a press: the quote with the login and no key, the press with its key and how it is paid; no price of the page’s own', async () => {
    const answers: unknown[] = [SETTLE_QUOTE, CHANGE_HELD]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const ask = { storeCredit: '5.00', giftCard: null }
    const pay = { ...ask, payWith: 'card' as const, confirmed: { amountDue: '15.00', toPay: '10.00' } }
    expect(await ACCOUNT_WRITES.bookingSettleQuote('login-token', 'booking/1', { pay: ask })).toEqual({ kind: 'done', answer: SETTLE_QUOTE })
    expect(await ACCOUNT_WRITES.bookingSettle('login-token', 'press-key-0000000001', 'booking/1', { pay })).toEqual({ kind: 'done', answer: CHANGE_HELD })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    const login = { 'content-type': 'application/json', authorization: 'Bearer login-token' }
    expect(calls.map(([address, init]) => [address, init.method, JSON.parse(String(init.body)), init.headers, init.cache])).toEqual([
      ['/api/v1/customer/bookings/booking%2F1/settle/quote', 'POST', { pay: ask }, login, 'no-store'],
      ['/api/v1/customer/bookings/booking%2F1/settle', 'POST', { pay }, { ...login, 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
    ])
    // Refused as the Worker says it; “nothing was saved” (500 with a reason) is a refusal, any other fault no answer.
    const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
    answer(409, refusal('CONFLICT', 'raw', { reason: SETTLE_TOO_LATE.reason, message: SETTLE_TOO_LATE.message }))
    expect(await ACCOUNT_WRITES.bookingSettleQuote('t', 'b', { pay: ask })).toEqual(SETTLE_TOO_LATE)
    answer(500, refusal('INTERNAL', 'raw', { reason: 'settle_not_saved', message: 'Something went wrong and your booking wasn’t paid for. You haven’t been charged. Please try again.' }))
    expect(await ACCOUNT_WRITES.bookingSettle('t', 'k-0000000000000002', 'b', { pay })).toMatchObject({ kind: 'refused', reason: 'settle_not_saved' })
    answer(500, refusal('INTERNAL', 'Something went wrong.', null))
    expect(await ACCOUNT_WRITES.bookingSettle('t', 'k-0000000000000003', 'b', { pay })).toEqual({ kind: 'no_answer' })
    // Another route's answer can't be read as this one's.
    answer(200, { ok: true, data: MOVE_QUOTE })
    expect(await ACCOUNT_WRITES.bookingSettleQuote('t', 'b', { pay: ask })).toEqual({ kind: 'no_answer' })
  })

  it('W92lmn: their refusals as the Worker gives them: in its words with its reason and the field it names; “nothing was saved” (500 with a reason) is a refusal; any other fault is no answer', async () => {
    const pay = { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } }
    const guest = { name: 'Ann Test', email: 'ann@gmail.com', over18: true, pay }
    const answers = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
    answers(409, refusal('CONFLICT', 'raw', { reason: SESSION_FULL.reason, message: SESSION_FULL.message }))
    expect(await ACCOUNT_WRITES.bookingGuestQuote('t', 'b', { pay: { storeCredit: null, giftCard: null } })).toEqual(SESSION_FULL)
    answers(400, refusal('VALIDATION', 'raw', { reason: 'required', message: 'Enter an email address.' }, 'email'))
    expect(await ACCOUNT_WRITES.bookingGuest('t', 'k-0000000000000001', 'b', guest)).toEqual({ kind: 'refused', message: 'Enter an email address.', reason: 'required', field: 'email' })
    answers(500, refusal('INTERNAL', 'raw', { reason: 'add_guest_not_saved', message: 'Something went wrong and nothing was added. You haven’t been charged. Please try again.' }))
    expect(await ACCOUNT_WRITES.bookingAddOns('t', 'k-0000000000000002', 'b', { addOns: [{ addOn: 'towel-one', quantity: 1 }], credits: 0, pay })).toMatchObject({ kind: 'refused', reason: 'add_guest_not_saved' })
    answers(500, refusal('INTERNAL', 'Something went wrong.', null))
    expect(await ACCOUNT_WRITES.bookingAddOns('t', 'k-0000000000000003', 'b', { addOns: [{ addOn: 'towel-one', quantity: 1 }], credits: 0, pay })).toEqual({ kind: 'no_answer' })
    // An answer that isn't the route's own (here a quote where the press's answer belongs) can't be read.
    answers(200, { ok: true, data: ADD_ONS_QUOTE })
    expect(await ACCOUNT_WRITES.bookingAddOns('t', 'k-0000000000000004', 'b', { addOns: [{ addOn: 'towel-one', quantity: 1 }], credits: 0, pay })).toEqual({ kind: 'no_answer' })
  })

  it('W92o: Close my account: what closing would do is a GET with the login and no key; the code and the close are presses with theirs, the close with the code typed and what the page showed; nothing names a customer', async () => {
    const answers: unknown[] = [CLOSE_QUOTE, { expiresAt: '2099-01-01T09:10:00+00:00', againAt: '2099-01-01T09:01:00+00:00' }, { closed: true }]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const confirmed = { passes: [{ passId: 'pass-all-access', sessionsLeft: 3 }] }
    expect(await ACCOUNT_WRITES.closeQuote('login-token')).toEqual({ kind: 'done', answer: CLOSE_QUOTE })
    expect(await ACCOUNT_WRITES.closeCode('login-token', 'press-key-0000000001')).toEqual(CODE_SENT)
    expect(await ACCOUNT_WRITES.close('login-token', 'press-key-0000000002', { code: '123456', confirmed })).toEqual(CLOSED)
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    const login = { 'content-type': 'application/json', authorization: 'Bearer login-token' }
    expect(calls.map(([address, init]) => [address, init.method, init.body === undefined ? undefined : JSON.parse(String(init.body)), init.headers, init.cache])).toEqual([
      ['/api/v1/customer/close', undefined, undefined, { authorization: 'Bearer login-token' }, 'no-store'],
      ['/api/v1/customer/close/code', 'POST', {}, { ...login, 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
      ['/api/v1/customer/close', 'POST', { code: '123456', confirmed }, { ...login, 'idempotency-key': 'press-key-0000000002' }, 'no-store'],
    ])
    // The Worker's own contracts take them as they go (strict: anything more would be refused).
    expect(accountCloseCodeInputSchema.safeParse(JSON.parse(String(calls[1]?.[1].body))).success).toBe(true)
    expect(accountCloseInputSchema.safeParse(JSON.parse(String(calls[2]?.[1].body))).success).toBe(true)
  })

  it('W92o: their refusals as the Worker gives them: something to sort out, the seven days after a change of email (WQ254), or figures changed, with the quote as it now stands; the code’s own by its field; too soon (429); the switch off (501); a fault, or an answer it can’t read, is no answer', async () => {
    const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
    const input = { code: '123456', confirmed: { passes: [] } }
    for (const now of [CLOSE_NOW_BLOCKED, CLOSE_EMAIL_CHANGED]) {
      answer(409, refusal('CONFLICT', 'raw', { reason: now.reason, message: now.message, quote: now.quote }))
      expect(await ACCOUNT_WRITES.closeCode('t', 'k-0000000000000001')).toEqual(now)
      expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000002', input)).toEqual(now)
    }
    answer(409, refusal('CONFLICT', 'raw', { reason: CLOSE_FIGURES_CHANGED.reason, message: CLOSE_FIGURES_CHANGED.message, quote: CLOSE_FIGURES_CHANGED.quote }))
    expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000003', input)).toEqual(CLOSE_FIGURES_CHANGED)
    answer(400, refusal('VALIDATION', 'raw', { reason: CODE_WRONG.reason, message: CODE_WRONG.message }, 'code'))
    expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000004', input)).toEqual(CODE_WRONG)
    answer(429, refusal('RATE_LIMITED', 'raw', { reason: CODES_ALL_SENT.reason, message: CODES_ALL_SENT.message, againAt: '2026-11-10T10:00:00+00:00' }))
    expect(await ACCOUNT_WRITES.closeCode('t', 'k-0000000000000005')).toEqual(CODES_ALL_SENT)
    answer(501, refusal('ACCOUNT_PATH_OFF', 'raw', { reason: 'switched_off', message: CLOSE_OFF.message, kinds: ['customer_close'] }))
    expect(await ACCOUNT_WRITES.closeQuote('t')).toEqual(CLOSE_OFF)
    answer(500, refusal('INTERNAL', 'Something went wrong.', null))
    expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000006', input)).toEqual({ kind: 'no_answer' })
    // Anything but "closed" isn't read as a close.
    answer(200, { ok: true, data: { closed: false } })
    expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000007', input)).toEqual({ kind: 'no_answer' })
    answer(403, refusal('CUSTOMER_NOT_LINKED', 'raw', null))
    expect(await ACCOUNT_WRITES.close('t', 'k-0000000000000007', input)).toEqual({ kind: 'signed_out', notLinked: true })
  })

  it('W92o: Download my data: whether a copy is on its way is a GET with the login and no key; asking for one is a press with its key and nothing in its body (it goes to the account’s own address, never one the page names)', async () => {
    const answers: unknown[] = [COPY_SENT, COPY_ASKED]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.exportState('login-token')).toEqual({ kind: 'done', answer: COPY_SENT })
    expect(await ACCOUNT_WRITES.exportData('login-token', 'press-key-0000000001')).toEqual({ kind: 'done', answer: COPY_ASKED })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers, init.cache])).toEqual([
      ['/api/v1/customer/export', undefined, undefined, { authorization: 'Bearer login-token' }, 'no-store'],
      ['/api/v1/customer/export', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
    ])
    expect(accountExportInputSchema.safeParse(JSON.parse(String(calls[1]?.[1].body))).success).toBe(true)
    const soon = refusal('RATE_LIMITED', 'raw', { reason: COPY_TOO_SOON.reason, message: COPY_TOO_SOON.message, againAt: '2026-11-10T10:00:00+00:00' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(soon), { status: 429 })))
    expect(await ACCOUNT_WRITES.exportData('t', 'k-0000000000000002')).toEqual(COPY_TOO_SOON)
    const changed = refusal('CONFLICT', 'raw', { reason: COPY_EMAIL_CHANGED.reason, message: COPY_EMAIL_CHANGED.message })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(changed), { status: 409 })))
    expect(await ACCOUNT_WRITES.exportData('t', 'k-0000000000000003')).toEqual(COPY_EMAIL_CHANGED)
  })

  it('no answer when the fetch fails or its body isn’t JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    const shown = { firstName: 'Bob', lastName: 'Test', phone: '' }
    expect(await ACCOUNT_WRITES.details('t', 'k-0000000000000001', { ...shown, seen: shown })).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })))
    const seen = { emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true }
    expect(await ACCOUNT_WRITES.preferences('t', 'k-0000000000000001', { emailNews: true, textMessages: false, bookingReminders: true, seen })).toEqual({ kind: 'no_answer' })
  })
})
