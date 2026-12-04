// W92a: the words of the account's Bookings and Events pages and their detail pages, as Figma types them (02 Designs -
// Stage 1: Bookings 1060:7319, 1122:14933, 1180:22205; Events 1061:7347, 1110:13775, 1180:22339; Booking detail
// 1060:7473, 1122:14962; Event booking 1061:7499, 1315:28218; PurchaseCard Summary=yes 1124:10329; BookingDetailCard
// 1175:14282; EmptyState 1183:5955). Label styles show their words in capitals; they are kept here as typed. Words Figma
// doesn't give are marked "Not drawn" and listed in the W92a report for Wayne (WQ139: the lead drafts them, Wayne
// approves on the preview). The Worker's own words (a booking that isn't found) are shown as they come.

import type { AccountPresses } from './presses'

export const ACCOUNT_BOOKINGS_COPY = {
  // --- The two lists.
  bookingsTitle: 'Bookings',
  /**
   * WQ198: the line under Bookings offers only the presses that are built (lib/account/presses.ts): none yet, so no
   * line. Once cancel is (W92f), "Cancel a booking up to 24 hours before it starts." (not drawn: Figma's line without
   * "Move or"); once move is too (W92m), Figma's own.
   */
  bookingsIntro: (built: AccountPresses): string | null =>
    built.cancel ? (built.move ? 'Move or cancel a booking up to 24 hours before it starts.' : 'Cancel a booking up to 24 hours before it starts.') : null,
  eventsTitle: 'Events',
  /** WQ198: Figma's words, its cancel sentence only once cancel is built (W92f). */
  eventsIntro: (built: AccountPresses): string => (built.cancel ? 'Your event bookings. Cancel before each event’s cut-off for store credit.' : 'Your event bookings.'),
  upcomingTab: (count: number): string => `Upcoming (${count})`,
  pastTab: (count: number): string => `Past (${count})`,
  /** Not drawn: what the two tabs choose, for a screen reader. */
  bookingsTabs: 'Bookings to show',
  /** Not drawn: as `bookingsTabs`, on Events. */
  eventsTabs: 'Event bookings to show',
  newBooking: 'New Booking',
  browseEvents: 'Browse New events',

  // --- EmptyState (the Upcoming tab with nothing in it).
  noUpcomingBookings: 'No upcoming bookings',
  bookingsShowHere: 'Sessions you book will show here.',
  bookASession: 'Book a session',
  noUpcomingEvents: 'No upcoming events',
  eventsShowHere: 'Events you book will show here.',
  seeEvents: 'See events',
  /** Not drawn: the Past tab with nothing in it. */
  noPastBookings: 'No past bookings',
  /** Not drawn. */
  pastBookingsShowHere: 'Sessions you’ve been to, and any that are cancelled, will show here.',
  /** Not drawn. */
  noPastEvents: 'No past events',
  /** Not drawn. */
  pastEventsShowHere: 'Events you’ve been to, and any that are cancelled, will show here.',

  // --- A list's card (PurchaseCard, Summary=yes).
  people: 'People',
  waivers: 'Waivers',
  addOns: 'Add-ons',
  paid: 'Paid',
  signedOf: (signed: number, of: number): string => `${signed} of ${of} signed`,
  /** "£18.00 + 1 credit": the places and add-ons paid with credits. */
  credits: (count: number): string => (count === 1 ? '1 credit' : `${count} credits`),
  /** Not drawn (G8): the row of a Payment needed booking that says when it must be paid by. */
  payBy: 'Pay by',
  minutes: (minutes: number): string => `${minutes} min`,
  publicKind: 'Public',
  privateKind: 'Private',
  /** A detail page's line under the title ends with how many: "- 2 people". */
  peopleCount: (count: number): string => (count === 1 ? '1 person' : `${count} people`),
  addToCalendar: 'Add to calendar',
  viewBooking: 'View booking',
  viewEventBooking: 'View event booking',

  // --- Tags (StatusTag).
  upcoming: 'Upcoming',
  past: 'Past',
  /** Not drawn (L-A17: a cancelled booking is under Past, tagged Cancelled; the confirmation's word). */
  cancelled: 'Cancelled',
  /**
   * Not drawn (G8): a booking waiting for a payment. In StatusTag's State=default: State=warning's Text/Error on
   * Surface/Card in Light is 4.13:1 at Label 10, under WCAG AA's 4.5:1 (the a11y check refuses it; W92a report).
   */
  paymentNeeded: 'Payment needed',

  // --- A detail page (BookingDetailCard).
  backToBookings: 'Back to Bookings',
  backToEvents: 'Back to events',
  /** The booking's own words under its time. */
  arrive: 'Arrive 10 minutes early to check in. Bring swimwear and a water bottle. The Paddock, Old Town, Hebden Bridge, HX7 8SW.',
  whosComing: 'Who’s coming',
  addOnsTitle: 'Add-ons',
  payment: 'Payment',
  yourPlace: 'Your place',
  memberPrice: ' - Member price',
  waiverAccepted: '(Waiver accepted)',
  bothWaiversAccepted: '(Both waivers accepted)',
  waiverSigned: '(Waiver signed)',
  /** Not drawn: a guest's place at an event that asks for two waivers, both signed. */
  bothWaiversSigned: '(Both waivers signed)',
  waitingOnWaiver: '(Waiting on waiver)',
  waiverSentTo: (email: string): string => `(Waiver sent to ${email})`,
  /**
   * A place paid with a session credit (a membership's or a pass's): "1 session credit". WQ197: an order's Paid row names
   * those it used after its money ("£18 + 1 session credit"); more than one is not drawn.
   */
  sessionCredits: (count: number): string => (count === 1 ? '1 session credit' : `${count} session credits`),
  /** Not drawn: an add-on paid with the membership's add-on credits; an order's Paid row names them last (WQ197). */
  addOnCredits: (count: number): string => (count === 1 ? '1 add-on credit' : `${count} add-on credits`),
  readyOnArrival: '(Ready on arrival)',
  paidRow: 'Paid',
  orderRow: 'Order',
  viewOrder: 'View Order',
  /**
   * Not drawn: how an order paid, when it wasn't one card the website recorded ("(Store credit and Visa •••• 4444)",
   * "(Cash)"); Figma draws "(Visa •••• 1234)" alone.
   */
  paidWith: { store_credit: 'store credit', gift_card: 'gift card', card: 'card', cash: 'cash' },
  and: ' and ',

  // --- The states Figma doesn't draw (all Not drawn).
  /** A detail page's heading for a screen reader while it is read (the card's title is its heading once it is). */
  booking: 'Booking',
  eventBooking: 'Event booking',
  loadingBookings: 'Loading your bookings',
  loadingEvents: 'Loading your event bookings',
  loadingBooking: 'Loading your booking',
  loadingEventBooking: 'Loading your event booking',
  /** The page couldn't be read (no answer, or one the page can't read). */
  fault: 'We couldn’t load this just now. Please try again.',
  tryAgain: 'Try again',
  /** Only when the Worker gave no words of its own (an address that is no booking's): its own sentence otherwise. */
  bookingNotFound: 'We couldn’t find that booking.',
  eventBookingNotFound: 'We couldn’t find that event booking.',
} as const
