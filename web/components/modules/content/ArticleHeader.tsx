import { Grid } from '@/components/layout/Grid'
import { ShareButton } from '@/components/ui/buttons/ShareButton'
import type { ArticleHeaderContent } from '@/lib/modules/article'

import { ParagraphWords } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

type ArticleHeaderProps = ArticleHeaderContent & {
  /** The title is the page's heading (its h1) on the page's first header; on any other it is an h2. */
  headingLevel?: 1 | 2
}

/**
 * ArticleHeader (W95; Figma 05 Modules > Content, 1663:6196): the category and the date in Label 12, 16px apart, with
 * Share at the right; 40px under them the title in H1, and 40px under that the intro in Copy 16 (8px between its
 * paragraphs, beyond their lines). 14 of the grid's 24 columns from the third, 240px above and below; below 768px the
 * grid's whole width and 160px. Each part can be left out; on a blog post what was not given is the post's own.
 */
export function ArticleHeader({ title, intro, category, date, theme, sectionId, headingLevel = 1 }: ArticleHeaderProps) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  return (
    <ModuleSection module="article-header" theme={theme} sectionId={sectionId} className="py-160 md:py-240">
      <Grid>
        <div data-article-header="copy" className="col-span-full flex flex-col gap-40 text-text-primary md:col-span-14 md:col-start-3">
          <div data-article-header="tags" className="flex items-center justify-between gap-16">
            {/* Each has the style of its own: a text is trimmed to its capitals where it is set, not from what it is in. */}
            <p className="flex flex-wrap gap-x-16 gap-y-8">
              {category ? <span className="text-label-12">{category}</span> : null}
              {date ? (
                <time dateTime={date.day} className="text-label-12 whitespace-nowrap">
                  {date.line}
                </time>
              ) : null}
            </p>
            <ShareButton title={title} />
          </div>
          {title ? <Heading className="text-h1 [overflow-wrap:anywhere]">{title}</Heading> : null}
          {intro.length > 0 ? (
            <div data-article-header="intro" className="text-copy-16 [&>p+p]:mt-8">
              {intro.map((paragraph) => (
                <p key={paragraph.key}>
                  <ParagraphWords paragraph={paragraph} />
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </Grid>
    </ModuleSection>
  )
}
