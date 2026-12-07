import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor, within } from 'storybook/test'

import { DESK_ORDERS, SAMPLE_ORDERS } from '@/components/account/sample-orders'
import { ButtonLabel, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { orderCard } from '@/lib/account/orders'

import { OrderCard } from './OrderCard'

// W92b: Figma "OrderCard" (04 Components, 1175:14716) at its own 924px and at a phone's 358px, in Light as the account's
// Orders page draws it, with the component's own words (Figma's frames carry them one property late: the card shows
// what each is). Money as the site writes it (WQ123): "£161" for Figma's "£161.00".

const WIDTHS = { desktop: 'w-[924px]', mobile: 'w-[358px]' } as const

const meta = {
  title: 'Components/Cards/OrderCard',
  component: OrderCard,
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof OrderCard>

export default meta
type Story = StoryObj<typeof meta>

const FIRST = orderCard(SAMPLE_ORDERS.orders[0]!)

const view = (href: string) => (
  <a href={href} className={SMALL_SECONDARY_LINK}>
    <ButtonLabel>View order</ButtonLabel>
  </a>
)

const drawn = (card: ReturnType<typeof orderCard>, device: keyof typeof WIDTHS) => ({
  args: { card, action: view(card.href) },
  globals: { theme: 'light', viewport: { value: device, isRotated: false } },
  render: (args: NonNullable<Story['args']>) => (
    <div className={`${WIDTHS[device]} max-w-full`}>
      <OrderCard {...args} />
    </div>
  ),
})

const box = (element: Element): DOMRect => element.getBoundingClientRect()
/** Where a line's words are drawn (their inline box, which the trim of the list's first and last line leaves alone). */
const wordsTop = (element: Element): number => {
  const range = document.createRange()
  range.selectNodeContents(element)
  return range.getBoundingClientRect().top
}

/**
 * The card's spacing box to box, once its font is in: 16 to the title row; 16 to the day; 16 to the count; 16 to the
 * items; 16 to View order; 16 to the edge. The StatusTag and the total end 16 from the right. A line of the items is
 * Copy 12's 1.4 (17 apart, Figma's 60 for four lines). Figma's total (216) counts a line of capitals as 9 where the
 * browser draws about 8.5, so it is not compared.
 */
const spacing = async (canvasElement: HTMLElement) => {
  const card = canvasElement.querySelector('[data-order-card]') as HTMLElement
  const title = within(card).getByRole('heading', { level: 2 })
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(title))).toBe(true))
  const [placed, count, items, button] = [card.querySelector(':scope > p') as HTMLElement, card.querySelector('[data-order-count]') as HTMLElement, card.querySelector('[data-order-items]') as HTMLElement, within(card).getByRole('link')]
  const tag = card.querySelector('[data-status-tag] > span') as HTMLElement
  const total = (count.lastElementChild as HTMLElement)
  return {
    gaps: [box(title).top - box(card).top, box(placed).top - box(title).bottom, box(count).top - box(placed).bottom, box(items).top - box(count).bottom, box(button).top - box(items).bottom, box(card).bottom - box(button).bottom].map(Math.round),
    rightEdges: [box(card).right - box(tag).right, box(card).right - box(total).right].map(Math.round),
    lines: [...items.children].map((line) => Math.round(wordsTop(line) - wordsTop(items.firstElementChild as HTMLElement))),
    card,
  }
}

/** The component's own sample (1175:14716): PAD-10482 Dispatched, four lines, £161, View order. */
export const Desktop: Story = {
  ...drawn(FIRST, 'desktop'),
  play: async ({ canvasElement }) => {
    const { gaps, rightEdges, lines, card } = await spacing(canvasElement)
    await expect(gaps).toEqual([16, 16, 16, 16, 16, 16])
    await expect(rightEdges).toEqual([16, 16])
    await expect(lines).toEqual([0, 17, 34, 50])
    const inCard = within(card)
    for (const words of ['Order number: PAD-10482', 'Dispatched', 'Tuesday 10 November 2026 - Online', '4 items', '£161', 'Contrast Therapy (2 people)', 'Aufguss Session with Henry (2 people)', 'The Paddock T-Shirt', 'Gift card £60']) {
      await expect(inCard.getByText(words)).toBeVisible()
    }
    await expect(getComputedStyle(inCard.getByText('Tuesday 10 November 2026 - Online')).color).not.toBe(getComputedStyle(inCard.getByText('4 items')).color)
  },
}

/** At a phone's 358 (1090:18914): the same, the title and its tag 8 apart at most. */
export const Mobile: Story = {
  ...drawn(FIRST, 'mobile'),
  play: async ({ canvasElement }) => {
    const { gaps, rightEdges, card } = await spacing(canvasElement)
    await expect(gaps).toEqual([16, 16, 16, 16, 16, 16])
    await expect(rightEdges).toEqual([16, 16])
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: a long one at a phone's width (a desk order paid in parts and part refunded since); its title wraps beside its tag. */
export const LongTitleMobile: Story = {
  ...drawn({ ...orderCard(DESK_ORDERS.orders[0]!), title: 'Order number: PAD-10023 (a long title that has to wrap at a phone’s width)' }, 'mobile'),
  play: async ({ canvasElement }) => {
    const { rightEdges, card } = await spacing(canvasElement)
    await expect(rightEdges).toEqual([16, 16])
    await expect(within(card).getByText('Part refunded')).toBeVisible()
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}
