import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { codeKey } from '@/lib/checkout/code-key'
import { codeKey as importKey, parseCsv, sourceOf } from '../../../../scripts/import-wix/files.mjs'
import { customerKey, londonDigits, makePlan, monthsBefore, paymentOf, serviceOf, startsOf, sundayMoves } from '../../../../scripts/import-wix/plan.mjs'
import { reportOf } from '../../../../scripts/import-wix/report.mjs'

// Brief W110: what the import makes of each Wix row, with no database. The writing and the undo are import-wix.test.ts.

const PUBLIC = { id: 'public-service', name: 'Contrast Therapy', duration: 60, capacity: 6, booking_type: 'public' }
const PRIVATE = { id: 'private-service', name: 'Contrast Therapy - Private 60 min', duration: 60, capacity: 10, booking_type: 'private' }
const TODAY = '2026-12-19'
const NOW = Date.parse('2026-12-19T22:00:00Z')

type Row = Record<string, unknown>
const facts = (more: Row = {}) => ({
  migrationApplied: true,
  now: NOW,
  today: TODAY,
  imported: new Map<string, string>(),
  customersByEmail: new Map<string, { id: string }>(),
  liveMembers: new Set<string>(),
  plansByName: new Map([
    ['Foal - All-Access', { id: 'foal', name: 'Foal - All-Access', sessions_included: 4, addons_included: 1, is_unlimited: false }],
    ['Yearling - All-Access', { id: 'yearling', name: 'Yearling - All-Access', sessions_included: 8, addons_included: 2, is_unlimited: false }],
    ['Champion - All-Access', { id: 'champion', name: 'Champion - All-Access', sessions_included: null, addons_included: 4, is_unlimited: true }],
  ]),
  passTypesByName: new Map([
    ['5 Session - All-Access', { id: 'five' }],
    ['10 Session - All-Access', { id: 'ten' }],
  ]),
  services: { public: PUBLIC, private: PRIVATE },
  sessions: [] as Row[],
  daySessions: [] as Row[],
  liveBookings: [] as Row[],
  bandAt: () => 'band',
  bandPrice: () => 2000,
  privatePrice: (_band: string, people: number) => (people <= 2 ? 9000 : 12000),
  closedDates: new Set<string>(),
  codesHere: new Set<string>(),
  herdWaitMonths: 6,
  ...more,
})
const contact = (email: string, more: Row = {}) => ({ firstName: 'Ann', lastName: 'Other', email, phone: '', created: '2025-01-01 10:00', news: '', texts: '', ...more })
const order = (more: Row = {}) => ({
  orderId: randomUUID(), plan: '4 Sessions (Monthly)', status: 'ACTIVE', pay: 'PAID', created: '2026-03-28', start: '2026-03-28', end: '', nextPayment: '2026-12-28',
  autoRenewCanceled: '0', recurring: 'R', email: 'ann@example.com', sessionsLeft: '2', ...more,
})
const booking = (more: Row = {}) => ({ key: 'aaaa0001', id: 'aaaa0001', status: 'CONFIRMED', pay: 'PAID', payOption: 'ONLINE', startUTC: '2027-01-12T11:30', title: 'Weekday Contrast Therapy - 60 Minute', people: '1', email: 'ann@example.com', created: '2026-12-01', amount: '', ...more })
const session = (more: Row = {}) => ({ id: 'session-1', service_type_id: PUBLIC.id, start_time: '2027-01-12T11:30:00.000Z', end_time: '2027-01-12T12:30:00.000Z', capacity: 6, total_booked: 0, status: 'open', band_id: 'band', ...more })
const giftCard = (more: Row = {}) => ({ id: 'card-1', row: 2, code: 'abcd-ef12-3456-7890', balance: '25.50', initial: '40', expires: '2027-06-30', created: '2026-06-30', recipientEmail: '', recipientName: '', buyerEmail: '', ...more })
const files = (more: Row = {}) => ({ contacts: [contact('ann@example.com')], orders: [] as Row[], bookings: [] as Row[], giftCards: [] as Row[], giftCardsHaveCodes: true, bookingsHaveAmounts: false, source: 'wix', ...more })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const planned = (given: Row, known: Row = {}): any => makePlan(files(given) as never, facts(known) as never, randomUUID as never)
const whys = (plan: { notes: Array<{ id: string; why: string }> }) => plan.notes.map((note) => `${note.id} ${note.why}`)

describe('the Wix files', () => {
  it('reads quoted cells, line ends inside them, a byte order mark and an uneven row', () => {
    const { head, rows } = parseCsv(`${String.fromCharCode(0xfeff)}a,b\r\n"one, ""two""\nthree", four \r\n`)
    expect(head).toEqual(['a', 'b'])
    expect(rows).toEqual([{ a: 'one, "two"\nthree', b: 'four' }])
    expect(() => parseCsv('a,b\n1\n')).toThrow('Row 2 has 1 cells, not 2.')
    expect(() => parseCsv('a,b\n"1,2\n')).toThrow('never closed')
  })

  it('knows the rehearsal from Wix, and refuses the two mixed', () => {
    expect(sourceOf(files() as never)).toBe('wix')
    expect(sourceOf(files({ contacts: [contact('wayne+wix3@unclebrotherson.com')] }) as never)).toBe('rehearsal')
    expect(() => sourceOf(files({ contacts: [contact('wayne+wix3@unclebrotherson.com'), contact('ann@example.com')] }) as never)).toThrow('mix')
  })

  it('compares a gift card’s code as the Worker does', () => {
    for (const typed of ['abcd ef12-3456 7890', 'ABCD–EF12—34567890', ' abcdef1234567890 ']) {
      expect(importKey(typed)).toBe('ABCDEF1234567890')
      expect(codeKey(typed)).toBe(importKey(typed))
    }
  })
})

describe('customers', () => {
  it('makes one per email, from the newest row with a name and the newest with a phone', () => {
    const plan = planned({
      contacts: [
        contact('ann@example.com', { firstName: 'Old', lastName: 'Name', phone: "'+447700900101", created: '2024-01-01 10:00' }),
        contact('ann@example.com', { firstName: 'New', lastName: 'Name', created: '2026-01-01 10:00' }),
        contact('ann@example.com', { firstName: '', lastName: '', created: '2026-06-01 10:00' }),
        contact(''),
      ],
    })
    expect(plan.customers).toHaveLength(1)
    expect(plan.customers[0]).toMatchObject({ email: 'ann@example.com', first_name: 'New', last_name: 'Name', phone: '+447700900101' })
    expect(plan.counts).toMatchObject({ contacts: 4, contactsWithNoEmail: 1, customersNew: 1 })
  })

  it.each([
    ['Subscribed', true],
    ['Unsubscribed', false],
    ['Never subscribed', false],
    ['Pending', false],
    ['', false],
  ])('email status "%s": news %s; and the same for texts', (status, ticked) => {
    const plan = planned({ contacts: [contact('a@example.com', { news: status }), contact('b@example.com', { texts: status })] })
    expect(plan.customers.map((row: Row) => [row.news, row.texts])).toEqual([[ticked, false], [false, ticked]])
  })

  it('takes a booker’s name and phone from their booking only where the contacts have none', () => {
    const plan = planned({
      contacts: [contact('ann@example.com', { phone: '07700900101' }), contact('bea@example.com', { firstName: '', lastName: '' })],
      bookings: [
        booking({ key: 'aaaa0001', firstName: 'Not', lastName: 'Used', phone: '07700900199' }),
        booking({ key: 'aaaa0002', email: 'bea@example.com', firstName: 'Bea', lastName: 'Booker', phone: "'+447700900102" }),
        booking({ key: 'aaaa0003', email: 'cat@example.com', firstName: 'Cat', lastName: '', phone: '' }),
      ],
    })
    expect(plan.customers.map((row: Row) => [row.first_name, row.last_name, row.phone])).toEqual([
      ['Ann', 'Other', '07700900101'],
      ['Bea', 'Booker', '+447700900102'],
      ['Cat', '', null],
    ])
    expect(plan.counts.customersWithNoName).toBe(0)
  })

  it('leaves a customer here as they are, whatever Wix says of them', () => {
    const plan = planned({ contacts: [contact('ann@example.com', { news: 'Subscribed' })] }, { customersByEmail: new Map([['ann@example.com', { id: 'here' }]]) })
    expect(plan.customers).toEqual([])
    expect(plan.matched).toEqual([{ key: customerKey('ann@example.com'), id: 'here' }])
  })
})

describe('memberships', () => {
  it.each([
    ['4 Sessions (Monthly)', 'foal', 2, false],
    ['8 Sessions (Monthly)', 'yearling', 2, false],
    ['Unlimited Sessions (Monthly)', 'champion', 0, true],
  ])('%s', (name, plan_id, credits_allocated, is_unlimited) => {
    const plan = planned({ orders: [order({ plan: name })] })
    expect(plan.memberships).toHaveLength(1)
    expect(plan.memberships[0]).toMatchObject({
      plan_id, credits_allocated, is_unlimited, start_date: '2026-03-28', next_renewal_date: '2026-12-28', credits_from: '2026-12-28', cancel_effective_date: null,
      period_start: '2026-11-28', period_end: '2026-12-27', is_herd: true,
    })
  })

  it('gives the Herd its plan’s add-ons, and nobody before six months', () => {
    const plan = planned({ contacts: [], orders: [order({ start: '2026-06-19', nextPayment: '2027-01-19' }), order({ email: 'b@example.com', start: '2026-06-20', nextPayment: '2027-01-20' })] })
    expect(plan.memberships.map((row: Row) => [row.is_herd, row.addon_credits_remaining])).toEqual([[true, 1], [false, 0]])
  })

  it('a cancelling one runs to the end of its Wix end date, and renews nothing', () => {
    const plan = planned({ orders: [order({ autoRenewCanceled: '1', end: '2026-12-30', nextPayment: '2026-12-30' })] })
    expect(plan.memberships[0]).toMatchObject({ cancel_effective_date: '2026-12-30', period_end: '2026-12-30', next_renewal_date: '2026-12-31', credits_from: '2026-12-31' })
    expect(plan.notes[0]).toMatchObject({ why: 'cancelling' })
    expect(planned({ orders: [order({ autoRenewCanceled: '1', end: '2026-12-18', nextPayment: '2026-12-18' })] }).memberships).toEqual([])
  })

  it('an unpaid one with a passed date keeps the date, and is listed twice', () => {
    const id = randomUUID()
    const plan = planned({ orders: [order({ orderId: id, pay: 'UNPAID', start: '2026-06-15', nextPayment: '2026-12-15' })] })
    expect(plan.memberships[0]).toMatchObject({ next_renewal_date: '2026-12-15', period_start: '2026-11-15', period_end: '2026-12-14' })
    expect(whys(plan)).toEqual([`${id} payment_not_taken`, `${id} renewal_date_passed`])
  })

  it('a date Wix moved on gives a month that has begun, with the days counted from that date', () => {
    const plan = planned({ orders: [order({ start: '2026-08-14', nextPayment: '2027-02-03' })] })
    expect(plan.memberships[0]).toMatchObject({ period_start: TODAY, period_end: '2027-02-02', credits_from: '2027-02-03' })
    expect(plan.notes.map((note: { why: string }) => note.why)).toEqual(['payment_day_moved'])
  })

  it.each([
    ['a paid one before an unpaid one, though it started later', ['2026-03-28', 'UNPAID'], ['2026-11-21', 'PAID'], 'second'],
    ['a paid one before a failed one, though it started later', ['2026-03-28', 'FAILED'], ['2026-11-21', 'PAID'], 'second'],
    ['a paid one that started first', ['2026-03-28', 'PAID'], ['2026-11-21', 'UNPAID'], 'first'],
    ['the earliest of two paid ones', ['2026-11-21', 'PAID'], ['2026-03-28', 'PAID'], 'second'],
    ['the earliest of two that aren’t paid', ['2026-03-28', 'UNPAID'], ['2026-11-21', 'FAILED'], 'first'],
  ] as const)('W110b: of one person’s two it keeps %s, and says which it left out', (_name, one, other, kept) => {
    const ids = { first: randomUUID(), second: randomUUID() }
    const orders = [order({ orderId: ids.first, start: one[0], pay: one[1] }), order({ orderId: ids.second, start: other[0], pay: other[1] })]
    const out = kept === 'first' ? { id: ids.second, pay: other[1] } : { id: ids.first, pay: one[1] }
    for (const rows of [orders, [...orders].reverse()]) {
      const plan = planned({ orders: rows })
      expect(plan.memberships.map((row: Row) => row.wix)).toEqual([ids[kept]])
      expect(plan.notes.filter((note: { why: string }) => note.why === 'second_membership')).toEqual([expect.objectContaining({ id: out.id, pay: out.pay, kept: ids[kept], 'kept pay': kept === 'first' ? one[1] : other[1] })])
    }
  })

  it('W110b: run again after the other one was paid, it still keeps the one it imported', () => {
    const [first, second] = [randomUUID(), randomUUID()]
    const plan = planned({ orders: [order({ orderId: first, pay: 'UNPAID' }), order({ orderId: second, start: '2026-11-21' })] }, { imported: new Map([[`membership:${first}`, 'here']]) })
    expect([plan.memberships, plan.counts.alreadyImported.membership]).toEqual([[], 1])
    expect(whys(plan)).toEqual([`${second} second_membership`])
  })

  it('imports the earliest of two, no paused one, and nobody who is a member here', () => {
    const [first, second, paused] = [randomUUID(), randomUUID(), randomUUID()]
    const plan = planned({ contacts: [contact('ann@example.com'), contact('b@example.com')], orders: [order({ orderId: second, start: '2026-11-21' }), order({ orderId: first }), order({ orderId: paused, status: 'PAUSED', email: 'b@example.com', nextPayment: '' })] })
    expect(plan.memberships.map((row: Row) => row.wix)).toEqual([first])
    expect(whys(plan)).toEqual([`${paused} paused`, `${second} second_membership`])
    const here = planned({ orders: [order()] }, { customersByEmail: new Map([['ann@example.com', { id: 'here' }]]), liveMembers: new Set(['here']) })
    expect(here.memberships).toEqual([])
    expect(here.notes.map((note: { why: string }) => note.why)).toEqual(['has_a_membership_here'])
  })

  it('a month earlier, on that month’s last day when it is shorter', () => {
    expect(monthsBefore('2027-03-31', 1)).toBe('2027-02-28')
    expect(monthsBefore('2027-01-15', 1)).toBe('2026-12-15')
  })
})

describe('session passes', () => {
  it.each([
    ['5 Session Package', 'five', '3'],
    ['10 Session Package', 'ten', '7'],
    ['2 Session Package', 'five', '1'],
    ['5 Session Package', 'five', '0'],
  ])('%s is %s with its own %s left and expiry', (name, pass_type_id, left) => {
    const plan = planned({ orders: [order({ plan: name, end: '2027-05-11', nextPayment: '', sessionsLeft: left })] })
    expect(plan.passes).toEqual([expect.objectContaining({ pass_type_id, sessions_remaining: Number(left), expiry_date: '2027-05-11', purchase_date: '2026-03-28' })])
    expect(plan.memberships).toEqual([])
  })
})

describe('bookings', () => {
  it.each([
    ['Weekday Contrast Therapy - 60 Minute', 'public'],
    ['.Friday-Sunday Contrast Therapy 60 Minute', 'public'],
    ['Friday-Sunday Contrast Therapy 60 Minute', 'public'],
    ['Weekend Contrast Therapy 60 Minute', 'public'],
    ['Xmas Day', 'public'],
    ['Boxing Day', 'public'],
    ['New Years Day', 'public'],
    ['Winter Solstice Special', 'public'],
    ['Winter Soltice Special', 'public'],
    ["Women's Only", 'public'],
    ['Women’s Only', 'public'],
    ['Silent Session', 'public'],
    ['Private Session 60 minute', 'private'],
    ['Private Session 60 minute (Max 6)', 'private'],
  ])('"%s" is our %s session', (title, service) => expect(serviceOf(title)).toEqual({ service }))

  it.each([
    ['Private Session 90 minute', 'ninety_minutes'],
    ['Weekday Contrast Therapy - 90 Minute', 'ninety_minutes'],
    ['Breathwork', 'title_not_known'],
  ])('"%s" isn’t imported: %s', (title, why) => {
    const plan = planned({ bookings: [booking({ title })] })
    expect(plan.bookings).toEqual([])
    expect(plan.notes.map((note: { why: string }) => note.why)).toEqual([why])
  })

  it.each([
    ['PAID', 'ONLINE', 'confirmed', 'Paid on Wix'],
    ['PAID', 'OFFLINE', 'confirmed', 'Paid on Wix'],
    ['PAID', 'MEMBERSHIP', 'confirmed', 'Paid on Wix with a membership'],
    ['NOT_PAID', 'OFFLINE', 'payment_needed', 'Not paid on Wix'],
    ['NOT_PAID', 'MEMBERSHIP_OFFLINE', 'payment_needed', 'Not paid on Wix'],
    ['EXEMPT', 'OFFLINE', 'confirmed', 'Nothing to pay on Wix'],
  ])('%s %s is %s, "%s"', (pay, payOption, status, note) => expect(paymentOf({ pay, payOption } as never)).toEqual({ status, note }))

  it('doesn’t guess at a payment it doesn’t know', () => {
    const plan = planned({ bookings: [booking({ pay: 'REFUNDED' })] }, { sessions: [session()] })
    expect(plan.bookings).toEqual([])
    expect(plan.notes[0]).toMatchObject({ why: 'payment_not_known' })
  })

  it('goes on the session at its time, with the booker and their guests by number', () => {
    const plan = planned({ bookings: [booking({ people: '3' })] }, { sessions: [session()] })
    expect(plan.sessions).toEqual([])
    expect(plan.bookings[0]).toMatchObject({ session_id: 'session-1', party_size: 3, status: 'confirmed', price_paid: '0.00', paid_elsewhere: 'Paid on Wix', wix_overlap: false })
    expect(plan.bookings[0].seats.map((seat: Row) => [seat.guest_type, seat.guest_name, seat.unit_price])).toEqual([
      ['account_holder', null, '0.00'],
      ['additional_guest', 'Guest 1', '0.00'],
      ['additional_guest', 'Guest 2', '0.00'],
    ])
  })

  it('records what Wix took when its file says, shared between the places to the penny', () => {
    const plan = planned({ bookings: [booking({ people: '3', amount: '£40.00' })] }, { sessions: [session()] })
    expect(plan.bookings[0].price_paid).toBe('40.00')
    expect(plan.bookings[0].seats.map((seat: Row) => seat.unit_price)).toEqual(['13.34', '13.33', '13.33'])
    expect(plan.notes).toEqual([])
    // A membership's booking took no money, whatever the file says.
    expect(planned({ bookings: [booking({ payOption: 'MEMBERSHIP', amount: '20.00' })] }, { sessions: [session()] }).bookings[0].price_paid).toBe('0.00')
  })

  it('an unpaid one owes it all on the booker’s place: Wix’s figure, else our price', () => {
    const owed = (more: Row) => planned({ bookings: [booking({ pay: 'NOT_PAID', payOption: 'OFFLINE', ...more })] }, { sessions: [session()] }).bookings[0]
    expect(owed({ people: '2' }).seats.map((seat: Row) => seat.unit_price)).toEqual(['40.00', '0.00'])
    expect(owed({ people: '2', amount: '30' }).seats.map((seat: Row) => seat.unit_price)).toEqual(['30.00', '0.00'])
    expect(owed({ title: 'Private Session 60 minute', people: '' })).toMatchObject({ status: 'payment_needed', party_size: 1, price_paid: '0.00' })
    expect(owed({ title: 'Private Session 60 minute', people: '' }).seats[0].unit_price).toBe('90.00')
  })

  it('makes one session where there is none, for everyone booked at that time, at London’s clock in summer too', () => {
    const plan = planned({ bookings: [booking({ key: 'aaaa0001', startUTC: '2027-06-12T11:30' }), booking({ key: 'aaaa0002', startUTC: '2027-06-12T11:30', email: 'b@example.com' })] })
    expect(plan.sessions).toHaveLength(1)
    expect(plan.sessions[0]).toMatchObject({ start_time: '2027-06-12T12:30:00.000Z', end_time: '2027-06-12T13:30:00.000Z', service_type_id: PUBLIC.id, capacity: 6 })
    expect(new Set(plan.bookings.map((row: Row) => row.session_id)).size).toBe(1)
    expect(londonDigits(new Date('2026-12-12T11:30:00Z'))).toBe('2026-12-12T11:30:00.000Z')
  })

  it('imports over capacity, a second that day and an overlap, and says so', () => {
    const other = { customer_id: 'ann', session_id: 'other', start_time: '2027-01-12T12:00:00.000Z', end_time: '2027-01-12T13:00:00.000Z' }
    const plan = planned(
      { bookings: [booking({ people: '2' })] },
      { sessions: [session({ total_booked: 5 })], liveBookings: [other], customersByEmail: new Map([['ann@example.com', { id: 'ann' }]]) }
    )
    expect(plan.bookings[0]).toMatchObject({ party_size: 2, wix_overlap: true })
    expect(plan.notes.map((note: { why: string }) => note.why)).toEqual(['over_capacity', 'second_booking_that_day', 'overlaps_another_booking', 'paid_amount_not_known'])
  })

  it('counts earlier bookings of the same run against the session', () => {
    const rows = ['aaaa0001', 'aaaa0002', 'aaaa0003'].map((key, i) => booking({ key, people: '3', email: `p${i}@example.com`, amount: '60' }))
    expect(whys(planned({ bookings: rows }, { sessions: [session()] }))).toContain('aaaa0003 over_capacity')
    expect(whys(planned({ bookings: rows.slice(0, 2) }, { sessions: [session()] })).filter((line) => line.endsWith('over_capacity'))).toEqual([])
  })

  it('leaves out an unfinished checkout and anything that has started', () => {
    const plan = planned({ bookings: [booking({ status: 'CREATED' }), booking({ key: 'aaaa0002', startUTC: '2026-12-19T22:00' })] })
    expect(plan.bookings).toEqual([])
    expect(whys(plan).sort()).toEqual(['aaaa0001 unfinished_checkout', 'aaaa0002 started_already'])
  })
})

describe('W114: the 90-minute bookings, and the moved ones', () => {
  const ninety = (more: Row = {}) => booking({ title: 'Contrast Therapy 90 minute', startUTC: '2026-12-27T10:45', ...more })
  const club = (more: Row = {}) => ({ id: 'club', service: 'Contrast Therapy', start_time: '2026-12-27T10:45:00.000Z', end_time: '2026-12-27T11:45:00.000Z', status: 'open', in_use: false, ...more })

  it('the three on Sunday 27 December share one public session of 90 minutes, with room for the five of them and no more', () => {
    const plan = planned({ bookings: [ninety({ key: 'aaaa0001', people: '1' }), ninety({ key: 'aaaa0002', people: '2', email: 'b@example.com' }), ninety({ key: 'aaaa0003', people: '2', email: 'c@example.com' })] })
    expect(plan.sessions).toEqual([expect.objectContaining({ service_type_id: PUBLIC.id, start_time: '2026-12-27T10:45:00.000Z', end_time: '2026-12-27T12:15:00.000Z', capacity: 5 })])
    expect(plan.bookings.map((row: Row) => [row.session_id, row.end_time])).toEqual(Array(3).fill([plan.sessions[0].id, '2026-12-27T12:15:00.000Z']))
    // (b@ and c@ aren't contacts in this fixture: those two notes are the contacts', not these bookings'.)
    expect(whys(plan).filter((line) => line.startsWith('aaaa'))).toEqual(['aaaa0001 one_off_session_made', 'aaaa0001 paid_amount_not_known', 'aaaa0002 paid_amount_not_known', 'aaaa0003 paid_amount_not_known'])
  })

  it.each([
    ['Sun 27 Dec 14:00', '2026-12-27T14:00', '2026-12-27T15:30:00.000Z'],
    ['Mon 28 Dec 10:45', '2026-12-28T10:45', '2026-12-28T12:15:00.000Z'],
  ])('the private hire on %s: its own 90 minutes, the whole session, the group size for staff to confirm', (_name, startUTC, end) => {
    const plan = planned({ bookings: [ninety({ title: 'Private Session 90 minute', startUTC, people: '', pay: 'PAID', payOption: 'OFFLINE' })] })
    expect(plan.sessions).toEqual([expect.objectContaining({ service_type_id: PRIVATE.id, end_time: end, capacity: 10 })])
    expect(plan.bookings[0]).toMatchObject({ type: 'private', party_size: 1, paid_elsewhere: 'Paid on Wix' })
    expect(whys(plan)).toContain('aaaa0001 group_size_to_confirm')
  })

  it('Sunday 3 January’s goes into the 60-minute session at 10:45, with what was paid on Wix for staff, or the word to look it up', () => {
    const plan = planned({ bookings: [ninety({ startUTC: '2027-01-03T10:45', people: '2' })] }, { sessions: [session({ start_time: '2027-01-03T10:45:00.000Z', end_time: '2027-01-03T11:45:00.000Z' })] })
    expect(plan.sessions).toEqual([])
    expect(plan.bookings[0]).toMatchObject({ session_id: 'session-1', party_size: 2, end_time: '2027-01-03T11:45:00.000Z' })
    expect(plan.notes.find((one: Row) => one['why'] === 'ninety_now_sixty')).toMatchObject({ id: 'aaaa0001', people: 2, 'paid on Wix': 'not in the file, so look it up on Wix' })
    const paid = planned({ bookings: [ninety({ startUTC: '2027-01-03T10:45', people: '2', amount: '50' })] }, { sessions: [session({ start_time: '2027-01-03T10:45:00.000Z', end_time: '2027-01-03T11:45:00.000Z' })] })
    expect(paid.notes.find((one: Row) => one['why'] === 'ninety_now_sixty')).toMatchObject({ 'paid on Wix': '£50.00' })
  })

  it.each([
    ['another time', { startUTC: '2027-01-15T10:45' }],
    ['the right time, the other kind', { title: 'Private Session 90 minute' }],
    ['a title whose words don’t say which', { title: 'Sauna 90 minute' }],
  ])('any other is left out, and listed: %s', (_name, more) => {
    const plan = planned({ bookings: [ninety(more)] })
    expect([plan.bookings, plan.sessions, whys(plan)]).toEqual([[], [], ['aaaa0001 ninety_minutes']])
  })

  it('the rehearsal’s own time counts only in the rehearsal', () => {
    const rehearsal = ninety({ title: 'Private Session 90 minute', startUTC: '2027-01-16T10:00', people: '' })
    expect(planned({ bookings: [rehearsal] }).bookings).toEqual([])
    expect(planned({ bookings: [rehearsal], source: 'rehearsal' }).bookings).toHaveLength(1)
  })

  it('closes what it runs into that day, of any type, but never what has somebody on it, now or from this run', () => {
    const daySessions = [
      club({ id: 'public-1045' }),
      club({ id: 'private-1045', service: 'Contrast Therapy - Private 60 min' }),
      club({ id: 'public-1200', start_time: '2026-12-27T12:00:00.000Z', end_time: '2026-12-27T13:00:00.000Z' }),
      club({ id: 'long-0930', service: 'Contrast Therapy - Private 120 min', start_time: '2026-12-27T09:30:00.000Z', end_time: '2026-12-27T11:30:00.000Z', in_use: true }),
      club({ id: 'public-1215', start_time: '2026-12-27T12:15:00.000Z', end_time: '2026-12-27T13:15:00.000Z' }),
      club({ id: 'blocked', start_time: '2026-12-27T11:00:00.000Z', end_time: '2026-12-27T12:00:00.000Z', status: 'blocked' }),
    ]
    // public-1045 is the same type at the same time: it becomes the 90-minute one. public-1200 gets a booking from this run.
    const plan = planned(
      { bookings: [ninety(), booking({ key: 'aaaa0002', email: 'b@example.com', startUTC: '2026-12-27T12:00' })] },
      { daySessions, sessions: [session({ id: 'public-1045', start_time: '2026-12-27T10:45:00.000Z', end_time: '2026-12-27T11:45:00.000Z' }), session({ id: 'public-1200', start_time: '2026-12-27T12:00:00.000Z', end_time: '2026-12-27T13:00:00.000Z' })] }
    )
    expect(plan.lengthened).toEqual([{ session: expect.objectContaining({ id: 'public-1045', end_time: '2026-12-27T12:15:00.000Z', capacity: 1 }), was: { end_time: '2026-12-27T11:45:00.000Z', capacity: 6 } }])
    expect(plan.closing).toEqual([{ id: 'private-1045', for_session: 'public-1045', reason: 'Wix 90-minute session, 10:45 to 12:15' }])
    expect(whys(plan).filter((line) => /closed|left_open|lengthened/.test(line))).toEqual(['aaaa0001 session_lengthened', 'aaaa0001 session_closed', 'aaaa0001 left_open_has_a_booking', 'aaaa0001 left_open_has_a_booking'])
  })

  it('a club session of its type there with somebody on it: the 90-minute booking joins it, and staff are told', () => {
    const plan = planned({ bookings: [ninety()] }, { sessions: [session({ start_time: '2026-12-27T10:45:00.000Z', end_time: '2026-12-27T11:45:00.000Z', total_booked: 2 })], daySessions: [club({ id: 'session-1', in_use: true })] })
    expect([plan.sessions, plan.lengthened, plan.closing]).toEqual([[], [], []])
    expect(plan.bookings[0]).toMatchObject({ session_id: 'session-1' })
    expect(whys(plan)).toContain('aaaa0001 ninety_in_a_sixty')
  })

  it.each([
    ['17:00', '17:30'],
    ['18:15', '18:45'],
  ])('Sunday 3 January’s %s is brought in at %s, and says from when', (from, to) => {
    const plan = planned({ bookings: [booking({ startUTC: `2027-01-03T${from}`, title: 'Friday-Sunday Contrast Therapy 60 Minute' })] }, { sessions: [session({ start_time: `2027-01-03T${to}:00.000Z` })] })
    expect(plan.bookings[0]).toMatchObject({ session_id: 'session-1', start_time: `2027-01-03T${to}:00.000Z`, moved_from: `2027-01-03T${from}` })
    expect(plan.notes.find((one: Row) => one['why'] === 'moved_to_a_new_time')).toMatchObject({ from: `2027-01-03T${from}`, to: `2027-01-03T${to}` })
    // Any other booking at a time we have no session for is still a one-off, as before, and never moved.
    expect(planned({ bookings: [booking({ startUTC: '2027-01-09T17:00' })] }, { madeUpTo: '2027-03-27' }).bookings[0]).toMatchObject({ moved_from: null, start_time: '2027-01-09T17:00:00.000Z' })
  })

  it('W128: the Sundays after it run from 10 January to the last day sessions are made, that day too', () => {
    const days = (lastDay: string | null) => [...new Set([...sundayMoves(lastDay).keys()].map((at: string) => at.slice(0, 10)))]
    expect(days('2027-03-27')).toEqual(['2027-01-10', '2027-01-17', '2027-01-24', '2027-01-31', '2027-02-07', '2027-02-14', '2027-02-21', '2027-02-28', '2027-03-07', '2027-03-14', '2027-03-21'])
    expect(days('2027-03-28').at(-1)).toBe('2027-03-28')
    expect([days('2027-01-09'), days(null)]).toEqual([[], []])
    expect([...sundayMoves('2027-01-16')]).toEqual([['2027-01-10T14:30', '2027-01-10T15:00'], ['2027-01-10T17:00', '2027-01-10T17:30'], ['2027-01-10T18:15', '2027-01-10T18:45']])
    // readFacts asks the band of each new time too, in case a one-off has to be made there.
    expect(startsOf(files() as never, '2027-01-16')).toEqual(expect.arrayContaining(['2027-01-10T15:00:00.000Z', '2027-01-10T17:30:00.000Z', '2027-01-10T18:45:00.000Z']))
  })

  it.each([
    ['2027-01-10', '14:30', '15:00'],
    ['2027-01-17', '17:00', '17:30'],
    ['2027-03-21', '18:15', '18:45'],
  ])('W128: a public booking on Sunday %s at %s is brought into our %s session; a private one, a 90-minute one and a later Sunday’s are not moved', (day, from, to) => {
    const known = { madeUpTo: '2027-03-21', sessions: [session({ start_time: `${day}T${to}:00.000Z`, end_time: `${day}T20:00:00.000Z` })] }
    const at = (more: Row = {}, facts_: Row = known) => planned({ bookings: [booking({ startUTC: `${day}T${from}`, title: 'Friday-Sunday Contrast Therapy 60 Minute', ...more })] }, facts_)
    const plan = at()
    expect(plan.sessions).toEqual([])
    expect(plan.bookings[0]).toMatchObject({ session_id: 'session-1', start_time: `${day}T${to}:00.000Z`, moved_from: `${day}T${from}` })
    expect(whys(plan)).toEqual(['aaaa0001 moved_to_a_new_time', 'aaaa0001 paid_amount_not_known'])
    expect(at({ title: 'Private Session 60 minute' }).bookings[0]).toMatchObject({ moved_from: null, start_time: `${day}T${from}:00.000Z` })
    expect(whys(at({ title: 'Contrast Therapy 90 minute' }))).toEqual(['aaaa0001 ninety_minutes'])
    expect(at({}, { ...known, madeUpTo: '2027-01-09' }).bookings[0]).toMatchObject({ moved_from: null, start_time: `${day}T${from}:00.000Z` })
  })
})

describe('gift cards', () => {
  it('keeps the code, the balance, the expiry and who it was for', () => {
    const plan = planned({ giftCards: [giftCard({ recipientEmail: 'r@example.com', recipientName: 'Ray', buyerEmail: 'ann@example.com' })] })
    expect(plan.giftCards[0]).toMatchObject({
      code: 'ABCD-EF12-3456-7890', original_value: '40.00', remaining_balance: '25.50', expiry_date: '2027-06-30', issue_date: '2026-06-30',
      recipient_email: 'r@example.com', recipient_name: 'Ray', purchaser_id: plan.customers[0].id,
    })
    expect(plan.counts).toMatchObject({ giftCards: 1, giftCardsValue: '25.50' })
  })

  it('one with no expiry never expires; one with no code isn’t imported; one of ours is never doubled', () => {
    const plan = planned({ giftCards: [giftCard({ expires: '' }), giftCard({ id: 'card-2', code: '' }), giftCard({ id: 'card-3', code: 'zzzz 1111' })] }, { codesHere: new Set(['ZZZZ1111']) })
    expect(plan.giftCards.map((row: Row) => row.expiry_date)).toEqual(['2099-12-31'])
    expect(whys(plan)).toEqual(['card-1 no_expiry', 'card-2 code_to_come', 'card-3 code_is_ours_already'])
    expect(() => planned({ giftCards: [giftCard(), giftCard({ code: 'ABCDEF1234567890' })] })).toThrow('same code')
  })
})

describe('the report', () => {
  it('says nothing about a person, nor a whole gift card code', () => {
    const given = files({
      contacts: [contact('ann@example.com', { phone: '07700900101', news: 'Subscribed' })],
      orders: [order({ pay: 'UNPAID' }), order({ email: 'stranger@example.com', status: 'PAUSED' })],
      bookings: [booking({ people: '' })],
      giftCards: [giftCard({ recipientEmail: 'ray@example.com', recipientName: 'Raymond' }), giftCard({ id: '', row: 3, code: 'QWER-TYUI', expires: '' })],
    })
    const known = facts()
    const text = reportOf({ plan: makePlan(given as never, known as never, randomUUID as never), files: given, facts: known, mode: 'dry run', result: null } as never)
    for (const secret of ['@', '07700900101', 'Ann', 'Other', 'Raymond', 'ABCD', 'QWER']) expect(text).not.toContain(secret)
    expect(text).toContain('- row 3 (expiry: 2099-12-31)')
  })
})
