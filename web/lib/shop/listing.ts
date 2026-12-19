import { byPence, listAddress, LISTING_PAGE_SIZE, oneParam, pageOf, pageParam, type AddressParams } from '@/lib/listing/listing'

import type { ShopCard, ShopCategoryOption, ShopItem } from './cards'

// W74: the Shop's category, sort and page (WQ37, WQ38). All three live in the address (?category=&sort=&page=), so a
// filtered, sorted page can be shared and crawled. A value the shop doesn't know falls back to the default: never an
// error. Nothing here reads anything. W95: what it shares with the events list and the blog is lib/listing/listing.ts.

export { itemCount } from '@/lib/listing/listing'

export const SHOP_ADDRESS = '/shop'

/** Cards on a page of the Shop. */
export const SHOP_PAGE_SIZE = LISTING_PAGE_SIZE

/** WQ38: the sorts, as the list shows them. Featured is the default and is left out of the address. */
export const SHOP_SORTS = [
  { value: 'featured', label: 'Featured' },
  { value: 'new-in', label: 'New in' },
  { value: 'price-asc', label: 'Price low to high' },
  { value: 'price-desc', label: 'Price high to low' },
] as const

export type ShopSort = (typeof SHOP_SORTS)[number]['value']

export const DEFAULT_SORT: ShopSort = 'featured'

/** What the address asks for. `category` is a category's slug, or null for All. */
export type ShopQuery = { category: string | null; sort: ShopSort; page: number }

/**
 * The address's query as the shop understands it. An unknown category is All, an unknown sort is Featured, and a
 * page that is not a whole number from 1 is page 1. Whether the page exists is `shopListing`'s to say.
 */
export function shopQuery(params: AddressParams, categories: ShopCategoryOption[]): ShopQuery {
  const category = oneParam(params.category)
  const sort = oneParam(params.sort)
  return {
    category: categories.some((option) => option.slug === category) ? (category ?? null) : null,
    sort: SHOP_SORTS.find((option) => option.value === sort)?.value ?? DEFAULT_SORT,
    page: pageParam(params.page),
  }
}

/** The Shop's address for a category, sort and page, each left out when it is the default. */
export function shopAddress({ category = null, sort = DEFAULT_SORT, page = 1 }: Partial<ShopQuery>): string {
  return listAddress(SHOP_ADDRESS, { category, sort: sort === DEFAULT_SORT ? null : sort, page: page > 1 ? String(page) : null })
}

/**
 * The items in a sort's order (WQ38). `items` come newest first, which is New in. Featured (W124, WQ430): the products as
 * they are dragged in the Studio's list, then any with no place in it by New in, and the gift card last. Price: what a
 * non-member pays.
 */
export function sortedItems(items: ShopItem[], sort: ShopSort): ShopItem[] {
  if (sort === 'new-in') return items
  if (sort === 'price-asc') return [...items].sort(byPence(1))
  if (sort === 'price-desc') return [...items].sort(byPence(-1))
  // A rank is compared letter by letter, as Sanity compares it. The sort keeps New in's order where neither goes first.
  return [...items].sort(({ rank: a }, { rank: b }) => (a === b ? 0 : b === null || (a !== null && a < b) ? -1 : 1))
}

export type ShopListing = {
  /** The cards of this page. */
  cards: ShopCard[]
  /** How many items the category holds, on every page: "42 Items". */
  count: number
  page: number
  pages: number
  category: ShopCategoryOption | null
  sort: ShopSort
}

type ListingContent = { items: ShopItem[]; categories: ShopCategoryOption[]; query: ShopQuery }

/** One page of the Shop: the category's items, sorted, twelve to a page. A page past the last is page 1. */
export function shopListing({ items, categories, query }: ListingContent): ShopListing {
  const category = categories.find((option) => option.slug === query.category) ?? null
  const inCategory = category ? items.filter((item) => item.category === category.id) : items
  const sorted = sortedItems(inCategory, query.sort)
  const { items: shown, ...place } = pageOf(sorted, query.page)
  return {
    cards: shown.map((item) => item.card),
    ...place,
    category,
    sort: query.sort,
  }
}
