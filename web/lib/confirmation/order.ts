import type { OrderView } from '@/contracts/order-view'
import { ACCOUNT_BOOKINGS_COPY as ACCOUNT } from '@/lib/account/words'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { whenLine, yearDayLine } from '@/lib/dates'
import type { CardPicture } from '@/lib/shop/cards'
import { pounds, poundsWithPence } from '@/lib/shop/money'

import type { OrderPictures, OrderPicturesAsk } from './pictures'
import { CONFIRMATION_COPY as COPY, RECEIPT_COPY } from './words'

// W90c: what the confirmation page and the receipt draw, made from the Worker's order read (W89e: contracts/
// order-view.ts) and nothing else. Words only: every figure is the Worker's (Postgres's sums), written the site's one
// way (`pounds`), and the site makes no sum. The cards are the confirmation email's, line for line (server/rules/email/
// compose.ts), in Figma's PurchaseCard (1110:10327). Never a gift card's code: the read holds none (L12).
//
// W92b: the account's order page (Figma Order detail 1061:7769) draws the same cards for every order of the customer's,
// online and at the Paddock, so the cards also hold what a desk order can have (a membership charge, an add-on bought
// on its own, money paid towards a booking another order made), and on that page (`forAccount`) a place's waiver and a
// thing's tag say where it stands now, as the account's booking pages do.
//
// WQ199 (a W92b follow-up): a private hire's booking card has its price as a row of its own, on both pages (the
// confirmation email's card doesn't have it yet).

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
   * (WQ183): a session's is its session type's and a pass's its pass type's, when Sanity has one for it. W126: and a
   * membership's is its plan's.
   */
  pictureOf: { kind: 'product' | 'event' | 'session' | 'pass' | 'plan'; id: string } | null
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

type Address = NonNullable<NonNullable<OrderView['delivery']>['address']>

const addressLine = (address: Address): string => [address.line1, address.line2, address.city, address.postcode].filter((part) => part).join(', ')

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
    { text: addressLine(address), muted: true },
  ]
}

/**
 * W92b (not drawn): a posted thing's lines once it has gone, on the account's order page: how it travelled and where
 * to, with no promise of an email. One handed over at the club has none (its tag says Collected).
 */
function sentLines(delivery: OrderView['delivery']): PurchaseLine[] {
  if (!delivery?.address) return []
  return [
    { text: delivery.method === 'express' ? COPY.express : COPY.standard, muted: true },
    { text: addressLine(delivery.address), muted: true },
  ]
}

const joined = (parts: Array<string | null>): string => parts.filter((part): part is string => Boolean(part)).join(' - ')

/** A place's waiver note: accepted, or where its link went. The account holder's own never names an email. */
const waiverNote = (signed: boolean, email: string | null): string | null => (signed ? COPY.waiverAccepted : email ? COPY.waiverSentTo(email) : null)

/**
 * A place's waiver note on the account's pages (W92a's booking pages; W92b's order page, which Figma draws the same:
 * Order detail 1061:7769), as the frames write them: the account holder's signed "(Waiver accepted)", a guest's
 * "(Waiver signed)"; unsigned before the visit "(Waiting on waiver)"; unsigned after it, where the guest's link went
 * (Event Past) or nothing. `both`: an event place asked for both waivers, which it has signed.
 */
export function accountWaiverNote(place: { holder: boolean; email: string | null }, signed: boolean, ahead: boolean, both: boolean): string | null {
  if (signed) return place.holder ? (both ? ACCOUNT.bothWaiversAccepted : ACCOUNT.waiverAccepted) : both ? ACCOUNT.bothWaiversSigned : ACCOUNT.waiverSigned
  if (ahead) return ACCOUNT.waitingOnWaiver
  return !place.holder && place.email ? ACCOUNT.waiverSentTo(place.email) : null
}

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
 * (products and add-ons bought on their own, then gift cards). A section with no card is not there. `signedIn`: the
 * page read the customer's own order with their login, so each card may link into their account.
 *
 * W92b: `forAccount`, the account's order page (Order detail 1061:7769), which shows the order as it stands now: a
 * place's waiver as the account's booking pages write it ("(Waiting on waiver)" before the visit), "(Ready on arrival)"
 * before the visit only, a product or physical gift card once it has gone "Dispatched" or "Collected" (G19: posted when
 * the order has an address, or the gift card went by post), a pass "Used" or "Expired", and no renewal card on a
 * cancelled membership. The confirmation page and the receipt keep their own words.
 */
export function confirmationSections(order: OrderView, signedIn: boolean, forAccount = false): ConfirmationSection[] {
  const into = (label: string, href: string) => (signedIn ? { label, href } : null)

  const memberships = order.memberships.map((m, index): PurchaseCardView => {
    const card = cardWords(m.renewalCard)
    // W92b: a cancelled membership renews on no card, so the account's order page names none.
    const renews = card && !(forAccount && m.status === 'cancelled')
    return {
      ...NO_EXTRAS,
      key: `membership-${index}`,
      type: 'membership',
      title: m.name,
      tag: m.status === 'cancelled' ? COPY.cancelled : COPY.active,
      meta: joined([COPY.started(yearDayLine(m.startDate)), m.minimumTermMonths ? COPY.minimumTerm(m.minimumTermMonths) : null]),
      rows: [
        { key: 'price', label: COPY.membership, status: null, value: m.billing === 'yearly' ? COPY.aYear(pounds(m.price)) : m.billing === 'monthly' ? COPY.aMonth(pounds(m.price)) : pounds(m.price) },
        ...(renews ? [{ key: 'card', label: COPY.cardForRenewals, status: null, value: card }] : []),
      ],
      lines: [],
      // W126: the plan's picture.
      pictureOf: m.sanityPlanId ? { kind: 'plan', id: m.sanityPlanId } : null,
      account: into(COPY.manageMembership, '/account/membership'),
    }
  })

  // W92b (not drawn): a membership line that sold no membership of its own: what moving a payment date cost, with the
  // date it moved to, or an older sale at the Paddock whose membership isn't on the account.
  const charges = order.membershipCharges.map(
    (c, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `membership-charge-${index}`,
      type: 'membership',
      title: c.name ?? COPY.membership,
      tag: c.refunded ? COPY.refunded : COPY.paid,
      meta: null,
      rows: [{ key: 'charge', label: c.kind === 'payment_date_change' ? COPY.paymentDateChange : c.kind === 'plan_change' ? COPY.changeOfPlan : COPY.membership, status: null, value: pounds(c.price) }],
      lines: c.kind === 'payment_date_change' && c.newPaymentDate ? [{ text: COPY.newPaymentDate(yearDayLine(c.newPaymentDate)), muted: true }] : [],
    })
  )

  const passes = order.passes.map(
    (p, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `pass-${index}`,
      type: 'membership',
      title: p.name,
      // W92b: on the account's page, as the Passes page says it: none left is Used (whatever its date), then Expired.
      tag: forAccount ? (p.sessionsLeft === 0 ? COPY.used : p.expired ? COPY.expired : COPY.active) : COPY.active,
      meta: null,
      rows: [{ key: 'sessions', label: COPY.sessions(p.sessions), status: null, value: pounds(p.price) }],
      lines: [{ text: forAccount && p.expired && p.sessionsLeft > 0 ? COPY.expiredOn(yearDayLine(p.expiryDate)) : COPY.useBy(yearDayLine(p.expiryDate)), muted: true }],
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
        // WQ199: a private hire is priced as a whole, so its price is a row of its own, first ("Private hire £105");
        // its places below carry no figure.
        ...(b.hirePrice !== null ? [{ key: 'private-hire', label: COPY.privateHire, status: null, value: pounds(b.hirePrice) }] : []),
        ...b.seats.map((seat, index): PurchaseRow => {
          const credit = seat.paidBy === 'membership_credit' || seat.paidBy === 'session_pass_credit'
          return {
            key: `seat-${index}`,
            label: seat.holder ? COPY.yourPlace : seat.name,
            status: forAccount ? accountWaiverNote(seat, seat.waiverSigned, b.upcoming, false) : waiverNote(seat.waiverSigned, seat.holder ? null : seat.email),
            value: credit ? COPY.credits(1) : seat.price !== null ? pounds(seat.price) : null,
          }
        }),
        // W92b: a later order's money for a booking another order made (its places are on that order).
        ...(b.paidTowards !== null ? [{ key: 'paid-towards', label: COPY.paidTowards, status: null, value: pounds(b.paidTowards) }] : []),
        ...b.addons
          .filter((addon) => !addon.removed)
          .map(
            (addon, index): PurchaseRow => ({
              key: `addon-${index}`,
              label: `${addon.name} × ${addon.quantity}`,
              status: addon.prepared && (b.upcoming || !forAccount) ? COPY.readyOnArrival : null,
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
          const both = attendee.waiverSigned !== null && attendee.eventWaiverSigned !== null
          return {
            key: `attendee-${index}`,
            label: attendee.holder ? `${COPY.yourPlace}${attendee.priceLevel === 'public' ? '' : COPY.memberPrice}` : attendee.name,
            // W90d4 (WQ178): a place asked for no waiver has no note; one asked is accepted only when all it is asked are.
            status:
              waivers === 'nothing'
                ? null
                : forAccount
                  ? accountWaiverNote(attendee, waivers === 'signed', e.upcoming, both)
                  : waiverNote(waivers === 'signed', attendee.holder ? null : attendee.email),
            value: pounds(attendee.price),
          }
        }),
      lines: [],
      pictureOf: e.sanityEventId ? { kind: 'event', id: e.sanityEventId } : null,
      calendar: e.upcoming ? e.calendar : null,
      account: into(forAccount ? COPY.viewEvent : COPY.viewEventBooking, `/account/events/${encodeURIComponent(e.eventBookingId)}`),
    })
  )

  /** W92b: posted when the order has an address (as the Orders list's status counts it, G19), else handed over. */
  const goneTag = (posted: boolean): string => (posted ? COPY.dispatched : COPY.collected)

  const products = order.products.map(
    (p, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `product-${index}`,
      type: 'merch',
      title: p.name,
      tag: p.refunded ? COPY.refunded : !p.fulfilled ? COPY.preparing : forAccount ? goneTag(Boolean(order.delivery?.address)) : COPY.fulfilled,
      meta: null,
      rows: [{ key: 'line', label: productLine(null, p.size, p.quantity), status: null, value: pounds(p.price) }],
      lines: p.refunded ? [] : forAccount && p.fulfilled ? sentLines(order.delivery) : deliveryLines(order.delivery),
      pictureOf: p.sanityProductId ? { kind: 'product', id: p.sanityProductId } : null,
      product: { size: p.size, quantity: p.quantity },
    })
  )

  // W92b (not drawn): an add-on bought on its own at the Paddock (a smoothie), on no booking: "× 2", its price.
  const addOns = order.standaloneAddOns.map(
    (a, index): PurchaseCardView => ({
      ...NO_EXTRAS,
      key: `add-on-${index}`,
      type: 'merch',
      title: a.name,
      tag: a.refunded ? COPY.refunded : COPY.paid,
      meta: null,
      rows: [{ key: 'line', label: productLine(null, null, a.quantity), status: null, value: pounds(a.price) }],
      lines: [],
    })
  )

  const giftCards = order.giftCards.map((g, index): PurchaseCardView => {
    // Where a digital one went: its recipient's address, else the buyer's own. W92z2: the read gives no email for a
    // customer whose account is closed, so one they sent to themself then names no address (no line).
    const sentTo = g.recipientEmail ?? order.customer.email
    return {
      ...NO_EXTRAS,
      key: `gift-card-${index}`,
      type: 'giftcard',
      title: COPY.giftCard,
      tag: g.refunded ? COPY.refunded : g.format === 'digital' ? COPY.sent : forAccount && g.fulfilled ? goneTag(g.sentBy === 'post') : COPY.preparing,
      meta: null,
      rows: [{ key: 'format', label: g.format === 'digital' ? COPY.digital : COPY.physical, status: null, value: pounds(g.amount) }],
      // Where it went, never its code (L12).
      lines: g.refunded
        ? []
        : g.format === 'digital'
          ? sentTo
            ? [{ text: COPY.sentToRecipient(g.recipientEmail ? g.recipientName : null, sentTo, g.withMessage), muted: false }]
            : []
          : forAccount && g.fulfilled
            ? g.sentBy === 'post'
              ? sentLines(order.delivery)
              : []
            : deliveryLines(order.delivery),
    }
  })

  const visits = [...bookings, ...events]
  const sections: ConfirmationSection[] = [
    { key: 'membership', title: memberships.length + charges.length > 0 ? COPY.yourMembership : COPY.yourPass, cards: [...memberships, ...charges, ...passes] },
    { key: 'bookings', title: COPY.yourBookings(visits.length), cards: visits },
    { key: 'order', title: COPY.yourOrder, cards: [...products, ...addOns, ...giftCards] },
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

/**
 * What took the rest, for "Total paid (Visa •••• 1234)": the card as the website's payment recorded it; W92b, at the
 * Paddock, "Card" (the card reader and the saved card keep no details) or "Cash"; null when the order recorded neither.
 */
export function paidWithWord(order: Pick<OrderView, 'card' | 'paidBy'>): string | null {
  return cardWords(order.card) ?? (order.paidBy === 'card' ? COPY.card : order.paidBy === 'cash' ? COPY.cash : null)
}

/** The totals, in the email's order (Figma draws Subtotal, Session credits, the postage by its method's name, Store credit). */
export function confirmationTotals(order: OrderView): ConfirmationTotals {
  const { totals } = order
  const card = paidWithWord(order)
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

/**
 * W94b (WQ263): the receipt's line under its total, the order's and a membership payment's alike: the VAT the Worker
 * worked out ("Includes VAT at 20%: £7.50"), or, with nothing on it that carries VAT (null), that there is none.
 * WQ265 (Wayne): always with its pence ("£90.00", never "£90"), on this line only.
 */
export const receiptVatLine = (vatIncluded: string | null): string => (vatIncluded === null ? RECEIPT_COPY.noVat : RECEIPT_COPY.vatIncluded(poundsWithPence(vatIncluded)))

/**
 * A card with its picture, once Sanity has answered: a product's (and its colour, which joins its line: "Brown -
 * Medium - × 1"), an event's, (W90d4, WQ183) a session's by its session type and a pass's by its pass type, and (W126)
 * a membership's by its plan. None is the plain box. W92b: the confirmation page's own, shared with the account's order page.
 */
export function picturedCard(card: PurchaseCardView, pictures: OrderPictures): { card: PurchaseCardView; picture: CardPicture | null } {
  if (!card.pictureOf) return { card, picture: null }
  if (card.pictureOf.kind === 'event') return { card, picture: pictures.events[card.pictureOf.id]?.picture ?? null }
  if (card.pictureOf.kind === 'session') return { card, picture: pictures.serviceTypes?.[card.pictureOf.id]?.picture ?? null }
  if (card.pictureOf.kind === 'pass') return { card, picture: pictures.passTypes?.[card.pictureOf.id]?.picture ?? null }
  if (card.pictureOf.kind === 'plan') return { card, picture: pictures.plans?.[card.pictureOf.id]?.picture ?? null }
  const found = pictures.products[card.pictureOf.id]
  const line = card.product && found?.colour ? productLine(found.colour, card.product.size, card.product.quantity) : null
  return { card: line ? { ...card, rows: card.rows.map((row, index) => (index === 0 ? { ...row, label: line } : row)) } : card, picture: found?.picture ?? null }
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
 * (WQ183), a session's and a pass's, by their session type's and pass type's Sanity ids, and (W126) a membership's, by
 * its plan's.
 */
export function pictureAsk(order: OrderView): OrderPicturesAsk {
  const once = (ids: Array<string | null>): string[] => [...new Set(ids.filter((id): id is string => Boolean(id)))]
  return {
    products: once(order.products.map((p) => p.sanityProductId)),
    events: once(order.events.map((e) => e.sanityEventId)),
    serviceTypes: once(order.bookings.map((b) => b.sanityServiceTypeId)),
    passTypes: once(order.passes.map((p) => p.sanityPassTypeId)),
    plans: once(order.memberships.map((m) => m.sanityPlanId)),
  }
}
