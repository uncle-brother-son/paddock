// Brief W92lmn (WQ240, WQ245; R7, Q18, WQ115; the W92k review's item 2): how a signed-in customer pays for a change to a
// booking they have. The same for every change (add-ons, a guest): its quote asks `quoteChangePay` what their store
// credit and one gift card would take off what is due, and what that leaves for a card; its press comes back through
// `changePaySent`, which turns the figures they were shown into what the change's rule takes (bookings/add-guest.ts).
//
// The figures are the checkout's own function's (orders/checkout-quote.ts, `choosePayment`), in its order: the store
// credit chosen, then the gift card, then the card, which is never asked for 1p to 29p. The rule claims each part again
// under its lock and refuses any figure that no longer stands, so nothing here holds or takes anything.
//
// A gift card is looked up by its code, which is all that guards its money: a code that isn't one counts against the
// caller in the checkout's own limiter (`sortCodes`), in a quote and in a press alike, and past the limit every code is
// "too many tries", so the answers can't be used to find a card. Its database id never leaves the Worker.
import 'server-only'
import type { ApiErrorCode, BookingChangePayAsk, BookingChangePayInput, BookingChangePayQuote } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { codeKey } from '@/lib/checkout/code-key'
import { choosePayment, normaliseCode, sortCodes, type CodeLimiter, type SortedCode } from '@/server/rules/orders/checkout-quote'
import { CODE_WORDS } from '@/server/rules/orders/checkout-words'
import { GIFT_CARD_KEY_SQL } from '@/server/rules/orders/gift-card-code'
import type { BasketRedeemedGiftCardFacts } from '@/server/rules/orders/load-basket'
import { CUSTOMER_CHANGE_WORDS } from './change-words'

/** A refusal in the customer's own words already: its reason and words in `details`, and the field it is about. */
export const changeRefusal = (code: ApiErrorCode, reason: string, message: string, field?: string): ApiError =>
  new ApiError(code, message, { details: { reason, message }, ...(field ? { field } : {}) })

const pence = (pounds: number): number => Math.round(pounds * 100)
const text = (amount: number): string => (amount / 100).toFixed(2)

/** The gift card's field, as a press's refusal names it. */
const GIFT_CARD_FIELD = 'giftCard'

// --- The gift card's code

const GIFT_CARD_SQL = `SELECT g.id, g.code, g.remaining_balance::text AS remaining_balance, g.voided, g.expiry_date::text AS expiry_date
  FROM gift_cards g WHERE ${GIFT_CARD_KEY_SQL} = $1::text`

type GiftCard = BasketRedeemedGiftCardFacts & { code: string }

/** The code typed, looked up and counted when it is wrong (`sortCodes`). Null: none typed. */
async function giftCardTyped(db: Queryable, typed: string | null, limiter: CodeLimiter | null): Promise<{ sorted: SortedCode; card: GiftCard | null } | null> {
  const code = normaliseCode(typed ?? '')
  if (code === '') return null
  const card = (await db.query<GiftCard>(GIFT_CARD_SQL, [codeKey(code)]))[0] ?? null
  const [sorted] = await sortCodes([code], { gift_card_codes: card ? [{ code: card.code, id: card.id }] : [], promo_codes: [] }, limiter)
  return sorted ? { sorted, card } : null
}

// --- The quote

const PAYER_SQL = `SELECT (now() AT TIME ZONE 'Europe/London')::date::text AS today, c.store_credit_balance::text AS balance, c.saved_card_brand, c.saved_card_last4
  FROM customers c WHERE c.id = $1::uuid`

interface Payer {
  today: string
  balance: string
  saved_card_brand: string | null
  saved_card_last4: string | null
}

/**
 * How `due` (in pounds) would be paid as the customer asks, for the page to show and send back (WQ123: it sums nothing).
 * Store credit asked for that can't be read as an amount uses none: the figures shown say so.
 */
export async function quoteChangePay(db: Queryable, customerId: string, due: number, ask: BookingChangePayAsk, limiter: CodeLimiter | null): Promise<BookingChangePayQuote> {
  const payer = (await db.query<Payer>(PAYER_SQL, [customerId]))[0]
  if (!payer) throw new Error(`The customer ${customerId} of a booking change isn't there.`)
  const typed = await giftCardTyped(db, ask.giftCard, limiter)
  const balance = Number(payer.balance)
  const chosen = choosePayment({ sorted: typed ? [typed.sorted] : [], cards: typed?.card ? [typed.card] : [], today: payer.today, due, balance, chosen: ask.storeCredit })
  const [code] = chosen.codes
  const duePence = pence(due)
  const toPay = duePence - pence(chosen.storeCredit) - chosen.giftCards.reduce((sum, card) => sum + pence(card.amount), 0)
  return {
    amountDue: text(duePence),
    storeCredit: balance > 0 ? { available: balance.toFixed(2), used: chosen.storeCredit.toFixed(2), most: text(Math.min(Math.floor(balance * 100 + 1e-6), duePence)) } : null,
    giftCard: code ? { code: code.code, last4: code.last4, used: code.used, left: code.left, problem: code.problem } : null,
    toPay: text(toPay),
    cardNeeded: toPay > 0,
    savedCard: payer.saved_card_last4 ? { brand: payer.saved_card_brand, last4: payer.saved_card_last4 } : null,
  }
}

// --- The press

/** How a change is paid, as its rule takes it from a customer (`website`), with the figures they agreed to (Q18). */
export interface ChangePaySent {
  payment: { method: 'website'; storeCredit?: { amount: number }; giftCard?: { giftCardId: string; amount: number } }
  figures: { amountDue: number; toCollect: number }
  /** Their saved card, or one typed or in a wallet. Undefined: nothing is left for a card. */
  payWith: 'card' | 'saved_card' | undefined
}

/** Money as the quote writes it: pounds and pence, never below zero. Null: it can't be read. */
export const amountOf = (sent: string): number | null => (/^\d{1,6}(\.\d{1,2})?$/.test(sent.trim()) ? Number(sent.trim()) : null)

/**
 * What a press sent of how it is paid, checked and turned into the rule's own terms, or a refusal in the customer's
 * words: every figure is read as an amount or refused, never taken as nothing. Whether each still stands is the rule's
 * to say, under its lock: the amount due, the balance, the gift card, the saved card.
 */
export async function changePaySent(db: Queryable, sent: BookingChangePayInput, limiter: CodeLimiter | null): Promise<ChangePaySent> {
  const amountDue = amountOf(sent.confirmed.amountDue)
  const toPay = amountOf(sent.confirmed.toPay)
  if (amountDue === null || toPay === null) throw changeRefusal('CONFLICT', 'amount_changed', CUSTOMER_CHANGE_WORDS.amountChanged)
  const storeCredit = sent.storeCredit === null ? 0 : amountOf(sent.storeCredit)
  if (storeCredit === null) throw changeRefusal('VALIDATION', 'store_credit_amount_invalid', CUSTOMER_CHANGE_WORDS.storeCreditChanged)
  const onGiftCard = sent.giftCard === null ? 0 : amountOf(sent.giftCard.amount)
  if (onGiftCard === null) throw changeRefusal('VALIDATION', 'gift_card_amount_invalid', CUSTOMER_CHANGE_WORDS.giftCardChanged, GIFT_CARD_FIELD)
  if (toPay > 0 && sent.payWith === null) throw changeRefusal('VALIDATION', 'payment_method_required', CUSTOMER_CHANGE_WORDS.choosePayment)

  let giftCard: { giftCardId: string; amount: number } | null = null
  if (sent.giftCard !== null && onGiftCard > 0) {
    const sorted = (await giftCardTyped(db, sent.giftCard.code, limiter))?.sorted
    if (!sorted?.giftCardId) {
      const { reason, message } = sorted?.problem ?? { reason: 'not_recognised', message: CODE_WORDS.not_recognised }
      throw changeRefusal(reason === 'too_many_tries' ? 'RATE_LIMITED' : 'VALIDATION', reason, message, GIFT_CARD_FIELD)
    }
    giftCard = { giftCardId: sorted.giftCardId, amount: onGiftCard }
  }
  return {
    payment: { method: 'website', ...(storeCredit > 0 ? { storeCredit: { amount: storeCredit } } : {}), ...(giftCard ? { giftCard } : {}) },
    figures: { amountDue, toCollect: toPay },
    payWith: toPay > 0 ? (sent.payWith ?? undefined) : undefined,
  }
}
