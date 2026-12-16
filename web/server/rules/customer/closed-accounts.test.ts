import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as createRoute } from '@/app/api/v1/customer/sign-in/create/route'
import type { CustomerOrderInput } from '@/contracts'
import { DbUnavailableError, type Db, type SqlParam, type Tx } from '@/server/db'
import { fillCardExpiries } from '@/server/rules/customers/card-expiry-fill'
import { accountClosedKey } from '@/server/rules/email/close-emails'
import { reconcile } from '@/server/rules/orders/reconcile'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { undoOrder } from '@/server/rules/orders/undo-order'
import { placeWebsiteOrder } from '@/server/rules/orders/website-order'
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
  inTurn,
  later,
  loginIsThere,
  membershipOver,
  MO,
  MO_STRIPE,
  NOBODY,
  PLACE_IN_FULL,
  SAM,
  SEAT,
  sessionOver,
  SOAP_ORDER,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { callEventOff, PAYMENTS_TO_CHECK } from '@/server/rules/testing/close-unsettled'
import { insert } from '@/server/rules/testing/database'
import { ID, mo } from '@/server/rules/testing/replay/scenarios'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { ACCOUNT_ANONYMISED_ACTION, finishClosedAccounts, removeClosedLogin, type ClosedAccountsResult } from './closed-accounts'
import { EMAIL_CHANGE_CLEARED_ACTION, EMAIL_CHANGE_REFUSED_ACTION } from './email-change'
import { EMAIL_CHANGED_ACTION, STRIPE_EMAIL_UPDATED_ACTION } from './email-stripe'
import { SIGN_IN_REFUSED_ACTION } from './email-stuck'

// Briefs W92o (L-A8, Q-A7; WQ242; migration 047), W92o2 (WQ253) and W92o3 (S1 to S5; WQ256): what the 5-minute schedule
// does for an account its customer has closed (closed-accounts.ts, old-addresses.ts), on the replay's live schema with the
// fake Stripe:
//  - the sign-in, when the press couldn't remove it;
//  - the name and email, as soon as the closing email has gone and nothing has come up since (a membership has ended before
//    an account can be closed, so no payment of one is waited for): everything that still says who they were, here and at
//    Stripe, with bookings, orders, payments and signed waivers kept, and no row deleted;
//  - each thing it waits for, and that a thing which comes up while Stripe is being asked is seen under the lock;
//  - the addresses they had before, 90 days after the close: no row of any table holds one;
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
/** Mo's membership has ended, as it must have before the account can be closed (WQ253). */
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, inTurn(membershipOver, prepare))

/** One run of the schedule's step, five minutes after whatever came before. */
async function run(stripe: FakeStripe, options: Partial<Parameters<typeof finishClosedAccounts>[2]> = {}, on: Db = db): Promise<ClosedAccountsResult> {
  later(5 * 60)
  return finishClosedAccounts(on, stripe, { requestId: 'w92o-schedule', ...options })
}
const DONE_NOTHING: ClosedAccountsResult = { logins: [], anonymised: [], waiting: [], addresses: [], failed: [] }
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

/** A membership staff sold them since they closed: £40 a month, next taken on 2 December. */
const soldSince = () =>
  insert(db, 'customer_memberships', { customer_id: ID.member, plan_id: ID.plan, start_date: '2026-11-02', next_renewal_date: '2026-12-02', subscription_status: 'active', billing_frequency: 'monthly', stripe_subscription_id: 'sub_since' })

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
  // W92z2: the record is older than anything it was sent, as every real one is (the seed makes it at the replay's clock,
  // 10 November 2026). An address is theirs from when the record was made, or from the change that gave it to them.
  await db.query("UPDATE customers SET created_at = '2025-01-10T09:00:00Z' WHERE id = $1", [ID.member])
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
  await desk(context, { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...mo, isAccountHolder: true }, GAIL] }, payment: cash(80) })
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

  // The emails they were sent, one to the address they had before; and Gail's. Written here, each as a row sent long ago is
  // kept, in place of those the desk's orders have just owed (W103).
  await asOwner(db, 'DELETE FROM public.email_outbox')
  const [gail] = await rows<{ id: string }>("SELECT id::text AS id FROM booking_guests WHERE booking_id = $1 AND guest_type <> 'account_holder'", [bookingId])
  await sentEmail('order_confirmation', posted, OLD_ADDRESS, { order_id: posted })
  await sentEmail('booking_confirmed', bookingId, OLD_ADDRESS, { attempts: 2, last_error: `Resend refused ${OLD_ADDRESS}` })
  await sentEmail('membership_welcome', ID.membership, OLD_ADDRESS)
  await sentEmail('email_changed_notice', ID.member, OLD_ADDRESS, { details: { emailChange: { to: 'mo@example.com' } } })
  await sentEmail('gift_card', toThemself, 'mo@example.com', { order_id: posted })
  await sentEmail('gift_card', toGail, GAIL.email, { order_id: posted })
  await sentEmail('guest_waiver', gail?.id ?? '', GAIL.email, { order_id: posted, details: { row: 'guest' } })
  // W104: about a pass of theirs that came with no order, to an address they had before any other here.
  const usedUp = await insert(db, 'customer_session_passes', { customer_id: ID.member, pass_type_id: ID.passType, sessions_remaining: 0, purchase_date: '2026-01-10', expiry_date: '2030-01-01' })
  await sentEmail('pass_used_up', usedUp, 'mo.long.ago@example.com')
  // Sam's own.
  await sentEmail('membership_welcome', ID.ownedPass, 'sam@example.com')

  // The change of address is the only trail a stolen sign-in would leave: its row is kept as it is. Nothing can be closed
  // for seven days after one (WQ254).
  const changed = '2026-10-20T09:00:00Z'
  await insert(db, 'audit_log', { at: changed, actor_type: 'customer', actor_id: ID.member, action: 'customer.email_changed', entity_type: 'customer', entity_id: ID.member, details: { from: OLD_ADDRESS, to: 'mo@example.com', changeId: 'w92o-change' } })
  await insert(db, 'audit_log', { at: changed, actor_type: 'customer', actor_id: ID.member, action: 'customer.stripe_email_updated', entity_type: 'customer', entity_id: ID.member, details: { changeId: 'w92o-change', outcome: 'updated' } })
  // What one of their presses was answered, and one of Sam's.
  for (const [customer, name] of [[ID.member, 'Mo Member'], [ID.customer, 'Sam Test']] as const) {
    await db.query("INSERT INTO api_idempotency (key, actor_type, actor_id, endpoint, request_hash, status, response, http_status) VALUES ('w92o-details-saved', 'customer', $1, 'POST /api/v1/customer/details', 'x', 'done', $2::jsonb, 200)", [customer, { data: { name } }])
  }
  return { bookingId, eventBookingId, posted, online, toThemself, toGail }
}

describe('the name and the rest taken off a closed account, as soon as nothing is left to wait for', () => {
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

      // At Stripe: both cards taken off, the name, email, phone and address blank; the customer still there.
      expect([stripe.cardsOf(MO_STRIPE), stripe.cardsOf('cus_seed')]).toEqual([[], ['pm_sam']])
      expect(stripe.customerState(MO_STRIPE)).toMatchObject({ name: '', email: '', phone: '', address: '', shipping: '', metadata: { supabase_customer_id: ID.member } })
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

  it('W92o3 (S1): a checkout they never finished keeps no phone or date of birth behind it, once it is undone', () =>
    scene(
      async ({ stripe }) => {
        // Their record has neither, so the checkout asks for both, and the order keeps them until it is paid for.
        const input = {
          bookings: [{ lineId: 'line-0', session: ID.session, people: 1, guests: [{ name: 'Mo Member', dateOfBirth: '1985-05-05' }] }],
          contact: { phone: '07700 900123' },
          agreed: { terms: true, safety: true },
          confirmed: { amountDue: '20.00', toPay: '20.00' },
        } as CustomerOrderInput
        const { orderId } = await withSwitch('website_orders', () =>
          placeWebsiteOrder(db, input, { kind: 'customer', customerId: ID.member }, {
            requestId: crypto.randomUUID(),
            startedAt: Date.now(),
            stripe: () => stripe,
            codeLimiter: null,
            waiverVersion: async () => '2026-11-27T10:15:02Z',
            orderToken: async () => null,
          })
        )
        const asked = await rows("SELECT reader_payment->'save_if_none' AS asked FROM orders WHERE id = $1", [orderId])
        expect(asked).toEqual([{ asked: expect.objectContaining({ phone: '07700 900123', date_of_birth: '1985-05-05' }) }])
        later(20 * 60)
        expect(await undoOrder(db, orderId, { actor: { type: 'system', id: null }, why: 'Nobody finished paying', requestId: 'w92o3-undo' })).toMatchObject({ undone: true })
        // Its row still says what the order was, whoever it was for.
        const [row] = await rows<{ snapshot: Record<string, unknown> }>("SELECT details->'snapshot' AS snapshot FROM audit_log WHERE action = 'order.undo' AND entity_id = $1", [orderId])
        expect(row?.snapshot).toMatchObject({ flow: 'checkout', method: 'website', expected_amount: 20, held_booking: { session_id: ID.session, party_size: 1 }, stripe_customer_id: MO_STRIPE })
        await closeAs(db)
        await emailsGone(db)
        expect(await run(stripe)).toEqual(ANONYMISED)
        const says = Object.entries(await everyRow(db)).flatMap(([table, all]) => all.filter((row) => /07700 900123|1985-05-05/.test(row)).map((row) => `${table}: ${(JSON.parse(row) as { action?: string }).action ?? row}`))
        expect(says).toEqual([])
      },
      async (seedDb) => {
        await seedDb.query('UPDATE customers SET phone = NULL, date_of_birth = NULL WHERE id = $1', [ID.member])
        await seedDb.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15') ON CONFLICT DO NOTHING")
      }
    ))

  it('a customer Stripe never had: nothing to ask it', () =>
    scene(
      async ({ stripe }) => {
        await closeAs(db)
        await emailsGone(db)
        expect(await run(stripe)).toEqual(ANONYMISED)
        expect(stripe.calls).toEqual([])
        expect((await anonymisedRows())[0]?.details).toEqual({ how: 'account_closed', stripe: null })
      },
      async (seedDb) => void (await seedDb.query('UPDATE customers SET stripe_customer_id = NULL WHERE id = $1', [ID.member]))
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

  it('once it is done, nothing is ever sent to the made-up address: a membership staff put on the record since owes an email with nobody to go to', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      await run(stripe)
      await insert(db, 'email_outbox', { key: 'w92o-later', kind: 'membership_cancel_undone', subject_id: await soldSince(), recipient: `closed-${ID.member}@closed.invalid` })
      expect(await composed(db, 'w92o-later')).toEqual({ kind: 'skip', reason: 'account_closed' })
    }))
})

describe('what a closed account’s name waits for', () => {
  it.each<[what: string, why: string, comesUp: (context: ScenarioContext) => Promise<unknown>]>([
    ['a membership sold to them at the desk since', 'membership', soldSince],
    ['one whose payment then failed', 'memberships_to_pay', async () => db.query("UPDATE customer_memberships SET subscription_status = 'past_due' WHERE id = $1", [await soldSince()])],
    ['a booking made for them at the desk since', 'bookings', (context) => desk(context, SEAT)],
    ['an event booking made for them since', 'events', (context) => desk(context, PLACE_IN_FULL)],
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
    ['an event of theirs called off, their place not refunded yet (S4)', 'refund_open', async (context) => (await desk(context, PLACE_IN_FULL), await callEventOff(db))],
    ...PAYMENTS_TO_CHECK.map(([what, comesUp]): [string, string, () => Promise<unknown>] => [`${what} (S5)`, 'payment_to_check', () => comesUp(db)]),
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

  it('W92o3 (S2): their closing email given up on, for as long as staff are shown it: the line says who to contact until it goes', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      await db.query("UPDATE email_outbox SET sent_at = NULL, given_up_at = now(), attempts = 6, last_error = 'The mailbox does not exist' WHERE key = $1", [accountClosedKey(ID.member)])
      const lines = async () => (await stuckList(db)).warnings.filter((one) => one.about === 'email').map((one) => one.warning)
      const line = [expect.stringContaining("We couldn't send the customer’s account closed email to mo@example.com after 6 tries.")]
      expect(await lines()).toEqual(line)
      expect(await run(stripe)).toEqual(waitsFor('email_owed'))
      // A minute short of the seven days the line is there for.
      later(7 * 24 * 60 * 60 - 10 * 60 - 60)
      expect(await run(stripe)).toEqual(waitsFor('email_owed'))
      expect(await lines()).toEqual(line)
      expect(stripe.calls).toEqual([])
      expect(await run(stripe)).toEqual(ANONYMISED)
      expect(await lines()).toEqual([])
    }))

  it('W92o3 (S2): no other email of theirs that was given up on, and nobody else’s closing one', () =>
    scene(async ({ stripe }) => {
      await closeAs(db)
      await emailsGone(db)
      // One about their record, as the closing one is; and the closing one of an account that isn't theirs.
      await sentEmail('email_changed_notice', ID.member, OLD_ADDRESS)
      await sentEmail('account_closed', ID.customer, 'sam@example.com')
      await db.query("UPDATE email_outbox SET sent_at = NULL, given_up_at = now(), attempts = 6, last_error = 'The mailbox does not exist' WHERE key <> $1", [accountClosedKey(ID.member)])
      expect(await run(stripe)).toEqual(ANONYMISED)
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

// --- The addresses they had before (W92o3, S3)

const DAYS = 24 * 60 * 60
const CLOSED_WITH = /\bmo@example\.com/i
const HAD_BEFORE = /\bmo\.(old|first)@example\.com/i
/** What says it: an audit row by its action, any other row by its table, an email's kind beside it. */
async function saying(what: RegExp): Promise<string[]> {
  const found = Object.entries(await everyRow(db)).flatMap(([table, all]) => all.filter((row) => what.test(row)).map((row) => [table, JSON.parse(row)] as [string, { action?: string; kind?: string }]))
  return found.map(([table, { action, kind }]) => action ?? (kind ? `${table}: ${kind}` : table)).sort()
}
const audited = (action: string, entity: [type: string, id: string], at: string, details: Record<string, unknown>, by: Record<string, unknown> = { actor_type: 'system' }) =>
  insert(db, 'audit_log', { at, ...by, action, entity_type: entity[0], entity_id: entity[1], details })
/** An order, or a change to a booking, that came to nothing, in the Worker's own words or Stripe's. */
const undone = (action: 'order.undo' | 'reader_payment.cancel', at: string, why: string) => audited(action, [action === 'order.undo' ? 'order' : 'reader_payment', crypto.randomUUID()], at, { why, snapshot: null })
const refusedBy = (address: string) => `The card reader payment couldn't be started. Finding the Stripe customer: Error: Invalid email address: ${address}`
/** They had OLD_ADDRESS until 20 October (aLongHistory), and the one the account closes with since. */
const BEFORE = '2026-10-19T09:00:00Z'
const SINCE = '2026-11-01T09:00:00Z'
const SENT_SINCE = { created_at: SINCE, sent_at: SINCE }

/**
 * Beside `aLongHistory`, every other row that can hold an address they had: what was kept of a change or a sign-in that was
 * refused or put right, Stripe's words quoting one, and somebody's place or a gift card they put their own address on.
 */
async function everyTrace({ bookingId, eventBookingId, posted }: Awaited<ReturnType<typeof aLongHistory>>): Promise<void> {
  const theirs = { actor_type: 'customer', actor_id: ID.member }
  const them: [string, string] = ['customer', ID.member]
  await audited(EMAIL_CHANGE_REFUSED_ACTION, them, BEFORE, { channel: 'customer', how: 'account', reason: 'email_taken', from: OLD_ADDRESS, to: 'sam@example.com', heldBy: ID.customer }, theirs)
  await audited(EMAIL_CHANGE_CLEARED_ACTION, them, BEFORE, { channel: 'customer', how: 'sign_in', email: OLD_ADDRESS }, theirs)
  await audited(SIGN_IN_REFUSED_ACTION, them, BEFORE, { reason: 'email_linked_elsewhere', refusedAuthUserId: NOBODY, linkedAuthUserId: MO, email: OLD_ADDRESS }, { actor_type: 'customer' })
  await audited(STRIPE_EMAIL_UPDATED_ACTION, them, BEFORE, { changeId: 'w92o3-change', stripeCustomerId: MO_STRIPE, outcome: 'refused', detail: `Invalid email address: ${OLD_ADDRESS}` }, theirs)
  for (const [at, address] of [[BEFORE, OLD_ADDRESS], [SINCE, 'mo@example.com']] as const) {
    await undone('order.undo', at, refusedBy(address))
    await undone('reader_payment.cancel', at, refusedBy(address))
    const person = at === BEFORE ? 'Hal' : 'Ivy'
    const guest = await insert(db, 'booking_guests', { booking_id: bookingId, guest_name: `${person} Guest`, guest_email: address, created_at: at })
    const attendee = await insert(db, 'event_attendees', { event_booking_id: eventBookingId, attendee_type: 'guest', name: `${person} Guest`, email: address, unit_price: '40.00', price_level: 'public', created_at: at })
    // The place says where its emails go, so they went there after the account's own address had been changed too.
    await sentEmail('guest_booking_moved', guest, address, SENT_SINCE)
    await sentEmail('guest_booking_cancelled', attendee, address, SENT_SINCE)
    // A guest taken off a booking paid for by card: the refund's claim keeps the place, so that it can be put back.
    const claim = await audited(BOOKING_CLAIMS.claimed, [BOOKING_CLAIMS.entityType, bookingId], at, { worker: true, guest: { name: `${person} Guest`, restore: { guest_name: `${person} Guest`, guest_email: address } } })
    await audited(BOOKING_CLAIMS.finished, [BOOKING_CLAIMS.entityType, bookingId], at, { claimId: claim })
  }
  // And the address they had before that one, with capitals as an imported customer's has.
  await audited(EMAIL_CHANGED_ACTION, them, '2026-03-01T09:00:00Z', { channel: 'customer', how: 'account', from: 'Mo.First@Example.com', to: OLD_ADDRESS, changeId: 'w92o3-first', stripeCustomerId: MO_STRIPE, notice: 'queued' }, theirs)
  await undone('order.undo', '2026-02-20T09:00:00Z', refusedBy('mo.first@example.com'))
  const card = await insert(db, 'gift_cards', { code: 'W92O3OLD', type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2027-10-01', purchaser_id: ID.member, recipient_name: 'Mo Member', recipient_email: 'Mo.Old@example.com', gift_message: 'For me again' })
  await sentEmail('gift_card', card, OLD_ADDRESS, { order_id: posted })
  // The gift card's email again, asked for since; and a guest's signed copy, their place taken off since.
  await sentEmail('gift_card', card, OLD_ADDRESS, { ...SENT_SINCE, key: 'gift_card:again', order_id: posted })
  await sentEmail('guest_waiver_signed', crypto.randomUUID(), OLD_ADDRESS, { ...SENT_SINCE, order_id: posted })
}
const TRAIL = [EMAIL_CHANGE_CLEARED_ACTION, EMAIL_CHANGE_REFUSED_ACTION, EMAIL_CHANGED_ACTION, SIGN_IN_REFUSED_ACTION, STRIPE_EMAIL_UPDATED_ACTION]
/** Closed, the closing email gone, and the name taken off. */
async function closedAndNamed(stripe: FakeStripe): Promise<void> {
  await closeAs(db)
  await emailsGone(db)
  expect(await run(stripe)).toEqual(ANONYMISED)
}
const ADDRESSES_GONE: ClosedAccountsResult = { ...DONE_NOTHING, addresses: [ID.member] }
const removedRows = () => rows<{ actor_type: string; entity_id: string; details: Record<string, unknown> }>("SELECT actor_type, entity_id, details FROM audit_log WHERE action = 'customer.old_addresses_removed'")

describe('W92o3 (S3): an address they had before is the only trail of a stolen sign-in, so it is kept 90 days after the close', () => {
  it('and then no row of any table holds one; every row itself is kept', () =>
    scene(async (context) => {
      const { stripe } = context
      const history = await aLongHistory(context)
      await everyTrace(history)
      await closedAndNamed(stripe)
      // The address the account closed with is gone with the name, but from the row that says it was changed to: nothing
      // says whose it was once the record is empty.
      expect(await saying(CLOSED_WITH)).toEqual([EMAIL_CHANGED_ACTION])
      const emails = ['gift_card', 'gift_card', 'guest_booking_cancelled', 'guest_booking_moved', 'guest_waiver_signed'].map((kind) => `email_outbox: ${kind}`)
      expect(await saying(HAD_BEFORE)).toEqual([...TRAIL, EMAIL_CHANGED_ACTION, BOOKING_CLAIMS.claimed, 'booking_guests', ...emails, 'event_attendees', 'gift_cards', 'order.undo', 'order.undo', 'reader_payment.cancel'].sort())
      const left = await everyRow(db)

      later(89 * DAYS)
      expect(await run(stripe)).toEqual(DONE_NOTHING)
      expect(await everyRow(db)).toEqual(left)
      later(DAYS)
      const calls = stripe.calls.length
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
      expect([await saying(CLOSED_WITH), await saying(HAD_BEFORE)]).toEqual([[], []])

      // Every row is still there, with what it was for: only the addresses have gone, and one row says so.
      const after = await everyRow(db)
      for (const table of Object.keys(after)) expect((after[table] ?? []).length, table).toBe((left[table] ?? []).length + (table === 'audit_log' ? 1 : 0))
      expect(await removedRows()).toEqual([{ actor_type: 'system', entity_id: ID.member, details: { how: 'account_closed' } }])
      const details = await rows<{ action: string; details: Record<string, unknown> }>('SELECT action, details FROM audit_log WHERE entity_id = $1 AND action = ANY($2::text[]) ORDER BY action, at', [ID.member, TRAIL])
      expect(details).toEqual([
        { action: EMAIL_CHANGE_CLEARED_ACTION, details: { channel: 'customer', how: 'sign_in' } },
        { action: EMAIL_CHANGE_REFUSED_ACTION, details: { channel: 'customer', how: 'account', reason: 'email_taken', heldBy: ID.customer } },
        { action: EMAIL_CHANGED_ACTION, details: { channel: 'customer', how: 'account', changeId: 'w92o3-first', stripeCustomerId: MO_STRIPE, notice: 'queued' } },
        { action: EMAIL_CHANGED_ACTION, details: { changeId: 'w92o-change' } },
        { action: SIGN_IN_REFUSED_ACTION, details: { reason: 'email_linked_elsewhere', refusedAuthUserId: NOBODY, linkedAuthUserId: MO } },
        { action: STRIPE_EMAIL_UPDATED_ACTION, details: { changeId: 'w92o3-change', stripeCustomerId: MO_STRIPE, outcome: 'refused' } },
        { action: STRIPE_EMAIL_UPDATED_ACTION, details: { changeId: 'w92o-change', outcome: 'updated' } },
      ])
      expect(await rows("SELECT DISTINCT details->>'why' AS why FROM audit_log WHERE action IN ('order.undo', 'reader_payment.cancel')")).toEqual([{ why: refusedBy('an address') }])
      expect(await rows('SELECT guest_name, guest_email FROM booking_guests WHERE booking_id = $1 ORDER BY guest_name', [history.bookingId])).toEqual([
        { guest_name: 'Closed account', guest_email: null },
        { guest_name: 'Gail Guest', guest_email: GAIL.email },
        { guest_name: 'Hal Guest', guest_email: null },
        { guest_name: 'Ivy Guest', guest_email: null },
      ])
      expect(await rows("SELECT recipient_name, recipient_email, gift_message, remaining_balance::text AS left FROM gift_cards WHERE code = 'W92O3OLD'")).toEqual([{ recipient_name: null, recipient_email: null, gift_message: null, left: '25.00' }])

      // Stripe isn't asked, and it is done once.
      expect(await run(stripe)).toEqual(DONE_NOTHING)
      expect(stripe.calls).toHaveLength(calls)
    }))

  it('not somebody else’s: whoever has the address now, and what another customer gave for them', () =>
    scene(async (context) => {
      const { stripe } = context
      const { bookingId } = await aLongHistory(context)
      // Sam has it now: an order's email, and a guest's of a booking and of an event of theirs.
      const sams = (await desk(context, { ...SOAP_ORDER, customerId: ID.customer })).orderId
      await asOwner(db, `DELETE FROM public.email_outbox WHERE order_id = '${sams}'`)
      await sentEmail('order_confirmation', sams, OLD_ADDRESS, { ...SENT_SINCE, order_id: sams })
      const samsBooking = await insert(db, 'bookings', { customer_id: ID.customer, session_id: (await rows<{ id: string }>('SELECT session_id::text AS id FROM bookings WHERE id = $1', [bookingId]))[0]?.id, price_paid: '20.00', status: 'completed' })
      await sentEmail('guest_waiver', await insert(db, 'booking_guests', { booking_id: samsBooking, guest_name: 'Sam’s guest', guest_email: OLD_ADDRESS }), OLD_ADDRESS, SENT_SINCE)
      const samsEvent = await insert(db, 'event_bookings', { customer_id: ID.customer, event_id: ID.event, places: 1, price_paid: '40.00' })
      await insert(db, 'event_attendees', { event_booking_id: samsEvent, attendee_type: 'guest', name: 'Sam’s guest', email: OLD_ADDRESS, unit_price: '40.00', price_level: 'public' })
      await undone('order.undo', SINCE, refusedBy(OLD_ADDRESS))
      // Somebody whose address has theirs inside it.
      await undone('order.undo', BEFORE, refusedBy('big.mo@example.com'))
      await insert(db, 'gift_cards', { code: 'W92O3SAM', type: 'monetary', origin: 'customer_purchase', original_value: '25.00', remaining_balance: '25.00', expiry_date: '2027-10-01', purchaser_id: ID.customer, recipient_name: 'Mo', recipient_email: 'mo@example.com', gift_message: 'From Sam' })
      await audited(EMAIL_CHANGE_REFUSED_ACTION, ['customer', ID.customer], SINCE, { reason: 'email_taken', from: 'sam@example.com', to: 'mo@example.com', heldBy: ID.member })
      await closedAndNamed(stripe)
      later(91 * DAYS)
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
      expect(await saying(HAD_BEFORE)).toEqual(['booking_guests', 'email_outbox: guest_waiver', 'email_outbox: order_confirmation', 'event_attendees', 'order.undo'])
      expect(await saying(CLOSED_WITH)).toEqual([EMAIL_CHANGE_REFUSED_ACTION, 'gift_cards', 'order.undo'])
      expect(await rows("SELECT details->>'why' AS why FROM audit_log WHERE action = 'order.undo' ORDER BY at, ctid")).toEqual([{ why: refusedBy('big.mo@example.com') }, { why: refusedBy(OLD_ADDRESS) }])
    }))

  it('WQ256: what staff typed is kept as they typed it', () =>
    scene(async (context) => {
      const { stripe } = context
      await aLongHistory(context)
      const typed = 'rang them on mo@example.com, and on mo.old@example.com: they were ill'
      await undone('order.undo', BEFORE, `Closed by hand: ${typed}`)
      await db.query('UPDATE event_bookings SET cancel_reason = $1 WHERE customer_id = $2', [typed, ID.member])
      await insert(db, 'store_credit_transactions', { customer_id: ID.member, amount: '5.00', balance_after: '5.00', reason: 'manual_adjustment', staff_id: ID.staff, note: typed })
      await closedAndNamed(stripe)
      later(91 * DAYS)
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
      expect(await saying(HAD_BEFORE)).toEqual(['event_bookings', 'order.undo', 'store_credit_transactions'])
      expect(await rows("SELECT details->>'why' AS why FROM audit_log WHERE action = 'order.undo'")).toEqual([{ why: `Closed by hand: ${typed}` }])
    }))

  it('while the name is still waited for, so is the trail, however long that takes', () =>
    scene(async (context) => {
      const { stripe } = context
      await everyTrace(await aLongHistory(context))
      await closeAs(db)
      await emailsGone(db)
      await db.query('UPDATE customers SET store_credit_balance = 5 WHERE id = $1', [ID.member])
      const before = await everyRow(db)
      later(100 * DAYS)
      expect(await run(stripe)).toEqual(waitsFor('store_credit'))
      expect(await everyRow(db)).toEqual(before)
      await db.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1', [ID.member])
      expect(await run(stripe)).toEqual({ ...ANONYMISED, addresses: [ID.member] })
      expect([await saying(CLOSED_WITH), await saying(HAD_BEFORE)]).toEqual([[], []])
    }))

  it('an account with nothing of the kind has nothing done, and no row written', () =>
    scene(async ({ stripe }) => {
      await closedAndNamed(stripe)
      later(91 * DAYS)
      expect(await run(stripe)).toEqual(DONE_NOTHING)
      expect(await removedRows()).toEqual([])
    }))

  it('an open account’s trail is never touched, however old', () =>
    scene(async (context) => {
      await everyTrace(await aLongHistory(context))
      later(400 * DAYS)
      const before = await everyRow(db)
      expect(await run(context.stripe)).toEqual(DONE_NOTHING)
      expect(await everyRow(db)).toEqual(before)
    }))

  it('a fault is named, with nothing half done, and the next run does it', () =>
    scene(async (context) => {
      const { stripe } = context
      await everyTrace(await aLongHistory(context))
      await closedAndNamed(stripe)
      later(91 * DAYS)
      const before = await everyRow(db)
      // Everything is written, and then the row that says so can't be.
      const failed = await run(stripe, {}, failingInside(db, /INSERT INTO audit_log/i))
      expect(failed).toEqual({ ...DONE_NOTHING, failed: [{ customerId: ID.member, what: 'addresses', error: expect.stringContaining('The database is not answering.') }] })
      expect(await everyRow(db)).toEqual(before)
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
    }))
})

// --- W92z2 (the W92z audit's N-old-addresses): an address is theirs only from when it became theirs
//
// One record at a time has an address, so one a closed account's customer had may have been somebody else's before them.
// Closing took the address off every email sent to it before the close (or before they changed away from it), and off
// Stripe's words quoting it then, whoever that was for. Now only from when it became theirs: when the record was made, for
// the address it began with; the change that gave it to them, for any other.

/** An email sent on a day (09:00 UTC), as its row is kept. */
const sentOn = (day: string, kind: string, recipient: string, more: Record<string, unknown> = {}) =>
  sentEmail(kind, crypto.randomUUID(), recipient, { created_at: `${day}T09:00:00Z`, sent_at: `${day}T09:00:00Z`, ...more })
/** A customer's change of email on a day (09:00 UTC), as email-change.ts records it. */
const changedOn = (day: string, customerId: string, from: string, to: string) =>
  audited(EMAIL_CHANGED_ACTION, ['customer', customerId], `${day}T09:00:00Z`, { channel: 'customer', how: 'account', from, to, changeId: `w92z2-${day}` }, { actor_type: 'customer', actor_id: customerId })
/** Stripe's words quoting an address on a day (09:00 UTC), as why an order was undone. */
const quotedOn = (day: string, address: string) => undone('order.undo', `${day}T09:00:00Z`, refusedBy(address))
/** Every email but the close's own two, oldest first: its day, its kind, and where its row still says it went. */
const emailsLeft = async () =>
  (
    await rows<{ day: string; kind: string; recipient: string | null }>(
      "SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, kind, recipient FROM email_outbox WHERE kind NOT IN ('account_close_code', 'account_closed') ORDER BY created_at, kind"
    )
  ).map((one) => [one.day, one.kind, one.recipient])
/** Every quote of Stripe's, oldest first: its day, and the address it still names ("an address" once it is taken off). */
const quotesLeft = async () =>
  (await rows<{ day: string; why: string }>("SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, details->>'why' AS why FROM audit_log WHERE action = 'order.undo' ORDER BY at, ctid")).map((one) => [
    one.day,
    one.why.split('Invalid email address: ')[1],
  ])

describe('W92z2 (N-old-addresses): an address is theirs from when it became theirs; whoever had it before them keeps what they were sent', () => {
  it("the address the account closes with was Sam's before a change gave it to them: Sam's emails and Stripe's words from then are kept as they were; theirs go, from the moment of the change", () =>
    scene(async ({ stripe }) => {
      const SHARED = 'shared@example.com'
      await db.query("UPDATE customers SET created_at = '2025-01-10T09:00:00Z' WHERE id = $1", [ID.member])
      // Sam had it until 1 April 2026: an email that took two tries, Stripe's words, and the notice of his change.
      await sentOn('2026-03-01', 'booking_confirmed', SHARED, { attempts: 2, last_error: `Resend refused ${SHARED}` })
      await quotedOn('2026-03-02', SHARED)
      await changedOn('2026-04-01', ID.customer, SHARED, 'sam@example.com')
      await sentEmail('email_changed_notice', ID.customer, SHARED, { created_at: '2026-04-01T09:00:00Z', sent_at: '2026-04-01T09:00:00Z', details: { emailChange: { to: 'sam@example.com' } } })
      // What Mo was sent at the address they began with, while it was theirs.
      await sentOn('2026-05-01', 'booking_confirmed', 'mo@example.com')
      await quotedOn('2026-05-02', 'mo@example.com')
      // Mo took Sam's old one on 1 June 2026: the change's row, the record, and what went there from that moment on.
      await changedOn('2026-06-01', ID.member, 'mo@example.com', SHARED)
      await db.query('UPDATE customers SET email = $1 WHERE id = $2', [SHARED, ID.member])
      await sentOn('2026-06-01', 'membership_welcome', SHARED)
      await sentOn('2026-07-01', 'booking_confirmed', SHARED, { attempts: 2, last_error: `Resend refused ${SHARED}` })
      await quotedOn('2026-07-02', SHARED)

      // With the name: the address it closed with, from the change that made it theirs. Sam's are untouched.
      await closedAndNamed(stripe)
      expect(await emailsLeft()).toEqual([
        ['2026-03-01', 'booking_confirmed', SHARED],
        ['2026-04-01', 'email_changed_notice', SHARED],
        ['2026-05-01', 'booking_confirmed', 'mo@example.com'],
        ['2026-06-01', 'membership_welcome', null],
        ['2026-07-01', 'booking_confirmed', null],
      ])
      expect(await rows("SELECT kind, last_error, details->'emailChange' AS change FROM email_outbox WHERE recipient = $1 ORDER BY created_at", [SHARED])).toEqual([
        { kind: 'booking_confirmed', last_error: `Resend refused ${SHARED}`, change: null },
        { kind: 'email_changed_notice', last_error: null, change: { to: 'sam@example.com' } },
      ])
      expect(await quotesLeft()).toEqual([
        ['2026-03-02', SHARED],
        ['2026-05-02', 'mo@example.com'],
        ['2026-07-02', 'an address'],
      ])

      // 90 days on: the address they began with, from when the record was made. Sam's are still as they were, and they are
      // all that names the address now.
      later(91 * DAYS)
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
      expect(await emailsLeft()).toEqual([
        ['2026-03-01', 'booking_confirmed', SHARED],
        ['2026-04-01', 'email_changed_notice', SHARED],
        ['2026-05-01', 'booking_confirmed', null],
        ['2026-06-01', 'membership_welcome', null],
        ['2026-07-01', 'booking_confirmed', null],
      ])
      expect(await quotesLeft()).toEqual([
        ['2026-03-02', SHARED],
        ['2026-05-02', 'an address'],
        ['2026-07-02', 'an address'],
      ])
      expect(await saying(/shared@example\.com/)).toEqual([EMAIL_CHANGED_ACTION, 'email_outbox: booking_confirmed', 'email_outbox: email_changed_notice', 'order.undo'])
      expect(await saying(/\bmo@example\.com/)).toEqual([])
    }))

  it('an address they began with, left and came back to is theirs from when the record was made; one a change gave them, from that change: each to the moment, and not a day before', () =>
    scene(async ({ stripe }) => {
      const FIRST = 'mo@example.com'
      const OTHER = 'mo.other@example.com'
      await db.query("UPDATE customers SET created_at = '2025-01-10T09:00:00Z' WHERE id = $1", [ID.member])
      // Before the record was made, and before the change that gave them the other: somebody else's.
      await sentOn('2025-01-09', 'booking_confirmed', FIRST)
      await quotedOn('2025-01-09', FIRST)
      await sentOn('2025-12-31', 'booking_confirmed', OTHER)
      await quotedOn('2025-12-31', OTHER)
      // Theirs: FIRST from the record's own moment until 1 February 2026 and again from 1 March; OTHER between the two.
      await sentOn('2025-01-10', 'membership_welcome', FIRST)
      await quotedOn('2025-01-10', FIRST)
      await sentOn('2025-06-01', 'booking_confirmed', FIRST)
      await quotedOn('2025-06-02', FIRST)
      await changedOn('2026-02-01', ID.member, FIRST, OTHER)
      await sentOn('2026-02-01', 'membership_welcome', OTHER)
      await quotedOn('2026-02-01', OTHER)
      await sentOn('2026-02-15', 'booking_confirmed', OTHER)
      await quotedOn('2026-02-16', OTHER)
      await changedOn('2026-03-01', ID.member, OTHER, FIRST)
      await sentOn('2026-04-01', 'booking_confirmed', FIRST)
      // OTHER, once it was theirs no longer.
      await sentOn('2026-05-01', 'booking_confirmed', OTHER)
      await quotedOn('2026-05-02', OTHER)

      // With the name: the address it closed with, for both spells, from the record's own moment.
      await closedAndNamed(stripe)
      expect(await emailsLeft()).toEqual([
        ['2025-01-09', 'booking_confirmed', FIRST],
        ['2025-01-10', 'membership_welcome', null],
        ['2025-06-01', 'booking_confirmed', null],
        ['2025-12-31', 'booking_confirmed', OTHER],
        ['2026-02-01', 'membership_welcome', OTHER],
        ['2026-02-15', 'booking_confirmed', OTHER],
        ['2026-04-01', 'booking_confirmed', null],
        ['2026-05-01', 'booking_confirmed', OTHER],
      ])
      expect(await quotesLeft()).toEqual([
        ['2025-01-09', FIRST],
        ['2025-01-10', 'an address'],
        ['2025-06-02', 'an address'],
        ['2025-12-31', OTHER],
        ['2026-02-01', OTHER],
        ['2026-02-16', OTHER],
        ['2026-05-02', OTHER],
      ])

      // 90 days on: the one a change gave them, from that change's own moment until the change away from it.
      later(91 * DAYS)
      expect(await run(stripe)).toEqual(ADDRESSES_GONE)
      expect(await emailsLeft()).toEqual([
        ['2025-01-09', 'booking_confirmed', FIRST],
        ['2025-01-10', 'membership_welcome', null],
        ['2025-06-01', 'booking_confirmed', null],
        ['2025-12-31', 'booking_confirmed', OTHER],
        ['2026-02-01', 'membership_welcome', null],
        ['2026-02-15', 'booking_confirmed', null],
        ['2026-04-01', 'booking_confirmed', null],
        ['2026-05-01', 'booking_confirmed', OTHER],
      ])
      expect(await quotesLeft()).toEqual([
        ['2025-01-09', FIRST],
        ['2025-01-10', 'an address'],
        ['2025-06-02', 'an address'],
        ['2025-12-31', OTHER],
        ['2026-02-01', 'an address'],
        ['2026-02-16', 'an address'],
        ['2026-05-02', OTHER],
      ])
    }))
})

// --- The sign-in

/** `db`, with every statement `matching` inside a transaction failing as a lost connection would. */
function failingInside(inner: Db, matching: RegExp): Db {
  const guarded = (tx: Tx): Tx => ({
    ...tx,
    query: async <Row = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) => {
      if (matching.test(sql)) throw new DbUnavailableError('The database is not answering.', 'connection lost')
      return tx.query<Row>(sql, params)
    },
  })
  return new Proxy(inner, {
    get: (target, property, receiver) => (property === 'transaction' ? <T,>(work: (tx: Tx) => Promise<T>) => target.transaction((tx) => work(guarded(tx))) : (Reflect.get(target, property, receiver) as unknown)),
  })
}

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
  it('find nothing to do or to list for one, before its name has gone or after', () =>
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
    }))
})
