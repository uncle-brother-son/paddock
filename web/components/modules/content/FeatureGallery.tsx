'use client'

import { useLayoutEffect, useRef, type CSSProperties } from 'react'

import { FeaturedCard } from '@/components/components/cards/FeaturedCard'
import type { FeatureGalleryContent } from '@/lib/modules/content'
import { loopOf, sameCardAtHome, slotNearest } from '@/lib/modules/loop'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { ModuleButtonLink } from './ModuleParts'
import { ModuleSection } from './ModuleSection'
import { SCRIPT_MOVES, useDraggedStrip } from './useDraggedStrip'

type FeatureGalleryProps = FeatureGalleryContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
  /** For Storybook and tests: as on a touch screen (each card's name always there), whatever this device has. */
  touch?: boolean
}

/** How long the strip has not moved before it is at rest. Milliseconds. */
const AT_REST_AFTER = 150

/** Where a card stands (the `feature-card` utility): its place's number in the strip. */
const SLOT = '--feature-slot'

/** From one card to the next: a card and the gap after it. Pixels; 0 for one card alone. */
const pitchOf = (strip: HTMLElement): number => {
  const [first, second] = strip.firstElementChild?.children ?? []
  return first && second ? second.getBoundingClientRect().left - first.getBoundingClientRect().left : 0
}

/**
 * FeatureGallery (W100, WQ302; Figma "FeatureGallery", 1978:51583): a small heading, a row of FeaturedCards with one in
 * the middle of the window and its neighbours cut off by the window's edges, and a button, 40px apart and centred, with
 * 160px above and below. A card is 13 of the grid's 24 columns wide with one empty column between two (4 of 6 below
 * 768px, 8px apart), by the `feature-strip`, `feature-row`, `feature-slot` and `feature-card` utilities in
 * app/globals.css. The first card is in the middle to begin with, the last one at its left.
 *
 * It is moved as a GalleryCarousel is, by the same code (`useDraggedStrip`): a finger swipes it, a mouse drags it and it
 * glides on, the arrow keys move it one card, and it always comes to rest with a card in the middle. A drag is never a
 * press on a card's link.
 *
 * It goes round for ever, both ways (lib/modules/loop.ts). The strip is a long run of empty places and every card is there
 * once, so nothing is read twice: `place` puts each card at its own place nearest the middle, which only ever moves one that
 * is out of sight. Once the strip has come to rest it goes back to the same card near the start of the run (`goHome`),
 * which changes nothing on screen, so the run never ends. It waits for rest, as a phone would end its own swipe if the
 * strip were moved under it. With two cards there is none for both sides, so they do not go round: the row ends at the
 * second. One card is alone in the middle and does not move.
 *
 * A card the keyboard reaches comes to the middle.
 */
export function FeatureGallery({ heading, cards, button, theme, sectionId, reducedMotion: reducedMotionSet, touch = false }: FeatureGalleryProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const count = cards.length
  const { slots, endless } = loopOf(count)
  const { strip, moves, cursor, moveTo, putAt, handBack } = useDraggedStrip({ several: count > 1, reducedMotion, endless, pressEndsOutside: true })
  const row = useRef<HTMLUListElement>(null)

  // Before the first paint, so the strip is never seen at its very start, where there is nothing further to the left.
  useLayoutEffect(() => {
    const element = strip.current
    const items = row.current
    if (!element || !items || !endless) return
    let pitch = pitchOf(element)
    let middle = 0
    let resting = 0
    let held = false

    const place = () => {
      // Not on the page yet: nothing has a width.
      if (pitch === 0) return
      middle = element.scrollLeft / pitch
      for (const [card, item] of [...items.children].entries()) (item as HTMLElement).style.setProperty(SLOT, String(slotNearest(card, middle, count)))
    }
    const goHome = () => {
      if (pitch === 0) return
      const slot = Math.round(element.scrollLeft / pitch)
      const home = sameCardAtHome(slot, count)
      if (home !== slot) putAt(element.scrollLeft + (home - slot) * pitch)
      place()
    }
    const restSoon = () => {
      window.clearTimeout(resting)
      resting = window.setTimeout(() => {
        if (held || element.hasAttribute(SCRIPT_MOVES)) restSoon()
        else goHome()
      }, AT_REST_AFTER)
    }
    const scrolled = () => {
      place()
      restSoon()
    }
    const hold = () => {
      held = true
    }
    const letGo = () => {
      held = false
    }
    // The window has changed width, and every place with it: the card that was in the middle stays there.
    const resized = () => {
      const now = pitchOf(element)
      if (now === pitch) return
      const slot = Math.round(middle)
      pitch = now
      handBack()
      putAt(slot * pitch)
      goHome()
    }

    goHome()
    const sizes = new ResizeObserver(resized)
    sizes.observe(element)
    const listening = new AbortController()
    const listen = { passive: true, signal: listening.signal }
    element.addEventListener('scroll', scrolled, listen)
    // While a finger or a mouse has the strip it is left where it is. A finger's pointer is taken away once the browser
    // scrolls by it, so a finger is followed by its touches.
    element.addEventListener('pointerdown', hold, listen)
    element.addEventListener('touchstart', hold, listen)
    for (const name of ['pointerup', 'touchend', 'touchcancel'] as const) window.addEventListener(name, letGo, listen)
    return () => {
      window.clearTimeout(resting)
      sizes.disconnect()
      listening.abort()
    }
  }, [strip, endless, count, putAt, handBack])

  /** Brings a card to the middle: it is as far from the row's first place as the strip is scrolled when it is there. */
  const bring = (card: number) => {
    const first = strip.current?.firstElementChild?.firstElementChild
    const item = row.current?.children[card]
    if (first && item) moveTo(item.getBoundingClientRect().left - first.getBoundingClientRect().left, false)
  }

  return (
    <ModuleSection module="feature-gallery" theme={theme} sectionId={sectionId} className="@container flex flex-col items-center gap-40 py-160">
      {heading ? <h2 className="px-16 text-center text-label-12 text-text-primary">{heading}</h2> : null}
      {/* The strip is the window's whole width, so its focus ring is drawn just inside its edge, where it can be seen. */}
      <div ref={strip} role="group" aria-label={heading ?? 'Gallery'} {...moves} className={`feature-strip w-full -outline-offset-2 select-none ${cursor}`}>
        {/* The places the strip rests at, with nothing in them: they say how long it is and where the browser snaps. */}
        <div aria-hidden="true" data-feature-gallery="row" className="feature-row">
          {Array.from({ length: slots }, (_, slot) => (
            <div key={slot} className="feature-slot aspect-2/3 md:aspect-3/2" />
          ))}
        </div>
        <ul ref={row}>
          {cards.map(({ key, ...card }, index) => (
            <li key={key} data-feature-gallery="card" style={{ [SLOT]: endless ? slotNearest(index, 0, count) : index } as CSSProperties} className="feature-card">
              <FeaturedCard {...card} headingLevel={heading ? 3 : 2} onKeyboardFocus={() => bring(index)} touch={touch} {...(reducedMotionSet === undefined ? {} : { reducedMotion: reducedMotionSet })} />
            </li>
          ))}
        </ul>
      </div>
      {button ? <ModuleButtonLink button={button} /> : null}
    </ModuleSection>
  )
}
