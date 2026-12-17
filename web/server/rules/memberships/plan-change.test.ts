import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchStripeEvent } from '@/app/api/stripe/webhook/dispatch'
import { planChangeOutputSchema, planChangeQuoteSchema, planChangeRefusalSchema } from '@/contracts'
import type { Db } from '@/server/db'
import { POST as detailsRoute } from '@/app/api/v1/staff/catalog/membership-plans/[planId]/details/route'
import { listPlans } from '@/server/rules/catalog/plans'
import { closeStuckItem } from '@/server/rules/orders/close-stuck'
import { reconcile } from '@/server/rules/orders/reconcile'
import { loadOrderRefundFigures, refundOrderLines } from '@/server/rules/orders/refund-lines'
import { stuckList, WATCH_WORDS } from '@/server/rules/orders/stuck-list'
import { REFUND_WATCH } from '@/server/rules/refunds/refund-watch'
import { pressRoute } from '@/server/rules/testing/admin-routes'
import { insert } from '@/server/rules/testing/database'
import {
  changePlanAsShown,
  changeRows,
  membershipNow,
  MO_STRIPE,
  onPlan,
  paramsOf,
  PLAN,
  pressPlan,
  PRICE,
  quotePlan,
  refusalOf,
  RENEWAL_AT,
  seedMember,
  STAFF_KEY,
  stripePrice,
  taken,
  TEN_DAYS_LEFT,
  undoPlan,
  useSessions,
  waitingMember,
  writes,
} from '@/server/rules/testing/plan-changes'
import { ID, MO_SUBSCRIPTION, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { subscriptionUpdatedEvent, webhookRpc } from '@/server/rules/testing/webhook'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { cancelMembership, undoMembershipCancel } from './cancel'
import { checkFrequency } from './frequency-check'
import { listMemberships } from './list'
import { differenceFor } from './plan-change-options'
import { PLAN_CHANGE_CLOSE_WORDS, PLAN_CHANGE_REFUSALS, PLAN_CHANGE_STEP_WORDS, PLAN_CHANGE_STUCK_WORDS, PLAN_CHANGE_WORDS } from './plan-change-words'

// Brief W96 (Wayne's WQ278 to WQ284 and WQ366, and his four answers): a membership's plan changed at the desk, through the Worker's
// routes, on the replay's live schema with the fake Stripe. The seed is testing/plan-changes.ts's: Mo on Foal - Core (£45 a month, 4
// sessions), 10 of the month's 30 days left, so Yearling - All-Access (£105, 8 sessions) costs £20.00 today. What must hold:
//  - the card is charged once at most, whatever is lost, repeated or raced, and never for a change that isn't made;
//  - the plan, its credits, the order and the record are one transaction; a decline changes nothing;
//  - Stripe's subscription ends on the price the next renewal should take, with nothing taken for the move itself;
//  - a change for the renewal changes nothing here until that day, and can be undone or replaced until then.
// The customer's own side and the emails are customer/plan-change.test.ts, two presses at once plan-change-postgres.test.ts, and the
// sums in the database testing/migration-056.test.ts.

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
/** The route's send, recorded and never made: the keys it was given that were due when it asked. */
const sends = vi.hoisted(() => ({ due: [] as string[] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (db: Db, filter: { keys?: readonly string[] }) => {
    const due = await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) AND next_attempt_at <= now() ORDER BY key', [[...(filter.keys ?? [])]])
    sends.due.push(...due.map((row) => row.key.split(':')[0] as string))
    return null
  },
}))

const NO_REFUNDS = 'front.desk@example.com'
const WINDOW_MS = 15 * 60_000
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const pastTheWindow = () => later(WINDOW_MS + 60_000)

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  const { LOGINS_SQL } = await import('@/server/rules/testing/customer-changes')
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => {
  replayStripe.current = null
  return environment.stop()
})
beforeEach(() => void (sends.due.length = 0))

type Prepare = (seedDb: Db, stripe: FakeStripe) => Promise<unknown> | void
async function onMo(work: (stripe: FakeStripe) => Promise<void>, prepare?: Prepare): Promise<void> {
  await replay(
    environment,
    {
      name: 'w96 plan change',
      async seed(seedDb, stripe) {
        await seedMember(seedDb, stripe)
        await insert(seedDb, 'staff', { first_name: 'Fran', last_name: 'Desk', email: NO_REFUNDS, role: 'staff', can_issue_refunds: false, can_manage_pricing: false, active: true })
        await prepare?.(seedDb, stripe)
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        vi.setSystemTime(new Date(TEN_DAYS_LEFT))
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
const set =
  (...statements: string[]): Prepare =>
  async (seedDb) => {
    for (const sql of statements) await seedDb.query(sql)
  }

const by = () => ({ actor: { type: 'system' as const, id: null }, requestId: crypto.randomUUID() })
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { ...by(), maxItems: 50, budgetMs: 60_000 })
const planItems = async (stripe: FakeStripe) => (await reconcileNow(stripe)).items.filter((item) => item.kind === 'member_plan')
const listed = async () => (await stuckList(db)).planChanges
const close = (changeId: string, reason = 'Refunded in Stripe by hand') => closeStuckItem(db, { kind: 'held_plan_change', orderId: changeId, reason }, { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID() })
const states = async () => (await db.query<{ state: string }>("SELECT details->>'state' AS state FROM audit_log WHERE action = 'membership.plan_change' ORDER BY at, ctid")).map((row) => row.state)
const orders = () =>
  db.query<Record<string, unknown>>(
    `SELECT o.order_total::text AS total, o.payment_status AS status, o.payment_method AS method, o.order_source AS source, o.stripe_payment_intent_id AS payment, l.item_type AS type, l.line_total::text AS line, l.membership_plan_id AS plan
       FROM orders o JOIN order_line_items l ON l.order_id = o.id ORDER BY o.created_at, o.id`
  )
const owed = () => db.query<{ kind: string; skipped: string | null; due: boolean }>("SELECT kind, skipped_reason AS skipped, next_attempt_at <= now() AS due FROM email_outbox WHERE kind LIKE 'membership_plan%' ORDER BY created_at, ctid")
const openSteps = async () => (await stuckList(db)).steps
const onlyChange = async () => {
  const rows = await changeRows(db)
  expect(rows).toHaveLength(1)
  return rows[0] as (typeof rows)[number]
}
const row = async () => (await listMemberships(db, {} as Parameters<typeof listMemberships>[1], { planChanges: true })).find((one) => one.id === ID.membership)
const lose = (stripe: FakeStripe, times = 2) => {
  for (let i = 0; i < times; i += 1) stripe.failNext('paymentIntents.create', { kind: 'lost_response' })
}
const no = (message = 'This subscription cannot be updated right now.') => ({ kind: 'error' as const, error: fakeStripeErrors.invalid('subscription_update_refused', message) })
const noAnswer = () => ({ kind: 'error' as const, error: fakeStripeErrors.server() })

/** Mo as seeded, ten days before the renewal. */
const AS_WAS = { plan: 'Foal - Core', billing: 'monthly', renewal: '2026-12-10', status: 'active', ends: null, start: '2026-01-10', herd: true, addons: 1, left: 4 }
const UPGRADE = { kind: 'upgrade' as const, amount: '20.00', price: '105.00', effectiveOn: '2026-11-30' }

describe('the difference (WQ279): (new price - old price) x days left / days in the period, rounded once', () => {
  const monthly = (today: string, renewal: string, oldPence = 4500, newPence = 10500) => differenceFor({ oldPence, newPence, today, renewal, billing: 'monthly' })
  const yearly = (today: string, renewal: string, oldPence = 49000, newPence = 110000) => differenceFor({ oldPence, newPence, today, renewal, billing: 'yearly' })

  it('£45 to £105 with 10 of 30 days left is £20.00; £490 to £1,100 with 200 of 365 is £334.25', () => {
    expect(monthly('2026-11-30', '2026-12-10')).toEqual({ amountPence: 2000, daysLeft: 10, daysInPeriod: 30 })
    expect(yearly('2026-11-30', '2027-06-18')).toEqual({ amountPence: 33425, daysLeft: 200, daysInPeriod: 365 })
  })
  it('the whole period on its first day, one day on its last; short months, leap years and the clocks changing', () => {
    expect(monthly('2026-11-10', '2026-12-10')).toEqual({ amountPence: 6000, daysLeft: 30, daysInPeriod: 30 })
    expect(monthly('2026-12-09', '2026-12-10')).toEqual({ amountPence: 200, daysLeft: 1, daysInPeriod: 30 })
    expect(monthly('2028-02-29', '2028-03-10')).toEqual({ amountPence: 2069, daysLeft: 10, daysInPeriod: 29 })
    expect(monthly('2027-03-01', '2027-03-31')).toEqual({ amountPence: 5806, daysLeft: 30, daysInPeriod: 31 })
    expect(monthly('2027-03-20', '2027-04-10')).toEqual({ amountPence: 4065, daysLeft: 21, daysInPeriod: 31 })
    expect(monthly('2026-10-20', '2026-11-10')).toEqual({ amountPence: 4065, daysLeft: 21, daysInPeriod: 31 })
    expect(yearly('2027-06-01', '2028-06-01')).toMatchObject({ amountPence: 61000, daysInPeriod: 366 })
  })
  it('after a payment date change, the days already paid for at the old price are counted, past the month’s own length', () => {
    expect(monthly('2026-11-30', '2027-01-09')).toEqual({ amountPence: 7742, daysLeft: 40, daysInPeriod: 31 })
  })
  it('under 30p, the least Stripe takes, is nothing; 30p is charged', () => {
    expect(monthly('2026-12-08', '2026-12-10', 10500, 10900).amountPence).toBe(0)
    expect(monthly('2026-12-07', '2026-12-10', 10500, 10900).amountPence).toBe(40)
    expect(monthly('2026-12-09', '2026-12-10', 4500, 5400).amountPence).toBe(30)
    expect(monthly('2026-12-09', '2026-12-10', 4500, 5370).amountPence).toBe(0)
  })
})

describe('the quote', () => {
  it('every plan on sale, cheapest first, with what choosing each would be; any staff member may read it, and Stripe isn’t asked', async () => {
    await onMo(async (stripe) => {
      const { status, data } = await quotePlan(null, 'monthly', { email: NO_REFUNDS })
      expect(status).toBe(200)
      expect(planChangeQuoteSchema.safeParse(data).success).toBe(true)
      expect(data?.plans.map((plan) => [plan.name, ...plan.options.map((one) => `${one.billing} ${one.price} ${one.how}`)])).toEqual([
        ['Desk Plan', 'monthly 20.00 renewal', 'yearly 200.00 renewal'],
        ['Foal - Core', 'monthly 45.00 current', 'yearly 490.00 renewal'],
        ['Foal - All-Access', 'monthly 59.00 upgrade', 'yearly 630.00 renewal'],
        ['Yearling - Core', 'monthly 79.00 upgrade', 'yearly 850.00 renewal'],
        ['Yearling - All-Access', 'monthly 105.00 upgrade', 'yearly 1100.00 renewal'],
        ['Champion - Core', 'monthly 109.00 upgrade', 'yearly 1100.00 renewal'],
        ['Champion - All-Access', 'monthly 149.00 upgrade', 'yearly 1600.00 renewal'],
      ])
      expect(data).toMatchObject({ current: { name: 'Foal - Core', sessions: 4, addons: 1, billing: 'monthly', price: '45.00' }, beforeFirstPayment: false, nextPaymentOn: '2026-12-10', card: { brand: 'visa', last4: '4444' }, scheduled: null, change: null, blocked: null })
      expect(stripe.calls).toEqual([])
    })
  })

  it('an upgrade: the charge, the new sessions less those used, the add-on credits, and until when', async () => {
    await onMo(async () => {
      await useSessions(db, 3)
      expect((await quotePlan('yearlingAll')).data?.change).toMatchObject({ ...UPGRADE, nextPaymentOn: '2026-12-10', sessionsLeft: 5, unlimited: false, addonsLeft: 2, creditsUntil: '2026-12-10', peakStops: false, joinsHerd: false, replaces: null })
      expect((await quotePlan('champion')).data?.change).toMatchObject({ amount: '21.33', sessionsLeft: null, unlimited: true, addonsLeft: 4 })
    })
  })

  it('a yearly member is offered yearly plans alone', async () => {
    await onMo(
      async () => {
        const { data } = await quotePlan('foal', 'monthly')
        expect(new Set(data?.plans.flatMap((plan) => plan.options.map((one) => one.billing)))).toEqual(new Set(['yearly']))
        expect(data?.blocked).toEqual({ reason: 'yearly_to_monthly', message: PLAN_CHANGE_REFUSALS.yearly_to_monthly })
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'foal', 'yearly')
    )
  })

  it('no saved card: the figures are shown with why it can’t be pressed', async () => {
    await onMo(async () => {
      const { data } = await quotePlan('yearlingAll')
      expect(data).toMatchObject({ card: null, change: { amount: '20.00' }, blocked: { reason: 'no_saved_card', message: PLAN_CHANGE_REFUSALS.no_saved_card } })
      // One that takes nothing today needs none: the renewal will.
      expect((await quotePlan('deskOnly')).data?.blocked).toBeNull()
    }, set(`UPDATE customers SET saved_payment_method_id = NULL WHERE id = '${ID.member}'`))
  })
})

describe('an upgrade (WQ278, WQ279)', () => {
  it('£20.00 taken once; the plan, 8 sessions less the 3 used, the order, the record and the email in one go; then Stripe’s price, with nothing taken for it', async () => {
    await onMo(async (stripe) => {
      await useSessions(db, 3)
      const bookings = await db.query('SELECT id, status, credit_period_id, price_paid FROM bookings ORDER BY id')
      const key = crypto.randomUUID()
      const answer = await pressPlan('yearlingAll', UPGRADE, 'monthly', { key })
      const change = await onlyChange()
      const [payment] = await taken(stripe)
      expect(answer.status, JSON.stringify(answer.error)).toBe(200)
      expect(planChangeOutputSchema.parse(answer.data)).toEqual({
        membershipId: ID.membership,
        changeId: change.id,
        kind: 'upgrade',
        planId: PLAN.yearlingAll,
        name: 'Yearling - All-Access',
        billing: 'monthly',
        price: '105.00',
        amountCharged: '20.00',
        effectiveOn: '2026-11-30',
        nextPaymentOn: '2026-12-10',
        sessionsLeft: 5,
        unlimited: false,
        addonsLeft: 2,
        creditsUntil: '2026-12-10',
        confirming: null,
      })
      expect(await membershipNow(db)).toEqual({ ...AS_WAS, plan: 'Yearling - All-Access', addons: 2, left: 5 })
      expect(change).toMatchObject({ kind: 'upgrade', status: 'done', amount: '20.00', channel: 'staff', payment: payment?.id, sessions_before: 1, sessions_after: 5, addons_before: 1, addons_after: 2 })
      expect(await orders()).toEqual([{ total: '20.00', status: 'paid', method: 'card', source: 'staff_created', payment: payment?.id, type: 'membership', line: '20.00', plan: PLAN.yearlingAll }])
      expect(await db.query('SELECT id, status, credit_period_id, price_paid FROM bookings ORDER BY id')).toEqual(bookings)

      expect(writes(stripe).map(([method]) => method)).toEqual(['paymentIntents.create', 'subscriptions.update'])
      expect(writes(stripe)[0]?.[1]).toBe(`${change.id}:charge`)
      expect(paramsOf(stripe, 'paymentIntents.create')).toEqual([
        {
          amount: 2000,
          currency: 'gbp',
          customer: MO_STRIPE,
          payment_method: 'pm_member',
          off_session: true,
          confirm: true,
          description: 'Change of plan: Foal - Core to Yearling - All-Access',
          metadata: { purpose: 'membership_plan_change', stripe_subscription_id: MO_SUBSCRIPTION, membership_id: ID.membership, plan_change_id: change.id },
        },
      ])
      const [moved] = paramsOf(stripe, 'subscriptions.update')
      expect(moved).toMatchObject({ items: [{ price: PRICE.yearlingAll.monthly }], proration_behavior: 'none' })
      expect(moved).not.toHaveProperty('trial_end')
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)).toMatchObject({ status: 'active', periodEnd: RENEWAL_AT })
      expect(await states()).toEqual(['started', 'done'])
      expect([await owed(), sends.due]).toEqual([[{ kind: 'membership_plan_changed', skipped: null, due: true }], ['membership_plan_changed']])
      expect([await listed(), await openSteps()]).toEqual([[], []])

      // The same press again (its answer was lost): the first answer, nothing more taken.
      expect(await pressPlan('yearlingAll', UPGRADE, 'monthly', { key })).toMatchObject({ status: 200, replayed: true, data: answer.data })
      expect(await taken(stripe)).toHaveLength(1)
      // And a new press is for the plan they now have.
      expect(refusalOf(await pressPlan('yearlingAll', UPGRADE))).toEqual([409, 'CONFLICT', 'same_plan'])
    })
  })

  it('dearer but a lower level (Wayne’s second answer): at once, and the quote says Peak stops', async () => {
    await onMo(
      async (stripe) => {
        expect((await quotePlan('champion')).data?.change).toMatchObject({ kind: 'upgrade', amount: '1.33', peakStops: true })
        expect((await changePlanAsShown('champion')).status).toBe(200)
        expect(await membershipNow(db)).toMatchObject({ plan: 'Champion - Core', left: null })
        expect((await taken(stripe)).map((one) => one.amount)).toEqual([133])
        // The reverse is cheaper, so All-Access starts at the renewal.
        expect((await quotePlan('yearlingAll')).data?.change).toMatchObject({ kind: 'renewal', effectiveOn: '2026-12-10', peakStops: false })
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })

  it('the same price (Wayne’s first answer): at once, nothing to pay, no order', async () => {
    await onMo(
      async (stripe) => {
        expect((await changePlanAsShown('champion', 'yearly')).data).toMatchObject({ kind: 'same_price', amountCharged: '0.00', unlimited: true })
        expect(await membershipNow(db)).toMatchObject({ plan: 'Champion - Core', billing: 'yearly' })
        expect([writes(stripe).map(([method]) => method), await orders(), await stripePrice(stripe)]).toEqual([['subscriptions.update'], [], PRICE.champion.yearly])
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll', 'yearly')
    )
  })

  it('a difference under 30p: at once, and nothing charged, with no card needed', async () => {
    await onMo(
      async (stripe) => {
        vi.setSystemTime(new Date('2026-12-09T09:00:00.000Z'))
        expect((await changePlanAsShown('champion')).data).toMatchObject({ kind: 'upgrade', amountCharged: '0.00' })
        expect([(await membershipNow(db)).plan, await taken(stripe), await orders(), (await onlyChange()).status]).toEqual(['Champion - Core', [], [], 'done'])
      },
      async (seedDb, stripe) => {
        await onPlan(seedDb, stripe, 'yearlingAll')
        await seedDb.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1::uuid', [ID.member])
      }
    )
  })

  it('twice in a month: each is worked out from the plan they are then on, and sessions used are counted once', async () => {
    await onMo(async (stripe) => {
      await useSessions(db, 3)
      await changePlanAsShown('yearling')
      expect(await membershipNow(db)).toMatchObject({ plan: 'Yearling - Core', left: 5 })
      later(WINDOW_MS)
      await changePlanAsShown('yearlingAll')
      expect(await membershipNow(db)).toMatchObject({ plan: 'Yearling - All-Access', left: 5 })
      // £34 then £26 of the £60 between the two, each for 10 of 30 days.
      expect((await taken(stripe)).map((one) => one.amount).sort()).toEqual([1133, 867].sort())
    })
  })
})

describe('refused: nothing written, nothing asked of Stripe but to read it', () => {
  const refusedWith = async (stripe: FakeStripe, answer: { status: number }, expected: [number, string, keyof typeof PLAN_CHANGE_REFUSALS]) => {
    const full = answer as Awaited<ReturnType<typeof pressPlan>>
    expect(refusalOf(full)).toEqual(expected)
    expect(full.error?.message).toBe(PLAN_CHANGE_REFUSALS[expected[2]])
    expect(planChangeRefusalSchema.safeParse(full.error?.details).success).toBe(true)
    expect(writes(stripe)).toEqual([])
    expect([await states(), await orders(), await owed()]).toEqual([[], [], []])
  }

  it('the switch off: before who may and before the membership is looked for', async () => {
    await onMo(async (stripe) => {
      for (const kinds of ['', 'plan_changes', 'membership_changes,customer_memberships']) {
        const off = await pressPlan('yearlingAll', UPGRADE, 'monthly', { kinds, email: NO_REFUNDS, membershipId: crypto.randomUUID() })
        expect([off.status, off.error?.code, off.error?.details?.kinds]).toEqual([501, 'MEMBERSHIP_PATH_OFF', ['member_plan_changes']])
      }
      expect((await undoPlan(crypto.randomUUID(), { kinds: 'plan_changes' })).status).toBe(501)
      expect((await quotePlan(null, 'monthly', { kinds: 'plan_changes' })).status).toBe(501)
      expect([stripe.calls, await changeRows(db)]).toEqual([[], []])
    })
  })

  it('who may, then which membership', async () => {
    await onMo(async (stripe) => {
      await refusedWith(stripe, await pressPlan('yearlingAll', UPGRADE, 'monthly', { email: NO_REFUNDS }), [403, 'FORBIDDEN', 'permission_denied'])
      await refusedWith(stripe, await undoPlan(crypto.randomUUID(), { email: NO_REFUNDS }), [403, 'FORBIDDEN', 'permission_denied'])
      await refusedWith(stripe, await pressPlan('yearlingAll', UPGRADE, 'monthly', { membershipId: crypto.randomUUID() }), [404, 'NOT_FOUND', 'membership_not_found'])
    })
  })

  const M = `WHERE id = '${ID.membership}'`
  const standing: Array<[string, keyof typeof PLAN_CHANGE_REFUSALS, Prepare]> = [
    ['a payment failing', 'payment_failing', set(`UPDATE customer_memberships SET subscription_status = 'past_due' ${M}`)],
    ['ended', 'not_active', set(`UPDATE customer_memberships SET subscription_status = 'cancelled' ${M}`)],
    ['set to end', 'cancel_scheduled', set(`UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' ${M}`)],
    ['past its last day', 'not_active', set(`UPDATE customer_memberships SET cancel_effective_date = '2026-11-29' ${M}`)],
    ['no next payment date', 'no_renewal_date', set(`UPDATE customer_memberships SET next_renewal_date = NULL ${M}`)],
    ['renewing today, not yet paid', 'renewal_due_today', set(`UPDATE customer_memberships SET next_renewal_date = '2026-11-30' ${M}`)],
    ['no subscription', 'no_subscription', set(`UPDATE customer_memberships SET stripe_subscription_id = NULL ${M}`)],
    [
      'a payment date change in hand',
      'payment_date_changing',
      (seedDb) => insert(seedDb, 'membership_payment_date_changes', { membership_id: ID.membership, old_renewal_date: '2026-12-10', new_renewal_date: '2026-12-15', extra_days: 5, amount_charged: '6.67', staff_id: ID.staff, status: 'pending' }),
    ],
  ]
  it.each(standing)('%s: the quote says why and the press is refused', async (_name, reason, prepare) => {
    await onMo(async (stripe) => {
      expect((await quotePlan('yearlingAll')).data?.blocked).toEqual({ reason, message: PLAN_CHANGE_REFUSALS[reason] })
      await refusedWith(stripe, await pressPlan('yearlingAll', UPGRADE), [409, 'CONFLICT', reason])
      expect(stripe.calls).toEqual([])
      // The staff's lists say the same beside the greyed button.
      if (reason !== 'not_active') expect((await row())?.plan_change_blocked).toBe(PLAN_CHANGE_REFUSALS[reason])
    }, prepare)
  })

  it('the plan: the one they have, one off sale, one with no price in Stripe, yearly to monthly', async () => {
    const free = { kind: 'renewal' as const, amount: '0.00', price: '10.00', effectiveOn: '2026-12-10' }
    await onMo(async (stripe) => {
      await refusedWith(stripe, await pressPlan('foal', free), [409, 'CONFLICT', 'same_plan'])
      await refusedWith(stripe, await pressPlan('offSale', free), [409, 'CONFLICT', 'plan_unavailable'])
      await refusedWith(stripe, await pressPlan('yearling', free), [409, 'CONFLICT', 'plan_unavailable'])
    }, set(`UPDATE membership_plans SET stripe_price_id = NULL WHERE id = '${PLAN.yearling}'`))
    await onMo(
      async (stripe) => refusedWith(stripe, await pressPlan('foalAll', { ...free, price: '59.00' }), [409, 'CONFLICT', 'yearly_to_monthly']),
      (seedDb, stripe) => onPlan(seedDb, stripe, 'foal', 'yearly')
    )
  })

  it('no saved card for a charge (Wayne’s third answer: tap one with replace card first)', async () => {
    await onMo(
      async (stripe) => refusedWith(stripe, await pressPlan('yearlingAll', UPGRADE), [409, 'CONFLICT', 'no_saved_card']),
      set(`UPDATE customers SET saved_payment_method_id = NULL WHERE id = '${ID.member}'`)
    )
  })

  it('figures that no longer stand, each on its own: refused with the quote as it is now, then that one goes through', async () => {
    await onMo(async (stripe) => {
      for (const wrong of [{ amount: '19.99' }, { price: '104.00' }, { effectiveOn: '2026-11-29' }, { kind: 'same_price' as const }]) {
        const answer = await pressPlan('yearlingAll', { ...UPGRADE, ...wrong })
        await refusedWith(stripe, answer, [409, 'TOTAL_CHANGED', 'figures_changed'])
        expect(answer.error?.details?.quote?.change).toMatchObject(UPGRADE)
      }
      // Past midnight, a day less is left: £18.00.
      vi.setSystemTime(new Date('2026-12-01T09:00:00.000Z'))
      const stale = await pressPlan('yearlingAll', UPGRADE)
      expect(stale.error?.details?.quote?.change).toMatchObject({ amount: '18.00', effectiveOn: '2026-12-01' })
      expect((await pressPlan('yearlingAll', { ...UPGRADE, amount: '18.00', effectiveOn: '2026-12-01' })).data?.amountCharged).toBe('18.00')
      expect((await taken(stripe)).map((one) => one.amount)).toEqual([1800])
    })
  })

  it('one card payment at a time for a customer: an order of theirs still being paid', async () => {
    await onMo(async (stripe) => {
      await insert(db, 'orders', { customer_id: ID.member, order_total: '20.00', payment_status: 'pending', order_source: 'staff_created', payment_method: 'card', reader_payment: { method: 'card', flow: 'checkout', expected_amount: 20 } })
      expect(refusalOf(await pressPlan('yearlingAll', UPGRADE))).toEqual([409, 'CONFLICT', 'order_still_processing'])
      expect([writes(stripe), await changeRows(db)]).toEqual([[], []])
    })
  })

  const stripeSays: Array<[string, 'stripe_differs' | 'price_differs' | 'stripe_unread', (stripe: FakeStripe) => void]> = [
    ['past due there', 'stripe_differs', (stripe) => stripe.setSubscription(MO_SUBSCRIPTION, { status: 'past_due' })],
    ['set to end there', 'stripe_differs', (stripe) => stripe.setSubscription(MO_SUBSCRIPTION, { cancelAt: RENEWAL_AT })],
    ['renewing on another day', 'stripe_differs', (stripe) => stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: RENEWAL_AT + 86_400 })],
    ['another customer’s', 'stripe_differs', (stripe) => (stripe.addCustomer('cus_other'), stripe.addSubscription(MO_SUBSCRIPTION, 'cus_other', PRICE.foal.monthly))],
    ['yearly there', 'stripe_differs', (stripe) => (stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, PRICE.foal.yearly), stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: RENEWAL_AT }))],
    ['the new plan at another price', 'price_differs', (stripe) => stripe.addPrice(PRICE.yearlingAll.monthly, 9900, 'month')],
    ['the new plan’s price off', 'price_differs', (stripe) => stripe.addPrice(PRICE.yearlingAll.monthly, 10500, 'month', 'gbp', false)],
    ['the new plan’s price yearly', 'price_differs', (stripe) => stripe.addPrice(PRICE.yearlingAll.monthly, 10500, 'year')],
    ['no answer for the subscription', 'stripe_unread', (stripe) => stripe.failNext('subscriptions.retrieve', noAnswer())],
    ['no answer for the price', 'stripe_unread', (stripe) => stripe.failNext('prices.retrieve', noAnswer())],
  ]
  it.each(stripeSays)('Stripe first: %s', async (_name, reason, arrange) => {
    await onMo(async (stripe) => {
      arrange(stripe)
      await refusedWith(stripe, await pressPlan('yearlingAll', UPGRADE), [409, 'CONFLICT', reason])
      expect(await changeRows(db)).toEqual([])
    })
  })
})

describe('the charge: nothing changes unless it is taken, and it is never taken twice', () => {
  const nothingChanged = async () => {
    expect(await membershipNow(db)).toEqual(AS_WAS)
    expect([await orders(), await owed()]).toEqual([[], []])
  }

  it.each([
    ['declined', fakeStripeErrors.cardDeclined(), 'PAYMENT_FAILED', 'payment_failed', PLAN_CHANGE_WORDS.declined('Your card was declined')],
    ['needing the customer’s approval', fakeStripeErrors.authenticationRequired(), 'PAYMENT_NEEDS_AUTHENTICATION', 'payment_needs_authentication', PLAN_CHANGE_WORDS.needsApproval],
  ])('%s: the record failed and nothing else; the next press goes through', async (_name, error, code, reason, words) => {
    await onMo(async (stripe) => {
      stripe.failNext('paymentIntents.create', { kind: 'error', error })
      const answer = await pressPlan('yearlingAll', UPGRADE)
      expect([refusalOf(answer), answer.error?.message]).toEqual([[402, code, reason], words])
      await nothingChanged()
      expect([writes(stripe).map(([method]) => method), (await onlyChange()).status, await states()]).toEqual([['paymentIntents.create'], 'failed', ['started', 'failed']])
      expect((await pressPlan('yearlingAll', UPGRADE)).status).toBe(200)
      expect(await taken(stripe)).toHaveLength(1)
    })
  })

  it('no clear answer, and nothing taken: held, sent twice under one key; every other change waits; then ended, with nothing charged', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('paymentIntents.create', noAnswer())
      const answer = await pressPlan('yearlingAll', UPGRADE)
      const change = await onlyChange()
      expect(refusalOf(answer)).toEqual([502, 'PAYMENT_UNCONFIRMED', 'payment_unconfirmed'])
      expect(answer.error?.details?.held).toEqual({ changeId: change.id })
      expect(writes(stripe)).toEqual([
        ['paymentIntents.create', `${change.id}:charge`],
        ['paymentIntents.create', `${change.id}:charge`],
      ])
      await nothingChanged()
      expect((await quotePlan('yearlingAll')).data?.blocked?.reason).toBe('plan_changing')
      expect(refusalOf(await pressPlan('yearlingAll', UPGRADE))).toEqual([409, 'CONFLICT', 'plan_changing'])
      await expect(cancelNow(stripe)).rejects.toMatchObject({ code: 'CONFLICT' })
      // Its own press's, inside the window.
      expect([await listed(), await planItems(stripe)]).toEqual([[], []])
      pastTheWindow()
      expect(await listed()).toMatchObject([{ changeId: change.id, reason: 'waiting', words: PLAN_CHANGE_STUCK_WORDS['waiting'], amount: 20, toPlan: 'Yearling - All-Access', customerName: 'Mo Member' }])
      expect((await listed())[0]).not.toHaveProperty('close')
      expect(await planItems(stripe)).toEqual([{ kind: 'member_plan', id: change.id, outcome: 'undone', detail: 'Stripe has no payment for this change of plan: nothing was charged' }])
      await nothingChanged()
      expect([await taken(stripe), await listed(), (await onlyChange()).status]).toEqual([[], [], 'failed'])
    })
  })

  it('no clear answer, and the money taken: the automatic check finds the payment, makes the change and moves the price; taken once, whatever the switch says by then', async () => {
    await onMo(async (stripe) => {
      await useSessions(db, 3)
      lose(stripe)
      expect(refusalOf(await pressPlan('yearlingAll', UPGRADE))[1]).toBe('PAYMENT_UNCONFIRMED')
      const [payment] = await taken(stripe)
      pastTheWindow()
      const { id } = await onlyChange()
      expect(await planItems(stripe)).toEqual([{ kind: 'member_plan', id, outcome: 'finalised', detail: payment?.id }])
      expect(await membershipNow(db)).toEqual({ ...AS_WAS, plan: 'Yearling - All-Access', addons: 2, left: 5 })
      expect([await orders(), await stripePrice(stripe), await openSteps()]).toMatchObject([[{ total: '20.00', payment: payment?.id }], PRICE.yearlingAll.monthly, []])
      expect(await owed()).toEqual([{ kind: 'membership_plan_changed', skipped: null, due: true }])
      pastTheWindow()
      expect([await planItems(stripe), await taken(stripe)]).toMatchObject([[], [{ amount: 2000 }]])
    })
  })

  it('paid, but the change couldn’t be written: held, never charged again, and finished by the automatic check', async () => {
    await onMo(async (stripe) => {
      const answer = await whileFailing(db, { table: 'orders', event: 'INSERT', when: 'true' }, () => pressPlan('yearlingAll', UPGRADE))
      expect([refusalOf(answer), answer.error?.message]).toEqual([[502, 'PAYMENT_UNCONFIRMED', 'finalise_failed'], PLAN_CHANGE_WORDS.paidNotFinished])
      await nothingChanged()
      expect(await onlyChange()).toMatchObject({ status: 'charging', payment: (await taken(stripe))[0]?.id })
      pastTheWindow()
      expect((await planItems(stripe)).map((item) => item.outcome)).toEqual(['finalised'])
      expect([(await membershipNow(db)).plan, (await taken(stripe)).length, (await orders()).length]).toEqual(['Yearling - All-Access', 1, 1])
    })
  })

  const cancelNow = (stripe: FakeStripe) => cancelMembership(db, ID.membership, { actor: { channel: 'staff', id: ID.staff, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe } as unknown as Parameters<typeof cancelMembership>[2])
  /** The charge taken and its answer lost, then the membership set to end by Stripe's own notice. */
  const paidThenEnding = async (stripe: FakeStripe) => {
    lose(stripe)
    await pressPlan('yearlingAll', UPGRADE)
    await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1::uuid", [ID.membership])
    pastTheWindow()
  }

  it('paid, and the membership has changed since: the plan isn’t, and the charge is given back once, and watched', async () => {
    await onMo(async (stripe) => {
      await paidThenEnding(stripe)
      const { id } = await onlyChange()
      const [payment] = await taken(stripe)
      expect((await planItems(stripe)).map((item) => item.outcome)).toEqual(['undone'])
      expect(paramsOf(stripe, 'refunds.create')).toMatchObject([{ payment_intent: payment?.id, metadata: { plan_change_id: id, reason: 'plan_not_changed' } }])
      expect(await membershipNow(db)).toEqual({ ...AS_WAS, ends: '2026-12-09' })
      expect([(await onlyChange()).status, await orders(), await owed(), await states()]).toEqual(['failed', [], [], ['started', 'held', 'refunding', 'failed']])
      const watched = await db.query<{ details: Record<string, unknown> }>('SELECT details FROM audit_log WHERE action = $1', [REFUND_WATCH])
      expect(watched.map((one) => one.details)).toMatchObject([{ on: 'compensation', subjectId: id, step: 'plan-change-refund', paymentIntentId: payment?.id, amount: 20 }])
      pastTheWindow()
      await reconcileNow(stripe)
      expect(paramsOf(stripe, 'refunds.create')).toHaveLength(1)
    })
  })

  it('the refund’s answer lost: the automatic check finds it and records it; never a second one', async () => {
    await onMo(async (stripe) => {
      await paidThenEnding(stripe)
      stripe.failNext('refunds.create', { kind: 'lost_response' })
      stripe.failNext('refunds.create', { kind: 'lost_response' })
      expect((await planItems(stripe)).map((item) => [item.outcome, item.reason])).toEqual([['left', 'refund_unconfirmed']])
      const sent = paramsOf(stripe, 'refunds.create').length
      pastTheWindow()
      expect((await planItems(stripe)).map((item) => item.outcome)).toEqual(['undone'])
      expect([paramsOf(stripe, 'refunds.create').length, (await onlyChange()).status, (await membershipNow(db)).plan]).toEqual([sent, 'failed', 'Foal - Core'])
      const [payment] = await taken(stripe)
      expect((await stripe.refunds.list({ payment_intent: payment?.id as string })).data).toHaveLength(1)
    })
  })

  it('the refund refused: listed for a person, never sent again, and closed by hand with nothing sent', async () => {
    await onMo(async (stripe) => {
      await paidThenEnding(stripe)
      stripe.failNext('refunds.create', { kind: 'error', error: fakeStripeErrors.invalid('charge_disputed', 'This charge has been disputed.') })
      expect((await planItems(stripe)).map((item) => [item.outcome, item.reason])).toEqual([['left', 'refund_refused']])
      const { id, payment } = await onlyChange()
      expect(await listed()).toMatchObject([{ changeId: id, reason: 'refund_refused', words: PLAN_CHANGE_STUCK_WORDS['refund_refused'], close: { kind: 'held_plan_change', orderId: id } }])
      const calls = stripe.calls.length
      pastTheWindow()
      await planItems(stripe)
      expect(await close(id)).toMatchObject({ closed: true, kind: 'held_plan_change' })
      expect(stripe.calls.slice(calls).filter((call) => call.method.startsWith('refunds.create') || call.method.startsWith('paymentIntents.create'))).toEqual([])
      expect([await listed(), (await onlyChange()).status, (await onlyChange()).payment]).toEqual([[], 'failed', payment])
      expect(await close(id)).toMatchObject({ closed: false, reason: 'not_listed', message: PLAN_CHANGE_CLOSE_WORDS.notListed })
    })
  })

  it('a refund that fails later is listed in its own words', () => {
    expect(WATCH_WORDS.planChangeFailed(20, 'pi_1')).toContain('An automatic refund of £20.00 (payment pi_1) for a change of plan that wasn’t made'.replace('’', "'"))
  })

  it('one the automatic check is still working on can’t be closed by hand', async () => {
    await onMo(async (stripe) => {
      lose(stripe)
      await pressPlan('yearlingAll', UPGRADE)
      pastTheWindow()
      expect(await close((await onlyChange()).id)).toMatchObject({ closed: false, reason: 'still_checking' })
      expect((await onlyChange()).status).toBe('charging')
    })
  })

  it('another amount than was asked for, the other Stripe mode, and a refund somebody else made: each left for a person, the plan unchanged', async () => {
    const left = async (arrange: (stripe: FakeStripe, payment: string) => Promise<unknown> | void, reason: string) =>
      onMo(async (stripe) => {
        lose(stripe)
        await pressPlan('yearlingAll', UPGRADE)
        const [payment] = await taken(stripe)
        await arrange(stripe, payment?.id as string)
        pastTheWindow()
        expect((await planItems(stripe)).map((item) => [item.outcome, item.reason])).toEqual([['left', reason]])
        expect(await listed()).toMatchObject([{ reason, close: { kind: 'held_plan_change' } }])
        await nothingChanged()
      })
    await left((stripe, payment) => (stripe.markProcessing(payment), stripe.completeReaderPayment(payment, { amount: 100 })), 'amount_mismatch')
    await left((stripe) => void (stripe.keyLivemode = true), 'other_mode')
    await left((stripe, payment) => stripe.refunds.create({ payment_intent: payment }), 'refunded_elsewhere')
  })

  it('renewed in Stripe before it could be finished: the days paid for have gone, so the charge is given back', async () => {
    await onMo(async (stripe) => {
      lose(stripe)
      await pressPlan('yearlingAll', UPGRADE)
      pastTheWindow()
      stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: Date.UTC(2027, 0, 10, 9) / 1000 })
      expect((await planItems(stripe)).map((item) => item.outcome)).toEqual(['undone'])
      expect([(await membershipNow(db)).plan, paramsOf(stripe, 'refunds.create').length]).toEqual(['Foal - Core', 1])
    })
  })
})

describe('Stripe’s price, after the change is made', () => {
  it('no clear answer: the change stands, the answer says it is being confirmed, the email waits, and the automatic check sends it', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', noAnswer())
      const answer = await pressPlan('yearlingAll', UPGRADE)
      expect(answer).toMatchObject({ status: 200, data: { confirming: { message: PLAN_CHANGE_WORDS.confirming } } })
      expect([(await membershipNow(db)).plan, await stripePrice(stripe), sends.due]).toEqual(['Yearling - All-Access', PRICE.foal.monthly, []])
      expect(await owed()).toEqual([{ kind: 'membership_plan_changed', skipped: null, due: false }])
      // Nothing else is started on it meanwhile.
      expect((await quotePlan('champion')).data?.blocked?.reason).toBe('still_sending')
      pastTheWindow()
      expect((await openSteps()).map((step) => step.words)).toEqual([PLAN_CHANGE_STEP_WORDS.left(MO_SUBSCRIPTION)])
      await reconcileNow(stripe)
      expect([await stripePrice(stripe), await openSteps(), await taken(stripe)]).toMatchObject([PRICE.yearlingAll.monthly, [], [{ amount: 2000 }]])
    })
  })

  it('refused after an upgrade: the member has paid, so it stands; refused again by the automatic check, it is listed for a person and not sent any more', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      expect((await pressPlan('yearlingAll', UPGRADE)).data?.confirming).toEqual({ message: PLAN_CHANGE_WORDS.confirming })
      expect([(await membershipNow(db)).plan, (await onlyChange()).status]).toEqual(['Yearling - All-Access', 'done'])
      pastTheWindow()
      stripe.failNext('subscriptions.update', no())
      await reconcileNow(stripe)
      expect((await openSteps()).map((step) => step.words)).toEqual([PLAN_CHANGE_STEP_WORDS.refused(MO_SUBSCRIPTION)])
      const sent = paramsOf(stripe, 'subscriptions.update').length
      pastTheWindow()
      await reconcileNow(stripe)
      expect([paramsOf(stripe, 'subscriptions.update').length, paramsOf(stripe, 'refunds.create')]).toEqual([sent, []])
    })
  })

  it('Stripe’s notice of it, before, after or twice, changes neither the plan nor the dates', async () => {
    await onMo(async (stripe) => {
      const notice = () => dispatchStripeEvent(subscriptionUpdatedEvent(MO_SUBSCRIPTION, { cancelAt: null, periodEnd: RENEWAL_AT }), webhookRpc(db), stripe)
      await notice()
      expect(await membershipNow(db)).toEqual(AS_WAS)
      await pressPlan('yearlingAll', UPGRADE)
      const after = await membershipNow(db)
      await notice()
      await notice()
      expect([after.plan, await membershipNow(db), await orders()]).toMatchObject(['Yearling - All-Access', after, [{ total: '20.00' }]])
    })
  })
})

describe('at the renewal (WQ280, WQ281)', () => {
  const onYearlingAll: Prepare = (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
  const YEARLING_ALL = { ...AS_WAS, plan: 'Yearling - All-Access', addons: 2, left: 8 }
  const renewalDay = async () => {
    vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'))
    await db.query('SELECT public.allocate_membership_credit_periods()')
  }

  it('cheaper: nothing taken and nothing changed here; Stripe already on the coming price; the plan and its credits on the day', async () => {
    await onMo(async (stripe) => {
      const answer = await changePlanAsShown('foal')
      expect(answer.data).toMatchObject({ kind: 'renewal', amountCharged: '0.00', effectiveOn: '2026-12-10', price: '45.00', confirming: null })
      expect(await membershipNow(db)).toEqual(YEARLING_ALL)
      const change = await onlyChange()
      expect(change).toMatchObject({ status: 'scheduled', kind: 'renewal', on: '2026-12-10', amount: '0.00' })
      expect([writes(stripe).map(([method]) => method), await stripePrice(stripe), await taken(stripe)]).toEqual([['subscriptions.update'], PRICE.foal.monthly, []])
      expect(paramsOf(stripe, 'subscriptions.update')[0]).toMatchObject({ proration_behavior: 'none' })
      expect([await owed(), sends.due]).toMatchObject([[{ kind: 'membership_plan_change_scheduled' }], ['membership_plan_change_scheduled']])
      expect((await row())?.scheduled_plan_change).toEqual({ changeId: change.id, planId: PLAN.foal, name: 'Foal - Core', billing: 'monthly', price: '45.00', on: '2026-12-10' })
      expect((await quotePlan(null)).data).toMatchObject({ scheduled: { changeId: change.id }, current: { name: 'Yearling - All-Access' } })
      expect(refusalOf(await pressPlan('foal', { kind: 'renewal', amount: '0.00', price: '45.00', effectiveOn: '2026-12-10' }))).toEqual([409, 'CONFLICT', 'already_scheduled'])

      vi.setSystemTime(new Date('2026-12-09T23:30:00.000Z'))
      await db.query('SELECT public.allocate_membership_credit_periods()')
      expect(await membershipNow(db)).toMatchObject({ plan: 'Yearling - All-Access' })
      await renewalDay()
      expect(await membershipNow(db)).toEqual({ ...YEARLING_ALL, plan: 'Foal - Core', addons: 1, left: 4 })
      expect((await onlyChange()).status).toBe('done')
    }, onYearlingAll)
  })

  it('undone before the day: Stripe back on the old price, an email says so, and the renewal changes nothing', async () => {
    await onMo(async (stripe) => {
      const { data } = await changePlanAsShown('foal')
      expect((await undoPlan(data?.changeId as string)).data).toMatchObject({ changeId: data?.changeId, confirming: null })
      expect([await onlyChange(), await stripePrice(stripe), (await row())?.scheduled_plan_change]).toMatchObject([{ status: 'undone', end_reason: 'undone' }, PRICE.yearlingAll.monthly, undefined])
      expect((await owed()).map((one) => one.kind)).toEqual(['membership_plan_change_scheduled', 'membership_plan_change_undone'])
      expect(refusalOf(await undoPlan(data?.changeId as string))).toEqual([409, 'CONFLICT', 'nothing_scheduled'])
      await renewalDay()
      expect(await membershipNow(db)).toMatchObject({ plan: 'Yearling - All-Access', left: 8 })
    }, onYearlingAll)
  })

  it('replaced by another: one waiting at a time, and the last one chosen is the one that happens', async () => {
    await onMo(async (stripe) => {
      await changePlanAsShown('foal')
      expect((await quotePlan('yearling')).data?.change).toMatchObject({ kind: 'renewal', replaces: 'Foal - Core' })
      expect((await changePlanAsShown('yearling')).status).toBe(200)
      expect((await changeRows(db)).map((one) => [one.to_plan, one.status, one.end_reason])).toEqual([
        ['Foal - Core', 'undone', 'replaced'],
        ['Yearling - Core', 'scheduled', null],
      ])
      expect(await stripePrice(stripe)).toBe(PRICE.yearling.monthly)
      await renewalDay()
      expect(await membershipNow(db)).toMatchObject({ plan: 'Yearling - Core', left: 8 })
    }, onYearlingAll)
  })

  it('an upgrade takes its place only once it is paid for: declined, the scheduled change still stands', async () => {
    await onMo(async (stripe) => {
      await changePlanAsShown('foal')
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      expect((await changePlanAsShown('championAll')).status).toBe(402)
      expect([(await changeRows(db)).map((one) => one.status), await stripePrice(stripe)]).toEqual([['scheduled', 'failed'], PRICE.foal.monthly])
      expect((await changePlanAsShown('championAll')).data?.amountCharged).toBe('14.67')
      expect((await changeRows(db)).map((one) => [one.status, one.end_reason])).toEqual([['undone', 'replaced'], ['failed', null], ['done', null]])
      expect([(await membershipNow(db)).plan, await stripePrice(stripe)]).toEqual(['Champion - All-Access', PRICE.championAll.monthly])
      await renewalDay()
      expect((await membershipNow(db)).plan).toBe('Champion - All-Access')
    }, onYearlingAll)
  })

  it('Stripe refuses the press: everything back as it was, the one it replaced too, and no email', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', no())
      expect(refusalOf(await changePlanAsShown('foal'))).toEqual([409, 'CONFLICT', 'stripe_refused'])
      expect([await onlyChange(), await openSteps(), (await row())?.scheduled_plan_change]).toMatchObject([{ status: 'undone', end_reason: 'not_made' }, [], undefined])
      expect((await owed()).map((one) => one.skipped)).toEqual(['stripe_refused'])

      const first = (await changePlanAsShown('foal')).data?.changeId
      stripe.failNext('subscriptions.update', no())
      expect((await changePlanAsShown('yearling')).status).toBe(409)
      expect([(await row())?.scheduled_plan_change, await stripePrice(stripe), await openSteps()]).toMatchObject([{ changeId: first }, PRICE.foal.monthly, []])
    }, onYearlingAll)
  })

  it('an undo Stripe refused leaves the change waiting; undone again, one email says so, not two', async () => {
    await onMo(async (stripe) => {
      const changeId = (await changePlanAsShown('foal')).data?.changeId as string
      stripe.failNext('subscriptions.update', no())
      expect(refusalOf(await undoPlan(changeId))).toEqual([409, 'CONFLICT', 'stripe_refused'])
      expect([await onlyChange(), await stripePrice(stripe), await openSteps()]).toMatchObject([{ status: 'scheduled', end_reason: null }, PRICE.foal.monthly, []])
      expect((await undoPlan(changeId)).status).toBe(200)
      expect((await owed()).filter((one) => one.kind === 'membership_plan_change_undone').map((one) => one.skipped)).toEqual(['stripe_refused', null])
    }, onYearlingAll)
  })

  it('the plan they have is off sale: a change can be scheduled but not undone, as Stripe won’t go back to it', async () => {
    await onMo(async () => {
      const changeId = (await changePlanAsShown('foal')).data?.changeId as string
      await db.query('UPDATE membership_plans SET active = false WHERE id = $1::uuid', [PLAN.yearlingAll])
      expect(refusalOf(await undoPlan(changeId))).toEqual([409, 'CONFLICT', 'plan_off_sale'])
      expect((await onlyChange()).status).toBe('scheduled')
    }, onYearlingAll)
  })

  it('on the day itself it can’t be undone or replaced until the payment is in', async () => {
    await onMo(async () => {
      const changeId = (await changePlanAsShown('foal')).data?.changeId as string
      vi.setSystemTime(new Date('2026-12-10T00:30:00.000Z'))
      expect(refusalOf(await undoPlan(changeId))).toEqual([409, 'CONFLICT', 'renewal_due_today'])
      expect((await quotePlan('yearling')).data?.blocked?.reason).toBe('renewal_due_today')
    }, onYearlingAll)
  })

  describe('a cancellation', () => {
    const options = (stripe: FakeStripe) => ({ actor: { channel: 'staff', id: ID.staff, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }) as unknown as Parameters<typeof cancelMembership>[2]

    it('drops the change, puts the old price back after the end is set, and keeping the membership doesn’t bring it back', async () => {
      await onMo(async (stripe) => {
        await changePlanAsShown('foal')
        later(WINDOW_MS)
        await cancelMembership(db, ID.membership, options(stripe))
        expect(await onlyChange()).toMatchObject({ status: 'undone', end_reason: 'cancelled' })
        const updates = paramsOf(stripe, 'subscriptions.update').slice(1)
        expect(updates.map((one) => ('cancel_at' in one ? 'end' : 'price'))).toEqual(['end', 'price'])
        expect(await stripePrice(stripe)).toBe(PRICE.yearlingAll.monthly)
        later(WINDOW_MS)
        await undoMembershipCancel(db, ID.membership, options(stripe))
        expect([(await membershipNow(db)).ends, (await row())?.scheduled_plan_change, await stripePrice(stripe)]).toEqual([null, undefined, PRICE.yearlingAll.monthly])
      }, onYearlingAll)
    })

    it('refused by Stripe: the change is waiting again, at its price', async () => {
      await onMo(async (stripe) => {
        const changeId = (await changePlanAsShown('foal')).data?.changeId
        later(WINDOW_MS)
        stripe.failNext('subscriptions.update', no())
        await expect(cancelMembership(db, ID.membership, options(stripe))).rejects.toMatchObject({ code: 'CONFLICT' })
        expect([(await membershipNow(db)).ends, (await row())?.scheduled_plan_change, await stripePrice(stripe), await openSteps()]).toMatchObject([null, { changeId }, PRICE.foal.monthly, []])
      }, onYearlingAll)
    })
  })

  it('holds a payment date change, which says why', async () => {
    await onMo(async () => {
      await changePlanAsShown('foal')
      expect((await row())?.payment_date_change_blocked).toBe('A change of plan is scheduled for this membership. Undo it first')
    }, onYearlingAll)
  })
})

describe('monthly to yearly (WQ280)', () => {
  it('any yearly plan, at the renewal: Stripe’s price goes with the renewal’s own moment, always, so no year is given away; in the Herd from that day', async () => {
    await onMo(async (stripe) => {
      expect((await quotePlan('champion', 'yearly')).data?.change).toMatchObject({ kind: 'renewal', amount: '0.00', price: '1100.00', effectiveOn: '2026-12-10', joinsHerd: true })
      const answer = await changePlanAsShown('champion', 'yearly')
      expect(answer.data).toMatchObject({ kind: 'renewal', billing: 'yearly', amountCharged: '0.00', nextPaymentOn: '2026-12-10' })
      expect(paramsOf(stripe, 'subscriptions.update')).toMatchObject([{ items: [{ price: PRICE.champion.yearly }], trial_end: RENEWAL_AT, proration_behavior: 'none' }])
      expect([await stripePrice(stripe), stripe.subscriptionSettings(MO_SUBSCRIPTION)?.periodEnd, await taken(stripe)]).toEqual([PRICE.champion.yearly, RENEWAL_AT, []])
      expect(await membershipNow(db)).toMatchObject({ plan: 'Foal - Core', billing: 'monthly', herd: false, left: 4 })

      vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'))
      await db.query('SELECT public.allocate_membership_credit_periods()')
      expect(await membershipNow(db)).toMatchObject({ plan: 'Champion - Core', billing: 'yearly', herd: true, left: null, start: '2026-01-10' })
    }, set(`UPDATE customer_memberships SET is_herd = false WHERE id = '${ID.membership}'`))
  })

  it('undone, or replaced by a monthly plan: the way back carries the same moment', async () => {
    await onMo(async (stripe) => {
      const changeId = (await changePlanAsShown('foal', 'yearly')).data?.changeId as string
      await undoPlan(changeId)
      expect(paramsOf(stripe, 'subscriptions.update').at(-1)).toMatchObject({ items: [{ price: PRICE.foal.monthly }], trial_end: RENEWAL_AT })
      await changePlanAsShown('foal', 'yearly')
      await changePlanAsShown('deskOnly')
      expect(paramsOf(stripe, 'subscriptions.update').at(-1)).toMatchObject({ items: [{ price: PRICE.deskOnly.monthly }], trial_end: RENEWAL_AT })
      await changePlanAsShown('foal', 'yearly')
      // An upgrade now, while Stripe is on the yearly price.
      expect((await changePlanAsShown('yearlingAll')).data?.amountCharged).toBe('20.00')
      expect(paramsOf(stripe, 'subscriptions.update').at(-1)).toMatchObject({ items: [{ price: PRICE.yearlingAll.monthly }], trial_end: RENEWAL_AT })
      expect(stripe.subscriptionSettings(MO_SUBSCRIPTION)?.periodEnd).toBe(RENEWAL_AT)
    })
  })

  it('a yearly member’s upgrade: the difference for the rest of the year', async () => {
    await onMo(
      async (stripe) => {
        expect((await changePlanAsShown('yearlingAll', 'yearly')).data).toMatchObject({ kind: 'upgrade', amountCharged: '334.25', billing: 'yearly', nextPaymentOn: '2027-06-18' })
        expect([(await taken(stripe)).map((one) => one.amount), await stripePrice(stripe)]).toEqual([[33425], PRICE.yearlingAll.yearly])
      },
      async (seedDb, stripe) => {
        await onPlan(seedDb, stripe, 'foal', 'yearly')
        await seedDb.query("UPDATE customer_memberships SET next_renewal_date = '2027-06-18' WHERE id = $1::uuid", [ID.membership])
        stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: Date.UTC(2027, 5, 18, 8) / 1000 })
      }
    )
  })
})

describe('what else the club does, with a change of plan in the way', () => {
  const refundLine = (stripe: FakeStripe, orderId: string, line: string) =>
    refundOrderLines(
      db,
      orderId,
      { lineItemIds: [line], refundMethod: 'card', restock: { [line]: false }, confirmed: { amount: 20 } },
      { actor: { type: 'staff', id: ID.staff }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }
    )
  it('an upgrade’s order refunded: its £20 goes back to the card once, the plan stays, and the subscription isn’t touched', async () => {
    await onMo(async (stripe) => {
      await pressPlan('yearlingAll', UPGRADE)
      const { order_id: orderId, payment } = await onlyChange()
      const [line] = await db.query<{ id: string }>('SELECT id FROM order_line_items WHERE order_id = $1::uuid', [orderId])
      const shown = (await loadOrderRefundFigures(db, orderId as string))?.lines[0]
      expect([shown?.refundable, shown?.membership]).toEqual([20, undefined])
      const [now, updates] = [await membershipNow(db), paramsOf(stripe, 'subscriptions.update').length]
      expect(await refundLine(stripe, orderId as string, line?.id as string)).toMatchObject({ refundedAmount: 20, cardRefundedAmount: 20, orderPaymentStatus: 'refunded' })
      expect(paramsOf(stripe, 'refunds.create')).toMatchObject([{ payment_intent: payment, amount: 2000 }])
      expect([await membershipNow(db), paramsOf(stripe, 'subscriptions.cancel'), paramsOf(stripe, 'subscriptions.update').length]).toEqual([now, [], updates])
    })
  })

  const counts = async (name: keyof typeof PLAN) => {
    const plan = (await listPlans(db, { channel: 'staff', actor: { type: 'staff', id: ID.staff, role: 'admin', canManagePricing: true, canIssueRefunds: true } })).find((one) => one['id'] === PLAN[name])
    return [plan?.['members_monthly'], plan?.['members_yearly']]
  }
  const newPrice = (name: keyof typeof PLAN, prices: { monthlyPrice?: number; yearlyPrice?: number }, membersToMove: number) =>
    withSwitch('plan_changes', () => pressRoute<{ priceChange: { state: string; moved: number } }>(detailsRoute, 'POST', { email: REPLAY_USER.email, params: { planId: PLAN[name] }, body: { ...prices, membersToMove } }))

  it('the club changes a plan’s price: a member counts on the plan they renew on, not the one they have, and is moved to its new price', async () => {
    await onMo(
      async (stripe) => {
        expect([await counts('yearlingAll'), await counts('foal')]).toEqual([[1, 0], [0, 0]])
        await changePlanAsShown('foal')
        expect([await counts('yearlingAll'), await counts('foal')]).toEqual([[0, 0], [1, 0]])
        // The plan they are leaving: nobody to move, and Stripe stays on the coming plan.
        expect(await newPrice('yearlingAll', { monthlyPrice: 110 }, 0)).toMatchObject({ ok: true, data: { priceChange: { state: 'done', moved: 0 } } })
        expect(await stripePrice(stripe)).toBe(PRICE.foal.monthly)
        // The plan they are going to: told what it will cost, and moved.
        expect(await newPrice('foal', { monthlyPrice: 50 }, 1)).toMatchObject({ ok: true, data: { priceChange: { state: 'done', moved: 1 } } })
        const [now] = await db.query<{ id: string }>('SELECT stripe_price_id AS id FROM membership_plans WHERE id = $1::uuid', [PLAN.foal])
        expect([await stripePrice(stripe), (await row())?.['scheduled_plan_change']]).toMatchObject([now?.id, { name: 'Foal - Core', price: '50.00' }])
        expect(paramsOf(stripe, 'subscriptions.update').at(-1)).not.toHaveProperty('trial_end')
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })

  it('and for a member going yearly at their renewal, the new yearly price goes with the renewal’s own moment too', async () => {
    await onMo(async (stripe) => {
      await changePlanAsShown('foal', 'yearly')
      expect(await counts('foal')).toEqual([0, 1])
      expect(await newPrice('foal', { yearlyPrice: 500 }, 1)).toMatchObject({ ok: true, data: { priceChange: { state: 'done', moved: 1 } } })
      const [now] = await db.query<{ id: string }>('SELECT stripe_price_id_yearly AS id FROM membership_plans WHERE id = $1::uuid', [PLAN.foal])
      expect(paramsOf(stripe, 'subscriptions.update').at(-1)).toMatchObject({ items: [{ price: now?.id }], trial_end: RENEWAL_AT, proration_behavior: 'none' })
      expect([await stripePrice(stripe), stripe.subscriptionSettings(MO_SUBSCRIPTION)?.periodEnd, await taken(stripe)]).toEqual([now?.id, RENEWAL_AT, []])
    })
  })

  it('the daily look at how often each subscription renews leaves one going yearly alone until its renewal', async () => {
    await onMo(async (stripe) => {
      await changePlanAsShown('foal', 'yearly')
      pastTheWindow()
      // The scheduled run's own options: only it reads the intervals, each membership once a day.
      const daily = () => reconcile(db, stripe, { ...by(), maxItems: 50, budgetMs: 60_000, readIntervals: true })
      const read = async () => (await db.query("SELECT 1 FROM audit_log WHERE action = 'membership.frequency_read'")).length
      await daily()
      later(26 * 60 * 60_000)
      await daily()
      expect([await openSteps(), await read()]).toEqual([[], 0])
      // Undone, it is looked at like any other, and agrees.
      stripe.failNext('subscriptions.update', noAnswer())
      await undoPlan((await onlyChange()).id)
      // Its price is still on the way back to monthly: the step is what is listed, never a mistake in how often it renews.
      expect([await stripePrice(stripe), await checkFrequency(db, stripe, { membershipId: ID.membership, subscriptionId: MO_SUBSCRIPTION, frequency: 'monthly' }, by(), undefined)]).toMatchObject([PRICE.foal.yearly, { kind: 'read' }])
      pastTheWindow()
      await daily()
      await daily()
      expect([await openSteps(), await read()]).toEqual([[], 1])
    })
  })
})

describe('from Wix, waiting for a card (WQ366, Wayne’s fourth answer)', () => {
  const waiting =
    (left = 4): Prepare =>
    (seedDb) =>
      waitingMember(seedDb, { left })
  const WAITING = { ...AS_WAS, herd: false }

  it('dearer or cheaper, at once and free, with no call to Stripe and nothing else changed; back again counts what was used', async () => {
    await onMo(async (stripe) => {
      expect((await quotePlan('yearlingAll')).data).toMatchObject({ beforeFirstPayment: true, card: null, blocked: null, change: { kind: 'waiting', amount: '0.00', price: '105.00', sessionsLeft: 5 } })
      expect((await changePlanAsShown('yearlingAll')).data).toMatchObject({ kind: 'waiting', amountCharged: '0.00', sessionsLeft: 5, nextPaymentOn: '2026-12-10', confirming: null })
      expect(await membershipNow(db)).toEqual({ ...WAITING, plan: 'Yearling - All-Access', addons: 2, left: 5 })
      expect((await changePlanAsShown('deskOnly')).data).toMatchObject({ kind: 'waiting', sessionsLeft: 0 })
      expect((await changePlanAsShown('foal')).data).toMatchObject({ sessionsLeft: 1 })
      expect(await membershipNow(db)).toEqual({ ...WAITING, left: 1 })
      expect([stripe.calls, await orders(), (await changeRows(db)).map((one) => one.status)]).toEqual([[], [], ['done', 'done', 'done']])
      expect(await db.query('SELECT stripe_subscription_id AS sub, wix_order_id AS wix FROM customer_memberships WHERE id = $1::uuid', [ID.membership])).toEqual([{ sub: null, wix: 'wix-mo' }])
    }, waiting(1))
  })

  it('once the payment date has gone by: still free, for as long as the membership runs', async () => {
    await onMo(async (stripe) => {
      vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'))
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1::uuid", [ID.membership])
      expect((await changePlanAsShown('foalAll')).data).toMatchObject({ kind: 'waiting', amountCharged: '0.00' })
      expect([(await membershipNow(db)).plan, stripe.calls]).toEqual(['Foal - All-Access', []])
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1::uuid", [ID.membership])
      expect((await quotePlan('foal')).data?.blocked?.reason).toBe('not_active')
    }, waiting())
  })

  it('to yearly: waits for the first payment, still free', async () => {
    await onMo(async (stripe) => {
      expect((await changePlanAsShown('foal', 'yearly')).data).toMatchObject({ kind: 'renewal', effectiveOn: '2026-12-10', price: '490.00' })
      expect([await membershipNow(db), stripe.calls, (await onlyChange()).status]).toEqual([WAITING, [], 'scheduled'])
      // Changing plan after that takes its place.
      await changePlanAsShown('yearling')
      expect((await changeRows(db)).map((one) => [one.status, one.end_reason])).toEqual([['undone', 'replaced'], ['done', null]])
    }, waiting())
  })
})
