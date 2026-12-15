import { londonDay, yearDayLine } from '@/lib/dates'
import { listAddress, oneParam, pageOf, pageParam, type AddressParams } from '@/lib/listing/listing'
import { sizedImage } from '@/lib/sanity/image'
import { BLOG_ADDRESS } from '@/lib/sanity/links'
import { stillOf } from '@/lib/sanity/media'
import type { BlogPost, BlogPostCard } from '@/lib/sanity/schemas'
import { CARD_RATIO, type CardPicture } from '@/lib/shop/cards'

// W95 (WQ272): the blog's list at /blog, newest first, twelve to a page. Its category, sort and page live in the address
// (?category=&sort=&page=), as the Shop's do. Nothing here reads anything.

export { BLOG_ADDRESS }

/** A date as the blog writes it: "25 October 2026", and its London day for the page's <time>. */
export type ArticleDate = { day: string; line: string }

/** What a post's ArticleHeader shows where it was given nothing of its own. */
export type PostArticle = { title: string; category: string | null; date: ArticleDate | null }

/** The day a post was published, in London; null for something that is no moment. */
export function postDate(publishedAt: string): ArticleDate | null {
  const day = londonDay(publishedAt)
  return day ? { day, line: yearDayLine(day) } : null
}

export const postArticle = (post: Pick<BlogPost, 'title' | 'category' | 'publishedAt'>): PostArticle => ({
  title: post.title,
  category: post.category?.title ?? null,
  date: postDate(post.publishedAt),
})

/** An ArticleCard (Figma 04 Components, 1977:50922): one link to the post. */
export type ArticleCardView = {
  id: string
  href: string
  title: string
  excerpt: string | null
  category: string | null
  date: ArticleDate | null
  /** The featured picture (a video's poster stands for it), or none. */
  picture: CardPicture | null
}

/** A card is a third of a desktop window and the whole of a phone's. The first is the plain `src`. */
const CARD_WIDTHS = [480, 360, 720, 960, 1200] as const

export const ARTICLE_CARD_SIZES = '(min-width: 768px) 33vw, 100vw'

function cardPicture(media: BlogPostCard['media']): CardPicture | null {
  if (!media) return null
  const still = stillOf(media)
  return { ...sizedImage(still.wide, CARD_RATIO, CARD_WIDTHS), alt: still.alt }
}

export const postCard = (post: BlogPostCard): ArticleCardView => ({
  id: post.id,
  href: `${BLOG_ADDRESS}/${post.slug}`,
  title: post.title,
  excerpt: post.excerpt?.trim() || null,
  category: post.category?.title ?? null,
  date: postDate(post.publishedAt),
  picture: cardPicture(post.media),
})

/** A category the list can be filtered by. */
export type BlogCategoryOption = { id: string; title: string; slug: string }

/** The categories with a post in them, in their Order (then by title); one with no address can't be asked for. */
export function blogCategories(posts: BlogPostCard[]): BlogCategoryOption[] {
  const used = new Map(posts.flatMap(({ category }) => (category?.slug ? [[category.id, { ...category, slug: category.slug }] as const] : [])))
  return [...used.values()]
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.title.localeCompare(b.title, 'en-GB'))
    .map(({ id, title, slug }) => ({ id, title, slug }))
}

/** Wayne, 15 Dec: Newest (the default, left out of the address) and Oldest. */
export const BLOG_SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
] as const

export type BlogSort = (typeof BLOG_SORTS)[number]['value']

const DEFAULT_SORT: BlogSort = 'newest'

/** What the address asks for. `category` is a category's slug, or null for All. */
export type BlogQuery = { category: string | null; sort: BlogSort; page: number }

/** The address's query as the blog understands it: an unknown category is All, an unknown sort Newest. */
export function blogQuery(params: AddressParams, categories: BlogCategoryOption[]): BlogQuery {
  const category = oneParam(params.category)
  return {
    category: categories.find((option) => option.slug === category)?.slug ?? null,
    sort: BLOG_SORTS.find((option) => option.value === oneParam(params.sort))?.value ?? DEFAULT_SORT,
    page: pageParam(params.page),
  }
}

/** The blog's address for a category, sort and page, each left out when it is the default. */
export const blogAddress = ({ category = null, sort = DEFAULT_SORT, page = 1 }: Partial<BlogQuery>): string =>
  listAddress(BLOG_ADDRESS, { category, sort: sort === DEFAULT_SORT ? null : sort, page: page > 1 ? String(page) : null })

export type BlogListing = { cards: ArticleCardView[]; count: number; page: number; pages: number; category: BlogCategoryOption | null; sort: BlogSort }

/** Oldest first, by the moment each was published: the list's order, and a post's previous and next (lib/blog/neighbours.ts). */
export const byPublished = (a: BlogPostCard, b: BlogPostCard): number => Date.parse(a.publishedAt) - Date.parse(b.publishedAt)

/** One page of the blog: the category's posts by the moment each was published. */
export function blogListing({ posts, categories, query }: { posts: BlogPostCard[]; categories: BlogCategoryOption[]; query: BlogQuery }): BlogListing {
  const category = categories.find((option) => option.slug === query.category) ?? null
  const inCategory = category ? posts.filter((post) => post.category?.id === category.id) : posts
  const direction = query.sort === 'oldest' ? 1 : -1
  const sorted = [...inCategory].sort((a, b) => byPublished(a, b) * direction)
  const { items, ...place } = pageOf(sorted, query.page)
  return { cards: items.map(postCard), ...place, category, sort: query.sort }
}
