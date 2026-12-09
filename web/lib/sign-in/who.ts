import type { Linked, Me, Outcome } from './account'
import { loginMovedOn } from './address'

// W85: who is signed in on this device, as the frame asks (components/frame/SignInHost.tsx gives the real calls; a
// test gives its own). Nothing here decides who the customer is: the Worker reads the login from its token.

/** The frame's four calls: this browser's login (lib/sign-in/supabase.ts), W85a's who am I and link (lib/sign-in/account.ts), and log out here. */
export type WhoCalls = {
  login: () => Promise<{ token: string; email: string } | null>
  me: (token: string) => Promise<Outcome<Me>>
  link: (token: string) => Promise<Outcome<Linked>>
  signOut: () => Promise<void>
}

/** What the frame then shows (its AccountState, less `checking`: components/frame/useAccount.ts). */
export type Who = { status: 'signed_out' | 'unknown' } | { status: 'needs_details'; email: string } | { status: 'signed_in'; me: Me }

/**
 * Who is signed in on this device, asked of the Worker (W85a's who am I) with the login's token. A login the Worker
 * finds no customer for is linked (W85a's link: safe to ask again), so a member imported, a customer staff served or
 * a past guest has their account the first time they sign in. A login the Worker refuses (its email linked to
 * another sign-in) is signed out here, and its words given back.
 *
 * W92j (L-A16): a customer whose sign-in holds another address than their record (a change of email confirmed with
 * Supabase whose record never followed: the page was closed, the sync wasn't answered, or they signed in by the
 * email's link, which asks no link) has the link asked once more: that is where the Worker mends the record, while
 * Change email is switched on. Then who they are is asked again, for the address the record now holds. It is asked
 * once each time the frame looks, whatever comes back: a record the Worker left as it was (switched off, or the address
 * another customer's) stays as it is, no one is signed out for it, and no refusal is shown.
 */
export async function whoIsSignedIn(calls: WhoCalls): Promise<{ state: Who; refusal: string | null }> {
  const login = await calls.login()
  if (!login) return { state: { status: 'signed_out' }, refusal: null }
  const me = await calls.me(login.token)
  if (me.kind === 'ok') {
    const asRecorded = { state: { status: 'signed_in' as const, me: me.answer }, refusal: null }
    if (!loginMovedOn(me.answer.email, login.email)) return asRecorded
    const mended = await calls.link(login.token)
    if (mended.kind !== 'ok' || mended.answer.status !== 'linked') return asRecorded
    const again = await calls.me(login.token)
    return again.kind === 'ok' ? { state: { status: 'signed_in', me: again.answer }, refusal: null } : asRecorded
  }
  if (me.kind === 'signed_out') return { state: { status: 'signed_out' }, refusal: null }
  if (me.kind !== 'not_linked') return { state: { status: 'unknown' }, refusal: null }
  const linked = await calls.link(login.token)
  if (linked.kind === 'refused') {
    await calls.signOut()
    return { state: { status: 'signed_out' }, refusal: linked.refusal.message }
  }
  if (linked.kind === 'signed_out') return { state: { status: 'signed_out' }, refusal: null }
  if (linked.kind !== 'ok') return { state: { status: 'unknown' }, refusal: null }
  if (linked.answer.status === 'needs_details') return { state: { status: 'needs_details', email: login.email }, refusal: null }
  const again = await calls.me(login.token)
  return { state: again.kind === 'ok' ? { status: 'signed_in', me: again.answer } : { status: 'unknown' }, refusal: null }
}
