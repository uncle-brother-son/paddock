import type { z } from 'zod'

import { customerDetailsOutputSchema, type CustomerDetailsOutput } from '@/contracts/checkout'
import {
  customerPreferencesSchema,
  customerResendOutputSchema,
  type CustomerAddressSaveInput,
  type CustomerDetailsSaveInput,
  type CustomerPreferences,
  type CustomerPreferencesSaveInput,
  type CustomerResendOutput,
} from '@/contracts/customer-account'
import { newPressKey } from '@/lib/press-key'

// W92e: the account's own changes, from the browser with the signed-in login's token (Bearer): Save details, Save
// address (and Remove), Save preferences, Resend waiver email (a session guest's, an event guest's) and Resend gift card
// (contracts/customer-account.ts, "Personal info, preferences and resends"). The customer is always the token's.
//
// Each press carries a key of its own (Idempotency-Key, made here: `PressKeys`). Sent again after no answer, the same
// press keeps its key, so the Worker answers what it did (never a second email, never a second change); after an
// answer, or with other values, a new key: a new press.

export const ACCOUNT_WRITE_ADDRESS = {
  details: '/api/v1/customer/details',
  address: '/api/v1/customer/address',
  preferences: '/api/v1/customer/preferences',
  guestWaiver: (guestId: string): string => `/api/v1/customer/bookings/guests/${encodeURIComponent(guestId)}/waiver-email`,
  attendeeWaiver: (attendeeId: string): string => `/api/v1/customer/event-bookings/attendees/${encodeURIComponent(attendeeId)}/waiver-email`,
  giftCard: (orderId: string, giftCardId: string): string => `/api/v1/customer/orders/${encodeURIComponent(orderId)}/gift-cards/${encodeURIComponent(giftCardId)}/email`,
} as const

/**
 * What a press came to:
 * - `done`: the Worker's answer (what the page shows next);
 * - `refused`: a definite refusal, nothing written, in the Worker's words, with the field it names when it names one
 *   (`firstName`, `address.postcode`, `birthdayTreat`) and its reason (`switched_off`, `sent_recently`, ...);
 * - `signed_out`: a login the Worker won't take;
 * - `no_answer`: no answer the page can read, or the press still being worked on: the same press may be sent again,
 *   with its key;
 * - `stuck`: a press with this key started long ago and never finished (the route layer's `key_stuck`): its key is
 *   let go, and the page says it couldn't (the route layer's words for it are the checkout's, about paying).
 */
export type AccountWrite<Answer> =
  | { kind: 'done'; answer: Answer }
  | { kind: 'refused'; message: string; reason: string | null; field: string | null }
  | { kind: 'signed_out' }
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
  if (status === 401 || status === 403) return { kind: 'signed_out' }
  const error = isFields(body) && isFields(body.error) ? body.error : null
  const details = error && isFields(error.details) ? error.details : null
  const reason = details && isText(details.reason) ? details.reason : null
  if (reason === 'key_stuck') return { kind: 'stuck' }
  if (!error || (status >= 500 && reason === null) || reason === 'still_working') return { kind: 'no_answer' }
  const message = details && isText(details.message) ? details.message : isText(error.message) ? error.message : null
  if (message === null) return { kind: 'no_answer' }
  return { kind: 'refused', message, reason, field: isText(error.field) ? error.field : null }
}

/** One press, sent: the login's token and the press's key with it. */
async function press<Answer>(address: string, body: unknown, login: string, key: string, schema: z.ZodType<Answer>): Promise<AccountWrite<Answer>> {
  try {
    const response = await fetch(address, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${login}`, 'idempotency-key': key },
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

/** The presses, as the pages take them (a story gives its own). */
export type AccountWrites = {
  details: (login: string, key: string, input: CustomerDetailsSaveInput) => Promise<AccountWrite<CustomerDetailsOutput>>
  address: (login: string, key: string, input: CustomerAddressSaveInput) => Promise<AccountWrite<CustomerDetailsOutput>>
  preferences: (login: string, key: string, input: CustomerPreferencesSaveInput) => Promise<AccountWrite<CustomerPreferences>>
  guestWaiver: (login: string, key: string, guestId: string) => Promise<AccountWrite<CustomerResendOutput>>
  attendeeWaiver: (login: string, key: string, attendeeId: string) => Promise<AccountWrite<CustomerResendOutput>>
  giftCard: (login: string, key: string, orderId: string, giftCardId: string) => Promise<AccountWrite<CustomerResendOutput>>
}

export const ACCOUNT_WRITES: AccountWrites = {
  details: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.details, input, login, key, customerDetailsOutputSchema),
  address: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.address, input, login, key, customerDetailsOutputSchema),
  preferences: (login, key, input) => press(ACCOUNT_WRITE_ADDRESS.preferences, input, login, key, customerPreferencesSchema),
  guestWaiver: (login, key, guestId) => press(ACCOUNT_WRITE_ADDRESS.guestWaiver(guestId), {}, login, key, customerResendOutputSchema),
  attendeeWaiver: (login, key, attendeeId) => press(ACCOUNT_WRITE_ADDRESS.attendeeWaiver(attendeeId), {}, login, key, customerResendOutputSchema),
  giftCard: (login, key, orderId, giftCardId) => press(ACCOUNT_WRITE_ADDRESS.giftCard(orderId, giftCardId), {}, login, key, customerResendOutputSchema),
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

/** Whether a press's key is let go after this (an answer, or a key the Worker gave up on), or kept for the same press again. */
export const letsKeyGo = (result: AccountWrite<unknown>): boolean => result.kind === 'done' || result.kind === 'refused' || result.kind === 'stuck'
