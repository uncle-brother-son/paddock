'use client'

import { useLenis } from 'lenis/react'
import { useCallback, useLayoutEffect, useRef, type FocusEvent } from 'react'

import { HEADER_ROOM_EVENT, headerRoom } from '@/lib/frame/header-room'
import type { FacilitiesContent } from '@/lib/modules/content'
import { rowLag } from '@/lib/modules/scroll'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { ModuleMedia } from './ModuleMedia'
import { ParagraphWords } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

type FacilitiesProps = FacilitiesContent & {
  /** For Storybook and tests: reduced motion on (a plain list), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/** What the last look at the page found: each row's place down the page, with nothing holding it, and how far it is held now. */
type Measured = { rows: { element: HTMLElement; top: number; height: number; lag: number }[]; edge: number; windowHeight: number }

/**
 * Facilities (W98, W107, W108; Figma 1899:9112): rows of a title in H2, text in Copy 14 and a picture or video of their
 * own, 3 by 2 on every screen (WQ335), one under the other.
 *
 * WQ328 (Wayne, 16 Dec; it was a pinned stack, WQ291), as oddritualgolf.com's rows go: a row scrolls with the page until its
 * top reaches the top of the window, or the foot of a header that stays; then it goes on at 0.65 of the scroll, and the next
 * row, still at full speed, slides over its lower part as it leaves. The last row, and what follows the module, only ever
 * scroll: nothing is pinned, and the page is as tall as it would be without any of this. The sums are `rowLag`'s
 * (lib/modules/scroll.ts).
 *
 * The rows are moved by a transform alone, in the same step as the page: Lenis says where it has just put it, and the
 * browser's own scroll event does where Lenis is not smoothing (a finger). The page is measured only when something on it,
 * or the window, changes size; a frame of scrolling reads how far the page is scrolled and nothing else. No `will-change`:
 * it would make every row a layer at once, and the page's first scroll skip a few frames in Chrome for it. Each row is on
 * the section's own colour and drawn over the one before it; the list cuts what would show under a last row shorter than
 * the one it covers.
 *
 * From 768px a row is the title on five of the 24 columns, the text on six and the picture on the right-hand twelve, with
 * a hairline over the words. Below, the title, the text and the picture are one under the other, the picture the window's
 * whole width, with 64px over each title: part of the row, so a title sliding up over the row before is clear of its
 * words. The picture has square corners.
 *
 * A row that the next one covers comes back when the keyboard reaches a link or a video's button in it. With reduced motion,
 * and before the script has run, it is a plain list.
 */
export function Facilities({ rows, theme, sectionId, reducedMotion: reducedMotionSet }: FacilitiesProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const list = useRef<HTMLUListElement>(null)
  const smallWindow = useRef<HTMLDivElement>(null)
  const measured = useRef<Measured>({ rows: [], edge: 0, windowHeight: 0 })

  /** Holds each row back as far as the page's place asks. The last is never held: nothing comes over it. */
  const follow = useCallback(() => {
    const { rows: all, edge, windowHeight } = measured.current
    const scrolled = window.scrollY
    for (const row of all.slice(0, -1)) {
      const lag = rowLag({ top: row.top - scrolled, height: row.height, edge, windowHeight })
      if (lag === row.lag) continue
      row.lag = lag
      row.element.style.transform = lag === 0 ? '' : `translate3d(0, ${lag}px, 0)`
    }
  }, [])
  const lenis = useLenis(follow)

  useLayoutEffect(() => {
    const inOrder = list.current
    if (!inOrder || reducedMotion) return
    const elements = [...inOrder.children] as HTMLElement[]
    const measure = () => {
      // The list is never moved, and a row's height is the same wherever it is held: neither has a lag in it.
      let top = inOrder.getBoundingClientRect().top + window.scrollY
      const all = elements.map((element, index) => {
        const { height } = element.getBoundingClientRect()
        const row = { element, top, height, lag: measured.current.rows[index]?.lag ?? 0 }
        top += height
        return row
      })
      measured.current = { rows: all, edge: headerRoom(), windowHeight: smallWindow.current?.offsetHeight ?? window.innerHeight }
      follow()
    }
    measure()
    // The page's own height says when something above the rows has grown.
    const sizes = new ResizeObserver(measure)
    for (const element of [inOrder, document.body]) sizes.observe(element)
    window.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('resize', measure)
    window.addEventListener(HEADER_ROOM_EVENT, measure)
    return () => {
      sizes.disconnect()
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', measure)
      window.removeEventListener(HEADER_ROOM_EVENT, measure)
      measured.current = { rows: [], edge: 0, windowHeight: 0 }
      for (const element of elements) element.style.transform = ''
    }
  }, [rows, reducedMotion, follow])

  /**
   * The keyboard has reached something in a row that is held back, and it is off the top or under the next row: the page
   * goes back, at once, to where the row arrived; in a row taller than the window, at most to where what was reached is at
   * the top.
   */
  const uncover = (event: FocusEvent<HTMLLIElement>) => {
    if (!event.target.matches(':focus-visible')) return
    follow()
    const { rows: all, edge, windowHeight } = measured.current
    const index = all.findIndex((row) => row.element === event.currentTarget)
    const [row, next] = [all[index], all[index + 1]]
    if (!row || !next || row.lag === 0) return
    const reached = event.target.getBoundingClientRect()
    if (reached.top >= edge && reached.bottom <= next.element.getBoundingClientRect().top) return
    const down = reached.top - row.element.getBoundingClientRect().top
    const top = Math.min(row.top - Math.min(edge, windowHeight - row.height), row.top + down - edge)
    if (lenis) lenis.scrollTo(top, { immediate: true, force: true })
    else window.scrollTo(0, top)
  }

  return (
    <ModuleSection module="facilities" theme={theme} sectionId={sectionId} className="py-80 md:pt-[200px]">
      {/* The window at its shortest: a phone's bars come and go as it scrolls, and must not shift a row. */}
      <div ref={smallWindow} aria-hidden="true" className="pointer-events-none invisible fixed top-0 h-svh w-0" />
      <ul ref={list} className="overflow-clip">
        {rows.map((row) => (
          <li key={row.key} data-facility={row.key} onFocus={uncover} className="relative bg-surface-primary">
            <div className="pt-64 md:page-grid md:pt-0">
              <div className="relative flex flex-col gap-32 px-16 pb-32 md:col-span-12 md:grid md:grid-cols-12 md:content-start md:gap-x-8 md:gap-y-0 md:px-0 md:pt-32">
                {/* Figma's hairline, half a pixel, lies inside the box: it takes no room from the words. */}
                <div data-facility-line="" className="absolute inset-x-0 top-0 hidden border-t-[0.5px] border-text-muted-primary md:block" />
                {row.title ? <h2 className="text-h2 text-text-primary md:col-span-5">{row.title}</h2> : null}
                {row.text.length > 0 ? (
                  <div data-facility-text="" className="text-copy-14 text-text-primary md:col-span-6 md:col-start-6 [&>p+p]:mt-8">
                    {row.text.map((paragraph) => (
                      <p key={paragraph.key}>
                        <ParagraphWords paragraph={paragraph} />
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
              {row.media ? (
                <div className="md:col-span-12">
                  <ModuleMedia {...row.media} desktopSizes="50vw" square className="aspect-3/2 w-full" {...(reducedMotionSet === undefined ? {} : { reducedMotion: reducedMotionSet })} />
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </ModuleSection>
  )
}
