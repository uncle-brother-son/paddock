// Brief W89b (W89a plan 4): the limit on wrong codes typed at checkout. A gift card code is a bearer credential of 40
// bits (`PWC-` and 8 of 32 characters), so looking one up is an oracle: each code that is neither a discount code nor a
// gift card's counts against the caller's address in Cloudflare's rate limiter (wrangler.jsonc `ratelimits`,
// CODE_LIMITER: 10 a minute). It counts per Cloudflare location, so a go-live WAF rule backs it up (W86e needs-decision 1).
import 'server-only'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import type { CodeLimiter } from '@/server/rules/orders/checkout-quote'

/** Cloudflare's rate limiting binding (developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit). */
interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

declare global {
  interface CloudflareEnv {
    CODE_LIMITER?: RateLimitBinding
    /** W89c: the website's order presses and its email check (W89a plan 4, L20). */
    CHECKOUT_LIMITER?: RateLimitBinding
  }
}

/** The binding's name, read by `server/http/rate-limit.test.ts` beside wrangler.jsonc. */
export const CODE_LIMITER_BINDING = 'CODE_LIMITER'

/**
 * W89c (W89a plan 4, L4, L20): the website's own limit on its order presses (both routes) and on the checkout's email
 * check, 10 a minute an address each (wrangler.jsonc `ratelimits`, CHECKOUT_LIMITER), beside Turnstile. Each has its
 * own count (`orders:` and `email:`), so an email check never uses up a press. Read by its test beside wrangler.jsonc.
 */
export const CHECKOUT_LIMITER_BINDING = 'CHECKOUT_LIMITER'

/**
 * What the checkout's limiter counts, each under its own name, so each has its own 10 a minute an address. W92i2 (the
 * batch 3 review's S2): the signed-in account's card presses and its payment of a failed renewal, which had no limit
 * (a card-save could be asked for, and a card confirmed against it, without end): `card_setup` (POST customer/card/setup),
 * `card_save` (POST customer/card) and `payment_retry` (POST customer/memberships/:id/retry-payment). Each its own
 * count because one "Save card and pay" sends one of each: counted together, the fourth try in a minute would be
 * refused part-way, its card confirmed and not saved. Ten of each a minute is more than a person typing a card can
 * press; a press sent again with its key (after no answer) is answered from its stored answer and never counted.
 *
 * W92j (Q-A6): the signed-in account's Change email: `email_check` (POST customer/email/check: whether another customer
 * holds an address, which must not be asked without end) and `email_sync` (POST customer/email/sync, which asks Supabase
 * for the sign-in's email each time). Each its own count: one change sends one or two checks and one sync, and neither
 * may use up the checkout's own email check (`email`).
 *
 * W92lmn (the W92k review's item 2): the signed-in account's own changes to a booking, each press a payment Stripe is
 * asked for: `booking_add_ons` (POST customer/bookings/:id/addons), `booking_guest` (POST customer/bookings/:id/guests),
 * `booking_move` (POST customer/bookings/:id/move) and `booking_settle` (POST customer/bookings/:id/settle).
 * Their quotes aren't counted (reads), but a gift card code that isn't one is, in a quote or a press (CODE_LIMITER).
 *
 * W92o (Q-A7, L-A12, WQ244): the signed-in account's `close_code` (POST customer/close/code: an email each press),
 * `close_account` (POST customer/close: a guess at that code each press) and `data_export` (POST customer/export). Each has
 * a closer limit of its own in the database as well (one code a minute and five an hour, five wrong tries a code, one copy
 * an hour), for one customer whatever address they ask from.
 *
 * W102: the Contact page's form (`contact`, POST shop/contact), beside Turnstile and the form's own limit on the email
 * address given (server/rules/contact/messages.ts).
 *
 * W106: the footer's newsletter sign-up (`newsletter`, POST shop/newsletter), guarded as the Contact form is
 * (server/rules/klaviyo/newsletter.ts).
 *
 * W96: a member's own change of plan, and its undo (`plan_change`): a dearer one is a payment Stripe is asked for.
 */
export const CHECKOUT_COUNTS = ['orders', 'email', 'card_setup', 'card_save', 'payment_retry', 'email_check', 'email_sync', 'booking_add_ons', 'booking_guest', 'booking_move', 'booking_settle', 'close_code', 'close_account', 'data_export', 'contact', 'newsletter', 'plan_change'] as const
export type CheckoutCount = (typeof CHECKOUT_COUNTS)[number]

/**
 * Whether this caller may press again now: false past the limit. True outside the Worker (`next dev`, tests: no
 * Cloudflare context) and when the binding is missing, as the code limiter, so a press is never refused for that.
 */
export async function checkoutAllowed(request: Request, what: CheckoutCount): Promise<boolean> {
  let binding: RateLimitBinding | undefined
  try {
    binding = getCloudflareContext().env.CHECKOUT_LIMITER
  } catch {
    return true
  }
  if (!binding) return true
  return (await binding.limit({ key: `${what}:${callerOf(request)}` })).success
}

/** Who is asking: Cloudflare's own header for the visitor's address (never one the request can set past Cloudflare). */
export const callerOf = (request: Request): string => request.headers.get('cf-connecting-ip') ?? 'unknown'

/**
 * The limiter for this request's caller. None outside the Worker (`next dev`, tests: no Cloudflare context), or when
 * the binding is missing, so a code is never refused for that; the test beside wrangler.jsonc holds the binding there.
 */
export function codeLimiterFor(request: Request): CodeLimiter | null {
  let binding: RateLimitBinding | undefined
  try {
    binding = getCloudflareContext().env.CODE_LIMITER
  } catch {
    return null
  }
  if (!binding) return null
  const key = `codes:${callerOf(request)}`
  const limiter = binding
  return { allow: async () => (await limiter.limit({ key })).success }
}
