import { POST_DATE, POST_TITLE } from '@/components/modules/content/sample-article'
import { samplePicture } from '@/components/modules/content/sample-media'
import type { ArticleCardView, BlogCategoryOption, BlogListing, BlogQuery } from '@/lib/blog/listing'
import { pageOf } from '@/lib/listing/listing'

// For the Blog stories only: the posts of Figma's Blog list (1340:37123), sixteen of them, with pictures drawn on the
// spot. The site's own come from Sanity (lib/blog/listing.ts makes the cards there).

export const SAMPLE_BLOG_CATEGORIES: BlogCategoryOption[] = [
  { id: 'sauna', title: 'Sauna', slug: 'sauna' },
  { id: 'farm', title: 'The Farm', slug: 'the-farm' },
]

const EXCERPT = 'How Raymond Blanc created a global destination for the culinarily curious'

const card = (id: string, title: string, category: string, date: ArticleCardView['date']): ArticleCardView => ({
  id,
  href: `/blog/${id}`,
  title,
  excerpt: EXCERPT,
  category,
  date,
  picture: { ...samplePicture(400, 500).desktop, alt: 'A sample picture' },
})

/** Newest first: Figma's three, then thirteen more a day apart. */
export const SAMPLE_POST_CARDS: ArticleCardView[] = [
  card('more-than-hot-and-cold', POST_TITLE, 'Sauna', POST_DATE),
  card('muck-in', 'Muck In', 'The Farm', { day: '2026-10-22', line: '22 October 2026' }),
  card('seasons-change', 'Seasons Change', 'The Farm', { day: '2026-10-17', line: '17 October 2026' }),
  ...Array.from({ length: 13 }, (_, index) => {
    const day = 15 - index
    return card(`post-${index + 4}`, index % 2 ? 'Muck In' : 'Seasons Change', index % 2 ? 'The Farm' : 'Sauna', { day: `2026-10-${String(day).padStart(2, '0')}`, line: `${day} October 2026` })
  }),
]

/** One page of the sample blog, for what the address asks for. */
export function sampleBlogListing(query: Partial<BlogQuery> = {}, posts = SAMPLE_POST_CARDS): BlogListing {
  const category = SAMPLE_BLOG_CATEGORIES.find((option) => option.slug === query.category) ?? null
  const sort = query.sort ?? 'newest'
  const inCategory = category ? posts.filter((post) => post.category === category.title) : posts
  const { items, ...place } = pageOf(sort === 'oldest' ? [...inCategory].reverse() : inCategory, query.page ?? 1)
  return { cards: items, ...place, category, sort }
}
