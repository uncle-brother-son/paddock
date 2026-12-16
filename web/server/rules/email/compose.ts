// Brief W89f items 3 and 4 (WQ137, WQ135, L11, L12): an outbox row (outbox.ts) made into its email when it is sent,
// from the database as it is then. A row whose email no longer makes sense is ended with nothing sent (`skip`): a
// guest removed, a booking cancelled, a waiver already signed before its invite went, a gift card voided. Each kind:
//  - order_confirmation: the order read the confirmation page uses (order-view.ts), as a guest's link sees it; "View
//    your order" and Download receipt are the order's link (L11: signed, never stored, 400 days); an .ics per booking
//    and event is attached (W89a plan 6.2);
//  - guest_waiver / guest_waiver_signed: the guest's waiver page read (guest-waiver.ts) and its link; the invite only
//    while there is something to sign, the copy only once it is signed (WQ135: a link to the signed page, no copy of the
//    waiver attached; the .ics is);
//  - gift_card: the one email with a gift card's code (L12), to its recipient or to the buyer when it is for them;
//  - membership_welcome: the plan, billing, credits, next payment and the card that renews it;
//  - staff_new_order: what an order needs sending or getting ready, to the club's address;
//  - W92f: booking_cancelled / event_booking_cancelled: the customer's own cancel online, the session or event and what
//    came back (the cancel's figures, kept on the row); guest_booking_cancelled: each guest told the booking they were
//    on is cancelled. Only while the booking (or the place) is cancelled. W92p (D1, item 3): a desk cancel's too (what
//    went to the card or in cash said as well; a guest told who cancelled), and each attaches the cancel's .ics (the
//    booking's own UID, METHOD:CANCEL, SEQUENCE one higher: cancelCalendar) while the session is still to come. W92q
//    (WQ262): the customer told who cancelled (the desk, the club, the lapse); a guest taken off a booking that goes on
//    (Remove Guest, whose place is gone: the row keeps the booking and the name; an event's places) told that instead.
//  - W92g: membership_cancel_scheduled: the customer's own Cancel membership, the day it ends and the payments still
//    to take (the cancel's figures, kept on the row), only while the cancel stands as it was made;
//    membership_cancel_undone: their Keep my membership, with the next payment, only while it is no longer set to end.
//  - W92j: email_changed_notice: a customer's email was changed; to the address the record held before (kept on the
//    row), naming the new one, with no link.
//  - W92lmn: booking_moved: the customer's own move: the new time, the old one, and what it cost or gave back (the move's
//    figures, kept on the row); guest_booking_moved: each guest told the new time, nothing of the money. Only while the
//    booking is still where that move took it. booking_confirmed (WQ247): a Payment needed booking its customer paid for.
//    W94a (WQ257): both moved emails attach the new time's .ics, the booking's own UID with its revision (movedCalendar);
//    these three and the three cancellations name the session (or event) as the order confirmation's booking card names
//    it, Label 12 (`sessionName`).
//  - W92p: event_moved / guest_event_moved (item 4): an event whose start or end staff changed, its new time and the old,
//    with its calendar file at the new revision, only while that change is the latest and the event still to come;
//    booking_reminder / guest_booking_reminder (item 1, WQ261): 24 hours before, the session (or event), its time, length
//    and people, a waiver still to sign, Before you arrive and Find us, and its calendar file (the Add to calendar UID and
//    revision); a guest's with their own "Don't send me reminders" link. Only while it is still at that start.
//  - W92o: account_close_code: the six digits a customer closes their account with, only while they still work;
//    account_closed: the account is closed, with the pass sessions lost, to the address the account had (both kept on the
//    row); data_export (WQ244): the copy of their data, two files made now from the database (customer/data-export.ts).
//    Nothing goes to the address a closed record is left with (`TO_NOBODY`).
//  - W92z2 (N-emails 5): booking_guest_removed / event_places_removed: the booker told who the desk took off their
//    booking (a guest; some of an event booking's places) and what came back, whatever has happened to it since.
//  - W102: contact_message: a message sent with the Contact page's form, every field, to the email in Site Settings (kept
//    on the row; the club's reply-to address when there was none), whose replies go to the sender;
//    contact_message_received: the sender told it arrived. It never repeats what they wrote, nor the name they gave: anyone
//    can type anyone's address into the form.
//  - W103 (WQ315), a membership payment that failed (payment-emails.ts): booking_payment_needed: the bookings it left to be
//    paid for, each with its pay-by time, those still to pay when it is sent; membership_payment_failed: what wasn't taken,
//    which try it was and the next, only while the membership still owes it and no later try has failed; membership_ended:
//    Stripe gave up, so it has ended: the credits gone, and its bookings still to be paid for.
// A link's token is signed as at the row's own time, so every try makes the same email (Resend's key refuses a
// different one for the same key: drain.ts).
// W90b2 (the W90b review's S5; the lead's call): a link's token goes after `#`, never in the path or the query:
// `/checkout/confirmation/<order>#token=…`, `/checkout/confirmation/<order>/receipt#token=…` and `/waiver#<link>`. What
// follows `#` stays in the browser, so a token is in no request line, no Referer and no stored request log (Cloudflare
// keeps each request's address and headers; its own redaction left some tokens whole). The page reads `location.hash`
// and sends the token in a request's body, as every link route takes it.
// W89f2 (WQ146, WQ147): the confirmation's product, event and gift card cards, and the welcome's plan card, show their
// first picture from Sanity, read when the email is made (pictures.ts), best-effort: a read that fails or is late leaves
// the boxes empty and the email still goes. So a later try can differ from an earlier one by its pictures; a try whose
// answer was lost and is made again differently is answered "key already used" by Resend, which drain.ts reads as sent
// only when an earlier try of that row had no answer (W90b2, S6), so it is still sent once.
import 'server-only'
import { createElement, type ReactElement } from 'react'
import { render, toPlainText } from 'react-email'
import type { OrderView, WaiverViewOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { ORDER_TOKEN_DAYS, signLinkToken, signRemindersLinkWith, signWaiverLinkWith } from '@/server/http/link-token'
import { CODE_MINUTES, CODE_TRIES } from '@/server/rules/customer/close-code'
import { dataFileOf, dataHeldOn, type HeldData } from '@/server/rules/customer/data-export'
import { EXTRA_WAIVER_OUTSTANDING_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { MINIMUM_TERM_MONTHS } from '@/server/rules/memberships/cancel'
import { openSteps } from '@/server/rules/memberships/left'
import { calendarFacts, calendarRevisionSql, eventRevisionSql, readOrderView } from '@/server/rules/orders/order-view'
import { londonIso } from '@/server/rules/shop/events'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { readWaiverView } from '@/server/rules/waivers/guest-waiver'
import { icsCancelFile, icsFile, icsFileName, placeCalendarFacts, type CalendarFacts } from '@/lib/calendar/ics'
import { contactSubjectLabel } from '@/lib/contact/subjects'
import { dayMonthLine, inLondon, londonDay, whenLine, yearDayLine } from '@/lib/dates'
import { DataFile } from '@/lib/email/data-file'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { OrderConfirmationEmail, ORDER_CONFIRMATION_WORDS, type CardRow, type OrderConfirmationProps, type PurchaseCard } from '@/lib/email/order-confirmation'
import { CLUB_ADDRESS } from '@/lib/email/parts'
import { ReminderEmail, REMINDER_EMAIL_WORDS, type ReminderEmailProps } from '@/lib/email/reminder-email'
import { GuestWaiverInviteEmail, SignedWaiverCopyEmail, WAIVER_EMAIL_WORDS } from '@/lib/email/waiver-emails'
import { pounds } from '@/lib/shop/money'
import type { CancelledFacts } from './cancel-emails'
import type { MovedFacts } from './change-emails'
import { closeCodeOf } from './close-emails'
import { maskedAddress } from './masked-address'
import type { OutboxRow } from './outbox'
import { OWN_REMINDERS_OFF, START_KEY_SQL } from './reminders'
import { MOVE_CLAIM_OPEN } from './sql'
import { NO_PICTURES, readEmailPictures, type EmailPicture, type PictureAnswer, type PictureAsk, type PictureFetch, type SanityPlace } from './pictures'

/** What the emails need from outside the database: the site's address for links and pictures, and the Worker's settings. */
export interface EmailConfig {
  /** W89f2: where the cards' pictures are read (Sanity's project and dataset); null: every box empty. */
  sanity: SanityPlace | null
  /** W89f2, tests only: Sanity's answer for the pictures, in place of the real read; and its time limit. */
  pictureFetch?: PictureFetch
  pictureTimeoutMs?: number
  /** The site's origin, no trailing slash ("https://thepaddockwellnessclub.co.uk"; a test copy's own on the preview). */
  site: string
  /** LINK_SIGNING_SECRET: the order's and the waivers' links. Unset, no email with a link can be made (tried again). */
  linkSecret: string | null
  /** The club's address: replies go there, and Get help with this order writes to it (L23). */
  clubAddress: string | null
  /** Where the staff's "new order to fulfil" goes. */
  staffAddress: string | null
}

export interface Attachment {
  filename: string
  content: string
  contentType: string
}

export interface ComposedEmail {
  to: string
  subject: string
  html: string
  text: string
  attachments: Attachment[]
  /** W102: where replies go, when it isn't the club's address: a contact form message's sender. */
  replyTo?: string
}

/** The row's email, nothing to send (and why, kept on the row), or a fault to try again (`retry`) or to give up on. */
/**
 * `wait` (W92g): not yet, and not a failed try: what the email says isn't settled (a membership's change still with
 * Stripe). The drain lets the row go uncounted, and a later run makes it again.
 */
export type Composed =
  | { kind: 'email'; email: ComposedEmail }
  | { kind: 'skip'; reason: string }
  | { kind: 'fault'; error: string; retry: boolean }
  | { kind: 'wait'; why: string }

/** The lead's drafts for the generic-format emails (WQ139: Wayne approves them on the preview). */
export const GENERIC_WORDS = {
  giftCard: {
    subjectToRecipient: (from: string) => `${from} has sent you a gift card for The Paddock`,
    subjectToBuyer: 'Your gift card for The Paddock',
    titleToRecipient: 'You’ve been sent a gift card',
    titleToBuyer: 'Your gift card',
    introToRecipient: (to: string, from: string) => `Hi ${to}, ${from} has sent you a gift card for The Paddock Wellness Club.`,
    introToBuyer: (to: string) => `Hi ${to}, here is your gift card for The Paddock Wellness Club.`,
    theirMessage: 'Their message:',
    yourMessage: 'Your message:',
    yourGiftCard: 'Your gift card:',
    value: (amount: string) => `Value: ${amount}`,
    useBy: (day: string) => `Use by: ${day}`,
    howToUse: 'Enter the code at checkout on our website, or show this email at the desk.',
    button: 'Book a session',
  },
  welcome: {
    subject: 'Welcome to The Paddock',
    title: 'Welcome to the Paddock',
    intro: (name: string, plan: string) => `Hi ${name}, your ${plan} membership has started.`,
    // W89f2 (WQ147): the plan is on a card as the confirmation's (`membershipCard`), its billing the card's subline.
    sessions: (count: number | null) => (count === null ? 'Sessions: unlimited' : `Sessions: ${count} a month`),
    addOns: (count: number) => `Add-ons: ${count} a month`,
    nextPayment: (day: string) => `Next payment: ${day}`,
    card: (card: string) => `Card on file: ${card}`,
    minimumTerm: (months: number) => `Minimum term: ${months} months`,
    button: 'Book a session',
  },
  staff: {
    subject: (orderNumber: string) => `New order to fulfil: ${orderNumber}`,
    title: 'New order to fulfil',
    intro: (orderNumber: string, who: string) => `${orderNumber} from ${who} has something to send or get ready.`,
    toFulfil: 'To fulfil:',
    delivery: 'Delivery:',
    collect: 'Collect from the club',
    physicalGiftCard: (amount: string) => `Gift card ${amount} (physical)`,
  },
  /**
   * W92f: a customer's own cancel online (the lead's drafts for Wayne: no cancel email is drawn). What came back is
   * said as the Cancel booking popup says it (Figma 1135:10658): store credit, the session credit, and the popup's
   * note on store credit.
   */
  cancelled: {
    bookingSubject: 'Your booking is cancelled',
    bookingTitle: 'Your booking is cancelled',
    bookingIntro: (name: string) => `Hi ${name}, your booking at the Paddock is cancelled.`,
    eventSubject: 'Your event booking is cancelled',
    eventTitle: 'Your event booking is cancelled',
    eventIntro: (name: string) => `Hi ${name}, your event booking at the Paddock is cancelled.`,
    /**
     * W92q (WQ262): the customer told who cancelled when it wasn't them (their own cancel online keeps the two above):
     * staff, the club (Block Session / Block Day, a whole event), or the Payment needed lapse. Drafts for Wayne.
     */
    bookingIntroDesk: (name: string) => `Hi ${name}, your booking at the Paddock has been cancelled by our team.`,
    eventIntroDesk: (name: string) => `Hi ${name}, your event booking at the Paddock has been cancelled by our team.`,
    bookingIntroClub: (name: string) => `Hi ${name}, we’re sorry, but the Paddock has had to cancel this session, so your booking is cancelled.`,
    eventIntroClub: (name: string) => `Hi ${name}, we’re sorry, but the Paddock has had to cancel this event, so your booking is cancelled.`,
    bookingIntroLapse: (name: string) => `Hi ${name}, your booking at the Paddock has been released, as it wasn’t paid for by its deadline.`,
    /** To each guest with an email on the places cancelled (the plan's "Bob cancelled the booking"). */
    guestSubject: 'Your place at The Paddock is cancelled',
    guestTitle: 'Your place is cancelled',
    guestIntro: (guest: string, bookedBy: string) => `Hi ${guest}, ${bookedBy} has cancelled the booking, so your place is cancelled too. You don’t need to do anything.`,
    /** W92p (D1): a guest whose booking staff cancelled (at the booker's ask, or as not paid for in time): not "Sam has cancelled". Draft for Wayne. */
    guestIntroDesk: (guest: string, bookedBy: string) => `Hi ${guest}, the booking ${bookedBy} made is cancelled, so your place is cancelled too. You don’t need to do anything.`,
    /** W92p (D1): the club cancelled it (Block Session / Block Day, a whole event). Drafts for Wayne. */
    guestIntroClubSession: (guest: string) => `Hi ${guest}, the Paddock has had to cancel this session, so your place is cancelled. You don’t need to do anything.`,
    guestIntroClubEvent: (guest: string) => `Hi ${guest}, the Paddock has had to cancel this event, so your place is cancelled. You don’t need to do anything.`,
    /**
     * W92q (WQ262): a guest taken off a booking that goes on (Remove Guest at the desk, or some places of an event booking
     * cancelled), not told the booking is cancelled: by the desk, or by the booker online. Drafts for Wayne.
     */
    guestIntroRemovedDesk: (guest: string, bookedBy: string) => `Hi ${guest}, you’ve been taken off the booking ${bookedBy} made, so your place is cancelled. You don’t need to do anything.`,
    guestIntroRemoved: (guest: string, bookedBy: string) => `Hi ${guest}, ${bookedBy} has taken you off their booking, so your place is cancelled. You don’t need to do anything.`,
    /** As the waiver emails head the session or the event. */
    yourSession: 'Your session:',
    yourEvent: 'Your event:',
    whatComesBack: 'What you get back:',
    storeCredit: (amount: string) => `${amount} added to your store credit`,
    /** W92p: money a desk cancel or move sent back to the card, or handed back in cash. Drafts for Wayne. */
    card: (amount: string) => `${amount} back to your card`,
    cash: (amount: string) => `${amount} given back in cash`,
    sessionCredit: 'Your session credit is back',
    passSession: 'Your pass session is back',
    addOnCredits: (count: number) => (count === 1 ? '1 add-on credit is back' : `${count} add-on credits are back`),
    storeCreditNote: 'Store credit never expires and can be used on anything at checkout.',
    button: 'Book a session',
  },
  /**
   * W92z2 (N-emails 5; Wayne, 14 Dec): the booker told when the desk takes a guest off their session booking, or some of
   * their event booking's places (all of them is a cancel, with its own email). Drafts for Wayne (neither is drawn): who
   * was taken off, the session or event, and what came back, said as a cancel's email says it (`cancelled`).
   */
  takenOff: {
    guestSubject: 'A guest has been taken off your booking',
    guestTitle: 'A guest has been taken off your booking',
    guestIntro: (name: string) => `Hi ${name}, our team has taken a guest off your booking at the Paddock.`,
    placesSubject: (count: number) => (count === 1 ? 'A place has been taken off your event booking' : 'Places have been taken off your event booking'),
    placesIntro: (name: string, count: number) => `Hi ${name}, our team has taken ${count === 1 ? 'a place' : `${count} places`} off your event booking at the Paddock.`,
    who: 'Taken off:',
  },
  /**
   * W92g: a customer's own Cancel membership and Keep my membership (drafts for Wayne: no membership email is drawn). The
   * day it ends and the payments left are said as the Cancel membership popup says them (Figma 1170:12354; the lead's
   * G20 sentence for the payments), the day being the first day it no longer covers, as the popup's.
   */
  membershipCancel: {
    endingSubject: 'Your membership is set to end',
    endingTitle: 'Your membership is set to end',
    endingIntro: (name: string, plan: string, endsOn: string) => `Hi ${name}, your ${plan} membership will end on ${endsOn}.`,
    whatHappensNow: 'What happens now:',
    noMorePayments: 'There are no more payments to make.',
    /** The lead's G20 draft. */
    paymentsLeft: (count: number, amount: string, days: string) => `You have ${count} more payment${count === 1 ? '' : 's'} of ${amount} to make, on ${days}.`,
    creditsUntil: 'You can use your credits until then.',
    bookingsFrom: (day: string) => `Bookings from ${day} will need paying for or cancelling.`,
    changeYourMind: 'Changed your mind? You can keep your membership any time before then, from your account.',
    keptSubject: 'Your membership is carrying on',
    keptTitle: 'Your membership is carrying on',
    keptIntro: (name: string, plan: string) => `Hi ${name}, your ${plan} membership is no longer set to end. It carries on as before.`,
    nextPayment: 'Your next payment:',
    paymentOn: (amount: string, day: string) => `${amount} on ${day}`,
    button: 'View your membership',
  },
  /**
   * W92j (Q-A6 / WQ238): the notice to the OLD address when a customer's email is changed (drafts for Wayne: no such
   * email is drawn; WQ238's own draft is "Your email was changed to <new>. If this wasn't you, contact us."). No button
   * and no link into the account: whoever reads the old address's inbox is told, and asked to reply, nothing more. It
   * has no help line of its own ("If you have any questions, you can contact us by replying to this email."): its last
   * paragraph is that line, said once.
   */
  emailChanged: {
    subject: 'Your email address was changed',
    title: 'Your email address was changed',
    intro: (name: string, to: string) => `Hi ${name}, the email address for your account at The Paddock Wellness Club was changed to ${to}.`,
    fromNowOn: 'From now on, we’ll send your booking and order emails there, and it’s the address to sign in with.',
    notYou: 'If this wasn’t you, reply to this email straight away and we’ll help.',
  },
  /**
   * W92lmn (W92m): a customer's own move online, and each guest's copy of it (drafts for Wayne: neither is drawn). What was
   * given back is said as the cancel's email says it (`cancelled`). A guest is told the new time and nothing of the money,
   * and has no button: the booking isn't theirs to open.
   */
  bookingMoved: {
    subject: 'Your booking has moved',
    title: 'Your booking has moved',
    intro: (name: string) => `Hi ${name}, your booking at the Paddock has moved to a new time.`,
    guestSubject: 'Your session at The Paddock has moved',
    guestTitle: 'Your session has moved',
    guestIntro: (guest: string, bookedBy: string) => `Hi ${guest}, ${bookedBy} has moved the booking, so your session is at a new time.`,
    /** W92z2 (N-emails 1): a move made at the desk, where the booker moved nothing. Draft for Wayne. */
    guestIntroDesk: (guest: string, bookedBy: string) => `Hi ${guest}, the booking ${bookedBy} made has moved to a new time.`,
    /**
     * W92z2 (M-two-moves): moved and moved back before any email went, with money paid or given back on the way: the
     * customer is told the money, and that the time is the one they knew. Drafts for Wayne.
     */
    backSubject: 'Your booking was moved and moved back',
    backTitle: 'Your booking was moved and moved back',
    backIntro: (name: string) => `Hi ${name}, your booking at the Paddock was moved and then moved back, so it is at the time it was before.`,
    newTime: 'Your new time:',
    oldTime: 'It was:',
    whatYouPaid: 'What you paid:',
    button: 'View your booking',
  },
  /**
   * W92p (item 4): an event whose start or end staff changed, to its booker and each attendee with an email. Drafts for
   * Wayne, from the moved booking's (none is drawn); its sections use `bookingMoved`'s labels.
   */
  eventMoved: {
    subject: 'Your event has moved',
    title: 'Your event has moved',
    intro: (name: string) => `Hi ${name}, your event at the Paddock has moved to a new time.`,
    guestSubject: 'Your event at The Paddock has moved',
    guestTitle: 'Your event has moved',
    guestIntro: (guest: string, bookedBy: string) => `Hi ${guest}, the event ${bookedBy} booked you on has moved to a new time.`,
    /**
     * W92z2 (M-end-only): the finishing time alone changed, and the start is the one they knew: said as that, with the
     * end shown on both lines. Drafts for Wayne.
     */
    endSubject: 'Your event’s finishing time has changed',
    endTitle: 'Your event’s finishing time has changed',
    endIntro: (name: string) => `Hi ${name}, the finishing time of your event at the Paddock has changed. It starts at the same time as before.`,
    endGuestSubject: 'Your event at The Paddock has a new finishing time',
    endGuestIntro: (guest: string, bookedBy: string) => `Hi ${guest}, the finishing time of the event ${bookedBy} booked you on has changed. It starts at the same time as before.`,
  },
  /** W92lmn (WQ247, whose words the subject is): a Payment needed booking its customer paid for online. Draft for Wayne. */
  bookingConfirmed: {
    subject: 'Your booking is confirmed',
    title: 'Your booking is confirmed',
    intro: (name: string) => `Hi ${name}, your payment has gone through and your booking at the Paddock is confirmed.`,
  },
  /**
   * W92o (L-A12): the code a customer closes their account with. Drafts for Wayne, as the two after it (none is drawn). The
   * digits are in the email's own box, as the sign-in email's, and never in its subject: a locked phone shows that.
   */
  closeCode: {
    subject: 'Your code to close your account',
    title: 'Your code to close your account',
    intro: (name: string, minutes: number) => `Hi ${name}, enter this code on our website to close your account at The Paddock Wellness Club. It works for ${minutes} minutes.`,
    notYou: 'If this wasn’t you:',
    staysOpen: 'Don’t share this code with anyone. Your account stays open unless it’s used.',
  },
  /** W92o: the account is closed. Nothing of a membership: one has to have ended first (WQ253). */
  accountClosed: {
    subject: 'Your account is closed',
    title: 'Your account is closed',
    intro: (name: string) => `Hi ${name}, your account at The Paddock Wellness Club is closed. You can no longer sign in to it.`,
    yourPass: 'Your pass:',
    yourPasses: 'Your passes:',
    sessionsLost: (count: number, pass: string) => `The ${count === 1 ? '1 session' : `${count} sessions`} left on your ${pass} pass can no longer be used.`,
    whatWeKeep: 'What we keep:',
    /** The Close account page's sentence (Figma 1067:8100). */
    records: 'We keep records of past orders, payments and signed waivers because the law requires it, but they won’t be linked to your name.',
    removedNow: 'We’re removing your name, email and saved card now.',
    comingBack: 'Changed your mind?',
    welcomeBack: 'You’re always welcome back. You can create a new account any time.',
    notYou: 'If this wasn’t you, reply to this email straight away and we’ll help.',
  },
  /** W92o (WQ244): the copy of their data. The attached file says what it leaves out. */
  dataExport: {
    subject: 'The copy of your data you asked for',
    title: 'Your data',
    intro: (name: string, day: string) => `Hi ${name}, here is a copy of the details, bookings and orders we hold for you, as of ${day}.`,
    attached: 'What’s attached:',
    toRead: (file: string) => `${file}: to read. It opens in any web browser.`,
    forAComputer: (file: string) => `${file}: the same, for a computer to read.`,
    notYou: 'If you didn’t ask for this:',
    tellUs: 'Reply to this email straight away and we’ll help.',
  },
  /** W102: a message sent with the Contact page's form, to the club. Plain, as the new order to fulfil's. */
  contactMessage: {
    subject: (about: string, name: string) => `Contact form: ${about} from ${name}`,
    title: 'New message from the website',
    intro: (name: string) => `${name} has sent a message with the contact form. Reply to this email to answer them.`,
    name: 'Name:',
    email: 'Email:',
    mobile: 'Mobile number:',
    subjectLabel: 'Subject:',
    orderNumber: 'Order number:',
    message: 'Message:',
    notGiven: 'Not given',
  },
  /** W102: and to its sender (the brief's words). */
  contactReceived: {
    subject: 'We’ve got your message',
    title: 'We’ve got your message',
    intro: 'Thanks for getting in touch. We’ll reply within two working days.',
    subjectLabel: 'Subject:',
  },
  /**
   * W103 (WQ315): the three emails about a membership payment that failed. Drafts for Wayne (none is drawn), in the words of
   * the account's Membership page (lib/account/words.ts). A session is headed as a cancel's email heads it (`cancelled`).
   */
  bookingsToPay: {
    subject: (count: number) => (count === 1 ? 'Your booking needs paying for' : 'Your bookings need paying for'),
    intro: (name: string, plan: string, count: number) =>
      count === 1
        ? `Hi ${name}, we couldn’t take the payment for your ${plan} membership, so this booking, made with its credits, now needs paying for.`
        : `Hi ${name}, we couldn’t take the payment for your ${plan} membership, so these ${count} bookings, made with its credits, now need paying for.`,
    payBy: (when: string) => `Pay by ${when}`,
    whatToDo: 'What to do:',
    payOrLose: (count: number) =>
      count === 1 ? 'Pay for it in your account. If it isn’t paid for in time, it will be cancelled.' : 'Pay for each one in your account. Any not paid for in time will be cancelled.',
    orMembership: (count: number) => `If your membership payment goes through first, ${count === 1 ? 'your booking is' : 'your bookings are'} confirmed again and there’s nothing to pay.`,
    button: (count: number) => (count === 1 ? 'View your booking' : 'View your bookings'),
  },
  paymentFailed: {
    subject: 'We couldn’t take your membership payment',
    title: 'We couldn’t take your membership payment',
    intro: (name: string, amount: string, plan: string, day: string) => `Hi ${name}, we couldn’t take ${amount} for your ${plan} membership on ${day}.`,
    whatHappensNow: 'What happens now:',
    /** "That was our first try." */
    thatWas: (attempt: number) => `That was our ${['first', 'second', 'third', 'fourth', 'fifth'][attempt - 1] ?? `${attempt}th`} try.`,
    nextTry: (day: string) => `We’ll try again on ${day}.`,
    lastTry: 'That was our last try, so your membership is about to end.',
    toPutRight: 'To put it right, update your card in your account. You can pay there straight away.',
    button: 'Update your card',
  },
  membershipEnded: {
    subject: 'Your membership has ended',
    title: 'Your membership has ended',
    intro: (name: string, plan: string) => `Hi ${name}, your ${plan} membership has ended because we couldn’t take the payment for it.`,
    whatThisMeans: 'What this means:',
    noMorePayments: 'We won’t try to take any more payments for it.',
    creditsGone: 'Any credits you had left can no longer be used.',
    bookingsToPay: (count: number) =>
      count === 1 ? 'The booking below was made with its credits. If it isn’t paid for in time, it will be cancelled.' : 'The bookings below were made with its credits. Any not paid for in time will be cancelled.',
    comeBack: 'You can rejoin any time, from your account.',
    button: 'Rejoin',
  },
} as const

/** Lines a card or an email shares (drafts where Figma has none). */
export const CARD_WORDS = {
  upcoming: 'Upcoming',
  past: 'Past',
  cancelled: 'Cancelled',
  preparing: 'Preparing',
  fulfilled: 'Fulfilled',
  sent: 'Sent',
  active: 'Active',
  yourPlace: 'Your place',
  /** W92e2 (W92b report 16.8; WQ199): a private hire's price, as a whole, as the confirmation page words it. */
  privateHire: 'Private hire',
  /** W92lmn: what an order paid towards a booking another order made (a guest added, a move, a payment), as the page words it. */
  paidTowards: 'Paid towards this booking',
  memberPrice: ' - Member price',
  waiverAccepted: '(Waiver accepted)',
  waiverSentTo: (email: string) => `(Waiver sent to ${email})`,
  readyOnArrival: '(Ready on arrival)',
  credits: (count: number) => (count === 1 ? '1 credit' : `${count} credits`),
  people: (count: number) => (count === 1 ? '1 person' : `${count} people`),
  addToCalendar: 'Add to calendar',
  onItsWay: 'We’ll email you when it’s on its way.',
  readyToCollect: 'We’ll email you when it’s ready to collect.',
  standard: 'Standard UK Delivery',
  express: 'Express UK Delivery',
  postage: 'Postage',
  digital: 'Digital',
  physical: 'Physical',
  /** W103: an add-on sold on its own at the desk, and what paid for an order when no card's details are known, as the confirmation page words them. */
  paid: 'Paid',
  refunded: 'Refunded',
  cardPaid: 'Card',
  cashPaid: 'Cash',
  sentTo: (name: string | null, email: string, withMessage: boolean) => `Sent to ${name ?? email}${name ? ` at ${email}` : ''}${withMessage ? ' with your message' : ''}`,
  subtotal: 'Subtotal',
  discount: (code: string | null) => (code ? `Discount (${code})` : 'Discount'),
  sessionCredits: 'Session credits',
  addOnCredits: 'Add-on credits',
  storeCredit: 'Store credit',
  giftCard: (last4: string) => `Gift card •••• ${last4}`,
  sessions: (count: number) => (count === 1 ? '1 session' : `${count} sessions`),
  useBy: (day: string) => `Use by ${day}`,
  monthly: (price: string) => `Monthly - ${price} a month`,
  yearly: (price: string) => `Yearly - ${price} a year`,
} as const

const minus = (money: string): string => `−${pounds(money)}`
const someMoney = (money: string): boolean => Number(money) > 0
const titleCase = (word: string): string => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word)
/** "Visa •••• 4242", "Apple Pay"; null when there is no card. */
function cardWords(card: { brand: string | null; last4: string | null; wallet?: string | null } | null): string | null {
  if (!card) return null
  if (card.wallet === 'apple_pay') return 'Apple Pay'
  if (card.wallet === 'google_pay') return 'Google Pay'
  if (!card.last4) return card.brand ? titleCase(card.brand) : null
  return `${card.brand ? titleCase(card.brand) : 'Card'} •••• ${card.last4}`
}

/** Where a posted or collected thing goes, as a card's lines. */
function deliveryLines(delivery: OrderView['delivery']): Array<{ text: string; muted?: boolean }> {
  if (!delivery) return []
  if (delivery.method === 'collect' || !delivery.address) return [{ text: CARD_WORDS.readyToCollect }, { text: STAFF_COLLECT, muted: true }]
  const address = delivery.address
  return [
    { text: CARD_WORDS.onItsWay },
    { text: delivery.method === 'express' ? CARD_WORDS.express : CARD_WORDS.standard, muted: true },
    { text: [address.line1, address.line2, address.city, address.postcode].filter((part) => part).join(', '), muted: true },
  ]
}
const STAFF_COLLECT = GENERIC_WORDS.staff.collect

/** A session's line: "08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people". */
const sessionLine = (b: OrderView['bookings'][number]): string =>
  [whenLine(b.startsAt), `${b.minutes} min`, b.type ? titleCase(b.type) : null, b.band, CARD_WORDS.people(b.people)].filter((part): part is string => Boolean(part)).join(' - ')

/** A seat's or attendee's waiver note: signed, or where its link went. */
const waiverNote = (signed: boolean, email: string | null): string | undefined => (signed ? CARD_WORDS.waiverAccepted : email ? CARD_WORDS.waiverSentTo(email) : undefined)

const tagOf = (status: string, upcoming: boolean): string => (status === 'cancelled' ? CARD_WORDS.cancelled : upcoming ? CARD_WORDS.upcoming : CARD_WORDS.past)

/** What a membership's card shows: the confirmation's and (W89f2, WQ147) the welcome's. */
interface MembershipFacts {
  name: string
  cancelled: boolean
  yearly: boolean
  /** Money text ("45.00"); null when the price isn't known (no card subline then). */
  price: string | null
  /** Session credits a month; null when unlimited. */
  sessionsPerMonth: number | null
  addOnsPerMonth: number
  /** "YYYY-MM-DD". */
  nextPaymentDate: string | null
  /** "Visa •••• 4242". */
  card: string | null
  /** Monthly memberships' minimum term, on the welcome only. */
  minimumTermMonths?: number
}

/** A membership's PurchaseCard: its plan, its billing, its credits, its next payment and the card that renews it. */
function membershipCard(m: MembershipFacts): PurchaseCard {
  return {
    title: m.name,
    tag: m.cancelled ? CARD_WORDS.cancelled : CARD_WORDS.active,
    ...(m.price ? { subline: m.yearly ? CARD_WORDS.yearly(pounds(m.price)) : CARD_WORDS.monthly(pounds(m.price)) } : {}),
    rows: [],
    lines: [
      { text: GENERIC_WORDS.welcome.sessions(m.sessionsPerMonth) },
      ...(m.addOnsPerMonth > 0 ? [{ text: GENERIC_WORDS.welcome.addOns(m.addOnsPerMonth) }] : []),
      ...(m.nextPaymentDate ? [{ text: GENERIC_WORDS.welcome.nextPayment(yearDayLine(m.nextPaymentDate)), muted: true }] : []),
      ...(m.card ? [{ text: GENERIC_WORDS.welcome.card(m.card), muted: true }] : []),
      ...(m.minimumTermMonths !== undefined ? [{ text: GENERIC_WORDS.welcome.minimumTerm(m.minimumTermMonths), muted: true }] : []),
    ],
  }
}

/** A card's picture with its alt text: the editor's, else the card's own title (a mail client showing no pictures reads it). */
const pictured = (picture: EmailPicture | null | undefined, title: string): { picture?: EmailPicture } => (picture ? { picture: { src: picture.src, alt: picture.alt || title } } : {})

/**
 * What the confirmation's cards ask Sanity for (WQ146): products, events, the gift card and (Wayne, 30 Nov: as the
 * welcome's card) a membership's plan. W90d4 (WQ183): and a session's session type and a pass's pass type, whose
 * first image their cards show, as the bag and the confirmation page do.
 */
export function confirmationPictureAsk(order: OrderView): PictureAsk {
  const ids = (values: Array<string | null>): string[] => [...new Set(values.filter((id): id is string => Boolean(id)))]
  return {
    products: ids(order.products.map((p) => p.sanityProductId)),
    events: ids(order.events.map((e) => e.sanityEventId)),
    plans: ids(order.memberships.map((m) => m.sanityPlanId)),
    serviceTypes: ids(order.bookings.map((b) => b.sanityServiceTypeId)),
    passTypes: ids(order.passes.map((p) => p.sanityPassTypeId)),
    giftCard: order.giftCards.length > 0,
  }
}

const GIFT_CARD_TITLE = 'Gift Card'

/** The order confirmation's props from the order read: words only, no sums (the read's are Postgres's). */
/**
 * A digital gift card's "Sent to" line: the recipient's address, or the buyer's own. W92z2 (the W92z audit's
 * N-closed-order-link made the order's customer address null once their account is closed): with no address to name,
 * the line is left out, never "Sent to null".
 */
function sentToLines(card: OrderView['giftCards'][number], buyer: string | null): Array<{ text: string }> {
  const email = card.recipientEmail ?? buyer
  return email === null ? [] : [{ text: CARD_WORDS.sentTo(card.recipientEmail ? card.recipientName : null, email, card.withMessage) }]
}

export function orderConfirmationProps(
  order: OrderView,
  head: { orderNumber: string },
  links: { site: string; viewOrderUrl: string; receiptUrl: string; helpUrl: string | null },
  pictures: PictureAnswer = NO_PICTURES
): OrderConfirmationProps {
  const calendar = (label: string) => [{ label, href: links.viewOrderUrl }]
  const cards: PurchaseCard[] = [
    ...order.memberships.map((m): PurchaseCard => ({
      ...membershipCard({
        name: m.name,
        cancelled: m.status === 'cancelled',
        yearly: m.billing === 'yearly',
        price: m.price,
        sessionsPerMonth: m.unlimited ? null : (m.sessionsPerMonth ?? 0),
        addOnsPerMonth: m.addOnsPerMonth,
        nextPaymentDate: m.nextPaymentDate,
        card: m.renewalCard ? cardWords(m.renewalCard) : null,
      }),
      ...pictured(m.sanityPlanId ? pictures.plans.get(m.sanityPlanId) : null, m.name),
    })),
    ...order.passes.map((p): PurchaseCard => ({
      title: p.name,
      tag: CARD_WORDS.active,
      rows: [{ name: CARD_WORDS.sessions(p.sessions), value: pounds(p.price) }],
      lines: [{ text: CARD_WORDS.useBy(yearDayLine(p.expiryDate)), muted: true }],
      // W90d4 (WQ183): the pass type's first picture, when Sanity has one.
      ...pictured(p.sanityPassTypeId ? pictures.passTypes.get(p.sanityPassTypeId) : null, p.name),
    })),
    ...order.bookings.map((b): PurchaseCard => ({
      title: b.name,
      tag: tagOf(b.status, b.upcoming),
      subline: sessionLine(b),
      rows: [
        // W92e2 (W92b report 16.8; WQ199): a private hire is priced as a whole, so its price is a row of its own, first
        // ("Private hire £105"), as on the confirmation page; its places below carry no figure.
        ...(b.hirePrice !== null ? [{ name: CARD_WORDS.privateHire, value: pounds(b.hirePrice) }] : []),
        ...b.seats.map((seat): CardRow => {
          const note = waiverNote(seat.waiverSigned, seat.holder ? null : seat.email)
          const value = seat.paidBy === 'membership_credit' || seat.paidBy === 'session_pass_credit' ? CARD_WORDS.credits(1) : seat.price !== null ? pounds(seat.price) : undefined
          return { name: seat.holder ? CARD_WORDS.yourPlace : seat.name, ...(note ? { note } : {}), ...(value ? { value } : {}) }
        }),
        // W92lmn: a later order's money for the booking (a guest added online), as on the confirmation page (lib/confirmation/order.ts).
        ...(b.paidTowards !== null ? [{ name: CARD_WORDS.paidTowards, value: pounds(b.paidTowards) }] : []),
        ...b.addons
          .filter((addon) => !addon.removed)
          .map((addon): CardRow => ({
            name: `${addon.name} × ${addon.quantity}`,
            ...(addon.prepared ? { note: CARD_WORDS.readyOnArrival } : {}),
            value: addon.credit ? CARD_WORDS.credits(addon.quantity) : pounds(addon.price),
          })),
      ],
      actions: b.upcoming ? calendar(CARD_WORDS.addToCalendar) : [],
      // W90d4 (WQ183): the session type's first picture, when Sanity has one.
      ...pictured(b.sanityServiceTypeId ? pictures.serviceTypes.get(b.sanityServiceTypeId) : null, b.name),
    })),
    ...order.events.map((e): PurchaseCard => ({
      title: e.name,
      tag: tagOf(e.status, e.upcoming),
      subline: [e.startsAt ? whenLine(e.startsAt) : null, CARD_WORDS.people(e.places)].filter((part): part is string => Boolean(part)).join(' - '),
      rows: e.attendees
        .filter((attendee) => !attendee.cancelled)
        .map((attendee): CardRow => {
          // W90d4 (WQ178): a place asked for nothing (the event's disclaimer switched off, no waiver of its own, and
          // nothing signed before) has no note: nothing was accepted and no link was sent. Otherwise it is signed when
          // nothing it is asked for is outstanding.
          const asked = attendee.waiverSigned !== null || attendee.eventWaiverSigned !== null
          const signed = attendee.waiverSigned !== false && attendee.eventWaiverSigned !== false
          const note = asked ? waiverNote(signed, attendee.holder ? null : attendee.email) : undefined
          return { name: attendee.holder ? `${CARD_WORDS.yourPlace}${attendee.priceLevel === 'public' ? '' : CARD_WORDS.memberPrice}` : attendee.name, ...(note ? { note } : {}), value: pounds(attendee.price) }
        }),
      actions: e.upcoming && e.calendar ? calendar(CARD_WORDS.addToCalendar) : [],
      ...pictured(e.sanityEventId ? pictures.events.get(e.sanityEventId) : null, e.name),
    })),
    ...order.products.map((p): PurchaseCard => ({
      title: p.name,
      tag: p.fulfilled ? CARD_WORDS.fulfilled : CARD_WORDS.preparing,
      rows: [{ name: [p.size, `× ${p.quantity}`].filter((part): part is string => Boolean(part)).join(' - '), value: pounds(p.price) }],
      lines: deliveryLines(order.delivery),
      ...pictured(p.sanityProductId ? pictures.products.get(p.sanityProductId) : null, p.name),
    })),
    // W103: an add-on sold on its own (at the desk only), as the confirmation page shows it (lib/confirmation/order.ts).
    ...order.standaloneAddOns.map((a): PurchaseCard => ({
      title: a.name,
      tag: a.refunded ? CARD_WORDS.refunded : CARD_WORDS.paid,
      rows: [{ name: `× ${a.quantity}`, value: pounds(a.price) }],
    })),
    ...order.giftCards.map((g): PurchaseCard => ({
      title: GIFT_CARD_TITLE,
      // The gallery of its format, as the bag shows it; the picture's words are Sanity's or the title, never its code.
      ...pictured(pictures.giftCard[g.format], GIFT_CARD_TITLE),
      tag: g.format === 'digital' ? CARD_WORDS.sent : CARD_WORDS.preparing,
      rows: [{ name: g.format === 'digital' ? CARD_WORDS.digital : CARD_WORDS.physical, value: pounds(g.amount) }],
      // Where it went, never its code (L12).
      lines: g.format === 'digital' ? sentToLines(g, order.customer.email) : deliveryLines(order.delivery),
    })),
  ]
  const totals = order.totals
  const priceLines: CardRow[] = [
    { name: CARD_WORDS.subtotal, value: pounds(totals.subtotal) },
    ...(someMoney(totals.discount) ? [{ name: CARD_WORDS.discount(totals.promoCode), value: minus(totals.discount) }] : []),
    ...(totals.sessionCredits > 0 ? [{ name: CARD_WORDS.sessionCredits, value: String(totals.sessionCredits) }] : []),
    ...(totals.addOnCredits > 0 ? [{ name: CARD_WORDS.addOnCredits, value: String(totals.addOnCredits) }] : []),
    ...(totals.postage ? [{ name: totals.postage.method === 'express' ? CARD_WORDS.express : totals.postage.method === 'standard' ? CARD_WORDS.standard : CARD_WORDS.postage, value: pounds(totals.postage.amount) }] : []),
    ...(someMoney(totals.storeCredit) ? [{ name: CARD_WORDS.storeCredit, value: minus(totals.storeCredit) }] : []),
    ...totals.giftCards.map((used) => ({ name: CARD_WORDS.giftCard(used.last4), value: minus(used.amount) })),
  ]
  // W103: with no card's details known (cash, or an older card payment), what paid, as the confirmation page says it.
  const card = cardWords(order.card) ?? (order.paidBy === 'card' ? CARD_WORDS.cardPaid : order.paidBy === 'cash' ? CARD_WORDS.cashPaid : null)
  // W90d4 (WQ178): an event's guest counts only when their place is asked for a waiver: one asked for none (the
  // event's disclaimer switched off, no waiver of its own) is emailed no link, so the line would not be true for them.
  const asked = (a: { waiverSigned: boolean | null; eventWaiverSigned: boolean | null }) => a.waiverSigned !== null || a.eventWaiverSigned !== null
  const guests =
    order.bookings.some((b) => b.seats.some((seat) => !seat.holder && seat.email)) || order.events.some((e) => e.attendees.some((a) => !a.holder && a.email && !a.cancelled && asked(a)))
  const visits = order.bookings.length > 0 ? ORDER_CONFIRMATION_WORDS.sessionPoints : order.events.length > 0 ? ORDER_CONFIRMATION_WORDS.eventPoints : null
  return {
    site: links.site,
    orderNumber: head.orderNumber,
    preview: ORDER_CONFIRMATION_WORDS.intro,
    viewOrderUrl: links.viewOrderUrl,
    receiptUrl: links.receiptUrl,
    helpUrl: links.helpUrl,
    posted: order.delivery?.method === 'standard' || order.delivery?.method === 'express',
    cards,
    priceLines,
    total: { note: card && someMoney(totals.totalPaid) ? `(${card})` : null, value: pounds(totals.totalPaid) },
    beforeYouArrive: visits ? [...visits, ...(guests ? [ORDER_CONFIRMATION_WORDS.guestsPoint] : [])] : null,
  }
}

/**
 * What html-to-text (which react-email's `toPlainText` is, and which ships no types) hands a formatter: the element, the
 * walk over its children, and the text being built.
 */
interface TextBuilder {
  /** Adds words to the line being built. White space alone adds one space before the next word, never two, never at a line's end. */
  addInline: (text: string) => void
  openBlock: (options: { leadingLineBreaks: number }) => void
  closeBlock: (options: { trailingLineBreaks: number }) => void
  /** Every formatter by its name, html-to-text's own among them (`anchor`: a link's words, then its address). */
  options: { formatters: { anchor: TextFormatter } }
}
type TextFormatter = (element: { children: unknown[] }, walk: (nodes: unknown[], builder: TextBuilder) => void, builder: TextBuilder, options: Record<string, unknown>) => void

/** Its words stand a space apart from what is before it and after it on the line. */
const apart: TextFormatter = (element, walk, builder) => {
  builder.addInline(' ')
  walk(element.children, builder)
  builder.addInline(' ')
}

/** A link on a line of its own, written as every link is (its words, then its address): the address ends the line. */
const linkOnItsOwnLine: TextFormatter = (element, walk, builder, options) => {
  builder.openBlock({ leadingLineBreaks: 1 })
  builder.options.formatters.anchor(element, walk, builder, options)
  builder.closeBlock({ trailingLineBreaks: 1 })
}

/**
 * W90d3 (W90d2 noticed 1): how the emails' HTML reads as plain text, for a mail client that shows no HTML. The emails
 * are laid out with tables (lib/email), and to the text version a table's rows and cells were nothing: a row's cells,
 * a table's rows and two buttons side by side all ran into one line ("Subtotal£145Standard UK Delivery£4.95",
 * "…#token=abcGet help with this order"). A client that makes its own links from the text then took the next words
 * into the address. So the text is told what those pieces are:
 *  - a table row is a line of its own, and its cells stand a space apart ("Subtotal £145", "• Arrive 10 minutes…");
 *  - a part of a cell that the HTML sets apart with padding of its own (the muted note beside a name) stands apart too;
 *  - a link that stands by itself in a cell (a button, the header's wordmark) is a line of its own, so nothing follows
 *    its address but the line's end.
 * A link inside a sentence stays in its sentence, as it was. The HTML is not changed, and no table is drawn as a grid.
 */
const PLAIN_TEXT = {
  formatters: { apart, linkOnItsOwnLine },
  selectors: [
    { selector: 'tr', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    // A table's first row starts as far below what is above it as the table itself does (html-to-text's own 2 for a table), so every gap between two blocks is as it was.
    { selector: 'tr:first-child', format: 'block', options: { leadingLineBreaks: 2, trailingLineBreaks: 1 } },
    { selector: 'td', format: 'apart' },
    { selector: 'th', format: 'apart' },
    { selector: 'td > span', format: 'apart' },
    // As react-email writes every link (its `plainTextSelectors`): no brackets round the address, and no address after words that are the address.
    { selector: 'td > a', format: 'linkOnItsOwnLine', options: { linkBrackets: false, hideLinkHrefIfSameAsText: true } },
  ],
}

/** An email's plain-text version, from its HTML: what a mail client that shows no HTML shows. */
export function plainTextOf(html: string): string {
  return toPlainText(html, PLAIN_TEXT)
}

async function rendered(element: ReactElement): Promise<{ html: string; text: string }> {
  const html = await render(element)
  return { html, text: plainTextOf(html) }
}

const calendarFile = (facts: CalendarFacts, stampedAt: string): Attachment | null => {
  const content = icsFile(facts, { location: CLUB_ADDRESS, stampedAt })
  return content ? { filename: icsFileName(facts.title), content, contentType: 'text/calendar; charset=utf-8; method=PUBLISH' } : null
}

/**
 * W92p (item 3): a cancel email's calendar file: the booking's (or event booking's) own UID, the times cancelled,
 * METHOD:CANCEL and STATUS:CANCELLED, SEQUENCE one higher than its revision (lib/calendar/ics.ts), so a calendar holding
 * the entry takes it off. Only while the session is still to come, as a confirmation's file is. Stamped when the email
 * was owed.
 */
const cancelCalendar = (facts: CalendarFacts | null, upcoming: boolean, stampedAt: string): Attachment[] => {
  const content = facts && upcoming ? icsCancelFile(facts, { location: CLUB_ADDRESS, stampedAt }) : null
  return facts && content ? [{ filename: icsFileName(facts.title), content, contentType: 'text/calendar; charset=utf-8; method=CANCEL' }] : []
}

/**
 * W92z2 (the W92z audit's M-cal-uid): whose calendar entry an email's file is. A guest's or an attendee's email
 * (`placeId`: the place the row is about) carries their own place's UID (lib/calendar/ics.ts, placeCalendarFacts), the
 * one their waiver page and signed copy gave them (waivers/guest-waiver.ts); the booker's keeps the booking's. So the
 * cancel a guest taken off is sent can't take the entry of anyone else on the booking, whatever address they share.
 */
const entryOf = (facts: CalendarFacts, placeId: string | null): CalendarFacts => (placeId ? placeCalendarFacts(facts, placeId) : facts)

/** The pictures an email asks for, as the config says to read them: best-effort, never an error (pictures.ts). */
const picturesFor = (config: EmailConfig, ask: PictureAsk): Promise<PictureAnswer> =>
  readEmailPictures(config.sanity, ask, { ...(config.pictureFetch ? { fetch: config.pictureFetch } : {}), ...(config.pictureTimeoutMs !== undefined ? { timeoutMs: config.pictureTimeoutMs } : {}) })

const notFound = (err: unknown): boolean => err instanceof ApiError && err.code === 'NOT_FOUND'
const linkMissing: Composed = { kind: 'fault', error: 'LINK_SIGNING_SECRET is not set: the email has links that can’t be signed.', retry: true }

async function orderConfirmation(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.order_id || !row.recipient) return { kind: 'skip', reason: 'no_order' }
  let read
  try {
    read = await readOrderView(db, row.order_id, { guestWithToken: true })
  } catch (err) {
    if (notFound(err)) return { kind: 'skip', reason: 'order_gone' }
    throw err
  }
  if (read.status !== 'confirmed' || !read.order) return { kind: 'skip', reason: 'not_paid' }
  if (!config.linkSecret) return linkMissing
  const token = await signLinkToken('order', row.order_id, ORDER_TOKEN_DAYS, config.linkSecret, Date.parse(row.created_at))
  const viewOrderUrl = `${config.site}/checkout/confirmation/${row.order_id}#token=${token}`
  const pictures = await picturesFor(config, confirmationPictureAsk(read.order))
  const props = orderConfirmationProps(
    read.order,
    read,
    {
      site: config.site,
      viewOrderUrl,
      receiptUrl: `${config.site}/checkout/confirmation/${row.order_id}/receipt#token=${token}`,
      helpUrl: config.clubAddress ? `mailto:${config.clubAddress}?subject=${encodeURIComponent(`Help with order ${read.orderNumber}`)}` : null,
    },
    pictures
  )
  const attachments = [
    ...read.order.bookings.filter((b) => b.upcoming).map((b) => calendarFile(b.calendar, row.created_at)),
    ...read.order.events.filter((e) => e.upcoming && e.calendar).map((e) => calendarFile(e.calendar as CalendarFacts, row.created_at)),
  ].filter((file): file is Attachment => file !== null)
  return { kind: 'email', email: { to: row.recipient, subject: ORDER_CONFIRMATION_WORDS.subject(read.orderNumber), ...(await rendered(createElement(OrderConfirmationEmail, props))), attachments } }
}

/** When a waiver's session or event is: "08:00 - Thursday 12 November - 60 min". */
const waiverWhen = (booking: NonNullable<WaiverViewOutput['booking']>): string =>
  [booking.startsAt ? whenLine(booking.startsAt) : null, booking.minutes ? `${booking.minutes} min` : null].filter((part): part is string => Boolean(part)).join(' - ')

async function waiverEmail(db: Queryable, row: OutboxRow, config: EmailConfig, signed: boolean): Promise<Composed> {
  const kind = row.details.row === 'attendee' ? 'attendee' : 'guest'
  if (!row.subject_id) return { kind: 'skip', reason: 'no_row' }
  const view = await readWaiverView(db, { kind, rowId: row.subject_id })
  // The invite only while there is something to sign; the copy only once it is signed.
  if (view.state !== (signed ? 'signed' : 'sign')) return { kind: 'skip', reason: view.state === 'no_longer_valid' ? 'no_longer_valid' : signed ? 'not_signed' : 'already_signed' }
  if (!view.guest || !view.booking) return { kind: 'skip', reason: 'no_longer_valid' }
  // W90d6 (W90d5 noticed 4): the place's email as the outbox records it, trimmed (it is kept as typed, spaces and all).
  const to = view.guest.email?.trim() || row.recipient
  if (!to) return { kind: 'skip', reason: 'no_email' }
  if (!config.linkSecret) return linkMissing
  const link = await signWaiverLinkWith(kind, row.subject_id, config.linkSecret, Date.parse(row.created_at))
  const base = { site: config.site, guestFirstName: view.guest.firstName, kind: view.booking.kind, what: view.booking.name, when: waiverWhen(view.booking), waiverUrl: `${config.site}/waiver#${link}` }
  if (!signed) {
    // W90d4 (WQ178): `disclaimer` false: an event that asks only its own waiver, so the email doesn't speak of the other.
    const waivers = view.waivers
    const element = createElement(GuestWaiverInviteEmail, { ...base, bookedBy: view.bookedBy ?? '', eventWaiver: Boolean(waivers?.event), disclaimer: Boolean(waivers?.healthAndSafety) })
    return { kind: 'email', email: { to, subject: WAIVER_EMAIL_WORDS.invite.subject, ...(await rendered(element)), attachments: [] } }
  }
  const file = view.booking.calendar ? calendarFile(view.booking.calendar, row.created_at) : null
  return { kind: 'email', email: { to, subject: WAIVER_EMAIL_WORDS.signed.subject, ...(await rendered(createElement(SignedWaiverCopyEmail, base))), attachments: file ? [file] : [] } }
}

/** A digital gift card and who it is from and to. The code is read here and goes only into this email (L12). */
const GIFT_CARD_SQL = `
SELECT gc.code, gc.original_value::text AS amount, to_char(gc.expiry_date, 'YYYY-MM-DD') AS expiry_date, gc.recipient_name, gc.recipient_email,
       gc.gift_message, COALESCE(gc.voided, false) AS voided, gc.fulfillment_method, c.first_name, c.last_name, c.email AS buyer_email
  FROM gift_cards gc
  LEFT JOIN customers c ON c.id = gc.purchaser_id
 WHERE gc.id = $1::uuid`

async function giftCard(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [card] = await db.query<{
    code: string
    amount: string
    expiry_date: string
    recipient_name: string | null
    recipient_email: string | null
    gift_message: string | null
    voided: boolean
    fulfillment_method: string
    first_name: string | null
    last_name: string | null
    buyer_email: string | null
  }>(GIFT_CARD_SQL, [row.subject_id])
  if (!card) return { kind: 'skip', reason: 'gift_card_gone' }
  if (card.voided) return { kind: 'skip', reason: 'gift_card_voided' }
  const words = GENERIC_WORDS.giftCard
  const from = [card.first_name, card.last_name].filter((part) => part && part.trim()).join(' ').trim() || 'Someone'
  const toBuyer = !card.recipient_email?.trim() || card.recipient_email.trim().toLowerCase() === card.buyer_email?.trim().toLowerCase()
  const toName = (toBuyer ? card.first_name : card.recipient_name?.trim().split(/\s+/)[0]) || 'there'
  const message = card.gift_message?.trim() ?? ''
  const props: GenericEmailProps = {
    site: config.site,
    preview: toBuyer ? words.introToBuyer(toName) : words.introToRecipient(toName, from),
    title: toBuyer ? words.titleToBuyer : words.titleToRecipient,
    paragraphs: [toBuyer ? words.introToBuyer(toName) : words.introToRecipient(toName, from)],
    code: card.code,
    sections: [
      ...(message ? [{ label: toBuyer ? words.yourMessage : words.theirMessage, lines: [message] }] : []),
      { label: words.yourGiftCard, lines: [words.value(pounds(card.amount)), words.useBy(yearDayLine(card.expiry_date)), words.howToUse] },
    ],
    button: { label: words.button, href: `${config.site}/book` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: toBuyer ? words.subjectToBuyer : words.subjectToRecipient(from), ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/** A membership this order sold, with its plan, its price, and the customer's saved card (which renews it). */
const MEMBERSHIP_SQL = `
SELECT mp.name, m.billing_frequency, l.unit_price::text AS price, to_char(m.next_renewal_date, 'YYYY-MM-DD') AS next_renewal_date,
       mp.is_unlimited, mp.sessions_included, COALESCE(mp.addons_included, 0) AS addons_included, m.subscription_status,
       c.first_name, c.saved_card_brand, c.saved_card_last4, mp.sanity_plan_id
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
  JOIN customers c ON c.id = m.customer_id
  LEFT JOIN order_line_items l ON l.id = m.order_line_item_id
 WHERE m.id = $1::uuid`

async function membershipWelcome(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<{
    name: string
    billing_frequency: string | null
    price: string | null
    next_renewal_date: string | null
    is_unlimited: boolean
    sessions_included: number | null
    addons_included: number
    subscription_status: string | null
    first_name: string
    saved_card_brand: string | null
    saved_card_last4: string | null
    sanity_plan_id: string | null
  }>(MEMBERSHIP_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  if (m.subscription_status === 'cancelled') return { kind: 'skip', reason: 'membership_cancelled' }
  const words = GENERIC_WORDS.welcome
  const yearly = m.billing_frequency === 'yearly'
  // W89f2 (WQ147): the plan on the confirmation's card, with the plan's picture from Sanity when it has one (WQ146).
  const pictures = await picturesFor(config, { products: [], events: [], plans: m.sanity_plan_id ? [m.sanity_plan_id] : [], giftCard: false })
  const plan = membershipCard({
    name: m.name,
    cancelled: false,
    yearly,
    price: m.price,
    sessionsPerMonth: m.is_unlimited ? null : (m.sessions_included ?? 0),
    addOnsPerMonth: m.addons_included,
    nextPaymentDate: m.next_renewal_date,
    card: m.saved_card_last4 ? cardWords({ brand: m.saved_card_brand, last4: m.saved_card_last4 }) : null,
    ...(yearly ? {} : { minimumTermMonths: MINIMUM_TERM_MONTHS }),
  })
  const props: GenericEmailProps = {
    site: config.site,
    preview: words.intro(m.first_name, m.name),
    title: words.title,
    paragraphs: [words.intro(m.first_name, m.name)],
    cards: [{ ...plan, ...pictured(m.sanity_plan_id ? pictures.plans.get(m.sanity_plan_id) : null, m.name) }],
    button: { label: words.button, href: `${config.site}/book` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

const CUSTOMER_NAME_SQL = `SELECT c.first_name, c.last_name, c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1::uuid`

async function staffNewOrder(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.order_id) return { kind: 'skip', reason: 'no_order' }
  if (!config.staffAddress) return { kind: 'fault', error: 'STAFF_ORDERS_EMAIL is not set: the club’s address for new orders is missing.', retry: true }
  let read
  try {
    read = await readOrderView(db, row.order_id, { guestWithToken: true })
  } catch (err) {
    if (notFound(err)) return { kind: 'skip', reason: 'order_gone' }
    throw err
  }
  if (read.status !== 'confirmed' || !read.order) return { kind: 'skip', reason: 'not_paid' }
  const order = read.order
  const things = [
    ...order.products.filter((p) => !p.refunded).map((p) => `${p.name}${p.size ? ` - ${p.size}` : ''} × ${p.quantity}`),
    ...order.giftCards.filter((g) => g.format === 'physical' && !g.refunded).map((g) => GENERIC_WORDS.staff.physicalGiftCard(pounds(g.amount))),
  ]
  if (things.length === 0) return { kind: 'skip', reason: 'nothing_to_fulfil' }
  const [who] = await db.query<{ first_name: string; last_name: string; email: string }>(CUSTOMER_NAME_SQL, [row.order_id])
  const name = who ? `${who.first_name} ${who.last_name}`.trim() : order.customer.firstName
  const words = GENERIC_WORDS.staff
  const delivery = order.delivery
  const address = delivery?.address
  const props: GenericEmailProps = {
    site: config.site,
    preview: words.intro(read.orderNumber, name),
    title: words.title,
    // W92z2: the order's customer address is null once their account is closed (N-closed-order-link): the name alone then.
    paragraphs: [words.intro(read.orderNumber, order.customer.email ? `${name} (${order.customer.email})` : name)],
    sections: [
      { label: words.toFulfil, lines: things },
      {
        label: words.delivery,
        lines:
          !delivery || delivery.method === 'collect' || !address
            ? [words.collect]
            : [delivery.method === 'express' ? CARD_WORDS.express : CARD_WORDS.standard, ...[address.name, address.line1, address.line2, address.city, address.postcode].filter((part): part is string => Boolean(part))],
      },
    ],
    help: false,
  }
  return { kind: 'email', email: { to: config.staffAddress, subject: words.subject(read.orderNumber), ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W102: a message sent with the Contact page's form

interface ContactMessageRow {
  name: string
  email: string
  mobile: string | null
  subject: string
  order_number: string | null
  message: string
}
const CONTACT_MESSAGE_SQL = 'SELECT name, email, mobile, subject, order_number, message FROM contact_messages WHERE id = $1::uuid'

/** To the club: every field, with replies going to whoever wrote. */
async function contactMessage(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id) return { kind: 'skip', reason: 'no_row' }
  const to = row.recipient ?? config.clubAddress
  if (!to) return { kind: 'fault', error: 'Site Settings had no Email when this was sent, and EMAIL_REPLY_TO is not set: there is no club address to send it to.', retry: true }
  const [sent] = await db.query<ContactMessageRow>(CONTACT_MESSAGE_SQL, [row.subject_id])
  if (!sent) return { kind: 'skip', reason: 'no_row' }
  const words = GENERIC_WORDS.contactMessage
  const about = contactSubjectLabel(sent.subject) ?? sent.subject
  const props: GenericEmailProps = {
    site: config.site,
    preview: words.intro(sent.name),
    title: words.title,
    paragraphs: [words.intro(sent.name)],
    sections: [
      { label: words.name, lines: [sent.name] },
      { label: words.email, lines: [sent.email] },
      { label: words.mobile, lines: [sent.mobile ?? words.notGiven] },
      { label: words.subjectLabel, lines: [about] },
      { label: words.orderNumber, lines: [sent.order_number ?? words.notGiven] },
      { label: words.message, lines: sent.message.split(/\r\n|\r|\n/).filter((line) => line.trim() !== '') },
    ],
    help: false,
  }
  return { kind: 'email', email: { to, replyTo: sent.email, subject: words.subject(about, sent.name), ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/** To whoever wrote: that it arrived, and the subject they chose. Nothing they typed is in it. */
async function contactReceived(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [sent] = await db.query<{ subject: string }>('SELECT subject FROM contact_messages WHERE id = $1::uuid', [row.subject_id])
  if (!sent) return { kind: 'skip', reason: 'no_row' }
  const words = GENERIC_WORDS.contactReceived
  const about = contactSubjectLabel(sent.subject)
  const props: GenericEmailProps = { site: config.site, preview: words.intro, title: words.title, paragraphs: [words.intro], ...(about ? { sections: [{ label: words.subjectLabel, lines: [about] }] } : {}) }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W92f: a customer's own cancel online

/** When a session or an event is, as the waiver emails say it: "08:00 - Thursday 12 November - 60 min". */
const momentLine = (startsAt: string | null, minutes: number | null): string =>
  [startsAt ? whenLine(startsAt) : null, minutes ? `${minutes} min` : null].filter((part): part is string => Boolean(part)).join(' - ')

/** A first name to greet with: the first word of what is held, else "there" (as the gift card greets). */
const greeting = (name: string | null): string => name?.trim().split(/\s+/)[0] || 'there'

/**
 * W94a (WQ257): a booking email's session (or event) name, as its section's `name`: drawn as the order confirmation's
 * booking card draws its title (generic-email.tsx). None when it has none, as a line with no words was left out before.
 */
const sessionName = (title: string | null): { name?: string } => (title ? { name: title } : {})

/** What a cancel gave back, a line each, in the Cancel booking popup's order; then the popup's note on store credit. */
function cameBackLines(facts: CancelledFacts | undefined): string[] {
  if (!facts) return []
  const words = GENERIC_WORDS.cancelled
  const storeCredit = someMoney(facts.storeCredit)
  return [
    // W92p: a desk cancel's or move's card and cash first, as the money went (online, never).
    ...(facts.card && someMoney(facts.card) ? [words.card(pounds(facts.card))] : []),
    ...(facts.cash && someMoney(facts.cash) ? [words.cash(pounds(facts.cash))] : []),
    ...(storeCredit ? [words.storeCredit(pounds(facts.storeCredit))] : []),
    ...(facts.credit === 'membership_credit' ? [words.sessionCredit] : facts.credit === 'session_pass_credit' ? [words.passSession] : []),
    ...(facts.addOnCredits > 0 ? [words.addOnCredits(facts.addOnCredits)] : []),
    ...(storeCredit ? [words.storeCreditNote] : []),
  ]
}

/**
 * W92p (item 3): what a cancel email's calendar file is made from: the id its UID is made from (the booking's, or the event
 * booking's), the end, the revision (`calendarRevisionSql`, `eventRevisionSql`) and whether it is still to come.
 */
const SESSION_CALENDAR_FIELDS = `b.id AS calendar_id, ${londonIso('s.end_time')} AS ends_at, ${calendarRevisionSql('b.id')} AS revision,
       (s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming`
const EVENT_CALENDAR_FIELDS = `eb.id AS calendar_id, ${londonIso('e.ends_at')} AS ends_at, ${eventRevisionSql('e.id')} AS revision,
       (e.starts_at IS NOT NULL AND e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming`

/** The session booking a `booking_cancelled` row is about, as it is now. */
const CANCELLED_BOOKING_SQL = `
SELECT (b.status = 'cancelled') AS cancelled, c.first_name, st.name AS title, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, b.party_size, ${SESSION_CALENDAR_FIELDS}
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.id = $1::uuid`

/** The event booking an `event_booking_cancelled` row is about, as it is now. */
const CANCELLED_EVENT_BOOKING_SQL = `
SELECT (eb.status = 'cancelled') AS cancelled, c.first_name, e.name AS title, ${londonIso('e.starts_at')} AS starts_at,
       NULL::int AS minutes, NULL::int AS party_size, ${EVENT_CALENDAR_FIELDS}
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE eb.id = $1::uuid`

/** A guest's place a `guest_booking_cancelled` row is about (a session guest's), with who booked it. */
const CANCELLED_GUEST_SQL = `
SELECT bg.guest_name AS name, (b.status = 'cancelled') AS cancelled, false AS taken_off, btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       st.name AS title, ${londonIso('s.start_time')} AS starts_at, (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes,
       ${SESSION_CALENDAR_FIELDS}
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE bg.id = $1::uuid`

/**
 * The same for an event attendee's place: cancelled once the place itself is. W92q (WQ262): taken off when the booking
 * goes on without it (some of its places cancelled), so the guest isn't told the booking is cancelled.
 */
const CANCELLED_ATTENDEE_SQL = `
SELECT ea.name, (ea.cancelled_at IS NOT NULL) AS cancelled, (eb.status <> 'cancelled') AS taken_off, btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       e.name AS title, ${londonIso('e.starts_at')} AS starts_at, NULL::int AS minutes, ${EVENT_CALENDAR_FIELDS}
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE ea.id = $1::uuid`

/**
 * W92q (WQ262): a session guest taken off the booking (Remove Guest): their place's row is gone, so the booking is the
 * row's `details.removed.booking` (`$1`) and their name is kept there too. Still taken off while no place has the
 * row's id (`$2`) again; the booking's session as it is now, and its calendar file's UID and revision, as a cancel's.
 * W92z2 (N-emails 2): the session is the one they were taken off (`$3`, the row's `details.removed.session`), wherever the
 * booking has moved to since: its name, its time, and the times their cancel file takes out of their calendar. A row
 * written before the session was kept (`$3` null) reads the booking's session as it is, as before.
 */
const REMOVED_GUEST_SQL = `
SELECT NOT EXISTS (SELECT 1 FROM booking_guests bg WHERE bg.id = $2::uuid) AS cancelled, true AS taken_off,
       btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       st.name AS title, ${londonIso('s.start_time')} AS starts_at, (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes,
       ${SESSION_CALENDAR_FIELDS}
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = COALESCE($3::uuid, b.session_id)
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.id = $1::uuid`

/** W92p: what a cancel email's calendar file is made from (SESSION_CALENDAR_FIELDS, EVENT_CALENDAR_FIELDS). */
interface CancelledCalendarRow {
  title: string
  starts_at: string | null
  calendar_id: string
  ends_at: string | null
  revision: number
  upcoming: boolean
}

interface CancelledBookingRow extends CancelledCalendarRow {
  cancelled: boolean
  first_name: string | null
  /** A session's length; null for an event (the waiver emails give an event none either). */
  minutes: number | null
  /** A session's party, which a cancel leaves as it was; null for an event, whose places are the cancel's own. */
  party_size: number | null
}

/**
 * W92p (item 3): the file a cancel email attaches, as the booking stood when it was cancelled. W92z2 (M-cal-uid): a
 * guest's (`placeId`) takes off their own place's entry and no other.
 */
const cancelledCalendar = (row: CancelledCalendarRow, event: boolean, stampedAt: string, placeId: string | null = null): Attachment[] =>
  cancelCalendar(row.starts_at ? entryOf(calendarFacts(event ? 'event' : 'booking', row.calendar_id, row.title, row.starts_at, row.ends_at, row.revision), placeId) : null, row.upcoming, stampedAt)

/**
 * The customer's email after their own cancel online: the session (or event), when, how many, and what came back.
 * Ended with nothing sent when the booking is gone or isn't cancelled (it always is once the cancel has committed).
 */
async function bookingCancelled(db: Queryable, row: OutboxRow, config: EmailConfig, kind: 'session' | 'event'): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const facts = row.details.cancel
  const [booking] = await db.query<CancelledBookingRow>(kind === 'session' ? CANCELLED_BOOKING_SQL : CANCELLED_EVENT_BOOKING_SQL, [row.subject_id])
  if (!booking) return { kind: 'skip', reason: 'booking_gone' }
  if (!booking.cancelled) return { kind: 'skip', reason: 'not_cancelled' }
  const words = GENERIC_WORDS.cancelled
  const intro = bookingCancelledIntro(row.details.by, greeting(booking.first_name), kind === 'event')
  // A session's people are its party (a cancel leaves it as it was); an event's, the places this cancel took.
  const people = booking.party_size ?? facts?.places ?? null
  const back = cameBackLines(facts)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: kind === 'session' ? words.bookingTitle : words.eventTitle,
    paragraphs: [intro],
    sections: [
      {
        label: kind === 'session' ? words.yourSession : words.yourEvent,
        ...sessionName(booking.title),
        lines: [momentLine(booking.starts_at, booking.minutes), ...(people ? [CARD_WORDS.people(people)] : [])].filter((line) => line !== ''),
      },
      ...(back.length > 0 ? [{ label: words.whatComesBack, lines: back }] : []),
    ],
    button: { label: words.button, href: `${config.site}/book` },
  }
  const subject = kind === 'session' ? words.bookingSubject : words.eventSubject
  return { kind: 'email', email: { to: row.recipient, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: cancelledCalendar(booking, kind === 'event', row.created_at) } }
}

/**
 * W92q (WQ262): the customer's cancel email's first line: who cancelled when it wasn't them (the desk, the club, the
 * Payment needed lapse); their own cancel online (no `by`) keeps today's words. Only a session booking lapses.
 */
function bookingCancelledIntro(by: OutboxRow['details']['by'], name: string, event: boolean): string {
  const words = GENERIC_WORDS.cancelled
  if (by === 'club') return event ? words.eventIntroClub(name) : words.bookingIntroClub(name)
  if (by === 'lapse' && !event) return words.bookingIntroLapse(name)
  if (by === 'desk' || by === 'lapse') return event ? words.eventIntroDesk(name) : words.bookingIntroDesk(name)
  return event ? words.eventIntro(name) : words.bookingIntro(name)
}

/**
 * A guest's cancel email's first line: who cancelled (W92p: the desk, or the club; online, the booker). A lapse is told
 * as a desk cancel (W92p's D5). W92q (WQ262): a guest taken off a booking that goes on is told that, by whom.
 */
function guestCancelledIntro(by: OutboxRow['details']['by'], guest: string, bookedBy: string, event: boolean, takenOff: boolean): string {
  const words = GENERIC_WORDS.cancelled
  if (by === 'club') return event ? words.guestIntroClubEvent(guest) : words.guestIntroClubSession(guest)
  const desk = by === 'desk' || by === 'lapse'
  if (takenOff) return desk ? words.guestIntroRemovedDesk(guest, bookedBy) : words.guestIntroRemoved(guest, bookedBy)
  if (desk) return words.guestIntroDesk(guest, bookedBy)
  return words.guestIntro(guest, bookedBy)
}

type CancelledPlaceRow = CancelledCalendarRow & { name?: string | null; cancelled: boolean; taken_off: boolean; booked_by: string | null; minutes: number | null }

/** The place a guest's cancel email is about: an attendee's, a session guest's, or (W92q) a session guest taken off. */
async function cancelledPlace(db: Queryable, row: OutboxRow, subjectId: string): Promise<CancelledPlaceRow | undefined> {
  const removed = row.details.removed
  if (row.details.row === 'attendee') return (await db.query<CancelledPlaceRow>(CANCELLED_ATTENDEE_SQL, [subjectId]))[0]
  if (!removed) return (await db.query<CancelledPlaceRow>(CANCELLED_GUEST_SQL, [subjectId]))[0]
  const [place] = await db.query<CancelledPlaceRow>(REMOVED_GUEST_SQL, [removed.booking, subjectId, removed.session ?? null])
  return place ? { ...place, name: removed.name } : undefined
}

/** A guest told that the booking they were on is cancelled ("Bob has cancelled the booking"): nothing of the money. */
async function guestBookingCancelled(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const event = row.details.row === 'attendee'
  const place = await cancelledPlace(db, row, row.subject_id)
  if (!place) return { kind: 'skip', reason: 'place_gone' }
  if (!place.cancelled) return { kind: 'skip', reason: 'not_cancelled' }
  const words = GENERIC_WORDS.cancelled
  const intro = guestCancelledIntro(row.details.by, greeting(place.name ?? null), place.booked_by?.trim() ?? '', event, place.taken_off)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.guestTitle,
    paragraphs: [intro],
    sections: [{ label: event ? words.yourEvent : words.yourSession, ...sessionName(place.title), lines: [momentLine(place.starts_at, place.minutes)].filter((line) => line !== '') }],
    button: { label: words.button, href: `${config.site}/book` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.guestSubject, ...(await rendered(createElement(GenericEmail, props))), attachments: cancelledCalendar(place, event, row.created_at, row.subject_id) } }
}

// --- W92z2 (N-emails 5): the booker told what the desk took off their booking

/**
 * The booking a `booking_guest_removed` row is about: whether it is cancelled by now, the customer's first name, and the
 * session the guest was taken off (`$2`, the row's `details.removed.session`), wherever the booking has moved to since.
 */
const GUEST_REMOVED_BOOKING_SQL = `
SELECT (b.status = 'cancelled') AS cancelled, c.first_name, st.name AS title, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = COALESCE($2::uuid, b.session_id)
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.id = $1::uuid`

/** The event booking an `event_places_removed` row is about, with the names on the places that press took (`$2`). */
const PLACES_REMOVED_BOOKING_SQL = `
SELECT (eb.status = 'cancelled') AS cancelled, c.first_name, e.name AS title, ${londonIso('e.starts_at')} AS starts_at, NULL::int AS minutes,
       ARRAY(SELECT ea.name FROM event_attendees ea WHERE ea.event_booking_id = eb.id AND ea.id = ANY($2::uuid[]) ORDER BY ea.created_at, ea.name, ea.id) AS names
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE eb.id = $1::uuid`

interface TakenOffRow {
  cancelled: boolean
  first_name: string | null
  title: string
  starts_at: string | null
  minutes: number | null
  names?: string[]
}

/**
 * W92z2 (N-emails 5): the booker's email after the desk took a guest off their session booking (`event` false) or some
 * of their event booking's places: who, the session or event, and what came back (the removal's figures, kept on the
 * row). It says what happened, so it goes whatever has happened since (the booking moved, or cancelled: that has its own
 * email, with its own money); it has no calendar file, as the booking's time is as it was. "View your booking" only while
 * there is a booking to open.
 */
async function takenOffBooking(db: Queryable, row: OutboxRow, config: EmailConfig, event: boolean): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const removed = row.details.removed
  const places = row.details.placesRemoved ?? []
  if (event ? places.length === 0 : !removed) return { kind: 'skip', reason: 'no_row' }
  const [booking] = event
    ? await db.query<TakenOffRow>(PLACES_REMOVED_BOOKING_SQL, [row.subject_id, places])
    : await db.query<TakenOffRow>(GUEST_REMOVED_BOOKING_SQL, [row.subject_id, removed?.session ?? null])
  if (!booking) return { kind: 'skip', reason: 'booking_gone' }
  const words = GENERIC_WORDS.takenOff
  const cancelled = GENERIC_WORDS.cancelled
  const names = event ? (booking.names ?? []) : removed ? [removed.name] : []
  const intro = event ? words.placesIntro(greeting(booking.first_name), places.length) : words.guestIntro(greeting(booking.first_name))
  const subject = event ? words.placesSubject(places.length) : words.guestSubject
  const back = cameBackLines(row.details.cancel)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: event ? subject : words.guestTitle,
    paragraphs: [intro],
    sections: [
      ...(names.length > 0 ? [{ label: words.who, lines: names }] : []),
      { label: event ? cancelled.yourEvent : cancelled.yourSession, ...sessionName(booking.title), lines: [momentLine(booking.starts_at, booking.minutes)].filter((line) => line !== '') },
      ...(back.length > 0 ? [{ label: cancelled.whatComesBack, lines: back }] : []),
    ],
    ...(booking.cancelled ? {} : { button: { label: GENERIC_WORDS.bookingMoved.button, href: `${config.site}/account/${event ? 'events' : 'bookings'}/${row.subject_id}` } }),
  }
  return { kind: 'email', email: { to: row.recipient, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W92g: a customer's own Cancel membership and Keep my membership

/** The membership a W92g row is about, as it is now: its plan, the customer's name, where it stands, its next payment. */
const MEMBERSHIP_NOW_SQL = `
SELECT mp.name, c.first_name, m.subscription_status, m.cancel_effective_date::text AS cancel_effective_date,
       m.next_renewal_date::text AS next_renewal_date,
       (CASE WHEN m.billing_frequency = 'yearly' THEN mp.price_yearly ELSE mp.price_monthly END)::numeric(10,2)::text AS price
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
  JOIN customers c ON c.id = m.customer_id
 WHERE m.id = $1::uuid`

interface MembershipNowRow {
  name: string
  first_name: string | null
  subscription_status: string | null
  cancel_effective_date: string | null
  next_renewal_date: string | null
  price: string | null
}

/** "10 December 2026", "20 November 2026 and 20 December 2026". */
const daysLine = (days: readonly string[]): string => {
  const lines = days.map(yearDayLine)
  return lines.length > 1 ? `${lines.slice(0, -1).join(', ')} and ${lines.at(-1) ?? ''}` : (lines[0] ?? '')
}

/**
 * W92g: a cancel date for this membership is still with Stripe: a step W40 left (memberships/left.ts) that hasn't closed,
 * whether its press may still be sending it, the automatic check has it, or Stripe refused it and it waits for a person.
 * Until it closes, the membership's row may yet be put back, or Stripe may never show it: the email waits.
 */
const STILL_WITH_STRIPE: Composed = { kind: 'wait', why: 'The membership’s change is still with Stripe: the email waits until Stripe has answered.' }
const cancelDateWithStripe = async (db: Queryable, membershipId: string): Promise<boolean> =>
  (await openSteps(db)).some((step) => step.membershipId === membershipId && step.kind === 'cancel_at')

/**
 * W92g: the customer's own Cancel membership: the day it ends, the payments still to take (the cancel's figures, kept on
 * the row) and what that means. Not while a cancel date is still with Stripe; then ended with nothing sent unless the
 * cancel stands as it was made (its last day as the cancel wrote it, the membership still running): a cancel Stripe
 * refused is put back, and one kept since is undone.
 */
async function membershipCancelScheduled(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.membership
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<MembershipNowRow>(MEMBERSHIP_NOW_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  if (await cancelDateWithStripe(db, row.subject_id)) return STILL_WITH_STRIPE
  if (m.subscription_status !== 'active' || m.cancel_effective_date !== facts.lastDay) return { kind: 'skip', reason: 'not_cancelling' }
  const words = GENERIC_WORDS.membershipCancel
  const endsOn = yearDayLine(facts.endsOn)
  const intro = words.endingIntro(greeting(m.first_name), m.name, endsOn)
  const first = facts.payments[0]
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.endingTitle,
    paragraphs: [intro],
    sections: [
      {
        label: words.whatHappensNow,
        lines: [
          first ? words.paymentsLeft(facts.payments.length, pounds(first.amount), daysLine(facts.payments.map((payment) => payment.on))) : words.noMorePayments,
          words.creditsUntil,
          words.bookingsFrom(dayMonthLine(facts.endsOn)),
          words.changeYourMind,
        ],
      },
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.endingSubject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/**
 * W92g: the customer's own Keep my membership: it carries on, with its next payment as the Membership page gives it.
 * Not while a cancel date is still with Stripe; then ended with nothing sent unless it is still running and no longer
 * set to end (a keep Stripe refused is put back; cancelled again since: that cancel's own email says so).
 */
async function membershipCancelUndone(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<MembershipNowRow>(MEMBERSHIP_NOW_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  if (await cancelDateWithStripe(db, row.subject_id)) return STILL_WITH_STRIPE
  if (m.subscription_status !== 'active' || m.cancel_effective_date !== null) return { kind: 'skip', reason: 'not_kept' }
  const words = GENERIC_WORDS.membershipCancel
  const intro = words.keptIntro(greeting(m.first_name), m.name)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.keptTitle,
    paragraphs: [intro],
    sections: m.next_renewal_date && m.price ? [{ label: words.nextPayment, lines: [words.paymentOn(pounds(m.price), yearDayLine(m.next_renewal_date))] }] : [],
    button: { label: words.button, href: `${config.site}/account/membership` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.keptSubject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W92j: a customer's email changed

/**
 * W92j (Q-A6 / WQ238): the notice a change of email owes the address the record held BEFORE it. `row.recipient` is that
 * old address, kept on the row (account-emails.ts): the record's own address is the new one by now, so it is never read
 * here, and the email can only go to the old one. The new address is the change's own (`details.emailChange.to`); the
 * first name is the record's as it is when the email is sent, as every email's is.
 */
async function emailChangedNotice(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const changedTo = row.details.emailChange?.to?.trim()
  if (!row.subject_id || !row.recipient || !changedTo) return { kind: 'skip', reason: 'no_row' }
  const [customer] = await db.query<{ first_name: string | null }>('SELECT first_name FROM customers WHERE id = $1::uuid', [row.subject_id])
  if (!customer) return { kind: 'skip', reason: 'no_row' }
  const words = GENERIC_WORDS.emailChanged
  // W92z2 (the W92z audit's N-emails 4; Wayne, 14 Dec): the new address masked ("s***@example.com"): the old inbox
  // can tell it isn't theirs, and never learns the address. The whole one is nowhere in the email.
  const intro = words.intro(greeting(customer.first_name), maskedAddress(changedTo))
  const props: GenericEmailProps = { site: config.site, preview: intro, title: words.title, paragraphs: [intro, words.fromNowOn, words.notYou], help: false }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W92lmn: a customer's own move, and a Payment needed booking they paid for

/**
 * A changed booking's session, and the one a move took it from (`$2`; nothing of it on a payment's email). W92z2
 * (M-two-moves): `move_open`: a move of it is still being paid for (a card's or the reader's payment not yet finished or
 * undone) or refunded (a cheaper move's card refund not yet recorded): the booking is on that move's session, and that
 * move has written no email of its own yet.
 */
const CHANGED_SESSION_FIELDS = `b.status, b.session_id, st.name AS title, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, was_st.name AS was_title, ${londonIso('was.start_time')} AS was_at,
       (EXTRACT(EPOCH FROM was.end_time - was.start_time) / 60)::int AS was_minutes,
       b.id AS booking_id, ${londonIso('s.end_time')} AS ends_at, ${calendarRevisionSql('b.id')} AS revision,
       (s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}) AS upcoming,
       (EXISTS (SELECT 1 FROM pending_reader_payments paying WHERE paying.record_id = b.id AND paying.flow = 'move' AND paying.status = 'pending')
         OR ${MOVE_CLAIM_OPEN('b.id')}) AS move_open`
const CHANGED_SESSION_JOINS = `JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
  LEFT JOIN sessions was ON was.id = $2::uuid
  LEFT JOIN service_types was_st ON was_st.id = was.service_type_id`

/** The booking a `booking_moved` or `booking_confirmed` row is about, as it is now, for its customer. */
const CHANGED_BOOKING_SQL = `
SELECT c.first_name AS name, NULL::text AS booked_by, b.party_size, ${CHANGED_SESSION_FIELDS}
  FROM bookings b
  ${CHANGED_SESSION_JOINS}
 WHERE b.id = $1::uuid`

/** A guest's place a `guest_booking_moved` row is about, with who booked it. */
const MOVED_GUEST_SQL = `
SELECT bg.guest_name AS name, btrim(c.first_name || ' ' || c.last_name) AS booked_by, NULL::int AS party_size, ${CHANGED_SESSION_FIELDS}
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  ${CHANGED_SESSION_JOINS}
 WHERE bg.id = $1::uuid`

interface ChangedBookingRow {
  name: string | null
  /** Who moved it, on a guest's copy only. */
  booked_by: string | null
  /** How many are coming, on the customer's own only. */
  party_size: number | null
  status: string
  session_id: string
  title: string
  starts_at: string | null
  minutes: number | null
  was_title: string | null
  was_at: string | null
  was_minutes: number | null
  /** W94a (WQ257): for its calendar file: the booking's own id (a guest's row is their place's), its session's end, its revision, and whether it is still to come. */
  booking_id: string
  ends_at: string | null
  revision: number
  upcoming: boolean
  /** W92z2: a move of it is still being paid for or refunded (CHANGED_SESSION_FIELDS). */
  move_open: boolean
}

/**
 * W92z2 (M-two-moves): one person's moved rows (a kind's rows for one booking, one place or one event booking), in the
 * order their changes were made: by the change's own number (`revision`; a booking's first move and a row written before
 * it was kept have none, and read first), then as written. `being_sent`: a sender holds it at this moment (outbox.ts,
 * claimOwedEmail), so whether its email goes isn't known yet.
 */
const MOVE_TRAIL_SQL = `
SELECT o.key, o.details, (o.sent_at IS NOT NULL) AS sent,
       (o.sent_at IS NULL AND o.skipped_reason IS NULL AND o.given_up_at IS NULL AND o.claimed_until IS NOT NULL AND o.claimed_until > now()) AS being_sent
  FROM email_outbox o
 WHERE o.kind = $1::text AND o.subject_id = $2::uuid
 ORDER BY COALESCE((o.details->'move'->>'revision')::int, (o.details->'eventMove'->>'revision')::int, 0), o.created_at, o.key`

interface MoveTrail {
  /** A later change has a row of its own: that one says where things are now, and what this one never got to say. */
  later: boolean
  /** The earlier rows that never went, back to the last one that did, oldest first: the changes this person was never told. */
  untold: Array<OutboxRow['details']>
  /** One of those is with a sender at this moment. */
  waiting: boolean
}

/**
 * W92z2 (M-two-moves): what a moved row finds beside it. A move's email is built from the oldest change not yet emailed
 * to that person: two moves inside one 5-minute send were told as one move from the middle time, with the first move's
 * money never said (the W92z audit). A row that ended with nothing sent (moved again, given up on) is still untold; a row
 * that went ends the walk back: they know that time.
 */
async function moveTrail(db: Queryable, row: OutboxRow): Promise<MoveTrail> {
  const rows = await db.query<{ key: string; details: OutboxRow['details']; sent: boolean; being_sent: boolean }>(MOVE_TRAIL_SQL, [row.kind, row.subject_id])
  const at = rows.findIndex((one) => one.key === row.key)
  const untold: Array<OutboxRow['details']> = []
  let waiting = false
  for (const one of at < 0 ? [] : rows.slice(0, at).reverse()) {
    if (one.sent) break
    waiting ||= one.being_sent
    untold.unshift(one.details)
  }
  return { later: at >= 0 && at < rows.length - 1, untold, waiting }
}

/** As pence, so a few moves' money adds up exactly. */
const penceOf = (money: string | undefined): number => Math.round(Number(money ?? '0') * 100) || 0

/**
 * W92z2 (M-two-moves): the money of the moves a person was never told, the newest last, as one move's: everything paid,
 * everything given back, and the credit or pass session one of them gave back.
 */
function movesTogether(moves: MovedFacts[]): { paid: string; storeCredit: string; card: string; credit: NonNullable<MovedFacts['credit']> | null } {
  const total = (pick: (move: MovedFacts) => string | undefined): string => (moves.reduce((sum, move) => sum + penceOf(pick(move)), 0) / 100).toFixed(2)
  return {
    paid: total((move) => move.paid),
    storeCredit: total((move) => move.storeCredit),
    card: total((move) => move.card),
    credit: moves.find((move) => move.credit)?.credit ?? null,
  }
}

/**
 * W94a (WQ257): a moved booking's calendar file, as the order confirmation attaches one (only while its session is still to
 * come): made by the code Add to calendar uses on the account's pages, from the same facts (orders/order-view.ts,
 * calendarFacts), so it has the booking's own UID, the one the confirmation's file and a guest's waiver page give, and its
 * revision, one more for each move: a calendar takes it as the newer version and moves the entry. Stamped when the email
 * was owed (DTSTAMP), as the confirmation's is. W92z2 (M-cal-uid): a guest's (`placeId`) is their own place's entry, the
 * one their waiver page gave them, at the same revision.
 */
function movedCalendar(booking: ChangedBookingRow, stampedAt: string, placeId: string | null = null): Attachment[] {
  if (!booking.upcoming || !booking.starts_at) return []
  const file = calendarFile(entryOf(calendarFacts('booking', booking.booking_id, booking.title, booking.starts_at, booking.ends_at, booking.revision), placeId), stampedAt)
  return file ? [file] : []
}

/** The booking's session as it is now: what it is (its name), when, and (the customer's own) how many. */
const changedSession = (booking: ChangedBookingRow): { name?: string; lines: string[] } => ({
  ...sessionName(booking.title),
  lines: [momentLine(booking.starts_at, booking.minutes), ...(booking.party_size ? [CARD_WORDS.people(booking.party_size)] : [])].filter((line) => line !== ''),
})

/**
 * Where the booking has moved to, and where it was: what it was as well, when the move changed that too (a customer's
 * move never does: the new session is the same type, bookings/move.ts).
 */
function movedSections(booking: ChangedBookingRow): NonNullable<GenericEmailProps['sections']> {
  const words = GENERIC_WORDS.bookingMoved
  const wasName = booking.was_title && booking.was_title !== booking.title ? sessionName(booking.was_title) : {}
  return [{ label: words.newTime, ...changedSession(booking) }, ...(booking.was_at ? [{ label: words.oldTime, ...wasName, lines: [momentLine(booking.was_at, booking.was_minutes)] }] : [])]
}

/** Why a moved row waits (kept on the row as its last note, as a membership email's wait is): said so a person reading the outbox can follow it. */
const LATER_MOVE_OPEN: Composed = { kind: 'wait', why: 'A later move of this booking is still being paid for or refunded: the email waits for how that ends.' }
const EARLIER_MOVE_BEING_SENT: Composed = { kind: 'wait', why: 'An earlier change’s email is being sent at this moment: this one waits to see whether it went.' }

/**
 * Why a move's row makes no email now: the booking cancelled since, or moved again (that move's own email says where).
 * W92z2 (M-two-moves): moved again is a later move's row (which also says what this one never did), or the booking
 * elsewhere with no move in the way. Elsewhere with a move still being paid for or refunded, the row waits: paid or
 * recorded, that move writes its own rows and this one ends; undone, the booking is back here and this email is owed.
 * And it waits while an earlier row is with a sender: sent, they know that time; not, this email says it.
 */
function movedSince(booking: ChangedBookingRow, move: MovedFacts, trail: MoveTrail): Composed | null {
  if (booking.status === 'cancelled') return { kind: 'skip', reason: 'booking_cancelled' }
  if (trail.later) return { kind: 'skip', reason: 'moved_again' }
  if (booking.session_id !== move.to) return booking.move_open ? LATER_MOVE_OPEN : { kind: 'skip', reason: 'moved_again' }
  return trail.waiting ? EARLIER_MOVE_BEING_SENT : null
}

/** W92z2: the moves a person was never told (the rows that never went), oldest first, then this row's own. */
const untoldMoves = (trail: MoveTrail, move: MovedFacts): MovedFacts[] => [...trail.untold.flatMap((details) => (details.move ? [details.move] : [])), move]

/**
 * W92lmn: the customer's email after their own move online: the new time, the old one, what they paid or were given back.
 * W92z2 (M-two-moves): built from the oldest move they were never emailed about: "It was" is the time they were last
 * told, and the money is that of every move since. Back at that time with no money moved, nothing is sent
 * (`moved_back`); back there with money paid or given back on the way, they are told the money in words of its own.
 */
async function bookingMoved(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const move = row.details.move
  if (!row.subject_id || !row.recipient || !move) return { kind: 'skip', reason: 'no_row' }
  const trail = await moveTrail(db, row)
  const moves = untoldMoves(trail, move)
  const told = moves[0]?.from ?? move.from
  const [booking] = await db.query<ChangedBookingRow>(CHANGED_BOOKING_SQL, [row.subject_id, told])
  if (!booking) return { kind: 'skip', reason: 'booking_gone' }
  const since = movedSince(booking, move, trail)
  if (since) return since
  const words = GENERIC_WORDS.bookingMoved
  const money = movesTogether(moves)
  const back = cameBackLines({ storeCredit: money.storeCredit, ...(someMoney(money.card) ? { card: money.card } : {}), credit: money.credit, addOnCredits: 0 })
  const movedBack = booking.session_id === told
  if (movedBack && !someMoney(money.paid) && back.length === 0) return { kind: 'skip', reason: 'moved_back' }
  const intro = movedBack ? words.backIntro(greeting(booking.name)) : words.intro(greeting(booking.name))
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: movedBack ? words.backTitle : words.title,
    paragraphs: [intro],
    sections: [
      ...(movedBack ? [{ label: GENERIC_WORDS.cancelled.yourSession, ...changedSession(booking) }] : movedSections(booking)),
      ...(someMoney(money.paid) ? [{ label: words.whatYouPaid, lines: [pounds(money.paid)] }] : []),
      ...(back.length > 0 ? [{ label: GENERIC_WORDS.cancelled.whatComesBack, lines: back }] : []),
    ],
    button: { label: words.button, href: `${config.site}/account/bookings/${row.subject_id}` },
  }
  const subject = movedBack ? words.backSubject : words.subject
  return { kind: 'email', email: { to: row.recipient, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: movedCalendar(booking, row.created_at) } }
}

/**
 * W92lmn: a guest told the booking they are on has moved ("Sam has moved the booking"): nothing of the money. W92z2: from
 * the time they were last told, as the customer's (M-two-moves; back at it, nothing is sent: a guest has no money to be
 * told); a move made at the desk isn't said to be the booker's (N-emails 1).
 */
async function guestBookingMoved(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const move = row.details.move
  if (!row.subject_id || !row.recipient || !move) return { kind: 'skip', reason: 'no_row' }
  const trail = await moveTrail(db, row)
  const told = untoldMoves(trail, move)[0]?.from ?? move.from
  const [place] = await db.query<ChangedBookingRow>(MOVED_GUEST_SQL, [row.subject_id, told])
  if (!place) return { kind: 'skip', reason: 'place_gone' }
  const since = movedSince(place, move, trail)
  if (since) return since
  if (place.session_id === told) return { kind: 'skip', reason: 'moved_back' }
  const words = GENERIC_WORDS.bookingMoved
  const bookedBy = place.booked_by?.trim() ?? ''
  const intro = row.details.by === 'desk' ? words.guestIntroDesk(greeting(place.name), bookedBy) : words.guestIntro(greeting(place.name), bookedBy)
  const props: GenericEmailProps = { site: config.site, preview: intro, title: words.guestTitle, paragraphs: [intro], sections: movedSections(place) }
  return { kind: 'email', email: { to: row.recipient, subject: words.guestSubject, ...(await rendered(createElement(GenericEmail, props))), attachments: movedCalendar(place, row.created_at, row.subject_id) } }
}

// --- W92p (item 4): an event whose start or end staff changed

/**
 * The event booking (or an attendee's place on it) an `event_moved` row is about, as it is now. `$1`: the event booking
 * (`booking`) or the place (`attendee`); `$2`: the start it had (the row's `was`), shown as London's time. W92z2: `$3`:
 * the end it had (`wasEnd`), the same; and whether the start and the end are now the ones it had then.
 */
const movedEventSql = (of: 'booking' | 'attendee'): string => `
SELECT ${of === 'booking' ? 'c.first_name' : 'ea.name'} AS name, btrim(c.first_name || ' ' || c.last_name) AS booked_by,
       ${of === 'booking' ? 'eb.places' : 'NULL::int'} AS places,
       (eb.status <> 'confirmed' ${of === 'attendee' ? 'OR ea.cancelled_at IS NOT NULL' : ''} OR e.cancelled_at IS NOT NULL) AS cancelled,
       e.name AS title, ${londonIso('e.starts_at')} AS starts_at, ${londonIso('$2::timestamptz')} AS was_at, ${londonIso('$3::timestamptz')} AS was_ends_at,
       (e.starts_at IS NOT DISTINCT FROM $2::timestamptz) AS start_as_told, (e.ends_at IS NOT DISTINCT FROM $3::timestamptz) AS end_as_told,
       ${EVENT_CALENDAR_FIELDS}
  FROM ${of === 'booking' ? 'event_bookings eb' : 'event_attendees ea JOIN event_bookings eb ON eb.id = ea.event_booking_id'}
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE ${of === 'booking' ? 'eb' : 'ea'}.id = $1::uuid`
const MOVED_EVENT_BOOKING_SQL = movedEventSql('booking')
const MOVED_ATTENDEE_SQL = movedEventSql('attendee')

interface MovedEventRow extends CancelledCalendarRow {
  name: string | null
  booked_by: string | null
  /** The booker's own places; null on an attendee's copy. */
  places: number | null
  cancelled: boolean
  was_at: string | null
  /** W92z2: the end it had, and whether its start and its end are now what they were then (movedEventSql). */
  was_ends_at: string | null
  start_as_told: boolean
  end_as_told: boolean
}

/**
 * W92z2 (M-end-only): an event's time with its end, for a change of the finishing time alone: "19:00 - 21:30 - Tuesday
 * 1 December". With no end, the start as every email says it; an end on another day says its own day ("23:00 - Tuesday
 * 1 December to 01:00 - Wednesday 2 December").
 */
function spanLine(startsAt: string, endsAt: string | null): string {
  const [from, to] = [inLondon(startsAt), endsAt ? inLondon(endsAt) : null]
  if (!from || !to) return whenLine(startsAt)
  const sameDay = from.day === to.day && from.month === to.month && from.year === to.year
  return sameDay ? `${from.time} - ${to.time} - ${from.weekday} ${from.day} ${from.month}` : `${whenLine(startsAt)} to ${whenLine(endsAt ?? '')}`
}

/**
 * The emails of an event's new time, the booker's (`attendee` false) and each attendee's: as the moved booking's (words
 * from GENERIC_WORDS.bookingMoved, drafts for Wayne), nothing of the money (the price stays as it was), with the event's
 * calendar file at its new revision. Ended with nothing sent when the place or the event is cancelled since, when its time
 * changed again (that change's own email says where), or when it has started.
 * W92z2 (M-two-moves): "It was" is the time this person was last told: the one before the oldest change they were never
 * emailed about (moveTrail). Back at that time, start and end, nothing is sent (`moved_back`: staff correcting a slip).
 * (M-end-only) The start as they knew it and only the end different: said as a new finishing time, with the end shown on
 * both lines; the file goes as for any change. A row written before the end was kept keeps the words it had.
 */
async function eventMoved(db: Queryable, row: OutboxRow, config: EmailConfig, attendee: boolean): Promise<Composed> {
  const move = row.details.eventMove
  if (!row.subject_id || !row.recipient || !move) return { kind: 'skip', reason: 'no_row' }
  const trail = await moveTrail(db, row)
  const told = trail.untold.find((details) => details.eventMove)?.eventMove ?? move
  const endKnown = told.wasEnd !== undefined
  const [event] = await db.query<MovedEventRow>(attendee ? MOVED_ATTENDEE_SQL : MOVED_EVENT_BOOKING_SQL, [row.subject_id, told.was, told.wasEnd ?? null])
  if (!event) return { kind: 'skip', reason: attendee ? 'place_gone' : 'booking_gone' }
  if (event.cancelled) return { kind: 'skip', reason: 'booking_cancelled' }
  if (event.revision !== move.revision) return { kind: 'skip', reason: 'moved_again' }
  if (!event.upcoming || !event.starts_at) return { kind: 'skip', reason: 'event_started' }
  if (trail.waiting) return EARLIER_MOVE_BEING_SENT
  const endOnly = endKnown && event.start_as_told
  if (endOnly && event.end_as_told) return { kind: 'skip', reason: 'moved_back' }
  const words = GENERIC_WORDS.eventMoved
  const [guest, bookedBy] = [greeting(event.name), event.booked_by?.trim() ?? '']
  const intro = attendee ? (endOnly ? words.endGuestIntro(guest, bookedBy) : words.guestIntro(guest, bookedBy)) : endOnly ? words.endIntro(guest) : words.intro(guest)
  const moved = GENERIC_WORDS.bookingMoved
  const nowLine = endOnly ? spanLine(event.starts_at, event.ends_at) : momentLine(event.starts_at, null)
  const wasLine = event.was_at ? (endOnly ? spanLine(event.was_at, event.was_ends_at) : momentLine(event.was_at, null)) : null
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: endOnly ? words.endTitle : attendee ? words.guestTitle : words.title,
    paragraphs: [intro],
    sections: [
      { label: moved.newTime, ...sessionName(event.title), lines: [nowLine, ...(event.places ? [CARD_WORDS.people(event.places)] : [])].filter((line) => line !== '') },
      ...(wasLine ? [{ label: moved.oldTime, lines: [wasLine] }] : []),
    ],
    ...(attendee ? {} : { button: { label: moved.button, href: `${config.site}/account/events/${row.subject_id}` } }),
  }
  const subject = endOnly ? (attendee ? words.endGuestSubject : words.endSubject) : attendee ? words.guestSubject : words.subject
  // W92z2 (M-cal-uid): an attendee's file is their own place's entry; the booker's, the event booking's.
  const file = calendarFile(entryOf(calendarFacts('event', event.calendar_id, event.title, event.starts_at, event.ends_at, event.revision), attendee ? row.subject_id : null), row.created_at)
  return { kind: 'email', email: { to: row.recipient, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: file ? [file] : [] } }
}

// --- W92p (item 1, WQ261): the booking reminder, 24 hours before (email/reminders.ts writes them)

/** An event attendee's place with a waiver still to sign: the club's (when the event asks for it), or the event's own. */
const ATTENDEE_UNSIGNED_SQL = `(${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL})`

/** What every reminder reads beside its own: the booking's state now, its start (as the key has it), and its calendar file. */
const REMINDER_SESSION_FIELDS = `(b.status = 'confirmed') AS confirmed, st.name AS title, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, ${START_KEY_SQL('s.start_time')} AS start_key,
       c.booking_reminders, (c.closed_at IS NOT NULL) AS closed, btrim(c.first_name || ' ' || c.last_name) AS booked_by, ${SESSION_CALENDAR_FIELDS}`
const REMINDER_SESSION_JOINS = `JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id`
/** `place`: on an attendee's, their place still on it as well. */
const reminderEventFields = (place: '' | ' AND ea.cancelled_at IS NULL'): string => `(eb.status = 'confirmed' AND e.cancelled_at IS NULL${place}) AS confirmed, e.name AS title, ${londonIso('e.starts_at')} AS starts_at,
       NULL::int AS minutes, ${START_KEY_SQL('e.starts_at')} AS start_key,
       c.booking_reminders, (c.closed_at IS NOT NULL) AS closed, btrim(c.first_name || ' ' || c.last_name) AS booked_by, ${EVENT_CALENDAR_FIELDS}`
const REMINDER_EVENT_JOINS = `JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id`

/**
 * The booker's: their own place (`own_id`, whose waiver they sign with their own link) and whether it is signed, and how
 * many of their guests' aren't. `$1`: the booking (or event booking).
 */
const REMINDER_BOOKING_SQL = `
SELECT c.first_name AS name, b.party_size AS people, own.id AS own_id, (own.id IS NOT NULL AND own.waiver_accepted IS NOT TRUE) AS own_unsigned,
       (SELECT count(*) FROM booking_guests g WHERE g.booking_id = b.id AND g.guest_type <> 'account_holder' AND g.waiver_accepted IS NOT TRUE)::int AS guests_unsigned,
       false AS opted_out, false AS own_reminders_off, ${REMINDER_SESSION_FIELDS}
  FROM bookings b
  ${REMINDER_SESSION_JOINS}
  LEFT JOIN LATERAL (SELECT bg.id, bg.waiver_accepted FROM booking_guests bg WHERE bg.booking_id = b.id AND bg.guest_type = 'account_holder' ORDER BY bg.created_at, bg.id LIMIT 1) own ON true
 WHERE b.id = $1::uuid`
const REMINDER_EVENT_BOOKING_SQL = `
SELECT c.first_name AS name, eb.places AS people, own.id AS own_id, COALESCE(own.unsigned, false) AS own_unsigned,
       (SELECT count(*) FROM event_attendees ea WHERE ea.event_booking_id = eb.id AND ea.attendee_type <> 'account_holder' AND ea.cancelled_at IS NULL AND ${ATTENDEE_UNSIGNED_SQL})::int AS guests_unsigned,
       false AS opted_out, false AS own_reminders_off, ${reminderEventFields('')}
  FROM event_bookings eb
  ${REMINDER_EVENT_JOINS}
  LEFT JOIN LATERAL (SELECT ea.id, ${ATTENDEE_UNSIGNED_SQL} AS unsigned FROM event_attendees ea
                      WHERE ea.event_booking_id = eb.id AND ea.attendee_type = 'account_holder' AND ea.cancelled_at IS NULL ORDER BY ea.created_at, ea.id LIMIT 1) own ON true
 WHERE eb.id = $1::uuid`
/**
 * A guest's: their own place and its waiver, and whether their address has asked for no reminders since. `$1`: the place.
 * W92z2 (N-emails 6): and whether that address is an open account's own with its Booking reminders tick off now.
 */
const REMINDER_GUEST_SQL = `
SELECT bg.guest_name AS name, NULL::int AS people, bg.id AS own_id, (bg.waiver_accepted IS NOT TRUE) AS own_unsigned, 0 AS guests_unsigned,
       EXISTS (SELECT 1 FROM reminder_opt_outs o WHERE o.email = lower(btrim(bg.guest_email))) AS opted_out,
       ${OWN_REMINDERS_OFF('bg.guest_email')} AS own_reminders_off, ${REMINDER_SESSION_FIELDS}
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  ${REMINDER_SESSION_JOINS}
 WHERE bg.id = $1::uuid`
const REMINDER_ATTENDEE_SQL = `
SELECT ea.name, NULL::int AS people, ea.id AS own_id, ${ATTENDEE_UNSIGNED_SQL} AS own_unsigned, 0 AS guests_unsigned,
       EXISTS (SELECT 1 FROM reminder_opt_outs o WHERE o.email = lower(btrim(ea.email))) AS opted_out,
       ${OWN_REMINDERS_OFF('ea.email')} AS own_reminders_off,
       ${reminderEventFields(' AND ea.cancelled_at IS NULL')}
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  ${REMINDER_EVENT_JOINS}
 WHERE ea.id = $1::uuid`

interface ReminderRow extends CancelledCalendarRow {
  name: string | null
  people: number | null
  own_id: string | null
  own_unsigned: boolean
  guests_unsigned: number
  opted_out: boolean
  /** W92z2 (N-emails 6): a guest's address is an open account's own, with its Booking reminders tick off (never the booker's row). */
  own_reminders_off: boolean
  confirmed: boolean
  minutes: number | null
  start_key: string
  booking_reminders: boolean
  closed: boolean
  booked_by: string | null
}

/**
 * A reminder, the booker's (`guest` false) or a guest's: as it is now. Ended with nothing sent when the booking (or the
 * place, or the event) is cancelled, when it has moved from the start the reminder is for (a reminder for its new start
 * is owed by itself), when the start has passed, when the booker has turned their reminders off or closed their account,
 * or when a guest's address has asked for none since it was owed.
 */
async function reminder(db: Queryable, row: OutboxRow, config: EmailConfig, guest: boolean): Promise<Composed> {
  const facts = row.details.reminder
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const event = facts.kind === 'event'
  const sql = guest ? (event ? REMINDER_ATTENDEE_SQL : REMINDER_GUEST_SQL) : event ? REMINDER_EVENT_BOOKING_SQL : REMINDER_BOOKING_SQL
  const [found] = await db.query<ReminderRow>(sql, [row.subject_id])
  if (!found) return { kind: 'skip', reason: guest ? 'place_gone' : 'booking_gone' }
  if (!found.confirmed) return { kind: 'skip', reason: 'booking_cancelled' }
  if (found.start_key !== facts.start) return { kind: 'skip', reason: 'moved' }
  if (!found.upcoming || !found.starts_at) return { kind: 'skip', reason: 'started' }
  if (found.closed) return { kind: 'skip', reason: 'account_closed' }
  if (!guest && !found.booking_reminders) return { kind: 'skip', reason: 'reminders_off' }
  if (guest && found.opted_out) return { kind: 'skip', reason: 'opted_out' }
  // W92z2 (N-emails 6; Wayne, 14 Dec): a guest who has an account with Booking reminders off gets none as a guest either.
  if (guest && found.own_reminders_off) return { kind: 'skip', reason: 'reminders_off' }
  if (!config.linkSecret) return linkMissing
  const words = REMINDER_EMAIL_WORDS
  const kind = event ? 'event' : 'session'
  const at = Date.parse(row.created_at)
  const placeKind = event ? 'attendee' : 'guest'
  const ownWaiver = found.own_unsigned && found.own_id ? `${config.site}/waiver#${await signWaiverLinkWith(placeKind, found.own_id, config.linkSecret, at)}` : null
  const bookingPage = `${config.site}/account/${event ? 'events' : 'bookings'}/${row.subject_id}`
  const waiverLine = ownWaiver ? words.waiver(kind) : !guest && found.guests_unsigned > 0 ? words.guestsWaivers(found.guests_unsigned) : null
  const button = ownWaiver ? { label: words.signWaiver, href: ownWaiver } : guest ? null : { label: words.viewBooking, href: bookingPage }
  const intro = guest ? words.guestIntro(greeting(found.name), found.booked_by?.trim() ?? '', kind) : words.intro(greeting(found.name), kind)
  const props: ReminderEmailProps = {
    site: config.site,
    kind,
    intro,
    what: found.title,
    lines: [momentLine(found.starts_at, found.minutes), ...(found.people ? [CARD_WORDS.people(found.people)] : [])].filter((line) => line !== ''),
    waiverLine,
    button,
    stopUrl: guest ? `${config.site}/reminders/stop#${await signRemindersLinkWith(placeKind, row.subject_id, config.linkSecret, at)}` : null,
  }
  // W92z2 (M-cal-uid): a guest's file is their own place's entry; the booker's, the booking's.
  const file = calendarFile(entryOf(calendarFacts(event ? 'event' : 'booking', found.calendar_id, found.title, found.starts_at, found.ends_at, found.revision), guest ? row.subject_id : null), row.created_at)
  return { kind: 'email', email: { to: row.recipient, subject: words.subject(kind), ...(await rendered(createElement(ReminderEmail, props))), attachments: file ? [file] : [] } }
}

const bookingReminder = (db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> => reminder(db, row, config, false)
const guestBookingReminder = (db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> => reminder(db, row, config, true)

/**
 * W92lmn (WQ247): a Payment needed booking its customer paid for online, however they paid. Ended with nothing sent once
 * the booking is cancelled (or is waiting to be paid for again, which a booking paid for can't be).
 */
async function bookingConfirmed(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.confirmed
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const [booking] = await db.query<ChangedBookingRow>(CHANGED_BOOKING_SQL, [row.subject_id, null])
  if (!booking) return { kind: 'skip', reason: 'booking_gone' }
  if (booking.status === 'cancelled') return { kind: 'skip', reason: 'booking_cancelled' }
  if (booking.status === 'payment_needed') return { kind: 'skip', reason: 'not_confirmed' }
  const words = GENERIC_WORDS.bookingConfirmed
  const intro = words.intro(greeting(booking.name))
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: GENERIC_WORDS.cancelled.yourSession, ...changedSession(booking) },
      ...(someMoney(facts.paid) ? [{ label: GENERIC_WORDS.bookingMoved.whatYouPaid, lines: [pounds(facts.paid)] }] : []),
    ],
    button: { label: GENERIC_WORDS.bookingMoved.button, href: `${config.site}/account/bookings/${row.subject_id}` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W103: a membership payment that failed

/**
 * The bookings made with a membership's credits (`$1`) that still have to be paid for, soonest first: those `$2` names, or
 * (null) every one. One paid for, confirmed again, cancelled or past its pay-by time since isn't there.
 */
const BOOKINGS_TO_PAY_SQL = `
SELECT b.id, st.name AS title, ${londonIso('s.start_time')} AS starts_at, (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes,
       to_char(b.payment_due_by AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS pay_by
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.redeemed_membership_id = $1::uuid AND b.redemption_source = 'membership_credit' AND b.status = 'payment_needed'
   AND b.payment_due_by > now() AND ($2::uuid[] IS NULL OR b.id = ANY($2::uuid[]))
 ORDER BY s.start_time, b.id`

interface BookingToPayRow {
  id: string
  title: string
  starts_at: string
  minutes: number | null
  pay_by: string
}

/** A section for each: its session, when it is, and when it has to be paid for by. */
const toPaySections = (bookings: readonly BookingToPayRow[]): NonNullable<GenericEmailProps['sections']> =>
  bookings.map((booking) => ({
    label: GENERIC_WORDS.cancelled.yourSession,
    ...sessionName(booking.title),
    lines: [momentLine(booking.starts_at, booking.minutes), GENERIC_WORDS.bookingsToPay.payBy(whenLine(booking.pay_by))],
  }))

/** W103: the bookings a failed renewal left to be paid for. Ended with nothing sent when none of them still has to be. */
async function bookingPaymentNeeded(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.toPay
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<MembershipNowRow>(MEMBERSHIP_NOW_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  const bookings = await db.query<BookingToPayRow>(BOOKINGS_TO_PAY_SQL, [row.subject_id, facts.bookings])
  const [only] = bookings
  if (!only) return { kind: 'skip', reason: 'nothing_to_pay' }
  const words = GENERIC_WORDS.bookingsToPay
  const count = bookings.length
  const intro = words.intro(greeting(m.first_name), m.name, count)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.subject(count),
    paragraphs: [intro],
    sections: [...toPaySections(bookings), { label: words.whatToDo, lines: [words.payOrLose(count), ...(m.subscription_status === 'past_due' ? [words.orMembership(count)] : [])] }],
    button: { label: words.button(count), href: `${config.site}/account/bookings${count === 1 ? `/${only.id}` : ''}` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject(count), ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/** A later try for the same invoice (`$1`) than `$2` has failed too: its own email says where things stand. */
const LATER_TRY_SQL = `
SELECT 1 AS later FROM email_outbox
 WHERE kind = 'membership_payment_failed' AND subject_id = $3::uuid AND details->'paymentFailed'->>'invoice' = $1::text
   AND (details->'paymentFailed'->>'attempt')::int > $2::int LIMIT 1`

/**
 * W103: a try of the member's payment that failed, which it was, and the next (or that it was the last). Ended with nothing
 * sent once the membership no longer owes it (paid, or ended: each has its own email), or a later try has failed. A next
 * try that has come and gone by the time this is sent isn't named.
 */
async function membershipPaymentFailed(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.paymentFailed
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<MembershipNowRow>(MEMBERSHIP_NOW_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  if (m.subscription_status !== 'past_due') return { kind: 'skip', reason: 'no_longer_owed' }
  if ((await db.query(LATER_TRY_SQL, [facts.invoice, facts.attempt, row.subject_id])).length > 0) return { kind: 'skip', reason: 'later_try' }
  const words = GENERIC_WORDS.paymentFailed
  const dayOf = (moment: string): string => dayMonthLine(londonDay(moment) ?? '')
  const intro = words.intro(greeting(m.first_name), pounds(facts.amount), m.name, dayOf(facts.failedAt))
  const ahead = facts.nextTryAt !== null && Date.parse(facts.nextTryAt) > Date.now()
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      {
        label: words.whatHappensNow,
        lines: [facts.nextTryAt === null ? words.lastTry : [words.thatWas(facts.attempt), ...(ahead ? [words.nextTry(dayOf(facts.nextTryAt))] : [])].join(' '), words.toPutRight],
      },
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/** W103: Stripe ended the membership because no try was paid: what that means, and its bookings still to be paid for. */
async function membershipEnded(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [m] = await db.query<MembershipNowRow>(MEMBERSHIP_NOW_SQL, [row.subject_id])
  if (!m) return { kind: 'skip', reason: 'membership_gone' }
  if (m.subscription_status !== 'cancelled') return { kind: 'skip', reason: 'not_ended' }
  const bookings = await db.query<BookingToPayRow>(BOOKINGS_TO_PAY_SQL, [row.subject_id, null])
  const words = GENERIC_WORDS.membershipEnded
  const intro = words.intro(greeting(m.first_name), m.name)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: words.whatThisMeans, lines: [words.noMorePayments, words.creditsGone, ...(bookings.length > 0 ? [words.bookingsToPay(bookings.length)] : []), words.comeBack] },
      ...toPaySections(bookings),
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

// --- W92o: closing an account, and the copy of a customer's data

/** A code's row, with what its email must still be true of: `works`, it can be used; `newest`, no later code has replaced it. `$2`: the row's address. */
const CLOSE_CODE_SQL = `
SELECT c.first_name, c.closed_at IS NOT NULL AS closed, lower(btrim(c.email)) = lower(btrim($2::text)) AS theirs,
       (k.used_at IS NULL AND k.tries < $3::int AND k.expires_at > now()) AS works,
       NOT EXISTS (SELECT 1 FROM account_close_codes n WHERE n.customer_id = k.customer_id AND (n.created_at, n.id) > (k.created_at, k.id)) AS newest
  FROM account_close_codes k
  JOIN customers c ON c.id = k.customer_id
 WHERE k.id = $1::uuid`

/** W92o (L-A12): the code's digits, made again from its id (close-emails.ts). Ended with nothing sent once it no longer works. */
async function accountCloseCode(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [code] = await db.query<{ first_name: string | null; closed: boolean; theirs: boolean; works: boolean; newest: boolean }>(CLOSE_CODE_SQL, [row.subject_id, row.recipient, CODE_TRIES])
  if (!code) return { kind: 'skip', reason: 'no_row' }
  if (code.closed) return { kind: 'skip', reason: 'account_closed' }
  if (!code.theirs) return { kind: 'skip', reason: 'address_changed' }
  if (!code.newest) return { kind: 'skip', reason: 'code_replaced' }
  if (!code.works) return { kind: 'skip', reason: 'code_ended' }
  if (!config.linkSecret) return { kind: 'fault', error: 'LINK_SIGNING_SECRET is not set: the code can’t be made.', retry: true }
  const words = GENERIC_WORDS.closeCode
  const intro = words.intro(greeting(code.first_name), CODE_MINUTES)
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    code: await closeCodeOf(config.linkSecret, row.subject_id),
    sections: [{ label: words.notYou, lines: [words.staysOpen] }],
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/**
 * W92o: the account is closed. The address and the passes lost are the row's own (the record has the address no more); the
 * first name is still the record's: an email owed is one of the things its name waits for (customer/closed-accounts.ts).
 */
async function accountClosed(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.closed
  if (!row.subject_id || !row.recipient || !facts) return { kind: 'skip', reason: 'no_row' }
  const [customer] = await db.query<{ first_name: string | null; closed: boolean }>('SELECT first_name, closed_at IS NOT NULL AS closed FROM customers WHERE id = $1::uuid', [row.subject_id])
  if (!customer) return { kind: 'skip', reason: 'no_row' }
  if (!customer.closed) return { kind: 'skip', reason: 'not_closed' }
  const words = GENERIC_WORDS.accountClosed
  const intro = words.intro(greeting(customer.first_name))
  const { passes } = facts
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      ...(passes.length > 0 ? [{ label: passes.length === 1 ? words.yourPass : words.yourPasses, lines: passes.map((pass) => words.sessionsLost(pass.sessionsLeft, pass.name)) }] : []),
      { label: words.whatWeKeep, lines: [words.records, words.removedNow] },
      { label: words.comingBack, lines: [words.welcomeBack, words.notYou] },
    ],
    help: false,
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] } }
}

/** The names of the two files of a customer's data. */
export const DATA_FILES = { toRead: 'your-paddock-data.html', forAComputer: 'your-paddock-data.json' } as const

/** The file to read and the JSON, of the same data. */
export async function dataFilesOf(held: HeldData): Promise<Attachment[]> {
  const page = await render(createElement(DataFile, dataFileOf(held)))
  return [
    // A web page, not an email: `render`'s own doctype is the one emails need.
    { filename: DATA_FILES.toRead, content: `<!DOCTYPE html>${page.slice(page.indexOf('<html'), page.lastIndexOf('</html>'))}</html>`, contentType: 'text/html; charset=utf-8' },
    { filename: DATA_FILES.forAComputer, content: JSON.stringify(held, null, 2), contentType: 'application/json; charset=utf-8' },
  ]
}

/**
 * W92o (WQ244): the copy of their data, made now and kept nowhere: the file to read and the JSON, of the same data, dated
 * the day they asked. Only to the address that is theirs still, and only while the account is open.
 */
async function dataExport(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return { kind: 'skip', reason: 'no_row' }
  const [customer] = await db.query<{ first_name: string | null; closed: boolean; theirs: boolean }>(
    'SELECT first_name, closed_at IS NOT NULL AS closed, lower(btrim(email)) = lower(btrim($2::text)) AS theirs FROM customers WHERE id = $1::uuid',
    [row.subject_id, row.recipient]
  )
  if (!customer) return { kind: 'skip', reason: 'no_row' }
  if (customer.closed) return { kind: 'skip', reason: 'account_closed' }
  if (!customer.theirs) return { kind: 'skip', reason: 'address_changed' }
  const held = await dataHeldOn(db, row.subject_id, row.created_at)
  const attachments = await dataFilesOf(held)
  const words = GENERIC_WORDS.dataExport
  const intro = words.intro(greeting(customer.first_name), yearDayLine(londonDay(held.askedAt) ?? ''))
  const props: GenericEmailProps = {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: words.attached, lines: [words.toRead(DATA_FILES.toRead), words.forAComputer(DATA_FILES.forAComputer)] },
      { label: words.notYou, lines: [words.tellUs] },
    ],
    help: false,
  }
  return { kind: 'email', email: { to: row.recipient, subject: words.subject, ...(await rendered(createElement(GenericEmail, props))), attachments } }
}

/** The ending of the address a closed account's record is left with (customer/close.ts): nothing is ever sent there. */
const TO_NOBODY = '@closed.invalid'

/**
 * The row's email as things are now: made, nothing to send, or a fault. A database fault throws (the drain counts the try).
 * W92o: nothing goes to a closed account's made-up address (staff cancelling a membership they sold it since, say, owes one).
 */
export async function composeEmail(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const made = await madeEmail(db, row, config)
  return made.kind === 'email' && made.email.to.trim().toLowerCase().endsWith(TO_NOBODY) ? { kind: 'skip', reason: 'account_closed' } : made
}

async function madeEmail(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  switch (row.kind) {
    case 'order_confirmation':
      return orderConfirmation(db, row, config)
    case 'guest_waiver':
      return waiverEmail(db, row, config, false)
    case 'guest_waiver_signed':
      return waiverEmail(db, row, config, true)
    case 'gift_card':
      return giftCard(db, row, config)
    case 'membership_welcome':
      return membershipWelcome(db, row, config)
    case 'staff_new_order':
      return staffNewOrder(db, row, config)
    case 'booking_cancelled':
      return bookingCancelled(db, row, config, 'session')
    case 'event_booking_cancelled':
      return bookingCancelled(db, row, config, 'event')
    case 'guest_booking_cancelled':
      return guestBookingCancelled(db, row, config)
    case 'membership_cancel_scheduled':
      return membershipCancelScheduled(db, row, config)
    case 'membership_cancel_undone':
      return membershipCancelUndone(db, row, config)
    case 'email_changed_notice':
      return emailChangedNotice(db, row, config)
    case 'booking_moved':
      return bookingMoved(db, row, config)
    case 'guest_booking_moved':
      return guestBookingMoved(db, row, config)
    case 'booking_confirmed':
      return bookingConfirmed(db, row, config)
    case 'event_moved':
      return eventMoved(db, row, config, false)
    case 'guest_event_moved':
      return eventMoved(db, row, config, true)
    case 'booking_reminder':
      return bookingReminder(db, row, config)
    case 'guest_booking_reminder':
      return guestBookingReminder(db, row, config)
    case 'account_close_code':
      return accountCloseCode(db, row, config)
    case 'account_closed':
      return accountClosed(db, row, config)
    case 'data_export':
      return dataExport(db, row, config)
    case 'booking_guest_removed':
      return takenOffBooking(db, row, config, false)
    case 'event_places_removed':
      return takenOffBooking(db, row, config, true)
    case 'contact_message':
      return contactMessage(db, row, config)
    case 'contact_message_received':
      return contactReceived(db, row, config)
    case 'booking_payment_needed':
      return bookingPaymentNeeded(db, row, config)
    case 'membership_payment_failed':
      return membershipPaymentFailed(db, row, config)
    case 'membership_ended':
      return membershipEnded(db, row, config)
  }
}
