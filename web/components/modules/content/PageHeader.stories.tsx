import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { PageHeader } from './PageHeader'
import { paragraphs, sampleMedia } from './sample-article'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, SAMPLE_TEXT } from './story-parts'

// Figma "PageHeader" (05 Modules > Content, 1460:12636): a story for each of Figma's four variants, under Figma's
// name for it, in Light and in Dark.

const meta = {
  title: 'Modules/Content/PageHeader',
  component: PageHeader,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { title: 'Header', intro: SAMPLE_TEXT, layout: 'split', buttons: [{ key: 'b1', text: 'CTA', href: '/shop' }], theme: null, sectionId: null },
} satisfies Meta<typeof PageHeader>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="page-header"]') as HTMLElement
  return {
    section,
    title: section.querySelector('h1, h2') as HTMLElement,
    text: section.querySelector('[data-module-text]') as HTMLElement,
    buttons: section.querySelector('[data-page-header="buttons"]') as HTMLElement,
  }
}

/** What every variant has: the title in Label 12 and the intro in H2, both Text/Primary, and the button Figma's secondary one. */
const drawnAsFigma = async (canvasElement: HTMLElement) => {
  const { section, title, text, buttons } = parts(canvasElement)
  await fontsIn(title, text)
  await expect(title.tagName).toBe('H1')
  await expect([getComputedStyle(title).fontSize, getComputedStyle(title).textTransform, getComputedStyle(title).color]).toEqual(['12px', 'uppercase', painted(section, 'text-text-primary', 'color')])
  await expect(getComputedStyle(text).color).toBe(painted(section, 'text-text-primary', 'color'))
  const button = buttons.querySelector('a') as HTMLElement
  await expect([getComputedStyle(button).backgroundColor, getComputedStyle(button).borderRadius, getComputedStyle(button).paddingLeft, getComputedStyle(button).paddingTop]).toEqual([
    painted(section, 'bg-surface-card'),
    '4px',
    '32px',
    '12px',
  ])
  return { section, title, text, buttons }
}

/**
 * Device=desktop, Type=split (1460:12634): 240px above; the title at the grid's left, 8px in (24), and the intro in
 * its right half (from 724, 692 wide), the buttons 80px under the intro. W93a (WQ234): below, 24% of the window's
 * height, where Figma draws 240px: 216px in this 1440 by 900 window.
 */
export const DesktopSplit: Story = {
  name: 'Device=desktop, Type=split',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { section, title, text, buttons } = await drawnAsFigma(canvasElement)
    await expect(getComputedStyle(text).fontSize).toBe('24px')
    await expect([near(box(title).left), near(box(title).top - box(section).top)]).toEqual([24, 240])
    await expect([near(box(text).left), near(box(text).width), near(box(text).top - box(section).top)]).toEqual([724, 692, 240])
    await expect([window.innerWidth, window.innerHeight]).toEqual([1440, 900])
    await expect([near(box(buttons).left), near(box(buttons).top - box(text).bottom), near(box(section).bottom - box(buttons).bottom)]).toEqual([724, 80, 216])
    await expect([getComputedStyle(section).paddingTop, getComputedStyle(section).paddingBottom]).toEqual(['240px', '216px'])
  },
}

export const DesktopSplitDark: Story = { ...inDark(DesktopSplit), name: 'Device=desktop, Type=split (Dark)' }

/**
 * Device=mobile, Type=split (1460:12635): 160px above and below; the title 8px in from the grid's edge (24, 342
 * wide), 40px under it the intro, 80px under that the buttons.
 */
export const MobileSplit: Story = {
  name: 'Device=mobile, Type=split',
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const { section, title, text, buttons } = await drawnAsFigma(canvasElement)
    await expect(getComputedStyle(text).fontSize).toBe('22px')
    await expect([near(box(title).left), near(box(title).top - box(section).top)]).toEqual([24, 160])
    await expect([near(box(text).left), near(box(text).width), near(box(text).top - box(title).bottom)]).toEqual([24, 342, 40])
    await expect([near(box(buttons).left), near(box(buttons).top - box(text).bottom), near(box(section).bottom - box(buttons).bottom)]).toEqual([24, 80, 160])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

export const MobileSplitDark: Story = { ...inDark(MobileSplit), name: 'Device=mobile, Type=split (Dark)' }

/**
 * Device=desktop, Type=stacked (1648:14887): one column from the grid's second column (75), 732 wide: the title,
 * 40px under it the intro, 40px under that the buttons; 240px above, and below 24% of the window's height (WQ234:
 * 216px in this window).
 */
export const DesktopStacked: Story = {
  name: 'Device=desktop, Type=stacked',
  globals: DESKTOP,
  args: { layout: 'stacked' },
  play: async ({ canvasElement }) => {
    const { section, title, text, buttons } = await drawnAsFigma(canvasElement)
    await expect([near(box(title).left), near(box(title).top - box(section).top)]).toEqual([75, 240])
    await expect([near(box(text).left), near(box(text).width), near(box(text).top - box(title).bottom)]).toEqual([75, 732, 40])
    await expect([near(box(buttons).left), near(box(buttons).top - box(text).bottom), near(box(section).bottom - box(buttons).bottom)]).toEqual([75, 40, 216])
  },
}

/**
 * W93a (WQ234): the room below follows the window's height from 768px: in a 1024 by 768 window it is 24% of 768
 * (184.32px), the room above still 240px. Below 768px (the phone stories) it is 160px whatever the height.
 */
export const BelowFollowsTheWindow: Story = {
  name: 'The room below is 24% of the window’s height (1024 by 768)',
  globals: { viewport: { value: 'w1024', isRotated: false } },
  play: async ({ canvasElement }) => {
    const { section, title, buttons } = parts(canvasElement)
    await fontsIn(title)
    await expect([window.innerWidth, window.innerHeight]).toEqual([1024, 768])
    await expect(near(box(title).top - box(section).top)).toBe(240)
    // 24% of 768 is 184.32; a browser lays out in 64ths of a pixel (184.3125).
    await expect(Math.abs(box(section).bottom - box(buttons).bottom - 768 * 0.24)).toBeLessThan(0.02)
  },
}

export const DesktopStackedDark: Story = { ...inDark(DesktopStacked), name: 'Device=desktop, Type=stacked (Dark)' }

/** Device=mobile, Type=stacked (1648:14894): as Device=mobile, Type=split. */
export const MobileStacked: Story = {
  name: 'Device=mobile, Type=stacked',
  globals: MOBILE,
  args: { layout: 'stacked' },
  play: async ({ canvasElement }) => {
    const { section, title, text, buttons } = await drawnAsFigma(canvasElement)
    await expect([near(box(title).left), near(box(title).top - box(section).top)]).toEqual([24, 160])
    await expect([near(box(text).left), near(box(text).width), near(box(text).top - box(title).bottom)]).toEqual([24, 342, 40])
    await expect([near(box(buttons).left), near(box(buttons).top - box(text).bottom), near(box(section).bottom - box(buttons).bottom)]).toEqual([24, 80, 160])
  },
}

export const MobileStackedDark: Story = { ...inDark(MobileStacked), name: 'Device=mobile, Type=stacked (Dark)' }

/**
 * Two buttons (Figma's Show Button 1 and 2), as Memberships & Passes has (1830:42949): side by side, 8px apart. Each
 * goes to a section of the page (WQ83): a press scrolls there, the address takes the section's name, and focus
 * goes to the section. Here there is no smooth scroll (Storybook runs none), so the page jumps, as it does with
 * reduced motion on.
 */
export const TwoButtonsToSections: Story = {
  name: 'Two buttons, to sections of the page',
  globals: DESKTOP,
  args: {
    title: 'Memberships & Passes',
    buttons: [
      { key: 'b1', text: 'Memberships', href: '#memberships' },
      { key: 'b2', text: 'Session Passes', href: '#passes' },
    ],
  },
  render: (args) => (
    <>
      <PageHeader {...args} />
      {['memberships', 'passes'].map((id) => (
        <section key={id} id={id} aria-label={id} className="h-[1200px] p-16">
          <p className="text-copy-14">{id}</p>
        </section>
      ))}
    </>
  ),
  play: async ({ canvas, canvasElement }) => {
    const [first, second] = [canvas.getByRole('link', { name: 'Memberships' }), canvas.getByRole('link', { name: 'Session Passes' })]
    await expect([first.getAttribute('href'), second.getAttribute('href')]).toEqual(['#memberships', '#passes'])
    await expect([near(box(second).left - box(first).right), near(box(second).top - box(first).top)]).toEqual([8, 0])
    const passes = canvasElement.querySelector('#passes') as HTMLElement
    const before = window.location.hash
    try {
      await userEvent.click(second)
      await waitFor(() => expect(Math.abs(box(passes).top)).toBeLessThan(1))
      await expect(window.location.hash).toBe('#passes')
      await expect(document.activeElement).toBe(passes)
      // Focus by script only: the section is not in the Tab order and shows no ring.
      await expect([passes.tabIndex, passes.style.outline]).toEqual([-1, 'none'])
      await userEvent.click(first)
      await waitFor(() => expect(Math.abs(box(canvasElement.querySelector('#memberships') as HTMLElement).top)).toBeLessThan(1))
      await expect(window.location.hash).toBe('#memberships')
    } finally {
      // The test runner's own address is left as it was.
      window.history.replaceState(null, '', before || window.location.pathname + window.location.search)
      window.scrollTo(0, 0)
    }
  },
}

/** A later PageHeader on a page: its title is an h2 (the page has one h1). With no buttons and no intro there is only the title. */
export const TitleOnly: Story = {
  name: 'Title only, as a second header',
  globals: DESKTOP,
  args: { intro: [], buttons: [], headingLevel: 2 },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 2, name: 'Header' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-page-header="intro"]')).toBeNull()
    await expect(canvas.queryByRole('link')).toBeNull()
  },
}

/** No title: in Type=split the intro keeps its place in the right half. */
export const NoTitle: Story = {
  name: 'No title',
  globals: DESKTOP,
  args: { title: null },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.queryByRole('heading')).toBeNull()
    await expect(near(box(canvasElement.querySelector('[data-module-text]') as HTMLElement).left)).toBe(724)
  },
}

/** WQ81: a module with a theme carries it on its section, and stands on that theme's Surface/Primary. WQ83: its Section ID is the section's id. */
export const ThemeAndSectionId: Story = {
  name: 'Theme=Mud, with a Section ID',
  globals: DESKTOP,
  args: { theme: 'mud', sectionId: 'top' },
  play: async ({ canvasElement }) => {
    const { section, title } = parts(canvasElement)
    await expect([section.dataset.theme, section.id, section.hasAttribute('data-page-themed')]).toEqual(['mud', 'top', true])
    await expect(getComputedStyle(section).backgroundColor).toBe('rgb(110, 98, 88)')
    await expect(getComputedStyle(title).color).toBe('rgb(255, 255, 255)')
  },
}

/** Our Story's words (Figma 1483:5646), under which the large image stands. */
const STORY_INTRO = paragraphs(
  'The Paddock Wellness Club was born from a simple idea: to create a space where people can escape the pace of everyday life, reconnect with nature and take a little time for themselves.',
  'Our story begins on our family farm, nestled in the hills above Hebden Bridge. The farm has been in our family since the 1940s, with generations dedicated to working the land, raising livestock and breeding Welsh ponies for over 50 years.',
)

/** The large image and its small one (W95, WQ269), each with its own words, so a story can tell them apart. */
const WITH_LARGE_IMAGE = {
  title: 'Our Story',
  intro: STORY_INTRO,
  layout: 'stacked' as const,
  buttons: [],
  largeMedia: { picture: { desktop: sampleMedia(600, 400).picture.desktop, mobile: sampleMedia(400, 500).picture.mobile, alt: 'The farm' }, video: null },
  smallMedia: sampleMedia(400, 500, 'Henry'),
  reducedMotion: true,
}

const mediaIn = (canvasElement: HTMLElement) => {
  const { section } = parts(canvasElement)
  return {
    section,
    large: section.querySelector('[data-page-header="large"] [data-module-media]') as HTMLElement,
    small: section.querySelector('[data-page-header="small"] [data-module-media]') as HTMLElement | null,
  }
}

const placeOf = (element: Element) => [near(box(element).left), near(box(element).width), near(box(element).height)]

/**
 * Our Story's top (1483:5646), one module: the stacked header and, under it, the large image (ArticleImage,
 * Device=desktop, Big=yes) from the window's edge, 1011 by 674; the small one 228 by 285 from the grid's 20th column
 * (1137), 289px down. The section ends at the large image's foot.
 */
export const DesktopLargeImage: Story = {
  name: 'Device=desktop, with a large image',
  globals: DESKTOP,
  args: WITH_LARGE_IMAGE,
  play: async ({ canvas, canvasElement }) => {
    const { section, large, small } = mediaIn(canvasElement)
    const { title, text } = parts(canvasElement)
    await fontsIn(title, text)
    await expect(placeOf(large)).toEqual([0, 1011, 674])
    await expect([...placeOf(small!), near(box(small!).top - box(section).top)]).toEqual([1137, 228, 285, 289])
    await expect([near(box(text).left), near(box(text).width), near(box(title).top - box(section).top), near(box(section).bottom - box(large).bottom)]).toEqual([75, 732, 240, 0])
    await expect(near(box(large).top - box(text).bottom)).toBe(216)
    await expect([canvas.getByRole('img', { name: 'The farm' }), canvas.getByRole('img', { name: 'Henry' })]).toEqual([large.querySelector('img'), small!.querySelector('img')])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopLargeImageDark: Story = { ...inDark(DesktopLargeImage), name: 'Device=desktop, with a large image (Dark)' }

/** Our Story (mobile) (1340:37401): under the words the small one, 236 by 295 to the window's right edge, and 80px under it the large one, the window's whole width, 4 by 5. */
export const MobileLargeImage: Story = {
  name: 'Device=mobile, with a large image',
  globals: MOBILE,
  args: WITH_LARGE_IMAGE,
  play: async ({ canvasElement }) => {
    const { section, large, small } = mediaIn(canvasElement)
    const { title, text } = parts(canvasElement)
    await fontsIn(title, text)
    await expect([placeOf(small!), placeOf(large)]).toEqual([[154, 236, 295], [0, 390, 487.5]])
    await expect([near(box(small!).top - box(text).bottom), near(box(large).top - box(small!).bottom), near(box(section).bottom - box(large).bottom)]).toEqual([160, 80, 0])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const MobileLargeImageDark: Story = { ...inDark(MobileLargeImage), name: 'Device=mobile, with a large image (Dark)' }

/**
 * WQ269: the small one stays 289px under the window's top while the words go and the large image scrolls past, until
 * the large image's foot has come up to its own; then it goes with it, never over the next module.
 */
export const TheSmallOneSticks: Story = {
  name: 'The small picture sticks to the large one’s foot',
  globals: DESKTOP,
  args: WITH_LARGE_IMAGE,
  render: (args) => (
    <>
      <PageHeader {...args} />
      <div data-next="" className="h-[1400px]" />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { large, small } = mediaIn(canvasElement)
    await document.fonts.ready
    const scrollLargeTo = async (bottom: number) => {
      window.scrollTo(0, window.scrollY + box(large).bottom - bottom)
      await waitFor(() => expect(Math.abs(box(large).bottom - bottom)).toBeLessThan(1))
    }
    try {
      await expect(near(box(small!).top)).toBe(289)
      // Beside the large image, whose foot is still below its own (289 + 285 = 574).
      await scrollLargeTo(800)
      await expect(near(box(small!).top)).toBe(289)
      await scrollLargeTo(580)
      await expect(near(box(small!).top)).toBe(289)
      await scrollLargeTo(400)
      await expect([Math.round(box(small!).bottom), Math.round(box(canvasElement.querySelector('[data-next]')!).top)]).toEqual([400, 400])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** With the large image alone the words keep their own column, and nothing sticks. */
export const LargeImageOnly: Story = {
  name: 'With a large image and no small one',
  globals: DESKTOP,
  args: { ...WITH_LARGE_IMAGE, smallMedia: null },
  play: async ({ canvasElement }) => {
    const { large, small } = mediaIn(canvasElement)
    await expect([small, ...placeOf(large), near(box(parts(canvasElement).text).width)]).toEqual([null, 0, 1011, 674, 732])
  },
}
