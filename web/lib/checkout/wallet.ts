import type { BagCheckoutAnswer } from '@/contracts/bag'

import type { PayWith } from './form'
import type { RecurringRequest } from './payment-seam'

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
 * The way to pay the page goes by. A wallet is that only while its own button can be drawn: on a device that has it
 * (WQ128; W90d2, WQ175: `here.wallets`, the wallets Stripe has said this device can pay with, which are the only ones
 * offered) and, once a card is asked for, with a figure for its sheet. Otherwise it is the customer's usual way (their
 * saved card, or a card typed in), so Pay Now is never left with nothing behind it.
 */
export function wayToPay(chosen: PayWith, usual: PayWith, here: { wallets: readonly PayWith[]; cardAsked: boolean; sheet: WalletFor | null }): PayWith {
  const wallet = chosen === 'apple_pay' || chosen === 'google_pay'
  return wallet && (!here.wallets.includes(chosen) || (here.cardAsked && here.sheet === null)) ? usual : chosen
}

/**
 * W90d2 (WQ175): the wallets this device can pay with, which are the only ones the page offers: what Stripe has said
 * is here (`said` null: it hasn't said yet, so none), less any whose own button it then drew nothing for. A wallet the
 * device hasn't is not drawn at all (it was greyed, with a line saying so, until WQ175).
 */
export function walletsOffered(said: { applePay: boolean; googlePay: boolean } | null, notDrawn: readonly PayWith[]): ('apple_pay' | 'google_pay')[] {
  if (said === null) return []
  return (['apple_pay', 'google_pay'] as const).filter((wallet) => (wallet === 'apple_pay' ? said.applePay : said.googlePay) && !notDrawn.includes(wallet))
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
