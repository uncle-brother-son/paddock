// W92a: the words of the account's Bookings and Events pages and their detail pages, as Figma types them (02 Designs -
// Stage 1: Bookings 1060:7319, 1122:14933, 1180:22205; Events 1061:7347, 1110:13775, 1180:22339; Booking detail
// 1060:7473, 1122:14962; Event booking 1061:7499, 1315:28218; PurchaseCard Summary=yes 1124:10329; BookingDetailCard
// 1175:14282; EmptyState 1183:5955). Label styles show their words in capitals; they are kept here as typed. Words Figma
// doesn't give are marked "Not drawn" and listed in the W92a report for Wayne (WQ139: the lead drafts them, Wayne
// approves on the preview). The Worker's own words (a booking that isn't found) are shown as they come.

import { INFO_NOTES } from '@/lib/checkout/words'

import type { AccountPresses } from './presses'

export const ACCOUNT_BOOKINGS_COPY = {
  // --- The two lists.
  bookingsTitle: 'Bookings',
  /**
   * WQ198: the line under Bookings offers only the presses that are built (lib/account/presses.ts). With cancel (W92f),
   * "Cancel a booking up to 24 hours before it starts." (not drawn: Figma's line without "Move or"); once move is too
   * (W92m), Figma's own.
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
  /**
   * W92l (1399:34549): a booking more than one order paid for has a row for each, and what they come to together: "Order
   * PAD-10482", "Order PAD-10519 - Add-ons" (an order for add-ons alone), "Total paid".
   */
  orderOf: (orderNumber: string, addOnsOnly: boolean): string => (addOnsOnly ? `Order ${orderNumber} - Add-ons` : `Order ${orderNumber}`),
  totalPaid: 'Total paid',
  /**
   * Not drawn (W92lmn): a payment that wrote no order (a move, or a Payment needed booking, paid for with nothing on a card)
   * says what it was for in the order's place: "Booking moved (Store credit) £5.50".
   */
  paidWithoutOrder: { move: 'Booking moved', payment: 'Booking paid for' },
  /** Not drawn (W92lmn): beside what a cheaper session gave back: "Added to your store credit (Booking moved) £5.50". */
  fromAMove: '(Booking moved)',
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

/**
 * W92f: cancelling online, as Figma types it (02 Designs - Stage 1: Cancel booking 1135:10658, on a phone 1177:20436,
 * over its page 1135:10963; the detail cards' buttons and notes, 1060:7473 and 1061:7499; the toasts on a phone,
 * 1180:24451). The event's popup isn't drawn (G9; WQ196: the session popup's layout with the event's words). Words
 * Figma doesn't give are marked "Not drawn" and listed in the W92f report (WQ139: the lead drafts them, Wayne approves
 * on the preview). A refusal is the Worker's own words (server/rules/customer/cancel-words.ts), shown as they come.
 * Money is written as WQ123 has it everywhere ("£18", where Figma types "£18.00").
 */
export const ACCOUNT_CANCEL_COPY = {
  // --- The detail cards' buttons (Button Type=secondary, Big=No), as typed.
  cancelBooking: 'Cancel Booking',
  cancelEventBooking: 'Cancel event booking',
  /**
   * The note under a booking's buttons (CardFooter). Drawn: "You can move or cancel until 08:00 on Wednesday 11 November,
   * 24 hours before your session. You can add add-ons until 06:00 on Thursday 12 November." W92m: where a move isn't
   * offered (a private session), not drawn, the cancel's words alone. W92l: its second sentence is the add-ons' own
   * (ACCOUNT_BOOKING_CHANGE_COPY.addOnsUntil).
   */
  bookingNote: (until: string, move: boolean): string => `You can ${move ? 'move or cancel' : 'cancel'} until ${until}, 24 hours before your session.`,
  /**
   * The note under an event booking's buttons. Drawn: "You can cancel until 16:00 on Friday 25 December, 48 hours before
   * the event. £45.00 will be added to your store credit." Not drawn: a cut-off that is no whole number of hours before
   * the event (its start, when it has none: Q43) says when alone; nothing to give back, no second sentence.
   */
  eventNote: (until: string, hours: number | null, storeCredit: string | null): string =>
    [
      hours === null ? `You can cancel until ${until}.` : `You can cancel until ${until}, ${hours === 1 ? '1 hour' : `${hours} hours`} before the event.`,
      ...(storeCredit ? [`${storeCredit} will be added to your store credit.`] : []),
    ].join(' '),
  /**
   * W92fg2 (WQ218), not drawn: the note in the same place once cancelling online has closed and nothing else stops it
   * (the Worker's `cancelClosed`): less than 24 hours to go, or the event's cut-off passed. `link` ("contact us") goes
   * to the Contact page (`contactAddress`), the words around it as written.
   */
  bookingClosedNote: {
    before: 'It’s less than 24 hours until your session, so it can no longer be cancelled online. Please ',
    link: 'contact us',
    after: ' if you need help.',
  },
  eventClosedNote: {
    before: 'The cut-off for cancelling has passed, so this booking can no longer be cancelled online. Please ',
    link: 'contact us',
    after: ' if you need help.',
  },
  /** Where "contact us" goes: the site's Contact page (Sanity's page "contact"). */
  contactAddress: '/contact',

  // --- The popup (Cancel booking 1135:10658).
  title: 'Cancel booking',
  /** ModalHeader's Close (Label 12 shows it in capitals). */
  close: 'Close',
  /** Not drawn (G9): the event popup's title, its button's words. */
  eventTitle: 'Cancel event booking',
  /** "Cancel Contrast Therapy at 08:00 on Thursday 12 November for 2 people?"; an event's the same way (not drawn). */
  question: (name: string, at: string | null, people: string): string => (at ? `Cancel ${name} at ${at} for ${people}?` : `Cancel ${name} for ${people}?`),
  addedToStoreCredit: 'Added to your store credit',
  sessionCredit: 'Session credit',
  returned: 'Returned',
  /** Not drawn: a cancelled booking's add-on credits given back (its Payment section; the popup names none). */
  addOnCredits: 'Add-on credits',
  /** Not drawn: the session credit the booking used can't be used again (W92f's quote says so). */
  notReturned: 'Not returned',
  storeCreditNote: 'Store credit never expires and can be used on anything at checkout.',
  /** "We’ll let Jim know the booking is cancelled."; two or more (not drawn) named as a list is ("Jim and Ann"). */
  letThemKnow: (names: string): string => `We’ll let ${names} know the booking is cancelled.`,
  /** Not drawn: why the session credit isn't returned. */
  membershipCreditLost: 'The month your session credit came from has ended, so it can’t be used again.',
  /** Not drawn. */
  passCreditLost: 'The pass your session came from has expired, so the session can’t be used again.',
  confirm: 'Cancel booking',
  /** Not drawn (G9): the event popup's. */
  confirmEvent: 'Cancel event booking',
  keep: 'Keep booking',

  // --- The popup's states Figma doesn't draw (all Not drawn).
  /** For a screen reader while the quote is read (the loading ring shows it). */
  checking: 'Checking what you’d get back',
  /** For a screen reader while the cancel is on its way (the button's loading ring shows it). */
  cancelling: 'Cancelling your booking',
  /** The quote couldn't be read. */
  noQuote: 'We couldn’t check this booking just now. Please try again.',
  tryAgain: 'Try again',
  /** The cancel got no answer (sent again, it keeps its key: the Worker answers what it did, never a second cancel). */
  noAnswer: 'We couldn’t confirm the cancel just now. Please try again.',

  // --- Toasts (Toast 1241:27194, on the phone sheet 1180:24451: 1180:24472, "Booking cancelled. £18.00 added to your
  // store credit").
  bookingCancelled: 'Booking cancelled',
  /** Not drawn. */
  eventBookingCancelled: 'Event booking cancelled',
  /** "… £18 added to your store credit". */
  storeCreditAdded: (money: string): string => `${money} added to your store credit`,
  /** Not drawn: no store credit came back, but the session credit is back to use. */
  creditBack: 'Your session credit is back',
} as const

/**
 * W92b: the words of the account's Orders and an order's page, as Figma types them (02 Designs - Stage 1: Orders
 * 1061:7629, on a phone 1090:18914; Order detail 1061:7769, on a phone 1110:12333; OrderCard 1175:14716). The cards on
 * an order's page are the confirmation's (lib/confirmation/words.ts). Words Figma doesn't give are marked "Not drawn"
 * and listed in the W92b report (WQ139: the lead drafts them, Wayne approves on the preview).
 */
export const ACCOUNT_ORDERS_COPY = {
  ordersTitle: 'Orders',
  /** "Orders (4)": how many orders the list holds. */
  ordersHeading: (count: number): string => `Orders (${count})`,
  ordersIntro: 'Everything you’ve bought online or at The Paddock.',
  /** "Order number: PAD-10482", the card's title and the order page's heading. */
  orderTitle: (orderNumber: string): string => `Order number: ${orderNumber}`,
  /** "Tuesday 10 November 2026 - Online", "Wednesday 28 October 2026 - At The Paddock". */
  online: 'Online',
  atThePaddock: 'At The Paddock',
  /** "4 items": the lines listed under it. */
  items: (count: number): string => (count === 1 ? '1 item' : `${count} items`),
  viewOrder: 'View order',
  /**
   * G19, an order's StatusTag: Paid, Dispatched and Refunded are drawn; Part refunded, Preparing and Collected are the
   * lead's drafts. (Ready to collect, also drafted, is never said: nothing records that a thing is ready.)
   */
  status: { paid: 'Paid', part_refunded: 'Part refunded', refunded: 'Refunded', preparing: 'Preparing', dispatched: 'Dispatched', collected: 'Collected' },

  // --- A line of an order's card: "Contrast Therapy (2 people)", "Gift card £60", "Core - 4 Sessions membership - first month".
  people: (count: number): string => (count === 1 ? '1 person' : `${count} people`),
  giftCard: 'Gift card',
  membership: 'membership',
  /** A membership's line with no plan named (an older sale at the Paddock). Not drawn. */
  aMembership: 'Membership',
  firstMonth: 'first month',
  /** Not drawn: a yearly membership's first payment is its year. */
  firstYear: 'first year',
  /** Not drawn: the charge for moving a membership's payment date. */
  paymentDateChange: 'payment date change',
  /** Not drawn: "Membership payment date change", with no plan named. */
  aPaymentDateChange: 'Membership payment date change',
  /** Not drawn (W96): the difference paid to move to a dearer plan; and with no plan named. */
  changeOfPlanTo: (name: string): string => `Change of plan to ${name}`,
  aChangeOfPlan: 'Change of plan',
  /** Not drawn: money a later order paid towards a booking another order made ("Payment towards Contrast Therapy"). */
  paymentTowards: (name: string): string => `Payment towards ${name}`,

  // --- An order's page.
  backToOrders: 'Back to orders',

  // --- The states Figma doesn't draw (all Not drawn).
  /** The order page's heading for a screen reader while it is read (the order number is its heading once it is). */
  order: 'Order',
  loadingOrders: 'Loading your orders',
  loadingOrder: 'Loading your order',
  /** Only when the Worker gave no words of its own (an address that is no order's): its own sentence otherwise. */
  orderNotFound: 'We couldn’t find that order.',
  noOrders: 'No orders yet',
  ordersShowHere: 'Everything you buy online or at The Paddock will show here.',
} as const

/**
 * W92b: the words of the account's Passes and Store credit, as Figma types them (Passes 1089:15849, on a phone
 * 1090:16226; Store credit 1062:7815, on a phone 1089:15605). Not drawn: marked.
 */
export const ACCOUNT_MONEY_COPY = {
  // --- Passes.
  /** The section's name (the menu's, the browser tab's). */
  passes: 'Passes',
  passesTitle: 'Session passes',
  /** Which sessions a pass is for: All-Access is drawn; Core is the Session Pass cards' own words (lib/memberships/cards.ts). */
  levelWords: { all_access: 'Used for all session types', core: 'Used for Off-Peak and Core times' },
  /** "Bought 12 October 2026 - Expires 12 January 2027". */
  bought: (day: string): string => `Bought ${day}`,
  expires: (day: string): string => `Expires ${day}`,
  /** "3 of 5 left". */
  left: (left: number, of: number): string => `${left} of ${of} left`,
  usedUp: (day: string): string => `Used up ${day}`,
  used: 'Used',
  /** Not drawn: a pass with sessions left whose expiry day has gone by. */
  expired: 'Expired',
  expiredOn: (day: string): string => `Expired ${day}`,
  buyAPass: 'Buy a pass',
  /** Not drawn. */
  loadingPasses: 'Loading your session passes',
  noPasses: 'No session passes',
  passesShowHere: 'Session passes you buy will show here.',

  // --- Store credit.
  storeCreditTitle: 'Store credit',
  balance: 'Balance',
  history: 'History',
  canBeUsed: 'Store credit can be used at checkout.',
  /** "Used on order PAD-10482". */
  usedOnOrder: (orderNumber: string): string => `Used on order ${orderNumber}`,
  /** Not drawn: spent at the Paddock on a booking, which writes no order of its own (Q36): "Used on booking (Contrast Therapy, 6 October)". */
  usedOnBooking: (booking: string): string => `Used on ${booking}`,
  /** Not drawn: spent, with nothing it can name. */
  spent: 'Used',
  /** "Refund for order PAD-10210". */
  refundForOrder: (orderNumber: string): string => `Refund for order ${orderNumber}`,
  /** Not drawn: money back for a booking that stayed (a guest removed, a cheaper move): "Refund for booking (…)". */
  refundForBooking: (booking: string): string => `Refund for ${booking}`,
  /** Not drawn. */
  refund: 'Refund',
  /** "Booking cancelled (Contrast Therapy, 9 October)"; with nothing to name, not drawn: "Booking cancelled". */
  bookingCancelled: (booking: string | null): string => (booking ? `Booking cancelled (${booking})` : 'Booking cancelled'),
  /** Not drawn. */
  eventBookingCancelled: (booking: string | null): string => (booking ? `Event booking cancelled (${booking})` : 'Event booking cancelled'),
  /** "Contrast Therapy, 9 October": what a line names, inside its brackets. */
  bookingWords: (name: string, day: string | null): string => (day ? `${name}, ${day}` : name),
  /** Not drawn: a booking named inside a line, "booking (Contrast Therapy, 6 October)", "event booking (Aufguss, 27 December)". */
  aBooking: (kind: 'session' | 'event', words: string): string => `${kind === 'event' ? 'event booking' : 'booking'} (${words})`,
  addedByThePaddock: 'Added by The Paddock',
  /** Not drawn. */
  takenOffByThePaddock: 'Taken off by The Paddock',
  /** Not drawn: given back because the payment it went towards wasn't completed. */
  returned: 'Returned: a payment wasn’t completed',
  /** Not drawn: a gift card's balance moved to store credit, by the last four of its code only (L12). */
  giftCardMoved: (last4: string | null): string => (last4 ? `Gift card •••• ${last4} moved to store credit` : 'Gift card moved to store credit'),
  /** Not drawn. */
  loadingStoreCredit: 'Loading your store credit',
} as const

/**
 * W92c: the words of the account's Membership page, as Figma types them (02 Designs - Stage 1: Membership 1062:7645,
 * on a phone 1090:16369; Ended 1185:24289, 1185:24428; MembershipCard 1104:19510 and its seven states). Words Figma
 * doesn't give are marked "Not drawn" and listed in the W92c report (WQ139: the lead drafts them, Wayne approves on the
 * preview).
 */
export const ACCOUNT_MEMBERSHIP_COPY = {
  /** The section's name (the menu's, the browser tab's). */
  membership: 'Membership',
  title: 'Your membership',
  /** Not drawn: more than one membership on the page. */
  titleMany: 'Your memberships',
  /** The card's title: the plan's name and how it is paid ("Core - 4 Sessions - Monthly"). */
  monthly: 'Monthly',
  /** Not drawn. */
  yearly: 'Yearly',

  // --- The title's StatusTag.
  active: 'Active',
  paymentFailed: 'Payment failed',
  /** W111, not drawn: one from Wix past its day with no card, so nothing was tried. */
  cardNeeded: 'Card needed',
  /** "Ends 12 November". */
  ends: (day: string): string => `Ends ${day}`,
  ended: 'Ended',
  /** "Credits reset on 12 November 2026", under the title. */
  creditsReset: (day: string): string => `Credits reset on ${day}`,

  // --- A failed payment (G7, WQ194: only the next try, read from Stripe).
  /** "We couldn’t take £45 on 12 November." */
  couldntTake: (amount: string, day: string): string => `We couldn’t take ${amount} on ${day}.`,
  /** Not drawn: no figure, or no day, to give. */
  couldntTakeAmount: (amount: string): string => `We couldn’t take ${amount}.`,
  couldntTakeOn: (day: string): string => `We couldn’t take your payment on ${day}.`,
  couldntTakePayment: 'We couldn’t take your payment.',
  /** WQ194: "We’ll try again on 13 November." (Figma's "on 13, 14 and 15 November", one day only). */
  tryAgainOn: (day: string): string => `We’ll try again on ${day}.`,
  /** Not drawn (WQ194): Stripe won't try again, so the membership is about to end. */
  lastTry: 'That was our last try, so your membership is about to end.',
  /** Only once Update card is built (W92h; lib/account/presses.ts). */
  updateToKeep: 'Update your card to keep your membership.',
  /** WQ230 (W92i3): in its place when no card is saved (there is none to update; the button beside it reads "Add card"). Not drawn. */
  addToKeep: 'Add a card to keep your membership.',
  /** W110, not drawn (draft for Wayne): a membership from Wix with no card here yet. "£59 a month", "30 December 2026". */
  waitingForCard: (amount: string | null, day: string): string => `Add a card before ${day} to keep your membership.${amount ? ` We’ll take ${amount} from it that day, and nothing before.` : ''}`,
  /**
   * W110b, not drawn (placeholders: the lead gives the final words): its payment day has come with no card, and no payment was
   * ever tried here. The last day a card keeps it ("22 December 2026"), or none while its three days haven’t started.
   */
  stillNeedCard: (by: string | null): string => `We still need a card for your membership. Add one ${by ? `by ${by} ` : ''}to keep it.`,
  /** W110, not drawn: the card was added, and the payment provider hasn’t answered yet. */
  settingUpCard: 'We’re setting up your card with our payment provider. There’s nothing more you need to do.',
  /** "1 booking needs paying by 10:00 - Monday 14 November." (W92e2: the moment, as the Dashboard's items give it.) */
  bookingsToPay: (count: number, when: string | null): string => `${count === 1 ? '1 booking needs' : `${count} bookings need`} paying${when ? ` by ${when}` : ''}.`,

  // --- Credits.
  sessionCredits: 'Session credits',
  /** A credit period, when more than one is shown: "12 Oct - 12 Nov". */
  period: (from: string, until: string): string => `${from} - ${until}`,
  /** "2 of 4 left". */
  left: (left: number, of: number): string => `${left} of ${of} left`,
  unlimited: 'Unlimited',
  /** "Used 29 October", beside the session's name. */
  used: (day: string): string => `Used ${day}`,
  addOnCredits: 'Add-on credits',
  /** "1 credit": add-on credits held before the Herd (and a Herd member's beyond what the plan gives). */
  credits: (count: number): string => (count === 1 ? '1 credit' : `${count} credits`),
  /**
   * W92c2 (WQ201): the bonus add-on credits beside the month's own: "1 of 1 left + 2 bonus". Not drawn: words for Wayne.
   */
  plusBonus: (own: string, bonus: number): string => `${own} + ${bonus} bonus`,
  /** W92c2: the bonus alone, when the plan gives no add-on credits and none of the month's own are held. Not drawn. */
  bonusCredits: (count: number): string => (count === 1 ? '1 bonus credit' : `${count} bonus credits`),
  availableNext: 'Available to spend in your next booking',
  /**
   * W92c2a (the W92c2 review's should-fix 7), not drawn: an unlimited plan's card has no "Credits reset on …" (its
   * sessions don't run out), so its add-on credits' reset day is its own line under them: "Resets on 28 December".
   * Draft words for Wayne.
   */
  addOnsReset: (day: string): string => `Resets on ${day}`,
  /** As Figma types it: "Unlocked when you join the Herd on the 12 March 2027". */
  unlockedOn: (day: string): string => `Unlocked when you join the Herd on the ${day}`,
  /** Not drawn: no Herd day to give (the club set the Herd by hand, or a cancelling membership ends first). */
  unlocked: 'Unlocked when you join the Herd',

  // --- The summary's rows.
  nextPayment: 'Next payment',
  /** W110b, not drawn: in its place once the day has come with no card (a membership from Wix). */
  paymentDue: 'Payment due',
  /** "£45 on 12 November 2026". */
  paymentOn: (amount: string, day: string): string => `${amount} on ${day}`,
  minimumTerm: 'Minimum term',
  months: (count: number): string => (count === 1 ? '1 month' : `${count} months`),
  herdStatus: 'Herd status',
  joinsHerd: (day: string): string => `Joins the Herd ${day}`,
  /** Not drawn: Figma's every card says "Joins the Herd …", the Herd members' too. */
  joinedHerd: (day: string): string => `Joined the Herd ${day}`,
  /** Not drawn: in the Herd by the club's hand (no day to give). */
  inHerd: 'In the Herd',
  /** Not drawn: no Herd day to give (kept out by the club's hand, or a cancelling membership that ends first). */
  notInHerd: 'Not in the Herd',
  memberSince: 'Member since',
  membershipEnds: 'Membership ends',
  membershipEnded: 'Membership ended',
  memberFrom: 'Member from',

  // --- Buttons (drawn; each hidden until its press is built: lib/account/presses.ts).
  /** "Update card (••••1234)"; "Update card" alone with no last four digits to name (neither page gives it since WQ230: with no card saved both read "Add card"). */
  updateCard: (last4: string | null): string => (last4 ? `Update card (••••${last4})` : 'Update card'),
  /**
   * WQ228 (W92i2): the MembershipCard's same button when no card is saved (there is none to update): it opens Add card
   * (lib/account/card.ts, `cardTurnOf`), and says so. Not drawn on the MembershipCard: the popup's own title, as Figma
   * types it (Add card 1399:38309). WQ230 (W92i3): the Dashboard's failed-payment button too.
   */
  addCard: 'Add card',
  cancelMembership: 'Cancel membership',
  keepMembership: 'Keep my membership',
  rejoin: 'Rejoin',

  // --- The states Figma doesn't draw (all Not drawn).
  loading: 'Loading your membership',
  noMembership: 'No membership',
  membershipShowsHere: 'Your membership will show here when you join.',
  seeMemberships: 'See memberships',
} as const

/**
 * W94a (WQ255): the Membership page's payments, and a payment's receipt. Figma draws neither (no payment history and no
 * receipt page anywhere in the account): the list is Store credit's History card (1062:7815), the receipt the order's
 * (components/checkout/Receipt.tsx, whose words it shares: RECEIPT_COPY). All Not drawn: draft words for Wayne.
 */
export const MEMBERSHIP_PAYMENTS_COPY = {
  // --- The list, under the membership cards.
  payments: 'Payments',
  /** What each payment was for, after the plan's name: "Core - 4 Sessions - Renewal". */
  first: 'First payment',
  renewal: 'Renewal',
  planChange: 'Plan change',
  paymentDateChange: 'Payment date change',
  payment: 'Payment',
  /** After the card it was taken from, once it has gone back since: "Visa •••• 4242 - Refunded". */
  refunded: 'Refunded',
  partRefunded: 'Part refunded',
  viewReceipt: 'View receipt',
  loading: 'Loading your payments',

  // --- A payment's receipt (the rest is the order receipt's: RECEIPT_COPY).
  /** Its reference, Stripe's invoice number. (Not named `…Number(`: the account pages' guard reads that as parsing.) */
  receiptReference: (number: string): string => `Receipt number: ${number}`,
  /** The time it paid for: "12 October 2026 to 12 November 2026". */
  period: (from: string, until: string): string => `${from} to ${until}`,
  /** A renewal, by how the membership is paid: "Monthly renewal". */
  monthlyRenewal: 'Monthly renewal',
  yearlyRenewal: 'Yearly renewal',
  partlyRefunded: 'Part of this payment has since been refunded.',
  refundedSince: 'This payment has since been refunded.',
  backToMembership: 'Back to your membership',
  loadingReceipt: 'Loading your receipt',
  /** The Worker's words, when it gives none. */
  notFound: 'We couldn’t find that receipt.',
} as const

/**
 * W92g: cancelling and keeping a membership online, as Figma types them (02 Designs - Stage 1: Cancel membership over its
 * page 1170:12340, on a phone 1177:20580, drawn for a membership with no more payments; MembershipCard's cancelling
 * state 1170:11890 with Keep my membership). Words Figma doesn't give are marked "Not drawn" and listed in the W92g
 * report (WQ139: the lead drafts them, Wayne approves on the preview); G20, payments still to make inside the minimum
 * term, is the lead's draft. A refusal is the Worker's own words (server/rules/customer/membership-words.ts), shown as
 * they come. Money as WQ123 has it ("£40", where Figma types "£45.00").
 */
export const ACCOUNT_MEMBERSHIP_CANCEL_COPY = {
  // --- The popup (Cancel membership 1170:12340, 1177:20580).
  title: 'Cancel membership',
  /** ModalHeader's Close (Label 12 shows it in capitals). */
  close: 'Close',
  /** "Your membership will end on 12 November 2026, at the end of your current month." */
  endsThisMonth: (day: string): string => `Your membership will end on ${day}, at the end of your current month.`,
  /** Not drawn: a yearly membership. */
  endsThisYear: (day: string): string => `Your membership will end on ${day}, at the end of your current year.`,
  /**
   * G20, the lead's draft: "Your membership will end on 25 December 2026. You have 1 more payment of £40 to make, on 25
   * November 2026."
   */
  endsAfterPayments: (day: string, count: number, amount: string, days: string): string =>
    `Your membership will end on ${day}. You have ${count} more payment${count === 1 ? '' : 's'} of ${amount} to make, on ${days}.`,
  /** W143, not drawn: inside the minimum term, but every payment left takes £0 (a staff plan): the email's words since W142. */
  endsWithNoMorePayments: (day: string): string => `Your membership will end on ${day}. There are no more payments to make.`,
  /** Not drawn: payments of different amounts (the Worker gives one price for them all today). */
  endsAfterPaymentsEach: (day: string, count: number, payments: string): string => `Your membership will end on ${day}. You have ${count} more payments to make: ${payments}.`,
  /** One of them: "£40 on 25 November 2026". */
  paymentOn: (amount: string, day: string): string => `${amount} on ${day}`,
  membershipEnds: 'Membership ends',
  paymentsLeft: 'Payments left',
  none: 'None',
  /** Not drawn: "1 payment of £40", "2 payments of £40". */
  paymentsOf: (count: number, amount: string): string => `${count} payment${count === 1 ? '' : 's'} of ${amount}`,
  /** Not drawn: payments of different amounts. */
  payments: (count: number): string => (count === 1 ? '1 payment' : `${count} payments`),
  credits: 'Credits',
  usableUntilEnd: 'Usable until the end date',
  /** "Your 2-month minimum term is complete, so there are no more payments." */
  termComplete: (months: number): string => `Your ${months}-month minimum term is complete, so there are no more payments.`,
  /** Not drawn (G20): inside the minimum term. */
  termNotComplete: (months: number, count: number): string => `You’re still within your ${months}-month minimum term, so ${count === 1 ? 'this payment is' : 'these payments are'} still due.`,
  /** Not drawn: a yearly membership (no minimum term) ends at its renewal. */
  noMorePayments: 'There are no more payments.',
  /**
   * As Figma types it but for one word, "from" in place of its "after": "Bookings from 12 November will need paying for
   * or cancelling." The day it ends is the first day it no longer covers, so a booking that day needs paying for too.
   */
  bookingsFrom: (day: string): string => `Bookings from ${day} will need paying for or cancelling.`,
  changeYourMind: 'You can change your mind any time before then.',
  confirm: 'Cancel membership',
  keep: 'Keep membership',

  // --- The popup's states Figma doesn't draw (all Not drawn).
  /** For a screen reader while the quote is read (the loading ring shows it). */
  checking: 'Checking when your membership would end',
  /** For a screen reader while the cancel is on its way (the button's loading ring shows it). */
  cancelling: 'Cancelling your membership',
  /** The quote couldn't be read. */
  noQuote: 'We couldn’t check your membership just now. Please try again.',
  tryAgain: 'Try again',
  /** The cancel got no answer (sent again, it keeps its key: the Worker answers what it did, never a second cancel). */
  noAnswer: 'We couldn’t confirm the cancel just now. Please try again.',

  // --- Keep my membership, on the cancelling card and the Dashboard's Membership ending (Not drawn: no popup for it).
  /** For a screen reader while Keep is on its way (the button's loading ring shows it). */
  keeping: 'Keeping your membership',
  /** Keep got no answer (sent again, it keeps its key). */
  keepNoAnswer: 'We couldn’t confirm keeping your membership just now. Please try again.',

  // --- Toasts (all Not drawn: the toasts sheet, 1180:24451, has none for a membership).
  /** "Membership cancelled. It ends on 12 November 2026", with no full stop, as the drawn toasts. */
  cancelled: (day: string): string => `Membership cancelled. It ends on ${day}`,
  kept: 'Membership kept',
  /** Stripe's answer wasn't clear: the Worker's words after the toast's own ("Membership kept. We’re confirming this…"). */
  withConfirming: (toast: string, confirming: string): string => `${toast}. ${confirming}`,
  /** W96, not drawn: a change of plan was waiting for the renewal. */
  planChangeDropped: 'Your change of plan won’t go ahead.',
} as const

/**
 * W96 (WQ278 to WQ284, WQ366): changing plan online. Figma draws none of it, so every word is a draft for Wayne. A refusal is
 * the Worker's own words (server/rules/customer/plan-change-words.ts), shown as they come.
 */
export const ACCOUNT_PLAN_CHANGE_COPY = {
  // --- The Membership card.
  changePlan: 'Change plan',
  /** The summary's row for a change still to come: "Changes to Foal - Core | 27 December 2026". */
  changesTo: (plan: string): string => `Changes to ${plan}`,
  keepCurrent: 'Keep current plan',

  // --- The popup's first step: the plans.
  title: 'Change plan',
  youHave: (plan: string): string => `You’re on ${plan}.`,
  howPaid: 'How you pay',
  plans: 'Plans',
  each: { monthly: (price: string): string => `${price} a month`, yearly: (price: string): string => `${price} a year` },
  sessionsEach: (count: number): string => (count === 1 ? '1 session a month' : `${count} sessions a month`),
  unlimitedSessions: 'Unlimited sessions',
  noOthers: 'There are no other plans to change to just now.',
  goOn: 'Continue',

  // --- The second: what it would do.
  newPlan: 'New plan',
  starts: 'Starts',
  today: 'Today',
  /** A member from Wix whose payment day has come: their first payment here is taken once they add a card. */
  withFirstPayment: 'With your first payment here',
  toPayNow: 'To pay now',
  nothing: 'Nothing',
  /** "5 left until 27 December". */
  leftUntil: (left: number, day: string): string => `${left} left until ${day}`,
  firstPayment: 'First payment here',
  onceCardAdded: (amount: string): string => `${amount}, once you add a card`,
  peakStopsNow: 'Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits from today. Sessions you’ve already booked aren’t affected.',
  peakStopsFrom: (day: string): string => `Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits from ${day}. Sessions you’ve already booked aren’t affected.`,
  peakStopsWithFirstPayment:
    'Your new plan doesn’t cover Peak sessions, so you won’t be able to book them with your credits once it starts. Sessions you’ve already booked aren’t affected.',
  difference: 'You only pay the difference for the days left until your next payment.',
  fromCard: (last4: string | null): string => (last4 ? `We’ll take it from your card ending ${last4}.` : 'We’ll take it from your saved card.'),
  untilThen: (plan: string): string => `You stay on ${plan} until then, and can change your mind any time before.`,
  joinsHerd: 'You’ll join the Herd the day it starts.',
  replaces: (plan: string): string => `This takes the place of your change to ${plan}.`,
  payAndChange: (amount: string): string => `Pay ${amount} and change plan`,
  changeNow: 'Change plan now',
  schedule: 'Change at next payment',
  back: 'Back',
  keepPlan: 'Keep current plan',

  // --- What went wrong, and what is on its way.
  checking: 'Checking the plans',
  changing: 'Changing your plan',
  noPlans: 'We couldn’t check the plans just now. Please try again.',
  noFigures: 'We couldn’t check that plan just now. Please try again.',
  tryAgain: 'Try again',
  /** Sent again, it keeps its key: the Worker answers what it did, never a second payment. */
  noAnswer: 'We couldn’t confirm the change just now. Please press the button again: you won’t pay twice.',
  /** The quote gave no words (the Worker always gives some). */
  cannotChange: 'We couldn’t change your plan online. Please get in touch and we’ll help.',

  // --- Keep current plan, on the card (sent at once), and the toasts.
  keeping: 'Keeping your current plan',
  keepNoAnswer: 'We couldn’t confirm keeping your plan just now. Please try again.',
  changed: (plan: string): string => `You’re now on ${plan}`,
  scheduled: (plan: string, day: string): string => `Your plan will change to ${plan} on ${day}`,
  scheduledFirst: (plan: string): string => `Your plan will change to ${plan} with your first payment here`,
  kept: 'You’re keeping your current plan',
  withConfirming: (toast: string, confirming: string): string => `${toast}. ${confirming}`,
} as const

/**
 * W92e2 (the W92e report's 8.7): the two labels the Dashboard's Your Info and Personal info share, spelled once. Label
 * 12 shows them in capitals by CSS, so they are kept in normal words (web/docs/build-standards.md: a screen reader reads
 * the source).
 */
const SHARED_LABELS = {
  deliveryAddress: 'Delivery address',
  savedCard: 'Saved card',
} as const

/**
 * W92d: the words of the account's Dashboard, as Figma types them (02 Designs - Stage 1: Dashboard (Full) 1080:7833, on
 * a phone 1231:25956; Dashboard (Sparse) 1231:27378, 1231:28363; Stat 1138:11298; AttentionCard 1236:4120). Words Figma
 * doesn't give are marked "Not drawn" and listed in the W92d report (WQ139: the lead drafts them, Wayne approves on the
 * preview). A card the Dashboard shares with a page (a visit, an event, a membership's figures) keeps that page's words.
 */
export const ACCOUNT_DASHBOARD_COPY = {
  /** "Hey Bob": the page's heading (W85). */
  greeting: (firstName: string): string => `Hey ${firstName}`,

  // --- Stats (Stat 1138:11298).
  storeCredit: 'Store credit',
  useAtCheckout: 'Use at checkout',
  history: 'History',
  /** "Renews on 12 November 2026". */
  renewsOn: (day: string): string => `Renews on ${day}`,
  /** Not drawn: a cancelling membership's stat. */
  endsOn: (day: string): string => `Ends on ${day}`,
  /**
   * Not drawn (the brief, after W92c2a): a Herd member's add-on credits under the stat's note, the Membership card's
   * own count ("1 of 1 left + 2 bonus").
   */
  addOnCredits: (count: string): string => `Add-on credits: ${count}`,
  /** Not drawn (W92c2a): an unlimited plan's add-on credits reset with its credit period: "Add-on credits reset on 1 January". */
  addOnsResetOn: (day: string): string => `Add-on credits reset on ${day}`,
  manageMembership: 'Manage Membership',
  managePasses: 'Manage passes',

  // --- Needs your attention (AttentionCard 1236:4120), in the Worker's order (L-A14).
  needsAttention: 'Needs your attention',
  /** Not drawn: a failed renewal; its words are the Membership card's first line (WQ194). */
  membershipPaymentFailed: 'Membership payment failed',
  /** Not drawn (G8): W92a's tag. */
  paymentNeeded: 'Payment needed',
  /** Not drawn (G8): "Your Contrast Therapy booking at 10:00 - Tuesday 8 December needs paying by 12:00 - Sunday 6 December." */
  bookingNeedsPaying: (name: string, when: string, payBy: string | null): string => `Your ${name} booking at ${when} needs paying${payBy ? ` by ${payBy}` : ''}.`,
  /** Not drawn (W92n): the item's button, and the booking page's own. */
  payNow: 'Pay now',
  cardExpiring: 'Card expiring',
  /** "Your Visa •••• 1234 expires at the end of March." Not drawn: no month known ("expires soon"). */
  cardExpires: (card: string, month: string | null): string => (month ? `Your ${card} expires at the end of ${month}.` : `Your ${card} expires soon.`),
  /** Not drawn: the card's last month has gone by (it stays the card saved until it is replaced). */
  cardExpired: 'Card expired',
  cardExpiredAt: (card: string, month: string | null): string => (month ? `Your ${card} expired at the end of ${month}.` : `Your ${card} has expired.`),
  /** Drawn; shown once Update card is built (W92h). */
  replaceCard: 'Replace card',
  /** Not drawn: a card with no brand known. */
  yourCard: 'card',
  passExpiring: 'Session Pass expiring soon',
  /** As drawn, with no full stop: "Your Session Pass expires on 12 January 2027". */
  passExpires: (day: string): string => `Your Session Pass expires on ${day}`,
  bookASession: 'Book a Session',
  /** Not drawn. */
  membershipEnding: 'Membership ending',
  /** Not drawn: "Your Core - 4 Sessions membership ends on 20 January 2027." */
  membershipEnds: (name: string, day: string): string => `Your ${name} membership ends on ${day}.`,

  // --- Your next visit, your next event (PurchaseCard Summary=yes, as the Bookings and Events lists).
  nextVisit: 'Your next visit',
  /**
   * The next visit's tag in place of "Upcoming": "In 2 days", from the Worker's London days. Not drawn: "Today" and
   * "Tomorrow".
   */
  daysAway: (days: number): string => (days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`),
  nextEvent: 'Your next event',

  // --- Your Info, Your Preferences.
  yourInfo: 'Your Info',
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  deliveryAddress: SHARED_LABELS.deliveryAddress,
  savedCard: SHARED_LABELS.savedCard,
  editInfo: 'Edit Info',
  yourPreferences: 'Your Preferences',
  emailNews: 'Email news and offers',
  textMessages: 'Text messages',
  /** G16: only for a customer whose date of birth is kept. */
  birthdayTreat: 'Birthday treat',
  bookingReminders: 'Booking reminders',
  yes: 'Yes',
  no: 'No',
  editPreferences: 'Edit Preferences',

  // --- The states Figma doesn't draw (all Not drawn).
  loading: 'Loading your dashboard',
} as const

/**
 * W92e: the words of Personal info and Preferences, as Figma types them (02 Designs - Stage 1: Personal info 1062:7950,
 * on a phone 1081:12729; No saved cards 1180:23182, 1180:23367; Preferences 1062:8110, 1086:13060; 05 Modules
 * PersonalDetailsForm 1080:11245 and AddressForm 1080:11265; 04 Components SavedCard 1080:11873 and Toast 1241:27194;
 * the toasts on a phone, 1180:24451), and of the Resend buttons (BookingDetailCard's WaiverNote, 1175:14282 and the
 * Event booking's 1175:14421; the order page's gift card, 1110:12179). Words Figma doesn't give are marked "Not drawn"
 * and listed in the W92e report (WQ139: the lead drafts them, Wayne approves on the preview). A refusal is the Worker's
 * own words (server/rules/customer/account-words.ts), shown as they come.
 */
export const ACCOUNT_DETAILS_COPY = {
  // --- Personal info (PersonalDetailsForm). Figma's page heads it "Personal info"; the form on its own, "Your details".
  personalInfo: 'Personal info',
  firstName: 'First name',
  lastName: 'Last name',
  /** Not drawn: the email field's name for a screen reader (the field shows the address itself). */
  email: 'Email',
  /** Drawn under the email; shown with Change email (W92j: the email itself is the press that opens its popup, ACCOUNT_EMAIL_COPY below). */
  emailNote: 'If you change your email, we’ll send a 6-digit code to the new address to confirm it.',
  mobile: 'Mobile number',
  dateOfBirth: 'Date of birth (DD/MM/YYYY)',
  dateOfBirthNote: 'Date of birth can’t be changed online. Contact us if it’s wrong.',
  /** Not drawn: no date of birth held (staff add one; a membership at checkout asks for it). */
  noDateOfBirthNote: 'We don’t have your date of birth. Contact us to add it.',
  saveDetails: 'Save details',

  // --- Delivery address (AddressForm; WQ95: typed, no lookup).
  deliveryAddress: SHARED_LABELS.deliveryAddress,
  addressLine1: 'Address',
  addressLine2: 'Apartment, suite, etc. (optional)',
  city: 'Town or city',
  postcode: 'Postcode',
  /** The country field's name for a screen reader, and its words (UK only). */
  countryLabel: 'Country',
  country: 'United Kingdom',
  /** W92e2 (WQ205): what its ⓘ says, the checkout's ("We deliver in the UK only."). */
  countryNote: INFO_NOTES.country,
  saveAddress: 'Save address',
  remove: 'Remove',

  // --- Saved card (SavedCard; its presses, Replace card and Add card (only when there is none, G14), are W92h's:
  // ACCOUNT_CARD_COPY below).
  savedCard: SHARED_LABELS.savedCard,
  /** "Expires 08/28". */
  expires: (month: number, year: number): string => `Expires ${String(month).padStart(2, '0')}/${String(year % 100).padStart(2, '0')}`,
  expiresSoon: 'Expires soon',
  /** Not drawn: the card's last month has gone by (it stays the card saved until it is replaced; the Dashboard's word). */
  expired: 'Expired',
  /** Drawn as one line with `replaceAnyTime`, which shows with Replace card (W92h; WQ198 hid both until then). */
  cardNote: 'This card pays for your orders and your membership renewals.',
  replaceAnyTime: 'Replace it at any time.',
  /** WQ226 (Wayne, 8 Dec): Add card is here now (W92h). Figma still types "A card you save at checkout will show here." (1180:23198, 1180:23382). */
  noCard: 'No saved card yet. Add one here, or save one at checkout.',

  // --- Preferences.
  marketingPreferences: 'Marketing Preferences',
  emailNews: 'Email me news, events and offers',
  textNews: 'Text me news, events and offers',
  /** G16: only for a customer whose date of birth is kept. */
  birthdayTreat: 'Send me a birthday treat',
  changeAnyTime: 'You can change these at any time. We never share your details.',
  bookingReminders: 'Booking reminders',
  reminderTheDayBefore: 'Email me a reminder the day before my booking',
  savePreferences: 'Save preferences',

  // --- Toasts (Toast 1241:27194; its Close is the component's own word).
  detailsSaved: 'Details saved',
  /** Not drawn. */
  addressSaved: 'Address saved',
  /** Not drawn. */
  addressRemoved: 'Address removed',
  /** Not drawn. */
  preferencesSaved: 'Preferences saved',
  /** Drawn (the error toast): a save that got no answer. */
  couldNotSave: 'Couldn’t save your changes. Please try again.',

  // --- Resend waiver email (BookingDetailCard's WaiverNote) and Resend gift card (the order page's PurchaseCard).
  resendWaiver: 'Resend waiver email',
  /** Not drawn: more than one guest still to sign, a press for each. */
  resendWaiverTo: (name: string): string => `Resend waiver email to ${name}`,
  /** As the drawn toast: "Waiver email sent to Sam". */
  waiverSentTo: (name: string): string => `Waiver email sent to ${name}`,
  resendGiftCard: 'Resend gift card',
  /** G5 (lead's): "Gift card sent to Sam". Not drawn: no recipient's name (the address it went to). */
  giftCardSentTo: (name: string): string => `Gift card sent to ${name}`,
  /** Not drawn: a resend that got no answer. */
  couldNotSend: 'Couldn’t send the email. Please try again.',
  /** Not drawn: a resend on its way, for a screen reader (the press shows the loading ring, WQ109). */
  sendingEmail: 'Sending the email',
  /**
   * The WaiverNote above the Resend press. Figma's: "We’ll remind Jim before your session. If he hasn’t signed by then,
   * he can sign when he arrives." (the event's: "before the event"), the guest's pronoun G18's "they". W92z2 (the W92z
   * audit's N-screens 1): its first sentence only when a reminder is still to come for every guest named (`reminders`:
   * the Worker's `reminderToCome`, lib/account/bookings.ts); otherwise, not drawn: "If Jim hasn’t signed before your
   * session, they can sign when they arrive."
   */
  waiverNote: (names: string, many: boolean, event: boolean, reminders: boolean): string =>
    reminders
      ? `We’ll remind ${names} before ${event ? 'the event' : 'your session'}. If they haven’t signed by then, they can sign when they arrive.`
      : `If ${names} ${many ? 'haven’t' : 'hasn’t'} signed before ${event ? 'the event' : 'your session'}, they can sign when they arrive.`,

  // --- The states Figma doesn't draw (all Not drawn).
  loadingDetails: 'Loading your details',
  loadingPreferences: 'Loading your preferences',
} as const

/**
 * W92j: Change email (Q-A6 / WQ238), as Figma types it (02 Designs - Stage 1: the new email popup, drawn on a phone
 * only, 1180:23962 (G2: the desktop one is built from it); the code popup 1399:38299, on a phone 1180:24087). Figma
 * types the intro's apostrophe straight ("We'll"); here it is the site's curly one, as the email's note on the form
 * has it. Words Figma doesn't give are marked "Not drawn" and listed in the W92j report (WQ139: drafts for Wayne). A
 * refusal of the Worker's is its own words (server/rules/customer/email-words.ts), shown as they come; Supabase's
 * refusals (the code, its own wait between codes) are worded here.
 */
export const ACCOUNT_EMAIL_COPY = {
  // --- The new email popup (1180:23962).
  title: 'Change email',
  /** ModalHeader's Close (Label 12 shows it in capitals). */
  close: 'Close',
  intro: 'Enter your new email address. We’ll send a 6-digit code to it to confirm the change.',
  newEmail: 'New email address',
  sendCode: 'Send code',
  cancel: 'Cancel',

  // --- The code popup (1399:38299, 1180:24087).
  codeTitle: 'Check your email',
  /** Not drawn: the six boxes' name for a screen reader. */
  code: 'Code from your email',
  /** "Sent to bob.new@gmail.com". */
  sentTo: (email: string): string => `Sent to ${email}`,
  change: 'Change',
  resend: 'Resend code',
  codeNote: 'Your email changes once the code is confirmed. Until then, keep using your current email to sign in.',

  // --- Personal info.
  /**
   * Not drawn: how the popup is opened. The email on the form is the press (drawn as the form's Input, State=full, with
   * its note); this is what a screen reader hears before the address ("Change email: bob@gmail.com").
   */
  press: 'Change email',
  /** The brief's toast (Toast, Type=success). */
  updated: 'Email updated',
  /**
   * W92j2 (WQ246, draft; Not drawn): under the email on Personal info while the email change is stuck (the details read's
   * `emailChangeStuck`: the sign-in has an address another customer's record holds, which only the club can put right).
   * `link` ("contact us") goes to the Contact page (`contactAddress`), the words around it as written.
   */
  stuck: { before: 'We couldn’t finish changing your email. Please ', link: 'contact us', after: '.' },
  /** Where "contact us" goes: the Contact page, as the cancel notes' (ACCOUNT_CANCEL_COPY). */
  contactAddress: ACCOUNT_CANCEL_COPY.contactAddress,

  // --- The states Figma doesn't draw for this popup (all Not drawn).
  /** In Resend code's place for 6 seconds after a new code is sent (the sign-in popup's, Step=code resent). */
  resent: 'Code sent',
  /** The sign-in popup's words for a wrong code (drawn there, 1174:12655), with the site's apostrophe. */
  wrongCode: 'That code isn’t right or has expired. Check the latest email, or resend a new code.',
  /** Supabase's own wait between codes (the sign-in popup's words). */
  tooSoon: 'Please wait a minute before asking for another code.',
  /** Another sign-in holds the address (Supabase's refusal; no customer has it, or the Worker's check would have said so, in these words). */
  taken: 'That email address is already in use. Please use a different one.',
  /** An address Supabase won't take (the Worker's check takes it): the checkout's words, as the Worker's. */
  invalid: 'Enter a valid email address.',
  /** The check or the code's sending got no answer: nothing has changed. */
  sendFault: 'We couldn’t send your code just now. Nothing has changed. Please try again.',
  /** The code's check got no answer. */
  checkFault: 'We couldn’t check your code just now. Please try again.',
  /**
   * The code was confirmed and the record's update got no answer: it may have gone through, so this never says nothing
   * changed. Try again sends the same press with its key.
   */
  syncNoAnswer: 'We couldn’t confirm that your email was updated. Please try again.',
  tryAgain: 'Try again',
  /** For a screen reader while each is on its way (the loading ring shows it, WQ109). */
  sendingCode: 'Sending your code',
  checkingCode: 'Checking your code',
  sendingNewCode: 'Sending a new code',
  updating: 'Updating your email',
} as const

/**
 * W92h: Update card and Add card, as Figma types them (02 Designs - Stage 1: Update card 1399:38281, on a phone
 * 1177:20641; Add card 1399:38309, on a phone 1180:24257; SavedCard's Replace card 1080:11873; the AddCardTile
 * 1180:23380; the "Card replaced" toast, 1180:24451). The popup's card fields and wallet choices keep the checkout's own
 * words (lib/checkout/words.ts: "All payments are secure and encrypted.", "Card number"...). Words Figma doesn't give
 * are marked "Not drawn" and listed in the W92h report (WQ139: the lead drafts them, Wayne approves on the preview). A
 * refusal is the Worker's own words (server/rules/customer/card-words.ts), shown as they come.
 */
export const ACCOUNT_CARD_COPY = {
  // --- The popup (Update card 1399:38281, 1177:20641; Add card 1399:38309, 1180:24257).
  updateTitle: 'Update card',
  addTitle: 'Add card',
  /** ModalHeader's Close (Label 12 shows it in capitals). */
  close: 'Close',
  /** Under Update card's title; Add card has no line (as drawn). */
  updateLine: 'Your new card will be used for your orders and all your membership renewals.',
  save: 'Save card',
  cancel: 'Cancel',

  // --- The popup's states Figma doesn't draw (all Not drawn).
  /**
   * A wallet chosen: its own button takes Save card's place (as the checkout's Pay Now, WQ128), and this line says so,
   * where the checkout's says "Pay with Apple Pay using the button below". `wallet`: "Apple Pay" or "Google Pay".
   */
  walletLine: (wallet: string): string => `Save your card with ${wallet} using the button below`,
  /** For a screen reader while the card is being saved (the button's loading ring shows it). */
  saving: 'Saving your card',
  /** Stripe's card fields can't be loaded (as the checkout's `cardUnavailable`, which speaks of payments): under Card number. */
  cardUnavailable: 'We can’t save a card just now. Please try again in a moment.',
  /** The first press (asking for a card-save) got no answer: nothing was given to Stripe. */
  setupNoAnswer: 'We couldn’t start saving your card just now. Nothing has changed. Please try again.',
  /** Stripe's form took nothing from the page (its field wasn't there to read): nothing was given to Stripe. */
  notConfirmed: 'We couldn’t check your card just now. Nothing has changed. Please try again.',
  /**
   * Stripe confirmed the card and the save got no answer: it may have gone through, so this never says nothing changed.
   * Pressed again, the same save is sent with its key (never the card to Stripe a second time).
   */
  saveNoAnswer: 'We couldn’t confirm that your card was saved. Please try again.',
  /** The wallet's sheet closed without Stripe taking what it gave (as the checkout's `walletFailed`). */
  walletFailed: 'We couldn’t save the card from your wallet. Nothing has changed. Please try again or use a card.',
  /** The wallet chosen has no button of its own after all (as the checkout's `walletGone`): the choice goes back to a card. */
  walletGone: (wallet: string): string => `${wallet} isn’t available just now. Please use a card instead.`,

  // --- Personal info's presses (SavedCard 1080:11873; No saved cards 1180:23182, 1180:23367).
  replaceCard: 'Replace card',
  /** The AddCardTile's: only when no card is saved (G14). */
  addCard: 'Add card',

  // --- Toasts.
  /** Drawn (1180:24451). The brief's draft was "Card updated": Figma's word is kept (the W92h report asks). */
  replaced: 'Card replaced',
  /** Not drawn: the brief's draft. */
  added: 'Card added',
  /** A membership's renewals not moved to the card yet: the Worker's words after the toast's own ("Card replaced. We’re confirming this…"). */
  withConfirming: (toast: string, confirming: string): string => `${toast}. ${confirming}`,
} as const

/**
 * W92i (WQ224): paying a failed renewal from the Update card popup (or Add card, with no card saved). Figma draws none
 * of it: Update card (1399:38281, 1177:20641) and Add card (1399:38309, 1180:24257) have no pay state, and no frame on
 * Stage 1 types "Save card and pay" or a "Pay" for a renewal. Drafted in the style of the one pay popup that is drawn
 * (AddOnsPayModal 1399:34508: the saved card first among the ways to pay, a note in Copy 12 Text/Muted Primary over a
 * whole-width "Pay £15.00"). Every word here is Not drawn (WQ139: drafts for Wayne), and every amount is the Worker's
 * quote, written by `pounds` (WQ123: "£45"; with pence, "£44.12"). A refusal is the Worker's own words
 * (server/rules/customer/payment-words.ts), shown as they come.
 */
export const ACCOUNT_CARD_PAY_COPY = {
  /** WQ224: the popup's button with a new card (typed, or a wallet's). `amount`: "£45". */
  saveAndPay: (amount: string): string => `Save card and pay ${amount}`,
  /** The button with the saved card chosen (no new card needed). */
  pay: (amount: string): string => `Pay ${amount}`,
  /** The confirm line by the button: what the press takes, and from which card. With a new card... */
  confirmNewCard: (amount: string): string => `We’ll save your card, then take ${amount} from it now.`,
  /** ...and with the saved card (`card`: "Visa •••• 1234"). */
  confirmSavedCard: (amount: string, card: string): string => `We’ll take ${amount} from your ${card} now.`,
  /** The card in that line when it has no last four to name (the Worker always gives them). */
  savedCard: 'saved card',
  /** A wallet chosen: the line over the wallet's own button, which stands in the button's place. `wallet`: "Apple Pay". */
  walletLine: (amount: string, wallet: string): string => `Save your card and pay ${amount} with ${wallet} using the button below`,
  /** For a screen reader while the popup asks what there is to pay (the button shows the loading ring). */
  checking: 'Checking your payment',
  /**
   * WQ229 (W92i3): the same for the eye, meanwhile: a quiet line where the confirm line then stands (Copy 12
   * Text/Muted Primary), so a popup with no way chosen yet says why, and nothing below it moves when the confirm line
   * takes its place. As the checkout's "Checking code…".
   */
  checkingLine: 'Checking your payment…',
  /** For a screen reader while the saved card is charged... */
  paying: 'Taking your payment',
  /** ...and while a new card is saved and then charged. */
  savingAndPaying: 'Saving your card and taking your payment',
  /** What there is to pay couldn't be read: the popup saves a card as it always did, and says it takes no payment. */
  notChecked: 'We couldn’t check your payment just now, so this will only save your card.',
  /** The card was saved and the payment refused: that the card is saved, then why not, in the Worker's words. */
  savedNotPaid: (why: string): string => `Your card is saved, but we couldn’t take your payment. ${why}`,
  /** The payment got no answer: it may have gone through, so this never says nothing was taken. Pressed again, the same press is sent with its key. */
  payNoAnswer: 'We couldn’t confirm that your payment was taken. Please try again.',
  /** The same, when this press saved the card first. */
  savedPayNoAnswer: 'Your card is saved. We couldn’t confirm that your payment was taken. Please try again.',

  // --- Toasts.
  /** The brief's draft. */
  paid: 'Payment made. Your membership is active again.',
  /** One of Stripe's own tries had paid the renewal by the time of the press: nothing more was taken. */
  alreadyPaid: 'Your payment had already gone through. Your membership is active again.',
} as const

/**
 * W92k (WQ240, WQ241, WQ245): paying for a change to a booking the customer already has: the one step a move, add-ons
 * and a booking still waiting for its payment share (components/account/ChangePayPopup.tsx). Figma draws it for add-ons
 * alone (AddOnsPayModal 1399:34508, over its page 1399:34496): "Close", "To pay", "Pay £15.00" (WQ123: "£15") and
 * "Back" are its own words. The rest are Not drawn (WQ139: drafts for Wayne), and the ways to pay, the store credit row
 * and the gift card's chip are the checkout's, with its words (CHECKOUT_COPY). What is being paid for is the change's
 * own to say (W92l to W92n): the popup's title, its lines, its note, and its button once nothing is left to pay. A
 * refusal, and how a payment ended, are the Worker's words, shown as they come (booking-payment-words.ts).
 */
export const ACCOUNT_CHANGE_PAY_COPY = {
  close: 'Close',
  toPay: 'To pay',
  pay: (amount: string): string => `Pay ${amount}`,
  back: 'Back',

  // --- The states Figma doesn't draw (all Not drawn).
  /** The button's name for a screen reader until the amount is known (the eye sees the loading ring in its place). */
  payOnly: 'Pay',
  /** What store credit and a gift card take off, above "To pay": as the checkout's summary has them. */
  storeCredit: 'Store credit',
  giftCard: (last4: string): string => `Gift card: ••••${last4}`,
  /** The gift card's field: the checkout's is "Discount code or gift card", and a booking change takes no discount code. */
  giftCardField: 'Gift card code',
  /** Nothing is left for a card, under the checkout's "Nothing left to pay". `button`: what the button then says ("Add add-ons"). */
  nothingLeft: (button: string): string => `No card is needed. Press ${button} to confirm.`,
  /** For a screen reader while the Worker is asked what there is to pay (the button shows the loading ring)... */
  checking: 'Checking what there is to pay',
  /** ...and for the eye, the first time (there is nothing else to show yet): as WQ229's "Checking your payment…". */
  checkingLine: 'Checking what there is to pay…',
  /** What there is to pay couldn't be read, with a button to ask again. */
  noQuote: 'We couldn’t check what there is to pay just now. Please try again.',
  tryAgain: 'Try again',
  /** For a screen reader while the payment is taken... */
  paying: 'Taking your payment',
  /** ...and while a change with nothing left for a card is made. */
  confirming: 'Confirming your change',
  /**
   * The bank refused the card: its own line stands under the card's fields, and this above Pay (WQ174). The change was
   * held while the card was tried and has been undone.
   */
  cardRefused: 'Nothing has been charged, and your booking hasn’t changed. Please try again or use another card.',
  /** The press got no answer: the change may have gone through, so this never says it hasn't. Pressed again, the same press is sent with its key. */
  noAnswer: 'We couldn’t confirm that this went through. Please try again.',
  /** The payment is still being confirmed after 30 seconds, when the Worker gave no words of its own (as its own: `pending`). */
  stillConfirming: 'Your payment is still being confirmed. We’ll update your booking as soon as it’s done. You won’t be charged twice.',
  /** It wasn't paid, when the Worker gave no words of its own (as its own: `notPaid`). */
  notPaid: 'Your bank didn’t confirm the payment, so nothing has been charged and your booking hasn’t changed. Please try again or use another card.',
} as const

/**
 * W92lmn: the customer's own changes to a booking on its page, as Figma types them (02 Designs - Stage 1): Add add-ons
 * (W92l: the panel 1399:34483, the pay popup 1399:34508, the booking after 1399:34519, the toast 1180:24451) and Move
 * (W92m: the panel 1174:15819, on a phone 1177:20136; the popup 1135:10620, on a phone 1177:20372; the same toasts). Add
 * Guest (WQ195) isn't drawn but for its button: its popup is the checkout's guest fields on the pay popup's surface (WQ245).
 * Words Figma doesn't give are marked "Not drawn" and listed in the W92lmn report (WQ139: drafts for Wayne). A refusal is
 * the Worker's own words (server/rules/customer/change-words.ts), shown as they come; money as WQ123 has it ("£3").
 */
export const ACCOUNT_BOOKING_CHANGE_COPY = {
  // --- The booking page: the buttons under Add-ons and Who's coming, the note's sentence, the toast.
  addAddOn: 'Add Add-on',
  addGuest: 'Add Guest',
  /** The note's second sentence, after the cancel's (CardFooter). */
  addOnsUntil: (until: string): string => `You can add add-ons until ${until}.`,
  addOnsAdded: 'Add-ons added to your booking',
  /** Not drawn. */
  guestAdded: 'Guest added to your booking',
  /**
   * Not drawn (the W92k review's item 4): the note while a payment for the booking is still being confirmed, with every
   * change hidden until it ends (Stripe's notice, or the Worker's own check 15 minutes after the press).
   */
  paymentOpen: 'A payment for this booking is still being confirmed. You can change your booking once it’s done, usually within 15 minutes.',

  // --- The add-ons panel (1399:34483; its summary 1399:34495).
  /** Not drawn: the panel's name for a screen reader (the pay popup's title after it). */
  panel: 'Add add-ons',
  close: 'Close',
  yourBooking: 'Your booking',
  you: 'You',
  booked: 'Booked',
  /** Figma draws "1 Guest"; more aren't drawn. */
  guests: (count: number): string => (count === 1 ? '1 Guest' : `${count} Guests`),
  toAdd: 'Add-ons to add',
  addOnLine: (name: string, quantity: number): string => `${name} × ${quantity}`,
  totalToPay: 'Total to pay',
  continueToPayment: 'Continue to payment',
  /** Not drawn: the same button when there is nothing to pay (an add-on credit covers it, a guest at no extra cost). */
  carryOn: 'Continue',
  panelNote: (until: string): string => `You can add add-ons until ${until}. Add-ons can’t be removed online.`,
  /** Not drawn: for a screen reader while the Worker is asked what the choice comes to (the button shows the loading ring). */
  checking: 'Checking the price',
  /** Not drawn: the price couldn't be read, with a button to ask again. */
  noPrice: 'We couldn’t check the price just now. Please try again.',
  tryAgain: 'Try again',

  // --- The add-ons' pay popup (1399:34508).
  addOnsTitle: 'Add add-ons',
  addOnsNote: 'Add-ons are paid as a separate order and show on your booking. They can’t be removed online.',
  /** Not drawn: the button when nothing is left for a card. */
  addOnsConfirm: 'Add add-ons',

  // --- Add Guest's popup (all Not drawn).
  guestTitle: 'Add a guest',
  oneGuest: '1 guest',
  guestNote: 'Your guest’s place is paid as a separate order and shows on your booking. Guests can’t be removed online.',
  guestConfirm: 'Add guest',
  cancel: 'Cancel',
  /** The tick's, when it isn't ticked: the Worker's own (server/rules/orders/checkout-words.ts), held to it by a test. */
  confirmOver18: 'Please confirm everyone else is 18 or over.',

  // --- Move: the card's button (1175:14194) and the toast.
  moveBooking: 'Move Booking',
  /** "Booking moved to Thursday 12 November, 08:00". */
  moved: (when: string): string => `Booking moved to ${when}`,

  // --- Move: choosing a new time (1174:15819; the card over the sessions 1174:13335).
  /** Not drawn: the panel's name for a screen reader. */
  movePanel: 'Choose a new time',
  movingTitle: 'Moving your booking',
  /**
   * "Contrast Therapy - 08:00 - Thursday 12 November - 2 people. Choose a new public session. Your guests and add-ons move
   * with it." Not drawn: its last sentence for a booking with guests alone, or add-ons alone; none with neither.
   */
  movingNotice: (booking: string, guests: boolean, addOns: boolean): string => {
    const withIt = [...(guests ? ['guests'] : []), ...(addOns ? ['add-ons'] : [])]
    return `${booking}. Choose a new public session.${withIt.length > 0 ? ` Your ${withIt.join(' and ')} move with it.` : ''}`
  },

  // --- Move: the popup (1135:10620).
  moveTitle: 'Move booking',
  from: 'From',
  to: 'To',
  people: 'People',
  priceDifference: 'Price difference',
  /** "£5 to pay". */
  differenceToPay: (money: string): string => `${money} to pay`,
  /** Not drawn (G10): a cheaper session, and one at the same price. */
  differenceBack: (money: string): string => `${money} to your store credit`,
  noDifference: 'None',
  /**
   * What becomes of the session credit their place was booked with (Q34, Q54). Drawn: a membership's, still covering it. The
   * rest aren't: a pass's; a credit of their current membership in its place; one given back, or that has run out, since it
   * can't be used for the new session and the place is paid for.
   */
  moveCredit: {
    kept: { session: 'Your session credit still covers your place.', pass: 'Your session pass still covers your place.' },
    current_membership: { session: 'A session credit from your current membership covers your place.', pass: 'A session credit from your current membership covers your place.' },
    given_back: {
      session: 'Your session credit can’t be used for this session, so it goes back to you and you pay for your place instead.',
      pass: 'Your session pass can’t be used for this session, so the session goes back on your pass and you pay for your place instead.',
    },
    lost: {
      session: 'Your session credit has expired, so it can’t be used for this session or given back. You pay for your place instead.',
      pass: 'Your session pass has expired, so it can’t be used for this session or given back. You pay for your place instead.',
    },
  },
  /** "We’ll email Jim the new time."; two or more (not drawn) named as a list is ("Jim and Ann"). */
  emailNewTime: (names: string): string => `We’ll email ${names} the new time.`,
  ifCheaper: 'If a new time is cheaper, the difference goes to your store credit.',
  confirmAndPay: (amount: string): string => `Confirm and pay ${amount}`,
  /** Not drawn (G10): the same button when there is nothing to pay. */
  confirmMove: 'Confirm',
  back: 'Back',
  /** Not drawn: for a screen reader while the move is on its way (the button shows the loading ring). */
  movingNow: 'Moving your booking',

  // --- Move: paying for a dearer one (WQ240: the add-ons' pay popup; all Not drawn).
  moveNote: 'Your booking moves to the new time once it’s paid for.',
  /** The button when nothing is left for a card. */
  movePay: 'Move booking',

  // --- Pay for a Payment needed booking (W92n, WQ241; G8: all Not drawn). Its button is the Dashboard's "Pay now".
  /** The booking page's note, while it can be paid for: "... by 12:00 on Thursday 12 November ...". */
  payUntil: (by: string): string => `Pay by ${by} to keep this booking. After that it will be cancelled.`,
  /** The same for one with no pay-by kept: it can be paid for until its session starts. */
  payBeforeStart: 'Pay before your session starts to keep this booking.',
  /** The note once its time to be paid for has passed: "contact us" is a link (WQ218's note's end). */
  payClosedNote: { before: 'The time to pay for this booking online has passed. Please ', link: 'contact us', after: ' if you need help.' },
  payTitle: 'Pay for booking',
  payNote: 'Your booking is confirmed once it’s paid for.',
  /** The popup's button when nothing is left for a card... */
  payConfirm: 'Pay for booking',
  /** ...and what a screen reader is told while it is on its way (W92lmn2: nothing about the booking is changing). */
  payConfirming: 'Confirming your booking',
  bookingPaid: 'Booking confirmed',
} as const

/**
 * W92o: Close my account and Download my data, as Figma types them (02 Designs - Stage 1: blocked 1067:7981, on a phone
 * 1086:13564; confirm 1067:8100, 1086:13791; enter code 1086:13933, 1086:14140; closed 1067:8329, 1086:14302;
 * Preferences' Your data 1062:8200, 1086:13446). A visit's time is written the site's one way (WQ69: "08:00 - Thursday 12
 * November", where the frame types the day first), a membership's date keeps its year (WQ69) and money is WQ123's ("£45",
 * not "£45.00"). Words Figma doesn't give are marked "Not drawn", and the drawn ones that wouldn't be true, or have a
 * slip, "Changed": both are listed in the W92o report (WQ139: drafts for Wayne). A refusal is the Worker's own words
 * (server/rules/customer/close-words.ts), shown as they come.
 *
 * W92o2 (WQ253): a membership has to have ended before the account can be closed, so everything Figma types about one on
 * the pages after the list (its last payment, the day it ends, the receipt) is left out: nobody with one sees them.
 */
export const ACCOUNT_CLOSE_COPY = {
  /**
   * WQ254 (not drawn): the account's email changed in the last seven days: on the Close page, under Download my data, and
   * what either press is refused with (server/rules/customer/close-words.ts takes it from here, so it is one sentence).
   */
  emailChanged: (day: string): string => `For your security, you can do this from ${day}, 7 days after your email address was changed.`,

  // --- Your data, on Preferences (1062:8200).
  yourData: 'Your data',
  yourDataWords: 'Download a copy of the details, bookings and orders we hold for you, or close your account.',
  /** Changed: Figma's "Closing your account cancels any membership at the end of its term" isn't so since WQ253. */
  yourDataClosing: 'You can close your account once any membership has ended, and unused pass sessions are lost. Any upcoming bookings and store credit need to be sorted first.',
  download: 'Download my data',
  closeMyAccount: 'Close my account',
  /** Not drawn: Download my data pressed (Toast, Type=success), with no full stop, as the drawn toasts. */
  copyAsked: (email: string): string => `We’ll email a copy of your data to ${email} in a few minutes`,
  /** Not drawn: under the buttons while the copy is still to go... */
  copyOnItsWay: (email: string): string => `We’re putting your copy together. We’ll email it to ${email} in a few minutes.`,
  /** ...and once it has gone, until another can be asked for (WQ244: one an hour): "... after 15:05." */
  copySent: (time: string): string => `We’ve emailed you a copy of your data. You can ask for another after ${time}.`,
  /** Not drawn: no answer. It may have been asked for, so this never says it wasn't; pressed again, it is the same press. */
  copyNoAnswer: 'We couldn’t confirm that your copy is on its way. Please try again.',
  /** Not drawn: for a screen reader while it is on its way (the button shows the loading ring). */
  askingForCopy: 'Asking for your copy',

  // --- The Close pages.
  back: 'Back to preferences',
  /** Not drawn: for a screen reader while the page is read. */
  loading: 'Checking your account',

  // --- What has to be sorted out first (1067:7981).
  blockedTitle: 'Closing your account',
  blockedIntro: 'There are a few things to sort out before you can close your account. Once these are sorted, come back here to close your account.',
  /** Not drawn: one thing alone. */
  blockedIntroOne: 'There’s one thing to sort out before you can close your account. Once it’s sorted, come back here to close your account.',
  /** Drawn: "Upcoming bookings", "Upcoming event". */
  upcomingBookings: (many: boolean): string => (many ? 'Upcoming bookings' : 'Upcoming booking'),
  upcomingEvents: (many: boolean): string => (many ? 'Upcoming events' : 'Upcoming event'),
  /** Drawn under one. Changed under several: Figma types "Attend it or cancel them first" under two bookings. */
  attendFirst: (many: boolean): string => (many ? 'Attend them or cancel them first' : 'Attend it or cancel it first'),
  viewBookings: 'View bookings',
  /** Not drawn: a booking waiting to be paid for goes to its own page, where it can be. */
  viewBooking: 'View booking',
  viewEvents: 'View events',
  /** Not drawn (G12): bookings waiting to be paid for, by the tag they carry on the Bookings page. */
  paymentNeeded: ACCOUNT_DASHBOARD_COPY.paymentNeeded,
  payForFirst: (many: boolean): string => (many ? 'Pay for them or cancel them first' : 'Pay for it or cancel it first'),
  /** Drawn for one order. */
  toCollect: (many: boolean): string => (many ? 'Shop orders not yet collected' : 'Shop order not yet collected'),
  /** Changed: Figma's "Your item is ready to collect" can't be known (nothing records that a thing is ready: `status` above). */
  collectFirst: (many: boolean): string => (many ? 'Collect them from The Paddock first' : 'Collect it from The Paddock first'),
  /** Not drawn: orders still to be posted. */
  toSend: (many: boolean): string => (many ? 'Shop orders not yet sent' : 'Shop order not yet sent'),
  onceSent: (many: boolean): string => `You can close your account once ${many ? 'they’ve' : 'it’s'} been sent.`,
  /** "Order PAD-10490 - The Paddock T-Shirt". */
  orderLine: (orderNumber: string, items: string): string => `Order ${orderNumber} - ${items}`,
  viewOrder: ACCOUNT_ORDERS_COPY.viewOrder,
  viewOrders: 'View orders',
  /** "Store credit £30". */
  storeCredit: (amount: string): string => `Store credit ${amount}`,
  storeCreditFirst: 'Get in touch and we’ll arrange a refund of your store credit.',
  contactUs: 'Contact us',
  contactAddress: ACCOUNT_CANCEL_COPY.contactAddress,
  /** Not drawn (G12): a failed renewal, by the Dashboard's words. */
  paymentFailed: (many: boolean): string => (many ? 'Membership payments failed' : ACCOUNT_DASHBOARD_COPY.membershipPaymentFailed),
  payFirst: (many: boolean): string => (many ? 'Pay them or get in touch first' : 'Pay it or get in touch first'),
  /** Not drawn (WQ253): a membership that hasn't ended, over what to do: still renewing, or already set to end. */
  yourMembership: (name: string): string => `Your ${name} membership`,
  cancelMembershipFirst: 'Cancel your membership first, then you can close your account once it has ended.',
  membershipEnds: (day: string): string => `Your membership ends on ${day}. You can close your account after that.`,
  viewMembership: 'View membership',
  /** WQ243's words (not drawn). */
  weOweYou: (amount: string): string => `We owe you ${amount}`,
  /** And under a membership whose end day has gone by while Stripe still has it, and under a payment to check. */
  contactUsFirst: 'Please contact us first',
  /** Not drawn: a refund on its way, and a payment still being taken. */
  refundOnItsWay: 'A refund is on its way to you',
  onceRefunded: 'You can close your account once it’s gone through.',
  paymentOnItsWay: 'A payment is still going through',
  oncePaid: 'You can close your account once it’s finished. Please try again in a few minutes.',
  /** Not drawn (W92o3): a membership payment staff still have to settle. It may have been due, so this never says it goes back. */
  paymentToCheck: 'We need to check a payment with you',

  // --- What closing does (1067:8100).
  confirmTitle: 'Close your account',
  /** Changed: Figma's "What happens to your membership and passes", less the membership. G13: only with a pass. */
  whatHappens: 'What happens to your passes',
  /** "You’ll lose 3 sessions on your 5 Session - All-Access pass". */
  losePass: (sessions: number, name: string): string => `You’ll lose ${sessions === 1 ? '1 session' : `${sessions} sessions`} on your ${name} pass`,
  unusedSessions: 'Unused pass sessions can’t be refunded or transferred.',
  whatWeKeep: 'What we keep',
  weKeep:
    'We remove your sign-in, contact details, saved address and saved cards, and stop all emails. We keep records of past orders, payments and signed waivers because the law requires it, but they won’t be linked to your name.',
  confirm: 'Confirm',
  /** Changed: Figma's goes on "... and my membership will end on 12 December 2026". G13: only with a pass. */
  understand: 'I understand I’ll lose my remaining pass sessions.',
  /** Not drawn: Send code pressed with the box unticked (the waiver page's sentence). */
  tickFirst: 'Please tick the box to confirm you understand.',
  willEmailCode: (email: string): string => `We’ll email a 6-digit code to ${email} to confirm it’s you.`,
  sendCode: ACCOUNT_EMAIL_COPY.sendCode,
  keepMyAccount: 'Keep my account',

  // --- Enter code (1086:13933); Change email's words for the same things.
  code: ACCOUNT_EMAIL_COPY.code,
  sentTo: ACCOUNT_EMAIL_COPY.sentTo,
  resend: ACCOUNT_EMAIL_COPY.resend,
  resent: ACCOUNT_EMAIL_COPY.resent,
  cannotUndo: 'This can’t be undone. If you want to come back, you’ll need to create a new account.',
  /** Not drawn: Close my account pressed before all six digits are in. */
  enterCode: 'Enter the 6-digit code from your email.',
  sendFault: ACCOUNT_EMAIL_COPY.sendFault,
  sendingCode: ACCOUNT_EMAIL_COPY.sendingCode,
  sendingNewCode: ACCOUNT_EMAIL_COPY.sendingNewCode,
  /** Not drawn: no answer. The account may have closed, so this never says nothing changed; pressed again, the page finds out. */
  closeNoAnswer: 'We couldn’t confirm that your account was closed. Please try again.',
  closing: 'Closing your account',

  // --- The account closed (1067:8329).
  closedTitle: 'Your account is closed',
  closedIntro: (email: string): string => `You’ve been signed out and we’ve sent a confirmation to ${email}.`,
  changedYourMind: 'Changed your mind?',
  /** Changed: Figma's goes on "... or contact us before 12 December if you’d like to keep your membership". */
  welcomeBack: 'You’re always welcome back. Create a new account any time.',
  backToHome: 'Back to home',
} as const

/**
 * W92z2 (the W92z audit's N-screens 6): a press named with a card's dots ("Update card (••••1234)"), as a screen reader
 * is to say it: "Update card ending 1234" (the dots are read out one by one, or not at all). Null when the words have
 * no dots: they are their own name. The words drawn don't change.
 */
export function saidWithoutDots(words: string): string | null {
  const said = words.replace(/ \(••••(\d{4})\)/g, ' ending $1')
  return said === words ? null : said
}
