import { TURNSTILE_HEADER } from '@/lib/checkout/api'

// The footer's newsletter sign-up as the page sends it (W73, W106), to the Worker and never to Klaviyo itself: the Worker
// puts the address on the club's list, and Klaviyo emails it to confirm (server/rules/klaviyo/newsletter.ts).

/** The Worker's route (app/api/v1/shop/newsletter/route.ts). */
const NEWSLETTER_ADDRESS = '/api/v1/shop/newsletter'

/** `again`: it may have been kept, so the same address is sent again under the same press key. */
export type NewsletterResult = { ok: true } | { ok: false; message: string; again?: true }
export type SubscribeToNewsletter = (email: string, press: { key: string; turnstile: string }) => Promise<NewsletterResult>

/** Shown under the field while the Worker has no Klaviyo key, or migration 054 isn't in. */
export const NEWSLETTER_NOT_SET_UP = "Sign-up isn't open yet. Please try again soon."

/** Shown under the field for something that isn't an email address. */
export const NEWSLETTER_INVALID_EMAIL = 'Enter a valid email address.'

/** Shown under the field when no answer came, or one the page can't read. */
export const NEWSLETTER_NO_ANSWER = "Sorry, that didn't go through. Please try again."

/** Shown under the field when Cloudflare's check didn't pass: the Worker's own words for it (website-words.ts). */
export const NEWSLETTER_NOT_CHECKED = "We couldn't check this was you. Please try again."

/** Shown under the field once one address has been signed up as often as it can be in a day. */
export const NEWSLETTER_TOO_MANY = 'Too many tries with this email address today. Please try again tomorrow.'

/** Shown under the field once a sign-up has gone through (Wayne, 16 Dec): Klaviyo emails them to confirm. */
export const NEWSLETTER_CHECK_EMAIL = 'Check your email to confirm.'

/** One thing before the @, and a dot somewhere after it: enough to catch a slip. The real check is the confirming email. */
export const looksLikeEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())

/** It may have been kept. */
const NO_ANSWER: NewsletterResult = { ok: false, message: NEWSLETTER_NO_ANSWER, again: true }

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Signs an email address up to the newsletter. */
export const subscribeToNewsletter: SubscribeToNewsletter = async (email, press) => {
  try {
    const response = await fetch(NEWSLETTER_ADDRESS, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'idempotency-key': press.key, [TURNSTILE_HEADER]: press.turnstile },
      body: JSON.stringify({ email: email.trim() }),
    })
    const body: unknown = await response.json().catch(() => null)
    if (!isFields(body)) return NO_ANSWER
    if (body.ok === true) return isFields(body.data) && body.data.signedUp === true ? { ok: true } : NO_ANSWER
    const error = isFields(body.error) ? body.error : {}
    const reason = isFields(error.details) ? error.details.reason : null
    if (reason === 'switched_off') return { ok: false, message: NEWSLETTER_NOT_SET_UP }
    if (error.code === 'VALIDATION') return { ok: false, message: NEWSLETTER_INVALID_EMAIL }
    if ((reason === 'too_many_tries' || reason === 'security_check') && typeof error.message === 'string') return { ok: false, message: error.message }
    // Anything else it refused outright (a press it has given up on): not kept, so the next press is a new one.
    return !body.error || response.status >= 500 || reason === 'still_working' ? NO_ANSWER : { ok: false, message: NEWSLETTER_NO_ANSWER }
  } catch {
    return NO_ANSWER
  }
}
