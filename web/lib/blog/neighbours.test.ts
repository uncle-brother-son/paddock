import { isValidElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import type { BlogPostCard } from '@/lib/sanity/schemas'

import { postNeighbours } from './neighbours'

// Brief W97 (WQ288): every blog post ends with the post before it (left) and the post after it (right), drawn by the
// site as Figma's ArticleImageSplit (the foot of the Blog post mockup, 1978:51476), never entered by an editor.

const fetched = vi.hoisted(() => vi.fn())
vi.mock('@sanity/client', () => ({ createClient: () => ({ fetch: fetched }) }))
vi.mock('next/server', () => ({ connection: async () => undefined }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), cache: <T>(read: T) => read }))

const PICTURE = { ref: 'image-a-1600x900-jpg', width: 1600, height: 900, alt: 'Steam', crop: null, hotspot: null }

const post = (id: string, publishedAt: string, over: Partial<BlogPostCard> = {}): BlogPostCard => ({
  id,
  title: `Post ${id}`,
  slug: `post-${id}`,
  publishedAt,
  excerpt: `About ${id}.`,
  category: null,
  media: { kind: 'image', image: PICTURE },
  ...over,
})

// Not in the order of their dates: the order is worked out, not taken from the read.
const OCTOBER = post('october', '2026-10-01T09:00:00Z')
const DECEMBER = post('december', '2026-12-01T09:00:00Z')
const SEPTEMBER = post('september', '2026-09-01T09:00:00Z')
const NOVEMBER = post('november', '2026-11-01T09:00:00Z')
const POSTS = [OCTOBER, DECEMBER, SEPTEMBER, NOVEMBER]

/** The headings a post ends with, left then right. */
const foot = (posts: BlogPostCard[], id: string) => postNeighbours(posts, id)?.sides.map((side) => side.message?.heading) ?? null

describe('WQ288: the previous and next posts at the foot of every post', () => {
  it('left is the post dated just before this one, right the one just after, by Published At', () => {
    expect(foot(POSTS, 'october')).toEqual(['Post september', 'Post november'])
    expect(foot(POSTS, 'november')).toEqual(['Post october', 'Post december'])
  })

  it('the oldest has no older post: its left is the newest. The newest has no newer one: its right is the oldest', () => {
    expect(foot(POSTS, 'september')).toEqual(['Post december', 'Post october'])
    expect(foot(POSTS, 'december')).toEqual(['Post november', 'Post september'])
    // Three posts are enough for two different ones on every post.
    expect(foot([OCTOBER, NOVEMBER, DECEMBER], 'october')).toEqual(['Post december', 'Post november'])
  })

  it('two posts: the other one, once. One post: nothing', () => {
    expect(foot([OCTOBER, NOVEMBER], 'october')).toEqual(['Post november'])
    expect(foot([OCTOBER, NOVEMBER], 'november')).toEqual(['Post october'])
    expect(foot([OCTOBER], 'october')).toBeNull()
  })

  it('never the post itself, whichever it is', () => {
    for (const count of [1, 2, 3, 4]) {
      const posts = POSTS.slice(0, count)
      for (const { id, title } of posts) expect(foot(posts, id) ?? []).not.toContain(title)
    }
  })

  it('a post the list does not hold yet (published between the two reads) has none, never two wrong ones', () => {
    expect(foot(POSTS, 'just-published')).toBeNull()
  })

  it('a post with no picture to show is passed over; the post itself needs none', () => {
    const bare = { ...NOVEMBER, media: null }
    expect(foot([OCTOBER, bare, DECEMBER, SEPTEMBER], 'october')).toEqual(['Post september', 'Post december'])
    expect(foot([OCTOBER, bare, DECEMBER, SEPTEMBER], 'november')).toEqual(['Post october', 'Post december'])
  })

  it('each side: its featured picture cut 4 by 5, its title and Read more to its page, with no excerpt (WQ407); with space round them, and no theme', () => {
    const content = postNeighbours(POSTS, 'october')!
    expect([content.padding, content.theme, content.sectionId]).toEqual([true, null, null])
    const [left] = content.sides
    expect(left.message).toEqual({ heading: 'Post september', text: null, button: { text: 'Read more', href: '/blog/post-september' } })
    expect(left.media.picture.alt).toBe('Steam')
    for (const cut of [left.media.picture.desktop, left.media.picture.mobile]) {
      expect(cut.src).toContain('a-1600x900.jpg')
      expect(cut.width / cut.height).toBeCloseTo(4 / 5, 2)
    }
    // One neighbour alone is drawn the same way.
    const alone = postNeighbours([OCTOBER, NOVEMBER], 'october')!
    expect([alone.padding, alone.sides.map((side) => side.message?.text)]).toEqual([true, [null]])
  })

  it('a featured video shows its poster, and does not play', () => {
    const video: BlogPostCard['media'] = { kind: 'video', url: 'https://cdn.sanity.io/files/p/d/vid.mp4', mobileUrl: null, poster: { ...PICTURE, ref: 'image-poster-1600x900-jpg' }, mobilePoster: null, description: 'Steam rising', captionsUrl: null, hasSound: true }
    const [side] = postNeighbours([OCTOBER, { ...NOVEMBER, media: video }], 'october')!.sides
    expect([side.media.video, side.media.picture.alt]).toEqual([null, 'Steam rising'])
    expect(side.media.picture.desktop.src).toContain('poster-1600x900.jpg')
  })
})

describe('the page at /blog/[slug]', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
    vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    fetched.mockReset()
  })

  // The samples' documents also hold a draft, dated after every published post, and one with no address
  // (lib/sanity/read.test.ts): neither is in the read's answer, so neither is ever a neighbour.
  it('ends with its neighbours, from the published posts only', async () => {
    fetched.mockImplementation(async (query: string) => {
      if (query === reads.blogPost.query) return answers.blogPost
      if (query === reads.blogPosts.query) return answers.blogPosts
      // W132: the club's name, for the post's data.
      if (query === reads.siteSettings.query) return answers.siteSettings
      throw new Error(`A read a post should not make: ${query.slice(0, 60)}`)
    })
    const { default: BlogPostPage } = await import('@/app/blog/[slug]/page')
    const drawn = await BlogPostPage({ params: Promise.resolve({ slug: answers.blogPost.slug }) })
    expect(isValidElement(drawn)).toBe(true)
    // The post, then (W132) its data for search engines, which is never main's first child.
    const [page, data] = (drawn as ReactElement<{ children: [ReactElement<{ foot: ReturnType<typeof postNeighbours> }>, ReactElement<{ data: object }>] }>).props.children
    expect(data.props.data).toMatchObject({ '@type': 'BlogPosting', headline: 'More Than Hot & Cold', publisher: { name: 'The Paddock Wellness Club' } })
    const { foot: split } = page.props
    // More Than Hot & Cold is the newest: before it Muck In, after it (round again) the oldest, never the later draft.
    expect(split?.sides.map((side) => side.message?.button?.href)).toEqual(['/blog/muck-in', '/blog/no-category'])
    expect(reads.blogPosts.query).toContain('!(_id in path("drafts.**"))')
  })
})
