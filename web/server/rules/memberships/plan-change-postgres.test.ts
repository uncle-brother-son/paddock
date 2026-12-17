import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { holdingAfter, outcomeOf, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { applyPriceChange, changeStartedEntry, makeChangePrices, type PriceChange } from '@/server/rules/catalog/plan-stripe'
import { audit } from '@/server/audit'
import { cancelMembership } from './cancel'
import { changePaymentDate, londonDateOfSeconds, paymentDateQuote } from './payment-date'
import { changePlan, planChangeQuote, undoPlanChange } from './plan-change'

// Brief W96: a change of plan against something else on the same membership at the same moment, on real Postgres (each press on its own
// connection). The first is held inside its transaction until Postgres itself reports the second as waiting for it, so no race passes
// by timing. What must hold: they take turns, nothing deadlocks, the card is charged once at most, and the second goes by what the
// first left.

let pg: RealPostgres
let first: Db
let second: Db
let staffId = ''
let members = 0
let plans = { core: '', dear: '', cheap: '' }
let stripe: FakeStripe
let m = { customer: '', membership: '', subscription: '', stripeCustomer: '' }

const tag = () => crypto.randomUUID().slice(0, 8)
async function plan(name: string, monthly: number): Promise<string> {
  const t = tag()
  stripe.addProduct(`prod_${t}`)
  stripe.addPrice(`price_m_${t}`, monthly * 100, 'month')
  stripe.addPrice(`price_y_${t}`, monthly * 1000, 'year')
  return fixtures.plan(first, {
    name: `${name} ${t}`,
    level: 'core',
    sessions_included: 4,
    addons_included: 1,
    price_monthly: monthly.toFixed(2),
    price_yearly: (monthly * 10).toFixed(2),
    stripe_product_id: `prod_${t}`,
    stripe_price_id: `price_m_${t}`,
    stripe_price_id_yearly: `price_y_${t}`,
  })
}

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  staffId = await insert(first, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w96-race@example.com', can_issue_refunds: true, can_manage_pricing: true })
})
afterAll(() => pg.stop())
beforeEach(async () => {
  members += 1
  stripe = new FakeStripe({ idTag: `w96r${members}` })
  plans = { core: await plan('Core', 40), dear: await plan('Dear', 100), cheap: await plan('Cheap', 20) }
  const subscription = `sub_w96_${members}`
  const stripeCustomer = `cus_w96_${members}`
  const customer = await fixtures.customer(first, { stripe_customer_id: stripeCustomer, saved_payment_method_id: `pm_w96_${members}`, saved_card_last4: '4242', saved_card_brand: 'visa' })
  const membership = await fixtures.membership(first, { customer_id: customer, plan_id: plans.core, billing_frequency: 'monthly', subscription_status: 'active', stripe_subscription_id: subscription })
  const [row] = await first.query<{ price: string }>('SELECT stripe_price_id AS price FROM membership_plans WHERE id = $1', [plans.core])
  stripe.addCustomer(stripeCustomer)
  stripe.addSubscription(subscription, stripeCustomer, row?.price as string)
  const renews = londonDateOfSeconds(stripe.subscriptionSettings(subscription)?.periodEnd as number)
  await first.query("UPDATE customer_memberships SET start_date = (now() AT TIME ZONE 'Europe/London')::date - 200, next_renewal_date = $1::date WHERE id = $2", [renews, membership])
  m = { customer, membership, subscription, stripeCustomer }
})

const actor = () => ({ channel: 'staff' as const, id: staffId, canIssueRefunds: true })
const press = () => ({ actor: actor(), requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }) as unknown as Parameters<typeof changePlan>[3]
async function confirmed(planId: string) {
  const { change } = await planChangeQuote(first, m.membership, { planId, billing: 'monthly' }, { actor: actor() })
  if (!change) throw new Error('The quote showed no change.')
  const { kind, amount, price, effectiveOn } = change
  return { planId, billing: 'monthly' as const, confirmed: { kind, amount, price, effectiveOn } }
}
const statuses = async () => (await first.query<{ status: string }>('SELECT status FROM membership_plan_changes WHERE membership_id = $1 ORDER BY created_at, id', [m.membership])).map((row) => row.status)
const planNow = async () => (await first.query<{ plan: string }>('SELECT plan_id AS plan FROM customer_memberships WHERE id = $1', [m.membership]))[0]?.plan
const paid = () => stripe.calls.filter((call) => call.method === 'paymentIntents.create').length
/** The first press held after `statement`, the second waiting on it, then both ends. */
async function race<A, B>(start: (db: Db) => Promise<A>, statement: string, then: (db: Db) => Promise<B>, waitsOn: string) {
  const held = holdingAfter(first, (sql) => sql.startsWith(statement))
  const one = outcomeOf(start(held.db))
  const holder = await held.holding
  const two = outcomeOf(then(second))
  expect(await waitingOn(pg, await sessionBlockedBy(pg, holder))).toEqual([waitsOn])
  held.release()
  return [await one, await two] as const
}
const RECORDED = 'INSERT INTO membership_plan_changes'

describe('at the same moment', () => {
  it('two upgrades: the second waits, is refused, and the card is charged once', async () => {
    const input = await confirmed(plans.dear)
    const [one, two] = await race((db) => changePlan(db, m.membership, input, press()), RECORDED, (db) => changePlan(db, m.membership, input, press()), 'customers')
    expect('answered' in one).toBe(true)
    // By then the first is still charging, or done: either way there is no second charge.
    expect(['plan_changing', 'same_plan', 'still_sending', 'try_again']).toContain((two as { refused: string }).refused)
    expect([paid(), await statuses(), await planNow()]).toEqual([1, ['done'], plans.dear])
  })

  it('two changes for the renewal: one waits its turn, and one only is scheduled', async () => {
    const input = await confirmed(plans.cheap)
    const [one, two] = await race((db) => changePlan(db, m.membership, input, press()), RECORDED, (db) => changePlan(db, m.membership, input, press()), 'customers')
    expect(['answered' in one, 'refused' in two, await statuses()]).toEqual([true, true, ['scheduled']])
  })

  it('an upgrade, then a cancel: the cancel waits, and is refused while the card is being charged or the price is going out', async () => {
    const input = await confirmed(plans.dear)
    const [one, two] = await race(
      (db) => changePlan(db, m.membership, input, press()),
      RECORDED,
      (db) => cancelMembership(db, m.membership, press() as unknown as Parameters<typeof cancelMembership>[2]),
      'customer_memberships'
    )
    expect(['answered' in one, 'refused' in two, await planNow(), paid()]).toEqual([true, true, plans.dear, 1])
  })

  it('a cancel, then an upgrade: the upgrade waits, finds it set to end, and charges nothing', async () => {
    const input = await confirmed(plans.dear)
    const [one, two] = await race(
      (db) => cancelMembership(db, m.membership, press() as unknown as Parameters<typeof cancelMembership>[2]),
      'UPDATE customer_memberships',
      (db) => changePlan(db, m.membership, input, press()),
      'customer_memberships'
    )
    expect(['answered' in one, two, paid(), await statuses()]).toEqual([true, { refused: 'cancel_scheduled' }, 0, []])
  })

  it('a payment date change, then an upgrade: one charge at a time on the membership', async () => {
    const [{ on }] = (await first.query<{ on: string }>('SELECT (next_renewal_date + 10)::text AS "on" FROM customer_memberships WHERE id = $1', [m.membership])) as [{ on: string }]
    const { amount } = await paymentDateQuote(first, m.membership, on)
    const input = await confirmed(plans.dear)
    const dateChange = { actor: { type: 'staff' as const, id: staffId, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }
    const [one, two] = await race(
      (db) => changePaymentDate(db, m.membership, { newRenewalDate: on, confirmed: { amount: amount as number } }, dateChange),
      'INSERT INTO membership_payment_date_changes',
      (db) => changePlan(db, m.membership, input, press()),
      'customers'
    )
    expect(['answered' in one, 'refused' in two, paid(), await statuses()]).toEqual([true, true, 1, []])
  })

  it('an undo, then the renewal job: the job leaves the held membership for its next run, and the undone change never happens', async () => {
    const { output } = await changePlan(first, m.membership, await confirmed(plans.cheap), press())
    // The day of the change is tomorrow here, so only the press can end it.
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE membership_plan_changes SET status'))
    const undo = outcomeOf(undoPlanChange(held.db, m.membership, output.changeId, press() as unknown as Parameters<typeof undoPlanChange>[3]))
    await Promise.race([held.holding, undo])
    // Never waits: a press held open can't stop everybody's credits.
    await second.query('SELECT public.allocate_membership_credit_periods()')
    held.release()
    expect(['answered' in (await undo), await statuses(), await planNow()]).toEqual([true, ['undone'], plans.core])
  })

  it('the plan’s price changing, then an upgrade to it: the upgrade waits, sees the new price, and charges nothing', async () => {
    const [row] = await first.query<{ price: string; product: string }>('SELECT stripe_price_id AS price, stripe_product_id AS product FROM membership_plans WHERE id = $1', [plans.dear])
    const by = { actor: { type: 'staff' as const, id: staffId }, requestId: crypto.randomUUID() }
    const change: PriceChange = { changeId: crypto.randomUUID(), planId: plans.dear, productId: row?.product as string, productName: 'W96', productActive: true, prices: { monthly: { from: '100.00', to: '110.00', oldPriceId: row?.price as string } }, membersToMove: 0 }
    const input = await confirmed(plans.dear)
    await first.transaction((tx) => audit.recordAll(tx, [changeStartedEntry(by, change, 'k')]))
    const made = await makeChangePrices(stripe, change, undefined)
    if (made.kind !== 'made') throw new Error('not made')
    const [, two] = await race((db) => applyPriceChange(db, change, made.value, by), 'UPDATE membership_plans SET price_monthly', (db) => changePlan(db, m.membership, input, press()), 'membership_plans')
    expect(['refused' in two, paid(), await statuses()]).toEqual([true, 0, []])
  })
})
