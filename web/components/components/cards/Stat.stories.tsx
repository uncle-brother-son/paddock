import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ComponentProps } from 'react'
import { expect, waitFor, within } from 'storybook/test'

import { SecondaryLink } from '@/components/account/account-parts'

import { Stat } from './Stat'

// W92d: Figma "Stat" (04 Components, 1138:11298) at its own 421px and at a phone's 358px, in Light as the account's
// Dashboard draws it, with the Dashboard's store credit: "Store credit", "£30" (WQ123: Figma's "£30.00"), "Use at
// checkout", History.

const WIDTHS = { desktop: 'w-[421px]', mobile: 'w-[358px]', third: 'w-[287px]' } as const

const meta = {
  title: 'Components/Cards/Stat',
  component: Stat,
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Stat>

export default meta
type Story = StoryObj<typeof meta>

/** The Dashboard's own button for a stat (components/account/AccountDashboard.tsx). */
const link = (words: string) => <SecondaryLink href="/account/store-credit">{words}</SecondaryLink>

const drawn = (args: ComponentProps<typeof Stat>, width: keyof typeof WIDTHS, device: 'desktop' | 'mobile' = 'desktop') => ({
  args,
  globals: { theme: 'light', viewport: { value: device, isRotated: false } },
  render: (props: NonNullable<Story['args']>) => (
    <div className={`${WIDTHS[width]} max-w-full`}>
      <Stat {...props} />
    </div>
  ),
})

const STORE_CREDIT = { title: 'Store credit', value: '£30', notes: ['Use at checkout'], action: link('History') }

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)

/** The Stat's spacing box to box once its font is in: 16 to the title, 8 to the figure, 16 to the note, 16 to the button, 16 to the foot; 16 in. */
const spacing = async (canvasElement: HTMLElement) => {
  const stat = canvasElement.querySelector('[data-stat]') as HTMLElement
  const [feature, notes, action] = [...stat.children] as [HTMLElement, HTMLElement, HTMLElement]
  const [title, value] = [...feature.children] as [HTMLElement, HTMLElement]
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(value))).toBe(true))
  return {
    stat,
    gaps: [Math.round(box(title).top - box(stat).top), gap(title, value), gap(feature, notes), gap(notes, action), Math.round(box(stat).bottom - box(action).bottom)],
    left: Math.round(box(title).left - box(stat).left),
  }
}

/**
 * As drawn (1138:11298, 421 wide): the title in Label 12 (muted), the figure in H1, the note in Copy 12 (muted), the
 * button (Type=secondary, Big=No, 33 high). Figma's 143 counts each trimmed line a little taller than the browser draws
 * it (a line of capitals 9 where the browser draws about 8.5, as OrderCard): the browser's Stat is about 141, so the
 * height is not compared; the gaps are.
 */
export const Desktop: Story = {
  ...drawn(STORE_CREDIT, 'desktop'),
  play: async ({ canvasElement }) => {
    const { stat, gaps, left } = await spacing(canvasElement)
    await expect(gaps).toEqual([16, 8, 16, 16, 16])
    await expect(left).toBe(16)
    await expect(Math.round(box(stat).width)).toBe(421)
    const inStat = within(stat)
    await expect(inStat.getByRole('heading', { level: 2, name: 'Store credit' })).toBeVisible()
    await expect(inStat.getByText('£30')).toBeVisible()
    await expect(inStat.getByText('Use at checkout')).toBeVisible()
    await expect(Math.round(box(inStat.getByRole('link', { name: 'History' })).height)).toBe(33)
    await expect(getComputedStyle(inStat.getByText('Store credit')).color).toBe(getComputedStyle(inStat.getByText('Use at checkout')).color)
    await expect(getComputedStyle(inStat.getByText('Store credit')).color).not.toBe(getComputedStyle(inStat.getByText('£30')).color)
  },
}

/** At a phone's 358 (the Dashboard's phone frame, 1231:25956). */
export const Mobile: Story = {
  ...drawn(STORE_CREDIT, 'mobile', 'mobile'),
  play: async ({ canvasElement }) => {
    const { stat, gaps } = await spacing(canvasElement)
    await expect(gaps).toEqual([16, 8, 16, 16, 16])
    await expect(Math.round(box(stat).width)).toBe(358)
    await expect(stat.scrollWidth).toBe(stat.clientWidth)
  },
}

/**
 * Not drawn: a third of the Dashboard's column (287) with a long title and three notes, 4 apart (an unlimited plan's
 * renewal, its add-on credits and their reset day, W92c2a); the title wraps, nothing runs out of the card.
 */
export const ThreeNotes: Story = {
  ...drawn(
    {
      title: 'Champion - All-Access - Yearly',
      value: 'Unlimited',
      notes: ['Renews on 1 February 2027', 'Add-on credits: 3 of 4 left + 2 bonus', 'Add-on credits reset on 1 December'],
      action: link('Manage Membership'),
    },
    'third'
  ),
  play: async ({ canvasElement }) => {
    const { stat, gaps } = await spacing(canvasElement)
    await expect(gaps).toEqual([16, 8, 16, 16, 16])
    const notes = [...(stat.querySelector('[data-stat-notes]') as HTMLElement).children]
    await expect([gap(notes[0] as HTMLElement, notes[1] as HTMLElement), gap(notes[1] as HTMLElement, notes[2] as HTMLElement)]).toEqual([4, 4])
    await expect(stat.scrollWidth).toBe(stat.clientWidth)
  },
}

/** Not drawn: no note and no button (a section the customer's menu doesn't have): the figure ends the card, 16 from its foot. */
export const FigureOnly: Story = {
  ...drawn({ title: 'Core - 4 Sessions - Monthly', value: 'Payment failed', notes: [] }, 'desktop'),
  play: async ({ canvasElement }) => {
    const stat = canvasElement.querySelector('[data-stat]') as HTMLElement
    const feature = stat.querySelector('[data-stat-feature]') as HTMLElement
    await expect(stat.children).toHaveLength(1)
    await expect(Math.round(box(stat).bottom - box(feature).bottom)).toBe(16)
  },
}
