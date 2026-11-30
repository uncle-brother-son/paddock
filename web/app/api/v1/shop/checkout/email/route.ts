import { checkoutEmailInputSchema, checkoutEmailOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { turnstilePasses } from '@/server/http/turnstile'
import { checkoutEmailOnFile, websiteRefusal } from '@/server/rules/orders/website-order'
import { websiteOrdersOff } from '@/server/rules/orders/website-switch'

/**
 * Brief W89c (W89a plan L20; WQ140): whether a guest's email already has an account, so the checkout asks for the
 * emailed 6-digit code in place before anything is paid. It tells anyone whether an email has an account, so it is
 * Turnstile-gated (the `Turnstile-Token` header) and has its own limit (10 a minute an address), and answers only that.
 * A read (no press key), a POST because the email is a body (never in an address). Off with `website_orders`.
 * W89c2 (W89c review S7): its Turnstile widget's action is `email`, so a token made for Pay can't be spent here.
 */
export const POST = defineRoute({ auth: 'public', input: checkoutEmailInputSchema, output: checkoutEmailOutputSchema }, async ({ db, input, request }) => {
  const off = websiteOrdersOff(process.env.ORDER_SWITCH)
  if (off) throw off
  if (!(await checkoutAllowed(request, 'email'))) throw websiteRefusal('too_many_tries')
  if (!(await turnstilePasses(request, 'email'))) throw websiteRefusal('security_check')
  return checkoutEmailOnFile(db, input.email)
})
