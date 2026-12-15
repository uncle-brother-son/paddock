import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { featuredCard } from '@/components/modules/content/sample-feature-gallery'
import { box, DESKTOP, inDark, MOBILE, near } from '@/components/modules/content/story-parts'
import { painted } from '@/components/ui/story-kit'

import { FeaturedCard } from './FeaturedCard'

// Figma "FeaturedCard" (04 Components > Cards, 1982:52080; WQ302): the card at rest, pointed at, reached by the keyboard
// and on a phone, in Light and in Dark. Its shade and its name are in the Dark mode in both.

const { name, href, picture, video } = featuredCard('sauna', 'Finnish Sauna', '/the-experience')

const meta = {
  title: 'Components/Cards/FeaturedCard',
  component: FeaturedCard,
  parameters: { layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { name, href, picture, video, onKeyboardFocus: fn() },
  render: (args) => (
    <div className="w-[236px] md:w-[759px]">
      <FeaturedCard {...args} />
    </div>
  ),
} satisfies Meta<typeof FeaturedCard>

export default meta
type Story = StoryObj<typeof meta>

const partsOf = (canvasElement: HTMLElement) => ({
  card: canvasElement.querySelector('[data-featured-card]') as HTMLElement,
  shade: canvasElement.querySelector('[data-featured-shade]') as HTMLElement,
})

/** Device=desktop at rest: the picture alone, 3 by 2. A screen reader still has the name. */
export const Desktop: Story = {
  name: 'Device=desktop, at rest',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { card, shade } = partsOf(canvasElement)
    await expect([near(box(card).width), near(box(card).height), getComputedStyle(shade).opacity]).toEqual([759, 506, '0'])
    await expect(canvas.getAllByRole('link', { name: 'Finnish Sauna' })).toHaveLength(1)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop, at rest (Dark)' }

/** Pointed at: the shade over the whole card and the name in its middle. */
export const DesktopHover: Story = {
  name: 'Device=desktop, pointed at',
  globals: { ...DESKTOP, pseudo: 'hover' },
  play: async ({ canvas, canvasElement }) => {
    const { card, shade } = partsOf(canvasElement)
    await waitFor(() => expect(getComputedStyle(shade).opacity).toBe('1'))
    await expect([box(shade).width, box(shade).height]).toEqual([box(card).width, box(card).height])
    const title = canvas.getByRole('heading', { name: 'Finnish Sauna' })
    await expect(Math.abs(box(title).top + box(title).height / 2 - (box(card).top + box(card).height / 2))).toBeLessThan(1)
    await expect(getComputedStyle(title).color).toBe(painted(title, 'text-text-primary', 'color'))
  },
}
export const DesktopHoverDark: Story = { ...inDark(DesktopHover), name: 'Device=desktop, pointed at (Dark)', globals: { ...DESKTOP, theme: 'dark', pseudo: 'hover' } }

/** Reached by the keyboard: as pointed at, with the focus ring inside the card's edge; what holds the card is told. */
export const Focused: Story = {
  name: 'Reached by the keyboard',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement, args }) => {
    const { shade } = partsOf(canvasElement)
    await userEvent.tab()
    await expect(document.activeElement).toBe(canvas.getByRole('link'))
    await waitFor(() => expect(getComputedStyle(shade).opacity).toBe('1'))
    await expect([getComputedStyle(shade).outlineStyle, getComputedStyle(shade).outlineWidth, getComputedStyle(shade).outlineOffset]).toEqual(['solid', '2px', '-4px'])
    await expect(args.onKeyboardFocus).toHaveBeenCalledTimes(1)
  },
}

/** Device=mobile: 2 by 3, and on a touch screen the shade and the name are always there. A long name stays inside it. */
export const Mobile: Story = {
  name: 'Device=mobile, on a touch screen',
  globals: MOBILE,
  args: { touch: true, name: 'The Outdoor Changing Facilities' },
  play: async ({ canvas, canvasElement }) => {
    const { card, shade } = partsOf(canvasElement)
    const title = canvas.getByRole('heading')
    await expect([near(box(card).width), near(box(card).height), getComputedStyle(shade).opacity]).toEqual([236, 354, '1'])
    await expect([near(box(title).left - box(card).left), near(box(title).width), title.scrollWidth <= title.clientWidth]).toEqual([24, 188, true])
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, on a touch screen (Dark)' }

/** It goes nowhere: a plain picture with its name, and nothing to press or to reach. */
export const NoLink: Story = {
  name: 'With no link',
  globals: DESKTOP,
  args: { href: null },
  play: async ({ canvas, canvasElement }) => {
    const { card } = partsOf(canvasElement)
    await expect(canvas.queryByRole('link')).toBeNull()
    await userEvent.tab()
    await expect(card.contains(document.activeElement)).toBe(false)
  },
}
