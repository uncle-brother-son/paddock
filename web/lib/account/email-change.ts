import type { CustomerEmailCheckOutput, CustomerEmailSyncOutput } from '@/contracts/customer-account'
import { sameAddress } from '@/lib/sign-in/address'
import type { EmailCodeChecked, EmailCodeSent } from '@/lib/sign-in/email-code'

import { ACCOUNT_EMAIL_COPY as COPY } from './words'
import type { AccountWrite } from './writes'

// W92j: Change email (Q-A6 / WQ238), the popup's own decisions (components/account/EmailChangePopup.tsx).
//
// Who changes what: Supabase changes the SIGN-IN's address, by its own email change. The page asks for the change,
// Supabase sends one 6-digit code to the NEW address, and the page confirms it, which gives this browser a new session
// whose token carries the new address (lib/sign-in/supabase.ts; what each of Supabase's answers means is
// lib/sign-in/email-code.ts). The Worker then makes the customer's record follow (POST email/sync: it reads the address
// from that token's login, never from the page), tells the OLD address, and gives the Stripe customer the new one.
// Before any code is sent the Worker is asked whether the address can be the account's (POST email/check). Nothing here
// decides who the customer is or what their address is: the page only says what each answer leads to.

/** The popup's two calls to Supabase (lib/sign-in/supabase.ts); a story gives its own. */
export type EmailChangeSeam = {
  /** Asks for the change: a code goes to the new address. Resend code is the same call. */
  send: (email: string) => Promise<EmailCodeSent>
  /** Confirms the code sent to the new address. */
  confirm: (email: string, code: string) => Promise<EmailCodeChecked>
}

/**
 * After the Worker's check (before Supabase is asked for anything): a code is asked for, for the address as the record
 * would hold it; or a refusal in the Worker's words (taken, their own already, not an address, switched off, too many
 * tries), shown under the field; a login the Worker won't take closes the popup (the frame asks them to sign in). No
 * answer is said in the page's words, and nothing is asked of Supabase.
 */
export type AfterEmailCheck = { then: 'send'; email: string } | { then: 'refused'; words: string } | { then: 'gone' }

export function afterEmailCheck(result: AccountWrite<CustomerEmailCheckOutput>): AfterEmailCheck {
  if (result.kind === 'done') return { then: 'send', email: result.answer.email }
  if (result.kind === 'refused') return { then: 'refused', words: result.message }
  if (result.kind === 'signed_out') return { then: 'gone' }
  return { then: 'refused', words: COPY.sendFault }
}

/**
 * After Supabase was asked for a code: the code step; the sync at once when the login has the address already (no code
 * is owed: only the record is behind); the popup closed when signed out; else why not, in the page's words.
 */
export type AfterEmailCodeSent = { then: 'code' } | { then: 'sync' } | { then: 'gone' } | { then: 'refused'; words: string }

export function afterEmailCodeSent(result: EmailCodeSent): AfterEmailCodeSent {
  if (result === 'sent') return { then: 'code' }
  if (result === 'already') return { then: 'sync' }
  if (result === 'signed_out') return { then: 'gone' }
  return { then: 'refused', words: result === 'taken' ? COPY.taken : result === 'too_soon' ? COPY.tooSoon : result === 'invalid_email' ? COPY.invalid : COPY.sendFault }
}

/**
 * Send code pressed again inside Supabase's wait, for the address the last code of this opening went to (back from the
 * code step by Change, with the address as it was): that code still stands, so the popup goes back to the code step
 * rather than saying to wait for a code they already have. `sentTo`: that address, or null when no code has been sent.
 */
export const codeStillStands = (result: EmailCodeSent, asked: string, sentTo: string | null): boolean => result === 'too_soon' && sameAddress(asked, sentTo)

/**
 * After the sync (the code is confirmed: the sign-in has the new address):
 * - `changed`: the record holds the address (whether this press wrote it or a sign-in's mend got there first);
 * - `gone`: a login the Worker won't take: the popup closes, and the frame asks them to sign in (the record is mended
 *   as they do, L-A16);
 * - `finish`: not done yet, with why: the Worker's words for a refusal, the page's for no answer. `again`: whether
 *   pressing again can change it (not when another account holds the address, or it can't be held: a person puts
 *   those right, as the Worker's words say).
 */
export type AfterEmailSync = { then: 'changed'; email: string } | { then: 'gone' } | { then: 'finish'; words: string; again: boolean }

const NEVER_AGAIN: ReadonlySet<string> = new Set(['email_taken', 'email_invalid'])

export function afterEmailSync(result: AccountWrite<CustomerEmailSyncOutput>): AfterEmailSync {
  if (result.kind === 'done') return { then: 'changed', email: result.answer.email }
  if (result.kind === 'signed_out') return { then: 'gone' }
  if (result.kind === 'refused') return { then: 'finish', words: result.message, again: !(result.reason !== null && NEVER_AGAIN.has(result.reason)) }
  return { then: 'finish', words: COPY.syncNoAnswer, again: true }
}
