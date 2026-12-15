import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { backgroundOpacity } from '@/lib/modules/scroll'

import { BackgroundScroll } from './BackgroundScroll'
import { COUNTRYSIDE } from './sample-experience'
import { sampleMedia } from './sample-article'
import { SAMPLE_PICTURE } from './sample-media'
import { box, DESKTOP, fontsIn, MOBILE, near } from './story-parts'

// Figma's The Experience, Frame 810 (1340:43824; WQ293): the background, its line and the pictures, then the background
// staying, fading to the section's theme and gone, and reduced motion.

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

/**
 * The frame's desktop: the background as large as the window, the line centred 320px down it, and the pictures, 342 by
 * 428 in Figma and 346 by 432.5 on the grid's six columns, at the second, the nineteenth, the third and the sixteenth.
 */
export const Desktop: Story = {
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { section, background, line, pictures } = parts(canvasElement)
    await fontsIn(line)
    await expect([near(box(background).top - box(section).top), near(box(background).width), near(box(background).height)]).toEqual([0, window.innerWidth, window.innerHeight])
    await expect(near(box(line).top - box(section).top)).toBe(320)
    await expect([getComputedStyle(line).textAlign, getComputedStyle(line).fontSize, getComputedStyle(line).color]).toEqual(['center', '12px', 'rgb(241, 238, 227)'])
    await expect(pictures.map((picture) => [near(box(picture).left), near(box(picture).width), near(box(picture).height), Math.round(box(picture).top - box(section).top)])).toEqual([
      [75, 346, 432.5, 370],
      [1078, 346, 432.5, 610],
      [134, 346, 432.5, 1107],
      [901, 346, 432.5, 1347],
    ])
    await expect(near(box(section).bottom - box(pictures[3]!).bottom)).toBe(160)
    await expect(getComputedStyle(pictures[0]!).borderRadius).toBe('0px')
    await expect(canvas.getAllByRole('listitem')).toHaveLength(4)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Figma draws no phone for it: the same, with the pictures in one column, four of the grid's six wide, at each side in turn. */
export const Mobile: Story = {
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const { section, background, pictures } = parts(canvasElement)
    await expect([near(box(background).width), near(box(background).height)]).toEqual([390, window.innerHeight])
    await expect(pictures.map((picture) => [near(box(picture).left), near(box(picture).width)])).toEqual([
      [16, 236],
      [138, 236],
      [16, 236],
      [138, 236],
    ])
    await expect([near(box(pictures[0]!).top - box(section).top), near(box(pictures[1]!).top - box(pictures[0]!).bottom)]).toEqual([370, 64])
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

/** WQ293: the background stays in the window, whole; then goes as the pictures pass over it; then it is not there at all. */
const fading = (globals: typeof DESKTOP): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, background, line, pictures } = parts(canvasElement)
    const { height } = box(section)
    const windowHeight = window.innerHeight
    const scrollInto = async (down: number) => {
      window.scrollTo(0, window.scrollY + box(section).top + down)
      await waitFor(() => expect(Math.abs(box(section).top + down)).toBeLessThan(1))
    }
    const look = () => Number(getComputedStyle(background).opacity)
    try {
      await scrollInto(0)
      await waitFor(() => expect(look()).toBe(1))
      const lineAt = box(line).top
      await scrollInto(100)
      await expect([near(box(background).top), Math.round(box(line).top - lineAt)]).toEqual([0, -100])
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

/** Reduced motion: the background with its line, whole, then the pictures under it; nothing over anything, at any scroll. */
export const ReducedMotion: Story = {
  name: 'With reduced motion',
  globals: DESKTOP,
  args: { reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, background, line, pictures } = parts(canvasElement)
    await expect(near(box(pictures[0]!).top - box(background).bottom)).toBe(80)
    await expect(near(box(line).top - box(background).top)).toBe(320)
    try {
      window.scrollTo(0, window.scrollY + box(section).bottom - window.innerHeight)
      await waitFor(() => expect(Math.abs(box(section).bottom - window.innerHeight)).toBeLessThan(1))
      // The module looks at the page a frame after it has scrolled.
      for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done))
      await expect([getComputedStyle(background).opacity, getComputedStyle(background).visibility, getComputedStyle(background).position]).toEqual(['1', 'visible', 'relative'])
      await expect(box(background).bottom).toBeLessThan(box(pictures[0]!).top)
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
