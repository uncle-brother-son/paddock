import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { bagQuoteInputSchema, type BagBookingAnswer, type BagQuoteOutput } from '@/contracts/bag'

import { addToBag, BAG_LIMITS, BAG_STORAGE_KEY, bagCount, bagStore, bookingDaysInBag, chooseOffer, isBagItem, offerChosenIn, productDetail, quoteInput, removeFromBag, removePaid, replaceBooking, SAFE_STORAGE, setCount, type BagItem, type BagShow } from './bag'
import { askBagQuote, bagLines, bagTotals, bookingRows, canCheckOut, CUSTOMER_BAG_QUOTE, eventRows, lineFigure, PUBLIC_BAG_QUOTE, reducedProducts } from './bag-quote'

// Brief W87: the bag. Kept in the browser with a line id each; what adding does; what the Worker's bag quote is asked
// and how its answer is written out, with no sum made on the site.

const SHOW: BagShow = { name: 'Thing', detail: null, picture: null }
const SESSION_SHOW: BagShow = {
  name: 'Contrast Therapy',
  detail: null,
  picture: null,
  startsAt: '2026-11-12T08:00:00+00:00',
  session: { view: 'public', session: { id: 's1', startsAt: '2026-11-12T08:00:00+00:00', minutes: 60, service: 'Contrast Therapy', band: 'Off-Peak' }, group: null },
}
const items = () => bagStore.getState().items

beforeEach(() => bagStore.setState({ items: [], added: null }))

describe('adding (item 1)', () => {
  it('the same product and size adds to its quantity; another size is a line of its own', () => {
    expect(addToBag({ product: 'tee', size: 'M' }, SHOW)).toBe(true)
    expect(addToBag({ product: 'tee', size: 'M' }, SHOW)).toBe(true)
    expect(addToBag({ product: 'tee', size: 'L' }, SHOW)).toBe(true)
    expect(items().map((item) => (item.kind === 'product' ? [item.size, item.quantity] : null))).toEqual([
      ['M', 2],
      ['L', 1],
    ])
  })

  it('the same event adds places to its one line (L2); a session is always a line of its own', () => {
    addToBag({ event: 'aufguss', quantity: 2 }, SHOW)
    addToBag({ event: 'aufguss', quantity: 1 }, SHOW)
    addToBag({ session: 's1', people: 2, addOns: [] }, SESSION_SHOW)
    addToBag({ session: 's1', people: 2, addOns: [] }, SESSION_SHOW)
    expect(items().map((item) => item.kind)).toEqual(['event', 'booking', 'booking'])
    expect(items()[0]).toMatchObject({ kind: 'event', places: 3 })
  })

  it('a membership or a pass takes the place of any membership or pass already there (one per order)', () => {
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, SHOW)
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ sessionPass: 'five-core' }, SHOW)
    expect(items().map((item) => item.kind)).toEqual(['product', 'session_pass'])
    addToBag({ membershipPlan: 'yearling-all', billing: 'yearly' }, SHOW)
    expect(items().map((item) => item.kind)).toEqual(['product', 'membership'])
  })

  it('W90d3 (WQ181): one chosen in the checkout’s offer is marked as chosen there; one added from its own page never is', () => {
    const marked = () => items().map((item) => [item.kind, 'fromOffer' in item ? item.fromOffer : undefined])
    // From their own pages: no mark, and the checkout is told nothing of an offer.
    addToBag({ sessionPass: 'five-core' }, SHOW)
    expect(marked()).toEqual([['session_pass', undefined]])
    expect(offerChosenIn(items())).toBe(false)
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, SHOW)
    expect([marked(), offerChosenIn(items())]).toEqual([[['membership', undefined]], false])
    // Chosen in the offer: it takes the place of the one there, marked; so does a change of its billing there.
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    chooseOffer({ sessionPass: 'ten-all' }, SHOW)
    expect([marked(), offerChosenIn(items())]).toEqual([[['product', undefined], ['session_pass', true]], true])
    chooseOffer({ membershipPlan: 'foal-core', billing: 'yearly' }, SHOW)
    expect([marked(), offerChosenIn(items())]).toEqual([[['product', undefined], ['membership', true]], true])
    // Added again from its own page: it takes that one's place, and the mark is gone with it.
    addToBag({ membershipPlan: 'foal-core', billing: 'yearly' }, SHOW)
    expect([marked(), offerChosenIn(items())]).toEqual([[['product', undefined], ['membership', undefined]], false])
    // "No Selection" takes the one there out, wherever it came from.
    chooseOffer(null, null)
    expect([marked(), offerChosenIn(items())]).toEqual([[['product', undefined]], false])
    // The mark is kept with the bag, and is that or nothing; the bag's own quote is never asked with it.
    chooseOffer({ sessionPass: 'ten-all' }, SHOW)
    const kept = items().find((item) => item.kind === 'session_pass')
    expect(isBagItem(kept)).toBe(true)
    expect(isBagItem({ ...kept, fromOffer: false })).toBe(false)
    expect(isBagItem({ ...kept, fromOffer: 'yes' })).toBe(false)
    expect(quoteInput(items())).not.toHaveProperty('offerChosen')
    expect(quoteInput(items()).sessionPass).toEqual({ sessionPass: 'ten-all' })
  })

  it('W88 (WQ124): each add notes the line it went to, for the bag to open on: a new line, or the one that grew; a refused add notes nothing', () => {
    const added = () => bagStore.getState().added
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    const tee = items()[0]!.lineId
    expect(added()).toEqual({ lineId: tee, turn: 1 })
    addToBag({ event: 'aufguss', quantity: 2 }, SHOW)
    const event = items()[1]!.lineId
    expect(added()).toEqual({ lineId: event, turn: 2 })
    // The same size again: the same line, and a new turn, so the bag opens again.
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    expect(added()).toEqual({ lineId: tee, turn: 3 })
    addToBag({ event: 'aufguss', quantity: 1 }, SHOW)
    expect(added()).toEqual({ lineId: event, turn: 4 })
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, SHOW)
    expect(added()?.lineId).toBe(items().at(-1)!.lineId)
    // Past the caps: nothing changes, so the bag isn't opened for it.
    const before = added()
    expect(addToBag({ event: 'aufguss', quantity: BAG_LIMITS.places }, SHOW)).toBe(false)
    expect(added()).toBe(before)
    // Never kept in storage: only the lines are.
    expect(JSON.parse(SAFE_STORAGE.getItem('paddock-bag') as string).state).toEqual({ items: items() })
  })

  it('W88 (WQ125): a line keeps the address of the page it came from, and only a page of this site', () => {
    const line = { lineId: 'l1', kind: 'product', product: 'tee', size: 'M', quantity: 1 }
    expect(isBagItem({ ...line, show: { ...SHOW, href: '/shop/the-paddock-t-shirt-brown' } })).toBe(true)
    expect(isBagItem({ ...line, show: SHOW })).toBe(true)
    expect(isBagItem({ ...line, show: { ...SHOW, href: 'https://elsewhere.example/' } })).toBe(false)
    expect(isBagItem({ ...line, show: { ...SHOW, href: 'javascript:alert(1)' } })).toBe(false)
    expect(isBagItem({ ...line, show: { ...SHOW, href: '//elsewhere.example/' } })).toBe(false)
  })

  it('every line has its own id, unique and no longer than the quote takes (64)', () => {
    for (let index = 0; index < 5; index += 1) addToBag({ giftCard: 'gift', format: 'physical', amount: '25.00', recipient: null }, SHOW)
    const ids = items().map((item) => item.lineId)
    expect(new Set(ids).size).toBe(5)
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(64)
  })

  it('never past what the quote takes: says so, and changes nothing', () => {
    for (let index = 0; index < BAG_LIMITS.lines.gift_card; index += 1) expect(addToBag({ giftCard: 'gift', format: 'physical', amount: '25.00', recipient: null }, SHOW)).toBe(true)
    expect(addToBag({ giftCard: 'gift', format: 'physical', amount: '25.00', recipient: null }, SHOW)).toBe(false)
    addToBag({ event: 'aufguss', quantity: 50 }, SHOW)
    expect(addToBag({ event: 'aufguss', quantity: 1 }, SHOW)).toBe(false)
    expect(items()).toHaveLength(BAG_LIMITS.lines.gift_card + 1)
  })

  it('the count is people, places and quantity, 1 for anything else (Figma "BAG (7)")', () => {
    addToBag({ session: 's1', people: 2, addOns: [{ addOn: 'towel', quantity: 1 }] }, SESSION_SHOW)
    addToBag({ event: 'aufguss', quantity: 2 }, SHOW)
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ giftCard: 'gift', format: 'physical', amount: '60.00', recipient: null }, SHOW)
    expect(bagCount(items())).toBe(7)
  })

  it('a line changes in its place: its count within its limits, a booking saved back, a line removed', () => {
    addToBag({ session: 's1', people: 1, addOns: [] }, SESSION_SHOW)
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    const [booking, tee] = items() as [BagItem, BagItem]
    setCount(tee.lineId, 3)
    setCount(tee.lineId, 0)
    setCount(booking.lineId, BAG_LIMITS.people + 1)
    expect(replaceBooking(booking.lineId, { session: 's2', people: 2, addOns: [{ addOn: 'towel', quantity: 1 }] }, SESSION_SHOW)).toBe(true)
    expect(replaceBooking('nothing', { session: 's2', people: 2, addOns: [] }, SESSION_SHOW)).toBe(false)
    expect(items()).toMatchObject([{ lineId: booking.lineId, kind: 'booking', session: 's2', people: 2 }, { kind: 'product', quantity: 3 }])
    removeFromBag(booking.lineId)
    expect(items().map((item) => item.kind)).toEqual(['product'])
  })

  it('a product line reads "Brown - Medium"', () => {
    expect(productDetail('Brown', 'Medium')).toBe('Brown - Medium')
    expect(productDetail(null, 'M')).toBe('M')
    expect(productDetail('Brown', null)).toBe('Brown')
    expect(productDetail(undefined, null)).toBeNull()
  })

  it('the days with a session in the bag, but the line being changed (WQ116)', () => {
    addToBag({ session: 's1', people: 1, addOns: [] }, SESSION_SHOW)
    addToBag({ session: 's2', people: 1, addOns: [] }, { ...SESSION_SHOW, startsAt: '2026-11-13T23:30:00+00:00' })
    const day = (moment: string) => moment.slice(0, 10)
    expect([...bookingDaysInBag(items(), day)]).toEqual(['2026-11-12', '2026-11-13'])
    expect([...bookingDaysInBag(items(), day, items()[0]?.lineId ?? null)]).toEqual(['2026-11-13'])
  })
})

describe('kept in the browser (item 1)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('storage that throws keeps the bag in memory, and adding still works', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('SecurityError')
        },
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {
          throw new Error('SecurityError')
        },
      },
    })
    SAFE_STORAGE.setItem('w87-test', 'kept')
    expect(SAFE_STORAGE.getItem('w87-test')).toBe('kept')
    SAFE_STORAGE.removeItem('w87-test')
    expect(SAFE_STORAGE.getItem('w87-test')).toBeNull()
    expect(addToBag({ product: 'tee', size: 'M' }, SHOW)).toBe(true)
  })

  it('a kept line of another shape is dropped, not asked for', () => {
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    const [kept] = items()
    expect(isBagItem(kept)).toBe(true)
    expect(isBagItem({ ...kept, quantity: 0 })).toBe(false)
    expect(isBagItem({ ...kept, kind: 'voucher' })).toBe(false)
    expect(isBagItem({ ...kept, lineId: 'x'.repeat(65) })).toBe(false)
    expect(isBagItem({ product: 'tee', size: 'M' })).toBe(false)
  })
})

describe('W90b2 item 15: a paid order takes its own lines out of the bag, and no others', () => {
  /** What this browser's storage holds for the bag. */
  const kept = (): { state: { items: BagItem[] }; version: number } => JSON.parse(String(SAFE_STORAGE.getItem(BAG_STORAGE_KEY))) as { state: { items: BagItem[] }; version: number }

  it('takes out the lines named and leaves the rest: a line the checkout left out stays in the bag', async () => {
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ product: 'tee', size: 'L' }, SHOW)
    addToBag({ event: 'full-moon', quantity: 2 }, SHOW)
    const [medium, large, event] = items() as [BagItem, BagItem, BagItem]
    await removePaid([medium.lineId, event.lineId])
    expect(items()).toEqual([large])
    expect(bagCount(items())).toBe(1)
    expect(bagStore.getState().added).toBeNull()
    // A line the bag no longer holds changes nothing; no lines at all changes nothing.
    await removePaid(['a-line-long-gone'])
    await removePaid([])
    expect(items()).toEqual([large])
    await removePaid([large.lineId])
    expect(items()).toEqual([])
    expect(kept().state.items).toEqual([])
  })

  it('reads the bag from this browser again first: a line another tab added since this page read it is kept', async () => {
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    const [paidFor] = items() as [BagItem]
    // Another tab adds a line: this browser's storage holds it; this page's own bag has not read it.
    const added: BagItem = { ...paidFor, lineId: 'line-from-another-tab' }
    const stored = kept()
    SAFE_STORAGE.setItem(BAG_STORAGE_KEY, JSON.stringify({ ...stored, state: { items: [...stored.state.items, added] } }))
    expect(items()).toEqual([paidFor])
    await removePaid([paidFor.lineId])
    expect(items()).toEqual([added])
    expect(kept().state.items).toEqual([added])
  })
})

describe('what the quote is asked (item 5)', () => {
  it('exactly what the bag holds, each line with its id, never a price: the contract takes it as it is', () => {
    addToBag({ session: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', people: 2, addOns: [{ addOn: 'towel', quantity: 1 }] }, SESSION_SHOW)
    addToBag({ event: 'aufguss', quantity: 2 }, SHOW)
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ giftCard: 'gift', format: 'digital', amount: '60.00', recipient: { name: 'Sam', email: 'sam@example.com', message: 'Happy birthday' } }, SHOW)
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, SHOW)
    const input = quoteInput(items())
    expect(bagQuoteInputSchema.safeParse(input).success).toBe(true)
    expect(input.mode).toBe('bag')
    expect(input.events?.[0]).toMatchObject({ event: 'aufguss', places: 2, accountHolderAttending: true })
    expect(input.membership).toEqual({ membershipPlan: 'foal-core', billing: 'monthly' })
    expect(JSON.stringify(input)).not.toMatch(/price|total|customer|Contrast Therapy/i)
    for (const line of [...(input.bookings ?? []), ...(input.events ?? []), ...(input.products ?? []), ...(input.giftCards ?? [])]) expect(items().map((item) => item.lineId)).toContain(line.lineId)
  })

  it('WQ96: the bag assumes Standard UK Delivery: every product line is asked for as posted', () => {
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    addToBag({ product: 'tee', size: 'L' }, SHOW)
    addToBag({ product: 'mug', size: null }, SHOW)
    const input = quoteInput(items())
    expect(input.products?.map((line) => line.fulfillment)).toEqual(['shipping', 'shipping', 'shipping'])
    expect(input.postageMethod ?? null).toBeNull()
    expect(bagQuoteInputSchema.safeParse(input).success).toBe(true)
  })

  it('the public route signed out, the customer route with the token signed in; no answer is null, never an error', async () => {
    const fetched = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, data: EMPTY_ANSWER }) })
    vi.stubGlobal('fetch', fetched)
    const input = quoteInput([])
    expect(await askBagQuote(input, null)).toEqual(EMPTY_ANSWER)
    expect(fetched.mock.calls[0]?.[0]).toBe(PUBLIC_BAG_QUOTE)
    expect(fetched.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', cache: 'no-store' })
    expect(fetched.mock.calls[0]?.[1]?.headers).not.toHaveProperty('authorization')
    await askBagQuote(input, 'token-1')
    expect(fetched.mock.calls[1]?.[0]).toBe(CUSTOMER_BAG_QUOTE)
    expect(fetched.mock.calls[1]?.[1]?.headers).toMatchObject({ authorization: 'Bearer token-1' })
    fetched.mockResolvedValueOnce({ ok: false, json: async () => ({ ok: false, error: { code: 'VALIDATION' } }) })
    expect(await askBagQuote(input, null)).toBeNull()
    fetched.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, data: { bookings: 'no' } }) })
    expect(await askBagQuote(input, null)).toBeNull()
    fetched.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await askBagQuote(input, null)).toBeNull()
    vi.unstubAllGlobals()
  })
})

const EMPTY_ANSWER: BagQuoteOutput = {
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: { creditsUsed: { sessions: 0 }, subtotal: '0.00', postage: null, promoDiscount: '0.00', total: '0.00' },
  problems: [],
}

const booking = (over: Partial<BagBookingAnswer> = {}): BagBookingAnswer => ({
  lineId: 'b1',
  session: 's1',
  startsAt: '2026-11-12T08:00:00+00:00',
  minutes: 60,
  bookingType: 'public',
  band: 'Off-Peak',
  people: 1,
  seats: [{ who: 'you', payBy: 'paid', price: '15.00', creditFrom: null }],
  addOns: [],
  price: '15.00',
  guestsPrice: null,
  discount: '0.00',
  figure: { credits: 0, money: '15.00' },
  leftOut: false,
  problem: null,
  ...over,
})

describe("W90a2 (WQ148): a line's one figure, the Worker's credits and money written out", () => {
  it('"1 credit + £18", "2 credits", "£75" (no .00), "£4.50"; nothing at all is "£0"', () => {
    expect(lineFigure({ credits: 1, money: '18.00' })).toBe('1 credit + £18')
    expect(lineFigure({ credits: 2, money: '0.00' })).toBe('2 credits')
    expect(lineFigure({ credits: 1, money: '0.00' })).toBe('1 credit')
    expect(lineFigure({ credits: 0, money: '75.00' })).toBe('£75')
    expect(lineFigure({ credits: 3, money: '1308.50' })).toBe('3 credits + £1,308.50')
    expect(lineFigure({ credits: 0, money: '0.00' })).toBe('£0')
  })

  it('the bag draws it at the right of a session and an event (the rows stay beneath); none while left out', () => {
    addToBag({ session: 's1', people: 1, addOns: [] }, SESSION_SHOW)
    addToBag({ event: 'aufguss', quantity: 1 }, SHOW)
    const [session, event] = items() as [BagItem, BagItem]
    const quote: BagQuoteOutput = {
      ...EMPTY_ANSWER,
      bookings: [booking({ lineId: session.lineId, figure: { credits: 1, money: '18.00' } })],
      events: [
        { lineId: event.lineId, event: 'aufguss', startsAt: '2026-12-27T16:00:00+00:00', places: [{ who: 'you', priceLevel: 'public', price: '25.00', publicPrice: '25.00' }], price: '25.00', guestsPrice: null, discount: '0.00', figure: { credits: 0, money: '25.00' }, placesLeft: 6, leftOut: false, problem: null },
      ],
    }
    const [sessionLine, eventLine] = bagLines(items(), quote)
    expect([sessionLine?.price, sessionLine?.rows.length, eventLine?.price]).toEqual(['1 credit + £18', 1, '£25'])
    const out = bagLines(items(), { ...quote, bookings: [booking({ lineId: session.lineId, leftOut: true, problem: { reason: 'session_full', message: 'This session is now full.' } })] })
    expect(out[0]?.price).toBeNull()
  })
})

describe('the answer, written out as drawn (items 5 and 6)', () => {
  it('a visitor: "1 Person £15" and each add-on, from the Worker\'s figures, whole pounds without ".00" (WQ123)', () => {
    expect(bookingRows(booking({ addOns: [{ addOn: 'towel', name: 'One Towel Hire', quantity: 1, charged: '3.00' }, { addOn: 'brew', name: 'Cold Brew', quantity: 1, charged: '4.50' }] }))).toEqual([
      { key: 'people', label: '1 Person', value: '£15', before: null },
      { key: 'add-on-towel', label: 'One Towel Hire × 1', value: '£3', before: null },
      { key: 'add-on-brew', label: 'Cold Brew × 1', value: '£4.50', before: null },
    ])
    expect(bookingRows(booking({ people: 2, price: '30.00', guestsPrice: '15.00', seats: [{ who: 'you', payBy: 'paid', price: '15.00', creditFrom: null }, { who: 'guest', payBy: 'paid', price: '15.00', creditFrom: null }] }))[0]).toMatchObject({ label: '2 People', value: '£30' })
  })

  it('a member: "You 1 Credit" and the guests in one row with the Worker\'s total for them (WQ122)', () => {
    const credit = { who: 'you' as const, payBy: 'membership_credit' as const, price: '0.00', creditFrom: { kind: 'membership' as const, boughtHere: false } }
    const guest = { who: 'guest' as const, payBy: 'paid' as const, price: '15.00', creditFrom: null }
    expect(bookingRows(booking({ people: 3, price: '30.00', guestsPrice: '30.00', seats: [credit, guest, guest] }))).toEqual([
      { key: 'you', label: 'You', value: '1 Credit', before: null },
      { key: 'guests', label: '2 Guests', value: '£30', before: null },
    ])
    expect(bookingRows(booking({ people: 2, price: '15.00', guestsPrice: '15.00', seats: [credit, guest] })).map((row) => [row.label, row.value])).toEqual([
      ['You', '1 Credit'],
      ['1 Guest', '£15'],
    ])
  })

  it('WQ122: with the account holder paid apart, the guests are still one row, with the Worker\'s total for them', () => {
    const you = { who: 'you' as const, payBy: 'paid' as const, price: '12.00', creditFrom: null }
    const guest = { who: 'guest' as const, payBy: 'paid' as const, price: '15.00', creditFrom: null }
    expect(bookingRows(booking({ people: 3, price: '42.00', guestsPrice: '30.00', seats: [you, guest, guest] })).map((row) => [row.label, row.value])).toEqual([
      ['You', '£12'],
      ['2 Guests', '£30'],
    ])
  })

  it('an event: "You - Member Price" with the public price struck through, the guests in one row (WQ122); a visitor "N People"', () => {
    const answer = {
      lineId: 'e1',
      event: 'aufguss',
      startsAt: '2026-12-27T16:00:00+00:00',
      places: [
        { who: 'you' as const, priceLevel: 'herd' as const, price: '20.00', publicPrice: '25.00' },
        { who: 'guest' as const, priceLevel: 'public' as const, price: '25.00', publicPrice: '25.00' },
      ],
      price: '45.00',
      guestsPrice: '25.00',
      discount: '0.00',
      figure: { credits: 0, money: '45.00' },
      placesLeft: 6,
      leftOut: false,
      problem: null,
    }
    expect(eventRows(answer)).toEqual([
      { key: 'you', label: 'You - Member Price', value: '£20', before: '£25' },
      { key: 'guests', label: '1 Guest Price', value: '£25', before: null },
    ])
    const guest = { who: 'guest' as const, priceLevel: 'public' as const, price: '25.00', publicPrice: '25.00' }
    const three = { ...answer, places: [...answer.places, guest], price: '70.00', guestsPrice: '50.00' }
    expect(eventRows(three).map((row) => [row.label, row.value])).toEqual([
      ['You - Member Price', '£20'],
      ['2 Guests Price', '£50'],
    ])
    const visitor = { ...answer, places: answer.places.map((place) => ({ ...place, priceLevel: 'public' as const, price: '25.00' })), price: '50.00' }
    expect(eventRows(visitor)).toEqual([{ key: 'people', label: '2 People', value: '£50', before: null }])
  })

  it('flagged lines: the Worker\'s words, "Choose another time" for a session, a product lowered to what is left', () => {
    addToBag({ session: 's1', people: 1, addOns: [] }, SESSION_SHOW)
    addToBag({ product: 'tee', size: 'M' }, { name: 'The Paddock T-Shirt', detail: 'Brown - Medium', picture: null })
    addToBag({ product: 'tee', size: 'M' }, SHOW)
    const [session, tee] = items() as [BagItem, BagItem]
    const quote: BagQuoteOutput = {
      ...EMPTY_ANSWER,
      bookings: [booking({ lineId: session.lineId, leftOut: true, price: '0.00', problem: { reason: 'session_full', message: 'This session is now full.' } })],
      products: [{ lineId: tee.lineId, product: 'tee', size: 'M', quantity: 1, unitPrice: '45.00', lineTotal: '45.00', discount: '0.00', available: true, leftOut: false, problem: { reason: 'quantity_reduced', message: 'Only 1 left. Quantity reduced to 1.' } }],
    }
    const [sessionLine, teeLine] = bagLines(items(), quote)
    expect(sessionLine).toMatchObject({ meta: '08:00 - Thursday 12 November', notes: ['60 min - Public - Off-Peak'], rows: [], leftOut: true, problem: { message: 'This session is now full.', anotherTime: true }, stepper: null, editAddOns: false })
    expect(teeLine).toMatchObject({ price: '£45', reduced: 'Only 1 left. Quantity reduced to 1.', problem: null, stepper: { value: 2, max: 1 } })
    expect(reducedProducts(items(), quote)).toEqual([{ lineId: tee.lineId, quantity: 1 }])
    expect(canCheckOut(items(), quote)).toBe(true)
    expect(canCheckOut(items(), { ...quote, products: [] })).toBe(false)
    expect(canCheckOut([], quote)).toBe(false)
  })

  it('W88 (WQ125): a line links to the page it was added from; a session booking never does', () => {
    addToBag({ product: 'tee', size: 'M' }, { ...SHOW, href: '/shop/the-paddock-t-shirt-brown' })
    addToBag({ session: 's1', people: 1, addOns: [] }, { ...SESSION_SHOW, href: '/somewhere' })
    addToBag({ giftCard: 'gift', format: 'physical', amount: '25.00', recipient: null }, SHOW)
    expect(bagLines(items(), null).map((line) => [line.kind, line.href])).toEqual([
      ['product', '/shop/the-paddock-t-shirt-brown'],
      ['booking', null],
      ['gift_card', null],
    ])
  })

  it('before the Worker has answered a line shows its words, and no figure', () => {
    addToBag({ product: 'tee', size: 'M' }, { name: 'The Paddock T-Shirt', detail: 'Brown - Medium', picture: null })
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, { name: 'Core - Foal', detail: '4 sessions a month', picture: null })
    const lines = bagLines(items(), null)
    expect(lines.map((line) => [line.title, line.meta, line.price, line.rows.length])).toEqual([
      ['The Paddock T-Shirt', 'Brown - Medium', null, 0],
      ['Core - Foal', '4 sessions a month', null, 0],
    ])
  })

  it('a membership: billing and its renewal with the year, and whether its credits can be used on this order', () => {
    addToBag({ membershipPlan: 'foal-core', billing: 'monthly' }, SHOW)
    const quote: BagQuoteOutput = { ...EMPTY_ANSWER, membership: { membershipPlan: 'foal-core', billing: 'monthly', price: '45.00', discount: '0.00', renewsOn: '2026-12-12', creditsUsable: true, leftOut: false, problem: null } }
    expect(bagLines(items(), quote)[0]).toMatchObject({ price: '£45', notes: ['Monthly - Renews 12 December 2026', 'Your credits can be used on this order.'] })
  })

  it('the totals are the Worker\'s: Session Credit only when used, Free postage, the free-over line, Total', () => {
    const totals = bagTotals({ ...EMPTY_ANSWER, totals: { creditsUsed: { sessions: 1 }, subtotal: '213.00', postage: { method: 'standard', amount: '0.00', freeOver: '100.00' }, promoDiscount: '0.00', total: '213.00' } })
    expect(totals.rows.map((row) => [row.label, row.value])).toEqual([
      ['Session Credit', '1'],
      ['Subtotal', '£213'],
      ['Standard UK Delivery', 'Free'],
    ])
    expect(totals.freeOver).toBe('Free to pick up and on Standard UK Delivery over £100')
    expect(totals.total).toMatchObject({ label: 'Total', value: '£213' })
    const none = bagTotals({ ...EMPTY_ANSWER, totals: { ...EMPTY_ANSWER.totals, subtotal: '60.00', total: '60.00' } })
    expect(none.rows.map((row) => row.label)).toEqual(['Subtotal'])
    expect(none.freeOver).toBeNull()
  })
})

describe('no figure is worked out on the site (item 5)', () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8')
  it('the bag\'s files make no sum of money and import no server code', () => {
    for (const file of ['lib/shop/bag.ts', 'lib/shop/bag-quote.ts', 'components/components/cards/BagItem.tsx', 'components/modules/bag/BagDrawer.tsx', 'components/frame/BagPanel.tsx', 'components/components/feedback/AddedToBagToast.tsx']) {
      const text = source(file)
      expect(text, file).not.toMatch(/toFixed|parseFloat|inPence|Number\(/)
      expect(text, file).not.toMatch(/@\/server\//)
    }
  })
})
