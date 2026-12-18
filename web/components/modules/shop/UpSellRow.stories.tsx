import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'

import { SAMPLE_LIST_ADDRESS, SAMPLE_OTHER_EVENTS } from '@/components/events/sample-events'
import { SAMPLE_ITEMS, SAMPLE_SIMILAR } from '@/components/shop/sample-shop'
import { painted, whenStill } from '@/components/ui/story-kit'
import { merchRowCards } from '@/lib/shop/row'

import { UpSellRow } from './UpSellRow'

const meta = {
  title: 'Modules/Shop/UpSellRow',
  component: UpSellRow,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { type: 'events', cards: SAMPLE_OTHER_EVENTS, allHref: SAMPLE_LIST_ADDRESS },
} satisfies Meta<typeof UpSellRow>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const row = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-event="others"]') as HTMLElement
const cardsOf = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll('[data-event="card"]')]

/** The page module's row (W116): the eight newest of the sample shop's products, never its gift card. */
const MERCH = merchRowCards({ items: SAMPLE_ITEMS.filter((item) => item.card.id !== 'gift'), picked: [] })
const merch = (over: { cards?: typeof MERCH; heading?: string; link?: { text: string; href: string } | null; theme?: 'dark' | null; sectionId?: string | null; reducedMotion?: boolean } = {}) => ({
  type: 'merch' as const,
  cards: over.cards ?? MERCH,
  heading: over.heading ?? 'Our Merch',
  link: over.link === undefined ? { text: 'Shop all', href: '/shop' } : over.link,
  section: { theme: over.theme ?? null, sectionId: over.sectionId ?? null },
  reducedMotion: over.reducedMotion ?? false,
})
const merchParts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="up-sell-row"]') as HTMLElement
  const strip = section.querySelector('[data-up-sell="strip"]') as HTMLElement
  return { section, strip, cards: [...strip.querySelectorAll('li')] }
}
const lefts = (cards: Element[]) => cards.map((card) => Math.round(box(card).left))
const pointer = (x: number, type = 'mouse') => ({ pointerId: 1, pointerType: type, button: 0, isPrimary: true, clientX: x, clientY: 400 })

/**
 * Figma "UpSellRow", Device=desktop, Type=events (1402:50607; on the Event page 1684:41961): 160px above and below;
 * "Other Events" in Label 12, 8px in from the grid's edge, with "All Events" at the right (WQ60: to the events list
 * on Exclusive Hire); 32px beneath them three EventCards, 8 of the grid's columns each (464), 8px apart.
 */
export const Desktop: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const section = row(canvasElement)
    const heading = canvas.getByRole('heading', { level: 2, name: 'Other Events' })
    await expect([Math.round(box(heading).left), Math.round(box(heading).top - box(section).top)]).toEqual([24, 160])
    const all = canvas.getByRole('link', { name: 'All Events' })
    await expect(all.getAttribute('href')).toBe('/events')
    // Its label ends 8px inside the grid's edge, on the heading's line; its press reaches 8px round the label.
    const label = within(all).getByText('All Events')
    await expect([Math.round(box(label).right), Math.round(box(all).right)]).toEqual([1408, 1416])
    await expect(Math.abs(box(label).top - box(heading).top)).toBeLessThan(1)
    const cards = cardsOf(canvasElement)
    await expect(cards.map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 464], [488, 464], [960, 464]])
    await expect(Math.round(box(cards[0]!).top - box(heading).bottom)).toBe(32)
    await expect(Math.round(box(section).bottom - Math.max(...cards.map((card) => box(card).bottom)))).toBe(160)
    await expect(cards.map((card) => card.querySelector('a')?.getAttribute('href'))).toEqual(['/events/aufguss-3-nov', '/events/winter-solstice', '/events/midsummer-plunge'])
  },
}

/**
 * Device=mobile, Type=events (1402:50615; on Event (mobile) 1684:42029): 120px above and below, the cards one under
 * the other, the whole width of the grid, 80px apart.
 */
export const Mobile: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const section = row(canvasElement)
    const heading = canvas.getByRole('heading', { level: 2, name: 'Other Events' })
    await expect([Math.round(box(heading).left), Math.round(box(heading).top - box(section).top)]).toEqual([24, 120])
    await expect(canvas.getByRole('link', { name: 'All Events' })).toBeVisible()
    const cards = cardsOf(canvasElement)
    await expect(cards.map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 358], [16, 358], [16, 358]])
    await expect(Math.round(box(cards[0]!).top - box(heading).bottom)).toBe(32)
    await expect([Math.round(box(cards[1]!).top - box(cards[0]!).bottom), Math.round(box(cards[2]!).top - box(cards[1]!).bottom)]).toEqual([80, 80])
    await expect(Math.round(box(section).bottom - box(cards[2]!).bottom)).toBe(120)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Fewer than three: each card keeps its own third of the row. */
export const OneOther: Story = {
  name: 'One other event',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: { type: 'events', cards: SAMPLE_OTHER_EVENTS.slice(0, 1), allHref: SAMPLE_LIST_ADDRESS },
  play: async ({ canvasElement }) => {
    await expect(cardsOf(canvasElement).map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 464]])
  },
}

/** Until a page holds the events list there is nowhere for "All Events" to go, and it is not drawn. */
export const NoListYet: Story = {
  name: 'No events list to go to',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: { allHref: null },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { level: 2, name: 'Other Events' })).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'All Events' })).toBeNull()
  },
}

/** With no other upcoming event the row is not drawn. */
export const NoOthers: Story = {
  name: 'No other events',
  args: { cards: [] },
  play: async ({ canvasElement }) => {
    await expect(row(canvasElement)).toBeNull()
  },
}

/**
 * Type=products, Similar Merch (mobile 1402:49921): cards of 3 of the grid's 6 columns (175), 8px apart, running off
 * the window's right edge. WQ93 amended (Wayne, 27 Nov): the row settles as the GalleryCarousel does, by the browser's
 * own scroll snapping: on the nearest card, lined up at the grid's left margin (16). At its end it is not forced on:
 * the last card stands the margin in from the window's right edge.
 */
export const SimilarMerchSettles: Story = {
  name: 'Type=products: the row settles on the nearest card',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: { type: 'products', cards: SAMPLE_SIMILAR },
  play: async ({ canvasElement }) => {
    const list = canvasElement.querySelector('[data-shop="similar"] ul') as HTMLElement
    const cards = [...list.children]
    await expect(cards.map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 175], [199, 175], [382, 175], [565, 175]])
    await expect(getComputedStyle(list).scrollSnapType).toBe('x mandatory')
    // Lenis leaves a sideways gesture over the row to the browser, as it does over the gallery and the rows of cards.
    await expect(list.hasAttribute('data-lenis-prevent-horizontal')).toBe(true)
    await expect(cards.map((card) => [getComputedStyle(card).scrollSnapAlign, getComputedStyle(card).scrollMarginLeft])).toEqual(cards.map(() => ['start', '16px']))
    // The cards' places: 0, 183 (a card's 175 and the 8 after it), and the row's end, 366.
    await expect(list.scrollWidth - list.clientWidth).toBe(366)
    list.scrollTo({ left: 120, behavior: 'instant' })
    await waitFor(() => expect([Math.round(list.scrollLeft), Math.round(box(cards[1]!).left)]).toEqual([183, 16]))
    list.scrollTo({ left: 60, behavior: 'instant' })
    await waitFor(() => expect([Math.round(list.scrollLeft), Math.round(box(cards[0]!).left)]).toEqual([0, 16]))
    list.scrollTo({ left: 330, behavior: 'instant' })
    await waitFor(() => expect([Math.round(list.scrollLeft), Math.round(390 - box(cards[3]!).right)]).toEqual([366, 16]))
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * W116: the row as a page module, on the home page (Figma's instance 1402:50092 of Device=desktop, Type=products,
 * 1402:49922): 160px above and below; an editor's heading ("Our Merch") in Label 12 with their button ("Shop all") at
 * the right; 32px beneath them the newest products as ProductCards, 7 of the grid's 24 columns each (405), 8px apart,
 * running off the window's right edge. The row is a carousel a keyboard can reach, named by the heading.
 */
export const MerchDesktop: Story = {
  name: 'Page module: Our Merch (desktop)',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: merch(),
  play: async ({ canvas, canvasElement }) => {
    const { section, strip, cards } = merchParts(canvasElement)
    const heading = canvas.getByRole('heading', { level: 2, name: 'Our Merch' })
    await expect([Math.round(box(heading).left), Math.round(box(heading).top - box(section).top), section.getAttribute('aria-labelledby')]).toEqual([24, 160, heading.id])
    const all = canvas.getByRole('link', { name: 'Shop all' })
    await expect(all.getAttribute('href')).toBe('/shop')
    const label = within(all).getByText('Shop all')
    await expect([Math.round(box(label).right), Math.abs(box(label).top - box(heading).top) < 1]).toEqual([1408, true])
    await expect(cards).toHaveLength(8)
    await expect(cards.slice(0, 4).map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 405], [429, 405], [842, 405], [1255, 405]])
    await expect(Math.round(box(cards[0]!).top - box(heading).bottom)).toBe(32)
    await expect(Math.round(box(section).bottom - Math.max(...cards.map((card) => box(card).bottom)))).toBe(160)
    await expect(cards.map((card) => card.querySelector('a')?.getAttribute('href'))).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((index) => `/shop/item-${index}`))
    await expect([strip.getAttribute('role'), strip.getAttribute('aria-label'), strip.tabIndex, getComputedStyle(strip).cursor]).toEqual(['group', 'Our Merch', 0, 'grab'])
    // Untinted, it stands on the page's own colour; nothing is wider than the window.
    await expect([section.dataset.theme, section.id]).toEqual([undefined, ''])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * The page module on a phone (Device=mobile, Type=products, 1402:49921): 120px above and below, cards of 3 of the grid's
 * 6 columns (175). A finger swipes it and the browser lines the nearest card up at the grid's margin.
 */
export const MerchMobile: Story = {
  name: 'Page module: Our Merch (mobile)',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: merch(),
  play: async ({ canvas, canvasElement }) => {
    const { section, strip, cards } = merchParts(canvasElement)
    const heading = canvas.getByRole('heading', { level: 2, name: 'Our Merch' })
    await expect([Math.round(box(heading).left), Math.round(box(heading).top - box(section).top)]).toEqual([24, 120])
    await expect(canvas.getByRole('link', { name: 'Shop all' })).toBeVisible()
    await expect(cards.slice(0, 3).map((card) => [Math.round(box(card).left), Math.round(box(card).width)])).toEqual([[16, 175], [199, 175], [382, 175]])
    await expect(Math.round(box(section).bottom - Math.max(...cards.map((card) => box(card).bottom)))).toBe(120)
    await expect([getComputedStyle(strip).scrollSnapType, strip.hasAttribute('data-lenis-prevent-horizontal'), getComputedStyle(cards[0]!).scrollSnapAlign]).toEqual(['x mandatory', true, 'start'])
    strip.scrollTo({ left: 120, behavior: 'instant' })
    await waitFor(() => expect([Math.round(strip.scrollLeft), Math.round(box(cards[1]!).left)]).toEqual([183, 16]))
    strip.scrollTo({ left: 5000, behavior: 'instant' })
    await waitFor(() => expect(Math.round(390 - box(cards[7]!).right)).toBe(16))
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** The keyboard: the row takes focus after the button, and the arrow keys move it a card at a time; Home and End are its two ends. */
export const MerchKeyboard: Story = {
  name: 'Page module: moved by the keyboard',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: merch({ reducedMotion: true }),
  play: async ({ canvas, canvasElement }) => {
    const { strip, cards } = merchParts(canvasElement)
    // Eight cards of 405, the seven 8s between them and the two margins, less the window's 1440.
    const end = strip.scrollWidth - strip.clientWidth
    await expect(end).toBe(1888)
    canvas.getByRole('link', { name: 'Shop all' }).focus()
    await userEvent.tab()
    await expect(document.activeElement).toBe(strip)
    const press = async (key: string) => {
      await userEvent.keyboard(key)
      return Math.round(strip.scrollLeft)
    }
    await expect(await press('{ArrowRight}')).toBe(413)
    await expect(lefts(cards)[1]).toBe(16)
    await expect(await press('{ArrowRight}')).toBe(826)
    await expect(await press('{ArrowLeft}')).toBe(413)
    await expect(await press('{End}')).toBe(end)
    await expect(Math.round(1440 - box(cards[7]!).right)).toBe(16)
    await expect(await press('{Home}')).toBe(0)
    // The cards inside it come next, each its own stop.
    await userEvent.tab()
    await expect(cards[0]!.contains(document.activeElement)).toBe(true)
  },
}

/** A mouse drags it, and let go of while moving it is on the next card the way it was going; a drag is never a press on a card. */
export const MerchDragged: Story = {
  name: 'Page module: dragged by a mouse',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: merch({ reducedMotion: true }),
  play: async ({ canvasElement }) => {
    const { strip, cards } = merchParts(canvasElement)
    let pressed = 0
    const count = (event: Event) => {
      pressed += 1
      event.preventDefault()
    }
    strip.addEventListener('click', count)
    try {
      await fireEvent.pointerDown(strip, pointer(800))
      await fireEvent.pointerMove(strip, pointer(600))
      await expect([strip.scrollLeft, strip.hasAttribute('data-script-moves'), getComputedStyle(strip).scrollSnapType]).toEqual([200, true, 'none'])
      await waitFor(() => expect(getComputedStyle(strip).cursor).toBe('grabbing'))
      await fireEvent.pointerMove(strip, pointer(500))
      await fireEvent.pointerUp(strip, pointer(500))
      await fireEvent.click(cards[1]!.querySelector('a')!)
      await waitFor(() => expect([Math.round(strip.scrollLeft), lefts(cards)[1], strip.hasAttribute('data-script-moves')]).toEqual([413, 16, false]))
      await expect([pressed, getComputedStyle(strip).scrollSnapType]).toEqual([0, 'x mandatory'])
      // A press with no drag is a press.
      await fireEvent.pointerDown(strip, pointer(300))
      await fireEvent.pointerUp(strip, pointer(300))
      await fireEvent.click(cards[1]!.querySelector('a')!)
      await expect(pressed).toBe(1)
    } finally {
      strip.removeEventListener('click', count)
    }
  },
}

/** In Dark with a Section ID, an editor's own heading and no button; with few enough cards to fit there is nothing to drag or to reach. */
export const MerchFewDark: Story = {
  name: 'Page module: three products, Dark, no button',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: merch({ cards: MERCH.slice(0, 3), heading: 'From the shop', link: null, theme: 'dark', sectionId: 'merch' }),
  play: async ({ canvas, canvasElement }) => {
    const { section, strip, cards } = merchParts(canvasElement)
    await expect([section.id, section.dataset.theme, getComputedStyle(section).backgroundColor]).toEqual(['merch', 'dark', painted(strip, 'bg-surface-primary')])
    await expect(canvas.getByRole('heading', { level: 2, name: 'From the shop' })).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'Shop all' })).toBeNull()
    await expect(lefts(cards)).toEqual([16, 429, 842])
    await whenStill(strip)
    await waitFor(() => expect([strip.hasAttribute('tabindex'), getComputedStyle(strip).cursor]).toEqual([false, 'auto']))
  },
}

/** With no product on sale the module is not drawn. */
export const MerchNoProducts: Story = {
  name: 'Page module: no products',
  args: merch({ cards: [] }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-module="up-sell-row"]')).toBeNull()
    await expect(canvasElement.querySelector('h2')).toBeNull()
  },
}
