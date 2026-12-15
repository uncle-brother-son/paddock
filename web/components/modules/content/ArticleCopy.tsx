import { Grid } from '@/components/layout/Grid'
import { RichText } from '@/components/ui/RichText'
import type { ArticleCopyContent } from '@/lib/modules/article'

import { ModuleSection } from './ModuleSection'

/** Figma's ArticleText, Orientation=left (14 columns from the third) and Orientation=center (the middle twelve). */
const PLACE = {
  left: 'md:col-span-14 md:col-start-3',
  center: 'text-center md:col-span-12 md:col-start-7',
} as const

/**
 * ArticleCopy (W95; Figma "ArticleCopyWrapper" holding ArticleTexts, 1663:6197): the written part of an article. Each
 * text is a sub-heading in H2, which can be left out, and 40px under it its words in Copy 14, at the left or centred.
 * 120px above, below and between the texts on every screen; below 768px each is the grid's whole width.
 */
export function ArticleCopy({ texts, theme, sectionId }: ArticleCopyContent) {
  return (
    <ModuleSection module="article-copy" theme={theme} sectionId={sectionId} className="py-120">
      <Grid className="gap-y-120">
        {texts.map((text) => (
          <div key={text.key} data-article-text={text.align} className={`col-span-full flex flex-col gap-40 text-text-primary ${PLACE[text.align]}`}>
            {text.heading ? <h2 className="text-h2">{text.heading}</h2> : null}
            {text.text.length > 0 ? <RichText blocks={text.text} spacing="article" /> : null}
          </div>
        ))}
      </Grid>
    </ModuleSection>
  )
}
