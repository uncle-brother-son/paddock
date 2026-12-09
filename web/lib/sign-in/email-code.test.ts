import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { emailCodeCheckedOf, emailCodeSentOf } from './email-code'

// W92j (Q-A6 / WQ238): what Supabase's answers to a change of the login's email mean to the site. The two calls are
// lib/sign-in/supabase.ts's (`updateUser({ email })`, which sends the code to the NEW address; `verifyOtp` with type
// `email_change`); how Supabase answers each was read from its own code (the W92j report, section 1).

describe("Supabase's answer to a change of the login's email being asked for (Send code, Resend code)", () => {
  const sent = (failure: Parameters<typeof emailCodeSentOf>[0], loginEmail: string | null = 'bob@gmail.com') => emailCodeSentOf(failure, loginEmail, 'bob.new@gmail.com')

  it('no refusal: a code is on its way to the new address; unless the login holds that address already (nothing is sent: the record is still to follow)', () => {
    expect([sent(null), sent(null, null)]).toEqual(['sent', 'sent'])
    expect([sent(null, 'bob.new@gmail.com'), sent(null, ' Bob.New@Gmail.com')]).toEqual(['already', 'already'])
  })

  it('another sign-in has the address (422 email_exists): taken', () => {
    expect(sent({ status: 422, code: 'email_exists', name: 'AuthApiError' })).toBe('taken')
  })

  it("asked again inside Supabase's own wait (429, or any of its rate limits): too soon", () => {
    expect([sent({ status: 429, code: 'over_email_send_rate_limit' }), sent({ status: 429 }), sent({ status: 400, code: 'over_request_rate_limit' })]).toEqual(['too_soon', 'too_soon', 'too_soon'])
  })

  it('no session in this browser, or one Supabase no longer takes: signed out', () => {
    expect([
      sent({ status: 400, name: 'AuthSessionMissingError' }),
      sent({ status: 401, code: 'no_authorization' }),
      sent({ status: 403, code: 'session_not_found' }),
      sent({ status: 403, code: 'bad_jwt' }),
      sent({ status: 403, code: 'session_expired' }),
    ]).toEqual(['signed_out', 'signed_out', 'signed_out', 'signed_out', 'signed_out'])
  })

  it("an address Supabase won't take as one: invalid; anything else (no answer, a fault, a refusal it has no words for) is a fault, and nothing is assumed", () => {
    expect([sent({ status: 400, code: 'validation_failed' }), sent({ status: 400, code: 'email_address_invalid' })]).toEqual(['invalid_email', 'invalid_email'])
    expect([sent({ status: 500, code: 'unexpected_failure' }), sent({}), sent({ status: 0, name: 'AuthRetryableFetchError' }), sent({ status: 400, code: 'email_address_not_authorized' }), sent({ status: 403, code: 'user_banned' })]).toEqual([
      'fault',
      'fault',
      'fault',
      'fault',
      'fault',
    ])
  })
})

describe("Supabase's answer to the code", () => {
  it('right, with the new session: confirmed; right with no session (Secure email change left on: a second code is still owed) is a fault, never a change', () => {
    expect([emailCodeCheckedOf(null, true), emailCodeCheckedOf(null, false)]).toEqual(['confirmed', 'fault'])
  })

  it('wrong, expired or used (403 otp_expired, any 4xx): wrong; too many tries (429): too soon; no answer or a fault: a fault', () => {
    expect([emailCodeCheckedOf({ status: 403, code: 'otp_expired' }, false), emailCodeCheckedOf({ status: 400, code: 'validation_failed' }, false), emailCodeCheckedOf({ status: 422 }, false)]).toEqual(['wrong', 'wrong', 'wrong'])
    expect(emailCodeCheckedOf({ status: 429, code: 'over_request_rate_limit' }, false)).toBe('too_soon')
    expect([emailCodeCheckedOf({ status: 500 }, false), emailCodeCheckedOf({}, false), emailCodeCheckedOf({ status: 0 }, false)]).toEqual(['fault', 'fault', 'fault'])
    // A refusal that still came with a session is a refusal.
    expect(emailCodeCheckedOf({ status: 403, code: 'otp_expired' }, true)).toBe('wrong')
  })
})

describe("the two calls to Supabase (lib/sign-in/supabase.ts, the only file that calls Supabase's auth from the browser)", () => {
  const calls = readFileSync(path.resolve(__dirname, 'supabase.ts'), 'utf8')

  it("the change is asked for with the address alone, and the code is confirmed against the NEW address as an email change; each answer is read by this file's readers", () => {
    expect(calls).toContain('auth.updateUser({ email: email.trim() })')
    expect(calls).toContain("auth.verifyOtp({ email: newEmail.trim(), token: code, type: 'email_change' })")
    expect(calls).toContain('return emailCodeSentOf(error, data.user?.email, email)')
    expect(calls).toContain('return emailCodeCheckedOf(error, Boolean(data.session))')
  })

  it('Supabase is asked to change nothing else about the login, and no other file asks it for a change of email', () => {
    expect(calls.match(/auth\.updateUser\(/g)).toHaveLength(1)
    expect(calls).not.toMatch(/updateUser\(\{[^}]*(password|phone|data)/)
  })
})
