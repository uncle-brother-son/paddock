import { readFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkLinkPart, checkLinkSet } from '../../../studio/lib/checks'
import { middleware } from '@/middleware'
import { linkHref } from '@/lib/sanity/links'
import { linkSchema } from '@/lib/sanity/schemas'

import { choiceCookie, choiceFrom, choiceOf, choiceValue, COOKIE_CHOICE, COOKIE_CHOICE_VERSION, cookieValue, EVERYTHING_ALLOWED, hasAdvertising, NOTHING_ALLOWED, secondsLeft, standingChoice } from './choice'
import { afterIntro, allows, askIfNeeded, choose, consentStore, leavePreferences, managePreferences, openCookieSettings, readChoice } from './consent'

// Brief W106, part 1: the rules of the cookie choice. What the banner looks like and does in a browser is
// components/frame/CookieBanner.stories.tsx.

const NOW = Date.parse('2026-12-16T14:00:00.000Z')
const at = (moment: string) => Date.parse(moment)

/** A browser's cookies: what is written is kept by name, and one with no lifetime left is dropped, as a browser does. */
function browser(kept: Record<string, string> = {}, protocol = 'https:') {
  const jar = new Map(Object.entries(kept))
  const written: string[] = []
  vi.stubGlobal('document', {
    get cookie() {
      return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    },
    set cookie(line: string) {
      written.push(line)
      const [pair = '', ...options] = line.split('; ')
      const name = pair.slice(0, pair.indexOf('='))
      if (options.includes('Max-Age=0')) jar.delete(name)
      else jar.set(name, pair.slice(pair.indexOf('=') + 1))
    },
    querySelector: () => null,
  })
  vi.stubGlobal('window', { location: { protocol } })
  return { jar, written }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('the choice, as the cookie keeps it', () => {
  it('holds the categories, the moment and the version, plain to read, and reads back as it was', () => {
    const choice = choiceOf({ performance: true, advertising: false }, NOW)
    expect(choiceValue(choice)).toBe('v=2&at=2026-12-16T14:00:00.000Z&performance=1&advertising=0')
    expect(choiceFrom(choiceValue(choice))).toEqual({ version: COOKIE_CHOICE_VERSION, at: '2026-12-16T14:00:00.000Z', performance: true, advertising: false })
  })

  it('is one first-party cookie for the whole site, for 12 months, and only over https there', () => {
    expect(COOKIE_CHOICE).toBe('paddock-cookie-choice')
    const choice = choiceOf(EVERYTHING_ALLOWED, NOW)
    expect(choiceCookie(choice, NOW, true)).toBe(`paddock-cookie-choice=v=2&at=2026-12-16T14:00:00.000Z&performance=1&advertising=1; Path=/; Max-Age=${365 * 86_400}; SameSite=Lax; Secure`)
    expect(choiceCookie(choice, NOW, false)).not.toContain('Secure')
  })

  it.each(['', 'yes', 'v=1&at=yesterday&performance=1&advertising=1', 'v=1&at=2026-13-45T99:00:00.000Z&performance=1&advertising=1', 'v=1&at=2026-12-16T14:00:00.000Z&performance=2&advertising=0', 'v=1&at=2026-12-16T14:00:00.000Z&performance=1'])('anything else is no choice: %s', (value) => {
    expect(choiceFrom(value)).toBeNull()
  })

  it('stands for 12 months from when it was made, then the visitor is asked again', () => {
    const value = choiceValue(choiceOf(EVERYTHING_ALLOWED, NOW))
    expect(standingChoice(value, at('2027-12-16T13:59:59.999Z'))).toMatchObject({ performance: true })
    expect(standingChoice(value, at('2027-12-16T14:00:00.000Z'))).toBeNull()
    expect(secondsLeft(choiceOf(EVERYTHING_ALLOWED, NOW), at('2027-12-16T13:59:00.000Z'))).toBe(60)
  })

  it('stands only for the categories it was made for: another version is asked again', () => {
    const value = choiceValue({ ...choiceOf(EVERYTHING_ALLOWED, NOW), version: COOKIE_CHOICE_VERSION + 1 })
    expect(standingChoice(value, NOW)).toBeNull()
    expect(standingChoice(value.replace(/^v=\d+/, 'v=0'), NOW)).toBeNull()
    // W109: one made when Performance alone was asked about, an "Accept all" as it was kept then.
    expect(standingChoice('v=1&at=2026-12-16T13:00:00.000Z&performance=1&advertising=1', NOW)).toBeNull()
  })

  it("a moment that hasn't come is no choice: a clock put right can't keep one past its 12 months", () => {
    expect(standingChoice(choiceValue(choiceOf(EVERYTHING_ALLOWED, at('2029-01-01T00:00:00.000Z'))), NOW)).toBeNull()
  })

  it('is found among the other cookies by its whole name', () => {
    expect(cookieValue(`x-paddock-cookie-choice=no; a=1; ${COOKIE_CHOICE}=v=1&at=x; b=2`, COOKIE_CHOICE)).toBe('v=1&at=x')
    expect(cookieValue('a=1', COOKIE_CHOICE)).toBeNull()
  })
})

describe('what is allowed', () => {
  it('nothing, before a choice is made or read', () => {
    browser()
    expect([allows('performance'), allows('advertising')]).toEqual([false, false])
    readChoice()
    expect([allows('performance'), allows('advertising')]).toEqual([false, false])
  })

  it('only what the choice says', () => {
    const { written } = browser()
    choose({ performance: true, advertising: false })
    expect([allows('performance'), allows('advertising')]).toEqual([true, false])
    expect(written).toHaveLength(1)
    choose(NOTHING_ALLOWED)
    expect([allows('performance'), allows('advertising')]).toEqual([false, false])
  })

  it('a choice kept by an earlier visit, while it stands', () => {
    browser({ [COOKIE_CHOICE]: choiceValue(choiceOf({ performance: true, advertising: false }, at('2026-01-01T00:00:00.000Z'))) })
    readChoice()
    expect(allows('performance')).toBe(true)
    // A page left open past the end of the 12 months.
    vi.setSystemTime(at('2027-01-01T00:00:00.000Z'))
    expect(allows('performance')).toBe(false)
  })
})

describe('when the banner comes up', () => {
  const view = () => consentStore.getState().view

  it('on a first visit, and when the choice is 12 months old or was for other categories', () => {
    browser()
    readChoice()
    askIfNeeded()
    expect(view()).toBe('ask')

    for (const kept of [choiceOf(EVERYTHING_ALLOWED, at('2025-12-16T14:00:00.000Z')), { ...choiceOf(EVERYTHING_ALLOWED, NOW), version: 1 }]) {
      consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
      browser({ [COOKIE_CHOICE]: choiceValue(kept) })
      readChoice()
      askIfNeeded()
      expect(view()).toBe('ask')
      expect(allows('performance')).toBe(false)
    }
  })

  it('not while a choice stands, a "no" as much as a "yes"', () => {
    for (const categories of [NOTHING_ALLOWED, EVERYTHING_ALLOWED]) {
      consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
      browser({ [COOKIE_CHOICE]: choiceValue(choiceOf(categories, NOW)) })
      readChoice()
      askIfNeeded()
      expect(view()).toBe('shut')
    }
  })

  it('never during the intro: once it has ended', () => {
    browser()
    const intro = { shown: 'play', getAttribute: () => intro.shown }
    let changed: () => void = () => undefined
    const stopped = vi.fn()
    vi.stubGlobal('MutationObserver', class {
      constructor(look: () => void) {
        changed = look
      }
      observe() {}
      disconnect() {
        stopped()
      }
    })
    vi.stubGlobal('document', { cookie: '', querySelector: () => intro })
    afterIntro(askIfNeeded)
    changed()
    expect(view()).toBe('shut')
    intro.shown = 'done'
    changed()
    expect(view()).toBe('ask')
    expect(stopped).toHaveBeenCalledTimes(1)
    // No intro in this session: at once.
    consentStore.setState({ view: 'shut' })
    afterIntro(askIfNeeded)
    expect(view()).toBe('ask')
  })

  it("Manage preferences' close goes back to the default view, saving nothing; opened by a link it just closes", () => {
    const { written } = browser()
    askIfNeeded()
    managePreferences()
    leavePreferences()
    expect(view()).toBe('ask')
    openCookieSettings()
    expect(view()).toBe('manage')
    leavePreferences()
    expect(view()).toBe('shut')
    // Not in the preferences: Escape's press changes nothing.
    askIfNeeded()
    leavePreferences()
    expect(view()).toBe('ask')
    expect(written).toEqual([])
  })

  it('any of the three saves puts it away', () => {
    browser()
    for (const categories of [NOTHING_ALLOWED, EVERYTHING_ALLOWED, { performance: true, advertising: false }]) {
      managePreferences()
      choose(categories)
      expect(view()).toBe('shut')
      expect(consentStore.getState().choice).toMatchObject(categories)
    }
  })
})

describe('the Advertising row', () => {
  it('is shown: the site has a Meta Pixel, in its code and not a setting (W109)', () => {
    vi.stubEnv('NEXT_PUBLIC_META_PIXEL_ID', '')
    expect(hasAdvertising()).toBe(true)
    expect(['', ' ', 'soon', '1232994682245352'].map((id) => hasAdvertising(id))).toEqual([false, false, false, true])
    expect(choiceValue(choiceOf(EVERYTHING_ALLOWED, NOW))).toContain('advertising=1')
  })
})

describe('a "Cookie settings" link', () => {
  const link = { destination: 'cookieSettings', document: null, url: null, sectionId: null }

  it('is a destination an editor can pick, with nothing more to fill, and the site reads it', () => {
    const studio = readFileSync(path.resolve(__dirname, '../../../studio/schemaTypes/objects/linkTo.ts'), 'utf8')
    expect(studio).toContain("{ title: 'Cookie settings (opens the preferences panel)', value: 'cookieSettings' },")
    expect(checkLinkSet({ destination: link.destination })).toBe(true)
    for (const part of ['page', 'event', 'external'] as const) expect(checkLinkPart(part, undefined, { destination: link.destination })).toBe(true)
    expect(linkHref(linkSchema.parse(link))).toBe('#cookie-settings')
  })

  it('is opened where every link of the site is drawn, before an address that names a place on the page', () => {
    const source = readFileSync(path.resolve(__dirname, '../../components/ui/SiteLink.tsx'), 'utf8')
    expect(source).toContain('openCookieSettings()')
    expect(source.indexOf('href === COOKIE_SETTINGS_ADDRESS')).toBeGreaterThan(0)
    expect(source.indexOf('href === COOKIE_SETTINGS_ADDRESS')).toBeLessThan(source.indexOf('if (isSectionAddress(href))'))
  })
})

// Safari keeps a cookie written by a page's script for 7 days at most, whatever it asks for; one the server sets lasts as
// long as it says. So the server sends the choice back, as it is, with what is left of its 12 months, as a page loads.
describe('the choice outlives a browser that shortens it', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://paddock-test.supabase.co')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-test')
  })
  const load = async (value: string, headers: Record<string, string> = { 'sec-fetch-dest': 'document' }, address = 'https://paddock.test/shop') =>
    (await middleware(new NextRequest(address, { headers: { ...headers, cookie: `a=1; ${COOKIE_CHOICE}=${value}` } }))).headers.getSetCookie()

  it('a page load sends it back unchanged, for what is left of its 12 months', async () => {
    const choice = choiceOf({ performance: true, advertising: false }, at('2026-12-01T00:00:00.000Z'))
    const left = secondsLeft(choice, NOW)
    expect(left).toBeLessThan(365 * 86_400)
    expect(await load(choiceValue(choice))).toEqual([`${COOKIE_CHOICE}=${choiceValue(choice)}; Path=/; Max-Age=${left}; SameSite=Lax; Secure`])
  })

  it('no other request does, and a choice that no longer stands is left to run out', async () => {
    const value = choiceValue(choiceOf(EVERYTHING_ALLOWED, NOW))
    expect(await load(value, { 'sec-fetch-dest': 'empty' })).toEqual([])
    expect(await load(value, {})).toEqual([])
    expect(await load(value, { 'sec-fetch-dest': 'document' }, 'https://paddock.test/api/v1/staff/whoami')).toEqual([])
    expect(await load(choiceValue(choiceOf(EVERYTHING_ALLOWED, at('2025-01-01T00:00:00.000Z'))))).toEqual([])
    expect(await load('v=1&at=now&performance=1&advertising=1')).toEqual([])
  })
})

describe('the banner in the frame', () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, '../..', file), 'utf8')

  // W111, item 8 (Wayne, 17 Dec): it was under every popup and inert with the page. Now nothing lies over it
  // (lib/design/layers.test.ts), and it can be used whatever is open.
  it('is in every page, straight after "Skip to content", over everything and never made inert by a popup', () => {
    expect(read('components/frame/FrameShell.tsx')).toMatch(/<SkipLink \/>\s*\{\/\*[^*]*\*\/\}\s*<CookieBanner privacyHref=\{content\.legalPages\.privacy\} theme=\{content\.cookieBannerTheme\} \/>\s*<Header /)
    const banner = read('components/frame/CookieBanner.tsx')
    expect(banner).toMatch(/frame-fixed-cookies fixed inset-x-16 bottom-16 z-50 /)
    expect(banner).toContain('data-over-popups=""')
    expect(banner).not.toMatch(/data-behind-popups=|data-frame-popup=/)
    expect(read('components/ui/usePopup.ts')).toContain("beside.hasAttribute('data-over-popups')")
  })

  it("slides with the booking panel's own time and curve", () => {
    const booking = read('components/modules/booking/BookingPanel.tsx')
    expect(booking).toContain("const OPENING = 'duration-long'")
    expect(booking).toMatch(/ease-smooth md:pt-80 \$\{open \? `visible translate-y-0 transition-\[translate\]/)
    expect(read('components/frame/CookieBanner.tsx')).toMatch(/duration-long ease-smooth [^`]*\$\{\s*open \? 'visible translate-y-0 transition-\[translate\]' : 'invisible translate-y-\[calc\(100%_\+_var\(--spacing-16\)\)\] transition-\[translate,visibility\]'/)
  })
})
