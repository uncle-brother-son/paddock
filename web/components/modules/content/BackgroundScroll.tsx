'use client'

import { useLenis } from 'lenis/react'
import { useCallback, useLayoutEffect, useRef } from 'react'

import type { BackgroundScrollContent } from '@/lib/modules/content'
import { amountFor } from '@/lib/modules/page-blend'
import { backgroundOpacity, floatOffset, PICTURE_SPEEDS } from '@/lib/modules/scroll'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { HeroMediaFill } from './HeroMedia'
import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'

type BackgroundScrollProps = BackgroundScrollContent & {
  /** For Storybook and tests: reduced motion on (the background, then the pictures under it), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * Where each picture stands, the four places Figma draws over and over: from 768px on six of the 24 columns, at the left
 * and the right in turn, the right one 240px lower than the left; below, on four of the six, at each side in turn.
 */
const PLACE = [
  'col-start-1 md:col-start-2',
  'col-start-3 md:col-start-19 md:mt-240',
  'col-start-1 md:col-start-3',
  'col-start-3 md:col-start-16 md:mt-240',
] as const

/**
 * How it moves, only for a visitor who has not asked for less motion: the background and the line stay, and the pictures
 * start over the one and under the other.
 */
const HELD = {
  section: 'motion-safe:min-h-[200lvh]',
  background: 'motion-safe:sticky motion-safe:top-0',
  lineRoom: 'motion-safe:sticky motion-safe:-mt-[100lvh]',
  line: 'motion-safe:top-1/2 motion-safe:-translate-y-1/2',
  pictures: 'motion-safe:-mt-[100lvh] motion-safe:pt-[370px]',
} as const
const NOT_HELD = { section: '', background: '', lineRoom: '', line: '', pictures: '' } as const

/** What the last look at the page found: the module's place down the page and height, and each picture's with nothing moving it. */
type Measured = { top: number; height: number; windowHeight: number; pictures: { element: HTMLElement; top: number; height: number; speed: number; offset: number }[] }
const NOTHING: Measured = { top: 0, height: 0, windowHeight: 0, pictures: [] }

/**
 * BackgroundScroll (W98, WQ293; Figma's The Experience, 1340:43824): a picture or video that fills the window, with
 * Object/Dark Shade over it and a short line in Label 12. It stays in the window while pictures, 4 by 5 with square
 * corners, scroll up over it. As they pass it fades to nothing, in step with the scrolling and in a straight line
 * (lib/modules/scroll.ts says from where to where), and what is left is the section's own colour: its theme's.
 *
 * W108 (WQ336; Wayne, 16 Dec): the line stays too, in the middle of the window, and the pictures pass behind it; it comes
 * and leaves with the module, as the background does. And each picture floats: it goes at a speed of its own, a little
 * slower or faster than the page (`PICTURE_SPEEDS`), and passes the middle of the window where Figma has it.
 *
 * The background and the line are in the Dark mode whatever the section's theme, so the line and the header over it are
 * light on the picture. Once the background has gone it is not there at all, and the header takes the section's mode. The
 * line stays the colour it is, but under Light and Fjord, where it would be lost: there it goes over to the section's dark
 * words as the page's do between themes, over the middle fifth of the fade. Under a header that stays (W107) the background
 * still fills the window, behind the header, as HeroMedia does (Wayne, 16 Dec), and the middle is the whole window's.
 *
 * W108b (Wayne, 16 Dec): on a phone the pictures pass right behind the line, and a bright one hid it. Where the line is light
 * all the way (Dark and Mud) it has a soft dark glow behind it (`soft-glow`), with reduced motion too.
 *
 * As Facilities' rows, the pictures are moved by a transform alone, in the same step as the page (Lenis says where it has
 * just put it, the browser's scroll event where Lenis is not smoothing), and the page is measured only when something on
 * it, or the window, changes size.
 *
 * With reduced motion nothing stays, fades, floats or passes over anything: the background with its line 320px down it,
 * then the pictures.
 */
export function BackgroundScroll({ background, line, pictures, theme, sectionId, reducedMotion: reducedMotionSet }: BackgroundScrollProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const held = reducedMotionSet === true ? NOT_HELD : HELD
  const track = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLParagraphElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const measured = useRef<Measured>(NOTHING)
  const darkWords = theme !== 'dark' && theme !== 'mud'

  const follow = useCallback(() => {
    const { top, height, windowHeight, pictures: all } = measured.current
    const behind = layer.current
    if (!behind || height === 0) return
    const scrolled = window.scrollY
    const left = backgroundOpacity({ top: top - scrolled, height, windowHeight })
    behind.style.opacity = String(left)
    behind.style.visibility = left === 0 ? 'hidden' : ''
    // `currentcolor` in a `color` is the colour outside: the section's words.
    const over = darkWords ? amountFor('--color-text-primary', 1 - left) : 0
    if (words.current) words.current.style.color = over === 0 ? '' : `color-mix(in srgb, currentcolor ${Math.round(over * 100)}%, var(--color-text-primary))`
    for (const picture of all) {
      const offset = floatOffset({ top: picture.top - scrolled, height: picture.height, windowHeight, speed: picture.speed })
      if (offset === picture.offset) continue
      picture.offset = offset
      picture.element.style.transform = offset === 0 ? '' : `translate3d(0, ${offset}px, 0)`
    }
  }, [darkWords])
  useLenis(follow)

  useLayoutEffect(() => {
    const [whole, behind, inOrder, onTop] = [track.current, layer.current, list.current, words.current]
    if (!whole || !behind || !inOrder || reducedMotion) return
    const wide = window.matchMedia('(min-width: 768px)')
    const elements = [...inOrder.children] as HTMLElement[]
    const measure = () => {
      const top = whole.getBoundingClientRect().top + window.scrollY
      const speeds = wide.matches ? PICTURE_SPEEDS.wide : PICTURE_SPEEDS.narrow
      measured.current = {
        top,
        height: whole.offsetHeight,
        // As tall as the window at its tallest: a phone's bars come and go as it scrolls, and must not shift a picture.
        windowHeight: behind.offsetHeight,
        // `offsetTop` has no transform in it.
        pictures: elements.map((element, index) => ({
          element,
          top: top + inOrder.offsetTop + element.offsetTop,
          height: element.offsetHeight,
          speed: speeds[index % speeds.length] ?? 1,
          offset: measured.current.pictures[index]?.offset ?? 0,
        })),
      }
      follow()
    }
    measure()
    // The page's own height says when something above the module has grown.
    const sizes = new ResizeObserver(measure)
    for (const element of [whole, document.body]) sizes.observe(element)
    window.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      sizes.disconnect()
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', measure)
      measured.current = NOTHING
      behind.style.opacity = ''
      behind.style.visibility = ''
      if (onTop) onTop.style.color = ''
      for (const element of elements) element.style.transform = ''
    }
  }, [pictures, line, reducedMotion, follow])

  return (
    <ModuleSection module="background-scroll" theme={theme} sectionId={sectionId}>
      <div ref={track} className={`relative isolate ${held.section}`}>
        <div ref={layer} data-background-scroll="background" data-theme="dark" className={`relative h-lvh overflow-clip ${held.background}`}>
          <HeroMediaFill picture={background.picture} video={background.video} priority={false} reducedMotion={reducedMotion} />
          <div className="pointer-events-none absolute inset-0 bg-object-dark-shade" />
        </div>
        {line ? (
          <div className={`pointer-events-none absolute top-0 z-1 h-lvh w-full ${held.lineRoom}`}>
            <p ref={words} data-background-scroll="line" data-theme="dark" className={`absolute inset-x-16 top-[min(320px,40lvh)] text-center text-label-12 text-text-primary ${darkWords ? '' : 'soft-glow'} ${held.line}`}>
              {line}
            </p>
          </div>
        ) : null}
        {/* The page is under the pointer between the pictures, as it is seen: the background, with its video's buttons. */}
        <ul ref={list} data-background-scroll="pictures" className={`page-grid pointer-events-none relative items-start gap-y-64 pt-80 pb-160 ${held.pictures}`}>
          {pictures.map(({ key, ...media }, index) => (
            <li key={key} className={`pointer-events-auto col-span-4 md:col-span-6 ${PLACE[index % PLACE.length]}`}>
              <ModuleMedia {...media} desktopSizes="25vw" mobileSizes="66vw" square className="aspect-4/5 w-full" {...(reducedMotionSet === undefined ? {} : { reducedMotion: reducedMotionSet })} />
            </li>
          ))}
        </ul>
      </div>
    </ModuleSection>
  )
}
