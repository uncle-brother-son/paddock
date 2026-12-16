import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { queueOrderEmails, type OutboxRow } from '@/server/rules/email/outbox'
import { reconcile } from '@/server/rules/orders/reconcile'
import { ID, memberCredit, mo, paidSeat, sam, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'

// Brief W103 item 1 (WQ315), on the replay's live schema, with every order placed through staff's own routes: an order
// made at the desk owes the emails a website order owes for the same things (email/outbox.test.ts holds the website's),
// whichever way it was paid, from the transaction that marks it paid: nothing for Stripe to take (cash, store credit, a
// gift card, a membership's credit) in T1; the saved card, the reader, a membership on either, and the 5-minute
// reconcile in T2. Never the staff's "new order to fulfil", and nothing to a customer with no email.
// The clock is 10 Nov 2026 09:00. Sam's seat is £20 on 12 Nov at 10:00.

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
})
afterAll(() => environment.stop())

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w103-${name}`,
      seed,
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

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const bea = { name: 'Bea Guest', email: '' }
const cash = (amount: number) => ({ method: 'cash', confirmedCashAmount: amount })
const soap = { productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }
const towels = { addonId: ID.addon, quantity: 2, unitPrice: 5, systemUnitPrice: 5 }
const monthly = { membershipPlanId: ID.plan, membershipBillingFrequency: 'monthly' }
const giftCard = (more: Record<string, unknown> = {}) => ({ giftCardPresetId: ID.giftCardPreset, fulfillmentMethod: 'digital', ...more })
const toAli = { recipientName: 'Ali Friend', recipientEmail: 'ali@example.com', giftMessage: 'Enjoy' }

type Placed = { success?: boolean; orderId: string; pendingReaderPayment?: { paymentIntentId: string } }
async function placed({ call }: Pick<ScenarioContext, 'call'>, order: Record<string, unknown>): Promise<Placed> {
  const answer = (await call('createOrder', { customerId: ID.customer, ...order })) as Placed
  if (answer.success !== true) throw new Error(`The order failed: ${JSON.stringify(answer)}`)
  return answer
}
const tapped = (stripe: FakeStripe, order: Placed, options?: { generatedCard: string }) => stripe.completeReaderPayment(order.pendingReaderPayment?.paymentIntentId as string, options)

/** Every email owed, "kind -> whom", and whether each names this order. */
const owed = async () => (await db.query<{ line: string }>("SELECT kind || ' -> ' || COALESCE(recipient, 'the club') AS line FROM email_outbox ORDER BY kind, recipient")).map((row) => row.line)
const ordersNamed = async () => (await db.query<{ id: string }>('SELECT DISTINCT order_id AS id FROM email_outbox')).map((row) => row.id)
/** The transaction that marked the order paid, and those that wrote the emails. */
const paidBy = async (orderId: string) => (await db.query<{ txn: string }>("SELECT xmin::text AS txn FROM audit_log WHERE entity_id = $1 AND action = 'order.paid'", [orderId]))[0]?.txn
const emailsBy = async () => [...new Set((await db.query<{ txn: string }>('SELECT xmin::text AS txn FROM email_outbox')).map((row) => row.txn))]

const CONFIRMED = 'order_confirmation -> sam@example.com'
const ALEX = 'guest_waiver -> alex@example.com'
const bookingOfTwo = { booking: paidSeat([sam, alex]) }

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w103-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE kind = $1`
async function emailOf(kind: string): Promise<ComposedEmail> {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [kind])
  if (!row) throw new Error(`No ${kind} row`)
  const made = await composeEmail(db, row, CONFIG)
  if (made.kind !== 'email') throw new Error(`${kind} made no email: ${JSON.stringify(made)}`)
  return made.email
}
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(String.fromCodePoint(0xa0), ' ').trim())
    .filter((line) => line !== '')
/** With W103_EMAILS_OUT set, the email as it is sent, for its pictures. */
function keep(name: string, email: ComposedEmail): void {
  const out = process.env.W103_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}`)
}

describe('an order made at the desk owes the emails its website twin does (WQ315)', () => {
  it.each([
    ['in cash', { payment: cash(40) }],
    ['with store credit and a gift card', { payment: { giftCard: { giftCardId: ID.giftCard, amount: 20 }, storeCredit: { amount: 20 } } }],
    ['on the saved card', { payment: { method: 'card' } }],
  ])('a session for Sam and Alex paid %s: Sam’s confirmation and Alex’s waiver, from the transaction that marks it paid', async (way, payment) => {
    await run(`desk-${way}`, async (context) => {
      const { orderId } = await placed(context, { ...bookingOfTwo, ...payment })
      expect(await owed()).toEqual([ALEX, CONFIRMED])
      expect(await ordersNamed()).toEqual([orderId])
      expect(await emailsBy()).toEqual([await paidBy(orderId)])
    })
  })

  it('on the reader: nothing while it waits for the tap, then the same two; finished twice, still two', async () => {
    await run('desk-reader', async (context) => {
      const order = await placed(context, { ...bookingOfTwo, payment: { method: 'reader' } })
      expect(await owed()).toEqual([])
      tapped(context.stripe, order)
      await context.call('finaliseReaderOrder', { orderId: order.orderId })
      expect(await owed()).toEqual([ALEX, CONFIRMED])
      expect(await emailsBy()).toEqual([await paidBy(order.orderId)])
      await context.call('finaliseReaderOrder', { orderId: order.orderId })
      expect(await db.transaction((tx) => queueOrderEmails(tx, order.orderId))).toEqual([])
      expect(await owed()).toEqual([ALEX, CONFIRMED])
    })
  })

  it('on the reader with nobody to finish it: the 5-minute reconcile does, and owes the same two', async () => {
    await run('desk-reconcile', async (context) => {
      const order = await placed(context, { ...bookingOfTwo, payment: { method: 'reader' } })
      tapped(context.stripe, order)
      vi.setSystemTime(Date.now() + 20 * 60_000)
      await reconcile(db, context.stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })
      expect((await db.query<{ status: string }>('SELECT payment_status AS status FROM orders WHERE id = $1', [order.orderId]))[0]?.status).toBe('paid')
      expect(await owed()).toEqual([ALEX, CONFIRMED])
    })
  })

  it('a reader order cancelled before the tap, a declined card, and an order whose writes fail owe nothing', async () => {
    await run('desk-none', async (context) => {
      const order = await placed(context, { ...bookingOfTwo, payment: { method: 'reader' } })
      await context.call('cancelReaderOrder', { orderId: order.orderId })
      context.stripe.failNext('paymentIntents.create', { kind: 'error', error: fakeStripeErrors.cardDeclined() })
      expect(await context.call('createOrder', { customerId: ID.customer, ...bookingOfTwo, payment: { method: 'card' } })).toMatchObject({ success: false })
      // The order's last write fails once its emails are written: the order and its emails go together.
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'guest_waiver'" }, async () => {
        expect(await context.call('createOrder', { customerId: ID.customer, ...bookingOfTwo, payment: cash(40) })).toMatchObject({ success: false })
      })
      expect(await owed()).toEqual([])
      expect(Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE payment_status = 'paid'"))[0]?.n)).toBe(0)
    })
  })

  it.each([
    ['the saved card', 'card'],
    ['the reader', 'reader'],
  ])('a membership sold on %s: its welcome and the confirmation', async (_name, method) => {
    await run(`desk-membership-${method}`, async (context) => {
      const order = await placed(context, { ...monthly, payment: method === 'card' ? { method } : { method, readerSaveCard: true } })
      if (method === 'reader') {
        expect(await owed()).toEqual([])
        tapped(context.stripe, order, { generatedCard: 'pm_reader_saved' })
        await context.call('finaliseReaderOrder', { orderId: order.orderId })
      }
      expect(await owed()).toEqual(['membership_welcome -> sam@example.com', CONFIRMED])
      expect((await emailOf('membership_welcome')).subject).toBe('Welcome to The Paddock')
    })
  })

  it('a session paid for with a membership’s credit (nothing to pay): the confirmation', async () => {
    await run('desk-credit', async (context) => {
      await placed(context, { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
      expect(await owed()).toEqual(['order_confirmation -> mo@example.com'])
    })
  })

  it('a digital gift card goes to the person it is for, or to the buyer', async () => {
    await run('desk-gift-cards', async (context) => {
      await placed(context, { giftCards: [giftCard(toAli), giftCard()], payment: cash(120) })
      expect(await owed()).toEqual(['gift_card -> ali@example.com', 'gift_card -> sam@example.com', CONFIRMED])
    })
  })

  it('a product, a gift card to collect: the confirmation, and never the staff’s new order to fulfil', async () => {
    await run('desk-products', async (context) => {
      await placed(context, { products: [soap], giftCard: giftCard({ fulfillmentMethod: 'pickup' }), payment: cash(84) })
      expect(await owed()).toEqual([CONFIRMED])
    })
  })

  it('a guest with no email is sent no waiver', async () => {
    await run('desk-guest-without', async (context) => {
      await placed(context, { booking: { ...paidSeat([sam, alex, bea]) }, payment: cash(60) })
      expect(await owed()).toEqual([ALEX, CONFIRMED])
    })
  })
})

describe('a customer with no email on their record', () => {
  it('is owed nothing themselves: their guest’s waiver and a gift card for somebody else still go', async () => {
    await run('desk-no-email', async (context) => {
      await db.query("UPDATE customers SET email = ' ' WHERE id = $1::uuid", [ID.customer])
      await placed(context, { booking: paidSeat([{ ...sam, email: '' }, alex]), giftCards: [giftCard(toAli), giftCard()], products: [soap], payment: cash(184) })
      expect(await owed()).toEqual(['gift_card -> ali@example.com', ALEX])
      await placed(context, { ...monthly, payment: { method: 'card' } })
      expect(await owed()).toEqual(['gift_card -> ali@example.com', ALEX])
    })
  })
})

describe('a desk order’s confirmation', () => {
  it('names every thing bought, add-ons sold on their own with it, and that it was paid in cash, as its page does', async () => {
    await run('desk-confirmation', async (context) => {
      await placed(context, { ...bookingOfTwo, standaloneAddons: [towels], products: [soap], payment: cash(74) })
      const email = await emailOf('order_confirmation')
      keep('order-confirmation-desk', email)
      const lines = linesOf(email.text)
      const towel = lines.findIndex((line) => line === 'Towel Paid')
      expect(lines.slice(towel, towel + 2)).toEqual(['Towel Paid', '× 2 £10'])
      expect(lines.find((line) => line.startsWith('Total'))).toBe('Total paid (Cash) £74')
    })
  })

  it('says Card for a card whose details aren’t kept, as the saved card’s at the desk, and nothing when nothing was paid', async () => {
    await run('desk-confirmation-card', async (context) => {
      await placed(context, { ...bookingOfTwo, payment: { method: 'card' } })
      expect(linesOf((await emailOf('order_confirmation')).text).find((line) => line.startsWith('Total'))).toBe('Total paid (Card) £40')
    })
    await run('desk-confirmation-credit', async (context) => {
      await placed(context, { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
      expect(linesOf((await emailOf('order_confirmation')).text).find((line) => line.startsWith('Total'))).toBe('Total paid £0')
    })
  })
})
