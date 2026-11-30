// Brief W89c (the W89a plan's W89c row; sections 2, 3.1 to 3.5 and 7; WQ140, WQ141; lead calls L1 to L5, L14, L16 to
// L20): the website's order. What the checkout quote priced (bag-quote.ts in checkout mode) is placed by T1 as staff
// orders are, from the same pieces (place-order.ts: the locks, the one facts read, priceFromFacts, the order and
// bookings statements, the audit rows), with what only the website does:
//  - a guest's record (WQ140: always a new email), made as T1's first statement and removed by the undo if the order
//    never completes (L5); an email already on file is refused (`email_needs_code`), nothing written;
//  - the online booking rule asked again (WQ66), the checkout's own fields and ticks, the codes, and the figures the
//    page showed (`confirmed`): each refused as data in the customer's words (website-words.ts), nothing written;
//  - `order_source 'online'`, the account holder's waivers on their own place (L14), seat 1 a guest when they don't
//    attend (L16), add-on credits the Worker chose (L17, with their membership locked);
//  - the pending method `website` (L1): T1 commits the order pending, then the Worker makes the PaymentIntent
//    (`<orderId>:website-intent`, cards and wallets only) and the customer confirms it in the browser. One settle
//    finishes it (website-settle.ts). Nothing left to pay: paid in T1.
// A membership or pass answers NOT_BUILT until W89d. The routes check the switch, the rate limit and Turnstile first.
import 'server-only'
import type Stripe from 'stripe'
import type {
  BagQuoteInput,
  BasketProblem,
  BasketQuoteInput,
  BasketQuoteOutput,
  CustomerOrderInput,
  GuestOrderInput,
  PlaceOrderInput,
  WebsiteOrderOutput,
  WebsiteOrderRefusalDetails,
  WebsiteOrderRefusalReason,
  ApiErrorCode,
} from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import { newCustomerEmail } from '@/server/rules/customers/create'
import { CUSTOMER_FIELD_LIMITS } from '@/server/rules/customers/failure-messages'
import { onlineBookingRefusal } from '@/server/rules/sessions/online-booking'
import type { StripeClient } from '@/server/stripe/client'
import { ensureStripeCustomer } from '@/server/stripe/customer'
import { sendOptions, stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'
import {
  BAG_EXTRA_SQL,
  bookingWords,
  DETAILS,
  eventWords,
  mapBag,
  onlineOf,
  productWords,
  readBagIds,
  type BagExtras,
  type BagIdsWithCodes,
  type BagSessionExtra,
} from './bag-quote'
import { basketLists, lineRef } from './basket-lists'
import { CODE_WORDS, fieldWords } from './checkout-words'
import { checkoutFields, choosePayment, codesTyped, discountCode, discountProblem, giftCardIdsToRead, sortCodes, type CodeLimiter, type SortedCode } from './checkout-quote'
import { pence } from './collect-saved-card'
import { loadBasketFactsWith, type BasketFacts } from './load-basket'
import { lockForOrder } from './locks'
import { deleteMadeStripeCustomers } from './made-customer-stripe'
import { giftCardRedemptions, heldBookings, type WebsiteSnapshot } from './pending-order'
import { bookingsOrderPart, bookingsToWrite, inTransaction, orderLockTargets, writeOrder, type T1Seen } from './place-order'
import { priceFromFacts, type PriceBasketOptions } from './price-basket'
import { refusalCode } from './order-refusal'
import { undoOrder } from './undo-order'
import { websiteWords } from './website-words'
import { writeBookings } from './write-booking'

// --- Who, and what the route gives

/** The customer the token names, or a guest (whose record T1 makes: WQ140, always a new email). */
export type WebsiteWho = { kind: 'customer'; customerId: string } | { kind: 'guest' }

export interface WebsiteOrderDeps {
  requestId: string
  /** When the request started (ms): the PaymentIntent's calls end by STRIPE_DEADLINE_MS after it. */
  startedAt: number
  now?: () => number
  /** Made only when there is something to pay (W10's rule: a missing key fails before anything is written). */
  stripe: () => StripeClient
  /** The wrong-code limit (W89b: checkout-quote.ts), the route's for the caller. */
  codeLimiter: CodeLimiter | null
  /** The Health & Safety page's version (waiver-version.ts), asked only when someone attends. */
  waiverVersion: () => Promise<string | null>
  /** A guest's order token (link-token.ts): null when it can't be signed. */
  orderToken: (orderId: string) => Promise<string | null>
  /** Makes a gift card's code (tests force a clash). */
  giftCardCode?: () => string
}

// --- Refusals, in the customer's words

const text = (amount: number): string => (Math.round(amount * 100) / 100).toFixed(2)

/** The refusal's code (W03-plan 2.3's for a line's; the website's own otherwise). */
const CODE_OF: Readonly<Partial<Record<WebsiteOrderRefusalReason, ApiErrorCode>>> = {
  switched_off: 'ORDER_PATH_OFF',
  not_built: 'NOT_BUILT',
  too_many_tries: 'RATE_LIMITED',
  security_check: 'FORBIDDEN',
  email_needs_code: 'EMAIL_NEEDS_CODE',
  order_still_processing: 'CONFLICT',
  total_changed: 'TOTAL_CHANGED',
  waiver_unavailable: 'CONFLICT',
  payment_not_started: 'PAYMENT_FAILED',
  payment_unconfirmed: 'PAYMENT_UNCONFIRMED',
  not_saved: 'INTERNAL',
}

type RefusalExtras = Omit<WebsiteOrderRefusalDetails, 'reason' | 'message'> & { message?: string; code?: ApiErrorCode; logDetail?: string }

/** A website refusal: the customer's words, its reason, and what it is about. Thrown, so T1 rolls back. */
export function websiteRefusal(reason: WebsiteOrderRefusalReason, extras: RefusalExtras = {}): ApiError {
  const { code, logDetail, message: given, ...about } = extras
  const amountDue = about.amountDue === undefined ? 0 : Math.round(Number(about.amountDue) * 100)
  const message = given ?? websiteWords(reason, amountDue)
  const details: WebsiteOrderRefusalDetails = { reason, message, ...about }
  return new ApiError(code ?? CODE_OF[reason] ?? 'VALIDATION', message, { details, ...(logDetail ? { logDetail } : {}) })
}

/** The reasons that are a line's availability, as the bag words them (bag-quote.ts). */
function lineRefusal(problem: BasketProblem, facts: BasketFacts & BagExtras, input: BagQuoteInput): ApiError {
  const line = problem.line
  const at = line?.index ?? 0
  const session: BagSessionExtra | null = line?.kind === 'booking' ? (facts.bag_sessions?.find((row) => row.position === at) ?? null) : null
  const people = input.bookings?.[at]?.people ?? 0
  const placesLeft = line?.kind === 'event' ? (facts.events[at]?.places_left ?? null) : null
  const words =
    line?.kind === 'booking'
      ? bookingWords(problem, session, people)
      : line?.kind === 'event'
        ? eventWords(problem, placesLeft === null ? null : Math.max(0, placesLeft))
        : line?.kind === 'product'
          ? productWords(problem)
          : null
  const code = problem.reason.startsWith('online_') ? 'CONFLICT' : refusalCode(problem.reason)
  return websiteRefusal('line_unavailable', {
    ...(words ? { message: words.message } : {}),
    ...(line ? { line: { kind: line.kind, index: line.index, ...(line.lineId !== undefined ? { lineId: line.lineId } : {}) } } : {}),
    code: code === 'VALIDATION' || code === 'NOT_FOUND' ? 'CONFLICT' : code,
    logDetail: `${problem.reason}: ${problem.message ?? ''}`,
  })
}

/**
 * A refusal from the shared T1 pieces (place-order.ts, write-booking.ts), or Postgres's own after the rollback, in the
 * customer's words: a line's in the bag's words with its line, T1's database fault as `not_saved`, anything else as
 * `cannot_buy` (the staff words go to the log only, so no staff sentence reaches the website).
 */
export function forTheWebsite(err: unknown): unknown {
  if (!(err instanceof ApiError)) return err
  const details = err.details as { reason?: string; line?: BasketProblem['line']; message?: string } | undefined
  // The website's own refusals (websiteRefusal) are in its words already.
  if (details?.reason !== undefined && isWebsiteReason(details.reason)) return err
  const reason = details?.reason ?? ''
  if (reason === 'order_not_saved') return websiteRefusal('not_saved', { code: 'INTERNAL', logDetail: err.logDetail ?? err.message })
  if (reason === 'order_still_processing') return websiteRefusal('order_still_processing', { logDetail: err.message })
  const lineReasons = ['insufficient_capacity', 'duplicate_day_booking', 'time_conflict', 'event_full', 'insufficient_stock', 'band_unpriced']
  if (details?.line || lineReasons.includes(reason)) {
    const words = details?.line?.kind === 'event' ? eventWords({ stage: 'event', reason }, null) : details?.line?.kind === 'product' ? productWords({ stage: 'product', reason }) : bookingWords({ stage: 'booking', reason }, null, 0)
    return websiteRefusal('line_unavailable', {
      message: words.message,
      ...(details?.line ? { line: { kind: details.line.kind, index: details.line.index, ...(details.line.lineId !== undefined ? { lineId: details.line.lineId } : {}) } } : {}),
      code: err.code === 'VALIDATION' || err.code === 'NOT_FOUND' ? 'CONFLICT' : err.code,
      logDetail: `${reason}: ${err.message}`,
    })
  }
  if (err.code === 'NOT_BUILT' || err.code === 'ORDER_PATH_OFF' || err.code === 'PAYMENT_UNCONFIRMED') return err
  return websiteRefusal('cannot_buy', { logDetail: `${reason || err.code}: ${err.message}` })
}

const WEBSITE_REASONS = new Set<string>([
  'switched_off',
  'not_built',
  'too_many_tries',
  'security_check',
  'email_needs_code',
  'details_needed',
  'terms_needed',
  'line_unavailable',
  'code_problem',
  'order_still_processing',
  'total_changed',
  'waiver_unavailable',
  'payment_not_started',
  'payment_unconfirmed',
  'not_saved',
  'cannot_buy',
  'still_working',
  'key_stuck',
  'refresh_needed',
])
const isWebsiteReason = (reason: string): reason is WebsiteOrderRefusalReason => WEBSITE_REASONS.has(reason)

// --- The guest's record (W89a plan L5; WQ140)

interface GuestRecord {
  email: string
  firstName: string
  lastName: string
  phone: string | null
  dateOfBirth: string | null
  emailNews: boolean
  textNews: boolean
}

/**
 * The record, made only for an email no customer has in any case: ON CONFLICT DO NOTHING (the email as written, and
 * migration 027's lower(email)), so an email on file (or one a guest at the same moment has just taken) writes nothing
 * and raises nothing, and T1 refuses with `email_needs_code`. A second guest of the same email at the same moment waits
 * on the first's row and is then refused the same way.
 */
const GUEST_RECORD_SQL = `
INSERT INTO customers (first_name, last_name, email, phone, date_of_birth, marketing_consent, sms_consent_at)
VALUES ($1, $2, $3, $4, $5::date, $6::boolean, CASE WHEN $7::boolean THEN now() END)
ON CONFLICT DO NOTHING
RETURNING id`

async function makeGuestRecord(tx: Tx, guest: GuestRecord, requestId: string): Promise<string> {
  const [made] = await tx.query<{ id: string }>(GUEST_RECORD_SQL, [guest.firstName, guest.lastName, guest.email, guest.phone, guest.dateOfBirth, guest.emailNews, guest.textNews])
  if (!made) throw websiteRefusal('email_needs_code')
  await audit.record(tx, {
    actorType: 'customer',
    actorId: made.id,
    action: 'customer.created',
    entityType: 'customer',
    entityId: made.id,
    requestId,
    details: { channel: 'customer', how: 'guest_checkout' },
  })
  return made.id
}

const trimmed = (value: string | null | undefined): string => (value ?? '').trim()

/** First and last name from one name field ("Mary Ann Smith": "Mary", "Ann Smith"). */
function splitName(name: string): { firstName: string; lastName: string } {
  const [first = '', ...rest] = trimmed(name).split(/\s+/)
  return { firstName: first, lastName: rest.join(' ') }
}

/**
 * The guest's names (WQ131 asks them in Contact only when no other section does). W89c2 (W89c review S4): Contact's
 * (`buyer`) first, then their own place on the first booking or event they attend ("You" is always the guest), then the
 * delivery address's last (it may be someone else's: a gift posted to a friend). Null when none is whole.
 */
function guestNames(input: GuestOrderInput): { firstName: string; lastName: string } | null {
  const buyer = { firstName: trimmed(input.buyer?.firstName), lastName: trimmed(input.buyer?.lastName) }
  if (buyer.firstName && buyer.lastName) return buyer
  const own =
    (input.bookings ?? []).find((line) => line.accountHolderAttending !== false)?.guests?.[0]?.name ??
    (input.events ?? []).find((line) => line.accountHolderAttending)?.attendees?.[0]?.name
  const split = own ? splitName(own) : null
  if (split && split.firstName && split.lastName) return split
  const address = input.delivery?.address
  if (address && trimmed(address.firstName) && trimmed(address.lastName)) return { firstName: trimmed(address.firstName), lastName: trimmed(address.lastName) }
  return null
}

/** A day the calendar has, "YYYY-MM-DD" (a date the record's column can take). */
function realDate(value: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!parts) return false
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * The holder's own date of birth, where the checkout asked it: their place on a booking or event, or `buyer`. Only a real
 * date: one that isn't is the checkout's field to refuse (in T1), never a fault in the record's insert.
 */
function holderDateOfBirth(input: BagQuoteInput): string | null {
  const own =
    (input.bookings ?? []).find((line) => line.accountHolderAttending !== false)?.guests?.[0]?.dateOfBirth ??
    (input.events ?? []).find((line) => line.accountHolderAttending)?.attendees?.[0]?.dateOfBirth ??
    input.buyer?.dateOfBirth
  const date = trimmed(own)
  return date && realDate(date) ? date : null
}

// --- The plan: what is read and decided before T1

/** Whether the customer attends a session or an event in the order (the safety tick, and their waiver, L14). */
const attendsAnything = (input: BagQuoteInput): boolean =>
  (input.bookings ?? []).some((line) => line.accountHolderAttending !== false) || (input.events ?? []).some((line) => line.accountHolderAttending)

/**
 * W89a plan 2.2: a signed-in customer's held date of birth is never asked again and never sent back; the Worker uses
 * it on their own places, so the rule checks it (18 or over) and the seat keeps it.
 */
function withHeldDateOfBirth(input: BagQuoteInput, held: string | null): BagQuoteInput {
  if (!held) return input
  return {
    ...input,
    ...(input.bookings
      ? {
          bookings: input.bookings.map((line) =>
            line.accountHolderAttending === false || !line.guests ? line : { ...line, guests: line.guests.map((person, i) => (i === 0 ? { ...person, dateOfBirth: held } : person)) }
          ),
        }
      : {}),
    ...(input.events
      ? {
          events: input.events.map((line) =>
            !line.accountHolderAttending || !line.attendees ? line : { ...line, attendees: line.attendees.map((person, i) => (i === 0 ? { ...person, dateOfBirth: held } : person)) }
          ),
        }
      : {}),
  }
}

interface WebsitePlan {
  who: WebsiteWho
  /** The order as the checkout quote reads it, in checkout mode (the held date of birth filled in). */
  bag: BagQuoteInput
  input: CustomerOrderInput | GuestOrderInput
  guest: GuestRecord | null
  ids: BagIdsWithCodes
  sorted: SortedCode[]
  /** The basket as the quote maps it, without its customer (a guest's is made in T1). */
  basket: BasketQuoteInput
  /** A gift card refused before pricing (WQ63: its amount; its type off sale), by its place in the bag. */
  giftCardProblems: Map<number, { message: string }>
  /** The Health & Safety version (WQ94), when the customer attends something; else null. */
  safetyVersion: string | null
}

/** The fields only the order adds to the checkout's own (contracts/website-order.ts): a guest's email and mobile. */
function contactFields(input: CustomerOrderInput | GuestOrderInput, who: WebsiteWho): Array<{ path: string; reason: string; message: string }> {
  const fields: Array<{ path: string; reason: string; message: string }> = []
  if (who.kind === 'guest') {
    const email = (input as GuestOrderInput).contact.email
    if (!trimmed(email)) fields.push({ path: 'contact.email', reason: 'required', message: fieldWords('required', 'email') })
    else if (!newCustomerEmail(email)) fields.push({ path: 'contact.email', reason: 'invalid', message: fieldWords('invalid', 'email') })
  }
  const phone = trimmed(input.contact?.phone)
  if (phone.length > CUSTOMER_FIELD_LIMITS.phone) fields.push({ path: 'contact.phone', reason: 'invalid', message: 'Enter a shorter mobile number.' })
  return fields
}

// --- T1, the website's (W89a plan 3.1 step 3)

interface WebsiteT1 {
  customerId: string
  orderId: string
  orderNumber: number
  toPay: number
  snapshot: WebsiteSnapshot | null
}

/** What a signed-in customer's record takes from the order where it holds none (W89a plan 2.1). */
function saveIfNone(plan: WebsitePlan, posted: boolean): NonNullable<WebsiteSnapshot['save_if_none']> | null {
  if (plan.who.kind !== 'customer') return null
  const dateOfBirth = plan.ids.customer?.date_of_birth ? null : holderDateOfBirth(plan.bag)
  const phone = trimmed(plan.input.contact?.phone) || null
  const details = {
    ...(dateOfBirth ? { date_of_birth: dateOfBirth } : {}),
    ...(phone ? { phone } : {}),
    ...(posted && plan.bag.delivery?.address ? { address: true as const } : {}),
    ...(plan.input.contact?.emailNews === true ? { email_news: true as const } : {}),
    ...(plan.input.contact?.textNews === true ? { text_news: true as const } : {}),
  }
  return Object.keys(details).length > 0 ? details : null
}

/** The same where-none save, in T1, for an order with nothing left to pay (T2 does it otherwise, finalise-order.ts). */
const SAVE_IF_NONE_SQL = `
UPDATE customers c
SET date_of_birth = COALESCE(c.date_of_birth, ($2::jsonb->>'date_of_birth')::date),
    phone = COALESCE(c.phone, $2::jsonb->>'phone'),
    marketing_consent = CASE WHEN ($2::jsonb->>'email_news')::boolean IS TRUE THEN true ELSE c.marketing_consent END,
    sms_consent_at = CASE WHEN c.sms_consent_at IS NULL AND ($2::jsonb->>'text_news')::boolean IS TRUE THEN now() ELSE c.sms_consent_at END,
    address_line1 = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'line1' ELSE c.address_line1 END,
    address_line2 = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'line2' ELSE c.address_line2 END,
    city = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'city' ELSE c.city END,
    postcode = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'postcode' ELSE c.postcode END,
    country = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'country' ELSE c.country END,
    updated_at = now()
WHERE c.id = $1::uuid
RETURNING c.id`

/** The ticks the order needs that aren't ticked (W89a plan 1's Confirm; WQ94). */
function missingTicks(plan: WebsitePlan, facts: BasketFacts & BagExtras): Array<'terms' | 'safety' | 'eventWaiver'> {
  const agreed = plan.input.agreed
  const missing: Array<'terms' | 'safety' | 'eventWaiver'> = []
  if (agreed.terms !== true) missing.push('terms')
  if (attendsAnything(plan.bag) && agreed.safety !== true) missing.push('safety')
  const waiverEvent = (plan.bag.events ?? []).some((line, j) => line.accountHolderAttending && facts.bag_events?.find((row) => row.position === j)?.has_extra_waiver === true)
  if (waiverEvent && agreed.eventWaiver !== true) missing.push('eventWaiver')
  return missing
}

async function websiteT1(tx: Tx, plan: WebsitePlan, deps: WebsiteOrderDeps, keyLivemode: boolean | null, seen: T1Seen): Promise<WebsiteT1> {
  // 0. A guest's record, first (WQ140): nothing else is touched for an email on file.
  const customerId = plan.guest ? await makeGuestRecord(tx, plan.guest, deps.requestId) : (plan.who as { customerId: string }).customerId
  const withCustomer: BasketQuoteInput = { ...plan.basket, customerId }
  // Every gift card typed is locked and read (its balance) before the payment order decides how much each pays.
  const cardIds = giftCardIdsToRead(plan.sorted)
  const lockInput: PlaceOrderInput = { ...withCustomer, payment: { method: 'website', ...(cardIds.length > 0 ? { giftCards: cardIds.map((giftCardId) => ({ giftCardId, amount: 0 })) } : {}) } }

  // 1. The locks, as staff orders (LOCK_ORDER), W89b noticed 2's included (an `auto` add-on's membership).
  const locks = await lockForOrder(tx, orderLockTargets(lockInput))
  if (!locks) throw websiteRefusal('cannot_buy', { logDetail: 'customer_not_found' })

  // 2. The one facts read, with the bag's own columns: the online booking rule, the events' waivers.
  const facts = await loadBasketFactsWith<BagExtras>(tx, lockInput, BAG_EXTRA_SQL)
  seen.bookingDays = (withCustomer.bookings ?? []).flatMap((booking, i) => {
    const day = facts.sessions[i]?.session_date
    return day ? [{ day, line: lineRef('booking', i, booking.lineId) }] : []
  })
  // WQ66: the online booking rule, asked again at Pay (staff aren't held to it; the website must ask).
  const online: BasketProblem[] = (plan.bag.bookings ?? []).flatMap((line, i) => {
    const session = facts.bag_sessions?.find((row) => row.position === i) ?? null
    const refused = session ? onlineBookingRefusal(onlineOf(session), line.people) : null
    return refused ? [{ stage: 'booking' as const, reason: `online_${refused}`, line: lineRef('booking', i, line.lineId) }] : []
  })
  const options: PriceBasketOptions = {
    allowPriceOverrides: false,
    listForm: true,
    websiteOrder: true,
    paymentChosenLater: true,
    lineProblems: online,
    ...(plan.bag.credits ? { creditsAllowed: plan.bag.credits } : {}),
  }

  // 3. The quote's own sums: first before store credit and gift cards, then (L7) with them, as the checkout quote.
  const unpaid = priceFromFacts({ ...withCustomer, payment: { method: 'website' } }, facts, options)
  const balance = plan.who.kind === 'customer' && facts.customer ? Number(facts.customer.store_credit_balance) : null
  const payment = choosePayment({
    sorted: plan.sorted,
    cards: facts.redeemed_gift_cards,
    today: facts.today,
    due: unpaid.totals.amountDue,
    balance,
    chosen: plan.who.kind === 'customer' ? (plan.bag.storeCredit?.amount ?? null) : null,
  })
  const finalInput: PlaceOrderInput = {
    ...withCustomer,
    payment: {
      method: 'website',
      ...(payment.storeCredit > 0 ? { storeCredit: { amount: payment.storeCredit } } : {}),
      ...(payment.giftCards.length > 0 ? { giftCards: payment.giftCards } : {}),
    },
  }
  const quote: BasketQuoteOutput = payment.storeCredit > 0 || payment.giftCards.length > 0 ? priceFromFacts(finalInput, facts, options) : unpaid
  const toPay = quote.totals.toCollect.reader

  // 4. The refusals, each as data, nothing written (T1 rolls back). Q10 first, as staff orders (W89a plan L18).
  if (pence(toPay) > 0 && facts.customer?.has_order_processing) throw websiteRefusal('order_still_processing')
  const fields = [
    ...contactFields(plan.input, plan.who),
    ...checkoutFields(plan.bag, {
      signedIn: plan.who.kind === 'customer',
      dateOfBirthHeld: Boolean(plan.ids.customer?.date_of_birth),
      // WQ131: a guest's name is asked in Contact when no other section asks it.
      nameNeeded: plan.who.kind === 'guest' && !guestNames(plan.input as GuestOrderInput),
      dateOfBirthNeeded: false,
      addressRequired: quote.postage !== null,
      bookingLeftOut: (plan.bag.bookings ?? []).map(() => false),
      eventLeftOut: (plan.bag.events ?? []).map(() => false),
      today: facts.today,
    }),
    ...(payment.storeCreditInvalid ? [{ path: 'storeCredit.amount', reason: 'invalid', message: fieldWords('invalid', 'storeCredit') }] : []),
    ...(plan.input.payWith === 'saved_card' && !(facts.customer?.saved_payment_method_id && facts.customer.stripe_customer_id)
      ? [{ path: 'payWith', reason: 'invalid', message: 'There is no saved card on your account. Choose another way to pay.' }]
      : []),
  ]
  if (fields.length > 0) throw websiteRefusal('details_needed', { fields })
  const ticks = missingTicks(plan, facts)
  if (ticks.length > 0) throw websiteRefusal('terms_needed', { ticks })
  if (plan.sorted.some((row) => row.problem?.reason === 'too_many_tries')) throw websiteRefusal('too_many_tries', { message: CODE_WORDS.too_many_tries })
  const discount = discountProblem(quote.problems)
  const codes = [
    ...payment.codes.flatMap((row) => (row.problem && row.problem.reason !== 'not_needed' ? [{ code: row.code, reason: row.problem.reason, message: row.problem.message }] : [])),
    ...(discount ? [{ code: discountCode(plan.sorted) ?? '', reason: discount.reason, message: discount.message }] : []),
  ]
  if (codes.length > 0) throw websiteRefusal('code_problem', { codes })
  const [refusedCard] = [...plan.giftCardProblems]
  if (refusedCard) throw websiteRefusal('line_unavailable', { message: refusedCard[1].message, line: { kind: 'gift_card', index: refusedCard[0] }, code: 'CONFLICT' })
  const [first] = quote.problems
  if (first) {
    if (DETAILS.has(first.reason) || first.reason === 'shipping_address_required') throw websiteRefusal('details_needed', { fields: [], logDetail: first.reason })
    throw first.line ? lineRefusal(first, facts, plan.bag) : websiteRefusal('cannot_buy', { logDetail: `${first.reason}: ${first.message ?? ''}` })
  }
  const shown = plan.input.confirmed
  if (Math.round(Number(shown.amountDue) * 100) !== pence(quote.totals.amountDue) || Math.round(Number(shown.toPay) * 100) !== pence(toPay)) {
    throw websiteRefusal('total_changed', { amountDue: text(quote.totals.amountDue), toPay: text(toPay) })
  }

  // 5. The pending record (something to pay), then the writes, as staff orders.
  const lists = basketLists(finalInput)
  const bookingIds = lists.bookings.map(() => crypto.randomUUID())
  const savedCard = plan.input.payWith === 'saved_card' ? (facts.customer?.saved_payment_method_id ?? null) : null
  const details = saveIfNone(plan, quote.postage !== null)
  const snapshot: WebsiteSnapshot | null =
    pence(toPay) > 0
      ? {
          flow: 'checkout',
          method: 'website',
          channel: 'customer',
          expected_amount: toPay,
          save_address_to_customer: false,
          request_id: deps.requestId,
          save_card: plan.input.saveCard === true && savedCard === null,
          stripe_customer_id: facts.customer?.stripe_customer_id ?? null,
          ...(savedCard ? { payment_method_id: savedCard } : {}),
          ...giftCardRedemptions(finalInput),
          ...heldBookings(finalInput, bookingIds),
          ...(typeof keyLivemode === 'boolean' ? { livemode: keyLivemode } : {}),
          ...(plan.guest ? { customer_made: true as const } : {}),
          ...(details ? { save_if_none: details } : {}),
        }
      : null
  const actor = { type: 'customer' as const, id: customerId }
  const placeOptions = { actor, requestId: deps.requestId, ...(deps.giftCardCode ? { giftCardCode: deps.giftCardCode } : {}) }
  const holderWaivers = { safety: plan.safetyVersion, eventWaiver: plan.input.agreed.eventWaiver === true }
  const order = await writeOrder(tx, finalInput, lists, facts, quote, locks, placeOptions, snapshot, null, true, { orderSource: 'online', holderWaivers })
  const toWrite = bookingsToWrite(finalInput, lists, facts, quote, locks, order.sessionPassId, null, bookingIds, true, plan.safetyVersion)
  const written = toWrite.length > 0 ? await writeBookings(tx, toWrite, bookingsOrderPart(lists, quote, order, null)) : []
  if (!snapshot && details) {
    const address = details.address ? (quote.delivery?.address ?? null) : null
    await tx.query(SAVE_IF_NONE_SQL, [customerId, details, address])
  }

  // 6. The audit rows (order.create; order.paid when nothing was left to pay), stamped as T1's are.
  const entry = { actorType: 'customer' as const, actorId: customerId, entityType: 'order', entityId: order.orderId, requestId: deps.requestId }
  await audit.recordAll(tx, [
    {
      ...entry,
      action: 'order.create',
      details: {
        channel: 'website',
        method: 'website',
        orderNumber: order.orderNumber,
        bookingIds: written,
        eventBookingIds: order.eventBookingIds,
        giftCardIds: order.giftCards.map((card) => card.id),
        sessionPassId: order.sessionPassId,
        postage: quote.postage ? { method: quote.postage.method, amount: quote.postage.amount } : null,
        orderTotal: quote.totals.orderTotal,
        promo: quote.promo ? { code: quote.promo.code, discount: quote.promo.discountTotal } : null,
        amountDue: quote.totals.amountDue,
        giftCards: lists.giftCardsUsed.map((card) => ({ giftCardId: card.giftCardId, amount: card.amount })),
        storeCredit: quote.totals.storeCreditApplied,
        toPay,
        confirmed: plan.input.confirmed,
        ...(plan.guest ? { customerMade: true } : {}),
        ...(snapshot ? { awaitsWebsite: true } : {}),
      },
    },
    ...(snapshot
      ? []
      : [{ ...entry, action: 'order.paid', details: { method: order.paymentMethod, collected: 0, giftCard: quote.totals.giftCardApplied, storeCredit: quote.totals.storeCreditApplied } }]),
  ])
  return { customerId, orderId: order.orderId, orderNumber: order.orderNumber, toPay, snapshot }
}

// --- The PaymentIntent (W89a plan 3.1 step 5)

/** The order T1 committed pending, waiting for its PaymentIntent. */
export interface PendingWebsite {
  orderId: string
  orderNumber: number
  customerId: string
  snapshot: WebsiteSnapshot
}

/**
 * The intent's request, from the order's id, number, customer and pending record only, so a retry is the same request
 * under the same key: the Worker's own figure, gbp, cards only (Apple Pay and Google Pay are cards: Klarna, Link and the
 * rest never show, W89a plan L8), the saved card when the customer chose it, a reusable card asked for when they ticked
 * "Save this card", the order in the metadata (`flow: 'website'`, which the webhook acts on), and "Paddock order" with
 * its number. No `receipt_email`: Stripe's receipts stay off (W89a plan 6.4).
 */
export function websiteIntentRequest(pending: PendingWebsite, stripeCustomerId: string): Stripe.PaymentIntentCreateParams {
  const { snapshot } = pending
  return {
    amount: pence(snapshot.expected_amount),
    currency: 'gbp',
    customer: stripeCustomerId,
    payment_method_types: ['card'],
    ...(snapshot.payment_method_id ? { payment_method: snapshot.payment_method_id } : {}),
    ...(snapshot.save_card ? { setup_future_usage: 'off_session' as const } : {}),
    metadata: { supabase_customer_id: pending.customerId, order_id: pending.orderId, flow: 'website' },
    description: `Paddock order PAD-${pending.orderNumber}`,
  }
}

export type WebsiteIntentAnswer =
  | { outcome: 'created'; paymentIntent: Stripe.PaymentIntent; stripeCustomerId: string }
  /** No intent exists: nothing can be taken, so the order is undone. */
  | { outcome: 'definite'; detail: string }
  /** An intent may exist: held, never undone here; reconcile decides. */
  | { outcome: 'unknown'; detail: string }

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** The reader's way (reader-intent.ts): the Stripe customer, then one create, sent once more on no clear answer. */
export async function createWebsiteIntent(db: Db, stripe: StripeClient, pending: PendingWebsite, timing: StripeTiming | undefined): Promise<WebsiteIntentAnswer> {
  let stripeCustomerId: string
  try {
    stripeCustomerId = await ensureStripeCustomer(db, stripe, { id: pending.customerId, stripeCustomerId: pending.snapshot.stripe_customer_id }, timing)
  } catch (err) {
    return { outcome: 'definite', detail: `Finding the Stripe customer: ${explain(err)}` }
  }
  const request = websiteIntentRequest(pending, stripeCustomerId)
  const key = stripeIdempotencyKey(pending.orderId, 'website-intent')
  let last = ''
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let options: Stripe.RequestOptions
    try {
      options = sendOptions(timing, { idempotencyKey: key })
    } catch (err) {
      if (attempt === 1) return { outcome: 'definite', detail: explain(err) }
      return { outcome: 'unknown', detail: `${last} (not sent again: ${explain(err)})` }
    }
    try {
      return { outcome: 'created', paymentIntent: await stripe.paymentIntents.create(request, options), stripeCustomerId }
    } catch (err) {
      const failure = readStripeFailure(err)
      const refusedKey = err instanceof Error && (err.name === 'StripeAuthenticationError' || err.name === 'StripePermissionError')
      if (failure.outcome === 'definite' || (refusedKey && attempt === 1)) return { outcome: 'definite', detail: explain(err) }
      last = explain(err)
    }
  }
  return { outcome: 'unknown', detail: last }
}

/**
 * Writes the intent onto the pending record, in its own transaction (Postgres's limits bound it), only while the order
 * is still a pending website order with no other intent. False when nothing was written.
 */
export async function recordWebsiteIntent(db: Db, orderId: string, paymentIntent: Pick<Stripe.PaymentIntent, 'id' | 'livemode'>, stripeCustomerId: string): Promise<boolean> {
  const written = await db.transaction((tx) =>
    tx.query<{ id: string }>(
      `UPDATE orders
       SET reader_payment = reader_payment
             || jsonb_build_object('payment_intent_id', $2::text, 'stripe_customer_id', $3::text, 'livemode', $4::boolean),
           updated_at = now()
       WHERE id = $1::uuid AND payment_status = 'pending' AND reader_payment->>'method' = 'website'
         AND COALESCE(reader_payment->>'payment_intent_id', $2::text) = $2::text
       RETURNING id`,
      [orderId, paymentIntent.id, stripeCustomerId, paymentIntent.livemode]
    )
  )
  return written.length === 1
}

// --- The order

/**
 * POST /api/v1/{customer|shop}/orders, after the route's switch, rate limit and Turnstile. Everything up to T1 only
 * reads; T1 is all or nothing; after it the PaymentIntent (the order then waits, holding its claims, for settle).
 */
export async function placeWebsiteOrder(db: Db, input: CustomerOrderInput | GuestOrderInput, who: WebsiteWho, deps: WebsiteOrderDeps): Promise<WebsiteOrderOutput> {
  // A membership or pass: W89d's (the subscription, its card, its compensation).
  if (input.membership || input.sessionPass) throw websiteRefusal('not_built')
  const customer = who.kind === 'customer' ? who.customerId : null
  const typed = codesTyped({ codes: input.codes })
  const ids = await readBagIds(db, input, customer, typed)
  const sorted = await sortCodes(typed, ids, deps.codeLimiter)
  const held = customer ? (ids.customer?.date_of_birth ?? null) : null
  const bag: BagQuoteInput = withHeldDateOfBirth({ ...input, mode: 'checkout' }, held)
  const mapped = mapBag(bag, ids, customer, discountCode(sorted))

  // A guest's record, decided before T1 (made as T1's first statement): its email and names must be whole.
  let guest: GuestRecord | null = null
  if (who.kind === 'guest') {
    const sent = input as GuestOrderInput
    const email = newCustomerEmail(sent.contact.email)
    const names = guestNames(sent)
    if (email && names) {
      guest = {
        email,
        firstName: names.firstName.slice(0, CUSTOMER_FIELD_LIMITS.name),
        lastName: names.lastName.slice(0, CUSTOMER_FIELD_LIMITS.name),
        phone: trimmed(sent.contact.phone) || null,
        dateOfBirth: holderDateOfBirth(bag),
        emailNews: sent.contact.emailNews === true,
        textNews: sent.contact.textNews === true,
      }
    }
  }

  // The Health & Safety version (WQ94), only when the customer attends something: read before T1, refused if unreadable.
  let safetyVersion: string | null = null
  if (attendsAnything(bag) && input.agreed.safety === true) {
    safetyVersion = await deps.waiverVersion()
    if (!safetyVersion) throw websiteRefusal('waiver_unavailable')
  }

  const plan: WebsitePlan = {
    who,
    bag,
    input,
    guest,
    ids,
    sorted,
    basket: mapped.basket,
    giftCardProblems: new Map([...mapped.giftCardProblems].map(([k, problem]) => [k, { message: problem.message }])),
    safetyVersion,
  }
  // A guest whose email or names aren't whole: refused in T1 with every field (nothing is made before that).
  if (who.kind === 'guest' && !guest) {
    const fields = [
      ...contactFields(input, who),
      ...(guestNames(input as GuestOrderInput) ? [] : [
        { path: 'buyer.firstName', reason: 'required', message: fieldWords('required', 'firstName') },
        { path: 'buyer.lastName', reason: 'required', message: fieldWords('required', 'lastName') },
      ]),
    ]
    throw websiteRefusal('details_needed', { fields })
  }

  // The Stripe client before T1, when something may be paid, so a missing key fails with nothing written (W10).
  const stripe = deps.stripe()
  const seen: T1Seen = { bookingDays: [] }
  let placed: WebsiteT1
  try {
    placed = await inTransaction(db, (tx) => websiteT1(tx, plan, deps, stripe.keyLivemode, seen), seen)
  } catch (err) {
    throw forTheWebsite(err)
  }

  const token = who.kind === 'guest' ? await deps.orderToken(placed.orderId) : undefined
  const answer = { orderId: placed.orderId, orderNumber: `PAD-${placed.orderNumber}`, ...(token ? { token } : {}) }
  if (!placed.snapshot) return { ...answer, status: 'paid', payment: null }

  // After T1 committed: the PaymentIntent, under the order's key, by the request's deadline.
  const pending: PendingWebsite = { orderId: placed.orderId, orderNumber: placed.orderNumber, customerId: placed.customerId, snapshot: placed.snapshot }
  const timing = stripeTiming(deps.startedAt, deps.now ?? Date.now)
  const made = await createWebsiteIntent(db, stripe, pending, timing)
  if (made.outcome === 'definite') {
    const actor = { type: 'customer' as const, id: placed.customerId }
    try {
      await undoOrder(db, placed.orderId, { actor, requestId: deps.requestId, why: `The website payment couldn't be started. ${made.detail}` })
    } catch (err) {
      // Nothing can be taken (no intent), so the refusal still stands; reconcile undoes the order.
      throw websiteRefusal('payment_not_started', { logDetail: `The undo failed: ${explain(err)}` })
    }
    // W89c2 (S6): a guest's record the undo removed takes its Stripe customer with it (reconcile, if this fails).
    await deleteMadeStripeCustomers(db, stripe, { actor, requestId: deps.requestId, orderId: placed.orderId, limit: 1, timing })
    throw websiteRefusal('payment_not_started', { logDetail: made.detail })
  }
  if (made.outcome === 'unknown') throw websiteRefusal('payment_unconfirmed', { orderId: placed.orderId, logDetail: made.detail })
  const { paymentIntent, stripeCustomerId } = made
  const clientSecret = paymentIntent.client_secret
  let recorded = false
  try {
    recorded = Boolean(clientSecret) && (await recordWebsiteIntent(db, placed.orderId, paymentIntent, stripeCustomerId))
  } catch (err) {
    throw websiteRefusal('payment_unconfirmed', { orderId: placed.orderId, logDetail: `${paymentIntent.id} could not be written onto the order: ${explain(err)}` })
  }
  // No secret reaches the page, so nothing can be paid on it: reconcile cancels the intent and undoes the order.
  if (!recorded || !clientSecret) throw websiteRefusal('payment_unconfirmed', { orderId: placed.orderId, logDetail: `${paymentIntent.id} was not written onto the order` })
  return {
    ...answer,
    status: 'pending_payment',
    payment: { paymentIntentId: paymentIntent.id, clientSecret, amount: text(placed.toPay), savedCard: Boolean(placed.snapshot.payment_method_id) },
  }
}

// --- The email check (W89a plan L20; WQ140)

/**
 * POST /api/v1/shop/checkout/email, after the route's switch, rate limit and Turnstile: whether an email already has
 * an account (in any case), so the page asks for the emailed code before anything is paid. Answers nothing else.
 */
export async function checkoutEmailOnFile(db: Queryable, email: string): Promise<{ onFile: boolean }> {
  const clean = newCustomerEmail(email)
  if (!clean) throw websiteRefusal('details_needed', { fields: [{ path: 'email', reason: 'invalid', message: fieldWords('invalid', 'email') }] })
  const [row] = await db.query<{ on_file: boolean }>('SELECT EXISTS (SELECT 1 FROM customers WHERE lower(email) = lower($1)) AS on_file', [clean])
  return { onFile: row?.on_file === true }
}
