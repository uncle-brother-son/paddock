import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { SAMPLE_POST_CARDS } from '@/components/blog/sample-posts'
import { DESKTOP, inDark, MOBILE } from '@/components/modules/content/story-parts'
import { painted } from '@/components/ui/story-kit'

import { ArticleCard } from './ArticleCard'

// Figma "ArticleCard" (04 Components > Cards, 1977:50922): a story for each of Figma's variants, under Figma's name for
// it, in Light and in Dark.

const meta = {
  title: 'Components/Cards/ArticleCard',
  component: ArticleCard,
  parameters: { layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { card: SAMPLE_POST_CARDS[0]! },
  render: (args) => (
    <div className="w-full md:w-[464px]">
      <ArticleCard {...args} />
    </div>
  ),
} satisfies Meta<typeof ArticleCard>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const gap = (above: Element, below: Element) => Math.round((box(below).top - box(above).bottom) * 100) / 100

const partsOf = (canvasElement: HTMLElement) => {
  const card = canvasElement.querySelector('article') as HTMLElement
  return {
    card,
    picture: card.querySelector('picture')!.parentElement as HTMLElement,
    tags: card.querySelector('[data-article-card="tags"]') as HTMLElement,
    title: card.querySelector('h2') as HTMLElement,
    excerpt: card.querySelector('h2 + p') as HTMLElement,
  }
}

/** The card by Figma's own numbers; `ink` is the colour of its words in this state. */
const drawn = async (canvasElement: HTMLElement, width: number, titleSize: string, ink: string) => {
  await document.fonts.ready
  const { card, picture, tags, title, excerpt } = partsOf(canvasElement)
  await expect([Math.round(box(picture).width), Math.round(box(picture).height * 100) / 100]).toEqual([width, width * 1.25])
  await expect([getComputedStyle(picture).borderRadius, getComputedStyle(picture).backgroundColor]).toEqual(['4px', painted(card, 'bg-object-product-bg')])
  await expect([gap(picture, tags), gap(tags, title), gap(title, excerpt)]).toEqual([12, 16, 16])
  await expect(Math.round(box(tags).height)).toBe(9)
  await expect([getComputedStyle(tags.querySelector('time')!).fontSize, getComputedStyle(title).fontSize, getComputedStyle(excerpt).fontSize]).toEqual(['12px', titleSize, '14px'])
  await expect(Math.round(box(card).right - box(title).right)).toBe(8)
  await expect([tags, title, excerpt].map((part) => getComputedStyle(part).color)).toEqual(Array(3).fill(painted(card, ink, 'color')))
}

/** Device=desktop, State=default (1977:50920): 464 wide. */
export const Desktop: Story = {
  name: 'Device=desktop, State=default',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await drawn(canvasElement, 464, '24px', 'text-text-primary')
    // One link, whose words are the whole card's.
    const link = canvas.getByRole('link')
    await expect(link.getAttribute('href')).toBe('/blog/more-than-hot-and-cold')
    await expect(link.querySelector('time')?.getAttribute('datetime')).toBe('2026-10-25')
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop, State=default (Dark)' }

/** Device=desktop, State=hover: every word in Text/Muted Primary. */
export const DesktopHover: Story = {
  name: 'Device=desktop, State=hover',
  globals: { ...DESKTOP, pseudo: 'hover' },
  play: async ({ canvasElement }) => drawn(canvasElement, 464, '24px', 'text-text-muted-primary'),
}
export const DesktopHoverDark: Story = { ...inDark(DesktopHover), name: 'Device=desktop, State=hover (Dark)' }

/** Device=mobile, State=default (1977:51412): the grid's width (358). */
export const Mobile: Story = {
  name: 'Device=mobile, State=default',
  globals: MOBILE,
  play: async ({ canvasElement }) => drawn(canvasElement, 358, '22px', 'text-text-primary'),
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, State=default (Dark)' }

/** The keyboard's focus gives the same look as a mouse over it. */
export const Focused: Story = {
  name: 'With the keyboard',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { card, title } = partsOf(canvasElement)
    await userEvent.tab()
    await expect(document.activeElement).toBe(card.querySelector('a'))
    const muted = painted(card, 'text-text-muted-primary', 'color')
    await waitFor(() => expect(getComputedStyle(title).color).toBe(muted))
  },
}

/** No category, no excerpt and no picture yet: the date and the title, under the empty picture's colour. */
export const DateAndTitleOnly: Story = {
  name: 'Date and title only',
  globals: DESKTOP,
  args: { card: { ...SAMPLE_POST_CARDS[0]!, category: null, excerpt: null, picture: null } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvasElement.querySelector('img')).toBeNull()
    await expect(canvas.getByRole('link').textContent).toBe('25 October 2026More Than Hot & Cold: How a Traditional Whisking Ritual Changed My View of Sauna Culture')
  },
}
