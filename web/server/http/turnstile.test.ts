import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TURNSTILE_HEADER, turnstileHostnames, turnstilePasses, type TurnstileExpected } from './turnstile'

// Brief W89c (WQ4; W89a plan L4, L20): Turnstile on Pay and on the checkout's email check. Only Cloudflare's clear yes
// passes; anything else (no token, no secret, a no, a fault, no answer in time) refuses. W89c2 (W89c review S7): the yes
// must be for this check's action (`pay`, `email`) and from one of the site's hosts.

/** The site's host, as TURNSTILE_HOSTNAMES lists it on the live Worker. */
const SITE_HOST = 'thepaddockwellnessclub.co.uk'
/** The Worker's old address, switched off (W148). */
const OLD_HOST = 'paddock.paddock-55d.workers.dev'

beforeEach(() => {
  vi.stubEnv('TURNSTILE_HOSTNAMES', SITE_HOST)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const pressed = (token?: string) =>
  new Request('https://worker.test/api/v1/shop/orders', {
    method: 'POST',
    headers: { ...(token === undefined ? {} : { [TURNSTILE_HEADER]: token }), 'cf-connecting-ip': '203.0.113.5' },
  })

describe('Turnstile on Pay and the email check (W89c)', () => {
  it('no token, an empty one or one too long is no, without asking Cloudflare', async () => {
    const asked: string[] = []
    const verify = async (token: string) => (asked.push(token), true)
    for (const token of [undefined, '', 'x'.repeat(2_049)]) expect(await turnstilePasses(pressed(token), 'pay', verify)).toBe(false)
    expect(asked).toEqual([])
  })

  it("asks with the token, the caller's address and what the token must be for, and passes only a yes", async () => {
    const asked: Array<[string, string | null, TurnstileExpected]> = []
    expect(await turnstilePasses(pressed('token-1'), 'pay', async (token, ip, expected) => (asked.push([token, ip, expected]), true))).toBe(true)
    expect(await turnstilePasses(pressed('token-2'), 'email', async () => false)).toBe(false)
    expect(asked.map(([token, ip, expected]) => [token, ip, expected.action, expected.hostnames.has(SITE_HOST)])).toEqual([['token-1', '203.0.113.5', 'pay', true]])
  })

  it("Cloudflare's siteverify: no secret asks nothing; then a yes passes, and a no, a fault or a refused answer don't", async () => {
    const calls: Array<{ url: string; form: FormData }> = []
    let answer: () => Promise<Response> = async () => Response.json({ success: true, action: 'pay', hostname: SITE_HOST })
    vi.stubGlobal('fetch', (async (url: string, init?: RequestInit) => {
      calls.push({ url, form: init?.body as FormData })
      return answer()
    }) as unknown as typeof fetch)
    expect(await turnstilePasses(pressed('token'), 'pay')).toBe(false)
    expect(calls).toEqual([])
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'secret-1')
    expect(await turnstilePasses(pressed('token'), 'pay')).toBe(true)
    expect(calls[0]?.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
    expect([calls[0]?.form.get('secret'), calls[0]?.form.get('response'), calls[0]?.form.get('remoteip')]).toEqual(['secret-1', 'token', '203.0.113.5'])
    const refusals: Array<() => Promise<Response>> = [
      async () => Response.json({ success: false, action: 'pay', hostname: SITE_HOST }),
      async () => Response.json({ success: 'true', action: 'pay', hostname: SITE_HOST }),
      async () => new Response('busy', { status: 500 }),
      async () => {
        throw new Error('Cloudflare is not answering')
      },
    ]
    for (const next of refusals) {
      answer = next
      expect(await turnstilePasses(pressed('token'), 'pay')).toBe(false)
    }
  })

  it("W89c2 (S7): a yes for the other widget's action, for no action, or from a host that isn't the site's is no", async () => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'secret-1')
    let said: Record<string, unknown> = {}
    vi.stubGlobal('fetch', (async () => Response.json(said)) as unknown as typeof fetch)
    const passes = async (answer: Record<string, unknown>, action: 'pay' | 'email') => {
      said = answer
      return turnstilePasses(pressed('token'), action)
    }
    // The email check's token spent on Pay, and the reverse.
    expect(await passes({ success: true, action: 'email', hostname: SITE_HOST }, 'pay')).toBe(false)
    expect(await passes({ success: true, action: 'pay', hostname: SITE_HOST }, 'email')).toBe(false)
    expect(await passes({ success: true, action: 'email', hostname: SITE_HOST }, 'email')).toBe(true)
    expect(await passes({ success: true, hostname: SITE_HOST }, 'pay')).toBe(false)
    // Another site's widget (Cloudflare's dummy keys answer example.com), or none named.
    expect(await passes({ success: true, action: 'pay', hostname: 'example.com' }, 'pay')).toBe(false)
    expect(await passes({ success: true, action: 'pay' }, 'pay')).toBe(false)
    // W148: the Worker's old workers.dev address is another site.
    expect(await passes({ success: true, action: 'pay', hostname: OLD_HOST }, 'pay')).toBe(false)
    // The live domain only once it is listed; a host is compared without its case.
    vi.stubEnv('TURNSTILE_HOSTNAMES', '')
    expect(await passes({ success: true, action: 'pay', hostname: 'thepaddockwellnessclub.co.uk' }, 'pay')).toBe(false)
    vi.stubEnv('TURNSTILE_HOSTNAMES', ' thepaddockwellnessclub.co.uk , www.thepaddockwellnessclub.co.uk')
    expect(await passes({ success: true, action: 'pay', hostname: 'thepaddockwellnessclub.co.uk' }, 'pay')).toBe(true)
    expect(await passes({ success: true, action: 'pay', hostname: 'WWW.thepaddockwellnessclub.co.uk' }, 'pay')).toBe(true)
  })

  it('W89c2 (S7): the hosts: localhost only off production, and the listed ones; W148: no other, so none when none is listed', () => {
    expect([...turnstileHostnames({ NODE_ENV: 'production' })]).toEqual([])
    expect([...turnstileHostnames({ NODE_ENV: 'development' })]).toEqual(['localhost'])
    expect([...turnstileHostnames({ NODE_ENV: 'production', TURNSTILE_HOSTNAMES: 'a.test,,B.test ' })]).toEqual(['a.test', 'b.test'])
  })
})
