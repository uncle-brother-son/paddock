import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'
import type { ArticleText } from '@/lib/modules/article'

import { ArticleCopy } from './ArticleCopy'
import { SEASONS, WOODS } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "ArticleText" (05 Modules > Content, 1663:6197) in its ArticleCopyWrapper: a story for each of Figma's four
// variants, under Figma's name for it, in Light and in Dark, with the words of the Blog post mockup (1340:37261).

const meta = {
  title: 'Modules/Content/ArticleCopy',
  component: ArticleCopy,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { texts: [WOODS], theme: null, sectionId: null },
} satisfies Meta<typeof ArticleCopy>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="article-copy"]') as HTMLElement
  return { section, texts: [...section.querySelectorAll<HTMLElement>('[data-article-text]')] }
}

/** Two texts, 120px above, between and below; each a heading in H2 and, 40px under it, its words in Copy 14. */
const variant = (globals: typeof DESKTOP, align: ArticleText['align'], left: number, width: number): Story => ({
  globals,
  args: { texts: [{ ...WOODS, align }, { ...SEASONS, align }] },
  play: async ({ canvas, canvasElement }) => {
    const { section, texts } = parts(canvasElement)
    const [first, second] = texts
    const heading = canvas.getByRole('heading', { level: 2, name: 'Stepping into the Woods' })
    const words = first!.querySelector('p') as HTMLElement
    await fontsIn(heading, words)
    for (const one of texts) await expect([near(box(one).left), near(box(one).width), getComputedStyle(one).textAlign]).toEqual([left, width, align === 'center' ? 'center' : 'start'])
    await expect([near(box(first!).top - box(section).top), near(box(second!).top - box(first!).bottom), near(box(section).bottom - box(second!).bottom)]).toEqual([120, 120, 120])
    await expect(near(box(words).top - box(heading).bottom)).toBe(40)
    await expect([getComputedStyle(heading).fontSize, getComputedStyle(words).fontSize, getComputedStyle(words).color]).toEqual([globals === DESKTOP ? '24px' : '22px', '14px', painted(section, 'text-text-primary', 'color')])
    await expect(second!.querySelectorAll('li')).toHaveLength(4)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Orientation=left (1663:6198): 14 columns from the third (134, 818 wide). */
export const DesktopLeft: Story = { ...variant(DESKTOP, 'left', 134, 818), name: 'Device=desktop, Orientation=left' }
export const DesktopLeftDark: Story = { ...inDark(DesktopLeft), name: 'Device=desktop, Orientation=left (Dark)' }

/** Device=mobile, Orientation=left: the grid's whole width. */
export const MobileLeft: Story = { ...variant(MOBILE, 'left', 16, 358), name: 'Device=mobile, Orientation=left' }
export const MobileLeftDark: Story = { ...inDark(MobileLeft), name: 'Device=mobile, Orientation=left (Dark)' }

/** Device=desktop, Orientation=center: the middle twelve columns (370, 700 wide), centred. */
export const DesktopCenter: Story = { ...variant(DESKTOP, 'center', 370, 700), name: 'Device=desktop, Orientation=center' }
export const DesktopCenterDark: Story = { ...inDark(DesktopCenter), name: 'Device=desktop, Orientation=center (Dark)' }

/** Device=mobile, Orientation=center. */
export const MobileCenter: Story = { ...variant(MOBILE, 'center', 16, 358), name: 'Device=mobile, Orientation=center' }
export const MobileCenterDark: Story = { ...inDark(MobileCenter), name: 'Device=mobile, Orientation=center (Dark)' }

/** A text with no heading starts with its words. */
export const NoHeading: Story = {
  name: 'No heading, on Mud with a Section ID',
  globals: DESKTOP,
  args: { texts: [{ ...WOODS, heading: null }], theme: 'mud', sectionId: 'woods' },
  play: async ({ canvas, canvasElement }) => {
    const { section, texts } = parts(canvasElement)
    await expect(canvas.queryByRole('heading')).toBeNull()
    await expect([section.id, section.dataset.theme, near(box(texts[0]!.querySelector('p')!).top - box(section).top)]).toEqual(['woods', 'mud', 120])
  },
}
