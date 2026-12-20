import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { ArticleImageSplit } from '@/components/modules/content/ArticleImageSplit'
import { POST_TITLE, sampleMedia } from '@/components/modules/content/sample-article'
import { box, DESKTOP, fontsIn, MOBILE, near } from '@/components/modules/content/story-parts'
import { postNeighbours } from '@/lib/blog/neighbours'
import type { BlogPostCard } from '@/lib/sanity/schemas'

// W97 (WQ288): the previous and next posts at the foot of every blog post, as Figma draws them on the Blog post mockup
// (1978:51476, ArticleImageSplit), but with the title and "Read more" only and with space round them (Padding=yes), as
// Wayne asked in W118 (WQ407). The site makes them from the blog's posts (lib/blog/neighbours.ts);
// only the pictures are stand-ins here, drawn on the spot.

const post = (slug: string, title: string, publishedAt: string, excerpt: string): BlogPostCard => ({
  id: slug,
  title,
  slug,
  publishedAt,
  excerpt,
  category: null,
  media: { kind: 'image', image: { ref: 'image-a-800x1000-jpg', width: 800, height: 1000, alt: title, crop: null, hotspot: null } },
})

const MUCK_IN = post('muck-in', 'Muck In', '2026-10-01T09:00:00Z', 'Get the behind the scenes of a modern working farm')
const WHISKING = post('more-than-hot-and-cold', POST_TITLE, '2026-10-25T09:00:00Z', 'How a traditional whisking ritual changed my view of sauna culture, and what it taught me about slowing down, the woods around us and the seasons we move through together, one wave of steam after another.')
const SEASONS = post('seasons-change', 'Seasons Change', '2026-11-01T09:00:00Z', 'The end of one cycle is the beginning of another.')

/** The foot of a post, with no modules of its own above it. */
function Foot({ posts, slug }: { posts: BlogPostCard[]; slug: string }) {
  const foot = postNeighbours(posts, slug)
  const [left, right] = (foot?.sides ?? []).map((side) => ({ ...side, media: sampleMedia(400, 500, side.media.picture.alt) }))
  return <main>{foot && left ? <ArticleImageSplit {...foot} sides={right ? [left, right] : [left]} reducedMotion /> : null}</main>
}

const meta = {
  title: 'Blog/Previous and next posts',
  component: Foot,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { posts: [SEASONS, WHISKING, MUCK_IN], slug: WHISKING.slug },
} satisfies Meta<typeof Foot>

export default meta
type Story = StoryObj<typeof meta>

const sidesIn = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll<HTMLElement>('[data-module="article-image-split"] > div > [data-split]')]
const places = (canvasElement: HTMLElement) => sidesIn(canvasElement).map((side) => [near(box(side).left), near(box(side).top), near(box(side).width), near(box(side).height)])

/** Every message is a title and a link, with no excerpt, and lies whole inside its own picture, 24px from its edges. */
async function messagesFit(canvasElement: HTMLElement) {
  await fontsIn(...canvasElement.querySelectorAll('[data-media-message]'))
  for (const side of sidesIn(canvasElement)) {
    const words = side.querySelector('[data-media-message] > div') as HTMLElement
    await expect([...words.children].map((child) => child.tagName)).toEqual(['H2', 'A'])
    await waitFor(() => expect([box(words).top >= box(side).top + 23.5, box(words).bottom <= box(side).bottom - 23.5]).toEqual([true, true]))
    await expect(getComputedStyle(side).borderRadius).toBe('4px')
  }
}

/** The previous post on the left and the next on the right, 700 by 875 each: 16px at each side and 8px between, 4px corners. */
export const Desktop: Story = {
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[16, 0, 700, 875], [724, 0, 700, 875]])
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Muck In', 'Seasons Change'])
    await expect(canvas.getAllByRole('link', { name: /^Read more about (Muck In|Seasons Change)$/ }).map((link) => link.getAttribute('href'))).toEqual(['/blog/muck-in', '/blog/seasons-change'])
    await messagesFit(canvasElement)
    // W100 (WQ303): a press anywhere on a post's half is a press on its one link.
    for (const [index, side] of sidesIn(canvasElement).entries()) {
      await expect(document.elementFromPoint(box(side).left + 4, box(side).top + 4)).toBe(canvas.getAllByRole('link')[index])
    }
  },
}

/** On a phone, as the module already does: the previous post above the next. */
export const Mobile: Story = {
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[16, 0, 358, 447.5], [16, 455.5, 358, 447.5]])
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Muck In', 'Seasons Change'])
    await messagesFit(canvasElement)
  },
}

/** The newest post has no newer one: its next is the oldest. A long title fits. */
export const Newest: Story = {
  name: 'The newest post (round again), a long title',
  globals: MOBILE,
  args: { slug: SEASONS.slug },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([POST_TITLE, 'Muck In'])
    await messagesFit(canvasElement)
  },
}

/** Two posts: the other one, once, at the left; the right is empty. */
export const TwoPosts: Story = {
  name: 'Two posts',
  globals: DESKTOP,
  args: { posts: [WHISKING, MUCK_IN] },
  play: async ({ canvas, canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[16, 0, 700, 875]])
    await expect(canvas.getByRole('heading', { level: 2 }).textContent).toBe('Muck In')
    await messagesFit(canvasElement)
  },
}

export const TwoPostsMobile: Story = {
  name: 'Two posts (mobile)',
  globals: MOBILE,
  args: { posts: [WHISKING, MUCK_IN] },
  play: async ({ canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[16, 0, 358, 447.5]])
    await messagesFit(canvasElement)
  },
}

/** One post: nothing is drawn. */
export const OnePost: Story = {
  name: 'One post',
  globals: DESKTOP,
  args: { posts: [WHISKING] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-module]')).toBeNull()
  },
}
