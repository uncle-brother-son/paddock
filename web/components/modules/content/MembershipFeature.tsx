'use client'

import { useLenis } from 'lenis/react'
import { useCallback, useId, useLayoutEffect, useRef, type CSSProperties, type FocusEvent } from 'react'

import { MembershipFeatureCard } from '@/components/components/memberships/MembershipFeatureCard'
import { MEMBERSHIP_FEATURE_HEADING, type MembershipFeatureContent } from '@/lib/memberships/feature'
import { rowShift, scrolledForShift } from '@/lib/modules/scroll'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { HeroMediaFill } from './HeroMedia'
import { ModuleSection } from './ModuleSection'

type MembershipFeatureProps = MembershipFeatureContent & {
  /** For Storybook and tests: reduced motion on (nothing is held or moved), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/** Figma draws three cards (Foal, Yearling, Champion), and from 768px has a place for each: six columns from the third, the tenth and the seventeenth. */
export const FEATURE_CARDS = 3
const COLUMN = ['md:col-start-3', 'md:col-start-10', 'md:col-start-17'] as const

/**
 * A phone's card: five of the grid's six columns (`100%` is the row's width inside the grid's margins). As a card's own
 * width where the cards are one under another, and as each column's where they are a row. Whole class names, so Tailwind
 * finds them.
 */
const CARD_WIDTH = 'w-[calc((100%_-_var(--grid-gutter)*5)/6*5_+_var(--grid-gutter)*4)]'
const CARD_COLUMNS = 'motion-safe:auto-cols-[calc((100%_-_var(--grid-gutter)*5)/6*5_+_var(--grid-gutter)*4)]'

/**
 * How it is held, only for a visitor who has not asked for less motion.
 *
 * On a phone the picture and the row of cards stay in the window while the page scrolls the row's length (`--travel`:
 * the cards, the 67px between them and the margin the first starts behind), and the row goes from right to left with it.
 * Each card starts off the window's right edge, where the stylesheet puts it before any script has run.
 *
 * From 768px the picture stays in the window and each card stands in a frame of its own, a window tall, which stays at
 * the window's top once it reaches it: Figma's three frames, the first 546.25px down a module in a window of 800px and
 * each of the others 436px after the one before. So the cards come up one after another, each stops in the middle of
 * the window, and the last stops as the module's foot reaches the window's: the module then scrolls on with all three.
 */
const HELD = {
  track: 'motion-safe:h-[calc(100lvh_+_var(--travel))] md:motion-safe:h-auto',
  background: 'motion-safe:sticky motion-safe:inset-auto motion-safe:top-0 motion-safe:h-lvh',
  cards: [
    'motion-safe:sticky motion-safe:top-0 motion-safe:-mt-[100lvh] motion-safe:h-lvh motion-safe:min-h-fit motion-safe:grid-flow-col motion-safe:content-center motion-safe:justify-start motion-safe:justify-items-stretch motion-safe:gap-x-[67px] motion-safe:overflow-clip motion-safe:py-16',
    CARD_COLUMNS,
    'md:motion-safe:relative md:motion-safe:top-auto md:motion-safe:h-auto md:motion-safe:min-h-0 md:motion-safe:grid-flow-row md:motion-safe:content-start md:motion-safe:items-start md:motion-safe:gap-x-(--grid-gutter) md:motion-safe:overflow-visible md:motion-safe:py-0',
  ].join(' '),
  card: [
    'motion-safe:w-auto motion-safe:translate-x-[calc(100vw_-_var(--grid-margin))]',
    'md:motion-safe:sticky md:motion-safe:top-0 md:motion-safe:h-lvh md:motion-safe:min-h-fit md:motion-safe:translate-none md:motion-safe:items-center md:motion-safe:mt-[calc(50lvh_+_146.25px_+_var(--at)*436px)]',
  ].join(' '),
} as const

/** Under reduced motion by a story's word: none of it. */
const NOT_HELD = { track: '', background: '', cards: '', card: '' } as const

/** What the last look at the page found on a phone: where the module starts, how far the page goes while it is held, and the row's two ends. */
type Measured = { top: number; room: number; from: number; to: number; inside: number; cards: HTMLElement[]; shift: number | null }
const NOTHING: Measured = { top: 0, room: 0, from: 0, to: 0, inside: 0, cards: [], shift: null }

/**
 * MembershipFeature (W116, WQ391; Figma 2324:15166: desktop 2324:15165, mobile 2324:15164): a picture or video that
 * fills the window, with Object/Dark Shade over it, and a card for each membership tier: its line, its name, "From"
 * its cheapest price, three ticked lines and "More info", which goes to the Memberships page. The cards are the
 * Memberships page's own (lib/memberships/feature.ts): an editor sets only the picture.
 *
 * From 768px the picture stays in the window while the cards come up over it, one after another, each on six of the
 * grid's 24 columns (from the third, the tenth and the seventeenth); each stops in the middle of the window, and when
 * the third has, the module scrolls on. Below 768px the picture stays too, and the cards, in a row in the middle of
 * the window, each five of the grid's six columns wide and 67px apart, go from right to left in step with the
 * scrolling: they start off the window's right edge and end with the last on the grid's last five columns. Then the
 * module scrolls on. (How: `HELD`.)
 *
 * The picture is in the Dark mode whatever the section's theme, so the header over it is light. The cards are in the
 * section's.
 *
 * As BackgroundScroll's pictures, a phone's row is moved by a transform alone, in the same step as the page (Lenis says
 * where it has just put it, the browser's scroll event where Lenis is not smoothing), and the page is measured only
 * when something on it, or the window, changes size. Nothing changes size as it moves, so nothing on the page shifts.
 *
 * The cards are a list in their order, each with one link, so the keyboard goes through them from the first. On a
 * phone, where a card the keyboard reaches may be off the window, the page is put where that card is lined up.
 *
 * With reduced motion nothing is held or moved, and the cards are where they end: from 768px in their row, in the
 * middle of a picture as tall as the window; below it, where the row's end would leave only the last in sight, one
 * under another on the picture.
 *
 * A window shorter than a card: the card's frame is as tall as the card, so its foot is seen as the module scrolls on.
 */
export function MembershipFeature({ heading, background, cards: all, moreHref, theme, sectionId, reducedMotion: reducedMotionSet }: MembershipFeatureProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const held = reducedMotionSet === true ? NOT_HELD : HELD
  const cards = all.slice(0, FEATURE_CARDS)
  const headingId = useId()
  const lenis = useLenis()
  const track = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const measured = useRef<Measured>(NOTHING)

  const follow = useCallback(() => {
    const found = measured.current
    if (found.cards.length === 0) return
    const shift = rowShift({ scrolled: window.scrollY - found.top, room: found.room, from: found.from, to: found.to })
    if (shift === found.shift) return
    found.shift = shift
    for (const card of found.cards) card.style.translate = `${shift}px 0`
  }, [])
  useLenis(follow)

  useLayoutEffect(() => {
    const [whole, row] = [track.current, list.current]
    if (!whole || !row || reducedMotion) return
    const wide = window.matchMedia('(min-width: 768px)')
    const elements = [...row.children] as HTMLElement[]
    const clear = () => {
      measured.current = NOTHING
      for (const element of elements) element.style.translate = ''
    }
    const measure = () => {
      const [first, last] = [elements[0], elements.at(-1)]
      // From 768px the stylesheet holds each card by itself: nothing is moved from here.
      if (wide.matches || !first || !last) return clear()
      // `offsetLeft` and `offsetWidth` have no transform in them. The row's margin is the same at both sides, and the
      // first card stands at it: so that is how far in from the right the last one ends.
      const inside = row.clientWidth - first.offsetLeft
      measured.current = {
        top: whole.getBoundingClientRect().top + window.scrollY,
        room: whole.offsetHeight - row.offsetHeight,
        from: row.clientWidth - first.offsetLeft,
        to: inside - last.offsetWidth - last.offsetLeft,
        inside,
        cards: elements,
        shift: null,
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
      clear()
    }
  }, [cards.length, reducedMotion, follow])

  /** The keyboard has reached something in a card that is not wholly in the window (a phone's row): the page goes to where that card is lined up. */
  const reach = (index: number) => (event: FocusEvent<HTMLLIElement>) => {
    const found = measured.current
    const card = found.cards[index]
    const box = event.target.getBoundingClientRect()
    if (!card || found.room <= 0 || (box.left >= 0 && box.right <= window.innerWidth)) return
    const to = found.top + scrolledForShift({ shift: found.inside - card.offsetWidth - card.offsetLeft, room: found.room, from: found.from, to: found.to })
    if (lenis) lenis.scrollTo(to, { immediate: true, force: true })
    else window.scrollTo(0, to)
  }

  if (cards.length === 0) return null
  return (
    <ModuleSection module="membership-feature" theme={theme} sectionId={sectionId} aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">
        {heading ?? MEMBERSHIP_FEATURE_HEADING}
      </h2>
      <div
        ref={track}
        data-membership-feature="track"
        className={`relative isolate [--travel:calc(var(--cards)*((100vw_-_var(--grid-margin)*2_-_var(--grid-gutter)*5)/6*5_+_var(--grid-gutter)*4)_+_(var(--cards)_-_1)*67px_+_var(--grid-margin))] ${held.track}`}
        style={{ '--cards': cards.length } as CSSProperties}
      >
        <div data-membership-feature="background" data-theme="dark" className={`absolute inset-0 overflow-clip rounded-s md:rounded-none ${held.background}`}>
          <HeroMediaFill picture={background.picture} video={background.video} priority={false} reducedMotion={reducedMotion} />
          <div className="pointer-events-none absolute inset-0 bg-object-dark-shade" />
        </div>
        {/* The page is under the pointer between the cards, as it is seen: the picture, with its video's buttons, and the header's colour over it. */}
        <ul
          ref={list}
          data-membership-feature="cards"
          className={`pointer-events-none relative grid justify-items-end gap-y-8 px-16 py-120 md:page-grid md:min-h-lvh md:content-center md:items-center md:justify-items-stretch md:gap-y-0 md:py-80 ${held.cards}`}
        >
          {cards.map((card, index) => (
            <li key={card.id} onFocus={reach(index)} className={`flex ${CARD_WIDTH} md:w-auto md:col-span-6 ${COLUMN[index] ?? ''} ${held.card}`} style={{ '--at': index } as CSSProperties}>
              <MembershipFeatureCard card={card} href={moreHref} className="pointer-events-auto w-full" />
            </li>
          ))}
        </ul>
      </div>
    </ModuleSection>
  )
}
