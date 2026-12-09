// Brief W92i (the W92 plan's 5.2 "W92i"; Q-A3, R1, R4, R7; WQ224; the plan's surprise 5): the website's "Save card and
// pay" and "Pay": a member pays their own failed renewal, as the two customer routes call it. The rule is W47r's own
// ("Try the payment again now", memberships/retry-payment.ts) with the customer as the caller: this file finds the
// membership theirs, turns the rule's quote into the website's (no Stripe id), checks the figures the customer confirmed
// against the quote as it is now (R7: the site never sums, and the page never says what to charge), hands the press the
// invoice and the card that quote named, and puts every refusal, and a payment with no clear end, into the customer's
// words (payment-words.ts), so no desk sentence, no word of Stripe's own request errors and no id reach the website.
//
//   GET  .../retry-payment/quote   `quoteOwnPaymentRetry`: theirs (else not found); W47r's quote, read only (the row,
//                                  Stripe's subscription and its newest invoice, the card and the turns). The amount is
//                                  Stripe's `amount_remaining`; it is given whenever a card save would let it be paid
//                                  (no card saved yet, or the saved card not yet the subscription's), for "Save card and
//                                  pay"; `canPay` only when the saved card can be charged as things stand, for "Pay".
//                                  W92i2 (the batch 3 review's S1): not while a card step of the customer's is open. A
//                                  save is then in hand, a second one would only wait behind it, and the page must not
//                                  ask for a card again: no amount, with `card_not_ready`'s words. W92i3: with no save
//                                  in hand the same guard is `card_not_usable` (its own words: waiting changes nothing).
//   POST .../retry-payment         `payOwnFailedRenewal`:
//                                    1. theirs (else not found, nothing read from Stripe)
//                                    2. W47r's quote now. Blocked: refused, in the website's words. What the customer
//                                       confirmed (the amount as text, the card's brand and last four) must be what it
//                                       shows: else `figures_changed`, with the quote as it now stands, nothing taken.
//                                    3. W47r's press (`pressRetry`) with the customer as the actor and the invoice and
//                                       card that quote named: its own reads again, then P1 under the customer's lock
//                                       and the membership's (theirs; the subscription's card is the saved card and no
//                                       card step is open, R4; the invoice, the amount and the card still the quote's;
//                                       the `started` record), then the ONE send, naming the saved card as it is under
//                                       the lock, keyed from the record. Paid: the webhook's own write (the flagged
//                                       bookings confirmed, the membership active).
//                                  A decline is the bank's words and nothing changed. A card whose bank wants the
//                                  customer to confirm (3D Secure) is said so, with "call us": nobody can confirm it
//                                  from here. When Stripe leaves that payment waiting on them, W47r holds the record
//                                  (no second payment until it ends), and the quote and every press say "call us"
//                                  again, never "you don't need to pay again". No clear end: held for the automatic
//                                  check, and said plainly in the answer (`confirming`), as W92h's.
//
// What changed between the page and the press is caught twice: step 2 holds the page's figures against the quote, and
// P1 holds that quote's invoice, amount and card against the row under its locks.
//
// A database failure before the record is written rolled everything back: a definite refusal (`try_again`), so the page
// lets its key go. Only P1's COMMIT with no answer stays INTERNAL (the record may be written; nothing was sent), and the
// route doesn't keep that answer (`internalNotStored`): the same press again runs, and finds the record held or none.
//
// No email (the brief): a paid retry sends none today, from the desk or from Stripe's notice, so the customer's sends
// none either.
import 'server-only'
import type { CustomerContext, CustomerPaymentRefusalReason, CustomerPaymentRetryFigures, CustomerPaymentRetryInput, CustomerPaymentRetryOutput, CustomerPaymentRetryQuote, RetryPaymentQuoteOutput } from '@/contracts'
import { DbCommitUnknownError, DbError, postgresRefusal, type Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { readMembershipFacts } from '@/server/rules/memberships/cancel'
import { openSteps } from '@/server/rules/memberships/left'
import { openRetryWaitingOn, PAID_AFTER_END, pressRetry, retryPaymentQuote, type RetryPressed } from '@/server/rules/memberships/retry-payment'
import type { StripeClient } from '@/server/stripe/client'
import { CARD_NOT_USABLE, CUSTOMER_PAYMENT_WORDS as WORDS, paymentRefusal, paymentRefusalWords } from './payment-words'

/** What the quote needs beyond the membership: Stripe, and the request's start (for the Stripe deadline). */
export interface CustomerPaymentReading {
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  stripe: () => StripeClient
  /** The clock (tests). */
  now?: () => number
}

/** What the press needs: the customer (the token's) and the request too. */
export interface CustomerPaymentPress extends CustomerPaymentReading {
  customer: CustomerContext
  requestId: string
}

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
const ruleReasonOf = (err: ApiError): string => (err.details as { reason?: string } | undefined)?.reason ?? 'refused'

/** Pounds as the site's money text ("45.00"), from the rule's pounds (Stripe's pence over a hundred). */
function moneyOf(pounds: number): string {
  const pence = Math.round(pounds * 100)
  return `${Math.trunc(pence / 100)}.${String(pence % 100).padStart(2, '0')}`
}

const notFound = (logDetail: string): ApiError => paymentRefusal('NOT_FOUND', 'membership_not_found', WORDS.notFound, { logDetail })
/** Nothing was written and nothing was sent: a definite refusal, so the page's next press has a new key. */
const tryAgain = (logDetail: string): ApiError => paymentRefusal('CONFLICT', 'try_again', WORDS.tryAgain, { logDetail })

/** The code a refusal made before anything is sent goes with: not found, the bank wanting the customer, else a plain "not now". */
const codeOf = (reason: CustomerPaymentRefusalReason): 'NOT_FOUND' | 'PAYMENT_NEEDS_AUTHENTICATION' | 'CONFLICT' =>
  reason === 'membership_not_found' ? 'NOT_FOUND' : reason === 'bank_confirmation' ? 'PAYMENT_NEEDS_AUTHENTICATION' : 'CONFLICT'

/**
 * R1: the membership is the signed-in customer's own (the customer is the token's, never the request's), and not one an
 * unpaid checkout holds (WQ103: the account lists it nowhere). Anything else is not found, in the same words, with
 * nothing read from Stripe.
 */
async function ownMembership(db: Db, membershipId: string, customer: CustomerContext): Promise<void> {
  const facts = await readMembershipFacts(db, membershipId)
  if (!facts) throw notFound(`No membership ${membershipId}.`)
  if (facts.customer_id !== customer.customerId) throw notFound(`Membership ${membershipId} is customer ${facts.customer_id}'s, not ${customer.customerId}'s.`)
  if (facts.held_unpaid) throw notFound(`Membership ${membershipId} is held by an unpaid checkout.`)
}

/** The saved card as the page shows it. */
const cardOf = (brand: string | null, last4: string | null): CustomerPaymentRetryQuote['card'] => (last4 ? { brand, last4 } : null)

type Blocked = { reason: CustomerPaymentRefusalReason; message: string }

/**
 * Why the saved card can't be charged for it as things stand, from the rule's quote: its reason and words, the
 * customer's. Null: it can. `waitingOn`: what an open payment of this renewal is waiting on, when that is the rule's
 * reason (`retry_held`).
 */
function blockedOf(quote: RetryPaymentQuoteOutput, waitingOn: string | null): Blocked | null {
  // One of Stripe's own tries has paid it and its notice isn't handled here yet: nothing for the website to take.
  if (quote.alreadyPaid) return { reason: 'nothing_to_pay', message: WORDS.nothingToPay }
  if (quote.refusal === null) return null
  // An earlier payment of this renewal is waiting on the customer's bank (3D Secure): nothing has been taken, and
  // nobody can confirm it from here. The customer was told to call when it was held; they are told the same again,
  // never "you don't need to pay again".
  if (quote.reason === 'retry_held' && waitingOn === 'payment_needs_action') return { reason: 'bank_confirmation', message: WORDS.bankConfirmation }
  return paymentRefusalWords(quote.reason ?? 'refused')
}

/**
 * Whether a card save would put `blocked` right: then the amount is still given, for "Save card and pay". No card
 * saved yet; or the saved card can't be charged and no save of it is in hand (`card_not_usable`, W92i3: `quoteNow`
 * says which). Not `card_not_ready`: a save is in hand already, and a second would only wait behind it (W92i2, the
 * batch 3 review's S1).
 */
const aCardSaveFixes = (blocked: Blocked): boolean => blocked.reason === 'no_saved_card' || blocked.reason === 'card_not_usable'

/**
 * W92i2 (the batch 3 review's S1): whether a card save of this customer's is in hand: a card step of any of their
 * memberships is open, read as the rule's own card guard reads them (memberships/retry-payment.ts,
 * `cardAndTurnRefusal`: still being sent, held past its window, or refused by Stripe and left for a person). Until it
 * closes the saved card can't be charged (R4), and a second save wouldn't help: its step would be held for the automatic
 * check's read of Stripe (W42a's `stale_send` mark), so the payment would only wait longer.
 */
async function cardSaveInHand(db: Db, customerId: string): Promise<boolean> {
  return (await openSteps(db)).some((step) => step.kind === 'payment_method' && step.customerId === customerId)
}

/** The rule's quote as the website reads it: the amount as text, the card by brand and last four, no Stripe id. */
function quoteForCustomer(membershipId: string, quote: RetryPaymentQuoteOutput, blocked: Blocked | null): CustomerPaymentRetryQuote {
  const payable = quote.amount !== null && quote.amount > 0 && !quote.alreadyPaid && (blocked === null || aCardSaveFixes(blocked))
  return {
    membershipId,
    amount: payable && quote.amount !== null ? moneyOf(quote.amount) : null,
    card: cardOf(quote.cardBrand, quote.cardLast4),
    canPay: payable && blocked === null,
    bookingsToPay: quote.bookingsWaiting,
    blocked,
  }
}

/** The figures as they are now: the rule's quote (what the press is held to), why it is blocked, and the website's reading of both. */
interface Now {
  rule: RetryPaymentQuoteOutput
  blocked: Blocked | null
  shown: CustomerPaymentRetryQuote
}

/**
 * The rule's quote for this membership, for the website (`amountWithoutCard`: the amount read before a card is saved).
 * Read only. When the rule says a payment of this renewal is still open, what that one is waiting on is read too (if
 * that read fails, the plain "still confirming" words stand). W92i2: when the saved card is what stands in the way,
 * whether a save of the customer's is already in hand is read too (the open card steps; a failure of that read is the
 * quote's, as the rule's own reads are: no amount is ever named on a guess). W92i3 (the W92i2 report's noticed 6): that
 * read also says which reason and words the customer is given when the saved card isn't the subscription's card (the
 * rule's `card_not_moved`). A save in hand: `card_not_ready` ("try again in a few minutes": waiting does help), and no
 * amount. None: `card_not_usable` (waiting changes nothing; a card saved now pays it), with the amount. The rule's
 * other card reason (`card_step_open`: the saved card is the subscription's and its step is still open) is itself a
 * save in hand: `card_not_ready`, no amount, with nothing more read. The press goes by the same
 * (`payOwnFailedRenewal`, step 2).
 */
async function quoteNow(db: Db, membershipId: string, reading: CustomerPaymentReading): Promise<Now> {
  const rule = await retryPaymentQuote(db, membershipId, { stripe: reading.stripe, startedAt: reading.startedAt, amountWithoutCard: true, ...(reading.now ? { now: reading.now } : {}) })
  const waitingOn = rule.reason === 'retry_held' ? await openRetryWaitingOn(db, membershipId).catch(() => null) : null
  const said = blockedOf(rule, waitingOn)
  const notMoved = said?.reason === 'card_not_ready' && rule.reason === 'card_not_moved'
  const blocked = notMoved && !(await cardSaveInHand(db, rule.customerId)) ? CARD_NOT_USABLE : said
  return { rule, blocked, shown: quoteForCustomer(membershipId, rule, blocked) }
}

/** A refusal of the rule's own before anything was written, as the customer is told it; its sentence (the desk's) goes to the log. */
function worded(err: ApiError, quote?: CustomerPaymentRetryQuote): ApiError {
  const ruleReason = ruleReasonOf(err)
  const { reason, message } = paymentRefusalWords(ruleReason)
  return paymentRefusal(codeOf(reason), reason, message, { logDetail: err.logDetail ?? `${ruleReason}: ${err.message}`, ...(quote ? { quote } : {}) })
}

/** GET /api/v1/customer/memberships/:membershipId/retry-payment/quote. Read only: nothing is written and nothing is sent. */
export async function quoteOwnPaymentRetry(db: Db, membershipId: string, customer: CustomerContext, reading: CustomerPaymentReading): Promise<CustomerPaymentRetryQuote> {
  await ownMembership(db, membershipId, customer)
  try {
    return (await quoteNow(db, membershipId, reading)).shown
  } catch (err) {
    // The rule refuses a quote for one thing only: no such membership (gone since the line above).
    throw err instanceof ApiError && err.code !== 'INTERNAL' ? worded(err) : err
  }
}

/** Whether what the customer confirmed is what the quote shows now: the same amount, to the penny, on the same card. */
function confirmedAsNow(now: CustomerPaymentRetryQuote, confirmed: CustomerPaymentRetryFigures | undefined): boolean {
  if (!confirmed || now.amount === null || now.card === null) return false
  return confirmed.amount === now.amount && confirmed.card.last4 === now.card.last4 && (confirmed.card.brand ?? null) === (now.card.brand ?? null)
}

/** The rule's reasons for figures that changed between this file's quote and P1's locks: answered with the quote as it now stands. */
const FIGURES_REASONS: ReadonlySet<string> = new Set(['amount_not_confirmed', 'amount_changed', 'card_changed', 'invoice_changed'])

/** A database failure that rolled back whatever it was in: nothing written. Not a COMMIT with no answer. */
const rolledBack = (err: unknown): boolean => !(err instanceof DbCommitUnknownError) && (err instanceof DbError || postgresRefusal(err) !== null)

/** What the press came to, as the website reads it; throws the refusal when nothing was taken. `shown`: the quote the press went by. */
function answerOf(membershipId: string, pressed: RetryPressed, shown: CustomerPaymentRetryQuote): CustomerPaymentRetryOutput {
  if (pressed.kind === 'paid') {
    const paid = pressed.answer
    return {
      membershipId,
      amount: moneyOf(paid.amountCharged),
      alreadyPaid: paid.alreadyPaid,
      card: cardOf(paid.cardBrand, paid.cardLast4),
      bookingsConfirmed: paid.bookingsRestored,
      // Paid, and the membership's row isn't up to date yet (Stripe hadn't caught up, or a newer invoice has started).
      confirming: paid.membershipUpdated ? null : { message: WORDS.paidUpdating },
    }
  }
  if (pressed.kind === 'ended') {
    const logDetail = `${pressed.reason} (${pressed.code}): ${pressed.message}`
    if (pressed.code === 'PAYMENT_NEEDS_AUTHENTICATION') throw paymentRefusal('PAYMENT_NEEDS_AUTHENTICATION', 'bank_confirmation', WORDS.bankConfirmation, { logDetail })
    if (pressed.code === 'PAYMENT_FAILED') {
      // The bank's no, in its own words; anything else Stripe refused the request for stays in the log.
      if (pressed.bankSaid !== null) throw paymentRefusal('PAYMENT_FAILED', 'declined', WORDS.declined(pressed.bankSaid.trim() || WORDS.declinedPlainly), { logDetail })
      throw paymentRefusal('PAYMENT_FAILED', 'not_taken', WORDS.notTaken, { logDetail })
    }
    // Not sent (no time left, or Stripe's key turned away): nothing reached the invoice.
    const { reason, message } = paymentRefusalWords(pressed.reason)
    throw paymentRefusal(codeOf(reason), reason, message, { logDetail })
  }
  // Held. The bank wants the customer to confirm it (the payment is left waiting on them): nothing was taken, and
  // nobody can confirm it from here. The record stays open for the automatic check, as every held one.
  if (pressed.reason === 'payment_needs_action') {
    throw paymentRefusal('PAYMENT_NEEDS_AUTHENTICATION', 'bank_confirmation', WORDS.bankConfirmation, { logDetail: `held ${pressed.retryId} (${pressed.reason}): ${pressed.message}` })
  }
  // The money went through and the membership isn't (or can't be) brought up to date here yet: the amount is the one
  // the press went by. Any other hold: nobody can say yet whether it was taken, so no amount.
  const taken = pressed.reason === PAID_AFTER_END || pressed.reason === 'paid_not_recorded'
  const message = pressed.reason === PAID_AFTER_END ? WORDS.paidAfterEnd : pressed.reason === 'paid_not_recorded' ? WORDS.paidUpdating : WORDS.confirming
  return { membershipId, amount: taken ? shown.amount : null, alreadyPaid: false, card: shown.card, bookingsConfirmed: 0, confirming: { message } }
}

/** POST /api/v1/customer/memberships/:membershipId/retry-payment. */
export async function payOwnFailedRenewal(db: Db, membershipId: string, input: CustomerPaymentRetryInput, press: CustomerPaymentPress): Promise<CustomerPaymentRetryOutput> {
  // 1: theirs (this file's own refusal, in the customer's words already). 2: the figures as they are now (the rule's
  // one refusal of a quote, no such membership, put into them). Reads only: a database failure in either wrote nothing.
  const unread = (err: unknown): unknown => (err instanceof DbError || postgresRefusal(err) !== null ? tryAgain(`A read before the press failed, nothing written: ${explain(err)}`) : err)
  try {
    await ownMembership(db, membershipId, press.customer)
  } catch (err) {
    throw unread(err)
  }
  let figures: Now
  try {
    figures = await quoteNow(db, membershipId, press)
  } catch (err) {
    throw err instanceof ApiError && err.code !== 'INTERNAL' ? worded(err) : unread(err)
  }
  const { rule: now, blocked, shown } = figures

  // One of Stripe's own tries has paid it already: the press sends nothing and brings the membership up to date, so
  // there are no figures to hold it to. Otherwise the saved card must be chargeable now, and the figures the customer's.
  if (!now.alreadyPaid) {
    if (blocked) throw paymentRefusal(codeOf(blocked.reason), blocked.reason, blocked.message, { logDetail: `${now.reason ?? 'refused'}: ${now.refusal ?? ''}` })
    if (!confirmedAsNow(shown, input.confirmed)) {
      throw paymentRefusal('CONFLICT', 'figures_changed', WORDS.figuresChanged, {
        quote: shown,
        logDetail: `The customer confirmed ${input.confirmed ? `${input.confirmed.amount} on ${input.confirmed.card.brand ?? 'a card'} ${input.confirmed.card.last4}` : 'nothing'}; now ${shown.amount ?? 'no amount'} on ${shown.card ? `${shown.card.brand ?? 'a card'} ${shown.card.last4}` : 'no card'}.`,
      })
    }
  }

  // 3: the rule's press. What it is held to under its locks is the quote this file just checked the customer's figures against.
  let pressed: RetryPressed
  try {
    pressed = await pressRetry(
      db,
      membershipId,
      now.alreadyPaid ? {} : { confirmed: { invoiceId: now.invoiceId, amount: now.amount, paymentMethodId: now.paymentMethodId } },
      { actor: { type: 'customer', id: press.customer.customerId }, requestId: press.requestId, stripe: press.stripe, startedAt: press.startedAt, ...(press.now ? { now: press.now } : {}) }
    )
  } catch (err) {
    // Thrown before the record was written (after it the rule answers, never throws): nothing was sent.
    if (rolledBack(err)) throw tryAgain(`The press rolled back before its record, nothing written: ${explain(err)}`)
    if (!(err instanceof ApiError) || err.code === 'INTERNAL') throw err
    // The figures moved between this file's quote and P1's locks: the quote as it now stands, if it can be read.
    if (FIGURES_REASONS.has(ruleReasonOf(err))) {
      const again = await quoteNow(db, membershipId, press).then((read) => read.shown).catch(() => undefined)
      throw worded(err, again)
    }
    throw worded(err)
  }
  return answerOf(membershipId, pressed, shown)
}
