import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { bagQuoteInputSchema } from '@/contracts/bag'
import { customerOrderInputSchema, guestOrderInputSchema } from '@/contracts/website-order'
import {
  ALL_SECTIONS_BAG,
  ALL_SECTIONS_QUOTE,
  MAX_PUBLIC_BAG,
  MAX_PUBLIC_QUOTE,
  MEMBER_SESSION_BAG,
  MEMBER_SESSION_QUOTE,
  MERCH_BAG,
  MERCH_QUOTE,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
} from '@/components/checkout/sample-checkout'
import { sessionLine } from '@/components/modules/bag/sample-bag'

import { fieldIdOf, problemAt, problemsOf, shownAt, type OwnChecks } from './check'
import { sentDate, typedDate } from './dates'
import { checkoutInput, NO_FIELDS, NO_PERSON, partyFor, type CheckoutFields } from './form'
import { offerValue } from './offers'
import { orderBody } from './place-order'
import { amountFor, stepperPounds, stepperWords } from './store-credit'
import { summaryItems, summaryTotals } from './summary'
import { usesStandIn } from './turnstile'
import { CHECKOUT_COPY as COPY } from './words'

const WEB = path.resolve(__dirname, '../..')

describe('a date of birth (typed DD/MM/YYYY, sent YYYY-MM-DD: W89b report)', () => {
  it('turns a typed date round, and leaves anything else for the Worker to name', () => {
    expect(sentDate('07/03/1990')).toBe('1990-03-07')
    expect(sentDate(' 7/3/1990 ')).toBe('1990-03-07')
    expect(sentDate('')).toBeNull()
    expect(sentDate('1990-03-07')).toBe('1990-03-07')
    expect(sentDate('31/02/1990')).toBe('1990-02-31')
    expect(sentDate('a very long thing typed')).toBe('a very lon')
    expect(typedDate('1990-03-07')).toBe('07/03/1990')
  })
})

const fields = (over: Partial<CheckoutFields> = {}): CheckoutFields => ({ ...NO_FIELDS, ...over })

describe('the checkout quote asked (contracts/bag.ts, mode checkout)', () => {
  it('is what the bag holds, with who the people are, and passes the contract', () => {
    const input = checkoutInput(ALL_SECTIONS_BAG, fields({ parties: { 'line-session': { ...partyFor(undefined, 2), people: [{ ...NO_PERSON, firstName: 'Bob', lastName: 'Test', dateOfBirth: '01/01/1990' }, { ...NO_PERSON, firstName: 'Jim', lastName: 'Test', email: 'jim@example.com' }] } } }), null)
    expect(bagQuoteInputSchema.safeParse(input).success).toBe(true)
    expect(input.mode).toBe('checkout')
    expect(input.bookings?.[0]).toMatchObject({ accountHolderAttending: true, guests: [{ name: 'Bob Test', dateOfBirth: '1990-01-01' }, { name: 'Jim Test', email: 'jim@example.com' }] })
    // An event's places, one person each, the account holder first.
    expect(input.events?.[0]?.attendees).toHaveLength(2)
    expect(input.credits).toEqual({ membership: true, sessionPass: true, addOns: true })
    expect(input).not.toHaveProperty('storeCredit')
  })

  it('never sends a held date of birth back, and names the account holder as the account does', () => {
    const held = { firstName: 'Bob', lastName: 'Test', email: 'bob@gmail.com', dateOfBirth: '1990-01-01' }
    const input = checkoutInput([sessionLine(1, [])], fields({ parties: { 'line-session': { ...partyFor(undefined, 1), people: [{ ...NO_PERSON, firstName: 'X', dateOfBirth: '02/02/2002' }] } } }), held)
    expect(input.bookings?.[0]?.guests).toEqual([{ name: 'Bob Test' }])
    expect(input.buyer).toEqual({ firstName: 'Bob', lastName: 'Test' })
  })

  it('sends store credit only when ticked, as the amount chosen', () => {
    expect(checkoutInput(MERCH_BAG, fields({ storeCredit: { on: true, amount: '12.00' } }), null).storeCredit).toEqual({ amount: '12.00' })
  })

  it('cuts what is typed to the contract, so a long entry never makes the whole quote refused', () => {
    const input = checkoutInput(MERCH_BAG, fields({ codes: Array.from({ length: 20 }, (_, i) => `CODE${i}`.padEnd(60, 'X')) }), null)
    expect(bagQuoteInputSchema.safeParse(input).success).toBe(true)
  })

  it('W90d3 (WQ181): says a membership or pass was chosen in the offer only when it was; one from its own page says nothing, and the order never carries it', () => {
    // "New (incl Membership)": the membership came from its own page.
    const fromItsPage = checkoutInput(WITH_MEMBERSHIP_BAG, fields(), null)
    expect(fromItsPage).not.toHaveProperty('offerChosen')
    expect(fromItsPage.membership).toEqual({ membershipPlan: 'plan-core-4', billing: 'monthly' })
    // The same line as the checkout's own offer saves it.
    const chosenHere = WITH_MEMBERSHIP_BAG.map((item) => (item.kind === 'membership' ? { ...item, fromOffer: true as const } : item))
    const fromTheOffer = checkoutInput(chosenHere, fields(), null)
    expect(fromTheOffer.offerChosen).toBe(true)
    // The mark is the page's alone: the line the Worker is sent is the same either way, and both pass the contract.
    expect(fromTheOffer.membership).toEqual(fromItsPage.membership)
    expect(bagQuoteInputSchema.safeParse(fromTheOffer).success).toBe(true)
    expect(bagQuoteInputSchema.safeParse({ ...fromTheOffer, offerChosen: 'yes' }).success).toBe(false)
    // With no membership or pass in the bag there is nothing to say.
    expect(checkoutInput(ALL_SECTIONS_BAG, fields(), null)).not.toHaveProperty('offerChosen')
    // It changes only what the checkout shows, so the order's body leaves it out.
    const body = orderBody({ input: fromTheOffer, fields: fields(), signedIn: false, confirmed: { amountDue: '63.00', toPay: '63.00' }, keptBookings: [0], keptEvents: [], keptProducts: [], keptGiftCards: [], payWith: 'card' })
    expect(body).not.toHaveProperty('offerChosen')
    expect(guestOrderInputSchema.safeParse({ ...body, contact: { email: 'sam@example.com' } }).success).toBe(true)
  })
})

describe('what stops Pay (backend log 17)', () => {
  const own = (over: Partial<OwnChecks> = {}): OwnChecks => ({ email: null, names: [], ticks: [{ path: 'agreed.terms', ticked: true }], ...over })

  it("lists the Worker's fields, then the page's own, in the page's order, each linked to its field", () => {
    const problems = problemsOf(
      [
        { path: 'bookings.0.guests.1.name', reason: 'required', message: 'Enter a name.' },
        { path: 'delivery.address.postcode', reason: 'invalid', message: 'Enter a UK postcode.' },
      ],
      own({ email: '', ticks: [{ path: 'agreed.terms', ticked: false }], names: [{ path: 'bookings.0.guests.1', firstName: '', lastName: '' }] }),
      COPY.own
    )
    expect(problems.map((problem) => problem.path)).toEqual(['contact.email', 'delivery.address.postcode', 'bookings.0.guests.1.firstName', 'bookings.0.guests.1.lastName', 'agreed.terms'])
    expect(problems[0]).toEqual({ path: 'contact.email', message: COPY.own.emailRequired, fieldId: 'checkout-contact-email' })
    expect(problemAt(problems, 'agreed.terms')).toBe('Please accept the Terms & Conditions')
  })

  it('asks for both halves of a name the quote takes as one', () => {
    const problems = problemsOf([], own({ names: [{ path: 'events.0.attendees.0', firstName: 'Bob', lastName: '' }] }), COPY.own)
    expect(problems).toEqual([{ path: 'events.0.attendees.0.lastName', message: COPY.own.lastName, fieldId: fieldIdOf('events.0.attendees.0.lastName') }])
  })

  it('shows a whole list or address missing at its first field', () => {
    expect(shownAt('bookings.1.guests')).toBe('bookings.1.guests.0.firstName')
    expect(shownAt('delivery.address')).toBe('delivery.address.firstName')
    expect(shownAt('buyer.dateOfBirth')).toBe('buyer.dateOfBirth')
  })
})

describe('the order summary (Figma OrderSummary and SummaryItem): every figure the Worker’s', () => {
  it('"New (all sections)": each line and the totals as drawn (WQ123: no ".00")', () => {
    const items = summaryItems(ALL_SECTIONS_BAG, ALL_SECTIONS_QUOTE)
    expect(items.map((item) => [item.title, ...item.lines, item.price])).toEqual([
      // W90a2 (WQ148): the line's figure is the Worker's, with the towel: Figma's £33.
      ['Contrast Therapy', '08:00 - Thursday 12 November', '2 people - £15', 'One Towel Hire - × 1 - £3', '£33'],
      ['Aufguss Session with Henry', '16:00 - Sunday 27 December', '2 people - £25', '£50'],
      ['The Paddock T-Shirt', 'Brown - Medium - × 1', '£45'],
      ['Gift Card', 'Digital', 'To: Sam (sam@gmail.com)', '£60'],
    ])
    expect(summaryTotals(ALL_SECTIONS_QUOTE)).toEqual({
      rows: [
        { key: 'subtotal', label: 'Subtotal', value: '£188' },
        { key: 'postage', label: 'Standard UK Delivery', value: '£5' },
      ],
      total: '£193',
    })
  })

  it('a credit on a place: "You 1 credit - Guest £15", and the session credits counted', () => {
    const [membership, session] = summaryItems(WITH_MEMBERSHIP_BAG, WITH_MEMBERSHIP_QUOTE)
    expect(membership?.lines).toEqual(['4 sessions a month', 'Monthly - Renews 12 December 2026'])
    expect(session?.lines).toEqual(['08:00 - Thursday 12 November - 2 people', 'You 1 credit - Guest £15', 'One Towel Hire - × 1 - £3'])
    // W90a2 (WQ148): the guest and the towel together, the Worker's figure (Wayne's own example).
    expect(session?.price).toBe('1 credit + £18')
    expect(summaryTotals(WITH_MEMBERSHIP_QUOTE).rows[0]).toEqual({ key: 'session-credits', label: 'Session credits', value: '1' })
  })

  it('"Member (Session)": two credits and nothing to pay; "max public": "2 credits + £75" and "5 Guests £15"', () => {
    expect(summaryItems(MEMBER_SESSION_BAG, MEMBER_SESSION_QUOTE)[0]).toMatchObject({ lines: ['08:00 - Thursday 12 November - 1 person', 'You 1 credit', 'One Towel Hire - × 1 - 1 credit'], price: '2 credits' })
    expect(summaryTotals(MEMBER_SESSION_QUOTE).rows.map((row) => row.label)).toEqual(['Session credits', 'Add-on credits', 'Subtotal'])
    expect(summaryTotals(MEMBER_SESSION_QUOTE).total).toBe('£0')
    expect(summaryItems(MAX_PUBLIC_BAG, MAX_PUBLIC_QUOTE)[0]).toMatchObject({ lines: ['08:00 - Thursday 12 November - 6 people', 'You 1 credit - 5 Guests £15', 'One Towel Hire - × 1 - 1 credit'], price: '2 credits + £75' })
  })

  it('"Account holder (Merch)": the discount, the store credit and the gift card taken off, and what the card pays', () => {
    expect(summaryTotals(MERCH_QUOTE)).toEqual({
      rows: [
        { key: 'subtotal', label: 'Subtotal', value: '£45' },
        { key: 'discount', label: 'Discount: WELCOME10', value: '−£4.50' },
        { key: 'store-credit', label: 'Store credit', value: '−£12' },
        { key: 'gift-card-PWC-7H3KPKDS', label: 'Gift card: ••••PKDS', value: '−£20' },
      ],
      total: '£8.50',
    })
  })

  it('leaves out a line the Worker left out', () => {
    const quote = { ...ALL_SECTIONS_QUOTE, products: ALL_SECTIONS_QUOTE.products.map((line) => ({ ...line, leftOut: true })) }
    expect(summaryItems(ALL_SECTIONS_BAG, quote).map((item) => item.title)).not.toContain('The Paddock T-Shirt')
  })
})

describe('the store credit stepper (WQ129: £1 steps from the Worker’s most)', () => {
  it('stands at the most, pence and all, and goes down in whole pounds', () => {
    expect(stepperPounds('36.50')).toBe(37)
    expect(stepperPounds('35.00')).toBe(35)
    expect(amountFor(37, '36.50')).toBe('36.50')
    expect(amountFor(36, '36.50')).toBe('36.00')
    expect(stepperWords('36.50')).toBe('36.50')
    expect(stepperWords('12.00')).toBe('12')
  })
})

describe("the order's body for W90b (contracts/website-order.ts)", () => {
  const input = checkoutInput(ALL_SECTIONS_BAG, fields(), null)
  const args = { input, fields: fields({ email: 'sam@example.com', agreed: { terms: true, safety: true, eventWaiver: true, membership: false } }), confirmed: { amountDue: '193.00', toPay: '193.00' }, keptBookings: [0], keptEvents: [], keptProducts: [0], keptGiftCards: [0], payWith: 'card' as const }

  it("a guest's passes the guest route's contract, with only the kept lines and never a price", () => {
    const body = orderBody({ ...args, signedIn: false })
    const parsed = guestOrderInputSchema.safeParse(body)
    expect(parsed.success).toBe(true)
    expect(body.events).toEqual([])
    expect(JSON.stringify(body)).not.toMatch(/"price"|customerId/)
  })

  it("a signed-in customer's passes the customer route's, with the saved card when chosen", () => {
    const body = orderBody({ ...args, signedIn: true, payWith: 'saved_card' })
    expect(customerOrderInputSchema.safeParse(body).success).toBe(true)
    expect(body.payWith).toBe('saved_card')
  })
})

describe('the offer, and Turnstile in dev', () => {
  it("says which bag line a choice is", () => {
    expect(offerValue({ membershipPlan: 'plan-core-4', billing: 'yearly' })).toBe('membership:plan-core-4')
    expect(offerValue({ sessionPass: 'pass-5' })).toBe('pass:pass-5')
  })

  it('uses the stand-in only with no site key and not in production', () => {
    expect(usesStandIn('', 'development')).toBe(true)
    expect(usesStandIn('', 'production')).toBe(false)
    expect(usesStandIn('0x4AAA', 'development')).toBe(false)
  })
})

describe('no figure is worked out on the checkout, and no server code reaches it (W77, WQ123)', () => {
  const files = [
    ...['lib/checkout', 'components/modules/checkout', 'components/checkout'].flatMap((folder) =>
      readdirSync(path.join(WEB, folder))
        .filter((name) => /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) && !name.startsWith('sample-'))
        .map((name) => `${folder}/${name}`)
    ),
    'components/components/cards/SummaryItem.tsx',
    'app/checkout/page.tsx',
  ]

  it.each(files)('%s makes no sum of money and imports no server code', (file) => {
    const text = readFileSync(path.join(WEB, file), 'utf8')
    expect(text, file).not.toMatch(/@\/server\//)
    // The store credit stepper's own whole pounds are the one place a number is made of money text (store-credit.ts).
    if (file !== 'lib/checkout/store-credit.ts') expect(text, file).not.toMatch(/toFixed|parseFloat|inPence|Number\(/)
  })
})
