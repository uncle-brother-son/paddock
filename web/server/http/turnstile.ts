// Brief W89c (WQ4: Cloudflare Turnstile on Pay; W89a plan L4, L20): the check that a person, not a script, pressed Pay
// or asked whether an email has an account. The page's Turnstile widget gives a token, sent in the `Turnstile-Token`
// header (outside the request's hash, so a retry with the same Idempotency-Key replays the stored answer and needs no
// second token: a token can be redeemed once). The Worker asks Cloudflare's siteverify with its secret
// (TURNSTILE_SECRET_KEY). Unset, nothing passes: the routes are refused, never let through (they stay off until the lead
// adds `website_orders`, and Wayne sets the widget up first: W89a plan 10.4).
// W89c2 (W89c review S7): the answer must also be for this check (`action`: each widget has its own, `pay` on Pay and
// `email` on the email check, so a token from one can't be spent on the other) and for one of the site's own pages
// (`hostname`: the preview host, `localhost` off the Worker, and the hosts in TURNSTILE_HOSTNAMES, where the live domain
// goes at go-live).
// W102: `contact`, the Contact page's form. W106: `newsletter`, the footer's sign-up.
import 'server-only'

export const TURNSTILE_HEADER = 'turnstile-token'

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** The widget's `action` for each check: the page gives its widget the same name (W90b). */
export type TurnstileAction = 'pay' | 'email' | 'contact' | 'newsletter'

/** The preview's host (web/CLAUDE.md), always accepted while it is the site's address. */
export const PREVIEW_HOST = 'paddock.paddock-55d.workers.dev'

/**
 * The hosts a token may come from: the preview's, `localhost` while not in production (`next dev`), and each host in
 * TURNSTILE_HOSTNAMES (commas between; the live domain, added at go-live: W89a plan 10.4).
 */
export function turnstileHostnames(env: { TURNSTILE_HOSTNAMES?: string | undefined; NODE_ENV?: string | undefined } = process.env): Set<string> {
  const listed = (env.TURNSTILE_HOSTNAMES ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0)
  return new Set([PREVIEW_HOST, ...(env.NODE_ENV === 'production' ? [] : ['localhost']), ...listed])
}

/** What a token must have been made for. */
export interface TurnstileExpected {
  action: TurnstileAction
  hostnames: ReadonlySet<string>
}

/** Asks Cloudflare whether a token is good for `expected`; false for anything but a clear yes. */
export type TurnstileVerify = (token: string, remoteIp: string | null, expected: TurnstileExpected) => Promise<boolean>

/** Cloudflare's answer is a yes for this check: success, the action named, and one of the site's hosts. */
export function siteverifyAnswerPasses(answer: unknown, expected: TurnstileExpected): boolean {
  const said = answer as { success?: unknown; action?: unknown; hostname?: unknown } | null
  if (said?.success !== true) return false
  if (said.action !== expected.action) return false
  return typeof said.hostname === 'string' && expected.hostnames.has(said.hostname.toLowerCase())
}

async function siteverify(token: string, remoteIp: string | null, expected: TurnstileExpected): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY
  if (!secret) return false
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', token)
  if (remoteIp) form.append('remoteip', remoteIp)
  try {
    const response = await fetch(SITEVERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(5_000) })
    if (!response.ok) return false
    return siteverifyAnswerPasses(await response.json(), expected)
  } catch {
    return false
  }
}

/** Whether the request carries a token Cloudflare accepts for `action`. A missing or oversized token is no. */
export async function turnstilePasses(request: Request, action: TurnstileAction, verify: TurnstileVerify = siteverify): Promise<boolean> {
  const token = request.headers.get(TURNSTILE_HEADER)
  if (!token || token.length > 2_048) return false
  return verify(token, request.headers.get('cf-connecting-ip'), { action, hostnames: turnstileHostnames() })
}
