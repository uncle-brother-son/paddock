import type { z } from 'zod'

import {
  accountCloseCodeOutputSchema,
  accountCloseOutputSchema,
  accountCloseQuoteSchema,
  accountExportSchema,
  accountExportStateSchema,
  type AccountCloseCodeOutput,
  type AccountCloseInput,
  type AccountCloseOutput,
  type AccountCloseQuote,
  type AccountExport,
  type AccountExportState,
} from '@/contracts/account-close'
import {
  bookingAddOnsQuoteSchema,
  bookingChangeOutputSchema,
  bookingGuestQuoteSchema,
  bookingMoveQuoteSchema,
  bookingSettleQuoteSchema,
  type BookingAddOnsInput,
  type BookingAddOnsQuote,
  type BookingAddOnsQuoteInput,
  type BookingChangeOutput,
  type BookingGuestInput,
  type BookingGuestQuote,
  type BookingGuestQuoteInput,
  type BookingMoveInput,
  type BookingMoveQuote,
  type BookingMoveQuoteInput,
  type BookingSettleInput,
  type BookingSettleQuote,
  type BookingSettleQuoteInput,
} from '@/contracts/booking-changes'
import { finishBookingPaymentOutputSchema, type FinishBookingPaymentOutput } from '@/contracts/booking-payments'
import { customerDetailsOutputSchema, type CustomerDetailsOutput } from '@/contracts/checkout'
import {
  customerCardSaveOutputSchema,
  customerCardSetupOutputSchema,
  customerEmailCheckOutputSchema,
  customerEmailSyncOutputSchema,
  customerMembershipCancelOutputSchema,
  customerMembershipCancelQuoteSchema,
  customerMembershipKeepOutputSchema,
  customerPaymentRetryOutputSchema,
  customerPaymentRetryQuoteSchema,
  customerPreferencesSchema,
  customerResendOutputSchema,
  type CustomerAddressSaveInput,
  type CustomerCardSaveOutput,
  type CustomerCardSetupOutput,
  type CustomerDetailsSaveInput,
  type CustomerEmailCheckOutput,
  type CustomerEmailSyncOutput,
  type CustomerMembershipCancelFigures,
  type CustomerMembershipCancelOutput,
  type CustomerMembershipCancelQuote,
  type CustomerMembershipKeepOutput,
  type CustomerPaymentRetryFigures,
  type CustomerPaymentRetryOutput,
  type CustomerPaymentRetryQuote,
  type CustomerPreferences,
  type CustomerPreferencesSaveInput,
  type CustomerResendOutput,
} from '@/contracts/customer-account'
import {
  customerBookingCancelOutputSchema,
  customerBookingCancelQuoteSchema,
  customerEventCancelOutputSchema,
  customerEventCancelQuoteSchema,
  type CustomerBookingCancelOutput,
  type CustomerBookingCancelQuote,
  type CustomerEventCancelOutput,
  type CustomerEventCancelQuote,
} from '@/contracts/customer-cancels'
import {
  planChangeOutputSchema,
  planChangeQuoteSchema,
  planChangeUndoOutputSchema,
  type PlanBilling,
  type PlanChangeInput,
  type PlanChangeOutput,
  type PlanChangeQuote,
  type PlanChangeUndoOutput,
} from '@/contracts/plan-change'
import { newPressKey } from '@/lib/press-key'

import type { AccountRead } from './api'

// W92e: the account's own changes, from the browser with the signed-in login's token (Bearer): Save details, Save
// address (and Remove), Save preferences, Resend waiver email (a session guest's, an event guest's) and Resend gift card
// (contracts/customer-account.ts, "Personal info, preferences and resends"). The customer is always the token's.
//
// Each press carries a key of its own (Idempotency-Key, made here: `PressKeys`). Sent again after no answer, the same
// press keeps its key, so the Worker answers what it did (never a second email, never a second change); after an
// answer, or with other values, a new key: a new press.
//
// W92f: cancelling online (W33's four routes, contracts/customer-cancels.ts). A cancel's quote is a read sent as a POST
// with no key (what the cancel would give now, or why it can't be made); the cancel itself is a press with its key and
// the amount the customer was shown (`confirmed.storeCredit`, Q18), always the whole booking (an event's too, WQ196).
//
// W92g: Cancel membership and Keep my membership (contracts/customer-account.ts, "Cancel membership and Keep my
// membership"). The cancel's quote is a GET, as the account's reads ask (no key), read as a press's answer is, so a
// refusal comes with its words (switched off, not found); the cancel sends back the day and the payments the quote gave
// (`confirmed`, R7); Keep sends nothing but its key.
//
// W92h: Update card and Add card (contracts/customer-account.ts, "Update card and Add card"): two presses, each with its
// key. The first asks for a card-save and gets its client secret, which Stripe's own fields (or a wallet's sheet) confirm
// the card with; the second sends the card-save's id, and the Worker reads it from Stripe before it saves the card. No
// card detail is ever sent from here.
//
// W92i: pay a failed renewal now (contracts/customer-account.ts, "Pay a failed renewal now"). Its quote is a GET, as the
// membership cancel's (no key): what there is to pay and the saved card, or why it can't be paid here. The press sends
// back the amount and the card the customer was shown (`confirmed`, R7, Q18) with its key, and the Worker takes the
// payment only if both still stand. Nothing here names a customer or a Stripe id, and no amount is made on the page.
//
// W92j: Change email (contracts/customer-account.ts, "Change email"). The check is a read sent as a POST with no key
// (the address typed, asked before Supabase sends its code: whether it can be the account's). The sync is a press with
// its key and NOTHING in its body: once the code is confirmed the Worker reads the new address from the login the
// token belongs to, so the page can't name an address to be written, or a customer.
//
// W92k: how a change to a booking paid in the browser ended (contracts/booking-payments.ts): the one call a move,
// add-ons and a booking waiting for its payment share (their own quotes and presses are W92l to W92n's). Sent as a POST
// with no key and nothing in its body: the Worker reads the payment from Stripe itself, finishes or undoes the change to
// match, and answers the same when it is asked again.
//
// W92lmn: the changes themselves (contracts/booking-changes.ts): add-ons, a guest, a move, and paying for a Payment needed
// booking, a quote and a press each. A quote is a read sent as a POST with no key: what the change costs this customer and
// how it can be paid, or why it can't be made, in the Worker's words. A press goes with its key and the figures the quote
// gave, as they came (R7, Q18).
//
// W92o: Close my account and Download my data (contracts/account-close.ts). What closing would do, or what is in the way,
// is a GET (no key). The code is a press with its key and nothing in its body: it goes to the account's own address, never
// one the page names. The close sends the code typed and what the page showed, as it came (Q18). Once an account has
// closed, its login is no customer's: a close sent again after no answer is refused as that (`notLinked`), not answered
// again. Whether a copy of their data is on its way is a GET; asking for one is a press with nothing in its body.
//
// W96: Change plan (contracts/plan-change.ts). Its quote is a GET (no key): the plans, and with one named what it would do.
// The press sends the plan and the figures shown, as they came (`confirmed`, R7), with its key; Keep current plan names the
// change it undoes.

/** The plan quote's address with the plan asked about; as it is with none. */
const planAsked = (address: string, target: { planId: string; billing: PlanBilling } | null): string =>
  target ? `${address}?${new URLSearchParams({ planId: target.planId, billing: target.billing }).toString()}` : address

export const ACCOUNT_WRITE_ADDRESS = {
  details: '/api/v1/customer/details',
  address: '/api/v1/customer/address',
  preferences: '/api/v1/customer/preferences',
  guestWaiver: (guestId: string): string => `/api/v1/customer/bookings/guests/${encodeURIComponent(guestId)}/waiver-email`,
  attendeeWaiver: (attendeeId: string): string => `/api/v1/customer/event-bookings/attendees/${encodeURIComponent(attendeeId)}/waiver-email`,
  giftCard: (orderId: string, giftCardId: string): string => `/api/v1/customer/orders/${encodeURIComponent(orderId)}/gift-cards/${encodeURIComponent(giftCardId)}/email`,
  bookingCancelQuote: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/cancel/quote`,
  bookingCancel: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/cancel`,
  eventCancelQuote: (eventBookingId: string): string => `/api/v1/customer/event-bookings/${encodeURIComponent(eventBookingId)}/cancel/quote`,
  eventCancel: (eventBookingId: string): string => `/api/v1/customer/event-bookings/${encodeURIComponent(eventBookingId)}/cancel`,
  membershipCancelQuote: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/cancel/quote`,
  membershipCancel: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/cancel`,
  membershipKeep: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/keep`,
  planChangeQuote: (membershipId: string, target: { planId: string; billing: PlanBilling } | null): string =>
    planAsked(`/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change/quote`, target),
  planChange: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change`,
  planChangeUndo: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/plan-change/undo`,
  cardSetup: '/api/v1/customer/card/setup',
  cardSave: '/api/v1/customer/card',
  paymentRetryQuote: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/retry-payment/quote`,
  paymentRetry: (membershipId: string): string => `/api/v1/customer/memberships/${encodeURIComponent(membershipId)}/retry-payment`,
  emailCheck: '/api/v1/customer/email/check',
  emailSync: '/api/v1/customer/email/sync',
  bookingPaymentFinish: (pendingId: string): string => `/api/v1/customer/booking-payments/${encodeURIComponent(pendingId)}/finish`,
  bookingAddOnsQuote: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/addons/quote`,
  bookingAddOns: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/addons`,
  bookingGuestQuote: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/guests/quote`,
  bookingGuest: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/guests`,
  bookingMoveQuote: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/move/quote`,
  bookingMove: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/move`,
  bookingSettleQuote: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/settle/quote`,
  bookingSettle: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}/settle`,
  close: '/api/v1/customer/close',
  closeCode: '/api/v1/customer/close/code',
  dataExport: '/api/v1/customer/export',
} as const

/**
 * What a press came to:
 * - `done`: the Worker's answer (what the page shows next);
 * - `refused`: a definite refusal, nothing written, in the Worker's words, with the field it names when it names one
 *   (`firstName`, `address.postcode`, `birthdayTreat`) and its reason (`switched_off`, `sent_recently`, ...);
 * - `signed_out`: a login the Worker won't take (W92o: `notLinked`, one that is good but no customer's: a close's own
 *   press sent again reads it as the account closed);
 * - `no_answer`: no answer the page can read, or the press still being worked on: the same press may be sent again,
 *   with its key;
 * - `stuck`: a press with this key started long ago and never finished (the route layer's `key_stuck`): its key is
 *   let go, and the page says it couldn't (the route layer's words for it are the checkout's, about paying).
 */
export type AccountWrite<Answer> =
  | { kind: 'done'; answer: Answer }
  | {
      kind: 'refused'
      message: string
      reason: string | null
      field: string | null
      /**
       * W92fg-fixes (the W92g report's noticed 10): the refusal's `details.quote` as it came, when it gives one (the
       * figures as they now stand, on a refusal because they changed); the press's own reader checks it by its contract.
       */
      quote?: unknown
    }
  | { kind: 'signed_out'; notLinked?: true }
  | { kind: 'no_answer' }
  | { kind: 'stuck' }

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

/**
 * A refusal as the page shows it: `details.message` (the account's refusals and the route layer's both give it), else
 * the error's own message. A fault (500 and up, with no reason) is no answer, as is a press still running.
 */
export function readAccountWrite<Answer>(status: number, body: unknown, schema: z.ZodType<Answer>): AccountWrite<Answer> {
  if (isFields(body) && body.ok === true) {
    const answer = schema.safeParse(body.data)
    return answer.success ? { kind: 'done', answer: answer.data } : { kind: 'no_answer' }
  }
  const error = isFields(body) && isFields(body.error) ? body.error : null
  if (status === 403 && error?.code === 'CUSTOMER_NOT_LINKED') return { kind: 'signed_out', notLinked: true }
  if (status === 401 || status === 403) return { kind: 'signed_out' }
  const details = error && isFields(error.details) ? error.details : null
  const reason = details && isText(details.reason) ? details.reason : null
  if (reason === 'key_stuck') return { kind: 'stuck' }
  if (!error || (status >= 500 && reason === null) || reason === 'still_working') return { kind: 'no_answer' }
  const message = details && isText(details.message) ? details.message : isText(error.message) ? error.message : null
  if (message === null) return { kind: 'no_answer' }
  const quote = details?.quote
  return { kind: 'refused', message, reason, field: isText(error.field) ? error.field : null, ...(quote !== undefined && quote !== null ? { quote } : {}) }
}

/**
 * One press, sent: the login's token and the press's key with it. W92f: a read sent as a POST (a cancel's quote) has
 * no key (`null`): the Worker's route takes none.
 */
async function press<Answer>(address: string, body: unknown, login: string, key: string | null, schema: z.ZodType<Answer>): Promise<AccountWrite<Answer>> {
  try {
    const response = await fetch(address, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${login}`, ...(key === null ? {} : { 'idempotency-key': key }) },
      body: JSON.stringify(body),
    })
    let answer: unknown = null
    try {
      answer = await response.json()
    } catch {
      answer = null
    }
    return readAccountWrite(response.status, answer, schema)
  } catch {
    return { kind: 'no_answer' }
  }
}

/**
 * W92g: a read a press needs (a membership cancel's quote), asked as the account's reads are (lib/account/api.ts: the
 * login's token, never cached) and read as a press's answer is: what it would do, or why not in the Worker's words.
 */
async function askFor<Answer>(address: string, login: string, schema: z.ZodType<Answer>): Promise<AccountWrite<Answer>> {
  try {
    const response = await fetch(address, { cache: 'no-store', headers: { authorization: `Bearer ${login}` } })
    let answer: unknown = null
    try {
      answer = await response.json()
    } catch {
      answer = null
    }
    return readAccountWrite(response.status, answer, schema)
  } catch {
    return { kind: 'no_answer' }
  }
}

/** The presses, as the pages take them (a story gives its own). */
export type AccountWrites = {
  details: (login: string, key: string, input: CustomerDetailsSaveInput) => Promise<AccountWrite<CustomerDetailsOutput>>
  address: (login: string, key: string, input: CustomerAddressSaveInput) => Promise<AccountWrite<CustomerDetailsOutput>>
  preferences: (login: string, key: string, input: CustomerPreferencesSaveInput) => Promise<AccountWrite<CustomerPreferences>>
  guestWaiver: (login: string, key: string, guestId: string) => Promise<AccountWrite<CustomerResendOutput>>
  attendeeWaiver: (login: string, key: string, attendeeId: string) => Promise<AccountWrite<CustomerResendOutput>>
  giftCard: (login: string, key: string, orderId: string, giftCardId: string) => Promise<AccountWrite<CustomerResendOutput>>
  /** W92f: what cancelling the booking would give now, or why it can't be cancelled (`blocked`). A read: no key. */
  bookingCancelQuote: (login: string, bookingId: string) => Promise<AccountWrite<CustomerBookingCancelQuote>>
  /** W92f: the cancel, with the store credit the quote gave (sent back as it came). */
  bookingCancel: (login: string, key: string, bookingId: string, storeCredit: number) => Promise<AccountWrite<CustomerBookingCancelOutput>>
  /** W92f: the same for an event booking, every place it has left (WQ196: whole booking only). */
  eventCancelQuote: (login: string, eventBookingId: string) => Promise<AccountWrite<CustomerEventCancelQuote>>
  eventCancel: (login: string, key: string, eventBookingId: string, storeCredit: number) => Promise<AccountWrite<CustomerEventCancelOutput>>
  /** W92g: when cancelling the membership would end it and the payments still to make, or why not (`blocked`). A read: no key. */
  membershipCancelQuote: (login: string, membershipId: string) => Promise<AccountWrite<CustomerMembershipCancelQuote>>
  /** W92g: the cancel, with the day and the payments the quote gave (sent back as they came, R7). */
  membershipCancel: (login: string, key: string, membershipId: string, confirmed: CustomerMembershipCancelFigures) => Promise<AccountWrite<CustomerMembershipCancelOutput>>
  /** W92g: Keep my membership (a cancel still to come undone). */
  membershipKeep: (login: string, key: string, membershipId: string) => Promise<AccountWrite<CustomerMembershipKeepOutput>>
  /** W96: the plans the membership could change to, and what `target` would do now. A read: no key. */
  planChangeQuote: (login: string, membershipId: string, target: { planId: string; billing: PlanBilling } | null) => Promise<AccountWrite<PlanChangeQuote>>
  /** W96: the change, with the figures the quote gave (sent back as they came, R7). */
  planChange: (login: string, key: string, membershipId: string, input: PlanChangeInput) => Promise<AccountWrite<PlanChangeOutput>>
  /** W96: Keep current plan (a change still to come undone). */
  planChangeUndo: (login: string, key: string, membershipId: string, changeId: string) => Promise<AccountWrite<PlanChangeUndoOutput>>
  /** W92h: a card-save for the popup's card fields or wallet button: its client secret, for Stripe's own form. */
  cardSetup: (login: string, key: string) => Promise<AccountWrite<CustomerCardSetupOutput>>
  /** W92h: the card that card-save left, saved as the customer's card (its id as Stripe's form answered it). */
  cardSave: (login: string, key: string, setupIntentId: string) => Promise<AccountWrite<CustomerCardSaveOutput>>
  /** W92i: what paying the membership's failed renewal would take now and from which card, or why it can't be paid here (`blocked`). A read: no key. */
  paymentRetryQuote: (login: string, membershipId: string) => Promise<AccountWrite<CustomerPaymentRetryQuote>>
  /** W92i: the payment, on the saved card, with the amount and the card the customer was shown (sent back as they came, R7). */
  paymentRetry: (login: string, key: string, membershipId: string, confirmed: CustomerPaymentRetryFigures) => Promise<AccountWrite<CustomerPaymentRetryOutput>>
  /** W92j: whether the address typed can be the account's (one, not theirs already, no other customer's), as the record would hold it. A read: no key. */
  emailCheck: (login: string, email: string) => Promise<AccountWrite<CustomerEmailCheckOutput>>
  /** W92j: the record takes the address the sign-in now has (the Worker reads it from the login: nothing is sent but the key). */
  emailSync: (login: string, key: string) => Promise<AccountWrite<CustomerEmailSyncOutput>>
  /** W92k: how the payment for a change to a booking ended, read from Stripe by the Worker. Safe to ask twice: no key. */
  bookingPaymentFinish: (login: string, pendingId: string) => Promise<AccountWrite<FinishBookingPaymentOutput>>
  /** W92l: what these add-ons would cost the customer now and how that can be paid, or why they can't be added. A read: no key. */
  bookingAddOnsQuote: (login: string, bookingId: string, input: BookingAddOnsQuoteInput) => Promise<AccountWrite<BookingAddOnsQuote>>
  /** W92l: the add-ons, with the credits and the figures the quote gave (sent back as they came, R7). */
  bookingAddOns: (login: string, key: string, bookingId: string, input: BookingAddOnsInput) => Promise<AccountWrite<BookingChangeOutput>>
  /** W92lmn (WQ195): what one more person would cost now and how that can be paid, or why they can't be added. A read: no key. */
  bookingGuestQuote: (login: string, bookingId: string, input: BookingGuestQuoteInput) => Promise<AccountWrite<BookingGuestQuote>>
  /** W92lmn (WQ195): the guest, with the figures the quote gave (sent back as they came, R7). */
  bookingGuest: (login: string, key: string, bookingId: string, input: BookingGuestInput) => Promise<AccountWrite<BookingChangeOutput>>
  /** W92m: what moving the booking to a session would cost now, or give back, and how that can be paid, or why it can't go there. A read: no key. */
  bookingMoveQuote: (login: string, bookingId: string, input: BookingMoveQuoteInput) => Promise<AccountWrite<BookingMoveQuote>>
  /** W92m: the move, with the figures, the store credit and the session credit's outcome the quote gave (sent back as they came, R7). */
  bookingMove: (login: string, key: string, bookingId: string, input: BookingMoveInput) => Promise<AccountWrite<BookingChangeOutput>>
  /** W92n: what a Payment needed booking comes to and how that can be paid, or why it can't be paid for here. A read: no key. */
  bookingSettleQuote: (login: string, bookingId: string, input: BookingSettleQuoteInput) => Promise<AccountWrite<BookingSettleQuote>>
  /** W92n: the booking paid for, with the figures the quote gave (sent back as they came, R7). */
  bookingSettle: (login: string, key: string, bookingId: string, input: BookingSettleInput) => Promise<AccountWrite<BookingChangeOutput>>
  /** W92o: what is in the way of closing the account, or what closing it would do. A read: no key. */
  closeQuote: (login: string) => Promise<AccountWrite<AccountCloseQuote>>
  /** W92o: a 6-digit code to the account's email address (nothing is sent but the key). */
  closeCode: (login: string, key: string) => Promise<AccountWrite<AccountCloseCodeOutput>>
  /** W92o: the account closed, with the code and what the page showed (sent back as it came, Q18). */
  close: (login: string, key: string, input: AccountCloseInput) => Promise<AccountWrite<AccountCloseOutput>>
  /** W92o: where the last copy of their data asked for has got to, and when another can be. A read: no key. */
  exportState: (login: string) => Promise<AccountWrite<AccountExport>>
  /** W92o: a copy of their data, emailed to the account's address (nothing is sent but the key). */
  exportData: (login: string, key: string) => Promise<AccountWrite<AccountExportState>>
}

export const ACCOUNT_WRITES: AccountWrites = {
  details: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.details, input, login, key, customerDetailsOutputSchema),
  address: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.address, input, login, key, customerDetailsOutputSchema),
  preferences: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.preferences, input, login, key, customerPreferencesSchema),
  guestWaiver: (login, key, guestId) => press(ACCOUNT_WRITE_ADDRESS.guestWaiver(guestId), {}, login, key, customerResendOutputSchema),
  attendeeWaiver: (login, key, attendeeId) => press(ACCOUNT_WRITE_ADDRESS.attendeeWaiver(attendeeId), {}, login, key, customerResendOutputSchema),
  giftCard: (login, key, orderId, giftCardId) => press(ACCOUNT_WRITE_ADDRESS.giftCard(orderId, giftCardId), {}, login, key, customerResendOutputSchema),
  bookingCancelQuote: (login, bookingId) => press(ACCOUNT_WRITE_ADDRESS.bookingCancelQuote(bookingId), {}, login, null, customerBookingCancelQuoteSchema),
  bookingCancel: (login, key, bookingId, storeCredit) => press(ACCOUNT_WRITE_ADDRESS.bookingCancel(bookingId), { confirmed: { storeCredit } }, login, key, customerBookingCancelOutputSchema),
  eventCancelQuote: (login, eventBookingId) => press(ACCOUNT_WRITE_ADDRESS.eventCancelQuote(eventBookingId), {}, login, null, customerEventCancelQuoteSchema),
  eventCancel: (login, key, eventBookingId, storeCredit) => press(ACCOUNT_WRITE_ADDRESS.eventCancel(eventBookingId), { confirmed: { storeCredit } }, login, key, customerEventCancelOutputSchema),
  membershipCancelQuote: (login, membershipId) => askFor(ACCOUNT_WRITE_ADDRESS.membershipCancelQuote(membershipId), login, customerMembershipCancelQuoteSchema),
  membershipCancel: (login, key, membershipId, confirmed) => press(ACCOUNT_WRITE_ADDRESS.membershipCancel(membershipId), { confirmed }, login, key, customerMembershipCancelOutputSchema),
  membershipKeep: (login, key, membershipId) => press(ACCOUNT_WRITE_ADDRESS.membershipKeep(membershipId), {}, login, key, customerMembershipKeepOutputSchema),
  planChangeQuote: (login, membershipId, target) => askFor(ACCOUNT_WRITE_ADDRESS.planChangeQuote(membershipId, target), login, planChangeQuoteSchema),
  planChange: (login, key, membershipId, input) => press(ACCOUNT_WRITE_ADDRESS.planChange(membershipId), input, login, key, planChangeOutputSchema),
  planChangeUndo: (login, key, membershipId, changeId) => press(ACCOUNT_WRITE_ADDRESS.planChangeUndo(membershipId), { changeId }, login, key, planChangeUndoOutputSchema),
  cardSetup: (login, key) => press(ACCOUNT_WRITE_ADDRESS.cardSetup, {}, login, key, customerCardSetupOutputSchema),
  cardSave: (login, key, setupIntentId) => press(ACCOUNT_WRITE_ADDRESS.cardSave, { setupIntentId }, login, key, customerCardSaveOutputSchema),
  paymentRetryQuote: (login, membershipId) => askFor(ACCOUNT_WRITE_ADDRESS.paymentRetryQuote(membershipId), login, customerPaymentRetryQuoteSchema),
  paymentRetry: (login, key, membershipId, confirmed) => press(ACCOUNT_WRITE_ADDRESS.paymentRetry(membershipId), { confirmed }, login, key, customerPaymentRetryOutputSchema),
  emailCheck: (login, email) => press(ACCOUNT_WRITE_ADDRESS.emailCheck, { email }, login, null, customerEmailCheckOutputSchema),
  emailSync: (login, key) => press(ACCOUNT_WRITE_ADDRESS.emailSync, {}, login, key, customerEmailSyncOutputSchema),
  bookingPaymentFinish: (login, pendingId) => press(ACCOUNT_WRITE_ADDRESS.bookingPaymentFinish(pendingId), {}, login, null, finishBookingPaymentOutputSchema),
  bookingAddOnsQuote: (login, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingAddOnsQuote(bookingId), input, login, null, bookingAddOnsQuoteSchema),
  bookingAddOns: (login, key, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingAddOns(bookingId), input, login, key, bookingChangeOutputSchema),
  bookingGuestQuote: (login, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingGuestQuote(bookingId), input, login, null, bookingGuestQuoteSchema),
  bookingGuest: (login, key, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingGuest(bookingId), input, login, key, bookingChangeOutputSchema),
  bookingMoveQuote: (login, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingMoveQuote(bookingId), input, login, null, bookingMoveQuoteSchema),
  bookingMove: (login, key, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingMove(bookingId), input, login, key, bookingChangeOutputSchema),
  bookingSettleQuote: (login, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingSettleQuote(bookingId), input, login, null, bookingSettleQuoteSchema),
  bookingSettle: (login, key, bookingId, input) => press(ACCOUNT_WRITE_ADDRESS.bookingSettle(bookingId), input, login, key, bookingChangeOutputSchema),
  closeQuote: (login) => askFor(ACCOUNT_WRITE_ADDRESS.close, login, accountCloseQuoteSchema),
  closeCode: (login, key) => press(ACCOUNT_WRITE_ADDRESS.closeCode, {}, login, key, accountCloseCodeOutputSchema),
  close: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.close, input, login, key, accountCloseOutputSchema),
  exportState: (login) => askFor(ACCOUNT_WRITE_ADDRESS.dataExport, login, accountExportSchema),
  exportData: (login, key) => press(ACCOUNT_WRITE_ADDRESS.dataExport, {}, login, key, accountExportStateSchema),
}

/**
 * The presses' keys (CLAUDE.md: one per press, kept after no answer, a new one after an answer), one for each thing a
 * page can send (`press`: "details", "address", "waiver:<guest>"), so a press left with no answer keeps its key while
 * another is made. `keyFor` gives the key for what is about to be sent: the kept one when the same thing is sent again
 * (the press after no answer: the Worker answers what it did, never a second change or email), else a new one (the
 * customer changed the form: a new press, which the Worker would refuse under the old key). `answered` lets the key go
 * once the Worker has answered, done or refused, or has given up on it (`stuck`).
 */
export class PressKeys {
  private readonly kept = new Map<string, { key: string; sent: string }>()

  constructor(private readonly newKey: () => string = newPressKey) {}

  keyFor(press: string, sent: string): string {
    const kept = this.kept.get(press)
    if (kept && kept.sent === sent) return kept.key
    const key = this.newKey()
    this.kept.set(press, { key, sent })
    return key
  }

  answered(press: string): void {
    this.kept.delete(press)
  }
}

/** A call's answer read for its page (`view`); anything else as it came. */
export const readAs = <Answer, View>(result: AccountWrite<Answer>, view: (answer: Answer) => View): AccountWrite<View> =>
  result.kind === 'done' ? { kind: 'done', answer: view(result.answer) } : result

/**
 * W92o: a read that can be refused in the Worker's words (`closeQuote`, `exportState`: asked as a press is), as the pages
 * take their reads (components/account/useAccountRead.ts): a refusal is its words, where an id that isn't there is.
 */
export function asRead<Answer>(result: AccountWrite<Answer>): AccountRead<Answer> {
  if (result.kind === 'done') return { kind: 'answer', answer: result.answer }
  if (result.kind === 'refused') return { kind: 'not_found', message: result.message }
  return result.kind === 'signed_out' ? { kind: 'signed_out' } : { kind: 'fault' }
}

/** Whether a press's key is let go after this (an answer, or a key the Worker gave up on), or kept for the same press again. */
export const letsKeyGo = (result: AccountWrite<unknown>): boolean => result.kind === 'done' || result.kind === 'refused' || result.kind === 'stuck'
