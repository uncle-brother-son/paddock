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

const { CODE_LIMITER_BINDING, callerOf, codeLimiterFor } = await import('./rate-limit')

const WRANGLER = path.resolve(__dirname, '../../wrangler.jsonc')

afterEach(() => {
  context.env = null
})

describe('the wrong-code limit (CODE_LIMITER)', () => {
  it('wrangler.jsonc gives the Worker the binding: 10 a minute', () => {
    const text = readFileSync(WRANGLER, 'utf8')
    const block = /"ratelimits":\s*\[\s*\{([^}]*\{[^}]*\}[^}]*)\}\s*\]/.exec(text)?.[1] ?? ''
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
