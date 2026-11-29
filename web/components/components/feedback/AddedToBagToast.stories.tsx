import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'

import { ADDED_TO_BAG, AddedToBagToast } from './AddedToBagToast'

/** The toast over a page, as a session added from the booking panel shows it; Close puts it away. */
function Shown({ onBookAnother = fn(), onViewBag = fn() }: { onBookAnother?: () => void; onViewBag?: () => void }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <OverlayTexture />
      <div className="flex min-h-dvh items-start p-16">
        <Button onClick={() => setOpen(true)}>Add to bag</Button>
      </div>
      <AddedToBagToast open={open} onClose={() => setOpen(false)} onBookAnother={onBookAnother} onViewBag={onViewBag} />
    </>
  )
}

const meta = {
  title: 'Components/Feedback/AddedToBagToast',
  component: Shown,
  parameters: { padded: false, layout: 'fullscreen' },
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof Shown>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))

const shown = async ({ canvasElement }: Parameters<Play>[0]) => {
  const toast = canvasElement.querySelector('[data-toast="added-to-bag"]') as HTMLElement
  await waitFor(() => expect(Math.round(window.innerWidth - box(toast).right)).toBe(12), { timeout: 3000 })
  await document.fonts.ready
  return { toast, inside: within(toast) }
}

/**
 * Figma "AddedToBagToast" (1174:13138; over a page 934:11191): Dark, 531px wide, 12px in from the window's top and
 * right, the tick and Figma's words, then "Book another session" and "View bag" 4px apart, and Close at the top right.
 */
export const Desktop: Story = {
  args: { onBookAnother: fn(), onViewBag: fn() },
  play: async ({ args, ...context }) => {
    const { toast, inside } = await shown({ args, ...context })
    await expect([toast.getAttribute('role'), toast.getAttribute('aria-modal'), toast.dataset.theme]).toEqual(['dialog', 'true', 'dark'])
    await expect(round(box(toast).width, box(toast).top)).toEqual([531, 12])
    await expect(inside.getByRole('status')).toHaveTextContent(ADDED_TO_BAG)
    await expect(within(context.canvasElement).getByRole('dialog', { name: ADDED_TO_BAG })).toBe(toast)
    const close = inside.getByRole('button', { name: 'Close' })
    await expect(close).toHaveFocus()
    await expect(round(box(toast).right - box(close).right, box(close).top - box(toast).top)).toEqual([12, 12])
    const [another, bag] = [inside.getByRole('button', { name: 'Book another session' }), inside.getByRole('button', { name: 'View bag' })]
    await expect(round(box(bag).left - box(another).right, box(another).top - box(toast).top, box(another).left - box(toast).left)).toEqual(round(4, box(another).top - box(toast).top, 16))
    await userEvent.click(another)
    await expect(args.onBookAnother).toHaveBeenCalledTimes(1)
    await userEvent.click(bag)
    await expect(args.onViewBag).toHaveBeenCalledTimes(1)
    await userEvent.click(close)
    await waitFor(() => expect(getComputedStyle(toast).visibility).toBe('hidden'), { timeout: 3000 })
  },
}

/** On a phone (1399:29959): the window's width less 12px each side; the two buttons wrap, as drawn. */
export const Mobile: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async (context) => {
    const { toast, inside } = await shown(context)
    await expect(round(box(toast).left, box(toast).top, window.innerWidth - box(toast).right)).toEqual([12, 12, 12])
    const [another, bag] = [inside.getByRole('button', { name: 'Book another session' }), inside.getByRole('button', { name: 'View bag' })]
    await expect(Math.round(box(bag).top - box(another).bottom)).toBe(4)
    await expect(Math.round(box(bag).left - box(another).left)).toBe(0)
  },
}
