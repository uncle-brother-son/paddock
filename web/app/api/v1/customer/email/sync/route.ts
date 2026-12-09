import { customerEmailSyncInputSchema, customerEmailSyncOutputSchema } from '@/contracts'
import { authenticateSignIn, defaultSignInVerifier, type SignInIdentity } from '@/server/auth/customer'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { customerEmailGate } from '@/server/rules/customer/account-switch'
import { syncCustomerEmail } from '@/server/rules/customer/email-change'
import { CUSTOMER_EMAIL_WORDS, emailRefusal } from '@/server/rules/customer/email-words'
import { createStripeClient, ORDER_STRIPE_LIMITS } from '@/server/stripe/client'

/** The login the gate read for a request, for its handler (see POST below). Held only while the request is. */
const logins = new WeakMap<Request, SignInIdentity>()

/**
 * Brief W92j (Q-A6 / WQ238; the W92 account plan's R10): Change email's last step, once Supabase has confirmed the code
 * sent to the new address: the customer's record takes the address their sign-in now has (customer/email-change.ts).
 *
 * The customer is the token's (`auth: 'customer'`), and so is the address: the body is empty (the input refuses any key),
 * and the handler asks Supabase for the login the same token belongs to (`authenticateSignIn`: the token checked, then
 * `getUser` with the token itself, never a secret key; the email confirmed, an email-code login, and the token's own
 * email still the login's, so a token from before the change is refused). Under the customer's row lock another customer
 * holding the address is refused (CONFLICT `email_taken`); else the email is written with its audit row and the notice
 * to the old address, and after the commit the Stripe customer's email is given under a key from the change (left for
 * reconcile when Stripe gives no clear answer) and the notice is sent.
 *
 * Idempotent: a press key per press. `internalNotStored`: its INTERNAL answers are a COMMIT with no answer and Supabase
 * not answering for the login, and the same press again is safe by its own records, never by the key (a record that
 * already holds the address has nothing more written, and what the change still owes is finished). Off unless
 * ORDER_SWITCH names `customer_email`, and counted in the checkout's limiter under its own name (`email_sync`: each
 * press asks Supabase for the login), both in the gate, before the key is claimed: a press they refuse writes nothing
 * and leaves its key unused. The login is read in the gate too, after those two: a token Supabase no longer takes for
 * its login (one from before the change) is turned away with the key unused, so the same press sent with the new
 * token still runs (kept against the key, that refusal would be all the key could ever answer).
 */
export const POST = defineRoute(
  {
    auth: 'customer',
    input: customerEmailSyncInputSchema,
    output: customerEmailSyncOutputSchema,
    idempotent: true,
    internalNotStored: true,
    gate: async (request) => {
      await customerEmailGate()
      if (!(await checkoutAllowed(request, 'email_sync'))) throw emailRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_EMAIL_WORDS.tooManyTries)
      logins.set(request, await authenticateSignIn(request.headers, defaultSignInVerifier()))
    },
  },
  async ({ db, customer, request, requestId, startedAt }) => {
    // The gate's read. A handler only runs after its gate; the read here is for a route layer that ever ran it without.
    const login = logins.get(request) ?? (await authenticateSignIn(request.headers, defaultSignInVerifier()))
    const { answer, emails } = await syncCustomerEmail(db, {
      customerId: customer.customerId,
      login,
      requestId,
      startedAt,
      stripe: () => createStripeClient(undefined, ORDER_STRIPE_LIMITS),
    })
    // After the change has committed. Never throws: one that fails is sent by the 5-minute schedule.
    if (emails.length > 0) await sendOwedEmailsNow(db, { keys: emails })
    return answer
  }
)
