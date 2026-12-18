'use client'

import { ProductCard } from '@/components/components/cards/ProductCard'
import { useDraggedStrip } from '@/components/modules/content/useDraggedStrip'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'
import { ROW_CARD_SIZES, type ShopCard } from '@/lib/shop/cards'

type ProductStripProps = {
  cards: ShopCard[]
  /** What the row is called for a screen reader: the module's heading. */
  label: string
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * The row of an UpSellRow page module (W116; Figma 1402:49922, 1402:49921): ProductCards 8px apart, each 7 of the
 * grid's 24 columns from 768px and 3 of its 6 below (as the Similar Merch row), running off the window's right edge.
 *
 * It is a carousel as the site's others are (`useDraggedStrip`: GalleryCarousel's and FeatureGallery's): a finger and a
 * trackpad swipe it and the browser lines the nearest card up at the grid's left margin; a mouse drags it and it glides
 * on to the next card; while there is more than the window shows it takes focus, and the arrow keys move it a card at
 * a time. A drag is never a press on a card. The section round it must be a size container (`@container`): a card's
 * width is worked out from it.
 */
export function ProductStrip({ cards, label, reducedMotion: reducedMotionSet }: ProductStripProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const { strip, moves, cursor } = useDraggedStrip({ several: cards.length > 1, reducedMotion: reducedMotionSet ?? visitorReducedMotion })
  return (
    <div
      ref={strip}
      role="group"
      aria-label={label}
      data-up-sell="strip"
      {...moves}
      className={`snap-x snap-mandatory scroll-pl-(--grid-margin) overflow-x-auto overscroll-x-contain -outline-offset-2 select-none [scrollbar-width:none] data-script-moves:snap-none [&::-webkit-scrollbar]:hidden ${cursor}`}
    >
      <ul className="flex w-max gap-8 px-16">
        {cards.map((card) => (
          <li
            key={card.id}
            className="w-[calc((100cqw_-_var(--grid-margin)*2_-_var(--grid-gutter)*5)/6*3_+_var(--grid-gutter)*2)] shrink-0 snap-start md:w-[calc((100cqw_-_var(--grid-margin)*2_-_var(--grid-gutter)*23)/24*7_+_var(--grid-gutter)*6)]"
          >
            <ProductCard card={card} sizes={ROW_CARD_SIZES} />
          </li>
        ))}
      </ul>
    </div>
  )
}
