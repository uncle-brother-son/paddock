import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { ArticleImagePair } from './ArticleImagePair'
import { sampleMedia } from './sample-article'
import { box, DESKTOP, inDark, MOBILE, near } from './story-parts'

// Figma "ArticleImagePair" (05 Modules > Content, 1663:6421): a story for each of Figma's four variants, under Figma's
// name for it, in Light and in Dark, and the small picture sticking.

const meta = {
  title: 'Modules/Content/ArticleImagePair',
  component: ArticleImagePair,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { large: sampleMedia(400, 500, 'The large picture'), small: sampleMedia(400, 500, 'The small picture'), flip: false, theme: null, sectionId: null, reducedMotion: true },
} satisfies Meta<typeof ArticleImagePair>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="article-image-pair"]') as HTMLElement
  return {
    section,
    large: section.querySelector('[data-pair="large"] [data-module-media]') as HTMLElement,
    small: section.querySelector('[data-pair="small"] [data-module-media]') as HTMLElement | null,
  }
}

const placeOf = (element: Element) => [near(box(element).left), near(box(element).width), near(box(element).height)]

/** From 768px: both 4 by 5, level at the top; the section is as tall as the large one. */
const desktop = (flip: boolean, largeLeft: number, smallLeft: number): Story => ({
  globals: DESKTOP,
  args: { flip },
  // Down the page, as it always is: at the very top of a window the small one would already be 16px down it.
  render: (args) => (
    <div className="pt-320">
      <ArticleImagePair {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const { section, large, small } = parts(canvasElement)
    await expect(placeOf(large)).toEqual([largeLeft, 700, 875])
    await expect(placeOf(small!)).toEqual([smallLeft, 287, 358.75])
    await expect([near(box(small!).top - box(section).top), near(box(section).height)]).toEqual([0, 875])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Below 768px: one above the other, 80px apart; with Flip=yes the small one first. */
const mobile = (flip: boolean, smallLeft: number): Story => ({
  globals: MOBILE,
  args: { flip },
  play: async ({ canvasElement }) => {
    const { large, small } = parts(canvasElement)
    await expect(placeOf(large)).toEqual([16, 358, 447.5])
    await expect(placeOf(small!)).toEqual([smallLeft, 236, 295])
    await expect(near(flip ? box(large).top - box(small!).bottom : box(small!).top - box(large).bottom)).toBe(80)
    await expect(getComputedStyle(small!.parentElement!).position).toBe('static')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Flip=no (1663:6420): the large one on twelve columns from the first (16), the small one on five from the nineteenth (1078). */
export const Desktop: Story = { ...desktop(false, 16, 1078), name: 'Device=desktop, Flip=no' }
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop, Flip=no (Dark)' }

/** Device=desktop, Flip=yes: the large one from the thirteenth (724), the small one from the second (75). */
export const DesktopFlip: Story = { ...desktop(true, 724, 75), name: 'Device=desktop, Flip=yes' }
export const DesktopFlipDark: Story = { ...inDark(DesktopFlip), name: 'Device=desktop, Flip=yes (Dark)' }

/** Device=mobile, Flip=no (1663:6419): the small one under the large one, four columns wide at the right (138). */
export const Mobile: Story = { ...mobile(false, 138), name: 'Device=mobile, Flip=no' }
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, Flip=no (Dark)' }

/** Device=mobile, Flip=yes: the small one first, at the left (16). */
export const MobileFlip: Story = { ...mobile(true, 16), name: 'Device=mobile, Flip=yes' }
export const MobileFlipDark: Story = { ...inDark(MobileFlip), name: 'Device=mobile, Flip=yes (Dark)' }

/** Figma's Show Sticky Media off: the large one alone. */
export const LargeOnly: Story = {
  name: 'Show Sticky Media=false',
  globals: DESKTOP,
  args: { small: null },
  play: async ({ canvasElement }) => {
    const { section, small } = parts(canvasElement)
    await expect([small, near(box(section).height)]).toEqual([null, 875])
  },
}

/** The small one stays 16px under the window's top while the large one passes, and goes when the large one's foot reaches its own. */
export const TheSmallOneSticks: Story = {
  name: 'The small picture sticks, then lets go at the large one’s foot',
  globals: DESKTOP,
  render: (args) => (
    <>
      <div className="h-320" />
      <ArticleImagePair {...args} />
      <div className="h-[1200px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { large, small } = parts(canvasElement)
    const scrollLargeTo = async (top: number) => {
      window.scrollTo(0, window.scrollY + box(large).top - top)
      await waitFor(() => expect(Math.abs(box(large).top - top)).toBeLessThan(1))
    }
    try {
      await scrollLargeTo(200)
      await expect(near(box(small!).top)).toBe(200)
      await scrollLargeTo(-100)
      await expect(near(box(small!).top)).toBe(16)
      // 875 - 358.75 - 16: the last place it holds.
      await scrollLargeTo(-500)
      await expect(near(box(small!).top)).toBe(16)
      await scrollLargeTo(-600)
      await expect(near(box(small!).bottom)).toBe(near(box(large).bottom))
      await expect(box(small!).top).toBeLessThan(0)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}
