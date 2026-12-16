import type { ReactNode } from 'react'

import { ListSeen } from '@/components/analytics/ListSeen'
import { Grid } from '@/components/layout/Grid'
import { Pagination } from '@/components/ui/navigation/Pagination'
import type { ListedCard } from '@/lib/analytics/items'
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
  /** W106: the same cards as things to buy, for Google Analytics; left out for a list of nothing to buy (the blog). */
  listed?: { name: string; cards: readonly ListedCard[] }
  /** W95b (WQ275): the one line shown in place of the count, the controls and the cards when there is nothing in the list. */
  empty: string
  page: number
  pages: number
  hrefOf: (page: number) => string
}

/**
 * A list of cards with a page of its own, as the Shop (1684:41835), Events (1340:36584) and the Blog (1340:37123) are
 * all drawn: the title in H1, the count and the controls, the cards (64px between rows, 80px from 768px), the pages.
 *
 * With nothing in it (W95b; Figma draws no such list), the title and one line in H2, the size of a content page's
 * intro: no count, and no ALL or SORT, as there is nothing to sort (Wayne, 15 Dec, from pictures).
 */
export function ListingPage({ name, title, count, controls, cards, listed, empty, page, pages, hrefOf }: ListingPageProps) {
  return (
    <section {...{ [`data-${name}`]: 'listing' }} className="flex flex-col gap-80 pt-160 pb-120 md:pt-240">
      <Grid>
        <h1 className="col-span-full px-8 text-h1 text-text-primary">{title}</h1>
      </Grid>
      {cards ? (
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
          <Grid as="ul" className="gap-y-64 md:gap-y-80">
            {cards}
          </Grid>
        </div>
      ) : (
        <Grid>
          <p className="col-span-full px-8 text-h2 text-text-primary">{empty}</p>
        </Grid>
      )}
      <Pagination page={page} pages={pages} hrefOf={hrefOf} />
      {listed ? <ListSeen name={listed.name} cards={listed.cards} /> : null}
    </section>
  )
}
