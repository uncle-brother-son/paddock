// Brief W92o (the W92 account plan's W92o; G12; L-A12; WQ243, WQ244): what Close my account and Download my data say when
// the Worker refuses a press, and the words of the data's own file. The customer's words, never staff's: drafted here, the
// lead and Wayne settle them on the preview (WQ139). Curly apostrophes, as the account's other words
// (words-apostrophes.test.ts holds this file to it). The page's own sentences (each thing to sort out first, what closing
// does, and the day after a change of email, which a press is refused with too) are in lib/account/words.ts, from the facts
// the Worker answers. The emails' words are with the other emails' (email/compose.ts).
import 'server-only'
import { ACCOUNT_CLOSE_REFUSALS, type AccountCloseRefusal, type AccountCloseRefusalReason, type ApiErrorCode } from '@/contracts'
import { ACCOUNT_CLOSE_COPY } from '@/lib/account/words'
import { yearDayLine } from '@/lib/dates'
import { ApiError } from '@/server/http/errors'
import { ACCOUNT_WORDS } from './account-words'
import { CUSTOMER_EMAIL_WORDS } from './email-words'

/** The reasons, as the contract has them (the test holds the two to each other). */
export const CLOSE_REFUSALS: readonly AccountCloseRefusalReason[] = ACCOUNT_CLOSE_REFUSALS

export const ACCOUNT_CLOSE_WORDS = {
  /** `customer_close` off (L-A2): W92e's sentence. */
  switchedOff: ACCOUNT_WORDS.switchedOff,
  /** WQ254: the account's email changed in the last seven days. `waitUntil`: the first day this can be done (email-wait.ts). */
  emailChanged: (waitUntil: string): string => ACCOUNT_CLOSE_COPY.emailChanged(yearDayLine(waitUntil)),
  /** Something came up since the page was opened (a booking made at the desk, say). Shown over the new list. */
  blocked: 'There’s something to sort out before you can close your account. Please take a look and try again.',
  /** Q18: the passes are no longer what the customer confirmed. Shown over the new figures. */
  figuresChanged: 'Your passes have changed since you opened this. Please check them and confirm again.',
  /** Change email's sentence for a wrong code (drawn on the sign-in popup). */
  codeWrong: 'That code isn’t right or has expired. Check the latest email, or resend a new code.',
  /** No code that can be used: ten minutes have gone, or five wrong tries. */
  codeExpired: 'That code can’t be used any more. Please resend a new code.',
  /** Another code inside a minute (the sign-in's own sentence). */
  codeTooSoon: 'Please wait a minute before asking for another code.',
  /** Five codes in an hour. */
  codesAllSent: 'We’ve sent you 5 codes in the last hour. Please wait a while before asking for another.',
  /** WQ244: one copy an hour. */
  exportTooSoon: 'You can ask for one copy an hour. Please try again a little later.',
  /** The limiter: the card presses' sentence. */
  tooManyTries: CUSTOMER_EMAIL_WORDS.tooManyTries,
  /** The database rolled the press back: nothing was changed. */
  tryAgain: 'Nothing has changed. Please try again.',
} as const

/** What the copy of their data says to be read (data-export.ts), beside the account pages' own words (lib/account/words.ts). */
export const DATA_FILE_WORDS = {
  title: 'Your data',
  intro: (day: string): string => `A copy of the details, bookings and orders The Paddock Wellness Club holds for you, as of ${day}.`,
  yes: 'Yes',
  no: 'No',
  yesSince: (moment: string): string => `Yes, since ${moment}`,
  status: 'Status',
  when: 'When',

  details: 'Your details',
  name: 'Name',
  dateOfBirth: 'Date of birth',
  accountMade: 'Account made',
  preferences: 'Your preferences',

  memberships: 'Memberships',
  noMemberships: 'No memberships.',
  noPasses: 'No session passes.',
  sessions: 'Sessions',
  bought: 'Bought',
  expires: 'Expires',
  usedUp: 'Used up',

  bookings: 'Bookings',
  noBookings: 'No bookings.',
  session: 'Session',
  events: 'Events',
  noEvents: 'No event bookings.',

  noOrders: 'No orders.',
  placed: 'Placed',
  items: 'Items',
  promoCode: 'Promo code',
  totalPaid: 'Total paid',
  card: 'Card',
  deliveredTo: 'Delivered to',

  waivers: 'Waivers you’ve signed',
  noWaivers: 'No signed waivers.',
  eventWaiver: (event: string): string => `Event Waiver - ${event}`,
  signedFor: 'Signed for',
  yourAccount: 'Your account',
  signed: 'Signed',
  version: 'Version',

  /** W103 (WQ313): the messages sent with the contact form from the account's email. */
  contactMessages: 'Messages you’ve sent us',
  noContactMessages: 'No messages.',
  sent: 'Sent',
  orderNumber: 'Order number',
  message: 'Message',

  /** What the file leaves out, said at its end. */
  leftOut: 'What isn’t in this copy',
  leftOutGuests: 'The names and details of anyone you booked for: they’re counted, not named.',
  leftOutGiftCards: 'The codes of gift cards you’ve bought, and who they were for.',
  leftOutCard: 'Your full card number, which we never see or keep.',
  leftOutNotes: 'Notes our team have made.',
  askUs: 'If you’d like anything else we hold about you, or something here is wrong, reply to the email this came with and we’ll help.',
} as const

/**
 * A refusal in the website's words: its reason and words in `details` (contracts `accountCloseRefusalSchema`), with the
 * page's new figures or the next time it can be asked, and the field it names. `logDetail`: what the Worker's log says
 * of it, never the answer.
 */
export function closeRefusal(
  code: ApiErrorCode,
  reason: AccountCloseRefusalReason,
  message: string,
  extras: { field?: string; logDetail?: string } & Pick<AccountCloseRefusal, 'kinds' | 'quote' | 'againAt'> = {}
): ApiError {
  const { field, logDetail, ...rest } = extras
  const details: AccountCloseRefusal = { reason, message, ...rest }
  return new ApiError(code, message, { ...(field !== undefined ? { field } : {}), details, ...(logDetail !== undefined ? { logDetail } : {}) })
}
