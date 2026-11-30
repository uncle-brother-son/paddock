import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Brief W89b (W89a plan 4): the wrong-code limit's binding is in wrangler.jsonc as rate-limit.ts names it, and the
// limiter counts against the caller's own address (Cloudflare's header), with nothing counted outside the Worker.

const context = vi.hoisted(() => ({ env: null as Record<string, unknown> | null }))
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!context.env) throw new Error('Not in a Cloudflare context.')
    return { env: context.env }
  },
}))

const { CHECKOUT_LIMITER_BINDING, CODE_LIMITER_BINDING, callerOf, checkoutAllowed, codeLimiterFor } = await import('./rate-limit')

const WRANGLER = path.resolve(__dirname, '../../wrangler.jsonc')

afterEach(() => {
  context.env = null
})

/** Each binding's entry in wrangler.jsonc's `ratelimits`, by its name. */
function rateLimitEntries(): Map<string, string> {
  const text = readFileSync(WRANGLER, 'utf8')
  const list = /"ratelimits":\s*\[([\s\S]*?)\]\s*,/.exec(text)?.[1] ?? ''
  const entries = [...list.matchAll(/\{[^{}]*\{[^{}]*\}[^{}]*\}/g)].map((match) => match[0])
  return new Map(entries.map((entry) => [/"name":\s*"([A-Z_]+)"/.exec(entry)?.[1] ?? '', entry]))
}

describe('the wrong-code limit (CODE_LIMITER)', () => {
  it('wrangler.jsonc gives the Worker the binding: 10 a minute', () => {
    const block = rateLimitEntries().get(CODE_LIMITER_BINDING) ?? ''
    expect(block).toContain(`"name": "${CODE_LIMITER_BINDING}"`)
    expect(block).toMatch(/"simple":\s*\{\s*"limit":\s*10,\s*"period":\s*60\s*\}/)
  })

  it('outside the Worker (next dev, a test), or with no binding, nothing is limited', () => {
    const request = new Request('https://worker.test/api/v1/shop/bag-quote', { method: 'POST' })
    expect(codeLimiterFor(request)).toBeNull()
    context.env = {}
    expect(codeLimiterFor(request)).toBeNull()
  })

  it("in the Worker it counts against the caller's address, as Cloudflare gives it, and answers as the binding does", async () => {
    const keys: string[] = []
    let success = true
    context.env = { CODE_LIMITER: { limit: async ({ key }: { key: string }) => (keys.push(key), { success }) } }
    const request = new Request('https://worker.test/api/v1/shop/bag-quote', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.7' } })
    const limiter = codeLimiterFor(request)
    expect(await limiter?.allow()).toBe(true)
    success = false
    expect(await limiter?.allow()).toBe(false)
    expect(keys).toEqual(['codes:203.0.113.7', 'codes:203.0.113.7'])
    expect(callerOf(new Request('https://worker.test/'))).toBe('unknown')
  })
})

// Brief W89c (W89a plan 4, L20): the website's own limit on its order presses and the checkout's email check.
describe('the checkout limit (CHECKOUT_LIMITER)', () => {
  it('wrangler.jsonc gives the Worker the binding beside the code limiter, with its own counter: 10 a minute', () => {
    const entries = rateLimitEntries()
    expect([...entries.keys()]).toEqual([CODE_LIMITER_BINDING, CHECKOUT_LIMITER_BINDING])
    const block = entries.get(CHECKOUT_LIMITER_BINDING) ?? ''
    expect(block).toMatch(/"namespace_id":\s*"8902"/)
    expect(block).toMatch(/"simple":\s*\{\s*"limit":\s*10,\s*"period":\s*60\s*\}/)
  })

  it('outside the Worker, or with no binding, nothing is limited; in it, presses and email checks count apart', async () => {
    const request = new Request('https://worker.test/api/v1/shop/orders', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.9' } })
    expect(await checkoutAllowed(request, 'orders')).toBe(true)
    context.env = {}
    expect(await checkoutAllowed(request, 'orders')).toBe(true)
    const keys: string[] = []
    let success = true
    context.env = { CHECKOUT_LIMITER: { limit: async ({ key }: { key: string }) => (keys.push(key), { success }) } }
    expect(await checkoutAllowed(request, 'orders')).toBe(true)
    success = false
    expect(await checkoutAllowed(request, 'email')).toBe(false)
    expect(keys).toEqual(['orders:203.0.113.9', 'email:203.0.113.9'])
  })
})
