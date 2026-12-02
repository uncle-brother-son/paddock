import type { OrderView } from '@/contracts/order-view'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { whenLine, yearDayLine } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { CONFIRMATION_COPY as COPY } from './words'

// W90c: what the confirmation page and the receipt draw, made from the Worker's order read (W89e: contracts/
// order-view.ts) and nothing else. Words only: every figure is the Worker's (Postgres's sums), written the site's one
// way (`pounds`), and the site makes no sum. The cards are the confirmation email's, line for line (server/rules/email/
// compose.ts), in Figma's PurchaseCard (1110:10327). Never a gift card's code: the read holds none (L12).

/** A line of a card's list: its name, a muted note straight after it, its figure at the right. */
export type PurchaseRow = { key: string; label: string; status: string | null; value: string | null }

/** A line of words under a card's rows; `muted`: Text/Muted Primary (a delivery method, an address). */
export type PurchaseLine = { text: string; muted: boolean }

export type PurchaseCardType = 'membership' | 'booking' | 'event' | 'merch' | 'giftcard'

export type PurchaseCardView = {
  key: string
  /** Figma's Type. */
  type: PurchaseCardType
  title: string
  /** Its StatusTag: "Upcoming", "Preparing", "Sent", "Active". */
  tag: string
  /** The muted line under the title: when a session is, a membership's start. */
  meta: string | null
  rows: PurchaseRow[]
  lines: PurchaseLine[]
  /**
   * Whose picture it shows, by its Sanity id (Figma draws a product's and an event's); null: the plain box. W90d4
   * (WQ183): a session's is its session type's and a pass's its pass type's, when Sanity has one for it.
   */
  pictureOf: { kind: 'product' | 'event' | 'session' | 'pass'; id: string } | null
  /** A product's own line, whose colour comes with its picture: "Medium - × 1" until then, "Brown - Medium - × 1" after. */
  product: { size: string | null; quantity: number } | null
  /** Add to calendar's facts: an upcoming session or event only. */
  calendar: CalendarFacts | null
  /** Signed in only: the card's button into the account ("View booking", "Manage Membership"). */
  account: { label: string; href: string } | null
}

export type ConfirmationSection = { key: 'membership' | 'bookings' | 'order'; title: string; cards: PurchaseCardView[] }

const titleCase = (word: string): string => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word)

/** Whether a figure is more than nothing, asked of its digits: the site does no sums on money. */
const someMoney = (money: string): boolean => /[1-9]/.test(money)

const minus = (money: string): string => `−${pounds(money)}`

/** "Visa •••• 4242", "Apple Pay"; null when there is no card to name. */
export function cardWords(card: { brand: string | null; last4: string | null; wallet?: string | null } | null): string | null {
  if (!card) return null
  if (card.wallet === 'apple_pay') return 'Apple Pay'
  if (card.wallet === 'google_pay') return 'Google Pay'
  if (!card.last4) return card.brand ? titleCase(card.brand) : null
  return `${card.brand ? titleCase(card.brand) : 'Card'} •••• ${card.last4}`
}

/** A posted or collected thing's lines: what happens next, how it travels and where to. */
function deliveryLines(delivery: OrderView['delivery']): PurchaseLine[] {
  if (!delivery) return []
  if (delivery.method === 'collect' || !delivery.address) {
    return [
      { text: COPY.readyToCollect, muted: false },
      { text: COPY.collectFromClub, muted: true },
    ]
  }
  const { address } = delivery
  return [
    { text: COPY.onItsWay, muted: false },
    { text: delivery.method === 'express' ? COPY.express : COPY.standard, muted: true },
    { text: [address.line1, address.line2, address.city, address.postcode].filter((part) => part).join(', '), muted: true },
  ]
}

const joined = (parts: Array<string | null>): string => parts.filter((part): part is string => Boolean(part)).join(' - ')

/** A place's waiver note: accepted, or where its link went. The account holder's own never names an email. */
const waiverNote = (signed: boolean, email: string | null): string | null => (signed ? COPY.waiverAccepted : email ? COPY.waiverSentTo(email) : null)

/**
 * W90d4 (WQ178): where an event place's waivers stand, from what the read says the place is asked. `waiverSigned`
 * null: the event doesn't ask for the Sauna & Cold Plunge Disclaimer (its own switch is off) and the place signed
 * none; `eventWaiverSigned` null: the event has no waiver of its own. Asked neither, the place needs `nothing`: no
 * waiver was sent and none accepted, so it has no note. Otherwise it is `signed` once nothing asked is outstanding
 * (an event with a waiver of its own only when both are).
 */
export function attendeeWaivers(attendee: { waiverSigned: boolean | null; eventWaiverSigned: boolean | null }): 'nothing' | 'signed' | 'outstanding' {
  if (attendee.waiverSigned === null && attendee.eventWaiverSigned === null) return 'nothing'
  return attendee.waiverSigned !== false && attendee.eventWaiverSigned !== false ? 'signed' : 'outstanding'
}

const tagOf = (status: string, upcoming: boolean): string => (status === 'cancelled' ? COPY.cancelled : upcoming ? COPY.upcoming : COPY.past)

/** "Brown - Medium - × 1": a product's line, with its colour once Sanity has given it. */
export const productLine = (colour: string | null, size: string | null, quantity: number): string => joined([colour, size, `× ${quantity}`])

const NO_EXTRAS = { pictureOf: null, product: null, calendar: null, account: null } as const

/**
 * The page's sections, in Figma's order: "Your membership", "Your booking(s)" (sessions, then events), "Your order"
 * (products, then gift cards). A section with no card is not there. `signedIn`: the page read the customer's own
 * order with their login, so each card may link into their account.
 */
export function confirmationSections(order: OrderView, signedIn: boolean): ConfirmationSection[] {
  const into = (label: string, href: string) => (signedIn ? { label, href } : null)

  const memberships = order.memberships.map((m, index): PurchaseCardView => {
    const card = cardWords(m.renewalCard)
    return {
      ...NO_EXTRAS,
      key: `membership-${index}`,
      type: 'membership',
      title: m.name,
      tag: m.status === 'cancelled' ? COPY.cancelled : COPY.active,
      meta: joined([COPY.started(yearDayLine(m.startDate)), m.minimumTermMonths ? COPY.minimumTerm(m.minimumTermMonths) : null]),
      rows: [
        { key: 'price', label: COPY.membership, status: null, value: m.billing === 'yearly' ? COPY.aYear(pounds(m.price)) : m.billing === 'monthly' ? COPY.aMonth(pounds(m.price)) : pounds(m.price) },
        ...(card ? [{ key: 'card', label: COPY.cardForRenewals, status: null, value: card }] : []),
      ],
      lines: [],
      account: into(COPY.manageMembership, '/account/membership'),
    }
  })

  const passes = order.passes.map(
    (p, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `pass-${index}`,
      type: 'membership',
      title: p.name,
      tag: COPY.active,
      meta: null,
      rows: [{ key: 'sessions', label: COPY.sessions(p.sessions), status: null, value: pounds(p.price) }],
      lines: [{ text: COPY.useBy(yearDayLine(p.expiryDate)), muted: true }],
      // W90d4 (WQ183): the pass type's picture.
      pictureOf: p.sanityPassTypeId ? { kind: 'pass', id: p.sanityPassTypeId } : null,
    })
  )

  const bookings = order.bookings.map(
    (b): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `booking-${b.bookingId}`,
      type: 'booking',
      title: b.name,
      tag: tagOf(b.status, b.upcoming),
      // "08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people" (WQ69).
      meta: joined([whenLine(b.startsAt), COPY.minutes(b.minutes), b.type === 'public' ? COPY.publicKind : b.type === 'private' ? COPY.privateKind : null, b.band, COPY.people(b.people)]),
      rows: [
        ...b.seats.map((seat, index): PurchaseRow => {
          const credit = seat.paidBy === 'membership_credit' || seat.paidBy === 'session_pass_credit'
          return {
            key: `seat-${index}`,
            label: seat.holder ? COPY.yourPlace : seat.name,
            status: waiverNote(seat.waiverSigned, seat.holder ? null : seat.email),
            value: credit ? COPY.credits(1) : seat.price !== null ? pounds(seat.price) : null,
          }
        }),
        ...b.addons
          .filter((addon) => !addon.removed)
          .map(
            (addon, index): PurchaseRow => ({
              key: `addon-${index}`,
              label: `${addon.name} × ${addon.quantity}`,
              status: addon.prepared ? COPY.readyOnArrival : null,
              value: addon.credit ? COPY.credits(addon.quantity) : pounds(addon.price),
            })
          ),
      ],
      lines: [],
      // W90d4 (WQ183): the session type's picture.
      pictureOf: b.sanityServiceTypeId ? { kind: 'session', id: b.sanityServiceTypeId } : null,
      calendar: b.upcoming ? b.calendar : null,
      account: into(COPY.viewBooking, `/account/bookings/${encodeURIComponent(b.bookingId)}`),
    })
  )

  const events = order.events.map(
    (e): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `event-${e.eventBookingId}`,
      type: 'event',
      title: e.name,
      tag: tagOf(e.status, e.upcoming),
      meta: joined([e.startsAt ? whenLine(e.startsAt) : null, COPY.people(e.places)]),
      rows: e.attendees
        .filter((attendee) => !attendee.cancelled)
        .map((attendee, index): PurchaseRow => {
          const waivers = attendeeWaivers(attendee)
          return {
            key: `attendee-${index}`,
            label: attendee.holder ? `${COPY.yourPlace}${attendee.priceLevel === 'public' ? '' : COPY.memberPrice}` : attendee.name,
            // W90d4 (WQ178): a place asked for no waiver has no note; one asked is accepted only when all it is asked are.
            status: waivers === 'nothing' ? null : waiverNote(waivers === 'signed', attendee.holder ? null : attendee.email),
            value: pounds(attendee.price),
          }
        }),
      lines: [],
      pictureOf: e.sanityEventId ? { kind: 'event', id: e.sanityEventId } : null,
      calendar: e.upcoming ? e.calendar : null,
      account: into(COPY.viewEventBooking, `/account/events/${encodeURIComponent(e.eventBookingId)}`),
    })
  )

  const products = order.products.map(
    (p, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `product-${index}`,
      type: 'merch',
      title: p.name,
      tag: p.refunded ? COPY.refunded : p.fulfilled ? COPY.fulfilled : COPY.preparing,
      meta: null,
      rows: [{ key: 'line', label: productLine(null, p.size, p.quantity), status: null, value: pounds(p.price) }],
      lines: p.refunded ? [] : deliveryLines(order.delivery),
      pictureOf: p.sanityProductId ? { kind: 'product', id: p.sanityProductId } : null,
      product: { size: p.size, quantity: p.quantity },
    })
  )

  const giftCards = order.giftCards.map(
    (g, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `gift-card-${index}`,
      type: 'giftcard',
      title: COPY.giftCard,
      tag: g.refunded ? COPY.refunded : g.format === 'digital' ? COPY.sent : COPY.preparing,
      meta: null,
      rows: [{ key: 'format', label: g.format === 'digital' ? COPY.digital : COPY.physical, status: null, value: pounds(g.amount) }],
      // Where it went, never its code (L12).
      lines: g.refunded
        ? []
        : g.format === 'digital'
          ? [{ text: COPY.sentToRecipient(g.recipientEmail ? g.recipientName : null, g.recipientEmail ?? order.customer.email, g.withMessage), muted: false }]
          : deliveryLines(order.delivery),
    })
  )

  const visits = [...bookings, ...events]
  const sections: ConfirmationSection[] = [
    { key: 'membership', title: memberships.length > 0 ? COPY.yourMembership : COPY.yourPass, cards: [...memberships, ...passes] },
    { key: 'bookings', title: COPY.yourBookings(visits.length), cards: visits },
    { key: 'order', title: COPY.yourOrder, cards: [...products, ...giftCards] },
  ]
  return sections.filter((section) => section.cards.length > 0)
}

export type TotalsRow = { key: string; label: string; value: string }

export type ConfirmationTotals = {
  rows: TotalsRow[]
  /** "Total paid", "(Visa •••• 1234)" when a card paid something, and the figure. */
  total: { label: string; note: string | null; value: string }
  /** Whether anything was left to pay once credits, store credit and gift cards had paid their share. */
  somethingPaid: boolean
}

/** The totals, in the email's order (Figma draws Subtotal, Session credits, the postage by its method's name, Store credit). */
export function confirmationTotals(order: OrderView): ConfirmationTotals {
  const { totals } = order
  const card = cardWords(order.card)
  return {
    rows: [
      { key: 'subtotal', label: COPY.subtotal, value: pounds(totals.subtotal) },
      ...(someMoney(totals.discount) ? [{ key: 'discount', label: COPY.discount(totals.promoCode), value: minus(totals.discount) }] : []),
      ...(totals.sessionCredits > 0 ? [{ key: 'session-credits', label: COPY.sessionCredits, value: String(totals.sessionCredits) }] : []),
      ...(totals.addOnCredits > 0 ? [{ key: 'add-on-credits', label: COPY.addOnCredits, value: String(totals.addOnCredits) }] : []),
      ...(totals.postage
        ? [{ key: 'postage', label: totals.postage.method === 'express' ? COPY.express : totals.postage.method === 'standard' ? COPY.standard : COPY.postage, value: pounds(totals.postage.amount) }]
        : []),
      ...(someMoney(totals.storeCredit) ? [{ key: 'store-credit', label: COPY.storeCredit, value: minus(totals.storeCredit) }] : []),
      ...totals.giftCards.map((used, index) => ({ key: `gift-card-${index}`, label: COPY.giftCardPaid(used.last4), value: minus(used.amount) })),
    ],
    total: { label: COPY.totalPaid, note: card && someMoney(totals.totalPaid) ? `(${card})` : null, value: pounds(totals.totalPaid) },
    somethingPaid: someMoney(totals.totalPaid),
  }
}

/** Whether the order books anybody in: a session or an event ("You're booked in.", Before you arrive, Find us). */
export const hasVisit = (order: OrderView): boolean => order.bookings.length > 0 || order.events.length > 0

/** "Before you arrive": the session's points (an event's with no session), and the guests' with a guest who was emailed; null with no visit. */
export function beforeYouArrive(order: OrderView): string[] | null {
  const points = order.bookings.length > 0 ? COPY.sessionPoints : order.events.length > 0 ? COPY.eventPoints : null
  if (!points) return null
  // W90d4 (WQ178): an event's guest counts only when their place is asked for a waiver (one asked for none is emailed no link).
  const guests =
    order.bookings.some((b) => b.seats.some((seat) => !seat.holder && seat.email)) ||
    order.events.some((e) => e.attendees.some((a) => !a.holder && a.email && !a.cancelled && attendeeWaivers(a) !== 'nothing'))
  return [...points, ...(guests ? [COPY.guestsPoint] : [])]
}

/**
 * What the page asks Sanity for, each id once: the pictures Figma draws (a product's and an event's) and, W90d4
 * (WQ183), a session's and a pass's, by their session type's and pass type's Sanity ids.
 */
export function pictureAsk(order: OrderView): { products: string[]; events: string[]; serviceTypes: string[]; passTypes: string[] } {
  const once = (ids: Array<string | null>): string[] => [...new Set(ids.filter((id): id is string => Boolean(id)))]
  return {
    products: once(order.products.map((p) => p.sanityProductId)),
    events: once(order.events.map((e) => e.sanityEventId)),
    serviceTypes: once(order.bookings.map((b) => b.sanityServiceTypeId)),
    passTypes: once(order.passes.map((p) => p.sanityPassTypeId)),
  }
}
