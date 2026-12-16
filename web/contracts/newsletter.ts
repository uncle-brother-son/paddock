import { z } from 'zod'
import { CONTACT_EMAIL, CONTACT_LIMITS } from './contact'

// Brief W106: the footer's newsletter sign-up.
//
//   POST /api/v1/shop/newsletter    put an email address on the club's list at Klaviyo (a write, with a press key)
//
// Public: whoever signs up needn't have an account. Guarded as the Contact page's form is: a limit on the caller's address
// and Turnstile (the `Turnstile-Token` header, its widget's action `newsletter`), both before the press key is claimed, then
// a limit on the email address given. Klaviyo then emails the address to confirm: nobody is on the list until they do. In
// its own file, exported last from index.ts, so the staff app's generated types keep every earlier order.

export const newsletterInputSchema = z.strictObject({ email: z.string().trim().max(CONTACT_LIMITS.email).regex(CONTACT_EMAIL) })
export type NewsletterInput = z.infer<typeof newsletterInputSchema>

/** The sign-up is kept (Klaviyo is told at once, or within minutes when it isn't answering). */
export const newsletterOutputSchema = z.strictObject({ signedUp: z.literal(true) })
export type NewsletterOutput = z.infer<typeof newsletterOutputSchema>
