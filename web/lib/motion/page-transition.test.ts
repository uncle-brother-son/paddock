import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BOOK_ADDRESS, isBookAddress, linkHref } from '@/lib/sanity/links'

import { ACCOUNT_MENU, ACCOUNT_MENU_LEAVES, ACCOUNT_PAGE, animatesHistoryStep, arriveInPlace, hashId, INFO_MENU, INFO_MENU_LEAVES, INFO_PAGE, isWhollyInWindow, keepAcrossPages, menuPagesBetween, PAGE_AT_ONCE, PAGE_AT_ONCE_TYPES, PAGE_IN, PAGE_IN_ABOVE, PAGE_KEEPS, PAGE_LEAVING, PAGE_OUT, PAGE_OUT_SURFACES, PAGE_SURFACE, PAGE_TRANSITION, PAGE_TRANSITION_TYPES, pageOf, settleKeptAcrossPages, takeArrivalInPlace } from './page-transition'
import { DURATION_LONG, DURATION_SHORT } from './tokens'

// Brief W73b, item 5 (WQ20), and W78a (WQ67, WQ68): the page transition is on every link from page to page inside
// the site and on the browser's Back and Forward, takes the long duration with the smooth curve, and is an instant
// swap for reduced motion and a colour swatch. The movement itself is watched in a browser
// (components/frame/PageTransition.stories.tsx, and the built site for each report).

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(path.join(WEB, dir)).flatMap((name) => {
    const file = `${dir}/${name}`
    if (statSync(path.join(WEB, file)).isDirectory()) return name === 'api' ? [] : sourceFilesUnder(file)
    return /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [file] : []
  })
}

describe('every link inside the site carries the page transition', () => {
  const files = ['app', 'components', 'features'].flatMap((folder) => {
    try {
      return sourceFilesUnder(folder)
    } catch {
      return []
    }
  })

  it("SiteLink is the one place that uses Next's <Link>, and it passes the transition's type", () => {
    expect(files.length).toBeGreaterThan(20)
    expect(files.filter((file) => /from ['"]next\/link['"]/.test(read(file)))).toEqual(['components/ui/SiteLink.tsx'])
    // W78a (WQ68): every navigation a link makes says which it is. One with no type at all is Back or Forward.
    // W78b (WQ52): Next puts the window at the new page's top itself, but for the link that asks for no transition.
    expect(read('components/ui/SiteLink.tsx')).toContain("<Link href={href} prefetch={isBuiltAddress(href) ? 'auto' : false} scroll={transition} transitionTypes={transition ? PAGE_TRANSITION_TYPES : PAGE_AT_ONCE_TYPES} onClick={click} {...tab} {...rest}>")
    // W93c: the address it is given is read as the site follows it (lib/routes/outside.ts); `href` below is that one.
    expect(read('components/ui/SiteLink.tsx')).toContain('export function SiteLink({ href: given, newTab = false, transition = true, about = null, onClick, children, ...rest }: SiteLinkProps) {')
    expect(PAGE_TRANSITION_TYPES).toEqual([PAGE_TRANSITION])
    expect(PAGE_AT_ONCE_TYPES).toEqual([PAGE_AT_ONCE])
    expect(PAGE_AT_ONCE).not.toBe(PAGE_TRANSITION)
  })

  // W74c, W78b (WQ52, as amended again): a product's colour swatch goes to that colour's page where this one stands.
  // It is the one link that asks for no transition; a plain press of it says its page arrives in place.
  it('only a colour swatch goes without it, and its page arrives in place', () => {
    const without = files.filter((file) => /transition=\{false\}/.test(read(file)))
    expect(without).toEqual(['components/components/shop/ColourField.tsx'])
    const swatches = read('components/components/shop/ColourField.tsx')
    expect(swatches.match(/transition=\{false\}/g)).toHaveLength(1)
    expect(swatches).toMatch(/<SiteLink\s+href=\{colour\.href\}\s+transition=\{false\}\s+data-shop="swatch"/)
    // The link itself says so, after the caller's own click, and never for a press meant for a new tab or window.
    const link = read('components/ui/SiteLink.tsx')
    expect(link).toMatch(/onClick\?\.\(event\)\s+if \(event\.defaultPrevented \|\| newTab \|\| !isPlainClick\(event\)\) return\s+\/\/[^\n]*\n\s+if \(!transition\) arriveInPlace\(pathOf\(href\)\)/)
    expect(link).toContain('const pathOf = (href: string): string => href.split(/[?#]/)[0] ?? href')
  })

  it('what a link says of the page it leads to is kept for that page only, and once', () => {
    expect(takeArrivalInPlace('/shop/t-shirt-black')).toBe(false)
    arriveInPlace('/shop/t-shirt-black')
    expect(takeArrivalInPlace('/shop/t-shirt-black')).toBe(true)
    expect(takeArrivalInPlace('/shop/t-shirt-black')).toBe(false)
    // Pressed, but another page arrived (the link was opened elsewhere, or another link was pressed since): dropped.
    arriveInPlace('/shop/t-shirt-black')
    expect(takeArrivalInPlace('/shop')).toBe(false)
    expect(takeArrivalInPlace('/shop/t-shirt-black')).toBe(false)
  })

  // W73b Level 3 (Wayne, 24 Nov): a link can go to the booking panel. The panel opens over the page the visitor is
  // on, so every link to it asks useFramePanels first, in the one place links are made; the link is followed only
  // while there is no panel to open (W77: outside the frame, as in a story of one component).
  it('SiteLink is also the one place a link to the booking panel (/book) asks for the panel first', () => {
    expect(BOOK_ADDRESS).toBe('/book')
    expect([isBookAddress('/book'), isBookAddress('/book?date=2026-12-01&type=public'), isBookAddress('/booking'), isBookAddress('/shop'), isBookAddress('/')]).toEqual([true, true, false, false, false])
    const link = read('components/ui/SiteLink.tsx')
    // The caller's own click first (the menu shuts), then the panel; a click meant for a new tab is the browser's.
    expect(link).toMatch(/onClick\?\.\(event\)\s+if \(event\.defaultPrevented \|\| newTab \|\| !isPlainClick\(event\)\) return\s+[\s\S]*?\n\s+if \(isBookAddress\(href\) && panels\.open\('book', bookViewOf\(href\)\)\) event\.preventDefault\(\)\n  \}/)
    // Nothing else asks for the booking panel by itself: the header's Book and a hero's button are plain links to it.
    const asking = files.filter((file) => /open\('book'/.test(read(file)))
    expect(asking).toEqual(['components/ui/SiteLink.tsx'])
    expect(read('components/frame/Header.tsx')).toContain('<FrameLink href={BOOK_ADDRESS}>')
    expect(linkHref({ destination: 'book', document: null, url: null, sectionId: null })).toBe(BOOK_ADDRESS)
  })

  it('nothing moves a visitor to another page by script without it', () => {
    // A router.push or router.replace has to pass { transitionTypes: PAGE_TRANSITION_TYPES }: none exists yet.
    const pushes = files.flatMap((file) => read(file).split('\n').filter((line) => /\brouter\.(push|replace)\(/.test(line) && !line.includes('transitionTypes')))
    expect(pushes).toEqual([])
  })
})

describe('what is animated, and when', () => {
  const component = read('components/frame/PageTransition.tsx')

  it('main and the footer together are the page; the header is outside it and stays', () => {
    const shell = read('components/frame/FrameShell.tsx')
    // W90a: the footer is the page's own (FooterForPage picks the checkout's or the site's by the address), still after main.
    expect(shell).toMatch(/<Header [\s\S]*?\/>\s*<PageTransition>\s*<main id="main"[\s\S]*<\/main>\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<FooterForPage[\s\S]*?<Footer [^>]*\/>\}[\s\S]*?<Footer [^>]*\/>\}\s*\/>\s*<\/PageTransition>/)
  })

  it('the page is keyed by the address\'s path, so a new path is one page leaving and another coming', () => {
    expect(component).toContain('<PageTransitionView page={pageOf(usePathname())}>')
    expect(component).toContain('<ViewTransition key={page} enter={ENTER} exit={EXIT} default="none">')
  })

  // W77 (WQ64): /book is the home page with the booking panel open over it. Closing the panel there changes the address
  // to / where the page stands: the same page, so nothing leaves, nothing comes and the page is not drawn again.
  it('/book counts as the home page\'s own path; every other path is its own page', () => {
    expect([pageOf('/book'), pageOf('/'), pageOf('/shop'), pageOf('/booking'), pageOf('/book/x')]).toEqual(['/', '/', '/shop', '/booking', '/book/x'])
    // Back from the panel's own history step stays on the page: it is not noted as an arrival by history.
    expect(component).toContain('byHistory.current = pageOf(window.location.pathname) !== arrived.current')
  })

  // W78a (WQ68, amends WQ22): Back and Forward carry no type, and are animated as a link is. Only the navigation
  // that says "at once" (WQ52: a colour swatch) swaps the page with no animation.
  it('a link and a navigation with no type (Back, Forward) are animated; only one that says "at once" is not', () => {
    expect(component).toContain("const ENTER = { [PAGE_TRANSITION]: PAGE_IN, [PAGE_AT_ONCE]: 'none', default: PAGE_IN }")
    expect(component).toContain("const EXIT = { [PAGE_TRANSITION]: PAGE_OUT, [PAGE_AT_ONCE]: 'none', default: PAGE_OUT }")
  })

  // React draws a history step at once, inside the browser's popstate event, and starts no view transition there
  // (seen on the site: briefs/W78a-logs/back-forward-dev-chromium-1.log in the staff app's repo). So a step to
  // another page is intercepted with the Navigation API, its popstate given to Next a task later, and the browser
  // asked to restore the scroll once the new page is in. Watched in a browser: briefs/W78a-logs/tools/back-forward.cjs.
  describe('WQ68: which steps through history the site animates itself', () => {
    const step = (over: Partial<Parameters<typeof animatesHistoryStep>[0]> = {}) => ({ navigationType: 'traverse', canIntercept: true, hasUAVisualTransition: false, destination: { url: 'https://thepaddockwellnessclub.co.uk/shop' }, ...over })

    it('Back or Forward to another page of this document', () => {
      expect(animatesHistoryStep(step(), '/', false)).toBe(true)
      expect(animatesHistoryStep(step({ destination: { url: 'https://thepaddockwellnessclub.co.uk/shop/t-shirt?x=1#top' } }), '/shop', false)).toBe(true)
    })

    it('never a link, a step that stays on the page, one the browser can\'t hand over, one it animated itself, or with reduced motion', () => {
      expect(animatesHistoryStep(step({ navigationType: 'push' }), '/', false)).toBe(false)
      expect(animatesHistoryStep(step({ navigationType: 'replace' }), '/', false)).toBe(false)
      // The same page: a list's category or sort, and the booking panel's own step (W77: /book is the home page's).
      expect(animatesHistoryStep(step({ destination: { url: 'https://thepaddockwellnessclub.co.uk/shop?category=tops' } }), '/shop', false)).toBe(false)
      expect(animatesHistoryStep(step({ destination: { url: 'https://thepaddockwellnessclub.co.uk/book' } }), '/', false)).toBe(false)
      // Another document (the entry is from before a reload, or another site): the browser loads it.
      expect(animatesHistoryStep(step({ canIntercept: false }), '/', false)).toBe(false)
      // A phone's swipe that the browser drew itself is not followed by a second animation.
      expect(animatesHistoryStep(step({ hasUAVisualTransition: true }), '/', false)).toBe(false)
      expect(animatesHistoryStep(step(), '/', true)).toBe(false)
      expect(animatesHistoryStep(step({ destination: { url: 'not an address' } }), '/', false)).toBe(false)
    })

    it('the step is intercepted with its scrolling and focus kept back, and only where the browser has the Navigation API', () => {
      expect(component).toContain("stepEvent.intercept({ scroll: 'manual', focusReset: 'manual', handler: () => arrival })")
      expect(component).toContain('const navigation = navigationOf(window)')
      expect(component).toMatch(/navigation\?\.addEventListener\('navigate', holdStep\)\s+if \(navigation\) window\.addEventListener\('popstate', holdPopstate, true\)/)
      // Next's own note on the entry it arrived at is not a new step.
      expect(component).toMatch(/if \(stepEvent\.navigationType === 'replace'\) return\s+[\s\S]*?step\.current\?\.release\(\)/)
    })

    it('its popstate is kept from Next and given to it again in a task of its own, with the same state', () => {
      expect(component).toMatch(/if \(!step\.current \|\| again\.has\(event\)\) return\s+event\.stopImmediatePropagation\(\)\s+const \{ state \} = event\s+setTimeout\(\(\) => \{\s+const replay = new PopStateEvent\('popstate', \{ state \}\)\s+again\.add\(replay\)\s+window\.dispatchEvent\(replay\)\s+\}\)/)
    })

    it('the browser restores the scroll itself once the new page is in, before the place is read, and the step is over', () => {
      expect(component).toMatch(/const held = step\.current\s+step\.current = null\s+if \(held && byHistory\.current\) \{\s+try \{\s+held\.scroll\(\)\s+\} catch \{[\s\S]*?\}\s+\}\s+held\?\.release\(\)\s+[\s\S]*?byHistory\.current \|\| inPlace \? window\.scrollY : 0/)
    })

    // W97: until then Lenis cut the place down to the last page's height, and Back came to rest near the top. What it
    // does is watched in components/frame/PageReturns.stories.tsx (Frame/Back to a page).
    it('W97: the place of each entry is noted as it is left, by its key, and the window is put there on coming back', () => {
      expect(component).toMatch(/if \(stepEvent\.navigationType === 'replace'\) return\s+(?:\/\/[^\n]*\s+)+const leaving = navigation\?\.currentEntry\?\.key\s+if \(leaving\) leftAt\.current\.set\(leaving, window\.scrollY\)/)
      expect(component).toContain('const place = byHistory.current && entry ? (leftAt.current.get(entry) ?? null) : null')
      // Lenis measures the new page before it is given a place on it.
      expect(component).toMatch(/lenis\.resize\(\)\s+lenis\.scrollTo\(place, \{ immediate: true, force: true \}\)/)
    })
  })

  it('on arriving: the top of the new page (Lenis told), and focus on its h1, or main', () => {
    expect(component).toContain('const top = place !== null ? Math.min(place, furthest()) : byHistory.current || inPlace ? window.scrollY : 0')
    expect(component).toMatch(/byHistory\.current = false\s+putWindowAt\(top, lenis\)/)
    expect(component).toContain('const toHeading = () => (heading ?? main)?.focus({ preventScroll: true })')
    expect(component).toMatch(/if \(!inPlace\) toHeading\(\)\n  \}, \[page, lenis\]\)/)
  })

  // W78b (WQ52, as amended again; it was "from the top at once, focus on the swatch" in W74c). Watched in a browser:
  // components/frame/PageTransition.stories.tsx (In Place), and the site for the report
  // (briefs/W78b-logs/tools/swatch-scroll.cjs in the staff app's repo).
  it('WQ52: a page that arrives in place stays where the window is, scrolls to its top by itself, and only then gives its heading focus', () => {
    // Asked for every arrival, so it is never left for a later page; Back and Forward never arrive in place.
    expect(component).toMatch(/const saidInPlace = takeArrivalInPlace\(page\)\s+const inPlace = saidInPlace && !byHistory\.current\s/)
    expect(component).toMatch(/forgetScroll\.current\(\)\s+\/\/[^\n]*\n[^\n]*\n\s+if \(inPlace\) forgetScroll\.current = scrollToTop\(lenis, toHeading\)/)
    // Lenis takes the long duration and the smooth curve from the tokens, and says when it has arrived; a wheel or a
    // touch that takes the scroll over ends it too. With reduced motion (no Lenis) it jumps, and focus goes at once.
    expect(component).toContain('lenis.scrollTo(0, { duration: DURATION_LONG, easing: EASE_SMOOTH, force: true, onComplete: end })')
    expect(component).toMatch(/if \(!lenis\) \{\s+window\.scrollTo\(0, 0\)\s+then\(\)\s+return NOTHING_TO_FORGET\s+\}/)
    expect(component).toMatch(/window\.addEventListener\('wheel', end, \{ capture: true, passive: true \}\)\s+window\.addEventListener\('touchmove', end, \{ capture: true, passive: true \}\)/)
  })

  // W75 (WQ60): a link to /exclusive-hire#events ("All Events", until W95 gave the list a page). The page arrives at its top as every page does, and
  // scrolls to the list once the page transition has ended. Watched in a browser on the built site for the report.
  it('WQ60: a link that names a place on the new page scrolls there after the page transition, smoothly with Lenis; Back and Forward never', () => {
    expect([hashId('#events'), hashId('events'), hashId('#caf%C3%A9'), hashId(''), hashId('#'), hashId('#%E0%A4%A')]).toEqual(['events', 'events', 'café', null, null, null])
    // The place is read before the page is put at its top, and never for Back or Forward.
    expect(component).toMatch(/const placeId = byHistory\.current \? null : hashId\(window\.location\.hash\)\s+byHistory\.current = false\s+putWindowAt\(top, lenis\)\s+const named = placeId \? document\.getElementById\(placeId\) : null\s+if \(named\) scrollToPlace\(named, lenis\)/)
    // After the transition, whether it ended by itself or was cut short; with no transition, at once.
    expect(component).toMatch(/const running = runningTransition\(\)\s+if \(running\) running\.finished\.then\(go, go\)\s+else go\(\)/)
    // Lenis takes the long duration and the smooth curve from the tokens; with reduced motion (no Lenis) it jumps.
    expect(component).toMatch(/if \(lenis\) lenis\.scrollTo\(place, \{ duration: DURATION_LONG, easing: EASE_SMOOTH \}\)\s+else place\.scrollIntoView\(\)/)
  })
})

describe('the movement, in the stylesheet', () => {
  const css = read('app/globals.css')

  it('the page going and the page coming each take the long duration with the smooth curve', () => {
    expect(css).toContain(`::view-transition-old(.${PAGE_OUT}) {\n  animation: page-out var(--duration-long) var(--ease-smooth) both;\n}`)
    expect(css).toContain(`::view-transition-new(.${PAGE_IN}) {\n  animation: page-in var(--duration-long) var(--ease-smooth) both;\n  clip-path: inset(var(--page-in-above, 0px) 0 0 0);\n}`)
  })

  const transitionRules = css.slice(css.indexOf('::view-transition-old(.page-out)'), css.indexOf('@utility duration-short')).replace(/\/\*[\s\S]*?\*\//g, '')

  it('WQ67: the content of the page going drifts up a fifth of the window and fades to 40%; the page coming slides up from below the window, with no mask, and never fades', () => {
    expect(css).toMatch(/@keyframes page-out \{\s*to \{\s*opacity: 0\.4;\s*translate: 0 -20vh;\s*\}\s*\}/)
    const pageIn = /@keyframes page-in \{[\s\S]*?\n\}/.exec(css)?.[0] ?? ''
    expect(pageIn).toMatch(/@keyframes page-in \{\s*from \{\s*translate: 0 100vh;\s*\}\s*to \{\s*translate: 0 0;\s*\}\s*\}/)
    expect(pageIn).not.toMatch(/opacity|clip-path|mask/)
    // Nothing in a view transition animates a clip or a mask: the one clip there is stands still (next test).
    expect(transitionRules.replace(/\s+/g, ' ').match(/clip-path: [^;]+;/g)).toEqual(['clip-path: inset(var(--page-in-above, 0px) 0 0 0);'])
    expect(transitionRules).not.toMatch(/mask/)
    // The opacities in a view transition are the page going's, and (W90c8, WQ171) the fade out and the fade in
    // between two info pages (tested below): nothing else there fades.
    expect(transitionRules).toContain('@keyframes page-out')
    expect(transitionRules).toContain('::view-transition-new(frame-menu)')
    expect(transitionRules.match(/opacity/g)).toHaveLength(3)
    expect(transitionRules.match(/@keyframes page-fade-(out|in) \{[^}]*opacity/g)).toEqual(['@keyframes page-fade-out {\n  to {\n    opacity', '@keyframes page-fade-in {\n  from {\n    opacity'])
  })

  // After Back or Forward the new page arrives where it was left, so part of it lies above the window. The browser's
  // picture is the whole page, a window's height down: that part would pass through the window on the way up.
  it('WQ68: what of the page coming lies above the window is not drawn while it moves; a link arrives with none', () => {
    expect(PAGE_IN_ABOVE).toBe('--page-in-above')
    // Written once the browser has put the window where the entry was left, and before the new page is pictured.
    expect(read('components/frame/PageTransition.tsx')).toMatch(/held\?\.release\(\)\s+[\s\S]*?const top = [^\n]*byHistory\.current \|\| inPlace \? window\.scrollY : 0\s+document\.documentElement\.style\.setProperty\(PAGE_IN_ABOVE, `\$\{top\}px`\)/)
  })

  // W74d (WQ57): each page's background stays solid and still. Watched in a browser: the Frame / Page transition
  // stories, and the built site's pixels (briefs/W74d-logs/tools/page-transition.cjs in the staff app's repo).
  it('WQ57: the page coming has a solid background of its own, so it covers the page going where it has come in', () => {
    const component = read('components/frame/PageTransition.tsx')
    expect(component).toContain('<div key={page} data-page-transition="" className="flex flex-1 flex-col bg-surface-primary">')
    // The same colour as the window behind it, so a page at rest looks as it did.
    expect(css).toMatch(/\nbody \{\s*background-color: var\(--color-surface-primary\);/)
  })

  it('WQ57: the backgrounds of the page going are out of its picture and drawn behind it, still', () => {
    // Behind the picture: the page's own surface, and each section's where it stood. No animation is given to it.
    expect(transitionRules).toMatch(/::view-transition-group\(\.page-out\) \{\s*background: var\(--page-out-surfaces, none\);\s*background-color: var\(--color-surface-primary\);\s*\}/)
    expect(PAGE_OUT_SURFACES).toBe('--page-out-surfaces')
    // Out of the page from the moment it is about to be left, and on the element it stands in until it has gone.
    expect([PAGE_LEAVING, PAGE_SURFACE]).toEqual(['data-page-leaving', 'data-page-surface'])
    expect(transitionRules).toMatch(/\[data-page-leaving\],\s*\[data-page-leaving\] \[data-page-surface\] \{\s*background-color: transparent;\s*transition: none;\s*\}/)
    expect(transitionRules).toMatch(/\[data-page-stage\]:has\(> \[data-page-leaving\]\) \{\s*background: var\(--page-out-surfaces, none\);\s*\}/)
  })

  it('WQ57: the page about to be left is told so before React changes the document, which is before the browser pictures it', () => {
    const component = read('components/frame/PageTransition.tsx')
    // (W90c5, WQ167: and, at the same moment, whether the info pages' menu stays in place: its own tests are below.)
    expect(component).toMatch(/override getSnapshotBeforeUpdate\(before: \{ page: string \}\): null \{\s*const leaving = before\.page === this\.props\.page \? null : this\.stage\.current\?\.querySelector<HTMLElement>\(':scope > \[data-page-transition\]'\)\s*if \(leaving\) leavePage\(leaving\)\s*\/\/[^\n]*\n\s*if \(leaving\) keepAcrossPages\(leaving, before\.page, this\.props\.page\)\s*return null\s*\}/)
    expect(component).toContain('<div ref={this.stage} data-page-stage="" className="flex flex-1 flex-col">')
    // The stage is round the page whether or not this React has <ViewTransition>.
    expect(component).toContain('if (!ViewTransition) return <PageStage page={page}>{content}</PageStage>')
    expect(component).toMatch(/<PageStage page=\{page\}>\s*<ViewTransition key=\{page\} enter=\{ENTER\} exit=\{EXIT\} default="none">\s*\{content\}\s*<\/ViewTransition>\s*<\/PageStage>/)
    // leavePage reads the page once: a second call would read it with its backgrounds already out.
    expect(read('lib/motion/page-transition.ts')).toMatch(/export function leavePage\(page: HTMLElement\): void \{\s*if \(page\.hasAttribute\(PAGE_LEAVING\)\) return/)
  })

  it('the header, the menu and (W88, WQ125) the bag are layers of their own above the two pages, shown live', () => {
    expect(css).toMatch(/@utility frame-fixed-header \{\s*view-transition-name: frame-header;\s*\}/)
    expect(css).toMatch(/@utility frame-fixed-bag \{\s*view-transition-name: frame-bag;\s*\}/)
    // W106: and the cookie banner.
    expect(css).toMatch(/@utility frame-fixed-cookies \{\s*view-transition-name: frame-cookies;\s*\}/)
    expect(read('components/frame/CookieBanner.tsx')).toContain('frame-fixed-cookies fixed ')
    // W111, item 8: over the menu and the bag as a page changes too.
    expect(css).toMatch(/::view-transition-group\(frame-cookies\) \{\s*z-index: 2;\s*\}/)
    expect(css).toMatch(/::view-transition-group\(frame-header\),\s*::view-transition-group\(frame-cookies\),\s*::view-transition-group\(frame-menu\),\s*::view-transition-group\(frame-bag\) \{\s*animation: none;\s*z-index: 1;\s*\}/)
    expect(read('components/frame/Header.tsx')).toContain('frame-fixed-header fixed inset-x-0 top-0 z-10')
    expect(read('components/frame/Menu.tsx')).toContain('frame-fixed-menu fixed inset-x-0 top-0 z-30')
    expect(read('components/modules/bag/BagDrawer.tsx')).toContain('frame-fixed-bag fixed inset-12 z-30')
  })

  // W74c, found on the real pages: with the window itself (the root) left in, the browser kept a picture of the whole
  // old page on every navigation and faded it out over the new one in a quarter of a second of its own, even on a
  // navigation that carries no page transition. Watched in a browser: briefs/W74c-logs/tools/real-site.cjs.
  it('the window itself is never a picture: a navigation with no page transition (a colour swatch) swaps at once', () => {
    expect(css).toMatch(/\n:root \{\s*view-transition-name: none;\s*\}/)
    // Only the two pages, the header, the menu and the bag have a place in a view transition; and (W90c5, WQ167) the
    // info pages' menu, between two info pages only; and (W92e3, WQ207) the account's menu, between two account pages.
    const named = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/view-transition-name: ([a-z-]+);/g)].map(([, name]) => name).sort()
    expect(named).toEqual(['account-menu', 'frame-bag', 'frame-cookies', 'frame-header', 'frame-menu', 'info-menu', 'none'])
  })

  // W90c5 (WQ167): from one info page to another the info pages' menu stays where it is, and only the rest of the
  // page takes the page transition; to or from any other page the whole page does. Watched in a browser: the Info /
  // Moving between info pages stories, and the site (briefs/W90c5-logs/tools/info-transition.cjs in the staff app's repo).
  describe('WQ167: between two info pages the info menu stays where it is', () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')
    // The menu each set of pages draws: the info pages' (components/info/InfoMenu.tsx) and (W92e3) the account's
    // (components/modules/account/AccountNav.tsx). Checked against the components below.
    const INFO_MENU_DRAWN = '[data-info="menu"]'
    const ACCOUNT_NAV_DRAWN = '[data-account="nav"]'

    it('only a change from one info page to another keeps it: a menu link, a footer link, Back and Forward alike', () => {
      // W92e3 (WQ207): the rule is MENU_PAGES's now (the account's pages beside the info pages'); for these, as it was.
      const keeps = (from: string, to: string) => menuPagesBetween(from, to)?.kept ?? null
      expect(keeps('/info/terms-and-conditions', '/info/privacy-policy')).toBe(INFO_MENU)
      expect(keeps('/info/privacy-policy', '/info/terms-and-conditions')).toBe(INFO_MENU)
      // To or from any other page: the home page, a content page, the shop, the checkout; (W92e3) the account.
      expect([keeps('/info/privacy-policy', '/'), keeps('/', '/info/privacy-policy'), keeps('/info/privacy-policy', '/shop'), keeps('/exclusive-hire', '/info/terms-and-conditions'), keeps('/checkout', '/info/health-and-safety'), keeps('/info/privacy-policy', '/account'), keeps('/account/bookings', '/info/terms-and-conditions')]).toEqual([null, null, null, null, null, null, null])
      // Neither is an info page; and an address that only looks like one.
      expect([keeps('/', '/shop'), keeps('/info', '/info/privacy-policy'), keeps('/info/privacy-policy', '/info/privacy-policy/more'), keeps('/information/a', '/info/b')]).toEqual([null, null, null, null])
      // The same page is no change of page.
      expect(keeps('/info/privacy-policy', '/info/privacy-policy')).toBe(null)
    })

    // It can only stay where it is seen: on the page being left, and on the page coming in.
    it('and only a menu that is wholly in the window: one out of sight, or partly, goes with its page', () => {
      // A desktop's menu at rest (340 to 471 of 900) and stuck (180 to 311); a phone's Select under the header.
      expect([isWhollyInWindow({ top: 340, bottom: 471 }, 900), isWhollyInWindow({ top: 180, bottom: 311 }, 900), isWhollyInWindow({ top: 73, bottom: 115 }, 844), isWhollyInWindow({ top: 0, bottom: 900 }, 900)]).toEqual([true, true, true, true])
      // Gone up with the end of its row or with a phone's page; half gone; below the foot of a short window.
      expect([isWhollyInWindow({ top: -381, bottom: -250 }, 900), isWhollyInWindow({ top: -1786, bottom: -1744 }, 844), isWhollyInWindow({ top: -40, bottom: 91 }, 900), isWhollyInWindow({ top: 340, bottom: 471 }, 400)]).toEqual([false, false, false, false])
    })

    it('<html> says so just before the page is left, from the two addresses and the menu of the page being left', () => {
      const rule = read('lib/motion/page-transition.ts')
      // W90c9 (WQ172): between two info pages something is always said: the menu kept, or (out of the window) the fade alone.
      expect(rule).toMatch(/export function keepAcrossPages\(leaving: HTMLElement, from: string, to: string\): void \{\s*const root = document\.documentElement\s*const pages = menuPagesBetween\(from, to\)\s*if \(!pages\) root\.removeAttribute\(PAGE_KEEPS\)\s*else root\.setAttribute\(PAGE_KEEPS, menuInWindow\(leaving\.querySelector\(pages\.menu\)\) \? pages\.kept : pages\.fades\)\s*\}/)
      expect(rule).toContain('const menuInWindow = (menu: Element | null): boolean => menu !== null && isWhollyInWindow(menu.getBoundingClientRect(), document.documentElement.clientHeight)')
      // W92e3 (WQ207): the info pages' row is what the rule held for them before: their menu and their three words.
      expect(rule).toContain(`{ has: isInfoPagePath, menu: '[data-info="menu"]', kept: INFO_MENU, leaves: INFO_MENU_LEAVES, fades: INFO_PAGE },`)
      expect([PAGE_KEEPS, INFO_MENU, INFO_MENU_LEAVES, INFO_PAGE]).toEqual(['data-page-keeps', 'info-menu', 'info-menu-leaves', 'info-page'])
      // Said where the page is told it is leaving: before React changes the document, so before the browser pictures it.
      const stageCode = read('components/frame/PageTransition.tsx')
      expect(stageCode).toMatch(/if \(leaving\) leavePage\(leaving\)\s*\/\/[^\n]*\n\s*if \(leaving\) keepAcrossPages\(leaving, before\.page, this\.props\.page\)/)
      // Nothing else says it: the rule is in one place.
      expect(stageCode.match(/keepAcrossPages\(/g)).toHaveLength(1)
    })

    // W90c9 (WQ172): what <html> says for each change, run for real against a stand-in window 900px high. A menu that
    // is wholly in it is kept; one out of it, partly out, or missing leaves only the fade; any other page says nothing.
    describe('the truth table: what <html> says for each change', () => {
      afterEach(() => {
        vi.unstubAllGlobals()
      })

      /** `drawn`: the menu the page being left draws (W92e3: the info pages' by default; the account's, AccountNav). */
      const said = (from: string, to: string, menu: { top: number; bottom: number } | null, before: string | null = null, drawn = INFO_MENU_DRAWN): string | null => {
        const attributes = new Map<string, string>(before === null ? [] : [[PAGE_KEEPS, before]])
        const root = { clientHeight: 900, getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => attributes.set(name, value), removeAttribute: (name: string) => attributes.delete(name) }
        vi.stubGlobal('document', { documentElement: root })
        const leaving = { querySelector: (selector: string) => (selector === drawn && menu ? { getBoundingClientRect: () => menu } : null) }
        keepAcrossPages(leaving as unknown as HTMLElement, from, to)
        return root.getAttribute(PAGE_KEEPS)
      }
      const TERMS = '/info/terms-and-conditions'
      const PRIVACY = '/info/privacy-policy'
      const AT_REST = { top: 340, bottom: 471 }
      const STUCK = { top: 180, bottom: 311 }
      const GONE_UP = { top: -381, bottom: -250 }
      const HALF_GONE = { top: -40, bottom: 91 }

      it.each([
        ['info to info, the menu at rest (a menu link)', TERMS, PRIVACY, AT_REST, INFO_MENU],
        ['info to info, the menu stuck (scrolled; a footer link on a short page)', PRIVACY, TERMS, STUCK, INFO_MENU],
        ['info to info, the menu gone up (a footer link at the foot of a long page)', TERMS, PRIVACY, GONE_UP, INFO_PAGE],
        ['info to info, the menu half out of the window', TERMS, PRIVACY, HALF_GONE, INFO_PAGE],
        ['info to info, no menu found', TERMS, PRIVACY, null, INFO_PAGE],
        ['info to another page, the menu at rest', TERMS, '/', AT_REST, null],
        ['info to another page, the menu gone up', TERMS, '/shop', GONE_UP, null],
        ['another page to info', '/', TERMS, null, null],
        ['the same info page', TERMS, TERMS, AT_REST, null],
      ])('%s', (_, from, to, menu, expected) => {
        expect(said(from, to, menu)).toBe(expected)
      })

      it('what the last change said never outlives the next one', () => {
        expect([said(TERMS, '/', AT_REST, INFO_PAGE), said(TERMS, PRIVACY, AT_REST, INFO_PAGE), said(TERMS, PRIVACY, GONE_UP, INFO_MENU), said(TERMS, PRIVACY, GONE_UP, INFO_MENU_LEAVES)]).toEqual([null, INFO_MENU, INFO_PAGE, INFO_PAGE])
        // W92e3: nor what was said between two account pages, or for them after two info pages.
        expect([said(TERMS, PRIVACY, AT_REST, ACCOUNT_MENU), said(TERMS, '/', AT_REST, ACCOUNT_PAGE), said('/account', '/account/orders', AT_REST, INFO_MENU, ACCOUNT_NAV_DRAWN), said('/account', '/', AT_REST, ACCOUNT_MENU_LEAVES, ACCOUNT_NAV_DRAWN)]).toEqual([INFO_MENU, null, ACCOUNT_MENU, null])
      })

      // W92e3 (WQ207): the account's pages, the same rule with the account's menu and words. A desktop's menu is sticky
      // where it rests (160 to 411 of 900; WQ209), so it is in the window wherever the page is scrolled; a phone's Select
      // is under the header (73 to 115; WQ208) until the page is scrolled past it.
      const ACCOUNT_AT_REST = { top: 160, bottom: 411 }
      const SELECT = { top: 73, bottom: 115 }
      const SELECT_GONE_UP = { top: -527, bottom: -485 }
      it.each([
        ['a section in the menu (Dashboard to Bookings)', '/account', '/account/bookings', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['a list to one of its items (a booking\'s page)', '/account/bookings', '/account/bookings/booking-1', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['an item back to its list', '/account/orders/order-10482', '/account/orders', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['Close account (Preferences\') to Preferences', '/account/close', '/account/preferences', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['a phone\'s Select, under the header', '/account', '/account/orders', SELECT, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['a phone scrolled past its Select (a link in the page)', '/account/bookings', '/account/bookings/booking-2', SELECT_GONE_UP, ACCOUNT_NAV_DRAWN, ACCOUNT_PAGE],
        ['no menu on the page being left (signing in; a section not seen, on its way to /account)', '/account/events', '/account', null, ACCOUNT_NAV_DRAWN, ACCOUNT_PAGE],
        ['only the info pages\' menu found: it is not the account\'s', '/account', '/account/orders', ACCOUNT_AT_REST, INFO_MENU_DRAWN, ACCOUNT_PAGE],
        ['the account to the home page (Log out)', '/account', '/', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, null],
        ['the account to an info page', '/account/details', '/info/privacy-policy', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, null],
        ['an info page to the account', '/info/terms-and-conditions', '/account', AT_REST, INFO_MENU_DRAWN, null],
        ['an address that is no section, on its way to /account', '/account/nowhere', '/account', null, ACCOUNT_NAV_DRAWN, null],
        ['the same account page', '/account/orders', '/account/orders', ACCOUNT_AT_REST, ACCOUNT_NAV_DRAWN, null],
      ])('account: %s', (_, from, to, menu, drawn, expected) => {
        expect(said(from, to, menu, null, drawn)).toBe(expected)
      })
    })

    // Run for real against a stand-in window 900px high: once the new page is in, only a menu kept is looked at again.
    describe('once the new page is in: a menu kept stays kept only if the new page\'s is in the window', () => {
      afterEach(() => {
        vi.unstubAllGlobals()
      })

      const settled = (before: string | null, menu: { top: number; bottom: number } | null, drawn: string): string | null => {
        const attributes = new Map<string, string>(before === null ? [] : [[PAGE_KEEPS, before]])
        const root = { clientHeight: 900, getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => attributes.set(name, value), removeAttribute: (name: string) => attributes.delete(name) }
        // Only the page coming in is asked (the one not leaving), and only for the menu its pages draw.
        const arriving = `[data-page-transition]:not([${PAGE_LEAVING}]) ${drawn}`
        vi.stubGlobal('document', { documentElement: root, querySelector: (selector: string) => (selector === arriving && menu ? { getBoundingClientRect: () => menu } : null) })
        settleKeptAcrossPages()
        return root.getAttribute(PAGE_KEEPS)
      }
      const IN = { top: 160, bottom: 411 }
      const OUT = { top: -1786, bottom: -1744 }

      it.each([
        ['the info menu kept, the new page\'s in the window', INFO_MENU, IN, INFO_MENU_DRAWN, INFO_MENU],
        ['the info menu kept, the new page\'s out of it (Back to a page left at its foot)', INFO_MENU, OUT, INFO_MENU_DRAWN, INFO_MENU_LEAVES],
        ['W92e3: the account\'s menu kept, the new page\'s in the window', ACCOUNT_MENU, IN, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU],
        ['W92e3: the account\'s menu kept, the new page\'s out of it', ACCOUNT_MENU, OUT, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU_LEAVES],
        ['W92e3: the account\'s menu kept, no menu on the new page', ACCOUNT_MENU, null, ACCOUNT_NAV_DRAWN, ACCOUNT_MENU_LEAVES],
        ['the fade alone stays as it was said (info)', INFO_PAGE, OUT, INFO_MENU_DRAWN, INFO_PAGE],
        ['the fade alone stays as it was said (account)', ACCOUNT_PAGE, OUT, ACCOUNT_NAV_DRAWN, ACCOUNT_PAGE],
        ['nothing said stays so', null, OUT, ACCOUNT_NAV_DRAWN, null],
      ])('%s', (_, before, menu, drawn, expected) => {
        expect(settled(before, menu, drawn)).toBe(expected)
      })
    })

    it('once the new page is in and the window is where it will be, a menu kept stays kept only if the new page\'s is in the window', () => {
      const rule = read('lib/motion/page-transition.ts')
      // W92e3 (WQ207): for whichever set of pages kept its menu (the truth table above runs it for both).
      expect(rule).toMatch(/export function settleKeptAcrossPages\(\): void \{\s*const root = document\.documentElement\s*const pages = MENU_PAGES\.find\(\(some\) => some\.kept === root\.getAttribute\(PAGE_KEEPS\)\)\s*if \(!pages\) return\s*if \(!menuInWindow\(document\.querySelector\(`\[data-page-transition\]:not\(\[\$\{PAGE_LEAVING\}\]\) \$\{pages\.menu\}`\)\)\) root\.setAttribute\(PAGE_KEEPS, pages\.leaves\)\s*\}/)
      // After the window has been put where this page is seen (a link's top; where Back or Forward left it), in the
      // same moment, which is before the browser pictures the new page.
      const arrival = read('components/frame/PageTransition.tsx')
      expect(arrival).toMatch(/putWindowAt\(top, lenis\)\s+const named = placeId \? document\.getElementById\(placeId\) : null\s+if \(named\) scrollToPlace\(named, lenis\)\s+\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*settleKeptAcrossPages\(\)/)
      expect(arrival.match(/settleKeptAcrossPages\(/g)).toHaveLength(1)
    })

    it('the menu is a layer of its own only while that is said, and the menu is what the info pages draw', () => {
      expect(rules).toMatch(/\[data-page-keeps="info-menu"\] \[data-info="menu"\] \{\s*view-transition-name: info-menu;\s*\}/)
      // Nothing else gives it the name: not the menu itself, not the page.
      expect(rules.match(/view-transition-name: info-menu;/g)).toHaveLength(1)
      expect(read('components/info/InfoMenu.tsx')).toContain('<nav aria-label="Information" data-info="menu">')
      expect(read('components/info/InfoMenu.tsx')).not.toMatch(/view-transition|viewTransition/)
      expect(read('components/info/InfoPageView.tsx')).not.toMatch(/view-transition|viewTransition/)
      // W92e3 (WQ207): the account's the same way, its own name, only while <html> says `account-menu`.
      expect(rules).toMatch(/\[data-page-keeps="account-menu"\] \[data-account="nav"\] \{\s*view-transition-name: account-menu;\s*\}/)
      expect(rules.match(/view-transition-name: account-menu;/g)).toHaveLength(1)
      expect(read('components/modules/account/AccountNav.tsx')).toContain('<nav aria-label="Account" data-account="nav">')
      expect(read('lib/motion/page-transition.ts')).toContain(`{ has: (path) => sectionOf(path) !== null, menu: '[data-account="nav"]', kept: ACCOUNT_MENU, leaves: ACCOUNT_MENU_LEAVES, fades: ACCOUNT_PAGE },`)
      expect([ACCOUNT_MENU, ACCOUNT_MENU_LEAVES, ACCOUNT_PAGE]).toEqual(['account-menu', 'account-menu-leaves', 'account-page'])
      for (const file of ['components/modules/account/AccountNav.tsx', 'components/account/AccountShell.tsx']) expect(read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')).not.toMatch(/view-transition|viewTransition/)
    })

    // W92e3 (WQ207): each rule for the info pages' menu names the account's beside it, with the same declarations, so
    // the info pages' rules are as they were (the selector before the comma is theirs, unchanged).
    const BOTH = (part: string) => new RegExp(`\\[data-page-keeps="info-menu"\\]::view-transition-${part}\\(info-menu\\),\\s*\\[data-page-keeps="account-menu"\\]::view-transition-${part}\\(account-menu\\) \\{`)

    it('its layer is above the two pages, shows the new page\'s menu live, and moves (when it has anywhere to go) with the page transition\'s own duration and curve', () => {
      expect(rules).toMatch(new RegExp(`${BOTH('group').source}\\s*animation-duration: var\\(--duration-long\\);\\s*animation-timing-function: var\\(--ease-smooth\\);\\s*z-index: 1;\\s*\\}`))
      expect(rules).toMatch(new RegExp(`${BOTH('old').source}\\s*display: none;\\s*\\}`))
      expect(rules).toMatch(new RegExp(`${BOTH('new').source}\\s*animation: none;\\s*\\}`))
    })

    it('a menu kept from the page being left, with none in the window to show in its place, goes as its page does (W90c8: fades out with it)', () => {
      expect(rules).toMatch(/\[data-page-keeps="info-menu-leaves"\]::view-transition-old\(info-menu\),\s*\[data-page-keeps="account-menu-leaves"\]::view-transition-old\(account-menu\) \{\s*animation: page-fade-out var\(--duration-short\) var\(--ease-smooth\) both;\s*\}/)
      // Its layer is given nothing else then: no place above the page coming in. (Its other two mentions are the two
      // pages' fades, W90c8 below.) The account's the same.
      expect(rules.match(/\[data-page-keeps="info-menu-leaves"\]::view-transition-[a-z]+\(info-menu\)/g)).toHaveLength(1)
      expect(rules.match(/\[data-page-keeps="info-menu-leaves"\]/g)).toHaveLength(3)
      expect(rules.match(/\[data-page-keeps="account-menu-leaves"\]::view-transition-[a-z]+\(account-menu\)/g)).toHaveLength(1)
      expect(rules.match(/\[data-page-keeps="account-menu-leaves"\]/g)).toHaveLength(3)
    })

    it('W90c9 (WQ172): with the menu out of the window on the page being left it is no layer, and fades with its page', () => {
      // `info-page` gives the menu no name and its layer nothing: its only two mentions are the two pages' fades (below).
      expect(rules.match(/\[data-page-keeps="info-page"\]/g)).toHaveLength(2)
      expect(rules).not.toMatch(/\[data-page-keeps="info-page"\][^{]*(info-menu|data-info)/)
      // W92e3: `account-page` the same for the account's menu.
      expect(rules.match(/\[data-page-keeps="account-page"\]/g)).toHaveLength(2)
      expect(rules).not.toMatch(/\[data-page-keeps="account-page"\][^{]*(account-menu|data-account)/)
      // Once the new page is in, only a menu kept is looked at again: the fade alone stays as it was said (the
      // truth table above: `info-page` and `account-page` stay).
      expect(read('lib/motion/page-transition.ts')).toContain('const pages = MENU_PAGES.find((some) => some.kept === root.getAttribute(PAGE_KEEPS))')
    })
  })

  // W90c8 (WQ171): between two info pages the title and the content (and the footer, which is the page's) fade out over
  // the short duration, then the new ones fade in over the short duration, with the smooth curve and no movement. To or
  // from any other page the page transition is as it was. Watched in a browser: the Info / Moving between info pages
  // stories, and the site (briefs/W90c8-logs/ in the staff app's repo).
  describe('WQ171: between two info pages the page fades out, then the new one fades in, and neither moves', () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')
    const ruleFor = (selector: RegExp) => new RegExp(`${selector.source} \\{([^}]*)\\}`).exec(rules)?.[1]?.replace(/\s+/g, ' ').trim()

    // W90c9 (WQ172): and `info-page`, the third: every change from one info page to another says one of the three.
    it('only while <html> says the menu stays, leaves with its page, or (WQ172) was out of the window: from one info page to another', () => {
      // W92e3 (WQ207): and the same three for the account's pages, named after the info pages' in each rule.
      const out = /\[data-page-keeps="info-menu"\]::view-transition-old\(\.page-out\),\s*\[data-page-keeps="info-menu-leaves"\]::view-transition-old\(\.page-out\),\s*\[data-page-keeps="info-page"\]::view-transition-old\(\.page-out\),\s*\[data-page-keeps="account-menu"\]::view-transition-old\(\.page-out\),\s*\[data-page-keeps="account-menu-leaves"\]::view-transition-old\(\.page-out\),\s*\[data-page-keeps="account-page"\]::view-transition-old\(\.page-out\)/
      const into = /\[data-page-keeps="info-menu"\]::view-transition-new\(\.page-in\),\s*\[data-page-keeps="info-menu-leaves"\]::view-transition-new\(\.page-in\),\s*\[data-page-keeps="info-page"\]::view-transition-new\(\.page-in\),\s*\[data-page-keeps="account-menu"\]::view-transition-new\(\.page-in\),\s*\[data-page-keeps="account-menu-leaves"\]::view-transition-new\(\.page-in\),\s*\[data-page-keeps="account-page"\]::view-transition-new\(\.page-in\)/
      // Out over the short duration at once; in over the short duration once out is done: 320 ms, then 320 ms.
      expect(ruleFor(out)).toBe('animation: page-fade-out var(--duration-short) var(--ease-smooth) both;')
      expect(ruleFor(into)).toBe('animation: page-fade-in var(--duration-short) var(--ease-smooth) var(--duration-short) both;')
      // Nothing else names the two fades, and nothing else changes either page's picture for a page kept.
      expect(rules.match(/animation: page-fade-out /g)).toHaveLength(2)
      expect(rules.match(/animation: page-fade-in /g)).toHaveLength(1)
      expect(rules.match(/\[data-page-keeps="[a-z-]+"\]::view-transition-(old|new|group)\(\.page-(out|in)\)/g)).toHaveLength(12)
    })

    it('opacity only: no movement out or in, no clip, no mask', () => {
      const fadeOut = /@keyframes page-fade-out \{[\s\S]*?\n\}/.exec(css)?.[0] ?? ''
      const fadeIn = /@keyframes page-fade-in \{[\s\S]*?\n\}/.exec(css)?.[0] ?? ''
      expect(fadeOut).toMatch(/^@keyframes page-fade-out \{\s*to \{\s*opacity: 0;\s*\}\s*\}$/)
      expect(fadeIn).toMatch(/^@keyframes page-fade-in \{\s*from \{\s*opacity: 0;\s*\}\s*\}$/)
      expect(`${fadeOut}${fadeIn}`).not.toMatch(/translate|transform|clip-path|mask/)
    })

    it('the two together take the long duration, which the menu\'s layer (still, or gliding) takes too; no new numbers', () => {
      expect(DURATION_SHORT * 2).toBe(DURATION_LONG)
      expect(rules).toMatch(/\[data-page-keeps="info-menu"\]::view-transition-group\(info-menu\),\s*\[data-page-keeps="account-menu"\]::view-transition-group\(account-menu\) \{\s*animation-duration: var\(--duration-long\);/)
    })

    it('to or from any other page, the page transition is as it was; the still background of the page going is untouched', () => {
      // The unqualified rules are unchanged (tested above); a page kept only ever overrides them, never the group.
      expect(rules).toContain(`::view-transition-old(.${PAGE_OUT}) {\n  animation: page-out var(--duration-long) var(--ease-smooth) both;\n}`)
      expect(rules).toContain(`::view-transition-new(.${PAGE_IN}) {\n  animation: page-in var(--duration-long) var(--ease-smooth) both;\n  clip-path: inset(var(--page-in-above, 0px) 0 0 0);\n}`)
      expect(rules).not.toMatch(/\[data-page-keeps[^\]]*\]::view-transition-group\(\.page-out\)/)
      // Reduced motion: every view transition animation is off, these with them (the rule below).
    })
  })

  it('reduced motion: nothing of a view transition is animated, so the page is swapped at once', () => {
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{\s*::view-transition-group\(\*\),\s*::view-transition-old\(\*\),\s*::view-transition-new\(\*\) \{\s*animation: none !important;\s*\}\s*\}/
    expect(css).toMatch(reduced)
  })
})
