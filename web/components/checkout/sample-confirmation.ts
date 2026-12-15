import type { OrderView, OrderViewOutput } from '@/contracts/order-view'
import type { OrderPictures } from '@/lib/confirmation/pictures'

// W90c: the Worker's order read (W89e) as the confirmation's stories answer it. The two orders are Figma's own frames:
// "Guest" (988:6076: a session with a guest and a towel, an event, a T-shirt posted, a digital gift card) and "Member
// with new membership" (988:6527: a membership and a session paid with its credit). Where Figma's figures are
// placeholders that don't add up (the member's totals), these are what the Worker would answer.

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
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: true },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false },
  ],
  paidTowards: null,
  hirePrice: null,
  addons: [{ name: 'One Towel Hire', sanityAddonId: 'addon-towel', quantity: 1, price: '3.00', credit: false, prepared: true, removed: false }],
  calendar: { uid: 'booking-booking-1@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
}

const AUFGUSS: OrderView['events'][number] = {
  eventBookingId: 'event-booking-1',
  name: 'Aufguss Session with Henry',
  sanityEventId: 'event-aufguss',
  startsAt: '2026-12-27T16:00:00+00:00',
  endsAt: '2026-12-27T17:30:00+00:00',
  places: 2,
  status: 'confirmed',
  upcoming: true,
  attendees: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '25.00', priceLevel: 'public', waiverSigned: true, eventWaiverSigned: null, cancelled: false },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: null, cancelled: false },
  ],
  calendar: { uid: 'event-event-booking-1@thepaddockwellnessclub.co.uk', title: 'Aufguss Session with Henry', startsAt: '2026-12-27T16:00:00+00:00', endsAt: '2026-12-27T17:30:00+00:00', sequence: 0 },
}

const TEE: OrderView['products'][number] = { name: 'The Paddock T-Shirt', sanityProductId: 'tee-brown', size: 'Medium', quantity: 1, price: '45.00', fulfilled: false, refunded: false }
const GIFT: OrderView['giftCards'][number] = { amount: '60.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: 'Sam', recipientEmail: 'sam@gmail.com', withMessage: true, refunded: false, giftCardId: 'gift-card-1', resend: true }
const POSTED: OrderView['delivery'] = { method: 'standard', address: { name: 'Bob Test', line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA', country: 'GB' } }
const VISA: OrderView['card'] = { brand: 'visa', last4: '1234', wallet: null }

// W94b (WQ263): each sample's VAT is the Worker's rule worked by hand: a sixth of the subtotal less the discount, plus
// postage, less the gift cards sold, half up to the penny.
const NO_TOTALS: OrderView['totals'] = { subtotal: '0.00', discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [], totalPaid: '0.00', vatIncluded: null }

const ORDER: OrderView = {
  placedAt: '2026-11-01T10:15:00Z',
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
  card: VISA,
}

export const SAMPLE_ORDER_ID = 'order-1'

const confirmed = (order: OrderView): OrderViewOutput => ({ orderId: SAMPLE_ORDER_ID, orderNumber: 'PAD-10482', status: 'confirmed', order })

/** Figma "Guest" (988:6076; phone 1031:9555). */
export const GUEST_ORDER: OrderViewOutput = confirmed({
  ...ORDER,
  bookings: [CONTRAST],
  events: [AUFGUSS],
  products: [TEE],
  giftCards: [GIFT],
  delivery: POSTED,
  // VAT: (£188 + £5 − the £60 gift card) / 6 = £133 / 6 = £22.1666… → £22.17.
  totals: { ...NO_TOTALS, subtotal: '188.00', postage: { method: 'standard', amount: '5.00' }, totalPaid: '193.00', vatIncluded: '22.17' },
})

/** Figma "Member with new membership" (988:6527; phone 1177:19346): the session's own place is paid with the new membership's credit. */
export const MEMBER_ORDER: OrderViewOutput = confirmed({
  ...ORDER,
  memberships: [
    {
      name: 'Core - 4 Session Membership',
      level: 'core',
      sanityPlanId: 'plan-core-4',
      billing: 'monthly',
      price: '45.00',
      status: 'active',
      startDate: '2026-11-12',
      nextPaymentDate: '2026-12-12',
      minimumTermMonths: 2,
      sessionsPerMonth: 4,
      unlimited: false,
      addOnsPerMonth: 0,
      renewalCard: { brand: 'visa', last4: '1234' },
    },
  ],
  bookings: [{ ...CONTRAST, seats: [{ ...CONTRAST.seats[0]!, price: '0.00', paidBy: 'membership_credit' }, CONTRAST.seats[1]!] }],
  // VAT: £63 / 6 = £10.50 (the store credit that paid £12 of it changes nothing; the credit place adds nothing).
  totals: { ...NO_TOTALS, subtotal: '63.00', sessionCredits: 1, storeCredit: '12.00', totalPaid: '51.00', vatIncluded: '10.50' },
})

/** Not drawn: products and a gift card alone (nobody is booked in), collected from the club, part paid by a gift card and a code. */
export const MERCH_ORDER: OrderViewOutput = confirmed({
  ...ORDER,
  products: [TEE, { ...TEE, name: 'The Paddock Cap', sanityProductId: 'cap-moss', size: null, quantity: 2, price: '50.00', fulfilled: true }],
  giftCards: [{ ...GIFT, format: 'physical', sentBy: 'collect', recipientName: null, recipientEmail: null, withMessage: false, giftCardId: 'gift-card-3', resend: false }],
  delivery: { method: 'collect', address: null },
  // VAT: (£155 − £15.50 − the £60 gift card) / 6 = £79.50 / 6 = £13.25.
  totals: { ...NO_TOTALS, subtotal: '155.00', discount: '15.50', promoCode: 'WELCOME10', giftCards: [{ last4: '7K2M', amount: '20.00' }], totalPaid: '119.50', vatIncluded: '13.25' },
})

/** Not drawn: a session pass alone, paid in full by store credit (no card took anything). */
export const PASS_ORDER: OrderViewOutput = confirmed({
  ...ORDER,
  passes: [{ name: 'Core - 5 Session Pass', level: 'core', sanityPassTypeId: 'pass-core-5', price: '70.00', sessions: 5, sessionsLeft: 5, expiryDate: '2027-05-01', expired: false }],
  // VAT: £70 / 6 = £11.6666… → £11.67, though store credit paid it all.
  totals: { ...NO_TOTALS, subtotal: '70.00', storeCredit: '70.00', totalPaid: '0.00', vatIncluded: '11.67' },
  paidBy: null,
  card: null,
})

/** W94b (not drawn): a digital gift card alone. Nothing on it carries VAT (that is due when the card is spent). */
export const GIFT_CARD_ORDER: OrderViewOutput = confirmed({
  ...ORDER,
  giftCards: [GIFT],
  totals: { ...NO_TOTALS, subtotal: '60.00', totalPaid: '60.00', vatIncluded: null },
})

/** The Worker's own words while a payment is still being confirmed, and for one that wasn't completed (website-words.ts). */
export const STILL_CONFIRMING = 'Your payment is still being confirmed. We’ll email you as soon as it’s done. You won’t be charged twice.'
export const NOT_COMPLETED = 'This order wasn’t completed and nothing was charged.'
export const NOT_FOUND = "We couldn't find that order."

export const PENDING_ORDER: OrderViewOutput = { orderId: SAMPLE_ORDER_ID, orderNumber: 'PAD-10482', status: 'pending', message: STILL_CONFIRMING, order: null }
export const NOT_PAID_ORDER: OrderViewOutput = { orderId: SAMPLE_ORDER_ID, orderNumber: 'PAD-10482', status: 'not_paid', message: NOT_COMPLETED, order: null }

/** A flat colour as a card's picture (4 by 5), so a story needs no file. */
const flat = (colour: string, alt: string) => {
  const src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 120"><rect width="96" height="120" fill="${colour}"/></svg>`)}`
  return { src, srcSet: `${src} 96w`, width: 96, height: 120, alt }
}

/** What Sanity gives for the sample orders: the T-shirt's picture and colour, the event's picture; the cap has none. */
export const SAMPLE_PICTURES: OrderPictures = {
  products: { 'tee-brown': { picture: flat('#5b3a2e', 'The Paddock T-Shirt in brown'), colour: 'Brown' }, 'cap-moss': { picture: null, colour: 'Moss' } },
  events: { 'event-aufguss': { picture: flat('#2f6f7a', 'The sauna') } },
}
