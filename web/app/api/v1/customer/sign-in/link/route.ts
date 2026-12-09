import { customerSignInLinkInputSchema, customerSignInLinkOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { customerEmailOn } from '@/server/rules/customer/account-switch'
import { linkSignIn } from '@/server/rules/customer/sign-in'

/**
 * W85a (backend log 9): called by the website straight after a sign-in. The signed-in login (its confirmed email from
 * the token, never the body) is matched to its customer: linked already; one customer of that email with no login,
 * linked now; or `needs_details` (Create your account). A customer of that email with another login is refused
 * (CONFLICT, `email_linked_elsewhere`) and logged for staff. Safe to call twice. Changes no money.
 *
 * W92j (L-A16): a linked login whose record holds another address than the login now has (a Change email that got as
 * far as Supabase and no further) has its record mended, while ORDER_SWITCH names `customer_email`: the record takes the
 * login's address, the old address is owed its notice, and the Stripe customer's email follows on reconcile's next run
 * (customer/email-change.ts). The answer gives the address the record then holds. Off, the record is left as it is.
 */
export const POST = defineRoute({ auth: 'customer_sign_in', input: customerSignInLinkInputSchema, output: customerSignInLinkOutputSchema }, async ({ db, login, requestId }) =>
  linkSignIn(db, login, requestId, { mendEmail: customerEmailOn() })
)
