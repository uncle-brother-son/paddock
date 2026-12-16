import { CONTACT_EMAIL, contactMessageOutputSchema, type ContactMessageInput } from '@/contracts/contact'
import { TURNSTILE_HEADER } from '@/lib/checkout/api'

import type { ContactSubject } from './subjects'

// Brief W102: the Contact page's form on the page (components/modules/content/ContactForm.tsx): its words, what each
// field says when it is wrong, what is sent, and what came back. The Worker checks everything again
// (contracts/contact.ts, server/rules/contact/messages.ts).

/** The Worker's route (app/api/v1/shop/contact/route.ts). */
export const CONTACT_ADDRESS = '/api/v1/shop/contact'

/** What is typed and chosen, as it stands in the form. */
export type ContactFields = {
  name: string
  email: string
  mobile: string
  /** Empty while none is chosen. */
  subject: ContactSubject | ''
  orderNumber: string
  message: string
}

export const NO_CONTACT_FIELDS: ContactFields = { name: '', email: '', mobile: '', subject: '', orderNumber: '', message: '' }

/** The brief's words. */
export const CONTACT_COPY = {
  /** The section's name for a screen reader: Figma draws no heading over the form. */
  region: 'Send us a message',
  name: 'Name',
  email: 'Email',
  mobile: 'Mobile number (optional)',
  subject: 'Subject',
  orderNumber: 'Order number (if about booking)',
  message: 'Message',
  send: 'Send',
  /** For a screen reader, while the button shows its ring. */
  sending: 'Sending your message',
  errors: {
    name: 'Please enter your name.',
    email: 'Please enter a valid email address.',
    subject: 'Please choose a subject.',
    message: 'Please write a message.',
  },
  thanks: (firstName: string) => `Thanks, ${firstName}.`,
} as const

/** The fields that have to be filled in, in the order the form has them. */
export const NEEDED_FIELDS = ['name', 'email', 'subject', 'message'] as const
export type NeededField = (typeof NEEDED_FIELDS)[number]
export type ContactErrors = Partial<Record<NeededField, string>>

/** What is wrong with the form now, by field; nothing when it can be sent. Mobile number and Order number can be empty. */
export function contactErrors(fields: ContactFields): ContactErrors {
  const wrong = {
    name: fields.name.trim() === '',
    email: !CONTACT_EMAIL.test(fields.email.trim()),
    subject: fields.subject === '',
    message: fields.message.trim() === '',
  }
  return Object.fromEntries(NEEDED_FIELDS.filter((field) => wrong[field]).map((field) => [field, CONTACT_COPY.errors[field]]))
}

/** The form as the Worker takes it, once nothing is wrong with it: an optional field left empty is left out. */
export function contactMessage(fields: ContactFields): ContactMessageInput {
  const mobile = fields.mobile.trim()
  const orderNumber = fields.orderNumber.trim()
  return {
    name: fields.name.trim(),
    email: fields.email.trim(),
    ...(mobile ? { mobile } : {}),
    // Never empty here: the form isn't sent without one (`contactErrors`).
    subject: fields.subject === '' ? 'other' : fields.subject,
    ...(orderNumber ? { orderNumber } : {}),
    message: fields.message.trim(),
  }
}

/** The name they are thanked by: the first word of what they typed. */
export const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? ''

/** The words over Send when it didn't go, in parts: `email` is drawn as a link. With no club email there is only "try again". */
export const failedWords = (email: string | null): { start: string; email: string; end: string } =>
  email
    ? { start: "Sorry, your message didn't send. Please try again, or email us at ", email, end: '.' }
    : { start: "Sorry, your message didn't send. Please try again.", email: '', end: '' }

/** The words in the form's place once it is sent, in parts: `phone` is drawn as a link. With no club phone, nothing about calling. */
export const sentWords = ({ email, phone }: { email: string; phone: string | null }): { reply: string; call: string; phone: string; end: string } => ({
  reply: `We've got your message and will reply to ${email} within two working days.`,
  ...(phone ? { call: " If it's about a booking in the next 24 hours, please call us on ", phone, end: '.' } : { call: '', phone: '', end: '' }),
})

/**
 * What a press came to:
 * - `sent`: the Worker saved it;
 * - `refused`: it didn't, and said so (the limit, Turnstile, a field): the next press is a new one;
 * - `no_answer`: no answer the page can read, or the press still being worked on. It may have been saved, so the same
 *   message is sent again under the same key, and is still one message.
 * The page says the same for the last two: the message didn't send.
 */
export type ContactSent = 'sent' | 'refused' | 'no_answer'
export type SendContactMessage = (message: ContactMessageInput, press: { key: string; turnstile: string }) => Promise<ContactSent>

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

export const sendContactMessage: SendContactMessage = async (message, press) => {
  try {
    const response = await fetch(CONTACT_ADDRESS, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'idempotency-key': press.key, [TURNSTILE_HEADER]: press.turnstile },
      body: JSON.stringify(message),
    })
    const body: unknown = await response.json().catch(() => null)
    if (isFields(body) && body.ok === true) return contactMessageOutputSchema.safeParse(body.data).success ? 'sent' : 'no_answer'
    const error = isFields(body) && isFields(body.error) ? body.error : null
    const reason = error && isFields(error.details) ? error.details.reason : null
    return !error || response.status >= 500 || reason === 'still_working' ? 'no_answer' : 'refused'
  } catch {
    return 'no_answer'
  }
}
