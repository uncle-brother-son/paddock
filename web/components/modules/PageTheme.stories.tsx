import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { Header } from '@/components/frame/Header'
import { HeaderLogo } from '@/components/frame/HeaderLogo'
import { SAMPLE_FRAME } from '@/components/frame/sample-content'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { SectionTheme } from '@/lib/modules/section'

import { AccordionList } from './content/AccordionList'
import { BackgroundScroll } from './content/BackgroundScroll'
import { Facilities } from './content/Facilities'
import { HeroMedia } from './content/HeroMedia'
import { PageHeader } from './content/PageHeader'
import { COUNTRYSIDE, FACILITY_ROWS, MORE_THAN_A_SAUNA } from './content/sample-experience'
import { SAMPLE_PICTURE } from './content/sample-media'
import { SectionSpacer } from './content/SectionSpacer'
import { fontsIn, MOBILE, SAMPLE_BUTTON, SAMPLE_TEXT } from './content/story-parts'
import { TextBlock } from './content/TextBlock'
import { TextList } from './content/TextList'
import { PageTheme } from './PageTheme'

// W80 (WQ87, Wayne, 27 Nov) and W99 (WQ299, Wayne, 15 Dec): as the top edge of a section in another theme goes from 75%
// down the window to 25%, the whole page (its background, its words, the header) is blended to that theme in step with
// the scroll, and back the same way. Here a page as Memberships & Passes is: a header, then a run of three modules on
// one theme, then a module with none.

type StoryArgs = {
  /** The theme of the run of modules in the middle of the page. */
  run: Exclude<SectionTheme, 'light'>
  /** `run`: three modules in the theme. `short`: one 120px spacer in it, then modules in Dark. `experience`: The Experience's end, Facilities in Light, then Background Scroll and a Text and List in Dark. */
  middle: 'run' | 'short' | 'experience'
  /** A HeroMedia after the run, which is Dark by itself and takes no part. */
  hero: boolean
  /** As for a visitor who asked for less motion. */
  reducedMotion: boolean
}

const ANSWER = [{ _type: 'block' as const, _key: 'a', style: 'normal' as const, listItem: null, level: null, children: [{ _type: 'span' as const, _key: 's', text: 'An answer.', marks: [] }], markDefs: [] }]

function SamplePage({ run, middle, hero, reducedMotion }: StoryArgs) {
  return (
    <>
      <OverlayTexture />
      <Header variant="global" logo={<HeaderLogo animated />} menuLinks={SAMPLE_FRAME.menuLinks} />
      {/* As on the site: the page's own element, which holds main and the footer and has the page's background. */}
      <div data-page-transition="" className="bg-surface-primary">
        <main id="main" data-behind-popups="">
          <PageHeader title="Memberships & Passes" intro={SAMPLE_TEXT} layout="split" buttons={[]} theme={null} sectionId={null} />
          <TextBlock heading="Before the run" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme={null} sectionId={null} />
          <TextBlock heading="And just before it" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme={null} sectionId={null} />
          {middle === 'run' ? (
            <>
              <TextBlock heading="Session Passes" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme={run} sectionId="passes" />
              <AccordionList heading="Session Pass FAQs" padding={false} items={[{ key: 'q', question: 'One', answer: ANSWER }]} theme={run} sectionId={null} />
              <SectionSpacer theme={run} />
            </>
          ) : null}
          {middle === 'short' ? (
            <>
              <SectionSpacer theme={run} />
              <TextBlock heading="Dark straight after" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme="dark" sectionId={null} />
              <SectionSpacer theme="dark" />
              <TextBlock heading="And more of it" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme="dark" sectionId={null} />
            </>
          ) : null}
          {middle === 'experience' ? (
            <>
              <Facilities rows={FACILITY_ROWS} theme={null} sectionId={null} />
              <BackgroundScroll background={{ picture: SAMPLE_PICTURE, video: null }} {...COUNTRYSIDE} theme="dark" sectionId={null} reducedMotion={false} />
              <TextList {...MORE_THAN_A_SAUNA} orientation="left" theme="dark" sectionId={null} />
            </>
          ) : null}
          {hero ? <HeroMedia picture={SAMPLE_PICTURE} video={null} button={null} reducedMotion /> : null}
          <TextBlock heading="Book Your Experience today" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="center" theme={null} sectionId={null} />
          <PageTheme reducedMotion={reducedMotion} />
        </main>
        <footer className="h-[600px] p-16">
          <p className="text-copy-14 text-text-primary">The footer</p>
        </footer>
      </div>
    </>
  )
}

const meta = {
  title: 'Frame/Page theme',
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { run: 'mud', middle: 'run', hero: false, reducedMotion: false },
  render: (args) => <SamplePage {...args} />,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<StoryArgs>

export default meta
type Story = StoryObj<typeof meta>

type Rgb = [number, number, number]
const COLOURS: Record<SectionTheme, Rgb> = { light: [241, 238, 227], mud: [110, 98, 88], fjord: [167, 187, 200], dark: [25, 48, 40] }
const WORDS: Record<SectionTheme, Rgb> = { light: [34, 34, 34], mud: [255, 255, 255], fjord: [34, 34, 34], dark: [241, 238, 227] }

/** A colour as the browser gives it: `rgb(…)`, or `color(srgb …)` when it has mixed it. */
const rgbOf = (colour: string): Rgb => {
  const parts = (colour.match(/[\d.]+(e-?\d+)?/g) ?? []).map(Number)
  return (colour.startsWith('color(') ? parts.map((part) => part * 255) : parts).slice(0, 3) as Rgb
}
const mixed = (from: Rgb, to: Rgb, amount: number) => from.map((part, index) => part + (to[index]! - part) * amount) as Rgb

/** The most any of red, green and blue is out by (a window is scrolled to whole pixels, so a little always is). */
const apart = (one: Rgb, other: Rgb) => Math.max(...one.map((part, index) => Math.abs(part - other[index]!)))

const frames = async (count: number) => {
  for (let drawn = 0; drawn < count; drawn += 1) await new Promise((done) => requestAnimationFrame(done))
}

/** The accessibility check comes straight after a story: by then the page is drawn at its top again, in one theme whole. */
const backToTop = async () => {
  window.scrollTo(0, 0)
  await frames(3)
}

const partsOf = async (canvasElement: HTMLElement) => {
  await fontsIn(...canvasElement.querySelectorAll('main h1, main h2, main p'))
  const page = canvasElement.querySelector('[data-page-transition]') as HTMLElement
  await waitFor(() => expect(page.hasAttribute('data-page-theme')).toBe(true))
  await frames(3)
  return {
    page,
    header: canvasElement.querySelector('header') as HTMLElement,
    themed: [...canvasElement.querySelectorAll<HTMLElement>('[data-page-themed]')],
    title: canvasElement.querySelector('h1') as HTMLElement,
    footer: canvasElement.querySelector('footer') as HTMLElement,
    hero: canvasElement.querySelector('[data-module="hero"]') as HTMLElement | null,
  }
}
type Parts = Awaited<ReturnType<typeof partsOf>>

/** Scrolls the page until the top edge of `section` is this far down the window (0.75: three quarters), and lets it be drawn. */
const bringTop = async (section: HTMLElement, down: number) => {
  window.scrollTo(0, Math.round(window.scrollY + section.getBoundingClientRect().top - window.innerHeight * down))
  await frames(2)
  await expect(Math.abs(section.getBoundingClientRect().top - window.innerHeight * down)).toBeLessThanOrEqual(1)
}

/** The page's background and the sections that follow it are this much of the way from one theme to another, and the page's words and the header's this much (`wordsAmount`: they go over the middle fifth). */
const pageIsBetween = async ({ page, header, themed, title }: Parts, from: SectionTheme, to: SectionTheme, amount: number, wordsAmount: number = amount) => {
  const [colour, words] = [mixed(COLOURS[from], COLOURS[to], amount), mixed(WORDS[from], WORDS[to], wordsAmount)]
  const looked: [string, string, Rgb, number][] = [
    ['the page', getComputedStyle(page).backgroundColor, colour, 1.5],
    ['its words', getComputedStyle(title).color, words, 3],
    ...themed.map((section): [string, string, Rgb, number] => [`the ${section.dataset.module}`, getComputedStyle(section).backgroundColor, colour, 1.5]),
    ['the header', getComputedStyle(header).color, words, 3],
  ]
  const wrong = looked.filter(([, seen, wanted, least]) => apart(rgbOf(seen), wanted) >= least).map(([what, seen, wanted]) => `${what} is ${seen}, not ${wanted.map(Math.round).join(' ')}`)
  await expect(wrong, `${from} to ${to}, ${amount}`).toEqual([])
}

/** Each place down the window the next section's top edge is looked at, how far the page has then gone to its theme, and how far its words have. */
const PLACES = [[0.9, 0, 0], [0.75, 0, 0], [0.625, 0.25, 0], [0.55, 0.4, 0], [0.525, 0.45, 0.25], [0.5, 0.5, 0.5], [0.45, 0.6, 1], [0.375, 0.75, 1], [0.25, 1, 1], [0.1, 1, 1]] as const

/**
 * The page opens Light. As the top edge of the run on Mud comes up from 75% down the window to 25%, the page goes from
 * Light to Mud with it: none of the way, a quarter, half, three quarters, all. Its words go over the middle fifth of that
 * (from 55% to 45%), so they are near the colour behind them for as short a way as can be. Scrolled back it goes back, the
 * same at each place. And it is the whole page: its background, the words of the module above the run, each module of the run
 * (one colour on screen) and the header.
 */
export const FollowsTheScroll: Story = {
  name: 'The page goes from one theme to the next in step with the scroll',
  play: async ({ canvasElement }) => {
    const parts = await partsOf(canvasElement)
    const { page, header, themed } = parts
    try {
      await expect(themed.map((section) => section.dataset.theme)).toEqual(['mud', 'mud', 'mud'])
      await pageIsBetween(parts, 'light', 'mud', 0)
      for (const [down, amount, words] of [...PLACES, ...[...PLACES].reverse().filter((_, index) => index % 2 === 0)]) {
        await bringTop(themed[0]!, down)
        await pageIsBetween(parts, 'light', 'mud', amount, words)
      }
      // The page is said to be in the theme of the section at the middle of the window, and the header with it.
      await bringTop(themed[0]!, 0.45)
      await waitFor(() => expect([page.dataset.theme, header.dataset.theme]).toEqual(['mud', 'mud']))
      await bringTop(themed[0]!, 0.55)
      await waitFor(() => expect([page.dataset.theme, header.dataset.theme]).toEqual(['light', 'light']))
    } finally {
      await backToTop()
    }
  },
}

/**
 * After the run the page goes back to Light the same way, and ends on it: at the same places once an answer has been opened
 * in the run, which moves everything after it down the page with no scroll.
 */
export const AndBackToLight: Story = {
  name: 'And back to Light after it, wherever it then is',
  play: async ({ canvas, canvasElement }) => {
    const parts = await partsOf(canvasElement)
    const { themed, footer } = parts
    try {
      const after = themed[2]!.nextElementSibling as HTMLElement
      const closed = themed[1]!.offsetHeight
      await userEvent.click(canvas.getByRole('button', { name: 'One' }))
      await waitFor(() => expect(themed[1]!.getAnimations({ subtree: true })).toHaveLength(0))
      await expect(themed[1]!.offsetHeight).toBeGreaterThan(closed + 10)
      for (const [down, amount, words] of PLACES) {
        await bringTop(after, down)
        await pageIsBetween(parts, 'mud', 'light', amount, words)
      }
      window.scrollTo(0, document.documentElement.scrollHeight)
      await frames(3)
      await expect(footer.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1)
      await pageIsBetween(parts, 'mud', 'light', 1)
    } finally {
      await backToTop()
    }
  },
}

/**
 * Stopped half way, it stays half way: nothing is timed. A button fades to its hover colour over the long duration, and
 * would fade after the page too, behind the scroll: while the page's colours move it doesn't, so it is where the page
 * is as soon as the frame is drawn, and its own fade is back once the page has stopped.
 */
export const StaysWhereItIsLeft: Story = {
  name: 'Stopped half way it stays half way, and nothing trails behind',
  play: async ({ canvas, canvasElement }) => {
    const parts = await partsOf(canvasElement)
    const { page, header, themed } = parts
    try {
      const onThePage = canvas.getAllByRole('link', { name: 'Label' })[0]!
      const onTheHeader = canvas.getByRole('button', { name: 'Menu' })
      const look = () => [page, onThePage, onTheHeader].flatMap((one) => [getComputedStyle(one).backgroundColor, getComputedStyle(one).color])
      const opened = look()
      const fade = getComputedStyle(onTheHeader).transitionProperty
      await expect(fade).toContain('background-color')

      await bringTop(themed[0]!, 0.5)
      const drawn = look()
      await expect(drawn).not.toEqual(opened)
      await pageIsBetween(parts, 'light', 'mud', 0.5)
      // Longer than any fade of the site's: the long duration, read from the page.
      const inMs = (time: string) => parseFloat(time) * (time.trim().endsWith('ms') ? 1 : 1000)
      const root = getComputedStyle(document.documentElement)
      await new Promise((done) => setTimeout(done, inMs(root.getPropertyValue('--duration-long')) + 100))
      await expect(look()).toEqual(drawn)
      await expect([page, header].map((one) => one.hasAttribute('data-page-blending'))).toEqual([false, false])
      await expect(getComputedStyle(onTheHeader).transitionProperty).toBe(fade)

      // The header keeps its slide away and back, over the short duration, and has no fade of its colours.
      const style = getComputedStyle(header)
      await expect(style.transitionProperty).toContain('translate')
      await expect(style.transitionProperty).not.toContain('color')
      await expect(Math.round(inMs(style.transitionDuration.split(',')[0]!))).toBe(inMs(root.getPropertyValue('--duration-short')))
      await expect(inMs(getComputedStyle(page).transitionDuration)).toBe(0)
    } finally {
      await backToTop()
    }
  },
}

/**
 * Two changes close together: one 120px section on Mud between Light and Dark. The first change ends, and the second
 * begins, with the middle of the short section at the middle of the window, where the page is Mud whole. No frame of
 * scrolling is a jump, and the page lands on Dark.
 */
export const AShortSection: Story = {
  name: 'Two changes close together',
  args: { middle: 'short' },
  play: async ({ canvasElement }) => {
    const parts = await partsOf(canvasElement)
    const { page, themed } = parts
    const [short, next] = [themed[0]!, themed[1]!]
    try {
      await expect(short.getBoundingClientRect().height).toBe(120)
      await bringTop(short, 0.75)
      await pageIsBetween(parts, 'light', 'mud', 0)
      await bringTop(short, 0.5 - 60 / window.innerHeight)
      await pageIsBetween(parts, 'light', 'mud', 1)
      await bringTop(next, 0.25)
      await pageIsBetween(parts, 'mud', 'dark', 1)

      await bringTop(short, 0.8)
      let before = rgbOf(getComputedStyle(page).backgroundColor)
      const jumps: string[] = []
      const from = window.scrollY
      for (let scroll = from; scroll < from + window.innerHeight * 0.75; scroll += 40) {
        window.scrollTo(0, scroll)
        await frames(2)
        const now = rgbOf(getComputedStyle(page).backgroundColor)
        // Light and Mud are 140 apart, over some 285px of scrolling: 40px is 20 of it.
        if (apart(now, before) > 24) jumps.push(`${apart(now, before)} at ${scroll - from}`)
        before = now
      }
      await expect(jumps).toEqual([])
      await pageIsBetween(parts, 'mud', 'dark', 1)
    } finally {
      await backToTop()
    }
  },
}

/** With reduced motion the whole theme changes at the middle of the window, at once, with nothing between the two. */
export const ReducedMotion: Story = {
  name: 'Reduced motion: at once, at the middle',
  args: { reducedMotion: true },
  play: async ({ canvasElement }) => {
    const parts = await partsOf(canvasElement)
    try {
      for (const [down, amount] of [[0.75, 0], [0.6, 0], [0.51, 0], [0.49, 1], [0.4, 1], [0.25, 1], [0.51, 0]] as const) {
        await bringTop(parts.themed[0]!, down)
        await pageIsBetween(parts, 'light', 'mud', amount)
      }
    } finally {
      await backToTop()
    }
  },
}

/**
 * The end of The Experience: Facilities, whose rows slide over each other, then Background Scroll and a Text Block on Dark. The page goes
 * to Dark as Background Scroll comes up, behind its picture, which is whole all the while; so when the picture starts to
 * go (WQ293) what is under it is Dark already. The rows, each on the page's own colour, go with the page.
 */
export const FacilitiesThenBackgroundScroll: Story = {
  name: 'Facilities, then Background Scroll',
  args: { middle: 'experience' },
  play: async ({ canvasElement }) => {
    const parts = await partsOf(canvasElement)
    // The header may be over the picture, which has a mode of its own (Dark): here the page alone is looked at.
    const pageAlone = { ...parts, header: parts.title }
    const background = canvasElement.querySelector('[data-background-scroll="background"]') as HTMLElement
    const section = parts.themed[0]!
    const rows = [...canvasElement.querySelectorAll<HTMLElement>('[data-facility]')]
    try {
      await expect([section.dataset.module, rows.length]).toEqual(['background-scroll', FACILITY_ROWS.length])
      for (const [down, amount, words] of PLACES) {
        await bringTop(section, down)
        await pageIsBetween(pageAlone, 'light', 'dark', amount, words)
        for (const row of rows) await expect(apart(rgbOf(getComputedStyle(row).backgroundColor), mixed(COLOURS.light, COLOURS.dark, amount))).toBeLessThan(1.5)
        await expect(getComputedStyle(background).opacity).toBe('1')
      }
      // Then the picture goes, and the page does not change again.
      window.scrollTo(0, Math.round(window.scrollY + section.getBoundingClientRect().bottom - window.innerHeight))
      await frames(3)
      await expect(Number(getComputedStyle(background).opacity)).toBeLessThan(0.01)
      await pageIsBetween(pageAlone, 'light', 'dark', 1)
    } finally {
      await backToTop()
    }
  },
}

/**
 * Any of the three other themes, here on a phone. And a HeroMedia takes no part: it is a picture with a mode of its own
 * (Dark, for the header and the buttons over it), so the page goes back to Light as it comes up.
 */
export const FjordAndAHero: Story = {
  name: 'Theme=Fjord on a phone; a HeroMedia takes no part',
  args: { run: 'fjord', hero: true },
  globals: MOBILE,
  play: async ({ canvasElement }) => {
    const parts = await partsOf(canvasElement)
    const { header, themed, hero } = parts
    try {
      for (const [down, amount, words] of PLACES) {
        await bringTop(themed[0]!, down)
        await pageIsBetween(parts, 'light', 'fjord', amount, words)
      }
      for (const [down, amount, words] of PLACES) {
        await bringTop(hero!, down)
        await pageIsBetween(parts, 'fjord', 'light', amount, words)
      }
      await expect([hero!.dataset.theme, hero!.hasAttribute('data-page-themed')]).toEqual(['dark', false])
      // Over the hero the header takes the hero's mode, not the page's.
      await bringTop(hero!, 0)
      await waitFor(() => expect(header.dataset.theme).toBe('dark'))
      await expect(apart(rgbOf(getComputedStyle(header).color), WORDS.dark)).toBeLessThan(1.5)
    } finally {
      await backToTop()
    }
  },
}
