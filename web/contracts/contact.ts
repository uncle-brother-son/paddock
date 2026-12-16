import { z } from 'zod'
import { CONTACT_SUBJECT_IDS } from '../lib/contact/subjects'

// Brief W102: a message sent with the Contact page's form.
//
//   POST /api/v1/shop/contact    save the message and owe its two emails (a write, with a press key)
//
// Public: whoever writes needn't have an account. Guarded as a guest's order is: a limit on the caller's address and
// Turnstile (the `Turnstile-Token` header, its widget's action `contact`), both before the press key is claimed, then a
// limit on the email address given. A refusal carries no reason the page words for itself: whatever went wrong, the page
// says the message didn't send and gives the club's email address. The page checks the same things first, in its own words
// (lib/contact/form.ts). What is sent back never repeats the message. Every object is strict. In its own file, exported last
// from index.ts, so the staff app's generated types keep every earlier order.

/** The longest each field can be; the form's inputs stop there. */
export const CONTACT_LIMITS = { name: 200, email: 320, mobile: 40, orderNumber: 40, message: 5000 } as const

/**
 * An email address a reply can be sent to: one @, a dot after it, no spaces, and none of the marks that make a list or a
 * name out of an address line ("Bob <bob@example.com>", "a,b@example.com").
 */
export const CONTACT_EMAIL = /^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"]+\.[^\s@,;:<>()[\]\\"]+$/

export const contactMessageInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(CONTACT_LIMITS.name),
  email: z.string().trim().max(CONTACT_LIMITS.email).regex(CONTACT_EMAIL),
  mobile: z.string().trim().max(CONTACT_LIMITS.mobile).optional(),
  subject: z.enum(CONTACT_SUBJECT_IDS),
  orderNumber: z.string().trim().max(CONTACT_LIMITS.orderNumber).optional(),
  message: z.string().trim().min(1).max(CONTACT_LIMITS.message),
})
export type ContactMessageInput = z.infer<typeof contactMessageInputSchema>

/** The message is saved (its emails may follow a moment later). */
export const contactMessageOutputSchema = z.strictObject({ sent: z.literal(true) })
export type ContactMessageOutput = z.infer<typeof contactMessageOutputSchema>
