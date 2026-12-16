import { contactMessageInputSchema, contactMessageOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { readClubEmail } from '@/server/rules/contact/club-email'
import { saveContactMessage } from '@/server/rules/contact/messages'
import { websiteRefusal } from '@/server/rules/orders/website-order'

/**
 * Brief W102: Send on the Contact page's form. Public (server/api-allowlist.test.ts names it and its guard), with a press
 * key, so a message sent again after no answer is one message. In order, before the key is claimed: the limit on the
 * caller's address, then Turnstile (its widget's action `contact`). Then the message is saved with its two emails owed
 * (server/rules/contact/messages.ts, which holds the limit on the email address given), and the emails are sent now (the
 * 5-minute schedule sends any left). It answers once the message is saved, whatever becomes of the emails.
 */
export const POST = defineRoute(
  {
    auth: 'public',
    input: contactMessageInputSchema,
    output: contactMessageOutputSchema,
    idempotent: true,
    gate: async (request) => {
      if (!(await checkoutAllowed(request, 'contact'))) throw websiteRefusal('too_many_tries')
      if (!(await turnstilePasses(request, 'contact'))) throw websiteRefusal('security_check')
    },
  },
  async ({ db, input }) => {
    const { emails } = await saveContactMessage(db, input, { clubEmail: await readClubEmail() })
    await sendOwedEmailsNow(db, { keys: emails })
    return { sent: true as const }
  }
)
