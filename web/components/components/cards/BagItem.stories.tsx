import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, waitFor, within } from 'storybook/test'

import {
  ATTENTION_BAG,
  ATTENTION_QUOTE,
  MEMBER_BAG,
  MEMBER_QUOTE,
  NON_MEMBER_BAG,
  NON_MEMBER_QUOTE,
  PASS_BAG,
  PASS_QUOTE,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
} from '@/components/modules/bag/sample-bag'
import type { BagItem as BagItemData } from '@/lib/shop/bag'
import { bagLines, type BagQuote } from '@/lib/shop/bag-quote'

import { BagItem } from './BagItem'

type OneLineProps = { items: BagItemData[]; quote: BagQuote | null; lineId: string; onCount?: (count: number) => void; onRemove?: () => void; onEditAddOns?: () => void; onAnotherTime?: () => void }

/** One line of the bag as the drawer draws it, from what the bag holds and the Worker's answer: 487px wide, as drawn. */
function OneLine({ items, quote, lineId, onCount = fn(), onRemove = fn(), onEditAddOns = fn(), onAnotherTime = fn() }: OneLineProps) {
  const line = bagLines(items, quote).find((one) => one.lineId === lineId)
  const picture = items.find((one) => one.lineId === lineId)?.show.picture ?? null
  return (
    <ul className="max-w-[487px]">
      {line ? <BagItem line={line} picture={picture} onCount={onCount} onRemove={onRemove} onEditAddOns={onEditAddOns} onAnotherTime={onAnotherTime} /> : null}
    </ul>
  )
}

const meta = {
  title: 'Components/Cards/BagItem',
  component: OneLine,
  globals: { theme: 'dark' },
  args: { items: NON_MEMBER_BAG, quote: NON_MEMBER_QUOTE, lineId: 'line-session' },
} satisfies Meta<typeof OneLine>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
/** Each row's words as read, each piece of text apart ("1 Guest £15"): its spans have no spaces between them. */
const rowsOf = (root: HTMLElement) =>
  [...root.querySelectorAll('ul ul li')].map((row) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    const parts: string[] = []
    while (walker.nextNode()) {
      const words = (walker.currentNode.textContent ?? '').trim()
      if (words) parts.push(words)
    }
    return parts.join(' ')
  })
const fontIn = async () => {
  await document.fonts.ready
}

/** Type=Booking, State=Default (934:13374): a visitor's session: "1 Person £15", the add-on, Edit add-ons, the stepper and Remove. */
export const TypeBookingStateDefault: Story = {
  name: 'Type=Booking, State=Default',
  play: async ({ canvasElement }) => {
    await fontIn()
    const line = canvasElement.querySelector('[data-bag-line]') as HTMLElement
    const canvas = within(line)
    await expect(rowsOf(canvasElement)).toEqual(['1 Person £15', 'One Towel Hire × 1 £3'])
    await expect(canvas.getByText('60 min - Public - Off-Peak')).toBeVisible()
    const picture = line.firstElementChild as HTMLElement
    await expect(round(box(picture).width, box(picture).height)).toEqual([96, 120])
    const words = picture.nextElementSibling as HTMLElement
    await expect(Math.round(box(words).left - box(picture).right)).toBe(12)
    await expect(canvas.getByRole('group', { name: 'Contrast Therapy: number of people' })).toBeVisible()
  },
}

/** Type=Booking, State=Member (934:13361): "You 1 Credit", then the guest and the add-on. */
export const TypeBookingStateMember: Story = {
  name: 'Type=Booking, State=Member',
  args: { items: MEMBER_BAG, quote: MEMBER_QUOTE, lineId: 'line-session' },
  play: async ({ canvasElement }) => {
    await expect(rowsOf(canvasElement)).toEqual(['You 1 Credit', '1 Guest £15', 'One Towel Hire × 1 £3'])
  },
}

/** Type=Event, State=Default (934:13440): "1 Person £25". */
export const TypeEventStateDefault: Story = {
  name: 'Type=Event, State=Default',
  args: { items: NON_MEMBER_BAG, quote: NON_MEMBER_QUOTE, lineId: 'line-event' },
  play: async ({ canvas, canvasElement }) => {
    await expect(rowsOf(canvasElement)).toEqual(['1 Person £25'])
    await expect(canvas.getByText('16:00 - Sunday 27 December')).toBeVisible()
    // W88 (WQ125): the picture is inside its link, which is the same address as the title's and is left out for a
    // screen reader (the title names the line): seen, not read twice.
    const picture = canvasElement.querySelector('a[data-bag-picture] img') as HTMLImageElement
    await expect([picture.alt, picture.closest('a')!.getAttribute('aria-hidden')]).toEqual(['Two people in the cold plunge tubs', 'true'])
    await expect(picture).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Aufguss Session with Henry' })).toHaveAttribute('href', '/events/aufguss-session-with-henry')
  },
}

/** Type=Event, State=Member (934:13362): the member's price with the public one struck through, at 60%. */
export const TypeEventStateMember: Story = {
  name: 'Type=Event, State=Member',
  args: { items: MEMBER_BAG, quote: MEMBER_QUOTE, lineId: 'line-event' },
  play: async ({ canvasElement }) => {
    await expect(rowsOf(canvasElement)).toEqual(['You - Member Price Was £25 £20', '1 Guest Price £25'])
    const struck = canvasElement.querySelector('s') as HTMLElement
    await expect([getComputedStyle(struck).textDecorationLine, getComputedStyle(struck).opacity]).toEqual(['line-through', '0.6'])
  },
}

/** Type=Merch, State=Default (934:13363): the name with its figure at the right, its colour and size, the stepper and Remove. */
export const TypeMerchStateDefault: Story = {
  name: 'Type=Merch, State=Default',
  args: { items: MEMBER_BAG, quote: MEMBER_QUOTE, lineId: 'line-tee' },
  play: async ({ canvas, canvasElement }) => {
    const line = canvasElement.querySelector('[data-bag-line]') as HTMLElement
    const price = canvas.getByText('£90')
    await expect(Math.round(box(line).right - box(price).right)).toBe(0)
    await expect(canvas.getByText('Brown - Medium')).toBeVisible()
    await expect(canvas.getByRole('group', { name: 'The Paddock T-Shirt: quantity' })).toHaveTextContent('2')
  },
}

/** Type=Gift Card, State=Default (934:13364): Digital, "To: Sam (sam@gmail.com)" and "See message" with its dotted line. */
export const TypeGiftCardStateDefault: Story = {
  name: 'Type=Gift Card, State=Default',
  args: { items: NON_MEMBER_BAG, quote: NON_MEMBER_QUOTE, lineId: 'line-gift' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Digital')).toBeVisible()
    await expect(canvas.getByText('£60')).toBeVisible()
    const see = canvas.getByRole('button', { name: 'See message' })
    await expect(getComputedStyle(see).borderBottomStyle).toBe('dashed')
    await expect(canvas.queryByRole('group')).toBeNull()
  },
}

/** Type=Membership, State=Default (934:13360). */
export const TypeMembershipStateDefault: Story = {
  name: 'Type=Membership, State=Default',
  args: { items: WITH_MEMBERSHIP_BAG, quote: WITH_MEMBERSHIP_QUOTE, lineId: 'line-membership' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Monthly - Renews 12 December 2026')).toBeVisible()
    await expect(canvas.getByText('Your credits can be used on this order.')).toBeVisible()
  },
}

/** Type=Membership, State=pass (960:19692). */
export const TypeMembershipStatePass: Story = {
  name: 'Type=Membership, State=pass',
  args: { items: PASS_BAG, quote: PASS_QUOTE, lineId: 'line-pass' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Valid for 3 months')).toBeVisible()
    await expect(canvas.getByText('£80')).toBeVisible()
  },
}

/** Flagged ("Bag — Items need attention", 1175:16237): the Worker's words, "Choose another time", Remove at the foot's right. */
export const Flagged: Story = {
  args: { items: ATTENTION_BAG, quote: ATTENTION_QUOTE, lineId: 'line-session', onAnotherTime: fn() },
  play: async ({ args, canvas, canvasElement }) => {
    await expect(canvas.getByText('This session is now full.')).toBeVisible()
    await canvas.getByRole('button', { name: 'Choose another time' }).click()
    await expect(args.onAnotherTime).toHaveBeenCalledTimes(1)
    const line = canvasElement.querySelector('[data-bag-line]') as HTMLElement
    await waitFor(() => expect(Math.round(box(line).height)).toBe(120))
  },
}

/** A product lowered to what is left: the Worker's words in the muted note's place, the stepper's plus at its limit. */
export const QuantityReduced: Story = {
  args: { items: ATTENTION_BAG, quote: ATTENTION_QUOTE, lineId: 'line-tee' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Only 1 left. Quantity reduced to 1.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'One more' })).toHaveAttribute('aria-disabled', 'true')
  },
}
