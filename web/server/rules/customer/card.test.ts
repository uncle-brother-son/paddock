import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as saveRoute } from '@/app/api/v1/customer/card/route'
import { POST as setupRoute } from '@/app/api/v1/customer/card/setup/route'
import { POST as deskSaveRoute } from '@/app/api/v1/staff/customers/[customerId]/saved-card/route'
import { customerCardRefusalSchema, customerCardSaveOutputSchema, customerCardSetupOutputSchema } from '@/contracts'
import { letsKeyGo, readAccountWrite } from '@/lib/account/writes'
import { DbCommitUnknownError, DbError, type Db, type SqlParam, type Tx } from '@/server/db'
import { CLIENT_SECRET_WINDOW_MINUTES, pruneClientSecrets } from '@/server/http/idempotency'
import { CARD_SAVED_ACTION, INVOICE_DEFAULT_ACTION } from '@/server/rules/customers/saved-card'
import { STEP_LEFT_ACTION, stepKey } from '@/server/rules/memberships/left'
import { reconcile } from '@/server/rules/orders/reconcile'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { insert } from '@/server/rules/testing/database'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { ID, MO_SUBSCRIPTION, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { CARD_SETUP_ACTION } from './card'
import { CUSTOMER_CARD_WORDS as WORDS } from './card-words'
import { readCustomerDetails } from './details'

// Brief W92h (the W92 plan's 5.2 "W92h"; L-A2, R1, R4; FB17; plan surprise 2): the website's Update card and Add card,
// through the two customer routes on the replay's live schema with the fake Stripe:
//  - POST card/setup: a card-save (SetupIntent) for the signed-in customer's own Stripe customer (made if none, as the
//    checkout makes it), cards only (Apple Pay and Google Pay are cards), for off-session use, under a key from the
//    press; it answers the client secret and nothing else;
//  - POST card: the card-save the page confirmed with Stripe, by its id. Read from Stripe and refused unless it is this
//    customer's (FB17: another customer's reads as not there), succeeded, and its card can be charged later
//    (`resolveOnlineCard`); then W42's own rule (customers/saved-card.ts) with the customer as the actor: the card and
//    its expiry saved, one card step per live membership, each subscription moved, and no payment taken (Q45);
//  - the desk as it was: a reader's tap is still saved there, and an online card is still refused there;
//  - every refusal in the website's words, a definite one (the page lets its press key go);
//  - the switch: `customer_cards` and staff's `card_moves`, before the key is claimed;
//  - W92i2 (the batch 3 review's S2): each press counted in the checkout's limiter under its own name, after the switch
//    and before the key is claimed.
// The replay's clock is 10 Nov 2026 09:00. Mo (the member) has one live membership on `sub_mo` and the card `pm_member`;
// Sam has the card `pm_seed` and no membership.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
// W92i2 (S2): the checkout's limiter as the routes ask it (server/http/rate-limit.ts; its own test holds the binding and
// the keys). `counted`: each count asked for and the request it was asked with, in order. `full`: the counts past their
// limit, so a press counted there is refused. None is, unless a test says so.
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
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the Supabase user's id (as cancels.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

/** Sam (ID.customer) and Mo (ID.member) signed in. */
const SAM = '33000000-0000-4000-8000-00000000f311'
const MO = '33000000-0000-4000-8000-00000000f312'
const MO_STRIPE = 'cus_member'
const SAM_STRIPE = 'cus_seed'
const MONTHLY_PRICE = 'price_seed_monthly'
const SECOND_MEMBERSHIP = '10000000-0000-4000-8000-0000000092a1'
const SECOND_SUBSCRIPTION = 'sub_mo_second'
const STAFF_KEY = 'test-staff-api-key'
/** ORDER_SWITCH with the website's card presses on: their own kind and staff's. */
const KINDS_ON = 'card_moves,customer_cards'
const SETUP_ENDPOINT = 'POST /api/v1/customer/card/setup'
const WINDOW_MS = 15 * 60_000
const pastTheWindow = () => vi.setSystemTime(Date.now() + WINDOW_MS + 60_000)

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
const set =
  (sql: string, params: unknown[] = [ID.membership]): Prepare =>
  async (seedDb) =>
    void (await seedDb.query(sql, params as string[]))
/** A second live membership for Mo, on its own subscription. */
const secondMembership =
  (status = 'active'): Prepare =>
  async (seedDb, stripe) => {
    await insert(seedDb, 'customer_memberships', { id: SECOND_MEMBERSHIP, customer_id: ID.member, plan_id: ID.plan, start_date: '2026-02-01', subscription_status: status, billing_frequency: 'monthly', stripe_subscription_id: SECOND_SUBSCRIPTION })
    stripe.addSubscription(SECOND_SUBSCRIPTION, MO_STRIPE, MONTHLY_PRICE)
  }
/** Sam as a customer who has never paid: no Stripe customer and no card. */
const samHasNeverPaid: Prepare = async (seedDb) =>
  void (await seedDb.query('UPDATE customers SET stripe_customer_id = NULL, saved_payment_method_id = NULL, saved_card_last4 = NULL, saved_card_brand = NULL WHERE id = $1', [ID.customer]))

/** The replay's seed, Sam and Mo signed in, Mo's membership as live ones are (a Stripe subscription), then `prepare`, then `work`. */
async function onMo(work: (stripe: FakeStripe) => Promise<void>, ...prepare: Prepare[]): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92h update card',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, MONTHLY_PRICE)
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

type ErrorBody = { code: string; message: string; details?: Record<string, unknown> & { reason?: string; message?: string; kinds?: string[] } }
type Answer = { status: number; replayed: boolean; body: { ok: boolean; data?: Record<string, unknown>; error?: ErrorBody } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
/** `as`: the signed-in login (null: no token at all). `key`: the press's key (a new one each press unless given). */
type Call = { as?: string | null; key?: string; switchOn?: string }

async function call(route: unknown, ending: 'card' | 'card/setup', body: unknown, { as = MO, key = crypto.randomUUID(), switchOn = KINDS_ON }: Call = {}): Promise<Answer> {
  // The replay holds the clock still (Postgres's too): moved on between presses, so rows read in time order keep theirs.
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch(switchOn, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/${ending}`, {
        method: 'POST',
        headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), 'idempotency-key': key, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({}) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}
const setup = (options: Call = {}) => call(setupRoute, 'card/setup', {}, options)
const save = (setupIntentId: string, options: Call = {}) => call(saveRoute, 'card', { setupIntentId }, options)

/** The fake's client secret is its card-save's id and `_secret` (Stripe's own has the id before `_secret_`). */
function cardSaveOf(stripe: FakeStripe, answer: Answer): string {
  expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  const id = customerCardSetupOutputSchema.parse(answer.body.data).clientSecret.replace(/_secret$/, '')
  expect(stripe.setupIntentState(id), id).not.toBeNull()
  return id
}
type Entered = NonNullable<Parameters<FakeStripe['confirmCardSetup']>[1]>
/** The popup as far as Stripe: POST card/setup as `options.as`, then the card entered and confirmed in the browser. The card-save's id. */
async function confirmed(stripe: FakeStripe, card: Entered = {}, options: Call = {}): Promise<string> {
  const id = cardSaveOf(stripe, await setup(options))
  stripe.confirmCardSetup(id, card)
  return id
}
const cardIn = (stripe: FakeStripe, setupIntentId: string): string => stripe.setupIntentState(setupIntentId)?.paymentMethod ?? 'no card'

/** The desk's own save (W42's staff route), as the staff app presses it after a tap: `card_moves` on. */
async function deskSave(setupIntentId: string, customerId: string = ID.member): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch('card_moves', async () => {
    const response = await deskSaveRoute(
      new Request(`https://worker.test/api/v1/staff/customers/${customerId}/saved-card`, {
        method: 'POST',
        headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
        body: JSON.stringify({ setupIntentId }),
      }),
      { params: Promise.resolve({ customerId }) }
    )
    return { status: response.status, replayed: false, body: (await response.json()) as Answer['body'] }
  })
}
/** A card-save tap on the reader for `stripeCustomer`, which leaves the reusable card `card` (as customers/saved-card.test.ts). */
async function tapped(stripe: FakeStripe, stripeCustomer: string, card: string): Promise<string> {
  const intent = await stripe.setupIntents.create({ customer: stripeCustomer, payment_method_types: ['card_present'], usage: 'off_session' })
  stripe.completeReaderSetup(intent.id, { generatedCard: card })
  return intent.id
}
/**
 * W92z2 (N-routes 1): a card-save put on record by hand as one the customer's own POST card/setup made, for the shapes
 * that press never makes (kept for use while they are there only; a reader's tap), so the save's later checks are still
 * reached for them.
 */
const putOnRecord = (setupIntentId: string, customerId: string = ID.member) =>
  insert(db, 'audit_log', { actor_type: 'customer', actor_id: customerId, action: CARD_SETUP_ACTION, entity_type: 'customer', entity_id: customerId, details: { setupIntentId } })

/**
 * A refusal as the website gets it: status, code, reason, words; the words are the message itself, the details are the
 * contract's, and the page reads it as a definite refusal (so the press's key is let go).
 */
function refusal(answer: Answer): { status: number; code: string | undefined; reason: unknown; words: unknown } {
  expect(answer.body.error?.message, JSON.stringify(answer.body)).toBe(answer.body.error?.details?.message)
  expect(customerCardRefusalSchema.safeParse(answer.body.error?.details).success, JSON.stringify(answer.body.error)).toBe(true)
  const read = readAccountWrite(answer.status, answer.body, customerCardSaveOutputSchema)
  expect([read.kind, letsKeyGo(read)]).toEqual(['refused', true])
  return { status: answer.status, code: answer.body.error?.code, reason: answer.body.error?.details?.reason, words: answer.body.error?.details?.message }
}
const notFound = { status: 404, code: 'NOT_FOUND', reason: 'card_not_found', words: WORDS.notFound }
const blocked = (reason: string, words: string) => ({ status: 409, code: 'CONFLICT', reason, words })

// --- What the tests read

type AuditRow = { action: string; actor_type: string; actor_id: string | null; entity_type: string; entity_id: string; details: Record<string, unknown> }
// Rows written back to back can share a millisecond: a step's `left` row is read before any other row of that moment.
const audited = (action: string) =>
  db.query<AuditRow>("SELECT action, actor_type, actor_id, entity_type, entity_id, details FROM audit_log WHERE action = $1 ORDER BY at, (details->>'state' = 'left') DESC NULLS LAST, details->>'stepId'", [action])
const cardOf = async (customerId: string = ID.member) =>
  (
    await db.query<{ card: string | null; last4: string | null; brand: string | null; month: number | null; year: number | null; stripe: string | null }>(
      'SELECT saved_payment_method_id AS card, saved_card_last4 AS last4, saved_card_brand AS brand, saved_card_exp_month AS month, saved_card_exp_year AS year, stripe_customer_id AS stripe FROM customers WHERE id = $1',
      [customerId]
    )
  )[0]
const MOS_OLD_CARD = { card: 'pm_member', last4: '4444', brand: 'visa', month: null, year: null, stripe: MO_STRIPE }
const SAMS_OLD_CARD = { card: 'pm_seed', last4: '4242', brand: 'visa', month: null, year: null, stripe: SAM_STRIPE }
/** Every step row, oldest first: [kind, state, the card it wants, its subscription]. */
const stepRows = async () =>
  (await audited(STEP_LEFT_ACTION)).map((row) => {
    const want = row.details['want'] as { paymentMethod?: string }
    return [row.details['kind'], row.details['state'], want.paymentMethod ?? null, row.details['subscriptionId']]
  })
const cardStepIds = async () => (await audited(STEP_LEFT_ACTION)).filter((row) => row.details['kind'] === 'payment_method' && row.details['state'] === 'left').map((row) => String(row.details['stepId']))
const methods = (stripe: FakeStripe, pattern: RegExp) => stripe.calls.map((one) => one.method).filter((method) => pattern.test(method))
const callsOf = (stripe: FakeStripe, method: string) => stripe.calls.filter((one) => one.method === method)
const paramsOf = (one: { params: unknown } | undefined): Record<string, unknown> => (one?.params ?? {}) as Record<string, unknown>
const updates = (stripe: FakeStripe) => callsOf(stripe, 'subscriptions.update')
const subscriptionCard = (stripe: FakeStripe, id: string = MO_SUBSCRIPTION) => stripe.subscriptionSettings(id)?.defaultPaymentMethod ?? null
/** Anything that takes, gives back or starts a payment. Q45: a card save sends none of them. */
const MONEY = /^(paymentIntents\.|invoices\.|refunds\.|charges\.|subscriptions\.(create|cancel))/
const listed = async () => (await stuckList(db)).steps
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
const no = () => ({ kind: 'error' as const, error: fakeStripeErrors.invalid('subscription_update_refused', 'This subscription cannot be updated right now.') })
const noAnswer = () => ({ kind: 'error' as const, error: fakeStripeErrors.server() })
const statusOf = async (membershipId: string = ID.membership) => (await db.query<{ status: string }>('SELECT subscription_status AS status FROM customer_memberships WHERE id = $1', [membershipId]))[0]?.status
const keysClaimed = async () => (await db.query<{ key: string }>('SELECT key FROM api_idempotency ORDER BY key')).map((row) => row.key)

/** Everything a refused save must leave as it was: both customers' cards, the audit rows, the steps, and nothing sent to change Stripe. */
async function untouched(stripe: FakeStripe) {
  return {
    mo: await cardOf(),
    sam: await cardOf(ID.customer),
    saved: (await audited(CARD_SAVED_ACTION)).length,
    invoiceDefaults: (await audited(INVOICE_DEFAULT_ACTION)).length,
    steps: (await stepRows()).length,
    changes: methods(stripe, /^(subscriptions\.update|customers\.(update|create))/).length,
    money: methods(stripe, MONEY),
    subscription: subscriptionCard(stripe),
  }
}

describe('POST card/setup: a card-save for the signed-in customer, and nothing else', () => {
  it("made for the customer's own Stripe customer: cards only (wallets are cards), for off-session use, under a key from the press; the client secret is the whole answer", async () => {
    await onMo(async (stripe) => {
      const before = await untouched(stripe)
      const key = crypto.randomUUID()
      const answer = await setup({ key })
      const id = cardSaveOf(stripe, answer)
      expect(answer.body.data).toEqual({ clientSecret: `${id}_secret` })
      const [made, ...others] = callsOf(stripe, 'setupIntents.create')
      expect(others).toEqual([])
      expect(made?.params).toEqual({ customer: MO_STRIPE, payment_method_types: ['card'], usage: 'off_session', metadata: { supabase_customer_id: ID.member, flow: 'account_card' } })
      expect(made?.idempotencyKey).toBe(`${ID.member}:card-setup.${key}`)
      // Her Stripe customer was on her row: none looked for, none made. Nothing is saved or sent by asking.
      expect(methods(stripe, /^customers\./)).toEqual([])
      expect(await untouched(stripe)).toEqual(before)
      expect(stripe.setupIntentState(id)).toEqual({ status: 'requires_payment_method', paymentMethod: null })
    })
  })

  it('a customer with no Stripe customer gets one made, as the checkout makes it, and it is saved to their row; the next press makes no second one', async () => {
    await onMo(async (stripe) => {
      const id = cardSaveOf(stripe, await setup({ as: SAM }))
      const [created, ...others] = callsOf(stripe, 'customers.create')
      expect(others).toEqual([])
      expect(paramsOf(created)['metadata']).toEqual({ supabase_customer_id: ID.customer })
      expect(created?.idempotencyKey).toBe(`${ID.customer}:stripe-customer`)
      const stripeCustomer = (await cardOf(ID.customer))?.stripe
      expect(stripeCustomer).toMatch(/^cus_fake_/)
      expect(paramsOf(callsOf(stripe, 'setupIntents.create')[0])['customer']).toBe(stripeCustomer)
      expect(stripe.setupIntentState(id)?.status).toBe('requires_payment_method')

      cardSaveOf(stripe, await setup({ as: SAM }))
      expect(callsOf(stripe, 'customers.create')).toHaveLength(1)
      expect(callsOf(stripe, 'setupIntents.create').map((one) => paramsOf(one)['customer'])).toEqual([stripeCustomer, stripeCustomer])
    }, samHasNeverPaid)
  })

  it('a key per press: the same press again answers the same card-save and sends nothing; a new press makes a new one', async () => {
    await onMo(async (stripe) => {
      const key = crypto.randomUUID()
      const first = await setup({ key })
      const again = await setup({ key })
      expect(again.replayed).toBe(true)
      expect(again.body.data).toEqual(first.body.data)
      expect(callsOf(stripe, 'setupIntents.create')).toHaveLength(1)

      const next = await setup()
      expect(cardSaveOf(stripe, next)).not.toBe(cardSaveOf(stripe, first))
      const keys = callsOf(stripe, 'setupIntents.create').map((one) => one.idempotencyKey)
      expect(keys).toHaveLength(2)
      expect(new Set(keys).size).toBe(2)
    })
  })

  it("Stripe refuses, or gives no clear answer twice (sent once more under the same key): a definite refusal in the website's words, and the next press works", async () => {
    await onMo(async (stripe) => {
      stripe.failNext('setupIntents.create', { kind: 'error', error: fakeStripeErrors.invalid('parameter_invalid', 'Stripe said no to this card-save.') })
      const refused = await setup()
      expect(refusal(refused)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(callsOf(stripe, 'setupIntents.create')).toHaveLength(1)
      // Stripe's own words never reach the page.
      expect(JSON.stringify(refused.body)).not.toContain('Stripe said no')

      // No clear answer: Stripe keeps a 500 against the key, so the second send (the same key) gets it again.
      stripe.failNext('setupIntents.create', noAnswer())
      expect(refusal(await setup())).toEqual(blocked('try_again', WORDS.tryAgain))
      const sent = callsOf(stripe, 'setupIntents.create')
      expect(sent).toHaveLength(3)
      expect(sent[1]?.idempotencyKey).toBe(sent[2]?.idempotencyKey)

      // The answer lost on the way back: the second send, under the same key, is answered with the card-save made.
      stripe.failNext('setupIntents.create', { kind: 'lost_response' })
      const lost = await setup()
      expect(lost.status, JSON.stringify(lost.body)).toBe(200)
      expect(callsOf(stripe, 'setupIntents.create')).toHaveLength(5)

      expect((await setup()).status).toBe(200)
    })
  })

  it("the stored answer's client secret is taken out after 15 minutes", async () => {
    await onMo(async () => {
      const key = crypto.randomUUID()
      const answer = await setup({ key })
      const secret = customerCardSetupOutputSchema.parse(answer.body.data).clientSecret
      const stored = () => db.query<{ endpoint: string; secret: string | null; kept: Record<string, unknown> }>(`SELECT endpoint, response #>> '{data,clientSecret}' AS secret, response -> 'data' AS kept FROM api_idempotency WHERE key = $1`, [key])
      // Inside the window: kept, so a press whose answer was lost gets it back.
      expect(await pruneClientSecrets(db)).toBe(0)
      expect(await stored()).toEqual([{ endpoint: SETUP_ENDPOINT, secret, kept: { clientSecret: secret } }])
      await db.query('UPDATE api_idempotency SET created_at = now() - make_interval(mins => $2::int) WHERE key = $1', [key, CLIENT_SECRET_WINDOW_MINUTES + 1])
      expect(await pruneClientSecrets(db)).toBe(1)
      expect(await stored()).toEqual([{ endpoint: SETUP_ENDPOINT, secret: null, kept: {} }])
    })
  })

  it("signed out, or a body naming a customer: refused by the route before anything (the customer is the token's)", async () => {
    await onMo(async (stripe) => {
      const signedOut = await setup({ as: null })
      expect([signedOut.status, signedOut.body.error?.code]).toEqual([401, 'UNAUTHORISED'])
      const named = await call(setupRoute, 'card/setup', { customerId: ID.customer })
      expect([named.status, named.body.error?.code, named.body.error?.details?.reason]).toEqual([400, 'VALIDATION', 'details_needed'])
      expect(stripe.calls).toEqual([])
    })
  })
})

describe("POST card: the card saved by W42's rule, the customer as the actor; every live membership moved by its card step; no payment (Q45)", () => {
  it('Update card: brand, last four and expiry saved; the audit row names the customer; her membership moved under its step, with only its card sent; the page is told the card as Personal info reads it', async () => {
    await onMo(async (stripe) => {
      stripe.cardExpiry = { exp_month: 8, exp_year: 2029 }
      const id = await confirmed(stripe, { brand: 'mastercard', last4: '5556' })
      const card = cardIn(stripe, id)
      const answer = await save(id)
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(customerCardSaveOutputSchema.parse(answer.body.data)).toEqual({ card: { brand: 'mastercard', last4: '5556', expMonth: 8, expYear: 2029 }, confirming: null })
      // No Stripe id of any kind reaches the page (L-A1).
      expect(JSON.stringify(answer.body.data)).not.toMatch(/pm_|cus_|seti_|sub_/)
      expect(await cardOf()).toEqual({ card, last4: '5556', brand: 'mastercard', month: 8, year: 2029, stripe: MO_STRIPE })
      expect((await readCustomerDetails(db, ID.member, null)).savedCard).toEqual(answer.body.data?.['card'])

      const [saved, ...others] = await audited(CARD_SAVED_ACTION)
      expect(others).toEqual([])
      expect(saved).toMatchObject({ actor_type: 'customer', actor_id: ID.member, entity_type: 'customer', entity_id: ID.member })
      expect(saved?.details).toMatchObject({ paymentMethodId: card, last4: '5556', brand: 'mastercard', setupIntentId: id, replaced: 'pm_member', subscriptions: [MO_SUBSCRIPTION] })

      const [stepId] = await cardStepIds()
      expect(await stepRows()).toEqual([
        ['payment_method', 'left', card, MO_SUBSCRIPTION],
        ['payment_method', 'done', card, MO_SUBSCRIPTION],
      ])
      expect((await audited(STEP_LEFT_ACTION)).map((row) => [row.actor_type, row.actor_id])).toEqual([
        ['customer', ID.member],
        ['customer', ID.member],
      ])
      // Stripe: the card-save read once with its card, then W42's sends: the subscription read, its one update, the invoice default last.
      expect(methods(stripe, /^(setupIntents\.retrieve|paymentMethods\.|subscriptions\.|customers\.)/)).toEqual(['setupIntents.retrieve', 'subscriptions.retrieve', 'subscriptions.update', 'customers.update'])
      expect(paramsOf(callsOf(stripe, 'setupIntents.retrieve')[0])).toEqual({ id, expand: ['payment_method'] })
      expect(paramsOf(updates(stripe)[0])).toEqual({ id: MO_SUBSCRIPTION, default_payment_method: card })
      expect(updates(stripe)[0]?.idempotencyKey).toBe(stepKey({ id: stepId as string, kind: 'payment_method' }))
      expect(callsOf(stripe, 'customers.update').map((one) => one.params)).toEqual([{ id: MO_STRIPE, invoice_settings: { default_payment_method: card } }])
      expect(subscriptionCard(stripe)).toBe(card)
      // No payment is taken, given back or started, and nothing is left for a person.
      expect(methods(stripe, MONEY)).toEqual([])
      expect(await listed()).toEqual([])
      // Sam is as he was.
      expect(await cardOf(ID.customer)).toEqual(SAMS_OLD_CARD)
    })
  })

  it("Add card: a customer who has never paid saves a first card (the Stripe customer made by the card-save's own press); no membership, so no step and no subscription touched", async () => {
    await onMo(async (stripe) => {
      stripe.cardExpiry = { exp_month: 1, exp_year: 2031 }
      const id = await confirmed(stripe, {}, { as: SAM })
      const card = cardIn(stripe, id)
      const answer = await save(id, { as: SAM })
      expect(answer.body.data).toEqual({ card: { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2031 }, confirming: null })
      const row = await cardOf(ID.customer)
      expect(row).toEqual({ card, last4: '4242', brand: 'visa', month: 1, year: 2031, stripe: expect.stringMatching(/^cus_fake_/) })
      const [saved] = await audited(CARD_SAVED_ACTION)
      expect(saved).toMatchObject({ actor_type: 'customer', actor_id: ID.customer, entity_id: ID.customer })
      expect(saved?.details).toMatchObject({ paymentMethodId: card, replaced: null, subscriptions: [] })
      expect(await stepRows()).toEqual([])
      expect(methods(stripe, /^subscriptions\./)).toEqual([])
      expect(callsOf(stripe, 'customers.update').map((one) => one.params)).toEqual([{ id: row?.stripe, invoice_settings: { default_payment_method: card } }])
      expect(methods(stripe, MONEY)).toEqual([])
      // Mo's card and subscription are as they were.
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
      expect(subscriptionCard(stripe)).toBeNull()
    }, samHasNeverPaid)
  })

  it('two live memberships: one step each, both moved; an ended one is left alone', async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const card = cardIn(stripe, id)
      expect((await save(id)).body.data).toMatchObject({ confirming: null })
      expect(subscriptionCard(stripe)).toBe(card)
      expect(subscriptionCard(stripe, SECOND_SUBSCRIPTION)).toBe(card)
      const rows = await stepRows()
      expect(rows.filter(([, state]) => state === 'left').map(([, , , subscription]) => subscription).sort()).toEqual([MO_SUBSCRIPTION, SECOND_SUBSCRIPTION].sort())
      expect(rows.filter(([, state]) => state === 'done')).toHaveLength(2)
      expect(methods(stripe, /^(subscriptions\.update|customers\.update)/)).toEqual(['subscriptions.update', 'subscriptions.update', 'customers.update'])
      expect(methods(stripe, MONEY)).toEqual([])
    }, secondMembership())

    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      expect((await save(id)).status).toBe(200)
      expect((await stepRows()).map(([, , , subscription]) => subscription)).toEqual([MO_SUBSCRIPTION, MO_SUBSCRIPTION])
      expect(stripe.calls.filter((one) => paramsOf(one)['id'] === SECOND_SUBSCRIPTION)).toEqual([])
      expect(subscriptionCard(stripe, SECOND_SUBSCRIPTION)).toBeNull()
    }, secondMembership('cancelled'))
  })

  it('a membership whose renewal has failed is moved like any other, and no payment is taken here (Q45; paying it is W92i): it stays overdue', async () => {
    await onMo(
      async (stripe) => {
        const id = await confirmed(stripe)
        expect((await save(id)).body.data).toMatchObject({ confirming: null })
        expect(subscriptionCard(stripe)).toBe(cardIn(stripe, id))
        expect(methods(stripe, MONEY)).toEqual([])
        expect(stripe.netPence).toBe(0)
        expect(await statusOf()).toBe('past_due')
      },
      set("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1")
    )
  })

  it("a wallet's card (Apple Pay, Google Pay) is a card: saved the same way", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe, { brand: 'amex', last4: '0005', wallet: 'apple_pay' })
      expect((await save(id)).body.data).toMatchObject({ card: { brand: 'amex', last4: '0005' }, confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, id))
      expect(subscriptionCard(stripe)).toBe(cardIn(stripe, id))
    })
  })

  it('the same press again (the same key) answers what the first did and does nothing more; a second card saved after it wins', async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe, { last4: '1111' })
      const key = crypto.randomUUID()
      const first = await save(id, { key })
      const again = await save(id, { key })
      expect(again.replayed).toBe(true)
      expect(again.body.data).toEqual(first.body.data)
      expect(updates(stripe)).toHaveLength(1)
      expect(await audited(CARD_SAVED_ACTION)).toHaveLength(1)
      expect(await cardStepIds()).toHaveLength(1)

      const newer = await confirmed(stripe, { last4: '2222' })
      expect((await save(newer)).body.data).toMatchObject({ card: { last4: '2222' }, confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, newer))
      expect(subscriptionCard(stripe)).toBe(cardIn(stripe, newer))
      expect((await audited(CARD_SAVED_ACTION)).map((row) => row.details['replaced'])).toEqual(['pm_member', cardIn(stripe, id)])
    })
  })
})

describe('a membership Stripe would not move yet: the card is saved, the page is told so plainly (`confirming`), and the automatic check sends it again', () => {
  it.each([
    ['refused by Stripe', no],
    ['no clear answer from Stripe', noAnswer],
  ])('%s: saved, the step left and listed, moved by reconcile once past the window; still no payment', async (_name, fault) => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const card = cardIn(stripe, id)
      stripe.failNext('subscriptions.update', fault())
      const answer = await save(id)
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(customerCardSaveOutputSchema.parse(answer.body.data)).toEqual({ card: { brand: 'visa', last4: '4242', expMonth: null, expYear: null }, confirming: { message: WORDS.confirming } })
      // The card is saved whatever Stripe said about the membership.
      expect((await cardOf())?.card).toBe(card)
      expect(subscriptionCard(stripe)).toBeNull()
      expect((await stepRows()).map(([, state]) => state)).toEqual(['left'])
      const [line] = await listed()
      expect(line).toMatchObject({ membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, step: 'payment_method', what: 'card', state: 'left', customerId: ID.member })

      // Inside the press's window reconcile leaves it alone; past it, it is read and sent again, and done.
      await reconcileNow(stripe)
      expect(updates(stripe)).toHaveLength(1)
      pastTheWindow()
      await reconcileNow(stripe)
      expect(subscriptionCard(stripe)).toBe(card)
      expect((await stepRows()).map(([, state]) => state)).toEqual(['left', 'done'])
      expect(await listed()).toEqual([])
      expect(methods(stripe, MONEY)).toEqual([])
    })
  })

  it('two memberships, one not moved: the card saved, one moved, the page still told', async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      stripe.failNext('subscriptions.update', no())
      expect((await save(id)).body.data).toMatchObject({ confirming: { message: WORDS.confirming } })
      expect([subscriptionCard(stripe), subscriptionCard(stripe, SECOND_SUBSCRIPTION)].filter((card) => card === cardIn(stripe, id))).toHaveLength(1)
      expect(await listed()).toHaveLength(1)
    }, secondMembership())
  })
})

describe("R1 / FB17: only the customer's own card-save; the customer is the token's, never the body's", () => {
  it("another customer's card-save reads as not there, in the same words as one that doesn't exist; nothing saved, no step, nothing sent to change Stripe", async () => {
    await onMo(async (stripe) => {
      // Sam's own popup: his card-save, confirmed. Mo posts its id.
      const sams = await confirmed(stripe, { last4: '9999' }, { as: SAM })
      const before = await untouched(stripe)
      const sent = stripe.calls.length
      expect(refusal(await save(sams))).toEqual(notFound)
      expect(refusal(await save('seti_nothere0001'))).toEqual(notFound)
      expect(await untouched(stripe)).toEqual(before)
      // W92z2 (N-routes 1): neither is a card-save her own press made, so Stripe is asked for neither (before, one read
      // of each): not the card-save, not the card, not a subscription.
      expect(stripe.calls).toHaveLength(sent)
      // It is still Sam's to save.
      expect((await save(sams, { as: SAM })).body.data).toMatchObject({ card: { last4: '9999' } })
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
    })
  })

  it('a body naming a customer is refused by the route before anything is read, whoever it names and whatever card-save it sends; nothing saved for either', async () => {
    await onMo(async (stripe) => {
      const mos = await confirmed(stripe)
      const sams = await confirmed(stripe, {}, { as: SAM })
      const before = await untouched(stripe)
      const sent = stripe.calls.length
      for (const body of [
        { setupIntentId: mos, customerId: ID.customer },
        { setupIntentId: sams, customerId: ID.customer },
        { setupIntentId: mos, customerId: ID.member },
        { setupIntentId: mos, customer: { id: ID.customer } },
      ]) {
        const named = await call(saveRoute, 'card', body)
        expect([named.status, named.body.error?.code, named.body.error?.details?.reason], JSON.stringify(body)).toEqual([400, 'VALIDATION', 'details_needed'])
      }
      // Nor is a card-save's id that isn't one (never sent on to Stripe).
      for (const setupIntentId of ['', 'pi_123', 'seti_../customers', 42]) {
        const odd = await call(saveRoute, 'card', { setupIntentId })
        expect([odd.status, odd.body.error?.code], String(setupIntentId)).toEqual([400, 'VALIDATION'])
      }
      expect(stripe.calls).toHaveLength(sent)
      expect(await untouched(stripe)).toEqual(before)
    })
  })

  it("the customer's Stripe customer is read again under the save's own lock (K1): one that changed since is refused there, in the website's words, never the desk's", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await untouched(stripe)
      // Between the route's read of the card-save and K1, her row comes to name another Stripe customer.
      const read = stripe.setupIntents.retrieve
      stripe.setupIntents.retrieve = async (cardSave, params, options) => {
        const answer = await read(cardSave, params, options)
        await db.query("UPDATE customers SET stripe_customer_id = 'cus_changed_since' WHERE id = $1", [ID.member])
        return answer
      }
      const answer = await save(id)
      expect(refusal(answer)).toEqual(notFound)
      expect(JSON.stringify(answer.body)).not.toMatch(/tapped|Start again/)
      await db.query('UPDATE customers SET stripe_customer_id = $1 WHERE id = $2', [MO_STRIPE, ID.member])
      expect(await untouched(stripe)).toEqual(before)
    })
  })

  it('a customer with no Stripe customer has no card-save of their own: not found, with nothing read from Stripe and no Stripe customer made by the save', async () => {
    await onMo(async (stripe) => {
      const mos = await confirmed(stripe)
      const sent = stripe.calls.length
      expect(refusal(await save(mos, { as: SAM }))).toEqual(notFound)
      expect(stripe.calls).toHaveLength(sent)
      expect((await cardOf(ID.customer))?.stripe).toBeNull()
    }, samHasNeverPaid)
  })

  it('signed out: refused, nothing read', async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const sent = stripe.calls.length
      const answer = await save(id, { as: null })
      expect([answer.status, answer.body.error?.code]).toEqual([401, 'UNAUTHORISED'])
      expect(stripe.calls).toHaveLength(sent)
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
    })
  })
})

// Brief W92z2 (the W92z audit's N-routes 1). The save asked Stripe for whatever card-save id it was sent, and only then
// refused one that wasn't the customer's. Now POST card/setup puts each card-save it makes on record (one audit row on
// the customer's own record: the customer as the actor, the card-save's id) before it answers the client secret, and
// POST card reads from Stripe only a card-save on that record for the signed-in customer. Any other id is not found, in
// the same words as ever, before Stripe is asked anything.
describe("W92z2 (N-routes 1): only a card-save the customer's own POST card/setup made is ever read from Stripe", () => {
  const records = async () => (await audited(CARD_SETUP_ACTION)).map((row) => [row.actor_type, row.actor_id, row.entity_type, row.entity_id, row.details])
  const auditRows = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log'))[0]?.n
  /** Everything a refused save may not touch: what `untouched` reads, every audit row, and every call to Stripe of any kind. */
  const nothingAtAll = async (stripe: FakeStripe) => ({ ...(await untouched(stripe)), auditRows: await auditRows(), stripeCalls: stripe.calls.length })

  it('the setup press records the card-save it made, as the customer, on their own record; a press Stripe refused records nothing, and the same press again nothing more', async () => {
    await onMo(async (stripe) => {
      expect(await records()).toEqual([])
      stripe.failNext('setupIntents.create', { kind: 'error', error: fakeStripeErrors.invalid('parameter_invalid', 'Stripe said no to this card-save.') })
      expect(refusal(await setup())).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await records()).toEqual([])

      const key = crypto.randomUUID()
      const mos = cardSaveOf(stripe, await setup({ key }))
      expect(await records()).toEqual([['customer', ID.member, 'customer', ID.member, { setupIntentId: mos }]])
      expect((await setup({ key })).replayed).toBe(true)
      const sams = cardSaveOf(stripe, await setup({ as: SAM }))
      expect(await records()).toEqual([
        ['customer', ID.member, 'customer', ID.member, { setupIntentId: mos }],
        ['customer', ID.customer, 'customer', ID.customer, { setupIntentId: sams }],
      ])
      // Recording is all it adds: no card, no step, nothing sent to change Stripe.
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
      expect(methods(stripe, /^(subscriptions\.|customers\.update|setupIntents\.retrieve)/)).toEqual([])
    })
  })

  it("Stripe is never asked about a card-save her own press didn't make: another customer's, a made-up one, one made for her own Stripe customer by the desk's reader or straight in Stripe, and her own id recorded under anything but her own card-save's record; all not found, in the same words, with nothing written", async () => {
    await onMo(async (stripe) => {
      const sams = await confirmed(stripe, { last4: '9999' }, { as: SAM })
      // Made for Mo's own Stripe customer, confirmed, its card kept for later and attached: everything the save checks
      // at Stripe would pass. But no press of hers made it.
      const straight = await stripe.setupIntents.create({ customer: MO_STRIPE, payment_method_types: ['card'], usage: 'off_session', metadata: { supabase_customer_id: ID.member, flow: 'account_card' } })
      stripe.confirmCardSetup(straight.id, { last4: '7777' })
      const tap = await tapped(stripe, MO_STRIPE, 'pm_mos_reader_card')
      // The desk saved its tap for her: a `customer.card_saved` row on her record names that card-save's id.
      expect((await deskSave(tap)).status).toBe(200)
      expect((await audited(CARD_SAVED_ACTION)).map((row) => [row.entity_id, row.details['setupIntentId']])).toEqual([[ID.member, tap]])
      // Rows that each miss the record by one thing only: Sam's own record of his card-save (the customer); her id on a
      // record of another kind of thing; the card-save's id under another key.
      const other = await stripe.setupIntents.create({ customer: MO_STRIPE, payment_method_types: ['card'], usage: 'off_session' })
      stripe.confirmCardSetup(other.id)
      await insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: CARD_SETUP_ACTION, entity_type: 'order', entity_id: ID.member, details: { setupIntentId: other.id } })
      const keyed = await stripe.setupIntents.create({ customer: MO_STRIPE, payment_method_types: ['card'], usage: 'off_session' })
      stripe.confirmCardSetup(keyed.id)
      await insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: CARD_SETUP_ACTION, entity_type: 'customer', entity_id: ID.member, details: { setup_intent_id: keyed.id, replaced: keyed.id } })

      const before = await nothingAtAll(stripe)
      for (const [name, id] of [
        ["Sam's own", sams],
        ['made up', 'seti_nothere0001'],
        ['made straight in Stripe for her Stripe customer', straight.id],
        ["the desk's tap, saved for her", tap],
        ['on a record of another kind of thing', other.id],
        ['under another key of the record', keyed.id],
      ] as const) {
        expect(refusal(await save(id)), name).toEqual(notFound)
        expect(await nothingAtAll(stripe), name).toEqual(before)
      }

      // Her own press's card-save is read (once) and saved; Sam's is still his to save, and Mo's record doesn't make hers his.
      const mos = await confirmed(stripe, { last4: '1234' })
      const reads = callsOf(stripe, 'setupIntents.retrieve').length
      expect((await save(mos)).body.data).toMatchObject({ card: { last4: '1234' }, confirming: null })
      expect(callsOf(stripe, 'setupIntents.retrieve')).toHaveLength(reads + 1)
      const sent = stripe.calls.length
      expect(refusal(await save(mos, { as: SAM }))).toEqual(notFound)
      expect(stripe.calls).toHaveLength(sent)
      expect((await save(sams, { as: SAM })).body.data).toMatchObject({ card: { last4: '9999' } })
    })
  })

  it("the record can't be written: no secret is answered (a definite refusal, in the website's words), so a card-save off the record can never be confirmed by the page; its id is not found; the next press works", async () => {
    await onMo(async (stripe) => {
      const made: string[] = []
      const create = stripe.setupIntents.create
      stripe.setupIntents.create = async (params, options) => {
        const answer = await create(params, options)
        made.push(answer.id)
        return answer
      }
      const refused = await whileFailing(db, { table: 'audit_log', event: 'INSERT', when: `NEW.action = '${CARD_SETUP_ACTION}'` }, () => setup())
      stripe.setupIntents.create = create
      expect(refusal(refused)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(JSON.stringify(refused.body)).not.toMatch(/seti_|_secret|connection lost/)
      // Stripe made it, once (not sent again: the fault was the record's, not Stripe's); nobody was given its secret.
      expect(made).toHaveLength(1)
      const [orphan] = made as [string]
      expect(await records()).toEqual([])
      // Even confirmed (which only its secret could do), it is no card-save of hers to save: not found, Stripe not asked.
      stripe.confirmCardSetup(orphan)
      const before = await nothingAtAll(stripe)
      expect(refusal(await save(orphan))).toEqual(notFound)
      expect(await nothingAtAll(stripe)).toEqual(before)

      // The next press (a new key, as the page takes after a refusal) makes another, records it, and it saves.
      const next = await confirmed(stripe)
      expect(await records()).toEqual([['customer', ID.member, 'customer', ID.member, { setupIntentId: next }]])
      expect((await save(next)).body.data).toMatchObject({ confirming: null })
    })
  })

  it("the record can't be read: a definite refusal (try again) with Stripe not asked and nothing saved; the next press saves", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await nothingAtAll(stripe)
      const real = db.query.bind(db)
      const unread = vi.spyOn(db, 'query').mockImplementation((async (sql: string, params?: readonly SqlParam[]) => {
        if (sql.includes(`a.action = '${CARD_SETUP_ACTION}'`)) throw new DbError('The database could not be reached.', 'connection lost')
        return real(sql, params)
      }) as Db['query'])
      const refused = await save(id)
      unread.mockRestore()
      expect(refusal(refused)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await nothingAtAll(stripe)).toEqual(before)
      expect((await save(id)).body.data).toMatchObject({ confirming: null })
    })
  })
})

describe("a card-save that can't be saved: not confirmed, or a card that can't be charged later; nothing saved", () => {
  it('not succeeded (never confirmed, declined by the bank, cancelled, still waiting on the bank): refused as not confirmed', async () => {
    await onMo(async (stripe) => {
      const before = await untouched(stripe)
      const never = cardSaveOf(stripe, await setup())
      expect(refusal(await save(never))).toEqual(blocked('not_confirmed', WORDS.notConfirmed))
      const declined = cardSaveOf(stripe, await setup())
      stripe.declineCardSetup(declined)
      expect(refusal(await save(declined))).toEqual(blocked('not_confirmed', WORDS.notConfirmed))
      const cancelled = cardSaveOf(stripe, await setup())
      await stripe.setupIntents.cancel(cancelled)
      expect(refusal(await save(cancelled))).toEqual(blocked('not_confirmed', WORDS.notConfirmed))
      expect(await untouched(stripe)).toEqual(before)

      // Still waiting on the bank (3D Secure not finished): it names its card already, and is not confirmed all the
      // same (never "can't be used for later payments", which is what its card alone would read as).
      const waiting = await confirmed(stripe)
      const read = stripe.setupIntents.retrieve
      stripe.setupIntents.retrieve = async (cardSave, params, options) => ({ ...(await read(cardSave, params, options)), status: 'requires_action' as const })
      expect(refusal(await save(waiting))).toEqual(blocked('not_confirmed', WORDS.notConfirmed))
      stripe.setupIntents.retrieve = read
      expect(await untouched(stripe)).toEqual(before)
    })
  })

  it("a card Stripe didn't attach to the customer, one not kept for later use, and a reader's tap (the desk's): refused as not usable for later payments", async () => {
    await onMo(async (stripe) => {
      const before = await untouched(stripe)
      const loose = cardSaveOf(stripe, await setup())
      stripe.confirmCardSetup(loose, { attached: false })
      expect(refusal(await save(loose))).toEqual(blocked('not_reusable', WORDS.notReusable))

      // Her own, succeeded and attached, but made for use while she is there only: Stripe wouldn't charge it for a renewal.
      // (W92z2: her own press never makes one, so it is put on record by hand; off it, it is not found: the test below.)
      const onSession = await stripe.setupIntents.create({ customer: MO_STRIPE, payment_method_types: ['card'], usage: 'on_session' })
      stripe.confirmCardSetup(onSession.id)
      await putOnRecord(onSession.id)
      expect(refusal(await save(onSession.id))).toEqual(blocked('not_reusable', WORDS.notReusable))

      // A tap on the reader is saved by the desk's reading (the card Stripe generates from it), never by this one.
      const tap = await tapped(stripe, MO_STRIPE, 'pm_mos_reader_card')
      await putOnRecord(tap)
      const refused = await save(tap)
      expect(refusal(refused)).toEqual(blocked('not_reusable', WORDS.notReusable))
      // The desk's sentence (with its Stripe ids) never reaches the page.
      expect(JSON.stringify(refused.body)).not.toMatch(/off-session|seti_|pm_/)
      expect(await untouched(stripe)).toEqual(before)
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
    })
  })

  it("Stripe can't be read (no clear answer, or a refusal that isn't `no such card-save`): a definite refusal, nothing saved; the next press saves", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await untouched(stripe)
      stripe.failNext('setupIntents.retrieve', noAnswer())
      const unread = await save(id)
      expect(refusal(unread)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(JSON.stringify(unread.body)).not.toContain('An error occurred with our API')
      stripe.failNext('setupIntents.retrieve', { kind: 'unreachable' })
      expect(refusal(await save(id))).toEqual(blocked('try_again', WORDS.tryAgain))
      stripe.failNext('setupIntents.retrieve', { kind: 'error', error: fakeStripeErrors.permission() })
      expect(refusal(await save(id))).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await untouched(stripe)).toEqual(before)
      expect((await save(id)).body.data).toMatchObject({ confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, id))
    })
  })
})

describe('the desk is as it was (W42): the reader keeps its own reading of a tap', () => {
  it("a reader's tap is still saved at the desk, staff as the actor, her membership moved", async () => {
    await onMo(async (stripe) => {
      const answer = await deskSave(await tapped(stripe, MO_STRIPE, 'pm_mos_reader_card'))
      expect([answer.status, answer.body.data?.['saved_payment_method_id'], answer.body.data?.['membershipsMoved'], answer.body.data?.['membershipsToMove']]).toEqual([200, 'pm_mos_reader_card', 1, 0])
      expect(await cardOf()).toMatchObject({ card: 'pm_mos_reader_card', last4: '1881', brand: 'mastercard' })
      expect((await audited(CARD_SAVED_ACTION))[0]).toMatchObject({ actor_type: 'staff', actor_id: ID.staff, entity_id: ID.member })
      expect(subscriptionCard(stripe)).toBe('pm_mos_reader_card')
    })
  })

  it('a card entered online is still refused at the desk, in its old words: the desk reads only what the reader left', async () => {
    await onMo(async (stripe) => {
      const online = await confirmed(stripe)
      const before = await untouched(stripe)
      const answer = await deskSave(online)
      expect([answer.status, answer.body.error?.code]).toEqual([400, 'VALIDATION'])
      expect(answer.body.error?.message).toContain('This card cannot be saved for future off-session charges')
      expect(await untouched(stripe)).toEqual(before)
      // The desk read it its own way: the attempt, not the card.
      expect(paramsOf(callsOf(stripe, 'setupIntents.retrieve').at(-1))).toEqual({ id: online, expand: ['latest_attempt'] })
    })
  })
})

describe('a save the database rolled back is a definite refusal: nothing saved, and the page lets its key go', () => {
  it("the customer's row can't be written: `try_again`; the next press, a new key, saves", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await untouched(stripe)
      const failed = await whileFailing(db, { table: 'customers', event: 'UPDATE', when: 'NEW.saved_payment_method_id IS DISTINCT FROM OLD.saved_payment_method_id' }, () => save(id))
      expect(refusal(failed)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await untouched(stripe)).toEqual(before)
      expect((await save(id)).body.data).toMatchObject({ confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, id))
    })
  })
})

// Brief W92i (W92h "Noticed" 4). The save's one INTERNAL answer is K1's COMMIT with no answer: nobody can tell whether
// the card was saved. Kept against the press's key (as every answer was), the same press again got that 500 back for
// ever. It isn't kept now (the route's `internalNotStored`): the same press again runs, and K1 saves the same card
// (again, or for the first time) and its steps move the membership. No payment is part of a save, so nothing can be
// taken twice.
describe("W92i: the save's COMMIT with no answer is not kept against the press key: the same press again runs and finds the truth", () => {
  /**
   * `db` for one press, with K1 (the one transaction that writes the customer's saved card) answering its COMMIT with
   * nothing: `saved`, it committed all the same; `lost`, it didn't. Every other transaction, the route's own for the
   * press key included, goes through as it is.
   */
  function k1CommitUnanswered(inner: Db, how: 'saved' | 'lost'): Db {
    let done = false
    const notCommitted = new Error('rolled back by the test')
    const savesTheCard = (sql: string) => /UPDATE customers\s+SET saved_payment_method_id/.test(sql)
    const unanswered = () => new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
    return new Proxy(inner, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
        return async <R>(fn: (tx: Tx) => Promise<R>) => {
          let thisIsK1 = false
          let result: R
          try {
            result = await target.transaction(async (tx) => {
              const answer = await fn(
                new Proxy(tx, {
                  get(t, p, r) {
                    if (p !== 'query') return Reflect.get(t, p, r) as unknown
                    return async (sql: string, params?: readonly SqlParam[]) => {
                      if (!done && savesTheCard(sql)) thisIsK1 = true
                      return t.query(sql, params)
                    }
                  },
                })
              )
              if (thisIsK1 && how === 'lost') throw notCommitted
              return answer
            })
          } catch (err) {
            if (err !== notCommitted) throw err
            done = true
            throw unanswered()
          }
          if (thisIsK1) {
            done = true
            throw unanswered()
          }
          return result
        }
      },
    })
  }
  const saveWith = async (proxy: Db, setupIntentId: string, options: Call): Promise<Answer> => {
    holder.db = proxy
    try {
      return await save(setupIntentId, options)
    } finally {
      holder.db = db
    }
  }
  const asThePageReadsIt = (answer: Answer) => {
    const read = readAccountWrite(answer.status, answer.body, customerCardSaveOutputSchema)
    return { kind: read.kind, letsKeyGo: letsKeyGo(read) }
  }

  it('it had not saved: 500 with no reason (the page keeps its key), nothing saved, no answer kept; the same press again saves the card and moves the membership, and that answer is kept', async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe, { brand: 'mastercard', last4: '5556' })
      const card = cardIn(stripe, id)
      const before = await untouched(stripe)
      const key = crypto.randomUUID()
      const first = await saveWith(k1CommitUnanswered(db, 'lost'), id, { key })
      expect([first.status, first.body.error?.code, first.body.error?.details]).toEqual([500, 'INTERNAL', undefined])
      expect(asThePageReadsIt(first)).toEqual({ kind: 'no_answer', letsKeyGo: false })
      expect(await untouched(stripe)).toEqual(before)
      // Not kept: no row for the key (before W92i its 500 was stored, and given back to every press of that key).
      expect(await keysClaimed()).not.toContain(key)

      // The same press again: it runs (not replayed), and saves.
      const again = await save(id, { key })
      expect([again.status, again.replayed]).toEqual([200, false])
      expect(again.body.data).toMatchObject({ card: { brand: 'mastercard', last4: '5556' }, confirming: null })
      expect((await cardOf())?.card).toBe(card)
      expect(subscriptionCard(stripe)).toBe(card)
      expect(await audited(CARD_SAVED_ACTION)).toHaveLength(1)
      expect(updates(stripe)).toHaveLength(1)
      // Kept now: a third send of the key is that answer, and nothing more is sent.
      const third = await save(id, { key })
      expect([third.replayed, third.body.data]).toEqual([true, again.body.data])
      expect(updates(stripe)).toHaveLength(1)
      expect(methods(stripe, MONEY)).toEqual([])
    })
  })

  it("it had saved (the card is on the customer's row, her membership not moved yet): 500, no answer kept; the same press again saves the same card and moves the membership; no payment by any of it, and nothing is left for a person", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe, { brand: 'mastercard', last4: '5556' })
      const card = cardIn(stripe, id)
      const key = crypto.randomUUID()
      const first = await saveWith(k1CommitUnanswered(db, 'saved'), id, { key })
      expect([first.status, first.body.error?.code, first.body.error?.details]).toEqual([500, 'INTERNAL', undefined])
      expect(asThePageReadsIt(first)).toEqual({ kind: 'no_answer', letsKeyGo: false })
      // It committed, as such a COMMIT may have: the card is saved and its step left, with nothing sent to Stripe yet.
      expect((await cardOf())?.card).toBe(card)
      expect(await cardStepIds()).toHaveLength(1)
      expect(updates(stripe)).toEqual([])
      expect(subscriptionCard(stripe)).not.toBe(card)
      expect(await keysClaimed()).not.toContain(key)

      // The same press again: it runs. The same card saved again (a second record of it), and the membership moved.
      const again = await save(id, { key })
      expect([again.status, again.replayed]).toEqual([200, false])
      // Stripe shows the membership on the card, so the page is told it is done (`confirming` null).
      expect(again.body.data).toMatchObject({ card: { brand: 'mastercard', last4: '5556' }, confirming: null })
      expect((await cardOf())?.card).toBe(card)
      expect(subscriptionCard(stripe)).toBe(card)
      expect((await audited(CARD_SAVED_ACTION)).map((row) => row.details['paymentMethodId'])).toEqual([card, card])
      expect(updates(stripe).map((one) => paramsOf(one))).toEqual([{ id: MO_SUBSCRIPTION, default_payment_method: card }])
      // The first run's step was still inside its window when the second run replaced it, so W42a's S2 keeps the wish
      // listed (a send of the first's might still land; none was ever made here) until the automatic check, past the
      // window, reads Stripe and closes it. Nothing is left for a person, and the membership stays on the card.
      expect(await listed()).toHaveLength(1)
      pastTheWindow()
      await reconcileNow(stripe)
      expect(await listed()).toEqual([])
      expect(subscriptionCard(stripe)).toBe(card)
      expect(updates(stripe)).toHaveLength(1)
      // Kept: a third send of the key is the second's answer.
      const third = await save(id, { key })
      expect([third.replayed, third.body.data]).toEqual([true, again.body.data])
      // A card save takes no payment, whichever way it ran.
      expect(methods(stripe, MONEY)).toEqual([])
    })
  })
})

describe("the switch (L-A2): `customer_cards` and staff's `card_moves`", () => {
  it("off: both presses refused in the website's words before any key is claimed, naming the kinds off; nothing read, nothing saved; on, the same presses go", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await untouched(stripe)
      const sent = stripe.calls.length
      const claimed = await keysClaimed()
      const setupKey = crypto.randomUUID()
      const saveKey = crypto.randomUUID()
      for (const [switchOn, kinds] of [
        ['card_moves', ['customer_cards']],
        ['customer_cards', ['card_moves']],
        ['', ['customer_cards', 'card_moves']],
        ['no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,customer_cancels,membership_changes,payment_date_changes,customer_details,customer_memberships', ['customer_cards', 'card_moves']],
      ] as const) {
        for (const answer of [await setup({ switchOn, key: setupKey }), await save(id, { switchOn, key: saveKey })]) {
          expect(refusal(answer), switchOn).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff })
          expect(answer.body.error?.details?.kinds).toEqual(kinds)
        }
      }
      expect(stripe.calls).toHaveLength(sent)
      expect(await untouched(stripe)).toEqual(before)
      expect(await keysClaimed()).toEqual(claimed)
      expect((await setup({ key: setupKey })).status).toBe(200)
      expect((await save(id, { key: saveKey })).body.data).toMatchObject({ confirming: null })
    })
  })
})

// Brief W92i2 (the batch 3 review's S2). Signed in, a card-save could be asked for without end and a card confirmed
// against each with Stripe's own form (a bank check each time: card testing). Each press is now counted against the
// caller's address in the checkout's limiter (10 a minute, each press its own count), from its gate: after the switch,
// and before the press's key is claimed, so a press refused there stores nothing and its key stays unused.
describe("W92i2 (the batch 3 review's S2): the card presses are counted in the checkout's limiter, each under its own name, from the gate", () => {
  const TOO_MANY = { status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries }

  it("past the limit, each press is refused as too many tries in the website's words before any key is claimed: nothing asked of Stripe, nothing made, nothing saved; under the limit again, the same presses go", async () => {
    await onMo(async (stripe) => {
      const id = await confirmed(stripe)
      const before = await untouched(stripe)
      const sent = stripe.calls.length
      const claimed = await keysClaimed()
      const setupKey = crypto.randomUUID()
      const saveKey = crypto.randomUUID()
      limiter.full.add('card_setup').add('card_save')
      expect(refusal(await setup({ key: setupKey }))).toEqual(TOO_MANY)
      expect(refusal(await save(id, { key: saveKey }))).toEqual(TOO_MANY)
      // Nothing of Stripe's was read or made (no card-save, no Stripe customer), and nothing is saved or stored.
      expect(stripe.calls).toHaveLength(sent)
      expect(await untouched(stripe)).toEqual(before)
      expect(await keysClaimed()).toEqual(claimed)
      // Under the limit again: the keys were never used, so the same presses run, and the card Stripe confirmed is saved.
      limiter.full.clear()
      const made = await setup({ key: setupKey })
      expect([made.status, made.replayed]).toEqual([200, false])
      const saved = await save(id, { key: saveKey })
      expect([saved.status, saved.replayed]).toEqual([200, false])
      expect(saved.body.data).toMatchObject({ confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, id))
    })
  })

  it('each press has its own count: the save past its limit, a card-save can still be asked for and its card confirmed; the setup past its limit, a card already confirmed is still saved', async () => {
    await onMo(async (stripe) => {
      limiter.full.add('card_save')
      const id = await confirmed(stripe)
      expect(refusal(await save(id))).toEqual(TOO_MANY)
      expect(await cardOf()).toEqual(MOS_OLD_CARD)
      limiter.full.clear()
      limiter.full.add('card_setup')
      expect(refusal(await setup())).toEqual(TOO_MANY)
      expect((await save(id)).body.data).toMatchObject({ confirming: null })
      expect((await cardOf())?.card).toBe(cardIn(stripe, id))
    })
  })

  it("what is counted: each new press once, with its own request; never the same press sent again (its key seen: its stored answer, even past the limit), a press the switch refuses, one with no login, or a body the route won't take", async () => {
    await onMo(async (stripe) => {
      const setupKey = crypto.randomUUID()
      const saveKey = crypto.randomUUID()
      const id = cardSaveOf(stripe, await setup({ key: setupKey }))
      stripe.confirmCardSetup(id)
      expect((await save(id, { key: saveKey })).status).toBe(200)
      const counted = [
        ['card_setup', '/api/v1/customer/card/setup'],
        ['card_save', '/api/v1/customer/card'],
      ]
      expect(limiter.counted).toEqual(counted)

      // The same presses again, past the limit: answered what they were, counted no more and never refused for it.
      limiter.full.add('card_setup').add('card_save')
      const again = [await setup({ key: setupKey }), await save(id, { key: saveKey })]
      expect(again.map((answer) => [answer.status, answer.replayed])).toEqual([
        [200, true],
        [200, true],
      ])
      limiter.full.clear()

      // Refused before the limiter is asked: the switch off (either kind), no login, a body the route won't take.
      expect((await setup({ switchOn: 'card_moves' })).status).toBe(501)
      expect((await save(id, { switchOn: 'customer_cards' })).status).toBe(501)
      expect((await setup({ as: null })).status).toBe(401)
      expect((await save(id, { as: null })).status).toBe(401)
      expect((await call(setupRoute, 'card/setup', { customerId: ID.customer })).status).toBe(400)
      expect((await call(saveRoute, 'card', { setupIntentId: 'pi_123' })).status).toBe(400)
      expect(limiter.counted).toEqual(counted)
    })
  })
})

describe('the words (drafts for Wayne)', () => {
  it('are these', () => {
    const { membershipDeclined, ...WORDS_SAID } = WORDS
    expect(membershipDeclined('59.00')).toBe('Your bank declined your membership payment of £59, so it hasn’t been taken. Please try a different card.')
    expect(WORDS_SAID).toEqual({
      switchedOff: 'Sorry, we can’t make this change online right now. Please try again later.',
      tooManyTries: 'Too many tries. Please wait a minute and try again.',
      notFound: 'We couldn’t find that card. Nothing has changed. Please try again.',
      notConfirmed: 'We couldn’t confirm this card with your bank, so it hasn’t been saved. Please try again, or use a different card.',
      notReusable: 'This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.',
      tryAgain: 'We couldn’t save your card just now. Nothing has changed. Please try again.',
      confirming: 'We’re confirming this with our payment provider.',
    })
  })
})
