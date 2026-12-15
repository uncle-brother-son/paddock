// W99 (WQ299, Wayne, 15 Dec): the page's colour follows the scroll. Where each change of theme begins and ends down a
// page, how far the page has gone from one theme to the next where it is scrolled to, and the colours it then wears.
// components/modules/PageTheme.tsx measures the page and puts them on it; components/frame/Header.tsx wears the same.
import type { SectionTheme } from './section'

/** A change runs while the next section's top edge goes from 75% down the window to 25%: this much each side of the middle. */
const EACH_SIDE = 0.25

/** Two sections less than this far apart touch: a browser lays a page out in parts of a pixel. */
const TOUCHING = 1

/** A section with a theme: its top and its foot, in pixels down the page. */
export type ThemedBox = { top: number; bottom: number; theme: SectionTheme }

/** One change of theme. `start`, `middle` and `end` are how far the page is scrolled: `middle` has the edge between the two at the middle of the window. */
export type ThemeChange = { from: SectionTheme; to: SectionTheme; start: number; middle: number; end: number }

/** A page's changes of theme from its top to its foot, and the theme it opens in. */
export type ThemePlan = { opening: SectionTheme; changes: ThemeChange[] }

/**
 * The changes of a page. `sections`: those with a theme, in the page's order; everywhere else the page is Light.
 * `windowHeight`: the window's; `lastScroll`: how far the page can be scrolled.
 *
 * - Two changes close together (a section shorter than half a screen) never overlap: each has the half of the section
 *   nearest to it. The section's own theme is whole as its middle passes the middle of the window, and the next change
 *   goes on from there.
 * - A page opens on a whole theme and ends on one: what is past the middle as it opens has changed already, what can
 *   never reach the middle never begins to, and a change that the page's top or foot would cut short is fitted in.
 */
export function themePlan({ sections, windowHeight, lastScroll }: { sections: ThemedBox[]; windowHeight: number; lastScroll: number }): ThemePlan {
  const edges: { at: number; from: SectionTheme; to: SectionTheme }[] = []
  let theme: SectionTheme = 'light'
  let foot = 0
  const change = (at: number, to: SectionTheme) => {
    if (to !== theme) edges.push({ at, from: theme, to })
    theme = to
  }
  for (const section of sections) {
    if (section.bottom <= section.top) continue
    if (section.top - foot >= TOUCHING) change(foot, 'light')
    change(section.top, section.theme)
    foot = section.bottom
  }
  change(foot, 'light')

  const middleOf = (at: number) => at - windowHeight / 2
  const reach = (gap: number) => Math.min(windowHeight * EACH_SIDE, gap / 2)
  const plan: ThemePlan = { opening: 'light', changes: [] }
  edges.forEach(({ at, from, to }, index) => {
    const middle = middleOf(at)
    if (middle <= 0) {
      plan.opening = to
      return
    }
    if (middle > lastScroll) return
    const before = edges[index - 1]
    const after = edges[index + 1]
    plan.changes.push({
      from,
      to,
      start: Math.max(middle - reach(before ? at - before.at : Infinity), 0),
      middle,
      end: Math.min(middle + reach(after ? after.at - at : Infinity), lastScroll),
    })
  })
  return plan
}

/** What the page is drawn in: so much (0 to 1) of the way `from` one theme `to` another. `theme`: the one of the section at the middle of the window. */
export type Blend = { from: SectionTheme; to: SectionTheme; amount: number; theme: SectionTheme }

const whole = (theme: SectionTheme): Blend => ({ from: theme, to: theme, amount: 1, theme })

/** The page's blend where it is scrolled to. `instant` (reduced motion): the whole theme of the section at the middle, nothing between two. */
export function blendAt({ opening, changes }: ThemePlan, scroll: number, instant = false): Blend {
  const change = changes.findLast((one) => scroll >= (instant ? one.middle : one.start))
  if (!change) return whole(opening)
  if (instant) return whole(change.to)
  const amount = Math.min((scroll - change.start) / (change.end - change.start), 1)
  return { from: change.from, to: change.to, amount, theme: scroll >= change.middle ? change.to : change.from }
}

/** Every colour a theme sets (the `[data-theme]` blocks of app/globals.css). */
export const THEME_COLOURS = [
  '--color-surface-primary',
  '--color-surface-secondary',
  '--color-surface-panel',
  '--color-surface-card',
  '--color-surface-card-selected',
  '--color-surface-card-disabled',
  '--color-surface-card-error',
  '--color-text-primary',
  '--color-text-secondary',
  '--color-text-muted-primary',
  '--color-text-muted-secondary',
  '--color-text-error',
  '--color-object-dark-shade',
  '--color-object-dark-dark-shade',
  '--color-object-light-shade',
  '--color-object-product-bg',
  '--color-selection-surface',
  '--color-selection-text',
] as const

/** The part of a change the words go over: its middle fifth. */
const WORDS_FROM = 0.4
const WORDS_TO = 0.6

/**
 * How far one colour has gone when the page has gone `amount` of the way. What is behind words goes evenly. The words go
 * over the middle fifth (Wayne, 15 Dec): between Light and Mud, say, the words and what is behind them cross, and both
 * going evenly would leave the words hard to read for half of the change.
 */
export function amountFor(name: (typeof THEME_COLOURS)[number], amount: number): number {
  if (!name.includes('text')) return amount
  return Math.min(Math.max((amount - WORDS_FROM) / (WORDS_TO - WORDS_FROM), 0), 1)
}

/** A colour so much of the way from one to another, for the browser to mix. */
export function mixOf(from: string, to: string, amount: number): string {
  if (amount <= 0 || from === to) return from
  if (amount >= 1) return to
  return `color-mix(in srgb, ${to} ${Math.round(amount * 10_000) / 100}%, ${from})`
}

/** On an element while its theme's colours are being moved, and for the frame after. */
export const PAGE_BLENDING = 'data-page-blending'

const settling = new WeakMap<HTMLElement, number>()

/**
 * Puts colours (one for each of THEME_COLOURS) on an element, for everything inside it, or with null takes them off.
 * Answers whether any changed. While they change the element is marked, and nothing inside it fades its own colours
 * (app/globals.css): a button, which fades to its hover colour, would otherwise trail behind the scroll.
 */
export function wearColours(element: HTMLElement, colours: readonly string[] | null): boolean {
  let changed = false
  THEME_COLOURS.forEach((name, index) => {
    const colour = colours?.[index] ?? ''
    if (element.style.getPropertyValue(name) === colour) return
    if (colour) element.style.setProperty(name, colour)
    else element.style.removeProperty(name)
    changed = true
  })
  if (!changed) return false
  element.setAttribute(PAGE_BLENDING, '')
  cancelAnimationFrame(settling.get(element) ?? 0)
  // The second frame from now: the first may be the one these colours are drawn in.
  const settle = requestAnimationFrame(() => settling.set(element, requestAnimationFrame(() => element.removeAttribute(PAGE_BLENDING))))
  settling.set(element, settle)
  return true
}

/** The colours an element wears (`wearColours`), or null when it wears none. */
export function coloursOn(element: HTMLElement): string[] | null {
  const colours = THEME_COLOURS.map((name) => element.style.getPropertyValue(name))
  return colours.includes('') ? null : colours
}
