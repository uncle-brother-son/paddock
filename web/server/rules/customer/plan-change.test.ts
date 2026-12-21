import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchStripeEvent } from '@/app/api/stripe/webhook/dispatch'
import { POST as savedCardRoute } from '@/app/api/v1/staff/customers/[customerId]/saved-card/route'
import { POST as paymentDateRoute } from '@/app/api/v1/staff/memberships/[membershipId]/payment-date/route'
import { planChangeRefusalSchema } from '@/contracts'
import type { Db } from '@/server/db'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { drainOutbox, type DrainConfig, type EmailSender, type SendRequest } from '@/server/rules/email/drain'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { readOrderView } from '@/server/rules/orders/order-view'
import { customerMemberships, listMemberships } from '@/server/rules/memberships/list'
import { listOrderLines } from '@/server/rules/orders/admin'
import { reconcile } from '@/server/rules/orders/reconcile'
import { LOGINS_SQL, SAM } from '@/server/rules/testing/customer-changes'
import { ask, changePlanAsShown, changeRows, membershipNow, MO, onPlan, PLAN, PLANS_ON, pressPlan, PRICE, quotePlan, refusalOf, RENEWAL_AT, seedMember, STAFF_KEY, stripePrice, taken, TEN_DAYS_LEFT, undoPlan, useSessions, waitingMember, writes, type Press } from '@/server/rules/testing/plan-changes'
import { ID, MO_SUBSCRIPTION } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { invoiceEvent, webhookRpc } from '@/server/rules/testing/webhook'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { listCustomerMemberships } from './account-memberships'
import { listCustomerOrders } from './account-orders'
import { readCloseBlockers } from './close-blockers'
import { quoteCustomerMembershipCancel } from './membership-cancel'
import { listMembershipPayments } from './membership-payments'
import { CUSTOMER_PLAN_CHANGE_WORDS, planChangeRefusalWords } from './plan-change-words'

// Brief W96: the member's own change of plan on the website, through the customer routes, and what the rest of their account and their
// emails then say. The rule itself (the money, the credits, every refusal) is the desk's, held by memberships/plan-change.test.ts; here:
//  - only the signed-in member's own membership, only the plans the website shows, no permission asked;
//  - every refusal in the website's words, with nothing of Stripe's or staff's in it;
//  - the switch: both kinds, before anything is read;
//  - the Membership page, the payments and the orders name the plan each payment was for;
//  - the three emails, and a member from Wix: held until the Wix emails are on, and the first payment takes the new plan's price.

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
// The token here is the Supabase user's id (as cancels.test.ts).
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => {
  replayStripe.current = null
  return environment.stop()
})

type Prepare = (seedDb: Db, stripe: FakeStripe) => Promise<unknown> | void
async function onMo(work: (stripe: FakeStripe) => Promise<void>, prepare?: Prepare): Promise<void> {
  await replay(
    environment,
    {
      name: 'w96 customer plan change',
      async seed(seedDb, stripe) {
        await seedMember(seedDb, stripe)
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

const mine = (press: Press = {}): Press => ({ login: MO, ...press })
const reading = (stripe: FakeStripe) => ({ stripe: () => stripe, startedAt: Date.now() })
const page = async (stripe: FakeStripe, planChanges = true) => (await listCustomerMemberships(db, ID.member, { ...reading(stripe), planChanges })).memberships.find((one) => one.membershipId === ID.membership)
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
const UPGRADE = { kind: 'upgrade' as const, amount: '20.00', price: '105.00', effectiveOn: '2026-11-30' }
const CUSTOMER = { customerId: ID.member } as Parameters<typeof quoteCustomerMembershipCancel>[2]

describe('whose, which plans, and the switch', () => {
  it('the website’s plans alone: one with no page is not shown, and can’t be pressed', async () => {
    await onMo(async (stripe) => {
      const { status, data } = await quotePlan(null, 'monthly', mine())
      expect(status).toBe(200)
      expect(data?.plans.map((plan) => plan.name)).toEqual(['Foal - Core', 'Foal - All-Access', 'Yearling - Core', 'Yearling - All-Access', 'Champion - Core', 'Champion - All-Access'])
      expect(refusalOf(await pressPlan('deskOnly', { kind: 'renewal', amount: '0.00', price: '20.00', effectiveOn: '2026-12-10' }, 'monthly', mine()))).toEqual([409, 'CONFLICT', 'plan_unavailable'])
      expect(writes(stripe)).toEqual([])
    })
  })

  it('another customer’s membership, and one nobody has, read the same: not there. Signed out is 401', async () => {
    await onMo(async (stripe) => {
      const theirs = { ...mine(), login: SAM }
      for (const press of [theirs, mine({ membershipId: crypto.randomUUID() })]) {
        for (const answer of [await quotePlan('yearlingAll', 'monthly', press), await pressPlan('yearlingAll', UPGRADE, 'monthly', press), await undoPlan(crypto.randomUUID(), press)]) {
          expect([refusalOf(answer), answer.error?.message]).toEqual([[404, 'NOT_FOUND', 'membership_not_found'], planChangeRefusalWords('membership_not_found')])
        }
      }
      expect((await pressPlan('yearlingAll', UPGRADE, 'monthly', mine({ login: null }))).status).toBe(401)
      expect([stripe.calls, await changeRows(db)]).toEqual([[], []])
    })
  })

  it('off unless both kinds are on: the quote, the press and the undo; and the page offers no Change plan', async () => {
    await onMo(async (stripe) => {
      const without = (kind: string) => PLANS_ON.split(',').filter((one) => one !== kind).join(',')
      for (const kind of ['customer_memberships', 'member_plan_changes']) {
        const press = mine({ kinds: without(kind) })
        for (const answer of [await quotePlan(null, 'monthly', press), await pressPlan('yearlingAll', UPGRADE, 'monthly', press), await undoPlan(crypto.randomUUID(), press)]) {
          expect([answer.status, answer.error?.code, answer.error?.message, answer.error?.details?.kinds]).toEqual([501, 'ACCOUNT_PATH_OFF', CUSTOMER_PLAN_CHANGE_WORDS.switchedOff, [kind]])
        }
      }
      expect((await page(stripe))?.offers).toEqual({ cancel: true, changePlan: true })
      expect((await page(stripe, false))?.offers).toEqual({ cancel: true })
      expect(await changeRows(db)).toEqual([])
    })
  })

  it.each([
    ['set to end', "UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1::uuid"],
    ['past due', "UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1::uuid"],
    ['no next payment', 'UPDATE customer_memberships SET next_renewal_date = NULL WHERE id = $1::uuid'],
  ])('%s: not offered on the page', async (_name, set) => {
    await onMo(
      async (stripe) => expect((await page(stripe))?.offers).not.toHaveProperty('changePlan'),
      (seedDb) => seedDb.query(set, [ID.membership])
    )
  })

  it('W143: a plan with no Sanity page (a staff plan) offers no Change plan on the page; a website plan does, as before', async () => {
    await onMo(async (stripe) => {
      expect((await page(stripe))?.offers).toEqual({ cancel: true, changePlan: true })
      await db.query('UPDATE membership_plans SET sanity_plan_id = NULL WHERE id = $1::uuid', [PLAN.foal])
      expect((await page(stripe))?.offers).toEqual({ cancel: true })
    })
  })

  it('W143b: on a plan with no Sanity page (a staff plan) the member’s own quote and press are refused as plan_unavailable, in the website’s words; another’s is still not found; the desk changes it as before', async () => {
    await onMo(async (stripe) => {
      // A website plan: the member's own quote, as before.
      expect((await quotePlan('yearlingAll', 'monthly', mine())).status).toBe(200)
      await db.query('UPDATE membership_plans SET sanity_plan_id = NULL WHERE id = $1::uuid', [PLAN.foal])
      for (const answer of [await quotePlan(null, 'monthly', mine()), await quotePlan('yearlingAll', 'monthly', mine()), await pressPlan('yearlingAll', UPGRADE, 'monthly', mine())]) {
        expect([refusalOf(answer), answer.error?.message, answer.error?.details?.message]).toEqual([[409, 'CONFLICT', 'plan_unavailable'], planChangeRefusalWords('plan_unavailable'), planChangeRefusalWords('plan_unavailable')])
      }
      expect(refusalOf(await quotePlan('yearlingAll', 'monthly', { ...mine(), login: SAM }))).toEqual([404, 'NOT_FOUND', 'membership_not_found'])
      expect([writes(stripe), await changeRows(db)]).toEqual([[], []])
      // The desk (Retool): unchanged.
      expect((await quotePlan('yearlingAll')).status).toBe(200)
      expect((await changePlanAsShown('yearlingAll')).status).toBe(200)
      expect((await membershipNow(db)).plan).toBe('Yearling - All-Access')
    })
  })

  it('W143: a renewal that takes £0 (a staff plan) is no next payment on the page; a paid one, as before', async () => {
    await onMo(async (stripe) => {
      const paid = (await page(stripe))?.nextPayment
      expect(paid).toEqual({ amount: expect.stringMatching(/^[1-9]\d*\.\d\d$/), on: expect.any(String) })
      await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1::uuid', [PLAN.foal])
      expect((await page(stripe))?.nextPayment).toBeNull()
    })
    // A change booked in for the renewal, to a plan that takes £0: that renewal takes nothing either.
    await onMo(
      async (stripe) => {
        await changePlanAsShown('foal', 'monthly', mine())
        expect((await page(stripe))?.nextPayment).toEqual({ amount: expect.stringMatching(/^[1-9]\d*\.\d\d$/), on: expect.any(String) })
        await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1::uuid', [PLAN.foal])
        expect((await page(stripe))?.nextPayment).toBeNull()
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })
})

describe('the press', () => {
  it('the member’s own press is the desk’s rule with no permission asked: £20.00 once, the order marked online', async () => {
    await onMo(async (stripe) => {
      await useSessions(db, 3)
      const key = crypto.randomUUID()
      const answer = await pressPlan('yearlingAll', UPGRADE, 'monthly', mine({ key }))
      expect(answer.data).toMatchObject({ amountCharged: '20.00', sessionsLeft: 5, addonsLeft: 2, confirming: null })
      expect(await pressPlan('yearlingAll', UPGRADE, 'monthly', mine({ key }))).toMatchObject({ replayed: true, data: answer.data })
      expect([(await taken(stripe)).length, await stripePrice(stripe), (await changeRows(db))[0]?.channel]).toEqual([1, PRICE.yearlingAll.monthly, 'customer'])
      expect(await db.query('SELECT order_source AS source FROM orders')).toEqual([{ source: 'online' }])
      expect(await db.query("SELECT DISTINCT actor_type AS by, actor_id AS who FROM audit_log WHERE action = 'membership.plan_change'")).toEqual([{ by: 'customer', who: ID.member }])
    })
  })

  const words: Array<[string, string, (stripe: FakeStripe) => unknown, string]> = [
    ['declined', 'payment_failed', (stripe) => stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() }), 'Your card was declined. Nothing has been taken and your plan hasn’t changed. Please try again, or use another card.'],
    ['needing approval', 'payment_needs_authentication', (stripe) => stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.authenticationRequired() }), 'Your bank wants you to approve this payment, which we can’t do from here. Nothing has been taken and your plan hasn’t changed. Please call us and we’ll help.'],
    ['no clear answer', 'payment_unconfirmed', (stripe) => stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.server() }), 'We’re still confirming this payment. Please don’t try again: we’ll either finish the change or refund you.'],
    ['Stripe not read', 'stripe_unread', (stripe) => stripe.failNext('subscriptions.retrieve', { kind: 'error', error: fakeStripeErrors.server() }), 'We couldn’t reach our payment provider, so nothing has changed. Please try again in a few minutes.'],
    ['a price that differs', 'price_differs', (stripe) => stripe.addPrice(PRICE.yearlingAll.monthly, 9900, 'month'), CUSTOMER_PLAN_CHANGE_WORDS.getInTouch],
    ['Stripe past due', 'stripe_differs', (stripe) => stripe.setSubscription(MO_SUBSCRIPTION, { status: 'past_due' }), CUSTOMER_PLAN_CHANGE_WORDS.getInTouch],
  ]
  it.each(words)('%s: in the website’s words, with nothing of Stripe’s or staff’s', async (_name, reason, arrange, expected) => {
    await onMo(async (stripe) => {
      arrange(stripe)
      const answer = await pressPlan('yearlingAll', UPGRADE, 'monthly', mine())
      expect([answer.error?.details?.reason, answer.error?.message, answer.error?.details?.message]).toEqual([reason, expected, expected])
      expect(planChangeRefusalSchema.safeParse(answer.error?.details).success).toBe(true)
      expect(JSON.stringify(answer.error)).not.toMatch(/stripe(?!_)|manager|Orders page|\bpi_|\bsub_/i)
      expect((await membershipNow(db)).plan).toBe('Foal - Core')
    })
  })

  it('the figures changed: the quote as it now stands, in the website’s plans', async () => {
    await onMo(async () => {
      const answer = await pressPlan('yearlingAll', { ...UPGRADE, amount: '1.00' }, 'monthly', mine())
      expect([answer.error?.code, answer.error?.details?.quote?.change?.amount, answer.error?.details?.quote?.plans.length]).toEqual(['TOTAL_CHANGED', '20.00', 6])
    })
  })

  it('Stripe’s price not confirmed yet: done, and said in the website’s words', async () => {
    await onMo(async (stripe) => {
      stripe.failNext('subscriptions.update', { kind: 'error', error: fakeStripeErrors.server() })
      expect((await pressPlan('yearlingAll', UPGRADE, 'monthly', mine())).data?.confirming).toEqual({ message: CUSTOMER_PLAN_CHANGE_WORDS.confirming })
    })
  })

  it('a change booked in at the desk can be undone by the member, and one of theirs at the desk', async () => {
    await onMo(
      async () => {
        const desk = (await changePlanAsShown('foal')).data?.changeId as string
        expect((await undoPlan(desk, mine())).status).toBe(200)
        const own = (await changePlanAsShown('foal', 'monthly', mine())).data?.changeId as string
        expect((await undoPlan(own)).status).toBe(200)
        expect((await changeRows(db)).map((one) => [one.channel, one.status])).toEqual([['staff', 'undone'], ['customer', 'undone']])
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })
})

describe('the rest of the account', () => {
  it('the payment has its own line and receipt, with its VAT; what came before keeps the plan it was for', async () => {
    await onMo(async (stripe) => {
      await pressPlan('yearlingAll', UPGRADE, 'monthly', mine())
      const [change] = await changeRows(db)
      const { payments } = await listMembershipPayments(db, ID.member, reading(stripe))
      expect(payments.filter((one) => one.kind === 'plan_change')).toMatchObject([{ kind: 'plan_change', name: 'Yearling - All-Access', amount: '20.00', paidOn: '2026-11-30', refund: 'none' }])
      const { order } = await readOrderView(db, change?.order_id as string, { customerId: ID.member } as unknown as Parameters<typeof readOrderView>[2])
      expect(order).toMatchObject({ memberships: [], membershipCharges: [{ kind: 'plan_change', name: 'Yearling - All-Access', price: '20.00', refunded: false }], totals: { vatIncluded: '3.33' } })
      expect((await listCustomerOrders(db, ID.member)).orders[0]).toMatchObject({ items: [{ kind: 'plan_change', name: 'Yearling - All-Access' }] })
      // As the desk's Orders page names its line.
      expect((await listOrderLines(db, change?.order_id as string, { channel: 'customer', customerId: ID.member } as Parameters<typeof listOrderLines>[2])).map((line) => line.item_name)).toEqual(['Change of plan: Yearling - All-Access'])
    })
  })

  it.each([
    ['not in it yet: the day they join', ['2026-09-10', false, null], { member: false, on: '2027-03-10' }],
    ['kept out by hand: no day', ['2026-09-10', false, false], { member: false, on: null }],
    ['in it', ['2026-01-10', true, null], { member: true, on: null }],
  ] as const)('the quote gives the Herd as the Membership page does: %s', async (_name, set, herd) => {
    await onMo(
      async (stripe) => {
        expect([(await quotePlan('yearlingAll', 'monthly', mine())).data?.herd, (await quotePlan('yearlingAll')).data?.herd]).toEqual([herd, herd])
        const shown = (await page(stripe))?.herd
        expect(shown?.member).toBe(herd.member)
        if (!herd.member) expect(shown).toEqual(herd)
      },
      (seedDb) => seedDb.query('UPDATE customer_memberships SET start_date = $2::date, is_herd = $3::boolean, herd_override = $4::boolean WHERE id = $1::uuid', [ID.membership, ...set])
    )
  })

  it('a change booked in: the page says it, and the next payment is the coming plan’s', async () => {
    await onMo(
      async (stripe) => {
        const changeId = (await changePlanAsShown('foal', 'monthly', mine())).data?.changeId
        expect(await page(stripe)).toMatchObject({ name: 'Yearling - All-Access', scheduledPlan: { changeId, name: 'Foal - Core', billing: 'monthly', price: '45.00', on: '2026-12-10' }, nextPayment: { amount: '45.00', on: '2026-12-10' } })
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })

  it('Cancel membership says a change booked in is dropped with it; and a membership that ends today says so', async () => {
    await onMo(
      async (stripe) => {
        const quote = () => quoteCustomerMembershipCancel(db, ID.membership, CUSTOMER, reading(stripe))
        expect(await quote()).not.toHaveProperty('dropsPlanChange')
        await changePlanAsShown('foal', 'monthly', mine())
        later(20)
        expect(await quote()).toMatchObject({ canCancel: true, dropsPlanChange: true })
        expect(await quote()).not.toHaveProperty('endsToday')
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
    // From Wix, its payment date gone by with no card: a cancel ends it at once.
    await onMo(
      async (stripe) => {
        vi.setSystemTime(new Date('2026-12-11T10:00:00.000Z'))
        expect(await quoteCustomerMembershipCancel(db, ID.membership, CUSTOMER, reading(stripe))).toMatchObject({ canCancel: true, endsToday: true })
      },
      (seedDb) => waitingMember(seedDb)
    )
  })

  it('an account can’t be closed while a change’s charge is held', async () => {
    await onMo(async (stripe) => {
      const before = (await readCloseBlockers(db, ID.member)).length
      stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.server() })
      await pressPlan('yearlingAll', UPGRADE, 'monthly', mine())
      later(20)
      expect((await readCloseBlockers(db, ID.member)).length).toBe(before + 1)
    })
  })
})

// --- The emails

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w96-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const DRAIN: DrainConfig = { ...CONFIG, from: 'The Paddock <hello@paddock.test>' }
const sent: SendRequest[] = []
const sender: EmailSender = { send: async (request) => (sent.push(request), { outcome: 'sent', id: `resend-${sent.length}` }) }
const drainAll = () => drainOutbox(db, sender, DRAIN, { filter: { all: true }, limit: 20 })
beforeEach(() => void (sent.length = 0))
const ROWS_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE kind = $1 ORDER BY email_outbox.created_at, key`
const composed = async (kind: string) => {
  const row = (await db.query<OutboxRow>(ROWS_SQL, [kind])).at(-1)
  if (!row) throw new Error(`No ${kind} email is owed.`)
  return composeEmail(db, row, CONFIG)
}
async function emailOf(kind: string): Promise<ComposedEmail & { flat: string }> {
  const made = await composed(kind)
  if (made.kind !== 'email') throw new Error(`${kind} made no email: ${JSON.stringify(made)}`)
  return { ...made.email, flat: JSON.stringify(made.email).replace(/ | /g, ' ') }
}
const subjects = () => sent.map((one) => (one as unknown as { subject: string }).subject)

describe('the emails (WQ283)', () => {
  it('done: what was charged, the credits left, the next payment, and the receipt', async () => {
    await onMo(async () => {
      await useSessions(db, 3)
      await changePlanAsShown('yearlingAll')
      const { flat, subject } = await emailOf('membership_plan_changed')
      expect(subject).toBe('Your membership plan has changed')
      for (const words of ['we’ve changed your membership from Foal - Core to Yearling - All-Access.', '£20, the difference for the days left until your next payment.', '5 sessions left to use before', '2 add-on credits left', '£105 on 10 December 2026']) expect(flat).toContain(words)
      expect(flat).toContain(`/account/orders/${(await changeRows(db))[0]?.order_id}`)
      expect(flat).not.toContain('Peak')
    })
  })

  it('done, dearer but a lower level: Peak has stopped, and sessions already booked are kept', async () => {
    await onMo(
      async () => {
        await changePlanAsShown('champion')
        const { flat } = await emailOf('membership_plan_changed')
        expect(flat).toContain('Unlimited sessions')
        expect(flat).toContain('Your new plan doesn’t cover Peak sessions. Sessions you’ve already booked aren’t affected.')
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })

  it('booked in: the plan and the day, and the price from then; not sent once it is undone, which sends one of its own', async () => {
    await onMo(async () => {
      const changeId = (await changePlanAsShown('champion', 'yearly')).data?.changeId as string
      const scheduled = await emailOf('membership_plan_change_scheduled')
      for (const words of ['your membership will change from Foal - Core (monthly) to Champion - Core (yearly) on', 'From then on you’ll pay £1,100 a year.', 'There’s nothing to pay now.', 'You’ll join the Herd that day.']) expect(scheduled.flat).toContain(words)
      await undoPlan(changeId)
      expect(await composed('membership_plan_change_scheduled')).toMatchObject({ kind: 'skip' })
      const undone = await emailOf('membership_plan_change_undone')
      expect([undone.subject, undone.flat.includes('your change to Champion - Core (yearly) won’t go ahead. You’re staying on Foal - Core (monthly).'), undone.flat.includes('£45 on 10 December 2026')]).toEqual(['You’re keeping your current plan', true, true])
    }, (seedDb) => seedDb.query('UPDATE customer_memberships SET is_herd = false WHERE id = $1::uuid', [ID.membership]))
  })

  it('W142 (WQ524): a plan that takes £0 has no next payment to tell of, done or undone', async () => {
    await onMo(async () => {
      await changePlanAsShown('yearlingAll')
      await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1::uuid', [PLAN.yearlingAll])
      const done = await emailOf('membership_plan_changed')
      expect(done.flat).toContain('£20, the difference for the days left until your next payment.')
      for (const words of ['Your next payment:', '£0 on']) expect(done.flat).not.toContain(words)
    })
    await onMo(async () => {
      await undoPlan((await changePlanAsShown('champion', 'yearly')).data?.changeId as string)
      await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1::uuid', [PLAN.foal])
      const undone = await emailOf('membership_plan_change_undone')
      expect(undone.flat).toContain('You’re staying on Foal - Core (monthly).')
      for (const words of ['Your next payment:', '£0 on']) expect(undone.flat).not.toContain(words)
    })
  })

  it('undone, then another chosen: only the one that stands is told of', async () => {
    await onMo(
      async () => {
        await undoPlan((await changePlanAsShown('foal')).data?.changeId as string)
        await changePlanAsShown('yearling')
        later(20)
        await drainAll()
        expect(subjects()).toEqual(['Your membership plan is going to change'])
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })

  it('the renewal itself sends no second email for a change booked in', async () => {
    await onMo(
      async () => {
        await changePlanAsShown('foal')
        const owed = async () => (await db.query("SELECT 1 FROM email_outbox WHERE kind LIKE 'membership_plan%'")).length
        expect(await owed()).toBe(1)
        vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'))
        await db.query('SELECT public.allocate_membership_credit_periods()')
        expect([(await membershipNow(db)).plan, await owed()]).toEqual(['Foal - Core', 1])
      },
      (seedDb, stripe) => onPlan(seedDb, stripe, 'yearlingAll')
    )
  })
})

describe('a member from Wix (WQ366)', () => {
  const wixEmails = (on: boolean) => db.query('INSERT INTO email_settings (id, wix_emails) VALUES (true, $1::boolean) ON CONFLICT (id) DO UPDATE SET wix_emails = excluded.wix_emails', [on])
  async function addCard(stripe: FakeStripe): Promise<number> {
    const intent = await stripe.setupIntents.create({ customer: 'cus_member', payment_method_types: ['card_present'], usage: 'off_session' })
    stripe.completeReaderSetup(intent.id, { generatedCard: 'pm_mos_card' })
    vi.setSystemTime(Date.now() + 1000)
    vi.stubEnv('ORDER_SWITCH', PLANS_ON)
    const response = await savedCardRoute(
      new Request(`https://worker.test/api/v1/staff/customers/${ID.member}/saved-card`, {
        method: 'POST',
        headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
        body: JSON.stringify({ setupIntentId: intent.id }),
      }),
      { params: Promise.resolve({ customerId: ID.member }) }
    )
    return response.status
  }
  const created = (stripe: FakeStripe) => stripe.calls.filter((call) => call.method === 'subscriptions.create').map((call) => call.params as Record<string, unknown>)

  it('they switch themselves, free; the email waits for the Wix emails, then says nothing was charged and what the first payment is', async () => {
    await onMo(async (stripe) => {
      await wixEmails(false)
      expect((await page(stripe))?.offers).toMatchObject({ changePlan: true })
      expect((await changePlanAsShown('yearlingAll', 'monthly', mine())).data).toMatchObject({ kind: 'waiting', amountCharged: '0.00' })
      expect(await page(stripe)).toMatchObject({ name: 'Yearling - All-Access', nextPayment: { amount: '105.00', on: '2026-12-10' }, waitingForCard: { settingUp: false } })
      later(60)
      await drainAll()
      expect(sent).toEqual([])
      const { flat } = await emailOf('membership_plan_changed')
      for (const words of ['There was nothing to pay for the change.', 'Your first payment with us:', '£105 on 10 December 2026', 'Add a card in your account before then, so it goes through.']) expect(flat).toContain(words)
      await wixEmails(true)
      await drainAll()
      expect(subjects()).toContain('Your membership plan has changed')
    }, (seedDb) => waitingMember(seedDb))
  })

  it('then a card: the subscription is made at the new plan’s price, for the same day, and nothing is taken before it', async () => {
    await onMo(async (stripe) => {
      await changePlanAsShown('yearlingAll', 'monthly', mine())
      expect(await addCard(stripe)).toBe(200)
      expect(created(stripe)).toMatchObject([{ items: [{ price: PRICE.yearlingAll.monthly }], trial_end: Date.UTC(2026, 11, 10, 12) / 1000, metadata: { membership_plan_id: PLAN.yearlingAll } }])
      expect([await taken(stripe), (await membershipNow(db)).renewal]).toEqual([[], '2026-12-10'])
      // Set up, and its first payment still to come: still free, and Stripe is moved to the plan chosen.
      later(20)
      expect((await changePlanAsShown('foal', 'monthly', mine())).data).toMatchObject({ kind: 'waiting', amountCharged: '0.00' })
      expect(stripe.calls.filter((call) => call.method === 'subscriptions.update').at(-1)?.params).toMatchObject({ items: [{ price: PRICE.foal.monthly }], proration_behavior: 'none' })
      expect(await taken(stripe)).toEqual([])
    }, (seedDb) => waitingMember(seedDb))
  })

  it('once the first payment here is taken it is free no longer: dearer is charged for the days left, cheaper waits for the renewal', async () => {
    await onMo(async (stripe) => {
      expect(await addCard(stripe)).toBe(200)
      const sub = (await db.query<{ id: string }>('SELECT stripe_subscription_id AS id FROM customer_memberships WHERE id = $1::uuid', [ID.membership]))[0]?.id as string
      expect((await quotePlan('yearlingAll', 'monthly', mine())).data).toMatchObject({ beforeFirstPayment: true, change: { kind: 'waiting', amount: '0.00' } })
      vi.setSystemTime(new Date('2026-12-10T13:05:00.000Z'))
      stripe.startRenewal(sub)
      const paid = stripe.renewalPays(sub)
      const notice = invoiceEvent('invoice.paid', sub, { id: paid.invoice, periodEnd: stripe.subscriptionSettings(sub)?.periodEnd as number, amountPaid: 4500 })
      expect((await dispatchStripeEvent(notice, webhookRpc(db), stripe)).detail).toMatchObject({ action: 'reactivated' })
      expect((await membershipNow(db)).renewal).toBe('2027-01-10')
      vi.setSystemTime(new Date('2026-12-31T10:00:00.000Z'))
      expect((await quotePlan('foalAll', 'monthly', mine())).data).toMatchObject({ beforeFirstPayment: false })
      // £60 a month more, 10 of the month's 31 days left.
      const charged = () => stripe.calls.filter((call) => call.method === 'paymentIntents.create').map((call) => (call.params as { amount: number }).amount)
      expect((await changePlanAsShown('yearlingAll', 'monthly', mine())).data).toMatchObject({ kind: 'upgrade', amountCharged: '19.35' })
      expect(charged()).toEqual([1935])
      expect((await changePlanAsShown('foal', 'monthly', mine())).data).toMatchObject({ kind: 'renewal', amountCharged: '0.00', effectiveOn: '2027-01-10' })
      expect([charged(), (await membershipNow(db)).plan]).toEqual([[1935], 'Yearling - All-Access'])
    }, (seedDb) => waitingMember(seedDb))
  })

  it('the payment date moved before the first payment here: still free until that payment is taken, and not after it, whatever is moved then', async () => {
    await onMo(async (stripe) => {
      expect(await addCard(stripe)).toBe(200)
      const sub = (await db.query<{ id: string }>('SELECT stripe_subscription_id AS id FROM customer_memberships WHERE id = $1::uuid', [ID.membership]))[0]?.id as string
      const free = async () => (await quotePlan('championAll', 'monthly', mine())).data?.beforeFirstPayment
      const moved = async (from: string, to: string, days: number) => {
        await db.query("INSERT INTO membership_payment_date_changes (membership_id, old_renewal_date, new_renewal_date, extra_days, amount_charged, status) VALUES ($1::uuid, $2::date, $3::date, $4::int, 14.52, 'done')", [ID.membership, from, to, days])
        await db.query('UPDATE customer_memberships SET next_renewal_date = $2::date WHERE id = $1::uuid', [ID.membership, to])
        await stripe.subscriptions.update(sub, { trial_end: Date.parse(`${to}T12:00:00Z`) / 1000, proration_behavior: 'none' })
      }
      // The desk's Change payment date refuses it (the test below), so the moved date is put in by hand. One that failed moved nothing, and counts for nothing.
      await db.query("INSERT INTO membership_payment_date_changes (membership_id, old_renewal_date, new_renewal_date, extra_days, amount_charged, status) VALUES ($1::uuid, '2026-12-10', '2026-12-20', 10, 14.52, 'failed')", [ID.membership])
      expect(await free()).toBe(true)

      await moved('2026-12-10', '2026-12-20', 10)
      later(20)
      expect((await quotePlan('yearlingAll', 'monthly', mine())).data).toMatchObject({ beforeFirstPayment: true, change: { kind: 'waiting', amount: '0.00', nextPaymentOn: '2026-12-20' } })
      expect((await changePlanAsShown('yearlingAll', 'monthly', mine())).data).toMatchObject({ kind: 'waiting', amountCharged: '0.00' })
      expect(await taken(stripe)).toEqual([])

      vi.setSystemTime(new Date('2026-12-20T13:05:00.000Z'))
      stripe.startRenewal(sub)
      const paid = stripe.renewalPays(sub)
      await dispatchStripeEvent(invoiceEvent('invoice.paid', sub, { id: paid.invoice, periodEnd: stripe.subscriptionSettings(sub)?.periodEnd as number, amountPaid: 10500 }), webhookRpc(db), stripe)
      expect((await membershipNow(db)).renewal).toBe('2027-01-20')
      vi.setSystemTime(new Date('2027-01-10T10:00:00.000Z'))
      // £44 a month more, 10 of the month's 31 days left.
      expect((await quotePlan('championAll', 'monthly', mine())).data).toMatchObject({ beforeFirstPayment: false, change: { kind: 'upgrade', amount: '14.19' } })
      await moved('2027-01-20', '2027-01-30', 10)
      expect(await free()).toBe(false)
    }, (seedDb) => waitingMember(seedDb))
  })

  it('Change payment date is greyed until the first payment here, with its own words, before and after a card is saved; the press says the same and sends nothing', async () => {
    await onMo(async (stripe) => {
      const WORDS = "This member's first payment here hasn't happened yet. The date can be changed after it."
      const blocked = async () => [
        (await listMemberships(db, {} as Parameters<typeof listMemberships>[1])).find((one) => one.id === ID.membership)?.payment_date_change_blocked,
        (await customerMemberships(db, ID.member)).find((one) => one.id === ID.membership)?.payment_date_change_blocked,
      ]
      const press = () => ask(paymentDateRoute, 'payment-date', { newRenewalDate: '2026-12-20', confirmed: { amount: 14.52 } })
      const changes = async () => db.query('SELECT status FROM membership_payment_date_changes WHERE membership_id = $1::uuid', [ID.membership])

      expect(await blocked()).toEqual([WORDS, WORDS])
      expect(await addCard(stripe)).toBe(200)
      expect(await blocked()).toEqual([WORDS, WORDS])
      const before = stripe.calls.length
      const refused = await press()
      expect([refusalOf(refused), refused.error?.message]).toEqual([[409, 'CONFLICT', 'refused'], WORDS])
      expect([stripe.calls.length, await changes(), (await membershipNow(db)).renewal]).toEqual([before, [], '2026-12-10'])

      const sub = (await db.query<{ id: string }>('SELECT stripe_subscription_id AS id FROM customer_memberships WHERE id = $1::uuid', [ID.membership]))[0]?.id as string
      vi.setSystemTime(new Date('2026-12-10T13:05:00.000Z'))
      stripe.startRenewal(sub)
      const paid = stripe.renewalPays(sub)
      await dispatchStripeEvent(invoiceEvent('invoice.paid', sub, { id: paid.invoice, periodEnd: stripe.subscriptionSettings(sub)?.periodEnd as number, amountPaid: 4500 }), webhookRpc(db), stripe)
      expect((await membershipNow(db)).renewal).toBe('2027-01-10')
      expect(await blocked()).toEqual([null, null])
    }, (seedDb) => waitingMember(seedDb))
  })

  it('monthly to yearly: booked in for the first payment, which is the year’s; made yearly with the card, whatever day it comes', async () => {
    await onMo(async (stripe) => {
      expect((await changePlanAsShown('foal', 'yearly', mine())).data).toMatchObject({ kind: 'renewal', amountCharged: '0.00', effectiveOn: '2026-12-10' })
      expect(await page(stripe)).toMatchObject({ nextPayment: { amount: '490.00', on: '2026-12-10' }, scheduledPlan: { billing: 'yearly', price: '490.00' } })
      expect(await addCard(stripe)).toBe(200)
      expect(created(stripe)).toMatchObject([{ items: [{ price: PRICE.foal.yearly }], metadata: { billing_frequency: 'yearly' } }])
      expect(await membershipNow(db)).toMatchObject({ billing: 'monthly', herd: false })
      vi.setSystemTime(new Date('2026-12-10T13:00:00.000Z'))
      await reconcileNow(stripe)
      await db.query('SELECT public.allocate_membership_credit_periods()')
      expect(await membershipNow(db)).toMatchObject({ plan: 'Foal - Core', billing: 'yearly', herd: true, left: 4 })
    }, (seedDb) => waitingMember(seedDb))
  })

  it('RENEWAL_AT is the fake’s, 09:00; a membership made here from Wix renews at noon', () => {
    expect(RENEWAL_AT).toBe(Date.UTC(2026, 11, 10, 9) / 1000)
  })
})
