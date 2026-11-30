import { afterEach, describe, expect, it, vi } from 'vitest'
import { TURNSTILE_HEADER, turnstilePasses } from './turnstile'

// Brief W89c (WQ4; W89a plan L4, L20): Turnstile on Pay and on the checkout's email check. Only Cloudflare's clear yes
// passes; anything else (no token, no secret, a no, a fault, no answer in time) refuses.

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
    for (const token of [undefined, '', 'x'.repeat(2_049)]) expect(await turnstilePasses(pressed(token), verify)).toBe(false)
    expect(asked).toEqual([])
  })

  it("asks with the token and the caller's address, and passes only a yes", async () => {
    const asked: Array<[string, string | null]> = []
    expect(await turnstilePasses(pressed('token-1'), async (token, ip) => (asked.push([token, ip]), true))).toBe(true)
    expect(await turnstilePasses(pressed('token-2'), async () => false)).toBe(false)
    expect(asked).toEqual([['token-1', '203.0.113.5']])
  })

  it("Cloudflare's siteverify: no secret asks nothing; then a yes passes, and a no, a fault or a refused answer don't", async () => {
    const calls: Array<{ url: string; form: FormData }> = []
    let answer: () => Promise<Response> = async () => Response.json({ success: true })
    vi.stubGlobal('fetch', (async (url: string, init?: RequestInit) => {
      calls.push({ url, form: init?.body as FormData })
      return answer()
    }) as unknown as typeof fetch)
    expect(await turnstilePasses(pressed('token'))).toBe(false)
    expect(calls).toEqual([])
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'secret-1')
    expect(await turnstilePasses(pressed('token'))).toBe(true)
    expect(calls[0]?.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
    expect([calls[0]?.form.get('secret'), calls[0]?.form.get('response'), calls[0]?.form.get('remoteip')]).toEqual(['secret-1', 'token', '203.0.113.5'])
    const refusals: Array<() => Promise<Response>> = [
      async () => Response.json({ success: false }),
      async () => Response.json({ success: 'true' }),
      async () => new Response('busy', { status: 500 }),
      async () => {
        throw new Error('Cloudflare is not answering')
      },
    ]
    for (const next of refusals) {
      answer = next
      expect(await turnstilePasses(pressed('token'))).toBe(false)
    }
  })
})
