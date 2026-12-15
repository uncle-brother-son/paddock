import type { CustomerOrdersOutput, CustomerPassesOutput, CustomerStoreCreditOutput } from '@/contracts/customer-account'
import type { OrderView, OrderViewOutput } from '@/contracts/order-view'

// W92b: the Worker's reads as the account's Orders, an order's page, Passes and Store credit stories answer them. The
// Orders list, the website order, the two passes and the store credit history are Figma's own frames (Orders
// 1061:7629, Order detail 1061:7769, Passes 1089:15849, Store credit 1062:7815), with what the Worker would answer where
// Figma's words are its own (an add-on's category, a pass's name). The desk orders are made on the live desk orders'
// shapes (briefs/W92b-report.md lists them by number), with made-up people.

// W94b: `vatIncluded` is the receipt's alone (the account's order page doesn't show it), so these samples leave it null.
const NO_TOTALS: OrderView['totals'] = { subtotal: '0.00', discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [], totalPaid: '0.00', vatIncluded: null }

const BASE: OrderView = {
  placedAt: '2026-11-10T10:15:00Z',
  payment: 'paid',
  channel: 'online',
  paidBy: 'card',
  customer: { firstName: 'Bob', email: 'bob@gmail.com' },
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
  card: null,
}

export const WEBSITE_ORDER_ID = 'order-10482'
export const DESK_ORDER_ID = 'order-10023'

/** Figma's Orders list (1061:7629): its four orders, with the words each card's component gives them. */
export const SAMPLE_ORDERS: CustomerOrdersOutput = {
  orders: [
    {
      orderId: WEBSITE_ORDER_ID,
      orderNumber: 'PAD-10482',
      placedOn: '2026-11-10',
      channel: 'online',
      status: 'dispatched',
      totalPaid: '161.00',
      items: [
        { kind: 'booking', name: 'Contrast Therapy', count: 2, amount: null, billing: null },
        { kind: 'event', name: 'Aufguss Session with Henry', count: 2, amount: null, billing: null },
        { kind: 'product', name: 'The Paddock T-Shirt', count: 1, amount: null, billing: null },
        { kind: 'gift_card', name: '', count: 1, amount: '60.00', billing: null },
      ],
    },
    {
      orderId: 'order-10391',
      orderNumber: 'PAD-10391',
      placedOn: '2026-10-28',
      channel: 'paddock',
      status: 'paid',
      totalPaid: '6.00',
      items: [{ kind: 'add_on', name: 'High Brown Knoll', count: 1, amount: null, billing: null }],
    },
    {
      orderId: 'order-10210',
      orderNumber: 'PAD-10210',
      placedOn: '2026-10-02',
      channel: 'online',
      status: 'refunded',
      totalPaid: '15.00',
      items: [{ kind: 'booking', name: 'Contrast Therapy', count: 1, amount: null, billing: null }],
    },
    {
      orderId: 'order-10305',
      orderNumber: 'PAD-10305',
      placedOn: '2026-09-12',
      channel: 'online',
      status: 'paid',
      totalPaid: '45.00',
      items: [{ kind: 'membership', name: 'Core - 4 Sessions', count: 1, amount: null, billing: 'monthly' }],
    },
  ],
}

/**
 * Not drawn: the other desk shapes in the list (lib/account/orders.ts writes each): a split payment part refunded
 * since, a membership at the Paddock (yearly), a payment date change, a guest added to a booking another order made,
 * a physical gift card collected, and a membership line that names no plan.
 */
export const DESK_ORDERS: CustomerOrdersOutput = {
  orders: [
    {
      orderId: DESK_ORDER_ID,
      orderNumber: 'PAD-10023',
      placedOn: '2026-11-19',
      channel: 'paddock',
      status: 'part_refunded',
      totalPaid: '34.00',
      // A line each: the order page's two smoothies (one refunded since; a refunded line is still listed).
      items: [
        { kind: 'booking', name: 'Contrast Therapy', count: 2, amount: null, billing: null },
        { kind: 'add_on', name: 'High Brown Knoll', count: 1, amount: null, billing: null },
        { kind: 'add_on', name: 'High Brown Knoll', count: 1, amount: null, billing: null },
      ],
    },
    {
      orderId: 'order-10026',
      orderNumber: 'PAD-10026',
      placedOn: '2026-11-18',
      channel: 'paddock',
      status: 'paid',
      totalPaid: '1600.00',
      items: [{ kind: 'membership', name: 'Herd - All-Access', count: 1, amount: null, billing: 'yearly' }],
    },
    {
      orderId: 'order-10034',
      orderNumber: 'PAD-10034',
      placedOn: '2026-11-17',
      channel: 'paddock',
      status: 'paid',
      totalPaid: '10.00',
      items: [{ kind: 'payment_date_change', name: 'Foal - Core', count: 1, amount: null, billing: null }],
    },
    {
      orderId: 'order-10032',
      orderNumber: 'PAD-10032',
      placedOn: '2026-11-16',
      channel: 'paddock',
      status: 'paid',
      totalPaid: '15.00',
      items: [{ kind: 'booking_payment', name: 'Contrast Therapy', count: 1, amount: null, billing: null }],
    },
    {
      orderId: 'order-10030',
      orderNumber: 'PAD-10030',
      placedOn: '2026-11-15',
      channel: 'paddock',
      status: 'collected',
      totalPaid: '50.00',
      items: [{ kind: 'gift_card', name: '', count: 1, amount: '50.00', billing: null }],
    },
    {
      orderId: 'order-10002',
      orderNumber: 'PAD-10002',
      placedOn: '2026-11-02',
      channel: 'paddock',
      status: 'paid',
      totalPaid: '49.00',
      items: [{ kind: 'membership', name: '', count: 1, amount: null, billing: null }],
    },
  ],
}

const CONTRAST: OrderView['bookings'][number] = {
  bookingId: 'booking-1',
  name: 'Contrast Therapy',
  sanityServiceTypeId: 'service-contrast',
  startsAt: '2026-11-12T08:00:00+00:00',
  endsAt: '2026-11-12T09:00:00+00:00',
  minutes: 60,
  type: 'public',
  band: 'Off-Peak',
  people: 2,
  status: 'confirmed',
  upcoming: true,
  seats: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '0.00', paidBy: 'membership_credit', waiverSigned: true },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false },
  ],
  paidTowards: null,
  hirePrice: null,
  addons: [{ name: 'One Towel Hire', sanityAddonId: 'addon-towel', quantity: 1, price: '3.00', credit: false, prepared: true, removed: false }],
  calendar: { uid: 'booking-booking-1@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
}

const confirmed = (orderId: string, orderNumber: string, order: OrderView): OrderViewOutput => ({ orderId, orderNumber, status: 'confirmed', order })

/** Figma's Order detail (1061:7769, on a phone 1110:12333): a session, an event at the member's price, a T-shirt to post, a gift card. */
export const WEBSITE_ORDER: OrderViewOutput = confirmed(WEBSITE_ORDER_ID, 'PAD-10482', {
  ...BASE,
  bookings: [CONTRAST],
  events: [
    {
      eventBookingId: 'event-booking-1',
      name: 'Aufguss Session with Henry',
      sanityEventId: 'event-aufguss',
      startsAt: '2026-12-27T16:00:00+00:00',
      endsAt: '2026-12-27T17:30:00+00:00',
      places: 2,
      status: 'confirmed',
      upcoming: true,
      attendees: [
        { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '20.00', priceLevel: 'herd', waiverSigned: true, eventWaiverSigned: null, cancelled: false },
        { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: null, cancelled: false },
      ],
      calendar: { uid: 'event-event-booking-1@thepaddockwellnessclub.co.uk', title: 'Aufguss Session with Henry', startsAt: '2026-12-27T16:00:00+00:00', endsAt: '2026-12-27T17:30:00+00:00', sequence: 0 },
    },
  ],
  products: [{ name: 'The Paddock T-Shirt', sanityProductId: 'tee-brown', size: 'Medium', quantity: 1, price: '45.00', fulfilled: false, refunded: false }],
  // W92e: a digital card still to use: Resend gift card shows on it.
  giftCards: [{ amount: '60.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Sam', recipientEmail: 'sam@gmail.com', withMessage: true, refunded: false, giftCardId: 'gift-card-1', resend: true }],
  delivery: { method: 'standard', address: { name: 'Bob Test', line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'GB' } },
  totals: { ...NO_TOTALS, subtotal: '168.00', postage: { method: 'standard', amount: '5.00' }, sessionCredits: 1, storeCredit: '12.00', totalPaid: '161.00' },
  card: { brand: 'visa', last4: '1234', wallet: null },
})

/**
 * Not drawn: an order at the Paddock's desk paid in parts (store credit, then the card reader and cash: PAD-10023's
 * shape) and part refunded since (one of its two smoothies, back to the card). Its session is past: its guest never
 * signed. The reader kept no card's details: "Total paid (Card)".
 */
export const DESK_ORDER: OrderViewOutput = confirmed(DESK_ORDER_ID, 'PAD-10023', {
  ...BASE,
  placedAt: '2026-11-19T09:40:00Z',
  payment: 'partially_refunded',
  channel: 'paddock',
  paidBy: 'card',
  bookings: [
    {
      ...CONTRAST,
      bookingId: 'booking-10023',
      startsAt: '2026-11-19T10:00:00+00:00',
      endsAt: '2026-11-19T11:00:00+00:00',
      status: 'completed',
      upcoming: false,
      seats: [
        { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: true },
        { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false },
      ],
      addons: [],
      calendar: { uid: 'booking-booking-10023@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-19T10:00:00+00:00', endsAt: '2026-11-19T11:00:00+00:00', sequence: 0 },
    },
  ],
  standaloneAddOns: [
    { name: 'High Brown Knoll', sanityAddonId: 'addon-smoothie', quantity: 1, price: '6.00', refunded: false },
    { name: 'High Brown Knoll', sanityAddonId: 'addon-smoothie', quantity: 1, price: '6.00', refunded: true },
  ],
  totals: { ...NO_TOTALS, subtotal: '42.00', storeCredit: '8.00', totalPaid: '34.00' },
})

/** Not drawn: a yearly membership sold at the Paddock, paid in cash (PAD-10026's shape). */
export const DESK_MEMBERSHIP_ORDER: OrderViewOutput = confirmed('order-10026', 'PAD-10026', {
  ...BASE,
  placedAt: '2026-11-18T12:05:00Z',
  channel: 'paddock',
  paidBy: 'cash',
  memberships: [
    {
      name: 'Herd - All-Access',
      level: 'all_access',
      sanityPlanId: null,
      billing: 'yearly',
      price: '1600.00',
      status: 'active',
      startDate: '2026-11-18',
      nextPaymentDate: '2027-11-18',
      minimumTermMonths: null,
      sessionsPerMonth: null,
      unlimited: true,
      addOnsPerMonth: 4,
      renewalCard: null,
    },
  ],
  totals: { ...NO_TOTALS, subtotal: '1600.00', totalPaid: '1600.00' },
})

/** Not drawn: a payment date change (PAD-10034's shape) and a guest added at the desk to a booking another order made (PAD-10032's). */
export const DESK_CHARGES_ORDER: OrderViewOutput = confirmed('order-10034', 'PAD-10034', {
  ...BASE,
  placedAt: '2026-11-17T15:30:00Z',
  channel: 'paddock',
  paidBy: 'card',
  membershipCharges: [{ kind: 'payment_date_change', name: 'Foal - Core', price: '10.00', refunded: false, newPaymentDate: '2026-12-05' }],
  bookings: [{ ...CONTRAST, bookingId: 'booking-2', seats: [], paidTowards: '15.00', addons: [] }],
  totals: { ...NO_TOTALS, subtotal: '25.00', totalPaid: '25.00' },
})

/** Not drawn: a physical gift card handed over at the club, and a T-shirt posted since (an online order, the Worker's G19 words). */
export const GONE_ORDER: OrderViewOutput = confirmed('order-10030', 'PAD-10030', {
  ...BASE,
  placedAt: '2026-11-15T11:00:00Z',
  products: [{ name: 'The Paddock T-Shirt', sanityProductId: 'tee-brown', size: 'Medium', quantity: 1, price: '45.00', fulfilled: true, refunded: false }],
  giftCards: [{ amount: '50.00', format: 'physical', sentBy: 'collect', fulfilled: true, recipientName: null, recipientEmail: null, withMessage: false, refunded: false, giftCardId: 'gift-card-2', resend: false }],
  delivery: { method: 'standard', address: { name: 'Bob Test', line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'GB' } },
  totals: { ...NO_TOTALS, subtotal: '95.00', postage: { method: 'standard', amount: '5.00' }, totalPaid: '100.00' },
  card: { brand: 'visa', last4: '1234', wallet: 'apple_pay' },
})

/**
 * Not drawn (WQ199): a private hire at the Paddock's desk on the card reader (PAD-10021's shape: its session, time,
 * add-on and figures). Priced as a whole, its price is its own row ("Private hire £105") and its place carries no
 * figure. The session is past and its waiver was never signed.
 */
export const PRIVATE_HIRE_ORDER: OrderViewOutput = confirmed('order-10021', 'PAD-10021', {
  ...BASE,
  placedAt: '2026-10-22T16:59:30Z',
  channel: 'paddock',
  paidBy: 'card',
  bookings: [
    {
      ...CONTRAST,
      bookingId: 'booking-10021',
      name: 'Contrast Therapy - Private 60 min',
      startsAt: '2026-10-23T11:45:00+01:00',
      endsAt: '2026-10-23T12:45:00+01:00',
      type: 'private',
      band: 'Core',
      people: 1,
      upcoming: false,
      seats: [{ holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: null, paidBy: 'paid', waiverSigned: false }],
      hirePrice: '105.00',
      addons: [{ name: 'High Brown Knoll', sanityAddonId: 'addon-smoothie', quantity: 1, price: '5.00', credit: false, prepared: true, removed: false }],
      calendar: { uid: 'booking-booking-10021@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy - Private 60 min', startsAt: '2026-10-23T11:45:00+01:00', endsAt: '2026-10-23T12:45:00+01:00', sequence: 0 },
    },
  ],
  totals: { ...NO_TOTALS, subtotal: '110.00', totalPaid: '110.00' },
})

type SamplePass = CustomerPassesOutput['passes'][number]
const ALL_ACCESS_PASS: SamplePass = { passId: 'pass-1', name: '5 Session - All-Access', level: 'all_access', boughtOn: '2026-10-12', expiresOn: '2027-01-12', sessions: 5, sessionsLeft: 3, usedUpOn: null, state: 'active' }
const USED_PASS: SamplePass = { passId: 'pass-2', name: '5 Session - Core', level: 'core', boughtOn: '2026-07-01', expiresOn: '2026-10-01', sessions: 5, sessionsLeft: 0, usedUpOn: '2026-09-30', state: 'used' }

/** Figma's Passes (1089:15849): one with sessions left, one used up. */
export const SAMPLE_PASSES: CustomerPassesOutput = { passes: [ALL_ACCESS_PASS, USED_PASS] }

/**
 * Not drawn: two with sessions left and one expired with sessions left, in the Worker's order (account-money.ts
 * PASSES_SQL): those still to use, soonest to expire first; then the rest, the latest bought first.
 */
export const MORE_PASSES: CustomerPassesOutput = {
  passes: [
    ALL_ACCESS_PASS,
    { passId: 'pass-3', name: '10 Session - Core', level: 'core', boughtOn: '2026-11-20', expiresOn: '2027-05-20', sessions: 10, sessionsLeft: 10, usedUpOn: null, state: 'active' },
    USED_PASS,
    { passId: 'pass-4', name: '5 Session - Core', level: 'core', boughtOn: '2026-03-02', expiresOn: '2026-06-02', sessions: 5, sessionsLeft: 2, usedUpOn: null, state: 'expired' },
  ],
}

/** Figma's Store credit (1062:7815): a balance of £30 and four movements. */
export const SAMPLE_STORE_CREDIT: CustomerStoreCreditOutput = {
  balance: '30.00',
  movements: [
    { on: '2026-11-10', amount: '-12.00', kind: 'used', orderNumber: 'PAD-10482', booking: null, giftCardLast4: null },
    { on: '2026-10-09', amount: '15.00', kind: 'booking_cancelled', orderNumber: null, booking: { kind: 'session', name: 'Contrast Therapy', on: '2026-10-09' }, giftCardLast4: null },
    { on: '2026-10-02', amount: '15.00', kind: 'refund', orderNumber: 'PAD-10210', booking: null, giftCardLast4: null },
    { on: '2026-09-12', amount: '12.00', kind: 'added', orderNumber: null, booking: null, giftCardLast4: null },
  ],
}

/** Not drawn: every other reason a balance moves, newest first. */
export const EVERY_REASON: CustomerStoreCreditOutput = {
  balance: '82.50',
  movements: [
    { on: '2026-11-21', amount: '-15.00', kind: 'used', orderNumber: null, booking: { kind: 'session', name: 'Contrast Therapy', on: '2026-11-21' }, giftCardLast4: null },
    { on: '2026-11-20', amount: '25.00', kind: 'event_booking_cancelled', orderNumber: null, booking: { kind: 'event', name: 'Aufguss Session with Henry', on: '2026-12-27' }, giftCardLast4: null },
    { on: '2026-11-19', amount: '15.00', kind: 'refund', orderNumber: null, booking: { kind: 'session', name: 'Contrast Therapy', on: '2026-11-26' }, giftCardLast4: null },
    { on: '2026-11-18', amount: '-5.00', kind: 'taken_off', orderNumber: null, booking: null, giftCardLast4: null },
    { on: '2026-11-17', amount: '12.50', kind: 'returned', orderNumber: 'PAD-10051', booking: null, giftCardLast4: null },
    { on: '2026-11-16', amount: '20.00', kind: 'gift_card_moved', orderNumber: null, booking: null, giftCardLast4: '7QRS' },
    ...SAMPLE_STORE_CREDIT.movements,
  ],
}

export const NO_STORE_CREDIT: CustomerStoreCreditOutput = { balance: '0.00', movements: [] }
