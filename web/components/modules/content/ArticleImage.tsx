import { Grid } from '@/components/layout/Grid'
import type { ArticleImageContent } from '@/lib/modules/article'

import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'

type ArticleImageProps = ArticleImageContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * ArticleImage (W95; Figma 1663:6357, Big=no): one picture or video, 3 by 2, on 15 of the grid's 24 columns: to the
 * grid's right edge, or its left with Flip=yes. Below 768px it is the grid's whole width. It has no room of its own
 * above or below: the modules round it have theirs. (Big=yes is PageHeader's large image: PageHeader.tsx.)
 */
export function ArticleImage({ media, flip, theme, sectionId, reducedMotion }: ArticleImageProps) {
  return (
    <ModuleSection module="article-image" theme={theme} sectionId={sectionId} data-flip={flip ? 'yes' : 'no'}>
      <Grid>
        <div className={`col-span-full md:col-span-15 ${flip ? 'md:col-start-1' : 'md:col-start-10'}`}>
          <ModuleMedia {...media} desktopSizes="62vw" className="aspect-3/2 w-full" {...(reducedMotion === undefined ? {} : { reducedMotion })} />
        </div>
      </Grid>
    </ModuleSection>
  )
}
