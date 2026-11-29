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
  }
}

/** The binding's name, read by `server/http/rate-limit.test.ts` beside wrangler.jsonc. */
export const CODE_LIMITER_BINDING = 'CODE_LIMITER'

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
