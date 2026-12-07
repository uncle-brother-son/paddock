import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as quoteRoute } from '@/app/api/v1/customer/memberships/[membershipId]/cancel/quote/route'
import { POST as cancelRoute } from '@/app/api/v1/customer/memberships/[membershipId]/cancel/route'
import { POST as staffCancelRoute } from '@/app/api/v1/staff/memberships/[membershipId]/cancel/route'
import { customerMembershipCancelQuoteSchema, customerMembershipRefusalSchema, type CustomerMembershipCancelFigures, type CustomerMembershipCancelQuote } from '@/contracts'
import type { Db } from '@/server/db'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, REPLAY_NOW, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { ID, MO_SUBSCRIPTION, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { CUSTOMER_MEMBERSHIP_WORDS } from '@/server/rules/customer/membership-words'
import type { StripeClient } from '@/server/stripe/client'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { CANCEL_PUT_BACK_ACTION, CANCEL_SCHEDULED_ACTION } from './cancel'
import { MEMBERSHIP_CANCEL_NEW_WORDS } from './failure-messages'
import { STEP_LEFT_ACTION, stepWhat } from './left'

// Brief W92fg-s3 (the W92fg review's S3): a cancelled membership with a subscription ends at one of Stripe's own
// renewal moments, as the Stripe test clock showed it must (briefs/W92fg-s3-report.md 1.2-1.4). Each case below is a
// clock case turned round: the row and the subscription as the clock had them when the member cancelled, and what the
// cancel must now say and send. W40 as it was sent London midnight of its end day, and Stripe prorated the renewal into
// the shortened period (A: £44.12 of a £45 renewal quoted in full; C1: one renewal of the two quoted, £44.97; D1: £30 of
// £45) or made a stray £0.03 draft (C2). Through the website's routes (the quote, the press) and staff's (the press), on
// the replay's live schema with the fake Stripe. Also: M1 holds the row to the subscription it read (a renewal between
// the read and M1, or a row that disagrees with Stripe, writes nothing), and a Stripe that can't be read writes nothing.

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
// The token here is the Supabase user's id (as customer/membership-cancel.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
// The routes' send, never made: the emails are customer/membership-cancel.test.ts's.
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

/** Mo (ID.member) signed in. */
const MO = '33000000-0000-4000-8000-00000000f3a2'
const MEMBER_STRIPE_CUSTOMER = 'cus_member'
const MONTHLY_PRICE = 'price_seed_monthly'
const YEARLY_PRICE = 'price_seed_yearly'
const STAFF_KEY = 'test-staff-api-key'
const KINDS_ON = 'membership_changes,customer_memberships'
const seconds = (iso: string): number => Date.parse(iso) / 1000

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${MO}'); SET ROLE paddock_worker;`)
})
afterAll(() => {
  replayStripe.current = null
  return environment.stop()
})

type Prepare = (seedDb: Db, stripe: FakeStripe) => Promise<void> | void

/** The replay's seed with Mo signed in and her membership as `prepare` leaves it; `work` at `at` (the replay's clock when not given). */
async function onMo(work: (stripe: FakeStripe) => Promise<void>, prepare: Prepare, at?: string): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92fg-s3 stripe moments',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
        await prepare(seedDb, stripe)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        if (at) vi.setSystemTime(new Date(at))
        try {
          await work(stripe)
        } finally {
          replayStripe.current = null
          vi.setSystemTime(new Date(REPLAY_NOW))
        }
      },
    },
    workerSide()
  )
}

/** A membership row and its subscription as Stripe has it (anchor and current period's end). */
type Shape = { start: string; next: string; billing: 'monthly' | 'yearly'; anchor: string; periodEnd: string; status?: 'trialing' }
const shaped =
  (shape: Shape): Prepare =>
  async (seedDb, stripe) => {
    await seedDb.query('UPDATE customer_memberships SET start_date = $1::date, next_renewal_date = $2::date, billing_frequency = $3, stripe_subscription_id = $4 WHERE id = $5', [
      shape.start,
      shape.next,
      shape.billing,
      MO_SUBSCRIPTION,
      ID.membership,
    ])
    stripe.addSubscription(MO_SUBSCRIPTION, MEMBER_STRIPE_CUSTOMER, shape.billing === 'yearly' ? YEARLY_PRICE : MONTHLY_PRICE)
    stripe.setSubscription(MO_SUBSCRIPTION, { anchor: seconds(shape.anchor), periodEnd: seconds(shape.periodEnd), ...(shape.status ? { status: shape.status } : {}) })
  }

/** Mo as the replay seeds her (started 10 January 2026, renewing on the 10th) with a subscription bought at 09:00 UTC. */
const MO_AS_SEEDED: Shape = { start: '2026-01-10', next: '2026-12-10', billing: 'monthly', anchor: '2026-01-10T09:00:00Z', periodEnd: '2026-12-10T09:00:00Z' }

type Answer = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> & { reason?: string; quote?: CustomerMembershipCancelQuote } } } }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function customerCall(route: unknown, method: 'GET' | 'POST', ending: string, body?: unknown): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch(KINDS_ON, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/memberships/${ID.membership}/${ending}`, {
        method,
        headers: { authorization: `Bearer ${MO}`, ...(method === 'POST' ? { 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ membershipId: ID.membership }) }
    )
    return { status: response.status, body: (await response.json()) as Answer['body'] }
  })
}
async function quoted(): Promise<CustomerMembershipCancelQuote> {
  const answer = await customerCall(quoteRoute, 'GET', 'cancel/quote')
  expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  return customerMembershipCancelQuoteSchema.parse(answer.body.data)
}
const figuresOf = (q: CustomerMembershipCancelQuote): CustomerMembershipCancelFigures => ({ endsOn: q.endsOn ?? '', paymentsLeft: q.paymentsLeft })
const customerCancel = (confirmed: CustomerMembershipCancelFigures) => customerCall(cancelRoute, 'POST', 'cancel', { confirmed })

async function staffCancel(): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  return withSwitch('membership_changes', async () => {
    const response = await staffCancelRoute(
      new Request(`https://worker.test/api/v1/staff/memberships/${ID.membership}/cancel`, {
        method: 'POST',
        headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ membershipId: ID.membership }) }
    )
    return { status: response.status, body: (await response.json()) as Answer['body'] }
  })
}

const lastDay = async () => (await db.query<{ ends: string | null }>('SELECT cancel_effective_date::text AS ends FROM customer_memberships WHERE id = $1', [ID.membership]))[0]?.ends ?? null
const audited = (action: string) => db.query<{ details: Record<string, unknown> }>('SELECT details FROM audit_log WHERE action = $1 ORDER BY at, ctid', [action])
const updates = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'subscriptions.update').map((call) => call.params)
const reads = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'subscriptions.retrieve').length
const cancelEmails = () => db.query<{ details: Record<string, unknown> }>("SELECT details FROM email_outbox WHERE kind = 'membership_cancel_scheduled' ORDER BY created_at, key")

/** Nothing a refused press may write: no last day, no cancel row, no step, no email, nothing sent to Stripe. */
async function nothingWritten(stripe: FakeStripe): Promise<void> {
  expect(await lastDay()).toBeNull()
  expect(await audited(CANCEL_SCHEDULED_ACTION)).toEqual([])
  expect(await audited(STEP_LEFT_ACTION)).toEqual([])
  expect(await cancelEmails()).toEqual([])
  expect(updates(stripe)).toEqual([])
  expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.cancelAt ?? null).toBeNull()
}

/**
 * The test clock's cases (briefs/W92fg-s3-report.md 1.2), as the membership row and the subscription were when the
 * member cancelled (`now`), and what the cancel must say and send. `was`: what W40 said and sent, and what Stripe took.
 */
type ClockCase = { name: string; now: string; shape: Shape; cancelAt: string; endsOn: string; lastDay: string; payments: string[]; was: string }
const CLOCK_CASES: ClockCase[] = [
  {
    name: 'A, an ordinary monthly inside its minimum term (bought 12 Jan 2027 13:05)',
    now: '2027-01-13T10:00:00Z',
    shape: { start: '2027-01-12', next: '2027-02-12', billing: 'monthly', anchor: '2027-01-12T13:05:00Z', periodEnd: '2027-02-12T13:05:00Z' },
    cancelAt: '2027-03-12T13:05:00Z',
    endsOn: '2027-03-12',
    lastDay: '2027-03-11',
    payments: ['2027-02-12'],
    was: 'W40 sent 12 Mar 00:00 and quoted £45 on 12 Feb; Stripe took £44.12 (a proration)',
  },
  {
    name: "C1, the review's case 1 (bought 1 May 2027 00:30 BST: anchor 30 Apr 23:30 UTC)",
    now: '2027-05-01T10:00:00Z',
    shape: { start: '2027-05-01', next: '2027-05-31', billing: 'monthly', anchor: '2027-04-30T23:30:00Z', periodEnd: '2027-05-30T23:30:00Z' },
    cancelAt: '2027-06-30T23:30:00Z',
    endsOn: '2027-07-01',
    lastDay: '2027-06-30',
    payments: ['2027-05-31'],
    was: 'W40 sent 30 Jun 23:00 and quoted 31 May and 30 Jun; Stripe took 31 May only, £44.97 (a proration)',
  },
  {
    name: "C2, the review's case 2 (bought 15 Sep 2027 00:30 BST, ending in GMT)",
    now: '2027-09-15T10:00:00Z',
    shape: { start: '2027-09-15', next: '2027-10-15', billing: 'monthly', anchor: '2027-09-14T23:30:00Z', periodEnd: '2027-10-14T23:30:00Z' },
    cancelAt: '2027-11-14T23:30:00Z',
    endsOn: '2027-11-14',
    lastDay: '2027-11-13',
    payments: ['2027-10-15'],
    was: 'W40 sent 15 Nov 00:00 GMT (last day 14 Nov); Stripe renewed into the last half hour: a £0.03 draft invoice',
  },
  {
    name: 'D1, moved by W41 to 20 Sep (trial_end at London midnight in summer: anchor 19 Sep 23:00 UTC) inside its minimum term',
    now: '2027-08-13T10:00:00Z',
    shape: { start: '2027-08-10', next: '2027-09-20', billing: 'monthly', anchor: '2027-09-19T23:00:00Z', periodEnd: '2027-09-19T23:00:00Z', status: 'trialing' },
    cancelAt: '2027-10-19T23:00:00Z',
    endsOn: '2027-10-20',
    lastDay: '2027-10-19',
    payments: ['2027-09-20'],
    was: 'W40 ended 10 Oct (start + 2 months) and quoted £45 on 20 Sep; Stripe took £30.00 (a proration). Q33 moves: ten days longer, in full',
  },
  {
    name: 'E, yearly in its first year (bought 20 Jan 2027 14:00)',
    now: '2027-01-21T10:00:00Z',
    shape: { start: '2027-01-20', next: '2028-01-20', billing: 'yearly', anchor: '2027-01-20T14:00:00Z', periodEnd: '2028-01-20T14:00:00Z' },
    cancelAt: '2028-01-20T14:00:00Z',
    endsOn: '2028-01-20',
    lastDay: '2028-01-19',
    payments: [],
    was: 'W40 sent 20 Jan 2028 00:00: the paid year cut 14 hours short, no money either way',
  },
  {
    name: 'F, an anchor on the 31st (bought 31 Jan 2027 13:00): Stripe renews on 28 Feb, then 31 Mar',
    now: '2027-02-01T10:00:00Z',
    shape: { start: '2027-01-31', next: '2027-02-28', billing: 'monthly', anchor: '2027-01-31T13:00:00Z', periodEnd: '2027-02-28T13:00:00Z' },
    cancelAt: '2027-03-31T13:00:00Z',
    endsOn: '2027-03-31',
    lastDay: '2027-03-30',
    payments: ['2027-02-28'],
    was: 'W40 sent 30 Mar 23:00 (London midnight, BST) and the 28 Feb renewal would have been prorated, as in A',
  },
]

describe("the test clock's cases, turned round: the cancel ends at Stripe's renewal moment, and says what Stripe will take", () => {
  it.each(CLOCK_CASES.map((c) => [c.name, c] as const))('%s: the website quotes it, and its press sends it', async (_name, c) => {
    await onMo(
      async (stripe) => {
        const quote = await quoted()
        expect({ endsOn: quote.endsOn, payments: quote.paymentsLeft.map((payment) => payment.on), blocked: quote.blocked }, c.was).toEqual({ endsOn: c.endsOn, payments: c.payments, blocked: null })
        expect(quote.paymentsLeft.every((payment) => payment.amount === '40.00')).toBe(true)
        const answer = await customerCancel(figuresOf(quote))
        expect(answer.status, JSON.stringify(answer.body)).toBe(200)
        expect(answer.body.data).toMatchObject({ endsOn: c.endsOn })
        expect(updates(stripe), c.was).toEqual([{ id: MO_SUBSCRIPTION, cancel_at: seconds(c.cancelAt), proration_behavior: 'none' }])
        expect(await lastDay()).toBe(c.lastDay)
        expect((await cancelEmails()).map((row) => row.details)).toEqual([{ membership: { endsOn: c.endsOn, lastDay: c.lastDay, payments: c.payments.map((on) => ({ on, amount: '40.00' })) } }])
      },
      shaped(c.shape),
      c.now
    )
  })

  it.each(CLOCK_CASES.map((c) => [c.name, c] as const))("%s: staff's press sends it too, and the cancel's audit row records it", async (_name, c) => {
    await onMo(
      async (stripe) => {
        const answer = await staffCancel()
        expect(answer.status, JSON.stringify(answer.body)).toBe(200)
        expect(answer.body.data).toMatchObject({ endDate: c.endsOn, membership: { cancel_effective_date: c.lastDay }, stripeUpdated: true })
        expect(updates(stripe), c.was).toEqual([{ id: MO_SUBSCRIPTION, cancel_at: seconds(c.cancelAt), proration_behavior: 'none' }])
        expect((await audited(CANCEL_SCHEDULED_ACTION)).map((row) => [row.details['cancelAt'], row.details['endDate']])).toEqual([[seconds(c.cancelAt), c.endsOn]])
      },
      shaped(c.shape),
      c.now
    )
  })
})

describe('M1 holds the row to the subscription it read before it: anything else writes nothing', () => {
  // Stripe's next renewal is 11 December in London; the membership says 10 December.
  const DIFFERS: Shape = { ...MO_AS_SEEDED, periodEnd: '2026-12-11T09:00:00Z' }

  it("the row's next renewal isn't Stripe's: staff are refused with both days, and nothing is written", async () => {
    await onMo(async (stripe) => {
      const answer = await staffCancel()
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([409, 'CONFLICT', 'stripe_dates_differ'])
      expect(answer.body.error?.message).toEqual(expect.stringContaining('10 Dec 2026'))
      expect(answer.body.error?.message).toEqual(expect.stringContaining('11 Dec 2026'))
      await nothingWritten(stripe)
    }, shaped(DIFFERS))
  })

  it("the same on the website: the quote can't cancel (in the website's words), and a press is refused as figures changed, with that quote", async () => {
    await onMo(async (stripe) => {
      const quote = await quoted()
      expect([quote.canCancel, quote.endsOn, quote.blocked?.reason]).toEqual([false, null, 'stripe_dates_differ'])
      const answer = await customerCancel({ endsOn: '2026-12-10', paymentsLeft: [] })
      expect([answer.status, answer.body.error?.details?.reason, answer.body.error?.details?.quote?.blocked?.reason]).toEqual([409, 'figures_changed', 'stripe_dates_differ'])
      expect(customerMembershipRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
      await nothingWritten(stripe)
    }, shaped(DIFFERS))
  })

  /** The fake as the route reaches it, with `gap` run once just after the first `subscriptions.retrieve` has answered. */
  function withGapAfterFirstRead(stripe: FakeStripe, gap: () => Promise<unknown>): StripeClient {
    let fired = false
    const real = stripe.subscriptions as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    const subscriptions = {
      ...real,
      retrieve: async (...args: unknown[]) => {
        const answer = await (real['retrieve'] as (...a: unknown[]) => Promise<unknown>)(...args)
        if (!fired) {
          fired = true
          await gap()
        }
        return answer
      },
    }
    return new Proxy(stripe, { get: (target, prop) => (prop === 'subscriptions' ? subscriptions : Reflect.get(target, prop)) }) as unknown as StripeClient
  }
  /** The 10 December renewal lands between the read and M1: Stripe's period moves on, and the webhook moves the row. */
  const renewedMeanwhile = (stripe: FakeStripe) => async () => {
    stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: seconds('2027-01-10T09:00:00Z') })
    await db.query("UPDATE customer_memberships SET next_renewal_date = '2027-01-10' WHERE id = $1", [ID.membership])
  }

  it('a renewal between the read and M1: staff are refused, nothing is written; the next press reads again and goes through', async () => {
    await onMo(async (stripe) => {
      replayStripe.current = withGapAfterFirstRead(stripe, renewedMeanwhile(stripe))
      const answer = await staffCancel()
      expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'stripe_dates_differ'])
      await nothingWritten(stripe)
      replayStripe.current = stripe
      const again = await staffCancel()
      expect(again.status, JSON.stringify(again.body)).toBe(200)
      expect(again.body.data).toMatchObject({ endDate: '2027-01-10', membership: { cancel_effective_date: '2027-01-09' } })
      expect(updates(stripe)).toEqual([{ id: MO_SUBSCRIPTION, cancel_at: seconds('2027-01-10T09:00:00Z'), proration_behavior: 'none' }])
    }, shaped(MO_AS_SEEDED))
  })

  it('the same on the website: refused as figures changed, with the quote as it now stands; nothing is written', async () => {
    await onMo(async (stripe) => {
      const shown = figuresOf(await quoted())
      expect(shown).toEqual({ endsOn: '2026-12-10', paymentsLeft: [] })
      replayStripe.current = withGapAfterFirstRead(stripe, renewedMeanwhile(stripe))
      const answer = await customerCancel(shown)
      expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'figures_changed'])
      expect(answer.body.error?.details?.quote).toMatchObject({ canCancel: true, endsOn: '2027-01-10', paymentsLeft: [] })
      await nothingWritten(stripe)
    }, shaped(MO_AS_SEEDED))
  })

  // The row's day is Stripe's (10 December in London), but at 12:00 where the anchor renews at 09:00: a period shortened
  // or moved in Stripe by hand, say. No renewal moment can be worked out from the anchor, so nothing is guessed.
  it("Stripe's period end isn't one of the anchor's renewals: staff are refused (tell a manager), the quote can't cancel; nothing is written", async () => {
    await onMo(async (stripe) => {
      const answer = await staffCancel()
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([409, 'CONFLICT', 'stripe_dates_differ'])
      expect(answer.body.error?.message).toBe(MEMBERSHIP_CANCEL_NEW_WORDS.stripeDatesUnclear)
      await nothingWritten(stripe)
      const quote = await quoted()
      expect([quote.canCancel, quote.endsOn, quote.blocked?.reason]).toEqual([false, null, 'stripe_dates_differ'])
      expect(quote.blocked?.message).toBe(CUSTOMER_MEMBERSHIP_WORDS.stripeDatesDiffer)
    }, shaped({ ...MO_AS_SEEDED, periodEnd: '2026-12-10T12:00:00Z' }))
  })
})

// W40's step refused a subscription Stripe can't find for good, after M1 had written the cancel (then put it back). The
// read before M1 meets it first now, so it is refused in the step's own sentence with nothing written.
describe("Stripe can't find the subscription: refused before anything is written, in W40's step's words", () => {
  const missing = () => ({ kind: 'error' as const, error: fakeStripeErrors.missing('subscription') })

  it('staff: refused for good (stripe_refused), one read and nothing else; the website quote is blocked the same way', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.retrieve', missing())
      const answer = await staffCancel()
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([409, 'CONFLICT', 'stripe_refused'])
      expect(answer.body.error?.message).toBe(`Stripe can't find subscription ${MO_SUBSCRIPTION} with the key in use.`)
      expect(stripe.calls.map((call) => call.method)).toEqual(['subscriptions.retrieve'])
      await nothingWritten(stripe)
      expect(await audited(CANCEL_PUT_BACK_ACTION)).toEqual([])
      stripe.failNext('subscriptions.retrieve', missing())
      const quote = await quoted()
      expect([quote.canCancel, quote.endsOn, quote.blocked?.reason]).toEqual([false, null, 'stripe_refused'])
      expect(quote.blocked?.message).toBe(CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedCancel)
    }, shaped(MO_AS_SEEDED))
  })

  it("the website's press: refused for good in the website's words (never Stripe's, nor the subscription's id); nothing written", async () => {
    await onMo(async (stripe) => {
      const shown = figuresOf(await quoted())
      stripe.failNext('subscriptions.retrieve', missing())
      const answer = await customerCancel(shown)
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([409, 'CONFLICT', 'stripe_refused'])
      expect([answer.body.error?.message, answer.body.error?.details?.['message']]).toEqual([CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedCancel, CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedCancel])
      expect(JSON.stringify(answer.body)).not.toContain(MO_SUBSCRIPTION)
      expect(customerMembershipRefusalSchema.safeParse(answer.body.error?.details).success).toBe(true)
      expect(reads(stripe)).toBe(2)
      await nothingWritten(stripe)
    }, shaped(MO_AS_SEEDED))
  })
})

describe("Stripe can't be read before M1: nothing is written", () => {
  const unread = () => ({ kind: 'error' as const, error: fakeStripeErrors.server() })

  it('staff: refused in their words (a definite answer: the next press is a new one); nothing written, nothing sent', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.retrieve', unread())
      const answer = await staffCancel()
      expect([answer.status, answer.body.error?.code, answer.body.error?.details?.reason]).toEqual([409, 'CONFLICT', 'stripe_unread'])
      expect(reads(stripe)).toBe(1)
      await nothingWritten(stripe)
    }, shaped(MO_AS_SEEDED))
  })

  it("the website's press: try_again (nothing changed); its quote: can't cancel just now, in the website's words", async () => {
    await onMo(async (stripe) => {
      const shown = figuresOf(await quoted())
      stripe.failNext('subscriptions.retrieve', unread())
      const answer = await customerCancel(shown)
      expect([answer.status, answer.body.error?.details?.reason]).toEqual([409, 'try_again'])
      await nothingWritten(stripe)
      stripe.failNext('subscriptions.retrieve', unread())
      const quote = await quoted()
      expect([quote.canCancel, quote.endsOn, quote.blocked?.reason]).toEqual([false, null, 'stripe_unread'])
    }, shaped(MO_AS_SEEDED))
  })
})

// The stuck list's line for a cancel step left for reconcile (and the webhook's `step_last_day`) names the last day its
// `cancel_at` sets. W40's sum, London's date one second before it, held only for a London midnight: a renewal moment
// later in the day gave the end day itself.
describe("the last day a cancel step sets, on the stuck list (left.ts stepWhat): the webhook's sum, as the cancel's", () => {
  it.each([
    ["W40's London midnight, in winter", '2026-12-10T00:00:00Z', '2026-12-09'],
    ["W40's London midnight, in summer", '2027-06-30T23:00:00Z', '2027-06-30'],
    ['a renewal moment at 09:00 UTC (W40: 10 December)', '2026-12-10T09:00:00Z', '2026-12-09'],
    ['the band in summer, 00:30 on 1 July in London (case C1; W40: 1 July)', '2027-06-30T23:30:00Z', '2027-06-30'],
    ['the band in winter, 23:30 on 14 November in London (case C2; W40: 14 November)', '2027-11-14T23:30:00Z', '2027-11-13'],
  ])('%s', (_name, at, lastDay) => {
    expect(stepWhat({ kind: 'cancel_at', want: { cancelAt: Date.parse(at) / 1000 } })).toEqual({ what: 'cancel_date', lastDay })
  })
})
