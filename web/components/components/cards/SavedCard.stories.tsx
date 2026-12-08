import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { PressLink } from '@/components/account/account-parts'
import type { SavedCardView } from '@/lib/account/details'

import { SavedCard } from './SavedCard'

// W92e: Figma "SavedCard" (04 Components, 1080:11873) as Personal info draws it: a third of the account's column on a
// desktop (288 wide at 1440) and a phone's column (358), in Light. Its three drawn cards: Visa •••• 1234 expiring 08/28,
// Mastercard •••• 9876 expiring 03/27, and the same with "Expires soon". W92h: Replace card, as each is drawn with it
// (the last two stories; the others show the card with no press). Not drawn: "Expired", and a card whose expiry isn't
// known yet.

const WIDTHS = { desktop: 'w-[288px]', mobile: 'w-[358px]' } as const

const VISA: SavedCardView = { brand: 'visa', name: 'Visa •••• 1234', expires: 'Expires 08/28', tag: null }
const MASTERCARD: SavedCardView = { brand: 'mastercard', name: 'Mastercard •••• 9876', expires: 'Expires 03/27', tag: null }

const meta = {
  title: 'Components/Cards/SavedCard',
  component: SavedCard,
  args: { card: VISA },
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.desktop} max-w-full`}>
      <SavedCard {...args} />
    </div>
  ),
} satisfies Meta<typeof SavedCard>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))

/**
 * The card as drawn once its font is in: twice as wide as tall, the mark 16 in from the top and left, the two lines 8
 * apart, the last 16 up from the foot (no presses yet).
 */
const drawn = async ({ canvasElement }: Parameters<Play>[0], name: string, expires: string | null) => {
  const card = canvasElement.querySelector('[data-saved-card]') as HTMLElement
  const words = within(card).getByText(name)
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
  const mark = card.firstElementChild?.firstElementChild as HTMLElement
  await expect(round(box(card).height)).toEqual(round(box(card).width / 2))
  await expect(round(box(mark).left - box(card).left, box(mark).top - box(card).top)).toEqual([16, 16])
  await expect(round(box(mark).width, box(mark).height)).toEqual([38, 24])
  const last = expires ? within(card).getByText(expires) : words
  if (expires) await expect(round(box(last).top - box(words).bottom)).toEqual([8])
  await expect(round(box(card).bottom - box(last).bottom)).toEqual([16])
  return card
}

/** Visa •••• 1234, Expires 08/28 (the first drawn). */
export const Visa: Story = {
  play: async (context) => {
    const card = await drawn(context, 'Visa •••• 1234', 'Expires 08/28')
    await expect(card.querySelector('[data-status-tag]')).toBeNull()
  },
}

/** Mastercard •••• 9876, Expires 03/27 (the second drawn). */
export const Mastercard: Story = {
  args: { card: MASTERCARD },
  play: async (context) => {
    await drawn(context, 'Mastercard •••• 9876', 'Expires 03/27')
  },
}

/**
 * In its last month (the third drawn): "Expires soon" at the right, level with the mark's top. State=default, not the
 * drawn warning (its colour on Surface/Card fails AA: SavedCard's note).
 */
export const ExpiresSoon: Story = {
  args: { card: { ...MASTERCARD, tag: 'Expires soon' } },
  play: async (context) => {
    const card = await drawn(context, 'Mastercard •••• 9876', 'Expires 03/27')
    const tag = card.querySelector('[data-status-tag]') as HTMLElement
    await expect(tag).toHaveTextContent('Expires soon')
    await expect(round(box(card).right - box(tag).right, box(tag).top - box(card).top)).toEqual([16, 16])
  },
}

/** Not drawn: its last month gone by. */
export const Expired: Story = {
  args: { card: { ...MASTERCARD, tag: 'Expired' } },
  play: async (context) => {
    const card = await drawn(context, 'Mastercard •••• 9876', 'Expires 03/27')
    await expect(card.querySelector('[data-status-tag]')).toHaveTextContent('Expired')
  },
}

/** Not drawn: a card whose expiry isn't known yet (saved before 043, until the card-expiry fill reads it). */
export const ExpiryNotKnown: Story = {
  args: { card: { ...VISA, expires: null } },
  play: async (context) => {
    const card = await drawn(context, 'Visa •••• 1234', null)
    await expect(within(card).queryByText(/expires/i)).toBeNull()
  },
}

/** On a phone: the column's width (358), still half as tall. */
export const Mobile: Story = {
  name: 'On a phone',
  globals: { theme: 'light', viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.mobile} max-w-full`}>
      <SavedCard {...args} />
    </div>
  ),
  play: async (context) => {
    const card = await drawn(context, 'Visa •••• 1234', 'Expires 08/28')
    await expect(round(box(card).width)).toEqual([358])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92h: Replace card (as drawn: Link 12, Text/Muted Primary, underlined, the card's last part)

const REPLACE = fn()
/** The press as Personal info gives it (components/account/account-parts.tsx): it only opens the Update card popup. */
const REPLACE_CARD = (
  <PressLink onPress={REPLACE} busy={false} busyWords="">
    Replace card
  </PressLink>
)

/**
 * The card with its press, once its font is in: the mark 16 in from the top and left, the two lines 8 apart, Replace
 * card's words 16 up from the foot and 16 in; the three parts spread evenly from top to bottom (Figma's space-between).
 */
const drawnWithPress = async ({ canvasElement }: Parameters<Play>[0]) => {
  const card = canvasElement.querySelector('[data-saved-card]') as HTMLElement
  const [name, expires] = [within(card).getByText('Visa •••• 1234'), within(card).getByText('Expires 08/28')]
  const press = within(card).getByRole('button', { name: 'Replace card' })
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(press))).toBe(true))
  const mark = card.firstElementChild?.firstElementChild as HTMLElement
  await expect(round(box(card).height)).toEqual(round(box(card).width / 2))
  await expect(round(box(mark).left - box(card).left, box(mark).top - box(card).top)).toEqual([16, 16])
  await expect(round(box(expires).top - box(name).bottom)).toEqual([8])
  await expect(round(box(press).left - box(card).left, box(card).bottom - box(press).bottom)).toEqual([16, 16])
  await expect(Math.abs(box(name).top - box(mark).bottom - (box(press).top - box(expires).bottom))).toBeLessThan(1)
  // Link 12 in Text/Muted Primary, underlined: not the lines' Text/Primary.
  await expect(getComputedStyle(press).textDecorationLine).toBe('underline')
  await expect(getComputedStyle(press).color).not.toBe(getComputedStyle(name).color)
  await expect(getComputedStyle(press).fontSize).toBe(getComputedStyle(name).fontSize)
  return { card, press }
}

/** The first drawn, whole: Visa •••• 1234, Expires 08/28, Replace card. Pressed, it tells the page (which opens the popup). */
export const ReplaceCard: Story = {
  name: 'With Replace card (W92h)',
  args: { actions: REPLACE_CARD },
  play: async (context) => {
    REPLACE.mockClear()
    const { press } = await drawnWithPress(context)
    await userEvent.click(press)
    await expect(REPLACE).toHaveBeenCalledTimes(1)
  },
}

/** On a phone: the column's width (358), the press still 16 up from the foot. */
export const ReplaceCardMobile: Story = {
  name: 'With Replace card, on a phone (W92h)',
  args: { actions: REPLACE_CARD },
  globals: { theme: 'light', viewport: { value: 'mobile', isRotated: false } },
  render: (args) => (
    <div className={`${WIDTHS.mobile} max-w-full`}>
      <SavedCard {...args} />
    </div>
  ),
  play: async (context) => {
    const { card } = await drawnWithPress(context)
    await expect(round(box(card).width)).toEqual([358])
  },
}
