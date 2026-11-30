import type { BagBookingAnswer, BagEventAnswer, BagGiftCardAnswer, BagProductAnswer, BagQuoteOutput } from '@/contracts/bag'
import type { BagItem, BagPicture, BagShow } from '@/lib/shop/bag'

// W87: the bag as Figma draws it (05 Modules > Bag, "BagDrawer": 1175:15830 member, 1175:16044 non member, 1175:15591
// with membership, 1175:16237 items need attention, 1175:16312 empty), as the bag holds it and as the Worker's bag
// quote would answer it, with pictures drawn on the spot so a story fetches nothing. Figma's figures are its own
// examples; here they are the answer's, so the drawer shows them as it would show the Worker's.

/** A drawn stand-in for a photograph, 4 by 5. */
const drawn = (colour: string, alt: string): BagPicture => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><rect width="400" height="500" fill="#d6d2c2"/><rect x="110" y="140" width="180" height="200" rx="16" fill="${colour}"/></svg>`
  const src = `data:image/svg+xml,${encodeURIComponent(svg)}`
  return { src, srcSet: `${src} 400w`, alt }
}

/** W88 (WQ125): where each line links, as the page that added it would say (Sanity's Memberships & Passes page). */
export const MEMBERSHIPS_PAGE = '/memberships-and-passes'

const SESSION_ID = '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11'
const SESSION_AT = '2026-11-12T08:00:00+00:00'
const EVENT_AT = '2026-12-27T16:00:00+00:00'

const SESSION_SHOW: BagShow = {
  name: 'Contrast Therapy',
  detail: null,
  picture: null,
  startsAt: SESSION_AT,
  session: { view: 'public', session: { id: SESSION_ID, startsAt: SESSION_AT, minutes: 60, service: 'Contrast Therapy', band: 'Off-Peak' }, group: null },
}
const EVENT_SHOW: BagShow = { name: 'Aufguss Session with Henry', detail: null, picture: drawn('#3f6f73', 'Two people in the cold plunge tubs'), startsAt: EVENT_AT, href: '/events/aufguss-session-with-henry' }
const TEE_SHOW: BagShow = { name: 'The Paddock T-Shirt', detail: 'Brown - Medium', picture: drawn('#5b3424', 'The Paddock T-Shirt in brown'), href: '/shop/the-paddock-t-shirt-brown' }

export const sessionLine = (people: number, addOns: { addOn: string; quantity: number }[]): BagItem => ({
  lineId: 'line-session',
  show: SESSION_SHOW,
  kind: 'booking',
  session: SESSION_ID,
  people,
  addOns,
})
export const eventLine = (places: number): BagItem => ({ lineId: 'line-event', show: EVENT_SHOW, kind: 'event', event: 'event-aufguss', places })
export const teeLine = (quantity: number): BagItem => ({ lineId: 'line-tee', show: TEE_SHOW, kind: 'product', product: 'product-tee-brown', size: 'Medium', quantity })
export const giftLine = (format: 'digital' | 'physical'): BagItem => ({
  lineId: 'line-gift',
  show: { name: 'Gift Card', detail: format === 'digital' ? 'Digital' : 'Physical', picture: null, href: format === 'digital' ? '/shop/gift-card' : '/shop/gift-card?format=physical' },
  kind: 'gift_card',
  giftCard: 'gift-card',
  format,
  amount: '60.00',
  recipient: format === 'digital' ? { name: 'Sam', email: 'sam@gmail.com', message: 'Happy birthday, Sam. Enjoy the sauna!' } : null,
})
export const membershipLine: BagItem = { lineId: 'line-membership', show: { name: 'Core - 4 Session Membership', detail: '4 sessions a month', picture: null, href: MEMBERSHIPS_PAGE }, kind: 'membership', membershipPlan: 'plan-core-4', billing: 'monthly' }
export const passLine: BagItem = { lineId: 'line-pass', show: { name: '5 Session Passes', detail: null, note: 'Valid for 3 months', picture: null, href: MEMBERSHIPS_PAGE }, kind: 'session_pass', sessionPass: 'pass-5-core' }

const TOWEL = [{ addOn: 'towel-one', quantity: 1 }]
const TOWEL_CHARGED = [{ addOn: 'towel-one', name: 'One Towel Hire', quantity: 1, charged: '3.00' }]

const seat = (who: 'you' | 'guest', price: string, credit = false): BagBookingAnswer['seats'][number] => ({
  who,
  payBy: credit ? 'membership_credit' : 'paid',
  price: credit ? '0.00' : price,
  creditFrom: credit ? { kind: 'membership', boughtHere: false } : null,
})

const bookingAnswer = (over: Partial<BagBookingAnswer>): BagBookingAnswer => ({
  lineId: 'line-session',
  session: SESSION_ID,
  startsAt: SESSION_AT,
  minutes: 60,
  bookingType: 'public',
  band: 'Off-Peak',
  people: 1,
  seats: [seat('you', '15.00')],
  addOns: TOWEL_CHARGED,
  price: '15.00',
  guestsPrice: null,
  discount: '0.00',
  // W90a2 (WQ148): the line's figure as the Worker gives it: the paid place and the towel.
  figure: { credits: 0, money: '18.00' },
  leftOut: false,
  problem: null,
  ...over,
})

const eventAnswer = (member: boolean, places: number): BagEventAnswer => ({
  lineId: 'line-event',
  event: 'event-aufguss',
  startsAt: EVENT_AT,
  places: Array.from({ length: places }, (_, index) =>
    index === 0 && member ? { who: 'you' as const, priceLevel: 'herd' as const, price: '20.00', publicPrice: '25.00' } : { who: index === 0 ? ('you' as const) : ('guest' as const), priceLevel: 'public' as const, price: '25.00', publicPrice: '25.00' },
  ),
  price: member ? '45.00' : '25.00',
  // The guests' places together, as the Worker gives them (WQ122): each at the public £25.
  guestsPrice: places > 1 ? `${25 * (places - 1)}.00` : null,
  discount: '0.00',
  figure: { credits: 0, money: member ? '45.00' : '25.00' },
  placesLeft: 6,
  leftOut: false,
  problem: null,
})

const teeAnswer = (quantity: number, lineTotal: string, problem: BagProductAnswer['problem'] = null): BagProductAnswer => ({
  lineId: 'line-tee',
  product: 'product-tee-brown',
  size: 'Medium',
  quantity,
  unitPrice: '45.00',
  lineTotal,
  discount: '0.00',
  available: true,
  leftOut: false,
  problem,
})

const giftAnswer = (format: 'digital' | 'physical'): BagGiftCardAnswer => ({ lineId: 'line-gift', giftCard: 'gift-card', format, amount: '60.00', leftOut: false, problem: null })

const totals = (credits: number, subtotal: string, postage: string, total: string): BagQuoteOutput['totals'] => ({
  creditsUsed: { sessions: credits },
  subtotal,
  postage: { method: 'standard', amount: postage, freeOver: '100.00' },
  promoDiscount: '0.00',
  total,
})

/** "Bag — Old member, full bag" (1175:15830): seven in the bag; a credit for the session, the member's price for the event, postage free. */
export const MEMBER_BAG: BagItem[] = [sessionLine(2, TOWEL), eventLine(2), teeLine(2), giftLine('physical')]
export const MEMBER_QUOTE: BagQuoteOutput = {
  bookings: [bookingAnswer({ people: 2, seats: [seat('you', '15.00', true), seat('guest', '15.00')], price: '15.00', guestsPrice: '15.00', figure: { credits: 1, money: '18.00' } })],
  events: [eventAnswer(true, 2)],
  products: [teeAnswer(2, '90.00')],
  giftCards: [giftAnswer('physical')],
  membership: null,
  sessionPass: null,
  totals: totals(1, '213.00', '0.00', '213.00'),
  problems: [],
}

/** "Bag — Non member" (1175:16044): a visitor's prices, one of each, Standard UK Delivery £5. */
export const NON_MEMBER_BAG: BagItem[] = [sessionLine(1, TOWEL), eventLine(1), teeLine(1), giftLine('digital')]
export const NON_MEMBER_QUOTE: BagQuoteOutput = {
  bookings: [bookingAnswer({})],
  events: [eventAnswer(false, 1)],
  products: [teeAnswer(1, '45.00')],
  giftCards: [giftAnswer('digital')],
  membership: null,
  sessionPass: null,
  totals: totals(0, '148.00', '5.00', '153.00'),
  problems: [],
}

/** "Bag - With Membership" (1175:15591): the membership first, its credit used on the session in the same order. */
export const WITH_MEMBERSHIP_BAG: BagItem[] = [sessionLine(2, TOWEL), eventLine(2), teeLine(1), giftLine('digital'), membershipLine]
export const WITH_MEMBERSHIP_QUOTE: BagQuoteOutput = {
  ...MEMBER_QUOTE,
  bookings: [bookingAnswer({ people: 2, seats: [{ ...seat('you', '15.00', true), creditFrom: { kind: 'membership', boughtHere: true } }, seat('guest', '15.00')], price: '15.00', guestsPrice: '15.00', figure: { credits: 1, money: '18.00' } })],
  products: [teeAnswer(1, '45.00')],
  giftCards: [giftAnswer('digital')],
  membership: { membershipPlan: 'plan-core-4', billing: 'monthly', price: '45.00', discount: '0.00', renewsOn: '2026-12-12', creditsUsable: true, leftOut: false, problem: null },
  totals: totals(1, '213.00', '5.00', '218.00'),
}

/** A session pass in the bag (BagItem Type=Membership, State=pass, 960:19692). */
export const PASS_BAG: BagItem[] = [passLine]
export const PASS_QUOTE: BagQuoteOutput = {
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: { sessionPass: 'pass-5-core', price: '80.00', discount: '0.00', sessions: 5, expiresOn: '2027-03-12', leftOut: false, problem: null },
  totals: { creditsUsed: { sessions: 0 }, subtotal: '80.00', postage: null, promoDiscount: '0.00', total: '80.00' },
  problems: [],
}

/** "Bag — Items need attention" (1175:16237): the session is now full, and only one T-shirt is left. */
export const ATTENTION_BAG: BagItem[] = [sessionLine(1, []), teeLine(1)]
export const ATTENTION_QUOTE: BagQuoteOutput = {
  bookings: [bookingAnswer({ addOns: [], price: '0.00', figure: { credits: 0, money: '0.00' }, leftOut: true, problem: { reason: 'session_full', message: 'This session is now full.' } })],
  events: [],
  products: [teeAnswer(1, '45.00', { reason: 'quantity_reduced', message: 'Only 1 left. Quantity reduced to 1.' })],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: totals(0, '45.00', '5.00', '50.00'),
  problems: [],
}

/** The T-shirt asked for twice with one left: the Worker prices one and says so. */
export const TWO_TEES: BagItem[] = [teeLine(2)]
export const ONE_TEE_LEFT_QUOTE: BagQuoteOutput = { ...ATTENTION_QUOTE, bookings: [] }
export const ONE_TEE_QUOTE: BagQuoteOutput = { ...ONE_TEE_LEFT_QUOTE, products: [teeAnswer(1, '45.00')] }
