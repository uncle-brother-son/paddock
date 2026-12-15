'use client'

import { useLayoutEffect, useRef } from 'react'

import { amountFor, blendAt, mixOf, THEME_COLOURS, themePlan, wearColours, type ThemePlan } from '@/lib/modules/page-blend'
import { PAGE_THEME, PAGE_THEME_EVENT, PAGE_THEMED, type SectionTheme } from '@/lib/modules/section'
import { PAGE_LEAVING } from '@/lib/motion/page-transition'
import { REDUCED_MOTION } from '@/lib/motion/reduced-motion'

/** Runs `read` with an element in the page that holds nothing and isn't seen, then takes it away. */
function withProbe<Answer>(read: (probe: HTMLElement) => Answer): Answer {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;top:0;width:0;height:100lvh;visibility:hidden;pointer-events:none'
  document.body.append(probe)
  const answer = read(probe)
  probe.remove()
  return answer
}

/**
 * The page's theme (W80; WQ87, Wayne, 27 Nov; W99, WQ299, 15 Dec): the whole page (its background, its words, the
 * header) is in one theme at a time, and goes from one to the next in step with the scroll. As the top edge of a section
 * in another theme comes up from 75% down the window to 25%, the page's colours are blended from the one to the other:
 * stopped half way they stay half way, and scrolled back they go back. Nothing is timed. The words go over the middle
 * fifth of it. lib/modules/page-blend.ts has the sums: the words, two changes close together, and the page's two ends.
 *
 * components/modules/PageModules.tsx draws this once, after a page's modules, when one of them has a theme. It puts
 * the blended colours on the page's own element (the one the page transition moves, which holds main and the footer;
 * in Storybook, what holds the modules), with the theme of the section at the middle of the window as W73's
 * `data-theme`. Light, the page's own, is the theme wherever no themed section is: a module with no theme, a HeroMedia
 * (which is a picture, not a colour), the footer. The header wears the same colours (components/frame/Header.tsx).
 *
 * While it watches, a themed section follows the page's theme in place of its own (`data-page-themed`), so there is
 * one colour on screen at a time. Before the script has run, and without it, each themed section simply stands on
 * its own colour. The page opens in a whole theme, at once.
 *
 * The page is measured only when it, or the window, changes size. A frame of scrolling reads how far the page is
 * scrolled and nothing else.
 *
 * Reduced motion: the whole theme changes at the middle of the window, with nothing between. So it does in a browser
 * that can't mix two colours.
 */
export function PageTheme({ reducedMotion }: { /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */ reducedMotion?: boolean }) {
  const marker = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const here = marker.current
    const page = here?.closest<HTMLElement>('[data-page-transition]') ?? here?.parentElement
    if (!here || !page) return
    const lessMotion = window.matchMedia(REDUCED_MOTION)
    const canMix = CSS.supports('color', 'color-mix(in srgb, red, blue)')
    const colours = new Map<SectionTheme, string[]>()
    let plan: ThemePlan = { opening: 'light', changes: [] }
    let frame = 0

    const coloursOf = (theme: SectionTheme): string[] => {
      const known = colours.get(theme)
      if (known) return known
      const read = withProbe((probe) => {
        probe.dataset.theme = theme
        const style = getComputedStyle(probe)
        return THEME_COLOURS.map((name) => style.getPropertyValue(name).trim())
      })
      colours.set(theme, read)
      return read
    }

    const follow = () => {
      // A page being left keeps the colours it had: its picture is being taken.
      if (page.hasAttribute(PAGE_LEAVING)) return
      const { from, to, amount, theme } = blendAt(plan, window.scrollY, (reducedMotion ?? lessMotion.matches) || !canMix)
      const [one, other] = [coloursOf(from), coloursOf(to)]
      const moved = wearColours(page, THEME_COLOURS.map((name, index) => mixOf(one[index]!, other[index]!, amountFor(name, amount))))
      const changed = page.dataset.theme !== theme
      if (changed) page.dataset.theme = theme
      if (moved || changed) window.dispatchEvent(new Event(PAGE_THEME_EVENT))
    }
    const sections = () => [...page.querySelectorAll<HTMLElement>(`[${PAGE_THEMED}]`)]
    const measure = () => {
      frame = 0
      if (page.hasAttribute(PAGE_LEAVING)) return
      const scrolled = window.scrollY
      plan = themePlan({
        sections: sections().map((section) => {
          const box = section.getBoundingClientRect()
          return { top: box.top + scrolled, bottom: box.bottom + scrolled, theme: section.dataset.theme as SectionTheme }
        }),
        // The window at its tallest: a phone's bars come and go as it scrolls, and must not shift the colour.
        windowHeight: withProbe((probe) => probe.offsetHeight) || window.innerHeight,
        lastScroll: document.documentElement.scrollHeight - window.innerHeight,
      })
      follow()
    }
    const measureSoon = () => {
      if (frame === 0) frame = requestAnimationFrame(measure)
    }

    page.setAttribute(PAGE_THEME, '')
    measure()
    // A browser sends this once a frame while the page moves, before it draws the frame (Lenis moves the page itself).
    window.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('resize', measureSoon)
    lessMotion.addEventListener('change', follow)
    // A section that grows or shrinks (an accordion opening) moves every one after it with no scroll.
    const sizes = new ResizeObserver(measureSoon)
    for (const element of [page, ...sections()]) sizes.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', measureSoon)
      lessMotion.removeEventListener('change', follow)
      sizes.disconnect()
      page.removeAttribute(PAGE_THEME)
      delete page.dataset.theme
      wearColours(page, null)
      window.dispatchEvent(new Event(PAGE_THEME_EVENT))
    }
  }, [reducedMotion])

  return <span ref={marker} hidden data-page-theme-watch="" />
}
