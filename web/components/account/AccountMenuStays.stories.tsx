import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter, usePathname } from '@storybook/nextjs-vite/navigation.mock'
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { PageTransitionView } from '@/components/frame/PageTransition'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import { bookingAddress } from '@/lib/account/bookings'
import type { OrderPictures } from '@/lib/confirmation/pictures'
import { ACCOUNT_MENU, ACCOUNT_PAGE, keepAcrossPages, leavePage, PAGE_IN, PAGE_KEEPS, PAGE_OUT } from '@/lib/motion/page-transition'
import { DURATION_LONG, DURATION_SHORT, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { AccountBooking } from './AccountBookingDetail'
import { AccountDashboard } from './AccountDashboard'
import { AccountBookings } from './AccountLists'
import { AccountShell } from './AccountShell'
import { answered, SAMPLE_ACCOUNT_PICTURES, SAMPLE_BOOKINGS, SECOND_BOOKING, UPCOMING_BOOKING } from './sample-bookings'
import { FULL_DASHBOARD, FULL_SECTIONS } from './sample-dashboard'

// W92e3 (WQ207, Wayne 6 Dec): the account's menu stays, as the info pages' does (components/info/InfoMenuStays.stories.tsx).
// From one account page to another (a section in the menu; a list to one of its items and back; on the site Back and
// Forward too) the menu stays where it is, with the new section marked, and the rest of the page fades out over the
// short duration (320 ms), then the new page fades in over the short duration, opacity only. On a phone the section
// Select stays the same way. On a desktop the menu is sticky where it rests, so it stays in the window as the page
// scrolls. To or from any other page the whole page moves, the menu with it, as every page does. Figma draws no motion
// for the account (its prototype has no page-to-page links), so the info pages' motion is the rule.
//
// What is the site's own: the rule (MENU_PAGES and keepAcrossPages in lib/motion/page-transition.ts, the info pages'
// with the account's beside them), the stylesheet's `account-menu` rules, AccountShell, AccountNav and the pages. On the
// site React starts the transition when a navigation lands; the React that Storybook runs can't yet, so this does by
// hand what React does there, as the info pages' stories do: it names the page going and the page coming, gives them
// the two classes, and asks the browser for a view transition. Those stories are unchanged, and still pass.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES

const ANOTHER_PAGE = '/another-page'
const DASHBOARD = '/account'
const BOOKINGS = '/account/bookings'

/** The sample site's account pages, each drawn inside AccountShell as on the site: the Dashboard, Bookings, and two of its bookings. */
const ACCOUNT_PAGES: Record<string, () => ReactNode> = {
  [DASHBOARD]: () => <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={answered(FULL_DASHBOARD)} />,
  [BOOKINGS]: () => <AccountBookings initialTab="upcoming" askPictures={PICTURES} token={TOKEN} ask={answered(SAMPLE_BOOKINGS)} />,
  [bookingAddress(UPCOMING_BOOKING.bookingId)]: () => <AccountBooking bookingId={UPCOMING_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={answered(UPCOMING_BOOKING)} />,
  [bookingAddress(SECOND_BOOKING.bookingId)]: () => <AccountBooking bookingId={SECOND_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={answered(SECOND_BOOKING)} />,
}

/** A link's path (an address may carry a tab: `?tab=past`). */
const pathOf = (href: string): string => href.split(/[?#]/)[0] ?? href
const isSamplePage = (path: string): boolean => path === ANOTHER_PAGE || path in ACCOUNT_PAGES

/** Where the sample site is: what AccountShell's usePathname() answers here (set before each story, and at each change of page). */
const at = { path: DASHBOARD }

/** The names this story gives the two pages while one gives way to the other. */
const NAMES = { out: 'story-page-out', in: 'story-page-in' }

const pageIn = (holder: HTMLElement | null) => holder?.querySelector<HTMLElement>('[data-page-transition]') ?? null

/** The links under every sample page: two account pages and the page that is not one. */
const FOOTER_LINKS = [
  { href: DASHBOARD, label: 'Dashboard' },
  { href: BOOKINGS, label: 'Bookings' },
  { href: ANOTHER_PAGE, label: 'Another page' },
]

/** `tallFooter`: the footer a window high with its links at its foot, as the site's is, so at the foot of a page the menu has gone up out of the window. */
function SamplePages({ start, tallFooter = false }: { start: string; tallFooter?: boolean }) {
  const holder = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState(start)

  const go = (href: string) => {
    const next = pathOf(href)
    if (next === path || !isSamplePage(next)) return
    const swap = () => {
      at.path = next
      flushSync(() => setPath(next))
    }
    const leaving = pageIn(holder.current)
    if (!leaving || !document.startViewTransition) return swap()
    const root = document.documentElement
    // As the site does just before React changes the page: its backgrounds come out of it, and <html> is told what
    // stays in place (WQ207: the account's menu), both before the browser takes its picture.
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
    if (!href || !isSamplePage(pathOf(href))) return
    event.preventDefault()
    event.stopPropagation()
    go(href)
  }

  // On a phone the menu is the Select, which asks the router for the section chosen: Storybook's stand-in router goes here.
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

  const page = ACCOUNT_PAGES[path]
  return (
    <AccountContext value={ACCOUNT}>
      <div ref={holder} className="flex min-h-dvh flex-col" onClickCapture={follow}>
        <PageTransitionView page={path}>
          <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none">
            {page ? (
              <AccountShell>{page()}</AccountShell>
            ) : (
              <section className="flex min-h-dvh flex-col gap-32 p-16 pt-160">
                <h1 className="text-h1 text-text-primary">Another page</h1>
                <p className="text-copy-14 text-text-primary">Not an account page: the whole page changes on the way here and on the way back.</p>
              </section>
            )}
          </main>
          <footer className={tallFooter ? 'flex min-h-dvh flex-wrap content-end gap-24 bg-surface-primary p-16' : 'flex flex-wrap gap-24 bg-surface-primary p-16'}>
            {FOOTER_LINKS.map((link) => (
              <a key={link.href} href={link.href} className="py-8 text-label-12 text-text-primary">
                {link.label}
              </a>
            ))}
          </footer>
        </PageTransitionView>
      </div>
    </AccountContext>
  )
}

const meta = {
  title: 'Account/Moving between account pages',
  component: SamplePages,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: DASHBOARD } } },
  args: { start: DASHBOARD },
  // AccountShell reads the page's address with usePathname(): here it is the sample site's, from the story's first page.
  beforeEach: ({ args }) => {
    at.path = args.start
    usePathname.mockImplementation(() => at.path)
  },
} satisfies Meta<typeof SamplePages>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false } }
const PHONE = { viewport: { value: 'mobile', isRotated: false } }

const LONG = DURATION_LONG * 1000
const SHORT = DURATION_SHORT * 1000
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
const transitionOver = () => waitFor(() => expect(animationsOf(NAMES.in).length + animationsOf(NAMES.out).length + animationsOf(ACCOUNT_MENU).length).toBe(0), { timeout: 3000 })
/** Both pages' pictures are under way: a change of page with no layer kept. */
const pagesUnderWay = () => waitFor(() => expect(animationsOf(NAMES.out).length + animationsOf(NAMES.in).length).toBe(2))

const menuOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-account="nav"]') as HTMLElement
const pageOf = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-account="page"]') as HTMLElement
const menuLink = (canvasElement: HTMLElement, name: string) => within(menuOf(canvasElement)).getByRole('link', { name })
const sectionSelect = (canvasElement: HTMLElement) => within(menuOf(canvasElement)).getByRole('combobox', { name: 'Account section' })
const footerLink = (canvasElement: HTMLElement, name: string) => within(canvasElement.querySelector('footer') as HTMLElement).getByRole('link', { name })
/** What <html> says stays in place across the page change under way (or the last one). */
const kept = () => document.documentElement.getAttribute(PAGE_KEEPS)

/** The menu's layer: which it is, and how long and by what curve it gets from where the menu was to where it is. */
const menuLayer = () => {
  const [layer] = animationsOf(ACCOUNT_MENU) as [CSSAnimation]
  const frames = (layer.effect as KeyframeEffect).getKeyframes()
  return { pseudo: (layer.effect as KeyframeEffect).pseudoElement, duration: layer.effect!.getComputedTiming().duration, easing: frames[0]!.easing }
}
const LAYER = { pseudo: `::view-transition-group(${ACCOUNT_MENU})`, duration: LONG, easing: EASE_SMOOTH_CSS }

/** How far down the window the menu's layer starts and ends (the browser places a layer on a whole pixel). */
const menuLayerPlaces = () => {
  const [layer] = animationsOf(ACCOUNT_MENU) as [CSSAnimation]
  const frames = (layer.effect as KeyframeEffect).getKeyframes()
  const down = (transform: unknown) => new DOMMatrix(String(transform)).m42
  return { from: down(frames[0]!.transform), to: down(frames.at(-1)!.transform) }
}
/** Whether a layer's place is an element's, to the pixel the browser rounds it to. */
const isAt = (place: number, top: number) => Math.abs(place - top) <= 1
/** The menu's layer stays where the menu rests: it starts and ends there. */
const staysAt = async (rest: number) => {
  await waitFor(() => expect(animationsOf(ACCOUNT_MENU)).toHaveLength(1))
  await expect(menuLayer()).toEqual(LAYER)
  const places = menuLayerPlaces()
  await expect([places.from === places.to, isAt(places.from, rest)]).toEqual([true, true])
}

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
/** Between two account pages, as between two info pages (WQ171): out over the short duration at once, then in over the short duration; opacity only. */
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

/** A booking's own page has been read (until then it says it is reading it). */
const bookingRead = (canvasElement: HTMLElement) => waitFor(() => expect(canvasElement.querySelector('[data-account-detail]')?.getAttribute('data-account-detail') ?? 'loading').not.toBe('loading'))

/**
 * From the Dashboard to Bookings by the menu, then to a booking's own page by its View booking, and back by Back to
 * Bookings: each time the menu is a layer of its own, above the two pages, and does not move; the section is marked in
 * it at once (a booking's page is Bookings'); the rest of the page fades out, then the new page fades in, neither moving.
 */
export const MenuStays: Story = {
  name: 'Account page to account page: the menu stays where it is',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    await fontsIn()
    const root = document.documentElement
    const rest = box(menuOf(canvasElement)).top
    // Where AccountShell puts it (WQ209: 160px down, level with the info pages' title); at rest it is part of its page:
    // no layer of its own.
    await expect([near(rest), getComputedStyle(menuOf(canvasElement)).viewTransitionName, kept()]).toEqual([160, 'none', null])

    // A section in the menu.
    await userEvent.click(menuLink(canvasElement, 'Bookings'))
    await staysAt(rest)
    // The old page's menu is not drawn; the new page's is shown live, with its section marked, above the page coming in.
    await expect(getComputedStyle(root, `::view-transition-old(${ACCOUNT_MENU})`).display).toBe('none')
    await expect([kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([ACCOUNT_MENU, ACCOUNT_MENU])
    await expect(menuLink(canvasElement, 'Bookings')).toHaveAttribute('aria-current', 'page')
    await expect(menuLink(canvasElement, 'Dashboard')).not.toHaveAttribute('aria-current')
    await expect(getComputedStyle(root, `::view-transition-group(${ACCOUNT_MENU})`).zIndex).toBe('1')
    // The rest of the page fades out, then the new page fades in, 320 ms each; neither moves.
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Bookings' })).toHaveFocus()
    await expect([box(menuOf(canvasElement)).top, Math.round(window.scrollY)]).toEqual([rest, 0])

    // A list to one of its items: the booking's own page.
    const [view] = await canvas.findAllByRole('link', { name: 'View booking' })
    await userEvent.click(view as HTMLElement)
    await staysAt(rest)
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await outThenIn()
    await transitionOver()
    await bookingRead(canvasElement)
    // W92e4 (the W92e3 report's noticed 5): the page arrived with its heading focused while it was read; once read, its
    // card's heading has the focus.
    await waitFor(() => expect(pageOf(canvasElement).querySelector('h1')).toHaveFocus())
    await expect(menuLink(canvasElement, 'Bookings')).toHaveAttribute('aria-current', 'page')
    await expect(box(menuOf(canvasElement)).top).toBe(rest)

    // And back to the list.
    await userEvent.click(canvas.getByRole('link', { name: 'Back to Bookings' }))
    await staysAt(rest)
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Bookings' })).toHaveFocus()
    await expect(box(menuOf(canvasElement)).top).toBe(rest)
  },
}

/**
 * WQ207: on a desktop the menu stays in its column as the page scrolls, sticky where it rests (the info pages' menu is
 * sticky too). From a scrolled page a section in it arrives at the new page's top, where its menu rests in the same
 * place: the menu's layer has nowhere to go, and stays.
 */
export const FromAScrolledPage: Story = {
  name: 'From a scrolled page: the menu stays in the window, and stays put',
  globals: DESKTOP,
  args: { tallFooter: true },
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    await waitFor(() => expect(canvasElement.querySelector('[data-dashboard-section="next-visit"]')).not.toBeNull())
    await fontsIn()
    const rest = box(menuOf(canvasElement)).top
    const pageTop = box(pageOf(canvasElement)).top
    window.scrollTo({ top: 200, behavior: 'instant' })
    await waitFor(() => expect(near(window.scrollY)).toBe(200))
    // The page has gone up 200px; the menu has not.
    await expect([near(box(pageOf(canvasElement)).top), box(menuOf(canvasElement)).top]).toEqual([near(pageTop - 200), rest])
    await userEvent.click(menuLink(canvasElement, 'Bookings'))
    await staysAt(rest)
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await outThenIn()
    await transitionOver()
    await expect([Math.round(window.scrollY), box(menuOf(canvasElement)).top]).toEqual([0, rest])
    await expect(canvas.getByRole('heading', { level: 1, name: 'Bookings' })).toHaveFocus()
  },
}

/**
 * To a page that is not an account page, and back from it: the whole page changes, the menu with it. The menu has no
 * layer of its own either way, so it drifts up with the page being left and rises with the page coming in.
 */
export const ToAndFromAnotherPage: Story = {
  name: 'To or from any other page: the whole page changes, the menu with it',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    // An account page to another page.
    await userEvent.click(footerLink(canvasElement, 'Another page'))
    await pagesUnderWay()
    await expect([animationsOf(ACCOUNT_MENU), kept(), menuOf(canvasElement)]).toEqual([[], null, null])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Another page' })).toHaveFocus()
    // And back to an account page.
    await userEvent.click(footerLink(canvasElement, 'Bookings'))
    await pagesUnderWay()
    await expect([animationsOf(ACCOUNT_MENU), kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([[], null, 'none'])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
    // After an account page to an account page (the menu a layer, the pages fading), a way out to another page takes
    // the layer away again, and the page rises as it did.
    await userEvent.click(footerLink(canvasElement, 'Dashboard'))
    await waitFor(() => expect(animationsOf(ACCOUNT_MENU)).toHaveLength(1))
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await transitionOver()
    await userEvent.click(footerLink(canvasElement, 'Another page'))
    await pagesUnderWay()
    await expect([animationsOf(ACCOUNT_MENU), kept()]).toEqual([[], null])
    await expect(pagesMotion()).toEqual(RISES)
    await transitionOver()
  },
}

/**
 * On a phone the menu is the section Select under the header. It is kept the same way: a choice of another section
 * changes the page beneath it, and the Select stays where it is, showing the section chosen; so does a booking's own
 * page from the list.
 */
export const PhoneSelectStays: Story = {
  name: 'On a phone: the section Select stays, showing the section chosen',
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    await fontsIn()
    const rest = box(menuOf(canvasElement)).top
    // W92e4 (WQ208): Figma's 73px, the header's 57 and 16.
    await expect(near(rest)).toBe(73)
    await userEvent.selectOptions(sectionSelect(canvasElement), 'bookings')
    await staysAt(rest)
    await expect(sectionSelect(canvasElement)).toHaveValue('bookings')
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await outThenIn()
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Bookings' })).toHaveFocus()
    await expect(box(menuOf(canvasElement)).top).toBe(rest)

    const [view] = await canvas.findAllByRole('link', { name: 'View booking' })
    await userEvent.click(view as HTMLElement)
    await staysAt(rest)
    await expect([kept(), pagesMotion()]).toEqual([ACCOUNT_MENU, FADES])
    await transitionOver()
    await bookingRead(canvasElement)
    await waitFor(() => expect(pageOf(canvasElement).querySelector('h1')).toHaveFocus())
    await expect(sectionSelect(canvasElement)).toHaveValue('bookings')
    await expect(box(menuOf(canvasElement)).top).toBe(rest)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * The menu can only stay where it is seen. On a phone scrolled past the Select, a link at the foot of the page to
 * another account page changes the whole page, the Select with it: it is no layer, and fades out and in with its page
 * (as the info pages' does, WQ172). From the top, where the Select is seen, it is kept again.
 */
export const OutOfTheWindow: Story = {
  name: 'The menu out of the window: the whole page fades',
  globals: PHONE,
  args: { start: BOOKINGS, tallFooter: true },
  play: async ({ canvas, canvasElement }) => {
    await canvas.findAllByRole('link', { name: 'View booking' })
    await fontsIn()
    const link = footerLink(canvasElement, 'Dashboard')
    link.scrollIntoView({ block: 'end', behavior: 'instant' })
    await waitFor(() => expect(box(menuOf(canvasElement)).bottom).toBeLessThan(0))
    await userEvent.click(link)
    await pagesUnderWay()
    await expect([animationsOf(ACCOUNT_MENU), kept(), getComputedStyle(menuOf(canvasElement)).viewTransitionName]).toEqual([[], ACCOUNT_PAGE, 'none'])
    // Not kept, but still account page to account page, so the pages fade.
    await expect(pagesMotion()).toEqual(FADES)
    await outThenIn()
    await transitionOver()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })).toHaveFocus()
    await expect(Math.round(window.scrollY)).toBe(0)
    await userEvent.selectOptions(sectionSelect(canvasElement), 'bookings')
    await waitFor(() => expect(animationsOf(ACCOUNT_MENU)).toHaveLength(1))
    await expect(kept()).toBe(ACCOUNT_MENU)
    await transitionOver()
  },
}
