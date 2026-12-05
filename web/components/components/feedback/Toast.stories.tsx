import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { Toast } from './Toast'

// W92e: Figma "Toast" (04 Components > Feedback, 1241:27194; each account slice's own words on a phone, 1180:24451) on
// its own: the account page's column on a desktop (881 wide at 1440) and a phone's whole width (390). Where it sits on a
// page (under the header, over the page's columns) is ToastHost's: the account's stories show it there.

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
  await waitFor(() => expect(document.fonts.check(getComputedStyle(text).font)).toBe(true))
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

/** Type=success ("Details saved", 1180:24451): the tick, the words in Text/Primary; 52 tall, as drawn. */
export const Success: Story = {
  play: async (context) => {
    const { toast, text, close } = await drawn(context, 'Details saved')
    await expect(within(toast).getByRole('status')).toHaveTextContent('Details saved')
    await expect(round(box(toast).height)).toEqual([52])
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
    await expect(getComputedStyle(text).color).not.toBe(getComputedStyle(close).color)
  },
}

/**
 * On a phone, the whole width (390), words that wrap (as 1180:24451's second): Close stays level with the first line,
 * and the toast grows by the second. The words: the Worker's for a waiver email sent again too soon (L-A10).
 */
export const Mobile: Story = {
  name: 'On a phone, words that wrap',
  args: { tone: 'error', words: "We sent Jim's waiver email in the last 10 minutes. Please wait a little before sending it again." },
  globals: { theme: 'light', viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.mobile} max-w-full`}>
      <Toast {...args} />
    </div>
  ),
  play: async (context) => {
    const { toast, text } = await drawn(context, "We sent Jim's waiver email in the last 10 minutes. Please wait a little before sending it again.")
    await expect(round(box(toast).width)).toEqual([390])
    await expect(box(text).height).toBeGreaterThan(20)
    await expect(box(toast).height).toBeGreaterThan(52)
  },
}
