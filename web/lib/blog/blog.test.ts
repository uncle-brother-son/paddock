import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import type { BlogPostCard } from '@/lib/sanity/schemas'

import { BLOG_ADDRESS, BLOG_SORTS, blogAddress, blogCategories, blogListing, blogQuery, postArticle, postCard, postDate } from './listing'
import { shareLinks } from './share'

// Brief W95 (WQ272; Wayne, 15 Dec: categories are documents, as the Shop's; Sort offers Newest and Oldest; no Instagram
// in Share): the blog's list at /blog, a post at /blog/[slug], and where a post can be shared.

const fetched = vi.hoisted(() => vi.fn())
vi.mock('@sanity/client', () => ({ createClient: () => ({ fetch: fetched }) }))
vi.mock('next/server', () => ({ connection: async () => undefined }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), cache: <T>(read: T) => read }))

const { findBlogPost, readBlog } = await import('./pages')

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fetched.mockReset()
})

const SAUNA = { id: 'cat-sauna', title: 'Sauna', slug: 'sauna', order: 2 }
const FARM = { id: 'cat-farm', title: 'The Farm', slug: 'the-farm', order: 1 }

const post = (id: string, publishedAt: string, over: Partial<BlogPostCard> = {}): BlogPostCard => ({
  id,
  title: `Post ${id}`,
  slug: `post-${id}`,
  publishedAt,
  excerpt: 'A few words.',
  category: SAUNA,
  media: null,
  ...over,
})

describe("a post's card", () => {
  it('its title, words, category and date, and its featured picture (a video\'s poster stands for it)', () => {
    const picture = { ref: 'image-a-800x1000-jpg', width: 800, height: 1000, alt: 'Steam', crop: null, hotspot: null }
    const card = postCard(post('1', '2026-10-25T09:00:00Z', { media: { kind: 'image', image: picture } }))
    expect(card).toMatchObject({ id: '1', href: '/blog/post-1', title: 'Post 1', excerpt: 'A few words.', category: 'Sauna', date: { day: '2026-10-25', line: '25 October 2026' } })
    expect(card.picture?.alt).toBe('Steam')
    expect(postCard(post('2', '2026-10-25T09:00:00Z', { category: null, excerpt: ' ' }))).toMatchObject({ category: null, excerpt: null, picture: null })
  })

  it('its date is the London day: half past midnight in summer is that day, though it is the day before in UTC', () => {
    expect(postDate('2026-06-30T23:30:00Z')).toEqual({ day: '2026-07-01', line: '1 July 2026' })
    expect(postDate('not a moment')).toBeNull()
  })
})

describe('the list', () => {
  const posts = [post('c', '2026-12-01T09:00:00Z', { category: FARM }), post('a', '2026-10-01T09:00:00Z'), post('b', '2026-11-01T09:00:00Z')]

  it('Newest first unless Oldest is chosen', () => {
    expect(BLOG_SORTS.map((sort) => sort.label)).toEqual(['Newest', 'Oldest'])
    const order = (sort: 'newest' | 'oldest') => blogListing({ posts, categories: blogCategories(posts), query: { category: null, sort, page: 1 } }).cards.map((card) => card.id)
    expect(order('newest')).toEqual(['c', 'b', 'a'])
    expect(order('oldest')).toEqual(['a', 'b', 'c'])
  })

  it('the categories with a post in them, in their Order; one with none, or with no address, is not offered', () => {
    expect(blogCategories(posts)).toEqual([
      { id: 'cat-farm', title: 'The Farm', slug: 'the-farm' },
      { id: 'cat-sauna', title: 'Sauna', slug: 'sauna' },
    ])
    expect(blogCategories([post('a', '2026-10-01T09:00:00Z', { category: { ...FARM, slug: null } }), post('b', '2026-10-01T09:00:00Z', { category: null })])).toEqual([])
  })

  it('a category: only its posts, and its count', () => {
    const listing = blogListing({ posts, categories: blogCategories(posts), query: { category: 'sauna', sort: 'newest', page: 1 } })
    expect([listing.cards.map((card) => card.id), listing.count, listing.category?.title]).toEqual([['b', 'a'], 2, 'Sauna'])
  })

  it('its address: an unknown category is All, an unknown sort is Newest, and each default is left out', () => {
    expect(BLOG_ADDRESS).toBe('/blog')
    const categories = blogCategories(posts)
    expect(blogQuery({}, categories)).toEqual({ category: null, sort: 'newest', page: 1 })
    expect(blogQuery({ category: 'sauna', sort: 'oldest', page: '2' }, categories)).toEqual({ category: 'sauna', sort: 'oldest', page: 2 })
    expect(blogQuery({ category: 'gone', sort: 'price', page: 'x' }, categories)).toEqual({ category: null, sort: 'newest', page: 1 })
    expect(blogAddress({})).toBe('/blog')
    expect(blogAddress({ category: 'sauna', sort: 'oldest', page: 2 })).toBe('/blog?category=sauna&sort=oldest&page=2')
  })

  it('twelve to a page; a page past the last is page 1', () => {
    const many = Array.from({ length: 13 }, (_, index) => post(`p${index}`, `2026-10-${String(index + 1).padStart(2, '0')}T09:00:00Z`))
    const query = { category: null, sort: 'newest' as const }
    expect(blogListing({ posts: many, categories: [], query: { ...query, page: 2 } })).toMatchObject({ count: 13, page: 2, pages: 2 })
    expect(blogListing({ posts: many, categories: [], query: { ...query, page: 3 } }).page).toBe(1)
  })

  it("is read from Sanity: the published posts that have an address, with the blog's own settings", async () => {
    fetched.mockImplementation(async (query: string) => {
      if (query === reads.blogPosts.query) return answers.blogPosts
      if (query === reads.blogSettings.query) return answers.blogSettings
      throw new Error(`A read the blog should not make: ${query.slice(0, 60)}`)
    })
    const { settings, posts: read, categories } = await readBlog()
    expect(settings).toEqual(answers.blogSettings)
    expect(read.map((one) => one.slug)).toEqual(answers.blogPosts.map((one) => one.slug))
    expect(categories.map((one) => one.title)).toEqual(['The Farm', 'Sauna'])
    expect(reads.blogPosts.query).toContain('!(_id in path("drafts.**"))')
    expect(reads.blogPosts.query).toContain('defined(slug.current)')
  })
})

describe('a post, at /blog/[slug]', () => {
  const sanity = (posts: Record<string, unknown>, moved: Record<string, { slug: string; isHome: boolean }> = {}) =>
    fetched.mockImplementation(async (query: string, params: { slug?: string; type?: string }) => {
      if (query === reads.blogPost.query) return posts[params.slug ?? ''] ?? null
      if (query === reads.movedSlug.query) return moved[`${params.type} ${params.slug}`] ?? null
      throw new Error(`A read a post should not make: ${query.slice(0, 60)}`)
    })

  it('published: its page; its old slug: where it is now (a 308); any other slug: nothing (a 404)', async () => {
    sanity({ [answers.blogPost.slug]: answers.blogPost }, { 'blogPost whisking': { slug: answers.blogPost.slug, isHome: false } })
    expect((await findBlogPost(answers.blogPost.slug)).page?.id).toBe(answers.blogPost.id)
    expect(await findBlogPost('whisking')).toEqual({ page: null, movedTo: `/blog/${answers.blogPost.slug}` })
    expect(await findBlogPost('no-such-post')).toEqual({ page: null, movedTo: null })
  })

  it('a post that could not be read is an error, never a "not found"', async () => {
    fetched.mockRejectedValue(new Error('Sanity is away'))
    await expect(findBlogPost('any')).rejects.toThrow('Sanity is away')
  })

  it('what its ArticleHeader falls back to: its own title, category and date', () => {
    expect(postArticle({ title: 'More Than Hot & Cold', category: SAUNA, publishedAt: '2026-10-25T09:00:00Z' })).toEqual({ title: 'More Than Hot & Cold', category: 'Sauna', date: { day: '2026-10-25', line: '25 October 2026' } })
    expect(postArticle({ title: 'Untold', category: null, publishedAt: '2026-10-25T09:00:00Z' }).category).toBeNull()
  })
})

describe('Share (Wayne, 15 Dec: Facebook, X and WhatsApp; Instagram has no web address to share to)', () => {
  it('each goes to its own share page with the page\'s address and title, written safely', () => {
    const links = shareLinks({ url: 'https://thepaddockwellnessclub.co.uk/blog/more-than-hot-and-cold', title: 'More Than Hot & Cold' })
    expect(links.map((link) => link.name)).toEqual(['Facebook', 'X', 'WhatsApp'])
    expect(links.map((link) => new URL(link.href).hostname)).toEqual(['www.facebook.com', 'x.com', 'wa.me'])
    const [facebook, x, whatsApp] = links.map((link) => new URL(link.href).searchParams)
    expect(facebook!.get('u')).toBe('https://thepaddockwellnessclub.co.uk/blog/more-than-hot-and-cold')
    expect([x!.get('url'), x!.get('text')]).toEqual(['https://thepaddockwellnessclub.co.uk/blog/more-than-hot-and-cold', 'More Than Hot & Cold'])
    expect(whatsApp!.get('text')).toBe('More Than Hot & Cold https://thepaddockwellnessclub.co.uk/blog/more-than-hot-and-cold')
  })

  it('a page with no title of its own: the address alone', () => {
    const [, x, whatsApp] = shareLinks({ url: 'https://thepaddockwellnessclub.co.uk/about', title: null })
    expect(new URL(x!.href).searchParams.has('text')).toBe(false)
    expect(new URL(whatsApp!.href).searchParams.get('text')).toBe('https://thepaddockwellnessclub.co.uk/about')
  })
})
