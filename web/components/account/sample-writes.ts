import type {
  CustomerCardSaveOutput,
  CustomerCardSetupOutput,
  CustomerEmailCheckOutput,
  CustomerEmailSyncOutput,
  CustomerMembershipCancelOutput,
  CustomerMembershipCancelQuote,
  CustomerMembershipKeepOutput,
  CustomerPaymentRetryOutput,
  CustomerPaymentRetryQuote,
  CustomerResendOutput,
} from '@/contracts/customer-account'
import type { CustomerBookingCancelOutput, CustomerBookingCancelQuote, CustomerEventCancelOutput, CustomerEventCancelQuote } from '@/contracts/customer-cancels'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { StripeOutcome } from '@/lib/checkout/payment-seam'

// W92e: the account's presses as a story gives them (lib/account/writes.ts, `AccountWrites`): each answers at once.
// W92f: and the cancel's, for the samples' bookings (sample-bookings.ts), in the Worker's words
// (server/rules/customer/cancel-words.ts). W92g: and the membership's cancel and keep, for the samples' memberships
// (sample-memberships.ts), in the Worker's words (server/rules/customer/membership-words.ts). W92h: and Update card's
// and Add card's two presses, in the Worker's words (server/rules/customer/card-words.ts). W92i: and paying a failed
// renewal, its quote and its press, in the Worker's words (server/rules/customer/payment-words.ts). W92j: and Change
// email's check and sync, in the Worker's words (server/rules/customer/email-words.ts). W92o: Close my account's and
// Download my data's are in sample-close.ts.

/** A resend that went: the Worker's answer. */
export const SENT: AccountWrite<CustomerResendOutput> = { kind: 'done', answer: { status: 'sent' } }

/** A refusal in the Worker's words, with its reason and the field it names (none: null). */
export const refused = (message: string, reason: string, field: string | null = null): { kind: 'refused'; message: string; reason: string; field: string | null } => ({ kind: 'refused', message, reason, field })

/** The words the Worker gives while `customer_details` is off (server/rules/customer/account-words.ts). */
export const SWITCHED_OFF = refused('Sorry, we can’t make this change online right now. Please try again later.', 'switched_off')

const NO_ANSWER = async () => ({ kind: 'no_answer' }) as const

/** Every press with no answer: a story gives the ones it presses. */
export const NO_WRITES: AccountWrites = {
  details: NO_ANSWER,
  address: NO_ANSWER,
  preferences: NO_ANSWER,
  guestWaiver: NO_ANSWER,
  attendeeWaiver: NO_ANSWER,
  giftCard: NO_ANSWER,
  bookingCancelQuote: NO_ANSWER,
  bookingCancel: NO_ANSWER,
  eventCancelQuote: NO_ANSWER,
  eventCancel: NO_ANSWER,
  membershipCancelQuote: NO_ANSWER,
  membershipCancel: NO_ANSWER,
  membershipKeep: NO_ANSWER,
  planChangeQuote: NO_ANSWER,
  planChange: NO_ANSWER,
  planChangeUndo: NO_ANSWER,
  cardSetup: NO_ANSWER,
  cardSave: NO_ANSWER,
  paymentRetryQuote: NO_ANSWER,
  paymentRetry: NO_ANSWER,
  emailCheck: NO_ANSWER,
  emailSync: NO_ANSWER,
  bookingPaymentFinish: NO_ANSWER,
  bookingAddOnsQuote: NO_ANSWER,
  bookingAddOns: NO_ANSWER,
  bookingGuestQuote: NO_ANSWER,
  bookingGuest: NO_ANSWER,
  bookingMoveQuote: NO_ANSWER,
  bookingMove: NO_ANSWER,
  bookingSettleQuote: NO_ANSWER,
  bookingSettle: NO_ANSWER,
  closeQuote: NO_ANSWER,
  closeCode: NO_ANSWER,
  close: NO_ANSWER,
  exportState: NO_ANSWER,
  exportData: NO_ANSWER,
}

/**
 * The ids the cancel's answers carry: a booking's real id is a UUID, which W33's contract checks (the sample bookings'
 * own ids are names; the popup never compares the two).
 */
const BOOKING_ID = '00000000-0000-4000-8000-000000000001'
const EVENT_BOOKING_ID = '00000000-0000-4000-8000-000000000002'

/**
 * The cancel's quote for UPCOMING_BOOKING, as Figma's popup has it (1135:10658): Jim's £15 and the towel's £3 to store
 * credit, Bob's membership credit back to use.
 */
export const BOOKING_QUOTE: CustomerBookingCancelQuote = {
  bookingId: BOOKING_ID,
  canCancel: true,
  storeCredit: 18,
  creditReturned: 'membership_credit',
  creditUsableAgain: true,
  blocked: null,
}

/** The same once the month Bob's credit came from has ended (not drawn): it comes back, but not to use. */
export const BOOKING_QUOTE_CREDIT_LOST: CustomerBookingCancelQuote = { ...BOOKING_QUOTE, creditUsableAgain: false }

/** What the cancel answers for it. */
export const BOOKING_CANCELLED: CustomerBookingCancelOutput = {
  cancelled: true,
  bookingId: BOOKING_ID,
  storeCreditRefunded: 18,
  storeCreditBalance: 43,
  creditReturned: 'membership_credit',
  creditUsableAgain: true,
  addonCreditsReturned: 0,
}

/** The quote for UPCOMING_EVENT: both places' £45 to store credit. */
export const EVENT_QUOTE: CustomerEventCancelQuote = {
  eventBookingId: EVENT_BOOKING_ID,
  canCancel: true,
  places: 2,
  wholeBooking: true,
  storeCredit: 45,
  refundCutoffAt: '2026-12-25T16:00:00+00:00',
  blocked: null,
}

export const EVENT_CANCELLED: CustomerEventCancelOutput = {
  cancelled: true,
  eventBookingId: EVENT_BOOKING_ID,
  places: 2,
  storeCreditRefunded: 45,
  storeCreditBalance: 70,
  bookingCancelled: true,
  placesLeft: 0,
}

/** A quote that can't be cancelled, with the Worker's reason and words (as its quote gives them, `blocked`). */
const blockedQuote = (reason: string, message: string): CustomerBookingCancelQuote => ({ ...BOOKING_QUOTE, canCancel: false, storeCredit: 0, creditReturned: null, creditUsableAgain: false, blocked: { reason, message } })

/** The refusals the brief names, in the Worker's words. */
export const BOOKING_INSIDE_24_HOURS = blockedQuote(
  'within_24_hours',
  'Bookings can be cancelled online up to 24 hours before they start. This one starts in less than 24 hours, or has already started, so it can’t be cancelled online.'
)
export const BOOKING_PAYMENT_OPEN = blockedQuote('card_payment_open', 'A payment for this booking is still going through, so it can’t be cancelled just now. Please try again in a few minutes, or get in touch.')
export const BOOKING_CHECKED_IN = blockedQuote('checked_in', 'This booking has already been checked in, so it can’t be cancelled online. Please get in touch if you need help.')
export const EVENT_AFTER_CUTOFF: CustomerEventCancelQuote = {
  ...EVENT_QUOTE,
  canCancel: false,
  storeCredit: 0,
  blocked: { reason: 'after_cutoff', message: 'The date for cancelling this event online has passed. Please get in touch if you need help.' },
}

/** The cancel refused because the amount changed since the quote (Q18), giving no quote (the Worker's read again failed). */
export const FIGURES_CHANGED_REFUSAL = refused('The amount you would get back has changed. Please check the new amount and confirm again.', 'refund_changed')

/**
 * W92fg2 (the W92fg report's noticed 10): the same as the Worker gives it, with the quote as it now stands
 * (`details.quote`): staff took the towel off meanwhile, so £15 now. `BOOKING_FIGURES_CHANGED_BLOCKED`: one whose quote
 * now says it can't be cancelled (less than 24 hours by then).
 */
export const BOOKING_FIGURES_CHANGED = { ...FIGURES_CHANGED_REFUSAL, quote: { ...BOOKING_QUOTE, storeCredit: 15 } }
export const BOOKING_FIGURES_CHANGED_BLOCKED = { ...FIGURES_CHANGED_REFUSAL, quote: BOOKING_INSIDE_24_HOURS }

/** W92fg2: an event booking's (its own reason, the same words), Jim's place now worth £20, so £40. */
export const EVENT_FIGURES_CHANGED = {
  ...refused('The amount you would get back has changed. Please check the new amount and confirm again.', 'figures_changed'),
  quote: { ...EVENT_QUOTE, storeCredit: 40 },
}

/** While `customer_cancels` is off (the quote's route refuses as the cancel's does). */
export const CANCELS_OFF = refused('Cancelling online isn’t available at the moment. Please get in touch and we’ll help.', 'customer_cancels_off')

// --- W92g: Cancel membership and Keep my membership.

/**
 * The cancel's quote for ACTIVE (Core, started 12 September, renewing on the 12th), as Figma's popup has it (1170:12340):
 * it ends on 12 November 2026, its minimum term complete, no more payments.
 */
export const MEMBERSHIP_QUOTE: CustomerMembershipCancelQuote = {
  membershipId: 'membership-active',
  canCancel: true,
  billing: 'monthly',
  endsOn: '2026-11-12',
  paymentsLeft: [],
  minimumTerm: { months: 2, complete: true },
  blocked: null,
}

/** G20 (not drawn): ACTIVE_IN_TERM, started 12 October: it ends on 12 December, with one more payment, 12 November. */
export const MEMBERSHIP_QUOTE_IN_TERM: CustomerMembershipCancelQuote = {
  membershipId: 'membership-in-term',
  canCancel: true,
  billing: 'monthly',
  endsOn: '2026-12-12',
  paymentsLeft: [{ on: '2026-11-12', amount: '45.00' }],
  minimumTerm: { months: 2, complete: false },
  blocked: null,
}

/**
 * G20 (not drawn): ACTIVE_MOVED, started 25 October with its payments moved to the 15th (a payment date change): it ends
 * on 25 December, with two more payments, 15 November and 15 December.
 */
export const MEMBERSHIP_QUOTE_TWO_PAYMENTS: CustomerMembershipCancelQuote = {
  ...MEMBERSHIP_QUOTE_IN_TERM,
  membershipId: 'membership-moved',
  endsOn: '2026-12-25',
  paymentsLeft: [
    { on: '2026-11-15', amount: '45.00' },
    { on: '2026-12-15', amount: '45.00' },
  ],
}

/** Not drawn: UNLIMITED, yearly: it ends at its renewal, 1 February 2027, with no payments and no minimum term. */
export const MEMBERSHIP_QUOTE_YEARLY: CustomerMembershipCancelQuote = {
  membershipId: 'membership-unlimited',
  canCancel: true,
  billing: 'yearly',
  endsOn: '2027-02-01',
  paymentsLeft: [],
  minimumTerm: null,
  blocked: null,
}

/** A quote that can't be cancelled, with W40's reason in the Worker's words (as its quote gives them, `blocked`). */
const blockedMembershipQuote = (reason: string, message: string): CustomerMembershipCancelQuote => ({ ...MEMBERSHIP_QUOTE, canCancel: false, endsOn: null, paymentsLeft: [], blocked: { reason, message } })

export const MEMBERSHIP_RENEWS_TODAY = blockedMembershipQuote('renewal_due_today', 'Your membership renews today. Please try again once today’s payment has gone through.')
export const MEMBERSHIP_DATE_CHANGING = blockedMembershipQuote('payment_date_changing', 'Your payment date is being changed just now. Please try again in a few minutes.')
export const MEMBERSHIP_STILL_SENDING = blockedMembershipQuote('still_sending', 'We’re still confirming your last change with our payment provider. Please try again in 15 minutes.')
export const MEMBERSHIP_ALREADY_ENDING = blockedMembershipQuote('already_cancelling', 'Your membership is already set to end.')
export const MEMBERSHIP_NOT_ACTIVE = blockedMembershipQuote('not_active', 'We can’t change your membership online right now. Please get in touch and we’ll help.')
export const MEMBERSHIP_NO_RENEWAL_DATE = blockedMembershipQuote('no_renewal_date', 'We can’t cancel your membership online. Please get in touch and we’ll help.')

/** What the cancel answers for MEMBERSHIP_QUOTE; and when Stripe's answer wasn't clear (the change made, being finished). */
export const MEMBERSHIP_CANCELLED: CustomerMembershipCancelOutput = { membershipId: 'membership-active', endsOn: '2026-11-12', confirming: null }
export const MEMBERSHIP_CONFIRMING = { message: 'We’re confirming this with our payment provider.' }
export const MEMBERSHIP_CANCELLED_CONFIRMING: CustomerMembershipCancelOutput = { ...MEMBERSHIP_CANCELLED, confirming: MEMBERSHIP_CONFIRMING }

/** What Keep my membership answers for CANCELLING. */
export const MEMBERSHIP_KEPT: CustomerMembershipKeepOutput = { membershipId: 'membership-cancelling', confirming: null }
export const MEMBERSHIP_KEPT_CONFIRMING: CustomerMembershipKeepOutput = { ...MEMBERSHIP_KEPT, confirming: MEMBERSHIP_CONFIRMING }

/** The presses' refusals, in the Worker's words. */
/**
 * W92fg-fixes (the W92g report's noticed 10): as the Worker gives it, with the quote as it now stands (staff moved the
 * payment date to the 15th meanwhile); `MEMBERSHIP_FIGURES_CHANGED_BARE`, one with none (the Worker's read again failed).
 */
export const MEMBERSHIP_FIGURES_CHANGED_BARE = refused('Your membership’s details have changed since you opened this. Please check them and confirm again.', 'figures_changed')
export const MEMBERSHIP_FIGURES_CHANGED = { ...MEMBERSHIP_FIGURES_CHANGED_BARE, quote: { ...MEMBERSHIP_QUOTE, endsOn: '2026-11-15' } }
export const MEMBERSHIP_CANCEL_STRIPE_REFUSED = refused(
  'We couldn’t cancel your membership just now, so nothing has changed. Please try again, or get in touch and we’ll help.',
  'stripe_refused'
)
export const MEMBERSHIP_KEEP_STRIPE_REFUSED = refused('We couldn’t keep your membership just now, so it’s still set to end. Please try again, or get in touch and we’ll help.', 'stripe_refused')
export const MEMBERSHIP_KEEP_STILL_SENDING = refused('We’re still confirming your last change with our payment provider. Please try again in 15 minutes.', 'still_sending')
export const MEMBERSHIP_NOTHING_TO_KEEP = refused('Your membership isn’t set to end, so there’s nothing to keep.', 'not_cancelling')
export const MEMBERSHIP_NOT_FOUND = refused('We couldn’t find that membership.', 'membership_not_found')
/** W92fg-fixes (S1): the press rolled back by the database, nothing changed (the cancel's and the keep's alike). */
export const MEMBERSHIP_TRY_AGAIN = refused('Nothing has changed. Please try again.', 'try_again')
/** While `customer_memberships` (or staff's `membership_changes`) is off: the quote and both presses refuse so. */
export const MEMBERSHIPS_OFF = refused('Sorry, we can’t make this change online right now. Please try again later.', 'switched_off')

// --- W92h: Update card and Add card.

/** What the first press answers: a card-save's client secret, in Stripe's shape (the card-save's id, then its secret). */
export const CARD_SETUP: CustomerCardSetupOutput = { clientSecret: 'seti_story1_secret_story' }

/**
 * What Stripe's form answers once it has confirmed the card with that secret (components/checkout/sample-payment.ts, a
 * story's `card` or `wallet`): no words of the bank's, and the card-save's id, which the page gives the Worker.
 */
export const CARD_CONFIRMED: StripeOutcome = { cardWords: null, setupIntentId: 'seti_story1' }

/** The bank refused the card, in Stripe's own words: nothing is sent to the Worker. */
export const CARD_DECLINED: StripeOutcome = { cardWords: 'Your card was declined.', setupIntentId: 'seti_story1' }

/** What the save answers: the card now saved (Personal info shows it at once), every live membership moved to it. */
export const CARD_SAVED: CustomerCardSaveOutput = { card: { brand: 'mastercard', last4: '4444', expMonth: 4, expYear: 2030 }, confirming: null }

/** The same when a membership's renewals couldn't be moved to it yet (the automatic check sends it again). */
export const CARD_SAVED_CONFIRMING: CustomerCardSaveOutput = { ...CARD_SAVED, confirming: MEMBERSHIP_CONFIRMING }

/** The save's refusals, in the Worker's words; nothing is saved by any of them. */
export const CARD_NOT_FOUND = refused('We couldn’t find that card. Nothing has changed. Please try again.', 'card_not_found')
export const CARD_NOT_CONFIRMED = refused('We couldn’t confirm this card with your bank, so it hasn’t been saved. Please try again, or use a different card.', 'not_confirmed')
export const CARD_NOT_REUSABLE = refused('This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.', 'not_reusable')
export const CARD_TRY_AGAIN = refused('We couldn’t save your card just now. Nothing has changed. Please try again.', 'try_again')
/** W92i2 (the batch 3 review's S2): too many of one card press from the caller's address in a minute: either press refuses so. */
export const CARD_TOO_MANY_TRIES = refused('Too many tries. Please wait a minute and try again.', 'too_many_tries')
/** While `customer_cards` (or staff's `card_moves`) is off: both presses refuse so. */
export const CARDS_OFF = refused('Sorry, we can’t make this change online right now. Please try again later.', 'switched_off')

// --- W92i: pay a failed renewal now ("Save card and pay", "Pay").

/**
 * The quote for PAYMENT_FAILED (Core, £45 due 12 November, one booking waiting): £45 still to pay, and the saved Visa
 * can be charged for it as things stand.
 */
export const PAY_QUOTE: CustomerPaymentRetryQuote = {
  membershipId: 'membership-failed',
  amount: '45.00',
  card: { brand: 'visa', last4: '1234' },
  canPay: true,
  bookingsToPay: 1,
  blocked: null,
}

/** The same once a card saved from the popup (CARD_SAVED) is the customer's card and the membership's. */
export const PAY_QUOTE_NEW_CARD: CustomerPaymentRetryQuote = { ...PAY_QUOTE, card: { brand: 'mastercard', last4: '4444' } }

/** An amount with pence (a part-month renewal): "£44.12". */
export const PAY_QUOTE_PENCE: CustomerPaymentRetryQuote = { ...PAY_QUOTE, amount: '44.12' }

/** A quote that can't be paid with the saved card as it is, in the Worker's words (`blocked`); `payable`: a card save would let it be. */
const blockedPay = (reason: NonNullable<CustomerPaymentRetryQuote['blocked']>['reason'], message: string, payable = false): CustomerPaymentRetryQuote => ({
  ...PAY_QUOTE,
  amount: payable ? PAY_QUOTE.amount : null,
  canPay: false,
  blocked: { reason, message },
})

/** No card is saved: the amount is still given, for "Save card and pay". */
export const PAY_QUOTE_NO_CARD: CustomerPaymentRetryQuote = { ...blockedPay('no_saved_card', 'You don’t have a saved card yet. Add a card to make this payment.', true), card: null }
/**
 * The saved card isn't ready to charge (R4) and a save of the customer's is in hand (a card step is open): no amount,
 * so no second save is offered (W92i2, the batch 3 review's S1).
 */
export const PAY_QUOTE_CARD_NOT_READY = blockedPay('card_not_ready', 'We’re still setting up your card with our payment provider. Please try again in a few minutes.')
/** The same once the popup has saved CARD_SAVED and its move of the membership is still to be confirmed: that card is the one named. */
export const PAY_QUOTE_NEW_CARD_NOT_READY: CustomerPaymentRetryQuote = { ...PAY_QUOTE_CARD_NOT_READY, card: { brand: 'mastercard', last4: '4444' } }
/**
 * The saved card isn't the membership's card and no save is in hand: the amount is still given, for a card saved now.
 * W92i3 (the W92i2 report's noticed 6): its own reason and words (waiting changes nothing, so not "try again in a few minutes").
 */
export const PAY_QUOTE_CARD_NOT_MOVED = blockedPay('card_not_usable', 'Your saved card can’t be used for this payment. Add a card to pay.', true)
/** Nothing the website can take now: no amount, so no pay press. */
export const PAY_QUOTE_STILL_CONFIRMING = blockedPay('still_confirming', 'We’re still confirming your last payment with our payment provider. You don’t need to pay again.')
export const PAY_QUOTE_BANK_CONFIRMATION = blockedPay('bank_confirmation', 'Your bank wants to confirm this payment. Please call us.')
export const PAY_QUOTE_BUSY = blockedPay('busy', 'We’re making another change to your membership just now. Please try again in a few minutes.')
export const PAY_QUOTE_NOTHING_TO_PAY = blockedPay('nothing_to_pay', 'There’s nothing to pay on this membership right now. Your last payment may already have gone through.')
export const PAY_QUOTE_ENDED = blockedPay('membership_ended', 'This membership has ended, so we can’t take this payment. Please get in touch and we’ll help.')
export const PAY_QUOTE_GET_IN_TOUCH = blockedPay('get_in_touch', 'We can’t take this payment online. Please get in touch and we’ll help.')

/** What the press answers: £45 taken on the saved Visa, the booking that was waiting confirmed, the membership active again. */
export const PAID: CustomerPaymentRetryOutput = { membershipId: 'membership-failed', amount: '45.00', alreadyPaid: false, card: { brand: 'visa', last4: '1234' }, bookingsConfirmed: 1, confirming: null }
/** The same on the card the popup just saved. */
export const PAID_NEW_CARD: CustomerPaymentRetryOutput = { ...PAID, card: { brand: 'mastercard', last4: '4444' } }
/** One of Stripe's own tries had paid it by then: this press took nothing. */
export const PAID_ALREADY: CustomerPaymentRetryOutput = { ...PAID, amount: '0.00', alreadyPaid: true }
/** Taken, and the membership isn't up to date yet. */
export const PAID_UPDATING: CustomerPaymentRetryOutput = { ...PAID, bookingsConfirmed: 0, confirming: { message: 'Your payment has gone through. We’re bringing your membership up to date.' } }
/** No clear end yet: nobody can say whether it was taken (no amount). */
export const PAY_CONFIRMING: CustomerPaymentRetryOutput = { ...PAID, amount: null, bookingsConfirmed: 0, confirming: { message: 'We’re confirming this payment with our payment provider. You don’t need to pay again.' } }
/** Taken after the membership had ended: a person refunds it. */
export const PAID_AFTER_END: CustomerPaymentRetryOutput = { ...PAID, bookingsConfirmed: 0, confirming: { message: 'Your payment went through, but your membership had already ended. We’ll be in touch to refund it.' } }

/** The press's refusals, in the Worker's words; nothing is taken by any of them. */
export const PAY_DECLINED = refused('Your card was declined. Nothing has been taken.', 'declined')
export const PAY_BANK_CONFIRMATION = refused('Your bank wants to confirm this payment. Please call us.', 'bank_confirmation')
export const PAY_NOT_TAKEN = refused('We couldn’t take this payment, and nothing has been taken. Please try again, or get in touch and we’ll help.', 'not_taken')
export const PAY_TRY_AGAIN = refused('We couldn’t take the payment just now. Nothing has been taken. Please try again.', 'try_again')
/** W92i2 (the batch 3 review's S2): too many payment presses from the caller's address in a minute (the press only, never the quote). */
export const PAY_TOO_MANY_TRIES = refused('Too many tries. Please wait a minute and try again.', 'too_many_tries')
export const PAY_CARD_NOT_READY = refused('We’re still setting up your card with our payment provider. Please try again in a few minutes.', 'card_not_ready')
/** W92i3: the saved card can't be charged (it isn't the membership's card) and no save of it is in hand: a press's refusal. */
export const PAY_CARD_NOT_USABLE = refused('Your saved card can’t be used for this payment. Add a card to pay.', 'card_not_usable')
export const PAY_STILL_CONFIRMING = refused('We’re still confirming your last payment with our payment provider. You don’t need to pay again.', 'still_confirming')
export const PAY_BUSY = refused('We’re making another change to your membership just now. Please try again in a few minutes.', 'busy')
export const PAY_NOTHING_TO_PAY = refused('There’s nothing to pay on this membership right now. Your last payment may already have gone through.', 'nothing_to_pay')
export const PAY_ENDED = refused('This membership has ended, so we can’t take this payment. Please get in touch and we’ll help.', 'membership_ended')
export const PAY_NO_SAVED_CARD = refused('You don’t have a saved card yet. Add a card to make this payment.', 'no_saved_card')
export const PAY_GET_IN_TOUCH = refused('We can’t take this payment online. Please get in touch and we’ll help.', 'get_in_touch')
export const PAY_NOT_FOUND = refused('We couldn’t find that membership.', 'membership_not_found')
/** R7: the amount or the card is no longer what was confirmed, with none of the quote (the Worker's read again failed)... */
export const PAY_FIGURES_CHANGED_BARE = refused('This payment has changed since you opened this. Please check it and try again.', 'figures_changed')
/** ...and as the Worker gives it, with the quote as it now stands: £44.12 now, on the same card. */
export const PAY_FIGURES_CHANGED = { ...PAY_FIGURES_CHANGED_BARE, quote: PAY_QUOTE_PENCE }
/** The same after the popup saved CARD_SAVED: £44.12 now, on that card. */
export const PAY_FIGURES_CHANGED_NEW_CARD = { ...PAY_FIGURES_CHANGED_BARE, quote: { ...PAY_QUOTE_PENCE, card: { brand: 'mastercard', last4: '4444' } } }
/** While `customer_payments` (or staff's `payment_retries`) is off: the quote and the press refuse so. */
export const PAYMENTS_OFF = refused('Sorry, we can’t take this payment online right now. Please try again later, or get in touch and we’ll help.', 'switched_off')

// --- W92j: Change email (Bob, bob@gmail.com, to bob.new@gmail.com, as Figma's code popup has it, 1399:38299).

/** What the check answers: the address as the record would hold it. */
export const EMAIL_CHECKED: CustomerEmailCheckOutput = { email: 'bob.new@gmail.com' }
/** What the sync answers once the code is confirmed: the record now holds the sign-in's address. */
export const EMAIL_SYNCED: CustomerEmailSyncOutput = { email: 'bob.new@gmail.com', changed: true }
/** The same when the record held it already (a sign-in's mend got there first, or the press sent again). */
export const EMAIL_SYNCED_ALREADY: CustomerEmailSyncOutput = { email: 'bob.new@gmail.com', changed: false }

/** The refusals, in the Worker's words (server/rules/customer/email-words.ts); nothing is written by any of them. */
export const EMAIL_TAKEN = refused('That email address is already in use. Please use a different one.', 'email_taken', 'email')
export const EMAIL_SAME = refused('That’s the email address you already use.', 'same_email', 'email')
export const EMAIL_INVALID = refused('Enter a valid email address.', 'email_invalid', 'email')
/** From the sync: another customer took the address between the code and the press. */
export const EMAIL_TAKEN_AFTER_CODE = refused('We couldn’t finish changing your email, because that address is already used by another account. Please get in touch and we’ll help.', 'email_taken')
export const EMAIL_TRY_AGAIN = refused('That didn’t save. Please try again.', 'try_again')
export const EMAIL_TOO_MANY_TRIES = refused('Too many tries. Please wait a minute and try again.', 'too_many_tries')
/** While `customer_email` is off: the check and the sync refuse so. */
export const EMAIL_OFF = refused('Sorry, we can’t make this change online right now. Please try again later.', 'switched_off')
