import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { paragraphs, sampleMedia } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near } from './story-parts'
import { TextMediaSmoothie } from './TextMediaSmoothie'

// Figma "TextMediaSmoothie" (05 Modules > Content, 1634:13487): a story for each of Figma's four variants, under
// Figma's name for it, in Light and in Dark, with the words of the Smoothies page (1340:36858), and the words sticking.

const meta = {
  title: 'Modules/Content/TextMediaSmoothie',
  component: TextMediaSmoothie,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: {
    name: 'High Brown Knoll.',
    text: paragraphs('Named after one of the highest moorland summits overlooking Hebden Bridge. An area with rich, russet-coloured heather, peat, and bracken that blanket the open Yorkshire moors. It’s a bold, earthy landmark and smoothy to match.'),
    ingredients: 'Chocolate, Banana, Supernova, Peanut Butter, Chia Seeds, Dates, Milk (Whole/Almond)',
    media: sampleMedia(400, 500),
    flip: false,
    theme: null,
    sectionId: null,
    reducedMotion: true,
  },
} satisfies Meta<typeof TextMediaSmoothie>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="text-media-smoothie"]') as HTMLElement
  return {
    section,
    copy: section.querySelector('[data-smoothie="copy"]') as HTMLElement,
    text: section.querySelector('[data-smoothie="text"]') as HTMLElement,
    name: section.querySelector('h2') as HTMLElement,
    ingredients: section.querySelector('[data-smoothie="ingredients"]') as HTMLElement,
    media: section.querySelector('[data-module-media]') as HTMLElement,
  }
}

type Place = { left: number; width: number }

/** One variant: the words' column and the picture (4 by 5), the ingredients on half the words' columns 40px under them. */
const variant = (globals: typeof DESKTOP, flip: boolean, copyAt: Place, mediaAt: Place, ingredientsWidth: number): Story => ({
  globals,
  args: { flip },
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, text, name, ingredients, media } = parts(canvasElement)
    await fontsIn(text, ingredients)
    const desktop = globals === DESKTOP
    await expect(canvas.getByRole('region', { name: 'High Brown Knoll.' })).toBe(section)
    await expect([near(box(copy).left), near(box(copy).width)]).toEqual([copyAt.left, copyAt.width])
    await expect([near(box(media).left), near(box(media).width), near(box(media).height)]).toEqual([mediaAt.left, mediaAt.width, near(mediaAt.width * 1.25)])
    await expect([near(box(ingredients).left), near(box(ingredients).width), near(box(ingredients).top - box(text).bottom)]).toEqual([copyAt.left, ingredientsWidth, 40])
    // One run of H1: the name in Text/Primary, the rest in Text/Muted Primary, on the same first line.
    await expect([getComputedStyle(name).fontSize, getComputedStyle(text).fontSize, getComputedStyle(ingredients).fontSize]).toEqual([desktop ? '28px' : '24px', desktop ? '28px' : '24px', '14px'])
    await expect([getComputedStyle(name).color, getComputedStyle(text).color, getComputedStyle(ingredients).color]).toEqual([
      painted(section, 'text-text-primary', 'color'),
      painted(section, 'text-text-muted-primary', 'color'),
      painted(section, 'text-text-primary', 'color'),
    ])
    const words = text.querySelector('p')!
    await expect([near(words.getClientRects()[0]!.top), words.getClientRects()[0]!.left > box(name).right]).toEqual([near(name.getClientRects()[0]!.top), true])
    if (desktop) await expect([near(box(text).top - box(section).top), near(box(media).top - box(section).top), near(box(section).bottom - box(media).bottom)]).toEqual([120, 120, 120])
    else await expect([near(box(media).top - box(section).top), near(box(text).top - box(media).bottom), near(box(section).bottom - box(ingredients).bottom)]).toEqual([80, 32, 80])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Flip=no: the words on ten columns from the first (16, 582 wide), the picture on the last thirteen (665, 759 wide). */
export const Desktop: Story = { ...variant(DESKTOP, false, { left: 16, width: 582 }, { left: 665, width: 759 }, 287), name: 'Device=desktop, Flip=no' }
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop, Flip=no (Dark)' }

/** Device=desktop, Flip=yes: the picture from the first column (16), the words from the fifteenth (842). */
export const DesktopFlip: Story = { ...variant(DESKTOP, true, { left: 842, width: 582 }, { left: 16, width: 759 }, 287), name: 'Device=desktop, Flip=yes' }
export const DesktopFlipDark: Story = { ...inDark(DesktopFlip), name: 'Device=desktop, Flip=yes (Dark)' }

/** Device=mobile, Flip=no and Flip=yes: the picture first, the words 32px under it, the ingredients on four columns. */
export const Mobile: Story = { ...variant(MOBILE, false, { left: 16, width: 358 }, { left: 16, width: 358 }, 236), name: 'Device=mobile, Flip=no' }
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile, Flip=no (Dark)' }
export const MobileFlip: Story = { ...variant(MOBILE, true, { left: 16, width: 358 }, { left: 16, width: 358 }, 236), name: 'Device=mobile, Flip=yes' }
export const MobileFlipDark: Story = { ...inDark(MobileFlip), name: 'Device=mobile, Flip=yes (Dark)' }

/** WQ270: the words stick exactly as TextMediaSticky's do: 80px under the window's top, until the picture's foot reaches theirs. */
export const TheWordsStick: Story = {
  name: 'The words stick while the picture passes',
  globals: DESKTOP,
  render: (args) => (
    <>
      <div className="h-320" />
      <TextMediaSmoothie {...args} />
      <div className="h-[1200px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { copy, media } = parts(canvasElement)
    await document.fonts.ready
    const scrollMediaTo = async (top: number) => {
      window.scrollTo(0, window.scrollY + box(media).top - top)
      await waitFor(() => expect(Math.abs(box(media).top - top)).toBeLessThan(1))
    }
    try {
      await scrollMediaTo(200)
      await expect(near(box(copy).top)).toBe(200)
      await scrollMediaTo(0)
      await expect(near(box(copy).top)).toBe(80)
      await scrollMediaTo(-400)
      await expect(near(box(copy).top)).toBe(80)
      await scrollMediaTo(-880)
      await expect(near(box(copy).bottom)).toBe(near(box(media).bottom))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Each part is optional: here there is no name and no ingredients, on Fjord. */
export const TextAndPictureOnly: Story = {
  name: 'No name, no ingredients',
  globals: DESKTOP,
  args: { name: null, ingredients: null, theme: 'fjord', sectionId: 'smoothie' },
  play: async ({ canvas, canvasElement }) => {
    const { section, ingredients } = parts(canvasElement)
    await expect(canvas.queryByRole('heading')).toBeNull()
    await expect([ingredients, section.id, section.dataset.theme]).toEqual([null, 'smoothie', 'fjord'])
  },
}
