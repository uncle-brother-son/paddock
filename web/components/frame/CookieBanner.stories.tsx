import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'

import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { RichText } from '@/components/ui/RichText'
import { painted, ringCutOffBy, whenStill } from '@/components/ui/story-kit'
import { COOKIE_CHOICE, choiceCookie, choiceOf, choiceFrom, cookieValue, type CookieCategories } from '@/lib/consent/choice'
import { consentStore } from '@/lib/consent/consent'
import { signIn } from '@/lib/frame/sign-in'
import type { SectionTheme } from '@/lib/modules/section'
import { EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { CookieBanner } from './CookieBanner'
import { FrameShell } from './FrameShell'
import { SAMPLE_FRAME, SamplePage } from './sample-content'
import { useFramePanels } from './useFramePanels'

// W106: Figma "CookieBanner" (04 Components, 2262:9597): its four variants, and how it comes and goes. Each story starts
// with no choice kept (every other story of the site has one: .storybook/preview.tsx), unless it says.

type StoryArgs = {
  advertising: boolean
  /** A choice kept from an earlier visit; null: a first visit. */
  kept: CookieCategories | null
  /** The whole frame round the page, as on the site; left out, the banner alone over a page. */
  frame?: boolean
  /** W111, item 9: Site settings' Cookie banner colour; left out, Fjord, as Figma draws it. */
  theme?: SectionTheme
}

/** An info page's words, with the Cookie settings link an editor puts in them (the Manage Cookies page). */
const WORDS = (
  <section className="flex min-h-dvh flex-col gap-16 p-16 pt-120">
    <h1 className="text-h1">Manage Cookies</h1>
    <RichText
      blocks={[
        {
          _type: 'block',
          _key: 'one',
          style: 'normal',
          listItem: null,
          level: null,
          children: [
            { _type: 'span', _key: 'a', text: 'Change your mind in ', marks: [] },
            { _type: 'span', _key: 'b', text: 'Cookie settings', marks: ['link'] },
            { _type: 'span', _key: 'c', text: ' at any time.', marks: [] },
          ],
          markDefs: [{ _key: 'link', _type: 'link', link: { destination: 'cookieSettings', document: null, url: null, sectionId: null } }],
        },
      ]}
    />
  </section>
)

/** Buttons that open the frame's panels, as the header's links do (Storybook's stand-in for a link can't be pressed). */
function Openers() {
  const panels = useFramePanels()
  return (
    <div className="flex gap-8 p-16 pt-120">
      <Button onClick={() => panels.open('book')}>Open booking</Button>
      <Button onClick={() => panels.open('bag')}>Open bag</Button>
      <Button onClick={() => signIn()}>Open sign-in</Button>
    </div>
  )
}

function OverAPage({ advertising, frame = false, theme = 'fjord' }: StoryArgs) {
  if (frame)
    return (
      <FrameShell content={SAMPLE_FRAME}>
        <Openers />
        {WORDS}
      </FrameShell>
    )
  return (
    <>
      <CookieBanner privacyHref="/info/privacy-policy" advertising={advertising} theme={theme} />
      <main>
        {WORDS}
        <SamplePage firstSection="light" />
      </main>
    </>
  )
}

const meta = {
  title: 'Frame/Cookie banner',
  component: OverAPage,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { advertising: true, kept: null },
  beforeEach: ({ args }) => {
    const now = Date.now()
    document.cookie = args.kept ? choiceCookie(choiceOf(args.kept, now), now, false) : `${COOKIE_CHOICE}=; Path=/; Max-Age=0`
    consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
  },
  decorators: [
    (Story) => (
      <>
        <OverlayTexture />
        <Story />
      </>
    ),
  ],
} satisfies Meta<typeof OverAPage>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false } }
const PHONE = { viewport: { value: 'mobile', isRotated: false } }

const box = (element: Element) => element.getBoundingClientRect()
const near = (value: number) => Math.round(value)
const bannerIn = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-cookies]') as HTMLElement
const keptNow = () => choiceFrom(cookieValue(document.cookie, COOKIE_CHOICE))

/** Waits until it stands in its place, 16px from the window's foot. */
const there = async (canvasElement: HTMLElement) => {
  const banner = bannerIn(canvasElement)
  await waitFor(() => expect(banner).toBeVisible())
  await waitFor(() => expect(window.innerHeight - box(banner).bottom).toBeCloseTo(16, 1), { timeout: 3000 })
  await document.fonts.ready
  return { banner, inside: within(banner) }
}

const gone = async (canvasElement: HTMLElement) => {
  const banner = bannerIn(canvasElement)
  await waitFor(() => expect(banner).not.toBeVisible(), { timeout: 3000 })
  await expect(box(banner).top).toBeGreaterThanOrEqual(window.innerHeight)
}

/** Goes to the manage view by the banner's own link. */
const manage = async (canvasElement: HTMLElement) => {
  const found = await there(canvasElement)
  await userEvent.click(found.inside.getByRole('button', { name: 'Manage preferences' }))
  await waitFor(() => expect(found.banner).toHaveAccessibleName('Cookie preferences'))
  return found
}

/** Its box: in the middle, 16px up, as wide as drawn; the four corners; Fjord. */
const placed = async (banner: HTMLElement, width: number, height: number) => {
  await expect([near(box(banner).width), near(window.innerHeight - box(banner).bottom), near(box(banner).left)]).toEqual([width, 16, near((window.innerWidth - width) / 2)])
  // Each line of capitals is a part of a pixel under Figma, which rounds every one up: up to 5 over the manage view.
  await expect(Math.abs(box(banner).height - height), `the panel is ${box(banner).height} tall, Figma's ${height}`).toBeLessThanOrEqual(5)
  await expect([getComputedStyle(banner).borderRadius, getComputedStyle(banner).paddingTop, getComputedStyle(banner).paddingLeft, banner.dataset.theme]).toEqual(['4px', '16px', '16px', 'fjord'])
  await expect(getComputedStyle(banner).backgroundColor).toBe(painted(banner.firstElementChild!, 'bg-surface-primary'))
}

const press = (inside: ReturnType<typeof within>, name: string) => inside.getByRole('button', { name })

/** Default view (Figma Desktop=desktop, State=default): the words with their two links, and three presses in one row. */
const defaultView = (width: number, height: number, row: boolean): Play => async ({ canvasElement, canvas }) => {
  const { banner, inside } = await there(canvasElement)
  await placed(banner, width, height)
  await expect(banner).toHaveAccessibleName('Cookies')
  await expect(banner.querySelector('p')).toHaveTextContent('We use cookies to make our website work. With your permission, we’d also like to use them to understand how it’s used and to measure and personalise our ads. Privacy policy & Cookie policy')
  await expect(inside.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href'), getComputedStyle(link).textDecorationLine])).toEqual([
    ['Privacy policy', '/info/privacy-policy', 'underline'],
    ['Cookie policy', '/info/manage-cookies', 'underline'],
  ])
  const presses = inside.getAllByRole('button')
  await expect(presses.map((one) => one.textContent)).toEqual(['Manage preferences', 'Reject all cookies', 'Accept all cookies'])
  await expect(presses.map((one) => near(box(one).height))).toEqual([48, 48, 48])
  await expect(new Set(presses.map((one) => near(box(one).top))).size).toBe(row ? 1 : 3)
  await expect(presses.map((one) => near(box(one).width))).toEqual(row ? [197, 197, 197] : Array(3).fill(width - 32))
  await expect(presses.slice(1).map((one) => getComputedStyle(one).backgroundColor)).toEqual([painted(presses[1]!, 'bg-surface-card'), painted(presses[2]!, 'bg-surface-secondary')])
  // It blocks nothing: no shade, the page isn't inert and scrolls, and focus was not taken.
  await expect(canvasElement.querySelector('main')?.inert ?? false).toBe(false)
  await expect(document.documentElement.classList.contains('overflow-hidden')).toBe(false)
  await expect(banner.contains(document.activeElement)).toBe(false)
  await expect(canvas.getByRole('heading', { name: 'Manage Cookies' })).toBeVisible()
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
}

export const DefaultDesktop: Story = { name: 'State=default, desktop', globals: DESKTOP, play: defaultView(640, 130, true) }
export const DefaultPhone: Story = { name: 'State=default, phone', globals: PHONE, play: defaultView(358, 276, false) }

/** Manage view: the heading, Close at the corner, the kinds of cookie, and three presses; every switch off. */
const manageView = (width: number, height: number, advertising: boolean, row: boolean): Story => ({
  args: { advertising },
  globals: row ? DESKTOP : PHONE,
  play: async ({ canvasElement }) => {
    const { banner, inside } = await manage(canvasElement)
    await placed(banner, width, height)
    await expect(inside.getByRole('heading', { level: 2, name: 'Cookie preferences' })).toBeVisible()
    await expect(inside.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Strictly necessary cookies', 'Performance cookies', ...(advertising ? ['Advertising cookies'] : [])])
    await expect(inside.getByText('Choose which cookies we can use. You can change your mind at any time from Manage Cookies at the bottom of every page.')).toBeVisible()
    await expect(inside.getByText('Always on')).toBeVisible()
    const switches = inside.getAllByRole('switch')
    await expect(switches.map((one) => one.getAttribute('aria-label'))).toEqual(['Performance cookies', ...(advertising ? ['Advertising cookies'] : [])])
    for (const one of switches) await expect(one).not.toBeChecked()
    const presses = inside.getAllByRole('button')
    await expect(presses.map((one) => one.textContent || one.getAttribute('aria-label'))).toEqual(['Close', 'Reject all cookies', 'Save my preferences', 'Accept all cookies'])
    await expect(presses.slice(1).map((one) => near(box(one).height))).toEqual([48, 48, 48])
    // Close: the icon 16px from the top and the right, as drawn; its press reaches 8px round it. It has the focus.
    const icon = presses[0]!.querySelector('svg') as SVGElement
    await expect([near(box(icon).top - box(banner).top), near(box(banner).right - box(icon).right)]).toEqual([16, 16])
    await expect(presses[0]).toHaveFocus()
    // Nothing is cut off: the words aren't scrolled (the browser rounds the two heights, so they can be 1 apart), and a switch's ring is whole.
    const words = banner.querySelector('[data-lenis-prevent]') as HTMLElement
    await expect(words.scrollHeight).toBeLessThanOrEqual(words.clientHeight + 1)
    for (const one of switches) await expect(ringCutOffBy(one.parentElement!)).toEqual([])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

export const ManageDesktop: Story = { ...manageView(640, 355, true, true), name: 'State=manage, desktop' }
export const ManagePhone: Story = { ...manageView(358, 608, true, false), name: 'State=manage, phone' }
/** As the site was before its Meta Pixel (W109), and would be without one: no Advertising row, so 84 shorter on a phone, and 67 on desktop. */
export const ManageNoPixelDesktop: Story = { ...manageView(640, 288, false, true), name: 'State=manage with no Meta Pixel ID, desktop' }
export const ManageNoPixelPhone: Story = { ...manageView(358, 524, false, false), name: 'State=manage with no Meta Pixel ID, phone' }

type Colour = [red: number, green: number, blue: number]

/** These colours as a screen shows them, one laid over the one before (a token can be see-through). */
const laid = (...colours: string[]): Colour => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const pen = canvas.getContext('2d')!
  for (const colour of colours) {
    pen.fillStyle = colour
    pen.fillRect(0, 0, 1, 1)
  }
  const [red = 0, green = 0, blue = 0] = pen.getImageData(0, 0, 1, 1).data
  return [red, green, blue]
}

/** How far apart two colours are, as WCAG counts it: 1 to 21. */
const apart = (one: Colour, other: Colour): number => {
  const light = (colour: Colour) => {
    const [red, green, blue] = colour.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4)) as Colour
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const [dark, bright] = [light(one), light(other)].sort((a, b) => a - b) as [number, number]
  return (bright + 0.05) / (dark + 0.05)
}

/**
 * W111, item 9: the banner in the colour Site settings picks, both views. Everything in it takes that theme's own colours,
 * as in a module: its words read at 4.5 to 1 or better wherever they lie, and its switches (off and on) and Close stand
 * out at 3 to 1 or better.
 */
const inColour = (theme: SectionTheme, view: 'default' | 'manage'): Story => ({
  name: `Colour: ${theme}, ${view}`,
  args: { theme },
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { banner, inside } = view === 'manage' ? await manage(canvasElement) : await there(canvasElement)
    const style = (element: Element) => getComputedStyle(element)
    const token = (name: string) => style(banner).getPropertyValue(name).trim()
    const panel = style(banner).backgroundColor
    await expect([banner.dataset.theme, laid(panel)]).toEqual([theme, laid({ light: token('--color-sand-light'), dark: token('--color-moss'), fjord: token('--color-fjord'), mud: token('--color-mud') }[theme])])

    const unread = () =>
      [...banner.querySelectorAll('h2, h3, p, a, button')]
        .filter((one) => one.textContent !== '')
        .map((one) => {
          const under = one.tagName === 'BUTTON' ? [panel, style(one).backgroundColor] : [panel]
          return { words: one.textContent?.slice(0, 30), contrast: apart(laid(...under, style(one.querySelector('span') ?? one).color), laid(...under)) }
        })
        .filter(({ contrast }) => contrast < 4.5)
    await expect(unread()).toEqual([])
    if (view === 'default') return

    const icon = press(inside, 'Close').querySelector('svg') as SVGElement
    await expect(apart(laid(panel, style(icon).color), laid(panel))).toBeGreaterThanOrEqual(3)
    const named = inside.getByRole('switch', { name: 'Performance cookies' })
    const track = named.parentElement as HTMLElement
    const square = track.querySelector('span') as HTMLElement
    const squareStandsOut = () => apart(laid(panel, style(track).backgroundColor, style(square).backgroundColor), laid(panel, style(track).backgroundColor))
    await expect(squareStandsOut(), 'off').toBeGreaterThanOrEqual(3)
    await userEvent.click(named)
    await expect(named).toBeChecked()
    await whenStill(track)
    await whenStill(square)
    await expect(squareStandsOut(), 'on').toBeGreaterThanOrEqual(3)
    await expect(apart(laid(panel, style(track).backgroundColor), laid(panel)), 'on, the track').toBeGreaterThanOrEqual(3)
  },
})
export const LightDefault: Story = inColour('light', 'default')
export const LightManage: Story = inColour('light', 'manage')
export const DarkDefault: Story = inColour('dark', 'default')
export const DarkManage: Story = inColour('dark', 'manage')
export const FjordDefault: Story = inColour('fjord', 'default')
export const FjordManage: Story = inColour('fjord', 'manage')
export const MudDefault: Story = inColour('mud', 'default')
export const MudManage: Story = inColour('mud', 'manage')

/** A short window: the panel stays inside it, and its words scroll between the heading and the presses. */
export const ManageShortPhone: Story = {
  name: 'State=manage, a small phone (320 by 568)',
  globals: { viewport: { value: 'w320', isRotated: false } },
  play: async ({ canvasElement }) => {
    const { banner, inside } = await manage(canvasElement)
    await expect([near(box(banner).top), near(box(banner).width)]).toEqual([16, 288])
    const words = banner.querySelector('[data-lenis-prevent]') as HTMLElement
    await expect(words.scrollHeight).toBeGreaterThan(words.clientHeight)
    await expect(near(box(press(inside, 'Accept all cookies')).bottom)).toBe(near(box(banner).bottom - 16))
  },
}

/** Each of the five ways out of the two views, and what each saves. */
export const WhatEachPressSaves: Story = {
  name: 'What each press saves',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const again = async () => {
      document.cookie = `${COOKIE_CHOICE}=; Path=/; Max-Age=0`
      consentStore.setState({ choice: null, view: 'ask', from: 'banner' })
      return there(canvasElement)
    }
    const { inside } = await there(canvasElement)
    await userEvent.click(press(inside, 'Reject all cookies'))
    await gone(canvasElement)
    await expect(keptNow()).toMatchObject({ performance: false, advertising: false })

    await again()
    await userEvent.click(press(inside, 'Accept all cookies'))
    await gone(canvasElement)
    await expect(keptNow()).toMatchObject({ performance: true, advertising: true })

    // The switches only count once saved; Close goes back, and the next opening starts from off again.
    await again()
    await userEvent.click(press(inside, 'Manage preferences'))
    await userEvent.click(inside.getByRole('switch', { name: 'Performance cookies' }))
    await expect(inside.getByRole('switch', { name: 'Performance cookies' })).toBeChecked()
    await userEvent.click(press(inside, 'Close'))
    await expect(press(inside, 'Manage preferences')).toHaveFocus()
    await expect(keptNow()).toBeNull()
    await userEvent.click(press(inside, 'Manage preferences'))
    await expect(inside.getByRole('switch', { name: 'Performance cookies' })).not.toBeChecked()
    await userEvent.click(inside.getByRole('switch', { name: 'Performance cookies' }))
    await userEvent.click(press(inside, 'Save my preferences'))
    await gone(canvasElement)
    await expect(keptNow()).toMatchObject({ performance: true, advertising: false })
  },
}

/** Only the keyboard: Tab goes from the page into the banner and out again, Space switches, Escape leaves the preferences. */
const byKeyboard = (globals: Story['globals']): Story => ({
  globals: globals ?? {},
  play: async ({ canvasElement, canvas }) => {
    const { banner, inside } = await there(canvasElement)
    await userEvent.tab()
    await expect(inside.getByRole('link', { name: 'Privacy policy' })).toHaveFocus()
    await userEvent.tab()
    await userEvent.tab()
    await expect(press(inside, 'Manage preferences')).toHaveFocus()
    await expect(getComputedStyle(press(inside, 'Manage preferences')).outlineStyle).toBe('solid')
    // Focus isn't held: on past Accept is the page.
    await userEvent.tab()
    await userEvent.tab()
    await userEvent.tab()
    await expect(canvas.getByRole('link', { name: 'Cookie settings' })).toHaveFocus()
    await userEvent.tab({ shift: true })
    await userEvent.tab({ shift: true })
    await userEvent.tab({ shift: true })
    await userEvent.keyboard('{Enter}')
    await expect(press(inside, 'Close')).toHaveFocus()
    await userEvent.tab()
    const performance = inside.getByRole('switch', { name: 'Performance cookies' })
    await expect(performance).toHaveFocus()
    await expect(getComputedStyle(performance.parentElement!).outlineStyle).toBe('solid')
    await userEvent.keyboard(' ')
    await expect(performance).toBeChecked()
    // Escape: back to the default view, on the link that led there; there it does nothing more.
    await userEvent.keyboard('{Escape}')
    await expect(press(inside, 'Manage preferences')).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await expect(banner).toBeVisible()
    await expect(keptNow()).toBeNull()
    await userEvent.keyboard('{Enter}')
    await userEvent.tab()
  },
})

export const KeyboardDesktop: Story = { ...byKeyboard(DESKTOP), name: 'With the keyboard, desktop' }
export const KeyboardPhone: Story = { ...byKeyboard(PHONE), name: 'With the keyboard, phone' }

/** The default view with the keyboard on its first press: what the ring looks like there. */
const focused = (globals: Story['globals']): Story => ({
  globals: globals ?? {},
  play: async ({ canvasElement }) => {
    const { inside } = await there(canvasElement)
    for (let tabs = 0; tabs < 4; tabs += 1) await userEvent.tab()
    await expect(press(inside, 'Reject all cookies')).toHaveFocus()
  },
})
export const DefaultFocusedDesktop: Story = { ...focused(DESKTOP), name: 'State=default with keyboard focus, desktop' }
export const DefaultFocusedPhone: Story = { ...focused(PHONE), name: 'State=default with keyboard focus, phone' }

/** A choice kept from before: nothing comes up. The page's Cookie settings link opens the preferences, as they were saved. */
export const FromACookieSettingsLink: Story = {
  name: 'From a Cookie settings link',
  args: { kept: { performance: true, advertising: false } },
  globals: DESKTOP,
  play: async ({ canvasElement, canvas }) => {
    const banner = bannerIn(canvasElement)
    await expect(banner).not.toBeVisible()
    const link = canvas.getByRole('link', { name: 'Cookie settings' })
    const address = window.location.href
    link.focus()
    await userEvent.click(link)
    const { inside } = await there(canvasElement)
    await expect(banner).toHaveAccessibleName('Cookie preferences')
    await expect([inside.getByRole('switch', { name: 'Performance cookies' }), inside.getByRole('switch', { name: 'Advertising cookies' })].map((one) => (one as HTMLInputElement).checked)).toEqual([true, false])
    // Close just closes, and gives the link its focus back; the choice and the address are as they were.
    await userEvent.click(press(inside, 'Close'))
    await gone(canvasElement)
    await expect(link).toHaveFocus()
    await expect(keptNow()).toMatchObject({ performance: true, advertising: false })
    await expect(window.location.href).toBe(address)
    // Opened again, and turned off.
    await userEvent.click(link)
    await there(canvasElement)
    await userEvent.click(inside.getByRole('switch', { name: 'Performance cookies' }))
    await userEvent.click(press(inside, 'Save my preferences'))
    await gone(canvasElement)
    await expect(keptNow()).toMatchObject({ performance: false, advertising: false })
  },
}

/** It waits below the window and slides straight up with the booking panel's time and curve; away the same way. */
export const SlidesUpAndAway: Story = {
  name: 'It slides up, and away, as the booking panel does',
  args: { kept: { performance: false, advertising: false } },
  globals: DESKTOP,
  play: async ({ canvasElement, canvas }) => {
    const banner = bannerIn(canvasElement)
    const long = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--duration-long'))
    const motion = () => {
      const style = getComputedStyle(banner)
      return [style.transitionProperty, Number.parseFloat(style.transitionDuration) * 1000, style.transitionTimingFunction, style.opacity]
    }
    await expect(box(banner).top).toBeGreaterThanOrEqual(window.innerHeight)
    await expect(motion()).toEqual(['translate, visibility', long, EASE_SMOOTH_CSS, '1'])
    await userEvent.click(canvas.getByRole('link', { name: 'Cookie settings' }))
    await waitFor(() => expect(banner).toBeVisible())
    await expect(motion()).toEqual(['translate', long, EASE_SMOOTH_CSS, '1'])
    await there(canvasElement)
    await userEvent.keyboard('{Escape}')
    await gone(canvasElement)
  },
}

/** What is on top all over the banner: the names of anything that isn't the banner, at points every few pixels of it. */
const stackedOver = (banner: HTMLElement): string[] => {
  const { left, top, width, height } = box(banner)
  const found = new Set<string>()
  for (let across = 1; across < 20; across += 1) {
    for (let down = 1; down < 20; down += 1) {
      const on = document.elementFromPoint(left + (width * across) / 20, top + (height * down) / 20)
      if (!on || !banner.contains(on)) found.add(on ? `${on.tagName} ${on.className}` : 'nothing')
    }
  }
  return [...found]
}

/**
 * W111, item 8 (Wayne, 17 Dec): in the whole frame, over everything: the header and the page, and each panel and popup
 * opened while it is up, with its shade. In both its views it stays whole, where it was, and can be used: a panel opening
 * makes the rest of the page inert, never the banner. Escape with the preferences open is the preferences', then the
 * panel's.
 */
const overEverything = (globals: Story['globals']): Story => ({
  args: { frame: true },
  globals: globals ?? {},
  play: async ({ canvasElement, canvas }) => {
    const { banner, inside } = await there(canvasElement)
    await expect(stackedOver(banner)).toEqual([])
    // Straight after "Skip to content" for the Tab key.
    canvas.getByRole('link', { name: 'Skip to content' }).focus()
    await userEvent.tab()
    await expect(banner.contains(document.activeElement)).toBe(true)

    const foot = () => near(window.innerHeight - box(banner).bottom)
    const panels: [opener: string, panel: string][] = [
      ['Menu', '[role="dialog"][aria-label="Menu"]'],
      ['Open booking', '[data-book="panel"]'],
      ['Open bag', '[data-bag="drawer"]'],
      ['Open sign-in', '[role="dialog"][data-sign-in]'],
    ]
    for (const [opener, selector] of panels) {
      const panel = canvasElement.querySelector(selector) as HTMLElement
      // The press a visitor makes: the manage view can cover what opens a panel on a phone, so it is pressed by script.
      await fireEvent.click(canvas.getByRole('button', { name: opener }))
      await waitFor(() => expect(panel).toBeVisible())
      await whenStill(panel)
      // The page is inert (or what holds it is).
      await expect(canvasElement.querySelector('#main')!.closest('[inert]'), opener).not.toBeNull()
      await expect([banner.closest('[inert]'), foot(), stackedOver(banner)], opener).toEqual([null, 16, []])
      // It can be used: to the preferences, which have the focus, and back by Escape, which leaves the panel open.
      await userEvent.click(press(inside, 'Manage preferences'))
      await expect(press(inside, 'Close')).toHaveFocus()
      // W109: the site's own banner has the Advertising row, as it has a Meta Pixel.
      await expect(inside.getByRole('switch', { name: 'Advertising cookies' })).not.toBeChecked()
      await expect([foot(), stackedOver(banner)], `${opener}, preferences`).toEqual([16, []])
      await userEvent.keyboard('{Escape}')
      await expect(press(inside, 'Manage preferences')).toHaveFocus()
      await expect(panel, opener).toBeVisible()
      // The next Escape is the panel's.
      await userEvent.keyboard('{Escape}')
      await waitFor(() => expect(panel).not.toBeVisible(), { timeout: 3000 })
      await expect(banner).toBeVisible()
    }

    // A choice made over an open panel: the banner goes, the panel stays.
    const bag = canvasElement.querySelector('[data-bag="drawer"]') as HTMLElement
    await fireEvent.click(canvas.getByRole('button', { name: 'Open bag' }))
    await waitFor(() => expect(bag).toBeVisible())
    await userEvent.click(press(inside, 'Reject all cookies'))
    await gone(canvasElement)
    await expect(bag).toBeVisible()
    await expect(keptNow()).toMatchObject({ performance: false, advertising: false })
  },
})
export const OverEverythingDesktop: Story = { ...overEverything(DESKTOP), name: 'In the frame: over every panel, desktop' }
export const OverEverythingPhone: Story = { ...overEverything(PHONE), name: 'In the frame: over every panel, phone' }

/** W111, item 8: one of its links followed over an open bag or sign-in: they shut, so the page it leads to is seen. */
export const ItsLinkOverAPanel: Story = {
  name: 'In the frame: its link, over an open panel',
  args: { frame: true },
  globals: DESKTOP,
  play: async ({ canvasElement, canvas }) => {
    const { inside } = await there(canvasElement)
    for (const [opener, selector] of [['Open bag', '[data-bag="drawer"]'], ['Open sign-in', '[role="dialog"][data-sign-in]']] as const) {
      const panel = canvasElement.querySelector(selector) as HTMLElement
      await fireEvent.click(canvas.getByRole('button', { name: opener }))
      await waitFor(() => expect(panel).toBeVisible())
      await fireEvent.click(inside.getByRole('link', { name: 'Privacy policy' }))
      await waitFor(() => expect(panel).not.toBeVisible(), { timeout: 3000 })
    }
  },
}
