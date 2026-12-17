import { vi } from 'vitest'
import type { PlanBilling, PlanChangeKind, PlanChangeOutput, PlanChangeQuote, PlanChangeRefusal } from '@/contracts'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { MO, seedWithLogins } from './customer-changes'
import { insert } from './database'
import { ID, MO_SUBSCRIPTION } from './replay/scenarios'
import { withSwitch } from './sweep/booking-presses'
import { REPLAY_USER } from './sweep/run'

/*
 * W96: a member's change of plan pressed as the screens press it: the quote, then the press with the figures it showed. Shared by the
 * rule's tests, the customer's and the emails'; the mocks each needs (the database, Stripe, the sign-in) are in the test files.
 *
 * The plans are the club's own six, at their prices. Mo is on Foal - Core, £45 a month, 4 sessions and 1 add-on credit, renewing on 10
 * December 2026. The clock is put to 30 November 2026, 09:00: 10 of the month's 30 days are left, so Yearling - All-Access (£105) costs
 * £60 x 10/30 = £20.00 today.
 */

export const PLAN = {
  foal: ID.plan,
  foalAll: '10000000-0000-4000-8000-000000960001',
  yearling: '10000000-0000-4000-8000-000000960002',
  yearlingAll: '10000000-0000-4000-8000-000000960003',
  champion: '10000000-0000-4000-8000-000000960004',
  championAll: '10000000-0000-4000-8000-000000960005',
  /** On sale at the desk, with no page on the website. */
  deskOnly: '10000000-0000-4000-8000-000000960006',
  offSale: '10000000-0000-4000-8000-000000960007',
} as const
export type PlanName = keyof typeof PLAN

/** Each plan's prices in Stripe. Foal - Core's are the replay seed's. */
export const PRICE: Record<PlanName, Record<PlanBilling, string>> = {
  foal: { monthly: 'price_seed_monthly', yearly: 'price_seed_yearly' },
  foalAll: { monthly: 'price_foal_all', yearly: 'price_foal_all_year' },
  yearling: { monthly: 'price_yearling', yearly: 'price_yearling_year' },
  yearlingAll: { monthly: 'price_yearling_all', yearly: 'price_yearling_all_year' },
  champion: { monthly: 'price_champion', yearly: 'price_champion_year' },
  championAll: { monthly: 'price_champion_all', yearly: 'price_champion_all_year' },
  deskOnly: { monthly: 'price_desk', yearly: 'price_desk_year' },
  offSale: { monthly: 'price_off', yearly: 'price_off_year' },
}

type Seeded = { name: string; level: 'core' | 'all_access'; sessions: number | null; addons: number; monthly: number; yearly: number; website?: false; active?: false }
const PLANS: Record<PlanName, Seeded> = {
  foal: { name: 'Foal - Core', level: 'core', sessions: 4, addons: 1, monthly: 45, yearly: 490 },
  foalAll: { name: 'Foal - All-Access', level: 'all_access', sessions: 4, addons: 1, monthly: 59, yearly: 630 },
  yearling: { name: 'Yearling - Core', level: 'core', sessions: 8, addons: 2, monthly: 79, yearly: 850 },
  yearlingAll: { name: 'Yearling - All-Access', level: 'all_access', sessions: 8, addons: 2, monthly: 105, yearly: 1100 },
  champion: { name: 'Champion - Core', level: 'core', sessions: null, addons: 4, monthly: 109, yearly: 1100 },
  championAll: { name: 'Champion - All-Access', level: 'all_access', sessions: null, addons: 4, monthly: 149, yearly: 1600 },
  deskOnly: { name: 'Desk Plan', level: 'core', sessions: 2, addons: 0, monthly: 20, yearly: 200, website: false },
  offSale: { name: 'Old Plan', level: 'core', sessions: 4, addons: 1, monthly: 10, yearly: 100, active: false },
}

export const MO_STRIPE = 'cus_member'
/** Every kind a change of plan or what it meets needs, for both channels. */
export const PLANS_ON = 'member_plan_changes,customer_memberships,membership_changes,payment_date_changes,card_moves,order_refunds'
export const TEN_DAYS_LEFT = '2026-11-30T09:00:00.000Z'
/** The subscription's renewal, as the fake made it at the replay's 09:00 on 10 November. */
export const RENEWAL_AT = Date.UTC(2026, 11, 10, 9) / 1000

async function seedPlans(db: Db, stripe: FakeStripe): Promise<void> {
  for (const key of Object.keys(PLANS) as PlanName[]) {
    const plan = PLANS[key]
    const row = {
      name: plan.name,
      level: plan.level,
      sessions_included: plan.sessions ?? 0,
      is_unlimited: plan.sessions === null,
      addons_included: plan.addons,
      price_monthly: plan.monthly.toFixed(2),
      price_yearly: plan.yearly.toFixed(2),
      stripe_product_id: `prod_${key}`,
      stripe_price_id: PRICE[key].monthly,
      stripe_price_id_yearly: PRICE[key].yearly,
      active: plan.active ?? true,
      sanity_plan_id: plan.website === false ? null : `plan-${key}`,
    }
    if (key === 'foal') {
      await db.query(
        'UPDATE membership_plans SET name = $2, sessions_included = $3::int, addons_included = $4::int, price_monthly = $5::numeric, price_yearly = $6::numeric, sanity_plan_id = $7 WHERE id = $1::uuid',
        [PLAN.foal, row.name, row.sessions_included, row.addons_included, row.price_monthly, row.price_yearly, row.sanity_plan_id]
      )
    } else await insert(db, 'membership_plans', { id: PLAN[key], ...row })
    stripe.addProduct(key === 'foal' ? 'prod_seed' : row.stripe_product_id)
    stripe.addPrice(PRICE[key].monthly, plan.monthly * 100, 'month')
    stripe.addPrice(PRICE[key].yearly, plan.yearly * 100, 'year')
  }
}

/** The replay's seed, the club's plans, both logins, and Mo on Foal - Core with a subscription. */
export async function seedMember(db: Db, stripe: FakeStripe): Promise<void> {
  await seedWithLogins(db, stripe)
  await seedPlans(db, stripe)
  await db.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10', addon_credits_remaining = 1 WHERE id = $2::uuid", [MO_SUBSCRIPTION, ID.membership])
  stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, PRICE.foal.monthly)
}

/** Mo from Wix, with no card here yet: no subscription, credits running to the renewal. `used`: sessions used at Wix this month. */
export async function waitingMember(db: Db, { left = 4 }: { left?: number } = {}): Promise<void> {
  await db.query("UPDATE customer_memberships SET wix_order_id = 'wix-mo', credits_from = '2026-12-10', stripe_subscription_id = NULL, is_herd = false WHERE id = $1::uuid", [ID.membership])
  await db.query('UPDATE customers SET saved_payment_method_id = NULL, saved_card_last4 = NULL, saved_card_brand = NULL WHERE id = $1::uuid', [ID.member])
  await db.query('UPDATE membership_credit_periods SET credits_allocated = $2::int WHERE id = $1::uuid', [ID.creditPeriod, left])
}

/** Mo on another plan already, in the database and in Stripe, with that plan's credits for this month. */
export async function onPlan(db: Db, stripe: FakeStripe, key: PlanName, billing: PlanBilling = 'monthly'): Promise<void> {
  const plan = PLANS[key]
  await db.query('UPDATE customer_memberships SET plan_id = $2::uuid, billing_frequency = $3, addon_credits_remaining = $4::int WHERE id = $1::uuid', [ID.membership, PLAN[key], billing, plan.addons])
  await db.query('UPDATE membership_credit_periods SET credits_allocated = $2::int, is_unlimited = $3::boolean WHERE id = $1::uuid', [ID.creditPeriod, plan.sessions ?? 0, plan.sessions === null])
  stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, PRICE[key][billing])
  // The fake's yearly subscription would renew in a year; the membership renews on 10 December whichever it is.
  stripe.setSubscription(MO_SUBSCRIPTION, { periodEnd: RENEWAL_AT })
}

/** `count` of this month's sessions used: bookings made with the membership's credits, one a day from 2 December. */
export async function useSessions(db: Db, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    const slot = { start_time: `2026-12-0${2 + i} 10:00:00+00`, end_time: `2026-12-0${2 + i} 11:00:00+00` }
    const session = await insert(db, 'sessions', { service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, ...slot })
    await insert(db, 'bookings', {
      session_id: session,
      customer_id: ID.member,
      party_size: 1,
      status: 'confirmed',
      price_paid: '0',
      redemption_source: 'membership_credit',
      redeemed_membership_id: ID.membership,
      credit_period_id: ID.creditPeriod,
      ...slot,
    })
  }
}

// --- The presses

export interface Answer<Data> {
  status: number
  replayed: boolean
  data?: Data
  error?: { code: string; message: string; details?: PlanChangeRefusal & { kinds?: string[] } }
}
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
export interface Press {
  /** The desk (a staff email), or the website (`login`; null: nobody signed in). */
  email?: string
  login?: string | null
  key?: string
  kinds?: string
  membershipId?: string
}
export const STAFF_KEY = 'test-staff-api-key'

/** One request to either channel's route: `login` given, the customer's; else the desk's. A press (`body`) has its key. */
export async function ask<Data>(route: unknown, ending: string, body: unknown, { email = REPLAY_USER.email, login, key, kinds = PLANS_ON, membershipId = ID.membership }: Press = {}): Promise<Answer<Data>> {
  // The replay holds the clock still (Postgres's too): moved on between presses, so rows read in time order keep theirs.
  vi.setSystemTime(Date.now() + 1000)
  const customer = login !== undefined
  return withSwitch(kinds, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/${customer ? 'customer' : 'staff'}/memberships/${membershipId}/${ending}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(customer ? (login ? { authorization: `Bearer ${login}` } : {}) : { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': email }),
          ...(body === undefined ? {} : { 'content-type': 'application/json', 'idempotency-key': key ?? crypto.randomUUID() }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ membershipId }) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', ...((await response.json()) as object) }
  })
}

const QUOTE = 'plan-change/quote'
async function routes(customer: boolean): Promise<{ quote: unknown; change: unknown; undo: unknown }> {
  const [quote, change, undo] = customer
    ? await Promise.all([
        import('@/app/api/v1/customer/memberships/[membershipId]/plan-change/quote/route'),
        import('@/app/api/v1/customer/memberships/[membershipId]/plan-change/route'),
        import('@/app/api/v1/customer/memberships/[membershipId]/plan-change/undo/route'),
      ])
    : await Promise.all([
        import('@/app/api/v1/staff/memberships/[membershipId]/plan-change/quote/route'),
        import('@/app/api/v1/staff/memberships/[membershipId]/plan-change/route'),
        import('@/app/api/v1/staff/memberships/[membershipId]/plan-change/undo/route'),
      ])
  return { quote: quote.GET, change: change.POST, undo: undo.POST }
}

export async function quotePlan(to: PlanName | null, billing: PlanBilling = 'monthly', press: Press = {}): Promise<Answer<PlanChangeQuote>> {
  const { quote } = await routes(press.login !== undefined)
  return ask<PlanChangeQuote>(quote, to ? `${QUOTE}?planId=${PLAN[to]}&billing=${billing}` : QUOTE, undefined, press)
}
/** The press alone, with the figures given. */
export async function pressPlan(to: PlanName, confirmed: { kind: PlanChangeKind; amount: string; price: string; effectiveOn: string }, billing: PlanBilling = 'monthly', press: Press = {}): Promise<Answer<PlanChangeOutput>> {
  const { change } = await routes(press.login !== undefined)
  return ask<PlanChangeOutput>(change, 'plan-change', { planId: PLAN[to], billing, confirmed }, press)
}
/** As a screen does it: the quote, then the press with what it showed. A quote that shows no figures is the test's mistake. */
export async function changePlanAsShown(to: PlanName, billing: PlanBilling = 'monthly', press: Press = {}): Promise<Answer<PlanChangeOutput>> {
  const shown = (await quotePlan(to, billing, press)).data
  if (!shown?.change) throw new Error(`The quote showed no change to ${to}: ${JSON.stringify(shown?.blocked)}`)
  const { kind, amount, price, effectiveOn } = shown.change
  return pressPlan(to, { kind, amount, price, effectiveOn }, billing, press)
}
export async function undoPlan(changeId: string, press: Press = {}): Promise<Answer<{ changeId: string; confirming: unknown }>> {
  const { undo } = await routes(press.login !== undefined)
  return ask(undo, 'plan-change/undo', { changeId }, press)
}

export const refusalOf = (answer: Answer<unknown>): [number, string | undefined, string | undefined] => [answer.status, answer.error?.code, answer.error?.details?.reason]

// --- What the tests read

export interface ChangeRow {
  id: string
  kind: string
  status: string
  to_plan: string
  to_billing: string
  on: string
  amount: string
  channel: string
  payment: string | null
  order_id: string | null
  end_reason: string | null
  sessions_before: number | null
  sessions_after: number | null
  addons_before: number | null
  addons_after: number | null
}
export const changeRows = (db: Db): Promise<ChangeRow[]> =>
  db.query<ChangeRow>(
    `SELECT pc.id, pc.kind, pc.status, p.name AS to_plan, pc.to_billing, pc.effective_date::text AS "on", pc.amount::text AS amount, pc.channel, pc.stripe_payment_intent_id AS payment, pc.order_id,
            pc.end_reason, pc.sessions_before, pc.sessions_after, pc.addons_before, pc.addons_after
       FROM membership_plan_changes pc JOIN membership_plans p ON p.id = pc.to_plan_id ORDER BY pc.created_at, pc.id`
  )

export interface MembershipNow {
  plan: string
  billing: string
  renewal: string
  status: string
  ends: string | null
  start: string
  herd: boolean
  addons: number
  left: number | null
}
/** The membership, and the sessions left this month (null on an Unlimited plan). */
export async function membershipNow(db: Db): Promise<MembershipNow> {
  const [row] = await db.query<MembershipNow>(
    `SELECT p.name AS plan, cm.billing_frequency AS billing, cm.next_renewal_date::text AS renewal, cm.subscription_status AS status, cm.cancel_effective_date::text AS ends, cm.start_date::text AS start,
            cm.is_herd AS herd, cm.addon_credits_remaining AS addons, mcc.credits_remaining::int AS "left"
       FROM customer_memberships cm JOIN membership_plans p ON p.id = cm.plan_id LEFT JOIN membership_current_credits mcc ON mcc.membership_id = cm.id WHERE cm.id = $1::uuid`,
    [ID.membership]
  )
  return row as MembershipNow
}

const READS = /\.(retrieve|list)$/
/** What was asked of Stripe to do, reads left out: the method and its key. */
export const writes = (stripe: FakeStripe): Array<[string, string | null]> => stripe.calls.filter((call) => !READS.test(call.method)).map((call) => [call.method, call.idempotencyKey])
export const paramsOf = (stripe: FakeStripe, method: string): Array<Record<string, unknown>> => stripe.calls.filter((call) => call.method === method).map((call) => call.params as Record<string, unknown>)
/** The payments really taken from Mo, however many sends there were. */
export const taken = async (stripe: FakeStripe) => (await stripe.paymentIntents.list({ customer: MO_STRIPE, limit: 100 })).data.filter((intent) => intent.status === 'succeeded')
/** The price Mo's subscription is on in Stripe. */
export const stripePrice = async (stripe: FakeStripe): Promise<string | undefined> => (await stripe.subscriptions.retrieve(MO_SUBSCRIPTION)).items.data[0]?.price.id

export { MO }
