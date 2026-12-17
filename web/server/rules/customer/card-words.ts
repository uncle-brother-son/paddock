// Brief W92h (the W92 plan's 5.2 "W92h"; L-A2, R1): what the website says when Update card or Add card is refused, and
// when a membership couldn't be moved to the new card yet. The customer's words, never the desk's (no Stripe, no reader,
// no "tap", no ids). Drafts for Wayne (WQ139: none of these is drawn), with the site's apostrophes (’).
import 'server-only'
import type { ApiErrorCode, CustomerCardRefusal, CustomerCardRefusalReason } from '@/contracts'
import { pounds } from '@/lib/shop/money'
import { ApiError } from '@/server/http/errors'

export const CUSTOMER_CARD_WORDS = {
  /** `customer_cards` or `card_moves` off (L-A2): W92e's sentence. */
  switchedOff: 'Sorry, we can’t make this change online right now. Please try again later.',
  /**
   * W92i2 (the batch 3 review's S2): past the limit on card presses from one address (the routes' gates, before
   * anything is read). The checkout's sentence for its own limit, with the account's "Please". It says nothing of what
   * was or wasn't saved: this press did nothing, and the words stand whatever an earlier press did.
   */
  tooManyTries: 'Too many tries. Please wait a minute and try again.',
  /** The card-save isn't this customer's, or isn't there: the same words for both (R1, FB17). */
  notFound: 'We couldn’t find that card. Nothing has changed. Please try again.',
  /**
   * Stripe hasn't confirmed the card: the form never finished (its answer was lost on the way, the bank's own check
   * wasn't completed), or the bank said no. A plain refusal is said by the popup in the bank's words before the Worker
   * is asked, so these don't say the bank refused: mostly it was never asked.
   */
  notConfirmed: 'We couldn’t confirm this card with your bank, so it hasn’t been saved. Please try again, or use a different card.',
  /** The card can't be charged later (Stripe didn't keep it for that, or didn't attach it to the customer). */
  notReusable: 'This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.',
  /** Stripe couldn't be asked or read, or the database rolled the save back: nothing changed, and the next press is a new one. */
  tryAgain: 'We couldn’t save your card just now. Nothing has changed. Please try again.',
  /**
   * The card is saved, and a membership's renewals couldn't be moved to it yet: the automatic check sends it again.
   * W92g's sentence for the same state (WQ214: the first sentence only).
   */
  confirming: 'We’re confirming this with our payment provider.',
  /** W110 (draft for Wayne): the card is saved, and the bank declined the membership payment it was added for. */
  membershipDeclined: (amount: string): string => `Your bank declined your membership payment of ${pounds(amount)}, so it hasn’t been taken. Please try a different card.`,
} as const

/**
 * A card press's refusal in the website's words: its reason and words in `details` (contracts
 * `customerCardRefusalSchema`). `logDetail`: what the Worker's log says of it (Stripe's own words, an id), never the answer.
 */
export function cardRefusal(code: ApiErrorCode, reason: CustomerCardRefusalReason, message: string, extras: { kinds?: string[]; logDetail?: string } = {}): ApiError {
  const details: CustomerCardRefusal = { reason, message, ...(extras.kinds ? { kinds: extras.kinds } : {}) }
  return new ApiError(code, message, { details, ...(extras.logDetail !== undefined ? { logDetail: extras.logDetail } : {}) })
}
