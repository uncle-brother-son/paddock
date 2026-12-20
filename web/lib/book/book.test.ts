import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { bagBookingSchema } from '@/contracts'
import answers from '@/lib/sanity/sample-answers.json'
import { isBagItem } from '@/lib/shop/bag'

import { bookingDaysAddress, bookingDaysFrom, bookingQuoteAddress, bookingQuoteFrom, sessionsAddress, sessionsFrom, type BookingQuote, type DaySessions, type PrivateSession, type PublicSession } from './api'
import {
  ACCOUNT_BAR_LOG_IN,
  addDays,
  addMonths,
  bookingSummary,
  chosenSession,
  dayName,
  groupFor,
  groupLine,
  loggedInAs,
  londonToday,
  monthOf,
  monthTitle,
  monthWeeks,
  MOST_OF_AN_ADD_ON,
  peopleLine,
  peopleOn,
  perPerson,
  privateBand,
  rowPrice,
  rowTotal,
  sessionPicture,
  sessionRowWords,
  sessionTime,
  spotsLine,
  viewNote,
  type BookAddOn,
} from './book'

// Brief W77: the booking panel (WQ64-WQ66). What it writes, how it lays a month out, what it makes of W77a's three
// routes' answers, the add-ons it is given, and the one sum made on the site ("Total to pay"). The panel itself is
// watched in a browser (components/book/*.stories.tsx).

const fetched = vi.hoisted(() => vi.fn())
const readShopAddons = vi.hoisted(() => vi.fn())
vi.mock('@sanity/client', () => ({ createClient: () => ({ fetch: fetched }) }))
vi.mock('next/server', () => ({ connection: async () => undefined }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), cache: <T>(read: T) => read }))
vi.mock('next/cache', () => ({ unstable_cache: <T>(read: T): T => read }))
vi.mock('@/server/rules/shop/reads', () => ({ readShop: vi.fn(), readShopGiftCard: vi.fn() }))
vi.mock('@/server/rules/shop/events', () => ({ readShopEvents: vi.fn(), readShopEvent: vi.fn() }))
vi.mock('@/server/rules/shop/booking', () => ({ readShopAddons }))

const { bookAddOns, readBookAddOns, readBookSessionPictures } = await import('./read')

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fetched.mockReset()
  readShopAddons.mockReset()
})

// W90d4 (WQ183): each session names its session type's Sanity document (the sample read's `service-contrast` has a
// picture); a session type with no Sanity document names none.
const PUBLIC: PublicSession = {
  id: '3333b108-0000-4000-8000-000000000001',
  startsAt: '2026-11-26T07:00:00+00:00',
  minutes: 60,
  service: 'Contrast Therapy',
  sanityServiceTypeId: 'service-contrast',
  band: 'Off-Peak',
  state: 'bookable',
  mostPeople: 6,
  spotsLeft: 6,
  price: '15.00',
}
const PRIVATE: PrivateSession = {
  id: '2d8b075b-0000-4000-8000-000000000002',
  startsAt: '2026-11-26T07:00:00+00:00',
  minutes: 60,
  service: 'Contrast Therapy - Private 60 min',
  sanityServiceTypeId: null,
  band: 'Off-Peak',
  state: 'bookable',
  mostPeople: 10,
  prices: [
    { from: 1, to: 6, price: '90.00' },
    { from: 7, to: 7, price: '105.00' },
    { from: 8, to: 8, price: '120.00' },
    { from: 9, to: 9, price: '135.00' },
    { from: 10, to: 10, price: '150.00' },
  ],
}
/** A day as the sessions route answers it (briefs/W77a-logs/live-read.txt, cut to one session of each kind). */
const DAY: DaySessions = { date: '2026-11-26', mostPeople: { public: 6, private: 10 }, public: [PUBLIC], private: [{ minutes: 60, sessions: [PRIVATE] }] }
const QUOTE: BookingQuote = {
  session: PUBLIC.id,
  people: 3,
  reason: null,
  mostPeople: 6,
  total: '45.00',
  lines: [
    { who: 'you', people: 1, each: '15.00', total: '15.00' },
    { who: 'guests', people: 2, each: '15.00', total: '30.00' },
  ],
}

describe('days and months', () => {
  it("today is London's date, whatever the visitor's clock says", () => {
    expect(londonToday(new Date('2026-11-25T12:00:00Z'))).toBe('2026-11-25')
    // Winter: London is on UTC, so a minute before midnight is still the 25th.
    expect(londonToday(new Date('2026-11-25T23:59:00Z'))).toBe('2026-11-25')
    // Summer: London is an hour ahead, so 23:30 UTC is already tomorrow there.
    expect(londonToday(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-02')
    expect(londonToday(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-31')
  })

  it('a month on, a month back, across the year; a day on, across the month', () => {
    expect([addMonths('2026-11', 1), addMonths('2026-12', 1), addMonths('2027-01', -1), addMonths('2026-11', 0), addMonths('2026-11', 14)]).toEqual(['2026-12', '2027-01', '2026-12', '2026-11', '2028-01'])
    expect([addDays('2026-11-30', 1), addDays('2026-12-01', -1), addDays('2026-12-31', 1), addDays('2028-02-28', 1), addDays('2026-11-12', 7), addDays('2026-11-12', -7)]).toEqual([
      '2026-12-01',
      '2026-11-30',
      '2027-01-01',
      '2028-02-29',
      '2026-11-19',
      '2026-11-05',
    ])
    expect(monthOf('2026-11-26')).toBe('2026-11')
  })

  it('a month is six weeks of seven, Monday first, blank where a week has no day of it', () => {
    const november = monthWeeks('2026-11')
    expect(november.map((week) => week.length)).toEqual([7, 7, 7, 7, 7, 7])
    // As Figma draws it: the 1st is a Sunday, alone at the end of the first week, and the 30th alone at the start of the sixth.
    expect(november[0]).toEqual([null, null, null, null, null, null, '2026-11-01'])
    expect(november[1]).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'])
    expect(november[5]).toEqual(['2026-11-30', null, null, null, null, null, null])
    expect(november.flat().filter((day) => day !== null)).toHaveLength(30)
    // February 2027 starts on a Monday and fills four weeks: the last two are blank, and the card keeps its height.
    const february = monthWeeks('2027-02')
    expect(february[0]![0]).toBe('2027-02-01')
    expect(february[3]![6]).toBe('2027-02-28')
    expect([...february[4]!, ...february[5]!].every((day) => day === null)).toBe(true)
    // A leap year's February, and a 31-day month that needs all six.
    expect(monthWeeks('2028-02').flat().filter((day) => day !== null)).toHaveLength(29)
    expect(monthWeeks('2026-08')[5]![0]).toBe('2026-08-31')
  })

  // W78a (WQ69): the heading over a day's sessions is the site's one formatter's (lib/dates.ts, tested there).
  it('writes a month as the designs do, and names a calendar day for a screen reader with its year', () => {
    expect(monthTitle('2026-11')).toBe('November 2026')
    expect(dayName('2026-11-12')).toBe('Thursday 12 November 2026')
  })
})

describe("a session's row", () => {
  it("the time is London's clock, in winter and in summer", () => {
    expect(sessionTime('2026-11-26T07:00:00+00:00')).toBe('07:00')
    // W77a gives the moment with the UK's own offset: 08:00 in July is 07:00 UTC, and still 08:00 on the row.
    expect(sessionTime('2026-07-01T08:00:00+01:00')).toBe('08:00')
    expect(sessionTime('2026-07-01T07:00:00Z')).toBe('08:00')
    expect(sessionTime('not a moment')).toBe('')
  })

  it('a price as drawn, the spots left, and a private band', () => {
    expect([rowPrice('15.00'), rowPrice('105.00'), rowPrice('4.50')]).toEqual(['£15', '£105', '£4.50'])
    expect([spotsLine(3), spotsLine(1), spotsLine(6)]).toEqual(['3 Spots Left', '1 Spot Left', '6 Spots Left'])
    expect(privateBand('Off-Peak')).toBe('Private - Off-Peak')
  })

  it('W111: nobody is chosen until the visitor chooses; a booking being changed starts at its own number, within what the session allows', () => {
    const [three, two] = [{ id: 'a', mostPeople: 3 }, { id: 'b', mostPeople: 2 }]
    expect([peopleOn({}, three, 0), peopleOn({ a: 2 }, three, 0), peopleOn({ a: 2 }, two, 0)]).toEqual([0, 2, 0])
    // The spaces went down since it was chosen: never more than are left.
    expect([peopleOn({ a: 5 }, three, 0), peopleOn({}, three, 3), peopleOn({}, two, 3), peopleOn({ b: 0 }, two, 3)]).toEqual([3, 3, 2, 0])
    expect([perPerson('15.00'), perPerson('17.50')]).toEqual(['£15 per person', '£17.50 per person'])
  })

  it("a private session's price is its size group's, by how many people the stepper is on", () => {
    expect([1, 4, 6].map((people) => groupFor(PRIVATE, people)?.price)).toEqual(['90.00', '90.00', '90.00'])
    expect([7, 8, 10].map((people) => groupFor(PRIVATE, people)?.price)).toEqual(['105.00', '120.00', '150.00'])
    // More than any group holds, or a size with no price of its own: none, never a guess.
    expect(groupFor(PRIVATE, 11)).toBeNull()
    expect(groupFor({ prices: [{ from: 1, to: 6, price: '90.00' }, { from: 8, to: 8, price: '120.00' }] }, 7)).toBeNull()
    expect([groupLine({ from: 1, to: 6 }), groupLine({ from: 7, to: 7 }), groupLine({ from: 1, to: 1 })]).toEqual(['1-6 People', '7 People', '1 Person'])
  })

  it("W115 (WQ390): under a private session's price, its smallest group with nobody chosen, then the people chosen", () => {
    const words = (people: number, session: PrivateSession = PRIVATE) => sessionRowWords(session, people, false)
    expect([0, 1, 2, 6, 7, 8, 10].map((people) => [people, words(people)])).toEqual([
      [0, { price: '£90', left: '1-6 People' }],
      [1, { price: '£90', left: '1 Person' }],
      [2, { price: '£90', left: '2 People' }],
      [6, { price: '£90', left: '6 People' }],
      [7, { price: '£105', left: '7 People' }],
      [8, { price: '£120', left: '8 People' }],
      [10, { price: '£150', left: '10 People' }],
    ])
    // A smallest group of one is said as one: "7 People" at 0 for a session whose groups start at 7.
    expect(words(0, { ...PRIVATE, prices: PRIVATE.prices.slice(1) })).toEqual({ price: '£105', left: '7 People' })
    // A number no group prices says nothing under the price (the quote refuses it), as before.
    expect(words(7, { ...PRIVATE, prices: [{ from: 1, to: 6, price: '90.00' }, { from: 8, to: 8, price: '120.00' }] }).left).toBe('')
    // Full: "Fully booked" under the smallest group's price, as now.
    expect(sessionRowWords({ ...PRIVATE, state: 'full', mostPeople: 0 }, 0, true)).toEqual({ price: '£90', left: 'Fully booked' })
    expect([peopleLine(1), peopleLine(2), peopleLine(7)]).toEqual(['1 Person', '2 People', '7 People'])
  })

  it("W115 (WQ390): a public session's price is one person's with nobody chosen, then the total for the people chosen, each band its own", () => {
    const peak: PublicSession = { ...PUBLIC, band: 'Peak', price: '17.50' }
    const words = (session: PublicSession, people: number) => sessionRowWords(session, people, false)
    expect([0, 1, 3].map((people) => words(PUBLIC, people))).toEqual([
      { price: '£15 per person', left: '6 Spots Left' },
      { price: '£15', left: '6 Spots Left' },
      { price: '£45', left: '6 Spots Left' },
    ])
    expect([0, 1, 3].map((people) => words(peak, people).price)).toEqual(['£17.50 per person', '£17.50', '£52.50'])
    // Full: as now.
    expect(sessionRowWords({ ...PUBLIC, state: 'full', spotsLeft: 0, mostPeople: 0 }, 0, true)).toEqual({ price: '£15 per person', left: 'Fully booked' })
  })

  it("W115: a row's total is the session's price times the people in whole pence, as the Worker's booking quote adds a visitor's seats", () => {
    // The Worker's own figures (server/rules/shop/booking.test.ts, "a group's price"): 25.00 for 5 is 125.00, 19.99 for 6 is 119.94.
    expect([rowTotal('25.00', 5), rowTotal('19.99', 6), rowTotal('0.10', 3), rowTotal('165.00', 10), rowTotal('15.00', 1)]).toEqual(['£125', '£119.94', '£0.30', '£1,650', '£15'])
  })

  it("the line under the heading carries W77a's own number", () => {
    expect(viewNote('public', DAY.mostPeople.public)).toBe('Public sessions are shared. Up to 6 guests per session.')
    expect(viewNote('private', DAY.mostPeople.private)).toBe('You have the whole venue. Up to 10 guests per session.')
    expect(viewNote('public', 8)).toBe('Public sessions are shared. Up to 8 guests per session.')
  })
})

describe("what W77a's routes answer", () => {
  const ok = (data: unknown) => ({ ok: true, data })

  it('each read asks its own route, with what it is given in the address', () => {
    expect(bookingDaysAddress('2026-11')).toBe('/api/v1/shop/booking-days?month=2026-11')
    expect(sessionsAddress('2026-11-26')).toBe('/api/v1/shop/sessions?date=2026-11-26')
    expect(bookingQuoteAddress(PUBLIC.id, 3)).toBe(`/api/v1/shop/booking-quote?session=${PUBLIC.id}&people=3`)
  })

  it("a month's days: its own answer, or nothing", () => {
    const days = { month: '2026-11', publicDays: ['2026-11-26', '2026-11-27'], privateDays: ['2026-11-26'], firstDay: '2026-11-26', lastDay: '2027-03-03' }
    expect(bookingDaysFrom(ok(days), '2026-11')).toEqual(days)
    expect(bookingDaysFrom(ok({ ...days, firstDay: null, lastDay: null }), '2026-11')).toEqual({ ...days, firstDay: null, lastDay: null })
    // Another month's answer, a refusal, a list that isn't one, or no answer at all.
    expect(bookingDaysFrom(ok(days), '2026-12')).toBeNull()
    expect(bookingDaysFrom({ ok: false, error: { code: 'VALIDATION' } }, '2026-11')).toBeNull()
    expect(bookingDaysFrom(ok({ ...days, publicDays: 'all' }), '2026-11')).toBeNull()
    expect(bookingDaysFrom(ok({ ...days, privateDays: [26] }), '2026-11')).toBeNull()
    expect(bookingDaysFrom(null, '2026-11')).toBeNull()
  })

  it("a day's sessions: its own answer whole, or nothing", () => {
    expect(sessionsFrom(ok(DAY), '2026-11-26')).toEqual(DAY)
    expect(sessionsFrom(ok({ ...DAY, public: [], private: [] }), '2026-11-26')).toEqual({ ...DAY, public: [], private: [] })
    expect(sessionsFrom(ok(DAY), '2026-11-27')).toBeNull()
    // One session it can't read spoils the day: never half a list.
    expect(sessionsFrom(ok({ ...DAY, public: [PUBLIC, { ...PUBLIC, price: null }] }), '2026-11-26')).toBeNull()
    expect(sessionsFrom(ok({ ...DAY, public: [{ ...PUBLIC, state: 'blocked' }] }), '2026-11-26')).toBeNull()
    expect(sessionsFrom(ok({ ...DAY, private: [{ minutes: 60, sessions: [{ ...PRIVATE, prices: [{ from: 1, to: 6 }] }] }] }), '2026-11-26')).toBeNull()
    expect(sessionsFrom(ok({ ...DAY, mostPeople: { public: 6 } }), '2026-11-26')).toBeNull()
    expect(sessionsFrom({ ok: false }, '2026-11-26')).toBeNull()
    // W90d4 (WQ183): a session type's Sanity id is a text or null, as the route answers it: anything else spoils the day.
    expect(sessionsFrom(ok({ ...DAY, public: [{ ...PUBLIC, sanityServiceTypeId: null }] }), '2026-11-26')?.public[0]?.sanityServiceTypeId).toBeNull()
    expect(sessionsFrom(ok({ ...DAY, public: [{ ...PUBLIC, sanityServiceTypeId: 7 }] }), '2026-11-26')).toBeNull()
    const older: Record<string, unknown> = { ...PUBLIC }
    delete older.sanityServiceTypeId
    expect(sessionsFrom(ok({ ...DAY, public: [older] }), '2026-11-26')).toBeNull()
  })

  it("a group's price: the answer for that session and that many people, or nothing", () => {
    expect(bookingQuoteFrom(ok(QUOTE), PUBLIC.id, 3)).toEqual(QUOTE)
    const refused = { session: PUBLIC.id, people: 7, reason: 'too_many', mostPeople: 6, total: null, lines: [] }
    expect(bookingQuoteFrom(ok(refused), PUBLIC.id, 7)).toEqual(refused)
    // Another session's, another count's, a reason it doesn't know, or "bookable" with no price.
    expect(bookingQuoteFrom(ok(QUOTE), PRIVATE.id, 3)).toBeNull()
    expect(bookingQuoteFrom(ok(QUOTE), PUBLIC.id, 2)).toBeNull()
    expect(bookingQuoteFrom(ok({ ...refused, reason: 'because' }), PUBLIC.id, 7)).toBeNull()
    expect(bookingQuoteFrom(ok({ ...QUOTE, total: null }), PUBLIC.id, 3)).toBeNull()
    expect(bookingQuoteFrom(ok({ ...QUOTE, lines: [{ who: 'everyone', people: 3, each: null, total: '45.00' }] }), PUBLIC.id, 3)).toBeNull()
  })
})

describe('"Your booking"', () => {
  const addOn = (id: string, name: string, price: string): BookAddOn => ({ id, name, price, picture: null })
  const ADD_ONS = [addOn('towel', 'One Towel Hire', '3.00'), addOn('knoll', 'High Brown Knoll', '5.00'), addOn('coffee', 'Cold Brew', '4.50'), addOn('tea', 'Tea', '0.10')]

  it('the session chosen carries booking-quote\'s own total; a refusal chooses nothing', () => {
    // W90d4 (WQ183): the session chosen keeps its session type's Sanity id, by which its picture is found for the bag.
    expect(chosenSession('public', PUBLIC, 3, QUOTE)).toEqual({
      view: 'public',
      session: { id: PUBLIC.id, startsAt: PUBLIC.startsAt, minutes: 60, service: 'Contrast Therapy', band: 'Off-Peak', sanityServiceTypeId: 'service-contrast' },
      people: 3,
      group: null,
      total: '45.00',
    })
    expect(chosenSession('public', PUBLIC, 7, { session: PUBLIC.id, people: 7, reason: 'too_many', mostPeople: 6, total: null, lines: [] })).toBeNull()
    expect(chosenSession('public', PUBLIC, 1, { session: PUBLIC.id, people: 1, reason: 'closed', mostPeople: 0, total: null, lines: [] })).toBeNull()
    const group: BookingQuote = { session: PRIVATE.id, people: 4, reason: null, mostPeople: 10, total: '90.00', lines: [{ who: 'group', people: 4, each: null, total: '90.00' }] }
    expect(chosenSession('private', PRIVATE, 4, group)).toMatchObject({ view: 'private', people: 4, group: { from: 1, to: 6 }, total: '90.00' })
  })

  it('a public booking: one people line with the quote\'s total, and nothing added to it', () => {
    const one = bookingSummary(chosenSession('public', PUBLIC, 1, { ...QUOTE, people: 1, total: '15.00', lines: [QUOTE.lines[0]!] })!, ADD_ONS, {})
    expect(one).toEqual({
      service: 'Contrast Therapy',
      when: '07:00 - Thursday 26 November',
      startsAt: '2026-11-26T07:00:00+00:00',
      detail: '60 min - Public - Off-Peak',
      people: { key: 'people', label: '1 Person', value: '£15' },
      addOns: [],
      total: '£15',
    })
    const three = bookingSummary(chosenSession('public', PUBLIC, 3, QUOTE)!, ADD_ONS, {})
    expect([three.people.label, three.people.value, three.total]).toEqual(['3 People', '£45', '£45'])
  })

  it("a private booking says which group's price it is, and has no band in its line", () => {
    const quote = (people: number, total: string): BookingQuote => ({ session: PRIVATE.id, people, reason: null, mostPeople: 10, total, lines: [{ who: 'group', people, each: null, total }] })
    const four = bookingSummary(chosenSession('private', PRIVATE, 4, quote(4, '90.00'))!, ADD_ONS, {})
    expect([four.detail, four.people.label, four.people.value, four.total]).toEqual(['60 min - Private', '4 People - Group price for 1 to 6', '£90', '£90'])
    const seven = bookingSummary(chosenSession('private', PRIVATE, 7, quote(7, '105.00'))!, ADD_ONS, {})
    expect([seven.people.label, seven.people.value]).toEqual(['7 People - Group price for 7', '£105'])
    const alone = bookingSummary(chosenSession('private', PRIVATE, 1, quote(1, '90.00'))!, ADD_ONS, {})
    expect(alone.people.label).toBe('1 Person - Group price for 1 to 6')
  })

  it('each add-on chosen has its line, in the add-ons\' own order, and the total is the lines added up in whole pence', () => {
    const summary = bookingSummary(chosenSession('public', PUBLIC, 3, QUOTE)!, ADD_ONS, { coffee: 3, towel: 2, knoll: 0, gone: 4 })
    expect(summary.addOns).toEqual([
      { key: 'towel', label: 'One Towel Hire × 2', value: '£6' },
      { key: 'coffee', label: 'Cold Brew × 3', value: '£13.50' },
    ])
    expect(summary.total).toBe('£64.50')
    // Pence that a sum in pounds gets wrong (0.10 three times is 0.30000000000000004): whole pence, so never.
    const pennies = bookingSummary(chosenSession('public', PUBLIC, 3, QUOTE)!, ADD_ONS, { tea: 3, coffee: 1 })
    expect([pennies.addOns.map((line) => line.value), pennies.total]).toEqual([['£4.50', '£0.30'], '£49.80'])
    expect(bookingSummary(chosenSession('public', PUBLIC, 3, QUOTE)!, ADD_ONS, { towel: 99 }).total).toBe('£342')
  })
})

describe('the add-ons the panel is given', () => {
  const ON_SALE = [
    { sanityId: 'addon-towel', name: 'Towel', category: 'amenities', price: '3.00' },
    { sanityId: 'addon-knoll', name: 'High Brown Knoll', category: 'food_drink', price: '5.00' },
    { sanityId: 'addon-robe', name: 'Robe', category: 'amenities', price: '6.00' },
    { sanityId: 'not-in-sanity', name: 'Massage', category: 'services', price: '35.00' },
  ]

  it("W77a's add-ons in W77a's order, each with its Sanity picture cut 4 by 5, or none", () => {
    const addOns = bookAddOns(ON_SALE, answers.addons)
    expect(addOns.map(({ id, name, price }) => [id, name, price])).toEqual([
      ['addon-towel', 'Towel', '3.00'],
      ['addon-knoll', 'High Brown Knoll', '5.00'],
      ['addon-robe', 'Robe', '6.00'],
      ['not-in-sanity', 'Massage', '35.00'],
    ])
    expect(addOns.map((addOn) => addOn.picture?.alt ?? null)).toEqual(['', 'A bottle of High Brown Knoll', null, null])
    const picture = addOns[1]!.picture!
    expect([picture.width, picture.height]).toEqual([120, 150])
    expect(picture.src).toContain('https://cdn.sanity.io/images/project/production/knoll-1200x1500.jpg')
    expect(picture.srcSet.split(', ').map((one) => one.split(' ')[1])).toEqual(['120w', '240w', '360w', '480w', '720w'])
    // An add-on Sanity has and the Worker does not sell is not offered.
    expect(addOns.some((addOn) => addOn.id === 'addon-tea')).toBe(false)
  })

  it('W92lmn2: the stepper stops at the most of one add-on that the Worker prices and the bag keeps; one more is refused by both', () => {
    const booking = (quantity: number) => ({ lineId: 'line-1', session: PUBLIC.id, people: 1, addOns: [{ addOn: 'addon-towel', quantity }] })
    const priced = (quantity: number) => bagBookingSchema.safeParse(booking(quantity)).success
    const kept = (quantity: number) => isBagItem({ ...booking(quantity), kind: 'booking', show: { name: 'Contrast Therapy', detail: null, picture: null } })
    expect([priced(MOST_OF_AN_ADD_ON), kept(MOST_OF_AN_ADD_ON)]).toEqual([true, true])
    expect([priced(MOST_OF_AN_ADD_ON + 1), kept(MOST_OF_AN_ADD_ON + 1)]).toEqual([false, false])
  })

  it('the frame stands without them: add-ons that can\'t be read are none, pictures that can\'t be read are left out', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    readShopAddons.mockResolvedValue(ON_SALE)
    fetched.mockResolvedValue(answers.addons)
    expect((await readBookAddOns()).map((addOn) => [addOn.id, addOn.picture !== null])).toEqual([['addon-towel', true], ['addon-knoll', true], ['addon-robe', false], ['not-in-sanity', false]])
    expect(said).not.toHaveBeenCalled()

    fetched.mockRejectedValue(new Error('Sanity is not reachable'))
    expect((await readBookAddOns()).map((addOn) => [addOn.id, addOn.picture])).toEqual(ON_SALE.map((addOn) => [addOn.sanityId, null]))
    expect(said).toHaveBeenCalledTimes(1)

    fetched.mockResolvedValue(answers.addons)
    readShopAddons.mockRejectedValue(new Error('The database connection is not set up'))
    expect(await readBookAddOns()).toEqual([])
    expect(said).toHaveBeenCalledTimes(2)
  })
})

// W90d4 (WQ183): a session's line in the bag (and so the checkout's summary) shows its session type's first Sanity
// picture. The frame reads them (lib/book/read.ts), the route says which session type a session is of, and the panel
// keeps the picture with the line it adds.
describe("W90d4 (WQ183): a session type's picture for the booking's line", () => {
  it('the frame reads each session type\'s first picture as a card draws it, by its Sanity id; one with none is left out', async () => {
    fetched.mockResolvedValue(answers.serviceTypePictures)
    const pictures = await readBookSessionPictures()
    expect(fetched).toHaveBeenCalledWith(expect.stringContaining('_type == "serviceType"'), {})
    expect(Object.keys(pictures)).toEqual(['service-contrast', 'service-private-60'])
    const picture = pictures['service-contrast']!
    // The shop's card cut (4 by 5, lib/shop/cards.ts), which the bag draws 96px wide.
    expect([picture.width, picture.height, picture.alt]).toEqual([360, 450, 'The sauna, lit'])
    expect(picture.src).toContain('https://cdn.sanity.io/images/project/production/sauna-1200x1500.jpg')
    expect(picture.srcSet.split(', ').map((one) => one.split(' ')[1])).toEqual(['360w', '240w', '480w', '720w', '960w'])
  })

  it('the frame stands without them: pictures that can\'t be read are none, and it says so once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    fetched.mockRejectedValue(new Error('Sanity is not reachable'))
    expect(await readBookSessionPictures()).toEqual({})
    expect(said).toHaveBeenCalledTimes(1)
    // An answer in a shape it shouldn't be is none too, never a fault in the frame.
    fetched.mockResolvedValue([{ id: 7 }])
    expect(await readBookSessionPictures()).toEqual({})
    expect(said).toHaveBeenCalledTimes(2)
  })

  it('the session chosen has its session type\'s picture, or none: no Sanity id, an id with no picture, a line kept before ids were answered', async () => {
    fetched.mockResolvedValue(answers.serviceTypePictures)
    const pictures = await readBookSessionPictures()
    const chosen = chosenSession('public', PUBLIC, 1, { ...QUOTE, people: 1, total: '15.00' })!
    expect(sessionPicture(chosen, pictures)?.alt).toBe('The sauna, lit')
    expect(sessionPicture(chosen, {})).toBeNull()
    // A private session whose type has no Sanity document, and one whose document has no picture.
    const group: BookingQuote = { session: PRIVATE.id, people: 4, reason: null, mostPeople: 10, total: '90.00', lines: [{ who: 'group', people: 4, each: null, total: '90.00' }] }
    expect(sessionPicture(chosenSession('private', PRIVATE, 4, group)!, pictures)).toBeNull()
    expect(sessionPicture({ session: { ...chosen.session, sanityServiceTypeId: 'service-private-120' } }, pictures)).toBeNull()
    // A line the bag kept from an earlier visit holds no id at all.
    const { id, startsAt, minutes, service, band } = chosen.session
    expect(sessionPicture({ session: { id, startsAt, minutes, service, band } }, pictures)).toBeNull()
    // An id is only ever read as its own entry, never as one of an object's built-in names.
    expect(sessionPicture({ session: { ...chosen.session, sanityServiceTypeId: 'constructor' } }, pictures)).toBeNull()
    expect(sessionPicture({ session: { ...chosen.session, sanityServiceTypeId: '__proto__' } }, pictures)).toBeNull()
  })

  it('the panel keeps it with the line it adds to the bag, however the booking leaves the panel', () => {
    const web = path.resolve(__dirname, '../..')
    const panel = readFileSync(path.join(web, 'components/modules/booking/BookingPanel.tsx'), 'utf8')
    // One place makes what the bag shows for a booking, and Add to bag, a saved bag line and Book now's way to the checkout all use it.
    expect(panel).toContain('picture: bagPicture(sessionPicture(session, sessionPictures)),')
    expect(panel.match(/picture: /g)).toHaveLength(1)
    expect(panel.match(/showOf\(chosen\)/g)).toHaveLength(2)
    expect(panel).not.toContain('picture: null')
    // The route's answer is where the id comes from (lib/book/api.ts), and the Worker's read answers it.
    expect(readFileSync(path.join(web, 'lib/book/api.ts'), 'utf8')).toContain('(session.sanityServiceTypeId === null || isText(session.sanityServiceTypeId)) &&')
    expect(readFileSync(path.join(web, 'lib/book/book.ts'), 'utf8')).toContain('return { view, session: { id, startsAt, minutes, service, band, sanityServiceTypeId }, people, group, total: quote.total }')
  })
})

describe('where the panel gets things from, and where it sends them', () => {
  const web = path.resolve(__dirname, '../..')
  const filesIn = (folder: string): string[] =>
    readdirSync(path.join(web, folder)).flatMap((name) => {
      const file = path.join(folder, name)
      return statSync(path.join(web, file)).isDirectory() ? filesIn(file) : /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\./.test(name) ? [file] : []
    })
  const source = (file: string) => readFileSync(path.join(web, file), 'utf8')

  const PANEL_COMPONENTS = ['components/ui/calendar', 'components/components/booking', 'components/components/cards', 'components/modules/booking']

  it('no page, component or rule of the panel uses server code: lib/shop/read.ts is still the one file that does', () => {
    // W79: the panel's components are in Figma's folders since (03 UI > Calendar, 04 Components > Booking and Cards,
    // 05 Modules > Booking).
    const users = ['app/book', ...PANEL_COMPONENTS, 'lib/book'].flatMap(filesIn).filter((file) => /['"](@\/server|(\.\.\/)+server)[/'"]/.test(source(file)))
    expect(users).toEqual([])
    expect(source('lib/shop/read.ts')).toContain("import { readShopAddons, type ShopAddon } from '@/server/rules/shop/booking'")
    expect(source('lib/book/read.ts')).toContain("import { readShopAddonsKept, type ShopAddon } from '@/lib/shop/read'")
  })

  it('the one sum is in lib/book/book.ts: no component works a figure out', () => {
    // The stories' samples (sample-book.ts) are not the site.
    for (const file of [...[...PANEL_COMPONENTS, 'app/book'].flatMap(filesIn), 'components/frame/FramePanelsHost.tsx'].filter((one) => !path.basename(one).startsWith('sample-'))) {
      expect(source(file), file).not.toMatch(/toFixed|parseFloat|inPence|penceAsPounds/)
    }
    expect(filesIn('lib/book').filter((file) => /inPence/.test(source(file)))).toEqual(['lib/book/book.ts'])
  })

  it('the days, sessions and prices are asked of the three public routes, never cached; Add to bag, Book now and Log in go to their one seam each', () => {
    expect(source('lib/book/api.ts')).toContain("fetch(address, { cache: 'no-store', ...(signal ? { signal } : {}) })")
    const panel = source('components/modules/booking/BookingPanel.tsx')
    expect(panel).toContain("import { addBookingForCheckout, addToBag, bagPicture, CHECKOUT_PAGE, replaceBooking, type BagShow, type BookedSession, type BookingLine } from '@/lib/shop/bag'")
    // W90a2 (WQ149): Book now is its own press: the Worker's answer (lib/book/book-now.ts), then the checkout (the
    // session added, opening nothing) or the order placed at once.
    expect(panel).toMatch(/onAddToBag=\{toBag\}[\s\S]*onBookNow=\{\(\) => void bookNowPress\(\)\}/)
    expect(panel.match(/addToBag\(/g)).toHaveLength(1)
    expect(panel.match(/addBookingForCheckout\(/g)).toHaveLength(1)
    expect(panel).toContain('const way = await bookNowWay(booked, token, bookNow.ask)')
    const accountBar = source('components/components/booking/AccountBar.tsx')
    expect(accountBar).toContain("import { signIn } from '@/lib/frame/sign-in'")
    expect(accountBar).toContain('<SecondaryButton onClick={() => signIn()}>Log in</SecondaryButton>')
    // W93c: the bar is handed the panel's way out to another page, and nothing else.
    expect(source('components/modules/booking/BookSessions.tsx')).toContain('<AccountBar {...(props.onLeave ? { onLeave: props.onLeave } : {})} />')
  })

  it('W93a (WQ233): the account bar reads who is signed in from the frame, as the panel does, and Log out is the frame’s own', () => {
    const accountBar = source('components/components/booking/AccountBar.tsx')
    expect(accountBar).toContain("import { useAccount } from '@/components/frame/useAccount'")
    expect(accountBar).toContain('const { state, logOut } = useAccount()')
    expect(accountBar).toContain("const me = state.status === 'signed_in' ? state.me : null")
    // One button in both states (the same place in the bar), so the keyboard's focus stays on it as it changes.
    expect(accountBar).toContain('{me ? <SecondaryButton onClick={onLogOut}>Log out</SecondaryButton> : <SecondaryButton onClick={() => signIn()}>Log in</SecondaryButton>}')
    // No session is ended anywhere but the frame's Log out.
    expect(accountBar).not.toMatch(/signOutHere|supabase/i)
    expect(accountBar.match(/logOut\(\)/g)).toHaveLength(1)
    // The panel reads the same state for Book now.
    expect(source('components/modules/booking/BookingPanel.tsx')).toContain("const signedIn = useAccount().state.status === 'signed_in'")
  })

  // W93c (W93a noticed 1): Log out in the panel, over an account page, left the page signed out and still drawn, so it
  // asked for a sign-in: the popup opened over the account page. The account's own Log out never did: it says the page
  // is leaving first. Both now say it in the one place (lib/account/leaving.ts; its own test holds the rule), and what
  // the page then does is held by the frame's story (FramePanelsHost.stories.tsx, "Log out over an account page").
  it('W93c: over an account page the bar’s Log out goes home first, by the panel’s way out, as the account’s own Log out does', () => {
    const accountBar = source('components/components/booking/AccountBar.tsx')
    // The page is asked only when there is a way to leave it; home is asked for before the session ends.
    expect(accountBar).toMatch(/const onLogOut = \(\) => \{\n\s+\/\/[^\n]*\n\s+if \(onLeave && leaveAccountPage\(\)\) onLeave\('\/'\)\n\s+void logOut\(\)\n\s+\}/)
    // The bar asks Next's router for nothing itself: the way home is the frame's (Book now's), which shuts the panel.
    expect(accountBar).not.toMatch(/useRouter|next\/navigation|history\./)
    const panel = source('components/modules/booking/BookingPanel.tsx')
    expect(panel).toMatch(/<BookSessions\n[\s\S]*?\{\.\.\.\(onLeave \? \{ onLeave \} : \{\}\)\}\n\s+\/>/)
    expect(source('components/frame/FramePanelsHost.tsx')).toMatch(/onLeave=\{\(address\) => \{\n\s+setBagOpen\(false\)\n\s+leaveBookFor\(address\)\n\s+\}\}/)

    // The account's page: it says it is drawn, asks whether it is leaving before it asks for a sign-in, and its own
    // Log out says it is leaving before it asks for the home page. It keeps no "leaving" of its own. W92o: an account
    // just closed from here asks for nothing either (its sign-in has gone, and its last page is being read).
    const shell = source('components/account/AccountShell.tsx')
    expect(shell).toContain('useEffect(() => accountPageDrawn(), [])')
    expect(shell).toMatch(/useEffect\(\(\) => \{\n\s+if \(hasClosed \|\| accountPageLeaving\(\)\) return\n\s+if \(state\.status === 'signed_out' \|\| state\.status === 'needs_details'\) \{\n\s+signIn\(/)
    expect(shell).toMatch(/const onLogOut = async \(\) => \{\n\s+leaveAccountPage\(\)\n\s+router\.push\('\/', \{ transitionTypes: PAGE_TRANSITION_TYPES \}\)\n\s+await logOut\(\)\n\s+\}/)
    expect(shell.indexOf('useEffect(() => accountPageDrawn(), [])')).toBeLessThan(shell.indexOf('if (hasClosed || accountPageLeaving()) return'))
    // W140: the one ref it keeps is the page it asked who is signed in again for (`askedFor`), never a leaving of its own.
    expect(shell).not.toMatch(/leaving\w*\s*=\s*useRef|leaving\.current/)
    expect([...shell.matchAll(/(\w+) = useRef/g)].map((found) => found[1])).toEqual(['askedFor'])
  })

  it('W93a (WQ233): the bar’s words, as drawn: the first name; with none held, the email', () => {
    expect(ACCOUNT_BAR_LOG_IN).toBe('Member? Log in to use your credits.')
    expect(loggedInAs({ firstName: 'Wayne', email: 'wayne@example.com' })).toBe('Logged in as Wayne')
    expect(loggedInAs({ firstName: ' Wayne ', email: 'wayne@example.com' })).toBe('Logged in as Wayne')
    expect(loggedInAs({ firstName: '', email: 'someone@example.com' })).toBe('Logged in as someone@example.com')
    expect(loggedInAs({ firstName: '  ', email: 'someone@example.com' })).toBe('Logged in as someone@example.com')
  })

  it('opening adds a history step for the same address, closing goes back from it, and at /book closing changes the address to / (WQ64)', () => {
    const host = source('components/frame/FramePanelsHost.tsx')
    // W132: the step also keeps the view it was opened on.
    expect(host).toContain("window.history.pushState({ [BOOK_STEP]: true, [BOOK_STEP_VIEW]: view }, '')")
    expect(host).toContain('if (onBookStep()) window.history.back()')
    expect(host).toContain("else if (window.location.pathname === BOOK_ADDRESS) window.history.replaceState(null, '', '/')")
    expect(host).toContain("window.addEventListener('popstate', changed)")
    expect(host).toContain('const bookOpen = stepOpen || atBook')
    // The frame puts it round everything, with the add-ons read beside the frame's own content. W90d4 (WQ183): and
    // the session types' pictures, which go to the panel.
    expect(source('components/frame/FrameShell.tsx')).toMatch(/<FramePanelsHost bookAddOns=\{bookAddOns\} bookPictures=\{bookPictures\}>[\s\S]*<\/FramePanelsHost>/)
    expect(source('components/frame/Frame.tsx')).toContain('const [content, bookAddOns, bookPictures] = await Promise.all([readFrame(), readBookAddOns(), readBookSessionPictures()])')
    expect(source('components/frame/Frame.tsx')).toContain('<FrameShell variant={variant} content={content} bookAddOns={bookAddOns} bookPictures={bookPictures}>')
    expect(host).toContain('{...(bookPictures ? { sessionPictures: bookPictures } : {})}')
  })

  // W90d2 (the W90d test run, test 7): Book now placed the order and the panel shut, but the page stayed where it was.
  // The way on went back the panel's history step and then asked Next for the new page; Next restores a history step
  // with priority and throws away a page asked for just before it. What the page then does is held by the stories
  // (components/frame/FramePanelsHost.stories.tsx) and was pressed on the real site (the W90d2 report); this holds the
  // code's shape, so a later tidy-up can't put the step back in the way.
  it("Book now's way on to another page never goes back the panel's step first: the step loses its mark and the new page takes its place (W90d2)", () => {
    const host = source('components/frame/FramePanelsHost.tsx')
    const leave = host.slice(host.indexOf('const leaveBookFor = useCallback('), host.indexOf('const editingItem'))
    expect(leave.length).toBeGreaterThan(200)
    expect(leave).not.toMatch(/history\.back|closeBook\(\)/)
    // Opened over a page: the step keeps its place and address without the mark (no address: Next follows nothing),
    // whoever watches the step is told, and the new page replaces it.
    expect(leave).toMatch(/window\.history\.replaceState\(null, ''\)\n\s+for \(const changed of watching\) changed\(\)\n\s+router\.replace\(address, \{ transitionTypes: PAGE_TRANSITION_TYPES \}\)/)
    // Only with no step of the panel's own (at /book, where the address holds it open; or already on that page) is it shut the ordinary way.
    expect(leave).toMatch(/if \(window\.location\.pathname === address\) return closeBookThen\(null\)\n\s+if \(!onBookStep\(\)\) \{\n\s+leavingTo\.current = address\n\s+return closeBookThen\(null\)\n\s+\}/)
    // The one step back in the frame is Close's (and Add to bag's, Save's and View your bag's, which go nowhere).
    expect(host.match(/window\.history\.back\(\)/g)).toHaveLength(1)
    // The frame's panel takes a story's own reads and Book now seams, and nothing else of the panel's.
    expect(host).toContain("type BookSeams = Pick<ComponentProps<typeof BookingPanel>, 'reads' | 'bookNow' | 'today'>")
  })
})
