import { describe, expect, it, vi } from 'vitest'

// W111, item 3: Zod (which reads the Worker's answers in the browser) tries `new Function("")` the first time it reads an
// object, to see whether it may compile its checks. The content security policy refuses that on every page, harmlessly,
// and the browser reports it each time. instrumentation-client.ts, which Next runs before anything else in the browser,
// tells Zod not to try.

describe("Zod in the browser makes no code from text, so the policy has nothing to refuse (W111)", () => {
  it('asked to read an object once instrumentation-client.ts has run, it never tries', async () => {
    const tried = vi.fn()
    const Real = globalThis.Function
    // Zod leaves its try out on a Cloudflare Worker; a browser's own name here.
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Safari' })
    vi.stubGlobal(
      'Function',
      new Proxy(Real, {
        construct(target, given) {
          tried()
          return Reflect.construct(target, given) as object
        },
      })
    )
    try {
      vi.resetModules()
      await import('../../instrumentation-client')
      const { z } = await import('zod')
      expect(z.object({ ok: z.boolean(), data: z.object({ name: z.string() }) }).safeParse({ ok: true, data: { name: 'x' } })).toEqual({ success: true, data: { ok: true, data: { name: 'x' } } })
      expect(tried).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      delete (globalThis as { __zod_globalConfig?: unknown }).__zod_globalConfig
      vi.resetModules()
    }
  })
})
