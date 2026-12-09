import { afterEach, describe, expect, it, vi } from 'vitest'

import { EMAIL_CHECKED, EMAIL_INVALID, EMAIL_OFF, EMAIL_SAME, EMAIL_SYNCED, EMAIL_SYNCED_ALREADY, EMAIL_TAKEN, EMAIL_TAKEN_AFTER_CODE, EMAIL_TOO_MANY_TRIES, EMAIL_TRY_AGAIN } from '@/components/account/sample-writes'
import { customerEmailCheckInputSchema, customerEmailSyncInputSchema } from '@/contracts/customer-account'

import { afterEmailCheck, afterEmailCodeSent, afterEmailSync, codeStillStands } from './email-change'
import { ACCOUNT_DETAILS_COPY, ACCOUNT_EMAIL_COPY as COPY } from './words'
import { ACCOUNT_WRITE_ADDRESS, ACCOUNT_WRITES } from './writes'

// W92j: Change email on the website (Q-A6 / WQ238). What the popup does with each answer: the Worker's to its check
// (before a code is sent) and to its sync (once the code is confirmed), and Supabase's to the two calls between them
// (a change of the login's email asked for, which sends the code to the NEW address; the code confirmed: what each of
// its answers means is lib/sign-in/email-code.test.ts's). The Worker's own answers, read the same way, are tied in
// server/rules/customer/email-change.test.ts.

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('what the popup does next', () => {
  it("after the Worker's check: a code is asked for, for the address as the record would hold it; a refusal in the Worker's words under the field; a login it won't take closes the popup; no answer is said, and nothing is asked of Supabase", () => {
    expect(afterEmailCheck({ kind: 'done', answer: EMAIL_CHECKED })).toEqual({ then: 'send', email: 'bob.new@gmail.com' })
    for (const refusal of [EMAIL_TAKEN, EMAIL_SAME, EMAIL_INVALID, EMAIL_OFF, EMAIL_TOO_MANY_TRIES]) expect(afterEmailCheck(refusal)).toEqual({ then: 'refused', words: refusal.message })
    expect(afterEmailCheck({ kind: 'signed_out' })).toEqual({ then: 'gone' })
    expect([afterEmailCheck({ kind: 'no_answer' }), afterEmailCheck({ kind: 'stuck' })]).toEqual([
      { then: 'refused', words: COPY.sendFault },
      { then: 'refused', words: COPY.sendFault },
    ])
  })

  it('after a code is asked for: the code step; the sync at once when the login has the address already; the popup closed when signed out; else why not, in words', () => {
    expect(afterEmailCodeSent('sent')).toEqual({ then: 'code' })
    expect(afterEmailCodeSent('already')).toEqual({ then: 'sync' })
    expect(afterEmailCodeSent('signed_out')).toEqual({ then: 'gone' })
    expect([afterEmailCodeSent('taken'), afterEmailCodeSent('too_soon'), afterEmailCodeSent('invalid_email'), afterEmailCodeSent('fault')]).toEqual([
      { then: 'refused', words: COPY.taken },
      { then: 'refused', words: COPY.tooSoon },
      { then: 'refused', words: COPY.invalid },
      { then: 'refused', words: COPY.sendFault },
    ])
  })

  it('Send code pressed again for the address the last code went to, inside the wait: that code still stands (back to the code step, no words); for another address, or with no code sent, it is too soon', () => {
    expect(codeStillStands('too_soon', ' Bob.New@gmail.com', 'bob.new@gmail.com')).toBe(true)
    expect([codeStillStands('too_soon', 'bob.other@gmail.com', 'bob.new@gmail.com'), codeStillStands('too_soon', 'bob.new@gmail.com', null), codeStillStands('fault', 'bob.new@gmail.com', 'bob.new@gmail.com')]).toEqual([false, false, false])
  })

  it("after the sync: changed, with the address the record now holds (whether this press wrote it or a sign-in's mend got there first); a login it won't take closes the popup", () => {
    expect(afterEmailSync({ kind: 'done', answer: EMAIL_SYNCED })).toEqual({ then: 'changed', email: 'bob.new@gmail.com' })
    expect(afterEmailSync({ kind: 'done', answer: EMAIL_SYNCED_ALREADY })).toEqual({ then: 'changed', email: 'bob.new@gmail.com' })
    expect(afterEmailSync({ kind: 'signed_out' })).toEqual({ then: 'gone' })
  })

  it("after the sync, refused or not answered: the Worker's words (or the page's, for no answer) with Try again; no Try again when another account holds the address, or it can't be held (pressing again changes nothing)", () => {
    expect(afterEmailSync(EMAIL_TAKEN_AFTER_CODE)).toEqual({ then: 'finish', words: EMAIL_TAKEN_AFTER_CODE.message, again: false })
    expect(afterEmailSync({ ...EMAIL_INVALID, field: null })).toEqual({ then: 'finish', words: EMAIL_INVALID.message, again: false })
    for (const refusal of [EMAIL_OFF, EMAIL_TOO_MANY_TRIES, EMAIL_TRY_AGAIN]) expect(afterEmailSync(refusal)).toEqual({ then: 'finish', words: refusal.message, again: true })
    expect([afterEmailSync({ kind: 'no_answer' }), afterEmailSync({ kind: 'stuck' })]).toEqual([
      { then: 'finish', words: COPY.syncNoAnswer, again: true },
      { then: 'finish', words: COPY.syncNoAnswer, again: true },
    ])
  })
})

describe('the two presses (ACCOUNT_WRITES)', () => {
  it('the check sends the address as typed with the login and no key; the sync sends nothing but its key: the address is never sent to be written, and neither names a customer', async () => {
    const answers: unknown[] = [EMAIL_CHECKED, EMAIL_SYNCED]
    const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: answers.shift() }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_WRITES.emailCheck('login-token', ' Bob.New@Gmail.com ')).toEqual({ kind: 'done', answer: EMAIL_CHECKED })
    expect(await ACCOUNT_WRITES.emailSync('login-token', 'press-key-0000000001')).toEqual({ kind: 'done', answer: EMAIL_SYNCED })
    const calls = fetched.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([address, init]) => [address, init.method, init.body, init.headers, init.cache])).toEqual([
      ['/api/v1/customer/email/check', 'POST', '{"email":" Bob.New@Gmail.com "}', { 'content-type': 'application/json', authorization: 'Bearer login-token' }, 'no-store'],
      ['/api/v1/customer/email/sync', 'POST', '{}', { 'content-type': 'application/json', authorization: 'Bearer login-token', 'idempotency-key': 'press-key-0000000001' }, 'no-store'],
    ])
    expect([ACCOUNT_WRITE_ADDRESS.emailCheck, ACCOUNT_WRITE_ADDRESS.emailSync]).toEqual(['/api/v1/customer/email/check', '/api/v1/customer/email/sync'])
    // What each sends is all its contract takes (strict objects: a sync naming an address or a customer would be refused).
    expect(customerEmailCheckInputSchema.safeParse(JSON.parse(String(calls[0]?.[1].body))).success).toBe(true)
    expect(customerEmailSyncInputSchema.safeParse(JSON.parse(String(calls[1]?.[1].body))).success).toBe(true)
    expect([customerEmailSyncInputSchema.safeParse({ email: 'bob.new@gmail.com' }).success, customerEmailSyncInputSchema.safeParse({ customerId: 'someone-else' }).success]).toEqual([false, false])
  })

  it('the refusals as the Worker gives them: taken (409, under the field), the switch off (501), too many tries (429); a fault, or an answer it can’t read, is no answer', async () => {
    const refusal = (code: string, details: Record<string, unknown>, field?: string) => ({ ok: false, error: { code, message: 'raw', ...(field ? { field } : {}), details } })
    const answers: [number, unknown][] = [
      [409, refusal('CONFLICT', { reason: 'email_taken', message: EMAIL_TAKEN.message }, 'email')],
      [501, refusal('ACCOUNT_PATH_OFF', { reason: 'switched_off', message: EMAIL_OFF.message, kinds: ['customer_email'] })],
      [429, refusal('RATE_LIMITED', { reason: 'too_many_tries', message: EMAIL_TOO_MANY_TRIES.message })],
      [500, { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong.' } }],
      [200, { ok: true, data: { email: 'bob.new@gmail.com' } }],
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const [status, body] = answers.shift() ?? [500, null]
        return new Response(JSON.stringify(body), { status })
      })
    )
    expect(await ACCOUNT_WRITES.emailCheck('t', 'olive@gmail.com')).toEqual(EMAIL_TAKEN)
    expect(await ACCOUNT_WRITES.emailCheck('t', 'bob.new@gmail.com')).toEqual(EMAIL_OFF)
    expect(await ACCOUNT_WRITES.emailSync('t', 'k-0000000000000001')).toEqual(EMAIL_TOO_MANY_TRIES)
    expect(await ACCOUNT_WRITES.emailSync('t', 'k-0000000000000002')).toEqual({ kind: 'no_answer' })
    // The sync's answer without `changed` is not its contract's: nothing is taken from it.
    expect(await ACCOUNT_WRITES.emailSync('t', 'k-0000000000000003')).toEqual({ kind: 'no_answer' })
  })
})

describe('the words', () => {
  it("are Figma's where Figma draws them (the new email popup 1180:23962; the code popup 1399:38299, 1180:24087; the email's note, 1080:11245), with the site's apostrophes", () => {
    expect([COPY.title, COPY.intro, COPY.newEmail, COPY.sendCode, COPY.cancel]).toEqual([
      'Change email',
      'Enter your new email address. We’ll send a 6-digit code to it to confirm the change.',
      'New email address',
      'Send code',
      'Cancel',
    ])
    expect([COPY.codeTitle, COPY.sentTo('bob.new@gmail.com'), COPY.change, COPY.resend, COPY.codeNote]).toEqual([
      'Check your email',
      'Sent to bob.new@gmail.com',
      'Change',
      'Resend code',
      'Your email changes once the code is confirmed. Until then, keep using your current email to sign in.',
    ])
    expect(ACCOUNT_DETAILS_COPY.emailNote).toBe('If you change your email, we’ll send a 6-digit code to the new address to confirm it.')
    expect(COPY.updated).toBe('Email updated')
  })

  it('W92j2 (WQ246): a stuck email change is told in the draft words, "contact us" going to the Contact page', () => {
    expect(`${COPY.stuck.before}${COPY.stuck.link}${COPY.stuck.after}`).toBe('We couldn’t finish changing your email. Please contact us.')
    expect(COPY.stuck.link).toBe('contact us')
    expect(COPY.contactAddress).toBe('/contact')
  })

  it('every sentence is plain and curly-quoted, and names nothing of ours', () => {
    const words = Object.values(COPY).map((one) => (typeof one === 'function' ? one('bob.new@gmail.com') : typeof one === 'object' ? `${one.before}${one.link}${one.after}` : one))
    for (const one of words) expect(one, one).not.toMatch(/'|Stripe|Supabase|Worker|token|customer/i)
  })
})
