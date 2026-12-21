import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { samplePicture } from './sample-media'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, SAMPLE_BUTTON, SAMPLE_PARAGRAPHS, SAMPLE_TEXT } from './story-parts'
import { TextMediaSticky } from './TextMediaSticky'

// Figma "TextMediaSticky" (05 Modules > Content, 1340:41787): a story for each of Figma's eight variants, under
// Figma's name for it, in Light and in Dark.

/** Not drawn in Figma: a small laptop or a tablet on its side, and the two sides of the 1280px turn (W145b). */
const TABLET = { viewport: { value: 'w1024', isRotated: false } }
const AT_1279 = { viewport: { value: 'w1279', isRotated: false } }
const AT_1280 = { viewport: { value: 'w1280', isRotated: false } }

const MEDIA = { picture: samplePicture(400, 500), video: null }

const meta = {
  title: 'Modules/Content/TextMediaSticky',
  component: TextMediaSticky,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { heading: 'Header', text: SAMPLE_TEXT, button: SAMPLE_BUTTON, media: MEDIA, size: 'small', flip: false, theme: null, sectionId: null, reducedMotion: true },
} satisfies Meta<typeof TextMediaSticky>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="text-media-sticky"]') as HTMLElement
  return {
    section,
    copy: section.querySelector('[data-text-media="copy"]') as HTMLElement,
    heading: section.querySelector('h2') as HTMLElement,
    text: section.querySelector('[data-module-text]') as HTMLElement,
    button: section.querySelector('a') as HTMLElement,
    media: section.querySelector('[data-module-media]') as HTMLElement,
  }
}

type Place = { left: number; width: number }

/** From 1280px, the room between the heading and the first word (Figma left it with spaces: about 24px after its last letter). */
const RUN_IN_GAP_PX = 24

/** Where each line of a text starts: the box of its first letter, line by line, top to bottom. */
const linesOf = (text: HTMLElement): DOMRect[] => {
  const lines: DOMRect[] = []
  const walker = document.createTreeWalker(text.querySelector('p')!, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let at = 0; at < (node.textContent ?? '').length; at += 1) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const letter = range.getBoundingClientRect()
      const last = lines[lines.length - 1]
      if (letter.width > 0 && (!last || letter.top > last.bottom - 2)) lines.push(letter)
    }
  }
  return lines
}

/**
 * One variant, by Figma's own places: the words' column and the picture (always 4 by 5, on Object/Product Bg with
 * 4px corners), with `padding` above and below.
 * - From 768px they share a row, each starting at the section's padding.
 * - Below, the words come first and the picture 80px under them; with Size=big and Flip=yes the picture comes first.
 * - Size=small: the heading in Label 12, 40px under it the text in H2, 40px under that the button.
 * - Size=big, below 1280px: the same, 40px apart, with the text in H1 (W145, W145b).
 * - Size=big, from 1280px: the text in H1 and, 80px under it, the button; the heading runs in at the start of its first
 *   line (WQ89).
 */
const variant = (globals: typeof DESKTOP, size: 'small' | 'big', flip: boolean, copyAt: Place, mediaAt: Place): Story => ({
  globals,
  args: { size, flip },
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, heading, text, button, media } = parts(canvasElement)
    await fontsIn(heading, text)
    // From 768px the two share a row; from 1280px Size=big's heading runs in.
    const desktop = globals !== MOBILE
    const runsIn = size === 'big' && globals === DESKTOP
    const padding = desktop ? 120 : 80
    await expect([section.dataset.size, section.dataset.flip]).toEqual([size, flip ? 'yes' : 'no'])
    await expect(canvas.getByRole('region', { name: 'Header' })).toBe(section)
    await expect([near(box(copy).left), near(box(copy).width)]).toEqual([copyAt.left, copyAt.width])
    await expect([near(box(media).left), near(box(media).width), near(box(media).height)]).toEqual([mediaAt.left, mediaAt.width, near(mediaAt.width * 1.25)])
    await expect([getComputedStyle(media).borderRadius, getComputedStyle(media).backgroundColor]).toEqual(['4px', painted(section, 'bg-object-product-bg')])
    await expect([getComputedStyle(text).color, getComputedStyle(button).backgroundColor]).toEqual([painted(section, 'text-text-primary', 'color'), painted(section, 'bg-surface-card')])
    if (size === 'small') {
      await expect([getComputedStyle(heading).fontSize, getComputedStyle(text).fontSize]).toEqual(['12px', desktop ? '24px' : '22px'])
      await expect([near(box(text).top - box(heading).bottom), near(box(button).top - box(text).bottom)]).toEqual([40, 40])
    } else {
      // Figma's Font/Size/28 with the headers' letter spacing: the H1 style (24px below 768px).
      await expect([getComputedStyle(text).fontSize, getComputedStyle(text).letterSpacing]).toEqual([desktop ? '28px' : '24px', '0.6px'])
      await expect(getComputedStyle(heading).fontSize).toBe('12px')
      // One heading at every width: nothing is drawn twice for a screen reader.
      await expect(canvas.getAllByRole('heading')).toEqual([heading])
      const lines = linesOf(text)
      await expect(near(lines[1]!.left)).toBe(near(box(text).left))
      if (runsIn) {
        // WQ89: the heading (Label 12) runs in at the start of the first line, its capitals level with the text's; the
        // first word comes 24px after it, and the next line starts at the text's own left edge.
        await expect(near(box(button).top - box(text).bottom)).toBe(80)
        await expect([near(box(heading).left), near(box(heading).top)]).toEqual([near(box(text).left), near(box(text).top)])
        await expect(near(lines[0]!.left - box(heading).right)).toBe(RUN_IN_GAP_PX)
      } else {
        // W145, W145b (Figma's CopyWrapper): the heading on its own line above the text, then the button, 40px apart.
        await expect([near(box(text).top - box(heading).bottom), near(box(button).top - box(text).bottom)]).toEqual([40, 40])
        await expect([near(box(heading).left), near(lines[0]!.left)]).toEqual([near(box(text).left), near(box(text).left)])
      }
    }
    const first = runsIn ? text : heading
    if (desktop) {
      // One row: the words and the picture both start at the section's padding.
      await expect([near(box(first).top - box(section).top), near(box(media).top - box(section).top), near(box(section).bottom - box(media).bottom)]).toEqual([padding, padding, padding])
    } else if (size === 'big' && flip) {
      await expect([near(box(media).top - box(section).top), near(box(first).top - box(media).bottom), near(box(section).bottom - box(button).bottom)]).toEqual([padding, 80, padding])
    } else {
      await expect([near(box(first).top - box(section).top), near(box(media).top - box(button).bottom), near(box(section).bottom - box(media).bottom)]).toEqual([padding, 80, padding])
    }
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** Device=desktop, Flip=no, Size=small (1678:6494): the words on 9 columns from the second (75), the picture on 8 from the sixteenth (901; 464 by 580). Figma's own copy is 524 wide, a pixel more than 9 columns. */
export const DesktopSmall: Story = { ...variant(DESKTOP, 'small', false, { left: 75, width: 523 }, { left: 901, width: 464 }), name: 'Device=desktop, Flip=no, Size=small' }
export const DesktopSmallDark: Story = { ...inDark(DesktopSmall), name: 'Device=desktop, Flip=no, Size=small (Dark)' }

/** Device=mobile, Flip=no, Size=small (1678:6508): the words on the first five columns (16, 297 wide), the picture on the last four (138; 236 by 295). */
export const MobileSmall: Story = { ...variant(MOBILE, 'small', false, { left: 16, width: 297 }, { left: 138, width: 236 }), name: 'Device=mobile, Flip=no, Size=small' }
export const MobileSmallDark: Story = { ...inDark(MobileSmall), name: 'Device=mobile, Flip=no, Size=small (Dark)' }

/** Device=desktop, Flip=yes, Size=small (1678:6516): the picture from the second column (75), the words from the fifteenth (842). */
export const DesktopSmallFlip: Story = { ...variant(DESKTOP, 'small', true, { left: 842, width: 523 }, { left: 75, width: 464 }), name: 'Device=desktop, Flip=yes, Size=small' }
export const DesktopSmallFlipDark: Story = { ...inDark(DesktopSmallFlip), name: 'Device=desktop, Flip=yes, Size=small (Dark)' }

/** Device=mobile, Flip=yes, Size=small (1678:6530): the words on the last five columns (77), the picture on the first four (16). */
export const MobileSmallFlip: Story = { ...variant(MOBILE, 'small', true, { left: 77, width: 297 }, { left: 16, width: 236 }), name: 'Device=mobile, Flip=yes, Size=small' }
export const MobileSmallFlipDark: Story = { ...inDark(MobileSmallFlip), name: 'Device=mobile, Flip=yes, Size=small (Dark)' }

/** Device=desktop, Flip=no, Size=big (1340:41786): the words on the first 10 columns (16, 582 wide), the picture on the last 9 (901; 523 by 653.75). */
export const DesktopBig: Story = { ...variant(DESKTOP, 'big', false, { left: 16, width: 582 }, { left: 901, width: 523 }), name: 'Device=desktop, Flip=no, Size=big' }
export const DesktopBigDark: Story = { ...inDark(DesktopBig), name: 'Device=desktop, Flip=no, Size=big (Dark)' }

/** Device=mobile, Flip=no, Size=big (1340:41785): the words, then the picture, each the grid's whole width (358; the picture 447.5 tall). */
export const MobileBig: Story = { ...variant(MOBILE, 'big', false, { left: 16, width: 358 }, { left: 16, width: 358 }), name: 'Device=mobile, Flip=no, Size=big' }
export const MobileBigDark: Story = { ...inDark(MobileBig), name: 'Device=mobile, Flip=no, Size=big (Dark)' }

/** Device=desktop, Flip=yes, Size=big (1627:12118): the picture on the first 9 columns (16), the words on the last 10 (842). */
export const DesktopBigFlip: Story = { ...variant(DESKTOP, 'big', true, { left: 842, width: 582 }, { left: 16, width: 523 }), name: 'Device=desktop, Flip=yes, Size=big' }
export const DesktopBigFlipDark: Story = { ...inDark(DesktopBigFlip), name: 'Device=desktop, Flip=yes, Size=big (Dark)' }

/** Device=mobile, Flip=yes, Size=big (1627:12126): the picture first, then the words. */
export const MobileBigFlip: Story = { ...variant(MOBILE, 'big', true, { left: 16, width: 358 }, { left: 16, width: 358 }), name: 'Device=mobile, Flip=yes, Size=big' }
export const MobileBigFlipDark: Story = { ...inDark(MobileBigFlip), name: 'Device=mobile, Flip=yes, Size=big (Dark)' }

/**
 * W145b (WQ541): Size=big between a phone and 1280px. The columns, the picture and the sticking are the desktop's; the
 * heading and the two 40px gaps are the phone's.
 */
const onATablet = (story: Story): Story => ({
  ...story,
  play: async (context) => {
    await story.play!(context)
    const copy = getComputedStyle(parts(context.canvasElement).copy)
    await expect([copy.position, copy.top]).toEqual(['sticky', '80px'])
  },
})
export const TabletBig: Story = { ...onATablet(variant(TABLET, 'big', false, { left: 16, width: 408.66 }, { left: 641, width: 367 })), name: 'Size=big at 1024, Flip=no' }
export const TabletBigFlip: Story = { ...onATablet(variant(TABLET, 'big', true, { left: 599.33, width: 408.67 }, { left: 16, width: 367 })), name: 'Size=big at 1024, Flip=yes' }

/**
 * W145b (WQ541): Exclusive Hire's longest heading, which touched the text between 768 and about 1048px: there the
 * heading is above the text. It runs in from 1280px, where the text's first word has room beside it.
 */
const longHeading = (globals: typeof DESKTOP): Story => ({
  globals,
  args: {
    size: 'big',
    flip: true,
    heading: 'Bespoke Gatherings & Brand Experiences',
    text: [{ key: 'p1', text: 'Wellness workshops, sports clubs, creators, brand collaborations and intimate events, tailored around what the group needs.' }],
    button: { text: 'Contact us', href: '/contact' },
  },
  play: async ({ canvasElement }) => {
    const { heading, text, button } = parts(canvasElement)
    await fontsIn(heading, text)
    const first = linesOf(text)[0]!
    if (globals === AT_1280) {
      await expect(near(box(heading).top)).toBe(near(box(text).top))
      await expect(near(first.left - box(heading).right)).toBe(RUN_IN_GAP_PX)
      await expect(near(box(button).top - box(text).bottom)).toBe(80)
    } else {
      await expect([near(box(text).top - box(heading).bottom), near(box(button).top - box(text).bottom)]).toEqual([40, 40])
      await expect(near(first.left)).toBe(near(box(heading).left))
    }
  },
})
export const LongHeadingAt1024: Story = { ...longHeading(TABLET), name: 'Size=big, a long heading at 1024' }
export const LongHeadingAt1279: Story = { ...longHeading(AT_1279), name: 'Size=big, a long heading at 1279' }
export const LongHeadingAt1280: Story = { ...longHeading(AT_1280), name: 'Size=big, a long heading at 1280' }

/**
 * The words stick (Figma's StickyColumn): they start level with the picture's top and, once the page has scrolled
 * them to 80px under the window's top, stay there while the picture passes; when the picture's end reaches them
 * they leave with it. Drawn between two tall stand-in sections so there is a page to scroll.
 */
export const TheWordsStick: Story = {
  name: 'The words stick while the picture passes',
  globals: DESKTOP,
  render: (args) => (
    <>
      <div className="h-320" />
      <TextMediaSticky {...args} />
      <div className="h-[1200px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { copy, media } = parts(canvasElement)
    await document.fonts.ready
    const top = () => near(box(copy).top)
    const scrollBy = async (mediaTop: number) => {
      window.scrollTo(0, window.scrollY + box(media).top - mediaTop)
      await waitFor(() => expect(Math.abs(box(media).top - mediaTop)).toBeLessThan(1))
    }
    try {
      // At rest, and until they reach 80px from the window's top, the words are level with the picture.
      await expect(near(box(copy).top - box(media).top)).toBe(0)
      await scrollBy(200)
      await expect(top()).toBe(200)
      // The picture goes on up; the words stay 80px under the window's top.
      await scrollBy(0)
      await expect(top()).toBe(80)
      await scrollBy(-150)
      await expect(top()).toBe(80)
      // The picture's end reaches the words: they leave with it, never below its bottom.
      await scrollBy(-500)
      await expect(near(box(copy).bottom)).toBe(near(box(media).bottom))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * The Homepage's own words on a phone. W145 (WQ540): the heading is above the text, as Figma's component draws it since
 * 21 Dec, and no longer runs in.
 */
export const HomepageMobile: Story = {
  name: 'Size=big, as on the Homepage (mobile)',
  globals: MOBILE,
  args: {
    size: 'big',
    heading: 'Contrast Therapy',
    text: [{ key: 'p1', text: 'The Paddock Wellness Club was founded from a love of the outdoors, a belief in the restorative power of nature, and a desire to continue a family tradition.' }],
    button: { text: 'Find out more', href: '/shop' },
  },
  play: async ({ canvas, canvasElement }) => {
    const { heading, text } = parts(canvasElement)
    await fontsIn(heading, text)
    await expect(canvas.getByRole('heading', { level: 2, name: 'Contrast Therapy' })).toBe(heading)
    await expect(text.querySelector('p')!.textContent!.startsWith('The Paddock')).toBe(true)
    const lines = linesOf(text)
    await expect(near(box(heading).left)).toBe(16)
    await expect(near(box(text).top - box(heading).bottom)).toBe(40)
    await expect(new Set(lines.map((line) => Math.round(line.left)))).toEqual(new Set([16]))
  },
}

/** With no text, Size=big's heading stands alone at every width, the button under it. */
export const BigWithNoText: Story = {
  name: 'Size=big, no text',
  globals: MOBILE,
  args: { size: 'big', text: [] },
  play: async ({ canvas, canvasElement }) => {
    const { heading, text, button } = parts(canvasElement)
    await fontsIn(heading)
    await expect(text).toBeNull()
    await expect(canvas.getAllByRole('heading')).toEqual([heading])
    await expect(near(box(button).top - box(heading).bottom)).toBe(40)
  },
}

/**
 * WQ89: the large text holds paragraphs and links only. A link is in the paragraph's own type (H1 here), underlined,
 * Text/Muted Primary, and Text/Primary under a mouse.
 */
export const LinkInTheText: Story = {
  name: 'A link in the large text',
  globals: DESKTOP,
  args: {
    size: 'big',
    text: [
      {
        key: 'p1',
        text: 'Read about our memberships before you book.',
        parts: [
          { key: 's1', text: 'Read about ', href: null },
          { key: 's2', text: 'our memberships', href: '/memberships' },
          { key: 's3', text: ' before you book.', href: null },
        ],
      },
    ],
  },
  play: async ({ canvas, canvasElement }) => {
    const { section, text } = parts(canvasElement)
    await fontsIn(text)
    const link = canvas.getByRole('link', { name: 'our memberships' })
    await expect(text.contains(link)).toBe(true)
    await expect(link.getAttribute('href')).toBe('/memberships')
    const look = getComputedStyle(link)
    await expect([look.fontSize, look.fontFamily, look.letterSpacing]).toEqual([getComputedStyle(text).fontSize, getComputedStyle(text).fontFamily, '0.6px'])
    await expect([look.textDecorationLine, look.color]).toEqual(['underline', painted(section, 'text-text-muted-primary', 'color')])
    await expect(text.querySelector('p')!.textContent).toBe('Read about our memberships before you book.')
  },
}

/** Below 768px nothing sticks: the words scroll with the page. */
export const NothingSticksOnAPhone: Story = {
  name: 'Nothing sticks on a phone',
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    await expect(getComputedStyle(parts(canvasElement).copy).position).toBe('static')
  },
}

/** WQ79: the button is optional ("The Herd" on Memberships & Passes has none, 1849:50214), and the text can be several paragraphs. */
export const NoButton: Story = {
  name: 'No button, two paragraphs',
  globals: DESKTOP,
  args: { heading: 'The Herd', text: SAMPLE_PARAGRAPHS, button: null, flip: true },
  play: async ({ canvas, canvasElement }) => {
    const { text } = parts(canvasElement)
    await expect(canvas.queryByRole('link')).toBeNull()
    await expect(canvas.getByRole('heading', { level: 2, name: 'The Herd' })).toBeVisible()
    const [first, second] = [...text.querySelectorAll('p')]
    await expect(box(second!).top - box(first!).bottom).toBe(8)
  },
}

/** A video is drawn as HeroMedia draws one (WQ35, WQ43): Pause always, the sound button when it has sound, 16px inside the picture's bottom right corner. */
export const Video: Story = {
  name: 'Media=video',
  globals: DESKTOP,
  args: { media: { picture: samplePicture(400, 500, 'A sample video'), video: { url: 'https://example.invalid/w80-sticky.mp4', phoneUrl: null, description: 'A sample video', captionsUrl: null, hasSound: true } } },
  play: async ({ canvas, canvasElement }) => {
    const { media } = parts(canvasElement)
    await expect(media.dataset.moduleMedia).toBe('video')
    const [sound, play] = [canvas.getByRole('button', { name: 'Unmute video' }), canvas.getByRole('button', { name: 'Play video' })]
    await expect([near(box(media).right - box(play).right), near(box(media).bottom - box(play).bottom), near(box(play).left - box(sound).right)]).toEqual([16, 16, 8])
    // Nothing is fetched until it plays, and with reduced motion on it never starts by itself.
    await expect(media.querySelector('video')!.getAttribute('preload')).toBe('none')
  },
}

/** With no picture or video yet, the words stand alone in their column. */
export const NoMedia: Story = {
  name: 'No media',
  globals: DESKTOP,
  args: { media: null },
  play: async ({ canvasElement }) => {
    const { copy, media } = parts(canvasElement)
    await expect(media).toBeNull()
    await expect(near(box(copy).left)).toBe(75)
  },
}
