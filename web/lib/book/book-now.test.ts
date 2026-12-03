import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BagCheckoutAnswer, BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'

import { bookNowWay, confirmationAddress, CUSTOMER_ORDERS, placeBookNow } from './book-now'

// W90a2 (WQ149): the booking panel's Book now asks the Worker which way it goes and never decides itself.

const LINE = { session: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', people: 1, addOns: [{ addOn: 'towel', quantity: 1 }] }

const answerWith = (bookNow: BagCheckoutAnswer['bookNow'] | null, toPay = '0.00', total = '0.00'): BagQuoteOutput => ({
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: { creditsUsed: { sessions: 1 }, subtotal: total, postage: null, promoDiscount: '0.00', total },
  problems: [],
  ...(bookNow
    ? {
        checkout: {
          contact: { nameNeeded: false, dateOfBirthNeeded: false },
          delivery: { choice: false, posted: false, collected: false, addressRequired: false, options: [] },
          membershipOffer: { show: false },
          credits: { membership: null, sessionPass: null, addOns: null },
          storeCredit: null,
          codes: [],
          giftCardsUsed: '0.00',
          toPay,
          cardNeeded: false,
          savedCard: null,
          membershipTerms: null,
          fields: [],
          ticks: { safety: true, eventWaiver: false },
          eventWaivers: [],
          bookNow,
        },
      }
    : {}),
})

afterEach(() => vi.unstubAllGlobals())

describe('which way Book now goes: the Worker\'s `bookNow`, never the panel\'s guess', () => {
  it('signed out: the checkout, with nothing asked', async () => {
    const ask = vi.fn()
    expect(await bookNowWay(LINE, null, ask)).toEqual({ kind: 'checkout' })
    expect(ask).not.toHaveBeenCalled()
  })

  it('signed in: the customer\'s checkout quote for the booking alone; `direct` is the order with the figures it showed', async () => {
    const ask = vi.fn(async () => answerWith('direct'))
    const way = await bookNowWay(LINE, 'token-1', ask)
    const asked: BagQuoteInput = { mode: 'checkout', bookings: [{ lineId: 'book-now', ...LINE }] }
    expect(ask).toHaveBeenCalledWith(asked, 'token-1')
    expect(way).toEqual({ kind: 'direct', body: { bookings: asked.bookings, bookNow: true, agreed: { terms: false }, confirmed: { amountDue: '0.00', toPay: '0.00' } } })
  })

  it('`checkout`, no checkout answer, or no answer at all: the checkout', async () => {
    expect(await bookNowWay(LINE, 't', async () => answerWith('checkout'))).toEqual({ kind: 'checkout' })
    expect(await bookNowWay(LINE, 't', async () => answerWith(null))).toEqual({ kind: 'checkout' })
    expect(await bookNowWay(LINE, 't', async () => null)).toEqual({ kind: 'checkout' })
  })

  it('the confirmation page is the order\'s own address (url-map 11.1)', () => {
    expect(confirmationAddress('5c1d2e3f-0000-4000-8000-000000000001')).toBe('/checkout/confirmation/5c1d2e3f-0000-4000-8000-000000000001')
  })
})

describe('the press: the customer\'s order route, one key per press', () => {
  const body = { bookings: [{ lineId: 'book-now', ...LINE }], bookNow: true as const, agreed: { terms: false }, confirmed: { amountDue: '0.00', toPay: '0.00' } }
  const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }))

  it('sends the press key, the login and Turnstile\'s token; paid is booked', async () => {
    const fetched = reply(200, { ok: true, data: { orderId: 'o1', orderNumber: 'PAD-10050', status: 'paid', payment: null } })
    vi.stubGlobal('fetch', fetched)
    expect(await placeBookNow(body, 'key-0123456789abcdef', 'token-1', 'turnstile-1')).toEqual({ kind: 'booked', orderId: 'o1' })
    const [address, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    expect([address, init.method, init.headers]).toEqual([
      CUSTOMER_ORDERS,
      'POST',
      { 'content-type': 'application/json', authorization: 'Bearer token-1', 'idempotency-key': 'key-0123456789abcdef', 'turnstile-token': 'turnstile-1' },
    ])
    expect(JSON.parse(String(init.body))).toEqual(body)
  })

  it('a refusal in the Worker\'s words (checkout_needed, total_changed, switched off at 501): refused, so the checkout', async () => {
    for (const [status, reason] of [
      [409, 'checkout_needed'],
      [409, 'total_changed'],
      [501, 'switched_off'],
      [403, 'security_check'],
    ] as const) {
      vi.stubGlobal('fetch', reply(status, { ok: false, error: { code: 'X', message: 'm', details: { reason, message: 'm' } } }))
      expect(await placeBookNow(body, 'k', 't', null), reason).toEqual({ kind: 'refused' })
    }
  })

  it('no answer, a fault, or a press still running: no answer (the same press is sent again under the same key)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await placeBookNow(body, 'k', 't', null)).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', reply(500, { ok: false, error: { code: 'INTERNAL', message: 'x' } }))
    expect(await placeBookNow(body, 'k', 't', null)).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', reply(409, { ok: false, error: { code: 'CONFLICT', message: 'x', details: { reason: 'still_working', message: 'x' } } }))
    expect(await placeBookNow(body, 'k', 't', null)).toEqual({ kind: 'no_answer' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })))
    expect(await placeBookNow(body, 'k', 't', null)).toEqual({ kind: 'no_answer' })
  })
})
