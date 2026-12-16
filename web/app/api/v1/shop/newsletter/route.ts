import { newsletterInputSchema, newsletterOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { signUpToNewsletter } from '@/server/rules/klaviyo/newsletter'
import { websiteRefusal } from '@/server/rules/orders/website-order'

/**
 * Brief W106: the arrow on the footer's newsletter field. Public (server/api-allowlist.test.ts names it and its guard),
 * with a press key, so a sign-up sent again after no answer is one. In order, before the key is claimed: the limit on the
 * caller's address, then Turnstile (its widget's action `newsletter`). Then the sign-up is kept and Klaviyo is asked
 * (server/rules/klaviyo/newsletter.ts, which holds the limit on the email address given). Klaviyo not answering refuses
 * nobody: the 5-minute schedule sends it.
 */
export const POST = defineRoute(
  {
    auth: 'public',
    input: newsletterInputSchema,
    output: newsletterOutputSchema,
    idempotent: true,
    gate: async (request) => {
      if (!(await checkoutAllowed(request, 'newsletter'))) throw websiteRefusal('too_many_tries')
      if (!(await turnstilePasses(request, 'newsletter'))) throw websiteRefusal('security_check')
    },
  },
  async ({ db, input }) => {
    await signUpToNewsletter(db, input.email)
    return { signedUp: true as const }
  }
)
