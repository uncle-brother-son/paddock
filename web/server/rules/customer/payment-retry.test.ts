import Stripe from 'stripe'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchStripeEvent } from '@/app/api/stripe/webhook/dispatch'
import { POST as cardSaveRoute } from '@/app/api/v1/customer/card/route'
import { POST as cardSetupRoute } from '@/app/api/v1/customer/card/setup/route'
import { GET as quoteRoute } from '@/app/api/v1/customer/memberships/[membershipId]/retry-payment/quote/route'
import { POST as payRoute } from '@/app/api/v1/customer/memberships/[membershipId]/retry-payment/route'
import { GET as deskQuoteRoute } from '@/app/api/v1/staff/memberships/[membershipId]/retry-payment/quote/route'
import { CUSTOMER_PAYMENT_REFUSALS, customerCardSetupOutputSchema, customerPaymentRefusalSchema, customerPaymentRetryOutputSchema, customerPaymentRetryQuoteSchema } from '@/contracts'
import { letsKeyGo, readAccountWrite } from '@/lib/account/writes'
import { DbCommitUnknownError, DbUnavailableError, type Db, type SqlParam, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { PAYMENT_RETRY_REFUSALS, PAYMENT_RETRY_STUCK_WORDS, PAYMENT_RETRY_STUCK_WORDS_WEBSITE } from '@/server/rules/memberships/failure-messages'
import { leaveStep } from '@/server/rules/memberships/left'
import { PAYMENT_RETRY_ACTION, pressRetry } from '@/server/rules/memberships/retry-payment'
import { reconcile } from '@/server/rules/orders/reconcile'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { insert } from '@/server/rules/testing/database'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { ID, MO_SUBSCRIPTION, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe, stripeClientsMade } from '@/server/rules/testing/replay/stripe-binding'
import { invoiceEvent, webhookRpc } from '@/server/rules/testing/webhook'
import type { StripeClient } from '@/server/stripe/client'
import { fakeStripeErrors, type FakeFault, type FakeStripe } from '@/server/stripe/fake'
import { CUSTOMER_PAYMENT_KINDS, customerPaymentsPathOff } from './account-switch'
import { CUSTOMER_PAYMENT_WORDS as WORDS, paymentRefusalWords } from './payment-words'

// Brief W92i (the W92 plan's 5.2 "W92i"; Q-A3, R1, R4, R7; WQ224; plan surprise 5): the website's "Save card and pay"
// and "Pay": a member pays their own failed renewal, through the two customer routes on the replay's live schema with
// the fake Stripe. The rule is W47r's ("Try the payment again now", memberships/retry-payment.ts) with the customer as
// the caller. What must hold:
//  - R1: the membership is the token's customer's own; another customer's, one that isn't there and one an unpaid
//    checkout holds are not found, with nothing read from Stripe. Nothing in a request names a customer.
//  - R7: the page never says what to charge. It sends back the amount and the card it showed; the Worker holds them
//    against Stripe's invoice and the saved card as they are now, and refuses with the new figures if they changed.
//  - R4: only the saved card is charged, and only while it is the subscription's card and no card step is open.
//  - One send per press, from the press's own record, naming the saved card. Paid: the webhook's own write (the flagged
//    bookings confirmed, the membership active). Declined: the bank's words, nothing changed. 3D Secure: said so,
//    nothing taken. No clear answer: held for the automatic check, and said plainly.
//  - Every refusal in the website's words, a definite one (the page lets its press key go); no Stripe id in any answer.
//  - The switch: `customer_payments` and the desk's `payment_retries`, before the key is claimed.
//  - W92i2 (the batch 3 review's S2): the press counted in the checkout's limiter under its own name, after the switch
//    and before the key is claimed; the quote, a read, is not counted.
//  - W92h "Noticed" 4: the record's COMMIT with no answer is not kept against the press key.
//
// Mo pays £40 a month on the 10th. On 10 December 2026 his renewal fails at 14:00 (his card, visa 4444, is declined):
// the membership is past due, and his credit bookings on the 11th and the 15th are flagged payment needed. Sam is
// another customer, with no membership.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the Supabase user's id (as cancels.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
// W92i2 (S2): the checkout's limiter as the routes ask it (as card.test.ts): `counted`, each count asked for and the
// request it was asked with; `full`, the counts past their limit. None is, unless a test says so.
const limiter = vi.hoisted(() => ({ counted: [] as [what: string, path: string][], full: new Set<string>() }))
vi.mock('@/server/http/rate-limit', () => ({
  codeLimiterFor: () => null,
  checkoutAllowed: async (request: Request, what: string) => {
    limiter.counted.push([what, new URL(request.url).pathname])
    return !limiter.full.has(what)
  },
}))
beforeEach(() => {
  limiter.counted.length = 0
  limiter.full.clear()
})

/** Sam (ID.customer) and Mo (ID.member) signed in. */
const SAM = '33000000-0000-4000-8000-00000000f321'
const MO = '33000000-0000-4000-8000-00000000f322'
const MO_STRIPE = 'cus_member'
const MONTHLY_PRICE = 'price_seed_monthly'
const OLD_CARD = 'pm_member'
const STAFF_KEY = 'test-staff-api-key'
/** 10 January 2027, 00:00 UTC (London in winter): the end of the period the failed renewal is for. */
const JAN_10 = Date.UTC(2027, 0, 10) / 1000
/** 10 February 2027: the end of the period after that one (a renewal Stripe starts while the failed one is being paid). */
const FEB_10 = Date.UTC(2027, 1, 10) / 1000
/** ORDER_SWITCH with the website's payment on (its own kind and the desk's), and its card presses (theirs and the desk's). */
const KINDS_ON = 'customer_payments,payment_retries,customer_cards,card_moves'
const WINDOW_MS = 15 * 60_000
const pastTheWindow = () => vi.setSystemTime(Date.now() + WINDOW_MS + 60_000)
/** Mo's saved card as the page shows it, and the Mastercard he enters in the popup. */
const VISA = { brand: 'visa', last4: '4444' }
const MASTERCARD = { brand: 'mastercard', last4: '1881' }

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'); SET ROLE paddock_worker;`)
})
afterAll(() => {
  replayStripe.current = null
  return environment.stop()
})

type Prepare = (seedDb: Db, stripe: FakeStripe) => Promise<void> | void

/**
 * The replay's seed, Sam and Mo signed in, Mo's membership as live ones are (a Stripe subscription whose card is his
 * saved card, its next payment on 10 December), then `prepare`, then `work`.
 */
async function onMo(work: (stripe: FakeStripe) => Promise<void>, ...prepare: Prepare[]): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92i pay a failed renewal',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, MONTHLY_PRICE)
        await stripe.subscriptions.update(MO_SUBSCRIPTION, { default_payment_method: OLD_CARD })
        for (const one of prepare) await one(seedDb, stripe)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        try {
          await work(stripe)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )
}

type Quote = { membershipId: string; amount: string | null; card: { brand: string | null; last4: string } | null; canPay: boolean; bookingsToPay: number; blocked: { reason: string; message: string } | null }
type ErrorBody = { code: string; message: string; details?: Record<string, unknown> & { reason?: string; message?: string; kinds?: string[]; quote?: Quote } }
type Answer = { status: number; replayed: boolean; body: { ok: boolean; data?: Record<string, unknown>; error?: ErrorBody } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
/** `as`: the signed-in login (null: no token at all). `key`: the press's key (a new one each press unless given). */
type Call = { as?: string | null; key?: string; switchOn?: string; membershipId?: string }

async function send(route: unknown, method: 'GET' | 'POST', path: string, params: Record<string, string>, body: unknown, { as = MO, key = crypto.randomUUID(), switchOn = KINDS_ON }: Call = {}): Promise<Answer> {
  // The replay holds the clock still (Postgres's too): moved on between presses, so rows read in time order keep theirs.
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch(switchOn, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/${path}`, {
        method,
        headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(method === 'POST' ? { 'idempotency-key': key, 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve(params) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}
const quote = (options: Call = {}) => send(quoteRoute, 'GET', `memberships/${options.membershipId ?? ID.membership}/retry-payment/quote`, { membershipId: options.membershipId ?? ID.membership }, undefined, options)
const pay = (body: unknown, options: Call = {}) => send(payRoute, 'POST', `memberships/${options.membershipId ?? ID.membership}/retry-payment`, { membershipId: options.membershipId ?? ID.membership }, body, options)
/** The figures as the popup sends them back: the amount the quote gave, and the card it showed. */
const shown = (amount = '40.00', card: { brand: string | null; last4: string } = VISA) => ({ confirmed: { amount, card } })
/** The quote, as the popup reads it. */
async function quoted(options: Call = {}): Promise<Quote> {
  const answer = await quote(options)
  expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  expect(customerPaymentRetryQuoteSchema.safeParse(answer.body.data).success, JSON.stringify(answer.body.data)).toBe(true)
  noStripeIds(answer)
  return answer.body.data as unknown as Quote
}

/** The desk's own quote (W47r's staff route), as the staff app reads it: `payment_retries` on. */
async function deskQuote(): Promise<Record<string, unknown> | undefined> {
  return withSwitch('payment_retries', async () => {
    const response = await deskQuoteRoute(
      new Request(`https://worker.test/api/v1/staff/memberships/${ID.membership}/retry-payment/quote`, { headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email } }),
      { params: Promise.resolve({ membershipId: ID.membership }) }
    )
    return ((await response.json()) as { data?: Record<string, unknown> }).data
  })
}

// The popup's card steps (W92h), as far as this file needs them: a card-save, the card entered, and the save.
const setupCard = (options: Call = {}) => send(cardSetupRoute, 'POST', 'card/setup', {}, {}, options)
const saveCard = (setupIntentId: string, options: Call = {}) => send(cardSaveRoute, 'POST', 'card', {}, { setupIntentId }, options)
/** Mo enters a Mastercard in the popup and Stripe confirms it: the card-save's id. */
async function cardEntered(stripe: FakeStripe): Promise<string> {
  const answer = await setupCard()
  expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  const id = customerCardSetupOutputSchema.parse(answer.body.data).clientSecret.replace(/_secret$/, '')
  stripe.confirmCardSetup(id, MASTERCARD)
  return id
}
const cardIn = (stripe: FakeStripe, setupIntentId: string): string => stripe.setupIntentState(setupIntentId)?.paymentMethod ?? 'no card'

/**
 * No id of Stripe's reaches the page (L-A1): no invoice, payment, card (a payment method), subscription, customer,
 * card-save or price id. (Not `card_`: that is how the reason `card_not_ready` starts.)
 */
function noStripeIds(answer: Answer): void {
  expect(JSON.stringify(answer.body)).not.toMatch(/(^|[^a-z_])(in|pi|pm|sub|cus|seti|price)_[a-z0-9]/i)
}

/**
 * A refusal as the website gets it: status, code, reason, words; the words are the message itself, the details are the
 * contract's, no id of Stripe's is in it, and the page reads it as a definite refusal (so the press's key is let go).
 */
function refusal(answer: Answer): { status: number; code: string | undefined; reason: unknown; words: unknown } {
  expect(answer.body.error?.message, JSON.stringify(answer.body)).toBe(answer.body.error?.details?.message)
  expect(customerPaymentRefusalSchema.safeParse(answer.body.error?.details).success, JSON.stringify(answer.body.error)).toBe(true)
  const read = readAccountWrite(answer.status, answer.body, customerPaymentRetryOutputSchema)
  expect([read.kind, letsKeyGo(read)]).toEqual(['refused', true])
  noStripeIds(answer)
  return { status: answer.status, code: answer.body.error?.code, reason: answer.body.error?.details?.reason, words: answer.body.error?.details?.message }
}
const notFound = { status: 404, code: 'NOT_FOUND', reason: 'membership_not_found', words: WORDS.notFound }
const blocked = (reason: string, words: string) => ({ status: 409, code: 'CONFLICT', reason, words })
/** The website's own reading of an answer, and whether its press key is let go (useAccountPress). */
const asThePageReadsIt = (answer: Answer) => {
  const read = readAccountWrite(answer.status, answer.body, customerPaymentRetryOutputSchema)
  return { kind: read.kind, letsKeyGo: letsKeyGo(read) }
}

// --- What the tests read

let sessionNumber = 0
/** A confirmed credit booking of Mo's at 18:00 on a day, written straight to the table. Its id. */
async function creditBooking(date: string): Promise<string> {
  const slot = { start_time: `${date} 18:00:00+00`, end_time: `${date} 19:00:00+00` }
  const id = `10000000-0000-4000-8000-0000092c${String(++sessionNumber).padStart(4, '0')}`
  await insert(db, 'sessions', { id, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, ...slot })
  return insert(db, 'bookings', { customer_id: ID.member, party_size: 1, status: 'confirmed', price_paid: '0', redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, session_id: id, ...slot })
}
const booking = async (id: string) => (await db.query<{ status: string; due: string | null }>('SELECT status, payment_due_by::text AS due FROM bookings WHERE id = $1', [id]))[0]
const membership = async () => (await db.query<{ status: string; renews: string | null }>('SELECT subscription_status AS status, next_renewal_date::text AS renews FROM customer_memberships WHERE id = $1', [ID.membership]))[0]
type AuditRow = { action: string; actor_type: string; actor_id: string | null; entity_type: string; entity_id: string; details: Record<string, unknown> }
const retryRows = () => db.query<AuditRow>('SELECT action, actor_type, actor_id, entity_type, entity_id, details FROM audit_log WHERE action = $1 ORDER BY at, ctid', [PAYMENT_RETRY_ACTION])
const states = async () => (await retryRows()).map((row) => row.details['state'] as string)
const pays = (stripe: FakeStripe) => stripe.calls.filter((one) => one.method === 'invoices.pay')
const paidOn = (stripe: FakeStripe) => pays(stripe).map((one) => (one.params as { payment_method?: string }).payment_method)
const methodsSince = (stripe: FakeStripe, from: number) => stripe.calls.slice(from).map((one) => one.method)
const emailsOwed = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox'))[0]?.n
const keysClaimed = async () => (await db.query<{ key: string }>('SELECT key FROM api_idempotency ORDER BY key')).map((row) => row.key)
const savedCard = async () => (await db.query<{ card: string | null; last4: string | null; brand: string | null }>('SELECT saved_payment_method_id AS card, saved_card_last4 AS last4, saved_card_brand AS brand FROM customers WHERE id = $1', [ID.member]))[0]
const subscriptionCard = (stripe: FakeStripe) => stripe.subscriptionSettings(MO_SUBSCRIPTION)?.defaultPaymentMethod ?? null
const reconcileNow = (stripe: FakeStripe) => {
  vi.setSystemTime(Date.now() + 1000)
  return reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
}
const retryItems = async (stripe: FakeStripe) => (await reconcileNow(stripe)).items.filter((item) => item.kind === 'payment_retry')
const noAnswer = (): FakeFault => ({ kind: 'error', error: fakeStripeErrors.server() })

interface Failed {
  invoice: string
  paymentIntent: string
  /** Mo's credit bookings: 11 December and 15 December. */
  eleventh: string
  fifteenth: string
}

/**
 * 10 December: at 13:00 Stripe starts Mo's renewal (the period moves on to 10 January; a draft invoice); at 14:00 it
 * finalises the invoice and his card is declined. The webhook's own `invoice.payment_failed` handler marks the
 * membership past due and flags his two credit bookings. It is then 16:00.
 */
async function renewalHasFailed(stripe: FakeStripe): Promise<Failed> {
  const eleventh = await creditBooking('2026-12-11')
  const fifteenth = await creditBooking('2026-12-15')
  vi.setSystemTime(new Date('2026-12-10T13:00:00.000Z'))
  stripe.startRenewal(MO_SUBSCRIPTION, JAN_10)
  vi.setSystemTime(new Date('2026-12-10T14:00:00.000Z'))
  const failed = stripe.renewalFails(MO_SUBSCRIPTION)
  expect(await dispatchStripeEvent(invoiceEvent('invoice.payment_failed', MO_SUBSCRIPTION, { id: failed.invoice, periodEnd: JAN_10 }), webhookRpc(db), stripe)).toMatchObject({
    outcome: 'processed',
    detail: { action: 'past_due', bookings_flagged: 2 },
  })
  expect(await membership()).toEqual({ status: 'past_due', renews: '2026-12-10' })
  expect((await booking(eleventh))?.status).toBe('payment_needed')
  expect((await booking(fifteenth))?.status).toBe('payment_needed')
  vi.setSystemTime(new Date('2026-12-10T16:00:00.000Z'))
  return { ...failed, eleventh, fifteenth }
}

/** Everything a refused press must leave as it was: the membership, its bookings, the record, the card, and no money moved. */
async function untouched(stripe: FakeStripe, failed?: Failed) {
  return {
    membership: await membership(),
    bookings: failed ? [await booking(failed.eleventh), await booking(failed.fifteenth)] : [],
    record: await states(),
    card: await savedCard(),
    subscriptionCard: subscriptionCard(stripe),
    sends: pays(stripe).length,
    taken: stripe.netPence,
    emails: await emailsOwed(),
  }
}

/** The fake as the route reaches it, with `landing` run once just after the `nth` call of `resource.method` is answered and before the route carries on. */
function withAChangeAfter(stripe: FakeStripe, resource: 'subscriptions' | 'invoices', method: string, nth: number, landing: () => Promise<unknown> | unknown): StripeClient {
  let calls = 0
  const real = stripe[resource] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const wrapped = {
    ...real,
    [method]: async (...args: unknown[]) => {
      const answer = await (real[method] as (...a: unknown[]) => Promise<unknown>)(...args)
      calls += 1
      if (calls === nth) await landing()
      return answer
    },
  }
  return new Proxy(stripe, { get: (target, prop) => (prop === resource ? wrapped : Reflect.get(target, prop)) }) as unknown as StripeClient
}

/** The fake as the route reaches it, with every read of an invoice from the `nth` on changed on its way back. */
function withInvoicesReadAs(stripe: FakeStripe, nth: number, change: Record<string, unknown>): StripeClient {
  let calls = 0
  const real = stripe.invoices as unknown as Record<string, (...args: unknown[]) => Promise<Record<string, unknown>>>
  const wrapped = {
    ...real,
    retrieve: async (...args: unknown[]) => {
      const answer = await (real['retrieve'] as (...a: unknown[]) => Promise<Record<string, unknown>>)(...args)
      calls += 1
      return calls >= nth ? { ...answer, ...change } : answer
    },
  }
  return new Proxy(stripe, { get: (target, prop) => (prop === 'invoices' ? wrapped : Reflect.get(target, prop)) }) as unknown as StripeClient
}

/** `work` with the routes reaching Stripe through `client`, then the fake itself again. */
async function through<T>(stripe: FakeStripe, client: StripeClient, work: () => Promise<T>): Promise<T> {
  replayStripe.current = client
  try {
    return await work()
  } finally {
    replayStripe.current = stripe
  }
}

describe('the quote: what the popup names before the press, read from Stripe now, with nothing written and nothing sent', () => {
  it("Mo's failed renewal: £40.00 (Stripe's amount still to pay), his saved card, payable now, his two bookings waiting; no id of Stripe's; two reads and nothing else", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: '40.00', card: VISA, canPay: true, bookingsToPay: 2, blocked: null })
      expect(methodsSince(stripe, asked)).toEqual(['subscriptions.retrieve', 'invoices.retrieve'])
      expect(await untouched(stripe, failed)).toEqual(before)
      // A read: it needs no press key, and claims none. Signed out, it is refused.
      expect(await keysClaimed()).toEqual([])
      expect((await quote({ as: null })).status).toBe(401)
    })
  })

  it("R1: another customer's membership, and one that isn't there, are not found in the same words, with nothing read from Stripe: the quote and the press", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      // Sam is signed in, and asks for Mo's membership by its id, with the figures Mo's popup would show.
      expect(refusal(await quote({ as: SAM }))).toEqual(notFound)
      expect(refusal(await pay(shown(), { as: SAM }))).toEqual(notFound)
      const noSuch = '10000000-0000-4000-8000-00000000ffff'
      expect(refusal(await quote({ membershipId: noSuch }))).toEqual(notFound)
      expect(refusal(await pay(shown(), { membershipId: noSuch }))).toEqual(notFound)
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await untouched(stripe, failed)).toEqual(before)
      // Signed out: refused before anything.
      expect((await pay(shown(), { as: null })).status).toBe(401)
      expect(stripe.calls.slice(asked)).toEqual([])
    })
  })

  it('R1: nothing in the request names a customer: a body that does is refused whole, and nothing is read or taken', async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      for (const body of [
        { ...shown(), customerId: ID.member },
        { ...shown(), customer: { customerId: ID.member } },
        { confirmed: { ...shown().confirmed, customerId: ID.member } },
      ]) {
        const answer = await pay(body, { as: SAM })
        expect([answer.status, answer.body.error?.code], JSON.stringify(body)).toEqual([400, 'VALIDATION'])
      }
      // Nor do the figures: an invoice or a card by Stripe's id is no part of what the page may send.
      for (const body of [{ confirmed: { ...shown().confirmed, invoiceId: failed.invoice } }, { confirmed: { ...shown().confirmed, paymentMethodId: OLD_CARD } }, { confirmed: { amount: 40, card: VISA } }, { confirmed: { amount: '40', card: VISA } }]) {
        const answer = await pay(body)
        expect([answer.status, answer.body.error?.code], JSON.stringify(body)).toEqual([400, 'VALIDATION'])
      }
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await untouched(stripe, failed)).toEqual(before)
    })
  })

  it('WQ103: a membership an unpaid checkout holds is not found, for the quote and the press; nothing read from Stripe', async () => {
    await onMo(
      async (stripe) => {
        const asked = stripe.calls.length
        expect(refusal(await quote())).toEqual(notFound)
        expect(refusal(await pay(shown()))).toEqual(notFound)
        expect(stripe.calls.slice(asked)).toEqual([])
        expect(await states()).toEqual([])
      },
      async (seedDb) => {
        const checkout = await insert(seedDb, 'orders', { customer_id: ID.member, payment_status: 'pending', order_source: 'online', order_total: '40.00' })
        const line = await insert(seedDb, 'order_line_items', { order_id: checkout, quantity: 1, item_type: 'membership', unit_price: '40.00', line_total: '40.00' })
        await seedDb.query('UPDATE customer_memberships SET order_line_item_id = $1 WHERE id = $2', [line, ID.membership])
      }
    )
  })

  it("no card saved yet: the amount is still read (\"Save card and pay £40.00\"), `canPay` is false, and a press is refused; the desk's own quote is as it was (refused from the row, Stripe not read)", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      await db.query('UPDATE customers SET saved_payment_method_id = NULL, saved_card_last4 = NULL, saved_card_brand = NULL WHERE id = $1', [ID.member])
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: '40.00', card: null, canPay: false, bookingsToPay: 2, blocked: { reason: 'no_saved_card', message: WORDS.noSavedCard } })
      expect(methodsSince(stripe, asked)).toEqual(['subscriptions.retrieve', 'invoices.retrieve'])
      expect(refusal(await pay(shown()))).toEqual(blocked('no_saved_card', WORDS.noSavedCard))
      expect(await untouched(stripe, failed)).toEqual(before)

      // The desk's window: no card is the row's own refusal, with no amount and nothing asked of Stripe (W47r).
      const deskAsked = stripe.calls.length
      expect(await deskQuote()).toMatchObject({ refusal: PAYMENT_RETRY_REFUSALS.noSavedCard, reason: 'no_saved_card', invoiceId: null, amount: null, alreadyPaid: false })
      expect(stripe.calls.slice(deskAsked)).toEqual([])

      // With no Stripe customer either there is nothing to read the invoice with: no amount, and Stripe isn't asked.
      await db.query('UPDATE customers SET stripe_customer_id = NULL WHERE id = $1', [ID.member])
      const bare = stripe.calls.length
      expect(await quoted()).toMatchObject({ amount: null, card: null, canPay: false, blocked: { reason: 'no_saved_card' } })
      expect(stripe.calls.slice(bare)).toEqual([])
    })
  })

  it("a membership that isn't behind is refused from its own row (Stripe not read); and one Stripe's own retry has already paid has nothing for the website to take", async () => {
    await onMo(async (stripe) => {
      const asked = stripe.calls.length
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: null, card: VISA, canPay: false, bookingsToPay: 0, blocked: { reason: 'nothing_to_pay', message: WORDS.nothingToPay } })
      expect(refusal(await pay(shown()))).toEqual(blocked('nothing_to_pay', WORDS.nothingToPay))
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await states()).toEqual([])
    })
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      stripe.stripeRetryPays(failed.invoice)
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: null, card: VISA, canPay: false, bookingsToPay: 2, blocked: { reason: 'nothing_to_pay', message: WORDS.nothingToPay } })
    })
  })
})

describe('paid: one charge on the saved card, and the membership and its bookings put right at once', () => {
  it('"Pay £40.00" with the saved card: the amount and the card Mo confirmed are Stripe\'s and his; one send naming his saved card under a key from the record; his bookings confirmed, the membership active; the record names him; no email; the same press again is the same answer', async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const emails = await emailsOwed()
      const figures = await quoted()
      expect(figures).toMatchObject({ amount: '40.00', card: VISA, canPay: true })
      const asked = stripe.calls.length
      const key = crypto.randomUUID()
      const answer = await pay({ confirmed: { amount: figures.amount, card: figures.card } }, { key })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: '40.00', alreadyPaid: false, card: VISA, bookingsConfirmed: 2, confirming: null })
      expect(customerPaymentRetryOutputSchema.safeParse(answer.body.data).success).toBe(true)
      noStripeIds(answer)
      expect(asThePageReadsIt(answer)).toEqual({ kind: 'done', letsKeyGo: true })

      // At once, with no notice of Stripe's handled since the failure.
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
      expect(await booking(failed.fifteenth)).toEqual({ status: 'confirmed', due: null })
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })

      // Stripe: the figures read, the rule's own reads again, then ONE send, naming the saved card, keyed from the record.
      const rows = await retryRows()
      const retryId = rows[0]?.details['retryId'] as string
      expect(methodsSince(stripe, asked)).toEqual(['subscriptions.retrieve', 'invoices.retrieve', 'subscriptions.retrieve', 'invoices.retrieve', 'invoices.pay', 'subscriptions.retrieve', 'subscriptions.retrieve'])
      expect(pays(stripe)).toEqual([{ method: 'invoices.pay', params: { id: failed.invoice, payment_method: OLD_CARD, off_session: true }, idempotencyKey: `${retryId}:pay` }])
      // The route's client is the order's: 10 seconds a call and no retries by the SDK, so nothing is sent twice behind the rule's back.
      expect(stripeClientsMade.at(-1)?.limits).toEqual({ timeoutMs: 10_000, networkRetries: 0 })
      expect(stripe.invoiceState(failed.invoice)).toEqual({ status: 'paid', amountPaid: 4000, paymentIntent: failed.paymentIntent, paymentStatus: 'succeeded', paymentMethod: OLD_CARD })
      expect(stripe.netPence).toBe(4000)

      // The record: written first, by the customer, on the customer channel, with what the send and the check need.
      expect(rows.map((row) => row.details['state'])).toEqual(['started', 'paid'])
      expect(rows[0]).toEqual({
        action: 'membership.payment_retried',
        actor_type: 'customer',
        actor_id: ID.member,
        entity_type: 'membership',
        entity_id: ID.membership,
        details: {
          retryId,
          state: 'started',
          channel: 'customer',
          customerId: ID.member,
          subscriptionId: MO_SUBSCRIPTION,
          stripeCustomerId: MO_STRIPE,
          invoiceId: failed.invoice,
          amount: 40,
          paymentMethodId: OLD_CARD,
          cardBrand: 'visa',
          cardLast4: '4444',
          livemode: false,
          shown: { invoiceId: failed.invoice, amount: 40, paymentMethodId: OLD_CARD },
        },
      })
      expect(rows[1]).toMatchObject({ actor_type: 'customer', actor_id: ID.member, details: { retryId, state: 'paid', how: 'press', amount: 40, alreadyPaid: false, membership: { outcome: 'processed', action: 'reactivated', was: 'past_due', bookings_restored: 2 } } })

      // No email: a paid retry sends none, from the desk or from Stripe's notice, so the customer's sends none.
      expect(await emailsOwed()).toBe(emails)

      // The same press again (its key): the first answer, and nothing sent a second time.
      const again = await pay({ confirmed: { amount: figures.amount, card: figures.card } }, { key })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, true, answer.body.data])
      expect(pays(stripe)).toHaveLength(1)

      // Stripe's own invoice.paid, arriving afterwards: the same write, and nothing changes. Nothing is left to settle.
      const late = await dispatchStripeEvent(invoiceEvent('invoice.paid', MO_SUBSCRIPTION, { id: failed.invoice, periodEnd: JAN_10, amountPaid: 4000 }), webhookRpc(db), stripe)
      expect(late).toMatchObject({ outcome: 'processed', detail: { action: 'reactivated', was: 'active', bookings_restored: 0 } })
      pastTheWindow()
      expect((await stuckList(db)).paymentRetries).toEqual([])
      expect(await retryItems(stripe)).toEqual([])
      expect(stripe.netPence).toBe(4000)
      // Paid: there is nothing more to take, and the popup's quote says so.
      expect(await quoted()).toMatchObject({ amount: null, canPay: false, blocked: { reason: 'nothing_to_pay' } })
      expect(refusal(await pay(shown()))).toEqual(blocked('nothing_to_pay', WORDS.nothingToPay))
      expect(pays(stripe)).toHaveLength(1)
    })
  })

  it('"Save card and pay £40.00" (WQ224): the card is saved (W92h\'s steps, no payment by that), then the press with the quote\'s amount and the card the save answered: £40.00 on the NEW card, and the old card is never charged', async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      // The popup opens: the amount for its button, before any card is entered.
      const figures = await quoted()
      expect(figures).toMatchObject({ amount: '40.00', card: VISA })
      // Save: a card-save, the card entered and confirmed with Stripe, then saved. Nothing is taken by saving.
      const id = await cardEntered(stripe)
      const newCard = cardIn(stripe, id)
      const saved = await saveCard(id)
      expect(saved.body.data).toMatchObject({ card: MASTERCARD, confirming: null })
      expect(subscriptionCard(stripe)).toBe(newCard)
      expect([pays(stripe), stripe.netPence, (await membership())?.status]).toEqual([[], 0, 'past_due'])
      // Pay: the amount the popup named, on the card the save answered.
      const card = saved.body.data?.['card'] as { brand: string; last4: string }
      const answer = await pay({ confirmed: { amount: figures.amount, card: { brand: card.brand, last4: card.last4 } } })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: '40.00', alreadyPaid: false, card: MASTERCARD, bookingsConfirmed: 2, confirming: null })
      expect(paidOn(stripe)).toEqual([newCard])
      expect(stripe.invoiceState(failed.invoice)).toMatchObject({ status: 'paid', amountPaid: 4000, paymentMethod: newCard })
      expect(stripe.netPence).toBe(4000)
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
      expect((await retryRows())[0]?.details).toMatchObject({ channel: 'customer', paymentMethodId: newCard, cardBrand: 'mastercard', cardLast4: '1881' })
    })
  })

  it("the popup still shows the old card's figures after a new card is saved: the press is refused with the figures as they now are, and nothing is taken", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const id = await cardEntered(stripe)
      expect((await saveCard(id)).body.data).toMatchObject({ card: MASTERCARD, confirming: null })
      const before = await untouched(stripe, failed)
      const answer = await pay(shown('40.00', VISA))
      expect(refusal(answer)).toEqual(blocked('figures_changed', WORDS.figuresChanged))
      expect(answer.body.error?.details?.quote).toEqual({ membershipId: ID.membership, amount: '40.00', card: MASTERCARD, canPay: true, bookingsToPay: 2, blocked: null })
      expect(await untouched(stripe, failed)).toEqual(before)
    })
  })

  it("one of Stripe's own retries pays the renewal between the popup's quote and the press: the press sends nothing, takes nothing, and brings the membership up to date", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const figures = await quoted()
      stripe.stripeRetryPays(failed.invoice)
      expect((await membership())?.status).toBe('past_due')
      const answer = await pay({ confirmed: { amount: figures.amount, card: figures.card } })
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: '0.00', alreadyPaid: true, card: VISA, bookingsConfirmed: 2, confirming: null })
      expect(pays(stripe)).toEqual([])
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })
      expect(await booking(failed.fifteenth)).toEqual({ status: 'confirmed', due: null })
      // One payment in all (Stripe's own), and one row saying who pressed and that nothing was sent.
      expect(stripe.netPence).toBe(4000)
      const rows = await retryRows()
      expect(rows.map((row) => [row.actor_type, row.actor_id, row.details['state'], row.details['sent'], row.details['alreadyPaid']])).toEqual([['customer', ID.member, 'paid', false, true]])
    })
  })

  it('paid, but Stripe has started a newer invoice by the time of the write (W46b): the money is taken once and the answer says so, and that the membership is still being brought up to date, never that it is active again', async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const client = withAChangeAfter(stripe, 'invoices', 'pay', 1, () => stripe.startRenewal(MO_SUBSCRIPTION, FEB_10))
      const answer = await through(stripe, client, () => pay(shown()))
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: '40.00', alreadyPaid: false, card: VISA, bookingsConfirmed: 0, confirming: { message: WORDS.paidUpdating } })
      expect(customerPaymentRetryOutputSchema.safeParse(answer.body.data).success).toBe(true)
      noStripeIds(answer)
      expect(asThePageReadsIt(answer)).toEqual({ kind: 'done', letsKeyGo: true })
      // Taken once, and the record ended paid; the membership and its bookings are left for the newer invoice's own events.
      expect([stripe.netPence, pays(stripe).length, await states()]).toEqual([4000, 1, ['started', 'paid']])
      expect(await membership()).toEqual({ status: 'past_due', renews: '2026-12-10' })
      expect((await booking(failed.eleventh))?.status).toBe('payment_needed')
    })
  })
})

describe("the bank says no, or wants the customer: the bank's words or \"call us\", and nothing changed", () => {
  it("declined: the bank's own words and that nothing was taken; the membership, its bookings and their deadlines as they were; the record ended; a new press is allowed, and after a new card it pays", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      stripe.declineCard(OLD_CARD)
      const before = await untouched(stripe, failed)
      const declined = await pay(shown())
      expect(refusal(declined)).toEqual({ status: 402, code: 'PAYMENT_FAILED', reason: 'declined', words: 'Your card was declined. Nothing has been taken.' })
      // Not the desk's sentence: no Stripe, no "still overdue", no "retries".
      expect(JSON.stringify(declined.body)).not.toMatch(/Stripe|overdue|retries|manager/)
      expect(await untouched(stripe, failed)).toEqual({ ...before, record: ['started', 'declined'], sends: 1 })
      expect((await retryRows())[1]?.details).toMatchObject({ state: 'declined', stripeCode: 'card_declined', stripeSaid: 'Your card was declined' })
      // Ended, so nothing is held: nothing listed, nothing for a run to do.
      pastTheWindow()
      expect((await stuckList(db)).paymentRetries).toEqual([])
      expect(await retryItems(stripe)).toEqual([])

      // The bank's other words are said as they are.
      stripe.declineCard(OLD_CARD, false)
      stripe.failNext('invoices.pay', { kind: 'error', error: new Stripe.errors.StripeCardError({ type: 'card_error', code: 'insufficient_funds', message: 'Your card has insufficient funds.' }) })
      expect(refusal(await pay(shown()))).toEqual({ status: 402, code: 'PAYMENT_FAILED', reason: 'declined', words: 'Your card has insufficient funds. Nothing has been taken.' })
      expect(stripe.netPence).toBe(0)

      // "Save card and pay" after it: the new card is charged, once.
      const id = await cardEntered(stripe)
      expect((await saveCard(id)).body.data).toMatchObject({ card: MASTERCARD, confirming: null })
      expect((await pay(shown('40.00', MASTERCARD))).body.data).toMatchObject({ amount: '40.00', card: MASTERCARD, bookingsConfirmed: 2, confirming: null })
      expect(paidOn(stripe)).toEqual([OLD_CARD, OLD_CARD, cardIn(stripe, id)])
      expect(await states()).toEqual(['started', 'declined', 'started', 'declined', 'started', 'paid'])
      expect(stripe.netPence).toBe(4000)
    })
  })

  it("3D Secure, refused outright (authentication_required): \"Your bank wants to confirm this payment. Please call us.\"; nothing taken, nothing held", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      stripe.failNext('invoices.pay', { kind: 'error', error: fakeStripeErrors.authenticationRequired() })
      const answer = await pay(shown())
      expect(refusal(answer)).toEqual({ status: 402, code: 'PAYMENT_NEEDS_AUTHENTICATION', reason: 'bank_confirmation', words: 'Your bank wants to confirm this payment. Please call us.' })
      expect(await untouched(stripe, failed)).toEqual({ ...before, record: ['started', 'declined'], sends: 1 })
      expect((await stuckList(db)).paymentRetries).toEqual([])
    })
  })

  it("3D Secure, left waiting on the customer (requires_action): the same words; nothing taken; the record is held for the automatic check and listed for staff as the customer's own payment; a second press is refused and sends nothing", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      stripe.nextPayEnds(failed.invoice, 'requires_action')
      const answer = await pay(shown())
      expect(refusal(answer)).toEqual({ status: 402, code: 'PAYMENT_NEEDS_AUTHENTICATION', reason: 'bank_confirmation', words: WORDS.bankConfirmation })
      expect(await untouched(stripe, failed)).toEqual({ ...before, record: ['started', 'held'], sends: 1 })
      expect((await retryRows())[1]?.details).toMatchObject({ state: 'held', reason: 'payment_needs_action' })
      // Staff's list: their own words for it, as a payment the customer made on the website (not "from the desk").
      const line = (await stuckList(db)).paymentRetries[0]
      expect(line).toMatchObject({ membershipId: ID.membership, customerName: 'Mo Member', amount: 40, cardLast4: '4444', reason: 'payment_needs_action', words: PAYMENT_RETRY_STUCK_WORDS_WEBSITE['payment_needs_action'] })
      expect(line?.words).toContain('A membership payment the customer made on the website is waiting for a step Stripe needs')
      expect(line?.words).not.toContain('from the desk')

      // While it is held: no second payment, from the popup's quote or from a press, and the customer is told the same
      // again (to call), never that we're confirming it and they needn't pay.
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: null, card: VISA, canPay: false, bookingsToPay: 2, blocked: { reason: 'bank_confirmation', message: WORDS.bankConfirmation } })
      expect(refusal(await pay(shown()))).toEqual({ status: 402, code: 'PAYMENT_NEEDS_AUTHENTICATION', reason: 'bank_confirmation', words: WORDS.bankConfirmation })
      expect(pays(stripe)).toHaveLength(1)
      expect(await states()).toEqual(['started', 'held'])
      // So too once a run has looked and left it (still waiting on the customer): nothing sent by the run either.
      pastTheWindow()
      expect(await retryItems(stripe)).toMatchObject([{ kind: 'payment_retry', outcome: 'left' }])
      expect(refusal(await pay(shown()))).toEqual({ status: 402, code: 'PAYMENT_NEEDS_AUTHENTICATION', reason: 'bank_confirmation', words: WORDS.bankConfirmation })
      expect(pays(stripe)).toHaveLength(1)
      // The payment ends with nothing taken (the customer never confirmed it): the run ends the record, and a press is allowed again.
      stripe.settleInvoicePayment(failed.invoice, 'failed')
      expect(await retryItems(stripe)).toMatchObject([{ outcome: 'undone' }])
      expect(await states()).toEqual(['started', 'held', 'not_taken'])
      expect((await pay(shown())).status).toBe(200)
      expect(stripe.netPence).toBe(4000)
    })
  })

  it("Stripe refuses the payment for a reason that isn't the bank's: \"we couldn't take this payment\", with Stripe's own words kept for the log; nothing taken", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      stripe.failNext('invoices.pay', { kind: 'error', error: fakeStripeErrors.invalid('payment_method_not_attached', 'The payment method pm_member is not attached to this customer.') })
      const answer = await pay(shown())
      expect(refusal(answer)).toEqual({ status: 402, code: 'PAYMENT_FAILED', reason: 'not_taken', words: WORDS.notTaken })
      expect(JSON.stringify(answer.body)).not.toMatch(/not attached|Stripe/)
      expect(await untouched(stripe, failed)).toEqual({ ...before, record: ['started', 'declined'], sends: 1 })
    })
  })

  it("no time left to send, and a key Stripe turns away: nothing reached the invoice; `try_again`, the record ended, and the next press pays", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      // The reads before the record use up the press's 30 seconds.
      const slow = await through(stripe, withAChangeAfter(stripe, 'invoices', 'retrieve', 2, () => void vi.setSystemTime(Date.now() + 29_000)), () => pay(shown()))
      expect(refusal(slow)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await untouched(stripe, failed)).toEqual({ ...before, record: ['started', 'not_sent'] })
      stripe.failNext('invoices.pay', { kind: 'error', error: fakeStripeErrors.authentication() })
      const turnedAway = await pay(shown())
      expect(refusal(turnedAway)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(JSON.stringify(turnedAway.body)).not.toMatch(/API Key|sk_live/)
      expect(await states()).toEqual(['started', 'not_sent', 'started', 'not_sent'])
      expect(stripe.netPence).toBe(0)
      expect((await pay(shown())).status).toBe(200)
      expect(stripe.netPence).toBe(4000)
    })
  })
})

describe('no clear answer: held for the automatic check, and said plainly; never a second payment', () => {
  it("Stripe answers the send with a 500: the answer says we're confirming it and not to pay again; the record is held and listed; a second press is refused and sends nothing; the run reads the invoice paid and records it, once", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      stripe.failNext('invoices.pay', noAnswer())
      const key = crypto.randomUUID()
      const answer = await pay(shown(), { key })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: null, alreadyPaid: false, card: VISA, bookingsConfirmed: 0, confirming: { message: 'We’re confirming this payment with our payment provider. You don’t need to pay again.' } })
      expect(customerPaymentRetryOutputSchema.safeParse(answer.body.data).success).toBe(true)
      noStripeIds(answer)
      expect(await states()).toEqual(['started', 'held'])
      expect((await membership())?.status).toBe('past_due')
      expect((await booking(failed.eleventh))?.status).toBe('payment_needed')

      // No second payment while it is held: the same press again is its first answer; a new press, and the quote, say so.
      const again = await pay(shown(), { key })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, true, answer.body.data])
      expect(refusal(await pay(shown()))).toEqual(blocked('still_confirming', WORDS.stillConfirming))
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: null, card: VISA, canPay: false, bookingsToPay: 2, blocked: { reason: 'still_confirming', message: WORDS.stillConfirming } })
      expect(pays(stripe)).toHaveLength(1)
      expect(await states()).toEqual(['started', 'held'])

      // Staff see it on the Orders page list, as the customer's own payment; the desk's line for its own is as it was.
      const retryId = (await retryRows())[0]?.details['retryId']
      expect((await stuckList(db)).paymentRetries).toMatchObject([{ retryId, membershipId: ID.membership, invoiceId: failed.invoice, amount: 40, reason: 'waiting', words: PAYMENT_RETRY_STUCK_WORDS_WEBSITE['waiting'] }])
      expect(PAYMENT_RETRY_STUCK_WORDS_WEBSITE['waiting']).toBe(
        "A membership payment the customer made on the website didn't get a clear answer: the card may or may not have been charged. The automatic check, every 5 minutes, reads the invoice in Stripe and records the payment or ends this as not taken; it never charges. Don't take the payment again or another way."
      )
      expect(Object.keys(PAYMENT_RETRY_STUCK_WORDS_WEBSITE)).toEqual(Object.keys(PAYMENT_RETRY_STUCK_WORDS))
      for (const [reason, words] of Object.entries(PAYMENT_RETRY_STUCK_WORDS)) expect(PAYMENT_RETRY_STUCK_WORDS_WEBSITE[reason]).toBe(words.replace('tried again from the desk', 'the customer made on the website'))

      // The send had landed. The run reads, never sends, and records it: the bookings confirmed, the membership active.
      stripe.stripeRetryPays(failed.invoice)
      pastTheWindow()
      const before = stripe.calls.length
      expect(await retryItems(stripe)).toMatchObject([{ kind: 'payment_retry', id: retryId, outcome: 'finalised' }])
      expect(methodsSince(stripe, before).filter((method) => method === 'invoices.pay')).toEqual([])
      expect(await states()).toEqual(['started', 'held', 'paid'])
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
      expect((await stuckList(db)).paymentRetries).toEqual([])
      expect(pays(stripe)).toHaveLength(1)
      expect(stripe.netPence).toBe(4000)
    })
  })

  it("paid, and the membership couldn't be brought up to date here yet: the answer says the payment has gone through (with the amount); held; the run makes the write", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      // The quote's read and the rule's own read of the subscription answer; the write's read, after the payment, gets a 500.
      stripe.failNext('subscriptions.retrieve', { kind: 'none' })
      stripe.failNext('subscriptions.retrieve', { kind: 'none' })
      stripe.failNext('subscriptions.retrieve', noAnswer())
      const answer = await pay(shown())
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({ membershipId: ID.membership, amount: '40.00', alreadyPaid: false, card: VISA, bookingsConfirmed: 0, confirming: { message: 'Your payment has gone through. We’re bringing your membership up to date.' } })
      expect(stripe.netPence).toBe(4000)
      expect(await states()).toEqual(['started', 'held'])
      expect((await retryRows())[1]?.details).toMatchObject({ reason: 'paid_not_recorded' })
      expect((await membership())?.status).toBe('past_due')
      expect(await retryItems(stripe)).toMatchObject([{ outcome: 'finalised' }])
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
      expect(pays(stripe)).toHaveLength(1)
      expect(stripe.netPence).toBe(4000)
    })
  })

  it("Stripe ends the subscription between the rule's read and the charge: £40.00 is taken for a membership that has ended; the answer says so and that we'll be in touch to refund it; held for a person, with Mark refunded", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      // The quote's read of the invoice, then the rule's own (the second): after it Stripe's dunning cancels the subscription.
      const answer = await through(stripe, withAChangeAfter(stripe, 'invoices', 'retrieve', 2, () => stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })), () => pay(shown()))
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(answer.body.data).toEqual({
        membershipId: ID.membership,
        amount: '40.00',
        alreadyPaid: false,
        card: VISA,
        bookingsConfirmed: 0,
        confirming: { message: 'Your payment went through, but your membership had already ended. We’ll be in touch to refund it.' },
      })
      noStripeIds(answer)
      expect(stripe.netPence).toBe(4000)
      expect(stripe.invoiceState(failed.invoice).status).toBe('paid')
      expect(await states()).toEqual(['started', 'held'])
      // Nothing here is brought back for a membership that has ended: its bookings stay flagged.
      expect((await membership())?.status).toBe('past_due')
      expect((await booking(failed.eleventh))?.status).toBe('payment_needed')
      const retryId = (await retryRows())[0]?.details['retryId']
      expect((await stuckList(db)).paymentRetries).toMatchObject([{ retryId, reason: 'paid_after_end', close: { kind: 'retry_paid_after_end', orderId: retryId } }])
      // A new press is refused before anything is sent: the membership has ended.
      expect(refusal(await pay(shown()))).toEqual(blocked('membership_ended', WORDS.membershipEnded))
      expect(pays(stripe)).toHaveLength(1)
    })
  })
})

describe("W47r's guards stand for the customer: refused before anything is sent, in the website's words, with no record", () => {
  /** A press that must be refused with no record, no send and nothing taken. */
  async function refused(stripe: FakeStripe, answer: Answer, reason: string, words: string): Promise<void> {
    expect(refusal(answer)).toEqual(blocked(reason, words))
    expect(pays(stripe)).toEqual([])
    expect(await states()).toEqual([])
    expect(stripe.netPence).toBe(0)
  }

  it("a card step open (the card save's move of the subscription landed and its answer was lost): refused, though the subscription is already on the new card; once the automatic check closes the step, the press pays", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const id = await cardEntered(stripe)
      stripe.failNext('subscriptions.update', { kind: 'lost_response' })
      const saved = await saveCard(id)
      expect(saved.body.data).toMatchObject({ card: MASTERCARD })
      expect(saved.body.data?.['confirming']).not.toBeNull()
      expect(subscriptionCard(stripe)).toBe(cardIn(stripe, id))
      // W92i2 (the batch 3 review's S1): the save is in hand (its card step is open), so the popup is given no amount
      // to save a card and pay with: a second save would only make the payment wait longer.
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: null, card: MASTERCARD, canPay: false, bookingsToPay: 2, blocked: { reason: 'card_not_ready', message: WORDS.cardNotReady } })
      await refused(stripe, await pay(shown('40.00', MASTERCARD)), 'card_not_ready', WORDS.cardNotReady)
      // Held past its window, with no run yet: still refused.
      pastTheWindow()
      await refused(stripe, await pay(shown('40.00', MASTERCARD)), 'card_not_ready', WORDS.cardNotReady)
      // The run reads Stripe, finds the card moved and closes the step: the payment goes to the new card.
      await reconcileNow(stripe)
      expect((await pay(shown('40.00', MASTERCARD))).body.data).toMatchObject({ amount: '40.00', card: MASTERCARD, confirming: null })
      expect(paidOn(stripe)).toEqual([cardIn(stripe, id)])
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
    })
  })

  it("R4: the saved card isn't the subscription's card yet (the save's move got no answer): refused; neither the old card nor the new is charged until Stripe is on the saved card", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      const id = await cardEntered(stripe)
      stripe.failNext('subscriptions.update', noAnswer())
      expect((await saveCard(id)).body.data).toMatchObject({ card: MASTERCARD })
      expect(subscriptionCard(stripe)).toBe(OLD_CARD)
      expect((await savedCard())?.card).toBe(cardIn(stripe, id))
      // W92i2 (the batch 3 review's S1): the save's step is open, so the quote offers no second save (no amount).
      const inHand = { membershipId: ID.membership, amount: null, card: MASTERCARD, canPay: false, bookingsToPay: 2, blocked: { reason: 'card_not_ready', message: WORDS.cardNotReady } }
      expect(await quoted()).toEqual(inHand)
      // Whichever card the page names: nothing is sent.
      await refused(stripe, await pay(shown('40.00', MASTERCARD)), 'card_not_ready', WORDS.cardNotReady)
      await refused(stripe, await pay(shown('40.00', VISA)), 'card_not_ready', WORDS.cardNotReady)
      // Past the window the automatic check moves the subscription; then the payment goes to the saved card, and only it.
      pastTheWindow()
      expect(await quoted()).toEqual(inHand)
      await reconcileNow(stripe)
      expect(subscriptionCard(stripe)).toBe(cardIn(stripe, id))
      // The step is done: the saved card can pay ("Pay"), with nothing in the way.
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: '40.00', card: MASTERCARD, canPay: true, bookingsToPay: 2, blocked: null })
      expect((await pay(shown('40.00', MASTERCARD))).status).toBe(200)
      expect(paidOn(stripe)).toEqual([cardIn(stripe, id)])
    })
  })

  it("a subscription with no card of its own in Stripe (it would fall back to the Stripe customer's): refused. W92i3 (the W92i2 report's noticed 6): no save is in hand, so waiting changes nothing, and neither the quote nor the press says \"try again in a few minutes\": `card_not_usable`, with its own words", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      await stripe.subscriptions.update(MO_SUBSCRIPTION, { default_payment_method: '' })
      expect(await quoted()).toEqual({ membershipId: ID.membership, amount: '40.00', card: VISA, canPay: false, bookingsToPay: 2, blocked: { reason: 'card_not_usable', message: WORDS.cardNotUsable } })
      await refused(stripe, await pay(shown()), 'card_not_usable', WORDS.cardNotUsable)
      // The words say what does help (a card saved now), and nothing of waiting.
      expect(WORDS.cardNotUsable).toBe('Your saved card can’t be used for this payment. Add a card to pay.')
      expect(WORDS.cardNotUsable).not.toMatch(/try again|few minutes|setting up/i)
    })
  })

  it("W92i2 (the batch 3 review's S1): the amount is named for \"Save card and pay\" only while no card step of the customer's own is open: with nothing in hand, a step of another kind, or a card step of a membership that isn't theirs, it is named; their own card step takes it away until that step closes", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      const by = { actor: { type: 'staff' as const, id: ID.staff }, requestId: crypto.randomUUID() }
      const leave = (step: Parameters<typeof leaveStep>[1]) =>
        db.transaction(async (tx) => {
          await tx.query('SELECT id FROM customer_memberships WHERE id = $1 FOR NO KEY UPDATE', [ID.membership])
          return leaveStep(tx, step, by)
        })
      const quoteWith = (amount: string | null, blocked: { reason: string; message: string }) => ({ membershipId: ID.membership, amount, card: VISA, canPay: false, bookingsToPay: 2, blocked })
      // W92i3 (the W92i2 report's noticed 6): with no save in hand the reason is `card_not_usable` (a card saved now pays
      // it; waiting changes nothing); with one in hand, `card_not_ready` ("try again in a few minutes"), as before.
      const notUsable = quoteWith('40.00', { reason: 'card_not_usable', message: WORDS.cardNotUsable })
      const notReady = quoteWith(null, { reason: 'card_not_ready', message: WORDS.cardNotReady })
      // The subscription has no card of its own and no save is in hand: only a card saved now puts that right.
      await stripe.subscriptions.update(MO_SUBSCRIPTION, { default_payment_method: '' })
      expect(await quoted()).toEqual(notUsable)
      // Neither a step of another kind on his membership, nor a card step of a membership that isn't his, is a save of his in hand.
      await leave({ membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, kind: 'cancel_at', want: { cancelAt: JAN_10 } })
      await leave({ membershipId: '10000000-0000-4000-8000-0000000092f2', subscriptionId: 'sub_not_his', kind: 'payment_method', want: { paymentMethod: 'pm_not_his' } })
      expect(await quoted()).toEqual(notUsable)
      await refused(stripe, await pay(shown()), 'card_not_usable', WORDS.cardNotUsable)
      // His own card step, open: a save is in hand, so no amount is named and the popup offers no second save.
      const asked = stripe.calls.length
      await leave({ membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, kind: 'payment_method', want: { paymentMethod: OLD_CARD } })
      expect(await quoted()).toEqual(notReady)
      // Read only, and from the database: Stripe is asked what it was before, and nothing is sent or written.
      expect(methodsSince(stripe, asked)).toEqual(['subscriptions.retrieve', 'invoices.retrieve'])
      await refused(stripe, await pay(shown()), 'card_not_ready', WORDS.cardNotReady)
      // The steps closed: named again.
      await db.query("DELETE FROM audit_log WHERE action = 'membership.step_left'")
      expect(await quoted()).toEqual(notUsable)
    })
  })

  it("R7: the figures the customer confirmed aren't the figures now: a different amount, a sum the page made, a different card, or none sent: refused with the quote as it now stands, and nothing taken; the right figures pay", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const now = { membershipId: ID.membership, amount: '40.00', card: VISA, canPay: true, bookingsToPay: 2, blocked: null }
      for (const body of [
        shown('45.00'),
        shown('39.99'),
        shown('40.01'),
        shown('4000.00'),
        shown('0.00'),
        shown('40.00', MASTERCARD),
        shown('40.00', { brand: 'visa', last4: '4242' }),
        shown('40.00', { brand: null, last4: '4444' }),
        {},
      ]) {
        const answer = await pay(body)
        await refused(stripe, answer, 'figures_changed', WORDS.figuresChanged)
        expect(answer.body.error?.details?.quote, JSON.stringify(body)).toEqual(now)
      }
      expect((await membership())?.status).toBe('past_due')
      expect((await booking(failed.eleventh))?.status).toBe('payment_needed')
      // The amount taken is Stripe's, to the penny.
      expect((await pay(shown('40.00', VISA))).body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(stripe.netPence).toBe(4000)
    })
  })

  it("the amount changes at Stripe between the press's figures being checked and its record: under the locks it is no longer the amount confirmed, so nothing is sent, and the answer carries the new amount", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      // The quote the press checks the figures against reads £40.00; every read after it, £45.00.
      const answer = await through(stripe, withInvoicesReadAs(stripe, 2, { amount_remaining: 4500 }), () => pay(shown('40.00')))
      await refused(stripe, answer, 'figures_changed', WORDS.figuresChanged)
      expect(answer.body.error?.details?.quote).toMatchObject({ amount: '45.00', card: VISA, canPay: true })
    })
  })

  it("the card is replaced (the row and Stripe) between the press's figures being checked and its record: the saved card is no longer the one the customer confirmed, so nothing is charged, on either card; the answer carries the new card", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      const replaced = async () => {
        await db.query("UPDATE customers SET saved_payment_method_id = 'pm_replaced', saved_card_last4 = '1881', saved_card_brand = 'mastercard' WHERE id = $1", [ID.member])
        await stripe.subscriptions.update(MO_SUBSCRIPTION, { default_payment_method: 'pm_replaced' })
      }
      // After the first read of the invoice (the figures' check), before the rule's own reads.
      const answer = await through(stripe, withAChangeAfter(stripe, 'invoices', 'retrieve', 1, replaced), () => pay(shown('40.00', VISA)))
      await refused(stripe, answer, 'figures_changed', WORDS.figuresChanged)
      expect(answer.body.error?.details?.quote).toMatchObject({ amount: '40.00', card: MASTERCARD, canPay: true })
    })
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      // After the rule's own read of Stripe (the second), before its record: only the row has the new card.
      const rowOnly = () => db.query("UPDATE customers SET saved_payment_method_id = 'pm_replaced', saved_card_last4 = '1881', saved_card_brand = 'mastercard' WHERE id = $1", [ID.member])
      const answer = await through(stripe, withAChangeAfter(stripe, 'invoices', 'retrieve', 2, rowOnly), () => pay(shown('40.00', VISA)))
      await refused(stripe, answer, 'card_not_ready', WORDS.cardNotReady)
    })
  })

  it("taking turns, and a membership that has ended: each refused in the website's words, with no amount to pay offered", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      /** The popup's quote and a press, both refused the same way. */
      const both = async (reason: string, words: string) => {
        expect(await quoted()).toMatchObject({ amount: null, canPay: false, blocked: { reason, message: words } })
        await refused(stripe, await pay(shown()), reason, words)
      }
      // A payment date change on hold; then a cancel step open on the subscription.
      const change = await insert(db, 'membership_payment_date_changes', { membership_id: ID.membership, old_renewal_date: '2026-11-10', new_renewal_date: '2026-11-15', extra_days: 5, amount_charged: '6.67', staff_id: ID.staff, status: 'pending' })
      await both('busy', WORDS.busy)
      await db.query("UPDATE membership_payment_date_changes SET status = 'failed' WHERE id = $1", [change])
      await db.transaction(async (tx) => {
        await tx.query('SELECT id FROM customer_memberships WHERE id = $1 FOR NO KEY UPDATE', [ID.membership])
        await leaveStep(tx, { membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, kind: 'cancel_at', want: { cancelAt: JAN_10 } }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID() })
      })
      await both('busy', WORDS.busy)
      await db.query("DELETE FROM audit_log WHERE action = 'membership.step_left'")

      // Its last day has passed.
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      await both('membership_ended', WORDS.membershipEnded)
      await db.query('UPDATE customer_memberships SET cancel_effective_date = NULL WHERE id = $1', [ID.membership])
      // Stripe shows a cancel date already reached (15:00; it is 16:00), or the subscription cancelled with its invoice still open.
      stripe.setSubscription(MO_SUBSCRIPTION, { cancelAt: Date.UTC(2026, 11, 10, 15) / 1000 })
      await both('membership_ended', WORDS.membershipEnded)
      stripe.setSubscription(MO_SUBSCRIPTION, { cancelAt: null, status: 'canceled' })
      expect(stripe.invoiceState(failed.invoice).status).toBe('open')
      await both('membership_ended', WORDS.membershipEnded)
    })
  })

  it("things the website can't put right, and Stripe not answering: \"get in touch\", or \"try again\"; nothing sent", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const both = async (reason: string, words: string) => {
        expect(await quoted()).toMatchObject({ amount: null, canPay: false, blocked: { reason, message: words } })
        await refused(stripe, await pay(shown()), reason, words)
      }
      expect(failed.invoice).toMatch(/^in_/)
      // The membership's row has no subscription.
      await db.query('UPDATE customer_memberships SET stripe_subscription_id = NULL WHERE id = $1', [ID.membership])
      await both('get_in_touch', WORDS.getInTouch)
      await db.query('UPDATE customer_memberships SET stripe_subscription_id = $2 WHERE id = $1', [ID.membership, MO_SUBSCRIPTION])
      // Stripe shows the subscription as another customer's.
      await db.query("UPDATE customers SET stripe_customer_id = 'cus_someone_else' WHERE id = $1", [ID.member])
      await both('get_in_touch', WORDS.getInTouch)
      await db.query('UPDATE customers SET stripe_customer_id = $2 WHERE id = $1', [ID.member, MO_STRIPE])

      // Stripe can't be read: the quote says to try again; so does the press (the read fails for it too).
      stripe.failNext('subscriptions.retrieve', noAnswer())
      expect(await quoted()).toMatchObject({ amount: null, canPay: false, blocked: { reason: 'try_again', message: WORDS.tryAgain } })
      stripe.failNext('subscriptions.retrieve', noAnswer())
      await refused(stripe, await pay(shown()), 'try_again', WORDS.tryAgain)
      // Read by the figures' check, then not by the rule's own read: the same, and nothing sent.
      stripe.failNext('invoices.retrieve', { kind: 'none' })
      stripe.failNext('invoices.retrieve', noAnswer())
      await refused(stripe, await pay(shown()), 'try_again', WORDS.tryAgain)
      // And then it answers: the press pays.
      expect((await pay(shown())).status).toBe(200)
    })
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      // The invoice is void (a manager voided it in Stripe): nothing for the website to take.
      stripe.setInvoiceStatus(failed.invoice, 'void')
      expect(await quoted()).toMatchObject({ amount: null, canPay: false, blocked: { reason: 'get_in_touch', message: WORDS.getInTouch } })
      await refused(stripe, await pay(shown()), 'get_in_touch', WORDS.getInTouch)
    })
  })
})

describe("W47r's own checks of who may press, asked of the rule itself (the routes' check comes before them)", () => {
  const options = (stripe: StripeClient, customerId: string) => ({ actor: { type: 'customer' as const, id: customerId }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe })
  const figures = (failed: Failed) => ({ confirmed: { invoiceId: failed.invoice, amount: 40, paymentMethodId: OLD_CARD } })
  const refusedAs = async (pressing: Promise<unknown>) => {
    const err = await pressing.then(
      () => null,
      (thrown: unknown) => thrown
    )
    expect(err).toBeInstanceOf(ApiError)
    return [(err as ApiError).code, ((err as ApiError).details as { reason?: string }).reason]
  }

  it("a customer who isn't the membership's is refused as not found before Stripe is read; the member is not", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const asked = stripe.calls.length
      expect(await refusedAs(pressRetry(db, ID.membership, figures(failed), options(stripe, ID.customer)))).toEqual(['NOT_FOUND', 'membership_not_found'])
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await states()).toEqual([])
      const pressed = await pressRetry(db, ID.membership, figures(failed), options(stripe, ID.member))
      expect(pressed).toMatchObject({ kind: 'paid', answer: { amountCharged: 40, membershipUpdated: true } })
      expect(pays(stripe)).toHaveLength(1)
    })
  })

  it("and again under the record's locks: a membership that is no longer the presser's by then is not found, and nothing is sent", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      // Between the rule's read of Stripe and its record, the membership's row names another customer.
      const moved = withAChangeAfter(stripe, 'invoices', 'retrieve', 1, () => db.query('UPDATE customer_memberships SET customer_id = $2 WHERE id = $1', [ID.membership, ID.customer]))
      expect(await refusedAs(pressRetry(db, ID.membership, figures(failed), options(moved, ID.member)))).toEqual(['NOT_FOUND', 'membership_not_found'])
      expect(pays(stripe)).toEqual([])
      expect(await states()).toEqual([])
      expect(stripe.netPence).toBe(0)
    })
  })
})

describe("the switch (L-A2): `customer_payments` and the desk's `payment_retries`", () => {
  it("off: the quote and the press refused in the website's words before any key is claimed, naming the kinds off; nothing read from Stripe, nothing taken; on, the same press goes", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      const claimed = await keysClaimed()
      const key = crypto.randomUUID()
      for (const [switchOn, kinds] of [
        ['payment_retries,customer_cards,card_moves', ['customer_payments']],
        ['customer_payments,customer_cards,card_moves', ['payment_retries']],
        ['', ['customer_payments', 'payment_retries']],
        ['no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,customer_cancels,membership_changes,payment_date_changes,card_moves,lapse_sweep,plan_changes,website_orders,card_expiry_fill,customer_details,customer_memberships,customer_cards', ['customer_payments', 'payment_retries']],
      ] as const) {
        for (const answer of [await quote({ switchOn }), await pay(shown(), { switchOn, key })]) {
          expect(refusal(answer), switchOn).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff })
          expect(answer.body.error?.details?.kinds).toEqual(kinds)
        }
        expect(customerPaymentsPathOff(switchOn)?.code).toBe('ACCOUNT_PATH_OFF')
      }
      expect(stripe.calls).toHaveLength(asked)
      expect(await untouched(stripe, failed)).toEqual(before)
      expect(await keysClaimed()).toEqual(claimed)
      // On: the two kinds, and no other, are what it needs. The same key was never used.
      expect(CUSTOMER_PAYMENT_KINDS).toEqual(['customer_payments', 'payment_retries'])
      expect(customerPaymentsPathOff('payment_retries,customer_payments')).toBeNull()
      expect((await quote({ switchOn: 'customer_payments,payment_retries' })).status).toBe(200)
      expect((await pay(shown(), { switchOn: 'customer_payments,payment_retries', key })).body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(stripe.netPence).toBe(4000)
    })
  })
})

// Brief W92i2 (the batch 3 review's S2). Signed in, Pay could be pressed without end on a card the bank declines (a bank
// check each time). The press is now counted against the caller's address in the checkout's limiter (10 a minute, its
// own count), from its gate: after the switch, and before the press's key is claimed, so a press refused there stores
// nothing and its key stays unused.
describe("W92i2 (the batch 3 review's S2): the payment is counted in the checkout's limiter under its own name, from the gate", () => {
  const TOO_MANY = { status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries }
  const COUNTED = ['payment_retry', `/api/v1/customer/memberships/${ID.membership}/retry-payment`]

  it("past the limit the press is refused as too many tries in the website's words before any key is claimed: nothing read from Stripe, nothing sent, no record, nothing taken; the quote is a read and is never counted; under the limit again, the same press pays, once", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      const claimed = await keysClaimed()
      const key = crypto.randomUUID()
      limiter.full.add('payment_retry')
      const refused = await pay(shown(), { key })
      expect(refusal(refused)).toEqual(TOO_MANY)
      // It gives no figures: nothing was read to give them.
      expect(refused.body.error?.details?.quote).toBeUndefined()
      expect(stripe.calls).toHaveLength(asked)
      expect(await untouched(stripe, failed)).toEqual(before)
      expect(await keysClaimed()).toEqual(claimed)
      expect(limiter.counted).toEqual([COUNTED])

      // The quote is a read: with the press past its limit it still says what there is to pay, and counts nothing.
      expect(await quoted()).toMatchObject({ amount: '40.00', card: VISA, canPay: true })
      expect(limiter.counted).toEqual([COUNTED])

      // Under the limit again: the key was never used, so the same press runs, and pays once.
      limiter.full.clear()
      const paid = await pay(shown(), { key })
      expect([paid.status, paid.replayed], JSON.stringify(paid.body)).toEqual([200, false])
      expect(paid.body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(pays(stripe)).toHaveLength(1)
      expect(stripe.netPence).toBe(4000)
      expect(limiter.counted).toEqual([COUNTED, COUNTED])

      // The same press again, past the limit: its stored answer, counted no more, and nothing sent a second time.
      limiter.full.add('payment_retry')
      const again = await pay(shown(), { key })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, true, paid.body.data])
      expect(limiter.counted).toEqual([COUNTED, COUNTED])
      expect(pays(stripe)).toHaveLength(1)
    })
  })

  it('"Save card and pay" sends a card-save, a save and a payment, each counted apart: the payment past its limit, the card is still saved; the card presses past theirs, the payment still goes, on the card just saved', async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      limiter.full.add('payment_retry')
      const id = await cardEntered(stripe)
      expect((await saveCard(id)).body.data).toMatchObject({ card: MASTERCARD, confirming: null })
      expect(refusal(await pay(shown('40.00', MASTERCARD)))).toEqual(TOO_MANY)
      expect([pays(stripe), stripe.netPence]).toEqual([[], 0])

      limiter.full.clear()
      limiter.full.add('card_setup').add('card_save')
      const paid = await pay(shown('40.00', MASTERCARD))
      expect(paid.body.data, JSON.stringify(paid.body)).toMatchObject({ amount: '40.00', card: MASTERCARD, confirming: null })
      expect(paidOn(stripe)).toEqual([cardIn(stripe, id)])
      expect(limiter.counted.map(([what]) => what)).toEqual(['card_setup', 'card_save', 'payment_retry', 'payment_retry'])
    })
  })

  it("never counted: a press the switch refuses, one with no login, or a body the route won't take", async () => {
    await onMo(async (stripe) => {
      await renewalHasFailed(stripe)
      expect((await pay(shown(), { switchOn: 'payment_retries,customer_cards,card_moves' })).status).toBe(501)
      expect((await pay(shown(), { switchOn: 'customer_payments' })).status).toBe(501)
      expect((await pay(shown(), { as: null })).status).toBe(401)
      expect((await pay({ ...shown(), customerId: ID.customer })).status).toBe(400)
      expect(limiter.counted).toEqual([])
      expect(pays(stripe)).toEqual([])
    })
  })
})

describe('the database fails: a press it rolled back is a definite refusal; a COMMIT with no answer is not kept against the press key (W92h "Noticed" 4)', () => {
  /**
   * `db` for one press, with the transaction that writes the record (P1: the only one that locks the customer's row)
   * answering its COMMIT with nothing: `saved`, it committed all the same; `lost`, it didn't. Every other transaction,
   * the route's own for the press key included, goes through as it is.
   */
  function p1CommitUnanswered(inner: Db, how: 'saved' | 'lost'): Db {
    let done = false
    const notCommitted = new Error('rolled back by the test')
    const locksCustomer = (sql: string) => /FROM customers WHERE id = \$1::uuid FOR NO KEY UPDATE/.test(sql)
    const unanswered = () => new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
    return new Proxy(inner, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
        return async <R>(fn: (tx: Tx) => Promise<R>) => {
          let thisIsP1 = false
          let result: R
          try {
            result = await target.transaction(async (tx) => {
              const answer = await fn(
                new Proxy(tx, {
                  get(t, p, r) {
                    if (p !== 'query') return Reflect.get(t, p, r) as unknown
                    return async (sql: string, params?: readonly SqlParam[]) => {
                      if (!done && locksCustomer(sql)) thisIsP1 = true
                      return t.query(sql, params)
                    }
                  },
                })
              )
              if (thisIsP1 && how === 'lost') throw notCommitted
              return answer
            })
          } catch (err) {
            if (err !== notCommitted) throw err
            done = true
            throw unanswered()
          }
          if (thisIsP1) {
            done = true
            throw unanswered()
          }
          return result
        }
      },
    })
  }
  const pressWith = async (proxy: Db, body: unknown, options: Call): Promise<Answer> => {
    holder.db = proxy
    try {
      return await pay(body, options)
    } finally {
      holder.db = db
    }
  }

  /**
   * `db` for one press, with the first read whose SQL matches answered as the database not reached (on its own or
   * inside a transaction). Everything else, the route's own reads and its press key included, goes through as it is.
   */
  function readFails(inner: Db, matches: RegExp): Db {
    let failed = false
    const orFail = (sql: string) => {
      if (failed || !matches.test(sql)) return
      failed = true
      throw new DbUnavailableError('The database could not be reached. Please try again in a moment.', 'the test: connection lost')
    }
    const reading = <Q extends { query: Db['query'] }>(target: Q): Q =>
      new Proxy(target, {
        get(t, p, r) {
          if (p !== 'query') return Reflect.get(t, p, r) as unknown
          return async (sql: string, params?: readonly SqlParam[]) => {
            orFail(sql)
            return t.query(sql, params)
          }
        },
      })
    return new Proxy(reading(inner), {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
        return <R>(fn: (tx: Tx) => Promise<R>) => inner.transaction((tx) => fn(reading(tx)))
      },
    })
  }

  it('a read before the press fails (whose membership it is, then the figures as they are now): `try_again` each time, a definite refusal, with nothing read from Stripe, nothing sent and no record; the page lets the key go, and its next press pays', async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const asked = stripe.calls.length
      // 1: the customer file's own read of whose membership it is.
      expect(refusal(await pressWith(readFails(db, /AS held_unpaid/), shown(), {}))).toEqual(blocked('try_again', WORDS.tryAgain))
      // 2: the rule's read of the row, for the figures as they are now (before Stripe is read).
      expect(refusal(await pressWith(readFails(db, /AS bookings_waiting/), shown(), {}))).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(stripe.calls).toHaveLength(asked)
      expect(await untouched(stripe, failed)).toEqual(before)
      // Neither is kept against anything: the next press (a new key, as the page's is after a refusal) pays.
      expect((await pay(shown())).body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(pays(stripe)).toHaveLength(1)
    })
  })

  it("the record can't be written (rolled back): `try_again`, nothing sent, no record; the page lets the key go, and its next press pays", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const before = await untouched(stripe, failed)
      const answer = await whileFailing(db, { table: 'audit_log', event: 'INSERT', when: `NEW.action = '${PAYMENT_RETRY_ACTION}'` }, () => pay(shown()))
      expect(refusal(answer)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await untouched(stripe, failed)).toEqual(before)
      expect((await pay(shown())).body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(pays(stripe)).toHaveLength(1)
    })
  })

  it("the record's COMMIT unanswered, and it had saved: 500 with no reason (the page keeps its key), nothing sent, and no answer kept against the key; the same press again runs and finds the record open: \"still confirming\", nothing sent; the automatic check ends it as not taken, and then a press pays, once", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const key = crypto.randomUUID()
      const first = await pressWith(p1CommitUnanswered(db, 'saved'), shown(), { key })
      expect([first.status, first.body.error?.code, first.body.error?.details]).toEqual([500, 'INTERNAL', undefined])
      expect(asThePageReadsIt(first)).toEqual({ kind: 'no_answer', letsKeyGo: false })
      // It committed, as such a COMMIT may have: the record is there, and nothing was sent.
      expect(await states()).toEqual(['started'])
      expect(pays(stripe)).toEqual([])
      // Not kept: no row for the key (before W92i its 500 was stored, and given back to every press of that key).
      expect(await keysClaimed()).not.toContain(key)

      // The same press again: it runs (not replayed), and finds the truth: a payment of this renewal is open.
      const again = await pay(shown(), { key })
      expect(again.replayed).toBe(false)
      expect(refusal(again)).toEqual(blocked('still_confirming', WORDS.stillConfirming))
      expect(pays(stripe)).toEqual([])
      expect(await states()).toEqual(['started'])
      // That answer is kept, as every refusal is.
      expect(await keysClaimed()).toContain(key)
      expect((await pay(shown(), { key })).replayed).toBe(true)

      // Past the window the run reads the invoice (open, its payment took nothing) and ends the record. Then a press pays.
      pastTheWindow()
      expect(await retryItems(stripe)).toMatchObject([{ kind: 'payment_retry', outcome: 'undone' }])
      expect(await states()).toEqual(['started', 'not_taken'])
      expect((await pay(shown())).body.data).toMatchObject({ amount: '40.00', confirming: null })
      expect(pays(stripe)).toHaveLength(1)
      expect(stripe.netPence).toBe(4000)
      expect(await booking(failed.eleventh)).toEqual({ status: 'confirmed', due: null })
    })
  })

  it("the record's COMMIT unanswered, and it had not saved: 500, no record, nothing sent; the same press again runs and pays, once", async () => {
    await onMo(async (stripe) => {
      const failed = await renewalHasFailed(stripe)
      const key = crypto.randomUUID()
      const first = await pressWith(p1CommitUnanswered(db, 'lost'), shown(), { key })
      expect([first.status, first.body.error?.code, first.body.error?.details]).toEqual([500, 'INTERNAL', undefined])
      expect(await states()).toEqual([])
      expect(pays(stripe)).toEqual([])
      expect(await keysClaimed()).not.toContain(key)

      const again = await pay(shown(), { key })
      expect([again.status, again.replayed]).toEqual([200, false])
      expect(again.body.data).toEqual({ membershipId: ID.membership, amount: '40.00', alreadyPaid: false, card: VISA, bookingsConfirmed: 2, confirming: null })
      expect(pays(stripe)).toHaveLength(1)
      expect(stripe.netPence).toBe(4000)
      expect(await membership()).toEqual({ status: 'active', renews: '2027-01-10' })
      expect(await booking(failed.fifteenth)).toEqual({ status: 'confirmed', due: null })
      // Kept now: a third send of the key is that answer, and nothing is sent again.
      const third = await pay(shown(), { key })
      expect([third.replayed, third.body.data]).toEqual([true, again.body.data])
      expect(pays(stripe)).toHaveLength(1)
    })
  })
})

describe('the words (drafts for Wayne), and the reasons', () => {
  it('are these', () => {
    expect({ ...WORDS, declined: WORDS.declined('Your card was declined') }).toEqual({
      switchedOff: 'Sorry, we can’t take this payment online right now. Please try again later, or get in touch and we’ll help.',
      tooManyTries: 'Too many tries. Please wait a minute and try again.',
      notFound: 'We couldn’t find that membership.',
      nothingToPay: 'There’s nothing to pay on this membership right now. Your last payment may already have gone through.',
      membershipEnded: 'This membership has ended, so we can’t take this payment. Please get in touch and we’ll help.',
      noSavedCard: 'You don’t have a saved card yet. Add a card to make this payment.',
      cardNotReady: 'We’re still setting up your card with our payment provider. Please try again in a few minutes.',
      cardNotUsable: 'Your saved card can’t be used for this payment. Add a card to pay.',
      stillConfirming: 'We’re still confirming your last payment with our payment provider. You don’t need to pay again.',
      busy: 'We’re making another change to your membership just now. Please try again in a few minutes.',
      figuresChanged: 'This payment has changed since you opened this. Please check it and try again.',
      declined: 'Your card was declined. Nothing has been taken.',
      declinedPlainly: 'Your card was declined',
      bankConfirmation: 'Your bank wants to confirm this payment. Please call us.',
      notTaken: 'We couldn’t take this payment, and nothing has been taken. Please try again, or get in touch and we’ll help.',
      getInTouch: 'We can’t take this payment online. Please get in touch and we’ll help.',
      tryAgain: 'We couldn’t take the payment just now. Nothing has been taken. Please try again.',
      confirming: 'We’re confirming this payment with our payment provider. You don’t need to pay again.',
      paidUpdating: 'Your payment has gone through. We’re bringing your membership up to date.',
      paidAfterEnd: 'Your payment went through, but your membership had already ended. We’ll be in touch to refund it.',
    })
    // No word of the desk's, or of Stripe, in any of them.
    for (const words of Object.values({ ...WORDS, declined: WORDS.declined('Your card was declined') })) expect(words).not.toMatch(/Stripe|manager|Orders page|Issue refunds|desk|subscription|invoice/i)
  })

  it("each of W47r's reasons has the customer's reason and words; one with none of its own is \"get in touch\"", () => {
    const expected: Record<string, string> = {
      membership_not_found: 'membership_not_found',
      not_past_due: 'nothing_to_pay',
      not_behind: 'nothing_to_pay',
      nothing_to_pay: 'nothing_to_pay',
      last_day_passed: 'membership_ended',
      subscription_cancelled: 'membership_ended',
      cancel_date_reached: 'membership_ended',
      no_saved_card: 'no_saved_card',
      card_not_moved: 'card_not_ready',
      card_step_open: 'card_not_ready',
      retry_held: 'still_confirming',
      payment_date_changing: 'busy',
      step_open: 'busy',
      amount_not_confirmed: 'figures_changed',
      amount_changed: 'figures_changed',
      card_changed: 'figures_changed',
      invoice_changed: 'figures_changed',
      not_read: 'try_again',
      not_sent: 'try_again',
      key_refused: 'try_again',
      changed_since: 'try_again',
      // None of its own: something the website can't put right.
      no_subscription: 'get_in_touch',
      subscription_missing: 'get_in_touch',
      customer_mismatch: 'get_in_touch',
      no_invoice: 'get_in_touch',
      invoice_not_open: 'get_in_touch',
      not_pounds: 'get_in_touch',
      permission_denied: 'get_in_touch',
      anything_new: 'get_in_touch',
      constructor: 'get_in_touch',
    }
    for (const [ruleReason, reason] of Object.entries(expected)) expect(paymentRefusalWords(ruleReason).reason, ruleReason).toBe(reason)
    // Every reason the website can be given is one the contract names.
    const reasons = new Set<string>(CUSTOMER_PAYMENT_REFUSALS)
    for (const reason of new Set(Object.values(expected))) expect(reasons.has(reason), reason).toBe(true)
    // W92i2 (S2): and the route's own, from its gate (no reason of W47r's gives it). W92i3: and `card_not_usable`, which
    // no reason of W47r's gives by itself either: it is `card_not_ready`'s two reasons with no card save in hand (payment-retry.ts).
    expect(CUSTOMER_PAYMENT_REFUSALS).toEqual(['switched_off', 'membership_not_found', 'nothing_to_pay', 'membership_ended', 'no_saved_card', 'card_not_ready', 'still_confirming', 'busy', 'figures_changed', 'declined', 'bank_confirmation', 'not_taken', 'get_in_touch', 'try_again', 'too_many_tries', 'card_not_usable'])
  })
})
