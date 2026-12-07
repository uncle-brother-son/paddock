import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { SecondaryButton } from '@/components/ui/buttons/Button'

import { EmptyState } from './EmptyState'

// W92a: Figma "EmptyState" (04 Components, 1183:5955), with the component's own words, in Light as the account's pages
// draw it, at the component's 924px.

const meta = {
  title: 'Components/Feedback/EmptyState',
  component: EmptyState,
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
  render: (args) => (
    <div className="w-[924px] max-w-full">
      <EmptyState {...args} />
    </div>
  ),
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element): DOMRect => element.getBoundingClientRect()

/** Its parts top to bottom, box to box (16 each), once its font is in. Figma's 116 counts its capitals as 9. */
const spacing = async (canvasElement: HTMLElement): Promise<number[]> => {
  const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
  const parts = [...empty.children]
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(parts[0] as Element))).toBe(true))
  return [
    Math.round(box(parts[0] as Element).top - box(empty).top),
    ...parts.slice(1).map((part, index) => Math.round(box(part).top - box(parts[index] as Element).bottom)),
    Math.round(box(empty).bottom - box(parts[parts.length - 1] as Element).bottom),
  ]
}

/** With its button: 16 all round and 16 apart, square corners as drawn, the words in Copy 14. */
export const WithButton: Story = {
  name: 'EmptyState',
  args: {
    title: 'No upcoming bookings',
    body: 'When you book a session it will show here.',
    // The page's is a link to the booking panel (components/account/AccountLists.tsx); drawn the same.
    action: <SecondaryButton>Book a session</SecondaryButton>,
  },
  play: async ({ canvas, canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16, 16])
    const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
    await expect(getComputedStyle(empty).borderTopLeftRadius).toBe('0px')
    await expect(canvas.getByRole('heading', { level: 2, name: 'No upcoming bookings' })).toBeVisible()
    await expect(getComputedStyle(canvas.getByText('When you book a session it will show here.')).fontSize).toBe('14px')
    const button = canvas.getByRole('button', { name: 'Book a session' })
    // The button keeps its own width, at the left.
    await expect(Math.round(box(button).left - box(empty).left)).toBe(16)
    await expect(box(button).width).toBeLessThan(box(empty).width / 2)
  },
}

/** Not drawn: with no button (an empty Past tab). */
export const WithoutButton: Story = {
  name: 'EmptyState, no button (not drawn)',
  args: { title: 'No past bookings', body: 'Sessions you’ve been to, and any that are cancelled, will show here.' },
  play: async ({ canvasElement }) => {
    await expect(await spacing(canvasElement)).toEqual([16, 16, 16])
  },
}
