import type { MetadataRoute } from 'next'

import { readEventsCatalogue } from '@/lib/events/pages'
import { isReservedSlug } from '@/lib/routes/reserved-slugs'
import { readSanity } from '@/lib/sanity/read'
import type { SitemapDocument } from '@/lib/sanity/schemas'
import { findGiftCardPage, readShopCatalogue } from '@/lib/shop/pages'
import { SITE_URL } from '@/lib/site'

// What sitemap.xml lists (W111; docs/build-standards.md, section 2): every public page there is to find, each under the
// live domain whatever host asks, with the day its words last changed in Sanity. The account, the checkout, the
// waiver, the emails' links and the API are not pages to find, and are nowhere here.

export type SitemapContent = {
  /** Sanity's documents with a page of their own, or a listing's settings: published ones only. */
  documents: SitemapDocument[]
  /** The Sanity ids of the products on sale, the gift card left out (it has a page of its own below). */
  products: string[]
  /** The gift card's Sanity id when its page shows, else null. */
  giftCard: string | null
  /** The Sanity ids of the events on sale that have not started. */
  events: string[]
}

type Entry = MetadataRoute.Sitemap[number]

const latest = (documents: SitemapDocument[]): string | undefined => documents.map((one) => one.updatedAt).sort().at(-1)

export function sitemapOf({ documents, products, giftCard, events }: SitemapContent): MetadataRoute.Sitemap {
  const of = (type: SitemapDocument['type']) => documents.filter((one) => one.type === type)
  const page = (pathname: string, updatedAt: string | undefined): Entry => ({ url: `${SITE_URL}${pathname}`, ...(updatedAt === undefined ? {} : { lastModified: updatedAt }) })
  const pages = (type: SitemapDocument['type'], folder: string, shows: (one: SitemapDocument) => boolean = () => true): Entry[] =>
    of(type)
      .filter((one) => one.slug !== null && shows(one))
      .map((one) => page(`${folder}/${one.slug}`, one.updatedAt))
      .sort((a, b) => a.url.localeCompare(b.url))

  // A listing has changed when its own settings have, or anything it lists.
  const onSale = of('product').filter((one) => products.includes(one.id))
  const upcoming = of('event').filter((one) => events.includes(one.id))
  const gift = of('giftCardType').filter((one) => one.id === giftCard)

  return [
    page('/', latest(of('contentPage').filter((one) => one.isHome))),
    // Not the home page, which is at `/`, nor one with an address the site's own routes take (lib/pages/read.ts).
    ...pages('contentPage', '', (one) => !one.isHome && !isReservedSlug(one.slug ?? '')),
    page('/shop', latest([...of('shopSettings'), ...onSale, ...gift])),
    ...(giftCard === null ? [] : [page('/shop/gift-card', latest(gift))]),
    ...pages('product', '/shop', (one) => products.includes(one.id)),
    page('/events', latest([...of('eventsSettings'), ...upcoming])),
    ...pages('event', '/events', (one) => events.includes(one.id)),
    page('/blog', latest([...of('blogSettings'), ...of('blogPost')])),
    ...pages('blogPost', '/blog'),
    ...pages('infoPage', '/info'),
  ]
}

/** The sitemap now. A read that fails throws: a crawler asks again later, and is never told a page has gone. */
export async function readSitemap(): Promise<MetadataRoute.Sitemap> {
  const [documents, shop, giftCard, events] = await Promise.all([readSanity('sitemap'), readShopCatalogue(), findGiftCardPage(), readEventsCatalogue()])
  return sitemapOf({
    documents,
    products: shop.items.map((item) => item.card.id),
    giftCard: giftCard?.giftCard.id ?? null,
    events: events.items.map((item) => item.card.id),
  })
}
