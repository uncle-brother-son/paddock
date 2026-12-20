import { FrameButtonLabel, FrameLink } from '@/components/frame/FrameButton'
import type { ArticleImageSplitContent, MediaMessage } from '@/lib/modules/article'
import { linkAbout } from '@/lib/routes/link-name'

import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'
import { StickyMiddle } from './StickyMiddle'

/**
 * The words over a picture (Figma's Media, Show Message=true): Object/Dark Shade over the whole of it and, over that,
 * the heading (H2), a line (Copy 14) and a MenuButton, 24px apart and at most 346px wide, in the Dark mode.
 *
 * W118 (WQ407): the words stick at the middle of the window while their picture scrolls past, on every width of screen,
 * and stay 24px inside the picture's top and bottom (the `py-24`).
 *
 * W100 (WQ303): with a button, the whole of it is the button's link: the link's `after` covers the picture. So a press
 * anywhere follows it, pointing anywhere shows the button's hover, and a screen reader and the keyboard still meet one
 * link, named by the button's words (W132: "Read more about Muck In"), with the focus ring on the button. The `after` is measured from the words, which
 * stick, so it reaches further than any picture goes, every way (a picture is at most 1.25 times the window's width
 * tall), and the half cuts it off at its edges (`overflow-clip`). A video's own buttons stay above it and can be pressed.
 */
function Message({ heading, text, button }: MediaMessage) {
  return (
    <div data-theme="dark" data-media-message="" className="absolute inset-0 z-10 flex flex-col items-center bg-object-dark-shade px-16 py-24 text-center text-text-primary">
      <StickyMiddle className="flex w-full max-w-[346px] flex-col items-center gap-24">
        {heading ? <h2 className="text-h2">{heading}</h2> : null}
        {text ? <p className="text-copy-14">{text}</p> : null}
        {button ? (
          <FrameLink href={button.href} about={linkAbout(button.text, heading, button.href)} className="after:absolute after:-inset-[200vmax]">
            <FrameButtonLabel>{button.text}</FrameButtonLabel>
          </FrameLink>
        ) : null}
      </StickyMiddle>
    </div>
  )
}

type ArticleImageSplitProps = ArticleImageSplitContent & {
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * ArticleImageSplit (W95; Figma 1666:6878): two pictures or videos, 4 by 5, side by side from 768px and one above the
 * other below it, each with or without a message over it.
 * - Padding=no: they meet, edge to edge of the window, with square corners.
 * - Padding=yes: 16px at each side and 8px between them, with 4px corners.
 * - W97 (WQ288), W118 (WQ407): every blog post ends with one, Padding=yes, of its previous and next posts. With two
 *   posts there is only the other one: it is the left half and the right is empty (each half is 4 by 5, so one can't fill the row).
 */
export function ArticleImageSplit({ sides, padding, theme, sectionId, reducedMotion }: ArticleImageSplitProps) {
  return (
    <ModuleSection module="article-image-split" theme={theme} sectionId={sectionId} data-padding={padding ? 'yes' : 'no'}>
      <div className={`grid grid-cols-1 md:grid-cols-2 ${padding ? 'gap-8 px-16' : ''}`}>
        {sides.map(({ media, message }, index) => (
          <div key={index === 0 ? 'left' : 'right'} data-split="" className={`relative isolate overflow-clip ${padding ? 'rounded-s' : ''}`}>
            <ModuleMedia {...media} desktopSizes="50vw" square={!padding} className="aspect-4/5 w-full" {...(reducedMotion === undefined ? {} : { reducedMotion })} />
            {message ? <Message {...message} /> : null}
          </div>
        ))}
      </div>
    </ModuleSection>
  )
}
