import { afterEach, describe, expect, it, vi } from 'vitest'

import { CONTACT_LIMITS, contactMessageInputSchema } from '@/contracts/contact'

import { CONTACT_ADDRESS, CONTACT_COPY, contactErrors, contactMessage, failedWords, firstNameOf, NO_CONTACT_FIELDS, sendContactMessage, sentWords, type ContactFields } from './form'

// Brief W102: the Contact page's form on the page: what each field says when it is wrong, what is sent, and what came
// back. What the Worker refuses is server/rules/contact/messages.test.ts.

const FILLED: ContactFields = { name: 'Bob Test', email: 'bob@example.com', mobile: '', subject: 'bookings', orderNumber: '', message: 'Can I bring a towel?' }
const SENT = { key: 'press-key-0000000001', turnstile: 'a-token' }

describe('what each field says (the brief’s words)', () => {
  it('an empty form: the four that are needed, and nothing for the two that are optional', () => {
    expect(contactErrors(NO_CONTACT_FIELDS)).toEqual({
      name: 'Please enter your name.',
      email: 'Please enter a valid email address.',
      subject: 'Please choose a subject.',
      message: 'Please write a message.',
    })
  })

  it('filled in: nothing, with the optional fields empty or not', () => {
    expect(contactErrors(FILLED)).toEqual({})
    expect(contactErrors({ ...FILLED, mobile: '07700 900123', orderNumber: 'PAD-10482' })).toEqual({})
  })

  it.each([
    ['name', { name: '   ' }],
    ['email', { email: 'bob' }],
    ['email', { email: 'bob@example' }],
    ['email', { email: 'bob smith@example.com' }],
    ['email', { email: 'a@example.com, b@example.com' }],
    ['subject', { subject: '' as const }],
    ['message', { message: ' \n ' }],
  ])('%s alone, when only it is wrong (%j)', (field, wrong) => {
    expect(Object.keys(contactErrors({ ...FILLED, ...wrong }))).toEqual([field])
  })

  it('an email with a space either side of it is fine: it is sent without them', () => {
    expect(contactErrors({ ...FILLED, email: ' bob@example.com ' })).toEqual({})
    expect(contactMessage({ ...FILLED, email: ' bob@example.com ' }).email).toBe('bob@example.com')
  })
})

describe('what is sent', () => {
  it('each field without the spaces round it; an optional field left empty is not sent at all', () => {
    expect(contactMessage({ ...FILLED, name: ' Bob Test ', mobile: '  ', message: ' Hello \n\nthere ' })).toEqual({ name: 'Bob Test', email: 'bob@example.com', subject: 'bookings', message: 'Hello \n\nthere' })
    expect(contactMessage({ ...FILLED, mobile: ' 07700 900123 ', orderNumber: ' PAD-10482 ' })).toMatchObject({ mobile: '07700 900123', orderNumber: 'PAD-10482' })
  })

  it('the Worker takes whatever the page lets through, and the longest each field can hold', () => {
    const longest: ContactFields = {
      ...FILLED,
      name: 'n'.repeat(CONTACT_LIMITS.name),
      mobile: '0'.repeat(CONTACT_LIMITS.mobile),
      orderNumber: 'P'.repeat(CONTACT_LIMITS.orderNumber),
      message: 'm'.repeat(CONTACT_LIMITS.message),
    }
    for (const fields of [FILLED, longest]) {
      expect(contactErrors(fields)).toEqual({})
      expect(contactMessageInputSchema.parse(contactMessage(fields))).toEqual(contactMessage(fields))
    }
    expect(CONTACT_LIMITS.orderNumber).toBe(40)
    expect(contactMessageInputSchema.safeParse(contactMessage({ ...FILLED, orderNumber: 'P'.repeat(41) })).success).toBe(false)
  })
})

describe('the words after Send', () => {
  it('thanks them by their first name', () => {
    expect(firstNameOf('  Bob   Test ')).toBe('Bob')
    expect(CONTACT_COPY.thanks('Bob')).toBe('Thanks, Bob.')
  })

  it('sent: their email, and the club’s phone for a booking in the next 24 hours', () => {
    const words = sentWords({ email: 'bob@example.com', phone: '07484754422' })
    expect(`${words.reply}${words.call}${words.phone}${words.end}`).toBe(
      "We've got your message and will reply to bob@example.com within two working days. If it's about a booking in the next 24 hours, please call us on 07484754422."
    )
    // No phone in Site settings: nothing about calling.
    const none = sentWords({ email: 'bob@example.com', phone: null })
    expect([none.reply, none.call, none.phone, none.end]).toEqual(["We've got your message and will reply to bob@example.com within two working days.", '', '', ''])
  })

  it('not sent: try again, or the club’s email when Site settings has one', () => {
    const words = failedWords('info@example.com')
    expect(`${words.start}${words.email}${words.end}`).toBe("Sorry, your message didn't send. Please try again, or email us at info@example.com.")
    const none = failedWords(null)
    expect(`${none.start}${none.email}${none.end}`).toBe("Sorry, your message didn't send. Please try again.")
  })
})

describe('the press', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answering = (status: number, body: unknown) => {
    const asked = vi.fn<(address: string, asked: RequestInit) => Promise<Response>>(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
    vi.stubGlobal('fetch', asked)
    return asked
  }

  it('goes to the Worker with its press key and Turnstile’s token in their headers, and never in an address', async () => {
    const asked = answering(200, { ok: true, data: { sent: true } })
    expect(await sendContactMessage(contactMessage(FILLED), SENT)).toBe('sent')
    expect(asked).toHaveBeenCalledTimes(1)
    const [address, options] = asked.mock.calls[0]!
    expect([address, CONTACT_ADDRESS]).toEqual(['/api/v1/shop/contact', '/api/v1/shop/contact'])
    expect(options).toMatchObject({ method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'idempotency-key': SENT.key, 'turnstile-token': SENT.turnstile } })
    expect(JSON.parse(String(options.body))).toEqual(contactMessage(FILLED))
    // Never a time limit on a write.
    expect(options.signal).toBeUndefined()
  })

  it.each([
    ['the limit', 429, { ok: false, error: { code: 'RATE_LIMITED', message: 'x', details: { reason: 'too_many_tries' } } }],
    ['Turnstile', 403, { ok: false, error: { code: 'FORBIDDEN', message: 'x', details: { reason: 'security_check' } } }],
    ['a field', 400, { ok: false, error: { code: 'VALIDATION', message: 'x' } }],
    ['a press given up on', 409, { ok: false, error: { code: 'CONFLICT', message: 'x', details: { reason: 'key_stuck' } } }],
  ])('a definite refusal (%s): nothing was saved, so the next press is a new one', async (_why, status, body) => {
    answering(status, body)
    expect(await sendContactMessage(contactMessage(FILLED), SENT)).toBe('refused')
  })

  it.each([
    ['a fault', 500, { ok: false, error: { code: 'INTERNAL', message: 'x' } }],
    ['a page that is not the Worker’s', 502, '<html>'],
    ['still working on this press', 409, { ok: false, error: { code: 'CONFLICT', message: 'x', details: { reason: 'still_working' } } }],
    ['an answer that says nothing', 200, { ok: true, data: {} }],
  ])('no answer (%s): it may have been saved, so the same press can be sent again', async (_why, status, body) => {
    answering(status, body)
    expect(await sendContactMessage(contactMessage(FILLED), SENT)).toBe('no_answer')
  })

  it('no connection: no answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))))
    expect(await sendContactMessage(contactMessage(FILLED), SENT)).toBe('no_answer')
  })
})
