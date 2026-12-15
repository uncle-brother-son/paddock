import type { ReactNode } from 'react'

import { Grid } from '@/components/layout/Grid'
import { Pagination } from '@/components/ui/navigation/Pagination'
import { itemCount } from '@/lib/listing/listing'

type ListingPageProps = {
  /** Which list it is, for the page: `data-shop="listing"`, `data-events="listing"`, `data-blog="listing"`. */
  name: 'shop' | 'events' | 'blog'
  /** Its settings' title: the page's h1. */
  title: string
  /** How many there are in all, not only on this page. */
  count: number
  /** Its ALL and SORT, or SORT alone (each a ListingSelect). */
  controls: ReactNode
  /** The cards, each in an <li> with its columns; null with none. */
  cards: ReactNode
  page: number
  pages: number
  hrefOf: (page: number) => string
}

/**
 * A list of cards with a page of its own, as the Shop (1684:41835), Events (1340:36584) and the Blog (1340:37123) are
 * all drawn: the title in H1, the count and the controls, the cards (64px between rows, 80px from 768px), the pages.
 */
export function ListingPage({ name, title, count, controls, cards, page, pages, hrefOf }: ListingPageProps) {
  return (
    <section {...{ [`data-${name}`]: 'listing' }} className="flex flex-col gap-80 pt-160 pb-120 md:pt-240">
      <Grid>
        <h1 className="col-span-full px-8 text-h1 text-text-primary">{title}</h1>
      </Grid>
      <div className="flex flex-col gap-24">
        <Grid>
          {/* As tall as its label alone: the controls reach 8px above and below it, as drawn. */}
          <div className="col-span-full flex items-center justify-between pl-8">
            <p className="text-label-12 whitespace-nowrap text-text-primary" aria-live="polite">
              {itemCount(count)}
            </p>
            <div className="-my-8 flex items-center gap-8">{controls}</div>
          </div>
        </Grid>
        {cards ? (
          <Grid as="ul" className="gap-y-64 md:gap-y-80">
            {cards}
          </Grid>
        ) : null}
      </div>
      <Pagination page={page} pages={pages} hrefOf={hrefOf} />
    </section>
  )
}
