import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as checkRoute } from '@/app/api/v1/customer/email/check/route'
import { POST as syncRoute } from '@/app/api/v1/customer/email/sync/route'
import { GET as meRoute } from '@/app/api/v1/customer/me/route'
import { POST as createRoute } from '@/app/api/v1/customer/sign-in/create/route'
import { POST as linkRoute } from '@/app/api/v1/customer/sign-in/link/route'
import { EMAIL_INVALID, EMAIL_OFF, EMAIL_SAME, EMAIL_TAKEN, EMAIL_TAKEN_AFTER_CODE, EMAIL_TOO_MANY_TRIES, EMAIL_TRY_AGAIN } from '@/components/account/sample-writes'
import { CUSTOMER_EMAIL_REFUSALS, customerEmailCheckOutputSchema, customerEmailRefusalSchema, customerEmailSyncOutputSchema } from '@/contracts'
import { ACCOUNT_EMAIL_COPY as PAGE_WORDS } from '@/lib/account/words'
import { letsKeyGo, readAccountWrite } from '@/lib/account/writes'
import { DbTimeoutError, type Db } from '@/server/db'
import { emailChangedNoticeKey } from '@/server/rules/email/account-emails'
import { composeEmail, type EmailConfig } from '@/server/rules/email/compose'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import type { OutboxFilter, OutboxRow } from '@/server/rules/email/outbox'
import { reconcile } from '@/server/rules/orders/reconcile'
import { insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { DOWN_045, SQL_045 } from '@/server/rules/testing/migration-045'
import { SQL_046 } from '@/server/rules/testing/migration-046'
import { KINDS_047 } from '@/server/rules/testing/migration-047'
import { KINDS_049 } from '@/server/rules/testing/migration-049'
import { KINDS_050 } from '@/server/rules/testing/migration-050'
import { ID, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { fakeStripeErrors, FakeStripe } from '@/server/stripe/fake'
import { EMAIL_CHANGE_REFUSED_ACTION, syncCustomerEmail } from './email-change'
import { EMAIL_CHANGED_ACTION, MAX_STRIPE_EMAILS_PER_RUN, sendOwedStripeEmails, STRIPE_EMAIL_UPDATED_ACTION, stripeEmailKey } from './email-stripe'
import { CUSTOMER_EMAIL_WORDS as WORDS, EMAIL_REFUSALS } from './email-words'

// Brief W92j (Q-A6 / WQ238; the W92 plan's R10 and L-A16): Change email, through the two customer routes and the
// sign-in routes as the website calls them, on the live schema (its unique rules on the email; migration 045's kind in
// the email outbox's check) with the fake Stripe:
//  - POST email/check: the address is free (no other customer holds it, in any case); never whose it is;
//  - POST email/sync: the sign-in's own address, read with the customer's token (never the body), written to the
//    customer's record under their lock unless another customer holds it; an audit row of the old and the new; one
//    notice owed to the OLD address; then the Stripe customer's email under a key, finished by reconcile when Stripe's
//    answer isn't clear; one press, one change;
//  - L-A16: a sign-in mends a record left behind its login (a half-finished change);
//  - the switch (`customer_email`) and the limiter, before the press key is claimed.
// A login's token is stood in for as "<auth user id>|<the email Supabase now holds for it>", as if checked: how a real
// token is checked (and its email confirmed, and a token from before the change refused) is server/auth/customer.test.ts's.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => {
  const { ApiError } = await import('@/server/http/errors')
  const login = (token: string) => {
    const [authUserId = '', email = '', mark = ''] = token.split('|')
    return { authUserId, email, mark }
  }
  return {
    ...(await importOriginal<typeof import('@/server/auth/customer')>()),
    // A token marked `stale` is one issued before its login's email changed: its signature still checks (the token
    // verifier takes it), and Supabase's own record of the login no longer matches it (the sign-in verifier refuses it).
    defaultSignInVerifier: () => async (token: string) => {
      const { authUserId, email, mark } = login(token)
      if (mark === 'stale') throw new ApiError('UNAUTHORISED', 'Your session has expired. Please sign in again.', { logDetail: 'The token no longer matches its login.' })
      return { authUserId, email }
    },
    defaultTokenVerifier: () => async (token: string) => ({ authUserId: login(token).authUserId }),
  }
})
// The checkout's limiter as the routes ask it (as card.test.ts): each count asked for, in order; `full`: the counts past their limit.
const limiter = vi.hoisted(() => ({ counted: [] as [what: string, path: string][], full: new Set<string>() }))
vi.mock('@/server/http/rate-limit', () => ({
  codeLimiterFor: () => null,
  checkoutAllowed: async (request: Request, what: string) => {
    limiter.counted.push([what, new URL(request.url).pathname])
    return !limiter.full.has(what)
  },
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
/** The route's send, recorded and never made: the keys it was given. */
const sends = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: Db, filter: OutboxFilter) => {
    sends.asked.push('keys' in filter ? [...filter.keys] : [`not a list of keys: ${JSON.stringify(filter)}`])
    return null
  },
}))

/** ORDER_SWITCH with Change email on. */
const ON = 'customer_email'
const CHECK = '/api/v1/customer/email/check'
const SYNC = '/api/v1/customer/email/sync'

let database: TestDatabase
let db: Db
let stripe: FakeStripe
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  stripe = new FakeStripe()
  await seed(db, stripe)
  replayStripe.current = stripe
}, 120_000)
afterAll(() => {
  replayStripe.current = null
  return database.stop()
})
beforeEach(() => {
  limiter.counted.length = 0
  limiter.full.clear()
  sends.asked.length = 0
  holder.db = db
})

type ErrorBody = { code: string; message: string; field?: string; details?: { reason?: string; message?: string; kinds?: string[] } }
type Answer = { status: number; replayed: boolean; body: { ok: boolean; data?: Record<string, unknown>; error?: ErrorBody } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type Call = { key?: string | null; switchOn?: string }

async function call(route: unknown, method: 'GET' | 'POST', ending: string, token: string | null, body: unknown, { key = null, switchOn = ON }: Call = {}): Promise<Answer> {
  return withSwitch(switchOn, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/${ending}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({}) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}
const check = (token: string | null, email: unknown, options: Call = {}) => call(checkRoute, 'POST', 'email/check', token, { email }, options)
/** One press of the popup's last step: a new press key unless one is given. */
const sync = (token: string | null, options: Call & { body?: unknown } = {}) => call(syncRoute, 'POST', 'email/sync', token, options.body ?? {}, { key: crypto.randomUUID(), ...options })
const link = (token: string, options: Call = {}) => call(linkRoute, 'POST', 'sign-in/link', token, {}, options)
const create = (token: string, body: unknown, options: Call = {}) => call(createRoute, 'POST', 'sign-in/create', token, body, options)
const me = (token: string) => call(meRoute, 'GET', 'me', token, undefined)

/** A refusal as the website gets it: the words are the message itself, the details are the contract's, and the page reads it as a definite refusal. */
function refusal(answer: Answer): { status: number; code: string | undefined; reason: unknown; words: unknown } {
  expect(answer.body.error?.message, JSON.stringify(answer.body)).toBe(answer.body.error?.details?.message)
  expect(customerEmailRefusalSchema.safeParse(answer.body.error?.details).success, JSON.stringify(answer.body.error)).toBe(true)
  const read = readAccountWrite(answer.status, answer.body, customerEmailSyncOutputSchema)
  expect([read.kind, letsKeyGo(read)]).toEqual(['refused', true])
  return { status: answer.status, code: answer.body.error?.code, reason: answer.body.error?.details?.reason, words: answer.body.error?.details?.message }
}

let n = 0
interface SignedIn {
  id: string
  login: string
  /** The login's token while Supabase holds `email` for it. */
  as: (email: string) => string
  stripeCustomer: string | null
}
/** A customer with a login (a row in the stand-in auth.users), and a Stripe customer unless `stripeCustomer` is false. */
async function signedIn(email: string, row: Record<string, unknown> = {}, options: { stripeCustomer?: boolean } = {}): Promise<SignedIn> {
  n += 1
  const login = `45000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
  const stripeCustomer = options.stripeCustomer === false ? null : `cus_w92j_${n}`
  if (stripeCustomer) stripe.addCustomer(stripeCustomer, { email })
  const id = await insert(db, 'customers', { first_name: 'Bob', last_name: 'Change', email, auth_user_id: login, stripe_customer_id: stripeCustomer, ...row })
  return { id, login, as: (address) => `${login}|${address}`, stripeCustomer }
}
/** A customer with no login (staff made them, or a guest checkout). */
const otherCustomer = (email: string) => insert(db, 'customers', { first_name: 'Olive', last_name: 'Other', email })

const emailOf = async (customerId: string) => (await db.query<{ email: string }>('SELECT email FROM customers WHERE id = $1', [customerId]))[0]?.email
type AuditRow = { action: string; actor_type: string; actor_id: string | null; details: Record<string, unknown> }
const auditOf = (customerId: string) =>
  db.query<AuditRow>('SELECT action, actor_type, actor_id, details FROM audit_log WHERE entity_type = $1 AND entity_id = $2 ORDER BY at, ctid', ['customer', customerId])
const actionsOf = async (customerId: string) => (await auditOf(customerId)).map((row) => row.action)
type Notice = { key: string; kind: string; recipient: string | null; subject_id: string | null; order_id: string | null; details: Record<string, unknown>; due: boolean; sent: boolean }
const noticesOf = (customerId: string) =>
  db.query<Notice>(
    `SELECT key, kind, recipient, subject_id::text AS subject_id, order_id::text AS order_id, details, next_attempt_at <= now() AS due, sent_at IS NOT NULL AS sent
       FROM email_outbox WHERE kind = 'email_changed_notice' AND subject_id = $1::uuid ORDER BY created_at, key`,
    [customerId]
  )
const stripeUpdates = (stripeCustomer: string | null) =>
  stripe.calls.filter((one) => one.method === 'customers.update' && (one.params as { id?: string }).id === stripeCustomer).map((one) => ({ email: (one.params as { email?: string }).email, key: one.idempotencyKey }))
const keysClaimed = async () => (await db.query<{ key: string }>('SELECT key FROM api_idempotency ORDER BY key')).map((row) => row.key)
const reconcileNow = () => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
const noAnswer = () => ({ kind: 'error' as const, error: fakeStripeErrors.server() })
/** The change's own row: its id, and what it says. */
async function changeOf(customerId: string): Promise<Record<string, unknown>> {
  const rows = (await auditOf(customerId)).filter((row) => row.action === EMAIL_CHANGED_ACTION)
  expect(rows).toHaveLength(1)
  return rows[0]?.details ?? {}
}

describe('the words (W92j; drafts for Wayne)', () => {
  it("the contract's reasons are the rule's, and every sentence is plain, curly-quoted and names nothing of ours", () => {
    expect([...CUSTOMER_EMAIL_REFUSALS]).toEqual([...EMAIL_REFUSALS])
    expect(WORDS.taken).toBe('That email address is already in use. Please use a different one.')
    expect(WORDS.takenAfterCode).toBe('We couldn’t finish changing your email, because that address is already used by another account. Please get in touch and we’ll help.')
    expect(WORDS.same).toBe('That’s the email address you already use.')
    expect(WORDS.invalid).toBe('Enter a valid email address.')
    for (const words of Object.values(WORDS)) {
      expect(words).toMatch(/^[A-Z].*\.$/)
      expect(words).not.toMatch(/'|Stripe|staff|Supabase|token|customer/i)
    }
  })

  // The page words two refusals for itself, where the sign-in's own service (not the Worker) turns the address down:
  // another sign-in has it, or it can't be an address. A customer reads one sentence for one thing, whoever said it.
  it("the page's own words for an address in use, or one that can't be an address, are the Worker's; and the stories' samples say what the Worker says, for the reasons it gives", () => {
    expect(PAGE_WORDS.taken).toBe(WORDS.taken)
    expect(PAGE_WORDS.invalid).toBe(WORDS.invalid)
    const samples = [EMAIL_TAKEN, EMAIL_SAME, EMAIL_INVALID, EMAIL_TAKEN_AFTER_CODE, EMAIL_TRY_AGAIN, EMAIL_TOO_MANY_TRIES, EMAIL_OFF]
    expect(samples.map((sample) => sample.message)).toEqual([WORDS.taken, WORDS.same, WORDS.invalid, WORDS.takenAfterCode, WORDS.tryAgain, WORDS.tooManyTries, WORDS.switchedOff])
    for (const sample of samples) expect(EMAIL_REFUSALS).toContain(sample.reason)
  })
})

describe('the check before a code is sent (POST /api/v1/customer/email/check)', () => {
  it('an address no customer holds: answered as the record would hold it (trimmed, in small letters), counted, and nothing is written', async () => {
    const bob = await signedIn('bob.check@example.com')
    const before = { audit: await actionsOf(bob.id), keys: await keysClaimed() }
    const answer = await check(bob.as('bob.check@example.com'), '  Bob.New@Example.COM ')
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    expect(answer.body.data).toEqual({ email: 'bob.new@example.com' })
    expect(customerEmailCheckOutputSchema.safeParse(answer.body.data).success).toBe(true)
    expect(limiter.counted).toEqual([['email_check', CHECK]])
    expect({ audit: await actionsOf(bob.id), keys: await keysClaimed() }).toEqual(before)
    expect([await emailOf(bob.id), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer)]).toEqual(['bob.check@example.com', [], []])
  })

  it('an address another customer holds, in any case, with or without a login: refused as taken, and the answer never says whose it is', async () => {
    const bob = await signedIn('bob.taken@example.com')
    const olive = await otherCustomer('Olive.Taken@Example.COM')
    const pat = await signedIn('pat.taken@example.com', { first_name: 'Patricia' })
    for (const typed of ['olive.taken@example.com', ' OLIVE.TAKEN@EXAMPLE.COM', 'Pat.Taken@example.com']) {
      const answer = await check(bob.as('bob.taken@example.com'), typed)
      expect(refusal(answer), typed).toEqual({ status: 409, code: 'CONFLICT', reason: 'email_taken', words: WORDS.taken })
      expect(answer.body.error?.field).toBe('email')
      const said = JSON.stringify(answer.body)
      for (const theirs of [olive, pat.id, pat.login, 'Olive', 'Other', 'Patricia']) expect(said).not.toContain(theirs)
    }
    expect(await emailOf(bob.id)).toBe('bob.taken@example.com')
  })

  it("their own address already (in any case), and what can't be an address (no @, an invisible character, too long): refused under the field, in the checkout's words", async () => {
    const bob = await signedIn('Bob.Own@Example.com')
    expect(refusal(await check(bob.as('bob.own@example.com'), ' bob.own@example.COM '))).toEqual({ status: 400, code: 'VALIDATION', reason: 'same_email', words: WORDS.same })
    for (const typed of ['', '   ', 'bob.new', 'bob@new', 'bob new@example.com', 'bob.new​@example.com', '﻿bob.new@example.com', `${'b'.repeat(250)}@example.com`]) {
      const answer = await check(bob.as('bob.own@example.com'), typed)
      expect(refusal(answer), JSON.stringify(typed)).toEqual({ status: 400, code: 'VALIDATION', reason: 'email_invalid', words: WORDS.invalid })
      expect(answer.body.error?.field).toBe('email')
    }
    // Not text, or a body that names anything else: the route's own refusal, with nothing read.
    expect((await check(bob.as('bob.own@example.com'), 42)).status).toBe(400)
    expect((await call(checkRoute, 'POST', 'email/check', bob.as('bob.own@example.com'), { email: 'x@example.com', customerId: bob.id })).status).toBe(400)
  })

  it('the switch off refuses before the press is counted; past the limit it is refused; with no sign-in it is not answered', async () => {
    const bob = await signedIn('bob.gate@example.com')
    for (const switchOn of ['', 'customer_details,customer_cards,customer_payments,customer_memberships']) {
      expect(refusal(await check(bob.as('bob.gate@example.com'), 'new.gate@example.com', { switchOn }))).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff })
    }
    expect((await check(bob.as('bob.gate@example.com'), 'new.gate@example.com', { switchOn: '' })).body.error?.details?.kinds).toEqual(['customer_email'])
    expect(limiter.counted).toEqual([])
    limiter.full.add('email_check')
    expect(refusal(await check(bob.as('bob.gate@example.com'), 'new.gate@example.com'))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries })
    expect(limiter.counted).toEqual([['email_check', CHECK]])
    expect((await check(null, 'new.gate@example.com')).status).toBe(401)
  })
})

describe("the record given the sign-in's address (POST /api/v1/customer/email/sync)", () => {
  it("the change: the record takes the sign-in's own address; an audit row of the old and the new; one notice owed to the OLD address; the Stripe customer's email under a key; the notice sent now", async () => {
    const bob = await signedIn('bob.old@example.com')
    const key = crypto.randomUUID()
    const answer = await sync(bob.as('bob.new@example.com'), { key })
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    expect(answer.body.data).toEqual({ email: 'bob.new@example.com', changed: true })
    expect(customerEmailSyncOutputSchema.safeParse(answer.body.data).success).toBe(true)
    expect(await emailOf(bob.id)).toBe('bob.new@example.com')
    expect((await me(bob.as('bob.new@example.com'))).body.data).toMatchObject({ email: 'bob.new@example.com' })

    const change = await changeOf(bob.id)
    const changeId = String(change['changeId'])
    expect(change).toEqual({ channel: 'customer', how: 'account', from: 'bob.old@example.com', to: 'bob.new@example.com', changeId, stripeCustomerId: bob.stripeCustomer, notice: 'queued' })
    expect(changeId).toMatch(/^[0-9a-f-]{36}$/)
    expect((await auditOf(bob.id)).map((row) => [row.action, row.actor_type, row.actor_id])).toEqual([
      [EMAIL_CHANGED_ACTION, 'customer', bob.id],
      [STRIPE_EMAIL_UPDATED_ACTION, 'customer', bob.id],
    ])
    // The notice: one row, to the address the record held before, about this customer, naming the new address.
    const noticeKey = emailChangedNoticeKey(bob.id, changeId)
    expect(await noticesOf(bob.id)).toEqual([
      { key: noticeKey, kind: 'email_changed_notice', recipient: 'bob.old@example.com', subject_id: bob.id, order_id: null, details: { emailChange: { to: 'bob.new@example.com' } }, due: true, sent: false },
    ])
    expect(sends.asked).toEqual([[noticeKey]])
    // Stripe: one update of this customer's own Stripe customer, under a key made from the customer and the change.
    const updates = stripeUpdates(bob.stripeCustomer)
    expect(updates).toEqual([{ email: 'bob.new@example.com', key: expect.stringContaining(changeId) }])
    expect(updates[0]?.key).toContain(bob.id)
    expect((await auditOf(bob.id))[1]?.details).toEqual({ changeId, stripeCustomerId: bob.stripeCustomer, outcome: 'updated' })
    expect(limiter.counted).toEqual([['email_sync', SYNC]])
  })

  it("the address is the sign-in's, never the body's: a body naming an address or a customer is refused, with nothing written, and the record then takes only what the token's login holds", async () => {
    const bob = await signedIn('bob.body@example.com')
    const victim = await signedIn('victim.body@example.com')
    for (const body of [{ email: 'evil.body@example.com' }, { customerId: victim.id }, { email: 'evil.body@example.com', customerId: victim.id }]) {
      const answer = await sync(bob.as('bob.body.new@example.com'), { body })
      expect(answer.status, JSON.stringify(body)).toBe(400)
      expect(answer.body.error?.code).toBe('VALIDATION')
    }
    expect([await emailOf(bob.id), await emailOf(victim.id)]).toEqual(['bob.body@example.com', 'victim.body@example.com'])
    expect([await actionsOf(bob.id), await actionsOf(victim.id), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer)]).toEqual([[], [], [], []])
    // The press itself: the login's address, and no other record is touched.
    expect((await sync(bob.as('bob.body.new@example.com'))).body.data).toEqual({ email: 'bob.body.new@example.com', changed: true })
    expect([await emailOf(bob.id), await emailOf(victim.id), await actionsOf(victim.id)]).toEqual(['bob.body.new@example.com', 'victim.body@example.com', []])
    expect(JSON.stringify(await auditOf(bob.id))).not.toContain('evil.body')
  })

  it('another customer holds the address (in any case, with or without a login): refused under the lock in the words that ask them to get in touch; nothing changed, no notice, nothing sent to Stripe; one row for staff, not one a press', async () => {
    const bob = await signedIn('bob.clash@example.com')
    const olive = await otherCustomer('Olive.Clash@Example.COM')
    const first = await sync(bob.as('olive.clash@example.com'))
    expect(refusal(first)).toEqual({ status: 409, code: 'CONFLICT', reason: 'email_taken', words: WORDS.takenAfterCode })
    expect(JSON.stringify(first.body)).not.toContain(olive)
    expect(refusal(await sync(bob.as('olive.clash@example.com')))).toMatchObject({ reason: 'email_taken' })
    expect([await emailOf(bob.id), await emailOf(olive)]).toEqual(['bob.clash@example.com', 'Olive.Clash@Example.COM'])
    expect([await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer), sends.asked]).toEqual([[], [], []])
    expect(await auditOf(bob.id)).toEqual([
      { action: EMAIL_CHANGE_REFUSED_ACTION, actor_type: 'customer', actor_id: bob.id, details: { channel: 'customer', how: 'account', reason: 'email_taken', from: 'bob.clash@example.com', to: 'olive.clash@example.com', heldBy: olive } },
    ])
    expect(await actionsOf(olive)).toEqual([])
    // A customer WITH a login holding it is the same refusal.
    const pat = await signedIn('pat.clash@example.com')
    expect(refusal(await sync(bob.as('PAT.clash@example.com')))).toMatchObject({ status: 409, reason: 'email_taken' })
    expect([await emailOf(bob.id), await emailOf(pat.id)]).toEqual(['bob.clash@example.com', 'pat.clash@example.com'])
  })

  it('one press, one change: the same press sent again is answered from its stored answer; a new press after it finds nothing to change (no second row, notice or Stripe call)', async () => {
    const bob = await signedIn('bob.twice@example.com')
    const key = crypto.randomUUID()
    const first = await sync(bob.as('bob.twice.new@example.com'), { key })
    const again = await sync(bob.as('bob.twice.new@example.com'), { key })
    expect([first.replayed, again.replayed, again.status, again.body.data]).toEqual([false, true, 200, { email: 'bob.twice.new@example.com', changed: true }])
    const later = await sync(bob.as('bob.twice.new@example.com'))
    expect([later.replayed, later.body.data]).toEqual([false, { email: 'bob.twice.new@example.com', changed: false }])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    expect((await noticesOf(bob.id)).map((row) => row.recipient)).toEqual(['bob.twice@example.com'])
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(1)
  })

  it("a record that holds the sign-in's address already, in any case (an imported customer's capitals): left as it is, with nothing written, owed or sent", async () => {
    const bob = await signedIn('Bob.Same@Example.COM')
    expect((await sync(bob.as('bob.same@example.com'))).body.data).toEqual({ email: 'Bob.Same@Example.COM', changed: false })
    expect([await emailOf(bob.id), await actionsOf(bob.id), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer), sends.asked]).toEqual(['Bob.Same@Example.COM', [], [], [], []])
  })

  it('a customer with no Stripe customer: the record changes, nothing is sent to Stripe, and nothing is owed to it', async () => {
    const bob = await signedIn('bob.nostripe@example.com', {}, { stripeCustomer: false })
    const calls = stripe.calls.length
    expect((await sync(bob.as('bob.nostripe.new@example.com'))).body.data).toEqual({ email: 'bob.nostripe.new@example.com', changed: true })
    expect(await changeOf(bob.id)).toMatchObject({ stripeCustomerId: null, notice: 'queued' })
    await reconcileNow()
    expect(stripe.calls.slice(calls).filter((one) => one.method === 'customers.update')).toEqual([])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION])
  })

  it("Stripe gives no clear answer (a 500, which Stripe keeps against the key and answers every repeat of that key with): the press still answers changed; the update is left for reconcile, which sends the same address as a request of its own (the change's key and the run's id) and records it, once", async () => {
    const bob = await signedIn('bob.unclear@example.com')
    stripe.failNext('customers.update', noAnswer())
    expect((await sync(bob.as('bob.unclear.new@example.com'))).body.data).toEqual({ email: 'bob.unclear.new@example.com', changed: true })
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION])
    const changeId = String((await changeOf(bob.id))['changeId'])
    const [pressed] = stripeUpdates(bob.stripeCustomer)
    expect(pressed).toEqual({ email: 'bob.unclear.new@example.com', key: stripeEmailKey(bob.id, changeId) })
    await reconcileNow()
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    const sent = stripeUpdates(bob.stripeCustomer)
    expect(sent).toHaveLength(2)
    expect(sent[1]?.email).toBe('bob.unclear.new@example.com')
    expect(sent[1]?.key?.startsWith(`${stripeEmailKey(bob.id, changeId)}:`)).toBe(true)
    expect((await auditOf(bob.id))[1]).toMatchObject({ actor_type: 'system', actor_id: null, details: { changeId, outcome: 'updated', stripeCustomerId: bob.stripeCustomer } })
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(2)
  })

  it("Stripe did it and the answer was lost: reconcile gives Stripe the same address again (which changes nothing there), and it is recorded once", async () => {
    const bob = await signedIn('bob.lost@example.com')
    stripe.failNext('customers.update', { kind: 'lost_response' })
    expect((await sync(bob.as('bob.lost.new@example.com'))).body.data).toMatchObject({ changed: true })
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION])
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer).map((one) => one.email)).toEqual(['bob.lost.new@example.com', 'bob.lost.new@example.com'])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(2)
  })

  it('Stripe is not reached at all (nothing got there): left, and reconcile sends it', async () => {
    const bob = await signedIn('bob.unreached@example.com')
    stripe.failNext('customers.update', { kind: 'unreachable' })
    expect((await sync(bob.as('bob.unreached.new@example.com'))).body.data).toMatchObject({ changed: true })
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION])
    await reconcileNow()
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    expect(stripeUpdates(bob.stripeCustomer).map((one) => one.email)).toEqual(['bob.unreached.new@example.com', 'bob.unreached.new@example.com'])
  })

  it('Stripe refuses it for good (no such customer): recorded as refused with its reason, and never sent again', async () => {
    const bob = await signedIn('bob.gone@example.com')
    stripe.failNext('customers.update', { kind: 'error', error: fakeStripeErrors.missing(`customer: '${bob.stripeCustomer}'`) })
    expect((await sync(bob.as('bob.gone.new@example.com'))).body.data).toMatchObject({ changed: true })
    const rows = await auditOf(bob.id)
    expect(rows.map((row) => row.action)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    expect(rows[1]?.details).toMatchObject({ outcome: 'refused', stripeCustomerId: bob.stripeCustomer })
    expect(String(rows[1]?.details['detail'])).toMatch(/No such customer/)
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(1)
  })

  it("an older change's update still owed is never sent once the record has moved on: Stripe is only ever given the address the record holds", async () => {
    const bob = await signedIn('bob.moved@example.com')
    stripe.failNext('customers.update', noAnswer())
    await sync(bob.as('bob.moved.first@example.com'))
    expect((await sync(bob.as('bob.moved.second@example.com'))).body.data).toEqual({ email: 'bob.moved.second@example.com', changed: true })
    await reconcileNow()
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer).map((one) => one.email)).toEqual(['bob.moved.first@example.com', 'bob.moved.second@example.com'])
    // Each change told the address it left.
    expect((await noticesOf(bob.id)).map((row) => [row.recipient, (row.details['emailChange'] as { to: string }).to])).toEqual([
      ['bob.moved@example.com', 'bob.moved.first@example.com'],
      ['bob.moved.first@example.com', 'bob.moved.second@example.com'],
    ])
  })

  it('reconcile sends at most a few a run, oldest first, and a Stripe that fails every one leaves them all owed (never a throw)', async () => {
    const owed: SignedIn[] = []
    for (let i = 0; i < MAX_STRIPE_EMAILS_PER_RUN + 1; i += 1) {
      const one = await signedIn(`bulk.${i}@example.com`)
      stripe.failNext('customers.update', noAnswer())
      await sync(one.as(`bulk.${i}.new@example.com`))
      owed.push(one)
    }
    const options = { actor: { type: 'system' as const, id: null }, requestId: 'w92j-bulk', limit: MAX_STRIPE_EMAILS_PER_RUN }
    for (let i = 0; i < MAX_STRIPE_EMAILS_PER_RUN; i += 1) stripe.failNext('customers.update', { kind: 'unreachable' })
    expect((await sendOwedStripeEmails(db, stripe, options)).map((one) => one.outcome)).toEqual(Array.from({ length: MAX_STRIPE_EMAILS_PER_RUN }, () => 'left'))
    const first = await sendOwedStripeEmails(db, stripe, options)
    expect(first.map((one) => [one.customerId, one.outcome])).toEqual(owed.slice(0, MAX_STRIPE_EMAILS_PER_RUN).map((one) => [one.id, 'updated']))
    expect((await sendOwedStripeEmails(db, stripe, options)).map((one) => [one.customerId, one.outcome])).toEqual([[owed.at(-1)?.id, 'updated']])
    expect(await sendOwedStripeEmails(db, stripe, options)).toEqual([])
  })

  it("a press finishes only its own customer's; a run asked for by staff (Resolve now) sends none, the scheduled run does; and a change more than 30 days old is no longer sent", async () => {
    const [bob, pat, old] = [await signedIn('bob.own@example.net'), await signedIn('pat.own@example.net'), await signedIn('old.own@example.net')]
    for (const [who, to] of [[bob, 'bob.own.new@example.net'], [pat, 'pat.own.new@example.net'], [old, 'old.own.new@example.net']] as const) {
      stripe.failNext('customers.update', noAnswer())
      await sync(who.as(to))
    }
    // Old's change, 31 days ago (the audit log is the record; only the owner may move a row's time).
    await database.pg.exec(`RESET ROLE; UPDATE public.audit_log SET at = now() - interval '31 days' WHERE action = '${EMAIL_CHANGED_ACTION}' AND entity_id = '${old.id}'; SET ROLE paddock_worker;`)
    const sentTo = () => [bob, pat, old].map((who) => stripeUpdates(who.stripeCustomer).length)
    expect(sentTo()).toEqual([1, 1, 1])

    // Bob's next press (nothing to change): his own update is sent, as a request of its own; Pat's is not his to send.
    expect((await sync(bob.as('bob.own.new@example.net'))).body.data).toEqual({ email: 'bob.own.new@example.net', changed: false })
    expect(sentTo()).toEqual([2, 1, 1])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])

    await reconcile(db, stripe, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
    expect(sentTo()).toEqual([2, 1, 1])
    await reconcileNow()
    expect(sentTo()).toEqual([2, 2, 1])
    expect([await actionsOf(pat.id), await actionsOf(old.id)]).toEqual([[EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION], [EMAIL_CHANGED_ACTION]])
  })

  it('a record with no address to tell (blank): the change is made and audited, and no notice is owed', async () => {
    const bob = await signedIn('bob.blank@example.com')
    await db.query("UPDATE customers SET email = '  ' WHERE id = $1", [bob.id])
    expect((await sync(bob.as('bob.blank.new@example.com'))).body.data).toEqual({ email: 'bob.blank.new@example.com', changed: true })
    expect(await changeOf(bob.id)).toMatchObject({ from: '  ', to: 'bob.blank.new@example.com', notice: 'no_old_address' })
    expect([await noticesOf(bob.id), sends.asked]).toEqual([[], []])
  })

  it("without migration 045 (the outbox's check doesn't name the kind yet): the change is still made and audited, with no notice written and nothing refused", async () => {
    const bob = await signedIn('bob.no045@example.com')
    // 045's own Down refuses while a notice is in the outbox (the tests above left theirs): those rows go first, here only.
    await database.pg.exec(`RESET ROLE; BEGIN; DELETE FROM public.email_outbox WHERE kind = 'email_changed_notice'; ${DOWN_045} COMMIT; SET ROLE paddock_worker;`)
    try {
      expect((await sync(bob.as('bob.no045.new@example.com'))).body.data).toEqual({ email: 'bob.no045.new@example.com', changed: true })
      expect(await changeOf(bob.id)).toMatchObject({ from: 'bob.no045@example.com', to: 'bob.no045.new@example.com', notice: 'kind_not_live' })
      expect([await emailOf(bob.id), await noticesOf(bob.id), sends.asked]).toEqual(['bob.no045.new@example.com', [], []])
      expect(stripeUpdates(bob.stripeCustomer).map((one) => one.email)).toEqual(['bob.no045.new@example.com'])
    } finally {
      // W92lmn: and 046 after it, which adds three kinds to 045's check, as the saved schema has it; W92o: and 047's three;
      // W92p: 049's four; W92z2: 050's two.
      await database.pg.exec(`RESET ROLE; BEGIN; ${SQL_045} ${SQL_046} ${KINDS_047} ${KINDS_049} ${KINDS_050} COMMIT; SET ROLE paddock_worker;`)
    }
    // With 045 back, the next change owes its notice again.
    expect((await sync(bob.as('bob.no045.newer@example.com'))).body.data).toMatchObject({ changed: true })
    expect((await noticesOf(bob.id)).map((row) => row.recipient)).toEqual(['bob.no045.new@example.com'])
  })

  it('the switch off refuses before the key is claimed and before the press is counted, with nothing read or written; the same press works once it is on', async () => {
    const bob = await signedIn('bob.off@example.com')
    const key = crypto.randomUUID()
    const before = await keysClaimed()
    for (const switchOn of ['', 'customer_details,customer_cards,customer_payments,customer_memberships,card_moves,membership_changes']) {
      const answer = await sync(bob.as('bob.off.new@example.com'), { key, switchOn })
      expect(refusal(answer)).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff })
      expect(answer.body.error?.details?.kinds).toEqual(['customer_email'])
    }
    expect([await emailOf(bob.id), await actionsOf(bob.id), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer), limiter.counted, await keysClaimed()]).toEqual(['bob.off@example.com', [], [], [], [], before])
    const on = await sync(bob.as('bob.off.new@example.com'), { key })
    expect([on.replayed, on.body.data]).toEqual([false, { email: 'bob.off.new@example.com', changed: true }])
  })

  it('past the limit the press is refused before its key is claimed, with nothing written; the same press works within it', async () => {
    const bob = await signedIn('bob.limit@example.com')
    const key = crypto.randomUUID()
    const before = await keysClaimed()
    limiter.full.add('email_sync')
    expect(refusal(await sync(bob.as('bob.limit.new@example.com'), { key }))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries })
    expect([await emailOf(bob.id), await actionsOf(bob.id), await keysClaimed(), limiter.counted]).toEqual(['bob.limit@example.com', [], before, [['email_sync', SYNC]]])
    limiter.full.clear()
    expect((await sync(bob.as('bob.limit.new@example.com'), { key })).body.data).toEqual({ email: 'bob.limit.new@example.com', changed: true })
  })

  it("a database failure that rolled the change back is a definite refusal in the customer's words (try again), nothing changed, so the page's next press has a new key", async () => {
    const bob = await signedIn('bob.rolled@example.com')
    const failing = Object.create(db) as Db
    failing.transaction = async () => {
      throw new DbTimeoutError('The statement was cancelled: it ran past its time limit.')
    }
    holder.db = failing
    const answer = await sync(bob.as('bob.rolled.new@example.com'))
    holder.db = db
    expect(refusal(answer)).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
    expect([await emailOf(bob.id), await actionsOf(bob.id), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer)]).toEqual(['bob.rolled@example.com', [], [], []])
  })

  it('with no sign-in it is not answered, and a press with no key is refused', async () => {
    const bob = await signedIn('bob.nokey@example.com')
    expect((await sync(null)).status).toBe(401)
    expect((await sync(bob.as('bob.nokey.new@example.com'), { key: null })).status).toBe(400)
    expect(await emailOf(bob.id)).toBe('bob.nokey@example.com')
  })

  it("a token from before the change (Supabase's record of the login no longer matches it) is turned away before the key is claimed, with nothing written, so the same press sent with the new token still runs", async () => {
    const bob = await signedIn('bob.stale@example.com')
    const key = crypto.randomUUID()
    const before = await keysClaimed()
    const stale = await sync(`${bob.as('bob.stale@example.com')}|stale`, { key })
    expect(stale.status, JSON.stringify(stale.body)).toBe(401)
    expect([await emailOf(bob.id), await actionsOf(bob.id), await keysClaimed()]).toEqual(['bob.stale@example.com', [], before])
    const fresh = await sync(bob.as('bob.stale.new@example.com'), { key })
    expect([fresh.replayed, fresh.body.data]).toEqual([false, { email: 'bob.stale.new@example.com', changed: true }])
  })

  it("the rule itself writes only the record of the login it was given: a record linked to another login (or to none) is left, refused, with nothing written", async () => {
    const bob = await signedIn('bob.rule@example.com')
    const pat = await signedIn('pat.rule@example.com')
    const olive = await otherCustomer('olive.rule@example.com')
    const press = (customerId: string) =>
      syncCustomerEmail(db, { customerId, login: { authUserId: bob.login, email: 'bob.rule.new@example.com' }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe })
    for (const notBobs of [pat.id, olive]) {
      await expect(press(notBobs)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_LINKED' })
    }
    expect([await emailOf(pat.id), await emailOf(olive), await actionsOf(pat.id), await actionsOf(olive)]).toEqual(['pat.rule@example.com', 'olive.rule@example.com', [], []])
    expect(await press(bob.id)).toMatchObject({ answer: { email: 'bob.rule.new@example.com', changed: true } })
  })
})

describe('the notice to the old address (kind email_changed_notice; WQ238)', () => {
  const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92j-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
  const DRAIN: DrainConfig = { ...CONFIG, from: 'The Paddock <hello@paddock.test>' }
  const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
  const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
  const linesOf = (text: string): string[] =>
    text
      .split('\n')
      .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
      .filter((line) => line !== '')

  it('goes to the old address only, says which address the account now uses and what to do if it wasn’t them, and holds no link into the account; sent once', async () => {
    const bob = await signedIn('bob.notice@example.com', { first_name: 'Bob' })
    await sync(bob.as('bob.notice.new@example.com'))
    const [owed] = await noticesOf(bob.id)
    const [row] = await db.query<OutboxRow>(ROW_SQL, [owed?.key ?? ''])
    if (!row) throw new Error('No notice row.')
    const made = await composeEmail(db, row, CONFIG)
    if (made.kind !== 'email') throw new Error(`No email: ${JSON.stringify(made)}`)
    expect(made.email.to).toBe('bob.notice@example.com')
    expect(made.email.subject).toBe('Your email address was changed')
    expect(made.email.attachments).toEqual([])
    // As plain text: the logo's link (the site's front page), the title (a heading, so in capitals), the three
    // paragraphs and the footer. Nothing else: no button, no link into the account, and no second line about replying
    // (every other customer email ends with one: this email's last paragraph is that line, said once).
    expect(linesOf(made.email.text)).toEqual([
      'https://paddock.test',
      'YOUR EMAIL ADDRESS WAS CHANGED',
      // W92z2 (the W92z audit's N-emails 4; Wayne, 14 Dec): the new address masked, so the old inbox never learns it.
      'Hi Bob, the email address for your account at The Paddock Wellness Club was changed to b***@example.com.',
      'From now on, we’ll send your booking and order emails there, and it’s the address to sign in with.',
      'If this wasn’t you, reply to this email straight away and we’ll help.',
      '©2026 The Paddock Wellness Club',
    ])
    expect(made.email.html).not.toMatch(/\/account/)
    // W92z2 (N-emails 4): the whole new address is nowhere in the email, as a page or as text.
    for (const part of [made.email.html, made.email.text, made.email.subject]) expect(part).not.toContain('bob.notice.new')
    // The only link is the wordmark's, to the site's front page.
    expect([...made.email.html.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href)).toEqual(['https://paddock.test'])

    const sent: SendRequest[] = []
    const sender: EmailSender = { send: async (request) => (sent.push(request), { outcome: 'sent', id: `resend-${sent.length}` }) }
    expect(await drainOutbox(db, sender, DRAIN, { filter: { keys: [row.key] }, limit: 5 })).toMatchObject({ claimed: 1, sent: 1 })
    expect(await drainOutbox(db, sender, DRAIN, { filter: { keys: [row.key] }, limit: 5 })).toMatchObject({ claimed: 0 })
    expect(sent.map((one) => one.to)).toEqual(['bob.notice@example.com'])
    // The record's name is read when it is sent; a row about a customer who isn't there, or with no address, sends nothing.
    expect(await composeEmail(db, { ...row, subject_id: crypto.randomUUID() }, CONFIG)).toEqual({ kind: 'skip', reason: 'no_row' })
    expect(await composeEmail(db, { ...row, recipient: null }, CONFIG)).toEqual({ kind: 'skip', reason: 'no_row' })
    expect(await composeEmail(db, { ...row, details: {} }, CONFIG)).toEqual({ kind: 'skip', reason: 'no_row' })
  })
})

describe('a half-finished change mended at sign-in (L-A16)', () => {
  it("link: a login whose email no longer matches its record: the record takes the login's address (how: sign_in), the old address is owed its notice, and Stripe's update is left for reconcile, which sends it under the change's key", async () => {
    const bob = await signedIn('bob.mend@example.com')
    const answer = await link(bob.as('bob.mend.new@example.com'))
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    expect(answer.body.data).toEqual({ status: 'linked', customer: { firstName: 'Bob', email: 'bob.mend.new@example.com' }, change: 'none' })
    expect(await emailOf(bob.id)).toBe('bob.mend.new@example.com')
    const change = await changeOf(bob.id)
    expect(change).toMatchObject({ channel: 'customer', how: 'sign_in', from: 'bob.mend@example.com', to: 'bob.mend.new@example.com', stripeCustomerId: bob.stripeCustomer, notice: 'queued' })
    expect((await noticesOf(bob.id)).map((row) => [row.key, row.recipient])).toEqual([[emailChangedNoticeKey(bob.id, String(change['changeId'])), 'bob.mend@example.com']])
    expect(stripeUpdates(bob.stripeCustomer)).toEqual([])
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer)).toEqual([{ email: 'bob.mend.new@example.com', key: expect.stringContaining(String(change['changeId'])) }])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])

    // Again, and the popup's own press after it: nothing more is written; the press sends what the mend still owes now.
    expect((await link(bob.as('bob.mend.new@example.com'))).body.data).toMatchObject({ status: 'linked', change: 'none', customer: { email: 'bob.mend.new@example.com' } })
    expect((await sync(bob.as('bob.mend.new@example.com'))).body.data).toEqual({ email: 'bob.mend.new@example.com', changed: false })
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    expect(await noticesOf(bob.id)).toHaveLength(1)
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(1)
  })

  it("the popup's press straight after a mend finishes what the mend left: the notice is sent now and Stripe is given the address, once", async () => {
    const bob = await signedIn('bob.race@example.com')
    await link(bob.as('bob.race.new@example.com'))
    const [owed] = await noticesOf(bob.id)
    expect((await sync(bob.as('bob.race.new@example.com'))).body.data).toEqual({ email: 'bob.race.new@example.com', changed: false })
    expect(sends.asked).toEqual([[owed?.key]])
    expect(stripeUpdates(bob.stripeCustomer).map((one) => one.email)).toEqual(['bob.race.new@example.com'])
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION])
    await reconcileNow()
    expect(stripeUpdates(bob.stripeCustomer)).toHaveLength(1)
  })

  it('create (the popup sent twice, or a second tab): the login’s own record is mended the same way, and its details are kept', async () => {
    const bob = await signedIn('bob.create@example.com', { first_name: 'Robert' })
    const answer = await create(bob.as('bob.create.new@example.com'), { firstName: 'Someone', lastName: 'Else' })
    expect(answer.body.data).toEqual({ status: 'linked', customer: { firstName: 'Robert', email: 'bob.create.new@example.com' }, change: 'none' })
    expect(await changeOf(bob.id)).toMatchObject({ how: 'sign_in', from: 'bob.create@example.com', to: 'bob.create.new@example.com' })
    expect((await db.query('SELECT 1 FROM customers WHERE lower(email) = $1', ['bob.create.new@example.com'])).length).toBe(1)
  })

  it("another customer holds the login's address: the sign-in still answers the login's own record, as it was; nothing is changed or owed; one row for staff, not one a sign-in", async () => {
    const bob = await signedIn('bob.held@example.com')
    const olive = await otherCustomer('Olive.Held@Example.com')
    for (let i = 0; i < 3; i += 1) {
      expect((await link(bob.as('olive.held@example.com'))).body.data).toEqual({ status: 'linked', customer: { firstName: 'Bob', email: 'bob.held@example.com' }, change: 'none' })
    }
    expect([await emailOf(bob.id), await emailOf(olive), await noticesOf(bob.id), stripeUpdates(bob.stripeCustomer)]).toEqual(['bob.held@example.com', 'Olive.Held@Example.com', [], []])
    expect(await auditOf(bob.id)).toEqual([
      { action: EMAIL_CHANGE_REFUSED_ACTION, actor_type: 'customer', actor_id: bob.id, details: { channel: 'customer', how: 'sign_in', reason: 'email_taken', from: 'bob.held@example.com', to: 'olive.held@example.com', heldBy: olive } },
    ])
    expect(await actionsOf(olive)).toEqual([])
  })

  it('a mend never fails a sign-in: when its own transaction fails (the row held too long, the database not reached) the sign-in still answers the record as it is, with nothing written, and the next sign-in mends it', async () => {
    const bob = await signedIn('bob.fails@example.com')
    // The sign-in's own transaction runs (the first); the mend's (the second) fails.
    let transactions = 0
    const failing = Object.create(db) as Db
    failing.transaction = async (work) => {
      transactions += 1
      if (transactions > 1) throw new DbTimeoutError('The statement was cancelled: it ran past its time limit.')
      return db.transaction(work)
    }
    holder.db = failing
    const answer = await link(bob.as('bob.fails.new@example.com'))
    holder.db = db
    expect(transactions).toBe(2)
    expect([answer.status, answer.body.data]).toEqual([200, { status: 'linked', customer: { firstName: 'Bob', email: 'bob.fails@example.com' }, change: 'none' }])
    expect([await emailOf(bob.id), await actionsOf(bob.id), await noticesOf(bob.id)]).toEqual(['bob.fails@example.com', [], []])
    expect((await link(bob.as('bob.fails.new@example.com'))).body.data).toMatchObject({ customer: { email: 'bob.fails.new@example.com' } })
  })

  it('a difference of case only is not a change; and with `customer_email` off a sign-in mends nothing (the record is left, as before W92j)', async () => {
    const bob = await signedIn('Bob.Case@Example.COM')
    expect((await link(bob.as('bob.case@example.com'))).body.data).toMatchObject({ customer: { email: 'Bob.Case@Example.COM' }, change: 'none' })
    expect([await emailOf(bob.id), await actionsOf(bob.id)]).toEqual(['Bob.Case@Example.COM', []])

    const pat = await signedIn('pat.off@example.com')
    for (const switchOn of ['', 'customer_details,customer_cards']) {
      expect((await link(pat.as('pat.off.new@example.com'), { switchOn })).body.data).toEqual({ status: 'linked', customer: { firstName: 'Bob', email: 'pat.off@example.com' }, change: 'none' })
    }
    expect([await emailOf(pat.id), await actionsOf(pat.id), await noticesOf(pat.id)]).toEqual(['pat.off@example.com', [], []])
    expect((await link(pat.as('pat.off.new@example.com'))).body.data).toMatchObject({ customer: { email: 'pat.off.new@example.com' } })
  })
})
