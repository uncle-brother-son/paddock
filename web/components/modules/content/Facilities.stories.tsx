import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { Facilities } from './Facilities'
import { FACILITY_ROWS } from './sample-experience'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "Facilities" (1899:9112; The Experience, 1340:35856): its two variants in Light and Dark, then the rows stacking
// like cards (WQ291), with the keyboard, and with reduced motion.

const meta = {
  title: 'Modules/Content/Facilities',
  component: Facilities,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { rows: FACILITY_ROWS, theme: null, sectionId: null },
} satisfies Meta<typeof Facilities>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="facilities"]') as HTMLElement
  const rows = [...section.querySelectorAll<HTMLElement>('[data-facility]')]
  const inRow = (row: HTMLElement) => ({
    title: row.querySelector('h2') as HTMLElement,
    text: row.querySelector('[data-facility-text]') as HTMLElement,
    media: row.querySelector('[data-module-media]') as HTMLElement,
    line: row.querySelector('[data-facility-line]') as HTMLElement,
  })
  return { section, rows, inRow }
}

/** Scrolls until the section's top is `down` pixels above the window's. */
const scrollInto = async (section: HTMLElement, down: number) => {
  window.scrollTo(0, window.scrollY + box(section).top + down)
  await waitFor(() => expect(Math.abs(box(section).top + down)).toBeLessThan(1))
}

/**
 * Device=desktop (1899:9111): the first row 200px down; the title at 16, the text on six columns from the sixth, the
 * picture on the last twelve, 700 by 560; a hairline over the words, which start 32px under it.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { section, rows, inRow } = parts(canvasElement)
    const { title, text, media, line } = inRow(rows[0]!)
    await fontsIn(title, text)
    await expect([near(box(rows[0]!).top - box(section).top), near(box(section).bottom - box(rows[3]!).bottom)]).toEqual([200, 80])
    await expect(rows.map((row) => near(box(row).height))).toEqual([560, 560, 560, 560])
    await expect([near(box(title).left), near(box(text).left), near(box(text).width)]).toEqual([16, 311, 346])
    await expect([near(box(media).left), near(box(media).width), near(box(media).height), getComputedStyle(media).borderRadius]).toEqual([724, 700, 560, '0px'])
    await expect([Math.round(box(title).top - box(rows[0]!).top), Math.round(box(text).top - box(rows[0]!).top)]).toEqual([32, 32])
    await expect([near(box(line).top - box(rows[0]!).top), near(box(line).left), near(box(line).right), getComputedStyle(line).borderTopColor]).toEqual([0, 16, 716, painted(section, 'text-text-muted-primary', 'color')])
    await expect([getComputedStyle(title).fontSize, getComputedStyle(text).fontSize]).toEqual(['24px', '14px'])
    await expect(getComputedStyle(text.querySelectorAll('p')[1]!).marginTop).toBe('8px')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (1899:9113): 64px over the title, the title, 32px, the text, 32px, then the picture across the window, 390 by 312; no hairline. */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const { section, rows, inRow } = parts(canvasElement)
    const { title, text, media, line } = inRow(rows[0]!)
    await fontsIn(title, text)
    await expect(near(box(title).top - box(section).top)).toBe(144)
    await expect([near(box(title).left), near(box(text).left), near(box(text).width)]).toEqual([16, 16, 358])
    await expect([near(box(title).top - box(rows[0]!).top), near(box(text).top - box(title).bottom), near(box(media).top - box(text).bottom)]).toEqual([64, 32, 32])
    await expect([near(box(media).left), near(box(media).width), near(box(media).height)]).toEqual([0, 390, 312])
    await expect(near(box(rows[1]!).top - box(rows[0]!).bottom)).toBe(0)
    await expect(getComputedStyle(line).display).toBe('none')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/** A page round the module, so there is something to scroll from and to. */
const onAPage: Story['render'] = (args) => (
  <>
    <div className="h-320" />
    <Facilities {...args} />
    <div className="h-[1200px]" />
  </>
)

/** WQ291: each row holds near the window's top, the next slides up over it and covers it whole, and then they leave together. */
const stacking = (globals: typeof DESKTOP, hold: number, first: number): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    await fontsIn(...section.querySelectorAll('h2, p'))
    const height = box(rows[0]!).height
    // A phone's row can be taller than the window under its place: it then holds higher, with its foot at the window's.
    const held = Math.min(hold, window.innerHeight - height)
    const each = height
    const tops = () => rows.map((row) => Math.round(box(row).top))
    // A row further down hides what is above it: what is seen at a row's middle is the last row to have come over it.
    const seen = () => (document.elementFromPoint(window.innerWidth / 4, held + height / 2)?.closest('[data-facility]') as HTMLElement | null)?.dataset.facility
    try {
      for (const [index, row] of rows.entries()) {
        await scrollInto(section, first - held + index * each)
        await expect(tops().slice(0, index + 1)).toEqual(Array.from({ length: index + 1 }, () => Math.round(held)))
        await expect(seen()).toBe(row.dataset.facility)
        await expect(getComputedStyle(row).backgroundColor).toBe(painted(section, 'bg-surface-primary'))
      }
      // Half of the second row over the first: the first has not moved.
      await scrollInto(section, first - held + each / 2)
      await expect(Math.round(box(rows[0]!).top)).toBe(Math.round(held))
      // Past the last, the whole stack goes up as one.
      await scrollInto(section, first - held + 3 * each + 200)
      await expect(tops()).toEqual(Array.from({ length: 4 }, () => Math.round(held - 200)))
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const Stacks: Story = { ...stacking(DESKTOP, 120, 200), name: 'The rows stack like cards' }
export const StacksMobile: Story = { ...stacking(MOBILE, 0, 80), name: 'The rows stack like cards (mobile)' }

/** A link in a row that another covers: reached with the Tab key, the page goes back to where that row is whole. */
export const KeyboardFindsACoveredRow: Story = {
  name: 'The keyboard brings a covered row back',
  globals: DESKTOP,
  args: {
    rows: FACILITY_ROWS.map((row) =>
      row.key === 'ritual' ? { ...row, text: [{ key: 'p', text: 'Read about saunas', parts: [{ key: 'a', text: 'Read about ', href: null }, { key: 'b', text: 'saunas', href: '/our-story' }] }] } : row,
    ),
  },
  render: onAPage,
  play: async ({ canvas, canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    const link = canvas.getByRole('link', { name: 'saunas' })
    try {
      await scrollInto(section, 80 + 2 * 560)
      await userEvent.tab()
      await expect(link).toHaveFocus()
      await waitFor(() => expect(Math.round(box(rows[0]!).top)).toBe(120))
      await waitFor(() => expect(Math.round(box(rows[1]!).top)).toBe(680))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion: no row holds or covers another. They are one under the other, each its own height. */
export const ReducedMotion: Story = {
  name: 'With reduced motion',
  globals: DESKTOP,
  args: { reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    try {
      await expect(rows.map((row) => getComputedStyle(row).position)).toEqual(['static', 'static', 'static', 'static'])
      await scrollInto(section, 900)
      await expect(near(box(rows[1]!).top - box(rows[0]!).bottom)).toBe(0)
      await expect(Math.round(box(rows[0]!).top)).toBe(-700)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** One row, on Fjord, with a Section ID: nothing comes after it, so it just scrolls. */
export const OneRow: Story = {
  name: 'One row',
  // WQ91, WQ160: the colours on Fjord are accepted as drawn.
  globals: DESKTOP,
  args: { rows: [{ ...FACILITY_ROWS[0]!, media: null }], theme: 'fjord', sectionId: 'facilities' },
  play: async ({ canvas, canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    await expect([section.id, section.dataset.theme, rows.length]).toEqual(['facilities', 'fjord', 1])
    await expect(canvas.queryByRole('img')).toBeNull()
  },
}
