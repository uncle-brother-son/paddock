import { readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DESK_CHARGES_ORDER,
  DESK_MEMBERSHIP_ORDER,
  DESK_ORDER,
  DESK_ORDER_ID,
  DESK_ORDERS,
  EVERY_REASON,
  GONE_ORDER,
  MORE_PASSES,
  NO_STORE_CREDIT,
  PRIVATE_HIRE_ORDER,
  SAMPLE_ORDERS,
  SAMPLE_PASSES,
  SAMPLE_STORE_CREDIT,
  WEBSITE_ORDER,
  WEBSITE_ORDER_ID,
} from '@/components/account/sample-orders'
import { customerOrdersOutputSchema, customerPassesOutputSchema, customerStoreCreditOutputSchema, type CustomerOrder } from '@/contracts/customer-account'
import { orderViewOutputSchema, type OrderView, type OrderViewOutput } from '@/contracts/order-view'
import { dayMonthLine, orderDayLine, slashedDayLine } from '@/lib/dates'
import { passesAddress } from '@/lib/memberships/cards'

import { ACCOUNT_ASKS, ACCOUNT_READ_ADDRESS } from './api'
import { orderCard, orderItemLine, orderPage, passCard, signedPounds, storeCreditRows, storeCreditWords } from './orders'
import { markReceiptFromAccount, receiptBackToAccount } from './receipt'

// W92b: what the account's Orders, an order's page, Passes and Store credit draw from the Worker's reads, and how they
// ask. Figma's words are checked word for word (WQ123: money as the site writes it, "£161" for Figma's "£161.00").

const orderOf = (answer: OrderViewOutput): OrderView => {
  if (!answer.order) throw new Error('a sample order with no order')
  return answer.order
}
const pageOf = (answer: OrderViewOutput) => orderPage(answer.orderId, answer.orderNumber, orderOf(answer))
const cardsOf = (answer: OrderViewOutput) => pageOf(answer).cards.map((card) => [card.type, card.title, card.tag, card.rows.map((row) => [row.label, row.status, row.value]), card.lines.map((line) => line.text), card.account?.label ?? null])

describe('the days', () => {
  it('as Figma writes them: an order’s day with its weekday and year, a booking’s day in a line, Store credit’s day', () => {
    expect([orderDayLine('2026-11-10'), dayMonthLine('2026-10-09'), slashedDayLine('2026-11-10'), slashedDayLine('2026-09-02')]).toEqual(['Tuesday 10 November 2026', '9 October', '10/11/2026', '02/09/2026'])
    // Something that is no day is nothing: never "Invalid Date".
    for (const write of [orderDayLine, dayMonthLine, slashedDayLine]) expect([write(''), write('2026-13-45'), write('10/11/2026')]).toEqual(['', '', ''])
  })
})

describe('Orders: an OrderCard', () => {
  it('Figma’s four orders, word for word (the component’s intent: the frames’ words sit one property late)', () => {
    expect(SAMPLE_ORDERS.orders.map(orderCard)).toEqual([
      {
        key: WEBSITE_ORDER_ID,
        title: 'Order number: PAD-10482',
        tag: 'Dispatched',
        placed: 'Tuesday 10 November 2026 - Online',
        count: '4 items',
        total: '£161',
        lines: ['Contrast Therapy (2 people)', 'Aufguss Session with Henry (2 people)', 'The Paddock T-Shirt', 'Gift card £60'],
        href: `/account/orders/${WEBSITE_ORDER_ID}`,
      },
      // Figma's "Smoothie, High Brown Knoll × 1": "Smoothie" is the add-on's category, which the read doesn't give.
      { key: 'order-10391', title: 'Order number: PAD-10391', tag: 'Paid', placed: 'Wednesday 28 October 2026 - At The Paddock', count: '1 item', total: '£6', lines: ['High Brown Knoll × 1'], href: '/account/orders/order-10391' },
      { key: 'order-10210', title: 'Order number: PAD-10210', tag: 'Refunded', placed: 'Friday 2 October 2026 - Online', count: '1 item', total: '£15', lines: ['Contrast Therapy (1 person)'], href: '/account/orders/order-10210' },
      { key: 'order-10305', title: 'Order number: PAD-10305', tag: 'Paid', placed: 'Saturday 12 September 2026 - Online', count: '1 item', total: '£45', lines: ['Core - 4 Sessions membership - first month'], href: '/account/orders/order-10305' },
    ])
  })

  it('every status (G19) and every kind of line, the desk’s included', () => {
    const tags = (['paid', 'part_refunded', 'refunded', 'preparing', 'dispatched', 'collected'] as const).map((status) => orderCard({ ...SAMPLE_ORDERS.orders[0]!, status }).tag)
    expect(tags).toEqual(['Paid', 'Part refunded', 'Refunded', 'Preparing', 'Dispatched', 'Collected'])
    expect(DESK_ORDERS.orders.map((order) => [order.orderNumber, orderCard(order).tag, orderCard(order).total, orderCard(order).lines])).toEqual([
      ['PAD-10023', 'Part refunded', '£34', ['Contrast Therapy (2 people)', 'High Brown Knoll × 1', 'High Brown Knoll × 1']],
      ['PAD-10026', 'Paid', '£1,600', ['Herd - All-Access membership - first year']],
      ['PAD-10034', 'Paid', '£10', ['Foal - Core membership payment date change']],
      ['PAD-10032', 'Paid', '£15', ['Payment towards Contrast Therapy']],
      ['PAD-10030', 'Collected', '£50', ['Gift card £50']],
      // An older membership line at the desk that names no plan.
      ['PAD-10002', 'Paid', '£49', ['Membership']],
    ])
    const line = (fields: Partial<CustomerOrder['items'][number]>) => orderItemLine({ kind: 'product', name: 'Cap', count: 1, amount: null, billing: null, ...fields })
    expect([
      line({ count: 2 }),
      line({ kind: 'session_pass', name: '5 Session - Core' }),
      line({ kind: 'event', name: 'Aufguss', count: 1 }),
      line({ kind: 'membership', name: 'Foal - Core', billing: null }),
      line({ kind: 'payment_date_change', name: '' }),
      line({ kind: 'gift_card', name: '', amount: null }),
    ]).toEqual(['Cap × 2', '5 Session - Core', 'Aufguss (1 person)', 'Foal - Core membership', 'Membership payment date change', 'Gift card'])
  })
})

describe('an order’s page: the confirmation’s cards, as the order stands now', () => {
  it('Figma’s Order detail, word for word: its cards, totals, receipt and Get help', () => {
    const view = pageOf(WEBSITE_ORDER)
    expect([view.heading, view.placed, view.receipt, view.helpSubject, view.refundNote]).toEqual([
      'Order number: PAD-10482',
      'Tuesday 10 November 2026 - Online',
      `/checkout/confirmation/${WEBSITE_ORDER_ID}/receipt`,
      'Help with order PAD-10482',
      null,
    ])
    expect(cardsOf(WEBSITE_ORDER)).toEqual([
      [
        'booking',
        'Contrast Therapy',
        'Upcoming',
        [
          ['Your place', '(Waiver accepted)', '1 credit'],
          ['Jim Test', '(Waiting on waiver)', '£15'],
          ['One Towel Hire × 1', '(Ready on arrival)', '£3'],
        ],
        [],
        'View booking',
      ],
      [
        'event',
        'Aufguss Session with Henry',
        'Upcoming',
        [
          ['Your place - Member price', '(Waiver accepted)', '£20'],
          ['Jim Test', '(Waiting on waiver)', '£25'],
        ],
        [],
        'View event',
      ],
      ['merch', 'The Paddock T-Shirt', 'Preparing', [['Medium - × 1', null, '£45']], ['We’ll email you when it’s on its way.', 'Standard UK Delivery', '12 Market Street, Hebden Bridge, HX7 6AA'], null],
      ['giftcard', 'Gift Card', 'Sent', [['Digital', null, '£60']], ['Sent to Sam at sam@gmail.com with your message'], null],
    ])
    expect(view.totals.rows.map((row) => [row.label, row.value])).toEqual([
      ['Subtotal', '£168'],
      ['Session credits', '1'],
      ['Standard UK Delivery', '£5'],
      ['Store credit', '−£12'],
    ])
    expect(view.totals.total).toEqual({ label: 'Total paid', note: '(Visa •••• 1234)', value: '£161' })
  })

  it('a desk order paid in parts and part refunded since: past, its card reader named "Card", its refund said', () => {
    const view = pageOf(DESK_ORDER)
    expect([view.placed, view.totals.total, view.refundNote]).toEqual([
      'Thursday 19 November 2026 - At The Paddock',
      { label: 'Total paid', note: '(Card)', value: '£34' },
      'Part of this order has since been refunded.',
    ])
    expect(cardsOf(DESK_ORDER)).toEqual([
      // Past: no Add to calendar; a guest who never signed shows where the link went; the account's button stays.
      [
        'booking',
        'Contrast Therapy',
        'Past',
        [
          ['Your place', '(Waiver accepted)', '£15'],
          ['Jim Test', '(Waiver sent to jim@gmail.com)', '£15'],
        ],
        [],
        'View booking',
      ],
      ['merch', 'High Brown Knoll', 'Paid', [['× 1', null, '£6']], [], null],
      ['merch', 'High Brown Knoll', 'Refunded', [['× 1', null, '£6']], [], null],
    ])
    expect(view.cards[0]?.calendar).toBeNull()
    expect(view.totals.rows.map((row) => [row.label, row.value])).toEqual([
      ['Subtotal', '£42'],
      ['Store credit', '−£8'],
    ])
  })

  it('desk memberships: one sold in cash ("(Cash)"), a payment date change with its new date, money towards another order’s booking', () => {
    const membership = pageOf(DESK_MEMBERSHIP_ORDER)
    expect([membership.totals.total.note, cardsOf(DESK_MEMBERSHIP_ORDER)]).toEqual(['(Cash)', [['membership', 'Herd - All-Access', 'Active', [['Membership', null, '£1,600 a year']], [], 'Manage Membership']]])
    expect(cardsOf(DESK_CHARGES_ORDER)).toEqual([
      ['membership', 'Foal - Core', 'Paid', [['Payment date change', null, '£10']], ['New payment date 5 December 2026'], null],
      ['booking', 'Contrast Therapy', 'Upcoming', [['Paid towards this booking', null, '£15']], [], 'View booking'],
    ])
    // A refunded charge says so; one that names no plan is "Membership", its row the membership's.
    const refunded = orderOf(DESK_CHARGES_ORDER)
    const charge = (fields: Partial<OrderView['membershipCharges'][number]>) => orderPage('o', 'PAD-1', { ...refunded, bookings: [], membershipCharges: [{ kind: 'membership', name: null, price: '49.00', refunded: true, newPaymentDate: null, ...fields }] }).cards[0]
    expect([charge({})?.title, charge({})?.tag, charge({})?.rows[0]?.label]).toEqual(['Membership', 'Refunded', 'Membership'])
  })

  it('WQ199: a private hire at the desk on the card reader (PAD-10021): "Private hire £105" first, its place with no figure, "(Card)"', () => {
    expect(cardsOf(PRIVATE_HIRE_ORDER)).toEqual([
      [
        'booking',
        'Contrast Therapy - Private 60 min',
        'Past',
        [
          ['Private hire', null, '£105'],
          ['Your place', null, null],
          ['High Brown Knoll × 1', null, '£5'],
        ],
        [],
        'View booking',
      ],
    ])
    const view = pageOf(PRIVATE_HIRE_ORDER)
    expect([view.placed, view.cards[0]?.meta, view.totals.total.note, view.totals.total.value]).toEqual([
      'Thursday 22 October 2026 - At The Paddock',
      '11:45 - Friday 23 October - 60 min - Private - Core - 1 person',
      '(Card)',
      '£110',
    ])
  })

  it('things that have gone: a T-shirt posted is Dispatched (how and where, no promise of an email); a gift card handed over is Collected', () => {
    expect(cardsOf(GONE_ORDER)).toEqual([
      ['merch', 'The Paddock T-Shirt', 'Dispatched', [['Medium - × 1', null, '£45']], ['Standard UK Delivery', '12 Market Street, Hebden Bridge, HX7 6AA'], null],
      ['giftcard', 'Gift Card', 'Collected', [['Physical', null, '£50']], [], null],
    ])
    // One posted and one collected the other way about.
    const order = orderOf(GONE_ORDER)
    const swapped = orderPage('o', 'PAD-1', {
      ...order,
      delivery: { method: 'collect', address: null },
      giftCards: [{ ...order.giftCards[0]!, sentBy: 'post' }],
    }).cards
    expect(swapped.map((card) => [card.tag, card.lines.map((line) => line.text)])).toEqual([
      ['Collected', []],
      ['Dispatched', []],
    ])
    expect(pageOf(GONE_ORDER).totals.total.note).toBe('(Apple Pay)')
  })

  it('a pass bought: Active, Used once none is left, Expired with sessions left past its day', () => {
    const pass: OrderView['passes'][number] = { name: '5 Session - Core', level: 'core', sanityPassTypeId: null, price: '70.00', sessions: 5, sessionsLeft: 2, expiryDate: '2027-02-12', expired: false }
    const tagAndLine = (fields: Partial<OrderView['passes'][number]>) => {
      const card = orderPage('o', 'PAD-1', { ...orderOf(WEBSITE_ORDER), bookings: [], events: [], products: [], giftCards: [], passes: [{ ...pass, ...fields }] }).cards[0]
      return [card?.tag, card?.lines[0]?.text]
    }
    expect([tagAndLine({}), tagAndLine({ sessionsLeft: 0 }), tagAndLine({ expired: true }), tagAndLine({ sessionsLeft: 0, expired: true })]).toEqual([
      ['Active', 'Use by 12 February 2027'],
      ['Used', 'Use by 12 February 2027'],
      ['Expired', 'Expired 12 February 2027'],
      ['Used', 'Use by 12 February 2027'],
    ])
  })

  it('a cancelled membership names no card for renewals on the account’s page (the confirmation still does)', () => {
    const order: OrderView = { ...orderOf(DESK_MEMBERSHIP_ORDER), memberships: [{ ...orderOf(DESK_MEMBERSHIP_ORDER).memberships[0]!, status: 'cancelled', renewalCard: { brand: 'visa', last4: '4242' } }] }
    expect(orderPage('o', 'PAD-1', order).cards[0]?.rows.map((row) => row.label)).toEqual(['Membership'])
    expect(orderPage('o', 'PAD-1', { ...order, memberships: [{ ...order.memberships[0]!, status: 'active' }] }).cards[0]?.rows.map((row) => [row.label, row.value])).toEqual([
      ['Membership', '£1,600 a year'],
      ['Card for renewals', 'Visa •••• 4242'],
    ])
  })
})

describe('Resend gift card (W92e, G5)', () => {
  const order = orderOf(WEBSITE_ORDER)
  const card = order.giftCards[0]!

  it('on each gift card the Worker says can be sent again, by its card’s key, with who it went to for the toast', () => {
    const view = pageOf(WEBSITE_ORDER)
    expect(view.giftCardResends).toEqual({ 'gift-card-0': { giftCardId: 'gift-card-1', sentTo: 'Sam' } })
    expect(view.cards.map((one) => one.key)).toContain('gift-card-0')
    expect(pageOf(DESK_ORDER).giftCardResends).toEqual({})
  })

  it('none for a card that can’t be (voided, refunded, expired, physical) or has no id; the recipient’s email when no name; the buyer’s when sent to them', () => {
    const resends = (giftCards: OrderView['giftCards']) => orderPage('o', 'PAD-1', { ...order, giftCards }).giftCardResends
    expect(resends([{ ...card, resend: false }, { ...card, giftCardId: null }])).toEqual({})
    expect(resends([{ ...card, recipientName: '  ' }])).toEqual({ 'gift-card-0': { giftCardId: 'gift-card-1', sentTo: 'sam@gmail.com' } })
    expect(resends([{ ...card, recipientName: null, recipientEmail: null }, { ...card, giftCardId: 'gift-card-9' }])).toEqual({
      'gift-card-0': { giftCardId: 'gift-card-1', sentTo: order.customer.email },
      'gift-card-1': { giftCardId: 'gift-card-9', sentTo: 'Sam' },
    })
  })
})

describe('Passes: a PassCard', () => {
  it('Figma’s two, word for word; and an expired one with sessions left (not drawn)', () => {
    expect(MORE_PASSES.passes.map(passCard)).toEqual([
      { key: 'pass-1', title: '5 Session - All-Access', tag: '3 of 5 left', body: 'Used for all session types', note: 'Bought 12 October 2026 - Expires 12 January 2027', done: false },
      { key: 'pass-3', title: '10 Session - Core', tag: '10 of 10 left', body: 'Used for Off-Peak and Core times', note: 'Bought 20 November 2026 - Expires 20 May 2027', done: false },
      { key: 'pass-2', title: '5 Session - Core', tag: 'Used', body: null, note: 'Used up 30 September 2026', done: true },
      { key: 'pass-4', title: '5 Session - Core', tag: 'Expired', body: null, note: 'Expired 2 June 2026', done: true },
    ])
    // A pass of neither level says nothing of its sessions; a used-up one the read has no day for has no line.
    expect(passCard({ ...SAMPLE_PASSES.passes[0]!, level: null }).body).toBeNull()
    expect(passCard({ ...SAMPLE_PASSES.passes[1]!, usedUpOn: null }).note).toBeNull()
  })

  it('Buy a pass goes to the Session Passes cards, on the page that holds them, at their section', () => {
    expect([
      passesAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: null }),
      passesAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: 'session-passes' }),
      passesAddress({ slug: 'home', isHome: true, sectionId: null }),
      // An id that is no Section ID is left out: the section's own.
      passesAddress({ slug: 'memberships-and-passes', isHome: false, sectionId: 'Not An Id' }),
    ]).toEqual(['/memberships-and-passes#passes', '/memberships-and-passes#session-passes', '/#passes', '/memberships-and-passes#passes'])
  })
})

describe('Store credit: the History', () => {
  it('Figma’s four, word for word (WQ123: "£12", a real minus sign)', () => {
    expect(storeCreditRows(SAMPLE_STORE_CREDIT.movements).map(({ words, on, amount }) => [words, on, amount])).toEqual([
      ['Used on order PAD-10482', '10/11/2026', '−£12'],
      ['Booking cancelled (Contrast Therapy, 9 October)', '09/10/2026', '+£15'],
      ['Refund for order PAD-10210', '02/10/2026', '+£15'],
      ['Added by The Paddock', '12/09/2026', '+£12'],
    ])
  })

  it('every other reason (not drawn), never the staff’s note or who made it (L-A11)', () => {
    expect(storeCreditRows(EVERY_REASON.movements).slice(0, 6).map(({ words, day, amount }) => [words, day, amount])).toEqual([
      ['Used on booking (Contrast Therapy, 21 November)', '2026-11-21', '−£15'],
      ['Event booking cancelled (Aufguss Session with Henry, 27 December)', '2026-11-20', '+£25'],
      ['Refund for booking (Contrast Therapy, 26 November)', '2026-11-19', '+£15'],
      ['Taken off by The Paddock', '2026-11-18', '−£5'],
      ['Returned: a payment wasn’t completed', '2026-11-17', '+£12.50'],
      ['Gift card •••• 7QRS moved to store credit', '2026-11-16', '+£20'],
    ])
    const movement = (fields: Partial<(typeof EVERY_REASON.movements)[number]>) => storeCreditWords({ on: '2026-11-01', amount: '1.00', kind: 'used', orderNumber: null, booking: null, giftCardLast4: null, ...fields })
    // With nothing to name.
    expect([movement({}), movement({ kind: 'refund' }), movement({ kind: 'booking_cancelled' }), movement({ kind: 'event_booking_cancelled' }), movement({ kind: 'gift_card_moved' })]).toEqual([
      'Used',
      'Refund',
      'Booking cancelled',
      'Event booking cancelled',
      'Gift card moved to store credit',
    ])
    // A booking with no day; an event booking used at the desk; an order named before a booking.
    expect([
      movement({ kind: 'booking_cancelled', booking: { kind: 'session', name: 'Contrast Therapy', on: null } }),
      movement({ booking: { kind: 'event', name: 'Aufguss', on: '2026-12-27' } }),
      movement({ kind: 'refund', orderNumber: 'PAD-1', booking: { kind: 'session', name: 'Contrast Therapy', on: '2026-12-27' } }),
    ]).toEqual(['Booking cancelled (Contrast Therapy)', 'Used on event booking (Aufguss, 27 December)', 'Refund for order PAD-1'])
    expect([signedPounds('-12.00'), signedPounds('15.00'), signedPounds('1308.50'), signedPounds(' -0.50 ')]).toEqual(['−£12', '+£15', '+£1,308.50', '−£0.50'])
  })
})

describe('the four reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }))

  it('ask this site with the login, never cached; an order by the confirmation’s own read', async () => {
    expect([ACCOUNT_READ_ADDRESS.orders, ACCOUNT_READ_ADDRESS.order('a/b'), ACCOUNT_READ_ADDRESS.passes, ACCOUNT_READ_ADDRESS.storeCredit]).toEqual([
      '/api/v1/customer/orders',
      '/api/v1/customer/orders/a%2Fb',
      '/api/v1/customer/passes',
      '/api/v1/customer/store-credit',
    ])
    const asked = [
      [() => ACCOUNT_ASKS.orders('login-1'), SAMPLE_ORDERS, '/api/v1/customer/orders'],
      [() => ACCOUNT_ASKS.order('login-1', DESK_ORDER_ID), DESK_ORDER, `/api/v1/customer/orders/${DESK_ORDER_ID}`],
      [() => ACCOUNT_ASKS.passes('login-1'), SAMPLE_PASSES, '/api/v1/customer/passes'],
      [() => ACCOUNT_ASKS.storeCredit('login-1'), SAMPLE_STORE_CREDIT, '/api/v1/customer/store-credit'],
    ] as const
    for (const [read, answer, address] of asked) {
      const fetched = reply(200, { ok: true, data: answer })
      vi.stubGlobal('fetch', fetched)
      expect(await read()).toEqual({ kind: 'answer', answer })
      const [called, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
      expect([called, init.cache, init.headers]).toEqual([address, 'no-store', { authorization: 'Bearer login-1' }])
    }
  })

  it('each answer is read through its own contract: a staff note, or anything else it doesn’t know, is a fault', async () => {
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { orders: [{ ...SAMPLE_ORDERS.orders[0], staffNote: 'x' }] } }))
    expect(await ACCOUNT_ASKS.orders('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { ...SAMPLE_STORE_CREDIT, movements: [{ ...SAMPLE_STORE_CREDIT.movements[0], note: 'Goodwill' }] } }))
    expect(await ACCOUNT_ASKS.storeCredit('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { passes: [{ ...SAMPLE_PASSES.passes[0], state: 'paused' }] } }))
    expect(await ACCOUNT_ASKS.passes('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(404, { ok: false, error: { code: 'NOT_FOUND', message: "We couldn't find that order." } }))
    expect(await ACCOUNT_ASKS.order('login-1', 'someone-elses')).toEqual({ kind: 'not_found', message: "We couldn't find that order." })
  })

  it('the stories’ samples are answers the Worker could give, each through its own contract', () => {
    for (const answer of [SAMPLE_ORDERS, DESK_ORDERS]) expect(customerOrdersOutputSchema.safeParse(answer).success).toBe(true)
    for (const answer of [SAMPLE_PASSES, MORE_PASSES]) expect(customerPassesOutputSchema.safeParse(answer).success).toBe(true)
    for (const answer of [SAMPLE_STORE_CREDIT, EVERY_REASON, NO_STORE_CREDIT]) expect(customerStoreCreditOutputSchema.safeParse(answer).success).toBe(true)
    for (const answer of [WEBSITE_ORDER, DESK_ORDER, DESK_MEMBERSHIP_ORDER, DESK_CHARGES_ORDER, GONE_ORDER, PRIVATE_HIRE_ORDER]) expect(orderViewOutputSchema.safeParse(answer).success, answer.orderNumber).toBe(true)
  })
})

describe('the receipt, opened from the account', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('goes back to the account’s order page only for the order this tab opened it for; no storage, no mark', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('window', { sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } })
    expect(receiptBackToAccount(DESK_ORDER_ID)).toBeNull()
    markReceiptFromAccount(DESK_ORDER_ID)
    expect([receiptBackToAccount(DESK_ORDER_ID), receiptBackToAccount(WEBSITE_ORDER_ID)]).toEqual([`/account/orders/${DESK_ORDER_ID}`, null])
    // Storage refused (private browsing): nothing is kept, nothing throws.
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: () => {
          throw new Error('denied')
        },
        setItem: () => {
          throw new Error('denied')
        },
      },
    })
    expect(() => markReceiptFromAccount(DESK_ORDER_ID)).not.toThrow()
    expect(receiptBackToAccount(DESK_ORDER_ID)).toBeNull()
  })
})

const WEB = path.resolve(__dirname, '../..')

// The pages' files are in the account's guard (lib/account/bookings.test.ts: no other site, no server code, no sums).
describe('the pages’ own files', () => {
  it('Get help writes to the club about the order, with its number (L-A18: the Contact page is stage 2)', () => {
    const page = readFileSync(path.join(WEB, 'app/account/orders/[orderId]/page.tsx'), 'utf8')
    expect(page).toContain('helpEmail={helpEmail()}')
    expect(readFileSync(path.join(WEB, 'components/account/AccountOrders.tsx'), 'utf8')).toContain('href={`mailto:${helpEmail}?subject=${encodeURIComponent(view.helpSubject)}`}')
  })
})
