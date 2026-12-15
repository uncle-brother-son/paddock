import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useEffect, useState } from 'react'
import { expect, userEvent, waitFor } from 'storybook/test'

import { Header } from '@/components/frame/Header'
import { HeaderLogo } from '@/components/frame/HeaderLogo'
import { SAMPLE_FRAME } from '@/components/frame/sample-content'
import type { HeroMediaButton } from '@/lib/modules/hero-media'
import type { SectionTheme } from '@/lib/modules/section'
import type { ScreenVideo } from '@/lib/sanity/media'

import { HeroMedia } from './HeroMedia'
import { PageHeader } from './PageHeader'
import { recordSampleVideo, SAMPLE_PICTURE } from './sample-media'
import { SectionSpacer } from './SectionSpacer'
import { fontsIn, near, SAMPLE_BUTTON, SAMPLE_TEXT } from './story-parts'
import { TextBlock } from './TextBlock'

// W93b (WQ236, Wayne, 9 Dec): wherever a HeroMedia is on a page, what follows it slides up over it. The hero scrolls
// as any section until its bottom edge reaches the window's bottom (one shorter than the window: until its top
// reaches the window's top), then holds still, unchanged, while the next module comes up over it. The video's
// buttons ride 16px above that module; the hero's own button stays where it is and is covered with the picture. Once
// the hero is wholly covered its video pauses. A hero with no module after it just scrolls.
//
// Each story is a page as the site draws one (the page's element, main, the footer), with a hero in one place on it.
// Nothing here is a number typed for one width: every place is worked out from the window and the hero as they are,
// so each story is true at a phone's width and a wide desktop's too.

const BOOK: HeroMediaButton = { text: 'Book Your Experience', href: '/book' }

type StoryArgs = {
  /** Where the hero is among the page's modules. */
  place: 'first' | 'middle' | 'last'
  /** The theme of the module straight after the hero (none is the page's own, Light). */
  next: SectionTheme | null
  /** Only a SectionSpacer follows the hero, then the footer. */
  little: boolean
  /** The site's header over the page. */
  header: boolean
  /** As on a touch screen: the hero's button always at its resting place. */
  touch: boolean
  /** As for a visitor who asked for less motion. */
  still?: boolean
}

/** One film for every screen, with sound, once it has been made (a second or so). */
function useSampleFilm(): ScreenVideo | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let wanted = true
    void recordSampleVideo().then((made) => {
      if (wanted) setUrl(made)
    })
    return () => {
      wanted = false
    }
  }, [])
  return url ? { url, phoneUrl: null, description: 'A sample video', captionsUrl: null, hasSound: true } : null
}

function SamplePage({ place, next, little, header, touch, still = false }: StoryArgs) {
  const film = useSampleFilm()
  if (!film) return <p className="p-16 text-copy-14">Making a sample video…</p>
  const hero = <HeroMedia picture={{ ...SAMPLE_PICTURE, alt: film.description }} video={film} button={BOOK} reducedMotion={still} touch={touch} priority={place === 'first'} />
  const before = (
    <>
      <PageHeader title="Exclusive Hire" intro={SAMPLE_TEXT} layout="split" buttons={[]} theme={null} sectionId={null} />
      <TextBlock heading="Before the hero" text={SAMPLE_TEXT} button={null} align="left" theme={null} sectionId={null} />
    </>
  )
  const after = little ? (
    <SectionSpacer theme={next} />
  ) : (
    <>
      <TextBlock heading="After the hero" text={SAMPLE_TEXT} button={SAMPLE_BUTTON} align="left" theme={next} sectionId={null} />
      <TextBlock heading="Then a module in Mud" text={SAMPLE_TEXT} button={null} align="right" theme="mud" sectionId={null} />
      <SectionSpacer theme={null} />
      <TextBlock heading="And one more" text={SAMPLE_TEXT} button={null} align="center" theme={null} sectionId={null} />
      <TextBlock heading="The page's last module" text={SAMPLE_TEXT} button={null} align="left" theme={null} sectionId={null} />
    </>
  )
  return (
    <>
      {header ? <Header logo={<HeaderLogo animated={false} />} menuLinks={SAMPLE_FRAME.menuLinks} /> : null}
      {/* As on the site: the page's own element, which holds main and the footer and has the page's background. */}
      <div data-page-transition="" className="flex flex-col bg-surface-primary">
        <main id="main" data-behind-popups="" className="flex flex-1 flex-col">
          {place === 'first' ? null : before}
          {hero}
          {place === 'last' ? null : after}
        </main>
        <footer data-behind-popups="" className="h-[1200px] bg-surface-primary p-16">
          <p className="text-copy-14 text-text-primary">The footer</p>
        </footer>
      </div>
    </>
  )
}

const meta = {
  title: 'Modules/Content/HeroMedia under the next module',
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { place: 'first', next: null, little: false, header: false, touch: false },
  render: (args) => <SamplePage {...args} />,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<StoryArgs>

export default meta
type Story = StoryObj<typeof meta>

const LIGHT = 'rgb(241, 238, 227)'
const MUD = 'rgb(110, 98, 88)'

/**
 * The page's parts, once the sample video has been made (a hero further down the page does not play until it is on
 * screen). `stage` is the picture's held layer; the video's and the button's are held alike.
 */
const pageIn = async (canvasElement: HTMLElement) => {
  await waitFor(() => expect(canvasElement.querySelector('[data-module="hero"] video')).not.toBeNull(), { timeout: 10_000 })
  // The words above the hero are in the site's fonts before its place on the page is measured: in a stand-in font
  // they wrap differently, and the hero would move once the real one arrived.
  await fontsIn(...canvasElement.querySelectorAll('main h1, main h2, main p'))
  const hero = canvasElement.querySelector('[data-module="hero"]') as HTMLElement
  return {
    hero,
    stages: [...hero.querySelectorAll<HTMLElement>('[data-hero-stage]')],
    stage: hero.querySelector('[data-hero-stage]') as HTMLElement,
    tracks: [...hero.querySelectorAll<HTMLElement>('[data-hero-track]')],
    controls: hero.querySelector('[data-hero-controls]') as HTMLElement,
    video: hero.querySelector('video') as HTMLVideoElement,
    button: hero.querySelector('[data-hero-button]') as HTMLElement,
    link: hero.querySelector('a') as HTMLAnchorElement,
    next: hero.nextElementSibling as HTMLElement | null,
    footer: canvasElement.querySelector('footer') as HTMLElement,
  }
}

const boxOf = (element: Element) => element.getBoundingClientRect()

/** The next frame the browser draws. */
const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))

/** The window scrolled to a place on the page, and drawn there. */
const scrollTo = async (top: number) => {
  window.scrollTo(0, Math.round(top))
  await waitFor(() => expect(Math.round(window.scrollY)).toBe(Math.round(top)))
  await nextFrame()
}

/**
 * Where the hero is and where it holds, from the window and the hero as they are: `top` is the hero's place on the
 * page, `height` its height, `at` where its top edge is in the window while it holds (0, or above the window by as
 * much as the hero is taller than it), and `from` how far the page is scrolled when the hold begins.
 */
const holdOf = (hero: HTMLElement) => {
  const box = boxOf(hero)
  const top = box.top + window.scrollY
  const at = Math.min(0, window.innerHeight - box.height)
  return { top, height: box.height, at, from: top - at }
}

/** What is drawn at a point of the window, as a press there would find it. */
const under = (x: number, y: number) => document.elementFromPoint(x, y)

/** The hero is drawn as it always is: nothing dims it, moves it inside itself or scales it. */
const unchanged = (stage: HTMLElement) => {
  const style = getComputedStyle(stage)
  return [style.opacity, style.filter, style.transform, style.translate, style.scale]
}
const AS_DRAWN = ['1', 'none', 'none', 'none', 'none']

/** The three places every story looks at: before the next module arrives, with it part of the way up, and with the hero covered. */
async function slidesOver(canvasElement: HTMLElement) {
  const { hero, stages, stage, tracks, controls, video, button, next } = await pageIn(canvasElement)
  if (!next) throw new Error('This story needs a module after the hero.')
  const hold = holdOf(hero)
  // Every held layer has twice the hero's height to hold in, and is as large as the hero.
  for (const track of tracks) await expect(near(boxOf(track).height)).toBe(near(hold.height * 2))
  for (const one of stages) await expect([near(boxOf(one).width), near(boxOf(one).height)]).toEqual([near(boxOf(hero).width), near(hold.height)])
  // What follows is drawn over the hero and paints: a module with no theme in the page's surface.
  await expect(getComputedStyle(next).position).toBe('relative')
  await expect(getComputedStyle(next).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')

  // Before: the hero is where the page has it, and the video's buttons are 16px from its bottom right.
  await scrollTo(Math.max(0, hold.from - 120))
  await expect(near(boxOf(stage).top)).toBe(near(boxOf(hero).top))
  await expect([near(boxOf(hero).right - boxOf(controls).right), near(boxOf(hero).bottom - boxOf(controls).bottom)]).toEqual([16, 16])
  await waitFor(() => expect(controls.querySelector('[aria-label="Pause video"]')).not.toBeNull(), { timeout: 10_000 })
  await expect(video.paused).toBe(false)

  // Part covered: the hero holds where it was when its bottom edge reached the window's bottom (or its top the
  // window's top), and the next module is part of the way up it.
  const part = Math.round(hold.height * 0.4)
  await scrollTo(hold.from + part)
  for (const one of stages) await expect([near(boxOf(one).top), near(boxOf(one).height)]).toEqual([near(hold.at), near(hold.height)])
  await expect(near(boxOf(next).top)).toBe(near(hold.top + hold.height - window.scrollY))
  await expect(boxOf(next).top).toBeLessThan(boxOf(stage).bottom - part + 1)
  await expect(unchanged(stage)).toEqual(AS_DRAWN)
  // The video's buttons ride 16px above the module coming up, 16px from the right, and can be pressed there.
  await expect([near(boxOf(hero).right - boxOf(controls).right), near(boxOf(next).top - boxOf(controls).bottom)]).toEqual([16, 16])
  const pause = controls.querySelector('[aria-label="Pause video"]') as HTMLElement
  const [pauseX, pauseY] = [boxOf(pause).left + boxOf(pause).width / 2, boxOf(pause).top + boxOf(pause).height / 2]
  await expect(pause.contains(under(pauseX, pauseY))).toBe(true)
  // The hero's own button has not moved: 120px above the hero's bottom edge, which the next module now covers.
  await expect(near(boxOf(stage).bottom - boxOf(button).bottom)).toBe(120)
  await expect(boxOf(button).top).toBeGreaterThan(boxOf(next).top)
  const [buttonX, buttonY] = [boxOf(button).left + boxOf(button).width / 2, boxOf(button).top + boxOf(button).height / 2]
  // A press where the hero is covered goes to what covers it; where it still shows, to the hero.
  await expect(next.contains(under(buttonX, buttonY))).toBe(true)
  const shows = Math.max(boxOf(stage).top, 0)
  await expect(hero.contains(under(buttonX, (shows + boxOf(next).top) / 2))).toBe(true)
  await expect(video.paused).toBe(false)

  // Further up, and nothing of the hero has moved.
  await scrollTo(hold.from + part + 150)
  await expect(near(boxOf(stage).top)).toBe(near(hold.at))
  await expect(near(boxOf(next).top - boxOf(controls).bottom)).toBe(16)

  // Fully covered: the next module's top edge is at the window's top, or above it. The video pauses.
  await scrollTo(hold.top + hold.height + 8)
  await expect(boxOf(next).top).toBeLessThanOrEqual(0)
  for (const y of [1, Math.round(window.innerHeight / 2), window.innerHeight - 1]) await expect(hero.contains(under(window.innerWidth / 2, y))).toBe(false)
  await waitFor(() => expect(video.paused).toBe(true))

  // Back to where it shows: it plays again.
  await scrollTo(hold.from + part)
  await waitFor(() => expect(video.paused).toBe(false))
  await expect(near(boxOf(stage).top)).toBe(near(hold.at))
}

/**
 * A hero first on the page, under the site's header. Scroll down: the hero stays where it is and the module after it
 * comes up over it, with the video's buttons 16px above its edge. The module has no theme, so it is painted in the
 * page's own surface: nothing of the hero shows through it. The header's words follow what is under them: the hero's
 * Dark, then the module's Light.
 */
export const FirstOnThePage: Story = {
  name: 'First on the page',
  args: { place: 'first', header: true },
  play: async ({ canvasElement }) => {
    try {
      const { hero, next } = await pageIn(canvasElement)
      const header = canvasElement.querySelector('header') as HTMLElement
      await expect(getComputedStyle(next!).backgroundColor).toBe(LIGHT)
      await waitFor(() => expect(header.dataset.theme).toBe('dark'))
      await slidesOver(canvasElement)
      // The hero is still a layer of its own, under the header.
      await expect(getComputedStyle(hero).isolation).toBe('isolate')
      // With the next module under the header, the header is in that module's mode.
      await scrollTo(holdOf(hero).top + holdOf(hero).height + 8)
      await waitFor(() => expect(header.dataset.theme).toBe('light'))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * A hero in the middle of a page. What is above it scrolls as it always has; the hero comes up the window as any
 * section, holds once it is all in the window, and the module after it (here one in Mud, on its own surface) comes
 * up over it. Tab to the hero's button while it is covered: the page goes back to where the whole hero shows.
 */
export const InTheMiddleOfThePage: Story = {
  name: 'In the middle of the page',
  args: { place: 'middle', next: 'mud' },
  play: async ({ canvasElement }) => {
    try {
      const { hero, stage, link, next, controls } = await pageIn(canvasElement)
      await expect(getComputedStyle(next!).backgroundColor).toBe(MUD)
      const hold = holdOf(hero)
      // On its way up the window, before it holds, the hero is where the page has it.
      for (const back of [600, 300, 1]) {
        await scrollTo(hold.from - back)
        await expect(near(boxOf(stage).top)).toBe(near(boxOf(hero).top))
      }
      await slidesOver(canvasElement)

      // The keyboard: the button is covered (the next module is past it). Focus reaches it and the page goes back,
      // at once, to where the hero shows whole.
      await scrollTo(hold.from + Math.round(hold.height * 0.6))
      await expect(boxOf(next!).top).toBeLessThan(boxOf(link).top)
      const pause = controls.querySelector('[aria-label="Pause video"]') as HTMLElement
      pause.focus({ preventScroll: true })
      await userEvent.tab()
      await expect(link).toHaveFocus()
      // (To the pixel the browser scrolls to: the hero's place on the page need not be a whole number.)
      await waitFor(() => expect(Math.abs(window.scrollY - hold.from)).toBeLessThan(1))
      await expect(Math.abs(boxOf(next!).top - boxOf(stage).bottom)).toBeLessThan(1)
      await expect(link.contains(under(boxOf(link).left + boxOf(link).width / 2, boxOf(link).top + boxOf(link).height / 2))).toBe(true)
      // Not covered, it is left where it is: with the next module 80px up the hero, the button (120px up) still shows.
      await userEvent.tab({ shift: true })
      await scrollTo(hold.from + 80)
      const left = window.scrollY
      await userEvent.tab()
      await expect(link).toHaveFocus()
      await nextFrame()
      await expect(window.scrollY).toBe(left)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** The same on a phone: a hero 9 by 16, shorter than the window, with the button always there. */
export const InTheMiddleOfThePageOnAPhone: Story = {
  name: 'In the middle of the page, on a phone',
  args: { place: 'middle', touch: true },
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvasElement }) => {
    try {
      await expect(window.innerWidth).toBe(390)
      await slidesOver(canvasElement)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * A hero with no module after it just scrolls: it has no room to hold in, so it is always where the page has it, its
 * video's buttons 16px from its bottom right, and the footer follows it up the window. Its video pauses once it has
 * left the window, as it always did.
 */
export const LastOnThePage: Story = {
  name: 'Last on the page',
  args: { place: 'last' },
  play: async ({ canvasElement }) => {
    try {
      const { hero, stages, tracks, controls, video, next, footer } = await pageIn(canvasElement)
      await expect(next).toBeNull()
      const hold = holdOf(hero)
      for (const track of tracks) await expect(near(boxOf(track).height)).toBe(near(hold.height))
      for (const back of [200, 0, -200, -Math.round(hold.height * 0.6)]) {
        await scrollTo(hold.from - back)
        for (const one of stages) await expect([near(boxOf(one).top), near(boxOf(one).height)]).toEqual([near(boxOf(hero).top), near(hold.height)])
        await expect([near(boxOf(hero).right - boxOf(controls).right), near(boxOf(hero).bottom - boxOf(controls).bottom)]).toEqual([16, 16])
        await expect(near(boxOf(footer).top)).toBe(near(boxOf(hero).bottom))
      }
      await waitFor(() => expect(controls.querySelector('[aria-label="Pause video"]')).not.toBeNull(), { timeout: 10_000 })
      await expect(video.paused).toBe(false)
      await scrollTo(hold.top + hold.height + 8)
      await waitFor(() => expect(video.paused).toBe(true))
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * With reduced motion a hero does not hold, though a module follows it (W99): it is always where the page has it, the
 * module after it straight after its bottom edge, and the two go up the window together.
 */
export const ReducedMotion: Story = {
  name: 'Reduced motion: it scrolls away',
  args: { place: 'middle', still: true },
  play: async ({ canvasElement }) => {
    try {
      // The video waits for its play button, so it is the picture that says the page is ready.
      await waitFor(() => expect(canvasElement.querySelector('[data-hero-stage]')).not.toBeNull(), { timeout: 10_000 })
      await fontsIn(...canvasElement.querySelectorAll('main h1, main h2, main p'))
      const hero = canvasElement.querySelector('[data-module="hero"]') as HTMLElement
      const stages = [...hero.querySelectorAll<HTMLElement>('[data-hero-stage]')]
      const next = hero.nextElementSibling as HTMLElement
      const hold = holdOf(hero)
      // Before it would have held, as it would have begun to, and part of the way through: never anywhere but its place.
      for (const on of [-200, 0, 100, Math.round(hold.height * 0.4), Math.round(hold.height * 0.8)]) {
        await scrollTo(hold.from + on)
        for (const one of stages) await expect([near(boxOf(one).top), near(boxOf(one).height)]).toEqual([near(boxOf(hero).top), near(hold.height)])
        await expect(near(boxOf(hero).top)).toBe(near(hold.top - window.scrollY))
        await expect(near(boxOf(next).top)).toBe(near(boxOf(hero).bottom))
      }
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * A hero with little after it: one SectionSpacer, then the footer. The spacer comes up over the hero, and the footer
 * after it, which is drawn over the hero too. The room the hero holds in reaches down behind the footer, and adds
 * nothing to the page's height.
 */
export const WithLittleAfterIt: Story = {
  name: 'With little after it',
  args: { place: 'middle', little: true },
  play: async ({ canvasElement }) => {
    try {
      const { hero, stage, controls, video, next, footer } = await pageIn(canvasElement)
      const hold = holdOf(hero)
      await expect(next!.dataset.module).toBe('section-spacer')
      await expect(getComputedStyle(footer).position).toBe('relative')
      // The page ends where the footer does.
      await expect(Math.round(document.documentElement.scrollHeight)).toBe(Math.round(boxOf(footer).bottom + window.scrollY))
      await scrollTo(hold.from - 120)
      await waitFor(() => expect(controls.querySelector('[aria-label="Pause video"]')).not.toBeNull(), { timeout: 10_000 })
      // Half covered: the hero holds, the spacer is half way up it with the video's buttons 16px above it, and the
      // footer is next, over the hero.
      await scrollTo(hold.from + Math.round(hold.height / 2))
      await expect(near(boxOf(stage).top)).toBe(near(hold.at))
      await expect(near(boxOf(next!).top - boxOf(controls).bottom)).toBe(16)
      await expect(near(boxOf(footer).top)).toBe(near(boxOf(next!).bottom))
      await expect(boxOf(footer).top).toBeLessThan(boxOf(stage).bottom)
      await expect(footer.contains(under(window.innerWidth / 2, boxOf(footer).top + 60))).toBe(true)
      await expect(video.paused).toBe(false)
      await scrollTo(hold.top + hold.height + 8)
      await waitFor(() => expect(video.paused).toBe(true))
      for (const y of [1, Math.round(window.innerHeight / 2), window.innerHeight - 1]) await expect(hero.contains(under(window.innerWidth / 2, y))).toBe(false)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/**
 * A hero taller than the window (a wide screen with a short window: 1920 by 900, where the hero is 1080 tall). It
 * scrolls until its bottom edge is at the window's bottom, so all of it has been seen, and holds there, its top
 * above the window, while the next module comes up over it.
 */
export const TallerThanTheWindow: Story = {
  name: 'Taller than the window',
  args: { place: 'first' },
  parameters: { viewport: { options: { wideShort: { name: 'Wide and short 1920 by 900', styles: { width: '1920px', height: '900px' }, type: 'desktop' } } } },
  globals: { viewport: { value: 'wideShort', isRotated: false } },
  play: async ({ canvasElement }) => {
    try {
      await expect([window.innerWidth, window.innerHeight]).toEqual([1920, 900])
      const { hero, stage } = await pageIn(canvasElement)
      const hold = holdOf(hero)
      await expect([hold.height, hold.at, hold.from]).toEqual([1080, -180, 180])
      // It scrolls with the page until its bottom edge reaches the window's bottom...
      for (const top of [0, 90, 180]) {
        await scrollTo(top)
        await expect(near(boxOf(stage).top)).toBe(0 - top)
      }
      await expect(near(boxOf(stage).bottom)).toBe(900)
      // ...and holds there.
      await scrollTo(400)
      await expect([near(boxOf(stage).top), near(boxOf(stage).bottom)]).toEqual([-180, 900])
      await slidesOver(canvasElement)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}
