import type { BookingChangePayment, BookingChangePayQuote, FinishBookingPaymentOutput } from '@/contracts/booking-payments'

// W92k: how a change to a booking can be paid and how its payment ended, as the Worker answers them
// (contracts/booking-payments.ts), for the stories of the one "pay for a change" step and its tests. Figma's sample
// (AddOnsPayModal 1399:34508): £3 of towel hire and £12 of smoothies on a Contrast Therapy booking, £15 to pay with the
// saved Visa •••• 1234. No real customer, card or payment is in any of them.

/** £15 of add-ons: £12 of store credit offered and not used, the saved card, nothing taken off. */
const ADD_ONS: BookingChangePayQuote = {
  amountDue: '15.00',
  storeCredit: { available: '12.00', used: '0.00', most: '12.00' },
  giftCard: null,
  toPay: '15.00',
  cardNeeded: true,
  savedCard: { brand: 'visa', last4: '1234' },
}

export const CHANGE_PAY_QUOTES = {
  addOns: ADD_ONS,
  /** The £12 of store credit used: £3 left for a card. */
  storeCredit: { ...ADD_ONS, storeCredit: { available: '12.00', used: '12.00', most: '12.00' }, toPay: '3.00' },
  /** £11 of it, the stepper pressed once: £4 left. */
  lessStoreCredit: { ...ADD_ONS, storeCredit: { available: '12.00', used: '11.00', most: '12.00' }, toPay: '4.00' },
  /** A gift card with £5.50 on it, used up. */
  giftCard: { ...ADD_ONS, giftCard: { code: 'PADDOCKPKDS', last4: 'PKDS', used: '5.50', left: '0.00', problem: null }, toPay: '9.50' },
  /** A code that is no gift card: nothing is taken off, and the Worker's words say why. */
  giftCardUnknown: { ...ADD_ONS, giftCard: { code: 'NOTACARD', last4: null, used: null, left: null, problem: { reason: 'not_recognised', message: 'We don’t recognise this code.' } } },
  /** The £12 of store credit, then £3 of the gift card's £5.50 (the order the Worker takes them in): no card is asked for. */
  bothCover: {
    ...ADD_ONS,
    storeCredit: { available: '12.00', used: '12.00', most: '12.00' },
    giftCard: { code: 'PADDOCKPKDS', last4: 'PKDS', used: '3.00', left: '2.50', problem: null },
    toPay: '0.00',
    cardNeeded: false,
  },
  /** A customer with £40 of store credit, not used... */
  plentyOffered: { ...ADD_ONS, storeCredit: { available: '40.00', used: '0.00', most: '15.00' } },
  /** ...and used: it covers all of it, so no card is asked for. */
  nothingLeft: { ...ADD_ONS, storeCredit: { available: '40.00', used: '15.00', most: '15.00' }, toPay: '0.00', cardNeeded: false },
  /** No store credit and no saved card. */
  noSavedCard: { ...ADD_ONS, storeCredit: null, savedCard: null },
} satisfies Record<string, BookingChangePayQuote>

/** The payment a press answers with, for the browser to confirm: £15 on a card typed in (or a wallet's). */
export const CHANGE_PAYMENT: BookingChangePayment = { pendingId: '00000000-0000-4000-8000-0000000000c1', paymentIntentId: 'pi_story_change', clientSecret: 'pi_story_change_secret_story', amount: '15.00', savedCard: false }

/** How it ended, in the Worker's words (server/rules/customer/booking-payment-words.ts). */
export const CHANGE_PAID: FinishBookingPaymentOutput = { pendingId: CHANGE_PAYMENT.pendingId, status: 'paid' }
export const CHANGE_CONFIRMING: FinishBookingPaymentOutput = {
  pendingId: CHANGE_PAYMENT.pendingId,
  status: 'pending',
  message: 'Your payment is still being confirmed. We’ll update your booking as soon as it’s done. You won’t be charged twice.',
}
export const CHANGE_NOT_PAID: FinishBookingPaymentOutput = {
  pendingId: CHANGE_PAYMENT.pendingId,
  status: 'not_paid',
  message: 'Your bank didn’t confirm the payment, so nothing has been charged and your booking hasn’t changed. Please try again or use another card.',
}
