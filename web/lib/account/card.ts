import type { CustomerCardSaveOutput, CustomerMembership } from '@/contracts/customer-account'
import { londonToday } from '@/lib/book/book'
import type { RecurringRequest } from '@/lib/checkout/payment-seam'
import { MEMBERSHIP_ADDRESS, penceOf, type WalletFor } from '@/lib/checkout/wallet'

import { ACCOUNT_CARD_COPY as WORDS } from './words'
import type { AccountWrite, AccountWrites } from './writes'

// W92h: Update card and Add card (Figma 02 Designs - Stage 1: Update card 1399:38281, on a phone 1177:20641; Add card
// 1399:38309, 1180:24257), the popup's own rules: which popup it is, what its two presses are and when the second is
// sent again as it was, what Apple Pay is told of a member's renewals, and what the page says once the card is saved.
// The card's fields and the wallets are the checkout's (components/modules/checkout/PaymentMethods.tsx); the rule the
// card is saved by is the Worker's (server/rules/customer/card.ts). No payment is taken by any of it (Q45).

/** Add card (no card is saved: G14) or Update card (one is). */
export type CardPopupMode = 'add' | 'update'

/**
 * The popup's words for its mode: its title, the line under it (Update card's only), its button, the line a chosen
 * wallet shows above the wallet's own button, and its toast. Every word that says what the popup does is here, so a
 * mode that does more (W92i, WQ224: "Save card and pay £45.00" on a failed renewal) gives its own.
 */
export type CardPopupWords = { title: string; line: string | null; save: string; walletLine: (wallet: string) => string; saved: string }

export function cardPopupWords(mode: CardPopupMode): CardPopupWords {
  const shared = { save: WORDS.save, walletLine: WORDS.walletLine }
  return mode === 'add' ? { title: WORDS.addTitle, line: null, ...shared, saved: WORDS.added } : { title: WORDS.updateTitle, line: WORDS.updateLine, ...shared, saved: WORDS.replaced }
}

/** The popup's two presses (lib/account/writes.ts): a story gives its own. */
export type CardCalls = Pick<AccountWrites, 'cardSetup' | 'cardSave'>

/** The presses' names, for their keys (lib/account/writes.ts, `PressKeys`): each its own. */
export const CARD_PRESS = { setup: 'card-setup', save: 'card-save' } as const

/** What a wallet's sheet is for here: only saving the card (nothing is paid). */
export const CARD_SHEET: WalletFor = { mode: 'setup', amount: 0, toPay: '0.00' }

/**
 * The first press's key is kept after no answer, so the same press sent again gets the Worker's own answer (the same
 * card-save). The Worker forgets the client secret it answered 15 minutes after the press (server/http/idempotency.ts),
 * and from then on that key could only ever answer nothing the page can read. So a kept key is used for ten minutes;
 * after that a press is a new one (a second card-save changes nothing: no card is saved until one is confirmed and sent).
 */
export const SETUP_KEY_LIFE_MS = 10 * 60_000

/** Which try of the first press this is (`attempt`), and when its key was first sent (null: not sent yet, or answered). */
export type SetupTry = { attempt: number; askedAt: number | null }

export const FIRST_SETUP_TRY: SetupTry = { attempt: 0, askedAt: null }

/** The try a press made at `now` (the clock's, unless given) belongs to: the one before it, until its key is too old to use. */
export function setupTryAt(last: SetupTry, now: number = Date.now()): SetupTry {
  if (last.askedAt === null) return { attempt: last.attempt, askedAt: now }
  return now - last.askedAt > SETUP_KEY_LIFE_MS ? { attempt: last.attempt + 1, askedAt: now } : last
}

/** Once the Worker has answered the first press (its key is let go), the next is a new press whatever the time. */
export const setupAnswered = (last: SetupTry): SetupTry => ({ attempt: last.attempt, askedAt: null })

/**
 * Whether the card-save Stripe confirmed is kept for the next press, which then sends only the save again (never the
 * card to Stripe a second time): after no answer (the save may have gone through: sent again with its key, the Worker
 * answers what it did), and after a refusal that says nothing against the card-save itself (the Worker couldn't read
 * Stripe or the save was rolled back, `try_again`; the switch is off). Any other refusal (not this customer's, not
 * confirmed, a card that can't be charged later, one the route layer gives) ends it: the next press starts a new one.
 */
export function keepsCardSave(result: AccountWrite<unknown>): boolean {
  if (result.kind === 'done') return false
  if (result.kind !== 'refused') return true
  return result.reason === 'try_again' || result.reason === 'switched_off'
}

/**
 * Apple Pay's recurring request for a member (log 14; as the checkout asks it when a membership is bought,
 * lib/checkout/wallet.ts): the membership whose next payment comes soonest, its plan's name, what it costs each month or
 * year and from when, so Apple gives a card that stays good for the renewals. Null when no membership still running has
 * a next payment the page can read (not a member, or one set to end with no payment left). A day already gone by (a
 * renewal that failed and is still owed) is given as today: Apple is told of payments still to come.
 */
export function cardRecurringOf(memberships: readonly CustomerMembership[], origin: string, today: string = londonToday()): RecurringRequest | null {
  const next = memberships
    .flatMap((membership) => {
      const payment = membership.status === 'ended' ? null : membership.nextPayment
      const amount = payment ? penceOf(payment.amount) : null
      if (!payment || amount === null || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(payment.on)) return []
      return [{ description: membership.name, amount, every: membership.billing === 'yearly' ? ('year' as const) : ('month' as const), on: payment.on }]
    })
    .sort((one, other) => (one.on < other.on ? -1 : one.on > other.on ? 1 : 0))[0]
  if (!next) return null
  return { description: next.description, amount: next.amount, every: next.every, from: next.on < today ? today : next.on, manageAt: `${origin}${MEMBERSHIP_ADDRESS}` }
}

/**
 * The toast once the card is saved: "Card replaced" (drawn), "Card added" (not drawn); and the Worker's words after it
 * when a membership's renewals couldn't be moved to the card yet (`confirming`: the automatic check sends it again).
 */
export function cardSavedToast(mode: CardPopupMode, saved: CustomerCardSaveOutput): string {
  const words = cardPopupWords(mode).saved
  return saved.confirming ? WORDS.withConfirming(words, saved.confirming.message) : words
}
