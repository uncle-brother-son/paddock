// Brief W89c (WQ4: Cloudflare Turnstile on Pay; W89a plan L4, L20): the check that a person, not a script, pressed Pay
// or asked whether an email has an account. The page's Turnstile widget gives a token, sent in the `Turnstile-Token`
// header (outside the request's hash, so a retry with the same Idempotency-Key replays the stored answer and needs no
// second token: a token can be redeemed once). The Worker asks Cloudflare's siteverify with its secret
// (TURNSTILE_SECRET_KEY). Unset, nothing passes: the routes are refused, never let through (they stay off until the lead
// adds `website_orders`, and Wayne sets the widget up first: W89a plan 10.4).
import 'server-only'

export const TURNSTILE_HEADER = 'turnstile-token'

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** Asks Cloudflare whether a token is good; false for anything but a clear yes. */
export type TurnstileVerify = (token: string, remoteIp: string | null) => Promise<boolean>

async function siteverify(token: string, remoteIp: string | null): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY
  if (!secret) return false
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', token)
  if (remoteIp) form.append('remoteip', remoteIp)
  try {
    const response = await fetch(SITEVERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(5_000) })
    if (!response.ok) return false
    const answer = (await response.json()) as { success?: unknown }
    return answer.success === true
  } catch {
    return false
  }
}

/** Whether the request carries a token Cloudflare accepts. A missing or oversized token is no. */
export async function turnstilePasses(request: Request, verify: TurnstileVerify = siteverify): Promise<boolean> {
  const token = request.headers.get(TURNSTILE_HEADER)
  if (!token || token.length > 2_048) return false
  return verify(token, request.headers.get('cf-connecting-ip'))
}
