import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { createRef } from 'react'
import { expect, waitFor } from 'storybook/test'

import { backgroundOpacity, floatOffset, PICTURE_SPEEDS } from '@/lib/modules/scroll'

import { BackgroundScroll } from './BackgroundScroll'
import { COUNTRYSIDE } from './sample-experience'
import { sampleMedia } from './sample-article'
import { SAMPLE_PICTURE } from './sample-media'
import { box, DESKTOP, fontsIn, MOBILE, near } from './story-parts'

// Figma's The Experience, Frame 810 (1340:43824; WQ293): the background, its line and the pictures, then the background
// staying, fading to the section's theme and gone, and reduced motion. W108 (WQ336): the line stays in the middle of the
// window over the pictures, and each picture floats at a speed of its own.

const meta = {
  title: 'Modules/Content/BackgroundScroll',
  component: BackgroundScroll,
  // The line is light on a picture, which the check can't see: it reads the colour of the section behind.
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { background: { picture: SAMPLE_PICTURE, video: null }, ...COUNTRYSIDE, theme: 'dark', sectionId: null, reducedMotion: false },
} satisfies Meta<typeof BackgroundScroll>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="background-scroll"]') as HTMLElement
  const part = (name: string) => section.querySelector(`[data-background-scroll="${name}"]`) as HTMLElement
  return { section, background: part('background'), line: part('line'), list: part('pictures'), pictures: [...part('pictures').querySelectorAll<HTMLElement>('[data-module-media]')] }
}

/** Where a picture stands in the module, with nothing moving it. */
const standsAt = (picture: HTMLElement) => {
  const item = picture.closest('li') as HTMLElement
  return item.offsetTop + (item.offsetParent as HTMLElement).offsetTop
}
/** An element's colour as it is drawn, whichever way the browser spells it. */
const drawnColour = (element: Element) => {
  const canvas = element.ownerDocument.createElement('canvas').getContext('2d')!
  canvas.fillStyle = getComputedStyle(element).color
  canvas.fillRect(0, 0, 1, 1)
  return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)]
}
const SAND_LIGHT = [241, 238, 227]
/** W108b: whether the soft dark glow is behind the line, so that a bright picture can't hide it. */
const glows = (line: Element) => getComputedStyle(line).textShadow.startsWith('rgba(34, 34, 34, 0.65) 0px 0px 12px')
const middleOf = (element: Element) => box(element).top + box(element).height / 2

/**
 * The frame's desktop: the background as large as the window, the line in the middle of it (WQ336), and the pictures, 342
 * by 428 in Figma and 346 by 432.5 on the grid's six columns, at the second, the nineteenth, the third and the sixteenth.
 */
export const Desktop: Story = {
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { section, background, line, pictures } = parts(canvasElement)
    await fontsIn(line)
    await expect([near(box(background).top - box(section).top), near(box(background).width), near(box(background).height)]).toEqual([0, window.innerWidth, window.innerHeight])
    await expect(Math.abs(middleOf(line) - middleOf(background))).toBeLessThan(0.6)
    await expect(Math.abs(box(line).left + box(line).width / 2 - window.innerWidth / 2)).toBeLessThan(0.6)
    await expect([getComputedStyle(line).textAlign, getComputedStyle(line).fontSize, getComputedStyle(line).color]).toEqual(['center', '12px', 'rgb(241, 238, 227)'])
    await expect(glows(line)).toBe(true)
    await expect(pictures.map((picture) => [near(box(picture).left), near(box(picture).width), near(box(picture).height), standsAt(picture)])).toEqual([
      [75, 346, 432.5, 370],
      [1078, 346, 432.5, 610],
      [134, 346, 432.5, 1107],
      [901, 346, 432.5, 1347],
    ])
    await expect(Math.abs(box(section).height - standsAt(pictures[3]!) - 432.5 - 160)).toBeLessThan(1)
    await expect(getComputedStyle(pictures[0]!).borderRadius).toBe('0px')
    await expect(canvas.getAllByRole('listitem')).toHaveLength(4)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Figma draws no phone for it: the same, with the pictures in one column, four of the grid's six wide, at each side in turn. */
export const Mobile: Story = {
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const { background, pictures } = parts(canvasElement)
    await expect([near(box(background).width), near(box(background).height)]).toEqual([390, window.innerHeight])
    await expect(pictures.map((picture) => [near(box(picture).left), near(box(picture).width)])).toEqual([
      [16, 236],
      [138, 236],
      [16, 236],
      [138, 236],
    ])
    await expect([standsAt(pictures[0]!), near(standsAt(pictures[1]!) - standsAt(pictures[0]!) - box(pictures[0]!).height)]).toEqual([370, 64])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** A page round the module, so there is something to scroll from and to. */
const onAPage: Story['render'] = (args) => (
  <>
    <div className="h-320" />
    <BackgroundScroll {...args} />
    <div className="h-[1200px]" />
  </>
)

const scrollTo = async (section: HTMLElement, down: number) => {
  window.scrollTo(0, window.scrollY + box(section).top + down)
  await waitFor(() => expect(Math.abs(box(section).top + down)).toBeLessThan(1))
}

/**
 * WQ336: the line comes in with the module, in the middle of its picture; stays in the middle of the window from when the
 * module's top reaches the window's until its foot reaches the window's, over every picture; then leaves with the module.
 */
const lineStays = (globals: typeof DESKTOP): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, line, pictures } = parts(canvasElement)
    await fontsIn(line)
    const { height } = box(section)
    const windowHeight = window.innerHeight
    const letsGo = height - windowHeight
    const lineAt = async (down: number) => {
      await scrollTo(section, down)
      return Math.round(middleOf(line) - windowHeight / 2)
    }
    try {
      const read: number[] = []
      for (const down of [-200, 0, 1, 300, letsGo / 2, letsGo, letsGo + 150]) read.push(await lineAt(down))
      await expect(read).toEqual([200, 0, 0, 0, 0, 0, -150])
      // Over the pictures: with one of them brought behind the words, the words are still what is there.
      line.style.pointerEvents = 'auto'
      const across = [box(line).left + box(line).width / 2, windowHeight / 2] as const
      let behind = 0
      for (const picture of pictures) {
        await lineAt(Math.min(standsAt(picture) + box(picture).height / 2 - windowHeight / 2, letsGo))
        const { left, right, top, bottom } = box(picture)
        if (left < across[0] && right > across[0] && top < across[1] && bottom > across[1]) behind += 1
        await expect(document.elementFromPoint(...across)).toBe(line)
      }
      // At 1440 the pictures pass at either side of it; on a phone each passes behind it.
      await expect(behind).toBe(globals === MOBILE ? 4 : 0)
      // The picture has gone by now, and on Dark the line is the colour it was.
      await expect(drawnColour(line)).toEqual(SAND_LIGHT)
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const LineStays: Story = { ...lineStays(DESKTOP), name: 'The line stays in the middle' }
export const LineStaysMobile: Story = { ...lineStays(MOBILE), name: 'The line stays in the middle (mobile)' }

/**
 * On Dark and Mud the line is Sand Light all the way (Mud's own words are white). On Light and Fjord it goes over to their
 * dark words as the picture goes, or it would be lost on the theme's colour. W108b: the glow is behind it only where it is
 * light all the way, from the module's top to its foot.
 */
const lineOn = (theme: 'mud' | 'fjord' | null, atTheEnd: number[]): Story => ({
  globals: DESKTOP,
  args: { theme },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, background, line } = parts(canvasElement)
    const { height } = box(section)
    try {
      await scrollTo(section, 0)
      await waitFor(() => expect(drawnColour(line)).toEqual(SAND_LIGHT))
      await expect(glows(line)).toBe(theme === 'mud')
      await scrollTo(section, height - window.innerHeight)
      await waitFor(() => expect(getComputedStyle(background).opacity).toBe('0'))
      await expect(drawnColour(line)).toEqual(atTheEnd)
      await expect([glows(line), getComputedStyle(line).textShadow === 'none']).toEqual(theme === 'mud' ? [true, false] : [false, true])
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const LineOnLight: Story = { ...lineOn(null, [34, 34, 34]), name: 'The line, Theme=Light' }
export const LineOnFjord: Story = { ...lineOn('fjord', [34, 34, 34]), name: 'The line, Theme=Fjord' }
export const LineOnMud: Story = { ...lineOn('mud', SAND_LIGHT), name: 'The line, Theme=Mud' }

/** WQ336: scrolled 100, each picture has gone 100 of its own speed; in the middle of the window it is where Figma has it. */
const floats = (globals: typeof DESKTOP, speeds: readonly number[]): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, pictures } = parts(canvasElement)
    try {
      for (const [index, picture] of pictures.entries()) {
        const middle = standsAt(picture) + box(picture).height / 2 - window.innerHeight / 2
        await scrollTo(section, middle)
        await waitFor(() => expect(Math.abs(middleOf(picture) - window.innerHeight / 2)).toBeLessThan(1.1))
        const before = box(picture).top
        await scrollTo(section, middle - 100)
        await waitFor(() => expect(Math.abs(box(picture).top - before - 100 * speeds[index]!)).toBeLessThan(1.1))
      }
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const PicturesFloat: Story = { ...floats(DESKTOP, [0.85, 1.1, 1, 1.2]), name: 'The pictures float' }
export const PicturesFloatMobile: Story = { ...floats(MOBILE, [0.95, 1.05, 1.15, 1.05]), name: 'The pictures float (mobile)' }

const smooth = createRef<LenisRef>()

/** With the site's smooth scroll the pictures are moved in the very step that moves the page: read in the same breath as the scroll. */
export const WithTheSmoothScroll: Story = {
  name: 'With the smooth scroll',
  globals: DESKTOP,
  render: (args, context) => (
    <>
      <ReactLenis root ref={smooth} />
      {onAPage(args, context)}
    </>
  ),
  play: async ({ canvasElement }) => {
    const { section, pictures } = parts(canvasElement)
    await waitFor(() => expect(smooth.current?.lenis).toBeDefined())
    const lenis = smooth.current!.lenis!
    lenis.resize()
    // The module has had a turn to hear from it.
    await new Promise((done) => setTimeout(done, 100))
    const start = window.scrollY + box(section).top
    const windowHeight = window.innerHeight
    try {
      for (const on of [0, 300, 620, 900]) {
        lenis.scrollTo(start + on, { immediate: true, force: true })
        const { top } = box(section)
        const off = pictures.map((picture, index) => {
          const [stands, { height }] = [top + standsAt(picture), box(picture)]
          return Math.abs(box(picture).top - stands - floatOffset({ top: stands, height, windowHeight, speed: PICTURE_SPEEDS.wide[index]! }))
        })
        await expect(off.filter((far) => far > 1)).toEqual([])
      }
    } finally {
      lenis.scrollTo(0, { immediate: true, force: true })
    }
  },
}

/** WQ293: the background stays in the window, whole; then goes as the pictures pass over it; then it is not there at all. */
const fading = (globals: typeof DESKTOP): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, background, pictures } = parts(canvasElement)
    const { height } = box(section)
    const windowHeight = window.innerHeight
    const scrollInto = (down: number) => scrollTo(section, down)
    const look = () => Number(getComputedStyle(background).opacity)
    try {
      await scrollInto(0)
      await waitFor(() => expect(look()).toBe(1))
      await scrollInto(100)
      await expect(near(box(background).top)).toBe(0)
      const half = height / 2 - windowHeight / 2
      await scrollInto(half)
      await expect(near(box(background).top)).toBe(0)
      await waitFor(() => expect(Math.abs(look() - backgroundOpacity({ top: -half, height, windowHeight }))).toBeLessThan(0.01))
      await expect(look()).toBeGreaterThan(0.1)
      await expect(look()).toBeLessThan(0.9)
      // The last picture is still passing when the background has gone: what is behind it is the section's own colour.
      await scrollInto(height - windowHeight)
      await waitFor(() => expect([look(), getComputedStyle(background).visibility]).toEqual([0, 'hidden']))
      await expect(box(pictures[3]!).bottom).toBeGreaterThan(0)
      await expect(getComputedStyle(section).backgroundColor).toBe('rgb(25, 48, 40)')
      // And back.
      await scrollInto(0)
      await waitFor(() => expect([look(), getComputedStyle(background).visibility]).toEqual([1, 'visible']))
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const Fades: Story = { ...fading(DESKTOP), name: 'The background fades to the theme' }
export const FadesMobile: Story = { ...fading(MOBILE), name: 'The background fades to the theme (mobile)' }

/** Reduced motion: the background with its line, whole, then the pictures under it, moving as one; nothing over anything, at any scroll. */
export const ReducedMotion: Story = {
  name: 'With reduced motion',
  globals: DESKTOP,
  args: { reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, background, line, pictures } = parts(canvasElement)
    await expect(near(box(pictures[0]!).top - box(background).bottom)).toBe(80)
    await expect(near(box(line).top - box(background).top)).toBe(320)
    await expect(glows(line)).toBe(true)
    const apart = () => [near(box(line).top - box(section).top), ...pictures.map((picture) => near(box(picture).top - box(section).top))]
    const before = apart()
    try {
      window.scrollTo(0, window.scrollY + box(section).bottom - window.innerHeight)
      await waitFor(() => expect(Math.abs(box(section).bottom - window.innerHeight)).toBeLessThan(1))
      // The module looks at the page a frame after it has scrolled.
      for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done))
      await expect([getComputedStyle(background).opacity, getComputedStyle(background).visibility, getComputedStyle(background).position]).toEqual(['1', 'visible', 'relative'])
      await expect(box(background).bottom).toBeLessThan(box(pictures[0]!).top)
      await expect(apart()).toEqual(before)
      await expect([...section.querySelectorAll('li')].map((item) => getComputedStyle(item).transform)).toEqual(['none', 'none', 'none', 'none'])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Six pictures: the four places begin again. One alone, and no line: the module is still two windows tall, so the background can go. */
export const MorePictures: Story = {
  name: 'Any number of pictures',
  globals: DESKTOP,
  args: { pictures: ['1', '2', '3', '4', '5', '6'].map((key) => ({ key, ...sampleMedia(400, 500, `Picture ${key}`) })), theme: 'mud', sectionId: 'farm' },
  play: async ({ canvasElement }) => {
    const { section, pictures } = parts(canvasElement)
    await expect([section.id, section.dataset.theme]).toEqual(['farm', 'mud'])
    await expect(pictures.map((picture) => near(box(picture).left))).toEqual([75, 1078, 134, 901, 75, 1078])
  },
}
export const OnePicture: Story = {
  name: 'One picture, no line',
  globals: DESKTOP,
  args: { pictures: COUNTRYSIDE.pictures.slice(0, 1), line: null },
  play: async ({ canvasElement }) => {
    const { section, line } = parts(canvasElement)
    await expect(line).toBeNull()
    await expect(near(box(section).height / window.innerHeight)).toBe(2)
  },
}
