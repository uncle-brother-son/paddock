import { afterEach, describe, expect, it, vi } from 'vitest'
import { newPressKey } from './press-key'

// W92e2 (the W92e report's 8.6): one press key maker, with a fallback where `crypto.randomUUID` isn't there (a page over
// plain http that isn't localhost). Every key is one the Worker takes (server/http/idempotency.ts's rule, copied here:
// the website can't import the server's files).
const WORKER_KEY = /^[A-Za-z0-9_-]{16,128}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('newPressKey', () => {
  it("is crypto.randomUUID's where the page has it", () => {
    const randomUUID = vi.spyOn(crypto, 'randomUUID').mockReturnValue('11111111-2222-4333-8444-555555555555')
    expect(newPressKey()).toBe('11111111-2222-4333-8444-555555555555')
    expect(randomUUID).toHaveBeenCalledTimes(1)
    randomUUID.mockRestore()
  })

  it('without crypto.randomUUID (plain http), a random UUID from crypto.getRandomValues: never throws, the Worker takes it, never the same twice', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) })
    const keys = Array.from({ length: 200 }, () => newPressKey())
    for (const key of keys) {
      expect(key).toMatch(UUID_V4)
      expect(key).toMatch(WORKER_KEY)
    }
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('the fallback sets the version and variant bits whatever the random bytes are', () => {
    for (const fill of [0x00, 0xff]) {
      vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(fill) })
      expect(newPressKey()).toMatch(UUID_V4)
    }
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) })
    expect(newPressKey()).toBe('00000000-0000-4000-8000-000000000000')
  })
})
