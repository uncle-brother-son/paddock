import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { DURATION_SHORT } from '@/lib/motion/tokens'

import { TextLink } from './TextLink'

const meta = {
  title: 'UI/TextLink',
  component: TextLink,
  parameters: { nextjs: { appDirectory: true } },
  args: { href: '/info/terms', children: 'Terms & Conditions' },
} satisfies Meta<typeof TextLink>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Figma "Link 14" (WQ28): underlined always, Text/Muted Primary, turning Text/Primary on hover and on keyboard
 * focus, where it also gets the focus ring (WQ12: 2px in Text/Primary with a 2px gap, keyboard only).
 */
export const Link14: Story = {
  play: async ({ canvas }) => {
    const link = canvas.getByRole('link', { name: 'Terms & Conditions' })
    const style = getComputedStyle(link)
    const muted = style.color
    await expect(style.textDecorationLine).toBe('underline')
    await expect(style.fontSize).toBe('14px')
    await expect(style.transitionDuration).toBe(`${DURATION_SHORT}s`)
    await expect(style.outlineStyle).toBe('none')
    await expect(link.getAttribute('target')).toBeNull()

    await userEvent.tab()
    await expect(link).toHaveFocus()
    await waitFor(() => expect(getComputedStyle(link).color).not.toBe(muted))
    await expect([getComputedStyle(link).outlineStyle, getComputedStyle(link).outlineWidth, getComputedStyle(link).outlineOffset]).toEqual(['solid', '2px', '2px'])
    // Once the colour has finished changing, the ring is the same Text/Primary.
    await waitFor(() => expect(getComputedStyle(link).outlineColor).toBe(getComputedStyle(link).color))
  },
}

/** Figma "Link 12", for a link in Copy 12. */
export const Link12: Story = {
  args: { size: 12 },
  play: async ({ canvas }) => {
    await expect(getComputedStyle(canvas.getByRole('link')).fontSize).toBe('12px')
  },
}

/**
 * In running text a link takes its paragraph's size. W93a (WQ232): a link to another site (http, https, or `//`)
 * opens in a new tab by itself, with `noopener noreferrer`, and says so to a screen reader: "(opens in a new tab)"
 * after its words, in its name, unseen (it takes no room in the line). A page of the site opens in the same tab, and
 * so do an email address (mailto:) and a phone number (tel:) (W90c4: as an editor can publish them); a page of the
 * site opens in a new tab only when its link says so (`newTab`), and then says so too. W93c: a page of this site typed
 * in full (the club's domain) is that page: its link is to the path, in the same tab, with nothing added to its name.
 */
export const InAParagraph: Story = {
  name: 'In a paragraph',
  render: () => (
    <p className="max-w-320 text-copy-14">
      Sessions can be moved up to 24 hours before they start: see our <TextLink href="/info/terms">terms</TextLink>, or find us on{' '}
      <TextLink href="https://www.instagram.com/">Instagram</TextLink> and <TextLink href="//example.com/map">the map</TextLink>. The waiver opens in a{' '}
      <TextLink href="/waiver" newTab>
        new tab
      </TextLink>
      . <TextLink href="mailto:hello@example.com">Email us</TextLink> or <TextLink href="tel:+441422000000">call us</TextLink>. Or give a{' '}
      <TextLink href="https://www.thepaddockwellnessclub.co.uk/shop/gift-card?from=terms#amount">gift card</TextLink>.
    </p>
  ),
  play: async ({ canvas }) => {
    const facts = (link: HTMLElement) => [link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]
    // Another site: a new tab, and the link's name says so.
    for (const [name, href] of [
      ['Instagram (opens in a new tab)', 'https://www.instagram.com/'],
      ['the map (opens in a new tab)', '//example.com/map'],
    ] as const) {
      await expect(facts(canvas.getByRole('link', { name }))).toEqual([href, '_blank', 'noopener noreferrer'])
    }
    // The words are in the link, heard and not seen: a pixel, cut off, out of the line's flow.
    const instagram = canvas.getByRole('link', { name: 'Instagram (opens in a new tab)' })
    const heard = instagram.querySelector('span') as HTMLElement
    await expect(heard.textContent).toBe(' (opens in a new tab)')
    await expect([getComputedStyle(heard).position, Math.round(heard.getBoundingClientRect().width), Math.round(heard.getBoundingClientRect().height)]).toEqual(['absolute', 1, 1])
    // The link is as wide as its seen words alone.
    const seen = document.createRange()
    seen.selectNodeContents(instagram.firstChild as Node)
    await expect(Math.abs(instagram.getBoundingClientRect().width - seen.getBoundingClientRect().width)).toBeLessThan(0.5)
    // A page of the site, an email address and a phone number: the same tab, and nothing added to the name.
    for (const [name, href] of [
      ['terms', '/info/terms'],
      ['Email us', 'mailto:hello@example.com'],
      ['call us', 'tel:+441422000000'],
      // W93c: typed in full with the club's own domain, it is the page itself.
      ['gift card', '/shop/gift-card?from=terms#amount'],
    ] as const) {
      const link = canvas.getByRole('link', { name })
      await expect(facts(link)).toEqual([href, null, null])
      await expect(link.querySelector('span')).toBeNull()
    }
    // A page of the site whose link asks for a new tab.
    await expect(facts(canvas.getByRole('link', { name: 'new tab (opens in a new tab)' }))).toEqual(['/waiver', '_blank', 'noopener noreferrer'])
  },
}
