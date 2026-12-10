import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as createRoute } from '@/app/api/v1/customer/sign-in/create/route'
import { POST as linkRoute } from '@/app/api/v1/customer/sign-in/link/route'
import { ACCOUNT_CLOSE_REFUSALS } from '@/contracts'
import { DbCommitUnknownError, DbTimeoutError, DbUnavailableError, type Db, type SqlParam, type Tx } from '@/server/db'
import { accountClosedKey, closeCodeKey } from '@/server/rules/email/close-emails'
import type { OutboxFilter } from '@/server/rules/email/outbox'
import { CANCEL_PUT_BACK_ACTION, CANCEL_SCHEDULED_ACTION } from '@/server/rules/memberships/cancel'
import { openSteps, STEP_LEFT_ACTION } from '@/server/rules/memberships/left'
import { reconcile } from '@/server/rules/orders/reconcile'
import { BOOKING_CLAIMS } from '@/server/rules/refunds/pipeline'
import {
  asOwner,
  askForCode,
  call,
  CANNOT_CANCEL_NOW,
  CLOSE_ON,
  closeAs,
  closeScene,
  composed,
  confirmedOf,
  dated,
  desk,
  digitsSent,
  emailOf,
  everyRow,
  inMinimumTerm,
  later,
  linesOf,
  loginIsThere,
  MO,
  MO_ENDS,
  MO_STRIPE,
  NOBODY,
  onMembership,
  PLACE,
  pressClose,
  quoted,
  readQuote,
  readyToClose,
  refusalOf,
  SAM,
  SEAT,
  SOAP_ORDER,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { insert } from '@/server/rules/testing/database'
import { ID, MO_SUBSCRIPTION, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { ACCOUNT_CLOSED_ACTION } from './close'
import { ACCOUNT_CLOSE_WORDS as WORDS, CLOSE_REFUSALS } from './close-words'
import { EMAIL_CHANGE_CLEARED_ACTION, EMAIL_CHANGE_REFUSED_ACTION } from './email-change'
import { listStuckEmails } from './email-stuck'

// Brief W92o (L-A8, L-A12, R5, Q18; WQ242, WQ243): Close my account, through POST close/code and POST close on the
// replay's live schema (migration 047 in it) with the fake Stripe:
//  - the code: the Worker's own six digits, stored only as a keyed hash, ten minutes, five wrong tries, the newest only,
//    one a minute and five an hour, never sent while something has to be sorted out first;
//  - the close: everything to sort out first asked again under the customer's lock, what they confirmed held to what
//    closing does now, each membership set to end by W40's rule, the sign-in unlinked and removed, the email freed, the
//    details and consents taken off, the saved card too unless a payment is still to come; one audit row; one email;
//  - a refusal, a fault and a lost answer change nothing, or everything;
//  - nothing after the commit can undo it; no customer row is ever deleted, and nobody else's row is touched;
//  - the switch and the limiter, before the press's key is claimed.
// Two presses at once, and a desk sale at the same moment, are close-postgres.test.ts's, on real Postgres. What is done
// later (the name) is closed-accounts.test.ts's. Who Mo and Sam are, and the clock: testing/close-account.ts.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the login's id; a sign-in's has the address Supabase holds for it too: "<login>|<email>".
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '' }),
  defaultSignInVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '', email: token.split('|')[1] ?? '' }),
}))
/** The checkout's limiter as the routes ask it: each count asked for, in order; `full`: the counts past their limit. */
const limiter = vi.hoisted(() => ({ counted: [] as string[], full: new Set<string>() }))
vi.mock('@/server/http/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/http/rate-limit')>()),
  checkoutAllowed: async (_request: Request, what: string) => {
    limiter.counted.push(what)
    return !limiter.full.has(what)
  },
}))
/** The routes' sends, recorded and never made: the keys each was given. */
const sends = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: Db, filter: OutboxFilter) => {
    sends.asked.push('keys' in filter ? [...filter.keys] : [`not a list of keys: ${JSON.stringify(filter)}`])
    return null
  },
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
beforeEach(() => {
  holder.db = db
  sends.asked.length = 0
  limiter.counted.length = 0
  limiter.full.clear()
})
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

// --- What the tests read

type Code = { id: string; customer_id: string; code_hash: string; tries: number; used: boolean }
const codes = () => db.query<Code>('SELECT id::text AS id, customer_id::text AS customer_id, code_hash, tries, used_at IS NOT NULL AS used FROM account_close_codes ORDER BY created_at, id')
const triesOf = async () => (await codes()).map((code) => code.tries)
type Owed = { key: string; kind: string; subject_id: string | null; order_id: string | null; recipient: string | null; details: Record<string, unknown>; due: boolean }
const outbox = () => db.query<Owed>('SELECT key, kind, subject_id::text AS subject_id, order_id::text AS order_id, recipient, details, (next_attempt_at <= now() AND sent_at IS NULL) AS due FROM email_outbox ORDER BY created_at, key')
const pressesKept = async () => (await db.query<{ key: string }>('SELECT key FROM api_idempotency ORDER BY key')).map((row) => row.key)
const recordOf = async (customerId: string): Promise<Record<string, unknown> | undefined> => {
  const [row] = await db.query<{ record: Record<string, unknown> }>("SELECT to_jsonb(c) - 'updated_at' - 'created_at' AS record FROM customers c WHERE id = $1::uuid", [customerId])
  return row?.record
}
type AuditRow = { action: string; actor_type: string; actor_id: string | null; entity_type: string; entity_id: string; details: Record<string, unknown> }
/** By name, never by time: the replay's clock stands still through a press. */
const audited = () => db.query<AuditRow>("SELECT action, actor_type, actor_id, entity_type, entity_id, details FROM audit_log ORDER BY action, details->>'state' DESC NULLS LAST")
const lastDayOf = async (membershipId: string) => (await db.query<{ ends: string | null }>('SELECT cancel_effective_date::text AS ends FROM customer_memberships WHERE id = $1::uuid', [membershipId]))[0]?.ends
const stripeCalls = (stripe: FakeStripe, method: string) => stripe.calls.filter((one) => one.method === method)
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
/** Six digits that aren't these. */
const notThe = (digits: string): string => (digits === '123456' ? '654321' : '123456')
/** Every email starts with the logo's link. */
const LOGO = 'https://paddock.test'
const FOOTER = ['If you have any questions, you can contact us by replying to this email.', '©2026 The Paddock Wellness Club']

/** Everything the customer can have filled in, so the close has it to take off. */
const filledIn: Prepare = async (seedDb) => {
  await seedDb.query(
    `UPDATE customers SET phone = '07700 900123', address_line1 = '1 Mill Lane', address_line2 = 'Top floor', city = 'Hebden Bridge', postcode = 'HX7 1AA', country = 'GB',
            marketing_consent = true, birthday_marketing_consent = true, sms_consent_at = '2026-05-01T10:00:00Z', booking_reminders = true, saved_card_exp_month = 4, saved_card_exp_year = 2028,
            waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-01-10T09:00:00Z'
      WHERE id = $1::uuid`,
    [ID.member]
  )
}
/** Sam with no store credit: nothing for them to sort out first. */
const samSorted: Prepare = async (seedDb) => void (await seedDb.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1::uuid', [ID.customer]))

describe('the words (W92o; drafts for Wayne)', () => {
  it("the contract's reasons are the rule's, and every sentence is plain, curly-quoted and names nothing of ours", () => {
    expect([...ACCOUNT_CLOSE_REFUSALS]).toEqual([...CLOSE_REFUSALS])
    for (const words of Object.values(WORDS)) {
      expect(words).toMatch(/^[A-Z].*\.$/)
      expect(words).not.toMatch(/['"]|undefined|Stripe|database|reconcile|Supabase/)
    }
  })
})

describe('POST /api/v1/customer/close/code (L-A12)', () => {
  it("six digits to the account's address, good for ten minutes, with nothing stored that shows them", () =>
    scene(async () => {
      const asked = await askForCode()
      const now = Date.now()
      expect(asked.status, JSON.stringify(asked.body)).toBe(200)
      expect([Date.parse(asked.body.data?.expiresAt ?? '') - now, Date.parse(asked.body.data?.againAt ?? '') - now]).toEqual([10 * 60_000, 60_000])
      const [code] = await codes()
      if (!code) throw new Error('No code was written.')
      expect(await codes()).toEqual([{ id: code.id, customer_id: ID.member, code_hash: expect.stringMatching(/^[0-9a-f]{64}$/), tries: 0, used: false }])
      const key = closeCodeKey(code.id)
      expect(await outbox()).toEqual([{ key, kind: 'account_close_code', subject_id: code.id, order_id: null, recipient: 'mo@example.com', details: {}, due: true }])
      expect(sends.asked).toEqual([[key]])

      const digits = await digitsSent(db)
      const asAWord = new RegExp(`\\b${digits}\\b`)
      expect(JSON.stringify(asked.body)).not.toMatch(asAWord)
      expect(JSON.stringify(await everyRow(db))).not.toMatch(asAWord)
      expect(JSON.stringify(await db.query('SELECT * FROM api_idempotency'))).not.toMatch(asAWord)
      // Nor anything six digits could be found from by trying them all: the hash needs the Worker's secret.
      for (const plain of [digits, `${code.id}:${digits}`, `account_close_code_hash:${code.id}:${digits}`]) expect(code.code_hash).not.toBe(createHash('sha256').update(plain).digest('hex'))
    }))

  it('its email: the digits in their own box, never in the subject, and the same six each time it is made', () =>
    scene(async () => {
      await askForCode()
      const [owed] = await outbox()
      const email = await emailOf(db, owed?.key ?? '')
      const digits = await digitsSent(db)
      expect([email.to, email.subject, email.attachments]).toEqual(['mo@example.com', 'Your code to close your account', []])
      expect(linesOf(email.text)).toEqual([
        LOGO,
        'YOUR CODE TO CLOSE YOUR ACCOUNT',
        'Hi Mo, enter this code on our website to close your account at The Paddock Wellness Club. It works for 10 minutes.',
        digits,
        'If this wasn’t you:',
        'Don’t share this code with anyone. Your account stays open unless it’s used.',
        ...FOOTER,
      ])
      expect(await emailOf(db, owed?.key ?? '')).toEqual(email)
    }))

  it('another in the same minute is refused, with when it can be asked for; then it is sent', () =>
    scene(async () => {
      const first = await askForCode()
      const before = await everyRow(db)
      later(30)
      expect(refusalOf(await askForCode())).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_soon', words: WORDS.codeTooSoon, againAt: first.body.data?.againAt })
      expect(await everyRow(db)).toEqual(before)
      later(60)
      expect((await askForCode()).status).toBe(200)
      expect(await codes()).toHaveLength(2)
    }))

  it('five in an hour, then none until an hour after the first of them', () =>
    scene(async () => {
      const first = Date.now() + 1000
      for (let sent = 0; sent < 5; sent += 1) {
        expect((await askForCode()).status).toBe(200)
        later(120)
      }
      const refused = refusalOf(await askForCode())
      expect(refused).toMatchObject({ status: 429, reason: 'too_soon', words: WORDS.codesAllSent })
      expect(Date.parse(refused.againAt ?? '')).toBe(first + 60 * 60_000)
      expect(await codes()).toHaveLength(5)
      vi.setSystemTime(first + 60 * 60_000)
      expect((await askForCode()).status).toBe(200)
    }))

  it('the same press sent again is answered as it was, and sends no second code', () =>
    scene(async () => {
      const key = crypto.randomUUID()
      const first = await askForCode({ key })
      const again = await askForCode({ key })
      expect([again.status, again.replayed, again.body]).toEqual([200, true, first.body])
      expect([(await codes()).length, (await outbox()).length]).toEqual([1, 1])
    }))

  it.each([
    ['it had been written: a new one in a minute', true],
    ['it had not: sent now', false],
  ])('with no clear answer from the database it is never said to be refused, and the same press again finds out (%s)', (_what, written) =>
    scene(async () => {
      const key = crypto.randomUUID()
      // Only the press's own transaction: the route's, which lets the press key go, is after it.
      let ended = false
      holder.db = new Proxy(db, {
        get(target, property, receiver) {
          if (property !== 'transaction' || ended) return Reflect.get(target, property, receiver) as unknown
          ended = true
          return async (work: (tx: Tx) => Promise<unknown>) => {
            if (written) await target.transaction(work)
            throw new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
          }
        },
      })
      expect(await askForCode({ key })).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL' } } })
      holder.db = db
      const again = await askForCode({ key })
      if (written) expect(refusalOf(again)).toMatchObject({ status: 429, reason: 'too_soon' })
      else expect(again.status).toBe(200)
      expect([(await codes()).length, (await outbox()).length]).toEqual([1, 1])
    })
  )

  it('not while something has to be sorted out first: the list instead, and no code', () =>
    scene(async (context) => {
      await desk(context, SEAT)
      const before = await everyRow(db)
      expect(refusalOf(await askForCode())).toEqual({ status: 409, code: 'CONFLICT', reason: 'blocked', words: WORDS.blocked, quote: await quoted() })
      expect((await quoted()).blockers.map((b) => b.kind)).toEqual(['bookings'])
      expect(await everyRow(db)).toEqual(before)
      expect(sends.asked).toEqual([])
    }))

  it('with no signing secret nothing is written, and the customer is asked to try again', () =>
    scene(async () => {
      vi.stubEnv('LINK_SIGNING_SECRET', 'too short')
      const before = await everyRow(db)
      expect(refusalOf(await askForCode())).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      expect(await everyRow(db)).toEqual(before)
    }))

  it('its email is not sent once it could not be used: replaced by a later one, its tries gone, ten minutes over, or to an address since changed', () =>
    scene(async () => {
      await askForCode()
      const key = closeCodeKey((await codes())[0]?.id ?? '')
      const skipped = async () => {
        const made = await composed(db, key)
        return made.kind === 'skip' ? made.reason : made.kind
      }
      expect(await skipped()).toBe('email')
      await db.query("UPDATE customers SET email = 'mo.new@example.com' WHERE id = $1", [ID.member])
      expect(await skipped()).toBe('address_changed')
      await db.query("UPDATE customers SET email = 'Mo@Example.com ' WHERE id = $1", [ID.member])
      expect(await skipped()).toBe('email')
      await db.query('UPDATE account_close_codes SET tries = 5')
      expect(await skipped()).toBe('code_ended')
      await db.query('UPDATE account_close_codes SET tries = 0')
      later(60)
      await askForCode()
      expect(await skipped()).toBe('code_replaced')
      const newest = closeCodeKey((await codes())[1]?.id ?? '')
      expect((await composed(db, newest)).kind).toBe('email')
      later(10 * 60)
      expect(await composed(db, newest)).toEqual({ kind: 'skip', reason: 'code_ended' })
      // With no secret it is a setting's fault, tried again: never an email with no code in it.
      await db.query("UPDATE account_close_codes SET expires_at = now() + interval '5 minutes'")
      expect(await composed(db, newest, { sanity: null, site: 'https://paddock.test', linkSecret: null, clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' })).toMatchObject({ kind: 'fault', retry: true })
    }))
})

describe('the code at the close: every guess counted, and kept whatever the close then does', () => {
  it('a wrong one is refused, one try used, with nothing closed and Stripe not asked', () =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      const asked = stripe.calls.length
      const before = await everyRow(db)
      expect(refusalOf(await pressClose({ ...ready, code: notThe(ready.code) }))).toEqual({ status: 400, code: 'VALIDATION', reason: 'code_wrong', words: WORDS.codeWrong, field: 'code' })
      expect(await triesOf()).toEqual([1])
      const after = await everyRow(db)
      expect({ ...after, account_close_codes: [] }).toEqual({ ...before, account_close_codes: [] })
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(sends.asked).toHaveLength(1)
    }))

  it('the fifth wrong one ends it: the right one is no use after that, and a new one is', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      const wrong = { ...ready, code: notThe(ready.code) }
      const reasons = []
      for (let guess = 0; guess < 5; guess += 1) reasons.push(refusalOf(await pressClose(wrong)).reason)
      expect(reasons).toEqual(['code_wrong', 'code_wrong', 'code_wrong', 'code_wrong', 'code_expired'])
      expect(refusalOf(await pressClose(ready))).toEqual({ status: 409, code: 'CONFLICT', reason: 'code_expired', words: WORDS.codeExpired, field: 'code' })
      expect(await triesOf()).toEqual([5])
      later(60)
      expect((await closeAs(db)).status).toBe(200)
    }))

  it.each(['', '12345', '1234567', 'abcdef', '12345a', '１２３４５６'])('“%s” is not six digits: wrong, with no try used', (code) =>
    scene(async () => {
      const ready = await readyToClose(db)
      expect(refusalOf(await pressClose({ ...ready, code }))).toMatchObject({ reason: 'code_wrong', field: 'code' })
      expect(await triesOf()).toEqual([0])
    })
  )

  it('typed with spaces it is the same six digits', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      expect((await pressClose({ ...ready, code: ` ${ready.code.slice(0, 3)} ${ready.code.slice(3)} ` })).status).toBe(200)
    }))

  it('not once ten minutes have gone', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      later(10 * 60 - 2)
      expect(refusalOf(await pressClose({ ...ready, code: notThe(ready.code) })).reason).toBe('code_wrong')
      later(1)
      expect(refusalOf(await pressClose(ready))).toMatchObject({ reason: 'code_expired', words: WORDS.codeExpired })
      expect(await triesOf()).toEqual([1])
    }))

  it('only the newest: an older one is a wrong guess at it', () =>
    scene(async () => {
      const first = await readyToClose(db)
      later(60)
      const second = await readyToClose(db)
      expect(refusalOf(await pressClose(first)).reason).toBe('code_wrong')
      expect(await triesOf()).toEqual([0, 1])
      expect((await pressClose(second)).status).toBe(200)
    }))

  it('none asked for, or only another customer has one: none that can be used', () =>
    scene(async () => {
      const theirs = await readyToClose(db, SAM)
      const confirmed = confirmedOf(await quoted())
      expect(refusalOf(await pressClose({ code: theirs.code, confirmed }))).toMatchObject({ reason: 'code_expired' })
      expect(await triesOf()).toEqual([0])
    }, samSorted))

  it('the right one is no try, and stays good after a close that was refused', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      for (let press = 0; press < 6; press += 1) expect(refusalOf(await pressClose({ ...ready, confirmed: { memberships: [], passes: [] } })).reason).toBe('figures_changed')
      expect(await triesOf()).toEqual([0])
      expect((await pressClose(ready)).status).toBe(200)
      expect((await codes()).map((code) => code.used)).toEqual([true])
    }))
})

describe('POST /api/v1/customer/close: the account closed', () => {
  it('the record keeps its name and what happened, and nothing else of them; the sign-in is gone and the email free', () =>
    scene(async ({ stripe }) => {
      const before = (await recordOf(ID.member)) ?? {}
      const answer = await closeAs(db)
      expect([answer.status, answer.replayed, answer.body.data]).toEqual([200, false, { closed: true }])
      const after = (await recordOf(ID.member)) ?? {}
      expect(after).toEqual({
        ...before,
        closed_at: expect.any(String),
        closed_email: 'mo@example.com',
        email: `closed-${ID.member}@closed.invalid`,
        auth_user_id: null,
        closed_auth_user_id: null,
        phone: null,
        date_of_birth: null,
        address_line1: null,
        address_line2: null,
        city: null,
        postcode: null,
        country: 'GB',
        marketing_consent: false,
        birthday_marketing_consent: false,
        sms_consent_at: null,
        booking_reminders: false,
        saved_payment_method_id: null,
        saved_card_last4: null,
        saved_card_brand: null,
        saved_card_exp_month: null,
        saved_card_exp_year: null,
        anonymised_at: null,
      })
      // Still there: the name (until the schedule takes it), the waiver signed, and the Stripe customer their payments are on.
      expect(after).toMatchObject({ first_name: 'Mo', last_name: 'Member', waiver_accepted: true, waiver_version: 'v3', stripe_customer_id: MO_STRIPE })
      expect([await loginIsThere(db, MO), await loginIsThere(db, SAM)]).toEqual([false, true])

      // The membership ends at the end of its term, in the database and at Stripe.
      expect(await lastDayOf(ID.membership)).toBe('2026-12-09')
      expect(stripeCalls(stripe, 'subscriptions.update').map((one) => one.params)).toEqual([{ id: MO_SUBSCRIPTION, cancel_at: MO_ENDS, proration_behavior: 'none' }])
      expect(await openSteps(db)).toEqual([])
      // No charge, refund or cancel of the subscription: its last days are paid for.
      expect(stripe.calls.map((one) => one.method).filter((method) => /charges|refunds|paymentIntents|invoices|subscriptions\.cancel/.test(method))).toEqual([])
      expect((await codes()).map((code) => code.used)).toEqual([true])
    }, filledIn))

  it('its audit rows: the membership’s own, and one for the account, with no address in it', () =>
    scene(async () => {
      await closeAs(db)
      const rows = await audited()
      expect(rows.map((row) => [row.action, row.actor_type, row.actor_id, row.entity_type, row.entity_id])).toEqual([
        [ACCOUNT_CLOSED_ACTION, 'customer', ID.member, 'customer', ID.member],
        [CANCEL_SCHEDULED_ACTION, 'customer', ID.member, 'membership', ID.membership],
        [STEP_LEFT_ACTION, 'customer', ID.member, 'membership', ID.membership],
        [STEP_LEFT_ACTION, 'customer', ID.member, 'membership', ID.membership],
      ])
      expect(rows[1]?.details).toMatchObject({ channel: 'customer', cancelAt: MO_ENDS, endDate: '2026-12-10', cancelEffectiveDate: { before: null, after: '2026-12-09' } })
      expect(rows[0]?.details).toEqual({
        channel: 'customer',
        how: 'account',
        memberships: [{ membershipId: ID.membership, cancelled: true, endsOn: '2026-12-10', paymentsLeft: 0 }],
        passes: [],
        detailsKeptUntil: null,
      })
      expect([rows[2]?.details.state, rows[3]?.details.state]).toEqual(['left', 'done'])
      expect(JSON.stringify(rows)).not.toContain('mo@example.com')
    }))

  it('one email owed, to the address they had, sent by the press', () =>
    scene(async () => {
      await closeAs(db)
      const key = accountClosedKey(ID.member)
      const [, closed] = await outbox()
      expect(closed).toEqual({
        key,
        kind: 'account_closed',
        subject_id: ID.member,
        order_id: null,
        recipient: 'mo@example.com',
        details: { closed: { memberships: [{ membershipId: ID.membership, name: 'Core', cancels: true, inMinimumTerm: false, endsOn: '2026-12-10', paymentsLeft: [] }], passes: [], detailsKeptUntil: null } },
        due: true,
      })
      expect(sends.asked.at(-1)).toEqual([key])
      const email = await emailOf(db, key)
      expect([email.to, email.subject, email.attachments]).toEqual(['mo@example.com', 'Your account is closed', []])
      expect(linesOf(email.text)).toEqual([
        LOGO,
        'YOUR ACCOUNT IS CLOSED',
        'Hi Mo, your account at The Paddock Wellness Club is closed. You can no longer sign in to it.',
        'Your membership:',
        'Your Core membership ends on 10 December 2026.',
        'There are no more payments to make.',
        'What we keep:',
        'We keep records of past orders, payments and signed waivers because the law requires it, but they won’t be linked to your name.',
        'We’re removing your name, email and saved card now.',
        'Changed your mind?',
        'You’re always welcome back. You can create a new account any time.',
        'If this wasn’t you, reply to this email straight away and we’ll help.',
        '©2026 The Paddock Wellness Club',
      ])
      // The code's own email, if it hadn't gone yet, has nothing left to do.
      expect(await composed(db, closeCodeKey((await codes())[0]?.id ?? ''))).toEqual({ kind: 'skip', reason: 'account_closed' })
    }))

  it('in the minimum term: one payment is still to come, so the saved card stays for it, and the name and email are kept until then', () =>
    scene(
      async ({ stripe }) => {
        const answer = await closeAs(db)
        expect(answer.status, JSON.stringify(answer.body)).toBe(200)
        expect(await recordOf(ID.member)).toMatchObject({
          first_name: 'Mo',
          closed_email: 'mo@example.com',
          email: `closed-${ID.member}@closed.invalid`,
          auth_user_id: null,
          phone: null,
          address_line1: null,
          marketing_consent: false,
          saved_payment_method_id: 'pm_member',
          saved_card_last4: '4444',
          saved_card_exp_year: 2028,
        })
        expect(await lastDayOf(ID.membership)).toBe('2026-12-19')
        expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(Date.parse('2026-12-20T09:00:00Z') / 1000)
        expect((await audited()).find((row) => row.action === ACCOUNT_CLOSED_ACTION)?.details).toMatchObject({ memberships: [{ endsOn: '2026-12-20', paymentsLeft: 1 }], detailsKeptUntil: '2026-11-20' })
        expect(linesOf((await emailOf(db, accountClosedKey(ID.member))).text).slice(3, 9)).toEqual([
          'Your membership:',
          'Your Core membership ends on 20 December 2026.',
          'You have 1 more payment of £40 to make, on 20 November 2026.',
          'What we keep:',
          'We keep records of past orders, payments and signed waivers because the law requires it, but they won’t be linked to your name.',
          'We keep your name, email and saved card only until your last membership payment on 20 November 2026.',
        ])
      },
      async (seedDb, stripe) => {
        await filledIn(seedDb, stripe)
        await inMinimumTerm(seedDb, stripe)
      }
    ))

  it('with no membership and a pass: the pass is left as it was, its sessions said to be lost', () =>
    scene(async ({ stripe }) => {
      const answer = await closeAs(db, SAM)
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      expect(await recordOf(ID.customer)).toMatchObject({ first_name: 'Sam', closed_email: 'sam@example.com', auth_user_id: null, saved_payment_method_id: null })
      expect(await db.query('SELECT sessions_remaining FROM customer_session_passes WHERE id = $1', [ID.ownedPass])).toEqual([{ sessions_remaining: 3 }])
      expect((await audited()).map((row) => [row.action, row.details])).toEqual([[ACCOUNT_CLOSED_ACTION, { channel: 'customer', how: 'account', memberships: [], passes: [{ passId: ID.ownedPass, sessionsLeft: 3 }], detailsKeptUntil: null }]])
      expect(linesOf((await emailOf(db, accountClosedKey(ID.customer))).text).slice(3, 6)).toEqual(['Your pass:', 'The 3 sessions left on your Five Sessions pass can no longer be used.', 'What we keep:'])
      expect(stripe.calls).toEqual([])
    }, samSorted))

  it('a yearly membership ends at its renewal, with nothing more to pay', () =>
    scene(
      async () => {
        expect((await closeAs(db)).status).toBe(200)
        expect(await lastDayOf(ID.membership)).toBe('2027-05-31')
        expect(await recordOf(ID.member)).toMatchObject({ saved_payment_method_id: null })
      },
      dated('2026-06-01', '2027-06-01', true)
    ))

  it('one set to end already is left as it is: not cancelled again, Stripe not asked', () =>
    scene(
      async ({ stripe }) => {
        expect((await closeAs(db)).status).toBe(200)
        expect(await lastDayOf(ID.membership)).toBe('2026-12-09')
        expect((await audited()).map((row) => row.action)).toEqual([ACCOUNT_CLOSED_ACTION])
        expect((await audited())[0]?.details).toMatchObject({ memberships: [{ cancelled: false, endsOn: '2026-12-10', paymentsLeft: 0 }] })
        expect(stripe.calls).toEqual([])
      },
      onMembership("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1")
    ))

  it('one with no subscription at Stripe ends by the same rule, with no one to tell', () =>
    scene(
      async ({ stripe }) => {
        expect((await closeAs(db)).status).toBe(200)
        expect(await lastDayOf(ID.membership)).toBe('2026-12-09')
        expect((await audited()).map((row) => row.action)).toEqual([ACCOUNT_CLOSED_ACTION, CANCEL_SCHEDULED_ACTION])
        expect(stripe.calls).toEqual([])
      },
      onMembership('UPDATE customer_memberships SET stripe_subscription_id = NULL WHERE id = $1')
    ))

  it('every running membership ends, each at the end of its own term', () => {
    const SECOND = '33000000-0000-4000-8000-00000000f4a2'
    return scene(
      async ({ stripe }) => {
        const quote = await quoted()
        expect(quote.memberships.map((m) => [m.membershipId, m.endsOn, m.paymentsLeft.length])).toEqual([
          [ID.membership, '2026-12-10', 0],
          [SECOND, '2027-01-02', 1],
        ])
        expect((await closeAs(db)).status).toBe(200)
        expect([await lastDayOf(ID.membership), await lastDayOf(SECOND)]).toEqual(['2026-12-09', '2027-01-01'])
        expect(stripeCalls(stripe, 'subscriptions.update').map((one) => (one.params as { id: string }).id)).toEqual([MO_SUBSCRIPTION, 'sub_second'])
        expect(await openSteps(db)).toEqual([])
        expect((await emailOf(db, accountClosedKey(ID.member))).text).toContain('Your memberships:')
        // The second's payment is still to be taken with the saved card.
        expect(await recordOf(ID.member)).toMatchObject({ saved_payment_method_id: 'pm_member' })
      },
      async (seedDb, stripe) => {
        await insert(seedDb, 'customer_memberships', { id: SECOND, customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-02', next_renewal_date: '2026-12-02', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_second' })
        stripe.addSubscription('sub_second', MO_STRIPE, 'price_seed_monthly')
        stripe.setSubscription('sub_second', { anchor: Date.parse('2026-11-02T09:00:00Z') / 1000, periodEnd: Date.parse('2026-12-02T09:00:00Z') / 1000 })
      }
    )
  })

  it('no customer is deleted, nobody else’s row is touched, and only these tables are written', () =>
    scene(async (context) => {
      // Sam has things of every kind here too.
      await context.call('createOrder', { customerId: ID.customer, booking: { sessionId: ID.session, guests: [{ name: 'Sam Test', email: 'sam@example.com', dateOfBirth: '1990-01-01' }], redemptionSource: 'paid' }, products: SOAP_ORDER.products, payment: { method: 'cash', confirmedCashAmount: 44 } })
      const ready = await readyToClose(db)
      const before = await everyRow(db)
      expect((await pressClose(ready)).status).toBe(200)
      const after = await everyRow(db)
      const changed = Object.keys(after).filter((table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]))
      expect(changed.sort()).toEqual(['account_close_codes', 'audit_log', 'customer_memberships', 'customers', 'email_outbox'])
      for (const table of Object.keys(after)) expect((after[table] ?? []).length, table).toBeGreaterThanOrEqual((before[table] ?? []).length)
      expect(after.customers).toHaveLength(before.customers?.length ?? 0)
      const moved = changed.flatMap((table) => [...(after[table] ?? []).filter((row) => !before[table]?.includes(row)), ...(before[table] ?? []).filter((row) => !after[table]?.includes(row))])
      for (const row of moved) {
        expect(row).toMatch(new RegExp(`${ID.member}|${ID.membership}`))
        expect(row).not.toContain(ID.customer)
      }
    }))

  it('every one of their pages is closed to the old sign-in at once, the same press too', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      const key = crypto.randomUUID()
      expect((await pressClose(ready, { key })).status).toBe(200)
      const notTheirs = { status: 403, body: { error: { code: 'CUSTOMER_NOT_LINKED' } } }
      expect(await readQuote()).toMatchObject(notTheirs)
      expect(await askForCode()).toMatchObject(notTheirs)
      // The page reads this, after no answer to the press, as closed.
      expect(await pressClose(ready, { key })).toMatchObject(notTheirs)
      expect((await audited()).filter((row) => row.action === ACCOUNT_CLOSED_ACTION)).toHaveLength(1)
    }))

  it('the email is free: with a new sign-in they make a new account with it, with nothing of the old one', () =>
    scene(async () => {
      await closeAs(db)
      const closed = await recordOf(ID.member)
      const token = `${NOBODY}|mo@example.com`
      expect(await call(linkRoute, 'POST', 'sign-in/link', {}, { as: token })).toMatchObject({ status: 200, body: { data: { status: 'needs_details' } } })
      expect(await call(createRoute, 'POST', 'sign-in/create', { firstName: 'Mo', lastName: 'Again' }, { as: token })).toMatchObject({ status: 200, body: { data: { status: 'linked', change: 'created' } } })
      const [made] = await db.query<{ id: string }>("SELECT id::text AS id FROM customers WHERE email = 'mo@example.com'")
      expect(made?.id).not.toBe(ID.member)
      expect(await quoted(NOBODY)).toEqual({ email: 'mo@example.com', canClose: true, blockers: [], memberships: [], passes: [], detailsKeptUntil: null })
      expect(await recordOf(ID.member)).toEqual(closed)
    }))

  it('a line staff had for a sign-in that moved on from the record is cleared with it', () =>
    scene(async () => {
      await insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: EMAIL_CHANGE_REFUSED_ACTION, entity_type: 'customer', entity_id: ID.member, details: { to: 'sam@example.com' } })
      expect((await listStuckEmails(db)).customers.map((one) => one.customerId)).toEqual([ID.member])
      expect((await closeAs(db)).status).toBe(200)
      expect((await listStuckEmails(db)).customers).toEqual([])
      expect((await audited()).filter((row) => row.action === EMAIL_CHANGE_CLEARED_ACTION).map((row) => row.details)).toEqual([{ channel: 'customer', how: 'account_closed' }])
    }))
})

// --- What stops it

/** Each thing to sort out first, coming up while the page is open. */
const CAME_UP: Array<[what: string, kind: string, comesUp: (context: ScenarioContext) => Promise<unknown>]> = [
  ['a booking made at the desk', 'bookings', (context) => desk(context, SEAT)],
  ['a booking still to be paid for', 'bookings_to_pay', async (context) => db.query("UPDATE bookings SET status = 'payment_needed' WHERE id = $1", [(await desk(context, SEAT)).bookingId ?? null])],
  ['an event booking made at the desk', 'events', (context) => desk(context, PLACE)],
  ['an order to collect', 'orders', (context) => desk(context, SOAP_ORDER)],
  ['store credit given', 'store_credit', () => db.query('UPDATE customers SET store_credit_balance = 5 WHERE id = $1', [ID.member])],
  ['a membership payment that failed', 'memberships_to_pay', () => db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])],
  [
    'WQ243: money the club owes them',
    'owed_to_you',
    async (context) => db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 20 WHERE id = $1", [(await desk(context, SEAT)).bookingId ?? null]),
  ],
  [
    'a refund still being sent to them',
    'refund_open',
    async (context) => {
      const { bookingId } = await desk(context, SEAT)
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [bookingId ?? null])
      await insert(db, 'audit_log', { actor_type: 'staff', actor_id: ID.staff, action: BOOKING_CLAIMS.claimed, entity_type: BOOKING_CLAIMS.entityType, entity_id: bookingId, details: { worker: true } })
    },
  ],
  ['a payment of theirs still being taken', 'payment_open', async (context) => db.query("UPDATE orders SET payment_status = 'pending' WHERE id = $1", [(await desk(context, SOAP_ORDER)).orderId])],
]
/** Runs `comesUp` while the press is reading Stripe: after its own first look, and before it takes the customer's lock. */
function whileStripeIsRead(stripe: FakeStripe, comesUp: () => Promise<unknown>): void {
  const read = stripe.subscriptions.retrieve
  stripe.subscriptions.retrieve = async (...args) => {
    const shown = await read(...args)
    stripe.subscriptions.retrieve = read
    await comesUp()
    return shown
  }
}

describe('POST /api/v1/customer/close: something to sort out first, asked again by the press (R5)', () => {
  it.each(CAME_UP)('%s since the page was opened: refused with the list, nothing written, Stripe not asked', (_what, kind, comesUp) =>
    scene(async (context) => {
      const ready = await readyToClose(db)
      await comesUp(context)
      const before = await everyRow(db)
      const asked = context.stripe.calls.length
      const refused = refusalOf(await pressClose(ready))
      expect(refused).toEqual({ status: 409, code: 'CONFLICT', reason: 'blocked', words: WORDS.blocked, quote: await quoted() })
      expect(refused.quote?.blockers.map((b) => b.kind)).toEqual([kind])
      expect(await everyRow(db)).toEqual(before)
      expect(context.stripe.calls.slice(asked)).toEqual([])
    })
  )

  it.each(CAME_UP)('%s while the press was reading Stripe: refused the same under the lock, with nothing written', (_what, kind, comesUp) =>
    scene(async (context) => {
      const ready = await readyToClose(db)
      let before: Record<string, string[]> = {}
      whileStripeIsRead(context.stripe, async () => {
        await comesUp(context)
        before = await everyRow(db)
      })
      const refused = refusalOf(await pressClose(ready))
      expect(refused).toMatchObject({ status: 409, reason: 'blocked', quote: { canClose: false, memberships: [] } })
      expect(refused.quote?.blockers.map((b) => b.kind)).toEqual([kind])
      expect(await everyRow(db)).toEqual(before)
      expect(stripeCalls(context.stripe, 'subscriptions.update')).toEqual([])
      expect(await loginIsThere(db, MO)).toBe(true)
    })
  )

  it('once it is sorted out, the same code still closes the account', () =>
    scene(async (context) => {
      const ready = await readyToClose(db)
      const { bookingId } = await desk(context, SEAT)
      expect(refusalOf(await pressClose(ready)).reason).toBe('blocked')
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [bookingId ?? null])
      expect((await pressClose(ready)).status).toBe(200)
    }))
})

describe('POST /api/v1/customer/close: a membership that can’t be cancelled now (W40) closes nothing', () => {
  it.each(CANNOT_CANCEL_NOW)('%s', (_why, prepare, reason, words) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      await prepare(db, stripe)
      const before = await everyRow(db)
      const refused = refusalOf(await pressClose(ready))
      // Stripe not answering is over in a moment, and nothing for the customer to sort out.
      if (reason === 'stripe_unread') expect(refused).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      else expect(refused).toMatchObject({ status: 409, code: 'CONFLICT', reason: 'blocked', quote: { blockers: [{ kind: 'membership', membershipId: ID.membership, name: 'Core', reason, message: words }] } })
      expect(await everyRow(db)).toEqual(before)
      expect(stripeCalls(stripe, 'subscriptions.update')).toEqual([])
      expect(await loginIsThere(db, MO)).toBe(true)
    })
  )

  it.each(CANNOT_CANCEL_NOW.filter(([, , reason]) => !reason.startsWith('stripe_')))('%s, since the press read Stripe', (_why, prepare, reason) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      let before: Record<string, string[]> = {}
      whileStripeIsRead(stripe, async () => {
        await prepare(db, stripe)
        before = await everyRow(db)
      })
      expect(refusalOf(await pressClose(ready))).toMatchObject({ reason: 'blocked', quote: { blockers: [{ kind: 'membership', reason }] } })
      expect(await everyRow(db)).toEqual(before)
    })
  )

  const bought: Prepare = async (changed, stripe) => {
    await insert(changed, 'customer_memberships', { customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-02', next_renewal_date: '2026-12-02', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_desk' })
    stripe.addSubscription('sub_desk', MO_STRIPE, 'price_seed_monthly')
    stripe.setSubscription('sub_desk', { anchor: Date.parse('2026-11-02T09:00:00Z') / 1000, periodEnd: Date.parse('2026-12-02T09:00:00Z') / 1000 })
  }
  it.each<[string, Prepare, string[]]>([
    ['renewed', dated('2026-01-10', '2027-01-10'), ['2027-01-10']],
    ['bought at the desk', bought, ['2026-12-10', '2027-01-02']],
  ])('a membership %s since the press read Stripe: nothing closed, and the next press has it to show', (_what, changes, ends) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      whileStripeIsRead(stripe, async () => changes(db, stripe))
      expect(refusalOf(await pressClose(ready))).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      expect(await recordOf(ID.member)).toMatchObject({ closed_at: null, email: 'mo@example.com', auth_user_id: MO })
      const refused = refusalOf(await pressClose(ready))
      expect([refused.reason, refused.quote?.memberships.map((m) => m.endsOn)]).toEqual(['figures_changed', ends])
    })
  )
})

describe('POST /api/v1/customer/close: what they confirmed is what closing does (Q18)', () => {
  it.each<[string, string, Prepare, Prepare]>([
    ['the price of the payment still to come', MO, inMinimumTerm, async (changed) => void (await changed.query('UPDATE membership_plans SET price_monthly = 45 WHERE id = $1', [ID.plan]))],
    ['that payment taken since', MO, inMinimumTerm, dated('2026-10-20', '2026-12-20')],
    ['the membership already ended', MO, () => undefined, onMembership("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1")],
    ['a pass session used', SAM, samSorted, async (changed) => void (await changed.query('UPDATE customer_session_passes SET sessions_remaining = 2 WHERE id = $1', [ID.ownedPass]))],
    ['a pass bought at the desk', SAM, samSorted, async (changed) => void (await insert(changed, 'customer_session_passes', { customer_id: ID.customer, pass_type_id: ID.passType, sessions_remaining: 5, expiry_date: '2027-11-10' }))],
  ])('%s: refused with the figures as they now are, nothing written; confirmed again, it closes with the same code', (_what, who, prepare, changes) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db, who)
      await changes(db, stripe)
      const before = await everyRow(db)
      const refused = refusalOf(await pressClose(ready, { as: who }))
      const now = await quoted(who)
      expect(refused).toEqual({ status: 409, code: 'CONFLICT', reason: 'figures_changed', words: WORDS.figuresChanged, quote: now })
      expect(await everyRow(db)).toEqual(before)
      expect((await pressClose({ ...ready, confirmed: confirmedOf(now) }, { as: who })).status).toBe(200)
    }, prepare)
  )

  it('changed between the press’s two looks: refused the same under the lock', () =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      whileStripeIsRead(stripe, () => insert(db, 'customer_session_passes', { customer_id: ID.member, pass_type_id: ID.passType, sessions_remaining: 5, expiry_date: '2027-11-10' }))
      expect(refusalOf(await pressClose(ready))).toMatchObject({ reason: 'figures_changed', quote: { canClose: true, passes: [{ name: 'Five Sessions', sessionsLeft: 5 }] } })
      expect(await recordOf(ID.member)).toMatchObject({ closed_at: null, email: 'mo@example.com' })
    }))

  it('cancelled by them in another tab since: the same ends and payments, so nothing has changed for them', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      expect((await pressClose(ready)).status).toBe(200)
    }))

  it('anything but the code and what was confirmed is refused: no id, no email, no price of its own', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      for (const extra of [{ customerId: ID.customer }, { email: 'sam@example.com' }]) {
        expect(await pressClose({ ...ready, ...extra } as typeof ready)).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION' } } })
      }
      expect(await triesOf()).toEqual([0])
      expect(await recordOf(ID.member)).toMatchObject({ closed_at: null })
    }))
})

// --- When something fails

const anError = () => new DbUnavailableError('The database is not answering.', 'connection lost')
/** `db` for one press, the statement `matching` failing as a lost connection would. */
function failingOn(inner: Db, matching: RegExp): Db {
  const query = (target: Db | Tx) => async (sql: string, params?: readonly SqlParam[]) => {
    if (matching.test(sql)) throw anError()
    return target.query(sql, params)
  }
  return new Proxy(inner, { get: (target, property, receiver) => (property === 'query' ? query(target) : (Reflect.get(target, property, receiver) as unknown)) })
}
/** `db` for one press, its own transaction (the one that takes the customer's lock) ended by a deadlock, or committed with no answer. */
function theCloseEnds(inner: Db, how: { deadlocks: number } | 'commit_unknown'): Db {
  let closes = 0
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
      return async <R>(fn: (tx: Tx) => Promise<R>) => {
        let locks = false
        const result = await target.transaction((tx) =>
          fn(
            new Proxy(tx, {
              get(t, p, r) {
                if (p !== 'query') return Reflect.get(t, p, r) as unknown
                return async (sql: string, params?: readonly SqlParam[]) => {
                  if (/FROM customers WHERE id = \$1::uuid FOR UPDATE/.test(sql)) {
                    locks = true
                    closes += 1
                    if (how !== 'commit_unknown' && closes <= how.deadlocks) throw new DbTimeoutError('The database took too long to respond.', '40P01: deadlock detected')
                  }
                  return t.query(sql, params)
                }
              },
            })
          )
        )
        if (how === 'commit_unknown' && locks) throw new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
        return result
      }
    },
  })
}
async function pressedOn(failing: Db, ready: Awaited<ReturnType<typeof readyToClose>>, key = crypto.randomUUID()) {
  holder.db = failing
  try {
    return await pressClose(ready, { key })
  } finally {
    holder.db = db
  }
}

describe('POST /api/v1/customer/close: when something fails', () => {
  it.each([
    ['the last write', { table: 'audit_log', event: 'INSERT', when: `NEW.action = '${ACCOUNT_CLOSED_ACTION}'` }],
    ['the record', { table: 'customers', event: 'UPDATE', when: 'NEW.closed_at IS NOT NULL' }],
    ['the email', { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'account_closed'" }],
    ['counting the guess', { table: 'account_close_codes', event: 'UPDATE', when: 'true' }],
  ] as const)('%s failing rolls all of it back: a definite refusal, nothing at Stripe, and the next press closes', (_what, failure) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      const before = await everyRow(db)
      const answer = await whileFailing(db, { ...failure }, () => pressClose(ready))
      expect(refusalOf(answer)).toEqual({ status: 409, code: 'CONFLICT', reason: 'try_again', words: WORDS.tryAgain })
      expect(await everyRow(db)).toEqual(before)
      expect(stripeCalls(stripe, 'subscriptions.update')).toEqual([])
      expect(sends.asked).toHaveLength(1)
      expect((await pressClose(ready)).status).toBe(200)
    })
  )

  it('a deadlock is tried once more, and a second one is refused with nothing written', () =>
    scene(async () => {
      const ready = await readyToClose(db)
      const before = await everyRow(db)
      expect(refusalOf(await pressedOn(theCloseEnds(db, { deadlocks: 2 }), ready))).toMatchObject({ reason: 'try_again' })
      expect(await everyRow(db)).toEqual(before)
      expect((await pressedOn(theCloseEnds(db, { deadlocks: 1 }), ready)).status).toBe(200)
    }))

  it('committed with no answer: never said to be refused, and the same press again finds the account closed', () =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      const key = crypto.randomUUID()
      const answer = await pressedOn(theCloseEnds(db, 'commit_unknown'), ready, key)
      expect(answer).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL' } } })
      expect(answer.body.error?.details).toBeUndefined()
      expect(await pressClose(ready, { key })).toMatchObject({ status: 403, body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
      // All of the close is there; what comes after it is the schedule's: the sign-in to remove, and Stripe to tell.
      expect(await recordOf(ID.member)).toMatchObject({ closed_email: 'mo@example.com', auth_user_id: null, closed_auth_user_id: MO })
      expect(await loginIsThere(db, MO)).toBe(true)
      expect((await openSteps(db)).map((step) => step.want)).toEqual([{ cancelAt: MO_ENDS }])
      expect(stripeCalls(stripe, 'subscriptions.update')).toEqual([])
      expect((await outbox()).map((row) => [row.kind, row.due])).toEqual([['account_close_code', true], ['account_closed', true]])
    }))

  it('the sign-in that can’t be removed is left for the schedule: the account is closed all the same', () =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      expect((await pressedOn(failingOn(db, /remove_closed_customer_login/), ready)).status).toBe(200)
      expect(await recordOf(ID.member)).toMatchObject({ auth_user_id: null, closed_auth_user_id: MO })
      expect(await loginIsThere(db, MO)).toBe(true)
      // It opens nothing meanwhile, and Stripe was told all the same.
      expect(await readQuote()).toMatchObject({ body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(MO_ENDS)
    }))

  it('the sign-in is removed only by the database’s own function, which the record’s row asks for', () =>
    scene(async () => {
      await closeAs(db)
      // The Worker's role can't reach Supabase's logins any other way (migration 047's test holds its rights).
      await expect(db.query('DELETE FROM auth.users WHERE id = $1::uuid', [SAM])).rejects.toThrow(/permission denied/)
      expect(await asOwner(db, 'SELECT id::text AS id FROM auth.users ORDER BY id')).toEqual([{ id: SAM }, { id: NOBODY }])
    }))

  it.each([
    ['refused by Stripe', { kind: 'error' as const, error: fakeStripeErrors.invalid('subscription_update_refused', 'This subscription cannot be updated right now.') }],
    ['with no answer from Stripe', { kind: 'error' as const, error: fakeStripeErrors.server() }],
    ['with Stripe’s answer lost', { kind: 'lost_response' as const }],
  ])('the membership’s end %s: never put back, as its owner has gone; sent again by the automatic check', (_what, fault) =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      stripe.failNext('subscriptions.update', fault)
      expect((await pressClose(ready)).status).toBe(200)
      expect(await lastDayOf(ID.membership)).toBe('2026-12-09')
      expect((await openSteps(db)).map((step) => [step.membershipId, step.want, step.refused])).toEqual([[ID.membership, { cancelAt: MO_ENDS }, false]])
      expect((await audited()).map((row) => row.action)).not.toContain(CANCEL_PUT_BACK_ACTION)
      later(16 * 60)
      await reconcileNow(stripe)
      expect(await openSteps(db)).toEqual([])
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(MO_ENDS)
    })
  )

  it('refused again by the automatic check, it is listed for staff, with the customer’s name still there to find them by', () =>
    scene(async ({ stripe }) => {
      const ready = await readyToClose(db)
      const refuses = () => stripe.failNext('subscriptions.update', { kind: 'error', error: fakeStripeErrors.invalid('subscription_update_refused', 'This subscription cannot be updated right now.') })
      refuses()
      await pressClose(ready)
      later(16 * 60)
      refuses()
      await reconcileNow(stripe)
      expect(await openSteps(db)).toMatchObject([{ membershipId: ID.membership, refused: true, customerId: ID.member, customerName: 'Mo Member' }])
      expect(await lastDayOf(ID.membership)).toBe('2026-12-09')
    }))
})

describe('both presses: who, and when', () => {
  const presses = [
    ['the code', 'close_code', (press: Parameters<typeof askForCode>[0]) => askForCode(press)],
    ['the close', 'close_account', (press: Parameters<typeof askForCode>[0]) => pressClose({ code: '123456', confirmed: { memberships: [], passes: [] } }, press)],
  ] as const

  it.each(presses)('%s: only a signed-in customer of the club', (_what, _count, press) =>
    scene(async () => {
      expect(await press({ as: null })).toMatchObject({ status: 401, body: { error: { code: 'UNAUTHORISED' } } })
      expect(await press({ as: NOBODY })).toMatchObject({ status: 403, body: { error: { code: 'CUSTOMER_NOT_LINKED' } } })
      expect(await press({ key: null })).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION' } } })
    })
  )

  it.each(presses)('%s: off while either kind is, in the customer’s words, before the key is claimed', (_what, _count, press) =>
    scene(async () => {
      const before = await everyRow(db)
      for (const [switchOn, kinds] of [['', ['customer_close', 'membership_changes']], ['membership_changes', ['customer_close']], ['customer_close', ['membership_changes']]] as const) {
        expect(refusalOf(await press({ switchOn }))).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff, kinds: [...kinds] })
      }
      expect(await pressesKept()).toEqual([])
      expect(await everyRow(db)).toEqual(before)
      expect(limiter.counted).toEqual([])
    })
  )

  it.each(presses)('%s: past the limiter, refused before the key is claimed, so the same press can be made again', (_what, count, press) =>
    scene(async () => {
      limiter.full.add(count)
      const key = crypto.randomUUID()
      expect(refusalOf(await press({ key }))).toEqual({ status: 429, code: 'RATE_LIMITED', reason: 'too_many_tries', words: WORDS.tooManyTries })
      expect([limiter.counted, await pressesKept()]).toEqual([[count], []])
      limiter.full.clear()
      expect((await press({ key, switchOn: CLOSE_ON })).body.error?.details?.reason ?? 'sent').toBe(count === 'close_code' ? 'sent' : 'code_expired')
    })
  )

  it('the answers kept a week against the two presses’ keys say nothing of the account', () =>
    scene(async () => {
      await closeAs(db)
      const kept = await db.query<{ endpoint: string; data: unknown }>("SELECT endpoint, response->'data' AS data FROM api_idempotency ORDER BY endpoint")
      expect(kept).toEqual([
        { endpoint: 'POST /api/v1/customer/close', data: { closed: true } },
        { endpoint: 'POST /api/v1/customer/close/code', data: { expiresAt: expect.any(String), againAt: expect.any(String) } },
      ])
    }))
})
