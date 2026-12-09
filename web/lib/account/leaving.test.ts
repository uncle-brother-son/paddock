import { afterEach, describe, expect, it } from 'vitest'

import { accountPageDrawn, accountPageLeaving, leaveAccountPage } from './leaving'

// W93c (W93a noticed 1): Log out goes home first on an account page, whichever Log out it is: the account's own, or
// the booking panel's over the page (AccountBar). The page that is drawn says so here, and a Log out asks.

describe('the account page that is leaving at Log out (W93c)', () => {
  const gone: (() => void)[] = []
  const drawn = () => {
    const stop = accountPageDrawn()
    gone.push(stop)
    return stop
  }
  afterEach(() => {
    for (const stop of gone.splice(0)) stop()
  })

  it('on any other page a Log out is told so, and nothing is leaving', () => {
    expect(accountPageLeaving()).toBe(false)
    expect(leaveAccountPage()).toBe(false)
    expect(accountPageLeaving()).toBe(false)
  })

  it('an account page that is drawn is not leaving until a Log out asks; then it is, however often it is asked', () => {
    drawn()
    expect(accountPageLeaving()).toBe(false)
    expect(leaveAccountPage()).toBe(true)
    expect(accountPageLeaving()).toBe(true)
    expect(leaveAccountPage()).toBe(true)
    expect(accountPageLeaving()).toBe(true)
  })

  it('once the page has gone nothing is leaving, and a Log out on the page after it stays where it is', () => {
    const stop = drawn()
    leaveAccountPage()
    stop()
    expect(accountPageLeaving()).toBe(false)
    expect(leaveAccountPage()).toBe(false)
    expect(accountPageLeaving()).toBe(false)
  })

  it('an account page drawn again (signed in again, or come back to) starts afresh: it asks for a sign-in as ever', () => {
    const first = drawn()
    leaveAccountPage()
    first()
    drawn()
    expect(accountPageLeaving()).toBe(false)
  })

  it('a page that goes after the next one is drawn takes nothing of the next one’s with it', () => {
    const first = drawn()
    leaveAccountPage()
    // The next page is drawn before the one being left has gone.
    const second = drawn()
    expect(accountPageLeaving()).toBe(false)
    first()
    expect(leaveAccountPage()).toBe(true)
    expect(accountPageLeaving()).toBe(true)
    second()
    expect(accountPageLeaving()).toBe(false)
  })
})
