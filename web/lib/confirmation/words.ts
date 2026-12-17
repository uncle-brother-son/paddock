// W90c: the words of the confirmation page, the receipt and a guest's waiver page. Figma's where it draws them (02
// Designs - Stage 1: Confirmation "Guest" 988:6076 and "Member with new membership" 988:6527; Guest waiver "Sign"
// 989:5376, "Signed" 989:5803, "Link no longer valid" 989:6191; PurchaseCard 1110:10327), copied as typed. Words Figma
// doesn't give are marked "Not drawn" and listed in the W90c report for Wayne (WQ139: the lead drafts them, Wayne
// approves on the preview). The cards' lines are the confirmation email's own (server/rules/email/compose.ts,
// `CARD_WORDS`), so the page and the email read the same. The Worker's own words (still being confirmed, not paid, a
// waiver that changed) are shown as they come, never rewritten here.

import { VAT_NUMBER, VAT_RATE_PERCENT } from '@/lib/vat'

export const CONFIRMATION_COPY = {
  /** Not drawn: the browser tab's title. */
  pageTitle: 'Order confirmation',
  confirmed: 'Order confirmed',
  /** Figma's heading, with a session or an event in the order. */
  bookedIn: (firstName: string): string => `Thank you, ${firstName}. You’re booked in.`,
  /** Not drawn: an order with no session and no event (products, a gift card, a membership or a pass alone) books nobody in. */
  thankYou: (firstName: string): string => `Thank you, ${firstName}.`,
  orderLine: (orderNumber: string): string => `Order number: ${orderNumber}`,
  sentTo: (email: string): string => `We’ve sent a confirmation to ${email}`,

  // --- The sections of cards.
  yourMembership: 'Your membership',
  /** Not drawn: a session pass bought with no membership. */
  yourPass: 'Your session pass',
  yourBookings: (count: number): string => (count === 1 ? 'Your booking' : 'Your bookings'),
  yourOrder: 'Your order',

  // --- PurchaseCard (as the email's CARD_WORDS).
  upcoming: 'Upcoming',
  /** Not drawn (the email's): a session or event that has been, or was cancelled. */
  past: 'Past',
  cancelled: 'Cancelled',
  preparing: 'Preparing',
  /** Not drawn (the email's): staff have ticked the product fulfilled. */
  fulfilled: 'Fulfilled',
  /** Not drawn: a product or gift card refunded since. */
  refunded: 'Refunded',
  sent: 'Sent',
  active: 'Active',
  /**
   * W92b (G19; the account's order page): a product or a physical gift card that has gone: posted ("Dispatched", drawn
   * on the Orders list), or handed over at the club ("Collected", the lead's draft).
   */
  dispatched: 'Dispatched',
  collected: 'Collected',
  /** Not drawn (W92b): something bought at the Paddock with nothing to post, book or send (an add-on on its own, a membership charge). */
  paid: 'Paid',
  /** Not drawn (W92b; the account's order page): a pass with no sessions left, or with sessions left past its expiry day. */
  used: 'Used',
  expired: 'Expired',
  expiredOn: (day: string): string => `Expired ${day}`,
  /**
   * Not drawn (W92b): what a later order paid towards a booking another order made (at the Paddock: a guest added, a
   * payment taken, a move to a dearer session).
   */
  paidTowards: 'Paid towards this booking',
  /** Not drawn (WQ199): a private hire's price, as a whole ("Private hire £105"); its places carry none. */
  privateHire: 'Private hire',
  /** Not drawn (W92b): the charge for moving a membership's payment date, and the date it moved to. */
  paymentDateChange: 'Payment date change',
  /** Not drawn (W96): the difference paid to move to a dearer plan. */
  changeOfPlan: 'Change of plan',
  newPaymentDate: (day: string): string => `New payment date ${day}`,
  yourPlace: 'Your place',
  memberPrice: ' - Member price',
  waiverAccepted: '(Waiver accepted)',
  waiverSentTo: (email: string): string => `(Waiver sent to ${email})`,
  readyOnArrival: '(Ready on arrival)',
  credits: (count: number): string => (count === 1 ? '1 credit' : `${count} credits`),
  people: (count: number): string => (count === 1 ? '1 person' : `${count} people`),
  minutes: (minutes: number): string => `${minutes} min`,
  publicKind: 'Public',
  privateKind: 'Private',
  /** "Started 12 November 2026 - 2 months Minimum term" (a yearly one has no minimum: the year is the term). */
  started: (day: string): string => `Started ${day}`,
  minimumTerm: (months: number): string => `${months} ${months === 1 ? 'month' : 'months'} Minimum term`,
  membership: 'Membership',
  aMonth: (price: string): string => `${price} a month`,
  aYear: (price: string): string => `${price} a year`,
  cardForRenewals: 'Card for renewals',
  /** Not drawn (the email's): a session pass's row and line. */
  sessions: (count: number): string => (count === 1 ? '1 session' : `${count} sessions`),
  useBy: (day: string): string => `Use by ${day}`,
  onItsWay: 'We’ll email you when it’s on its way.',
  /** Not drawn (the email's): something collected from the club. */
  readyToCollect: 'We’ll email you when it’s ready to collect.',
  collectFromClub: 'Collect from the club',
  standard: 'Standard UK Delivery',
  express: 'Express UK Delivery',
  /** Not drawn (the email's): postage on an order that kept no method. */
  postage: 'Postage',
  giftCard: 'Gift Card',
  digital: 'Digital',
  physical: 'Physical',
  sentToRecipient: (name: string | null, email: string, withMessage: boolean): string => `Sent to ${name ?? email}${name ? ` at ${email}` : ''}${withMessage ? ' with your message' : ''}`,
  addToCalendar: 'Add to calendar',
  viewBooking: 'View booking',
  viewEventBooking: 'View event booking',
  /** W92b: the event card's button on the account's order page, as Figma's Order detail draws it (1061:7769, 1110:12333). */
  viewEvent: 'View event',
  manageMembership: 'Manage Membership',

  // --- The totals.
  subtotal: 'Subtotal',
  /** Not drawn (the email's): a discount code's row, a credit for an add-on, a gift card that paid. */
  discount: (code: string | null): string => (code ? `Discount (${code})` : 'Discount'),
  sessionCredits: 'Session credits',
  addOnCredits: 'Add-on credits',
  storeCredit: 'Store credit',
  giftCardPaid: (last4: string): string => `Gift card •••• ${last4}`,
  totalPaid: 'Total paid',
  /**
   * Not drawn (W92b): what took the rest when no card was named ("Total paid (Card)", "(Cash)"): a card at the Paddock
   * (the card reader or the saved card keeps no details), or cash. Figma draws "(Visa •••• 1234)" alone.
   */
  card: 'Card',
  cash: 'Cash',

  downloadReceipt: 'Download receipt',
  getHelp: 'Get help with this order',
  /** W89a plan L23: an email to the club with the order number as its subject. */
  helpSubject: (orderNumber: string): string => `Help with order ${orderNumber}`,
  refundsNote: 'Refunds to your card are handled by our team. Cancelling a booking yourself adds the amount to your store credit.',

  beforeYouArrive: 'Before you arrive:',
  sessionPoints: ['Arrive 10 minutes before your session to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
  /** Not drawn (the email's): an order with an event and no session. */
  eventPoints: ['Arrive 10 minutes before your event starts to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
  guestsPoint: 'Your guests need to sign their waiver before they arrive. We’ve emailed each of them a link.',
  findUs: 'Find us at:',

  saveYourDetails: 'Save your details',
  saveYourDetailsBody: (email: string): string =>
    `Create an account to see your bookings and your guests’ waivers, and to book faster next time. We’ll send a 6-digit code to ${email}.`,
  createAccount: 'Create an account',
  goToAccount: 'Go to your account',
  backToHome: 'Back to home',

  // --- The states Figma doesn't draw (all Not drawn).
  /** What a screen reader hears while the order is read. */
  loading: 'Loading your order',
  /** The heading while the payment is still being confirmed; the Worker's own words follow it. */
  pendingTitle: 'We’re confirming your payment',
  /** The heading over the Worker's "not completed" words, with nothing in the bag to go back to. */
  notPaidTitle: 'This order wasn’t completed',
  /** The heading over "We couldn't find that order." (the Worker's words). */
  notFoundTitle: 'Order not found',
  /** Opened with no link token and nobody signed in (a mail scanner can drop what follows `#`). */
  noLink: 'To see this order, open the link in your confirmation email again, or log in.',
  logIn: 'Log in',
  /** The order couldn't be read (no answer, or one the page can't read). */
  fault: 'We couldn’t load your order just now. Please try again.',
  tryAgain: 'Try again',
} as const

/** The printable receipt (WQ134). Figma draws none: every word here is Not drawn, a draft for Wayne. */
export const RECEIPT_COPY = {
  pageTitle: 'Receipt',
  receipt: 'Receipt',
  club: 'The Paddock Wellness Club',
  orderLine: (orderNumber: string): string => `Order number: ${orderNumber}`,
  date: (day: string): string => `Date: ${day}`,
  billedTo: 'Billed to',
  item: 'Item',
  amount: 'Amount',
  /** "Paid by Visa •••• 1234". */
  paidBy: (card: string): string => `Paid by ${card}`,
  /** W92b: an order paid at the Paddock: by a card that kept no details (the card reader, the saved card), or in cash. */
  paidByCard: 'Paid by card',
  paidInCash: 'Paid in cash',
  /** Nothing went to a card: credits, store credit or a gift card paid it all. */
  nothingByCard: 'No card payment was taken for this order.',
  partlyRefunded: 'Part of this order has since been refunded.',
  refunded: 'This order has since been refunded.',
  /** W94b (WQ258a): under the club's name and address. */
  vatNumber: `VAT no. ${VAT_NUMBER}`,
  /** W94b (WQ263): under the total, the Worker's figure ("Includes VAT at 20%: £7.50"). */
  vatIncluded: (amount: string): string => `Includes VAT at ${VAT_RATE_PERCENT}%: ${amount}`,
  /** W94b: a receipt on which nothing carries VAT (a gift card alone, places on credits alone). */
  noVat: 'No VAT on this receipt',
  print: 'Print or save as PDF',
  backToOrder: 'Back to your order',
} as const

/**
 * A guest's waiver page (Figma 02 Designs - Stage 1: "Guest waiver — Sign" 989:5376 / 1031:10759, "Signed" 989:5803 /
 * 1177:19553, "Link no longer valid" 989:6191 / 1031:11942; WaiverSummary 1031:11761), copied as typed. The waiver's
 * own text is Sanity's (the Health & Safety info page), never written here.
 */
export const WAIVER_COPY = {
  /** Not drawn: the browser tab's title. */
  pageTitle: 'Waiver',

  // --- Sign.
  consent: 'Waiver Consent',
  bookedYouIn: (firstName: string, bookedBy: string): string => `Hi ${firstName}, ${bookedBy} has booked you in.`,
  /** Not drawn: the read gave no booker's name. */
  youAreBookedIn: (firstName: string): string => `Hi ${firstName}, you’ve been booked in.`,
  pleaseSign: 'Please sign the waiver before your visit. It only takes a couple of minutes.',
  confirm: 'I confirm I have read and accept The Paddock waiver and Safety Terms.',
  /**
   * Not drawn: the one tick for an event with a waiver of its own, which is signed with it (Figma draws no event
   * guest's page). The checkout's own name for that waiver, added to Figma's sentence.
   */
  confirmWithEvent: 'I confirm I have read and accept The Paddock waiver and Safety Terms, and the Event Waiver.',
  /**
   * Not drawn, a draft for Wayne (W90d4, WQ178): the tick for an event that asks only its own waiver (its Sauna & Cold
   * Plunge Disclaimer switch is off), so The Paddock's own isn't on the page. Figma's sentence, naming that waiver alone.
   */
  confirmEventOnly: 'I confirm I have read and accept the Event Waiver.',
  /** Not drawn: the event's own waiver's heading on this page (the checkout's name for it, lib/checkout/words.ts). */
  eventWaiver: 'Event Waiver',
  signWaiver: 'Sign waiver',
  /** Not drawn: Sign pressed with the box unticked (Figma's Checkbox has Error=yes, with no words for this page). */
  tickFirst: 'Please tick the box to confirm you have read and accept the waiver.',
  /** Not drawn (WQ109): what a screen reader hears while it is signed. */
  signing: 'Signing your waiver',
  /**
   * Not drawn: Sign had no answer, or one the page can't read. It never says the waiver was or wasn't signed (pressing
   * again is safe: a waiver already signed answers as signed).
   */
  signFault: 'We couldn’t reach The Paddock just now. Please try again.',

  // --- The booking beside it (the desktop's card, the phone's WaiverSummary bar).
  yourBooking: 'Your booking',
  /** "60 min - Public - Booked by Bob Test". */
  minutes: (minutes: number): string => `${minutes} min`,
  publicKind: 'Public',
  privateKind: 'Private',
  bookedBy: (name: string): string => `Booked by ${name}`,
  addToCalendar: 'Add to calendar',

  // --- Signed.
  signed: 'Waiver signed',
  allSet: (firstName: string): string => `Thanks ${firstName}, you’re all set.`,
  emailedCopy: (email: string): string => `We’ve emailed a copy of your signed waiver to ${email}.`,
  seeYouOn: (day: string): string => `See you on ${day}.`,
  /** The Save your details card's sentence here (the confirmation page's is another). */
  saveYourDetailsBody: (email: string): string => `Create an account with ${email} to book and manage your own visits.`,
  /**
   * Not drawn (W90d4, WQ184; the words are Wayne's): the line under the thanks for a guest whose email already has an
   * account, "Have an account? Log in to see your bookings.": `logIn` between the two is the press that opens sign-in
   * with their email filled in.
   */
  haveAnAccount: 'Have an account? ',
  logIn: 'Log in',
  toSeeYourBookings: ' to see your bookings.',
  visit: 'Visit The Paddock',

  // --- Link no longer valid.
  waiver: 'Waiver',
  noLongerValid: 'This link is no longer valid.',
  noLongerValidBody: 'This booking has already taken place or has been cancelled, so the waiver can’t be signed. If you’ve been booked in again, look out for a new email.',
  needHelp: 'Need help?',
  /** "Contact us at info@… and we’ll sort it out.": the address between them is a mail link. */
  contactBefore: 'Contact us at ',
  contactAfter: ' and we’ll sort it out.',
  /** The club's address as Figma types it. */
  helpEmail: 'info@thepaddockwellnessclub.co.uk',

  // --- The states Figma doesn't draw (all Not drawn).
  /** What a screen reader hears while the page is read. */
  loading: 'Loading your waiver',
  /** The page couldn't be read (no answer, or one the page can't read), or the waiver's own text couldn't be. */
  fault: 'We couldn’t load your waiver just now. Please try again.',
  tryAgain: 'Try again',
} as const
