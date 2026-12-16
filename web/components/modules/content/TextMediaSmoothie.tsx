import { useId } from 'react'

import { Grid } from '@/components/layout/Grid'
import type { TextMediaSmoothieContent } from '@/lib/modules/content'

import { ModuleMedia } from './ModuleMedia'
import { ParagraphWords } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

/** From 768px: the words on ten of the grid's 24 columns and the picture on thirteen, at the grid's edges; Flip=yes swaps their sides. */
const PLACE = {
  no: { copy: 'md:col-start-1', media: 'md:col-start-12' },
  yes: { copy: 'md:col-start-15', media: 'md:col-start-1' },
} as const

type TextMediaSmoothieProps = TextMediaSmoothieContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * TextMediaSmoothie (W95, WQ270; Figma 1634:13487): a smoothie's words beside a tall picture or video (4 by 5), with
 * 120px above and below (80px below 768px). Its name in Text/Primary and its text in Text/Muted Primary are one run of
 * H1: the name is the section's real heading, set in the line, and the text goes on after it. 40px under them the
 * ingredients in Copy 14, on half the words' columns (four of six below 768px).
 *
 * From 768px the words stick exactly as TextMediaSticky's do: level with the picture's top, then 80px under the
 * window's top until the picture has passed. A visitor who asked for less motion gets them at the picture's top, where
 * they scroll with the page. Below 768px the picture is first, whichever way it is flipped, and the words are 32px
 * under it.
 */
export function TextMediaSmoothie({ name, text, ingredients, media, flip, theme, sectionId, reducedMotion }: TextMediaSmoothieProps) {
  const nameId = useId()
  const place = PLACE[flip ? 'yes' : 'no']
  const [first, ...rest] = text
  return (
    <ModuleSection
      module="text-media-smoothie"
      theme={theme}
      sectionId={sectionId}
      data-flip={flip ? 'yes' : 'no'}
      {...(name ? { 'aria-labelledby': nameId } : {})}
      className="py-80 md:py-120"
    >
      <Grid className="gap-y-32">
        <div className={`col-span-full md:col-span-10 md:row-start-1 ${place.copy}`}>
          <div data-smoothie="copy" className="grid grid-cols-6 gap-x-8 gap-y-40 md:motion-safe:sticky md:top-[max(80px,var(--header-room))] md:grid-cols-10">
            {name || first ? (
              <div data-smoothie="text" className="col-span-full text-h1 text-text-muted-primary [&>p+p]:mt-8">
                {name ? (
                  <h2 id={nameId} className="inline text-text-primary">
                    {name}
                  </h2>
                ) : null}
                {name && first ? ' ' : null}
                {first ? (
                  <p className="inline">
                    <ParagraphWords paragraph={first} />
                  </p>
                ) : null}
                {rest.map((paragraph) => (
                  <p key={paragraph.key}>
                    <ParagraphWords paragraph={paragraph} />
                  </p>
                ))}
              </div>
            ) : null}
            {ingredients ? (
              <p data-smoothie="ingredients" className="col-span-4 text-copy-14 text-text-primary md:col-span-5">
                {ingredients}
              </p>
            ) : null}
          </div>
        </div>
        {media ? (
          <div data-smoothie="media" className={`order-first col-span-full md:order-none md:col-span-13 md:row-start-1 ${place.media}`}>
            <ModuleMedia {...media} desktopSizes="54vw" className="aspect-4/5 w-full" {...(reducedMotion === undefined ? {} : { reducedMotion })} />
          </div>
        ) : null}
      </Grid>
    </ModuleSection>
  )
}
