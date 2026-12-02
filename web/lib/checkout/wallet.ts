import type { BagCheckoutAnswer } from '@/contracts/bag'

import type { PayWith } from './form'
import type { RecurringRequest, WalletKind } from './payment-seam'

// W90b (WQ128; W89d "What W90b must know" 1 and 3): what Stripe's wallet button is given from the checkout quote. The
// wallet's sheet shows the figure the card pays, so it is the Worker's own (`checkout.toPay`), written in pence as
// Stripe takes it: the same figure digit for digit, never a sum. With a membership and nothing to pay today the card
// is only saved (the Worker answers a SetupIntent), and with a membership Apple Pay is asked for a recurring payment.

/**
 * Money text as the Worker gives it ("36.50") in pence (3650), digit for digit: no arithmetic, so nothing can round.
 * Null for anything that isn't pounds and two pence figures.
 */
export function penceOf(money: string): number | null {
  if (!/^\d{1,7}\.\d{2}$/.test(money)) return null
  return Number.parseInt(money.replace('.', ''), 10)
}

/** What the wallet's sheet is for: a payment of the figure the card pays, or (nothing to pay today) only saving the card. */
export type WalletFor = { mode: 'payment'; amount: number; toPay: string } | { mode: 'setup'; amount: 0; toPay: string }

/**
 * Null: no wallet button (nothing is asked of a card, or the figure can't be read). A membership with nothing to pay
 * today still needs its card (`cardNeeded`): the wallet only saves it.
 */
export function walletFor(checkout: Pick<BagCheckoutAnswer, 'toPay' | 'cardNeeded' | 'membershipTerms'>): WalletFor | null {
  if (!checkout.cardNeeded) return null
  const amount = penceOf(checkout.toPay)
  if (amount === null) return null
  if (amount > 0) return { mode: 'payment', amount, toPay: checkout.toPay }
  return checkout.membershipTerms ? { mode: 'setup', amount: 0, toPay: checkout.toPay } : null
}

/**
 * WQ153 (Wayne, 1 Dec): a membership with nothing to pay today. A card is still asked for (`cardNeeded`), and only
 * saved for the renewals (the Worker answers a SetupIntent): the button reads JOIN NOW, whichever way the card is given.
 */
export function cardSaveOnly(checkout: Pick<BagCheckoutAnswer, 'toPay' | 'cardNeeded' | 'membershipTerms'>): boolean {
  return checkout.cardNeeded && checkout.membershipTerms !== null && penceOf(checkout.toPay) === 0
}

/**
 * The way to pay the page goes by. A wallet is that only while its own button says it is here: on a device that has
 * it (WQ128; W90d2, WQ175; W90d3: `here.wallets`, the wallets whose own button says so, which are the only ones
 * offered) and, once a card is asked for, with a figure for its sheet. Otherwise it is the customer's usual way (their
 * saved card, or a card typed in), so Pay Now is never left with nothing behind it.
 */
export function wayToPay(chosen: PayWith, usual: PayWith, here: { wallets: readonly PayWith[]; cardAsked: boolean; sheet: WalletFor | null }): PayWith {
  const wallet = chosen === 'apple_pay' || chosen === 'google_pay'
  return wallet && (!here.wallets.includes(chosen) || (here.cardAsked && here.sheet === null)) ? usual : chosen
}

/** The two wallets, in the order the page offers them (as Figma draws: Apple Pay, then Google Pay). */
export const WALLETS = ['apple_pay', 'google_pay'] as const satisfies readonly WalletKind[]

/**
 * W90d3: what each wallet's own button has last said of itself (the seam's `onShown`): true, its wallet can be used
 * here; false, it can't, or its button, on show, drew nothing. A wallet with no entry hasn't said yet.
 */
export type WalletsSaid = Readonly<Partial<Record<WalletKind, boolean>>>

/**
 * The wallets the page offers (W90d2, WQ175: a wallet the device can't pay with is not drawn at all). W90d3: those
 * whose own button says it is here, and no others: none until its button has said so (nothing is offered on another
 * element's word, which is how Apple Pay came to be chosen with no button), and not one whose button has since said no.
 */
export function walletsOffered(said: WalletsSaid): WalletKind[] {
  return WALLETS.filter((wallet) => said[wallet] === true)
}

/** Where a customer manages their membership (docs/url-map.md), which Apple Pay shows beside the recurring payment. */
export const MEMBERSHIP_ADDRESS = '/account/membership'

/**
 * Apple Pay's recurring request for the membership being bought: the plan's name, what it costs each month or year,
 * and when it first renews (the Worker's `membershipTerms`). Null with no membership, or figures that can't be read.
 */
export function recurringFor(terms: BagCheckoutAnswer['membershipTerms'], planName: string | null, origin: string): RecurringRequest | null {
  if (!terms || !planName) return null
  const amount = penceOf(terms.recurring)
  if (amount === null || !/^\d{4}-\d{2}-\d{2}$/.test(terms.renewsFrom)) return null
  return { description: planName, amount, every: terms.billing === 'yearly' ? 'year' : 'month', from: terms.renewsFrom, manageAt: `${origin}${MEMBERSHIP_ADDRESS}` }
}
