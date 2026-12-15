import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'
import type { GalleryScrollItem } from '@/lib/modules/content'

import { GalleryScroll } from './GalleryScroll'
import { sampleMedia } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, tenth } from './story-parts'

// Figma "GalleryScroll" (05 Modules > Content, 1648:14992): a story for each of Figma's two variants, under Figma's name
// for it, in Light and in Dark; then the notes sticking, and each picture's own note turning black (WQ271).

const item = (key: string, shape: GalleryScrollItem['shape'], note: string | null = `Note ${key}`): GalleryScrollItem => ({
  key,
  note,
  shape,
  ...(shape === 'landscape' ? sampleMedia(500, 400, `Picture ${key}`) : sampleMedia(400, 500, `Picture ${key}`)),
})

/** Figma's own seven: four at the left (5 by 4, 4 by 5, 5 by 4, 5 by 4) and three at the right (4 by 5, 5 by 4, 4 by 5). */
const FIGMA_ITEMS = [item('one', 'landscape'), item('two', 'portrait'), item('three', 'landscape'), item('four', 'landscape'), item('five', 'portrait'), item('six', 'landscape'), item('seven', 'portrait')]

const meta = {
  title: 'Modules/Content/GalleryScroll',
  component: GalleryScroll,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { items: FIGMA_ITEMS, theme: null, sectionId: null, reducedMotion: true },
} satisfies Meta<typeof GalleryScroll>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="gallery-scroll"]') as HTMLElement
  return {
    section,
    notes: section.querySelector('[data-gallery-notes]') as HTMLElement,
    note: (key: string) => section.querySelector(`[data-gallery-note="${key}"]`) as HTMLElement,
    figures: [...section.querySelectorAll<HTMLElement>('[data-gallery-item]')],
    lists: [...section.querySelectorAll<HTMLElement>('ul')],
  }
}

/**
 * Reads the keys whose notes are in Text/Primary: what is pointed at, and nothing else. The colour is read once, here:
 * `painted` inside a `waitFor` goes round for ever.
 */
const blackNotes = (canvasElement: HTMLElement): (() => string[]) => {
  const { section } = parts(canvasElement)
  // Beside the notes, so in the section's own theme.
  const primary = painted(section.querySelector('[data-gallery-notes] > span')!, 'text-text-primary', 'color')
  return () => [...section.querySelectorAll<HTMLElement>('[data-gallery-note]')].filter((note) => getComputedStyle(note).color === primary).map((note) => note.dataset.galleryNote!)
}

/**
 * Device=desktop (1648:14991): two columns of eight from the ninth (488) and the seventeenth (960), 8px between the
 * pictures and the left one 80px lower; the notes at the foot of a box 800px tall, 32px up, on four columns (16, 228 wide).
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { section, notes, figures, lists } = parts(canvasElement)
    const words = notes.firstElementChild as HTMLElement
    await fontsIn(words)
    const media = figures.map((figure) => figure.querySelector('[data-module-media]') as HTMLElement)
    await expect(media.map((one) => [near(box(one).left), near(box(one).width), tenth(box(one).height)])).toEqual([
      [488, 464, 371.2],
      [488, 464, 580],
      [488, 464, 371.2],
      [488, 464, 371.2],
      [960, 464, 580],
      [960, 464, 371.2],
      [960, 464, 580],
    ])
    await expect([near(box(media[0]!).top - box(section).top), near(box(media[4]!).top - box(section).top)]).toEqual([200, 120])
    await expect(near(box(media[1]!).top - box(media[0]!).bottom)).toBe(8)
    await expect(near(box(section).bottom - box(lists[0]!).bottom)).toBe(120)
    await expect([near(box(notes).left), near(box(notes).width), near(box(notes).height), near(box(notes).top - box(section).top)]).toEqual([16, 228, 800, 120])
    await expect(near(box(notes).bottom - box(words).bottom)).toBe(32)
    await expect(words.textContent).toBe('Note one, Note two, Note three, Note four, Note five, Note six, Note seven')
    await expect([getComputedStyle(words).fontSize, getComputedStyle(words).color]).toEqual(['14px', painted(section, 'text-text-muted-primary', 'color')])
    await expect(blackNotes(canvasElement)()).toEqual([])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (1648:14993): one column of four (77, 236 wide) in the pictures' order, each note 8px under its own picture, 32px between. */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const { section, notes, figures } = parts(canvasElement)
    await fontsIn(canvas.getAllByText('Note one').at(-1)!)
    await expect(getComputedStyle(notes.parentElement!).display).toBe('none')
    for (const [index, figure] of figures.entries()) {
      const [media, caption] = [figure.querySelector('[data-module-media]')!, figure.querySelector('figcaption')!]
      await expect([near(box(media).left), near(box(media).width)]).toEqual([77, 236])
      await expect([near(box(caption).top - box(media).bottom), caption.textContent, getComputedStyle(caption).position]).toEqual([8, FIGMA_ITEMS[index]!.note, 'static'])
      if (index > 0) await expect(near(box(figure).top - box(figures[index - 1]!).bottom)).toBe(32)
    }
    await expect([near(box(figures[0]!).top - box(section).top), near(box(section).bottom - box(figures[6]!).bottom)]).toEqual([80, 80])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/** WQ271: pointing at a picture turns its own note black, and no other's; leaving it turns it back. */
export const PointedAt: Story = {
  name: 'Pointing at a picture turns its own note black',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { figures } = parts(canvasElement)
    const black = blackNotes(canvasElement)
    // Each in turn, in both columns: the note is the one of that very picture.
    for (const figure of figures) {
      await userEvent.hover(figure)
      await waitFor(() => expect(black()).toEqual([figure.dataset.galleryItem]), { timeout: 3000 })
      await expect(figure.querySelector('img')!.getAttribute('alt')).toBe(`Picture ${figure.dataset.galleryItem}`)
      await userEvent.unhover(figure)
    }
    await waitFor(() => expect(black()).toEqual([]), { timeout: 3000 })
  },
}

/** The Tab key does the same: each picture is a stop, in order, and its note is black while it has the focus. */
export const WithTheKeyboard: Story = {
  name: 'So does the Tab key',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { figures } = parts(canvasElement)
    const black = blackNotes(canvasElement)
    try {
      for (const key of ['one', 'two', 'three']) {
        await userEvent.tab()
        await expect((document.activeElement as HTMLElement).dataset.galleryItem).toBe(key)
        await waitFor(() => expect(black()).toEqual([key]), { timeout: 3000 })
      }
      figures[2]!.blur()
      await waitFor(() => expect(black()).toEqual([]), { timeout: 3000 })
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** The notes stay where they are in the window while the pictures pass, and leave with the pictures' foot. */
export const TheNotesStick: Story = {
  name: 'The notes stick until the pictures have passed',
  globals: DESKTOP,
  render: (args) => (
    <>
      <div className="h-320" />
      <GalleryScroll {...args} />
      <div className="h-[1200px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { section, notes, lists } = parts(canvasElement)
    const scrollSectionTo = async (top: number) => {
      window.scrollTo(0, window.scrollY + box(section).top - top)
      await waitFor(() => expect(Math.abs(box(section).top - top)).toBeLessThan(1))
    }
    try {
      await scrollSectionTo(0)
      await expect(near(box(notes).top)).toBe(120)
      await scrollSectionTo(-300)
      await expect(near(box(notes).top)).toBe(0)
      await scrollSectionTo(-900)
      await expect(near(box(notes).top)).toBe(0)
      await scrollSectionTo(-1300)
      await expect(near(box(notes).bottom)).toBe(near(box(lists[0]!).bottom))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** A picture with no note leaves no gap in the line; with none at all there is no line. */
export const SomeNotes: Story = {
  name: 'Some pictures without a note',
  // WQ91, WQ160: the muted words on Fjord (3.64:1) and Mud are accepted as drawn, so the rule is off here, and only here.
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  globals: DESKTOP,
  args: { items: [item('one', 'landscape', null), item('two', 'portrait'), item('three', 'landscape')], theme: 'fjord', sectionId: 'gallery' },
  play: async ({ canvasElement }) => {
    const { section, notes, figures } = parts(canvasElement)
    const black = blackNotes(canvasElement)
    await expect([notes.textContent, section.id, section.dataset.theme]).toEqual(['Note two, Note three', 'gallery', 'fjord'])
    await userEvent.hover(figures[0]!)
    await expect(black()).toEqual([])
    await userEvent.hover(figures[1]!)
    await waitFor(() => expect(black()).toEqual(['two']), { timeout: 3000 })
    await userEvent.unhover(figures[1]!)
  },
}
