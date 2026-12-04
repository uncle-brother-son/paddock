import type { z } from 'zod'

import {
  customerBookingDetailSchema,
  customerBookingsOutputSchema,
  customerEventBookingDetailSchema,
  customerEventBookingsOutputSchema,
  type CustomerBookingDetail,
  type CustomerBookingsOutput,
  type CustomerEventBookingDetail,
  type CustomerEventBookingsOutput,
} from '@/contracts/customer-account'

// W92a: what the account's Bookings and Events pages ask the Worker (contracts/customer-account.ts), from the browser,
// with the signed-in login's token (Bearer), never cached. The customer is always the token's: nothing here names
// them. An answer is read through its own contract, so a page only ever draws a shape it knows.

export const ACCOUNT_READ_ADDRESS = {
  bookings: '/api/v1/customer/bookings',
  booking: (bookingId: string): string => `/api/v1/customer/bookings/${encodeURIComponent(bookingId)}`,
  eventBookings: '/api/v1/customer/event-bookings',
  eventBooking: (eventBookingId: string): string => `/api/v1/customer/event-bookings/${encodeURIComponent(eventBookingId)}`,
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

/** The four reads, as the pages take them (a story gives its own). */
export type AccountAsks = {
  bookings: (login: string) => Promise<AccountRead<CustomerBookingsOutput>>
  booking: (login: string, bookingId: string) => Promise<AccountRead<CustomerBookingDetail>>
  eventBookings: (login: string) => Promise<AccountRead<CustomerEventBookingsOutput>>
  eventBooking: (login: string, eventBookingId: string) => Promise<AccountRead<CustomerEventBookingDetail>>
}

export const ACCOUNT_ASKS: AccountAsks = {
  bookings: (login) => ask(ACCOUNT_READ_ADDRESS.bookings, login, customerBookingsOutputSchema),
  booking: (login, bookingId) => ask(ACCOUNT_READ_ADDRESS.booking(bookingId), login, customerBookingDetailSchema),
  eventBookings: (login) => ask(ACCOUNT_READ_ADDRESS.eventBookings, login, customerEventBookingsOutputSchema),
  eventBooking: (login, eventBookingId) => ask(ACCOUNT_READ_ADDRESS.eventBooking(eventBookingId), login, customerEventBookingDetailSchema),
}
