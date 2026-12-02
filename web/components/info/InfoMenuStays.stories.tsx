import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { PageTransitionView } from '@/components/frame/PageTransition'
import { infoMenuEntries } from '@/lib/info/view'
import { INFO_MENU, INFO_PAGE, keepAcrossPages, leavePage, PAGE_IN, PAGE_KEEPS, PAGE_OUT } from '@/lib/motion/page-transition'
import { DURATION_LONG, DURATION_SHORT, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { InfoPageView } from './InfoPageView'
import { HEALTH_AND_SAFETY, LOST_AND_FOUND, NOT_MOVED_YET, PRIVACY, SAMPLE_INFO_MENU, TERMS } from './sample-info'

// W90c5 (WQ167): moving between two info pages keeps the menu still. From one info page to another (a menu link, a
// footer link; on the site Back and Forward too) only the title, the sub-heading, the date and the content take the
// page transition: the menu stays where it is, with the new page marked. To or from any other page the whole page
// moves, the menu with it, as every page does.
//
// W90c8 (WQ171): and between two info pages the title and the content do not rise: the page being left fades out over
// the short duration (320 ms), then the page coming in fades in over the short duration, opacity only. To or from any
// other page the page transition is as it was.
//
// W90c9 (WQ172): every change from one info page to another fades, the one with the menu out of the window on the page
// being left too (a footer link at the foot of a long page): the menu is no layer then, and fades with its page.
//
// On the site React starts the transition when a navigation lands; the React that Storybook runs can't yet, so this
// does by hand what React does there, as the Frame / Page transition page does: it names the page going and the page
// coming, gives them the two classes, and asks the browser for a view transition. What is the site's own: the rule
// (keepAcrossPages in lib/motion/page-transition.ts), the stylesheet's `info-menu` layer, and the info page itself.

type InfoPage = Parameters<typeof InfoPageView>[0]['page']

const ANOTHER_PAGE = '/another-page'

/** The sample site: the six info pages of the sample menu, and one page that is not an info page. */
const INFO_PAGES: Record<string, InfoPage> = {
  'terms-and-conditions': TERMS,
  'privacy-policy': PRIVACY,
  'health-and-safety': HEALTH_AND_SAFETY,
  'shipping-and-returns': NOT_MOVED_YET,
  'lost-and-found-policy': LOST_AND_FOUND,
  'manage-cookies': { ...NOT_MOVED_YET, title: 'Manage Cookies' },
}

const slugOf = (path: string): string | null => (path.startsWith('/info/') ? path.slice('/info/'.length) : null)
const isSamplePage = (path: string): boolean => path === ANOTHER_PAGE || (slugOf(path) ?? '') in INFO_PAGES

/** The names this story gives the two pages while one gives way to the other. */
const NAMES = { out: 'story-page-out', in: 'story-page-in' }

const pageIn = (holder: HTMLElement | null) => holder?.querySelector<HTMLElement>('[data-page-transition]') ?? null

/** The links under every sample page, as the site's footer has: two info pages and the page that is not one. */
const FOOTER_LINKS = [
  { href: '/info/terms-and-conditions', label: 'Terms & Conditions' },
  { href: '/info/privacy-policy', label: 'Privacy Policy' },
  { href: ANOTHER_PAGE, label: 'Another page' },
]

/**
 * `tallFooter`: the footer at least a window high with its links at its foot, as the site's is (the newsletter and the
 * house above the links), so at the foot of the page the menu's row has gone up out of the window, on a desktop too.
 */
function SamplePages({ start, tallFooter = false }: { start: string; tallFooter?: boolean }) {
  const holder = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState(start)

  const go = (next: string) => {
    if (next === path || !isSamplePage(next)) return
    const swap = () => flushSync(() => setPath(next))
    const leaving = pageIn(holder.current)
    if (!leaving || !document.startViewTransition) return swap()
    const root = document.documentElement
    // As the site does just before React changes the page: its backgrounds come out of it, and <html> is told
    // whether the info menu stays (WQ167), both before the browser takes its picture.
    leavePage(leaving)
    keepAcrossPages(leaving, path, next)
    leaving.style.viewTransitionName = NAMES.out
    leaving.style.setProperty('view-transition-class', PAGE_OUT)
    root.style.viewTransitionName = 'none'
    const transition = document.startViewTransition(() => {
      swap()
      const arriving = pageIn(holder.current)
      if (!arriving) return
      arriving.style.viewTransitionName = NAMES.in
      arriving.style.setProperty('view-transition-class', PAGE_IN)
    })
    void transition.finished.finally(() => {
      root.style.viewTransitionName = ''
      const arrived = pageIn(holder.current)
      arrived?.style.removeProperty('view-transition-name')
      arrived?.style.removeProperty('view-transition-class')
    })
  }

  // A press of a link to a sample page changes the page here (Storybook has no router to follow it).
  const follow = (event: MouseEvent<HTMLDivElement>) => {
    const href = (event.target as Element).closest('a[href]')?.getAttribute('href')
    if (!href || !isSamplePage(href)) return
    event.preventDefault()
    event.stopPropagation()
    go(href)
  }

  // On a phone the menu is the Select, which asks the router for the page chosen: Storybook's stand-in router goes here.
  const latest = useRef(go)
  useEffect(() => {
    latest.current = go
  })
  useEffect(() => {
    getRouter().push.mockImplementation((href: string) => latest.current(href))
    // What the last page change said stays on <html> until the next one: a story starts, and ends, with nothing said.
    document.documentElement.removeAttribute(PAGE_KEEPS)
    return () => document.documentElement.removeAttribute(PAGE_KEEPS)
  }, [])

  const slug = slugOf(path)
  const info = slug ? INFO_PAGES[slug] : undefined
  return (
    <div ref={holder} className="flex min-h-dvh flex-col" onClickCapture={follow}>
      <PageTransitionView page={path}>
        <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          {info && slug ? (
            <InfoPageView page={info} menu={infoMenuEntries(SAMPLE_INFO_MENU, slug)} />
          ) : (
            <section className="flex min-h-dvh flex-col gap-32 p-16 pt-160">
              <h1 className="text-h1 text-text-primary">Another page</h1>
              <p className="text-copy-14 text-text-primary">Not an info page: the whole page changes on the way here and on the way back.</p>
            </section>
          )}
        </main>
        <footer data-theme={info ? 'fjord' : 'light'} className={tallFooter ? 'flex min-h-dvh flex-wrap content-end gap-24 bg-surface-primary p-16' : 'flex flex-wrap gap-24 bg-surface-primary p-16'}>
          {FOOTER_LINKS.map((link) => (
            <a key={link.href} href={link.href} className="py-8 text-label-12 text-text-primary">
              {link.label}
            </a>
          ))}
        </footer>
      </PageTransitionView>
    </div>
  )
}

const meta = {
  title: 'Info/Moving between info pages',
  component: SamplePages,
  parameters: {
    padded: false,
    layout: 'fullscreen',
    nextjs: { appDirectory: true, navigation: { pathname: '/info/terms-and-conditions' } },
    // Fjord's muted words are 3.64:1, accepted as drawn (WQ160): as the Info page stories.
    a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } },
  },
  globals: { theme: 'fjord' },
  args: { start: '/info/terms-and-conditions' },
} satisfies Meta<typeof SamplePages>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'fjord' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'fjord' }

const LONG = DURATION_LONG * 1000
const box = (element: Element) => element.getBoundingClientRect()
const near = (value: number) => Math.round(value)
const fontsIn = async () => {
  await document.fonts.ready
}

/** A view transition's own animations of one layer, by its name. */
const animationsOf = (name: string) =>
  document.getAnimations().filter((animation) => {
    const pseudo = (animation.effect as KeyframeEffect | null)?.pseudoElement ?? ''
    return pseudo.startsWith('::view-transition') && pseudo.includes(`(${name})`)
  })
const transitionOver = () => waitFor(() => expect(animationsOf(NAMES.in).length + animationsOf(NAMES.out).length + animationsOf(INFO_MENU).length).toBe(0), { timeout: 3000 })

const menuOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-info="menu"]') as HTMLElement
/** What <html> says stays in place across the page change under way (or the last one). */
const kept = () => document.documentElement.getAttribute(PAGE_KEEPS)
const footerLink = (canvasElement: HTMLElement, name: string) => within(canvasElement.querySelector('footer') as HTMLElement).getByRole('link', { name })

/** The menu's layer: which it is, and how long and by what curve it gets from where the menu was to where it is. */
const menuLayer = () => {
  const [layer] = animationsOf(INFO_MENU) as [CSSAnimation]
  const frames = (layer.effect as KeyframeEffect).getKeyframes()
  return { pseudo: (layer.effect as KeyframeEffect).pseudoElement, duration: layer.effect!.getComputedTiming().duration, easing: frames[0]!.easing }
}
const LAYER = { pseudo: `::view-transition-group(${INFO_MENU})`, duration: LONG, easing: EASE_SMOOTH_CSS }

/** How far down the window the menu's layer starts and ends (the browser places a layer on a whole pixel). */
const menuLayerPlaces = () => {
  const [layer] = animationsOf(INFO_MENU) as [CSSAnimation]
  const frames = (layer.effect as KeyframeEffect).getKeyframes()
  const down = (transform: unknown) => new DOMMatrix(String(transform)).m42
  return { from: down(frames[0]!.transform), to: down(frames.at(-1)!.transform) }
}
/** Whether a layer's place is an element's, to the pixel the browser rounds it to. */
const isAt = (place: number, top: number) => Math.abs(place - top) <= 1

const SHORT = DURATION_SHORT * 1000
const NOT_CHANGES = new Set(['offset', 'computedOffset', 'easing', 'composite'])

/** One page's picture's animation: its keyframes' name, how long it takes, how long it waits, its curve and what it changes. */
const motionOf = (animation: CSSAnimation) => {
  const effect = animation.effect as KeyframeEffect
  const timing = effect.getComputedTiming()
  const frames = effect.getKeyframes()
  const changes = [...new Set(frames.flatMap((frame) => Object.keys(frame).filter((key) => !NOT_CHANGES.has(key))))].sort()
  return { name: animation.animationName, duration: timing.duration, delay: timing.delay ?? 0, easing: frames[0]!.easing, changes }
}
/** How the page going and the page coming each move, while one gives way to the other. */
const pagesMotion = () => {
  const [out] = animationsOf(NAMES.out) as [CSSAnimation]
  const [into] = animationsOf(NAMES.in) as [CSSAnimation]
  return { out: motionOf(out), in: motionOf(into) }
}
/** WQ171, between two info pages: out over the short duration at once, then in over the short duration; opacity only. */
const FADES = {
  out: { name: 'page-fade-out', duration: SHORT, delay: 0, easing: EASE_SMOOTH_CSS, changes: ['opacity'] },
  in: { name: 'page-fade-in', duration: SHORT, delay: SHORT, easing: EASE_SMOOTH_CSS, changes: ['opacity'] },
}
/** To or from any other page, the page transition as it was: the page going drifts up and fades, the page coming rises. */
const RISES = {
  out: { name: PAGE_OUT, duration: LONG, delay: 0, easing: EASE_SMOOTH_CSS, changes: ['opacity', 'translate'] },
  in: { name: PAGE_IN, duration: LONG, delay: 0, easing: EASE_SMOOTH_CSS, changes: ['translate'] },
}

/**
 * The two pages' opacity at a moment of the transition (ms from its start): every animation of it is paused there,
 * read, and left paused for the next look; `playOn` lets them run on to their end.
 */
const seenAt = (ms: number) => {
  const all = document.getAnimations().filter((animation) => ((animation.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'))
  for (const animation of all) {
    animation.pause()
    animation.currentTime = ms
  }
  const opacity = (pseudo: string) => Number(getComputedStyle(document.documentElement, pseudo).opacity)
  return { out: opacity(`::view-transition-old(${NAMES.out})`), in: opacity(`::view-transition-new(${NAMES.in})`) }
}
const playOn = () => {
  for (const animation of document.getAnimations()) {
    if (!((animation.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition')) continue
    // A Web Animation's play(), not a story's: the rule reads any `.play()` as a story's.
    // eslint-disable-next-line storybook/context-in-play-function
    animation.play()
  }
}
/** Out then in: half way through the fade out the new page is not seen yet; half way through the fade in the old page is gone. */
const outThenIn = async () => {
  const first = seenAt(SHORT / 2)
  const second = seenAt(SHORT + SHORT / 2)
  // On from where the second look left them (played from their end they would start again).
  playOn()
  await expect([first.out > 0 && first.out < 1, first.in, second.out, second.in > 0 && second.in < 1]).toEqual([true, 0, 0, true])
}

/**
 * From Terms & Conditions to Privacy Policy by the menu, then on by a footer link: the menu is a layer of its own,
 * above the two pages, and does not move; the new page is marked in it at once; the rest of the page fades out, then
 * the new page fades in (W90c8, WQ171), neither moving.
 */
export const MenuStays: Story = {
  name: 'Info page to info page: the menu stays where it is',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const root = document.documentElement
    const rest = box(menuOf(canvasElement)).top
    // At rest the menu is part of its page: no layer of its own.
    await expect([getComputedStyle(menuOf(canvasElement)).viewTransitionName, kept() !== null]).toEqual(['none', false])

    await userEvent.click(within(menuOf(canvasElement)).getByRole('link', { name: 'Privacy Policy' }))
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    // Its layer: where the menu was is where it is on the new page, so it stays; the long duration, the smooth curve
    // (it would take them if it had anywhere to go: see "from a scrolled page").
    await expect(menuLayer()).toEqual(LAYER)
    const stays = menuLayerPlaces()
    await expect([stays.from === stays.to, isAt(stays.from, rest)]).toEqual([true, true])
    // The old page's menu is not drawn; the new page's is shown live, with the new page marked.
    await expect(getComputedStyle(root, `::view-transition-old(${INFO_MENU})`).display).toBe('none')
    await expect([kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([INFO_MENU, INFO_MENU])
    await expect(within(menuOf(canvasElement)).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('aria-current', 'page')
    await expect(within(menuOf(canvasElement)).getByRole('link', { name: 'Terms & Conditions' })).not.toHaveAttribute('aria-current')
    // Above the page coming in, which would otherwise cover it as it rises.
    await expect(getComputedStyle(root, `::view-transition-group(${INFO_MENU})`).zIndex).toBe('1')
    // W90c8 (WQ171): the rest of the page fades out, then the new page fades in, 320 ms each; neither moves.
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    const title = canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })
    await expect(title).toHaveFocus()
    await expect([box(menuOf(canvasElement)).top, Math.round(window.scrollY)]).toEqual([rest, 0])

    // And by a footer link, from the foot of the page: the menu is where the scroll left it, stuck and in the window,
    // and comes back to its resting place as the window goes back to the top.
    const link = footerLink(canvasElement, 'Terms & Conditions')
    link.scrollIntoView({ block: 'end', behavior: 'instant' })
    await waitFor(() => expect(window.scrollY).toBeGreaterThan(200))
    const left = box(menuOf(canvasElement)).top
    await expect(left).toBeLessThan(rest)
    await userEvent.click(link)
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect(menuLayer()).toEqual(LAYER)
    const comesBack = menuLayerPlaces()
    await expect([isAt(comesBack.from, left), isAt(comesBack.to, rest)]).toEqual([true, true])
    await expect(pagesMotion()).toEqual(FADES)
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toHaveFocus()
    await expect(box(menuOf(canvasElement)).top).toBe(rest)
  },
}

/**
 * Scrolled down, the menu is stuck 180px from the window's top; a link in it to another info page arrives at that
 * page's top, where the menu rests lower. It goes from one place to the other with the window, over the page
 * transition's own duration and curve, and is never part of either page's picture.
 */
export const FromAScrolledPage: Story = {
  name: 'From a scrolled page: the menu goes back to its resting place',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const rest = box(menuOf(canvasElement)).top
    window.scrollTo({ top: 500, behavior: 'instant' })
    await waitFor(() => expect(near(box(menuOf(canvasElement)).top)).toBe(180))
    await userEvent.click(within(menuOf(canvasElement)).getByRole('link', { name: 'Privacy Policy' }))
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect(menuLayer()).toEqual(LAYER)
    const goesBack = menuLayerPlaces()
    await expect([goesBack.from, isAt(goesBack.to, rest), rest > 300]).toEqual([180, true, true])
    // W90c8: the menu glides over the long duration while the page fades out and the new one fades in, 320 ms each.
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    await expect([Math.round(window.scrollY), box(menuOf(canvasElement)).top]).toEqual([0, rest])
    await expect(canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toHaveFocus()
  },
}

/**
 * To a page that is not an info page, and back from it: the whole page changes, the menu with it. The menu has no
 * layer of its own either way, so it drifts up with the page being left and rises with the page coming in.
 */
export const ToAndFromAnotherPage: Story = {
  name: 'To or from any other page: the whole page changes, the menu with it',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    // An info page to another page.
    await userEvent.click(footerLink(canvasElement, 'Another page'))
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept() !== null, menuOf(canvasElement)]).toEqual([[], false, null])
    // W90c8: the page transition as it was, not the info pages' fade.
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Another page' })).toHaveFocus()
    // And back to an info page.
    await userEvent.click(footerLink(canvasElement, 'Privacy Policy'))
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept() !== null, getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([[], false, 'none'])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
    // After an info page to an info page (the menu a layer, the pages fading), a way out to another page takes the
    // layer away again, and the page rises as it did.
    await userEvent.click(footerLink(canvasElement, 'Terms & Conditions'))
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect(pagesMotion()).toEqual(FADES)
    await transitionOver()
    await expect(kept()).toBe(INFO_MENU)
    await userEvent.click(footerLink(canvasElement, 'Another page'))
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept() !== null]).toEqual([[], false])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
  },
}

/**
 * The menu can only stay where it is seen. On a phone scrolled past the Select, a footer link to another info page
 * changes the whole page, the Select with it: it is no layer, and fades out and in with its page (W90c9, WQ172).
 */
export const OutOfTheWindow: Story = {
  name: 'The menu out of the window: the whole page fades',
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const link = footerLink(canvasElement, 'Privacy Policy')
    link.scrollIntoView({ block: 'end', behavior: 'instant' })
    await waitFor(() => expect(box(menuOf(canvasElement)).bottom).toBeLessThan(0))
    await userEvent.click(link)
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([[], INFO_PAGE, 'none'])
    // W90c9 (WQ172): the menu is not kept, but it is still info page to info page, so the pages fade (WQ171).
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toHaveFocus()
    await expect(Math.round(window.scrollY)).toBe(0)
    // From the top, where the Select is seen, it is kept again.
    await userEvent.selectOptions(within(menuOf(canvasElement)).getByRole('combobox', { name: 'Information page' }), 'terms-and-conditions')
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect(kept()).toBe(INFO_MENU)
    await transitionOver()
  },
}

/**
 * W90c9 (WQ172): on a desktop, a footer link at the foot of a long info page, under a footer as tall as the site's.
 * The menu's row has gone up out of the window, so the menu is no layer; the page is still an info page going to
 * another, so it fades out and the new one fades in, the menu with each. From the top, the menu is kept again.
 */
export const FooterLinkAtTheFoot: Story = {
  name: 'A footer link at the foot of a long page: the whole page fades',
  globals: DESKTOP,
  args: { tallFooter: true },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const rest = box(menuOf(canvasElement)).top
    const link = footerLink(canvasElement, 'Privacy Policy')
    link.scrollIntoView({ block: 'end', behavior: 'instant' })
    await waitFor(() => expect(box(menuOf(canvasElement)).bottom).toBeLessThan(0))
    await userEvent.click(link)
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([[], INFO_PAGE, 'none'])
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toHaveFocus()
    await expect([Math.round(window.scrollY), box(menuOf(canvasElement)).top]).toEqual([0, rest])
    // From the top, where the menu is seen, it is kept again, and the pages fade as before.
    await userEvent.click(within(menuOf(canvasElement)).getByRole('link', { name: 'Terms & Conditions' }))
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect([kept(), pagesMotion()]).toEqual([INFO_MENU, FADES])
    await transitionOver()
    // And to a page that is not an info page, from the foot: the page transition as it was.
    footerLink(canvasElement, 'Another page').scrollIntoView({ block: 'end', behavior: 'instant' })
    await waitFor(() => expect(box(menuOf(canvasElement)).bottom).toBeLessThan(0))
    await userEvent.click(footerLink(canvasElement, 'Another page'))
    await waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))
    await expect([animationsOf(INFO_MENU), kept()]).toEqual([[], null])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
  },
}

/**
 * On a phone the menu is the Select under the header. It is kept the same way: a choice of another info page changes
 * the title and the content beneath it, and the Select stays where it is, showing the page chosen.
 */
export const PhoneSelectStays: Story = {
  name: 'On a phone: the Select stays, showing the page chosen',
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible()
    await fontsIn()
    const rest = box(menuOf(canvasElement)).top
    const select = () => within(menuOf(canvasElement)).getByRole('combobox', { name: 'Information page' })
    await userEvent.selectOptions(select(), 'privacy-policy')
    await waitFor(() => expect(animationsOf(INFO_MENU)).toHaveLength(1))
    await expect(menuLayer()).toEqual(LAYER)
    const stays = menuLayerPlaces()
    await expect([stays.from === stays.to, isAt(stays.from, rest)]).toEqual([true, true])
    await expect(select()).toHaveValue('privacy-policy')
    await expect(pagesMotion()).toEqual(FADES)
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toHaveFocus()
    await expect(box(menuOf(canvasElement)).top).toBe(rest)
    await expect(select()).toHaveValue('privacy-policy')
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}
