import { afterEach, describe, expect, it, vi } from 'vitest'

// W106 release (Wayne, 16 Dec): the Google Analytics measurement ID is in the code, not a Cloudflare setting. It is public.
// Every production build has the club's own, whatever is set where it is built; a development server and the tests are
// left as they are.

const NAME = 'NEXT_PUBLIC_GA_ID'
const CLUBS = 'G-2LZ7LCVXWZ'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

/** What next.config.ts has Next write into the pages, read as every build and dev server reads it. */
const written = async (mode: 'production' | 'development' | 'test', set: string | undefined) => {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', mode)
  vi.stubEnv(NAME, set)
  return (await import('../../next.config')).default.env?.[NAME]
}

describe('the measurement ID a build is given', () => {
  it('a production build: the club’s own, with nothing set, and over anything that is (another property’s ID in .env.local)', async () => {
    for (const set of [undefined, '', 'G-ANOTHER123']) expect(await written('production', set), String(set)).toBe(CLUBS)
  })

  it('a development server or a test: nothing of its own', async () => {
    for (const mode of ['development', 'test'] as const) expect(await written(mode, undefined), mode).toBeUndefined()
  })

  it('is one the page will use', async () => {
    const id = await written('production', undefined)
    vi.stubEnv(NAME, id)
    expect((await import('./ga')).measurementId()).toBe(CLUBS)
  })
})
