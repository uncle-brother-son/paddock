import type { CustomerBooking, CustomerBookingDetail, CustomerBookingsOutput, CustomerEventBooking, CustomerEventBookingDetail, CustomerEventBookingsOutput } from '@/contracts/customer-account'
import { SAMPLE_PICTURES } from '@/components/checkout/sample-confirmation'
import type { AccountRead } from '@/lib/account/api'
import type { OrderPictures } from '@/lib/confirmation/pictures'

// W92a: the account's Bookings and Events as the Worker's four customer reads answer them, for the stories, with
// Figma's own samples (Bookings 1060:7319, Booking detail 1060:7473, Events 1061:7347, Event booking 1061:7499 and
// 1315:28218): Contrast Therapy at 08:00 on Thursday 12 November for two (one credit, Jim at £15.00, a towel), Aufguss
// Session with Henry at 16:00 on Sunday 27 December. Where Figma repeats one booking (the second card, the Past tab),
// the samples are other bookings, so each card shows something of its own.

const calendar = (uid: string, title: string, startsAt: string, endsAt: string) => ({ uid: `${uid}@thepaddockwellnessclub.co.uk`, title, startsAt, endsAt, sequence: 0 })

const VISA = { brand: 'visa', last4: '1234', wallet: null }

/** Upcoming: Figma's first card. */
export const UPCOMING_BOOKING: CustomerBookingDetail = {
  bookingId: 'booking-1',
  name: 'Contrast Therapy',
  sanityServiceTypeId: 'service-contrast',
  startsAt: '2026-11-12T08:00:00+00:00',
  endsAt: '2026-11-12T09:00:00+00:00',
  minutes: 60,
  type: 'public',
  band: 'Off-Peak',
  people: 2,
  waivers: { signed: 1, of: 2 },
  addons: [{ name: 'One Towel Hire', sanityAddonId: 'addon-towel', quantity: 1, price: '3.00', credit: false, ready: true }],
  paid: { money: '18.00', credits: 1 },
  tag: 'upcoming',
  payBy: null,
  calendar: calendar('booking-booking-1', 'Contrast Therapy', '2026-11-12T08:00:00+00:00', '2026-11-12T09:00:00+00:00'),
  // W92m: that day's 08:00 as the booking panel's samples name it (sample-book.ts, samplePublic).
  sessionId: 'public-2026-11-12-08:00',
  // W92e: Jim still to sign, with an email, before the session: Resend waiver email shows on his note. W92z2: and his
  // reminder still to come, so the WaiverNote is Figma's ("We’ll remind Jim before your session.").
  places: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'membership_credit', waiverSigned: true, guestId: 'guest-1', resendWaiver: false, reminderToCome: false },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: false, guestId: 'guest-2', resendWaiver: true, reminderToCome: true },
  ],
  // WQ197: Bob's place on the order's credit beside its money ("£18 + 1 session credit").
  payments: [{ orderId: 'order-1', orderNumber: 'PAD-10482', change: null, amount: '18.00', paidWith: ['card'], card: VISA, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '18.00', sessionCredits: 1, addOnCredits: 0 },
  storeCreditBack: null,
  cutoffs: { moveOrCancel: '2026-11-11T08:00:00+00:00', addOns: '2026-11-12T06:00:00+00:00' },
  offers: { pay: false, move: true, cancel: true, addOns: true, addGuest: true },
  paymentOpen: false,
  cameBack: null,
  cancelClosed: null,
}

/** Upcoming: Figma's second card (six people, every waiver signed, two towels, £231.00), on a day of its own. */
export const SECOND_BOOKING: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  bookingId: 'booking-2',
  startsAt: '2026-11-20T18:00:00+00:00',
  endsAt: '2026-11-20T19:30:00+00:00',
  minutes: 90,
  band: 'Peak',
  people: 6,
  waivers: { signed: 6, of: 6 },
  addons: [{ name: 'One Towel Hire', sanityAddonId: 'addon-towel', quantity: 2, price: '6.00', credit: false, ready: false }],
  paid: { money: '231.00', credits: 0 },
  calendar: calendar('booking-booking-2', 'Contrast Therapy', '2026-11-20T18:00:00+00:00', '2026-11-20T19:30:00+00:00'),
  sessionId: 'public-2026-11-20-18:00',
}

/** Past (Booking detail, Past 1122:14962: 29 October; Jim has signed; the towel has no note). */
export const PAST_BOOKING: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  bookingId: 'booking-3',
  startsAt: '2026-10-29T08:00:00+00:00',
  endsAt: '2026-10-29T09:00:00+00:00',
  waivers: { signed: 2, of: 2 },
  addons: [{ name: 'One Towel Hire', sanityAddonId: 'addon-towel', quantity: 1, price: '3.00', credit: false, ready: false }],
  tag: 'past',
  calendar: null,
  places: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'membership_credit', waiverSigned: true, guestId: 'guest-3', resendWaiver: false, reminderToCome: false },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '15.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-4', resendWaiver: false, reminderToCome: false },
  ],
  payments: [{ orderId: 'order-3', orderNumber: 'PAD-10315', change: null, amount: '18.00', paidWith: ['card'], card: VISA, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }],
  offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false },
}

/**
 * Not drawn (WQ197): a past booking for one paid only with a session pass credit, as live PAD-10055: its order took no
 * money, so its Paid row names the credit alone ("Paid 1 session credit"), with no note of how.
 */
export const CREDIT_ONLY_BOOKING: CustomerBookingDetail = {
  ...PAST_BOOKING,
  bookingId: 'booking-6',
  startsAt: '2026-11-05T10:45:00+00:00',
  endsAt: '2026-11-05T11:45:00+00:00',
  people: 1,
  waivers: { signed: 1, of: 1 },
  addons: [],
  paid: { money: '0.00', credits: 1 },
  places: [{ holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '0.00', paidBy: 'session_pass_credit', waiverSigned: true, guestId: 'guest-6', resendWaiver: false, reminderToCome: false }],
  payments: [{ orderId: 'order-9', orderNumber: 'PAD-10491', change: null, amount: '0.00', paidWith: [], card: null, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '0.00', sessionCredits: 1, addOnCredits: 0 },
}

/**
 * Not drawn: a cancelled booking (under Past, L-A17), paid with store credit and a card, cancelled online (W92f: all
 * £25.00 went back as store credit).
 */
export const CANCELLED_BOOKING: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  bookingId: 'booking-4',
  startsAt: '2026-11-25T18:00:00+00:00',
  endsAt: '2026-11-25T19:00:00+00:00',
  band: 'Peak',
  people: 1,
  waivers: { signed: 1, of: 1 },
  addons: [],
  paid: { money: '25.00', credits: 0 },
  tag: 'cancelled',
  calendar: null,
  places: [{ holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '25.00', paidBy: 'paid', waiverSigned: true, guestId: 'guest-7', resendWaiver: false, reminderToCome: false }],
  payments: [
    { orderId: 'order-4', orderNumber: 'PAD-10501', change: null, amount: '25.00', paidWith: ['store_credit', 'card'], card: { brand: 'mastercard', last4: '4444', wallet: null }, sessionCredits: 0, addOnCredits: 0, addOnsOnly: false },
  ],
  paidInAll: { amount: '25.00', sessionCredits: 0, addOnCredits: 0 },
  offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false },
  cameBack: { storeCredit: '25.00', credit: null, addOnCredits: 0 },
}

/**
 * W92f: UPCOMING_BOOKING as the Worker reads it once cancelled online (not drawn): Cancelled, under Past, with what came
 * back (Jim's £15 and the towel's £3 as store credit; Bob's membership credit, back to use). Its places stay (a cancel
 * keeps them), with no waiver email to send; what it cost stays (a cancel keeps `price_paid`).
 */
export const JUST_CANCELLED_BOOKING: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  tag: 'cancelled',
  calendar: null,
  places: UPCOMING_BOOKING.places.map((place) => ({ ...place, resendWaiver: false, reminderToCome: false })),
  offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false },
  cameBack: { storeCredit: '18.00', credit: 'membership_credit', addOnCredits: 0 },
}

/**
 * W92f: UPCOMING_BOOKING read again once less than 24 hours are left (the popup's quote said so): Cancel is no longer
 * offered; add-ons still are, up to 2 hours before. W92fg2 (WQ218): the Worker says why (its 24 hours alone).
 */
export const INSIDE_24_HOURS_BOOKING: CustomerBookingDetail = { ...UPCOMING_BOOKING, offers: { pay: false, move: false, cancel: false, addOns: true, addGuest: true }, cancelClosed: 'within_24_hours' }

/**
 * W92fg2: UPCOMING_BOOKING checked in on the day (not drawn): nothing more is offered, and the Worker gives no reason
 * (WQ218's note is for the cut-off alone).
 */
export const CHECKED_IN_BOOKING: CustomerBookingDetail = { ...UPCOMING_BOOKING, offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false }, cancelClosed: null }

/** Not drawn (G8): a booking waiting for a payment (its membership's renewal failed), with its pay-by time. Paying for it is all it offers (W92n). */
export const PAYMENT_NEEDED_BOOKING: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  bookingId: 'booking-5',
  startsAt: '2026-11-15T10:00:00+00:00',
  endsAt: '2026-11-15T11:00:00+00:00',
  people: 1,
  waivers: { signed: 1, of: 1 },
  addons: [],
  paid: { money: '0.00', credits: 1 },
  tag: 'payment_needed',
  payBy: '2026-11-12T12:00:00+00:00',
  calendar: calendar('booking-booking-5', 'Contrast Therapy', '2026-11-15T10:00:00+00:00', '2026-11-15T11:00:00+00:00'),
  sessionId: 'public-2026-11-15-10:00',
  places: [{ holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', paidBy: 'membership_credit', waiverSigned: true, guestId: 'guest-8', resendWaiver: false, reminderToCome: false }],
  payments: [{ orderId: 'order-5', orderNumber: 'PAD-10490', change: null, amount: '0.00', paidWith: [], card: null, sessionCredits: 1, addOnCredits: 0, addOnsOnly: false }],
  paidInAll: { amount: '0.00', sessionCredits: 1, addOnCredits: 0 },
  offers: { pay: true, move: false, cancel: false, addOns: false, addGuest: false },
}

/** A list's card is the booking less what only its page shows, field by field as the list read's contract has them. */
function listed({ bookingId, name, sanityServiceTypeId, startsAt, endsAt, minutes, type, band, people, waivers, addons, paid, tag, payBy, calendar }: CustomerBookingDetail): CustomerBooking {
  return { bookingId, name, sanityServiceTypeId, startsAt, endsAt, minutes, type, band, people, waivers, addons, paid, tag, payBy, calendar }
}

export const SAMPLE_BOOKINGS: CustomerBookingsOutput = {
  upcoming: [listed(UPCOMING_BOOKING), listed(SECOND_BOOKING)],
  past: [listed(CANCELLED_BOOKING), listed(PAST_BOOKING)],
}

/** No upcoming (Figma 1180:22205): only past ones. */
export const NO_UPCOMING_BOOKINGS: CustomerBookingsOutput = { upcoming: [], past: SAMPLE_BOOKINGS.past }

export const WITH_PAYMENT_NEEDED: CustomerBookingsOutput = { upcoming: [listed(PAYMENT_NEEDED_BOOKING), ...SAMPLE_BOOKINGS.upcoming], past: SAMPLE_BOOKINGS.past }

/** Upcoming event (Event booking, Upcoming 1061:7499): Bob's member place (both waivers), Jim waiting on his. */
export const UPCOMING_EVENT: CustomerEventBookingDetail = {
  eventBookingId: 'event-booking-1',
  name: 'Aufguss Session with Henry',
  sanityEventId: 'event-aufguss',
  startsAt: '2026-12-27T16:00:00+00:00',
  endsAt: '2026-12-27T17:30:00+00:00',
  places: 2,
  waivers: { signed: 1, of: 2 },
  paid: '45.00',
  tag: 'upcoming',
  calendar: calendar('event-event-booking-1', 'Aufguss Session with Henry', '2026-12-27T16:00:00+00:00', '2026-12-27T17:30:00+00:00'),
  // W92e: Jim still to sign, with an email, before the event: Resend waiver email shows on his note.
  attendees: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '20.00', priceLevel: 'herd', waiverSigned: true, eventWaiverSigned: true, attendeeId: 'attendee-1', resendWaiver: false, reminderToCome: false },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: false, attendeeId: 'attendee-2', resendWaiver: true, reminderToCome: true },
  ],
  payments: [{ orderId: 'order-6', orderNumber: 'PAD-10483', amount: '45.00', paidWith: ['card'], card: VISA }],
  cancelUntil: '2026-12-25T16:00:00+00:00',
  offers: { cancel: true },
  // W92f: all £45.00 would go back as store credit.
  cancelStoreCredit: '45.00',
  cameBack: null,
  cancelClosed: null,
}

/** Figma's second event card: one place, £0.00 (W92a report: shown as "£0"). An event that asks no waiver. */
export const FREE_EVENT: CustomerEventBookingDetail = {
  ...UPCOMING_EVENT,
  eventBookingId: 'event-booking-2',
  name: 'Open Morning',
  sanityEventId: 'event-open-morning',
  startsAt: '2027-01-09T09:00:00+00:00',
  endsAt: '2027-01-09T11:00:00+00:00',
  places: 1,
  waivers: null,
  paid: '0.00',
  calendar: calendar('event-event-booking-2', 'Open Morning', '2027-01-09T09:00:00+00:00', '2027-01-09T11:00:00+00:00'),
  attendees: [{ holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '0.00', priceLevel: 'public', waiverSigned: null, eventWaiverSigned: null, attendeeId: 'attendee-3', resendWaiver: false, reminderToCome: false }],
  payments: [{ orderId: 'order-7', orderNumber: 'PAD-10484', amount: '0.00', paidWith: [], card: null }],
  cancelUntil: '2027-01-09T09:00:00+00:00',
  cancelStoreCredit: '0.00',
}

/**
 * Past event (Event booking, Past 1315:28218): Sunrise Yoga, Bob's member place and Jim, who never signed. Figma's
 * frame says "1 person" and "£15.00" over both rows (its sample slip, W92a report): here the two agree, "2 people"
 * and £40.00.
 */
export const PAST_EVENT: CustomerEventBookingDetail = {
  ...UPCOMING_EVENT,
  eventBookingId: 'event-booking-3',
  name: 'Sunrise Yoga',
  sanityEventId: 'event-sunrise',
  startsAt: '2026-10-17T08:00:00+01:00',
  endsAt: '2026-10-17T09:00:00+01:00',
  places: 2,
  waivers: { signed: 1, of: 2 },
  paid: '40.00',
  tag: 'past',
  calendar: null,
  attendees: [
    { holder: true, name: 'Bob Test', email: 'bob@gmail.com', price: '15.00', priceLevel: 'herd', waiverSigned: true, eventWaiverSigned: null, attendeeId: 'attendee-4', resendWaiver: false, reminderToCome: false },
    { holder: false, name: 'Jim Test', email: 'jim@gmail.com', price: '25.00', priceLevel: 'public', waiverSigned: false, eventWaiverSigned: null, attendeeId: 'attendee-5', resendWaiver: false, reminderToCome: false },
  ],
  payments: [{ orderId: 'order-8', orderNumber: 'PAD-10315', amount: '40.00', paidWith: ['card'], card: VISA }],
  cancelUntil: null,
  offers: { cancel: false },
  cancelStoreCredit: null,
}

/**
 * W92f: UPCOMING_EVENT as the Worker reads it once cancelled online (not drawn): both places still listed (cancelled
 * with the booking), its £45 back as store credit, its cut-off as it was, nothing more offered.
 */
export const JUST_CANCELLED_EVENT: CustomerEventBookingDetail = {
  ...UPCOMING_EVENT,
  tag: 'cancelled',
  calendar: null,
  attendees: UPCOMING_EVENT.attendees.map((place) => ({ ...place, resendWaiver: false, reminderToCome: false })),
  offers: { cancel: false },
  cancelStoreCredit: null,
  cameBack: { storeCredit: '45.00' },
}

/**
 * W92f: UPCOMING_EVENT read again once its cut-off has passed (the popup's quote said so): Cancel is no longer offered.
 * W92fg2 (WQ218): the Worker says why (its cut-off alone).
 */
export const AFTER_CUTOFF_EVENT: CustomerEventBookingDetail = { ...UPCOMING_EVENT, offers: { cancel: false }, cancelStoreCredit: null, cancelClosed: 'after_cutoff' }

/** As `listed`, for an event booking. */
function listedEvent({ eventBookingId, name, sanityEventId, startsAt, endsAt, places, waivers, paid, tag, calendar }: CustomerEventBookingDetail): CustomerEventBooking {
  return { eventBookingId, name, sanityEventId, startsAt, endsAt, places, waivers, paid, tag, calendar }
}

export const SAMPLE_EVENT_BOOKINGS: CustomerEventBookingsOutput = { upcoming: [listedEvent(UPCOMING_EVENT), listedEvent(FREE_EVENT)], past: [listedEvent(PAST_EVENT)] }

export const NO_UPCOMING_EVENTS: CustomerEventBookingsOutput = { upcoming: [], past: SAMPLE_EVENT_BOOKINGS.past }

/** The events' own words (Figma's samples), as app/account/actions.ts gives them. */
export const SAMPLE_INTROS: Record<string, string> = {
  'event-aufguss': 'A guided Aufguss with Henry: towel-waved heat infusions with seasonal essential oils, followed by a cold plunge. Meet at the sauna at 15:50.',
  'event-sunrise': 'A gentle guided yoga session as the sun comes up. Arrive by 07:50.',
}

/** Sanity's answer for the pictures: the Aufguss event's (the confirmation's sample); the sessions have none, as Figma draws them. */
export const SAMPLE_ACCOUNT_PICTURES: OrderPictures = SAMPLE_PICTURES

/** A read that answers at once. */
export const answered =
  <Answer>(answer: Answer) =>
  async (): Promise<AccountRead<Answer>> => ({ kind: 'answer', answer })
