import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fireEvent, userEvent, waitFor } from 'storybook/test'

import { painted, whenStill } from '@/components/ui/story-kit'

import { FeatureGallery } from './FeatureGallery'
import { featuredCard, FEATURED_CARDS, OUR_FACILITIES } from './sample-feature-gallery'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "FeatureGallery" (05 Modules > Content, 1978:51583; WQ302): its two variants in Light and in Dark (Figma draws it
// Dark), then its states and how it is moved: by the keyboard, by a mouse, by a finger, round and round, both ways.

const meta = {
  title: 'Modules/Content/FeatureGallery',
  component: FeatureGallery,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  // Reduced motion on: the row goes where it is sent at once, so a story can say exactly where that is.
  args: { ...OUR_FACILITIES, reducedMotion: true },
} satisfies Meta<typeof FeatureGallery>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="feature-gallery"]') as HTMLElement
  return {
    section,
    strip: section.querySelector('[role="group"]') as HTMLElement,
    cards: [...section.querySelectorAll<HTMLElement>('[data-feature-gallery="card"]')],
    shades: [...section.querySelectorAll<HTMLElement>('[data-featured-shade]')],
  }
}

const middleOf = (element: Element) => box(element).left + box(element).width / 2

/** Each card's left edge, width and height. */
const placesOf = (cards: HTMLElement[]) => cards.map((card) => [near(box(card).left), near(box(card).width), near(box(card).height)])

/** The name of the card in the middle of the window (to the pixel), or nothing between two. */
const inTheMiddle = (canvasElement: HTMLElement) => parts(canvasElement).cards.find((card) => Math.abs(middleOf(card) - window.innerWidth / 2) < 1)?.querySelector('h2, h3')?.textContent ?? null

const opacities = (shades: HTMLElement[]) => shades.map((shade) => getComputedStyle(shade).opacity)

/** The browser has drawn: the row answers a scroll before the next picture of the page. */
const drawn = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds))
const pointer = (x: number, type = 'mouse') => ({ pointerId: 1, pointerType: type, button: 0, isPrimary: true, clientX: x, clientY: 300 })

/**
 * Device=desktop (1978:51581): the heading in Label 12 160px down, then 40px, a card in the middle (759 by 506, 340.5
 * from the window's edge) with its neighbours 67px from it (a column and its two gutters) and cut off by the window, then 40px and the button. The
 * section is 948 tall, as Figma's.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { section, strip, cards, shades } = parts(canvasElement)
    const heading = canvas.getByRole('heading', { level: 2, name: 'Our Facilities' })
    const button = canvas.getByRole('link', { name: 'Find out more about Our Facilities' })
    await fontsIn(heading, button, shades[0]!)
    await expect(placesOf(cards)).toEqual([
      [340.5, 759, 506],
      [1166.5, 759, 506],
      [-485.5, 759, 506],
    ])
    const top = box(section).top
    await expect([near(box(heading).top - top), near(box(strip).top - box(heading).bottom), near(box(strip).height), near(box(button).top - box(strip).bottom), near(box(section).bottom - box(button).bottom)]).toEqual([160, 40, 506, 40, 160])
    // Figma's 948, 163 and 33: it rounds a line of capitals up to a whole pixel.
    for (const [drawnAs, figma] of [[box(section).height, 948], [box(button).width, 163], [box(button).height, 33]] as const) await expect(Math.abs(drawnAs - figma)).toBeLessThan(1)
    for (const one of [heading, button]) await expect(Math.abs(middleOf(one) - 720)).toBeLessThan(1)
    await expect([getComputedStyle(heading).fontSize, getComputedStyle(heading).textTransform, getComputedStyle(shades[0]!.querySelector('h3')!).fontSize]).toEqual(['12px', 'uppercase', '24px'])
    await expect(getComputedStyle(cards[0]!.querySelector('[data-module-media]')!).borderRadius).toBe('4px')
    // At rest no shade and no name is seen, though a screen reader has each name, once.
    await expect(opacities(shades)).toEqual(['0', '0', '0'])
    await expect(canvas.getAllByRole('heading', { level: 3 }).map((name) => name.textContent)).toEqual(['Finnish Sauna', 'The Cold Plunges', 'The Cafe'])
    await expect([canvas.getByRole('group', { name: 'Our Facilities' }) === strip, getComputedStyle(strip).cursor, getComputedStyle(strip).scrollbarWidth]).toEqual([true, 'grab', 'none'])
    await expect(document.documentElement.scrollWidth).toBe(1440)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/**
 * Device=mobile (1978:51582): an upright card in the middle (236 by 354: 2 by 3), 8px from its neighbours. On a touch
 * screen every card's name and shade are there. The section is 796 tall, as Figma's.
 */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  args: { touch: true },
  play: async ({ canvas, canvasElement }) => {
    const { section, cards, shades } = parts(canvasElement)
    const name = shades[0]!.querySelector('h3') as HTMLElement
    await fontsIn(canvas.getByRole('heading', { level: 2 }), canvas.getByRole('link', { name: 'Find out more about Our Facilities' }), name)
    await expect(placesOf(cards)).toEqual([
      [77, 236, 354],
      [321, 236, 354],
      [-167, 236, 354],
    ])
    await expect(Math.abs(box(section).height - 796)).toBeLessThan(1)
    await expect(opacities(shades)).toEqual(['1', '1', '1'])
    // The shade covers the card, in the Dark mode, and the name is at its middle, 24px in from its edges.
    await expect([near(box(shades[0]!).width), near(box(shades[0]!).height), getComputedStyle(shades[0]!).backgroundColor]).toEqual([236, 354, painted(shades[0]!, 'bg-object-dark-shade')])
    await expect([near(box(name).width), getComputedStyle(name).color, getComputedStyle(name).fontSize]).toEqual([188, painted(name, 'text-text-primary', 'color'), '22px'])
    await expect(Math.abs(box(name).top + box(name).height / 2 - (box(cards[0]!).top + 177))).toBeLessThan(1)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/** Pointed at, a card's shade and name are there (here every card's: the State switch points at all of them). */
export const Hover: Story = {
  name: 'Pointed at: the shade and the name',
  globals: { ...DESKTOP, theme: 'dark', pseudo: 'hover' },
  play: async ({ canvasElement }) => {
    const { shades } = parts(canvasElement)
    await waitFor(() => expect(opacities(shades)).toEqual(['1', '1', '1']))
    await expect([getComputedStyle(shades[0]!).transitionProperty, getComputedStyle(shades[0]!).backgroundColor]).toEqual(['opacity', painted(shades[0]!, 'bg-object-dark-shade')])
  },
}

/**
 * The keyboard: the row takes focus, with the ring just inside its edge, and the arrow keys move it one card, past the
 * last to the first and back. Home and End are the page's: the row has no ends. The next Tab reaches the first card's
 * link: it comes to the middle, with its name and the ring inside its edge.
 */
export const Keyboard: Story = {
  name: 'Moved and reached by the keyboard',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { strip, cards, shades } = parts(canvasElement)
    await userEvent.tab()
    await expect(document.activeElement).toBe(strip)
    // The ring is drawn over the cards: they lie under the strip's own layer, and no other layer of the page.
    await expect([getComputedStyle(strip).isolation, getComputedStyle(cards[0]!).zIndex]).toEqual(['isolate', '-1'])
    await expect([getComputedStyle(strip).outlineStyle, getComputedStyle(strip).outlineWidth, getComputedStyle(strip).outlineOffset]).toEqual(['solid', '2px', '-2px'])
    const press = async (key: string) => {
      await userEvent.keyboard(key)
      await waitFor(() => expect(inTheMiddle(canvasElement)).not.toBeNull())
      return inTheMiddle(canvasElement)
    }
    const right = []
    for (let count = 0; count < 4; count += 1) right.push(await press('{ArrowRight}'))
    await expect(right).toEqual(['The Cold Plunges', 'The Cafe', 'Finnish Sauna', 'The Cold Plunges'])
    const left = []
    for (let count = 0; count < 5; count += 1) left.push(await press('{ArrowLeft}'))
    await expect(left).toEqual(['Finnish Sauna', 'The Cafe', 'The Cold Plunges', 'Finnish Sauna', 'The Cafe'])
    for (const key of ['{Home}', '{End}', '{ArrowDown}']) await expect([key, await press(key)]).toEqual([key, 'The Cafe'])

    await userEvent.tab()
    const link = canvas.getByRole('link', { name: 'Finnish Sauna' })
    await expect(document.activeElement).toBe(link)
    await waitFor(() => expect(inTheMiddle(canvasElement)).toBe('Finnish Sauna'))
    for (const shade of shades) await whenStill(shade)
    await waitFor(() => expect(opacities(shades)).toEqual(['1', '0', '0']))
    await expect([getComputedStyle(shades[0]!).outlineStyle, getComputedStyle(shades[0]!).outlineWidth, getComputedStyle(shades[0]!).outlineOffset, getComputedStyle(link).outlineStyle]).toEqual(['solid', '2px', '-4px', 'none'])
    // The next card with a link; then the button, as The Cafe goes nowhere.
    await userEvent.tab()
    await waitFor(() => expect([document.activeElement?.textContent, inTheMiddle(canvasElement)]).toEqual(['The Cold Plunges', 'The Cold Plunges']))
    await userEvent.tab()
    await expect(document.activeElement).toBe(canvas.getByRole('link', { name: 'Find out more about Our Facilities' }))
    // It does not lean on the browser scrolling to what has focus, which not every one does by the middle.
    link.focus({ preventScroll: true })
    await waitFor(() => expect(inTheMiddle(canvasElement)).toBe('Finnish Sauna'))
  },
}

/** The whole card is the one link, named by its name; one that goes nowhere is a plain picture. */
export const ACardIsALink: Story = {
  name: 'A card with a link is one link; one without is a picture',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { cards } = parts(canvasElement)
    await expect(cards.map((card) => [...card.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')]))).toEqual([[['Finnish Sauna', '/the-experience']], [['The Cold Plunges', '/the-experience']], []])
    const card = box(cards[0]!)
    const link = canvas.getByRole('link', { name: 'Finnish Sauna' })
    for (const [x, y] of [[card.left + 2, card.top + 2], [card.right - 2, card.top + 2], [720, card.top + 100], [card.left + 2, card.bottom - 2]] as const) await expect(document.elementFromPoint(x, y)).toBe(link)
    await expect(getComputedStyle(link).cursor).toBe('pointer')
    // Each picture is told to a screen reader once: nothing of the endless row is there twice.
    await expect(canvas.getAllByRole('img').map((image) => image.getAttribute('alt'))).toEqual(['A picture of Finnish Sauna', 'A picture of The Cold Plunges', 'A picture of The Cafe'])
  },
}

/** Drags the row with a mouse by `moved` pixels, holds it still, and lets go: no speed. */
const dragAndHold = async (on: HTMLElement, moved: number) => {
  await fireEvent.pointerDown(on, pointer(700))
  await fireEvent.pointerMove(on, pointer(700 + moved / 2))
  await fireEvent.pointerMove(on, pointer(700 + moved))
  await wait(150)
  await fireEvent.pointerUp(on, pointer(700 + moved))
}

/** What becomes of a click on a card's link: whether it is let through to it. (The story itself goes nowhere.) */
const clickOn = async (link: HTMLElement) => {
  let through = false
  const heard = (event: Event) => {
    through = !event.defaultPrevented
    event.preventDefault()
  }
  link.addEventListener('click', heard)
  await fireEvent.click(link)
  link.removeEventListener('click', heard)
  return through
}

/**
 * A mouse drags it, the row under the pointer. Held still and let go of, the nearest card comes to the middle: on when
 * it is past half way, back when it is not, and round both ways. The click after a drag goes nowhere; a click does.
 */
export const DraggedByAMouse: Story = {
  name: 'Dragged by a mouse, round both ways',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { strip, cards } = parts(canvasElement)
    const sauna = canvas.getByRole('link', { name: 'Finnish Sauna' })
    await expect(await clickOn(sauna)).toBe(true)
    // Three pixels: still a click.
    await fireEvent.pointerDown(sauna, pointer(700))
    await fireEvent.pointerMove(sauna, pointer(697))
    await fireEvent.pointerUp(sauna, pointer(697))
    await expect([await clickOn(sauna), inTheMiddle(canvasElement)]).toEqual([true, 'Finnish Sauna'])
    // It follows the pointer exactly, with the hand that holds it and the browser's own snapping off.
    const before = box(cards[0]!).left
    await fireEvent.pointerDown(sauna, pointer(700))
    await fireEvent.pointerMove(sauna, pointer(500))
    await expect([near(box(cards[0]!).left - before), getComputedStyle(strip).scrollSnapType]).toEqual([-200, 'none'])
    await waitFor(() => expect(getComputedStyle(strip).cursor).toBe('grabbing'))
    await wait(150)
    await fireEvent.pointerUp(sauna, pointer(500))
    await expect([await clickOn(sauna), inTheMiddle(canvasElement)]).toEqual([false, 'Finnish Sauna'])
    // A place is 826px from the next: half way is 413.
    for (const [moved, name] of [
      [-400, 'Finnish Sauna'],
      [-420, 'The Cold Plunges'],
      [-420, 'The Cafe'],
      [-420, 'Finnish Sauna'],
      [420, 'The Cafe'],
      [1300, 'Finnish Sauna'],
      [-1300, 'The Cafe'],
    ] as const) {
      await dragAndHold(strip, moved)
      await drawn()
      await expect([moved, inTheMiddle(canvasElement), strip.hasAttribute('data-script-moves')]).toEqual([moved, name, false])
      // There is always a card on both sides: no window is ever left half empty.
      await expect([cards.some((card) => box(card).left < 0), cards.some((card) => box(card).right > 1440)]).toEqual([true, true])
    }
  },
}

/**
 * A press that leaves the row before it has become a drag, and is let go of outside it: the mouse comes back with no
 * button pressed, and the row does not follow it.
 */
export const APressThatLeaves: Story = {
  name: 'A press that leaves the row is over',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { strip } = parts(canvasElement)
    const before = strip.scrollLeft
    await fireEvent.pointerDown(strip, pointer(700))
    await fireEvent.pointerOut(strip, { ...pointer(700), relatedTarget: document.body })
    await fireEvent.pointerOver(strip, { ...pointer(700), relatedTarget: document.body })
    await fireEvent.pointerMove(strip, pointer(500))
    await expect([strip.scrollLeft, strip.hasAttribute('data-script-moves')]).toEqual([before, false])
  },
}

/** With motion: thrown, it carries on to the next card that way over the site's curve, never back, and stops in the middle. */
export const GlidesOnRelease: Story = {
  name: 'Glides on after the release, to the next card',
  globals: DESKTOP,
  args: { reducedMotion: false },
  play: async ({ canvasElement }) => {
    const { strip, cards } = parts(canvasElement)
    const thrown = async (through: number[], card: HTMLElement) => {
      await fireEvent.pointerDown(strip, pointer(700))
      for (const x of through) {
        await wait(20)
        await fireEvent.pointerMove(strip, pointer(x))
      }
      await fireEvent.pointerUp(strip, pointer(through.at(-1)!))
      const seen = [box(card).left]
      const watch = setInterval(() => seen.push(box(card).left), 16)
      await waitFor(() => expect(inTheMiddle(canvasElement)).not.toBeNull(), { timeout: 3000 })
      await waitFor(() => expect(strip.hasAttribute('data-script-moves')).toBe(false))
      clearInterval(watch)
      return seen
    }
    // Let go of 100 along, far nearer the card it came from: it still goes on to the next, only ever leftwards.
    const on = await thrown([690, 660, 600], cards[1]!)
    await expect([inTheMiddle(canvasElement), on.every((left, index) => index === 0 || left <= on[index - 1]!), on.length > 5]).toEqual(['The Cold Plunges', true, true])
    const back = await thrown([710, 740, 800], cards[0]!)
    await expect([inTheMiddle(canvasElement), back.every((left, index) => index === 0 || left >= back[index - 1]!)]).toEqual(['Finnish Sauna', true])
    // And the arrow keys ease, over the same curve.
    strip.focus()
    await userEvent.keyboard('{ArrowLeft}')
    await waitFor(() => expect(inTheMiddle(canvasElement)).toBeNull())
    await waitFor(() => expect(inTheMiddle(canvasElement)).toBe('The Cafe'), { timeout: 3000 })
  },
}

/**
 * It never ends. Once at rest the row goes back, unseen, to the same card near the start of its run: nothing on the
 * screen changes by a pixel, and the next hundred cards are ahead of it again.
 */
export const GoesRoundForEver: Story = {
  name: 'Goes round for ever',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { strip, cards } = parts(canvasElement)
    const home = strip.scrollLeft
    for (const way of [1, -1]) {
      for (let round = 0; round < 3; round += 1) {
        // A finger has it, so it is not at rest until it has been looked at.
        await fireEvent.touchStart(strip)
        strip.scrollTo({ left: strip.scrollLeft + way * 826 * 20, behavior: 'instant' })
        await drawn()
        const away = placesOf(cards)
        await expect(Math.abs(strip.scrollLeft - home)).toBeGreaterThan(10_000)
        await fireEvent.touchEnd(window)
        await waitFor(() => expect(Math.abs(strip.scrollLeft - home)).toBeLessThan(826 * 3))
        await expect(placesOf(cards)).toEqual(away)
        await expect(inTheMiddle(canvasElement)).not.toBeNull()
      }
    }
    // As far each way again: 60 places on and 60 back is 0 past the first card.
    await expect(inTheMiddle(canvasElement)).toBe('Finnish Sauna')
  },
}

/**
 * A finger: the browser's own sideways scrolling, which the script leaves alone, and its own snapping, each card by its
 * middle. While the finger is down the row is left where it is; once it lifts and the row is still, it goes home.
 */
export const SwipedByAFinger: Story = {
  name: 'Swiped by a finger',
  globals: MOBILE,
  args: { touch: true },
  play: async ({ canvasElement }) => {
    const { strip } = parts(canvasElement)
    await expect([getComputedStyle(strip).overflowX, getComputedStyle(strip).overscrollBehaviorX, getComputedStyle(strip).scrollSnapType, getComputedStyle(strip).touchAction, strip.hasAttribute('data-lenis-prevent-horizontal')]).toEqual(['auto', 'contain', 'x mandatory', 'auto', true])
    const home = strip.scrollLeft
    await fireEvent.pointerDown(strip, pointer(300, 'touch'))
    await fireEvent.touchStart(strip)
    await fireEvent.pointerMove(strip, pointer(100, 'touch'))
    await expect([strip.scrollLeft, strip.hasAttribute('data-dragging')]).toEqual([home, false])
    // What the browser's own swipe does. Between two cards it settles on the nearer one.
    strip.scrollTo({ left: home + 244 * 4 + 100, behavior: 'instant' })
    await waitFor(() => expect([near(strip.scrollLeft - home), inTheMiddle(canvasElement)]).toEqual([244 * 4, 'The Cold Plunges']))
    await wait(400)
    await expect(near(strip.scrollLeft - home)).toBe(244 * 4)
    await fireEvent.touchEnd(window)
    await waitFor(() => expect(near(strip.scrollLeft - home)).toBe(244))
    await expect(inTheMiddle(canvasElement)).toBe('The Cold Plunges')
    // Back past the first: the last card.
    strip.scrollTo({ left: home - 244, behavior: 'instant' })
    await waitFor(() => expect(inTheMiddle(canvasElement)).toBe('The Cafe'))
  },
}

/** Two cards: none is left for the other side, so they do not go round. The row starts at the first and ends at the second. */
export const TwoCards: Story = {
  name: 'Two cards: they do not go round',
  globals: DESKTOP,
  args: { cards: FEATURED_CARDS.slice(0, 2) },
  play: async ({ canvasElement }) => {
    const { strip, cards } = parts(canvasElement)
    await expect(cards.map((card) => near(box(card).left))).toEqual([340.5, 1166.5])
    strip.focus()
    for (const [key, name] of [['{ArrowLeft}', 'Finnish Sauna'], ['{ArrowRight}', 'The Cold Plunges'], ['{ArrowRight}', 'The Cold Plunges'], ['{Home}', 'Finnish Sauna'], ['{End}', 'The Cold Plunges']] as const) {
      await userEvent.keyboard(key)
      await drawn()
      await expect([key, inTheMiddle(canvasElement)]).toEqual([key, name])
    }
  },
}

/** One card: alone in the middle, with nothing to drag or to reach. No heading and no button: the card's name is the h2. */
export const OneCard: Story = {
  name: 'One card, no heading, no button, no name on another',
  globals: DESKTOP,
  args: { cards: FEATURED_CARDS.slice(0, 1), heading: null, button: null, theme: 'mud', sectionId: 'facilities' },
  play: async ({ canvas, canvasElement }) => {
    const { section, strip, cards } = parts(canvasElement)
    await waitFor(() => expect(strip.hasAttribute('tabindex')).toBe(false))
    await expect([near(box(cards[0]!).left), getComputedStyle(strip).cursor, near(box(section).height)]).toEqual([340.5, 'auto', 826])
    await expect([section.id, section.dataset.theme, canvas.getByRole('heading', { level: 2 }).textContent]).toEqual(['facilities', 'mud', 'Finnish Sauna'])
  },
}

/** A video is drawn as everywhere, and its own buttons stay above the card's link. A card with no name is its picture alone. */
export const AVideoAndNoName: Story = {
  name: 'A video with a link, and a card with no name',
  globals: DESKTOP,
  args: {
    cards: [
      { ...featuredCard('film', 'Finnish Sauna', '/the-experience'), video: { url: 'https://example.invalid/w100.mp4', phoneUrl: null, description: 'Steam', captionsUrl: null, hasSound: false } },
      featuredCard('plain', null),
      featuredCard('cafe', 'The Cafe'),
    ],
  },
  play: async ({ canvas, canvasElement }) => {
    const play = canvas.getByRole('button', { name: 'Play video' })
    await expect(play.contains(document.elementFromPoint(middleOf(play), box(play).top + box(play).height / 2))).toBe(true)
    await expect(parts(canvasElement).shades).toHaveLength(2)
  },
}
