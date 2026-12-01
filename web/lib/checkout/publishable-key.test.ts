import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isPublishableKey, publishableKey, publishableKeyProblem } from './publishable-key'

// W90b2 (the W90b review's S9): nothing but Stripe's publishable key may be set as the build variable Next writes into
// the page. The page uses the value only when it is one, and the build itself stops on anything else.

const WEB = path.resolve(__dirname, '../..')
const NAME = 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'
/**
 * Made-up values that start as Stripe's keys do: none is a real key, and each is too short to be one (so no secret
 * scanner takes this file for a leak).
 */
const TEST_KEY = 'pk_test_notAKey'
const LIVE_KEY = 'pk_live_notAKey'
const SECRET_KEY = 'sk_test_notAKey'
const NOT_KEYS = [SECRET_KEY, 'sk_live_notAKey', 'rk_live_notAKey', 'rk_test_notAKey', 'whsec_notAKey', 'pk_other_notAKey', 'PK_TEST_notAKey', ` ${TEST_KEY}`, `"${TEST_KEY}"`, 'pk_testingNotAKey', 'true']

describe('the publishable key is the only thing the page ever uses as its Stripe key', () => {
  it('a publishable key (test or live) is used as it is', () => {
    for (const key of [TEST_KEY, LIVE_KEY]) {
      expect(isPublishableKey(key)).toBe(true)
      expect(publishableKey(key)).toBe(key)
      expect(publishableKeyProblem(key)).toBeNull()
    }
  })

  it('anything else is never used: no key at all, so no card is asked for and no order placed', () => {
    for (const value of NOT_KEYS) {
      expect(isPublishableKey(value), value).toBe(false)
      expect(publishableKey(value), value).toBe('')
    }
    expect(publishableKey(undefined)).toBe('')
    expect(publishableKey('')).toBe('')
  })

  it('unset is fine (card payments are then not offered); set to anything but a publishable key is a problem, in words that never hold the value', () => {
    expect(publishableKeyProblem(undefined)).toBeNull()
    expect(publishableKeyProblem('')).toBeNull()
    for (const value of NOT_KEYS) {
      const problem = publishableKeyProblem(value)
      expect(problem, value).toMatch(/^NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be Stripe's publishable key \(it starts pk_test_ or pk_live_\)\./)
      expect(problem, value).toMatch(/the build has stopped/)
      expect(problem, value).not.toContain(value.trim())
      expect(problem, value).not.toMatch(/notAKey/i)
    }
    // A secret key says so, and says to roll it.
    expect(publishableKeyProblem(SECRET_KEY)).toMatch(/looks like a secret key\..*roll that key in Stripe\.$/)
    expect(publishableKeyProblem('whsec_notAKey')).toMatch(/What is set is not one\./)
  })

  it('the page’s one read of the build variable goes through the rule', () => {
    const stripe = readFileSync(path.join(WEB, 'lib/checkout/stripe.ts'), 'utf8')
    expect(stripe.match(new RegExp(`process\\.env\\.${NAME}`, 'g'))).toHaveLength(1)
    expect(stripe).toContain(`export const STRIPE_PUBLISHABLE_KEY = publishableKey(process.env.${NAME})`)
    // Nothing else in the site's own code reads it.
    const config = readFileSync(path.join(WEB, 'next.config.ts'), 'utf8')
    expect(config.match(new RegExp(`process\\.env\\.${NAME}`, 'g'))).toHaveLength(1)
    expect(config).toContain(`const keyProblem = publishableKeyProblem(process.env.${NAME});`)
    expect(config).toContain('if (keyProblem) throw new Error(keyProblem);')
  })
})

describe('the build stops when the build variable is set to anything but a publishable key', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  /** Next reads next.config.ts as every build, dev server and start does: this is that read. */
  const readConfig = async (value: string | undefined) => {
    vi.resetModules()
    vi.stubEnv(NAME, value)
    return (await import('../../next.config')).default
  }

  it('a secret key set there by mistake: the config throws, so nothing is built', async () => {
    await expect(readConfig(SECRET_KEY)).rejects.toThrow(/^NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be Stripe's publishable key/)
    for (const value of NOT_KEYS) await expect(readConfig(value), value).rejects.toThrow(/the build has stopped/)
    // The fault never carries the value itself (a build log is read by more people than the key should be).
    const fault = await readConfig(SECRET_KEY).catch((err: unknown) => String(err))
    expect(fault).not.toContain(SECRET_KEY)
  })

  it('a publishable key, or none: the config is read as ever', async () => {
    for (const value of [TEST_KEY, LIVE_KEY, '', undefined]) expect((await readConfig(value)).reactCompiler, String(value)).toBe(true)
  })
})
