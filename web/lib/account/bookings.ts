import type { CustomerBooking, CustomerBookingDetail, CustomerEventBooking, CustomerEventBookingDetail } from '@/contracts/customer-account'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { accountWaiverNote, attendeeWaivers, cardWords, type PurchaseCardView, type PurchaseRow } from '@/lib/confirmation/order'
import type { OrderPictures, OrderPicturesAsk } from '@/lib/confirmation/pictures'
import { whenLine } from '@/lib/dates'
import type { RichText } from '@/lib/sanity/schemas'
import type { CardPicture } from '@/lib/shop/cards'
import { pounds } from '@/lib/shop/money'

import { SECTION_PAGES } from './sections'
import { ACCOUNT_CANCEL_COPY, ACCOUNT_DETAILS_COPY, ACCOUNT_BOOKINGS_COPY as COPY } from './words'

// W92a: what the account's Bookings and Events pages draw, made from the Worker's customer reads (contracts/customer-
// account.ts) and nothing else. Words only: every figure is the Worker's (Postgres's sums), written the site's one way
// (`pounds`, WQ123), and the site makes no sum. A list's card is Figma's PurchaseCard, Summary=yes (1124:10329); a
// detail page's card is BookingDetailCard (1175:14282) with its DetailRows (1138:10948).
//
// Every date is WQ69's ("08:00 - Thursday 12 November"): the frames that write a year (Booking Past, Event Past, and the
// components' own words) are older than WQ69 (W92a report). The change buttons Figma draws on a detail page (Move,
// Cancel, Add add-ons, Add Guest) and the words that go with them (the cut-off note) are their own slices' (W92f, W92l,
// W92m; Add Guest WQ195): W92f's Cancel and its note are lib/account/cancel.ts's. The lists' intros offer a change only
// once its press is built (WQ198, lib/account/presses.ts). W92e: Resend waiver email and its WaiverNote are
// (`waiverResends`, `waiverNoteWords`); W92z2: the note promises a reminder only where the Worker says one is still to
// come. W92f: a cancelled booking's Payment section ends with what came back (`cameBackRows`).

/** How an order paid, in money: an event booking's payment, and a session booking's less its credits. */
type CustomerPayment = CustomerEventBookingDetail['payments'][number]
/** A session booking's payment: also the credits its order used for the booking (WQ197). */
type BookingPayment = CustomerBookingDetail['payments'][number]

export type AccountTab = 'upcoming' | 'past'

/** The tab a list opens on, from its address (`?tab=past`): a detail page's Back link names it for a past booking. */
export const tabOf = (given: unknown): AccountTab => (given === 'past' ? 'past' : 'upcoming')

const PAST_TAB = '?tab=past'

export const bookingAddress = (bookingId: string): string => `${SECTION_PAGES.bookings.path}/${encodeURIComponent(bookingId)}`
export const eventBookingAddress = (eventBookingId: string): string => `${SECTION_PAGES.events.path}/${encodeURIComponent(eventBookingId)}`
/** View Order: the account's own page of the order (W92b, the same release). */
export const orderAddress = (orderId: string): string => `${SECTION_PAGES.orders.path}/${encodeURIComponent(orderId)}`

/** Whether a figure is more than nothing, asked of its digits: the site does no sums on money. */
export const someMoney = (money: string): boolean => /[1-9]/.test(money)

export const joined = (parts: Array<string | null>): string => parts.filter((part): part is string => Boolean(part)).join(' - ')

const kindOf = (type: CustomerBooking['type']): string | null => (type === 'public' ? COPY.publicKind : type === 'private' ? COPY.privateKind : null)

/** "60 min - Public - Off-Peak": a session's length, kind and band. */
export const sessionKindLine = (booking: Pick<CustomerBooking, 'minutes' | 'type' | 'band'>): string => joined([COPY.minutes(booking.minutes), kindOf(booking.type), booking.band])

/** "£18.00 + 1 credit" (WQ123 writes it "£18 + 1 credit"); "2 credits" with no money; "£0" with neither. */
export function paidWords(paid: { money: string; credits: number }): string {
  if (paid.credits === 0) return pounds(paid.money)
  if (!someMoney(paid.money)) return COPY.credits(paid.credits)
  return `${pounds(paid.money)} + ${COPY.credits(paid.credits)}`
}

const BOOKING_TAGS: Record<CustomerBooking['tag'], string> = {
  upcoming: COPY.upcoming,
  past: COPY.past,
  cancelled: COPY.cancelled,
  payment_needed: COPY.paymentNeeded,
}

const EVENT_TAGS: Record<CustomerEventBooking['tag'], string> = { upcoming: COPY.upcoming, past: COPY.past, cancelled: COPY.cancelled }

/** A visit's card has no lines of words and is no product. */
const NO_EXTRAS: Pick<PurchaseCardView, 'lines' | 'product'> = { lines: [], product: null }

/** "One Towel Hire × 1"; several, one after another ("One Towel Hire × 1, Robe Hire × 2": not drawn). */
const addonWords = (addons: CustomerBooking['addons']): string => addons.map((addon) => `${addon.name} × ${addon.quantity}`).join(', ')

/** Not drawn (G8): when a Payment needed booking must be paid by. */
const payByRow = (payBy: string | null): PurchaseRow[] => (payBy ? [{ key: 'pay-by', label: COPY.payBy, status: null, value: whenLine(payBy) }] : [])

/** A session booking as the Bookings list's card draws it: People, Waivers, Add-ons, Paid. */
export function bookingCard(booking: CustomerBooking): PurchaseCardView {
  return {
    ...NO_EXTRAS,
    key: `booking-${booking.bookingId}`,
    type: 'booking',
    title: booking.name,
    tag: BOOKING_TAGS[booking.tag],
    // "08:00 - Thursday 12 November - 60 min - Public - Off-Peak" (WQ69).
    meta: joined([whenLine(booking.startsAt), sessionKindLine(booking)]),
    rows: [
      { key: 'people', label: COPY.people, status: null, value: String(booking.people) },
      { key: 'waivers', label: COPY.waivers, status: null, value: COPY.signedOf(booking.waivers.signed, booking.waivers.of) },
      // Not drawn: a booking with no add-ons has no Add-ons row.
      ...(booking.addons.length > 0 ? [{ key: 'add-ons', label: COPY.addOns, status: null, value: addonWords(booking.addons) }] : []),
      { key: 'paid', label: COPY.paid, status: null, value: paidWords(booking.paid) },
      ...payByRow(booking.payBy),
    ],
    pictureOf: booking.sanityServiceTypeId ? { kind: 'session', id: booking.sanityServiceTypeId } : null,
    calendar: booking.calendar,
    account: { label: COPY.viewBooking, href: bookingAddress(booking.bookingId) },
  }
}

/** An event booking as the Events list's card draws it: People, Waivers (when any place is asked to sign), Paid. */
export function eventBookingCard(booking: CustomerEventBooking): PurchaseCardView {
  return {
    ...NO_EXTRAS,
    key: `event-${booking.eventBookingId}`,
    type: 'event',
    title: booking.name,
    tag: EVENT_TAGS[booking.tag],
    // "16:00 - Sunday 27 December" (WQ69); an event with no date yet has none.
    meta: booking.startsAt ? whenLine(booking.startsAt) : null,
    rows: [
      { key: 'people', label: COPY.people, status: null, value: String(booking.places) },
      ...(booking.waivers ? [{ key: 'waivers', label: COPY.waivers, status: null, value: COPY.signedOf(booking.waivers.signed, booking.waivers.of) }] : []),
      { key: 'paid', label: COPY.paid, status: null, value: pounds(booking.paid) },
    ],
    pictureOf: booking.sanityEventId ? { kind: 'event', id: booking.sanityEventId } : null,
    calendar: booking.calendar,
    account: { label: COPY.viewEventBooking, href: eventBookingAddress(booking.eventBookingId) },
  }
}

/** What a page asks Sanity for, each id once: its sessions' session types' and its events' pictures (WQ183). */
export function pictureAskOf(items: ReadonlyArray<Pick<PurchaseCardView, 'pictureOf'>>): OrderPicturesAsk {
  const of = (kind: 'session' | 'event'): string[] => [...new Set(items.flatMap((item) => (item.pictureOf?.kind === kind ? [item.pictureOf.id] : [])))]
  return { products: [], events: of('event'), serviceTypes: of('session'), passTypes: [], plans: [] }
}

/** A card's picture, once Sanity has answered: a session's is its session type's, an event's its own; none is the plain box. */
export function pictureFor(pictureOf: PurchaseCardView['pictureOf'], pictures: OrderPictures): CardPicture | null {
  if (pictureOf?.kind === 'session') return pictures.serviceTypes?.[pictureOf.id]?.picture ?? null
  if (pictureOf?.kind === 'event') return pictures.events[pictureOf.id]?.picture ?? null
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// The detail pages

/** Figma's DetailRow: a name, a muted note straight after it (in brackets), the figure at the right. */
export type DetailRowView = { key: string; label: string; status: string | null; value: string | null }

export type DetailSectionView = { key: 'people' | 'addons' | 'payment'; title: string; rows: DetailRowView[] }

/**
 * W92e: a guest whose waiver email can be sent again (the Worker's `resendWaiver`: still to sign, with an email, the
 * booking or event still to come and not cancelled): a session guest's place (`guest`) or an event's (`attendee`),
 * with the first name the WaiverNote and the toast give them ("Jim"). W92z2 (the W92z audit's N-screens 1): `reminder`
 * is whether a booking reminder is still to be written for them (the Worker's `reminderToCome`, by the reminder queue's
 * own conditions): the WaiverNote promises one only then.
 */
export type WaiverResendView = { kind: 'guest' | 'attendee'; id: string; firstName: string; reminder: boolean }

export type BookingDetailView = {
  type: 'booking' | 'event'
  title: string
  tag: string
  /** "08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people". */
  meta: string
  /** The words under it: a booking's arrival words; an event's own first paragraph (Sanity); none for a cancelled booking. */
  body: string | null
  sections: DetailSectionView[]
  pictureOf: PurchaseCardView['pictureOf']
  /** Add to calendar's facts: upcoming only. */
  calendar: CalendarFacts | null
  /** View Order: the order that made the booking (its first payment); null when no order paid for it. */
  order: string | null
  /** Back to its list, on the tab it is listed under. */
  back: string
  /** W92e: the guests under Who's coming whose waiver email can be sent again, in the order they are listed. */
  waiverResends: WaiverResendView[]
}

/** "Jim Test" is "Jim" (the WaiverNote's and the toast's word for a guest); a name of one word is itself. */
export const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? name

/**
 * The WaiverNote over Resend waiver email (Figma: "We’ll remind Jim before your session. If he hasn’t signed by then,
 * he can sign when he arrives."; an event's "before the event"), with G18's "they", its guests named as a list is
 * ("Jim", "Jim and Ann", "Jim, Ann and Sam"). W92z2 (N-screens 1): its first sentence only when a reminder is still to
 * come for every guest it names (the Worker says so place by place: none for a guest added inside the 24 hours, an
 * address that asked for none or whose own account has Booking reminders off, the booker's own address, or a booking
 * no reminder is owed on); with one of them without, the sentence that promises nothing, for them all
 * (lib/account/words.ts).
 */
export function waiverNoteWords(resends: WaiverResendView[], event: boolean): string {
  const reminders = resends.length > 0 && resends.every((resend) => resend.reminder)
  return ACCOUNT_DETAILS_COPY.waiverNote(listed(resends.map((resend) => resend.firstName)), resends.length > 1, event, reminders)
}

/** The press under the WaiverNote: "Resend waiver email" (drawn); with more than one guest to sign, one each, named (not drawn). */
export const resendWaiverWords = (resend: WaiverResendView, many: boolean): string => (many ? ACCOUNT_DETAILS_COPY.resendWaiverTo(resend.firstName) : ACCOUNT_DETAILS_COPY.resendWaiver)

/** "store credit", "store credit and gift card", "store credit, gift card and Visa •••• 4444"; W92f: "Jim and Ann". */
export function listed(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')}${COPY.and}${parts[parts.length - 1]}`
}

/** "(Visa •••• 1234)" as Figma draws it; "(Store credit and Visa •••• 4444)", "(Cash)" (not drawn); none when nothing was paid. */
export function paidWithWords(payment: Pick<CustomerPayment, 'paidWith' | 'card'>): string | null {
  const parts = payment.paidWith.map((way) => (way === 'card' ? (cardWords(payment.card) ?? COPY.paidWith.card) : COPY.paidWith[way]))
  const words = listed(parts)
  return words ? `(${words.charAt(0).toUpperCase()}${words.slice(1)})` : null
}

/**
 * WQ197: what one order paid for a session booking, its money then the credits it used: "£18", "1 session credit" (it
 * took no money), "£18 + 1 session credit"; add-on credits last ("£23 + 2 add-on credits": not drawn); "£0" when it took
 * neither.
 */
export function orderPaidWords(payment: Pick<BookingPayment, 'amount' | 'sessionCredits' | 'addOnCredits'>): string {
  const credits = [
    ...(payment.sessionCredits > 0 ? [COPY.sessionCredits(payment.sessionCredits)] : []),
    ...(payment.addOnCredits > 0 ? [COPY.addOnCredits(payment.addOnCredits)] : []),
  ]
  if (credits.length === 0) return pounds(payment.amount)
  return [...(someMoney(payment.amount) ? [pounds(payment.amount)] : []), ...credits].join(' + ')
}

/**
 * The Payment section: the order that paid for the booking, "Paid (Visa •••• 1234) £18 + 1 session credit" then "Order
 * PAD-10482" (an event booking's several the same way, oldest first: not drawn; a session booking's are `ordersRows`);
 * `paidOf` words each order's part. A booking no order paid for (one made at the Paddock and settled there) has one Paid
 * row, `none` (its list card's words). A Payment needed booking's pay-by comes first (G8, not drawn). W92lmn: a payment
 * that wrote no order has its Paid row alone.
 */
function paymentRows<Payment extends Pick<CustomerPayment, 'paidWith' | 'card'> & { orderNumber: string | null }>(
  payments: Payment[],
  paidOf: (payment: Payment) => string,
  none: string,
  payBy: string | null
): DetailRowView[] {
  const rows: DetailRowView[] =
    payments.length === 0
      ? [{ key: 'paid', label: COPY.paidRow, status: null, value: none }]
      : payments.flatMap((payment, index) => [
          { key: `paid-${index}`, label: COPY.paidRow, status: paidWithWords(payment), value: paidOf(payment) },
          ...(payment.orderNumber === null ? [] : [{ key: `order-${index}`, label: COPY.orderRow, status: null, value: payment.orderNumber }]),
        ])
  return [...payByRow(payBy), ...rows]
}

/**
 * W92l (the booking after add-ons were added online, 1399:34549): a session booking more than one order paid for has a row
 * for each, oldest first, "Order PAD-10482 (Visa •••• 1234) £18 + 1 session credit" and "Order PAD-10519 - Add-ons £15"
 * (one that paid for add-ons alone), then "Total paid": what those orders come to together, the Worker's own sum
 * (`paidInAll`). "(Card)" alone, which is all that is known of a card typed on the website, says nothing there and is left
 * out, as Figma has it. W92lmn (not drawn): a change paid for with nothing on a card wrote no order, so its row says what
 * it was for instead, "Booking moved (Store credit) £5.50".
 */
function ordersRows(booking: CustomerBookingDetail): DetailRowView[] {
  const howPaid = (payment: BookingPayment): string | null => {
    const cardAlone = payment.paidWith.length === 1 && payment.paidWith[0] === 'card' && cardWords(payment.card) === null
    return cardAlone ? null : paidWithWords(payment)
  }
  return [
    ...payByRow(booking.payBy),
    ...booking.payments.map((payment, index) => ({
      key: `order-${index}`,
      label: payment.orderNumber === null ? COPY.paidWithoutOrder[payment.change ?? 'payment'] : COPY.orderOf(payment.orderNumber, payment.addOnsOnly),
      status: howPaid(payment),
      value: orderPaidWords(payment),
    })),
    { key: 'total', label: COPY.totalPaid, status: null, value: orderPaidWords(booking.paidInAll) },
  ]
}

/**
 * W92f (the W92a report's 9, "refunds aren't shown"; not drawn): a cancelled booking's Payment section ends with what
 * came back with its cancel, in the Cancel booking popup's words: "Added to your store credit £25", "Session credit
 * Returned", and the add-on credits given back. Money back to a card isn't among them (the Worker's `cameBack` doesn't
 * give it: the brief's "store credit and credits").
 */
function cameBackRows(cameBack: { storeCredit: string | null; credit?: string | null; addOnCredits?: number } | null): DetailRowView[] {
  if (!cameBack) return []
  return [
    ...(cameBack.storeCredit !== null && someMoney(cameBack.storeCredit)
      ? [{ key: 'came-back-store-credit', label: ACCOUNT_CANCEL_COPY.addedToStoreCredit, status: null, value: pounds(cameBack.storeCredit) }]
      : []),
    ...(cameBack.credit ? [{ key: 'came-back-credit', label: ACCOUNT_CANCEL_COPY.sessionCredit, status: null, value: ACCOUNT_CANCEL_COPY.returned }] : []),
    ...((cameBack.addOnCredits ?? 0) > 0 ? [{ key: 'came-back-add-on-credits', label: ACCOUNT_CANCEL_COPY.addOnCredits, status: null, value: ACCOUNT_CANCEL_COPY.returned }] : []),
  ]
}

/**
 * W92lmn (not drawn): what moving the booking to a cheaper session put on their store credit, in the cancel's words, with
 * where it came from: a booking cancelled after a move has a row for each.
 */
function movedBackRow(back: string | null): DetailRowView[] {
  if (back === null || !someMoney(back)) return []
  return [{ key: 'moved-back', label: ACCOUNT_CANCEL_COPY.addedToStoreCredit, status: COPY.fromAMove, value: pounds(back) }]
}

/**
 * A place's waiver note, as the frames draw them (lib/confirmation/order.ts, `accountWaiverNote`; W92b's order page
 * writes them the same): the account holder's signed "(Waiver accepted)", a guest's "(Waiver signed)"; unsigned before
 * the visit "(Waiting on waiver)"; unsigned after it, where the guest's link went (Event Past) or nothing.
 */
const waiverNote = accountWaiverNote

const backTo = (list: string, ahead: boolean): string => (ahead ? list : `${list}${PAST_TAB}`)

/**
 * One session booking's page (Booking detail, Upcoming 1060:7473 and Past 1122:14962). W92l: `offersAddOns`, the page
 * draws Add Add-on, whose section is then there with nothing in it yet (not drawn).
 */
export function bookingDetail(booking: CustomerBookingDetail, offersAddOns = false): BookingDetailView {
  const ahead = booking.tag === 'upcoming' || booking.tag === 'payment_needed'
  const people: DetailRowView[] = booking.places.map((place, index) => {
    const credit = place.paidBy === 'membership_credit' || place.paidBy === 'session_pass_credit'
    return {
      key: `place-${index}`,
      label: place.holder ? COPY.yourPlace : place.name,
      // W92fg2 (WQ219, not drawn): a cancelled booking's places say nothing of waivers, only who and what it cost.
      status: booking.tag === 'cancelled' ? null : waiverNote(place, place.waiverSigned, ahead, false),
      value: credit ? COPY.sessionCredits(1) : place.price !== null ? pounds(place.price) : null,
    }
  })
  const addons: DetailRowView[] = booking.addons.map((addon, index) => ({
    key: `addon-${index}`,
    label: `${addon.name} × ${addon.quantity}`,
    // Upcoming only: the past frame's add-on row has no note.
    status: ahead && addon.ready ? COPY.readyOnArrival : null,
    value: addon.credit ? COPY.addOnCredits(addon.quantity) : pounds(addon.price),
  }))
  // The order that made the booking: the first payment that wrote one.
  const first = booking.payments.find((payment) => payment.orderId !== null)?.orderId
  const paid = booking.payments.length > 1 ? ordersRows(booking) : paymentRows(booking.payments, orderPaidWords, paidWords(booking.paid), booking.payBy)
  return {
    type: 'booking',
    title: booking.name,
    tag: BOOKING_TAGS[booking.tag],
    meta: joined([whenLine(booking.startsAt), sessionKindLine(booking), COPY.peopleCount(booking.people)]),
    // Not drawn: a cancelled booking has no arrival words.
    body: booking.tag === 'cancelled' ? null : COPY.arrive,
    sections: [
      { key: 'people', title: COPY.whosComing, rows: people },
      // Not drawn: a booking with no add-ons has no Add-ons section, but for its Add Add-on button (W92l).
      ...(addons.length > 0 || offersAddOns ? [{ key: 'addons' as const, title: COPY.addOnsTitle, rows: addons }] : []),
      { key: 'payment', title: COPY.payment, rows: [...paid, ...movedBackRow(booking.storeCreditBack), ...cameBackRows(booking.cameBack)] },
    ],
    pictureOf: booking.sanityServiceTypeId ? { kind: 'session', id: booking.sanityServiceTypeId } : null,
    calendar: booking.calendar,
    order: first ? orderAddress(first) : null,
    back: backTo(SECTION_PAGES.bookings.path, ahead),
    waiverResends: booking.places
      .filter((place) => place.resendWaiver && !place.holder)
      .map((place) => ({ kind: 'guest', id: place.guestId, firstName: firstNameOf(place.name), reminder: place.reminderToCome })),
  }
}

/**
 * One event booking's page (Event booking, Upcoming 1061:7499 and Past 1315:28218). `intro`: the event's own words
 * under its time, the first paragraph of its Sanity description (Figma draws the event's own words there).
 */
export function eventBookingDetail(booking: CustomerEventBookingDetail, intro: string | null): BookingDetailView {
  const ahead = booking.tag === 'upcoming'
  const people: DetailRowView[] = booking.attendees.map((attendee, index) => {
    const waivers = attendeeWaivers(attendee)
    return {
      key: `attendee-${index}`,
      label: attendee.holder ? `${COPY.yourPlace}${attendee.priceLevel === 'public' ? '' : COPY.memberPrice}` : attendee.name,
      // W90d4 (WQ178): a place asked for no waiver has no note; one asked is signed only when all it is asked are.
      // W92fg2 (WQ219, not drawn): a cancelled booking's places (the club calling the event off too) have none.
      status:
        booking.tag === 'cancelled' || waivers === 'nothing' ? null : waiverNote(attendee, waivers === 'signed', ahead, attendee.waiverSigned !== null && attendee.eventWaiverSigned !== null),
      value: pounds(attendee.price),
    }
  })
  const first = booking.payments[0]
  return {
    type: 'event',
    title: booking.name,
    tag: EVENT_TAGS[booking.tag],
    // "16:00 - Sunday 27 December - 2 people".
    meta: joined([booking.startsAt ? whenLine(booking.startsAt) : null, COPY.peopleCount(booking.places)]),
    body: intro,
    sections: [
      { key: 'people', title: COPY.whosComing, rows: people },
      // Money only: no credit pays for an event (WQ197).
      { key: 'payment', title: COPY.payment, rows: [...paymentRows(booking.payments, (payment) => pounds(payment.amount), pounds(booking.paid), null), ...cameBackRows(booking.cameBack)] },
    ],
    pictureOf: booking.sanityEventId ? { kind: 'event', id: booking.sanityEventId } : null,
    calendar: booking.calendar,
    order: first ? orderAddress(first.orderId) : null,
    back: backTo(SECTION_PAGES.events.path, ahead),
    waiverResends: booking.attendees
      .filter((attendee) => attendee.resendWaiver && !attendee.holder)
      .map((attendee) => ({ kind: 'attendee', id: attendee.attendeeId, firstName: firstNameOf(attendee.name), reminder: attendee.reminderToCome })),
  }
}

/** An event's own words for its booking's page: the first paragraph of its description (not a bullet), in one line. */
export function firstParagraph(description: RichText): string | null {
  const block = description.find((one) => one.listItem === null)
  const text = block ? block.children.map((span) => span.text).join('').replace(/\s+/g, ' ').trim() : ''
  return text || null
}
