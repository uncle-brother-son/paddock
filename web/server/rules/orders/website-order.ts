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
// W89d (W89a plan 3.3, L9, L10; WQ120, WQ136, WQ140, WQ141): a membership or a pass in the order. A pass is a line like
// any other (written by T1, a booking in the same order drawing on it within its band terms). A membership's first
// payment is in the one PaymentIntent with the rest (its subscription's first invoice covered by a coupon, as the
// reader's), the card asked for for its renewals (`setup_future_usage`); with nothing to pay today a SetupIntent
// (`<orderId>:website-setup`) saves the card instead. Its Stripe price is checked before either is made. Settle starts
// the subscription (website-settle.ts). The buyer gives a name and a date of birth (18 or over), and ticks the
// membership agreement. The routes check the switch, the rate limit and Turnstile first.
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
import { newsConsentEntries, newsConsentsOn, NO_NEWS_TICKS } from '@/server/rules/customer/news-consents'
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
  isMembershipProblem,
  isPassProblem,
  mapBag,
  onlineOf,
  orderWaiverTicks,
  productWords,
  quoteBag,
  readBagIds,
  type BagExtras,
  type BagIdsWithCodes,
  type BagSessionExtra,
} from './bag-quote'
import { BAG_WORDS } from './bag-words'
import { readBookNowRecord } from './book-now'
import { basketLists, lineRef, type BasketLists } from './basket-lists'
import { CODE_WORDS, fieldWords } from './checkout-words'
import { buyerOwes, checkoutFields, choosePayment, codesTyped, discountCode, discountProblem, giftCardIdsToRead, sortCodes, type CodeLimiter, type SortedCode } from './checkout-quote'
import { pence } from './collect-saved-card'
import { loadBasketFactsWith, type BasketFacts } from './load-basket'
import { lockForOrder } from './locks'
import { deleteMadeStripeCustomers } from './made-customer-stripe'
import { checkMembershipPrice } from './membership'
import { giftCardRedemptions, heldBookings, newsTicksOf, type WebsiteSnapshot } from './pending-order'
import {
  addonPeriodLeft,
  allocateNewMembershipPeriod,
  bookingsOrderPart,
  bookingsToWrite,
  inTransaction,
  membershipPart,
  onNewMembership,
  orderLockTargets,
  writeOrder,
  type BoughtMembership,
  type T1Seen,
} from './place-order'
import { priceFromFacts, type PriceBasketOptions } from './price-basket'
import { addMonthsToIsoDate } from '@/server/rules/time/london-time'
import { refusalCode } from './order-refusal'
import { queueOrderEmails } from '@/server/rules/email/outbox'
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
  // W90a2 (WQ149): Book now's order no longer qualifies to be placed at once.
  checkout_needed: 'CONFLICT',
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
 * W89d: the membership or the pass itself can't be bought (not on sale, no price, its Stripe price not set up or not
 * what the plan says; or, for the membership, WQ120: the customer already has one), in the bag's words, on its own line.
 */
function boughtRefusal(kind: 'membership' | 'session_pass', message: string, logDetail: string): ApiError {
  return websiteRefusal('line_unavailable', { message, line: { kind, index: 0 }, code: 'CONFLICT', logDetail })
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

/** Whether the customer attends a session in the order: its place always asks for the safety tick (L14; W90d4, WQ178). */
const attendsSession = (input: BagQuoteInput): boolean => (input.bookings ?? []).some((line) => line.accountHolderAttending !== false)

/**
 * Whether the customer attends a session or an event in the order (their own details, L14). W90d4 (WQ178): no longer
 * the safety tick by itself: an event asks for it only while its own switch is on (`ticksAsked`, read in T1).
 */
const attendsAnything = (input: BagQuoteInput): boolean => attendsSession(input) || (input.events ?? []).some((line) => line.accountHolderAttending)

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

/**
 * The same where-none save, in T1, for an order with nothing left to pay (T2 does it otherwise, finalise-order.ts).
 * W92e2: the news ticks are turned on after it, each with its audit row (`newsTicksOf`, customer/news-consents.ts).
 */
const SAVE_IF_NONE_SQL = `
UPDATE customers c
SET date_of_birth = COALESCE(c.date_of_birth, ($2::jsonb->>'date_of_birth')::date),
    phone = COALESCE(c.phone, $2::jsonb->>'phone'),
    address_line1 = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'line1' ELSE c.address_line1 END,
    address_line2 = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'line2' ELSE c.address_line2 END,
    city = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'city' ELSE c.city END,
    postcode = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'postcode' ELSE c.postcode END,
    country = CASE WHEN $3::jsonb IS NOT NULL AND c.address_line1 IS NULL THEN $3::jsonb->>'country' ELSE c.country END,
    updated_at = now()
WHERE c.id = $1::uuid
RETURNING c.id`

/**
 * W90d4 (WQ178): Confirm's two waiver ticks as this order asks them, by the checkout quote's own rule (`waiverTicks`,
 * checkout-quote.ts; an order keeps every line): the safety tick when the customer attends a session, or an event that
 * asks for the Sauna & Cold Plunge Disclaimer; the event's own waiver when they attend an event that has one.
 */
const ticksAsked = (plan: WebsitePlan, facts: BagExtras): { safety: boolean; eventWaiver: boolean } =>
  orderWaiverTicks(plan.bag, facts, { booking: () => true, event: () => true })

/**
 * The ticks the order needs that aren't ticked (W89a plan 1's Confirm; WQ94). W89d (W89a plan 3.3): the membership
 * agreement, whenever a membership is bought ("I agree to pay ... My card will be saved for renewals"). W90d4 (WQ178):
 * an event with the disclaimer switched off doesn't ask the safety tick (`ticksAsked`).
 */
function missingTicks(plan: WebsitePlan, facts: BasketFacts & BagExtras): Array<'terms' | 'safety' | 'eventWaiver' | 'membership'> {
  const agreed = plan.input.agreed
  const asked = ticksAsked(plan, facts)
  const missing: Array<'terms' | 'safety' | 'eventWaiver' | 'membership'> = []
  if (agreed.terms !== true) missing.push('terms')
  if (asked.safety && agreed.safety !== true) missing.push('safety')
  if (asked.eventWaiver && agreed.eventWaiver !== true) missing.push('eventWaiver')
  if (plan.bag.membership && agreed.membership !== true) missing.push('membership')
  return missing
}

/** W89d (backend log 10, 15b): a membership or a pass bought asks the buyer's name (a guest) and date of birth, 18 or over. */
const buysMembershipOrPass = (input: BagQuoteInput): boolean => Boolean(input.membership) || Boolean(input.sessionPass)

/**
 * W92e3 (the W92e2 report's 6.1): the name on a signed-in customer's record, "First Last" as WQ206's rename writes it on
 * their places still to come. T1 reads it under its lock on the customer's row, so a rename that committed while T1
 * waited for that row is the name written. Null for a record with no name. W92o: an account closed while T1 waited (in
 * another tab) takes no order: its owner is signed out by then, and could neither pay for one nor see it.
 */
const RECORD_NAME_SQL = `SELECT trim(trim(first_name) || ' ' || trim(last_name)) AS name, closed_at IS NOT NULL AS closed FROM customers WHERE id = $1::uuid`

async function recordName(tx: Tx, customerId: string): Promise<string | null> {
  const [row] = await tx.query<{ name: string; closed: boolean }>(RECORD_NAME_SQL, [customerId])
  if (row?.closed) throw websiteRefusal('cannot_buy', { logDetail: 'account_closed' })
  return row?.name || null
}

/**
 * W92e3 (6.1): the customer's own places named `name`: their place on each booking they attend (its first) and their
 * place at each event (the account holder's). A page opened before a rename sends the old name. Guests keep theirs; with
 * no name on the record, the page's stays.
 */
function namedFromRecord(lists: BasketLists, name: string | null): BasketLists {
  if (!name) return lists
  return {
    ...lists,
    bookings: lists.bookings.map((booking) =>
      booking.accountHolderAttending === false ? booking : { ...booking, guests: booking.guests.map((guest, i) => (i === 0 ? { ...guest, name } : guest)) }
    ),
    events: lists.events.map((event) => ({ ...event, attendees: event.attendees.map((attendee) => (attendee.isAccountHolder === true ? { ...attendee, name } : attendee)) })),
  }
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
  // W89d: a membership is in the order (on sale or not: the rule says which below).
  const membershipSent = Boolean(withCustomer.membershipPlanId)

  // 4. The refusals, each as data, nothing written (T1 rolls back). Q10 first, as staff orders (W89a plan L18). W89d: a
  //    membership counts as something to pay whatever is left for the card (its card is saved for the renewals, and
  //    settle starts its subscription), as a staff saved-card membership does (W13), so two at once can't both be held.
  //    W92lmn2 (the W92lmn review's O1): and any order at all, free or not, while the other holds a membership or pass it
  //    is buying: this one was priced with it, so it would be covered by what nobody has paid for, and keep it.
  if (facts.customer?.buying_unpaid || ((pence(toPay) > 0 || membershipSent) && facts.customer?.has_order_processing)) throw websiteRefusal('order_still_processing')
  // W89d (WQ120): read again under the customer's lock (the ids read before T1 asked it too): online, a customer with a
  // live membership can't buy another. A guest's record is new, with none. W89d2 (S1): live is `active` or `past_due`
  // (BAG_EXTRA_SQL), never the basket's own `has_active_membership`, which counts `active` for member prices.
  if (membershipSent && facts.has_live_membership) throw boughtRefusal('membership', BAG_WORDS.already_a_member, 'already_a_member')
  const buying = buysMembershipOrPass(plan.bag)
  const signedIn = plan.who.kind === 'customer'
  const dateOfBirthHeld = Boolean(plan.ids.customer?.date_of_birth)
  // W90d3 (WQ181): as the checkout quote asks it (`buyerOwes`): the buyer of a membership or pass who attends a
  // session or an event in the order gave their name and date of birth on their own place, and `buyer` is asked only
  // of one who attends nothing.
  const owes = buyerOwes({ buying, attends: attendsAnything(plan.bag), signedIn, dateOfBirthHeld })
  const fields = [
    ...contactFields(plan.input, plan.who),
    ...checkoutFields(plan.bag, {
      signedIn,
      dateOfBirthHeld,
      // WQ131: a guest's name is asked in Contact when no other section asks it. W89d: and with a membership or pass
      // (`buyer`; in Contact since W90d7), as the checkout quote asks it.
      nameNeeded: plan.who.kind === 'guest' && (owes.name || !guestNames(plan.input as GuestOrderInput)),
      // W89d (backend log 10): the buyer of a membership or pass gives a date of birth, 18 or over, unless their
      // account holds one (as the checkout quote's `contact.dateOfBirthNeeded`).
      dateOfBirthNeeded: owes.dateOfBirth,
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
  // W90d4 (WQ178): the safety tick is asked and ticked, and its version couldn't be read before T1 (an event's own
  // switch is known only here; a session's was refused before T1, as always): nothing can be recorded, so nothing is.
  if (ticksAsked(plan, facts).safety && !plan.safetyVersion) throw websiteRefusal('waiver_unavailable')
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
    // W89d: the membership or the pass itself (off sale, no price), on its own line, in the bag's words.
    if (isMembershipProblem(first)) throw boughtRefusal('membership', BAG_WORDS.not_on_sale.membership, first.reason)
    if (isPassProblem(first)) throw boughtRefusal('session_pass', BAG_WORDS.not_on_sale.session_pass, first.reason)
    throw first.line ? lineRefusal(first, facts, plan.bag) : websiteRefusal('cannot_buy', { logDetail: `${first.reason}: ${first.message ?? ''}` })
  }
  const shown = plan.input.confirmed
  if (Math.round(Number(shown.amountDue) * 100) !== pence(quote.totals.amountDue) || Math.round(Number(shown.toPay) * 100) !== pence(toPay)) {
    throw websiteRefusal('total_changed', { amountDue: text(quote.totals.amountDue), toPay: text(toPay) })
  }

  // 5. The pending record (something to pay, or W89d a membership, whose card is saved for its renewals even with
  //    nothing to pay today), then the writes, as staff orders. W92e3 (6.1): a signed-in customer's own places take the
  //    name on their record, read now, under the lock on it.
  const lists = signedIn ? namedFromRecord(basketLists(finalInput), await recordName(tx, customerId)) : basketLists(finalInput)
  const bookingIds = lists.bookings.map(() => crypto.randomUUID())
  const savedCard = plan.input.payWith === 'saved_card' ? (facts.customer?.saved_payment_method_id ?? null) : null
  const details = saveIfNone(plan, quote.postage !== null)
  // W89d (W86c1, WQ141): the membership a booking or an add-on in this order draws on is written now, as a staff buy-new
  // order writes it (active, no subscription yet, its first credit period allocated below); T2 patches it.
  const membershipLine = quote.lines.find((line) => line.kind === 'membership')
  const yearly = withCustomer.membershipBillingFrequency === 'yearly'
  const bought: BoughtMembership | null =
    membershipLine && facts.plan && onNewMembership(lists, quote)
      ? {
          id: crypto.randomUUID(),
          plan_id: facts.plan.id,
          // London dates, as staff orders; T2 patches them from Stripe's first period.
          start_date: facts.today,
          next_renewal_date: addMonthsToIsoDate(facts.today, yearly ? 12 : 1),
          addons_included: facts.plan.addons_included ?? 0,
          billing_frequency: yearly ? 'yearly' : 'monthly',
        }
      : null
  // W89d (W89a plan L9): what its subscription needs; the whole first payment is in the one payment (the coupon covers
  // the first invoice). A plan whose Stripe price isn't set up for the billing chosen can't be sold.
  const membership = membershipPart(finalInput, facts, quote, 'website', bought?.id ?? null)
  if (membership && !membership.stripe_price_id) throw boughtRefusal('membership', BAG_WORDS.not_on_sale.membership, 'membership_plan_not_synced')
  const snapshot: WebsiteSnapshot | null =
    pence(toPay) > 0 || membership
      ? {
          flow: 'checkout',
          method: 'website',
          channel: 'customer',
          expected_amount: toPay,
          save_address_to_customer: false,
          request_id: deps.requestId,
          // W89d (W89a plan 3.4): a membership's card is always saved for its renewals: a new card becomes the customer's
          // one saved card (and every live membership follows it, W42); their saved card is theirs already.
          save_card: membership ? savedCard === null : plan.input.saveCard === true && savedCard === null,
          stripe_customer_id: facts.customer?.stripe_customer_id ?? null,
          ...(savedCard ? { payment_method_id: savedCard } : {}),
          ...giftCardRedemptions(finalInput),
          ...heldBookings(finalInput, bookingIds),
          ...(typeof keyLivemode === 'boolean' ? { livemode: keyLivemode } : {}),
          ...(plan.guest ? { customer_made: true as const } : {}),
          ...(details ? { save_if_none: details } : {}),
          ...(membership ? { membership } : {}),
        }
      : null
  const actor = { type: 'customer' as const, id: customerId }
  const placeOptions = { actor, requestId: deps.requestId, ...(deps.giftCardCode ? { giftCardCode: deps.giftCardCode } : {}) }
  const holderWaivers = { safety: plan.safetyVersion, eventWaiver: plan.input.agreed.eventWaiver === true }
  const order = await writeOrder(tx, finalInput, lists, facts, quote, locks, placeOptions, snapshot, bought, true, { orderSource: 'online', holderWaivers })
  const newMembership = bought ? { id: bought.id, creditPeriodId: await allocateNewMembershipPeriod(tx, bought.id) } : null
  const toWrite = bookingsToWrite(finalInput, lists, facts, quote, locks, order.sessionPassId, newMembership, bookingIds, true, plan.safetyVersion)
  const written = toWrite.length > 0 ? await writeBookings(tx, toWrite, bookingsOrderPart(lists, quote, order, newMembership?.id ?? null, addonPeriodLeft(facts))) : []
  if (!snapshot && details) {
    const address = details.address ? (quote.delivery?.address ?? null) : null
    await tx.query(SAVE_IF_NONE_SQL, [customerId, details, address])
  }
  // W92e2 (the W92e report's 8.1): the consents this T1 turned on, each with its row below: a guest's, written with
  // their new record; a signed-in customer's ticks, here when nothing is left to pay (T2 turns them on otherwise).
  const consentsOn = plan.guest
    ? { emailNews: plan.guest.emailNews, textNews: plan.guest.textNews }
    : !snapshot && details
      ? await newsConsentsOn(tx, customerId, newsTicksOf(details))
      : NO_NEWS_TICKS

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
        // W89d: as a staff order's row names its membership (place-order.ts).
        ...(membership
          ? {
              membership: {
                planId: membership.plan_id,
                billingFrequency: membership.billing_frequency,
                firstPayment: membership.first_payment_amount,
                firstInvoice: membership.first_invoice,
                coupon: membership.coupon_amount,
                rowId: membership.membership_row_id ?? null,
              },
            }
          : {}),
      },
    },
    ...(snapshot
      ? []
      : [{ ...entry, action: 'order.paid', details: { method: order.paymentMethod, collected: 0, giftCard: quote.totals.giftCardApplied, storeCredit: quote.totals.storeCreditApplied } }]),
    ...newsConsentEntries(customerId, deps.requestId, consentsOn, 'checkout', order.orderId),
  ])
  // W89f (L13): an order paid here (nothing left to pay) owes its emails now, in T1's transaction, as T2's do.
  if (!snapshot) await queueOrderEmails(tx, order.orderId)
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
 * its number. No `receipt_email`: Stripe's receipts stay off (W89a plan 6.4). W89d (W89a plan 3.1 step 5, L9): a
 * membership asks for the card to be kept too, whichever card pays: its renewals are charged to it off-session.
 */
export function websiteIntentRequest(pending: PendingWebsite, stripeCustomerId: string): Stripe.PaymentIntentCreateParams {
  const { snapshot } = pending
  return {
    amount: pence(snapshot.expected_amount),
    currency: 'gbp',
    customer: stripeCustomerId,
    payment_method_types: ['card'],
    ...(snapshot.payment_method_id ? { payment_method: snapshot.payment_method_id } : {}),
    ...(snapshot.save_card || snapshot.membership ? { setup_future_usage: 'off_session' as const } : {}),
    metadata: { supabase_customer_id: pending.customerId, order_id: pending.orderId, flow: 'website' },
    description: `Paddock order PAD-${pending.orderNumber}`,
  }
}

/**
 * W89d (W89a plan L10): a membership with nothing to pay today (store credit or gift cards cover its first payment and
 * the rest): its card is saved with no charge by a SetupIntent, which the customer confirms in the browser, before its
 * subscription is started. The same parts as the payment's request (the customer, cards only, the saved card when
 * chosen, the order in the metadata, its number), for off-session use, under `<orderId>:website-setup`.
 */
export function websiteSetupRequest(pending: PendingWebsite, stripeCustomerId: string): Stripe.SetupIntentCreateParams {
  const { snapshot } = pending
  return {
    customer: stripeCustomerId,
    payment_method_types: ['card'],
    usage: 'off_session',
    ...(snapshot.payment_method_id ? { payment_method: snapshot.payment_method_id } : {}),
    metadata: { supabase_customer_id: pending.customerId, order_id: pending.orderId, flow: 'website' },
    description: `Paddock order PAD-${pending.orderNumber}`,
  }
}

/** W89d: whether the order's card is only to be saved (a membership with nothing to pay today, W89a plan L10). */
export const onlySavesTheCard = (snapshot: Pick<WebsiteSnapshot, 'expected_amount' | 'membership'>): boolean => Boolean(snapshot.membership) && pence(snapshot.expected_amount) === 0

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

/** W89d (W89a plan L10): the card-save's way, as the payment's: the Stripe customer, then one create, sent once more on no clear answer. */
export type WebsiteSetupAnswer =
  | { outcome: 'created'; setupIntent: Stripe.SetupIntent; stripeCustomerId: string }
  | { outcome: 'definite'; detail: string }
  | { outcome: 'unknown'; detail: string }

export async function createWebsiteSetup(db: Db, stripe: StripeClient, pending: PendingWebsite, timing: StripeTiming | undefined): Promise<WebsiteSetupAnswer> {
  let stripeCustomerId: string
  try {
    stripeCustomerId = await ensureStripeCustomer(db, stripe, { id: pending.customerId, stripeCustomerId: pending.snapshot.stripe_customer_id }, timing)
  } catch (err) {
    return { outcome: 'definite', detail: `Finding the Stripe customer: ${explain(err)}` }
  }
  const request = websiteSetupRequest(pending, stripeCustomerId)
  const key = stripeIdempotencyKey(pending.orderId, 'website-setup')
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
      return { outcome: 'created', setupIntent: await stripe.setupIntents.create(request, options), stripeCustomerId }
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
 * W89d: writes the card-save onto the pending record as the payment's is written (`setup_intent_id`, never
 * `payment_intent_id`: nothing may read it as a card payment), only while the order is still a pending website order
 * with no other. False when nothing was written.
 */
export async function recordWebsiteSetup(db: Db, orderId: string, setupIntent: Pick<Stripe.SetupIntent, 'id' | 'livemode'>, stripeCustomerId: string): Promise<boolean> {
  const written = await db.transaction((tx) =>
    tx.query<{ id: string }>(
      `UPDATE orders
       SET reader_payment = reader_payment
             || jsonb_build_object('setup_intent_id', $2::text, 'stripe_customer_id', $3::text, 'livemode', $4::boolean),
           updated_at = now()
       WHERE id = $1::uuid AND payment_status = 'pending' AND reader_payment->>'method' = 'website'
         AND NOT reader_payment ? 'payment_intent_id'
         AND COALESCE(reader_payment->>'setup_intent_id', $2::text) = $2::text
       RETURNING id`,
      [orderId, setupIntent.id, stripeCustomerId, setupIntent.livemode]
    )
  )
  return written.length === 1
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

// --- W90a2 (WQ149): Book now

/**
 * The booking panel's Book now with nothing to pay (`bookNow: true`): the checkout quote is asked again for the order as
 * sent, at the Health & Safety version read now, and anything but `direct` is refused (`checkout_needed`, nothing
 * written: the panel goes on to the checkout). Then the order the rest of this file places: each booking's one place is
 * the customer's own, named from their record (their held date of birth is added as for any order), and the Terms and
 * the Health & Safety waiver are their earlier acceptance carried over, recorded at that version (`agreed` as sent is
 * not read). T1 still asks everything again under its locks, `confirmed` included (a credit used since: `total_changed`).
 */
async function bookNowOrder(db: Db, input: CustomerOrderInput, customerId: string, deps: WebsiteOrderDeps): Promise<{ input: CustomerOrderInput; version: string }> {
  const version = await deps.waiverVersion()
  if (!version) throw websiteRefusal('checkout_needed', { logDetail: 'Book now: the Health & Safety version could not be read' })
  // The codes are not counted again here (the order's own read counts them).
  const quote = await quoteBag(db, { ...input, mode: 'checkout' }, customerId, { codeLimiter: null, waiverVersion: async () => version })
  if (quote.checkout?.bookNow !== 'direct') throw websiteRefusal('checkout_needed', { logDetail: 'Book now: the checkout quote answered checkout' })
  const record = await readBookNowRecord(db, customerId, version)
  if (!record?.accepted) throw websiteRefusal('checkout_needed', { logDetail: 'Book now: no earlier acceptance at this version' })
  return {
    version,
    input: {
      ...input,
      bookings: (input.bookings ?? []).map((line) => ({ ...line, guests: [{ name: record.name }], accountHolderAttending: true })),
      agreed: { terms: true, safety: true },
    },
  }
}

// --- The order

/**
 * POST /api/v1/{customer|shop}/orders, after the route's switch, rate limit and Turnstile. Everything up to T1 only
 * reads; T1 is all or nothing; after it the PaymentIntent (the order then waits, holding its claims, for settle).
 */
export async function placeWebsiteOrder(db: Db, sent: CustomerOrderInput | GuestOrderInput, who: WebsiteWho, deps: WebsiteOrderDeps): Promise<WebsiteOrderOutput> {
  // W90a2 (WQ149): Book now, asked again (a guest's body can't carry it: the contract has no `bookNow` there).
  const bookNow = who.kind === 'customer' && (sent as CustomerOrderInput).bookNow === true ? await bookNowOrder(db, sent as CustomerOrderInput, who.customerId, deps) : null
  const input = bookNow ? bookNow.input : sent
  const customer = who.kind === 'customer' ? who.customerId : null
  const typed = codesTyped({ codes: input.codes })
  const ids = await readBagIds(db, input, customer, typed)
  const sorted = await sortCodes(typed, ids, deps.codeLimiter)
  const held = customer ? (ids.customer?.date_of_birth ?? null) : null
  const bag: BagQuoteInput = withHeldDateOfBirth({ ...input, mode: 'checkout' }, held)
  const mapped = mapBag(bag, ids, customer, discountCode(sorted))
  // W89d (WQ120): online, a signed-in customer with a live membership can't buy another. The bag quote leaves it
  // out; the order refuses it, in the bag's words, rather than place an order without it. T1 asks again under the lock.
  if (mapped.alreadyAMember) throw boughtRefusal('membership', BAG_WORDS.already_a_member, 'already_a_member')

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
  // W90a2 (WQ149): Book now's is the version the customer accepted before, read once (bookNowOrder).
  // W90d4 (WQ178): unreadable, an order with a session the customer attends is refused here, as before. One whose only
  // places are events' is decided in T1, where each event's own switch is read: an event that doesn't ask for the
  // disclaimer needs no version, so it is never refused for one.
  let safetyVersion: string | null = bookNow?.version ?? null
  if (!safetyVersion && attendsAnything(bag) && input.agreed.safety === true) {
    safetyVersion = await deps.waiverVersion()
    if (!safetyVersion && attendsSession(bag)) throw websiteRefusal('waiver_unavailable')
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

  // After T1 committed: the PaymentIntent (W89d: or, a membership with nothing to pay today, the SetupIntent), under the
  // order's key, by the request's deadline.
  const pending: PendingWebsite = { orderId: placed.orderId, orderNumber: placed.orderNumber, customerId: placed.customerId, snapshot: placed.snapshot }
  const timing = stripeTiming(deps.startedAt, deps.now ?? Date.now)
  const actor = { type: 'customer' as const, id: placed.customerId }
  /** Nothing can be taken (no intent): the one undo, and the refusal stands whatever it answers (reconcile undoes it if it fails). */
  const undoThenRefuse = async (why: string, refusal: ApiError): Promise<never> => {
    try {
      await undoOrder(db, placed.orderId, { actor, requestId: deps.requestId, why })
    } catch (err) {
      throw new ApiError(refusal.code, refusal.message, { details: refusal.details, logDetail: `The undo failed: ${explain(err)}` })
    }
    // W89c2 (S6): a guest's record the undo removed takes its Stripe customer with it (reconcile, if this fails).
    await deleteMadeStripeCustomers(db, stripe, { actor, requestId: deps.requestId, orderId: placed.orderId, limit: 1, timing })
    throw refusal
  }

  // W89d (W13, as the reader checks it before the tap): a membership's Stripe price, before anything can be paid, so
  // nothing is taken for a membership that can't be set up (settle checks it again before the subscription). Refused,
  // nothing was taken: the undo.
  const membership = placed.snapshot.membership
  if (membership) {
    const price = await checkMembershipPrice(stripe, membership, timing)
    if (!price.ok) {
      const why = `The membership's Stripe price was refused before the payment: ${price.reason}`
      // Not read at all (no answer, a refused key): the payment couldn't be started. Read and not what the plan says: not on sale.
      const refusal =
        price.reason === 'membership_subscription_failed'
          ? websiteRefusal('payment_not_started', { logDetail: `${price.reason}: ${price.message}` })
          : boughtRefusal('membership', BAG_WORDS.not_on_sale.membership, `${price.reason}: ${price.message}`)
      return undoThenRefuse(why, refusal)
    }
  }

  if (onlySavesTheCard(placed.snapshot)) return startWebsiteSetup(db, stripe, pending, timing, answer, undoThenRefuse)

  const made = await createWebsiteIntent(db, stripe, pending, timing)
  if (made.outcome === 'definite') return undoThenRefuse(`The website payment couldn't be started. ${made.detail}`, websiteRefusal('payment_not_started', { logDetail: made.detail }))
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
    payment: { kind: 'payment', paymentIntentId: paymentIntent.id, clientSecret, amount: text(placed.toPay), savedCard: Boolean(placed.snapshot.payment_method_id) },
  }
}

/**
 * W89d (W89a plan L10): a membership with nothing to pay today: the SetupIntent that saves its card (`<orderId>:website-
 * setup`), written onto the order, answered `pending_payment` with `kind: 'setup'` for the browser to confirm. Settle
 * then starts the subscription (website-settle.ts). A definite refusal (no SetupIntent exists) is the undo; no clear
 * answer leaves the order held for reconcile, which undoes it (no secret reached the page, and a card-save takes no money).
 */
async function startWebsiteSetup(
  db: Db,
  stripe: StripeClient,
  pending: PendingWebsite,
  timing: StripeTiming,
  answer: Pick<WebsiteOrderOutput, 'orderId' | 'orderNumber' | 'token'>,
  undoThenRefuse: (why: string, refusal: ApiError) => Promise<never>
): Promise<WebsiteOrderOutput> {
  const made = await createWebsiteSetup(db, stripe, pending, timing)
  if (made.outcome === 'definite') return undoThenRefuse(`The website card-save couldn't be started. ${made.detail}`, websiteRefusal('payment_not_started', { logDetail: made.detail }))
  if (made.outcome === 'unknown') throw websiteRefusal('payment_unconfirmed', { orderId: pending.orderId, logDetail: made.detail })
  const { setupIntent, stripeCustomerId } = made
  const clientSecret = setupIntent.client_secret
  let recorded = false
  try {
    recorded = Boolean(clientSecret) && (await recordWebsiteSetup(db, pending.orderId, setupIntent, stripeCustomerId))
  } catch (err) {
    throw websiteRefusal('payment_unconfirmed', { orderId: pending.orderId, logDetail: `${setupIntent.id} could not be written onto the order: ${explain(err)}` })
  }
  if (!recorded || !clientSecret) throw websiteRefusal('payment_unconfirmed', { orderId: pending.orderId, logDetail: `${setupIntent.id} was not written onto the order` })
  return {
    ...answer,
    status: 'pending_payment',
    payment: { kind: 'setup', setupIntentId: setupIntent.id, clientSecret, amount: text(0), savedCard: Boolean(pending.snapshot.payment_method_id) },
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
