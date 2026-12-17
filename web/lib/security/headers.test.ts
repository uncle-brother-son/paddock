import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { getScriptNonceFromHeaders } from 'next/dist/server/app-render/get-script-nonce-from-header'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TURNSTILE_SCRIPT } from '@/lib/checkout/turnstile'
import { INTRO_SCRIPT } from '@/lib/frame/intro'
import { LIVE_HOST } from '@/lib/site'
import { middleware } from '@/middleware'
import nextConfig from '@/next.config'

import { contentSecurityPolicy, INTRO_SCRIPT_HASH, newNonce } from './headers'

// Brief W111, item 3: the headers every page carries, and the policy that says what it may load.

const WEB = path.resolve(__dirname, '../..')
const SUPABASE = 'https://paddock-test.supabase.co'

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-test')
})
afterEach(() => vi.unstubAllEnvs())

const rulesOf = (policy: string): Record<string, string[]> => Object.fromEntries(policy.split('; ').map((rule) => [rule.split(' ')[0]!, rule.split(' ').slice(1)]))
const policyOf = async (url = `https://${LIVE_HOST}/`, headers: Record<string, string> = {}) => {
  const answer = await middleware(new NextRequest(url, { headers }))
  return { policy: answer.headers.get('content-security-policy'), toPage: answer.headers.get('x-middleware-request-content-security-policy') }
}

describe('the four headers that never change (W111)', () => {
  it('are on every path and every host, exactly as the brief says', async () => {
    const rules = await nextConfig.headers!()
    expect(rules.filter((rule) => rule.headers.some((header) => header.key !== 'X-Robots-Tag'))).toEqual([
      {
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'payment=(self "https://js.stripe.com"), camera=(), microphone=(), geolocation=()' },
        ],
      },
    ])
  })
})

describe('the content security policy (W111)', () => {
  it('every page has it, on the live domain and on a test copy; an API answer, which is no page, has none', async () => {
    for (const host of [LIVE_HOST, 'paddock.paddock-55d.workers.dev']) for (const pathname of ['/', '/shop', '/checkout', '/account/bookings', '/waiver', '/nothing-here']) expect((await policyOf(`https://${host}${pathname}`)).policy, pathname).toContain("default-src 'self'; ")
    for (const pathname of ['/api/stripe/webhook', '/api/v1/staff/orders']) expect(await policyOf(`https://${LIVE_HOST}${pathname}`), pathname).toEqual({ policy: null, toPage: null })
  })

  it('the page is given the same policy, so Next marks its own scripts with the number the browser is told', async () => {
    const { policy, toPage } = await policyOf()
    expect(toPage).toBe(policy)
    const nonce = getScriptNonceFromHeaders({ 'content-security-policy': toPage! })
    expect(Buffer.from(nonce!, 'base64')).toHaveLength(16)
    expect(rulesOf(policy!)['script-src']).toContain(`'nonce-${nonce}'`)
  })

  it('the number is new for every page, and never one a visitor sends', async () => {
    const policies = await Promise.all(Array.from({ length: 20 }, () => policyOf()))
    expect(new Set(policies.map((one) => one.policy)).size).toBe(20)
    const sent = await policyOf(`https://${LIVE_HOST}/`, { 'content-security-policy': "script-src 'nonce-mine'" })
    expect([sent.policy, sent.toPage].join(' ')).not.toContain('nonce-mine')
    expect(new Set(Array.from({ length: 200 }, newNonce)).size).toBe(200)
  })

  it('is this, and nothing more', () => {
    expect(rulesOf(contentSecurityPolicy({ nonce: 'abc', supabaseUrl: `${SUPABASE}/` }))).toEqual({
      'default-src': ["'self'"],
      'script-src': ["'self'", "'nonce-abc'", `'${INTRO_SCRIPT_HASH}'`, 'https://js.stripe.com', 'https://*.js.stripe.com', 'https://challenges.cloudflare.com', 'https://www.googletagmanager.com', 'https://connect.facebook.net'],
      'style-src': ["'self'", "'unsafe-inline'"],
      'img-src': ["'self'", 'data:', 'blob:', 'https://cdn.sanity.io', 'https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://www.facebook.com'],
      'media-src': ["'self'", 'https://cdn.sanity.io'],
      'font-src': ["'self'"],
      'connect-src': ["'self'", SUPABASE, 'https://api.stripe.com', 'https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://*.analytics.google.com', 'https://www.facebook.com'],
      'frame-src': ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com', 'https://challenges.cloudflare.com'],
      'worker-src': ["'self'"],
      'manifest-src': ["'self'"],
      'object-src': ["'none'"],
      'base-uri': ["'self'"],
      'form-action': ["'self'"],
      'frame-ancestors': ["'none'"],
    })
  })

  it('a built site never allows a script written into the page by anyone else, nor code made from text; only `next dev` does the second', () => {
    const scripts = (development: boolean) => rulesOf(contentSecurityPolicy({ nonce: 'abc', supabaseUrl: undefined, development }))['script-src']!
    for (const word of ["'unsafe-inline'", "'unsafe-eval'", "'strict-dynamic'", '*', 'https:', 'data:', 'blob:']) expect(scripts(false), word).not.toContain(word)
    expect(scripts(true)).toContain("'unsafe-eval'")
    expect(readFileSync(path.join(WEB, 'middleware.ts'), 'utf8')).toContain("development: process.env.NODE_ENV === 'development'")
  })

  it('the intro\'s script is the one its fingerprint is of', () => {
    expect(INTRO_SCRIPT_HASH).toBe(`sha256-${createHash('sha256').update(INTRO_SCRIPT).digest('base64')}`)
  })

  it('every script the site asks another company for is allowed', () => {
    const allowed = rulesOf(contentSecurityPolicy({ nonce: 'abc', supabaseUrl: SUPABASE }))['script-src']
    expect(allowed).toContain(new URL(TURNSTILE_SCRIPT).origin)
    for (const file of ['lib/analytics/ga.ts', 'lib/analytics/meta.ts']) {
      const [, from] = /script\.src = [`'](https:\/\/[^/]+)\//.exec(readFileSync(path.join(WEB, file), 'utf8'))!
      expect(allowed, file).toContain(from)
    }
  })
})
