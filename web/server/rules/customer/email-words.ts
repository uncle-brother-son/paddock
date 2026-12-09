// Brief W92j (Q-A6 / WQ238; the W92 account plan's R10): what Change email says when the Worker refuses a press. The
// customer's words, never staff's: drafted here, the lead and Wayne settle them on the preview (WQ139). Curly
// apostrophes, as the account's other words (words-apostrophes.test.ts holds this file to it). What Supabase refuses
// (a wrong or expired code, a code asked for again too soon) is worded on the page (lib/account/words.ts): it never
// reaches the Worker.
import 'server-only'
import { CUSTOMER_EMAIL_REFUSALS, type ApiErrorCode, type CustomerEmailRefusal, type CustomerEmailRefusalReason } from '@/contracts'
import { ApiError } from '@/server/http/errors'
import { fieldWords } from '@/server/rules/orders/checkout-words'
import { ACCOUNT_WORDS } from './account-words'

/** The reasons, as the contract has them (the test holds the two to each other). */
export const EMAIL_REFUSALS: readonly CustomerEmailRefusalReason[] = CUSTOMER_EMAIL_REFUSALS

export const CUSTOMER_EMAIL_WORDS = {
  /** `customer_email` off (L-A2): W92e's sentence. */
  switchedOff: ACCOUNT_WORDS.switchedOff,
  /** What was typed can't be an email address: the checkout's words for the same field. */
  invalid: fieldWords('invalid', 'email'),
  /** The address typed is the one the account has. */
  same: 'That’s the email address you already use.',
  /** Another customer holds the address. Never whose. Asked before any code is sent. */
  taken: 'That email address is already in use. Please use a different one.',
  /**
   * The same, found only once the code was confirmed (another customer took the address meanwhile): the sign-in has the
   * new address and the account's record the old one, which only the club can put right.
   */
  takenAfterCode: 'We couldn’t finish changing your email, because that address is already used by another account. Please get in touch and we’ll help.',
  /** The limiter (10 a minute an address): the card presses' sentence. */
  tooManyTries: 'Too many tries. Please wait a minute and try again.',
  /** The database rolled the change back: nothing was saved. */
  tryAgain: ACCOUNT_WORDS.tryAgain,
} as const

/**
 * A refusal in the website's words: its reason and words in `details` (contracts `customerEmailRefusalSchema`), and the
 * field it names. `logDetail`: what the Worker's log says of it, never the answer.
 */
export function emailRefusal(code: ApiErrorCode, reason: CustomerEmailRefusalReason, message: string, extras: { field?: string; kinds?: string[]; logDetail?: string } = {}): ApiError {
  const details: CustomerEmailRefusal = { reason, message, ...(extras.kinds ? { kinds: extras.kinds } : {}) }
  return new ApiError(code, message, { ...(extras.field !== undefined ? { field: extras.field } : {}), details, ...(extras.logDetail !== undefined ? { logDetail: extras.logDetail } : {}) })
}
