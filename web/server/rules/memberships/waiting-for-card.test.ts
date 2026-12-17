import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { dispatchStripeEvent } from '@/app/api/stripe/webhook/dispatch'
import { POST as savedCardRoute } from '@/app/api/v1/staff/customers/[customerId]/saved-card/route'
import { POST as cancelRoute } from '@/app/api/v1/staff/memberships/[membershipId]/cancel/route'
import type { Db } from '@/server/db'
import { listCustomerMemberships } from '@/server/rules/customer/account-memberships'
import { cancelCustomerMembership, quoteCustomerMembershipCancel } from '@/server/rules/customer/membership-cancel'
import { SAVED_CARD_WORDS } from '@/server/rules/customers/failure-messages'
import { reconcile } from '@/server/rules/orders/reconcile'
import { insert } from '@/server/rules/testing/database'
import { ID, MO_SUBSCRIPTION, seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { invoiceEvent, subscriptionUpdatedEvent, webhookRpc } from '@/server/rules/testing/webhook'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { listMemberships } from './list'
import { MEMBERSHIP_CANCEL_NEW_WORDS, PAYMENT_RETRY_REFUSALS } from './failure-messages'
import { retryPaymentQuote } from './retry-payment'
import { firstPaymentRequest, NO_CARD_ENDED_ACTION, type FirstPayment } from './waiting-for-card'
import { FIRST_PAYMENT_ACTION, NO_CARD_ACTION } from './waiting-sql'

// Brief W110 item 2: a membership from Wix, waiting for a card. Mo's: it renews on 10 December 2026 for £40, and he has a credit
// booking on 15 December. Through the Worker's own routes and the schedule's reconcile, on the replay's live schema and the
// fake Stripe. What must hold:
//  - a card added before the 10th: one subscription, nothing taken, the first payment on the 10th, the same date here;
//  - a card added after it: the month that was due taken at once, and the membership paid up as a renewal leaves it;
//  - never two subscriptions, whatever Stripe answers or doesn't, and none without a press;
//  - no card by the 10th: past due and the booking to pay for, as a renewal that fails; ended three days later. No Stripe call;
//  - W110b: none of that while the Wix emails are off: the three days start once they are on and the 10th has come.
// The emails are on here unless a test says otherwise.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal())
})

const KEY = 'test-staff-api-key'
const MO_STRIPE = 'cus_member'
const PRICE = 'price_seed_monthly'
const CREDIT_SESSION = '10000000-0000-4000-8000-0000000110f6'
const ON = 'membership_changes,payment_date_changes,card_moves'
const at = (iso: string) => Date.parse(iso) / 1000
const RENEWS = at('2026-12-10T12:00:00Z')

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => {
  replayStripe.current = null
  vi.unstubAllEnvs()
  return environment.stop()
})

const turnEmails = (on: boolean, on_: Db = db) => on_.query('INSERT INTO email_settings (id, wix_emails) VALUES (true, $1::boolean) ON CONFLICT (id) DO UPDATE SET wix_emails = excluded.wix_emails', [on])

async function onASeed(work: (stripe: FakeStripe) => Promise<void>, prepare?: (seedDb: Db, stripe: FakeStripe) => Promise<unknown>): Promise<void> {
  await replay(
    environment,
    {
      name: 'w110 waiting for a card',
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query("UPDATE customer_memberships SET wix_order_id = 'wix-mo', credits_from = '2026-12-10', next_renewal_date = '2026-12-10' WHERE id = $1", [ID.membership])
        await turnEmails(true, seedDb)
        const slot = { start_time: '2026-12-15 10:00:00+00', end_time: '2026-12-15 11:00:00+00' }
        await insert(seedDb, 'sessions', { id: CREDIT_SESSION, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, ...slot })
        await insert(seedDb, 'bookings', { session_id: CREDIT_SESSION, customer_id: ID.member, party_size: 1, status: 'confirmed', price_paid: '0', redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, ...slot })
        await prepare?.(seedDb, stripe)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        vi.stubEnv('ORDER_SWITCH', ON)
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

type Answer = { status: number; data?: Record<string, unknown>; error?: { code: string; message: string; details?: { reason?: string } } }
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)

async function tap(stripe: FakeStripe, card: string): Promise<string> {
  const intent = await stripe.setupIntents.create({ customer: MO_STRIPE, payment_method_types: ['card_present'], usage: 'off_session' })
  stripe.completeReaderSetup(intent.id, { generatedCard: card })
  return intent.id
}
async function save(setupIntentId: string, key: string = crypto.randomUUID()): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  const response = await savedCardRoute(
    new Request(`https://worker.test/api/v1/staff/customers/${ID.member}/saved-card`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ setupIntentId }),
    }),
    { params: Promise.resolve({ customerId: ID.member }) }
  )
  return { status: response.status, ...((await response.json()) as object) }
}
const addCard = async (stripe: FakeStripe, card = 'pm_mos_card') => save(await tap(stripe, card))
async function cancel(): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000)
  const response = await cancelRoute(
    new Request(`https://worker.test/api/v1/staff/memberships/${ID.membership}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
      body: '{}',
    }),
    { params: Promise.resolve({ membershipId: ID.membership }) }
  )
  return { status: response.status, ...((await response.json()) as object) }
}

const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
const handle = (stripe: FakeStripe, event: Parameters<typeof dispatchStripeEvent>[0]) => dispatchStripeEvent(event, webhookRpc(db), stripe)
const row = async () =>
  (await db.query<{ status: string; renewal: string; last_day: string | null; sub: string | null }>('SELECT subscription_status AS status, next_renewal_date::text AS renewal, cancel_effective_date::text AS last_day, stripe_subscription_id AS sub FROM customer_memberships WHERE id = $1', [ID.membership]))[0]
const booking = async () => (await db.query<{ status: string; due: boolean }>('SELECT status, payment_due_by IS NOT NULL AS due FROM bookings WHERE session_id = $1', [CREDIT_SESSION]))[0]
const states = async () => (await db.query<{ state: string }>("SELECT details->>'state' AS state FROM audit_log WHERE action = $1 ORDER BY at, (details->>'state' <> 'started')", [FIRST_PAYMENT_ACTION])).map((one) => one.state)
const periods = async () => (await db.query<{ from: string; until: string }>('SELECT period_start::text AS from, period_end::text AS until FROM membership_credit_periods WHERE membership_id = $1 ORDER BY period_start', [ID.membership])).map((one) => [one.from, one.until])
const emails = async () => (await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE subject_id = $1 ORDER BY key', [ID.membership])).map((one) => one.key.split(':')[0])
const creates = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'subscriptions.create')
const params = (call: { params: unknown } | undefined) => (call?.params ?? {}) as Record<string, unknown>
const onlyMade = (stripe: FakeStripe): string => {
  expect(stripe.subscriptionsMade).toHaveLength(1)
  return stripe.subscriptionsMade[0] as string
}
const waitingShown = async () => (await listMemberships(db, {} as Parameters<typeof listMemberships>[1])).find((one) => one.id === ID.membership)?.waiting_for_card

const WAITING = { status: 'active', renewal: '2026-12-10', last_day: null, sub: null }

describe('a card added before the renewal date', () => {
  it('makes one subscription that takes nothing until noon on the renewal date, which stays as it was', async () => {
    await onASeed(async (stripe) => {
      const answer = await addCard(stripe)
      expect([answer.status, answer.data?.['membershipsMoved'], answer.data?.['membershipsToMove'], answer.data?.['membershipNotSetUp']]).toEqual([200, 1, 0, undefined])
      const sub = onlyMade(stripe)
      const [call] = creates(stripe)
      expect(params(call)).toMatchObject({ customer: MO_STRIPE, items: [{ price: PRICE }], default_payment_method: 'pm_mos_card', trial_end: RENEWS, off_session: true, payment_behavior: 'error_if_incomplete', metadata: { supabase_customer_id: ID.member, membership_plan_id: ID.plan, billing_frequency: 'monthly' } })
      expect(stripe.subscription(sub)).toMatchObject({ status: 'trialing', amountPaid: 0 })
      expect(stripe.subscriptionSettings(sub)).toMatchObject({ trialEnd: RENEWS, periodEnd: RENEWS, defaultPaymentMethod: 'pm_mos_card' })
      expect(await row()).toEqual({ ...WAITING, sub })
      expect(await states()).toEqual(['started', 'made'])
      expect(await waitingShown()).toBeNull()
      // Nothing more to do, then or on any later run.
      later(60)
      await reconcileNow(stripe)
      expect(creates(stripe)).toHaveLength(1)
      expect(await row()).toEqual({ ...WAITING, sub })
    })
  })

  it('from there it is a membership like any other: Stripe’s notices, the first payment and the next month’s credits', async () => {
    await onASeed(async (stripe) => {
      await addCard(stripe)
      const sub = onlyMade(stripe)
      // The £0 invoice it was made with, and the notice that it exists, change nothing.
      const first = stripe.latestInvoice(sub)
      expect((await handle(stripe, invoiceEvent('invoice.paid', sub, { id: first, periodEnd: RENEWS, billingReason: 'subscription_create' }))).outcome).toBe('ignored')
      await handle(stripe, subscriptionUpdatedEvent(sub, { cancelAt: null, periodEnd: RENEWS, status: 'trialing' }))
      expect(await row()).toEqual({ ...WAITING, sub })
      expect(await periods()).toEqual([['2026-11-10', '2026-12-09']])

      vi.setSystemTime(new Date('2026-12-10T13:05:00Z'))
      await reconcileNow(stripe)
      expect(await row()).toEqual({ ...WAITING, sub })
      stripe.startRenewal(sub)
      const paid = stripe.renewalPays(sub)
      const until = stripe.subscriptionSettings(sub)?.periodEnd as number
      expect((await handle(stripe, invoiceEvent('invoice.paid', sub, { id: paid.invoice, periodEnd: until, amountPaid: 4000 }))).detail).toMatchObject({ action: 'reactivated' })
      expect(await row()).toEqual({ ...WAITING, sub, renewal: '2027-01-10' })
      expect(await periods()).toEqual([['2026-11-10', '2026-12-09'], ['2026-12-10', '2027-01-09']])
      expect(await booking()).toEqual({ status: 'confirmed', due: false })
    })
  })

  it('a second card, once it is set up, moves the subscription as any other’s', async () => {
    await onASeed(async (stripe) => {
      await addCard(stripe)
      const sub = onlyMade(stripe)
      const answer = await addCard(stripe, 'pm_mos_second')
      expect([answer.data?.['membershipsMoved'], answer.data?.['membershipsToMove']]).toEqual([1, 0])
      expect(creates(stripe)).toHaveLength(1)
      expect(stripe.subscriptionSettings(sub)?.defaultPaymentMethod).toBe('pm_mos_second')
    })
  })

  it('a card already saved starts nothing by itself: only a press does', async () => {
    await onASeed(async (stripe) => {
      // Mo has pm_member saved from before the import.
      later(60)
      await reconcileNow(stripe)
      expect(creates(stripe)).toEqual([])
      expect(await states()).toEqual([])
      expect(await waitingShown()).toEqual({ renewal: '2026-12-10', problem: null, message: null })
    })
  })

  it.each([
    ['not from Wix', 'UPDATE customer_memberships SET wix_order_id = NULL, credits_from = NULL WHERE id = $1'],
    ['cancelled, with a last day', "UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1"],
    ['ended', "UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-01' WHERE id = $1"],
  ])('one that is %s isn’t waiting: the card is saved and nothing is made', async (_name, sql) => {
    await onASeed(
      async (stripe) => {
        const answer = await addCard(stripe)
        expect([answer.status, answer.data?.['saved_payment_method_id'], answer.data?.['membershipsMoved']]).toEqual([200, 'pm_mos_card', 0])
        expect(creates(stripe)).toEqual([])
        expect(await waitingShown()).toBeNull()
      },
      (seedDb) => seedDb.query(sql, [ID.membership])
    )
  })

  it('the press sent twice makes one', async () => {
    await onASeed(async (stripe) => {
      const tapped = await tap(stripe, 'pm_mos_card')
      const key = crypto.randomUUID()
      const answers = [await save(tapped, key), await save(tapped, key), await save(tapped)]
      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200])
      onlyMade(stripe)
    })
  })
})

describe('no card by the renewal date', () => {
  it('until noon on the day nothing happens; then it is past due and the booking after the paid days needs paying for; three days on it ends', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T11:55:00Z'))
      await reconcileNow(stripe)
      expect([await row(), await booking()]).toEqual([WAITING, { status: 'confirmed', due: false }])
      expect(await periods()).toEqual([['2026-11-10', '2026-12-09']])

      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      const missed = await reconcileNow(stripe)
      expect(missed.items.filter((item) => item.id === ID.membership)).toMatchObject([{ outcome: 'finalised', detail: expect.stringContaining('marked past due, 1 credit booking now payment needed') as string }])
      expect([await row(), await booking()]).toEqual([{ ...WAITING, status: 'past_due' }, { status: 'payment_needed', due: true }])
      expect(await emails()).toEqual(['booking_payment_needed'])
      expect(await waitingShown()).toEqual({ renewal: '2026-12-10', problem: null, message: null })

      vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
      await reconcileNow(stripe)
      expect(await row()).toEqual({ ...WAITING, status: 'past_due' })
      vi.setSystemTime(new Date('2026-12-13T12:02:00Z'))
      await reconcileNow(stripe)
      expect(await row()).toEqual({ ...WAITING, status: 'cancelled', last_day: '2026-12-09' })
      expect(await emails()).toEqual(['booking_payment_needed', 'membership_ended'])
      expect((await db.query<{ action: string }>('SELECT action FROM audit_log WHERE action IN ($1, $2) ORDER BY at, ctid', [NO_CARD_ACTION, NO_CARD_ENDED_ACTION])).map((one) => one.action)).toEqual([NO_CARD_ACTION, NO_CARD_ENDED_ACTION])
      expect(stripe.calls.filter((call) => call.method.startsWith('subscriptions.'))).toEqual([])

      // Ended is ended: a card added now is only saved.
      const answer = await addCard(stripe)
      expect([answer.status, answer.data?.['membershipsMoved']]).toEqual([200, 0])
      expect(creates(stripe)).toEqual([])
    })
  })

  it('a card added in those three days takes the month that was due at once, and the membership is paid up', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      await reconcileNow(stripe)
      vi.setSystemTime(new Date('2026-12-12T18:30:00Z'))
      const answer = await addCard(stripe)
      expect([answer.status, answer.data?.['membershipsMoved']]).toEqual([200, 1])
      const sub = onlyMade(stripe)
      const sent = params(creates(stripe)[0])
      expect(sent).toMatchObject({ backdate_start_date: RENEWS, billing_cycle_anchor_config: { day_of_month: 10, hour: 12, minute: 0, second: 0 } })
      expect(sent).not.toHaveProperty('trial_end')
      expect(stripe.subscription(sub)).toMatchObject({ status: 'active', amountPaid: 4000 })
      expect(await row()).toEqual({ ...WAITING, sub, renewal: '2027-01-10' })
      expect(await booking()).toEqual({ status: 'confirmed', due: false })
      expect(await periods()).toEqual([['2026-11-10', '2026-12-09'], ['2026-12-10', '2027-01-09']])
      // Its receipt, with the days it paid for.
      expect(await db.query("SELECT details->'renewed'->>'amount' AS amount, details->'renewed'->>'from' AS from, details->'renewed'->>'until' AS until FROM email_outbox WHERE kind = 'membership_renewed'")).toEqual([{ amount: '40.00', from: '2026-12-10', until: '2027-01-10' }])
      // And never ended for the card it didn't have on the 10th.
      vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
      await reconcileNow(stripe)
      expect((await row())?.status).toBe('active')
    })
  })
})

describe('the Wix emails off (W110b): nobody’s three days start before they have been told', () => {
  const off = (seedDb: Db) => turnEmails(false, seedDb)
  const starts = async () => (await db.query('SELECT 1 FROM audit_log WHERE action = $1', [NO_CARD_ACTION])).length
  const page = async (stripe: FakeStripe) => (await listCustomerMemberships(db, ID.member, { stripe: () => stripe, startedAt: Date.now() })).memberships.find((one) => one.membershipId === ID.membership)
  const runAt = async (stripe: FakeStripe, moment: string) => {
    vi.setSystemTime(new Date(moment))
    await reconcileNow(stripe)
  }

  it('however long the payment is overdue, the membership runs on, waiting for a card with its payment due, and no booking changes', async () => {
    await onASeed(async (stripe) => {
      for (const moment of ['2026-12-10T12:01:00Z', '2026-12-13T12:02:00Z', '2026-12-14T23:00:00Z', '2027-01-04T12:00:00Z']) {
        await runAt(stripe, moment)
        expect([await row(), await booking()], moment).toEqual([WAITING, { status: 'confirmed', due: false }])
      }
      expect([await starts(), await emails(), creates(stripe)]).toEqual([0, [], []])
      expect(await waitingShown()).toEqual({ renewal: '2026-12-10', problem: null, message: null })
      expect(await page(stripe)).toMatchObject({ status: 'active', paymentFailed: null, nextPayment: { amount: '40.00', on: '2026-12-10' }, waitingForCard: { settingUp: false, due: true } })
    }, off)
  })

  it('turned on, the three days start then; it ends when they are up, and the last day a card keeps it is the one before', async () => {
    await onASeed(async (stripe) => {
      await runAt(stripe, '2026-12-13T12:02:00Z')
      vi.setSystemTime(new Date('2026-12-14T09:00:00Z'))
      await turnEmails(true)
      await reconcileNow(stripe)
      expect([await row(), await booking()]).toEqual([{ ...WAITING, status: 'past_due' }, { status: 'payment_needed', due: true }])
      const told = await page(stripe)
      expect(told).toMatchObject({ status: 'payment_failed', waitingForCard: { settingUp: false }, paymentFailed: { noCardYet: { by: '2026-12-16', settingUp: false }, takenOnSave: true } })
      expect(told?.waitingForCard).not.toHaveProperty('due')
      // All of that day, and until the three days are up.
      for (const moment of ['2026-12-16T23:59:00Z', '2026-12-17T08:59:00Z']) {
        await runAt(stripe, moment)
        expect((await row())?.status, moment).toBe('past_due')
      }
      await runAt(stripe, '2026-12-17T09:01:00Z')
      expect(await row()).toEqual({ ...WAITING, status: 'cancelled', last_day: '2026-12-09' })
      expect(await emails()).toEqual(['booking_payment_needed', 'membership_ended'])
    }, off)
  })

  it('turned on before the payment date, the three days start on that date', async () => {
    await onASeed(async (stripe) => {
      await runAt(stripe, '2026-12-01T09:00:00Z')
      await turnEmails(true)
      await runAt(stripe, '2026-12-10T11:59:00Z')
      expect([await row(), await starts()]).toEqual([WAITING, 0])
      await runAt(stripe, '2026-12-10T12:01:00Z')
      expect([(await row())?.status, await starts()]).toEqual(['past_due', 1])
      expect((await page(stripe))?.paymentFailed?.noCardYet).toEqual({ by: '2026-12-12', settingUp: false })
    }, off)
  })

  it('a card added in those three days stops them', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-14T09:00:00Z'))
      await turnEmails(true)
      await reconcileNow(stripe)
      vi.setSystemTime(new Date('2026-12-16T20:00:00Z'))
      await addCard(stripe)
      const sub = onlyMade(stripe)
      await runAt(stripe, '2026-12-18T09:00:00Z')
      expect(await row()).toEqual({ ...WAITING, sub, renewal: '2027-01-10' })
    }, off)
  })

  it.each([
    ['before the payment date', '2026-12-08T10:00:00Z', 'later', '2026-12-10'],
    ['after it, taking the payment then', '2026-12-12T10:00:00Z', 'now', '2027-01-10'],
  ])('a card added %s, with the emails still off: the three days never start, before or after they are turned on', async (_name, added, charge, renewal) => {
    await onASeed(async (stripe) => {
      await runAt(stripe, added)
      expect((await addCard(stripe)).data?.['membershipsMoved']).toBe(1)
      const sub = onlyMade(stripe)
      expect((await db.query<{ charge: string }>("SELECT details->>'charge' AS charge FROM audit_log WHERE action = $1 AND details->>'state' = 'made'", [FIRST_PAYMENT_ACTION]))[0]?.charge).toBe(charge)
      expect(await page(stripe)).not.toHaveProperty('waitingForCard')
      await runAt(stripe, '2026-12-14T09:00:00Z')
      await turnEmails(true)
      for (const moment of ['2026-12-14T09:05:00Z', '2026-12-17T09:06:00Z']) await runAt(stripe, moment)
      expect([await row(), await booking(), await starts()]).toEqual([{ ...WAITING, sub, renewal }, { status: 'confirmed', due: false }, 0])
    }, off)
  })

  it('a card still being set up after the payment date says so, and isn’t asked for again', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-12T10:00:00Z'))
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      await addCard(stripe)
      expect((await page(stripe))?.waitingForCard).toEqual({ settingUp: true })
    }, off)
  })

  it('turned off again part way, nothing ends until they are back on', async () => {
    await onASeed(async (stripe) => {
      await runAt(stripe, '2026-12-10T12:01:00Z')
      await turnEmails(false)
      await runAt(stripe, '2026-12-20T12:00:00Z')
      expect((await row())?.status).toBe('past_due')
      await turnEmails(true)
      await reconcileNow(stripe)
      expect((await row())?.status).toBe('cancelled')
    })
  })
})

describe('what Stripe answers', () => {
  it('the bank declines: the card stays saved, the person is told, nothing is made, and only another press tries again', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      await reconcileNow(stripe)
      stripe.declineCard('pm_mos_card')
      const answer = await addCard(stripe)
      expect(answer.status).toBe(200)
      expect(answer.data).toMatchObject({ saved_payment_method_id: 'pm_mos_card', membershipsMoved: 0, membershipsToMove: 0, membershipNotSetUp: { outcome: 'declined', amount: '40.00', message: SAVED_CARD_WORDS.notSetUp.declined('40.00', 'Your card was declined.') } })
      expect(stripe.subscriptionsMade).toEqual([])
      expect(await row()).toEqual({ ...WAITING, status: 'past_due' })
      expect(await waitingShown()).toEqual({ renewal: '2026-12-10', problem: 'declined', message: 'Your card was declined.' })
      later(90)
      await reconcileNow(stripe)
      expect(creates(stripe)).toHaveLength(1)

      const again = await addCard(stripe, 'pm_mos_second')
      expect([again.data?.['membershipsMoved'], again.data?.['membershipNotSetUp']]).toEqual([1, undefined])
      onlyMade(stripe)
      expect(await row()).toMatchObject({ status: 'active', renewal: '2027-01-10' })
    })
  })

  it('a declined card doesn’t stop the membership ending three days after the payment was due', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      await reconcileNow(stripe)
      stripe.declineCard('pm_mos_card')
      await addCard(stripe)
      vi.setSystemTime(new Date('2026-12-13T12:02:00Z'))
      await reconcileNow(stripe)
      expect((await row())?.status).toBe('cancelled')
    })
  })

  it('the plan’s price isn’t right in Stripe: nothing is made or sent, staff are told, and it is set up within the hour once it is', async () => {
    await onASeed(
      async (stripe) => {
        const answer = await addCard(stripe)
        expect(answer.data).toMatchObject({ membershipNotSetUp: { outcome: 'refused', amount: '40.00' } })
        expect(creates(stripe)).toEqual([])
        expect(await waitingShown()).toMatchObject({ problem: 'refused', message: expect.stringContaining('isn’t £40.00 a month') as string })
        // Its card is in our hands: the renewal passing doesn't make it past due.
        vi.setSystemTime(new Date('2026-12-10T12:30:00Z'))
        await reconcileNow(stripe)
        expect(await row()).toEqual(WAITING)
        stripe.addPrice(PRICE, 4000, 'month')
        later(30)
        await reconcileNow(stripe)
        expect(creates(stripe)).toEqual([])
        later(31)
        await reconcileNow(stripe)
        onlyMade(stripe)
        // By then the payment was due, so it was taken.
        expect(await row()).toMatchObject({ status: 'active', renewal: '2027-01-10' })
      },
      async (_seedDb, stripe) => stripe.addPrice(PRICE, 4500, 'month')
    )
  })

  it.each([
    ['made, and the answer lost', 'lost_response'],
    ['never reached', 'unreachable'],
  ] as const)('no clear answer (%s): the same request again under the same key, so there is one', async (_name, kind) => {
    await onASeed(async (stripe) => {
      stripe.failNext('subscriptions.create', { kind })
      stripe.failNext('subscriptions.create', { kind })
      const answer = await addCard(stripe)
      expect([answer.status, answer.data?.['membershipsMoved'], answer.data?.['membershipsToMove']]).toEqual([200, 0, 1])
      expect(await row()).toEqual(WAITING)
      expect(await waitingShown()).toEqual({ renewal: '2026-12-10', problem: 'confirming', message: null })
      // Not while the press may still be at it, nor can it be cancelled meanwhile.
      await reconcileNow(stripe)
      expect(creates(stripe)).toHaveLength(2)
      const refused = await cancel()
      expect([refused.status, refused.error?.message]).toEqual([409, MEMBERSHIP_CANCEL_NEW_WORDS.stillSending])

      later(16)
      await reconcileNow(stripe)
      const sub = onlyMade(stripe)
      expect(new Set(creates(stripe).map((call) => call.idempotencyKey)).size).toBe(1)
      expect(await row()).toEqual({ ...WAITING, sub })
    })
  })

  it.each([
    ['it was made', 'lost_response', 1],
    ['it wasn’t', 'unreachable', 2],
  ] as const)('a day on, when Stripe has forgotten the key, it looks for the subscription first: %s', async (_name, kind, keys) => {
    await onASeed(async (stripe) => {
      stripe.failNext('subscriptions.create', { kind })
      stripe.failNext('subscriptions.create', { kind })
      await addCard(stripe)
      later(24 * 60)
      await reconcileNow(stripe)
      const sub = onlyMade(stripe)
      expect(stripe.calls.some((call) => call.method === 'subscriptions.list')).toBe(true)
      expect(new Set(creates(stripe).map((call) => call.idempotencyKey)).size).toBe(keys)
      expect(await row()).toEqual({ ...WAITING, sub })
    })
  })

  it('found only after its first payment went through: that payment is recorded, as its own notice found no membership', async () => {
    await onASeed(async (stripe) => {
      stripe.failNext('subscriptions.create', { kind: 'lost_response' })
      stripe.failNext('subscriptions.create', { kind: 'lost_response' })
      vi.setSystemTime(new Date('2026-12-10T11:00:00Z'))
      await addCard(stripe)
      const sub = onlyMade(stripe)
      vi.setSystemTime(new Date('2026-12-10T13:05:00Z'))
      stripe.setSubscription(sub, { status: 'active', periodEnd: at('2027-01-10T12:00:00Z') })
      vi.setSystemTime(new Date('2026-12-11T11:00:00Z'))
      await reconcileNow(stripe)
      expect(await row()).toEqual({ ...WAITING, sub, renewal: '2027-01-10' })
    })
  })

  it('another card saved before the first had its answer: one subscription, moved to the newer card', async () => {
    await onASeed(async (stripe) => {
      stripe.failNext('subscriptions.create', { kind: 'lost_response' })
      stripe.failNext('subscriptions.create', { kind: 'lost_response' })
      await addCard(stripe)
      const answer = await addCard(stripe, 'pm_mos_second')
      expect([answer.status, answer.data?.['membershipsMoved']]).toEqual([200, 1])
      const sub = onlyMade(stripe)
      expect(stripe.subscriptionSettings(sub)?.defaultPaymentMethod).toBe('pm_mos_second')
      expect(await row()).toEqual({ ...WAITING, sub })
    })
  })
})

describe('the request', () => {
  const start: FirstPayment = { startId: 's', membershipId: 'm', customerId: 'c', stripeCustomerId: 'cus', paymentMethodId: 'pm', planId: 'p', planName: 'Foal', priceId: PRICE, amount: '59.00', billing: 'monthly', renewal: '2027-01-31', charge: 'later' }
  it('noon in London on the renewal date, in summer and winter', () => {
    expect(firstPaymentRequest(start).trial_end).toBe(at('2027-01-31T12:00:00Z'))
    expect(firstPaymentRequest({ ...start, renewal: '2027-07-31' }).trial_end).toBe(at('2027-07-31T11:00:00Z'))
  })
  it('once it has passed: from that day, keeping its day of the month, so a 31st pays on the last day of a short month and the 31st after', () => {
    expect(firstPaymentRequest({ ...start, charge: 'now' })).toMatchObject({ backdate_start_date: at('2027-01-31T12:00:00Z'), billing_cycle_anchor_config: { day_of_month: 31, hour: 12, minute: 0, second: 0 } })
    expect(firstPaymentRequest({ ...start, charge: 'now' })).not.toHaveProperty('billing_cycle_anchor')
    expect(firstPaymentRequest({ ...start, renewal: '2027-07-31', charge: 'now' })).toMatchObject({ billing_cycle_anchor_config: { day_of_month: 31, hour: 11 } })
  })
})

describe('cancelling while it waits', () => {
  it('ends on the last day already paid for, however new the membership is here, with nothing asked of Stripe', async () => {
    await onASeed(
      async (stripe) => {
        const answer = await cancel()
        expect(answer.status).toBe(200)
        expect(await row()).toEqual({ ...WAITING, last_day: '2026-12-09' })
        // It neither misses a payment nor needs a card: it runs to its last day and ends as any cancelled one.
        vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
        await reconcileNow(stripe)
        expect((await row())?.status).toBe('cancelled')
        expect(await db.query('SELECT 1 FROM audit_log WHERE action = $1', [NO_CARD_ACTION])).toEqual([])
        expect(stripe.calls.filter((call) => call.method.startsWith('subscriptions.'))).toEqual([])
      },
      (seedDb) => seedDb.query("UPDATE customer_memberships SET start_date = '2026-11-10' WHERE id = $1", [ID.membership])
    )
  })

  // W111 item 6: the W40a rule (refused while a renewal is due today or overdue) is for a payment Stripe may be taking. There
  // is none here, so Mo can cancel on the 10th and after it, until the three days start. It ends that day, not on a day gone by.
  const MO = { customerId: ID.member, authUserId: 'auth-mo', email: 'mo@example.com', loginEmail: null }
  const overdue = (seedDb: Db) => turnEmails(false, seedDb)

  it.each([
    ['on its payment day', '2026-12-10T09:00:00Z', '2026-12-10', '2026-12-09'],
    ['with the payment days overdue', '2026-12-13T09:00:00Z', '2026-12-13', '2026-12-12'],
    ['just after midnight in London', '2026-12-14T00:00:30Z', '2026-12-14', '2026-12-13'],
  ])('its own member can cancel %s: it ends that day, with nothing to pay and nothing asked of Stripe', async (_name, moment, endsOn, lastDay) => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date(moment))
      const asking = { startedAt: Date.now(), stripe: () => stripe }
      const quote = await quoteCustomerMembershipCancel(db, ID.membership, MO, asking)
      expect(quote).toMatchObject({ canCancel: true, endsOn, paymentsLeft: [], blocked: null })
      const done = await cancelCustomerMembership(db, ID.membership, { confirmed: { endsOn, paymentsLeft: [] } }, { ...asking, customer: MO, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() })
      expect(done.answer).toEqual({ membershipId: ID.membership, endsOn, confirming: null })
      expect(await row()).toEqual({ ...WAITING, last_day: lastDay })
      // The next run ends it, whether or not the Wix emails are on by then, and it never had three days.
      await turnEmails(true)
      await reconcileNow(stripe)
      expect((await row())?.status).toBe('cancelled')
      expect(await db.query('SELECT 1 FROM audit_log WHERE action = $1', [NO_CARD_ACTION])).toEqual([])
      expect(stripe.calls.filter((call) => call.method.startsWith('subscriptions.'))).toEqual([])
    }, overdue)
  })

  it('staff can cancel it overdue too; not once the three days have started, nor while a card is being set up', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-13T09:00:00Z'))
      expect((await cancel()).data).toMatchObject({ endDate: '2026-12-13', membership: { cancel_effective_date: '2026-12-12' } })
      expect(stripe.calls.filter((call) => call.method.startsWith('subscriptions.'))).toEqual([])
    }, overdue)
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-13T09:00:00Z'))
      await reconcileNow(stripe)
      expect((await cancel()).error?.details?.reason).toBe('not_active')
    })
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-12T10:00:00Z'))
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      await addCard(stripe)
      expect((await cancel()).error?.details?.reason).toBe('still_sending')
    }, overdue)
  })

  it('any other membership is still refused on its renewal day: one from Wix that Stripe now bills, and one with no subscription that isn’t from Wix', async () => {
    const due = async (prepare: string) =>
      onASeed(
        async () => {
          vi.setSystemTime(new Date('2026-12-10T09:00:00Z'))
          expect((await cancel()).error?.details?.reason).toBe('renewal_due_today')
        },
        async (seedDb) => {
          await overdue(seedDb)
          await seedDb.query(prepare, [ID.membership])
        }
      )
    await due(`UPDATE customer_memberships SET stripe_subscription_id = '${MO_SUBSCRIPTION}' WHERE id = $1`)
    await due('UPDATE customer_memberships SET wix_order_id = NULL, credits_from = NULL WHERE id = $1')
  })
})

describe('what the member’s own page is told', () => {
  it('waiting, and no card shown for it; then, with a card, as any other', async () => {
    await onASeed(async (stripe) => {
      const read = async () => (await listCustomerMemberships(db, ID.member, { stripe: () => stripe, startedAt: Date.now() })).memberships.find((one) => one.membershipId === ID.membership)
      expect(await read()).toMatchObject({ card: null, minimumTerm: null })
      // Nothing is due yet (W110b).
      expect((await read())?.waitingForCard).toEqual({ settingUp: false })
      await addCard(stripe)
      expect(await read()).not.toHaveProperty('waitingForCard')
      expect(await read()).toMatchObject({ card: { last4: '1881' }, nextPayment: { amount: '40.00', on: '2026-12-10' } })
    })
  })

  it('being set up; and after the day with none, the payment a card will take when it is saved', async () => {
    await onASeed(async (stripe) => {
      const read = async () => (await listCustomerMemberships(db, ID.member, { stripe: () => stripe, startedAt: Date.now() })).memberships.find((one) => one.membershipId === ID.membership)
      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      await reconcileNow(stripe)
      expect(await read()).toMatchObject({ status: 'payment_failed', waitingForCard: { settingUp: false }, paymentFailed: { amount: '40.00', dueOn: '2026-12-10', bookingsToPay: 1, takenOnSave: true, noCardYet: { by: '2026-12-12', settingUp: false } } })
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      stripe.failNext('subscriptions.create', { kind: 'unreachable' })
      await addCard(stripe)
      const now = await read()
      expect(now).toMatchObject({ waitingForCard: { settingUp: true }, paymentFailed: { noCardYet: { settingUp: true } } })
      expect(now?.paymentFailed).not.toHaveProperty('takenOnSave')
    })
  })
})

describe('Try the payment again now (Overview’s overdue list)', () => {
  it('says to save a card, as there is no payment in Stripe to try; one with no subscription that isn’t from Wix reads as before', async () => {
    await onASeed(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-10T12:01:00Z'))
      await reconcileNow(stripe)
      const refusal = async () => (await retryPaymentQuote(db, ID.membership, { stripe: () => stripe, startedAt: Date.now() })).refusal
      expect(await refusal()).toBe(PAYMENT_RETRY_REFUSALS.waitingForCard)
      await db.query('UPDATE customer_memberships SET wix_order_id = NULL, credits_from = NULL WHERE id = $1', [ID.membership])
      expect(await refusal()).toBe(PAYMENT_RETRY_REFUSALS.noSubscription)
    })
  })
})

describe('memberships that aren’t from Wix', () => {
  it('are left alone: one with no subscription past its renewal, and one Stripe bills', async () => {
    await onASeed(
      async (stripe) => {
        vi.setSystemTime(new Date('2026-12-14T12:01:00Z'))
        await reconcileNow(stripe)
        expect(await db.query('SELECT 1 FROM audit_log WHERE action IN ($1, $2)', [NO_CARD_ACTION, NO_CARD_ENDED_ACTION])).toEqual([])
        expect((await row())?.status).toBe('active')
      },
      async (seedDb, stripe) => {
        await seedDb.query('UPDATE customer_memberships SET wix_order_id = NULL, credits_from = NULL WHERE id = $1', [ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, PRICE)
      }
    )
  })

  it('a card refused for another reason never leaks Stripe’s fault to the press', async () => {
    await onASeed(async (stripe) => {
      stripe.failNext('subscriptions.create', { kind: 'error', error: fakeStripeErrors.invalid('something_wrong', 'No such thing.') })
      const answer = await addCard(stripe)
      expect([answer.status, (answer.data?.['membershipNotSetUp'] as { outcome?: string } | undefined)?.outcome]).toEqual([200, 'refused'])
      expect(await waitingShown()).toMatchObject({ problem: 'refused', message: 'No such thing.' })
    })
  })
})
