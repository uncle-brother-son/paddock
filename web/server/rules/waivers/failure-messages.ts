// Brief W90d5 item 2 (WQ187): the words of Send waiver email, the staff press on a session guest's place (the booking
// window) or an event attendee's (the attendee list). The Worker's own: no old function sent a waiver email. A place
// that isn't there is answered in the waiver flags' own words (bookings/admin-failure-messages.ts,
// events/admin-failure-messages.ts). staff-waiver-email.test.ts holds these word for word.

export const STAFF_WAIVER_EMAIL_WORDS = {
  /** `sent`: queued, and sent straight away (the 5-minute schedule sends it if that can't). */
  sent: (email: string): string => `Waiver email sent to ${email}.`,
  guest: {
    nothingToSign: "This guest's waiver is already signed, so there's nothing to send.",
    cancelled: "This booking is cancelled, so there's no waiver to sign.",
    ended: 'This session has ended, so the waiver can no longer be signed online.',
    noEmail: 'This guest has no email address, so there is nowhere to send it. They can sign at the desk.',
  },
  attendee: {
    nothingToSign: "This attendee has nothing left to sign, so there's nothing to send.",
    cancelled: "This place has been cancelled, so there's no waiver to sign.",
    ended: 'This event has ended, so the waiver can no longer be signed online.',
    noEmail: 'This attendee has no email address, so there is nowhere to send it. They can sign at the desk.',
  },
  /** Refused (`account_holder`): the invite is worded for a guest someone else booked, and an order sends the booker none. */
  accountHolder: "A waiver email goes only to the guests someone booked for, not to the booker's own place. The booker signs at the desk.",
} as const
