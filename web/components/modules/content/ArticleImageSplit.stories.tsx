import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { painted, seenWords } from '@/components/ui/story-kit'

import { ArticleImageSplit } from './ArticleImageSplit'
import { MUCK_IN, sampleMedia, SEASONS_CHANGE } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "ArticleImageSplit" (05 Modules > Content, 1666:6878): a story for each of Figma's four variants, under Figma's
// name for it, in Light and in Dark, with the messages of the Blog post mockup (1978:51476).

const meta = {
  title: 'Modules/Content/ArticleImageSplit',
  component: ArticleImageSplit,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: {
    sides: [
      { media: sampleMedia(400, 500, 'The left picture'), message: MUCK_IN },
      { media: sampleMedia(400, 500, 'The right picture'), message: SEASONS_CHANGE },
    ],
    padding: false,
    theme: null,
    sectionId: null,
    reducedMotion: true,
  },
} satisfies Meta<typeof ArticleImageSplit>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="article-image-split"]') as HTMLElement
  return {
    section,
    sides: [...section.querySelectorAll<HTMLElement>('[data-split]')],
    messages: [...section.querySelectorAll<HTMLElement>('[data-media-message]')],
  }
}

const wordsOf = (side: HTMLElement) => side.querySelector('[data-media-message] > div') as HTMLElement

/** How far a half's words are from where they belong (W118): the window's middle, but never nearer than 24px to their picture's top or bottom. */
const offItsPlace = (side: HTMLElement): number => {
  const [picture, words] = [box(side), box(wordsOf(side))]
  const place = Math.min(Math.max((window.innerHeight - words.height) / 2, picture.top + 24), picture.bottom - 24 - words.height)
  return Math.abs(words.top - place)
}

/** One variant: where each picture is (left, top from the section's, width) and its corners; 4 by 5 each. */
const variant = (globals: typeof DESKTOP, padding: boolean, places: Array<[number, number, number]>): Story => ({
  globals,
  args: { padding },
  play: async ({ canvas, canvasElement }) => {
    const { section, sides, messages } = parts(canvasElement)
    await fontsIn(...messages)
    await expect(sides.map((side) => [near(box(side).left), near(box(side).top - box(section).top), near(box(side).width)])).toEqual(places)
    for (const side of sides) await expect([near(box(side).height), getComputedStyle(side).borderRadius]).toEqual([near(box(side).width * 1.25), padding ? '4px' : '0px'])
    await expect([section.dataset.padding, messages.length]).toEqual([padding ? 'yes' : 'no', 2])
    // The message: over the whole picture in the Dark mode, its parts 24px apart, at the middle of the window (W118).
    const [message] = messages
    const heading = canvas.getByRole('heading', { level: 2, name: 'Muck In' })
    const words = message!.querySelector('p') as HTMLElement
    const button = canvas.getByRole('link', { name: 'Read more about Muck In' })
    await expect([near(box(message!).width), near(box(message!).height), getComputedStyle(message!).backgroundColor]).toEqual([near(box(sides[0]!).width), near(box(sides[0]!).height), painted(message!, 'bg-object-dark-shade')])
    await expect([near(box(words).top - box(heading).bottom), near(box(button).top - box(words).bottom)]).toEqual([24, 24])
    await expect([getComputedStyle(heading).color, getComputedStyle(words).fontSize, button.getAttribute('href')]).toEqual([painted(words, 'text-text-primary', 'color'), '14px', '/blog/muck-in'])
    const middle = (element: Element) => box(element).left + box(element).width / 2
    await expect(Math.abs(middle(button) - middle(sides[0]!))).toBeLessThan(1)
    await waitFor(() => expect(Math.max(...sides.map(offItsPlace))).toBeLessThan(1))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Padding=no (1666:6877): they meet, edge to edge of the window (720 each, 900 tall). */
export const Desktop: Story = { ...variant(DESKTOP, false, [[0, 0, 720], [720, 0, 720]]), name: 'Device=desktop, Padding=no' }
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop, Padding=no (Dark)' }

/** Device=desktop, Padding=yes: 16px at each side and 8px between (700 each). */
export const DesktopPadding: Story = { ...variant(DESKTOP, true, [[16, 0, 700], [724, 0, 700]]), name: 'Device=desktop, Padding=yes' }
export const DesktopPaddingDark: Story = { ...inDark(DesktopPadding), name: 'Device=desktop, Padding=yes (Dark)' }

/** Device=mobile, Padding=no: one above the other, the window's whole width. */
export const Mobile: Story = { ...variant(MOBILE, false, [[0, 0, 390], [0, 487.5, 390]]), name: 'Device=mobile, Padding=no' }
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, Padding=no (Dark)' }

/** Device=mobile, Padding=yes: the grid's width, 8px between. */
export const MobilePadding: Story = { ...variant(MOBILE, true, [[16, 0, 358], [16, 455.5, 358]]), name: 'Device=mobile, Padding=yes' }
export const MobilePaddingDark: Story = { ...inDark(MobilePadding), name: 'Device=mobile, Padding=yes (Dark)' }

/** Every corner of a half, 2px in, and its middle: what a press there lands on. */
const pressed = (side: HTMLElement) => {
  const { left, right, top, bottom, width, height } = box(side)
  return ([[left + 2, top + 2], [right - 2, top + 2], [left + width / 2, top + height / 2], [left + 2, bottom - 2], [right - 2, bottom - 2]] as const).map(([x, y]) => document.elementFromPoint(x, y))
}

/**
 * W100 (WQ303): the whole half is the button's link, and the only one it has: pointed at anywhere, the button shows its
 * hover (here both do: the State switch points at all of it). Reached by the keyboard, the button has the focus ring.
 */
export const WholeHalfIsALink: Story = {
  name: 'The whole half is its link: pointed at, and reached by the keyboard',
  globals: { ...MOBILE, pseudo: 'hover' },
  play: async ({ canvas, canvasElement }) => {
    const { sides } = parts(canvasElement)
    const links = canvas.getAllByRole('link')
    // W132: what is seen is the button's words; a screen reader is also told what they are about.
    await expect(links.map((link) => [seenWords(link), link.textContent, link.getAttribute('href')])).toEqual([
      ['Read more', 'Read more about Muck In', '/blog/muck-in'],
      ['Read more', 'Read more about Seasons Change', '/blog/seasons-change'],
    ])
    for (const [index, side] of sides.entries()) {
      side.scrollIntoView({ block: 'center' })
      await expect(new Set(pressed(side))).toEqual(new Set([links[index]]))
    }
    window.scrollTo(0, 0)
    await waitFor(() => expect(getComputedStyle(links[0]!).backgroundColor).toBe(painted(links[0]!, 'bg-surface-card-selected')))
    await userEvent.tab()
    await expect(document.activeElement).toBe(links[0])
    await expect([getComputedStyle(links[0]!).outlineStyle, getComputedStyle(links[0]!).outlineWidth, getComputedStyle(links[0]!).outlineColor]).toEqual(['solid', '2px', painted(links[0]!, 'text-text-primary', 'color')])
    await userEvent.tab()
    await expect(document.activeElement).toBe(links[1])
    window.scrollTo(0, 0)
  },
}

/** A video's own buttons stay above the link, so they can be pressed; the rest of the half is the link. */
export const AVideoKeepsItsButtons: Story = {
  name: 'A video with a link keeps its own buttons',
  globals: MOBILE,
  args: {
    sides: [{ media: { ...sampleMedia(400, 500, 'A film'), video: { url: 'https://example.invalid/w100.mp4', phoneUrl: null, description: 'A film', captionsUrl: null, hasSound: false } }, message: MUCK_IN }],
  },
  play: async ({ canvas, canvasElement }) => {
    const play = canvas.getByRole('button', { name: 'Play video' })
    const { left, top, width, height } = box(play)
    await expect(play.contains(document.elementFromPoint(left + width / 2, top + height / 2))).toBe(true)
    await expect(pressed(parts(canvasElement).sides[0]!).slice(0, 4)).toEqual(Array.from({ length: 4 }, () => canvas.getByRole('link')))
  },
}

/**
 * W118 (WQ407): as the page scrolls, each half's words come in 24px under their picture's top, stay at the middle of the
 * window while the picture passes, and go out 24px above its bottom. The browser's own sticking: at every place on the
 * way they are already there as the page arrives, with nothing to wait for. The two messages are of different heights.
 */
const wordsStick = (globals: typeof DESKTOP, padding: boolean): Story => ({
  globals,
  args: {
    padding,
    sides: [
      { media: sampleMedia(400, 500, 'The left picture'), message: MUCK_IN },
      { media: sampleMedia(400, 500, 'The right picture'), message: { heading: 'Seasons Change', text: null, button: SEASONS_CHANGE.button } },
    ],
  },
  render: (args) => (
    <>
      <div className="h-[1200px]" />
      <ArticleImageSplit {...args} />
      <div className="h-[1200px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { section, sides, messages } = parts(canvasElement)
    await fontsIn(...messages)
    // The observer has said how tall each message is.
    await waitFor(() => expect(sides.map((side) => near(parseFloat(wordsOf(side).style.getPropertyValue('--own-height'))))).toEqual(sides.map((side) => near(box(wordsOf(side)).height))))
    const tall = document.documentElement.scrollHeight
    try {
      const from = window.scrollY + box(section).top - window.innerHeight
      for (const side of sides) {
        let furthest = 0
        const seen = { under: 0, middle: 0, above: 0 }
        for (let on = 0; on < box(section).height + window.innerHeight; on += 15) {
          window.scrollTo(0, from + on)
          furthest = Math.max(furthest, offItsPlace(side))
          const [picture, words] = [box(side), box(wordsOf(side))]
          if (Math.abs(words.top + words.height / 2 - window.innerHeight / 2) < 1) seen.middle += 1
          else if (Math.abs(words.top - picture.top - 24) < 1) seen.under += 1
          else if (Math.abs(picture.bottom - words.bottom - 24) < 1) seen.above += 1
        }
        await expect(furthest).toBeLessThan(1)
        await expect([seen.under > 5, seen.middle > 5, seen.above > 5]).toEqual([true, true, true])
      }
      // Nothing else moved or grew, and the whole half is still the link wherever its words are.
      await expect([document.documentElement.scrollHeight, document.documentElement.scrollWidth]).toEqual([tall, document.documentElement.clientWidth])
      for (const side of sides) {
        for (const middleAt of [0.3, 0.7]) {
          window.scrollTo(0, window.scrollY + box(side).top + box(side).height / 2 - window.innerHeight * middleAt)
          const { left, right, top, bottom } = box(side)
          const [high, low] = [Math.max(top, 0) + 4, Math.min(bottom, window.innerHeight) - 4]
          const reached = ([[left + 4, high], [right - 4, high], [left + 4, low], [right - 4, low]] as const).map(([x, y]) => document.elementFromPoint(x, y))
          await expect(new Set(reached)).toEqual(new Set([side.querySelector('a')]))
        }
      }
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const WordsStick: Story = { ...wordsStick(DESKTOP, false), name: 'The words stick at the middle of the window' }
export const WordsStickPadding: Story = { ...wordsStick(DESKTOP, true), name: 'The words stick at the middle of the window (Padding=yes)' }
export const WordsStickMobile: Story = { ...wordsStick(MOBILE, false), name: 'The words stick at the middle of the window (mobile)' }
export const WordsStickMobilePadding: Story = { ...wordsStick(MOBILE, true), name: 'The words stick at the middle of the window (mobile, Padding=yes)' }

/** A side with no message is its picture alone. */
export const OneMessage: Story = {
  name: 'One side with a message',
  globals: DESKTOP,
  args: { sides: [{ media: sampleMedia(400, 500, 'The left picture'), message: null }, { media: sampleMedia(400, 500, 'The right picture'), message: { heading: 'Muck In', text: null, button: null } }] },
  play: async ({ canvas, canvasElement }) => {
    const { sides, messages } = parts(canvasElement)
    await expect([messages.length, sides[1]!.contains(messages[0]!)]).toEqual([1, true])
    // W100: and with no button, no link, and nothing over it.
    await expect(canvas.queryByRole('link')).toBeNull()
    await expect(pressed(sides[0]!).map((element) => element?.tagName)).toEqual(Array.from({ length: 5 }, () => 'IMG'))
  },
}
