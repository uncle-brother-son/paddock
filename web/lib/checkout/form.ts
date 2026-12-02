import type { BagPerson, BagQuoteInput } from '@/contracts/bag'
import { offerChosenIn, quoteInput, type BagItem } from '@/lib/shop/bag'

import { sentDate } from './dates'

// W90a: what the checkout's fields hold, and the checkout quote asked from them (W86e's bag quote in `mode: 'checkout'`,
// widened by W89b: contracts/bag.ts). The bag (lib/shop/bag.ts) still holds the lines, their people and places and
// the membership or pass; this holds who the people are and the checkout's own choices. Nothing here is a price, and
// nothing is worked out: every figure is the Worker's answer.

/** A person as their fields hold them: names apart (Figma's two fields), a date of birth as typed (DD/MM/YYYY). */
export type PersonFields = { firstName: string; lastName: string; email: string; dateOfBirth: string }

export const NO_PERSON: PersonFields = { firstName: '', lastName: '', email: '', dateOfBirth: '' }

/** A session booking's or an event's own fields: "I'm attending", one person a place (the account holder first when attending), the 18+ tick. */
export type PartyFields = {
  attending: boolean
  people: PersonFields[]
  over18: boolean
  /** Sessions only: "Include a message to your booking", and the message. */
  includeMessage: boolean
  message: string
}

export const NO_PARTY: PartyFields = { attending: true, people: [], over18: false, includeMessage: false, message: '' }

export type AddressFields = { firstName: string; lastName: string; line1: string; line2: string; city: string; postcode: string }

export const NO_ADDRESS: AddressFields = { firstName: '', lastName: '', line1: '', line2: '', city: '', postcode: '' }

/** How the customer pays (PaymentMethods): a card typed in, the saved card, or a wallet (WQ128: Stripe's own button, W90b). */
export type PayWith = 'card' | 'saved_card' | 'apple_pay' | 'google_pay'

export type CheckoutFields = {
  /** Contact: a guest's email, and "Email me with news and offers". */
  email: string
  emailNews: boolean
  /** WQ131: a guest's name in Contact, when no other section asks for it; and the membership offer's name and date of birth. */
  buyer: PersonFields
  /** Delivery: Collect or Deliver, the address, the mobile and "Text me with news and offers". */
  deliveryMethod: 'collect' | 'deliver'
  address: AddressFields
  phone: string
  textNews: boolean
  postage: 'standard' | 'express'
  /** Each session booking's and event's fields, by the bag's line id. */
  parties: Record<string, PartyFields>
  /** WQ129: one tick a kind of credit, ticked at first ("use these"). */
  credits: { membership: boolean; sessionPass: boolean; addOns: boolean }
  /**
   * Store credit: unticked at first (as drawn). Ticked, the amount to use as money text ("36.50"): the Worker's most at
   * first (`storeCredit.most`), lowered by the stepper.
   */
  storeCredit: { on: boolean; amount: string }
  /** The codes applied in "Discount code or gift card", in the order typed. */
  codes: string[]
  /** Null: the saved card when there is one, else a card (as Figma's Merch frame chooses the saved card). */
  payWith: PayWith | null
  /** The card's own two fields the page holds (W89a plan L8); its number, expiry and code are Stripe's (W90b). */
  cardName: string
  cardPostcode: string
  saveCard: boolean
  agreed: { terms: boolean; safety: boolean; eventWaiver: boolean; membership: boolean }
}

export const NO_FIELDS: CheckoutFields = {
  email: '',
  emailNews: false,
  buyer: NO_PERSON,
  deliveryMethod: 'deliver',
  address: NO_ADDRESS,
  phone: '',
  textNews: false,
  postage: 'standard',
  parties: {},
  credits: { membership: true, sessionPass: true, addOns: true },
  storeCredit: { on: false, amount: '0.00' },
  codes: [],
  payWith: null,
  cardName: '',
  cardPostcode: '',
  saveCard: false,
  agreed: { terms: false, safety: false, eventWaiver: false, membership: false },
}

/** What the signed-in customer's account already holds (W89b's details): shown disabled, never sent back but the name. */
export type Held = { firstName: string; lastName: string; email: string; dateOfBirth: string | null }

/** A party's fields with one person a place, as the bag's line now counts them: kept as typed, new ones empty. */
export function partyFor(party: PartyFields | undefined, count: number): PartyFields {
  const now = party ?? NO_PARTY
  const people = Array.from({ length: count }, (_, index) => now.people[index] ?? NO_PERSON)
  return { ...now, people }
}

const joined = (person: Pick<PersonFields, 'firstName' | 'lastName'>): string => `${person.firstName.trim()} ${person.lastName.trim()}`.trim()

/** The contract's longest name, email and message (contracts/bag.ts), so a long one is cut rather than the whole quote refused. */
const cut = (text: string, most: number): string => text.slice(0, most)

/**
 * One person as the quote takes them (`BagPerson`: one name, an email for a guest, a date of birth for the account
 * holder as "YYYY-MM-DD"). The account holder signed in is named as their account is, and their date of birth goes
 * only when the account holds none (backend log 10: never sent back, never over one held).
 */
function personOut(person: PersonFields, holder: boolean, held: Held | null): BagPerson {
  if (holder) {
    const dateOfBirth = held?.dateOfBirth ? null : sentDate(person.dateOfBirth)
    return { name: cut(held ? joined(held) : joined(person), 200), ...(dateOfBirth ? { dateOfBirth } : {}) }
  }
  return { name: cut(joined(person), 200), email: cut(person.email.trim(), 320) }
}

const peopleOut = (party: PartyFields, held: Held | null): BagPerson[] => party.people.map((person, index) => personOut(person, party.attending && index === 0, held))

/**
 * The checkout quote's input: every line the bag holds (the Worker says which it leaves out, and its fields'
 * paths count the lines as sent), with who the people are and the checkout's own choices.
 */
export function checkoutInput(items: readonly BagItem[], fields: CheckoutFields, held: Held | null): BagQuoteInput {
  const bag = quoteInput(items)
  const bookings = (bag.bookings ?? []).map((line) => {
    const party = partyFor(fields.parties[line.lineId], line.people)
    const message = party.includeMessage ? party.message.trim() : ''
    return {
      ...line,
      accountHolderAttending: party.attending,
      guests: peopleOut(party, held),
      guestsOver18Confirmed: party.over18,
      ...(message ? { message: cut(message, 500) } : {}),
    }
  })
  const events = (bag.events ?? []).map((line) => {
    const party = partyFor(fields.parties[line.lineId], line.places)
    return { ...line, accountHolderAttending: party.attending, attendees: peopleOut(party, held), guestsOver18Confirmed: party.over18 }
  })
  const address = fields.address
  const buyerDateOfBirth = held?.dateOfBirth ? null : sentDate(fields.buyer.dateOfBirth)
  // Collect or Deliver (`delivery`) decides a product that can go either way: in checkout mode the Worker reads it in
  // place of the bag's own guess of "posted" (WQ96), which the products still carry.
  return {
    ...bag,
    mode: 'checkout',
    bookings,
    events,
    postageMethod: fields.postage,
    // The address always goes, as typed so far, so the Worker names each field it still needs once anything is posted
    // (posted-only items are posted whatever is chosen); with nothing posted it is not asked for.
    delivery: {
      method: fields.deliveryMethod,
      address: {
        firstName: cut(address.firstName, 100),
        lastName: cut(address.lastName, 100),
        line1: cut(address.line1, 200),
        ...(address.line2.trim() ? { line2: cut(address.line2, 200) } : {}),
        city: cut(address.city, 100),
        postcode: cut(address.postcode, 12),
      },
    },
    credits: fields.credits,
    // Unticked: none (as drawn). Ticked: the amount chosen, which the Worker caps at the balance and what is due.
    ...(fields.storeCredit.on ? { storeCredit: { amount: cut(fields.storeCredit.amount, 12) } } : {}),
    codes: fields.codes.slice(0, 11).map((code) => cut(code, 40)),
    buyer: {
      firstName: cut(held ? held.firstName : fields.buyer.firstName, 100),
      lastName: cut(held ? held.lastName : fields.buyer.lastName, 100),
      ...(buyerDateOfBirth ? { dateOfBirth: buyerDateOfBirth } : {}),
    },
    // W90d3 (WQ181): the bag's membership or pass was chosen in this checkout's own offer, so the Worker keeps that
    // section on show for it. One that came from its own page says nothing here, and the section is no offer to show.
    ...(offerChosenIn(items) ? { offerChosen: true } : {}),
  }
}
