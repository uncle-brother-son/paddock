import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  AFTER_CUTOFF_EVENT,
  CANCELLED_BOOKING,
  CHECKED_IN_BOOKING,
  CREDIT_ONLY_BOOKING,
  FREE_EVENT,
  INSIDE_24_HOURS_BOOKING,
  JUST_CANCELLED_BOOKING,
  JUST_CANCELLED_EVENT,
  NO_UPCOMING_BOOKINGS,
  NO_UPCOMING_EVENTS,
  PAST_BOOKING,
  PAST_EVENT,
  PAYMENT_NEEDED_BOOKING,
  SAMPLE_BOOKINGS,
  SAMPLE_EVENT_BOOKINGS,
  SECOND_BOOKING,
  UPCOMING_BOOKING,
  UPCOMING_EVENT,
  WITH_PAYMENT_NEEDED,
} from '@/components/account/sample-bookings'
import { AFTER_ADD_ONS, AFTER_GUEST } from '@/components/account/sample-booking-changes'
import {
  customerBookingDetailSchema,
  customerBookingsOutputSchema,
  customerEventBookingDetailSchema,
  customerEventBookingsOutputSchema,
  type CustomerBookingDetail,
  type CustomerEventBookingDetail,
} from '@/contracts/customer-account'
import type { RichText } from '@/lib/sanity/schemas'

import { ACCOUNT_ASKS, ACCOUNT_READ_ADDRESS } from './api'
import {
  bookingCard,
  bookingDetail,
  eventBookingCard,
  eventBookingDetail,
  firstNameOf,
  firstParagraph,
  orderPaidWords,
  paidWithWords,
  paidWords,
  pictureAskOf,
  pictureFor,
  resendWaiverWords,
  tabOf,
  waiverNoteWords,
} from './bookings'
import { ACCOUNT_PRESSES } from './presses'
import { ACCOUNT_BOOKINGS_COPY as COPY } from './words'

// W92a: what the account's Bookings and Events pages draw from the Worker's four customer reads, and how they ask.

const payment = (fields: Partial<CustomerBookingDetail['payments'][number]> = {}): CustomerBookingDetail['payments'][number] => ({
  orderId: 'order-1',
  orderNumber: 'PAD-10482',
  change: null,
  amount: '18.00',
  paidWith: ['card'],
  card: { brand: 'visa', last4: '1234', wallet: null },
  sessionCredits: 0,
  addOnCredits: 0,
  addOnsOnly: false,
  ...fields,
})

const rowsOf = (view: ReturnType<typeof bookingDetail>, key: 'people' | 'addons' | 'payment') => view.sections.find((section) => section.key === key)?.rows.map(({ label, status, value }) => [label, status, value])

describe('a list’s card (PurchaseCard, Summary=yes)', () => {
  it('a session booking: Figma’s first card, word for word (WQ69 dates, WQ123 money)', () => {
    const card = bookingCard(UPCOMING_BOOKING)
    expect([card.type, card.title, card.tag, card.meta]).toEqual(['booking', 'Contrast Therapy', 'Upcoming', '08:00 - Thursday 12 November - 60 min - Public - Off-Peak'])
    expect(card.rows.map(({ label, value }) => [label, value])).toEqual([
      ['People', '2'],
      ['Waivers', '1 of 2 signed'],
      ['Add-ons', 'One Towel Hire × 1'],
      ['Paid', '£18 + 1 credit'],
    ])
    expect(card.account).toEqual({ label: 'View booking', href: '/account/bookings/booking-1' })
    expect(card.pictureOf).toEqual({ kind: 'session', id: 'service-contrast' })
    expect(card.calendar).toEqual(UPCOMING_BOOKING.calendar)
    expect([card.lines, card.product]).toEqual([[], null])
  })

  it('no add-ons, no Add-ons row; a private session with no band; several add-ons one after another', () => {
    const card = bookingCard({ ...SECOND_BOOKING, type: 'private', band: null, addons: [] })
    expect(card.meta).toBe('18:00 - Friday 20 November - 90 min - Private')
    expect(card.rows.map((row) => row.key)).toEqual(['people', 'waivers', 'paid'])
    const two = bookingCard({ ...SECOND_BOOKING, addons: [...SECOND_BOOKING.addons, { name: 'Robe Hire', sanityAddonId: null, quantity: 1, price: '5.00', credit: false, ready: false }] })
    expect(two.rows.find((row) => row.key === 'add-ons')?.value).toBe('One Towel Hire × 2, Robe Hire × 1')
  })

  it('tags: Past, Cancelled (under Past, L-A17), and Payment needed with its Pay by (G8)', () => {
    expect(bookingCard(PAST_BOOKING).tag).toBe('Past')
    expect(bookingCard(CANCELLED_BOOKING).tag).toBe('Cancelled')
    const needed = bookingCard(PAYMENT_NEEDED_BOOKING)
    expect(needed.tag).toBe('Payment needed')
    expect(needed.rows.slice(-2).map(({ label, value }) => [label, value])).toEqual([
      ['Paid', '1 credit'],
      ['Pay by', '12:00 - Thursday 12 November'],
    ])
  })

  it('an event booking: People, Waivers, Paid; no Waivers row when nobody is asked to sign; none of a date it hasn’t', () => {
    const card = eventBookingCard(UPCOMING_EVENT)
    expect([card.type, card.title, card.tag, card.meta]).toEqual(['event', 'Aufguss Session with Henry', 'Upcoming', '16:00 - Sunday 27 December'])
    expect(card.rows.map(({ label, value }) => [label, value])).toEqual([
      ['People', '2'],
      ['Waivers', '1 of 2 signed'],
      ['Paid', '£45'],
    ])
    expect(card.account).toEqual({ label: 'View event booking', href: '/account/events/event-booking-1' })
    expect(card.pictureOf).toEqual({ kind: 'event', id: 'event-aufguss' })
    const free = eventBookingCard(FREE_EVENT)
    expect(free.rows.map(({ label, value }) => [label, value])).toEqual([
      ['People', '1'],
      ['Paid', '£0'],
    ])
    expect(eventBookingCard({ ...FREE_EVENT, startsAt: null, endsAt: null, calendar: null }).meta).toBeNull()
  })

  it('paid: money, credits, both, neither', () => {
    expect(paidWords({ money: '18.00', credits: 1 })).toBe('£18 + 1 credit')
    expect(paidWords({ money: '231.00', credits: 0 })).toBe('£231')
    expect(paidWords({ money: '4.50', credits: 0 })).toBe('£4.50')
    expect(paidWords({ money: '0.00', credits: 2 })).toBe('2 credits')
    expect(paidWords({ money: '0.00', credits: 0 })).toBe('£0')
  })

  it('pictures: each session type and event once; a card’s own, or the plain box', () => {
    const cards = [...SAMPLE_BOOKINGS.upcoming, ...SAMPLE_BOOKINGS.past].map(bookingCard)
    expect(pictureAskOf([...cards, eventBookingCard(UPCOMING_EVENT), eventBookingCard(PAST_EVENT)])).toEqual({ products: [], events: ['event-aufguss', 'event-sunrise'], serviceTypes: ['service-contrast'], passTypes: [], plans: [] })
    const picture = { src: 's', srcSet: 's 96w', width: 96, height: 120, alt: 'a' }
    const pictures = { products: {}, events: { 'event-aufguss': { picture } }, serviceTypes: { 'service-contrast': { picture } } }
    expect(pictureFor({ kind: 'session', id: 'service-contrast' }, pictures)).toBe(picture)
    expect(pictureFor({ kind: 'event', id: 'event-aufguss' }, pictures)).toBe(picture)
    expect(pictureFor({ kind: 'event', id: 'event-other' }, pictures)).toBeNull()
    expect(pictureFor(null, pictures)).toBeNull()
    expect(pictureFor({ kind: 'session', id: 'service-contrast' }, { products: {}, events: {} })).toBeNull()
  })

  it('the tab a list opens on', () => {
    expect([tabOf('past'), tabOf('upcoming'), tabOf(undefined), tabOf(['past']), tabOf('PAST')]).toEqual(['past', 'upcoming', 'upcoming', 'upcoming', 'upcoming'])
  })

  it('WQ198: the intros offer only the presses built: cancel with W92f, move with W92m (both built)', () => {
    // W92l and WQ195: and the booking page's own Add Add-on and Add Guest. W92n: and Pay now, there and on the Dashboard.
    expect(ACCOUNT_PRESSES).toEqual({ cancel: true, move: true, payBooking: true, addOns: true, addGuest: true })
    expect([COPY.bookingsIntro(ACCOUNT_PRESSES), COPY.eventsIntro(ACCOUNT_PRESSES)]).toEqual([
      'Move or cancel a booking up to 24 hours before it starts.',
      'Your event bookings. Cancel before each event’s cut-off for store credit.',
    ])
    const none = { cancel: false, move: false, payBooking: false, addOns: false, addGuest: false }
    expect([COPY.bookingsIntro(none), COPY.eventsIntro(none)]).toEqual([null, 'Your event bookings.'])
    expect(COPY.bookingsIntro({ ...none, cancel: true })).toBe('Cancel a booking up to 24 hours before it starts.')
    expect(COPY.bookingsIntro({ ...none, move: true })).toBeNull()
    // Paying for a booking, its add-ons and its guests offer nothing in the lists' intros.
    const others = { ...none, payBooking: true, addOns: true, addGuest: true }
    expect([COPY.bookingsIntro(others), COPY.eventsIntro(others)]).toEqual([null, 'Your event bookings.'])
  })
})

describe('a booking’s page (BookingDetailCard)', () => {
  it('Upcoming (1060:7473): word for word, without the changes batch 1 doesn’t make', () => {
    const view = bookingDetail(UPCOMING_BOOKING)
    expect([view.title, view.tag, view.meta]).toEqual(['Contrast Therapy', 'Upcoming', '08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people'])
    expect(view.body).toBe('Arrive 10 minutes early to check in. Bring swimwear and a water bottle. The Paddock, Old Town, Hebden Bridge, HX7 8SW.')
    expect(view.sections.map((section) => section.title)).toEqual(['Who’s coming', 'Add-ons', 'Payment'])
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place', '(Waiver accepted)', '1 session credit'],
      ['Jim Test', '(Waiting on waiver)', '£15'],
    ])
    expect(rowsOf(view, 'addons')).toEqual([['One Towel Hire × 1', '(Ready on arrival)', '£3']])
    // WQ197: the order's credit after its money (Figma draws "£18.00" alone).
    expect(rowsOf(view, 'payment')).toEqual([
      ['Paid', '(Visa •••• 1234)', '£18 + 1 session credit'],
      ['Order', null, 'PAD-10482'],
    ])
    expect([view.order, view.back, view.calendar]).toEqual(['/account/orders/order-1', '/account/bookings', UPCOMING_BOOKING.calendar])
  })

  it('Past (1122:14962): Jim signed; the add-on has no note; back to the Past tab', () => {
    const view = bookingDetail(PAST_BOOKING)
    expect(view.tag).toBe('Past')
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place', '(Waiver accepted)', '1 session credit'],
      ['Jim Test', '(Waiver signed)', '£15'],
    ])
    expect(rowsOf(view, 'addons')).toEqual([['One Towel Hire × 1', null, '£3']])
    expect([view.back, view.calendar]).toEqual(['/account/bookings?tab=past', null])
  })

  it('a past guest who never signed: where the link went; with no email, no note', () => {
    const places: CustomerBookingDetail['places'] = [
      { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'g1', resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Ann Test', email: null, price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'g2', resendWaiver: false, reminderToCome: false },
      { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'g3', resendWaiver: false, reminderToCome: false },
    ]
    expect(rowsOf(bookingDetail({ ...PAST_BOOKING, places }), 'people')).toEqual([
      ['Jim Test', '(Waiver sent to jim@gmail.com)', '£15'],
      ['Ann Test', null, '£15'],
      ['Your place', null, '£15'],
    ])
  })

  it('Cancelled (not drawn): no arrival words; under Past; how it was paid; W92f: what came back, last', () => {
    const view = bookingDetail(CANCELLED_BOOKING)
    expect([view.tag, view.body, view.back]).toEqual(['Cancelled', null, '/account/bookings?tab=past'])
    expect(rowsOf(view, 'payment')).toEqual([
      ['Paid', '(Store credit and Mastercard •••• 4444)', '£25'],
      ['Order', null, 'PAD-10501'],
      ['Added to your store credit', null, '£25'],
    ])
    expect(view.sections.map((section) => section.key)).toEqual(['people', 'payment'])
  })

  it('W92fg2 (WQ219): once cancelled, each place says who it is and what it cost, nothing of its waiver; nothing to resend', () => {
    // UPCOMING_BOOKING once cancelled: Bob signed, Jim never did (Past would say where his link went).
    const view = bookingDetail(JUST_CANCELLED_BOOKING)
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place', null, '1 session credit'],
      ['Jim Test', null, '£15'],
    ])
    expect(view.waiverResends).toEqual([])
    // The same places on a booking that went ahead: their waivers, as Past draws them.
    expect(rowsOf(bookingDetail({ ...JUST_CANCELLED_BOOKING, tag: 'past' }), 'people')?.map(([, status]) => status)).toEqual(['(Waiver accepted)', '(Waiver sent to jim@gmail.com)'])
  })

  it('W92f: what came back with a cancel, in the popup’s words: store credit, a session credit, add-on credits; none of nothing', () => {
    const cameBack = (back: CustomerBookingDetail['cameBack']) => rowsOf(bookingDetail({ ...CANCELLED_BOOKING, cameBack: back }), 'payment')?.slice(2)
    expect(cameBack({ storeCredit: '18.50', credit: 'membership_credit', addOnCredits: 2 })).toEqual([
      ['Added to your store credit', null, '£18.50'],
      ['Session credit', null, 'Returned'],
      ['Add-on credits', null, 'Returned'],
    ])
    expect(cameBack({ storeCredit: null, credit: 'session_pass_credit', addOnCredits: 0 })).toEqual([['Session credit', null, 'Returned']])
    // A credit that came back but can't be used (the Worker's null), no store credit, £0: nothing to say.
    expect(cameBack({ storeCredit: '0.00', credit: null, addOnCredits: 0 })).toEqual([])
    expect(cameBack(null)).toEqual([])
    // An event booking: its store credit.
    const event = eventBookingDetail({ ...PAST_EVENT, tag: 'cancelled', cameBack: { storeCredit: '45.00' } }, null)
    expect(event.sections.find((section) => section.key === 'payment')?.rows.at(-1)).toMatchObject({ label: 'Added to your store credit', value: '£45' })
  })

  it('Payment needed (G8): Pay by first under Payment, back to Upcoming', () => {
    const view = bookingDetail(PAYMENT_NEEDED_BOOKING)
    expect([view.tag, view.back]).toEqual(['Payment needed', '/account/bookings'])
    expect(rowsOf(view, 'payment')).toEqual([
      ['Pay by', null, '12:00 - Thursday 12 November'],
      ['Paid', null, '1 session credit'],
      ['Order', null, 'PAD-10490'],
    ])
  })

  it('WQ197: a booking paid only with a credit (as live PAD-10055) names it, with no note of how', () => {
    expect(rowsOf(bookingDetail(CREDIT_ONLY_BOOKING), 'payment')).toEqual([
      ['Paid', null, '1 session credit'],
      ['Order', null, 'PAD-10491'],
    ])
  })

  it('WQ197: an order’s money, then its session credits, then its add-on credits; £0 when it took none', () => {
    const paid = (amount: string, sessionCredits: number, addOnCredits: number) => orderPaidWords({ amount, sessionCredits, addOnCredits })
    expect(paid('18.00', 0, 0)).toBe('£18')
    expect(paid('4.50', 0, 0)).toBe('£4.50')
    expect(paid('0.00', 1, 0)).toBe('1 session credit')
    expect(paid('18.00', 1, 0)).toBe('£18 + 1 session credit')
    expect(paid('0.00', 2, 0)).toBe('2 session credits')
    expect(paid('23.00', 0, 2)).toBe('£23 + 2 add-on credits')
    expect(paid('0.00', 1, 1)).toBe('1 session credit + 1 add-on credit')
    expect(paid('15.00', 1, 1)).toBe('£15 + 1 session credit + 1 add-on credit')
    expect(paid('0.00', 0, 0)).toBe('£0')
  })

  it('payments: none (made and settled at the Paddock) is one Paid row', () => {
    // No order: the list card's words (a booking the Worker makes always has its order; W92a report, WQ197).
    expect(rowsOf(bookingDetail({ ...UPCOMING_BOOKING, payments: [] }), 'payment')).toEqual([['Paid', null, '£18 + 1 credit']])
    expect(bookingDetail({ ...UPCOMING_BOOKING, payments: [] }).order).toBeNull()
  })

  it('W92l (1399:34549): more than one order, a row each, oldest first, what it was for after its number, then what they come to together', () => {
    // Figma's, word for word but for the money (WQ123) and Bob's credit (WQ197).
    const after = bookingDetail(AFTER_ADD_ONS)
    expect(rowsOf(after, 'payment')).toEqual([
      ['Order PAD-10482', '(Visa •••• 1234)', '£18 + 1 session credit'],
      ['Order PAD-10519 - Add-ons', null, '£15'],
      ['Total paid', null, '£33 + 1 session credit'],
    ])
    // View Order still goes to the order that made the booking.
    expect(after.order).toBe('/account/orders/order-1')
    // The add-ons just bought are rows of their own, as drawn: never added to the towel that was there.
    expect(rowsOf(after, 'addons')).toEqual([
      ['One Towel Hire × 1', '(Ready on arrival)', '£3'],
      ['One Towel Hire × 1', '(Ready on arrival)', '£3'],
      ['Smoothie High Brown Knoll × 2', '(Ready on arrival)', '£12'],
    ])
    // A guest's own order (not drawn) is an order for a place: its number alone.
    expect(rowsOf(bookingDetail(AFTER_GUEST), 'payment')?.[1]).toEqual(['Order PAD-10520', null, '£15'])
  })

  it('W92l: how each was paid stays beside its order; only "(Card)" alone, which says nothing, is left out (a card paid online has no brand held)', () => {
    const how = (fields: Partial<CustomerBookingDetail['payments'][number]>) =>
      rowsOf(bookingDetail({ ...UPCOMING_BOOKING, payments: [payment({ sessionCredits: 1 }), payment({ orderId: 'order-2', orderNumber: 'PAD-10500', amount: '5.00', card: null, ...fields })] }), 'payment')?.[1]?.[1]
    expect(how({ paidWith: ['cash'] })).toBe('(Cash)')
    expect(how({ paidWith: ['store_credit'] })).toBe('(Store credit)')
    expect(how({ paidWith: ['store_credit', 'card'] })).toBe('(Store credit and card)')
    expect(how({ paidWith: ['card'] })).toBeNull()
    expect(how({ paidWith: ['card'], card: { brand: 'visa', last4: '4242', wallet: null } })).toBe('(Visa •••• 4242)')
    // One order alone is as before, and says "(Card)".
    expect(rowsOf(bookingDetail({ ...UPCOMING_BOOKING, payments: [payment({ card: null })] }), 'payment')?.[0]).toEqual(['Paid', '(Card)', '£18'])
  })

  it('W92l: the total is the Worker’s own (WQ123): figures that don’t add up are written as they came', () => {
    const odd = { ...AFTER_ADD_ONS, paidInAll: { amount: '31.50', sessionCredits: 0, addOnCredits: 2 } }
    expect(rowsOf(bookingDetail(odd), 'payment')?.at(-1)).toEqual(['Total paid', null, '£31.50 + 2 add-on credits'])
    // What the booking is worth now (its list card's words) is another figure, and isn't shown here.
    expect(rowsOf(bookingDetail({ ...odd, paid: { money: '1.00', credits: 9 } }), 'payment')?.at(-1)).toEqual(['Total paid', null, '£31.50 + 2 add-on credits'])
  })

  it('W92l: a cancelled booking with two orders ends with what came back, under the total', () => {
    const cancelled = { ...AFTER_ADD_ONS, tag: 'cancelled' as const, cameBack: { storeCredit: '33.00', credit: 'membership_credit' as const, addOnCredits: 0 } }
    expect(rowsOf(bookingDetail(cancelled), 'payment')?.slice(2)).toEqual([
      ['Total paid', null, '£33 + 1 session credit'],
      ['Added to your store credit', null, '£33'],
      ['Session credit', null, 'Returned'],
    ])
  })

  it('W92lmn (not drawn): a change paid for with nothing on a card wrote no order: its row says what it was for, and how; what a cheaper session gave back is a row of its own', () => {
    const noOrder = { orderId: null, orderNumber: null, card: null, sessionCredits: 0 }
    const moved = payment({ ...noOrder, change: 'move', amount: '5.50', paidWith: ['store_credit', 'gift_card'] })
    const view = bookingDetail({ ...UPCOMING_BOOKING, payments: [payment({ sessionCredits: 1 }), moved], paidInAll: { amount: '23.50', sessionCredits: 1, addOnCredits: 0 }, storeCreditBack: '3.00' })
    expect(rowsOf(view, 'payment')).toEqual([
      ['Order PAD-10482', '(Visa •••• 1234)', '£18 + 1 session credit'],
      ['Booking moved', '(Store credit and gift card)', '£5.50'],
      ['Total paid', null, '£23.50 + 1 session credit'],
      ['Added to your store credit', '(Booking moved)', '£3'],
    ])
    expect(view.order).toBe('/account/orders/order-1')
    // A booking made at the Paddock with no order, then paid for in cash: its one payment, with no order to name or open.
    const settled = bookingDetail({ ...UPCOMING_BOOKING, payments: [payment({ ...noOrder, change: 'payment', amount: '20.00', paidWith: ['cash'] })] })
    expect([rowsOf(settled, 'payment'), settled.order]).toEqual([[['Paid', '(Cash)', '£20']], null])
    // Beside another, it says what it was for; and View Order is the first that wrote an order.
    const two = bookingDetail({ ...UPCOMING_BOOKING, payments: [payment({ ...noOrder, change: 'payment', paidWith: ['cash'] }), payment({ orderId: 'order-7' })] })
    expect([rowsOf(two, 'payment')?.[0], two.order]).toEqual([['Booking paid for', '(Cash)', '£18'], '/account/orders/order-7'])
    // Nothing given back: no row.
    for (const storeCreditBack of [null, '0.00']) expect(rowsOf(bookingDetail({ ...UPCOMING_BOOKING, storeCreditBack }), 'payment')).toHaveLength(2)
  })

  it('W92l: no add-ons yet: the section is there, with no rows, only while the page offers some (its Add Add-on button goes in it)', () => {
    const none = { ...UPCOMING_BOOKING, addons: [] }
    expect(bookingDetail(none).sections.map((section) => section.key)).toEqual(['people', 'payment'])
    expect(bookingDetail(none, true).sections.map((section) => section.key)).toEqual(['people', 'addons', 'payment'])
    expect(rowsOf(bookingDetail(none, true), 'addons')).toEqual([])
    expect(rowsOf(bookingDetail(UPCOMING_BOOKING, true), 'addons')).toEqual([['One Towel Hire × 1', '(Ready on arrival)', '£3']])
  })

  it('places and add-ons: a pass credit is a session credit; no price recorded, no figure; add-on credits', () => {
    const view = bookingDetail({
      ...UPCOMING_BOOKING,
      places: [
        { holder: true, name: 'Bob Test', email: null, price: null, paidBy: 'session_pass_credit', waiverSigned: true, guestId: 'g1', resendWaiver: false, reminderToCome: false },
        { holder: false, name: 'Jim Test', email: null, price: null, paidBy: null, waiverSigned: true, guestId: 'g2', resendWaiver: false, reminderToCome: false },
      ],
      addons: [
        { name: 'One Towel Hire', sanityAddonId: null, quantity: 1, price: '0.00', credit: true, ready: false },
        { name: 'Robe Hire', sanityAddonId: null, quantity: 2, price: '0.00', credit: true, ready: true },
      ],
    })
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place', '(Waiver accepted)', '1 session credit'],
      ['Jim Test', '(Waiver signed)', null],
    ])
    expect(rowsOf(view, 'addons')).toEqual([
      ['One Towel Hire × 1', null, '1 add-on credit'],
      ['Robe Hire × 2', '(Ready on arrival)', '2 add-on credits'],
    ])
  })

  it('how an order paid, in the order the money was taken', () => {
    expect(paidWithWords(payment())).toBe('(Visa •••• 1234)')
    expect(paidWithWords(payment({ paidWith: ['store_credit', 'gift_card', 'card'] }))).toBe('(Store credit, gift card and Visa •••• 1234)')
    expect(paidWithWords(payment({ paidWith: ['gift_card'], card: null }))).toBe('(Gift card)')
    expect(paidWithWords(payment({ paidWith: ['card'], card: null }))).toBe('(Card)')
    expect(paidWithWords(payment({ paidWith: ['card'], card: { brand: null, last4: null, wallet: 'apple_pay' } }))).toBe('(Apple Pay)')
    expect(paidWithWords(payment({ paidWith: [], card: null, amount: '0.00' }))).toBeNull()
  })
})

describe('an event booking’s page', () => {
  it('Upcoming (1061:7499): the member place with both waivers; Jim still to sign; the event’s own words', () => {
    const view = eventBookingDetail(UPCOMING_EVENT, 'The event’s words.')
    expect([view.type, view.title, view.tag, view.meta, view.body]).toEqual(['event', 'Aufguss Session with Henry', 'Upcoming', '16:00 - Sunday 27 December - 2 people', 'The event’s words.'])
    expect(view.sections.map((section) => section.title)).toEqual(['Who’s coming', 'Payment'])
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place - Member price', '(Both waivers accepted)', '£20'],
      ['Jim Test', '(Waiting on waiver)', '£25'],
    ])
    expect(rowsOf(view, 'payment')).toEqual([
      ['Paid', '(Visa •••• 1234)', '£45'],
      ['Order', null, 'PAD-10483'],
    ])
    expect([view.order, view.back]).toEqual(['/account/orders/order-6', '/account/events'])
  })

  it('Past (1315:28218): one waiver accepted; Jim’s link; back to the Past tab; no words, none drawn', () => {
    const view = eventBookingDetail(PAST_EVENT, null)
    expect([view.tag, view.meta, view.body, view.back, view.calendar]).toEqual(['Past', '08:00 - Saturday 17 October - 2 people', null, '/account/events?tab=past', null])
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place - Member price', '(Waiver accepted)', '£15'],
      ['Jim Test', '(Waiver sent to jim@gmail.com)', '£25'],
    ])
  })

  it('a public place has no Member price; a place asked to sign nothing has no note; two signed for a guest; cancelled', () => {
    const attendees: CustomerEventBookingDetail['attendees'] = [
      { holder: true, name: 'Bob Test', email: null, price: '0.00', priceLevel: 'public', waiverSigned: null, eventWaiverSigned: null, attendeeId: 'a1', resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Jim Test', email: null, price: '25.00', priceLevel: 'pre_herd', waiverSigned: true, eventWaiverSigned: true, attendeeId: 'a2', resendWaiver: false, reminderToCome: false },
      { holder: false, name: 'Ann Test', email: null, price: '25.00', priceLevel: 'public', waiverSigned: true, eventWaiverSigned: false, attendeeId: 'a3', resendWaiver: false, reminderToCome: false },
    ]
    const view = eventBookingDetail({ ...FREE_EVENT, attendees }, null)
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place', null, '£0'],
      ['Jim Test', '(Both waivers signed)', '£25'],
      ['Ann Test', '(Waiting on waiver)', '£25'],
    ])
    const cancelled = eventBookingDetail({ ...UPCOMING_EVENT, tag: 'cancelled', calendar: null }, null)
    expect([cancelled.tag, cancelled.back]).toEqual(['Cancelled', '/account/events?tab=past'])
  })

  it('W92fg2 (WQ219): once cancelled (by the customer, or the club calling the event off), each place says who it is and what it cost, nothing of its waivers; nothing to resend', () => {
    const view = eventBookingDetail(JUST_CANCELLED_EVENT, null)
    expect(rowsOf(view, 'people')).toEqual([
      ['Your place - Member price', null, '£20'],
      ['Jim Test', null, '£25'],
    ])
    expect(view.waiverResends).toEqual([])
    // The same places at an event that went ahead: their waivers, as Past draws them.
    expect(rowsOf(eventBookingDetail({ ...JUST_CANCELLED_EVENT, tag: 'past' }, null), 'people')?.map(([, status]) => status)).toEqual(['(Both waivers accepted)', '(Waiver sent to jim@gmail.com)'])
  })

  it('the event’s own words: its first paragraph that is not a bullet, in one line', () => {
    const block = (text: string, listItem: 'bullet' | null = null) => ({ _type: 'block', _key: text, style: 'normal', listItem, markDefs: [], children: [{ _type: 'span', _key: `${text}-s`, text, marks: [] }] })
    const description = [block('Bring a towel.', 'bullet'), block('A guided  Aufguss\nwith Henry.'), block('More.')] as unknown as RichText
    expect(firstParagraph(description)).toBe('A guided Aufguss with Henry.')
    expect(firstParagraph([block('Only a bullet.', 'bullet')] as unknown as RichText)).toBeNull()
    expect(firstParagraph([] as unknown as RichText)).toBeNull()
  })
})

describe('Resend waiver email (W92e)', () => {
  it('a guest the Worker says can be sent it again, never the booker: Jim on the upcoming booking and the upcoming event', () => {
    // W92z2 (N-screens 1): with whether their reminder is still to come (the Worker's `reminderToCome`).
    expect(bookingDetail(UPCOMING_BOOKING).waiverResends).toEqual([{ kind: 'guest', id: 'guest-2', firstName: 'Jim', reminder: true }])
    expect(eventBookingDetail(UPCOMING_EVENT, null).waiverResends).toEqual([{ kind: 'attendee', id: 'attendee-2', firstName: 'Jim', reminder: true }])
    const noneToCome = UPCOMING_BOOKING.places.map((place) => ({ ...place, reminderToCome: false }))
    expect(bookingDetail({ ...UPCOMING_BOOKING, places: noneToCome }).waiverResends).toEqual([{ kind: 'guest', id: 'guest-2', firstName: 'Jim', reminder: false }])
    const noneToComeAtTheEvent = UPCOMING_EVENT.attendees.map((place) => ({ ...place, reminderToCome: false }))
    expect(eventBookingDetail({ ...UPCOMING_EVENT, attendees: noneToComeAtTheEvent }, null).waiverResends).toEqual([{ kind: 'attendee', id: 'attendee-2', firstName: 'Jim', reminder: false }])
    // Signed, past, cancelled, or the booker's own place (the Worker never says so for the booker; the page checks too).
    for (const booking of [PAST_BOOKING, CANCELLED_BOOKING, CREDIT_ONLY_BOOKING]) expect(bookingDetail(booking).waiverResends).toEqual([])
    expect(eventBookingDetail(PAST_EVENT, null).waiverResends).toEqual([])
    const places = UPCOMING_BOOKING.places.map((place) => ({ ...place, resendWaiver: true }))
    expect(bookingDetail({ ...UPCOMING_BOOKING, places }).waiverResends.map((resend) => resend.id)).toEqual(['guest-2'])
  })

  it('the WaiverNote in G18’s words ("they"): its first sentence ("We’ll remind Jim…") only when a reminder is still to come for every guest it names (W92z2), else without it; one guest, two, three', () => {
    const jim = { kind: 'guest' as const, id: 'guest-2', firstName: 'Jim', reminder: false }
    const ann = { ...jim, id: 'guest-3', firstName: 'Ann' }
    const sam = { ...jim, id: 'guest-4', firstName: 'Sam' }
    expect(waiverNoteWords([jim], false)).toBe('If Jim hasn’t signed before your session, they can sign when they arrive.')
    expect(waiverNoteWords([jim], true)).toBe('If Jim hasn’t signed before the event, they can sign when they arrive.')
    expect(waiverNoteWords([jim, ann], false)).toBe('If Jim and Ann haven’t signed before your session, they can sign when they arrive.')
    expect(waiverNoteWords([jim, ann, sam], true)).toBe('If Jim, Ann and Sam haven’t signed before the event, they can sign when they arrive.')
    // A reminder still to come (the Worker's `reminderToCome`): Figma's sentence.
    const due = <View extends { reminder: boolean }>(resend: View): View => ({ ...resend, reminder: true })
    expect(waiverNoteWords([due(jim)], false)).toBe('We’ll remind Jim before your session. If they haven’t signed by then, they can sign when they arrive.')
    expect(waiverNoteWords([due(jim), due(ann)], true)).toBe('We’ll remind Jim and Ann before the event. If they haven’t signed by then, they can sign when they arrive.')
    // One of them with none to come (added inside the 24 hours, say): no promise for the two of them.
    expect(waiverNoteWords([due(jim), ann], false)).toBe('If Jim and Ann haven’t signed before your session, they can sign when they arrive.')
    expect(waiverNoteWords([jim, due(ann), due(sam)], true)).toBe('If Jim, Ann and Sam haven’t signed before the event, they can sign when they arrive.')
    expect([resendWaiverWords(jim, false), resendWaiverWords(jim, true), resendWaiverWords(ann, true)]).toEqual(['Resend waiver email', 'Resend waiver email to Jim', 'Resend waiver email to Ann'])
    expect([firstNameOf('Jim Test'), firstNameOf('  Ann  Marie Smith '), firstNameOf('Cher')]).toEqual(['Jim', 'Ann', 'Cher'])
  })
})

describe('the four reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }))

  it('ask this site with the login, never cached, the ids in the address', async () => {
    const fetched = reply(200, { ok: true, data: SAMPLE_BOOKINGS })
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'answer', answer: SAMPLE_BOOKINGS })
    const [address, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    expect([address, init.cache, init.headers]).toEqual(['/api/v1/customer/bookings', 'no-store', { authorization: 'Bearer login-1' }])
    expect([ACCOUNT_READ_ADDRESS.booking('a/b'), ACCOUNT_READ_ADDRESS.eventBookings, ACCOUNT_READ_ADDRESS.eventBooking('e 1')]).toEqual([
      '/api/v1/customer/bookings/a%2Fb',
      '/api/v1/customer/event-bookings',
      '/api/v1/customer/event-bookings/e%201',
    ])
  })

  it('the stories’ samples are answers the Worker could give, each through its own contract', () => {
    for (const answer of [SAMPLE_BOOKINGS, NO_UPCOMING_BOOKINGS, WITH_PAYMENT_NEEDED]) expect(customerBookingsOutputSchema.safeParse(answer).success).toBe(true)
    for (const answer of [SAMPLE_EVENT_BOOKINGS, NO_UPCOMING_EVENTS]) expect(customerEventBookingsOutputSchema.safeParse(answer).success).toBe(true)
    for (const booking of [UPCOMING_BOOKING, SECOND_BOOKING, PAST_BOOKING, CANCELLED_BOOKING, PAYMENT_NEEDED_BOOKING, CREDIT_ONLY_BOOKING]) {
      expect(customerBookingDetailSchema.safeParse(booking).success, booking.bookingId).toBe(true)
    }
    for (const booking of [UPCOMING_EVENT, FREE_EVENT, PAST_EVENT]) expect(customerEventBookingDetailSchema.safeParse(booking).success, booking.eventBookingId).toBe(true)
    // W92f: the reads after a cancel, and after its quote's refusal (the cancel stories); W92fg2: checked in.
    for (const booking of [JUST_CANCELLED_BOOKING, INSIDE_24_HOURS_BOOKING, CHECKED_IN_BOOKING]) expect(customerBookingDetailSchema.safeParse(booking).success, booking.tag).toBe(true)
    for (const booking of [JUST_CANCELLED_EVENT, AFTER_CUTOFF_EVENT]) expect(customerEventBookingDetailSchema.safeParse(booking).success, booking.tag).toBe(true)
  })

  it('each answer is read through its own contract; one it doesn’t know is a fault', async () => {
    vi.stubGlobal('fetch', reply(200, { ok: true, data: UPCOMING_EVENT }))
    expect(await ACCOUNT_ASKS.eventBooking('login-1', 'event-booking-1')).toEqual({ kind: 'answer', answer: UPCOMING_EVENT })
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { ...UPCOMING_BOOKING, staffNote: 'x' } }))
    expect(await ACCOUNT_ASKS.booking('login-1', 'booking-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { upcoming: [] } }))
    expect(await ACCOUNT_ASKS.eventBookings('login-1')).toEqual({ kind: 'fault' })
  })

  it('refusals: a login it won’t take; not found in the Worker’s words; an id that is no booking’s; anything else', async () => {
    vi.stubGlobal('fetch', reply(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Please sign in.' } }))
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'signed_out' })
    vi.stubGlobal('fetch', reply(403, { ok: false, error: { code: 'FORBIDDEN', message: 'x' } }))
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'signed_out' })
    vi.stubGlobal('fetch', reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'x', details: { message: 'We couldn’t find that booking.' } } }))
    expect(await ACCOUNT_ASKS.booking('login-1', 'b')).toEqual({ kind: 'not_found', message: 'We couldn’t find that booking.' })
    vi.stubGlobal('fetch', reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'We couldn’t find that event booking.' } }))
    expect(await ACCOUNT_ASKS.eventBooking('login-1', 'e')).toEqual({ kind: 'not_found', message: 'We couldn’t find that event booking.' })
    vi.stubGlobal('fetch', reply(400, { ok: false, error: { code: 'BAD_REQUEST', message: 'x' } }))
    expect(await ACCOUNT_ASKS.booking('login-1', 'not-an-id')).toEqual({ kind: 'not_found', message: null })
    vi.stubGlobal('fetch', reply(500, { ok: false, error: { code: 'INTERNAL', message: 'x' } }))
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })))
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await ACCOUNT_ASKS.bookings('login-1')).toEqual({ kind: 'fault' })
  })
})

const WEB = path.resolve(__dirname, '../..')

/** Every file under a folder (or the file itself), by its path from web/. */
function filesIn(place: string): string[] {
  const full = path.join(WEB, place)
  if (statSync(full).isFile()) return [place]
  return readdirSync(full).flatMap((name) => filesIn(path.join(place, name)))
}

/** The pages' own files (their tests and stories apart). */
const PAGES = [
  'lib/account',
  'components/account',
  'app/account',
  'components/components/cards/BookingDetailCard.tsx',
  'components/components/cards/DetailRow.tsx',
  'components/components/cards/OrderCard.tsx',
  'components/components/feedback/EmptyState.tsx',
  // W92d.
  'components/components/cards/Stat.tsx',
  'components/components/cards/AttentionCard.tsx',
  // W92e.
  'components/components/cards/SavedCard.tsx',
  'components/components/feedback/Toast.tsx',
  // W92h.
  'components/components/cards/AddCardTile.tsx',
]
  .flatMap(filesIn)
  .filter((file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file) && !file.endsWith('sample-bookings.ts'))
/** A file's code, without its comments (which say what is never done). */
const code = (file: string): string =>
  readFileSync(path.join(WEB, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

describe('the pages’ own files', () => {
  it('are all there', () => {
    for (const file of ['app/account/bookings/page.tsx', 'app/account/bookings/[bookingId]/page.tsx', 'app/account/events/page.tsx', 'app/account/events/[eventBookingId]/page.tsx', 'app/account/actions.ts', 'lib/account/api.ts']) expect(PAGES).toContain(file)
    // W92b's.
    for (const file of [
      'app/account/orders/page.tsx',
      'app/account/orders/[orderId]/page.tsx',
      'app/account/passes/page.tsx',
      'app/account/store-credit/page.tsx',
      'components/account/AccountOrders.tsx',
      'components/account/AccountMoney.tsx',
      'components/account/sample-orders.ts',
      'components/components/cards/OrderCard.tsx',
      'lib/account/orders.ts',
      'lib/account/receipt.ts',
    ]) {
      expect(PAGES).toContain(file)
    }
    // W92c's.
    for (const file of ['app/account/membership/page.tsx', 'components/account/AccountMembership.tsx', 'components/account/sample-memberships.ts', 'lib/account/membership.ts', 'lib/account/presses.ts']) {
      expect(PAGES).toContain(file)
    }
    // W92d's.
    for (const file of [
      'app/account/page.tsx',
      'components/account/AccountDashboard.tsx',
      'components/account/sample-dashboard.ts',
      'components/components/cards/AttentionCard.tsx',
      'components/components/cards/Stat.tsx',
      'lib/account/dashboard.ts',
    ]) {
      expect(PAGES).toContain(file)
    }
    // W92e's.
    for (const file of [
      'app/account/details/page.tsx',
      'app/account/preferences/page.tsx',
      'components/account/AccountDetails.tsx',
      'components/account/AccountPreferences.tsx',
      'components/account/useAccountPress.ts',
      'components/account/sample-writes.ts',
      'components/components/cards/SavedCard.tsx',
      'components/components/feedback/Toast.tsx',
      'lib/account/details.ts',
      'lib/account/writes.ts',
    ]) {
      expect(PAGES).toContain(file)
    }
    // W92f's.
    for (const file of ['components/account/CancelPopup.tsx', 'lib/account/cancel.ts']) expect(PAGES).toContain(file)
    // W92g's.
    for (const file of ['components/account/MembershipCancelPopup.tsx', 'lib/account/membership-cancel.ts']) expect(PAGES).toContain(file)
    // W92h's.
    for (const file of ['components/account/CardPopup.tsx', 'components/components/cards/AddCardTile.tsx', 'lib/account/card.ts']) expect(PAGES).toContain(file)
    // W92i's.
    expect(PAGES).toContain('lib/account/card-pay.ts')
    // W92j's.
    for (const file of ['components/account/EmailChangePopup.tsx', 'lib/account/email-change.ts']) expect(PAGES).toContain(file)
    // W92k's.
    for (const file of ['components/account/ChangePayPopup.tsx', 'lib/account/change-pay.ts']) expect(PAGES).toContain(file)
    // W92lmn's.
    for (const file of [
      'components/account/AddGuestPopup.tsx',
      'components/account/AddOnsChange.tsx',
      'components/account/AddOnsPanel.tsx',
      'components/account/ChangePopup.tsx',
      'components/account/MoveChange.tsx',
      'components/account/MoveConfirmPopup.tsx',
      'components/account/MovePanel.tsx',
      'components/account/sample-booking-changes.ts',
      'lib/account/booking-changes.ts',
    ]) {
      expect(PAGES).toContain(file)
    }
    // W92o's.
    for (const file of [
      'app/account/close/page.tsx',
      'components/account/AccountClose.tsx',
      'components/account/AccountClosed.tsx',
      'components/account/sample-close.ts',
      'components/account/useAccountClosed.ts',
      'components/account/usePageTop.ts',
      'lib/account/close.ts',
    ]) {
      expect(PAGES).toContain(file)
    }
  })

  it('ask only this site, hold no server code, make no sum and log nothing', () => {
    for (const file of PAGES) {
      const text = code(file)
      expect(text.match(/https?:\/\/[^\s'"`)]+/g) ?? [], file).toEqual([])
      expect(text, file).not.toMatch(/from '@\/server\//)
      // Every figure is the Worker's, written with `pounds`: none is parsed, rounded or added up here.
      expect(text, file).not.toMatch(/parseFloat|parseInt|toFixed|Number\(|Math\.round|console\./)
    }
  })

  it('the pages offer no change but W92e’s to W92o’s: only the cancels and the booking’s own changes read what a change would use; only the presses post, from one file, to the customer’s own routes', () => {
    for (const file of PAGES) {
      const text = code(file)
      // `offers` and `cutoffs` (and an event's `cancelUntil`) are for the change slices (W92l, W92m). W92c: a
      // membership's minimum term `complete` is for its cancel (W92g). W92f: the cancel's own file reads the cancel's.
      // W92g: the membership cancel's own file reads its quote's `complete` (the note's first sentence), nothing else.
      if (file === 'lib/account/cancel.ts') {
        // W92m: and whether the booking can be moved, for the note the two share; W92n: and whether it can still be paid
        // for, for a Payment needed booking's.
        expect(text.match(/\.offers\.\w+|\.cutoffs\.\w+|\.cancelUntil\b/g)?.sort()).toEqual(['.cancelUntil', '.cancelUntil', '.cancelUntil', '.cutoffs.moveOrCancel', '.offers.cancel', '.offers.cancel', '.offers.cancel', '.offers.cancel', '.offers.move', '.offers.pay'])
        expect(text, file).not.toMatch(/\.complete\b/)
      } else if (file === 'lib/account/membership-cancel.ts') {
        expect(text.match(/\.complete\b/g)).toEqual(['.complete'])
        expect(text, file).not.toMatch(/\.offers\b|\.cutoffs\b|\.cancelUntil\b/)
      } else if (file === 'lib/account/membership.ts') {
        // W92fg-fixes (the W92g report's noticed 1): the Membership card offers Cancel membership by W40's answer.
        // W96: and Change plan by the Worker's own answer.
        expect(text.match(/\.offers\.\w+/g)).toEqual(['.offers.changePlan', '.offers.cancel'])
        expect(text, file).not.toMatch(/\.cutoffs\b|\.cancelUntil\b|\.complete\b/)
      } else if (file === 'lib/account/booking-changes.ts') {
        // W92lmn: Add add-ons, Add Guest, the move and Pay now, each by its own offer; the add-ons' cut-off is the panel's note's.
        expect(text.match(/\.offers\.\w+|\.cutoffs\.\w+/g)?.sort()).toEqual(['.cutoffs.addOns', '.offers.addGuest', '.offers.addOns', '.offers.move', '.offers.pay'])
        expect(text, file).not.toMatch(/\.cancelUntil\b|\.complete\b/)
      } else {
        expect(text, file).not.toMatch(/\.offers\b|\.cutoffs\b|\.cancelUntil\b|\.complete\b/)
      }
      // W92e: Save details, Save address, Save preferences and the resends; W92f: the cancels and their quotes; W92g:
      // the membership's cancel and keep; W92h: the card-save and the card's save; W92i: the failed renewal's payment;
      // W92j: the email's check and its sync; W92k: how a change's payment ended (lib/account/writes.ts) post; nothing
      // else. W92g's quote and W92i's are GETs, asked as the reads are (no method named).
      if (file !== 'lib/account/writes.ts') expect(text, file).not.toMatch(/method: 'POST'|method: "POST"|\.post\(/)
    }
    const writes = code('lib/account/writes.ts')
    expect(writes.match(/method: '[A-Z]+'/g)).toEqual(["method: 'POST'"])
    const addresses = writes.match(/['`]\/api\/[^'`]*['`]/g) ?? []
    // W92h: the 13 before it, and the card's two. W92i: and the failed renewal's two (its quote, its payment), each its
    // membership's own. W92j: and Change email's two (the check before a code is sent, the record's update after it).
    // W92k: and how a booking change's payment ended, its record's own. W92lmn: and the booking's own changes, a quote
    // and a press each (add-ons, a guest, a move, paying for a Payment needed one). W92o: and closing the account (its
    // quote a GET at the close's own address, its code, the close) and the copy of their data (its state, a GET, and the
    // press at one address): none of them is sent an address to email, or a customer.
    // W96: and a change of plan's three (its quote a GET, the change, its undo).
    expect(addresses).toHaveLength(34)
    expect(addresses.slice(-21)).toEqual([
      '`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change/quote`',
      '`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change`',
      '`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change/undo`',
      "'/api/v1/customer/card/setup'",
      "'/api/v1/customer/card'",
      '`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/retry-payment/quote`',
      '`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/retry-payment`',
      "'/api/v1/customer/email/check'",
      "'/api/v1/customer/email/sync'",
      '`/api/v1/customer/booking-payments/${encodeURIComponent(pendingId)}/finish`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/addons/quote`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/addons`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/guests/quote`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/guests`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/move/quote`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/move`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/settle/quote`',
      '`/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/settle`',
      "'/api/v1/customer/close'",
      "'/api/v1/customer/close/code'",
      "'/api/v1/customer/export'",
    ])
    for (const address of addresses) expect(address).toMatch(/^['`]\/api\/v1\/customer\//)
  })

  it('W92k: what a change’s press sends is made in one place, from the Worker’s quote alone; W92lmn: the booking page’s own changes open the step', () => {
    // The figures a press sends are read off the quote as they came (`changePaySentOf`), by the step; W92m: and by the
    // move's popup, for a move with nothing to pay, which needs no step.
    expect(PAGES.filter((file) => /\bchangePaySentOf\(/.test(code(file))).sort()).toEqual(['components/account/ChangePayPopup.tsx', 'components/account/MoveConfirmPopup.tsx', 'lib/account/change-pay.ts'])
    expect(code('components/account/MoveConfirmPopup.tsx').match(/changePaySentOf\([^)]*\)/g)).toEqual(["changePaySentOf(quote.pay, 'card')"])
    const step = code('components/account/ChangePayPopup.tsx')
    expect(step.match(/changePaySentOf\([^)]*\)/g)).toEqual(['changePaySentOf(pay, payWith)', 'changePaySentOf(pay, payWith)'])
    expect(step.match(/const pay = [^\n]+/g)).toEqual(['const pay = shown?.pay ?? null'])
    expect(code('lib/account/change-pay.ts').match(/confirmed: \{[^}]*\}/g)).toEqual(['confirmed: { amountDue: pay.amountDue, toPay: pay.toPay }'])
    // W92lmn: Add add-ons opens the popup after its panel, and a dearer move after its own popup; Add Guest holds the step
    // after the guest's details; a Payment needed booking's is the popup alone, the same one for its page and the Dashboard.
    expect(PAGES.filter((file) => /\bChangePay(Popup|Step)\b/.test(code(file))).sort()).toEqual([
      'components/account/AddGuestPopup.tsx',
      'components/account/AddOnsChange.tsx',
      'components/account/ChangePayPopup.tsx',
      'components/account/MoveChange.tsx',
      'components/account/PayBookingPopup.tsx',
    ])
    expect(PAGES.filter((file) => /\bPayBookingPopup\b/.test(code(file))).sort()).toEqual(['components/account/AccountBookingDetail.tsx', 'components/account/AccountDashboard.tsx', 'components/account/PayBookingPopup.tsx'])
    // The add-on credits an add-ons press sends are the quote's on screen, never counted on the page (R7).
    expect(code('lib/account/booking-changes.ts').match(/credits: [\w.]+/g)).toEqual(['credits: quote.credits', 'credits: agreed.credits'])
    // And what a move's press sends of store credit and their session credit (W92m).
    expect(code('lib/account/booking-changes.ts').match(/storeCreditBack: [\w.]+/g)).toEqual(['storeCreditBack: quote.storeCreditBack'])
  })

  it('W92o: what a close sends is made in one place, from the Worker’s quote alone (Q18), and only Close my account closes; the last page is the shell’s, shown before the sign-out', () => {
    expect(code('lib/account/close.ts').match(/confirmed: \{[^\n]+/g)).toEqual(['confirmed: { passes: passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft })) },'])
    const page = code('components/account/AccountClose.tsx')
    expect(page.match(/confirmed: [\w.]+/g)).toEqual(['confirmed: view.confirmed'])
    expect(PAGES.filter((file) => /\bwrites\.close\(/.test(code(file)))).toEqual(['components/account/AccountClose.tsx'])
    expect(page).toMatch(/showClosed\(last\)[\s\S]*await account\.logOut\(\)/)
    expect(PAGES.filter((file) => /\buseShowClosed\(/.test(code(file)))).toEqual(['components/account/AccountClose.tsx'])
    expect(PAGES.filter((file) => /<AccountClosed /.test(code(file)))).toEqual(['components/account/AccountShell.tsx'])
  })

  it('W92i: no page file says what a payment is for but the Worker’s quote: the amount a payment press sends is one the quote gave, and the card its brand and last four', () => {
    // The press's figures are made in one place, from an amount and a card handed to it; nothing else builds them.
    const makers = PAGES.filter((file) => /\bpaymentRetry\(/.test(code(file)))
    expect(makers.sort()).toEqual(['components/account/CardPopup.tsx', 'lib/account/writes.ts'])
    const popup = code('components/account/CardPopup.tsx')
    expect(popup.match(/calls\.paymentRetry\([^)]*\)/g)).toEqual(['calls.paymentRetry(login, key, paying.membershipId, figures)'])
    expect(popup.match(/const figures = [^\n]+/g)).toEqual(['const figures = payFiguresOf(paying.amount, card)'])
    // What a press pays is the amount the offer holds (the quote's own text, handed on as it came): every amount set in
    // the two files is one of those three, and none is made (the types' `amount: string` aside).
    const given = (text: string) => (text.match(/\bamount: [\w.]+/g) ?? []).filter((one) => one !== 'amount: string')
    expect(given(popup)).toEqual(['amount: paying.amount', 'amount: payable.amount'])
    expect(given(code('lib/account/card-pay.ts'))).toEqual(['amount: quote.amount'])
  })

  it('the one server action asks Sanity only, by an id it checks, and never throws', () => {
    const actions = code('app/account/actions.ts')
    expect(actions).toMatch(/^'use server'/)
    expect(actions).toContain('LOOKS_LIKE_AN_ID.test(sanityEventId)')
    expect(actions).not.toMatch(/fetch\(|cookies\(|headers\(/)
  })
})
