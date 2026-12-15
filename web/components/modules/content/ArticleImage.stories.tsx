import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { ArticleImage } from './ArticleImage'
import { sampleMedia } from './sample-article'
import { box, DESKTOP, inDark, MOBILE, near, tenth } from './story-parts'

// Figma "ArticleImage" (05 Modules > Content, 1663:6357), Big=no: a story for each of its variants, under Figma's name
// for it, in Light and in Dark. Big=yes is PageHeader's large image (Modules/Content/PageHeader; WQ269).

const meta = {
  title: 'Modules/Content/ArticleImage',
  component: ArticleImage,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { media: sampleMedia(600, 400), flip: false, theme: null, sectionId: null, reducedMotion: true },
} satisfies Meta<typeof ArticleImage>

export default meta
type Story = StoryObj<typeof meta>

/** One variant: 3 by 2 with 4px corners, and no room above or below. */
const variant = (globals: typeof DESKTOP, flip: boolean, left: number, width: number): Story => ({
  globals,
  args: { flip },
  play: async ({ canvasElement }) => {
    const section = canvasElement.querySelector('[data-module="article-image"]') as HTMLElement
    const media = section.querySelector('[data-module-media]') as HTMLElement
    await expect([near(box(media).left), near(box(media).width), tenth(box(media).height)]).toEqual([left, width, tenth((width * 2) / 3)])
    await expect([near(box(media).top - box(section).top), near(box(section).bottom - box(media).bottom)]).toEqual([0, 0])
    await expect([getComputedStyle(media).borderRadius, getComputedStyle(media).backgroundColor]).toEqual(['4px', painted(section, 'bg-object-product-bg')])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Flip=no, Big=no (1663:6355): 15 columns to the grid's right edge (547, 877 wide). */
export const DesktopRight: Story = { ...variant(DESKTOP, false, 547, 877), name: 'Device=desktop, Flip=no, Big=no' }
export const DesktopRightDark: Story = { ...inDark(DesktopRight), name: 'Device=desktop, Flip=no, Big=no (Dark)' }

/** Device=desktop, Flip=yes, Big=no: the same from the grid's left edge (16). */
export const DesktopLeft: Story = { ...variant(DESKTOP, true, 16, 877), name: 'Device=desktop, Flip=yes, Big=no' }
export const DesktopLeftDark: Story = { ...inDark(DesktopLeft), name: 'Device=desktop, Flip=yes, Big=no (Dark)' }

/** Device=mobile, Big=no (1663:6356): the grid's whole width, whichever way it is flipped. */
export const Mobile: Story = { ...variant(MOBILE, false, 16, 358), name: 'Device=mobile, Flip=no, Big=no' }
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, Flip=no, Big=no (Dark)' }
export const MobileFlip: Story = { ...variant(MOBILE, true, 16, 358), name: 'Device=mobile, Flip=yes, Big=no' }
export const MobileFlipDark: Story = { ...inDark(MobileFlip), name: 'Device=mobile, Flip=yes, Big=no (Dark)' }
