// Brief W89b (W89a plan 2.3, 4 and 5; WQ115, WQ129-WQ131, WQ140): what only the website's checkout adds to its bag
// quote. The codes typed (discount and gift card codes, looked up with a limit on wrong ones), the website's payment
// order (credits, then the store credit chosen, then the gift cards in the order typed, then the card), and the
// fields the checkout can't go ahead without. Pure: bag-quote.ts reads the database and prices; W89c's order is to use
// the same functions, so the checkout's figures and the money taken can't differ.
import 'server-only'
import type { BagCheckoutAnswer, BagPerson, BagQuoteInput, BasketProblem, CheckoutCodeReason, CheckoutFieldReason, PromoValidationFailureReason } from '@/contracts'
import { codeKey } from '@/lib/checkout/code-key'
import { PROMO_FAILURE_MESSAGES } from '@/server/rules/promo/promo-codes'
import { CODE_WORDS, fieldWords } from './checkout-words'
import { isAtLeastMinimumAge } from './guest-validation'
import type { BasketRedeemedGiftCardFacts } from './load-basket'

// --- Codes

/**
 * A wrong code's count against the caller (W89a plan 4): `allow` answers false once the caller has passed the limit.
 * The route gives Cloudflare's rate limiter for the caller's address; none (a test, `next dev`) counts nothing.
 */
export interface CodeLimiter {
  allow(): Promise<boolean>
}

/** A code as the lookup and the answer use it: trimmed, capitals (gift card codes are made in capitals). */
export const normaliseCode = (code: string): string => code.trim().toUpperCase()

/**
 * The codes to look up, in the order typed: the bag's `promoCode` first (the bag's own field), then the checkout's
 * `codes`; empty ones out, a code typed twice once.
 */
export function codesTyped(input: Pick<BagQuoteInput, 'promoCode' | 'codes'>): string[] {
  const all = [input.promoCode ?? '', ...(input.codes ?? [])].map(normaliseCode).filter((code) => code.length > 0)
  return [...new Set(all)]
}

/** What the ids read looks the codes up by: each as typed (a discount code), and by its key (a gift card, W110). */
export const codesToFind = (typed: readonly string[]): string[] => [...new Set([...typed, ...typed.map(codeKey)])]

/** What the ids read found for the codes: gift cards by code, and which codes are discount codes. */
export interface CodeIds {
  gift_card_codes: Array<{ code: string; id: string }>
  promo_codes: string[]
}

export interface SortedCode {
  code: string
  kind: 'discount' | 'gift_card' | null
  giftCardId: string | null
  problem: { reason: CheckoutCodeReason; message: string } | null
}

const problem = (reason: CheckoutCodeReason) => ({ reason, message: CODE_WORDS[reason] })

/**
 * Each code: a discount code (the first; a second is "one discount per order"), else a gift card, else not recognised,
 * counted against the caller. Past the limit every code in the request is answered "too many tries" and none is used,
 * so the limit says nothing about which codes exist. A gift card is found by its key, however its code is typed (W110);
 * the same card typed a second way is left out, so its balance is never counted twice.
 */
export async function sortCodes(codes: readonly string[], ids: CodeIds, limiter: CodeLimiter | null): Promise<SortedCode[]> {
  let discount = false
  let overLimit = false
  const sorted: SortedCode[] = []
  for (const code of codes) {
    if (ids.promo_codes.includes(code)) {
      sorted.push(discount ? { code, kind: 'discount', giftCardId: null, problem: problem('one_discount_only') } : { code, kind: 'discount', giftCardId: null, problem: null })
      discount = true
      continue
    }
    const card = ids.gift_card_codes.find((row) => codeKey(row.code) === codeKey(code))
    if (card) {
      if (sorted.some((row) => row.giftCardId === card.id)) continue
      sorted.push({ code, kind: 'gift_card', giftCardId: card.id, problem: null })
      continue
    }
    if (limiter && !(await limiter.allow())) overLimit = true
    sorted.push({ code, kind: null, giftCardId: null, problem: problem('not_recognised') })
  }
  if (!overLimit) return sorted
  return sorted.map((row) => ({ code: row.code, kind: null, giftCardId: null, problem: problem('too_many_tries') }))
}

/** The discount code the basket is priced with: the first one typed, when the limit wasn't passed. */
export const discountCode = (sorted: readonly SortedCode[]): string | null => sorted.find((row) => row.kind === 'discount' && row.problem === null)?.code ?? null

/** The gift card ids the basket's facts read must read (their balances), in the order typed. */
export const giftCardIdsToRead = (sorted: readonly SortedCode[]): string[] => sorted.flatMap((row) => (row.kind === 'gift_card' && row.giftCardId ? [row.giftCardId] : []))

// --- The website's payment order (W89a plan L7)

const pennies = (amount: number): number => Math.round(amount * 100)
const pounds = (pence: number): number => pence / 100
const text = (pence: number): string => (pence / 100).toFixed(2)

/**
 * W89c2 (W89c review S1): Stripe's smallest card payment in GBP, in pence (docs.stripe.com/currencies, "Minimum charge
 * amount by currency"). A PaymentIntent for less is refused (`amount_too_small`), so the card is never asked for 1p-29p.
 */
export const STRIPE_MINIMUM_PENCE = 30

export interface CheckoutPayment {
  storeCredit: number
  giftCards: Array<{ giftCardId: string; amount: number }>
  /** Each code's line, with what a gift card pays and leaves. */
  codes: BagCheckoutAnswer['codes']
  /** The store credit amount the customer typed couldn't be read. */
  storeCreditInvalid: boolean
}

/**
 * Store credit first (the amount chosen, never more than the balance or what is due), then each gift card in the order
 * typed, each up to its balance and what is still due; a card that can't pay (voided, expired, empty) is answered
 * with why. `due` is what the order would take before either (the quote's amount due, after the discount).
 *
 * W89c2 (S1): when that leaves the card 1p to 29p, the shortfall to Stripe's 30p is taken back off the last gift card
 * used (then the one before it, then the store credit), so the card pays exactly 30p and the rest stays on the gift
 * card or the balance. Due £20.00 with a £19.85 gift card: the gift card pays £19.70, the card £0.30. When even all of
 * them taken back can't make 30p (an order of under 30p in all), nothing is taken back.
 */
export function choosePayment(args: {
  sorted: readonly SortedCode[]
  cards: readonly BasketRedeemedGiftCardFacts[]
  today: string
  due: number
  /** The balance of the signed-in customer (null: a guest, who has none). */
  balance: number | null
  /** The amount typed (money text), or none. */
  chosen: string | null
}): CheckoutPayment {
  let storeCreditInvalid = false
  let wanted = 0
  if (args.chosen !== null) {
    if (/^\d{1,6}(\.\d{1,2})?$/.test(args.chosen.trim())) wanted = pennies(Number(args.chosen.trim()))
    else storeCreditInvalid = true
  }
  const balance = args.balance === null ? 0 : Math.floor(args.balance * 100 + 1e-6)
  let left = Math.max(0, pennies(args.due))
  let storeCredit = Math.min(wanted, balance, left)
  left -= storeCredit

  type Code = BagCheckoutAnswer['codes'][number]
  /** A gift card that can pay: its balance, what it pays, and whether it was needed at all before S1's take-back. */
  type Paying = { id: string; has: number; use: number; needed: boolean }
  const lines = args.sorted.map((row): { base: Code; paying: Paying | null } => {
    const base: Code = { code: row.code, kind: row.kind, last4: row.kind === 'gift_card' ? codeKey(row.code).slice(-4) : null, used: null, left: null, problem: row.problem }
    if (row.kind !== 'gift_card' || row.problem) return { base, paying: null }
    const card = args.cards.find((found) => found.id === row.giftCardId)
    if (!card || card.voided === true) return { base: { ...base, problem: problem('not_recognised') }, paying: null }
    // Valid through its expiry date (London), as the order checks it.
    if (card.expiry_date < args.today) return { base: { ...base, problem: problem('expired') }, paying: null }
    const has = pennies(Number(card.remaining_balance))
    if (has <= 0) return { base: { ...base, problem: problem('no_balance') }, paying: null }
    const use = Math.min(has, left)
    left -= use
    return { base, paying: { id: card.id, has, use, needed: use > 0 } }
  })

  // W89c2 (S1): the card never pays 1p to 29p. The shortfall to 30p comes back off the last gift card used, then the
  // ones before it, then the store credit, only when they can make it up between them.
  if (left > 0 && left < STRIPE_MINIMUM_PENCE) {
    const paying = lines.flatMap((line) => (line.paying && line.paying.use > 0 ? [line.paying] : []))
    let short = STRIPE_MINIMUM_PENCE - left
    if (paying.reduce((sum, card) => sum + card.use, 0) + storeCredit >= short) {
      for (const card of paying.reverse()) {
        const back = Math.min(card.use, short)
        card.use -= back
        short -= back
      }
      storeCredit -= Math.min(storeCredit, short)
    }
  }

  const giftCards: CheckoutPayment['giftCards'] = []
  const codes = lines.map(({ base, paying }): Code => {
    if (!paying) return base
    if (!paying.needed) return { ...base, used: text(0), left: text(paying.has), problem: problem('not_needed') }
    // A card S1 took all of its part back from pays nothing in this order, though it was needed: no problem to show.
    if (paying.use > 0) giftCards.push({ giftCardId: paying.id, amount: pounds(paying.use) })
    return { ...base, used: text(paying.use), left: text(paying.has - paying.use) }
  })
  return { storeCredit: pounds(storeCredit), giftCards, codes, storeCreditInvalid }
}

/** The promo rule's refusal of the discount code, in the checkout's reasons (log 17). Null when it was used. */
export function discountProblem(problems: readonly BasketProblem[]): { reason: CheckoutCodeReason; message: string } | null {
  const refused = problems.find((found) => !found.line && found.reason === 'promo_code_invalid')
  if (!refused) return null
  const words = refused.message ?? ''
  const reasons: Record<PromoValidationFailureReason, CheckoutCodeReason> = {
    not_found: 'not_recognised',
    inactive: 'not_recognised',
    not_for_this_customer: 'not_recognised',
    expired: 'expired',
    max_uses_reached: 'limit_reached',
    already_used_by_customer: 'already_used',
    nothing_eligible: 'not_valid_for_bag',
    below_min_spend: 'minimum_spend',
  }
  const found = (Object.keys(reasons) as PromoValidationFailureReason[]).find((key) => words.endsWith(PROMO_FAILURE_MESSAGES[key]))
  return problem(found ? reasons[found] : 'not_recognised')
}

// --- Fields

/** An email address's shape. W92lmn: a guest added to a booking is asked for theirs by it too. */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** A UK postcode's shape (WQ1: "postcode format checked"); the space is optional. W92e: the account's Save address checks it too. */
export const UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A real calendar date, "YYYY-MM-DD". */
function isRealDate(value: string): boolean {
  const parts = ISO_DATE.exec(value)
  if (!parts) return false
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * W90d3 (WQ181): what the buyer of a membership or pass still owes of their own details in `buyer` (backend log 10, 18
 * or over). One who attends a session or an event in the order has given their name and date of birth on their own
 * place ("You": the same person, checked there), and is not asked twice: the checkout Figma draws for a membership
 * bought with a session has those fields alone. One who attends nothing gives them in Contact (W90d7, WQ182): a guest
 * their name, and anyone a date of birth unless their account holds one. The quote and the order ask the same
 * (bag-quote.ts, website-order.ts).
 */
export function buyerOwes(who: { buying: boolean; attends: boolean; signedIn: boolean; dateOfBirthHeld: boolean }): { name: boolean; dateOfBirth: boolean } {
  const here = who.buying && !who.attends
  return { name: here && !who.signedIn, dateOfBirth: here && !(who.signedIn && who.dateOfBirthHeld) }
}

/**
 * Whether the checkout shows "Add a membership or pass" (WQ130, backend log 23; WQ150, WQ151; W90d3, WQ181).
 * `offerable`: a public session the customer attends, and no live membership or live pass of theirs at all.
 *  - Nothing of the kind in the bag: when it is offerable.
 *  - A membership or pass already in the bag (bought from its own page): never as an offer (WQ181). Until W90d3 it
 *    always showed "with one chosen", whatever the account held and whatever else was in the bag: that is how it
 *    showed for a pass in the bag of a customer who already held a live pass.
 *  - One chosen in this section on this checkout (`chosenInOffer`): it stays while it is still offerable, so the
 *    choice can be changed or taken back.
 * W90d3 also kept it on show while the buyer still owed their own details (`buyerOwes`), its fields being then the only
 * place the checkout drew them. W90d7 (WQ182): those fields are in Contact, so that exception is gone (WQ181, whole).
 */
export function offerShown(facts: { buying: boolean; chosenInOffer: boolean; offerable: boolean }): boolean {
  if (!facts.buying) return facts.offerable
  return facts.chosenInOffer && facts.offerable
}

/**
 * W90d4 (WQ178, and the lead's call of 2 Dec): which of Confirm's two waiver ticks an order asks for. One rule, asked
 * by the checkout quote (its answer's `ticks`, which the page draws) and by the order (website-order.ts, `missingTicks`).
 *  - `safety`, the Sauna & Cold Plunge Disclaimer (the Health & Safety waiver): the customer attends a session, or an
 *    event that asks for the disclaimer (`needsDisclaimer`: the event's own switch in Sanity, on unless staff turn it
 *    off). An event with the switch off never asks it; a session beside it still does, for the session.
 *  - `eventWaiver`: the customer attends an event that has a waiver of its own (`hasOwnWaiver`). Until W90d4 the page
 *    showed this tick for every event (its popup is Events settings' terms) while the order asked it, and recorded it,
 *    only for an event with its own waiver; now both go by this.
 * `attendsSession`: a session kept in the order that the customer attends. `events`: the events kept in the order
 * that they attend. Guests are never asked here: theirs is the emailed link (waivers/guest-waiver.ts).
 */
export function waiverTicks(order: { attendsSession: boolean; events: ReadonlyArray<{ needsDisclaimer: boolean; hasOwnWaiver: boolean }> }): { safety: boolean; eventWaiver: boolean } {
  return {
    safety: order.attendsSession || order.events.some((event) => event.needsDisclaimer),
    eventWaiver: order.events.some((event) => event.hasOwnWaiver),
  }
}

/**
 * W90d4 (WQ185): which kinds of credit have a row in Payment at all, whatever the customer holds. A session credit (a
 * membership's or a pass's) pays only for a place on a public session, and an add-on credit only for an add-on, which
 * is always on a session booking. So with no public session kept in the order there is no membership or pass row, and
 * with no session booking kept in it no add-on row: a bag of a pass, a membership, a gift card, products or events
 * alone has none (seen on the W90d test: a pass alone in the bag, "Session pass 0 used - 5/5 left", greyed). With a
 * session there, a kind that can't cover it is still a row, greyed by its `covers` (W90a3: a Core pass beside a Peak
 * session, credits all used, a booking the customer doesn't attend, no add-on to take).
 */
export function creditRowsShown(order: { publicSessions: number; sessionBookings: number }): { membership: boolean; sessionPass: boolean; addOns: boolean } {
  const sessionCredit = order.publicSessions > 0
  return { membership: sessionCredit, sessionPass: sessionCredit, addOns: order.sessionBookings > 0 }
}

export interface FieldContext {
  /** The signed-in customer, or null (a guest: always a new email, WQ140). */
  signedIn: boolean
  /** The signed-in customer's account holds a date of birth: never asked again (backend log 10). */
  dateOfBirthHeld: boolean
  nameNeeded: boolean
  dateOfBirthNeeded: boolean
  addressRequired: boolean
  /** Lines left out for another reason (a full session): their details aren't asked for. */
  bookingLeftOut: readonly boolean[]
  eventLeftOut: readonly boolean[]
  today: string
}

type Field = BagCheckoutAnswer['fields'][number]

/**
 * Every field the checkout can't go ahead without, each by its place in the request, so CheckoutNotice can list them all
 * with a link to each (log 17), not only the first. A person: a name always; a guest an email (log 12); the account
 * holder attending a date of birth (18 or over), unless their account holds one; the 18+ tick whenever anyone but the
 * account holder comes (log 15b).
 */
export function checkoutFields(input: BagQuoteInput, context: FieldContext): Field[] {
  const fields: Field[] = []
  const add = (path: string, reason: CheckoutFieldReason) => fields.push({ path, reason, message: fieldWords(reason, path.slice(path.lastIndexOf('.') + 1)) })
  const dateOfBirth = (path: string, value: string | undefined) => {
    if (!value?.trim()) add(path, 'required')
    else if (!isRealDate(value.trim())) add(path, 'invalid')
    else if (!isAtLeastMinimumAge(value.trim(), context.today)) add(path, 'under_18')
  }
  /** A booking's guests or an event's attendees, `list` being their name in the request. */
  const people = (path: string, list: 'guests' | 'attendees', rows: readonly BagPerson[] | undefined, count: number, holder: boolean, confirmed: boolean | undefined) => {
    if (!rows) {
      add(`${path}.${list}`, 'required')
      return
    }
    rows.forEach((row, g) => {
      if (!row.name.trim()) add(`${path}.${list}.${g}.name`, 'required')
      if (holder && g === 0) {
        if (!(context.signedIn && context.dateOfBirthHeld)) dateOfBirth(`${path}.${list}.0.dateOfBirth`, row.dateOfBirth)
        return
      }
      const email = row.email?.trim() ?? ''
      if (!email) add(`${path}.${list}.${g}.email`, 'required')
      else if (!EMAIL.test(email)) add(`${path}.${list}.${g}.email`, 'invalid')
    })
    if ((!holder || count > 1) && confirmed !== true) add(`${path}.guestsOver18Confirmed`, 'not_confirmed')
  }

  ;(input.bookings ?? []).forEach((line, i) => {
    if (context.bookingLeftOut[i]) return
    people(`bookings.${i}`, 'guests', line.guests, line.people, line.accountHolderAttending !== false, line.guestsOver18Confirmed)
  })
  ;(input.events ?? []).forEach((line, j) => {
    if (context.eventLeftOut[j]) return
    people(`events.${j}`, 'attendees', line.attendees, line.places, line.accountHolderAttending, line.guestsOver18Confirmed)
  })

  const buyer = input.buyer ?? {}
  if (context.nameNeeded) {
    if (!buyer.firstName?.trim()) add('buyer.firstName', 'required')
    if (!buyer.lastName?.trim()) add('buyer.lastName', 'required')
  }
  if (context.dateOfBirthNeeded) dateOfBirth('buyer.dateOfBirth', buyer.dateOfBirth)

  if (context.addressRequired) {
    const address = input.delivery?.address
    if (!address) add('delivery.address', 'required')
    else {
      for (const key of ['firstName', 'lastName', 'line1', 'city'] as const) if (!address[key].trim()) add(`delivery.address.${key}`, 'required')
      if (!address.postcode.trim()) add('delivery.address.postcode', 'required')
      else if (!UK_POSTCODE.test(address.postcode.trim())) add('delivery.address.postcode', 'invalid')
    }
  }
  return fields
}
