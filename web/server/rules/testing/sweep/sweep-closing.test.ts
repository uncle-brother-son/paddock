import { vi } from 'vitest'
import { sweepFile } from './sweep'

// W92o: the all-Worker sweep, this file's scenarios (sweep.ts, SWEEP_FILES['closing']): a customer closing their account,
// and asking for a copy of their data, through the website's own routes. Those routes are signed in, so the sign-in is a
// stand-in here: the token is the login's id, and for a new sign-in the address Supabase holds for it too ("<login>|<email>").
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
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '' }),
  defaultSignInVerifier: () => async (token: string) => ({ authUserId: token.split('|')[0] ?? '', email: token.split('|')[1] ?? '' }),
}))

sweepFile('closing')
