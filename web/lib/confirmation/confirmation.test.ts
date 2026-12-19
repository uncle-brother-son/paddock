import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { waiverSignInputSchema, type OrderView } from '@/contracts/order-view'
import { confirmationAddress, isCheckoutPath, isDarkPagePath, receiptAddress } from '@/lib/routes/checkout'

import { askOrder, askWaiver, ORDER_VIEW_ADDRESS, signWaiver, WAIVER_SIGN_ADDRESS, WAIVER_VIEW_ADDRESS } from './api'
import { CLUB_MAP } from './calendar'
import { helpEmail } from './help'
import { ORDER_TOKEN_MARK, orderTokenKey, takeOrderToken, takeWaiverLink, WAIVER_LINK_KEY } from './link'
import { asksForPictures } from './pictures'
import { attendeeWaivers, beforeYouArrive, cardWords,confirmationSections, confirmationTotals, hasVisit, pictureAsk, picturedCard, receiptVatLine } from './order'
import { RECEIPT_COPY } from './words'

// W90c: the confirmation page, the receipt and a guest's waiver page. Three things are held here: the link's token
// reaches the Worker only in a request's body (brief item 4: "a test that no request made by these pages carries the
// token"); the page's cards and totals are the Worker's read, word for word, with no sum made; and the pages' own
// files keep to both.

const WEB = path.resolve(__dirname, '../..')
const TOKEN = 'made-up.link-token_1'
// W90d1: made up, but in the shape the Worker signs (server/http/link-token.ts): whose place it is, the row's id, and a
// token with dots of its own (`v1.<the second it ends>.<a signature of 43 characters>`). Five parts between dots, not
// three: while the link here had three, the page's own idea of a link was never tried on a real one, and it took none.
const SIGNATURE = 'made-up_signature-'.padEnd(43, '0')
const LINK = `guest.3f0c6f0e-1b7a-4a59-8f8e-1f2a3b4c5d6e.v1.1893456000.${SIGNATURE}`
const ATTENDEE_LINK = `attendee.7c9e6679-7425-40de-944b-e07fc1f90ae7.v1.1893456000.${SIGNATURE}`
const ORDER_ID = '0b6f1a52-7c1e-4d0a-9b1f-2f6f6a1c9d11'

type Sent = { address: string; method: string; headers: Record<string, string>; body: string }

/** The browser's fetch, standing in: notes what was sent and answers as told. */
function fetchAnswering(status: number, body: unknown): Sent[] {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', async (address: unknown, init?: RequestInit) => {
    sent.push({ address: String(address), method: init?.method ?? 'GET', headers: { ...((init?.headers as Record<string, string>) ?? {}) }, body: String(init?.body ?? '') })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  })
  return sent
}

const PENDING = { orderId: ORDER_ID, orderNumber: 'PAD-10482', status: 'pending', message: 'Still being confirmed.', order: null }
const NO_LONGER_VALID = { state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }

afterEach(() => vi.unstubAllGlobals())

describe('the link’s token goes to the Worker in a request’s body, and nowhere else', () => {
  it('a guest’s order read: a POST to the order’s own route, the token in the body, not in the address or a header', async () => {
    const sent = fetchAnswering(200, { ok: true, data: PENDING })
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'answer', answer: PENDING })
    expect(sent).toHaveLength(1)
    expect([sent[0]!.address, sent[0]!.method]).toEqual([`/api/v1/shop/orders/${ORDER_ID}/view`, 'POST'])
    expect(JSON.parse(sent[0]!.body)).toEqual({ token: TOKEN })
    expect(sent[0]!.address).not.toContain(TOKEN)
    expect(JSON.stringify(sent[0]!.headers)).not.toContain(TOKEN)
    expect(sent[0]!.address).not.toMatch(/[?#]/)
  })

  it('a signed-in customer’s order read: a GET with their login as its bearer, and no body', async () => {
    const sent = fetchAnswering(200, { ok: true, data: PENDING })
    await askOrder({ orderId: ORDER_ID, by: 'login', login: 'login-token' })
    expect([sent[0]!.address, sent[0]!.method, sent[0]!.body]).toEqual([`/api/v1/customer/orders/${ORDER_ID}`, 'GET', ''])
    expect(sent[0]!.headers).toEqual({ authorization: 'Bearer login-token' })
  })

  it('the waiver’s read and its Sign: the link in the body, the routes’ addresses fixed', async () => {
    const sent = fetchAnswering(200, { ok: true, data: NO_LONGER_VALID })
    expect(await askWaiver(LINK)).toEqual({ kind: 'answer', view: NO_LONGER_VALID })
    await signWaiver({ link: LINK, version: '2026-11-27T10:15:02Z', eventVersion: null })
    await signWaiver({ link: LINK, version: '2026-11-27T10:15:02Z', eventVersion: 'a1b2c3d4e5f6' })
    expect(sent.map((request) => [request.address, request.method])).toEqual([
      [WAIVER_VIEW_ADDRESS, 'POST'],
      [WAIVER_SIGN_ADDRESS, 'POST'],
      [WAIVER_SIGN_ADDRESS, 'POST'],
    ])
    expect(sent.map((request) => JSON.parse(request.body))).toEqual([
      { link: LINK },
      // The tick, and the version of what the page drew (W89f); the event's own only for an event with one.
      { link: LINK, agreed: true, version: '2026-11-27T10:15:02Z' },
      { link: LINK, agreed: true, version: '2026-11-27T10:15:02Z', eventVersion: 'a1b2c3d4e5f6' },
    ])
    for (const request of sent) {
      expect(request.address).not.toContain(LINK)
      expect(JSON.stringify(request.headers)).not.toContain(LINK)
      expect(request.headers).toEqual({ 'content-type': 'application/json' })
    }
  })

  it('W90d4 (WQ178): Sign for an event that asks only its own waiver says so: `version` goes as null, written into the body, with the event’s own', async () => {
    const sent = fetchAnswering(200, { ok: true, data: NO_LONGER_VALID })
    await signWaiver({ link: ATTENDEE_LINK, version: null, eventVersion: 'a1b2c3d4e5f6' })
    expect(JSON.parse(sent[0]!.body)).toEqual({ link: ATTENDEE_LINK, agreed: true, version: null, eventVersion: 'a1b2c3d4e5f6' })
    // Not left out: the Worker is told the page showed no Health & Safety waiver.
    expect(sent[0]!.body).toContain('"version":null')
    // Each body the page sends is one the Worker's own contract takes (a null version, one given, an event's or none).
    await signWaiver({ link: LINK, version: '2026-10-20', eventVersion: null })
    await signWaiver({ link: ATTENDEE_LINK, version: '2026-10-20', eventVersion: 'a1b2c3d4e5f6' })
    for (const request of sent) expect(waiverSignInputSchema.safeParse(JSON.parse(request.body)).success, request.body).toBe(true)
    expect(sent).toHaveLength(3)
  })

  it('the routes’ addresses hold only the order’s id', () => {
    expect([ORDER_VIEW_ADDRESS.customer('a/b'), ORDER_VIEW_ADDRESS.guest('a/b')]).toEqual(['/api/v1/customer/orders/a%2Fb', '/api/v1/shop/orders/a%2Fb/view'])
    expect([WAIVER_VIEW_ADDRESS, WAIVER_SIGN_ADDRESS]).toEqual(['/api/v1/shop/waivers/view', '/api/v1/shop/waivers/sign'])
  })

  it('"Find us" is the club’s address on a map: nothing of an order or a link', () => {
    expect(CLUB_MAP).toBe('https://www.google.com/maps/search/?api=1&query=The%20Paddock%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW')
  })
})

describe('what an order read comes to', () => {
  it('not found is the Worker’s own sentence; a login it won’t take is signed out; anything else is a fault', async () => {
    fetchAnswering(404, { ok: false, error: { code: 'NOT_FOUND', message: "We couldn't find that order." } })
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'not_found', message: "We couldn't find that order." })
    fetchAnswering(401, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })
    expect(await askOrder({ orderId: ORDER_ID, by: 'login', login: 'old' })).toEqual({ kind: 'signed_out' })
    // By a link there is no login to end: the same answer is a fault.
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'fault' })
    fetchAnswering(500, { ok: false, error: { code: 'INTERNAL', message: 'x' } })
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'fault' })
    fetchAnswering(200, { ok: true, data: { orderId: ORDER_ID } })
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await askOrder({ orderId: ORDER_ID, by: 'link', token: TOKEN })).toEqual({ kind: 'fault' })
    expect(await askWaiver(LINK)).toEqual({ kind: 'fault' })
    expect(await signWaiver({ link: LINK, version: 'v', eventVersion: null })).toEqual({ kind: 'fault' })
  })

  it('Sign refused: the Worker’s reason and words (the waiver changed, or can’t be read); a fault says nothing of signing', async () => {
    const changed = { reason: 'waiver_changed', message: 'The waiver has just been updated. Please read it again before signing.' }
    fetchAnswering(409, { ok: false, error: { code: 'CONFLICT', message: changed.message, details: changed } })
    expect(await signWaiver({ link: LINK, version: 'old', eventVersion: null })).toEqual({ kind: 'refused', ...changed })
    fetchAnswering(502, { ok: false, error: { code: 'INTERNAL', message: 'x' } })
    expect(await signWaiver({ link: LINK, version: 'v', eventVersion: null })).toEqual({ kind: 'fault' })
  })
})

/** A browser's window, as far as lib/confirmation/link.ts uses it. */
function browser(hash: string) {
  const kept = new Map<string, string>()
  const replaced: Array<[unknown, string, string]> = []
  const location = { pathname: `/checkout/confirmation/${ORDER_ID}`, search: '', hash }
  const state = { next: 'router state' }
  vi.stubGlobal('window', {
    location,
    history: {
      state,
      replaceState: (given: unknown, unused: string, address: string) => {
        replaced.push([given, unused, address])
        location.hash = ''
      },
    },
    sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
  })
  return { kept, replaced, location, state }
}

describe('the link in the address', () => {
  it('an order’s token: read after `#`, taken off the address where the page stands, kept in the tab for a reload', () => {
    const page = browser(`${ORDER_TOKEN_MARK}${encodeURIComponent('a token/with+odd=characters')}`)
    expect(takeOrderToken(ORDER_ID)).toBe('a token/with+odd=characters')
    // The address without what followed `#`: no navigation, the history step's own state kept.
    expect(page.replaced).toEqual([[page.state, '', `/checkout/confirmation/${ORDER_ID}`]])
    expect(page.kept.get(orderTokenKey(ORDER_ID))).toBe('a token/with+odd=characters')
    // A reload: nothing after `#` now, and the tab still has it. Another order's page has none.
    expect(takeOrderToken(ORDER_ID)).toBe('a token/with+odd=characters')
    expect(takeOrderToken('another-order')).toBeNull()
    expect(page.replaced).toHaveLength(1)
  })

  it('no token, or something else after `#`: nothing is read and the address is left alone', () => {
    for (const hash of ['', '#main', '#token', '#tokens=abc']) {
      const page = browser(hash)
      expect(takeOrderToken(ORDER_ID)).toBeNull()
      expect(page.replaced).toEqual([])
    }
    // An empty one, one too long for the Worker, or one that can't be read is taken off the address and not kept.
    for (const hash of [ORDER_TOKEN_MARK, `${ORDER_TOKEN_MARK}${'x'.repeat(201)}`, `${ORDER_TOKEN_MARK}%E0%A4%A`]) {
      const page = browser(hash)
      expect(takeOrderToken(ORDER_ID)).toBeNull()
      expect(page.replaced).toHaveLength(1)
      expect(page.kept.size).toBe(0)
    }
  })

  it('a waiver link: the whole of what follows `#`, when it is one; the page’s own `#main` is not', () => {
    // W90d1: as the Worker signs it, the link is five parts between dots (its token has two dots of its own).
    expect([LINK.split('.').length, ATTENDEE_LINK.split('.').length]).toEqual([5, 5])
    const page = browser(`#${LINK}`)
    page.location.pathname = '/waiver'
    expect(takeWaiverLink()).toBe(LINK)
    expect(page.replaced).toEqual([[page.state, '', '/waiver']])
    expect(page.kept.get(WAIVER_LINK_KEY)).toBe(LINK)
    expect(takeWaiverLink()).toBe(LINK)
    // Not a link: nothing, the page's own anchor, a kind with no row or no token, another kind, one too long.
    for (const hash of ['', '#main', '#guest', '#guest.row', '#guest.row.', '#guest..token', '#staff.row.signature', `#guest.row.${'x'.repeat(200)}`]) {
      const other = browser(hash)
      expect(takeWaiverLink(), hash).toBeNull()
      expect(other.replaced).toEqual([])
    }
    // An event attendee's link.
    const attendee = browser(`#${ATTENDEE_LINK}`)
    expect(takeWaiverLink()).toBe(ATTENDEE_LINK)
    expect(attendee.kept.get(WAIVER_LINK_KEY)).toBe(ATTENDEE_LINK)
  })

  it('a browser that refuses the tab’s storage still reads the link (it lasts as long as the page)', () => {
    vi.stubGlobal('window', {
      location: { pathname: '/waiver', search: '', hash: `#${LINK}` },
      history: { state: null, replaceState: () => {} },
      get sessionStorage(): never {
        throw new Error('refused')
      },
    })
    expect(takeWaiverLink()).toBe(LINK)
  })
})

const NO_TOTALS: OrderView['totals'] = { subtotal: '0.00', discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [], totalPaid: '0.00', vatIncluded: null }
const ORDER: OrderView = {
  placedAt: '2026-11-01T10:15:00Z',
  payment: 'paid',
  channel: 'online',
  paidBy: 'card',
  customer: { firstName: 'Bob', email: 'bob@example.com' },
  memberships: [],
  membershipCharges: [],
  passes: [],
  bookings: [],
  events: [],
  products: [],
  standaloneAddOns: [],
  giftCards: [],
  delivery: null,
  totals: NO_TOTALS,
  card: { brand: 'visa', last4: '1234', wallet: null },
}
const BOOKING: OrderView['bookings'][number] = {
  bookingId: 'b1',
  name: 'Contrast Therapy',
  sanityServiceTypeId: null,
  startsAt: '2026-11-12T08:00:00+00:00',
  endsAt: '2026-11-12T09:00:00+00:00',
  minutes: 60,
  type: 'public',
  band: 'Off-Peak',
  people: 2,
  status: 'confirmed',
  upcoming: true,
  seats: [
    { holder: true, name: 'Bob Test', email: 'bob@example.com', price: '0.00', paidBy: 'membership_credit', waiverSigned: true },
    { holder: false, name: 'Jim Test', email: 'jim@example.com', price: '15.00', paidBy: 'paid', waiverSigned: false },
    { holder: false, name: 'Ann Test', email: null, price: null, paidBy: null, waiverSigned: false },
  ],
  paidTowards: null,
  hirePrice: null,
  addons: [
    { name: 'One Towel Hire', sanityAddonId: null, quantity: 1, price: '3.00', credit: false, prepared: true, removed: false },
    { name: 'Cold Brew', sanityAddonId: null, quantity: 2, price: '0.00', credit: true, prepared: false, removed: false },
    { name: 'Robe', sanityAddonId: null, quantity: 1, price: '5.00', credit: false, prepared: false, removed: true },
  ],
  calendar: { uid: 'booking-b1@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
}
const EVENT: OrderView['events'][number] = {
  eventBookingId: 'e1',
  name: 'Aufguss',
  sanityEventId: 'event-aufguss',
  startsAt: '2026-12-27T16:00:00+00:00',
  endsAt: null,
  places: 2,
  status: 'confirmed',
  upcoming: true,
  attendees: [
    { holder: true, name: 'Bob Test', email: 'bob@example.com', price: '20.00', priceLevel: 'herd', waiverSigned: true, eventWaiverSigned: false, cancelled: false },
    { holder: false, name: 'Jim Test', email: 'jim@example.com', price: '25.00', priceLevel: 'public', waiverSigned: true, eventWaiverSigned: true, cancelled: false },
    { holder: false, name: 'Gone Test', email: 'gone@example.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: null, cancelled: true },
  ],
  calendar: { uid: 'event-e1@thepaddockwellnessclub.co.uk', title: 'Aufguss', startsAt: '2026-12-27T16:00:00+00:00', endsAt: null, sequence: 0 },
}

describe('the cards, from the Worker’s read', () => {
  const rowsOf = (order: OrderView, signedIn = false) => confirmationSections(order, signedIn).flatMap((section) => section.cards.map((card) => card.rows.map((row) => [row.label, row.status, row.value])))

  it('a session: when it is (WQ69), each place and add-on; a credit is "1 credit"; the holder’s own email is never shown; a removed add-on is gone', () => {
    const [section] = confirmationSections({ ...ORDER, bookings: [BOOKING] }, false)
    expect([section?.key, section?.title]).toEqual(['bookings', 'Your booking'])
    const card = section?.cards[0]
    expect([card?.type, card?.title, card?.tag, card?.meta]).toEqual(['booking', 'Contrast Therapy', 'Upcoming', '08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people'])
    expect(rowsOf({ ...ORDER, bookings: [BOOKING] })).toEqual([
      [
        ['Your place', '(Waiver accepted)', '1 credit'],
        ['Jim Test', '(Waiver sent to jim@example.com)', '£15'],
        // No email to send a waiver to, and no price kept: neither is made up.
        ['Ann Test', null, null],
        ['One Towel Hire × 1', '(Ready on arrival)', '£3'],
        ['Cold Brew × 2', null, '2 credits'],
      ],
    ])
    expect(card?.calendar).toEqual(BOOKING.calendar)
  })

  it('WQ199: a private hire is priced as a whole: its price is a row of its own, first, and its places carry no figure; the same on the account’s order page', () => {
    const hire: OrderView['bookings'][number] = {
      ...BOOKING,
      name: 'Contrast Therapy - Private 60 min',
      type: 'private',
      band: 'Core',
      people: 2,
      seats: [
        { holder: true, name: 'Bob Test', email: 'bob@example.com', price: null, paidBy: 'paid', waiverSigned: true },
        { holder: false, name: 'Jim Test', email: 'jim@example.com', price: null, paidBy: 'paid', waiverSigned: false },
      ],
      hirePrice: '105.00',
      addons: [BOOKING.addons[0]!],
    }
    const card = confirmationSections({ ...ORDER, bookings: [hire] }, false)[0]?.cards[0]
    expect(card?.meta).toBe('08:00 - Thursday 12 November - 60 min - Private - Core - 2 people')
    expect(rowsOf({ ...ORDER, bookings: [hire] })).toEqual([
      [
        ['Private hire', null, '£105'],
        ['Your place', '(Waiver accepted)', null],
        ['Jim Test', '(Waiver sent to jim@example.com)', null],
        ['One Towel Hire × 1', '(Ready on arrival)', '£3'],
      ],
    ])
    // The account's order page draws the same row (one builder), its places in the account's words.
    const account = confirmationSections({ ...ORDER, bookings: [{ ...hire, upcoming: false }] }, true, true)[0]?.cards[0]
    expect(account?.rows.map((row) => [row.label, row.status, row.value])).toEqual([
      ['Private hire', null, '£105'],
      ['Your place', '(Waiver accepted)', null],
      ['Jim Test', '(Waiver sent to jim@example.com)', null],
      ['One Towel Hire × 1', null, '£3'],
    ])
    // A later order's money for a private hire another order made is paid towards it, with no price as a whole; a
    // public booking has none either.
    expect(rowsOf({ ...ORDER, bookings: [{ ...hire, seats: [], hirePrice: null, paidTowards: '20.00', addons: [] }] })).toEqual([[['Paid towards this booking', null, '£20']]])
    expect(rowsOf({ ...ORDER, bookings: [BOOKING] }).flat().map(([label]) => label)).not.toContain('Private hire')
  })

  it('Add to calendar is for what is still to come; a cancelled one says so', () => {
    const cards = confirmationSections({ ...ORDER, bookings: [{ ...BOOKING, upcoming: false }, { ...BOOKING, bookingId: 'b2', upcoming: false, status: 'cancelled' }], events: [{ ...EVENT, calendar: null }] }, false)[0]?.cards ?? []
    expect(cards.map((card) => [card.tag, card.calendar])).toEqual([
      ['Past', null],
      ['Cancelled', null],
      ['Upcoming', null],
    ])
  })

  it('an event: the member’s own price is named; its own waiver counts; a cancelled place is gone; its picture is asked by its Sanity id', () => {
    const order = { ...ORDER, events: [EVENT] }
    expect(confirmationSections(order, false)[0]?.cards[0]?.meta).toBe('16:00 - Sunday 27 December - 2 people')
    expect(rowsOf(order)).toEqual([
      [
        // Signed the Health & Safety waiver but not the event's own (at its current version): not "accepted" yet.
        ['Your place - Member price', null, '£20'],
        ['Jim Test', '(Waiver accepted)', '£25'],
      ],
    ])
    expect(confirmationSections(order, false)[0]?.cards[0]?.pictureOf).toEqual({ kind: 'event', id: 'event-aufguss' })
    expect(pictureAsk({ ...order, events: [EVENT, EVENT], products: [{ name: 'Tee', sanityProductId: 'tee', size: 'M', quantity: 1, price: '45.00', fulfilled: false, refunded: false }] })).toEqual({ products: ['tee'], events: ['event-aufguss'], serviceTypes: [], passTypes: [], plans: [] })
  })

  // W90d4 (WQ183): a session's card shows its session type's picture and a pass's its pass type's, asked by the Sanity
  // ids the order read gives; one with no Sanity id asks nothing and keeps the plain box.
  it('W90d4 (WQ183): a session\'s picture is asked by its session type\'s Sanity id and a pass\'s by its pass type\'s, each once', () => {
    const pass: OrderView['passes'][number] = { name: '5 Session - Core', level: 'core', sanityPassTypeId: 'pass-5-core', price: '70.00', sessions: 5, sessionsLeft: 5, expiryDate: '2027-02-12', expired: false }
    const order: OrderView = { ...ORDER, passes: [pass], bookings: [{ ...BOOKING, sanityServiceTypeId: 'service-contrast' }, { ...BOOKING, bookingId: 'b2', sanityServiceTypeId: 'service-contrast' }, { ...BOOKING, bookingId: 'b3' }] }
    const cards = confirmationSections(order, false).flatMap((section) => section.cards)
    expect(cards.map((card) => [card.key, card.pictureOf])).toEqual([
      ['pass-0', { kind: 'pass', id: 'pass-5-core' }],
      ['booking-b1', { kind: 'session', id: 'service-contrast' }],
      ['booking-b2', { kind: 'session', id: 'service-contrast' }],
      // No Sanity document for its session type: nothing to ask, the plain box.
      ['booking-b3', null],
    ])
    expect(pictureAsk(order)).toEqual({ products: [], events: [], serviceTypes: ['service-contrast'], passTypes: ['pass-5-core'], plans: [] })
    expect(confirmationSections({ ...ORDER, passes: [{ ...pass, sanityPassTypeId: null }] }, false)[0]?.cards[0]?.pictureOf).toBeNull()
    // An order of a gift card alone asks nothing at all; any of the five kinds asks.
    const nothing = pictureAsk(ORDER)
    expect(asksForPictures(nothing)).toBe(false)
    for (const one of ['products', 'events', 'serviceTypes', 'passTypes', 'plans'] as const) expect(asksForPictures({ ...nothing, [one]: ['an-id'] }), one).toBe(true)
  })

  it('W126: a membership’s picture is asked by its plan’s Sanity id, once, and drawn on its card; a plan with none is the plain box', () => {
    const plan: OrderView['memberships'][number] = { name: 'Core - Foal', level: 'core', sanityPlanId: 'plan-core-4', billing: 'monthly', price: '45.00', status: 'active', startDate: '2026-11-12', nextPaymentDate: '2026-12-12', minimumTermMonths: 2, sessionsPerMonth: 4, unlimited: false, addOnsPerMonth: 0, renewalCard: null }
    const order: OrderView = { ...ORDER, memberships: [plan, plan, { ...plan, sanityPlanId: null }] }
    const cards = confirmationSections(order, false)[0]!.cards
    expect(cards.map((card) => card.pictureOf)).toEqual([{ kind: 'plan', id: 'plan-core-4' }, { kind: 'plan', id: 'plan-core-4' }, null])
    expect(pictureAsk(order).plans).toEqual(['plan-core-4'])
    const picture = { src: 's', srcSet: 's 96w', width: 96, height: 120, alt: 'A foal' }
    const pictures = { products: {}, events: {}, plans: { 'plan-core-4': { picture } } }
    expect(cards.map((card) => picturedCard(card, pictures).picture)).toEqual([picture, picture, null])
    expect(picturedCard(cards[0]!, { products: {}, events: {} }).picture).toBeNull()
  })

  it('the account’s buttons are a signed-in customer’s only', () => {
    const order: OrderView = {
      ...ORDER,
      bookings: [BOOKING],
      events: [EVENT],
      memberships: [{ name: 'Core', level: 'core', sanityPlanId: null, billing: 'yearly', price: '480.00', status: 'active', startDate: '2026-11-12', nextPaymentDate: null, minimumTermMonths: null, sessionsPerMonth: null, unlimited: true, addOnsPerMonth: 0, renewalCard: null }],
    }
    const into = (signedIn: boolean) => confirmationSections(order, signedIn).flatMap((section) => section.cards.map((card) => card.account))
    expect(into(false)).toEqual([null, null, null])
    expect(into(true)).toEqual([
      { label: 'Manage Membership', href: '/account/membership' },
      { label: 'View booking', href: '/account/bookings/b1' },
      { label: 'View event booking', href: '/account/events/e1' },
    ])
    // A yearly membership has no minimum term (the year is the term) and, with no card kept, no card row.
    const membership = confirmationSections(order, true)[0]?.cards[0]
    expect([membership?.meta, membership?.rows.map((row) => [row.label, row.value])]).toEqual(['Started 12 November 2026', [['Membership', '£480 a year']]])
  })

  it('a product and a gift card: where they go, never a code; refunded says so', () => {
    const order: OrderView = {
      ...ORDER,
      products: [
        { name: 'Tee', sanityProductId: 'tee', size: 'Medium', quantity: 1, price: '45.00', fulfilled: false, refunded: false },
        { name: 'Cap', sanityProductId: null, size: null, quantity: 2, price: '50.00', fulfilled: true, refunded: true },
      ],
      giftCards: [
        { amount: '60.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Sam', recipientEmail: 'sam@example.com', withMessage: true, refunded: false, giftCardId: 'gc1', resend: true },
        { amount: '30.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: null, recipientEmail: null, withMessage: false, refunded: false, giftCardId: 'gc2', resend: true },
        { amount: '15.00', format: 'physical', sentBy: 'post', fulfilled: false, recipientName: null, recipientEmail: null, withMessage: false, refunded: false, giftCardId: 'gc3', resend: false },
      ],
      delivery: { method: 'express', address: { name: 'Bob Test', line1: '12 Market Street', line2: 'Flat 2', city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'GB' } },
    }
    const [section] = confirmationSections(order, false)
    expect(section?.title).toBe('Your order')
    expect(section?.cards.map((card) => [card.type, card.title, card.tag, card.rows[0]?.label, card.rows[0]?.value, card.lines.map((line) => line.text)])).toEqual([
      ['merch', 'Tee', 'Preparing', 'Medium - × 1', '£45', ['We’ll email you when it’s on its way.', 'Express UK Delivery', '12 Market Street, Flat 2, Hebden Bridge, HX7 6AA']],
      ['merch', 'Cap', 'Refunded', '× 2', '£50', []],
      ['giftcard', 'Gift Card', 'Sent', 'Digital', '£60', ['Sent to Sam at sam@example.com with your message']],
      // Sent to the buyer themselves.
      ['giftcard', 'Gift Card', 'Sent', 'Digital', '£30', ['Sent to bob@example.com']],
      ['giftcard', 'Gift Card', 'Preparing', 'Physical', '£15', ['We’ll email you when it’s on its way.', 'Express UK Delivery', '12 Market Street, Flat 2, Hebden Bridge, HX7 6AA']],
    ])
  })

  it('W92z2 (N-closed-order-link): the read gives no email once the account is closed: a gift card sent to the buyer themself names no address, and one sent to someone else is as it was', () => {
    const toSam = { amount: '60.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Sam', recipientEmail: 'sam@example.com', withMessage: true, refunded: false, giftCardId: 'gc1', resend: true } as const
    const toThemself = { ...toSam, amount: '30.00', recipientName: null, recipientEmail: null, giftCardId: 'gc2' } as const
    const linesOf = (order: OrderView) => (confirmationSections(order, false)[0]?.cards ?? []).map((card) => [card.tag, card.rows[0]?.value, card.lines.map((line) => line.text)])
    const closed: OrderView = { ...ORDER, customer: { firstName: 'Bob', email: null }, giftCards: [toSam, toThemself] }
    expect(linesOf(closed)).toEqual([
      ['Sent', '£60', ['Sent to Sam at sam@example.com with your message']],
      ['Sent', '£30', []],
    ])
    // With the account open, as it was: the buyer's own address.
    expect(linesOf({ ...closed, customer: ORDER.customer })[1]).toEqual(['Sent', '£30', ['Sent to bob@example.com with your message']])
  })

  it('the totals are the Worker’s figures, in the email’s order; the card is named only when it paid something', () => {
    const totals = confirmationTotals({
      ...ORDER,
      totals: { subtotal: '188.00', discount: '18.80', promoCode: 'WELCOME10', postage: { method: 'standard', amount: '5.00' }, sessionCredits: 1, addOnCredits: 2, storeCredit: '12.00', giftCards: [{ last4: '7K2M', amount: '20.00' }], totalPaid: '142.20', vatIncluded: '29.03' },
    })
    expect(totals.rows.map((row) => [row.label, row.value])).toEqual([
      ['Subtotal', '£188'],
      ['Discount (WELCOME10)', '−£18.80'],
      ['Session credits', '1'],
      ['Add-on credits', '2'],
      ['Standard UK Delivery', '£5'],
      ['Store credit', '−£12'],
      ['Gift card •••• 7K2M', '−£20'],
    ])
    expect(totals.total).toEqual({ label: 'Total paid', note: '(Visa •••• 1234)', value: '£142.20' })
    expect(totals.somethingPaid).toBe(true)
    const nothing = confirmationTotals({ ...ORDER, totals: { ...NO_TOTALS, subtotal: '70.00', storeCredit: '70.00' } })
    expect([nothing.rows.map((row) => row.label), nothing.total.note, nothing.total.value, nothing.somethingPaid]).toEqual([['Subtotal', 'Store credit'], null, '£0', false])
    expect([cardWords({ brand: 'visa', last4: '1234', wallet: 'apple_pay' }), cardWords({ brand: null, last4: '1234' }), cardWords({ brand: 'amex', last4: null }), cardWords(null)]).toEqual(['Apple Pay', 'Card •••• 1234', 'Amex', null])
  })

  it('W94b (WQ263, WQ265): the receipt’s VAT line is the Worker’s figure, always with its pence (“£90.00”, never “£90”: only this line), thousands marked as the site marks them; with none, that there is none. The club’s VAT number goes under its address', () => {
    expect([receiptVatLine('3.16'), receiptVatLine('7.50'), receiptVatLine('205.76')]).toEqual(['Includes VAT at 20%: £3.16', 'Includes VAT at 20%: £7.50', 'Includes VAT at 20%: £205.76'])
    expect([receiptVatLine('90.00'), receiptVatLine('5.00'), receiptVatLine('0.01'), receiptVatLine('1308.50'), receiptVatLine('1000.00')]).toEqual(['Includes VAT at 20%: £90.00', 'Includes VAT at 20%: £5.00', 'Includes VAT at 20%: £0.01', 'Includes VAT at 20%: £1,308.50', 'Includes VAT at 20%: £1,000.00'])
    expect(receiptVatLine(null)).toBe('No VAT on this receipt')
    expect(RECEIPT_COPY.vatNumber).toBe('VAT no. GB510107360')
  })

  it('"Before you arrive" is for a visit; the guests’ point only with a guest who was emailed', () => {
    expect([hasVisit(ORDER), beforeYouArrive(ORDER)]).toEqual([false, null])
    expect(beforeYouArrive({ ...ORDER, bookings: [BOOKING] })).toHaveLength(3)
    expect(beforeYouArrive({ ...ORDER, bookings: [{ ...BOOKING, seats: [BOOKING.seats[0]!, BOOKING.seats[2]!] }] })).toHaveLength(2)
    expect(beforeYouArrive({ ...ORDER, events: [EVENT] })?.[0]).toBe('Arrive 10 minutes before your event starts to check in.')
  })
})

// W90d4 (WQ178; the waiver page helper's block): an event has its own switch for the Sauna & Cold Plunge Disclaimer.
// The Worker's read says what each place is asked: `waiverSigned` null, the disclaimer isn't asked of it (and it signed
// none); `eventWaiverSigned` null, the event has no waiver of its own. The page's notes follow that, and nothing else.
describe('an event place’s waiver note, from what the place is asked (W90d4, WQ178)', () => {
  type Attendee = OrderView['events'][number]['attendees'][number]
  const place = (over: Partial<Attendee> = {}): Attendee => ({ holder: false, name: 'Jim Test', email: 'jim@example.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: null, cancelled: false, ...over })
  const notes = (attendees: Attendee[]) => confirmationSections({ ...ORDER, events: [{ ...EVENT, attendees }] }, false)[0]?.cards[0]?.rows.map((row) => [row.label, row.status])

  it('where a place’s waivers stand: nothing asked, signed, or outstanding', () => {
    expect(attendeeWaivers({ waiverSigned: null, eventWaiverSigned: null })).toBe('nothing')
    // Asked for the disclaimer alone (an event with no waiver of its own, as every event was).
    expect([attendeeWaivers({ waiverSigned: false, eventWaiverSigned: null }), attendeeWaivers({ waiverSigned: true, eventWaiverSigned: null })]).toEqual(['outstanding', 'signed'])
    // Asked for the event's own alone (its disclaimer switch is off).
    expect([attendeeWaivers({ waiverSigned: null, eventWaiverSigned: false }), attendeeWaivers({ waiverSigned: null, eventWaiverSigned: true })]).toEqual(['outstanding', 'signed'])
    // Asked for both: signed only when both are.
    const both: Array<[boolean, boolean]> = [[false, false], [true, false], [false, true], [true, true]]
    expect(both.map(([waiverSigned, eventWaiverSigned]) => attendeeWaivers({ waiverSigned, eventWaiverSigned }))).toEqual(['outstanding', 'outstanding', 'outstanding', 'signed'])
  })

  it('a place asked for no waiver has no note at all: none was sent and none accepted, a guest’s or the holder’s own', () => {
    expect(notes([place({ holder: true, name: 'Bob Test', email: 'bob@example.com', waiverSigned: null }), place({ waiverSigned: null })])).toEqual([
      ['Your place', null],
      ['Jim Test', null],
    ])
  })

  it('an event that asks only its own waiver: sent to the guest until it is signed, then accepted; the disclaimer is not waited for', () => {
    expect(notes([place({ waiverSigned: null, eventWaiverSigned: false }), place({ name: 'Ann Test', email: 'ann@example.com', waiverSigned: null, eventWaiverSigned: true })])).toEqual([
      ['Jim Test', '(Waiver sent to jim@example.com)'],
      ['Ann Test', '(Waiver accepted)'],
    ])
    // The holder's own place never names an email.
    expect(notes([place({ holder: true, waiverSigned: null, eventWaiverSigned: false }), place({ holder: true, waiverSigned: null, eventWaiverSigned: true })])).toEqual([
      ['Your place', null],
      ['Your place', '(Waiver accepted)'],
    ])
  })

  it('an event that asks for the disclaimer is as it was: with a waiver of its own, accepted only when both are', () => {
    const sent = '(Waiver sent to jim@example.com)'
    expect(
      notes([place({ waiverSigned: false }), place({ waiverSigned: true }), place({ waiverSigned: true, eventWaiverSigned: false }), place({ waiverSigned: false, eventWaiverSigned: true }), place({ waiverSigned: true, eventWaiverSigned: true })])?.map((row) => row[1])
    ).toEqual([sent, '(Waiver accepted)', sent, sent, '(Waiver accepted)'])
  })

  it('a disclaimer signed before the switch went off is still accepted: the read keeps it', () => {
    expect(notes([place({ waiverSigned: true, eventWaiverSigned: null })])).toEqual([['Jim Test', '(Waiver accepted)']])
  })

  it('the guests’ point ("We’ve emailed each of them a link.") only with a guest who is asked for a waiver', () => {
    const points = (attendees: Attendee[]) => beforeYouArrive({ ...ORDER, events: [{ ...EVENT, attendees }] })
    // The guest is asked for nothing: the event's two points, and no word of a link nobody was sent.
    expect(points([place({ waiverSigned: null })])).toEqual(['Arrive 10 minutes before your event starts to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'])
    // Asked for the event's own waiver alone, or for the disclaimer: the guests' point is there.
    expect(points([place({ waiverSigned: null, eventWaiverSigned: false })])?.[2]).toBe('Your guests need to sign their waiver before they arrive. We’ve emailed each of them a link.')
    expect(points([place({ waiverSigned: false })])).toHaveLength(3)
    // A guest with no email, a cancelled place and the holder's own never bring it, as before.
    expect(points([place({ email: null }), place({ cancelled: true }), place({ holder: true })])).toHaveLength(2)
    // A session's guest in the same order still does.
    expect(beforeYouArrive({ ...ORDER, bookings: [BOOKING], events: [{ ...EVENT, attendees: [place({ waiverSigned: null })] }] })).toHaveLength(3)
  })
})

describe('the frame round these pages', () => {
  it('is the site’s own (only /checkout itself has the checkout’s), with its footer Dark under the confirmation and the waiver', () => {
    expect([isCheckoutPath('/checkout'), isCheckoutPath(`/checkout/confirmation/${ORDER_ID}`), isCheckoutPath('/waiver'), isCheckoutPath(null)]).toEqual([true, false, false, false])
    expect([`/checkout/confirmation/${ORDER_ID}`, '/waiver'].map(isDarkPagePath)).toEqual([true, true])
    // Not the receipt (Light: it prints), the checkout, or anything else.
    expect([`/checkout/confirmation/${ORDER_ID}/receipt`, '/checkout/confirmation', '/checkout', '/waiver/more', '/', '/shop', null, undefined].map(isDarkPagePath)).toEqual([false, false, false, false, false, false, false, false])
    expect(receiptAddress('a/b')).toBe('/checkout/confirmation/a%2Fb/receipt')
    // The checkout's own way here carries a guest's token after `#`, and nothing before it.
    expect(confirmationAddress(ORDER_ID, TOKEN).split('#')).toEqual([`/checkout/confirmation/${ORDER_ID}`, `token=${encodeURIComponent(TOKEN)}`])
  })
})

describe('Get help’s address', () => {
  it('is the club’s reply address when one is set, and none otherwise', () => {
    expect(helpEmail({ EMAIL_REPLY_TO: ' hello@paddock.test ' })).toBe('hello@paddock.test')
    expect([helpEmail({}), helpEmail({ EMAIL_REPLY_TO: '' }), helpEmail({ EMAIL_REPLY_TO: 'The Paddock <hello@paddock.test>' })]).toEqual([null, null, null])
  })
})

/** Every file under a folder (or the file itself), by its path from web/. */
function filesIn(place: string): string[] {
  const full = path.join(WEB, place)
  if (!existsSync(full)) return []
  if (statSync(full).isFile()) return [place]
  return readdirSync(full).flatMap((name) => filesIn(path.join(place, name)))
}

/** The pages' own files: what is drawn, what reads the link and what asks the Worker (their tests and stories apart). */
const PAGES = ['lib/confirmation', 'components/checkout/Confirmation.tsx', 'components/checkout/Receipt.tsx', 'components/checkout/useOrderRead.ts', 'components/checkout/confirmation-parts.tsx', 'components/components/cards/PurchaseCard.tsx', 'components/waiver', 'components/modules/waiver', 'app/checkout/confirmation', 'app/waiver']
  .flatMap(filesIn)
  .filter((file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
const source = (file: string): string => readFileSync(path.join(WEB, file), 'utf8')
/** A file's code, without its comments (which say what is never done). */
const code = (file: string): string =>
  source(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

describe('the pages’ own files', () => {
  it('are all there', () => {
    for (const file of ['app/checkout/confirmation/[order]/page.tsx', 'app/checkout/confirmation/[order]/receipt/page.tsx', 'app/waiver/page.tsx', 'components/checkout/Confirmation.tsx', 'components/checkout/Receipt.tsx']) expect(PAGES, file).toContain(file)
  })

  it.each(['app/checkout/confirmation/[order]/page.tsx', 'app/checkout/confirmation/[order]/receipt/page.tsx', 'app/waiver/page.tsx'])('%s is kept out of search and tells nobody where it was opened from', (file) => {
    const page = code(file)
    expect(page).toContain("referrer: 'no-referrer'")
    expect(page).toContain('robots: { index: false, follow: false }')
    // The server never reads a token: what follows `#` never reaches it, and no page asks for one in a query.
    expect(page).not.toMatch(/searchParams/)
  })

  it('never put a token or a link in an address, a navigation or a log', () => {
    for (const file of PAGES) {
      const text = code(file)
      // A query or a path made with one; the address read whole; a log.
      expect(text, file).not.toMatch(/[?&]token=|[?&]link=|token=\$\{|location\.href|useSearchParams|console\./)
      // What follows `#` is read in one place only, which also writes the address back without it.
      if (file !== 'lib/confirmation/link.ts') expect(text, file).not.toMatch(/location\.(hash|search)/)
    }
    // The receipt's address, as the confirmation page links to it, has no token: the tab keeps the order's.
    expect(code('lib/routes/checkout.ts')).toContain('export const receiptAddress = (orderId: string): string => `${CHECKOUT_ADDRESS}/confirmation/${encodeURIComponent(orderId)}/receipt`')
  })

  it('ask only this site (but the club on a map, which is told nothing), and hold no server code and no sum', () => {
    for (const file of PAGES) {
      const text = code(file)
      const hosts = text.match(/https?:\/\/[^\s'"`)]+/g) ?? []
      expect(hosts.filter((host) => !host.startsWith('https://www.google.com/maps/search/')), file).toEqual([])
      expect(text, file).not.toMatch(/from '@\/server\//)
      // Every figure is the Worker's, written with `pounds`: none is parsed, rounded or added up here.
      expect(text, file).not.toMatch(/parseFloat|parseInt|toFixed|Number\(|Math\.round/)
    }
  })
})
