import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addOnsRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/route'
import { POST as addOnsQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/addons/quote/route'
import { POST as guestRoute } from '@/app/api/v1/customer/bookings/[bookingId]/guests/route'
import { POST as guestQuoteRoute } from '@/app/api/v1/customer/bookings/[bookingId]/guests/quote/route'
import { POST as waiverEmailRoute } from '@/app/api/v1/customer/bookings/guests/[guestId]/waiver-email/route'
import type { BookingAddOnsQuote, BookingChangeOutput, BookingChangePayAsk, BookingGuestQuote } from '@/contracts'
import type { Db } from '@/server/db'
import type { OutboxFilter } from '@/server/rules/email/outbox'
import { quoteCancel } from '@/server/rules/bookings/cancel'
import { CODE_WORDS, FIELD_WORDS } from '@/server/rules/orders/checkout-words'
import { readOrderView } from '@/server/rules/orders/order-view'
import { CHANGES_ON, dataOf, finishPayment, LOGINS_SQL, MO, ON_A_CARD, payingAs, paymentOf, post, readBooking, refusalOf, ROBE, SAM, seedWithLogins, TOWEL, type Answer, type Press } from '@/server/rules/testing/customer-changes'
import { NOT_THE_DESK_ORDERS_OWN } from '@/server/rules/testing/desk-order-emails'
import { ID, memberCredit, mo, paidSeat, sam, tieredPrivatePrices } from '@/server/rules/testing/replay/scenarios'
import { replay, startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { BOOKING_PAYMENT_WORDS } from './booking-payment-words'
import { cancelCustomerBooking, quoteCustomerBookingCancel } from './cancels'
import { CUSTOMER_CHANGE_WORDS as WORDS } from './change-words'

// Brief W92lmn part A (the W92 account plan's W92l; WQ195; L-A3, L-A4, L-A5, L-A7; the W92k review's items 2 to 5 and 7):
// the customer adds add-ons, or a guest, to a booking they already have, through the website's own routes on the replay's
// live schema: the quote, the press with the figures it showed, then the payment's finish. What W92k proved of the payment
// itself (C1, the finish against the webhook and reconcile, the undo) is website-flow.test.ts's and its Postgres races'.
//
// The replay's clock is 10 Nov 2026 09:00. The public session is 12 Nov 10:00, so add-ons and guests close at 08:00 that
// day. Sam: £30 store credit, a saved Visa 4242, no membership. Mo: a Herd member with 2 add-on credits. A towel is £5; a
// robe £10, £8 to a member.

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
/** The routes' send after commit, recorded and never made: what each asked for, and the rows the database held by then. */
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

const run = (name: string, steps: (context: ScenarioContext) => Promise<void>) => replay(environment, { name: `w92l-${name}`, seed: seedWithLogins, run: steps }, workerSide())

// --- The four routes, as the page calls them

type Choice = { addOn: string; quantity: number }
const towels = (quantity: number): Choice => ({ addOn: TOWEL, quantity })
const robes = (quantity: number): Choice => ({ addOn: ROBE, quantity })
const bea = { name: 'Bea Guest', email: 'bea@example.com', over18: true }

const quoteAddOns = (bookingId: string, addOns: Choice[], pay: BookingChangePayAsk = ON_A_CARD, press: Press = {}) =>
  post<BookingAddOnsQuote>(addOnsQuoteRoute, `/api/v1/customer/bookings/${bookingId}/addons/quote`, { bookingId }, { addOns, pay }, press)
const quoteGuest = (bookingId: string, pay: BookingChangePayAsk = ON_A_CARD, press: Press = {}) =>
  post<BookingGuestQuote>(guestQuoteRoute, `/api/v1/customer/bookings/${bookingId}/guests/quote`, { bookingId }, { pay }, press)
const sendAddOns = (bookingId: string, body: unknown, press: Press = {}) =>
  post<BookingChangeOutput>(addOnsRoute, `/api/v1/customer/bookings/${bookingId}/addons`, { bookingId }, body, { key: crypto.randomUUID(), ...press })
const sendGuest = (bookingId: string, body: unknown, press: Press = {}) =>
  post<BookingChangeOutput>(guestRoute, `/api/v1/customer/bookings/${bookingId}/guests`, { bookingId }, body, { key: crypto.randomUUID(), ...press })

/** The add-ons pressed as they were quoted. */
async function addAddOns(bookingId: string, addOns: Choice[], { pay = ON_A_CARD, way = 'card', ...press }: Press & { pay?: BookingChangePayAsk; way?: 'card' | 'saved_card' } = {}) {
  const quote = dataOf(await quoteAddOns(bookingId, addOns, pay, press))
  return sendAddOns(bookingId, { addOns, credits: quote.credits, pay: payingAs(quote, way) }, press)
}
/** A guest pressed as they were quoted. */
async function addGuest(bookingId: string, { guest = bea, pay = ON_A_CARD, way = 'card', ...press }: Press & { guest?: typeof bea; pay?: BookingChangePayAsk; way?: 'card' | 'saved_card' } = {}) {
  const quote = dataOf(await quoteGuest(bookingId, pay, press))
  return sendGuest(bookingId, { ...guest, pay: payingAs(quote, way) }, press)
}

// --- The bookings they change

const alex = { name: 'Alex Guest', email: 'alex@example.com' }
const onCard = { payment: { method: 'card' } }
const booked = async ({ call }: ScenarioContext, customerId: string, order: Record<string, unknown>) => ((await call('createOrder', { customerId, ...order })) as { bookingId: string }).bookingId
/** Sam's own £20 seat on 12 Nov, on the saved card. */
const samsSeat = (context: ScenarioContext) => booked(context, ID.customer, { booking: paidSeat([sam]), ...onCard })
/** Mo's, on the membership's credit. */
const mosSeat = (context: ScenarioContext) => booked(context, ID.member, { booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
/** Sam and Alex in the private session (£100). */
const samsPrivate = (context: ScenarioContext) => booked(context, ID.customer, { booking: { ...paidSeat([sam, alex]), sessionId: ID.privateSession }, ...onCard })

// --- What the tests read

const linesOf = (bookingId: string) =>
  db.query<{ name: string; quantity: number; price: string; source: string; order_source: string | null; method: string | null }>(
    `SELECT a.name, l.quantity, l.price_at_purchase::text AS price, l.redemption_source AS source, o.order_source, o.payment_method AS method
       FROM addon_order_lines l JOIN addons a ON a.id = l.addon_id LEFT JOIN orders o ON o.id = l.order_id WHERE l.booking_id = $1::uuid ORDER BY a.name DESC, l.id`,
    [bookingId]
  )
const guestsOf = (bookingId: string) =>
  db.query<{ name: string; email: string | null; price: string | null }>(
    "SELECT guest_name AS name, guest_email AS email, unit_price::text AS price FROM booking_guests WHERE booking_id = $1::uuid AND guest_type <> 'account_holder' ORDER BY guest_name",
    [bookingId]
  )
const addonCredits = async (membershipId: string = ID.membership) =>
  (await db.query<{ period: number; bonus: number }>('SELECT addon_credits_remaining AS period, bonus_addon_credits AS bonus FROM customer_memberships WHERE id = $1::uuid', [membershipId]))[0]
const balanceOf = async (customerId: string) => (await db.query<{ balance: string }>('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1::uuid', [customerId]))[0]?.balance
const giftCardLeft = async () => (await db.query<{ left: string }>('SELECT remaining_balance::text AS left FROM gift_cards WHERE id = $1::uuid', [ID.giftCard]))[0]?.left
const placesTaken = async (sessionId: string) => (await db.query<{ taken: number }>('SELECT total_booked AS taken FROM sessions WHERE id = $1::uuid', [sessionId]))[0]?.taken
const OUTBOX_SQL = `SELECT key, kind, recipient, order_id FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN} ORDER BY kind, key`
const outbox = () => db.query<{ key: string; kind: string; recipient: string | null; order_id: string | null }>(OUTBOX_SQL)
const changeOrders = (bookingId: string) =>
  db.query<{ id: string; source: string; method: string | null; total: string }>(
    `SELECT DISTINCT o.id, o.order_source AS source, o.payment_method AS method, o.order_total::text AS total, o.created_at FROM orders o
      WHERE o.order_source = 'online' AND (EXISTS (SELECT 1 FROM order_line_items l WHERE l.order_id = o.id AND l.booking_id = $1::uuid)
                                           OR EXISTS (SELECT 1 FROM addon_order_lines a WHERE a.order_id = o.id AND a.booking_id = $1::uuid)) ORDER BY o.created_at`,
    [bookingId]
  )

/** The change's order as its customer opens it, and as its confirmation email is written from. */
async function orderSeen(orderId: string | undefined, customerId: string = ID.customer) {
  const { order } = await readOrderView(db, orderId ?? '', { customerId })
  if (!order) throw new Error('The order is not shown.')
  return order
}
/** An order's totals with nothing but what each test names. */
const NO_EXTRAS_PAID = { discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [] }

/** Every row a change can touch, so a refusal can be held to have changed none. */
async function everything(): Promise<Record<string, unknown>> {
  const tables = ['bookings', 'booking_guests', 'sessions', 'customers', 'gift_cards', 'gift_card_redemptions', 'store_credit_transactions', 'addon_order_lines', 'customer_memberships', 'orders', 'order_line_items', 'pending_reader_payments', 'email_outbox']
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
/** Both the quote and the press refuse it alike: the press sent what an earlier quote showed. */
async function bothRefuseAddOns({ stripe }: ScenarioContext, bookingId: string, refusal: ReturnType<typeof conflict>, press: Press = {}) {
  await refusedWith(stripe, () => quoteAddOns(bookingId, [towels(1)], ON_A_CARD, press), refusal)
  await refusedWith(stripe, () => sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }, press), refusal)
}
async function bothRefuseGuest({ stripe }: ScenarioContext, bookingId: string, refusal: ReturnType<typeof conflict>, press: Press = {}) {
  await refusedWith(stripe, () => quoteGuest(bookingId, ON_A_CARD, press), refusal)
  await refusedWith(stripe, () => sendGuest(bookingId, { ...bea, pay: TWENTY_ON_A_CARD }, press), refusal)
}
const onACardFor = (amount: string) => ({ storeCredit: null, giftCard: null, payWith: 'card' as const, confirmed: { amountDue: amount, toPay: amount } })
const FIVE_ON_A_CARD = onACardFor('5.00')
const TWENTY_ON_A_CARD = onACardFor('20.00')
const at = (moment: string) => vi.setSystemTime(new Date(moment))

// ---------------------------------------------------------------------------------------------------------------------

describe('what add-ons would cost, quoted (W92l)', () => {
  it('the catalogue’s prices for someone who isn’t a member: the full price, then a sale’s; their balance and saved card beside it', async () => {
    await run('quote-prices', async (context) => {
      const bookingId = await samsSeat(context)
      expect(dataOf(await quoteAddOns(bookingId, [towels(2), robes(1)]))).toEqual({
        bookingId,
        addOns: [
          { addOn: TOWEL, name: 'Towel', quantity: 2, price: '10.00', credits: 0 },
          { addOn: ROBE, name: 'Robe', quantity: 1, price: '10.00', credits: 0 },
        ],
        credits: 0,
        pay: { amountDue: '20.00', storeCredit: { available: '30.00', used: '0.00', most: '20.00' }, giftCard: null, toPay: '20.00', cardNeeded: true, savedCard: { brand: 'visa', last4: '4242' } },
      })
      await db.query('UPDATE addons SET sale_price = 3.50 WHERE id = $1::uuid', [ID.addon])
      expect(dataOf(await quoteAddOns(bookingId, [towels(2)]))).toMatchObject({ addOns: [{ price: '7.00' }], pay: { amountDue: '7.00', toPay: '7.00' } })
    })
  })

  it('a member’s price, and a Herd member’s add-on credits: a whole line or none of it, in the order chosen', async () => {
    await run('quote-member', async (context) => {
      const bookingId = await mosSeat(context)
      const quoted = async (...addOns: Choice[]) => dataOf(await quoteAddOns(bookingId, addOns, ON_A_CARD, { as: MO }))
      // Two credits: both towels, and the robe at the member's price.
      expect(await quoted(towels(2), robes(1))).toMatchObject({
        addOns: [
          { name: 'Towel', quantity: 2, price: '0.00', credits: 2 },
          { name: 'Robe', quantity: 1, price: '8.00', credits: 0 },
        ],
        credits: 2,
        pay: { amountDue: '8.00', storeCredit: null, savedCard: { brand: 'visa', last4: '4444' } },
      })
      // Three towels are more than the credits cover, so the line is paid for.
      expect(await quoted(towels(3))).toMatchObject({ addOns: [{ price: '15.00', credits: 0 }], credits: 0, pay: { amountDue: '15.00' } })
      // Everything on credits: nothing to pay, and no card asked for.
      expect(await quoted(robes(1))).toMatchObject({ addOns: [{ price: '0.00', credits: 1 }], credits: 1, pay: { amountDue: '0.00', toPay: '0.00', cardNeeded: false } })
      // WQ201: the month's own and the bonus together.
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 1, bonus_addon_credits = 1 WHERE id = $1::uuid', [ID.membership])
      expect(await quoted(towels(2))).toMatchObject({ credits: 2, pay: { amountDue: '0.00' } })
      // A member not yet Herd: the member's price, and no credit.
      await db.query('UPDATE customer_memberships SET is_herd = false WHERE id = $1::uuid', [ID.membership])
      expect(await quoted(robes(1))).toMatchObject({ addOns: [{ price: '8.00', credits: 0 }], credits: 0 })
    })
  })

  it('no credit for a booking its payer doesn’t attend, as at the checkout', async () => {
    await run('quote-not-attending', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query("UPDATE booking_guests SET guest_type = 'additional_guest', guest_name = 'Cy Guest' WHERE booking_id = $1::uuid", [bookingId])
      expect(dataOf(await quoteAddOns(bookingId, [towels(1)], ON_A_CARD, { as: MO }))).toMatchObject({ addOns: [{ price: '5.00', credits: 0 }], credits: 0 })
    })
  })

  it('store credit up to the balance and what is due, then a gift card, then what is left for a card (never 1p to 29p)', async () => {
    await run('quote-pay', async (context) => {
      const bookingId = await samsSeat(context)
      const paid = async (addOns: Choice[], pay: BookingChangePayAsk) => dataOf(await quoteAddOns(bookingId, addOns, pay)).pay
      expect(await paid([towels(8)], { storeCredit: '50.00', giftCard: null })).toMatchObject({ amountDue: '40.00', storeCredit: { available: '30.00', used: '30.00', most: '30.00' }, toPay: '10.00' })
      expect(await paid([towels(8)], { storeCredit: '10', giftCard: 'seedcard ' })).toMatchObject({
        storeCredit: { used: '10.00' },
        giftCard: { code: 'SEEDCARD', last4: 'CARD', used: '30.00', left: '10.00', problem: null },
        toPay: '0.00',
        cardNeeded: false,
      })
      // £5 with £4.90 of store credit would leave a card 10p: Stripe's smallest is 30p, so the store credit gives way.
      expect(await paid([towels(1)], { storeCredit: '4.90', giftCard: null })).toMatchObject({ storeCredit: { used: '4.70' }, toPay: '0.30', cardNeeded: true })
      expect(await paid([towels(1)], { storeCredit: null, giftCard: 'NOPE' })).toMatchObject({ giftCard: { code: 'NOPE', used: null, problem: { reason: 'not_recognised', message: CODE_WORDS.not_recognised } }, toPay: '5.00' })
      await db.query("UPDATE gift_cards SET expiry_date = '2026-11-09' WHERE id = $1::uuid", [ID.giftCard])
      expect(await paid([towels(1)], { storeCredit: null, giftCard: 'SEEDCARD' })).toMatchObject({ giftCard: { problem: { reason: 'expired', message: CODE_WORDS.expired } }, toPay: '5.00' })
    })
  })

  it('an add-on that isn’t on the website, has been taken off sale, or has no price for them can’t be chosen', async () => {
    await run('quote-unavailable', async (context) => {
      const bookingId = await samsSeat(context)
      const refused = (addOn: string) => refusedWith(context.stripe, () => quoteAddOns(bookingId, [{ addOn, quantity: 1 }]), { code: 'VALIDATION', reason: 'addon_unavailable', message: WORDS.addOnUnavailable })
      await refused('addOn-gone')
      await db.query('UPDATE addons SET active = false WHERE id = $1::uuid', [ID.addon])
      await refusedWith(context.stripe, () => quoteAddOns(bookingId, [towels(1)]), { code: 'VALIDATION', reason: 'addon_inactive', message: WORDS.addOnUnavailable })
      await db.query('UPDATE addons SET base_price = NULL WHERE id = $1::uuid', [ID.robe])
      // A member's price and no other: Sam isn't one.
      await refusedWith(context.stripe, () => quoteAddOns(bookingId, [robes(1)]), { code: 'VALIDATION', reason: 'addon_price_not_set', message: WORDS.addOnUnavailable })
    })
  })
})

describe('adding add-ons (W92l)', () => {
  it('on a card: held, then made when the browser has paid, on an online order of its own, with its confirmation sent', async () => {
    await run('add-ons-card', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const answer = await addAddOns(bookingId, [towels(2), robes(1)])
      const payment = paymentOf(answer)
      expect(dataOf(answer)).toEqual({ bookingId, payment: { pendingId: payment.pendingId, paymentIntentId: payment.paymentIntentId, clientSecret: expect.any(String), amount: '20.00', savedCard: false } })
      // Nothing is owed an email until it is paid.
      expect([await outbox(), sends.asked]).toEqual([[], []])
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId))).toEqual({ pendingId: payment.pendingId, status: 'paid' })
      expect(await linesOf(bookingId)).toEqual([
        { name: 'Towel', quantity: 2, price: '5.00', source: 'paid', order_source: 'online', method: 'card' },
        { name: 'Robe', quantity: 1, price: '10.00', source: 'paid', order_source: 'online', method: 'card' },
      ])
      const [order] = await changeOrders(bookingId)
      expect(order).toMatchObject({ source: 'online', method: 'card', total: '20.00' })
      expect(await outbox()).toEqual([{ key: `order_confirmation:${order?.id}`, kind: 'order_confirmation', recipient: 'sam@example.com', order_id: order?.id }])
      expect(sends.asked).toEqual([[`order_confirmation:${order?.id}`]])
    })
  })

  it('on the saved card: the payment names it, and nothing is taken until the browser confirms it', async () => {
    await run('add-ons-saved-card', async (context) => {
      const bookingId = await samsSeat(context)
      const taken = context.stripe.netPence
      const payment = paymentOf(await addAddOns(bookingId, [towels(1)], { way: 'saved_card' }))
      expect(payment).toMatchObject({ amount: '5.00', savedCard: true })
      expect((await context.stripe.paymentIntents.retrieve(payment.paymentIntentId)).payment_method).toBe('pm_seed')
      expect(context.stripe.netPence).toBe(taken)
    })
  })

  it('all on store credit: made in the press, on an online order, and its confirmation sent once it has committed', async () => {
    await run('add-ons-store-credit', async (context) => {
      const bookingId = await samsSeat(context)
      expect(dataOf(await addAddOns(bookingId, [towels(2)], { pay: { storeCredit: '10.00', giftCard: null } }))).toEqual({ bookingId, payment: null })
      expect(await linesOf(bookingId)).toEqual([{ name: 'Towel', quantity: 2, price: '5.00', source: 'paid', order_source: 'online', method: 'store_credit' }])
      expect(await balanceOf(ID.customer)).toBe('20.00')
      const [order] = await changeOrders(bookingId)
      expect(sends.asked).toEqual([[`order_confirmation:${order?.id}`]])
    })
  })

  it('store credit, a gift card and a card together', async () => {
    await run('add-ons-three-ways', async (context) => {
      const bookingId = await samsSeat(context)
      await db.query("UPDATE gift_cards SET remaining_balance = '6.00' WHERE id = $1::uuid", [ID.giftCard])
      const payment = paymentOf(await addAddOns(bookingId, [towels(4)], { pay: { storeCredit: '3.00', giftCard: 'seedcard' } }))
      expect([payment.amount, await balanceOf(ID.customer), await giftCardLeft()]).toEqual(['11.00', '27.00', '0.00'])
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId)).status).toBe('paid')
      const [order] = await changeOrders(bookingId)
      expect(order).toMatchObject({ source: 'online', method: 'card', total: '11.00' })
      // The order holds the card's £11 (as a desk payment's does), but what they read is the whole £20 and how it was paid.
      const view = await orderSeen(order?.id)
      // W94b (WQ263): the VAT is on the whole £20 charged, however paid: £20.00 / 6 = £3.33 (not £11.00 / 6).
      expect(view.totals).toEqual({ ...NO_EXTRAS_PAID, subtotal: '20.00', storeCredit: '3.00', giftCards: [{ last4: 'CARD', amount: '6.00' }], totalPaid: '11.00', vatIncluded: '3.33' })
      expect(view.bookings.map((b) => [b.paidTowards, b.seats, b.addons.map((addOn) => [addOn.name, addOn.quantity, addOn.price])])).toEqual([[null, [], [['Towel', 4, '20.00']]]])
      const page = await readBooking(bookingId)
      expect(page.payments.at(-1)).toMatchObject({ orderId: order?.id, amount: '20.00', paidWith: ['store_credit', 'gift_card', 'card'], addOnsOnly: true })
      // His place's £20 at the desk, then these towels: “Total paid £40”.
      expect([page.payments.map((paid) => paid.addOnsOnly), page.paidInAll]).toEqual([[false, true], { amount: '40.00', sessionCredits: 0, addOnCredits: 0 }])
    })
  })

  it('all on store credit and a gift card: the order itself holds it all, so it is said once', async () => {
    await run('add-ons-said-once', async (context) => {
      const bookingId = await samsSeat(context)
      expect(dataOf(await addAddOns(bookingId, [towels(2)], { pay: { storeCredit: '4.00', giftCard: 'SEEDCARD' } })).payment).toBeNull()
      const [order] = await changeOrders(bookingId)
      // W94b: £10.00 / 6 = £1.6666… → £1.67.
      expect((await orderSeen(order?.id)).totals).toEqual({ ...NO_EXTRAS_PAID, subtotal: '10.00', storeCredit: '4.00', giftCards: [{ last4: 'CARD', amount: '6.00' }], totalPaid: '0.00', vatIncluded: '1.67' })
      expect((await readBooking(bookingId)).payments.at(-1)).toMatchObject({ orderId: order?.id, amount: '10.00', paidWith: ['store_credit', 'gift_card'] })
    })
  })

  it('on add-on credits alone: nothing to pay, no order, no confirmation, the month’s own credits first', async () => {
    await run('add-ons-credits', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 1, bonus_addon_credits = 2 WHERE id = $1::uuid', [ID.membership])
      const taken = context.stripe.calls.length
      expect(dataOf(await addAddOns(bookingId, [towels(2)], { as: MO }))).toEqual({ bookingId, payment: null })
      expect(await linesOf(bookingId)).toEqual([{ name: 'Towel', quantity: 2, price: '5.00', source: 'membership_credit', order_source: null, method: null }])
      expect(await addonCredits()).toEqual({ period: 0, bonus: 1 })
      expect([context.stripe.calls.length, await changeOrders(bookingId), await outbox(), sends.asked]).toEqual([taken, [], [], []])
    })
  })

  it('some on credits and the rest on a card: undone when the card is refused, its credits and places back, no email owed', async () => {
    await run('add-ons-declined', async (context) => {
      const bookingId = await mosSeat(context)
      const before = await everything()
      const payment = paymentOf(await addAddOns(bookingId, [towels(2), robes(1)], { as: MO }))
      expect([payment.amount, await addonCredits()]).toEqual(['8.00', { period: 0, bonus: 0 }])
      context.stripe.declineCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId, MO))).toEqual({ pendingId: payment.pendingId, status: 'not_paid', message: BOOKING_PAYMENT_WORDS.notPaid })
      const after = await everything()
      expect([after['addon_order_lines'], after['email_outbox'], after['orders'], sends.asked]).toEqual([before['addon_order_lines'], before['email_outbox'], before['orders'], []])
      expect(await addonCredits()).toEqual({ period: 2, bonus: 0 })
    })
  })

  it('a price changed since it was quoted is refused, with nothing taken (Q18); so are credits they weren’t shown', async () => {
    await run('add-ons-changed', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const quote = dataOf(await quoteAddOns(bookingId, [towels(1)]))
      await db.query('UPDATE addons SET base_price = 6 WHERE id = $1::uuid', [ID.addon])
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: payingAs(quote) }), conflict('amount_changed', WORDS.amountChanged))
      // Cheaper now is a changed price too.
      await db.query('UPDATE addons SET base_price = 4 WHERE id = $1::uuid', [ID.addon])
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: payingAs(quote) }), conflict('amount_changed', WORDS.amountChanged))
    })
    await run('add-on-credits-changed', async (context) => {
      const { stripe } = context
      const bookingId = await mosSeat(context)
      const addOns = [towels(2)]
      const shown = dataOf(await quoteAddOns(bookingId, addOns, ON_A_CARD, { as: MO }))
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 1 WHERE id = $1::uuid', [ID.membership])
      const changed = conflict('credits_changed', WORDS.addOnCreditsChanged)
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns, credits: shown.credits, pay: payingAs(shown) }, { as: MO }), changed)
      // Given more since: credits they weren't told of are never spent.
      const paying = dataOf(await quoteAddOns(bookingId, addOns, ON_A_CARD, { as: MO }))
      await db.query('UPDATE customer_memberships SET addon_credits_remaining = 2 WHERE id = $1::uuid', [ID.membership])
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns, credits: paying.credits, pay: payingAs(paying) }, { as: MO }), changed)
    })
  })

  it('a balance or a gift card spent since the quote is refused, with nothing taken', async () => {
    await run('add-ons-money-changed', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const addOns = [towels(2)]
      const onCredit = dataOf(await quoteAddOns(bookingId, addOns, { storeCredit: '10.00', giftCard: null }))
      await db.query('UPDATE customers SET store_credit_balance = 4 WHERE id = $1::uuid', [ID.customer])
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns, credits: 0, pay: payingAs(onCredit) }), conflict('store_credit_insufficient_or_invalid', WORDS.storeCreditChanged))
      const onAGiftCard = dataOf(await quoteAddOns(bookingId, addOns, { storeCredit: null, giftCard: 'SEEDCARD' }))
      await db.query("UPDATE gift_cards SET remaining_balance = '2.00' WHERE id = $1::uuid", [ID.giftCard])
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns, credits: 0, pay: payingAs(onAGiftCard) }), conflict('gift_card_insufficient_or_invalid', WORDS.giftCardChanged))
    })
  })

  it('a press that leaves how it is paid out, or sends money that can’t be read, is refused', async () => {
    await run('add-ons-bad-pay', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const send = (pay: unknown) => () => sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, payWith: null }), { code: 'VALIDATION', reason: 'payment_method_required', message: WORDS.choosePayment })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, storeCredit: 'five' }), { code: 'VALIDATION', reason: 'store_credit_amount_invalid', message: WORDS.storeCreditChanged })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, storeCredit: '-5.00' }), { code: 'VALIDATION', reason: 'store_credit_amount_invalid', message: WORDS.storeCreditChanged })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, giftCard: { code: 'SEEDCARD', amount: '1.234' } }), { code: 'VALIDATION', reason: 'gift_card_amount_invalid', message: WORDS.giftCardChanged, field: 'giftCard' })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, confirmed: { amountDue: '5.00', toPay: '' } }), { code: 'CONFLICT', reason: 'amount_changed', message: WORDS.amountChanged })
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, giftCard: { code: 'NOPE', amount: '1.00' }, confirmed: { amountDue: '5.00', toPay: '4.00' } }), {
        code: 'VALIDATION',
        reason: 'not_recognised',
        message: CODE_WORDS.not_recognised,
        field: 'giftCard',
      })
      await db.query('UPDATE customers SET saved_payment_method_id = NULL WHERE id = $1::uuid', [ID.customer])
      await refusedWith(stripe, send({ ...FIVE_ON_A_CARD, payWith: 'saved_card' }), conflict('no_saved_card', WORDS.noSavedCard))
    })
  })
})

describe('adding a guest (WQ195)', () => {
  it('a place in a public session, on a card: the guest, their place, the order, and their waiver link beside the confirmation', async () => {
    await run('guest-card', async (context) => {
      const { stripe } = context
      const bookingId = await booked(context, ID.customer, { booking: paidSeat([sam, alex]), ...onCard })
      expect(dataOf(await quoteGuest(bookingId))).toMatchObject({ bookingId, price: '20.00', pay: { amountDue: '20.00', toPay: '20.00', cardNeeded: true } })
      const payment = paymentOf(await addGuest(bookingId, { guest: { name: ' Bea Guest ', email: ' bea@example.com ', over18: true } }))
      // Held while it is paid for: the place is taken, so nobody else can buy it.
      expect(await placesTaken(ID.session)).toBe(3)
      expect([await outbox(), sends.asked]).toEqual([[], []])
      stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId)).status).toBe('paid')
      expect(await guestsOf(bookingId)).toEqual([
        { name: 'Alex Guest', email: 'alex@example.com', price: '20.00' },
        { name: 'Bea Guest', email: 'bea@example.com', price: '20.00' },
      ])
      const [order] = await changeOrders(bookingId)
      expect(order).toMatchObject({ source: 'online', method: 'card', total: '20.00' })
      // Bea alone is sent a waiver link: Alex's booking was made at the Paddock, and this order didn't add them.
      const [beas] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Bea Guest'", [bookingId])
      expect(await outbox()).toEqual([
        { key: `guest_waiver:${beas?.id}`, kind: 'guest_waiver', recipient: 'bea@example.com', order_id: order?.id },
        { key: `order_confirmation:${order?.id}`, kind: 'order_confirmation', recipient: 'sam@example.com', order_id: order?.id },
      ])
      expect(sends.asked).toEqual([[`guest_waiver:${beas?.id}`, `order_confirmation:${order?.id}`]])
    })
  })

  it('paid partly with store credit: the order says the whole price was paid towards the booking, and how', async () => {
    await run('guest-part-paid', async (context) => {
      const bookingId = await samsSeat(context)
      const payment = paymentOf(await addGuest(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      expect(payment.amount).toBe('15.00')
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      expect(dataOf(await finishPayment(payment.pendingId)).status).toBe('paid')
      const [order] = await changeOrders(bookingId)
      const view = await orderSeen(order?.id)
      // W94b: £20.00 / 6 = £3.33, the store credit's £5 counted.
      expect([view.totals, view.bookings.map((b) => [b.paidTowards, b.seats, b.addons])]).toEqual([{ ...NO_EXTRAS_PAID, subtotal: '20.00', storeCredit: '5.00', totalPaid: '15.00', vatIncluded: '3.33' }, [['20.00', [], []]]])
      const page = await readBooking(bookingId)
      expect([page.paid.money, page.payments.map((paid) => [paid.amount, paid.paidWith, paid.addOnsOnly])]).toEqual(['40.00', [['20.00', ['card'], false], ['20.00', ['store_credit', 'card'], false]]])
      expect(page.paidInAll).toEqual({ amount: '40.00', sessionCredits: 0, addOnCredits: 0 })
    })
  })

  it('a private hire: nothing more while its price covers the group, then what the next size costs more', async () => {
    await run('guest-private', async (context) => {
      await tieredPrivatePrices(db)
      const bookingId = await samsPrivate(context)
      // £150 for three, less the £100 paid: £30 store credit, and £20 on the gift card.
      expect(dataOf(await quoteGuest(bookingId))).toMatchObject({ price: '50.00', pay: { amountDue: '50.00' } })
      expect(dataOf(await addGuest(bookingId, { pay: { storeCredit: '30.00', giftCard: 'SEEDCARD' } })).payment).toBeNull()
      expect([(await changeOrders(bookingId))[0]?.total, await balanceOf(ID.customer), await giftCardLeft()]).toEqual(['50.00', '0.00', '20.00'])
      // Four people cost what three did.
      expect(dataOf(await quoteGuest(bookingId))).toMatchObject({ price: '0.00', pay: { amountDue: '0.00', toPay: '0.00', cardNeeded: false } })
      sends.asked.length = 0
      expect(dataOf(await addGuest(bookingId, { guest: { name: 'Cy Guest', email: 'cy@example.com', over18: true } }))).toEqual({ bookingId, payment: null })
      expect((await guestsOf(bookingId)).map((guest) => guest.name)).toEqual(['Alex Guest', 'Bea Guest', 'Cy Guest'])
      // No order, so no confirmation; the guest is still sent their link, at once.
      expect((await changeOrders(bookingId)).length).toBe(1)
      const [cys] = await db.query<{ id: string }>("SELECT id FROM booking_guests WHERE booking_id = $1::uuid AND guest_name = 'Cy Guest'", [bookingId])
      expect(sends.asked).toEqual([[`guest_waiver:${cys?.id}`]])
    })
  })

  it('a full session, and a booking with all the people it can have, are refused before anyone pays', async () => {
    await run('guest-full', async (context) => {
      const bookingId = await samsSeat(context)
      await db.query('UPDATE sessions SET total_booked = 10 WHERE id = $1::uuid', [ID.session])
      await bothRefuseGuest(context, bookingId, conflict('insufficient_capacity', WORDS.sessionFull))
      // Add-ons need no place.
      expect(dataOf(await quoteAddOns(bookingId, [towels(1)])).pay.amountDue).toBe('5.00')
      await db.query("UPDATE sessions SET total_booked = 1, status = 'blocked' WHERE id = $1::uuid", [ID.session])
      await bothRefuseGuest(context, bookingId, conflict('insufficient_capacity', WORDS.sessionFull))
    })
    await run('guest-limit', async (context) => {
      const bookingId = await samsSeat(context)
      await db.query("INSERT INTO booking_guests (booking_id, guest_type, guest_name, unit_price, pay_by) SELECT $1::uuid, 'additional_guest', 'Guest ' || n, 20, 'paid' FROM generate_series(2, 6) n", [bookingId])
      await bothRefuseGuest(context, bookingId, conflict('guest_limit_reached', WORDS.guestLimit))
    })
  })

  it('a name, an email and the 18 or over tick, each asked for by its own field in the checkout’s words', async () => {
    await run('guest-details', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      const send = (details: Partial<typeof bea>) => () => sendGuest(bookingId, { ...bea, ...details, pay: TWENTY_ON_A_CARD })
      const asked = (reason: string, field: string, message: string) => ({ code: 'VALIDATION', reason, message, field })
      await refusedWith(stripe, send({ name: '  ' }), asked('required', 'name', FIELD_WORDS.required.name))
      await refusedWith(stripe, send({ email: '' }), asked('required', 'email', FIELD_WORDS.required.email))
      await refusedWith(stripe, send({ email: 'bea at example' }), asked('invalid', 'email', FIELD_WORDS.invalid.email))
      await refusedWith(stripe, send({ over18: false }), asked('not_confirmed', 'over18', FIELD_WORDS.not_confirmed))
    })
  })
})

describe('given back afterwards (L-A5): what they paid, once. Online it is all store credit; the desk is never offered more on the card than the card took', () => {
  const signedInAs = (as: string) =>
    as === MO
      ? { customerId: ID.member, authUserId: MO, email: 'mo@example.com', loginEmail: 'mo@example.com' }
      : { customerId: ID.customer, authUserId: SAM, email: 'sam@example.com', loginEmail: 'sam@example.com' }
  const pays = async ({ stripe }: ScenarioContext, answer: Answer<BookingChangeOutput>, as = SAM) => {
    const payment = paymentOf(answer)
    stripe.confirmCardPayment(payment.paymentIntentId)
    expect(dataOf(await finishPayment(payment.pendingId, as)).status).toBe('paid')
  }
  const atTheDesk = async (bookingId: string, kind: 'cancel' | 'cancel_credit' = 'cancel') => {
    const lines = await db.query<{ id: string }>('SELECT id FROM addon_order_lines WHERE booking_id = $1::uuid AND removed_at IS NULL', [bookingId])
    const { refund, addonsRefund, parts } = await quoteCancel(db, kind, bookingId, lines.map((line) => line.id))
    return { refund, addonsRefund, parts }
  }
  /** Quoted and pressed as the page does; pressed again, nothing more is given. */
  const cancelsOnline = async ({ stripe }: ScenarioContext, bookingId: string, as = SAM) => {
    const customer = signedInAs(as)
    const { storeCredit, canCancel } = await quoteCustomerBookingCancel(db, bookingId, customer)
    expect(canCancel).toBe(true)
    const cancel = () => cancelCustomerBooking(db, bookingId, { confirmed: { storeCredit } }, customer, 'w92l-given-back')
    const { answer } = await cancel()
    const balance = await balanceOf(customer.customerId)
    await expect(cancel()).rejects.toMatchObject({ details: { reason: 'already_cancelled' } })
    expect([await balanceOf(customer.customerId), stripe.refundsSent]).toEqual([balance, []])
    return { ...answer, balance }
  }

  it('towels paid for three ways, £11 of the £20 on the card', async () => {
    await run('back-three-ways', async (context) => {
      const bookingId = await samsSeat(context)
      await db.query("UPDATE gift_cards SET remaining_balance = '6.00' WHERE id = $1::uuid", [ID.giftCard])
      await pays(context, await addAddOns(bookingId, [towels(4)], { pay: { storeCredit: '3.00', giftCard: 'seedcard' } }))
      expect(await atTheDesk(bookingId)).toEqual({ refund: 20, addonsRefund: 20, parts: { card: 31, storeCredit: 9 } })
      expect(await cancelsOnline(context, bookingId)).toMatchObject({ storeCreditRefunded: 40, balance: '67.00' })
    })
  })

  it('two towels on credits, and a robe at £8 with £3 of it on store credit: the credits come back too', async () => {
    await run('back-credits', async (context) => {
      const bookingId = await mosSeat(context)
      await db.query("UPDATE customers SET store_credit_balance = '3.00' WHERE id = $1::uuid", [ID.member])
      await pays(context, await addAddOns(bookingId, [towels(2), robes(1)], { as: MO, pay: { storeCredit: '3.00', giftCard: null } }), MO)
      expect(await atTheDesk(bookingId, 'cancel_credit')).toEqual({ refund: 0, addonsRefund: 8, parts: { card: 5, storeCredit: 3 } })
      expect(await cancelsOnline(context, bookingId, MO)).toMatchObject({ storeCreditRefunded: 8, balance: '8.00', creditReturned: 'membership_credit', addonCreditsReturned: 2 })
      expect(await addonCredits()).toEqual({ period: 2, bonus: 0 })
    })
  })

  it('a guest paid for with £5 of store credit and £15 on the card', async () => {
    await run('back-guest', async (context) => {
      const bookingId = await samsSeat(context)
      await pays(context, await addGuest(bookingId, { pay: { storeCredit: '5.00', giftCard: null } }))
      expect(await atTheDesk(bookingId)).toEqual({ refund: 40, addonsRefund: 0, parts: { card: 35, storeCredit: 5 } })
      expect(await cancelsOnline(context, bookingId)).toMatchObject({ storeCreditRefunded: 40, balance: '65.00' })
    })
  })
})

describe('when a change can be made online (L-A3, L-A4)', () => {
  it('until exactly 2 hours before the session: a second later neither is quoted or made', async () => {
    await run('cut-off', async (context) => {
      const bookingId = await samsSeat(context)
      at('2026-11-12T08:00:00Z')
      expect(dataOf(await quoteAddOns(bookingId, [towels(1)])).pay.amountDue).toBe('5.00')
      expect(dataOf(await addAddOns(bookingId, [towels(1)], { pay: { storeCredit: '5.00', giftCard: null } })).payment).toBeNull()
      expect(dataOf(await addGuest(bookingId, { pay: { storeCredit: '20.00', giftCard: null } })).payment).toBeNull()
      at('2026-11-12T08:00:01Z')
      await bothRefuseAddOns(context, bookingId, conflict('too_late', WORDS.addOnsTooLate))
      await bothRefuseGuest(context, bookingId, conflict('too_late', WORDS.guestTooLate))
      // Started: the same words.
      at('2026-11-12T10:30:00Z')
      await bothRefuseAddOns(context, bookingId, conflict('too_late', WORDS.addOnsTooLate))
    })
  })

  it.each([
    ['cancelled', "UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = $1::uuid", 'booking_cancelled', WORDS.addOnsCancelled, WORDS.guestCancelled],
    ['checked in', 'UPDATE bookings SET checked_in_at = now() WHERE id = $1::uuid', 'checked_in', WORDS.checkedIn, WORDS.checkedIn],
    ['still to be paid for', "UPDATE bookings SET status = 'payment_needed', payment_due_by = now() + interval '1 day' WHERE id = $1::uuid", 'payment_needed', WORDS.paymentNeeded, WORDS.paymentNeeded],
    ['held by an unpaid order', "UPDATE bookings SET status = 'pending' WHERE id = $1::uuid", 'booking_pending', WORDS.paymentOpen, WORDS.paymentOpen],
    ['finished', "UPDATE bookings SET status = 'completed' WHERE id = $1::uuid", 'taken_place', WORDS.takenPlace, WORDS.takenPlace],
    ['a no-show', "UPDATE bookings SET status = 'no-show' WHERE id = $1::uuid", 'taken_place', WORDS.takenPlace, WORDS.takenPlace],
  ])('never on a booking that is %s', async (name, change, reason, addOnWords, guestWords) => {
    await run(`refused-${name}`, async (context) => {
      const bookingId = await samsSeat(context)
      await db.query(change, [bookingId])
      await bothRefuseAddOns(context, bookingId, conflict(reason, addOnWords))
      await bothRefuseGuest(context, bookingId, conflict(reason, guestWords))
    })
  })

  it('never while a payment on it is being taken: said so before anything else about the booking (the W92k review’s item 7)', async () => {
    await run('payment-open', async (context) => {
      const bookingId = await samsSeat(context)
      const first = paymentOf(await addAddOns(bookingId, [towels(1)]))
      const waiting = conflict('website_payment_open', WORDS.paymentOpen)
      await bothRefuseAddOns(context, bookingId, waiting)
      await bothRefuseGuest(context, bookingId, waiting)
      // A payment waiting is what they are told, whatever else is also true by then.
      at('2026-11-12T09:00:00Z')
      await bothRefuseAddOns(context, bookingId, waiting)
      context.stripe.declineCardPayment(first.paymentIntentId)
      expect(dataOf(await finishPayment(first.pendingId)).status).toBe('not_paid')
    })
  })

  it('never while a refund on it is being checked', async () => {
    await run('refund-open', async (context) => {
      const bookingId = await samsSeat(context)
      // A Worker refund claim with no finished row: a card refund on this booking still being checked.
      await db.query(
        `INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, request_id, details)
         VALUES (now(), 'staff', NULL, 'booking.refund_claimed', 'booking', $1::text, 'r', '{"worker": true}'::jsonb)`,
        [bookingId]
      )
      await bothRefuseAddOns(context, bookingId, conflict('refund_open', WORDS.refundOpen))
      await bothRefuseGuest(context, bookingId, conflict('refund_open', WORDS.refundOpen))
    })
  })
})

describe('whose booking, and the switch', () => {
  it('someone else’s booking is not found, in the words for one that doesn’t exist', async () => {
    await run('not-theirs', async (context) => {
      const bookingId = await samsSeat(context)
      const missing = { code: 'NOT_FOUND', reason: 'booking_not_found', message: WORDS.bookingNotFound }
      await bothRefuseAddOns(context, bookingId, missing, { as: MO })
      await bothRefuseGuest(context, bookingId, missing, { as: MO })
      await bothRefuseAddOns(context, crypto.randomUUID(), missing)
    })
  })

  it('signed out, or with a customer, a price or a membership in the body: refused before anything is read', async () => {
    await run('body', async ({ stripe, ...context }) => {
      const bookingId = await samsSeat({ stripe, ...context })
      const before = await everything()
      expect((await quoteAddOns(bookingId, [towels(1)], ON_A_CARD, { as: null })).status).toBe(401)
      expect((await sendGuest(bookingId, { ...bea, pay: TWENTY_ON_A_CARD }, { as: null })).status).toBe(401)
      const body = { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }
      for (const extra of [{ customerId: ID.member }, { membershipId: ID.membership }, { amountDue: '0.00' }]) {
        expect((await sendAddOns(bookingId, { ...body, ...extra })).body.error?.code, JSON.stringify(extra)).toBe('VALIDATION')
      }
      expect((await sendAddOns(bookingId, { ...body, addOns: [{ ...towels(1), unitPrice: 0 }] })).body.error?.code).toBe('VALIDATION')
      expect((await sendAddOns(bookingId, { ...body, addOns: [{ addOn: TOWEL, quantity: 0 }] })).body.error?.code).toBe('VALIDATION')
      expect((await sendGuest(bookingId, { ...bea, pay: TWENTY_ON_A_CARD, price: '0.00' })).body.error?.code).toBe('VALIDATION')
      expect(await everything()).toEqual(before)
      expect(stripe.calls.some((call) => call.idempotencyKey?.endsWith(':website-intent'))).toBe(false)
    })
  })

  it('off unless both kinds are on, named, with the press’s key left unused', async () => {
    await run('switched-off', async (context) => {
      const bookingId = await samsSeat(context)
      const key = crypto.randomUUID()
      for (const [kinds, off] of [
        ['booking_changes', ['website_flows']],
        ['website_flows', ['booking_changes']],
        ['', ['website_flows', 'booking_changes']],
      ] as const) {
        for (const answer of [
          await quoteAddOns(bookingId, [towels(1)], ON_A_CARD, { kinds }),
          await sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }, { kinds, key }),
          await quoteGuest(bookingId, ON_A_CARD, { kinds }),
          await sendGuest(bookingId, { ...bea, pay: TWENTY_ON_A_CARD }, { kinds }),
        ]) {
          expect(answer.body.error).toMatchObject({ code: 'ACCOUNT_PATH_OFF', message: BOOKING_PAYMENT_WORDS.switchedOff, details: { reason: 'switched_off', kinds: off } })
        }
      }
      expect(dataOf(await sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }, { key })).payment?.amount).toBe('5.00')
    })
  })

  it('the same press sent again is the same change, and the same payment', async () => {
    await run('same-key', async (context) => {
      const bookingId = await samsSeat(context)
      const key = crypto.randomUUID()
      const first = await addAddOns(bookingId, [towels(1)], { key })
      const again = await sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }, { key })
      expect([again.replayed, dataOf(again)]).toEqual([true, dataOf(first)])
      expect((await linesOf(bookingId)).length).toBe(1)
    })
  })
})

describe('limits (the W92k review’s item 2) and secrets (its item 5)', () => {
  it('each press is counted under its own name; a quote isn’t; past it a press is refused with its key unused', async () => {
    await run('press-limits', async (context) => {
      const bookingId = await samsSeat(context)
      limits.on = true
      await quoteAddOns(bookingId, [towels(1)])
      await quoteGuest(bookingId)
      expect(limits.asked).toEqual([])
      limits.refuse = (key) => key.startsWith('booking_add_ons:')
      const key = crypto.randomUUID()
      const body = { addOns: [towels(1)], credits: 0, pay: FIVE_ON_A_CARD }
      await refusedWith(context.stripe, () => sendAddOns(bookingId, body, { key }), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: WORDS.tooManyTries })
      expect(dataOf(await sendGuest(bookingId, { ...bea, pay: { ...TWENTY_ON_A_CARD, storeCredit: '20.00', payWith: null, confirmed: { amountDue: '20.00', toPay: '0.00' } } })).payment).toBeNull()
      expect(limits.asked).toEqual(['booking_add_ons:unknown', 'booking_guest:unknown'])
      limits.refuse = null
      expect(dataOf(await sendAddOns(bookingId, body, { key })).payment?.amount).toBe('5.00')
    })
  })

  it('a wrong gift card code counts once, in a quote or a press; a right one never; past it every code is too many tries', async () => {
    await run('code-limits', async (context) => {
      const { stripe } = context
      const bookingId = await samsSeat(context)
      limits.on = true
      const withCode = async (code: string) => dataOf(await quoteAddOns(bookingId, [towels(1)], { storeCredit: null, giftCard: code })).pay.giftCard
      expect((await withCode('SEEDCARD'))?.problem).toBeNull()
      expect(limits.asked).toEqual([])
      expect((await withCode('NOPE'))?.problem?.reason).toBe('not_recognised')
      expect(dataOf(await quoteGuest(bookingId, { storeCredit: null, giftCard: 'NOPE' })).pay.giftCard?.problem?.reason).toBe('not_recognised')
      expect(limits.asked).toEqual(['codes:unknown', 'codes:unknown'])
      limits.refuse = (key) => key.startsWith('codes:')
      expect((await withCode('NOPE'))?.problem).toEqual({ reason: 'too_many_tries', message: CODE_WORDS.too_many_tries })
      const pressed = { ...FIVE_ON_A_CARD, giftCard: { code: 'NOPE', amount: '1.00' }, confirmed: { amountDue: '5.00', toPay: '4.00' } }
      await refusedWith(stripe, () => sendAddOns(bookingId, { addOns: [towels(1)], credits: 0, pay: pressed }), { code: 'RATE_LIMITED', reason: 'too_many_tries', message: CODE_WORDS.too_many_tries, field: 'giftCard' })
      expect(limits.asked.filter((key) => key === 'codes:unknown').length).toBe(4)
    })
  })

  it('a press’s stored payment secret is taken out after 15 minutes', async () => {
    const { pruneClientSecrets } = await import('@/server/http/idempotency')
    await run('secrets', async (context) => {
      const bookingId = await samsSeat(context)
      const stored = async () => db.query<{ endpoint: string; secret: string | null }>("SELECT endpoint, response #>> '{data,payment,clientSecret}' AS secret FROM api_idempotency WHERE endpoint LIKE '%/customer/bookings/%' ORDER BY created_at")
      const addOns = paymentOf(await addAddOns(bookingId, [towels(1)]))
      context.stripe.declineCardPayment(addOns.paymentIntentId)
      await finishPayment(addOns.pendingId)
      await addGuest(bookingId)
      expect((await stored()).map((row) => [row.endpoint.split('/').at(-1), row.secret !== null])).toEqual([
        ['addons', true],
        ['guests', true],
      ])
      vi.setSystemTime(Date.now() + 14 * 60_000)
      expect(await pruneClientSecrets(db)).toBe(0)
      vi.setSystemTime(Date.now() + 2 * 60_000)
      expect(await pruneClientSecrets(db)).toBe(2)
      expect((await stored()).map((row) => row.secret)).toEqual([null, null])
    })
  })
})

describe('the booking’s page while a payment is waiting (the W92k review’s item 4)', () => {
  it('says so and offers nothing until it settles, then offers everything again', async () => {
    await run('page-waiting', async (context) => {
      const bookingId = await samsSeat(context)
      const everythingOffered = { pay: false, move: true, cancel: true, addOns: true, addGuest: true }
      const nothingOffered = { pay: false, move: false, cancel: false, addOns: false, addGuest: false }
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: false, offers: everythingOffered })
      const first = paymentOf(await addAddOns(bookingId, [towels(1)]))
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: true, offers: nothingOffered, cancelClosed: null })
      context.stripe.declineCardPayment(first.paymentIntentId)
      await finishPayment(first.pendingId)
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: false, offers: everythingOffered })
      const second = paymentOf(await addGuest(bookingId))
      expect(await readBooking(bookingId)).toMatchObject({ paymentOpen: true, offers: nothingOffered })
      context.stripe.confirmCardPayment(second.paymentIntentId)
      await finishPayment(second.pendingId)
      const page = await readBooking(bookingId)
      expect(page).toMatchObject({ paymentOpen: false, offers: everythingOffered, people: 2 })
      expect(page.payments.map((payment) => payment.amount)).toEqual(['20.00', '20.00'])
    })
  })

  // W92lmn2 (the W92lmn review's S2): a guest shows on the booking from the press, before their place is paid for. Their
  // waiver email invites them to a session they may never be on (a refused card takes the place away again), and a place
  // put back and added again had no limit on it: so none is sent until the payment is done.
  const beasPlace = async (bookingId: string) => {
    const place = (await readBooking(bookingId)).places.find((one) => !one.holder)
    if (!place) throw new Error('Bea has no place on the booking.')
    return place
  }
  const resend = (guestId: string) =>
    post<{ status: string }>(waiverEmailRoute, `/api/v1/customer/bookings/guests/${guestId}/waiver-email`, { guestId }, {}, { key: crypto.randomUUID(), kinds: `${CHANGES_ON},customer_details` })

  it('W92lmn2: Resend waiver email isn’t offered for a guest until their place is paid for', async () => {
    await run('page-waiting-waiver', async (context) => {
      const bookingId = await samsSeat(context)
      const payment = paymentOf(await addGuest(bookingId))
      expect(await beasPlace(bookingId)).toMatchObject({ name: 'Bea Guest', email: 'bea@example.com', waiverSigned: false, resendWaiver: false })
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      await finishPayment(payment.pendingId)
      expect(await beasPlace(bookingId)).toMatchObject({ name: 'Bea Guest', waiverSigned: false, resendWaiver: true })
      // Any other change's payment holds it back too, for a guest paid for long ago: nothing on the page can be pressed.
      const addOns = paymentOf(await addAddOns(bookingId, [towels(1)]))
      expect((await beasPlace(bookingId)).resendWaiver).toBe(false)
      context.stripe.declineCardPayment(addOns.paymentIntentId)
      await finishPayment(addOns.pendingId)
      expect((await beasPlace(bookingId)).resendWaiver).toBe(true)
    })
  })

  it('W92lmn2: and pressed from a page left open it is refused, with nothing queued or sent; once the guest is paid for, it goes', async () => {
    await run('press-waiting-waiver', async (context) => {
      const bookingId = await samsSeat(context)
      const payment = paymentOf(await addGuest(bookingId))
      const { guestId } = await beasPlace(bookingId)
      const asked = sends.asked.length
      await refusedWith(context.stripe, () => resend(guestId), conflict('payment_open', 'A payment for this booking is still being confirmed. Please check again in 15 minutes.'))
      expect(sends.asked).toHaveLength(asked)
      expect(await db.query("SELECT id FROM audit_log WHERE action = 'booking.guest_waiver_emailed'")).toEqual([])
      context.stripe.confirmCardPayment(payment.paymentIntentId)
      await finishPayment(payment.pendingId)
      // Paid for, she is sent the booking's own invite at once (the finish queues it), so the next may go ten minutes on.
      vi.setSystemTime(Date.now() + 10 * 60_000)
      expect(dataOf(await resend(guestId))).toEqual({ status: 'sent' })
      expect(await db.query("SELECT recipient FROM email_outbox WHERE kind = 'guest_waiver'")).toEqual([{ recipient: 'bea@example.com' }, { recipient: 'bea@example.com' }])
    })
  })
})
