import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { AddOnFeature } from './AddOnFeature'
import { SMOOTHIES } from './sample-experience'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'

// Figma "AddOnFeature" (1993:9066; The Experience, 1340:35856): its two variants in Light and Dark, then scrolling
// through the names, pressing one, and reduced motion (WQ292).

const meta = {
  title: 'Modules/Content/AddOnFeature',
  component: AddOnFeature,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  // Not the visitor's own setting, which is "reduced" until the page has woken up.
  args: { heading: 'Our Smoothies', items: SMOOTHIES, theme: null, sectionId: null, reducedMotion: false },
} satisfies Meta<typeof AddOnFeature>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="add-on-feature"]') as HTMLElement
  const part = (name: string) => section.querySelector(`[data-add-on-feature="${name}"]`) as HTMLElement
  return {
    section,
    heading: section.querySelector('h2') as HTMLElement,
    track: part('track'),
    stage: part('stage'),
    pictures: part('pictures'),
    names: [...section.querySelectorAll<HTMLElement>('[data-add-on-name]')],
    layers: [...section.querySelectorAll<HTMLElement>('[data-add-on-picture]')],
  }
}

/** The one name that is current, and the one picture a screen reader is told of. */
const now = (canvasElement: HTMLElement) => {
  const { names, layers } = parts(canvasElement)
  return [names.filter((name) => name.getAttribute('aria-current') === 'true').map((name) => name.dataset.addOnName), layers.filter((layer) => !layer.hasAttribute('aria-hidden')).map((layer) => layer.dataset.addOnPicture)]
}

/** What shows of each picture: 1 for the ones up to the current, 0 for the rest. The last that shows is the one seen. */
const opacities = (canvasElement: HTMLElement) => parts(canvasElement).layers.map((layer) => Number(getComputedStyle(layer).opacity))

/**
 * Device=desktop (1993:9064; W116: Figma's larger picture): the label at the second column (75), the picture on ten
 * from the sixth (311, 582 by 727.5) with 4px corners, the names at the eighteenth (1019), all centred in the window;
 * 24px between the names.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { section, heading, track, stage, pictures, names } = parts(canvasElement)
    await fontsIn(heading, names[0]!)
    await expect([near(box(heading).left), near(box(pictures).left), near(box(names[0]!).left)]).toEqual([75, 311, 1019])
    await expect([near(box(pictures).width), near(box(pictures).height), getComputedStyle(pictures).borderRadius]).toEqual([582, 727.5, '4px'])
    const middle = (element: Element) => box(element).top + box(element).height / 2
    for (const one of [heading, pictures, names[1]!]) await expect(Math.abs(middle(one) - window.innerHeight / 2)).toBeLessThan(1)
    await expect(near(box(names[1]!).top - box(names[0]!).bottom)).toBe(24)
    await expect([getComputedStyle(heading).fontSize, getComputedStyle(names[0]!).fontSize]).toEqual(['12px', '28px'])
    await expect(names.map((name) => getComputedStyle(name).color)).toEqual(['text-text-primary', 'text-text-muted-primary', 'text-text-muted-primary'].map((colour) => painted(section, colour, 'color')))
    // A window, and half of one for each name.
    await expect([near(box(stage).height / window.innerHeight), near(box(track).height / window.innerHeight)]).toEqual([1, 2.5])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (1993:9065): the label, the picture the grid's whole width (358 by 447.5) and the names, 40px apart. */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const { heading, pictures, names, stage } = parts(canvasElement)
    await fontsIn(heading, names[0]!)
    await expect([near(box(heading).left), near(box(pictures).left), near(box(names[0]!).left)]).toEqual([16, 16, 16])
    await expect([near(box(pictures).width), near(box(pictures).height)]).toEqual([358, 447.5])
    await expect([near(box(pictures).top - box(heading).bottom), near(box(names[0]!).top - box(pictures).bottom), near(box(names[1]!).top - box(names[0]!).bottom)]).toEqual([40, 40, 24])
    await expect(box(names[2]!).bottom).toBeLessThan(box(stage).bottom)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/** A page round the module, so there is something to scroll from and to. */
const onAPage: Story['render'] = (args) => (
  <>
    <div className="h-320" />
    <AddOnFeature {...args} />
    <div className="h-[1200px]" />
  </>
)

/** WQ292: the module holds still in the window while each name has its half a window; then the page scrolls on. */
const scrolling = (globals: typeof DESKTOP): Story => ({
  globals,
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { track, stage } = parts(canvasElement)
    const half = window.innerHeight / 2
    const scrollInto = async (down: number) => {
      window.scrollTo(0, window.scrollY + box(track).top + down)
      await waitFor(() => expect(Math.abs(box(track).top + down)).toBeLessThan(1))
    }
    try {
      await expect(now(canvasElement)).toEqual([['knoll'], ['knoll']])
      for (const [down, key, shown] of [
        [0.5, 'knoll', [1, 0, 0]],
        [1.5, 'tom', [1, 1, 0]],
        [2.5, 'lumb', [1, 1, 1]],
        [1.5, 'tom', [1, 1, 0]],
      ] as const) {
        await scrollInto(down * half)
        await waitFor(() => expect(now(canvasElement)).toEqual([[key], [key]]))
        await waitFor(() => expect(opacities(canvasElement)).toEqual(shown))
        await expect(near(box(stage).top)).toBe(0)
      }
      // Past the last one it goes up with the page, still the last.
      await scrollInto(3 * half + 100)
      await expect(Math.round(box(stage).top)).toBe(-100)
      await waitFor(() => expect(now(canvasElement)).toEqual([['lumb'], ['lumb']]))
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const Scrolls: Story = { ...scrolling(DESKTOP), name: 'Scrolling goes through the names' }
export const ScrollsMobile: Story = { ...scrolling(MOBILE), name: 'Scrolling goes through the names (mobile)' }

/** A press on a name, with the mouse or the keyboard, shows its picture and leaves the page in the middle of its stretch. */
export const PressingAName: Story = {
  name: 'Pressing a name goes to it',
  globals: DESKTOP,
  render: onAPage,
  play: async ({ canvas, canvasElement }) => {
    const { track } = parts(canvasElement)
    const half = window.innerHeight / 2
    try {
      await userEvent.click(canvas.getByRole('button', { name: 'Lumb Falls Smoothie' }))
      await waitFor(() => expect(now(canvasElement)).toEqual([['lumb'], ['lumb']]))
      await waitFor(() => expect(Math.abs(box(track).top + 2.5 * half)).toBeLessThan(1))
      canvas.getByRole('button', { name: 'Tom Tittiman Smoothie' }).focus()
      await userEvent.keyboard('{Enter}')
      await waitFor(() => expect(now(canvasElement)).toEqual([['tom'], ['tom']]))
      await waitFor(() => expect(Math.abs(box(track).top + 1.5 * half)).toBeLessThan(1))
      await expect(canvas.getAllByRole('img')).toHaveLength(1)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion: nothing holds or changes. Every Add-on's picture with its name under it, in order, and each read once. */
const still = (globals: typeof DESKTOP): Story => ({
  globals,
  args: { reducedMotion: true },
  play: async ({ canvas, canvasElement }) => {
    const { stage, layers, section } = parts(canvasElement)
    await expect(getComputedStyle(stage).position).toBe('static')
    await expect(canvas.getAllByRole('img').map((image) => image.getAttribute('alt'))).toEqual(SMOOTHIES.map((item) => `A ${item.name}`))
    for (const item of SMOOTHIES) await expect(canvas.getAllByText(item.name).filter((one) => box(one).height > 0)).toHaveLength(1)
    await expect(canvas.queryByRole('button')).toBeNull()
    for (const [index, layer] of layers.entries()) {
      await expect([getComputedStyle(layer).opacity, near(box(layer.querySelector('p')!).top - box(layer.querySelector('[data-module-media]')!).bottom)]).toEqual(['1', 16])
      if (index > 0) await expect(near(box(layer).top - box(layers[index - 1]!).bottom)).toBe(64)
    }
    await expect(box(section).height).toBeGreaterThan(1500)
  },
})
export const ReducedMotion: Story = { ...still(DESKTOP), name: 'With reduced motion' }
export const ReducedMotionMobile: Story = { ...still(MOBILE), name: 'With reduced motion (mobile)' }

/** An Add-on with no picture keeps its place on Object/Product Bg; one alone is held for its half a window. */
export const OneWithNoPicture: Story = {
  name: 'One Add-on, with no picture',
  globals: DESKTOP,
  args: { heading: null, items: [{ ...SMOOTHIES[0]!, picture: null }], theme: 'dark', sectionId: 'smoothies' },
  play: async ({ canvas, canvasElement }) => {
    const { section, track, layers } = parts(canvasElement)
    await expect([section.id, section.dataset.theme]).toEqual(['smoothies', 'dark'])
    await expect(canvas.queryByRole('img')).toBeNull()
    await expect(near(box(layers[0]!).height)).toBe(727.5)
    await expect(near(box(track).height / window.innerHeight)).toBe(1.5)
  },
}
