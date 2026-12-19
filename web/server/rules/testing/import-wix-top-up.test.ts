import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { holdForWriting, readFacts, undoBatch, writePlan } from '../../../../scripts/import-wix/database.mjs'
import { readFolder } from '../../../../scripts/import-wix/files.mjs'
import { makePlan } from '../../../../scripts/import-wix/plan.mjs'
import { reportOf } from '../../../../scripts/import-wix/report.mjs'
import { readHere, takeOutChanged, topUpPlan, topUpReportOf } from '../../../../scripts/import-wix/top-up.mjs'
import { fixtures, freezeNow, insert, startTestDatabase, type TestDatabase } from './database'
import { club } from './import-wix-club'
import { startRealPostgres, type RealPostgres } from './real-postgres'

// Brief W125: the top-up, the second import of what Wix made or changed after the main one read it. The main import here is
// the rehearsal set, at 10pm on 19 December; the top-up is at 00:20 on the 20th.

const REHEARSAL = path.resolve(__dirname, '../../../../scripts/import-wix/rehearsal')
const TOOL = path.resolve(__dirname, '../../../../scripts/import-wix/index.mjs')
const MAIN_AT = '2026-12-19T22:00:00Z'
const TOP_UP_AT = '2026-12-20T00:20:00Z'

type Row = Record<string, string>
type Files = ReturnType<typeof readFolder>
const main = readFolder(REHEARSAL)
const email = (n: number) => `wayne+wix${n}@unclebrotherson.com`
const order = (last3: string): Row => main.orders.find((one: Row) => one['orderId']?.endsWith(last3)) as Row
const bookingRow = (key: string): Row => main.bookings.find((one: { key: string }) => one.key === key) as unknown as Row
const card = (n: number): Row => main.giftCards[n] as unknown as Row
const aBooking = (key: string, more: Row = {}): Row => ({ ...bookingRow('aaaa0008'), key, id: key, email: email(7), people: '1', amount: '20.00', startUTC: '2027-01-14T08:15', created: '2026-12-19', ...more })
/** A pull made after midnight: every current plan as it was unless `orders` says otherwise, and only the changed of the rest. */
const pull = (more: { orders?: Row[]; plus?: Row[]; bookings?: Row[]; giftCards?: Row[]; contacts?: Row[] } = {}): Files =>
  ({
    ...main,
    contacts: more.contacts ?? [],
    orders: [...main.orders.map((one: Row) => more.orders?.find((other) => other['orderId'] === one['orderId']) ?? one), ...(more.plus ?? [])],
    bookings: more.bookings ?? [],
    giftCards: more.giftCards ?? [],
  }) as unknown as Files

describe('the top-up', () => {
  let t: TestDatabase
  const rows = <R = Record<string, unknown>>(sql: string, params: string[] = []): Promise<R[]> => t.db.query<R>(sql, params)
  const mainRun = () =>
    t.db.transaction(async (tx) => {
      await holdForWriting(tx)
      const facts = await readFacts(tx, main)
      return writePlan(tx, makePlan(main, facts, randomUUID), { source: main.source, today: facts.today })
    })
  const topUp = (files: Files, { write = true, many = false } = {}) =>
    t.db.transaction(async (tx) => {
      if (write) await holdForWriting(tx)
      const facts = await readFacts(tx, files)
      const here = await readHere(tx, { hold: write })
      const { plan, changes } = topUpPlan(files, facts, here, randomUUID, { many })
      if (write) await takeOutChanged(tx, changes)
      const result = write ? await writePlan(tx, plan, { source: files.source, today: facts.today }) : null
      return { plan, changes, result, report: topUpReportOf({ plan, changes }, write) + reportOf({ plan, files, facts, mode: 'top-up', result }) }
    })
  const left = (changes: { left: Array<{ why: string; id: string }> }) => changes.left.map((one) => `${one.id.slice(-8)} ${one.why}`)
  const bookingOf = async (wix: string) => (await rows('SELECT * FROM bookings WHERE wix_booking_id = $1', [wix]))[0] as Record<string, unknown>
  const at = async (start: string) => (await rows<{ booked: number }>('SELECT s.total_booked AS booked FROM sessions s JOIN service_types st ON st.id = s.service_type_id WHERE s.start_time = $1::text::timestamptz ORDER BY st.name', [`${start}+00`])).map((one) => one.booked)
  const membershipOf = async (last3: string) =>
    (
      await rows(
        `SELECT m.id, m.next_renewal_date::text AS renewal, m.credits_from::text AS credits_from, m.cancel_effective_date::text AS last_day,
                (SELECT json_agg(json_build_array(p.period_start, p.period_end, p.credits_allocated) ORDER BY p.period_start) FROM membership_credit_periods p WHERE p.membership_id = m.id) AS periods
           FROM customer_memberships m WHERE m.wix_order_id LIKE '%' || $1`,
        [last3]
      )
    )[0] as { id: string; renewal: string; credits_from: string; last_day: string | null; periods: unknown[] }
  const TABLES = ['customers', 'customer_memberships', 'membership_credit_periods', 'customer_session_passes', 'sessions', 'bookings', 'booking_guests', 'gift_cards', 'import_rows', 'import_batches', 'email_outbox', 'audit_log']
  const everything = async () => {
    const out: string[] = []
    // eslint-disable-next-line no-restricted-syntax -- test only: the tables are the literals above
    for (const table of TABLES) out.push((await t.pg.query<{ all: string }>(`SELECT COALESCE(string_agg(x::text, '|' ORDER BY x::text), '') AS all FROM public.${table} x`)).rows[0]?.all ?? '')
    return out.join('\n')
  }
  const staffDid = async (type: string, id: string) => insert(t.db, 'audit_log', { actor_type: 'staff', actor_id: 'someone', action: 'x.y', entity_type: type, entity_id: id, details: '{}' })

  beforeAll(async () => {
    t = await startTestDatabase({ schema: 'live' })
  })
  afterAll(() => t.stop())
  beforeEach(async () => {
    await freezeNow(t.pg, MAIN_AT)
    await t.pg.exec(`RESET ROLE;
      TRUNCATE public.customers, public.sessions, public.service_types, public.session_bands, public.membership_plans, public.session_pass_types, public.gift_cards, public.email_outbox, public.klaviyo_outbox, public.audit_log, public.import_rows, public.import_batches CASCADE;
      INSERT INTO public.membership_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
      SET ROLE paddock_worker;`)
    await club(t.db)
    await mainRun()
    await freezeNow(t.pg, TOP_UP_AT)
  })

  it('nothing changed on Wix: nothing is written, whether the pull is small or the whole files again', async () => {
    const before = await everything()
    for (const files of [pull(), main]) {
      const { result, changes } = await topUp(files)
      expect(result).toBeNull()
      expect([changes.replace, changes.remove, changes.left.map((one) => one.why)]).toEqual([[], [], []])
    }
    expect(await everything()).toBe(before)
  })

  it('adds what is new: a customer, a booking, a membership, a pass and a gift card, and touches nothing else', async () => {
    const was = await rows('SELECT id, updated_at FROM bookings ORDER BY id')
    const { result, report } = await topUp(
      pull({
        contacts: [{ firstName: 'New', lastName: 'Nell', email: email(11), phone: '07700 900111', created: '2026-12-19 22:40', news: 'Subscribed', texts: '' }],
        plus: [
          { ...order('a001'), orderId: 'new-order-1', email: email(11), created: '2026-12-19', start: '2026-12-19', nextPayment: '2027-01-19', sessionsLeft: '4' },
          { ...order('a008'), orderId: 'new-order-2', email: email(5), created: '2026-12-19', start: '2026-12-19', end: '2027-06-19', sessionsLeft: '5' },
        ],
        bookings: [aBooking('bbbb0001', { email: email(11) })],
        giftCards: [{ ...card(0), id: 'new', code: 'NEWC-0DEA-BCD1-2345', balance: '50', initial: '50' }],
      })
    )
    expect(result?.made).toEqual({ customer: 1, membership: 1, pass: 1, booking: 1, gift_card: 1 })
    expect(await bookingOf('bbbb0001')).toMatchObject({ status: 'confirmed', price_paid: '20.00', paid_elsewhere: 'Paid on Wix' })
    expect(await membershipOf('new-order-1')).toMatchObject({ renewal: '2027-01-19', periods: [['2026-12-19', '2027-01-18', 4]] })
    expect(await rows('SELECT marketing_consent FROM customers WHERE email = $1', [email(11)])).toEqual([{ marketing_consent: true }])
    expect(await rows('SELECT id, updated_at FROM bookings WHERE wix_booking_id <> $1 ORDER BY id', ['bbbb0001'])).toEqual(was)
    expect(report).toContain('- To add: 4\n- To change: 0\n')
    expect(await rows('SELECT 1 FROM email_outbox WHERE num_nonnulls(sent_at, skipped_reason, given_up_at) = 0')).toEqual([])
    for (const secret of ['@', 'Nell', '900111', 'NEWC', '2345']) expect(report).not.toContain(secret)
  })

  it('somebody who signed up on the new site after midnight is the same customer, their own details kept', async () => {
    const id = await fixtures.customer(t.db, { first_name: 'Own', email: email(12), marketing_consent: false })
    const { result } = await topUp(pull({ contacts: [{ firstName: 'Wix', lastName: 'Name', email: email(12), phone: '', created: '2026-12-19 22:40', news: 'Subscribed', texts: '' }], bookings: [aBooking('bbbb0001', { email: email(12) })] }))
    expect([result?.matched, (await bookingOf('bbbb0001'))['customer_id']]).toEqual([1, id])
    expect(await rows('SELECT first_name, marketing_consent FROM customers WHERE id = $1::uuid', [id])).toEqual([{ first_name: 'Own', marketing_consent: false }])
  })

  it('a booking rescheduled on Wix moves here under the same id, and its old places are given back', async () => {
    const before = await bookingOf('aaaa0008')
    expect([await at('2027-01-12 11:30'), await at('2027-01-14 08:15')]).toEqual([[4], [1]])
    const { report } = await topUp(pull({ bookings: [{ ...bookingRow('aaaa0008'), startUTC: '2027-01-14T08:15' }] }))
    expect(await bookingOf('aaaa0008')).toMatchObject({ id: before['id'], party_size: 2, price_paid: '35.00', status: 'confirmed' })
    expect((await bookingOf('aaaa0008'))['session_id']).not.toBe(before['session_id'])
    expect([await at('2027-01-12 11:30'), await at('2027-01-14 08:15')]).toEqual([[2], [3]])
    expect(report).toContain('- CHANGE booking aaaa0008: public, 2027-01-14T08:15, 2 people, Paid on Wix, £35.00; start: 2027-01-12T11:30 -> 2027-01-14T08:15')
    expect(await rows("SELECT action, details->>'changed' AS changed FROM audit_log WHERE entity_id = $1 ORDER BY id", [before['id'] as string])).toContainEqual({ action: 'booking.changed_on_wix', changed: '["start: 2027-01-12T11:30 -> 2027-01-14T08:15"]' })
  })

  it('more people, and paid for since: both come across, and a second run finds nothing left to do', async () => {
    const files = pull({ bookings: [{ ...bookingRow('aaaa0001'), people: '3', amount: '60.00' }, { ...bookingRow('aaaa0003'), pay: 'PAID', amount: '90.00' }] })
    await topUp(files)
    expect(await bookingOf('aaaa0001')).toMatchObject({ party_size: 3, price_paid: '60.00' })
    expect(await rows("SELECT unit_price::text AS p FROM booking_guests g JOIN bookings b ON b.id = g.booking_id WHERE b.wix_booking_id = 'aaaa0001'")).toEqual([{ p: '20.00' }, { p: '20.00' }, { p: '20.00' }])
    expect(await bookingOf('aaaa0003')).toMatchObject({ status: 'confirmed', price_paid: '90.00', paid_elsewhere: 'Paid on Wix' })
    expect([await at('2027-01-12 11:30'), await at('2027-01-14 14:45')]).toEqual([[5], [10]])
    const before = await everything()
    expect((await topUp(files)).result).toBeNull()
    expect(await everything()).toBe(before)
  })

  it('its own old places don’t count against it: two of four people become four, and the session of six is not too full', async () => {
    const { report } = await topUp(pull({ bookings: [{ ...bookingRow('aaaa0001'), people: '4' }] }))
    expect(report).toContain('- Full or clashing: 0')
    expect(await at('2027-01-12 11:30')).toEqual([6])
  })

  it('a booking cancelled on Wix is taken out, and neither this pull nor the main files can bring it back', async () => {
    const gone = await bookingOf('aaaa0001')
    await t.db.query("INSERT INTO email_outbox (key, kind, subject_id, recipient) VALUES ('booking_reminder:x', 'booking_reminder', $1::uuid, 'someone@example.com')", [gone['id'] as string])
    const files = pull({ bookings: [{ ...bookingRow('aaaa0001'), status: 'CANCELED', pay: 'REFUNDED' }, aBooking('bbbb0009', { status: 'CANCELED' })] })
    const { report, result } = await topUp(files)
    expect(result).toBeNull()
    expect(report).toContain('- TAKE OUT booking aaaa0001: cancelled on Wix; 2027-01-12T11:30, 2 people')
    expect(report).toContain('never imported, so nothing to do: 1')
    expect([await bookingOf('aaaa0001'), await at('2027-01-12 11:30')]).toEqual([undefined, [2]])
    expect(await rows("SELECT skipped_reason, recipient FROM email_outbox WHERE key = 'booking_reminder:x'")).toEqual([{ skipped_reason: 'import_undone', recipient: null }])
    expect(await rows('SELECT 1 FROM store_credit_transactions')).toEqual([])
    await topUp(files)
    await mainRun()
    expect(await bookingOf('aaaa0001')).toBeUndefined()
  })

  it('a one-off session the import made goes with its last booking; one with somebody else on it stays', async () => {
    expect(await at('2027-01-13 06:20')).toEqual([1])
    const cancelled = pull({ bookings: [{ ...bookingRow('aaaa0005'), status: 'CANCELED' }] })
    const other = await fixtures.booking(t.db, { customer_id: await fixtures.customer(t.db), session_id: (await bookingOf('aaaa0005'))['session_id'], party_size: 1, start_time: '2027-01-13 06:20+00', end_time: '2027-01-13 07:20+00' })
    await t.db.query("UPDATE sessions SET total_booked = 2 WHERE start_time = '2027-01-13 06:20+00'")
    const dry = await topUp(cancelled, { write: false })
    expect(dry.changes.emptied).toEqual([])
    await t.db.query('DELETE FROM bookings WHERE id = $1::uuid', [other])
    await t.db.query("UPDATE sessions SET total_booked = 1 WHERE start_time = '2027-01-13 06:20+00'")
    expect((await topUp(cancelled)).changes.emptied).toHaveLength(1)
    expect(await at('2027-01-13 06:20')).toEqual([])
    expect(await rows("SELECT 1 FROM import_rows WHERE kind = 'session' AND made AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = entity_id)")).toEqual([])
  })

  it('a session that is full, a private hire on top of a public booking, and a one-off: all brought in, and called out', async () => {
    // The private hire is at the time of the public session of two people at 11:30; the other makes 08:15 seven of six.
    const { report } = await topUp(pull({ bookings: [aBooking('bbbb0001', { people: '6' }), aBooking('bbbb0002', { title: 'Private Session 60 minute', startUTC: '2027-01-12T11:45', people: '4', email: email(5) })] }))
    expect(report).toContain('- Full or clashing: 2')
    expect(report).toContain('- ADD booking bbbb0001: public, 2027-01-14T08:15, 6 people, Paid on Wix, £20.00; FULL: 1 already on it, room for 6')
    expect(report).toMatch(/- ADD booking bbbb0002: private, 2027-01-12T11:45, 4 people, Paid on Wix, £20\.00; CLASH: overlaps a booking in another session \(one sauna\); a one-off session is made for it, running into ours at 11:30/)
    expect(await at('2027-01-14 08:15')).toEqual([7])
    expect(await bookingOf('bbbb0002')).toMatchObject({ wix_overlap: true })
  })

  it('a session used on Wix since comes off the membership and the pass here', async () => {
    const before = await membershipOf('a001')
    const { report } = await topUp(pull({ orders: [{ ...order('a001'), sessionsLeft: '1' }, { ...order('a008'), sessionsLeft: '2' }], bookings: [aBooking('bbbb0001', { email: email(1), payOption: 'MEMBERSHIP' })] }))
    expect(await membershipOf('a001')).toEqual({ ...before, periods: [['2026-11-28', '2026-12-27', 1]] })
    expect(await rows('SELECT sessions_remaining AS n FROM customer_session_passes ORDER BY n')).toEqual([{ n: 1 }, { n: 2 }])
    expect(report).toContain('a001: 1 sessions left, next payment 2026-12-28; sessions left: 2 -> 1')
  })

  it('a membership Wix renewed in the gap keeps its id and takes the new date, with one month of sessions and not two', async () => {
    const before = await membershipOf('a005')
    expect(before).toMatchObject({ renewal: '2026-12-15', periods: [['2026-11-15', '2026-12-14', 3]] })
    // The hourly job has run since the import, and given the month that had begun here.
    await t.pg.exec('RESET ROLE; SELECT public.allocate_membership_credit_periods(); SET ROLE paddock_worker;')
    expect((await membershipOf('a005')).periods).toHaveLength(2)
    const files = pull({ orders: [{ ...order('a005'), pay: 'PAID', nextPayment: '2027-01-15', sessionsLeft: '4' }] })
    await topUp(files)
    const after = { id: before.id, renewal: '2027-01-15', credits_from: '2027-01-15', last_day: null, periods: [['2026-12-15', '2027-01-14', 4]] }
    expect(await membershipOf('a005')).toEqual(after)
    await t.pg.exec('RESET ROLE; SELECT public.allocate_membership_credit_periods(); SET ROLE paddock_worker;')
    expect(await membershipOf('a005')).toEqual(after)
    expect((await topUp(files)).result).toBeNull()
  })

  it('an unlimited membership’s new date comes across too, and one Wix moved on without being paid is called out', async () => {
    const { report } = await topUp(pull({ orders: [{ ...order('a003'), nextPayment: '2027-01-31' }, { ...order('a005'), pay: 'FAILED', nextPayment: '2027-01-15', sessionsLeft: '4' }] }))
    expect(await membershipOf('a003')).toMatchObject({ renewal: '2027-01-31' })
    expect(report).toContain('a003: unlimited, next payment 2027-01-31; next payment: 2026-12-31 -> 2027-01-31\n')
    expect(report).toContain('next payment: 2026-12-15 -> 2027-01-15; LOOK AT IT: Wix says the payment is FAILED')
  })

  it('the hourly job’s own month, with nothing changed on Wix, is not a change', async () => {
    await t.pg.exec('RESET ROLE; SELECT public.allocate_membership_credit_periods(); SET ROLE paddock_worker;')
    expect((await topUp(pull())).result).toBeNull()
  })

  it('the membership kept the first time is still the one kept, though the other is now the better one', async () => {
    await topUp(pull({ orders: [{ ...order('a006'), sessionsLeft: '3', pay: 'UNPAID' }] }))
    expect(await rows('SELECT right(wix_order_id, 4) AS wix FROM customer_memberships WHERE wix_order_id LIKE $1 OR wix_order_id LIKE $2', ['%a006', '%a016'])).toEqual([{ wix: 'a006' }])
  })

  it('a gift card spent on Wix since has what Wix says is left', async () => {
    await topUp(pull({ giftCards: [{ ...card(0), balance: '10.00' }, { ...card(1), balance: '0' }] }))
    expect(await rows('SELECT code, remaining_balance::text AS left_, redeemed_at IS NOT NULL AS spent FROM gift_cards ORDER BY code DESC')).toEqual([
      { code: 'WXRH-7K2M-QP4T-9DZN', left_: '10.00', spent: false },
      { code: 'WXRH-3B8V-LN6C-5HJE', left_: '0.00', spent: true },
    ])
  })

  it('a membership cancelled, paused or ended on Wix is listed and never changed', async () => {
    const before = await everything()
    const files = pull({ orders: [{ ...order('a001'), autoRenewCanceled: '1', end: '2026-12-28' }, { ...order('a002'), status: 'PAUSED' }, { ...order('a004'), autoRenewCanceled: '0', end: '' }] })
    files.orders = files.orders.filter((one: Row) => !one['orderId']?.endsWith('a003'))
    const { changes, result } = await topUp(files)
    expect(result).toBeNull()
    expect(left(changes)).toEqual(['0000a001 cancelling_on_wix', '0000a002 not_active_on_wix', '0000a004 no_longer_cancelling', '0000a003 not_in_the_file'])
    expect(await everything()).toBe(before)
  })

  it.each([
    ['booking', () => ({ bookings: [{ ...bookingRow('aaaa0001'), people: '1' }, { ...bookingRow('aaaa0008'), status: 'CANCELED' }] }), ['aaaa0001 used_here', 'aaaa0008 cancelled_but_used_here']],
    ['membership', () => ({ orders: [{ ...order('a001'), sessionsLeft: '1' }] }), ['0000a001 used_here']],
    ['session_pass', () => ({ orders: [{ ...order('a008'), sessionsLeft: '1' }] }), ['0000a008 used_here']],
    ['gift_card', () => ({ giftCards: [{ ...card(0), balance: '5' }] }), [expect.stringMatching(/^[0-9a-f]{8} used_here$/)]],
  ])('a %s somebody has done something with here is left alone and listed', async (type, files, expected) => {
    const table = { booking: 'bookings', membership: 'customer_memberships', session_pass: 'customer_session_passes', gift_card: 'gift_cards' }[type] as string
    // eslint-disable-next-line no-restricted-syntax -- test only: the tables are the literals above
    for (const { id } of (await t.pg.query<{ id: string }>(`SELECT id FROM public.${table}`)).rows) await staffDid(type, id)
    const before = await everything()
    const { changes, result } = await topUp(pull(files()))
    expect([result, left(changes)]).toEqual([null, expected])
    expect(await everything()).toBe(before)
  })

  it('money or a credit used here counts as used, with nothing in the log', async () => {
    await t.db.query("UPDATE gift_cards SET remaining_balance = 20 WHERE code = 'WXRH-7K2M-QP4T-9DZN'")
    await t.db.query('UPDATE customer_session_passes SET sessions_remaining = sessions_remaining - 1 WHERE sessions_remaining = 3')
    await t.db.query("UPDATE customer_memberships SET stripe_subscription_id = 'sub_1' WHERE wix_order_id LIKE '%a001'")
    await t.db.query("UPDATE bookings SET status = 'cancelled' WHERE wix_booking_id = 'aaaa0001'")
    const { changes, result } = await topUp(pull({ orders: [{ ...order('a001'), sessionsLeft: '1' }, { ...order('a008'), sessionsLeft: '1' }], giftCards: [{ ...card(0), balance: '5' }], bookings: [{ ...bookingRow('aaaa0001'), people: '1' }] }))
    expect(result).toBeNull()
    expect(changes.left.map((one) => `${one.kind} ${one.why}`)).toEqual(['booking used_here', 'membership used_here', 'pass used_here', 'gift_card used_here'])
  })

  it('a 90-minute booking, one now somebody else’s and one the import can’t read are listed, not changed', async () => {
    const before = await everything()
    const { changes } = await topUp(pull({ bookings: [{ ...bookingRow('aaaa0009'), status: 'CANCELED' }, { ...bookingRow('aaaa0001'), email: email(3) }, { ...bookingRow('aaaa0002'), title: 'Breathwork' }] }))
    expect(left(changes)).toEqual(['aaaa0009 cancelled_ninety', 'aaaa0001 another_person', 'aaaa0002 cannot_read_it_now'])
    expect(await everything()).toBe(before)
  })

  it('somebody who unsubscribed on Wix since, and is still ticked here, is listed by our own id', async () => {
    const [one] = await rows<{ id: string; email: string }>('SELECT id, email FROM customers WHERE marketing_consent LIMIT 1')
    const { changes } = await topUp(pull({ contacts: [{ firstName: '', lastName: '', email: one?.email as string, phone: '', created: '', news: 'Unsubscribed', texts: '' }] }))
    expect(changes.left).toEqual([{ kind: 'customer', id: one?.id, why: 'unsubscribed_on_wix' }])
  })

  it('a pull that reads as everybody leaving is refused until --many, and a top-up before the main import always', async () => {
    const facts = await readFacts(t.db, main)
    const here = await readHere(t.db, { hold: false })
    const many = Array.from({ length: 11 }, (_, i) => `many${String(i).padStart(4, '0')}`)
    const [booking, membership] = [here['booking']?.get('aaaa0001'), here['membership']?.get(order('a001')['orderId'] as string)]
    const bookings = { ...here, booking: new Map(many.map((key) => [key, booking])) } as typeof here
    const cancelled = pull({ bookings: many.map((key) => aBooking(key, { status: 'CANCELED' })) })
    expect(() => topUpPlan(cancelled, facts, bookings, randomUUID)).toThrow('11 imported bookings read as cancelled on Wix')
    expect(topUpPlan(cancelled, facts, bookings, randomUUID, { many: true }).changes.remove).toHaveLength(11)
    const members = { ...here, membership: new Map(many.map((key) => [key, membership])) } as typeof here
    expect(() => topUpPlan(pull(), facts, members, randomUUID)).toThrow(/read as cancelled, ended or missing on Wix/)
    expect(() => topUpPlan(pull(), facts, { ...here, customer: new Map() }, randomUUID)).toThrow('the main import goes first')
  })

  it('the dry run writes nothing and says what the real one then does', async () => {
    const before = await everything()
    const files = pull({ orders: [{ ...order('a001'), sessionsLeft: '1' }], bookings: [{ ...bookingRow('aaaa0005'), startUTC: '2027-01-13T07:00' }, { ...bookingRow('aaaa0006'), status: 'CANCELED' }, aBooking('bbbb0001')], giftCards: [{ ...card(0), balance: '10' }] })
    const dry = await topUp(files, { write: false })
    expect(await everything()).toBe(before)
    const real = await topUp(files)
    const records = (report: string) => report.slice(report.indexOf('- To add'), report.indexOf('# Wix import'))
    expect(records(real.report)).toBe(records(dry.report))
    expect(records(dry.report)).toContain('- To add: 1\n- To change: 3\n- To take out (cancelled on Wix): 1\n')
  })

  it('undone, and the main files run again, everything is as the main import left it, but for what Wix cancelled', async () => {
    const picture = () => rows("SELECT b.wix_booking_id AS wix, b.party_size, to_char(b.start_time AT TIME ZONE 'UTC', 'DD HH24:MI') AS at, b.price_paid::text FROM bookings b ORDER BY 1")
    const before = await picture()
    const { result } = await topUp(pull({ bookings: [{ ...bookingRow('aaaa0008'), startUTC: '2027-01-14T08:15' }, { ...bookingRow('aaaa0001'), status: 'CANCELED' }, aBooking('bbbb0001')], orders: [{ ...order('a001'), sessionsLeft: '1' }] }))
    const out = await t.db.transaction((tx) => undoBatch(tx, result?.batchId as string, { write: true }))
    expect([out.removed, out.kept]).toEqual([{ gift_card: 0, booking: 2, pass: 0, membership: 1, session: 0, customer: 0 }, []])
    await mainRun()
    expect(await picture()).toEqual(before.filter((one) => one['wix'] !== 'aaaa0001'))
    expect((await membershipOf('a001')).periods).toEqual([['2026-11-28', '2026-12-27', 2]])
  })
})

describe('the top-up as it is run, on real Postgres', () => {
  let pg: RealPostgres
  const tool = promisify(execFile)
  const run = (...args: string[]) => tool(process.execPath, [TOOL, ...args], { env: { ...process.env, IMPORT_DATABASE_URL: pg.workerUrl } })

  beforeAll(async () => {
    pg = await startRealPostgres()
    const db = pg.connect()
    await club(db)
    await db.close()
  }, 120_000)
  afterAll(() => pg.stop())

  it('refuses to go first, then takes a folder of CSV files: a dry run, the real one, and nothing the second time', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'wix-top-up-'))
    const write = (name: string, lines: string[]) => writeFileSync(path.join(folder, name), `${lines.join('\n')}\n`)
    write('customers-all-v1.csv', ['First Name,Last Name,Email 1,Phone 1,Created At (UTC+0),Email subscriber status,SMS subscriber status', `New,Nell,${email(11)},07700900111,2026-12-19 22:40,Subscribed,`])
    write('wix-current-plans.csv', ['orderId,plan,status,pay,created,start,end,nextPayment,autoRenewCanceled,recurring,email,sessionsLeft', ...main.orders.filter((one: Row) => one['status'] === 'ACTIVE').map((one: Row) => ['orderId', 'plan', 'status', 'pay', 'created', 'start', 'end', 'nextPayment', 'autoRenewCanceled', 'recurring', 'email', 'sessionsLeft'].map((key) => one[key]).join(','))])
    write('wix-future-bookings.csv', ['id,status,pay,payOption,startUTC,title,people,email,created,first name,last name,phone,amount', `aaaa0001-0000-4000-8000-000000000000,CANCELED,REFUNDED,ONLINE,2027-01-12T11:30,Weekday Contrast Therapy - 60 Minute,2,${email(8)},2026-12-10,,,,`, `bbbb0001-0000-4000-8000-000000000000,CONFIRMED,PAID,ONLINE,2027-01-14T08:15,Weekday Contrast Therapy - 60 Minute,1,${email(11)},2026-12-19,New,Nell,,20.00`])
    write('wix-giftcards.csv', ['code,balance,initial,expires,created,recipient email,recipient name'])

    await expect(run(folder, '--top-up')).rejects.toMatchObject({ stderr: expect.stringContaining('the main import goes first') as string })
    await run(REHEARSAL, '--write')
    const dry = await run(folder, '--top-up')
    expect(dry.stdout).toContain('# Wix top-up: dry run (nothing written)')
    expect(dry.stdout).toContain('- TAKE OUT booking aaaa0001')
    const real = await run(folder, '--top-up', '--write')
    expect(real.stdout).toMatch(/Batch: [0-9a-f-]{36}\. To take it out/)
    expect(Number((await pg.admin`SELECT count(*)::int AS n FROM public.bookings WHERE wix_booking_id IN ('aaaa0001', 'bbbb0001')`)[0]?.['n'])).toBe(1)
    expect((await run(folder, '--top-up', '--write')).stdout).toContain('- Nothing to add, change or take out.')
    for (const text of [dry.stdout, real.stdout]) for (const secret of ['@', 'Nell', '0900111', 'WXRH']) expect(text).not.toContain(secret)
    await expect(run(REHEARSAL, '--many')).rejects.toMatchObject({ stderr: 'Stopped: --many is only for a --top-up.\n' })
  }, 60_000)
})
