import { looksLikeEmail } from '@/lib/frame/newsletter'

// W90c (W89a plan L23): "Get help with this order" is an email to the club with the order number as its subject. The
// address is the one the confirmation email's own Get help writes to: the Worker's `EMAIL_REPLY_TO` setting (server/
// email/resend.ts), the club's public contact address, read here by its name on the server and handed to the page.
// Unset (as it is until the client's email is set up), there is no button, as the email has none.

/** The club's address for Get help, or null when none is set (or what is set is no address). */
export function helpEmail(env: Record<string, string | undefined> = process.env): string | null {
  const address = env.EMAIL_REPLY_TO?.trim() ?? ''
  return looksLikeEmail(address) ? address : null
}
