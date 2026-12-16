import { Grid } from '@/components/layout/Grid'
import type { ArticleImagePairContent } from '@/lib/modules/article'

import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'

/**
 * Where the two stand, by Flip. From 768px the large one is half the grid and the small one five columns, a column in
 * from the other side's edge. Below, the small one is four of six columns: after the large one at the right, or with
 * Flip=yes before it at the left.
 */
const PLACE = {
  no: { large: 'md:col-start-1', small: 'col-start-3 md:col-start-19' },
  yes: { large: 'md:col-start-13', small: 'order-first col-start-1 md:order-none md:col-start-2' },
} as const

type ArticleImagePairProps = ArticleImagePairContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * ArticleImagePair (W95; Figma 1663:6421): a large picture or video, 4 by 5, and a small one (Figma's Show Sticky
 * Media) that, from 768px, stays 16px under the window's top (W107: under a header that stays) until the large one's foot has come up to its own. It is
 * the browser's own sticking, inside the row the large one makes; a visitor who asked for less motion gets the small
 * one at the row's top, where it scrolls with the page. Below 768px nothing sticks: the two are 80px apart. No room of
 * its own above or below.
 */
export function ArticleImagePair({ large, small, flip, theme, sectionId, reducedMotion }: ArticleImagePairProps) {
  const place = PLACE[flip ? 'yes' : 'no']
  const motion = reducedMotion === undefined ? {} : { reducedMotion }
  return (
    <ModuleSection module="article-image-pair" theme={theme} sectionId={sectionId} data-flip={flip ? 'yes' : 'no'}>
      <Grid className="gap-y-80">
        <div data-pair="large" className={`col-span-full md:col-span-12 md:row-start-1 ${place.large}`}>
          <ModuleMedia {...large} desktopSizes="50vw" className="aspect-4/5 w-full" {...motion} />
        </div>
        {small ? (
          <div data-pair="small" className={`col-span-4 md:col-span-5 md:row-start-1 ${place.small}`}>
            <div className="md:motion-safe:sticky md:top-[calc(16px+var(--header-room))]">
              <ModuleMedia {...small} desktopSizes="20vw" mobileSizes="66vw" className="aspect-4/5 w-full" {...motion} />
            </div>
          </div>
        ) : null}
      </Grid>
    </ModuleSection>
  )
}
