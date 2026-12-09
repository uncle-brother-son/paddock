import { sameAddress } from './address'

// W92j (Q-A6 / WQ238): what Supabase's answers to a change of the login's email mean (lib/sign-in/supabase.ts makes
// the two calls; a test reads these with no Supabase). Supabase changes the SIGN-IN's address by its own email change:
// asked for the change (`updateUser({ email })`), it sends one 6-digit code to the NEW address, and changes nothing
// until that code is confirmed (`verifyOtp`, type `email_change`). Its package is loaded only by lib/supabase/, so its
// errors are read by their status, code and name.

/** A failure of Supabase's client. */
export type AuthFailure = { status?: unknown; code?: unknown; name?: unknown } | null

const statusOf = (failure: NonNullable<AuthFailure>): number | null => (typeof failure.status === 'number' ? failure.status : null)
const codeOf = (failure: NonNullable<AuthFailure>): string => (typeof failure.code === 'string' ? failure.code : '')
/** Supabase answered with a refusal (4xx), rather than could not be reached or failed (none, or 5xx). */
const refused = (status: number | null): boolean => status !== null && status >= 400 && status < 500

/** Supabase's codes for a session it no longer takes. */
const SESSION_GONE: ReadonlySet<string> = new Set(['no_authorization', 'bad_jwt', 'session_not_found', 'session_expired', 'refresh_token_not_found', 'refresh_token_already_used', 'user_not_found'])
/** Its codes for something that can't be an email address. */
const NOT_AN_ADDRESS: ReadonlySet<string> = new Set(['validation_failed', 'email_address_invalid'])

/**
 * What asking Supabase to change the login's email came to (Send code and Resend code are the same call):
 * - `sent`: a code is on its way to the new address (asked again, a new code is sent and the one before stops working);
 * - `already`: the login holds that address already, so nothing is sent: only the customer's record is still to follow;
 * - `taken`: another sign-in has the address (422 `email_exists`);
 * - `too_soon`: Supabase's own wait between codes (429; 60 seconds by default);
 * - `invalid_email`: Supabase won't take it as an address;
 * - `signed_out`: no session in this browser, or one Supabase no longer takes;
 * - `fault`: no answer, or one the page has no words for: nothing is assumed.
 */
export type EmailCodeSent = 'sent' | 'already' | 'taken' | 'too_soon' | 'invalid_email' | 'signed_out' | 'fault'

/** `loginEmail`: the address Supabase's answer gives for the login (still the old one while a change waits for its code); `asked`: the one asked for. */
export function emailCodeSentOf(failure: AuthFailure, loginEmail: string | null | undefined, asked: string): EmailCodeSent {
  if (!failure) return sameAddress(loginEmail, asked) ? 'already' : 'sent'
  const [status, code] = [statusOf(failure), codeOf(failure)]
  if (failure.name === 'AuthSessionMissingError' || status === 401 || SESSION_GONE.has(code)) return 'signed_out'
  if (code === 'email_exists') return 'taken'
  if (status === 429 || code.includes('rate_limit')) return 'too_soon'
  if (refused(status) && NOT_AN_ADDRESS.has(code)) return 'invalid_email'
  return 'fault'
}

/**
 * What the code came to: `confirmed` (the login has the new address, and this browser its new session); `wrong` (wrong,
 * expired or used: Supabase says all three alike, 403 `otp_expired`); `too_soon` (its limit on tries); `fault`. Right
 * with no session is a fault, never a change: Supabase's "Secure email change" left on asks for a second code, sent to
 * the old address, which the popup doesn't take (WQ238: one code, to the new address).
 */
export type EmailCodeChecked = 'confirmed' | 'wrong' | 'too_soon' | 'fault'

export function emailCodeCheckedOf(failure: AuthFailure, hasSession: boolean): EmailCodeChecked {
  if (!failure) return hasSession ? 'confirmed' : 'fault'
  const status = statusOf(failure)
  if (status === 429) return 'too_soon'
  return refused(status) ? 'wrong' : 'fault'
}
