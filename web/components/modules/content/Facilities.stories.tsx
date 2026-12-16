import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { createRef } from 'react'
import { expect, waitFor } from 'storybook/test'

import { Header } from '@/components/frame/Header'
import { HeaderLogo } from '@/components/frame/HeaderLogo'
import { SAMPLE_FRAME } from '@/components/frame/sample-content'
import { painted } from '@/components/ui/story-kit'

import { Facilities } from './Facilities'
import { FACILITY_ROWS } from './sample-experience'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "Facilities" (1899:9112; The Experience, 1340:35856; its pictures 3 by 2 since W108, WQ335): its two variants in
// Light and Dark, then the rows held
// back as they leave, the next sliding over each (W107, WQ328), under a header that stays, with the site's smooth scroll,
// with the keyboard, and with reduced motion.

const meta = {
  title: 'Modules/Content/Facilities',
  component: Facilities,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { rows: FACILITY_ROWS, theme: null, sectionId: null },
} satisfies Meta<typeof Facilities>

export default meta
type Story = StoryObj<typeof meta>

/** Figma's row on a desktop is as tall as its picture: 700 by 466.67, 3 by 2. */
const ROW = 1400 / 3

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

/** Scrolls until the section's top is `down` pixels above the window's, and gives the module its turn to hear of it, so that a row which should not move is read after it could have. */
const scrollInto = async (section: HTMLElement, down: number) => {
  window.scrollTo(0, window.scrollY + box(section).top + down)
  await waitFor(() => expect(Math.abs(box(section).top + down)).toBeLessThan(1))
  for (let drawn = 0; drawn < 2; drawn += 1) await new Promise((done) => requestAnimationFrame(done))
}

/**
 * Device=desktop (1899:9111): the first row 200px down; the title at 16, the text on six columns from the sixth, the
 * picture on the last twelve, 700 by 466.67; a hairline over the words, which start 32px under it.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { section, rows, inRow } = parts(canvasElement)
    const { title, text, media, line } = inRow(rows[0]!)
    await fontsIn(title, text)
    await expect([near(box(rows[0]!).top - box(section).top), near(box(section).bottom - box(rows[3]!).bottom)]).toEqual([200, 80])
    await expect(rows.map((row) => Math.abs(box(row).height - ROW) < 0.1)).toEqual([true, true, true, true])
    await expect([near(box(title).left), near(box(text).left), near(box(text).width)]).toEqual([16, 311, 346])
    await expect([near(box(media).left), near(box(media).width), Math.round(box(media).height * 10) / 10, getComputedStyle(media).borderRadius]).toEqual([724, 700, 466.7, '0px'])
    await expect([Math.round(box(title).top - box(rows[0]!).top), Math.round(box(text).top - box(rows[0]!).top)]).toEqual([32, 32])
    await expect([near(box(line).top - box(rows[0]!).top), near(box(line).left), near(box(line).right), getComputedStyle(line).borderTopColor]).toEqual([0, 16, 716, painted(section, 'text-text-muted-primary', 'color')])
    await expect([getComputedStyle(title).fontSize, getComputedStyle(text).fontSize]).toEqual(['24px', '14px'])
    await expect(getComputedStyle(text.querySelectorAll('p')[1]!).marginTop).toBe('8px')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (1899:9113): 64px over the title, the title, 32px, the text, 32px, then the picture across the window, 390 by 260; no hairline. */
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
    await expect([near(box(media).left), near(box(media).width), near(box(media).height)]).toEqual([0, 390, 260])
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
    <div data-after="" className="h-[1200px]" />
  </>
)

/** The same page under the site's header, kept on screen (WQ328). */
const underAHeader: Story['render'] = (args, context) => (
  <>
    <Header stays logo={<HeaderLogo animated={false} />} menuLinks={SAMPLE_FRAME.menuLinks} />
    {onAPage(args, context)}
  </>
)

/** Five rows, as many as the frame timings are read with. */
const FIVE_ROWS = [...FACILITY_ROWS, { ...FACILITY_ROWS[0]!, key: 'fifth', title: 'A Fifth' }]

/**
 * WQ328, as oddritualgolf.com's: a row scrolls as the page does until its top reaches the top of the window (the foot of a
 * header that stays), then goes at 0.65 of it, and the next row slides over its lower part. The last row and what follows
 * the module are never held back, nothing is pinned, and the page is as tall as it would be without it.
 */
const heldBack = (globals: typeof DESKTOP, first: number, render: Story['render'], headerHeight: number): Story => ({
  globals,
  args: { rows: FIVE_ROWS },
  render,
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    await fontsIn(...section.querySelectorAll('h2, p'))
    const after = canvasElement.querySelector('[data-after]') as HTMLElement
    const header = canvasElement.querySelector('header')
    const edge = header?.offsetHeight ?? 0
    await expect(Math.abs(edge - headerHeight)).toBeLessThanOrEqual(1)
    const heights = rows.map((row) => box(row).height)
    // How far down the module each row starts, with nothing held back.
    const starts = heights.map((_, index) => first + heights.slice(0, index).reduce((sum, height) => sum + height, 0))
    const pageHeight = document.documentElement.scrollHeight
    const overlap = () => rows.slice(0, -1).map((row, index) => Math.round(box(row).bottom - box(rows[index + 1]!).top))
    const rowAt = (top: number) => (document.elementFromPoint(window.innerWidth / 4, top)?.closest('[data-facility]') as HTMLElement | null)?.dataset.facility
    try {
      for (const [index, row] of rows.entries()) {
        const last = index === rows.length - 1
        // Just arrived at the edge: where it always was, and the next straight under it.
        await scrollInto(section, starts[index]! - edge)
        await waitFor(() => expect(Math.abs(box(row).top - edge)).toBeLessThan(1))
        await expect(getComputedStyle(row).position).toBe('relative')
        if (!last) await expect(Math.abs(box(rows[index + 1]!).top - box(row).bottom)).toBeLessThan(1)
        // 300px on: this one has gone 195 (the last one 300), and the next 300.
        await scrollInto(section, starts[index]! - edge + 300)
        await waitFor(() => expect(Math.abs(box(row).top - (edge - (last ? 300 : 195)))).toBeLessThan(1))
        if (last) continue
        const next = rows[index + 1]!
        await expect(Math.abs(box(next).top - (edge + heights[index]! - 300))).toBeLessThan(1)
        await expect(overlap()[index]).toBe(105)
        // Where the two lie over each other, the next is the one seen; above it, this one.
        await expect([rowAt(box(next).top + 40), rowAt(box(next).top - 10)]).toEqual([next.dataset.facility, row.dataset.facility])
        await expect(getComputedStyle(next).backgroundColor).toBe(painted(section, 'bg-surface-primary'))
      }
      // Past the last: what follows is where it would be, and nothing of a row lies over it.
      await expect(Math.abs(box(after).top - box(section).bottom)).toBeLessThan(1)
      await expect(document.documentElement.scrollHeight).toBe(pageHeight)
      // Back up: nothing is held back any more.
      window.scrollTo(0, 0)
      await waitFor(() => expect(overlap()).toEqual([0, 0, 0, 0]))
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const HeldBack: Story = { ...heldBack(DESKTOP, 200, onAPage, 0), name: 'Each row is held back as it leaves' }
export const HeldBackMobile: Story = { ...heldBack(MOBILE, 80, onAPage, 0), name: 'Each row is held back as it leaves (mobile)' }
export const UnderAHeaderThatStays: Story = { ...heldBack(DESKTOP, 200, underAHeader, 73), name: 'Under a header that stays' }
export const UnderAHeaderThatStaysMobile: Story = { ...heldBack(MOBILE, 80, underAHeader, 57), name: 'Under a header that stays (mobile)' }

/** A short last row: the one before it, held back by more than its height, is never seen under it or over what follows. */
export const ShortLastRow: Story = {
  name: 'A short last row',
  globals: DESKTOP,
  args: { rows: [FACILITY_ROWS[0]!, { key: 'short', title: 'Short', text: [], media: null }] },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    await fontsIn(...section.querySelectorAll('h2, p'))
    const short = box(rows[1]!).height
    await expect(short).toBeLessThan(150)
    try {
      await scrollInto(section, 200 + 500)
      await waitFor(() => expect(box(rows[0]!).bottom).toBeGreaterThan(box(rows[1]!).bottom + 20))
      const under = document.elementFromPoint(window.innerWidth / 4, box(rows[1]!).bottom + 10)
      await expect(under?.closest('[data-facility]') ?? null).toBeNull()
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

const smooth = createRef<LenisRef>()

/**
 * With the site's smooth scroll, five rows and a header that stays: a row is moved in the very step that moves the page, so
 * it is never a frame behind. Read here in the same breath as the scroll, before the browser has drawn anything.
 */
export const WithTheSmoothScroll: Story = {
  name: 'With the smooth scroll',
  globals: DESKTOP,
  args: { rows: FIVE_ROWS },
  render: (args, context) => (
    <>
      <ReactLenis root ref={smooth} />
      {underAHeader(args, context)}
    </>
  ),
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    await fontsIn(...section.querySelectorAll('h2, p'))
    await waitFor(() => expect(smooth.current?.lenis).toBeDefined())
    const lenis = smooth.current!.lenis!
    lenis.resize()
    const start = window.scrollY + box(rows[0]!).top - 73
    // The module has had a turn to hear from it.
    await new Promise((done) => setTimeout(done, 100))
    const read: number[] = []
    for (const on of [0, 100, 240, 420, 300]) {
      lenis.scrollTo(start + on, { immediate: true, force: true })
      read.push(Math.round(box(rows[0]!).top))
    }
    lenis.scrollTo(0, { immediate: true, force: true })
    await expect(read).toEqual([73, 8, -83, -200, -122])
  },
}

/** The first row with so many lines of text, the last of them a link. */
const withALink = (lines: number) =>
  FACILITY_ROWS.map((row) =>
    row.key === 'ritual'
      ? {
          ...row,
          text: [
            ...Array.from({ length: lines - 1 }, (_, index) => ({ key: `line-${index}`, text: 'A line', parts: [{ key: 'a', text: 'A line', href: null }] })),
            { key: 'p', text: 'Read about saunas', parts: [{ key: 'a', text: 'Read about ', href: null }, { key: 'b', text: 'saunas', href: '/our-story' }] },
          ],
        }
      : row,
  )

/** A link in a row that the next one covers, near its foot: the keyboard reaches it, and the page goes back to where that row is whole. */
export const KeyboardFindsACoveredRow: Story = {
  name: 'The keyboard brings a covered row back',
  globals: DESKTOP,
  args: { rows: withALink(14) },
  render: onAPage,
  play: async ({ canvas, canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    const link = canvas.getByRole('link', { name: 'saunas' })
    await fontsIn(link)
    await expect(Math.abs(box(rows[0]!).height - ROW)).toBeLessThan(0.1)
    try {
      await scrollInto(section, 200 + 300)
      // In the window, and under the next row: a browser by itself would leave it there.
      await waitFor(() => expect(Math.round(box(rows[0]!).top)).toBe(-195))
      await expect([box(link).top > 0, box(link).bottom > box(rows[1]!).top]).toEqual([true, true])
      link.focus({ preventScroll: true })
      await expect(link).toHaveFocus()
      await waitFor(() => expect([Math.round(box(rows[0]!).top), Math.round(box(rows[1]!).top)]).toEqual([0, 467]))
    } finally {
      link.blur()
      window.scrollTo(0, 0)
    }
  },
}

/** The same, of a link near the row's top, which has gone off the top of the window; and one still in sight, where nothing moves. */
export const KeyboardFindsARowThatHasGone: Story = {
  name: 'The keyboard brings back a row that has gone',
  globals: DESKTOP,
  args: { rows: withALink(1) },
  render: onAPage,
  play: async ({ canvas, canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    const link = canvas.getByRole('link', { name: 'saunas' })
    const whole = () => [Math.round(box(rows[0]!).top), Math.round(box(rows[1]!).top)]
    try {
      for (const down of [200 + 2 * ROW, 200 + 400]) {
        await scrollInto(section, down)
        link.blur()
        link.focus({ preventScroll: true })
        await expect(link).toHaveFocus()
        await waitFor(() => expect(whole()).toEqual([0, 467]))
      }
      // In sight, though its row is held back: nothing moves.
      link.blur()
      await scrollInto(section, 200 + 20)
      await waitFor(() => expect(Math.round(box(rows[0]!).top)).toBe(-13))
      link.focus({ preventScroll: true })
      await new Promise((done) => setTimeout(done, 100))
      await expect(Math.round(box(rows[0]!).top)).toBe(-13)
    } finally {
      link.blur()
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion: a plain list. No row is held back or covers another, under a header that stays too. */
const plainList = (globals: typeof DESKTOP, render: Story['render']): Story => ({
  globals,
  args: { reducedMotion: true },
  render,
  play: async ({ canvasElement }) => {
    const { section, rows } = parts(canvasElement)
    try {
      for (const down of [500, 900, 1600]) {
        await scrollInto(section, down)
        for (let drawn = 0; drawn < 3; drawn += 1) await new Promise((done) => requestAnimationFrame(done))
        await expect(rows.slice(1).map((row, index) => near(box(row).top - box(rows[index]!).bottom))).toEqual([0, 0, 0])
        await expect(rows.map((row) => getComputedStyle(row).transform)).toEqual(['none', 'none', 'none', 'none'])
      }
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const ReducedMotion: Story = { ...plainList(DESKTOP, underAHeader), name: 'With reduced motion' }
export const ReducedMotionMobile: Story = { ...plainList(MOBILE, underAHeader), name: 'With reduced motion (mobile)' }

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
