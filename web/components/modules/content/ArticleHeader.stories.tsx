import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { ArticleHeader } from './ArticleHeader'
import { POST_DATE, POST_INTRO, POST_TITLE } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "ArticleHeader" (05 Modules > Content, 1663:6196): a story for each of Figma's two variants, under Figma's name
// for it, in Light and in Dark, with the words of the Blog post mockup (1340:37261).

const meta = {
  title: 'Modules/Content/ArticleHeader',
  component: ArticleHeader,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/blog/more-than-hot-and-cold' } } },
  args: { title: POST_TITLE, intro: POST_INTRO, category: 'Category', date: POST_DATE, theme: null, sectionId: null },
} satisfies Meta<typeof ArticleHeader>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="article-header"]') as HTMLElement
  return {
    section,
    copy: section.querySelector('[data-article-header="copy"]') as HTMLElement,
    tags: section.querySelector('[data-article-header="tags"]') as HTMLElement,
    title: section.querySelector('h1, h2') as HTMLElement,
    intro: section.querySelector('[data-article-header="intro"]') as HTMLElement,
    share: section.querySelector('[data-share]') as HTMLElement,
  }
}

/** One variant: the words from `left`, `width` wide, `padding` above and below; the tags, the title and the intro 40px apart. */
const variant = (globals: typeof DESKTOP, left: number, width: number, padding: number, titleSize: string): Story => ({
  globals,
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, tags, title, intro, share } = parts(canvasElement)
    await fontsIn(title, intro, tags)
    await expect([near(box(copy).left), near(box(copy).width)]).toEqual([left, width])
    await expect([near(box(copy).top - box(section).top), near(box(section).bottom - box(copy).bottom)]).toEqual([padding, padding])
    await expect([near(box(title).top - box(tags).bottom), near(box(intro).top - box(title).bottom)]).toEqual([40, 40])
    // The row of tags is one line of capitals, 9px, on both.
    await expect(Math.round(box(tags).height)).toBe(9)
    await expect([getComputedStyle(title).fontSize, getComputedStyle(intro).fontSize, getComputedStyle(tags.querySelector('time')!).fontSize]).toEqual([titleSize, '16px', '12px'])
    await expect(getComputedStyle(title).color).toBe(painted(section, 'text-text-primary', 'color'))
    await expect(canvas.getByRole('heading', { level: 1, name: POST_TITLE })).toBe(title)
    // The category and the date 16px apart at the left, Share at the right.
    const date = canvas.getByText('25 October 2026')
    await expect([date.tagName, date.getAttribute('datetime'), near(box(date).left - box(canvas.getByText('Category')).right)]).toEqual(['TIME', '2026-10-25', 16])
    await expect(near(box(share).right)).toBe(left + width)
    const [first, second] = [...intro.querySelectorAll('p')]
    await expect(near(box(second!).top - box(first!).bottom)).toBe(8)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop (1663:6194): 14 columns from the third (134, 818 wide), 240px above and below. */
export const Desktop: Story = { ...variant(DESKTOP, 134, 818, 240, '28px'), name: 'Device=desktop' }
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (1663:6195): the grid's whole width, 160px above and below. */
export const Mobile: Story = { ...variant(MOBILE, 16, 358, 160, '24px'), name: 'Device=mobile' }
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/** On a content page with a title alone: no tags, no intro, and Share still at the right. */
export const TitleOnly: Story = {
  name: 'Title only, the page’s second header',
  globals: DESKTOP,
  args: { title: 'Muck In', intro: [], category: null, date: null, headingLevel: 2, theme: 'fjord', sectionId: 'muck-in' },
  play: async ({ canvas, canvasElement }) => {
    const { section, intro, share } = parts(canvasElement)
    await expect(canvas.getByRole('heading', { level: 2, name: 'Muck In' })).toBeVisible()
    await expect([intro, section.dataset.theme, section.id]).toEqual([null, 'fjord', 'muck-in'])
    await expect(near(box(share).right)).toBe(952)
  },
}
