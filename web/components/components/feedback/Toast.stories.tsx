import { icons } from '@/components/brand/art/icons'
import { fontOf, heardNow, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { DURATION_LONG, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { Toast, TOAST_MS, ToastHost, useToast, type ToastMessage } from './Toast'

// W92e: Figma "Toast" (04 Components > Feedback, 1241:27194; each account slice's own words on a phone, 1180:24451) on
// its own: the account page's column on a desktop (881 wide at 1440) and a phone's whole width (390). W92f (WQ210):
// where it sits on a page and how it comes and goes is ToastHost's: the "On a page" stories here, the header's in
// Frame/Whole page, and each account page's own.

const WIDTHS = { desktop: 'w-[881px]', mobile: 'w-[390px]' } as const

const meta = {
  title: 'Components/Feedback/Toast',
  component: Toast,
  parameters: { layout: 'fullscreen', padded: false },
  args: { tone: 'success', words: 'Details saved', onClose: fn() },
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.desktop} max-w-full`}>
      <Toast {...args} />
    </div>
  ),
} satisfies Meta<typeof Toast>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))

/**
 * The toast as drawn, once its font is in: 16 in and 20 down to the icon and the words' first line, 8 between them;
 * Close at the right, its words 24 in (its press's own 8 round them) and level with the first line.
 */
const drawn = async ({ canvasElement }: Parameters<Play>[0], words: string) => {
  const toast = canvasElement.querySelector('[data-toast]') as HTMLElement
  const text = within(toast).getByText(words)
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(text))).toBe(true))
  const icon = toast.querySelector('svg') as SVGElement
  const close = toast.querySelector('[data-toast-close]') as HTMLElement
  const label = within(close).getByText('Close')
  await expect(toast).toHaveAttribute('data-theme', 'dark')
  await expect(round(box(icon).left - box(toast).left, box(icon).top - box(toast).top)).toEqual([16, 20])
  await expect(round(box(text).left - box(icon).right, box(text).top - box(toast).top)).toEqual([8, 20])
  await expect(round(box(toast).right - box(label).right)).toEqual([24])
  await expect(round(box(close.parentElement as HTMLElement).top - box(toast).top)).toEqual([20])
  return { toast, text, close }
}

/** Which of the two icons a toast has, by its drawing. */
const iconOf = (toast: HTMLElement) => (['tick', 'info'] as const).find((name) => icons[name].body.includes(`d="${toast.querySelector('svg path')?.getAttribute('d')}"`))

/** Text/Error in the dark mode: Mustard, #bd9b5d. */
const GOLD = 'rgb(189, 155, 93)'

/** Type=success ("Details saved", 1180:24451): the tick, the words in Text/Primary; 52 tall, as drawn. */
export const Success: Story = {
  play: async (context) => {
    const { toast, text, close } = await drawn(context, 'Details saved')
    // W92z2: the drawn toast says nothing to a screen reader by itself (ToastHost's two elements do).
    await expect(toast.querySelectorAll('[role], [aria-live]')).toHaveLength(0)
    await expect(round(box(toast).height)).toEqual([52])
    await expect(iconOf(toast)).toBe('tick')
    await expect(getComputedStyle(text).color).toBe(getComputedStyle(close).color)
    await userEvent.click(close)
    await expect(context.args.onClose).toHaveBeenCalledTimes(1)
  },
}

/** Type=error (1180:24451's last): the ⓘ, the words in Text/Error (said at once to a screen reader by ToastHost: 'On a page, an error'). */
export const Failed: Story = {
  name: 'Error',
  args: { tone: 'error', words: 'Couldn’t save your changes. Please try again.' },
  play: async (context) => {
    const { toast, text, close } = await drawn(context, 'Couldn’t save your changes. Please try again.')
    await expect(toast.querySelectorAll('[role], [aria-live]')).toHaveLength(0)
    await expect(iconOf(toast)).toBe('info')
    await expect(getComputedStyle(text).color).not.toBe(getComputedStyle(close).color)
  },
}

const WAITING = 'Your payment is still being confirmed. We’ll update your booking as soon as it’s done. You won’t be charged twice.'

/**
 * W92lmn2 (WQ249): not good news yet, and nothing gone wrong: a payment still being confirmed. It has Type=error's ⓘ and
 * gold (Figma draws no third Type), and a screen reader is told it in turn (status), not at once as an error is
 * ('On a page, info' below).
 */
export const Info: Story = {
  name: 'Info (not drawn)',
  args: { tone: 'info', words: WAITING },
  play: async (context) => {
    const { toast, text } = await drawn(context, WAITING)
    await expect(toast.querySelectorAll('[role], [aria-live]')).toHaveLength(0)
    await expect([iconOf(toast), getComputedStyle(text).color]).toEqual(['info', GOLD])
  },
}

/**
 * On a phone, the whole width (390), words that wrap (as 1180:24451's second): Close stays level with the first line,
 * and the toast grows by the second. The words: the Worker's for a waiver email sent again too soon (L-A10).
 */
export const Mobile: Story = {
  name: 'On a phone, words that wrap',
  args: { tone: 'error', words: 'We sent Jim’s waiver email in the last 10 minutes. Please wait a little before sending it again.' },
  globals: { theme: 'light', viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.mobile} max-w-full`}>
      <Toast {...args} />
    </div>
  ),
  play: async (context) => {
    const { toast, text } = await drawn(context, 'We sent Jim’s waiver email in the last 10 minutes. Please wait a little before sending it again.')
    await expect(round(box(toast).width)).toEqual([390])
    await expect(box(text).height).toBeGreaterThan(20)
    await expect(box(toast).height).toBeGreaterThan(52)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// On a page (W92f, WQ210)

/** A page with a press that puts a toast up, as an account page's presses do. */
function PageWithAToast({ tone, words }: ToastMessage) {
  const { toast, show, close } = useToast()
  return (
    <div className="p-16">
      <button type="button" onClick={() => show({ tone, words })}>
        Show the toast
      </button>
      <ToastHost toast={toast} onClose={close} />
    </div>
  )
}

const onAPage = (viewport: 'desktop' | 'mobile') => ({
  parameters: { layout: 'fullscreen', padded: false },
  globals: { theme: 'light', viewport: { value: viewport, isRotated: false } },
  render: (args: ToastMessage) => <PageWithAToast tone={args.tone} words={args.words} />,
})

type Slide = Animation & { transitionProperty?: string }

/**
 * The host's transitions now running (its slide of `translate`, and on leaving the `visibility` that waits for it),
 * stopped where they are, so a moment of the slide can be looked at.
 */
const slideOf = async (host: HTMLElement): Promise<Slide[]> => {
  let running: Slide[] = []
  await waitFor(() => {
    running = host.getAnimations() as Slide[]
    return expect(running.map((one) => one.transitionProperty)).toContain('translate')
  })
  for (const one of running) one.pause()
  return running
}

/** Where the host is at a moment of its slide (ms from its start): its left, top and width. */
const at = async (host: HTMLElement, slide: Slide[], ms: number) => {
  for (const one of slide) one.currentTime = ms
  await new Promise((frame) => requestAnimationFrame(frame))
  return round(box(host).left, box(host).top, box(host).width)
}

/**
 * W92fg-fixes (the W92fg review's S2): the region is always exposed, toast or none: never hidden, never aria-hidden,
 * holding the toast that slides; its own place still (only the toast moves); it takes no presses. W92z2 (N-screens 5):
 * what a screen reader listens to is no longer the region itself (it held Close) but the two elements in it, which are
 * heard the whole time, so the words that arrive in one of them are read.
 */
const regionExposed = async (canvasElement: HTMLElement) => {
  const region = canvasElement.querySelector('[data-toast-region]') as HTMLElement
  const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
  const style = getComputedStyle(region)
  const said = [...region.querySelectorAll('[data-toast-said]')]
  await expect([said.map((one) => heardNow(one)), style.visibility, style.display, region.closest('[aria-hidden="true"]'), region.contains(host)]).toEqual([
    [true, true],
    'visible',
    'block',
    null,
    true,
  ])
  await expect([style.pointerEvents, region.getAnimations().length, style.translate]).toEqual(['none', 0, 'none'])
}

const played = async (slide: Slide[]) => {
  // An animation's play(), not a story's: the rule reads any `.play()` as a story's play function.
  // eslint-disable-next-line storybook/context-in-play-function
  for (const one of slide) one.play()
  await Promise.all(slide.map((one) => one.finished))
}

/**
 * The slide, both ways (WQ210): shown, the toast comes in from beyond the window's right edge to its place, 12 from the
 * right and the top, over the long duration with the smooth curve (the bag's: BagDrawer); closed, it goes back out to
 * the right the same way, its words with it, and only then is it hidden and let go. Seen at its start, half way and its
 * end each way.
 */
const slides = (place: { left: number; width: number }): Play => async ({ args, canvas, canvasElement }) => {
  const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
  await expect([host.dataset.toastHost, getComputedStyle(host).visibility, host.querySelector('[data-toast]')]).toEqual(['out', 'hidden', null])
  await regionExposed(canvasElement)
  await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
  await expect(host.dataset.toastHost).toBe('in')
  // Its words arrive in an element that was already heard: the one read at once for an error, the one read in turn otherwise.
  await regionExposed(canvasElement)
  await expect(await toastSaid(canvasElement, args.tone === 'error' ? 'alert' : 'status')).toHaveTextContent(args.words)
  // The bag's motion: the long duration and the one curve.
  const style = getComputedStyle(host)
  await expect([style.transitionProperty, style.transitionDuration, style.transitionTimingFunction]).toEqual(['translate', `${DURATION_LONG}s`, EASE_SMOOTH_CSS])
  const coming = await slideOf(host)
  const width = window.innerWidth
  const [startLeft, startTop] = await at(host, coming, 0)
  const [halfLeft, halfTop] = await at(host, coming, (DURATION_LONG * 1000) / 2)
  // From beyond the window's right edge (its own width and 12 more), moving only sideways.
  await expect([startLeft, startTop]).toEqual([width, 12])
  await expect([halfLeft > place.left && halfLeft < width, halfTop]).toEqual([true, 12])
  await expect(getComputedStyle(host).visibility).toBe('visible')
  await played(coming)
  await expect(round(box(host).left, box(host).top, box(host).width)).toEqual([place.left, 12, place.width])
  await expect(Math.round(width - box(host).right)).toBe(12)
  await expect(within(host).getByText(args.words)).toBeVisible()

  // Closed: out to the right, its words still on it while it goes.
  await userEvent.click(within(host).getByRole('button', { name: 'Close' }))
  await expect(host.dataset.toastHost).toBe('out')
  const going = await slideOf(host)
  await expect(going.map((one) => one.transitionProperty).sort()).toEqual(['translate', 'visibility'])
  await expect(await at(host, going, 0)).toEqual([place.left, 12, place.width])
  const [goingLeft] = await at(host, going, (DURATION_LONG * 1000) / 2)
  await expect(goingLeft > place.left && goingLeft < width).toBe(true)
  await expect([getComputedStyle(host).visibility, within(host).getByText(args.words)]).toEqual(['visible', expect.anything()])
  await regionExposed(canvasElement)
  await expect((await at(host, going, DURATION_LONG * 1000 - 1))[0]).toBeGreaterThan(width - 2)
  await played(going)
  await waitFor(() => expect([getComputedStyle(host).visibility, host.querySelector('[data-toast]')]).toEqual(['hidden', null]))
  await expect(Math.round(box(host).left)).toBe(width)
  // Out: the toast is hidden, the region is not, ready for the next message.
  await regionExposed(canvasElement)
}

/** Desktop (Figma 1062:7950, Toast 2139:26463): 405 wide, 12 from the window's right and top, over the header's place. */
export const OnAPage: Story = {
  name: 'On a page: in from the right, out to the right',
  ...onAPage('desktop'),
  play: slides({ left: 1440 - 12 - 405, width: 405 }),
}

/** On a phone: 12 in from the top and each side (Figma's one placed phone toast, 1399:29959), sliding the same way. */
export const OnAPageOnAPhone: Story = {
  name: 'On a page, on a phone',
  ...onAPage('mobile'),
  args: { tone: 'success', words: 'Booking cancelled. £18.00 added to your store credit' },
  play: slides({ left: 12, width: 390 - 24 }),
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 5): what a toast says to a screen reader, and how long it stays

/** The two elements a screen reader listens to: one read in turn (status), one read at once (alert). */
const saidOf = (canvasElement: HTMLElement) => {
  const region = canvasElement.querySelector('[data-toast-region]') as HTMLElement
  return { region, said: [...region.querySelectorAll<HTMLElement>('[data-toast-said]')] }
}

/** Everything in the toast's region that a screen reader reads out by itself. */
const readOutIn = (region: HTMLElement): Element[] => [...region.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]')]

/**
 * W92z2 (N-screens 5): one element for the words, with Close outside it. The two a screen reader listens to (in turn,
 * and at once for an error) are in the page from the start, drawn and empty, and nothing else in the region is read out
 * by itself: not the region (it held Close, so every toast was read with "Close" on the end), nor the drawn words. A
 * message's words are put into the one for its tone, and taken out when the toast closes.
 */
const saidOnce = (tone: 'status' | 'alert'): Play => async ({ args, canvas, canvasElement }) => {
  const { region, said } = saidOf(canvasElement)
  await expect(said.map((one) => [one.dataset.toastSaid, one.getAttribute('aria-live'), one.getAttribute('aria-atomic')])).toEqual([
    ['status', 'polite', 'true'],
    ['alert', 'assertive', 'true'],
  ])
  await expect(said.map((one) => [heardNow(one), one.textContent])).toEqual([
    [true, ''],
    [true, ''],
  ])
  await expect([region.hasAttribute('aria-live'), readOutIn(region)]).toEqual([false, said])

  await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
  // The words, once, in the element for their tone (the same elements as before); the other says nothing.
  await expect(said.map((one) => (one.dataset.toastSaid === tone ? one.textContent === args.words : one.textContent === ''))).toEqual([true, true])
  await expect([readOutIn(region), said.every((one) => one.isConnected)]).toEqual([said, true])
  const toast = region.querySelector('[data-toast]') as HTMLElement
  const close = within(toast).getByRole('button', { name: 'Close' })
  await expect(within(toast).getByText(args.words)).toBeVisible()
  await expect(said.some((one) => one.contains(close) || one.contains(toast))).toBe(false)

  await userEvent.click(close)
  await expect(said.map((one) => one.textContent)).toEqual(['', ''])
}

/** A message that isn't an error is read in turn. */
export const OnAPageSaid: Story = {
  name: 'On a page: read out once, Close not read with it',
  ...onAPage('desktop'),
  play: saidOnce('status'),
}

/** An error is read at once, and once: its words are in the one element for errors (they were an alert inside a polite region). */
export const OnAPageSaidError: Story = {
  name: 'On a page, an error: read out at once, and once',
  ...onAPage('desktop'),
  args: { tone: 'error', words: 'Couldn’t save your changes. Please try again.' },
  play: saidOnce('alert'),
}

/** `info` (a payment still being confirmed) is read in turn, as good news is: it isn't an error. */
export const OnAPageSaidInfo: Story = {
  name: 'On a page, info: read out in turn',
  ...onAPage('desktop'),
  args: { tone: 'info', words: WAITING },
  play: saidOnce('status'),
}

/** The same message shown again is said again (a second press that fails the same way). */
export const OnAPageSaidAgain: Story = {
  name: 'On a page: the same message again is read out again',
  ...onAPage('desktop'),
  play: async ({ args, canvas, canvasElement }) => {
    const [status] = saidOf(canvasElement).said as [HTMLElement]
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    await expect(status).toHaveTextContent(args.words)
    const first = status.firstChild
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    await expect(status).toHaveTextContent(args.words)
    // New words in the page for the second showing (a screen reader reads what is put in, not what stays).
    await expect(status.firstChild).not.toBe(first)
  },
}

const longerThanAToastStays = () => new Promise((later) => setTimeout(later, TOAST_MS + 400))

/**
 * W92z2 (N-screens 5): shown after a key (the press was made with the keyboard), the toast stays until it is closed: its
 * Close is the last Tab stop of the page, and couldn't be reached before it went. Still up after the time a toast
 * stays; Tab reaches Close, and Enter closes it.
 */
export const OnAPageKeptForAKeyboard: Story = {
  name: 'On a page, after a key: kept until it is closed',
  ...onAPage('desktop'),
  play: async ({ canvas, canvasElement }) => {
    const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
    canvas.getByRole('button', { name: 'Show the toast' }).focus()
    await userEvent.keyboard('{Enter}')
    await expect([document.documentElement.dataset.input, host.dataset.toastHost]).toEqual(['key', 'in'])
    await longerThanAToastStays()
    await expect(host.dataset.toastHost).toBe('in')
    await userEvent.tab()
    await expect(document.activeElement).toBe(within(host).getByRole('button', { name: 'Close' }))
    await userEvent.keyboard('{Enter}')
    await expect(host.dataset.toastHost).toBe('out')
  },
}

/** Shown after a mouse or a finger, it still goes by itself, as before. */
export const OnAPageGoesForAPointer: Story = {
  name: 'On a page, after a pointer: goes by itself',
  ...onAPage('desktop'),
  play: async ({ canvas, canvasElement }) => {
    const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    await expect([document.documentElement.dataset.input, host.dataset.toastHost]).toEqual(['pointer', 'in'])
    await longerThanAToastStays()
    await expect(host.dataset.toastHost).toBe('out')
  },
}

/**
 * A second message while the first is up takes its place where it stands (not drawn): the toast stays in, with no
 * second slide, and the message is a new one (its time starts again).
 */
export const OnAPageAnother: Story = {
  name: 'On a page, a second message',
  ...onAPage('desktop'),
  play: async ({ canvas, canvasElement }) => {
    const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    for (const one of await slideOf(host)) one.finish()
    const before = host.querySelector('[data-toast]')
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    await expect([host.dataset.toastHost, host.getAnimations().length]).toEqual(['in', 0])
    await expect(host.querySelector('[data-toast]')).not.toBe(before)
    await expect(host.querySelectorAll('[data-toast]')).toHaveLength(1)
  },
}
