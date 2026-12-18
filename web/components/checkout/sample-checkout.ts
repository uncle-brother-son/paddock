import type { BagCheckoutAnswer, BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'
import type { CustomerDetails } from '@/lib/checkout/api'
import type { Offer } from '@/lib/checkout/offers'
import type { BagItem } from '@/lib/shop/bag'

import { eventLine, giftLine, membershipLine, sessionLine, teeLine } from '@/components/modules/bag/sample-bag'

// W90a: the checkout as Figma's Stage 1 frames draw it (02 Designs - Stage 1 > Checkout), as the bag holds it and as
// the Worker's checkout quote would answer it. Figma's figures are its own examples; here they are the answer's, so
// the page shows them as it would show the Worker's (where Figma's own figures disagree with each other, the W90a
// report says so, and these are what the Worker would answer).

const SESSION_AT = '2026-11-12T08:00:00+00:00'
const TOWEL = [{ addOn: 'towel-one', quantity: 1 }]

const NO_CREDITS: BagCheckoutAnswer['credits'] = { membership: null, sessionPass: null, addOns: null }

/**
 * W90d4 (WQ178): Confirm's two waiver ticks as the Worker answers them: none (nothing the customer attends: products,
 * a gift card, a pass alone); the safety tick (a session they attend); and both (a session and an event they attend,
 * the event, as Figma's frame draws it, with a waiver of its own and asking for the disclaimer).
 */
export const NO_TICKS: BagCheckoutAnswer['ticks'] = { safety: false, eventWaiver: false }
export const SESSION_TICKS: BagCheckoutAnswer['ticks'] = { safety: true, eventWaiver: false }
export const SESSION_AND_EVENT_TICKS: BagCheckoutAnswer['ticks'] = { safety: true, eventWaiver: true }

/**
 * W90d5 (the W90d4 review's S1): the events whose own waiver the Event Waiver tick accepts, as the Worker names them
 * (`eventWaivers`): the Aufguss of Figma's frames, which has one (`SESSION_AND_EVENT_TICKS`).
 */
export const AUFGUSS_OWN_WAIVER: BagCheckoutAnswer['eventWaivers'] = ['event-aufguss']

/** A checkout answer with nothing to say but what is given. */
export const checkoutAnswer = (over: Partial<BagCheckoutAnswer>): BagCheckoutAnswer => ({
  contact: { nameNeeded: false, dateOfBirthNeeded: false },
  delivery: { choice: false, posted: false, collected: false, addressRequired: false, options: [] },
  membershipOffer: { show: false },
  credits: NO_CREDITS,
  storeCredit: null,
  codes: [],
  giftCardsUsed: '0.00',
  toPay: '0.00',
  cardNeeded: true,
  savedCard: null,
  membershipTerms: null,
  fields: [],
  ticks: NO_TICKS,
  eventWaivers: [],
  bookNow: 'checkout',
  ...over,
})

const seat = (who: 'you' | 'guest', price: string, credit: 'membership_credit' | null = null, boughtHere = false) => ({
  who,
  payBy: credit ?? ('paid' as const),
  price: credit ? '0.00' : price,
  creditFrom: credit ? { kind: 'membership' as const, boughtHere } : null,
})

/** A session line; `figure` is the line's as the Worker gives it (W90a2, WQ148: credits used, money paid with the towel). */
const booking = (people: number, seats: BagQuoteOutput['bookings'][number]['seats'], price: string, guestsPrice: string | null, charged: string, figure: BagQuoteOutput['bookings'][number]['figure']): BagQuoteOutput['bookings'][number] => ({
  lineId: 'line-session',
  session: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11',
  startsAt: SESSION_AT,
  minutes: 60,
  bookingType: 'public',
  band: 'Off-Peak',
  people,
  seats,
  addOns: [{ addOn: 'towel-one', name: 'One Towel Hire', quantity: 1, charged }],
  price,
  guestsPrice,
  discount: '0.00',
  figure,
  leftOut: false,
  problem: null,
})

const event = (places: number): BagQuoteOutput['events'][number] => ({
  lineId: 'line-event',
  event: 'event-aufguss',
  startsAt: '2026-12-27T16:00:00+00:00',
  places: Array.from({ length: places }, (_, index) => ({ who: index === 0 ? ('you' as const) : ('guest' as const), priceLevel: 'public' as const, price: '25.00', publicPrice: '25.00' })),
  price: '50.00',
  guestsPrice: places > 1 ? '25.00' : null,
  discount: '0.00',
  figure: { credits: 0, money: '50.00' },
  placesLeft: 8,
  leftOut: false,
  problem: null,
})

const tee = (lineTotal = '45.00'): BagQuoteOutput['products'][number] => ({
  lineId: 'line-tee',
  product: 'product-tee-brown',
  size: 'Medium',
  quantity: 1,
  unitPrice: '45.00',
  lineTotal,
  discount: '0.00',
  available: true,
  leftOut: false,
  problem: null,
})

const quote = (over: Partial<BagQuoteOutput>, totals: Partial<BagQuoteOutput['totals']>, checkout: BagCheckoutAnswer): BagQuoteOutput => ({
  bookings: [],
  events: [],
  products: [],
  giftCards: [],
  membership: null,
  sessionPass: null,
  totals: { creditsUsed: { sessions: 0 }, subtotal: '0.00', postage: null, promoDiscount: '0.00', total: '0.00', ...totals },
  problems: [],
  checkout,
  ...over,
})

const POSTAGE: BagCheckoutAnswer['delivery'] = {
  choice: true,
  posted: true,
  collected: false,
  addressRequired: true,
  options: [
    { method: 'standard', amount: '5.00' },
    { method: 'express', amount: '10.00' },
  ],
}

// --- "New (all sections)" 943:3079 / 968:11283: a guest; a session for 2 with a towel, an event for 2, a T-shirt to
// deliver, a digital gift card.
export const ALL_SECTIONS_BAG: BagItem[] = [sessionLine(2, TOWEL), eventLine(2), teeLine(1), giftLine('digital')]
export const ALL_SECTIONS_QUOTE = quote(
  {
    bookings: [booking(2, [seat('you', '15.00'), seat('guest', '15.00')], '30.00', '15.00', '3.00', { credits: 0, money: '33.00' })],
    events: [event(2)],
    products: [tee()],
    giftCards: [{ lineId: 'line-gift', giftCard: 'gift-card', format: 'digital', amount: '60.00', leftOut: false, problem: null }],
  },
  { subtotal: '188.00', postage: { method: 'standard', amount: '5.00', freeOver: '100.00' }, total: '193.00' },
  checkoutAnswer({ delivery: POSTAGE, membershipOffer: { show: true }, toPay: '193.00', ticks: SESSION_AND_EVENT_TICKS, eventWaivers: AUFGUSS_OWN_WAIVER })
)

// --- W90d5 (the W90d4 review's S1), not drawn: two events in the bag, a place on each for the customer alone: the
// Aufguss, with a waiver of its own (as Figma's frames draw it), and a talk with none. Both ask for the disclaimer. The
// Event Waiver tick accepts the Aufguss's own waiver, so the Worker names that event alone (`eventWaivers`), and the
// tick's popup shows its words after Events settings' summary.
const TALK_AT = '2026-12-28T18:00:00+00:00'
const TALK_LINE: BagItem = { lineId: 'line-talk', show: { name: 'Garden Talk', detail: null, picture: null, startsAt: TALK_AT, href: '/events/garden-talk' }, kind: 'event', event: 'event-garden-talk', places: 1 }
const onePlace = (lineId: string, sanityEvent: string, startsAt: string, price: string): BagQuoteOutput['events'][number] => ({
  lineId,
  event: sanityEvent,
  startsAt,
  places: [{ who: 'you', priceLevel: 'public', price, publicPrice: price }],
  price,
  guestsPrice: null,
  discount: '0.00',
  figure: { credits: 0, money: price },
  placesLeft: 8,
  leftOut: false,
  problem: null,
})
export const TWO_EVENTS_BAG: BagItem[] = [eventLine(1), TALK_LINE]
export const TWO_EVENTS_QUOTE = quote(
  { events: [onePlace('line-event', 'event-aufguss', '2026-12-27T16:00:00+00:00', '25.00'), onePlace('line-talk', 'event-garden-talk', TALK_AT, '10.00')] },
  { subtotal: '35.00', total: '35.00' },
  checkoutAnswer({ toPay: '35.00', ticks: SESSION_AND_EVENT_TICKS, eventWaivers: AUFGUSS_OWN_WAIVER })
)

// --- "New (incl Membership)" 960:21133 / 1177:17876: a guest buying a Core membership, whose credit covers their own
// place in a session for 2. W90d3 (WQ181): the membership was in the bag already (from its own page), so the frame
// draws no "Add a membership or pass", and the buyer's name and date of birth are the session's own "You" fields: the
// Worker asks for neither a second time (`contact.dateOfBirthNeeded` false) and shows no offer.
export const WITH_MEMBERSHIP_BAG: BagItem[] = [membershipLine, sessionLine(2, TOWEL)]
const MEMBERSHIP_TERMS: BagCheckoutAnswer['membershipTerms'] = { today: '45.00', recurring: '45.00', billing: 'monthly', renewsFrom: '2026-12-12', minimumMonths: 2 }
export const WITH_MEMBERSHIP_QUOTE = quote(
  {
    bookings: [booking(2, [seat('you', '0.00', 'membership_credit', true), seat('guest', '15.00')], '15.00', '15.00', '3.00', { credits: 1, money: '18.00' })],
    membership: { membershipPlan: 'plan-core-4', billing: 'monthly', price: '45.00', discount: '0.00', renewsOn: '2026-12-12', creditsUsable: true, leftOut: false, problem: null },
  },
  { creditsUsed: { sessions: 1 }, subtotal: '63.00', total: '63.00' },
  checkoutAnswer({
    credits: { membership: { used: 1, left: 3, of: 4, boughtHere: true, covers: true }, sessionPass: null, addOns: null },
    toPay: '63.00',
    membershipTerms: MEMBERSHIP_TERMS,
    ticks: SESSION_TICKS,
  })
)

// --- "New (Errors)" 975:6575 / 1177:18282: the same bag signed in, Pay pressed with the 18+ tick, the agreement and the
// Terms left. The credit is unticked, so the Worker prices the session's place too (Figma keeps its earlier figures).
export const ERRORS_QUOTE = quote(
  {
    bookings: [booking(2, [seat('you', '15.00'), seat('guest', '15.00')], '30.00', '15.00', '3.00', { credits: 0, money: '33.00' })],
    membership: WITH_MEMBERSHIP_QUOTE.membership,
  },
  { subtotal: '78.00', total: '78.00' },
  checkoutAnswer({
    credits: { membership: { used: 0, left: 4, of: 4, boughtHere: true, covers: true }, sessionPass: null, addOns: null },
    toPay: '78.00',
    membershipTerms: MEMBERSHIP_TERMS,
    fields: [{ path: 'bookings.0.guestsOver18Confirmed', reason: 'not_confirmed', message: 'Please confirm everyone else is 18 or over.' }],
    ticks: SESSION_TICKS,
  })
)

// --- "Member (Session)" 952:12767 / 1177:18582: a member, one place and a towel, both on credits.
export const MEMBER_SESSION_BAG: BagItem[] = [sessionLine(1, TOWEL)]
export const MEMBER_SESSION_QUOTE = quote(
  { bookings: [booking(1, [seat('you', '0.00', 'membership_credit')], '0.00', null, '0.00', { credits: 2, money: '0.00' })] },
  { creditsUsed: { sessions: 1 }, subtotal: '0.00', total: '0.00' },
  checkoutAnswer({
    credits: { membership: { used: 1, left: 2, of: 4, boughtHere: false, covers: true }, sessionPass: { used: 0, left: 2, of: 5, boughtHere: false, covers: false }, addOns: { used: 1, left: 0, of: 1, boughtHere: false, covers: true } },
    storeCredit: { available: '12.00', used: '0.00', most: '0.00' },
    toPay: '0.00',
    cardNeeded: false,
    ticks: SESSION_TICKS,
  })
)

// --- "Member (Session max public)" 960:21739 / 1177:18752: six places, the member's on credit, five guests at £15.
export const MAX_PUBLIC_BAG: BagItem[] = [sessionLine(6, TOWEL)]
export const MAX_PUBLIC_QUOTE = quote(
  { bookings: [booking(6, [seat('you', '0.00', 'membership_credit'), ...Array.from({ length: 5 }, () => seat('guest', '15.00'))], '75.00', '75.00', '0.00', { credits: 2, money: '75.00' })] },
  { creditsUsed: { sessions: 1 }, subtotal: '75.00', total: '75.00' },
  checkoutAnswer({
    credits: { membership: { used: 1, left: 3, of: 8, boughtHere: false, covers: true }, sessionPass: { used: 0, left: 2, of: 5, boughtHere: false, covers: false }, addOns: { used: 1, left: 0, of: 1, boughtHere: false, covers: true } },
    storeCredit: { available: '12.00', used: '0.00', most: '12.00' },
    toPay: '75.00',
    savedCard: { brand: 'visa', last4: '1234' },
    ticks: SESSION_TICKS,
  })
)

// --- W90a3 (Wayne, 30 Nov): a member with a pass too, the Worker's answer to each set of ticks: the membership covers
// their place, else the pass (which could cover it all along, so its row is drawn ticked), else they pay as a member.
// The towel stays on the add-on credit.
export const MEMBER_WITH_PASS_BAG: BagItem[] = MEMBER_SESSION_BAG
export function memberWithPassQuote(allowed: { membership: boolean; sessionPass: boolean }): BagQuoteOutput {
  const on = allowed.membership ? 'membership' : allowed.sessionPass ? 'pass' : 'paid'
  const you =
    on === 'membership'
      ? seat('you', '0.00', 'membership_credit')
      : on === 'pass'
        ? { who: 'you' as const, payBy: 'session_pass_credit' as const, price: '0.00', creditFrom: { kind: 'session_pass' as const, boughtHere: false } }
        : seat('you', '15.00')
  const paid = on === 'paid'
  return quote(
    { bookings: [booking(1, [you], paid ? '15.00' : '0.00', null, '0.00', { credits: paid ? 1 : 2, money: paid ? '15.00' : '0.00' })] },
    { creditsUsed: { sessions: paid ? 0 : 1 }, subtotal: paid ? '15.00' : '0.00', total: paid ? '15.00' : '0.00' },
    checkoutAnswer({
      credits: {
        membership: { used: on === 'membership' ? 1 : 0, left: on === 'membership' ? 2 : 3, of: 4, boughtHere: false, covers: true },
        sessionPass: { used: on === 'pass' ? 1 : 0, left: on === 'pass' ? 1 : 2, of: 5, boughtHere: false, covers: true },
        addOns: { used: 1, left: 0, of: 1, boughtHere: false, covers: true },
      },
      toPay: paid ? '15.00' : '0.00',
      cardNeeded: paid,
      savedCard: { brand: 'visa', last4: '1234' },
      ticks: SESSION_TICKS,
    })
  )
}

// --- "Account holder (Merch)" 952:14145 / 1177:19034: a T-shirt to collect, WELCOME10, a gift card, store credit.
export const MERCH_BAG: BagItem[] = [teeLine(1)]
export const MERCH_QUOTE = quote(
  { products: [tee()] },
  { subtotal: '45.00', promoDiscount: '4.50', total: '40.50' },
  checkoutAnswer({
    delivery: { choice: true, posted: false, collected: true, addressRequired: false, options: [] },
    storeCredit: { available: '12.00', used: '12.00', most: '12.00' },
    codes: [
      { code: 'WELCOME10', kind: 'discount', last4: null, used: '4.50', left: null, problem: null },
      { code: 'PWC-7H3KPKDS', kind: 'gift_card', last4: 'PKDS', used: '20.00', left: '30.00', problem: null },
    ],
    giftCardsUsed: '20.00',
    toPay: '8.50',
    savedCard: { brand: 'visa', last4: '1234' },
  })
)

// --- W90b (W90a3 noticed 2): each frame's answer to what the page sends, so a tick, the store credit, a code, Collect
// or Deliver and the postage change the figures in Storybook as they would on the site. Asked as the frame is drawn,
// each gives its sample above to the penny (lib/checkout/checkout.test.ts holds that). This is a stand-in for the
// Worker, so it adds up; the page still never does.

const inPence = (text: string): number => Math.round(Number(text) * 100)
const asMoney = (pennies: number): string => (pennies / 100).toFixed(2)

/**
 * W90d3 (WQ181), as the Worker's rule has it for these frames (the customer attends the session): the offer shows with
 * no membership or pass in the bag, and for one chosen in the offer itself (`offerChosen`); never for one that was in
 * the bag already (W90d7, WQ182: whatever the buyer owes).
 */
const offerFor = (input: BagQuoteInput): BagCheckoutAnswer['membershipOffer'] => ({ show: !(input.membership || input.sessionPass) || input.offerChosen === true })

/** "New (all sections)": Collect takes the postage off; Express is £10. */
export function allSectionsAnswer(input: BagQuoteInput): BagQuoteOutput {
  const collect = input.delivery?.method === 'collect'
  const express = input.postageMethod === 'express'
  const membershipOffer = offerFor(input)
  if (!collect && !express) return ALL_SECTIONS_QUOTE.checkout ? { ...ALL_SECTIONS_QUOTE, checkout: { ...ALL_SECTIONS_QUOTE.checkout, membershipOffer } } : ALL_SECTIONS_QUOTE
  const postage = collect ? 0 : 1000
  const total = asMoney(18800 + postage)
  return {
    ...ALL_SECTIONS_QUOTE,
    totals: { ...ALL_SECTIONS_QUOTE.totals, postage: collect ? null : { method: 'express', amount: '10.00', freeOver: '100.00' }, total },
    checkout: checkoutAnswer({ delivery: collect ? { choice: true, posted: false, collected: true, addressRequired: false, options: [] } : POSTAGE, membershipOffer, toPay: total, ticks: SESSION_AND_EVENT_TICKS, eventWaivers: AUFGUSS_OWN_WAIVER }),
  }
}

/**
 * "New (incl Membership)" (a guest) and "New (Errors)" (signed in): the membership bought here covers the buyer's place
 * only while its tick is on, and the 18+ tick is named until it is ticked. W90d3 (WQ181): the buyer attends the
 * session, so their date of birth is asked on their own place and not again; and the membership, in the bag already,
 * brings no offer (one chosen in the offer would: `offerFor`).
 */
export function withMembershipAnswer(input: BagQuoteInput): BagQuoteOutput {
  const base = input.credits?.membership === false ? ERRORS_QUOTE : WITH_MEMBERSHIP_QUOTE
  const over18 = input.bookings?.[0]?.guestsOver18Confirmed === true
  if (!base.checkout) return base
  return { ...base, checkout: { ...base.checkout, fields: over18 ? [] : (ERRORS_QUOTE.checkout?.fields ?? []), membershipOffer: offerFor(input) } }
}

/** W90d3 (WQ181): a pass that is one of the offer's own choices, as its own page added it to the bag (no mark of the offer on it). */
export const PASS_FROM_ITS_PAGE: BagItem = {
  lineId: 'line-pass-all',
  show: { name: 'All-Access - 10 Session Pass', detail: null, note: 'Valid for 6 months', picture: null, href: '/memberships-and-passes' },
  kind: 'session_pass',
  sessionPass: 'pass-all-10',
}

/**
 * The Worker's words for the buyer's fields (server/rules/orders/checkout-words.ts, which a story can't import: it is
 * server-only). lib/checkout/checkout.test.ts holds them to the Worker's own.
 */
export const BUYER_WORDS = {
  firstName: 'Enter a first name.',
  lastName: 'Enter a last name.',
  dateOfBirth: 'Enter a date of birth.',
  under18: 'Everyone must be 18 or over.',
} as const

/** The day these samples are quoted on (the session's day, the membership's start): 18 or over is born on or before 12 November 2008. */
const SAMPLE_TODAY = '2026-11-12'
const ADULT_BY = `${Number(SAMPLE_TODAY.slice(0, 4)) - 18}${SAMPLE_TODAY.slice(4)}`

/** Who buys a pass or membership alone: a guest; signed in with no date of birth on the account; signed in with one. */
export type AloneBuyer = 'guest' | 'signed in, no date of birth' | 'signed in, date of birth held'

/**
 * W90d3 (WQ181), W90d7 (WQ182): what the buyer of a membership or pass who attends nothing owes, as the Worker asks it
 * (`buyerOwes`): a guest their name and a date of birth, someone signed in the date alone unless the account holds
 * one. `contact.dateOfBirthNeeded` says so (a guest's name comes with it); each field is named until it is given, and a
 * date under 18 in the Worker's words. Never an offer section for it (the fields are Contact's).
 */
function aloneAnswer(who: AloneBuyer, input: BagQuoteInput): BagCheckoutAnswer['fields'] {
  const buyer = input.buyer ?? {}
  const fields: BagCheckoutAnswer['fields'] = []
  const missing = (path: string, given: string | undefined, message: string) => {
    if (!given?.trim()) fields.push({ path, reason: 'required', message })
  }
  if (who === 'guest') {
    missing('buyer.firstName', buyer.firstName, BUYER_WORDS.firstName)
    missing('buyer.lastName', buyer.lastName, BUYER_WORDS.lastName)
  }
  if (who !== 'signed in, date of birth held') {
    const date = buyer.dateOfBirth?.trim()
    if (!date) missing('buyer.dateOfBirth', date, BUYER_WORDS.dateOfBirth)
    else if (date > ADULT_BY) fields.push({ path: 'buyer.dateOfBirth', reason: 'under_18', message: BUYER_WORDS.under18 })
  }
  return fields
}

const owesDateOfBirth = (who: AloneBuyer) => who !== 'signed in, date of birth held'

/** W90d3 (WQ181), W90d7 (WQ182). Not drawn: that pass alone in the bag, the buyer attending nothing in the order. */
export const PASS_ALONE_BAG: BagItem[] = [PASS_FROM_ITS_PAGE]
export const passAloneAnswerFor =
  (who: AloneBuyer) =>
  (input: BagQuoteInput): BagQuoteOutput =>
    quote(
      { sessionPass: { sessionPass: 'pass-all-10', price: '175.00', discount: '0.00', sessions: 10, expiresOn: '2027-06-12', leftOut: false, problem: null } },
      { subtotal: '175.00', total: '175.00' },
      checkoutAnswer({ contact: { nameNeeded: false, dateOfBirthNeeded: owesDateOfBirth(who) }, toPay: '175.00', fields: aloneAnswer(who, input) })
    )
export const passAloneAnswer = passAloneAnswerFor('guest')

/**
 * W90d7 (WQ182): that pass beside a session for 2 the guest attends, the pass's credit on their own place (as a
 * membership's is in "New (incl Membership)"). Their name and date of birth are the session's "You" fields: the Worker
 * asks nothing in `buyer` (`contact` all false) and shows no offer.
 */
export const PASS_WITH_SESSION_BAG: BagItem[] = [sessionLine(2, TOWEL), PASS_FROM_ITS_PAGE]
export const PASS_WITH_SESSION_QUOTE = quote(
  {
    bookings: [
      booking(2, [{ who: 'you', payBy: 'session_pass_credit', price: '0.00', creditFrom: { kind: 'session_pass', boughtHere: true } }, seat('guest', '15.00')], '15.00', '15.00', '3.00', { credits: 1, money: '18.00' }),
    ],
    sessionPass: { sessionPass: 'pass-all-10', price: '175.00', discount: '0.00', sessions: 10, expiresOn: '2027-06-12', leftOut: false, problem: null },
  },
  { creditsUsed: { sessions: 1 }, subtotal: '193.00', total: '193.00' },
  checkoutAnswer({
    credits: { membership: null, sessionPass: { used: 1, left: 9, of: 10, boughtHere: true, covers: true }, addOns: null },
    toPay: '193.00',
    ticks: SESSION_TICKS,
  })
)

/** W90d7 (WQ182). Not drawn: a Core membership alone in the bag (from its own page), the buyer attending nothing. */
export const MEMBERSHIP_ALONE_BAG: BagItem[] = [membershipLine]
export const membershipAloneAnswerFor =
  (who: AloneBuyer) =>
  (input: BagQuoteInput): BagQuoteOutput =>
    quote(
      { membership: { membershipPlan: 'plan-core-4', billing: 'monthly', price: '45.00', discount: '0.00', renewsOn: '2026-12-12', creditsUsable: true, leftOut: false, problem: null } },
      { subtotal: '45.00', total: '45.00' },
      checkoutAnswer({ contact: { nameNeeded: false, dateOfBirthNeeded: owesDateOfBirth(who) }, toPay: '45.00', membershipTerms: MEMBERSHIP_TERMS, fields: aloneAnswer(who, input) })
    )

/**
 * The member frames ("Member (Session)", one place; "Member (Session max public)", six): the member's place on their
 * membership credit and the towel on their add-on credit while those are ticked, else paid for; store credit, when
 * ticked, up to what is due. The Session pass covers nothing here (a Core pass beside a session it can't pay for).
 */
function memberAnswer(people: number, membership: { left: number; of: number }, card: boolean, input: BagQuoteInput): BagQuoteOutput {
  const onCredit = input.credits?.membership !== false
  const towelOnCredit = input.credits?.addOns !== false
  const guests = (people - 1) * 1500
  const seats = (onCredit ? 0 : 1500) + guests
  const towel = towelOnCredit ? 0 : 300
  const due = seats + towel
  const most = Math.min(1200, due)
  const used = input.storeCredit ? Math.min(inPence(input.storeCredit.amount), most) : 0
  return quote(
    {
      bookings: [
        booking(
          people,
          [onCredit ? seat('you', '0.00', 'membership_credit') : seat('you', '15.00'), ...Array.from({ length: people - 1 }, () => seat('guest', '15.00'))],
          asMoney(seats),
          people > 1 ? asMoney(guests) : null,
          asMoney(towel),
          { credits: (onCredit ? 1 : 0) + (towelOnCredit ? 1 : 0), money: asMoney(due) }
        ),
      ],
    },
    { creditsUsed: { sessions: onCredit ? 1 : 0 }, subtotal: asMoney(due), total: asMoney(due) },
    checkoutAnswer({
      credits: {
        membership: { used: onCredit ? 1 : 0, left: membership.left + (onCredit ? 0 : 1), of: membership.of, boughtHere: false, covers: true },
        sessionPass: { used: 0, left: 2, of: 5, boughtHere: false, covers: false },
        addOns: { used: towelOnCredit ? 1 : 0, left: towelOnCredit ? 0 : 1, of: 1, boughtHere: false, covers: true },
      },
      storeCredit: { available: '12.00', used: asMoney(used), most: asMoney(most) },
      toPay: asMoney(due - used),
      cardNeeded: due - used > 0,
      ...(card ? { savedCard: { brand: 'visa', last4: '1234' } } : {}),
      ticks: SESSION_TICKS,
    })
  )
}

export const memberSessionAnswer = (input: BagQuoteInput): BagQuoteOutput => memberAnswer(1, { left: 2, of: 4 }, false, input)
export const maxPublicAnswer = (input: BagQuoteInput): BagQuoteOutput => memberAnswer(6, { left: 3, of: 8 }, true, input)

/**
 * "Account holder (Merch)": WELCOME10 takes 10% off, then store credit (when ticked, the amount chosen), then the gift
 * card, then the card (W89a plan L7); Deliver adds the postage. Any other code isn't recognised.
 */
export function merchAnswer(input: BagQuoteInput): BagQuoteOutput {
  const typed = (input.codes ?? []).map((code) => code.trim().toUpperCase())
  const discount = typed.includes('WELCOME10') ? 450 : 0
  const posted = input.delivery?.method === 'deliver'
  const postage = posted ? (input.postageMethod === 'express' ? 1000 : 500) : 0
  const due = 4500 - discount + postage
  const most = Math.min(1200, due)
  const credit = input.storeCredit ? Math.min(inPence(input.storeCredit.amount), most) : 0
  const gift = typed.includes('PWC-7H3KPKDS') ? Math.min(2000, due - credit) : 0
  return quote(
    { products: [tee()] },
    { subtotal: '45.00', promoDiscount: asMoney(discount), total: asMoney(due), postage: posted ? { method: input.postageMethod === 'express' ? 'express' : 'standard', amount: asMoney(postage), freeOver: '100.00' } : null },
    checkoutAnswer({
      delivery: posted ? POSTAGE : { choice: true, posted: false, collected: true, addressRequired: false, options: [] },
      storeCredit: { available: '12.00', used: asMoney(credit), most: asMoney(most) },
      codes: typed.map((code) =>
        code === 'WELCOME10'
          ? { code, kind: 'discount' as const, last4: null, used: asMoney(discount), left: null, problem: null }
          : code === 'PWC-7H3KPKDS'
            ? { code, kind: 'gift_card' as const, last4: 'PKDS', used: asMoney(gift), left: asMoney(5000 - gift), problem: null }
            : { code, kind: null, last4: null, used: null, left: null, problem: { reason: 'not_recognised' as const, message: 'We don’t recognise this code.' } }
      ),
      giftCardsUsed: asMoney(gift),
      toPay: asMoney(due - credit - gift),
      savedCard: { brand: 'visa', last4: '1234' },
    })
  )
}

/** The signed-in customer of the member frames (W89b's details). */
export const BOB: CustomerDetails = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: null,
  dateOfBirth: '1990-01-01',
  address: null,
  // W92e: with its expiry, as Figma's SavedCard draws it (1080:11873, "Expires 08/28").
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '12.00',
  emailChangeStuck: false,
}

/** The offer's choices as W81's cards would give them (a Core and an All-Access membership, a pass). */
export const SAMPLE_OFFERS: Offer[] = [
  { kind: 'membership', value: 'membership:plan-core-4', label: 'Core - 4 Sessions Membership (From £45)', note: 'Core credits can’t be used on Peak or holiday sessions. You get 12.5% off Peak instead.', monthly: '£45', yearly: '£490', plan: 'plan-core-4', show: { name: 'Core - 4 Sessions Membership', detail: '4 sessions a month', picture: null } },
  { kind: 'membership', value: 'membership:plan-all-8', label: 'All-Access - 8 Sessions Membership (From £80)', note: null, monthly: '£80', yearly: '£880', plan: 'plan-all-8', show: { name: 'All-Access - 8 Sessions Membership', detail: '8 sessions a month', picture: null } },
  { kind: 'pass', value: 'pass:pass-all-10', label: 'All-Access - 10 Session Pass (£175)', note: 'This pass is valid for 6 months', pass: 'pass-all-10', show: { name: 'All-Access - 10 Session Pass', detail: null, note: 'Valid for 6 months', picture: null } },
]
