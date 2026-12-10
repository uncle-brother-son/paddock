import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as createRoute } from '@/app/api/v1/customer/sign-in/create/route'
import { DbUnavailableError, type Db, type SqlParam, type Tx } from '@/server/db'
import { fillCardExpiries } from '@/server/rules/customers/card-expiry-fill'
import { accountClosedKey } from '@/server/rules/email/close-emails'
import { openSteps } from '@/server/rules/memberships/left'
import { reconcile } from '@/server/rules/orders/reconcile'
import { BOOKING_CLAIMS } from '@/server/rules/refunds/pipeline'
import {
  asOwner,
  call,
  CANDLE,
  cash,
  closeAs,
  closeScene,
  composed,
  desk,
  emailsGone,
  everyRow,
  inMinimumTerm,
  later,
  loginIsThere,
  MO,
  MO_STRIPE,
  PLACE,
  SAM,
  SEAT,
  sessionOver,
  SOAP_ORDER,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { insert } from '@/server/rules/testing/database'
import { ID, mo, MO_SUBSCRIPTION } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { ACCOUNT_ANONYMISED_ACTION, finishClosedAccounts, removeClosedLogin, type ClosedAccountsResult } from './closed-accounts'

// Brief W92o (L-A8, Q-A7; WQ242; migration 047): what the 5-minute schedule does for an account its customer has closed
// (closed-accounts.ts), on the replay's live schema with the fake Stripe:
//  - the sign-in, when the press couldn't remove it;
//  - the name and email, once the last membership payment has been taken (at once with none): everything that still says
//    who they were, here and at Stripe, with bookings, orders, payments and signed waivers kept, and no row deleted;
//  - each thing it waits for, and that a thing which comes up while Stripe is being asked is seen under the lock;
//  - Stripe refusing, or not answering; one account's fault never another's; what a run may take.
// Its place in the schedule is scheduled.test.ts's. Who Mo and Sam are, and the clock: testing/close-account.ts.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '' }),
  defaultSignInVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '', email: token.split('|')[1] ?? '' }),
}))
// The close's own emails stay owed: each test says when they have gone.
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
beforeEach(() => void (holder.db = db))
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

/** One run of the schedule's step, five minutes after whatever came before. */
async function run(stripe: FakeStripe, options: Partial<Parameters<typeof finishClosedAccounts>[2]> = {}, on: Db = db): Promise<ClosedAccountsResult> {
  later(5 * 60)
  return finishClosedAccounts(on, stripe, { requestId: 'w92o-schedule', ...options })
}
const DONE_NOTHING: ClosedAccountsResult = { logins: [], anonymised: [], waiting: [], failed: [] }
const waitsFor = (why: string): ClosedAccountsResult => ({ ...DONE_NOTHING, waiting: [{ customerId: ID.member, why }] })
const ANONYMISED: ClosedAccountsResult = { ...DONE_NOTHING, anonymised: [ID.member] }

const recordOf = async (customerId: string = ID.member): Promise<Record<string, unknown> | undefined> => {
  const [row] = await db.query<{ record: Record<string, unknown> }>("SELECT to_jsonb(c) - 'updated_at' - 'created_at' AS record FROM customers c WHERE id = $1::uuid", [customerId])
  return row?.record
}
const rows = <Row extends object = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []) => db.query<Row>(sql, params)
const anonymisedRows = () => rows<{ details: Record<string, unknown>; actor_type: string; entity_id: string }>('SELECT actor_type, entity_id, details FROM audit_log WHERE action = $1', [ACCOUNT_ANONYMISED_ACTION])
const stripeCalls = (stripe: FakeStripe, method: string) => stripe.calls.filter((one) => one.method === method)
const reconcileNow = (stripe: FakeStripe) => reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000 })

const GAIL = { name: 'Gail Guest', email: 'gail@example.com', dateOfBirth: '1991-02-03' }
const OLD_ADDRESS = 'mo.old@example.com'
const ADDRESS = { name: 'Mo Member', line1: '1 Mill Lane', line2: 'Top floor', city: 'Hebden Bridge', postcode: 'HX7 1AA', country: 'United Kingdom' }
/** Anything that says who Mo is: their names, addresses, phone and date of birth. */
const SAYS_WHO = /mo@example\.com|mo\.old@example\.com|\bMo\b|\bMember\b|07700 900123|Mill Lane|Top floor|Hebden Bridge|HX7|1985-05-05/

/** An email sent long ago, as its row is kept. */
const sentEmail = (kind: string, subject: string, recipient: string, more: Record<string, unknown> = {}) =>
  insert(db, 'email_outbox', { key: `${kind}:${subject}`, kind, subject_id: subject, recipient, sent_at: '2026-10-01T09:00:00Z', created_at: '2026-10-01T09:00:00Z', ...more })

/** A customer of some years: everything the club can hold about Mo, all of it sorted out, so the account can be closed. */
async function aLongHistory(context: ScenarioContext): Promise<{ bookingId: string; eventBookingId: string; posted: string; online: string; toThemself: string; toGail: string }> {
  const { stripe } = context
  await db.query("UPDATE customers SET phone = '07700 900123', address_line1 = '1 Mill Lane', address_line2 = 'Top floor', city = 'Hebden Bridge', postcode = 'HX7 1AA', waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-01-10T09:00:00Z' WHERE id = $1", [ID.member])
  await stripe.customers.update(MO_STRIPE, { name: 'Mo Member', email: 'mo@example.com', phone: '07700 900123', address: { line1: '1 Mill Lane', postal_code: 'HX7 1AA' }, metadata: { supabase_customer_id: ID.member } })
  stripe.addCard('pm_member', { last4: '4444', brand: 'visa', exp_month: 4, exp_year: 2028 }, MO_STRIPE)
  stripe.addCard('pm_replaced', { last4: '1111', brand: 'visa', exp_month: 1, exp_year: 2026 }, MO_STRIPE)
  stripe.addCard('pm_sam', { last4: '4242', brand: 'visa', exp_month: 4, exp_year: 2028 }, 'cus_seed')

  // A session and an event with a guest, both over; what they asked for with the booking.
  const booked = await desk(context, { booking: { sessionId: ID.session, guests: [mo, GAIL], redemptionSource: 'paid', guestsOver18Confirmed: true }, payment: cash(40) })
  await sessionOver(db, booked.bookingId)
  const bookingId = booked.bookingId ?? ''
  await db.query("UPDATE bookings SET special_requests = 'Please ring Mo on 07700 900123 when the bench is free' WHERE id = $1", [bookingId])
  await db.query("UPDATE booking_guests SET waiver_accepted = true, waiver_version = 'v3', waiver_accepted_at = '2026-11-01T09:00:00Z', waiver_method = 'email_link' WHERE booking_id = $1", [bookingId])
  await desk(context, { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...mo, isAccountHolder: true }, GAIL] }, payment: cash(60) })
  await db.query("UPDATE events SET active = false, starts_at = '2026-11-09 19:00:00+00', ends_at = '2026-11-09 21:00:00+00', refund_cutoff_at = NULL WHERE id = $1", [ID.event])
  const [event] = await rows<{ id: string }>('SELECT id::text AS id FROM event_bookings WHERE customer_id = $1', [ID.member])
  const eventBookingId = event?.id ?? ''

  // An order posted to them, and one collected that was paid for on the website, which keeps what the checkout asked them
  // to fill their record in with; a gift card to themself and one to Gail.
  const posted = (await desk(context, { products: [CANDLE], shippingAddress: ADDRESS, postageMethod: 'standard', payment: cash(24.95) })).orderId
  const online = (await desk(context, SOAP_ORDER)).orderId
  await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id IN ($1, $2)", [posted, online])
  await db.query('UPDATE orders SET reader_payment = $1::jsonb WHERE id = $2', [{ card: { brand: 'visa', last4: '4444' }, save_if_none: { phone: '07700 900123', date_of_birth: '1985-05-05', address: true } }, online])
  const giftCard = (code: string, to: { name: string; email: string }, message: string) =>
    insert(db, 'gift_cards', { code, type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2027-11-10', purchaser_id: ID.member, recipient_name: to.name, recipient_email: to.email, gift_message: message })
  const toThemself = await giftCard('W92OSELF', { name: 'Mo Member', email: 'Mo@example.com' }, 'For me, from Mo')
  const toGail = await giftCard('W92OGAIL', GAIL, 'Happy birthday')

  // The emails they were sent, one to the address they had before; and Gail's.
  const [gail] = await rows<{ id: string }>("SELECT id::text AS id FROM booking_guests WHERE booking_id = $1 AND guest_type <> 'account_holder'", [bookingId])
  await sentEmail('order_confirmation', posted, OLD_ADDRESS, { order_id: posted })
  await sentEmail('booking_confirmed', bookingId, OLD_ADDRESS, { attempts: 2, last_error: `Resend refused ${OLD_ADDRESS}` })
  await sentEmail('membership_welcome', ID.membership, OLD_ADDRESS)
  await sentEmail('email_changed_notice', ID.member, OLD_ADDRESS, { details: { emailChange: { to: 'mo@example.com' } } })
  await sentEmail('gift_card', toThemself, 'mo@example.com', { order_id: posted })
  await sentEmail('gift_card', toGail, GAIL.email, { order_id: posted })
  await sentEmail('guest_waiver', gail?.id ?? '', GAIL.email, { order_id: posted, details: { row: 'guest' } })
  // Sam's own.
  await sentEmail('membership_welcome', ID.ownedPass, 'sam@example.com')

  // The change of address is the only trail a stolen sign-in would leave: its row is kept as it is.
  await insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: 'customer.email_changed', entity_type: 'customer', entity_id: ID.member, details: { from: OLD_ADDRESS, to: 'mo@example.com', changeId: 'w92o-change' } })
  await insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: 'customer.stripe_email_updated', entity_type: 'customer', entity_id: ID.member, details: { changeId: 'w92o-change', outcome: 'updated' } })
  // What one of their presses was answered, and one of Sam's.
  for (const [customer, name] of [[ID.member, 'Mo Member'], [ID.customer, 'Sam Test']] as const) {
    await db.query("INSERT INTO api_idempotency (key, actor_type, actor_id, endpoint, request_hash, status, response, http_status) VALUES ('w92o-details-saved', 'customer', $1, 'POST /api/v1/customer/details', 'x', 'done', $2::jsonb, 200)", [customer, { data: { name } }])
  }
  return { bookingId, eventBookingId, posted, online, toThemself, toGail }
}

describe('the name and the rest taken off a closed account, once nothing is left to wait for', () => {
  it('nothing that says who they were is left, here or at Stripe; what happened is all kept', () =>
    scene(async (context) => {
      const { stripe } = context
      const { bookingId, eventBookingId, posted, online, toThemself, toGail } = await aLongHistory(context)
      expect((await closeAs(db)).status).toBe(200)
      // The closing email is still owed, and it has their name in it.
      expect(await run(stripe)).toEqual(waitsFor('email_owed'))
      expect(await composed(db, accountClosedKey(ID.member))).toMatchObject({ kind: 'email', email: { to: 'mo@example.com' } })
      await emailsGone(db)
      const before = await everyRow(db)
      const closed = await recordOf()
      expect(await run(stripe)).toEqual(ANONYMISED)

      // The record: "Closed account", with no address at all.
      expect(await recordOf()).toEqual({ ...closed, first_name: 'Closed', last_name: 'account', closed_email: null, anonymised_at: expect.any(String) })
      expect(await recordOf()).toMatchObject({ email: `closed-${ID.member}@closed.invalid`, phone: null, date_of_birth: null, address_line1: null, saved_payment_method_id: null, waiver_accepted: true, waiver_version: 'v3' })

      // Nothing else that says who they were, in any table, but the one audit row of their change of address.
      const after = await everyRow(db)
      const says = Object.entries(after).flatMap(([table, all]) => all.filter((row) => SAYS_WHO.test(row)).map((row) => `${table}: ${(JSON.parse(row) as { action?: string }).action ?? row}`))
      expect(says).toEqual(['audit_log: customer.email_changed'])
      expect(await rows('SELECT actor_id, response FROM api_idempotency WHERE key = $1 ORDER BY actor_id', ['w92o-details-saved'])).toEqual([
        { actor_id: ID.customer, response: { data: { name: 'Sam Test' } } },
        { actor_id: ID.member, response: {} },
      ])

      // Kept: every row there was.
      for (const table of Object.keys(after)) expect((after[table] ?? []).length, table).toBe((before[table] ?? []).length + (table === 'audit_log' ? 1 : 0))
      // Other people stay as they were: the guest at both, who was also sent a gift card.
      const gails = (all: Record<string, string[]>) => ['booking_guests', 'event_attendees', 'gift_cards', 'email_outbox'].map((table) => (all[table] ?? []).filter((row) => row.includes(GAIL.email)))
      expect(gails(after)).toEqual(gails(before))
      expect(gails(after).map((found) => found.length)).toEqual([1, 1, 1, 2])
      // Their own places, with the waiver signed for each; the order, as posted.
      expect(await rows("SELECT guest_name, guest_email, date_of_birth::text AS born, waiver_accepted, waiver_version, waiver_accepted_at IS NOT NULL AS dated FROM booking_guests WHERE booking_id = $1 AND guest_type = 'account_holder'", [bookingId])).toEqual([
        { guest_name: 'Closed account', guest_email: null, born: null, waiver_accepted: true, waiver_version: 'v3', dated: true },
      ])
      expect(await rows("SELECT name, email, date_of_birth::text AS born FROM event_attendees WHERE event_booking_id = $1 AND attendee_type = 'account_holder'", [eventBookingId])).toEqual([{ name: 'Closed account', email: null, born: null }])
      expect(await rows('SELECT special_requests, price_paid::text AS paid FROM bookings WHERE id = $1', [bookingId])).toEqual([{ special_requests: null, paid: '40.00' }])
      expect(await rows('SELECT shipping_address, order_total::text AS total, customer_id::text AS customer FROM orders WHERE id = $1', [posted])).toEqual([
        { shipping_address: { name: 'Closed account', line1: 'Removed', city: 'Removed', postcode: 'Removed', country: 'United Kingdom' }, total: '24.95', customer: ID.member },
      ])
      expect(await rows('SELECT reader_payment FROM orders WHERE id = $1', [online])).toEqual([{ reader_payment: { card: { brand: 'visa', last4: '4444' }, save_if_none: { address: true } } }])
      expect(await rows('SELECT id::text AS id, recipient_name, recipient_email, gift_message, remaining_balance::text AS left FROM gift_cards WHERE id IN ($1::uuid, $2::uuid) ORDER BY recipient_name NULLS FIRST', [toThemself, toGail])).toEqual([
        { id: toThemself, recipient_name: null, recipient_email: null, gift_message: null, left: '25.00' },
        { id: toGail, recipient_name: 'Gail Guest', recipient_email: 'gail@example.com', gift_message: 'Happy birthday', left: '25.00' },
      ])
      // The emails: that they were sent, and when, without their address. Gail's and Sam's as they were.
      expect((await rows<{ kind: string; recipient: string | null }>('SELECT kind, recipient FROM email_outbox WHERE recipient IS NOT NULL ORDER BY recipient, kind')).map((one) => [one.kind, one.recipient])).toEqual([
        ['gift_card', 'gail@example.com'],
        ['guest_waiver', 'gail@example.com'],
        ['membership_welcome', 'sam@example.com'],
      ])

      // At Stripe: both cards taken off, the name, email, phone and address blank; the customer and their membership still there.
      expect([stripe.cardsOf(MO_STRIPE), stripe.cardsOf('cus_seed')]).toEqual([[], ['pm_sam']])
      expect(stripe.customerState(MO_STRIPE)).toMatchObject({ name: '', email: '', phone: '', address: '', shipping: '', metadata: { supabase_customer_id: ID.member } })
      expect(stripe.subscription(MO_SUBSCRIPTION)?.status).toBe('active')
      expect(stripe.calls.map((one) => one.method).filter((method) => /\.del$|subscriptions\.cancel|refunds/.test(method))).toEqual([])

      expect(await anonymisedRows()).toEqual([{ actor_type: 'system', entity_id: ID.member, details: { how: 'account_closed', stripe: { cards: 2, refused: [] } } }])
      // Done once: nothing is left for the next run.
      const calls = stripe.calls.length
      expect(await run(stripe)).toEqual(DONE_NOTHING)
      expect(stripe.calls).toHaveLength(calls)
    }))

  it('an open account is never touched, whatever is in it', () =>
    scene(async (context) => {
      await aLongHistory(context)
      const before = await everyRow(db)
      const calls = context.stripe.calls.length
      expect(await run(context.stripe)).toEqual(DONE_NOTHING)
      expect(await everyRow(db)).toEqual(before)
      expect(context.stripe.calls).toHaveLength(calls)
    }))

  it('only the closed one’s rows move: Sam’s are as they were', () =>
    scene(async (context) => {
      await aLongHistory(context)
      await closeAs(db)
      await emailsGone(db)
      const sams = async () => Object.fromEntries(Object.entries(await everyRow(db)).map(([table, all]) => [table, all.filter((row) => row.includes(ID.customer) || row.includes('sam@example.com'))]))
      const before = await sams()
      expect(before.customers).toHaveLength(1)
      expect(await run(context.stripe)).toEqual(ANONYMISED)
      expect(await sams()).toEqual(before)
    }))

  it('an email sent since to the same address (they opened a new account with it) keeps it', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      later(60)
      const now = new Date(Date.now()).toISOString()
      await sentEmail('membership_welcome', crypto.randomUUID(), 'mo@example.com', { created_at: now, sent_at: now })
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect(await rows('SELECT kind, recipient FROM email_outbox WHERE recipient IS NOT NULL')).toEqual([{ kind: 'membership_welcome', recipient: 'mo@example.com' }])
    }))

  it('a customer Stripe never had: nothing to ask it', () =>
    scene(
      async ({ stripe }) => {
        await closeAs(db)
        await emailsGone(db)
        expect(await run(stripe)).toEqual(ANONYMISED)
        expect(stripe.calls).toEqual([])
        expect((await anonymisedRows())[0]?.details).toEqual({ how: 'account_closed', stripe: null })
      },
      async (seedDb) => {
        await seedDb.query('UPDATE customers SET stripe_customer_id = NULL WHERE id = $1', [ID.member])
        await seedDb.query('UPDATE customer_memberships SET stripe_subscription_id = NULL WHERE id = $1', [ID.membership])
      }
    ))

  it('more cards than one page of Stripe’s list', () =>
    scene(async ({ stripe }) => {
      for (let card = 0; card < 101; card += 1) stripe.addCard(`pm_${card}`, { last4: '4242', brand: 'visa' }, MO_STRIPE)
      await closeAs(db)
      await emailsGone(db)
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect(stripe.cardsOf(MO_STRIPE)).toEqual([])
      expect((await anonymisedRows())[0]?.details).toMatchObject({ stripe: { cards: 101 } })
      expect(stripeCalls(stripe, 'paymentMethods.list')).toHaveLength(2)
    }))

  it('once it is done, nothing is ever sent to the made-up address: staff putting an end to a membership again owes an email with nobody to go to', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      await run(stripe)
      await insert(db, 'email_outbox', { key: 'w92o-later', kind: 'membership_cancel_undone', subject_id: ID.membership, recipient: `closed-${ID.member}@closed.invalid` })
      await db.query('UPDATE customer_memberships SET cancel_effective_date = NULL WHERE id = $1', [ID.membership])
      expect(await composed(db, 'w92o-later')).toEqual({ kind: 'skip', reason: 'account_closed' })
    }))
})

describe('what a closed account’s name waits for', () => {
  it('the last membership payment: kept with the saved card until it has been taken, then gone', () =>
    scene(async ({ stripe }) => {
      stripe.addCard('pm_member', { last4: '4444', brand: 'visa' }, MO_STRIPE)
      await closeAs(db)
      await emailsGone(db)
      expect(await run(stripe)).toEqual(waitsFor('payment_to_come'))
      expect(await recordOf()).toMatchObject({ first_name: 'Mo', closed_email: 'mo@example.com', saved_payment_method_id: 'pm_member' })
      expect(stripe.cardsOf(MO_STRIPE)).toEqual(['pm_member'])
      // The payment on 20 November taken (the webhook moves the next one past the last day): nothing is left to take.
      await db.query("UPDATE customer_memberships SET next_renewal_date = '2026-12-20' WHERE id = $1", [ID.membership])
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect(await recordOf()).toMatchObject({ first_name: 'Closed', closed_email: null, saved_payment_method_id: null, saved_card_last4: null })
      expect(stripe.cardsOf(MO_STRIPE)).toEqual([])
      // The membership runs on to its last day.
      expect(stripe.subscription(MO_SUBSCRIPTION)?.status).toBe('active')
      expect(await rows('SELECT subscription_status, cancel_effective_date::text AS ends FROM customer_memberships WHERE id = $1', [ID.membership])).toEqual([{ subscription_status: 'active', ends: '2026-12-19' }])
    }, inMinimumTerm))

  it('that payment failing: a person has to be able to find them', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      await db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [ID.membership])
      expect(await run(stripe)).toEqual(waitsFor('memberships_to_pay'))
      // Settled, or ended by staff: then it goes.
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1", [ID.membership])
      expect(await run(stripe)).toEqual(ANONYMISED)
    }, inMinimumTerm))

  it.each<[what: string, why: string, comesUp: (context: ScenarioContext) => Promise<unknown>]>([
    ['a membership staff kept going', 'membership_running', () => db.query('UPDATE customer_memberships SET cancel_effective_date = NULL WHERE id = $1', [ID.membership])],
    ['a booking made for them at the desk since', 'bookings', (context) => desk(context, SEAT)],
    ['an event booking made for them since', 'events', (context) => desk(context, PLACE)],
    ['an order of theirs to hand over', 'orders', (context) => desk(context, SOAP_ORDER)],
    ['money the club owes them', 'owed_to_you', async (context) => db.query("UPDATE bookings SET status = 'cancelled', cancelled_at = now(), refund_owed_amount = 20 WHERE id = $1", [(await desk(context, SEAT)).bookingId ?? null])],
    [
      'a refund still being sent to them',
      'refund_open',
      async (context) => {
        const { bookingId } = await desk(context, SEAT)
        await sessionOver(db, bookingId)
        await insert(db, 'audit_log', { actor_type: 'staff', actor_id: ID.staff, action: BOOKING_CLAIMS.claimed, entity_type: BOOKING_CLAIMS.entityType, entity_id: bookingId, details: { worker: true } })
      },
    ],
    ['store credit given to them', 'store_credit', () => db.query('UPDATE customers SET store_credit_balance = 5 WHERE id = $1', [ID.member])],
  ])('%s', (_what, why, comesUp) =>
    scene(async (context) => {
      await closeAs(db)
      await emailsGone(db)
      await comesUp(context)
      const before = await everyRow(db)
      const calls = context.stripe.calls.length
      expect(await run(context.stripe)).toEqual(waitsFor(why))
      expect(await everyRow(db)).toEqual(before)
      expect(context.stripe.calls).toHaveLength(calls)
    })
  )

  it('the membership’s end still to reach Stripe, until it has', () =>
    scene(async ({ stripe }) => {
      const noAnswer = { kind: 'error' as const, error: fakeStripeErrors.server() }
      stripe.failNext('subscriptions.update', noAnswer)
      await closeAs(db)
      await emailsGone(db)
      // Its own press may still be sending it.
      expect(await run(stripe)).toEqual(waitsFor('membership'))
      // Reconcile sends it again, with no answer either; then Stripe takes it.
      later(11 * 60)
      stripe.failNext('subscriptions.update', noAnswer)
      await reconcileNow(stripe)
      expect(await openSteps(db)).toHaveLength(1)
      expect(await run(stripe)).toEqual(waitsFor('step_open'))
      await reconcileNow(stripe)
      expect(await openSteps(db)).toEqual([])
      expect(await run(stripe)).toEqual(ANONYMISED)
    }))

  it('an end Stripe refused for good: a person sorts it out first', () =>
    scene(async ({ stripe }) => {
      const refuses = () => stripe.failNext('subscriptions.update', { kind: 'error', error: fakeStripeErrors.invalid('subscription_update_refused', 'This subscription cannot be updated right now.') })
      refuses()
      await closeAs(db)
      await emailsGone(db)
      later(16 * 60)
      refuses()
      await reconcileNow(stripe)
      expect((await openSteps(db)).map((step) => [step.customerId, step.refused])).toEqual([[ID.member, true]])
      for (let each = 0; each < 3; each += 1) {
        expect(await run(stripe)).toEqual(waitsFor('step_open'))
        later(16 * 60)
      }
    }))

  it('something that comes up while Stripe is being asked: seen under the lock, and the name kept', () =>
    scene(async (context) => {
      const { stripe } = context
      await closeAs(db)
      await emailsGone(db)
      const update = stripe.customers.update
      stripe.customers.update = async (...args) => {
        stripe.customers.update = update
        const answer = await update(...args)
        await desk(context, SOAP_ORDER)
        return answer
      }
      expect(await run(stripe)).toEqual(waitsFor('orders'))
      expect(await recordOf()).toMatchObject({ first_name: 'Mo', closed_email: 'mo@example.com', anonymised_at: null })
      // Handed over: the next run asks Stripe again, and takes off what the sale added.
      await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled'")
      await db.query("UPDATE customers SET phone = '07700 900123' WHERE id = $1", [ID.member])
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect(await recordOf()).toMatchObject({ first_name: 'Closed', phone: null })
    }))
})

describe('when Stripe says no, or nothing', () => {
  it('a card it says is taken off but goes on listing is asked about once, so the run ends', () =>
    scene(async ({ stripe }) => {
      for (let card = 0; card < 101; card += 1) stripe.addCard(`pm_${card}`, { last4: '4242', brand: 'visa' }, MO_STRIPE)
      await closeAs(db)
      await emailsGone(db)
      const asked: string[] = []
      stripe.paymentMethods.detach = async (id) => {
        asked.push(id)
        // A run that never ended would never let this test fail.
        if (asked.length > 150) throw new Error('asked about again and again')
        return stripe.paymentMethods.retrieve(id)
      }
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect([asked.length, new Set(asked).size]).toEqual([101, 101])
    }))

  it('one card it won’t take off (staff took it off by hand meanwhile, say) never keeps the others', () =>
    scene(async ({ stripe }) => {
      for (const card of ['pm_first', 'pm_second', 'pm_third']) stripe.addCard(card, { last4: '4242', brand: 'visa' }, MO_STRIPE)
      await closeAs(db)
      await emailsGone(db)
      const refusal = 'The payment method you provided is not attached to a customer so detachment is impossible.'
      stripe.failNext('paymentMethods.detach', { kind: 'error', error: fakeStripeErrors.invalid('payment_method_unexpected_state', refusal) })
      expect(await run(stripe)).toEqual(ANONYMISED)
      // The newest is asked about first.
      expect(stripe.cardsOf(MO_STRIPE)).toEqual(['pm_third'])
      expect((await anonymisedRows())[0]?.details).toEqual({ how: 'account_closed', stripe: { cards: 2, refused: [refusal] } })
    }))

  it.each([
    ['a refusal for good', { kind: 'error' as const, error: fakeStripeErrors.invalid('resource_missing', "No such customer: 'cus_member'") }, true],
    ['no clear answer', { kind: 'error' as const, error: fakeStripeErrors.server() }, false],
  ])('%s', (_what, fault, goesOn) =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      stripe.failNext('paymentMethods.list', fault)
      if (goesOn) stripe.failNext('customers.update', fault)
      const answer = await run(stripe)
      if (goesOn) {
        // Kept on the audit row, and the rest is done: Stripe will never say otherwise.
        expect(answer).toEqual(ANONYMISED)
        expect((await anonymisedRows())[0]?.details).toEqual({ how: 'account_closed', stripe: { cards: 0, refused: ["No such customer: 'cus_member'", "No such customer: 'cus_member'"] } })
        return
      }
      expect(answer).toMatchObject({ ...DONE_NOTHING, failed: [{ customerId: ID.member, what: 'name', error: expect.any(String) }] })
      expect(await recordOf()).toMatchObject({ first_name: 'Mo', closed_email: 'mo@example.com', anonymised_at: null })
      expect(await run(stripe)).toEqual(ANONYMISED)
    })
  )
})

// --- The sign-in

/** `db` for one press, every statement `matching` failing as a lost connection would. */
function failingOn(inner: Db, matching: RegExp): Db {
  const query = (target: Db | Tx) => async (sql: string, params?: readonly SqlParam[]) => {
    if (matching.test(sql)) throw new DbUnavailableError('The database is not answering.', 'connection lost')
    return target.query(sql, params)
  }
  return new Proxy(inner, { get: (target, property, receiver) => (property === 'query' ? query(target) : (Reflect.get(target, property, receiver) as unknown)) })
}
/** Closed by a press that couldn't remove the sign-in. */
async function closedWithTheLoginLeft(as: string = MO): Promise<void> {
  holder.db = failingOn(db, /remove_closed_customer_login/)
  try {
    expect((await closeAs(db, as)).status).toBe(200)
  } finally {
    holder.db = db
  }
}

describe('a sign-in the close couldn’t remove (WQ242)', () => {
  it('is removed by the next run; a run that can’t is followed by one that can', () =>
    scene(async ({ stripe }) => {
      await closedWithTheLoginLeft()
      expect(await loginIsThere(db, MO)).toBe(true)
      const failed = await run(stripe, {}, failingOn(db, /remove_closed_customer_login/))
      expect(failed).toMatchObject({ logins: [], failed: [{ customerId: ID.member, what: 'login', error: expect.stringContaining('The database is not answering.') }] })
      expect(await loginIsThere(db, MO)).toBe(true)
      expect((await run(stripe)).logins).toEqual([ID.member])
      expect([await loginIsThere(db, MO), await loginIsThere(db, SAM)]).toEqual([false, true])
      expect(await recordOf()).toMatchObject({ closed_auth_user_id: null })
      expect((await run(stripe)).logins).toEqual([])
    }))

  it('whose owner has opened a new account with it meanwhile is theirs to keep', () =>
    scene(async ({ stripe }) => {
      await closedWithTheLoginLeft()
      const token = `${MO}|mo@example.com`
      expect(await call(createRoute, 'POST', 'sign-in/create', { firstName: 'Mo', lastName: 'Again' }, { as: token })).toMatchObject({ status: 200, body: { data: { change: 'created' } } })
      expect((await run(stripe)).logins).toEqual([ID.member])
      expect(await loginIsThere(db, MO)).toBe(true)
      expect(await recordOf()).toMatchObject({ closed_auth_user_id: null, auth_user_id: null })
      expect(await rows('SELECT email, auth_user_id::text AS login FROM customers WHERE auth_user_id IS NOT NULL ORDER BY email', [])).toEqual([
        { email: 'mo@example.com', login: MO },
        { email: 'sam@example.com', login: SAM },
      ])
    }))

  it('removed already by hand: there is nothing left to do', () =>
    scene(async () => {
      await closedWithTheLoginLeft()
      await asOwner(db, `DELETE FROM auth.users WHERE id = '${MO}'`)
      // The key emptied the column with it.
      expect(await removeClosedLogin(db, ID.member)).toBe('none')
      expect(await removeClosedLogin(db, ID.customer)).toBe('none')
      expect(await loginIsThere(db, SAM)).toBe(true)
    }))
})

describe('one run', () => {
  /** Mo and Sam both closed, the closing emails gone. */
  async function bothClosed(): Promise<void> {
    await db.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1', [ID.customer])
    await closeAs(db)
    later(60)
    await closeAs(db, SAM)
    await emailsGone(db)
  }

  it('does every account it can, and one’s fault never stops another', () =>
    scene(async ({ stripe }) => {
      await bothClosed()
      const list = stripe.paymentMethods.list
      stripe.paymentMethods.list = async (params, options) => {
        if (params.customer === MO_STRIPE) throw fakeStripeErrors.server()
        return list(params, options)
      }
      const first = await run(stripe)
      expect([first.anonymised, first.failed.map((one) => one.customerId)]).toEqual([[ID.customer], [ID.member]])
      stripe.paymentMethods.list = list
      expect(await run(stripe)).toEqual(ANONYMISED)
    }))

  it('takes only so many at a time, and starts none once its time is up', () =>
    scene(async ({ stripe }) => {
      await bothClosed()
      let clock = 0
      expect(await run(stripe, { budgetMs: 100, now: () => (clock += 100) })).toEqual(DONE_NOTHING)
      const first = await run(stripe, { limit: 1 })
      const second = await run(stripe, { limit: 1 })
      expect([...first.anonymised, ...second.anonymised].sort()).toEqual([ID.customer, ID.member].sort())
      expect([first.anonymised.length, second.anonymised.length]).toEqual([1, 1])
      expect(await run(stripe)).toEqual(DONE_NOTHING)
    }))
})

// Bookings, memberships and passes go with a deleted customer, so a close never deletes one (close.test.ts and the tests
// above hold that to the rows). This holds it to the code: the one statement there is takes away the record an unpaid
// guest's order made, as that order is undone, and an account with an unpaid order can't be closed (`payment_open`).
it('nothing in the Worker or the database deletes a customer’s row, but the undo of the order that made it', () => {
  const web = path.join(__dirname, '../../..')
  const code = ['server', 'app', 'lib']
    .flatMap((folder) => (readdirSync(path.join(web, folder), { recursive: true }) as string[]).map((file) => `${folder}/${file}`))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith('server/rules/testing/'))
  expect(code.length).toBeGreaterThan(500)
  const deletes = /\b(?:delete\s+from|truncate(?:\s+table)?)\s+(?:only\s+)?(?:public\.)?"?customers\b/i
  const found = [...code, 'custom-worker.ts', 'server/rules/testing/live-schema.sql'].filter((file) => deletes.test(readFileSync(path.join(web, file), 'utf8')))
  expect(found).toEqual(['server/rules/orders/undo-order.ts'])
})

describe('the schedule’s other steps, on a closed account', () => {
  it('find nothing to do or to list for one, its saved card cleared while its membership runs to its last day', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      later(30 * 60)
      const answers = []
      for (let each = 0; each < 3; each += 1) {
        answers.push((await reconcileNow(stripe)).items)
        answers.push((await fillCardExpiries(db, stripe, { orderSwitch: 'card_expiry_fill' })).items.filter((item) => item.customerId === ID.member))
        await emailsGone(db)
        await run(stripe)
        later(30 * 60)
      }
      expect(answers.flat()).toEqual([])
      expect(await recordOf()).toMatchObject({ first_name: 'Closed', saved_payment_method_id: null })
      expect(await openSteps(db)).toEqual([])
    }))
})
