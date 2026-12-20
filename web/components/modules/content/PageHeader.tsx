import { Grid } from '@/components/layout/Grid'
import type { PageHeaderContent } from '@/lib/modules/content'

import { ModuleMedia } from './ModuleMedia'
import { LeadText, ModuleButtonLink } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

/** The room above and below its words (W93a: 24% of the window's height below them from 768px). */
const ROOM = 'py-160 md:pt-240 md:pb-[24vh]'

type PageHeaderProps = PageHeaderContent & {
  /** The title is the page's heading (its h1) on the page's first PageHeader; on any other it is an h2. */
  headingLevel?: 1 | 2
  /** For Storybook and tests: reduced motion on or off for its videos, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/** With a large image (W95) the stacked words end a column before the small picture, which stands from the grid's 20th. */
const STACKED_BESIDE = 'md:col-span-17 md:col-start-2 md:max-w-[732px] md:px-0'

/** Type=split: the title in the grid's left half and the intro in its right, each 8px in from the grid's edge. */
const SPLIT = { title: 'md:col-span-12 md:col-start-1 md:pr-0', intro: 'md:col-span-12 md:col-start-13 md:pl-0' }

/**
 * Type=stacked: one column from the grid's second column. Figma fixes it at 732px, which is no number of columns
 * (12 are 700): it is that wide wherever the grid has the room.
 */
const STACKED = 'md:col-span-22 md:col-start-2 md:max-w-[732px] md:px-0'

/**
 * PageHeader (W80; Figma "PageHeader", 1460:12636): the page's title in Label 12, its intro in H2 and up to two
 * buttons (Button, Type=secondary), with 240px above and below (160px below 768px).
 * W93a (WQ234): from 768px the room below is 24% of the window's height, not Figma's 240px (216px in Figma's 900
 * window): `vh`, the window's height with a tablet's toolbar hidden, which stays the same as the page scrolls (the
 * site's `dvh`, for what is fixed to the window, changes as the toolbar goes, and the page would move with it). The
 * room above is still 240px, and a phone's is still 160px above and below.
 * - Type=split, from 768px (1460:12634): the title on the left, the intro on the right with the buttons 80px under it.
 * - Type=stacked, from 768px (1648:14887): the title, 40px under it the intro, 40px under that the buttons.
 * - Below 768px both are the same (1460:12635, 1648:14894): the title, 40px under it the intro, 80px under that the
 *   buttons, each 8px in from the grid's edge.
 * Any of the three can be left out.
 *
 * W95 (WQ269): with a large image it is the top of Figma's Our Story (1483:5646, and its phone, 1340:37401): the
 * stacked header, and straight under it the large image (Figma's ArticleImage, Big=yes), from the window's left edge to
 * the end of the grid's 17th column, 3 by 2. Its small picture or video, when it has one, is 4 by 5 on four columns
 * from the 20th, 289px down from the page's top, beside the intro.
 * - From 768px the small one stays there, 289px under the window's top, while the words go and the large image scrolls
 *   past, and lets go when the large image's foot has come up to its own: the two are in this one section, whose foot
 *   is the large image's. A visitor who asked for less motion gets it in its place, where it scrolls with the page.
 * - Below 768px nothing sticks: under the words the small one, four columns wide against the window's right edge, and
 *   80px under that the large image, the whole window's width, 4 by 5.
 */
export function PageHeader({ title, intro, layout, buttons, largeMedia = null, smallMedia = null, theme, sectionId, headingLevel = 1, reducedMotion }: PageHeaderProps) {
  const split = layout === 'split' && !largeMedia
  const stacked = largeMedia && smallMedia ? STACKED_BESIDE : STACKED
  const motion = reducedMotion === undefined ? {} : { reducedMotion }
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  const hasIntro = intro.length > 0 || buttons.length > 0
  const words = (
    <Grid className="gap-y-40">
      {title ? (
        <div className={`col-span-full px-8 ${split ? SPLIT.title : stacked}`}>
          <Heading className="text-label-12 text-text-primary">{title}</Heading>
        </div>
      ) : null}
      {hasIntro ? (
        <div data-page-header="intro" className={`col-span-full flex flex-col gap-80 px-8 ${split ? SPLIT.intro : `${stacked} md:gap-40`}`}>
          <LeadText paragraphs={intro} />
          {buttons.length > 0 ? (
            <div data-page-header="buttons" className="flex flex-wrap gap-8">
              {buttons.map((button) => (
                // W132: two buttons can't both be about the page, so each is then about the page it goes to.
                <ModuleButtonLink key={button.key} button={button} subject={buttons.length === 1 ? title : null} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </Grid>
  )
  if (!largeMedia) {
    return (
      <ModuleSection module="page-header" theme={theme} sectionId={sectionId} data-type={split ? 'split' : 'stacked'} className={ROOM}>
        {words}
      </ModuleSection>
    )
  }
  return (
    <ModuleSection module="page-header" theme={theme} sectionId={sectionId} data-type="stacked" data-large-image="" className="relative">
      <div className={ROOM}>{words}</div>
      {smallMedia ? (
        // From 768px it lies over the whole section, so the small one sticks from the page's top to the large image's
        // foot; a press on what is under it goes through.
        <div className="mb-80 md:pointer-events-none md:absolute md:inset-0 md:z-10 md:mb-0">
          <Grid className="md:h-full">
            <div className="col-span-4 col-start-3 -mr-16 ml-16 md:col-start-20 md:mx-0 md:pt-[289px]">
              <div data-page-header="small" className="md:pointer-events-auto md:motion-safe:sticky md:top-[289px]">
                <ModuleMedia {...smallMedia} desktopSizes="16vw" mobileSizes="61vw" className="aspect-4/5 w-full" {...motion} />
              </div>
            </div>
          </Grid>
        </div>
      ) : null}
      <Grid>
        <div data-page-header="large" className="col-span-full -mx-16 md:col-span-17 md:mr-0">
          <ModuleMedia {...largeMedia} desktopSizes="71vw" className="aspect-4/5 w-full md:aspect-3/2" {...motion} />
        </div>
      </Grid>
    </ModuleSection>
  )
}
