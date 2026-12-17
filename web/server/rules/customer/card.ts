// Brief W92h (the W92 plan's 5.2 "W92h"; L-A2, R1, R4; FB17; the plan's surprise 2; Q45): the website's Update card and
// Add card, as the two customer routes call them.
//
//   POST card/setup   `setUpCustomerCard`: a card-save (Stripe's SetupIntent) for the popup's card fields or wallet button.
//                     The customer's own Stripe customer (their row's; found or made as the checkout does when they have
//                     none: stripe/customer.ts), then one SetupIntent: cards only (Apple Pay and Google Pay are cards;
//                     nothing else shows), for off-session use (a renewal charges it when the customer isn't there),
//                     tagged with the customer and `flow: 'account_card'` (never `website`: the webhook acts on that, for
//                     orders), under a Stripe key from the customer and this press's own key, so a press sent twice can't
//                     make two. Sent once more when Stripe's answer isn't clear. Answers the client secret only. Moves no
//                     money, and writes nothing but the Stripe customer's id on a row that had none and (W92z2) the
//                     card-save's record: one audit row on the customer's own record (CARD_SETUP_ACTION, the card-save's
//                     id), written before the secret is answered; when it can't be written no secret is answered.
//   POST card         `saveOwnCard`: the card-save the page confirmed with Stripe, by its id.
//                       1. the customer's Stripe customer, from their row (the token's customer; none: not found)
//                       1b. W92z2 (the W92z audit's N-routes 1): the card-save must be on record as one POST card/setup
//                          made for this customer; any other id is not found here, before Stripe is asked anything
//                       2. the card-save read from Stripe, with its card
//                       3. refused unless it is that Stripe customer's (FB17; another customer's, and one that isn't
//                          there, are not found in the same words: R1), Stripe confirmed it (`succeeded`), and its card
//                          can be charged later (`resolveOnlineCard`, W89d: kept for off-session use, and attached to
//                          the customer)
//                       4. W42's rule (customers/saved-card.ts, `replaceCustomerCard`) with the card as read and the
//                          customer as the actor: K1 (FB17 again, under the customer's lock; the card and its expiry on
//                          their row; the audit row; one card step per live membership), then each subscription moved
//                          under its step's key and the invoice default set. No payment is taken (Q45: paying a failed
//                          renewal is W92i's press).
//                     Answers the card as Personal info shows it, and `confirming` when a membership couldn't be moved
//                     yet: the card is saved whatever Stripe says of a membership, and the automatic check sends the step
//                     again (W40's machinery, as for the desk).
//
// Every refusal is a definite one in the website's words (card-words.ts), with its reason: the route stores a press's
// answer under its key, so a fault with no reason would be given back to every press of the same popup, while a refusal
// lets the page take a new key. Stripe's own words, the desk's sentences and every Stripe id go to the log only. Only a
// COMMIT with no answer (the card may be saved) stays INTERNAL.
import 'server-only'
import Stripe from 'stripe'
import { CUSTOMER_CARD_REFUSALS, type CustomerCardSaveInput, type CustomerCardSaveOutput, type CustomerCardSetupOutput, type CustomerContext } from '@/contracts'
import { audit } from '@/server/audit'
import { DbError, postgresRefusal, type Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import { replaceCustomerCard } from '@/server/rules/customers/saved-card'
import { resolveOnlineCard, type OnlineCard } from '@/server/rules/orders/website-settle'
import type { StripeClient } from '@/server/stripe/client'
import { ensureStripeCustomer } from '@/server/stripe/customer'
import { NoTimeLeft, sendOptions, stripeTiming, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'
import { cardRefusal, CUSTOMER_CARD_WORDS } from './card-words'

/** What a card press needs: the customer (the token's), the request, the press's own key, Stripe. */
export interface CustomerCardPress {
  customer: CustomerContext
  requestId: string
  /** The press's Idempotency-Key: the card-save's Stripe key is made from it (one card-save a press). */
  pressKey: string
  /** The request's start, for the Stripe deadline. */
  startedAt: number
  stripe: StripeClient
}

/** The tag on the account's own card-saves in Stripe. The checkout's are `website`, which the webhook acts on. */
export const ACCOUNT_CARD_FLOW = 'account_card'

/**
 * W92z2 (the W92z audit's N-routes 1): the audit row POST card/setup writes for each card-save it makes, on the
 * customer's own record (the customer as the actor; `details.setupIntentId`). POST card reads from Stripe only a
 * card-save that has one for the signed-in customer.
 */
export const CARD_SETUP_ACTION = 'customer.card_setup'

const STRIPE_CUSTOMER_SQL = 'SELECT stripe_customer_id FROM customers WHERE id = $1::uuid'

/** W92z2 (N-routes 1): whether POST card/setup made this card-save for this customer (its record: CARD_SETUP_ACTION). Fixed text. */
const OWN_CARD_SAVE_SQL = `SELECT 1 FROM audit_log a
 WHERE a.action = '${CARD_SETUP_ACTION}' AND a.entity_type = 'customer' AND a.entity_id = $1::text AND a.details->>'setupIntentId' = $2::text
 LIMIT 1`

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))

/** Nothing was saved and there is nothing to check: a definite refusal, so the page's next press has a new key. */
const tryAgain = (logDetail: string): ApiError => cardRefusal('CONFLICT', 'try_again', CUSTOMER_CARD_WORDS.tryAgain, { logDetail })
const notFound = (logDetail: string): ApiError => cardRefusal('NOT_FOUND', 'card_not_found', CUSTOMER_CARD_WORDS.notFound, { logDetail })
const notConfirmed = (logDetail: string): ApiError => cardRefusal('CONFLICT', 'not_confirmed', CUSTOMER_CARD_WORDS.notConfirmed, { logDetail })
const notReusable = (logDetail: string): ApiError => cardRefusal('CONFLICT', 'not_reusable', CUSTOMER_CARD_WORDS.notReusable, { logDetail })

/** The signed-in customer's Stripe customer, from their own row (null: they have none yet). */
async function stripeCustomerOf(db: Db, customerId: string): Promise<string | null> {
  const [row] = await db.query<{ stripe_customer_id: string | null }>(STRIPE_CUSTOMER_SQL, [customerId])
  // The route found this customer from the token a moment ago, and a customer row is never deleted.
  if (!row) throw new Error(`The signed-in customer ${customerId} was not found.`)
  return row.stripe_customer_id
}

/** POST /api/v1/customer/card/setup. */
export async function setUpCustomerCard(db: Db, press: CustomerCardPress): Promise<CustomerCardSetupOutput> {
  const customerId = press.customer.customerId
  const timing = stripeTiming(press.startedAt)
  let stripeCustomerId: string
  try {
    stripeCustomerId = await ensureStripeCustomer(db, press.stripe, { id: customerId, stripeCustomerId: await stripeCustomerOf(db, customerId) }, timing)
  } catch (err) {
    // No card-save has been asked for yet: nothing to undo, whatever failed (Stripe, the database, the time left).
    throw tryAgain(`No card-save was made: finding the Stripe customer of ${customerId} failed. ${explain(err)}`)
  }
  const request: Stripe.SetupIntentCreateParams = {
    customer: stripeCustomerId,
    payment_method_types: ['card'],
    usage: 'off_session',
    metadata: { supabase_customer_id: customerId, flow: ACCOUNT_CARD_FLOW },
  }
  // As the desk's (payments/terminal.ts): from the customer and this press's key, so the press sent again can't make a second.
  const key = stripeIdempotencyKey(customerId, `card-setup.${press.pressKey.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48)}`)
  let last = ''
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let made: Stripe.SetupIntent
    try {
      made = await press.stripe.setupIntents.create(request, sendOptions(timing, { idempotencyKey: key }))
    } catch (err) {
      last = explain(err)
      // Not sent (too little time left), or Stripe said no: the same request again would be answered the same.
      if (err instanceof NoTimeLeft || readStripeFailure(err).outcome === 'definite') break
      continue
    }
    if (!made.client_secret) {
      last = `Stripe's card-save ${made.id} came with no client secret.`
      break
    }
    // W92z2 (N-routes 1): on record as this customer's before its secret is answered, so POST card can tell it is theirs
    // without asking Stripe. Not recorded (whatever failed): no secret is answered, so nobody can confirm it, and the
    // refusal is a definite one (the page's next press makes another).
    try {
      await db.transaction((tx) =>
        audit.record(tx, { actorType: 'customer', actorId: customerId, action: CARD_SETUP_ACTION, entityType: 'customer', entityId: customerId, requestId: press.requestId, details: { setupIntentId: made.id } })
      )
    } catch (err) {
      throw tryAgain(`The card-save ${made.id} was made for ${customerId} but couldn't be put on record, so its secret wasn't answered: ${explain(err)}`)
    }
    return { clientSecret: made.client_secret }
  }
  // A card-save Stripe may have made after all is never confirmed by anyone: it takes nothing and saves nothing.
  throw tryAgain(`No card-save was given to ${customerId}: ${last}`)
}

/** The card a card-save left, with the last four the page shows. */
type OwnCard = OnlineCard & { last4: string }

/** Steps 1 to 3: the customer's own card-save, read from Stripe and checked. Throws the refusal; writes nothing. */
async function readOwnCard(db: Db, stripe: StripeClient, customerId: string, setupIntentId: string, timing: StripeTiming): Promise<OwnCard> {
  let stripeCustomerId: string | null
  try {
    stripeCustomerId = await stripeCustomerOf(db, customerId)
  } catch (err) {
    // The database couldn't be read: nothing has changed. Anything else is a fault, as it came.
    throw err instanceof DbError || postgresRefusal(err) ? tryAgain(`The customer's row couldn't be read: ${explain(err)}`) : err
  }
  // No Stripe customer: no card-save can be theirs (POST card/setup makes the Stripe customer first). None is made here.
  if (!stripeCustomerId) throw notFound(`Customer ${customerId} has no Stripe customer, so the card-save ${setupIntentId} isn't theirs.`)

  // W92z2 (N-routes 1): only a card-save POST card/setup made for this customer is read from Stripe. Any other id
  // (another customer's, the desk's, one made in Stripe some other way, one made up) is not found, in the same words,
  // before Stripe is asked anything.
  let onRecord: boolean
  try {
    onRecord = (await db.query(OWN_CARD_SAVE_SQL, [customerId, setupIntentId])).length > 0
  } catch (err) {
    throw err instanceof DbError || postgresRefusal(err) ? tryAgain(`The record of the customer's card-saves couldn't be read: ${explain(err)}`) : err
  }
  if (!onRecord) throw notFound(`The card-save ${setupIntentId} is not one POST card/setup made for customer ${customerId}: Stripe wasn't asked.`)

  let read: Stripe.SetupIntent
  try {
    read = await stripe.setupIntents.retrieve(setupIntentId, { expand: ['payment_method'] }, sendOptions(timing))
  } catch (err) {
    // Stripe has no such card-save (or it is the other mode's): not found, as another customer's is.
    if (err instanceof Stripe.errors.StripeInvalidRequestError && err.code === 'resource_missing') throw notFound(`Stripe has no card-save ${setupIntentId}: ${err.message}`)
    throw tryAgain(`The card-save ${setupIntentId} couldn't be read: ${explain(err)}`)
  }
  // FB17, R1: only the customer's own, checked before anything else is said of it, so another customer's reads as not there.
  const madeFor = idOf(read.customer)
  if (madeFor !== stripeCustomerId) throw notFound(`The card-save ${setupIntentId} was made for the Stripe customer ${madeFor ?? '(none)'}, not ${stripeCustomerId} (customer ${customerId}).`)
  if (read.status !== 'succeeded') throw notConfirmed(`The card-save ${setupIntentId} is ${read.status}, not succeeded.`)

  let card: OnlineCard | null
  try {
    card = await resolveOnlineCard(stripe, read, stripeCustomerId, timing)
  } catch (err) {
    throw tryAgain(`The card of the card-save ${setupIntentId} couldn't be read: ${explain(err)}`)
  }
  if (!card) throw notConfirmed(`The card-save ${setupIntentId} succeeded but names no card.`)
  if (!card.reusable) throw notReusable(`The card ${card.paymentMethodId} of the card-save ${setupIntentId} can't be charged later (its usage is ${read.usage}; kept for off-session use and attached to ${stripeCustomerId} are both needed).`)
  // A card always has its last four; without it Personal info couldn't show the card it had saved.
  const last4 = card.last4
  if (!last4) throw tryAgain(`Stripe gave no last four for the card ${card.paymentMethodId} of the card-save ${setupIntentId}.`)
  return { ...card, last4 }
}

/**
 * W42's own refusals as the customer is told them: K1's FB17 check (their Stripe customer changed between step 1 and
 * K1's lock) is not found, as step 3's; a card it won't keep is `not_reusable`; any other refusal of K1's rolled it back,
 * so nothing was saved. Its sentences are the desk's (a tap, Stripe ids): they go to the log, never the answer. One
 * already in the website's words (`notSaved`, this file's) passes as it came, and so does anything that isn't a refusal
 * (a database fault after K1, a COMMIT with no answer).
 */
function inTheCustomersWords(err: unknown): unknown {
  if (!(err instanceof ApiError) || err.code === 'INTERNAL') return err
  const reason = (err.details as { reason?: unknown } | undefined)?.reason
  if (typeof reason === 'string' && (CUSTOMER_CARD_REFUSALS as readonly string[]).includes(reason)) return err
  const logDetail = err.logDetail ?? `${err.code}${typeof reason === 'string' ? ` (${reason})` : ''}: ${err.message}`
  if (reason === 'other_customer') return notFound(logDetail)
  if (err.code === 'VALIDATION') return notReusable(logDetail)
  return tryAgain(logDetail)
}

/**
 * POST /api/v1/customer/card. Not named as the desk's old function was (W11's port, gone at W68): the removal guard
 * (testing/removed-code.test.ts) keeps that name out of the Worker.
 */
export async function saveOwnCard(db: Db, input: CustomerCardSaveInput, press: CustomerCardPress): Promise<CustomerCardSaveOutput> {
  const customerId = press.customer.customerId
  const timing = stripeTiming(press.startedAt)
  const card = await readOwnCard(db, press.stripe, customerId, input.setupIntentId, timing)
  try {
    const saved = await replaceCustomerCard(
      db,
      press.stripe,
      { customerId, setupIntentId: input.setupIntentId },
      { actor: { type: 'customer', id: customerId }, requestId: press.requestId, timing, card, notSaved: tryAgain }
    )
    return {
      card: { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear },
      // W110: the bank's no to a membership's first payment is the thing to say; the desk sees any other refusal.
      confirming:
        saved.membershipNotSetUp?.outcome === 'declined'
          ? { message: CUSTOMER_CARD_WORDS.membershipDeclined(saved.membershipNotSetUp.amount) }
          : saved.membershipsToMove > 0 || saved.membershipNotSetUp
            ? { message: CUSTOMER_CARD_WORDS.confirming }
            : null,
    }
  } catch (err) {
    throw inTheCustomersWords(err)
  }
}
