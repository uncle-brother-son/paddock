import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as quoteRoute } from '@/app/api/v1/customer/memberships/[membershipId]/cancel/quote/route'
import { POST as cancelRoute } from '@/app/api/v1/customer/memberships/[membershipId]/cancel/route'
import { POST as keepRoute } from '@/app/api/v1/customer/memberships/[membershipId]/keep/route'
import { POST as staffCancelRoute } from '@/app/api/v1/staff/memberships/[membershipId]/cancel/route'
import { POST as staffUndoRoute } from '@/app/api/v1/staff/memberships/[membershipId]/undo-cancel/route'
import {
  customerMembershipCancelOutputSchema,
  customerMembershipCancelQuoteSchema,
  customerMembershipKeepOutputSchema,
  customerMembershipRefusalSchema,
  type CustomerMembershipCancelFigures,
  type CustomerMembershipCancelQuote,
} from '@/contracts'
import { letsKeyGo, PressKeys, readAccountWrite } from '@/lib/account/writes'
import { DbCommitUnknownError, DbTimeoutError, type Db, type SqlParam, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import type { OutboxFilter, OutboxRow } from '@/server/rules/email/outbox'
import { CANCEL_PUT_BACK_ACTION, CANCEL_SCHEDULED_ACTION, CANCEL_UNDONE_ACTION, cancelMembership, renewalsLeft, undoMembershipCancel } from '@/server/rules/memberships/cancel'
import { MEMBERSHIP_CANCEL_NEW_WORDS } from '@/server/rules/memberships/failure-messages'
import { STEP_LEFT_ACTION } from '@/server/rules/memberships/left'
import { reconcile } from '@/server/rules/orders/reconcile'
import { insert } from '@/server/rules/testing/database'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { ID, MO_SUBSCRIPTION, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { membershipRefusalWords, CUSTOMER_MEMBERSHIP_WORDS as WORDS } from './membership-words'

// Brief W92g (the W92 plan's 5.2 "W92g"; L-A2, R1, R7, R8; G20): the website's Cancel membership and Keep my
// membership, through the customer routes on the replay's live schema (migration 044 in it) with the fake Stripe:
//  - the quote: the day it ends and the payments still to take (W40's end; the renewals on Stripe's anchor), or why it
//    can't be cancelled now (W40's checks, in M1's order, in the website's words);
//  - the press: W40's cancel and undo on the customer channel, with the figures the customer was shown checked under
//    M1's lock (R7: a change is refused with the quote as it now stands), Stripe's `cancel_at` through the fake;
//  - R1: another customer's membership, and one an unpaid checkout holds (WQ103), read as not there, in the same words;
//  - R8: every refusal in the website's words, Stripe's own never shown; an answer left for reconcile, in its words;
//  - the emails: written in M1's own transaction, sent once Stripe has answered, made only while the change stands,
//    never while a cancel date is still with Stripe; previews for Wayne when W92G_EMAILS_OUT is set;
//  - the switch: `customer_memberships` and `membership_changes`, before the key is claimed.
// The replay's clock is 10 Nov 2026 09:00 (London: UTC). Mo's Core membership (£40 a month) started 10 January 2026 and
// renews on the 10th; cancelled today it ends 10 December, with no more payments (its minimum term is complete).
// W92fg-s3: it ends at her subscription's renewal moment, 09:00 UTC (the fake made it at the replay's 09:00), not London
// midnight; the quote and the press read the subscription first, so a row with other dates has a subscription to match
// (`dated`).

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
/** The route's send, recorded and never made: the keys it was given, and which of them were due when it asked. */
const sends = vi.hoisted(() => ({ asked: [] as Array<{ keys: string[]; due: string[] }> }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (db: Db, filter: OutboxFilter) => {
    const keys = 'keys' in filter ? [...filter.keys] : [`not a list of keys: ${JSON.stringify(filter)}`]
    const due = await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) AND next_attempt_at <= now() ORDER BY key', [keys])
    sends.asked.push({ keys, due: due.map((row) => row.key) })
    return null
  },
}))

/** Sam (ID.customer) and Mo (ID.member) signed in. */
const SAM = '33000000-0000-4000-8000-00000000f301'
const MO = '33000000-0000-4000-8000-00000000f302'
const MEMBER_STRIPE_CUSTOMER = 'cus_member'
const MONTHLY_PRICE = 'price_seed_monthly'
/** ORDER_SWITCH with the website's membership presses on: their own kind and staff's. */
const KINDS_ON = 'membership_changes,customer_memberships'
/**
 * 10 December 2026, 09:00 UTC: Mo's subscription's renewal moment, and so (W92fg-s3) Stripe's `cancel_at` for her
 * membership ending that day. W40 sent that day's London midnight, 1796860800.
 */
const ENDS = 1796893200
const seconds = (iso: string): number => Date.parse(iso) / 1000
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
beforeEach(() => {
  sends.asked.length = 0
  sent.length = 0
})

type Prepare = (seedDb: Db, stripe: FakeStripe) => Promise<void> | void
const set = (sql: string): Prepare => async (seedDb) => void (await seedDb.query(sql, [ID.membership]))
/**
 * W92fg-s3: Mo's dates, and her subscription as Stripe would have it with them (a cancel reads it and ends at its renewal
 * moment): bought at 09:00 UTC on `start` (the replay's hour) and renewing on its day; `moved`, a payment date change
 * (W41) moved the renewals to `next`, so Stripe's anchor is W41's `trial_end`, London midnight (00:00 UTC in November),
 * and it reads trialing until then; `yearly`, on the yearly price.
 */
const dated =
  (start: string, next: string, how: { moved?: true; yearly?: true } = {}): Prepare =>
  async (seedDb, stripe) => {
    await seedDb.query('UPDATE customer_memberships SET start_date = $1::date, next_renewal_date = $2::date, billing_frequency = $3 WHERE id = $4', [start, next, how.yearly ? 'yearly' : 'monthly', ID.membership])
    if (how.yearly) stripe.addSubscription(MO_SUBSCRIPTION, MEMBER_STRIPE_CUSTOMER, 'price_seed_yearly')
    const periodEnd = seconds(`${next}T${how.moved ? '00' : '09'}:00:00Z`)
    stripe.setSubscription(MO_SUBSCRIPTION, { anchor: how.moved ? periodEnd : seconds(`${start}T09:00:00Z`), periodEnd, ...(how.moved ? { status: 'trialing' as const } : {}) })
  }

/** The replay's seed, Sam and Mo signed in, Mo's membership as live ones are (a subscription; next payment 10 December), then `prepare`. */
async function onMo(work: (stripe: FakeStripe) => Promise<void>, prepare?: Prepare): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92g membership cancel',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, MEMBER_STRIPE_CUSTOMER, MONTHLY_PRICE)
        await prepare?.(seedDb, stripe)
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

type ErrorBody = { code: string; message: string; details?: Record<string, unknown> & { reason?: string; message?: string; kinds?: string[]; quote?: CustomerMembershipCancelQuote } }
type Answer = { status: number; replayed: boolean; body: { ok: boolean; data?: Record<string, unknown>; error?: ErrorBody } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
/** `as`: the signed-in login (null: no token at all). */
type Call = { as?: string | null; key?: string | null; switchOn?: string; membershipId?: string }

async function call(route: unknown, method: 'GET' | 'POST', ending: string, body: unknown, { as = MO, key = null, switchOn = KINDS_ON, membershipId = ID.membership }: Call): Promise<Answer> {
  // The replay holds the clock still (Postgres's too): moved on between presses, so rows read in time order keep theirs.
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch(switchOn, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/memberships/${membershipId}/${ending}`, {
        method,
        headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(key ? { 'idempotency-key': key } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ membershipId }) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}
const quote = (options: Call = {}) => call(quoteRoute, 'GET', 'cancel/quote', undefined, options)
const cancel = (confirmed: CustomerMembershipCancelFigures | undefined, options: Call = {}) =>
  call(cancelRoute, 'POST', 'cancel', confirmed ? { confirmed } : {}, { key: crypto.randomUUID(), ...options })
const keep = (options: Call = {}) => call(keepRoute, 'POST', 'keep', {}, { key: crypto.randomUUID(), ...options })

/** WQ211: staff's own cancel or undo (W40's routes), as the staff app presses them: the replay's staff member, a press key. */
const STAFF_KEY = 'test-staff-api-key'
async function staffPress(route: 'cancel' | 'undo-cancel', key: string = crypto.randomUUID()): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch('membership_changes', async () => {
    const response = await (route === 'cancel' ? staffCancelRoute : staffUndoRoute)(
      new Request(`https://worker.test/api/v1/staff/memberships/${ID.membership}/${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': key, 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ membershipId: ID.membership }) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer['body'] }
  })
}

/** The quote as the website reads it (its contract), and its figures as the popup sends them back. */
async function quoted(options: Call = {}): Promise<CustomerMembershipCancelQuote> {
  const answer = await quote(options)
  expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  return customerMembershipCancelQuoteSchema.parse(answer.body.data)
}
const figuresOf = (q: CustomerMembershipCancelQuote): CustomerMembershipCancelFigures => ({ endsOn: q.endsOn ?? '', paymentsLeft: q.paymentsLeft })
/** Quote, then press with what it said: as the popup does. */
const cancelAsShown = async (options: Call = {}) => cancel(figuresOf(await quoted(options)), options)

/** A refusal as the website gets it: status, code, reason, words; and the words are the message itself. */
function refusal(answer: Answer): { status: number; code: string | undefined; reason: unknown; words: unknown } {
  expect(answer.body.error?.message).toBe(answer.body.error?.details?.message)
  expect(customerMembershipRefusalSchema.safeParse(answer.body.error?.details).success, JSON.stringify(answer.body.error)).toBe(true)
  return { status: answer.status, code: answer.body.error?.code, reason: answer.body.error?.details?.reason, words: answer.body.error?.details?.message }
}
const blocked = (reason: string, words: string) => ({ status: 409, code: 'CONFLICT', reason, words })

// --- What the tests read

const lastDay = async () => (await db.query<{ ends: string | null }>('SELECT cancel_effective_date::text AS ends FROM customer_memberships WHERE id = $1', [ID.membership]))[0]?.ends ?? null
type AuditRow = { action: string; actor_type: string; actor_id: string | null; details: Record<string, unknown>; txn: string }
const audited = (action: string) => db.query<AuditRow>('SELECT action, actor_type, actor_id, details, xmin::text AS txn FROM audit_log WHERE action = $1 ORDER BY at, ctid', [action])
const changeRows = async () => [...(await audited(CANCEL_SCHEDULED_ACTION)), ...(await audited(CANCEL_UNDONE_ACTION)), ...(await audited(CANCEL_PUT_BACK_ACTION)), ...(await audited(STEP_LEFT_ACTION))]
type Owed = { key: string; kind: string; recipient: string | null; subject_id: string | null; order_id: string | null; details: Record<string, unknown>; attempts: number; due: boolean; sent: boolean; skipped_reason: string | null; given_up: boolean; txn: string }
const outbox = () =>
  db.query<Owed>(
    `SELECT key, kind, recipient, subject_id, order_id, details, attempts, next_attempt_at <= now() AS due, sent_at IS NOT NULL AS sent, skipped_reason,
            given_up_at IS NOT NULL AS given_up, xmin::text AS txn
       FROM email_outbox ORDER BY created_at, key`
  )
const updates = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'subscriptions.update')
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
const no = () => ({ kind: 'error' as const, error: fakeStripeErrors.invalid('subscription_update_refused', 'This subscription cannot be updated right now.') })
const noAnswer = () => ({ kind: 'error' as const, error: fakeStripeErrors.server() })

/** Everything a refused press must leave as it was. */
async function snapshot(stripe: FakeStripe) {
  return { lastDay: await lastDay(), rows: (await changeRows()).length, outbox: (await outbox()).length, updates: updates(stripe).length, cancelAt: stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt ?? null }
}

// --- The emails

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92g-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const DRAIN: DrainConfig = { ...CONFIG, from: 'The Paddock <hello@paddock.test>' }
const sent: SendRequest[] = []
const sender: EmailSender = { send: async (request) => (sent.push(request), { outcome: 'sent', id: `resend-${sent.length}` }) }
/** The 5-minute schedule's own drain: every owed row that is due. */
const drainAll = () => drainOutbox(db, sender, DRAIN, { filter: { all: true }, limit: 20 })
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
async function emailOf(key: string): Promise<ComposedEmail> {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  const made = await composeEmail(db, row, CONFIG)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)
/** The plain text a line at a time, blank lines left out, a no-break space read as a space. */
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')
/** With W92G_EMAILS_OUT=<folder> set, an email is written there (HTML and text), for the pictures at 600 and 390 px. */
function preview(name: string, email: ComposedEmail): void {
  const out = process.env.W92G_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `To: ${email.to}\nSubject: ${email.subject}\nAttachments: ${email.attachments.length}\n\n${email.text}`)
}
const FOOTER = ['If you have any questions, you can contact us by replying to this email.', '©2026 The Paddock Wellness Club']
const scheduledKey = (pressKey: string) => `membership_cancel_scheduled:${ID.membership}:${pressKey}`
const undoneKey = (pressKey: string) => `membership_cancel_undone:${ID.membership}:${pressKey}`

describe("renewalsLeft (G20): the payments a cancel still leaves, on Stripe's anchor", () => {
  const left = (startDate: string, nextRenewalDate: string, endDate: string) => renewalsLeft({ startDate, nextRenewalDate, billingFrequency: 'monthly' }, { endDate })

  it('none when it ends at the next renewal; one inside the minimum term; the end date itself never taken', () => {
    expect(left('2026-01-10', '2026-12-10', '2026-12-10')).toEqual([])
    expect(left('2026-10-25', '2026-11-25', '2026-12-25')).toEqual(['2026-11-25'])
    expect(renewalsLeft({ startDate: '2026-11-01', nextRenewalDate: '2027-11-01', billingFrequency: 'yearly' }, { endDate: '2027-11-01' })).toEqual([])
  })

  it("a short month: started 31 January, renewing 28 February, ends 31 March (start + 2 months): one payment, 28 February. Counted from the renewal it would be two (28 March too), which Stripe never takes: it renews on its anchor's day", () => {
    expect(left('2027-01-31', '2027-02-28', '2027-03-31')).toEqual(['2027-02-28'])
    expect(left('2026-12-31', '2027-01-31', '2027-02-28')).toEqual(['2027-01-31'])
  })

  it('after a payment date change (W41) moved the renewals off the start date, they run from the next renewal', () => {
    expect(left('2026-10-25', '2026-11-15', '2026-12-25')).toEqual(['2026-11-15', '2026-12-15'])
  })
})

describe('the quote (R7, G20): what a cancel would do now, worked out by W40 on Stripe\'s renewals (W92fg-s3); nothing written, Stripe read once and sent nothing', () => {
  it("Mo, after her minimum term: ends 10 December (W40's end date, the first day not covered), no more payments", async () => {
    await onMo(async (stripe) => {
      expect(await quoted()).toEqual({
        membershipId: ID.membership,
        canCancel: true,
        billing: 'monthly',
        endsOn: '2026-12-10',
        paymentsLeft: [],
        minimumTerm: { months: 2, complete: true },
        blocked: null,
      })
      expect(stripe.calls.map((one) => [one.method, one.params])).toEqual([['subscriptions.retrieve', { id: MO_SUBSCRIPTION }]])
      expect(await changeRows()).toEqual([])
    })
  })

  it("inside the minimum term: started 25 October, it ends 25 December, with one more payment at the plan's price, 25 November", async () => {
    await onMo(
      async () => {
        expect(await quoted()).toMatchObject({ canCancel: true, endsOn: '2026-12-25', paymentsLeft: [{ on: '2026-11-25', amount: '40.00' }], minimumTerm: { months: 2, complete: false } })
      },
      dated('2026-10-25', '2026-11-25')
    )
  })

  it("after a payment date change moved the renewals to the 15th: two more payments; the plan's price as it is now (as the Membership page's next payment). W92fg-s3: it ends at the first of Stripe's renewals on or after the minimum term's end, 15 January (W40 ended it mid-period, 25 December, and Stripe would have prorated the 15 December payment)", async () => {
    await onMo(
      async (seedStripe) => {
        expect(await quoted()).toMatchObject({ endsOn: '2027-01-15', paymentsLeft: [{ on: '2026-11-15', amount: '45.00' }, { on: '2026-12-15', amount: '45.00' }] })
        expect(seedStripe.calls.map((one) => one.method)).toEqual(['subscriptions.retrieve'])
      },
      async (seedDb, seedStripe) => {
        await dated('2026-10-25', '2026-11-15', { moved: true })(seedDb, seedStripe)
        await seedDb.query("UPDATE membership_plans SET price_monthly = '45.00' WHERE id = $1", [ID.plan])
      }
    )
  })

  it('yearly: ends at the next renewal, no payments, no minimum term', async () => {
    await onMo(
      async () => {
        expect(await quoted()).toEqual({ membershipId: ID.membership, canCancel: true, billing: 'yearly', endsOn: '2027-11-01', paymentsLeft: [], minimumTerm: null, blocked: null })
      },
      dated('2026-11-01', '2027-11-01', { yearly: true })
    )
  })
})

describe("the press (R1, R7): W40's cancel on the customer channel, with the figures the customer was shown", () => {
  it("Mo cancels: the last day written, the audit row Mo's own, Stripe's cancel_at set to 10 December's renewal moment (W92fg-s3; W40 sent London midnight) with no proration; her email written in M1's transaction, made due and sent once Stripe has done it; the same press again changes nothing more", async () => {
    await onMo(async (stripe) => {
      const key = crypto.randomUUID()
      const shown = figuresOf(await quoted())
      const answer = await cancel(shown, { key })
      expect(answer.status).toBe(200)
      expect(customerMembershipCancelOutputSchema.parse(answer.body.data)).toEqual({ membershipId: ID.membership, endsOn: '2026-12-10', confirming: null })
      expect(await lastDay()).toBe('2026-12-09')
      expect(updates(stripe).map((one) => [one.params, one.idempotencyKey])).toEqual([[{ id: MO_SUBSCRIPTION, cancel_at: ENDS, proration_behavior: 'none' }, expect.stringMatching(/:cancel-at$/)]])
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
      const [scheduled] = await audited(CANCEL_SCHEDULED_ACTION)
      expect(scheduled).toMatchObject({ actor_type: 'customer', actor_id: ID.member, details: { channel: 'customer', cancelAt: ENDS, endDate: '2026-12-10', cancelEffectiveDate: { before: null, after: '2026-12-09' } } })
      expect((await audited(STEP_LEFT_ACTION)).map((row) => [row.actor_type, row.details['state']])).toEqual([['customer', 'left'], ['customer', 'done']])

      const keys = [scheduledKey(key)]
      expect(await outbox()).toEqual([
        {
          key: keys[0],
          kind: 'membership_cancel_scheduled',
          recipient: 'mo@example.com',
          subject_id: ID.membership,
          order_id: null,
          details: { membership: { endsOn: '2026-12-10', lastDay: '2026-12-09', payments: [] } },
          attempts: 0,
          due: true,
          sent: false,
          skipped_reason: null,
          given_up: false,
          txn: expect.any(String),
        },
      ])
      expect(sends.asked).toEqual([{ keys, due: keys }])
      // Sent by the drain the route asks for: once.
      expect(await drainOutbox(db, sender, DRAIN, { filter: { keys }, limit: 5 })).toMatchObject({ claimed: 1, sent: 1 })
      expect(sent.map((one) => [one.key, one.to, one.subject])).toEqual([[keys[0], 'mo@example.com', 'Your membership is set to end']])

      // The same press again (its key, its figures): the first answer; nothing more written, sent or asked of Stripe.
      const again = await cancel(shown, { key })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, true, answer.body.data])
      expect([(await outbox()).length, updates(stripe).length, sends.asked.length, (await audited(CANCEL_SCHEDULED_ACTION)).length]).toEqual([1, 1, 1, 1])
    })
  })

  it("Mo keeps it: the last day cleared, Stripe's cancel_at cleared, the keep's own email; she can cancel again after", async () => {
    await onMo(async (stripe) => {
      expect((await cancelAsShown()).status).toBe(200)
      const key = crypto.randomUUID()
      const kept = await keep({ key })
      expect(kept.status).toBe(200)
      expect(customerMembershipKeepOutputSchema.parse(kept.body.data)).toEqual({ membershipId: ID.membership, confirming: null })
      expect(await lastDay()).toBeNull()
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBeNull()
      expect(updates(stripe).map((one) => one.params)).toEqual([
        { id: MO_SUBSCRIPTION, cancel_at: ENDS, proration_behavior: 'none' },
        { id: MO_SUBSCRIPTION, cancel_at: '', proration_behavior: 'none' },
      ])
      expect((await audited(CANCEL_UNDONE_ACTION))[0]).toMatchObject({ actor_type: 'customer', actor_id: ID.member, details: { channel: 'customer', cancelAt: null } })
      const undone = (await outbox()).find((row) => row.kind === 'membership_cancel_undone')
      expect(undone).toMatchObject({ key: undoneKey(key), recipient: 'mo@example.com', details: {}, due: true })
      expect(sends.asked.at(-1)).toEqual({ keys: [undoneKey(key)], due: [undoneKey(key)] })
      expect((await cancelAsShown()).body.data).toMatchObject({ endsOn: '2026-12-10', confirming: null })
      expect(await lastDay()).toBe('2026-12-09')
    })
  })

  it('inside the minimum term: the cancel ends 25 December, and its email keeps the payment the customer confirmed', async () => {
    await onMo(
      async (stripe) => {
        const key = crypto.randomUUID()
        expect((await cancelAsShown({ key })).body.data).toEqual({ membershipId: ID.membership, endsOn: '2026-12-25', confirming: null })
        // W92fg-s3: at the 25 December renewal moment (W40: that day's London midnight, and the 25 November renewal prorated).
        expect(updates(stripe)[0]?.params).toEqual({ id: MO_SUBSCRIPTION, cancel_at: seconds('2026-12-25T09:00:00Z'), proration_behavior: 'none' })
        expect((await outbox())[0]?.details).toEqual({ membership: { endsOn: '2026-12-25', lastDay: '2026-12-24', payments: [{ on: '2026-11-25', amount: '40.00' }] } })
      },
      dated('2026-10-25', '2026-11-25')
    )
  })

  it('a membership with no subscription: M1 only (W40), and the email is sent at once', async () => {
    await onMo(
      async (stripe) => {
        const key = crypto.randomUUID()
        expect((await cancelAsShown({ key })).body.data).toEqual({ membershipId: ID.membership, endsOn: '2026-12-10', confirming: null })
        expect(stripe.calls).toEqual([])
        expect(sends.asked).toEqual([{ keys: [scheduledKey(key)], due: [scheduledKey(key)] }])
        expect((await drainAll()).sent).toBe(1)
      },
      set('UPDATE customer_memberships SET stripe_subscription_id = NULL WHERE id = $1')
    )
  })

  it("R1: the customer is the token's, never the body's: a body naming anyone is refused by the route, before anything", async () => {
    await onMo(async (stripe) => {
      const before = await snapshot(stripe)
      const named = await call(cancelRoute, 'POST', 'cancel', { confirmed: { endsOn: '2026-12-10', paymentsLeft: [] }, customerId: ID.customer }, { key: crypto.randomUUID() })
      expect([named.status, named.body.error?.code]).toEqual([400, 'VALIDATION'])
      const keepNamed = await call(keepRoute, 'POST', 'keep', { customerId: ID.member }, { key: crypto.randomUUID() })
      expect([keepNamed.status, keepNamed.body.error?.code]).toEqual([400, 'VALIDATION'])
      expect(await snapshot(stripe)).toEqual(before)
    })
  })
})

describe('R7: the press sends the figures it was shown; a change is refused with the new figures, nothing written', () => {
  it('no figures at all: refused, with the quote as it stands', async () => {
    await onMo(async (stripe) => {
      const before = await snapshot(stripe)
      const answer = await cancel(undefined)
      expect(refusal(answer)).toEqual(blocked('figures_changed', WORDS.figuresChanged))
      expect(answer.body.error?.details?.quote).toEqual(await quoted())
      expect(await snapshot(stripe)).toEqual(before)
      expect(sends.asked).toEqual([])
    })
  })

  it("the plan's price changed since the quote: refused, the new quote attached (£45), nothing written; the press with the new figures goes through", async () => {
    await onMo(
      async (stripe) => {
        const shown = await quoted()
        expect(shown.paymentsLeft).toEqual([{ on: '2026-11-25', amount: '40.00' }])
        await db.query("UPDATE membership_plans SET price_monthly = '45.00' WHERE id = $1", [ID.plan])
        const before = await snapshot(stripe)
        const answer = await cancel(figuresOf(shown))
        expect(refusal(answer)).toEqual(blocked('figures_changed', WORDS.figuresChanged))
        expect(answer.body.error?.details?.quote).toMatchObject({ canCancel: true, endsOn: '2026-12-25', paymentsLeft: [{ on: '2026-11-25', amount: '45.00' }] })
        expect(await snapshot(stripe)).toEqual(before)
        const quoteNow = customerMembershipCancelQuoteSchema.parse(answer.body.error?.details?.quote)
        expect((await cancel(figuresOf(quoteNow))).body.data).toMatchObject({ endsOn: '2026-12-25' })
      },
      dated('2026-10-25', '2026-11-25')
    )
  })

  it("the end moved since the quote (Stripe's renewal moved the next payment on, the webhook's own function): refused with the new end", async () => {
    await onMo(async (stripe) => {
      const shown = await quoted()
      // W92fg-s3: Stripe's period moves on with the renewal, as the webhook's own function moves the row.
      stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: seconds('2027-01-10T09:00:00Z') })
      await db.query('SELECT membership_mark_paid($1, $2::timestamptz)', [MO_SUBSCRIPTION, '2027-01-10T09:00:00.000Z'])
      const before = await snapshot(stripe)
      const answer = await cancel(figuresOf(shown))
      expect(refusal(answer)).toEqual(blocked('figures_changed', WORDS.figuresChanged))
      expect(answer.body.error?.details?.quote).toMatchObject({ endsOn: '2027-01-10', paymentsLeft: [] })
      expect(await snapshot(stripe)).toEqual(before)
    })
  })

  it('any other difference is refused too: another day, a payment left out, a payment added, another amount', async () => {
    await onMo(
      async (stripe) => {
        const shown = figuresOf(await quoted())
        const before = await snapshot(stripe)
        for (const confirmed of [
          { ...shown, endsOn: '2026-12-26' },
          { ...shown, paymentsLeft: [] },
          { ...shown, paymentsLeft: [...shown.paymentsLeft, { on: '2026-12-25', amount: '40.00' }] },
          { ...shown, paymentsLeft: [{ on: '2026-11-25', amount: '40' }] },
          { ...shown, paymentsLeft: [{ on: '2026-11-26', amount: '40.00' }] },
        ]) {
          expect(refusal(await cancel(confirmed)), JSON.stringify(confirmed)).toEqual(blocked('figures_changed', WORDS.figuresChanged))
        }
        expect(await snapshot(stripe)).toEqual(before)
        expect((await cancel(shown)).status).toBe(200)
      },
      dated('2026-10-25', '2026-11-25')
    )
  })
})

describe("R1: another customer's membership, one not there, and one an unpaid checkout holds, read as not there in the same words", () => {
  it("Sam asks about Mo's membership: not found, as one that doesn't exist; nothing written, Stripe not asked", async () => {
    await onMo(async (stripe) => {
      const before = await snapshot(stripe)
      const notFound = { status: 404, code: 'NOT_FOUND', reason: 'membership_not_found', words: WORDS.notFound }
      expect(refusal(await quote({ as: SAM }))).toEqual(notFound)
      expect(refusal(await cancel({ endsOn: '2026-12-10', paymentsLeft: [] }, { as: SAM }))).toEqual(notFound)
      expect(refusal(await keep({ as: SAM }))).toEqual(notFound)
      const nowhere = crypto.randomUUID()
      expect(refusal(await quote({ membershipId: nowhere }))).toEqual(notFound)
      expect(refusal(await cancel({ endsOn: '2026-12-10', paymentsLeft: [] }, { membershipId: nowhere }))).toEqual(notFound)
      expect(refusal(await keep({ membershipId: nowhere }))).toEqual(notFound)
      expect(await snapshot(stripe)).toEqual(before)
      expect(stripe.calls).toEqual([])
      // Not signed in, or signed in with no customer: refused before the membership is read.
      expect((await quote({ as: null })).status).toBe(401)
      expect((await keep({ as: null })).status).toBe(401)
      expect((await quote({ as: '33000000-0000-4000-8000-00000000f3ff' })).status).toBe(403)
      expect(await snapshot(stripe)).toEqual(before)
    })
  })

  it('WQ103: a membership an unpaid checkout holds (T1 writes it active with no subscription yet) is not found; once the order is paid it is there', async () => {
    let checkout = ''
    await onMo(
      async (stripe) => {
        const before = await snapshot(stripe)
        const notFound = { status: 404, code: 'NOT_FOUND', reason: 'membership_not_found', words: WORDS.notFound }
        expect(refusal(await quote())).toEqual(notFound)
        expect(refusal(await cancel({ endsOn: '2026-12-10', paymentsLeft: [] }))).toEqual(notFound)
        expect(await snapshot(stripe)).toEqual(before)
        // W92fg-fixes (the W92g report's noticed 4): staff are refused it too, in a staff sentence; nothing written.
        const heldUnpaid = { reason: 'held_unpaid', message: MEMBERSHIP_CANCEL_NEW_WORDS.heldUnpaid }
        for (const route of ['cancel', 'undo-cancel'] as const) {
          const staff = await staffPress(route)
          expect([staff.status, staff.body.error?.code, staff.body.error?.message]).toEqual([409, 'CONFLICT', MEMBERSHIP_CANCEL_NEW_WORDS.heldUnpaid])
          expect(staff.body.error?.details).toEqual({ ...heldUnpaid, action: route === 'cancel' ? 'cancel' : 'undo_cancel' })
        }
        expect(await snapshot(stripe)).toEqual(before)
        expect(stripe.calls).toEqual([])
        await db.query("UPDATE orders SET payment_status = 'failed' WHERE id = $1", [checkout])
        expect(refusal(await quote())).toEqual(notFound)
        await db.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [checkout])
        expect((await quoted()).canCancel).toBe(true)
      },
      async (seedDb) => {
        checkout = await insert(seedDb, 'orders', { customer_id: ID.member, payment_status: 'pending', order_source: 'online', order_total: '40.00' })
        const line = await insert(seedDb, 'order_line_items', { order_id: checkout, quantity: 1, item_type: 'membership', unit_price: '40.00', line_total: '40.00' })
        await seedDb.query('UPDATE customer_memberships SET order_line_item_id = $1 WHERE id = $2', [line, ID.membership])
      }
    )
  })
})

describe("R8: each of W40's refusals in the website's words, on the quote (`blocked`) and the press; nothing changed", () => {
  const cannot = async (stripe: FakeStripe, reason: string, words: string, press: 'cancel' | 'keep' | 'both' = 'cancel') => {
    const before = await snapshot(stripe)
    if (press !== 'keep') {
      expect(await quoted()).toMatchObject({ canCancel: false, endsOn: null, paymentsLeft: [], blocked: { reason, message: words } })
      expect(refusal(await cancel({ endsOn: '2026-12-10', paymentsLeft: [] })), reason).toEqual(blocked(reason, words))
    }
    if (press !== 'cancel') expect(refusal(await keep()), reason).toEqual(blocked(reason, words))
    expect(await snapshot(stripe)).toEqual(before)
  }

  it('not active (failing a payment, paused or ended), for both presses', async () => {
    for (const status of ['past_due', 'paused', 'cancelled']) {
      await onMo((stripe) => cannot(stripe, 'not_active', WORDS.notActive, 'both'), set(`UPDATE customer_memberships SET subscription_status = '${status}', cancel_effective_date = '2026-12-09' WHERE id = $1`))
    }
  })

  it('already set to end; a payment date change in progress (for both); no next payment date; the renewal due today', async () => {
    await onMo((stripe) => cannot(stripe, 'already_cancelling', WORDS.alreadyCancelling), set("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1"))
    const changing: Prepare = async (seedDb) =>
      void (await insert(seedDb, 'membership_payment_date_changes', { membership_id: ID.membership, old_renewal_date: '2026-12-10', new_renewal_date: '2026-12-15', extra_days: 5, amount_charged: '6.50', staff_id: ID.staff, status: 'pending' }))
    await onMo((stripe) => cannot(stripe, 'payment_date_changing', WORDS.paymentDateChanging), changing)
    await onMo(
      (stripe) => cannot(stripe, 'payment_date_changing', WORDS.paymentDateChanging, 'keep'),
      async (seedDb, stripe) => {
        await changing(seedDb, stripe)
        await seedDb.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      }
    )
    await onMo((stripe) => cannot(stripe, 'no_renewal_date', WORDS.noRenewalDate), set('UPDATE customer_memberships SET next_renewal_date = NULL WHERE id = $1'))
    await onMo(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'))
      await cannot(stripe, 'renewal_due_today', WORDS.renewalDueToday)
    })
  })

  it('nothing to keep: not set to end, or its last day has passed', async () => {
    await onMo((stripe) => cannot(stripe, 'not_cancelling', WORDS.notCancelling, 'keep'))
    await onMo((stripe) => cannot(stripe, 'not_cancelling', WORDS.notCancelling, 'keep'), set("UPDATE customer_memberships SET cancel_effective_date = '2026-11-09', stripe_subscription_id = NULL WHERE id = $1"))
  })

  it("still being sent: a keep with no clear answer from Stripe holds the membership for the press's window; the quote and both presses say so; past it, they go", async () => {
    await onMo(async (stripe) => {
      expect((await cancelAsShown()).status).toBe(200)
      stripe.failNext('subscriptions.update', noAnswer())
      expect((await keep()).body.data).toEqual({ membershipId: ID.membership, confirming: { message: WORDS.confirming } })
      await cannot(stripe, 'still_sending', WORDS.stillSending)
      pastTheWindow()
      await reconcileNow(stripe)
      expect((await quoted()).canCancel).toBe(true)
    })
  })

  it("Stripe refuses: the change is put back, and the customer is told in the website's words, never Stripe's", async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      const refused = await cancelAsShown()
      expect(refusal(refused)).toEqual(blocked('stripe_refused', WORDS.stripeRefusedCancel))
      expect(JSON.stringify(refused.body)).not.toContain('cannot be updated')
      expect(await lastDay()).toBeNull()
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBeNull()

      expect((await cancelAsShown()).status).toBe(200)
      stripe.failNext('subscriptions.update', no())
      const notKept = await keep()
      expect(refusal(notKept)).toEqual(blocked('stripe_refused', WORDS.stripeRefusedKeep))
      expect(JSON.stringify(notKept.body)).not.toContain('cannot be updated')
      expect(await lastDay()).toBe('2026-12-09')
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
    })
  })

  it('each reason has its own words, every one curly and none a staff sentence; a reason with none gets the fallback', () => {
    const all = Object.values(WORDS)
    expect(new Set(all).size).toBe(all.length)
    for (const words of all) {
      expect(words).not.toContain("'")
      expect(words).not.toMatch(/Stripe|Issue refunds|subscription|reconcile/)
    }
    expect(membershipRefusalWords('permission_denied', 'cancel')).toBe(WORDS.fallback)
    expect(membershipRefusalWords('toString', 'cancel')).toBe(WORDS.fallback)
  })
})

describe('W92fg-fixes (the W92fg review S1): a press the database rolls back is a definite refusal, so the page lets its key go', () => {
  /** The website's own reading of an answer, and its press keys, as useAccountPress keeps them. */
  const asThePageReadsIt = (answer: Answer, schema: Parameters<typeof readAccountWrite>[2]) => {
    const read = readAccountWrite(answer.status, answer.body, schema)
    return { kind: read.kind, letsKeyGo: letsKeyGo(read), words: read.kind === 'refused' ? read.message : null, reason: read.kind === 'refused' ? read.reason : null }
  }
  const tryAgain = { kind: 'refused', letsKeyGo: true, words: WORDS.tryAgain, reason: 'try_again' }

  it("Cancel membership: M1's write refused (rolled back) answers `try_again` in the website's words, nothing written or sent; the page lets the key go, and its next press (a new key) cancels", async () => {
    await onMo(async (stripe) => {
      const confirmed = figuresOf(await quoted())
      const keys = new PressKeys()
      const pressName = `cancel:membership:${ID.membership}`
      const key = keys.keyFor(pressName, JSON.stringify(confirmed))
      const before = await snapshot(stripe)
      const first = await whileFailing(db, { table: 'customer_memberships', event: 'UPDATE', when: 'true' }, () => cancel(confirmed, { key }))
      expect(refusal(first)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await snapshot(stripe)).toEqual(before)
      expect(sends.asked).toEqual([])
      const read = asThePageReadsIt(first, customerMembershipCancelOutputSchema)
      expect(read).toEqual(tryAgain)
      keys.answered(pressName)
      const next = keys.keyFor(pressName, JSON.stringify(confirmed))
      expect(next).not.toBe(key)
      const again = await cancel(confirmed, { key: next })
      expect([again.status, again.replayed, again.body.data]).toEqual([200, false, { membershipId: ID.membership, endsOn: '2026-12-10', confirming: null }])
      expect(await lastDay()).toBe('2026-12-09')
      expect((await outbox()).map((row) => row.key)).toEqual([scheduledKey(next)])
    })
  })

  it("Keep my membership: the same: `try_again`, the cancel still standing, no email; the next press (a new key) keeps it", async () => {
    await onMo(async (stripe) => {
      expect((await cancelAsShown()).status).toBe(200)
      const before = await snapshot(stripe)
      const first = await whileFailing(db, { table: 'customer_memberships', event: 'UPDATE', when: 'NEW.cancel_effective_date IS NULL' }, () => keep())
      expect(refusal(first)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(asThePageReadsIt(first, customerMembershipKeepOutputSchema)).toEqual(tryAgain)
      expect(await snapshot(stripe)).toEqual(before)
      expect((await outbox()).filter((row) => row.kind === 'membership_cancel_undone')).toEqual([])
      const key = crypto.randomUUID()
      expect((await keep({ key })).body.data).toEqual({ membershipId: ID.membership, confirming: null })
      expect(await lastDay()).toBeNull()
      expect((await outbox()).filter((row) => row.kind === 'membership_cancel_undone').map((row) => row.key)).toEqual([undoneKey(key)])
    })
  })

  it('a failure after M1 committed stays no answer (500, no reason; the page keeps the key): Stripe refused the cancel and putting it back failed, so the cancel still stands here', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      const key = crypto.randomUUID()
      const answer = await whileFailing(db, { table: 'customer_memberships', event: 'UPDATE', when: 'NEW.cancel_effective_date IS NULL' }, () => cancelAsShown({ key }))
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([500, 'INTERNAL', undefined])
      expect(asThePageReadsIt(answer, customerMembershipCancelOutputSchema)).toEqual({ kind: 'no_answer', letsKeyGo: false, words: null, reason: null })
      // M1 committed: the last day and its email row stand (the email is ended once due if the cancel doesn't stand then).
      expect(await lastDay()).toBe('2026-12-09')
      expect((await outbox()).map((row) => row.key)).toEqual([scheduledKey(key)])
      expect(await audited(CANCEL_PUT_BACK_ACTION)).toEqual([])
    })
  })

  /**
   * `db` for one press, M1's transaction (the one that locks the membership and writes) answering as `how` says: ended
   * by a deadlock once or twice (Postgres's 40P01, as client.ts reports it), or committed with its COMMIT unanswered.
   * W92fg-s3: the press's first transaction to lock the membership is its read before Stripe, which writes nothing; M1
   * is every one after it. W92fg2 (F-2): `read_commit_unknown`, that read's COMMIT unanswered instead.
   */
  function m1Answers(inner: Db, how: 'deadlock_once' | 'deadlock_twice' | 'commit_unknown' | 'read_commit_unknown'): Db {
    let locking = 0
    let m1s = 0
    const locks = (sql: string) => /FROM customer_memberships WHERE id = \$1::uuid FOR NO KEY UPDATE/.test(sql)
    return new Proxy(inner, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
        return async <R>(fn: (tx: Tx) => Promise<R>) => {
          let thisLocks = false
          let thisIsM1 = false
          let thisIsRead = false
          const result = await target.transaction((tx) =>
            fn(
              new Proxy(tx, {
                get(t, p, r) {
                  if (p !== 'query') return Reflect.get(t, p, r) as unknown
                  return async (sql: string, params?: readonly SqlParam[]) => {
                    if (locks(sql) && !thisLocks) {
                      thisLocks = true
                      locking += 1
                      thisIsRead = locking === 1
                      if (locking > 1) {
                        thisIsM1 = true
                        m1s += 1
                        const deadlocks = how === 'deadlock_once' ? 1 : how === 'deadlock_twice' ? 2 : 0
                        if (m1s <= deadlocks) throw new DbTimeoutError('The database took too long to respond.', '40P01: deadlock detected')
                      }
                    }
                    return t.query(sql, params)
                  }
                },
              })
            )
          )
          if (how === 'commit_unknown' && thisIsM1 && m1s === 1) throw new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
          if (how === 'read_commit_unknown' && thisIsRead) throw new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
          return result
        }
      },
    })
  }

  it("W92fg2 (F-2): the read before Stripe with its COMMIT unanswered (it writes nothing) is a definite refusal: `try_again`, Stripe not asked, nothing written or sent; the page lets the key go, and its next press (a new key) cancels", async () => {
    await onMo(async (stripe) => {
      const confirmed = figuresOf(await quoted())
      const asked = stripe.calls.length
      const before = await snapshot(stripe)
      holder.db = m1Answers(db, 'read_commit_unknown')
      let answer: Answer
      try {
        answer = await cancel(confirmed)
      } finally {
        holder.db = db
      }
      expect(refusal(answer)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(asThePageReadsIt(answer, customerMembershipCancelOutputSchema)).toEqual(tryAgain)
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await snapshot(stripe)).toEqual(before)
      expect(sends.asked).toEqual([])
      const again = await cancel(confirmed)
      expect([again.status, again.replayed, again.body.data]).toEqual([200, false, { membershipId: ID.membership, endsOn: '2026-12-10', confirming: null }])
      expect(await lastDay()).toBe('2026-12-09')
    })
  })

  it("W92fg2 (F-2): staff's cancel the same: the read before Stripe with its COMMIT unanswered is a definite 409 `try_again` in staff's words (the staff app reads it as a refusal, so its next press has a new key), Stripe not asked, nothing written", async () => {
    await onMo(async (stripe) => {
      const asked = stripe.calls.length
      const before = await snapshot(stripe)
      holder.db = m1Answers(db, 'read_commit_unknown')
      let answer: Answer
      try {
        answer = await staffPress('cancel')
      } finally {
        holder.db = db
      }
      const words = MEMBERSHIP_CANCEL_NEW_WORDS.nothingChanged
      expect([answer.status, answer.body.error?.code, answer.body.error?.message, answer.body.error?.details]).toEqual([409, 'CONFLICT', words, { reason: 'try_again', message: words, action: 'cancel' }])
      expect(words).toBe('Nothing was changed. Please try again.')
      expect(stripe.calls.slice(asked)).toEqual([])
      expect(await snapshot(stripe)).toEqual(before)
      const again = await staffPress('cancel')
      expect([again.status, again.replayed]).toEqual([200, false])
      expect(await lastDay()).toBe('2026-12-09')
    })
  })

  it("M1 ended by a deadlock once runs again and cancels (inC1's pattern); twice, `try_again`, nothing written", async () => {
    await onMo(async (stripe) => {
      const confirmed = figuresOf(await quoted())
      holder.db = m1Answers(db, 'deadlock_twice')
      let twice: Answer
      try {
        twice = await cancel(confirmed)
      } finally {
        holder.db = db
      }
      expect(refusal(twice)).toEqual(blocked('try_again', WORDS.tryAgain))
      expect(await lastDay()).toBeNull()
      expect(await outbox()).toEqual([])
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBeNull()
      holder.db = m1Answers(db, 'deadlock_once')
      let once: Answer
      try {
        once = await cancel(confirmed)
      } finally {
        holder.db = db
      }
      expect([once.status, once.body.data]).toEqual([200, { membershipId: ID.membership, endsOn: '2026-12-10', confirming: null }])
      expect(await lastDay()).toBe('2026-12-09')
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
    })
  })

  it("M1's COMMIT unanswered (it may have saved) stays no answer: 500 with no reason, the page keeps the key; never `try_again`", async () => {
    await onMo(async () => {
      const confirmed = figuresOf(await quoted())
      holder.db = m1Answers(db, 'commit_unknown')
      let answer: Answer
      try {
        answer = await cancel(confirmed)
      } finally {
        holder.db = db
      }
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([500, 'INTERNAL', undefined])
      expect(asThePageReadsIt(answer, customerMembershipCancelOutputSchema)).toEqual({ kind: 'no_answer', letsKeyGo: false, words: null, reason: null })
      // It committed, as such a COMMIT may have: the cancel stands here, its Stripe step left for reconcile.
      expect(await lastDay()).toBe('2026-12-09')
    })
  })

  it("staff's cancel and undo pass no `notWritten`: M1 rolled back is the database's own failure, as before", async () => {
    await onMo(async (stripe) => {
      const staff = { actor: { channel: 'staff' as const, id: ID.staff, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }
      const failed = await whileFailing(db, { table: 'customer_memberships', event: 'UPDATE', when: 'true' }, () => cancelMembership(db, ID.membership, staff).then(() => null, (err: unknown) => err))
      expect(failed).not.toBeInstanceOf(ApiError)
      expect(await lastDay()).toBeNull()
    })
  })
})

describe("an answer left for reconcile (Stripe's unclear answer): the change stands, the website is told so, the email waits for Stripe", () => {
  it('a cancel with no answer: `confirming` in its words; the email written in M1 and waiting, not sent by the route; held while the step is open, never counted as a try; sent once reconcile has finished it', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', noAnswer())
      const key = crypto.randomUUID()
      const answer = await cancelAsShown({ key })
      expect([answer.status, answer.body.data]).toEqual([200, { membershipId: ID.membership, endsOn: '2026-12-10', confirming: { message: WORDS.confirming } }])
      expect(await lastDay()).toBe('2026-12-09')
      expect(sends.asked).toEqual([])
      const [row] = await outbox()
      expect(row).toMatchObject({ key: scheduledKey(key), due: false, attempts: 0, sent: false })
      // Written by M1, in the transaction that wrote the cancel's own row.
      expect(row?.txn).toBe((await audited(CANCEL_SCHEDULED_ACTION))[0]?.txn)

      // Not due yet: the schedule doesn't take it.
      expect(await drainAll()).toMatchObject({ claimed: 0 })
      // Past its wait, with the step still open (Stripe still has no answer): held, uncounted.
      pastTheWindow()
      stripe.failNext('subscriptions.retrieve', noAnswer())
      await reconcileNow(stripe)
      expect(await drainAll()).toMatchObject({ claimed: 1, busy: 1, sent: 0, failed: 0 })
      expect((await outbox())[0]).toMatchObject({ attempts: 0, sent: false, skipped_reason: null, given_up: false })
      // Reconcile finishes the step; the next run sends the email.
      await reconcileNow(stripe)
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect(await drainAll()).toMatchObject({ claimed: 1, sent: 1 })
      expect(sent.map((one) => one.key)).toEqual([scheduledKey(key)])
    })
  })

  it("a keep with no answer: `confirming`; its email held while Stripe may still end the membership, never counted as a try; sent once reconcile has taken the end date off", async () => {
    await onMo(async (stripe) => {
      const cancelKey = crypto.randomUUID()
      expect((await cancelAsShown({ key: cancelKey })).status).toBe(200)
      expect(await drainAll()).toMatchObject({ claimed: 1, sent: 1 })
      const asked = sends.asked.length

      stripe.failNext('subscriptions.update', noAnswer())
      const key = crypto.randomUUID()
      expect((await keep({ key })).body.data).toEqual({ membershipId: ID.membership, confirming: { message: WORDS.confirming } })
      expect(await lastDay()).toBeNull()
      // Stripe still ends it on the day the cancel set.
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
      expect(sends.asked.slice(asked)).toEqual([])
      const [row] = (await outbox()).filter((one) => one.kind === 'membership_cancel_undone')
      expect(row).toMatchObject({ key: undoneKey(key), due: false, attempts: 0, sent: false })
      expect(row?.txn).toBe((await audited(CANCEL_UNDONE_ACTION))[0]?.txn)

      // Past its wait, with the keep still with Stripe: held, uncounted, nothing sent.
      pastTheWindow()
      stripe.failNext('subscriptions.retrieve', noAnswer())
      await reconcileNow(stripe)
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBe(ENDS)
      expect(await drainAll()).toMatchObject({ claimed: 1, busy: 1, sent: 0, failed: 0 })
      expect((await outbox()).find((one) => one.key === undoneKey(key))).toMatchObject({ attempts: 0, sent: false, skipped_reason: null, given_up: false })

      // Reconcile takes the end date off in Stripe; the next run sends the kept email.
      await reconcileNow(stripe)
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt).toBeNull()
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect(await drainAll()).toMatchObject({ claimed: 1, sent: 1 })
      expect(sent.map((one) => one.key)).toEqual([scheduledKey(cancelKey), undoneKey(key)])
    })
  })

  it('one Stripe then refuses for good is a line for a person: the email waits with it, never given up, however many runs', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', noAnswer())
      await cancelAsShown()
      pastTheWindow()
      stripe.failNext('subscriptions.update', no())
      expect((await reconcileNow(stripe)).items).toEqual([expect.objectContaining({ outcome: 'left', reason: 'step_refused' })])
      for (let run = 0; run < 8; run += 1) {
        vi.setSystemTime(Date.now() + 5 * 60_000)
        expect(await drainAll(), `run ${run}`).toMatchObject({ claimed: 1, busy: 1, sent: 0, failed: 0, givenUp: 0 })
      }
      expect((await outbox())[0]).toMatchObject({ attempts: 0, sent: false, given_up: false })
    })
  })

  it('the send took effect and its answer was lost: `confirming`; reconcile reads Stripe and finds it done; the email goes', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', { kind: 'lost_response' })
      expect((await cancelAsShown()).body.data).toMatchObject({ confirming: { message: WORDS.confirming } })
      pastTheWindow()
      await reconcileNow(stripe)
      expect(updates(stripe)).toHaveLength(1)
      expect((await drainAll()).sent).toBe(1)
    })
  })

  it("Stripe refused the cancel (put back): its email is ended with nothing sent once due; a keep after a cancel ends the cancel's email; a cancel after a keep ends the keep's", async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      const refusedKey = crypto.randomUUID()
      expect((await cancelAsShown({ key: refusedKey })).status).toBe(409)
      pastTheWindow()
      expect(await drainAll()).toMatchObject({ claimed: 1, skipped: 1, sent: 0 })
      expect((await outbox()).find((row) => row.key === scheduledKey(refusedKey))?.skipped_reason).toBe('not_cancelling')

      // An unclear cancel, then (past its window) a keep: the cancel's email is ended, the keep's sent.
      stripe.failNext('subscriptions.update', noAnswer())
      const cancelKey = crypto.randomUUID()
      await cancelAsShown({ key: cancelKey })
      pastTheWindow()
      await reconcileNow(stripe)
      const keepKey = crypto.randomUUID()
      expect((await keep({ key: keepKey })).status).toBe(200)
      await drainAll()
      const byKey = new Map((await outbox()).map((row) => [row.key, row]))
      expect(byKey.get(scheduledKey(cancelKey))).toMatchObject({ sent: false, skipped_reason: 'not_cancelling' })
      expect(byKey.get(undoneKey(keepKey))).toMatchObject({ sent: true })

      // A keep's email still owed when a new cancel lands is ended.
      const owed = await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE kind = 'membership_cancel_undone'")
      await db.query('UPDATE email_outbox SET sent_at = NULL, provider_id = NULL, next_attempt_at = now() WHERE key = $1', [owed[0]?.key])
      expect((await cancelAsShown()).status).toBe(200)
      await drainAll()
      expect((await outbox()).find((row) => row.key === undoneKey(keepKey))).toMatchObject({ sent: false, skipped_reason: 'not_kept' })
    })
  })
})

describe('the emails (drafts: no membership email is drawn)', () => {
  it('what they say: set to end, with no payments, with one, with two; kept, with the next payment', async () => {
    const scheduled = async (name: string, wanted: string[]) => {
      const key = crypto.randomUUID()
      expect((await cancelAsShown({ key })).status).toBe(200)
      const email = await emailOf(scheduledKey(key))
      preview(name, email)
      expect(email).toMatchObject({ to: 'mo@example.com', subject: 'Your membership is set to end', attachments: [] })
      expect(linesOf(email.text)).toEqual(wanted)
      return email
    }
    const intro = (endsOn: string) => [
      'https://paddock.test',
      'YOUR MEMBERSHIP IS SET TO END',
      `Hi Mo, your Core membership will end on ${endsOn}.`,
      'What happens now:',
    ]
    const after = (day: string) => [
      'You can use your credits until then.',
      `Bookings from ${day} will need paying for or cancelling.`,
      'Changed your mind? You can keep your membership any time before then, from your account.',
      'View your membership https://paddock.test/account/membership',
      ...FOOTER,
    ]
    await onMo(async () => {
      await scheduled('membership-ending-no-payments', [...intro('10 December 2026'), 'There are no more payments to make.', ...after('10 December')])
      const key = crypto.randomUUID()
      expect((await keep({ key })).status).toBe(200)
      const kept = await emailOf(undoneKey(key))
      preview('membership-kept', kept)
      expect(kept).toMatchObject({ to: 'mo@example.com', subject: 'Your membership is carrying on', attachments: [] })
      expect(linesOf(kept.text)).toEqual([
        'https://paddock.test',
        'YOUR MEMBERSHIP IS CARRYING ON',
        'Hi Mo, your Core membership is no longer set to end. It carries on as before.',
        'Your next payment:',
        '£40 on 10 December 2026',
        'View your membership https://paddock.test/account/membership',
        ...FOOTER,
      ])
    })
    await onMo(
      async () => {
        await scheduled('membership-ending-one-payment', [...intro('25 December 2026'), 'You have 1 more payment of £40 to make, on 25 November 2026.', ...after('25 December')])
      },
      dated('2026-10-25', '2026-11-25')
    )
    // W92fg-s3: moved to the 15th, it ends at Stripe's 15 January renewal (W40: 25 December, mid-period).
    await onMo(
      async () => {
        await scheduled('membership-ending-two-payments', [
          ...intro('15 January 2027'),
          'You have 2 more payments of £40 to make, on 15 November 2026 and 15 December 2026.',
          ...after('15 January'),
        ])
      },
      dated('2026-10-25', '2026-11-15', { moved: true })
    )
  })

  it('W142 (WQ524): a £0 plan inside its minimum term: no payments to make, and kept, no next payment', async () => {
    await onMo(
      async () => {
        await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = (SELECT plan_id FROM customer_memberships WHERE id = $1)', [ID.membership])
        const cancelKey = crypto.randomUUID()
        expect((await cancelAsShown({ key: cancelKey })).status).toBe(200)
        expect((await outbox())[0]?.details).toEqual({ membership: { endsOn: '2026-12-25', lastDay: '2026-12-24', payments: [{ on: '2026-11-25', amount: '0.00' }] } })
        const ending = linesOf((await emailOf(scheduledKey(cancelKey))).text)
        expect(ending).toContain('There are no more payments to make.')
        expect(ending.filter((line) => line.includes('£0'))).toEqual([])
        const keepKey = crypto.randomUUID()
        expect((await keep({ key: keepKey })).status).toBe(200)
        const kept = linesOf((await emailOf(undoneKey(keepKey))).text)
        expect(kept).toContain('Hi Mo, your Core membership is no longer set to end. It carries on as before.')
        expect(kept.filter((line) => line === 'Your next payment:' || line.includes('£0'))).toEqual([])
      },
      dated('2026-10-25', '2026-11-25')
    )
  })

  it("W40's rule writes none itself (only a caller's `written` hook does: the website's presses and, WQ211, staff's routes); a customer with no address gets none from either, and the change still goes", async () => {
    await onMo(async (stripe) => {
      const staff = { actor: { channel: 'staff' as const, id: ID.staff, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }
      await cancelMembership(db, ID.membership, staff)
      await undoMembershipCancel(db, ID.membership, staff)
      expect(await outbox()).toEqual([])
    })
    await onMo(
      async () => {
        expect((await cancelAsShown()).status).toBe(200)
        expect(await keep()).toMatchObject({ status: 200 })
        expect((await staffPress('cancel')).status).toBe(200)
        expect((await staffPress('undo-cancel')).status).toBe(200)
        expect(await lastDay()).toBeNull()
        expect(await outbox()).toEqual([])
        expect(sends.asked).toEqual([])
      },
      async (seedDb) => void (await seedDb.query("UPDATE customers SET email = '  ' WHERE id = $1", [ID.member]))
    )
  })
})

describe("WQ211 (W92fg-fixes): staff's cancel and undo send the member the website's two emails, through the same hook", () => {
  it("a staff cancel: one email per press, sent once Stripe has done it, saying what the customer's own would; the same press again writes and sends nothing more; staff's undo sends the kept email", async () => {
    await onMo(async (stripe) => {
      const key = crypto.randomUUID()
      const answer = await staffPress('cancel', key)
      expect([answer.status, answer.body.data?.['endDate']]).toEqual([200, '2026-12-10'])
      expect(await outbox()).toEqual([
        expect.objectContaining({
          key: scheduledKey(key),
          kind: 'membership_cancel_scheduled',
          recipient: 'mo@example.com',
          details: { membership: { endsOn: '2026-12-10', lastDay: '2026-12-09', payments: [] } },
          due: true,
          attempts: 0,
        }),
      ])
      expect((await audited(CANCEL_SCHEDULED_ACTION))[0]).toMatchObject({ actor_type: 'staff' })
      expect(sends.asked).toEqual([{ keys: [scheduledKey(key)], due: [scheduledKey(key)] }])
      const email = await emailOf(scheduledKey(key))
      expect([email.to, email.subject]).toEqual(['mo@example.com', 'Your membership is set to end'])
      expect(linesOf(email.text)).toContain('Hi Mo, your Core membership will end on 10 December 2026.')

      const again = await staffPress('cancel', key)
      expect([again.status, again.replayed]).toEqual([200, true])
      expect([(await outbox()).length, sends.asked.length, updates(stripe).length]).toEqual([1, 1, 1])

      const undoKey = crypto.randomUUID()
      expect((await staffPress('undo-cancel', undoKey)).status).toBe(200)
      expect((await outbox()).map((row) => [row.key, row.due])).toEqual([
        [scheduledKey(key), true],
        [undoneKey(undoKey), true],
      ])
      expect(sends.asked.at(-1)).toEqual({ keys: [undoneKey(undoKey)], due: [undoneKey(undoKey)] })
      expect(await drainAll()).toMatchObject({ claimed: 2, sent: 1, skipped: 1 })
      // The cancel was undone before its email went: ended, nothing sent; the kept email goes.
      expect(sent.map((one) => [one.key, one.subject])).toEqual([[undoneKey(undoKey), 'Your membership is carrying on']])
    })
  })

  it('inside the minimum term: the email keeps the payment still to take, as the website would have shown it', async () => {
    await onMo(
      async () => {
        const key = crypto.randomUUID()
        expect((await staffPress('cancel', key)).status).toBe(200)
        expect((await outbox())[0]?.details).toEqual({ membership: { endsOn: '2026-12-25', lastDay: '2026-12-24', payments: [{ on: '2026-11-25', amount: '40.00' }] } })
      },
      dated('2026-10-25', '2026-11-25')
    )
  })

  it("none for a change that didn't stand: Stripe refused staff's cancel (put back) or undo (put back): nothing sent by the route, and each row is ended once due with nothing sent", async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      const refusedCancel = crypto.randomUUID()
      expect((await staffPress('cancel', refusedCancel)).status).toBe(409)
      expect(await lastDay()).toBeNull()
      expect(sends.asked).toEqual([])
      // Ended once due (before a later cancel to the same day: the W92fg review's F4).
      pastTheWindow()
      expect(await drainAll()).toMatchObject({ claimed: 1, skipped: 1, sent: 0 })
      expect((await outbox()).find((row) => row.key === scheduledKey(refusedCancel))).toMatchObject({ sent: false, skipped_reason: 'not_cancelling' })

      expect((await staffPress('cancel')).status).toBe(200)
      stripe.failNext('subscriptions.update', no())
      const refusedUndo = crypto.randomUUID()
      expect((await staffPress('undo-cancel', refusedUndo)).status).toBe(409)
      expect(await lastDay()).toBe('2026-12-09')
      expect(sends.asked.flatMap((one) => one.keys)).not.toContain(undoneKey(refusedUndo))
      pastTheWindow()
      await drainAll()
      expect((await outbox()).find((row) => row.key === undoneKey(refusedUndo))).toMatchObject({ sent: false, skipped_reason: 'not_kept' })
      expect(sent.map((one) => one.subject)).toEqual(['Your membership is set to end'])
    })
  })

  it("Stripe's answer not clear on staff's cancel: the email, written in M1's transaction, waits for the automatic check, as the website's does", async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', noAnswer())
      const key = crypto.randomUUID()
      expect((await staffPress('cancel', key)).body.data?.['left']).toBeTruthy()
      expect(sends.asked).toEqual([])
      const [row] = await outbox()
      expect(row).toMatchObject({ key: scheduledKey(key), due: false })
      // Written by M1, in the transaction that wrote staff's cancel row (made due later, the row gets a new xmin).
      expect(row?.txn).toBe((await audited(CANCEL_SCHEDULED_ACTION))[0]?.txn)
      pastTheWindow()
      await reconcileNow(stripe)
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect(await drainAll()).toMatchObject({ claimed: 1, sent: 1 })
    })
  })
})

describe('the switch (L-A2): `customer_memberships` and staff\'s `membership_changes`', () => {
  it('off: the quote and both presses refused in the website\'s words before any key is claimed, naming the kinds off; nothing written; on, the same press goes', async () => {
    await onMo(async (stripe) => {
      const before = await snapshot(stripe)
      const shown = figuresOf(await quoted())
      const key = crypto.randomUUID()
      for (const [switchOn, kinds] of [
        ['membership_changes', ['customer_memberships']],
        ['customer_memberships', ['membership_changes']],
        ['', ['customer_memberships', 'membership_changes']],
        ['no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,customer_cancels,payment_date_changes,card_moves,customer_details', ['customer_memberships', 'membership_changes']],
      ] as const) {
        for (const answer of [await quote({ switchOn }), await cancel(shown, { switchOn, key }), await keep({ switchOn, key })]) {
          expect(refusal(answer), switchOn).toEqual({ status: 501, code: 'ACCOUNT_PATH_OFF', reason: 'switched_off', words: WORDS.switchedOff })
          expect(answer.body.error?.details?.kinds).toEqual(kinds)
        }
      }
      expect(await snapshot(stripe)).toEqual(before)
      expect(await db.query('SELECT key FROM api_idempotency')).toEqual([])
      expect((await cancel(shown, { key })).body.data).toMatchObject({ endsOn: '2026-12-10', confirming: null })
    })
  })
})

describe('no import circle through the outbox (as W92f)', () => {
  const runtimeImports = (relative: string): string[] => {
    const text = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
    return [...text.matchAll(/^import (?!type )(?:[^'"]*? from )?'([^']+)'/gm)].map((match) => match[1] as string)
  }

  it('the membership emails are written through membership-emails.ts, which imports nothing that can reach back; the cancel rule and its customer file import no outbox, composer or sender', () => {
    expect(runtimeImports('../email/membership-emails.ts')).toEqual(['server-only', './sql'])
    for (const file of ['../memberships/cancel.ts', './membership-cancel.ts']) {
      expect(runtimeImports(file).filter((name) => /email\/(outbox|compose|drain)$|server\/email\//.test(name)), file).toEqual([])
    }
    expect(runtimeImports('./membership-cancel.ts')).toContain('@/server/rules/email/membership-emails')
  })
})
