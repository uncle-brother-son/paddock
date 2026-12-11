import type { z } from 'zod'

import { customerDetailsOutputSchema, type CustomerDetailsOutput } from '@/contracts/checkout'
import {
  customerBookingDetailSchema,
  customerBookingsOutputSchema,
  customerDashboardOutputSchema,
  customerEventBookingDetailSchema,
  customerEventBookingsOutputSchema,
  customerMembershipsOutputSchema,
  customerOrdersOutputSchema,
  customerPassesOutputSchema,
  customerPreferencesSchema,
  customerStoreCreditOutputSchema,
  type CustomerBookingDetail,
  type CustomerBookingsOutput,
  type CustomerDashboardOutput,
  type CustomerEventBookingDetail,
  type CustomerEventBookingsOutput,
  type CustomerMembershipsOutput,
  type CustomerOrdersOutput,
  type CustomerPassesOutput,
  type CustomerPreferences,
  type CustomerStoreCreditOutput,
} from '@/contracts/customer-account'
import { membershipPaymentsOutputSchema, membershipReceiptOutputSchema, type MembershipPaymentsOutput, type MembershipReceiptOutput } from '@/contracts/membership-payments'
import { orderViewOutputSchema, type OrderViewOutput } from '@/contracts/order-view'
import { ORDER_VIEW_ADDRESS } from '@/lib/confirmation/api'

// W92a: what the account's Bookings and Events pages ask the Worker (contracts/customer-account.ts), from the browser,
// with the signed-in login's token (Bearer), never cached. The customer is always the token's: nothing here names
// them. An answer is read through its own contract, so a page only ever draws a shape it knows.
//
// W92b: the Orders, Passes and Store credit pages' too; an order's page asks the order read the confirmation uses
// (contracts/order-view.ts) with the login.
//
// W92c: and the Membership page's.
//
// W92d: and the Dashboard's.
//
// W92e: and Personal info's (the checkout's own details read, contracts/checkout.ts) and Preferences'.
//
// W94a (WQ255): and the membership payments' (contracts/membership-payments.ts): the Membership page's list, and a
// receipt's page.

export const ACCOUNT_READ_ADDRESS = {
  bookings: '/api/v1/customer/bookings',
  booking: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}`,
  eventBookings: '/api/v1/customer/event-bookings',
  eventBooking: (eventBookingId: string): string => `/api/v1/customer/event-bookings/${encodeURIComponent(eventBookingId)}`,
  orders: '/api/v1/customer/orders',
  order: ORDER_VIEW_ADDRESS.customer,
  passes: '/api/v1/customer/passes',
  storeCredit: '/api/v1/customer/store-credit',
  memberships: '/api/v1/customer/memberships',
  dashboard: '/api/v1/customer/dashboard',
  details: '/api/v1/customer/details',
  preferences: '/api/v1/customer/preferences',
  membershipPayments: '/api/v1/customer/membership-payments',
  membershipReceipt: (number: string): string => `/api/v1/customer/membership-payments/${encodeURIComponent(number)}`,
} as const

/**
 * What a read came to: the Worker's answer; not found, in its own words (another customer's booking, one that isn't
 * there, one an unpaid checkout holds: the same words for all three); a login the Worker won't take; or no answer the
 * page can read.
 */
export type AccountRead<Answer> = { kind: 'answer'; answer: Answer } | { kind: 'not_found'; message: string | null } | { kind: 'signed_out' } | { kind: 'fault' }

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

/** A refusal's words, when the Worker gave them (`{ ok: false, error: { message, details } }`). */
function wordsOf(body: unknown): string | null {
  const error = isFields(body) && isFields(body.error) ? body.error : null
  if (!error || !isText(error.message)) return null
  const details = isFields(error.details) ? error.details : null
  return details && isText(details.message) ? details.message : error.message
}

async function ask<Answer>(address: string, login: string, schema: z.ZodType<Answer>): Promise<AccountRead<Answer>> {
  try {
    const response = await fetch(address, { cache: 'no-store', headers: { authorization: `Bearer ${login}` } })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (isFields(body) && body.ok === true) {
      const answer = schema.safeParse(body.data)
      return answer.success ? { kind: 'answer', answer: answer.data } : { kind: 'fault' }
    }
    if (response.status === 401 || response.status === 403) return { kind: 'signed_out' }
    if (response.status === 404) return { kind: 'not_found', message: wordsOf(body) }
    // An address that is no booking's (the route layer's own refusal of the id) is no booking either.
    if (response.status === 400 || response.status === 422) return { kind: 'not_found', message: null }
    return { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}

/** The reads, as the pages take them (a story gives its own). */
export type AccountAsks = {
  bookings: (login: string) => Promise<AccountRead<CustomerBookingsOutput>>
  booking: (login: string, bookingId: string) => Promise<AccountRead<CustomerBookingDetail>>
  eventBookings: (login: string) => Promise<AccountRead<CustomerEventBookingsOutput>>
  eventBooking: (login: string, eventBookingId: string) => Promise<AccountRead<CustomerEventBookingDetail>>
  /** W92b. */
  orders: (login: string) => Promise<AccountRead<CustomerOrdersOutput>>
  /** W92b: an order still being paid, or whose payment failed, is listed nowhere and its page says so (`status`). */
  order: (login: string, orderId: string) => Promise<AccountRead<OrderViewOutput>>
  passes: (login: string) => Promise<AccountRead<CustomerPassesOutput>>
  storeCredit: (login: string) => Promise<AccountRead<CustomerStoreCreditOutput>>
  /** W92c: every membership, the ended ones too. */
  memberships: (login: string) => Promise<AccountRead<CustomerMembershipsOutput>>
  /** W92d: the Dashboard, in one read. */
  dashboard: (login: string) => Promise<AccountRead<CustomerDashboardOutput>>
  /** W92e: Personal info (the names, email, mobile, date of birth, address and saved card with its expiry). */
  details: (login: string) => Promise<AccountRead<CustomerDetailsOutput>>
  /** W92e: Preferences' four (Birthday treat null without a date of birth, G16). */
  preferences: (login: string) => Promise<AccountRead<CustomerPreferences>>
  /** W94a (WQ255): every payment for their memberships, newest first. */
  membershipPayments: (login: string) => Promise<AccountRead<MembershipPaymentsOutput>>
  /** W94a: one payment Stripe took for a membership, by its receipt's number. */
  membershipReceipt: (login: string, number: string) => Promise<AccountRead<MembershipReceiptOutput>>
}

export const ACCOUNT_ASKS: AccountAsks = {
  bookings: (login) => ask(ACCOUNT_READ_ADDRESS.bookings, login, customerBookingsOutputSchema),
  booking: (login, bookingId) => ask(ACCOUNT_READ_ADDRESS.booking(bookingId), login, customerBookingDetailSchema),
  eventBookings: (login) => ask(ACCOUNT_READ_ADDRESS.eventBookings, login, customerEventBookingsOutputSchema),
  eventBooking: (login, eventBookingId) => ask(ACCOUNT_READ_ADDRESS.eventBooking(eventBookingId), login, customerEventBookingDetailSchema),
  orders: (login) => ask(ACCOUNT_READ_ADDRESS.orders, login, customerOrdersOutputSchema),
  order: (login, orderId) => ask(ACCOUNT_READ_ADDRESS.order(orderId), login, orderViewOutputSchema),
  passes: (login) => ask(ACCOUNT_READ_ADDRESS.passes, login, customerPassesOutputSchema),
  storeCredit: (login) => ask(ACCOUNT_READ_ADDRESS.storeCredit, login, customerStoreCreditOutputSchema),
  memberships: (login) => ask(ACCOUNT_READ_ADDRESS.memberships, login, customerMembershipsOutputSchema),
  dashboard: (login) => ask(ACCOUNT_READ_ADDRESS.dashboard, login, customerDashboardOutputSchema),
  details: (login) => ask(ACCOUNT_READ_ADDRESS.details, login, customerDetailsOutputSchema),
  preferences: (login) => ask(ACCOUNT_READ_ADDRESS.preferences, login, customerPreferencesSchema),
  membershipPayments: (login) => ask(ACCOUNT_READ_ADDRESS.membershipPayments, login, membershipPaymentsOutputSchema),
  membershipReceipt: (login, number) => ask(ACCOUNT_READ_ADDRESS.membershipReceipt(number), login, membershipReceiptOutputSchema),
}
