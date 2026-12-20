import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { seenWords } from '@/components/ui/story-kit'
import { articleImageSplitContent } from '@/lib/modules/article'
import type { Media, SplitPost, SplitSide } from '@/lib/sanity/schemas'

import { ArticleImageSplit } from './ArticleImageSplit'
import { sampleMedia } from './sample-article'
import { box, DESKTOP, fontsIn, MOBILE, near } from './story-parts'

// W117 (WQ404): a half of an ArticleImageSplit can be a blog post an editor chose in Sanity: the post's own picture
// under its title and "Read more" to it, drawn as a half with a message is (Figma "ArticleImageSplit", 1964:42823). Each
// story makes the module from what Sanity's read answers (lib/modules/article.ts); only the pictures are stand-ins,
// drawn on the spot, keeping the alt text the post's picture gives.

const picture = (alt: string): Media => ({ kind: 'image', image: { ref: 'image-a-800x1000-jpg', width: 800, height: 1000, alt, crop: null, hotspot: null } })
const post = (slug: string, title: string): SplitPost => ({ id: slug, title, slug, media: picture(`${title}, the post's picture`) })

const MUCK_IN = post('muck-in', 'Muck In')
const SEASONS = post('seasons-change', 'Seasons Change')

/** A half with a post chosen (null: the read found none, as for a post that is a draft only, or deleted). */
const chosen = (one: SplitPost | null, own: Partial<SplitSide> = {}): SplitSide => ({ post: one, media: null, heading: null, text: null, button: null, ...own })
/** A half as editors filled one before W117: its own picture and message. */
const manual = (alt: string, heading: string | null, withButton = false): SplitSide => ({
  post: null,
  media: picture(alt),
  heading,
  text: null,
  button: withButton ? { text: 'Find out more', link: { destination: 'shop', document: null, url: null, sectionId: null } } : null,
})

/** The module as a page draws it, from its two halves; nothing at all when it is not drawn. */
function Split({ left, right, padding }: { left: SplitSide | null; right: SplitSide | null; padding: boolean }) {
  const content = articleImageSplitContent({ type: 'articleImageSplit', key: 'w117', theme: null, sectionId: null, left, right, padding })
  const [one, two] = (content?.sides ?? []).map((side) => ({ ...side, media: sampleMedia(400, 500, side.media.picture.alt) }))
  return <main>{content && one ? <ArticleImageSplit {...content} sides={two ? [one, two] : [one]} reducedMotion /> : null}</main>
}

const meta = {
  title: 'Modules/Content/ArticleImageSplit with blog posts',
  component: Split,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { left: chosen(MUCK_IN), right: manual('The right picture', 'Our Farm'), padding: false },
} satisfies Meta<typeof Split>

export default meta
type Story = StoryObj<typeof meta>

const sidesIn = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll<HTMLElement>('[data-module="article-image-split"] [data-split]')]
const places = (canvasElement: HTMLElement) => sidesIn(canvasElement).map((side) => [near(box(side).left), near(box(side).top), near(box(side).width), near(box(side).height)])

/** Each half's picture's alt text, its heading, and its link (null with none). */
async function halves(canvasElement: HTMLElement) {
  await fontsIn(...canvasElement.querySelectorAll('[data-media-message]'))
  return sidesIn(canvasElement).map((side) => [side.querySelector('img')?.alt ?? null, side.querySelector('h2')?.textContent ?? null, side.querySelector('a')?.getAttribute('href') ?? null])
}

/** A post's half is a half with a message: the whole of it is its one link, "Read more", with no line under the title. */
async function postHalf(side: HTMLElement) {
  const link = side.querySelector('a') as HTMLElement
  await expect([seenWords(link), link.textContent, side.querySelectorAll('a').length, side.querySelector('[data-media-message] p')]).toEqual(['Read more', `Read more about ${side.querySelector('h2')?.textContent}`, 1, null])
  await expect(document.elementFromPoint(box(side).left + 4, box(side).top + 4)).toBe(link)
}

/** A post on the left, a half filled by hand on the right: 720 by 900 each, edge to edge, as every ArticleImageSplit. */
export const PostOnTheLeft: Story = {
  name: 'A post on the left',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[0, 0, 720, 900], [720, 0, 720, 900]])
    await expect(await halves(canvasElement)).toEqual([
      ["Muck In, the post's picture", 'Muck In', '/blog/muck-in'],
      ['The right picture', 'Our Farm', null],
    ])
    await postHalf(sidesIn(canvasElement)[0]!)
  },
}

/** A post on the right, with space round them; on a phone the post is the second. */
export const PostOnTheRight: Story = {
  name: 'A post on the right (Padding=yes, on a phone)',
  globals: MOBILE,
  args: { left: manual('The left picture', null), right: chosen(SEASONS), padding: true },
  play: async ({ canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[16, 0, 358, 447.5], [16, 455.5, 358, 447.5]])
    await expect(await halves(canvasElement)).toEqual([
      ['The left picture', null, null],
      ["Seasons Change, the post's picture", 'Seasons Change', '/blog/seasons-change'],
    ])
    await postHalf(sidesIn(canvasElement)[1]!)
  },
}

/** A post on each side. A half's own fields, left over from before its post was chosen, are not used. */
export const PostOnBoth: Story = {
  name: 'A post on each side',
  globals: DESKTOP,
  args: { left: chosen(MUCK_IN, { media: picture('Left over'), heading: 'Left over' }), right: chosen(SEASONS), padding: false },
  play: async ({ canvasElement }) => {
    await expect(await halves(canvasElement)).toEqual([
      ["Muck In, the post's picture", 'Muck In', '/blog/muck-in'],
      ["Seasons Change, the post's picture", 'Seasons Change', '/blog/seasons-change'],
    ])
    for (const side of sidesIn(canvasElement)) await postHalf(side)
  },
}

/** A post that is not published, or was deleted: its half shows its own fields instead. */
export const MissingPostFallsBack: Story = {
  name: 'A missing post: its half shows its own fields',
  globals: DESKTOP,
  args: { left: chosen(null, { media: picture('Its own picture'), heading: 'Its own words' }), right: chosen(SEASONS), padding: false },
  play: async ({ canvasElement }) => {
    await expect(await halves(canvasElement)).toEqual([
      ['Its own picture', 'Its own words', null],
      ["Seasons Change, the post's picture", 'Seasons Change', '/blog/seasons-change'],
    ])
  },
}

/** A missing post with nothing of its own: half a pair, which is not drawn (as with a half left empty). */
export const MissingPostHides: Story = {
  name: 'A missing post with nothing of its own: the module is not drawn',
  globals: DESKTOP,
  args: { left: chosen(null), right: chosen(SEASONS), padding: false },
  play: async ({ canvasElement }) => {
    await expect([canvasElement.querySelector('[data-module]'), canvasElement.querySelector('img'), canvasElement.querySelector('a')]).toEqual([null, null, null])
  },
}

/** The halves editors filled before W117, with no post: as they always were. */
export const ManualHalves: Story = {
  name: 'The old manual halves, unchanged',
  globals: DESKTOP,
  args: { left: manual('The left picture', 'Muck In', true), right: manual('The right picture', null), padding: false },
  play: async ({ canvasElement }) => {
    await expect(places(canvasElement)).toEqual([[0, 0, 720, 900], [720, 0, 720, 900]])
    await expect(await halves(canvasElement)).toEqual([
      ['The left picture', 'Muck In', '/shop'],
      ['The right picture', null, null],
    ])
    await expect(sidesIn(canvasElement)[0]!.querySelector('a')?.textContent).toBe('Find out more about Muck In')
    await expect(sidesIn(canvasElement)[1]!.querySelector('[data-media-message]')).toBeNull()
  },
}
