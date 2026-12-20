import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { DURATION_LONG } from '@/lib/motion/tokens'

import { LeadText } from '../modules/content/ModuleParts'
import { RichText } from './RichText'
import { seenWords } from './story-kit'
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
    await expect(style.transitionDuration).toBe(`${DURATION_LONG}s`)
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
 * W134 (Wayne, 20 Dec; W132 for checkout's ticks): before a full stop or a comma (`room`, `after: 'stop'`) no gap is made: the
 * mark sits straight after the link's last letter, where it sits after plain words. The keyboard's ring, 1px out, goes
 * round it.
 */
export const BeforeAFullStop: Story = {
  name: 'Before a full stop or a comma',
  render: () => (
    <p className="max-w-320 text-copy-14">
      See our{' '}
      <TextLink href="/info/terms" room={{ before: 2, after: 'stop' }}>
        terms
      </TextLink>
      , and our{' '}
      <TextLink href="/info/privacy" room={{ before: 2, after: 'stop' }}>
        privacy policy
      </TextLink>
      .
    </p>
  ),
  play: async ({ canvas }) => {
    const box = (text: Text, at: number) => {
      const range = document.createRange()
      range.setStart(text, at)
      range.setEnd(text, at + 1)
      return range.getBoundingClientRect()
    }
    for (const [name, mark] of [
      ['terms', ','],
      ['privacy policy', '.'],
    ] as const) {
      await userEvent.tab()
      const link = canvas.getByRole('link', { name })
      await expect(link).toHaveFocus()
      const [words, after] = [link.firstChild as Text, link.nextSibling as Text]
      await expect(after.data.startsWith(mark)).toBe(true)
      const [last, stop] = [box(words, words.data.length - 1), box(after, 0)]
      await expect(Math.abs(stop.left - last.right), name).toBeLessThan(0.1)
      const style = getComputedStyle(link)
      await expect([style.outlineStyle, style.outlineWidth, style.outlineOffset]).toEqual(['solid', '2px', '1px'])
      await expect(link.getBoundingClientRect().right + 1, name).toBeGreaterThanOrEqual(stop.right - 0.5)
    }
  },
}

/**
 * W134: a link whose words say nothing on their own says what it is about (`about`) to a screen reader; nothing more is seen.
 * RichText and a module's large text work it out (`linkAbout`): "click here" has the page it goes to, also when part of the
 * link is bold (said once, at its end); words that say where they go have nothing added.
 */
export const WordsThatSayNothing: Story = {
  name: 'Words that say nothing on their own',
  render: () => {
    const link = (key: string, url: string) => ({ _key: key, _type: 'link' as const, link: { destination: 'external' as const, document: null, url, sectionId: null } })
    const span = (key: string, text: string, marks: string[] = []) => ({ _type: 'span' as const, _key: key, text, marks })
    const block = {
      _type: 'block' as const,
      _key: 'b',
      style: 'normal' as const,
      listItem: null,
      level: null,
      children: [span('1', 'To join, '), span('2', 'click here', ['m1']), span('3', '. For the rules, '), span('4', 'click ', ['m2']), span('5', 'here', ['strong', 'm2']), span('6', ', or see our '), span('7', 'events', ['m3']), span('8', '.')],
      markDefs: [link('m1', '/memberships'), link('m2', '/info/terms-and-conditions'), link('m3', '/events')],
    }
    return (
      <div className="flex max-w-320 flex-col gap-16">
        <RichText blocks={[block]} />
        <LeadText paragraphs={[{ key: 'p', text: 'To visit, read more.', parts: [{ key: 'a', text: 'To visit, ', href: null }, { key: 'b', text: 'read more', href: '/the-experience' }, { key: 'c', text: '.', href: null }] }]} size="copy-14" />
      </div>
    )
  },
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole('link')
    await expect(links.map((link) => link.textContent)).toEqual(['click here about memberships', 'click ', 'here about terms and conditions', 'events', 'read more about the experience'])
    await expect(links.map(seenWords)).toEqual(['click here', 'click ', 'here', 'events', 'read more'])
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
