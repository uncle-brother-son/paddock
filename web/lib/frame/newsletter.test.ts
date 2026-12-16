import { afterEach, describe, expect, it, vi } from 'vitest'

import { looksLikeEmail, NEWSLETTER_INVALID_EMAIL, NEWSLETTER_NO_ANSWER, NEWSLETTER_NOT_SET_UP, subscribeToNewsletter } from './newsletter'

// Brief W106: the footer's sign-up as the page sends it, and what each of the Worker's answers says under the field.

const PRESS = { key: 'a-press-key-of-its-own', turnstile: 'a-token' }
afterEach(() => vi.unstubAllGlobals())
const answering = (status: number, body: unknown) => {
  const asked = vi.fn<(address: string, asked: RequestInit) => Promise<Response>>(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', asked)
  return asked
}
const refusal = (code: string, message: string, reason?: string) => ({ ok: false, error: { code, message, ...(reason ? { details: { reason, message } } : {}) } })

describe('what is an email address', () => {
  it.each(['', 'bob', 'bob@', 'bob@example', '@example.com', 'bob @example.com'])('%j is not one', (value) => expect(looksLikeEmail(value)).toBe(false))
  it('spaces round one are let through', () => expect(looksLikeEmail('  bob@example.co.uk ')).toBe(true))
})

describe('the press', () => {
  it('goes to the Worker and nowhere else, with its key and Turnstile’s token in their headers, and the address never in the page’s address', async () => {
    const asked = answering(200, { ok: true, data: { signedUp: true } })
    expect(await subscribeToNewsletter(' bob@example.com ', PRESS)).toEqual({ ok: true })
    expect(asked).toHaveBeenCalledTimes(1)
    const [address, options] = asked.mock.calls[0]!
    expect(address).toBe('/api/v1/shop/newsletter')
    expect(options).toMatchObject({ method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'idempotency-key': PRESS.key, 'turnstile-token': PRESS.turnstile } })
    expect(JSON.parse(String(options.body))).toEqual({ email: 'bob@example.com' })
    // Never a time limit on a write.
    expect(options.signal).toBeUndefined()
  })

  it.each([
    ['an address the Worker doesn’t take', 400, refusal('VALIDATION', 'email: Invalid string'), NEWSLETTER_INVALID_EMAIL],
    ['one Klaviyo will never take', 400, refusal('VALIDATION', 'x', 'details_needed'), NEWSLETTER_INVALID_EMAIL],
    ['not set up', 501, refusal('ORDER_PATH_OFF', 'x', 'switched_off'), NEWSLETTER_NOT_SET_UP],
    ['too many', 429, refusal('RATE_LIMITED', 'The Worker’s words.', 'too_many_tries'), 'The Worker’s words.'],
    ['Turnstile', 403, refusal('FORBIDDEN', 'The Worker’s words.', 'security_check'), 'The Worker’s words.'],
    ['a press given up on', 409, refusal('CONFLICT', 'x', 'key_stuck'), NEWSLETTER_NO_ANSWER],
  ])('%s: its words, and the next press is a new one', async (_what, status, body, message) => {
    answering(status, body)
    expect(await subscribeToNewsletter('bob@example.com', PRESS)).toEqual({ ok: false, message })
  })

  it.each([
    ['a fault', 500, refusal('INTERNAL', 'Something broke at line 4')],
    ['a page that isn’t the Worker’s', 502, '<html>'],
    ['still working on this press', 409, refusal('CONFLICT', 'x', 'still_working')],
    ['an answer that says nothing', 200, { ok: true, data: {} }],
  ])('no answer (%s): the same press may be sent again', async (_what, status, body) => {
    answering(status, body)
    expect(await subscribeToNewsletter('bob@example.com', PRESS)).toEqual({ ok: false, message: NEWSLETTER_NO_ANSWER, again: true })
  })

  it('no connection: no answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))))
    expect(await subscribeToNewsletter('bob@example.com', PRESS)).toEqual({ ok: false, message: NEWSLETTER_NO_ANSWER, again: true })
  })
})
