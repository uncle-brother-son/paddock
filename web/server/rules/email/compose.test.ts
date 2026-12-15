import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import type { OrderView } from '@/contracts'
import { CONFIRMATION_COPY } from '@/lib/confirmation/words'
import { OrderConfirmationEmail } from '@/lib/email/order-confirmation'
import { CARD_WORDS, orderConfirmationProps, plainTextOf } from './compose'

// W92e2 (W92b report 16.8; the lead's queue): the order confirmation email's card for a private hire. Priced as a whole
// (WQ199), its price is a row of its own, first ("Private hire £105"), as the confirmation page, the account's order page
// and the receipt show it (lib/confirmation/order.ts); its places carry no figure. A public booking has no such row.

const LINKS = { site: 'https://www.example.test', viewOrderUrl: 'https://www.example.test/order', receiptUrl: 'https://www.example.test/receipt', helpUrl: null }

const HIRE: OrderView['bookings'][number] = {
  bookingId: 'booking-hire',
  name: 'Private Sauna Hire',
  sanityServiceTypeId: null,
  startsAt: '2026-12-12T18:00:00+00:00',
  endsAt: '2026-12-12T20:00:00+00:00',
  minutes: 120,
  type: 'private',
  band: null,
  people: 2,
  status: 'confirmed',
  upcoming: true,
  seats: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: null, paidBy: 'paid', waiverSigned: true },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: null, paidBy: 'paid', waiverSigned: false },
  ],
  paidTowards: null,
  hirePrice: '105.00',
  addons: [{ name: 'One Towel Hire', sanityAddonId: null, quantity: 2, price: '6.00', credit: false, prepared: true, removed: false }],
  calendar: { uid: 'booking-booking-hire@example.test', title: 'Private Sauna Hire', startsAt: '2026-12-12T18:00:00+00:00', endsAt: '2026-12-12T20:00:00+00:00', sequence: 0 },
}

const PUBLIC: OrderView['bookings'][number] = {
  ...HIRE,
  bookingId: 'booking-public',
  name: 'Contrast Therapy',
  type: 'public',
  band: 'Off-Peak',
  minutes: 60,
  seats: HIRE.seats.map((seat) => ({ ...seat, price: '15.00' })),
  hirePrice: null,
  addons: [],
}

const ORDER: OrderView = {
  placedAt: '2026-12-01T10:15:00Z',
  payment: 'paid',
  channel: 'online',
  paidBy: 'card',
  customer: { firstName: 'Bob', email: 'bob@gmail.com' },
  memberships: [],
  membershipCharges: [],
  passes: [],
  bookings: [HIRE],
  events: [],
  products: [],
  standaloneAddOns: [],
  giftCards: [],
  delivery: null,
  // W94b: the receipt's figure (£111.00 / 6 = £18.50); the email doesn't show it.
  totals: { subtotal: '111.00', discount: '0.00', promoCode: null, postage: null, sessionCredits: 0, addOnCredits: 0, storeCredit: '0.00', giftCards: [], totalPaid: '111.00', vatIncluded: '18.50' },
  card: { brand: 'visa', last4: '1234', wallet: null },
}

const cardsOf = (order: OrderView) => orderConfirmationProps(order, { orderNumber: 'PAD-10021' }, LINKS).cards

describe("W92e2 (W92b report 16.8): the confirmation email's private hire", () => {
  it('"Private hire £105" is the card\'s first row; the places below it carry no figure; the add-on keeps its own', () => {
    const [card] = cardsOf(ORDER)
    expect(card?.rows).toEqual([
      { name: CARD_WORDS.privateHire, value: '£105' },
      { name: 'Your place', note: '(Waiver accepted)' },
      { name: 'Jim Test', note: '(Waiver sent to jim@gmail.com)' },
      { name: 'One Towel Hire × 2', note: '(Ready on arrival)', value: '£6' },
    ])
    expect(CARD_WORDS.privateHire).toBe('Private hire')
  })

  it('a public booking has no such row: its places carry their own figures', () => {
    const [card] = cardsOf({ ...ORDER, bookings: [PUBLIC] })
    expect(card?.rows.map((row) => row.name)).toEqual(['Your place', 'Jim Test'])
    expect(card?.rows.map((row) => row.value)).toEqual(['£15', '£15'])
  })

  it('W92lmn: an order that only paid towards a booking (a guest added, a dearer move) says so, in the confirmation page’s words', () => {
    const [card] = cardsOf({ ...ORDER, bookings: [{ ...PUBLIC, seats: [], paidTowards: '20.00' }] })
    expect(card?.rows).toEqual([{ name: 'Paid towards this booking', value: '£20' }])
    expect(CARD_WORDS.paidTowards).toBe(CONFIRMATION_COPY.paidTowards)
  })

  it('the email itself says it: the row is in its HTML and on a line of its own in its plain text', async () => {
    const props = orderConfirmationProps(ORDER, { orderNumber: 'PAD-10021' }, LINKS)
    const html = await render(createElement(OrderConfirmationEmail, props))
    expect(html).toContain('Private hire')
    const lines = plainTextOf(html)
      .split('\n')
      .map((line) => line.replaceAll(' ', ' ').trim())
    expect(lines).toContain('Private hire £105')
  })
})

// W92z2 (the W92z audit's N-closed-order-link): the order read gives no email for a customer whose account is closed
// (contracts/order-view.ts), and a digital gift card bought for themselves named that address on its "Sent to" line.
// With no address to name, the line is left out; a card for someone else still names where it went.
describe('W92z2 (N-closed-order-link): a digital gift card’s "Sent to" line on an order whose customer has no address', () => {
  const CARD: OrderView['giftCards'][number] = { amount: '25.00', format: 'digital', sentBy: 'email', fulfilled: false, recipientName: null, recipientEmail: null, withMessage: false, refunded: false, giftCardId: 'gift-1', resend: true }
  const GIFT: OrderView = { ...ORDER, bookings: [], giftCards: [CARD] }
  const CLOSED: OrderView = { ...GIFT, customer: { firstName: 'Bob', email: null } }
  const sentTo = (order: OrderView) => orderConfirmationProps(order, { orderNumber: 'PAD-10021' }, LINKS).cards.find((card) => card.title === 'Gift Card')?.lines

  it('bought for themselves: their own address; with none on the order (the account closed), no line at all', async () => {
    expect(sentTo(GIFT)).toEqual([{ text: 'Sent to bob@gmail.com' }])
    expect(sentTo(CLOSED)).toEqual([])
    const html = await render(createElement(OrderConfirmationEmail, orderConfirmationProps(CLOSED, { orderNumber: 'PAD-10021' }, LINKS)))
    expect(plainTextOf(html)).not.toMatch(/Sent to|null|undefined/)
  })

  it('bought for someone else: their name and address, with the message said, whether or not the buyer still has an address', () => {
    const forJo = { ...CARD, recipientName: 'Jo Test', recipientEmail: 'jo@example.com', withMessage: true }
    expect(sentTo({ ...GIFT, giftCards: [forJo] })).toEqual([{ text: 'Sent to Jo Test at jo@example.com with your message' }])
    expect(sentTo({ ...CLOSED, giftCards: [forJo] })).toEqual([{ text: 'Sent to Jo Test at jo@example.com with your message' }])
  })
})
