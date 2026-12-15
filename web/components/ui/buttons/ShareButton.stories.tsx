import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { InBothModes, painted } from '@/components/ui/story-kit'

import { ShareButton } from './ShareButton'

// Figma "ShareButton" (03 UI > Buttons, 2207:39251): a story for each of Figma's two states, under Figma's name for it,
// in Light and in Dark. Figma draws Instagram first: it has no web address that shares a page, so it is left out (Wayne,
// 15 Dec 2026).

const meta = {
  title: 'UI/Buttons/ShareButton',
  component: ShareButton,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/blog/muck-in' } } },
  args: { title: 'Muck In' },
  render: (args) => (
    <InBothModes>
      <ShareButton {...args} />
    </InBothModes>
  ),
} satisfies Meta<typeof ShareButton>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
/** A link's words, without the "(opens in a new tab)" a screen reader hears after them (WQ232). */
const nameOf = (link: Element | null) => link?.firstChild?.textContent ?? null
const groupIn = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-share]') as HTMLElement
const facesOf = (group: HTMLElement) => ({ share: group.querySelector('button') as HTMLElement, links: group.querySelector('ul') as HTMLElement })
const shown = (group: HTMLElement) => {
  const { share, links } = facesOf(group)
  return { share: getComputedStyle(share).opacity, links: getComputedStyle(links).opacity }
}

/** State=default (2207:39249): the icon, 9px, and "Share", 6px apart, in Label 12. The links are there for a screen reader. */
export const Default: Story = {
  name: 'State=default',
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const group = groupIn(canvasElement)
    const { share, links } = facesOf(group)
    const icon = share.querySelector('svg')!
    await expect(shown(group)).toEqual({ share: '1', links: '0' })
    await expect([Math.round(box(icon).width), Math.round(box(share.querySelector('span:last-child')!).left - box(icon).right)]).toEqual([9, 6])
    // As tall as its capitals, 9px, as drawn.
    const words = share.querySelector('span:last-child')!
    await expect([getComputedStyle(words).fontSize, getComputedStyle(words).color, Math.round(box(group).height)]).toEqual(['12px', painted(group, 'text-text-primary', 'color'), 9])
    // "Share" ends where the links would: both are against the group's right edge, so nothing moves.
    await expect([Math.round(box(share).right), Math.round(box(links).right)]).toEqual([Math.round(box(group).right), Math.round(box(group).right)])
    const found = within(links).getAllByRole('link')
    await expect(found.map((link) => [nameOf(link), link.getAttribute('target')])).toEqual([
      ['Facebook', '_blank'],
      ['X', '_blank'],
      ['WhatsApp', '_blank'],
    ])
    await expect(found[0]!.getAttribute('href')).toMatch(/^https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?u=https%3A%2F%2F[^&]+%2Fblog%2Fmuck-in$/)
  },
}

/** State=hover (2207:39250): the places in its place, 12px apart. */
export const Hover: Story = {
  name: 'State=hover',
  globals: { pseudo: 'hover' },
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const group = groupIn(canvasElement)
    await expect(shown(group)).toEqual({ share: '0', links: '1' })
    const [facebook, x, whatsapp] = [...facesOf(group).links.querySelectorAll('li')]
    await expect([Math.round(box(x!).left - box(facebook!).right), Math.round(box(whatsapp!).left - box(x!).right)]).toEqual([12, 12])
  },
}

/** The keyboard: Tab goes straight to the links, which show while one of them has it, and "Share" is back after the last. */
export const Keyboard: Story = {
  name: 'With the keyboard',
  render: (args) => (
    <div className="flex justify-between gap-16">
      <ShareButton {...args} />
      <a href="#after">After</a>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const group = groupIn(canvasElement)
    await userEvent.tab()
    await expect(nameOf(document.activeElement)).toBe('Facebook')
    await expect(shown(group)).toEqual({ share: '0', links: '1' })
    await userEvent.tab()
    await userEvent.tab()
    await expect(nameOf(document.activeElement)).toBe('WhatsApp')
    await userEvent.tab()
    await expect(document.activeElement?.textContent).toBe('After')
    await expect(shown(group)).toEqual({ share: '1', links: '0' })
  },
}

/** On a phone the links open 16px under "Share", which stays: beside the date they would push it on to a second line. */
export const OnAPhone: Story = {
  name: 'On a phone, tapped',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className="flex items-center justify-between gap-16">
      <p>Elsewhere</p>
      <ShareButton {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const group = groupIn(canvasElement)
    const { share, links } = facesOf(group)
    share.click()
    await waitFor(() => expect(shown(group)).toEqual({ share: '1', links: '1' }))
    await expect([Math.round(box(links.querySelector('li')!).top - box(share).bottom), Math.round(box(links).right)]).toEqual([16, Math.round(box(share).right)])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** A press, as a finger makes: the links stay until a press somewhere else. */
export const Tapped: Story = {
  name: 'Tapped on a touch screen',
  render: (args) => (
    <div className="flex justify-between gap-16">
      <ShareButton {...args} />
      <p>Elsewhere</p>
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const group = groupIn(canvasElement)
    facesOf(group).share.click()
    await waitFor(() => expect(shown(group)).toEqual({ share: '0', links: '1' }))
    await userEvent.click(canvas.getByText('Elsewhere'))
    await waitFor(() => expect(shown(group)).toEqual({ share: '1', links: '0' }))
  },
}
