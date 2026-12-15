import { ArticleCard } from '@/components/components/cards/ArticleCard'
import { ListingPage } from '@/components/listing/ListingPage'
import { ShopSelect } from '@/components/shop/ShopSelect'
import { blogAddress, BLOG_SORTS, type BlogCategoryOption, type BlogListing as Listing } from '@/lib/blog/listing'

/** The value of "All" in the category list. No category's slug can be empty. */
const ALL = ''

type BlogListingProps = {
  /** Blog settings' title: the page's h1. */
  title: string
  listing: Listing
  /** The categories with a post in them, in their Order. */
  categories: BlogCategoryOption[]
}

/**
 * The blog at /blog (W95, WQ272; Figma "Blog", 1340:37123, and its phone, 1340:37126): the posts as ArticleCards, three
 * to a row from 768px and one below, newest first. ALL is the categories, SORT is Newest and Oldest; both, and the
 * page, are the address's (lib/blog/listing.ts).
 */
export function BlogListing({ title, listing, categories }: BlogListingProps) {
  const { cards, count, page, pages, category, sort } = listing
  const chosen = category?.slug ?? null
  return (
    <ListingPage
      name="blog"
      title={title}
      count={count}
      controls={
        <>
          <ShopSelect
            name="Category"
            shown={category?.title ?? 'All'}
            value={chosen ?? ALL}
            options={[{ value: ALL, label: 'All', href: blogAddress({ sort }) }, ...categories.map((option) => ({ value: option.slug, label: option.title, href: blogAddress({ category: option.slug, sort }) }))]}
          />
          <ShopSelect name="Sort by" shown="Sort" value={sort} options={BLOG_SORTS.map(({ value, label }) => ({ value, label, href: blogAddress({ category: chosen, sort: value }) }))} />
        </>
      }
      cards={
        cards.length > 0
          ? cards.map((card, index) => (
              <li key={card.id} className="col-span-full md:col-span-8">
                <ArticleCard card={card} priority={index < 3} />
              </li>
            ))
          : null
      }
      empty="No stories yet. Check back soon."
      page={page}
      pages={pages}
      hrefOf={(to) => blogAddress({ category: chosen, sort, page: to })}
    />
  )
}
