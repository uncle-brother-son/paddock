import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor, within } from 'storybook/test'

import { painted, seenWords } from '@/components/ui/story-kit'

import { MembershipFeature } from './MembershipFeature'
import { SAMPLE_FEATURE_CARDS_MONTHLY_ONLY, SAMPLE_MEMBERSHIP_FEATURE, SAMPLE_MEMBERSHIPS_ADDRESS } from './sample-membership-feature'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "MembershipFeature" (2324:15166): its two variants in Light and Dark, then the cards coming up one after another
// (desktop) and across the window (mobile) as the page scrolls, the keyboard reaching a card on a phone, reduced motion,
// and what a page with fewer plans on sale shows (W116, WQ391).

const meta = {
  title: 'Modules/Content/MembershipFeature',
  component: MembershipFeature,
  // The cards stand on a picture, which the check can't see: it reads the colour of the section behind.
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  // Not the visitor's own setting, which is "reduced" until the page has woken up.
  args: { ...SAMPLE_MEMBERSHIP_FEATURE, reducedMotion: false },
} satisfies Meta<typeof MembershipFeature>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="membership-feature"]') as HTMLElement
  const part = (name: string) => section.querySelector(`[data-membership-feature="${name}"]`) as HTMLElement
  return { section, track: part('track'), background: part('background'), list: part('cards'), cards: [...section.querySelectorAll<HTMLElement>('[data-feature-card]')] }
}

const inCard = (card: HTMLElement, name: string) => card.querySelector(`[data-feature-card-part="${name}"]`) as HTMLElement
const middleOf = (element: Element) => box(element).top + box(element).height / 2

/** What each card says, top to bottom. */
const said = (canvasElement: HTMLElement) =>
  parts(canvasElement).cards.map((card) => [inCard(card, 'line')?.textContent, inCard(card, 'name').textContent, inCard(card, 'from').textContent, ...[...card.querySelectorAll('[data-feature-item]')].map((line) => line.textContent)])

const FIGMA_WORDS = [
  ['4 Sessions a month', 'Foal', 'From £45', 'Monthly or Yearly Membership', '4 Sessions a month', 'Herd benefits after 6 months (Immediate on Yearly)'],
  ['8 Sessions a month', 'Yearling', 'From £79', 'Monthly or Yearly Membership', '8 Sessions a month', 'Herd benefits after 6 months (Immediate on Yearly)'],
  ['Unlimited sessions', 'Champion', 'From £109', 'Monthly or Yearly Membership', 'Unlimited sessions', 'Herd benefits after 6 months (Immediate on Yearly)'],
]

/** Figma's first frame, 546.25px down the module in a window of 800px (half a window and 146.25px), and 436px from each frame to the next. */
const frameTop = (index: number) => window.innerHeight / 2 + 146.25 + index * 436

/** A card's parts, as Figma's MembershipPlanCard is in this module (2324:15089). `nameSize`: the H1's, 28px from 768px and 24px below. */
const cardAsDrawn = async (section: HTMLElement, card: HTMLElement, nameSize: string = '28px') => {
  const [line, name, from, lines] = [inCard(card, 'line'), inCard(card, 'name'), inCard(card, 'from'), inCard(card, 'lines')]
  const link = within(card).getByRole('link')
  await expect([getComputedStyle(card).backgroundColor, getComputedStyle(card).borderRadius, getComputedStyle(card).padding]).toEqual([painted(section, 'bg-surface-primary'), '4px', '16px'])
  await expect([getComputedStyle(line).fontSize, getComputedStyle(name).fontSize, getComputedStyle(from).fontSize, getComputedStyle(from).color]).toEqual(['12px', nameSize, '12px', painted(section, 'text-text-muted-primary', 'color')])
  await expect([near(box(line).top - box(card).top), near(box(name).top - box(line).bottom), near(box(from).top - box(name).bottom), near(box(lines).top - box(from).bottom)]).toEqual([16, 80, 12, 120])
  await expect([near(box(link).top - box(lines).bottom), near(box(card).bottom - box(link).bottom), near(box(link).height), near(box(link).width - box(card).width)]).toEqual([40, 16, 40, -32])
  await expect([getComputedStyle(link).backgroundColor, getComputedStyle(link).color]).toEqual([painted(section, 'bg-surface-secondary'), painted(section, 'text-text-secondary', 'color')])
}

/**
 * Device=desktop (2324:15165): the picture as large as the window, and the three cards on six columns each, from the
 * third, the tenth and the seventeenth (134, 547 and 960; 346 wide), each in the middle of a frame a window tall. The
 * first frame is half a window and 146.25px down the module (546.25 in Figma's window of 800) and each of the others
 * 436px after the one before, so the module is a window taller than where the last starts.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { section, track, background, cards } = parts(canvasElement)
    await fontsIn(inCard(cards[0]!, 'name'), inCard(cards[0]!, 'line'))
    const windowHeight = window.innerHeight
    await expect(canvas.getByRole('heading', { level: 2, name: 'Memberships' })).toBeInTheDocument()
    await expect(said(canvasElement)).toEqual(FIGMA_WORDS)
    await expect([near(box(background).top), near(box(background).height), near(box(background).width), background.dataset.theme]).toEqual([0, windowHeight, document.documentElement.clientWidth, 'dark'])
    await expect(canvas.getByRole('img', { name: 'Four people laughing on a sauna bench' })).toBeInTheDocument()
    await expect(cards.map((card) => [near(box(card).left), near(box(card).width)])).toEqual([[134, 346], [547, 346], [960, 346]])
    for (const [index, card] of cards.entries()) await expect(near(middleOf(card) - box(track).top)).toBe(near(frameTop(index) + windowHeight / 2))
    await expect(near(box(track).height)).toBe(near(frameTop(2) + windowHeight))
    for (const card of cards) await cardAsDrawn(section, card)
    // Figma's card is 438 tall with its button 42; the site's Big button is 40 (W73) and its type sets the lines 2px closer.
    await expect(cards.map((card) => Math.round(box(card).height))).toEqual([434, 434, 434])
    // W132: each link's name says which card it is on, after the words that are seen; none of it is seen, or said twice.
    await expect(canvas.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href'), link.hasAttribute('aria-describedby')])).toEqual(
      cards.map((card) => [`More info about the ${inCard(card, 'name').textContent} membership`, SAMPLE_MEMBERSHIPS_ADDRESS, false]),
    )
    for (const link of canvas.getAllByRole('link', { name: /^More info about the .+ membership$/ })) await expect(seenWords(link)).toBe('More info')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** A page round the module, so there is something to scroll from and to. */
const onAPage: Story['render'] = (args) => (
  <>
    <div className="h-320" />
    <MembershipFeature {...args} />
    <div className="h-[1200px]" />
  </>
)

/** Puts the page where the module has gone `down` up the window. */
const scrolledInto = async (track: HTMLElement, down: number) => {
  window.scrollTo(0, window.scrollY + box(track).top + down)
  await waitFor(() => expect(Math.abs(box(track).top + down)).toBeLessThan(1))
}

/**
 * WQ391, from 768px: the picture stays while the cards come up over it. Each stops in the middle of the window, one
 * after another, and stays there; when the third has, the module's foot is at the window's, and it scrolls on.
 */
export const CardsComeUp: Story = {
  name: 'Scrolling brings the cards up, one after another',
  globals: DESKTOP,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { track, background, cards } = parts(canvasElement)
    await fontsIn(inCard(cards[0]!, 'name'))
    const windowHeight = window.innerHeight
    // To the pixel: the page scrolls by whole pixels, and Figma's first frame starts a quarter of one down.
    const middles = () => cards.map((card) => Math.round(middleOf(card) - windowHeight / 2))
    try {
      // As the module takes the window the first card is still on its way: 146.25px and half its own height under the middle.
      await scrolledInto(track, 0)
      await expect([near(box(background).top), middles()[0]]).toEqual([0, Math.round(frameTop(0))])
      await scrolledInto(track, frameTop(0))
      await expect([near(box(background).top), ...middles()]).toEqual([0, 0, 436, 872])
      await scrolledInto(track, frameTop(0) + 200)
      await expect(middles()).toEqual([0, 236, 672])
      await scrolledInto(track, frameTop(1))
      await expect(middles()).toEqual([0, 0, 436])
      await scrolledInto(track, frameTop(2))
      await expect([near(box(background).top), ...middles(), Math.round(box(track).bottom)]).toEqual([0, 0, 0, 0, windowHeight])
      // Then it scrolls on, with all three.
      await scrolledInto(track, frameTop(2) + 150)
      await expect([Math.round(box(background).top), ...middles()]).toEqual([-150, -150, -150, -150])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Where a phone's row is: each card's left edge. */
const lefts = (cards: HTMLElement[]) => cards.map((card) => near(box(card).left))

/**
 * Device=mobile (2324:15164), at the row's end, as Figma draws it: the picture as large as the window with 4px corners,
 * and the cards in a row in the middle of it, each five of the grid's six columns (297) and 67px apart, the last on the
 * grid's last five columns (77 to 374).
 */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, track, background, list, cards } = parts(canvasElement)
    await fontsIn(inCard(cards[0]!, 'name'), inCard(cards[0]!, 'line'))
    const windowHeight = window.innerHeight
    try {
      await expect(said(canvasElement)).toEqual(FIGMA_WORDS)
      // The row's length: three cards, the two 67s between them, and the margin the first starts behind.
      await expect(near(box(track).height)).toBe(windowHeight + 3 * 297 + 2 * 67 + 16)
      await scrolledInto(track, box(track).height - windowHeight)
      await waitFor(() => expect(lefts(cards)).toEqual([77 - 2 * 364, 77 - 364, 77]))
      await expect([near(box(background).top), near(box(background).height), getComputedStyle(background).borderRadius, near(box(list).top)]).toEqual([0, windowHeight, '4px', 0])
      await expect(cards.map((card) => [near(box(card).width), Math.abs(middleOf(card) - windowHeight / 2) < 1])).toEqual(cards.map(() => [297, true]))
      await expect(new Set(cards.map((card) => near(box(card).height))).size).toBe(1)
      await cardAsDrawn(section, cards[2]!, '24px')
      await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/**
 * WQ391, below 768px: the picture and the row stay while the page scrolls the row's length, and the row goes from right
 * to left in step with it. It starts with the first card just off the window's right edge and ends with the last
 * lined up; then the module scrolls on.
 */
export const CardsGoAcross: Story = {
  name: 'Scrolling takes the cards across (mobile)',
  globals: MOBILE,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { track, background, list, cards } = parts(canvasElement)
    const [windowWidth, windowHeight] = [document.documentElement.clientWidth, window.innerHeight]
    const room = box(track).height - windowHeight
    // The first card's left edge: from the window's right edge to where the last card ends lined up.
    const [from, to] = [windowWidth, 77 - 2 * 364]
    try {
      // Before the module has the window, on its way up, the cards are off it.
      await expect(lefts(cards)).toEqual([from, from + 364, from + 728])
      for (const along of [0, 0.25, 0.5, 1]) {
        await scrolledInto(track, room * along)
        // The page scrolls by whole pixels, so the row is within one of where the sum puts it.
        await waitFor(() => expect(Math.abs(lefts(cards)[0]! - (from + (to - from) * along))).toBeLessThan(1))
        await expect([near(box(background).top), near(box(list).top)]).toEqual([0, 0])
      }
      await scrolledInto(track, room + 120)
      await expect([near(box(background).top), near(box(list).top), ...lefts(cards)]).toEqual([-120, -120, to, to + 364, to + 728])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** The keyboard reaches a card that is off the window: the page goes to where that card is lined up on the grid's last five columns. */
export const KeyboardReachesACard: Story = {
  name: 'The keyboard reaches each card (mobile)',
  globals: MOBILE,
  render: onAPage,
  play: async ({ canvas, canvasElement }) => {
    const { track, cards } = parts(canvasElement)
    const links = canvas.getAllByRole('link', { name: /^More info about the/ })
    try {
      await scrolledInto(track, 0)
      for (const index of [0, 1, 2, 0]) {
        links[index]!.focus()
        await waitFor(() => expect(near(box(cards[index]!).left)).toBe(77))
        await expect([near(box(track).top) <= 0, box(links[index]!).right <= document.documentElement.clientWidth]).toEqual([true, true])
      }
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion, from 768px: nothing is held. The picture, a window tall, with the three cards in their row in the middle of it. */
export const ReducedMotion: Story = {
  name: 'With reduced motion',
  globals: DESKTOP,
  args: { reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { track, background, list, cards } = parts(canvasElement)
    await fontsIn(inCard(cards[0]!, 'name'))
    const windowHeight = window.innerHeight
    try {
      await expect([getComputedStyle(background).position, getComputedStyle(list).position, ...cards.map((card) => getComputedStyle(card.parentElement!).position)]).toEqual(['absolute', 'relative', 'static', 'static', 'static'])
      await expect([near(box(track).height), near(box(background).height)]).toEqual([windowHeight, windowHeight])
      await expect(cards.map((card) => [near(box(card).left), near(box(card).width), near(middleOf(card) - middleOf(track))])).toEqual([[134, 346, 0], [547, 346, 0], [960, 346, 0]])
      await scrolledInto(track, 300)
      await expect([near(box(background).top), ...cards.map((card) => near(middleOf(card) - middleOf(track)))]).toEqual([-300, 0, 0, 0])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion, below 768px: the row's end would leave only the last card in sight, so they are one under another on the picture, 8px apart, each on the grid's last five columns. */
export const ReducedMotionMobile: Story = {
  name: 'With reduced motion (mobile)',
  globals: MOBILE,
  args: { reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { track, background, cards } = parts(canvasElement)
    await fontsIn(inCard(cards[0]!, 'name'))
    await expect(cards.map((card) => [near(box(card).left), near(box(card).width)])).toEqual(cards.map(() => [77, 297]))
    await expect([near(box(cards[0]!).top - box(track).top), near(box(cards[1]!).top - box(cards[0]!).bottom), near(box(cards[2]!).top - box(cards[1]!).bottom), near(box(track).bottom - box(cards[2]!).bottom)]).toEqual([120, 8, 8, 120])
    await expect([near(box(background).top - box(track).top), near(box(background).height - box(track).height), getComputedStyle(background).position]).toEqual([0, 0, 'absolute'])
    await expect(cards.map((card) => card.parentElement!.style.translate)).toEqual(['', '', ''])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Sold by the month only: each card says so, and lists Monthly's own benefit as its card writes it. */
export const MonthlyOnly: Story = {
  name: 'Plans sold by the month only',
  globals: DESKTOP,
  args: { cards: SAMPLE_FEATURE_CARDS_MONTHLY_ONLY },
  play: async ({ canvasElement }) => {
    await expect(said(canvasElement)[0]).toEqual(['4 Sessions a month', 'Foal', 'From £45', 'Monthly Membership', '4 Sessions a month', 'Herd benefits after 6 months'])
  },
}

/** Two tiers on sale: each keeps its own place. Where no page holds the Memberships there is nowhere for "More info" to go, and it is not drawn. */
export const TwoCardsNoPage: Story = {
  name: 'Two tiers, and no Memberships page to go to',
  globals: DESKTOP,
  args: { cards: SAMPLE_MEMBERSHIP_FEATURE.cards.slice(0, 2), moreHref: null, theme: 'dark', sectionId: 'join' },
  play: async ({ canvas, canvasElement }) => {
    const { section, track, cards } = parts(canvasElement)
    await expect([section.id, section.dataset.theme]).toEqual(['join', 'dark'])
    await expect(cards.map((card) => near(box(card).left))).toEqual([134, 547])
    await expect(near(box(track).height)).toBe(near(frameTop(1) + window.innerHeight))
    await expect(canvas.queryByRole('link')).toBeNull()
  },
}

/** With no tier on sale the module is not drawn. */
export const NoCards: Story = {
  name: 'No membership on sale',
  args: { cards: [] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-module="membership-feature"]')).toBeNull()
  },
}
