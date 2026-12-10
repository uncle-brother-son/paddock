import { icons } from '@/components/brand/art/icons'
import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { DURATION_LONG, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { Toast, ToastHost, useToast, type ToastMessage } from './Toast'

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
    await expect(within(toast).getByRole('status')).toHaveTextContent('Details saved')
    await expect(round(box(toast).height)).toEqual([52])
    await expect(iconOf(toast)).toBe('tick')
    await expect(getComputedStyle(text).color).toBe(getComputedStyle(close).color)
    await userEvent.click(close)
    await expect(context.args.onClose).toHaveBeenCalledTimes(1)
  },
}

/** Type=error (1180:24451's last): the ⓘ, the words in Text/Error, said at once to a screen reader (alert). */
export const Failed: Story = {
  name: 'Error',
  args: { tone: 'error', words: 'Couldn’t save your changes. Please try again.' },
  play: async (context) => {
    const { toast, text, close } = await drawn(context, 'Couldn’t save your changes. Please try again.')
    await expect(within(toast).getByRole('alert')).toHaveTextContent('Couldn’t save your changes. Please try again.')
    await expect(iconOf(toast)).toBe('info')
    await expect(getComputedStyle(text).color).not.toBe(getComputedStyle(close).color)
  },
}

const WAITING = 'Your payment is still being confirmed. We’ll update your booking as soon as it’s done. You won’t be charged twice.'

/**
 * W92lmn2 (WQ249): not good news yet, and nothing gone wrong: a payment still being confirmed. It has Type=error's ⓘ and
 * gold (Figma draws no third Type), and a screen reader is told it in turn (status), not at once as an error is.
 */
export const Info: Story = {
  name: 'Info (not drawn)',
  args: { tone: 'info', words: WAITING },
  play: async (context) => {
    const { toast, text } = await drawn(context, WAITING)
    await expect(within(toast).getByRole('status')).toHaveTextContent(WAITING)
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
 * W92fg-fixes (the W92fg review's S2): the region a screen reader listens to (aria-live polite, as before WQ210) is
 * always exposed, toast or none, so the words that arrive in it are read: never hidden, never aria-hidden, holding the
 * toast that slides; its own place still (only the toast moves); it takes no presses. The toast's words keep their roles
 * (status, or alert for an error).
 */
const regionExposed = async (canvasElement: HTMLElement) => {
  const region = canvasElement.querySelector('[data-toast-region]') as HTMLElement
  const host = canvasElement.querySelector('[data-toast-host]') as HTMLElement
  const style = getComputedStyle(region)
  await expect([region.getAttribute('aria-live'), style.visibility, style.display, region.closest('[aria-hidden="true"]'), region.contains(host)]).toEqual([
    'polite',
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
  // Its words arrive in the region that was already exposed, with their role as before.
  await regionExposed(canvasElement)
  await expect(within(canvasElement.querySelector('[data-toast-region]') as HTMLElement).getByRole(args.tone === 'error' ? 'alert' : 'status')).toHaveTextContent(args.words)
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
