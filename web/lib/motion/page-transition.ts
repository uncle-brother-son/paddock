import { sectionOf } from '@/lib/account/sections'
import { isInfoPagePath } from '@/lib/routes/info'
import { BOOK_ADDRESS } from '@/lib/sanity/links'

// The page transition's names (W73b; WQ20, WQ22, WQ57), shared by what starts one (a link) and what draws it
// (components/frame/PageTransition.tsx, and the `page-out` and `page-in` rules in app/globals.css).

/**
 * The transition type a link's navigation carries. W78a (WQ68, amends WQ22): the browser's Back and Forward carry no
 * type and are animated as a link is, so every arrival at a new page is, but the one that says it is not to be.
 */
export const PAGE_TRANSITION = 'page'

/**
 * The type of a navigation that swaps the page at once (WQ52: a product's colour swatch, the only one). It has to
 * say so: a navigation with no type is Back or Forward, which is animated.
 */
export const PAGE_AT_ONCE = 'page-at-once'

/**
 * W77 (WQ64): the page an address's path shows, which is what the page transition is keyed by. /book is the home page
 * with the booking panel open over it, so it is the home page's own: closing the panel there changes the address to /
 * where the page stands, and the page is neither swapped nor drawn again.
 */
export const pageOf = (path: string): string => (path === BOOK_ADDRESS ? '/' : path)

/** As Next's <Link transitionTypes> and router.push take it. */
export const PAGE_TRANSITION_TYPES = [PAGE_TRANSITION]
export const PAGE_AT_ONCE_TYPES = [PAGE_AT_ONCE]

/** The view transition classes of the page going and the page coming: `::view-transition-old(.page-out)`, `::view-transition-new(.page-in)`. */
export const PAGE_OUT = 'page-out'
export const PAGE_IN = 'page-in'

// W74d (WQ57): each page's background stays solid and still, and only its content moves. A page has a background of
// its own (Surface/Primary, on the element the transition moves), and a section that sets a mode (`data-theme`)
// paints its own surface over it. Just before a page is left, `leavePage` takes those backgrounds out of the page,
// so the browser's picture of it holds its content only, and writes them down as a still layer: the stylesheet
// draws that layer behind the page while it is still there (so nothing is seen to change), and behind its picture
// for the length of the transition (`::view-transition-group(.page-out)`), where the content drifts and fades over it.

/** The CSS variable, on <html>, that holds the surfaces of the page being left: one background layer for each. */
export const PAGE_OUT_SURFACES = '--page-out-surfaces'

/**
 * W78a (WQ67, WQ68): the CSS variable, on <html>, that says how much of the page coming in lies above the window
 * (0 for a link, which arrives at the top; where the browser put it for Back and Forward). The browser's picture of
 * the new page is the whole page, and it starts a window's height down: without this, what is above the window
 * would be seen passing through it on the way up. It is not drawn while the page moves, as it is not once it rests.
 */
export const PAGE_IN_ABOVE = '--page-in-above'

/** On the page being left, once its backgrounds are out of it; and on each section whose surface was taken out. */
export const PAGE_LEAVING = 'data-page-leaving'
export const PAGE_SURFACE = 'data-page-surface'

const px = (value: number) => `${Number(value.toFixed(3))}px`

/** A colour as the browser reports it that paints nothing: `transparent`, or any colour at no opacity. */
const paintsNothing = (colour: string) => colour === 'transparent' || /^rgba\(.*,\s*0\)$/.test(colour) || /\/\s*0\)$/.test(colour)

/**
 * A page is about to be left: `page` is the element the transition moves (`[data-page-transition]`), still in the
 * document. Call it before the browser takes its picture of the page; a second call for the same page does nothing.
 *
 * A surface is a section that sets a mode and has a background colour, square-cornered and part of the page's flow
 * (a popup fixed over the page, or a rounded card, is content and moves with it). Each becomes one layer of the
 * still background, at the place it has in the page, so it is right wherever the page is scrolled to.
 */
export function leavePage(page: HTMLElement): void {
  if (page.hasAttribute(PAGE_LEAVING)) return
  const box = page.getBoundingClientRect()
  const layers: string[] = []
  // W80 (WQ87): a page whose own theme is not Light (components/modules/PageTheme.tsx) is the first surface, under
  // every section's: the window behind it is Light, and would show as the page's background is taken out.
  const themed = [...(page.matches('[data-theme]') ? [page] : []), ...page.querySelectorAll<HTMLElement>('[data-theme]')]
  for (const section of themed) {
    const style = getComputedStyle(section)
    const at = section.getBoundingClientRect()
    if (paintsNothing(style.backgroundColor) || style.position === 'fixed' || style.visibility === 'hidden') continue
    if (at.width === 0 || at.height === 0 || parseFloat(style.borderTopLeftRadius) > 0) continue
    section.setAttribute(PAGE_SURFACE, '')
    // A section inside another is drawn over it: the first layer of a CSS background is the one on top.
    layers.unshift(`linear-gradient(${style.backgroundColor}, ${style.backgroundColor}) ${px(at.left - box.left)} ${px(at.top - box.top)} / ${px(at.width)} ${px(at.height)} no-repeat`)
  }
  // W93b (WQ236): a HeroMedia held under the module sliding up over it (`hero-stage` in app/globals.css) is pictured
  // as it is seen. What covers it is about to lose its background, so the covered part of each held layer is cut
  // away first: without this the hero would show through the words over it for the length of the transition. The
  // section's bottom edge is the top of what covers it; the held layer's is the hero's own.
  for (const stage of page.querySelectorAll<HTMLElement>('[data-hero-stage]')) {
    const slot = stage.closest('[data-module="hero"]')
    const covered = slot ? stage.getBoundingClientRect().bottom - slot.getBoundingClientRect().bottom : 0
    if (covered > 0) stage.style.clipPath = `inset(0 0 ${px(covered)} 0)`
  }
  document.documentElement.style.setProperty(PAGE_OUT_SURFACES, layers.length > 0 ? layers.join(', ') : 'none')
  page.setAttribute(PAGE_LEAVING, '')
}

// W90c5 (WQ167): from one info page to another (a menu link, a footer link, Back and Forward) the info pages' menu
// stays where it is, and only the rest of the page (the title, the sub-heading, the date, the content, the footer)
// takes the page transition. To or from any other page the whole page moves, the menu with it, as before.
//
// The menu is a layer of its own in the view transition (`info-menu` in app/globals.css) only while <html> says so,
// and it is told just before the page is left, as `leavePage` is: the browser's picture of the page being left is
// then without its menu, and the page coming in is drawn without its own. Between the two the browser shows the new
// page's menu, live, with the new page marked: at rest in the same place, so it does not move; where the window was
// scrolled (the menu stuck 180px down) it goes back to its resting place with the window, over the long duration
// with the smooth curve, as the page transition does.
//
// It can only stay where it is seen. A menu that is not wholly in the window on the page being left (a footer link
// at the foot of a long page; a phone scrolled past its Select) is no layer: it is part of its page, and the whole
// page changes. And when the new page arrives with its menu out of the window (Back or Forward to a page left at
// its foot), the menu of the page being left goes as that page does, fading out with it.
//
// W90c8 (WQ171): whenever <html> says either, the rest of the page does not rise: the page being left fades out over
// the short duration, then the page coming in fades in over the short duration (app/globals.css, `page-fade-out` and
// `page-fade-in`).
//
// W90c9 (WQ172): every change from one info page to another fades, the one with the menu out of the window on the page
// being left too. <html> then says `info-page`: the menu is no layer (it is part of its page and fades with it), and
// the two pages fade as above. To or from any other page nothing is said, as before.
//
// W92e3 (WQ207): the account's pages move as the info pages do. From one account page to another (a section in its
// menu, a list to one of its items and back, Back and Forward) the account's menu (AccountNav; on a phone the section
// Select) stays where it is, and the rest of the page fades out, then the new one fades in; to or from any other page
// the whole page moves, the menu with it, as before. It is the rule above, for each set of pages with a menu that stays
// (`MENU_PAGES`): each set has its own three words for <html> and its own layer, so between two info pages <html>
// says, and the stylesheet draws, exactly what it did.

/** On <html>: what stays in place across the page change now under way, from just before the page is left until the next change of page. */
export const PAGE_KEEPS = 'data-page-keeps'

/** The info pages' menu, as `PAGE_KEEPS` names it and as its layer in the view transition is named. */
export const INFO_MENU = 'info-menu'

/** What `PAGE_KEEPS` says when the menu was a layer on the page being left and the new page's is out of the window: it leaves as its page does. */
export const INFO_MENU_LEAVES = 'info-menu-leaves'

/** What `PAGE_KEEPS` says between two info pages when the menu is not wholly in the window on the page being left: no layer, the pages fade (WQ172). */
export const INFO_PAGE = 'info-page'

/** W92e3 (WQ207): the account's menu, as `PAGE_KEEPS` names it and as its layer is named; then its leaving, and the fade alone, as the info pages' three. */
export const ACCOUNT_MENU = 'account-menu'
export const ACCOUNT_MENU_LEAVES = 'account-menu-leaves'
export const ACCOUNT_PAGE = 'account-page'

/** A set of pages whose menu stays where it is from one of them to another, and what `PAGE_KEEPS` says for them. */
export type MenuPages = {
  /** Whether the page at a path is one of them. */
  has: (path: string) => boolean
  /** The menu each of them draws. */
  menu: string
  /** The menu kept (its layer's name too); the menu leaving as its page does; the pages' fade alone. */
  kept: string
  leaves: string
  fades: string
}

/**
 * The info pages, with their menu (components/info/InfoMenu.tsx); and (W92e3, WQ207) every page of the account's
 * sections, a detail page with its section's (lib/account/sections.ts), with the account's menu
 * (components/modules/account/AccountNav.tsx).
 */
const MENU_PAGES: readonly MenuPages[] = [
  { has: isInfoPagePath, menu: '[data-info="menu"]', kept: INFO_MENU, leaves: INFO_MENU_LEAVES, fades: INFO_PAGE },
  { has: (path) => sectionOf(path) !== null, menu: '[data-account="nav"]', kept: ACCOUNT_MENU, leaves: ACCOUNT_MENU_LEAVES, fades: ACCOUNT_PAGE },
]

/**
 * WQ167, WQ207: the pages a change from the page at `from` to the page at `to` stays among, so that their menu can stay
 * still: both info pages, or both the account's. Null for any other change, and for the same page (no change of page).
 */
export const menuPagesBetween = (from: string, to: string): MenuPages | null => (from === to ? null : (MENU_PAGES.find((pages) => pages.has(from) && pages.has(to)) ?? null))

/** Whether a box (its top and bottom down the window) is wholly in a window of that height. */
export const isWhollyInWindow = (box: { top: number; bottom: number }, windowHeight: number): boolean => box.top >= 0 && box.bottom <= windowHeight

const menuInWindow = (menu: Element | null): boolean => menu !== null && isWhollyInWindow(menu.getBoundingClientRect(), document.documentElement.clientHeight)

/**
 * The page at `from` is about to give way to the page at `to`; `leaving` is the page being left, still in the
 * document. Says on <html> what stays in place between the two, or that nothing does: their menu, when both are info
 * pages (or both the account's) and the menu is wholly in the window; their fade alone (WQ172), when it is not. Call it
 * where `leavePage` is called, before the browser takes its picture of the page being left.
 */
export function keepAcrossPages(leaving: HTMLElement, from: string, to: string): void {
  const root = document.documentElement
  const pages = menuPagesBetween(from, to)
  if (!pages) root.removeAttribute(PAGE_KEEPS)
  else root.setAttribute(PAGE_KEEPS, menuInWindow(leaving.querySelector(pages.menu)) ? pages.kept : pages.fades)
}

/**
 * The new page is in and the window is where it will be, and the browser has not pictured the new page yet. If a
 * menu was kept and the new page's is not wholly in the window, it is not kept after all: the new page's menu is part
 * of its page, and the old one leaves as its page does.
 */
export function settleKeptAcrossPages(): void {
  const root = document.documentElement
  const pages = MENU_PAGES.find((some) => some.kept === root.getAttribute(PAGE_KEEPS))
  if (!pages) return
  if (!menuInWindow(document.querySelector(`[data-page-transition]:not([${PAGE_LEAVING}]) ${pages.menu}`))) root.setAttribute(PAGE_KEEPS, pages.leaves)
}

// W78a (WQ68): the browser's Back and Forward are animated as a link is. Two things stand in the way, and
// components/frame/PageTransition.tsx gets round both with the browser's Navigation API:
//   - React draws a history step at once, inside the browser's own `popstate` event, and starts no view transition
//     there. So the step's `popstate` is held and given to Next a moment later, outside that event: Next restores the
//     page as it always does, and React animates it as it does a link's;
//   - the browser puts the window where that entry was left straight after `popstate`, which would move the page
//     still on screen. So the step is intercepted with its scrolling kept back (`scroll: 'manual'`), and the browser
//     is asked to do it (`NavigateEvent.scroll()`: its own restoring, to its own place) once the new page is in. W97:
//     the site also notes the place itself as each entry is left, and puts the window there: the browser's restoring
//     comes at a moment of its own, and can't reach a place further down than the page is tall when it arrives.
// A browser without the Navigation API, reduced motion, and a step the browser animated itself (a phone's swipe:
// `hasUAVisualTransition`) are left exactly as the browser and React do them: at once.

/** The part of the Navigation API's `navigate` event that the page transition reads (TypeScript's own DOM types have none yet). */
export type HistoryStepEvent = {
  navigationType: string
  canIntercept: boolean
  hasUAVisualTransition?: boolean
  destination: { url: string }
  intercept: (options: { scroll: 'manual'; focusReset: 'manual'; handler: () => Promise<void> }) => void
  scroll: () => void
}

/**
 * Whether a step through history is one the site animates itself: Back or Forward to another page of this document.
 * Not a step that stays on the page (W77: the booking panel's own step; a list's category or sort), not one the browser
 * has already animated, and not with reduced motion.
 */
export function animatesHistoryStep(step: Pick<HistoryStepEvent, 'navigationType' | 'canIntercept' | 'hasUAVisualTransition' | 'destination'>, pageNow: string, reducedMotion: boolean): boolean {
  if (reducedMotion || step.navigationType !== 'traverse' || !step.canIntercept || step.hasUAVisualTransition === true) return false
  try {
    return pageOf(new URL(step.destination.url).pathname) !== pageNow
  } catch {
    return false
  }
}

// W75 (WQ60): a link to a place on another page (/exclusive-hire#events). The new page arrives at its
// top as every page does, and once the page transition has ended it scrolls to that place.

/** The id a hash names ("#events" is `events`), or null: no hash, an empty one, or one that can't be read. */
export function hashId(hash: string): string | null {
  const name = hash.startsWith('#') ? hash.slice(1) : hash
  if (!name) return null
  try {
    return decodeURIComponent(name)
  } catch {
    return null
  }
}

// W74c, W78b (WQ52, as amended again): a link that changes the page where it stands (a product's colour swatch). It
// carries the "at once" type, so the pages swap at once, with the window left where it is; and it says here that the
// page it leads to arrives in place: the window then scrolls smoothly to the page's top, and focus goes to the page's
// heading (the product's name) once it is there (components/frame/PageTransition.tsx).

let arrivingInPlace: string | null = null

/** A link to `path` that changes the page where it stands was pressed: that page is to arrive in place. */
export function arriveInPlace(path: string): void {
  arrivingInPlace = path
}

/**
 * Whether the page now arriving at `path` arrives in place, because the link that led here said so: asked once, and
 * true only for that page (a link pressed and then not followed, opened in a new tab say, leaves nothing behind for
 * a later page).
 */
export function takeArrivalInPlace(path: string): boolean {
  const asked = arrivingInPlace
  arrivingInPlace = null
  return asked !== null && asked === path
}
