import { ModuleMedia } from '@/components/modules/content/ModuleMedia'
import { SiteLink } from '@/components/ui/SiteLink'
import type { FeaturedCardContent } from '@/lib/modules/content'

type FeaturedCardProps = Omit<FeaturedCardContent, 'key'> & {
  /** The name's level under what stands above it on the page. */
  headingLevel?: 2 | 3
  /** The keyboard has reached the card's link. */
  onKeyboardFocus?: () => void
  /** For Storybook and tests: as on a touch screen (the name always there), whatever this device has. */
  touch?: boolean
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/** How wide it is drawn: 13 of the grid's 24 columns from 768px, 4 of its 6 below. */
const SIZES = { desktop: '55vw', mobile: '66vw' } as const

/**
 * FeaturedCard (W100, WQ302; Figma 04 Components > Cards, 1982:52080): a large picture or video, 3 by 2 from 768px and
 * 2 by 3 below it, and over its middle its name (H2, in the Dark mode, on Object/Dark Shade).
 * - With a mouse the shade and the name fade in, over the short duration, while the card is pointed at or the keyboard
 *   has reached something in it. On a touch screen they are always there (`feature-shade` in app/globals.css).
 * - A card that goes somewhere is one link, as large as the card and named by the card's name, with the focus ring inside
 *   its edge. A video's own buttons stay above it and can be pressed. One that goes nowhere is a plain picture.
 */
export function FeaturedCard({ name, href, picture, video, headingLevel = 3, onKeyboardFocus, touch = false, reducedMotion }: FeaturedCardProps) {
  const Name = headingLevel === 2 ? 'h2' : 'h3'
  return (
    <div data-featured-card="" className="relative isolate">
      <ModuleMedia
        picture={picture}
        video={video}
        desktopSizes={SIZES.desktop}
        mobileSizes={SIZES.mobile}
        className="aspect-2/3 w-full md:aspect-3/2"
        {...(reducedMotion === undefined ? {} : { reducedMotion })}
      />
      {name ? (
        <div
          data-theme="dark"
          data-featured-shade=""
          {...(touch ? { 'data-shown': '' } : {})}
          className="feature-shade absolute inset-0 z-10 flex items-center justify-center rounded-s bg-object-dark-shade px-24 text-center text-text-primary has-keyboard-focus:outline-2 has-keyboard-focus:-outline-offset-4 has-keyboard-focus:outline-text-primary"
        >
          <Name className="w-full max-w-[346px] text-h2">
            {href ? (
              // The link is the name, and its `after` is the whole card.
              <SiteLink
                href={href}
                onFocus={(event) => {
                  if (event.currentTarget.matches(':focus-visible')) onKeyboardFocus?.()
                }}
                className="outline-none after:absolute after:inset-0"
              >
                {name}
              </SiteLink>
            ) : (
              name
            )}
          </Name>
        </div>
      ) : null}
    </div>
  )
}
