import { vi } from 'vitest'
import { sweepFile } from './sweep'

// W92k: the all-Worker sweep, this file's scenarios (sweep.ts, SWEEP_FILES['website-flows']): a customer paying in the
// browser for a change to their own booking, and (W92lmn) making each change through the website's own routes. Those
// routes are signed in, so the sign-in is a stand-in here: the token is the login's id.
vi.mock('@/server/db/connection', async () => {
  const { sweepDb } = await import('./db-holder')
  return { openRequestDb: () => sweepDb.db, closeRequestDb: () => {} }
})
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('../replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))

sweepFile('website-flows')
