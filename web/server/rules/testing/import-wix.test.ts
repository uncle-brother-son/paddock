import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { cancelAndRefund, cancelForCustomer, quoteCancel, quoteCancelForCustomer } from '@/server/rules/bookings/cancel'
import { reconcile } from '@/server/rules/orders/reconcile'
import { FakeStripe } from '@/server/stripe/fake'
import { holdForWriting, readFacts, undoBatch, writePlan } from '../../../../scripts/import-wix/database.mjs'
import { readFolder } from '../../../../scripts/import-wix/files.mjs'
import { makePlan } from '../../../../scripts/import-wix/plan.mjs'
import { fixtures, freezeNow, insert, startTestDatabase, type TestDatabase } from './database'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W110: the import's writing and its undo, with the made-up rehearsal files, on the saved schema and as the Worker's
// own database role (the one the tool signs in as). What each Wix row becomes is import-wix-plan.test.ts.

const REHEARSAL = path.resolve(__dirname, '../../../../scripts/import-wix/rehearsal')
const TOOL = path.resolve(__dirname, '../../../../scripts/import-wix/index.mjs')
const TABLES = [
  'customers', 'klaviyo_people', 'klaviyo_outbox', 'email_outbox', 'customer_memberships', 'membership_credit_periods', 'customer_session_passes', 'sessions',
  'bookings', 'booking_guests', 'gift_cards', 'import_rows', 'import_batches', 'orders', 'store_credit_transactions',
]

/** What the club has before the import: its plans, passes, services, bands, and sessions at the rehearsal's times but one. */
async function club(db: Db): Promise<void> {
  const band = await fixtures.band(db, { price: '20.00' })
  for (const day of [0, 1, 2, 3, 4, 5, 6]) await insert(db, 'band_rules', { band_id: band, day_of_week: day, from_time: '00:00', to_time: '24:00' })
  await fixtures.plan(db, { name: 'Foal - All-Access', level: 'all_access', sessions_included: 4, addons_included: 1, price_monthly: '59.00' })
  await fixtures.plan(db, { name: 'Yearling - All-Access', level: 'all_access', sessions_included: 8, addons_included: 2, price_monthly: '105.00' })
  await fixtures.plan(db, { name: 'Champion - All-Access', level: 'all_access', is_unlimited: true, addons_included: 4, price_monthly: '149.00' })
  await fixtures.passType(db, { name: '5 Session - All-Access', sessions_included: 5 })
  await fixtures.passType(db, { name: '10 Session - All-Access', sessions_included: 10 })
  const open = await fixtures.serviceType(db, { name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6 })
  const hire = await fixtures.serviceType(db, { name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10 })
  await insert(db, 'service_type_price_tiers', { service_type_id: hire, band_id: band, min_people: 1, max_people: 2, price: '90.00' })
  for (const at of ['2027-01-12 11:30', '2027-01-14 08:15', '2027-01-15 18:15']) await fixtures.session(db, { service_type_id: open, start_time: `${at}:00+00`, end_time: `${at.replace(/(\d\d):/, (_, hour: string) => `${String(Number(hour) + 1).padStart(2, '0')}:`)}:00+00`, capacity: 6 })
  await fixtures.session(db, { service_type_id: hire, start_time: '2027-01-14 14:45:00+00', end_time: '2027-01-14 15:45:00+00', type: 'private', capacity: 10 })
  // W114: the club's Saturday 16 January morning, which the rehearsal's 90-minute private hire at 10:00 runs into, and the
  // time 3 January's 17:00 moves to.
  const long = await fixtures.serviceType(db, { name: 'Contrast Therapy - Private 120 min', booking_type: 'private', duration: 120, capacity: 10 })
  for (const at of ['09:30', '10:45']) {
    const end = at === '09:30' ? '10:30' : '11:45'
    await fixtures.session(db, { service_type_id: open, start_time: `2027-01-16 ${at}:00+00`, end_time: `2027-01-16 ${end}:00+00`, capacity: 6 })
    await fixtures.session(db, { service_type_id: hire, start_time: `2027-01-16 ${at}:00+00`, end_time: `2027-01-16 ${end}:00+00`, type: 'private', capacity: 10 })
  }
  await fixtures.session(db, { service_type_id: long, start_time: '2027-01-16 09:30:00+00', end_time: '2027-01-16 11:30:00+00', type: 'private', capacity: 10 })
  await fixtures.session(db, { service_type_id: open, start_time: '2027-01-16 12:00:00+00', end_time: '2027-01-16 13:00:00+00', capacity: 6 })
  await fixtures.session(db, { service_type_id: open, start_time: '2027-01-03 17:30:00+00', end_time: '2027-01-03 18:30:00+00', capacity: 6 })
}
/** W114: Saturday 16 January's sessions, as "HH:MI type status". */
const SATURDAY_SQL = `SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'HH24:MI') || '-' || to_char(s.end_time AT TIME ZONE 'UTC', 'HH24:MI') || ' ' || st.name || ' ' || s.status || ' ' || s.total_booked AS s
  FROM sessions s JOIN service_types st ON st.id = s.service_type_id WHERE (s.start_time AT TIME ZONE 'UTC')::date = '2027-01-16' ORDER BY s.start_time, st.name`

describe('the import, its second run and its undo (the rehearsal set)', () => {
  let t: TestDatabase
  const rows = <R = Record<string, unknown>>(sql: string, params: string[] = []): Promise<R[]> => t.db.query<R>(sql, params)
  const counts = async (): Promise<Record<string, number>> => {
    const out: Record<string, number> = {}
    // eslint-disable-next-line no-restricted-syntax -- test only: the tables are the literals above
    for (const table of TABLES) out[table] = Number((await t.pg.query<{ n: string }>(`SELECT count(*)::text AS n FROM public.${table}`)).rows[0]?.n)
    return out
  }
  const files = readFolder(REHEARSAL)
  const run = () =>
    t.db.transaction(async (tx) => {
      await holdForWriting(tx)
      const facts = await readFacts(tx, files)
      const plan = makePlan(files, facts, randomUUID)
      return { plan, result: await writePlan(tx, plan, { source: files.source, today: facts.today }) }
    })
  const undo = (batch: string, write = true) => t.db.transaction((tx) => undoBatch(tx, batch, { write }))
  const customer = async (n: number): Promise<string> => (await rows<{ id: string }>('SELECT id FROM customers WHERE email = $1', [`wayne+wix${n}@unclebrotherson.com`]))[0]?.id as string
  const bookingOf = async (wix: string) => (await rows('SELECT * FROM bookings WHERE wix_booking_id = $1', [wix]))[0] as Record<string, unknown>

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
    await freezeNow(t.pg, '2026-12-19T22:00:00Z')
  })
  afterAll(() => t.stop())
  beforeEach(async () => {
    await t.pg.exec(`RESET ROLE;
      TRUNCATE public.customers, public.sessions, public.service_types, public.session_bands, public.membership_plans, public.session_pass_types, public.gift_cards, public.email_outbox, public.klaviyo_outbox, public.audit_log, public.import_rows, public.import_batches CASCADE;
      INSERT INTO public.membership_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
      SET ROLE paddock_worker;`)
    await club(t.db)
  })

  it('writes everybody, what they have and what they ticked', async () => {
    const before = await counts()
    const { result } = await run()
    expect(result?.made).toEqual({ customer: 10, membership: 6, pass: 2, session: 2, booking: 8, gift_card: 2 })
    const after = await counts()
    expect(after['customers']).toBe(10)
    expect(after['sessions']).toBe((before['sessions'] ?? 0) + 2)
    expect(after['booking_guests']).toBe(2 + 1 + 1 + 1 + 8 + 2 + 1 + 2)
    expect(await rows("SELECT first_name, last_name, phone, marketing_consent, sms_consent_at IS NOT NULL AS texts, auth_user_id, date_of_birth FROM customers WHERE email = 'wayne+wix1@unclebrotherson.com'")).toEqual([
      { first_name: 'Wanda', last_name: 'Foal', phone: '+447700900101', marketing_consent: true, texts: true, auth_user_id: null, date_of_birth: null },
    ])
    expect(await rows("SELECT last_name, phone FROM customers WHERE email = 'wayne+wix6@unclebrotherson.com'")).toEqual([{ last_name: 'Tilly-Newer', phone: '+447700900106' }])
    expect(await rows("SELECT action, details->>'note' AS note, count(*)::int AS n FROM audit_log WHERE action LIKE 'customer.%consent' GROUP BY 1, 2 ORDER BY 1")).toEqual([
      { action: 'customer.marketing_consent', note: 'Imported from Wix: subscribed', n: 6 },
      { action: 'customer.sms_consent', note: 'Imported from Wix: subscribed', n: 1 },
    ])
  })

  it('W123: a "Women\'s Only" or "Silent session" booking joins the labelled session at its time: no one-off, no overlap', async () => {
    const tuesday = (startUTC: string) => startUTC.startsWith('2027-01-12T11:30')
    const there = files.bookings.filter((one: { startUTC: string }) => tuesday(one.startUTC)).length
    expect(there).toBeGreaterThan(0)
    for (const [title, label] of [["Women's Only Session - 60 Minute", 'Women Only'], ['Silent Session - 60 Minute', 'Silent']] as const) {
      const titled = { ...files, bookings: files.bookings.map((one: { startUTC: string }) => (tuesday(one.startUTC) ? { ...one, title } : one)) }
      const planned = async () => makePlan(titled, await readFacts(t.db, titled), randomUUID)
      const plain = await planned()
      const [session] = await rows<{ id: string }>("UPDATE sessions SET label = $1 WHERE start_time = '2027-01-12 11:30+00' RETURNING id", [label])
      const plan = await planned()
      const on = plan.bookings.filter((one: { session_id: string }) => one.session_id === session?.id)
      expect([on.length, on.filter((one: { wix_overlap: boolean }) => one.wix_overlap).length]).toEqual([there, 0])
      expect(plan.sessions.filter((one: { start_time: string }) => one.start_time.startsWith('2027-01-12'))).toEqual([])
      expect([plan.bookings.length, plan.sessions.length]).toEqual([plain.bookings.length, plain.sessions.length])
    }
  })

  it('owes no email and tells Klaviyo nothing, and both know so', async () => {
    await run()
    expect(await rows('SELECT 1 FROM klaviyo_outbox')).toEqual([])
    expect(await rows('SELECT 1 FROM email_outbox WHERE num_nonnulls(sent_at, skipped_reason, given_up_at) = 0')).toEqual([])
    // The four in the Herd joined it on Wix: the email that says so is ended, not left for the schedule to find.
    expect(await rows('SELECT kind, skipped_reason, count(*)::int AS n FROM email_outbox GROUP BY 1, 2')).toEqual([{ kind: 'herd_joined', skipped_reason: 'so_on_wix', n: 4 }])
    expect(await rows('SELECT count(*)::int AS n FROM customers c JOIN klaviyo_people k ON k.customer_id = c.id AND k.email = c.email AND k.subscribed = c.marketing_consent')).toEqual([{ n: 10 }])
  })

  it('memberships: the plan, the paid month with what is left of it, no card and no subscription', async () => {
    await run()
    const found = await rows(
      `SELECT right(m.wix_order_id, 3) AS wix, p.name, m.subscription_status AS status, m.start_date::text, m.next_renewal_date::text AS renewal, m.cancel_effective_date::text AS last_day,
              m.stripe_subscription_id AS sub, m.is_herd, m.addon_credits_remaining AS addons, cp.period_start::text AS f, cp.period_end::text AS t, cp.credits_allocated AS left_, cp.is_unlimited AS u
         FROM customer_memberships m JOIN membership_plans p ON p.id = m.plan_id JOIN membership_credit_periods cp ON cp.membership_id = m.id ORDER BY 1`
    )
    const base = { status: 'active', sub: null, last_day: null, u: false }
    expect(found).toEqual([
      { ...base, wix: '001', name: 'Foal - All-Access', start_date: '2026-03-28', renewal: '2026-12-28', is_herd: true, addons: 1, f: '2026-11-28', t: '2026-12-27', left_: 2 },
      { ...base, wix: '002', name: 'Yearling - All-Access', start_date: '2026-10-05', renewal: '2027-01-05', is_herd: false, addons: 0, f: '2026-12-05', t: '2027-01-04', left_: 5 },
      { ...base, wix: '003', name: 'Champion - All-Access', start_date: '2025-05-31', renewal: '2026-12-31', is_herd: true, addons: 4, f: '2026-11-30', t: '2026-12-30', left_: 0, u: true },
      { ...base, wix: '004', name: 'Foal - All-Access', start_date: '2026-02-28', renewal: '2027-01-11', last_day: '2027-01-10', is_herd: true, addons: 1, f: '2026-12-11', t: '2027-01-10', left_: 1 },
      { ...base, wix: '005', name: 'Foal - All-Access', start_date: '2026-06-15', renewal: '2026-12-15', is_herd: true, addons: 1, f: '2026-11-15', t: '2026-12-14', left_: 3 },
      { ...base, wix: '006', name: 'Foal - All-Access', start_date: '2026-08-20', renewal: '2027-01-20', is_herd: false, addons: 0, f: '2026-12-19', t: '2027-01-19', left_: 4 },
    ])
  })

  it('the hourly job and the Herd’s nightly one leave what was imported as it is', async () => {
    await run()
    const now = () => rows('SELECT membership_id, period_start::text, period_end::text, credits_allocated FROM membership_credit_periods ORDER BY 1, 2')
    const before = await now()
    const herd = await rows('SELECT id, is_herd, addon_credits_remaining FROM customer_memberships ORDER BY id')
    await t.pg.exec('RESET ROLE; SELECT public.allocate_membership_credit_periods(); SELECT public.refresh_herd_flags(); SET ROLE paddock_worker;')
    expect((await now()).filter((row) => before.some((one) => one['membership_id'] === row['membership_id'] && one['period_start'] === row['period_start']))).toEqual(before)
    expect(await rows('SELECT id, is_herd, addon_credits_remaining FROM customer_memberships ORDER BY id')).toEqual(herd)
  })

  it('passes, and gift cards with their own codes, already delivered', async () => {
    await run()
    expect(await rows('SELECT t.name, p.sessions_remaining, p.expiry_date::text, p.purchase_date::text FROM customer_session_passes p JOIN session_pass_types t ON t.id = p.pass_type_id ORDER BY p.expiry_date DESC')).toEqual([
      { name: '5 Session - All-Access', sessions_remaining: 3, expiry_date: '2027-05-11', purchase_date: '2026-11-11' },
      { name: '5 Session - All-Access', sessions_remaining: 1, expiry_date: '2027-01-15', purchase_date: '2026-12-15' },
    ])
    expect(await rows('SELECT g.code, g.original_value::text, g.remaining_balance::text, g.expiry_date::text, g.recipient_email, c.email AS buyer, g.fulfillment_method, g.voided FROM gift_cards g LEFT JOIN customers c ON c.id = g.purchaser_id ORDER BY g.code DESC')).toEqual([
      { code: 'WXRH-7K2M-QP4T-9DZN', original_value: '40.00', remaining_balance: '25.50', expiry_date: '2027-06-30', recipient_email: 'wayne+wix9@unclebrotherson.com', buyer: 'wayne+wix8@unclebrotherson.com', fulfillment_method: 'digital', voided: false },
      { code: 'WXRH-3B8V-LN6C-5HJE', original_value: '30.00', remaining_balance: '30.00', expiry_date: '2099-12-31', recipient_email: null, buyer: 'wayne+wix10@unclebrotherson.com', fulfillment_method: 'digital', voided: false },
    ])
  })

  it('bookings: the session filled, every place signed, the unpaid one owing', async () => {
    await run()
    expect(await bookingOf('aaaa0001')).toMatchObject({ status: 'confirmed', party_size: 2, price_paid: '0.00', paid_elsewhere: 'Paid on Wix', redemption_source: 'paid', credit_period_id: null })
    expect(await bookingOf('aaaa0002')).toMatchObject({ paid_elsewhere: 'Paid on Wix with a membership', redeemed_membership_id: null, credit_period_id: null })
    expect(await bookingOf('aaaa0003')).toMatchObject({ status: 'payment_needed', party_size: 1, payment_due_by: null, paid_elsewhere: 'Not paid on Wix' })
    expect(await rows("SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'DD HH24:MI') AS at, s.total_booked AS booked FROM sessions s WHERE s.start_time BETWEEN '2027-01-12' AND '2027-01-16' ORDER BY s.start_time")).toEqual([
      { at: '12 11:30', booked: 4 },
      { at: '13 06:20', booked: 1 },
      { at: '14 08:15', booked: 1 },
      { at: '14 14:45', booked: 10 },
      { at: '15 18:15', booked: 8 },
    ])
    expect(await rows("SELECT guest_name, guest_type, guest_email, waiver_accepted, waiver_version, waiver_method, unit_price::text FROM booking_guests g JOIN bookings b ON b.id = g.booking_id WHERE b.wix_booking_id IN ('aaaa0001', 'aaaa0003') ORDER BY b.wix_booking_id, g.created_at")).toEqual([
      { guest_name: 'Five Fiona', guest_type: 'account_holder', guest_email: null, waiver_accepted: true, waiver_version: 'Wix', waiver_method: null, unit_price: '0.00' },
      { guest_name: 'Guest 1', guest_type: 'additional_guest', guest_email: null, waiver_accepted: true, waiver_version: 'Wix', waiver_method: null, unit_price: '0.00' },
      { guest_name: 'Two Theo', guest_type: 'account_holder', guest_email: null, waiver_accepted: true, waiver_version: 'Wix', waiver_method: null, unit_price: '90.00' },
    ])
    // Somebody Wix has no name for is still called something on the day's list.
    expect(await rows("SELECT guest_name FROM booking_guests g JOIN bookings b ON b.id = g.booking_id WHERE b.wix_booking_id = 'aaaa0006' ORDER BY g.created_at LIMIT 1")).toEqual([{ guest_name: 'No name on Wix' }])
  })

  it.each(['the customer', 'staff'])('W110b: a booking whose file says what Wix took, cancelled by %s more than 24 hours ahead, gives that amount as store credit and never to a card', async (who) => {
    await run()
    const booking = await bookingOf('aaaa0008')
    expect(booking).toMatchObject({ status: 'confirmed', party_size: 2, price_paid: '35.00', paid_elsewhere: 'Paid on Wix' })
    expect(await rows('SELECT unit_price::text FROM booking_guests WHERE booking_id = $1::uuid', [booking['id'] as string])).toEqual([{ unit_price: '17.50' }, { unit_price: '17.50' }])
    const id = booking['id'] as string
    const holder = await customer(6)
    if (who === 'staff') {
      expect(await quoteCancel(t.db, 'cancel', id, [])).toMatchObject({ refund: 35, owed: 0, parts: { card: 0, storeCredit: 35 }, cardRefundAvailable: false, insideTwentyFourHours: false, blocked: null })
      const jo = await insert(t.db, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w110b@example.com', can_issue_refunds: true })
      const answer = await cancelAndRefund(t.db, id, { refundMethod: 'credit', addonLineIds: [], confirmed: { refund: 35, addonsRefund: 0 } }, { actor: { type: 'staff', id: jo }, requestId: randomUUID(), canIssueRefunds: true })
      expect(answer).toMatchObject({ cancelled: true, cardRefundedAmount: 0, storeCreditRefundedAmount: 35 })
    } else {
      expect((await quoteCancelForCustomer(t.db, id, holder)).quote).toMatchObject({ refund: 35, blocked: null })
      expect((await cancelForCustomer(t.db, id, { id: holder, total: 35 }, randomUUID())).storeCreditRefunded).toBe(35)
    }
    expect((await bookingOf('aaaa0008'))['status']).toBe('cancelled')
    expect(await rows('SELECT amount::text, reason FROM store_credit_transactions WHERE customer_id = $1::uuid', [holder])).toEqual([{ amount: '35.00', reason: 'refund' }])
    expect(await rows('SELECT store_credit_balance::text AS balance FROM customers WHERE id = $1::uuid', [holder])).toEqual([{ balance: '35.00' }])
    // Only its own two places are given back.
    expect(await rows('SELECT total_booked FROM sessions WHERE id = $1::uuid', [booking['session_id'] as string])).toEqual([{ total_booked: 2 }])
  })

  it('W110b: with the Wix emails off nothing imported ends and no booking changes, however many payment dates pass; turned on, the three days start for those with no card', async () => {
    await t.db.query('INSERT INTO email_settings (id) VALUES (true) ON CONFLICT (id) DO UPDATE SET wix_emails = false')
    await run()
    // The member whose payment was due on 15 December, before the import, has used a credit here for a session in January.
    const [late] = await rows<{ id: string }>("SELECT id FROM customer_memberships WHERE wix_order_id LIKE '%a005'")
    const session = (await rows<{ id: string }>("SELECT id FROM sessions WHERE start_time = '2027-01-12 11:30+00'"))[0]?.id as string
    const credit = await fixtures.booking(t.db, { customer_id: await customer(5), session_id: session, party_size: 1, start_time: '2027-01-12 11:30+00', end_time: '2027-01-12 12:30+00', redemption_source: 'membership_credit', redeemed_membership_id: late?.id })
    const statuses = async () => Object.fromEntries((await rows<{ wix: string; status: string }>('SELECT right(wix_order_id, 1) AS wix, subscription_status AS status FROM customer_memberships ORDER BY 1')).map((one) => [one.wix, one.status]))
    const all = async () => [await rows('SELECT id, subscription_status, cancel_effective_date::text, next_renewal_date::text FROM customer_memberships ORDER BY id'), await rows('SELECT id, status, payment_due_by FROM bookings ORDER BY id')]
    const before = await all()
    const stripe = new FakeStripe()
    const check = () => reconcile(t.db, stripe, { actor: { type: 'system', id: null }, requestId: randomUUID(), maxItems: 50, budgetMs: 60_000 })
    try {
      for (const moment of ['2026-12-19T22:05:00Z', '2026-12-23T12:00:00Z', '2027-01-05T13:00:00Z']) {
        await freezeNow(t.pg, moment)
        await check()
        expect(await all(), moment).toEqual(before)
      }
      expect(await rows("SELECT 1 FROM audit_log WHERE action LIKE 'membership.%' AND action <> 'membership.imported'")).toEqual([])
      expect(stripe.calls.filter((call) => call.method.startsWith('subscriptions.'))).toEqual([])

      await t.db.query('UPDATE email_settings SET wix_emails = true')
      await check()
      // Paid to a day still ahead: 4 is cancelling on the 10th, and 6 next pays on the 20th.
      expect(await statuses()).toEqual({ 1: 'past_due', 2: 'past_due', 3: 'past_due', 4: 'active', 5: 'past_due', 6: 'active' })
      expect(await rows('SELECT status FROM bookings WHERE id = $1::uuid', [credit])).toEqual([{ status: 'payment_needed' }])
    } finally {
      await freezeNow(t.pg, '2026-12-19T22:00:00Z')
    }
  })

  it('W114: a 90-minute private hire gets its own session of 90 minutes, and every session it runs into is closed', async () => {
    const saturday = await rows(SATURDAY_SQL)
    const { plan } = await run()
    expect(await rows(SATURDAY_SQL)).toEqual([
      { s: '09:30-10:30 Contrast Therapy blocked 0' },
      { s: '09:30-11:30 Contrast Therapy - Private 120 min blocked 0' },
      { s: '09:30-10:30 Contrast Therapy - Private 60 min blocked 0' },
      { s: '10:00-11:30 Contrast Therapy - Private 60 min open 10' },
      { s: '10:45-11:45 Contrast Therapy blocked 0' },
      { s: '10:45-11:45 Contrast Therapy - Private 60 min blocked 0' },
      { s: '12:00-13:00 Contrast Therapy open 0' },
    ])
    expect(await rows("SELECT DISTINCT blocked_reason, blocked_by FROM sessions WHERE status = 'blocked'")).toEqual([{ blocked_reason: 'Wix 90-minute session, 10:00 to 11:30', blocked_by: null }])
    expect(await bookingOf('aaaa0009')).toMatchObject({ status: 'confirmed', party_size: 1, paid_elsewhere: 'Paid on Wix', wix_overlap: false })
    expect(await rows("SELECT to_char(start_time AT TIME ZONE 'UTC', 'HH24:MI') || '-' || to_char(end_time AT TIME ZONE 'UTC', 'HH24:MI') AS at FROM bookings WHERE wix_booking_id = 'aaaa0009'")).toEqual([{ at: '10:00-11:30' }])
    expect(plan.notes.filter((one: { why: string }) => one.why === 'session_closed')).toHaveLength(5)
    expect(await rows("SELECT action, count(*)::int AS n FROM audit_log WHERE action = 'session.blocked' GROUP BY 1")).toEqual([{ action: 'session.blocked', n: 5 }])

    // The undo's dry run says so, changes nothing; the undo opens all five again, as they were.
    const batch = (await rows<{ id: string }>('SELECT id FROM import_batches'))[0]?.id as string
    expect((await undo(batch, false)).restored).toEqual({ reopened: 5, shortened: 0 })
    expect(await rows("SELECT count(*)::int AS n FROM sessions WHERE status = 'blocked'")).toEqual([{ n: 5 }])
    await undo(batch)
    expect(await rows(SATURDAY_SQL)).toEqual(saturday)
    expect(await rows('SELECT blocked_reason FROM sessions WHERE blocked_reason IS NOT NULL')).toEqual([])
  })

  it('W114: what has somebody on it is never closed, and is listed; a session staff blocked themselves since stays blocked after the undo', async () => {
    const [nine] = await rows<{ id: string }>("SELECT s.id FROM sessions s JOIN service_types st ON st.id = s.service_type_id WHERE st.name = 'Contrast Therapy' AND s.start_time = '2027-01-16 09:30+00'")
    await fixtures.booking(t.db, { customer_id: await fixtures.customer(t.db), session_id: nine?.id, party_size: 1, start_time: '2027-01-16 09:30+00', end_time: '2027-01-16 10:30+00' })
    await t.db.query('UPDATE sessions SET total_booked = 1 WHERE id = $1::uuid', [nine?.id as string])
    const { plan, result } = await run()
    expect(plan.notes.filter((one: { why: string }) => one.why === 'left_open_has_a_booking')).toEqual([expect.objectContaining({ id: 'aaaa0009', service: 'Contrast Therapy', start: '2027-01-16T09:30' })])
    expect((await rows(SATURDAY_SQL))[0]).toEqual({ s: '09:30-10:30 Contrast Therapy open 1' })
    // Its booking overlaps the one already there, which the database lets in only as Wix's.
    expect(await bookingOf('aaaa0009')).toMatchObject({ wix_overlap: true })
    // Both 10:45s, public and private.
    await t.db.query("UPDATE sessions SET blocked_reason = 'Staff training' WHERE status = 'blocked' AND start_time = '2027-01-16 10:45+00'")
    expect((await undo(result?.batchId as string)).restored).toEqual({ reopened: 2, shortened: 0 })
    expect(await rows("SELECT blocked_reason, count(*)::int AS n FROM sessions WHERE status = 'blocked' GROUP BY 1")).toEqual([{ blocked_reason: 'Staff training', n: 2 }])
  })

  it('W114: a club session of the same type at that time, with nobody on it, is made into the 90-minute one; the undo gives it its hour back', async () => {
    const hire = (await rows<{ id: string }>("SELECT id FROM service_types WHERE name = 'Contrast Therapy - Private 60 min'"))[0]?.id
    const club = await fixtures.session(t.db, { service_type_id: hire, start_time: '2027-01-16 10:00:00+00', end_time: '2027-01-16 11:00:00+00', type: 'private', capacity: 10 })
    const { plan, result } = await run()
    expect(plan.sessions.map((one: { start_time: string }) => one.start_time)).toEqual(['2027-01-13T06:20:00.000Z'])
    expect(await bookingOf('aaaa0009')).toMatchObject({ session_id: club })
    expect(await rows("SELECT to_char(end_time AT TIME ZONE 'UTC', 'HH24:MI') AS ends, capacity, total_booked FROM sessions WHERE id = $1::uuid", [club])).toEqual([{ ends: '11:30', capacity: 10, total_booked: 10 }])
    expect(await rows("SELECT count(*)::int AS n FROM sessions WHERE status = 'blocked'")).toEqual([{ n: 5 }])
    const out = await undo(result?.batchId as string)
    expect(out.restored).toEqual({ reopened: 5, shortened: 1 })
    expect(out.removed).toMatchObject({ session: 1 })
    expect(await rows("SELECT to_char(end_time AT TIME ZONE 'UTC', 'HH24:MI') AS ends, capacity, total_booked, status FROM sessions WHERE id = $1::uuid", [club])).toEqual([{ ends: '11:00', capacity: 10, total_booked: 0, status: 'open' }])
  })

  it('W114: a booking at a time that goes is moved, and its row says from when; the import owes no email itself', async () => {
    const { result } = await run()
    const booking = await bookingOf('aaaa0010')
    expect(await rows("SELECT to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS at, s.total_booked FROM sessions s WHERE s.id = $1::uuid", [booking['session_id'] as string])).toEqual([{ at: '2027-01-03 17:30', total_booked: 2 }])
    expect(await rows("SELECT details FROM import_rows WHERE kind = 'booking' AND wix_id = 'aaaa0010'")).toEqual([{ details: { movedFrom: '2027-01-03T17:00', to: booking['session_id'] } }])
    expect(await rows("SELECT details->>'movedFrom' AS moved FROM audit_log WHERE action = 'booking.imported' AND entity_id = $1", [booking['id'] as string])).toEqual([{ moved: '2027-01-03T17:00' }])
    expect(await rows("SELECT 1 FROM email_outbox WHERE kind = 'booking_moved'")).toEqual([])
    expect((await undo(result?.batchId as string)).removed).toMatchObject({ booking: 8 })
  })

  it('run again, it changes nothing, nor makes a batch', async () => {
    await run()
    const before = await counts()
    const all = async () => JSON.stringify([await rows('SELECT * FROM customers ORDER BY id'), await rows('SELECT * FROM bookings ORDER BY id'), await rows('SELECT * FROM customer_memberships ORDER BY id'), await rows('SELECT * FROM sessions ORDER BY id'), await rows('SELECT * FROM gift_cards ORDER BY id')])
    const was = await all()
    const second = await run()
    expect(second.result).toBeNull()
    expect(second.plan.counts).toMatchObject({ customersNew: 0, customersAlreadyImported: 10, alreadyImported: { membership: 6, pass: 2, booking: 8, gift_card: 2 } })
    expect(await counts()).toEqual(before)
    expect(await all()).toBe(was)
  })

  it('run again after a customer changed their address or a booking was cancelled, it brings neither back', async () => {
    await run()
    await t.db.query("UPDATE customers SET email = 'moved@example.com' WHERE email = 'wayne+wix8@unclebrotherson.com'")
    await t.db.query("UPDATE bookings SET status = 'cancelled' WHERE wix_booking_id = 'aaaa0001'")
    expect((await run()).result).toBeNull()
  })

  it('the undo takes out that batch and nothing else, a matched customer and an earlier batch left as they were', async () => {
    const regular = await fixtures.customer(t.db, { first_name: 'Regular', email: 'wayne+wix10@unclebrotherson.com', marketing_consent: false })
    const session = (await rows<{ id: string }>("SELECT id FROM sessions WHERE start_time = '2027-01-12 11:30+00'"))[0]?.id
    await fixtures.booking(t.db, { customer_id: regular, session_id: session, party_size: 1, start_time: '2027-01-12 11:30+00', end_time: '2027-01-12 12:30+00' })
    await t.db.query('UPDATE sessions SET total_booked = 1 WHERE id = $1::uuid', [session as string])
    const before = await counts()
    const sessionsBefore = await rows('SELECT id, total_booked, status FROM sessions ORDER BY id')
    const { result } = await run()
    expect(result?.matched).toBe(1)
    expect(await rows('SELECT first_name, marketing_consent FROM customers WHERE id = $1::uuid', [regular])).toEqual([{ first_name: 'Regular', marketing_consent: false }])

    const batch = result?.batchId as string
    const dry = await undo(batch, false)
    expect(dry.removed).toMatchObject({ gift_card: 2, booking: 8, pass: 2, membership: 6 })
    expect((await counts())['bookings']).toBe((before['bookings'] ?? 0) + 8)

    const out = await undo(batch)
    expect(out).toMatchObject({ removed: { gift_card: 2, booking: 8, pass: 2, membership: 6, session: 2, customer: 9 }, restored: { reopened: 5, shortened: 0 }, kept: [] })
    // The three rows an email would have been owed for stay, ended and with no address: the Worker's role can't delete there.
    expect(await counts()).toEqual({ ...before, import_batches: 1, email_outbox: expect.any(Number) as number })
    expect(await rows('SELECT 1 FROM email_outbox WHERE recipient IS NOT NULL OR skipped_reason IS NULL')).toEqual([])
    expect(await rows('SELECT id, total_booked, status FROM sessions ORDER BY id')).toEqual(sessionsBefore)
    expect(await rows('SELECT undone_at IS NOT NULL AS undone FROM import_batches')).toEqual([{ undone: true }])
    // And the real thing can follow it.
    expect((await run()).result?.made).toEqual({ customer: 9, membership: 6, pass: 2, session: 2, booking: 8, gift_card: 2 })
  })

  it('the undo keeps, and names, what has been used here since', async () => {
    const { result } = await run()
    const holder = await customer(1)
    await t.db.query("UPDATE customer_memberships SET stripe_subscription_id = 'sub_1' WHERE customer_id = $1::uuid", [holder])
    await t.db.query("UPDATE gift_cards SET remaining_balance = 20 WHERE code = 'WXRH-3B8V-LN6C-5HJE'")
    // Somebody else has since booked the one-off session it made.
    const session = (await bookingOf('aaaa0005'))['session_id'] as string
    await fixtures.booking(t.db, { customer_id: await fixtures.customer(t.db), session_id: session, party_size: 1, start_time: '2027-01-13 06:20+00', end_time: '2027-01-13 07:20+00' })
    const out = await undo(result?.batchId as string)
    expect(out.kept.map((row) => row.kind)).toEqual(['gift_card', 'membership', 'session', 'customer', 'customer'])
    expect(out.removed).toEqual({ gift_card: 1, booking: 8, pass: 2, membership: 5, session: 1, customer: 8 })
    expect(await rows('SELECT total_booked FROM sessions WHERE id = $1::uuid', [session])).toEqual([{ total_booked: 0 }])
    expect(await rows('SELECT undone_at FROM import_batches')).toEqual([{ undone_at: null }])
  })

  it.each([
    ['a real customer who has signed in since is kept', 'wix', 9],
    ['in the rehearsal, signing in is part of it, and they go', 'rehearsal', 10],
  ])('%s', async (_name, source, removed) => {
    const { result } = await run()
    const login = randomUUID()
    await t.pg.exec(`RESET ROLE; UPDATE public.import_batches SET source = '${source}'; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
    // The one with a paused plan: nothing else of theirs was imported.
    await t.db.query("UPDATE customers SET auth_user_id = $1::uuid WHERE email = 'wayne+wix7@unclebrotherson.com'", [login])
    const out = await undo(result?.batchId as string)
    expect(out.removed).toMatchObject({ customer: removed })
    expect(out.kept.map((row) => row.kind)).toEqual(removed === 10 ? [] : ['customer'])
  })

  it('an email still owed about what it takes out is ended, with no address left on it; one that went stays sent', async () => {
    const { result } = await run()
    const [first, second] = await rows<{ id: string }>('SELECT id FROM customer_memberships ORDER BY wix_order_id LIMIT 2')
    const owe = (id: string | undefined, sent: string) => t.db.query(`INSERT INTO email_outbox (key, kind, subject_id, recipient, sent_at) VALUES ('wix_membership:' || $1::text, 'wix_membership', $1::uuid, 'wayne+wix1@unclebrotherson.com', $2::text::timestamptz)`, [id as string, sent || null])
    await owe(first?.id, '')
    await owe(second?.id, '2026-12-19T22:00:00Z')
    await undo(result?.batchId as string)
    expect(await rows("SELECT skipped_reason, sent_at IS NOT NULL AS sent, recipient FROM email_outbox WHERE kind = 'wix_membership' ORDER BY sent_at NULLS FIRST")).toEqual([
      { skipped_reason: 'import_undone', sent: false, recipient: null },
      { skipped_reason: null, sent: true, recipient: null },
    ])
  })

  it('a booking cancelled here gives no place back twice', async () => {
    const { result } = await run()
    const booking = await bookingOf('aaaa0001')
    await t.db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1::uuid", [booking['id'] as string])
    // Its own two are given back already; three others stand there, and aaaa0008's two, which go with the batch.
    await t.db.query('UPDATE sessions SET total_booked = 5 WHERE id = $1::uuid', [booking['session_id'] as string])
    await undo(result?.batchId as string)
    expect(await rows('SELECT total_booked FROM sessions WHERE id = $1::uuid', [booking['session_id'] as string])).toEqual([{ total_booked: 3 }])
  })
})

describe('the tool itself, on real Postgres', () => {
  let pg: RealPostgres
  let url: string
  const tool = promisify(execFile)
  const run = (...args: string[]) => tool(process.execPath, [TOOL, ...args], { env: { ...process.env, IMPORT_DATABASE_URL: url } })

  beforeAll(async () => {
    pg = await startRealPostgres()
    url = pg.workerUrl
    const db = pg.connect()
    await club(db)
    await db.close()
  }, 120_000)
  afterAll(() => pg.stop())

  it('a dry run writes nothing; the real run and the undo say what they did; nothing personal is printed', async () => {
    const dry = await run(REHEARSAL)
    expect(dry.stdout).toContain('# Wix import: dry run (nothing written)')
    expect(Number((await pg.admin`SELECT count(*)::int AS n FROM public.customers`)[0]?.['n'])).toBe(0)

    const real = await run(REHEARSAL, '--write')
    const batch = /Batch: ([0-9a-f-]{36})/.exec(real.stdout)?.[1] as string
    expect(Number((await pg.admin`SELECT count(*)::int AS n FROM public.customers`)[0]?.['n'])).toBe(10)
    expect((await run(REHEARSAL, '--write')).stdout).toContain('Nothing was new, so nothing was written.')

    const undone = await run('--undo', batch, '--write')
    expect(undone.stdout).toContain('- Customers: 10')
    expect(undone.stdout).toContain('used here since (0)')
    expect(Number((await pg.admin`SELECT count(*)::int AS n FROM public.customers`)[0]?.['n'])).toBe(0)
    for (const text of [dry.stdout, real.stdout, undone.stdout]) for (const secret of ['@', 'Wanda', '7700900', 'WXRH', 'QP4T']) expect(text).not.toContain(secret)
  }, 60_000)

  it('refuses what it doesn’t know, and says so without a value', async () => {
    await expect(run()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Give a folder of Wix files') as string })
    await expect(run('--undo', randomUUID(), '--write')).rejects.toMatchObject({ stderr: 'Stopped: There is no import with that id.\n' })
  })
})
