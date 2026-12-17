// The security headers (W111; docs/build-standards.md, section 2). The four that never change are next.config.ts's, on
// every answer the Worker gives; the content security policy is middleware.ts's, as it holds a number made for each page.
// next.config.ts reads this file, so it imports nothing.

/** A year. Not its subdomains, and never sent in for the browsers' preload list, which is slow to come off. */
export const HSTS_HEADER = { key: 'Strict-Transport-Security', value: 'max-age=31536000' } as const

export const SECURITY_HEADERS = [
  HSTS_HEADER,
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Stripe's frames ask for the wallets (Apple Pay, Google Pay); nothing on the site asks for the other three.
  { key: 'Permissions-Policy', value: 'payment=(self "https://js.stripe.com"), camera=(), microphone=(), geolocation=()' },
] as const

/** The header the policy goes out in, and the one Next reads the page's nonce from. */
export const CSP_HEADER = 'Content-Security-Policy'

/**
 * The one script the site writes into a page itself: the intro's start (lib/frame/intro.ts, INTRO_SCRIPT), by its
 * fingerprint. Change a letter of that script and the browser refuses it: lib/security/headers.test.ts works this out
 * again and gives the new one.
 */
export const INTRO_SCRIPT_HASH = 'sha256-kaYDbV21ZuB5xedl85b4nEX/O9rKVJVxVzKyw9iPm0c='

type Facts = {
  /** Made new for each page: the mark Next puts on every script it writes into that page. */
  nonce: string
  /** NEXT_PUBLIC_SUPABASE_URL: signing in talks to it from the browser. */
  supabaseUrl: string | undefined
  /** `next dev` alone: React's error pages make code from text, and changed files arrive over a web socket. */
  development?: boolean
}

/**
 * What a page may load, and from where. Everything is refused first. To use another company's script, frame or picture,
 * add its address to the line it is refused on (the browser's console names the line), with who it is for.
 */
export function contentSecurityPolicy({ nonce, supabaseUrl, development = false }: Facts): string {
  const supabase = supabaseUrl ? [new URL(supabaseUrl).origin] : []
  const rules: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      `'${INTRO_SCRIPT_HASH}'`,
      ...(development ? ["'unsafe-eval'"] : []),
      // Stripe: the card fields and the wallet buttons.
      'https://js.stripe.com',
      'https://*.js.stripe.com',
      // Cloudflare Turnstile.
      'https://challenges.cloudflare.com',
      // Google Analytics and the Meta Pixel, each loaded only once a visitor allows it.
      'https://www.googletagmanager.com',
      'https://connect.facebook.net',
    ],
    // React, the animations and Stripe write styles onto elements as they go: there is no nonce for those.
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https://cdn.sanity.io', 'https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://www.facebook.com'],
    'media-src': ["'self'", 'https://cdn.sanity.io'],
    'font-src': ["'self'"],
    'connect-src': [
      "'self'",
      ...supabase,
      'https://api.stripe.com',
      'https://www.googletagmanager.com',
      'https://*.google-analytics.com',
      'https://*.analytics.google.com',
      'https://www.facebook.com',
      ...(development ? ['ws:'] : []),
    ],
    // Stripe's card fields, its wallets and the banks' own checks (3D Secure); Turnstile's check.
    'frame-src': ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com', 'https://challenges.cloudflare.com'],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  }
  return Object.entries(rules)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ')
}

/** A page's own number: 128 bits from the browser-grade source, as a policy writes one. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
}
