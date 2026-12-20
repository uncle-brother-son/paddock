import { useId } from 'react'

import { ListSeen } from '@/components/analytics/ListSeen'
import { EventCard } from '@/components/components/cards/EventCard'
import { ProductCard } from '@/components/components/cards/ProductCard'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { Grid } from '@/components/layout/Grid'
import { ModuleSection } from '@/components/modules/content/ModuleSection'
import { SiteLink } from '@/components/ui/SiteLink'
import { eventCardItem, productCardItem } from '@/lib/analytics/items'
import type { EventCardView } from '@/lib/events/event'
import type { ModuleButton } from '@/lib/modules/content'
import type { SectionSettings } from '@/lib/modules/section'
import { linkAbout } from '@/lib/routes/link-name'
import { ROW_CARD_SIZES, type ShopCard } from '@/lib/shop/cards'
import { SHOP_ADDRESS } from '@/lib/shop/listing'

import { ProductStrip } from './ProductStrip'

type UpSellRowProps =
  /** Similar Merch, under a product. */
  | { type: 'products'; cards: ShopCard[] }
  | {
      /** Other Events, under an event. */
      type: 'events'
      /** The next upcoming events, never the page's own, up to three. */
      cards: EventCardView[]
      /** Where "All Events" goes: the events list (`/events`, W95); with null the link is not drawn. */
      allHref: string | null
    }
  | {
      /** W116: the row as a page module ("Our Merch" on the home page), under an editor's heading. */
      type: 'merch'
      /** The products an editor picked, or the newest on sale (lib/shop/row.ts). */
      cards: ShopCard[]
      heading: string
      /** The editor's button ("Shop all"): its words and where it goes; with null no link is drawn. */
      link: ModuleButton | null
      /** The module's theme and Section ID. */
      section: SectionSettings
      /** For Storybook and tests: reduced motion on or off for the carousel, whatever the visitor's own setting. */
      reducedMotion?: boolean
    }

/**
 * Figma "UpSellRow" (05 Modules > Shop, 1402:49923): its heading in Label 12 with a link at the right, and 32px
 * beneath them a row of cards, with 120px above and below, and 160px from 768px. With no card to show it is not drawn.
 * - Type=products, Similar Merch (desktop 1402:49922, mobile 1402:49921): "Shop all", and a row of ProductCards to
 *   swipe through, which runs off the window's right edge. A card's width: Figma draws 400 on the desktop, which is
 *   no column of the grid; it is 7 columns (405 on Figma's frame), the nearest (W73, Wayne). On a phone it is 3 of
 *   the 6 columns, as drawn (175). WQ93 amended (Wayne, 27 Nov): the row settles as the GalleryCarousel does, on the
 *   nearest card lined up at the grid's left margin (the browser's own scroll snapping, now always, not only when a
 *   card is near the margin); never forced past its end. Lenis leaves a sideways gesture over it to the browser
 *   (`data-lenis-prevent-horizontal`, as the GalleryCarousel and the rows of cards; an up-and-down one still scrolls
 *   the page smoothly).
 * - Type=events, Other Events (desktop 1402:50607, mobile 1402:50615; on the Event page 1684:41961 and 1684:42029):
 *   "All Events" (WQ60), and the next upcoming events as EventCards: from 768px three across, 8 of the grid's
 *   columns each; below, one under the other, the whole width, 80px apart.
 * - W116, as a page module (Figma's instance 1402:50092, "Our Merch" with "Shop All"; `type: 'merch'`): Type=products
 *   under the heading and the button an editor set in Sanity, in the module's own section (its theme and Section ID),
 *   and its row is a carousel as the site's others are (./ProductStrip.tsx).
 */
export function UpSellRow(props: UpSellRowProps) {
  const moduleId = useId()
  if (props.cards.length === 0) return null
  const products = props.type === 'products'
  const headingId = props.type === 'merch' ? `${moduleId}-heading` : products ? 'similar-merch' : 'other-events'
  const heading = props.type === 'merch' ? props.heading : products ? 'Similar Merch' : 'Other Events'
  const link =
    props.type === 'merch' ? (props.link ? { href: props.link.href, label: props.link.text } : null)
    : products ? { href: SHOP_ADDRESS, label: 'Shop all' }
    : props.allHref ? { href: props.allHref, label: 'All Events' }
    : null
  const inside = (
    <>
      <Grid>
        <div className="col-span-full flex items-center justify-between gap-8 px-8">
          <h2 id={headingId} className="min-w-0 flex-1 text-label-12 text-text-primary">
            {heading}
          </h2>
          {link ? (
            // As the header's buttons (Figma "MenuButton"): 8px round its label, so it reaches 8px above and below the heading's line.
            <SiteLink href={link.href} about={linkAbout(link.label, heading, link.href)} className={`-my-8 shrink-0 ${FRAME_BUTTON}`}>
              <FrameButtonLabel>{link.label}</FrameButtonLabel>
            </SiteLink>
          ) : null}
        </div>
      </Grid>
      {props.type === 'merch' ? (
        <ProductStrip cards={props.cards} label={heading} {...(props.reducedMotion === undefined ? {} : { reducedMotion: props.reducedMotion })} />
      ) : props.type === 'products' ? (
        <ul data-lenis-prevent-horizontal="" className="flex snap-x snap-mandatory gap-8 overflow-x-auto px-16 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {props.cards.map((card) => (
            <li
              key={card.id}
              className="w-[calc((100%_-_var(--grid-gutter)_*_5)_/_6_*_3_+_var(--grid-gutter)_*_2)] shrink-0 snap-start scroll-ml-16 md:w-[calc((100%_-_var(--grid-gutter)_*_23)_/_24_*_7_+_var(--grid-gutter)_*_6)]"
            >
              <ProductCard card={card} sizes={ROW_CARD_SIZES} />
            </li>
          ))}
        </ul>
      ) : (
        <Grid as="ul" className="gap-y-80">
          {props.cards.map((card) => (
            <li key={card.id} className="col-span-full md:col-span-8">
              <EventCard card={card} />
            </li>
          ))}
        </Grid>
      )}
      <ListSeen name={props.type === 'merch' ? heading : products ? 'Similar merch' : 'Other events'} cards={props.type === 'events' ? props.cards.map(eventCardItem) : props.cards.map(productCardItem)} />
    </>
  )
  if (props.type === 'merch') {
    return (
      <ModuleSection module="up-sell-row" theme={props.section.theme} sectionId={props.section.sectionId} aria-labelledby={headingId} className="@container flex flex-col gap-32 py-120 md:py-160">
        {inside}
      </ModuleSection>
    )
  }
  return (
    <section {...(products ? { 'data-shop': 'similar' } : { 'data-event': 'others' })} aria-labelledby={headingId} className="flex flex-col gap-32 py-120 md:py-160">
      {inside}
    </section>
  )
}
