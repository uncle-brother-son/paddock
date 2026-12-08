import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { PressLink } from '@/components/account/account-parts'

import { AddCardTile } from './AddCardTile'
import { SavedCard } from './SavedCard'

// W92h: Figma "AddCardTile" (04 Components, 1180:23380) as Personal info draws it with no saved card (1180:23182): where
// the saved card would be, a third of the account's column on a desktop (288 wide at 1440) and a phone's column (358),
// in Light. Its press is Personal info's own (components/account/account-parts.tsx): it only opens the Add card popup.

const WIDTHS = { desktop: 'w-[288px]', mobile: 'w-[358px]' } as const

const ADD = fn()
const ADD_CARD = <PressLink onPress={ADD}>Add card</PressLink>

const meta = {
  title: 'Components/Cards/AddCardTile',
  component: AddCardTile,
  args: { children: ADD_CARD },
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.desktop} max-w-full`}>
      <AddCardTile {...args} />
    </div>
  ),
} satisfies Meta<typeof AddCardTile>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
const middle = (element: Element): [number, number] => [(box(element).left + box(element).right) / 2, (box(element).top + box(element).bottom) / 2]

/** The tile as drawn once its font is in: twice as wide as tall, "Add card" in its middle, in Link 12, underlined. */
const drawn = async ({ canvasElement }: Parameters<Play>[0]) => {
  const tile = canvasElement.querySelector('[data-add-card-tile]') as HTMLElement
  const press = within(tile).getByRole('button', { name: 'Add card' })
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(press))).toBe(true))
  await expect(round(box(tile).height)).toEqual(round(box(tile).width / 2))
  const [tileMiddle, pressMiddle] = [middle(tile), middle(press)]
  await expect(Math.abs(tileMiddle[0] - pressMiddle[0])).toBeLessThan(1)
  await expect(Math.abs(tileMiddle[1] - pressMiddle[1])).toBeLessThan(1)
  await expect(getComputedStyle(press).textDecorationLine).toBe('underline')
  await expect(getComputedStyle(press).fontSize).toBe('12px')
  // WQ225: 4px corners, all four, as the saved card's.
  const corners = getComputedStyle(tile)
  await expect([corners.borderTopLeftRadius, corners.borderTopRightRadius, corners.borderBottomRightRadius, corners.borderBottomLeftRadius]).toEqual(['4px', '4px', '4px', '4px'])
  return { tile, press }
}

/** The tile (1180:23380): 288 by 144 where the card would be. Pressed, it tells the page (which opens the popup). */
export const Tile: Story = {
  name: 'Add card',
  play: async (context) => {
    ADD.mockClear()
    const { tile, press } = await drawn(context)
    await expect(round(box(tile).width, box(tile).height)).toEqual([288, 144])
    await userEvent.click(press)
    await expect(ADD).toHaveBeenCalledTimes(1)
  },
}

/** On a phone: the column's width (358), still half as tall. */
export const Mobile: Story = {
  name: 'Add card, on a phone',
  globals: { theme: 'light', viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.mobile} max-w-full`}>
      <AddCardTile {...args} />
    </div>
  ),
  play: async (context) => {
    const { tile } = await drawn(context)
    await expect(round(box(tile).width, box(tile).height)).toEqual([358, 179])
  },
}

/**
 * Beside a SavedCard (not drawn together: G14, one card a customer, so the page shows one or the other): the tile is the
 * card's size and on the card's Surface/Card, so the place keeps its shape when a card is added.
 */
export const BesideSavedCard: Story = {
  name: 'The card’s size and surface (not drawn together)',
  render: (args) => (
    <div className="flex gap-8">
      <div className={WIDTHS.desktop}>
        <SavedCard card={{ brand: 'visa', name: 'Visa •••• 1234', expires: 'Expires 08/28', tag: null }} />
      </div>
      <div className={WIDTHS.desktop}>
        <AddCardTile {...args} />
      </div>
    </div>
  ),
  play: async (context) => {
    const { tile } = await drawn(context)
    const card = context.canvasElement.querySelector('[data-saved-card]') as HTMLElement
    await expect(round(box(tile).width, box(tile).height)).toEqual(round(box(card).width, box(card).height))
    await expect(getComputedStyle(tile).backgroundColor).toBe(getComputedStyle(card).backgroundColor)
    // WQ225: and the card's corners.
    await expect(getComputedStyle(tile).borderTopLeftRadius).toBe(getComputedStyle(card).borderTopLeftRadius)
  },
}
