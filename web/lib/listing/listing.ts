// W95: what the site's three lists share (the Shop, the events, the blog; Figma's ListingPage): twelve cards to a page, a
// page and a sort in the address, and the count. Each list has its own sorts, filter and address beside its cards.

/** Cards on a page of a list. */
export const LISTING_PAGE_SIZE = 12

/** An address's query, as a page of the site is given it. */
export type AddressParams = Record<string, string | string[] | undefined>

/** One value of the query: the first, when the address says it twice. */
export const oneParam = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/** The page an address asks for: a whole number from 1, or 1. Whether there is such a page is `pageOf`'s to say. */
export function pageParam(value: string | string[] | undefined): number {
  const page = oneParam(value) ?? ''
  return /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1
}

/** The address with each part of a query that is not left out, in the order given. */
export function listAddress(address: string, query: Record<string, string | null>): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) if (value) params.set(name, value)
  const text = params.toString()
  return text ? `${address}?${text}` : address
}

/** One page of the items, which page it is, and how many there are. A page past the last is page 1. */
export function pageOf<Item>(items: readonly Item[], asked: number): { items: Item[]; count: number; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / LISTING_PAGE_SIZE))
  const page = asked <= pages ? asked : 1
  return { items: items.slice((page - 1) * LISTING_PAGE_SIZE, page * LISTING_PAGE_SIZE), count: items.length, page, pages }
}

/** Lowest (1) or highest (-1) price first, in pence; one with no price goes last either way, and equal prices keep their order. */
export const byPence =
  (direction: 1 | -1) =>
  (a: { pence: number | null }, b: { pence: number | null }): number => {
    if (a.pence === null || b.pence === null) return (a.pence === null ? 1 : 0) - (b.pence === null ? 1 : 0)
    return (a.pence - b.pence) * direction
  }

/** "42 Items", "1 Item". */
export const itemCount = (count: number): string => `${count} ${count === 1 ? 'Item' : 'Items'}`
