import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addOnsRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/route'
import { POST as settleRoute } from '@/app/api/v1/customer/bookings/[bookingId]/settle/route'
import { POST as settleQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/settle/quote/route'
import type { BookingChangeOutput, BookingChangePayAsk, BookingSettleQuote } from '@/contracts'
import type { Db } from '@/server/db'
import { quoteCancel } from '@/server/rules/bookings/cancel'
import { lapseSweep } from '@/server/rules/bookings/lapse-sweep'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxFilter, OutboxRow } from '@/server/rules/email/outbox'
import { PAYMENT_RETRY_ACTION, PAYMENT_RETRY_ENTITY } from '@/server/rules/memberships/retry-record'
import { CODE_WORDS } from '@/server/rules/orders/checkout-words'
import { reconcile } from '@/server/rules/orders/reconcile'
import { CHANGES_ON, dataOf, finishPayment, LOGINS_SQL, MO, ON_A_CARD, payingAs, paymentOf, post, readBooking, refusalOf, SAM, seedWithLogins, TOWEL, type Answer, type Press } from '@/server/rules/testing/customer-changes'
import { NOT_THE_DESK_ORDERS_OWN } from '@/server/rules/testing/desk-order-emails'
import { cardTitleStyle, textStylesOf } from '@/server/rules/testing/email-styles'
import { DOWN_046, SQL_046 } from '@/server/rules/testing/migration-046'
import { KINDS_047 } from '@/server/rules/testing/migration-047'
import { KINDS_049 } from '@/server/rules/testing/migration-049'
import { KINDS_050 } from '@/server/rules/testing/migration-050'
import { ID, lapsedSeat, memberCredit, mo, paidSeat, sam } from '@/server/rules/testing/replay/scenarios'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { readCustomerDashboard } from './account-dashboard'
import { BOOKING_PAYMENT_WORDS } from './booking-payment-words'
import { cancelCustomerBooking, quoteCustomerBookingCancel } from './cancels'
import { CUSTOMER_CHANGE_WORDS as WORDS } from './change-words'

// Brief W92lmn part C (the W92 account plan's W92n; L-A3 to L-A5, R9; WQ241, WQ247; the W92k review's items 1 to 5 and
// 7): the customer pays for a booking of theirs that is Payment needed, its membership no longer covering it, through the
// website's own routes on the replay's live schema: the quote, the press with the figures it showed, then the payment's
// finish. The price and the claims are the desk's own rule (bookings/settle.test.ts); what is held here is when a customer
// may pay, what they pay with, the email, and what the lapse sweep and the membership's own payment do beside it. The races
// are booking-changes-settle-postgres.test.ts's.
//
// The replay's clock is 10 Nov 2026 09:00. Mo's £20 seat is on 12 Nov 10:00, booked on a session credit; the renewal has
// failed since, so it is to be paid for by 11 Nov 09:00. Mo has no store credit unless given some, and a saved Visa 4444;
// SEEDCARD holds £40.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
/** Cloudflare's two limiters: every count asked for, and the ones refused. None (null), as `next dev`. */
const limits = vi.hoisted(() => ({ asked: [] as string[], refuse: null as null | ((key: string) => boolean), on: false }))
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!limits.on) throw new Error('no Cloudflare context')
    const limiter = { limit: async ({ key }: { key: string }) => (limits.asked.push(key), { success: !(limits.refuse?.(key) ?? false) }) }
    return { env: { CODE_LIMITER: limiter, CHECKOUT_LIMITER: limiter } }
  },
}))
/** The routes' send after commit, recorded and never made: the rows the database held when each was asked for. */
const sends = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (db: Db, filter: OutboxFilter) => {
    const found =
      'keys' in filter
        ? await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE key = ANY($1::text[]) ORDER BY key', [filter.keys])
        : 'orderId' in filter
          ? await db.query<{ key: string }>('SELECT key FROM email_outbox WHERE order_id = $1::uuid ORDER BY key', [filter.orderId])
          : []
    sends.asked.push(found.map((row) => row.key))
    return null
  },
}))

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
beforeEach(() => {
  sends.asked.length = 0
  limits.asked.length = 0
  limits.refuse = null
  limits.on = false
})

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) => replay(environment, { name: `w92n-${name}`, seed: seedWithLogins, run: steps }, workerSide())

// --- The two routes, as the page calls them. Mo's, unless someone else is named.

const quoteSettle = (bookingId: string, pay: BookingChangePayAsk = ON_A_CARD, press: Press = {}) =>
  post<BookingSettleQuote>(settleQuoteRoute, `/api/v1/customer/bookings/${bookingId}/settle/quote`, { bookingId }, { pay }, { as: MO, ...press })
const sendSettle = (bookingId: string, body: unknown, press: Press = {}) =>
  post<BookingChangeOutput>(settleRoute, `/api/v1/customer/bookings/${bookingId}/settle`, { bookingId }, body, { as: MO, key: crypto.randomUUID(), ...press })

interface Paying extends Press {
  pay?: BookingChangePayAsk
  way?: 'card' | 'saved_card'
}
/** Pressed as it was quoted. */
async function settles(bookingId: string, { pay = ON_A_CARD, way = 'card', ...press }: Paying = {}) {
  return sendSettle(bookingId, { pay: payingAs(dataOf(await quoteSettle(bookingId, pay, press)), way) }, press)
}
/** Paid in the browser, and finished as the page finishes it. */
async function pays({ stripe }: ScenarioContext, answer: Answer<BookingChangeOutput>) {
  const payment = paymentOf(answer)
  stripe.confirmCardPayment(payment.paymentIntentId)
  expect(dataOf(await finishPayment(payment.pendingId, MO)).status).toBe('paid')
  return payment
}

// --- The booking they pay for

const SUBSCRIPTION = 'sub_mo'
/** When it is to be paid for by: a real moment, not a wall clock's digits. */
const PAY_BY = '2026-11-11T09:00:00Z'
const storeCreditIs = (balance: number) => db.query('UPDATE customers SET store_credit_balance = $1::numeric WHERE id = $2::uuid', [balance, ID.member])
/** Mo's £20 seat, its membership's renewal failed; with £30 of store credit when `storeCredit`. */
async function lapsed({ call }: ScenarioContext, { storeCredit = false }: { storeCredit?: boolean } = {}): Promise<string> {
  const bookingId = await lapsedSeat(call, db)
  await db.query('UPDATE bookings SET payment_due_by = $2::timestamptz WHERE id = $1::uuid', [bookingId, PAY_BY])
  await db.query("UPDATE customer_memberships SET stripe_subscription_id = $2, subscription_status = 'past_due' WHERE id = $1::uuid", [ID.membership, SUBSCRIPTION])
  if (storeCredit) await storeCreditIs(30)
  return bookingId
}
/** What Stripe's notice of the renewal paid after all runs (app/api/stripe/webhook/database.ts): the database's own function. */
const renewalPaid = async () =>
  (await db.query<{ data: Record<string, unknown> }>("SELECT public.membership_mark_paid($1, '2026-12-10 00:00:00+00'::timestamptz) AS data", [SUBSCRIPTION]))[0]?.data
const sweepNow = () => lapseSweep(db, { requestId: crypto.randomUUID(), orderSwitch: 'lapse_sweep' })
const fiveMinuteCheck = ({ stripe }: ScenarioContext) =>
  reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000, orderSwitch: CHANGES_ON })
const at = (moment: string) => vi.setSystemTime(new Date(moment))

// --- What the tests read

const bookingOf = async (bookingId: string) =>
  (
    await db.query<{ status: string; paid: string; source: string | null; period: string | null; member: boolean; due: string | null; seat: string | null }>(
      `SELECT b.status, b.price_paid::text AS paid, b.redemption_source AS source, b.credit_period_id AS period, (b.redeemed_membership_id IS NOT NULL) AS member,
              to_char(b.payment_due_by AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS due,
              (SELECT pay_by FROM booking_guests bg WHERE bg.booking_id = b.id AND bg.guest_type = 'account_holder') AS seat
         FROM bookings b WHERE b.id = $1::uuid`,
      [bookingId]
    )
  )[0]
const TO_PAY = { status: 'payment_needed', paid: '0.00', source: 'membership_credit', period: ID.creditPeriod, member: true, due: PAY_BY, seat: 'membership_credit' }
const PAID = { status: 'confirmed', paid: '20.00', source: 'paid', period: null, member: false, due: null, seat: 'paid' }
const ON_THE_CREDIT = { ...TO_PAY, status: 'confirmed', due: null }
const placesTaken = async () => (await db.query<{ taken: number }>('SELECT total_booked AS taken FROM sessions WHERE id = $1::uuid', [ID.session]))[0]?.taken
const balanceOf = async (customerId: string) => (await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1::uuid', [customerId]))[0]?.balance
const giftCardLeft = async () => (await db.query<{ left: string }>('SELECT remaining_balance::text AS left FROM gift_cards WHERE id = $1::uuid', [ID.giftCard]))[0]?.left
const creditsUsed = async () =>
  (await db.query<{ used: number }>("SELECT count(*)::int AS used FROM bookings WHERE credit_period_id = $1::uuid AND redemption_source = 'membership_credit' AND status <> 'cancelled'", [ID.creditPeriod]))[0]?.used
/** The orders the website wrote for the booking. The desk made the booking's own. */
const settleOrders = (bookingId: string) =>
  db.query<{ id: string; source: string; method: string | null; total: string }>(
    `SELECT o.id, o.order_source AS source, o.payment_method AS method, o.order_total::text AS total FROM orders o
      WHERE o.order_source = 'online' AND EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id = $1::uuid) ORDER BY o.created_at`,
    [bookingId]
  )
/** The order that made the booking. */
const madeBy = async (bookingId: string) => (await db.query<{ id: string }>("SELECT order_id AS id FROM order_line_items WHERE booking_id = $1::uuid AND item_type = 'booking' ORDER BY created_at, id LIMIT 1", [bookingId]))[0]?.id
interface Owed {
  key: string
  kind: string
  recipient: string | null
  order_id: string | null
  subject_id: string | null
  details: Record<string, unknown>
}
const OUTBOX_SQL = `SELECT key, kind, recipient, order_id, subject_id, details FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY kind, key`
const outbox = () => db.query<Owed>(OUTBOX_SQL)

/** Every row paying for it can touch, so a refusal can be held to have changed none. */
async function everything(): Promise<Record<string, unknown>> {
  const tables = ['bookings', 'booking_guests', 'sessions', 'customers', 'gift_cards', 'gift_card_redemptions', 'store_credit_transactions', 'customer_memberships', 'membership_credit_periods', 'orders', 'order_line_items', 'pending_reader_payments', 'email_outbox']
  const state: Record<string, unknown> = {}
  for (const table of tables) {
    // Test data only: every name here is this file's own.
    const sql = `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY t.id`
    state[table] = (await db.query<{ row: unknown }>(sql)).map((found) => found.row)
  }
  return state
}
/** A press refused in the customer's words, with nothing written, held or asked of Stripe. */
async function refusedWith(stripe: ScenarioContext['stripe'], press: () => Promise<Answer<unknown>>, refusal: { code: string; reason: string; message: string; field?: string }) {
  const before = await everything()
  const asked = stripe.calls.length
  expect(refusalOf(await press())).toEqual(refusal)
  expect(await everything()).toEqual(before)
  expect(stripe.calls.length).toBe(asked)
}
const conflict = (reason: string, message: string) => ({ code: 'CONFLICT', reason, message })
/** All £20 on a card, as an earlier quote showed it. */
const ON_THE_CARD = { pay: { storeCredit: null, giftCard: null, payWith: 'card' as const, confirmed: { amountDue: '20.00', toPay: '20.00' } } }
/** Both the quote and the press refuse it alike: the press sent what an earlier quote showed. */
async function bothRefuse({ stripe }: ScenarioContext, bookingId: string, refusal: { code: string; reason: string; message: string }, press: Press = {}) {
  await refusedWith(stripe, () => quoteSettle(bookingId, ON_A_CARD, press), refusal)
  await refusedWith(stripe, () => sendSettle(bookingId, ON_THE_CARD, press), refusal)
}

// ---------------------------------------------------------------------------------------------------------------------

describe('what it costs to keep the booking, quoted (W92n)', () => {
  it('the price their place was booked at, with their balance and saved card', async () => {
    await run('quote', async (context) => {
      const bookingId = await lapsed(context)
      expect(dataOf(await quoteSettle(bookingId))).toEqual({
        bookingId,
        price: '20.00',
        pay: { amountDue: '20.00', storeCredit: null, giftCard: null, toPay: '20.00', cardNeeded: true, savedCard: { brand: 'visa', last4: '4444' } },
      })
      await storeCreditIs(30)
      expect(dataOf(await quoteSettle(bookingId, { storeCredit: '5.00', giftCard: 'seedcard' }))).toMatchObject({
        pay: { amountDue: '20.00', storeCredit: { available: '30.00', used: '5.00', most: '20.00' }, giftCard: { used: '15.00', left: '25.00' }, toPay: '0.00', cardNeeded: false },
      })
    })
  })

  it('never worked out again: what the session costs today changes nothing, quoted or paid', async () => {
    await run('quote-kept-price', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      await db.query('UPDATE session_bands SET price = 35 WHERE id = $1::uuid', [ID.band])
      expect(dataOf(await quoteSettle(bookingId)).price).toBe('20.00')
      expect(dataOf(await settles(bookingId, { pay: { storeCredit: '20.00', giftCard: null } })).payment).toBeNull()
      expect(await bookingOf(bookingId)).toEqual(PAID)
    })
  })
})

describe('paying for it (W92n, WQ241)', () => {
  it('on a card: held while it is paid for, then confirmed, on an online order for the whole price, with the session credit back', async () => {
    await run('card', async (context) => {
      const bookingId = await lapsed(context)
      const answer = await settles(bookingId)
      const payment = paymentOf(answer)
      expect(dataOf(answer)).toEqual({ bookingId, payment: { pendingId: payment.pendingId, paymentIntentId: payment.paymentIntentId, clientSecret: expect.any(String), amount: '20.00', savedCard: false } })
      // Held: no pay-by for the lapse sweep to cancel it by, its credit not free to book with yet, and nobody told.
      expect(await bookingOf(bookingId)).toMatchObject({ status: 'confirmed', due: null, source: 'membership_credit', period: ID.creditPeriod })
      expect([await creditsUsed(), await placesTaken(), await outbox(), sends.asked]).toEqual([1, 1, [], []])
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId, MO))).toEqual({ pendingId: payment.pendingId, status: 'paid' })
      expect([await bookingOf(bookingId), await creditsUsed(), await placesTaken()]).toEqual([PAID, 0, 1])
      expect(await settleOrders(bookingId)).toMatchObject([{ source: 'online', method: 'card', total: '20.00' }])
    })
  })

  it('on the saved card: the payment names it, and nothing is taken until the browser confirms it', async () => {
    await run('saved-card', async (context) => {
      const bookingId = await lapsed(context)
      const taken = context.stripe.netPence
      const payment = paymentOf(await settles(bookingId, { way: 'saved_card' }))
      expect(payment).toMatchObject({ amount: '20.00', savedCard: true })
      expect((await context.stripe.paymentIntents.retrieve(payment.paymentIntentId)).payment_method).toBe('pm_member')
      expect(context.stripe.netPence).toBe(taken)
    })
  })

  it.each<[string, BookingChangePayAsk, string, string]>([
    ['store credit', { storeCredit: '20.00', giftCard: null }, '10.00', '40.00'],
    ['a gift card', { storeCredit: null, giftCard: 'SEEDCARD' }, '30.00', '20.00'],
    ['a gift card, its code typed another way (W110)', { storeCredit: null, giftCard: 'seed-ca rd' }, '30.00', '20.00'],
    ['both', { storeCredit: '7.00', giftCard: 'seedcard ' }, '23.00', '27.00'],
  ])('on %s: confirmed in the press, with no order and nothing asked of Stripe', async (name, pay, balance, left) => {
    await run(`no-card-${name}`, async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      const asked = context.stripe.calls.length
      expect(dataOf(await settles(bookingId, { pay }))).toEqual({ bookingId, payment: null })
      expect([await bookingOf(bookingId), await creditsUsed()]).toEqual([PAID, 0])
      expect([await balanceOf(ID.member), await giftCardLeft(), await settleOrders(bookingId), context.stripe.calls.length]).toEqual([balance, left, [], asked])
    })
  })

  it('on store credit, a gift card and a card together', async () => {
    await run('three-ways', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      await db.query("UPDATE gift_cards SET remaining_balance = '8.00' WHERE id = $1::uuid", [ID.giftCard])
      const payment = await pays(context, await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: 'SEEDCARD' } }))
      expect([payment.amount, await balanceOf(ID.member), await giftCardLeft()]).toEqual(['7.00', '25.00', '0.00'])
      expect([await bookingOf(bookingId), (await settleOrders(bookingId))[0]?.total]).toEqual([PAID, '7.00'])
    })
  })

  it('refused by the card: still to be paid for by the same time, the credit and their money as they were, and nobody emailed', async () => {
    await run('declined', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      const state = async () => [await bookingOf(bookingId), await creditsUsed(), await placesTaken(), await balanceOf(ID.member), await giftCardLeft(), await outbox(), await settleOrders(bookingId)]
      const before = await state()
      expect(before[0]).toEqual(TO_PAY)
      const payment = paymentOf(await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      expect([payment.amount, await balanceOf(ID.member)]).toEqual(['15.00', '25.00'])
      context.stripe.declineCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId, MO))).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      expect([await state(), sends.asked]).toEqual([before, []])
    })
  })

  it('never any other price than they were shown (Q18), nor money they no longer have, nor with no way to pay chosen', async () => {
    await run('changed', async (context) => {
      const { stripe } = context
      const bookingId = await lapsed(context, { storeCredit: true })
      const paying = async (pay: BookingChangePayAsk) => ({ pay: payingAs(dataOf(await quoteSettle(bookingId, pay)), 'card') })
      for (const amount of ['19.99', '0.00', '25.00']) {
        await refusedWith(stripe, () => sendSettle(bookingId, { pay: { ...ON_THE_CARD.pay, confirmed: { amountDue: amount, toPay: amount } } }), conflict('amount_changed', WORDS.amountChanged))
      }
      const onStoreCredit = await paying({ storeCredit: '20.00', giftCard: null })
      await storeCreditIs(4)
      await refusedWith(stripe, () => sendSettle(bookingId, onStoreCredit), conflict('store_credit_insufficient_or_invalid', WORDS.storeCreditChanged))
      const onAGiftCard = await paying({ storeCredit: null, giftCard: 'SEEDCARD' })
      await db.query("UPDATE gift_cards SET remaining_balance = '2.00' WHERE id = $1::uuid", [ID.giftCard])
      await refusedWith(stripe, () => sendSettle(bookingId, onAGiftCard), conflict('gift_card_insufficient_or_invalid', WORDS.giftCardChanged))
      await refusedWith(stripe, () => sendSettle(bookingId, { pay: { ...ON_THE_CARD.pay, payWith: null } }), { code: 'VALIDATION', reason: 'payment_method_required', message: WORDS.choosePayment })
      await db.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1::uuid', [ID.member])
      await refusedWith(stripe, () => sendSettle(bookingId, { pay: { ...ON_THE_CARD.pay, payWith: 'saved_card' } }), conflict('no_saved_card', WORDS.noSavedCard))
      expect(await bookingOf(bookingId)).toEqual(TO_PAY)
    })
  })
})

describe('when it can be paid for online: before its pay-by and its start', () => {
  const tooLate = conflict('too_late', WORDS.settleTooLate)

  it('until its pay-by: at it, neither quoted nor paid for, as the lapse sweep cancels it then', async () => {
    await run('pay-by', async (context) => {
      const bookingId = await lapsed(context)
      at('2026-11-11T08:59:59Z')
      expect(dataOf(await quoteSettle(bookingId)).price).toBe('20.00')
      at(PAY_BY)
      await bothRefuse(context, bookingId, tooLate)
      expect(await sweepNow()).toMatchObject({ lapsed: 1 })
      await bothRefuse(context, bookingId, conflict('booking_cancelled', WORDS.settleCancelled))
    })
  })

  it('until its session starts, when that comes first or it has no pay-by', async () => {
    await run('start', async (context) => {
      const bookingId = await lapsed(context)
      const payBy = (moment: string | null) => db.query('UPDATE bookings SET payment_due_by = $2::timestamptz WHERE id = $1::uuid', [bookingId, moment])
      for (const moment of ['2026-11-13T09:00:00Z', null]) {
        await payBy(moment)
        at('2026-11-12T09:59:59Z')
        expect(dataOf(await quoteSettle(bookingId)).price).toBe('20.00')
        at('2026-11-12T10:00:00Z')
        await bothRefuse(context, bookingId, tooLate)
      }
    })
  })

  it('in summer too, when London’s clocks are an hour ahead of the stored digits’ label', async () => {
    await run('start-in-summer', async (context) => {
      const bookingId = await lapsed(context)
      await db.query("UPDATE sessions SET start_time = '2027-07-01 10:00:00+00', end_time = '2027-07-01 11:00:00+00' WHERE id = $1::uuid", [ID.session])
      await db.query("UPDATE bookings SET start_time = '2027-07-01 10:00:00+00', end_time = '2027-07-01 11:00:00+00', payment_due_by = NULL WHERE id = $1::uuid", [bookingId])
      at('2027-07-01T08:59:59Z')
      expect(dataOf(await quoteSettle(bookingId)).price).toBe('20.00')
      at('2027-07-01T09:00:00Z')
      await bothRefuse(context, bookingId, tooLate)
    })
  })

  it.each([
    ['cancelled', "UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1::uuid", 'booking_cancelled', WORDS.settleCancelled],
    ['checked in', 'UPDATE bookings SET checked_in_at = now() WHERE id = $1::uuid', 'checked_in', WORDS.settleCheckedIn],
    ['confirmed', "UPDATE bookings SET status = 'confirmed', payment_due_by = NULL WHERE id = $1::uuid", 'booking_not_payment_needed', WORDS.settleNothingToPay],
    ['held by an unpaid order', "UPDATE bookings SET status = 'pending' WHERE id = $1::uuid", 'booking_pending', WORDS.settlePaymentOpen],
    ['finished', "UPDATE bookings SET status = 'completed' WHERE id = $1::uuid", 'taken_place', WORDS.settleTakenPlace],
    ['a no-show', "UPDATE bookings SET status = 'no-show' WHERE id = $1::uuid", 'taken_place', WORDS.settleTakenPlace],
    ['with no price kept', 'UPDATE booking_guests SET unit_price = NULL WHERE booking_id = $1::uuid', 'seat_price_missing', WORDS.settleNotOnline],
  ])('never a booking that is %s', async (name, change, reason, words) => {
    await run(`refused-${name}`, async (context) => {
      const bookingId = await lapsed(context)
      await db.query(change, [bookingId])
      await bothRefuse(context, bookingId, conflict(reason, words))
    })
  })

  it('never while a payment on it is being taken, said so before anything else (the W92k review’s item 7)', async () => {
    await run('payment-open', async (context) => {
      const bookingId = await lapsed(context)
      const first = paymentOf(await settles(bookingId))
      const waiting = conflict('website_payment_open', WORDS.settlePaymentOpen)
      // The booking reads as confirmed already, held: the old answer was "no longer awaiting payment".
      await bothRefuse(context, bookingId, waiting)
      at('2026-11-12T11:00:00Z')
      await bothRefuse(context, bookingId, waiting)
      context.stripe.declineCardPayment(first.paymentIntentId)
      expect(dataOf(await finishPayment(first.pendingId, MO)).status).toBe('not_paid')
    })
    await run('reader-open', async (context) => {
      const bookingId = await lapsed(context)
      expect(await context.call('settleLapsedBooking', { bookingId, payment: { method: 'reader' } })).toMatchObject({ settled: false })
      await bothRefuse(context, bookingId, conflict('reader_payment_open', WORDS.settlePaymentOpen))
    })
  })

  it('nothing else can be changed until it is paid for', async () => {
    await run('add-ons-first', async (context) => {
      const bookingId = await lapsed(context)
      const addOns = { addOns: [{ addOn: TOWEL, quantity: 1 }], credits: 0, pay: { ...ON_THE_CARD.pay, confirmed: { amountDue: '5.00', toPay: '5.00' } } }
      await refusedWith(
        context.stripe,
        () => post<BookingChangeOutput>(addOnsRoute, `/api/v1/customer/bookings/${bookingId}/addons`, { bookingId }, addOns, { as: MO, key: crypto.randomUUID() }),
        conflict('payment_needed', WORDS.paymentNeeded)
      )
    })
  })

  it('never while a refund on it is being checked', async () => {
    await run('refund-open', async (context) => {
      const bookingId = await lapsed(context)
      // A Worker refund claim with no finished row: a card refund on this booking still being checked.
      await db.query(
        `INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, request_id, details)
         VALUES (now(), 'staff', NULL, 'booking.refund_claimed', 'booking', $1::text, 'r', '{"worker": true}'::jsonb)`,
        [bookingId]
      )
      await bothRefuse(context, bookingId, conflict('refund_open', WORDS.settleRefundOpen))
      // Its id typed in capitals is the same booking: the claim is found by it.
      await bothRefuse(context, bookingId.toUpperCase(), conflict('refund_open', WORDS.settleRefundOpen))
    })
  })
})

describe('whose booking, and the switch', () => {
  it('someone else’s booking is not found, in the words for one that doesn’t exist', async () => {
    await run('not-theirs', async (context) => {
      const bookingId = await lapsed(context)
      const missing = { code: 'NOT_FOUND', reason: 'booking_not_found', message: WORDS.bookingNotFound }
      await bothRefuse(context, bookingId, missing, { as: SAM })
      await bothRefuse(context, crypto.randomUUID(), missing)
    })
  })

  it('signed out, or with a customer or a price in the body: refused before anything is read', async () => {
    await run('body', async (context) => {
      const bookingId = await lapsed(context)
      const before = await everything()
      const asked = context.stripe.calls.length
      expect((await quoteSettle(bookingId, ON_A_CARD, { as: null })).status).toBe(401)
      expect((await sendSettle(bookingId, ON_THE_CARD, { as: null })).status).toBe(401)
      for (const extra of [{ customerId: ID.customer }, { price: '1.00' }, { figures: { amountDue: 1 } }, { payment: { method: 'cash' } }]) {
        expect((await sendSettle(bookingId, { ...ON_THE_CARD, ...extra })).body.error?.code, JSON.stringify(extra)).toBe('VALIDATION')
      }
      expect([await everything(), context.stripe.calls.length]).toEqual([before, asked])
    })
  })

  it('off unless both kinds are on, named, with the press’s key left unused', async () => {
    await run('switched-off', async (context) => {
      const bookingId = await lapsed(context)
      const key = crypto.randomUUID()
      for (const [kinds, off] of [
        ['booking_changes', ['website_flows']],
        ['website_flows', ['booking_changes']],
        ['', ['website_flows', 'booking_changes']],
      ] as const) {
        for (const answer of [await quoteSettle(bookingId, ON_A_CARD, { kinds }), await sendSettle(bookingId, ON_THE_CARD, { kinds, key })]) {
          expect(answer.body.error).toMatchObject({ code: 'ACCOUNT_PATH_OFF', message: BOOKING_PAYMENT_WORDS.switchedOff, details: { reason: 'switched_off', kinds: off } })
        }
      }
      expect(dataOf(await sendSettle(bookingId, ON_THE_CARD, { key })).payment?.amount).toBe('20.00')
    })
  })

  it('the same press sent again is the same payment, taken once', async () => {
    await run('same-key', async (context) => {
      const bookingId = await lapsed(context)
      const key = crypto.randomUUID()
      const first = await settles(bookingId, { key })
      const again = await sendSettle(bookingId, ON_THE_CARD, { key })
      expect([again.replayed, dataOf(again)]).toEqual([true, dataOf(first)])
      await pays(context, first)
      expect((await settleOrders(bookingId)).length).toBe(1)
    })
    await run('same-key-no-card', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      const key = crypto.randomUUID()
      const pay = { storeCredit: '20.00', giftCard: null }
      const sent = { pay: payingAs(dataOf(await quoteSettle(bookingId, pay)), 'card') }
      await sendSettle(bookingId, sent, { key })
      expect((await sendSettle(bookingId, sent, { key })).replayed).toBe(true)
      expect([await balanceOf(ID.member), (await outbox()).length]).toEqual(['10.00', 1])
      // A second press of its own finds it paid for.
      await refusedWith(context.stripe, () => sendSettle(bookingId, sent), conflict('booking_not_payment_needed', WORDS.settleNothingToPay))
    })
  })
})

describe('limits (the W92k review’s item 2) and secrets (its item 5)', () => {
  it('each press is counted under its own name; a quote isn’t; past it a press is refused with its key unused', async () => {
    await run('press-limits', async (context) => {
      const bookingId = await lapsed(context)
      limits.on = true
      await quoteSettle(bookingId)
      expect(limits.asked).toEqual([])
      limits.refuse = (key) => key.startsWith('booking_settle:')
      const key = crypto.randomUUID()
      await refusedWith(context.stripe, () => sendSettle(bookingId, ON_THE_CARD, { key }), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: WORDS.tooManyTries })
      expect(limits.asked).toEqual(['booking_settle:unknown'])
      limits.refuse = null
      expect(dataOf(await sendSettle(bookingId, ON_THE_CARD, { key })).payment?.amount).toBe('20.00')
    })
  })

  it('a wrong gift card code counts once, in a quote or a press; past it every code is too many tries', async () => {
    await run('code-limits', async (context) => {
      const bookingId = await lapsed(context)
      limits.on = true
      const withCode = async (code: string) => dataOf(await quoteSettle(bookingId, { storeCredit: null, giftCard: code })).pay.giftCard?.problem?.reason ?? null
      expect([await withCode('SEEDCARD'), limits.asked.length, await withCode('NOPE'), limits.asked]).toEqual([null, 0, 'not_recognised', ['codes:unknown']])
      limits.refuse = (key) => key.startsWith('codes:')
      expect(await withCode('NOPE')).toBe('too_many_tries')
      const pressed = { pay: { ...ON_THE_CARD.pay, giftCard: { code: 'NOPE', amount: '1.00' }, confirmed: { amountDue: '20.00', toPay: '19.00' } } }
      await refusedWith(context.stripe, () => sendSettle(bookingId, pressed), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: CODE_WORDS.too_many_tries, field: 'giftCard' })
    })
  })

  it('a press’s stored payment secret is taken out after 15 minutes', async () => {
    const { pruneClientSecrets } = await import('@/server/http/idempotency')
    await run('secrets', async (context) => {
      const bookingId = await lapsed(context)
      paymentOf(await settles(bookingId))
      const stored = async () => (await db.query<{ secret: string | null }>("SELECT response #>> '{data,payment,clientSecret}' AS secret FROM api_idempotency WHERE endpoint LIKE '%/customer/bookings/%/settle'")).map((row) => row.secret !== null)
      expect(await stored()).toEqual([true])
      vi.setSystemTime(Date.now() + 14 * 60_000)
      expect(await pruneClientSecrets(db)).toBe(0)
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect([await pruneClientSecrets(db), await stored()]).toEqual([1, [false]])
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

describe('beside the lapse sweep (R9; W47r-a’s one-hour hold)', () => {
  it('pressed a second before the deadline: the sweep leaves it alone while it waits, and once paid for it stays paid', async () => {
    await run('lapse-paid', async (context) => {
      const bookingId = await lapsed(context)
      at('2026-11-11T08:59:59Z')
      const answer = await settles(bookingId)
      at('2026-11-11T09:05:00Z')
      expect(await sweepNow()).toMatchObject({ ran: true, lapsed: 0, left: 0, items: [] })
      await pays(context, answer)
      at('2026-11-11T09:30:00Z')
      expect(await sweepNow()).toMatchObject({ lapsed: 0, items: [] })
      expect(await bookingOf(bookingId)).toEqual(PAID)
    })
  })

  it('pressed a second before the deadline and never paid: the 5-minute check puts it back, and the next sweep cancels it, with their store credit theirs again', async () => {
    await run('lapse-never-paid', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      at('2026-11-11T08:59:59Z')
      paymentOf(await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      at('2026-11-11T09:20:00Z')
      await fiveMinuteCheck(context)
      expect([await bookingOf(bookingId), await balanceOf(ID.member)]).toEqual([TO_PAY, '30.00'])
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.settleTooLate))
      expect(await sweepNow()).toMatchObject({ lapsed: 1 })
      expect([(await bookingOf(bookingId))?.status, await placesTaken(), await creditsUsed()]).toEqual(['cancelled', 0, 0])
      // W92p (D1): the lapse's cancel owes the booker its email, as a desk or club cancel does; nothing else was queued.
      expect((await outbox()).map((row) => [row.key, row.kind, row.subject_id])).toEqual([[`booking_cancelled:${bookingId}`, 'booking_cancelled', bookingId]])
    })
  })

  it('the membership’s own payment being tried again holds the sweep off it for an hour; it still can’t be paid for past its pay-by', async () => {
    const retryStarted = () =>
      db.query(
        `INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, request_id, details)
         VALUES (now(), 'staff', NULL, $1, $2, $3::text, 'r', '{"state": "started", "retryId": "w92n-retry"}'::jsonb)`,
        [PAYMENT_RETRY_ACTION, PAYMENT_RETRY_ENTITY, ID.membership]
      )
    await run('retry-held', async (context) => {
      const bookingId = await lapsed(context)
      at('2026-11-11T08:30:00Z')
      await retryStarted()
      at('2026-11-11T09:05:00Z')
      expect((await sweepNow()).items).toEqual([{ bookingId, outcome: 'left', reason: 'payment_retry_held' }])
      await bothRefuse(context, bookingId, conflict('too_late', WORDS.settleTooLate))
      // The retry lands: covered by the credit again, with nothing to pay.
      expect(await renewalPaid()).toMatchObject({ action: 'reactivated', bookings_restored: 1 })
      await bothRefuse(context, bookingId, conflict('booking_not_payment_needed', WORDS.settleNothingToPay))
      expect(await bookingOf(bookingId)).toEqual(ON_THE_CREDIT)
    })
    await run('retry-open-and-paid', async (context) => {
      const bookingId = await lapsed(context)
      at('2026-11-11T08:30:00Z')
      await retryStarted()
      await pays(context, await settles(bookingId))
      await renewalPaid()
      expect([await bookingOf(bookingId), await creditsUsed()]).toEqual([PAID, 0])
    })
  })
})

describe('beside the membership’s own payment (R9; the W92k review’s item 1)', () => {
  it('landing before the press: nothing to pay, and nothing taken', async () => {
    await run('renewal-first', async (context) => {
      const bookingId = await lapsed(context)
      const quoted = { pay: payingAs(dataOf(await quoteSettle(bookingId)), 'card') }
      expect(await renewalPaid()).toMatchObject({ bookings_restored: 1 })
      await refusedWith(context.stripe, () => sendSettle(bookingId, quoted), conflict('booking_not_payment_needed', WORDS.settleNothingToPay))
      expect([await bookingOf(bookingId), await creditsUsed()]).toEqual([ON_THE_CREDIT, 1])
    })
  })

  it('landing while theirs waits, and theirs paid: the booking stays paid for, and the credit is theirs to use', async () => {
    await run('renewal-meanwhile-paid', async (context) => {
      const bookingId = await lapsed(context)
      const answer = await settles(bookingId)
      expect(await renewalPaid()).toMatchObject({ action: 'reactivated', bookings_restored: 0 })
      await pays(context, answer)
      expect([await bookingOf(bookingId), await creditsUsed()]).toEqual([PAID, 0])
    })
  })

  it('landing while theirs waits, and theirs given up: covered by the credit again, never left to be cancelled (the review’s item 1)', async () => {
    await run('renewal-meanwhile-given-up', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      const payment = paymentOf(await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      await renewalPaid()
      context.stripe.declineCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId, MO)).status).toBe('not_paid')
      expect([await bookingOf(bookingId), await creditsUsed(), await balanceOf(ID.member)]).toEqual([ON_THE_CREDIT, 1, '30.00'])
      at('2026-11-11T12:00:00Z')
      expect(await sweepNow()).toMatchObject({ lapsed: 0, items: [] })
      expect(await readBooking(bookingId, MO)).toMatchObject({ tag: 'upcoming', payBy: null, paymentOpen: false, offers: { pay: false } })
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w92n-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
const composed = async (key: string) => {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return composeEmail(db, row, CONFIG)
}
async function emailOf(key: string): Promise<ComposedEmail> {
  const made = await composed(key)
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
/** W94a: with W94A_EMAILS_OUT=<folder> set, an email is written there (HTML and text), for the pictures at 600 and 390 px. */
function preview(name: string, email: ComposedEmail): void {
  const out = process.env.W94A_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `To: ${email.to}\nSubject: ${email.subject}\nAttachments: ${email.attachments.map((file) => file.filename).join(', ') || 'none'}\n\n${email.text}`)
}

describe('the email: “Your booking is confirmed” (WQ247; the W92k review’s item 3; migration 046)', () => {
  it('paid for on a card: owed by the finish and not before, with the payment’s order', async () => {
    await run('email-card', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      await pays(context, await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      const key = `booking_confirmed:${bookingId}`
      const [order] = await settleOrders(bookingId)
      // All of it, not the card's part.
      expect(await outbox()).toEqual([{ key, kind: 'booking_confirmed', recipient: 'mo@example.com', order_id: order?.id, subject_id: bookingId, details: { confirmed: { paid: '20.00' } } }])
      expect(sends.asked).toEqual([[key]])
      const theirs = await emailOf(key)
      expect(theirs).toMatchObject({ to: 'mo@example.com', subject: 'Your booking is confirmed', attachments: [] })
      expect(linesOf(theirs.text)).toEqual([
        'https://paddock.test',
        'YOUR BOOKING IS CONFIRMED',
        'Hi Mo, your payment has gone through and your booking at the Paddock is confirmed.',
        'Your session:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        '1 person',
        'What you paid:',
        '£20',
        `View your booking https://paddock.test/account/bookings/${bookingId}`,
        'If you have any questions, you can contact us by replying to this email.',
        '©2026 The Paddock Wellness Club',
      ])
      // W94a item 3 (WQ257): the session's name drawn as the order confirmation's booking card draws its title.
      expect(textStylesOf(theirs.html, 'Sauna')).toEqual([await cardTitleStyle()])
      preview('booking-confirmed', theirs)
    })
  })

  it.each<[string, BookingChangePayAsk]>([
    ['store credit', { storeCredit: '20.00', giftCard: null }],
    ['a gift card', { storeCredit: null, giftCard: 'SEEDCARD' }],
  ])('paid for on %s, which writes no order: owed by the press, with the order that made the booking', async (name, pay) => {
    await run(`email-${name}`, async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      expect(dataOf(await settles(bookingId, { pay })).payment).toBeNull()
      const [row, ...others] = await outbox()
      expect(others).toEqual([])
      expect(row).toMatchObject({ key: `booking_confirmed:${bookingId}`, order_id: await madeBy(bookingId), details: { confirmed: { paid: '20.00' } } })
      expect(sends.asked).toEqual([[row?.key]])
      expect((await emailOf(row?.key ?? '')).subject).toBe('Your booking is confirmed')
    })
  })

  it('ended with nothing sent once the booking is cancelled, or has gone', async () => {
    await run('email-since', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      await settles(bookingId, { pay: { storeCredit: '20.00', giftCard: null } })
      const why = async () => {
        const made = await composed(`booking_confirmed:${bookingId}`)
        return made.kind === 'skip' ? made.reason : made.kind
      }
      expect(await why()).toBe('email')
      await db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1::uuid", [bookingId])
      expect(await why()).toBe('booking_cancelled')
      await db.query('UPDATE email_outbox SET subject_id = $2::uuid WHERE key = $1', [`booking_confirmed:${bookingId}`, crypto.randomUUID()])
      expect(await why()).toBe('booking_gone')
    })
  })

  it('one the desk settles emails nobody, as before', async () => {
    await run('email-desk', async (context) => {
      const bookingId = await lapsed(context)
      expect(await context.call('settleLapsedBooking', { bookingId, payment: { method: 'cash', confirmedCashAmount: 20 }, figures: { amountDue: 20, toCollect: 20 } })).toMatchObject({ settled: true })
      expect(await outbox()).toEqual([])
    })
  })

  it('before 046 is applied it is still paid for, on a card or not, and nobody is emailed', async () => {
    const { pg } = environment.database
    for (const pay of [ON_A_CARD, { storeCredit: '20.00', giftCard: null }]) {
      await run(`email-without-046-${pay.storeCredit ?? 'card'}`, async (context) => {
        const bookingId = await lapsed(context, { storeCredit: true })
        await pg.exec(`RESET ROLE; BEGIN; ${DOWN_046} COMMIT; SET ROLE paddock_worker;`)
        try {
          const answer = await settles(bookingId, { pay })
          if (dataOf(answer).payment) await pays(context, answer)
          expect([await bookingOf(bookingId), await outbox(), sends.asked.flat()]).toEqual([PAID, [], []])
        } finally {
          await pg.exec(`RESET ROLE; ${SQL_046} ${KINDS_047} ${KINDS_049} ${KINDS_050} SET ROLE paddock_worker;`)
        }
      })
    }
  })
})

describe('the account’s pages before, while one is waiting, and after (the W92k review’s item 4)', () => {
  const shown = (page: Awaited<ReturnType<typeof readBooking>>) => page.payments.map((paid) => [paid.change, paid.orderNumber === null ? null : 'order', paid.amount, paid.paidWith])
  const NOTHING = { pay: false, move: false, cancel: false, addOns: false, addGuest: false }
  /** The Dashboard's item for it. */
  const attention = async ({ stripe }: ScenarioContext) =>
    (await readCustomerDashboard(db, ID.member, { stripe: () => stripe, startedAt: Date.now() })).attention.filter((item) => item.kind === 'payment_needed').map((item) => (item.kind === 'payment_needed' ? [item.bookingId, item.payBy] : []))

  it('offered while it can be paid for; nothing while its payment waits; then an ordinary booking', async () => {
    await run('page', async (context) => {
      const bookingId = await lapsed(context)
      const payBy = '2026-11-11T09:00:00+00:00'
      expect(await readBooking(bookingId, MO)).toMatchObject({ tag: 'payment_needed', payBy, paymentOpen: false, offers: { ...NOTHING, pay: true } })
      expect(await attention(context)).toEqual([[bookingId, payBy]])
      const answer = await settles(bookingId)
      expect(await readBooking(bookingId, MO)).toMatchObject({ tag: 'upcoming', payBy: null, paymentOpen: true, offers: NOTHING })
      expect(await attention(context)).toEqual([])
      await pays(context, answer)
      const page = await readBooking(bookingId, MO)
      expect(page).toMatchObject({ tag: 'upcoming', payBy: null, paymentOpen: false, paid: { money: '20.00', credits: 0 }, offers: { pay: false, move: true, cancel: true, addOns: true, addGuest: true } })
      expect(shown(page)[1]).toEqual([null, 'order', '20.00', ['card']])
      expect(page.paidInAll.amount).toBe('20.00')
    })
  })

  it('offered by the rule’s own test: never past its pay-by, checked in, or once its session has started', async () => {
    await run('page-offers', async (context) => {
      const bookingId = await lapsed(context)
      const offered = async () => (await readBooking(bookingId, MO)).offers.pay
      at('2026-11-11T08:59:59Z')
      expect(await offered()).toBe(true)
      at(PAY_BY)
      expect(await offered()).toBe(false)
      await db.query('UPDATE bookings SET payment_due_by = NULL WHERE id = $1::uuid', [bookingId])
      at('2026-11-12T09:59:59Z')
      expect(await offered()).toBe(true)
      at('2026-11-12T10:00:00Z')
      expect(await offered()).toBe(false)
      at('2026-11-12T09:30:00Z')
      await db.query('UPDATE bookings SET checked_in_at = now() WHERE id = $1::uuid', [bookingId])
      expect(await offered()).toBe(false)
    })
    await run('page-offers-sams', async ({ call }) => {
      const { bookingId } = (await call('createOrder', { customerId: ID.customer, booking: paidSeat([sam]), payment: { method: 'card' } })) as { bookingId: string }
      expect((await readBooking(bookingId)).offers).toEqual({ pay: false, move: true, cancel: true, addOns: true, addGuest: true })
    })
  })

  it('paid for with no card, where no order is written: still a payment, and how', async () => {
    await run('page-no-order', async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      await settles(bookingId, { pay: { storeCredit: '12.00', giftCard: 'SEEDCARD' } })
      const page = await readBooking(bookingId, MO)
      expect(shown(page)[1]).toEqual(['payment', null, '20.00', ['store_credit', 'gift_card']])
      expect([page.paidInAll.amount, page.paid.money]).toEqual(['20.00', '20.00'])
    })
  })
})

describe('given back afterwards (L-A5): what they paid, once. Online it is all store credit; the desk is never offered more on the card than the card took', () => {
  const customer = { customerId: ID.member, authUserId: MO, email: 'mo@example.com', loginEmail: 'mo@example.com' }

  it.each<[string, BookingChangePayAsk, { card: number; storeCredit: number }, string]>([
    ['a card', ON_A_CARD, { card: 20, storeCredit: 0 }, '50.00'],
    ['store credit', { storeCredit: '20.00', giftCard: null }, { card: 0, storeCredit: 20 }, '30.00'],
    ['a gift card', { storeCredit: null, giftCard: 'SEEDCARD' }, { card: 0, storeCredit: 20 }, '50.00'],
    ['£2 of store credit and a card', { storeCredit: '2.00', giftCard: null }, { card: 18, storeCredit: 2 }, '48.00'],
  ])('paid for with %s', async (name, pay, parts, balance) => {
    await run(`back-${name}`, async (context) => {
      const bookingId = await lapsed(context, { storeCredit: true })
      const answer = await settles(bookingId, { pay })
      if (dataOf(answer).payment) await pays(context, answer)
      const atTheDesk = await quoteCancel(db, 'cancel', bookingId, [])
      expect({ refund: atTheDesk.refund, parts: atTheDesk.parts }).toEqual({ refund: 20, parts })
      const { storeCredit, canCancel } = await quoteCustomerBookingCancel(db, bookingId, customer)
      expect([storeCredit, canCancel]).toEqual([20, true])
      const cancel = () => cancelCustomerBooking(db, bookingId, { confirmed: { storeCredit } }, customer, 'w92n-given-back')
      expect((await cancel()).answer).toMatchObject({ storeCreditRefunded: 20 })
      await expect(cancel()).rejects.toMatchObject({ details: { reason: 'already_cancelled' } })
      // The credit was given back when it was paid for, so the cancel gives back none.
      expect([await balanceOf(ID.member), await creditsUsed(), context.stripe.refundsSent]).toEqual([balance, 0, []])
    })
  })

  it('a guest’s place, paid for when it was booked, is never asked for again, and comes back beside it', async () => {
    await run('back-with-a-guest', async (context) => {
      const { call, stripe } = context
      const alex = { name: 'Alex Guest', email: 'alex@example.com' }
      const { bookingId } = (await call('createOrder', { customerId: ID.member, booking: { ...paidSeat([mo, alex]), ...memberCredit }, payment: { method: 'card' } })) as { bookingId: string }
      await db.query("UPDATE bookings SET status = 'payment_needed', payment_due_by = $2::timestamptz WHERE id = $1::uuid", [bookingId, PAY_BY])
      await storeCreditIs(30)
      const before = await bookingOf(bookingId)
      expect(before).toEqual({ ...TO_PAY, paid: '20.00' })
      // Theirs alone is charged. Not paid, the booking keeps what the guest's place cost.
      const refused = paymentOf(await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      expect([refused.amount, (await bookingOf(bookingId))?.paid]).toEqual(['15.00', '40.00'])
      stripe.declineCardPayment(refused.paymentIntentId)
      await finishPayment(refused.pendingId, MO)
      expect([await bookingOf(bookingId), await balanceOf(ID.member)]).toEqual([before, '30.00'])
      await pays(context, await settles(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      expect([await bookingOf(bookingId), (await outbox()).map((row) => row.details)]).toEqual([{ ...PAID, paid: '40.00' }, [{ confirmed: { paid: '20.00' } }]])
      const atTheDesk = await quoteCancel(db, 'cancel', bookingId, [])
      expect([atTheDesk.refund, atTheDesk.parts]).toEqual([40, { card: 35, storeCredit: 5 }])
      expect((await cancelCustomerBooking(db, bookingId, { confirmed: { storeCredit: 40 } }, customer, 'w92n-given-back')).answer).toMatchObject({ storeCreditRefunded: 40 })
      expect([await balanceOf(ID.member), stripe.refundsSent]).toEqual(['65.00', []])
    })
  })
})
