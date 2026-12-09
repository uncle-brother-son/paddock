import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { DURATION_SHORT } from '@/lib/motion/tokens'

import { Footer } from './Footer'
import { EMPTY_FRAME, SAMPLE_FRAME } from './sample-content'

const meta = {
  title: 'Frame/Footer',
  component: Footer,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { variant: 'global', content: SAMPLE_FRAME.footer },
} satisfies Meta<typeof Footer>

export default meta
type Story = StoryObj<typeof meta>

const left = (element: Element) => Math.round(element.getBoundingClientRect().left)

/**
 * Figma Footer, Device=desktop, Type=global: the newsletter card, then the card with the house, the four groups of
 * links (each filled by an editor in Sanity's Navigation document) and the copyright line.
 */
export const Global: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    const groups = within(canvas.getByRole('navigation', { name: 'Footer' })).getAllByRole('list')
    await expect(groups).toHaveLength(4)
    // Figma: the groups start at 32, 370, 724 and 1078px of 1440 (the page grid's columns 1, 7, 13 and 19).
    await expect(groups.map(left)).toEqual([32, 370, 724, 1078])
    // W93a (WQ232): a link to another site opens a new tab (no opener, no referrer) and says so in its name, in
    // words only a screen reader gets: what is seen is the editor's own label. A page of the site's stays in this tab.
    await expect(within(groups[0]!).getAllByRole('link').map((link) => link.textContent)).toEqual(['TikTok (opens in a new tab)', 'Instagram (opens in a new tab)', 'Facebook (opens in a new tab)'])
    const instagram = canvas.getByRole('link', { name: 'Instagram (opens in a new tab)' })
    await expect([instagram.getAttribute('target'), instagram.getAttribute('rel'), instagram.firstChild?.textContent]).toEqual(['_blank', 'noopener noreferrer', 'Instagram'])
    const own = within(groups[1]!).getAllByRole('link')[0]!
    await expect([own.getAttribute('href')?.startsWith('/'), own.getAttribute('target'), own.querySelector('.sr-only')]).toEqual([true, null, null])
    // The newsletter card: eight columns, centred (488px in, 464px wide).
    const newsletter = canvas.getByRole('region', { name: 'Newsletter' })
    await expect([left(newsletter), Math.round(newsletter.getBoundingClientRect().width)]).toEqual([488, 464])
    await expect(canvas.getByText('©2026 The Paddock Wellness Club')).toBeVisible()
    await expect(canvas.queryByText('Manage Cookies')).toBeNull()
  },
}

/**
 * A footer link is Text/Primary and turns Text/Muted Primary on hover and on keyboard focus, over the short duration
 * with the smooth curve (Wayne, 24 Nov). Hover one, or Tab to it.
 */
export const LinkHoverAndFocus: Story = {
  name: 'Link hover and focus',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    const [first, second] = within(canvas.getByRole('navigation', { name: 'Footer' })).getAllByRole('link') as [HTMLElement, HTMLElement]
    const primary = getComputedStyle(second).color
    const muted = getComputedStyle(canvas.getByText('©2026 The Paddock Wellness Club')).color
    // W90a3: each colour read waits for the colour to settle (a run of many stories at once can read one mid-fade).
    await waitFor(() => expect(getComputedStyle(first).color).toBe(primary))
    await expect([getComputedStyle(first).transitionProperty.includes('color'), getComputedStyle(first).transitionDuration]).toEqual([true, `${DURATION_SHORT}s`])

    // The keyboard: Text/Muted Primary (the copyright line's colour), with the focus ring; the others stay as they were.
    // Tab goes through the newsletter field and its arrow first.
    for (let presses = 0; presses < 5 && document.activeElement !== first; presses += 1) await userEvent.tab()
    await expect(first).toHaveFocus()
    await waitFor(() => expect(getComputedStyle(first).color).toBe(muted))
    await expect(getComputedStyle(first).outlineStyle).toBe('solid')
    await waitFor(() => expect(getComputedStyle(second).color).toBe(primary))
    await userEvent.tab()
    await waitFor(() => expect(getComputedStyle(first).color).toBe(primary))

    // A test's pointer is not a real one, so the stylesheet is asked instead: hovering sets the same colour as focus.
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText)
    const sets = (state: string) => rules.some((text) => text.includes(`text-text-muted-primary:${state}`) && text.includes('color: var(--color-text-muted-primary)'))
    await expect([first.className.includes('hover:text-text-muted-primary'), sets('hover'), sets('focus-visible')]).toEqual([true, true, true])
  },
}

/** Figma Footer, Device=mobile, Type=global: the same, stacked, with the house edge to edge in its card. */
export const GlobalOnAPhone: Story = {
  name: 'Global, on a phone',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const groups = within(canvas.getByRole('navigation', { name: 'Footer' })).getAllByRole('list')
    await expect(groups.map(left)).toEqual([32, 32, 32, 32])
    const house = canvasElement.querySelector('footer svg[viewBox="0 0 460 200"]') as SVGElement
    await expect(Math.round(house.getBoundingClientRect().width)).toBe(326)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * W90c: the same footer in Dark, as Figma draws it under an order's confirmation and a guest's waiver (988:6076,
 * 989:5376: the whole frame is Dark). Its words, its links and the newsletter's field take the mode's colours.
 */
export const GlobalInDark: Story = {
  name: 'Global, in Dark (under the confirmation and the waiver)',
  args: { theme: 'dark' },
  globals: { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' },
  play: async ({ canvas, canvasElement }) => {
    const footer = canvasElement.querySelector('footer') as HTMLElement
    await expect(footer.dataset.theme).toBe('dark')
    // Its links are the mode's own Text/Primary (the colour a Dark section gives its words), and it stands on the mode's surface.
    await expect(getComputedStyle(canvas.getByRole('link', { name: 'Instagram (opens in a new tab)' })).color).toBe(getComputedStyle(footer).color)
    await expect(getComputedStyle(footer).backgroundColor).not.toBe(getComputedStyle(footer).color)
    await expect(canvas.getByRole('region', { name: 'Newsletter' })).toBeVisible()
  },
}

/** Figma Footer, Type=checkout: the copyright line, and the Terms and Privacy pages Site settings picks. */
export const Checkout: Story = {
  args: { variant: 'checkout' },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole('link').map((link) => link.textContent)).toEqual(['Terms & Conditions', 'Privacy Policy'])
    await expect(canvas.queryByRole('region', { name: 'Newsletter' })).toBeNull()
    // Grid columns 3 and 15 (Wayne, 24 Nov: the nearest columns to Figma's 141 and 841px).
    await expect(left(canvas.getByText('©2026 The Paddock Wellness Club'))).toBe(134)
    await expect(left(canvas.getByRole('list'))).toBe(842)
  },
}

/** Figma Footer, Device=mobile, Type=checkout. */
export const CheckoutOnAPhone: Story = {
  name: 'Checkout, on a phone',
  args: { variant: 'checkout' },
  globals: { viewport: { value: 'mobile', isRotated: false } },
}

/** With no Site settings and no Navigation in Sanity yet: the newsletter field, the house and the copyright line; no links. */
export const NothingInSanityYet: Story = {
  name: 'Nothing in Sanity yet',
  args: { content: EMPTY_FRAME.footer },
  play: async ({ canvas }) => {
    await expect(canvas.queryAllByRole('link')).toHaveLength(0)
    await expect(canvas.queryByRole('navigation')).toBeNull()
    await expect(canvas.getByRole('textbox', { name: 'Enter your email address' })).toBeVisible()
  },
}
