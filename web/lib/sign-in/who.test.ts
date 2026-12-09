import { describe, expect, it, vi } from 'vitest'

import type { Linked, Me, Outcome, Refusal } from './account'
import { loginMovedOn, sameAddress } from './address'
import { whoIsSignedIn, type WhoCalls } from './who'

// W85: who is signed in on this device, as the frame asks (components/frame/SignInHost.tsx). W92j (L-A16): a sign-in
// whose address is no longer its record's (a change of email confirmed with Supabase, whose record was never given it:
// the page closed, the sync not answered, or a sign-in by the email's link, which asks no link) asks the Worker's link
// once more: that is where the Worker mends the record. It is never signed out for it, and never asked twice.

const ME: Me = { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'details'] }
const MOVED: Me = { ...ME, email: 'bob.new@gmail.com' }
const ok = <Answer>(answer: Answer): Outcome<Answer> => ({ kind: 'ok', answer })
const LINKED = ok<Linked>({ status: 'linked', firstName: 'Bob' })
const REFUSAL: Refusal = { code: 'CONFLICT', reason: 'email_linked_elsewhere', field: null, message: 'This email is linked to another sign-in.' }

function asked(over: { login?: { token: string; email: string } | null; me?: Outcome<Me>[]; link?: Outcome<Linked>[] }) {
  const me = [...(over.me ?? [ok(ME)])]
  const link = [...(over.link ?? [LINKED])]
  const calls = {
    login: vi.fn(async () => (over.login === undefined ? { token: 'login-token', email: 'bob@gmail.com' } : over.login)),
    me: vi.fn(async (): Promise<Outcome<Me>> => me.shift() ?? { kind: 'fault' }),
    link: vi.fn(async (): Promise<Outcome<Linked>> => link.shift() ?? { kind: 'fault' }),
    signOut: vi.fn(async () => {}),
  } satisfies WhoCalls
  return { calls, counts: () => [calls.me.mock.calls.length, calls.link.mock.calls.length, calls.signOut.mock.calls.length] }
}

describe('one address or two (as the Worker has it: trimmed, in any case)', () => {
  it('the same address in other letters or with spaces round it is the same; nothing is never the same as anything', () => {
    expect([sameAddress('bob@gmail.com', ' Bob@Gmail.COM '), sameAddress('bob@gmail.com', 'bob.new@gmail.com')]).toEqual([true, false])
    expect([sameAddress('', ''), sameAddress(null, null), sameAddress(undefined, 'bob@gmail.com'), sameAddress('  ', '  ')]).toEqual([false, false, false, false])
  })

  it('a sign-in has moved on from its record when it holds another address; never for a difference of case, or a sign-in with no address', () => {
    expect(loginMovedOn('bob@gmail.com', 'bob.new@gmail.com')).toBe(true)
    expect([loginMovedOn('Bob@Gmail.com', 'bob@gmail.com '), loginMovedOn('bob@gmail.com', ''), loginMovedOn('bob@gmail.com', '   ')]).toEqual([false, false, false])
  })
})

describe('who is signed in (W85)', () => {
  it('no sign-in in this browser: signed out, and the Worker is not asked', async () => {
    const { calls, counts } = asked({ login: null })
    expect(await whoIsSignedIn(calls)).toEqual({ state: { status: 'signed_out' }, refusal: null })
    expect(counts()).toEqual([0, 0, 0])
  })

  it("a customer whose sign-in holds their record's address (in any case): signed in, with one question", async () => {
    for (const email of ['bob@gmail.com', ' Bob@Gmail.COM']) {
      const { calls, counts } = asked({ login: { token: 'login-token', email } })
      expect(await whoIsSignedIn(calls)).toEqual({ state: { status: 'signed_in', me: ME }, refusal: null })
      expect(counts()).toEqual([1, 0, 0])
      expect(calls.me).toHaveBeenCalledWith('login-token')
    }
  })

  it('a sign-in the Worker no longer takes is signed out; no answer is unknown (no one is signed out for it)', async () => {
    expect((await whoIsSignedIn(asked({ me: [{ kind: 'signed_out' }] }).calls)).state).toEqual({ status: 'signed_out' })
    expect((await whoIsSignedIn(asked({ me: [{ kind: 'fault' }] }).calls)).state).toEqual({ status: 'unknown' })
  })

  it('a login with no customer yet is linked at once: then signed in, or asked for its details', async () => {
    const linked = asked({ me: [{ kind: 'not_linked' }, ok(ME)] })
    expect(await whoIsSignedIn(linked.calls)).toEqual({ state: { status: 'signed_in', me: ME }, refusal: null })
    expect(linked.counts()).toEqual([2, 1, 0])
    const fresh = asked({ me: [{ kind: 'not_linked' }], link: [ok<Linked>({ status: 'needs_details' })] })
    expect(await whoIsSignedIn(fresh.calls)).toEqual({ state: { status: 'needs_details', email: 'bob@gmail.com' }, refusal: null })
  })

  it("a login the Worker refuses to link is signed out here, with the Worker's words; no answer to the link is unknown", async () => {
    const refused = asked({ me: [{ kind: 'not_linked' }], link: [{ kind: 'refused', refusal: REFUSAL }] })
    expect(await whoIsSignedIn(refused.calls)).toEqual({ state: { status: 'signed_out' }, refusal: REFUSAL.message })
    expect(refused.counts()).toEqual([1, 1, 1])
    expect((await whoIsSignedIn(asked({ me: [{ kind: 'not_linked' }], link: [{ kind: 'signed_out' }] }).calls)).state).toEqual({ status: 'signed_out' })
    expect((await whoIsSignedIn(asked({ me: [{ kind: 'not_linked' }], link: [{ kind: 'fault' }] }).calls)).state).toEqual({ status: 'unknown' })
    expect((await whoIsSignedIn(asked({ me: [{ kind: 'not_linked' }, { kind: 'fault' }] }).calls)).state).toEqual({ status: 'unknown' })
  })
})

describe("a sign-in that has moved on from its record's address (W92j, L-A16)", () => {
  const moved = { token: 'login-token', email: 'bob.new@gmail.com' }

  it('asks the link once (where the Worker mends the record), then who they are again: signed in with the address the record now holds', async () => {
    const { calls, counts } = asked({ login: moved, me: [ok(ME), ok(MOVED)] })
    expect(await whoIsSignedIn(calls)).toEqual({ state: { status: 'signed_in', me: MOVED }, refusal: null })
    expect(counts()).toEqual([2, 1, 0])
    expect(calls.link).toHaveBeenCalledWith('login-token')
  })

  it("a record the Worker left as it was (the switch off, the address another customer's): signed in with what it holds, asked once, never signed out", async () => {
    const { calls, counts } = asked({ login: moved, me: [ok(ME), ok(ME)] })
    expect(await whoIsSignedIn(calls)).toEqual({ state: { status: 'signed_in', me: ME }, refusal: null })
    expect(counts()).toEqual([2, 1, 0])
  })

  it('a link that is refused, not answered or not taken changes nothing: they are signed in as their record has them', async () => {
    for (const link of [{ kind: 'refused', refusal: REFUSAL }, { kind: 'fault' }, { kind: 'signed_out' }, ok<Linked>({ status: 'needs_details' })] satisfies Outcome<Linked>[]) {
      const { calls, counts } = asked({ login: moved, me: [ok(ME), ok(MOVED)], link: [link] })
      expect(await whoIsSignedIn(calls), link.kind).toEqual({ state: { status: 'signed_in', me: ME }, refusal: null })
      // Nothing more is asked, and no one is signed out.
      expect(counts(), link.kind).toEqual([1, 1, 0])
    }
  })

  it('the second question not answered: signed in as the first answer had them', async () => {
    for (const again of [{ kind: 'fault' }, { kind: 'signed_out' }, { kind: 'not_linked' }] satisfies Outcome<Me>[]) {
      const { calls, counts } = asked({ login: moved, me: [ok(ME), again] })
      expect(await whoIsSignedIn(calls), again.kind).toEqual({ state: { status: 'signed_in', me: ME }, refusal: null })
      expect(counts(), again.kind).toEqual([2, 1, 0])
    }
  })

  it('a sign-in with no address of its own asks nothing more', async () => {
    const { calls, counts } = asked({ login: { token: 'login-token', email: '' } })
    expect((await whoIsSignedIn(calls)).state).toEqual({ status: 'signed_in', me: ME })
    expect(counts()).toEqual([1, 0, 0])
  })
})
