import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'
import { infoMenuEntries } from '@/lib/info/view'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

import { InfoPageView } from './InfoPageView'
import {
  HEALTH_AND_SAFETY,
  HEALTH_AND_SAFETY_BULLETS,
  HEALTH_AND_SAFETY_CLOSING,
  HEALTH_AND_SAFETY_HEADINGS,
  HEALTH_AND_SAFETY_INTRO,
  LOST_AND_FOUND,
  MANAGE_COOKIES,
  NOT_MOVED_YET,
  PRIVACY,
  PRIVACY_HEADINGS,
  SAMPLE_INFO_MENU,
  TERMS,
  TERMS_HEADINGS,
  TERMS_MIXED,
  TERMS_MIXED_SECTION,
} from './sample-info'

// W90c2 (WQ157, WQ158): an info page as each of Figma's frames draws it (03 Designs - Stage 2), desktop and phone, on
// Fjord: Health & Safety 2048:47596 / 2031:46661, Terms & Conditions 2048:47335 / 1287:38288, Privacy 2048:47162, Lost
// & Found 2048:47803 / 1291:39233; then a page with none of the new parts yet, the sections by the keyboard, and the
// menu. The pages' words are Figma's (sample-info.ts). Figma's own menu lists five pages; WQ158's lists them all.
// W90c5 (WQ166): the desktop frames are Wayne's redrawn ones: the title 160px from the top of the page, 160px under
// it, then the menu and the parts level in one row, the menu sticking 180px down; 160px above the footer. The phone
// frames are as they were.
// WQ163 (1 Dec): every section starts shut (Figma draws the first open; Wayne asked for none), so a story that
// measures an open section opens it first.

type Frame = { page: Parameters<typeof InfoPageView>[0]['page']; slug: string }

function Page({ page, slug }: Frame) {
  return (
    <main className="flex min-h-dvh flex-col">
      <InfoPageView page={page} menu={infoMenuEntries(SAMPLE_INFO_MENU, slug)} />
    </main>
  )
}

const meta = {
  title: 'Info/Info page',
  component: Page,
  parameters: {
    padded: false,
    layout: 'fullscreen',
    nextjs: { appDirectory: true, navigation: { pathname: '/info/health-and-safety' } },
    // The pages are Fjord, as drawn, where the muted words ("Last updated", the menu's other pages) are 3.64:1 and small
    // text needs 4.5:1 (docs/build-standards.md: a shortfall goes to Wayne, the code never changes a colour; WQ91
    // accepts the same on the Memberships module). The rule is off for these stories and listed in the W90c2 report.
    a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } },
  },
  globals: { theme: 'fjord' },
  args: { page: HEALTH_AND_SAFETY, slug: 'health-and-safety' },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'fjord' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'fjord' }

const box = (element: Element) => element.getBoundingClientRect()
const near = (value: number) => Math.round(value)
/** The page's own fonts are in before anything is measured (a line of capitals differs by a pixel in the stand-in font). */
const fontsIn = async () => {
  await document.fonts.ready
}

/** The grid's columns 1 to 5 and 7 to 21 at 1440px: their left edge and width (Figma draws the menu 284 wide and the parts at 367 / 881). */
const MENU = [16, 287]
const MAIN = [370, 877]

const parts = (canvasElement: HTMLElement) => {
  const page = canvasElement.querySelector('[data-info="page"]') as HTMLElement
  const part = (name: string) => page.querySelector<HTMLElement>(`[data-info-part="${name}"]`)
  return { page, part, cards: [...page.querySelectorAll<HTMLElement>('[data-accordion]')], menu: page.querySelector('[data-info="menu"]') as HTMLElement }
}

/** The words of each card's heading, as its button holds them. */
const headings = (cards: HTMLElement[]) => cards.map((card) => card.querySelector('button')?.textContent)
const expanded = (cards: HTMLElement[]) => cards.map((card) => card.querySelector('button')?.getAttribute('aria-expanded'))
/** Opens a shut section by its heading and waits until it has finished growing (its words 16px above the card's foot). */
const openCard = async (card: HTMLElement) => {
  const held = card.querySelector('[data-accordion-held]') as HTMLElement
  await userEvent.click(card.querySelector('button') as HTMLElement)
  await waitFor(() => expect(near(box(card).bottom - box(held).bottom)).toBe(16))
}

/** Health & Safety (2048:47596): the title, the menu beside the parts, every section shut; the first opened on its bullets. */
export const HealthAndSafetyDesktop: Story = {
  name: 'Health & Safety, desktop (2048:47596)',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const title = canvas.getByRole('heading', { level: 1, name: 'Health & Safety' })
    await fontsIn()
    const { page, part, cards, menu } = parts(canvasElement)
    // Fjord, from the top of the page.
    await expect([page.getAttribute('data-theme'), getComputedStyle(page).backgroundColor]).toEqual(['fjord', painted(title, 'bg-surface-primary')])
    // The title: H1, 160px from the top of the page (WQ166; the header's 73 lie over the first of them), on columns 7 to 21.
    await expect([near(box(title).top), near(box(title).left), near(box(title).width), getComputedStyle(title).fontSize]).toEqual([160, ...MAIN, '28px'])
    // The row beneath, 160px under the title: the menu's first line and the parts' first line are level.
    const name = canvas.getByText('Sauna & Cold Plunge Disclaimer')
    const firstLink = within(menu).getAllByRole('link')[0]!
    await expect(near(box(name).top - box(title).bottom)).toBe(160)
    await expect(near(box(firstLink).top)).toBe(near(box(name).top))
    await expect(near(box(menu).top)).toBe(near(box(name.closest('[data-info-parts]') as HTMLElement).top))
    await expect([near(box(menu).left), near(box(menu).width)]).toEqual(MENU)
    const column = name.closest('[data-info-parts]') as HTMLElement
    await expect([near(box(column).left), near(box(column).width)]).toEqual(MAIN)
    // The sub-heading is a line of text under the page's title (Copy 16), not a heading; "Last updated" 16px under it.
    const updated = canvas.getByText('Last updated: 20 October 2026')
    await expect([name.tagName, getComputedStyle(name).fontSize]).toEqual(['P', '16px'])
    await expect([near(box(updated).top - box(name).bottom), getComputedStyle(updated).fontSize, getComputedStyle(updated).color]).toEqual([16, '14px', painted(name, 'text-text-muted-primary', 'color')])
    // The intro 32px on, the sections 32px on.
    const intro = canvas.getByText(HEALTH_AND_SAFETY_INTRO).closest('p') as HTMLElement
    await expect([near(box(intro).top - box(updated).bottom), near(box(cards[0]!).top - box(intro).bottom)]).toEqual([32, 32])
    // Eight sections, numbered in their order, each a heading of the page; every one shut (WQ163); 8px apart.
    await expect(headings(cards)).toEqual(HEALTH_AND_SAFETY_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
    await expect(canvas.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    await expect(expanded(cards)).toEqual(Array(8).fill('false'))
    await expect(cards.slice(1).map((card, index) => near(box(card).top - box(cards[index]!).bottom))).toEqual(Array(7).fill(8))
    await expect(cards.map((card) => near(box(card).height))).toEqual(Array(8).fill(41))
    // The first, opened: on Surface/Card, its heading 16px in, its words 24px under the heading and 16px above the
    // card's foot, as wide as the heading (clear of the chevron, which is turned round).
    const open = cards[0]!
    await openCard(open)
    await expect(expanded(cards)).toEqual(['true', ...Array(7).fill('false')])
    const button = open.querySelector('button') as HTMLElement
    const label = button.children[0] as HTMLElement
    const chevron = button.querySelector('svg') as SVGElement
    const list = within(open).getByRole('list')
    await expect([getComputedStyle(open).backgroundColor, getComputedStyle(open).borderRadius]).toEqual([painted(open, 'bg-surface-card'), '4px'])
    await expect([near(box(label).left - box(open).left), near(box(label).top - box(open).top), near(box(open).right - box(chevron).right)]).toEqual([16, 16, 16])
    await expect([near(box(list).top - box(label).bottom), near(box(open).bottom - box(list).bottom), near(box(list).width - box(label).width)]).toEqual([24, 16, 0])
    // (The chevron turns on its own transition: wait for it to finish.)
    await waitFor(() => expect(getComputedStyle(chevron).rotate).toBe('180deg'))
    // Six bullets, their words 21px in from the list's edge.
    const items = within(list).getAllByRole('listitem')
    await expect(items.map((item) => item.textContent)).toEqual(HEALTH_AND_SAFETY_BULLETS)
    await expect(near(box(items[0]!.querySelector('p') as HTMLElement).left - box(list).left)).toBe(21)
    // The closing line (drawn on the waiver and in the popup) is the page's own, so it is here too, 32px under the last
    // section; then 160px to the footer (WQ166).
    const closing = canvas.getByText(HEALTH_AND_SAFETY_CLOSING).closest('p') as HTMLElement
    await expect([near(box(closing).top - box(cards[7]!).bottom), near(box(page).bottom - box(closing).bottom)]).toEqual([32, 160])
    await expect(part('body')).toBeNull()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Health & Safety on a phone (2031:46661): the menu is the Select under the header, then the title and the parts. */
export const HealthAndSafetyPhone: Story = {
  name: 'Health & Safety, phone (2031:46661)',
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const title = canvas.getByRole('heading', { level: 1, name: 'Health & Safety' })
    await fontsIn()
    const { page, cards, menu } = parts(canvasElement)
    // The Select 16px under the header's 57, the window's width less its margins, showing the page being read.
    const select = menu.querySelector('[data-select]') as HTMLElement
    await expect([near(box(select).top), near(box(select).left), near(box(select).width), near(box(select).height)]).toEqual([73, 16, 358, 42])
    await expect(within(menu).getByRole('combobox', { name: 'Information page' })).toHaveValue('health-and-safety')
    await expect(select).toHaveTextContent('Health & Safety')
    // The list of links is the desktop's: not shown here.
    await expect(within(menu).queryAllByRole('link')).toEqual([])
    // The title: H1 at its phone size, 112px under the header; the parts 64px under it.
    await expect([near(box(title).top), near(box(title).left), near(box(title).width), getComputedStyle(title).fontSize]).toEqual([169, 16, 358, '24px'])
    const name = canvas.getByText('Sauna & Cold Plunge Disclaimer')
    await expect(near(box(name).top - box(title).bottom)).toBe(64)
    await expect(cards.map((card) => near(box(card).width))).toEqual(Array(8).fill(358))
    await expect(expanded(cards)).toEqual(Array(8).fill('false'))
    await expect(cards.map((card) => near(box(card).height))).toEqual(Array(8).fill(41))
    // 120px above the footer, as it was: WQ166 redrew the desktop frames only.
    const closing = canvas.getByText(HEALTH_AND_SAFETY_CLOSING).closest('p') as HTMLElement
    await expect(near(box(page).bottom - box(closing).bottom)).toBe(120)
    // Nothing sticks on a phone: the Select goes with the page.
    await expect(getComputedStyle(menu.parentElement as HTMLElement).position).toBe('static')
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Terms & Conditions (2048:47335): three paragraphs of intro, 19 sections, the first with its sub-headings numbered, two closing paragraphs. */
export const TermsDesktop: Story = {
  name: 'Terms & Conditions, desktop (2048:47335)',
  args: { page: TERMS, slug: 'terms-and-conditions' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const { part, cards } = parts(canvasElement)
    await expect(canvas.getByText('The Paddock Wellness Club')).toBeVisible()
    // The intro's paragraphs are one text, 16px apart.
    const intro = [...(part('intro') as HTMLElement).querySelectorAll('p')]
    await expect(intro).toHaveLength(3)
    await expect(intro.slice(1).map((line, index) => near(box(line).top - box(intro[index]!).bottom))).toEqual([16, 16])
    await expect(headings(cards)).toEqual(TERMS_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
    await expect(expanded(cards)).toEqual(Array(19).fill('false'))
    // The first section, opened: three sub-sections 24px apart, each a sub-heading in Label 12 with its number from its
    // order, 12px above its paragraphs, which are 16px apart.
    const open = cards[0]!
    await openCard(open)
    const subs = within(open).getAllByRole('heading', { level: 3 })
    await expect(subs.map((heading) => heading.textContent)).toEqual(['1.1 Making a Booking', '1.2 Session Pricing', '1.3 Booking Confirmation'])
    await expect(subs.map((heading) => [getComputedStyle(heading).fontSize, getComputedStyle(heading).textTransform])).toEqual(Array(3).fill(['12px', 'uppercase']))
    const label = (open.querySelector('button') as HTMLElement).children[0] as HTMLElement
    await expect(near(box(subs[0]!).top - box(label).bottom)).toBe(24)
    const groups = subs.map((heading) => heading.parentElement as HTMLElement)
    await expect(groups.slice(1).map((group, index) => near(box(group).top - box(groups[index]!).bottom))).toEqual([24, 24])
    const firstLines = [...groups[0]!.querySelectorAll('p')]
    await expect(firstLines).toHaveLength(3)
    await expect([near(box(firstLines[0]!).top - box(subs[0]!).bottom), near(box(firstLines[1]!).top - box(firstLines[0]!).bottom)]).toEqual([12, 16])
    await expect(near(box(open).bottom - box(groups[2]!).bottom)).toBe(16)
    // The closing text: two paragraphs, 32px under the last section and 32px apart.
    const closing = [...(part('closing') as HTMLElement).querySelectorAll('p')]
    await expect(closing.map((line) => line.textContent)).toEqual([
      'By completing your booking, you confirm that you have read and agree to these Terms & Conditions and acknowledge the applicable Health & Safety Waiver.',
      'We look forward to welcoming you to The Paddock Wellness Club.',
    ])
    await expect([near(box(closing[0]!).top - box(cards[18]!).bottom), near(box(closing[1]!).top - box(closing[0]!).bottom)]).toEqual([32, 32])
  },
}

/** Terms & Conditions on a phone (1287:38288): two long headings take two lines, the chevron staying level with the first. */
export const TermsPhone: Story = {
  name: 'Terms & Conditions, phone (1287:38288)',
  args: { page: TERMS, slug: 'terms-and-conditions' },
  globals: PHONE,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const { cards, menu } = parts(canvasElement)
    await expect(within(menu).getByRole('combobox', { name: 'Information page' })).toHaveValue('terms-and-conditions')
    await expect(cards).toHaveLength(19)
    // (Shut, the first section's sub-headings are in the page but hidden: WQ163.)
    await expect(within(cards[0]!).getAllByRole('heading', { level: 3, hidden: true })).toHaveLength(3)
    // A heading that wraps keeps its chevron at the top, 16px down.
    for (const card of cards.slice(1)) {
      const chevron = card.querySelector('button svg') as SVGElement
      await expect(near(box(chevron).top - box(card).top)).toBe(16)
    }
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** What a sub-heading's look is made of: every one in a section must match the numbered one's. */
const LOOK = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textTransform', 'color'] as const
const look = (element: Element) => LOOK.map((name) => getComputedStyle(element)[name])

/**
 * W90c10 (WQ173): a section mixing numbered sub-headings and ones with no number ("5.1", "Swimwear", "Towels", "5.2"):
 * every one is a heading of the page at the same level, in the same Label 12 and spaced the same (sub-sections 24px
 * apart, each 12px above its text); the ones with no number are not counted.
 */
const playMixed: Story['play'] = async ({ canvas, canvasElement }) => {
  await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
  await fontsIn()
  const { cards } = parts(canvasElement)
  const open = cards[TERMS_MIXED_SECTION - 1]!
  await openCard(open)
  const subs = within(open).getAllByRole('heading', { level: 3 })
  await expect(subs.map((heading) => heading.textContent)).toEqual(['5.1 Sauna Sessions', 'Swimwear', 'Towels', '5.2 Leaving the Sauna'])
  await expect(subs.map((heading) => heading.tagName)).toEqual(Array(4).fill('H3'))
  // The same type as the numbered one (Label 12: 12px, capitals), and the same height.
  await expect([getComputedStyle(subs[0]!).fontSize, getComputedStyle(subs[0]!).textTransform]).toEqual(['12px', 'uppercase'])
  await expect(subs.map(look)).toEqual(Array(4).fill(look(subs[0]!)))
  await expect(subs.map((heading) => near(box(heading).height))).toEqual(Array(4).fill(near(box(subs[0]!).height)))
  // The same space above and below: 24px under the card's heading, sub-sections 24px apart, each 12px above its text.
  const label = (open.querySelector('button') as HTMLElement).children[0] as HTMLElement
  await expect(near(box(subs[0]!).top - box(label).bottom)).toBe(24)
  const groups = subs.map((heading) => heading.parentElement as HTMLElement)
  await expect(groups.slice(1).map((group, index) => near(box(group).top - box(groups[index]!).bottom))).toEqual([24, 24, 24])
  await expect(subs.map((heading) => near(box(heading.parentElement!.querySelector('p') as HTMLElement).top - box(heading).bottom))).toEqual([12, 12, 12, 12])
  await expect(near(box(open).bottom - box(groups[3]!).bottom)).toBe(16)
  // The other sections are as they were.
  await expect(headings(cards)).toEqual(TERMS_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
}

export const MixedSubHeadingsDesktop: Story = {
  name: 'Sub-headings with and without numbers, desktop (WQ173)',
  args: { page: TERMS_MIXED, slug: 'terms-and-conditions' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: playMixed,
}

export const MixedSubHeadingsPhone: Story = {
  name: 'Sub-headings with and without numbers, phone (WQ173)',
  args: { page: TERMS_MIXED, slug: 'terms-and-conditions' },
  globals: PHONE,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: playMixed,
}

/**
 * W91b (W91a noticed; WQ189's treatment): the links in an info page's text, as Sanity gives them, the way Terms' and
 * Privacy's contact lines have them ("Email: info@…", "Website: www.…"); then a link before a full stop, one starting
 * its paragraph before a comma, one in a bullet, and one link whose second word is bold (two spans of one link). Not
 * Figma's words: this file's own.
 */
const linkSpan = (key: string, text: string, mark: string, more: string[] = []) => ({ _type: 'span' as const, _key: key, text, marks: [...more, mark] })
const plainSpan = (key: string, text: string) => ({ _type: 'span' as const, _key: key, text, marks: [] as string[] })
const external = (key: string, url: string) => ({ _key: key, _type: 'link' as const, link: { destination: 'external' as const, document: null, url, sectionId: null } })
const linked = (key: string, children: ReturnType<typeof plainSpan>[], markDefs: ReturnType<typeof external>[], listItem: 'bullet' | null = null) => ({
  _type: 'block' as const,
  _key: key,
  style: 'normal' as const,
  listItem,
  level: listItem ? 1 : null,
  children,
  markDefs,
})
const TERMS_LINKS = {
  ...TERMS,
  sections: [
    {
      key: 'tl',
      heading: TERMS_HEADINGS[0]!,
      body: [
        linked('l1', [plainSpan('l1a', 'Email: '), linkSpan('l1b', 'info@thepaddockwellnessclub.co.uk', 'm1')], [external('m1', 'mailto:info@thepaddockwellnessclub.co.uk')]),
        linked('l2', [plainSpan('l2a', 'Website: '), linkSpan('l2b', 'www.thepaddockwellnessclub.co.uk', 'm2')], [external('m2', 'https://www.thepaddockwellnessclub.co.uk')]),
        linked('l3', [plainSpan('l3a', 'How we keep your details is in our '), linkSpan('l3b', 'Privacy Policy', 'm3'), plainSpan('l3c', '.')], [external('m3', '/info/privacy-policy')]),
        linked('l4', [linkSpan('l4a', 'Lost & Found', 'm4'), plainSpan('l4b', ', or ask at the desk.')], [external('m4', '/info/lost-and-found-policy')]),
        linked('l5', [plainSpan('l5a', 'Instagram: '), linkSpan('l5b', '@thepaddock', 'm5')], [external('m5', 'https://www.instagram.com/')], 'bullet'),
        linked('l6', [plainSpan('l6a', 'Questions? '), linkSpan('l6b', 'Call ', 'm6'), linkSpan('l6c', 'us', 'm6', ['strong']), plainSpan('l6d', ' any day.')], [external('m6', 'tel:+441422000000')]),
      ],
    },
    ...TERMS.sections.slice(1),
  ],
}

/**
 * W91b: how far the keyboard's ring round a link in running text stands clear of the letters before and after it on
 * its line, in px: [before, after] (negative: over them). Each letter is the box a text range gives it, found through
 * the paragraph in reading order (the words round a link are spans of their own). A letter on another line, or none,
 * can't meet the ring: Infinity.
 */
const STOPPED = /^[.,]/
function ringClearanceInText(link: HTMLElement): [number, number] {
  const style = getComputedStyle(link)
  const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth)
  const letters: Array<{ own: boolean; rect: DOMRect }> = []
  const walker = document.createTreeWalker(link.closest('p') as HTMLElement, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // The words only a screen reader gets ("(opens in a new tab)", WQ232) are not drawn: no letter of theirs counts.
    if (node.parentElement?.closest('.sr-only')) continue
    const text = node.textContent ?? ''
    for (let at = 0; at < text.length; at++) {
      if (/\s/.test(text[at]!)) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      letters.push({ own: link.contains(node), rect: range.getBoundingClientRect() })
    }
  }
  const first = letters.findIndex((letter) => letter.own)
  let last = first
  while (letters[last + 1]?.own) last++
  const lines = [...link.getClientRects()]
  const firstLine = lines[0]!
  const lastLine = lines[lines.length - 1]!
  const onLine = (rect: DOMRect, line: DOMRect) => (rect.top + rect.bottom) / 2 > line.top && (rect.top + rect.bottom) / 2 < line.bottom
  const before = letters[first - 1]
  // W134: a full stop or comma is inside the ring (measured below), so the next letter is the one after it.
  const after = letters[STOPPED.test(link.parentElement?.nextElementSibling?.textContent ?? '') ? last + 2 : last + 1]
  return [before && onLine(before.rect, firstLine) ? firstLine.left - reach - before.rect.right : Infinity, after && onLine(after.rect, lastLine) ? after.rect.left - (lastLine.right + reach) : Infinity]
}

/**
 * W91b (WQ189, as Confirm's presses have it since W90d6): reached with the keyboard, each link in the text has the
 * ring in the site's colour and width 1px out (the site's stands 2px out), with 2px of room either side; none before a link that starts its paragraph, and none inside a
 * link split by bold. The ring runs over no letter: at least half a pixel clear either side. The site's ring with no
 * room ran 0.56px over the colon of "Email:" and "Website:" (measured live on Terms and Privacy), so this fails on it.
 * W134 (Wayne, 20 Dec; it had 4px before it): a full stop or comma sits straight after the link's last letter, and the ring
 * goes round it: its inner edge is past it, and its outer edge short of the next word.
 */
const playLinkRings: Story['play'] = async ({ canvas, canvasElement }) => {
  await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
  await fontsIn()
  const { cards } = parts(canvasElement)
  const open = cards[0]!
  await openCard(open)
  const links = [...open.querySelectorAll<HTMLElement>('p a')]
  // What is seen of a link: its words without the ones only a screen reader gets.
  const seen = (link: HTMLElement): string => [...link.childNodes].filter((node) => !(node instanceof HTMLElement && node.classList.contains('sr-only'))).map((node) => node.textContent).join('')
  await expect(links.map(seen)).toEqual(['info@thepaddockwellnessclub.co.uk', 'www.thepaddockwellnessclub.co.uk', 'Privacy Policy', 'Lost & Found', '@thepaddock', 'Call ', 'us'])
  // W93a (WQ232): the one that goes to another site (https) opens a new tab and says so, in words that are not
  // drawn; the email, the site's own pages and the phone number stay in this tab. W93c: so does the site's own
  // domain typed in full ("Website:"): it is the home page, as a link inside the site.
  await expect(links[1]?.getAttribute('href')).toBe('/')
  await expect(links.map((link) => [link.getAttribute('target'), link.querySelector('.sr-only')?.textContent ?? null])).toEqual([
    [null, null],
    [null, null],
    [null, null],
    [null, null],
    ['_blank', ' (opens in a new tab)'],
    [null, null],
    [null, null],
  ])
  // [before, after] for each: the colons, the full stop, the start of a paragraph then the comma, the bullet's colon,
  // and the split link (nothing between its two spans).
  const room = [
    ['2px', '2px'],
    ['2px', '2px'],
    ['2px', '-2px'],
    ['0px', '-2px'],
    ['2px', '2px'],
    ['2px', '0px'],
    ['0px', '2px'],
  ]
  const measured: Record<string, [number, number]> = {}
  const stopped: string[] = []
  // From the section's heading to each link in turn with the keyboard, as a visitor moves.
  ;(open.querySelector('button') as HTMLElement).focus()
  for (const [index, link] of links.entries()) {
    await userEvent.tab()
    await expect(document.activeElement).toBe(link)
    const style = getComputedStyle(link)
    await expect([style.outlineStyle, style.outlineWidth, style.outlineOffset]).toEqual(['solid', '2px', '1px'])
    await waitFor(() => expect(style.outlineColor).toBe(style.color))
    await expect([style.marginLeft, style.marginRight], seen(link)).toEqual(room[index])
    measured[seen(link)] = ringClearanceInText(link)
    const following = link.parentElement?.nextElementSibling
    if (!STOPPED.test(following?.textContent ?? '')) continue
    stopped.push(seen(link))
    const box = (node: Node, from: number) => {
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, from + 1)
      return range.getBoundingClientRect()
    }
    const letters = link.firstChild as Text
    const [lastLetter, stop] = [box(letters, letters.data.length - 1), box(following!.firstChild as Text, 0)]
    await expect(Math.abs(stop.left - lastLetter.right), `${seen(link)}: from its last letter to the stop`).toBeLessThan(0.1)
    await expect(Math.abs(stop.bottom - lastLetter.bottom), `${seen(link)}: on the same line`).toBeLessThan(1)
    await expect(link.getBoundingClientRect().right + Number.parseFloat(style.outlineOffset), `${seen(link)}: the ring goes round the stop`).toBeGreaterThanOrEqual(stop.right - 0.5)
  }
  // The split link's two spans meet each other, not other words: measured as one link elsewhere, so left out here.
  const words = JSON.stringify(measured)
  for (const [name, [before, after]] of Object.entries(measured)) {
    if (name === 'Call ' || name === 'us') continue
    await expect(before, `${name} before: ${words}`).toBeGreaterThanOrEqual(0.5)
    await expect(after, `${name} after: ${words}`).toBeGreaterThanOrEqual(0.5)
  }
  // The full stop and the comma were both measured, and the comma's next word too (the full stop ends its paragraph).
  await expect(stopped).toEqual(['Privacy Policy', 'Lost & Found'])
  await expect(Number.isFinite(measured['Lost & Found']?.[1]), words).toBe(true)
  await expect([measured['info@thepaddockwellnessclub.co.uk']?.[0], measured['@thepaddock']?.[0]].every(Number.isFinite), words).toBe(true)
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
}

export const LinkRingsDesktop: Story = {
  name: 'W91b: links in the text: the keyboard ring clears the words either side, desktop',
  args: { page: TERMS_LINKS, slug: 'terms-and-conditions' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: playLinkRings,
}

export const LinkRingsPhone: Story = {
  name: 'W91b: links in the text: the keyboard ring clears the words either side, phone',
  args: { page: TERMS_LINKS, slug: 'terms-and-conditions' },
  globals: PHONE,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: playLinkRings,
}

/** Privacy (2048:47162): 16 sections, the first of plain paragraphs; no closing text. */
export const PrivacyDesktop: Story = {
  name: 'Privacy Policy, desktop (2048:47162)',
  args: { page: PRIVACY, slug: 'privacy-policy' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/privacy-policy' } } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    const { part, cards } = parts(canvasElement)
    await expect(headings(cards)).toEqual(PRIVACY_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
    await expect(cards[0]!.querySelectorAll('[data-section-text] p')).toHaveLength(4)
    await expect(within(cards[0]!).queryAllByRole('heading', { level: 3, hidden: true })).toEqual([])
    await expect(part('closing')).toBeNull()
  },
}

/** Lost & Found (2048:47803): no sub-heading, no date and no sections that open: the intro, then plain text under headings with no numbers. */
export const LostAndFoundDesktop: Story = {
  name: 'Lost & Found Policy, desktop (2048:47803)',
  args: { page: LOST_AND_FOUND, slug: 'lost-and-found-policy' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/lost-and-found-policy' } } },
  play: async ({ canvas, canvasElement }) => {
    const title = canvas.getByRole('heading', { level: 1, name: 'Lost & Found Policy' })
    await fontsIn()
    const { part, cards } = parts(canvasElement)
    await expect([part('sub-header'), part('sections'), part('closing'), cards.length]).toEqual([null, null, null, 0])
    await expect(canvas.queryByText(/^Last updated/)).toBeNull()
    // The intro is the first thing in the column, 160px under the title (WQ166); the text 32px under it.
    const intro = (part('intro') as HTMLElement).querySelector('p') as HTMLElement
    await expect([near(box(title).top), near(box(intro).top - box(title).bottom)]).toEqual([160, 160])
    const text = (part('body') as HTMLElement).querySelector('[data-section-text]') as HTMLElement
    await expect(near(box(text).top - box(intro).bottom)).toBe(32)
    // Five blocks 32px apart, each a heading of the page in Label 12 with no number, 16px above what is under it.
    const heads = within(text).getAllByRole('heading', { level: 2 })
    await expect(heads.map((heading) => heading.textContent)).toEqual(['General Guidelines', 'Retention Periods', 'Claiming Lost Property', 'Unclaimed Items', 'Responsibility for Personal Belongings'])
    const blocks = heads.map((heading) => heading.parentElement as HTMLElement)
    await expect(blocks.slice(1).map((one, index) => near(box(one).top - box(blocks[index]!).bottom))).toEqual(Array(4).fill(32))
    await expect(near(box(within(blocks[0]!).getByRole('list')).top - box(heads[0]!).bottom)).toBe(16)
    // "Claiming Lost Property": two paragraphs, a list of three, a paragraph, each 16px from the last.
    const claiming = [...(blocks[2]!.children[1] as HTMLElement).children] as HTMLElement[]
    await expect(claiming.map((one) => one.tagName)).toEqual(['P', 'P', 'UL', 'P'])
    await expect(claiming.slice(1).map((one, index) => near(box(one).top - box(claiming[index]!).bottom))).toEqual([16, 16, 16])
    await expect(within(claiming[2]!).getAllByRole('listitem')).toHaveLength(3)
  },
}

/** Lost & Found on a phone (1291:39233). */
export const LostAndFoundPhone: Story = {
  name: 'Lost & Found Policy, phone (1291:39233)',
  args: { page: LOST_AND_FOUND, slug: 'lost-and-found-policy' },
  globals: PHONE,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/lost-and-found-policy' } } },
  play: async ({ canvas, canvasElement }) => {
    const title = canvas.getByRole('heading', { level: 1, name: 'Lost & Found Policy' })
    await fontsIn()
    const { part, menu } = parts(canvasElement)
    await expect(within(menu).getByRole('combobox', { name: 'Information page' })).toHaveValue('lost-and-found-policy')
    const intro = (part('intro') as HTMLElement).querySelector('p') as HTMLElement
    await expect([near(box(intro).top - box(title).bottom), near(box(intro).width)]).toEqual([64, 358])
    await expect(canvas.getAllByRole('heading', { level: 2 })).toHaveLength(5)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * Not drawn: a page whose words have not been moved into the new parts (every live page until the lead enters them;
 * Shipping & Returns has no frame of its own): its title, the menu and its older text, in the Health & Safety layout.
 */
export const NotMovedYet: Story = {
  name: 'A page with only its older text (Shipping & Returns: no frame)',
  args: { page: NOT_MOVED_YET, slug: 'shipping-and-returns' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/shipping-and-returns' } } },
  play: async ({ canvas, canvasElement }) => {
    const title = canvas.getByRole('heading', { level: 1, name: 'Shipping & Returns' })
    await fontsIn()
    const { part, cards, menu } = parts(canvasElement)
    await expect([part('sub-header'), part('intro'), part('sections'), part('closing'), cards.length]).toEqual([null, null, null, null, 0])
    const words = canvas.getByText('To be written.').closest('p') as HTMLElement
    await expect([near(box(words).top - box(title).bottom), near(box(words).left)]).toEqual([160, MAIN[0]])
    await expect(within(menu).getByRole('link', { name: 'Shipping & Returns' })).toHaveAttribute('aria-current', 'page')
    // The menu is taller than this page's words, so the row is as tall as the menu, with the page's 160px under it
    // (as Figma's Manage Cookies, 2048:47957, whose menu is the taller too). This page is shorter than the window,
    // which it fills, so the 160px are read from the page, not measured to its foot.
    const { page } = parts(canvasElement)
    await expect([box(menu).bottom > box(words).bottom, getComputedStyle(page).paddingBottom]).toEqual([true, '160px'])
  },
}

/** The sections open and shut by the keyboard, each saying which it is; opening one leaves the others as they were. */
export const SectionsByKeyboard: Story = {
  name: 'The sections open and shut by the keyboard',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { cards } = parts(canvasElement)
    const first = canvas.getByRole('button', { name: '1. Health & Medical Conditions' })
    const second = canvas.getByRole('button', { name: '2. Understanding & Accepting the Risks' })
    const third = canvas.getByRole('button', { name: '3. Customer Responsibilities' })
    // Each button names what it opens, and what it opens is named by it. Every one starts shut (WQ163).
    const held = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-controls') as string) as HTMLElement
    await expect(held(first).getAttribute('aria-labelledby')).toBe(first.id)
    await expect(held(second).getAttribute('aria-labelledby')).toBe(second.id)
    await expect(expanded(cards)).toEqual(Array(8).fill('false'))
    await expect([held(first), held(second)].map((one) => getComputedStyle(one).visibility)).toEqual(['hidden', 'hidden'])
    // Tab reaches the headings in order; Enter and Space open and shut.
    first.focus()
    await userEvent.keyboard('{Enter}')
    await expect(expanded(cards).slice(0, 3)).toEqual(['true', 'false', 'false'])
    await waitFor(() => expect(held(first)).toBeVisible())
    await expect(held(first)).toHaveAccessibleName('1. Health & Medical Conditions')
    await userEvent.tab()
    await expect(second).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(expanded(cards).slice(0, 3)).toEqual(['true', 'true', 'false'])
    await waitFor(() => expect(held(second)).toBeVisible())
    await userEvent.tab()
    await expect(third).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(expanded(cards).slice(0, 3)).toEqual(['true', 'true', 'true'])
    // Shut by the keyboard: the first and the second.
    first.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.tab()
    await userEvent.keyboard(' ')
    await expect(expanded(cards).slice(0, 3)).toEqual(['false', 'false', 'true'])
    // Hidden once they have finished shutting (WQ80), and then out of the Tab order and a screen reader's way.
    await waitFor(() => expect(held(first)).not.toBeVisible())
    await waitFor(() => expect(held(second)).not.toBeVisible())
    await expect(getComputedStyle(held(first)).visibility).toBe('hidden')
  },
}

/** The header's height from 768px (components/frame/Header.tsx): it lies over the top of the page, and comes back on any scroll up. */
const HEADER = 73

/**
 * WQ158: the menu lists every info page in the Studio's order, the page being read in Text/Primary and the rest muted.
 * WQ166: it stays in the window as the page scrolls, 180px from the window's top (Figma: the menu's frame is sticky at
 * top 0 with 180px above its first line), so the header never lies over it when it comes back on a scroll up.
 */
export const MenuDesktop: Story = {
  name: 'The menu: every info page, this one marked',
  args: { page: TERMS, slug: 'terms-and-conditions' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } } },
  play: async ({ canvas, canvasElement }) => {
    await fontsIn()
    const { menu } = parts(canvasElement)
    await expect(canvas.getByRole('navigation', { name: 'Information' })).toBe(menu)
    const links = within(menu).getAllByRole('link')
    await expect(links.map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([
      ['Terms & Conditions', '/info/terms-and-conditions', 'page'],
      ['Privacy Policy', '/info/privacy-policy', null],
      ['Health & Safety', '/info/health-and-safety', null],
      ['Shipping & Returns', '/info/shipping-and-returns', null],
      ['Lost & Found Policy', '/info/lost-and-found-policy', null],
      ['Manage Cookies', '/info/manage-cookies', null],
    ])
    // Label 12, 16px apart; colour is the only mark.
    const [primary, muted] = [painted(menu, 'text-text-primary', 'color'), painted(menu, 'text-text-muted-primary', 'color')]
    await expect(links.map((link) => getComputedStyle(link).color)).toEqual([primary, muted, muted, muted, muted, muted])
    await expect(links.map((link) => [getComputedStyle(link).fontSize, getComputedStyle(link).textTransform, getComputedStyle(link).textDecorationLine])).toEqual(Array(6).fill(['12px', 'uppercase', 'none']))
    await expect(links.slice(1).map((link, index) => near(box(link).top - box(links[index]!).bottom))).toEqual(Array(5).fill(16))
    // At rest its first line is level with the parts' first line, 160px under the title.
    const title = canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })
    const column = canvasElement.querySelector('[data-info-parts]') as HTMLElement
    const top = near(box(links[0]!).top)
    await expect([top, near(box(column).top - box(title).bottom)]).toEqual([near(box(column).top), 160])
    // It stays in the window as the page scrolls (WQ166), its first line 180px down: 107px clear of the header, which
    // is 73px high and comes back over the top of the window on a scroll up.
    window.scrollTo({ top: 600, behavior: 'instant' })
    await waitFor(() => expect(near(box(links[0]!).top)).toBe(180))
    await expect(near(box(links[0]!).top) - HEADER).toBe(107)
    // Scrolling back up it stays there until the page's own place for it comes down to it, and goes back with the page.
    window.scrollTo({ top: 300, behavior: 'instant' })
    await waitFor(() => expect(Math.round(window.scrollY)).toBe(300))
    await expect(near(box(links[0]!).top)).toBe(180)
    window.scrollTo({ top: 0, behavior: 'instant' })
    await waitFor(() => expect(near(box(links[0]!).top)).toBe(top))
  },
}

/**
 * W116 (WQ373): a page's button, under the intro and above the sections, 32px from each: Figma's filled Button
 * (Type=primary, Big=No), as wide as its words. Manage Cookies': it opens the cookie settings over the page.
 */
const playButton: Story['play'] = async ({ canvas, canvasElement }) => {
  await fontsIn()
  const { part, cards } = parts(canvasElement)
  const intro = (part('intro') as HTMLElement).querySelector('p') as HTMLElement
  const button = canvas.getByRole('link', { name: 'Change cookie settings' })
  await expect([button.getAttribute('href'), button.getAttribute('aria-haspopup'), button.closest('[data-info-part]')?.getAttribute('data-info-part')]).toEqual(['#cookie-settings', 'dialog', 'button'])
  await expect([near(box(button).top - box(intro).bottom), near(box(cards[0]!).top - box(button).bottom), near(box(button).left - box(intro).left)]).toEqual([32, 32, 0])
  await expect([getComputedStyle(button).backgroundColor, getComputedStyle(button).color, getComputedStyle(button).borderRadius]).toEqual([painted(button, 'bg-surface-secondary'), painted(button, 'text-text-secondary', 'color'), '4px'])
  // As wide as its words, never the whole column.
  await expect(box(button).width).toBeLessThan(box(intro).width - 100)
  await expect(headings(cards)).toEqual(['1. What Cookies Are', '2. Changing Your Choices'])
  // The keyboard reaches it before the sections.
  button.focus()
  await userEvent.tab()
  await expect(cards[0]!.contains(document.activeElement)).toBe(true)
}
export const ButtonDesktop: Story = {
  name: 'A page with a button (Manage Cookies), desktop',
  args: { page: MANAGE_COOKIES, slug: 'manage-cookies' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/manage-cookies' } } },
  play: playButton,
}
export const ButtonPhone: Story = {
  name: 'A page with a button (Manage Cookies), phone',
  args: { page: MANAGE_COOKIES, slug: 'manage-cookies' },
  globals: PHONE,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/manage-cookies' } } },
  play: playButton,
}

/** A button whose page is not published, or with no words, is not drawn; nor is any button where the parts are a popup's or a waiver's. */
export const ButtonWithNowhereToGo: Story = {
  name: 'A button with nowhere to go is not drawn',
  args: { page: { ...MANAGE_COOKIES, button: { text: 'A page not published', link: { destination: 'page', document: null, url: null, sectionId: null } } }, slug: 'manage-cookies' },
  globals: DESKTOP,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/info/manage-cookies' } } },
  play: async ({ canvasElement }) => {
    const { part, cards } = parts(canvasElement)
    const intro = (part('intro') as HTMLElement).querySelector('p') as HTMLElement
    await expect(part('button')).toBeNull()
    await expect(near(box(cards[0]!).top - box(intro).bottom)).toBe(32)
  },
}

/** On a phone the menu is the Select: it shows the page being read, lists every page, and a choice of another goes there. */
export const MenuPhone: Story = {
  name: 'The menu on a phone: the Select goes to the page chosen',
  globals: PHONE,
  play: async ({ canvasElement }) => {
    const { menu } = parts(canvasElement)
    const select = within(menu).getByRole('combobox', { name: 'Information page' }) as HTMLSelectElement
    await expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ['terms-and-conditions', 'Terms & Conditions'],
      ['privacy-policy', 'Privacy Policy'],
      ['health-and-safety', 'Health & Safety'],
      ['shipping-and-returns', 'Shipping & Returns'],
      ['lost-and-found-policy', 'Lost & Found Policy'],
      ['manage-cookies', 'Manage Cookies'],
    ])
    const push = getRouter().push
    // The page being read again: nowhere to go.
    await userEvent.selectOptions(select, 'health-and-safety')
    await expect(push).not.toHaveBeenCalled()
    await userEvent.selectOptions(select, 'privacy-policy')
    await expect(push).toHaveBeenCalledTimes(1)
    await expect(push).toHaveBeenCalledWith('/info/privacy-policy', { transitionTypes: PAGE_TRANSITION_TYPES })
  },
}
