import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { DUE_EMAILS, queueDueEmails } from '@/server/rules/email/due-emails'
import { markOrderReady } from '@/server/rules/orders/ready-to-collect'
import { insert } from '@/server/rules/testing/database'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { CLOSE_ACCOUNT_SQL, EMAILS_FROM_SQL, keepEmail, linesOf, outboxReads } from '@/server/rules/testing/outbox-emails'
import { ID, MO_SUBSCRIPTION, paidSeat, sam, W36_NEW_PAYMENT_DATE } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W104 items 2 to 14: who is owed each of the scheduled emails to customers, when, how often, and what it says, on
// the replay's live schema with migration 053's settings row. What staff do is pressed as the staff app presses it.
//
// The replay's clock is 10 Nov 2026 09:00 (London is on GMT). Sam (sam@example.com) buys; Mo (mo@example.com) pays £40 a
// month on a Stripe subscription, next on 10 December, and here isn't in the Herd until a test says so.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = 'test-staff-api-key'
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

const { row, rows, made, emailOf } = outboxReads(() => db)

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w104-${name}`,
      async seed(seedDb, stripe) {
        await seedToMove(seedDb, stripe)
        await seedDb.query(EMAILS_FROM_SQL)
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10', is_herd = false WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, 'cus_member', 'price_seed_monthly')
        stripe.addProduct('prod_seed')
      },
      async run(context) {
        replayStripe.current = context.stripe
        try {
          await steps(context)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )

const at = (moment: string) => vi.setSystemTime(Date.parse(moment))
const minutesLater = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const DAY = 24 * 60

/** One run of the schedule's customer emails: the keys it wrote (of one kind, or all). None of its statements may fail. */
async function queue(kind?: string): Promise<string[]> {
  const answer = await queueDueEmails(db)
  expect(answer.failed).toEqual([])
  return kind === undefined ? answer.keys : answer.keys.filter((key) => key.startsWith(`${kind}:`))
}
const one = async (kind: string): Promise<string> => {
  const keys = await queue(kind)
  expect(keys, kind).toHaveLength(1)
  return keys[0] as string
}

// --- What customers and staff do

const onCard = { payment: { method: 'card' } }
const address = { name: 'Sam Test', line1: '1 Mill Lane', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'United Kingdom' }
const byPost = { shippingAddress: address, postageMethod: 'standard' }
const soap = { productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }
const candle = { productVariantId: ID.candleVariant, quantity: 1, unitPrice: 20, systemUnitPrice: 20 }
const alex = { name: 'Alex Guest', email: 'alex@example.com' }

async function ordered({ call }: ScenarioContext, order: Record<string, unknown>): Promise<{ orderId: string; bookingId?: string }> {
  const placed = (await call('createOrder', { customerId: ID.customer, ...order, ...onCard })) as { orderId?: string; bookingId?: string }
  if (!placed.orderId) throw new Error(`The order failed: ${JSON.stringify(placed)}`)
  minutesLater(1)
  return { orderId: placed.orderId, ...(placed.bookingId ? { bookingId: placed.bookingId } : {}) }
}
/** A call to a staff function that must have worked. */
async function pressed({ call }: ScenarioContext, action: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const answer = (await call(action, params)) as Record<string, unknown>
  for (const flag of ['updated', 'extended', 'changed', 'adjusted', 'refunded'] as const) if (answer[flag] === false) throw new Error(`${action} was refused: ${JSON.stringify(answer)}`)
  minutesLater(1)
  return answer
}
const samsSeats = (context: ScenarioContext, guests = [sam, alex]) => ordered(context, { booking: paidSeat(guests) })
const productLines = async (orderId: string) => (await db.query<{ id: string }>("SELECT id FROM order_line_items WHERE order_id = $1 AND item_type = 'product' ORDER BY created_at, id", [orderId])).map((line) => line.id)
const giftCardsOf = async (orderId: string) => (await db.query<{ id: string }>("SELECT gift_card_id AS id FROM order_line_items WHERE order_id = $1 AND item_type = 'gift_card'", [orderId])).map((line) => line.id)
const jo = { type: 'staff' as const, id: ID.staff, role: 'staff' as const, canManagePricing: false, canIssueRefunds: false }
const ready = async (orderId: string) => {
  const answer = await markOrderReady(db, orderId, { actor: jo, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() })
  minutesLater(1)
  return answer
}
const fulfil = (context: ScenarioContext, lineItemId: string, fulfilled = true) => pressed(context, 'setOrderLineItemFulfilled', { lineItemId, fulfilled })
const yearly = (date: string) => db.query("UPDATE customer_memberships SET billing_frequency = 'yearly', next_renewal_date = $1 WHERE id = $2", [date, ID.membership])
const cardExpires = (month: number, year: number) => db.query('UPDATE customers SET saved_card_exp_month = $1, saved_card_exp_year = $2 WHERE id = $3', [month, year, ID.member])
const newPaymentDate = async (context: ScenarioContext) => {
  await context.call('getMembershipPaymentDateQuote', { membershipId: ID.membership })
  await context.call('getMembershipPaymentDateQuote', { membershipId: ID.membership, newRenewalDate: W36_NEW_PAYMENT_DATE })
  await pressed(context, 'changeMembershipPaymentDate', { membershipId: ID.membership, newRenewalDate: W36_NEW_PAYMENT_DATE })
}
const newPrice = (context: ScenarioContext, priceMonthly: number) => pressed(context, 'setMembershipPlanDetails', { planId: ID.plan, level: 'core', isUnlimited: false, sessionsIncluded: 4, addonsIncluded: 0, priceMonthly, priceYearly: 400 })
const joinsTheHerd = () => db.query('UPDATE customer_memberships SET is_herd = true WHERE id = $1', [ID.membership])
const passLeft = (sessions: number, expiry = '2030-01-01') => db.query('UPDATE customer_session_passes SET sessions_remaining = $1, expiry_date = $2, updated_at = now() WHERE id = $3', [sessions, expiry, ID.ownedPass])
const samsGiftCard = (expiry: string) => db.query('UPDATE gift_cards SET purchaser_id = $1, expiry_date = $2 WHERE id = $3', [ID.customer, expiry, ID.giftCard])

/** Each kind, made owed the plainest way: to whom, and whether it is owed for something that happened (and not a date, or how things stand). */
const SCENES: Record<string, { to: 'mo' | 'sam'; happened: boolean; owe(context: ScenarioContext): Promise<unknown> }> = {
  membership_renewal_soon: { to: 'mo', happened: false, owe: () => yearly('2026-11-17') },
  card_expiring: { to: 'mo', happened: false, owe: () => cardExpires(12, 2026) },
  payment_date_changed: { to: 'mo', happened: true, owe: newPaymentDate },
  membership_price_changed: { to: 'mo', happened: true, owe: (context) => newPrice(context, 45) },
  herd_joined: { to: 'mo', happened: false, owe: joinsTheHerd },
  refund_confirmation: {
    to: 'sam',
    happened: true,
    owe: async (context) => pressed(context, 'refundBooking', { bookingId: (await samsSeats(context)).bookingId, refundMethod: 'card', amount: 5, reason: 'Goodwill' }),
  },
  store_credit_added: { to: 'sam', happened: true, owe: (context) => pressed(context, 'adjustCustomerStoreCredit', { customerId: ID.customer, mode: 'add', amount: 15, reason: 'Goodwill for a cold sauna' }) },
  order_ready: { to: 'sam', happened: true, owe: async (context) => ready((await ordered(context, { products: [soap] })).orderId) },
  order_posted: {
    to: 'sam',
    happened: true,
    async owe(context) {
      const { orderId } = await ordered(context, { products: [candle], ...byPost })
      for (const line of await productLines(orderId)) await fulfil(context, line)
      minutesLater(2)
    },
  },
  pass_expiring: { to: 'sam', happened: false, owe: () => passLeft(3, '2026-11-24') },
  pass_used_up: {
    to: 'sam',
    happened: true,
    async owe() {
      await passLeft(0)
      minutesLater(3)
    },
  },
  gift_card_expiring: { to: 'sam', happened: false, owe: () => samsGiftCard('2026-12-10') },
  gift_card_extended: {
    to: 'sam',
    happened: true,
    async owe(context) {
      await samsGiftCard('2026-12-25')
      await pressed(context, 'extendGiftCardExpiry', { giftCardId: ID.giftCard, extendByMonths: 6 })
    },
  },
}
const KINDS = Object.keys(SCENES)
const EMAIL = { mo: 'mo@example.com', sam: 'sam@example.com' } as const
const CUSTOMER = { mo: ID.member, sam: ID.customer } as const
const sceneOf = (kind: string) => SCENES[kind] as NonNullable<(typeof SCENES)[string]>

// ---------------------------------------------------------------------------------------------------------------------

describe('every scheduled customer email', () => {
  it('has a scene here (a guest’s waiver reminder has its own tests below)', () => {
    expect(DUE_EMAILS.map((email) => email.kind).sort()).toEqual([...KINDS, 'guest_waiver_reminder'].sort())
  })

  it.each(KINDS)('%s: owed once, to its customer, however many runs see it', async (kind) => {
    await run(`once-${kind}`, async (context) => {
      expect(await queue(kind)).toEqual([])
      await sceneOf(kind).owe(context)
      const key = await one(kind)
      expect((await row(key)).recipient).toBe(EMAIL[sceneOf(kind).to])
      for (const later of [0, 5, 3 * 60, DAY]) {
        minutesLater(later)
        expect(await queue(kind), `${later} minutes later`).toEqual([])
      }
      expect(await rows(kind)).toHaveLength(1)
    })
  })

  it.each(KINDS)('%s: runs missed for a day: the next one makes it up, once', async (kind) => {
    await run(`missed-${kind}`, async (context) => {
      await sceneOf(kind).owe(context)
      minutesLater(DAY)
      const key = await one(kind)
      expect((await made(key)).kind).toBe('email')
      expect(await queue(kind)).toEqual([])
    })
  })

  it.each(KINDS)('%s: never to a closed account, whether it closed before it was owed or after', async (kind) => {
    const { owe, to } = sceneOf(kind)
    await run(`closed-before-${kind}`, async (context) => {
      await owe(context)
      await db.query(CLOSE_ACCOUNT_SQL, [CUSTOMER[to]])
      expect(await queue(kind)).toEqual([])
    })
    await run(`closed-after-${kind}`, async (context) => {
      await owe(context)
      const key = await one(kind)
      await db.query(CLOSE_ACCOUNT_SQL, [CUSTOMER[to]])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'account_closed' })
    })
  })

  it.each(KINDS)('%s: a customer with no address is owed none', async (kind) => {
    await run(`no-address-${kind}`, async (context) => {
      await sceneOf(kind).owe(context)
      await db.query("UPDATE customers SET email = ' ' WHERE id = $1", [CUSTOMER[sceneOf(kind).to]])
      expect(await queue(kind)).toEqual([])
    })
  })

  it.each(KINDS.filter((kind) => sceneOf(kind).happened))('%s: nothing from before 053 was applied, nor from more than 7 days ago', async (kind) => {
    await run(`before-053-${kind}`, async (context) => {
      await sceneOf(kind).owe(context)
      await db.query('UPDATE email_settings SET emails_from = now()')
      expect(await queue(kind)).toEqual([])
      await db.query("UPDATE email_settings SET emails_from = '2026-11-01'")
      minutesLater(7 * DAY + 60)
      expect(await queue(kind)).toEqual([])
    })
  })

  it('without 053’s settings nothing is read or written, and no run fails', async () => {
    await run('no-settings', async () => {
      await joinsTheHerd()
      await db.query('DELETE FROM email_settings')
      expect(await queueDueEmails(db)).toEqual({ ran: false, keys: [], failed: [] })
    })
  })

  it('one email’s fault is answered with its kind, and the others are still written', async () => {
    await run('one-fault', async () => {
      await joinsTheHerd()
      await passLeft(3, '2026-11-24')
      const failing = { ...db, query: ((sql: string, params?: never[]) => (sql.includes("'herd_joined:'") ? Promise.reject(new Error('no such luck')) : db.query(sql, params))) as Db['query'] } as Db
      const answer = await queueDueEmails(failing)
      expect(answer.failed).toEqual([{ kind: 'herd_joined', error: 'Error: no such luck' }])
      expect(answer.keys).toEqual([`pass_expiring:${ID.ownedPass}:2026-11-24`])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('item 2: a yearly membership about to renew', () => {
  it('7 days before, from 09:00 London, not on the day itself, and never for a monthly one', async () => {
    await run('renewal-when', async () => {
      await yearly('2026-11-18')
      expect(await queue('membership_renewal_soon')).toEqual([])
      at('2026-11-11T08:59:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([])
      at('2026-11-11T09:00:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([`membership_renewal_soon:${ID.membership}:2026-11-18`])
    })
    await run('renewal-on-the-day', async () => {
      await yearly('2026-11-18')
      at('2026-11-18T09:00:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([])
    })
    await run('renewal-monthly', async () => {
      await db.query("UPDATE customer_memberships SET next_renewal_date = '2026-11-15' WHERE id = $1", [ID.membership])
      expect(await queue('membership_renewal_soon')).toEqual([])
    })
  })

  it('09:00 is London’s, on both sides of the clocks changing: 7 days before a renewal on 4 April and on 7 November 2027', async () => {
    await run('renewal-clocks', async () => {
      // The clocks go forward on 28 March 2027 and back on 31 October.
      await yearly('2027-04-04')
      at('2027-03-28T07:59:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([])
      at('2027-03-28T08:00:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([`membership_renewal_soon:${ID.membership}:2027-04-04`])
      await yearly('2027-11-07')
      at('2027-10-31T08:30:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([])
      at('2027-10-31T09:00:00Z')
      expect(await queue('membership_renewal_soon')).toEqual([`membership_renewal_soon:${ID.membership}:2027-11-07`])
    })
  })

  it('none to one that won’t renew: cancelled before that day, or overdue', async () => {
    await run('renewal-not-renewing', async () => {
      await yearly('2026-11-17')
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-16' WHERE id = $1", [ID.membership])
      expect(await queue('membership_renewal_soon')).toEqual([])
      await db.query("UPDATE customer_memberships SET cancel_effective_date = NULL, subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      expect(await queue('membership_renewal_soon')).toEqual([])
    })
  })

  it('says the plan, the amount, the day and the card, and opens the membership; ended when it no longer holds', async () => {
    await run('renewal-words', async () => {
      await yearly('2026-11-17')
      const key = await one('membership_renewal_soon')
      const email = await emailOf(key)
      keepEmail('02-membership-renewal-soon', email)
      expect(email.subject).toBe('Your membership renews on 17 November 2026')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Mo, your yearly Core membership renews on 17 November 2026.', '£400 on 17 November 2026', 'From Visa •••• 4444']))
      expect(email.html).toContain('href="https://paddock.test/account/membership"')
      await db.query("UPDATE customer_memberships SET next_renewal_date = '2026-11-20' WHERE id = $1", [ID.membership])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'date_changed' })
      await yearly('2026-11-17')
      at('2026-11-17T00:05:00Z')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'too_late' })
      at('2026-11-12T09:00:00Z')
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-12' WHERE id = $1", [ID.membership])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'not_renewing' })
    })
  })
})

describe('item 3: a member’s saved card about to expire', () => {
  it('from the first of the month before its last, until it has expired; once for a card, and a new card has its own', async () => {
    await run('card-when', async () => {
      await cardExpires(1, 2027)
      at('2026-11-30T12:00:00Z')
      expect(await queue('card_expiring')).toEqual([])
      at('2026-12-01T08:59:00Z')
      expect(await queue('card_expiring')).toEqual([])
      at('2026-12-01T09:00:00Z')
      expect(await queue('card_expiring')).toEqual([`card_expiring:${ID.member}:visa-4444-2027-01`])
      at('2027-01-31T12:00:00Z')
      expect(await queue('card_expiring')).toEqual([])
      await db.query("UPDATE customers SET saved_card_last4 = '1881', saved_card_exp_month = 2 WHERE id = $1", [ID.member])
      expect(await queue('card_expiring')).toEqual([`card_expiring:${ID.member}:visa-1881-2027-02`])
    })
    await run('card-expired', async () => {
      await cardExpires(10, 2026)
      expect(await queue('card_expiring')).toEqual([])
    })
  })

  it('only to a member with a payment to come', async () => {
    await run('card-no-payments', async () => {
      await cardExpires(12, 2026)
      // Sam has a card about to expire too, and no membership.
      await db.query('UPDATE customers SET saved_card_exp_month = 12, saved_card_exp_year = 2026 WHERE id = $1', [ID.customer])
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      expect(await queue('card_expiring')).toEqual([])
      await db.query("UPDATE customer_memberships SET cancel_effective_date = NULL, subscription_status = 'cancelled' WHERE id = $1", [ID.membership])
      expect(await queue('card_expiring')).toEqual([])
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      expect(await queue('card_expiring')).toEqual([`card_expiring:${ID.member}:visa-4444-2026-12`])
    })
  })

  it('names the card and its month, with Update card; ended once the card has been replaced, or has no payment to come', async () => {
    await run('card-words', async () => {
      await cardExpires(12, 2026)
      const key = await one('card_expiring')
      const email = await emailOf(key)
      keepEmail('03-card-expiring', email)
      expect(email.subject).toBe('Your saved card is about to expire')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Mo, the card we take your membership payments from (Visa •••• 4444) expires at the end of December 2026.']))
      expect(linesOf(email).some((line) => line.startsWith('Update card'))).toBe(true)
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1", [ID.membership])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'no_payments_to_come' })
      await db.query('UPDATE customers SET saved_card_exp_year = 2030 WHERE id = $1', [ID.member])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'card_replaced' })
    })
  })
})

describe('item 4: staff change the payment date', () => {
  it('the new date, the old one and what the extra days cost; not if it has changed again', async () => {
    await run('payment-date', async (context) => {
      await newPaymentDate(context)
      const key = await one('payment_date_changed')
      const email = await emailOf(key)
      keepEmail('04-payment-date-changed', email)
      expect(email.subject).toBe('Your payment date has changed')
      const [change] = await db.query<{ amount: string }>('SELECT amount_charged::text AS amount FROM membership_payment_date_changes')
      expect(Number(change?.amount)).toBeGreaterThan(0)
      expect(linesOf(email)).toEqual(
        expect.arrayContaining([
          'Hi Mo, we’ve changed the payment date for your Core membership. Your next payment is now on 27 December 2026.',
          'It was due on 10 December 2026.',
          `We’ve taken £${change?.amount} for the extra days until then.`,
        ])
      )
      await db.query("UPDATE customer_memberships SET next_renewal_date = '2026-12-29' WHERE id = $1", [ID.membership])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'date_changed' })
    })
  })
})

describe('item 5: a plan’s price changes', () => {
  it('each member on the plan is told their own next payment date, and nobody else is', async () => {
    await run('price-each-member', async (context) => {
      // Bo pays yearly for the same plan; the yearly price doesn't change. Cy pays monthly, next on 20 November.
      const bo = await insert(db, 'customers', { first_name: 'Bo', last_name: 'Yearly', email: 'bo@example.com', date_of_birth: '1990-01-01', stripe_customer_id: 'cus_bo' })
      const cy = await insert(db, 'customers', { first_name: 'Cy', last_name: 'Monthly', email: 'cy@example.com', date_of_birth: '1990-01-01', stripe_customer_id: 'cus_cy' })
      context.stripe.addCustomer('cus_bo')
      context.stripe.addCustomer('cus_cy')
      context.stripe.addSubscription('sub_bo', 'cus_bo', 'price_seed_yearly')
      context.stripe.addSubscription('sub_cy', 'cus_cy', 'price_seed_monthly')
      await insert(db, 'customer_memberships', { customer_id: bo, plan_id: ID.plan, start_date: '2026-02-01', subscription_status: 'active', billing_frequency: 'yearly', stripe_subscription_id: 'sub_bo', next_renewal_date: '2027-02-01' })
      const cys = await insert(db, 'customer_memberships', { customer_id: cy, plan_id: ID.plan, start_date: '2026-01-20', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_cy', next_renewal_date: '2026-11-20' })
      await newPrice(context, 45)
      const keys = await queue('membership_price_changed')
      const told = await Promise.all(keys.map(emailOf))
      expect(told.map((email) => [email.to, linesOf(email).find((line) => line.startsWith('You’ll pay'))]).sort()).toEqual([
        ['cy@example.com', 'You’ll pay the new price from your next payment, on 20 November 2026.'],
        ['mo@example.com', 'You’ll pay the new price from your next payment, on 10 December 2026.'],
      ])
      const mos = told.find((email) => email.to === 'mo@example.com') as (typeof told)[number]
      keepEmail('05-price-change', mos)
      expect(mos.subject).toBe('The price of your membership is changing')
      expect(linesOf(mos)).toContain('Hi Mo, the price of your Core membership is changing from £40 a month to £45 a month.')
      // Ends before its next payment: never pays the new price.
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-19' WHERE id = $1", [cys])
      expect(await made(keys.find((key) => key.endsWith(cys)) as string)).toEqual({ kind: 'skip', reason: 'not_renewing' })
    })
  })

  it('changed again before the first email goes: only the second is sent, with the price as it now is', async () => {
    await run('price-twice', async (context) => {
      await newPrice(context, 45)
      const first = await one('membership_price_changed')
      minutesLater(1)
      await newPrice(context, 50)
      const second = await one('membership_price_changed')
      expect(await made(first)).toEqual({ kind: 'skip', reason: 'changed_again' })
      expect(linesOf(await emailOf(second))).toContain('Hi Mo, the price of your Core membership is changing from £45 a month to £50 a month.')
    })
  })
})

describe('item 6: a member joins the Herd', () => {
  it('says what it gives them; one already in it when 053 was applied, or out of it again, is sent nothing', async () => {
    await run('herd', async () => {
      await joinsTheHerd()
      await db.query('UPDATE membership_plans SET addons_included = 2 WHERE id = $1', [ID.plan])
      const key = await one('herd_joined')
      expect(key).toBe(`herd_joined:${ID.membership}`)
      const email = await emailOf(key)
      keepEmail('06-joined-the-herd', email)
      expect(email.subject).toBe('Welcome to the Herd')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Mo, your Core membership has joined the Herd.', 'Your add-on credits are ready to use: 2 a month. You can spend them in your next booking.']))
      await db.query('UPDATE customer_memberships SET is_herd = false WHERE id = $1', [ID.membership])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'not_in_the_herd' })
    })
    await run('herd-before-053', async () => {
      await joinsTheHerd()
      await db.query("INSERT INTO email_outbox (key, kind, subject_id, skipped_reason) VALUES ('herd_joined:' || $1::text, 'herd_joined', $1::uuid, 'in_the_herd_already')", [ID.membership])
      expect(await queue('herd_joined')).toEqual([])
    })
    await run('herd-ended', async () => {
      await joinsTheHerd()
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2026-11-09' WHERE id = $1", [ID.membership])
      expect(await queue('herd_joined')).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('item 7: a refund', () => {
  it('a part refund to the card: how much, where to, how long it takes, and the session', async () => {
    await run('refund-card', async (context) => {
      const { bookingId } = await samsSeats(context)
      await pressed(context, 'refundBooking', { bookingId, refundMethod: 'card', amount: 5, reason: 'Goodwill' })
      const key = await one('refund_confirmation')
      const email = await emailOf(key)
      keepEmail('07-refund-to-card', email)
      expect(email.subject).toBe('Your refund from The Paddock')
      const lines = linesOf(email)
      expect(lines.some((line) => /^£5 back to your card/.test(line))).toBe(true)
      expect(lines).toEqual(expect.arrayContaining(['Hi Sam, we’ve made a refund on your booking at the Paddock.', '10:00 - Thursday 12 November - 60 min', 'Card refunds usually take 5 to 10 working days to show in your account. It depends on your bank.']))
      expect(lines.some((line) => line.includes('store credit'))).toBe(false)
      expect(email.html).toContain(`href="https://paddock.test/account/bookings/${bookingId}"`)
    })
  })

  it('to store credit: how much and the balance now, nothing of banks, and no store credit email as well', async () => {
    await run('refund-store-credit', async (context) => {
      const { bookingId } = await samsSeats(context)
      await pressed(context, 'refundBooking', { bookingId, refundMethod: 'credit', amount: 5, reason: 'Goodwill' })
      const keys = await queue()
      expect(keys.map((key) => key.split(':')[0])).toEqual(['refund_confirmation'])
      const email = await emailOf(keys[0] as string)
      keepEmail('07-refund-to-store-credit', email)
      expect(linesOf(email)).toEqual(expect.arrayContaining(['£5 added to your store credit', 'You now have £35.']))
      expect(linesOf(email).some((line) => line.includes('working days'))).toBe(false)
    })
  })

  it('an order’s line refunded: its own order, named', async () => {
    await run('refund-order', async (context) => {
      const { orderId } = await ordered(context, { products: [soap] })
      const [line] = await productLines(orderId)
      await context.call('refundOrder', { orderId, lineItemIds: [line], refundMethod: 'card', restock: { [line as string]: false } })
      minutesLater(1)
      const email = await emailOf(await one('refund_confirmation'))
      keepEmail('07-refund-order', email)
      const lines = linesOf(email)
      expect(lines.some((text) => /^Hi Sam, we’ve made a refund on your order PAD-\d+\.$/.test(text))).toBe(true)
      expect(lines.some((text) => /^£24 back to your card/.test(text))).toBe(true)
      expect(email.html).toContain(`href="https://paddock.test/account/orders/${orderId}"`)
    })
  })

  it('none for what another email already says (Cancel & Refund, a guest removed, a cheaper move), nor for cash', async () => {
    await run('refund-said-already', async (context) => {
      const { bookingId } = await samsSeats(context)
      await pressed(context, 'refundBooking', { bookingId, refundMethod: 'card' })
      expect((await rows('booking_cancelled')).length).toBe(1)
      expect(await queue('refund_confirmation')).toEqual([])
    })
    await run('refund-guest-removed', async (context) => {
      const { bookingId } = await samsSeats(context)
      const [guest] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1 AND guest_type <> 'account_holder'", [bookingId as string])
      await context.call('removeBookingGuest', { guestId: guest?.id, confirmedRefundAmount: 20, refundMethod: 'card' })
      minutesLater(1)
      expect((await rows('booking_guest_removed')).length).toBe(1)
      expect(await queue('refund_confirmation')).toEqual([])
    })
    await run('refund-cash', async ({ call }) => {
      const placed = (await call('createOrder', { customerId: ID.customer, booking: paidSeat([sam]), payment: { method: 'cash', confirmedCashAmount: 20 } })) as { bookingId: string }
      minutesLater(1)
      await call('refundBooking', { bookingId: placed.bookingId, refundMethod: 'cash', amount: 5, reason: 'Goodwill' })
      minutesLater(1)
      expect(await db.query("SELECT 1 FROM audit_log WHERE action = 'booking.refund_finished'")).toHaveLength(1)
      expect(await queue('refund_confirmation')).toEqual([])
    })
  })
})

describe('item 8: store credit added by hand', () => {
  it('each addition has its own email with the balance; taking some off has none', async () => {
    await run('store-credit', async (context) => {
      const adjust = (mode: 'add' | 'remove', amount: number) => pressed(context, 'adjustCustomerStoreCredit', { customerId: ID.customer, mode, amount, reason: 'Goodwill for a cold sauna' })
      await adjust('add', 15)
      const key = await one('store_credit_added')
      const email = await emailOf(key)
      keepEmail('08-store-credit-added', email)
      expect(email.subject).toBe('We’ve added store credit to your account')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Sam, we’ve added £15 to your store credit at the Paddock.', 'You now have £45.']))
      // Staff's own reason is theirs.
      expect(email.html).not.toContain('cold sauna')
      await adjust('remove', 10)
      expect(await queue('store_credit_added')).toEqual([])
      await adjust('add', 15)
      expect(await queue('store_credit_added')).toHaveLength(1)
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('item 9: ready to collect, and posted', () => {
  it('ready: what to collect and where, with the order’s own link; ended once it has been handed over', async () => {
    await run('ready', async (context) => {
      const { orderId } = await ordered(context, { products: [soap] })
      await ready(orderId)
      const key = await one('order_ready')
      const email = await emailOf(key)
      keepEmail('09-order-ready', email)
      expect(email.subject).toMatch(/^Your order is ready to collect: PAD-\d+$/)
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Soap × 2', 'Show this email at the desk and we’ll hand it over.']))
      expect(email.html).toContain(`href="https://paddock.test/checkout/confirmation/${orderId}#token=`)
      for (const line of await productLines(orderId)) await fulfil(context, line)
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'already_collected' })
    })
  })

  it('a physical gift card to pick up, on an order whose product goes by post: only the gift card is to collect, and its code isn’t said', async () => {
    await run('ready-gift-card', async (context) => {
      const { orderId } = await ordered(context, { products: [candle], giftCard: { giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'pickup' }, ...byPost })
      await ready(orderId)
      const email = await emailOf(await one('order_ready'))
      keepEmail('09-gift-card-ready', email)
      const lines = linesOf(email)
      expect(lines).toContain('Gift card £60')
      expect(lines.some((line) => line.startsWith('Candle'))).toBe(false)
      const [card] = await db.query<{ code: string }>('SELECT code FROM gift_cards WHERE id = $1', [(await giftCardsOf(orderId))[0] as string])
      expect(email.html).not.toContain(card?.code)
    })
  })

  it('posted: once everything to post has been ticked, two minutes after the last tick', async () => {
    await run('posted', async (context) => {
      const { orderId } = await ordered(context, { products: [candle, { ...candle, productVariantId: ID.mugVariant, unitPrice: 15, systemUnitPrice: 15 }], giftCard: { giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'shipping' }, ...byPost })
      const [first, second] = await productLines(orderId)
      await fulfil(context, first as string)
      minutesLater(10)
      expect(await queue('order_posted')).toEqual([])
      await fulfil(context, second as string)
      minutesLater(10)
      expect(await queue('order_posted')).toEqual([])
      const ticked = Date.now()
      await context.call('setGiftCardShipped', { giftCardId: (await giftCardsOf(orderId))[0], shipped: true })
      vi.setSystemTime(ticked + 60_000)
      expect(await queue('order_posted')).toEqual([])
      vi.setSystemTime(ticked + 3 * 60_000)
      const key = await one('order_posted')
      const email = await emailOf(key)
      keepEmail('09-order-posted', email)
      expect(email.subject).toMatch(/^Your order is on its way: PAD-\d+$/)
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Candle × 1', 'Mug × 1', 'Gift card £60', '1 Mill Lane', 'HX7 1AA']))
    })
  })

  it('ticked by mistake: undone before it goes, nothing is sent; ticked again, it is owed again, once', async () => {
    await run('posted-undone', async (context) => {
      const { orderId } = await ordered(context, { products: [candle], ...byPost })
      const [line] = await productLines(orderId)
      await fulfil(context, line as string)
      await fulfil(context, line as string, false)
      minutesLater(10)
      expect(await queue('order_posted')).toEqual([])
      await fulfil(context, line as string)
      minutesLater(3)
      const key = await one('order_posted')
      await fulfil(context, line as string, false)
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'not_posted' })
      await db.query("UPDATE email_outbox SET skipped_reason = 'not_posted' WHERE key = $1", [key])
      await fulfil(context, line as string)
      minutesLater(3)
      expect(await queue('order_posted')).toEqual([key])
      // Sent: never again, however it is ticked.
      await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [key])
      await fulfil(context, line as string, false)
      await fulfil(context, line as string)
      minutesLater(3)
      expect(await queue('order_posted')).toEqual([])
    })
  })

  it('an order collected at the club is never “posted”', async () => {
    await run('posted-collected', async (context) => {
      const { orderId } = await ordered(context, { products: [soap] })
      for (const line of await productLines(orderId)) await fulfil(context, line)
      minutesLater(10)
      expect(await queue('order_posted')).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('items 10 and 11: passes', () => {
  it('expiring: 14 days before, with sessions left, and not once the day has passed', async () => {
    await run('pass-when', async () => {
      await passLeft(3, '2026-11-25')
      expect(await queue('pass_expiring')).toEqual([])
      at('2026-11-11T09:00:00Z')
      const key = await one('pass_expiring')
      const email = await emailOf(key)
      keepEmail('10-pass-expiring', email)
      expect(email.subject).toBe('Your pass expires soon')
      expect(linesOf(email)).toContain('Hi Sam, you have 3 sessions left on your Five Sessions. Use them by 25 November 2026.')
      await passLeft(1, '2026-11-25')
      expect(linesOf(await emailOf(key))).toContain('Hi Sam, you have 1 session left on your Five Sessions. Use it by 25 November 2026.')
      await passLeft(0, '2026-11-25')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'used_up' })
      await passLeft(1, '2026-12-25')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'date_changed' })
      await passLeft(1, '2026-11-25')
      at('2026-11-26T09:00:00Z')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'too_late' })
    })
    await run('pass-empty-or-over', async () => {
      await passLeft(0, '2026-11-20')
      expect(await queue('pass_expiring')).toEqual([])
      await passLeft(2, '2026-11-09')
      expect(await queue('pass_expiring')).toEqual([])
    })
  })

  it('used up: when the last session is booked, once; a session given back before it goes, nothing until it is used again', async () => {
    await run('pass-used-up', async (context) => {
      await passLeft(1)
      const { bookingId } = (await context.call('createOrder', { customerId: ID.customer, booking: { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedPass }, payment: {} })) as { bookingId: string }
      expect(bookingId).toBeTruthy()
      expect(await queue('pass_used_up')).toEqual([])
      minutesLater(3)
      const key = await one('pass_used_up')
      const email = await emailOf(key)
      keepEmail('11-pass-used-up', email)
      expect(email.subject).toBe('You’ve used up your pass')
      expect(email.html).toContain('href="https://paddock.test/account/passes"')
      await passLeft(1)
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'sessions_left' })
      await db.query("UPDATE email_outbox SET skipped_reason = 'sessions_left' WHERE key = $1", [key])
      minutesLater(3)
      expect(await queue('pass_used_up')).toEqual([])
      await passLeft(0)
      minutesLater(3)
      expect(await queue('pass_used_up')).toEqual([key])
    })
  })

  it('a last session on a checkout still waiting for its money isn’t used up yet', async () => {
    await run('pass-held', async () => {
      await passLeft(0)
      await insert(db, 'bookings', { customer_id: ID.customer, session_id: ID.session, party_size: 1, price_paid: '0', status: 'pending', redeemed_session_pass_id: ID.ownedPass })
      minutesLater(3)
      expect(await queue('pass_used_up')).toEqual([])
      await db.query("UPDATE bookings SET status = 'confirmed'")
      expect(await queue('pass_used_up')).toEqual([`pass_used_up:${ID.ownedPass}`])
    })
  })
})

describe('items 12 and 13: gift cards', () => {
  it('expiring: 30 days before with money on it, to its buyer; the code’s last four only', async () => {
    await run('gift-card-when', async () => {
      await samsGiftCard('2026-12-11')
      expect(await queue('gift_card_expiring')).toEqual([])
      at('2026-11-11T09:00:00Z')
      const key = await one('gift_card_expiring')
      const email = await emailOf(key)
      keepEmail('12-gift-card-expiring', email)
      expect(email.subject).toBe('Your gift card expires soon')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Sam, your gift card for The Paddock still has £40 on it. Use it by 11 December 2026.', 'Code ending CARD']))
      expect(email.html).not.toContain('SEEDCARD')
      await db.query('UPDATE gift_cards SET voided = true WHERE id = $1', [ID.giftCard])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'gift_card_voided' })
      await db.query('UPDATE gift_cards SET voided = false, remaining_balance = 0 WHERE id = $1', [ID.giftCard])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'nothing_left' })
    })
    await run('gift-card-not', async () => {
      await samsGiftCard('2026-12-01')
      await db.query('UPDATE gift_cards SET remaining_balance = 0 WHERE id = $1', [ID.giftCard])
      expect(await queue('gift_card_expiring')).toEqual([])
      await db.query("UPDATE gift_cards SET remaining_balance = 5, voided = true WHERE id = $1", [ID.giftCard])
      expect(await queue('gift_card_expiring')).toEqual([])
      await db.query("UPDATE gift_cards SET voided = false, expiry_date = '2026-11-09' WHERE id = $1", [ID.giftCard])
      expect(await queue('gift_card_expiring')).toEqual([])
    })
  })

  it('sent to somebody: they are told, by their name, and the buyer isn’t; the buyer’s account closed or not', async () => {
    await run('gift-card-recipient', async (context) => {
      await samsGiftCard('2026-12-10')
      await db.query("UPDATE gift_cards SET recipient_name = 'Ali Friend', recipient_email = ' ali@example.com ' WHERE id = $1", [ID.giftCard])
      await db.query(CLOSE_ACCOUNT_SQL, [ID.customer])
      const key = await one('gift_card_expiring')
      // Not the buyer's order: their closing their account doesn't reach this row, nor this row them.
      expect(await row(key)).toMatchObject({ recipient: 'ali@example.com', order_id: null })
      expect(linesOf(await emailOf(key)).filter((line) => line.startsWith('Hi '))).toEqual(['Hi Ali, your gift card for The Paddock still has £40 on it. Use it by 10 December 2026.'])
      await pressed(context, 'extendGiftCardExpiry', { giftCardId: ID.giftCard, extendByMonths: 6 })
      const extended = await one('gift_card_extended')
      expect((await row(extended)).recipient).toBe('ali@example.com')
      // The first is about a day that no longer stands.
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'date_changed' })
    })
  })

  it('extended, and turned back on: the new date and the balance; extended twice, only the last is sent', async () => {
    await run('gift-card-extended', async (context) => {
      await samsGiftCard('2027-01-31')
      const extend = (months: number) => pressed(context, 'extendGiftCardExpiry', { giftCardId: ID.giftCard, extendByMonths: months })
      await extend(6)
      const key = await one('gift_card_extended')
      const email = await emailOf(key)
      keepEmail('13-gift-card-extended', email)
      expect(email.subject).toBe('Your gift card now lasts longer')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Sam, we’ve extended your gift card for The Paddock. You can now use it until 31 July 2027.', 'Balance: £40', 'Use by: 31 July 2027']))
      await extend(1)
      const second = await one('gift_card_extended')
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'date_changed' })
      expect((await made(second)).kind).toBe('email')
    })
    await run('gift-card-reactivated', async (context) => {
      await samsGiftCard('2027-01-31')
      await db.query('UPDATE gift_cards SET voided = true WHERE id = $1', [ID.giftCard])
      await pressed(context, 'extendGiftCardExpiry', { giftCardId: ID.giftCard, extendByMonths: 6 })
      const email = await emailOf(await one('gift_card_extended'))
      keepEmail('13-gift-card-reactivated', email)
      expect(email.subject).toBe('Your gift card is working again')
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('item 14: a guest who still hasn’t signed', () => {
  const alexsPlace = async (bookingId: string | undefined) => (await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1 AND guest_name = 'Alex Guest'", [bookingId as string]))[0]?.id as string

  it('24 hours before the session, to the guest alone, with their own signing link, once', async () => {
    await run('waiver-session', async (context) => {
      const { bookingId } = await samsSeats(context)
      at('2026-11-11T09:59:00Z')
      expect(await queue('guest_waiver_reminder')).toEqual([])
      at('2026-11-11T10:00:00Z')
      const key = `guest_waiver_reminder:${await alexsPlace(bookingId)}:2026-11-12T10:00`
      expect(await queue('guest_waiver_reminder')).toEqual([key])
      expect((await row(key)).recipient).toBe('alex@example.com')
      const email = await emailOf(key)
      keepEmail('14-guest-waiver-reminder', email)
      expect(email.subject).toBe('Please sign your waiver before your session')
      expect(linesOf(email)).toContain('Hi Alex, your session at the Paddock is tomorrow and you haven’t signed your waiver yet.')
      expect(email.html).toContain(`href="https://paddock.test/waiver#guest.${await alexsPlace(bookingId)}.`)
      for (const later of ['2026-11-11T10:05:00Z', '2026-11-12T09:55:00Z']) {
        at(later)
        expect(await queue('guest_waiver_reminder')).toEqual([])
      }
      // Never once the session has begun.
      at('2026-11-12T10:00:00Z')
      expect((await made(key)).kind).toBe('skip')
    })
  })

  it('one who signed is owed none; signed after it was owed, it isn’t sent', async () => {
    await run('waiver-signed', async (context) => {
      const { bookingId } = await samsSeats(context)
      const place = await alexsPlace(bookingId)
      const signed = (yes: boolean) => db.query('UPDATE booking_guests SET waiver_accepted = $1, waiver_accepted_at = CASE WHEN $1 THEN now() END WHERE id = $2', [yes, place])
      await signed(true)
      at('2026-11-11T10:00:00Z')
      expect(await queue('guest_waiver_reminder')).toEqual([])
      await signed(false)
      const key = await one('guest_waiver_reminder')
      await signed(true)
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'already_signed' })
    })
  })

  it('a run missed: the next makes it up before the start, and none does after it', async () => {
    await run('waiver-missed', async (context) => {
      await samsSeats(context)
      at('2026-11-12T09:30:00Z')
      expect(linesOf(await emailOf(await one('guest_waiver_reminder')))).toContain('Hi Alex, your session at the Paddock is today and you haven’t signed your waiver yet.')
    })
    await run('waiver-missed-altogether', async (context) => {
      await samsSeats(context)
      at('2026-11-12T10:01:00Z')
      expect(await queue('guest_waiver_reminder')).toEqual([])
    })
  })

  it('a guest who asked for no reminders gets none, whichever came first; nor does one whose own account has them off', async () => {
    await run('waiver-opted-out', async (context) => {
      const { bookingId } = await samsSeats(context)
      at('2026-11-11T10:00:00Z')
      const key = await one('guest_waiver_reminder')
      await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('alex@example.com')")
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'opted_out' })
      await db.query("UPDATE email_outbox SET key = key || ':old'")
      expect(await queue('guest_waiver_reminder')).toEqual([])
      await db.query('DELETE FROM reminder_opt_outs')
      await db.query("UPDATE booking_guests SET guest_email = 'mo@example.com' WHERE id = $1", [await alexsPlace(bookingId)])
      await db.query('UPDATE customers SET booking_reminders = false WHERE id = $1', [ID.member])
      expect(await queue('guest_waiver_reminder')).toEqual([])
    })
  })

  it('the booking cancelled, or its booker’s account closed: none', async () => {
    await run('waiver-cancelled', async (context) => {
      const { bookingId } = await samsSeats(context)
      at('2026-11-11T10:00:00Z')
      const key = await one('guest_waiver_reminder')
      await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [bookingId as string])
      expect(await made(key)).toEqual({ kind: 'skip', reason: 'booking_cancelled' })
      await db.query("UPDATE email_outbox SET key = key || ':old'")
      expect(await queue('guest_waiver_reminder')).toEqual([])
      await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [bookingId as string])
      await db.query(CLOSE_ACCOUNT_SQL, [ID.customer])
      expect(await queue('guest_waiver_reminder')).toEqual([])
    })
  })

  it('an event’s guest, when the event asks for a waiver', async () => {
    await run('waiver-event', async ({ call }) => {
      const placed = (await call('createOrder', {
        customerId: ID.customer,
        event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...sam, isAccountHolder: true }, { ...alex, isAccountHolder: false }] },
        ...onCard,
      })) as Record<string, unknown>
      expect(placed['success']).toBe(true)
      at('2026-11-30T19:00:00Z')
      const key = await one('guest_waiver_reminder')
      expect((await row(key)).recipient).toBe('alex@example.com')
      expect(linesOf(await emailOf(key)).some((line) => line.includes('Full Moon Sauna'))).toBe(true)
      expect((await emailOf(key)).subject).toBe('Please sign your waiver before your event')
      await db.query('UPDATE events SET needs_disclaimer = false WHERE id = $1', [ID.event])
      await db.query("UPDATE email_outbox SET key = key || ':old'")
      expect(await queue('guest_waiver_reminder')).toEqual([])
    })
  })
})
