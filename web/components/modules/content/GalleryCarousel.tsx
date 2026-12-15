'use client'

import type { CSSProperties } from 'react'

import type { GalleryCarouselContent } from '@/lib/modules/content'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { HeroMediaFill } from './HeroMedia'
import { ModuleSection } from './ModuleSection'
import { useDraggedStrip } from './useDraggedStrip'

/** A picture wider than it is tall is a landscape one; any other (a square too) an upright one (WQ89 amended). */
const kindOf = (shape: number): 'wide' | 'upright' => (shape > 1 ? 'wide' : 'upright')

/** Each picture's own shape: below 768px its shape for phones, from 768px its shape for desktops (app/globals.css: `gallery-item`). */
const SHAPE = '[--gallery-shape:var(--gallery-shape-phone)] md:[--gallery-shape:var(--gallery-shape-desktop)]'

/** How wide a picture of each kind is, on each width of screen: the grid's columns for an upright one, or for a landscape one. */
const SPAN = {
  phone: { upright: '[--gallery-span:var(--gallery-upright)]', wide: '[--gallery-span:var(--gallery-wide)]' },
  desktop: { upright: 'md:[--gallery-span:var(--gallery-upright)]', wide: 'md:[--gallery-span:var(--gallery-wide)]' },
} as const

/**
 * How wide each kind is drawn, as a share of the window, rounded up so the browser fetches a sharp enough file: below
 * 768px 5 of the grid's 6 columns (at most 80% of a phone's width) or all 6; from 768px 7 or 9 of its 24.
 */
const SIZES = { phone: { upright: '80vw', wide: '100vw' }, desktop: { upright: '30vw', wide: '38vw' } } as const

type GalleryCarouselProps = GalleryCarouselContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
  /** The strip's name for a screen reader. */
  label?: string
}

/**
 * GalleryCarousel (W80, WQ82; Figma "GalleryCarousel", 1627:5520, which was GalleryThreeUp): a row of pictures and
 * videos on one line, each keeping its own shape, centred on that line, starting at the grid's left margin and
 * running off the right of the window. No arrows, no dots, no loop.
 *
 * Sizes (the `gallery-strip` and `gallery-item` utilities in app/globals.css; WQ89 amended, Wayne, 27 Nov, as
 * wild.as/about): any number of pictures and videos of any shape, never cropped. An upright or square one is 7 of the
 * grid's 24 columns wide and a landscape one 9 (below 768px 5 and all 6 of its 6), and each is as tall as its own
 * shape makes it, so heights vary: a panorama is short, a tall photo tall (no cap). One empty column between two
 * pictures from 768px, 8px below.
 *
 * It is the browser's own sideways scrolling, so a finger swipes it as it does any row, with the phone's own
 * momentum, and a trackpad's sideways swipe moves it too (Lenis leaves a sideways gesture over it alone; an
 * up-and-down one still scrolls the page smoothly).
 *
 * It settles on a picture (WQ93, Wayne, 27 Nov; as wild.as/about, a slider and not a free one): however it is moved,
 * it comes to rest with the nearest picture lined up at the grid's left margin (`gallery-strip`: each picture snaps by
 * its start, the grid's margin in from the strip's edge). It is never forced past its end: there the last pictures
 * stop short of the margin. How a mouse, a finger and the keyboard move it is `useDraggedStrip` (W100: FeatureGallery
 * moves by the same).
 * A video is drawn as HeroMedia draws one (WQ35, WQ43), with its own buttons, which a press still reaches.
 */
export function GalleryCarousel({ items, theme, sectionId, reducedMotion: reducedMotionSet, label = 'Gallery' }: GalleryCarouselProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const { strip, moves, cursor } = useDraggedStrip({ several: items.length > 1, reducedMotion, pressEndsOutside: true })

  return (
    <ModuleSection module="gallery-carousel" theme={theme} sectionId={sectionId} className="@container">
      {/* The strip is the window's whole width, so its focus ring is drawn just inside its edge, where it can be seen. */}
      <div ref={strip} role="group" aria-label={label} {...moves} className={`gallery-strip -outline-offset-2 select-none ${cursor}`}>
        <div data-gallery="row" className="gallery-row">
          {items.map((item) => (
            <div
              key={item.key}
              data-gallery="item"
              data-phone={kindOf(item.shape.phone)}
              data-desktop={kindOf(item.shape.desktop)}
              style={{ '--gallery-shape-phone': item.shape.phone, '--gallery-shape-desktop': item.shape.desktop } as CSSProperties}
              className={`gallery-item relative overflow-clip rounded-s bg-object-product-bg ${SHAPE} ${SPAN.phone[kindOf(item.shape.phone)]} ${SPAN.desktop[kindOf(item.shape.desktop)]}`}
            >
              <HeroMediaFill
                picture={item.picture}
                video={item.video}
                priority={false}
                reducedMotion={reducedMotion}
                desktopSizes={SIZES.desktop[kindOf(item.shape.desktop)]}
                mobileSizes={SIZES.phone[kindOf(item.shape.phone)]}
              />
            </div>
          ))}
        </div>
      </div>
    </ModuleSection>
  )
}
