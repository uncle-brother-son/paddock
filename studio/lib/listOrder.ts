// W124 (WQ430): the order of the draggable lists (Add-ons, Products). Each document holds its place as a hidden
// `orderRank`, a piece of text the list (@sanity/orderable-document-list) writes when it is dragged: "0|100008:". The
// lowest is first. Here: a rank after the last one, for a new document, and the ranks the lists start with.
//
// No package is imported: the site's tests read this file (web/lib/sanity/list-order.test.ts), and the site is built
// without the Studio's packages.

/** The document types with a draggable list. */
export const ORDERED_TYPES = ['addon', 'product']

export const isOrdered = (type: string): boolean => ORDERED_TYPES.includes(type)

/** The last rank of a type ($type), drafts included: a new document goes after it. Null when none has one. */
export const LAST_RANK_QUERY =
  '*[_type == $type && defined(orderRank)] | order(orderRank desc)[0].orderRank'

/** How far apart two new ranks are: room to drag others between them. */
const STEP = 16
/** The first rank, as the list's own Reset Order gives it: 100008, its digits in base 36. */
const FIRST = parseInt('100008', 36)
/** The list's highest rank is zzzzzz; nothing may reach it. */
const HIGHEST = parseInt('zzzzzz', 36)

const rankOf = (place: number): string => `0|${place.toString(36).padStart(6, '0')}:`

/** A rank after `last`; the first rank of all when there is none. */
export function rankAfter(last: string | null | undefined): string {
  const place = last ? /^0\|([0-9a-z]{6}):[0-9a-z]*$/.exec(last)?.[1] : undefined
  if (!last || !place) return rankOf(FIRST)
  const next = parseInt(place, 36) + STEP
  // Dragging to the end halves the distance to the highest rank each time: with no whole step left, a part of one.
  return next < HIGHEST ? rankOf(next) : `${last}i`
}

/** A document as the seed reads it: every version of each, drafts included. */
export type ListedDocument = {
  _id: string
  _type: string
  _createdAt: string
  name?: string | null
  category?: string | null
  orderRank?: string | null
}

export type RankPatch = {id: string; orderRank: string}
export type ListPlan = {
  /** The list as it will be, first to last: each document's published id and name. */
  order: Array<{id: string; name: string; orderRank: string; isNew: boolean}>
  patches: RankPatch[]
}

const publishedId = (id: string): string => id.replace(/^drafts\./, '')
const words = new Intl.Collator('en')

/** Add-ons as they are listed today: by category, then by name. */
const byCategoryThenName = (a: ListedDocument, b: ListedDocument): number =>
  words.compare(a.category ?? '', b.category ?? '') || words.compare(a.name ?? '', b.name ?? '')

/** Products as the shop shows them today: Shop Settings' Featured Order, then the rest newest first. */
const byFeaturedThenNewest =
  (featured: readonly string[]) =>
  (a: ListedDocument, b: ListedDocument): number => {
    const place = (document: ListedDocument): number => {
      const index = featured.indexOf(publishedId(document._id))
      return index === -1 ? featured.length : index
    }
    return place(a) - place(b) || b._createdAt.localeCompare(a._createdAt)
  }

/**
 * The ranks one list needs: every document without one is put after those that have one, in today's order (a document
 * never published after the published ones). A document and its draft have the same rank. One that has a rank keeps it, so
 * running it again changes nothing.
 */
export function planList(
  documents: readonly ListedDocument[],
  type: 'addon' | 'product',
  featured: readonly string[] = [],
): ListPlan {
  const versions = new Map<string, ListedDocument[]>()
  for (const document of documents) {
    if (document._type !== type) continue
    const id = publishedId(document._id)
    versions.set(id, [...(versions.get(id) ?? []), document])
  }
  const items = [...versions].map(([id, all]) => {
    const published = all.find((one) => one._id === id)
    const shown = published ?? (all[0] as ListedDocument)
    const rank = published?.orderRank ?? all.find((one) => one.orderRank)?.orderRank ?? null
    return {id, all, shown, isPublished: published !== undefined, rank}
  })
  const today = type === 'addon' ? byCategoryThenName : byFeaturedThenNewest(featured)
  const ranked = items
    .flatMap((item) => (item.rank === null ? [] : [{...item, rank: item.rank, isNew: false}]))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
  let last = ranked.at(-1)?.rank ?? null
  const added = items
    .filter((item) => item.rank === null)
    .sort((a, b) => Number(b.isPublished) - Number(a.isPublished) || today(a.shown, b.shown))
    .map((item) => {
      last = rankAfter(last)
      return {...item, rank: last, isNew: true}
    })
  const list = [...ranked, ...added]
  return {
    order: list.map(({id, shown, rank, isNew}) => ({
      id,
      name: (shown.name ?? '(no name)').trim(),
      orderRank: rank,
      isNew,
    })),
    patches: list.flatMap(({all, rank}) =>
      all.filter((one) => !one.orderRank).map((one) => ({id: one._id, orderRank: rank})),
    ),
  }
}
